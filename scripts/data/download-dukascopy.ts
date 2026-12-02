/**
 * scripts/data/download-dukascopy.ts — Stage R2 Independent Dukascopy Downloader & Converter
 *
 * Downloads M1 bid & ask historical candles from Dukascopy via `dukascopy-node`,
 * validates instruments against the library's own `instrumentMetaData` registry,
 * streams conversion one symbol at a time into `data/cache-duka/{SYMBOL}_{TF}.json`
 * (compatible with `data/cache/` + `"source": "dukascopy"`), measures hourly UTC
 * spreads into `data/cache-duka/spreads.json`, and writes a data-quality report to
 * `reports/data-quality-YYYY-MM-DD.md`.
 *
 * Usage:
 *   npm run data:duka
 *   npm run data:duka -- --from 2023-11-24 --to 2025-11-24 --overlap
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getHistoricalRates,
  instrumentMetaData,
  type InstrumentType,
  type JsonItem,
} from 'dukascopy-node';
import { resolveAssetPipSpec } from '../../src/utils/instrumentMeta.ts';
import type { Candle } from '../../src/utils/engines/types.ts';
import type { AssetConfig } from '../../src/types.ts';

export const DEFAULT_FROM_DATE = '2023-11-24';
export const DEFAULT_TO_DATE = '2025-11-24';
export const OVERLAP_FROM_DATE = '2025-11-24';
export const OVERLAP_TO_DATE = '2026-09-12';

const RAW_DIR = resolve(process.cwd(), 'data/dukascopy-raw');
const OUT_DIR = resolve(process.cwd(), 'data/cache-duka');
const DERIV_CACHE_DIR = resolve(process.cwd(), 'data/cache');
const REPORTS_DIR = resolve(process.cwd(), 'reports');

const MONTH_PAUSE_MS = 450;
const OUTER_RETRIES = 3;

export interface RequestedInstrumentSpec {
  requestedKey: string;
  derivSymbol: string;
  displayName: string;
  assetType: AssetConfig['type'];
  matchCodeOrName: RegExp;
  matchDescription?: RegExp;
}

export const REQUESTED_INSTRUMENTS: readonly RequestedInstrumentSpec[] = [
  {
    requestedKey: 'EURUSD',
    derivSymbol: 'frxEURUSD',
    displayName: 'EUR/USD',
    assetType: 'FOREX',
    matchCodeOrName: /^EUR\/USD$/i,
  },
  {
    requestedKey: 'GBPUSD',
    derivSymbol: 'frxGBPUSD',
    displayName: 'GBP/USD',
    assetType: 'FOREX',
    matchCodeOrName: /^GBP\/USD$/i,
  },
  {
    requestedKey: 'USDJPY',
    derivSymbol: 'frxUSDJPY',
    displayName: 'USD/JPY',
    assetType: 'FOREX',
    matchCodeOrName: /^USD\/JPY$/i,
  },
  {
    requestedKey: 'AUDUSD',
    derivSymbol: 'frxAUDUSD',
    displayName: 'AUD/USD',
    assetType: 'FOREX',
    matchCodeOrName: /^AUD\/USD$/i,
  },
  {
    requestedKey: 'USDCAD',
    derivSymbol: 'frxUSDCAD',
    displayName: 'USD/CAD',
    assetType: 'FOREX',
    matchCodeOrName: /^USD\/CAD$/i,
  },
  {
    requestedKey: 'USDCHF',
    derivSymbol: 'frxUSDCHF',
    displayName: 'USD/CHF',
    assetType: 'FOREX',
    matchCodeOrName: /^USD\/CHF$/i,
  },
  {
    requestedKey: 'GBPJPY',
    derivSymbol: 'frxGBPJPY',
    displayName: 'GBP/JPY',
    assetType: 'FOREX',
    matchCodeOrName: /^GBP\/JPY$/i,
  },
  {
    requestedKey: 'EURJPY',
    derivSymbol: 'frxEURJPY',
    displayName: 'EUR/JPY',
    assetType: 'FOREX',
    matchCodeOrName: /^EUR\/JPY$/i,
  },
  {
    requestedKey: 'XAUUSD',
    derivSymbol: 'frxXAUUSD',
    displayName: 'XAU/USD',
    assetType: 'COMMODITY',
    matchCodeOrName: /^XAU\/USD$/i,
  },
  {
    requestedKey: 'XAGUSD',
    derivSymbol: 'frxXAGUSD',
    displayName: 'XAG/USD',
    assetType: 'COMMODITY',
    matchCodeOrName: /^XAG\/USD$/i,
  },
  {
    requestedKey: 'BTCUSD',
    derivSymbol: 'cryBTCUSD',
    displayName: 'BTC/USD',
    assetType: 'CRYPTO',
    matchCodeOrName: /^BTC\/USD$/i,
  },
  {
    requestedKey: 'ETHUSD',
    derivSymbol: 'cryETHUSD',
    displayName: 'ETH/USD',
    assetType: 'CRYPTO',
    matchCodeOrName: /^ETH\/USD$/i,
  },
  {
    requestedKey: 'SP500',
    derivSymbol: 'OTC_SPC',
    displayName: 'US 500',
    assetType: 'INDEX',
    matchCodeOrName: /^USA500\.IDX\/USD$/i,
    matchDescription: /US\s*500|S&P\s*500/i,
  },
  {
    requestedKey: 'NASDAQ100',
    derivSymbol: 'OTC_NDX',
    displayName: 'US Tech 100',
    assetType: 'INDEX',
    matchCodeOrName: /^USATECH\.IDX\/USD$/i,
    matchDescription: /US\s*100\s*Tech|Nasdaq\s*100/i,
  },
  {
    requestedKey: 'DOW30',
    derivSymbol: 'OTC_DJI',
    displayName: 'Wall Street 30',
    assetType: 'INDEX',
    matchCodeOrName: /^USA30\.IDX\/USD$/i,
    matchDescription: /US\s*30|Dow\s*Jones/i,
  },
];

export const TARGET_TIMEFRAMES = [
  { label: 'M5', granularitySec: 300 },
  { label: 'M15', granularitySec: 900 },
  { label: 'H1', granularitySec: 3600 },
  { label: 'H4', granularitySec: 14400 },
  { label: 'D1', granularitySec: 86400 },
] as const;

export interface ResolvedDukascopyInstrument {
  spec: RequestedInstrumentSpec;
  dukaId: InstrumentType;
  metaName: string;
  metaDescription: string;
  assetConfig: AssetConfig;
}

/**
 * Looks up exact instrument IDs from dukascopy-node's own `instrumentMetaData` dictionary.
 * Never guesses IDs — returns null and records a clear message if missing.
 */
