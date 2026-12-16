import React, { useState, useMemo, useEffect } from 'react';
import type { SignalHistoryItem, AssetConfig } from '../types.ts';
import { formatDistanceUnitWord, resolveAssetPipSpec } from '../utils/instrumentMeta.ts';
import { formatTimeHHMM, formatTimeHHMMSS, getSignalStatusLabel } from '../utils/historyStore.ts';
import { SIGNAL_INFO_DISCLAIMER } from '../utils/resultView.ts';

interface SignalHistoryProps {
  signals: SignalHistoryItem[];
  activeAsset: AssetConfig;
  onOpenMyHistory?: () => void;
  isAuthenticated?: boolean;
  onSetUserResult?: (
    sig: SignalHistoryItem,
    result: 'WON' | 'LOST' | 'NOT_TAKEN'
  ) => Promise<void> | void;
  savingResultId?: string | null;
}

export type HistoryFilterTab = 'ALL' | 'WON' | 'LOST';

export function formatHistoryHorizonLabel(timeframe: string): string {
  const tf = (timeframe || '').trim();
  const lower = tf.toLowerCase();
  if (lower === '30s') return '30s (Legacy)';
  if (/^\d+m$/.test(lower)) {
    return `${lower.slice(0, -1)} MIN`;
  }
  return tf.toUpperCase();
}

export function doesUserResultDifferFromMarket(
  userResult: 'WON' | 'LOST' | 'NOT_TAKEN' | null | undefined,
  serverOutcome: SignalHistoryItem['outcome'],
  integrityFlagged?: boolean
): boolean {
  if (integrityFlagged) return false;
  if (userResult !== 'WON' && userResult !== 'LOST') return false;
  if (serverOutcome === 'WIN') return userResult === 'LOST';
  if (serverOutcome === 'LOSS' || serverOutcome === 'DRAW') return userResult === 'WON';
  return false;
}

