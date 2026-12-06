import React, { useState } from 'react';
import type { MarketContextSummary } from '../utils/engines/marketContext.ts';
import {
  formatBriefingShareText,
  type MarketBriefingResult,
} from '../utils/briefing.ts';
import { MarketContextPanel } from './MarketContextPanel.tsx';

export interface BriefingCardProps {
  briefing: MarketBriefingResult;
  marketContext: MarketContextSummary | null;
  isLoading?: boolean;
  feedStatus?: string;
  siteName: string;
  siteUrl?: string;
}

export function BriefingCard({
  briefing,
  marketContext,
  isLoading = false,
  feedStatus = 'LIVE',
  siteName,
  siteUrl,
}: BriefingCardProps) {
  const [showTables, setShowTables] = useState(false);
  const [copied, setCopied] = useState(false);

  const resolvedUrl =
    siteUrl ||
    (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '');

  const handleCopyBriefing = async () => {
    const shareText = formatBriefingShareText(briefing, {
      siteName,
      siteUrl: resolvedUrl,
    });
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareText);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  };

  const detailSections = briefing.sections.filter((s) => s.id !== 'headline');
  const feedUpper = String(feedStatus || 'LIVE').toUpperCase();

  return (
    <section
      id="market-briefing-card"
      data-testid="market-briefing-card"
      aria-label="Market Briefing"
      className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xl space-y-4"
    >
      {/* Card Header: Title, Spot, Updated HH:MM:SS, Copy Briefing */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-sm sm:text-base font-bold text-white tracking-tight">
              Market Briefing &middot; {briefing.assetName}
            </h2>
            {briefing.spotPrice !== null && (
              <span className="font-mono text-xs sm:text-sm font-bold text-emerald-300 tabular-nums">
                {briefing.spotPrice.toFixed(briefing.decimals)}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-slate-400 tabular-nums">
            <span data-testid="briefing-updated-at">Updated {briefing.updatedAtLabel}</span>
            <span className="text-slate-600">&middot;</span>
            <span>No credits required</span>
          </div>
        </div>

        <button
          type="button"
          data-testid="copy-briefing-btn"
          onClick={handleCopyBriefing}
          className="self-start sm:self-center shrink-0 whitespace-nowrap min-h-[44px] py-2 px-3.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-sm font-mono font-bold text-emerald-300 transition cursor-pointer"
        >
          {copied ? '✓ Copied briefing' : 'Copy briefing'}
        </button>
      </div>

      {/* Graceful non-LIVE / market closed state */}
      {briefing.isMarketClosed ? (
        <div
          data-testid="briefing-closed-notice"
          className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs font-mono text-amber-200"
        >
          Market closed. Showing the last close.
        </div>
      ) : briefing.isFeedDelayed ? (
        <div
          data-testid="briefing-delayed-notice"
          className="rounded-xl border border-slate-700 bg-slate-950/80 px-3 py-2 text-xs font-mono text-slate-300"
        >
          Live feed status: {feedUpper}. Auto-refreshing candle briefing every 60 seconds.
        </div>
      ) : null}

      {/* Loading banner only when no marketContext yet */}
      {isLoading && !marketContext && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs font-mono text-slate-400">
          Loading multi-timeframe candles and scheduled events...
        </div>
      )}

      {/* Headline Block */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5">
        <div className="text-[11px] font-mono uppercase tracking-wider text-emerald-400 font-bold mb-1">
          Headline
        </div>
        <p data-testid="briefing-headline" className="text-sm sm:text-base font-semibold text-white leading-snug">
          {briefing.headline}
        </p>
      </div>

      {/* Ordered Section Blocks */}
      <div className="divide-y divide-slate-800/80 border border-slate-800 rounded-xl bg-slate-950/50">
        {detailSections.map((sec) => (
          <div key={sec.id} data-testid={`briefing-section-${sec.id}`} className="p-3 sm:px-4 space-y-1">
            <h3 className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-400">
              {sec.title}
            </h3>
            <div className="space-y-1">
              {sec.sentences.map((sentence, idx) => (
                <p
                  key={idx}
                  className={`text-sm leading-relaxed tabular-nums ${
                    sec.id === 'data_note' && sentence === briefing.disclaimer
                      ? 'text-emerald-300/90 font-medium pt-0.5'
                      : 'text-slate-200'
                  }`}
                >
                  {sentence}
                </p>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Expandable Full Data Tables (reuses MarketContextPanel) */}
      <div className="pt-1 space-y-3">
        <button
          type="button"
          data-testid="toggle-briefing-tables-btn"
          aria-expanded={showTables}
          onClick={() => setShowTables((v) => !v)}
          className="w-full min-h-[44px] py-2.5 px-3.5 rounded-xl bg-slate-950 hover:bg-slate-800/80 border border-slate-800 text-sm font-mono font-semibold text-slate-200 flex items-center justify-between transition cursor-pointer"
        >
          <span>Detailed trend, levels, and session tables</span>
          <span className="text-emerald-400 shrink-0 ml-2">{showTables ? '▲ Hide tables' : '▼ Show tables'}</span>
        </button>

        {showTables && (
          <MarketContextPanel context={marketContext} isLoading={isLoading} />
        )}
      </div>
    </section>
  );
}
