import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePoolingBills, normalizeBillingSettings, previousBillingPeriod, isCompletedPeriod, istBusinessDate, apportion, toPaise, DEFAULT_BILLING_SETTINGS, poolingExpenseSummaryPaise } from '../supabase/functions/_shared/poolingBilling.ts';

const d = (n: number) => `2026-09-${String(n).padStart(2, '0')}`;
// Sept 2026: 30 days. Helper: member eats on given days.
const orders = (id: string, days: number[], extra: any = {}) => days.map(n => ({ memberId: id, date: d(n), status: 'active', ...extra }));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const base = (over: any) => ({ year: 2026, month: 9, messCutMinDays: 6, expenses: [], orders: [], members: [{ memberId: 'A' }, { memberId: 'B' }], ...over });
const line = (r: any, id: string) => r.lines.find((l: any) => l.memberId === id);
const sum = (r: any) => r.lines.reduce((s: number, l: any) => s + l.sharePaise, 0);

test('defaults: absent settings row = exact standard/manual behaviour', () => {
  assert.deepEqual(normalizeBillingSettings(null), DEFAULT_BILLING_SETTINGS);
  assert.deepEqual(normalizeBillingSettings({}), { billingModel: 'standard', messCutMinDays: 6, messCutMode: 'any', billSendMode: 'manual' });
  assert.equal(normalizeBillingSettings({ mess_cut_mode: 'consecutive' }).messCutMode, 'consecutive');
  assert.equal(normalizeBillingSettings({ messCutMode: 'consecutive' }).messCutMode, 'consecutive');
  for (const bad of ['random', 'continuous', '', null, undefined]) assert.equal(normalizeBillingSettings({ mess_cut_mode: bad }).messCutMode, 'any', String(bad));
  assert.equal(normalizeBillingSettings({ billing_model: 'weird', bill_send_mode: 'x' }).billingModel, 'standard');
  assert.equal(normalizeBillingSettings({ billing_model: 'pooling', mess_cut_min_days: 4 }).messCutMinDays, 4);
  assert.equal(normalizeBillingSettings({ mess_cut_min_days: 0 }).messCutMinDays, 0); // 0 = no minimum (valid)
  for (const bad of [-1, 32, 1.5, null, '', 'x', undefined]) assert.equal(normalizeBillingSettings({ billing_model: 'pooling', mess_cut_min_days: bad }).messCutMinDays, 6, String(bad));
  for (const ok of [0, 1, 2, 3, 10, 31]) assert.equal(normalizeBillingSettings({ mess_cut_min_days: ok }).messCutMinDays, ok);
});

const daily = range(1, 30).map(n => ({ date: d(n), amountPaise: 3000 }));

test('below threshold (5 absent, nonconsecutive) -> no exclusion, full equal share', () => {
  const r = computePoolingBills(base({ expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30).filter(n => ![2, 9, 15, 21, 28].includes(n)))] }));
  assert.equal(r.messCutMode, 'any');
  assert.equal(line(r, 'B').absentDays, 5);
  assert.equal(line(r, 'B').messCutApplied, false);
  assert.equal(line(r, 'A').sharePaise, 45000); assert.equal(line(r, 'B').sharePaise, 45000);
});

test('equal to threshold (6 cumulative nonconsecutive) -> those days pooled among others', () => {
  const absent = [2, 5, 9, 15, 21, 28];
  const r = computePoolingBills(base({ expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30).filter(n => !absent.includes(n)))] }));
  const b = line(r, 'B');
  assert.equal(b.absentDays, 6); assert.equal(b.messCutApplied, true); assert.equal(b.chargeableDays, 24);
  assert.equal(b.sharePaise, 24 * 1500);
  assert.equal(line(r, 'A').sharePaise, 24 * 1500 + 6 * 3000);
  assert.equal(sum(r), 90000);
});

test('above threshold excludes all absent days', () => {
  const r = computePoolingBills(base({ expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 20))] }));
  assert.equal(line(r, 'B').excludedDays, 10);
  assert.equal(line(r, 'B').sharePaise, 20 * 1500);
});

test('cancelled and guest-only orders are not attendance; duplicate orders same date count once', () => {
  const others = range(3, 30);
  const r = computePoolingBills(base({ messCutMinDays: 2, expenses: [{ date: d(1), amountPaise: 1000 }, { date: d(2), amountPaise: 1000 }],
    orders: [...orders('A', [1, 2, ...others]), ...orders('A', [1]), ...orders('B', others), ...orders('B', [1], { status: 'cancelled' }), ...orders('B', [2], { guestOnly: true })] }));
  assert.equal(line(r, 'A').attendedDays, 30);
  assert.equal(line(r, 'B').absentDays, 2); assert.equal(line(r, 'B').messCutApplied, true);
  // monthly 2000 / 30 days; B (cut) is not charged on days 1-2, A takes those days alone
  assert.equal(line(r, 'A').sharePaise, 1067); assert.equal(line(r, 'B').sharePaise, 933); assert.equal(sum(r), 2000);
});

test('closure is NOT inferred from no orders: a day nobody ordered is a no-order day for everyone', () => {
  const r = computePoolingBills(base({ messCutMinDays: 1, expenses: [{ date: d(15), amountPaise: 600 }],
    orders: [...orders('A', range(1, 30).filter(n => n !== 15)), ...orders('B', range(1, 30).filter(n => n !== 15))] }));
  assert.equal(r.operatingDays.length, 30);
  assert.equal(line(r, 'A').absentDays, 1); assert.equal(line(r, 'A').messCutApplied, true);
  // monthly 600 / 30 = 20 per day; nobody chargeable on d15 -> that day's 20 is unallocated (never moved to cut members)
  assert.equal(line(r, 'A').sharePaise, 290); assert.equal(line(r, 'B').sharePaise, 290); assert.equal(r.unallocatedPaise, 20);
  assert.ok(r.warnings.some(w => /No orders on 1 day \(15\)/.test(w)));
  assert.equal(r.warnings.filter(w => /No orders/.test(w)).length, 1); // one grouped note, not one per day
  assert.deepEqual(r.issues, []); // diagnostics only: nothing shown to the admin as an error
});

test('declared holidays / weekly offs are not operating or no-order days; an expense dated on a holiday is part of the monthly total', () => {
  const sundays = [6, 13, 20, 27];
  const work = range(1, 30).filter(n => n !== 3 && !sundays.includes(n));
  const r = computePoolingBills(base({ messCutMinDays: 1, holidayDates: [d(3)], recurringWeekdays: [0], expenses: [{ date: d(3), amountPaise: 900 }],
    orders: [...orders('A', work), ...orders('B', work)] }));
  assert.equal(r.operatingDays.length, 25);
  assert.equal(line(r, 'A').absentDays, 0); assert.equal(line(r, 'A').messCutApplied, false);
  assert.equal(r.overheadExpensePaise, 0); assert.equal(r.expenseTotalPaise, 900);
  assert.equal(line(r, 'A').sharePaise, 450); assert.equal(line(r, 'B').sharePaise, 450);
});

