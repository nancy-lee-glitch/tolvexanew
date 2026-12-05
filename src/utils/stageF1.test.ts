import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AssetConfig } from '../types.ts';
import type { Candle } from '../services/liveFeed.ts';
import type { MarketEventItem } from './engines/types.ts';
import { ASSETS } from '../services/symbolMap.ts';
import {
  MARKET_RADAR_DISCLAIMER,
  clearMarketRadarCache,
  evaluateMarketRadarAsset,
  findBannedRadarTerms,
  formatRadarPrice,
  loadMarketRadarSnapshot,
  rankMarketRadarRows,
  selectCuratedRadarAssets,
} from './marketRadar.ts';
import { VipSafeRadarModal } from '../components/VipSafeRadarModal.tsx';
import { ErrorBoundary } from '../components/ErrorBoundary.tsx';

function assert(cond: unknown, msg: string) {
  if (!cond) {
    throw new Error(`FAIL: ${msg}`);
  }
  console.log(`PASS: ${msg}`);
}

function makeCandles(
  count: number,
  stepSec: number,
  endSec: number,
  options: {
    startPrice: number;
    driftPerBar: number;
    baseRange: number;
    boostHourUtc?: number;
    boostMult?: number;
    lateRangeMult?: number;
  }
): Candle[] {
  const candles: Candle[] = [];
  let price = options.startPrice;
  const startSec = endSec - (count - 1) * stepSec;

  for (let i = 0; i < count; i++) {
    const t = startSec + i * stepSec;
    const hr = new Date(t * 1000).getUTCHours();
    let mult = 0.75 + 0.45 * Math.sin((2 * Math.PI * i) / 17);
    if (stepSec >= 86400 && options.lateRangeMult === undefined) {
      // Smooth 28-day ATR wave landing right around ~53rd percentile on the final bar
      const fromEnd = count - 1 - i;
      mult = 1 + 0.45 * Math.sin(((fromEnd + 9) * 2 * Math.PI) / 28);
    } else if (stepSec < 86400) {
      if (hr >= 12 && hr <= 16) {
        mult *= 1.15;
      }
      if (options.boostHourUtc !== undefined && hr === options.boostHourUtc) {
        mult *= options.boostMult ?? 1.25;
      }
    }
    if (options.lateRangeMult !== undefined && i >= count - 40) {
      mult *= options.lateRangeMult;
    }
    const halfRange = (options.baseRange * mult) / 2;
    const open = price;
    const close = Math.max(0.0001, open + options.driftPerBar);
    const high = Math.max(open, close) + halfRange;
    const low = Math.max(0.0001, Math.min(open, close) - halfRange);
    candles.push({ time: t, open, high, low, close });
    price = close;
  }
  return candles;
}

const FX_ASSET: AssetConfig = {
  symbol: 'frxEURUSD',
  name: 'EUR/USD',
  type: 'FOREX',
  decimals: 5,
  pipSize: 0.0001,
  tickSize: 0.00001,
  distanceUnit: 'pips',
};

const GBP_ASSET: AssetConfig = {
  symbol: 'frxGBPUSD',
  name: 'GBP/USD',
  type: 'FOREX',
  decimals: 5,
  pipSize: 0.0001,
  tickSize: 0.00001,
  distanceUnit: 'pips',
};

const CRYPTO_ASSET: AssetConfig = {
  symbol: 'cryBTCUSD',
  name: 'BTC/USD',
  type: 'CRYPTO',
  decimals: 2,
  pipSize: 1,
  tickSize: 0.01,
  distanceUnit: 'points',
};

const JPY_ASSET: AssetConfig = {
  symbol: 'frxUSDJPY',
  name: 'USD/JPY',
  type: 'FOREX',
  decimals: 3,
  pipSize: 0.01,
  tickSize: 0.001,
  distanceUnit: 'pips',
};

