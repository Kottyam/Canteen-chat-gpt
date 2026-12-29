import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const QR_SRC = fs.readFileSync(new URL('../supabase/functions/qr-join-member/index.ts', import.meta.url), 'utf8');
const CREATE_EMP_SRC = fs.readFileSync(new URL('../supabase/functions/create-employee/index.ts', import.meta.url), 'utf8');
const MIGRATION_SQL = fs.readFileSync(
  new URL('../supabase/migrations/20261229211000_canteen_qr_member_join.sql', import.meta.url),
  'utf8',
);

const CANTEEN_A = 'aa000000-0000-0000-0000-000000000001';
const CANTEEN_B = 'bb000000-0000-0000-0000-000000000002';
const CANTEEN_SR = 'cc000000-0000-0000-0000-000000000003';
const ADMIN_A = 'dd000000-0000-0000-0000-000000000001';

const TOKEN_A = 'AbCdEfGhIjKlMnOpQrStUv';
const TOKEN_B = 'ZyXwVuTsRqPoNmLkJiHgFe';
const TOKEN_SR = 'SrToKeN0123456789abcde';

interface MockProfile {
  id: string;
  employee_code: string;
  sr_number: string | null;
  full_name: string;
  mobile_number: string | null;
  mobile_number_normalized: string | null;
  role: string;
  status: string;
  is_first_login: boolean;
  canteen_id: string | null;
  onboarding_completed: boolean;
  admin_role?: string | null;
}

interface MockTokenRecord {
  found: boolean;
  canteen_id?: string;
  canteen_name?: string;
  member_login_mode?: string;
  archived?: boolean;
  enabled?: boolean;
  subscription_allowed?: boolean;
}

const state = {
  tokens: {} as Record<string, MockTokenRecord>,
  profiles: [] as MockProfile[],
  authUsers: new Map<string, { id: string; email: string; payload: any }>(),
  deletedAuthIds: [] as string[],
  updatedAuthIds: [] as string[],
  listUsersCalled: false,
  rateCounts: new Map<string, number>(),
  rateLimitError: null as { message: string } | null,
  rateLimitOverrideMax: null as number | null,
  failProfileInsert: null as { code?: string; message: string } | null,
  failCreateUser: null as { message: string } | null,
  lastCreateUserPayload: null as any,
  lastProfileInsertPayload: null as any,
  nextUserSeq: 1,
};

function resetState() {
  state.tokens = {
    [TOKEN_A]: {
      found: true,
      canteen_id: CANTEEN_A,
      canteen_name: 'Sunrise Office Canteen',
      member_login_mode: 'mobile',
      archived: false,
      enabled: true,
      subscription_allowed: true,
    },
    [TOKEN_B]: {
      found: true,
      canteen_id: CANTEEN_B,
      canteen_name: 'Harbor Mess',
      member_login_mode: 'mobile',
      archived: false,
      enabled: true,
      subscription_allowed: true,
    },
    [TOKEN_SR]: {
      found: true,
      canteen_id: CANTEEN_SR,
      canteen_name: 'Legacy SR Canteen',
      member_login_mode: 'sr',
      archived: false,
      enabled: true,
      subscription_allowed: true,
    },
  };
  state.profiles = [];
  state.authUsers.clear();
  state.deletedAuthIds = [];
  state.updatedAuthIds = [];
  state.listUsersCalled = false;
  state.rateCounts.clear();
  state.rateLimitError = null;
  state.rateLimitOverrideMax = null;
  state.failProfileInsert = null;
  state.failCreateUser = null;
  state.lastCreateUserPayload = null;
  state.lastProfileInsertPayload = null;
  state.nextUserSeq = 1;
}