test('no-order month: nobody charged, expense surfaced as unallocated', () => {
  const r = computePoolingBills(base({ expenses: [{ date: d(5), amountPaise: 12345 }] }));
  assert.equal(r.unallocatedPaise, 12345); assert.equal(sum(r), 0); assert.ok(r.warnings.length);
});

test('zero expense -> zero shares', () => {
  const r = computePoolingBills(base({ orders: orders('A', [1]) }));
  assert.equal(r.expenseTotalPaise, 0); assert.equal(sum(r), 0);
});

test('all members cut with zero chargeable days -> whole expense unallocated, nobody charged', () => {
  const r = computePoolingBills(base({ messCutMinDays: 6, expenses: [{ date: d(10), amountPaise: 500 }], orders: [] }));
  assert.equal(line(r, 'A').messCutApplied, true); assert.equal(line(r, 'A').chargeableDays, 0);
  assert.equal(sum(r), 0); assert.equal(r.unallocatedPaise, 500);
});

test('threshold is inclusive: default 6 no-order days triggers, 5 does not', () => {
  const mk = (absent: number) => computePoolingBills(base({ members: [{ memberId: 'A' }], expenses: daily, orders: orders('A', range(1, 30 - absent)) }));
  assert.equal(line(mk(5), 'A').messCutApplied, false); assert.equal(line(mk(5), 'A').sharePaise, 90000);
  assert.equal(line(mk(6), 'A').messCutApplied, true);
  // sole member cut: the 6 absent days have nobody chargeable -> 6/30 of the month is unallocated (not charged)
  assert.equal(line(mk(6), 'A').sharePaise, 72000); assert.equal(mk(6).unallocatedPaise, 18000);
});

test('rounding: total distributed exactly with stable largest remainder', () => {
  const r = computePoolingBills({ ...base({ members: [{ memberId: 'A' }, { memberId: 'B' }, { memberId: 'C' }] }), expenses: [{ date: d(1), amountPaise: 1000 }], orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30)), ...orders('C', range(1, 30))] });
  assert.deepEqual(r.lines.map((l: any) => l.sharePaise), [334, 333, 333]);
  const a = apportion(10, [{ key: 'x', weight: 1 }, { key: 'y', weight: 1 }, { key: 'z', weight: 1 }]);
  assert.equal([...a.values()].reduce((s, v) => s + v, 0), 10);
  assert.equal(toPaise('12.345'), 1235);
});

// Owner rule t53s243: pre-join and post-exit operating days count toward the mess-cut threshold.
test('join on day 21 (20 pre-join no-order days >= 6): mess cut, only eaten days charged', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A' }, { memberId: 'B', periods: [{ from: d(21) }] }], expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(21, 30))] }));
  const b = line(r, 'B'); assert.equal(b.windowDays, 30); assert.equal(b.absentDays, 20); assert.equal(b.messCutApplied, true);
  assert.equal(b.chargeableDays, 10); assert.equal(b.sharePaise, 10 * 1500); assert.equal(sum(r), 30 * 3000);
});
test('join in the last 5 days: qualifies for mess cut', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A' }, { memberId: 'B', periods: [{ from: d(26) }] }], expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(26, 30))] }));
  assert.equal(line(r, 'B').messCutApplied, true); assert.equal(line(r, 'B').chargeableDays, 5);
});
test('join on day 4 with no other absence (3 < 6): no mess cut, full month share', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A' }, { memberId: 'B', periods: [{ from: d(4) }] }], expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(4, 30))] }));
  const b = line(r, 'B'); assert.equal(b.absentDays, 3); assert.equal(b.messCutApplied, false);
  assert.equal(b.chargeableDays, 30); assert.equal(b.sharePaise, 30 * 1500);
});
test('removed on day 27 (3 post-exit days < 6): no mess cut, but shares only items dated before the leave day (engine v4)', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A' }, { memberId: 'B', periods: [{ from: '2026-01-01', to: d(27) }] }], expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 27))] }));
  assert.equal(line(r, 'B').messCutApplied, false); assert.equal(line(r, 'B').sharePaise, 26 * 1500); // items dated 27..30 (on/after leave day) are not B's; they fall to A
  assert.equal(line(r, 'A').sharePaise, 90000 - 26 * 1500);
});
test('post-exit + ordinary absence reaching 6 together: mess cut excludes all of them', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A' }, { memberId: 'B', periods: [{ from: '2026-01-01', to: d(25) }] }], expenses: daily,
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 25).filter(n => n !== 10))] }));
  const b = line(r, 'B'); assert.equal(b.absentDays, 6); assert.equal(b.messCutApplied, true); assert.equal(b.chargeableDays, 24);
  assert.equal(sum(r), 30 * 3000);
});
test('cohort: left before the month or joining after it is excluded; mid-month leaver kept; rejoin periods merge', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A' }, { memberId: 'OLD', periods: [{ from: '2026-01-01', to: '2026-08-31' }] },
    { memberId: 'FUT', periods: [{ from: '2026-10-01' }] }, { memberId: 'LEFT', periods: [{ from: '2026-01-01', to: d(12) }] },
    { memberId: 'RE', periods: [{ from: '2026-01-01', to: '2026-08-15' }, { from: d(2) }] }], expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('RE', range(2, 30))] }));
  assert.deepEqual(r.lines.map((l: any) => l.memberId).sort(), ['A', 'LEFT', 'RE']);
  assert.equal(line(r, 'LEFT').messCutApplied, true); // 18 post-exit days, no orders at all -> nothing charged
  assert.equal(line(r, 'RE').absentDays, 1); assert.equal(line(r, 'RE').chargeableDays, 30);
});
test('legacy activeFrom (no periods) follows the same whole-month rule', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A' }, { memberId: 'B', activeFrom: d(4) }], expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(4, 30))] }));
  assert.equal(line(r, 'B').chargeableDays, 30);
});

test('admin added amounts are member-specific, not pooled', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A', adminAddedPaise: 250 }, { memberId: 'B' }], expenses: [{ date: d(1), amountPaise: 1000 }], orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30))] }));
  assert.equal(line(r, 'A').totalPaise, 750); assert.equal(sum(r), 1000);
});

test('IST month rollover', () => {
  assert.equal(istBusinessDate(new Date('2026-09-30T18:29:59Z')), '2026-09-30');
  assert.equal(istBusinessDate(new Date('2026-09-30T18:30:00Z')), '2026-10-01');
  assert.deepEqual(previousBillingPeriod(new Date('2026-09-30T18:30:00Z')), { year: 2026, month: 9 });
  assert.deepEqual(previousBillingPeriod(new Date('2026-09-30T18:29:00Z')), { year: 2026, month: 8 });
  assert.deepEqual(previousBillingPeriod(new Date('2027-01-01T00:00:00Z')), { year: 2026, month: 12 });
  assert.equal(isCompletedPeriod(2026, 9, new Date('2026-09-30T12:00:00Z')), false);
  assert.equal(isCompletedPeriod(2026, 9, new Date('2026-10-01T00:00:00Z')), true);
});