export function resolveInstrumentFromLibrary(
  spec: RequestedInstrumentSpec,
  metaMap: Record<string, { name?: string; code?: string; description?: string }> = instrumentMetaData
): { resolved: ResolvedDukascopyInstrument | null; missingMessage?: string } {
  const entries = Object.entries(metaMap);
  for (const [id, meta] of entries) {
    if (!meta) continue;
    const nameStr = String(meta.name || '');
    const descStr = String(meta.description || '');
    const codeMatch = spec.matchCodeOrName.test(nameStr);
    const descMatch = spec.matchDescription ? spec.matchDescription.test(descStr) : false;
    if (codeMatch || (spec.matchDescription && descMatch && id.endsWith('idxusd'))) {
      const pipSpec = resolveAssetPipSpec({
        symbol: spec.derivSymbol,
        name: spec.displayName,
        type: spec.assetType,
      });
      return {
        resolved: {
          spec,
          dukaId: id as InstrumentType,
          metaName: nameStr,
          metaDescription: descStr,
          assetConfig: {
            symbol: spec.derivSymbol,
            name: spec.displayName,
            type: spec.assetType,
            decimals: pipSpec.decimals,
            pipSize: pipSpec.pipSize,
            tickSize: pipSpec.tickSize,
            distanceUnit: pipSpec.distanceUnit,
          },
        },
      };
    }
  }

  return {
    resolved: null,
    missingMessage: `Instrument "${spec.requestedKey}" (${spec.derivSymbol}) was not found in dukascopy-node instrumentMetaData; skipping without guessing.`,
  };
}

export interface CliOptions {
  fromDate: string;
  toDate: string;
  overlap: boolean;
  convertOnly: boolean;
  symbolsFilter: Set<string> | null;
}

export function parseCliArgs(argv: string[]): CliOptions {
  let fromDate = DEFAULT_FROM_DATE;
  let toDate = DEFAULT_TO_DATE;
  let overlap = false;
  let convertOnly = false;
  let symbolsFilter: Set<string> | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--from' && argv[i + 1]) {
      fromDate = argv[++i];
    } else if (arg.startsWith('--from=')) {
      fromDate = arg.slice('--from='.length);
    } else if (arg === '--to' && argv[i + 1]) {
      toDate = argv[++i];
    } else if (arg.startsWith('--to=')) {
      toDate = arg.slice('--to='.length);
    } else if (arg === '--overlap') {
      overlap = true;
    } else if (arg === '--convert-only') {
      convertOnly = true;
    } else if (arg === '--symbols' && argv[i + 1]) {
      symbolsFilter = new Set(
        argv[++i]
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      );
    } else if (arg.startsWith('--symbols=')) {
      symbolsFilter = new Set(
        arg
          .slice('--symbols='.length)
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      );
    }
  }

  return { fromDate, toDate, overlap, convertOnly, symbolsFilter };
}

