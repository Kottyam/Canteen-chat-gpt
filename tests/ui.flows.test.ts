// Interactive UI flow tests: real components rendered in happy-dom, with fake auth/data/supabase (no network).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { Window } from 'happy-dom';
import { jsPDF } from 'jspdf';
import { readFileSync } from 'node:fs';

const here = path.dirname(new URL(import.meta.url).pathname);
const out = path.join(here, '../node_modules/.cache/gc-ui/entry.mjs');
const fakes: Record<string, string> = { supabase: 'fakeSupabase.ts', 'context/AuthContext': 'fakeAuth.tsx', 'context/DataContext': 'fakeData.tsx' };
await build({
  entryPoints: [path.join(here, 'ui/entry.tsx')], bundle: true, format: 'esm', platform: 'node', outfile: out, jsx: 'automatic',
  define: { 'import.meta.env': '{}' }, logLevel: 'silent', external: ['react', 'react-dom', 'react-dom/*', '@capacitor/*', '@supabase/supabase-js', 'jspdf', 'xlsx'],
  plugins: [{ name: 'fakes', setup(b) {
    b.onResolve({ filter: /^\.\.?\// }, a => {
      if (a.importer.includes(`${path.sep}tests${path.sep}ui${path.sep}`)) return undefined;
      const abs = path.resolve(a.resolveDir, a.path); const rel = path.relative(path.resolve(here, '..'), abs);
      return fakes[rel] ? { path: path.join(here, 'ui', fakes[rel]) } : undefined;
    });
  } }],
});
const win = new Window({ url: 'http://localhost/' });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'MouseEvent', 'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  try { (globalThis as any)[k] = (win as any)[k] ?? (k === 'window' ? win : undefined); } catch { /* read-only global */ }
}
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(win as any).confirm = () => true; const alerts: string[] = []; (globalThis as any).alert = (win as any).alert = (m: string) => { alerts.push(String(m)); }; (globalThis as any).confirm = () => true;
const M = await import(pathToFileURL(out).href);
const { fakeDb, auth, data, act, createRoot, createElement } = M;

const tick = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };
const mounted: any[] = [];
afterEach(async () => { for (const r of mounted.splice(0)) await act(async () => r.unmount()); document.body.innerHTML = ''; auth.user = { id: 'M001', name: 'Member', role: 'employee' }; auth.perms = []; auth.loading = false; auth.googleOAuthInProgress = false; data.users = []; data.orders = []; M.resetAppPresentedForTests(); });
async function mount(el: any) { const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host); mounted.push(root); await act(async () => root.render(el)); await tick(); return { host, root }; }
const byText = (host: any, tag: string, re: RegExp) => [...host.querySelectorAll(tag)].find((e: any) => re.test(e.textContent || ''));
async function click(el: any) { assert.ok(el, 'element to click exists'); await act(async () => { el.click(); }); await tick(); }
async function type(el: any, v: string) {
  assert.ok(el, 'input exists');
  const set = Object.getOwnPropertyDescriptor((win as any).HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { set.call(el, v); el.dispatchEvent(new (win as any).Event('input', { bubbles: true })); });
  await tick(1);
}
export { mount, byText, click, type, tick, fakeDb, auth, data, M, createElement };

const pooling = () => { fakeDb.db.canteen_billing_settings = [{ billing_model: 'pooling', mess_cut_min_days: 6, bill_send_mode: 'manual' }]; M.publishBillingSettings({ billingModel: 'pooling', messCutMinDays: 6, billSendMode: 'manual' }); };
const standard = () => { fakeDb.db.canteen_billing_settings = []; M.publishBillingSettings({ billingModel: 'standard', messCutMinDays: 6, billSendMode: 'manual' }); };
const rpcs = (name: string) => fakeDb.calls.filter((c: any) => c.rpc === name).map((c: any) => c.args);
const weeklyInserts = () => fakeDb.calls.filter((c: any) => c.table === 'weekly_menu' && c.kind === 'insert').flatMap((c: any) => c.ops.find((o: any) => o[0] === 'insert')[1][0]);
async function openMenu(weekday = 1) { const r = await mount(createElement(M.MenuManagement, { initialWeekday: weekday })); return r.host; }
const nameInput = (h: any) => h.querySelector('input[placeholder="Item name"]');
const addBtn = (h: any) => byText(h, 'button', /\+ Add Menu Item/);
const saveBtn = (h: any) => byText(h, 'button', /^Save$/);
const addPriceBox = (h: any) => byText(h, 'label', /Add price\?/)?.querySelector('input');

test('menu ADD flow (Pooling, payments admin): "Add price?" while adding -> one save stores item + price; ordinary item gets no price', async () => {
  fakeDb.reset(); auth.perms = ['payments']; pooling();
  const h = await openMenu(1);
  assert.equal(h.querySelector('input[aria-label="Item price"]'), null); // price field only after ticking
  await type(nameInput(h), 'Fish Fry');
  await click(addPriceBox(h));
  await type(h.querySelector('input[aria-label="Item price"]'), '25.50');
  await click(addBtn(h));
  assert.match(h.textContent, /Fish Fry/); assert.match(h.textContent, /₹25\.50 extra \(unsaved\)/);
  assert.equal(addPriceBox(h).checked, false); // add form reset
  await type(nameInput(h), 'Meals'); await click(addBtn(h)); // ordinary item, no price
  await click(saveBtn(h));
  assert.deepEqual(weeklyInserts().map((r: any) => r.item_code).sort(), ['fish_fry', 'meals']);
  assert.ok(weeklyInserts().every((r: any) => Number(r.unit_price) === 0)); // Pooling unit_price stays 0 (pool items carry no price)
  assert.deepEqual(rpcs('set_pooling_special_item'), [{ p_weekday: 1, p_item_code: 'fish_fry', p_price_paise: 2550, p_pricing_mode: 'fixed' }]);
});

test('menu ADD flow: invalid price blocks the add with a message; nothing saved', async () => {
  fakeDb.reset(); auth.perms = ['payments']; pooling();
  const h = await openMenu(2);
  await type(nameInput(h), 'Egg'); await click(addPriceBox(h)); await type(h.querySelector('input[aria-label="Item price"]'), 'abc');
  await click(addBtn(h));
  assert.match(h.textContent, /Enter a valid price/); assert.match(h.textContent, /0 menu items/); assert.match(h.textContent, /No menu added yet/);
  assert.equal(rpcs('set_pooling_special_item').length, 0);
});

test('menu admin WITHOUT payments permission: no price controls, short note, ordinary add+save still works', async () => {
  fakeDb.reset(); auth.perms = ['menu']; pooling();
  fakeDb.db.pooling_special_items = [{ weekday: 3, item_code: 'chicken', price_paise: 6000 }];
  fakeDb.db.weekly_menu = [{ weekday: 3, item_code: 'chicken', item_name: 'Chicken', unit_price: 0, active: true }];
  await M.refreshCurrentSpecials();
  const h = await openMenu(3);
  assert.equal(addPriceBox(h), undefined);
  assert.match(h.textContent, /Item prices can be added only by admins with payments permission/);
  assert.match(h.textContent, /₹60\.00 extra/); // existing price visible read-only
  await click(byText(h, 'button', /✎/));
  assert.equal(addPriceBox(h), undefined); // not in edit either
  await click(byText(h, 'button', /Save Edit/));
  await type(nameInput(h), 'Rice'); await click(addBtn(h)); await click(saveBtn(h));
  assert.deepEqual(weeklyInserts().map((r: any) => r.item_code).sort(), ['chicken', 'rice']);
  assert.equal(rpcs('set_pooling_special_item').length, 0); // never touches prices (server would refuse anyway)
});

test('menu EDIT flow: change and remove price of an existing item; deleting the item clears its price', async () => {
  fakeDb.reset(); auth.perms = ['payments']; pooling();
  fakeDb.db.pooling_special_items = [{ weekday: 4, item_code: 'chicken', price_paise: 6000 }, { weekday: 4, item_code: 'fish', price_paise: 4000 }];
  fakeDb.db.weekly_menu = [{ weekday: 4, item_code: 'chicken', item_name: 'Chicken', unit_price: 0, active: true }, { weekday: 4, item_code: 'fish', item_name: 'Fish', unit_price: 0, active: true }, { weekday: 4, item_code: 'meals', item_name: 'Meals', unit_price: 0, active: true }];
  await M.refreshCurrentSpecials();
  const h = await openMenu(4);
  const edit = (name: string) => h.querySelector(`button[aria-label="Edit ${name}"]`);
  await click(edit('Chicken'));
  assert.equal(addPriceBox(h).checked, true);
  await type(h.querySelector('input[aria-label="Item price"]'), '65'); await click(byText(h, 'button', /Save Edit/));
  await click(edit('Meals')); await click(addPriceBox(h)); await type(h.querySelector('input[aria-label="Item price"]'), '0'); await click(byText(h, 'button', /Save Edit/));
  await click(h.querySelector('button[aria-label="Delete Fish"]'));
  await click(saveBtn(h));
  const got = rpcs('set_pooling_special_item').sort((a: any, b: any) => a.p_item_code.localeCompare(b.p_item_code));
  assert.deepEqual(got, [{ p_weekday: 4, p_item_code: 'chicken', p_price_paise: 6500, p_pricing_mode: 'fixed' }, { p_weekday: 4, p_item_code: 'fish', p_price_paise: null, p_pricing_mode: 'fixed' }, { p_weekday: 4, p_item_code: 'meals', p_price_paise: 0, p_pricing_mode: 'fixed' }]);
});

test('Standard mode menu: unchanged price field, no "Add price?" and no Shared cost mode', async () => {
  fakeDb.reset(); auth.perms = ['payments']; standard();
  const h = await openMenu(5);
  assert.equal(addPriceBox(h), undefined);
  assert.ok(h.querySelector('input[placeholder="Price"]'));
  assert.doesNotMatch(h.textContent, /Fixed price|Shared cost/);
});

test('guest orders OFF hides the Guest Order tab; ON shows it; payments admin toggle calls the RPC, others are disabled', async () => {
  fakeDb.reset();
  fakeDb.db.canteen_guest_order_settings = [{ guest_orders_enabled: false }];
  let mode = 'me';
  const tabs = await mount(createElement(M.OrderModeTabs, { mode: 'me', onMode: (m: string) => { mode = m; } }));
  assert.equal(byText(tabs.host, 'button', /Guest Order/), undefined);
  fakeDb.db.canteen_guest_order_settings = [{ guest_orders_enabled: true }]; M.publishGuestOrdersEnabled(true); await tick();
  await click(byText(tabs.host, 'button', /Guest Order/)); assert.equal(mode, 'guest');
  auth.perms = []; fakeDb.calls.length = 0;
  const t1 = await mount(createElement(M.GuestOrdersToggle));
  assert.ok(byText(t1.host, 'button', /^Off$/).disabled); assert.match(t1.host.textContent, /payments permission/);
  auth.perms = ['payments']; fakeDb.rpcHandlers.set_guest_orders_enabled = (a: any) => ({ data: { guest_orders_enabled: a.p_enabled } });
  const t2 = await mount(createElement(M.GuestOrdersToggle));
  await click(byText(t2.host, 'button', /^Off$/));
  assert.deepEqual(rpcs('set_guest_orders_enabled'), [{ p_enabled: false }]);
  assert.equal(byText(tabs.host, 'button', /Guest Order/), undefined); // member tabs react to the new setting
});

const istDate = (offset: number) => new Date(Date.now() + 5.5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10);
const dow = (d: string) => new Date(d + 'T12:00:00Z').getUTCDay();

test('history/calendar shows the server-RECORDED special price x qty, not the current menu; old pool orders never get a price', async () => {
  fakeDb.reset(); auth.perms = []; pooling();
  const d1 = istDate(-3), d2 = istDate(-4);
  fakeDb.db.profiles = [{ id: 'p1' }];
  fakeDb.db.orders = [
    { id: 'o1', employee_id: 'p1', ordered_for: d1, status: 'active', created_at: d1 + 'T04:00:00Z', employee_contribution_percentage: 100, order_items: [{ item_code: 'fish', item_name: 'Fish Fry', quantity: 2, unit_price: 0, item_source: 'employee' }, { item_code: 'fish', item_name: 'Fish Fry', quantity: 1, unit_price: 0, item_source: 'guest', guest_name: 'G' }] },
    { id: 'o2', employee_id: 'p1', ordered_for: d2, status: 'active', created_at: d2 + 'T04:00:00Z', employee_contribution_percentage: 100, order_items: [{ item_code: 'meals', item_name: 'Meals', quantity: 1, unit_price: 0, item_source: 'employee' }] },
  ];
  // server snapshots: fish was 25.50 when ordered (member + guest); meals was a normal pool item
  fakeDb.db.order_items = [{ order_id: 'o1', item_code: 'fish', item_source: 'employee', pooling_special: true, pooling_special_unit_paise: 2550 }, { order_id: 'o1', item_code: 'fish', item_source: 'guest', pooling_special: true, pooling_special_unit_paise: 2550 }, { order_id: 'o2', item_code: 'meals', item_source: 'employee', pooling_special: false, pooling_special_unit_paise: null }];
  // CURRENT menu: fish now 40.00 and meals flagged later at 30.00 -> must not leak into history
  fakeDb.db.pooling_special_items = [{ weekday: dow(d1), item_code: 'fish', price_paise: 4000 }, { weekday: dow(d2), item_code: 'meals', price_paise: 3000 }];
  await M.refreshCurrentSpecials();
  const { host } = await mount(createElement(M.OrderCalendar));
  await click(byText(host, 'button', new RegExp(d1)));
  assert.match(host.textContent, /Fish Fry₹51\.00 extra/); // recorded 2 x 25.50 still shown as extra; member × 2 hidden
  assert.doesNotMatch(host.textContent, /Fish Fry × 2/);
  assert.match(host.textContent, /Fish Fry × 1₹25\.50 extra/); // guest quantity stays visible
  assert.doesNotMatch(host.textContent, /₹80\.00|₹40\.00/); // current menu price never used for history
  await click(byText(host, 'button', new RegExp(d2)));
  assert.match(host.textContent, /Meals/);
  assert.doesNotMatch(host.textContent, /Meals × 1/);
  assert.doesNotMatch(host.textContent, /₹30\.00|₹0\.00/); // old normal pool order: no retro price, no ₹0
});

test('Standard mode history keeps the normal ₹ price lines (unchanged)', async () => {
  fakeDb.reset(); standard();
  const d1 = istDate(-2);
  fakeDb.db.profiles = [{ id: 'p1' }];
  fakeDb.db.orders = [{ id: 'o9', employee_id: 'p1', ordered_for: d1, status: 'active', created_at: d1 + 'T04:00:00Z', employee_contribution_percentage: 100, order_items: [{ item_code: 'meals', item_name: 'Meals', quantity: 2, unit_price: 50, item_source: 'employee' }] }];
  const { host } = await mount(createElement(M.OrderCalendar));
  await click(byText(host, 'button', new RegExp(d1)));
  assert.match(host.textContent, /Meals × 2₹100\.00/); assert.doesNotMatch(host.textContent, /extra/);
});

test('client menu precedence mirrors the server: explicit daily TRUE/FALSE wins, NULL/no row inherits weekly; price parsing', () => {
  const d = '2026-11-09'; const w = dow(d);
  const s = { weekly: { [w]: { fish: 2550, egg: 1000 } }, daily: { [d]: { fish: null, meals: 3000 } } };
  assert.deepEqual(M.specialsForDate(s, d), { egg: 1000, meals: 3000 }); // fish explicitly NOT special that day
  assert.deepEqual(M.specialsForDate(s, '2026-11-16'), { fish: 2550, egg: 1000 }); // other date inherits weekly
  assert.equal(M.parsePriceToPaise('25.505'), 2551); assert.equal(M.parsePriceToPaise('0'), 0);
  for (const bad of ['', ' ', '-1', 'abc']) assert.throws(() => M.parsePriceToPaise(bad), /valid price/);
});

// Pooling monthly bills: real component + real services + real engine over the in-memory fake database.
function seedPoolingMonth(opts: { orders: boolean; negative?: boolean }) {
  const { year, month } = (() => { const d = new Date(); const m = d.getMonth(); return m === 0 ? { year: d.getFullYear() - 1, month: 12 } : { year: d.getFullYear(), month: m }; })();
  const day = (n: number) => `${year}-${String(month).padStart(2, '0')}-${String(n).padStart(2, '0')}`;
  fakeDb.rpcHandlers.current_canteen_id = () => ({ data: 'c1' });
  fakeDb.db.profiles = [{ id: 'mA', full_name: 'Anu', role: 'employee', status: 'active', created_at: '2026-01-01T00:00:00Z' }, { id: 'mB', full_name: 'Biju', role: 'employee', status: 'active', created_at: '2026-01-01T00:00:00Z' }];
  fakeDb.db.pooling_member_periods = [{ employee_id: 'mA', joined_on: '2026-01-01', left_on: null }, { employee_id: 'mB', joined_on: '2026-01-01', left_on: null }];
  fakeDb.db.expenses = [{ id: 'e1', expense_date: day(10), amount: 3000 }, ];
  fakeDb.db.orders = opts.orders ? [...Array.from({ length: 20 }, (_, i) => ({ id: `a${i}`, employee_id: 'mA', ordered_for: day(i + 1), status: 'active', order_items: [{ item_source: 'employee', quantity: 1 }] })), { id: 'b1', employee_id: 'mB', ordered_for: day(10), status: 'active', order_items: [{ item_source: 'employee', quantity: 1 }] }] : [];
  if (opts.negative) fakeDb.db.orders.push({ id: 'z1', employee_id: 'mZ', ordered_for: day(5), status: 'active', order_items: [{ item_source: 'employee', quantity: 1, pooling_special: true, pooling_special_unit_paise: 2500 }] });
  fakeDb.db.holiday_dates = []; fakeDb.db.holiday_settings = []; fakeDb.db.employee_adjustments = [];
  fakeDb.db.pooling_bill_runs = [{ id: 'run1', status: 'draft', pooling_bill_lines: [] }];
}
const NOISE = [/No orders on/i, /mark them as holidays/i, /holiday/i, /Operating days/i, /Shared daily/i, /Shared monthly/i, /non-operating/i, /Expenses from the Expenses section/i, /Sending:/i, /live recalculation/i, /reference only/i, /without a membership record were ignored/i, /\*/];

for (const mode of ['manual', 'automatic'] as const) test(`Pooling monthly bills (${mode}): no date lists / instruction notes; counts + totals shown; Publish Bills usable`, async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true });
  M.publishBillingSettings({ billingModel: 'pooling', messCutMinDays: 6, billSendMode: mode });
  fakeDb.db.canteen_billing_settings = [{ billing_model: 'pooling', mess_cut_min_days: 6, bill_send_mode: mode }];
  const { host } = await mount(createElement(M.PoolingMonthlyBills));
  const text = host.textContent;
  assert.match(text, /Monthly Bills — Pooling/); assert.match(text, /Total expenses₹3000\.00/);
  assert.match(text, /Anu/); assert.match(text, /Biju/); assert.match(text, /No-order/); assert.match(text, /Mess cut/); assert.match(text, /Charged days/);
  for (const re of NOISE) assert.doesNotMatch(text, re, `noise ${re} must not be shown`);
  assert.equal(host.querySelector('[role="alert"]'), null); // nothing actionable here
  const publish = byText(host, 'button', /^Publish Bills$/);
  assert.equal(publish.disabled, false, 'manual publish stays usable in Automatic mode too');
  await click(publish);
  assert.deepEqual(rpcs('publish_pooling_bill').map((a: any) => a.p_employee_id).sort(), ['mA', 'mB']);
});

test('Pooling monthly bills: real money problems stay visible (unallocated + special charge that cannot be billed), concise', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: false, negative: true });
  M.publishBillingSettings({ billingModel: 'pooling', messCutMinDays: 6, billSendMode: 'automatic' });
  const { host } = await mount(createElement(M.PoolingMonthlyBills));
  assert.match(host.textContent, /Unallocated \(needs review\)₹3000\.00/);
  assert.match(host.querySelector('[role="alert"]')?.textContent || '', /Special item charges for 1 member without a membership record this month cannot be billed/);
  for (const re of [/No orders on/i, /mark them as holidays/i, /Operating days/i, /were ignored/i]) assert.doesNotMatch(host.textContent, re);
});

test('Pooling monthly bills: a published member shows the billed (saved) amount', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true });
  fakeDb.db.pooling_bill_runs = [{ id: 'run1', status: 'published', pooling_bill_lines: [{ employee_id: 'mA', total_paise: 123456, monthly_bill_id: 'b1' }] }];
  M.publishBillingSettings({ billingModel: 'pooling', messCutMinDays: 6, billSendMode: 'automatic' });
  const { host } = await mount(createElement(M.PoolingMonthlyBills));
  assert.match(host.textContent, /₹1234\.56Published/);
});

for (const mode of ['manual', 'automatic'] as const) test(`Standard monthly report (${mode}): "Publish Eligible Bills" is usable for eligible completed-month bills`, async () => {
  fakeDb.reset(); auth.perms = ['payments', 'bills']; auth.user = { id: 'O1', name: 'Owner', role: 'admin' };
  M.publishBillingSettings({ billingModel: 'standard', messCutMinDays: 6, billSendMode: mode });
  fakeDb.db.canteen_billing_settings = [{ billing_model: 'standard', mess_cut_min_days: 6, bill_send_mode: mode }];
  const d = new Date(); const m = d.getMonth(); const y = m === 0 ? d.getFullYear() - 1 : d.getFullYear(); const mm = String(m === 0 ? 12 : m).padStart(2, '0');
  data.users = [{ id: 'E1', identityId: 'p1', name: 'Anu', role: 'employee', status: 'active' }];
  data.orders = [{ id: 'o1', employeeId: 'E1', memberIdentityId: 'p1', date: `${y}-${mm}-05`, items: { meals: true }, itemQuantities: { meals: 2 }, itemPrices: { meals: 50 }, itemNames: { meals: 'Meals' }, status: 'active' }];
  fakeDb.db.profiles = [{ id: 'p1', employee_code: 'E1', full_name: 'Anu', status: 'active' }];
  fakeDb.rpcHandlers.gocanteen_business_timestamp = () => ({ data: new Date().toISOString() });
  fakeDb.rpcHandlers.get_admin_bill_publish_states = () => ({ data: [{ employee_id: 'p1', current_total: 100, requested_total: 0, new_amount: 100, can_publish: true }] });
  const { host } = await mount(createElement(M.MonthlyReport)); await tick(10);
  const btn = byText(host, 'button', /^Publish Eligible Bills$/);
  assert.ok(btn, 'button shown'); assert.equal(btn.disabled, false, `usable in ${mode} mode`);
  await click(btn); await tick(10);
  assert.ok(fakeDb.calls.some((c: any) => c.rpc === 'publish_employee_bill'), 'existing Standard publish RPC is called');
});

// ---- Running current month (admin-only, read-only) on the same Pooling Monthly Bills page ----
const wait = (ms: number) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
function seedCurrentMonth() {
  const asOf = M.istBusinessDate(new Date()); const [y, m, dd] = asOf.split('-').map(Number);
  const cd = (n: number) => `${y}-${String(m).padStart(2, '0')}-${String(n).padStart(2, '0')}`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let n = 1; n <= dd; n++) for (const id of ['mA', 'mB']) fakeDb.db.orders.push({ id: `c${id}${n}`, employee_id: id, ordered_for: cd(n), status: 'active', order_items: [{ item_source: 'employee', quantity: 1, ...(id === 'mA' && n === 1 ? { pooling_special: true, pooling_special_unit_paise: 2500 } : {}) }] });
  fakeDb.db.expenses.push({ id: 'c1', expense_date: cd(1), amount: 1000, description: 'Rice' });
  fakeDb.db.employee_adjustments.push({ employee_id: 'mA', amount: 50, adjustment_date: cd(1) });
  if (dd < last) { // future rows must never count
    fakeDb.db.expenses.push({ id: 'cF', expense_date: cd(dd + 1), amount: 5000, description: 'Future' });
    fakeDb.db.orders.push({ id: 'cFo', employee_id: 'mA', ordered_for: cd(dd + 1), status: 'active', order_items: [{ item_source: 'employee', quantity: 1, pooling_special: true, pooling_special_unit_paise: 9900 }] });
    fakeDb.db.employee_adjustments.push({ employee_id: 'mB', amount: 70, adjustment_date: cd(dd + 1) });
  }
  return { asOf, cd, dd };
}
const asAdmin = () => { auth.user = { id: 'O1', name: 'Owner', role: 'admin', canteenName: 'Test Canteen' }; auth.perms = ['monthly_reports', 'expenses']; };
const draftSection = (h: any) => h.querySelector('section[aria-label="Current month"]');
const WRITE_RPCS = ['save_pooling_bill_run', 'publish_pooling_bill', 'publish_employee_bill', 'set_pooling_special_item', 'set_billing_settings'];
const noWrites = () => { assert.deepEqual(fakeDb.calls.filter((c: any) => c.kind && c.kind !== 'select').map((c: any) => c.table), []); assert.deepEqual(fakeDb.calls.filter((c: any) => WRITE_RPCS.includes(c.rpc)), []); };