test('special priced items are additive: pool shares unchanged, totals add member + guest specials, unknown member warned', () => {
  const o = [...orders('A', range(1, 30)), ...orders('B', range(1, 30))];
  const plain = computePoolingBills(base({ expenses: daily, orders: o }));
  const r = computePoolingBills(base({ expenses: daily, orders: o, specials: { A: { memberPaise: 7650, guestPaise: 2550 }, Z: { memberPaise: 100, guestPaise: 0 } } }));
  assert.deepEqual(r.lines.map((l: any) => l.sharePaise), plain.lines.map((l: any) => l.sharePaise)); // never deducted from the pool
  assert.equal(sum(r) + r.unallocatedPaise, 90000);
  assert.equal(line(r, 'A').totalPaise, line(r, 'A').sharePaise + 10200);
  assert.equal(line(r, 'A').specialGuestPaise, 2550); // guest special billed to the ordering member
  assert.equal(line(r, 'B').totalPaise, line(r, 'B').sharePaise);
  assert.equal(line(r, 'B').specialMemberPaise, 0);
  assert.ok(r.warnings.some((w: string) => /Special item charges for 1 member/.test(w)));
  assert.ok(r.issues.some((w: string) => /Special item charges for 1 member/.test(w))); // money problem stays visible
  // negative/fractional garbage is sanitised to integer paise >= 0
  const g = computePoolingBills(base({ expenses: daily, orders: o, specials: { A: { memberPaise: -5, guestPaise: 10.6 } } }));
  assert.equal(line(g, 'A').specialMemberPaise, 0); assert.equal(line(g, 'A').specialGuestPaise, 11);
});

// ---- running-month draft (asOf) ----
test('asOf day 7: the 23 future days are never operating / no-order / mess-cut days', () => {
  // B ate nothing after day 7 in the full month view would be cut; as of day 7 B ate 1..5 only (2 absent < 6).
  const inp = base({ expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 5))] });
  const r = computePoolingBills({ ...inp, asOf: d(7) });
  assert.equal(r.periodEnd, d(7)); assert.equal(r.operatingDays.length, 7);
  assert.equal(line(r, 'B').windowDays, 7); assert.equal(line(r, 'B').absentDays, 2); assert.equal(line(r, 'B').messCutApplied, false);
  assert.equal(r.expenseTotalPaise, 7 * 3000); assert.equal(sum(r), 21000); // future expenses/orders excluded
  assert.equal(line(r, 'A').attendedDays, 7);
  const full = computePoolingBills(inp); assert.equal(line(full, 'B').messCutApplied, true); assert.equal(full.operatingDays.length, 30);
});
test('asOf: pre-join elapsed days count toward the threshold; later joiners / post-asOf exits are not counted', () => {
  const r = computePoolingBills(base({ asOf: d(10), messCutMinDays: 6, expenses: daily, orders: [...orders('A', range(1, 10)), ...orders('C', range(7, 10)), ...orders('D', range(1, 10))],
    members: [{ memberId: 'A' }, { memberId: 'C', periods: [{ from: d(7) }] }, { memberId: 'D', periods: [{ from: d(1), to: d(20) }] }, { memberId: 'F', periods: [{ from: d(15) }] }] }));
  assert.equal(line(r, 'C').absentDays, 6); assert.equal(line(r, 'C').messCutApplied, true); // 6 elapsed pre-join days
  assert.equal(line(r, 'D').absentDays, 0); // leaves on day 20: no post-exit days yet
  assert.equal(line(r, 'F'), undefined); // joins after the cutoff
  const x = computePoolingBills(base({ asOf: d(25), expenses: [], orders: orders('D', range(1, 20)), members: [{ memberId: 'D', periods: [{ from: d(1), to: d(20) }] }] }));
  assert.equal(line(x, 'D').absentDays, 5); // elapsed post-exit days 21..25 only
});
test('asOf omitted or >= month end: identical to the completed-month result', () => {
  const inp = base({ expenses: [...daily, { date: d(31 - 1), amountPaise: 777 }], orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 20))], holidayDates: [d(3)], recurringWeekdays: [0] });
  const full = computePoolingBills(inp);
  assert.deepEqual(computePoolingBills({ ...inp, asOf: d(30) }), full);
  assert.deepEqual(computePoolingBills({ ...inp, asOf: '2026-10-05' }), full);
  assert.throws(() => computePoolingBills({ ...inp, asOf: '2026-08-31' }), /as-of/); assert.throws(() => computePoolingBills({ ...inp, asOf: 'x' as any }), /as-of/);
});

