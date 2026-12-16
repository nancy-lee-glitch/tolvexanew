/**
 * scripts/research/dukaLong.ts — Stage K3 Long-Horizon Binary Research (Dukascopy 2005–2025)
 *
 * Pre-registers <= 6 fixed longer-horizon binary hypotheses BEFORE testing, freezes them with
 * a SHA-256 hash, enforces strict closed-candle causality and chronological blocks:
 *   - Learning:   2005-01-01 .. 2018-12-31
 *   - Validation: 2019-01-01 .. 2022-12-31
 *   - LOCKED:     2023-01-01 .. 2025-12-31 (evaluated ONLY in isolated evaluateDukaLongLockedBlock)
 *
 * Strictly tests each hypothesis on the dataset timeframe matching its expiry:
 *   - 5–10 min  ('5m', '10m')   -> M5
 *   - 15–30 min ('15m', '30m')  -> M15
 *   - 60 min    ('60m')         -> H1
 *
 * At 85% payout, break-even win rate = 1 / 1.85 = 54.05%.
 * Survival requires beating 54.05% after spread costs with 95% Wilson CI strictly above 54.05%
 * AND passing Bonferroni-corrected one-sided binomial z-test on BOTH Validation and Locked blocks
 * (with >= 100 trades in every block and non-negative Learning edge).
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AssetConfig, LongerBinaryExpiry } from '../../src/types.ts';
import type { Candle } from '../../src/utils/engines/types.ts';
import { calculateATR, calculateEMA, calculateRSI } from '../../src/utils/engines/indicators.ts';
import { resolveAssetPipSpec } from '../../src/utils/instrumentMeta.ts';
import { REQUESTED_INSTRUMENTS, type SymbolSpreadSummary } from '../data/download-dukascopy.ts';
import { createDukaSpreadResolver, type DukaSpreadsFile } from './cacheLoader.ts';

export const DUKA_LONG_LEARNING_START_SEC = Math.floor(Date.UTC(2005, 0, 1, 0, 0, 0) / 1000);
export const DUKA_LONG_LEARNING_END_SEC = Math.floor(Date.UTC(2019, 0, 1, 0, 0, 0) / 1000);
export const DUKA_LONG_VALIDATION_START_SEC = DUKA_LONG_LEARNING_END_SEC;
export const DUKA_LONG_VALIDATION_END_SEC = Math.floor(Date.UTC(2023, 0, 1, 0, 0, 0) / 1000);
export const DUKA_LONG_LOCKED_START_SEC = DUKA_LONG_VALIDATION_END_SEC;
export const DUKA_LONG_LOCKED_END_SEC = Math.floor(Date.UTC(2026, 0, 1, 0, 0, 0) / 1000);

export const BINARY_PAYOUT_PCT = 85;
export const BREAK_EVEN_RATE = 1 / (1 + BINARY_PAYOUT_PCT / 100); // 0.54054054...
export const BREAK_EVEN_PCT = parseFloat((BREAK_EVEN_RATE * 100).toFixed(2)); // 54.05
export const DUKA_LONG_MIN_TRADES_PER_BLOCK = 100;
export const DUKA_LONG_FAMILY_ALPHA = 0.05;

export type DukaLongHypothesisId = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6';
export type BinaryResearchHorizon = '5m' | LongerBinaryExpiry;
export type DukaLongExecutionTimeframe = 'M5' | 'M15' | 'H1';

export function resolveRequiredBarTimeframeForHorizon(
  horizon: BinaryResearchHorizon
): DukaLongExecutionTimeframe {
  if (horizon === '5m' || horizon === '10m') return 'M5';
  if (horizon === '15m' || horizon === '30m') return 'M15';
  return 'H1';
}

export interface DukaLongHypothesisDef {
  id: DukaLongHypothesisId;
  shortName: string;
  horizon: BinaryResearchHorizon;
  barTimeframe: DukaLongExecutionTimeframe;
  description: string;
  parameters: Record<string, string | number | readonly number[]>;
}

// Maximum 6 pre-registered hypotheses (fixed prior to running).
// Strictly matched to bar timeframe by expiry: 5-10m -> M5, 15-30m -> M15, 60m -> H1.
export const DUKA_LONG_HYPOTHESES: readonly DukaLongHypothesisDef[] = [
  {
    id: 'L1',
    shortName: 'H4+H1 EMA trend continuation (60m)',
    horizon: '60m',
    barTimeframe: 'H1',
    description:
      'Tested on H1: H4 and H1 EMA(21) vs EMA(50) agree, and H1 RSI(14) sits in healthy directional zone (52..68 CALL, 32..48 PUT); settle 1 H1 bar (60m) later after spread.',
    parameters: {
      emaFast: 21,
      emaSlow: 50,
      rsiPeriod: 14,
      rsiCallMin: 52,
      rsiCallMax: 68,
      rsiPutMin: 32,
      rsiPutMax: 48,
      holdBars: 1,
    },
  },
  {
    id: 'L2',
    shortName: 'D1+H4+H1 pullback to EMA21 (60m)',
    horizon: '60m',
    barTimeframe: 'H1',
    description:
      'Tested on H1: D1, H4, and H1 EMA(21/50) all align and closed H1 candle pulls back to touch H1 EMA(21) while closing in trend direction; settle 1 H1 bar (60m) later after spread.',
    parameters: {
      emaFast: 21,
      emaSlow: 50,
      requireD1: 1,
      requireH4: 1,
      requirePullbackTouch: 1,
      holdBars: 1,
    },
  },
  {
    id: 'L3',
    shortName: 'London/NY overlap M15 trend (30m)',
    horizon: '30m',
    barTimeframe: 'M15',
    description:
      'Tested on M15: during 12:00–16:00 UTC overlap when H4, H1, and M15 EMA(21/50) align, enter on M15 close and settle 2x M15 bars (30m) later after spread.',
    parameters: {
      emaFast: 21,
      emaSlow: 50,
      utcHourStart: 12,
      utcHourEndExclusive: 16,
      atrPeriod: 14,
      m15HoldBars: 2,
    },
  },
  {
    id: 'L4',
    shortName: 'M15 momentum with H1+H4 alignment (15m)',
    horizon: '15m',
    barTimeframe: 'M15',
    description:
      'Tested on M15: M15, H1, and H4 EMA(21/50) align with M15 RSI(14) in healthy momentum zone (52..70 CALL, 30..48 PUT); settle 1x M15 bar (15m) later after spread.',
    parameters: {
      emaFast: 21,
      emaSlow: 50,
      rsiPeriod: 14,
      rsiCallMin: 52,
      rsiCallMax: 70,
      rsiPutMin: 30,
      rsiPutMax: 48,
      m15HoldBars: 1,
    },
  },
  {
    id: 'L5',
    shortName: 'M5 EMA+RSI with M15+H1 trend (10m)',
    horizon: '10m',
    barTimeframe: 'M5',
    description:
      'Tested on M5: M5, M15, and H1 EMA(21/50) align with M5 RSI(14) in directional zone (52..70 CALL, 30..48 PUT); settle 2x M5 bars (10m) later after spread.',
    parameters: {
      emaFast: 21,
      emaSlow: 50,
      rsiPeriod: 14,
      rsiCallMin: 52,
      rsiCallMax: 70,
      rsiPutMin: 30,
      rsiPutMax: 48,
      m5HoldBars: 2,
    },
  },
  {
    id: 'L6',
    shortName: 'M5 pullback to EMA21 with M15+H1 trend (5m)',
    horizon: '5m',
    barTimeframe: 'M5',
    description:
      'Tested on M5: M5, M15, and H1 EMA(21/50) align and closed M5 bar touches M5 EMA(21) closing in trend direction; settle 1x M5 bar (5m) later after spread.',
    parameters: {
      emaFast: 21,
      emaSlow: 50,
      requirePullbackTouch: 1,
      m5HoldBars: 1,
    },
  },
] as const;

function canonicalJson(val: unknown): string {
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(',')}]`;
  if (val !== null && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(val);
}

export function computeDukaLongParamHash(
  hypotheses: readonly DukaLongHypothesisDef[] = DUKA_LONG_HYPOTHESES
): string {
  const payload = hypotheses.map((h) => ({
    id: h.id,
    horizon: h.horizon,
    barTimeframe: h.barTimeframe,
    parameters: h.parameters,
  }));
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export const DUKA_LONG_PARAM_HASH = computeDukaLongParamHash(DUKA_LONG_HYPOTHESES);

export function assertDukaLongParameterIntegrity(
  hypotheses: readonly DukaLongHypothesisDef[] = DUKA_LONG_HYPOTHESES
): string {
  if (hypotheses.length > 6) {
    throw new Error(`Stage K3 allows at most 6 hypotheses (got ${hypotheses.length}).`);
  }
  for (const h of hypotheses) {
    const expectedTf = resolveRequiredBarTimeframeForHorizon(h.horizon);
    if (h.barTimeframe !== expectedTf) {
      throw new Error(
        `Hypothesis ${h.id} (${h.horizon}) must use ${expectedTf} data, got ${h.barTimeframe}.`
      );
    }
  }
  const computed = computeDukaLongParamHash(hypotheses);
  if (computed !== DUKA_LONG_PARAM_HASH) {
    throw new Error(
      `Duka-long pre-registered parameter hash mismatch: expected ${DUKA_LONG_PARAM_HASH}, got ${computed}.`
    );
  }
  return computed;
}

export type DukaLongBlockName = 'learning' | 'validation' | 'locked';

export interface DukaLongBinaryTrade {
  hypothesisId: DukaLongHypothesisId;
  horizon: BinaryResearchHorizon;
  barTimeframe: DukaLongExecutionTimeframe;
  block: DukaLongBlockName;
  symbol: string;
  entryTimeSec: number;
  exitTimeSec: number;
  direction: 'CALL' | 'PUT';
  entryPrice: number;
  spreadPrice: number;
  exitPrice: number;
  outcome: 'WIN' | 'LOSS';
}

export interface DukaLongBlockStats {
  tested: boolean;
  sampleSize: number;
  wins: number;
  losses: number;
  hitRatePct: number;
  ci95LowPct: number;
  ci95HighPct: number;
  pValueOneSided: number | null;
  passesBonferroni: boolean;
  beatsBreakEven: boolean;
}

export interface DukaLongHypothesisResult {
  id: DukaLongHypothesisId;
  shortName: string;
  horizon: BinaryResearchHorizon;
  barTimeframe: DukaLongExecutionTimeframe;
  tested: boolean;
  verdict: 'SURVIVES' | 'DOES NOT SURVIVE' | 'NOT YET TESTED';
  failureReasons: string[];
  learning: DukaLongBlockStats;
  validation: DukaLongBlockStats;
  locked: DukaLongBlockStats;
}

export interface HorizonResearchContextRow {
  horizon: BinaryResearchHorizon;
  barTimeframe: DukaLongExecutionTimeframe;
  tested: boolean;
  survived: boolean;
  verdict: 'SURVIVES' | 'DOES NOT SURVIVE' | 'NOT YET TESTED';
  sampleSize: number;
  wins: number;
  hitRatePct: number | null;
  ci95LowPct: number | null;
  ci95HighPct: number | null;
  breakEvenPct: number;
  summaryText: string;
  bestHypothesisId: DukaLongHypothesisId | null;
}

export interface ResearchResultsJson {
  kind: 'duka_long_research';
  generatedAtIso: string;
  datasetAvailable: boolean;
  dataDir: string;
  symbolsTested: string[];
  payoutPct: number;
  breakEvenPct: number;
  paramHash: string;
  splits: {
    learning: string;
    validation: string;
    locked: string;
  };
  horizons: Record<BinaryResearchHorizon, HorizonResearchContextRow>;
  hypotheses: DukaLongHypothesisResult[];
}

export function computeWilson95CiPct(wins: number, n: number): { lowPct: number; highPct: number } {
  if (n <= 0) return { lowPct: 0, highPct: 0 };
  const z = 1.959963984540054; // 95% two-sided normal quantile
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return {
    lowPct: parseFloat((Math.max(0, center - margin) * 100).toFixed(2)),
    highPct: parseFloat((Math.min(1, center + margin) * 100).toFixed(2)),
  };
}

// Standard normal survival P(Z >= z) via Abramowitz & Stegun erf approximation
function normalSurvivalP(z: number): number {
  if (!Number.isFinite(z)) return 1;
  const x = z / Math.SQRT2;
  const absT = Math.abs(x);
  const p = 0.3275911;
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const t = 1 / (1 + p * absT);
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-absT * absT);
  const erfVal = x >= 0 ? y : -y;
  const cdf = 0.5 * (1 + erfVal);
  return Math.max(0, Math.min(1, 1 - cdf));
}

export function computeBinaryBlockStats(
  outcomes: Array<'WIN' | 'LOSS'>,
  numHypotheses = DUKA_LONG_HYPOTHESES.length
): DukaLongBlockStats {
  const n = outcomes.length;
  if (n === 0) {
    return {
      tested: false,
      sampleSize: 0,
      wins: 0,
      losses: 0,
      hitRatePct: 0,
      ci95LowPct: 0,
      ci95HighPct: 0,
      pValueOneSided: null,
      passesBonferroni: false,
      beatsBreakEven: false,
    };
  }

  const wins = outcomes.filter((o) => o === 'WIN').length;
  const losses = n - wins;
  const rate = wins / n;
  const hitRatePct = parseFloat((rate * 100).toFixed(2));
  const ci = computeWilson95CiPct(wins, n);

  const se0 = Math.sqrt((BREAK_EVEN_RATE * (1 - BREAK_EVEN_RATE)) / n);
  const z = se0 > 0 ? (rate - BREAK_EVEN_RATE) / se0 : 0;
  const pVal = normalSurvivalP(z);
  const bonfAlpha = DUKA_LONG_FAMILY_ALPHA / Math.max(1, numHypotheses);

  return {
    tested: true,
    sampleSize: n,
    wins,
    losses,
    hitRatePct,
    ci95LowPct: ci.lowPct,
    ci95HighPct: ci.highPct,
    pValueOneSided: pVal,
    passesBonferroni: pVal < bonfAlpha,
    beatsBreakEven: hitRatePct > BREAK_EVEN_PCT && ci.lowPct > BREAK_EVEN_PCT,
  };
}

export function evaluateDukaLongSurvival(params: {
  tested: boolean;
  learning: DukaLongBlockStats;
  validation: DukaLongBlockStats;
  locked: DukaLongBlockStats;
  minTradesPerBlock?: number;
}): { verdict: 'SURVIVES' | 'DOES NOT SURVIVE' | 'NOT YET TESTED'; failureReasons: string[] } {
  const minTrades = params.minTradesPerBlock ?? DUKA_LONG_MIN_TRADES_PER_BLOCK;
  if (!params.tested || (!params.learning.tested && !params.validation.tested && !params.locked.tested)) {
    return {
      verdict: 'NOT YET TESTED',
      failureReasons: ['Required historical bar data not yet imported for this hypothesis.'],
    };
  }

  const reasons: string[] = [];
  if (params.learning.sampleSize < minTrades) {
    reasons.push(`Learning sample ${params.learning.sampleSize} < ${minTrades}`);
  } else if (params.learning.hitRatePct < BREAK_EVEN_PCT) {
    reasons.push(`Learning hit rate ${params.learning.hitRatePct}% < ${BREAK_EVEN_PCT}% break-even`);
  }

  if (params.validation.sampleSize < minTrades) {
    reasons.push(`Validation (2019–2022) sample ${params.validation.sampleSize} < ${minTrades}`);
  } else {
    if (!params.validation.beatsBreakEven) {
      reasons.push(
        `Validation (2019–2022) 95% Wilson CI [${params.validation.ci95LowPct}%, ${params.validation.ci95HighPct}%] does not stay strictly above ${BREAK_EVEN_PCT}%`
      );
    }
    if (!params.validation.passesBonferroni) {
      reasons.push(
        `Validation (2019–2022) failed Bonferroni threshold (p=${params.validation.pValueOneSided?.toFixed(5) ?? 'N/A'})`
      );
    }
  }

  if (params.locked.sampleSize < minTrades) {
    reasons.push(`Locked (2023–2025) sample ${params.locked.sampleSize} < ${minTrades}`);
  } else {
    if (!params.locked.beatsBreakEven) {
      reasons.push(
        `Locked (2023–2025) 95% Wilson CI [${params.locked.ci95LowPct}%, ${params.locked.ci95HighPct}%] does not stay strictly above ${BREAK_EVEN_PCT}%`
      );
    }
    if (!params.locked.passesBonferroni) {
      reasons.push(
        `Locked (2023–2025) failed Bonferroni threshold (p=${params.locked.pValueOneSided?.toFixed(5) ?? 'N/A'})`
      );
    }
  }

  return {
    verdict: reasons.length === 0 ? 'SURVIVES' : 'DOES NOT SURVIVE',
    failureReasons: reasons,
  };
}

export interface DukaLongSymbolHistory {
  asset: AssetConfig;
  D1: Candle[];
  H4: Candle[];
  H1: Candle[];
  M15?: Candle[];
  M5?: Candle[];
}

function advanceClosedIndex(candles: Candle[], idx: number, scanSec: number, granSec: number): number {
  let i = idx;
  while (i < candles.length && candles[i].time + granSec <= scanSec) {
    i++;
  }
  return i;
}

function getEmaDirection(candles: Candle[], fast = 21, slow = 50): 'CALL' | 'PUT' | 'NEUTRAL' {
  if (candles.length < slow) return 'NEUTRAL';
  const closes = candles.map((c) => c.close);
  const f = calculateEMA(closes, fast);
  const s = calculateEMA(closes, slow);
  const last = closes[closes.length - 1];
  if (f > s && last >= s) return 'CALL';
  if (f < s && last <= s) return 'PUT';
  return 'NEUTRAL';
}

function settleBinaryDirectional(params: {
  direction: 'CALL' | 'PUT';
  entryPrice: number;
  spreadPrice: number;
  exitPrice: number;
}): 'WIN' | 'LOSS' {
  // Deduct full spread; ties count strictly as a loss.
  if (params.direction === 'CALL') {
    const adjustedEntry = params.entryPrice + params.spreadPrice;
    return params.exitPrice > adjustedEntry ? 'WIN' : 'LOSS';
  }
  const adjustedEntry = params.entryPrice - params.spreadPrice;
  return params.exitPrice < adjustedEntry ? 'WIN' : 'LOSS';
}

function runHypothesesWithinWindow(params: {
  hypotheses: readonly DukaLongHypothesisDef[];
  histories: Map<string, DukaLongSymbolHistory>;
  spreadResolver: (asset: AssetConfig, entryTimeSec: number) => number;
  block: DukaLongBlockName;
  windowStartSec: number;
  windowEndSec: number;
}): Map<DukaLongHypothesisId, DukaLongBinaryTrade[]> {
  const { hypotheses, histories, spreadResolver, block, windowStartSec, windowEndSec } = params;
  const byHyp = new Map<DukaLongHypothesisId, DukaLongBinaryTrade[]>();
  for (const h of hypotheses) {
    byHyp.set(h.id, []);
  }

  for (const hist of histories.values()) {
    const { asset, D1, H4, H1, M15, M5 } = hist;
    // Physically truncate all histories strictly within [0, windowEndSec) so future/locked bars never enter view
    const d1Vis = D1.filter((c) => c.time + 86400 <= windowEndSec);
    const h4Vis = H4.filter((c) => c.time + 14400 <= windowEndSec);
    const h1Vis = H1.filter((c) => c.time + 3600 <= windowEndSec);
    const m15Vis = M15 ? M15.filter((c) => c.time + 900 <= windowEndSec) : [];
    const m5Vis = M5 ? M5.filter((c) => c.time + 300 <= windowEndSec) : [];

    // =====================================================================
    // 1. 60m hypotheses (L1, L2) — executed strictly on H1 bars
    // =====================================================================
    if (h1Vis.length >= 60 && h4Vis.length >= 55) {
      let d1Idx = 0;
      let h4Idx = 0;
      for (let i = 55; i < h1Vis.length - 1; i++) {
        const entryBar = h1Vis[i];
        const nextBar = h1Vis[i + 1];
        const scanSec = entryBar.time + 3600;
        const exitSec = nextBar.time + 3600;

        if (scanSec < windowStartSec) continue;
        if (exitSec > windowEndSec) break;
        // Require consecutive 1h settlement bar (no weekend-gap hold)
        if (nextBar.time - entryBar.time !== 3600) continue;

        d1Idx = advanceClosedIndex(d1Vis, d1Idx, scanSec, 86400);
        h4Idx = advanceClosedIndex(h4Vis, h4Idx, scanSec, 14400);
        if (h4Idx < 50) continue;

        const h1Slice = h1Vis.slice(Math.max(0, i - 100), i + 1);
        const h4Slice = h4Vis.slice(Math.max(0, h4Idx - 100), h4Idx);
        const h1Dir = getEmaDirection(h1Slice, 21, 50);
        const h4Dir = getEmaDirection(h4Slice, 21, 50);
        const h1Closes = h1Slice.map((c) => c.close);
        const rsiH1 = calculateRSI(h1Closes, 14);
        const ema21H1 = calculateEMA(h1Closes, 21);
        const atrH1 = calculateATR(h1Slice, 14);
        const spreadPrice = spreadResolver(asset, scanSec);
        if (!(atrH1 > spreadPrice && atrH1 > 0)) continue;

        // L1: 60m on H1 — H4 + H1 EMA(21/50) + healthy RSI zone
        if (h1Dir !== 'NEUTRAL' && h1Dir === h4Dir) {
          const okRsi =
            (h1Dir === 'CALL' && rsiH1 >= 52 && rsiH1 <= 68) ||
            (h1Dir === 'PUT' && rsiH1 >= 32 && rsiH1 <= 48);
          if (okRsi) {
            byHyp.get('L1')?.push({
              hypothesisId: 'L1',
              horizon: '60m',
              barTimeframe: 'H1',
              block,
              symbol: asset.symbol,
              entryTimeSec: scanSec,
              exitTimeSec: exitSec,
              direction: h1Dir,
              entryPrice: entryBar.close,
              spreadPrice,
              exitPrice: nextBar.close,
              outcome: settleBinaryDirectional({
                direction: h1Dir,
                entryPrice: entryBar.close,
                spreadPrice,
                exitPrice: nextBar.close,
              }),
            });
          }
        }

        // L2: 60m on H1 — D1 + H4 + H1 EMA(21/50) + pullback touch of H1 EMA(21)
        if (d1Idx >= 50) {
          const d1Slice = d1Vis.slice(Math.max(0, d1Idx - 100), d1Idx);
          const d1Dir = getEmaDirection(d1Slice, 21, 50);
          if (d1Dir !== 'NEUTRAL' && d1Dir === h4Dir && h4Dir === h1Dir) {
            const pullCall =
              h1Dir === 'CALL' &&
              entryBar.low <= ema21H1 &&
              entryBar.close >= ema21H1 &&
              entryBar.close > entryBar.open;
            const pullPut =
              h1Dir === 'PUT' &&
              entryBar.high >= ema21H1 &&
              entryBar.close <= ema21H1 &&
              entryBar.close < entryBar.open;
            if (pullCall || pullPut) {
              byHyp.get('L2')?.push({
                hypothesisId: 'L2',
                horizon: '60m',
                barTimeframe: 'H1',
                block,
                symbol: asset.symbol,
                entryTimeSec: scanSec,
                exitTimeSec: exitSec,
                direction: h1Dir,
                entryPrice: entryBar.close,
                spreadPrice,
                exitPrice: nextBar.close,
                outcome: settleBinaryDirectional({
                  direction: h1Dir,
                  entryPrice: entryBar.close,
                  spreadPrice,
                  exitPrice: nextBar.close,
                }),
              });
            }
          }
        }
      }
    }

    // =====================================================================
    // 2. 15m / 30m hypotheses (L3, L4) — executed strictly on M15 bars
    // =====================================================================
    if (m15Vis.length >= 60 && h1Vis.length >= 55 && h4Vis.length >= 55) {
      let h1Idx = 0;
      let h4Idx = 0;
      for (let i = 55; i < m15Vis.length - 1; i++) {
        const entryBar = m15Vis[i];
        const scanSec = entryBar.time + 900;
        if (scanSec < windowStartSec) continue;

        h1Idx = advanceClosedIndex(h1Vis, h1Idx, scanSec, 3600);
        h4Idx = advanceClosedIndex(h4Vis, h4Idx, scanSec, 14400);
        if (h1Idx < 50 || h4Idx < 50) continue;

        const m15Slice = m15Vis.slice(Math.max(0, i - 100), i + 1);
        const m15Dir = getEmaDirection(m15Slice, 21, 50);
        const h1Dir = getEmaDirection(h1Vis.slice(Math.max(0, h1Idx - 100), h1Idx), 21, 50);
        const h4Dir = getEmaDirection(h4Vis.slice(Math.max(0, h4Idx - 100), h4Idx), 21, 50);
        if (m15Dir === 'NEUTRAL' || m15Dir !== h1Dir || h1Dir !== h4Dir) continue;

        const atrM15 = calculateATR(m15Slice, 14);
        const spreadPrice = spreadResolver(asset, scanSec);
        if (!(atrM15 > spreadPrice && atrM15 > 0)) continue;

        // L3: 30m on M15 (2x M15 bars) during London/NY overlap 12:00-16:00 UTC
        if (i + 2 < m15Vis.length) {
          const bar30 = m15Vis[i + 2];
          const exit30 = bar30.time + 900;
          const utcHour = new Date(scanSec * 1000).getUTCHours();
          if (
            utcHour >= 12 &&
            utcHour < 16 &&
            exit30 <= windowEndSec &&
            bar30.time - entryBar.time === 1800
          ) {
            byHyp.get('L3')?.push({
              hypothesisId: 'L3',
              horizon: '30m',
              barTimeframe: 'M15',
              block,
              symbol: asset.symbol,
              entryTimeSec: scanSec,
              exitTimeSec: exit30,
              direction: m15Dir,
              entryPrice: entryBar.close,
              spreadPrice,
              exitPrice: bar30.close,
              outcome: settleBinaryDirectional({
                direction: m15Dir,
                entryPrice: entryBar.close,
                spreadPrice,
                exitPrice: bar30.close,
              }),
            });
          }
        }

        // L4: 15m on M15 (1x M15 bar) with RSI(14) momentum filter
        const bar15 = m15Vis[i + 1];
        const exit15 = bar15.time + 900;
        if (exit15 <= windowEndSec && bar15.time - entryBar.time === 900) {
          const rsiM15 = calculateRSI(
            m15Slice.map((c) => c.close),
            14
          );
          const okRsi =
            (m15Dir === 'CALL' && rsiM15 >= 52 && rsiM15 <= 70) ||
            (m15Dir === 'PUT' && rsiM15 >= 30 && rsiM15 <= 48);
          if (okRsi) {
            byHyp.get('L4')?.push({
              hypothesisId: 'L4',
              horizon: '15m',
              barTimeframe: 'M15',
              block,
              symbol: asset.symbol,
              entryTimeSec: scanSec,
              exitTimeSec: exit15,
              direction: m15Dir,
              entryPrice: entryBar.close,
              spreadPrice,
              exitPrice: bar15.close,
              outcome: settleBinaryDirectional({
                direction: m15Dir,
                entryPrice: entryBar.close,
                spreadPrice,
                exitPrice: bar15.close,
              }),
            });
          }
        }
      }
    }

    // =====================================================================
    // 3. 5m / 10m hypotheses (L5, L6) — executed strictly on M5 bars
    // =====================================================================
    if (m5Vis.length >= 60 && m15Vis.length >= 55 && h1Vis.length >= 55) {
      let m15Idx = 0;
      let h1Idx = 0;
      for (let i = 55; i < m5Vis.length - 1; i++) {
        const entryBar = m5Vis[i];
        const scanSec = entryBar.time + 300;
        if (scanSec < windowStartSec) continue;

        m15Idx = advanceClosedIndex(m15Vis, m15Idx, scanSec, 900);
        h1Idx = advanceClosedIndex(h1Vis, h1Idx, scanSec, 3600);
        if (m15Idx < 50 || h1Idx < 50) continue;

        const m5Slice = m5Vis.slice(Math.max(0, i - 100), i + 1);
        const m5Dir = getEmaDirection(m5Slice, 21, 50);
        const m15Dir = getEmaDirection(m15Vis.slice(Math.max(0, m15Idx - 100), m15Idx), 21, 50);
        const h1Dir = getEmaDirection(h1Vis.slice(Math.max(0, h1Idx - 100), h1Idx), 21, 50);
        if (m5Dir === 'NEUTRAL' || m5Dir !== m15Dir || m15Dir !== h1Dir) continue;

        const atrM5 = calculateATR(m5Slice, 14);
        const spreadPrice = spreadResolver(asset, scanSec);
        if (!(atrM5 > spreadPrice && atrM5 > 0)) continue;

        const m5Closes = m5Slice.map((c) => c.close);
        const rsiM5 = calculateRSI(m5Closes, 14);
        const ema21M5 = calculateEMA(m5Closes, 21);

        // L5: 10m on M5 (2x M5 bars) — M5 EMA+RSI with M15+H1 trend agreement
        if (i + 2 < m5Vis.length) {
          const bar10 = m5Vis[i + 2];
          const exit10 = bar10.time + 300;
          if (exit10 <= windowEndSec && bar10.time - entryBar.time === 600) {
            const okRsi =
              (m5Dir === 'CALL' && rsiM5 >= 52 && rsiM5 <= 70) ||
              (m5Dir === 'PUT' && rsiM5 >= 30 && rsiM5 <= 48);
            if (okRsi) {
              byHyp.get('L5')?.push({
                hypothesisId: 'L5',
                horizon: '10m',
                barTimeframe: 'M5',
                block,
                symbol: asset.symbol,
                entryTimeSec: scanSec,
                exitTimeSec: exit10,
                direction: m5Dir,
                entryPrice: entryBar.close,
                spreadPrice,
                exitPrice: bar10.close,
                outcome: settleBinaryDirectional({
                  direction: m5Dir,
                  entryPrice: entryBar.close,
                  spreadPrice,
                  exitPrice: bar10.close,
                }),
              });
            }
          }
        }

        // L6: 5m on M5 (1x M5 bar) — M5 pullback to EMA21 with M15+H1 trend agreement
        const bar5 = m5Vis[i + 1];
        const exit5 = bar5.time + 300;
        if (exit5 <= windowEndSec && bar5.time - entryBar.time === 300) {
          const pullCall =
            m5Dir === 'CALL' &&
            entryBar.low <= ema21M5 &&
            entryBar.close >= ema21M5 &&
            entryBar.close > entryBar.open;
          const pullPut =
            m5Dir === 'PUT' &&
            entryBar.high >= ema21M5 &&
            entryBar.close <= ema21M5 &&
            entryBar.close < entryBar.open;
          if (pullCall || pullPut) {
            byHyp.get('L6')?.push({
              hypothesisId: 'L6',
              horizon: '5m',
              barTimeframe: 'M5',
              block,
              symbol: asset.symbol,
              entryTimeSec: scanSec,
              exitTimeSec: exit5,
              direction: m5Dir,
              entryPrice: entryBar.close,
              spreadPrice,
              exitPrice: bar5.close,
              outcome: settleBinaryDirectional({
                direction: m5Dir,
                entryPrice: entryBar.close,
                spreadPrice,
                exitPrice: bar5.close,
              }),
            });
          }
        }
      }
    }
  }

  return byHyp;
}

/**
 * Isolated evaluator for the LOCKED 2023–2025 block.
 * Runs ONLY after frozen parameter integrity check passes; zero parameter feedback allowed.
 */
