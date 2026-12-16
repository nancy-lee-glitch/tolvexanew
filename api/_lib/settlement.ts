/**
 * api/_lib/settlement.ts — Pure Stage 4C server-verified signal settlement & integrity engine.
 *
 * All settlement outcomes are computed strictly on the server from market data:
 *  - Binary: settled against Deriv tick at expiry epoch (tie -> DRAW, counts as loss in stats).
 *  - MT5: settled chronologically on M5 candles after creation (SL beats TP1 if both in same
 *    candle; unresolved after 48 hours settles at market close of the 48h M5 candle).
 *  - Integrity: flags any signal whose entry_price deviates > 0.3 ATR from market price at
 *    created_at (verified via candles_cache / Deriv M5 candles + exact tick if available).
 */

export type SettledOutcome = 'WIN' | 'LOSS' | 'DRAW';
export type SignalProfileType = 'BINARY_QUICK' | 'MT5';

export interface M5CandleBar {
  open_time: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface SignalRecordForSettlement {
  id: string;
  user_id?: number | null;
  asset: string;
  timeframe: string;
  direction: string;
  entry_price: number;
  target_price?: number | null;
  stop_loss?: number | null;
  take_profit_1?: number | null;
  take_profit_2?: number | null;
  profile?: string | null;
  expiry?: string | null;
  strength?: string | null;
  payout_pct?: number | null;
  entry_epoch?: number | null;
  entry_source?: 'server' | 'client' | null;
  order_kind?: string | null;
  expiry_epoch?: number | null;
  created_at: string;
  settled_at?: string | null;
  outcome?: string | null;
  settlement_price?: number | null;
  r_multiple?: number | null;
  settled_reason?: string | null;
  integrity_flagged?: boolean | null;
  integrity_reason?: string | null;
  inputs_snapshot?: Record<string, unknown> | null;
}

export interface IntegrityCheckResult {
  flagged: boolean;
  reason: string | null;
  atr: number | null;
  referencePrice: number | null;
  deviation: number | null;
  deviationAtr: number | null;
}

export interface BinarySettlementResult {
  settled: boolean;
  outcome?: SettledOutcome;
  settlementPrice?: number;
  settledAtSec?: number;
  settledReason: string;
  rMultiple?: number | null;
}

export interface Mt5SettlementResult {
  settled: boolean;
  outcome?: SettledOutcome;
  settlementPrice?: number;
  settledAtSec?: number;
  settledReason: string;
  rMultiple?: number | null;
}

export const ENTRY_LOCK_DELAY_SECONDS = 6;
export const ENTRY_TICK_TIMEOUT_MS = 5000;
export const MT5_TIMEOUT_HOURS = 48;
export const MT5_TIMEOUT_SECONDS = MT5_TIMEOUT_HOURS * 3600;
export const INTEGRITY_MAX_ATR_DRIFT = 0.3;
export const MIN_PUBLIC_GROUP_SAMPLE = 30;
export const MIN_CONFIDENCE_CALIBRATION_SAMPLE = 200;

export function isSyntheticAssetName(symbolOrName: string | null | undefined): boolean {
  const s = String(symbolOrName || '').trim();
  if (!s) return false;
  return (
    /^(R_|1HZ|BOOM|CRASH|JD\d+|STPRNG|RDBEAR|RDBULL)/i.test(s) ||
    /\b(volatility\s*\d+|boom\s*\d+|crash\s*\d+|jump\s*\d+|step\s*index|range\s*break|synthetic)\b/i.test(s)
  );
}

export function resolveSignalProfile(row: Pick<SignalRecordForSettlement, 'profile' | 'direction'>): SignalProfileType {
  const raw = String(row.profile || '').trim().toUpperCase();
  if (raw === 'BINARY_QUICK' || raw === 'MT5') return raw;
  const dir = String(row.direction || '').trim().toUpperCase();
  return dir === 'BUY' || dir === 'SELL' ? 'MT5' : 'BINARY_QUICK';
}

export function parseExpirySeconds(expiryOrTimeframe: string | null | undefined): number {
  const clean = String(expiryOrTimeframe || '').trim().toLowerCase();
  if (!clean) {
    throw new Error('Unsupported binary expiry: empty expiry string.');
  }
  if (clean === '30s') return 30;
  const minMatch = /^(\d+)m$/.exec(clean) || /^m(\d+)$/.exec(clean);
  if (minMatch) {
    const mins = Number(minMatch[1]);
    if (Number.isInteger(mins) && mins >= 1 && mins <= 60) {
      return mins * 60;
    }
    throw new Error(`Unsupported binary expiry: "${expiryOrTimeframe}" (must be between 1m and 60m).`);
  }
  const hrMatch = /^(\d+)h$/.exec(clean) || /^h(\d+)$/.exec(clean);
  if (hrMatch) {
    const hrs = Number(hrMatch[1]);
    if (Number.isInteger(hrs) && hrs === 1) {
      return 3600;
    }
    throw new Error(`Unsupported binary expiry: "${expiryOrTimeframe}" (max 60m / 1h).`);
  }
  throw new Error(`Unsupported binary expiry: "${expiryOrTimeframe}".`);
}

export function resolveBinaryExpiryEpoch(
  row: Pick<SignalRecordForSettlement, 'created_at' | 'expiry' | 'timeframe' | 'expiry_epoch' | 'entry_epoch'>
): number {
  if (typeof row.expiry_epoch === 'number' && Number.isFinite(row.expiry_epoch) && row.expiry_epoch > 0) {
    return Math.floor(row.expiry_epoch);
  }
  const createdMs = Date.parse(row.created_at);
  const createdSec = Number.isFinite(createdMs) ? Math.floor(createdMs / 1000) : Math.floor(Date.now() / 1000);
  const baseEpochSec =
    typeof row.entry_epoch === 'number' && Number.isFinite(row.entry_epoch) && row.entry_epoch > 0
      ? Math.floor(row.entry_epoch)
      : createdSec;
  let durationSec = 60;
  try {
    durationSec = parseExpirySeconds(row.expiry || row.timeframe);
  } catch {
    durationSec = 60;
  }
  return baseEpochSec + durationSec;
}

export async function fetchTickAtEpochWithTimeout(
  fetchTickFn: (symbol: string, epochSec: number) => Promise<number | null>,
  symbol: string,
  epochSec: number,
  timeoutMs: number = ENTRY_TICK_TIMEOUT_MS
): Promise<{ price: number | null; timedOut: boolean }> {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race<{ price: number | null; timedOut: boolean }>([
      fetchTickFn(symbol, epochSec)
        .then((val) => ({
          price: typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null,
          timedOut: false,
        }))
        .catch(() => ({ price: null, timedOut: false })),
      new Promise<{ price: number | null; timedOut: boolean }>((resolve) => {
        timerId = setTimeout(() => resolve({ price: null, timedOut: true }), Math.max(50, timeoutMs));
      }),
    ]);
    return result;
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

export function computeM5Atr(candles: readonly M5CandleBar[], period = 14): number | null {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const sorted = [...candles].sort((a, b) => a.open_time - b.open_time);
  const trs: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = sorted[i - 1];
    const tr = Math.max(
      cur.h - cur.l,
      Math.abs(cur.h - prev.c),
      Math.abs(cur.l - prev.c)
    );
    if (Number.isFinite(tr) && tr >= 0) {
      trs.push(tr);
    }
  }
  if (trs.length === 0) return null;
  const windowSize = Math.min(period, trs.length);
  const slice = trs.slice(-windowSize);
  const sum = slice.reduce((acc, v) => acc + v, 0);
  const atr = sum / slice.length;
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}

/**
 * Verifies entry_price against candles_cache M5 bars (and optional exact tick) at created_at.
 * Any deviation > 0.3 * ATR flags the signal so it is permanently excluded from statistics.
 */
export function evaluateEntryIntegrity(params: {
  entryPrice: number;
  createdAtSec: number;
  m5Candles: readonly M5CandleBar[];
  exactTickPrice?: number | null;
}): IntegrityCheckResult {
  const { entryPrice, createdAtSec, m5Candles, exactTickPrice } = params;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    return {
      flagged: true,
      reason: 'Invalid non-positive entry_price.',
      atr: null,
      referencePrice: null,
      deviation: null,
      deviationAtr: null,
    };
  }

