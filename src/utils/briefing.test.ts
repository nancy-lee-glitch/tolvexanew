/**
 * briefing.test.ts — Deterministic unit tests for Stage P1 Market Briefing builder.
 */

import assert from 'node:assert/strict';
import type { AssetConfig } from '../types.ts';
import type { Candle } from '../services/liveFeed.ts';
import type { MarketEventItem } from './engines/types.ts';
import { computeMarketContext } from './engines/marketContext.ts';
import { assessConditions } from './conditions.ts';
import {
  BANNED_BRIEFING_TERMS,
  BRIEFING_STANDING_DISCLAIMER,
  buildMarketBriefing,
  formatBriefingShareText,
  validateBriefingLanguage,
} from './briefing.ts';

function makeCandles(opts: {
  count: number;
  startSec: number;
  stepSec: number;
  startPrice: number;
  slopePerBar: number;
  spread: number;
  oscillation?: number;
}): Candle[] {
  const out: Candle[] = [];
  let prevClose = opts.startPrice;
  for (let i = 0; i < opts.count; i++) {
    const time = opts.startSec + i * opts.stepSec;
    const osc = opts.oscillation ? Math.sin(i * 0.85) * opts.oscillation : 0;
    const open = prevClose;
    const close = Math.max(0.0001, opts.startPrice + i * opts.slopePerBar + osc);
    const high = Math.max(open, close) + opts.spread * 0.65;
    const low = Math.max(0.00005, Math.min(open, close) - opts.spread * 0.65);
    out.push({ time, open, high, low, close });
    prevClose = close;
  }
  return out;
}

function buildCandleSuite(params: {
  nowSec: number;
  basePrice: number;
  slopeSign: 1 | -1 | 0;
  pipSize: number;
  pipRangeD1: number;
}) {
  const stepD1 = 86400;
  const stepH4 = 14400;
  const stepH1 = 3600;
  const stepM15 = 900;
  const d1Spread = params.pipRangeD1 * params.pipSize;
  const h4Spread = d1Spread * 0.45;
  const h1Spread = d1Spread * 0.25;
  const m15Spread = d1Spread * 0.12;

  const slopeD1 = params.slopeSign * params.pipSize * 12;
  const slopeH4 = params.slopeSign * params.pipSize * 4;
  const slopeH1 = params.slopeSign * params.pipSize * 2;
  const slopeM15 = params.slopeSign * params.pipSize * 1;
  const osc = params.slopeSign === 0 ? params.pipSize * 14 : 0;

  const d1 = makeCandles({
    count: 60,
    startSec: params.nowSec - 60 * stepD1,
    stepSec: stepD1,
    startPrice: params.basePrice - slopeD1 * 59,
    slopePerBar: slopeD1,
    spread: d1Spread,
    oscillation: osc,
  });
  const h4 = makeCandles({
    count: 90,
    startSec: params.nowSec - 90 * stepH4,
    stepSec: stepH4,
    startPrice: params.basePrice - slopeH4 * 89,
    slopePerBar: slopeH4,
    spread: h4Spread,
    oscillation: osc * 0.6,
  });
  const h1 = makeCandles({
    count: 260,
    startSec: params.nowSec - 260 * stepH1,
    stepSec: stepH1,
    startPrice: params.basePrice - slopeH1 * 259,
    slopePerBar: slopeH1,
    spread: h1Spread,
    oscillation: osc * 0.4,
  });
  const m15 = makeCandles({
    count: 100,
    startSec: params.nowSec - 100 * stepM15,
    stepSec: stepM15,
    startPrice: params.basePrice - slopeM15 * 99,
    slopePerBar: slopeM15,
    spread: m15Spread,
    oscillation: osc * 0.25,
  });

  const spot = m15[m15.length - 1].close;
  return { d1, h4, h1, m15, spot };
}

function assertCleanLanguageAndNoPercentages(
  label: string,
  briefing: ReturnType<typeof buildMarketBriefing>
) {
  const validation = validateBriefingLanguage(briefing);
  assert.equal(
    validation.ok,
    true,
    `[${label}] Language validation failed:\n${validation.violations.join('\n')}`
  );

  for (const sec of briefing.sections) {
    for (const sentence of sec.sentences) {
      assert.equal(
        sentence.includes('%'),
        false,
        `[${label}] Bare percentage symbol found in ${sec.id}: "${sentence}"`
      );
    }
  }
}

