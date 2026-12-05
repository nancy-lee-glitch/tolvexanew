/**
 * src/utils/testResults.test.ts — Stage P2 verification tests:
 *  - Zod schema validation (validates summaries, rejects malformed data & raw trades)
 *  - buildBacktestSummaryJson output validation
 *  - publishResults CLI logic (selects newest summary files, fails loudly on bad inputs)
 *  - public/test-results.json committed on disk conforms to schema
 *  - ResultsView renders ONLY published fixture numbers, 5 methodology bullets, standing notice,
 *    What this means for you, Live verified results placeholder, empty state, and error state.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BacktestSummarySchema,
  PublishedTestResultsSchema,
  ResearchSummarySchema,
  type BacktestSummary,
  type PublishedTestResults,
  type ResearchSummary,
} from './testResultsSchema.ts';
import { publishResults } from '../../scripts/publish-results.ts';
import { buildBacktestSummaryJson } from '../../scripts/backtest-real.ts';
import { ResultsView } from '../components/ResultsPage.tsx';

function makeBacktestFixture(generatedAt = '2026-12-01T10:00:00.000Z'): BacktestSummary {
  return {
    kind: 'backtest',
    generatedAt,
    dateRange: { start: '2025-11-01', end: '2026-11-20' },
    dataSource: 'Deriv WebSocket historical candles and ticks',
    mt5: {
      trades: 142,
      avgR: 0.084,
      winRatePct: 41.55,
      ci95LowR: -0.052,
      ci95HighR: 0.22,
      groups: [
        { name: 'MT5 H1 structure', trades: 80 },
        { name: 'MT5 M15 structure', trades: 62 },
      ],
    },
    binary: {
      trades: 95,
      winRatePct: 52.63,
      ci95LowPct: 42.67,
      ci95HighPct: 62.39,
      payoutPct: 85,
      breakEvenWinRatePct: 54.05,
      groups: [
        { name: 'Binary 1m', trades: 20 },
        { name: 'Binary 2m', trades: 25 },
        { name: 'Binary 3m', trades: 30 },
        { name: 'Binary 5m', trades: 20 },
      ],
    },
  };
}

function makeResearchFixture(generatedAt = '2026-12-01T12:00:00.000Z'): ResearchSummary {
  return {
    kind: 'research',
    generatedAt,
    dateRange: { start: '2023-11-24', end: '2025-11-24' },
    dataSource: 'Dukascopy historical M1 bid/ask candles',
    groups: [
      { name: 'EURUSD', trades: 64 },
      { name: 'GBPUSD', trades: 51 },
    ],
    pooled: {
      trades: 115,
      avgR: -0.041,
      winRatePct: 39.13,
      ci95LowR: -0.175,
      ci95HighR: 0.093,
    },
    hypotheses: [
      {
        id: 'H1',
        name: 'Multi-timeframe trend pullback',
        trades: 64,
        avgR: 0.145,
        ci95LowR: 0.018,
        ci95HighR: 0.272,
        survived: true,
      },
      {
        id: 'H2',
        name: 'London/NY overlap session filter',
        trades: 51,
        avgR: -0.22,
        ci95LowR: -0.41,
        ci95HighR: -0.03,
        survived: false,
      },
    ],
  };
}

// 1. Schema validation & strictness against raw trade arrays or invalid numbers
{
  const bt = makeBacktestFixture();
  const rs = makeResearchFixture();
  const pub: PublishedTestResults = {
    schemaVersion: 1,
    publishedAt: '2026-12-02T00:00:00.000Z',
    backtest: bt,
    research: rs,
  };

  assert.equal(BacktestSummarySchema.safeParse(bt).success, true);
  assert.equal(ResearchSummarySchema.safeParse(rs).success, true);
  assert.equal(PublishedTestResultsSchema.safeParse(pub).success, true);

  // Reject raw trade arrays attached to summaries
  assert.equal(
    BacktestSummarySchema.safeParse({ ...bt, rawTrades: [{ netR: 1 }] }).success,
    false,
    'Strict BacktestSummarySchema must reject extra rawTrades field'
  );
  assert.equal(
    ResearchSummarySchema.safeParse({ ...rs, trades: [{ netR: -1 }] }).success,
    false,
    'Strict ResearchSummarySchema must reject raw trades array'
  );
  // Reject invalid timestamp or out-of-range win rate
  assert.equal(
    BacktestSummarySchema.safeParse({ ...bt, generatedAt: 'not-a-date' }).success,
    false
  );
  assert.equal(
    BacktestSummarySchema.safeParse({
      ...bt,
      binary: { ...bt.binary, winRatePct: 120 },
    }).success,
    false
  );
}

// 2. buildBacktestSummaryJson produces schema-valid summary without raw trades
{
  const asset = {
    symbol: 'frxEURUSD',
    name: 'EUR/USD',
    type: 'FOREX' as const,
    decimals: 5,
    pipSize: 0.0001,
  };
  const summary = buildBacktestSummaryJson({
    generatedAtIso: '2026-12-01T15:00:00.000Z',
    mt5PerSymbolResults: [
      {
        asset,
        h1: {
          trades: [
            {
              entryTimeSec: Date.UTC(2026, 0, 10) / 1000,
              exitTimeSec: Date.UTC(2026, 0, 10, 14) / 1000,
              timeIso: '2026-01-10T10:00:00.000Z',
              symbol: 'frxEURUSD',
              structureTimeframe: 'H1',
              direction: 'BUY',
              orderKind: 'MARKET',
              strength: 'Medium',
              entryPrice: 1.1,
              stopLoss: 1.098,
              takeProfit1: 1.104,
              rewardRiskTp1: 2,
              outcome: 'WIN',
              exitReason: 'TP1',
              grossR: 2,
              costR: 0.05,
              netR: 1.95,
            },
          ],
          unfilledLimitCount: 0,
          skippedSmallLotCount: 0,
          otcBlockedScans: 0,
          startSec: Date.UTC(2025, 10, 1) / 1000,
          endSec: Date.UTC(2026, 9, 1) / 1000,
          splitSec: Date.UTC(2026, 4, 1) / 1000,
        },
        m15: {
          trades: [],
          unfilledLimitCount: 0,
          skippedSmallLotCount: 0,
          otcBlockedScans: 0,
          startSec: Date.UTC(2025, 10, 1) / 1000,
          endSec: Date.UTC(2026, 9, 1) / 1000,
          splitSec: Date.UTC(2026, 4, 1) / 1000,
        },
      },
    ],
    binaryPerSymbolResults: [
      {
        asset,
        startSec: Date.UTC(2026, 8, 15) / 1000,
        endSec: Date.UTC(2026, 9, 1) / 1000,
        signals: [
          {
            entryTimeSec: Date.UTC(2026, 8, 20, 12) / 1000,
            timeIso: '2026-09-20T12:00:00.000Z',
            symbol: 'frxEURUSD',
            mode: '3m',
            chosenExpiry: '3m',
            direction: 'CALL',
            strength: 'High',
            entryPrice: 1.11,
            outcomesByHorizon: { '1m': true, '2m': true, '3m': true, '4m': true, '5m': false },
          },
        ],
      },
    ],
  });

  BacktestSummarySchema.parse(summary);
  assert.equal(summary.mt5.trades, 1);
  assert.equal(summary.binary.trades, 1);
  assert.equal(summary.mt5.avgR, 1.95);
  assert.equal(summary.binary.winRatePct, 100);
}

// 3. publishResults picks newest summaries & fails loudly on malformed or missing inputs
{
  const tmpRoot = mkdtempSync(join(tmpdir(), 'tickvere-publish-test-'));
  try {
    const reportsDir = join(tmpRoot, 'reports');
    const outPath = join(tmpRoot, 'public/test-results.json');
    mkdirSync(reportsDir, { recursive: true });

    // Empty reports dir must fail loudly
    assert.throws(() => publishResults({ reportsDir, outPath }), /No summary-backtest/);

    const oldBt = makeBacktestFixture('2026-11-01T10:00:00.000Z');
    const newBt = makeBacktestFixture('2026-12-01T10:00:00.000Z');
    newBt.mt5.trades = 333;

    const oldRs = makeResearchFixture('2026-11-10T10:00:00.000Z');
    const newRs = makeResearchFixture('2026-12-01T15:00:00.000Z');
    newRs.hypotheses[1].survived = true;

    writeFileSync(join(reportsDir, 'summary-backtest-2026-11-01.json'), JSON.stringify(oldBt));
    writeFileSync(join(reportsDir, 'summary-backtest-2026-12-01.json'), JSON.stringify(newBt));
    writeFileSync(join(reportsDir, 'summary-research-2026-11-10.json'), JSON.stringify(oldRs));
    writeFileSync(join(reportsDir, 'summary-research-duka-2026-12-01.json'), JSON.stringify(newRs));

    const res = publishResults({
      reportsDir,
      outPath,
      nowIso: '2026-12-02T01:00:00.000Z',
    });

    assert.equal(res.backtestSourceFile, 'summary-backtest-2026-12-01.json');
    assert.equal(res.researchSourceFile, 'summary-research-duka-2026-12-01.json');
    assert.equal(res.bundle.backtest?.mt5.trades, 333);
    assert.equal(res.bundle.research?.hypotheses[1].survived, true);

    const written = PublishedTestResultsSchema.parse(JSON.parse(readFileSync(outPath, 'utf8')));
    assert.equal(written.publishedAt, '2026-12-02T01:00:00.000Z');

    // Malformed summary file in reportsDir must cause publishResults to fail loudly
    writeFileSync(join(reportsDir, 'summary-research-bad.json'), '{not valid json');
    assert.throws(() => publishResults({ reportsDir, outPath }), /Malformed JSON/);

    writeFileSync(
      join(reportsDir, 'summary-research-bad.json'),
      JSON.stringify({ ...newRs, rawTrades: [] })
    );
    assert.throws(() => publishResults({ reportsDir, outPath }), /Schema validation failed/);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// 4. Committed public/test-results.json parses cleanly against PublishedTestResultsSchema
{
  const committedPath = resolve(process.cwd(), 'public/test-results.json');
  const raw = JSON.parse(readFileSync(committedPath, 'utf8'));
  const parsed = PublishedTestResultsSchema.parse(raw);
  assert.equal(parsed.schemaVersion, 1);
}

// 5. ResultsView renders exact fixture numbers, methodology bullets, disclosures, empty & error states
{
  const populated: PublishedTestResults = {
    schemaVersion: 1,
    publishedAt: '2026-12-02T02:00:00.000Z',
    backtest: makeBacktestFixture(),
    research: makeResearchFixture(),
  };

  const html = renderToStaticMarkup(
    React.createElement(ResultsView, {
      data: populated,
      loading: false,
      error: null,
    })
  );

  // Heading, dates, fixture numbers & exact table items
  assert.ok(html.includes('What our tests found'));
  assert.ok(html.includes('2026-12-02'));
  assert.ok(html.includes('2025-11-01'));
  assert.ok(html.includes('2026-11-20'));
  assert.ok(html.includes('2023-11-24'));
  assert.ok(html.includes('2025-11-24'));
  assert.ok(html.includes('142'));
  assert.ok(html.includes('+0.084R'));
  assert.ok(html.includes('95'));
  assert.ok(html.includes('52.63%'));
  assert.ok(html.includes('54.05%'));
  assert.ok(html.includes('85% payout'));
  assert.ok(html.includes('Multi-timeframe trend pullback'));
  assert.ok(html.includes('London/NY overlap session filter'));
  assert.ok(html.includes('Survived'));
  assert.ok(html.includes('Did not survive'));

  // Required explanatory blocks & standing sentence
  assert.ok(html.includes('How we test'));
  assert.ok(html.includes('Real market data'));
  assert.ok(html.includes('Only information available at the time'));
  assert.ok(html.includes('Trading costs included'));
  assert.ok(html.includes('Results on data the rules had not seen'));
  assert.ok(html.includes('The last 20% of the data locked for live testing'));
  assert.ok(html.includes('What this means for you'));
  assert.ok(html.includes('experimental tool, not a way to make money'));
  assert.ok(html.includes('These results are historical and do not predict future performance.'));
  assert.ok(html.includes('Live verified results'));
  assert.ok(html.includes('Collecting live results. Nothing to show yet.'));
  assert.ok(!/\baccuracy\b/i.test(html), 'Rendered /results HTML must not say accuracy');
  assert.ok(!/probability of winning/i.test(html), 'Must not claim probability of winning');

  // Empty published bundle renders honest no-summary messages and NO backtest numbers
  const emptyHtml = renderToStaticMarkup(
    React.createElement(ResultsView, {
      data: {
        schemaVersion: 1,
        publishedAt: '2026-12-02T02:30:00.000Z',
        backtest: null,
        research: null,
      },
      loading: false,
      error: null,
    })
  );
  assert.ok(emptyHtml.includes('No historical backtest summary has been published yet.'));
  assert.ok(emptyHtml.includes('No strategy research summary has been published yet.'));
  assert.ok(!emptyHtml.includes('54.05%'));
  assert.ok(!emptyHtml.includes('52.63%'));

  // Missing/malformed file error renders clear honest error without crashing
  const errorHtml = renderToStaticMarkup(
    React.createElement(ResultsView, {
      data: null,
      loading: false,
      error: '/test-results.json is missing on this server.',
    })
  );
  assert.ok(errorHtml.includes('Published test results could not be loaded'));
  assert.ok(errorHtml.includes('/test-results.json is missing on this server.'));
}

console.log('PASS: All Stage P2 test-results schema, publisher, and ResultsView tests passed.');
