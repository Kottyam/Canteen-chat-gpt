import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Loads the REAL Edge Function source with a stubbed Deno + supabase client, then calls its handler.
const SRC = fs.readFileSync(new URL('../supabase/functions/manage-canteen-login/index.ts', import.meta.url), 'utf8');
const CID = 'cb000000-0000-0000-0000-000000000000';
let handler: (req: Request) => Promise<Response>;
const state: any = { profiles: {}, canteens: {}, rpcCalls: [] as any[], rpcResult: null as any, rpcError: null as any, deleted: [] as string[], authDeleteError: {} as Record<string, string> };

async function boot() {
  const stubbed = SRC.replace(/^import \{ createClient \} from 'https:\/\/esm\.sh\/[^']+'\s*$/m, 'const createClient = (globalThis as any).__createClient;');
  assert.notEqual(stubbed, SRC, 'import line must be stubbed');
  const file = path.join(os.tmpdir(), `mcl-${process.pid}-${Date.now()}.ts`);
  fs.writeFileSync(file, stubbed);
  (globalThis as any).Deno = { env: { get: (k: string) => ({ SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_ANON_KEY: 'a' } as any)[k] }, serve: (h: any) => { handler = h; } };
  (globalThis as any).__createClient = () => ({
    auth: { getUser: async (t: string) => (t === 'bad' ? { data: { user: null }, error: { message: 'x' } } : { data: { user: { id: t } }, error: null }),
      admin: { deleteUser: async (id: string) => { state.deleted.push(id); return { error: state.authDeleteError[id] ? { message: state.authDeleteError[id] } : null }; } } },
    from: (table: string) => { const f: any = { id: null }; const q: any = { select: () => q, eq: (_c: string, v: string) => { f.id = v; return q; }, ilike: () => q,
      maybeSingle: async () => ({ data: (table === 'profiles' ? state.profiles : state.canteens)[f.id] ?? null, error: null }) }; return q; },
    rpc: async (name: string, args: any) => { state.rpcCalls.push({ name, args }); return { data: state.rpcResult, error: state.rpcError }; },
  });
  await import(file);
}
const call = async (caller: string, body: any) => {
  const res = await handler(new Request('http://x', { method: 'POST', headers: { Authorization: `Bearer ${caller}` }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const reset = () => {
  state.rpcCalls = []; state.deleted = []; state.rpcError = null; state.authDeleteError = {};
  state.profiles = { SA: { id: 'SA', role: 'admin', admin_role: 'super_admin', status: 'active', canteen_id: 'CS' }, STAFF: { id: 'STAFF', role: 'admin', admin_role: 'staff_admin', status: 'active', canteen_id: CID }, OWN: { id: 'OWN', role: 'admin', admin_role: 'super_admin', status: 'active', canteen_id: CID } };
  state.canteens = { [CID]: { id: CID, name: 'Ayurveda hospital ladies canteen', login_id: 'AH1', login_user_id: 'LU', archived: true } };
  state.rpcResult = { deleted: true, canteen_name: 'Ayurveda hospital ladies canteen', counts: { orders: 2 }, auth_user_ids: ['PT', 'LU', 'M1', 'SA'] };
};

test('delete_canteen action (real Edge Function source, stubbed Deno/supabase)', async (t) => {
  await boot();
  await t.test('only a Super Admin can call it; nothing is deleted otherwise', async () => {
    reset();
    const r = await call('STAFF', { action: 'delete_canteen', canteen_id: CID, confirmation: 'AH1' });
    assert.equal(r.status, 403); assert.equal(state.rpcCalls.length, 0); assert.equal(state.deleted.length, 0);
  });
  await t.test('canteen must be archived first', async () => {
    reset(); state.canteens[CID].archived = false;
    const r = await call('SA', { action: 'delete_canteen', canteen_id: CID, confirmation: 'AH1' });
    assert.equal(r.status, 409); assert.match(r.body.error, /Archive this canteen first/); assert.equal(state.rpcCalls.length, 0);
  });
  await t.test('typed confirmation is re-checked on the server: Canteen ID (not case-sensitive) or the exact name when there is no ID', async () => {
    reset();
    for (const bad of ['', 'AH', 'AH12', 'Ayurveda hospital ladies canteen']) { const r = await call('SA', { action: 'delete_canteen', canteen_id: CID, confirmation: bad }); assert.equal(r.status, 400, bad); assert.match(r.body.error, /Canteen ID/); }
    assert.equal((await call('SA', { action: 'delete_canteen', canteen_id: CID })).status, 400);
    assert.equal(state.rpcCalls.length, 0);
    state.canteens[CID].login_id = null;
    for (const bad of ['', 'ayurveda hospital ladies canteen', 'AH1']) { const r = await call('SA', { action: 'delete_canteen', canteen_id: CID, confirmation: bad }); assert.equal(r.status, 400, bad); assert.match(r.body.error, /name/); }
    assert.equal(state.rpcCalls.length, 0);
    const ok = await call('SA', { action: 'delete_canteen', canteen_id: CID, confirmation: 'Ayurveda hospital ladies canteen' });
    assert.equal(ok.status, 200); assert.equal(state.rpcCalls.length, 1);
  });
  await t.test('refuses the caller\'s own canteen and malformed ids', async () => {
    reset();
    assert.equal((await call('OWN', { action: 'delete_canteen', canteen_id: CID, confirmation: 'AH1' })).status, 403);
    assert.equal((await call('SA', { action: 'delete_canteen', canteen_id: 'not-a-uuid', confirmation: 'AH1' })).status, 400);
    assert.equal((await call('SA', { action: 'delete_canteen', canteen_id: '00000000-0000-0000-0000-000000000000', confirmation: 'AH1' })).status, 404);
    assert.equal(state.rpcCalls.length, 0);
  });
  await t.test('success: DB function called with the verified actor, then exactly the returned auth users are deleted (never the caller)', async () => {
    reset();
    const r = await call('SA', { action: 'delete_canteen', canteen_id: CID, confirmation: 'ah1' });
    assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.auth_users_deleted, 3); assert.deepEqual(r.body.auth_users_failed, []);
    assert.deepEqual(state.rpcCalls, [{ name: 'super_admin_delete_canteen_data', args: { p_canteen_id: CID, p_actor_id: 'SA' } }]);
    assert.deepEqual(state.deleted, ['PT', 'LU', 'M1']);
  });
  await t.test('a database refusal is returned and no auth user is touched; an auth failure is reported', async () => {
    reset(); state.rpcError = { message: 'This canteen holds a Super Admin account and cannot be deleted.' };
    const r = await call('SA', { action: 'delete_canteen', canteen_id: CID, confirmation: 'AH1' });
    assert.equal(r.status, 400); assert.match(r.body.error, /Super Admin account/); assert.equal(state.deleted.length, 0);
    reset(); state.authDeleteError.M1 = 'boom';
    const r2 = await call('SA', { action: 'delete_canteen', canteen_id: CID, confirmation: 'AH1' });
    assert.equal(r2.status, 200); assert.deepEqual(r2.body.auth_users_failed, ['M1']); assert.equal(r2.body.auth_users_deleted, 2);
  });
});