for (const mode of ['manual', 'automatic'] as const) test(`Pooling current month (${mode}): admin sees month + Draft as of, members amounts to date, no Save/Publish, no writes; previous publish unchanged`, async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { asOf } = seedCurrentMonth(); asAdmin();
  M.publishBillingSettings({ billingModel: 'pooling', messCutMinDays: 6, billSendMode: mode });
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  const s = draftSection(host); assert.ok(s, 'current month section on the same page');
  const t = s.textContent;
  assert.match(t, new RegExp(`Draft as of ${M.displayBusinessDate(asOf)}`));
  assert.match(t, /Expenses₹1000\.00/); // future expense excluded
  const row = (id: string) => s.querySelector(`[data-draft-member="${id}"]`).textContent;
  assert.match(row('mA'), /Anu/); assert.match(row('mA'), /Pool ₹500\.00/); assert.match(row('mA'), /Special ₹25\.00/); assert.match(row('mA'), /Admin added ₹50\.00/); assert.match(row('mA'), /₹575\.00$/);
  assert.match(row('mB'), /Biju/); assert.match(row('mB'), /₹500\.00$/); assert.doesNotMatch(row('mB'), /Admin added/);
  assert.deepEqual([...s.querySelectorAll('button')].map((b: any) => b.textContent), ['Download PDF']);
  for (const re of NOISE) assert.doesNotMatch(t, re);
  noWrites();
  // previous completed month: unchanged numbers and buttons, publishes the previous run only
  assert.match(host.textContent, /Total expenses₹3000\.00/);
  assert.ok(byText(host, 'button', /^Save Calculation$/)); const publish = byText(host, 'button', /^Publish Bills$/); assert.equal(publish.disabled, false);
  await click(publish);
  assert.deepEqual(rpcs('publish_pooling_bill').map((a: any) => a.p_run_id), ['run1', 'run1']);
});

test('Pooling current month: ordinary member never sees the draft (published bills only)', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); seedCurrentMonth(); pooling();
  auth.user = { id: 'mA', name: 'Anu', role: 'employee' };
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  assert.equal(draftSection(host), null); assert.doesNotMatch(host.textContent, /Draft as of/);
});

test('Pooling current month: Expenses add / edit / delete refresh the draft immediately (coalesced)', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { cd } = seedCurrentMonth(); asAdmin(); pooling();
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  const exp = await mount(createElement(M.Expenses));
  const total = () => draftSection(host).textContent.match(/Expenses(₹[\d.]+)/)[1];
  assert.equal(total(), '₹1000.00');
  let events = 0; const on = () => { events++; }; window.addEventListener(M.POOLING_INPUTS_CHANGED, on);
  await type(exp.host.querySelector('input[type="date"]'), cd(1)); await type(exp.host.querySelector('input[placeholder="Amount"]'), '200');
  await click(byText(exp.host, 'button', /^Add Expense$/)); await wait(350); await tick();
  assert.equal(total(), '₹1200.00'); assert.equal(events, 1);
  const added = fakeDb.db.expenses.find((e: any) => Number(e.amount) === 200); added.id = 'new1';
  await click(byText(exp.host, 'button', /\d{4}/)); // open the month
  const editOf = () => [...exp.host.querySelectorAll('button')].filter((b: any) => b.textContent === 'Edit');
  await click(editOf()[0]); await type(exp.host.querySelector('input[placeholder="Amount"]'), '300');
  const before = fakeDb.db.expenses.map((e: any) => Number(e.amount)).reduce((a: number, b: number) => a + b, 0);
  await click(byText(exp.host, 'button', /^Update Expense$/)); await wait(350); await tick();
  assert.equal(events, 2); const after = fakeDb.db.expenses.map((e: any) => Number(e.amount)).reduce((a: number, b: number) => a + b, 0); assert.notEqual(after, before);
  const shown = () => Number(total().slice(1));
  const expected = () => fakeDb.db.expenses.filter((e: any) => e.expense_date.startsWith(cd(1).slice(0, 8)) && e.expense_date <= M.istBusinessDate(new Date())).reduce((a: number, e: any) => a + Number(e.amount), 0);
  assert.equal(shown(), expected());
  await click(byText(exp.host, 'button', /\d{4}/));
  const del = [...exp.host.querySelectorAll('button')].filter((b: any) => b.textContent === 'Delete');
  await click(del[0]); await wait(350); await tick();
  assert.equal(events, 3); assert.equal(shown(), expected());
  window.removeEventListener(M.POOLING_INPUTS_CHANGED, on);
  // a burst of events = one recalculation
  const n0 = fakeDb.calls.filter((c: any) => c.rpc === 'current_canteen_id').length;
  for (let i = 0; i < 5; i++) window.dispatchEvent(new (window as any).Event(M.POOLING_INPUTS_CHANGED));
  await wait(350); await tick();
  assert.equal(fakeDb.calls.filter((c: any) => c.rpc === 'current_canteen_id').length - n0, 1);
});

test('Pooling current month: the latest data wins and never touches the previous-month run / state', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { cd } = seedCurrentMonth(); asAdmin(); pooling();
  fakeDb.db.pooling_bill_runs = [{ id: 'run1', status: 'published', pooling_bill_lines: [{ employee_id: 'mA', total_paise: 123456, monthly_bill_id: 'b1' }] }];
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  window.dispatchEvent(new (window as any).Event(M.POOLING_INPUTS_CHANGED));
  fakeDb.db.expenses.push({ id: 'c2', expense_date: cd(1), amount: 10, description: 'x' });
  window.dispatchEvent(new (window as any).Event(M.POOLING_INPUTS_CHANGED)); await wait(350); await tick();
  assert.match(draftSection(host).textContent, /Expenses₹1010\.00/);
  assert.match(host.textContent, /₹1234\.56Published/); // previous month keeps its saved published amount
  assert.doesNotMatch(draftSection(host).textContent, /Published/);
  noWrites();
});

test('Pooling current month PDF: exports exactly the displayed draft (values, month, cutoff, NOT PUBLISHED); read-only; multi-page', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { asOf } = seedCurrentMonth(); asAdmin(); pooling();
  const got: any[] = []; const real = M.poolingDraftPdfAdapter.download; M.poolingDraftPdfAdapter.download = async (m: any) => { got.push(m); };
  try {
    const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
    await click(byText(draftSection(host), 'button', /^Download PDF$/));
    assert.equal(got.length, 1); const m = got[0];
    assert.equal(m.canteenName, 'Test Canteen'); assert.match(m.title, /DRAFT \(NOT PUBLISHED\)/);
    assert.equal(m.subtitle, `${m.month} · Draft as of ${M.displayBusinessDate(asOf)}`);
    assert.deepEqual(m.rows.map((r: any) => [r.name, r.share, r.special, r.adminAdded, r.total]).sort(), [['Anu', 50000, 2500, 5000, 57500], ['Biju', 50000, 0, 0, 50000]]);
    assert.equal(m.foodExpense, 100000); assert.equal(m.commonExpense, 0); assert.equal(m.specialExpense, 2500); assert.equal(m.expenseTotal, 102500); assert.equal(m.billTotal, 107500);
    noWrites();
    const texts: string[] = []; let pages = 1;
    const doc: any = { setTextColor() {}, setFont() {}, setFontSize() {}, setFillColor() {}, setDrawColor() {}, rect() {}, line() {}, addPage() { pages++; },
      splitTextToSize: (s: string) => s.length > 20 ? [s.slice(0, 20), s.slice(20)] : [s], text: (t: any) => { texts.push(...(Array.isArray(t) ? t : [t])); } };
    M.renderPoolingDraftPdf(doc, m, 'now');
    for (const s of ['Test Canteen', m.subtitle, 'Rs.575.00', 'Rs.500.00', 'Rs.25.00', 'Rs.50.00', 'Expenses: Rs.1000.00', 'Special expenses: Rs.25.00', 'Total expenses: Rs.1025.00', 'Bill total: Rs.1075.00', 'Draft — not published.']) assert.ok(texts.includes(s), s);
    const big = { ...m, rows: Array.from({ length: 80 }, (_, i) => ({ ...m.rows[0], name: `Member number ${i} with a long name` })) };
    texts.length = 0; pages = 1; M.renderPoolingDraftPdf(doc, big, 'now');
    assert.ok(pages > 1, 'multi-page'); for (let i = 0; i < 80; i++) assert.ok(texts.includes(`Member number ${i} with`.slice(0, 20)) && texts.includes(String(i + 1)));
    assert.equal(texts.filter(t => t === 'Member').length, pages, 'table header on every page');
  } finally { M.poolingDraftPdfAdapter.download = real; }
});

