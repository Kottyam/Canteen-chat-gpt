import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computePoolingBills, memberSharesOnDate, POOLING_ENGINE_VERSION } from '../supabase/functions/_shared/poolingBilling.ts';
import { loadPoolingInput, poolingPayload } from '../supabase/functions/_shared/poolingInputs.ts';
import { buildNoLeaverFixtures } from './fixtures/poolingNoLeaverFixtures.ts';

const d = (n: number) => `2026-09-${String(n).padStart(2, '0')}`;
const line = (r: any, id: string) => r.lines.find((l: any) => l.memberId === id);
const allDays = Array.from({ length: 30 }, (_, i) => i + 1);
const eats = (id: string) => allDays.map(n => ({ memberId: id, date: d(n), status: 'active' }));
const sepBase = (over: any) => ({ year: 2026, month: 9, messCutMinDays: 31, expenses: [], orders: [], members: [], ...over });

test('engine version is 4', () => {
  assert.equal(POOLING_ENGINE_VERSION, 4);
  assert.equal(poolingPayload(computePoolingBills(sepBase({ members: [{ memberId: 'A' }] }))).engineVersion, 4);
});

test('nobody left mid-month: v4 results are byte-identical to the v3 golden output', () => {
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

test('memberSharesOnDate: leave day and later are excluded, earlier shared, joiners unchanged, rejoin gap excluded', () => {
  const left = { memberId: 'L', periods: [{ from: '2026-09-01', to: '2026-09-10' }] };
  assert.equal(memberSharesOnDate(left, '2026-09-09', '2026-09-01'), true);
  assert.equal(memberSharesOnDate(left, '2026-09-10', '2026-09-01'), false);
  assert.equal(memberSharesOnDate(left, '2026-09-11', '2026-09-01'), false);
  assert.equal(memberSharesOnDate({ memberId: 'J', periods: [{ from: '2026-09-10', to: null }] }, '2026-09-02', '2026-09-01'), true);
  assert.equal(memberSharesOnDate({ memberId: 'N' }, '2026-09-30', '2026-09-01'), true);
  assert.equal(memberSharesOnDate({ memberId: 'F', activeFrom: '2026-09-01', activeTo: '2026-09-05' }, '2026-09-05', '2026-09-01'), false);
  const rejoin = { memberId: 'R', periods: [{ from: '2026-09-01', to: '2026-09-10' }, { from: '2026-09-20', to: null }] };
  for (const [day, want] of [[5, true], [10, false], [15, false], [19, false], [20, true], [25, true]] as const) assert.equal(memberSharesOnDate(rejoin, d(day), '2026-09-01'), want, `day ${day}`);
});

test('a member who left on the 10th shares only items dated strictly before the 10th (food + Common bill)', () => {
  const r = computePoolingBills(sepBase({
    expenses: [{ date: d(9), amountPaise: 3000 }, { date: d(10), amountPaise: 3000 }, { date: d(15), amountPaise: 3000 },
      { date: d(9), amountPaise: 100, splitMode: 'all_members' }, { date: d(15), amountPaise: 200, splitMode: 'all_members' }],
    orders: [...eats('A'), ...eats('L')],
    members: [{ memberId: 'A', periods: [{ from: '2026-01-01', to: null }] }, { memberId: 'L', periods: [{ from: '2026-01-01', to: '2026-09-10' }] }] }));
  assert.equal(line(r, 'L').sharePaise, 1500); assert.equal(line(r, 'L').allMembersSharePaise, 50);
  assert.equal(line(r, 'A').sharePaise, 7500); assert.equal(line(r, 'A').allMembersSharePaise, 250);
  assert.equal(r.unallocatedPaise, 0); assert.equal(r.allMembersUnallocatedPaise, 0);
  assert.equal(line(r, 'A').sharePaise + line(r, 'L').sharePaise, 9000);
  assert.ok(r.warnings.some(w => /on or after a member's leave date/.test(w)));
});

test('rejoin: items dated inside the gap are not charged, items before and after are', () => {
  const r = computePoolingBills(sepBase({
    expenses: [{ date: d(5), amountPaise: 2000 }, { date: d(10), amountPaise: 2000 }, { date: d(15), amountPaise: 2000 }, { date: d(25), amountPaise: 2000 }],
    orders: [...eats('A'), ...eats('R')],
    members: [{ memberId: 'A', periods: [{ from: '2026-01-01', to: null }] }, { memberId: 'R', periods: [{ from: '2026-01-01', to: '2026-09-10' }, { from: '2026-09-20', to: null }] }] }));
  assert.equal(line(r, 'R').sharePaise, 2000); // day 5 (1000) + day 25 (1000)
  assert.equal(line(r, 'A').sharePaise, 6000);
});

test('Ayurveda December: members who left Dec 1 get nothing from Dec 2 expenses; the rest is unallocated with a warning', () => {
  const left = (id: string) => ({ memberId: id, periods: [{ from: '2026-11-29', to: '2026-12-01' }] });
  const r = computePoolingBills({ year: 2026, month: 12, messCutMinDays: 5, messCutMode: 'consecutive', asOf: '2026-12-02',
    expenses: [{ date: '2026-12-02', amountPaise: 300000, splitMode: 'eaters' }, { date: '2026-12-02', amountPaise: 30000, splitMode: 'all_members' }],
    orders: [], members: [left('FUNU'), left('GINU')] });
  for (const id of ['FUNU', 'GINU']) { assert.equal(line(r, id).sharePaise, 0); assert.equal(line(r, id).allMembersSharePaise, 0); assert.equal(line(r, id).totalPaise, 0); }
  assert.equal(r.unallocatedPaise, 300000); assert.equal(r.allMembersUnallocatedPaise, 30000);
  assert.ok(r.warnings.some(w => /No chargeable days/.test(w))); assert.ok(r.warnings.some(w => /Common bill/.test(w)));
  // with one active member, that member carries the whole amount
  const r2 = computePoolingBills({ year: 2026, month: 12, messCutMinDays: 5, messCutMode: 'consecutive', asOf: '2026-12-02',
    expenses: [{ date: '2026-12-02', amountPaise: 300000, splitMode: 'eaters' }, { date: '2026-12-02', amountPaise: 30000, splitMode: 'all_members' }],
    orders: [], members: [left('FUNU'), left('GINU'), { memberId: 'NEW', periods: [{ from: '2026-12-02', to: null }] }] });
  assert.equal(line(r2, 'NEW').sharePaise, 300000); assert.equal(line(r2, 'NEW').allMembersSharePaise, 30000);
  assert.equal(r2.unallocatedPaise, 0); assert.equal(r2.allMembersUnallocatedPaise, 0);
  assert.equal(line(r2, 'FUNU').totalPaise, 0);
});

test('leave-date dependent maths never creates or loses money: shares + unallocated = expenses', () => {
  const r = computePoolingBills(sepBase({
    messCutMinDays: 6,
    expenses: [{ date: d(3), amountPaise: 1001 }, { date: d(12), amountPaise: 2003 }, { date: d(12), amountPaise: 301, splitMode: 'all_members' }, { date: d(28), amountPaise: 7 }, { date: d(28), amountPaise: 5, splitMode: 'all_members' }],
    orders: [...eats('A'), ...eats('B'), ...allDays.filter(n => n < 12).map(n => ({ memberId: 'L', date: d(n), status: 'active' }))],
    members: [{ memberId: 'A' }, { memberId: 'B', periods: [{ from: '2026-09-01', to: null }] }, { memberId: 'L', periods: [{ from: '2026-01-01', to: '2026-09-12' }] }] }));
  const shares = r.lines.reduce((s, l) => s + l.sharePaise, 0), common = r.lines.reduce((s, l) => s + l.allMembersSharePaise, 0);
  assert.equal(shares + r.unallocatedPaise, r.expenseTotalPaise);
  assert.equal(common + r.allMembersUnallocatedPaise, r.allMembersExpensePaise);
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
test('loader: admin-added amounts dated on/after the leave date are ignored for a left member only', async () => {
  const db = fakeDb({ expenses: [], orders: [], holiday_dates: [], holiday_settings: [],
    profiles: [{ id: 'A', full_name: 'A', role: 'employee', status: 'active', created_at: '2026-01-01T00:00:00Z' }, { id: 'L', full_name: 'L', role: 'employee', status: 'deleted', created_at: '2026-01-01T00:00:00Z' }],
    pooling_member_periods: [{ employee_id: 'A', joined_on: '2026-01-01', left_on: null }, { employee_id: 'L', joined_on: '2026-01-01', left_on: '2026-09-10' }],
    employee_adjustments: [{ employee_id: 'L', amount: 100, adjustment_date: d(9) }, { employee_id: 'L', amount: 200, adjustment_date: d(10) }, { employee_id: 'L', amount: 300, adjustment_date: d(12) }, { employee_id: 'A', amount: 50, adjustment_date: d(12) }, { employee_id: 'A', amount: 25, adjustment_date: d(9) }] });
  const inp = await loadPoolingInput(db, { canteenId: 'c', year: 2026, month: 9, messCutMinDays: 6 });
  const m = Object.fromEntries(inp.members.map(x => [x.memberId, x.adminAddedPaise]));
  assert.deepEqual(m, { A: 7500, L: 10000 });
});
