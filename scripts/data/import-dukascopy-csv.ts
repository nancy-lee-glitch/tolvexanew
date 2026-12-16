/**
 * scripts/data/import-dukascopy-csv.ts — Stage K3 Local Dukascopy M5/M15/H1 CSV Importer
 *
 * Reads CSV files from a folder for timeframes M5, M15, and H1
 * (columns: timestamp,open,high,low,close,volume; timestamps in ms UTC),
 * strictly validates each file, writes `data/cache-duka-long/{SYMBOL}_{TF}.json`
 * for M5, M15, H1, plus aggregated H4 and D1 JSON caches, writes `spreads.json`,
 * and outputs `reports/data-quality-duka-long.md`.
 *
 * Usage:
 *   npm run data:duka-csv
 *   npm run data:duka-csv -- --csv-dir data/dukascopy-csv --out-dir data/cache-duka-long
 */

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AssetConfig } from '../../src/types.ts';
import type { Candle } from '../../src/utils/engines/types.ts';
import { resolveAssetPipSpec } from '../../src/utils/instrumentMeta.ts';
import { resolveSpreadCostForAsset } from '../backtest-real.ts';
import {
  REQUESTED_INSTRUMENTS,
  StreamingOhlcAggregator,
  StreamingSpreadAccumulator,
  computeWeekdayGapSeconds,
  type SymbolSpreadSummary,
} from './download-dukascopy.ts';

export type CsvInputTimeframe = 'M5' | 'M15' | 'H1';
export type DukaLongCacheTimeframe = 'M5' | 'M15' | 'H1' | 'H4' | 'D1';

export const CSV_TIMEFRAME_SECONDS: Record<CsvInputTimeframe, number> = {
  M5: 300,
  M15: 900,
  H1: 3600,
};

export interface DukaCsvBar extends Candle {
  timeMs?: number;
  volume: number;
  bid?: number;
  ask?: number;
  spreadPrice?: number;
}

export interface DukaLongTimeframeSummary {
  timeframe: CsvInputTimeframe;
  sourceFile: string;
  barCount: number;
  startIso: string;
  endIso: string;
  weekdayGapsOverExpected: number;
  longestWeekdayGapHours: number;
}

export interface DukaLongSymbolReport {
  symbol: string;
  sourceFiles: Partial<Record<CsvInputTimeframe, string>>;
  m5Count: number;
  m15Count: number;
  h1Count: number;
  h4Count: number;
  d1Count: number;
  startIso: string;
  endIso: string;
  weekdayGapsOver1h: number;
  longestWeekdayGapHours: number;
  measuredSpreadSampleCount: number;
  overallAvgSpreadPrice: number | null;
}

export interface ImportDukascopyCsvResult {
  csvDir: string;
  outDir: string;
  reportPath: string;
  spreadsPath: string;
  writtenFiles: string[];
  symbols: DukaLongSymbolReport[];
}

function normalizeAssetFromCleanSymbol(cleanUpper: string): AssetConfig {
  const known = REQUESTED_INSTRUMENTS.find(
    (item) =>
      item.requestedKey.toUpperCase() === cleanUpper ||
      item.derivSymbol.toUpperCase() === cleanUpper ||
      `FRX${item.requestedKey.toUpperCase()}` === cleanUpper ||
      `CRY${item.requestedKey.toUpperCase()}` === cleanUpper
  );

  if (known) {
    const pipSpec = resolveAssetPipSpec({
      symbol: known.derivSymbol,
      name: known.displayName,
      type: known.assetType,
    });
    return {
      symbol: known.derivSymbol,
      name: known.displayName,
      type: known.assetType,
      decimals: pipSpec.decimals,
      pipSize: pipSpec.pipSize,
      tickSize: pipSpec.tickSize,
      distanceUnit: pipSpec.distanceUnit,
    };
  }

  const normalizedSym =
    cleanUpper.startsWith('FRX') || cleanUpper.startsWith('CRY') || cleanUpper.startsWith('OTC_')
      ? cleanUpper.startsWith('FRX')
        ? `frx${cleanUpper.slice(3)}`
        : cleanUpper.startsWith('CRY')
        ? `cry${cleanUpper.slice(3)}`
        : cleanUpper
      : cleanUpper.length === 6
      ? `frx${cleanUpper}`
      : cleanUpper;

  const assetType: AssetConfig['type'] = normalizedSym.startsWith('cry')
    ? 'CRYPTO'
    : normalizedSym.includes('XAU') || normalizedSym.includes('XAG')
    ? 'COMMODITY'
    : normalizedSym.startsWith('OTC_')
    ? 'INDEX'
    : 'FOREX';

  const pipSpec = resolveAssetPipSpec({
    symbol: normalizedSym,
    name: cleanUpper,
    type: assetType,
  });

  return {
    symbol: normalizedSym,
    name: cleanUpper,
    type: assetType,
    decimals: pipSpec.decimals,
    pipSize: pipSpec.pipSize,
    tickSize: pipSpec.tickSize,
    distanceUnit: pipSpec.distanceUnit,
  };
}

