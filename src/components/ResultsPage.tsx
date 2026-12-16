import React, { useEffect, useState } from 'react';
import {
  PublishedTestResultsSchema,
  type BacktestSummary,
  type PublishedTestResults,
  type ResearchSummary,
} from '../utils/testResultsSchema.ts';
import { SIGNAL_INFO_DISCLAIMER } from '../utils/resultView.ts';

export interface ResultsViewProps {
  data: PublishedTestResults | null;
  loading: boolean;
  error: string | null;
  onOpenBriefing?: () => void;
  onBackHome?: () => void;
  onOpenPerformance?: () => void;
}

function formatDateDisplay(isoOrYmd: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrYmd)) return isoOrYmd;
  const parsed = Date.parse(isoOrYmd);
  if (!Number.isFinite(parsed)) return isoOrYmd;
  return new Date(parsed).toISOString().slice(0, 10);
}

function formatSignedR(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return 'N/A';
  const sign = val >= 0 ? '+' : '';
  return `${sign}${val.toFixed(3)}R`;
}

function formatPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return 'N/A';
  return `${val.toFixed(2)}%`;
}

function buildTopPlainSummary(data: PublishedTestResults): string {
  const parts: string[] = [];

  if (data.backtest) {
    const mt5Trades = data.backtest.mt5.trades;
    const binTrades = data.backtest.binary.trades;
    const total = mt5Trades + binTrades;
    parts.push(
      `Historical signal tests recorded ${total} resolved trades across MT5 (${mt5Trades}) and binary contracts (${binTrades}) between ${data.backtest.dateRange.start} and ${data.backtest.dateRange.end}.`
    );
  } else {
    parts.push('No historical backtest summary is included in the current published report.');
  }

  if (data.research) {
    const totalIdeas = data.research.hypotheses.length;
    const survivedCount = data.research.hypotheses.filter((h) => h.survived).length;
    parts.push(
      `Strategy research tested ${totalIdeas} fixed rules on historical market data (${data.research.dateRange.start} to ${data.research.dateRange.end}), and ${survivedCount} survived the out-of-sample checks.`
    );
  } else {
    parts.push('No strategy research summary is included in the current published report.');
  }

  return parts.join(' ');
}

