// Real-Postgres tests for the Super Admin "Delete Canteen" functions (skipped unless PGTEST_URL is set).
// Run via: bash supabase/tests/run-db-tests.sh   (LOCAL throwaway DB only; synthetic data)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { sql } from '../supabase/tests/pgAdapter.ts';

const URL = process.env.PGTEST_URL;
const skip = !URL;
const root = (q: string, sub?: string) => { const script = sub ? `begin; select set_config('request.jwt.claim.sub', '${sub}', true); ${q}; commit` : q; const r = spawnSync('psql', [URL!, '-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1', '-c', script], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return (sub ? r.stdout.trim().split('\n').pop()! : r.stdout.trim()); };
const cnt = (q: string) => Number(root(q));
const svc = (q: string) => sql(URL!, { role: 'service_role' }, q);
const asUser = (sub: string, q: string) => sql(URL!, { role: 'authenticated', sub }, q);

const SA = 'aaaaaaaa-0000-0000-0000-000000000001', CS = 'ca000000-0000-0000-0000-000000000000';          // Super Admin + its own canteen
const PT = 'bbbbbbbb-0000-0000-0000-000000000001', LU = 'bbbbbbbb-0000-0000-0000-000000000002', M1 = 'bbbbbbbb-0000-0000-0000-0000000000a1', M2 = 'bbbbbbbb-0000-0000-0000-0000000000a2', CT = 'cb000000-0000-0000-0000-000000000000'; // ID-only target
const GO = 'dddddddd-0000-0000-0000-000000000001', GM = 'dddddddd-0000-0000-0000-0000000000a1', CG = 'cd000000-0000-0000-0000-000000000000';  // Google-owned
const XO = 'eeeeeeee-0000-0000-0000-000000000001', XM = 'eeeeeeee-0000-0000-0000-0000000000a1', CX = 'ce000000-0000-0000-0000-000000000000';  // bystander

function seedCanteen(c: string, memberIds: string[], admin: string) {
  for (const m of memberIds) {
    // order triggers need an auth.uid(); act as the canteen's active admin (fixture rows only)
    const oid = root(`with o as (insert into public.orders(employee_id, ordered_for, canteen_id) values ('${m}', '2026-11-29', '${c}') returning id) select id from o`, admin);
    root(`insert into public.order_items(order_id, item_code, item_name, quantity, unit_price, line_total, canteen_id) values ('${oid}', 'meal', 'Meals', 1, 0, 0, '${c}')`, admin);
  }
  root(`insert into public.expenses(expense_date, amount, canteen_id) values ('2026-12-02', 3000, '${c}'), ('2026-12-02', 300, '${c}')`);
  root(`insert into public.notifications(recipient_id, title, message, notification_type, canteen_id) values ('${memberIds[0]}', 't', 'm', 'order_added', '${c}')`);
  root(`insert into public.weekly_menu(canteen_id, weekday, item_code, item_name) values ('${c}', 1, 'meal', 'Meals') on conflict do nothing`);
  root(`insert into public.monthly_bills(employee_id, bill_month, bill_year, total, published, canteen_id) values ('${memberIds[0]}', 11, 2026, 10, true, '${c}')`);
  root(`insert into public.canteen_billing_settings(canteen_id, billing_model) values ('${c}', 'pooling') on conflict do nothing`);
}
const rowsOf = (c: string) => cnt(`select (select count(*) from public.profiles where canteen_id='${c}') + (select count(*) from public.orders where canteen_id='${c}') + (select count(*) from public.order_items where canteen_id='${c}') + (select count(*) from public.expenses where canteen_id='${c}') + (select count(*) from public.notifications where canteen_id='${c}') + (select count(*) from public.weekly_menu where canteen_id='${c}') + (select count(*) from public.monthly_bills where canteen_id='${c}') + (select count(*) from public.canteen_billing_settings where canteen_id='${c}') + (select count(*) from public.canteens where id='${c}')`);

test('super admin delete canteen (real Postgres)', { skip }, async (t) => {
  // minimal stand-ins for tables that exist in production but cannot be replayed on the local throwaway DB
  root(`create schema if not exists private`);
  root(`alter table public.profiles drop constraint if exists profiles_admin_role_check`);   // local replay lacks the migration that allows 'super_admin'
  for (const tbl of JSON.parse(root(`select to_jsonb(gocanteen_private.canteen_owned_tables())`)) as string[]) {
    if (root(`select to_regclass('${tbl}') is null`) === 't') root(`create table ${tbl}(canteen_id uuid)`);
  }
  root(`insert into auth.users(id,email,raw_app_meta_data) values ('${SA}','sa@t','{}'),('${PT}','placeholder@t','{"canteen_placeholder_owner":"true"}'),('${LU}','lu@t','{}'),('${M1}','m1@t','{}'),('${M2}','m2@t','{}'),('${GO}','google-owner@t','{}'),('${GM}','gm@t','{}'),('${XO}','xo@t','{}'),('${XM}','xm@t','{}')`);
  root(`insert into public.canteens(id,name,owner_id,login_id,archived) values ('${CS}','Super Admin Canteen','${SA}',null,false),('${CT}','Ayurveda test','${PT}','DEL1',true),('${CG}','Google Mess','${GO}',null,true),('${CX}','Bystander','${XO}',null,false)`);
  root(`insert into public.profiles(id,role,status,full_name,employee_code,admin_role,canteen_id) values
    ('${SA}','admin','active','Super','sa','super_admin','${CS}'),
    ('${LU}','admin','active','Canteen admin','lu','staff_admin','${CT}'),('${M1}','employee','active','Ginu','m1',null,'${CT}'),('${M2}','employee','deleted','Funu','m2',null,'${CT}'),
    ('${GO}','admin','active','Real Owner','go','owner','${CG}'),('${GM}','employee','active','G Member','gm',null,'${CG}'),
    ('${XO}','admin','active','X Owner','xo','owner','${CX}'),('${XM}','employee','active','X Member','xm',null,'${CX}')`);
  root(`update public.canteens set login_user_id='${LU}' where id='${CT}'`);
  root(`insert into public.admin_permissions(admin_id, permission, canteen_id, enabled) values ('${LU}','orders','${CT}',true),('${LU}','bills','${CT}',true),('${XO}','orders','${CX}',true)`);
  seedCanteen(CT, [M1], LU); seedCanteen(CG, [GM], GO); seedCanteen(CX, [XM], XO);
  const bystander = rowsOf(CX);

  await t.test('counts RPC: Super Admin only; reports counts, blockers and removable auth users', () => {
    assert.match(asUser(LU, `select public.super_admin_delete_canteen_counts('${CT}')`).error.message, /Super Admin authorization required/);
    assert.match(asUser(M1, `select public.super_admin_delete_canteen_counts('${CT}')`).error.message, /Super Admin authorization required/);
    const r = asUser(SA, `select public.super_admin_delete_canteen_counts('${CT}')`);
    assert.equal(r.error, null);
    assert.equal(r.rows.can_delete, true); assert.deepEqual(r.rows.blockers, []);
    assert.equal(r.rows.canteen.login_id, 'DEL1');
    assert.equal(r.rows.members_active, 1); assert.equal(r.rows.members_deleted, 1); assert.equal(r.rows.admins, 1);
    assert.equal(r.rows.counts.orders, 1); assert.equal(r.rows.counts.order_items, 1); assert.equal(r.rows.counts.expenses, 2); assert.equal(r.rows.counts.notifications, 1);
    assert.equal(r.rows.counts.admin_permissions, 2); assert.equal(r.rows.counts.weekly_menu, 1);
    assert.equal(r.rows.auth_users_to_remove, 4); // placeholder owner + canteen login + 2 members
  });

  await t.test('data RPC: service role only; blockers are enforced in the database', () => {
    for (const role of ['authenticated', 'anon'] as const) assert.match(sql(URL!, { role, sub: SA }, `select public.super_admin_delete_canteen_data('${CT}', '${SA}')`).error.message, /permission denied/);
    assert.match(svc(`select public.super_admin_delete_canteen_data('${CT}', '${LU}')`).error.message, /Super Admin authorization required/);   // actor not a super admin
    assert.match(svc(`select public.super_admin_delete_canteen_data('${CT}', null)`).error.message, /Super Admin authorization required/);
    assert.match(svc(`select public.super_admin_delete_canteen_data('${CS}', '${SA}')`).error.message, /Archive this canteen first|Super Admin account|own canteen/);
    root(`update public.canteens set archived=true where id='${CS}'`);
    assert.match(svc(`select public.super_admin_delete_canteen_data('${CS}', '${SA}')`).error.message, /Super Admin account|own canteen/);
    root(`update public.canteens set archived=false where id='${CS}'`);
    root(`update public.canteens set archived=false where id='${CX}'`);
    assert.match(svc(`select public.super_admin_delete_canteen_data('${CX}', '${SA}')`).error.message, /Archive this canteen first/);   // not archived
    assert.match(svc(`select public.super_admin_delete_canteen_data('00000000-0000-0000-0000-00000000dead', '${SA}')`).error.message, /Canteen not found/);
    assert.equal(rowsOf(CX), bystander);
    assert.ok(cnt(`select count(*) from public.canteens where id='${CT}'`) === 1);
    // a super admin can never delete the canteen that holds their own profile even if it were archived by mistake
    root(`update public.canteens set archived=true where id='${CS}'`);
    assert.match(svc(`select public.super_admin_delete_canteen_data('${CS}', '${SA}')`).error.message, /Super Admin account|own canteen/);
    root(`update public.canteens set archived=false where id='${CS}'`);
  });

  await t.test('archived ID-only canteen: every row removed, other canteens untouched, auth ids returned (placeholder owner included)', () => {
    const r = svc(`select public.super_admin_delete_canteen_data('${CT}', '${SA}')`);
    assert.equal(r.error, null);
    assert.equal(r.rows.deleted, true); assert.equal(r.rows.canteen_name, 'Ayurveda test');
    assert.deepEqual([...r.rows.auth_user_ids].sort(), [PT, LU, M1, M2].sort());
    assert.ok(!r.rows.auth_user_ids.includes(SA));
    assert.equal(r.rows.counts.orders, 1); assert.equal(r.rows.counts.profiles, 3); assert.equal(r.rows.counts.canteens, 1);
    assert.equal(rowsOf(CT), 0);
    assert.equal(cnt(`select count(*) from public.admin_permissions where canteen_id='${CT}'`), 0);
    assert.equal(cnt(`select count(*) from public.pooling_member_periods where canteen_id='${CT}'`), 0);
    assert.equal(rowsOf(CX), bystander);                       // bystander untouched
    assert.equal(cnt(`select count(*) from public.profiles where id='${SA}'`), 1);
    assert.match(svc(`select public.super_admin_delete_canteen_data('${CT}', '${SA}')`).error.message, /Canteen not found/);   // gone
  });

  await t.test('archived Google-owned canteen: the real owner account is never returned for deletion', () => {
    const r = svc(`select public.super_admin_delete_canteen_data('${CG}', '${SA}')`);
    assert.equal(r.error, null);
    assert.deepEqual(r.rows.auth_user_ids, [GM]);
    assert.ok(!r.rows.auth_user_ids.includes(GO));
    assert.equal(rowsOf(CG), 0);
    assert.equal(cnt(`select count(*) from auth.users where id='${GO}'`), 1);   // SQL never touches auth.users
    assert.equal(rowsOf(CX), bystander);
  });
});
