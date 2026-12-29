import React, { useEffect, useState } from 'react';
import { normalizeMobileNumber } from '../../supabase';
import { resolveJoinToken, submitQrJoin } from '../../services/canteenQr';

interface JoinCanteenProps {
  token: string;
  resolveToken?: (token: string) => Promise<{ canteenName: string }>;
  submitJoin?: (input: { token: string; fullName: string; mobileNumber: string }) => Promise<{ ok: true }>;
  onGoHome?: () => void;
}

const JoinCanteen: React.FC<JoinCanteenProps> = ({
  token,
  resolveToken = resolveJoinToken,
  submitJoin = submitQrJoin,
  onGoHome,
}) => {
  const [loading, setLoading] = useState(true);
  const [canteenName, setCanteenName] = useState('');
  const [invalidMessage, setInvalidMessage] = useState('');

  const [fullName, setFullName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [formError, setFormError] = useState('');
  const [mobileInvalid, setMobileInvalid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [joined, setJoined] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setInvalidMessage('');
    setCanteenName('');
    void resolveToken(token)
      .then((res) => {
        if (!cancelled) setCanteenName(res.canteenName);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setInvalidMessage(
            err?.message || 'This QR code is no longer valid. Please contact your canteen admin.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, resolveToken]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError('');
    setMobileInvalid(false);

    const trimmedName = fullName.trim();
    if (!trimmedName || trimmedName.length > 100) {
      setFormError('Please enter your name (1 to 100 characters).');
      return;
    }

    const normalized = normalizeMobileNumber(mobileNumber);
    if (!/^[6-9][0-9]{9}$/.test(normalized)) {
      setMobileInvalid(true);
      setFormError('Please enter a valid 10-digit mobile number.');
      return;
    }

    setSubmitting(true);
    try {
      await submitJoin({ token, fullName: trimmedName, mobileNumber: normalized });
      setJoined(true);
    } catch (err: any) {
      const msg = err?.message || 'Unable to complete registration right now. Please try again.';
      setFormError(msg);
      if (/mobile/i.test(msg)) setMobileInvalid(true);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoHome = () => {
    if (onGoHome) {
      onGoHome();
      return;
    }
    window.location.replace('/');
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white px-4 py-8">
        <div className="w-full max-w-md rounded-3xl border border-gray-100 bg-white p-8 text-center shadow-[0_1px_2px_rgba(6,78,59,0.06),0_4px_16px_rgba(6,78,59,0.08)]">
          <div className="mx-auto mb-3 h-7 w-7 animate-spin rounded-full border-2 border-[#06690B] border-t-transparent" />
          <p className="text-sm font-medium text-gray-600">Loading canteen details…</p>
        </div>
      </div>
    );
  }

  if (invalidMessage) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white px-4 py-8">
        <div className="w-full max-w-md rounded-3xl border border-gray-100 bg-white p-8 text-center shadow-[0_1px_2px_rgba(6,78,59,0.06),0_4px_16px_rgba(6,78,59,0.08)]">
          <p role="alert" className="text-base font-medium leading-relaxed text-gray-800">
            {invalidMessage}
          </p>
        </div>
      </div>
    );
  }

  if (joined) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white px-4 py-8">
        <div className="w-full max-w-md rounded-3xl border border-gray-100 bg-white px-6 py-8 text-center shadow-[0_1px_2px_rgba(6,78,59,0.06),0_4px_16px_rgba(6,78,59,0.08)]">
          <h1 className="mb-7 text-center text-[27px] font-extrabold leading-snug tracking-tight text-gray-900">
            {canteenName}
          </h1>
          <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-green-50">
            <svg
              width="36"
              height="36"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#06690B"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m5 12 4.5 4.5L19 7" />
            </svg>
          </div>
          <p className="text-xl font-bold text-gray-900">You&apos;re now a member!</p>
          <p className="mt-2 text-sm text-gray-600">Your password is your mobile number.</p>
          <button
            type="button"
            onClick={handleGoHome}
            className="mt-7 flex min-h-12 w-full items-center justify-center rounded-xl bg-[#06690B] px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[#055709]"
          >
            Go to Home Page
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-white px-4 py-8">
      <div className="w-full max-w-md rounded-3xl border border-gray-100 bg-white px-6 py-8 shadow-[0_1px_2px_rgba(6,78,59,0.06),0_4px_16px_rgba(6,78,59,0.08)]">
        <h1 className="mb-7 text-center text-[27px] font-extrabold leading-snug tracking-tight text-gray-900">
          {canteenName}
        </h1>

        {formError && (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700"
          >
            {formError}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className="mb-5">
            <label htmlFor="qr-join-name" className="mb-1.5 block text-sm font-semibold text-gray-700">
              Name
            </label>
            <input
              id="qr-join-name"
              type="text"
              autoComplete="name"
              maxLength={100}
              disabled={submitting}
              placeholder="Enter your name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-xl border border-gray-300 px-3.5 py-3 text-base text-gray-900 outline-none focus:border-[#06690B] focus:ring-2 focus:ring-[#06690B]/20 disabled:bg-gray-100"
            />
          </div>

          <div className="mb-6">
            <label htmlFor="qr-join-mobile" className="mb-1.5 block text-sm font-semibold text-gray-700">
              Mobile Number
            </label>
            <input
              id="qr-join-mobile"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              disabled={submitting}
              placeholder="Enter 10-digit mobile number"
              value={mobileNumber}
              onChange={(e) => {
                setMobileNumber(e.target.value);
                if (mobileInvalid) setMobileInvalid(false);
              }}
              className={`w-full rounded-xl border px-3.5 py-3 text-base text-gray-900 outline-none focus:ring-2 disabled:bg-gray-100 ${
                mobileInvalid
                  ? 'border-red-500 focus:border-red-500 focus:ring-red-500/20'
                  : 'border-gray-300 focus:border-[#06690B] focus:ring-[#06690B]/20'
              }`}
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#06690B] px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[#055709] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting && (
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
            )}
            {submitting ? 'Adding…' : 'Add as member'}
          </button>
        </form>
      </div>
    </div>
  );
};

export default JoinCanteen;