// ---- Approved method B (t74s334): monthly total / operating days, each day shared by members chargeable that day ----
const R3000 = 300000;
test('method B: Rs3000/30 days, A ate 1 day, B 30 -> A Rs50, B Rs2950, whatever the expense dates', () => {
  const ord = [...orders('A', [1]), ...orders('B', range(1, 30))];
  for (const expenses of [[{ date: d(1), amountPaise: R3000 }], [{ date: d(2), amountPaise: R3000 }], range(1, 30).map(n => ({ date: d(n), amountPaise: 10000 }))]) {
    const r = computePoolingBills(base({ expenses, orders: ord }));
    assert.equal(line(r, 'A').chargeableDays, 1); assert.equal(line(r, 'A').messCutApplied, true);
    assert.equal(line(r, 'A').sharePaise, 5000); assert.equal(line(r, 'B').sharePaise, 295000); assert.equal(r.unallocatedPaise, 0);
  }
});
test('method B: A ate 10 days, B 30 -> A Rs500, B Rs2500; identical monthly totals give identical shares for any dates', () => {
  const ord = [...orders('A', range(1, 10)), ...orders('B', range(1, 30))];
  const a = computePoolingBills(base({ expenses: [{ date: d(30), amountPaise: R3000 }], orders: ord }));
  assert.equal(line(a, 'A').sharePaise, 50000); assert.equal(line(a, 'B').sharePaise, 250000);
  const b = computePoolingBills(base({ expenses: [{ date: d(5), amountPaise: 100000 }, { date: d(20), amountPaise: 200000 }], orders: ord }));
  assert.deepEqual(b.lines.map((l: any) => l.sharePaise), a.lines.map((l: any) => l.sharePaise));
});
test('method B: holidays / weekly offs are excluded from the operating-day denominator', () => {
  const work = range(1, 30).filter(n => ![6, 13, 20, 27, 3].includes(n)); // 25 operating days
  const r = computePoolingBills(base({ holidayDates: [d(3)], recurringWeekdays: [0], expenses: [{ date: d(3), amountPaise: 250000 }], orders: [...orders('A', work.slice(0, 5)), ...orders('B', work)] }));
  assert.equal(r.operatingDays.length, 25); // 10000/day: A 5 days shared (5000 each), B alone on the other 20 days
  assert.equal(line(r, 'A').sharePaise, 25000); assert.equal(line(r, 'B').sharePaise, 225000);
});
test('method B: no operating days / days with nobody chargeable -> unallocated for review, never divided by zero or shifted', () => {
  const all = computePoolingBills(base({ recurringWeekdays: [0, 1, 2, 3, 4, 5, 6], expenses: [{ date: d(4), amountPaise: 777 }], orders: orders('A', [4]) }));
  assert.equal(all.operatingDays.length, 0); assert.equal(all.unallocatedPaise, 777); assert.equal(sum(all), 0);
  const gap = computePoolingBills(base({ expenses: [{ date: d(1), amountPaise: R3000 }], orders: [...orders('A', range(1, 10)), ...orders('B', range(1, 10))] }));
  assert.equal(sum(gap) + gap.unallocatedPaise, R3000); assert.equal(gap.unallocatedPaise, 200000); assert.equal(line(gap, 'A').sharePaise, 50000);
});
test('method B: odd paise are distributed exactly and deterministically (repeatable)', () => {
  const inp = base({ members: [{ memberId: 'A' }, { memberId: 'B' }, { memberId: 'C' }], expenses: [{ date: d(9), amountPaise: 100001 }], orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30)), ...orders('C', range(3, 30))] });
  const r1 = computePoolingBills(inp), r2 = computePoolingBills(JSON.parse(JSON.stringify(inp)));
  assert.equal(sum(r1) + r1.unallocatedPaise, 100001); assert.deepEqual(r1.lines, r2.lines);
  for (const l of r1.lines) assert.ok(Number.isInteger(l.sharePaise));
});
test('threshold 0 / 6 / 31: 0 cuts any actual no-order day, 31 keeps a full share with 29 absences, 6 unchanged', () => {
  const ord = [...orders('A', [1]), ...orders('B', range(1, 30))];
  const t = (n: number) => computePoolingBills(base({ messCutMinDays: n, expenses: [{ date: d(1), amountPaise: R3000 }], orders: ord }));
  assert.equal(line(t(0), 'A').messCutApplied, true); assert.equal(line(t(0), 'A').sharePaise, 5000);
  assert.equal(line(t(0), 'B').messCutApplied, false); assert.equal(line(t(0), 'B').excludedDays, 0); // nobody absent: nothing to cut
  assert.equal(line(t(6), 'A').sharePaise, 5000);
  assert.equal(line(t(31), 'A').absentDays, 29); assert.equal(line(t(31), 'A').messCutApplied, false); assert.equal(line(t(31), 'A').sharePaise, 150000);
  const one = computePoolingBills(base({ messCutMinDays: 0, expenses: [{ date: d(1), amountPaise: R3000 }], orders: [...orders('A', range(2, 30)), ...orders('B', range(1, 30))] }));
  assert.equal(line(one, 'A').excludedDays, 1); assert.equal(line(one, 'A').sharePaise, 145000);
});
test('method B with asOf: denominator = elapsed operating days, only expenses <= asOf; pre-join elapsed days count', () => {
  const r = computePoolingBills(base({ asOf: d(10), expenses: [{ date: d(2), amountPaise: 100000 }, { date: d(25), amountPaise: 999999 }],
    orders: [...orders('A', range(1, 10)), ...orders('C', range(7, 30))], members: [{ memberId: 'A' }, { memberId: 'C', periods: [{ from: d(7) }] }, { memberId: 'F', periods: [{ from: d(15) }] }] }));
  assert.equal(r.operatingDays.length, 10); assert.equal(r.expenseTotalPaise, 100000);
  assert.equal(line(r, 'C').absentDays, 6); assert.equal(line(r, 'C').chargeableDays, 4); // 6 pre-join days -> cut
  assert.equal(line(r, 'A').sharePaise, 80000); assert.equal(line(r, 'C').sharePaise, 20000); assert.equal(line(r, 'F'), undefined);
});
test('specials + admin added stay additive on top of the pool share (never deducted from expenses)', () => {
  const r = computePoolingBills(base({ members: [{ memberId: 'A', adminAddedPaise: 700 }, { memberId: 'B' }], specials: { A: { memberPaise: 300, guestPaise: 200 } },
    expenses: [{ date: d(1), amountPaise: R3000 }], orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30))] }));
  assert.equal(line(r, 'A').sharePaise, 150000); assert.equal(line(r, 'A').totalPaise, 151200); assert.equal(sum(r), R3000);
});