// ---- Startup / landing: white, single brand (no "Powered by" plate) ----
function loadingEl(host: any) {
  const el: any = host.querySelector('[data-testid="app-loading"]');
  assert.ok(el, 'branded loading view is shown');
  assert.match(el.className, /\bbg-white\b/);
  assert.doesNotMatch(host.innerHTML, /powered by/i);
  return el;
}
function assertWordmarkLoading(host: any) {
  const el = loadingEl(host);
  assert.equal(el.getAttribute('data-variant'), 'wordmark');
  assert.equal(el.querySelector('img'), null, 'loading screens have no icon');
  assert.match(el.textContent, /Go Canteen/);
  assert.match(el.querySelector('p')?.className || '', /text-primary-800/);
}
test('startup loading screen is white: every gap shows only the green wordmark; login stays white', async () => {
  M.resetAppPresentedForTests();
  assertWordmarkLoading((await mount(createElement(M.AppLoadingScreen))).host);
  assertWordmarkLoading((await mount(createElement(M.AppLoadingScreen, { variant: 'icon' }))).host);
  assertWordmarkLoading((await mount(createElement(M.AppLoadingScreen, { variant: 'wordmark' }))).host);
  auth.user = null;
  const l = await mount(createElement(M.Login));
  const land: any = l.host.querySelector('[data-testid="login-landing"]');
  assert.ok(land); assert.match(land.className, /\bbg-white\b/); assert.doesNotMatch(land.className, /gradient|from-primary|via-primary|to-primary|bg-primary/);
  assert.match(l.host.textContent, /Go Canteen/); assert.doesNotMatch(l.host.innerHTML, /powered by/i);
});
test('repo: no "Powered by" branding left in app source, and launcher icons are untouched', async () => {
  const fs = await import('node:fs'); const crypto = await import('node:crypto');
  const root = path.resolve(here, '..');
  for (const f of ['App.tsx', 'index.html', 'components/auth/Login.tsx', 'components/shared/SplashScreen.tsx']) assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /powered by/i, f);
  const wf = fs.readFileSync(path.join(root, '.github/workflows/android-apk.yml'), 'utf8');
  assert.match(wf, /test "\$LAUNCH_THEME" = AppTheme\.NoActionBarLaunch/); assert.match(wf, /values-night-v31/); assert.doesNotMatch(wf, /<style name="\$THEME_NAME">/);
  const icons = fs.readFileSync(path.join(here, 'launcher_icons.sha256'), 'utf8').trim().split('\n').map(l => l.split(/\s+/));
  for (const [h, f] of icons) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex'), h, f);
});
test('pre-JS paint: index.html html/body/#root are plain #ffffff, light color-scheme, white theme-color (no green/near-white gradient)', async () => {
  const fs = await import('node:fs'); const root = path.resolve(here, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  assert.doesNotMatch(css, /gradient/i);
  let checked = 0; for (const m of css.matchAll(/(?:^|\n)\s*([^{}\n]+?)\s*\{([^}]*)\}/g)) if (/^(?:html|body|#root|html, body, #root)$/.test(m[1].trim())) for (const b of m[2].matchAll(/background(?:-color)?\s*:\s*([^;]+);/g)) { checked++; assert.equal(b[1].trim().toLowerCase(), '#ffffff', `${m[1].trim()} background`); }
  assert.equal(checked, 4, 'html/body/#root page backgrounds checked');
  assert.match(css, /html, body, #root \{[^}]*background-color: #ffffff/); assert.match(css, /:root \{ color-scheme: light; \}/);
  assert.match(html, /<meta name="theme-color" content="#ffffff" \/>/); assert.match(html, /<meta name="color-scheme" content="light" \/>/);
  assert.match(fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8'), /theme_color: '#ffffff',\s*background_color: '#ffffff'/);
  assert.match(fs.readFileSync(path.join(root, 'capacitor.config.ts'), 'utf8'), /backgroundColor: '#ffffff'/);
  assert.match(html, /id="gc-boot"/); assert.match(html, /Go Canteen<\/p>/);
  const boot = html.slice(html.indexOf('id="gc-boot"'), html.indexOf('type="module"'));
  assert.doesNotMatch(boot, /gocanteen-icon|opacity:\s*0|animate-pulse|powered by/i);
  const cap = fs.readFileSync(path.join(root, 'capacitor.config.ts'), 'utf8');
  assert.match(cap, /launchShowDuration:\s*0/); assert.match(cap, /launchFadeOutDuration:\s*0/);
  const loadSrc = fs.readFileSync(path.join(root, 'components/shared/AppLoadingScreen.tsx'), 'utf8');
  assert.doesNotMatch(loadSrc, /gocanteen-icon|setTimeout|minDuration|fade-in|fade-out|animate-pulse/);
  const wf = fs.readFileSync(path.join(root, '.github/workflows/android-apk.yml'), 'utf8');
  assert.doesNotMatch(wf, /android:drawable="@mipmap\/ic_launcher_foreground"/);
  assert.match(wf, /splash_empty_icon/); assert.match(wf, /windowSplashScreenAnimatedIcon/);
  assert.match(wf, /forceDarkAllowed">false/); assert.match(wf, /grep -R -I -i -l 'powered by alien' "\$R" dist;/);
});

// ---- t72: Mess cut days editable 0..31 (text draft, validated on Save only) ----
function billingDb(days: number) {
  fakeDb.reset(); auth.user = { id: 'O1', name: 'Owner', role: 'admin' }; auth.perms = ['payments'];
  fakeDb.db.canteen_billing_settings = [{ billing_model: 'pooling', mess_cut_min_days: days, bill_send_mode: 'manual' }];
  fakeDb.rpcHandlers.set_canteen_billing_settings = (a: any) => { const row = { billing_model: a.p_billing_model, mess_cut_min_days: a.p_mess_cut_min_days, mess_cut_mode: a.p_mess_cut_mode || 'any', bill_send_mode: a.p_bill_send_mode }; fakeDb.db.canteen_billing_settings = [row]; return { data: row }; };
}
async function openBilling() { await act(async () => { await M.refreshBillingSettings(); }); const r = await mount(createElement(M.BillingModeSettings)); await tick(); return r.host; }
const daysInput = (h: any) => h.querySelector('input[aria-label="Mess cut days"]');
const saveSettings = (h: any) => click(byText(h, 'button', /^Save Billing Settings$/));
test('mess cut days: clear / 0 / 1 / 2 / 3 / 10 / 31 are typed without coercion, saved and reloaded', async () => {
  for (const n of [0, 1, 2, 3, 10, 31]) {
    billingDb(6); let h = await openBilling();
    assert.equal(daysInput(h).value, '6');
    await type(daysInput(h), ''); assert.equal(daysInput(h).value, '', 'clearing is allowed (no jump to 1)');
    if (n === 31) { await type(daysInput(h), '3'); assert.equal(daysInput(h).value, '3'); }
    await type(daysInput(h), String(n)); assert.equal(daysInput(h).value, String(n));
    await saveSettings(h);
    assert.deepEqual(rpcs('set_canteen_billing_settings').map((a: any) => a.p_mess_cut_min_days), [n]);
    assert.match(h.textContent, /Billing settings saved\./);
    for (const r of mounted.splice(0)) await act(async () => r.unmount());
    h = await openBilling(); assert.equal(daysInput(h).value, String(n), 'reloaded from the saved row');
  }
});
test('mess cut days: -1 / 32 / 1.5 / empty / text are rejected on Save with a simple message and never persisted', async () => {
  for (const bad of ['-1', '32', '1.5', '', ' ', 'abc', '07a']) {
    billingDb(6); const h = await openBilling();
    await type(daysInput(h), bad); await saveSettings(h);
    assert.equal(rpcs('set_canteen_billing_settings').length, 0, `no save for ${JSON.stringify(bad)}`);
    assert.match(h.textContent, /Mess cut days must be a whole number from 0 to 31\./);
    assert.equal(daysInput(h).value, bad, 'what the admin typed is kept, not silently replaced');
    assert.equal(fakeDb.db.canteen_billing_settings[0].mess_cut_min_days, 6);
    for (const r of mounted.splice(0)) await act(async () => r.unmount());
  }
});
test('mess cut days: an in-progress edit is not reset by a settings reload; other fields saved unchanged', async () => {
  billingDb(6); const h = await openBilling();
  await type(daysInput(h), '1');
  await act(async () => { M.publishBillingSettings({ billingModel: 'pooling', messCutMinDays: 6, billSendMode: 'manual' }); }); await tick();
  assert.equal(daysInput(h).value, '1');
  await saveSettings(h);
  assert.deepEqual(rpcs('set_canteen_billing_settings'), [{ p_billing_model: 'pooling', p_mess_cut_min_days: 1, p_bill_send_mode: 'manual', p_mess_cut_mode: 'any' }]);
});
test('service: saveBillingSettings refuses out-of-range days instead of defaulting', async () => {
  billingDb(6);
  for (const bad of [-1, 32, 1.5, NaN]) await assert.rejects(M.saveBillingSettings({ billingModel: 'pooling', messCutMinDays: bad, billSendMode: 'manual' }), /whole number from 0 to 31/);
  assert.equal(rpcs('set_canteen_billing_settings').length, 0);
});
test('mess cut mode: Consecutive / Any days is next to the days box, defaults to Any days, and is saved', async () => {
  billingDb(6); const h = await openBilling();
  const group = h.querySelector('[aria-label="Mess cut mode"]');
  assert.ok(group, 'mode control is shown for Pooling');
  const buttons = [...group.querySelectorAll('button')].map((b: any) => b.textContent.trim());
  assert.deepEqual(buttons, ['Consecutive', 'Any days']);
  const days = daysInput(h);
  assert.ok(days.compareDocumentPosition(group) & 4, 'mode control is next to / after the days box');
  await click([...group.querySelectorAll('button')].find((b: any) => b.textContent.trim() === 'Consecutive'));
  await saveSettings(h);
  assert.deepEqual(rpcs('set_canteen_billing_settings'), [{ p_billing_model: 'pooling', p_mess_cut_min_days: 6, p_bill_send_mode: 'manual', p_mess_cut_mode: 'consecutive' }]);
  for (const r of mounted.splice(0)) await act(async () => r.unmount());
  const h2 = await openBilling();
  const active = [...h2.querySelectorAll('[aria-label="Mess cut mode"] button')].find((b: any) => /text-primary-700/.test(b.className) || /bg-white/.test(b.className));
  assert.equal(active?.textContent.trim(), 'Consecutive');
});

test('auth restore, logout, OAuth, and later gaps all show only the green wordmark', async () => {
  M.resetAppPresentedForTests();
  auth.user = { id: 'M001', name: 'Member', role: 'employee' }; auth.loading = true; auth.googleOAuthInProgress = false;
  assertWordmarkLoading((await mount(createElement(M.AppContent))).host);
  M.markAppPresented();
  auth.loading = true; auth.user = null; auth.googleOAuthInProgress = false;
  assertWordmarkLoading((await mount(createElement(M.AppContent))).host);
  auth.loading = false; auth.user = null; auth.googleOAuthInProgress = true;
  assertWordmarkLoading((await mount(createElement(M.AppContent))).host);
  assertWordmarkLoading((await mount(createElement(M.Login))).host);
});

test('AI Intelligence hides finance panels in Pooling and keeps them in Standard', async () => {
  auth.user = { id: 'O1', name: 'Owner', role: 'admin' }; auth.perms = ['payments', 'bills', 'orders', 'members'];
  const financeHeadings = ['Financial Trend', 'Member Behaviour Intelligence', 'Payment Behaviour Intelligence', 'Financial Intelligence', 'Revenue / Expense / Net Revenue Trends'];
  standard();
  const std = await mount(createElement(M.AIIntelligence));
  for (const label of financeHeadings) assert.ok(std.host.textContent.includes(label), label + ' visible in Standard');
  assert.match(std.host.textContent, /Meal Pattern Analysis/);
  const fs = await import('node:fs');
  const aiSrc = fs.readFileSync(path.join(path.resolve(here, '..'), 'components/admin/AIIntelligence.tsx'), 'utf8');
  assert.match(aiSrc, /\{!pooling&&<div><h4 className="font-semibold">Monthly Financial Forecast/);
  pooling();
  const pool = await mount(createElement(M.AIIntelligence));
  for (const label of financeHeadings) assert.equal(pool.host.textContent.includes(label), false, label + ' hidden in Pooling');
  assert.match(pool.host.textContent, /Meal Pattern Analysis/);
  assert.match(pool.host.textContent, /Quantity & Kitchen Intelligence/);
  const poolForecast = [...pool.host.querySelectorAll('button')].find((e: any) => /Forecasting/.test(e.textContent || ''));
  await click(poolForecast);
  assert.match(pool.host.textContent, /Forecasting/);
  assert.equal(pool.host.textContent.includes('Monthly Financial Forecast'), false);
  assert.equal(pool.host.textContent.includes('Net Revenue'), false);
});

test('repo: poll notifications are not inserted from the browser client', async () => {
  const fs = await import('node:fs');
  const polls = fs.readFileSync(path.join(path.resolve(here, '..'), 'services/polls.ts'), 'utf8');
  assert.doesNotMatch(polls, /notifyAll|from\('notifications'\)\.insert/);
  const deliver = fs.readFileSync(path.join(path.resolve(here, '..'), 'supabase/functions/deliver-member-push/index.ts'), 'utf8');
  assert.match(deliver, /'poll_id'/);
});


function seedPolls() {
  fakeDb.reset();
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  fakeDb.db.polls = [
    { id: 'ended', title: 'Old Lunch Poll', questions: [{ id: 'q1', text: 'Done?', options: ['Yes', 'No'], allowMultiple: false }], starts_at: iso(now - 3e6), ends_at: iso(now - 6e5), enabled: true, created_at: iso(now - 3e6) },
    { id: 'live', title: 'Live Dinner Poll', questions: [{ id: 'q1', text: 'Soup?', options: ['Yes', 'No'], allowMultiple: false }], starts_at: iso(now - 6e5), ends_at: iso(now + 3e6), enabled: true, created_at: iso(now - 1e5) },
    { id: 'soon', title: 'Upcoming Breakfast Poll', questions: [], starts_at: iso(now + 6e5), ends_at: iso(now + 3e6), enabled: true, created_at: iso(now) },
  ];
  fakeDb.db.poll_responses = [];
}
test('member login shows only a currently live poll, never ended history or a scheduled preview', async () => {
  seedPolls(); auth.user = { id: 'M001', name: 'Member', role: 'employee' };
  const h = (await mount(createElement(M.MemberPoll))).host;
  assert.match(h.textContent, /Live Dinner Poll/);
  assert.doesNotMatch(h.textContent, /Old Lunch Poll|Upcoming Breakfast Poll/);
});
test('member login shows nothing when the only polls have already ended', async () => {
  seedPolls(); fakeDb.db.polls = fakeDb.db.polls.filter((p: any) => p.id === 'ended');
  auth.user = { id: 'M001', name: 'Member', role: 'employee' };
  const h = (await mount(createElement(M.MemberPoll))).host;
  assert.equal(h.textContent.trim(), '');
  assert.doesNotMatch(h.textContent, /Old Lunch Poll|Poll/);
});
test('admin Poll settings still list ended polls and their results download', async () => {
  seedPolls(); auth.user = { id: 'O1', name: 'Owner', role: 'admin' }; auth.perms = ['payments'];
  const h = (await mount(createElement(M.PollSettings))).host;
  assert.match(h.textContent, /Old Lunch Poll/);
  assert.match(h.textContent, /Live Dinner Poll/);
  assert.match(h.textContent, /Upcoming Breakfast Poll/);
  assert.match(h.textContent, /Ended/);
  assert.match(h.textContent, /Download Results PDF/);
});

test('admin create-poll form defaults to On; admin can still switch Off; save sends enabled true', async () => {
  fakeDb.reset();
  auth.user = { id: 'O1', identityId: 'o1', name: 'Owner', role: 'admin', canteenId: 'can1' };
  auth.perms = ['payments'];
  fakeDb.setAuthUid('o1');
  fakeDb.db.profiles = [{ id: 'o1', canteen_id: 'can1', role: 'admin' }];
  fakeDb.db.polls = [];
  const { host } = await mount(createElement(M.PollSettings));
  await tick(6);
  const onBtn = byText(host, 'button', /^On$/);
  const offBtn = byText(host, 'button', /^Off$/);
  assert.ok(onBtn); assert.ok(offBtn);
  assert.match(onBtn.className, /bg-white/);
  assert.match(onBtn.className, /text-primary-700/);
  assert.doesNotMatch(offBtn.className, /bg-white text-primary-700/);
  // Admin can still switch Off, then back On
  await click(offBtn); await tick(2);
  assert.match(offBtn.className, /bg-white/);
  assert.doesNotMatch(onBtn.className, /bg-white text-primary-700/);
  await click(onBtn); await tick(2);
  assert.match(onBtn.className, /bg-white/);
  // Save a new poll without touching Off — payload is enabled: true
  const title: any = host.querySelector('input[placeholder="Poll title"]');
  const q: any = host.querySelector('input[placeholder="Question text"]');
  const opts = host.querySelectorAll('input[placeholder^="Option"]');
  await type(title, 'Lunch preference');
  await type(q, 'What should we serve?');
  await type(opts[0], 'Fish');
  await type(opts[1], 'Chicken');
  const times = host.querySelectorAll('input[type="datetime-local"]');
  await type(times[0], '2026-11-24T09:00');
  await type(times[1], '2026-11-24T18:00');
  await click(byText(host, 'button', /^Save Poll$/));
  await tick(8);
  const inserts = fakeDb.calls.filter((c: any) => c.table === 'polls' && (c.ops || []).some((o: any) => o[0] === 'insert'));
  assert.ok(inserts.length >= 1);
  const row = inserts.at(-1).ops.find((o: any) => o[0] === 'insert')[1][0];
  const rec = Array.isArray(row) ? row[0] : row;
  assert.equal(rec.enabled, true);
  assert.equal(rec.title, 'Lunch preference');
  // After save, the next create form is still defaulted to On
  assert.match(byText(host, 'button', /^On$/).className, /bg-white/);
  assert.match(byText(host, 'button', /^On$/).className, /text-primary-700/);
});


test('admin can download an ended poll results PDF through the shared deliverPdf path (web + Android), read-only', async () => {
  seedPolls(); auth.user = { id: 'O1', name: 'Owner', role: 'admin', canteenName: 'Kochi' }; auth.perms = ['payments'];
  fakeDb.db.poll_responses = [
    { poll_id: 'ended', member_id: 'E1', member_name: 'Asha', answers: { q1: ['Yes'] }, submitted_at: new Date(Date.now() - 2e6).toISOString() },
    { poll_id: 'ended', member_id: 'E2', member_name: 'Biju', answers: { q1: ['No'] }, submitted_at: new Date(Date.now() - 1e6).toISOString() },
  ];
  let snapCalls = 0;
  fakeDb.rpcHandlers.admin_poll_result_snapshot = (a: any) => {
    snapCalls += 1;
    const pl = fakeDb.db.polls.find((x: any) => x.id === a.p_poll_id);
    const rs = fakeDb.db.poll_responses.filter((r: any) => r.poll_id === a.p_poll_id);
    return { data: { pollId: pl.id, title: pl.title, questions: pl.questions, startsAt: pl.starts_at, endsAt: pl.ends_at, responseCount: rs.length,
      responses: rs.map((r: any) => ({ memberId: r.member_id, memberName: r.member_name, answers: r.answers, submittedAt: r.submitted_at })), snapshotAt: new Date().toISOString() } };
  };
  const before = JSON.stringify({ polls: fakeDb.db.polls, responses: fakeDb.db.poll_responses });
  const captured: any[] = [];
  const prev = M.pollResultsPdfAdapter.download;
  M.pollResultsPdfAdapter.download = async (m: any) => { captured.push(m); };
  try {
    const h = (await mount(createElement(M.PollSettings))).host;
    const endedBtn: any = h.querySelector('[data-testid="poll-download-ended"]');
    const liveBtn: any = h.querySelector('[data-testid="poll-download-live"]');
    assert.ok(endedBtn); assert.equal(endedBtn.disabled, false);
    assert.ok(liveBtn); assert.equal(liveBtn.disabled, true);
    await click(endedBtn);
    assert.equal(captured.length, 1);
    const m = captured[0];
    assert.equal(m.title, 'Old Lunch Poll');
    assert.equal(m.status, 'Ended');
    assert.equal(m.responseCount, 2);
    assert.deepEqual(m.questions[0].tallies, [{ option: 'Yes', count: 1 }, { option: 'No', count: 1 }]);
    assert.deepEqual(m.rows.map((r: any) => r.memberName), ['Asha', 'Biju']);
    assert.equal(m.canteenName, 'Kochi');
    assert.doesNotMatch(h.textContent, /Could not download/);
    assert.equal(JSON.stringify({ polls: fakeDb.db.polls, responses: fakeDb.db.poll_responses }), before);
    M.pollResultsPdfAdapter.download = async () => { throw new Error('share cancelled'); };
    await click(h.querySelector('[data-testid="poll-download-ended"]'));
    assert.match(h.textContent, /Could not download poll results: share cancelled/);
    // Final results are fetched once per ended poll and reused; raw responses are not re-queried.
    assert.equal(snapCalls, 1);
    assert.equal(fakeDb.calls.filter((c: any) => c.table === 'poll_responses').length, 0);
    assert.equal(h.querySelector('[data-testid="poll-download-ended"]').className.includes('animate-pulse'), false);
  } finally { M.pollResultsPdfAdapter.download = prev; }
  const fs = await import('node:fs');
  const src = fs.readFileSync(path.join(path.resolve(here, '..'), 'components/admin/PollSettings.tsx'), 'utf8');
  assert.doesNotMatch(src, /doc\.save\(/);
  const pdfSrc = fs.readFileSync(path.join(path.resolve(here, '..'), 'utils/pollResultsPdf.ts'), 'utf8');
  assert.match(pdfSrc, /deliverPdf\(doc, model\.filename\)/);
});

test('poll results PDF renders summary + responses with light cell fills (no black cells)', () => {
  const poll = { id: 'p1', title: 'Menu fixation', questions: [{ id: 'q1', text: 'Lunch?', options: ['Rice', 'Chapati'], allowMultiple: false }, { id: 'q2', text: 'Extras', options: ['Egg', 'Fish'], allowMultiple: true }], startsAt: '2026-11-08T13:46:00Z', endsAt: '2026-11-08T14:46:00Z', enabled: true };
  const model = M.buildPollResultsPdfModel(poll, [{ memberId: 'E1', memberName: 'Asha', answers: { q1: ['Rice'], q2: ['Egg', 'Fish'] }, submittedAt: '2026-11-08T13:50:00Z' }], 'Kochi');
  assert.deepEqual(model.questions[1].tallies, [{ option: 'Egg', count: 1 }, { option: 'Fish', count: 1 }]);
  assert.deepEqual(model.rows[0].answers, ['Rice', 'Egg, Fish']);
  const ops: string[] = [];
  const fakeDoc = {
    setTextColor() { ops.push('tc'); }, setFont() {}, setFontSize() {}, setFillColor(...a: number[]) { ops.push(`fill:${a.join(',')}`); },
    setDrawColor() {}, setLineWidth() {}, rect() { ops.push('rect'); }, addPage() {}, setPage() {}, getNumberOfPages() { return 1; },
    splitTextToSize(s: string) { return [String(s ?? '')]; }, text(s: any) { ops.push(`text:${s}`); },
  };
  M.renderPollResultsPdf(fakeDoc, model, 'now');
  ops.forEach((op, i) => {
    if (op !== 'rect') return;
    const prev = ops[i - 1];
    assert.ok(prev.startsWith('fill:'), `rect ${i} preceded by ${prev}`);
    const rgb = prev.slice(5).split(',').map(Number);
    assert.ok(rgb[0] + rgb[1] + rgb[2] > 600, prev);
  });
  const txt = ops.filter(o => o.startsWith('text:')).join('|');
  assert.match(txt, /POLL RESULTS/); assert.match(txt, /Menu fixation/); assert.match(txt, /1 vote \(100%\)/); assert.match(txt, /Asha/);
});

test('Pooling Expenses shows Download PDF and generates a monthly report; Standard hides it', async () => {
  fakeDb.reset();
  auth.user = { id: 'O1', name: 'Owner', role: 'admin', canteenName: 'Test Canteen' }; auth.perms = ['expenses'];
  fakeDb.db.expenses = [
    { id: 'e1', expense_date: '2026-10-07', amount: 150, description: 'Vegetables' },
    { id: 'e2', expense_date: '2026-10-12', amount: 80.5, description: 'Oil' },
    { id: 'e3', expense_date: '2026-09-03', amount: 40, description: 'Gas' },
  ];
  pooling();
  const r = await mount(createElement(M.Expenses));
  const box = r.host.querySelector('[data-testid="expense-pdf-download"]');
  assert.ok(box, 'Pooling Expenses shows Download PDF');
  assert.match(box.textContent, /Download PDF/);
  const yearSel: any = r.host.querySelector('[aria-label="Expense PDF year"]');
  const monthSel: any = r.host.querySelector('[aria-label="Expense PDF month"]');
  assert.ok(yearSel && monthSel);
  const setSel = Object.getOwnPropertyDescriptor((win as any).HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => { setSel.call(yearSel, '2026'); yearSel.dispatchEvent(new (win as any).Event('change', { bubbles: true })); });
  await act(async () => { setSel.call(monthSel, '10'); monthSel.dispatchEvent(new (win as any).Event('change', { bubbles: true })); });
  await tick(1);
  const captured: any[] = [];
  const prev = M.expensesPdfAdapter.download;
  M.expensesPdfAdapter.download = async (m: any) => { captured.push(m); };
  try {
    await click([...box.querySelectorAll('button')].find((b: any) => /Download PDF/.test(b.textContent || '')));
    assert.equal(captured.length, 1);
    assert.equal(captured[0].canteenName, 'Test Canteen');
    assert.equal(captured[0].year, 2026);
    assert.equal(captured[0].month, 10);
    assert.equal(captured[0].empty, false);
    assert.equal(captured[0].rows.length, 2);
    assert.equal(captured[0].total, 230.5);
    assert.match(captured[0].filename, /2026-10/);
    assert.ok(captured[0].rows.some((row: any) => row.description === 'Vegetables' && row.amount === 150));
    await act(async () => { setSel.call(monthSel, '11'); monthSel.dispatchEvent(new (win as any).Event('change', { bubbles: true })); });
    await tick(1);
    await click([...r.host.querySelectorAll('button')].find((b: any) => /Download PDF/.test(b.textContent || '')));
    assert.equal(captured[1].empty, true);
    assert.equal(captured[1].rows.length, 0);
    assert.match(r.host.textContent, /No expenses for this month/);
    const rec: string[] = [];
    const doc = { setTextColor() {}, setFont() {}, setFontSize() {}, setFillColor() {}, setDrawColor() {}, rect() {}, line() {}, addPage() {}, splitTextToSize: (s: string) => [s], text: (s: any) => { (Array.isArray(s) ? s : [s]).forEach((x: any) => { if (typeof x === 'string') rec.push(x); }); } };
    M.renderExpensesPdf(doc, captured[1], 'now');
    assert.ok(rec.includes('No expenses for this month.'));
    rec.length = 0;
    M.renderExpensesPdf(doc, captured[0], 'now');
    assert.ok(rec.includes('GO CANTEEN'));
    assert.ok(rec.includes('Test Canteen'));
    assert.ok(rec.some((s: string) => /EXPENSES/.test(s) && /October/.test(s)));
    assert.ok(rec.includes('Vegetables'));
    assert.ok(rec.includes('Rs.230.50') || rec.includes('Total: Rs.230.50'));
  } finally {
    M.expensesPdfAdapter.download = prev;
  }
  standard();
  const s = await mount(createElement(M.Expenses));
  assert.equal(s.host.querySelector('[data-testid="expense-pdf-download"]'), null, 'Standard hides expense PDF download');
});

test('Pooling Expenses Share among: People who eat / Common bill; Standard hides it; save stores split_mode', async () => {
  fakeDb.reset(); asAdmin(); pooling();
  const r = await mount(createElement(M.Expenses));
  const group = r.host.querySelector('[data-testid="expense-split-mode"]');
  assert.ok(group, 'Pooling Expenses shows Share among');
  const buttons = [...group.querySelectorAll('button')].map((b: any) => b.textContent.trim());
  assert.deepEqual(buttons, ['People who eat', 'Common bill (all members)']);
  const active = [...group.querySelectorAll('button')].find((b: any) => /bg-white/.test(b.className));
  assert.equal(active?.textContent.trim(), 'People who eat');
  await click([...group.querySelectorAll('button')].find((b: any) => b.textContent.includes('Common bill')));
  await type(r.host.querySelector('input[type="date"]'), '2026-11-10');
  await type(r.host.querySelector('input[placeholder="Amount"]'), '900');
  await type(r.host.querySelector('input[placeholder="Description"]'), 'Union');
  await click(byText(r.host, 'button', /^Add Expense$/)); await tick();
  const saved = fakeDb.db.expenses.find((e: any) => e.description === 'Union');
  assert.equal(saved?.split_mode, 'all_members');
  assert.equal(Number(saved?.amount), 900);

  fakeDb.reset(); asAdmin(); // standard default
  const s = await mount(createElement(M.Expenses));
  assert.equal(s.host.querySelector('[data-testid="expense-split-mode"]'), null, 'Standard hides Share among');
});


test('member published-bill PDF is offered only for published months and uses the stored total when lines differ', async () => {
  fakeDb.reset();
  fakeDb.setAuthUid('mid-1');
  auth.user = { id: 'M001', identityId: 'mid-1', name: 'Anu', role: 'employee', canteenName: 'Test Canteen' };
  data.orders = [{
    date: '2026-10-07', status: 'active', orderSource: 'admin',
    items: { rice: true }, itemNames: { rice: 'Rice' }, itemQuantities: { rice: 1 }, itemPrices: { rice: 80 },
    guestName: 'Ravi', guestItems: { tea: true }, guestItemNames: { tea: 'Tea' }, guestItemQuantities: { tea: 1 }, guestItemPrices: { tea: 20 },
  }];
  fakeDb.db.profiles = [{ id: 'mid-1', employee_code: 'M001' }];
  fakeDb.db.employee_adjustments = [{ id: 'adj1', employee_id: 'mid-1', adjustment_date: '2026-10-07', amount: -20, description: 'Less rice' }];
  fakeDb.db.monthly_bills = [
    { id: 'b1', employee_id: 'mid-1', bill_year: 2026, bill_month: 10, published: true, food_total: 80, guest_food_total: 20, admin_added_total: -20, special_items_total: 0, total: 80, member_name_snapshot: 'Anu' },
    { id: 'b2', employee_id: 'mid-1', bill_year: 2026, bill_month: 9, published: false, food_total: 10, guest_food_total: 0, admin_added_total: 0, total: 10 },
  ];
  standard();
  const r = await mount(createElement(M.Bills));
  const box = r.host.querySelector('[data-testid="member-bill-pdf-download"]');
  assert.ok(box, 'published bills show Download PDF');
  const months = [...box.querySelectorAll('[aria-label="Bill PDF month"] option')].map((o: any) => o.value);
  assert.deepEqual(months, ['10']);
  const captured: any[] = [];
  const prev = M.memberBillPdfAdapter.download;
  M.memberBillPdfAdapter.download = async (m: any) => { captured.push(m); };
  try {
    await click([...box.querySelectorAll('button')].find((b: any) => /Download PDF/.test(b.textContent || '')));
    assert.equal(captured.length, 1);
    assert.equal(captured[0].publishedTotal, 80);
    assert.equal(captured[0].billingModel, 'standard');
    assert.ok(captured[0].entries.some((e: any) => e.label === 'Admin order'));
    assert.ok(captured[0].entries.some((e: any) => e.label === 'Guest order'));
    assert.ok(captured[0].entries.some((e: any) => e.label === 'Admin deduction' && e.amount === -20));
    assert.ok(captured[0].rows.some((r: any) => r.kind === 'grand_total' && r.amount === 80));
    assert.ok(captured[0].rows.some((r: any) => r.orderType === 'Guest order' && r.name === 'Ravi' && r.item === 'Tea'));
    assert.ok(captured[0].rows.some((r: any) => r.kind === 'day_subtotal' && r.amount === 80));
    const mismatch = M.buildMemberBillPdfModel(
      { bill_year: 2026, bill_month: 10, food_total: 100, guest_food_total: 0, admin_added_total: 0, total: 250 },
      [{ date: '2026-10-01', status: 'active', items: { x: true }, itemNames: { x: 'X' }, itemQuantities: { x: 1 }, itemPrices: { x: 100 } }],
      [], 'Test Canteen', 'Anu', 'standard'
    );
    assert.equal(mismatch.computedTotal, 100);
    assert.equal(mismatch.publishedTotal, 250);
    assert.equal(mismatch.reconciled, false);
    assert.equal(mismatch.roundingAdjustment, 150);
    assert.equal(mismatch.rows.find((r: any) => r.kind === 'adjustment')?.amount, 150);
    assert.equal(mismatch.rows.find((r: any) => r.kind === 'grand_total')?.amount, 250);
  } finally {
    M.memberBillPdfAdapter.download = prev;
  }
});


test('member bill PDF table rows cover serial numbers, day subtotals, pooling (no item prices) and page chrome', () => {
  const bill = {
    bill_year: 2026, bill_month: 10,
    food_total: 80, guest_food_total: 20, admin_added_total: -20, special_items_total: 0,
    total: 80, member_name_snapshot: 'Anu', published: true,
  };
  const orders = [{
    date: '2026-10-07', status: 'active', orderSource: 'admin', guestName: 'Ravi',
    items: { rice: true }, itemNames: { rice: 'Rice' }, itemQuantities: { rice: 1 }, itemPrices: { rice: 80 },
    guestItems: { tea: true }, guestItemNames: { tea: 'Tea' }, guestItemQuantities: { tea: 2 }, guestItemPrices: { tea: 20 },
  }];
  const adjs = [{ adjustment_date: '2026-10-07', amount: -20, description: 'Less rice' }];
  const model = M.buildMemberBillPdfModel(bill, orders, adjs, 'Test Canteen', 'Anu', 'standard');
  const items = model.rows.filter((r: any) => r.kind === 'item');
  assert.deepEqual(items.map((r: any) => r.sno), [1, 1, 1]);
  assert.equal(items[0].orderType, 'Admin order');
  assert.equal(items[0].name, 'Anu');
  assert.equal(items[1].orderType, 'Guest order');
  assert.equal(items[1].name, 'Ravi');
  assert.equal(items[1].amount, 40);
  assert.equal(items[2].orderType, 'Admin deduction');
  assert.equal(model.rows.find((r: any) => r.kind === 'day_subtotal')?.amount, 100);
  assert.equal(model.rows.find((r: any) => r.kind === 'grand_total')?.amount, 80);
  assert.equal(model.billStatus, 'Published');
  const unnamed = M.buildMemberBillPdfModel(bill, [{ ...orders[0], guestName: '' }], [], 'Test Canteen', 'Anu', 'standard');
  assert.equal(unnamed.rows.find((r: any) => r.orderType === 'Guest order')?.name, 'Guest');
  const pooling = M.buildMemberBillPdfModel(
    { ...bill, food_total: 400, guest_food_total: 0, admin_added_total: -20, special_items_total: 30, total: 410 },
    orders, adjs, 'Test Canteen', 'Anu', 'pooling'
  );
  assert.ok(pooling.rows.filter((r: any) => r.kind === 'item').every((r: any) => r.amount == null));
  assert.equal(pooling.rows.filter((r: any) => r.kind === 'day_subtotal').length, 1);
  assert.deepEqual(pooling.rows.filter((r: any) => r.kind === 'item').map((r: any) => r.sno), [1, 1, 1]);
  assert.equal(pooling.rows.find((r: any) => r.kind === 'grand_total')?.amount, 410);
  assert.equal(pooling.breakdown.memberFood, 400);
  const days = M.buildMemberBillPdfModel(
    { bill_year: 2026, bill_month: 10, food_total: 150, guest_food_total: 0, admin_added_total: 0, total: 150 },
    [
      { date: '2026-10-01', status: 'active', items: { a: true }, itemNames: { a: 'A' }, itemQuantities: { a: 1 }, itemPrices: { a: 50 } },
      { date: '2026-10-02', status: 'active', items: { b: true }, itemNames: { b: 'B' }, itemQuantities: { b: 1 }, itemPrices: { b: 100 } },
    ],
    [], 'Test Canteen', 'Anu', 'standard'
  );
  assert.deepEqual(days.rows.filter((r: any) => r.kind === 'day_subtotal').map((r: any) => r.amount), [50, 100]);
  assert.deepEqual(days.rows.filter((r: any) => r.kind === 'item').map((r: any) => r.sno), [1, 2]);
  assert.equal(days.reconciled, true);
  const texts: string[] = [];
  const fakeDoc = {
    setTextColor() {}, setFont() {}, setFontSize() {}, setFillColor() {}, setDrawColor() {}, setLineWidth() {},
    rect() {}, line() {}, addPage() {}, setPage() {}, getNumberOfPages() { return 1; },
    splitTextToSize(s: string) { return [String(s ?? '')]; },
    text(s: any) { texts.push(Array.isArray(s) ? s.join(' ') : String(s)); },
  };
  M.renderMemberBillPdf(fakeDoc, model, '11 Nov 2026, 7:00 am');
  const joined = texts.join('\n');
  assert.match(joined, /Test Canteen/);
  assert.match(joined, /Member: Anu/);
  assert.match(joined, /Status: Published/);
  assert.match(joined, /S\.No/);
  assert.match(joined, /Order type/);
  assert.match(joined, /Page 1 of 1/);
  const published = M.buildMemberBillPdfModel(
    { bill_year: 2026, bill_month: 11, food_total: 200, guest_food_total: 0, admin_added_total: 0, total: 200,
      billing_start_date: '2026-11-01', billing_end_date: '2026-11-11', published_at: '2026-11-11T01:29:47.660Z' },
    [
      { date: '2026-11-10', status: 'active', orderSource: 'admin', createdAt: '2026-11-11T01:54:55.396Z',
        items: { salad: true, mutton: true }, itemNames: { salad: 'Chicken salad', mutton: 'Mutton biryani' },
        itemQuantities: { salad: 1, mutton: 1 }, itemPrices: { salad: 180, mutton: 350 } },
      { date: '2026-11-11', status: 'active', orderSource: 'admin', createdAt: '2026-11-11T01:29:11.185Z',
        items: { chicken: true }, itemNames: { chicken: 'Chicken biryani' }, itemQuantities: { chicken: 1 }, itemPrices: { chicken: 200 } },
    ],
    [], 'K', 'Amal', 'standard'
  );
  assert.deepEqual(published.rows.filter((r: any) => r.kind === 'item').map((r: any) => r.item), ['Chicken biryani']);
  assert.equal(published.computedTotal, 200);
  assert.equal(published.publishedTotal, 200);
  assert.equal(published.reconciled, true);
  assert.equal(published.rows.some((r: any) => r.kind === 'adjustment'), false);
  assert.equal(published.rows.find((r: any) => r.kind === 'grand_total')?.amount, 200);
});

test('member bill PDF sets fill color immediately before every rect so cells do not inherit text color', () => {
  const bill = {
    bill_year: 2026, bill_month: 11, food_total: 200, guest_food_total: 0, admin_added_total: 0, total: 200,
    published: true, published_at: '2026-11-11T01:29:47.660Z',
    billing_start_date: '2026-11-01', billing_end_date: '2026-11-11',
  };
  const orders = [{
    date: '2026-11-11', status: 'active', orderSource: 'admin', createdAt: '2026-11-11T01:29:11.000Z',
    items: { chicken: true }, itemNames: { chicken: 'Chicken biryani' }, itemQuantities: { chicken: 1 }, itemPrices: { chicken: 200 },
  }];
  const model = M.buildMemberBillPdfModel(bill, orders, [], 'K', 'Amal', 'standard');
  const ops: string[] = [];
  const fakeDoc = {
    setTextColor(...a: number[]) { ops.push(`textColor:${a.join(',')}`); },
    setFont() {}, setFontSize() {},
    setFillColor(...a: number[]) { ops.push(`fill:${a.join(',')}`); },
    setDrawColor() {}, setLineWidth() {},
    rect(_x: number, _y: number, _w: number, _h: number, style?: string) { ops.push(`rect:${style || ''}`); },
    line() {}, addPage() {}, setPage() {}, getNumberOfPages() { return 1; },
    splitTextToSize(s: string) { return [String(s ?? '')]; },
    text(s: any) { ops.push(`text:${Array.isArray(s) ? s.join(' ') : String(s)}`); },
  };
  M.renderMemberBillPdf(fakeDoc, model, '11/11/2026, 7:25:00 am');
  const rects = ops.map((op, i) => ({ op, i })).filter(x => x.op.startsWith('rect:'));
  assert.ok(rects.length >= 8, 'table paints multiple cells');
  for (const { op, i } of rects) {
    const prev = [...ops.slice(0, i)].reverse().find(x => x.startsWith('fill:') || x.startsWith('textColor:') || x.startsWith('text:'));
    assert.equal(prev?.startsWith('fill:'), true, `rect at ${i} (${op}) must follow setFillColor, got ${prev}`);
    const rgb = (prev || '').slice(5).split(',').map(Number);
    assert.ok(rgb.length >= 3 && rgb.every(n => Number.isFinite(n)), prev);
    assert.ok(rgb[0] + rgb[1] + rgb[2] > 80, `fill ${prev} is too dark for a cell background`);
  }
  const joined = ops.filter(o => o.startsWith('text:')).join('|');
  assert.match(joined, /Admin order/);
  assert.match(joined, /Chicken biryani/);
});

test('Admin extra amount accepts a minus within unbilled room and rejects published or oversize minuses', async () => {
  fakeDb.reset();
  auth.user = { id: 'O1', name: 'Owner', role: 'admin' }; auth.perms = ['payments'];
  data.users = [{ id: 'E1', identityId: 'eid-1', name: 'Asha', role: 'employee', status: 'active' }];
  fakeDb.db.profiles = [{ id: 'eid-1', employee_code: 'E1' }];
  let room = { published: false, available: 50 };
  fakeDb.rpcHandlers.get_member_unbilled_admin_room = () => ({ data: room });
  const r = await mount(createElement(M.AdminEmployeeOrder));
  const pick = r.host.querySelector('select');
  const setSel = Object.getOwnPropertyDescriptor((win as any).HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => { setSel.call(pick, 'E1'); pick.dispatchEvent(new (win as any).Event('change', { bubbles: true })); });
  await tick(2);
  assert.match(r.host.textContent, /Unbilled amount available for minus: ₹50\.00/);
  const amt = r.host.querySelector('[data-testid="admin-extra-amount"]');
  await type(amt, '-20');
  await click(byText(r.host, 'button', /^Add Amount$/));
  const inserted = fakeDb.db.employee_adjustments || [];
  assert.equal(inserted.length, 1);
  assert.equal(Number(inserted[0].amount), -20);
  assert.match(r.host.textContent, /−₹20\.00|recorded −₹20/);
  room = { published: true, available: 0 };
  await act(async () => { /* rerender via changing employee to refetch */ });
  // remount to pick up published room
  for (const mnt of mounted.splice(0)) await act(async () => mnt.unmount());
  const r2 = await mount(createElement(M.AdminEmployeeOrder));
  const pick2 = r2.host.querySelector('select');
  await act(async () => { setSel.call(pick2, 'E1'); pick2.dispatchEvent(new (win as any).Event('change', { bubbles: true })); });
  await tick(2);
  assert.match(r2.host.textContent, /already published/);
  const amt2 = r2.host.querySelector('[data-testid="admin-extra-amount"]');
  await type(amt2, '-10');
  await click(byText(r2.host, 'button', /^Add Amount$/));
  assert.match(r2.host.textContent, /already published/);
  assert.equal(M.negativeAdjustmentBlocked(-20, { published: false, available: 10 }), "Minus amount can't exceed this member's unbilled amount (₹10.00)");
  assert.equal(M.negativeAdjustmentBlocked(-20, { published: false, available: 0 }), "Minus amount can't exceed this member's unbilled amount (₹0.00)");
  assert.equal(M.parseAdminAdjustmentAmount('25').ok, true);
});

test('Super Admin canteen details show a read-only billing summary with month switching', async () => {
  fakeDb.reset();
  auth.user = { id: 'SA', name: 'Super', role: 'admin' };
  const mk = (y: number, m: number) => ({
    canteen: { id: 'C1', name: 'K', created_at: '2026-11-11T01:28:06Z', archived: false, member_login_mode: 'mobile' },
    settings: { billing_model: 'standard', bill_send_mode: 'automatic', mess_cut_min_days: 6 },
    members: { active: 4, total: 5, admins: 1 },
    period: { year: y, month: m, start: '', end: '', is_current: m === 11, today: '2026-11-11' },
    month: { published_bills: m === 11 ? 1 : 0, billed_total: m === 11 ? 200 : 0, paid: m === 11 ? 50 : 0, pending_verification: 0, outstanding: m === 11 ? 150 : 0,
      fully_paid_bills: 0, last_published_at: m === 11 ? '2026-11-11T01:29:47Z' : null, orders: m === 11 ? 2 : 0, cancelled_orders: 0, admin_orders: 2, members_ordered: 1,
      admin_added: 0, expenses: 0, unbilled: m === 11 ? 530 : null },
    all_time: { published_bills: 1, billed_total: 200, paid: 50, pending_verification: 0, outstanding: 150, first_bill_month: '2026-11-01', last_published_at: '2026-11-11T01:29:47Z', orders: 2 },
    months: [{ key: '2026-11', year: 2026, month: 11, bills: 1, billed_total: 200, paid: 50, outstanding: 150, last_published_at: '2026-11-11T01:29:47Z' }],
  });
  fakeDb.rpcHandlers.super_admin_canteen_summary = (a: any) => ({ data: mk(a.p_year, a.p_month) });
  const h = (await mount(createElement(M.SuperAdminCanteenSummary, { canteenId: 'C1' }))).host;
  const q = (id: string) => h.querySelector(`[data-testid="${id}"]`)?.textContent || '';
  assert.match(q('summary-billing-mode'), /Standard/);
  assert.match(q('summary-send-mode'), /Automatic/);
  assert.match(q('summary-members'), /4 \/ 5/);
  assert.match(q('summary-month-billed'), /200/);
  assert.match(q('summary-month-paid'), /50/);
  assert.match(q('summary-month-outstanding'), /150/);
  assert.match(q('summary-month-unbilled'), /530/);
  assert.match(q('summary-all-billed'), /200/);
  const call = fakeDb.calls.find((c: any) => c.rpc === 'super_admin_canteen_summary');
  assert.equal(call.args.p_canteen_id, 'C1');
  const sel: any = h.querySelector('[data-testid="summary-month"]');
  const setSel = Object.getOwnPropertyDescriptor((win as any).HTMLSelectElement.prototype, 'value')!.set!;
  const older = [...sel.options].map((o: any) => o.value).find((v: string) => v !== sel.value);
  await act(async () => { setSel.call(sel, older); sel.dispatchEvent(new (win as any).Event('change', { bubbles: true })); });
  await tick(4);
  assert.match(q('summary-month-unbilled'), /—/);
  assert.match(h.textContent, /current month only/);
  // read-only: only the summary RPC was called, no table writes
  assert.ok(fakeDb.calls.every((c: any) => c.rpc === 'super_admin_canteen_summary'), JSON.stringify(fakeDb.calls));
  fakeDb.rpcHandlers.super_admin_canteen_summary = () => ({ error: { message: 'Super Admin authorization required' } });
  const h2 = (await mount(createElement(M.SuperAdminCanteenSummary, { canteenId: 'C2' }))).host;
  assert.match(h2.textContent, /Super Admin authorization required/);
  const fs = await import('node:fs');
  const sql = fs.readFileSync(path.join(path.resolve(here, '..'), 'supabase/migrations/20261111160000_super_admin_canteen_summary.sql'), 'utf8');
  assert.match(sql, /if not public\.is_super_admin\(\) then\s+raise exception 'Super Admin authorization required'/);
  assert.doesNotMatch(sql.replace(/--.*$/gm, ''), /\b(insert into|update public\.|delete from)\b/i);
  assert.match(sql, /revoke all on function public\.super_admin_canteen_summary\(uuid, integer, integer\) from public, anon/);
});

test('Poll page has no periodic refresh: loads once, manual Refresh reloads, no blinking download button', async () => {
  seedPolls(); auth.user = { id: 'O1', name: 'Owner', role: 'admin' }; auth.perms = ['payments'];
  const loads = () => fakeDb.calls.filter((c: any) => c.table === 'polls' && !(c.ops || []).some((o: any) => o[0] === 'delete')).length;
  const h = (await mount(createElement(M.PollSettings))).host;
  const first = loads();
  assert.ok(first >= 1);
  await tick(10);
  assert.equal(loads(), first, 'no automatic re-fetch');
  assert.doesNotMatch(h.innerHTML, /animate-pulse/);
  await click(h.querySelector('[data-testid="poll-refresh"]'));
  assert.ok(loads() > first, 'manual refresh reloads');
  const src = (await import('node:fs')).readFileSync(path.join(path.resolve(here, '..'), 'components/admin/PollSettings.tsx'), 'utf8');
  assert.doesNotMatch(src, /setInterval|postgres_changes/);
});

test('member poll: no 20s polling and the stable poll object does not re-fetch responses', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(path.join(path.resolve(here, '..'), 'hooks/usePoll.ts'), 'utf8');
  assert.doesNotMatch(src, /setInterval\(load, 20000\)/);
  assert.match(src, /5 \* 60_000/);
  assert.match(src, /visibilitychange/);
  const mp = fs.readFileSync(path.join(path.resolve(here, '..'), 'components/employee/MemberPoll.tsx'), 'utf8');
  assert.match(mp, /\[pollId, meId\]/);
  seedPolls(); auth.user = { id: 'M001', name: 'Member', role: 'employee' };
  const h = (await mount(createElement(M.MemberPoll))).host;
  assert.match(h.textContent, /Live Dinner Poll/);
  const respLoads = () => fakeDb.calls.filter((c: any) => c.table === 'poll_responses').length;
  const n = respLoads();
  await tick(10);
  assert.equal(respLoads(), n);
});

test('Super Admin canteen Members and Menu load only on click and are read-only', async () => {
  fakeDb.reset(); auth.user = { id: 'SA', name: 'Super', role: 'admin' };
  fakeDb.rpcHandlers.super_admin_canteen_members = () => ({ data: [
    { id: 'a1', name: 'Owner A', employee_code: 'GOOGLE-x', sr_number: null, mobile: null, email: 'owner@gmail.com', role: 'admin', admin_role: 'owner', status: 'active', joined_at: '2026-10-29T05:00:00Z' },
    { id: 'm1', name: 'Asha', employee_code: 'E1', sr_number: 'S1', mobile: '9876543210', email: null, role: 'employee', admin_role: null, status: 'active', joined_at: '2026-11-01T05:00:00Z' },
    { id: 'm2', name: 'Gone', employee_code: 'E2', sr_number: null, mobile: '9000000000', email: null, role: 'employee', admin_role: null, status: 'deleted', joined_at: '2026-11-01T05:00:00Z' },
  ] });
  fakeDb.rpcHandlers.super_admin_canteen_menu = () => ({ data: {
    items: [{ item_code: 'cb', item_name: 'Chicken biryani', unit_price: 200, active: true, archived: false, category: 'Lunch' }],
    today: '2026-11-11', today_menu: [], weekly: [{ weekday: 1, item_code: 'rf', item_name: 'Rice with fish', unit_price: 80, active: true }],
  } });
  const h = (await mount(createElement(M.SuperAdminCanteenLists, { canteenId: 'C1' }))).host;
  assert.equal(fakeDb.calls.length, 0, 'nothing loaded until clicked');
  await click(h.querySelector('[data-testid="sa-view-members"]'));
  const mt = h.querySelector('[data-testid="sa-members"]')?.textContent || '';
  assert.match(mt, /Owner A/); assert.match(mt, /owner@gmail\.com/); assert.match(mt, /Admin \(owner\)/);
  assert.match(mt, /Asha/); assert.match(mt, /9876543210/); assert.match(mt, /Member/);
  assert.doesNotMatch(mt, /Gone/); assert.match(mt, /Show deleted \(1\)/);
  await click(h.querySelector('[data-testid="sa-view-menu"]'));
  const menu = h.querySelector('[data-testid="sa-menu"]')?.textContent || '';
  assert.match(menu, /Chicken biryani/); assert.match(menu, /Lunch/); assert.match(menu, /200/); assert.match(menu, /Available/);
  assert.match(menu, /Monday/); assert.match(menu, /Rice with fish/);
  await click(h.querySelector('[data-testid="sa-view-members"]'));
  assert.deepEqual(fakeDb.calls.map((c: any) => c.rpc), ['super_admin_canteen_members', 'super_admin_canteen_menu'], 'cached after first load; only read RPCs');
  fakeDb.rpcHandlers.super_admin_canteen_members = () => ({ error: { message: 'Super Admin authorization required' } });
  const h2 = (await mount(createElement(M.SuperAdminCanteenLists, { canteenId: 'C2' }))).host;
  await click(h2.querySelector('[data-testid="sa-view-members"]'));
  assert.match(h2.textContent, /Super Admin authorization required/);
  const fs = await import('node:fs');
  const sql = fs.readFileSync(path.join(path.resolve(here, '..'), 'supabase/migrations/20261111170100_super_admin_canteen_members_menu.sql'), 'utf8');
  assert.equal((sql.match(/if not public\.is_super_admin\(\) then raise exception 'Super Admin authorization required'/g) || []).length, 2);
  assert.doesNotMatch(sql.replace(/--.*$/gm, ''), /\b(insert into|update public\.|delete from)\b/i);
  const snap = fs.readFileSync(path.join(path.resolve(here, '..'), 'supabase/migrations/20261111170000_poll_result_snapshots.sql'), 'utf8');
  assert.match(snap, /on conflict \(poll_id\) do nothing/);
  assert.match(snap, /references public\.polls\(id\) on delete cascade/);
  assert.doesNotMatch(snap.replace(/--.*$/gm, ''), /update public\.poll|delete from public\.poll/i);
});


test('member Bills: optional UPI reference before I Have Paid; sent only when filled; admin sees it with Copy', async () => {
  const setup = async () => {
    fakeDb.reset();
    fakeDb.setAuthUid('mid-1');
    auth.user = { id: 'M001', identityId: 'mid-1', name: 'Anu', role: 'employee', canteenName: 'Test Canteen' };
    data.orders = [];
    fakeDb.db.profiles = [{ id: 'mid-1', employee_code: 'M001' }];
    fakeDb.db.monthly_bills = [{ id: 'b1', employee_id: 'mid-1', bill_year: 2026, bill_month: 11, published: true, food_total: 100, guest_food_total: 0, admin_added_total: 0, total: 100, upi_id: 'canteen@upi', upi_name: 'Canteen' }];
    fakeDb.db.bill_payments = [{ id: 'p1', bill_id: 'b1', employee_id: 'mid-1', amount: 100, status: 'unpaid', created_at: '2026-11-11T10:00:00Z', payment_reference: 'GoCanteen-2026-11-x-B1', request_sequence: 1 }];
    fakeDb.rpcHandlers.confirm_bill_payment = (args: any) => ({ data: { ...fakeDb.db.bill_payments[0], status: 'pending_verification', member_upi_reference: args.p_member_upi_reference ?? null } });
    standard();
    return (await mount(createElement(M.Bills, { openBillId: 'b1' }))).host;
  };
  let h = await setup();
  const input = h.querySelector('#upi-ref-p1') as any;
  assert.ok(input, 'optional UPI reference field is shown');
  assert.equal(input.value, '', 'blank by default');
  assert.match(h.textContent || '', /UPI Reference Number \(optional\)/);
  const btns = [...h.querySelectorAll('button')] as any[];
  const paid = btns.find(b => /I Have Paid/.test(b.textContent || ''));
  assert.ok(input.compareDocumentPosition(paid) & 4, 'field comes before I Have Paid');
  // invalid when filled -> blocked, no RPC
  await type(input, 'ab#');
  await click(paid);
  assert.equal(rpcs('confirm_bill_payment').length, 0, 'invalid reference blocks submit');
  // valid with spaces (paste-friendly) -> normalized and sent
  await type(input, ' 4123 5678 9012 ');
  await click([...h.querySelectorAll('button')].find((b: any) => /I Have Paid/.test(b.textContent || '')));
  assert.deepEqual(rpcs('confirm_bill_payment'), [{ p_payment_id: 'p1', p_member_upi_reference: '412356789012' }]);
  // blank -> old call shape (backward compatible)
  h = await setup();
  await click([...h.querySelectorAll('button')].find((b: any) => /I Have Paid/.test(b.textContent || '')));
  assert.deepEqual(rpcs('confirm_bill_payment'), [{ p_payment_id: 'p1' }]);
  const fs = await import('node:fs');
  const sql = fs.readFileSync(path.join(path.resolve(here, '..'), 'supabase/migrations/20261111210000_member_upi_reference.sql'), 'utf8');
  assert.match(sql, /p_member_upi_reference text default null/);
  assert.match(sql, /p\.employee_id=auth\.uid\(\) and b\.employee_id=auth\.uid\(\)/);
  const pv = fs.readFileSync(path.join(path.resolve(here, '..'), 'components/admin/PaymentVerification.tsx'), 'utf8');
  assert.match(pv, /Member UPI ref:/); assert.match(pv, /clipboard\.writeText\(p\.member_upi_reference\)/);
});

test('website offers the Android APK download (Play Store listing kept for a later switch)', async () => {
  fakeDb.reset();
  try { localStorage.removeItem('gocanteen-apk-downloaded'); localStorage.removeItem('gocanteen-install-dismissed-until'); } catch {}
  const login = (await mount(createElement(M.Login))).host;
  await tick(5);
  const a = login.querySelector('[data-testid="login-apk-download"]') as any;
  assert.ok(a, 'login shows APK download');
  assert.equal(a.getAttribute('href'), '/GoCanteen.apk');
  assert.equal(a.getAttribute('download'), 'GoCanteen.apk');
  assert.match(a.textContent || '', /Download Android app/);
  assert.equal(login.querySelector('[data-testid="login-play-store"], a[href*="play.google.com"]'), null, 'no Play Store button on login');
  const ip = (await mount(createElement(M.InstallPrompt))).host;
  await tick(5);
  const b = ip.querySelector('[data-testid="install-prompt-apk"]') as any;
  assert.ok(b, 'install prompt shows APK download');
  assert.equal(b.getAttribute('href'), '/GoCanteen.apk');
  assert.equal(b.getAttribute('download'), 'GoCanteen.apk');
  assert.match(b.textContent || '', /Download Android app/);
  assert.equal(ip.querySelector('[data-testid="install-prompt-play-store"], a[href*="play.google.com"]'), null, 'no Play Store button in install prompt');
  (win as any).Capacitor = { isNativePlatform: () => true };
  try {
    const nl = (await mount(createElement(M.Login))).host; await tick(5);
    assert.equal(nl.querySelector('[data-testid="login-apk-download"], [data-testid="login-play-store"]'), null, 'hidden inside the native app');
    const np = (await mount(createElement(M.InstallPrompt))).host; await tick(5);
    assert.equal(np.querySelector('[data-testid="install-prompt-apk"], [data-testid="install-prompt-play-store"]'), null, 'install prompt hidden inside the native app');
  } finally { delete (win as any).Capacitor; }
});

test('menu ADD flow (Pooling): Shared cost needs no price and stores pricing_mode shared', async () => {
  fakeDb.reset(); auth.perms = ['payments']; pooling();
  const h = await openMenu(1);
  await type(nameInput(h), 'Biryani');
  await click(addPriceBox(h));
  assert.ok(byText(h, 'button', /^Shared cost$/));
  await click(byText(h, 'button', /^Shared cost$/));
  assert.equal(h.querySelector('input[aria-label="Item price"]'), null);
  await click(addBtn(h));
  assert.match(h.textContent, /Shared cost \(unsaved\)/);
  await click(saveBtn(h));
  assert.deepEqual(rpcs('set_pooling_special_item'), [{ p_weekday: 1, p_item_code: 'biryani', p_price_paise: null, p_pricing_mode: 'shared' }]);
});

test('Pooling current month: pending shared cost shows amount pending; saving the total calls the RPC', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { asOf, cd } = seedCurrentMonth(); asAdmin(); pooling();
  fakeDb.db.orders.push({
    id: 'shared1', employee_id: 'mA', ordered_for: cd(1), status: 'active',
    order_items: [{ item_source: 'employee', item_code: 'biryani', item_name: 'Biryani', quantity: 2, pooling_special: true, pooling_special_unit_paise: null, pooling_special_pricing_mode: 'shared' }],
  });
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  const s = draftSection(host);
  assert.match(s.textContent, /amount pending/);
  assert.match(s.textContent, /Shared cost specials/);
  const input = host.querySelector('input[aria-label="Total for Biryani on ' + cd(1) + '"]');
  assert.ok(input);
  await type(input, '10');
  await click(byText(s, 'button', /^Save total$/)); await tick();
  assert.deepEqual(rpcs('set_pooling_special_shared_cost'), [{ p_date: cd(1), p_item_code: 'biryani', p_total_paise: 1000 }]);
});

function persistSharedCosts() {
  fakeDb.rpcHandlers.set_pooling_special_shared_cost = (args: any) => {
    const rows = (fakeDb.db.pooling_special_shared_costs ||= []);
    const i = rows.findIndex((r: any) => r.special_date === args.p_date && r.item_code === args.p_item_code);
    if (args.p_total_paise == null) { if (i >= 0) rows.splice(i, 1); }
    else {
      const row = { canteen_id: 'c1', special_date: args.p_date, item_code: args.p_item_code, total_paise: args.p_total_paise };
      if (i >= 0) rows[i] = row; else rows.push(row);
    }
    return { data: null, error: null };
  };
}
function sharedSection(host: any) { return host.querySelector('section[aria-label="Shared cost specials"]'); }

test('Shared cost specials lists newest date first, total above each member share', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { cd } = seedCurrentMonth(); asAdmin(); pooling(); persistSharedCosts();
  // second date in the current month (after day 1)
  const asOf = M.istBusinessDate(new Date()); const day = Number(asOf.slice(-2));
  const dOld = cd(1); const dNew = cd(day);
  fakeDb.db.orders.push(
    { id: 'sh-old', employee_id: 'mA', ordered_for: dOld, status: 'active', order_items: [{ item_source: 'employee', item_code: 'fish', item_name: 'Fish', quantity: 1, pooling_special: true, pooling_special_pricing_mode: 'shared' }] },
    { id: 'sh-old-b', employee_id: 'mB', ordered_for: dOld, status: 'active', order_items: [{ item_source: 'employee', item_code: 'fish', item_name: 'Fish', quantity: 1, pooling_special: true, pooling_special_pricing_mode: 'shared' }] },
    { id: 'sh-new', employee_id: 'mA', ordered_for: dNew, status: 'active', order_items: [{ item_source: 'employee', item_code: 'biryani', item_name: 'Biryani', quantity: 1, pooling_special: true, pooling_special_pricing_mode: 'shared' }] },
  );
  fakeDb.db.pooling_special_shared_costs = [
    { canteen_id: 'c1', special_date: dOld, item_code: 'fish', total_paise: 1000 },
    { canteen_id: 'c1', special_date: dNew, item_code: 'biryani', total_paise: 2000 },
  ];
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  const s = sharedSection(host)!; assert.ok(s);
  const text = s.textContent || '';
  assert.match(text, /Shared cost specials/);
  const biryaniAt = text.indexOf('Biryani'); const fishAt = text.indexOf('Fish');
  assert.ok(biryaniAt >= 0 && fishAt >= 0 && biryaniAt < fishAt, 'newest (today\'s Biryani) is listed above the earlier Fish');
  const card = [...s.querySelectorAll('.rounded-xl.border')].find((el: any) => /Fish/.test(el.textContent || ''));
  assert.ok(card);
  const ct = card!.textContent || '';
  assert.match(ct, /₹10\.00/);
  assert.match(ct, /Anu₹5\.00/);
  assert.match(ct, /Biju₹5\.00/);
  assert.ok(ct.indexOf('₹10.00') < ct.indexOf('Anu'), 'total is shown before the member breakdown');
  assert.equal(card!.querySelector('input'), null, 'saved total is not an always-editable field');
  assert.ok(byText(card, 'button', /^Edit$/));
  assert.ok(byText(card, 'button', /^Delete$/));
});

test('after saving a Shared cost total, Edit then Save/Cancel; Delete returns to amount pending', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { cd } = seedCurrentMonth(); asAdmin(); pooling(); persistSharedCosts();
  fakeDb.db.orders.push({
    id: 'shared1', employee_id: 'mA', ordered_for: cd(1), status: 'active',
    order_items: [{ item_source: 'employee', item_code: 'biryani', item_name: 'Biryani', quantity: 2, pooling_special: true, pooling_special_unit_paise: null, pooling_special_pricing_mode: 'shared' }],
  });
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  let s = sharedSection(host)!;
  assert.match(s.textContent, /amount pending/);
  assert.match(s.textContent, /Anu—/);
  const input = host.querySelector('input[aria-label="Total for Biryani on ' + cd(1) + '"]');
  await type(input, '10');
  await click(byText(s, 'button', /^Save total$/)); await wait(400); await tick(10);
  s = sharedSection(host)!;
  assert.match(s.textContent, /₹10\.00/);
  assert.match(s.textContent, /Anu₹10\.00/);
  assert.equal(s.querySelector('input'), null);
  assert.deepEqual(rpcs('set_pooling_special_shared_cost'), [{ p_date: cd(1), p_item_code: 'biryani', p_total_paise: 1000 }]);
  // Cancel leaves the saved total in place
  await click(byText(s, 'button', /^Edit$/));
  assert.ok(host.querySelector('input[aria-label="Total for Biryani on ' + cd(1) + '"]'));
  await click(byText(s, 'button', /^Cancel$/)); await tick();
  s = sharedSection(host)!;
  assert.equal(s.querySelector('input'), null);
  assert.match(s.textContent, /₹10\.00/);
  // Edit and save a new total
  await click(byText(s, 'button', /^Edit$/));
  await type(host.querySelector('input[aria-label="Total for Biryani on ' + cd(1) + '"]'), '20');
  await click(byText(s, 'button', /^Save$/)); await wait(400); await tick(10);
  s = sharedSection(host)!;
  assert.match(s.textContent, /₹20\.00/);
  assert.deepEqual(rpcs('set_pooling_special_shared_cost').at(-1), { p_date: cd(1), p_item_code: 'biryani', p_total_paise: 2000 });
  // Delete (confirm is stubbed true)
  await click(byText(s, 'button', /^Delete$/)); await wait(400); await tick(10);
  s = sharedSection(host)!;
  assert.match(s.textContent, /amount pending/);
  assert.deepEqual(rpcs('set_pooling_special_shared_cost').at(-1), { p_date: cd(1), p_item_code: 'biryani', p_total_paise: null });
  assert.ok(s.querySelector('input[aria-label="Total for Biryani on ' + cd(1) + '"]'));
  assert.equal(byText(s, 'button', /^Edit$/), undefined);
});

test('published previous month locks Shared cost totals: no Edit, Delete, or input', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); asAdmin(); pooling();
  const { year, month } = (() => { const d = new Date(); const m = d.getMonth(); return m === 0 ? { year: d.getFullYear() - 1, month: 12 } : { year: d.getFullYear(), month: m }; })();
  const day = (n: number) => `${year}-${String(month).padStart(2, '0')}-${String(n).padStart(2, '0')}`;
  fakeDb.db.orders.push({
    id: 'prev-sh', employee_id: 'mA', ordered_for: day(10), status: 'active',
    order_items: [{ item_source: 'employee', item_code: 'biryani', item_name: 'Biryani', quantity: 1, pooling_special: true, pooling_special_pricing_mode: 'shared' }],
  });
  fakeDb.db.pooling_special_shared_costs = [{ canteen_id: 'c1', special_date: day(10), item_code: 'biryani', total_paise: 1500 }];
  fakeDb.db.pooling_bill_runs = [{ id: 'run1', status: 'published', bill_year: year, bill_month: month, pooling_bill_lines: [] }];
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  await click(byText(host, 'button', /^Previous Month$/)); await tick(10);
  const s = sharedSection(host)!; assert.ok(s);
  assert.match(s.textContent, /₹15\.00/);
  assert.equal(s.querySelector('input'), null);
  assert.equal(byText(s, 'button', /^Edit$/), undefined);
  assert.equal(byText(s, 'button', /^Delete$/), undefined);
  assert.equal(byText(s, 'button', /^Save total$/), undefined);
});

test('Bills screen lists a named Shared cost special line separate from Special items', async () => {
  fakeDb.reset();
  auth.user = { id: 'mid-1', name: 'Anu', role: 'employee' };
  fakeDb.setAuthUid('mid-1');
  fakeDb.db.monthly_bills = [{
    id: 'b1', employee_id: 'mid-1', bill_year: 2026, bill_month: 10, published: true,
    food_total: 80, guest_food_total: 0, admin_added_total: 0, special_items_total: 25, common_bill_total: 0,
    special_lines: [{ label: 'Biryani · 10 Nov', paise: 500 }],
    total: 110,
  }];
  fakeDb.db.bill_payments = [];
  const { host } = await mount(createElement(M.Bills)); await tick(10);
  assert.match(host.textContent, /Special items ₹25\.00/);
  assert.match(host.textContent, /Biryani · 10 Nov ₹5\.00/);
  await click(byText(host, 'button', /October 2026/));
  assert.match(host.textContent, /Special items \(incl\. your guests\)/);
  assert.match(host.textContent, /Biryani · 10 Nov/);
  assert.match(host.textContent, /₹5\.00/);
});


test('Pooling Billing Mode keeps Guest orders; Standard Billing Mode does not show that toggle', async () => {
  fakeDb.reset(); auth.perms = ['payments']; pooling();
  const p = await mount(createElement(M.BillingModeSettings)); await tick();
  assert.match(p.host.textContent, /Guest orders/);
  fakeDb.reset(); auth.perms = ['payments']; standard();
  const s = await mount(createElement(M.BillingModeSettings)); await tick();
  assert.doesNotMatch(s.host.textContent, /Guest orders/);
  assert.match(s.host.textContent, /Billing Model/);
});


test('Mess cut PDF label is short and no longer uses "Yes (N consecutive)"', () => {
  assert.equal(M.messCutPdfLabel(false, 7, 'consecutive'), 'No');
  assert.equal(M.messCutPdfLabel(true, 7, 'consecutive'), 'Yes · 7 consec.');
  assert.equal(M.messCutPdfLabel(true, 7, 'any'), 'Yes · 7 days');
  assert.equal(M.messCutPdfLabel(true, 31, 'consecutive'), 'Yes · 31 consec.');
});

test('Pooling draft PDF: Mess cut and money columns never overlap, including long names, 31-day cut, large amounts, and Common bill', () => {
  const row = (over: any = {}) => ({
    name: 'Anu', days: '14/21', messCut: M.messCutPdfLabel(true, 7, 'consecutive'),
    share: 123400, commonBill: 0, special: 2500, adminAdded: 5000, total: 130900, ...over,
  });
  const baseRows = [
    row({ name: 'ANANDHU KRISHNA', share: 185000, total: 192500 }),
    row({ name: 'Biju', messCut: M.messCutPdfLabel(false, 0, 'consecutive'), share: 210050, special: 0, adminAdded: 0, total: 210050 }),
    row({ name: 'Member with a remarkably long display name that must wrap inside the Member column', messCut: M.messCutPdfLabel(true, 31, 'consecutive'), share: 999999, special: 0, adminAdded: 123456, total: 1123455, specialPending: true }),
  ];
  const record = (doc: any) => {
    const placed: { t: string; x: number; y: number; w: number; align?: string }[] = [];
    const orig = doc.text.bind(doc);
    doc.text = (t: any, x: number, y: number, opts?: any) => {
      const lines = Array.isArray(t) ? t : [String(t)];
      lines.forEach((line: string, i: number) => {
        const w = doc.getTextWidth(line);
        let left = x;
        if (opts?.align === 'center') left = x - w / 2;
        if (opts?.align === 'right') left = x - w;
        placed.push({ t: line, x: left, y: y + i * 4.6, w, align: opts?.align });
      });
      return orig(t, x, y, opts);
    };
    return placed;
  };
  const assertNoOverlap = (placed: any[], label: string) => {
    const table = placed.filter((p: any) => p.y >= 44 && p.y < 275);
    for (let i = 0; i < table.length; i++) for (let j = i + 1; j < table.length; j++) {
      const a = table[i], b = table[j];
      if (Math.abs(a.y - b.y) > 1.2) continue;
      const gap = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
      assert.ok(gap >= -0.15, `${label}: "${a.t}" overlaps "${b.t}" by ${(-gap).toFixed(2)}mm at y=${a.y.toFixed(1)}`);
    }
    for (const p of table) {
      assert.ok(p.x + p.w <= 12 + 186 + 0.2, `${label}: "${p.t}" overflows the right margin (ends at ${(p.x + p.w).toFixed(2)})`);
      assert.ok(p.x >= 11.5, `${label}: "${p.t}" overflows the left margin`);
    }
  };
  for (const showCommon of [false, true]) {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const placed = record(doc);
    const rows = baseRows.map(r => ({ ...r, commonBill: showCommon ? 4500 : 0 }));
    const m = {
      canteenName: 'Kochi Canteen', month: 'November 2026', asOf: '2026-11-21',
      title: 'POOLING BILL — DRAFT (NOT PUBLISHED)', subtitle: 'November 2026 · Draft as of 21 Nov 2026',
      rows, expenseTotal: 300000, billTotal: 535005, unallocated: 0, pendingNotes: [], filename: 'draft.pdf',
    };
    M.renderPoolingDraftPdf(doc, m, '21 Nov 2026, 8:00 pm');
    assert.ok(placed.some((p: any) => p.t === 'Yes · 7 consec.' || p.t === 'Yes · 31 consec.' || String(p.t).startsWith('Yes · ')));
    assert.ok(!placed.some((p: any) => /\(\d+ consecutive\)/.test(p.t)));
    assertNoOverlap(placed, showCommon ? 'common' : 'base');
    const { cols, xs } = M.poolingDraftPdfLayout(showCommon);
    assert.equal(cols.reduce((s: number, w: number) => s + w, 0), 186);
    const skip = /^(Expenses:|Common bill:|Special expenses:|Total expenses|Bill total|Unallocated|Draft —|amount pending:|Generated)/;
    const body = placed.filter((p: any) => p.y >= 52 && p.y < 270 && p.align == null && !skip.test(p.t));
    for (const p of body) {
      const col = xs.findIndex((x: number, i: number) => p.x + 0.05 >= x && p.x < x + cols[i]);
      if (col < 0) continue;
      const right = xs[col] + cols[col];
      assert.ok(p.x + p.w <= right + 0.2, `${showCommon ? 'common' : 'base'} "${p.t}" (${(p.x + p.w).toFixed(2)}) overflows column ${col} (right ${right})`);
    }
  }
});

test('buildPoolingDraftPdfModel: draft stays unchanged without the flag; published flag sets title, subtitle, footer, filename, and row totals', () => {
  const line = (id: string, total: number) => ({
    memberId: id, windowDays: 30, attendedDays: 20, absentDays: 10, messCutApplied: false, excludedDays: 0,
    chargeableDays: 20, dailySharePaise: 0, overheadSharePaise: 0, sharePaise: 10000, adminAddedPaise: 0,
    allMembersSharePaise: 0, totalPaise: total,
  });
  const result: any = {
    year: 2026, month: 11, periodStart: '2026-11-01', periodEnd: '2026-11-30',
    messCutMinDays: 6, messCutMode: 'any', operatingDays: [], expenseTotalPaise: 20000,
    allMembersExpensePaise: 0, allMembersUnallocatedPaise: 0, dailyExpensePaise: 0, overheadExpensePaise: 0,
    allocatedPaise: 20000, unallocatedPaise: 0, lines: [line('mA', 10000), line('mB', 10000)],
    warnings: [], issues: [], pendingSharedSpecials: [], sharedSpecialSummaries: [],
  };
  const names = { mA: 'Anu', mB: 'Biju' };
  const draft = M.buildPoolingDraftPdfModel(result, names, 'Kochi', '2026-11-30');
  assert.equal(draft.title, 'POOLING BILL — DRAFT (NOT PUBLISHED)');
  assert.equal(draft.subtitle, `November 2026 · Draft as of ${M.displayBusinessDate('2026-11-30')}`);
  assert.equal(draft.footer, 'Draft — not published.');
  assert.equal(draft.filename, 'GoCanteen-Pooling-Draft-2026-11-asof-2026-11-30.pdf');
  assert.deepEqual(draft.rows.map((r: any) => [r.name, r.total]), [['Anu', 10000], ['Biju', 10000]]);
  assert.equal(draft.billTotal, 20000);

  const published = M.buildPoolingDraftPdfModel(result, names, 'Kochi', '2026-11-30', {
    published: true, rowTotals: { mA: 123456, mB: 80000 },
  });
  assert.equal(published.title, 'POOLING BILL — PUBLISHED');
  assert.equal(published.subtitle, 'November 2026 · Published');
  assert.equal(published.footer, 'Published.');
  assert.equal(published.filename, 'GoCanteen-Pooling-Published-2026-11.pdf');
  assert.doesNotMatch(published.filename, /Draft/i);
  assert.doesNotMatch(published.subtitle, /Draft/i);
  assert.deepEqual(published.rows.map((r: any) => [r.name, r.total]), [['Anu', 123456], ['Biju', 80000]]);
  assert.equal(published.billTotal, 203456);

  const texts: string[] = [];
  const doc: any = { setTextColor() {}, setFont() {}, setFontSize() {}, setFillColor() {}, setDrawColor() {}, rect() {}, line() {}, addPage() {},
    splitTextToSize: (s: string) => [s], text: (t: any) => { texts.push(...(Array.isArray(t) ? t : [t])); } };
  M.renderPoolingDraftPdf(doc, published, 'now');
  for (const s of ['POOLING BILL — PUBLISHED', 'November 2026 · Published', 'Published.', 'Rs.1234.56', 'Rs.800.00']) {
    assert.ok(texts.includes(s), s);
  }
  assert.ok(!texts.includes('Draft — not published.'));
  assert.ok(!texts.some((t: string) => /DRAFT/.test(t)));
});

test('Previous Month: Publish eligible bills is shown only when a bill can actually be published', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); asAdmin(); pooling();
  const { year, month } = (() => { const d = new Date(); const m = d.getMonth(); return m === 0 ? { year: d.getFullYear() - 1, month: 12 } : { year: d.getFullYear(), month: m }; })();
  fakeDb.db.pooling_bill_runs = [{ id: 'run1', status: 'draft', bill_year: year, bill_month: month, pooling_bill_lines: [] }];
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  await click(byText(host, 'button', /^Previous Month$/)); await tick(10);
  const publish = byText(host, 'button', /^Publish eligible bills$/);
  assert.ok(publish, 'button shown when unpublished eligible bills exist');
  assert.equal(publish.disabled, false);
  assert.equal(byText(host, 'button', /^Publish Bills$/), undefined);
  assert.ok(byText(host, 'button', /^Save Calculation$/));
  await click(publish);
  assert.deepEqual(rpcs('publish_pooling_bill').map((a: any) => a.p_employee_id).sort(), ['mA', 'mB']);
});

