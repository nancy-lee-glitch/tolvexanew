/**
 * riskToolkit.ts — Pure calculations for Stage P3 Risk Toolkit:
 *   a) MT5 Position Size Calculator (reusing instrumentMeta.ts + mt5Engine.ts math)
 *   b) Binary Stake Planner & Loss-Streak Probability (reusing binaryEngine.ts break-even math)
 *
 * Zero DOM dependencies, zero duplicated position-sizing/break-even formulas.
 */

import type { AssetConfig } from '../types.ts';
import {
  assertSpecMatchesSymbol,
  inferAssetCurrencies,
  resolveAssetPipSpec,
  resolveBaseInstrumentSpec,
} from './instrumentMeta.ts';
import {
  calculateMT5PositionSize,
  resolveQuoteToAccountRate,
} from './engines/mt5Engine.ts';
import { calculateBreakEvenWinRate } from './engines/binaryEngine.ts';

export type StopDistanceUnitInput = 'pips' | 'points' | 'price';

export type PositionSizeWarningCode =
  | 'OVER_RISK'
  | 'RISK_HARD_CAPPED'
  | 'ACCOUNT_TOO_SMALL'
  | 'STOP_TOO_WIDE'
  | 'OUTSIDE_SAFE_LIMITS'
  | 'MARGIN_HIGH'
  | 'SPEC_MISMATCH'
  | 'MISSING_FX_RATE';

export interface PositionSizeWarning {
  code: PositionSizeWarningCode;
  severity: 'warn' | 'error';
  text: string;
}

export interface PositionSizePlanInput {
  asset: AssetConfig;
  accountCurrency: string;
  accountBalance: number;
  riskPct: number;
  leverage: number;
  stopDistance: number;
  stopUnit: StopDistanceUnitInput;
  entryPrice?: number | null;
  conversionRates?: Record<string, number>;
}

export interface PositionSizePlanResult {
  lots: number;
  rawLots: number;
  riskMoney: number;
  minLotRiskMoney: number;
  effectiveRiskPct: number;
  requestedRiskPct: number;
  riskWasCapped: boolean;
  slDistancePrice: number;
  pipSize: number;
  tickSize: number;
  contractSize: number;
  quoteCcy: string;
  quoteToAccountRate: number | null;
  estimatedMargin: number | null;
  marginPctOfBalance: number | null;
  warnings: PositionSizeWarning[];
}

export const RISK_PCT_DEFAULT = 1.0;
export const RISK_PCT_WARN_ABOVE = 2.0;
export const RISK_PCT_HARD_CAP = 3.0;
export const RISK_PCT_MIN = 0.1;

export const BINARY_50_85_PLAIN_TEXT =
  'With 50% wins at an 85% payout you lose about 7.5 cents per $1 staked on average.';

/**
 * Resolve stop distance input (pips, points, or price difference) into price distance.
 */
export function resolveStopDistancePrice(
  asset: AssetConfig,
  stopDistance: number,
  stopUnit: StopDistanceUnitInput
): { slDistancePrice: number; pipSize: number; tickSize: number; pointStep: number } {
  const pipSpec = resolveAssetPipSpec(asset);
  const pointStep = pipSpec.distanceUnit === 'points' ? pipSpec.pipSize : pipSpec.tickSize;
  const cleanDist = Number.isFinite(stopDistance) && stopDistance > 0 ? stopDistance : 0;

  let slDistancePrice = 0;
  if (stopUnit === 'pips') {
    slDistancePrice = cleanDist * pipSpec.pipSize;
  } else if (stopUnit === 'points') {
    slDistancePrice = cleanDist * pointStep;
  } else {
    slDistancePrice = cleanDist;
  }

  return {
    slDistancePrice,
    pipSize: pipSpec.pipSize,
    tickSize: pipSpec.tickSize,
    pointStep,
  };
}

/**
 * Computes MT5 position size, risk in account currency, estimated margin,
 * and risk warnings reusing resolveBaseInstrumentSpec, assertSpecMatchesSymbol,
 * resolveQuoteToAccountRate, and calculateMT5PositionSize.
 */
