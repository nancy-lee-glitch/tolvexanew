import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { UserProfile } from '../types.ts';
import { useBrand } from '../utils/brand.ts';
import { isVipUserActive } from '../utils/billingLogic.ts';
import { resolveAssetPipSpec } from '../utils/instrumentMeta.ts';
import {
  fetchUserSignalHistory,
  requestSignalSettlement,
  setMyTradeResultWithSupabase,
} from '../utils/supabaseClient.ts';
import {
  buildMyHistoryCsv,
  computeMyHistorySummary,
  computeMyRecordedSummary,
  filterUserSignalRows,
  type MyHistoryFilter,
  type UserSignalHistoryRow,
} from '../utils/performanceHistory.ts';
import {
  MAX_SETTLEMENT_POLL_ATTEMPTS,
  SETTLEMENT_POLL_INTERVAL_MS,
  formatTimeHHMMSS,
  getSignalStatusLabel,
  mapServerRowToSignalHistoryItem,
  runSettlementPollingPass,
} from '../utils/historyStore.ts';
import { SIGNAL_INFO_DISCLAIMER } from '../utils/resultView.ts';

interface MyHistoryPageProps {
  user: UserProfile | null;
  isVIP?: boolean;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onOpenPricing: () => void;
  onOpenCockpit: () => void;
  onOpenPerformance: () => void;
  initialRows?: UserSignalHistoryRow[];
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

function doesRowUserResultConflict(row: UserSignalHistoryRow): boolean {
  if (row.integrity_flagged) return false;
  if (row.user_result !== 'WON' && row.user_result !== 'LOST') return false;
  if (row.outcome === 'WIN') return row.user_result === 'LOST';
  if (row.outcome === 'LOSS' || row.outcome === 'DRAW') return row.user_result === 'WON';
  return false;
}

function OutcomeBadge({
  row,
  nowMs,
}: {
  row: UserSignalHistoryRow;
  nowMs: number;
}) {
  if (row.integrity_flagged) {
    return (
      <span
        title={row.integrity_reason || 'Entry deviated > 0.3 ATR from Deriv market price'}
        className="inline-flex items-center px-2 py-0.5 rounded bg-amber-950/50 border border-amber-500/40 text-amber-300 font-bold text-[10px]"
      >
        FLAGGED (EXCLUDED)
      </span>
    );
  }
  if (row.outcome === 'WIN') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-bold text-[10px]">
        Server result: WIN
      </span>
    );
  }
  if (row.outcome === 'DRAW') {
    return (
      <span
        title="Settlement price matched entry price; DRAW counts as a loss in statistics."
        className="inline-flex items-center px-2 py-0.5 rounded bg-slate-800 border border-rose-500/30 text-rose-300 font-bold text-[10px]"
      >
        Server result: DRAW (LOSS)
      </span>
    );
  }
  if (row.outcome === 'LOSS') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-400 font-bold text-[10px]">
        Server result: LOSS
      </span>
    );
  }
  const statusLabel = getSignalStatusLabel(
    {
      direction: row.direction,
      outcome: row.outcome,
      integrityFlagged: row.integrity_flagged,
      platformProfile: row.profile,
      expiry: row.expiry || undefined,
      timeframe: row.timeframe,
      generatedAt: Date.parse(row.created_at) || nowMs,
      expiryEpoch: row.expiry_epoch,
    },
    true,
    nowMs
  );
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 font-bold text-[10px]">
      {statusLabel}
    </span>
  );
}