test('Previous Month: when every eligible bill is published, hide the publish button and export a published PDF with on-screen totals', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); asAdmin(); pooling();
  const { year, month } = (() => { const d = new Date(); const m = d.getMonth(); return m === 0 ? { year: d.getFullYear() - 1, month: 12 } : { year: d.getFullYear(), month: m }; })();
  fakeDb.db.pooling_bill_runs = [{
    id: 'run1', status: 'published', bill_year: year, bill_month: month,
    pooling_bill_lines: [
      { employee_id: 'mA', total_paise: 123456, monthly_bill_id: 'b1' },
      { employee_id: 'mB', total_paise: 80000, monthly_bill_id: 'b2' },
    ],
  }];
  const got: any[] = []; const real = M.poolingDraftPdfAdapter.download; M.poolingDraftPdfAdapter.download = async (m: any) => { got.push(m); };
  try {
    const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
    await click(byText(host, 'button', /^Previous Month$/)); await tick(10);
    assert.match(host.textContent, /₹1234\.56Published/);
    assert.match(host.textContent, /₹800\.00Published/);
    assert.equal(byText(host, 'button', /^Publish eligible bills$/), undefined);
    assert.equal(byText(host, 'button', /^Publish Bills$/), undefined);
    assert.equal(byText(host, 'button', /^Save Calculation$/), undefined);
    assert.ok(byText(host, 'button', /^Recalculate$/));
    await click(byText(host, 'button', /^Download PDF$/));
    assert.equal(got.length, 1);
    const m = got[0];
    assert.equal(m.title, 'POOLING BILL — PUBLISHED');
    assert.equal(m.subtitle, `${m.month} · Published`);
    assert.equal(m.footer, 'Published.');
    assert.equal(m.filename, `GoCanteen-Pooling-Published-${year}-${String(month).padStart(2, '0')}.pdf`);
    assert.doesNotMatch(m.filename, /Draft/i);
    const byName = Object.fromEntries(m.rows.map((r: any) => [r.name, r.total]));
    assert.equal(byName.Anu, 123456);
    assert.equal(byName.Biju, 80000);
    assert.equal(m.billTotal, 203456);
    const texts: string[] = [];
    const doc: any = { setTextColor() {}, setFont() {}, setFontSize() {}, setFillColor() {}, setDrawColor() {}, rect() {}, line() {}, addPage() {},
      splitTextToSize: (s: string) => [s], text: (t: any) => { texts.push(...(Array.isArray(t) ? t : [t])); } };
    M.renderPoolingDraftPdf(doc, m, 'now');
    assert.ok(texts.includes('Published.'));
    assert.ok(!texts.includes('Draft — not published.'));
  } finally { M.poolingDraftPdfAdapter.download = real; }
});