export function calculatePositionSizePlan(
  input: PositionSizePlanInput
): PositionSizePlanResult {
  const acctCcy = (input.accountCurrency || 'USD').trim().toUpperCase() || 'USD';
  const balance =
    Number.isFinite(input.accountBalance) && input.accountBalance > 0 ? input.accountBalance : 0;
  const requestedRisk =
    Number.isFinite(input.riskPct) && input.riskPct > 0 ? input.riskPct : RISK_PCT_DEFAULT;
  const leverage =
    Number.isFinite(input.leverage) && input.leverage >= 1
      ? Math.min(2000, Math.round(input.leverage))
      : 100;

  const warnings: PositionSizeWarning[] = [];
  let effectiveRiskPct = requestedRisk;
  let riskWasCapped = false;

  if (effectiveRiskPct > RISK_PCT_HARD_CAP) {
    effectiveRiskPct = RISK_PCT_HARD_CAP;
    riskWasCapped = true;
    warnings.push({
      code: 'RISK_HARD_CAPPED',
      severity: 'error',
      text: `Risk % is hard-capped at ${RISK_PCT_HARD_CAP.toFixed(1)}% per trade (requested ${requestedRisk.toFixed(1)}%).`,
    });
  } else if (effectiveRiskPct > RISK_PCT_WARN_ABOVE) {
    warnings.push({
      code: 'OVER_RISK',
      severity: 'warn',
      text: `Over-risk warning: ${effectiveRiskPct.toFixed(1)}% exceeds the conservative 1%–2% range.`,
    });
  }

  if (effectiveRiskPct < RISK_PCT_MIN) {
    effectiveRiskPct = RISK_PCT_MIN;
  }

  const spec = resolveBaseInstrumentSpec(input.asset);
  const specCheck = assertSpecMatchesSymbol(input.asset.symbol, spec);
  const { slDistancePrice, pipSize, tickSize } = resolveStopDistancePrice(
    input.asset,
    input.stopDistance,
    input.stopUnit
  );

  if (!specCheck.ok) {
    warnings.push({
      code: 'SPEC_MISMATCH',
      severity: 'error',
      text: specCheck.reason || 'Instrument specification mismatch.',
    });
    return {
      lots: 0,
      rawLots: 0,
      riskMoney: parseFloat(((balance * effectiveRiskPct) / 100).toFixed(2)),
      minLotRiskMoney: 0,
      effectiveRiskPct,
      requestedRiskPct: requestedRisk,
      riskWasCapped,
      slDistancePrice,
      pipSize,
      tickSize,
      contractSize: spec.contractSize,
      quoteCcy: spec.quoteCcy,
      quoteToAccountRate: null,
      estimatedMargin: null,
      marginPctOfBalance: null,
      warnings,
    };
  }

  const refEntry =
    typeof input.entryPrice === 'number' && Number.isFinite(input.entryPrice) && input.entryPrice > 0
      ? input.entryPrice
      : 0;

  // Build augmented FX conversion rates from pair price when available
  const augmentedRates: Record<string, number> = { ...(input.conversionRates || {}) };
  const inferred = inferAssetCurrencies(input.asset);
  if (refEntry > 0 && inferred.baseCcy && inferred.quoteCcy && inferred.baseCcy !== inferred.quoteCcy) {
    augmentedRates[`${inferred.baseCcy}${inferred.quoteCcy}`] = refEntry;
  }

  const quoteToAccountRate = resolveQuoteToAccountRate({
    quoteCcy: spec.quoteCcy,
    accountCurrency: acctCcy,
    asset: input.asset,
    entryPrice: refEntry,
    conversionRates: augmentedRates,
  });

  if (quoteToAccountRate === null || quoteToAccountRate <= 0) {
    warnings.push({
      code: 'MISSING_FX_RATE',
      severity: 'error',
      text: `Enter a current price or ${spec.quoteCcy}/${acctCcy} conversion rate to convert ${spec.quoteCcy} risk into ${acctCcy}.`,
    });
    return {
      lots: 0,
      rawLots: 0,
      riskMoney: parseFloat(((balance * effectiveRiskPct) / 100).toFixed(2)),
      minLotRiskMoney: 0,
      effectiveRiskPct,
      requestedRiskPct: requestedRisk,
      riskWasCapped,
      slDistancePrice,
      pipSize,
      tickSize,
      contractSize: spec.contractSize,
      quoteCcy: spec.quoteCcy,
      quoteToAccountRate: null,
      estimatedMargin: null,
      marginPctOfBalance: null,
      warnings,
    };
  }

  const sizing = calculateMT5PositionSize({
    accountBalance: balance,
    riskPct: effectiveRiskPct,
    slDistancePrice,
    spec,
    quoteToAccountRate,
    accountCurrency: acctCcy,
  });

  if (sizing.tooSmallForMinLot) {
    warnings.push({
      code: 'ACCOUNT_TOO_SMALL',
      severity: 'error',
      text:
        sizing.warning ||
        `Account too small for minimum ${spec.minLot} lot at ${effectiveRiskPct.toFixed(1)}% risk.`,
    });

    if (slDistancePrice > 0 && sizing.minLotRiskMoney > sizing.riskMoney) {
      warnings.push({
        code: 'STOP_TOO_WIDE',
        severity: 'warn',
        text:
          sizing.minLotRiskMoney > balance && balance > 0
            ? `Stop is too wide for this account: even ${spec.minLot} lot risks ${acctCcy} ${sizing.minLotRiskMoney.toFixed(2)}, which exceeds your ${acctCcy} ${balance.toFixed(2)} balance.`
            : `Stop is too wide for your ${acctCcy} ${sizing.riskMoney.toFixed(2)} risk budget at ${spec.minLot} minimum lot (min lot risks ${acctCcy} ${sizing.minLotRiskMoney.toFixed(2)}).`,
      });
    }
  } else if (sizing.outsideSafeLimits) {
    warnings.push({
      code: 'OUTSIDE_SAFE_LIMITS',
      severity: 'error',
      text: `Calculated position (${sizing.rawLots.toFixed(2)} lots) exceeds maximum safe cap (${spec.maxLot} lots) because the stop distance is very tight.`,
    });
  }

  // Estimated margin using the same notional/leverage math as mt5Engine.ts
  let estimatedMargin: number | null = null;
  let marginPctOfBalance: number | null = null;
  if (sizing.lotSize > 0 && refEntry > 0) {
    const quoteNotionalPerLot = spec.contractSize * refEntry;
    const notionalInAccount = quoteNotionalPerLot * quoteToAccountRate * sizing.lotSize;
    estimatedMargin = parseFloat((notionalInAccount / leverage).toFixed(2));
    if (balance > 0) {
      marginPctOfBalance = parseFloat(((estimatedMargin / balance) * 100).toFixed(1));
      if (estimatedMargin > balance) {
        warnings.push({
          code: 'MARGIN_HIGH',
          severity: 'error',
          text: `Estimated margin (${acctCcy} ${estimatedMargin.toFixed(2)}) exceeds your account balance (${acctCcy} ${balance.toFixed(2)}) at 1:${leverage} leverage.`,
        });
      } else if (estimatedMargin > balance * 0.9) {
        warnings.push({
          code: 'MARGIN_HIGH',
          severity: 'warn',
          text: `High margin usage: ~${acctCcy} ${estimatedMargin.toFixed(2)} (${marginPctOfBalance.toFixed(0)}% of balance) at 1:${leverage} leverage.`,
        });
      }
    }
  }

  return {
    lots: sizing.lotSize,
    rawLots: parseFloat(sizing.rawLots.toFixed(4)),
    riskMoney: sizing.riskMoney,
    minLotRiskMoney: sizing.minLotRiskMoney,
    effectiveRiskPct,
    requestedRiskPct: requestedRisk,
    riskWasCapped,
    slDistancePrice,
    pipSize,
    tickSize,
    contractSize: spec.contractSize,
    quoteCcy: spec.quoteCcy,
    quoteToAccountRate,
    estimatedMargin,
    marginPctOfBalance,
    warnings,
  };
}