export interface UtcMonthSlice {
  monthKey: string;
  fromIso: string;
  toIso: string;
  fromDate: Date;
  toDate: Date;
}

export function buildUtcMonthSlices(fromYmd: string, toYmd: string): UtcMonthSlice[] {
  const start = new Date(`${fromYmd}T00:00:00.000Z`);
  const end = new Date(`${toYmd}T00:00:00.000Z`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
    throw new Error(`Invalid UTC date range: from="${fromYmd}" to="${toYmd}"`);
  }

  const slices: UtcMonthSlice[] = [];
  let cursor = new Date(start.getTime());

  while (cursor < end) {
    const nextMonthStart = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1, 0, 0, 0, 0)
    );
    const sliceEnd = nextMonthStart < end ? nextMonthStart : end;
    const yyyy = cursor.getUTCFullYear();
    const mm = String(cursor.getUTCMonth() + 1).padStart(2, '0');
    slices.push({
      monthKey: `${yyyy}-${mm}`,
      fromIso: cursor.toISOString(),
      toIso: sliceEnd.toISOString(),
      fromDate: new Date(cursor.getTime()),
      toDate: new Date(sliceEnd.getTime()),
    });
    cursor = sliceEnd;
  }

  return slices;
}

interface RawMonthCacheFile {
  dukaId: string;
  derivSymbol: string;
  monthKey: string;
  priceType: 'bid' | 'ask';
  fromIso: string;
  toIso: string;
  complete: boolean;
  updatedAtIso: string;
  candles: Candle[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function toCandleFromDukascopyJson(item: JsonItem): Candle | null {
  const tsMs = Number(item.timestamp);
  const open = Number(item.open);
  const high = Number(item.high);
  const low = Number(item.low);
  const close = Number(item.close);
  if (
    !Number.isFinite(tsMs) ||
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close)
  ) {
    return null;
  }
  return {
    time: Math.floor(tsMs / 1000),
    open,
    high,
    low,
    close,
  };
}

function dedupeM1WithCount(rawCandles: Candle[]): {
  candles: Candle[];
  duplicateCount: number;
} {
  const byTime = new Map<number, Candle>();
  let duplicates = 0;
  for (const c of rawCandles) {
    const t = Math.floor(c.time);
    if (byTime.has(t)) {
      duplicates++;
    }
    byTime.set(t, { time: t, open: c.open, high: c.high, low: c.low, close: c.close });
  }
  const candles = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  return { candles, duplicateCount: duplicates };
}

async function fetchOrLoadMonthlyM1(params: {
  dukaId: InstrumentType;
  derivSymbol: string;
  slice: UtcMonthSlice;
  priceType: 'bid' | 'ask';
  convertOnly: boolean;
  rawSubdir?: string;
}): Promise<{ candles: Candle[]; duplicateCount: number }> {
  const { dukaId, derivSymbol, slice, priceType, convertOnly, rawSubdir = '' } = params;
  const dir = rawSubdir ? resolve(RAW_DIR, dukaId, rawSubdir) : resolve(RAW_DIR, dukaId);
  mkdirSync(dir, { recursive: true });
  const filePath = resolve(dir, `${slice.monthKey}_${priceType}.json`);

  if (existsSync(filePath)) {
    try {
      const cached = JSON.parse(readFileSync(filePath, 'utf8')) as RawMonthCacheFile;
      if (
        cached?.complete &&
        cached.fromIso === slice.fromIso &&
        cached.toIso === slice.toIso &&
        Array.isArray(cached.candles)
      ) {
        return dedupeM1WithCount(cached.candles);
      }
    } catch {
      // Corrupt raw file; re-fetch unless convertOnly
    }
  }

  if (convertOnly) {
    return { candles: [], duplicateCount: 0 };
  }

  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= OUTER_RETRIES; attempt++) {
    try {
      await sleep(MONTH_PAUSE_MS);
      const rows = await getHistoricalRates({
        instrument: dukaId,
        dates: { from: slice.fromDate, to: slice.toDate },
        timeframe: 'm1',
        priceType,
        utcOffset: 0,
        volumes: false,
        ignoreFlats: true,
        format: 'json',
        batchSize: 5,
        pauseBetweenBatchesMs: 800,
        requestIntervalMs: 250,
        retryCount: 3,
        pauseBetweenRetriesMs: 1500,
        failAfterRetryCount: true,
        useCache: false,
      });

      const parsed: Candle[] = [];
      let duplicates = 0;
      const seen = new Set<number>();
      for (const row of rows) {
        const c = toCandleFromDukascopyJson(row);
        if (!c) continue;
        if (seen.has(c.time)) duplicates++;
        seen.add(c.time);
        parsed.push(c);
      }
      parsed.sort((a, b) => a.time - b.time);

      const deduped = dedupeM1WithCount(parsed);
      const payload: RawMonthCacheFile = {
        dukaId,
        derivSymbol,
        monthKey: slice.monthKey,
        priceType,
        fromIso: slice.fromIso,
        toIso: slice.toIso,
        complete: true,
        updatedAtIso: new Date().toISOString(),
        candles: deduped.candles,
      };
      writeFileSync(filePath, JSON.stringify(payload), 'utf8');
      return {
        candles: deduped.candles,
        duplicateCount: duplicates + deduped.duplicateCount,
      };
    } catch (err) {
      lastErr = err;
      if (attempt < OUTER_RETRIES) {
        await sleep(1000 * attempt);
      }
    }
  }

  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`Failed ${dukaId} ${slice.monthKey} (${priceType}): ${msg}`);
}