test('Previous Month PDF stays a draft while any eligible bill is still unpublished', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); asAdmin(); pooling();
  const { year, month } = (() => { const d = new Date(); const m = d.getMonth(); return m === 0 ? { year: d.getFullYear() - 1, month: 12 } : { year: d.getFullYear(), month: m }; })();
  fakeDb.db.pooling_bill_runs = [{
    id: 'run1', status: 'draft', bill_year: year, bill_month: month,
    pooling_bill_lines: [{ employee_id: 'mA', total_paise: 123456, monthly_bill_id: 'b1' }],
  }];
  const got: any[] = []; const real = M.poolingDraftPdfAdapter.download; M.poolingDraftPdfAdapter.download = async (m: any) => { got.push(m); };
  try {
    const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
    await click(byText(host, 'button', /^Previous Month$/)); await tick(10);
    assert.ok(byText(host, 'button', /^Publish eligible bills$/));
    await click(byText(host, 'button', /^Download PDF$/));
    assert.equal(got.length, 1);
    const m = got[0];
    assert.equal(m.title, 'POOLING BILL — DRAFT (NOT PUBLISHED)');
    assert.match(m.subtitle, /Draft as of/);
    assert.equal(m.footer, 'Draft — not published.');
    assert.match(m.filename, /^GoCanteen-Pooling-Draft-/);
    const biju = m.rows.find((r: any) => r.name === 'Biju');
    assert.ok(biju && biju.total > 0, 'unpublished eligible member keeps the live draft total');
    const anu = m.rows.find((r: any) => r.name === 'Anu');
    assert.ok(anu);
    assert.notEqual(anu.total, 123456, 'draft PDF is unchanged and does not swap in published totals');
  } finally { M.poolingDraftPdfAdapter.download = real; }
});

test('Previous Month PDF stays a draft when the only unpublished bills have a pending shared special', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); asAdmin(); pooling();
  const { year, month } = (() => { const d = new Date(); const m = d.getMonth(); return m === 0 ? { year: d.getFullYear() - 1, month: 12 } : { year: d.getFullYear(), month: m }; })();
  const day = (n: number) => `${year}-${String(month).padStart(2, '0')}-${String(n).padStart(2, '0')}`;
  fakeDb.db.orders.push({
    id: 'prev-pending', employee_id: 'mA', ordered_for: day(10), status: 'active',
    order_items: [{ item_source: 'employee', item_code: 'biryani', item_name: 'Biryani', quantity: 1, pooling_special: true, pooling_special_unit_paise: null, pooling_special_pricing_mode: 'shared' }],
  });
  fakeDb.db.pooling_bill_runs = [{
    id: 'run1', status: 'draft', bill_year: year, bill_month: month,
    pooling_bill_lines: [{ employee_id: 'mB', total_paise: 80000, monthly_bill_id: 'b2' }],
  }];
  const got: any[] = []; const real = M.poolingDraftPdfAdapter.download; M.poolingDraftPdfAdapter.download = async (m: any) => { got.push(m); };
  try {
    const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
    await click(byText(host, 'button', /^Previous Month$/)); await tick(10);
    assert.match(host.textContent, /amount pending/);
    assert.equal(byText(host, 'button', /^Publish eligible bills$/), undefined, 'pending special is not eligible, so the button stays hidden');
    assert.equal(byText(host, 'button', /^Publish Bills$/), undefined);
    await click(byText(host, 'button', /^Download PDF$/));
    assert.equal(got.length, 1);
    const m = got[0];
    assert.equal(m.title, 'POOLING BILL — DRAFT (NOT PUBLISHED)');
    assert.match(m.subtitle, /Draft as of/);
    assert.equal(m.footer, 'Draft — not published.');
    assert.match(m.filename, /^GoCanteen-Pooling-Draft-/);
    assert.doesNotMatch(m.title, /PUBLISHED$/);
  } finally { M.poolingDraftPdfAdapter.download = real; }
});