  const sorted = [...m5Candles]
    .filter(
      (c) =>
        Number.isFinite(c.open_time) &&
        Number.isFinite(c.h) &&
        Number.isFinite(c.l) &&
        Number.isFinite(c.c)
    )
    .sort((a, b) => a.open_time - b.open_time);

  // Use bars up to creation (including active creation bar) to compute ATR(14)
  const atrBars = sorted.filter((c) => c.open_time <= createdAtSec + 300);
  const atr = computeM5Atr(atrBars.length >= 2 ? atrBars : sorted, 14);

  if (atr === null || atr <= 0) {
    return {
      flagged: false,
      reason: null,
      atr: null,
      referencePrice: exactTickPrice ?? null,
      deviation: null,
      deviationAtr: null,
    };
  }

  // Exact tick comparison when Deriv tick at created_at is available
  if (typeof exactTickPrice === 'number' && Number.isFinite(exactTickPrice) && exactTickPrice > 0) {
    const deviation = Math.abs(entryPrice - exactTickPrice);
    const deviationAtr = deviation / atr;
    if (deviationAtr > INTEGRITY_MAX_ATR_DRIFT) {
      return {
        flagged: true,
        reason: `Entry price ${entryPrice} deviated ${deviationAtr.toFixed(2)} ATR from Deriv tick ${exactTickPrice} (limit ${INTEGRITY_MAX_ATR_DRIFT} ATR).`,
        atr,
        referencePrice: exactTickPrice,
        deviation,
        deviationAtr,
      };
    }
    return {
      flagged: false,
      reason: null,
      atr,
      referencePrice: exactTickPrice,
      deviation,
      deviationAtr,
    };
  }

