/**
 * researchResultsLoader.ts — Stage K2/K3 Historical Context Reader
 *
 * Reads the bundled reports/research-results.json (synced to src/data/research-results.json)
 * to display honest historical context for longer binary horizons (10m, 15m, 30m, 60m).
 * Never claims an edge unless the pre-registered research verified survival on 2023–2025 locked data.
 */

import rawResearchResults from '../data/research-results.json';
import type { LongerBinaryExpiry } from '../types.ts';

export interface HorizonHistoricalContext {
  horizon: string;
  tested: boolean;
  survived: boolean;
  verdict: 'SURVIVES' | 'DOES NOT SURVIVE' | 'NOT YET TESTED';
  sampleSize: number;
  hitRatePct: number | null;
  ci95LowPct: number | null;
  ci95HighPct: number | null;
  breakEvenPct: number;
  summaryText: string;
}

const UNTESTED_DEFAULT_TEXT = 'Not yet tested — treat as information only';

export function isLongerBinaryHorizon(expiry: string | undefined): expiry is LongerBinaryExpiry {
  return expiry === '10m' || expiry === '15m' || expiry === '30m' || expiry === '60m';
}

export function getHorizonHistoricalContext(
  expiry: string | undefined,
  customResults?: Record<string, unknown> | null
): HorizonHistoricalContext {
  const norm = String(expiry || '').toLowerCase();
  const source = (customResults ?? rawResearchResults) as {
    datasetAvailable?: boolean;
    breakEvenPct?: number;
    horizons?: Record<string, Partial<HorizonHistoricalContext>>;
  } | null;

  const breakEvenPct = typeof source?.breakEvenPct === 'number' ? source.breakEvenPct : 54.05;
  const row = source?.horizons?.[norm];

  if (!row || !row.tested || source?.datasetAvailable === false) {
    return {
      horizon: norm || 'unknown',
      tested: false,
      survived: false,
      verdict: 'NOT YET TESTED',
      sampleSize: 0,
      hitRatePct: null,
      ci95LowPct: null,
      ci95HighPct: null,
      breakEvenPct,
      summaryText: UNTESTED_DEFAULT_TEXT,
    };
  }

  return {
    horizon: norm,
    tested: true,
    survived: Boolean(row.survived),
    verdict: row.survived ? 'SURVIVES' : 'DOES NOT SURVIVE',
    sampleSize: Number(row.sampleSize ?? 0),
    hitRatePct: typeof row.hitRatePct === 'number' ? row.hitRatePct : null,
    ci95LowPct: typeof row.ci95LowPct === 'number' ? row.ci95LowPct : null,
    ci95HighPct: typeof row.ci95HighPct === 'number' ? row.ci95HighPct : null,
    breakEvenPct,
    summaryText:
      typeof row.summaryText === 'string' && row.summaryText.trim().length > 0
        ? row.summaryText
        : UNTESTED_DEFAULT_TEXT,
  };
}

export function isHorizonVerifiedPositive(
  expiry: string | undefined,
  customResults?: Record<string, unknown> | null
): boolean {
  const ctx = getHorizonHistoricalContext(expiry, customResults);
  return ctx.tested && ctx.survived;
}
