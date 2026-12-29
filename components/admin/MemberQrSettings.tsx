import React, { useEffect, useState } from 'react';
import {
  buildMemberJoinUrl,
  CanteenJoinLinkInfo,
  getOrCreateCanteenJoinLink,
  regenerateCanteenJoinLink,
  setCanteenJoinLinkEnabled,
} from '../../services/canteenQr';
import {
  downloadMemberQrPng,
  printMemberQrPoster,
  renderMemberQrPosterDataUrl,
} from '../../utils/memberQrPrint';

interface MemberQrSettingsProps {
  loadLink?: () => Promise<CanteenJoinLinkInfo>;
  regenerateLink?: () => Promise<CanteenJoinLinkInfo>;
  setEnabledLink?: (enabled: boolean) => Promise<CanteenJoinLinkInfo>;
  renderPoster?: (opts: { canteenName: string; joinUrl: string }) => Promise<string>;
}

const MemberQrSettings: React.FC<MemberQrSettingsProps> = ({
  loadLink = getOrCreateCanteenJoinLink,
  regenerateLink = regenerateCanteenJoinLink,
  setEnabledLink = setCanteenJoinLinkEnabled,
  renderPoster = renderMemberQrPosterDataUrl,
}) => {
  const [link, setLink] = useState<CanteenJoinLinkInfo | null>(null);
  const [posterUrl, setPosterUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'download' | 'print' | 'regenerate' | 'toggle' | null>(null);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    void loadLink()
      .then((data) => {
        if (!cancelled) setLink(data);
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || 'Unable to load Member QR code.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadLink]);

  useEffect(() => {
    let cancelled = false;
    if (!link?.supported || !link.token) {
      setPosterUrl('');
      return;
    }
    const joinUrl = buildMemberJoinUrl(link.token);
    void renderPoster({ canteenName: link.canteen_name, joinUrl })
      .then((url) => {
        if (!cancelled) setPosterUrl(url);
      })
      .catch(() => {
        if (!cancelled) setError('Unable to render QR preview right now.');
      });
    return () => {
      cancelled = true;
    };
  }, [link?.supported, link?.token, link?.canteen_name, renderPoster]);

  const handleDownload = async () => {
    if (!posterUrl || !link || busy) return;
    setBusy('download');
    setError('');
    setNotice('');
    try {
      await downloadMemberQrPng(posterUrl, link.canteen_name);
    } catch (err: any) {
      setError(err?.message || 'Could not download QR poster.');
    } finally {
      setBusy(null);
    }
  };

  const handlePrint = async () => {
    if (!posterUrl || !link || busy) return;
    setBusy('print');
    setError('');
    setNotice('');
    try {
      await printMemberQrPoster(posterUrl, link.canteen_name);
    } catch (err: any) {
      setError(err?.message || 'Could not print QR poster.');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmRegenerate = async () => {
    if (busy) return;
    setBusy('regenerate');
    setError('');
    setNotice('');
    try {
      const updated = await regenerateLink();
      setLink(updated);
      setConfirmRegenerate(false);
      setNotice('QR code regenerated. Previously printed QR codes will no longer work.');
    } catch (err: any) {
      setError(err?.message || 'Could not regenerate QR code.');
    } finally {
      setBusy(null);
    }
  };

  const handleToggleEnabled = async () => {
    if (!link || busy) return;
    setBusy('toggle');
    setError('');
    setNotice('');
    try {
      const updated = await setEnabledLink(!link.enabled);
      setLink(updated);
      setNotice(updated.enabled ? 'QR joining has been enabled.' : 'QR joining has been disabled.');
    } catch (err: any) {
      setError(err?.message || 'Could not update QR joining status.');
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-5 text-sm text-gray-600 shadow-sm">
        Loading Member QR settings…
      </div>
    );
  }

  if (error && !link) {
    return (
      <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
        {error}
      </div>
    );
  }

  if (link && !link.supported) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
        <h4 className="text-lg font-bold text-gray-900">Member QR Code</h4>
        <p className="mt-1 text-sm text-gray-600">{link.canteen_name}</p>
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-relaxed text-amber-900">
          QR joining is only available for canteens that use mobile-number login. This canteen uses SR Number login, so Member QR joining is not available.
        </div>
      </div>
    );
  }

  if (!link) return null;

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-lg font-bold text-gray-900">Member QR Code</h4>
          <p className="mt-0.5 text-sm text-gray-600">{link.canteen_name}</p>
        </div>
        {!link.enabled && (
          <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">
            QR joining disabled
          </span>
        )}
      </div>

      {error && (
        <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-3 rounded-xl border border-green-200 bg-green-50 px-3.5 py-2.5 text-sm text-green-800">
          {notice}
        </div>
      )}

      <div className="my-5 flex justify-center">
        {posterUrl ? (
          <div className="relative overflow-hidden rounded-xl border border-gray-200 shadow-sm">
            <img
              src={posterUrl}
              alt={`${link.canteen_name} Member QR Poster`}
              className={`block w-[290px] sm:w-[320px] ${link.enabled ? '' : 'opacity-45 grayscale'}`}
            />
            {!link.enabled && (
              <div className="absolute inset-0 flex items-center justify-center bg-white/60 p-4 text-center">
                <span className="rounded-lg bg-gray-900/85 px-3 py-1.5 text-xs font-semibold text-white">
                  QR joining is disabled
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex h-[410px] w-[290px] items-center justify-center rounded-xl border border-dashed border-gray-300 text-sm text-gray-500">
            Generating QR preview…
          </div>
        )}
      </div>

      <p className="text-center text-sm leading-relaxed text-gray-600">
        Members scan this code to add themselves to this canteen.
      </p>

      <div className="mt-5 grid grid-cols-2 gap-2.5">
        <button
          type="button"
          disabled={!posterUrl || Boolean(busy)}
          onClick={() => void handleDownload()}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#06690B] bg-white px-3 py-2.5 text-sm font-semibold text-[#06690B] transition hover:bg-green-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14" />
          </svg>
          {busy === 'download' ? 'Saving…' : 'Download'}
        </button>
        <button
          type="button"
          disabled={!posterUrl || Boolean(busy)}
          onClick={() => void handlePrint()}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#06690B] px-3 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#055709] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
            <path d="M6 14h12v7H6z" />
          </svg>
          {busy === 'print' ? 'Preparing…' : 'Print'}
        </button>
      </div>

      {confirmRegenerate && (
        <div role="dialog" aria-label="Confirm regenerate QR" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm font-semibold text-amber-900">Regenerate Member QR code?</p>
          <p className="mt-1 text-xs leading-relaxed text-amber-800">
            This immediately invalidates any previously printed or shared QR codes for this canteen. Existing members are not affected.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void handleConfirmRegenerate()}
              className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              {busy === 'regenerate' ? 'Regenerating…' : 'Confirm Regenerate'}
            </button>
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => setConfirmRegenerate(false)}
              className="rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="mt-4 flex items-center justify-between border-t border-gray-100 pt-3 text-xs text-gray-600">
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => setConfirmRegenerate(true)}
          className="underline underline-offset-2 hover:text-gray-900 disabled:opacity-50"
        >
          Regenerate QR
        </button>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void handleToggleEnabled()}
          className="underline underline-offset-2 hover:text-gray-900 disabled:opacity-50"
        >
          {busy === 'toggle'
            ? 'Updating…'
            : link.enabled
              ? 'Disable QR joining'
              : 'Enable QR joining'}
        </button>
      </div>
    </div>
  );
};

export default MemberQrSettings;
