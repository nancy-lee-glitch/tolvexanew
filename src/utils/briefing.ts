/**
 * briefing.ts — Pure Market Briefing builder (Stage P1).
 *
 * Produces a plain-English description of what the market is doing right now
 * using ONLY existing MarketContextSummary and ConditionsAssessment outputs.
 *
 * Strict guarantees:
 * - Zero new indicator calculations, zero network calls, zero randomness.
 * - Descriptive only: never predicts, advises, or recommends a trade.
 * - Every generated sentence is <= 25 words.
 * - Zero banned predictive/directional-advice words outside quoted level names.
 * - Every numeric metric carries its explicit unit (no bare percentages).
 */

import type { AssetConfig, DistanceUnit, FeedHealthStatus } from '../types.ts';
import type { Candle } from '../services/liveFeed.ts';
import type { MarketEventItem } from './engines/types.ts';
import type {
  ContextTimeframe,
  KeyLevelMapItem,
  MarketContextSummary,
  TrendDirectionLabel,
  TrendStrengthWord,
  TrendTimeframeRow,
} from './engines/marketContext.ts';
import type { ConditionsAssessment } from './conditions.ts';
import { inferAssetCurrencies, resolveAssetPipSpec } from './instrumentMeta.ts';
import { isSyntheticAsset } from '../services/symbolMap.ts';

export type BriefingSectionId =
  | 'headline'
  | 'trend'
  | 'volatility'
  | 'where_price_is'
  | 'timing'
  | 'scheduled_events'
  | 'conditions'
  | 'what_would_change'
  | 'data_note';

export interface BriefingSection {
  id: BriefingSectionId;
  title: string;
  sentences: string[];
}

export interface BriefingInput {
  asset: AssetConfig;
  spot: number | null | undefined;
  marketContext: MarketContextSummary | null | undefined;
  conditions: ConditionsAssessment | null | undefined;
  upcomingEvents?: MarketEventItem[];
  nowMs?: number;
  lastUpdatedMs?: number;
  feedStatus?: FeedHealthStatus | string;
  todayHigh?: number | null;
  todayLow?: number | null;
  d1Candles?: Candle[];
  candleCounts?: {
    m15?: number;
    h1?: number;
    h4?: number;
    d1?: number;
  };
}

export interface MarketBriefingResult {
  assetName: string;
  symbol: string;
  spotPrice: number | null;
  decimals: number;
  distanceUnit: DistanceUnit;
  isMarketClosed: boolean;
  isFeedDelayed: boolean;
  updatedAtMs: number;
  updatedAtLabel: string;
  headline: string;
  disclaimer: string;
  sections: BriefingSection[];
}

export const BRIEFING_STANDING_DISCLAIMER =
  'Market information only. Not advice or a prediction.';

export const BRIEFING_MAX_SENTENCE_WORDS = 25;

export const BANNED_BRIEFING_TERMS: readonly string[] = [
  'will',
  'expected to',
  'likely',
  'should rise',
  'should fall',
  'going to',
  'buy',
  'sell',
  'long',
  'short',
  'signal',
  'profit',
  'opportunity',
  'guarantee',
  'sure',
  'target',
];

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