// ---- t73: attendance from orders made by the member OR by an admin on their behalf (real loader) ----
import { loadPoolingInput } from '../supabase/functions/_shared/poolingInputs.ts';
function fakeDb(tables: Record<string, any[]>) {
  return { from(t: string) { const q: any = { select: () => q, eq: () => q, gte: () => q, lte: () => q, then: (res: any) => res({ data: tables[t] || [], error: null }) }; return q; } };
}
const prof = (id: string) => ({ id, full_name: id, role: 'employee', status: 'active', created_at: '2026-01-01T00:00:00Z' });
async function load(orders: any[]) {
  const db = fakeDb({ expenses: [{ id: 'e', expense_date: d(1), amount: 3000 }], orders, profiles: [prof('A'), prof('B')], holiday_dates: [], holiday_settings: [], employee_adjustments: [],
    pooling_member_periods: [{ employee_id: 'A', joined_on: '2026-01-01', left_on: null }, { employee_id: 'B', joined_on: '2026-01-01', left_on: null }] });
  const inp = await loadPoolingInput(db, { canteenId: 'c', year: 2026, month: 9, messCutMinDays: 6 }); return { inp, r: computePoolingBills(inp) };
}
const bFull = range(1, 30).map(n => ({ id: `b${n}`, employee_id: 'B', ordered_for: d(n), status: 'active', order_items: [{ item_source: 'employee', quantity: 1 }] }));
test('attendance: an admin-placed order counts exactly like the member\'s own order', async () => {
  const self = await load([...bFull, { id: 'a', employee_id: 'A', ordered_for: d(3), status: 'active', order_source: 'employee', order_items: [{ item_source: 'employee', quantity: 1 }] }]);
  const admin = await load([...bFull, { id: 'a', employee_id: 'A', ordered_for: d(3), status: 'active', order_source: 'admin', order_items: [{ item_source: 'admin', quantity: 1 }] }]);
  assert.equal(line(admin.r, 'A').attendedDays, 1); assert.deepEqual(admin.r.lines, self.r.lines); assert.equal(line(admin.r, 'A').sharePaise, 5000);
});
test('attendance: a cancelled order is no attendance and no charge', async () => {
  const { r } = await load([...bFull, { id: 'a', employee_id: 'A', ordered_for: d(3), status: 'cancelled', order_items: [{ item_source: 'admin', quantity: 1, pooling_special: true, pooling_special_unit_paise: 900 }] }]);
  assert.equal(line(r, 'A').attendedDays, 0); assert.equal(line(r, 'A').sharePaise, 0); assert.equal(line(r, 'A').specialMemberPaise, 0);
});
test('attendance: guest-only order is not member attendance; guest specials charged to the ordering member', async () => {
  const { r } = await load([...bFull, { id: 'a', employee_id: 'A', ordered_for: d(3), status: 'active', order_items: [{ item_source: 'guest', quantity: 2, pooling_special: true, pooling_special_unit_paise: 500 }] }]);
  assert.equal(line(r, 'A').attendedDays, 0); assert.equal(line(r, 'A').specialGuestPaise, 1000); assert.equal(line(r, 'A').totalPaise, 1000);
});
test('attendance: mixed member+guest items = 1 day; member and guest specials both billed to the member (not the admin)', async () => {
  const { r } = await load([...bFull, { id: 'a', employee_id: 'A', ordered_for: d(3), status: 'active', order_source: 'admin', order_items: [{ item_source: 'admin', quantity: 1, pooling_special: true, pooling_special_unit_paise: 300 }, { item_source: 'guest', quantity: 1, pooling_special: true, pooling_special_unit_paise: 400 }] }, { id: 'a2', employee_id: 'A', ordered_for: d(3), status: 'active', order_items: [{ item_source: 'employee', quantity: 1 }] }]);
  assert.equal(line(r, 'A').attendedDays, 1); assert.equal(line(r, 'A').specialMemberPaise, 300); assert.equal(line(r, 'A').specialGuestPaise, 400);
  assert.deepEqual(r.lines.map((l: any) => l.memberId).sort(), ['A', 'B']);
});
test('attendance: an order with no items is excluded', async () => {
  const { r } = await load([...bFull, { id: 'a', employee_id: 'A', ordered_for: d(3), status: 'active', order_items: [] }]);
  assert.equal(line(r, 'A').attendedDays, 0); assert.equal(line(r, 'A').sharePaise, 0);
});

test('negative admin-added deducts only that member by exactly 20; others unchanged', () => {
  const r = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 10000 }],
    orders: [...orders('A', [1]), ...orders('B', [1])],
    members: [{ memberId: 'A', adminAddedPaise: -2000 }, { memberId: 'B' }],
  }));
  assert.equal(line(r, 'A').sharePaise, 5000);
  assert.equal(line(r, 'A').adminAddedPaise, -2000);
  assert.equal(line(r, 'A').totalPaise, 3000);
  assert.equal(line(r, 'B').adminAddedPaise, 0);
  assert.equal(line(r, 'B').totalPaise, line(r, 'B').sharePaise);
});

test('positive admin-added still increases only that member', () => {
  const r = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 10000 }],
    orders: [...orders('A', [1]), ...orders('B', [1])],
    members: [{ memberId: 'A', adminAddedPaise: 2000 }, { memberId: 'B' }],
  }));
  assert.equal(line(r, 'A').totalPaise, line(r, 'A').sharePaise + 2000);
  assert.equal(line(r, 'B').totalPaise, line(r, 'B').sharePaise);
});

test('admin deduction larger than the member share clamps the bill total at 0', () => {
  const r = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 10000 }],
    orders: [...orders('A', [1]), ...orders('B', [1])],
    members: [{ memberId: 'A', adminAddedPaise: -99999 }, { memberId: 'B' }],
  }));
  assert.equal(line(r, 'A').totalPaise, 0);
  assert.ok(r.warnings.some((w: string) => /clamped/i.test(w)));
  assert.equal(line(r, 'B').totalPaise, line(r, 'B').sharePaise);
});



// ---- mess cut mode: consecutive vs any days ----
test('any days (default) with a 5-day run + scattered days: all no-order days cut when threshold is 5', () => {
  const absent = [5, 6, 7, 8, 9, 15, 22];
  const r = computePoolingBills(base({ messCutMinDays: 5, messCutMode: 'any', expenses: daily,
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30).filter(n => !absent.includes(n)))] }));
  assert.equal(r.messCutMode, 'any');
  assert.equal(line(r, 'B').absentDays, 7); assert.equal(line(r, 'B').messCutApplied, true);
  assert.equal(line(r, 'B').excludedDays, 7); assert.equal(line(r, 'B').chargeableDays, 23);
});

test('consecutive N=5: a 5-day run is cut; a 4-day run is not', () => {
  const five = computePoolingBills(base({ messCutMinDays: 5, messCutMode: 'consecutive', expenses: daily,
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30).filter(n => ![5, 6, 7, 8, 9].includes(n)))] }));
  assert.equal(line(five, 'B').absentDays, 5); assert.equal(line(five, 'B').messCutApplied, true);
  assert.equal(line(five, 'B').excludedDays, 5); assert.equal(line(five, 'B').chargeableDays, 25);
  const four = computePoolingBills(base({ messCutMinDays: 5, messCutMode: 'consecutive', expenses: daily,
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30).filter(n => ![5, 6, 7, 8].includes(n)))] }));
  assert.equal(line(four, 'B').absentDays, 4); assert.equal(line(four, 'B').messCutApplied, false);
  assert.equal(line(four, 'B').excludedDays, 0); assert.equal(line(four, 'B').chargeableDays, 30);
});

test('consecutive: 5-day run plus later scattered days -> only the run is dropped', () => {
  const absent = [5, 6, 7, 8, 9, 15, 22];
  const r = computePoolingBills(base({ messCutMinDays: 5, messCutMode: 'consecutive', expenses: daily,
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30).filter(n => !absent.includes(n)))] }));
  assert.equal(line(r, 'B').absentDays, 7); assert.equal(line(r, 'B').messCutApplied, true);
  assert.equal(line(r, 'B').excludedDays, 5); assert.equal(line(r, 'B').chargeableDays, 25); // 23 eaten + 15 + 22
});

test('consecutive: two qualifying runs in one month are both dropped', () => {
  const absent = [...range(1, 5), ...range(15, 20)];
  const r = computePoolingBills(base({ messCutMinDays: 5, messCutMode: 'consecutive', expenses: daily,
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30).filter(n => !absent.includes(n)))] }));
  assert.equal(line(r, 'B').absentDays, 11); assert.equal(line(r, 'B').excludedDays, 11);
  assert.equal(line(r, 'B').messCutApplied, true); assert.equal(line(r, 'B').chargeableDays, 19);
});

