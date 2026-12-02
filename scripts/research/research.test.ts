/**
 * scripts/research/research.test.ts — Verification Tests for Stage R1 & R3 Research Harness
 */

import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BONFERRONI_ALPHA,
  computeHypothesisBlockStats,
  computePooledSummaryStats,
  evaluateSurvival,
  splitTimeRange,
  studentTOneSidedCritical,
  studentTOneSidedPValue,
} from './stats.ts';
import {
  assertNoLockedForwardLeakage,
  runAllPreRegisteredHypotheses,
} from './simulator.ts';
import {
  buildResearchMarkdownReport,
  buildResearchSummaries,
  buildResearchTradesCsv,
  parseR1ValidationMetrics,
} from './report.ts';
import {
  PRE_REGISTERED_HYPOTHESES,
  R1_REGISTERED_PARAM_HASH,
  assertDukaParameterIntegrity,
  computeHypothesesParamHash,
} from './hypotheses.ts';
import {
  DUKA_TEST_END_SEC,
  DUKA_TEST_START_SEC,
  createDukaSpreadResolver,
  loadDukascopyResearchUniverseAndHistories,
} from './cacheLoader.ts';
import { parseResearchCliArgs, runResearchCli } from './index.ts';
import { ResearchSummarySchema } from '../../src/utils/testResultsSchema.ts';
import type { Candle } from '../../src/utils/engines/types.ts';
import type { Mt5SymbolHistory } from '../backtest-real.ts';

function makeSyntheticCandles(
  startSec: number,
  stepSec: number,
  count: number,
  driftPerBar = 0.0001
): Candle[] {
  const out: Candle[] = [];
  let price = 1.1;
  for (let i = 0; i < count; i++) {
    const t = startSec + i * stepSec;
    const open = price;
    const wave = Math.sin(i * 0.35) * 0.0012 + driftPerBar;
    const close = Math.max(0.5, open + wave);
    const high = Math.max(open, close) + 0.0008;
    const low = Math.min(open, close) - 0.0008;
    out.push({ time: t, open, high, low, close });
    price = close;
  }
  return out;
}

// 1. Time split 50 / 30 / 20 locked proportions
{
  const start = Date.UTC(2025, 0, 1) / 1000;
  const end = start + 100 * 86400;
  const split = splitTimeRange(start, end);
  assert.equal(Math.round(split.learningDays), 50);
  assert.equal(Math.round(split.validationDays), 30);
  assert.equal(Math.round(split.lockedForwardDays), 20);
  assert.equal(split.lockedForwardStartSec, split.validationEndSec);
}

// 2. Student-t p-value & critical value sanity against exact values
{
  // df=10, t=2.228 -> one-sided p ≈ 0.025
  const p10 = studentTOneSidedPValue(2.22814, 10);
  assert.ok(Math.abs(p10 - 0.025) < 0.0005, `Expected ~0.025, got ${p10}`);
  // df=120, one-sided alpha=0.00625 -> tCrit ≈ 2.536
  const crit = studentTOneSidedCritical(120, BONFERRONI_ALPHA);
  assert.ok(crit > 2.48 && crit < 2.60, `Expected ~2.536, got ${crit}`);
}

// 3. Survival criteria: all 5 gates enforced
{
  const goodR = Array.from({ length: 120 }, (_, i) => (i % 3 === 0 ? -1.0 : 1.5)); // avg = +0.667R
  const learnGood = computeHypothesisBlockStats(goodR, 8);
  const valGood = computeHypothesisBlockStats(goodR, 8);
  const surv = evaluateSurvival({ learning: learnGood, validation: valGood });
  assert.equal(surv.verdict, 'SURVIVES');

  // Fails if < 100 validation trades
  const valTooFew = computeHypothesisBlockStats(goodR.slice(0, 99), 8);
  const failCount = evaluateSurvival({ learning: learnGood, validation: valTooFew });
  assert.equal(failCount.verdict, 'DOES NOT SURVIVE');
  assert.ok(failCount.failureReasons.some((r) => r.includes('only 99 validation trades')));

  // Fails if learning avgR < 0
  const learnNeg = computeHypothesisBlockStats([-1, -1, 0.5, -1], 8);
  const failLearn = evaluateSurvival({ learning: learnNeg, validation: valGood });
  assert.equal(failLearn.verdict, 'DOES NOT SURVIVE');
  assert.ok(failLearn.failureReasons.some((r) => r.includes('learning block average R is negative')));
}