const EURUSD: AssetConfig = {
  symbol: 'frxEURUSD',
  name: 'EUR/USD',
  type: 'FOREX',
  decimals: 5,
  pipSize: 0.0001,
  distanceUnit: 'pips',
  exchange_is_open: true,
};

const USDJPY: AssetConfig = {
  symbol: 'frxUSDJPY',
  name: 'USD/JPY',
  type: 'FOREX',
  decimals: 3,
  pipSize: 0.01,
  distanceUnit: 'pips',
  exchange_is_open: true,
};

const XAUUSD: AssetConfig = {
  symbol: 'frxXAUUSD',
  name: 'XAU/USD',
  type: 'COMMODITY',
  decimals: 2,
  pipSize: 0.01,
  distanceUnit: 'pips',
  exchange_is_open: true,
};

const BTCUSD: AssetConfig = {
  symbol: 'cryBTCUSD',
  name: 'BTC/USD',
  type: 'CRYPTO',
  decimals: 2,
  pipSize: 1.0,
  distanceUnit: 'points',
  exchange_is_open: true,
};

const US500: AssetConfig = {
  symbol: 'OTC_SPC',
  name: 'US 500',
  type: 'INDEX',
  decimals: 2,
  pipSize: 0.01,
  tickSize: 0.01,
  distanceUnit: 'price',
  exchange_is_open: true,
};

const R100: AssetConfig = {
  symbol: 'R_100',
  name: 'Volatility 100 Index',
  type: 'SYNTH',
  decimals: 2,
  pipSize: 0.01,
  tickSize: 0.01,
  distanceUnit: 'price',
  exchange_is_open: true,
};

const ACTIVE_WEEKDAY_MS = Date.UTC(2026, 10, 18, 13, 25, 0); // Wednesday 13:25 UTC (London/NY overlap)
const WEEKEND_CLOSED_MS = Date.UTC(2026, 10, 21, 14, 0, 0); // Saturday 14:00 UTC

// ---------------------------------------------------------------------------
// 1. Fixture: Trending market (EUR/USD bearish across all 4 timeframes)
// ---------------------------------------------------------------------------
{
  const suite = buildCandleSuite({
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
    basePrice: 1.085,
    slopeSign: -1,
    pipSize: 0.0001,
    pipRangeD1: 75,
  });
  const ctx = computeMarketContext({
    asset: EURUSD,
    currentPrice: suite.spot,
    m15Candles: suite.m15,
    h1Candles: suite.h1,
    h4Candles: suite.h4,
    d1Candles: suite.d1,
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
  });
  const cond = assessConditions({
    asset: EURUSD,
    platformProfile: 'MT5',
    feedStatus: 'LIVE',
    tickAgeSeconds: 1,
    nowMs: ACTIVE_WEEKDAY_MS,
    marketContext: ctx,
    upcomingEvents: [],
  });
  const briefing = buildMarketBriefing({
    asset: EURUSD,
    spot: suite.spot,
    marketContext: ctx,
    conditions: cond,
    upcomingEvents: [],
    nowMs: ACTIVE_WEEKDAY_MS,
    lastUpdatedMs: ACTIVE_WEEKDAY_MS,
    feedStatus: 'LIVE',
    d1Candles: suite.d1,
  });

  assert.deepEqual(
    briefing.sections.map((s) => s.id),
    [
      'headline',
      'trend',
      'volatility',
      'where_price_is',
      'timing',
      'scheduled_events',
      'conditions',
      'what_would_change',
      'data_note',
    ]
  );
  assert.ok(briefing.headline.includes('EUR/USD'));
  assert.ok(briefing.headline.toLowerCase().includes('trend is down'));
  assert.equal(briefing.isMarketClosed, false);
  assert.equal(briefing.isFeedDelayed, false);
  assert.ok(
    briefing.sections.find((s) => s.id === 'volatility')?.sentences.join(' ').includes('pip')
  );
  assertCleanLanguageAndNoPercentages('trending-eurusd', briefing);

  const shareText = formatBriefingShareText(briefing, {
    siteName: 'Tickvere',
    siteUrl: 'https://tickvere.app',
  });
  assert.ok(shareText.includes(briefing.headline));
  assert.ok(shareText.includes(BRIEFING_STANDING_DISCLAIMER));
  assert.ok(shareText.includes('Tickvere'));
  assert.ok(shareText.includes('https://tickvere.app'));
}