function detectTimeframeToken(token: string): CsvInputTimeframe | null {
  const up = token.trim().toUpperCase();
  if (up === 'M5' || up === '5M') return 'M5';
  if (up === 'M15' || up === '15M') return 'M15';
  if (up === 'H1' || up === '1H' || up === '60M') return 'H1';
  return null;
}

export function resolveSymbolAndTimeframeFromPath(filePathOrName: string): {
  asset: AssetConfig;
  timeframe: CsvInputTimeframe;
} {
  const base = basename(filePathOrName).replace(/\.[^.]+$/, '');
  const parts = base.split(/[_-]+/).filter(Boolean);

  let timeframe: CsvInputTimeframe | null = null;
  const remainingParts: string[] = [];

  for (const part of parts) {
    const tfMatch = detectTimeframeToken(part);
    if (tfMatch && timeframe === null) {
      timeframe = tfMatch;
      continue;
    }
    remainingParts.push(part);
  }

  // Fallback: check parent folder name (e.g. data/dukascopy-csv/M5/EURUSD.csv)
  if (!timeframe) {
    const parentName = basename(dirname(filePathOrName));
    const parentTf = detectTimeframeToken(parentName);
    if (parentTf) timeframe = parentTf;
  }

  if (!timeframe) {
    throw new Error(
      `Cannot determine timeframe (M5, M15, or H1) from CSV file "${filePathOrName}". Name files like SYMBOL_M5.csv, SYMBOL_M15.csv, or SYMBOL_H1.csv.`
    );
  }

  const rawSym = remainingParts.join('_')
    .replace(/[_-]?(dukascopy|duka|20\d{2}.*|hist.*)$/i, '')
    .replace(/[^a-zA-Z0-9_]/g, '')
    .toUpperCase();

  if (!rawSym) {
    throw new Error(`Cannot extract symbol name from CSV file "${filePathOrName}".`);
  }

  return {
    asset: normalizeAssetFromCleanSymbol(rawSym),
    timeframe,
  };
}

export function resolveSymbolFromFilename(filename: string): AssetConfig {
  const base = basename(filename).replace(/\.[^.]+$/, '');
  const cleanUpper = base
    .replace(/[_-]?(m5|5m|m15|15m|h1|1h|60m|m1|1m|dukascopy|duka|20\d{2}.*|hist.*)$/i, '')
    .replace(/[^a-zA-Z0-9_]/g, '')
    .toUpperCase();
  return normalizeAssetFromCleanSymbol(cleanUpper);
}

/**
 * Parses CSV timestamp strictly expecting ms UTC (numeric epoch in milliseconds >= 1e11,
 * or explicit UTC ISO string), converting to epoch seconds for Candle compatibility.
 */
