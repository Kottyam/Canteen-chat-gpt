import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computePoolingBills, POOLING_ENGINE_VERSION } from '../supabase/functions/_shared/poolingBilling.ts';
import { loadPoolingInput, poolingPayload } from '../supabase/functions/_shared/poolingInputs.ts';
import { buildNoLeaverFixtures } from './fixtures/poolingNoLeaverFixtures.ts';

const d = (n: number) => `2026-09-${String(n).padStart(2, '0')}`;
const line = (r: any, id: string) => r.lines.find((l: any) => l.memberId === id);
const days = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const eats = (id: string, from = 1, to = 30) => days(from, to).map(n => ({ memberId: id, date: d(n), status: 'active' }));
const sepBase = (over: any) => ({ year: 2026, month: 9, messCutMinDays: 6, expenses: [], orders: [], members: [], ...over });
const active = (id: string) => ({ memberId: id, periods: [{ from: '2026-01-01', to: null }] });
const left = (id: string, on: number) => ({ memberId: id, periods: [{ from: '2026-01-01', to: d(on) }] });
const totals = (r: any) => ({
  food: r.lines.reduce((s: number, l: any) => s + l.sharePaise, 0) + r.unallocatedPaise,
  common: r.lines.reduce((s: number, l: any) => s + l.allMembersSharePaise, 0) + r.allMembersUnallocatedPaise });

test('engine version is 4', () => {
  assert.equal(POOLING_ENGINE_VERSION, 4);
  assert.equal(poolingPayload(computePoolingBills(sepBase({ members: [{ memberId: 'A' }] }))).engineVersion, 4);
});

test('nobody left: v4 results are byte-identical to the v3 golden output (68 fixtures)', () => {
  const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/pooling-engine-v3-golden.json', import.meta.url), 'utf8'));
  const fixtures = buildNoLeaverFixtures();
  assert.ok(fixtures.length >= 60);
  for (const f of fixtures) {
    let got: string;
    try { got = JSON.stringify(computePoolingBills(structuredClone(f.input))); } catch (e: any) { got = 'THROWS: ' + e.message; }
    assert.equal(got, golden[f.name], `fixture "${f.name}" changed`);
  }
  assert.equal(Object.keys(golden).length, fixtures.length);
});

test('deleted member with 9 of 30 chargeable days: Common weight 9/30 vs 1 for active; food pool unchanged', () => {
  const r = computePoolingBills(sepBase({
    expenses: [{ date: d(15), amountPaise: 90000 }, { date: d(15), amountPaise: 30000, splitMode: 'all_members' }],
    orders: [...eats('A'), ...eats('L', 1, 9)], members: [active('A'), left('L', 10)] }));
  const L = line(r, 'L'), A = line(r, 'A');
  assert.equal(L.chargeableDays, 9); assert.equal(L.messCutApplied, true); assert.equal(A.chargeableDays, 30);
  // food: exactly the v3 maths (90000 * 9/39)
  assert.equal(L.sharePaise, 20769); assert.equal(A.sharePaise, 69231);
  // common: 30000 * (9/30) / (1 + 9/30) = 30000 * 9/39
  assert.equal(L.allMembersSharePaise, 6923); assert.equal(A.allMembersSharePaise, 23077);
  assert.deepEqual(totals(r), { food: 90000, common: 30000 }); assert.equal(r.allMembersUnallocatedPaise, 0);
});

test('deleted member mess-cut to 0 chargeable days pays Rs 0 Common (and Rs 0 food); the others take it all', () => {
  const r = computePoolingBills(sepBase({
    expenses: [{ date: d(20), amountPaise: 60000 }, { date: d(20), amountPaise: 30000, splitMode: 'all_members' }],
    orders: [...eats('A'), ...eats('B')], members: [active('A'), active('B'), left('L', 5)] }));
  const L = line(r, 'L');
  assert.equal(L.chargeableDays, 0); assert.equal(L.sharePaise, 0); assert.equal(L.allMembersSharePaise, 0); assert.equal(L.totalPaise, 0);
  assert.equal(line(r, 'A').allMembersSharePaise, 15000); assert.equal(line(r, 'B').allMembersSharePaise, 15000);
  assert.equal(line(r, 'A').sharePaise, 30000); assert.equal(line(r, 'B').sharePaise, 30000);
  assert.equal(r.allMembersUnallocatedPaise, 0);
});

