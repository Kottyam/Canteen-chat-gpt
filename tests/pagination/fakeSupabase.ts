// Fake Supabase client for pagination tests (no network). Emulates the 1,000-row response cap.
type Call = { table: string; select: string; filters: any[]; orders: [string, boolean][]; range: [number, number] | null; inIds: string[] | null };
const g = globalThis as any;
export const supabaseEnabled = true;
export const calls: Call[] = (g.__gcCalls ||= []);
export const tables: Record<string, any[]> = (g.__gcTables ||= {});
export const opts: any = (g.__gcOpts ||= {});
const MAX = 1000;

function run(c: Call) {
  if (c.table === 'order_items' && opts.missingPricingMode && c.select.includes('pooling_special_pricing_mode')) {
    return { data: null, error: { code: '42703', message: 'column order_items.pooling_special_pricing_mode does not exist' } };
  }
  if (c.table === 'order_items' && opts.missingFeature) return { data: null, error: { code: '42P01', message: 'relation does not exist' } };
  let rows = [...(tables[c.table] || [])];
  for (const [k, v] of c.filters) rows = rows.filter(r => r[k] === v);
  if (c.inIds) { const set = new Set(c.inIds); rows = rows.filter(r => set.has(r.order_id)); }
  if (c.orders.length) rows.sort((a, b) => { for (const [k, asc] of c.orders) { if (a[k] < b[k]) return asc ? -1 : 1; if (a[k] > b[k]) return asc ? 1 : -1; } return 0; });
  // Simulate a live insert ahead of the window: every later page starts one row early (repeats the previous page's last row).
  if (c.range) { let [f, t] = c.range; if (opts.shiftPages && f > 0 && c.table === 'orders') f -= 1; rows = rows.slice(f, t + 1); }
  if (rows.length > MAX) rows = rows.slice(0, MAX);
  return { data: rows, error: null };
}

function builder(table: string) {
  const c: Call = { table, select: '', filters: [], orders: [], range: null, inIds: null };
  calls.push(c);
  const q: any = {
    select: (s: string) => { c.select = s; return q; },
    eq: (k: string, v: any) => { c.filters.push([k, v]); return q; },
    gte: () => q, lte: () => q, is: () => q, not: () => q,
    in: (_k: string, ids: string[]) => { c.inIds = ids; return q; },
    order: (k: string, o?: { ascending?: boolean }) => { c.orders.push([k, o?.ascending !== false]); return q; },
    range: (f: number, t: number) => { c.range = [f, t]; return q; },
    maybeSingle: async () => ({ data: (tables[table] || [])[0] ?? null, error: null }),
    then: (res: any, rej: any) => Promise.resolve(run(c)).then(res, rej),
  };
  return q;
}
export const supabase = {
  from: (t: string) => builder(t),
  rpc: async (name: string) => name === 'current_canteen_id' ? { data: 'canteen-1', error: null } : { data: null, error: null },
};