export function parseCsvTimestampMs(raw: string): { timeMs: number; timeSec: number } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Empty timestamp field');
  }

  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) {
      throw new Error(`Invalid numeric timestamp "${trimmed}"`);
    }
    if (num < 1e11) {
      throw new Error(
        `Timestamp "${trimmed}" appears to be in seconds rather than ms UTC (expected milliseconds >= 100000000000).`
      );
    }
    const timeMs = Math.floor(num);
    return { timeMs, timeSec: Math.floor(timeMs / 1000) };
  }

  const normalized = trimmed.includes('T')
    ? trimmed
    : trimmed.replace(/\./g, '-').replace(' ', 'T') + (trimmed.endsWith('Z') ? '' : 'Z');
  const parsedMs = Date.parse(normalized);
  if (!Number.isFinite(parsedMs) || parsedMs <= 0) {
    throw new Error(`Unparseable timestamp "${trimmed}"`);
  }
  const timeMs = Math.floor(parsedMs);
  return { timeMs, timeSec: Math.floor(timeMs / 1000) };
}

export function validateDukaBars(
  bars: DukaCsvBar[],
  symbolLabel = 'UNKNOWN',
  expectedTimeframe?: CsvInputTimeframe
): void {
  if (bars.length === 0) {
    throw new Error(`[${symbolLabel}] CSV contains zero data rows.`);
  }

  const minStepSec = expectedTimeframe ? CSV_TIMEFRAME_SECONDS[expectedTimeframe] : 1;
  let prevTime = -Infinity;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const rowNum = i + 1;

    if (!Number.isFinite(b.time) || b.time <= 0) {
      throw new Error(`[${symbolLabel}] Bar #${rowNum} has non-positive or invalid timestamp (${b.time}).`);
    }
    if (b.time === prevTime) {
      throw new Error(
        `[${symbolLabel}] Duplicate timestamp at bar #${rowNum} (epoch ${b.time} / ${new Date(b.time * 1000).toISOString()}).`
      );
    }
    if (b.time < prevTime) {
      throw new Error(
        `[${symbolLabel}] Non-ascending timestamp at bar #${rowNum} (${b.time} < previous ${prevTime}).`
      );
    }
    if (expectedTimeframe && i > 0 && b.time - prevTime < minStepSec) {
      throw new Error(
        `[${symbolLabel}] Bar step ${b.time - prevTime}s at row #${rowNum} is smaller than expected ${expectedTimeframe} (${minStepSec}s).`
      );
    }

    if (
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.open <= 0 ||
      b.high <= 0 ||
      b.low <= 0 ||
      b.close <= 0
    ) {
      throw new Error(
        `[${symbolLabel}] Non-positive or non-finite OHLC price at bar #${rowNum} (${new Date(b.time * 1000).toISOString()}).`
      );
    }

    if (!Number.isFinite(b.volume) || b.volume < 0) {
      throw new Error(
        `[${symbolLabel}] Invalid volume (${b.volume}) at bar #${rowNum} (${new Date(b.time * 1000).toISOString()}).`
      );
    }

    const maxOc = Math.max(b.open, b.close);
    const minOc = Math.min(b.open, b.close);
    if (b.high < maxOc - 1e-12 || b.low > minOc + 1e-12 || b.high < b.low) {
      throw new Error(
        `[${symbolLabel}] Inconsistent OHLC bounds at bar #${rowNum} (O=${b.open}, H=${b.high}, L=${b.low}, C=${b.close}).`
      );
    }

    prevTime = b.time;
  }
}