test('deleted member whose absence stays below the threshold keeps a full Common share (v3 equal split)', () => {
  const r = computePoolingBills(sepBase({ messCutMinDays: 6,
    expenses: [{ date: d(3), amountPaise: 30000, splitMode: 'all_members' }],
    orders: [...eats('A'), ...eats('L', 1, 26)], members: [active('A'), left('L', 27)] })); // 4 post-exit days (27..30) < 6
  assert.equal(line(r, 'L').messCutApplied, false); assert.equal(line(r, 'L').chargeableDays, 30);
  assert.equal(line(r, 'L').allMembersSharePaise, 15000); assert.equal(line(r, 'A').allMembersSharePaise, 15000);
});

test('active members keep weight 1 even when mess-cut; only LEFT members are weighted. Rejoined / leave-after-month-end members count as active', () => {
  const r = computePoolingBills(sepBase({
    expenses: [{ date: d(3), amountPaise: 40000, splitMode: 'all_members' }, { date: d(3), amountPaise: 1000 }],
    orders: [...eats('A'), ...eats('Z', 1, 3), ...eats('R', 1, 30), ...eats('F', 1, 30)],
    members: [active('A'), active('Z'), // Z: active but mess-cut to 3 days: still a full Common share
      { memberId: 'R', periods: [{ from: '2026-01-01', to: d(10) }, { from: d(20), to: null }] }, // rejoined: active at month end
      { memberId: 'F', periods: [{ from: '2026-01-01', to: '2026-10-05' }] }] })); // leaves after the month
  assert.equal(line(r, 'Z').messCutApplied, true);
  for (const id of ['A', 'Z', 'R', 'F']) assert.equal(line(r, id).allMembersSharePaise, 10000, id);
});

test('legacy activeTo (no periods) is a left member too', () => {
  const r = computePoolingBills(sepBase({
    expenses: [{ date: d(3), amountPaise: 30000, splitMode: 'all_members' }],
    orders: [...eats('A')], members: [{ memberId: 'A' }, { memberId: 'L', activeFrom: '2026-01-01', activeTo: d(5) }] }));
  assert.equal(line(r, 'L').chargeableDays, 0); assert.equal(line(r, 'L').allMembersSharePaise, 0); assert.equal(line(r, 'A').allMembersSharePaise, 30000);
});

test('every member deleted and mess-cut to 0: Common bill is unallocated with a warning, never lost or divided by zero', () => {
  const r = computePoolingBills(sepBase({
    expenses: [{ date: d(20), amountPaise: 30000 }, { date: d(20), amountPaise: 30000, splitMode: 'all_members' }],
    orders: [], members: [left('L1', 3), left('L2', 4)] }));
  for (const id of ['L1', 'L2']) { assert.equal(line(r, id).allMembersSharePaise, 0); assert.equal(line(r, id).totalPaise, 0); }
  assert.equal(r.allMembersUnallocatedPaise, 30000); assert.equal(r.unallocatedPaise, 30000);
  assert.ok(r.warnings.some(w => /Common bill left unallocated/.test(w)));
  assert.deepEqual(totals(r), { food: 30000, common: 30000 });
  // no members at all keeps the existing message
  const none = computePoolingBills(sepBase({ expenses: [{ date: d(2), amountPaise: 500, splitMode: 'all_members' }] }));
  assert.equal(none.allMembersUnallocatedPaise, 500); assert.ok(none.warnings.some(w => /No members this month/.test(w)));
});

test('shares + unallocated = Common total for odd paise, several leavers, partial chargeable days', () => {
  for (const total of [1, 7, 10001, 33333, 99999]) {
    const r = computePoolingBills(sepBase({
      expenses: [{ date: d(3), amountPaise: total, splitMode: 'all_members' }, { date: d(4), amountPaise: 12345 }],
      orders: [...eats('A'), ...eats('B', 1, 17), ...eats('L1', 1, 12), ...eats('L2', 1, 21)],
      members: [active('A'), active('B'), left('L1', 13), left('L2', 22), left('L3', 8)] }));
    assert.equal(totals(r).common, total, String(total));
    assert.equal(totals(r).food, 12345);
    for (const l of r.lines) assert.ok(l.allMembersSharePaise >= 0 && Number.isInteger(l.allMembersSharePaise));
  }
});