function BacktestSection({ backtest }: { backtest: BacktestSummary | null }) {
  if (!backtest) {
    return (
      <section
        data-testid="results-backtest-empty"
        className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-2"
      >
        <h2 className="text-base sm:text-lg font-bold text-white">
          Pooled Signal Backtest Results
        </h2>
        <p className="font-sans text-sm text-slate-300 leading-relaxed">
          No historical backtest summary has been published yet.
        </p>
      </section>
    );
  }

  return (
    <section
      data-testid="results-backtest-section"
      className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-white">
            Pooled Signal Backtest Results
          </h2>
          <p className="font-sans text-xs text-slate-400 mt-0.5">
            Source: {backtest.dataSource} &middot; Test period {backtest.dateRange.start} to{' '}
            {backtest.dateRange.end} &middot; Generated {formatDateDisplay(backtest.generatedAt)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* MT5 Pooled Card */}
        <div
          data-testid="results-mt5-panel"
          className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
              MT5 Trade Plan
            </span>
            <span className="text-xs text-slate-400 tabular-nums">
              n = {backtest.mt5.trades} trades
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 tabular-nums">
            <div>
              <span className="text-[11px] text-slate-400 block">Pooled Average R</span>
              <span className="text-lg font-bold text-white">
                {formatSignedR(backtest.mt5.avgR)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Win Rate</span>
              <span className="text-lg font-bold text-white">
                {formatPct(backtest.mt5.winRatePct)}
              </span>
            </div>
          </div>

          <div className="text-xs text-slate-300 tabular-nums">
            <span className="text-slate-400">95% interval: </span>
            {backtest.mt5.ci95LowR !== null && backtest.mt5.ci95HighR !== null
              ? `${formatSignedR(backtest.mt5.ci95LowR)} to ${formatSignedR(backtest.mt5.ci95HighR)}`
              : 'Not available'}
          </div>

          {backtest.mt5.groups.length > 0 && (
            <div className="border-t border-slate-800 pt-2.5 space-y-1 text-xs">
              {backtest.mt5.groups.map((g) => (
                <div key={g.name} className="flex items-center justify-between text-slate-300">
                  <span>{g.name}</span>
                  <span className="tabular-nums text-slate-400">{g.trades} trades</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Binary Pooled Card */}
        <div
          data-testid="results-binary-panel"
          className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Binary Quick Trade
            </span>
            <span className="text-xs text-slate-400 tabular-nums">
              n = {backtest.binary.trades} trades
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 tabular-nums">
            <div>
              <span className="text-[11px] text-slate-400 block">Pooled Win Rate</span>
              <span className="text-lg font-bold text-white">
                {formatPct(backtest.binary.winRatePct)}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">
                Break-Even ({backtest.binary.payoutPct}% payout)
              </span>
              <span className="text-lg font-bold text-amber-300">
                {formatPct(backtest.binary.breakEvenWinRatePct)}
              </span>
            </div>
          </div>

          <div className="text-xs text-slate-300 tabular-nums">
            <span className="text-slate-400">95% interval: </span>
            {backtest.binary.ci95LowPct !== null && backtest.binary.ci95HighPct !== null
              ? `${formatPct(backtest.binary.ci95LowPct)} to ${formatPct(backtest.binary.ci95HighPct)}`
              : 'Not available'}
          </div>

          <p className="font-sans text-xs text-slate-400 leading-relaxed">
            The break-even line is the minimum win rate needed just to cover contract payouts and
            avoid losing money over time.
          </p>

          {backtest.binary.groups.length > 0 && (
            <div className="border-t border-slate-800 pt-2.5 space-y-1 text-xs">
              {backtest.binary.groups.map((g) => (
                <div key={g.name} className="flex items-center justify-between text-slate-300">
                  <span>{g.name}</span>
                  <span className="tabular-nums text-slate-400">{g.trades} trades</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function ResearchSection({ research }: { research: ResearchSummary | null }) {
  if (!research) {
    return (
      <section
        data-testid="results-research-empty"
        className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-2"
      >
        <h2 className="text-base sm:text-lg font-bold text-white">
          Strategy Research Results
        </h2>
        <p className="font-sans text-sm text-slate-300 leading-relaxed">
          No strategy research summary has been published yet.
        </p>
      </section>
    );
  }

  const ideasTested = research.hypotheses.length;
  const survivedCount = research.hypotheses.filter((h) => h.survived).length;

  return (
    <section
      data-testid="results-research-section"
      className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-white">
            Strategy Research Table
          </h2>
          <p className="font-sans text-xs text-slate-400 mt-0.5">
            Source: {research.dataSource} &middot; Period {research.dateRange.start} to{' '}
            {research.dateRange.end} &middot; Generated {formatDateDisplay(research.generatedAt)}
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs tabular-nums">
          <span className="text-slate-300">
            Ideas tested: <strong className="text-white">{ideasTested}</strong>
          </span>
          <span className="text-slate-300">
            Survived: <strong className="text-emerald-300">{survivedCount}</strong>
          </span>
        </div>
      </div>

      {research.pooled.trades > 0 && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-slate-300 tabular-nums bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5">
          <span>
            Pooled trades: <strong className="text-white">{research.pooled.trades}</strong>
          </span>
          <span>
            Pooled avg R:{' '}
            <strong className="text-white">{formatSignedR(research.pooled.avgR)}</strong>
          </span>
          <span>
            Win rate:{' '}
            <strong className="text-white">{formatPct(research.pooled.winRatePct)}</strong>
          </span>
          <span>
            95% CI:{' '}
            <strong className="text-white">
              {research.pooled.ci95LowR !== null && research.pooled.ci95HighR !== null
                ? `${formatSignedR(research.pooled.ci95LowR)} to ${formatSignedR(research.pooled.ci95HighR)}`
                : 'N/A'}
            </strong>
          </span>
        </div>
      )}

      {/* Mobile Stacked Cards (< 768px) */}
      <div className="md:hidden space-y-2.5" data-testid="results-research-mobile-cards">
        {research.hypotheses.map((h) => (
          <div
            key={h.id}
            className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="text-sm font-sans text-white font-semibold leading-snug">
                <span className="font-mono font-bold text-emerald-300 mr-1.5">{h.id}</span>
                {h.name}
              </div>
              <span
                className={`shrink-0 text-xs font-bold px-2 py-0.5 rounded-lg border ${
                  h.survived
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
              >
                {h.survived ? 'Survived' : 'Did not survive'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs tabular-nums pt-1 border-t border-slate-800/80">
              <div>
                <span className="text-slate-400 block">Trades</span>
                <span className="text-slate-200 font-bold">{h.trades}</span>
              </div>
              <div>
                <span className="text-slate-400 block">Avg R</span>
                <span className="text-slate-200 font-bold">{formatSignedR(h.avgR)}</span>
              </div>
              <div>
                <span className="text-slate-400 block">95% CI</span>
                <span className="text-slate-300 font-bold">
                  {h.ci95LowR !== null && h.ci95HighR !== null
                    ? `${formatSignedR(h.ci95LowR)}..${formatSignedR(h.ci95HighR)}`
                    : 'N/A'}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Desktop Table (>= 768px) */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-800 text-xs uppercase tracking-wider text-slate-400">
              <th className="py-2 pr-3 font-semibold">Rule</th>
              <th className="py-2 px-3 font-semibold text-right">Trades</th>
              <th className="py-2 px-3 font-semibold text-right">Avg R</th>
              <th className="py-2 px-3 font-semibold text-right">95% Interval</th>
              <th className="py-2 pl-3 font-semibold text-right">Outcome</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {research.hypotheses.map((h) => (
              <tr key={h.id} className="hover:bg-slate-950/60">
                <td className="py-2.5 pr-3">
                  <span className="font-bold text-white mr-2">{h.id}</span>
                  <span className="font-sans text-slate-300">{h.name}</span>
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums text-slate-200">
                  {h.trades}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums text-slate-200">
                  {formatSignedR(h.avgR)}
                </td>
                <td className="py-2.5 px-3 text-right tabular-nums text-slate-400">
                  {h.ci95LowR !== null && h.ci95HighR !== null
                    ? `${formatSignedR(h.ci95LowR)} to ${formatSignedR(h.ci95HighR)}`
                    : 'N/A'}
                </td>
                <td className="py-2.5 pl-3 text-right font-bold">
                  <span className={h.survived ? 'text-emerald-300' : 'text-slate-400'}>
                    {h.survived ? 'Survived' : 'Did not survive'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {research.groups.length > 0 && (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-slate-400 pt-1 tabular-nums">
          {research.groups.map((g) => (
            <span key={g.name}>
              {g.name}: {g.trades} trades
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

export function ResultsView({
  data,
  loading,
  error,
  onOpenBriefing,
  onBackHome,
  onOpenPerformance,
}: ResultsViewProps) {
  return (
    <div
      data-testid="results-page"
      className="max-w-4xl mx-auto space-y-6 font-mono text-xs animate-in fade-in duration-200"
    >
      {/* Top Header & Plain-English Summary */}
      <header className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-7 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">
            Historical Test Summary &middot; /results
          </span>
          {data && (
            <span
              data-testid="results-published-date"
              className="text-[11px] text-slate-400 tabular-nums"
            >
              Published {formatDateDisplay(data.publishedAt)}
            </span>
          )}
        </div>

        <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight text-balance">
          What our tests found
        </h1>

        {loading && (
          <p className="font-sans text-sm text-slate-300 leading-relaxed">
            Loading published test results...
          </p>
        )}

        {!loading && error && (
          <div
            data-testid="results-error-banner"
            className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-4 space-y-1.5"
          >
            <div className="font-bold text-rose-200">
              Published test results could not be loaded
            </div>
            <p className="font-sans text-sm text-rose-100/90 leading-relaxed">{error}</p>
          </div>
        )}

        {!loading && !error && data && (
          <p
            data-testid="results-plain-summary"
            className="font-sans text-sm text-slate-200 leading-relaxed"
          >
            {buildTopPlainSummary(data)}
          </p>
        )}

        <p
          data-testid="results-standing-notice"
          className="font-sans text-xs text-amber-200/90 border-t border-slate-800 pt-3"
        >
          These results are historical and do not predict future performance. {SIGNAL_INFO_DISCLAIMER}
        </p>
      </header>

      {/* Main JSON-driven sections */}
      {!loading && !error && data && (
        <>
          <BacktestSection backtest={data.backtest} />
          <ResearchSection research={data.research} />
        </>
      )}

      {/* How We Test (5 fixed methodology bullets) */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-3">
        <h2 className="text-base sm:text-lg font-bold text-white">How we test</h2>
        <ul className="font-sans text-sm text-slate-300 space-y-2 list-disc list-inside leading-relaxed">
          <li>Real market data from historical candle and tick archives.</li>
          <li>Only information available at the time of each decision (no look-ahead).</li>
          <li>Trading costs included using instrument spreads and contract economics.</li>
          <li>Results on data the rules had not seen prior to testing.</li>
          <li>The last 20% of the data locked for live testing and verification.</li>
        </ul>
      </section>

      {/* What This Means For You */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-2.5">
        <h2 className="text-base sm:text-lg font-bold text-white">What this means for you</h2>
        <p className="font-sans text-sm text-slate-300 leading-relaxed">
          This is an experimental tool, not a way to make money. Technical checks can describe past
          patterns, and many ideas fail when tested with trading costs or on fresh historical periods.
          If you choose to inspect signals, keep risk small, read the Trading Conditions Gate first,
          and never treat any setup as a guarantee.
        </p>
      </section>

      {/* Live Verified Results (Reserved for Stage 4C) */}
      <section
        data-testid="results-live-verified-panel"
        className="bg-slate-950 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base sm:text-lg font-bold text-white">Live verified results</h2>
          {onOpenPerformance && (
            <button
              type="button"
              onClick={onOpenPerformance}
              className="text-xs text-emerald-300 hover:text-emerald-200 underline cursor-pointer"
            >
              Open Public Performance Ledger &rarr;
            </button>
          )}
        </div>
        <p className="font-sans text-sm text-slate-300 leading-relaxed">
          Collecting live results. Nothing to show yet.
        </p>
      </section>

      {/* Footer Actions */}
      {(onOpenBriefing || onBackHome) && (
        <div className="flex flex-wrap items-center gap-3">
          {onOpenBriefing && (
            <button
              type="button"
              onClick={onOpenBriefing}
              className="min-h-[44px] py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm transition cursor-pointer"
            >
              Open Market Briefing &rarr;
            </button>
          )}
          {onBackHome && (
            <button
              type="button"
              onClick={onBackHome}
              className="min-h-[44px] py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold text-sm transition cursor-pointer"
            >
              Back to Overview
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export interface ResultsPageProps {
  onOpenBriefing: () => void;
  onBackHome: () => void;
  onOpenPerformance?: () => void;
}

export function ResultsPage({
  onOpenBriefing,
  onBackHome,
  onOpenPerformance,
}: ResultsPageProps) {
  const [data, setData] = useState<PublishedTestResults | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadPublishedResults() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch('/test-results.json', { cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} while loading /test-results.json.`);
        }
        const contentType = res.headers.get('content-type') || '';
        const text = await res.text();
        if (contentType.includes('text/html') || text.trimStart().startsWith('<')) {
          throw new Error('/test-results.json is missing on this server.');
        }

        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          throw new Error('/test-results.json contains malformed JSON.');
        }

        const parsed = PublishedTestResultsSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error('/test-results.json failed format validation.');
        }

        if (!cancelled) {
          setData(parsed.data);
          setLoading(false);
        }
      } catch (err: any) {
        if (!cancelled) {
          setData(null);
          setError(
            err?.message ||
              'Missing or invalid /test-results.json file. No fabricated numbers are shown.'
          );
          setLoading(false);
        }
      }
    }

    void loadPublishedResults();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ResultsView
      data={data}
      loading={loading}
      error={error}
      onOpenBriefing={onOpenBriefing}
      onBackHome={onBackHome}
      onOpenPerformance={onOpenPerformance}
    />
  );
}