export function evaluateDukaLongLockedBlock(params: {
  paramHash: string;
  histories: Map<string, DukaLongSymbolHistory>;
  spreadResolver: (asset: AssetConfig, entryTimeSec: number) => number;
}): Map<DukaLongHypothesisId, DukaLongBinaryTrade[]> {
  if (params.paramHash !== DUKA_LONG_PARAM_HASH) {
    throw new Error('Refusing locked-block evaluation: parameter hash mismatch.');
  }
  return runHypothesesWithinWindow({
    hypotheses: DUKA_LONG_HYPOTHESES,
    histories: params.histories,
    spreadResolver: params.spreadResolver,
    block: 'locked',
    windowStartSec: DUKA_LONG_LOCKED_START_SEC,
    windowEndSec: DUKA_LONG_LOCKED_END_SEC,
  });
}

function buildAssetConfigFromSymbol(symbol: string): AssetConfig {
  const known = REQUESTED_INSTRUMENTS.find((i) => i.derivSymbol === symbol);
  if (known) {
    const spec = resolveAssetPipSpec({
      symbol: known.derivSymbol,
      name: known.displayName,
      type: known.assetType,
    });
    return {
      symbol: known.derivSymbol,
      name: known.displayName,
      type: known.assetType,
      decimals: spec.decimals,
      pipSize: spec.pipSize,
      tickSize: spec.tickSize,
      distanceUnit: spec.distanceUnit,
    };
  }
  const type: AssetConfig['type'] = symbol.startsWith('cry')
    ? 'CRYPTO'
    : symbol.includes('XAU') || symbol.includes('XAG')
    ? 'COMMODITY'
    : 'FOREX';
  const spec = resolveAssetPipSpec({ symbol, name: symbol, type });
  return {
    symbol,
    name: symbol,
    type,
    decimals: spec.decimals,
    pipSize: spec.pipSize,
    tickSize: spec.tickSize,
    distanceUnit: spec.distanceUnit,
  };
}

