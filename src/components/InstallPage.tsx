import React from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { useBrand } from '../utils/brand.ts';
import {
  AddToHomeIconPicture,
  ChromeMenuIconPicture,
  InstallAppIconPicture,
  ShareIconPicture,
} from './InstallBanner.tsx';

export interface InstallPageProps {
  onOpenBriefing: () => void;
  onBackHome: () => void;
}

export function InstallPage({ onOpenBriefing, onBackHome }: InstallPageProps) {
  const { isInstalled, isInstallable, install } = usePWAInstall();
  const { siteName } = useBrand();

  return (
    <div
      data-testid="install-page"
      className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-200"
    >
      <header className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-7 space-y-4">
        <span className="text-sm font-mono uppercase tracking-wider text-emerald-400 font-bold block">
          App Installation &middot; /install
        </span>
        <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
          Install {siteName} on your phone or computer
        </h1>
        <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
          {siteName} runs directly in your browser or as an installed web app with offline fallback support. No app store download is required.
        </p>

        {isInstalled ? (
          <div
            data-testid="install-standalone-status"
            className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-4 text-sm text-emerald-200 font-medium"
          >
            {siteName} is currently running as an installed standalone app on this device.
          </div>
        ) : isInstallable ? (
          <div className="pt-1">
            <button
              type="button"
              data-testid="install-page-prompt-btn"
              onClick={install}
              className="min-h-[48px] px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm transition cursor-pointer"
            >
              Install {siteName} App
            </button>
          </div>
        ) : null}
      </header>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* iOS Safari: 2 steps */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="border-b border-slate-800 pb-3">
            <h2 className="text-base font-bold text-white">iPhone &amp; iPad (Safari)</h2>
            <p className="text-sm text-slate-400 mt-0.5">Two steps to add {siteName} to your Home Screen</p>
          </div>

          <ol className="space-y-3 text-sm text-slate-200">
            <li className="flex items-start gap-3 bg-slate-950 border border-slate-800 rounded-xl p-3.5">
              <ShareIconPicture />
              <div className="space-y-0.5">
                <div className="font-bold text-white">Step 1: Tap Share</div>
                <p className="text-sm text-slate-400 leading-snug">
                  Tap the Share icon (square with an upward arrow) in Safari&apos;s toolbar.
                </p>
              </div>
            </li>

            <li className="flex items-start gap-3 bg-slate-950 border border-slate-800 rounded-xl p-3.5">
              <AddToHomeIconPicture />
              <div className="space-y-0.5">
                <div className="font-bold text-white">Step 2: Add to Home Screen</div>
                <p className="text-sm text-slate-400 leading-snug">
                  Scroll down, tap &ldquo;Add to Home Screen&rdquo;, and confirm &ldquo;Add&rdquo;.
                </p>
              </div>
            </li>
          </ol>
        </section>

        {/* Android Chrome / Desktop Edge & Chrome: 2 steps */}
        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="border-b border-slate-800 pb-3">
            <h2 className="text-base font-bold text-white">Android &amp; Desktop (Chrome / Edge)</h2>
            <p className="text-sm text-slate-400 mt-0.5">Two steps when using Chrome or Edge</p>
          </div>

          <ol className="space-y-3 text-sm text-slate-200">
            <li className="flex items-start gap-3 bg-slate-950 border border-slate-800 rounded-xl p-3.5">
              <ChromeMenuIconPicture />
              <div className="space-y-0.5">
                <div className="font-bold text-white">Step 1: Open Browser Menu</div>
                <p className="text-sm text-slate-400 leading-snug">
                  Tap the three-dot browser menu (⋮) or look for the install icon in the address bar.
                </p>
              </div>
            </li>

            <li className="flex items-start gap-3 bg-slate-950 border border-slate-800 rounded-xl p-3.5">
              <InstallAppIconPicture />
              <div className="space-y-0.5">
                <div className="font-bold text-white">Step 2: Tap Install App</div>
                <p className="text-sm text-slate-400 leading-snug">
                  Choose &ldquo;Install app&rdquo; or &ldquo;Add to Home screen&rdquo; and confirm.
                </p>
              </div>
            </li>
          </ol>
        </section>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onOpenBriefing}
          className="min-h-[44px] py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm transition cursor-pointer"
        >
          Open Market Briefing
        </button>
        <button
          type="button"
          onClick={onBackHome}
          className="min-h-[44px] py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold text-sm transition cursor-pointer"
        >
          Back to Overview
        </button>
      </div>
    </div>
  );
}