export function SignalHistory({
  signals,
  activeAsset,
  onOpenMyHistory,
  isAuthenticated = false,
  onSetUserResult,
  savingResultId = null,
}: SignalHistoryProps) {
  const [filterTab, setFilterTab] = useState<HistoryFilterTab>('ALL');
  const [visibleCount, setVisibleCount] = useState<number>(10);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const t = window.setInterval(() => setNowTick(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);

  // Filter out any non-actionable WAIT signals (Strict Rule: never record WAIT as win/loss)
  const actionableSignals = useMemo(() => {
    return signals.filter(
      (s) => s.direction !== 'WAIT' && s.outcome !== 'WAIT'
    );
  }, [signals]);

  // Compute session stats from server-settled outcomes (DRAW counts as loss)
  const { wins, losses, draws, winRateStr } = useMemo(() => {
    const logged = actionableSignals.filter(
      (s) =>
        !s.integrityFlagged &&
        (s.outcome === 'WIN' || s.outcome === 'LOSS' || s.outcome === 'DRAW')
    );
    const w = logged.filter((s) => s.outcome === 'WIN').length;
    const d = logged.filter((s) => s.outcome === 'DRAW').length;
    const l = logged.filter((s) => s.outcome === 'LOSS' || s.outcome === 'DRAW').length;
    const total = w + l;
    const rate = total > 0 ? `${((w / total) * 100).toFixed(1)}%` : '—';
    return { wins: w, losses: l, draws: d, winRateStr: rate };
  }, [actionableSignals]);

  // Filtered by selected tab
  const filteredList = useMemo(() => {
    switch (filterTab) {
      case 'WON':
        return actionableSignals.filter((s) => !s.integrityFlagged && s.outcome === 'WIN');
      case 'LOST':
        return actionableSignals.filter(
          (s) => !s.integrityFlagged && (s.outcome === 'LOSS' || s.outcome === 'DRAW')
        );
      case 'ALL':
      default:
        return actionableSignals;
    }
  }, [actionableSignals, filterTab]);

  const displayedList = filteredList.slice(0, visibleCount);
  const hasMore = filteredList.length > visibleCount;

  // Format timestamp helper
  const formatTime = (ts: number) => {
    const diff = Math.floor((Date.now() - ts) / 1000);
    if (diff < 60) return 'Just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  /**
   * Generates a smooth SVG sparkline path from price ticks relative to entry strike
   */
  const renderSparkline = (
    sparkline: number[] = [],
    entryPrice: number,
    direction: 'CALL' | 'PUT' | 'BUY' | 'SELL' | 'WAIT',
    outcome?: 'WIN' | 'LOSS' | 'DRAW' | 'IN_TRADE' | 'PENDING' | 'WAIT'
  ) => {
    if (!sparkline || sparkline.length < 2) {
      return <span className="text-[10px] text-slate-600 font-mono">No spark</span>;
    }
    const points = sparkline;
    const isBull = direction === 'CALL' || direction === 'BUY';

    const min = Math.min(...points, entryPrice);
    const max = Math.max(...points, entryPrice);
    const range = max - min || 0.0002;

    const width = 110;
    const height = 36;
    const padding = 4;
    const usableHeight = height - padding * 2;

    const coords = points.map((val, idx) => {
      const x = padding + (idx / (points.length - 1)) * (width - padding * 2);
      const y = padding + usableHeight - ((val - min) / range) * usableHeight;
      return { x, y };
    });

    const entryY = padding + usableHeight - ((entryPrice - min) / range) * usableHeight;

    const pathData = coords.reduce((acc, pt, idx) => {
      return idx === 0 ? `M ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}` : `${acc} L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
    }, '');

    const areaData = `${pathData} L ${coords[coords.length - 1].x.toFixed(1)} ${height} L ${coords[0].x.toFixed(1)} ${height} Z`;

    const isFavorable =
      outcome === 'WIN' ||
      (!outcome && (isBull ? points[points.length - 1] >= entryPrice : points[points.length - 1] <= entryPrice));
    const strokeColor = isFavorable
      ? '#10b981'
      : outcome === 'LOSS' || outcome === 'DRAW'
      ? '#f43f5e'
      : '#38bdf8';
    const fillColor = isFavorable
      ? 'rgba(16, 185, 129, 0.15)'
      : outcome === 'LOSS' || outcome === 'DRAW'
      ? 'rgba(244, 63, 94, 0.15)'
      : 'rgba(56, 189, 248, 0.15)';

    return (
      <div className="relative flex flex-col items-center">
        <svg width={width} height={height} className="overflow-visible">
          <line
            x1={padding}
            y1={entryY}
            x2={width - padding}
            y2={entryY}
            stroke="#64748b"
            strokeWidth="1"
            strokeDasharray="2 2"
            opacity="0.6"
          />
          <path d={areaData} fill={fillColor} />
          <path
            d={pathData}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx={coords[0].x} cy={coords[0].y} r="2.5" fill="#94a3b8" />
          <circle
            cx={coords[coords.length - 1].x}
            cy={coords[coords.length - 1].y}
            r="3.5"
            fill={strokeColor}
          />
        </svg>
        <span className="text-[9px] font-mono tabular-nums text-slate-500 mt-0.5">
          Strike: <span className="text-slate-300 font-semibold">{entryPrice.toFixed(activeAsset.decimals)}</span>
        </span>
      </div>
    );
  };

  return (
    <div id="signal-history-section" className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 font-mono">
      {/* Header with Title & Server-Settled Snapshot */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
          </div>
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <span>ACTIONABLE TRADE HISTORY</span>
              <span className="text-[10px] font-normal px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 tabular-nums">
                {actionableSignals.length} recorded
              </span>
            </h3>
            <p className="text-[11px] text-slate-400">
              {isAuthenticated
                ? 'Server-verified outcomes from Deriv feed (ties settle as DRAW & count as a loss)'
                : 'Sign in to verify and settle signals on the server from Deriv market data.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs tabular-nums">
            <span className="text-slate-400">Settled Win Rate:</span>
            <span className={`font-black ${winRateStr !== '—' && parseFloat(winRateStr) >= 50 ? 'text-emerald-400' : 'text-slate-200'}`}>
              {winRateStr}
            </span>
            <span className="text-slate-600">|</span>
            <span className="text-emerald-400 font-bold">{wins}W</span>
            <span className="text-slate-600">/</span>
            <span className="text-rose-400 font-bold">{losses}L</span>
            {draws > 0 && <span className="text-slate-400 text-[10px]">({draws}D)</span>}
          </div>
          {onOpenMyHistory && (
            <button
              type="button"
              onClick={onOpenMyHistory}
              className="min-h-[44px] sm:min-h-[34px] px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-300 text-xs font-bold transition cursor-pointer"
            >
              My history &rarr;
            </button>
          )}
        </div>
      </div>

      {/* 3 Categories Filter Tabs: All, Won, Lost */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/60 pb-2">
        <div className="flex items-center gap-1.5 text-xs">
          {[
            { id: 'ALL', label: `All (${actionableSignals.length})` },
            { id: 'WON', label: `Won (${wins})` },
            { id: 'LOST', label: `Lost (${losses})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setFilterTab(tab.id as HistoryFilterTab);
                setVisibleCount(10);
              }}
              className={`min-h-[44px] sm:min-h-[34px] px-3 py-1 rounded-xl font-bold transition cursor-pointer ${
                filterTab === tab.id
                  ? 'bg-slate-800 text-white border border-slate-700'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900/60'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <span className="text-[10px] text-slate-500 hidden sm:inline tabular-nums">
          Showing {displayedList.length} of {filteredList.length}
        </span>
      </div>

      {/* Signals Ledger List */}
      {displayedList.length === 0 ? (
        <div className="text-center py-8 px-4 bg-slate-950/60 border border-slate-800/60 rounded-xl space-y-2">
          <div className="w-9 h-9 mx-auto rounded-xl bg-slate-800/60 flex items-center justify-center text-slate-400">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <p className="text-xs text-slate-300 font-bold">
            {filterTab === 'WON'
              ? 'No server-settled winning trades yet'
              : filterTab === 'LOST'
              ? 'No server-settled losing trades yet'
              : 'No actionable signals generated in current session'}
          </p>
          <p className="text-[11px] text-slate-500 max-w-md mx-auto">
            {filterTab === 'ALL'
              ? 'Run a Setup Scanner check above. Outcomes are settled automatically by the server at expiry or when TP1/SL is reached.'
              : 'Outcomes appear here once verified by the server from Deriv market data.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {displayedList.map((sig, index) => {
            const isCall = sig.direction === 'CALL' || (sig.direction as string) === 'BUY';
            const isWin = sig.outcome === 'WIN';
            const isLoss = sig.outcome === 'LOSS';
            const isDraw = sig.outcome === 'DRAW';
            const profileLabel = sig.platformProfile === 'MT5' ? 'MetaTrader 5' : 'Quick Expiry';
            const rowSpec = resolveAssetPipSpec({ symbol: sig.asset, name: sig.asset });
            const statusText = getSignalStatusLabel(sig, isAuthenticated, nowTick);
            const hasUserResultConflict = doesUserResultDifferFromMarket(
              sig.userResult,
              sig.outcome,
              sig.integrityFlagged
            );
            const canMarkMyResult = Boolean(
              isAuthenticated && sig.serverSignalId && onSetUserResult && sig.direction !== 'WAIT'
            );
            const isSavingThis = Boolean(sig.serverSignalId && savingResultId === sig.serverSignalId);

            return (
              <div
                key={sig.id || index}
                className="bg-slate-950 border border-slate-800 hover:border-slate-700 transition rounded-xl p-3 space-y-2.5 text-xs"
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  {/* 1. Asset & Direction */}
                  <div className="flex items-center gap-3 min-w-[170px]">
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center font-black text-xs shrink-0 ${
                        isCall
                          ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-400'
                          : 'bg-rose-500/15 border border-rose-500/30 text-rose-400'
                      }`}
                    >
                      {isCall ? (
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 10l7-7m0 0l7 7m-7-7v18" />
                        </svg>
                      ) : (
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 14l-7 7m0 0l-7-7m7 7V3" />
                        </svg>
                      )}
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-white text-xs">{sig.asset}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300 font-semibold border border-slate-700">
                          {formatHistoryHorizonLabel(sig.expiry || sig.timeframe)}
                        </span>
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-900 text-slate-400 border border-slate-800">
                          {profileLabel}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400 mt-0.5">
                        <span className={isCall ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                          {sig.direction}
                        </span>
                        <span>&bull;</span>
                        <span className="text-slate-500">{formatTime(sig.generatedAt)}</span>
                        <span>&bull;</span>
                        <span className="text-slate-300">
                          {sig.direction === 'WAIT'
                            ? 'WAIT (No trade)'
                            : sig.strength
                            ? `Strength: ${sig.strength}`
                            : 'Recorded'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 2. Entry Strike & Target / Exit */}
                  <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
                    <div>
                      <span className="text-[10px] text-slate-500 block uppercase">Entry</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-slate-100">{sig.entryPrice.toFixed(rowSpec.decimals)}</span>
                        {sig.entrySource === 'client' && (
                          <span
                            title="Server entry tick was unavailable within 5s; using live client tick at entry lock."
                            className="text-[9px] px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-500/40 text-amber-300 font-semibold"
                          >
                            unverified entry
                          </span>
                        )}
                      </div>
                      <span className="block text-[10px] text-slate-400">
                        {sig.entryEpoch
                          ? formatTimeHHMMSS(sig.entryEpoch * 1000)
                          : formatTimeHHMMSS(sig.generatedAt)}
                      </span>
                    </div>
                    {sig.targetPrice && (
                      <div>
                        <span className="text-[10px] text-slate-500 block uppercase">Target</span>
                        <span className="font-bold text-amber-300/90">{sig.targetPrice.toFixed(rowSpec.decimals)}</span>
                      </div>
                    )}
                    <div>
                      <span className="text-[10px] text-slate-500 block uppercase">Exit</span>
                      <span className="font-bold text-slate-200">
                        {typeof sig.settlementPrice === 'number' && Number.isFinite(sig.settlementPrice)
                          ? sig.settlementPrice.toFixed(rowSpec.decimals)
                          : '—'}
                      </span>
                      <span className="block text-[10px] text-slate-400">
                        {sig.settledAt
                          ? formatTimeHHMMSS(sig.settledAt)
                          : sig.expiryEpoch
                          ? formatTimeHHMMSS(sig.expiryEpoch * 1000)
                          : '—'}
                      </span>
                    </div>
                  </div>

                  {/* 3. Sparkline Chart Visualization */}
                  <div className="hidden sm:block">
                    {renderSparkline(sig.sparkline, sig.entryPrice, sig.direction, sig.outcome)}
                  </div>

                  {/* 4. Server-Verified Outcome Badge (read-only) */}
                  <div className="flex flex-col items-start md:items-end gap-1 shrink-0 tabular-nums">
                    {(() => {
                      const rowUnit = rowSpec.distanceUnit;
                      const unitWord = typeof sig.pipDiff === 'number' ? formatDistanceUnitWord(sig.pipDiff, rowUnit) : rowUnit;
                      const diffLabel =
                        typeof sig.pipDiff === 'number'
                          ? rowUnit === 'price'
                            ? `${sig.pipDiff > 0 ? '+' : ''}${(sig.pipDiff * rowSpec.pipSize).toFixed(rowSpec.decimals)}`
                            : `${sig.pipDiff > 0 ? '+' : ''}${sig.pipDiff} ${unitWord}`
                          : '';
                      const rLabel =
                        typeof sig.rMultiple === 'number' && Number.isFinite(sig.rMultiple)
                          ? `${sig.rMultiple >= 0 ? '+' : ''}${sig.rMultiple.toFixed(2)}R`
                          : '';

                      if (sig.integrityFlagged) {
                        return (
                          <div
                            title="Entry price deviated > 0.3 ATR from Deriv market price; excluded from stats"
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-950/40 border border-amber-500/40 text-amber-300 text-[11px] font-bold"
                          >
                            <span>Server result: FLAGGED (EXCLUDED)</span>
                          </div>
                        );
                      }
                      if (isWin) {
                        return (
                          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs font-black">
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" />
                            </svg>
                            <span>Server result: WON</span>
                            {(rLabel || diffLabel) && (
                              <span className="text-[10px] opacity-85">({rLabel || diffLabel})</span>
                            )}
                          </div>
                        );
                      }
                      if (isDraw) {
                        return (
                          <div
                            title="Settlement price matched entry price. Ties settle as DRAW and count as a loss."
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 border border-rose-500/30 text-rose-300 text-xs font-bold"
                          >
                            <span>Server result: DRAW (LOSS)</span>
                          </div>
                        );
                      }
                      if (isLoss) {
                        return (
                          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-400 text-xs font-black">
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                            <span>Server result: LOST</span>
                            {(rLabel || diffLabel) && (
                              <span className="text-[10px] opacity-85">({rLabel || diffLabel})</span>
                            )}
                          </div>
                        );
                      }
                      return (
                        <span
                          title="Evaluated objectively on the server from Deriv feed at expiry or TP1/SL"
                          className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800 text-slate-200 border border-slate-700"
                        >
                          {statusText}
                        </span>
                      );
                    })()}
                  </div>
                </div>

                {/* Private Self-Reported Trade Result Row */}
                {canMarkMyResult && (
                  <div className="pt-2 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <span className="text-[11px] text-slate-400 font-sans block">
                        Your own record (private, not verified)
                      </span>
                      {hasUserResultConflict && (
                        <span className="text-[11px] text-amber-300 font-sans block">
                          Your result differs from the market result (broker price/timing can differ)
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'WON', label: 'I won', activeCls: 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300' },
                          { id: 'LOST', label: 'I lost', activeCls: 'bg-rose-500/20 border-rose-500/50 text-rose-300' },
                          { id: 'NOT_TAKEN', label: "I didn't take it", activeCls: 'bg-slate-700 border-slate-500 text-white' },
                        ] as const
                      ).map((opt) => {
                        const isSelected = sig.userResult === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={isSavingThis}
                            onClick={() => onSetUserResult?.(sig, opt.id)}
                            aria-pressed={isSelected}
                            className={`min-h-[44px] px-3 py-1.5 rounded-lg border text-[11px] font-bold transition cursor-pointer disabled:opacity-60 ${
                              isSelected
                                ? opt.activeCls
                                : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {/* Load More Pagination */}
          {hasMore && (
            <div className="pt-2 text-center">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + 10)}
                className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold transition border border-slate-700 cursor-pointer"
              >
                Load More ({filteredList.length - visibleCount} remaining)
              </button>
            </div>
          )}
        </div>
      )}

      <p className="text-[11px] font-sans text-slate-400 border-t border-slate-800/80 pt-3">
        {SIGNAL_INFO_DISCLAIMER}
      </p>
    </div>
  );
}
