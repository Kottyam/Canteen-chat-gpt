import React, { useState } from 'react';
import { DeleteCanteenCounts, deleteCanteenPermanently, loadDeleteCanteenCounts } from '../../services/canteenLogin';

const LABELS: Record<string, string> = {
  orders: 'Orders', order_items: 'Order items', monthly_bills: 'Monthly bills', bill_payments: 'Bill payments', payments: 'Payments',
  employee_adjustments: 'Admin-added amounts', expenses: 'Expenses', notifications: 'Notifications', weekly_menu: 'Weekly menu rows',
  daily_menu: 'Daily menu rows', menu_prices: 'Menu prices', menu_categories: 'Menu categories', admin_permissions: 'Admin permission rows',
  pooling_bill_runs: 'Pooling bill runs', pooling_bill_lines: 'Pooling bill lines', pooling_member_periods: 'Pooling member periods',
  pooling_special_items: 'Pooling special items', pooling_special_shared_costs: 'Pooling shared costs',
  canteen_billing_settings: 'Billing settings', canteen_guest_order_settings: 'Guest order settings', canteen_subscriptions: 'Subscriptions',
  subscription_payments: 'Subscription payments', member_push_installations: 'Push installations', holidays: 'Holidays', holiday_dates: 'Holiday dates',
};
const label = (k: string) => LABELS[k] || k.replace(/_/g, ' ');

/** Super Admin → Canteens → Details: permanent "Delete Canteen…" (archived canteens only). Counts come from a read-only RPC. */
const SuperAdminDeleteCanteen: React.FC<{
  canteenId: string; canteenName: string; loginId?: string | null; onDeleted: () => void;
}> = ({ canteenId, canteenName, loginId, onDeleted }) => {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<DeleteCanteenCounts | null>(null);
  const [typed, setTyped] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const expected = loginId ? loginId : canteenName;
  const matches = loginId ? typed.trim().toUpperCase() === loginId.trim().toUpperCase() : typed.trim() === canteenName;

  const show = async () => {
    setOpen(true); setTyped(''); setError(''); setInfo(null); setLoading(true);
    try { setInfo(await loadDeleteCanteenCounts(canteenId)); }
    catch (e: any) { setError(e?.message || 'Could not load what would be deleted.'); }
    finally { setLoading(false); }
  };
  const close = () => { if (!busy) setOpen(false); };
  const confirm = async () => {
    if (busy || !matches || !info?.can_delete) return;
    setBusy(true); setError('');
    try {
      const r = await deleteCanteenPermanently(canteenId, typed.trim());
      if (r?.auth_users_failed?.length) window.alert(`The canteen was deleted, but ${r.auth_users_failed.length} login account(s) could not be removed. They can no longer be used for this canteen.`);
      setOpen(false); onDeleted();
    } catch (e: any) { setError(e?.message || 'Could not delete the canteen.'); }
    finally { setBusy(false); }
  };

  const rows = info ? Object.entries(info.counts).filter(([, n]) => Number(n) > 0) : [];
  return <>
    <button type="button" data-testid="sa-delete-canteen" onClick={() => void show()} className="rounded-lg bg-red-700 px-3 py-2 text-sm font-bold text-white">Delete Canteen…</button>
    {open && <div role="dialog" aria-modal="true" aria-label="Delete Canteen" data-testid="sa-delete-canteen-dialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <h3 className="text-lg font-extrabold text-red-700">Delete {canteenName} permanently?</h3>
        <p className="mt-1 text-sm text-gray-700">This cannot be undone. Everything below is erased, including all bills, history, member names and login accounts of this canteen.</p>
        {loading && <p className="mt-3 text-sm text-gray-600">Loading…</p>}
        {error && <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">{error}</p>}
        {info && <>
          <ul className="mt-3 space-y-1 text-sm" data-testid="sa-delete-counts">
            <li className="flex justify-between"><span>Members</span><b>{info.members_active} active, {info.members_deleted} deleted</b></li>
            <li className="flex justify-between"><span>Admin / login accounts</span><b>{info.admins}</b></li>
            {rows.map(([k, n]) => <li key={k} className="flex justify-between"><span>{label(k)}</span><b>{n}</b></li>)}
            <li className="flex justify-between"><span>Sign-in accounts removed</span><b>{info.auth_users_to_remove}</b></li>
          </ul>
          {info.blockers.length > 0 && <div role="alert" data-testid="sa-delete-blockers" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-800">{info.blockers.map(b => <p key={b}>{b}</p>)}</div>}
          {info.can_delete && <label className="mt-4 block text-sm font-semibold text-gray-800">
            Type {loginId ? <>the Canteen ID <b>{expected}</b></> : <>the canteen name <b>{expected}</b></>} to confirm
            <input aria-label="Confirm canteen to delete" value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" className="mt-1 min-h-11 w-full rounded-lg border px-3 text-sm font-normal" />
          </label>}
        </>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} disabled={busy} className="rounded-lg border px-4 py-2 text-sm font-semibold text-gray-700">Cancel</button>
          <button type="button" data-testid="sa-delete-confirm" onClick={() => void confirm()} disabled={busy || !matches || !info?.can_delete} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">{busy ? 'Deleting…' : 'Delete permanently'}</button>
        </div>
      </div>
    </div>}
  </>;
};
export default SuperAdminDeleteCanteen;
