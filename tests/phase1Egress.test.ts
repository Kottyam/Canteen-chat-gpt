// Phase 1 PR 2: realtime reload debounce (1s trailing, 3s max wait) + member polling intervals raised to 60s.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..');
const out = path.join(here, '../node_modules/.cache/gc-phase1-egress/entry.mjs');
const fakes: Record<string, string> = { supabase: 'fakeSupabase.ts', 'context/AuthContext': 'fakeAuth.tsx' };
await build({
  entryPoints: [path.join(here, 'phase1Egress.entry.tsx')], bundle: true, format: 'esm', platform: 'node', outfile: out, jsx: 'automatic',
  define: { 'import.meta.env': '{}' }, logLevel: 'silent', external: ['react', 'react-dom', 'react-dom/*', '@capacitor/*', '@supabase/supabase-js'],
  plugins: [{ name: 'fakes', setup(b) {
    b.onResolve({ filter: /^\.\.?\// }, a => {
      if (a.importer.includes(`${path.sep}tests${path.sep}phase1Egress${path.sep}`)) return undefined;
      const rel = path.relative(root, path.resolve(a.resolveDir, a.path));
      return fakes[rel] ? { path: path.join(here, 'phase1Egress', fakes[rel]) } : undefined;
    });
  } }],
});
const win = new Window({ url: 'http://localhost/' });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'localStorage', 'sessionStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  try { (globalThis as any)[k] = (win as any)[k] ?? (k === 'window' ? win : undefined); } catch { /* read-only global */ }
}
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const M = await import(pathToFileURL(out).href);
const { DataProvider, handlers, calls, unsubscribed, resetFake, act, createElement, createRoot } = M;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const settle = async (ms: number) => { await act(async () => { await sleep(ms); }); };
const mounted: any[] = [];
afterEach(async () => { for (const r of mounted.splice(0)) await act(async () => r.unmount()); document.body.innerHTML = ''; });

async function mountProvider() {
  resetFake();
  const host = document.createElement('div'); document.body.appendChild(host);
  const r = createRoot(host); mounted.push(r);
  await act(async () => r.render(createElement(DataProvider, null, createElement('div'))));
  await settle(20);
  assert.equal(Object.keys(handlers).sort().join(','), 'daily_menu,holidays,menu_prices,orders,profiles', 'realtime handlers registered for all 5 tables');
  calls.length = 0;
  return r;
}
const emit = async (table: string) => { await act(async () => { handlers[table](); }); };
const count = (table: string) => calls.filter(c => c === table).length;
// orders refresh loads orders; profiles refresh loads profiles; menu_prices loads menu tables; holidays loads holidays.
const ordersLoads = () => count('orders');

test('debounce: a burst of realtime events across several tables triggers exactly 1 refresh per table', async () => {
  await mountProvider();
  for (let i = 0; i < 5; i++) { await emit('orders'); await emit('profiles'); await emit('holidays'); await settle(50); }
  await settle(300);
  assert.equal(calls.length, 0, 'nothing refreshes immediately (old code refreshed on every event)');
  await settle(1000);
  assert.equal(ordersLoads(), 1, 'orders refreshed once');
  // loadScopedOrders also reads profiles once, so orders + profiles refresh => 2 profiles reads (1 would mean the profiles event was dropped).
  assert.equal(count('profiles'), 2, 'profiles refreshed once (not dropped because orders changed too)');
  assert.equal(count('holidays'), 1, 'holidays refreshed once');
  await settle(3500);
  assert.equal(ordersLoads(), 1, 'no extra refresh afterwards');
  assert.equal(count('profiles'), 2);
  assert.equal(count('holidays'), 1);
});

test('debounce: trailing 1s window restarts when another event arrives within 1s', async () => {
  await mountProvider();
  await emit('orders');
  await settle(600);
  await emit('orders');
  await settle(600);
  assert.equal(ordersLoads(), 0, 'still waiting: second event restarted the 1s debounce');
  await settle(600);
  assert.equal(ordersLoads(), 1, 'flushed 1s after the last event');
});

test('max wait: a continuous stream of events still flushes about every 3s instead of starving', async () => {
  await mountProvider();
  const start = Date.now();
  let firstFlushAt = -1;
  while (Date.now() - start < 7000) {
    await emit('orders');
    await settle(250);
    if (firstFlushAt < 0 && ordersLoads() > 0) firstFlushAt = Date.now() - start;
  }
  assert.ok(firstFlushAt > 0 && firstFlushAt <= 3600, `first flush during continuous events at ${firstFlushAt}ms (expected ~3s max wait)`);
  assert.ok(ordersLoads() >= 2, `flushed repeatedly during the stream (got ${ordersLoads()})`);
  assert.ok(ordersLoads() <= 4, `did not refresh on every event (got ${ordersLoads()})`);
});

test('unmount: pending debounced refresh is cancelled and does not run after dispose', async () => {
  const r = await mountProvider();
  await emit('orders'); await emit('profiles');
  await act(async () => r.unmount());
  mounted.splice(mounted.indexOf(r), 1);
  assert.ok(unsubscribed.length >= 1, 'channel unsubscribed on unmount');
  await settle(3500);
  assert.equal(calls.length, 0, 'no refresh after unmount');
});

test('focus/visibility reloads stay immediate (not debounced)', async () => {
  await mountProvider();
  await act(async () => { window.dispatchEvent(new (win as any).Event('focus')); });
  await settle(20);
  assert.ok(calls.length > 0, 'focus triggers an immediate hydrate');
});

// ---- Member polling intervals ----
const src = (p: string) => readFileSync(path.join(root, p), 'utf8');

test('EmployeeDashboard: window/holidays pollTimer and adjustments interval are 60s; clockTimer stays 30s', () => {
  const s = src('components/employee/EmployeeDashboard.tsx');
  assert.match(s, /const pollTimer = window\.setInterval\(\(\) => \{\s*setNowTick\(new Date\(\)\);\s*void loadWindowAndHolidays\(\);\s*\}, 60000\);/);
  assert.match(s, /const clockTimer = window\.setInterval\(\(\) => setNowTick\(new Date\(\)\), 30000\);/);
  assert.match(s, /const timer = window\.setInterval\(\(\) => void load\(\), 60000\);/);
  assert.equal((s.match(/15000/g) || []).length, 0, 'no 15s interval left');
});

test('OrderForm and GuestMealForm: refreshOrderFor interval is 60s', () => {
  for (const p of ['components/employee/OrderForm.tsx', 'components/employee/GuestMealForm.tsx']) {
    const s = src(p);
    assert.ok(s.includes('setInterval(()=>void refreshOrderFor(),60000)'), `${p} polls every 60s`);
    assert.ok(!s.includes('refreshOrderFor(),15000'), `${p} no longer polls every 15s`);
  }
});

test('OrderCalendar: refresh interval is 60s', () => {
  const s = src('components/employee/OrderCalendar.tsx');
  assert.ok(s.includes('setInterval(refresh,60000)'));
  assert.ok(!s.includes('setInterval(refresh,10000)'));
});