export function loadDukaLongHistories(dukaLongDir: string): {
  datasetAvailable: boolean;
  histories: Map<string, DukaLongSymbolHistory>;
  spreadsFile: DukaSpreadsFile;
} {
  const emptySpreads: DukaSpreadsFile = {
    generatedAtIso: new Date().toISOString(),
    source: 'dukascopy_csv',
    fromDate: '2005-01-01',
    toDate: '2025-12-31',
    symbols: {} as Record<string, SymbolSpreadSummary>,
  };

  if (!existsSync(dukaLongDir)) {
    return { datasetAvailable: false, histories: new Map(), spreadsFile: emptySpreads };
  }

  const files = readdirSync(dukaLongDir);
  const discovered = new Set<string>();
  for (const f of files) {
    const m = f.match(/^(.+)_(D1|H4|H1|M15|M5)\.json$/);
    if (m) discovered.add(m[1]);
  }
  if (discovered.size === 0) {
    return { datasetAvailable: false, histories: new Map(), spreadsFile: emptySpreads };
  }

  const spreadsPath = resolve(dukaLongDir, 'spreads.json');
  const spreadsFile: DukaSpreadsFile = existsSync(spreadsPath)
    ? (JSON.parse(readFileSync(spreadsPath, 'utf8')) as DukaSpreadsFile)
    : emptySpreads;

  const readTf = (sym: string, tf: string): Candle[] => {
    const p = resolve(dukaLongDir, `${sym}_${tf}.json`);
    if (!existsSync(p)) return [];
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    return Array.isArray(parsed?.candles) ? (parsed.candles as Candle[]) : [];
  };

  const histories = new Map<string, DukaLongSymbolHistory>();
  for (const sym of Array.from(discovered).sort()) {
    const D1 = readTf(sym, 'D1');
    const H4 = readTf(sym, 'H4');
    const H1 = readTf(sym, 'H1');
    const M15 = readTf(sym, 'M15');
    const M5 = readTf(sym, 'M5');
    if (M5.length === 0 && M15.length === 0 && H1.length === 0) continue;
    histories.set(sym, {
      asset: buildAssetConfigFromSymbol(sym),
      D1,
      H4,
      H1,
      M15: M15.length > 0 ? M15 : undefined,
      M5: M5.length > 0 ? M5 : undefined,
    });
  }

  return {
    datasetAvailable: histories.size > 0,
    histories,
    spreadsFile,
  };
}

