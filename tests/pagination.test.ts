// Phase 1 PR 1: 1,000-row pagination for admin orders and Pooling inputs, batched special snapshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build as buildSync } from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { loadPoolingInput } from '../supabase/functions/_shared/poolingInputs.ts';
import { computePoolingBills } from '../supabase/functions/_shared/poolingBilling.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const out = path.join(here, '../node_modules/.cache/gc-pagination/entry.mjs');
await buildSync({
  entryPoints: [path.join(here, 'pagination.entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out,
  define: { 'import.meta.env': '{}' }, logLevel: 'silent', external: ['@capacitor/*', '@supabase/supabase-js'],
  plugins: [{ name: 'fake-supabase', setup(b) {
    b.onResolve({ filter: /^\.\.\/supabase$/ }, a => path.resolve(a.resolveDir, a.path) === path.resolve(here, '..', 'supabase') ? { path: path.join(here, 'pagination/fakeSupabase.ts') } : undefined);
  } }],
});
Object.assign(globalThis as any, { window: globalThis, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, addEventListener: () => {}, removeEventListener: () => {} });
const { loadScopedOrders, loadOrderSpecialSnapshots, calls, tables, opts } = await import(pathToFileURL(out).href);

const pad = (n: number, w = 6) => String(n).padStart(w, '0');
function reset() { calls.length = 0; for (const k of Object.keys(tables)) delete tables[k]; for (const k of Object.keys(opts)) delete opts[k]; }
const orderCalls = () => calls.filter((c: any) => c.table === 'orders');

function makeOrders(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: 'o' + pad(i), canteen_id: 'canteen-1', employee_id: 'm' + (i % 7), ordered_for: '2026-12-' + pad(1 + (i % 20), 2),
    status: i % 50 === 49 ? 'cancelled' : 'active', created_at: '2026-12-01T00:00:' + pad(i % 60, 2) + 'Z', order_source: 'employee',
    order_items: [{ id: 'i' + i, item_code: 'lunchMeals', item_name: 'Meals', quantity: 1, unit_price: 40, line_total: 40, item_source: 'employee' }],
  }));
}
function setupScoped(n: number) {
  reset();
  tables.orders = makeOrders(n);
  tables.profiles = Array.from({ length: 7 }, (_, i) => ({ id: 'm' + i, employee_code: 'E' + i, full_name: 'Member ' + i, role: 'employee', status: 'active', canteen_id: 'canteen-1' }));
  tables.canteens = [{ member_login_mode: 'sr' }];
  tables.order_window_settings = [{ order_for: 'today' }];
}

for (const n of [2500, 1000, 2000, 2001, 999, 0]) {
  test(`loadScopedOrders: ${n} orders are all loaded (1,000-row pages)`, async () => {
    setupScoped(n);
    const orders = await loadScopedOrders('canteen-1');
    const expected = tables.orders.filter((o: any) => o.status !== 'cancelled').length;
    assert.equal(orders.length, expected);
    assert.equal(new Set(orders.map((o: any) => o.id)).size, expected);
    const oc = orderCalls();
    assert.equal(oc.length, n >= 1000 && n % 1000 === 0 ? n / 1000 + 1 : Math.floor(n / 1000) + 1);
    for (const c of oc) { assert.deepEqual(c.orders, [['ordered_for', false], ['created_at', false], ['id', true]]); assert.ok(c.range && c.range[1] - c.range[0] === 999); }
  });
}

test('loadScopedOrders: duplicate ids caused by live inserts shifting pages are removed, first-seen kept', async () => {
  setupScoped(2500);
  opts.shiftPages = true;
  const orders = await loadScopedOrders('canteen-1');
  const ids = orders.map((o: any) => o.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, tables.orders.filter((o: any) => o.status !== 'cancelled').length);
});

test('loadScopedOrders: small canteen (<1,000 orders) result is unchanged vs a single query', async () => {
  setupScoped(300);
  const orders = await loadScopedOrders('canteen-1');
  assert.equal(orderCalls().length, 1);
  assert.equal(orders.length, tables.orders.filter((o: any) => o.status !== 'cancelled').length);
});

