/**
 * scripts/publish-results.ts — Validates and publishes the newest machine-readable
 * backtest and research summaries from reports/ into public/test-results.json.
 *
 * Usage:
 *   npm run publish:results
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BacktestSummarySchema,
  PublishedTestResultsSchema,
  ResearchSummarySchema,
  type BacktestSummary,
  type PublishedTestResults,
  type ResearchSummary,
} from '../src/utils/testResultsSchema.ts';

interface PublishCliOptions {
  reportsDir: string;
  outPath: string;
}

export function parsePublishArgs(argv: string[]): PublishCliOptions {
  let reportsDir = resolve(process.cwd(), 'reports');
  let outPath = resolve(process.cwd(), 'public/test-results.json');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--reports-dir' && argv[i + 1]) {
      reportsDir = resolve(argv[++i]);
    } else if (arg.startsWith('--reports-dir=')) {
      reportsDir = resolve(arg.slice('--reports-dir='.length));
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = resolve(argv[++i]);
    } else if (arg.startsWith('--out=')) {
      outPath = resolve(arg.slice('--out='.length));
    }
  }

  return { reportsDir, outPath };
}

function parseJsonAndValidate<T>(
  filePath: string,
  validate: (raw: unknown) => T
): T {
  const text = readFileSync(filePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err: any) {
    throw new Error(`Malformed JSON in ${filePath}: ${err?.message || String(err)}`);
  }

  try {
    return validate(parsed);
  } catch (err: any) {
    throw new Error(`Schema validation failed for ${filePath}: ${err?.message || String(err)}`);
  }
}

function pickNewestByGeneratedAt<T extends { generatedAt: string }>(
  items: Array<{ file: string; data: T }>
): { file: string; data: T } | null {
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => {
    const ta = Date.parse(a.data.generatedAt);
    const tb = Date.parse(b.data.generatedAt);
    if (tb !== ta) return tb - ta;
    return b.file.localeCompare(a.file);
  });
  return sorted[0];
}

export function publishResults(options?: {
  reportsDir?: string;
  outPath?: string;
  nowIso?: string;
}): {
  bundle: PublishedTestResults;
  outPath: string;
  backtestSourceFile: string | null;
  researchSourceFile: string | null;
} {
  const reportsDir = options?.reportsDir ?? resolve(process.cwd(), 'reports');
  const outPath = options?.outPath ?? resolve(process.cwd(), 'public/test-results.json');
  const nowIso = options?.nowIso ?? new Date().toISOString();

  if (!existsSync(reportsDir)) {
    throw new Error(
      `Reports directory not found at ${reportsDir}. Run "npm run backtest:real" or "npm run research" first.`
    );
  }

  const entries = readdirSync(reportsDir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => d.name)
    .sort();

  const backtestFiles = entries.filter((name) => /^summary-backtest-.*\.json$/i.test(name));
  const researchFiles = entries.filter((name) => /^summary-research-.*\.json$/i.test(name));

  if (backtestFiles.length === 0 && researchFiles.length === 0) {
    throw new Error(
      `No summary-backtest-*.json or summary-research-*.json files found in ${reportsDir}.`
    );
  }

  const parsedBacktests: Array<{ file: string; data: BacktestSummary }> = backtestFiles.map(
    (name) => {
      const fullPath = resolve(reportsDir, name);
      return {
        file: name,
        data: parseJsonAndValidate(fullPath, (raw) => BacktestSummarySchema.parse(raw)),
      };
    }
  );

  const parsedResearch: Array<{ file: string; data: ResearchSummary }> = researchFiles.map(
    (name) => {
      const fullPath = resolve(reportsDir, name);
      return {
        file: name,
        data: parseJsonAndValidate(fullPath, (raw) => ResearchSummarySchema.parse(raw)),
      };
    }
  );

  const newestBacktest = pickNewestByGeneratedAt(parsedBacktests);
  const newestResearch = pickNewestByGeneratedAt(parsedResearch);

  const bundle = PublishedTestResultsSchema.parse({
    schemaVersion: 1,
    publishedAt: nowIso,
    backtest: newestBacktest ? newestBacktest.data : null,
    research: newestResearch ? newestResearch.data : null,
  });

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(bundle, null, 2) + '\n', 'utf8');

  return {
    bundle,
    outPath,
    backtestSourceFile: newestBacktest ? newestBacktest.file : null,
    researchSourceFile: newestResearch ? newestResearch.file : null,
  };
}

const isEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  try {
    const cli = parsePublishArgs(process.argv.slice(2));
    const res = publishResults(cli);
    console.log(
      `Published ${res.outPath} (backtest=${res.backtestSourceFile ?? 'none'}, research=${res.researchSourceFile ?? 'none'})`
    );
  } catch (err: any) {
    console.error('[publish:results] Fatal error:', err?.message || err);
    process.exit(1);
  }
}
