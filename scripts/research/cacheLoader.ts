/**
 * scripts/research/cacheLoader.ts — Reads cached real Deriv candles from data/cache/.
 *
 * Rule: Does NOT download more when cache files already exist.
 * Only downloads from Deriv WebSocket when a required cache file is missing (~1 year lookback).
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DERIV_WS_URL,
  DerivHistoryClient,
  MT5_TIMEFRAME_SPECS,
  PAGE_COUNT,
  resolveSpreadCostForAsset,
  selectUniverseFromActiveSymbols,
  type ActiveSymbolRaw,
  type Mt5SymbolHistory,
} from '../backtest-real.ts';
import {
  REQUESTED_INSTRUMENTS,
  type SymbolSpreadSummary,
} from '../data/download-dukascopy.ts';
import { resolveAssetPipSpec } from '../../src/utils/instrumentMeta.ts';
import type { Candle } from '../../src/utils/engines/types.ts';
import type { AssetConfig } from '../../src/types.ts';

const CACHE_DIR = resolve(process.cwd(), 'data/cache');
const DUKA_CACHE_DIR = resolve(process.cwd(), 'data/cache-duka');
const ONE_YEAR_LOOKBACK_SEC = 365 * 86400;

export const DUKA_TEST_START_SEC = Math.floor(Date.UTC(2023, 10, 24, 0, 0, 0) / 1000);
export const DUKA_TEST_END_SEC = Math.floor(Date.UTC(2025, 10, 24, 0, 0, 0) / 1000);

export interface DukaSpreadsFile {
  generatedAtIso: string;
  source: string;
  fromDate: string;
  toDate: string;
  symbols: Record<string, SymbolSpreadSummary>;
}

interface CandleCacheFile {
  symbol: string;
  timeframe: string;
  granularitySec: number;
  complete: boolean;
  targetStartSec: number;
  updatedAtIso: string;
  candles: Candle[];
}

function dedupeAndSortCandles(candles: Candle[]): Candle[] {
  const map = new Map<number, Candle>();
  for (const c of candles) {
    if (
      !c ||
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      continue;
    }
    map.set(Math.floor(c.time), {
      time: Math.floor(c.time),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    });
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

function shortSym(symbol: string): string {
  return symbol.replace(/^frx|^cry/, '');
}

async function loadOrDownloadSymbolCandles(
  getClient: () => DerivHistoryClient,
  symbol: string,
  tfLabel: string,
  granularitySec: number,
  nowSec: number
): Promise<Candle[]> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const cachePath = resolve(CACHE_DIR, `${symbol}_${tfLabel}.json`);

  // Strictly use existing cache file if present and non-empty (do NOT extend/download more)
  if (existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as CandleCacheFile;
      if (Array.isArray(parsed?.candles) && parsed.candles.length > 0) {
        const candles = dedupeAndSortCandles(parsed.candles);
        console.log(
          `[cache] ${shortSym(symbol)} ${tfLabel}: ${candles.length.toLocaleString('en-US')} candles loaded`
        );
        return candles;
      }
    } catch {
      // Fall through to re-download corrupt/missing cache file
    }
  }

  console.log(`[cache-missing] Downloading ~1y ${shortSym(symbol)} ${tfLabel}...`);
  const client = getClient();
  const targetStartSec = nowSec - ONE_YEAR_LOOKBACK_SEC;
  let candles: Candle[] = [];
  let endParam: string | number = 'latest';
  let page = 0;
  let complete = false;

  while (true) {
    const oldestSoFar = candles.length > 0 ? candles[0].time : nowSec;
    if (candles.length > 0 && oldestSoFar <= targetStartSec) {
      complete = true;
      break;
    }

    let resp: any;
    try {
      resp = await client.request({
        ticks_history: symbol,
        style: 'candles',
        granularity: granularitySec,
        count: PAGE_COUNT,
        end: endParam,
        adjust_start_time: 1,
      });
    } catch (err: any) {
      console.warn(
        `[WARN] ${shortSym(symbol)} ${tfLabel} page failed (${err?.message || err}); saving partial cache (${candles.length} candles).`
      );
      break;
    }

    const rawList: any[] = Array.isArray(resp?.candles) ? resp.candles : [];
    if (rawList.length === 0) {
      complete = true;
      break;
    }

    const batch: Candle[] = rawList.map((c) => ({
      time: Number(c.epoch),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
    }));

    const prevOldest = candles.length > 0 ? candles[0].time : Infinity;
    candles = dedupeAndSortCandles([...batch, ...candles]);
    const newOldest = candles.length > 0 ? candles[0].time : Infinity;
    page++;

    if (page % 5 === 0) {
      console.log(
        `  ${shortSym(symbol)} ${tfLabel}: ${candles.length.toLocaleString('en-US')} candles so far`
      );
      writeFileSync(
        cachePath,
        JSON.stringify({
          symbol,
          timeframe: tfLabel,
          granularitySec,
          complete: false,
          targetStartSec,
          updatedAtIso: new Date().toISOString(),
          candles,
        } satisfies CandleCacheFile),
        'utf8'
      );
    }

    if (newOldest >= prevOldest || newOldest <= targetStartSec) {
      complete = newOldest <= targetStartSec || rawList.length < PAGE_COUNT;
      break;
    }
    if (rawList.length < 50 && page > 1) {
      complete = true;
      break;
    }
    endParam = newOldest - 1;
  }

  candles = candles.filter((c) => c.time >= targetStartSec);
  writeFileSync(
    cachePath,
    JSON.stringify({
      symbol,
      timeframe: tfLabel,
      granularitySec,
      complete,
      targetStartSec,
      updatedAtIso: new Date().toISOString(),
      candles,
    } satisfies CandleCacheFile),
    'utf8'
  );
  console.log(
    `[cache-saved] ${shortSym(symbol)} ${tfLabel}: ${candles.length.toLocaleString('en-US')} candles`
  );
  return candles;
}

export async function loadResearchUniverseAndHistories(): Promise<{
  assets: AssetConfig[];
  histories: Map<string, Mt5SymbolHistory>;
  m5RatesMap: Map<string, Candle[]>;
  downloadedAny: boolean;
}> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const activeSymbolsCachePath = resolve(CACHE_DIR, 'active_symbols.json');

  let client: DerivHistoryClient | null = null;
  let downloadedAny = false;
  const getClient = (): DerivHistoryClient => {
    downloadedAny = true;
    if (!client) {
      client = new DerivHistoryClient(DERIV_WS_URL);
    }
    return client;
  };

  try {
    let rawSymbols: ActiveSymbolRaw[] = [];
    if (existsSync(activeSymbolsCachePath)) {
      try {
        const parsed = JSON.parse(readFileSync(activeSymbolsCachePath, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) {
          rawSymbols = parsed as ActiveSymbolRaw[];
        }
      } catch {
        rawSymbols = [];
      }
    }

    if (rawSymbols.length === 0) {
      console.log('[cache-missing] Fetching active_symbols from Deriv WebSocket...');
      const activeResp = await getClient().request({ active_symbols: 'brief' });
      rawSymbols = Array.isArray(activeResp?.active_symbols)
        ? activeResp.active_symbols
        : [];
      if (rawSymbols.length > 0) {
        writeFileSync(activeSymbolsCachePath, JSON.stringify(rawSymbols, null, 2), 'utf8');
      }
    }

    if (rawSymbols.length === 0) {
      throw new Error('Could not load active_symbols from cache or Deriv WebSocket.');
    }

    const { mt5Assets } = selectUniverseFromActiveSymbols(rawSymbols);
    const nowSec = Math.floor(Date.now() / 1000);
    const histories = new Map<string, Mt5SymbolHistory>();
    const m5RatesMap = new Map<string, Candle[]>();

    for (const asset of mt5Assets) {
      const D1 = await loadOrDownloadSymbolCandles(getClient, asset.symbol, 'D1', 86400, nowSec);
      const H4 = await loadOrDownloadSymbolCandles(getClient, asset.symbol, 'H4', 14400, nowSec);
      const H1 = await loadOrDownloadSymbolCandles(getClient, asset.symbol, 'H1', 3600, nowSec);
      const M15 = await loadOrDownloadSymbolCandles(getClient, asset.symbol, 'M15', 900, nowSec);
      const M5 = await loadOrDownloadSymbolCandles(getClient, asset.symbol, 'M5', 300, nowSec);
      histories.set(asset.symbol, { asset, D1, H4, H1, M15, M5 });
      if (asset.type === 'FOREX') {
        m5RatesMap.set(asset.symbol, M5);
      }
    }

    return { assets: mt5Assets, histories, m5RatesMap, downloadedAny };
  } finally {
    if (client) {
      (client as DerivHistoryClient).close();
    }
  }
}

function buildAssetConfigForDukaSymbol(symbol: string): AssetConfig {
  const known = REQUESTED_INSTRUMENTS.find((item) => item.derivSymbol === symbol);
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

  let inferredType: AssetConfig['type'] = 'INDEX';
  if (symbol === 'frxXAUUSD' || symbol === 'frxXAGUSD') inferredType = 'COMMODITY';
  else if (symbol.startsWith('frx')) inferredType = 'FOREX';
  else if (symbol.startsWith('cry')) inferredType = 'CRYPTO';

  const pipSpec = resolveAssetPipSpec({
    symbol,
    name: symbol,
    type: inferredType,
  });
  return {
    symbol,
    name: symbol,
    type: inferredType,
    decimals: pipSpec.decimals,
    pipSize: pipSpec.pipSize,
    tickSize: pipSpec.tickSize,
    distanceUnit: pipSpec.distanceUnit,
  };
}

function readDukaTimeframeCandles(
  dukaDir: string,
  symbol: string,
  tfLabel: string,
  granularitySec: number,
  startSec: number,
  endSec: number
): Candle[] {
  const filePath = resolve(dukaDir, `${symbol}_${tfLabel}.json`);
  if (!existsSync(filePath)) return [];
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as CandleCacheFile;
  if (!Array.isArray(parsed?.candles)) return [];
  // Strictly clamp to [startSec, endSec) so overlap (2025-11-24+) and locked R1 (2026-09-12+) are NEVER read
  return dedupeAndSortCandles(parsed.candles).filter(
    (c) => c.time >= startSec && c.time + granularitySec <= endSec
  );
}

export async function loadDukascopyResearchUniverseAndHistories(options?: {
  dukaDir?: string;
  startSec?: number;
  endSec?: number;
}): Promise<{
  assets: AssetConfig[];
  histories: Map<string, Mt5SymbolHistory>;
  m5RatesMap: Map<string, Candle[]>;
  spreadsFile: DukaSpreadsFile;
}> {
  const dukaDir = options?.dukaDir ? resolve(options.dukaDir) : DUKA_CACHE_DIR;
  const startSec = options?.startSec ?? DUKA_TEST_START_SEC;
  const endSec = options?.endSec ?? DUKA_TEST_END_SEC;

  if (!existsSync(dukaDir)) {
    throw new Error(
      `Dukascopy cache directory not found at ${dukaDir}. Run "npm run data:duka" first.`
    );
  }

  const spreadsPath = resolve(dukaDir, 'spreads.json');
  if (!existsSync(spreadsPath)) {
    throw new Error(
      `Missing measured hourly spread file at ${spreadsPath}. Run "npm run data:duka" first.`
    );
  }
  const spreadsFile = JSON.parse(readFileSync(spreadsPath, 'utf8')) as DukaSpreadsFile;
  if (!spreadsFile || typeof spreadsFile.symbols !== 'object') {
    throw new Error(`Invalid spreads.json structure at ${spreadsPath}.`);
  }

  // Discover symbols present in data/cache-duka in canonical order
  const files = readdirSync(dukaDir);
  const discovered = new Set<string>();
  for (const fname of files) {
    const m = fname.match(/^(.+)_(D1|H4|H1|M15|M5)\.json$/);
    if (m) discovered.add(m[1]);
  }

  const orderedSymbols: string[] = [];
  for (const item of REQUESTED_INSTRUMENTS) {
    if (discovered.has(item.derivSymbol)) {
      orderedSymbols.push(item.derivSymbol);
    }
  }
  for (const sym of Array.from(discovered).sort()) {
    if (!orderedSymbols.includes(sym)) orderedSymbols.push(sym);
  }

  if (orderedSymbols.length === 0) {
    throw new Error(`No Dukascopy candle files (*_H1.json, etc.) found in ${dukaDir}.`);
  }

  const assets: AssetConfig[] = [];
  const histories = new Map<string, Mt5SymbolHistory>();
  const m5RatesMap = new Map<string, Candle[]>();

  for (const symbol of orderedSymbols) {
    const asset = buildAssetConfigForDukaSymbol(symbol);
    const D1 = readDukaTimeframeCandles(dukaDir, symbol, 'D1', 86400, startSec, endSec);
    const H4 = readDukaTimeframeCandles(dukaDir, symbol, 'H4', 14400, startSec, endSec);
    const H1 = readDukaTimeframeCandles(dukaDir, symbol, 'H1', 3600, startSec, endSec);
    const M15 = readDukaTimeframeCandles(dukaDir, symbol, 'M15', 900, startSec, endSec);
    const M5 = readDukaTimeframeCandles(dukaDir, symbol, 'M5', 300, startSec, endSec);

    if (D1.length === 0 || H1.length === 0 || M5.length === 0) {
      console.warn(`[cache-duka] Skipping ${symbol}: insufficient candles inside test range.`);
      continue;
    }

    console.log(
      `[cache-duka] ${shortSym(symbol)}: D1=${D1.length}, H4=${H4.length}, H1=${H1.length}, M15=${M15.length}, M5=${M5.length}`
    );
    assets.push(asset);
    histories.set(symbol, { asset, D1, H4, H1, M15, M5 });
    if (asset.type === 'FOREX') {
      m5RatesMap.set(symbol, M5);
    }
  }

  if (assets.length === 0) {
    throw new Error(
      `No symbols in ${dukaDir} had candles inside [${new Date(startSec * 1000).toISOString().slice(0, 10)}, ${new Date(endSec * 1000).toISOString().slice(0, 10)}).`
    );
  }

  return { assets, histories, m5RatesMap, spreadsFile };
}

export function createDukaSpreadResolver(
  spreadsFile: DukaSpreadsFile,
  spreadMultiplier = 1.0
): (asset: AssetConfig, entryTimeSec: number) => number {
  if (!(spreadMultiplier > 0 && Number.isFinite(spreadMultiplier))) {
    throw new Error(`Invalid spreadMultiplier: ${spreadMultiplier}`);
  }
  return (asset: AssetConfig, entryTimeSec: number): number => {
    const symSpreads = spreadsFile.symbols?.[asset.symbol];
    if (symSpreads) {
      const hourUtc = new Date(entryTimeSec * 1000).getUTCHours();
      const bucket =
        symSpreads.hourlyUtc?.find((b) => b.hourUtc === hourUtc) ??
        symSpreads.hourlyUtc?.[hourUtc];
      if (
        bucket &&
        typeof bucket.avgSpreadPrice === 'number' &&
        Number.isFinite(bucket.avgSpreadPrice) &&
        bucket.avgSpreadPrice >= 0
      ) {
        return bucket.avgSpreadPrice * spreadMultiplier;
      }
      if (
        typeof symSpreads.overallAvgSpreadPrice === 'number' &&
        Number.isFinite(symSpreads.overallAvgSpreadPrice) &&
        symSpreads.overallAvgSpreadPrice >= 0
      ) {
        return symSpreads.overallAvgSpreadPrice * spreadMultiplier;
      }
    }
    return resolveSpreadCostForAsset(asset).spreadPrice * spreadMultiplier;
  };
}

export { MT5_TIMEFRAME_SPECS };
