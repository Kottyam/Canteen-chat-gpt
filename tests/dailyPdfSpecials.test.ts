import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { Order, User, Prices } from '../types.ts';
import type { DailyPdfOptions } from '../utils/pdfLegacy.ts';

const outDir = new URL('../node_modules/.cache/gc-daily-pdf/', import.meta.url).pathname;
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'pdfLegacy.mjs');
buildSync({
  entryPoints: [new URL('../utils/pdfLegacy.ts', import.meta.url).pathname],
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
  external: ['jspdf', '@capacitor/filesystem', '@capacitor/share', '@capacitor/core'],
});
const {
  buildDailySpecialSections,
  buildDailyPdf,
  downloadDailyPdf,
  downloadMonthlyPdf,
  guestSpecialLabel,
  fixedSpecialExtraLabel,
} = await import(pathToFileURL(out).href);

const date = '2026-12-02';
const prices: Prices = { morningTea: 8, lunchMeals: 40, lunchEgg: 10, lunchFishMeat: 25, eveningTea: 8 };

const user = (over: Partial<User> & { id: string; name: string }): User => ({
  role: 'employee',
  identityId: over.id,
  canteenName: 'Kochi',
  ...over,
} as User);

const order = (over: Partial<Order> & { id: string; employeeId: string }): Order => ({
  date,
  status: 'active',
  items: {},
  itemNames: {},
  ...over,
} as Order);