function makeMockAdminClient() {
  return {
    rpc: async (name: string, args: any) => {
      if (name === 'consume_canteen_join_rate_limit') {
        if (state.rateLimitError) return { data: null, error: state.rateLimitError };
        const key = String(args.p_bucket_key);
        const max = state.rateLimitOverrideMax ?? Number(args.p_max_hits);
        const next = (state.rateCounts.get(key) || 0) + 1;
        state.rateCounts.set(key, next);
        return {
          data: { allowed: next <= max, count: next, limit: max, retry_after_seconds: 120 },
          error: null,
        };
      }
      if (name === 'resolve_canteen_join_token') {
        const rec = state.tokens[String(args.p_token)];
        return { data: rec || { found: false }, error: null };
      }
      return { data: null, error: { message: 'Unknown rpc ' + name } };
    },
    auth: {
      getUser: async (jwt: string) => {
        if (jwt === 'admin-a-token') return { data: { user: { id: ADMIN_A } }, error: null };
        return { data: { user: null }, error: { message: 'Invalid token' } };
      },
      admin: {
        createUser: async (payload: any) => {
          state.lastCreateUserPayload = payload;
          if (state.failCreateUser) return { data: { user: null }, error: state.failCreateUser };
          for (const u of state.authUsers.values()) {
            if (u.email === payload.email) {
              return { data: { user: null }, error: { message: 'User already exists' } };
            }
          }
          const seq = String(state.nextUserSeq++).padStart(12, '0');
          const id = `11111111-2222-3333-4444-${seq}`;
          state.authUsers.set(id, { id, email: payload.email, payload });
          return { data: { user: { id, email: payload.email } }, error: null };
        },
        deleteUser: async (id: string) => {
          state.deletedAuthIds.push(id);
          state.authUsers.delete(id);
          return { data: {}, error: null };
        },
        updateUserById: async (id: string) => {
          state.updatedAuthIds.push(id);
          return { data: {}, error: null };
        },
        listUsers: async () => {
          state.listUsersCalled = true;
          return { data: { users: Array.from(state.authUsers.values()) }, error: null };
        },
      },
    },
    from: (table: string) => {
      const filters: Array<{ col: string; val: any }> = [];
      const builder: any = {
        select: () => builder,
        eq: (col: string, val: any) => {
          filters.push({ col, val });
          return builder;
        },
        maybeSingle: async () => {
          const rows = runSelect(table, filters);
          return { data: rows[0] ?? null, error: null };
        },
        single: async () => {
          const rows = runSelect(table, filters);
          return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'not found' } };
        },
        insert: async (row: any) => {
          state.lastProfileInsertPayload = row;
          if (state.failProfileInsert) return { data: null, error: state.failProfileInsert };
          if (table === 'profiles') {
            const norm = row.mobile_number ? String(row.mobile_number).replace(/[^0-9]/g, '').slice(-10) : null;
            const dup = state.profiles.find(
              (p) => p.status === 'active' && p.mobile_number_normalized && p.mobile_number_normalized === norm,
            );
            if (dup) return { data: null, error: { code: '23505', message: 'duplicate key value' } };
            state.profiles.push({ ...row, mobile_number_normalized: norm });
          }
          return { data: row, error: null };
        },
        then: (resolve: any, reject: any) => {
          try {
            resolve({ data: runSelect(table, filters), error: null });
          } catch (e) {
            reject(e);
          }
        },
      };
      return builder;
    },
  };
}

function runSelect(table: string, filters: Array<{ col: string; val: any }>): any[] {
  if (table === 'profiles') {
    return state.profiles.filter((row) => filters.every((f) => (row as any)[f.col] === f.val));
  }
  if (table === 'canteens') {
    const canteens = [
      { id: CANTEEN_A, owner_id: ADMIN_A, member_login_mode: 'mobile', archived: false },
      { id: CANTEEN_B, owner_id: 'other', member_login_mode: 'mobile', archived: false },
      { id: CANTEEN_SR, owner_id: 'other', member_login_mode: 'sr', archived: false },
    ];
    return canteens.filter((row) => filters.every((f) => (row as any)[f.col] === f.val));
  }
  if (table === 'admin_permissions') {
    return [];
  }
  return [];
}