test('member bill PDF is a stacked breakdown, not a Mess cut / Pool share table', () => {
  const src = readFileSync(new URL('../utils/memberBillPdf.ts', import.meta.url), 'utf8');
  assert.match(src, /Pool share:/);
  assert.doesNotMatch(src, /'Mess cut'/);
  assert.doesNotMatch(src, /Yes \(\d+ consecutive\)/);
});


test('Expense summary lists food-pool, Common bill and specials, then Total expenses', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { cd } = seedCurrentMonth(); asAdmin(); pooling();
  fakeDb.db.orders.push({
    id: 'sum-sh', employee_id: 'mA', ordered_for: cd(1), status: 'active',
    order_items: [{ item_source: 'employee', item_code: 'biryani', item_name: 'Biryani', quantity: 1, pooling_special: true, pooling_special_pricing_mode: 'shared' }],
  });
  fakeDb.db.pooling_special_shared_costs = [{ canteen_id: 'c1', special_date: cd(1), item_code: 'biryani', total_paise: 30000 }];
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  const box = draftSection(host).querySelector('[aria-label="Expense summary"]');
  assert.ok(box);
  const text = box.textContent || '';
  assert.match(text, /Expenses₹1000\.00/);
  assert.match(text, /Special expenses₹325\.00/);
  assert.match(text, /Total expenses₹1325\.00/);
  assert.ok(text.indexOf('Expenses') < text.indexOf('Special expenses'));
  assert.ok(text.indexOf('Special expenses') < text.indexOf('Total expenses'));
});