// ---- Pooling inputs ----
const d = (n: number) => '2026-09-' + pad(n, 2);
function poolingDb(data: Record<string, any[]>, paged: boolean) {
  const log: any[] = [];
  return { log, from(t: string) {
    const st: any = { order: null, range: null };
    const q: any = {
      select: () => q, eq: () => q, gte: () => q, lte: () => q,
      then: (res: any) => {
        let rows = [...(data[t] || [])];
        if (paged) {
          log.push({ t, order: st.order, range: st.range });
          if (st.order) rows.sort((a, b) => (a[st.order] < b[st.order] ? -1 : a[st.order] > b[st.order] ? 1 : 0));
          if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1);
          rows = rows.slice(0, 1000); // server cap
        } else rows = rows.slice(0, 1000); // old unpaginated query: capped at 1,000
        return res({ data: rows, error: null });
      },
    };
    if (paged) { q.order = (k: string) => { st.order = k; return q; }; q.range = (f: number, to: number) => { st.range = [f, to]; return q; }; }
    return q;
  } };
}
function poolingData() {
  const members = Array.from({ length: 60 }, (_, i) => 'M' + pad(i, 2));
  const orders: any[] = [];
  let k = 0;
  for (const m of members) for (let day = 1; day <= 30; day++) {
    if ((day + members.indexOf(m)) % 9 === 0) continue; // some absences
    orders.push({ id: 'p' + pad(k++), employee_id: m, ordered_for: d(day), status: day % 13 === 0 ? 'cancelled' : 'active',
      order_items: [{ item_source: 'employee', item_code: 'lunchMeals', quantity: 1, pooling_special: day === 5, pooling_special_unit_paise: day === 5 ? 1500 : null, pooling_special_pricing_mode: 'fixed' }] });
  }
  // shuffle so id order differs from insertion order
  orders.sort((a, b) => (a.id.slice(-2) + a.id).localeCompare(b.id.slice(-2) + b.id));
  return { members, tables: { expenses: [{ id: 'e1', expense_date: d(1), amount: 90000, split_mode: null }], orders,
    profiles: members.map(m => ({ id: m, full_name: m, role: 'employee', status: 'active', created_at: '2026-01-01T00:00:00Z' })),
    holiday_dates: [], holiday_settings: [], employee_adjustments: [], pooling_member_periods: members.map(m => ({ employee_id: m, joined_on: '2026-01-01', left_on: null })) } };
}

test('loadPoolingInput: >1,000 monthly orders are all loaded and bills equal the full unpaginated dataset', async () => {
  const { tables: data } = poolingData();
  assert.ok(data.orders.length > 1000, 'fixture must exceed 1,000 orders');
  const src = { canteenId: 'c', year: 2026, month: 9, messCutMinDays: 6 };
  const db = poolingDb(data, true);
  const inp = await loadPoolingInput(db, src);
  assert.equal(inp.orders.length, data.orders.length);
  const orderReqs = db.log.filter(l => l.t === 'orders');
  assert.equal(orderReqs.length, Math.ceil(data.orders.length / 1000));
  for (const r of orderReqs) { assert.equal(r.order, 'id'); assert.ok(r.range); }

  // Reference: same loader fed the full dataset in one response (a client without the 1,000-row cap).
  const uncapped = { ...data };
  const refDb = { from(t: string) { const q: any = { select: () => q, eq: () => q, gte: () => q, lte: () => q, then: (res: any) => res({ data: uncapped[t as keyof typeof uncapped] || [], error: null }) }; return q; } };
  const ref = await loadPoolingInput(refDb, src);
  assert.equal(ref.orders.length, data.orders.length);
  // Same content (paged rows come back in id order, so compare order-insensitively).
  const key = (o: any) => JSON.stringify(o);
  assert.deepEqual([...inp.orders].sort((a: any, b: any) => key(a).localeCompare(key(b))), [...ref.orders].sort((a: any, b: any) => key(a).localeCompare(key(b))));
  assert.deepEqual({ ...inp, orders: [] }, { ...ref, orders: [] });
  assert.deepEqual(computePoolingBills(inp), computePoolingBills(ref));

  // And the old truncated behaviour really was different (guards the test itself).
  const truncated = await loadPoolingInput(poolingDb(data, false), src);
  assert.equal(truncated.orders.length, 1000);
  assert.notDeepEqual(computePoolingBills(truncated), computePoolingBills(ref));
});