  // Find the M5 bar covering createdAtSec: [open_time, open_time + 300)
  const coveringBar =
    sorted.find((c) => c.open_time <= createdAtSec && createdAtSec < c.open_time + 300) ||
    sorted
      .filter((c) => Math.abs(c.open_time + 150 - createdAtSec) <= 600)
      .sort((a, b) => Math.abs(a.open_time + 150 - createdAtSec) - Math.abs(b.open_time + 150 - createdAtSec))[0];

  if (!coveringBar) {
    return {
      flagged: false,
      reason: null,
      atr,
      referencePrice: null,
      deviation: null,
      deviationAtr: null,
    };
  }

  const lowBound = Math.min(coveringBar.l, coveringBar.o, coveringBar.c);
  const highBound = Math.max(coveringBar.h, coveringBar.o, coveringBar.c);
  let deviation = 0;
  if (entryPrice < lowBound) {
    deviation = lowBound - entryPrice;
  } else if (entryPrice > highBound) {
    deviation = entryPrice - highBound;
  }

  const deviationAtr = deviation / atr;
  if (deviationAtr > INTEGRITY_MAX_ATR_DRIFT) {
    return {
      flagged: true,
      reason: `Entry price ${entryPrice} fell outside cached M5 range [${lowBound}, ${highBound}] by ${deviationAtr.toFixed(2)} ATR (limit ${INTEGRITY_MAX_ATR_DRIFT} ATR).`,
      atr,
      referencePrice: coveringBar.c,
      deviation,
      deviationAtr,
    };
  }

  return {
    flagged: false,
    reason: null,
    atr,
    referencePrice: coveringBar.c,
    deviation,
    deviationAtr,
  };
}

/**
 * Resolves a binary CALL/PUT signal against the expiry settlement price.
 * An exact tie settles as DRAW (which counts as a loss in statistics).
 */
export function resolveBinarySettlement(params: {
  direction: 'CALL' | 'PUT';
  entryPrice: number;
  settlementPrice: number;
  expiryEpochSec: number;
  payoutPct?: number | null;
}): BinarySettlementResult {
  const { direction, entryPrice, settlementPrice, expiryEpochSec, payoutPct } = params;
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(settlementPrice) || settlementPrice <= 0) {
    return { settled: false, settledReason: 'INVALID_PRICE' };
  }

  const tieTolerance = 1e-10;
  if (Math.abs(settlementPrice - entryPrice) <= tieTolerance) {
    return {
      settled: true,
      outcome: 'DRAW',
      settlementPrice,
      settledAtSec: expiryEpochSec,
      settledReason: 'TIE_DRAW',
      rMultiple: -1,
    };
  }

  const isWin =
    direction === 'CALL'
      ? settlementPrice > entryPrice
      : settlementPrice < entryPrice;

  const effPayout = typeof payoutPct === 'number' && payoutPct > 0 && payoutPct <= 100 ? payoutPct : 85;
  const rMult = isWin ? parseFloat((effPayout / 100).toFixed(4)) : -1;

  return {
    settled: true,
    outcome: isWin ? 'WIN' : 'LOSS',
    settlementPrice,
    settledAtSec: expiryEpochSec,
    settledReason: 'EXPIRY_TICK',
    rMultiple: rMult,
  };
}

/**
 * Resolves an MT5 BUY/SELL signal chronologically on M5 candles after creation.
 * - Conservative same-candle rule: if SL and TP1 are both touched inside the same M5 bar, SL wins (LOSS).
 * - If neither SL nor TP1 is hit within 48 hours of creation, settles at the close price of the M5 bar
 *   at/just before the +48h mark.
 */
