/**
 * performanceHistory.ts — Pure Stage 4C helpers for Public Performance Ledger
 * and the user's server-settled "My history" screen.
 *
 * Strictly enforces:
 *  - Groups with < 30 settled signals never display performance percentages ("not enough data yet").
 *  - DRAW counts as a loss in win-rate and streak statistics.
 *  - Integrity-flagged signals (> 0.3 ATR entry drift) are excluded from all statistics.
 *  - Confidence calibration observed hit rates are hidden unless profile has >= 200 settled signals.
 */

export const MIN_PUBLIC_SAMPLE_SIZE = 30;
export const MIN_CALIBRATION_SAMPLE_SIZE = 200;

export interface PublicPerformanceStatRow {
  profile: 'BINARY_QUICK' | 'MT5';
  asset: string;
  settled_count: number;
  wins: number;
  losses: number;
  draws: number;
  first_signal_at: string;
  last_signal_at: string;
  win_rate_pct: number;
  ci95_low_pct: number;
  ci95_high_pct: number;
  avg_payout_pct: number | null;
  break_even_win_rate_pct: number | null;
  avg_r: number | null;
  r_ci95_low: number | null;
  r_ci95_high: number | null;
}

export interface PublicConfidenceCalibrationRow {
  profile: 'BINARY_QUICK' | 'MT5';
  strength: 'Low' | 'Medium' | 'High';
  settled_count: number;
  wins: number;
  losses: number;
  win_rate_pct: number;
  ci95_low_pct: number;
  ci95_high_pct: number;
}

export interface UserSignalHistoryRow {
  id: string;
  asset: string;
  timeframe: string;
  expiry: string | null;
  direction: 'CALL' | 'PUT' | 'BUY' | 'SELL' | 'WAIT';
  profile: 'BINARY_QUICK' | 'MT5';
  platform: string | null;
  entry_price: number;
  entry_epoch?: number | null;
  entry_source?: 'server' | 'client' | null;
  stop_loss: number | null;
  take_profit_1: number | null;
  strength: 'Low' | 'Medium' | 'High' | null;
  payout_pct: number | null;
  expiry_epoch: number | null;
  created_at: string;
  settled_at: string | null;
  outcome: 'WIN' | 'LOSS' | 'DRAW' | null;
  settlement_price: number | null;
  r_multiple: number | null;
  settled_reason: string | null;
  integrity_flagged: boolean;
  integrity_reason: string | null;
  user_result?: 'WON' | 'LOST' | 'NOT_TAKEN' | null;
  user_result_at?: string | null;
}

export interface MyHistoryFilter {
  profile: 'ALL' | 'BINARY_QUICK' | 'MT5';
  outcome: 'ALL' | 'WIN' | 'LOSS' | 'DRAW' | 'PENDING' | 'FLAGGED';
  search: string;
}

export interface MyHistorySummary {
  totalActionable: number;
  settledCount: number;
  pendingCount: number;
  flaggedCount: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePct: number | null;
  mt5SettledCount: number;
  mt5TotalR: number | null;
  mt5AvgR: number | null;
  binarySettledCount: number;
  binaryNetUnitsPer100: number | null;
  currentStreak: { type: 'WIN' | 'LOSS' | 'NONE'; count: number };
  longestWinStreak: number;
  longestLossStreak: number;
}

export function normalizePerformanceRows(
  rawRows: readonly Partial<PublicPerformanceStatRow>[]
): PublicPerformanceStatRow[] {
  const valid: PublicPerformanceStatRow[] = [];
  for (const r of rawRows) {
    const count = Number(r.settled_count ?? 0);
    if (!Number.isFinite(count) || count < MIN_PUBLIC_SAMPLE_SIZE) continue;
    const profile = r.profile === 'MT5' ? 'MT5' : 'BINARY_QUICK';
    valid.push({
      profile,
      asset: String(r.asset || ''),
      settled_count: count,
      wins: Number(r.wins ?? 0),
      losses: Number(r.losses ?? 0),
      draws: Number(r.draws ?? 0),
      first_signal_at: String(r.first_signal_at || ''),
      last_signal_at: String(r.last_signal_at || ''),
      win_rate_pct: Number(r.win_rate_pct ?? 0),
      ci95_low_pct: Number(r.ci95_low_pct ?? 0),
      ci95_high_pct: Number(r.ci95_high_pct ?? 0),
      avg_payout_pct: r.avg_payout_pct !== null && r.avg_payout_pct !== undefined ? Number(r.avg_payout_pct) : null,
      break_even_win_rate_pct:
        r.break_even_win_rate_pct !== null && r.break_even_win_rate_pct !== undefined
          ? Number(r.break_even_win_rate_pct)
          : null,
      avg_r: r.avg_r !== null && r.avg_r !== undefined ? Number(r.avg_r) : null,
      r_ci95_low: r.r_ci95_low !== null && r.r_ci95_low !== undefined ? Number(r.r_ci95_low) : null,
      r_ci95_high: r.r_ci95_high !== null && r.r_ci95_high !== undefined ? Number(r.r_ci95_high) : null,
    });
  }
  return valid;
}