async function loadHandler(src: string, tag: string): Promise<(req: Request) => Promise<Response>> {
  let captured: ((req: Request) => Promise<Response>) | null = null;
  const stubbed = src
    .replace(/^import "jsr:@supabase\/functions-js\/edge-runtime\.d\.ts";\s*$/m, '')
    .replace(/^import \{ createClient \} from "jsr:@supabase\/supabase-js@2";\s*$/m, 'const createClient = (globalThis as any).__qrCreateClient;');
  assert.notEqual(stubbed, src, `${tag}: supabase import must be stubbed`);
  const tmpFile = path.join(os.tmpdir(), `${tag}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.ts`);
  fs.writeFileSync(tmpFile, stubbed);
  (globalThis as any).Deno = {
    env: {
      get: (k: string) => ({ SUPABASE_URL: 'https://test.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'srv-key' } as any)[k],
    },
    serve: (h: (req: Request) => Promise<Response>) => {
      captured = h;
    },
  };
  (globalThis as any).__qrCreateClient = () => makeMockAdminClient();
  try {
    await import(`file://${tmpFile}`);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
  assert.ok(captured, `${tag}: Deno.serve must register a handler`);
  return captured!;
}

let qrHandler: (req: Request) => Promise<Response>;
let createEmpHandler: (req: Request) => Promise<Response>;

const req = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://test.supabase.co/functions/v1/qr-join-member', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

beforeEach(() => {
  resetState();
});

test('boot qr-join-member and create-employee handlers', async () => {
  qrHandler = await loadHandler(QR_SRC, 'qr-join-member');
  createEmpHandler = await loadHandler(CREATE_EMP_SRC, 'create-employee');
});

test('resolve returns ONLY canteen_name (no canteen_id or internal fields) and supports info alias', async () => {
  const res1 = await qrHandler(req({ action: 'resolve', token: TOKEN_A }));
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.deepEqual(body1, { canteen_name: 'Sunrise Office Canteen' });

  const res2 = await qrHandler(req({ action: 'info', token: TOKEN_B }));
  assert.equal(res2.status, 200);
  const body2 = await res2.json();
  assert.deepEqual(body2, { canteen_name: 'Harbor Mess' });
});

test('canteen isolation: each QR creates member only in its own canteen and ignores injected canteen_id/role/status/password', async () => {
  const resA = await qrHandler(req({
    action: 'join',
    token: TOKEN_A,
    full_name: 'Arun Kumar',
    mobile_number: '9876543210',
    canteen_id: CANTEEN_B,
    role: 'admin',
    admin_role: 'super_admin',
    status: 'blocked',
    password: 'hacked',
    is_first_login: false,
  }));
  assert.equal(resA.status, 200);
  assert.deepEqual(await resA.json(), { ok: true });

  const resB = await qrHandler(req({
    action: 'join',
    token: TOKEN_B,
    name: 'Meera Nair',
    mobile: '+91 98765 43211',
    canteen_id: CANTEEN_A,
  }));
  assert.equal(resB.status, 200);

  assert.equal(state.profiles.length, 2);
  assert.equal(state.profiles[0].canteen_id, CANTEEN_A);
  assert.equal(state.profiles[0].role, 'employee');
  assert.equal(state.profiles[0].status, 'active');
  assert.equal(state.profiles[0].is_first_login, true);
  assert.equal(state.profiles[1].canteen_id, CANTEEN_B);
  assert.equal(state.profiles[1].mobile_number, '9876543211');
});

test('invalid, malformed, disabled, regenerated, archived, and suspended tokens are rejected', async () => {
  // Malformed token
  assert.equal((await qrHandler(req({ action: 'resolve', token: 'short' }))).status, 404);
  assert.equal((await qrHandler(req({ action: 'resolve', token: 'bad token with spaces!' }))).status, 404);

  // Unknown token
  const unk = await qrHandler(req({ action: 'resolve', token: 'UnknownToken0123456789' }));
  assert.equal(unk.status, 404);
  assert.match((await unk.json()).error, /no longer valid/i);

  // Disabled token
  state.tokens[TOKEN_A].enabled = false;
  assert.equal((await qrHandler(req({ action: 'resolve', token: TOKEN_A }))).status, 404);
  assert.equal((await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Test', mobile_number: '9876543210' }))).status, 404);

  // Regenerated token invalidates old token
  delete state.tokens[TOKEN_A];
  const NEW_TOKEN = 'NewRotatedToken0123456';
  state.tokens[NEW_TOKEN] = {
    found: true, canteen_id: CANTEEN_A, canteen_name: 'Sunrise Office Canteen',
    member_login_mode: 'mobile', archived: false, enabled: true, subscription_allowed: true,
  };
  assert.equal((await qrHandler(req({ action: 'resolve', token: TOKEN_A }))).status, 404);
  assert.equal((await qrHandler(req({ action: 'resolve', token: NEW_TOKEN }))).status, 200);

  // Archived canteen
  state.tokens[NEW_TOKEN].archived = true;
  assert.equal((await qrHandler(req({ action: 'join', token: NEW_TOKEN, full_name: 'Test', mobile_number: '9876543210' }))).status, 404);

  // Suspended / expired subscription
  state.tokens[NEW_TOKEN].archived = false;
  state.tokens[NEW_TOKEN].subscription_allowed = false;
  assert.equal((await qrHandler(req({ action: 'join', token: NEW_TOKEN, full_name: 'Test', mobile_number: '9876543210' }))).status, 404);
});

test('SR-number canteen is rejected on both resolve and join', async () => {
  const r1 = await qrHandler(req({ action: 'resolve', token: TOKEN_SR }));
  assert.equal(r1.status, 403);
  assert.match((await r1.json()).error, /not available/i);

  const r2 = await qrHandler(req({ action: 'join', token: TOKEN_SR, full_name: 'Arun', mobile_number: '9876543210' }));
  assert.equal(r2.status, 403);
  assert.equal(state.profiles.length, 0);
});

test('validation: empty/long/control-char name, Malayalam name, invalid mobile, +91 normalization, oversized body, method', async () => {
  // Method not allowed
  const getRes = await qrHandler(new Request('https://test.supabase.co/functions/v1/qr-join-member', { method: 'GET' }));
  assert.equal(getRes.status, 405);

  // Oversized body
  const bigRes = await qrHandler(req('x'.repeat(5000)));
  assert.equal(bigRes.status, 413);

  // Empty name
  assert.equal((await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: '   ', mobile_number: '9876543210' }))).status, 400);
  // > 100 chars
  assert.equal((await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'A'.repeat(101), mobile_number: '9876543210' }))).status, 400);
  // Control char
  assert.equal((await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Arun\nAdmin', mobile_number: '9876543210' }))).status, 400);

  // Invalid mobiles
  for (const bad of ['1234567890', '5876543210', '987654321', '98765432101', 'abcdefghij']) {
    assert.equal((await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Arun', mobile_number: bad }))).status, 400, bad);
  }

  // Valid Malayalam name + +91 formatted mobile
  const okRes = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: '  അമൽ ടി  ', mobile_number: '+91-98765 43219' }));
  assert.equal(okRes.status, 200);
  assert.equal(state.profiles[0].full_name, 'അമൽ ടി');
  assert.equal(state.profiles[0].mobile_number, '9876543219');
});