export function resolveMt5Settlement(params: {
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  createdAtSec: number;
  nowSec: number;
  m5Candles: readonly M5CandleBar[];
}): Mt5SettlementResult {
  const { direction, entryPrice, stopLoss, takeProfit1, createdAtSec, nowSec, m5Candles } = params;

  const slDistance = Math.abs(entryPrice - stopLoss);
  if (!(slDistance > 0) || !Number.isFinite(takeProfit1) || takeProfit1 <= 0) {
    return { settled: false, settledReason: 'INVALID_MT5_LEVELS' };
  }

  const deadlineSec = createdAtSec + MT5_TIMEOUT_SECONDS;
  const sorted = [...m5Candles]
    .filter((c) => Number.isFinite(c.open_time) && c.open_time + 300 > createdAtSec && c.open_time < deadlineSec)
    .sort((a, b) => a.open_time - b.open_time);

  let lastBarBeforeDeadline: M5CandleBar | null = null;

  for (const bar of sorted) {
    lastBarBeforeDeadline = bar;
    const slHit = direction === 'BUY' ? bar.l <= stopLoss : bar.h >= stopLoss;
    const tpHit = direction === 'BUY' ? bar.h >= takeProfit1 : bar.l <= takeProfit1;

    // Conservative tie-breaker: SL takes precedence whenever both SL & TP1 touch within the same M5 candle
    if (slHit) {
      return {
        settled: true,
        outcome: 'LOSS',
        settlementPrice: stopLoss,
        settledAtSec: bar.open_time + 300,
        settledReason: tpHit ? 'SL_FIRST_SAME_CANDLE' : 'SL',
        rMultiple: -1,
      };
    }

    if (tpHit) {
      const tpR = parseFloat((Math.abs(takeProfit1 - entryPrice) / slDistance).toFixed(4));
      return {
        settled: true,
        outcome: 'WIN',
        settlementPrice: takeProfit1,
        settledAtSec: bar.open_time + 300,
        settledReason: 'TP1',
        rMultiple: tpR,
      };
    }
  }

  if (nowSec < deadlineSec) {
    return { settled: false, settledReason: 'STILL_OPEN' };
  }

  if (!lastBarBeforeDeadline) {
    return { settled: false, settledReason: 'MISSING_M5_CANDLES_FOR_TIMEOUT' };
  }

  // Ensure we actually have candle coverage up to at least 47h (or deadline) before timing out at market
  if (lastBarBeforeDeadline.open_time + 300 < deadlineSec - 1800) {
    return { settled: false, settledReason: 'INCOMPLETE_48H_CANDLES' };
  }

  const exitClose = lastBarBeforeDeadline.c;
  const rawMove = direction === 'BUY' ? exitClose - entryPrice : entryPrice - exitClose;
  const rMultiple = parseFloat((rawMove / slDistance).toFixed(4));
  const outcome: SettledOutcome =
    Math.abs(rMultiple) <= 1e-6 ? 'DRAW' : rMultiple > 0 ? 'WIN' : 'LOSS';

  return {
    settled: true,
    outcome,
    settlementPrice: exitClose,
    settledAtSec: deadlineSec,
    settledReason: 'TIMEOUT_48H',
    rMultiple,
  };
}

export function computeWilson95Bounds(wins: number, total: number): [number, number] {
  if (total <= 0) return [0, 0];
  const z = 1.96;
  const p = wins / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  return [
    parseFloat((Math.max(0, center - margin) * 100).toFixed(2)),
    parseFloat((Math.min(1, center + margin) * 100).toFixed(2)),
  ];
}