export function parseDukascopyCsvText(
  csvText: string,
  symbolLabel = 'CSV',
  expectedTimeframe?: CsvInputTimeframe
): DukaCsvBar[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    throw new Error(`[${symbolLabel}] Empty CSV file.`);
  }

  const firstCols = lines[0].split(',').map((c) => c.trim().toLowerCase());
  const hasHeader =
    firstCols.includes('timestamp') ||
    firstCols.includes('time') ||
    firstCols.includes('date') ||
    firstCols.includes('open') ||
    firstCols.includes('volume');

  let timeIdx = 0;
  let openIdx = 1;
  let highIdx = 2;
  let lowIdx = 3;
  let closeIdx = 4;
  let volumeIdx = 5;
  let bidIdx = -1;
  let askIdx = -1;
  let spreadIdx = -1;
  let startRow = 0;

  if (hasHeader) {
    startRow = 1;
    timeIdx = firstCols.findIndex((h) => h === 'timestamp' || h === 'time' || h === 'date' || h === 'utc');
    openIdx = firstCols.indexOf('open');
    highIdx = firstCols.indexOf('high');
    lowIdx = firstCols.indexOf('low');
    closeIdx = firstCols.indexOf('close');
    volumeIdx = firstCols.indexOf('volume');
    bidIdx = firstCols.indexOf('bid');
    askIdx = firstCols.indexOf('ask');
    spreadIdx = firstCols.indexOf('spread');

    if (timeIdx < 0 || openIdx < 0 || highIdx < 0 || lowIdx < 0 || closeIdx < 0 || volumeIdx < 0) {
      throw new Error(
        `[${symbolLabel}] CSV header must contain timestamp,open,high,low,close,volume columns (found: ${lines[0]}).`
      );
    }
  }

  const bars: DukaCsvBar[] = [];
  for (let i = startRow; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const minNeeded = Math.max(timeIdx, openIdx, highIdx, lowIdx, closeIdx, volumeIdx) + 1;
    if (cols.length < minNeeded) {
      throw new Error(`[${symbolLabel}] Row ${i + 1} has fewer columns (${cols.length}) than required (${minNeeded}).`);
    }

    const { timeMs, timeSec } = parseCsvTimestampMs(cols[timeIdx]);
    const open = Number(cols[openIdx]);
    const high = Number(cols[highIdx]);
    const low = Number(cols[lowIdx]);
    const close = Number(cols[closeIdx]);
    const volumeRaw = cols[volumeIdx];
    if (volumeRaw === '') {
      throw new Error(`[${symbolLabel}] Row ${i + 1} has empty volume field.`);
    }
    const volume = Number(volumeRaw);

    const bar: DukaCsvBar = { time: timeSec, timeMs, open, high, low, close, volume };

    if (bidIdx >= 0 && askIdx >= 0 && cols[bidIdx] !== '' && cols[askIdx] !== '') {
      const bid = Number(cols[bidIdx]);
      const ask = Number(cols[askIdx]);
      if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask >= bid) {
        bar.bid = bid;
        bar.ask = ask;
        bar.spreadPrice = ask - bid;
      }
    } else if (spreadIdx >= 0 && cols[spreadIdx] !== undefined && cols[spreadIdx] !== '') {
      const sp = Number(cols[spreadIdx]);
      if (Number.isFinite(sp) && sp >= 0) {
        bar.spreadPrice = sp;
      }
    }

    bars.push(bar);
  }

  validateDukaBars(bars, symbolLabel, expectedTimeframe);
  return bars;
}

export function aggregateHigherCandles(
  bars: Candle[],
  timeframe: 'H1' | 'H4' | 'D1'
): Candle[] {
  const granularitySec = timeframe === 'H1' ? 3600 : timeframe === 'H4' ? 14400 : 86400;
  const agg = new StreamingOhlcAggregator(granularitySec);
  for (const bar of bars) {
    agg.push({
      time: bar.time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
    });
  }
  return agg.finalize();
}