test('consecutive: a holiday or weekly off inside a run is skipped and does not break it', () => {
  // Sept 2026: day 6 is Sunday. Days 4,5,7,8,9 are 5 consecutive *operating* absences if Sunday is a weekly off.
  const weekly = computePoolingBills(base({ messCutMinDays: 5, messCutMode: 'consecutive', recurringWeekdays: [0], expenses: daily.filter(e => e.date !== d(6)),
    orders: [...orders('A', range(1, 30).filter(n => n !== 6)), ...orders('B', range(1, 30).filter(n => ![4, 5, 6, 7, 8, 9].includes(n)))] }));
  assert.equal(weekly.operatingDays.includes(d(6)), false);
  assert.equal(line(weekly, 'B').absentDays, 5); assert.equal(line(weekly, 'B').excludedDays, 5); assert.equal(line(weekly, 'B').messCutApplied, true);
  // Holiday on day 7 between 5-6 and 8-9-10: five operating absences 5,6,8,9,10.
  const hol = computePoolingBills(base({ messCutMinDays: 5, messCutMode: 'consecutive', holidayDates: [d(7)], expenses: daily.filter(e => e.date !== d(7)),
    orders: [...orders('A', range(1, 30).filter(n => n !== 7)), ...orders('B', range(1, 30).filter(n => ![5, 6, 7, 8, 9, 10].includes(n)))] }));
  assert.equal(hol.operatingDays.includes(d(7)), false);
  assert.equal(line(hol, 'B').absentDays, 5); assert.equal(line(hol, 'B').excludedDays, 5); assert.equal(line(hol, 'B').messCutApplied, true);
});

test('consecutive threshold 0: every no-order day is dropped, same as any days', () => {
  const absent = [2, 9, 15];
  const inp = { messCutMinDays: 0, expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30).filter(n => !absent.includes(n)))] };
  const any = computePoolingBills(base({ ...inp, messCutMode: 'any' }));
  const cons = computePoolingBills(base({ ...inp, messCutMode: 'consecutive' }));
  assert.equal(line(any, 'B').excludedDays, 3); assert.equal(line(cons, 'B').excludedDays, 3);
  assert.equal(line(cons, 'B').chargeableDays, line(any, 'B').chargeableDays);
  assert.equal(line(cons, 'B').sharePaise, line(any, 'B').sharePaise);
});

test('consecutive asOf draft: a run is only counted on days up to asOf', () => {
  // Absent 3-10 (8 calendar days). At asOf day 7 the run is 3..7 = 5 days -> cut those 5. Future days are not in the window.
  const r = computePoolingBills(base({ asOf: d(7), messCutMinDays: 5, messCutMode: 'consecutive', expenses: daily.filter(e => Number(e.date.slice(8)) <= 7),
    orders: [...orders('A', range(1, 7)), ...orders('B', [1, 2])] }));
  assert.equal(r.operatingDays.length, 7);
  assert.equal(line(r, 'B').absentDays, 5); assert.equal(line(r, 'B').excludedDays, 5); assert.equal(line(r, 'B').messCutApplied, true);
  assert.equal(line(r, 'B').chargeableDays, 2);
  // Same absences but asOf day 6: run is only 4 days -> no cut yet.
  const early = computePoolingBills(base({ asOf: d(6), messCutMinDays: 5, messCutMode: 'consecutive', expenses: daily.filter(e => Number(e.date.slice(8)) <= 6),
    orders: [...orders('A', range(1, 6)), ...orders('B', [1, 2])] }));
  assert.equal(line(early, 'B').absentDays, 4); assert.equal(line(early, 'B').messCutApplied, false); assert.equal(line(early, 'B').chargeableDays, 6);
});

test('eaters-only expenses leave Common bill at zero (existing split unchanged)', () => {
  const r = computePoolingBills(base({ expenses: daily, orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30))] }));
  assert.equal(r.allMembersExpensePaise, 0); assert.equal(r.allMembersUnallocatedPaise, 0);
  assert.equal(line(r, 'A').allMembersSharePaise, 0); assert.equal(line(r, 'B').allMembersSharePaise, 0);
  assert.equal(line(r, 'A').sharePaise, 45000);
});

test('Common bill: equal split includes a zero-order member; food pool is unchanged', () => {
  const r = computePoolingBills(base({
    members: [{ memberId: 'A' }, { memberId: 'B' }, { memberId: 'C' }],
    expenses: [
      { date: d(1), amountPaise: 90000, splitMode: 'eaters' },
      { date: d(2), amountPaise: 30000, splitMode: 'all_members' },
    ],
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30))],
  }));
  assert.equal(r.expenseTotalPaise, 90000); assert.equal(r.allMembersExpensePaise, 30000);
  assert.equal(line(r, 'A').sharePaise, 45000); assert.equal(line(r, 'B').sharePaise, 45000); assert.equal(line(r, 'C').sharePaise, 0);
  assert.equal(line(r, 'A').allMembersSharePaise, 10000);
  assert.equal(line(r, 'B').allMembersSharePaise, 10000);
  assert.equal(line(r, 'C').allMembersSharePaise, 10000);
  assert.equal(line(r, 'C').attendedDays, 0); assert.equal(line(r, 'C').messCutApplied, true);
  assert.equal(line(r, 'C').totalPaise, 10000);
});

test('Common bill is not reduced by mess cut', () => {
  const r = computePoolingBills(base({
    messCutMinDays: 6,
    expenses: [
      { date: d(1), amountPaise: 10000, splitMode: 'eaters' },
      { date: d(2), amountPaise: 3000, splitMode: 'all_members' },
    ],
    orders: orders('A', range(1, 30)), // B never eats -> mess cut, food share 0
  }));
  assert.equal(line(r, 'B').messCutApplied, true); assert.equal(line(r, 'B').sharePaise, 0);
  assert.equal(line(r, 'A').sharePaise, 10000);
  assert.equal(line(r, 'A').allMembersSharePaise, 1500); assert.equal(line(r, 'B').allMembersSharePaise, 1500);
  assert.equal(line(r, 'B').totalPaise, 1500);
});

test('all-cut month still allocates Common bill; food pool stays unallocated', () => {
  const r = computePoolingBills(base({
    messCutMinDays: 6,
    expenses: [
      { date: d(10), amountPaise: 500, splitMode: 'eaters' },
      { date: d(11), amountPaise: 900, splitMode: 'all_members' },
    ],
    orders: [],
  }));
  assert.equal(r.unallocatedPaise, 500); assert.equal(sum(r), 0);
  assert.equal(r.allMembersExpensePaise, 900); assert.equal(r.allMembersUnallocatedPaise, 0);
  assert.equal(line(r, 'A').allMembersSharePaise, 450); assert.equal(line(r, 'B').allMembersSharePaise, 450);
  assert.equal(line(r, 'A').totalPaise, 450);
});

