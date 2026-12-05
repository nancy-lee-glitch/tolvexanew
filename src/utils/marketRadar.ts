/**
 * marketRadar.ts — Stage F1 Market Radar conditions ranking & 5-minute cached loader.
 *
 * Strictly descriptive: ranks market conditions from cached D1 and H1 candles using
 * computeMarketContext, assessConditions, and upcoming scheduled events.
 * Never depends on live multi-asset tick buffers, never predicts price direction,
 * and handles missing/failed asset data safely without undefined or NaN.
 */

import type { AssetConfig, FeedHealthStatus } from '../types.ts';
import type { Candle } from '../services/liveFeed.ts';
import { isSyntheticAsset } from '../services/symbolMap.ts';
import { resolveAssetPipSpec, inferAssetCurrencies } from './instrumentMeta.ts';
import {
  computeMarketContext,
  type MarketContextSummary,
  type TrendDirectionLabel,
} from './engines/marketContext.ts';
import type { MarketEventItem } from './engines/types.ts';
import {
  assessConditions,
  type ConditionLevel,
  type ConditionsConfig,
  type ConditionsUserState,
} from './conditions.ts';

export const MAX_RADAR_ASSETS = 20;
export const RADAR_CACHE_TTL_MS = 5 * 60 * 1000;
export const MARKET_RADAR_DISCLAIMER =
  'Ranks market conditions. It does not predict which trade will win.';

export type MarketRadarConditionLabel = 'Good' | 'Mixed' | 'Poor';
export type MarketRadarTrafficLight = 'green' | 'amber' | 'red' | 'slate';
export type MarketRadarRowStatus = 'ready' | 'no_data';

export interface MarketRadarScoreBreakdown {
  conditionsPoints: number;
  volatilityNormalPoints: number;
  busierHourPoints: number;
  noNewsPoints: number;
  trendAgreePoints: number;
}

export interface MarketRadarRow {
  symbol: string;
  name: string;
  type: AssetConfig['type'];
  decimals: number;
  status: MarketRadarRowStatus;
  referencePrice: number | null;
  conditionLevel: ConditionLevel;
  conditionLabel: MarketRadarConditionLabel;
  trafficLight: MarketRadarTrafficLight;
  score: number;
  maxScore: number;
  scoreBreakdown: MarketRadarScoreBreakdown;
  reasons: string[];
  atrPercentile30d: number | null;
  trendD1: TrendDirectionLabel;
  trendH4: TrendDirectionLabel;
  trendH1: TrendDirectionLabel;
  isBusierHour: boolean;
  hasHighNewsWithin60m: boolean;
  marketContext: MarketContextSummary | null;
  asset: AssetConfig;
}

export interface MarketRadarSnapshot {
  rows: MarketRadarRow[];
  topThree: MarketRadarRow[];
  fetchedAtMs: number;
  skippedCount: number;
  fromCache: boolean;
}

export const BANNED_RADAR_WORDS: readonly string[] = [
  'will',
  'expected to',
  'likely',
  'buy',
  'sell',
  'signal',
  'profit',
  'safe to trade',
  'guarantee',
];

/**
 * Selects up to 20 non-synthetic assets from the registry, deduplicated by symbol.
 */
export function selectCuratedRadarAssets(
  assets: readonly AssetConfig[],
  maxAssets = MAX_RADAR_ASSETS
): AssetConfig[] {
  const seen = new Set<string>();
  const out: AssetConfig[] = [];

  for (const asset of assets) {
    if (!asset || typeof asset.symbol !== 'string' || !asset.symbol.trim()) continue;
    if (asset.type === 'SYNTH' || isSyntheticAsset(asset)) continue;
    if (seen.has(asset.symbol)) continue;
    seen.add(asset.symbol);
    out.push(asset);
    if (out.length >= maxAssets) break;
  }

  return out;
}

/**
 * Resamples H1 candles into 4-hour UTC buckets without needing extra H4 network calls.
 */
