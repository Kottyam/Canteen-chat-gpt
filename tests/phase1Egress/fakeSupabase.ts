// Fake Supabase client for Phase 1 PR 2 debounce tests (no network). Records queries and realtime handlers.
const g = globalThis as any;
export const supabaseEnabled = true;
export const IS_NATIVE = false;
export const calls: string[] = (g.__gcEgressCalls ||= []);
export const handlers: Record<string, () => void> = (g.__gcEgressHandlers ||= {});
export const unsubscribed: string[] = (g.__gcEgressUnsub ||= []);
export function resetFake() { calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k]; unsubscribed.length = 0; }

function builder(table: string) {
  calls.push(table);
  const q: any = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'then') return (res: any, rej: any) => Promise.resolve({ data: [], error: null, count: 0 }).then(res, rej);
      if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: table === 'canteens' ? { member_login_mode: 'sr' } : null, error: null });
      return () => q;
    },
  });
  return q;
}
export const supabase = {
  from: (t: string) => builder(t),
  rpc: async (name: string) => name === 'current_canteen_id' ? { data: 'canteen-1', error: null } : { data: null, error: null },
  channel: (_name: string) => {
    const ch: any = {
      on: (_event: string, filter: any, cb: () => void) => { handlers[filter.table] = cb; return ch; },
      subscribe: () => ch,
      unsubscribe: async () => { unsubscribed.push(_name); return 'ok'; },
    };
    return ch;
  },
  removeChannel: async () => 'ok',
  auth: { getSession: async () => ({ data: { session: null }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
};