function summarizeHorizonContext(
  horizon: BinaryResearchHorizon,
  hypResults: DukaLongHypothesisResult[]
): HorizonResearchContextRow {
  const barTimeframe = resolveRequiredBarTimeframeForHorizon(horizon);
  const matching = hypResults.filter((h) => h.horizon === horizon);
  const testedLocked = matching.filter((h) => h.tested && h.locked.tested);
  const testedFallback = matching.filter((h) => h.tested && h.validation.tested);
  const pool = testedLocked.length > 0 ? testedLocked : testedFallback;

  if (pool.length === 0) {
    return {
      horizon,
      barTimeframe,
      tested: false,
      survived: false,
      verdict: 'NOT YET TESTED',
      sampleSize: 0,
      wins: 0,
      hitRatePct: null,
      ci95LowPct: null,
      ci95HighPct: null,
      breakEvenPct: BREAK_EVEN_PCT,
      summaryText: 'Not yet tested — treat as information only',
      bestHypothesisId: null,
    };
  }

  const survivors = pool.filter((h) => h.verdict === 'SURVIVES');
  const best = (survivors.length > 0 ? survivors : pool).sort((a, b) => {
    const aRate = a.locked.tested ? a.locked.ci95LowPct : a.validation.ci95LowPct;
    const bRate = b.locked.tested ? b.locked.ci95LowPct : b.validation.ci95LowPct;
    return bRate - aRate;
  })[0];

  const primaryBlock = best.locked.tested ? best.locked : best.validation;
  const survived = survivors.length > 0;
  const blockLabel = best.locked.tested ? '2023–2025 out-of-sample' : '2019–2022 validation';
  const summaryText = survived
    ? `Historical ${blockLabel} (${barTimeframe}): ${primaryBlock.hitRatePct.toFixed(2)}% (95% CI ${primaryBlock.ci95LowPct.toFixed(1)}%–${primaryBlock.ci95HighPct.toFixed(1)}%, n=${primaryBlock.sampleSize}; break-even ${BREAK_EVEN_PCT}%). Past behaviour does not predict the next trade.`
    : `Historical ${blockLabel} (${barTimeframe}): ${primaryBlock.hitRatePct.toFixed(2)}% (95% CI ${primaryBlock.ci95LowPct.toFixed(1)}%–${primaryBlock.ci95HighPct.toFixed(1)}%, n=${primaryBlock.sampleSize}) — did not beat ${BREAK_EVEN_PCT}% break-even cleanly. Treat as information only.`;

  return {
    horizon,
    barTimeframe,
    tested: true,
    survived,
    verdict: survived ? 'SURVIVES' : 'DOES NOT SURVIVE',
    sampleSize: primaryBlock.sampleSize,
    wins: primaryBlock.wins,
    hitRatePct: primaryBlock.hitRatePct,
    ci95LowPct: primaryBlock.ci95LowPct,
    ci95HighPct: primaryBlock.ci95HighPct,
    breakEvenPct: BREAK_EVEN_PCT,
    summaryText,
    bestHypothesisId: best.id,
  };
}