test('Common bill rounding: shares sum exactly (largest remainder by member id)', () => {
  const r = computePoolingBills(base({
    members: [{ memberId: 'A' }, { memberId: 'B' }, { memberId: 'C' }],
    expenses: [{ date: d(1), amountPaise: 1000, splitMode: 'all_members' }],
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30)), ...orders('C', range(1, 30))],
  }));
  assert.deepEqual([line(r, 'A').allMembersSharePaise, line(r, 'B').allMembersSharePaise, line(r, 'C').allMembersSharePaise], [334, 333, 333]);
  assert.equal(r.lines.reduce((s: number, l: any) => s + l.allMembersSharePaise, 0), 1000);
});

test('Common bill asOf draft only includes expenses dated on or before asOf', () => {
  const r = computePoolingBills(base({
    asOf: d(7),
    expenses: [
      { date: d(5), amountPaise: 3000, splitMode: 'all_members' },
      { date: d(10), amountPaise: 9000, splitMode: 'all_members' },
    ],
    orders: [...orders('A', range(1, 7)), ...orders('B', range(1, 7))],
  }));
  assert.equal(r.allMembersExpensePaise, 3000);
  assert.equal(line(r, 'A').allMembersSharePaise + line(r, 'B').allMembersSharePaise, 3000);
});

test('never-eater with only Common bill is publishable (total > 0, food share 0)', () => {
  const r = computePoolingBills(base({
    messCutMinDays: 6,
    expenses: [
      { date: d(1), amountPaise: 400, splitMode: 'all_members' },
      { date: d(2), amountPaise: 200, splitMode: 'all_members' }, // combined
    ],
    orders: orders('A', range(1, 30)),
  }));
  const b = line(r, 'B');
  assert.equal(b.sharePaise, 0); assert.equal(b.messCutApplied, true);
  assert.equal(r.allMembersExpensePaise, 600); assert.equal(b.allMembersSharePaise, 300);
  assert.equal(b.totalPaise, 300); assert.ok(b.totalPaise > 0);
  // mid-month joiner gets the same equal share (no pro-rata)
  const mid = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 900, splitMode: 'all_members' }],
    members: [{ memberId: 'A' }, { memberId: 'B', periods: [{ from: d(21) }] }],
    orders: orders('A', range(1, 30)),
  }));
  assert.equal(line(mid, 'A').allMembersSharePaise, 450);
  assert.equal(line(mid, 'B').allMembersSharePaise, 450);
});

test('missing splitMode defaults to eaters', () => {
  const r = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 1000 }],
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30))],
  }));
  assert.equal(r.expenseTotalPaise, 1000); assert.equal(r.allMembersExpensePaise, 0);
  assert.equal(line(r, 'A').sharePaise, 500);
});

test('fixed-price specials are unchanged when shared-cost fields are empty', () => {
  const r = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 1000 }],
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30))],
    specials: { A: { memberPaise: 200, guestPaise: 50 } },
  }));
  assert.equal(line(r, 'A').specialMemberPaise, 200);
  assert.equal(line(r, 'A').specialGuestPaise, 50);
  assert.equal(line(r, 'A').sharedSpecialPaise, 0);
  assert.equal(line(r, 'A').specialPending, false);
  assert.equal(line(r, 'A').totalPaise, line(r, 'A').sharePaise + 250);
  assert.deepEqual(r.pendingSharedSpecials, []);
});

test('shared cost splits equally among 2 members and among 5 members', () => {
  const two = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 0 }].filter(() => false),
    orders: [...orders('A', [1]), ...orders('B', [1])],
    sharedSpecialOrders: [
      { memberId: 'A', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'B', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
    ],
    sharedSpecialCosts: [{ date: d(1), itemCode: 'biryani', totalPaise: 1000 }],
  }));
  assert.equal(line(two, 'A').sharedSpecialPaise, 500);
  assert.equal(line(two, 'B').sharedSpecialPaise, 500);
  assert.equal(line(two, 'A').totalPaise, 500);
  assert.equal(line(two, 'B').totalPaise, 500);
  assert.equal(line(two, 'A').specialPending, false);
  assert.match(line(two, 'A').specialLines[0].label, /Biryani/);

  const five = computePoolingBills(base({
    members: [{ memberId: 'A' }, { memberId: 'B' }, { memberId: 'C' }, { memberId: 'D' }, { memberId: 'E' }],
    orders: ['A', 'B', 'C', 'D', 'E'].flatMap(id => orders(id, [1])),
    sharedSpecialOrders: ['A', 'B', 'C', 'D', 'E'].map(id => ({ memberId: id, date: d(1), itemCode: 'fish', itemName: 'Fish' })),
    sharedSpecialCosts: [{ date: d(1), itemCode: 'fish', totalPaise: 1000 }],
  }));
  assert.deepEqual(['A', 'B', 'C', 'D', 'E'].map(id => line(five, id).sharedSpecialPaise), [200, 200, 200, 200, 200]);
  assert.equal(five.lines.reduce((s: number, l: any) => s + l.sharedSpecialPaise, 0), 1000);
});

test('quantity greater than 1 and a member plus their guests still count as one share', () => {
  const r = computePoolingBills(base({
    orders: [...orders('A', [1]), ...orders('B', [1])],
    // two rows for A (member item + guest item, or qty>1 represented twice) must still be one share
    sharedSpecialOrders: [
      { memberId: 'A', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'A', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'B', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
    ],
    sharedSpecialCosts: [{ date: d(1), itemCode: 'biryani', totalPaise: 1000 }],
  }));
  assert.equal(line(r, 'A').sharedSpecialPaise, 500);
  assert.equal(line(r, 'B').sharedSpecialPaise, 500);
});

test('cancelled or omitted shared-cost orders are excluded from the split', () => {
  const r = computePoolingBills(base({
    orders: [...orders('A', [1]), ...orders('B', [1], { status: 'cancelled' })],
    sharedSpecialOrders: [
      { memberId: 'A', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
    ],
    sharedSpecialCosts: [{ date: d(1), itemCode: 'biryani', totalPaise: 1000 }],
  }));
  assert.equal(line(r, 'A').sharedSpecialPaise, 1000);
  assert.equal(line(r, 'B').sharedSpecialPaise, 0);
  assert.equal(line(r, 'B').specialPending, false);
});

test('pending shared-cost total marks amount pending and does not add a share', () => {
  const r = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 1000 }],
    orders: [...orders('A', [1]), ...orders('B', [1])],
    sharedSpecialOrders: [
      { memberId: 'A', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'B', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
    ],
  }));
  assert.equal(line(r, 'A').specialPending, true);
  assert.equal(line(r, 'B').specialPending, true);
  assert.equal(line(r, 'A').sharedSpecialPaise, 0);
  assert.equal(line(r, 'A').totalPaise, line(r, 'A').sharePaise);
  assert.equal(r.pendingSharedSpecials.length, 1);
  assert.equal(r.pendingSharedSpecials[0].memberCount, 2);
  assert.ok(r.issues.some((i: string) => /amount pending|Shared cost pending/i.test(i)));
  // Entering 0 is a real total, not pending
  const zero = computePoolingBills(base({
    orders: [...orders('A', [1]), ...orders('B', [1])],
    sharedSpecialOrders: [
      { memberId: 'A', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'B', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
    ],
    sharedSpecialCosts: [{ date: d(1), itemCode: 'biryani', totalPaise: 0 }],
  }));
  assert.equal(line(zero, 'A').specialPending, false);
  assert.equal(line(zero, 'A').sharedSpecialPaise, 0);
  assert.deepEqual(zero.pendingSharedSpecials, []);
});

