import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPoolingInput } from '../supabase/functions/_shared/poolingInputs.ts';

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
