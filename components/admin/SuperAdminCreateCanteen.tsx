import React, { useState } from 'react';
import { createCanteenWithLoginId } from '../../services/canteenLogin';

// Super Admin: create an ID-only canteen (no Google account). The canteen admin signs in with
// only the Canteen ID and password; members sign in with their mobile number.
const SuperAdminCreateCanteen: React.FC<{ onCreated: () => void }> = ({ onCreated }) => {
  const [name, setName] = useState('');
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await createCanteenWithLoginId(name.trim(), loginId.trim(), password);
      setMessage(`${result?.name || name.trim()} created. Canteen ID: ${result?.login_id || loginId.trim().toUpperCase()}`);
      setName('');
      setLoginId('');
      setPassword('');
      onCreated();
    } catch (err: any) {
      setError(err?.message || 'Could not create the canteen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm">
      <h3 className="font-extrabold text-gray-900">Create canteen with Canteen ID</h3>
      <p className="mt-0.5 text-xs text-gray-600">For canteens without a Google account. The admin signs in with only this ID and password.</p>
      {error && <div className="mt-3 rounded-lg bg-red-100 p-3 text-sm text-red-700">{error}</div>}
      {message && <div className="mt-3 rounded-lg bg-green-100 p-3 text-sm text-green-700">{message}</div>}
      <form className="mt-3 space-y-2" onSubmit={(e) => void submit(e)}>
        <input
          aria-label="Canteen name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={busy}
          maxLength={120}
          className="min-h-11 w-full rounded-xl border border-gray-300 bg-gray-50 px-3 py-2.5 text-gray-900"
          placeholder="Canteen name"
        />
        <input
          aria-label="Canteen ID"
          value={loginId}
          onChange={(e) => setLoginId(e.target.value.toUpperCase())}
          disabled={busy}
          maxLength={16}
          className="min-h-11 w-full rounded-xl border border-gray-300 bg-gray-50 px-3 py-2.5 font-semibold uppercase tracking-wide text-gray-900"
          placeholder="Canteen ID (e.g. SUNRISE01)"
        />
        <input
          aria-label="Initial password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          className="min-h-11 w-full rounded-xl border border-gray-300 bg-gray-50 px-3 py-2.5 text-gray-900"
          placeholder="Initial password (min 8 characters)"
        />
        <button
          type="submit"
          disabled={busy || !name.trim() || !loginId.trim() || password.length < 8}
          className="min-h-11 w-full rounded-xl bg-primary-600 px-4 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
        >
          {busy ? 'Creating…' : 'Create canteen'}
        </button>
      </form>
      <p className="mt-2 text-[11px] leading-snug text-gray-500">Members of this canteen sign in with their mobile number. A plan or trial can be assigned afterwards under Subscriptions.</p>
    </div>
  );
};

export default SuperAdminCreateCanteen;