export function formatUtcHHMM(epochMs: number): string {
  const d = new Date(epochMs);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

export function formatUtcHHMMSS(epochMs: number): string {
  const d = new Date(epochMs);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

export function formatLocalHHMM(epochMs: number): string {
  const d = new Date(epochMs);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatLocalHHMMSS(epochMs: number): string {
  const d = new Date(epochMs);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function stripQuotedLevelNames(text: string): string {
  return text.replace(/"[^"]*"/g, ' "LEVEL" ');
}

function sanitizeExternalText(text: string): string {
  let clean = String(text || '').replace(/\s+/g, ' ').trim();
  const replacements: Array<[RegExp, string]> = [
    [/\bwill\b/gi, 'could'],
    [/\bexpected to\b/gi, 'scheduled to'],
    [/\blikely\b/gi, 'commonly'],
    [/\bshould rise\b/gi, 'could move up'],
    [/\bshould fall\b/gi, 'could move down'],
    [/\bgoing to\b/gi, 'about to'],
    [/\bbuy\b/gi, 'upward'],
    [/\bsell\b/gi, 'downward'],
    [/\blong\b/gi, 'upward'],
    [/\bshort\b/gi, 'brief'],
    [/\bsignals?\b/gi, 'readings'],
    [/\bprofits?\b/gi, 'gains'],
    [/\bopportunity\b/gi, 'setup'],
    [/\bguarantee[sd]?\b/gi, 'confirm'],
    [/\bsure\b/gi, 'clear'],
    [/\btargets?\b/gi, 'levels'],
    [/(\d+(?:\.\d+)?)s\b/gi, '$1 seconds'],
    [/\s*—\s*/g, ': '],
  ];
  for (const [pattern, replacement] of replacements) {
    clean = clean.replace(pattern, replacement);
  }
  return clean;
}

export function splitBriefingSentences(text: string): string[] {
  const trimmed = String(text || '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return [];
  const parts = trimmed
    .split(/(?<!\d)[.!?]+(?=\s|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts;
}

export function countSentenceWords(sentence: string): number {
  const clean = String(sentence || '').trim();
  if (!clean) return 0;
  return clean.split(/\s+/).filter(Boolean).length;
}

export function enforceSentenceLength(sentence: string, maxWords = BRIEFING_MAX_SENTENCE_WORDS): string {
  const normalized = String(sentence || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  const words = normalized.split(/\s+/);
  if (words.length <= maxWords) {
    return /[.!?]$/.test(normalized) ? normalized : `${normalized}.`;
  }
  const clipped = words.slice(0, maxWords).join(' ').replace(/[,:;.\s]+$/, '');
  return `${clipped}.`;
}

export interface BriefingLanguageValidation {
  ok: boolean;
  violations: string[];
}

export function validateBriefingLanguage(
  briefing: Pick<MarketBriefingResult, 'headline' | 'disclaimer' | 'sections'>
): BriefingLanguageValidation {
  const violations: string[] = [];
  const allStrings: Array<{ where: string; text: string }> = [
    { where: 'headline', text: briefing.headline },
    { where: 'disclaimer', text: briefing.disclaimer },
  ];

  for (const sec of briefing.sections) {
    for (let i = 0; i < sec.sentences.length; i++) {
      allStrings.push({
        where: `section:${sec.id}[${i}]`,
        text: sec.sentences[i],
      });
    }
  }

  for (const item of allStrings) {
    const unquoted = stripQuotedLevelNames(item.text);
    for (const term of BANNED_BRIEFING_TERMS) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`, 'i');
      if (regex.test(unquoted)) {
        violations.push(`Banned term "${term}" found in ${item.where}: "${item.text}"`);
      }
    }

    const sentences = splitBriefingSentences(item.text);
    for (const sent of sentences) {
      const wc = countSentenceWords(sent);
      if (wc > BRIEFING_MAX_SENTENCE_WORDS) {
        violations.push(
          `Sentence exceeds ${BRIEFING_MAX_SENTENCE_WORDS} words (${wc} words) in ${item.where}: "${sent}"`
        );
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

function formatUnitDistance(
  rawPriceDiff: number,
  pipsOrPointsVal: number,
  unit: DistanceUnit,
  decimals: number
): string {
  if (unit === 'price') {
    const safeDec = Math.min(8, Math.max(0, decimals));
    return `${Math.abs(rawPriceDiff).toFixed(safeDec)} price units`;
  }
  const absVal = Math.abs(pipsOrPointsVal);
  const rounded = parseFloat(absVal.toFixed(1));
  const singular = unit === 'points' ? 'point' : 'pip';
  const plural = unit === 'points' ? 'points' : 'pips';
  const word = Math.abs(rounded - 1) < 1e-9 ? singular : plural;
  return `${absVal.toFixed(1)} ${word}`;
}

function directionPlainWord(dir: TrendDirectionLabel): 'up' | 'down' | 'sideways' {
  if (dir === 'Bullish') return 'up';
  if (dir === 'Bearish') return 'down';
  return 'sideways';
}

function strengthPlainWord(strength: TrendStrengthWord): 'strong' | 'moderate' | 'weak' {
  if (strength === 'Strong') return 'strong';
  if (strength === 'Moderate') return 'moderate';
  return 'weak';
}

function describeHeadlineTrend(trendTable: TrendTimeframeRow[]): string {
  const populated = trendTable.filter((r) => r.sampleCount >= 5);
  if (populated.length === 0) {
    return 'trend history is still loading';
  }
  const ups = populated.filter((r) => r.direction === 'Bullish').length;
  const downs = populated.filter((r) => r.direction === 'Bearish').length;
  const neutrals = populated.filter((r) => r.direction === 'Neutral').length;
  const total = populated.length;

  if (ups === total && total === 4) return 'trend is up on all four timeframes';
  if (downs === total && total === 4) return 'trend is down on all four timeframes';
  if (neutrals === total && total === 4) return 'trend is sideways on all four timeframes';
  if (ups >= 3 && total === 4) return `trend is up on ${ups} of 4 timeframes`;
  if (downs >= 3 && total === 4) return `trend is down on ${downs} of 4 timeframes`;

  const h4 = trendTable.find((r) => r.timeframe === 'H4');
  const d1 = trendTable.find((r) => r.timeframe === 'D1');
  if (h4 && d1 && h4.sampleCount >= 5 && d1.sampleCount >= 5 && h4.direction === d1.direction) {
    if (d1.direction === 'Bullish') return 'higher timeframes lean up while lower charts differ';
    if (d1.direction === 'Bearish') return 'higher timeframes lean down while lower charts differ';
  }

  return `trends are mixed across ${total} timeframes`;
}

function describeHeadlineVolatility(ctx: MarketContextSummary | null | undefined): string {
  const vol = ctx?.volatilityRegime;
  if (!vol || vol.sampleCount <= 0) {
    return 'volatility history is still loading';
  }
  if (vol.regime === 'unusually active') return 'volatility is above normal';
  if (vol.regime === 'quiet') return 'volatility is below normal';
  return 'volatility is near normal';
}

function buildTrendSentence(trendTable: TrendTimeframeRow[]): string {
  const order: ContextTimeframe[] = ['M15', 'H1', 'H4', 'D1'];
  const segments = order.map((tf) => {
    const row = trendTable.find((r) => r.timeframe === tf);
    if (!row || row.sampleCount < 5) {
      return `${tf} has ${row?.sampleCount ?? 0} bars`;
    }
    return `${tf} is ${directionPlainWord(row.direction)} (${strengthPlainWord(row.strength)})`;
  });
  return enforceSentenceLength(
    `${segments[0]}, ${segments[1]}, ${segments[2]}, and ${segments[3]}.`
  );
}

function resolveTodayRange(input: BriefingInput): { high: number | null; low: number | null } {
  if (
    typeof input.todayHigh === 'number' &&
    Number.isFinite(input.todayHigh) &&
    typeof input.todayLow === 'number' &&
    Number.isFinite(input.todayLow) &&
    input.todayHigh >= input.todayLow &&
    input.todayHigh > 0
  ) {
    return { high: input.todayHigh, low: input.todayLow };
  }
  const d1 = input.d1Candles;
  if (Array.isArray(d1) && d1.length > 0) {
    const last = d1[d1.length - 1];
    if (
      Number.isFinite(last.high) &&
      Number.isFinite(last.low) &&
      last.high >= last.low &&
      last.high > 0
    ) {
      return { high: last.high, low: last.low };
    }
  }
  return { high: null, low: null };
}

function buildVolatilitySentences(
  ctx: MarketContextSummary | null | undefined,
  unit: DistanceUnit,
  pipSize: number,
  decimals: number,
  todayRange: { high: number | null; low: number | null }
): string[] {
  const sentences: string[] = [];
  const vol = ctx?.volatilityRegime;

  if (vol && vol.sampleCount > 0 && vol.currentAtrPips !== null) {
    const rawAtr = vol.currentAtr ?? vol.currentAtrPips * pipSize;
    const atrText = formatUnitDistance(rawAtr, vol.currentAtrPips, unit, decimals);
    sentences.push(
      enforceSentenceLength(
        `14-day daily ATR is ${atrText}, rated ${vol.regime} across ${vol.sampleCount} days.`
      )
    );
  } else {
    sentences.push(
      enforceSentenceLength(
        `14-day daily ATR is unavailable with ${vol?.sampleCount ?? 0} days loaded.`
      )
    );
  }

  if (todayRange.high !== null && todayRange.low !== null && todayRange.high > todayRange.low) {
    const diffRaw = todayRange.high - todayRange.low;
    const diffPips = diffRaw / (pipSize > 0 ? pipSize : 0.0001);
    const rangeText = formatUnitDistance(diffRaw, diffPips, unit, decimals);
    sentences.push(
      enforceSentenceLength(`Today's daily range spans ${rangeText} from low to high.`)
    );
  }

  return sentences;
}

function pickPreferredLevel(
  levels: KeyLevelMapItem[],
  spot: number,
  side: 'above' | 'below'
): KeyLevelMapItem | undefined {
  const filtered = levels
    .filter((l) => (side === 'above' ? l.price > spot : l.price < spot))
    .sort((a, b) => a.absPipsFromLevel - b.absPipsFromLevel);
  return filtered[0];
}

function pickStructuralLevel(
  levels: KeyLevelMapItem[],
  spot: number,
  side: 'above' | 'below'
): KeyLevelMapItem | undefined {
  const filtered = levels
    .filter((l) => (side === 'above' ? l.price > spot : l.price < spot))
    .sort((a, b) => a.absPipsFromLevel - b.absPipsFromLevel);
  const nonRound = filtered.find((l) => l.group !== 'Round Number');
  return nonRound || filtered[0];
}

function buildWherePriceIsSentences(
  ctx: MarketContextSummary | null | undefined,
  spot: number | null,
  unit: DistanceUnit,
  pipSize: number,
  decimals: number,
  todayRange: { high: number | null; low: number | null }
): string[] {
  if (!spot || !Number.isFinite(spot) || spot <= 0) {
    return ['Spot price is unavailable right now.'];
  }

  const sentences: string[] = [];
  const levels = ctx?.levelsMap || [];
  const above = pickPreferredLevel(levels, spot, 'above');
  const below = pickPreferredLevel(levels, spot, 'below');
  const safePip = pipSize > 0 ? pipSize : 0.0001;

  if (above) {
    const rawDiff = Math.abs(above.price - spot);
    const distText = formatUnitDistance(rawDiff, rawDiff / safePip, unit, decimals);
    sentences.push(
      enforceSentenceLength(
        `Nearest level above is "${above.label}" at ${above.price.toFixed(decimals)} (${distText} away).`
      )
    );
  }
  if (below) {
    const rawDiff = Math.abs(spot - below.price);
    const distText = formatUnitDistance(rawDiff, rawDiff / safePip, unit, decimals);
    sentences.push(
      enforceSentenceLength(
        `Nearest level below is "${below.label}" at ${below.price.toFixed(decimals)} (${distText} away).`
      )
    );
  }
  if (!above && !below) {
    sentences.push('Key support and resistance levels are still loading from history.');
  }

  if (todayRange.high !== null && todayRange.low !== null && todayRange.high > todayRange.low) {
    const pos = Math.max(
      0,
      Math.min(1, (spot - todayRange.low) / (todayRange.high - todayRange.low))
    );
    const posPhrase =
      pos <= 0.25
        ? "in the lower quarter of today's range"
        : pos <= 0.5
        ? "in the lower half of today's range"
        : pos <= 0.75
        ? "in the upper half of today's range"
        : "in the upper quarter of today's range";
    sentences.push(
      enforceSentenceLength(
        `Spot at ${spot.toFixed(decimals)} sits ${posPhrase} (${todayRange.low.toFixed(decimals)} to ${todayRange.high.toFixed(decimals)}).`
      )
    );
  } else {
    sentences.push(
      enforceSentenceLength(
        `Current spot price stands at ${spot.toFixed(decimals)} while today's range develops.`
      )
    );
  }

  return sentences;
}

function is24x7Asset(asset: AssetConfig): boolean {
  return asset.type === 'CRYPTO' || asset.type === 'SYNTH' || isSyntheticAsset(asset);
}

function buildTimingSentences(
  asset: AssetConfig,
  ctx: MarketContextSummary | null | undefined,
  nowMs: number,
  isMarketClosed: boolean,
  unit: DistanceUnit,
  pipSize: number,
  decimals: number
): string[] {
  const sentences: string[] = [];
  const d = new Date(nowMs);
  const utcHour = d.getUTCHours();
  const utcMin = d.getUTCMinutes();
  const utcLabel = formatUtcHHMM(nowMs);

  if (isMarketClosed) {
    sentences.push(
      'Market is closed for the weekend; trading reopens Sunday at 21:00 UTC.'
    );
  } else {
    let sessionName = 'Asian session';
    let nextLabel = 'London opens at 07:00 UTC';
    let nextHour = 7;

    if (utcHour >= 0 && utcHour < 7) {
      sessionName = 'Asian session';
      nextLabel = 'London opens at 07:00 UTC';
      nextHour = 7;
    } else if (utcHour >= 7 && utcHour < 12) {
      sessionName = 'London session';
      nextLabel = 'the London and New York overlap starts at 12:00 UTC';
      nextHour = 12;
    } else if (utcHour >= 12 && utcHour < 16) {
      sessionName = 'London and New York overlap';
      nextLabel = 'London closes at 16:00 UTC';
      nextHour = 16;
    } else if (utcHour >= 16 && utcHour < 21) {
      sessionName = 'New York session';
      nextLabel = 'New York closes at 21:00 UTC';
      nextHour = 21;
    } else {
      sessionName = is24x7Asset(asset)
        ? 'late New York and early Asian hours'
        : 'daily rollover and early Asian hours';
      nextLabel = 'full Asian hours begin at 00:00 UTC';
      nextHour = 24;
    }

    const totalMinsRemaining = Math.max(1, nextHour * 60 - (utcHour * 60 + utcMin));
    const hrs = Math.floor(totalMinsRemaining / 60);
    const mins = totalMinsRemaining % 60;
    const countdown =
      hrs > 0
        ? mins > 0
          ? `${hrs} hours ${mins} minutes`
          : `${hrs} hours`
        : `${mins} minutes`;

    const prefix = is24x7Asset(asset) ? '24/7 market is open during the' : 'The';
    sentences.push(
      enforceSentenceLength(
        `${prefix} ${sessionName} at ${utcLabel} UTC; ${nextLabel} in ${countdown}.`
      )
    );
  }

  const hours = ctx?.sessionProfile?.hours || [];
  const populated = hours.filter(
    (h) => h.avgRangePips !== null && Number.isFinite(h.avgRangePips) && h.sampleCount > 0
  );
  const currentBucket = populated.find((h) => h.hourUtc === utcHour);

  if (currentBucket && currentBucket.avgRangePips !== null && populated.length >= 4) {
    const sortedAsc = [...populated].sort(
      (a, b) => (a.avgRangePips ?? 0) - (b.avgRangePips ?? 0)
    );
    const idx = sortedAsc.findIndex((b) => b.hourUtc === utcHour);
    const rankFrac = idx / Math.max(1, sortedAsc.length - 1);
    const activityWord =
      rankFrac <= 0.25
        ? 'usually quiet compared with other hours'
        : rankFrac >= 0.75
        ? 'usually busy compared with other hours'
        : 'near typical hourly activity';
    const avgText = formatUnitDistance(
      currentBucket.avgRangePips * pipSize,
      currentBucket.avgRangePips,
      unit,
      decimals
    );
    sentences.push(
      enforceSentenceLength(
        `Hour ${pad2(utcHour)}:00 UTC is ${activityWord} (${avgText} across ${currentBucket.sampleCount} H1 bars).`
      )
    );
  } else {
    sentences.push(
      enforceSentenceLength(
        `Hourly activity history for ${pad2(utcHour)}:00 UTC is still loading.`
      )
    );
  }

  return sentences;
}

function eventMatchesAsset(ev: MarketEventItem, asset: AssetConfig): boolean {
  const { baseCcy, quoteCcy } = inferAssetCurrencies(asset);
  const ccy = (ev.currency || '').toUpperCase().trim();
  if (ccy === 'ALL') return true;
  if (ccy && (ccy === baseCcy || ccy === quoteCcy)) return true;
  if (
    ccy === 'USD' &&
    (asset.type === 'CRYPTO' ||
      asset.type === 'COMMODITY' ||
      asset.type === 'INDEX' ||
      asset.type === 'STOCK')
  ) {
    return true;
  }
  return false;
}

function buildScheduledEventsSentences(
  asset: AssetConfig,
  upcomingEvents: MarketEventItem[] | undefined,
  nowMs: number
): string[] {
  if (isSyntheticAsset(asset)) {
    return ['Macro calendar events do not affect random synthetic indices over 24 hours.'];
  }

  const endMs = nowMs + 24 * 60 * 60 * 1000;
  const relevant = (upcomingEvents || [])
    .filter((ev) => {
      if (!ev || (ev.impact !== 'HIGH' && ev.impact !== 'MEDIUM')) return false;
      const ms = Date.parse(ev.starts_at);
      if (!Number.isFinite(ms)) return false;
      if (ms < nowMs || ms > endMs) return false;
      return eventMatchesAsset(ev, asset);
    })
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));

  if (relevant.length === 0) {
    return [
      enforceSentenceLength(
        `No high or medium impact events for ${asset.name || asset.symbol} in the next 24 hours.`
      ),
    ];
  }

  const shown = relevant.slice(0, 3).map((ev) => {
    const startMs = Date.parse(ev.starts_at);
    const utc = formatUtcHHMM(startMs);
    const local = formatLocalHHMM(startMs);
    const safeTitle = sanitizeExternalText(ev.title || 'Scheduled release').replace(/"/g, '');
    return enforceSentenceLength(
      `${ev.impact} ${ev.currency} "${safeTitle}" at ${utc} UTC (${local} local time).`
    );
  });

  if (relevant.length > 3) {
    shown.push(
      enforceSentenceLength(
        `${relevant.length - 3} more scheduled events follow within 24 hours.`
      )
    );
  }

  return shown;
}

function buildConditionsSentences(conditions: ConditionsAssessment | null | undefined): string[] {
  if (!conditions) {
    return ['Conditions gate status is OK with no measured risk flags right now.'];
  }

  const levelLabel =
    conditions.level === 'NOT_ADVISED'
      ? 'Not advised'
      : conditions.level === 'CAUTION'
      ? 'Caution'
      : 'OK';

  if (conditions.reasons.length === 0) {
    return [
      enforceSentenceLength(
        `Conditions gate is ${levelLabel}, with no measured risk flags right now.`
      ),
    ];
  }

  const primary = sanitizeExternalText(conditions.reasons[0].text);
  const lines: string[] = [
    enforceSentenceLength(`Conditions gate is ${levelLabel}: ${primary}`),
  ];

  if (conditions.nextBetterWindowText) {
    const nextWin = sanitizeExternalText(conditions.nextBetterWindowText);
    lines.push(enforceSentenceLength(`Next calmer window opens around ${nextWin}.`));
  } else if (conditions.reasons.length > 1) {
    const secondary = sanitizeExternalText(conditions.reasons[1].text);
    lines.push(enforceSentenceLength(secondary));
  }

  return lines;
}

function buildWhatWouldChangeSentences(
  ctx: MarketContextSummary | null | undefined,
  spot: number | null,
  decimals: number
): string[] {
  const levels = ctx?.levelsMap || [];
  if (!spot || !Number.isFinite(spot) || spot <= 0 || levels.length === 0) {
    return ['Key levels for structural breaks are still loading from history.'];
  }

  const above = pickStructuralLevel(levels, spot, 'above');
  const below = pickStructuralLevel(levels, spot, 'below');
  const out: string[] = [];

  if (above) {
    out.push(
      enforceSentenceLength(
        `A candle close above ${above.price.toFixed(decimals)} breaks "${above.label}".`
      )
    );
  }
  if (below) {
    out.push(
      enforceSentenceLength(
        `A candle close below ${below.price.toFixed(decimals)} breaks "${below.label}".`
      )
    );
  }

  if (out.length === 0) {
    return ['Price sits outside mapped historical levels right now.'];
  }
  return out;
}

function resolveCandleCounts(
  ctx: MarketContextSummary | null | undefined,
  explicit?: BriefingInput['candleCounts']
): { m15: number; h1: number; h4: number; d1: number } {
  const fromTrend = (tf: ContextTimeframe) =>
    ctx?.trendTable?.find((r) => r.timeframe === tf)?.sampleCount ?? 0;

  return {
    m15: explicit?.m15 ?? fromTrend('M15'),
    h1: explicit?.h1 ?? fromTrend('H1'),
    h4: explicit?.h4 ?? fromTrend('H4'),
    d1: explicit?.d1 ?? Math.max(ctx?.pivotSampleCount ?? 0, fromTrend('D1')),
  };
}

export function buildMarketBriefing(input: BriefingInput): MarketBriefingResult {
  const nowMs =
    typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const updatedAtMs =
    typeof input.lastUpdatedMs === 'number' && Number.isFinite(input.lastUpdatedMs)
      ? input.lastUpdatedMs
      : nowMs;

  const ctx = input.marketContext || null;
  const spec = resolveAssetPipSpec(input.asset);
  const pipSize = ctx?.pipSize || spec.pipSize;
  const decimals = ctx?.decimals ?? spec.decimals;
  const distanceUnit: DistanceUnit = ctx?.distanceUnit || spec.distanceUnit;
  const assetLabel = input.asset.name || input.asset.symbol;

  const rawSpot =
    typeof input.spot === 'number' && Number.isFinite(input.spot) && input.spot > 0
      ? input.spot
      : ctx && ctx.currentPrice > 0
      ? ctx.currentPrice
      : null;

  const feedStatusUpper = String(input.feedStatus || 'LIVE').toUpperCase();
  const hasClosedFlag =
    feedStatusUpper === 'MARKET_CLOSED' ||
    input.asset.exchange_is_open === false ||
    Boolean(input.conditions?.reasons.some((r) => r.code === 'MARKET_CLOSED'));
  const isMarketClosed = hasClosedFlag;
  const isFeedDelayed = !isMarketClosed && feedStatusUpper !== 'LIVE';

  const trendTable = ctx?.trendTable || [];
  const todayRange = resolveTodayRange(input);

  // a. Headline
  const trendPhrase = describeHeadlineTrend(trendTable);
  const volPhrase = describeHeadlineVolatility(ctx);
  const headline = isMarketClosed
    ? enforceSentenceLength(
        `${assetLabel}: market is closed, showing the last close; ${trendPhrase}.`
      )
    : enforceSentenceLength(`${assetLabel}: ${trendPhrase}; ${volPhrase}.`);

  // b. Trend
  const trendSentences = [buildTrendSentence(trendTable)];

  // c. Volatility
  const volatilitySentences = buildVolatilitySentences(
    ctx,
    distanceUnit,
    pipSize,
    decimals,
    todayRange
  );

  // d. Where price is
  const wherePriceSentences = buildWherePriceIsSentences(
    ctx,
    rawSpot,
    distanceUnit,
    pipSize,
    decimals,
    todayRange
  );

  // e. Timing
  const timingSentences = buildTimingSentences(
    input.asset,
    ctx,
    nowMs,
    isMarketClosed,
    distanceUnit,
    pipSize,
    decimals
  );

  // f. Scheduled events
  const eventSentences = buildScheduledEventsSentences(input.asset, input.upcomingEvents, nowMs);

  // g. Conditions
  const conditionsSentences = buildConditionsSentences(input.conditions);

  // h. What would change the picture
  const whatChangeSentences = buildWhatWouldChangeSentences(ctx, rawSpot, decimals);

  // i. Data note
  const counts = resolveCandleCounts(ctx, input.candleCounts);
  const dataNoteSentences = [
    enforceSentenceLength(`Source: Deriv market feed, updated at ${formatUtcHHMMSS(updatedAtMs)} UTC.`),
    enforceSentenceLength(
      `Candles used: ${counts.m15} M15 bars, ${counts.h1} H1 bars, ${counts.h4} H4 bars, and ${counts.d1} D1 bars.`
    ),
    BRIEFING_STANDING_DISCLAIMER,
  ];

  const sections: BriefingSection[] = [
    { id: 'headline', title: 'Headline', sentences: [headline] },
    { id: 'trend', title: 'Trend', sentences: trendSentences },
    { id: 'volatility', title: 'Volatility', sentences: volatilitySentences },
    { id: 'where_price_is', title: 'Where price is', sentences: wherePriceSentences },
    { id: 'timing', title: 'Timing', sentences: timingSentences },
    { id: 'scheduled_events', title: 'Scheduled events', sentences: eventSentences },
    { id: 'conditions', title: 'Conditions', sentences: conditionsSentences },
    { id: 'what_would_change', title: 'What would change the picture', sentences: whatChangeSentences },
    { id: 'data_note', title: 'Data note', sentences: dataNoteSentences },
  ];

  return {
    assetName: assetLabel,
    symbol: input.asset.symbol,
    spotPrice: rawSpot,
    decimals,
    distanceUnit,
    isMarketClosed,
    isFeedDelayed,
    updatedAtMs,
    updatedAtLabel: formatLocalHHMMSS(updatedAtMs),
    headline,
    disclaimer: BRIEFING_STANDING_DISCLAIMER,
    sections,
  };
}

export function formatBriefingShareText(
  briefing: MarketBriefingResult,
  meta: { siteName: string; siteUrl: string }
): string {
  const lines: string[] = [];
  const spotPart =
    briefing.spotPrice !== null ? ` (${briefing.spotPrice.toFixed(briefing.decimals)})` : '';
  lines.push(`${briefing.assetName}${spotPart} — Market Briefing`);
  lines.push(briefing.headline);
  lines.push('');

  for (const sec of briefing.sections) {
    if (sec.id === 'headline' || sec.id === 'data_note') continue;
    lines.push(`${sec.title}: ${sec.sentences.join(' ')}`);
  }

  const dataNote = briefing.sections.find((s) => s.id === 'data_note');
  if (dataNote) {
    lines.push('');
    lines.push(dataNote.sentences.filter((s) => s !== briefing.disclaimer).join(' '));
  }

  lines.push('');
  lines.push(briefing.disclaimer);
  lines.push(meta.siteUrl ? `${meta.siteName} — ${meta.siteUrl}` : meta.siteName);

  return lines.join('\n');
}