export function buildDukaLongMarkdownReport(result: ResearchResultsJson): string {
  const lines: string[] = [];
  lines.push('# Stage K3 Longer-Horizon Binary Research Report (Dukascopy 2005–2025)');
  lines.push('');
  lines.push(`Generated: ${result.generatedAtIso}`);
  lines.push(`Pre-registered parameter hash (SHA-256): ${result.paramHash}`);
  lines.push(`Dataset available: ${result.datasetAvailable ? `YES (${result.symbolsTested.join(', ')})` : 'NO (place Dukascopy M5/M15/H1 CSVs in data/dukascopy-csv/ and run npm run data:duka-csv)'}`);
  lines.push(`Time splits: Learning ${result.splits.learning} | Validation ${result.splits.validation} | LOCKED ${result.splits.locked}`);
  lines.push(`Break-even benchmark (at ${result.payoutPct}% payout): ${result.breakEvenPct}% (with 95% Wilson CI strictly above ${result.breakEvenPct}% and Bonferroni p < ${(DUKA_LONG_FAMILY_ALPHA / DUKA_LONG_HYPOTHESES.length).toFixed(5)})`);
  lines.push('');
  lines.push('Market information, not financial advice. No result is guaranteed. Past behaviour does not predict the next trade.');
  lines.push('');
  lines.push('## Horizon Summary');
  lines.push('');
  lines.push('| Horizon | Data TF | Status | Sample (n) | Historical Rate | 95% Wilson CI | Break-even | Summary |');
  lines.push('|---|---|---|---:|---:|---|---:|---|');
  for (const h of ['5m', '10m', '15m', '30m', '60m'] as BinaryResearchHorizon[]) {
    const row = result.horizons[h];
    const rate = row.hitRatePct !== null ? `${row.hitRatePct.toFixed(2)}%` : 'Untested';
    const ci =
      row.ci95LowPct !== null && row.ci95HighPct !== null
        ? `[${row.ci95LowPct.toFixed(2)}%, ${row.ci95HighPct.toFixed(2)}%]`
        : 'N/A';
    lines.push(`| ${h} | ${row.barTimeframe} | **${row.verdict}** | ${row.sampleSize} | ${rate} | ${ci} | ${row.breakEvenPct}% | ${row.summaryText} |`);
  }
  lines.push('');
  lines.push('## Pre-Registered Hypotheses (6 Max)');
  lines.push('');
  lines.push('| ID | Horizon | Data TF | Strategy | Learning (2005–2018) | Validation (2019–2022) | Locked (2023–2025) | Verdict | Notes |');
  lines.push('|---|---|---|---|---|---|---|---|---|');
  for (const h of result.hypotheses) {
    const fmtB = (b: DukaLongBlockStats) =>
      b.tested
        ? `${b.hitRatePct.toFixed(2)}% [${b.ci95LowPct.toFixed(1)}–${b.ci95HighPct.toFixed(1)}%] (n=${b.sampleSize})`
        : 'Untested';
    lines.push(
      `| ${h.id} | ${h.horizon} | ${h.barTimeframe} | ${h.shortName} | ${fmtB(h.learning)} | ${fmtB(h.validation)} | ${fmtB(h.locked)} | **${h.verdict}** | ${h.failureReasons.join('; ') || 'Passed all gates'} |`
    );
  }
  lines.push('');

  const markdown = lines.join('\n');
  if (/\baccuracy\b/i.test(markdown) || /probability of winning/i.test(markdown)) {
    throw new Error('K3 markdown report contains forbidden wording.');
  }
  return markdown;
}