export function resampleH1ToH4(h1Candles: readonly Candle[]): Candle[] {
  if (!Array.isArray(h1Candles) || h1Candles.length === 0) return [];
  const sorted = [...h1Candles]
    .filter(
      (c) =>
        c &&
        Number.isFinite(c.time) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close)
    )
    .sort((a, b) => a.time - b.time);

  const out: Candle[] = [];
  let currentBucket = -1;
  let bar: Candle | null = null;

  for (const c of sorted) {
    const bucket = Math.floor(c.time / 14400) * 14400;
    if (bucket !== currentBucket || !bar) {
      if (bar) out.push(bar);
      currentBucket = bucket;
      bar = {
        time: bucket,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      };
    } else {
      bar.high = Math.max(bar.high, c.high);
      bar.low = Math.min(bar.low, c.low);
      bar.close = c.close;
    }
  }
  if (bar) out.push(bar);
  return out;
}

/**
 * Maps ConditionLevel to human Conditions label ("Good" / "Mixed" / "Poor") & traffic light.
 */
export function mapConditionToDisplay(level: ConditionLevel): {
  conditionLabel: MarketRadarConditionLabel;
  trafficLight: Exclude<MarketRadarTrafficLight, 'slate'>;
} {
  if (level === 'OK') {
    return { conditionLabel: 'Good', trafficLight: 'green' };
  }
  if (level === 'CAUTION') {
    return { conditionLabel: 'Mixed', trafficLight: 'amber' };
  }
  return { conditionLabel: 'Poor', trafficLight: 'red' };
}

/**
 * Checks whether a matching HIGH-impact scheduled event falls within +/- 60 minutes of nowMs.
 */
export function hasHighImpactEventWithin60m(
  events: readonly MarketEventItem[] | undefined,
  asset: AssetConfig,
  nowMs: number
): boolean {
  if (!Array.isArray(events) || events.length === 0) return false;
  if (asset.type === 'SYNTH' || isSyntheticAsset(asset)) return false;

  const { baseCcy, quoteCcy } = inferAssetCurrencies(asset);
  const windowMs = 60 * 60_000;

  for (const ev of events) {
    if (!ev || ev.impact !== 'HIGH') continue;
    const startMs = Date.parse(ev.starts_at);
    if (!Number.isFinite(startMs)) continue;
    if (Math.abs(startMs - nowMs) > windowMs) continue;

    const ccy = (ev.currency || '').toUpperCase().trim();
    const matchesCurrency =
      ccy === 'ALL' ||
      (Boolean(ccy) && (ccy === baseCcy || ccy === quoteCcy)) ||
      (ccy === 'USD' &&
        (asset.type === 'CRYPTO' ||
          asset.type === 'COMMODITY' ||
          asset.type === 'INDEX' ||
          asset.type === 'STOCK'));

    if (matchesCurrency) return true;
  }

  return false;
}

/**
 * Checks whether the current UTC hour ranks in the busier half of historical H1 hours.
 */
export function isCurrentUtcHourInBusierHalf(
  marketContext: MarketContextSummary | null | undefined,
  utcHour: number
): boolean {
  const hours = marketContext?.sessionProfile?.hours;
  if (!Array.isArray(hours) || hours.length === 0) return false;

  const populated = hours.filter(
    (h) => h.avgRangePips !== null && Number.isFinite(h.avgRangePips) && h.sampleCount > 0
  );
  if (populated.length < 2) return false;

  const maxRange = Math.max(...populated.map((h) => h.avgRangePips ?? 0));
  const minRange = Math.min(...populated.map((h) => h.avgRangePips ?? 0));
  if (maxRange <= minRange) return false;

  const sortedDesc = [...populated].sort((a, b) => {
    const diff = (b.avgRangePips ?? 0) - (a.avgRangePips ?? 0);
    return diff !== 0 ? diff : a.hourUtc - b.hourUtc;
  });

  const busierCount = Math.max(1, Math.floor(sortedDesc.length / 2));
  const busierSet = new Set(sortedDesc.slice(0, busierCount).map((h) => h.hourUtc));
  return busierSet.has(utcHour);
}

/**
 * Checks whether D1, H4, and H1 trends all have >= 5 bars, non-Neutral bias, and agree.
 */