test('duplicates: same canteen, other canteen, admin account, deleted member, blocked member', async () => {
  state.profiles.push(
    {
      id: 'u1', employee_code: 'MOBILE-u1', sr_number: null, full_name: 'Existing Same',
      mobile_number: '9000000001', mobile_number_normalized: '9000000001',
      role: 'employee', status: 'active', is_first_login: false, canteen_id: CANTEEN_A, onboarding_completed: true,
    },
    {
      id: 'u2', employee_code: 'MOBILE-u2', sr_number: null, full_name: 'Existing Other',
      mobile_number: '9000000002', mobile_number_normalized: '9000000002',
      role: 'employee', status: 'active', is_first_login: false, canteen_id: CANTEEN_B, onboarding_completed: true,
    },
    {
      id: 'u3', employee_code: 'ADMIN-u3', sr_number: null, full_name: 'Admin Same',
      mobile_number: '9000000003', mobile_number_normalized: '9000000003',
      role: 'admin', status: 'active', is_first_login: false, canteen_id: CANTEEN_A, onboarding_completed: true,
    },
    {
      id: 'u4', employee_code: 'MOBILE-u4', sr_number: null, full_name: 'Deleted Member',
      mobile_number: '9000000004', mobile_number_normalized: '9000000004',
      role: 'employee', status: 'deleted', is_first_login: false, canteen_id: CANTEEN_A, onboarding_completed: true,
    },
    {
      id: 'u5', employee_code: 'MOBILE-u5', sr_number: null, full_name: 'Blocked Member',
      mobile_number: '9000000005', mobile_number_normalized: '9000000005',
      role: 'employee', status: 'blocked', is_first_login: false, canteen_id: CANTEEN_A, onboarding_completed: true,
    },
  );

  // Same canteen active member -> clear "already registered ... please log in"
  const sameRes = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Dup', mobile_number: '9000000001' }));
  assert.equal(sameRes.status, 409);
  const sameMsg = (await sameRes.json()).error;
  assert.match(sameMsg, /already registered as a Member in this Canteen/i);
  assert.match(sameMsg, /log in/i);

  // Other canteen active member -> generic message (does not leak Harbor Mess)
  const otherRes = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Dup', mobile_number: '9000000002' }));
  assert.equal(otherRes.status, 409);
  const otherMsg = (await otherRes.json()).error;
  assert.match(otherMsg, /contact your canteen admin/i);
  assert.doesNotMatch(otherMsg, /Harbor Mess/i);

  // Admin mobile -> generic message
  const adminRes = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Dup', mobile_number: '9000000003' }));
  assert.equal(adminRes.status, 409);
  assert.match((await adminRes.json()).error, /contact your canteen admin/i);

  // Deleted member -> rejected with generic message, NOT restored or updated
  const delRes = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Returning', mobile_number: '9000000004' }));
  assert.equal(delRes.status, 409);
  assert.match((await delRes.json()).error, /contact your canteen admin/i);
  assert.equal(state.updatedAuthIds.length, 0);

  // Blocked member -> rejected
  const blkRes = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Blocked', mobile_number: '9000000005' }));
  assert.equal(blkRes.status, 409);
  assert.match((await blkRes.json()).error, /contact your canteen admin/i);
});