function collectPdfText(run: () => any): { texts: string[]; pages: number; pdf: Buffer } {
  const doc = run();
  const pdf = Buffer.from(doc.output('arraybuffer'));
  const dir = mkdtempSync(path.join(tmpdir(), 'gc-daily-pdf-'));
  const file = path.join(dir, 'out.pdf');
  writeFileSync(file, pdf);
  try {
    const raw = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
    const pages = (raw.match(/\f/g) || []).length || (doc.getNumberOfPages?.() ?? 1);
    const texts = raw.split(/\s+/).filter(Boolean);
    // Keep both token list and full layout text for assertions
    return { texts, pages: doc.getNumberOfPages?.() ?? pages, pdf, layout: raw } as any;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('guestSpecialLabel uses the guest name when present, otherwise Guest of <member>', () => {
  assert.equal(guestSpecialLabel('Amal', null), 'Guest of Amal');
  assert.equal(guestSpecialLabel('Amal', '  '), 'Guest of Amal');
  assert.equal(guestSpecialLabel('Amal', 'Ravi'), 'Ravi');
});

test('fixedSpecialExtraLabel matches Daily PDF Rs. money style', () => {
  assert.equal(fixedSpecialExtraLabel(10000), 'Rs.100.00 extra');
  assert.equal(fixedSpecialExtraLabel(0), 'Rs.0.00 extra');
});

test('buildDailySpecialSections groups Shared cost and Fixed price by item, with names only', () => {
  const users = [
    user({ id: 'a1', name: 'Amal' }),
    user({ id: 'v1', name: 'Vyas' }),
    user({ id: 's1', name: 'Sandhya S S' }),
    user({ id: 'n1', name: 'Anil', status: 'deleted' as any }),
  ];
  const orders: Order[] = [
    order({
      id: 'o1', employeeId: 'a1', memberIdentityId: 'a1',
      items: { mutton: true, beef: true },
      itemNames: { mutton: 'Mutton', beef: 'Beef' },
      itemQuantities: { mutton: 2, beef: 1 },
      guestItems: { mutton: true },
      guestItemNames: { mutton: 'Mutton' },
      guestName: '',
    }),
    order({
      id: 'o2', employeeId: 'v1', memberIdentityId: 'v1',
      items: { mutton: true },
      itemNames: { mutton: 'Mutton' },
    }),
    order({
      id: 'o3', employeeId: 's1', memberIdentityId: 's1',
      items: { beef: true },
      itemNames: { beef: 'Beef' },
    }),
    order({
      id: 'o4', employeeId: 'n1', memberIdentityId: 'n1',
      items: { beef: true },
      itemNames: { beef: 'Beef' },
      memberNameSnapshot: 'Anil',
      memberDeleted: true,
    }),
  ];
  const snapshots = {
    o1: { member: { mutton: { mode: 'shared' as const }, beef: { mode: 'shared' as const } }, guest: { mutton: { mode: 'shared' as const } } },
    o2: { member: { mutton: { mode: 'shared' as const } }, guest: {} },
    o3: { member: { beef: { mode: 'fixed' as const, pricePaise: 10000 } }, guest: {} },
    o4: { member: { beef: { mode: 'fixed' as const, pricePaise: 10000 } }, guest: {} },
  };
  const sections = buildDailySpecialSections(date, users, orders, snapshots);
  assert.deepEqual(sections.map(s => s.mode), ['shared', 'fixed']);
  assert.equal(sections[0].label, 'Shared cost');
  assert.equal(sections[1].label, 'Fixed price');
  const mutton = sections[0].items.find(i => i.name === 'Mutton');
  const sharedBeef = sections[0].items.find(i => i.name === 'Beef');
  const fixedBeef = sections[1].items.find(i => i.name === 'Beef');
  assert.ok(mutton && sharedBeef && fixedBeef);
  assert.equal(mutton.extra, null);
  assert.deepEqual(mutton.diners.map(d => d.name), ['Amal', 'Guest of Amal', 'Vyas']);
  assert.deepEqual(sharedBeef.diners.map(d => d.name), ['Amal']);
  assert.equal(fixedBeef.extra, 'Rs.100.00 extra');
  assert.deepEqual(fixedBeef.diners.map(d => d.name), ['Sandhya S S', 'Deleted Member — Anil']);
  const blob = JSON.stringify(sections);
  assert.doesNotMatch(blob, /portion/i);
  assert.doesNotMatch(blob, /×/);
  assert.ok(!sections[0].items[0].diners[0].hasOwnProperty('qty'));
});

test('buildDailySpecialSections omits cancelled, other dates, missing snapshots, and empty results', () => {
  const users = [user({ id: 'a1', name: 'Amal' })];
  const cancelled = order({
    id: 'c1', employeeId: 'a1', status: 'cancelled',
    items: { beef: true }, itemNames: { beef: 'Beef' },
  });
  const otherDay = order({
    id: 'd1', employeeId: 'a1', date: '2026-12-01',
    items: { beef: true }, itemNames: { beef: 'Beef' },
  });
  const active = order({
    id: 'a1o', employeeId: 'a1',
    items: { meals: true }, itemNames: { meals: 'Meals' },
  });
  assert.deepEqual(buildDailySpecialSections(date, users, [cancelled], { c1: { member: { beef: { mode: 'shared' } }, guest: {} } }), []);
  assert.deepEqual(buildDailySpecialSections(date, users, [otherDay], { d1: { member: { beef: { mode: 'shared' } }, guest: {} } }), []);
  assert.deepEqual(buildDailySpecialSections(date, users, [active], { a1o: { member: {}, guest: {} } }), []);
  assert.deepEqual(buildDailySpecialSections(date, users, [active], undefined), []);
  assert.deepEqual(buildDailySpecialSections(date, users, [], {}), []);
});

test('buildDailySpecialSections dedupes the same member on the same item and uses a provided guest name', () => {
  const users = [user({ id: 'a1', name: 'Amal' })];
  const orders = [
    order({ id: 'o1', employeeId: 'a1', items: { fish_fry: true }, itemNames: { fish_fry: 'Fish fry' } }),
    order({ id: 'o2', employeeId: 'a1', items: { fish_fry: true }, itemNames: { fish_fry: 'Fish fry' }, guestItems: { fish_fry: true }, guestItemNames: { fish_fry: 'Fish fry' }, guestName: 'Maya' }),
  ];
  const snapshots = {
    o1: { member: { fish_fry: { mode: 'shared' as const } }, guest: {} },
    o2: { member: { fish_fry: { mode: 'shared' as const } }, guest: { fish_fry: { mode: 'shared' as const } } },
  };
  const sections = buildDailySpecialSections(date, users, orders, snapshots);
  assert.deepEqual(sections[0].items[0].diners.map(d => d.name), ['Amal', 'Maya']);
});

test('buildDailyPdf: Standard / non-pooling omits SPECIAL ORDERS even if snapshots are passed', async () => {
  const users = [user({ id: 'a1', name: 'Amal' })];
  const orders = [order({
    id: 'o1', employeeId: 'a1',
    items: { beef: true, chappathi_curry: true },
    itemNames: { beef: 'Beef', chappathi_curry: 'Chappathi curry' },
    itemPrices: { beef: 0, chappathi_curry: 0 },
  })];
  const snapshots = { o1: { member: { beef: { mode: 'shared' as const } }, guest: {} } };
  const { layout } = collectPdfText(() => buildDailyPdf(date, users, orders, prices, [], { specialSnapshots: snapshots } as DailyPdfOptions, '02/12/2026, 8:40:00 pm')) as any;
  assert.match(layout, /DAILY ORDER REPORT|DAILY SUMMARY/);
  assert.match(layout, /Beef/);
  assert.doesNotMatch(layout, /SPECIAL ORDERS/);
  assert.doesNotMatch(layout, /Shared cost/);
});

test('buildDailyPdf: pooling last page lists boxed specials without portions or quantity', async () => {
  const users = [
    user({ id: 'a1', name: 'Amal' }),
    user({ id: 'v1', name: 'Vyas' }),
    user({ id: 's1', name: 'Sandhya S S' }),
    user({ id: 'n1', name: 'Anil', status: 'deleted' as any }),
  ];
  const orders: Order[] = [
    order({
      id: 'o1', employeeId: 'a1', memberIdentityId: 'a1',
      items: { mutton: true, beef: true, meals: true },
      itemNames: { mutton: 'Mutton', beef: 'Beef', meals: 'Meals' },
      itemQuantities: { mutton: 2, beef: 1, meals: 1 },
      itemPrices: { mutton: 0, beef: 0, meals: 0 },
      guestItems: { mutton: true },
      guestItemNames: { mutton: 'Mutton' },
      guestItemQuantities: { mutton: 3 },
    }),
    order({
      id: 'o2', employeeId: 'v1', memberIdentityId: 'v1',
      items: { mutton: true }, itemNames: { mutton: 'Mutton' }, itemPrices: { mutton: 0 },
    }),
    order({
      id: 'o3', employeeId: 's1', memberIdentityId: 's1',
      items: { beef: true }, itemNames: { beef: 'Beef' }, itemPrices: { beef: 0 },
    }),
    order({
      id: 'o4', employeeId: 'n1', memberIdentityId: 'n1',
      items: { beef: true }, itemNames: { beef: 'Beef' }, itemPrices: { beef: 0 },
      memberNameSnapshot: 'Anil', memberDeleted: true,
    }),
  ];
  const snapshots = {
    o1: { member: { mutton: { mode: 'shared' as const }, beef: { mode: 'shared' as const } }, guest: { mutton: { mode: 'shared' as const } } },
    o2: { member: { mutton: { mode: 'shared' as const } }, guest: {} },
    o3: { member: { beef: { mode: 'fixed' as const, pricePaise: 10000 } }, guest: {} },
    o4: { member: { beef: { mode: 'fixed' as const, pricePaise: 10000 } }, guest: {} },
  };
  const { layout, pages } = collectPdfText(() => buildDailyPdf(date, users, orders, prices, [], { pooling: true, specialSnapshots: snapshots }, '02/12/2026, 8:40:00 pm')) as any;
  assert.ok(pages >= 2, `expected a summary/specials last page, got ${pages}`);
  assert.match(layout, /SPECIAL ORDERS/);
  assert.match(layout, /Shared cost/);
  assert.match(layout, /Fixed price/);
  assert.match(layout, /Mutton/);
  assert.match(layout, /Amal/);
  assert.match(layout, /Guest of Amal/);
  assert.match(layout, /Vyas/);
  assert.match(layout, /Rs\.100\.00 extra/);
  assert.match(layout, /Sandhya S S/);
  assert.match(layout, /Deleted Member — Anil/);
  assert.doesNotMatch(layout, /portion/i);
  assert.doesNotMatch(layout, /×\s*\d/);
  assert.match(layout, /DAILY ORDER REPORT/);
  assert.match(layout, /DAILY SUMMARY/);
});

test('downloadDailyPdf still accepts the original 5-argument call; downloadMonthlyPdf is unchanged', () => {
  assert.equal(typeof downloadDailyPdf, 'function');
  assert.equal(typeof downloadMonthlyPdf, 'function');
  assert.equal(downloadDailyPdf.length, 4); // date, users, orders, prices; later args optional
  assert.equal(downloadMonthlyPdf.length, 5); // month, year, users, orders, prices; later args optional — same as before
});