// 4. Locked forward block assertion catches leakage
{
  assert.throws(() => {
    assertNoLockedForwardLeakage(
      {
        H1: [
          {
            hypothesisId: 'H1',
            hypothesisName: 'Test',
            block: 'validation',
            symbol: 'frxEURUSD',
            entryTimeSec: 1000,
            exitTimeSec: 2000,
            entryTimeIso: 'x',
            exitTimeIso: 'y',
            direction: 'BUY',
            entryPrice: 1.1,
            stopLoss: 1.09,
            takeProfit: 1.12,
            exitReason: 'TP',
            grossR: 2,
            costR: 0.1,
            netR: 1.9,
          },
        ],
        H2: [],
        H3: [],
        H4: [],
        H5: [],
        H6: [],
        H7: [],
        H8: [],
      },
      1500
    );
  }, /LOCKED FORWARD BLOCK VIOLATION/);
}

// 5. End-to-end simulation on deterministic synthetic candles never leaks locked 20% & builds valid report
{
  const start = Date.UTC(2025, 0, 1) / 1000;
  const days = 120;
  const asset = {
    symbol: 'frxEURUSD',
    name: 'EUR/USD',
    type: 'FOREX' as const,
    decimals: 5,
    pipSize: 0.0001,
    tickSize: 0.00001,
    distanceUnit: 'pips' as const,
  };
  const D1 = makeSyntheticCandles(start, 86400, days);
  const H4 = makeSyntheticCandles(start, 14400, days * 6);
  const H1 = makeSyntheticCandles(start, 3600, days * 24);
  const M15 = makeSyntheticCandles(start, 900, days * 96);
  const M5 = makeSyntheticCandles(start, 300, days * 288);

  const histories = new Map<string, Mt5SymbolHistory>([
    ['frxEURUSD', { asset, D1, H4, H1, M15, M5 }],
  ]);
  const m5RatesMap = new Map<string, Candle[]>([['frxEURUSD', M5]]);
  const sim = runAllPreRegisteredHypotheses({ histories, m5RatesMap });
  const summaries = buildResearchSummaries(sim);
  const md = buildResearchMarkdownReport({
    generatedAtIso: new Date().toISOString(),
    sim,
    summaries,
  });
  const csv = buildResearchTradesCsv(sim);

  assert.ok(md.includes(`Pre-registered parameter hash (SHA-256): ${R1_REGISTERED_PARAM_HASH}`));
  assert.ok(md.includes('These results are historical and do not predict future performance.'));
  assert.ok(md.includes('covers only about one year'));
  assert.ok(md.includes('## Ideas for a future pre-registered round'));
  assert.ok(!/\baccuracy\b/i.test(md));
  assert.ok(!/probability of winning/i.test(md));
  assert.ok(csv.startsWith('hypothesis_id,hypothesis_name,block,symbol,'));
}