export function doD1H4H1TrendsAgree(
  marketContext: MarketContextSummary | null | undefined
): {
  agree: boolean;
  d1: TrendDirectionLabel;
  h4: TrendDirectionLabel;
  h1: TrendDirectionLabel;
} {
  const table = marketContext?.trendTable || [];
  const d1Row = table.find((r) => r.timeframe === 'D1');
  const h4Row = table.find((r) => r.timeframe === 'H4');
  const h1Row = table.find((r) => r.timeframe === 'H1');

  const d1: TrendDirectionLabel = d1Row?.direction ?? 'Neutral';
  const h4: TrendDirectionLabel = h4Row?.direction ?? 'Neutral';
  const h1: TrendDirectionLabel = h1Row?.direction ?? 'Neutral';

  const enoughBars =
    (d1Row?.sampleCount ?? 0) >= 5 &&
    (h4Row?.sampleCount ?? 0) >= 5 &&
    (h1Row?.sampleCount ?? 0) >= 5;

  const agree =
    enoughBars &&
    d1 !== 'Neutral' &&
    d1 === h4 &&
    h4 === h1;

  return { agree, d1, h4, h1 };
}

export interface EvaluateMarketRadarAssetInput {
  asset: AssetConfig;
  d1Candles?: Candle[] | null;
  h1Candles?: Candle[] | null;
  upcomingEvents?: MarketEventItem[];
  conditionsConfig?: Partial<ConditionsConfig>;
  nowMs?: number;
  feedStatus?: FeedHealthStatus | string;
  userState?: ConditionsUserState;
}

/**
 * Formats a price safely for radar display, returning "No data" when missing/invalid.
 */
export function formatRadarPrice(price: number | null | undefined, decimals: number): string {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    return 'No data';
  }
  const safeDec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 8 ? decimals : 2;
  return price.toFixed(safeDec);
}

/**
 * Scores and builds a single Market Radar row safely. Never throws on empty/missing data.
 */
