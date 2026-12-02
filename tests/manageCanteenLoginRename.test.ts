import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Loads the REAL Edge Function source with a stubbed Deno + supabase client, then calls its handler.
const SRC = fs.readFileSync(new URL('../supabase/functions/manage-canteen-login/index.ts', import.meta.url), 'utf8');
const CID = 'cb000000-0000-0000-0000-000000000000';
let handler: (req: Request) => Promise<Response>;
const state: any = { profiles: {}, canteens: {}, updates: [] as any[], updateError: null as any };

async function boot() {
  const stubbed = SRC.replace(/^import \{ createClient \} from 'https:\/\/esm\.sh\/[^']+'\s*$/m, 'const createClient = (globalThis as any).__createClient;');
  assert.notEqual(stubbed, SRC, 'import line must be stubbed');
  const file = path.join(os.tmpdir(), `mcl-rename-${process.pid}-${Date.now()}.ts`);
  fs.writeFileSync(file, stubbed);
  (globalThis as any).Deno = { env: { get: (k: string) => ({ SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k', SUPABASE_ANON_KEY: 'a' } as any)[k] }, serve: (h: any) => { handler = h; } };
  (globalThis as any).__createClient = () => ({
    auth: { getUser: async (t: string) => (t === 'bad' ? { data: { user: null }, error: { message: 'x' } } : { data: { user: { id: t } }, error: null }),
      admin: { deleteUser: async () => ({ error: null }) } },
    from: (table: string) => {
      let id: string | null = null;
      const q: any = {
        select() { return q; },
        eq(_c: string, v: string) { id = v; return q; },
        ilike() { return q; },
        maybeSingle: async () => ({ data: (table === 'profiles' ? state.profiles : state.canteens)[id!] ?? null, error: null }),
        update(payload: any) {
          return {
            eq: async (_c: string, v: string) => {
              state.updates.push({ table, id: v, payload });
              if (state.updateError) return { data: null, error: state.updateError };
              if (table === 'canteens' && state.canteens[v]) Object.assign(state.canteens[v], payload);
              return { data: null, error: null };
            },
          };
        },
      };
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  });
  await import(file);
}
const call = async (caller: string, body: any) => {
  const res = await handler(new Request('http://x', { method: 'POST', headers: { Authorization: `Bearer ${caller}` }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const reset = () => {
  state.updates = []; state.updateError = null;
  state.profiles = { SA: { id: 'SA', role: 'admin', admin_role: 'super_admin', status: 'active', canteen_id: 'CS' }, STAFF: { id: 'STAFF', role: 'admin', admin_role: 'staff_admin', status: 'active', canteen_id: CID } };
  state.canteens = { [CID]: { id: CID, name: 'Ayurveda hospital ladies canteen', login_id: 'AH1', login_user_id: 'LU', archived: false } };
};

test('rename_canteen action (real Edge Function source, stubbed Deno/supabase)', async (t) => {
  await boot();
  await t.test('only a Super Admin can call it; the name is not changed otherwise', async () => {
    reset();
    const r = await call('STAFF', { action: 'rename_canteen', canteen_id: CID, name: 'New name' });
    assert.equal(r.status, 403); assert.equal(state.updates.length, 0);
    assert.equal(state.canteens[CID].name, 'Ayurveda hospital ladies canteen');
  });
  await t.test('trims and requires 1–120 characters; malformed or missing canteens are rejected', async () => {
    reset();
    assert.equal((await call('SA', { action: 'rename_canteen', canteen_id: 'not-a-uuid', name: 'New' })).status, 400);
    assert.equal((await call('SA', { action: 'rename_canteen', canteen_id: '00000000-0000-0000-0000-000000000000', name: 'New' })).status, 404);
    const empty = await call('SA', { action: 'rename_canteen', canteen_id: CID, name: '   ' });
    assert.equal(empty.status, 400); assert.match(empty.body.error, /1 and 120/);
    const long = await call('SA', { action: 'rename_canteen', canteen_id: CID, name: 'x'.repeat(121) });
    assert.equal(long.status, 400); assert.match(long.body.error, /1 and 120/);
    assert.equal(state.updates.length, 0);
  });
  await t.test('refuses the exact reserved name GoCanteen unless this canteen already has that name', async () => {
    reset();
    const r = await call('SA', { action: 'rename_canteen', canteen_id: CID, name: 'GoCanteen' });
    assert.equal(r.status, 400); assert.match(r.body.error, /reserved/); assert.equal(state.updates.length, 0);
    const lower = await call('SA', { action: 'rename_canteen', canteen_id: CID, name: 'gocanteen' });
    assert.equal(lower.status, 200); assert.equal(lower.body.name, 'gocanteen');
    reset();
    state.canteens[CID].name = 'GoCanteen';
    const same = await call('SA', { action: 'rename_canteen', canteen_id: CID, name: 'GoCanteen' });
    assert.equal(same.status, 200); assert.equal(same.body.ok, true); assert.equal(state.updates.length, 0);
    const away = await call('SA', { action: 'rename_canteen', canteen_id: CID, name: 'Platform mess' });
    assert.equal(away.status, 200); assert.equal(away.body.name, 'Platform mess');
    assert.equal(state.canteens[CID].name, 'Platform mess');
  });
  await t.test('success: only name and updated_at are written, the value is trimmed, and a no-op leaves the row untouched', async () => {
    reset();
    const r = await call('SA', { action: 'rename_canteen', canteen_id: CID, name: '  Ayurveda Hospital Ladies Canteen  ' });
    assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.canteen_id, CID);
    assert.equal(r.body.name, 'Ayurveda Hospital Ladies Canteen');
    assert.equal(state.updates.length, 1);
    assert.equal(state.updates[0].table, 'canteens');
    assert.equal(state.updates[0].id, CID);
    assert.equal(Object.keys(state.updates[0].payload).sort().join(','), 'name,updated_at');
    assert.equal(state.updates[0].payload.name, 'Ayurveda Hospital Ladies Canteen');
    assert.match(String(state.updates[0].payload.updated_at), /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(state.canteens[CID].name, 'Ayurveda Hospital Ladies Canteen');
    assert.equal(state.canteens[CID].login_id, 'AH1');
    const noop = await call('SA', { action: 'rename_canteen', canteen_id: CID, name: 'Ayurveda Hospital Ladies Canteen' });
    assert.equal(noop.status, 200); assert.equal(state.updates.length, 1);
  });
});