function summarizeSpreadFromBars(
  asset: AssetConfig,
  bars: DukaCsvBar[]
): SymbolSpreadSummary {
  const pipSize = asset.pipSize && asset.pipSize > 0 ? asset.pipSize : 0.0001;
  const unit = asset.distanceUnit === 'price' ? 'points' : asset.distanceUnit || 'pips';

  const acc = new StreamingSpreadAccumulator();
  const bidCandles: Candle[] = [];
  const askCandles: Candle[] = [];

  for (const b of bars) {
    if (typeof b.bid === 'number' && typeof b.ask === 'number') {
      bidCandles.push({ time: b.time, open: b.bid, high: b.bid, low: b.bid, close: b.bid });
      askCandles.push({ time: b.time, open: b.ask, high: b.ask, low: b.ask, close: b.ask });
    } else if (typeof b.spreadPrice === 'number' && b.spreadPrice >= 0) {
      bidCandles.push({ time: b.time, open: b.close, high: b.close, low: b.close, close: b.close });
      const askC = b.close + b.spreadPrice;
      askCandles.push({ time: b.time, open: askC, high: askC, low: askC, close: askC });
    }
  }

  if (bidCandles.length > 0) {
    acc.pushMonth(bidCandles, askCandles);
    return acc.summarize(asset, asset.symbol.toLowerCase());
  }

  const fallback = resolveSpreadCostForAsset(asset);
  return {
    symbol: asset.symbol,
    dukascopyId: asset.symbol.toLowerCase(),
    pipSize,
    unit,
    overallAvgSpreadPrice: Number(fallback.spreadPrice.toFixed(8)),
    overallAvgSpreadUnits: Number((fallback.spreadPrice / pipSize).toFixed(2)),
    sampleCount: 0,
    hourlyUtc: Array.from({ length: 24 }, (_, hourUtc) => ({
      hourUtc,
      avgSpreadPrice: Number(fallback.spreadPrice.toFixed(8)),
      avgSpreadUnits: Number((fallback.spreadPrice / pipSize).toFixed(2)),
      sampleCount: 0,
    })),
  };
}

