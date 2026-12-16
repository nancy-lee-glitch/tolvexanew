/**
 * scripts/test-k1-k4.ts — Comprehensive Verification Suite for Stages K1, K2, K3, K4
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ENTRY_LOCK_DELAY_SECONDS,
  parseExpirySeconds,
  resolveBinaryExpiryEpoch,
} from '../api/_lib/settlement.ts';
import { createSignalLogHandler } from '../api/_routes/signals/log.ts';
import { settleSingleSignalRecord } from '../api/_routes/signals/settle.ts';
import { analyzeBinarySignal } from '../src/utils/engines/binaryEngine.ts';
import type { Candle } from '../src/utils/engines/types.ts';
import { buildTradeChecklist } from '../src/utils/checklist.ts';
import {
  getHorizonHistoricalContext,
  isHorizonVerifiedPositive,
  isLongerBinaryHorizon,
} from '../src/utils/researchResultsLoader.ts';
import { SIGNAL_INFO_DISCLAIMER, buildResultView, getTimeframePeriodSeconds } from '../src/utils/resultView.ts';
import { BINARY_HORIZONS, BINARY_LONGER_HORIZONS } from '../src/components/SignalEngine.tsx';
import { SignalHistory, formatHistoryHorizonLabel } from '../src/components/SignalHistory.tsx';
import {
  importDukascopyCsvFolder,
  parseDukascopyCsvText,
} from './data/import-dukascopy-csv.ts';
import {
  BREAK_EVEN_PCT,
  DUKA_LONG_HYPOTHESES,
  DUKA_LONG_LEARNING_END_SEC,
  DUKA_LONG_LEARNING_START_SEC,
  DUKA_LONG_LOCKED_START_SEC,
  DUKA_LONG_PARAM_HASH,
  DUKA_LONG_VALIDATION_END_SEC,
  DUKA_LONG_VALIDATION_START_SEC,
  assertDukaLongParameterIntegrity,
  computeBinaryBlockStats,
  computeWilson95CiPct,
  evaluateDukaLongSurvival,
  resolveRequiredBarTimeframeForHorizon,
  runDukaLongResearch,
} from './research/dukaLong.ts';
import type { AssetConfig } from '../src/types.ts';

const EURUSD: AssetConfig = {
  symbol: 'frxEURUSD',
  name: 'EUR/USD',
  type: 'FOREX',
  decimals: 5,
  pipSize: 0.0001,
  tickSize: 0.00001,
  distanceUnit: 'pips',
};

function makeTrendCandles(count: number, endSec: number, stepSec: number, dir: 'UP' | 'DOWN', base = 1.1): Candle[] {
  const out: Candle[] = [];
  let price = base;
  const start = endSec - (count - 1) * stepSec;
  const step = dir === 'UP' ? 0.00018 : -0.00018;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = open + step;
    const wiggle = Math.abs(step) * (0.25 + 0.15 * ((i % 3) + 1));
    out.push({
      time: start + i * stepSec,
      open: +open.toFixed(5),
      high: +(Math.max(open, close) + wiggle).toFixed(5),
      low: +(Math.min(open, close) - wiggle).toFixed(5),
      close: +close.toFixed(5),
    });
    price = close;
  }
  return out;
}

function makeFakeSupabase(initialRows: Record<string, any> = {}) {
  const rows = new Map<string, any>(Object.entries(initialRows));
  let seq = 1;

  return {
    rows,
    from(table: string) {
      if (table === 'candles_cache') {
        const filters: any = {};
        return {
          select() { return this; },
          eq(col: string, val: any) { filters[col] = val; return this; },
          gte() { return this; },
          lte() { return this; },
          order() {
            return Promise.resolve({ data: filters.empty ? [] : [] });
          },
          upsert() {
            return Promise.resolve({ error: null });
          },
        };
      }
      if (table === 'signals') {
        let insertData: any = null;
        let updateData: any = null;
        let targetId: string | null = null;
        return {
          insert(payload: any) {
            const id = payload.id || `00000000-0000-4000-8000-00000000000${seq++}`;
            insertData = {
              id,
              ...payload,
              settled_at: null,
              outcome: null,
              settlement_price: null,
              integrity_flagged: false,
            };
            rows.set(id, insertData);
            return this;
          },
          select() { return this; },
          single() {
            return Promise.resolve({ data: insertData, error: null });
          },
          update(payload: any) {
            updateData = payload;
            return this;
          },
          eq(col: string, val: any) {
            if (col === 'id') targetId = val;
            return this;
          },
          is(_col: string, _val: null) {
            let applied: any = null;
            if (targetId && updateData && rows.has(targetId)) {
              const cur = rows.get(targetId);
              if (!cur.settled_at) {
                applied = { ...cur, ...updateData };
                rows.set(targetId, applied);
              }
            }
            const result = { data: applied, error: null };
            const chain: any = {
              select() {
                return {
                  maybeSingle() {
                    return Promise.resolve(result);
                  },
                  single() {
                    return Promise.resolve(result);
                  },
                };
              },
              then(onFulfilled: any, onRejected: any) {
                return Promise.resolve(result).then(onFulfilled, onRejected);
              },
            };
            return chain;
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };
}

function makeMockRes() {
  const out: { statusCode: number; body: any; headers: Record<string, string> } = {
    statusCode: 200,
    body: null,
    headers: {},
  };
  return {
    out,
    res: {
      setHeader(k: string, v: string) { out.headers[k] = v; },
      status(code: number) { out.statusCode = code; return this; },
      json(body: any) { out.body = body; return this; },
    },
  };
}

// =========================================================================
// K1 TESTS: 6-second entry lock, server entry price, settlement & DB migration
// =========================================================================
{
  const BASE_EPOCH = 1_750_000_000;
  let fakeNowSec = BASE_EPOCH;
  const supabase = makeFakeSupabase();

  const ticksByEpoch: Record<number, number> = {
    [BASE_EPOCH]: 1.10000,
    [BASE_EPOCH + 3]: 1.10040,
    [BASE_EPOCH + 6]: 1.10120, // Server authoritative entry tick at T + 6
    [BASE_EPOCH + 6 + 180]: 1.10150, // Exit tick at T + 6 + 180 (> 1.10120 -> WIN for CALL)
  };

  const derivFetcher = {
    async fetchTickAtEpoch(_sym: string, epochSec: number): Promise<number | null> {
      return ticksByEpoch[epochSec] ?? null;
    },
    async fetchM5Candles(_sym: string, startSec: number, endSec: number) {
      const bars = [];
      for (let t = startSec - 3000; t <= endSec + 300; t += 300) {
        bars.push({ open_time: t, o: 1.1010, h: 1.1020, l: 1.1000, c: 1.1012 });
      }
      return bars;
    },
  };

  const logHandler = createSignalLogHandler({
    getAdmin: () => supabase,
    authFn: async () => ({ userId: 42 }),
    rateLimitFn: async () => ({ allowed: true }),
    derivFetcher,
    nowMs: () => fakeNowSec * 1000,
  });

  // Client submits spoofed low entry_price at T
  const req = {
    method: 'POST',
    body: {
      asset: 'frxEURUSD',
      timeframe: '3m',
      expiry: '3m',
      direction: 'CALL',
      profile: 'BINARY_QUICK',
      entry_price: 1.09500, // spoofed!
      strength: 'Medium',
      inputs_snapshot: { payoutPct: 85 },
    },
  };
  const { res, out } = makeMockRes();
  await logHandler(req, res);

  assert.equal(out.statusCode, 201);
  assert.equal(out.body.entryEpoch, BASE_EPOCH + ENTRY_LOCK_DELAY_SECONDS);
  assert.equal(out.body.expiryEpoch, BASE_EPOCH + 6 + 180);

  const signalId = out.body.signalId as string;

  // Before T+6 (at T+3): ticks in 0..5s do NOT lock entry, signal stays PENDING
  fakeNowSec = BASE_EPOCH + 3;
  const rowAtT3 = supabase.rows.get(signalId);
  const resAtT3 = await settleSingleSignalRecord(rowAtT3, {
    supabase,
    derivFetcher,
    nowSec: () => fakeNowSec,
  });
  assert.equal(resAtT3.status, 'PENDING');
  assert.equal(supabase.rows.get(signalId).entry_source, 'client');

  // At T+6: server locks entry from Deriv tick (overriding spoofed client entry 1.09500 -> 1.10120)
  fakeNowSec = BASE_EPOCH + 6;
  const resAtT6 = await settleSingleSignalRecord(supabase.rows.get(signalId), {
    supabase,
    derivFetcher,
    nowSec: () => fakeNowSec,
  });
  assert.equal(resAtT6.status, 'PENDING');
  assert.equal(resAtT6.entrySource, 'server');
  assert.equal(resAtT6.entryPrice, 1.10120);
  assert.equal(supabase.rows.get(signalId).entry_price, 1.10120);
  assert.equal(supabase.rows.get(signalId).entry_source, 'server');

  // At T+6+179 (1s before expiry): still PENDING
  fakeNowSec = BASE_EPOCH + 6 + 179;
  const resBeforeExp = await settleSingleSignalRecord(supabase.rows.get(signalId), {
    supabase,
    derivFetcher,
    nowSec: () => fakeNowSec,
  });
  assert.equal(resBeforeExp.status, 'PENDING');

  // At T+6+180 (exact expiry_epoch): settles against tick 1.10150 vs server entry 1.10120 -> WIN
  fakeNowSec = BASE_EPOCH + 6 + 180;
  const resAtExp = await settleSingleSignalRecord(supabase.rows.get(signalId), {
    supabase,
    derivFetcher,
    nowSec: () => fakeNowSec,
  });
  assert.equal(resAtExp.status, 'SETTLED');
  assert.equal(resAtExp.outcome, 'WIN');
  assert.equal(resAtExp.entryPrice, 1.10120);
  assert.equal(resAtExp.settlementPrice, 1.10150);

  // Tie settles as DRAW (counts as loss in statistics)
  const tieRow = {
    id: '00000000-0000-4000-8000-000000000099',
    asset: 'frxEURUSD',
    timeframe: '3m',
    expiry: '3m',
    direction: 'CALL',
    profile: 'BINARY_QUICK',
    entry_price: 1.10120,
    entry_epoch: BASE_EPOCH + 6,
    entry_source: 'server' as const,
    expiry_epoch: BASE_EPOCH + 6 + 180,
    created_at: new Date(BASE_EPOCH * 1000).toISOString(),
  };
  const tieFetcher = {
    ...derivFetcher,
    async fetchTickAtEpoch() { return 1.10120; },
  };
  supabase.rows.set(tieRow.id, tieRow);
  const tieRes = await settleSingleSignalRecord(tieRow, {
    supabase,
    derivFetcher: tieFetcher,
    nowSec: () => BASE_EPOCH + 6 + 180,
  });
  assert.equal(tieRes.status, 'SETTLED');
  assert.equal(tieRes.outcome, 'DRAW');

  // Timeout (>5s mocked with 60ms) falls back to client live tick & marks entry_source = 'client'
  const slowFetcher = {
    ...derivFetcher,
    async fetchTickAtEpoch() {
      await new Promise((r) => setTimeout(r, 150));
      return 1.10999;
    },
  };
  const fallbackRow = {
    id: '00000000-0000-4000-8000-000000000088',
    asset: 'frxEURUSD',
    timeframe: '3m',
    expiry: '3m',
    direction: 'CALL',
    profile: 'BINARY_QUICK',
    entry_price: 1.10105,
    entry_epoch: BASE_EPOCH + 6,
    entry_source: 'client' as const,
    expiry_epoch: BASE_EPOCH + 6 + 180,
    created_at: new Date(BASE_EPOCH * 1000).toISOString(),
  };
  supabase.rows.set(fallbackRow.id, fallbackRow);
  const fallbackRes = await settleSingleSignalRecord(fallbackRow, {
    supabase,
    derivFetcher: slowFetcher,
    nowSec: () => BASE_EPOCH + 6 + 10,
    entryTickTimeoutMs: 50,
  });
  assert.equal(fallbackRes.status, 'PENDING');
  assert.equal(fallbackRes.entrySource, 'client');
  assert.equal(fallbackRes.entryPrice, 1.10105);

  // MT5 MARKET sets entry_epoch = created + 6; MT5 LIMIT leaves entry_epoch = null
  fakeNowSec = BASE_EPOCH;
  const mt5MarketMock = makeMockRes();
  await logHandler(
    {
      method: 'POST',
      body: {
        asset: 'frxEURUSD',
        timeframe: 'H1',
        direction: 'BUY',
        order_kind: 'MARKET',
        profile: 'MT5',
        entry_price: 1.1000,
        stop_loss: 1.0950,
        take_profit_1: 1.1080,
        take_profit_2: 1.1150,
      },
    },
    mt5MarketMock.res
  );
  assert.equal(mt5MarketMock.out.statusCode, 201);
  assert.equal(mt5MarketMock.out.body.entryEpoch, BASE_EPOCH + 6);

  const mt5LimitMock = makeMockRes();
  await logHandler(
    {
      method: 'POST',
      body: {
        asset: 'frxEURUSD',
        timeframe: 'H1',
        direction: 'BUY',
        order_kind: 'LIMIT',
        profile: 'MT5',
        entry_price: 1.0980,
        stop_loss: 1.0940,
        take_profit_1: 1.1060,
        take_profit_2: 1.1140,
      },
    },
    mt5LimitMock.res
  );
  assert.equal(mt5LimitMock.out.statusCode, 201);
  assert.equal(mt5LimitMock.out.body.entryEpoch, null);

  // Migration 020 check
  const mig020 = readFileSync(resolve(process.cwd(), 'supabase/migrations/020_entry_epoch.sql'), 'utf8');
  assert.ok(mig020.includes('entry_epoch'), '020_entry_epoch.sql must define entry_epoch');
  assert.ok(mig020.includes('entry_source'), '020_entry_epoch.sql must define entry_source');
  assert.ok(mig020.includes("'server'") && mig020.includes("'client'"));

  // SignalHistory UI renders "unverified entry" badge for entrySource === 'client' and longer expiry labels
  const histHtml = renderToStaticMarkup(
    React.createElement(SignalHistory, {
      activeAsset: EURUSD,
      signals: [
        {
          id: 'hist-k1-test',
          asset: 'EUR/USD',
          platform: 'Deriv',
          platformProfile: 'BINARY_QUICK',
          timeframe: '15m',
          expiry: '15m',
          direction: 'CALL',
          entryPrice: 1.10105,
          entryEpoch: BASE_EPOCH + 6,
          expiryEpoch: BASE_EPOCH + 6 + 900,
          entrySource: 'client',
          strength: 'Medium',
          sparkline: [1.1010, 1.10105],
          generatedAt: BASE_EPOCH * 1000,
          outcome: 'PENDING',
        },
      ],
    })
  );
  assert.ok(histHtml.includes('unverified entry'), 'SignalHistory must flag client fallback as unverified entry');
  assert.equal(formatHistoryHorizonLabel('60m'), '60 MIN');

  console.log('PASS [K1]: 6s entry lock, server entry override, timeout fallback, DRAW=loss, MT5 MARKET/LIMIT, migration & history badge');
}

// =========================================================================
// K2 TESTS: Longer horizons (5m..60m, max 60m), H1+M15 check, Checklist UI & untested High cap
// =========================================================================
{
  assert.equal(parseExpirySeconds('5m'), 300);
  assert.equal(parseExpirySeconds('10m'), 600);
  assert.equal(parseExpirySeconds('15m'), 900);
  assert.equal(parseExpirySeconds('30m'), 1800);
  assert.equal(parseExpirySeconds('60m'), 3600);
  assert.equal(parseExpirySeconds('1h'), 3600);
  assert.throws(() => parseExpirySeconds('0m'));
  assert.throws(() => parseExpirySeconds('61m'));
  assert.throws(() => parseExpirySeconds('2h'));

  assert.equal(getTimeframePeriodSeconds('10m'), 600);
  assert.equal(getTimeframePeriodSeconds('15m'), 900);
  assert.equal(getTimeframePeriodSeconds('30m'), 1800);
  assert.equal(getTimeframePeriodSeconds('60m'), 3600);

  assert.deepEqual(
    BINARY_HORIZONS.map((h) => h.id),
    ['auto', '1m', '2m', '3m', '4m', '5m']
  );
  assert.deepEqual(
    BINARY_LONGER_HORIZONS.map((h) => h.id),
    ['5m', '10m', '15m', '30m', '60m']
  );

  // Aligning vs conflicting H1 & M15 tests at Tuesday London/NY overlap mid-minute timestamp (sec=25)
  const NOW_SEC = Math.floor(Date.UTC(2025, 5, 17, 14, 0, 25) / 1000);
  const NOW_MS = NOW_SEC * 1000;
  const m1Bull = makeTrendCandles(60, NOW_SEC, 60, 'UP', 1.085);
  const m5Bull = makeTrendCandles(35, NOW_SEC, 300, 'UP', 1.088);
  const m15Bull = makeTrendCandles(35, NOW_SEC, 900, 'UP', 1.080);
  const h1Bull = makeTrendCandles(35, NOW_SEC, 3600, 'UP', 1.050);
  const h1Bear = makeTrendCandles(35, NOW_SEC, 3600, 'DOWN', 1.180);
  const ticksBull = Array.from({ length: 20 }, (_, i) => ({
    time: NOW_SEC - (19 - i),
    price: +(m1Bull[m1Bull.length - 1].close - 0.0004 + i * 0.00003).toFixed(5),
  }));

  for (const exp of ['10m', '15m', '30m', '60m'] as const) {
    // Disagreement: H1 BEARISH vs M15 BULLISH -> WAIT "Higher timeframes disagree"
    const disagree = analyzeBinarySignal({
      asset: EURUSD,
      platform: 'deriv',
      m1Candles: m1Bull,
      m5Candles: m5Bull,
      m15Candles: m15Bull,
      h1Candles: h1Bear,
      ticks: ticksBull,
      feedStatus: 'LIVE',
      preferredExpiry: exp,
      horizonVerified: false,
      nowMs: NOW_MS,
    });
    assert.equal(disagree.direction, 'WAIT', `${exp} must WAIT when H1 & M15 disagree`);
    assert.equal(disagree.whyNotTrade, 'Higher timeframes disagree');
    assert.equal((disagree.inputsSnapshot as any).blocker, 'HTF_DISAGREEMENT');

    // Checklist shows Why WAIT + 6 items + Not yet tested text
    const checklistWait = buildTradeChecklist({
      signal: {
        ...disagree,
        asset: EURUSD.name,
        profile: 'BINARY_QUICK',
        mode: 'quick',
        trend: 'Neutral',
        velocity: 'LIVE',
        plainLanguageReason: disagree.whyNotTrade || '',
        riskNote: SIGNAL_INFO_DISCLAIMER,
        gatePassed: false,
        status: 'READY',
      } as any,
    });
    assert.equal(checklistWait.items.length, 6);
    assert.equal(checklistWait.whyWaitText, 'Higher timeframes disagree');
    assert.equal(checklistWait.historicalContextText, 'Not yet tested — treat as information only');

    // Agreement: H1 BULLISH & M15 BULLISH -> actionable CALL, never 'High' strength when untested
    const agree = analyzeBinarySignal({
      asset: EURUSD,
      platform: 'deriv',
      m1Candles: m1Bull,
      m5Candles: m5Bull,
      m15Candles: m15Bull,
      h1Candles: h1Bull,
      ticks: ticksBull,
      feedStatus: 'LIVE',
      preferredExpiry: exp,
      horizonVerified: false,
      nowMs: NOW_MS,
    });
    assert.equal(agree.direction, 'CALL', `${exp} must allow CALL when H1 & M15 agree`);
    assert.notEqual(agree.strength, 'High', `${exp} must never return strength High when untested`);

    const view = buildResultView(agree, 'BINARY_QUICK', { nowMs: NOW_MS, decimals: 5 });
    assert.ok(view && view.kind === 'BINARY');
    if (view.kind === 'BINARY') {
      assert.equal(view.keyFacts.expiryLabel, `${exp.slice(0, -1)} MIN`);
      assert.ok(view.riskLine.includes(SIGNAL_INFO_DISCLAIMER));
    }
  }

  // Current bundled research-results.json is untested (dataset not imported yet) -> returns honest untested message
  assert.equal(isLongerBinaryHorizon('15m'), true);
  assert.equal(isLongerBinaryHorizon('5m'), false);
  assert.equal(isHorizonVerifiedPositive('60m'), false);
  const bundledHist = getHorizonHistoricalContext('60m');
  assert.equal(bundledHist.summaryText, 'Not yet tested — treat as information only');

  const engineSrc = readFileSync(resolve(process.cwd(), 'src/components/SignalEngine.tsx'), 'utf8');
  assert.ok(engineSrc.includes('Longer horizons (more reliable context, fewer signals)'));
  assert.ok(engineSrc.includes('6-Point Condition Checklist'));
  assert.ok(engineSrc.includes('Place your trade now'));

  console.log('PASS [K2]: Longer horizons (5m..60m, max 60m), H1/M15 gate, 6-item checklist, untested High guard');
}

// =========================================================================
// K3 TESTS: Dukascopy CSV importer validation + duka-long research runner
// =========================================================================
{
  // Reject unsorted timestamps (ms UTC)
  assert.throws(() =>
    parseDukascopyCsvText(
      [
        'timestamp,open,high,low,close,volume',
        `${Date.UTC(2020, 0, 1, 0, 5, 0)},1.1000,1.1010,1.0990,1.1005,100`,
        `${Date.UTC(2020, 0, 1, 0, 0, 0)},1.1000,1.1010,1.0990,1.1005,100`,
      ].join('\n'),
      'TEST',
      'M5'
    )
  );
  // Reject duplicate timestamps
  assert.throws(() =>
    parseDukascopyCsvText(
      [
        'timestamp,open,high,low,close,volume',
        `${Date.UTC(2020, 0, 1, 0, 0, 0)},1.1000,1.1010,1.0990,1.1005,100`,
        `${Date.UTC(2020, 0, 1, 0, 0, 0)},1.1000,1.1010,1.0990,1.1005,100`,
      ].join('\n'),
      'TEST',
      'M5'
    )
  );
  // Reject seconds-scale timestamps instead of ms UTC
  assert.throws(() =>
    parseDukascopyCsvText(
      [
        'timestamp,open,high,low,close,volume',
        `${Math.floor(Date.UTC(2020, 0, 1, 0, 0, 0) / 1000)},1.1000,1.1010,1.0990,1.1005,100`,
      ].join('\n'),
      'TEST',
      'M5'
    )
  );
  // Reject missing volume column
  assert.throws(() =>
    parseDukascopyCsvText(
      [
        'timestamp,open,high,low,close',
        `${Date.UTC(2020, 0, 1, 0, 0, 0)},1.1000,1.1010,1.0990,1.1005`,
      ].join('\n'),
      'TEST',
      'M5'
    )
  );
  // Reject non-positive prices & negative volume
  assert.throws(() =>
    parseDukascopyCsvText(
      [
        'timestamp,open,high,low,close,volume',
        `${Date.UTC(2020, 0, 1, 0, 0, 0)},0,1.1010,1.0990,1.1005,100`,
      ].join('\n'),
      'TEST',
      'M5'
    )
  );
  assert.throws(() =>
    parseDukascopyCsvText(
      [
        'timestamp,open,high,low,close,volume',
        `${Date.UTC(2020, 0, 1, 0, 0, 0)},1.1000,1.1010,1.0990,1.1005,-1`,
      ].join('\n'),
      'TEST',
      'M5'
    )
  );
  // Reject M5-spaced bars passed into H1 validation
  assert.throws(() =>
    parseDukascopyCsvText(
      [
        'timestamp,open,high,low,close,volume',
        `${Date.UTC(2020, 0, 1, 0, 0, 0)},1.1000,1.1010,1.0990,1.1005,50`,
        `${Date.UTC(2020, 0, 1, 0, 5, 0)},1.1005,1.1015,1.0995,1.1010,50`,
      ].join('\n'),
      'EURUSD_H1',
      'H1'
    )
  );

  // Import valid M5, M15, H1 CSVs (columns: timestamp,open,high,low,close,volume; timestamps in ms UTC)
  // and verify M5, M15, H1 + aggregated H4 and D1 JSON outputs.
  const tempRoot = mkdtempSync(resolve(tmpdir(), 'tickvere-k3-test-'));
  try {
    const csvDir = resolve(tempRoot, 'csv');
    const cacheDir = resolve(tempRoot, 'cache-duka-long');
    const reportsDir = resolve(tempRoot, 'reports');
    mkdirSync(csvDir, { recursive: true });

    const startMs = Date.UTC(2020, 0, 2, 0, 0, 0);
    const buildCsvRows = (count: number, stepMs: number): string => {
      const rows = ['timestamp,open,high,low,close,volume'];
      let px = 1.1100;
      for (let i = 0; i < count; i++) {
        const tsMs = startMs + i * stepMs;
        const open = px;
        const close = +(open + ((i % 5) - 1) * 0.00004).toFixed(5);
        const high = +(Math.max(open, close) + 0.00006).toFixed(5);
        const low = +(Math.min(open, close) - 0.00006).toFixed(5);
        rows.push(`${tsMs},${open},${high},${low},${close},${100 + (i % 25)}`);
        px = close;
      }
      return rows.join('\n');
    };

    // 48h of data: 576 M5 bars, 192 M15 bars, 48 H1 bars -> aggregates to 12 H4 and 2 D1 bars
    writeFileSync(resolve(csvDir, 'EURUSD_M5.csv'), buildCsvRows(576, 300_000), 'utf8');
    writeFileSync(resolve(csvDir, 'EURUSD_M15.csv'), buildCsvRows(192, 900_000), 'utf8');
    writeFileSync(resolve(csvDir, 'EURUSD_H1.csv'), buildCsvRows(48, 3_600_000), 'utf8');

    const impRes = await importDukascopyCsvFolder({
      csvDir,
      outDir: cacheDir,
      reportsDir,
    });
    assert.equal(impRes.symbols.length, 1);
    assert.equal(impRes.symbols[0].m5Count, 576);
    assert.equal(impRes.symbols[0].m15Count, 192);
    assert.equal(impRes.symbols[0].h1Count, 48);
    assert.equal(impRes.symbols[0].h4Count, 12);
    assert.equal(impRes.symbols[0].d1Count, 2);
    assert.ok(existsSync(resolve(cacheDir, 'spreads.json')));
    assert.ok(existsSync(resolve(cacheDir, 'frxEURUSD_M5.json')));
    assert.ok(existsSync(resolve(cacheDir, 'frxEURUSD_M15.json')));
    assert.ok(existsSync(resolve(cacheDir, 'frxEURUSD_H1.json')));
    assert.ok(existsSync(resolve(cacheDir, 'frxEURUSD_H4.json')));
    assert.ok(existsSync(resolve(cacheDir, 'frxEURUSD_D1.json')));
    assert.ok(existsSync(impRes.reportPath));

    // Frozen hypothesis guard + matched timeframe invariant (5-10m -> M5, 15-30m -> M15, 60m -> H1)
    assert.ok(DUKA_LONG_HYPOTHESES.length <= 6);
    assert.equal(assertDukaLongParameterIntegrity(), DUKA_LONG_PARAM_HASH);
    assert.equal(resolveRequiredBarTimeframeForHorizon('5m'), 'M5');
    assert.equal(resolveRequiredBarTimeframeForHorizon('10m'), 'M5');
    assert.equal(resolveRequiredBarTimeframeForHorizon('15m'), 'M15');
    assert.equal(resolveRequiredBarTimeframeForHorizon('30m'), 'M15');
    assert.equal(resolveRequiredBarTimeframeForHorizon('60m'), 'H1');
    for (const h of DUKA_LONG_HYPOTHESES) {
      assert.equal(h.barTimeframe, resolveRequiredBarTimeframeForHorizon(h.horizon));
    }

    // Check chronological block bounds 2005-2018 / 2019-2022 / 2023-2025
    assert.equal(new Date(DUKA_LONG_LEARNING_START_SEC * 1000).getUTCFullYear(), 2005);
    assert.equal(new Date(DUKA_LONG_LEARNING_END_SEC * 1000).getUTCFullYear(), 2019);
    assert.equal(new Date(DUKA_LONG_VALIDATION_START_SEC * 1000).getUTCFullYear(), 2019);
    assert.equal(new Date(DUKA_LONG_VALIDATION_END_SEC * 1000).getUTCFullYear(), 2023);
    assert.equal(new Date(DUKA_LONG_LOCKED_START_SEC * 1000).getUTCFullYear(), 2023);

    // Wilson CI & Bonferroni survival rule check
    const ciPass = computeWilson95CiPct(640, 1000);
    assert.ok(ciPass.lowPct > BREAK_EVEN_PCT);
    const makeOutcomes = (wins: number, total: number): Array<'WIN' | 'LOSS'> =>
      Array.from({ length: total }, (_, idx) => (idx < wins ? 'WIN' : 'LOSS'));

    const survivalFail = evaluateDukaLongSurvival({
      tested: true,
      learning: computeBinaryBlockStats(makeOutcomes(82, 150)),
      validation: computeBinaryBlockStats(makeOutcomes(78, 150)),
      locked: computeBinaryBlockStats(makeOutcomes(79, 150)),
    });
    assert.equal(survivalFail.verdict, 'DOES NOT SURVIVE');

    const survivalPass = evaluateDukaLongSurvival({
      tested: true,
      learning: computeBinaryBlockStats(makeOutcomes(250, 400)),
      validation: computeBinaryBlockStats(makeOutcomes(252, 400)),
      locked: computeBinaryBlockStats(makeOutcomes(254, 400)),
    });
    assert.equal(survivalPass.verdict, 'SURVIVES');

    // Run duka-long research runner in isolated temp dir with M5, M15, H1, H4, D1 caches
    const resDir = resolve(tempRoot, 'research-cache');
    mkdirSync(resDir, { recursive: true });
    // Populate lightweight M5 (and aggregate M15/H1/H4/D1) bars spanning 2021-07..2023-06
    const synthStart = Math.floor(Date.UTC(2021, 6, 1, 0, 0, 0) / 1000);
    const synthEnd = Math.floor(Date.UTC(2023, 6, 1, 0, 0, 0) / 1000);
    const m5Bars: Candle[] = [];
    let p = 1.05;
    for (let t = synthStart; t <= synthEnd; t += 300) {
      const wd = new Date(t * 1000).getUTCDay();
      if (wd === 6 || (wd === 0 && new Date(t * 1000).getUTCHours() < 21)) continue;
      const idx = m5Bars.length;
      const step = Math.sin(idx / 12) * 0.00025 + Math.cos(idx / 5) * 0.00012 + 0.000004;
      const o = p;
      const c = +(o + step).toFixed(5);
      const wick = idx % 8 === 0 ? 0.0012 : 0.00035;
      m5Bars.push({
        time: t,
        open: o,
        high: +(Math.max(o, c) + wick).toFixed(5),
        low: +(Math.min(o, c) - wick).toFixed(5),
        close: c,
      });
      p = c;
    }
    const aggregateFromM5 = (step: number) => {
      const map = new Map<number, Candle>();
      for (const b of m5Bars) {
        const k = Math.floor(b.time / step) * step;
        const ex = map.get(k);
        if (!ex) map.set(k, { ...b, time: k });
        else { ex.high = Math.max(ex.high, b.high); ex.low = Math.min(ex.low, b.low); ex.close = b.close; }
      }
      return Array.from(map.values());
    };
    writeFileSync(resolve(resDir, 'frxEURUSD_M5.json'), JSON.stringify({ symbol: 'frxEURUSD', timeframe: 'M5', candles: m5Bars }), 'utf8');
    writeFileSync(resolve(resDir, 'frxEURUSD_M15.json'), JSON.stringify({ symbol: 'frxEURUSD', timeframe: 'M15', candles: aggregateFromM5(900) }), 'utf8');
    writeFileSync(resolve(resDir, 'frxEURUSD_H1.json'), JSON.stringify({ symbol: 'frxEURUSD', timeframe: 'H1', candles: aggregateFromM5(3600) }), 'utf8');
    writeFileSync(resolve(resDir, 'frxEURUSD_H4.json'), JSON.stringify({ symbol: 'frxEURUSD', timeframe: 'H4', candles: aggregateFromM5(14400) }), 'utf8');
    writeFileSync(resolve(resDir, 'frxEURUSD_D1.json'), JSON.stringify({ symbol: 'frxEURUSD', timeframe: 'D1', candles: aggregateFromM5(86400) }), 'utf8');

    const runReportsDir = resolve(tempRoot, 'research-reports');
    const researchOut = await runDukaLongResearch({
      dukaLongDir: resDir,
      reportsDir: runReportsDir,
      publicJsonPath: resolve(tempRoot, 'public-research-results.json'),
      webJsonPath: resolve(tempRoot, 'src-research-results.json'),
    });
    assert.equal(researchOut.result.datasetAvailable, true);
    assert.equal(researchOut.result.paramHash, DUKA_LONG_PARAM_HASH);
    assert.equal(researchOut.result.horizons['5m'].barTimeframe, 'M5');
    assert.equal(researchOut.result.horizons['10m'].barTimeframe, 'M5');
    assert.equal(researchOut.result.horizons['15m'].barTimeframe, 'M15');
    assert.equal(researchOut.result.horizons['30m'].barTimeframe, 'M15');
    assert.equal(researchOut.result.horizons['60m'].barTimeframe, 'H1');
    // Verify M5 (L5/L6), M15 (L3/L4), and H1 (L1/L2) all executed on their respective datasets
    for (const h of researchOut.result.hypotheses) {
      assert.equal(h.barTimeframe, resolveRequiredBarTimeframeForHorizon(h.horizon));
      assert.equal(h.tested, true, `Hypothesis ${h.id} (${h.horizon} on ${h.barTimeframe}) must be tested`);
    }
    assert.ok(existsSync(researchOut.jsonPath));
    assert.ok(existsSync(researchOut.mdPath));
    const mdContent = readFileSync(researchOut.mdPath, 'utf8');
    assert.ok(mdContent.includes('2005–2018'));
    assert.ok(mdContent.includes('2019–2022'));
    assert.ok(mdContent.includes('2023–2025'));
    assert.ok(mdContent.includes('M5'));
    assert.ok(mdContent.includes('M15'));
    assert.ok(mdContent.includes('H1'));
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  console.log('PASS [K3]: M5/M15/H1 CSV validation (ms UTC + volume), H4/D1 aggregation, matched-TF hypotheses, chronological blocks & Wilson/Bonferroni survival');
}

// =========================================================================
// K4 TESTS: Wording & disclaimer audit
// =========================================================================
{
  const requiredFiles = [
    'src/components/SignalEngine.tsx',
    'src/components/SignalHistory.tsx',
    'src/components/MyHistoryPage.tsx',
    'src/components/PerformancePage.tsx',
    'src/components/ResultsPage.tsx',
    'src/components/LandingPage.tsx',
    'src/components/LegalPages.tsx',
  ];
  for (const rel of requiredFiles) {
    const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
    assert.ok(
      content.includes('SIGNAL_INFO_DISCLAIMER') || content.includes(SIGNAL_INFO_DISCLAIMER),
      `${rel} must include the standard K4 informational disclaimer`
    );
  }

  // Ensure no UI file claims a signal "will win" or promises win rates
  const uiFilesToScan = [
    'src/components/SignalEngine.tsx',
    'src/components/SignalHistory.tsx',
    'src/components/MyHistoryPage.tsx',
    'src/components/PerformancePage.tsx',
    'src/components/ResultsPage.tsx',
    'src/components/LandingPage.tsx',
    'src/utils/resultView.ts',
    'src/utils/checklist.ts',
  ];
  for (const rel of uiFilesToScan) {
    const text = readFileSync(resolve(process.cwd(), rel), 'utf8');
    assert.equal(/\bsignal will win\b/i.test(text), false, `${rel} must never claim a signal will win`);
    assert.equal(/\bprice will (rise|fall|go up|go down)\b/i.test(text), false, `${rel} must never claim price will rise/fall`);
  }

  console.log('PASS [K4]: Wording audit and required informational disclaimer present across all signal views');
}