export interface AggregatedPublicGroup {
  profile: SignalProfileType;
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

export interface AggregatedCalibrationRow {
  profile: SignalProfileType;
  strength: 'Low' | 'Medium' | 'High';
  settled_count: number;
  wins: number;
  losses: number;
  win_rate_pct: number;
  ci95_low_pct: number;
  ci95_high_pct: number;
}

/**
 * Pure reference aggregator matching public.public_performance_stats and
 * public.public_confidence_calibration SQL views (useful for tests & verification).
 */
export function aggregatePublicPerformanceMirror(rows: readonly SignalRecordForSettlement[]): {
  groups: AggregatedPublicGroup[];
  calibration: AggregatedCalibrationRow[];
} {
  const eligible = rows.filter((r) => {
    if (!r.settled_at) return false;
    if (r.outcome !== 'WIN' && r.outcome !== 'LOSS' && r.outcome !== 'DRAW') return false;
    const dir = String(r.direction || '').toUpperCase();
    if (!['CALL', 'PUT', 'BUY', 'SELL'].includes(dir)) return false;
    if (r.integrity_flagged) return false;
    if (isSyntheticAssetName(r.asset)) return false;
    if (r.inputs_snapshot && r.inputs_snapshot.market === 'synthetic_index') return false;
    return true;
  });

  const byKey = new Map<string, { profile: SignalProfileType; asset: string; items: SignalRecordForSettlement[] }>();
  for (const row of eligible) {
    const profile = resolveSignalProfile(row);
    const key = `${profile}::${row.asset}`;
    const entry = byKey.get(key) || { profile, asset: row.asset, items: [] };
    entry.items.push(row);
    byKey.set(key, entry);
  }

  const groups: AggregatedPublicGroup[] = [];
  for (const bucket of byKey.values()) {
    if (bucket.items.length < MIN_PUBLIC_GROUP_SAMPLE) continue;
    const n = bucket.items.length;
    const wins = bucket.items.filter((i) => i.outcome === 'WIN').length;
    const draws = bucket.items.filter((i) => i.outcome === 'DRAW').length;
    // DRAW counts as loss in statistics
    const losses = bucket.items.filter((i) => i.outcome === 'LOSS' || i.outcome === 'DRAW').length;
    const [ciLow, ciHigh] = computeWilson95Bounds(wins, n);
    const sortedDates = bucket.items.map((i) => i.created_at).sort();

    let avgPayout: number | null = null;
    let breakEvenPct: number | null = null;
    let avgR: number | null = null;
    let rCiLow: number | null = null;
    let rCiHigh: number | null = null;

    if (bucket.profile === 'BINARY_QUICK') {
      const payouts = bucket.items.map((i) => (typeof i.payout_pct === 'number' && i.payout_pct > 0 ? i.payout_pct : 85));
      avgPayout = parseFloat((payouts.reduce((a, b) => a + b, 0) / payouts.length).toFixed(2));
      breakEvenPct = parseFloat((100 / (1 + avgPayout / 100)).toFixed(2));
    } else {
      const rs = bucket.items
        .map((i) => i.r_multiple)
        .filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
      if (rs.length > 0) {
        const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
        avgR = parseFloat(mean.toFixed(3));
        if (rs.length >= 2) {
          const variance = rs.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / (rs.length - 1);
          const se = Math.sqrt(variance) / Math.sqrt(rs.length);
          rCiLow = parseFloat((mean - 1.96 * se).toFixed(3));
          rCiHigh = parseFloat((mean + 1.96 * se).toFixed(3));
        }
      }
    }

    groups.push({
      profile: bucket.profile,
      asset: bucket.asset,
      settled_count: n,
      wins,
      losses,
      draws,
      first_signal_at: sortedDates[0],
      last_signal_at: sortedDates[sortedDates.length - 1],
      win_rate_pct: parseFloat(((wins / n) * 100).toFixed(2)),
      ci95_low_pct: ciLow,
      ci95_high_pct: ciHigh,
      avg_payout_pct: avgPayout,
      break_even_win_rate_pct: breakEvenPct,
      avg_r: avgR,
      r_ci95_low: rCiLow,
      r_ci95_high: rCiHigh,
    });
  }

  const profileCounts = new Map<SignalProfileType, number>();
  for (const row of eligible) {
    if (row.strength !== 'Low' && row.strength !== 'Medium' && row.strength !== 'High') continue;
    const p = resolveSignalProfile(row);
    profileCounts.set(p, (profileCounts.get(p) ?? 0) + 1);
  }

  const calibration: AggregatedCalibrationRow[] = [];
  for (const profile of ['BINARY_QUICK', 'MT5'] as const) {
    if ((profileCounts.get(profile) ?? 0) < MIN_CONFIDENCE_CALIBRATION_SAMPLE) continue;
    for (const strength of ['High', 'Medium', 'Low'] as const) {
      const subset = eligible.filter((r) => resolveSignalProfile(r) === profile && r.strength === strength);
      if (subset.length === 0) continue;
      const wins = subset.filter((r) => r.outcome === 'WIN').length;
      const losses = subset.length - wins;
      const [ciLow, ciHigh] = computeWilson95Bounds(wins, subset.length);
      calibration.push({
        profile,
        strength,
        settled_count: subset.length,
        wins,
        losses,
        win_rate_pct: parseFloat(((wins / subset.length) * 100).toFixed(2)),
        ci95_low_pct: ciLow,
        ci95_high_pct: ciHigh,
      });
    }
  }

  return { groups, calibration };
}