export class StreamingOhlcAggregator {
  readonly granularitySec: number;
  readonly candles: Candle[] = [];
  private current: Candle | null = null;

  constructor(granularitySec: number) {
    this.granularitySec = granularitySec;
  }

  push(m1: Candle): void {
    const bucket = Math.floor(m1.time / this.granularitySec) * this.granularitySec;
    if (!this.current || bucket > this.current.time) {
      if (this.current) this.candles.push(this.current);
      this.current = {
        time: bucket,
        open: m1.open,
        high: m1.high,
        low: m1.low,
        close: m1.close,
      };
    } else if (bucket === this.current.time) {
      if (m1.high > this.current.high) this.current.high = m1.high;
      if (m1.low < this.current.low) this.current.low = m1.low;
      this.current.close = m1.close;
    }
  }

  finalize(): Candle[] {
    if (this.current) {
      this.candles.push(this.current);
      this.current = null;
    }
    return this.candles;
  }
}

export interface HourlySpreadBucket {
  hourUtc: number;
  avgSpreadPrice: number | null;
  avgSpreadUnits: number | null;
  sampleCount: number;
}

export interface SymbolSpreadSummary {
  symbol: string;
  dukascopyId: string;
  pipSize: number;
  unit: string;
  overallAvgSpreadPrice: number | null;
  overallAvgSpreadUnits: number | null;
  sampleCount: number;
  hourlyUtc: HourlySpreadBucket[];
}

export class StreamingSpreadAccumulator {
  private sums = new Array<number>(24).fill(0);
  private counts = new Array<number>(24).fill(0);
  private totalSum = 0;
  private totalCount = 0;

  pushMonth(bidCandles: Candle[], askCandles: Candle[]): void {
    if (bidCandles.length === 0 || askCandles.length === 0) return;
    let bi = 0;
    let ai = 0;
    while (bi < bidCandles.length && ai < askCandles.length) {
      const b = bidCandles[bi];
      const a = askCandles[ai];
      if (b.time === a.time) {
        const diff = a.close - b.close;
        if (Number.isFinite(diff) && diff >= 0) {
          const hour = new Date(b.time * 1000).getUTCHours();
          this.sums[hour] += diff;
          this.counts[hour] += 1;
          this.totalSum += diff;
          this.totalCount += 1;
        }
        bi++;
        ai++;
      } else if (b.time < a.time) {
        bi++;
      } else {
        ai++;
      }
    }
  }

  summarize(asset: AssetConfig, dukaId: string): SymbolSpreadSummary {
    const pipSize = asset.pipSize && asset.pipSize > 0 ? asset.pipSize : 0.0001;
    const unit = asset.distanceUnit === 'price' ? 'points' : asset.distanceUnit || 'pips';

    const hourlyUtc: HourlySpreadBucket[] = [];
    for (let h = 0; h < 24; h++) {
      const count = this.counts[h];
      const avgPrice = count > 0 ? this.sums[h] / count : null;
      const avgUnits = avgPrice !== null ? avgPrice / pipSize : null;
      hourlyUtc.push({
        hourUtc: h,
        avgSpreadPrice: avgPrice !== null ? Number(avgPrice.toFixed(8)) : null,
        avgSpreadUnits: avgUnits !== null ? Number(avgUnits.toFixed(2)) : null,
        sampleCount: count,
      });
    }

    const overallPrice = this.totalCount > 0 ? this.totalSum / this.totalCount : null;
    const overallUnits = overallPrice !== null ? overallPrice / pipSize : null;
    return {
      symbol: asset.symbol,
      dukascopyId: dukaId,
      pipSize,
      unit,
      overallAvgSpreadPrice: overallPrice !== null ? Number(overallPrice.toFixed(8)) : null,
      overallAvgSpreadUnits: overallUnits !== null ? Number(overallUnits.toFixed(2)) : null,
      sampleCount: this.totalCount,
      hourlyUtc,
    };
  }
}

