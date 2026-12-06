import React from 'react';
import { useBrand } from '../utils/brand.ts';

interface NotFoundPageProps {
  requestedPath?: string;
  onGoHome: () => void;
  onOpenBriefing: () => void;
  onOpenResults: () => void;
}

export function NotFoundPage({
  requestedPath,
  onGoHome,
  onOpenBriefing,
  onOpenResults,
}: NotFoundPageProps) {
  const { siteName } = useBrand();

  return (
    <section
      aria-labelledby="not-found-title"
      data-testid="not-found-page"
      className="max-w-2xl mx-auto py-10 sm:py-16 px-4 text-center space-y-6"
    >
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-10 space-y-5 shadow-2xl">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-300 font-mono text-sm font-bold">
          <span>⚠</span>
          <span>404 — Page Not Found</span>
        </div>

        <h1 id="not-found-title" className="type-h1 text-white tracking-tight">
          We could not find that page
        </h1>

        <p className="type-body text-slate-300 max-w-lg mx-auto">
          {requestedPath ? (
            <>
              Nothing lives at <code className="text-emerald-300 bg-slate-950 px-2 py-0.5 rounded">{requestedPath}</code> on {siteName}.
            </>
          ) : (
            <>The link you followed may have moved or is not a page on {siteName}.</>
          )}
        </p>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={onOpenBriefing}
            className="w-full sm:w-auto min-h-[44px] px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm font-mono transition cursor-pointer"
          >
            Open Market Briefing →
          </button>
          <button
            type="button"
            onClick={onGoHome}
            className="w-full sm:w-auto min-h-[44px] px-5 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold text-sm font-mono transition cursor-pointer"
          >
            Back to Home
          </button>
          <button
            type="button"
            onClick={onOpenResults}
            className="w-full sm:w-auto min-h-[44px] px-5 py-3 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-semibold text-sm font-mono transition cursor-pointer"
          >
            View /results
          </button>
        </div>
      </div>
    </section>
  );
}