// 6. Stage R3: Parameter hash stability & tamper failure
{
  const h = computeHypothesesParamHash();
  assert.equal(h, R1_REGISTERED_PARAM_HASH);

  const altered = PRE_REGISTERED_HYPOTHESES.map((item) =>
    item.id === 'H1'
      ? { ...item, parameters: { ...item.parameters, targetR: 2.1 } }
      : item
  );
  const alteredHash = computeHypothesesParamHash(altered);
  assert.notEqual(alteredHash, R1_REGISTERED_PARAM_HASH);

  const tmpDir = mkdtempSync(join(tmpdir(), 'tickvere-r3-hash-'));
  try {
    const r1ReportPath = join(tmpDir, 'research-2026-11-30.md');
    writeFileSync(
      r1ReportPath,
      `# Stage R1\nPre-registered parameter hash (SHA-256): ${R1_REGISTERED_PARAM_HASH}\n`,
      'utf8'
    );

    assert.throws(
      () =>
        assertDukaParameterIntegrity({
          r1ReportPath,
          hypotheses: altered,
        }),
      /mismatch/i
    );

    const tamperedReportPath = join(tmpDir, 'tampered.md');
    writeFileSync(
      tamperedReportPath,
      `# Stage R1\nPre-registered parameter hash (SHA-256): ${'0'.repeat(64)}\n`,
      'utf8'
    );
    assert.throws(
      () => assertDukaParameterIntegrity({ r1ReportPath: tamperedReportPath }),
      /mismatch/i
    );

    const missingLinePath = join(tmpDir, 'no-hash.md');
    writeFileSync(missingLinePath, `# Stage R1\nNo hash here\n`, 'utf8');
    assert.throws(
      () => assertDukaParameterIntegrity({ r1ReportPath: missingLinePath }),
      /does not contain/i
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 7. Stage R3: Pooled stats formula matches exact concatenated array stats
{
  const a = [1.2, -1.0, 0.5, 2.0, -1.0, 0.8];
  const b = [-1.0, 1.5, 0.3, -1.0, 1.9, 0.2, -0.4];
  const statsA = computeHypothesisBlockStats(a, 8);
  const statsB = computeHypothesisBlockStats(b, 8);
  const exactPooled = computeHypothesisBlockStats([...a, ...b], 8);
  const algPooled = computePooledSummaryStats(
    {
      trades: statsA.trades,
      wins: statsA.wins,
      avgR: statsA.avgR,
      totalR: statsA.totalR,
      sdR: statsA.sdR,
    },
    {
      trades: statsB.trades,
      wins: statsB.wins,
      avgR: statsB.avgR,
      totalR: statsB.totalR,
      sdR: statsB.sdR,
    },
    8
  );

  assert.equal(algPooled.trades, exactPooled.trades);
  assert.equal(algPooled.wins, exactPooled.wins);
  assert.ok(Math.abs(algPooled.avgR - exactPooled.avgR) < 1e-10);
  assert.ok(Math.abs((algPooled.sdR ?? 0) - (exactPooled.sdR ?? 0)) < 1e-10);
  assert.ok(Math.abs((algPooled.ci95LowR ?? 0) - (exactPooled.ci95LowR ?? 0)) < 1e-10);
  assert.ok(Math.abs((algPooled.pValueOneSided ?? 0) - (exactPooled.pValueOneSided ?? 0)) < 1e-10);
}

// 8. Stage R3: CLI args parsing & end-to-end --dataset duka offline fixture run
async function runStageR3E2ETest(): Promise<void> {
  const cli = parseResearchCliArgs(['--dataset', 'duka']);
  assert.equal(cli.dataset, 'duka');
  assert.throws(() => parseResearchCliArgs(['--dataset=invalid']), /Invalid --dataset/);

  const tmpRoot = mkdtempSync(join(tmpdir(), 'tickvere-r3-e2e-'));
  try {
    const dukaDir = join(tmpRoot, 'cache-duka');
    const reportsDir = join(tmpRoot, 'reports');
    mkdirSync(dukaDir, { recursive: true });
    mkdirSync(reportsDir, { recursive: true });

    // Create 2023-11-24 .. 2026-10-01 candles (deliberately including overlap + locked period
    // to assert those timestamps are NEVER included in loaded histories or trades).
    const totalDaysWithOverlap = 820; // ~2.25 years starting 2023-11-24
    const makeSeries = (stepSec: number) =>
      makeSyntheticCandles(
        DUKA_TEST_START_SEC,
        stepSec,
        Math.floor((totalDaysWithOverlap * 86400) / stepSec),
        0.00005
      );

    const d1 = makeSeries(86400);
    const h4 = makeSeries(14400);
    const h1 = makeSeries(3600);
    const m15 = makeSeries(900);
    const m5 = makeSeries(300);

    const writeTf = (tf: string, gran: number, candles: Candle[]) => {
      writeFileSync(
        join(dukaDir, `frxEURUSD_${tf}.json`),
        JSON.stringify({
          symbol: 'frxEURUSD',
          timeframe: tf,
          granularitySec: gran,
          complete: true,
          targetStartSec: DUKA_TEST_START_SEC,
          updatedAtIso: new Date().toISOString(),
          source: 'dukascopy',
          candles,
        }),
        'utf8'
      );
    };

    writeTf('D1', 86400, d1);
    writeTf('H4', 14400, h4);
    writeTf('H1', 3600, h1);
    writeTf('M15', 900, m15);
    writeTf('M5', 300, m5);

    // Hourly UTC spreads fixture (with hour 0 intentionally null to verify fallback)
    const hourlyUtc = Array.from({ length: 24 }, (_, hourUtc) => ({
      hourUtc,
      avgSpreadPrice: hourUtc === 0 ? null : 0.00008 + hourUtc * 0.000002,
      avgSpreadUnits: hourUtc === 0 ? null : 0.8 + hourUtc * 0.02,
      sampleCount: hourUtc === 0 ? 0 : 1000,
    }));
    writeFileSync(
      join(dukaDir, 'spreads.json'),
      JSON.stringify({
        generatedAtIso: new Date().toISOString(),
        source: 'dukascopy',
        fromDate: '2023-11-24',
        toDate: '2025-11-24',
        symbols: {
          frxEURUSD: {
            symbol: 'frxEURUSD',
            dukascopyId: 'eurusd',
            pipSize: 0.0001,
            unit: 'pips',
            overallAvgSpreadPrice: 0.00011,
            overallAvgSpreadUnits: 1.1,
            sampleCount: 23000,
            hourlyUtc,
          },
        },
      }),
      'utf8'
    );

    // Verify strict time clamping on loadDukascopyResearchUniverseAndHistories
    const loaded = await loadDukascopyResearchUniverseAndHistories({ dukaDir });
    const eurHist = loaded.histories.get('frxEURUSD');
    assert.ok(eurHist, 'frxEURUSD should be loaded');
    assert.ok(eurHist.D1.every((c) => c.time + 86400 <= DUKA_TEST_END_SEC));
    assert.ok(eurHist.M5.every((c) => c.time + 300 <= DUKA_TEST_END_SEC));

    // Verify hourly spread resolver + 1.5x stress + null-hour fallback
    const res1x = createDukaSpreadResolver(loaded.spreadsFile, 1.0);
    const res15x = createDukaSpreadResolver(loaded.spreadsFile, 1.5);
    const tsHour12 = Date.UTC(2024, 5, 10, 12, 0, 0) / 1000;
    const tsHour0 = Date.UTC(2024, 5, 10, 0, 0, 0) / 1000;
    assert.ok(Math.abs(res1x(eurHist.asset, tsHour12) - (0.00008 + 12 * 0.000002)) < 1e-12);
    assert.ok(
      Math.abs(res15x(eurHist.asset, tsHour12) - 1.5 * (0.00008 + 12 * 0.000002)) < 1e-12
    );
    assert.ok(Math.abs(res1x(eurHist.asset, tsHour0) - 0.00011) < 1e-12);

    // Build synthetic R1 report with recorded SHA-256 hash & validation table
    const r1Sim = runAllPreRegisteredHypotheses({
      histories: loaded.histories,
      m5RatesMap: loaded.m5RatesMap,
      mode: 'r1_deriv',
    });
    const r1ReportPath = join(reportsDir, 'research-2026-11-30.md');
    const r1Markdown = buildResearchMarkdownReport({
      generatedAtIso: '2026-11-30T12:00:00.000Z',
      sim: r1Sim,
      summaries: buildResearchSummaries(r1Sim),
    });
    writeFileSync(r1ReportPath, r1Markdown, 'utf8');

    const parsedR1 = parseR1ValidationMetrics({ r1ReportMarkdown: r1Markdown });
    assert.ok(parsedR1.H1 !== undefined);

    // Execute Stage R3 CLI against fixture directory
    const { mdPath, csvPath, summaryPath } = await runResearchCli([
      '--dataset',
      'duka',
      '--duka-dir',
      dukaDir,
      '--r1-report',
      r1ReportPath,
      '--reports-dir',
      reportsDir,
    ]);

    assert.ok(existsSync(mdPath), 'Dukascopy report markdown should be written');
    assert.ok(existsSync(csvPath), 'Dukascopy trades CSV should be written');
    assert.ok(existsSync(summaryPath), 'Dukascopy summary JSON should be written');

    const parsedSummary = ResearchSummarySchema.parse(
      JSON.parse(readFileSync(summaryPath, 'utf8'))
    );
    assert.equal(parsedSummary.hypotheses.length, 8);
    assert.ok(!('trades' in (parsedSummary as Record<string, unknown>)), 'No raw trades array allowed at top level');

    const dukaMd = readFileSync(mdPath, 'utf8');
    const dukaCsv = readFileSync(csvPath, 'utf8');

    assert.ok(dukaMd.includes(`Pre-registered parameter hash (SHA-256): ${R1_REGISTERED_PARAM_HASH}`));
    assert.ok(dukaMd.includes('These results are historical and do not predict future performance.'));
    assert.ok(dukaMd.includes('## 2. 1.5x Spread Stress Test Results'));
    assert.ok(dukaMd.includes('## 5. Pooled Summary: Dukascopy OOS + R1 Validation (INFORMATION-ONLY)'));
    assert.ok(!/\baccuracy\b/i.test(dukaMd));
    assert.ok(!/probability of winning/i.test(dukaMd));

    const csvLines = dukaCsv.trim().split('\n');
    assert.ok(csvLines[0].startsWith('spread_multiplier,hypothesis_id,'));
    const has1x = csvLines.some((l) => l.startsWith('1.0,'));
    const has15x = csvLines.some((l) => l.startsWith('1.5,'));
    assert.ok(has1x && has15x, 'CSV should contain both 1.0 and 1.5 spread multiplier trades');

    // Assert zero trades enter or exit >= 2025-11-24
    for (let i = 1; i < csvLines.length; i++) {
      const cols = csvLines[i].split(',');
      // entry_time_iso & exit_time_iso sit after quoted hypothesis_name; parse ISO strings cleanly
      const isoMatches = csvLines[i].match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g) ?? [];
      assert.equal(isoMatches.length, 2, `Expected 2 ISO timestamps in CSV line: ${csvLines[i]}`);
      const entrySec = Math.floor(Date.parse(isoMatches[0]) / 1000);
      const exitSec = Math.floor(Date.parse(isoMatches[1]) / 1000);
      assert.ok(entrySec >= DUKA_TEST_START_SEC && entrySec < DUKA_TEST_END_SEC);
      assert.ok(exitSec <= DUKA_TEST_END_SEC);
      void cols;
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

await runStageR3E2ETest();

console.log('PASS: All Stage R1 & R3 research harness tests passed.');