async function runStageF1Tests() {
  console.log('\nStage F1 Market Radar & ErrorBoundary Tests:\n');

  // 1. Curated list excludes synthetics and caps at 20
  const largeMix: AssetConfig[] = [
    ...ASSETS,
    ...Array.from({ length: 30 }, (_, i) => ({
      symbol: `frxPAIR${i}`,
      name: `PAIR/${i}`,
      type: 'FOREX' as const,
      decimals: 4,
      pipSize: 0.0001,
    })),
  ];
  const curated = selectCuratedRadarAssets(largeMix);
  assert(
    curated.length === 20 && curated.every((a) => a.type !== 'SYNTH' && !a.symbol.startsWith('R_') && !a.symbol.startsWith('1HZ')),
    'selectCuratedRadarAssets excludes synthetics and caps at 20 assets'
  );

  // 2. Missing / empty / corrupted candles never throw and never produce undefined or NaN
  const nowWednesday14Utc = Date.UTC(2026, 2, 4, 14, 0, 0);
  const noDataRow = evaluateMarketRadarAsset({
    asset: FX_ASSET,
    d1Candles: [],
    h1Candles: undefined,
    nowMs: nowWednesday14Utc,
  });
  assert(noDataRow.status === 'no_data', 'Empty candles yields status="no_data"');
  assert(
    formatRadarPrice(noDataRow.referencePrice, noDataRow.decimals) === 'No data',
    'Missing reference price formats as "No data" without throwing'
  );
  const badCandlesRow = evaluateMarketRadarAsset({
    asset: GBP_ASSET,
    d1Candles: [{ time: NaN, open: NaN, high: NaN, low: NaN, close: NaN }],
    h1Candles: [{ time: 1700000000, open: 1.2, high: 1.21, low: 1.19, close: NaN }],
    nowMs: nowWednesday14Utc,
  });
  assert(
    badCandlesRow.status === 'no_data' &&
      !JSON.stringify(badCandlesRow).includes('NaN') &&
      !JSON.stringify(badCandlesRow).includes('undefined'),
    'NaN candle prices sanitize cleanly to no_data with zero NaN or undefined leakage'
  );

  // 3. Scoring breakdown & ranking order on synthetic fixtures
  const endSec = Math.floor(nowWednesday14Utc / 1000);
  // Strong clean bullish trend + normal mid-range volatility + hour 14 in busier half + no news
  const d1Clean = makeCandles(80, 86400, endSec, {
    startPrice: 1.05,
    driftPerBar: 0.0012,
    baseRange: 0.008,
  });
  const h1Clean = makeCandles(900, 3600, endSec, {
    startPrice: 1.07,
    driftPerBar: 0.00012,
    baseRange: 0.0022,
    boostHourUtc: 14,
    boostMult: 2.0,
  });

  const cleanRow = evaluateMarketRadarAsset({
    asset: FX_ASSET,
    d1Candles: d1Clean,
    h1Candles: h1Clean,
    upcomingEvents: [],
    nowMs: nowWednesday14Utc,
  });
  assert(
    cleanRow.status === 'ready' &&
      cleanRow.conditionLevel === 'OK' &&
      cleanRow.conditionLabel === 'Good' &&
      cleanRow.trafficLight === 'green' &&
      cleanRow.scoreBreakdown.conditionsPoints === 3 &&
      cleanRow.scoreBreakdown.busierHourPoints === 1 &&
      cleanRow.scoreBreakdown.noNewsPoints === 1 &&
      cleanRow.scoreBreakdown.trendAgreePoints === 1 &&
      cleanRow.score >= 6,
    `Clean fixture ranks high with Good conditions (${cleanRow.score}/7)`
  );

  // Mixed fixture: D1 vs H1 disagree -> CAUTION (+1) and no trendAgreePoints
  const d1Down = makeCandles(80, 86400, endSec, {
    startPrice: 1.35,
    driftPerBar: -0.0015,
    baseRange: 0.009,
  });
  const h1Up = makeCandles(900, 3600, endSec, {
    startPrice: 1.25,
    driftPerBar: 0.00012,
    baseRange: 0.0022,
    boostHourUtc: 14,
    boostMult: 1.8,
  });
  const mixedRow = evaluateMarketRadarAsset({
    asset: GBP_ASSET,
    d1Candles: d1Down,
    h1Candles: h1Up,
    upcomingEvents: [],
    nowMs: nowWednesday14Utc,
  });
  assert(
    mixedRow.conditionLevel === 'CAUTION' &&
      mixedRow.conditionLabel === 'Mixed' &&
      mixedRow.trafficLight === 'amber' &&
      mixedRow.scoreBreakdown.trendAgreePoints === 0 &&
      mixedRow.score < cleanRow.score,
    `Disagreeing trend fixture scores lower with Mixed conditions (${mixedRow.score}/7)`
  );

  // Poor fixture: high-impact USD event within 15 minutes -> NOT_ADVISED (+0) & noNewsPoints=0
  const nearNews: MarketEventItem[] = [
    {
      id: 'ev1',
      title: 'US CPI Release',
      currency: 'USD',
      impact: 'HIGH',
      starts_at: new Date(nowWednesday14Utc + 10 * 60_000).toISOString(),
    },
  ];
  const poorRow = evaluateMarketRadarAsset({
    asset: CRYPTO_ASSET,
    d1Candles: d1Clean.map((c) => ({ ...c, open: c.open * 50000, high: c.high * 50000, low: c.low * 50000, close: c.close * 50000 })),
    h1Candles: h1Clean.map((c) => ({ ...c, open: c.open * 50000, high: c.high * 50000, low: c.low * 50000, close: c.close * 50000 })),
    upcomingEvents: nearNews,
    nowMs: nowWednesday14Utc,
  });
  assert(
    poorRow.conditionLevel === 'NOT_ADVISED' &&
      poorRow.conditionLabel === 'Poor' &&
      poorRow.trafficLight === 'red' &&
      poorRow.scoreBreakdown.conditionsPoints === 0 &&
      poorRow.scoreBreakdown.noNewsPoints === 0,
    `High-impact news fixture receives Poor / red / 0 news points (${poorRow.score}/7)`
  );

  const ranked = rankMarketRadarRows([noDataRow, poorRow, mixedRow, cleanRow]);
  assert(
    ranked[0].symbol === FX_ASSET.symbol &&
      ranked[1].symbol === GBP_ASSET.symbol &&
      ranked[2].symbol === CRYPTO_ASSET.symbol &&
      ranked[3].symbol === FX_ASSET.symbol &&
      ranked[3].status === 'no_data',
    'rankMarketRadarRows sorts ready assets descending by score and pushes no_data last'
  );

  // 4. Loader skips failing symbol fetch cleanly + 5-minute in-memory cache
  clearMarketRadarCache();
  let fetchCount = 0;
  const firstSnapshot = await loadMarketRadarSnapshot({
    assets: [FX_ASSET, JPY_ASSET, GBP_ASSET],
    nowMs: nowWednesday14Utc,
    upcomingEvents: [],
    fetchCandles: async (symbol, tf) => {
      fetchCount += 1;
      if (symbol === JPY_ASSET.symbol) {
        throw new Error('Simulated fetch timeout');
      }
      if (symbol === GBP_ASSET.symbol) {
        return tf === '1d' ? d1Down : h1Up;
      }
      return tf === '1d' ? d1Clean : h1Clean;
    },
  });
  assert(
    !firstSnapshot.fromCache &&
      firstSnapshot.skippedCount === 1 &&
      firstSnapshot.rows.length === 2 &&
      firstSnapshot.topThree.length === 2,
    'loadMarketRadarSnapshot skips rejected asset fetch without failing healthy rows'
  );

  const prevFetchCount = fetchCount;
  const cachedSnapshot = await loadMarketRadarSnapshot({
    assets: [FX_ASSET, JPY_ASSET, GBP_ASSET],
    nowMs: nowWednesday14Utc + 2 * 60_000,
    upcomingEvents: [],
    fetchCandles: async () => {
      fetchCount += 1;
      return [];
    },
  });
  assert(
    cachedSnapshot.fromCache === true && fetchCount === prevFetchCount,
    'loadMarketRadarSnapshot serves cached snapshot within 5 minutes without refetching'
  );

  const forcedSnapshot = await loadMarketRadarSnapshot({
    assets: [FX_ASSET, GBP_ASSET],
    nowMs: nowWednesday14Utc + 2 * 60_000,
    forceRefresh: true,
    upcomingEvents: [],
    fetchCandles: async (symbol, tf) => {
      fetchCount += 1;
      if (symbol === GBP_ASSET.symbol) return tf === '1d' ? d1Down : h1Up;
      return tf === '1d' ? d1Clean : h1Clean;
    },
  });
  assert(
    forcedSnapshot.fromCache === false && fetchCount > prevFetchCount,
    'forceRefresh bypasses the 5-minute cache'
  );

  // 5. Render VipSafeRadarModal across populated, no_data, and loading states + banned-words check
  const populatedHtml = renderToStaticMarkup(
    React.createElement(VipSafeRadarModal, {
      isOpen: true,
      onClose: () => {},
      onSelectAsset: () => {},
      initialSnapshot: {
        rows: [
          cleanRow,
          mixedRow,
          poorRow,
          { ...noDataRow, asset: JPY_ASSET, symbol: JPY_ASSET.symbol, name: 'USD/JPY' },
        ],
        topThree: [cleanRow, mixedRow, poorRow],
        fetchedAtMs: nowWednesday14Utc,
        skippedCount: 0,
        fromCache: false,
      },
    })
  );

  const loadingHtml = renderToStaticMarkup(
    React.createElement(VipSafeRadarModal, {
      isOpen: true,
      onClose: () => {},
      onSelectAsset: () => {},
      initialSnapshot: null,
      initialLoading: true,
    })
  );

  assert(
    populatedHtml.includes(MARKET_RADAR_DISCLAIMER) &&
      populatedHtml.includes('Pick for me') &&
      populatedHtml.includes('Conditions: Good') &&
      populatedHtml.includes('Conditions: Mixed') &&
      populatedHtml.includes('Conditions: Poor') &&
      populatedHtml.includes('No data') &&
      !populatedHtml.includes('undefined') &&
      !populatedHtml.includes('NaN') &&
      !populatedHtml.includes('SAFE TO TRADE') &&
      !populatedHtml.includes('UPGRADE TO VIP'),
    'Rendered Market Radar shows disclaimer, Pick for me, Good/Mixed/Poor badges, No data fallback, and removes VIP/safety claims'
  );

  assert(
    loadingHtml.includes(MARKET_RADAR_DISCLAIMER) &&
      loadingHtml.includes('Loading'),
    'Loading state displays Loading rows cleanly and retains disclaimer'
  );

  const rowStrings = ranked.flatMap((r) => [
    r.name,
    r.conditionLabel,
    ...r.reasons,
  ]);
  const modalSource = readFileSync(resolve(process.cwd(), 'src/components/VipSafeRadarModal.tsx'), 'utf8');
  const htmlStrippedText = populatedHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const loadingStrippedText = loadingHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  const bannedInRows = findBannedRadarTerms(rowStrings);
  const bannedInRendered = findBannedRadarTerms([htmlStrippedText, loadingStrippedText]);
  const bannedInSource = findBannedRadarTerms([modalSource]);

  assert(
    bannedInRows.length === 0 &&
      bannedInRendered.length === 0 &&
      bannedInSource.length === 0,
    `Banned words test passes cleanly (hits: rows=${bannedInRows.length}, rendered=${bannedInRendered.length}, source=${bannedInSource.length})`
  );

  // 6. Component-level ErrorBoundary and Root ErrorBoundary verification
  const panelDerived = ErrorBoundary.getDerivedStateFromError(new Error('Panel render crash'));
  assert(
    panelDerived.hasError === true && panelDerived.error?.message === 'Panel render crash',
    'ErrorBoundary.getDerivedStateFromError captures thrown error message'
  );

  const panelBoundary = new ErrorBoundary({
    variant: 'panel',
    panelName: 'Market Radar',
    onClose: () => {},
    children: React.createElement('div', null, 'ok'),
  });
  (panelBoundary as any).state = {
    hasError: true,
    error: new Error('Simulated panel crash'),
    componentStack: '',
    copied: false,
  };
  const panelHtml = renderToStaticMarkup(panelBoundary.render() as React.ReactElement);
  assert(
    panelHtml.includes('This panel could not load.') &&
      panelHtml.includes('Retry') &&
      panelHtml.includes('Market Radar') &&
      panelHtml.includes('Close'),
    'Component-level ErrorBoundary renders "This panel could not load." + Retry without crashing whole app'
  );

  const rootBoundary = new ErrorBoundary({
    variant: 'root',
    fallbackTitle: 'Something went wrong loading the app',
    children: React.createElement('div', null, 'ok'),
  });
  (rootBoundary as any).state = {
    hasError: true,
    error: new Error('Top-level render failure'),
    componentStack: '',
    copied: false,
  };
  const rootHtml = renderToStaticMarkup(rootBoundary.render() as React.ReactElement);
  assert(
    rootHtml.includes('Top-level render failure') &&
      rootHtml.includes('Reload') &&
      rootHtml.includes('Copy error details'),
    'Root ErrorBoundary renders failure reason with Reload and Copy error details buttons'
  );

  // Verify panel boundary does not affect siblings when composed cleanly
  const parentWithFaultyPanel = renderToStaticMarkup(
    React.createElement(
      'div',
      null,
      React.createElement('header', null, 'App Shell'),
      React.createElement(
        ErrorBoundary,
        { variant: 'panel', panelName: 'Faulty Tab', children: null },
        panelBoundary.render() as React.ReactElement
      ),
      React.createElement('footer', null, 'Footer Intact')
    )
  );
  assert(
    parentWithFaultyPanel.includes('App Shell') &&
      parentWithFaultyPanel.includes('This panel could not load.') &&
      parentWithFaultyPanel.includes('Footer Intact'),
    'Panel ErrorBoundary failure keeps surrounding shell and siblings intact'
  );

  console.log('\nAll Stage F1 checks passed!');
}

runStageF1Tests().catch((err) => {
  console.error(err);
  process.exit(1);
});