test('SuperAdmin can create a PER_MEMBER plan, assign to canteen with 100 active members -> Rs 2,000, live updates when member count changes, and Canteen Admin ContactUs shows it', async () => {
  fakeDb.reset();
  auth.user = { id: 'SA1', name: 'Super Admin', role: 'admin', adminRole: 'super_admin' };
  const active100 = Array.from({ length: 100 }, (_, i) => ({
    id: `E${i}`, employee_code: `E${i}`, sr_number: null, full_name: `Member ${i}`,
    role: 'employee', admin_role: null, status: 'active', canteen_id: 'can1',
  }));
  // Inactive employees and canteen admins must NOT count as active members
  const ignored = [
    { id: 'EX1', employee_code: 'EX1', sr_number: null, full_name: 'Inactive Emp', role: 'employee', admin_role: null, status: 'inactive', canteen_id: 'can1' },
    { id: 'ADM1', employee_code: 'ADM1', sr_number: null, full_name: 'Canteen Admin', role: 'admin', admin_role: 'owner', status: 'active', canteen_id: 'can1' },
  ];
  fakeDb.db.canteens = [{ id: 'can1', name: 'Kochi Canteen', owner_id: 'ADM1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', archived: false }];
  fakeDb.db.profiles = [...active100, ...ignored];
  fakeDb.db.subscription_plans = [
    { id: 'plan-fixed', name: 'Standard', description: 'Fixed plan', pricing_model: 'FIXED_AMOUNT', monthly_price: 1999, annual_price: 19990, price: 1999, per_member_price: null, billing_period: 'monthly', billing_cycle: 'monthly', billing_availability: 'monthly_annual', currency: 'INR', trial_days: 14, active: true, is_default: true, min_members: null, max_members: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ];
  fakeDb.db.subscription_plan_ranges = [];
  fakeDb.db.canteen_subscriptions = [];
  fakeDb.db.subscription_payments = [];
  fakeDb.db.subscription_payment_settings = [{ id: true, payment_provider: 'manual', manual_payment_enabled: true, razorpay_enabled: false, upi_id: 'gocanteen@upi', payment_display_name: 'GoCanteen', payment_instructions: null, bank_payment_details: null, vendor_contact_email: 'support@gocanteen.online', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }];
  fakeDb.db.subscription_payment_methods = [];

  fakeDb.rpcHandlers.super_admin_platform_stats = () => ({ data: { total_canteens: 1, active_canteens: 1, trial_canteens: 0, suspended_canteens: 0, total_employees: 100 } });
  fakeDb.rpcHandlers.super_admin_upsert_subscription_plan = (args: any) => {
    const row = {
      id: args.p_plan_id || 'plan-pm',
      name: args.p_name,
      description: args.p_description,
      pricing_model: args.p_pricing_model,
      monthly_price: Number(args.p_monthly_price || 0),
      annual_price: Number(args.p_annual_price || 0),
      price: Number(args.p_monthly_price || args.p_annual_price || 0),
      per_member_price: args.p_pricing_model === 'PER_MEMBER' ? Number(args.p_monthly_price || args.p_annual_price || 0) : null,
      billing_period: 'monthly',
      billing_cycle: 'monthly',
      billing_availability: args.p_billing_availability,
      currency: args.p_currency,
      trial_days: 14,
      active: args.p_active,
      is_default: args.p_is_default,
      min_members: null,
      max_members: null,
      created_at: '2026-11-23T00:00:00Z',
      updated_at: '2026-11-23T00:00:00Z',
    };
    fakeDb.db.subscription_plans.unshift(row);
    return { data: row };
  };
  fakeDb.rpcHandlers.super_admin_set_subscription = (args: any) => {
    const plan = fakeDb.db.subscription_plans.find((x: any) => x.id === args.p_plan_id) || fakeDb.db.subscription_plans[0];
    const activeCount = fakeDb.db.profiles.filter((p: any) => p.canteen_id === args.p_canteen_id && p.role === 'employee' && p.status === 'active').length;
    const rate = args.p_billing_cycle === 'annual' ? plan.annual_price : plan.monthly_price;
    const amount = plan.pricing_model === 'PER_MEMBER' ? Math.round(rate * activeCount * 100) / 100 : rate;
    const sub = {
      id: 'sub-1', canteen_id: args.p_canteen_id, plan_id: plan.id,
      status: args.p_action === 'activate' ? 'active' : 'trial',
      trial_start: null, trial_end: null, subscription_start: '2026-11-23T00:00:00Z', subscription_end: '2026-12-23T00:00:00Z',
      amount, currency: plan.currency, payment_status: 'paid', billing_cycle: args.p_billing_cycle || 'monthly',
      plan_selection_mode: 'manual', created_at: '2026-11-23T00:00:00Z', updated_at: '2026-11-23T00:00:00Z',
    };
    fakeDb.db.canteen_subscriptions = [sub];
    return { data: sub };
  };

  const { host, root } = await mount(createElement(M.SuperAdminDashboard));
  await tick(10);

  // Open Plans tab and create PER_MEMBER plan at Rs 20 / member / month
  await click(byText(host, 'button', /^Plans$/));
  const nameIn = host.querySelector('input[placeholder="Plan Name"]');
  await type(nameIn, 'Per Member Standard');
  const sel = host.querySelector('[data-testid="plan-pricing-model"]') as any;
  assert.ok(sel);
  await act(async () => {
    sel.value = 'PER_MEMBER';
    sel.dispatchEvent(new (win as any).Event('change', { bubbles: true }));
  });
  await tick(2);
  const pmInput = host.querySelector('input[placeholder="Price per Member (Monthly)"]');
  assert.ok(pmInput, 'per-member price input visible');
  await type(pmInput, '20');
  assert.match(host.textContent || '', /100 members → ₹2,000\.00 \/ month/);
  await click(byText(host, 'button', /^Create Plan$/));
  await tick(8);

  const upsertCalls = rpcs('super_admin_upsert_subscription_plan');
  assert.equal(upsertCalls.length, 1);
  assert.equal(upsertCalls[0].p_pricing_model, 'PER_MEMBER');
  assert.equal(upsertCalls[0].p_monthly_price, 20);
  assert.match(host.textContent || '', /₹20\.00 \/ member \/ month/);
  // Existing fixed plan remains intact
  assert.match(host.textContent || '', /₹1,999\.00 \/ month/);

  // Open Subscriptions tab, select Per Member Standard for Kochi Canteen (100 active members)
  await click(byText(host, 'button', /^Subscriptions$/));
  await tick(4);
  const planSelect = [...host.querySelectorAll('select')].find((s: any) => [...s.options].some((o: any) => o.value === 'plan-pm')) as any;
  assert.ok(planSelect);
  await act(async () => {
    planSelect.value = 'plan-pm';
    planSelect.dispatchEvent(new (win as any).Event('change', { bubbles: true }));
  });
  await tick(2);
  const preview = host.querySelector('[data-testid="sub-computed-can1"]');
  assert.ok(preview);
  assert.match(preview.textContent || '', /₹2,000\.00 \/ month \(₹20\.00 × 100 active members\)/);

  // Disable trial and activate subscription
  const trialBox = byText(host, 'label', /Enable initial trial/)?.querySelector('input');
  if ((trialBox as any)?.checked) await click(trialBox);
  await click(byText(host, 'button', /^Activate Subscription$/));
  await tick(8);
  const setCalls = rpcs('super_admin_set_subscription');
  assert.equal(setCalls.length, 1);
  assert.equal(setCalls[0].p_plan_id, 'plan-pm');
  const curAmt = host.querySelector('[data-testid="sub-current-amount-can1"]');
  assert.ok(curAmt);
  assert.match(curAmt.textContent || '', /₹2,000\.00 \/ month/);

  // Add 25 more active employees -> live computed amount updates to Rs 2,500 without changing plan
  for (let i = 100; i < 125; i++) {
    fakeDb.db.profiles.push({
      id: `E${i}`, employee_code: `E${i}`, sr_number: null, full_name: `Member ${i}`,
      role: 'employee', admin_role: null, status: 'active', canteen_id: 'can1',
    });
  }
  await act(async () => root.unmount());
  const sa2 = await mount(createElement(M.SuperAdminDashboard));
  await tick(10);
  await click(byText(sa2.host, 'button', /^Subscriptions$/));
  await tick(6);
  assert.match(sa2.host.querySelector('[data-testid="sub-current-amount-can1"]')?.textContent || '', /₹2,500\.00 \/ month/);
  assert.match(sa2.host.textContent || '', /₹20\.00 × 125 active members/);
  await act(async () => sa2.root.unmount());

  // Now check Canteen Admin ContactUs ("Billing & Subscription") view for can1 (125 active members)
  auth.user = { id: 'ADM1', name: 'Canteen Admin', role: 'admin', canteenId: 'can1' };
  fakeDb.rpcHandlers.sync_subscription_statuses = () => ({ data: null });
  fakeDb.rpcHandlers.get_canteen_subscription_state = () => ({
    data: { allowed: true, status: 'active', subscription: fakeDb.db.canteen_subscriptions[0], payment_status: 'paid', reason: 'active' },
  });
  fakeDb.rpcHandlers.get_subscription_billing_quote = () => ({
    data: {
      required: true, plan_id: 'plan-pm', plan_name: 'Per Member Standard',
      pricing_model: 'PER_MEMBER', billing_cycle: 'monthly', per_member_price: 20,
      amount: 2500, currency: 'INR', member_count: 125, contact_email: 'support@gocanteen.online',
    },
  });
  const cu = await mount(createElement(M.ContactUs));
  await tick(10);
  const cuText = cu.host.textContent || '';
  assert.match(cuText, /Member plan/);
  assert.match(cuText, /₹2,500\.00 \/ month/);
  assert.doesNotMatch(cuText, /Per Member Standard \(Per Member\)/);
  assert.doesNotMatch(cuText, /Active Members/);
  assert.doesNotMatch(cuText, /₹20\.00 × 125 active members/);
  assert.doesNotMatch(cuText, /\/ member ×/);
});

test('Member Home redesign: calm header, cutoff countdown, order-for day only, View/Cancel, Bill Pay now, Menu/Specials, Notices, inline InstallPrompt, Profile Logout', async () => {
  fakeDb.reset();
  standard();
  auth.user = {
    id: 'M001',
    identityId: 'u-m1',
    name: 'Arjun Menon',
    mobile: '9876543210',
    role: 'employee',
    canteenId: 'can1',
    canteenName: 'TechPark Canteen',
    memberLoginMode: 'sr',
  };
  fakeDb.setAuthUid('u-m1');

  const now = new Date();
  const fmtIst = (d: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  const todayStr = fmtIst(now);
  const [yy, mm, dd] = todayStr.split('-').map(Number);
  const tmrDate = new Date(Date.UTC(yy, mm - 1, dd + 1, 12));
  const tmrStr = fmtIst(tmrDate);
  const weekday = (dStr: string) => {
    const [y, m, d] = dStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
  };

  fakeDb.db.order_window_settings = [
    { enabled: true, start_time: '06:00', end_time: '23:59', order_for: 'today' },
  ];
  fakeDb.rpcHandlers.employee_order_window_open = () => ({ data: true });
  fakeDb.rpcHandlers.is_holiday_for_date = ({ p_date }: any) => ({
    data: p_date === tmrStr,
  });
  fakeDb.db.holiday_dates = [{ holiday_date: tmrStr }];
  fakeDb.db.weekly_menu = [
    { weekday: weekday(todayStr), item_code: 'meals', item_name: 'Meals', unit_price: 60, active: true },
    { weekday: weekday(todayStr), item_code: 'fish', item_name: 'Fish Fry', unit_price: 45, active: true },
  ];
  fakeDb.db.monthly_bills = [
    {
      id: 'bill-nov',
      employee_id: 'u-m1',
      bill_month: 11,
      bill_year: 2026,
      days_ordered: 18,
      food_total: 1240,
      guest_food_total: 0,
      admin_added_total: 0,
      total: 1240,
      published: true,
      upi_name: 'TechPark Canteen',
      upi_id: 'canteen@upi',
    },
  ];
  fakeDb.db.bill_payments = [
    {
      id: 'pay-1',
      bill_id: 'bill-nov',
      employee_id: 'u-m1',
      amount: 1240,
      status: 'unpaid',
      created_at: '2026-11-20T10:00:00Z',
      updated_at: '2026-11-20T10:00:00Z',
    },
  ];
  fakeDb.db.polls = [
    {
      id: 'poll-1',
      title: 'Friday special preference?',
      enabled: true,
      starts_at: new Date(Date.now() - 3600_000).toISOString(),
      ends_at: new Date(Date.now() + 3600_000).toISOString(),
      questions: [{ id: 'q1', text: 'Pick one', allowMultiple: false, options: ['Biryani', 'Sadya'] }],
    },
  ];
  data.orders = [
    {
      id: 'ord-today',
      employeeId: 'M001',
      date: todayStr,
      items: { meals: true, fish: true },
      itemQuantities: { meals: 1, fish: 2 },
      itemNames: { meals: 'Meals', fish: 'Fish Fry' },
      status: 'active',
      orderSource: 'employee',
    },
  ];

  localStorage.removeItem('gocanteen-install-dismissed-until');
  localStorage.removeItem('gocanteen-apk-downloaded');
  Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 14)', configurable: true });
  (win as any).Capacitor = undefined;

  const { host, root } = await mount(createElement(M.EmployeeDashboard));
  await tick(10);

  // Calm header: canteen name + profile initial, NO Logout button in header
  const headerEl = host.querySelector('header');
  assert.ok(headerEl);
  assert.match(headerEl.textContent || '', /TechPark Canteen/);
  assert.equal(byText(headerEl, 'button', /Logout/), undefined);
  assert.ok(headerEl.querySelector('button[aria-label="Profile"]'));

  // Greeting, cutoff banner, ordered meal with View + Cancel — no Today/Tomorrow switch
  const txt = host.textContent || '';
  assert.match(txt, /Good (morning|afternoon|evening), Arjun Menon/);
  assert.match(host.querySelector('[data-testid="home-cutoff-banner"]')?.textContent || '', /Today’s orders close at 11:59 pm/);
  const mealCard = host.querySelector('[data-testid="home-meal-card"]');
  assert.ok(mealCard);
  assert.equal(mealCard.querySelector('[role="tablist"]'), null);
  assert.equal(byText(mealCard, 'button', /^Today$/), undefined);
  assert.equal(byText(mealCard, 'button', /^Tomorrow$/), undefined);
  assert.match(mealCard.textContent || '', /Today’s meal/);
  assert.match(mealCard.querySelector('[data-testid="home-meal-date"]')?.textContent || '', /\d/);
  assert.doesNotMatch(mealCard.textContent || '', /Tomorrow’s meal/);
  assert.match(mealCard.textContent || '', /Ordered/);
  assert.match(mealCard.textContent || '', /Meals · Fish Fry × 2/);
  assert.ok(byText(mealCard, 'button', /^View order$/));
  assert.ok(byText(mealCard, 'button', /^Cancel order$/));
  assert.ok(byText(mealCard, 'button', /\+ Order for guest/));

  // Bill summary card with Rs 1,240 + Pay now
  const billCard = host.querySelector('[data-testid="home-bill-card"]');
  assert.ok(billCard);
  assert.match(billCard.textContent || '', /November bill/);
  assert.match(billCard.textContent || '', /₹1,240/);
  assert.ok(byText(billCard, 'button', /^Pay now$/));

  // Today's menu with prices in standard mode (follows order-for day)
  const menuCard = host.querySelector('[data-testid="home-menu-card"]');
  assert.ok(menuCard);
  assert.match(menuCard.textContent || '', /Today’s menu/);
  assert.doesNotMatch(menuCard.textContent || '', /Tomorrow’s menu/);
  assert.match(menuCard.textContent || '', /Meals.*₹60/);

  // Notices follow the same order-for day: tomorrow being a holiday is NOT shown when ordering for today.
  // Open poll remains visible.
  assert.equal(host.querySelector('[data-testid="home-holiday-notice"]'), null);
  const pollNotice = host.querySelector('[data-testid="home-poll-notice"]');
  assert.ok(pollNotice);
  assert.match(pollNotice.textContent || '', /Friday special preference\?/);

  // Inline install prompt at bottom of Home (with APK offer, PREFER_PLAY_STORE stays false)
  assert.ok(host.querySelector('[data-testid="home-install-card"]'));
  assert.ok(host.querySelector('[data-testid="install-prompt-apk"]'));

  // 4-item bottom nav preserved
  const nav = host.querySelector('nav');
  assert.ok(nav);
  assert.equal(nav.querySelectorAll('button').length, 4);

  // Cancel the current order-for (today) order while the window is open
  fakeDb.rpcHandlers.cancel_order_source = () => ({ data: null });
  await click(byText(host.querySelector('[data-testid="home-meal-card"]'), 'button', /^Cancel order$/));
  await tick(6);
  assert.equal(rpcs('cancel_order_source').length, 1);

  // Click Pay now -> switches to Bills tab and opens existing Bill Details UPI modal
  await click(byText(host.querySelector('[data-testid="home-bill-card"]'), 'button', /^Pay now$/));
  await tick(8);
  assert.match(host.textContent || '', /Bill Details/);
  assert.match(host.textContent || '', /Pay ₹1240\.00/);

  // Click Profile in bottom nav -> Logout & Change Password live in Profile
  await click(byText(nav, 'button', /Profile/));
  await tick(4);
  assert.ok(byText(host, 'button', /^Change Password$/));
  assert.ok(byText(host, 'button', /^Logout$/));

  await act(async () => root.unmount());

  // When the canteen's order mode is tomorrow, Home shows only tomorrow (no Today tab)
  fakeDb.db.order_window_settings = [
    { enabled: true, start_time: '06:00', end_time: '23:59', order_for: 'tomorrow' },
  ];
  fakeDb.db.weekly_menu = [
    { weekday: weekday(tmrStr), item_code: 'biryani', item_name: 'Chicken Biryani', unit_price: 80, active: true },
  ];
  data.orders = [];
  const tmr = await mount(createElement(M.EmployeeDashboard));
  await tick(10);
  const tmrMeal = tmr.host.querySelector('[data-testid="home-meal-card"]');
  const tmrMenu = tmr.host.querySelector('[data-testid="home-menu-card"]');
  assert.ok(tmrMeal);
  assert.ok(tmrMenu);
  assert.equal(tmrMeal.querySelector('[role="tablist"]'), null);
  assert.equal(byText(tmrMeal, 'button', /^Today$/), undefined);
  assert.equal(byText(tmrMeal, 'button', /^Tomorrow$/), undefined);
  assert.match(tmrMeal.textContent || '', /Tomorrow’s meal/);
  assert.doesNotMatch(tmrMeal.textContent || '', /Today’s meal/);
  assert.match(tmr.host.querySelector('[data-testid="home-cutoff-banner"]')?.textContent || '', /Tomorrow’s orders close at 11:59 pm|Tomorrow is a holiday/);
  assert.match(tmr.host.querySelector('[data-testid="home-meal-status"]')?.textContent || '', /Holiday/);
  assert.match(tmr.host.querySelector('[data-testid="home-holiday-notice"]')?.textContent || '', /Holiday tomorrow/);
  assert.match(tmrMenu.textContent || '', /Tomorrow’s menu/);
  assert.match(tmrMenu.textContent || '', /Chicken Biryani/);
  assert.doesNotMatch(tmrMenu.textContent || '', /Today’s menu/);
  assert.equal(byText(tmrMeal, 'button', /^Cancel order$/), undefined);
  await act(async () => tmr.root.unmount());

  // When order window is closed, Cancel order is NOT shown on Home; pooling hides regular prices
  pooling();
  fakeDb.db.order_window_settings = [
    { enabled: true, start_time: '06:00', end_time: '23:59', order_for: 'today' },
  ];
  fakeDb.db.weekly_menu = [
    { weekday: weekday(todayStr), item_code: 'meals', item_name: 'Meals', unit_price: 60, active: true },
    { weekday: weekday(todayStr), item_code: 'fish', item_name: 'Fish Fry', unit_price: 45, active: true },
  ];
  data.orders = [
    {
      id: 'ord-today',
      employeeId: 'M001',
      date: todayStr,
      items: { meals: true, fish: true },
      itemQuantities: { meals: 1, fish: 2 },
      itemNames: { meals: 'Meals', fish: 'Fish Fry' },
      status: 'active',
      orderSource: 'employee',
    },
  ];
  fakeDb.rpcHandlers.employee_order_window_open = () => ({ data: false });
  const closed = await mount(createElement(M.EmployeeDashboard));
  await tick(10);
  assert.equal(byText(closed.host.querySelector('[data-testid="home-meal-card"]'), 'button', /^Cancel order$/), undefined);
  assert.match(closed.host.querySelector('[data-testid="home-meal-card"]')?.textContent || '', /Meals · Fish Fry/);
  assert.doesNotMatch(closed.host.querySelector('[data-testid="home-meal-card"]')?.textContent || '', /Fish Fry × 2|Meals × /);
  assert.doesNotMatch(closed.host.querySelector('[data-testid="home-menu-card"]')?.textContent || '', /₹60/);
  await act(async () => closed.root.unmount());

  // On native Capacitor, inline install card is hidden
  (win as any).Capacitor = { isNativePlatform: () => true };
  const nat = await mount(createElement(M.EmployeeDashboard));
  await tick(8);
  assert.equal(nat.host.querySelector('[data-testid="home-install-card"]'), null);
  (win as any).Capacitor = undefined;
  await act(async () => nat.root.unmount());

  // Admin CanteenHeader remains unchanged (still includes Logout button)
  auth.user = { id: 'ADM1', name: 'Admin', role: 'admin', canteenName: 'TechPark Canteen' };
  const admHeader = await mount(createElement(M.CanteenHeader, { onChangePassword: () => {} }));
  await tick(4);
  assert.ok(byText(admHeader.host, 'button', /^Logout$/));
});

test('Login redesign (presentation only): labelled member mobile+password first, quiet admin Google, APK card, Super Admin ID label', async () => {
  fakeDb.reset(); auth.user = null;
  try { localStorage.removeItem('gocanteen-apk-downloaded'); } catch {}
  const { host } = await mount(createElement(M.Login));
  await tick(5);
  const land: any = host.querySelector('[data-testid="login-landing"]');
  assert.match(land.className, /\bbg-white\b/);
  assert.match(host.textContent || '', /Member sign in/i);
  assert.equal(host.querySelector('label[for="login-user-id"]'), null);
  assert.equal(host.querySelector('label[for="login-password"]'), null);
  assert.equal(host.querySelector('#login-user-id')?.getAttribute('aria-label'), 'Mobile number');
  assert.equal(host.querySelector('#login-password')?.getAttribute('aria-label'), 'Password');
  assert.equal(host.querySelector('#login-user-id')?.getAttribute('placeholder'), 'Mobile Number');
  assert.equal(host.querySelector('#login-password')?.getAttribute('placeholder'), 'Password');
  assert.match(host.textContent || '', /Canteen Management Admin/);
  assert.doesNotMatch(host.textContent || '', /Canteen admin\?/);
  assert.ok(byText(host, 'button', /Continue with Google/));
  assert.ok(byText(host, 'button', /^Sign in$/));
  // First screen: no Canteen ID fields, only a small link under Google
  assert.equal(host.querySelector('#login-canteen-id'), null);
  assert.equal(host.querySelector('#login-canteen-password'), null);
  assert.equal(byText(host, 'button', /Sign in with Canteen ID/), undefined);
  assert.ok(byText(host, 'button', /^Login with Canteen ID$/));
  assert.ok((host.innerHTML).indexOf('Continue with Google') < (host.innerHTML).indexOf('Login with Canteen ID'));
  const card = host.querySelector('[data-testid="login-apk-card"]');
  assert.ok(card); assert.ok(card.querySelector('[data-testid="login-apk-download"]'));
  // Member form comes before the Google admin option
  const html = host.innerHTML; assert.ok(html.indexOf('login-user-id') < html.indexOf('Continue with Google'));
  // Super Admin 5-digit ID switches the label/placeholder (existing rule unchanged)
  await type(host.querySelector('#login-user-id'), '12345');
  assert.equal(host.querySelector('#login-user-id')?.getAttribute('aria-label'), 'Admin User ID');
  assert.equal(host.querySelector('#login-user-id').getAttribute('placeholder'), 'Admin User ID');
});

test('Admin Home (Overview top): order-for day stats, kitchen totals, payments waiting, bill status, permission-gated quick actions', async () => {
  fakeDb.reset(); standard();
  auth.user = { id: 'A1', identityId: 'a1', name: 'Priya Nair', role: 'admin', canteenName: 'Sunrise Canteen' };
  auth.perms = ['dashboard', 'orders', 'daily_reports', 'expenses', 'monthly_reports', 'payments', 'members'];
  const fmtIst = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const todayStr = fmtIst(new Date()); const [yy, mm, dd] = todayStr.split('-').map(Number);
  const tmrStr = fmtIst(new Date(Date.UTC(yy, mm - 1, dd + 1, 12)));
  fakeDb.db.order_window_settings = [{ enabled: true, start_time: '06:00', end_time: '23:59', order_for: 'tomorrow' }];
  data.users = [
    { id: 'M1', identityId: 'u1', name: 'Anu', role: 'employee', status: 'active' },
    { id: 'M2', identityId: 'u2', name: 'Biju', role: 'employee', status: 'active' },
    { id: 'M3', identityId: 'u3', name: 'Cini', role: 'employee', status: 'active' },
  ];
  data.menuItems = [{ itemCode: 'meals', itemName: 'Meals', unitPrice: 60, active: true }, { itemCode: 'fish', itemName: 'Fish curry', unitPrice: 40, active: true }];
  data.orders = [
    { id: 'o1', employeeId: 'M1', memberIdentityId: 'u1', date: tmrStr, items: { meals: true, fish: true }, itemQuantities: { meals: 1, fish: 2 }, status: 'active' },
    { id: 'o2', employeeId: 'M2', memberIdentityId: 'u2', date: tmrStr, items: { meals: true }, guestItems: { meals: true }, guestItemQuantities: { meals: 2 }, status: 'active' },
    { id: 'o3', employeeId: 'M3', memberIdentityId: 'u3', date: todayStr, items: { meals: true }, status: 'active' },
    { id: 'o4', employeeId: 'M3', memberIdentityId: 'u3', date: tmrStr, items: { meals: true }, status: 'cancelled' },
  ];
  const now = new Date(); const curM = Number(todayStr.slice(5, 7)); const curY = Number(todayStr.slice(0, 4));
  const prevM = curM === 1 ? 12 : curM - 1; const prevY = curM === 1 ? curY - 1 : curY;
  fakeDb.db.monthly_bills = [
    { id: 'b-cur', employee_id: 'u1', bill_month: curM, bill_year: curY, total: 100, published: true },
    { id: 'b-prev', employee_id: 'u1', bill_month: prevM, bill_year: prevY, total: 100, published: false },
  ];
  fakeDb.db.bill_payments = [
    { id: 'p1', bill_id: 'b-cur', amount: 100, status: 'pending_verification', created_at: now.toISOString() },
    { id: 'p2', bill_id: 'b-cur', amount: 50, status: 'paid', created_at: now.toISOString() },
  ];
  const actions: string[] = [];
  const all = { 'place-order': true, kitchen: true, expense: true, bills: true, payments: true };
  const { host, root } = await mount(createElement(M.AdminHome, { available: all, onAction: (a: string) => actions.push(a) }));
  await tick(10);
  assert.match(host.querySelector('[data-testid="admin-home-day"]')?.textContent || '', /Showing tomorrow/);
  assert.match(host.textContent || '', /Good (morning|afternoon|evening), Sunrise Canteen/);
  assert.doesNotMatch(host.textContent || '', /Good (morning|afternoon|evening), Priya/);
  const orders = host.querySelector('[data-testid="admin-home-orders"]')?.textContent || '';
  assert.match(orders, /Tomorrow’s orders/); assert.match(orders, /2 \/ 3/); // cancelled + today orders excluded
  assert.match(host.querySelector('[data-testid="admin-home-kitchen"]')?.textContent || '', /Kitchen tomorrow6items/); // meals 1+1+2 guests, fish 2
  const list = host.querySelector('[data-testid="admin-home-kitchen-list"]')?.textContent || '';
  assert.match(list, /Meals4/); assert.match(list, /Fish curry2/);
  const curLabel = new Date(curY, curM - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  const payCard = host.querySelector('[data-testid="admin-home-payments"]')?.textContent || '';
  assert.match(payCard, /Payment checks/); assert.match(payCard, /1 pending/); assert.match(payCard, new RegExp(`${curLabel}\\s*1`));
  assert.match(host.querySelector('[data-testid="admin-home-bills"]')?.textContent || '', /Draft/);
  assert.equal(host.querySelector('[role="tablist"]'), null); // no Today/Tomorrow switch
  for (const [re, key] of [[/Place an order/, 'place-order'], [/Kitchen list/, 'kitchen'], [/Add an expense/, 'expense'], [/bills$/, 'bills'], [/Payment checks — 1 pending/, 'payments']] as const) {
    await click(byText(host.querySelector('[data-testid="admin-home-actions"]'), 'button', re as RegExp));
    assert.equal(actions.at(-1), key);
  }
  // No writes from the read-only Home
  assert.equal(fakeDb.calls.filter((c: any) => c.rpc || (c.kind && c.kind !== 'select')).length, 0);
  await act(async () => root.unmount());

  // Permission-gated: no payments/bills permission -> those cards and actions hidden
  const limited = await mount(createElement(M.AdminHome, { available: { 'place-order': true, kitchen: false, expense: false, bills: false, payments: false }, onAction: () => {} }));
  await tick(6);
  assert.equal(limited.host.querySelector('[data-testid="admin-home-payments"]'), null);
  assert.equal(limited.host.querySelector('[data-testid="admin-home-bills"]'), null);
  assert.equal(byText(limited.host, 'button', /Add an expense/), undefined);
  assert.ok(byText(limited.host, 'button', /Place an order/));
});

test('AdminDashboard: Overview shows Admin Home above the existing Overview; quick actions open existing tabs; tab nav and Logout unchanged', async () => {
  fakeDb.reset(); standard();
  auth.user = { id: 'A1', identityId: 'a1', name: 'Priya Nair', role: 'admin', canteenName: 'Sunrise Canteen' };
  auth.perms = ['dashboard', 'orders', 'daily_reports', 'expenses', 'monthly_reports', 'payments', 'members', 'menu', 'revenue'];
  data.users = []; data.orders = [];
  const { host } = await mount(createElement(M.AdminDashboard));
  await tick(10);
  assert.ok(host.querySelector('[data-testid="admin-home"]'));
  assert.ok(byText(host, 'button', /^Logout$/));
  const nav = host.querySelector('main > nav');
  for (const label of ['Overview', 'Members', 'Menu & Prices', 'Orders', 'Calendar', 'Daily Summary', 'Monthly Reports', 'Finance', 'AI Intelligence', 'Settings', 'Billing & Subscription'])
    assert.ok(byText(nav, 'button', new RegExp(`^${label.replace(/[&]/g, '\\$&')}$`)), label);
  const go = async (re: RegExp) => { await click(byText(host.querySelector('[data-testid="admin-home-actions"]'), 'button', re)); await tick(4); };
  await go(/Add an expense/);
  assert.match(byText(nav, 'button', /^Finance$/).className, /bg-primary-600/);
  await click(byText(nav, 'button', /^Overview$/)); await tick(6);
  await go(/Payment checks|Review/);
  assert.match(byText(nav, 'button', /^Members$/).className, /bg-primary-600/);
  assert.ok(byText(host, 'button', /^Payment Verification$/));
});


test('Pooling current month: Shared cost entry appears above the members list', async () => {
  fakeDb.reset(); seedPoolingMonth({ orders: true }); const { cd } = seedCurrentMonth(); asAdmin(); pooling();
  fakeDb.db.orders.push({
    id: 'shared-pos', employee_id: 'mA', ordered_for: cd(1), status: 'active',
    order_items: [{ item_source: 'employee', item_code: 'biryani', item_name: 'Biryani', quantity: 1, pooling_special: true, pooling_special_pricing_mode: 'shared' }],
  });
  const { host } = await mount(createElement(M.PoolingMonthlyBills)); await tick(10);
  const s = draftSection(host);
  const shared = s.querySelector('section[aria-label="Shared cost specials"]');
  const firstMember = s.querySelector('[data-draft-member]');
  assert.ok(shared); assert.ok(firstMember);
  const pos = (el: any) => { const a=[...s.querySelectorAll('*')]; return a.indexOf(el); };
  assert.ok(pos(shared) < pos(firstMember), 'Shared cost specials section is above the members list');
});

test('Daily Summary: Financial Summary is hidden in Pooling and still shown in Standard', async () => {
  fakeDb.reset();
  auth.user = { id: 'A1', identityId: 'a1', name: 'Priya', role: 'admin', canteenName: 'Sunrise Canteen' };
  auth.perms = ['daily_reports'];
  data.users = []; data.orders = []; data.prices = {};
  standard();
  const std = await mount(createElement(M.DailySummary));
  await tick(8);
  assert.match(std.host.textContent || '', /Financial Summary/);
  assert.match(std.host.textContent || '', /Total Revenue/);
  assert.match(std.host.textContent || '', /Food Items/);
  await act(async () => std.root.unmount());

  pooling();
  const pool = await mount(createElement(M.DailySummary));
  await tick(8);
  assert.doesNotMatch(pool.host.textContent || '', /Financial Summary/);
  assert.doesNotMatch(pool.host.textContent || '', /Total Revenue/);
  assert.match(pool.host.textContent || '', /Food Items/);
});


test('Login: Sign in with Canteen ID uses loginWithCanteenId and leaves member sign-in unchanged', async () => {
  fakeDb.reset(); auth.user = null;
  auth.canteenLoginCalls = [];
  auth.canteenLoginResult = { ok: false, error: 'Canteen ID or password is incorrect.' };
  const { host } = await mount(createElement(M.Login));
  await tick(5);
  assert.ok(byText(host, 'button', /^Sign in$/));
  assert.equal(host.querySelector('#login-user-id')?.getAttribute('placeholder'), 'Mobile Number');
  await click(byText(host, 'button', /^Login with Canteen ID$/));
  await type(host.querySelector('#login-canteen-id'), 'kochi01');
  await type(host.querySelector('#login-canteen-password'), 'secretpass');
  await click(byText(host, 'button', /Sign in with Canteen ID/));
  await tick(4);
  assert.equal(auth.canteenLoginCalls.length, 1);
  assert.equal(auth.canteenLoginCalls[0][0], 'kochi01');
  assert.equal(auth.canteenLoginCalls[0][1], 'secretpass');
  assert.match(host.textContent || '', /Canteen ID or password is incorrect/);
});

test('Super Admin existing canteen: Canteen login can set ID and reset password', async () => {
  fakeDb.reset();
  auth.user = { id: 'SA1', name: 'Super Admin', role: 'admin', adminRole: 'super_admin' };
  fakeDb.db.canteens = [{ id: 'can1', name: 'Kochi Canteen', owner_id: 'ADM1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', archived: false }];
  fakeDb.db.profiles = [{ id: 'ADM1', employee_code: 'ADM1', full_name: 'Canteen Admin', role: 'admin', admin_role: 'owner', status: 'active', canteen_id: 'can1' }];
  fakeDb.rpcHandlers.super_admin_platform_stats = () => ({ data: { total_canteens: 1, active_canteens: 1 } });
  const invokes: any[] = [];
  fakeDb.functionHandlers['manage-canteen-login'] = (body: any) => {
    invokes.push(body);
    if (body.action === 'set_login_id') {
      const row = fakeDb.db.canteens.find((c: any) => c.id === body.canteen_id);
      if (row) { row.login_id = String(body.login_id || '').toUpperCase(); row.login_user_id = row.login_user_id || 'login-user-1'; }
    }
    return { data: { ok: true, login_id: String(body.login_id || '').toUpperCase(), created: body.action === 'set_login_id' } };
  };
  const { host } = await mount(createElement(M.SuperAdminDashboard));
  await tick(8);
  await click(byText(host, 'button', /^Canteens$/));
  await tick(4);
  await click(byText(host, 'button', /^Details$/));
  await tick(4);
  assert.match(host.textContent || '', /Canteen login/);
  assert.ok(host.querySelector('input[placeholder="Canteen ID (e.g. KOCHI01)"]'));
  await type(host.querySelector('input[placeholder="Canteen ID (e.g. KOCHI01)"]'), 'KOCHI01');
  await type(host.querySelector('input[placeholder="Initial password"]'), 'startpass1');
  await click(byText(host, 'button', /^Save$/));
  await tick(6);
  assert.equal(invokes.length, 1);
  assert.equal(invokes[0].action, 'set_login_id');
  assert.equal(invokes[0].canteen_id, 'can1');
  assert.equal(invokes[0].login_id, 'KOCHI01');
  assert.equal(invokes[0].password, 'startpass1');
  assert.match(host.textContent || '', /Canteen ID login created|Canteen ID saved|Reset password/i);
});

test('Admin Settings: Change password is shown only for Canteen-ID sessions', async () => {
  fakeDb.reset(); standard();
  auth.user = { id: 'A1', identityId: 'a1', name: 'Priya', role: 'admin', adminRole: 'owner', authProvider: 'google', canteenName: 'Kochi' };
  auth.perms = ['dashboard', 'payments', 'time_management', 'members'];
  const google = await mount(createElement(M.AdminDashboard));
  await tick(8);
  await click(byText(google.host.querySelector('main > nav'), 'button', /^Settings$/));
  await tick(4);
  assert.equal(byText(google.host, 'button', /^Password$/), undefined);
  assert.doesNotMatch(google.host.textContent || '', /This password is for Canteen ID/);
  await act(async () => google.root.unmount());

  auth.user = { id: 'KOCHI01', identityId: 'login-user-1', name: 'Canteen admin', role: 'admin', adminRole: 'staff_admin', authProvider: 'canteen_id', canteenName: 'Kochi', canteenId: 'can1' };
  const canteen = await mount(createElement(M.AdminDashboard));
  await tick(8);
  await click(byText(canteen.host.querySelector('main > nav'), 'button', /^Settings$/));
  await tick(4);
  const passwordTab = byText(canteen.host, 'button', /^Password$/);
  assert.ok(passwordTab);
  await click(passwordTab);
  await tick(3);
  assert.match(canteen.host.textContent || '', /Change password/);
  assert.match(canteen.host.textContent || '', /Canteen ID KOCHI01/);
  assert.ok(canteen.host.querySelector('input[placeholder="Current password"]'));
  assert.ok(canteen.host.querySelector('input[placeholder="New password"]'));
  assert.ok(canteen.host.querySelector('input[placeholder="Confirm new password"]'));
});

test('Login: "Login with Canteen ID" opens a separate Canteen ID view; Back returns to member sign-in', async () => {
  fakeDb.reset(); auth.user = null;
  auth.canteenLoginCalls = [];
  const { host } = await mount(createElement(M.Login));
  await tick(5);
  await click(byText(host, 'button', /^Login with Canteen ID$/));
  assert.equal(host.querySelector('#login-user-id'), null);
  assert.equal(byText(host, 'button', /Continue with Google/), undefined);
  assert.match(host.textContent || '', /Canteen ID sign in/);
  assert.equal(host.querySelector('label[for="login-canteen-id"]'), null);
  assert.equal(host.querySelector('#login-canteen-id')?.getAttribute('placeholder'), 'Canteen ID');
  assert.equal(host.querySelector('#login-canteen-password')?.getAttribute('placeholder'), 'Password');
  assert.ok(byText(host, 'button', /Sign in with Canteen ID/));
  await type(host.querySelector('#login-canteen-id'), 'abc01');
  await click(byText(host, 'button', /Back to sign in/));
  assert.ok(host.querySelector('#login-user-id'));
  assert.ok(byText(host, 'button', /Continue with Google/));
  assert.equal(host.querySelector('#login-canteen-id'), null);
  assert.equal(auth.canteenLoginCalls.length, 0);
  await click(byText(host, 'button', /^Login with Canteen ID$/));
  assert.equal(host.querySelector('#login-canteen-id')?.value, '');
});

test('Super Admin: Create canteen with Canteen ID calls create_canteen with name, ID and password', async () => {
  fakeDb.reset();
  auth.user = { id: 'SA1', name: 'Super Admin', role: 'admin', adminRole: 'super_admin' };
  fakeDb.db.canteens = [];
  fakeDb.db.profiles = [];
  fakeDb.rpcHandlers.super_admin_platform_stats = () => ({ data: { total_canteens: 0, active_canteens: 0 } });
  const invokes: any[] = [];
  fakeDb.functionHandlers['manage-canteen-login'] = (body: any) => {
    invokes.push(body);
    fakeDb.db.canteens.push({ id: 'new1', name: body.name, owner_id: 'placeholder-1', created_at: '2026-11-29T00:00:00Z', updated_at: '2026-11-29T00:00:00Z', archived: false, login_id: String(body.login_id).toUpperCase(), login_user_id: 'login-1' });
    return { data: { ok: true, canteen_id: 'new1', name: body.name, login_id: String(body.login_id).toUpperCase() } };
  };
  const { host } = await mount(createElement(M.SuperAdminDashboard));
  await tick(8);
  await click(byText(host, 'button', /^Canteens$/));
  await tick(4);
  assert.match(host.textContent || '', /Create canteen with Canteen ID/);
  const create = byText(host, 'button', /^Create canteen$/);
  assert.equal(create.disabled, true);
  await type(host.querySelector('input[placeholder="Canteen name"]'), 'Sunrise Canteen');
  await type(host.querySelector('input[placeholder="Canteen ID (e.g. SUNRISE01)"]'), 'sunrise01');
  await type(host.querySelector('input[placeholder="Initial password (min 8 characters)"]'), 'startpass1');
  await click(byText(host, 'button', /^Create canteen$/));
  await tick(8);
  assert.equal(invokes.length, 1);
  assert.deepEqual(invokes[0], { action: 'create_canteen', name: 'Sunrise Canteen', login_id: 'SUNRISE01', password: 'startpass1' });
  assert.match(host.textContent || '', /Sunrise Canteen created\. Canteen ID: SUNRISE01/);
  assert.match(host.textContent || '', /ID SUNRISE01/); // Owner column fallback for ID-only canteen
});

test('Settings: ID-only canteen admin gets Data & Maintenance (history tools only); v373 add-on Canteen-ID admin does not; Staff never', async () => {
  fakeDb.reset(); standard();
  auth.perms = ['dashboard', 'payments', 'time_management', 'members'];
  auth.user = { id: 'SUN01', identityId: 'login-1', name: 'Canteen admin', role: 'admin', adminRole: 'staff_admin', authProvider: 'canteen_id', canteenName: 'Sunrise', canteenId: 'new1' };
  fakeDb.rpcHandlers.is_id_only_canteen_admin = () => ({ data: true });
  const idOnly = await mount(createElement(M.AdminDashboard));
  await tick(8);
  await click(byText(idOnly.host.querySelector('main > nav'), 'button', /^Settings$/));
  await tick(4);
  assert.equal(byText(idOnly.host, 'button', /^Staff Actions$/), undefined);
  const maint = byText(idOnly.host, 'button', /^Data & Maintenance$/);
  assert.ok(maint);
  await click(maint);
  await tick(3);
  assert.match(idOnly.host.textContent || '', /Delete Order History/);
  assert.match(idOnly.host.textContent || '', /Delete Bill History/);
  assert.doesNotMatch(idOnly.host.textContent || '', /Factory Reset/);
  assert.doesNotMatch(idOnly.host.textContent || '', /Delete Canteen/i);
  assert.doesNotMatch(idOnly.host.textContent || '', /Archive/i);
  await act(async () => idOnly.root.unmount());

  fakeDb.rpcHandlers.is_id_only_canteen_admin = () => ({ data: false });
  auth.user = { id: 'KOCHI01', identityId: 'login-user-1', name: 'Canteen admin', role: 'admin', adminRole: 'staff_admin', authProvider: 'canteen_id', canteenName: 'Kochi', canteenId: 'can1' };
  const addOn = await mount(createElement(M.AdminDashboard));
  await tick(8);
  await click(byText(addOn.host.querySelector('main > nav'), 'button', /^Settings$/));
  await tick(4);
  assert.equal(byText(addOn.host, 'button', /^Data & Maintenance$/), undefined);
  assert.equal(byText(addOn.host, 'button', /^Staff Actions$/), undefined);
  assert.ok(byText(addOn.host, 'button', /^Password$/));
});

test('Super Admin Canteens and Subscriptions: status tabs, counts, sort, expiry line; filter survives Details', async () => {
  fakeDb.reset();
  auth.user = { id: 'SA1', name: 'Super Admin', role: 'admin', adminRole: 'super_admin' };
  fakeDb.rpcHandlers.super_admin_platform_stats = () => ({ data: { total_canteens: 7, active_canteens: 1 } });
  fakeDb.db.canteens = [
    { id: 'sun', name: 'Sunrise Canteen', owner_id: 'O1', created_at: '2026-11-29T12:00:00Z', updated_at: '2026-11-29T12:00:00Z', archived: false, login_id: 'SUNRISE01' },
    { id: 'ayu', name: 'Ayurveda Ladies', owner_id: 'O2', created_at: '2026-11-28T00:00:00Z', updated_at: '2026-11-28T00:00:00Z', archived: false },
    { id: 'har', name: 'Harbor Canteen', owner_id: 'O3', created_at: '2026-10-14T00:00:00Z', updated_at: '2026-10-14T00:00:00Z', archived: false },
    { id: 'city', name: 'City Mess', owner_id: 'O4', created_at: '2026-09-02T00:00:00Z', updated_at: '2026-09-02T00:00:00Z', archived: false },
    { id: 'kochi', name: 'Kochi', owner_id: 'O5', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', archived: false },
    { id: 'lak', name: 'Lakshmi Mess', owner_id: 'O6', created_at: '2025-08-12T00:00:00Z', updated_at: '2025-08-12T00:00:00Z', archived: false },
    { id: 'old', name: 'Old Town Canteen', owner_id: 'O7', created_at: '2025-06-03T00:00:00Z', updated_at: '2025-06-03T00:00:00Z', archived: true },
  ];
  const employees = (canteen: string, n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`, employee_code: `${prefix}${i}`, full_name: `${prefix} ${i}`, role: 'employee', status: 'active', canteen_id: canteen,
  }));
  fakeDb.db.profiles = [
    { id: 'O2', employee_code: 'O2', full_name: 'Funu', role: 'admin', admin_role: 'owner', status: 'active', canteen_id: 'ayu' },
    { id: 'O5', employee_code: 'O5', full_name: 'Amal', role: 'admin', admin_role: 'owner', status: 'active', canteen_id: 'kochi' },
    { id: 'O6', employee_code: 'O6', full_name: 'Priya', role: 'admin', admin_role: 'owner', status: 'active', canteen_id: 'lak' },
    { id: 'O7', employee_code: 'O7', full_name: 'Ravi', role: 'admin', admin_role: 'owner', status: 'active', canteen_id: 'old' },
    ...employees('ayu', 2, 'A'),
    ...employees('har', 18, 'H'),
    ...employees('city', 9, 'C'),
    ...employees('kochi', 5, 'K'),
    ...employees('lak', 12, 'L'),
    ...employees('old', 8, 'T'),
  ];
  fakeDb.db.canteen_subscriptions = [
    { id: 's-ayu', canteen_id: 'ayu', plan_id: 'p1', status: 'trial', payment_status: 'pending', billing_cycle: 'monthly', trial_end: '2026-12-28', subscription_end: null },
    { id: 's-har', canteen_id: 'har', plan_id: 'p1', status: 'payment_pending', payment_status: 'pending', billing_cycle: 'monthly', trial_end: null, subscription_end: null },
    { id: 's-city', canteen_id: 'city', plan_id: 'p1', status: 'expired', payment_status: 'failed', billing_cycle: 'monthly', trial_end: null, subscription_end: '2026-10-31' },
    { id: 's-kochi', canteen_id: 'kochi', plan_id: 'p1', status: 'active', payment_status: 'paid', billing_cycle: 'monthly', trial_end: null, subscription_end: '2026-12-31' },
    { id: 's-lak', canteen_id: 'lak', plan_id: 'p1', status: 'suspended', payment_status: 'paid', billing_cycle: 'monthly', trial_end: null, subscription_end: '2026-10-15' },
    { id: 's-old', canteen_id: 'old', plan_id: 'p1', status: 'active', payment_status: 'paid', billing_cycle: 'monthly', trial_end: null, subscription_end: '2026-11-30' },
  ];
  fakeDb.db.subscription_plans = [{ id: 'p1', name: 'Starter', pricing_model: 'FIXED_AMOUNT', billing_availability: 'monthly', currency: 'INR', monthly_price: 100, annual_price: 1000, active: true }];

  const { host } = await mount(createElement(M.SuperAdminDashboard));
  await tick(8);
  await click(byText(host, 'button', /^Canteens$/));
  await tick(4);

  const names = () => [...host.querySelectorAll('table tbody tr')].map((tr: any) => tr.querySelector('td')?.textContent?.trim()).filter(Boolean);
  assert.ok(host.querySelector('button[aria-label="All 7"]'));
  assert.ok(host.querySelector('button[aria-label="Active 5"]'));
  assert.ok(host.querySelector('button[aria-label="Suspended 1"]'));
  assert.ok(host.querySelector('button[aria-label="Archived 1"]'));
  assert.match(host.textContent || '', /Create canteen with Canteen ID/);
  const sortCanteens = host.querySelector('select[aria-label="Sort canteens"]') as HTMLSelectElement;
  assert.ok(sortCanteens);
  assert.equal(sortCanteens.value, 'latest');
  assert.deepEqual(names(), ['Sunrise Canteen', 'Ayurveda Ladies', 'Harbor Canteen', 'City Mess', 'Kochi', 'Lakshmi Mess', 'Old Town Canteen']);

  await click(host.querySelector('button[aria-label="Active 5"]'));
  await tick(2);
  assert.deepEqual(names(), ['Sunrise Canteen', 'Ayurveda Ladies', 'Harbor Canteen', 'City Mess', 'Kochi']);
  assert.doesNotMatch(names().join('|'), /Lakshmi Mess|Old Town Canteen/);

  await click(host.querySelector('button[aria-label="Suspended 1"]'));
  await tick(2);
  assert.deepEqual(names(), ['Lakshmi Mess']);
  assert.match(host.textContent || '', /Create canteen with Canteen ID/);
  await click(byText(host, 'button', /^Details$/));
  await tick(4);
  assert.match(host.textContent || '', /Lakshmi Mess/);
  assert.match(host.textContent || '', /← Back to Canteens/);
  await click(byText(host, 'button', /Back to Canteens/));
  await tick(4);
  assert.deepEqual(names(), ['Lakshmi Mess']);
  assert.ok(host.querySelector('button[aria-label="Suspended 1"]'));

  await click(host.querySelector('button[aria-label="Archived 1"]'));
  await tick(2);
  assert.deepEqual(names(), ['Old Town Canteen']);

  await click(host.querySelector('button[aria-label="All 7"]'));
  await tick(2);
  const sortCanteensNow = () => host.querySelector('select[aria-label="Sort canteens"]') as HTMLSelectElement;
  await act(async () => {
    const el = sortCanteensNow();
    el.value = 'name';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await tick(2);
  assert.deepEqual(names(), ['Ayurveda Ladies', 'City Mess', 'Harbor Canteen', 'Kochi', 'Lakshmi Mess', 'Old Town Canteen', 'Sunrise Canteen']);

  await act(async () => {
    const el = sortCanteensNow();
    el.value = 'members';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await tick(2);
  assert.deepEqual(names(), ['Harbor Canteen', 'Lakshmi Mess', 'City Mess', 'Old Town Canteen', 'Kochi', 'Ayurveda Ladies', 'Sunrise Canteen']);

  await act(async () => {
    const el = sortCanteensNow();
    el.value = 'oldest';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await tick(2);
  assert.deepEqual(names(), ['Old Town Canteen', 'Lakshmi Mess', 'Kochi', 'City Mess', 'Harbor Canteen', 'Ayurveda Ladies', 'Sunrise Canteen']);

  // Columns must stay in the existing (unfixed) order: Status header still precedes Payment Status.
  const heads = [...host.querySelectorAll('table thead th')].map((th: any) => th.textContent.trim());
  assert.deepEqual(heads, ['Canteen', 'Owner', 'Active Members', 'Plan', 'Member Range', 'Status', 'Payment Status', 'Expiry', 'Action']);

  await click(byText(host, 'button', /^Subscriptions$/));
  await tick(4);
  assert.ok(host.querySelector('button[aria-label="All 7"]'));
  assert.ok(host.querySelector('button[aria-label="Not assigned 1"]'));
  assert.ok(host.querySelector('button[aria-label="Trial 1"]'));
  assert.ok(host.querySelector('button[aria-label="Active 1"]'));
  assert.ok(host.querySelector('button[aria-label="Payment pending 1"]'));
  assert.ok(host.querySelector('button[aria-label="Expired 1"]'));
  assert.ok(host.querySelector('button[aria-label="Suspended 1"]'));
  assert.ok(host.querySelector('button[aria-label="Archived 1"]'));
  const sortSubs = host.querySelector('select[aria-label="Sort subscriptions"]') as HTMLSelectElement;
  assert.ok(sortSubs);
  assert.equal(sortSubs.value, 'latest');
  const subNames = () => [...host.querySelectorAll('section .rounded-2xl b')].map((b: any) => b.textContent.trim());
  assert.deepEqual(subNames(), ['Sunrise Canteen', 'Ayurveda Ladies', 'Harbor Canteen', 'City Mess', 'Kochi', 'Lakshmi Mess', 'Old Town Canteen']);
  assert.match(host.textContent || '', /Expiry: /);
  assert.match(host.textContent || '', /NOT ACTIVATED/);
  assert.match(host.textContent || '', /ARCHIVED/);

  await click(host.querySelector('button[aria-label="Not assigned 1"]'));
  await tick(2);
  assert.deepEqual(subNames(), ['Sunrise Canteen']);
  assert.match(host.textContent || '', /NOT ACTIVATED/);

  await click(host.querySelector('button[aria-label="Trial 1"]'));
  await tick(2);
  assert.deepEqual(subNames(), ['Ayurveda Ladies']);
  assert.match(host.textContent || '', /TRIAL/);

  await click(host.querySelector('button[aria-label="Active 1"]'));
  await tick(2);
  assert.deepEqual(subNames(), ['Kochi']);
  assert.doesNotMatch(host.textContent || '', /Old Town Canteen/);

  await click(host.querySelector('button[aria-label="Payment pending 1"]'));
  await tick(2);
  assert.deepEqual(subNames(), ['Harbor Canteen']);

  await click(host.querySelector('button[aria-label="Expired 1"]'));
  await tick(2);
  assert.deepEqual(subNames(), ['City Mess']);

  await click(host.querySelector('button[aria-label="Suspended 1"]'));
  await tick(2);
  assert.deepEqual(subNames(), ['Lakshmi Mess']);

  await click(host.querySelector('button[aria-label="Archived 1"]'));
  await tick(2);
  assert.deepEqual(subNames(), ['Old Town Canteen']);
  assert.match(host.textContent || '', /ARCHIVED/);
  assert.doesNotMatch(host.querySelector('section .rounded-2xl')?.textContent || '', /\bACTIVE\b/);

  await click(host.querySelector('button[aria-label="All 7"]'));
  await tick(2);
  await act(async () => {
    sortSubs.value = 'expiry';
    sortSubs.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await tick(2);
  assert.deepEqual(subNames(), ['Lakshmi Mess', 'City Mess', 'Old Town Canteen', 'Ayurveda Ladies', 'Kochi', 'Harbor Canteen', 'Sunrise Canteen']);

  const emptyClick = host.querySelector('button[aria-label="Not assigned 1"]');
  await click(emptyClick);
  await tick(2);
  // After filtering to one canteen, empty-state text is absent
  assert.doesNotMatch(host.textContent || '', /No canteens in this group/);
});

test('Super Admin: "Delete Canteen…" sits next to Archive, shows counts + blockers, needs the typed Canteen ID, and calls delete_canteen', async () => {
  fakeDb.reset();
  auth.user = { id: 'SA1', name: 'Super Admin', role: 'admin', adminRole: 'super_admin' };
  fakeDb.db.canteens = [{ id: 'can1', name: 'Ayurveda hospital ladies canteen', owner_id: 'placeholder-1', created_at: '2026-11-29T00:00:00Z', updated_at: '2026-11-29T00:00:00Z', archived: false, login_id: 'AH1', login_user_id: 'login-1' }];
  fakeDb.db.profiles = [];
  fakeDb.rpcHandlers.super_admin_platform_stats = () => ({ data: { total_canteens: 1, active_canteens: 1 } });
  const countsFor = (archived: boolean) => ({ data: {
    canteen: { id: 'can1', name: 'Ayurveda hospital ladies canteen', login_id: 'AH1', archived }, counts: { orders: 2, expenses: 2, weekly_menu: 1, notifications: 0 },
    members_active: 0, members_deleted: 2, admins: 1, auth_users_to_remove: 4,
    blockers: archived ? [] : ['Archive this canteen first. Only an archived canteen can be deleted.'], can_delete: archived } });
  fakeDb.rpcHandlers.super_admin_delete_canteen_counts = () => countsFor(Boolean(fakeDb.db.canteens[0]?.archived));
  const invokes: any[] = [];
  fakeDb.functionHandlers['manage-canteen-login'] = (body: any) => { invokes.push(body); fakeDb.db.canteens = []; return { data: { ok: true, auth_users_deleted: 4, auth_users_failed: [] } }; };
  const { host } = await mount(createElement(M.SuperAdminDashboard));
  await tick(8);
  await click(byText(host, 'button', /^Canteens$/));
  await tick(4);
  assert.equal(host.querySelector('[data-testid="sa-delete-canteen"]'), null); // only inside Details
  await click(byText(host, 'button', /^Details$/));
  await tick(4);
  const del = host.querySelector('[data-testid="sa-delete-canteen"]');
  assert.ok(del); assert.match(del.textContent || '', /^Delete Canteen…$/);
  assert.equal(del.previousElementSibling?.textContent, 'Archive Canteen'); // next to Archive
  assert.match(del.className, /bg-red-700/);

  // not archived: counts shown, blocker shown, no typed field, confirm disabled
  await click(del); await tick(4);
  let dlg = host.querySelector('[data-testid="sa-delete-canteen-dialog"]');
  assert.ok(dlg); assert.match(dlg.textContent || '', /Orders2/); assert.match(dlg.textContent || '', /2 deleted/); assert.match(dlg.textContent || '', /Archive this canteen first/);
  assert.equal(dlg.querySelector('input[aria-label="Confirm canteen to delete"]'), null);
  assert.equal((host.querySelector('[data-testid="sa-delete-confirm"]') as HTMLButtonElement).disabled, true);
  await click(byText(dlg, 'button', /^Cancel$/)); await tick(2);
  assert.equal(host.querySelector('[data-testid="sa-delete-canteen-dialog"]'), null);
  assert.equal(invokes.length, 0);

  // archived: needs the typed ID
  fakeDb.db.canteens[0].archived = true;
  await click(host.querySelector('[data-testid="sa-delete-canteen"]')); await tick(4);
  dlg = host.querySelector('[data-testid="sa-delete-canteen-dialog"]');
  assert.equal(dlg.querySelector('[data-testid="sa-delete-blockers"]'), null);
  const input = dlg.querySelector('input[aria-label="Confirm canteen to delete"]');
  assert.ok(input); assert.match(dlg.textContent || '', /Canteen ID AH1/);
  assert.equal((host.querySelector('[data-testid="sa-delete-confirm"]') as HTMLButtonElement).disabled, true);
  await type(input, 'AH2'); await tick(1);
  assert.equal((host.querySelector('[data-testid="sa-delete-confirm"]') as HTMLButtonElement).disabled, true);
  await type(input, 'ah1'); await tick(1);
  assert.equal((host.querySelector('[data-testid="sa-delete-confirm"]') as HTMLButtonElement).disabled, false);
  await click(host.querySelector('[data-testid="sa-delete-confirm"]')); await tick(8);
  assert.deepEqual(invokes, [{ action: 'delete_canteen', canteen_id: 'can1', confirmation: 'ah1' }]);
  assert.equal(host.querySelector('[data-testid="sa-delete-canteen-dialog"]'), null);
  assert.doesNotMatch(host.textContent || '', /Ayurveda hospital ladies canteen/); // back to the list, canteen gone
});

test('Super Admin: a canteen without a Canteen ID is confirmed by typing its exact name', async () => {
  fakeDb.reset();
  auth.user = { id: 'SA1', name: 'Super Admin', role: 'admin', adminRole: 'super_admin' };
  fakeDb.db.canteens = [{ id: 'can2', name: 'Kochi Canteen', owner_id: 'GO1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', archived: true }];
  fakeDb.db.profiles = [{ id: 'GO1', full_name: 'Owner', role: 'admin', admin_role: 'owner', status: 'active', canteen_id: 'can2' }];
  fakeDb.rpcHandlers.super_admin_platform_stats = () => ({ data: { total_canteens: 1, active_canteens: 1 } });
  fakeDb.rpcHandlers.super_admin_delete_canteen_counts = () => ({ data: { canteen: { id: 'can2', name: 'Kochi Canteen', login_id: null, archived: true }, counts: {}, members_active: 3, members_deleted: 0, admins: 1, auth_users_to_remove: 3, blockers: [], can_delete: true } });
  const invokes: any[] = [];
  fakeDb.functionHandlers['manage-canteen-login'] = (body: any) => { invokes.push(body); return { data: { ok: true, auth_users_deleted: 3, auth_users_failed: [] } }; };
  const { host } = await mount(createElement(M.SuperAdminDashboard));
  await tick(8);
  await click(byText(host, 'button', /^Canteens$/)); await tick(4);
  await click(byText(host, 'button', /^Details$/)); await tick(4);
  await click(host.querySelector('[data-testid="sa-delete-canteen"]')); await tick(4);
  const input = host.querySelector('input[aria-label="Confirm canteen to delete"]');
  assert.match(host.querySelector('[data-testid="sa-delete-canteen-dialog"]').textContent || '', /the canteen name Kochi Canteen/);
  await type(input, 'kochi canteen'); await tick(1);
  assert.equal((host.querySelector('[data-testid="sa-delete-confirm"]') as HTMLButtonElement).disabled, true);
  await type(input, 'Kochi Canteen'); await tick(1);
  assert.equal((host.querySelector('[data-testid="sa-delete-confirm"]') as HTMLButtonElement).disabled, false);
  await click(host.querySelector('[data-testid="sa-delete-confirm"]')); await tick(8);
  assert.deepEqual(invokes, [{ action: 'delete_canteen', canteen_id: 'can2', confirmation: 'Kochi Canteen' }]);
});

test('Super Admin: "Edit name" sits next to the Details title, warns on a duplicate, and calls rename_canteen', async () => {
  fakeDb.reset();
  auth.user = { id: 'SA1', name: 'Super Admin', role: 'admin', adminRole: 'super_admin' };
  fakeDb.db.canteens = [
    { id: 'can1', name: 'Ayurveda hospital ladies canteen', owner_id: 'placeholder-1', created_at: '2026-11-29T00:00:00Z', updated_at: '2026-11-29T00:00:00Z', archived: false, login_id: 'AH1', login_user_id: 'login-1' },
    { id: 'can2', name: 'Kochi', owner_id: 'o2', created_at: '2026-10-29T00:00:00Z', updated_at: '2026-10-29T00:00:00Z', archived: false },
  ];
  fakeDb.db.profiles = [];
  fakeDb.rpcHandlers.super_admin_platform_stats = () => ({ data: { total_canteens: 2, active_canteens: 2 } });
  const invokes: any[] = [];
  fakeDb.functionHandlers['manage-canteen-login'] = (body: any) => {
    invokes.push(body);
    if (body.action === 'rename_canteen') {
      const row = fakeDb.db.canteens.find((c: any) => c.id === body.canteen_id);
      if (row) row.name = body.name;
      return { data: { ok: true, canteen_id: body.canteen_id, name: body.name } };
    }
    return { data: { ok: true } };
  };
  const { host } = await mount(createElement(M.SuperAdminDashboard));
  await tick(8);
  await click(byText(host, 'button', /^Canteens$/));
  await tick(4);
  assert.equal(host.querySelector('[data-testid="sa-rename-canteen"]'), null); // only inside Details
  await click(byText(host, 'button', /^Details$/));
  await tick(4);
  const btn = host.querySelector('[data-testid="sa-rename-canteen"]');
  assert.ok(btn); assert.match(btn.textContent || '', /Edit name/);
  assert.equal((btn.previousElementSibling as HTMLElement | null)?.tagName, 'H3');
  await click(btn); await tick(2);
  const dlg = host.querySelector('[data-testid="sa-rename-canteen-dialog"]');
  assert.ok(dlg);
  const input = dlg.querySelector('input[aria-label="Canteen name"]');
  assert.ok(input);
  await type(input, 'Kochi'); await tick(1);
  assert.match(dlg.textContent || '', /already called/);
  assert.equal((host.querySelector('[data-testid="sa-rename-save"]') as HTMLButtonElement).disabled, false);
  await type(input, 'Ayurveda Hospital Ladies Canteen'); await tick(1);
  await click(host.querySelector('[data-testid="sa-rename-save"]')); await tick(8);
  assert.deepEqual(invokes, [{ action: 'rename_canteen', canteen_id: 'can1', name: 'Ayurveda Hospital Ladies Canteen' }]);
  assert.equal(host.querySelector('[data-testid="sa-rename-canteen-dialog"]'), null);
  assert.match(host.textContent || '', /Ayurveda Hospital Ladies Canteen/);
});

const paymentMonthLabel = (year: number, month: number) =>
  new Date(year, month - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });

test('Admin Home Payment checks: multi-month, single month, and zero pending', async () => {
  fakeDb.reset(); standard();
  auth.user = { id: 'A1', identityId: 'a1', name: 'Priya Nair', role: 'admin', canteenName: 'Kochi' };
  auth.perms = ['dashboard', 'payments', 'monthly_reports'];
  data.users = []; data.orders = []; data.menuItems = [];
  const all = { 'place-order': true, kitchen: true, expense: true, bills: true, payments: true };

  // Multi-month: November 2026: 1, September 2026: 2 (newest first), total 3
  fakeDb.db.monthly_bills = [
    { id: 'b-nov', employee_id: 'u1', bill_month: 11, bill_year: 2026, total: 100, published: true },
    { id: 'b-sep-a', employee_id: 'u2', bill_month: 9, bill_year: 2026, total: 80, published: true },
    { id: 'b-sep-b', employee_id: 'u3', bill_month: 9, bill_year: 2026, total: 90, published: true },
  ];
  fakeDb.db.bill_payments = [
    { id: 'p-nov', bill_id: 'b-nov', status: 'pending_verification', created_at: '2026-12-01T00:00:00Z' },
    { id: 'p-sep-1', bill_id: 'b-sep-a', status: 'pending_verification', created_at: '2026-10-01T00:00:00Z' },
    { id: 'p-sep-2', bill_id: 'b-sep-b', status: 'pending_verification', created_at: '2026-10-02T00:00:00Z' },
    { id: 'p-paid', bill_id: 'b-nov', status: 'paid', created_at: '2026-12-01T00:00:00Z' },
    { id: 'p-unpaid', bill_id: 'b-nov', status: 'unpaid', created_at: '2026-12-01T00:00:00Z' },
    { id: 'p-nr', bill_id: 'b-sep-a', status: 'not_received', created_at: '2026-10-03T00:00:00Z' },
  ];
  let r = await mount(createElement(M.AdminHome, { available: all, onAction: () => {} }));
  await tick(10);
  let card = r.host.querySelector('[data-testid="admin-home-payments"]')?.textContent || '';
  assert.match(card, /Payment checks/); assert.match(card, /3 pending/);
  const months = r.host.querySelector('[data-testid="admin-home-payment-months"]')?.textContent || '';
  const nov = paymentMonthLabel(2026, 11); const sep = paymentMonthLabel(2026, 9);
  assert.match(months, new RegExp(`${nov}\\s*1`)); assert.match(months, new RegExp(`${sep}\\s*2`));
  assert.ok(months.indexOf(nov) < months.indexOf(sep)); // newest first
  assert.ok(byText(r.host.querySelector('[data-testid="admin-home-actions"]'), 'button', /Payment checks — 3 pending/));
  assert.doesNotMatch(card, /None waiting confirmation/);
  await act(async () => r.root.unmount());

  // Single month
  fakeDb.db.monthly_bills = [{ id: 'b-nov', employee_id: 'u1', bill_month: 11, bill_year: 2026, total: 100, published: true }];
  fakeDb.db.bill_payments = [{ id: 'p-nov', bill_id: 'b-nov', status: 'pending_verification', created_at: '2026-12-01T00:00:00Z' }];
  r = await mount(createElement(M.AdminHome, { available: all, onAction: () => {} }));
  await tick(10);
  card = r.host.querySelector('[data-testid="admin-home-payments"]')?.textContent || '';
  assert.match(card, /1 pending/); assert.match(card, new RegExp(`${nov}\\s*1`));
  assert.ok(byText(r.host.querySelector('[data-testid="admin-home-actions"]'), 'button', /Payment checks — 1 pending/));
  await act(async () => r.root.unmount());

  // Zero pending
  fakeDb.db.monthly_bills = [{ id: 'b-nov', employee_id: 'u1', bill_month: 11, bill_year: 2026, total: 100, published: true }];
  fakeDb.db.bill_payments = [{ id: 'p-paid', bill_id: 'b-nov', status: 'paid', created_at: '2026-12-01T00:00:00Z' }];
  r = await mount(createElement(M.AdminHome, { available: all, onAction: () => {} }));
  await tick(10);
  card = r.host.querySelector('[data-testid="admin-home-payments"]')?.textContent || '';
  assert.match(card, /Payment checks/); assert.match(card, /None waiting confirmation/);
  assert.ok(card.includes('0'));
  assert.equal(r.host.querySelector('[data-testid="admin-home-payment-months"]'), null);
  const zeroBtn = byText(r.host.querySelector('[data-testid="admin-home-actions"]'), 'button', /Payment checks/);
  assert.ok(zeroBtn); assert.doesNotMatch(zeroBtn.textContent || '', /pending/);
});