// ---------------------------------------------------------------------------
// 2. Fixture: Ranging / Mixed sideways market
// ---------------------------------------------------------------------------
{
  const suite = buildCandleSuite({
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
    basePrice: 1.092,
    slopeSign: 0,
    pipSize: 0.0001,
    pipRangeD1: 35,
  });
  const ctx = computeMarketContext({
    asset: EURUSD,
    currentPrice: suite.spot,
    m15Candles: suite.m15,
    h1Candles: suite.h1,
    h4Candles: suite.h4,
    d1Candles: suite.d1,
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
  });
  const cond = assessConditions({
    asset: EURUSD,
    platformProfile: 'MT5',
    feedStatus: 'LIVE',
    tickAgeSeconds: 1,
    nowMs: ACTIVE_WEEKDAY_MS,
    marketContext: ctx,
    upcomingEvents: [],
  });
  const briefing = buildMarketBriefing({
    asset: EURUSD,
    spot: suite.spot,
    marketContext: ctx,
    conditions: cond,
    upcomingEvents: [],
    nowMs: ACTIVE_WEEKDAY_MS,
    feedStatus: 'LIVE',
    d1Candles: suite.d1,
  });

  const trendText = briefing.sections.find((s) => s.id === 'trend')?.sentences.join(' ') || '';
  assert.ok(trendText.includes('M15') && trendText.includes('H1') && trendText.includes('H4') && trendText.includes('D1'));
  assertCleanLanguageAndNoPercentages('ranging-eurusd', briefing);
}

// ---------------------------------------------------------------------------
// 3. Fixture: Closed market (weekend)
// ---------------------------------------------------------------------------
{
  const suite = buildCandleSuite({
    nowSec: Math.floor(WEEKEND_CLOSED_MS / 1000),
    basePrice: 1.084,
    slopeSign: 1,
    pipSize: 0.0001,
    pipRangeD1: 60,
  });
  const closedAsset: AssetConfig = { ...EURUSD, exchange_is_open: false };
  const ctx = computeMarketContext({
    asset: closedAsset,
    currentPrice: suite.spot,
    m15Candles: suite.m15,
    h1Candles: suite.h1,
    h4Candles: suite.h4,
    d1Candles: suite.d1,
    nowSec: Math.floor(WEEKEND_CLOSED_MS / 1000),
  });
  const cond = assessConditions({
    asset: closedAsset,
    platformProfile: 'MT5',
    feedStatus: 'MARKET_CLOSED',
    nowMs: WEEKEND_CLOSED_MS,
    marketContext: ctx,
    upcomingEvents: [],
  });
  const briefing = buildMarketBriefing({
    asset: closedAsset,
    spot: suite.spot,
    marketContext: ctx,
    conditions: cond,
    nowMs: WEEKEND_CLOSED_MS,
    feedStatus: 'MARKET_CLOSED',
    d1Candles: suite.d1,
  });

  assert.equal(briefing.isMarketClosed, true);
  assert.ok(briefing.headline.toLowerCase().includes('closed'));
  const timingText = briefing.sections.find((s) => s.id === 'timing')?.sentences.join(' ') || '';
  assert.ok(timingText.toLowerCase().includes('reopens'));
  assertCleanLanguageAndNoPercentages('closed-market', briefing);
}

