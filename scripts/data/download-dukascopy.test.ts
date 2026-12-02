/**
 * scripts/data/download-dukascopy.test.ts — Offline Verification for Stage R2 Dukascopy Converter
 */

import { strict as assert } from 'node:assert';
import {
  DEFAULT_FROM_DATE,
  DEFAULT_TO_DATE,
  REQUESTED_INSTRUMENTS,
  StreamingOhlcAggregator,
  StreamingSpreadAccumulator,
  buildUtcMonthSlices,
  compareOverlapM15WithDeriv,
  computeWeekdayGapSeconds,
  formatDataQualityReport,
  parseCliArgs,
  resolveInstrumentFromLibrary,
} from './download-dukascopy.ts';
import type { Candle } from '../../src/utils/engines/types.ts';

// 1. Dynamic library instrument resolution
{
  const missingList: string[] = [];
  const resolvedMap = new Map<string, string>();
  for (const spec of REQUESTED_INSTRUMENTS) {
    const res = resolveInstrumentFromLibrary(spec);
    if (!res.resolved) {
      missingList.push(res.missingMessage || spec.requestedKey);
    } else {
      resolvedMap.set(spec.derivSymbol, res.resolved.dukaId);
    }
  }

  assert.equal(missingList.length, 0, `Unexpected missing instruments: ${missingList.join('; ')}`);
  assert.equal(resolvedMap.get('frxEURUSD'), 'eurusd');
  assert.equal(resolvedMap.get('frxXAUUSD'), 'xauusd');
  assert.equal(resolvedMap.get('cryBTCUSD'), 'btcusd');
  assert.equal(resolvedMap.get('OTC_SPC'), 'usa500idxusd');
  assert.equal(resolvedMap.get('OTC_NDX'), 'usatechidxusd');
  assert.equal(resolvedMap.get('OTC_DJI'), 'usa30idxusd');

  const bogus = resolveInstrumentFromLibrary({
    requestedKey: 'NONEXISTENT_999',
    derivSymbol: 'OTC_FAKE',
    displayName: 'Fake Index',
    assetType: 'INDEX',
    matchCodeOrName: /^FAKE999\.IDX\/USD$/i,
  });
  assert.equal(bogus.resolved, null);
  assert.ok(bogus.missingMessage?.includes('skipping without guessing'));
}

// 2. CLI parsing & UTC month slices
{
  const def = parseCliArgs([]);
  assert.equal(def.fromDate, DEFAULT_FROM_DATE);
  assert.equal(def.toDate, DEFAULT_TO_DATE);
  assert.equal(def.overlap, false);

  const custom = parseCliArgs(['--from', '2024-01-15', '--to=2024-03-10', '--overlap']);
  assert.equal(custom.fromDate, '2024-01-15');
  assert.equal(custom.toDate, '2024-03-10');
  assert.equal(custom.overlap, true);

  const slices = buildUtcMonthSlices('2023-11-24', '2024-01-15');
  assert.equal(slices.length, 3);
  assert.equal(slices[0].monthKey, '2023-11');
  assert.equal(slices[0].fromIso, '2023-11-24T00:00:00.000Z');
  assert.equal(slices[0].toIso, '2023-12-01T00:00:00.000Z');
  assert.equal(slices[2].monthKey, '2024-01');
  assert.equal(slices[2].toIso, '2024-01-15T00:00:00.000Z');
}

// 3. Streaming OHLC aggregation (M1 -> M5 & H1)
{
  const baseSec = Date.UTC(2024, 0, 2, 12, 0, 0) / 1000;
  const m1Bars: Candle[] = [
    { time: baseSec + 0, open: 1.1, high: 1.101, low: 1.099, close: 1.1005 },
    { time: baseSec + 60, open: 1.1005, high: 1.102, low: 1.1, close: 1.1015 },
    { time: baseSec + 300, open: 1.1015, high: 1.103, low: 1.101, close: 1.1025 },
  ];

  const m5Agg = new StreamingOhlcAggregator(300);
  const h1Agg = new StreamingOhlcAggregator(3600);
  for (const b of m1Bars) {
    m5Agg.push(b);
    h1Agg.push(b);
  }
  const m5 = m5Agg.finalize();
  const h1 = h1Agg.finalize();

  assert.equal(m5.length, 2);
  assert.equal(m5[0].time, baseSec);
  assert.equal(m5[0].open, 1.1);
  assert.equal(m5[0].high, 1.102);
  assert.equal(m5[0].low, 1.099);
  assert.equal(m5[0].close, 1.1015);
  assert.equal(m5[1].time, baseSec + 300);
  assert.equal(h1.length, 1);
  assert.equal(h1[0].high, 1.103);
}

