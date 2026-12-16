import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useBrand } from '../utils/brand.ts';
import { fetchPublicPerformanceStats } from '../utils/supabaseClient.ts';
import {
  MIN_CALIBRATION_SAMPLE_SIZE,
  MIN_PUBLIC_SAMPLE_SIZE,
  type PublicConfidenceCalibrationRow,
  type PublicPerformanceStatRow,
} from '../utils/performanceHistory.ts';
import { SIGNAL_INFO_DISCLAIMER } from '../utils/resultView.ts';

interface PerformancePageProps {
  onLaunchCockpit: () => void;
  onNavigateToResults?: () => void;
  onOpenMyHistory?: () => void;
  onOpenPricing?: () => void;
  onGetStarted?: () => void;
  initialStats?: PublicPerformanceStatRow[];
  initialCalibration?: Record<'BINARY_QUICK' | 'MT5', PublicConfidenceCalibrationRow[]>;
}

function formatShortDate(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().slice(0, 10);
}

export function PerformancePage({
  onLaunchCockpit,
  onNavigateToResults,
  onOpenMyHistory,
  initialStats,
  initialCalibration,
}: PerformancePageProps) {
  const { siteName } = useBrand();
  const [rows, setRows] = useState<PublicPerformanceStatRow[]>(() => initialStats ?? []);
  const [calibration, setCalibration] = useState<
    Record<'BINARY_QUICK' | 'MT5', PublicConfidenceCalibrationRow[]>
  >(() => initialCalibration ?? { BINARY_QUICK: [], MT5: [] });
  const [isLoading, setIsLoading] = useState<boolean>(initialStats === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profileFilter, setProfileFilter] = useState<'ALL' | 'BINARY_QUICK' | 'MT5'>('ALL');

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    const res = await fetchPublicPerformanceStats();
    if (!res.ok) {
      setLoadError(res.error || 'Could not load verified ledger.');
      setRows([]);
      setCalibration({ BINARY_QUICK: [], MT5: [] });
    } else {
      setRows(res.rows);
      setCalibration(res.calibrationByProfile);
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (initialStats !== undefined) return;
    loadData();
  }, [initialStats, loadData]);

  const filteredRows = useMemo(() => {
    if (profileFilter === 'ALL') return rows;
    return rows.filter((r) => r.profile === profileFilter);
  }, [rows, profileFilter]);

  const summary = useMemo(() => {
    const binRows = rows.filter((r) => r.profile === 'BINARY_QUICK');
    const mt5Rows = rows.filter((r) => r.profile === 'MT5');

    const sumBinTrades = binRows.reduce((s, r) => s + r.settled_count, 0);
    const sumBinWins = binRows.reduce((s, r) => s + r.wins, 0);

    const sumMt5Trades = mt5Rows.reduce((s, r) => s + r.settled_count, 0);
    const sumMt5Wins = mt5Rows.reduce((s, r) => s + r.wins, 0);
    const weightedMt5R =
      sumMt5Trades > 0
        ? mt5Rows.reduce((s, r) => s + (r.avg_r ?? 0) * r.settled_count, 0) / sumMt5Trades
        : null;

    return {
      totalGroups: rows.length,
      totalSettled: sumBinTrades + sumMt5Trades,
      binTrades: sumBinTrades,
      binWinRate: sumBinTrades > 0 ? (sumBinWins / sumBinTrades) * 100 : null,
      mt5Trades: sumMt5Trades,
      mt5WinRate: sumMt5Trades > 0 ? (sumMt5Wins / sumMt5Trades) * 100 : null,
      mt5AvgR: weightedMt5R,
    };
  }, [rows]);

  const hasAnyCalibration =
    calibration.BINARY_QUICK.length > 0 || calibration.MT5.length > 0;

  return (
    <div className="max-w-5xl mx-auto space-y-6 font-mono text-xs animate-in fade-in duration-200">
      {/* Header */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
              Server-Verified Aggregate Ledger
            </span>
            <h1 className="text-xl sm:text-3xl font-black text-white mt-1">
              Public Performance Ledger
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenMyHistory && (
              <button
                type="button"
                onClick={onOpenMyHistory}
                className="min-h-[44px] py-2 px-4 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-cyan-300 font-bold transition cursor-pointer"
              >
                My history &rarr;
              </button>
            )}
            {onNavigateToResults && (
              <button
                type="button"
                onClick={onNavigateToResults}
                className="min-h-[44px] py-2 px-4 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-amber-300 font-bold transition cursor-pointer"
              >
                Backtest /results &rarr;
              </button>
            )}
            <button
              type="button"
              onClick={onLaunchCockpit}
              className="min-h-[44px] py-2 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold transition cursor-pointer"
            >
              Launch Cockpit &rarr;
            </button>
          </div>
        </div>

        <p className="text-slate-300 font-sans text-xs sm:text-sm leading-relaxed max-w-3xl">
          {siteName} publishes figures exclusively from server-settled outcomes verified against the Deriv market feed.
          Users can never edit or self-report outcomes. Exact binary ties settle as <strong>DRAW</strong> and count as losses.
          Groups with fewer than <strong>{MIN_PUBLIC_SAMPLE_SIZE}</strong> settled signals are hidden.
        </p>
      </div>

      {/* Loading / Error / Data States */}
      {isLoading ? (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 space-y-4">
          <div className="h-4 w-48 bg-slate-800 rounded" />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="h-20 bg-slate-950 border border-slate-800 rounded-2xl" />
            <div className="h-20 bg-slate-950 border border-slate-800 rounded-2xl" />
            <div className="h-20 bg-slate-950 border border-slate-800 rounded-2xl" />
          </div>
          <div className="h-32 bg-slate-950 border border-slate-800 rounded-2xl" />
        </div>
      ) : loadError ? (
        <div className="bg-slate-900 border border-rose-500/40 rounded-3xl p-6 text-center space-y-3">
          <h2 className="text-base font-bold text-rose-300">Unable to load verified ledger</h2>
          <p className="text-xs font-sans text-slate-300 max-w-lg mx-auto">{loadError}</p>
          <button
            type="button"
            onClick={loadData}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold border border-slate-700 transition cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-8 sm:p-12 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-center mx-auto text-slate-400">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
              />
            </svg>
          </div>
          <h2 className="text-base sm:text-lg font-bold text-white">
            Not enough data yet
          </h2>
          <p className="font-sans text-xs sm:text-sm text-slate-300 max-w-xl mx-auto leading-relaxed">
            No asset and profile group has reached the minimum{' '}
            <strong className="text-white tabular-nums">{MIN_PUBLIC_SAMPLE_SIZE}</strong> server-settled, unflagged,
            non-synthetic directional signals yet. We do not publish estimates, simulations, or self-reported numbers here.
          </p>
          <p className="font-mono text-[11px] text-amber-300 max-w-xl mx-auto bg-amber-950/30 border border-amber-500/30 rounded-xl px-3 py-2">
            Synthetic indices (R_*, 1HZ*, Boom/Crash, Jump, Step) and signals deviating &gt; 0.3 ATR at entry are excluded from all statistics.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Pooled Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
              <span className="text-[11px] text-slate-400 uppercase">Verified Groups (n &ge; {MIN_PUBLIC_SAMPLE_SIZE})</span>
              <div className="text-2xl font-black text-white">{summary.totalSettled} trades</div>
              <p className="text-[11px] text-slate-400 font-sans">
                Across {summary.totalGroups} published asset-profile group{summary.totalGroups === 1 ? '' : 's'}
              </p>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
              <span className="text-[11px] text-slate-400 uppercase">Quick Expiry Pooled</span>
              <div className="text-2xl font-black text-cyan-300">
                {summary.binWinRate !== null ? `${summary.binWinRate.toFixed(1)}%` : 'Not enough data yet'}
              </div>
              <p className="text-[11px] text-slate-400 font-sans">
                {summary.binTrades > 0
                  ? `${summary.binTrades} settled trades (ties count as losses)`
                  : `Minimum ${MIN_PUBLIC_SAMPLE_SIZE} settled trades per asset`}
              </p>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
              <span className="text-[11px] text-slate-400 uppercase">MT5 Setup Pooled Avg R</span>
              <div className="text-2xl font-black text-emerald-400">
                {summary.mt5AvgR !== null
                  ? `${summary.mt5AvgR >= 0 ? '+' : ''}${summary.mt5AvgR.toFixed(2)}R`
                  : 'Not enough data yet'}
              </div>
              <p className="text-[11px] text-slate-400 font-sans">
                {summary.mt5Trades > 0
                  ? `${summary.mt5Trades} settled trades (${summary.mt5WinRate?.toFixed(1)}% hit TP1)`
                  : `Minimum ${MIN_PUBLIC_SAMPLE_SIZE} settled trades per asset`}
              </p>
            </div>
          </div>

          {/* Filter Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-2xl p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: `All (${rows.length})` },
                  { id: 'BINARY_QUICK', label: 'Quick Expiry' },
                  { id: 'MT5', label: 'MT5' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setProfileFilter(tab.id)}
                  className={`min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-xl font-bold transition cursor-pointer ${
                    profileFilter === tab.id
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-950 text-slate-300 border border-slate-800 hover:bg-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={loadData}
              className="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold transition cursor-pointer"
            >
              Refresh Ledger
            </button>
          </div>

          {/* Mobile Cards (<= md) */}
          <div className="md:hidden space-y-3 tabular-nums">
            {filteredRows.map((row) => (
              <div
                key={`${row.profile}:${row.asset}`}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-black text-white">{row.asset}</div>
                    <div className="text-[11px] text-slate-400">
                      {row.profile === 'MT5' ? 'MT5 Setup' : 'Quick Expiry'} &bull;{' '}
                      {formatShortDate(row.first_signal_at)} to {formatShortDate(row.last_signal_at)}
                    </div>
                  </div>
                  <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-200 font-bold">
                    n={row.settled_count}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
                    <span className="text-[10px] text-slate-400 block">Win Rate (95% CI)</span>
                    <span className="text-sm font-black text-white">{row.win_rate_pct.toFixed(1)}%</span>
                    <span className="block text-[10px] text-slate-400">
                      [{row.ci95_low_pct.toFixed(1)}% &ndash; {row.ci95_high_pct.toFixed(1)}%]
                    </span>
                  </div>
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
                    {row.profile === 'MT5' ? (
                      <>
                        <span className="text-[10px] text-slate-400 block">Avg R (95% CI)</span>
                        <span className={`text-sm font-black ${(row.avg_r ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {row.avg_r !== null ? `${row.avg_r >= 0 ? '+' : ''}${row.avg_r.toFixed(2)}R` : '—'}
                        </span>
                        {row.r_ci95_low !== null && row.r_ci95_high !== null && (
                          <span className="block text-[10px] text-slate-400">
                            [{row.r_ci95_low.toFixed(2)}R &ndash; {row.r_ci95_high.toFixed(2)}R]
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="text-[10px] text-slate-400 block">Break-Even Rate</span>
                        <span className="text-sm font-black text-amber-300">
                          {row.break_even_win_rate_pct !== null
                            ? `${row.break_even_win_rate_pct.toFixed(2)}%`
                            : '54.05%'}
                        </span>
                        <span className="block text-[10px] text-slate-400">
                          {row.wins}W / {row.losses}L {row.draws > 0 ? `(${row.draws}D)` : ''}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table (md+) */}
          <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse tabular-nums">
                <thead>
                  <tr className="bg-slate-950 border-b border-slate-800 text-[11px] uppercase text-slate-400">
                    <th className="py-3 px-4 font-bold">Profile</th>
                    <th className="py-3 px-4 font-bold">Asset</th>
                    <th className="py-3 px-4 font-bold text-right">Settled (n)</th>
                    <th className="py-3 px-4 font-bold">Date Range</th>
                    <th className="py-3 px-4 font-bold text-right">Win Rate</th>
                    <th className="py-3 px-4 font-bold text-right">95% Wilson CI</th>
                    <th className="py-3 px-4 font-bold text-right">Break-Even / Avg R</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-xs">
                  {filteredRows.map((row) => (
                    <tr key={`${row.profile}:${row.asset}`} className="hover:bg-slate-950/60 transition">
                      <td className="py-3 px-4 font-bold text-slate-200">
                        {row.profile === 'MT5' ? 'MT5' : 'Quick Expiry'}
                      </td>
                      <td className="py-3 px-4 font-black text-white">{row.asset}</td>
                      <td className="py-3 px-4 text-right text-slate-200">
                        {row.settled_count}{' '}
                        <span className="text-[10px] text-slate-400">
                          ({row.wins}W/{row.losses}L{row.draws > 0 ? `/${row.draws}D` : ''})
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-400">
                        {formatShortDate(row.first_signal_at)} &rarr; {formatShortDate(row.last_signal_at)}
                      </td>
                      <td className="py-3 px-4 text-right font-black text-white">
                        {row.win_rate_pct.toFixed(1)}%
                      </td>
                      <td className="py-3 px-4 text-right text-slate-300">
                        [{row.ci95_low_pct.toFixed(1)}% &ndash; {row.ci95_high_pct.toFixed(1)}%]
                      </td>
                      <td className="py-3 px-4 text-right">
                        {row.profile === 'MT5' ? (
                          <span className={(row.avg_r ?? 0) >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                            {row.avg_r !== null ? `${row.avg_r >= 0 ? '+' : ''}${row.avg_r.toFixed(2)}R` : '—'}
                            {row.r_ci95_low !== null && row.r_ci95_high !== null && (
                              <span className="block text-[10px] text-slate-400 font-normal">
                                [{row.r_ci95_low.toFixed(2)}R .. {row.r_ci95_high.toFixed(2)}R]
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-amber-300 font-bold">
                            {row.break_even_win_rate_pct !== null
                              ? `${row.break_even_win_rate_pct.toFixed(2)}% BE`
                              : '54.05% BE'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Strength Calibration Section: Low / Medium / High labels only below 200 settled signals */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-white">Setup Strength Calibration</h3>
            <p className="text-xs font-sans text-slate-400">
              Setup strength labels (Low / Medium / High) indicate indicator agreement, not predicted win probability.
              Observed hit rates are published only after a profile reaches {MIN_CALIBRATION_SAMPLE_SIZE} settled, unflagged, non-synthetic signals.
            </p>
          </div>
        </div>

        {!hasAnyCalibration ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            {(['Low', 'Medium', 'High'] as const).map((band) => (
              <div
                key={band}
                className="bg-slate-950 border border-slate-800 rounded-xl p-3 flex items-center justify-between"
              >
                <span className="font-bold text-white">{band} Strength</span>
                <span className="text-[11px] text-slate-400">
                  Hit rate locked (&lt; {MIN_CALIBRATION_SAMPLE_SIZE} signals)
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 tabular-nums">
            {(['BINARY_QUICK', 'MT5'] as const).map((prof) => {
              const list = calibration[prof];
              return (
                <div key={prof} className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2">
                  <div className="font-bold text-slate-200">
                    {prof === 'MT5' ? 'MT5 Setup Strength' : 'Quick Expiry Strength'}
                  </div>
                  {list.length === 0 ? (
                    <p className="text-[11px] text-slate-400 font-sans">
                      Low / Medium / High labels active &mdash; observed hit rates unlock at {MIN_CALIBRATION_SAMPLE_SIZE} settled signals.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {list.map((band) => (
                        <div
                          key={`${prof}:${band.strength}`}
                          className="flex items-center justify-between bg-slate-900 border border-slate-800 rounded-lg px-3 py-2"
                        >
                          <span className="font-bold text-white">{band.strength}</span>
                          <span className="text-slate-300">
                            {band.win_rate_pct.toFixed(1)}%{' '}
                            <span className="text-[10px] text-slate-400">
                              [{band.ci95_low_pct.toFixed(1)}% &ndash; {band.ci95_high_pct.toFixed(1)}%] (n={band.settled_count})
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Breakeven Explanation Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2 text-slate-300">
        <div className="text-amber-300 font-bold text-xs uppercase">
          Understanding Binary Breakeven Economics
        </div>
        <p className="font-sans text-xs leading-relaxed text-slate-300">
          In fixed-odds options trading, payout ratios determine the minimum win rate required to avoid losing money
          over time. For example, at an illustrative 85% broker payout, a 50% win rate produces a net loss; to reach
          mathematical breakeven at an 85% payout, a trader needs at least{' '}
          <strong className="text-amber-300">54.05% win rate</strong> (1 &divide; 1.85). Ties (<strong>DRAW</strong>) do not
          recover stakes in our ledger statistics and are counted as losses.
        </p>
      </div>

      {/* Mandatory Risk Disclosure Notice */}
      <div className="bg-slate-950 border border-slate-800 rounded-2xl p-5 space-y-2 text-slate-400 text-xs">
        <h3 className="text-white font-bold uppercase text-xs">
          Mandatory Regulatory Risk Disclosure
        </h3>
        <p className="font-sans leading-relaxed">
          Trading binary options, digital contracts, foreign exchange, and synthetic indices involves high financial risk
          and may not be suitable for all individuals. Rapid price fluctuations can result in the loss of your entire initial
          stake. Historical win rates and statistical analyses do not guarantee future profitability. {siteName} provides
          quantitative signals for analytical decision support only. Never trade with money you cannot afford to lose.{' '}
          {SIGNAL_INFO_DISCLAIMER}
        </p>
      </div>
    </div>
  );
}