export interface PriceSanityTracker {
  nonPositivePrices: number;
  jumpsOver10Pct: number;
  maxJumpPct: number;
}

export function isWeekdayTradingMinuteUtc(epochSec: number): boolean {
  const d = new Date(epochSec * 1000);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  if (day === 6) return false;
  if (day === 5 && hour >= 21) return false;
  if (day === 0 && hour < 21) return false;
  return true;
}

/**
 * Counts how many seconds inside (prevSec, nextSec) fall inside weekday non-weekend-close hours.
 */
export function computeWeekdayGapSeconds(prevSec: number, nextSec: number): number {
  const diff = nextSec - prevSec;
  if (diff <= 3600) return 0;

  // Step by 15 minutes across the gap to count weekday active seconds cleanly without O(seconds) cost
  let weekdayActiveSec = 0;
  const step = 900;
  for (let t = prevSec + 60; t < nextSec; t += step) {
    if (isWeekdayTradingMinuteUtc(t)) {
      weekdayActiveSec += Math.min(step, nextSec - t);
    }
  }
  return weekdayActiveSec;
}

export interface SymbolDataQualitySummary {
  derivSymbol: string;
  dukaId: string;
  counts: {
    M1: number;
    M5: number;
    M15: number;
    H1: number;
    H4: number;
    D1: number;
  };
  weekdayGapsOver1h: number;
  longestWeekdayGapHours: number;
  duplicateTimestampsRaw: number;
  nonPositivePrices: number;
  jumpsOver10Pct: number;
  maxJumpPct: number;
  overlapComparison: {
    matchedM15Bars: number;
    medianAbsPriceDiffUnits: number | null;
    unitLabel: string;
    m15ReturnCorrelation: number | null;
    note?: string;
  } | null;
}

export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computePearsonCorrelation(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const denom = Math.sqrt(varX * varY);
  if (!(denom > 0)) return null;
  return cov / denom;
}

export function compareOverlapM15WithDeriv(params: {
  dukaM15: Candle[];
  derivM15: Candle[];
  pipSize: number;
  unitLabel: string;
}): SymbolDataQualitySummary['overlapComparison'] {
  const { dukaM15, derivM15, pipSize, unitLabel } = params;
  if (dukaM15.length === 0 || derivM15.length === 0) {
    return {
      matchedM15Bars: 0,
      medianAbsPriceDiffUnits: null,
      unitLabel,
      m15ReturnCorrelation: null,
      note: 'No overlapping M15 candles available',
    };
  }

  const derivMap = new Map<number, Candle>();
  for (const c of derivM15) {
    derivMap.set(Math.floor(c.time), c);
  }

  const absDiffs: number[] = [];
  const dukaRets: number[] = [];
  const derivRets: number[] = [];

  let prevMatchedTime = -1;
  let prevDukaClose = 0;
  let prevDerivClose = 0;
  const safePip = pipSize > 0 ? pipSize : 0.0001;

  for (const dukaBar of dukaM15) {
    const t = Math.floor(dukaBar.time);
    const derivBar = derivMap.get(t);
    if (!derivBar) continue;

    absDiffs.push(Math.abs(dukaBar.close - derivBar.close) / safePip);

    if (
      prevMatchedTime > 0 &&
      t - prevMatchedTime === 900 &&
      prevDukaClose > 0 &&
      prevDerivClose > 0
    ) {
      dukaRets.push((dukaBar.close - prevDukaClose) / prevDukaClose);
      derivRets.push((derivBar.close - prevDerivClose) / prevDerivClose);
    }

    prevMatchedTime = t;
    prevDukaClose = dukaBar.close;
    prevDerivClose = derivBar.close;
  }

  return {
    matchedM15Bars: absDiffs.length,
    medianAbsPriceDiffUnits: computeMedian(absDiffs),
    unitLabel,
    m15ReturnCorrelation: computePearsonCorrelation(dukaRets, derivRets),
  };
}