export function normalizeCalibrationRows(
  rawRows: readonly Partial<PublicConfidenceCalibrationRow>[]
): Record<'BINARY_QUICK' | 'MT5', PublicConfidenceCalibrationRow[]> {
  const grouped: Record<'BINARY_QUICK' | 'MT5', PublicConfidenceCalibrationRow[]> = {
    BINARY_QUICK: [],
    MT5: [],
  };

  for (const r of rawRows) {
    const profile = r.profile === 'MT5' ? 'MT5' : 'BINARY_QUICK';
    if (r.strength !== 'Low' && r.strength !== 'Medium' && r.strength !== 'High') continue;
    grouped[profile].push({
      profile,
      strength: r.strength,
      settled_count: Number(r.settled_count ?? 0),
      wins: Number(r.wins ?? 0),
      losses: Number(r.losses ?? 0),
      win_rate_pct: Number(r.win_rate_pct ?? 0),
      ci95_low_pct: Number(r.ci95_low_pct ?? 0),
      ci95_high_pct: Number(r.ci95_high_pct ?? 0),
    });
  }

  for (const profile of ['BINARY_QUICK', 'MT5'] as const) {
    const totalForProfile = grouped[profile].reduce((acc, item) => acc + item.settled_count, 0);
    if (totalForProfile < MIN_CALIBRATION_SAMPLE_SIZE) {
      grouped[profile] = [];
    }
  }

  return grouped;
}

export function filterUserSignalRows(
  rows: readonly UserSignalHistoryRow[],
  filter: MyHistoryFilter
): UserSignalHistoryRow[] {
  const searchClean = filter.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (row.direction === 'WAIT') return false;
    if (filter.profile !== 'ALL' && row.profile !== filter.profile) return false;
    if (filter.outcome === 'FLAGGED') {
      if (!row.integrity_flagged) return false;
    } else if (filter.outcome === 'PENDING') {
      if (row.settled_at !== null || row.outcome !== null) return false;
    } else if (filter.outcome !== 'ALL') {
      if (row.outcome !== filter.outcome) return false;
    }
    if (searchClean) {
      const hay = `${row.asset} ${row.platform || ''} ${row.timeframe} ${row.direction}`.toLowerCase();
      if (!hay.includes(searchClean)) return false;
    }
    return true;
  });
}

export function computeMyHistorySummary(rows: readonly UserSignalHistoryRow[]): MyHistorySummary {
  const actionable = rows.filter((r) => r.direction !== 'WAIT');
  const flaggedCount = actionable.filter((r) => r.integrity_flagged).length;
  const pendingCount = actionable.filter((r) => !r.settled_at || !r.outcome).length;

  // Exclude integrity-flagged signals from win-rate, P/L, R, and streak calculations
  const settledClean = actionable
    .filter(
      (r) =>
        !r.integrity_flagged &&
        Boolean(r.settled_at) &&
        (r.outcome === 'WIN' || r.outcome === 'LOSS' || r.outcome === 'DRAW')
    )
    .sort((a, b) => {
      const ta = Date.parse(a.created_at);
      const tb = Date.parse(b.created_at);
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });

  let wins = 0;
  let losses = 0;
  let draws = 0;
  let longestWinStreak = 0;
  let longestLossStreak = 0;
  let runningWin = 0;
  let runningLoss = 0;

  let mt5Count = 0;
  let mt5RSum = 0;
  let binaryCount = 0;
  let binaryNet = 0;

  for (const r of settledClean) {
    if (r.outcome === 'WIN') {
      wins += 1;
      runningWin += 1;
      runningLoss = 0;
      if (runningWin > longestWinStreak) longestWinStreak = runningWin;
    } else {
      // DRAW counts as a loss in statistics
      losses += 1;
      if (r.outcome === 'DRAW') draws += 1;
      runningLoss += 1;
      runningWin = 0;
      if (runningLoss > longestLossStreak) longestLossStreak = runningLoss;
    }

    if (r.profile === 'MT5') {
      if (typeof r.r_multiple === 'number' && Number.isFinite(r.r_multiple)) {
        mt5Count += 1;
        mt5RSum += r.r_multiple;
      }
    } else {
      binaryCount += 1;
      const payout = typeof r.payout_pct === 'number' && r.payout_pct > 0 ? r.payout_pct : 85;
      binaryNet += r.outcome === 'WIN' ? payout : -100;
    }
  }

  let currentStreak: MyHistorySummary['currentStreak'] = { type: 'NONE', count: 0 };
  if (settledClean.length > 0) {
    const last = settledClean[settledClean.length - 1];
    const isLastWin = last.outcome === 'WIN';
    let streakLen = 0;
    for (let i = settledClean.length - 1; i >= 0; i--) {
      const curIsWin = settledClean[i].outcome === 'WIN';
      if (curIsWin === isLastWin) streakLen += 1;
      else break;
    }
    currentStreak = { type: isLastWin ? 'WIN' : 'LOSS', count: streakLen };
  }

  const settledCount = settledClean.length;
  return {
    totalActionable: actionable.length,
    settledCount,
    pendingCount,
    flaggedCount,
    wins,
    losses,
    draws,
    winRatePct: settledCount > 0 ? parseFloat(((wins / settledCount) * 100).toFixed(2)) : null,
    mt5SettledCount: mt5Count,
    mt5TotalR: mt5Count > 0 ? parseFloat(mt5RSum.toFixed(3)) : null,
    mt5AvgR: mt5Count > 0 ? parseFloat((mt5RSum / mt5Count).toFixed(3)) : null,
    binarySettledCount: binaryCount,
    binaryNetUnitsPer100: binaryCount > 0 ? parseFloat(binaryNet.toFixed(2)) : null,
    currentStreak,
    longestWinStreak,
    longestLossStreak,
  };
}