export function MyHistoryPage({
  user,
  isVIP = false,
  onOpenAuth,
  onOpenPricing,
  onOpenCockpit,
  onOpenPerformance,
  initialRows,
}: MyHistoryPageProps) {
  const { siteName } = useBrand();
  const vipActive = isVipUserActive(user) || isVIP;

  const [rows, setRows] = useState<UserSignalHistoryRow[]>(() => initialRows ?? []);
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(user) && initialRows === undefined);
  const [isSettling, setIsSettling] = useState<boolean>(false);
  const [savingResultId, setSavingResultId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [filter, setFilter] = useState<MyHistoryFilter>({
    profile: 'ALL',
    outcome: 'ALL',
    search: '',
  });

  const pollAttemptsRef = useRef<Map<string, number>>(new Map());
  const pollInFlightRef = useRef<boolean>(false);
  const rowsRef = useRef<UserSignalHistoryRow[]>(rows);
  rowsRef.current = rows;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const t = window.setInterval(() => setNowTick(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);

  const loadHistory = useCallback(async () => {
    if (!user?.id) return;
    setIsLoading(true);
    setErrorMsg(null);
    const res = await fetchUserSignalHistory(user.id);
    if (!res.ok) {
      setErrorMsg(res.error || 'Could not load your signal history.');
      setRows([]);
    } else {
      setRows(res.rows);
    }
    setIsLoading(false);
  }, [user?.id]);

  useEffect(() => {
    pollAttemptsRef.current.clear();
    if (!user?.id || initialRows !== undefined) return;
    loadHistory();
  }, [user?.id, initialRows, loadHistory]);

  const runPollingPass = useCallback(async () => {
    if (!user?.id || initialRows !== undefined || pollInFlightRef.current) return;
    const currentRows = rowsRef.current;
    if (currentRows.length === 0) return;

    pollInFlightRef.current = true;
    try {
      const mapped = currentRows.map((r) => mapServerRowToSignalHistoryItem(r));
      const pass = await runSettlementPollingPass({
        items: mapped,
        attemptsBySignalId: pollAttemptsRef.current,
        requestSettle: (signalId) => requestSignalSettlement(signalId),
        maxAttempts: MAX_SETTLEMENT_POLL_ATTEMPTS,
      });

      if (pass.newlySettled.length > 0) {
        const byId = new Map(pass.items.map((item) => [item.id, item]));
        setRows((prev) =>
          prev.map((row) => {
            const updated = byId.get(row.id);
            if (!updated || updated.outcome === 'PENDING' || updated.outcome === 'WAIT') {
              return row;
            }
            return {
              ...row,
              outcome: updated.outcome as UserSignalHistoryRow['outcome'],
              settlement_price:
                typeof updated.settlementPrice === 'number'
                  ? updated.settlementPrice
                  : row.settlement_price,
              settled_at: updated.settledAt ?? row.settled_at,
              r_multiple:
                typeof updated.rMultiple === 'number' ? updated.rMultiple : row.r_multiple,
              integrity_flagged: Boolean(updated.integrityFlagged),
            };
          })
        );
      }
    } finally {
      pollInFlightRef.current = false;
    }
  }, [user?.id, initialRows]);

  useEffect(() => {
    if (!user?.id || initialRows !== undefined) return;
    runPollingPass();

    const intervalId = window.setInterval(() => {
      runPollingPass();
    }, SETTLEMENT_POLL_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        runPollingPass();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [user?.id, initialRows, runPollingPass]);

  const handleServerRefresh = async () => {
    if (!user?.id || isSettling) return;
    setIsSettling(true);
    setStatusNote(null);
    setErrorMsg(null);
    const res = await requestSignalSettlement();
    await loadHistory();
    setIsSettling(false);
    if (res.ok) {
      setStatusNote(
        res.settledCount > 0
          ? `Server verified and settled ${res.settledCount} signal${res.settledCount === 1 ? '' : 's'}.`
          : 'All eligible expired signals are already up to date.'
      );
    } else if (res.error) {
      setErrorMsg(res.error);
    }
  };

  const handleSetUserResult = async (
    row: UserSignalHistoryRow,
    result: 'WON' | 'LOST' | 'NOT_TAKEN'
  ) => {
    if (!user?.id || savingResultId) return;
    setSavingResultId(row.id);
    setErrorMsg(null);
    const res = await setMyTradeResultWithSupabase(row.id, result);
    if (res.ok) {
      setRows((prev) =>
        prev.map((item) =>
          item.id === row.id
            ? {
                ...item,
                user_result: res.userResult ?? result,
                user_result_at: res.userResultAt ?? new Date().toISOString(),
              }
            : item
        )
      );
    } else if (res.error) {
      setErrorMsg(res.error);
    }
    setSavingResultId(null);
  };

  const filteredRows = useMemo(() => filterUserSignalRows(rows, filter), [rows, filter]);
  const summary = useMemo(() => computeMyHistorySummary(rows), [rows]);
  const recordedSummary = useMemo(() => computeMyRecordedSummary(rows), [rows]);

  const handleExportCsv = () => {
    if (!vipActive) {
      onOpenPricing();
      return;
    }
    if (typeof window === 'undefined' || filteredRows.length === 0) return;
    const csv = buildMyHistoryCsv(filteredRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `signal-history-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!user) {
    return (
      <div className="max-w-3xl mx-auto py-8 font-mono text-xs">
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-8 text-center space-y-4">
          <h1 className="text-xl sm:text-2xl font-black text-white">My Signal History</h1>
          <p className="font-sans text-sm text-slate-300 max-w-md mx-auto">
            Sign in to view your logged signals, server-verified expiry outcomes, R-multiple summary, and streaks.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black transition cursor-pointer"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={onOpenPerformance}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold transition cursor-pointer"
            >
              Public Performance &rarr;
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-5 font-mono text-xs animate-in fade-in duration-200">
      {/* Header */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-400">
              Account Verification Log
            </span>
            <h1 className="text-xl sm:text-2xl font-black text-white mt-0.5">
              My Signal History
            </h1>
            <p className="font-sans text-xs sm:text-sm text-slate-400 mt-1">
              {siteName} settles every logged directional signal strictly on the server from Deriv market data.
              Exact ties settle as <strong>DRAW</strong> and count as a loss. Flagged entry mismatches (&gt; 0.3 ATR) are excluded from statistics.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleServerRefresh}
              disabled={isSettling}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-black transition cursor-pointer"
            >
              {isSettling ? 'Checking Deriv...' : 'Settle & Refresh'}
            </button>

            {vipActive ? (
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredRows.length === 0}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-50 border border-cyan-500/40 text-cyan-300 font-bold transition cursor-pointer"
              >
                Export CSV ({filteredRows.length})
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenPricing}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-amber-500/40 text-amber-300 font-bold transition cursor-pointer"
              >
                Export CSV (VIP)
              </button>
            )}

            <button
              type="button"
              onClick={onOpenPerformance}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold transition cursor-pointer"
            >
              Public Ledger
            </button>
          </div>
        </div>

        {statusNote && (
          <div className="px-3 py-2 rounded-xl bg-emerald-950/30 border border-emerald-500/30 text-emerald-300 text-xs">
            {statusNote}
          </div>
        )}
        {errorMsg && (
          <div className="px-3 py-2 rounded-xl bg-rose-950/30 border border-rose-500/40 text-rose-300 text-xs">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Section 1: Verified by market data (strictly separate from user self-reports) */}
      <section aria-labelledby="verified-market-heading" className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <h2 id="verified-market-heading" className="text-xs font-black uppercase tracking-wider text-emerald-400">
            Verified by market data
          </h2>
          <span className="font-sans text-[11px] text-slate-400">
            Server-settled from Deriv ticks and M5 candles
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
            <span className="text-[11px] text-slate-400 uppercase">Settled Win Rate</span>
            <div className="text-xl sm:text-2xl font-black text-white">
              {summary.winRatePct !== null ? `${summary.winRatePct.toFixed(1)}%` : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {summary.wins}W / {summary.losses}L
              {summary.draws > 0 ? ` (${summary.draws} draw)` : ''} &bull; {summary.pendingCount} pending
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
            <span className="text-[11px] text-slate-400 uppercase">MT5 Avg &amp; Total R</span>
            <div
              className={`text-xl sm:text-2xl font-black ${
                (summary.mt5AvgR ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {summary.mt5AvgR !== null
                ? `${summary.mt5AvgR >= 0 ? '+' : ''}${summary.mt5AvgR.toFixed(2)}R`
                : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {summary.mt5SettledCount > 0
                ? `Total ${summary.mt5TotalR !== null && summary.mt5TotalR >= 0 ? '+' : ''}${summary.mt5TotalR?.toFixed(2)}R (${summary.mt5SettledCount} MT5)`
                : 'No settled MT5 trades yet'}
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
            <span className="text-[11px] text-slate-400 uppercase">Quick Expiry Est. Net</span>
            <div
              className={`text-xl sm:text-2xl font-black ${
                (summary.binaryNetUnitsPer100 ?? 0) >= 0 ? 'text-cyan-300' : 'text-rose-400'
              }`}
            >
              {summary.binaryNetUnitsPer100 !== null
                ? `${summary.binaryNetUnitsPer100 >= 0 ? '+' : ''}$${summary.binaryNetUnitsPer100.toFixed(0)}`
                : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              {summary.binarySettledCount > 0
                ? `Per $100 stake across ${summary.binarySettledCount} trades`
                : 'No settled binary trades yet'}
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
            <span className="text-[11px] text-slate-400 uppercase">Streaks &amp; Audit</span>
            <div className="text-xl sm:text-2xl font-black text-white">
              {summary.currentStreak.count > 0
                ? `${summary.currentStreak.count}${summary.currentStreak.type === 'WIN' ? 'W' : 'L'}`
                : '—'}
            </div>
            <div className="text-[11px] text-slate-400">
              Max {summary.longestWinStreak}W / {summary.longestLossStreak}L
              {summary.flaggedCount > 0 ? ` • ${summary.flaggedCount} flagged` : ''}
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Your recorded results (completely separate private block) */}
      <section aria-labelledby="your-recorded-heading" className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <h2 id="your-recorded-heading" className="text-xs font-black uppercase tracking-wider text-slate-200">
            Your recorded results
          </h2>
          <span className="font-sans text-[11px] text-slate-400">
            Your own record (private, not verified) &bull; Never mixed into public or verified statistics
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-1">
            <span className="text-[11px] text-slate-400 uppercase">I won</span>
            <div className="text-xl sm:text-2xl font-black text-emerald-400">
              {recordedSummary.wonCount}
            </div>
            <div className="text-[11px] text-slate-500">Marked by you</div>
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-1">
            <span className="text-[11px] text-slate-400 uppercase">I lost</span>
            <div className="text-xl sm:text-2xl font-black text-rose-400">
              {recordedSummary.lostCount}
            </div>
            <div className="text-[11px] text-slate-500">Marked by you</div>
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-1">
            <span className="text-[11px] text-slate-400 uppercase">I didn&apos;t take it</span>
            <div className="text-xl sm:text-2xl font-black text-slate-200">
              {recordedSummary.notTakenCount}
            </div>
            <div className="text-[11px] text-slate-500">
              {recordedSummary.unmarkedCount} unmarked
            </div>
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-1">
            <span className="text-[11px] text-slate-400 uppercase">Self-Reported Ratio</span>
            <div className="text-xl sm:text-2xl font-black text-slate-100">
              {recordedSummary.selfReportedWinRatePct !== null
                ? `${recordedSummary.selfReportedWinRatePct.toFixed(1)}%`
                : '—'}
            </div>
            <div className="text-[11px] text-slate-500">
              Private only ({recordedSummary.totalMarked} recorded)
            </div>
          </div>
        </div>
      </section>

      {/* Filters */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3 flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'ALL', label: 'All Profiles' },
              { id: 'BINARY_QUICK', label: 'Quick Expiry' },
              { id: 'MT5', label: 'MT5' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter((f) => ({ ...f, profile: item.id }))}
              className={`min-h-[44px] sm:min-h-[36px] px-3 py-1 rounded-xl font-bold transition cursor-pointer ${
                filter.profile === item.id
                  ? 'bg-emerald-500 text-slate-950'
                  : 'bg-slate-950 text-slate-300 border border-slate-800 hover:bg-slate-800'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by outcome"
            value={filter.outcome}
            onChange={(e) =>
              setFilter((f) => ({
                ...f,
                outcome: e.target.value as MyHistoryFilter['outcome'],
              }))
            }
            className="min-h-[44px] sm:min-h-[36px] px-3 py-1 rounded-xl bg-slate-950 border border-slate-700 text-slate-200 font-bold focus:outline-none focus:border-emerald-500"
          >
            <option value="ALL">All outcomes</option>
            <option value="WIN">Wins only</option>
            <option value="LOSS">Losses only</option>
            <option value="DRAW">Draws only (counted as loss)</option>
            <option value="PENDING">Pending settlement</option>
            <option value="FLAGGED">Integrity flagged</option>
          </select>

          <input
            type="search"
            value={filter.search}
            onChange={(e) => setFilter((f) => ({ ...f, search: e.target.value }))}
            placeholder="Filter asset or timeframe..."
            className="min-h-[44px] sm:min-h-[36px] w-full sm:w-52 px-3 py-1 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      {/* Records List */}
      {isLoading ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-3">
          <div className="h-12 bg-slate-950 border border-slate-800 rounded-xl" />
          <div className="h-12 bg-slate-950 border border-slate-800 rounded-xl" />
          <div className="h-12 bg-slate-950 border border-slate-800 rounded-xl" />
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-3">
          <p className="text-sm font-bold text-white">No matching signals found</p>
          <p className="font-sans text-xs text-slate-400 max-w-md mx-auto">
            {rows.length === 0
              ? 'Run a scan in the Setup Scanner to log your first signal. Every actionable signal is settled automatically by the server.'
              : 'Adjust your profile, outcome, or asset search filters above.'}
          </p>
          {rows.length === 0 && (
            <button
              type="button"
              onClick={onOpenCockpit}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black transition cursor-pointer"
            >
              Open Setup Scanner
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="md:hidden space-y-2.5 tabular-nums">
            {filteredRows.map((row) => {
              const spec = resolveAssetPipSpec({ symbol: row.asset, name: row.asset });
              const hasConflict = doesRowUserResultConflict(row);
              return (
                <div
                  key={row.id}
                  className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-black text-white text-sm">{row.asset}</span>
                      <span className="ml-2 text-[11px] text-cyan-300 font-bold">
                        {row.direction} &bull; {row.expiry || row.timeframe}
                      </span>
                    </div>
                    <OutcomeBadge row={row} nowMs={nowTick} />
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-[11px] bg-slate-950 border border-slate-800 rounded-xl p-2">
                    <div>
                      <span className="text-slate-500 block">Entry</span>
                      <span className="text-slate-200 font-bold">{row.entry_price.toFixed(spec.decimals)}</span>
                      <span className="block text-[10px] text-slate-400">
                        {row.entry_epoch
                          ? formatTimeHHMMSS(row.entry_epoch * 1000)
                          : formatTimeHHMMSS(row.created_at)}
                      </span>
                      {row.entry_source === 'client' && (
                        <span className="inline-block mt-0.5 text-[9px] px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-500/40 text-amber-300 font-semibold">
                          unverified entry
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-slate-500 block">Exit price</span>
                      <span className="text-slate-200 font-bold">
                        {row.settlement_price !== null ? row.settlement_price.toFixed(spec.decimals) : '—'}
                      </span>
                      <span className="block text-[10px] text-slate-400">
                        {row.settled_at
                          ? formatTimeHHMMSS(row.settled_at)
                          : row.expiry_epoch
                          ? formatTimeHHMMSS(row.expiry_epoch * 1000)
                          : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Detail</span>
                      <span className="text-slate-200 font-bold">
                        {row.r_multiple !== null
                          ? `${row.r_multiple >= 0 ? '+' : ''}${row.r_multiple.toFixed(2)}R`
                          : row.settled_reason || '—'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>{row.profile === 'MT5' ? 'MT5' : 'Quick Expiry'}</span>
                    <span>Opened: {formatDateTime(row.created_at)}</span>
                  </div>

                  {row.integrity_flagged && row.integrity_reason && (
                    <p className="text-[11px] text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-lg px-2.5 py-1.5">
                      Excluded: {row.integrity_reason}
                    </p>
                  )}

                  {/* Private My Result Buttons */}
                  <div className="pt-2 border-t border-slate-800 space-y-2">
                    <div className="text-[11px] text-slate-400 font-sans">
                      Your own record (private, not verified)
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'WON', label: 'I won', activeCls: 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300' },
                          { id: 'LOST', label: 'I lost', activeCls: 'bg-rose-500/20 border-rose-500/50 text-rose-300' },
                          { id: 'NOT_TAKEN', label: "I didn't take it", activeCls: 'bg-slate-700 border-slate-500 text-white' },
                        ] as const
                      ).map((opt) => {
                        const isSelected = row.user_result === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={savingResultId === row.id}
                            onClick={() => handleSetUserResult(row, opt.id)}
                            aria-pressed={isSelected}
                            className={`min-h-[44px] px-2 py-1.5 rounded-lg border text-[11px] font-bold transition cursor-pointer disabled:opacity-60 ${
                              isSelected
                                ? opt.activeCls
                                : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    {hasConflict && (
                      <p className="text-[11px] text-amber-300 font-sans">
                        Your result differs from the market result (broker price/timing can differ)
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse tabular-nums">
                <thead>
                  <tr className="bg-slate-950 border-b border-slate-800 text-[11px] uppercase text-slate-400">
                    <th className="py-3 px-4 font-bold">Opened</th>
                    <th className="py-3 px-4 font-bold">Profile</th>
                    <th className="py-3 px-4 font-bold">Asset</th>
                    <th className="py-3 px-4 font-bold">Setup</th>
                    <th className="py-3 px-4 font-bold text-right">Entry</th>
                    <th className="py-3 px-4 font-bold text-right">Exit Price &amp; Time</th>
                    <th className="py-3 px-4 font-bold text-right">R / Detail</th>
                    <th className="py-3 px-4 font-bold text-right">Server Outcome</th>
                    <th className="py-3 px-4 font-bold">My Result (Private)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-xs">
                  {filteredRows.map((row) => {
                    const spec = resolveAssetPipSpec({ symbol: row.asset, name: row.asset });
                    const hasConflict = doesRowUserResultConflict(row);
                    return (
                      <tr key={row.id} className="hover:bg-slate-950/60 transition align-top">
                        <td className="py-3 px-4 text-slate-400 whitespace-nowrap">
                          {formatDateTime(row.created_at)}
                        </td>
                        <td className="py-3 px-4 text-slate-300">
                          {row.profile === 'MT5' ? 'MT5' : 'Quick Expiry'}
                        </td>
                        <td className="py-3 px-4 font-black text-white">{row.asset}</td>
                        <td className="py-3 px-4">
                          <span
                            className={
                              row.direction === 'CALL' || row.direction === 'BUY'
                                ? 'text-emerald-400 font-bold'
                                : 'text-rose-400 font-bold'
                            }
                          >
                            {row.direction}
                          </span>{' '}
                          <span className="text-slate-400">({row.expiry || row.timeframe})</span>
                        </td>
                        <td className="py-3 px-4 text-right text-slate-200">
                          <div>{row.entry_price.toFixed(spec.decimals)}</div>
                          <div className="text-[10px] text-slate-400 whitespace-nowrap">
                            {row.entry_epoch
                              ? formatTimeHHMMSS(row.entry_epoch * 1000)
                              : formatTimeHHMMSS(row.created_at)}
                          </div>
                          {row.entry_source === 'client' && (
                            <span className="inline-block mt-0.5 text-[9px] px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-500/40 text-amber-300 font-semibold whitespace-nowrap">
                              unverified entry
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-200">
                          <div>
                            {row.settlement_price !== null
                              ? row.settlement_price.toFixed(spec.decimals)
                              : '—'}
                          </div>
                          <div className="text-[10px] text-slate-400 whitespace-nowrap">
                            {row.settled_at
                              ? formatTimeHHMMSS(row.settled_at)
                              : row.expiry_epoch
                              ? formatTimeHHMMSS(row.expiry_epoch * 1000)
                              : '—'}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right text-slate-300">
                          {row.r_multiple !== null
                            ? `${row.r_multiple >= 0 ? '+' : ''}${row.r_multiple.toFixed(2)}R`
                            : row.settled_reason || '—'}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <OutcomeBadge row={row} nowMs={nowTick} />
                        </td>
                        <td className="py-3 px-4 min-w-[265px]">
                          <div className="space-y-1.5">
                            <span className="block text-[10px] text-slate-400 font-sans">
                              Your own record (private, not verified)
                            </span>
                            <div className="flex items-center gap-1">
                              {(
                                [
                                  { id: 'WON', label: 'I won', activeCls: 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300' },
                                  { id: 'LOST', label: 'I lost', activeCls: 'bg-rose-500/20 border-rose-500/50 text-rose-300' },
                                  { id: 'NOT_TAKEN', label: "I didn't take it", activeCls: 'bg-slate-700 border-slate-500 text-white' },
                                ] as const
                              ).map((opt) => {
                                const isSelected = row.user_result === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    disabled={savingResultId === row.id}
                                    onClick={() => handleSetUserResult(row, opt.id)}
                                    aria-pressed={isSelected}
                                    className={`min-h-[44px] px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer disabled:opacity-60 whitespace-nowrap ${
                                      isSelected
                                        ? opt.activeCls
                                        : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                            {hasConflict && (
                              <p className="text-[11px] text-amber-300 font-sans">
                                Your result differs from the market result (broker price/timing can differ)
                              </p>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <p className="text-xs font-sans text-slate-400 border-t border-slate-800 pt-3">
        {SIGNAL_INFO_DISCLAIMER}
      </p>
    </div>
  );
}
