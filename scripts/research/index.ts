/**
 * scripts/research/index.ts — CLI Entry Point for Pre-Registered Strategy Research
 *
 * Usage:
 *   npm run research                     (Stage R1: Deriv cache ~1y)
 *   npm run research -- --dataset duka   (Stage R3: Dukascopy 2023-11-24..2025-11-24 OOS)
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DUKA_TEST_END_SEC,
  DUKA_TEST_START_SEC,
  createDukaSpreadResolver,
  loadDukascopyResearchUniverseAndHistories,
  loadResearchUniverseAndHistories,
} from './cacheLoader.ts';
import { runAllPreRegisteredHypotheses } from './simulator.ts';
import {
  buildDukaResearchMarkdownReport,
  buildDukaResearchSummaries,
  buildDukaResearchSummaryJson,
  buildDukaResearchTradesCsv,
  buildR1ResearchSummaryJson,
  buildResearchMarkdownReport,
  buildResearchSummaries,
  buildResearchTradesCsv,
  parseR1ValidationMetrics,
} from './report.ts';
import {
  PRE_REGISTERED_HYPOTHESES,
  assertDukaParameterIntegrity,
  computeHypothesesParamHash,
} from './hypotheses.ts';

import { runDukaLongResearch } from './dukaLong.ts';

export type ResearchDatasetMode = 'deriv' | 'duka' | 'duka-long';

export interface ResearchCliOptions {
  dataset: ResearchDatasetMode;
  dukaDir: string;
  dukaLongDir: string;
  r1ReportPath: string;
  reportsDir: string;
}

export function parseResearchCliArgs(argv: string[]): ResearchCliOptions {
  let dataset: ResearchDatasetMode = 'deriv';
  let dukaDir = resolve(process.cwd(), 'data/cache-duka');
  let dukaLongDir = resolve(process.cwd(), 'data/cache-duka-long');
  let r1ReportPath = resolve(process.cwd(), 'reports/research-2026-11-30.md');
  let reportsDir = resolve(process.cwd(), 'reports');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dataset' && argv[i + 1]) {
      const val = argv[++i].trim().toLowerCase();
      if (val !== 'deriv' && val !== 'duka' && val !== 'duka-long') {
        throw new Error(`Invalid --dataset "${val}". Expected "deriv", "duka", or "duka-long".`);
      }
      dataset = val;
    } else if (arg.startsWith('--dataset=')) {
      const val = arg.slice('--dataset='.length).trim().toLowerCase();
      if (val !== 'deriv' && val !== 'duka' && val !== 'duka-long') {
        throw new Error(`Invalid --dataset "${val}". Expected "deriv", "duka", or "duka-long".`);
      }
      dataset = val;
    } else if (arg === '--duka-dir' && argv[i + 1]) {
      dukaDir = resolve(argv[++i]);
    } else if (arg.startsWith('--duka-dir=')) {
      dukaDir = resolve(arg.slice('--duka-dir='.length));
    } else if (arg === '--duka-long-dir' && argv[i + 1]) {
      dukaLongDir = resolve(argv[++i]);
    } else if (arg.startsWith('--duka-long-dir=')) {
      dukaLongDir = resolve(arg.slice('--duka-long-dir='.length));
    } else if (arg === '--r1-report' && argv[i + 1]) {
      r1ReportPath = resolve(argv[++i]);
    } else if (arg.startsWith('--r1-report=')) {
      r1ReportPath = resolve(arg.slice('--r1-report='.length));
    } else if (arg === '--reports-dir' && argv[i + 1]) {
      reportsDir = resolve(argv[++i]);
    } else if (arg.startsWith('--reports-dir=')) {
      reportsDir = resolve(arg.slice('--reports-dir='.length));
    }
  }

  return { dataset, dukaDir, dukaLongDir, r1ReportPath, reportsDir };
}

export async function runResearchCli(
  argv: string[] = process.argv.slice(2)
): Promise<{ mdPath: string; csvPath: string; summaryPath: string }> {
  const options = parseResearchCliArgs(argv);

  if (options.dataset === 'duka-long') {
    console.log('============================================================');
    console.log('  TICKVERE STAGE K3: DUKASCOPY LONG-HORIZON BINARY RESEARCH');
    console.log('============================================================');
    const out = await runDukaLongResearch({
      dukaLongDir: options.dukaLongDir,
      reportsDir: options.reportsDir,
    });
    console.log(`Saved longer-horizon research JSON: ${out.jsonPath}`);
    console.log(`Saved longer-horizon research report: ${out.mdPath}`);
    return { mdPath: out.mdPath, csvPath: out.jsonPath, summaryPath: out.jsonPath };
  }

  if (options.dataset === 'duka') {
    console.log('============================================================');
    console.log('  TICKVERE STAGE R3: DUKASCOPY FRESH OUT-OF-SAMPLE TEST');
    console.log('============================================================');
    console.log(`Pre-registered hypotheses: ${PRE_REGISTERED_HYPOTHESES.map((h) => h.id).join(', ')}`);

    const integrity = assertDukaParameterIntegrity({
      r1ReportPath: options.r1ReportPath,
    });
    console.log(`Verified parameter hash matches ${options.r1ReportPath}.`);

    const { assets, histories, m5RatesMap, spreadsFile } =
      await loadDukascopyResearchUniverseAndHistories({
        dukaDir: options.dukaDir,
        startSec: DUKA_TEST_START_SEC,
        endSec: DUKA_TEST_END_SEC,
      });
    console.log(
      `Loaded ${assets.length} non-synthetic symbols from ${options.dukaDir} strictly within 2023-11-24..2025-11-24.`
    );

    const simBaseline = runAllPreRegisteredHypotheses({
      histories,
      m5RatesMap,
      mode: 'duka_oos',
      dukaWindow: { startSec: DUKA_TEST_START_SEC, endSec: DUKA_TEST_END_SEC },
      spreadResolver: createDukaSpreadResolver(spreadsFile, 1.0),
    });

    const simStress15x = runAllPreRegisteredHypotheses({
      histories,
      m5RatesMap,
      mode: 'duka_oos',
      dukaWindow: { startSec: DUKA_TEST_START_SEC, endSec: DUKA_TEST_END_SEC },
      spreadResolver: createDukaSpreadResolver(spreadsFile, 1.5),
    });

    const siblingCsvPath = resolve(dirname(options.r1ReportPath), 'research-trades-2026-11-30.csv');
    const r1TradesCsvText = existsSync(siblingCsvPath)
      ? readFileSync(siblingCsvPath, 'utf8')
      : null;
    const r1ValidationByHypothesis = parseR1ValidationMetrics({
      r1ReportMarkdown: integrity.r1ReportMarkdown,
      r1TradesCsvText,
    });

    const summaries = buildDukaResearchSummaries({
      simBaseline,
      simStress15x,
      r1ValidationByHypothesis,
    });

    const generatedAtIso = new Date().toISOString();
    const dateTag = generatedAtIso.slice(0, 10);

    const markdown = buildDukaResearchMarkdownReport({
      generatedAtIso,
      paramHash: integrity.computedHash,
      r1ReportPathLabel: options.r1ReportPath,
      simBaseline,
      simStress15x,
      summaries,
    });
    const csv = buildDukaResearchTradesCsv(simBaseline, simStress15x);

    const summaryJson = buildDukaResearchSummaryJson({
      generatedAtIso,
      simBaseline,
      simStress15x,
      summaries,
    });

    mkdirSync(options.reportsDir, { recursive: true });
    const mdPath = resolve(options.reportsDir, `research-duka-${dateTag}.md`);
    const csvPath = resolve(options.reportsDir, `research-duka-trades-${dateTag}.csv`);
    const summaryPath = resolve(options.reportsDir, `summary-research-duka-${dateTag}.json`);

    writeFileSync(mdPath, markdown, 'utf8');
    writeFileSync(csvPath, csv, 'utf8');
    writeFileSync(summaryPath, JSON.stringify(summaryJson, null, 2) + '\n', 'utf8');

    console.log('\n' + markdown);
    console.log(`\nSaved Dukascopy research report: ${mdPath}`);
    console.log(`Saved Dukascopy research trades CSV: ${csvPath}`);
    console.log(`Saved Dukascopy research summary JSON: ${summaryPath}`);
    return { mdPath, csvPath, summaryPath };
  }

  console.log('============================================================');
  console.log('  TICKVERE STAGE R1: PRE-REGISTERED STRATEGY RESEARCH');
  console.log('============================================================');
  console.log(`Pre-registered hypotheses: ${PRE_REGISTERED_HYPOTHESES.map((h) => h.id).join(', ')}`);
  console.log(`Pre-registered parameter hash (SHA-256): ${computeHypothesesParamHash()}`);

  const { assets, histories, m5RatesMap, downloadedAny } =
    await loadResearchUniverseAndHistories();
  console.log(
    `Loaded ${assets.length} non-synthetic symbols (${downloadedAny ? 'downloaded missing cache files' : '100% from local data/cache'})`
  );

  const sim = runAllPreRegisteredHypotheses({ histories, m5RatesMap, mode: 'r1_deriv' });
  console.log(
    `Time Split: Learning=${sim.timeSplit.globalStartIso.slice(0, 10)}..${sim.timeSplit.learningEndIso.slice(0, 10)} (~${Math.round(sim.timeSplit.learningDays)}d)`
  );
  console.log(
    `            Validation=${sim.timeSplit.learningEndIso.slice(0, 10)}..${sim.timeSplit.validationEndIso.slice(0, 10)} (~${Math.round(sim.timeSplit.validationDays)}d)`
  );
  console.log(
    `            LOCKED Forward (unread)=${sim.lockedForwardBlock.startIso.slice(0, 10)}..${sim.lockedForwardBlock.endIso.slice(0, 10)} (~${Math.round(sim.timeSplit.lockedForwardDays)}d)`
  );

  const summaries = buildResearchSummaries(sim);
  const generatedAtIso = new Date().toISOString();
  const dateTag = generatedAtIso.slice(0, 10);

  const markdown = buildResearchMarkdownReport({
    generatedAtIso,
    sim,
    summaries,
  });
  const csv = buildResearchTradesCsv(sim);

  const summaryJson = buildR1ResearchSummaryJson({
    generatedAtIso,
    sim,
    summaries,
  });

  mkdirSync(options.reportsDir, { recursive: true });
  const mdPath = resolve(options.reportsDir, `research-${dateTag}.md`);
  const csvPath = resolve(options.reportsDir, `research-trades-${dateTag}.csv`);
  const summaryPath = resolve(options.reportsDir, `summary-research-${dateTag}.json`);

  writeFileSync(mdPath, markdown, 'utf8');
  writeFileSync(csvPath, csv, 'utf8');
  writeFileSync(summaryPath, JSON.stringify(summaryJson, null, 2) + '\n', 'utf8');

  console.log('\n' + markdown);
  console.log(`\nSaved research report: ${mdPath}`);
  console.log(`Saved research trades CSV: ${csvPath}`);
  console.log(`Saved research summary JSON: ${summaryPath}`);
  return { mdPath, csvPath, summaryPath };
}

const isEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  runResearchCli().catch((err) => {
    console.error('[research] Fatal error:', err?.message || err);
    process.exit(1);
  });
}