test('concurrent submissions: auth duplicate returns 409 without deleting orphans; 23505 rolls back new auth user', async () => {
  // 1) Two concurrent joins with the same mobile
  const [r1, r2] = await Promise.all([
    qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'First', mobile_number: '9888877777' })),
    qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Second', mobile_number: '9888877777' })),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(state.listUsersCalled, false, 'must never listUsers/delete orphans');

  // 2) Simulated DB 23505 race after createUser succeeded
  state.failProfileInsert = { code: '23505', message: 'duplicate key' };
  const rRace = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Race', mobile_number: '9888877778' }));
  assert.equal(rRace.status, 409);
  assert.equal(state.deletedAuthIds.length, 1, 'must roll back newly created auth user on 23505');
});

test('rollback: profile insert failure deletes only the auth user just created', async () => {
  state.authUsers.set('existing-auth-id', { id: 'existing-auth-id', email: '9111111111@gocanteen.local', payload: {} });
  state.failProfileInsert = { message: 'db write failed' };
  const res = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Rollback Test', mobile_number: '9222222222' }));
  assert.equal(res.status, 400);
  assert.equal(state.deletedAuthIds.length, 1);
  assert.notEqual(state.deletedAuthIds[0], 'existing-auth-id');
  assert.ok(state.authUsers.has('existing-auth-id'), 'existing auth users must stay untouched');
});

test('rate limit: allows below threshold, returns 429 above threshold, fails closed (503) if limiter errors', async () => {
  state.rateLimitOverrideMax = 2;
  assert.equal((await qrHandler(req({ action: 'resolve', token: TOKEN_A }))).status, 200);
  assert.equal((await qrHandler(req({ action: 'resolve', token: TOKEN_A }))).status, 200);
  const limited = await qrHandler(req({ action: 'resolve', token: TOKEN_A }));
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get('Retry-After'));

  // Limiter unavailable -> fail closed with 503
  state.rateLimitError = { message: 'connection refused' };
  const closed = await qrHandler(req({ action: 'join', token: TOKEN_A, full_name: 'Test', mobile_number: '9876543210' }));
  assert.equal(closed.status, 503);
  assert.equal(state.profiles.length, 0);
});

test('parity: qr-join-member produces the exact same auth user and profile payload as create-employee', async () => {
  // Seed admin profile for create-employee call
  state.profiles.push({
    id: ADMIN_A,
    employee_code: 'ADMIN-1',
    sr_number: null,
    full_name: 'Owner Admin',
    mobile_number: '9000000099',
    mobile_number_normalized: '9000000099',
    role: 'admin',
    status: 'active',
    is_first_login: false,
    canteen_id: CANTEEN_A,
    onboarding_completed: true,
    admin_role: 'owner',
  });

  // 1) Admin creates member via create-employee
  const empRes = await createEmpHandler(new Request('https://test.supabase.co/functions/v1/create-employee', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer admin-a-token' },
    body: JSON.stringify({ action: 'create', full_name: 'Parity Member', mobile_number: '9777766661' }),
  }));
  assert.equal(empRes.status, 200);
  const empAuthPayload = structuredClone(state.lastCreateUserPayload);
  const empProfilePayload = structuredClone(state.lastProfileInsertPayload);

  // 2) Public member joins via qr-join-member
  const qrRes = await qrHandler(req({
    action: 'join',
    token: TOKEN_A,
    full_name: 'Parity Member',
    mobile_number: '9777766662',
  }));
  assert.equal(qrRes.status, 200);
  const qrAuthPayload = structuredClone(state.lastCreateUserPayload);
  const qrProfilePayload = structuredClone(state.lastProfileInsertPayload);

  // Compare auth payloads (ignoring the distinct mobile digits)
  assert.deepEqual(
    { ...qrAuthPayload, email: 'X@gocanteen.local', password: 'X', user_metadata: { ...qrAuthPayload.user_metadata, mobile_number: 'X' } },
    { ...empAuthPayload, email: 'X@gocanteen.local', password: 'X', user_metadata: { ...empAuthPayload.user_metadata, mobile_number: 'X' } },
  );

  // Compare profile payloads (exact same keys and conventions)
  assert.deepEqual(Object.keys(qrProfilePayload).sort(), Object.keys(empProfilePayload).sort());
  assert.match(qrProfilePayload.employee_code, /^MOBILE-[0-9a-f]{32}$/i);
  assert.match(empProfilePayload.employee_code, /^MOBILE-[0-9a-f]{32}$/i);
  assert.deepEqual(
    { ...qrProfilePayload, id: 'ID', employee_code: 'CODE', mobile_number: 'MOB' },
    { ...empProfilePayload, id: 'ID', employee_code: 'CODE', mobile_number: 'MOB' },
  );
});

