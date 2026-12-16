/**
 * checklist.ts — Stage K2 TradingView-Style 6-Item Pre-Trade Checklist
 *
 * Pure builder producing plain-English green/amber/red status items from
 * real MarketContextSummary, ConditionsAssessment, and SignalData snapshot:
 *  1. Higher-timeframe trend
 *  2. Near a key level?
 *  3. Momentum
 *  4. Volatility
 *  5. News / session
 *  6. Spread / cost
 *
 * Never predicts outcomes; pairs with "Why WAIT" and Historical Context.
 */

import type { SignalData } from '../types.ts';
import type { ConditionsAssessment } from './conditions.ts';
import type { MarketContextSummary } from './engines/marketContext.ts';
import { getHorizonHistoricalContext, isLongerBinaryHorizon } from './researchResultsLoader.ts';

export type ChecklistTrafficLight = 'green' | 'amber' | 'red';

export interface TradeChecklistItem {
  id:
    | 'higher_timeframe_trend'
    | 'near_key_level'
    | 'momentum'
    | 'volatility'
    | 'news_session'
    | 'spread_cost';
  label: string;
  status: ChecklistTrafficLight;
  summary: string;
}

export interface TradeChecklistPanelData {
  items: TradeChecklistItem[];
  whyWaitText: string | null;
  historicalContextText: string | null;
  historicalTested: boolean;
}

function normalizeTrend(val: unknown): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
  const up = String(val || '').toUpperCase();
  if (up.includes('BULL') || up === 'CALL' || up === 'BUY') return 'BULLISH';
  if (up.includes('BEAR') || up === 'PUT' || up === 'SELL') return 'BEARISH';
  return 'NEUTRAL';
}