export function evaluateMarketRadarAsset(
  input: EvaluateMarketRadarAssetInput
): MarketRadarRow {
  const asset = input.asset;
  const spec = resolveAssetPipSpec(asset);
  const nowMs =
    typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const utcHour = new Date(nowMs).getUTCHours();

  const validD1 = Array.isArray(input.d1Candles)
    ? input.d1Candles.filter(
        (c) =>
          c &&
          Number.isFinite(c.time) &&
          Number.isFinite(c.open) &&
          Number.isFinite(c.high) &&
          Number.isFinite(c.low) &&
          Number.isFinite(c.close) &&
          c.close > 0
      )
    : [];

  const validH1 = Array.isArray(input.h1Candles)
    ? input.h1Candles.filter(
        (c) =>
          c &&
          Number.isFinite(c.time) &&
          Number.isFinite(c.open) &&
          Number.isFinite(c.high) &&
          Number.isFinite(c.low) &&
          Number.isFinite(c.close) &&
          c.close > 0
      )
    : [];

  const latestH1Close = validH1.length > 0 ? validH1[validH1.length - 1].close : null;
  const latestD1Close = validD1.length > 0 ? validD1[validD1.length - 1].close : null;
  const referencePrice =
    latestH1Close !== null && Number.isFinite(latestH1Close)
      ? latestH1Close
      : latestD1Close !== null && Number.isFinite(latestD1Close)
      ? latestD1Close
      : null;

  if (referencePrice === null) {
    return {
      symbol: asset.symbol,
      name: asset.name || asset.symbol,
      type: asset.type,
      decimals: spec.decimals,
      status: 'no_data',
      referencePrice: null,
      conditionLevel: 'NOT_ADVISED',
      conditionLabel: 'Poor',
      trafficLight: 'slate',
      score: 0,
      maxScore: 7,
      scoreBreakdown: {
        conditionsPoints: 0,
        volatilityNormalPoints: 0,
        busierHourPoints: 0,
        noNewsPoints: 0,
        trendAgreePoints: 0,
      },
      reasons: ['No data available right now.'],
      atrPercentile30d: null,
      trendD1: 'Neutral',
      trendH4: 'Neutral',
      trendH1: 'Neutral',
      isBusierHour: false,
      hasHighNewsWithin60m: false,
      marketContext: null,
      asset,
    };
  }

  const h4Candles = resampleH1ToH4(validH1);
  const marketContext = computeMarketContext({
    asset,
    currentPrice: referencePrice,
    m15Candles: [],
    h1Candles: validH1,
    h4Candles,
    d1Candles: validD1,
    nowSec: Math.floor(nowMs / 1000),
  });

  const conditions = assessConditions({
    asset,
    platformProfile: 'MT5',
    feedStatus: input.feedStatus ?? 'LIVE',
    tickAgeSeconds: null,
    nowMs,
    marketContext,
    upcomingEvents: input.upcomingEvents,
    userState: input.userState,
    config: input.conditionsConfig,
  });

  const { conditionLabel, trafficLight } = mapConditionToDisplay(conditions.level);
  const conditionsPoints =
    conditions.level === 'OK' ? 3 : conditions.level === 'CAUTION' ? 1 : 0;

  const atrPct = marketContext.volatilityRegime.percentile30d;
  const volSample = marketContext.volatilityRegime.sampleCount;
  const volatilityNormalPoints =
    typeof atrPct === 'number' &&
    Number.isFinite(atrPct) &&
    volSample > 0 &&
    atrPct >= 30 &&
    atrPct <= 75
      ? 1
      : 0;

  const busierHour = isCurrentUtcHourInBusierHalf(marketContext, utcHour);
  const busierHourPoints = busierHour ? 1 : 0;

  const newsWithin60m = hasHighImpactEventWithin60m(input.upcomingEvents, asset, nowMs);
  const noNewsPoints = newsWithin60m ? 0 : 1;

  const trends = doD1H4H1TrendsAgree(marketContext);
  const trendAgreePoints = trends.agree ? 1 : 0;

  const score =
    conditionsPoints +
    volatilityNormalPoints +
    busierHourPoints +
    noNewsPoints +
    trendAgreePoints;

  const reasons: string[] = [];
  if (conditions.level === 'OK') {
    reasons.push('Conditions: Good (+3)');
  } else if (conditions.level === 'CAUTION') {
    reasons.push('Conditions: Mixed (+1)');
  } else {
    reasons.push('Conditions: Poor (+0)');
  }

  if (volatilityNormalPoints > 0 && atrPct !== null) {
    reasons.push(`30-day volatility normal (${Math.round(atrPct)}th pct, +1)`);
  }
  if (busierHourPoints > 0) {
    reasons.push('Busier half of UTC hours (+1)');
  }
  if (noNewsPoints > 0) {
    reasons.push('No high-impact event within 60m (+1)');
  }
  if (trendAgreePoints > 0) {
    reasons.push(`D1, H4, H1 trends align: ${trends.d1} (+1)`);
  }

  for (const r of conditions.reasons) {
    if (r?.text) reasons.push(r.text);
  }

  return {
    symbol: asset.symbol,
    name: asset.name || asset.symbol,
    type: asset.type,
    decimals: spec.decimals,
    status: 'ready',
    referencePrice,
    conditionLevel: conditions.level,
    conditionLabel,
    trafficLight,
    score,
    maxScore: 7,
    scoreBreakdown: {
      conditionsPoints,
      volatilityNormalPoints,
      busierHourPoints,
      noNewsPoints,
      trendAgreePoints,
    },
    reasons,
    atrPercentile30d: atrPct,
    trendD1: trends.d1,
    trendH4: trends.h4,
    trendH1: trends.h1,
    isBusierHour: busierHour,
    hasHighNewsWithin60m: newsWithin60m,
    marketContext,
    asset,
  };
}

/**
 * Sorts Market Radar rows by score descending (ready rows before no_data rows).
 */
export function rankMarketRadarRows(rows: readonly MarketRadarRow[]): MarketRadarRow[] {
  return [...rows].sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'ready' ? -1 : 1;
    }
    if (b.score !== a.score) return b.score - a.score;
    if (b.scoreBreakdown.conditionsPoints !== a.scoreBreakdown.conditionsPoints) {
      return b.scoreBreakdown.conditionsPoints - a.scoreBreakdown.conditionsPoints;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * Validates that no predictive or advisory banned words appear in radar strings
 * outside the required standing disclaimer.
 */
export function findBannedRadarTerms(texts: readonly string[]): string[] {
  const hits: string[] = [];
  for (const raw of texts) {
    if (!raw) continue;
    const cleaned = raw.replaceAll(MARKET_RADAR_DISCLAIMER, '');
    for (const term of BANNED_RADAR_WORDS) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      const re = new RegExp(`\\b${escaped}\\b`, 'i');
      if (re.test(cleaned)) {
        hits.push(`${term} in "${cleaned.slice(0, 120)}"`);
      }
    }
  }
  return hits;
}