const AYU = (asOf: string | undefined, extra: any[] = []) => computePoolingBills({ year: 2026, month: 12, messCutMinDays: 5, messCutMode: 'consecutive', ...(asOf ? { asOf } : {}),
  expenses: [{ date: '2026-12-02', amountPaise: 300000, splitMode: 'eaters' }, { date: '2026-12-02', amountPaise: 30000, splitMode: 'all_members' }],
  orders: [], members: [{ memberId: 'FUNU', periods: [{ from: '2026-11-29', to: '2026-12-01' }] }, { memberId: 'GINU', periods: [{ from: '2026-11-29', to: '2026-12-01' }] }, ...extra] });
test('Ayurveda December (consecutive, threshold 5): Dec 2 draft unchanged; once the post-exit run reaches 5 days the Common bill drops too', () => {
  const dec2 = AYU('2026-12-02'); // 2 post-exit days < 5: no mess cut, exactly as v3
  for (const id of ['FUNU', 'GINU']) { assert.equal(line(dec2, id).sharePaise, 150000); assert.equal(line(dec2, id).allMembersSharePaise, 15000); assert.equal(line(dec2, id).totalPaise, 165000); }
  const dec6 = AYU('2026-12-06');
  for (const id of ['FUNU', 'GINU']) { assert.equal(line(dec6, id).totalPaise, 0); }
  assert.equal(dec6.unallocatedPaise, 300000); assert.equal(dec6.allMembersUnallocatedPaise, 30000);
  const full = AYU(undefined);
  assert.equal(full.unallocatedPaise, 300000); assert.equal(full.allMembersUnallocatedPaise, 30000);
  // with an active member who ate every day, they carry everything the others do not
  const ate = Array.from({ length: 31 }, (_, i) => ({ memberId: 'NEW', date: `2026-12-${String(i + 1).padStart(2, '0')}`, status: 'active' }));
  const withNew = computePoolingBills({ year: 2026, month: 12, messCutMinDays: 5, messCutMode: 'consecutive',
    expenses: [{ date: '2026-12-02', amountPaise: 300000, splitMode: 'eaters' }, { date: '2026-12-02', amountPaise: 30000, splitMode: 'all_members' }],
    orders: ate, members: [{ memberId: 'FUNU', periods: [{ from: '2026-11-29', to: '2026-12-01' }] }, { memberId: 'GINU', periods: [{ from: '2026-11-29', to: '2026-12-01' }] }, { memberId: 'NEW', periods: [{ from: '2026-11-29', to: null }] }] });
  assert.equal(line(withNew, 'NEW').sharePaise, 300000); assert.equal(line(withNew, 'NEW').allMembersSharePaise, 30000);
  assert.equal(line(withNew, 'FUNU').totalPaise, 0);
  assert.equal(withNew.allMembersUnallocatedPaise, 0);
});

// ---- loader: label + admin-added amounts (fake DB like the other loader tests) ----
function fakeDb(tables: Record<string, any[]>) {
  return { from(t: string) { const q: any = { select: () => q, eq: () => q, gte: () => q, lte: () => q, then: (res: any) => res({ data: tables[t] || [], error: null }) }; return q; } };
}
test('loader: deleted members are labelled "Deleted Member — name" once; active names unchanged', async () => {
  const db = fakeDb({ expenses: [], orders: [], holiday_dates: [], holiday_settings: [], employee_adjustments: [], pooling_member_periods: [],
    profiles: [
      { id: 'A', full_name: 'Asha', role: 'employee', status: 'active', created_at: '2026-01-01T00:00:00Z' },
      { id: 'F', full_name: 'Funu', role: 'employee', status: 'deleted', created_at: '2026-01-01T00:00:00Z' },
      { id: 'P', full_name: 'Deleted Member — Pia', role: 'employee', status: 'deleted', created_at: '2026-01-01T00:00:00Z' },
      { id: 'N', full_name: null, role: 'employee', status: 'deleted', created_at: '2026-01-01T00:00:00Z' },
      { id: 'B', full_name: null, role: 'employee', status: 'active', created_at: '2026-01-01T00:00:00Z' }] });
  const inp = await loadPoolingInput(db, { canteenId: 'c', year: 2026, month: 9, messCutMinDays: 6 });
  assert.deepEqual(inp.memberNames, { A: 'Asha', F: 'Deleted Member — Funu', P: 'Deleted Member — Pia', N: 'Deleted Member — Unknown', B: '' });
});