// 4. Streaming hourly spread accumulator
{
  const h13 = Date.UTC(2024, 0, 2, 13, 0, 0) / 1000;
  const h22 = Date.UTC(2024, 0, 2, 22, 0, 0) / 1000;
  const bids: Candle[] = [
    { time: h13, open: 1.1, high: 1.1, low: 1.1, close: 1.1 },
    { time: h22, open: 1.1, high: 1.1, low: 1.1, close: 1.1 },
  ];
  const asks: Candle[] = [
    { time: h13, open: 1.1001, high: 1.1001, low: 1.1001, close: 1.1001 }, // 1.0 pip
    { time: h22, open: 1.1003, high: 1.1003, low: 1.1003, close: 1.1003 }, // 3.0 pips
  ];

  const acc = new StreamingSpreadAccumulator();
  acc.pushMonth(bids, asks);
  const sum = acc.summarize(
    { symbol: 'frxEURUSD', name: 'EUR/USD', type: 'FOREX', decimals: 5, pipSize: 0.0001, distanceUnit: 'pips' },
    'eurusd'
  );
  assert.equal(sum.sampleCount, 2);
  assert.equal(sum.overallAvgSpreadUnits, 2.0);
  assert.equal(sum.hourlyUtc[13].avgSpreadUnits, 1.0);
  assert.equal(sum.hourlyUtc[22].avgSpreadUnits, 3.0);
}

// 5. Weekday gap detection, overlap comparison, and data-quality report formatting
{
  // Normal weekend close (Fri 21:00 UTC -> Sun 21:00 UTC) should NOT count as a weekday gap > 1h
  const fri21 = Date.UTC(2024, 0, 5, 21, 0, 0) / 1000;
  const sun21 = Date.UTC(2024, 0, 7, 21, 0, 0) / 1000;
  assert.ok(computeWeekdayGapSeconds(fri21, sun21) <= 3600);

  // Mid-week 3h outage on Wednesday SHOULD trigger weekday gap > 1h
  const wed10 = Date.UTC(2024, 0, 3, 10, 0, 0) / 1000;
  const wed13 = Date.UTC(2024, 0, 3, 13, 0, 0) / 1000;
  assert.ok(computeWeekdayGapSeconds(wed10, wed13) > 3600);

  // Overlap M15 comparison
  const t0 = Date.UTC(2025, 11, 1, 0, 0, 0) / 1000;
  const dukaM15: Candle[] = [0, 1, 2, 3, 4].map((i) => ({
    time: t0 + i * 900,
    open: 1.1 + i * 0.001,
    high: 1.1 + i * 0.0012,
    low: 1.1 + i * 0.0008,
    close: 1.1 + (i + 1) * 0.001,
  }));
  const derivM15: Candle[] = dukaM15.map((c) => ({
    ...c,
    close: c.close + 0.0001, // constant +1.0 pip offset -> perfect correlation 1.0, median diff 1.0 pip
  }));
  const comp = compareOverlapM15WithDeriv({
    dukaM15,
    derivM15,
    pipSize: 0.0001,
    unitLabel: 'pips',
  });
  assert.equal(comp?.matchedM15Bars, 5);
  assert.ok(Math.abs((comp?.medianAbsPriceDiffUnits ?? 0) - 1.0) < 1e-6);
  assert.ok((comp?.m15ReturnCorrelation ?? 0) > 0.999);

  const md = formatDataQualityReport({
    generatedAtIso: '2026-11-30T00:00:00.000Z',
    fromDate: DEFAULT_FROM_DATE,
    toDate: DEFAULT_TO_DATE,
    overlapEnabled: true,
    missingMessages: [],
    summaries: [
      {
        derivSymbol: 'frxEURUSD',
        dukaId: 'eurusd',
        counts: { M1: 700000, M5: 140000, M15: 46000, H1: 11500, H4: 2900, D1: 520 },
        weekdayGapsOver1h: 1,
        longestWeekdayGapHours: 2.0,
        duplicateTimestampsRaw: 0,
        nonPositivePrices: 0,
        jumpsOver10Pct: 0,
        maxJumpPct: 1.45,
        overlapComparison: comp,
      },
    ],
  });
  assert.ok(md.includes('frxEURUSD'));
  assert.ok(md.includes('1.00 pips'));
  assert.ok(md.includes('1.0000'));
}

console.log('PASS: All Stage R2 Dukascopy downloader & data-quality tests passed.');