function loadDerivM15IfExists(derivSymbol: string): Candle[] {
  const path = resolve(DERIV_CACHE_DIR, `${derivSymbol}_M15.json`);
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(parsed?.candles) ? (parsed.candles as Candle[]) : [];
  } catch {
    return [];
  }
}

export function formatDataQualityReport(params: {
  generatedAtIso: string;
  fromDate: string;
  toDate: string;
  overlapEnabled: boolean;
  missingMessages: string[];
  summaries: SymbolDataQualitySummary[];
}): string {
  const { generatedAtIso, fromDate, toDate, overlapEnabled, missingMessages, summaries } = params;
  const lines: string[] = [];

  lines.push('# Stage R2 Dukascopy Historical Data Quality Report');
  lines.push('');
  lines.push(`Generated: ${generatedAtIso}`);
  lines.push(`Primary conversion range (UTC): ${fromDate} to ${toDate}`);
  lines.push(
    `Overlap comparison (${OVERLAP_FROM_DATE} to ${OVERLAP_TO_DATE}): ${overlapEnabled ? 'ENABLED' : 'disabled (pass --overlap to enable)'}`
  );
  lines.push('');

  if (missingMessages.length > 0) {
    lines.push('## Missing / Unresolved Instruments');
    lines.push('');
    for (const msg of missingMessages) {
      lines.push(`- ${msg}`);
    }
    lines.push('');
  }

  lines.push('## 1. Candle Counts, Continuity & Price Sanity');
  lines.push('');
  lines.push(
    '| Symbol | Dukascopy ID | M1 | M5 | M15 | H1 | H4 | D1 | Weekday Gaps > 1h (Max) | Raw Dupes | Zero/Neg Prices | Jumps > 10% (Max) |'
  );
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|');

  for (const s of summaries) {
    const gapLabel =
      s.weekdayGapsOver1h > 0
        ? `${s.weekdayGapsOver1h} (${s.longestWeekdayGapHours.toFixed(1)}h)`
        : '0';
    const jumpLabel = `${s.jumpsOver10Pct} (${s.maxJumpPct.toFixed(2)}%)`;
    lines.push(
      `| ${s.derivSymbol} | ${s.dukaId} | ${s.counts.M1.toLocaleString('en-US')} | ${s.counts.M5.toLocaleString('en-US')} | ${s.counts.M15.toLocaleString('en-US')} | ${s.counts.H1.toLocaleString('en-US')} | ${s.counts.H4.toLocaleString('en-US')} | ${s.counts.D1.toLocaleString('en-US')} | ${gapLabel} | ${s.duplicateTimestampsRaw} | ${s.nonPositivePrices} | ${jumpLabel} |`
    );
  }
  lines.push('');

  lines.push('## 2. Overlap Comparison vs Deriv Cache (M15, Bid vs Deriv Mid/Close)');
  lines.push('');
  lines.push(
    '| Symbol | Matched M15 Bars | Median Abs Price Diff | M15 Return Correlation (Pearson r) | Notes |'
  );
  lines.push('|---|---:|---:|---:|---|');

  for (const s of summaries) {
    if (!s.overlapComparison) {
      lines.push('| ' + s.derivSymbol + ' | 0 | N/A | N/A | Overlap not run |');
      continue;
    }
    const oc = s.overlapComparison;
    const diffStr =
      oc.medianAbsPriceDiffUnits !== null
        ? `${oc.medianAbsPriceDiffUnits.toFixed(2)} ${oc.unitLabel}`
        : 'N/A';
    const corrStr =
      oc.m15ReturnCorrelation !== null ? oc.m15ReturnCorrelation.toFixed(4) : 'N/A';
    lines.push(
      `| ${s.derivSymbol} | ${oc.matchedM15Bars.toLocaleString('en-US')} | ${diffStr} | ${corrStr} | ${oc.note || 'OK'} |`
    );
  }
  lines.push('');

  return lines.join('\n');
}

