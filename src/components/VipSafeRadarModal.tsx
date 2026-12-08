import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import type { AssetConfig, FeedHealthStatus } from '../types.ts';
import { ASSETS } from './LiveTicker.tsx';
import {
  getRegisteredAssets,
  subscribeAssetRegistry,
} from '../services/assetRegistry.ts';
import { getOrFetchCandles } from '../services/candleStore.ts';
import { fetchUpcomingMarketEvents } from '../utils/supabaseClient.ts';
import { getConditionsConfig } from '../utils/siteConfigManager.ts';
import { useFocusTrap } from '../utils/useFocusTrap.ts';
import type { ConditionsConfig, ConditionsUserState } from '../utils/conditions.ts';
import {
  MARKET_RADAR_DISCLAIMER,
  formatRadarPrice,
  loadMarketRadarSnapshot,
  selectCuratedRadarAssets,
  type MarketRadarRow,
  type MarketRadarSnapshot,
} from '../utils/marketRadar.ts';

export interface VipSafeRadarModalProps {
  isOpen: boolean;
  onClose: () => void;
  isVIP?: boolean;
  onSelectAsset: (asset: AssetConfig, timeframe?: string) => void;
  conditionsConfig?: Partial<ConditionsConfig>;
  userState?: ConditionsUserState;
  feedStatus?: FeedHealthStatus | string;
  onOpenUpgrade?: () => void;
  onUpgradeVip?: () => void;
  /** Optional snapshot injection for deterministic testing */
  initialSnapshot?: MarketRadarSnapshot | null;
  /** Optional loading override for deterministic testing */
  initialLoading?: boolean;
}

type CategoryFilter = 'ALL' | 'FOREX' | 'CRYPTO' | 'COMMODITY' | 'INDEX' | 'STOCK';

function getTrafficLightClasses(light: MarketRadarRow['trafficLight']): {
  dot: string;
  badge: string;
  border: string;
} {
  if (light === 'green') {
    return {
      dot: 'bg-emerald-400',
      badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
      border: 'border-emerald-500/40 bg-emerald-950/15',
    };
  }
  if (light === 'amber') {
    return {
      dot: 'bg-amber-400',
      badge: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      border: 'border-amber-500/35 bg-amber-950/15',
    };
  }
  if (light === 'red') {
    return {
      dot: 'bg-rose-500',
      badge: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
      border: 'border-rose-500/35 bg-rose-950/15',
    };
  }
  return {
    dot: 'bg-slate-500',
    badge: 'bg-slate-800 text-slate-300 border-slate-700',
    border: 'border-slate-800 bg-slate-950',
  };
}