export function formatDukaLongGapReport(
  generatedAtIso: string,
  csvDir: string,
  outDir: string,
  reports: DukaLongSymbolReport[]
): string {
  const lines: string[] = [];
  lines.push('# Stage K3 Dukascopy Long-History CSV Import & Gap Report');
  lines.push('');
  lines.push(`Generated: ${generatedAtIso}`);
  lines.push(`Source CSV folder: \`${csvDir}\``);
  lines.push(`Output JSON cache: \`${outDir}\``);
  lines.push('');

  if (reports.length === 0) {
    lines.push('No CSV files were found to import.');
    lines.push('');
    return lines.join('\n');
  }

  lines.push('| Symbol | Date Range (UTC) | M5 | M15 | H1 | H4 (agg) | D1 (agg) | Weekday Gaps > 1h | Longest Gap (h) | Measured Spread Samples |');
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of reports) {
    lines.push(
      `| ${r.symbol} | ${r.startIso.slice(0, 10)}..${r.endIso.slice(0, 10)} | ${r.m5Count.toLocaleString('en-US')} | ${r.m15Count.toLocaleString('en-US')} | ${r.h1Count.toLocaleString('en-US')} | ${r.h4Count.toLocaleString('en-US')} | ${r.d1Count.toLocaleString('en-US')} | ${r.weekdayGapsOver1h} | ${r.longestWeekdayGapHours.toFixed(1)}h | ${r.measuredSpreadSampleCount.toLocaleString('en-US')} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

function collectCsvPaths(dir: string): string[] {
  const results: string[] = [];
  const entries = readdirSync(dir).sort();
  for (const entry of entries) {
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      const subEntries = readdirSync(full).sort();
      for (const sub of subEntries) {
        const subFull = resolve(full, sub);
        if (statSync(subFull).isFile() && sub.toLowerCase().endsWith('.csv')) {
          results.push(subFull);
        }
      }
    } else if (st.isFile() && entry.toLowerCase().endsWith('.csv')) {
      results.push(full);
    }
  }
  return results;
}

export async function importDukascopyCsvFolder(options?: {
  csvDir?: string;
  outDir?: string;
  reportsDir?: string;
}): Promise<ImportDukascopyCsvResult> {
  const csvDir = resolve(options?.csvDir ?? resolve(process.cwd(), 'data/dukascopy-csv'));
  const outDir = resolve(options?.outDir ?? resolve(process.cwd(), 'data/cache-duka-long'));
  const reportsDir = resolve(options?.reportsDir ?? resolve(process.cwd(), 'reports'));

  if (!existsSync(csvDir)) {
    throw new Error(`Dukascopy CSV folder does not exist: ${csvDir}`);
  }

  const csvFiles = collectCsvPaths(csvDir);
  if (csvFiles.length === 0) {
    throw new Error(`No .csv files found in ${csvDir}`);
  }

  mkdirSync(outDir, { recursive: true });
  mkdirSync(reportsDir, { recursive: true });

  const grouped = new Map<
    string,
    {
      asset: AssetConfig;
      tfs: Partial<Record<CsvInputTimeframe, { relPath: string; bars: DukaCsvBar[] }>>;
    }
  >();

  for (const fullPath of csvFiles) {
    const relPath = relative(csvDir, fullPath);
    const { asset, timeframe } = resolveSymbolAndTimeframeFromPath(fullPath);
    const csvText = readFileSync(fullPath, 'utf8');
    const bars = parseDukascopyCsvText(csvText, `${asset.symbol}_${timeframe}`, timeframe);

    const existing = grouped.get(asset.symbol) ?? { asset, tfs: {} };
    if (existing.tfs[timeframe]) {
      throw new Error(
        `Duplicate CSV input for ${asset.symbol} ${timeframe}: "${existing.tfs[timeframe]!.relPath}" and "${relPath}".`
      );
    }
    existing.tfs[timeframe] = { relPath, bars };
    grouped.set(asset.symbol, existing);
  }

  const updatedAtIso = new Date().toISOString();
  const spreadsBySymbol: Record<string, SymbolSpreadSummary> = {};
  const symbolReports: DukaLongSymbolReport[] = [];
  const writtenFiles: string[] = [];

  for (const symbolKey of Array.from(grouped.keys()).sort()) {
    const entry = grouped.get(symbolKey)!;
    const { asset, tfs } = entry;

    const toOutputCandles = (bars: DukaCsvBar[]): Candle[] =>
      bars.map((b) => ({
        time: b.time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }));

    const writeTfJson = (
      tf: DukaLongCacheTimeframe,
      granSec: number,
      candles: Candle[],
      sourceKind: 'dukascopy_csv' | 'dukascopy_csv_aggregated'
    ) => {
      const targetPath = resolve(outDir, `${asset.symbol}_${tf}.json`);
      const targetStartSec = candles[0]?.time ?? 0;
      writeFileSync(
        targetPath,
        JSON.stringify({
          symbol: asset.symbol,
          timeframe: tf,
          granularitySec: granSec,
          complete: candles.length > 0,
          targetStartSec,
          updatedAtIso,
          source: sourceKind,
          candles,
        }),
        'utf8'
      );
      writtenFiles.push(targetPath);
    };

    const m5Candles = tfs.M5 ? toOutputCandles(tfs.M5.bars) : [];
    const m15Candles = tfs.M15 ? toOutputCandles(tfs.M15.bars) : [];
    const h1Candles = tfs.H1 ? toOutputCandles(tfs.H1.bars) : [];

    if (m5Candles.length > 0) writeTfJson('M5', 300, m5Candles, 'dukascopy_csv');
    if (m15Candles.length > 0) writeTfJson('M15', 900, m15Candles, 'dukascopy_csv');
    if (h1Candles.length > 0) writeTfJson('H1', 3600, h1Candles, 'dukascopy_csv');

    // Aggregate H4 and D1 from H1 (falling back to M15 or M5 only when H1 wasn't provided)
    const aggSource = h1Candles.length > 0 ? h1Candles : m15Candles.length > 0 ? m15Candles : m5Candles;
    const h4Candles = aggregateHigherCandles(aggSource, 'H4');
    const d1Candles = aggregateHigherCandles(aggSource, 'D1');
    writeTfJson('H4', 14400, h4Candles, 'dukascopy_csv_aggregated');
    writeTfJson('D1', 86400, d1Candles, 'dukascopy_csv_aggregated');

    // Compute weekday gaps across the primary imported series (prefer H1, then M15, then M5)
    const gapSeries = tfs.H1?.bars ?? tfs.M15?.bars ?? tfs.M5?.bars ?? [];
    let weekdayGapsOver1h = 0;
    let longestWeekdayGapHours = 0;
    for (let i = 1; i < gapSeries.length; i++) {
      const gapSec = computeWeekdayGapSeconds(gapSeries[i - 1].time, gapSeries[i].time);
      if (gapSec > 3600) {
        weekdayGapsOver1h++;
        const gapHours = gapSec / 3600;
        if (gapHours > longestWeekdayGapHours) {
          longestWeekdayGapHours = gapHours;
        }
      }
    }

    const allStartTimes = [m5Candles[0]?.time, m15Candles[0]?.time, h1Candles[0]?.time].filter(
      (v): v is number => typeof v === 'number'
    );
    const allEndTimes = [
      m5Candles[m5Candles.length - 1]?.time,
      m15Candles[m15Candles.length - 1]?.time,
      h1Candles[h1Candles.length - 1]?.time,
    ].filter((v): v is number => typeof v === 'number');

    const minStartSec = Math.min(...allStartTimes);
    const maxEndSec = Math.max(...allEndTimes);

    const spreadBars = tfs.M5?.bars ?? tfs.M15?.bars ?? tfs.H1?.bars ?? [];
    const spreadSummary = summarizeSpreadFromBars(asset, spreadBars);
    spreadsBySymbol[asset.symbol] = spreadSummary;

    symbolReports.push({
      symbol: asset.symbol,
      sourceFiles: {
        ...(tfs.M5 ? { M5: tfs.M5.relPath } : {}),
        ...(tfs.M15 ? { M15: tfs.M15.relPath } : {}),
        ...(tfs.H1 ? { H1: tfs.H1.relPath } : {}),
      },
      m5Count: m5Candles.length,
      m15Count: m15Candles.length,
      h1Count: h1Candles.length,
      h4Count: h4Candles.length,
      d1Count: d1Candles.length,
      startIso: new Date(minStartSec * 1000).toISOString(),
      endIso: new Date(maxEndSec * 1000).toISOString(),
      weekdayGapsOver1h,
      longestWeekdayGapHours,
      measuredSpreadSampleCount: spreadSummary.sampleCount,
      overallAvgSpreadPrice: spreadSummary.overallAvgSpreadPrice,
    });
  }

  const minStart = symbolReports.map((r) => r.startIso.slice(0, 10)).sort()[0] || '2005-01-01';
  const maxEnd = symbolReports.map((r) => r.endIso.slice(0, 10)).sort().slice(-1)[0] || '2025-12-31';

  const spreadsPath = resolve(outDir, 'spreads.json');
  writeFileSync(
    spreadsPath,
    JSON.stringify(
      {
        generatedAtIso: updatedAtIso,
        source: 'dukascopy_csv',
        fromDate: minStart,
        toDate: maxEnd,
        symbols: spreadsBySymbol,
      },
      null,
      2
    ),
    'utf8'
  );

  const reportPath = resolve(reportsDir, 'data-quality-duka-long.md');
  const reportText = formatDukaLongGapReport(updatedAtIso, csvDir, outDir, symbolReports);
  writeFileSync(reportPath, reportText, 'utf8');

  return {
    csvDir,
    outDir,
    reportPath,
    spreadsPath,
    writtenFiles,
    symbols: symbolReports,
  };
}

export function parseImporterCliArgs(argv: string[]): {
  csvDir?: string;
  outDir?: string;
  reportsDir?: string;
} {
  const opts: { csvDir?: string; outDir?: string; reportsDir?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--csv-dir' && argv[i + 1]) opts.csvDir = argv[++i];
    else if (arg.startsWith('--csv-dir=')) opts.csvDir = arg.slice('--csv-dir='.length);
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length);
    else if (arg === '--reports-dir' && argv[i + 1]) opts.reportsDir = argv[++i];
    else if (arg.startsWith('--reports-dir=')) opts.reportsDir = arg.slice('--reports-dir='.length);
  }
  return opts;
}

const isEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  importDukascopyCsvFolder(parseImporterCliArgs(process.argv.slice(2)))
    .then((res) => {
      console.log(
        `[data:duka-csv] Imported ${res.symbols.length} symbol(s) (${res.writtenFiles.length} TF files) into ${res.outDir}. Gap report: ${res.reportPath}`
      );
    })
    .catch((err) => {
      console.error('[data:duka-csv] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