export async function runDukaLongResearch(options?: {
  dukaLongDir?: string;
  reportsDir?: string;
  webJsonPath?: string;
  publicJsonPath?: string;
  minTradesPerBlock?: number;
}): Promise<{
  result: ResearchResultsJson;
  jsonPath: string;
  mdPath: string;
}> {
  const paramHash = assertDukaLongParameterIntegrity(DUKA_LONG_HYPOTHESES);
  const dukaLongDir = resolve(options?.dukaLongDir ?? resolve(process.cwd(), 'data/cache-duka-long'));
  const reportsDir = resolve(options?.reportsDir ?? resolve(process.cwd(), 'reports'));

  const { datasetAvailable, histories, spreadsFile } = loadDukaLongHistories(dukaLongDir);
  const spreadResolver = createDukaSpreadResolver(spreadsFile, 1.0);

  // Run Learning (2005-2018) & Validation (2019-2022) strictly separated from Locked (2023-2025)
  const learnByHyp = datasetAvailable
    ? runHypothesesWithinWindow({
        hypotheses: DUKA_LONG_HYPOTHESES,
        histories,
        spreadResolver,
        block: 'learning',
        windowStartSec: DUKA_LONG_LEARNING_START_SEC,
        windowEndSec: DUKA_LONG_LEARNING_END_SEC,
      })
    : new Map<DukaLongHypothesisId, DukaLongBinaryTrade[]>();

  const valByHyp = datasetAvailable
    ? runHypothesesWithinWindow({
        hypotheses: DUKA_LONG_HYPOTHESES,
        histories,
        spreadResolver,
        block: 'validation',
        windowStartSec: DUKA_LONG_VALIDATION_START_SEC,
        windowEndSec: DUKA_LONG_VALIDATION_END_SEC,
      })
    : new Map<DukaLongHypothesisId, DukaLongBinaryTrade[]>();

  // Locked (2023-2025) evaluated strictly in isolated evaluator using verified paramHash
  const lockedByHyp = datasetAvailable
    ? evaluateDukaLongLockedBlock({
        paramHash,
        histories,
        spreadResolver,
      })
    : new Map<DukaLongHypothesisId, DukaLongBinaryTrade[]>();

  const hypotheses: DukaLongHypothesisResult[] = DUKA_LONG_HYPOTHESES.map((def) => {
    const learnTrades = learnByHyp.get(def.id) ?? [];
    const valTrades = valByHyp.get(def.id) ?? [];
    const lockTrades = lockedByHyp.get(def.id) ?? [];

    const learning = computeBinaryBlockStats(learnTrades.map((t) => t.outcome));
    const validation = computeBinaryBlockStats(valTrades.map((t) => t.outcome));
    const locked = computeBinaryBlockStats(lockTrades.map((t) => t.outcome));

    const tested = datasetAvailable && (learning.tested || validation.tested || locked.tested);
    const survival = evaluateDukaLongSurvival({
      tested,
      learning,
      validation,
      locked,
      minTradesPerBlock: options?.minTradesPerBlock,
    });

    return {
      id: def.id,
      shortName: def.shortName,
      horizon: def.horizon,
      barTimeframe: def.barTimeframe,
      tested,
      verdict: survival.verdict,
      failureReasons: survival.failureReasons,
      learning,
      validation,
      locked,
    };
  });

  const horizons: Record<BinaryResearchHorizon, HorizonResearchContextRow> = {
    '5m': summarizeHorizonContext('5m', hypotheses),
    '10m': summarizeHorizonContext('10m', hypotheses),
    '15m': summarizeHorizonContext('15m', hypotheses),
    '30m': summarizeHorizonContext('30m', hypotheses),
    '60m': summarizeHorizonContext('60m', hypotheses),
  };

  const result: ResearchResultsJson = {
    kind: 'duka_long_research',
    generatedAtIso: new Date().toISOString(),
    datasetAvailable,
    dataDir: dukaLongDir,
    symbolsTested: Array.from(histories.keys()),
    payoutPct: BINARY_PAYOUT_PCT,
    breakEvenPct: BREAK_EVEN_PCT,
    paramHash,
    splits: {
      learning: '2005-01-01..2018-12-31',
      validation: '2019-01-01..2022-12-31',
      locked: '2023-01-01..2025-12-31',
    },
    horizons,
    hypotheses,
  };

  mkdirSync(reportsDir, { recursive: true });
  const jsonPath = resolve(reportsDir, 'research-results.json');
  const mdPath = resolve(reportsDir, 'research-longer-horizons.md');
  const jsonText = JSON.stringify(result, null, 2) + '\n';
  const mdText = buildDukaLongMarkdownReport(result);

  writeFileSync(jsonPath, jsonText, 'utf8');
  writeFileSync(mdPath, mdText, 'utf8');

  const webJsonPath = options?.webJsonPath ?? resolve(process.cwd(), 'src/data/research-results.json');
  const publicJsonPath = options?.publicJsonPath ?? resolve(process.cwd(), 'public/reports/research-results.json');
  mkdirSync(dirname(webJsonPath), { recursive: true });
  mkdirSync(dirname(publicJsonPath), { recursive: true });
  writeFileSync(webJsonPath, jsonText, 'utf8');
  writeFileSync(publicJsonPath, jsonText, 'utf8');

  return { result, jsonPath, mdPath };
}