// ---------------------------------------------------------------------------
// 4. Fixture: Delayed feed
// ---------------------------------------------------------------------------
{
  const suite = buildCandleSuite({
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
    basePrice: 1.088,
    slopeSign: 1,
    pipSize: 0.0001,
    pipRangeD1: 50,
  });
  const ctx = computeMarketContext({
    asset: EURUSD,
    currentPrice: suite.spot,
    m15Candles: suite.m15,
    h1Candles: suite.h1,
    h4Candles: suite.h4,
    d1Candles: suite.d1,
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
  });
  const cond = assessConditions({
    asset: EURUSD,
    platformProfile: 'BINARY_QUICK',
    feedStatus: 'DELAYED',
    tickAgeSeconds: 18,
    nowMs: ACTIVE_WEEKDAY_MS,
    marketContext: ctx,
    upcomingEvents: [],
  });
  const briefing = buildMarketBriefing({
    asset: EURUSD,
    spot: suite.spot,
    marketContext: ctx,
    conditions: cond,
    nowMs: ACTIVE_WEEKDAY_MS,
    feedStatus: 'DELAYED',
    d1Candles: suite.d1,
  });

  assert.equal(briefing.isMarketClosed, false);
  assert.equal(briefing.isFeedDelayed, true);
  const condText = briefing.sections.find((s) => s.id === 'conditions')?.sentences.join(' ') || '';
  assert.ok(condText.toLowerCase().includes('not advised'));
  assertCleanLanguageAndNoPercentages('delayed-feed', briefing);
}

// ---------------------------------------------------------------------------
// 5. Fixture: Scheduled high-impact event soon (shows UTC + local time, sanitized)
// ---------------------------------------------------------------------------
{
  const suite = buildCandleSuite({
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
    basePrice: 1.087,
    slopeSign: 1,
    pipSize: 0.0001,
    pipRangeD1: 55,
  });
  const ctx = computeMarketContext({
    asset: EURUSD,
    currentPrice: suite.spot,
    m15Candles: suite.m15,
    h1Candles: suite.h1,
    h4Candles: suite.h4,
    d1Candles: suite.d1,
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
  });
  const events: MarketEventItem[] = [
    {
      id: 'ev-1',
      starts_at: new Date(ACTIVE_WEEKDAY_MS + 45 * 60 * 1000).toISOString(),
      currency: 'USD',
      title: 'US Core Retail Sales Report',
      impact: 'HIGH',
    },
    {
      id: 'ev-2',
      starts_at: new Date(ACTIVE_WEEKDAY_MS + 3 * 3600 * 1000).toISOString(),
      currency: 'JPY', // Irrelevant to EUR/USD
      title: 'BoJ Commentary',
      impact: 'HIGH',
    },
  ];
  const cond = assessConditions({
    asset: EURUSD,
    platformProfile: 'MT5',
    feedStatus: 'LIVE',
    tickAgeSeconds: 2,
    nowMs: ACTIVE_WEEKDAY_MS,
    marketContext: ctx,
    upcomingEvents: events,
  });
  const briefing = buildMarketBriefing({
    asset: EURUSD,
    spot: suite.spot,
    marketContext: ctx,
    conditions: cond,
    upcomingEvents: events,
    nowMs: ACTIVE_WEEKDAY_MS,
    feedStatus: 'LIVE',
    d1Candles: suite.d1,
  });

  const eventText =
    briefing.sections.find((s) => s.id === 'scheduled_events')?.sentences.join(' ') || '';
  assert.ok(eventText.includes('HIGH USD'));
  assert.ok(eventText.includes('14:10 UTC'));
  assert.ok(eventText.includes('local time'));
  assert.equal(eventText.includes('BoJ Commentary'), false);
  assertCleanLanguageAndNoPercentages('event-soon', briefing);
}

// ---------------------------------------------------------------------------
// 6. Unit formatting checks across all 6 required asset types
// ---------------------------------------------------------------------------
const unitCases: Array<{
  asset: AssetConfig;
  basePrice: number;
  pipRangeD1: number;
  expectedUnitWord: string;
  expectedDecimals: number;
}> = [
  { asset: EURUSD, basePrice: 1.085, pipRangeD1: 70, expectedUnitWord: 'pip', expectedDecimals: 5 },
  { asset: USDJPY, basePrice: 154.2, pipRangeD1: 110, expectedUnitWord: 'pip', expectedDecimals: 3 },
  { asset: XAUUSD, basePrice: 2645.5, pipRangeD1: 2400, expectedUnitWord: 'pip', expectedDecimals: 2 },
  { asset: BTCUSD, basePrice: 91250.0, pipRangeD1: 2200, expectedUnitWord: 'point', expectedDecimals: 2 },
  { asset: US500, basePrice: 5950.25, pipRangeD1: 5500, expectedUnitWord: 'price unit', expectedDecimals: 2 },
  { asset: R100, basePrice: 1425.75, pipRangeD1: 2500, expectedUnitWord: 'price unit', expectedDecimals: 2 },
];