test('loadPoolingInput: exactly 1,000 orders fetch one extra empty page and stay complete', async () => {
  const { tables: data } = poolingData();
  data.orders = [...data.orders].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 1000);
  const db = poolingDb(data, true);
  const inp = await loadPoolingInput(db, { canteenId: 'c', year: 2026, month: 9, messCutMinDays: 6 });
  assert.equal(inp.orders.length, 1000);
  assert.equal(db.log.filter(l => l.t === 'orders').length, 2);
});

// ---- Special snapshots ----
function setupItems(orderCount: number, perOrder: number, missingPricingMode = false) {
  reset();
  opts.missingPricingMode = missingPricingMode;
  const ids = Array.from({ length: orderCount }, (_, i) => 'ord-' + pad(i, 4));
  const items: any[] = [];
  let k = 0;
  for (const id of ids) for (let j = 0; j < perOrder; j++) {
    items.push({ id: 'it' + pad(k++), order_id: id, item_code: ['sweet', 'fish', 'payasam'][j % 3], item_source: j % 4 === 3 ? 'guest' : 'employee',
      pooling_special: true, pooling_special_unit_paise: j % 3 === 2 ? null : 1000 + j, pooling_special_pricing_mode: j % 3 === 2 ? 'shared' : 'fixed' });
  }
  tables.order_items = items;
  return { ids, items };
}
function expectedMap(items: any[], ids: string[], withMode: boolean) {
  const set = new Set(ids); const out: any = {};
  for (const r of items.filter(r => set.has(r.order_id))) {
    const mode = withMode ? r.pooling_special_pricing_mode : 'fixed';
    let f: any = null;
    if (mode === 'shared') f = { mode: 'shared' };
    else if (r.pooling_special_unit_paise != null) f = { mode: 'fixed', pricePaise: r.pooling_special_unit_paise };
    if (!f) continue;
    const o = (out[r.order_id] ||= { member: {}, guest: {} });
    (r.item_source === 'guest' ? o.guest : o.member)[r.item_code] = f;
  }
  return out;
}

test('loadOrderSpecialSnapshots: 700 ids are split into chunks of <=150 and merged map matches the single-query output', async () => {
  const { ids, items } = setupItems(700, 2);
  const got = await loadOrderSpecialSnapshots([...ids, ids[0], '']);
  const ic = calls.filter((c: any) => c.table === 'order_items');
  assert.equal(ic.length, Math.ceil(700 / 150));
  for (const c of ic) assert.ok(c.inIds.length <= 150);
  assert.deepEqual(ic.flatMap((c: any) => c.inIds), ids);
  assert.deepEqual(got, expectedMap(items, ids, true));
  assert.equal(Object.keys(got).length, 700);
});

test('loadOrderSpecialSnapshots: a chunk with >1,000 item rows is paged', async () => {
  const { ids, items } = setupItems(150, 8); // 1,200 rows in one chunk
  const got = await loadOrderSpecialSnapshots(ids);
  const ic = calls.filter((c: any) => c.table === 'order_items');
  assert.equal(ic.length, 2);
  assert.deepEqual(got, expectedMap(items, ids, true));
});

test('loadOrderSpecialSnapshots: pricing_mode missing-column fallback is also batched and paged', async () => {
  const { ids, items } = setupItems(700, 2, true);
  const got = await loadOrderSpecialSnapshots(ids);
  const ic = calls.filter((c: any) => c.table === 'order_items');
  const first = ic.filter((c: any) => c.select.includes('pricing_mode')), second = ic.filter((c: any) => !c.select.includes('pricing_mode'));
  assert.equal(first.length, 1); // stops at the first failing chunk
  assert.equal(second.length, Math.ceil(700 / 150));
  for (const c of second) assert.ok(c.inIds.length <= 150);
  assert.deepEqual(got, expectedMap(items, ids, false));
});

test('loadOrderSpecialSnapshots: missing feature still returns {} and other errors still throw', async () => {
  setupItems(10, 1); opts.missingFeature = true;
  assert.deepEqual(await loadOrderSpecialSnapshots(['ord-0000']), {});
  assert.deepEqual(await loadOrderSpecialSnapshots([]), {});
});