export function VipSafeRadarModal({
  isOpen,
  onClose,
  onSelectAsset,
  conditionsConfig,
  userState,
  feedStatus = 'LIVE',
  initialSnapshot = null,
  initialLoading,
}: VipSafeRadarModalProps) {
  const [registryAssets, setRegistryAssets] = useState<AssetConfig[]>(() => {
    const reg = getRegisteredAssets();
    return reg.length > 0 ? reg : ASSETS;
  });
  const [snapshot, setSnapshot] = useState<MarketRadarSnapshot | null>(initialSnapshot);
  const [isLoading, setIsLoading] = useState<boolean>(
    typeof initialLoading === 'boolean' ? initialLoading : initialSnapshot === null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const radarDialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(isOpen, radarDialogRef, onClose);

  useEffect(() => {
    if (!isOpen) return;
    const unsub = subscribeAssetRegistry((next) => {
      if (Array.isArray(next) && next.length > 0) {
        setRegistryAssets(next);
      }
    });
    return () => unsub();
  }, [isOpen]);

  const runScan = useCallback(
    async (forceRefresh = false) => {
      setIsLoading(true);
      setErrorMsg(null);
      try {
        const sourceAssets = registryAssets.length > 0 ? registryAssets : ASSETS;
        const resolvedConfig = conditionsConfig ?? getConditionsConfig();
        const result = await loadMarketRadarSnapshot({
          assets: sourceAssets,
          conditionsConfig: resolvedConfig,
          userState,
          feedStatus,
          forceRefresh,
          fetchCandles: (symbol, tf, count) => getOrFetchCandles(symbol, tf, count),
          fetchEvents: () => fetchUpcomingMarketEvents(24).catch(() => []),
        });
        setSnapshot(result);
      } catch (err: any) {
        setErrorMsg(err?.message || 'Unable to load Market Radar data right now.');
      } finally {
        setIsLoading(false);
      }
    },
    [registryAssets, conditionsConfig, userState, feedStatus]
  );

  useEffect(() => {
    if (!isOpen || initialSnapshot !== null) return;
    void runScan(false);
  }, [isOpen, initialSnapshot, runScan]);

  const curatedFallbackRows = useMemo<MarketRadarRow[]>(() => {
    if (!isOpen) return [];
    const curated = selectCuratedRadarAssets(
      registryAssets.length > 0 ? registryAssets : ASSETS
    );
    return curated.map((asset) => ({
      symbol: asset.symbol,
      name: asset.name || asset.symbol,
      type: asset.type,
      decimals: Number.isInteger(asset.decimals) ? asset.decimals : 2,
      status: 'no_data',
      referencePrice: null,
      conditionLevel: 'NOT_ADVISED',
      conditionLabel: 'Poor',
      trafficLight: 'slate',
      score: 0,
      maxScore: 7,
      scoreBreakdown: {
        conditionsPoints: 0,
        volatilityNormalPoints: 0,
        busierHourPoints: 0,
        noNewsPoints: 0,
        trendAgreePoints: 0,
      },
      reasons: ['Loading'],
      atrPercentile30d: null,
      trendD1: 'Neutral',
      trendH4: 'Neutral',
      trendH1: 'Neutral',
      isBusierHour: false,
      hasHighNewsWithin60m: false,
      marketContext: null,
      asset,
    }));
  }, [isOpen, registryAssets]);

  const activeRows = snapshot ? snapshot.rows : isLoading ? curatedFallbackRows : [];

  const filteredRows = useMemo(() => {
    if (!isOpen) return [];
    const q = searchQuery.trim().toLowerCase();
    return activeRows.filter((row) => {
      if (selectedCategory !== 'ALL' && row.type !== selectedCategory) return false;
      if (q) {
        return (
          row.name.toLowerCase().includes(q) || row.symbol.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [isOpen, activeRows, selectedCategory, searchQuery]);

  const topThreeCards = useMemo(() => {
    if (!isOpen || !snapshot) return [];
    return snapshot.topThree;
  }, [isOpen, snapshot]);

  const topPickRow = useMemo(() => {
    if (!isOpen) return null;
    if (topThreeCards.length > 0) return topThreeCards[0];
    return activeRows.find((r) => r.status === 'ready') ?? null;
  }, [isOpen, topThreeCards, activeRows]);

  if (!isOpen) return null;

  const handlePickForMe = () => {
    if (!topPickRow) return;
    onSelectAsset(topPickRow.asset);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="market-radar-title"
      data-testid="market-radar-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-4 bg-slate-950/90 backdrop-blur-md animate-in fade-in duration-200"
    >
      <div
        ref={radarDialogRef}
        tabIndex={-1}
        className="bg-slate-900 border-0 sm:border sm:border-slate-800 rounded-none sm:rounded-3xl w-full max-w-5xl h-full sm:h-auto sm:max-h-[92vh] flex flex-col shadow-2xl overflow-hidden focus:outline-none"
      >
        {/* Header */}
        <div className="p-3 sm:p-5 border-b border-slate-800 flex items-center justify-between gap-2 bg-slate-950/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 id="market-radar-title" className="text-sm sm:text-lg font-black font-mono text-white truncate">
                  Market Radar
                </h2>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-emerald-300 border border-emerald-500/30 font-bold">
                  Cleanest conditions right now
                </span>
              </div>
              <p className="text-[11px] text-slate-400 font-mono truncate">
                D1 &amp; H1 condition score (0–7) across up to 20 non-synthetic instruments
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void runScan(true)}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-slate-200 border border-slate-700 font-mono text-xs font-bold transition cursor-pointer"
            >
              {isLoading ? 'Loading...' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-700 transition cursor-pointer"
              title="Close Market Radar"
              aria-label="Close Market Radar"
            >
              <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Always-visible descriptive disclaimer */}
        <div className="px-3 sm:px-5 py-2.5 bg-slate-950 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <p
            data-testid="market-radar-disclaimer"
            className="text-xs font-mono text-slate-200 font-semibold"
          >
            {MARKET_RADAR_DISCLAIMER}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="market-radar-pick-for-me"
              disabled={!topPickRow}
              onClick={handlePickForMe}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 font-mono font-black text-xs transition cursor-pointer"
            >
              {topPickRow ? `Pick for me (${topPickRow.name})` : 'Pick for me'}
            </button>
          </div>
        </div>

        {/* Category & Search Toolbar */}
        <div className="px-3 sm:px-5 py-2.5 bg-slate-950/50 border-b border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Radar market categories"
            className="flex items-center gap-1.5 text-xs font-mono overflow-x-auto py-0.5 shrink-0"
          >
            {(
              [
                { id: 'ALL', label: 'All' },
                { id: 'FOREX', label: 'Forex' },
                { id: 'CRYPTO', label: 'Crypto' },
                { id: 'COMMODITY', label: 'Commodities' },
                { id: 'INDEX', label: 'Indices' },
                { id: 'STOCK', label: 'Stocks' },
              ] as const
            ).map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={selectedCategory === cat.id}
                onClick={() => setSelectedCategory(cat.id)}
                className={`min-h-[44px] sm:min-h-[36px] px-3 py-1.5 rounded-xl font-bold whitespace-nowrap transition cursor-pointer ${
                  selectedCategory === cat.id
                    ? 'bg-emerald-500 text-slate-950'
                    : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <input
            type="search"
            aria-label="Search radar instruments"
            placeholder="Search asset or symbol..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="min-h-[44px] sm:min-h-[36px] px-3 py-1.5 text-xs font-mono bg-slate-950 border border-slate-800 rounded-xl text-white placeholder-slate-400 focus:outline-none focus:border-emerald-500 w-full sm:w-56"
          />
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 p-3 sm:p-5 overflow-y-auto space-y-5">
          {errorMsg && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/25 px-4 py-3 text-xs font-mono text-rose-200 flex items-center justify-between gap-2">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => void runScan(true)}
                className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {/* Top 3 Cleanest Conditions Cards */}
          <section aria-label="Top 3 Cleanest Conditions" className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono font-black uppercase tracking-wider text-slate-300">
                Top 3 Cleanest Conditions
              </h3>
              {snapshot && (
                <span className="text-[11px] font-mono text-slate-400">
                  {snapshot.fromCache ? 'Cached (5m)' : 'Updated'} &bull;{' '}
                  {new Date(snapshot.fetchedAtMs).toUTCString().slice(17, 22)} UTC
                  {snapshot.skippedCount > 0 ? ` • ${snapshot.skippedCount} skipped` : ''}
                </span>
              )}
            </div>

            {isLoading && topThreeCards.length === 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[1, 2, 3].map((slot) => (
                  <div
                    key={slot}
                    className="rounded-2xl border border-slate-800 bg-slate-950 p-4 font-mono text-xs text-slate-400 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-200">#{slot} Loading</span>
                      <span className="text-slate-500">-- / 7</span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Loading D1 &amp; H1 candle history...
                    </p>
                  </div>
                ))}
              </div>
            ) : topThreeCards.length === 0 ? (
              <div className="rounded-2xl border border-slate-800 bg-slate-950 p-4 font-mono text-xs text-slate-400">
                No data available for ranking right now.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {topThreeCards.map((row, index) => {
                  const tone = getTrafficLightClasses(row.trafficLight);
                  const formattedPrice = formatRadarPrice(row.referencePrice, row.decimals);

                  return (
                    <div
                      key={row.symbol}
                      data-testid={`radar-top-card-${index + 1}`}
                      className={`rounded-2xl border p-4 font-mono flex flex-col justify-between gap-3 ${tone.border}`}
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-black text-slate-400">
                                #{index + 1}
                              </span>
                              <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${tone.dot}`} />
                              <span className="text-sm font-black text-white">
                                {row.name}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {row.type} &bull; {formattedPrice}
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <div className="text-base font-black text-white">
                              {row.score} / {row.maxScore}
                            </div>
                            <span
                              className={`inline-block mt-0.5 text-[10px] px-2 py-0.5 rounded-full border font-bold ${tone.badge}`}
                            >
                              Conditions: {row.conditionLabel}
                            </span>
                          </div>
                        </div>

                        <ul className="space-y-1 text-[11px] text-slate-300 font-sans">
                          {row.reasons.slice(0, 4).map((reason, rIdx) => (
                            <li key={rIdx} className="leading-snug">
                              &bull; {reason}
                            </li>
                          ))}
                        </ul>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          onSelectAsset(row.asset);
                          onClose();
                        }}
                        className="w-full py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold transition cursor-pointer"
                      >
                        Select Asset
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Full Ranked Traffic-Light Table */}
          <section aria-label="Full Market Radar Table" className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono font-black uppercase tracking-wider text-slate-300">
                All Ranked Markets ({filteredRows.length})
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                Sorted highest score first
              </span>
            </div>

            {filteredRows.length === 0 ? (
              <div className="rounded-2xl border border-slate-800 bg-slate-950 p-6 text-center text-sm font-mono text-slate-400">
                No assets match the current filter.
              </div>
            ) : (
              <>
                {/* Mobile Stacked Cards (< 768px) */}
                <div className="md:hidden space-y-2.5" data-testid="radar-mobile-cards">
                  {filteredRows.map((row) => {
                    const tone = getTrafficLightClasses(row.trafficLight);
                    const isPlaceholderLoading = !snapshot && isLoading;
                    const statusLabel = isPlaceholderLoading
                      ? 'Loading'
                      : row.status === 'no_data'
                      ? 'No data'
                      : `Conditions: ${row.conditionLabel}`;
                    const priceText = isPlaceholderLoading
                      ? 'Loading'
                      : formatRadarPrice(row.referencePrice, row.decimals);
                    const reasonText = isPlaceholderLoading
                      ? 'Loading'
                      : row.reasons.slice(0, 3).join(' • ');

                    return (
                      <div
                        key={row.symbol}
                        data-testid={`radar-card-${row.symbol}`}
                        className="rounded-2xl border border-slate-800 bg-slate-950 p-3.5 space-y-2.5 font-mono text-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              aria-label={`Traffic light ${row.trafficLight}`}
                              className={`w-2.5 h-2.5 rounded-full shrink-0 ${tone.dot}`}
                            />
                            <div className="min-w-0">
                              <div className="font-bold text-white truncate">{row.name}</div>
                              <div className="text-xs text-slate-400">
                                {row.symbol} &bull; {row.type}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`shrink-0 text-xs px-2 py-0.5 rounded-full border font-bold ${tone.badge}`}
                          >
                            {statusLabel}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-xs text-slate-300 border-t border-slate-800/80 pt-2">
                          <span>Score: <strong className="text-white">{row.score}/{row.maxScore}</strong></span>
                          <span>Price: <strong className="text-white">{priceText}</strong></span>
                        </div>

                        <p className="font-sans text-sm text-slate-300 leading-snug">
                          {reasonText}
                        </p>

                        <button
                          type="button"
                          onClick={() => {
                            onSelectAsset(row.asset);
                            onClose();
                          }}
                          className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-sm transition cursor-pointer"
                        >
                          Select Asset
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Ranked Table (>= 768px) */}
                <div className="hidden md:block rounded-2xl border border-slate-800 bg-slate-950 overflow-x-auto">
                  <table className="w-full text-left font-mono text-xs sm:text-sm border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-xs uppercase tracking-wider text-slate-400 bg-slate-900/60">
                        <th className="py-2.5 px-3">Asset</th>
                        <th className="py-2.5 px-3">Conditions</th>
                        <th className="py-2.5 px-3">Score</th>
                        <th className="py-2.5 px-3">Price</th>
                        <th className="py-2.5 px-3">Plain Reasons</th>
                        <th className="py-2.5 px-3 text-right">Open</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {filteredRows.map((row) => {
                        const tone = getTrafficLightClasses(row.trafficLight);
                        const isPlaceholderLoading = !snapshot && isLoading;
                        const statusLabel = isPlaceholderLoading
                          ? 'Loading'
                          : row.status === 'no_data'
                          ? 'No data'
                          : `Conditions: ${row.conditionLabel}`;
                        const priceText = isPlaceholderLoading
                          ? 'Loading'
                          : formatRadarPrice(row.referencePrice, row.decimals);
                        const reasonText = isPlaceholderLoading
                          ? 'Loading'
                          : row.reasons.slice(0, 3).join(' • ');

                        return (
                          <tr
                            key={row.symbol}
                            data-testid={`radar-row-${row.symbol}`}
                            className="hover:bg-slate-900/50 transition"
                          >
                            <td className="py-3 px-3 whitespace-nowrap">
                              <div className="flex items-center gap-2">
                                <span
                                  aria-label={`Traffic light ${row.trafficLight}`}
                                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${tone.dot}`}
                                />
                                <div>
                                  <div className="font-bold text-white">{row.name}</div>
                                  <div className="text-xs text-slate-400">
                                    {row.symbol} &bull; {row.type}
                                  </div>
                                </div>
                              </div>
                            </td>

                            <td className="py-3 px-3 whitespace-nowrap">
                              <span
                                className={`inline-block text-xs px-2 py-0.5 rounded-full border font-bold ${tone.badge}`}
                              >
                                {statusLabel}
                              </span>
                            </td>

                            <td className="py-3 px-3 whitespace-nowrap">
                              <div className="font-black text-white">
                                {row.score} / {row.maxScore}
                              </div>
                              <div className="text-xs text-slate-400">
                                C:{row.scoreBreakdown.conditionsPoints} V:
                                {row.scoreBreakdown.volatilityNormalPoints} H:
                                {row.scoreBreakdown.busierHourPoints} N:
                                {row.scoreBreakdown.noNewsPoints} T:
                                {row.scoreBreakdown.trendAgreePoints}
                              </div>
                            </td>

                            <td className="py-3 px-3 whitespace-nowrap text-slate-200 font-bold">
                              {priceText}
                            </td>

                            <td className="py-3 px-3 font-sans text-slate-300 max-w-xs">
                              <p className="line-clamp-2 text-xs sm:text-sm leading-snug">
                                {reasonText}
                              </p>
                            </td>

                            <td className="py-3 px-3 whitespace-nowrap text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectAsset(row.asset);
                                  onClose();
                                }}
                                className="min-h-[44px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs sm:text-sm transition cursor-pointer"
                              >
                                Select
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-slate-800 bg-slate-950/70 flex flex-col sm:flex-row items-center justify-between text-xs font-mono text-slate-400 gap-2">
          <span>
            Scores combine Conditions gate (+0..+3), 30d ATR band (+1), active UTC hour (+1), quiet news (+1), and D1/H4/H1 alignment (+1).
          </span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 rounded-xl text-white font-bold text-sm transition cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export const MarketRadarModal = VipSafeRadarModal;