async function processSingleSymbol(params: {
  instrument: ResolvedDukascopyInstrument;
  primarySlices: UtcMonthSlice[];
  overlapSlices: UtcMonthSlice[];
  options: CliOptions;
}): Promise<{
  spreadSummary: SymbolSpreadSummary;
  qualitySummary: SymbolDataQualitySummary;
}> {
  const { instrument, primarySlices, overlapSlices, options } = params;
  const { dukaId, spec, assetConfig } = instrument;

  const aggregators = {
    M5: new StreamingOhlcAggregator(300),
    M15: new StreamingOhlcAggregator(900),
    H1: new StreamingOhlcAggregator(3600),
    H4: new StreamingOhlcAggregator(14400),
    D1: new StreamingOhlcAggregator(86400),
  };

  const spreadAcc = new StreamingSpreadAccumulator();
  const sanity: PriceSanityTracker = {
    nonPositivePrices: 0,
    jumpsOver10Pct: 0,
    maxJumpPct: 0,
  };

  let m1Count = 0;
  let duplicateTimestampsRaw = 0;
  let weekdayGapsOver1h = 0;
  let longestWeekdayGapHours = 0;
  let prevM1: Candle | null = null;

  for (const slice of primarySlices) {
    const bidRes = await fetchOrLoadMonthlyM1({
      dukaId,
      derivSymbol: spec.derivSymbol,
      slice,
      priceType: 'bid',
      convertOnly: options.convertOnly,
    });

    let askCandles: Candle[] = [];
    try {
      const askRes = await fetchOrLoadMonthlyM1({
        dukaId,
        derivSymbol: spec.derivSymbol,
        slice,
        priceType: 'ask',
        convertOnly: options.convertOnly,
      });
      askCandles = askRes.candles;
    } catch (err: any) {
      console.warn(
        `[WARN] ${dukaId} ${slice.monthKey} ask unavailable (${err?.message || err}); continuing with bid only.`
      );
    }

    duplicateTimestampsRaw += bidRes.duplicateCount;
    spreadAcc.pushMonth(bidRes.candles, askCandles);

    for (const bar of bidRes.candles) {
      m1Count++;
      if (bar.open <= 0 || bar.high <= 0 || bar.low <= 0 || bar.close <= 0) {
        sanity.nonPositivePrices++;
      }
      if (prevM1) {
        if (prevM1.close > 0) {
          const jumpPct = (Math.abs(bar.close - prevM1.close) / prevM1.close) * 100;
          if (jumpPct > sanity.maxJumpPct) sanity.maxJumpPct = jumpPct;
          if (jumpPct > 10) sanity.jumpsOver10Pct++;
        }
        const weekdayGapSec = computeWeekdayGapSeconds(prevM1.time, bar.time);
        if (weekdayGapSec > 3600) {
          weekdayGapsOver1h++;
          const gapHours = weekdayGapSec / 3600;
          if (gapHours > longestWeekdayGapHours) longestWeekdayGapHours = gapHours;
        }
      }

      aggregators.M5.push(bar);
      aggregators.M15.push(bar);
      aggregators.H1.push(bar);
      aggregators.H4.push(bar);
      aggregators.D1.push(bar);
      prevM1 = bar;
    }

    console.log(
      `  [${spec.derivSymbol}] ${slice.monthKey}: ${bidRes.candles.length.toLocaleString('en-US')} M1 bid bars`
    );
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const targetStartSec = Math.floor(new Date(`${options.fromDate}T00:00:00.000Z`).getTime() / 1000);
  const updatedAtIso = new Date().toISOString();

  const counts = {
    M1: m1Count,
    M5: 0,
    M15: 0,
    H1: 0,
    H4: 0,
    D1: 0,
  };

  for (const tfSpec of TARGET_TIMEFRAMES) {
    const candles = aggregators[tfSpec.label].finalize();
    counts[tfSpec.label] = candles.length;
    const outPath = resolve(OUT_DIR, `${spec.derivSymbol}_${tfSpec.label}.json`);
    writeFileSync(
      outPath,
      JSON.stringify({
        symbol: spec.derivSymbol,
        timeframe: tfSpec.label,
        granularitySec: tfSpec.granularitySec,
        complete: candles.length > 0,
        targetStartSec,
        updatedAtIso,
        source: 'dukascopy',
        candles,
      }),
      'utf8'
    );
  }

  // Overlap comparison (ONLY when --overlap is active; stored separately so primary cache stays clean)
  let overlapComparison: SymbolDataQualitySummary['overlapComparison'] = null;
  if (options.overlap && overlapSlices.length > 0) {
    const overlapM15Agg = new StreamingOhlcAggregator(900);
    for (const slice of overlapSlices) {
      const bidRes = await fetchOrLoadMonthlyM1({
        dukaId,
        derivSymbol: spec.derivSymbol,
        slice,
        priceType: 'bid',
        convertOnly: options.convertOnly,
        rawSubdir: 'overlap',
      });
      for (const bar of bidRes.candles) {
        overlapM15Agg.push(bar);
      }
    }
    const dukaOverlapM15 = overlapM15Agg.finalize();
    const derivM15 = loadDerivM15IfExists(spec.derivSymbol);
    const pipSize = assetConfig.pipSize && assetConfig.pipSize > 0 ? assetConfig.pipSize : 0.0001;
    const unitLabel = assetConfig.distanceUnit === 'price' ? 'points' : assetConfig.distanceUnit || 'pips';

    overlapComparison = compareOverlapM15WithDeriv({
      dukaM15: dukaOverlapM15,
      derivM15,
      pipSize,
      unitLabel,
    });
  }

  const spreadSummary = spreadAcc.summarize(assetConfig, dukaId);
  const qualitySummary: SymbolDataQualitySummary = {
    derivSymbol: spec.derivSymbol,
    dukaId,
    counts,
    weekdayGapsOver1h,
    longestWeekdayGapHours,
    duplicateTimestampsRaw,
    nonPositivePrices: sanity.nonPositivePrices,
    jumpsOver10Pct: sanity.jumpsOver10Pct,
    maxJumpPct: sanity.maxJumpPct,
    overlapComparison,
  };

  return { spreadSummary, qualitySummary };
}

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  const primarySlices = buildUtcMonthSlices(options.fromDate, options.toDate);
  const overlapSlices = options.overlap
    ? buildUtcMonthSlices(OVERLAP_FROM_DATE, OVERLAP_TO_DATE)
    : [];

  console.log('============================================================');
  console.log('  STAGE R2: DUKASCOPY M1 DOWNLOAD & STREAMING CONVERTER');
  console.log('============================================================');
  console.log(`Primary range (UTC): ${options.fromDate} -> ${options.toDate} (${primarySlices.length} months)`);
  if (options.overlap) {
    console.log(`Overlap range (UTC): ${OVERLAP_FROM_DATE} -> ${OVERLAP_TO_DATE} (${overlapSlices.length} months, comparison only)`);
  }

  const resolvedList: ResolvedDukascopyInstrument[] = [];
  const missingMessages: string[] = [];

  for (const spec of REQUESTED_INSTRUMENTS) {
    if (
      options.symbolsFilter &&
      !options.symbolsFilter.has(spec.requestedKey.toUpperCase()) &&
      !options.symbolsFilter.has(spec.derivSymbol.toUpperCase())
    ) {
      continue;
    }
    const lookup = resolveInstrumentFromLibrary(spec);
    if (!lookup.resolved) {
      console.warn(`[MISSING] ${lookup.missingMessage}`);
      if (lookup.missingMessage) missingMessages.push(lookup.missingMessage);
      continue;
    }
    console.log(
      `[resolved] ${spec.requestedKey} -> ${lookup.resolved.dukaId} (${lookup.resolved.metaName}) -> ${spec.derivSymbol}`
    );
    resolvedList.push(lookup.resolved);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const spreadsBySymbol: Record<string, SymbolSpreadSummary> = {};
  const qualitySummaries: SymbolDataQualitySummary[] = [];

  for (const inst of resolvedList) {
    console.log(`\nProcessing ${inst.spec.derivSymbol} (${inst.dukaId})...`);
    try {
      const { spreadSummary, qualitySummary } = await processSingleSymbol({
        instrument: inst,
        primarySlices,
        overlapSlices,
        options,
      });
      spreadsBySymbol[inst.spec.derivSymbol] = spreadSummary;
      qualitySummaries.push(qualitySummary);

      // Flush spreads.json incrementally after each symbol
      writeFileSync(
        resolve(OUT_DIR, 'spreads.json'),
        JSON.stringify(
          {
            generatedAtIso: new Date().toISOString(),
            source: 'dukascopy',
            fromDate: options.fromDate,
            toDate: options.toDate,
            symbols: spreadsBySymbol,
          },
          null,
          2
        ),
        'utf8'
      );
    } catch (err: any) {
      const msg = `${inst.spec.derivSymbol} (${inst.dukaId}) failed: ${err?.message || err}`;
      console.error(`[ERROR] ${msg}`);
      missingMessages.push(msg);
    }
  }

  mkdirSync(REPORTS_DIR, { recursive: true });
  const generatedAtIso = new Date().toISOString();
  const dateTag = generatedAtIso.slice(0, 10);
  const reportText = formatDataQualityReport({
    generatedAtIso,
    fromDate: options.fromDate,
    toDate: options.toDate,
    overlapEnabled: options.overlap,
    missingMessages,
    summaries: qualitySummaries,
  });
  const reportPath = resolve(REPORTS_DIR, `data-quality-${dateTag}.md`);
  writeFileSync(reportPath, reportText, 'utf8');

  console.log('\n' + reportText);
  console.log(`Saved quality report: ${reportPath}`);
}

const isEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  main().catch((err) => {
    console.error('[data:duka] Fatal error:', err?.message || err);
    process.exit(1);
  });
}
