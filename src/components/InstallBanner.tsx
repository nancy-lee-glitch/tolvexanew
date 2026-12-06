import React, { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { useBrand } from '../utils/brand.ts';

export function ShareIconPicture() {
  return (
    <svg
      aria-hidden="true"
      className="w-10 h-10 shrink-0 rounded-xl bg-slate-900 border border-slate-700 p-2 text-sky-400"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        d="M12 3v12m0-12l-4 4m4-4l4 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7"
      />
    </svg>
  );
}

export function AddToHomeIconPicture() {
  return (
    <svg
      aria-hidden="true"
      className="w-10 h-10 shrink-0 rounded-xl bg-slate-900 border border-slate-700 p-2 text-emerald-400"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" strokeWidth="2" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v8m-4-4h8" />
    </svg>
  );
}

export function ChromeMenuIconPicture() {
  return (
    <svg
      aria-hidden="true"
      className="w-10 h-10 shrink-0 rounded-xl bg-slate-900 border border-slate-700 p-2 text-slate-200"
      viewBox="0 0 24 24"
      fill="currentColor"
    >
      <circle cx="12" cy="5.5" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="12" cy="18.5" r="1.75" />
    </svg>
  );
}

export function InstallAppIconPicture() {
  return (
    <svg
      aria-hidden="true"
      className="w-10 h-10 shrink-0 rounded-xl bg-slate-900 border border-slate-700 p-2 text-emerald-400"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        d="M12 4v10m0 0l-3.5-3.5M12 14l3.5-3.5M5 17v2a1 1 0 001 1h12a1 1 0 001-1v-2"
      />
    </svg>
  );
}

export function IOSTwoStepGuide({
  onClose,
}: {
  onClose: () => void;
}) {
  const { siteName } = useBrand();
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ios-install-guide-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/85 backdrop-blur-sm p-3 sm:p-4"
    >
      <div className="w-full max-w-sm rounded-2xl bg-slate-900 border border-slate-800 p-5 shadow-2xl text-white space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h2 id="ios-install-guide-title" className="text-base font-bold text-white">
            Install {siteName} on iPhone / iPad
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install guide"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
          >
            ✕
          </button>
        </div>

        <ol className="space-y-3 text-sm text-slate-200">
          <li className="flex items-center gap-3 bg-slate-950 border border-slate-800 rounded-xl p-3">
            <ShareIconPicture />
            <div>
              <div className="font-bold text-white">1. Tap Share</div>
              <p className="text-sm text-slate-400 leading-snug">
                Tap the Share button at the bottom of Safari.
              </p>
            </div>
          </li>

          <li className="flex items-center gap-3 bg-slate-950 border border-slate-800 rounded-xl p-3">
            <AddToHomeIconPicture />
            <div>
              <div className="font-bold text-white">2. Add to Home Screen</div>
              <p className="text-sm text-slate-400 leading-snug">
                Scroll down and tap &ldquo;Add to Home Screen&rdquo;, then tap Add.
              </p>
            </div>
          </li>
        </ol>

        <button
          type="button"
          onClick={onClose}
          className="w-full min-h-[44px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-bold transition cursor-pointer"
        >
          Done
        </button>
      </div>
    </div>
  );
}

export function InstallBanner({
  onOpenInstallPage,
}: {
  onOpenInstallPage?: () => void;
}) {
  const { isBannerVisible, bannerVariant, install, dismissBanner } = usePWAInstall();
  const { siteName } = useBrand();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (!isBannerVisible) return null;

  return (
    <>
      <aside
        aria-label={`Install ${siteName} App`}
        data-testid="pwa-install-banner"
        className="w-full bg-slate-900/95 border-b border-emerald-500/30 px-3 sm:px-6 py-2.5"
      >
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-white leading-snug">
              {bannerVariant === 'ios-safari'
                ? `Install ${siteName} on your Home Screen`
                : `Install ${siteName} for faster launch`}
            </p>
            <p className="text-sm text-slate-400 leading-snug">
              {bannerVariant === 'ios-safari'
                ? '2 quick steps: tap Share, then Add to Home Screen.'
                : 'Opens full-screen like a standalone app.'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {bannerVariant === 'android-chrome' ? (
              <button
                type="button"
                data-testid="install-banner-cta"
                onClick={install}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-bold transition cursor-pointer"
              >
                Install app
              </button>
            ) : (
              <button
                type="button"
                data-testid="install-banner-ios-cta"
                onClick={() => setShowIOSGuide(true)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-bold transition cursor-pointer"
              >
                2-step guide
              </button>
            )}

            {onOpenInstallPage && (
              <button
                type="button"
                onClick={onOpenInstallPage}
                className="hidden sm:inline-flex items-center min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-200 hover:text-white text-sm font-medium transition cursor-pointer"
              >
                Details
              </button>
            )}

            <button
              type="button"
              data-testid="install-banner-dismiss"
              onClick={dismissBanner}
              aria-label="Dismiss install prompt for 30 days"
              className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 hover:text-white text-sm transition cursor-pointer"
            >
              Not now
            </button>
          </div>
        </div>
      </aside>

      {showIOSGuide && <IOSTwoStepGuide onClose={() => setShowIOSGuide(false)} />}
    </>
  );
}