export interface BinaryExpectedValueRow {
  winRatePct: number;
  evPerDollar: number;
  evForStake: number;
}

export interface BinaryLossStreakResult {
  winRatePct: number;
  streakLength: number;
  lossProbSingle: number;
  probability: number;
  probabilityPct: number;
  oneInOdds: number | null;
}

/**
 * Reuses binaryEngine.ts calculateBreakEvenWinRate directly.
 */
export function getBinaryBreakEvenWinRate(payoutPct: number): number {
  return calculateBreakEvenWinRate(payoutPct);
}

/**
 * Computes expected return per $1 staked and for the given stake:
 * EV_per_$1 = p * (payoutPct / 100) - (1 - p)
 */
export function calculateBinaryExpectedValue(
  winRatePct: number,
  payoutPct: number,
  stake = 1
): { evPerDollar: number; evForStake: number } {
  const p = Math.min(1, Math.max(0, (Number.isFinite(winRatePct) ? winRatePct : 50) / 100));
  const payoutRatio =
    Number.isFinite(payoutPct) && payoutPct > 0 ? payoutPct / 100 : 0.85;
  const cleanStake = Number.isFinite(stake) && stake > 0 ? stake : 0;

  const evPerDollar = p * payoutRatio - (1 - p);
  const evForStake = evPerDollar * cleanStake;

  return {
    evPerDollar: parseFloat(evPerDollar.toFixed(4)),
    evForStake: parseFloat(evForStake.toFixed(2)),
  };
}

/**
 * Builds expected value table for win rates 45% through 60% (1% increments).
 */
export function buildBinaryExpectedValueTable(
  payoutPct: number,
  stake = 1
): BinaryExpectedValueRow[] {
  const rows: BinaryExpectedValueRow[] = [];
  for (let wr = 45; wr <= 60; wr++) {
    const { evPerDollar, evForStake } = calculateBinaryExpectedValue(wr, payoutPct, stake);
    rows.push({
      winRatePct: wr,
      evPerDollar,
      evForStake,
    });
  }
  return rows;
}

/**
 * Computes the probability of N consecutive independent losses: (1 - p)^N.
 */
export function calculateConsecutiveLossProbability(
  winRatePct: number,
  streakLength: number
): BinaryLossStreakResult {
  const safeWr = Math.min(100, Math.max(0, Number.isFinite(winRatePct) ? winRatePct : 50));
  const p = safeWr / 100;
  const n = Math.min(50, Math.max(1, Number.isFinite(streakLength) ? Math.round(streakLength) : 1));
  const lossProbSingle = 1 - p;
  const probability = Math.pow(lossProbSingle, n);
  const probabilityPct = probability * 100;
  const oneInOdds = probability > 1e-9 ? parseFloat((1 / probability).toFixed(1)) : null;

  return {
    winRatePct: safeWr,
    streakLength: n,
    lossProbSingle,
    probability,
    probabilityPct,
    oneInOdds,
  };
}