export interface MyRecordedSummary {
  totalMarked: number;
  wonCount: number;
  lostCount: number;
  notTakenCount: number;
  unmarkedCount: number;
  selfReportedWinRatePct: number | null;
}

/**
 * Computes the user's private self-recorded summary ONLY from `user_result`.
 * Kept strictly separate from server-verified market statistics.
 */
export function computeMyRecordedSummary(rows: readonly UserSignalHistoryRow[]): MyRecordedSummary {
  const actionable = rows.filter((r) => r.direction !== 'WAIT');
  let wonCount = 0;
  let lostCount = 0;
  let notTakenCount = 0;
  let unmarkedCount = 0;

  for (const row of actionable) {
    if (row.user_result === 'WON') wonCount += 1;
    else if (row.user_result === 'LOST') lostCount += 1;
    else if (row.user_result === 'NOT_TAKEN') notTakenCount += 1;
    else unmarkedCount += 1;
  }

  const takenTotal = wonCount + lostCount;
  return {
    totalMarked: wonCount + lostCount + notTakenCount,
    wonCount,
    lostCount,
    notTakenCount,
    unmarkedCount,
    selfReportedWinRatePct:
      takenTotal > 0 ? parseFloat(((wonCount / takenTotal) * 100).toFixed(1)) : null,
  };
}

function escapeCsvCell(value: string): string {
  const clean = value ?? '';
  const safe = /^[=+\-@\t\r]/.test(clean) ? `'${clean}` : clean;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildMyHistoryCsv(rows: readonly UserSignalHistoryRow[]): string {
  const header = [
    'id',
    'created_at',
    'profile',
    'asset',
    'timeframe',
    'direction',
    'strength',
    'entry_price',
    'entry_epoch',
    'entry_source',
    'stop_loss',
    'take_profit_1',
    'settlement_price',
    'outcome',
    'r_multiple',
    'payout_pct',
    'settled_at',
    'settled_reason',
    'integrity_flagged',
    'integrity_reason',
  ].join(',');

  const lines = rows.map((r) =>
    [
      escapeCsvCell(r.id),
      escapeCsvCell(r.created_at),
      escapeCsvCell(r.profile),
      escapeCsvCell(r.asset),
      escapeCsvCell(r.expiry || r.timeframe),
      escapeCsvCell(r.direction),
      escapeCsvCell(r.strength || ''),
      String(r.entry_price),
      r.entry_epoch === null || r.entry_epoch === undefined ? '' : String(r.entry_epoch),
      escapeCsvCell(r.entry_source || ''),
      r.stop_loss === null ? '' : String(r.stop_loss),
      r.take_profit_1 === null ? '' : String(r.take_profit_1),
      r.settlement_price === null ? '' : String(r.settlement_price),
      escapeCsvCell(r.outcome || 'PENDING'),
      r.r_multiple === null ? '' : String(r.r_multiple),
      r.payout_pct === null ? '' : String(r.payout_pct),
      escapeCsvCell(r.settled_at || ''),
      escapeCsvCell(r.settled_reason || ''),
      r.integrity_flagged ? 'true' : 'false',
      escapeCsvCell(r.integrity_reason || ''),
    ].join(',')
  );

  return [header, ...lines].join('\n');
}