for (const tc of unitCases) {
  const suite = buildCandleSuite({
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
    basePrice: tc.basePrice,
    slopeSign: 1,
    pipSize: tc.asset.pipSize,
    pipRangeD1: tc.pipRangeD1,
  });
  const ctx = computeMarketContext({
    asset: tc.asset,
    currentPrice: suite.spot,
    m15Candles: suite.m15,
    h1Candles: suite.h1,
    h4Candles: suite.h4,
    d1Candles: suite.d1,
    nowSec: Math.floor(ACTIVE_WEEKDAY_MS / 1000),
  });
  const cond = assessConditions({
    asset: tc.asset,
    platformProfile: 'MT5',
    feedStatus: 'LIVE',
    tickAgeSeconds: 1,
    nowMs: ACTIVE_WEEKDAY_MS,
    marketContext: ctx,
    upcomingEvents: [],
  });
  const briefing = buildMarketBriefing({
    asset: tc.asset,
    spot: suite.spot,
    marketContext: ctx,
    conditions: cond,
    upcomingEvents: [],
    nowMs: ACTIVE_WEEKDAY_MS,
    feedStatus: 'LIVE',
    d1Candles: suite.d1,
  });

  assert.equal(briefing.decimals, tc.expectedDecimals, `Unexpected decimals for ${tc.asset.symbol}`);
  const volText = briefing.sections.find((s) => s.id === 'volatility')?.sentences.join(' ') || '';
  const whereText = briefing.sections.find((s) => s.id === 'where_price_is')?.sentences.join(' ') || '';
  assert.ok(
    volText.includes(tc.expectedUnitWord) || whereText.includes(tc.expectedUnitWord),
    `Expected unit "${tc.expectedUnitWord}" for ${tc.asset.symbol}, got vol="${volText}", where="${whereText}"`
  );
  if (tc.asset.symbol === 'R_100') {
    const evText = briefing.sections.find((s) => s.id === 'scheduled_events')?.sentences.join(' ') || '';
    assert.ok(evText.toLowerCase().includes('synthetic'));
  }
  assertCleanLanguageAndNoPercentages(`unit-${tc.asset.symbol}`, briefing);
}

// ---------------------------------------------------------------------------
// 7. Validator checks: catches banned terms & >25-word sentences, allows quoted level names
// ---------------------------------------------------------------------------
{
  for (const term of BANNED_BRIEFING_TERMS) {
    const bad = validateBriefingLanguage({
      headline: `Test ${term} headline.`,
      disclaimer: BRIEFING_STANDING_DISCLAIMER,
      sections: [],
    });
    assert.equal(bad.ok, false, `Validator failed to catch banned term "${term}"`);
  }

  const quotedLevelOnly = validateBriefingLanguage({
    headline: 'EUR/USD: trend is up on all four timeframes; volatility is near normal.',
    disclaimer: BRIEFING_STANDING_DISCLAIMER,
    sections: [
      {
        id: 'where_price_is',
        title: 'Where price is',
        sentences: ['Nearest level above is "Short Target Zone" at 1.10000 (15.0 pips away).'],
      },
    ],
  });
  assert.equal(quotedLevelOnly.ok, true);

  const tooLong = validateBriefingLanguage({
    headline: 'EUR/USD: trend is up.',
    disclaimer: BRIEFING_STANDING_DISCLAIMER,
    sections: [
      {
        id: 'trend',
        title: 'Trend',
        sentences: [
          'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five twenty-six.',
        ],
      },
    ],
  });
  assert.equal(tooLong.ok, false);
}

console.log('✓ briefing.test.ts: all Market Briefing tests passed');