test('shared cost uses largest-remainder paise rounding', () => {
  const r = computePoolingBills(base({
    members: [{ memberId: 'A' }, { memberId: 'B' }, { memberId: 'C' }],
    orders: [...orders('A', [1]), ...orders('B', [1]), ...orders('C', [1])],
    sharedSpecialOrders: ['A', 'B', 'C'].map(id => ({ memberId: id, date: d(1), itemCode: 'fish', itemName: 'Fish' })),
    sharedSpecialCosts: [{ date: d(1), itemCode: 'fish', totalPaise: 1000 }],
  }));
  assert.deepEqual([line(r, 'A').sharedSpecialPaise, line(r, 'B').sharedSpecialPaise, line(r, 'C').sharedSpecialPaise], [334, 333, 333]);
  assert.equal(r.lines.reduce((s: number, l: any) => s + l.sharedSpecialPaise, 0), 1000);
});

test('shared cost asOf ignores later orders and later totals; mess cut does not reduce the share', () => {
  const input = base({
    messCutMinDays: 1,
    expenses: [{ date: d(1), amountPaise: 3000 }],
    orders: [...orders('A', range(1, 30)), ...orders('B', [1])], // B mess-cut for the rest of the month
    sharedSpecialOrders: [
      { memberId: 'A', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'B', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'A', date: d(20), itemCode: 'fish', itemName: 'Fish' },
    ],
    sharedSpecialCosts: [
      { date: d(1), itemCode: 'biryani', totalPaise: 1000 },
      { date: d(20), itemCode: 'fish', totalPaise: 800 },
    ],
  });
  const mid = computePoolingBills({ ...input, asOf: d(5) });
  assert.equal(line(mid, 'A').sharedSpecialPaise, 500);
  assert.equal(line(mid, 'B').sharedSpecialPaise, 500);
  assert.equal((line(mid, 'A').specialLines || []).length, 1);
  const full = computePoolingBills(input);
  assert.equal(line(full, 'A').sharedSpecialPaise, 500 + 800);
  assert.equal(line(full, 'B').sharedSpecialPaise, 500);
  assert.equal(line(full, 'B').messCutApplied, true);
  assert.ok(line(full, 'B').sharePaise < line(full, 'A').sharePaise);
  // B still pays the full biryani share despite mess cut
  assert.equal(line(full, 'B').specialLines[0].paise, 500);
});

test('shared cost is separate from Common bill and the food pool', () => {
  const r = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 1000, splitMode: 'eaters' }, { date: d(1), amountPaise: 600, splitMode: 'all_members' }],
    orders: [...orders('A', [1]), ...orders('B', [1])],
    sharedSpecialOrders: [
      { memberId: 'A', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'B', date: d(1), itemCode: 'biryani', itemName: 'Biryani' },
    ],
    sharedSpecialCosts: [{ date: d(1), itemCode: 'biryani', totalPaise: 400 }],
  }));
  assert.equal(r.expenseTotalPaise, 1000);
  assert.equal(r.allMembersExpensePaise, 600);
  assert.equal(line(r, 'A').sharePaise, 500);
  assert.equal(line(r, 'A').allMembersSharePaise, 300);
  assert.equal(line(r, 'A').sharedSpecialPaise, 200);
  assert.equal(line(r, 'A').totalPaise, 500 + 300 + 200);
  assert.equal(r.unallocatedPaise, 0);
});

test('shared-cost summaries are newest first and include per-member shares', () => {
  const r = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 0 }],
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30))],
    sharedSpecialOrders: [
      { memberId: 'A', date: d(5), itemCode: 'fish', itemName: 'Fish' },
      { memberId: 'B', date: d(5), itemCode: 'fish', itemName: 'Fish' },
      { memberId: 'A', date: d(20), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'B', date: d(20), itemCode: 'biryani', itemName: 'Biryani' },
    ],
    sharedSpecialCosts: [
      { date: d(5), itemCode: 'fish', totalPaise: 1000 },
      { date: d(20), itemCode: 'biryani', totalPaise: 1001 },
    ],
  }));
  assert.deepEqual(r.sharedSpecialSummaries.map((s: any) => s.date), [d(20), d(5)]);
  const biryani = r.sharedSpecialSummaries[0];
  assert.equal(biryani.itemName, 'Biryani');
  assert.equal(biryani.totalPaise, 1001);
  assert.deepEqual(biryani.shares.map((x: any) => x.paise).sort((a: number, b: number) => b - a), [501, 500]);
  assert.equal(biryani.shares.reduce((s: number, x: any) => s + x.paise, 0), 1001);
  const pending = computePoolingBills(base({
    expenses: [{ date: d(1), amountPaise: 0 }],
    orders: [...orders('A', range(1, 30))],
    sharedSpecialOrders: [{ memberId: 'A', date: d(8), itemCode: 'fish', itemName: 'Fish' }],
  }));
  assert.equal(pending.sharedSpecialSummaries[0].pending, true);
  assert.deepEqual(pending.sharedSpecialSummaries[0].shares, []);
});

test('expense summary is food-pool + Common bill + specials; total is X+Y+Z', () => {
  const r = computePoolingBills(base({
    expenses: [
      { date: d(1), amountPaise: 325000, splitMode: 'eaters' },
      { date: d(2), amountPaise: 100000, splitMode: 'all_members' },
    ],
    orders: [...orders('A', range(1, 30)), ...orders('B', range(1, 30))],
    members: [{ memberId: 'A' }, { memberId: 'B' }, { memberId: 'C' }, { memberId: 'D' }],
    sharedSpecialOrders: [
      { memberId: 'A', date: d(10), itemCode: 'biryani', itemName: 'Biryani' },
      { memberId: 'B', date: d(10), itemCode: 'biryani', itemName: 'Biryani' },
    ],
    sharedSpecialCosts: [{ date: d(10), itemCode: 'biryani', totalPaise: 30000 }],
  }));
  const s = poolingExpenseSummaryPaise(r);
  assert.equal(s.foodPaise, 325000);
  assert.equal(s.commonPaise, 100000);
  assert.equal(s.specialPaise, 30000);
  assert.equal(s.totalPaise, 455000);
  const billTotal = r.lines.reduce((n: number, l: any) => n + l.totalPaise, 0);
  assert.equal(billTotal, s.totalPaise, 'bill total matches expenses+common+specials when there is no admin-added');
});