// 5-minute in-memory cache
let cachedRadarEntry: {
  cacheKey: string;
  snapshot: MarketRadarSnapshot;
  storedAtMs: number;
} | null = null;

export function clearMarketRadarCache(): void {
  cachedRadarEntry = null;
}

export interface LoadMarketRadarOptions {
  assets: readonly AssetConfig[];
  upcomingEvents?: MarketEventItem[];
  conditionsConfig?: Partial<ConditionsConfig>;
  userState?: ConditionsUserState;
  nowMs?: number;
  forceRefresh?: boolean;
  feedStatus?: FeedHealthStatus | string;
  fetchCandles: (symbol: string, tf: '1d' | '1h', count: number) => Promise<Candle[]>;
  fetchEvents?: () => Promise<MarketEventItem[]>;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(`Timeout after ${ms}ms (${label})`)), ms);
    promise.then(
      (val) => {
        clearTimeout(id);
        resolve(val);
      },
      (err) => {
        clearTimeout(id);
        reject(err);
      }
    );
  });
}

/**
 * Loads D1 & H1 cached candles in parallel for up to 20 non-synthetic curated assets,
 * caches the ranked result for 5 minutes in memory, and skips any failed asset safely.
 */
export async function loadMarketRadarSnapshot(
  opts: LoadMarketRadarOptions
): Promise<MarketRadarSnapshot> {
  const curated = selectCuratedRadarAssets(opts.assets, MAX_RADAR_ASSETS);
  const nowMs =
    typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const cacheKey = `${curated.map((a) => a.symbol).join(',')}|${new Date(nowMs).getUTCHours()}`;

  if (
    !opts.forceRefresh &&
    cachedRadarEntry &&
    cachedRadarEntry.cacheKey === cacheKey &&
    nowMs - cachedRadarEntry.storedAtMs < RADAR_CACHE_TTL_MS
  ) {
    return {
      ...cachedRadarEntry.snapshot,
      fromCache: true,
    };
  }

  let events: MarketEventItem[] = opts.upcomingEvents || [];
  if (!opts.upcomingEvents && opts.fetchEvents) {
    events = await opts.fetchEvents().catch(() => []);
  }

  const settled = await Promise.allSettled(
    curated.map(async (asset) => {
      const [d1Candles, h1Candles] = await Promise.all([
        withTimeout(opts.fetchCandles(asset.symbol, '1d', 90), 10_000, `${asset.symbol}:1d`),
        withTimeout(opts.fetchCandles(asset.symbol, '1h', 1400), 10_000, `${asset.symbol}:1h`),
      ]);
      return { asset, d1Candles, h1Candles };
    })
  );

  const builtRows: MarketRadarRow[] = [];
  let skippedCount = 0;

  for (const res of settled) {
    if (res.status === 'rejected') {
      skippedCount += 1;
      continue;
    }
    try {
      const row = evaluateMarketRadarAsset({
        asset: res.value.asset,
        d1Candles: res.value.d1Candles,
        h1Candles: res.value.h1Candles,
        upcomingEvents: events,
        conditionsConfig: opts.conditionsConfig,
        nowMs,
        feedStatus: opts.feedStatus ?? 'LIVE',
        userState: opts.userState,
      });
      builtRows.push(row);
    } catch (err) {
      console.warn('[MarketRadar] Skipped failed row:', res.value?.asset?.symbol, err);
      skippedCount += 1;
    }
  }

  const ranked = rankMarketRadarRows(builtRows);
  const topThree = ranked.filter((r) => r.status === 'ready').slice(0, 3);

  const snapshot: MarketRadarSnapshot = {
    rows: ranked,
    topThree,
    fetchedAtMs: nowMs,
    skippedCount,
    fromCache: false,
  };

  cachedRadarEntry = {
    cacheKey,
    snapshot,
    storedAtMs: nowMs,
  };

  return snapshot;
}