test('migration SQL security & admin RPC authorization contracts', () => {
  // Private tables with RLS enabled and zero anon/authenticated access
  assert.match(MIGRATION_SQL, /create table if not exists gocanteen_private.canteen_join_links/i);
  assert.ok(MIGRATION_SQL.includes("canteen_id uuid primary key references public.canteens(id) on delete cascade"));
  assert.match(MIGRATION_SQL, /alter table gocanteen_private.canteen_join_links enable row level security/i);
  assert.match(MIGRATION_SQL, /revoke all on table gocanteen_private.canteen_join_links from public, anon, authenticated/i);
  assert.match(MIGRATION_SQL, /alter table gocanteen_private.canteen_join_rate_limits enable row level security/i);
  assert.match(MIGRATION_SQL, /revoke all on table gocanteen_private.canteen_join_rate_limits from public, anon, authenticated/i);

  // 128-bit URL-safe token via extensions.gen_random_bytes(16)
  assert.ok(MIGRATION_SQL.includes("extensions.gen_random_bytes(16)"));

  // Admin auth matches create-employee: auth.uid(), role='admin', status='active', not archived, owner_id OR members permission
  assert.ok(MIGRATION_SQL.includes("v_uid uuid := auth.uid()"));
  assert.match(MIGRATION_SQL, /p.role = 'admin'/i);
  assert.match(MIGRATION_SQL, /p.status = 'active'/i);
  assert.match(MIGRATION_SQL, /c.owner_id = v_uid/i);
  assert.match(MIGRATION_SQL, /ap.permission = 'members'/i);
  assert.match(MIGRATION_SQL, /ap.enabled = true/i);

  // SR canteen guard in admin RPCs
  assert.ok(MIGRATION_SQL.includes("coalesce(v_login_mode, 'sr') <> 'mobile'"));

  // Grants: authenticated on admin RPCs only; service_role on resolve & rate-limit RPCs only
  for (const fn of [
    'public.get_or_create_canteen_join_link()',
    'public.regenerate_canteen_join_link()',
    'public.set_canteen_join_link_enabled(boolean)',
  ]) {
    assert.ok(MIGRATION_SQL.includes(`revoke all on function ${fn} from public, anon, authenticated;`), `revoke ${fn}`);
    assert.ok(MIGRATION_SQL.includes(`grant execute on function ${fn} to authenticated;`), `grant ${fn}`);
  }
  for (const fn of [
    'public.resolve_canteen_join_token(text)',
    'public.consume_canteen_join_rate_limit(text, integer, integer)',
  ]) {
    assert.ok(MIGRATION_SQL.includes(`revoke all on function ${fn} from public, anon, authenticated;`), `revoke ${fn}`);
    assert.ok(MIGRATION_SQL.includes(`grant execute on function ${fn} to service_role;`), `grant ${fn}`);
  }

  // Every function sets search_path = ''
  const fnCount = (MIGRATION_SQL.match(/create or replace function /gi) || []).length;
  const searchPathCount = (MIGRATION_SQL.match(/set search_path = ''/gi) || []).length;
  assert.equal(fnCount, 7);
  assert.equal(searchPathCount, fnCount);
});
