import React, { useEffect, useState } from 'react';
import { renameCanteen } from '../../services/canteenLogin';

/** Super Admin → Canteens → Details: rename the canteen (name only). */
const SuperAdminRenameCanteen: React.FC<{
  canteenId: string; canteenName: string; otherNames?: string[]; onRenamed: (name: string) => void;
}> = ({ canteenId, canteenName, otherNames = [], onRenamed }) => {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(canteenName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { if (open) { setValue(canteenName); setError(''); } }, [open, canteenName]);

  const trimmed = value.trim();
  const reserved = trimmed === 'GoCanteen' && canteenName !== 'GoCanteen';
  const duplicate = !reserved && otherNames.some((n) => n.trim().toLowerCase() === trimmed.toLowerCase());
  const unchanged = trimmed === canteenName;
  const valid = trimmed.length >= 1 && trimmed.length <= 120 && !reserved;
  const canSave = !busy && valid && !unchanged;

  const show = () => { setOpen(true); setValue(canteenName); setError(''); };
  const close = () => { if (!busy) setOpen(false); };
  const save = async () => {
    if (!canSave) return;
    setBusy(true); setError('');
    try {
      await renameCanteen(canteenId, trimmed);
      setOpen(false);
      onRenamed(trimmed);
    } catch (e: any) { setError(e?.message || 'Could not rename the canteen.'); }
    finally { setBusy(false); }
  };

  return <>
    <button type="button" data-testid="sa-rename-canteen" onClick={show} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-bold text-primary-800">
      <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>
      Edit name
    </button>
    {open && <div role="dialog" aria-modal="true" aria-label="Edit canteen name" data-testid="sa-rename-canteen-dialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
        <h3 className="text-lg font-extrabold text-gray-900">Edit canteen name</h3>
        <p className="mt-1 text-sm text-gray-700">This name is shown to members, on the Admin Home greeting, and on newly generated bills and PDFs. The Canteen ID stays the same.</p>
        {error && <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">{error}</p>}
        <label className="mt-4 block text-sm font-semibold text-gray-800">Canteen name
          <input
            aria-label="Canteen name"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            maxLength={120}
            autoComplete="off"
            disabled={busy}
            className="mt-1 min-h-11 w-full rounded-lg border border-gray-300 px-3 text-sm font-normal"
          />
        </label>
        <p className="mt-1.5 text-xs text-gray-500">{trimmed.length} / 120 characters</p>
        {reserved && <p role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-800">That name is reserved for the platform canteen.</p>}
        {duplicate && <p data-testid="sa-rename-duplicate" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-800">Another canteen is already called “{trimmed}”. You can still save, or choose a different name.</p>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} disabled={busy} className="rounded-lg border px-4 py-2 text-sm font-semibold text-gray-700">Cancel</button>
          <button type="button" data-testid="sa-rename-save" onClick={() => void save()} disabled={!canSave} className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-bold text-white shadow-sm disabled:opacity-40">{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>}
  </>;
};
export default SuperAdminRenameCanteen;