export function buildTradeChecklist(params: {
  signal: SignalData;
  marketContext?: MarketContextSummary | null;
  conditions?: ConditionsAssessment | null;
  spreadPips?: number | null;
  customResearchResults?: Record<string, unknown> | null;
}): TradeChecklistPanelData {
  const { signal, marketContext, conditions, spreadPips, customResearchResults } = params;
  const snap = (signal.inputsSnapshot || {}) as Record<string, unknown>;
  const dir = signal.direction;

  // 1. Higher-timeframe trend
  const h4Row = marketContext?.trendTable.find((r) => r.timeframe === 'H4');
  const h1Row = marketContext?.trendTable.find((r) => r.timeframe === 'H1');
  const m15Row = marketContext?.trendTable.find((r) => r.timeframe === 'M15');

  const h4Trend = snap.h4Trend
    ? normalizeTrend(snap.h4Trend)
    : snap.h4Bias
    ? normalizeTrend(snap.h4Bias)
    : normalizeTrend(h4Row?.direction);
  const h1Trend = snap.h1Trend
    ? normalizeTrend(snap.h1Trend)
    : snap.h1Bias
    ? normalizeTrend(snap.h1Bias)
    : normalizeTrend(h1Row?.direction);
  const m15Trend = snap.m15Trend
    ? normalizeTrend(snap.m15Trend)
    : snap.m15
    ? normalizeTrend((snap.m15 as { bias?: unknown })?.bias ?? snap.m15)
    : snap.m15Bias
    ? normalizeTrend(snap.m15Bias)
    : normalizeTrend(m15Row?.direction);

  const blocker = String(snap.blocker || '').toUpperCase();
  let htfStatus: ChecklistTrafficLight = 'amber';
  let htfSummary = `H4 ${h4Trend}, H1 ${h1Trend}, M15 ${m15Trend}`;
  if (blocker === 'HTF_DISAGREEMENT') {
    htfStatus = 'red';
    htfSummary = `Higher timeframes disagree (H1 ${h1Trend} vs M15 ${m15Trend})`;
  } else if (
    h1Trend !== 'NEUTRAL' &&
    m15Trend !== 'NEUTRAL' &&
    h1Trend === m15Trend &&
    (h4Trend === 'NEUTRAL' || h4Trend === h1Trend)
  ) {
    htfStatus = 'green';
    htfSummary =
      h4Trend === h1Trend
        ? `H4, H1, and M15 agree (${h1Trend.toLowerCase()})`
        : `H1 and M15 agree (${h1Trend.toLowerCase()}), H4 neutral`;
  } else if (
    h1Trend !== 'NEUTRAL' &&
    m15Trend !== 'NEUTRAL' &&
    h1Trend !== m15Trend
  ) {
    htfStatus = 'red';
    htfSummary = `H1 (${h1Trend.toLowerCase()}) and M15 (${m15Trend.toLowerCase()}) disagree`;
  }

  // 2. Near a key level?
  const nearestLevel = marketContext?.levelsMap?.[0];
  let levelStatus: ChecklistTrafficLight = 'green';
  let levelSummary = 'Clear room to nearby support/resistance';
  if (blocker === 'AT_RESISTANCE' || blocker === 'AT_SUPPORT') {
    levelStatus = 'red';
    levelSummary = 'Right next to an opposing swing level (bounce risk)';
  } else if (nearestLevel && nearestLevel.sampleCount > 0) {
    const isClose = nearestLevel.absPipsFromLevel <= 5;
    levelStatus = isClose ? 'amber' : 'green';
    levelSummary = `${nearestLevel.label}: ${nearestLevel.plainText}`;
  } else if (typeof snap.nearKeyLevel === 'string' && snap.nearKeyLevel) {
    levelStatus = snap.nearKeyLevel === 'BLOCKED' ? 'red' : 'green';
    levelSummary = `Level check: ${snap.nearKeyLevel}`;
  }

  // 3. Momentum
  const m1Obj = (snap.m1 && typeof snap.m1 === 'object' ? (snap.m1 as Record<string, unknown>) : {}) as Record<
    string,
    unknown
  >;
  const microObj = (snap.microTicks60s && typeof snap.microTicks60s === 'object'
    ? (snap.microTicks60s as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const rsiVal = typeof m1Obj.rsi14 === 'number' ? m1Obj.rsi14 : null;
  const buyPct = typeof microObj.momentumBuyPct === 'number' ? microObj.momentumBuyPct : null;
  const sellPct = typeof microObj.momentumSellPct === 'number' ? microObj.momentumSellPct : null;

  let momStatus: ChecklistTrafficLight = 'amber';
  let momSummary = 'Momentum is mixed';
  if (blocker === 'TICK_COUNTER_MOVE' || blocker === 'LOW_CONFLUENCE') {
    momStatus = 'red';
    momSummary = 'Short-term momentum conflicts with higher structure';
  } else if (dir === 'CALL' || dir === 'BUY') {
    if ((buyPct !== null && buyPct >= 54) || (rsiVal !== null && rsiVal >= 52 && rsiVal <= 72)) {
      momStatus = 'green';
      momSummary =
        buyPct !== null
          ? `${buyPct}% upward tick pressure${rsiVal !== null ? ` (RSI ${rsiVal.toFixed(0)})` : ''}`
          : `Momentum supports upward direction`;
    } else {
      momStatus = 'amber';
      momSummary = 'Mild upward momentum — confirm price reaction';
    }
  } else if (dir === 'PUT' || dir === 'SELL') {
    if ((sellPct !== null && sellPct >= 54) || (rsiVal !== null && rsiVal <= 48 && rsiVal >= 28)) {
      momStatus = 'green';
      momSummary =
        sellPct !== null
          ? `${sellPct}% downward tick pressure${rsiVal !== null ? ` (RSI ${rsiVal.toFixed(0)})` : ''}`
          : `Momentum supports downward direction`;
    } else {
      momStatus = 'amber';
      momSummary = 'Mild downward momentum — confirm price reaction';
    }
  }

  // 4. Volatility
  const volReg = marketContext?.volatilityRegime;
  const atrPct =
    typeof m1Obj.atrPercentile === 'number'
      ? m1Obj.atrPercentile
      : volReg && typeof volReg.percentile30d === 'number'
      ? volReg.percentile30d
      : null;
  let volStatus: ChecklistTrafficLight = 'green';
  let volSummary = 'Normal volatility range';
  if (
    blocker === 'DEAD_VOLATILITY' ||
    blocker === 'EXTREME_VOLATILITY' ||
    blocker.includes('TOO_QUIET')
  ) {
    volStatus = 'red';
    volSummary =
      atrPct !== null
        ? `Unsuitable volatility (${Math.round(atrPct)}th percentile)`
        : 'Volatility outside active range';
  } else if (atrPct !== null) {
    if (atrPct < 20 || atrPct > 85) {
      volStatus = 'amber';
      volSummary =
        atrPct < 20
          ? `Quiet market (${Math.round(atrPct)}th ATR percentile)`
          : `Elevated swings (${Math.round(atrPct)}th ATR percentile)`;
    } else {
      volStatus = 'green';
      volSummary = `Balanced activity (${Math.round(atrPct)}th ATR percentile)`;
    }
  }

  // 5. News / session
  const hasBlockingNewsOrSession =
    blocker === 'HIGH_IMPACT_NEWS' ||
    blocker === 'LOW_LIQUIDITY_SESSION' ||
    conditions?.reasons.some(
      (r) =>
        r.code === 'HIGH_IMPACT_NEWS' ||
        r.code === 'MARKET_CLOSED' ||
        r.code === 'ROLLOVER_WINDOW'
    );
  const hasCautionNewsOrSession = conditions?.reasons.some(
    (r) =>
      r.code === 'UPCOMING_HIGH_NEWS' ||
      r.code === 'QUIET_SESSION_HOUR' ||
      r.code === 'FRIDAY_LATE_SESSION'
  );
  const sessionObj = (snap.session && typeof snap.session === 'object'
    ? (snap.session as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const sessionName =
    typeof sessionObj.sessionName === 'string' && sessionObj.sessionName
      ? sessionObj.sessionName
      : 'Active session';

  let newsStatus: ChecklistTrafficLight = 'green';
  let newsSummary = `${sessionName}; no blocking high-impact news`;
  if (hasBlockingNewsOrSession) {
    newsStatus = 'red';
    newsSummary =
      conditions?.reasons.find((r) => r.severity === 'NOT_ADVISED')?.text ||
      'High-impact news or thin/closed session window';
  } else if (hasCautionNewsOrSession) {
    newsStatus = 'amber';
    newsSummary =
      conditions?.reasons.find((r) => r.severity === 'CAUTION')?.text ||
      `${sessionName} (lighter activity or upcoming news)`;
  }

  // 6. Spread / cost
  const payoutPct = typeof signal.payoutPct === 'number' ? signal.payoutPct : 85;
  const breakEven = typeof signal.breakEvenWinRatePct === 'number' ? signal.breakEvenWinRatePct : 54.05;
  let costStatus: ChecklistTrafficLight = 'green';
  let costSummary =
    signal.profile === 'MT5'
      ? typeof spreadPips === 'number' && spreadPips > 0
        ? `Estimated spread: ${spreadPips.toFixed(1)} pips — check your MT5 broker quote`
        : 'Compare live MT5 broker spread against stop distance'
      : `At ${payoutPct}% payout, break-even requires > ${breakEven.toFixed(2)}%`;

  if (blocker === 'SPREAD_TOO_HIGH') {
    costStatus = 'red';
    costSummary = 'Spread/cost is too high relative to stop distance';
  } else if (signal.profile !== 'MT5' && payoutPct < 80) {
    costStatus = 'amber';
    costSummary = `Lower ${payoutPct}% payout raises break-even bar to ${breakEven.toFixed(2)}%`;
  }

  const items: TradeChecklistItem[] = [
    {
      id: 'higher_timeframe_trend',
      label: '1. Higher-timeframe trend',
      status: htfStatus,
      summary: htfSummary,
    },
    {
      id: 'near_key_level',
      label: '2. Near a key level?',
      status: levelStatus,
      summary: levelSummary,
    },
    {
      id: 'momentum',
      label: '3. Momentum',
      status: momStatus,
      summary: momSummary,
    },
    {
      id: 'volatility',
      label: '4. Volatility',
      status: volStatus,
      summary: volSummary,
    },
    {
      id: 'news_session',
      label: '5. News / session',
      status: newsStatus,
      summary: newsSummary,
    },
    {
      id: 'spread_cost',
      label: '6. Spread / cost',
      status: costStatus,
      summary: costSummary,
    },
  ];

  const whyWaitText =
    dir === 'WAIT'
      ? signal.whyNotTrade || signal.plainLanguageReason || signal.reasons?.[0] || 'Conditions do not line up right now.'
      : null;

  const horizonKey = String(signal.expiry || signal.timeframe || '').toLowerCase();
  let historicalContextText: string | null = null;
  let historicalTested = false;
  if (isLongerBinaryHorizon(horizonKey)) {
    const hist = getHorizonHistoricalContext(horizonKey, customResearchResults);
    historicalContextText = hist.summaryText;
    historicalTested = hist.tested;
  }

  return {
    items,
    whyWaitText,
    historicalContextText,
    historicalTested,
  };
}
