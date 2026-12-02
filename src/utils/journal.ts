/**
 * journal.ts — Pure Stage P3 Trade Journal validation, statistics, daily loss / streak
 * counters, and VIP CSV export helpers.
 *
 * Strictly user-scoped: never mixes users' rows and never feeds public statistics.
 */

export type JournalDirection = 'BUY' | 'SELL' | 'CALL' | 'PUT';

export interface JournalEntry {
  id: string;
  user_id?: number | string;
  created_at: string;
  asset: string;
  platform: string;
  direction: JournalDirection;
  stake_or_lots: number;
  entry: number;
  exit: number;
  result_money: number;
  result_r: number | null;
  followed_plan: boolean;
  notes: string;
}

export interface JournalEntryInput {
  asset: string;
  platform: string;
  direction: JournalDirection;
  stake_or_lots: number;
  entry: number;
  exit: number;
  result_money: number;
  result_r: number | null;
  followed_plan: boolean;
  notes: string;
}

export interface AssetJournalBreakdown {
  asset: string;
  count: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRatePct: number | null;
  totalResultMoney: number;
  avgR: number | null;
  rSampleCount: number;
}

export interface JournalStats {
  count: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRatePct: number | null;
  avgR: number | null;
  rSampleCount: number;
  totalResultMoney: number;
  followedPlanPct: number | null;
  longestLosingStreak: number;
  byAsset: AssetJournalBreakdown[];
}

export const JOURNAL_NOTES_MAX_LENGTH = 1000;
export const JOURNAL_DIRECTIONS: readonly JournalDirection[] = ['BUY', 'SELL', 'CALL', 'PUT'];

export function validateJournalEntryInput(
  raw: Partial<JournalEntryInput>
): { ok: boolean; value?: JournalEntryInput; error?: string } {
  const asset = typeof raw.asset === 'string' ? raw.asset.trim() : '';
  if (!asset || asset.length > 64) {
    return { ok: false, error: 'Asset is required (max 64 characters).' };
  }

  const platform = typeof raw.platform === 'string' ? raw.platform.trim() : '';
  if (!platform || platform.length > 64) {
    return { ok: false, error: 'Platform is required (max 64 characters).' };
  }

  const direction = String(raw.direction || '').toUpperCase() as JournalDirection;
  if (!JOURNAL_DIRECTIONS.includes(direction)) {
    return { ok: false, error: 'Direction must be BUY, SELL, CALL, or PUT.' };
  }

  const stakeOrLots = Number(raw.stake_or_lots);
  if (!Number.isFinite(stakeOrLots) || stakeOrLots <= 0 || stakeOrLots > 1_000_000) {
    return { ok: false, error: 'Stake or lots must be greater than 0.' };
  }

  const entry = Number(raw.entry);
  if (!Number.isFinite(entry) || entry <= 0) {
    return { ok: false, error: 'Entry price must be greater than 0.' };
  }

  const exit = Number(raw.exit);
  if (!Number.isFinite(exit) || exit <= 0) {
    return { ok: false, error: 'Exit price must be greater than 0.' };
  }

  const resultMoney = Number(raw.result_money);
  if (!Number.isFinite(resultMoney) || Math.abs(resultMoney) > 100_000_000) {
    return { ok: false, error: 'Result ($) must be a valid finite number.' };
  }

  let resultR: number | null = null;
  if (raw.result_r !== null && raw.result_r !== undefined && String(raw.result_r) !== '') {
    const parsedR = Number(raw.result_r);
    if (!Number.isFinite(parsedR) || Math.abs(parsedR) > 1000) {
      return { ok: false, error: 'Result (R) must be empty or a finite number between -1000 and 1000.' };
    }
    resultR = parseFloat(parsedR.toFixed(4));
  }

  const notes = typeof raw.notes === 'string' ? raw.notes.trim() : '';
  if (notes.length > JOURNAL_NOTES_MAX_LENGTH) {
    return { ok: false, error: `Notes cannot exceed ${JOURNAL_NOTES_MAX_LENGTH} characters.` };
  }

  return {
    ok: true,
    value: {
      asset,
      platform,
      direction,
      stake_or_lots: parseFloat(stakeOrLots.toFixed(4)),
      entry,
      exit,
      result_money: parseFloat(resultMoney.toFixed(2)),
      result_r: resultR,
      followed_plan: Boolean(raw.followed_plan),
      notes,
    },
  };
}

/**
 * Computes journal statistics strictly from the provided array of a single user's entries.
 */
export function computeJournalStats(entries: readonly JournalEntry[]): JournalStats {
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      count: 0,
      wins: 0,
      losses: 0,
      breakevens: 0,
      winRatePct: null,
      avgR: null,
      rSampleCount: 0,
      totalResultMoney: 0,
      followedPlanPct: null,
      longestLosingStreak: 0,
      byAsset: [],
    };
  }

  // Sort chronologically ascending for accurate streak calculation
  const chronological = [...entries].sort((a, b) => {
    const ta = Date.parse(a.created_at);
    const tb = Date.parse(b.created_at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return String(a.id).localeCompare(String(b.id));
  });

  let wins = 0;
  let losses = 0;
  let breakevens = 0;
  let totalResultMoney = 0;
  let followedCount = 0;
  let rSum = 0;
  let rSampleCount = 0;
  let currentLossStreak = 0;
  let longestLosingStreak = 0;

  const assetMap = new Map<
    string,
    {
      count: number;
      wins: number;
      losses: number;
      breakevens: number;
      totalResultMoney: number;
      rSum: number;
      rSampleCount: number;
    }
  >();

  for (const row of chronological) {
    const money = Number.isFinite(row.result_money) ? row.result_money : 0;
    totalResultMoney += money;
    if (row.followed_plan) followedCount += 1;

    let isWin = false;
    let isLoss = false;
    if (money > 0) {
      wins += 1;
      isWin = true;
      currentLossStreak = 0;
    } else if (money < 0) {
      losses += 1;
      isLoss = true;
      currentLossStreak += 1;
      if (currentLossStreak > longestLosingStreak) {
        longestLosingStreak = currentLossStreak;
      }
    } else {
      breakevens += 1;
      currentLossStreak = 0;
    }

    const hasR = typeof row.result_r === 'number' && Number.isFinite(row.result_r);
    if (hasR) {
      rSum += row.result_r as number;
      rSampleCount += 1;
    }

    const assetKey = row.asset || 'Unknown';
    const bucket = assetMap.get(assetKey) || {
      count: 0,
      wins: 0,
      losses: 0,
      breakevens: 0,
      totalResultMoney: 0,
      rSum: 0,
      rSampleCount: 0,
    };
    bucket.count += 1;
    if (isWin) bucket.wins += 1;
    else if (isLoss) bucket.losses += 1;
    else bucket.breakevens += 1;
    bucket.totalResultMoney += money;
    if (hasR) {
      bucket.rSum += row.result_r as number;
      bucket.rSampleCount += 1;
    }
    assetMap.set(assetKey, bucket);
  }

  const count = chronological.length;
  const byAsset: AssetJournalBreakdown[] = Array.from(assetMap.entries())
    .map(([asset, b]) => ({
      asset,
      count: b.count,
      wins: b.wins,
      losses: b.losses,
      breakevens: b.breakevens,
      winRatePct: b.count > 0 ? parseFloat(((b.wins / b.count) * 100).toFixed(2)) : null,
      totalResultMoney: parseFloat(b.totalResultMoney.toFixed(2)),
      avgR: b.rSampleCount > 0 ? parseFloat((b.rSum / b.rSampleCount).toFixed(3)) : null,
      rSampleCount: b.rSampleCount,
    }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.asset.localeCompare(b.asset)));

  return {
    count,
    wins,
    losses,
    breakevens,
    winRatePct: count > 0 ? parseFloat(((wins / count) * 100).toFixed(2)) : null,
    avgR: rSampleCount > 0 ? parseFloat((rSum / rSampleCount).toFixed(3)) : null,
    rSampleCount,
    totalResultMoney: parseFloat(totalResultMoney.toFixed(2)),
    followedPlanPct: count > 0 ? parseFloat(((followedCount / count) * 100).toFixed(1)) : null,
    longestLosingStreak,
    byAsset,
  };
}

/**
 * Extracts today's UTC loss count, today's UTC net drawdown ($), and current
 * trailing consecutive losses from a user's journal entries for the Conditions Gate.
 */
export function computeJournalRiskCounters(
  entries: readonly JournalEntry[],
  nowMs = Date.now()
): {
  consecutiveLosses: number;
  dailyLossesCount: number;
  dailyLossUsd: number;
} {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { consecutiveLosses: 0, dailyLossesCount: 0, dailyLossUsd: 0 };
  }

  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);
  const newestFirst = [...entries].sort((a, b) => {
    const ta = Date.parse(a.created_at);
    const tb = Date.parse(b.created_at);
    if (Number.isFinite(ta) && Number.isFinite(tb) && tb !== ta) return tb - ta;
    return String(b.id).localeCompare(String(a.id));
  });

  let consecutiveLosses = 0;
  let streakBroken = false;
  let dailyLossesCount = 0;
  let todayNetMoney = 0;

  for (const row of newestFirst) {
    const money = Number.isFinite(row.result_money) ? row.result_money : 0;

    if (!streakBroken) {
      if (money < 0) {
        consecutiveLosses += 1;
      } else {
        streakBroken = true;
      }
    }

    const dayStr =
      typeof row.created_at === 'string' && row.created_at.length >= 10
        ? row.created_at.slice(0, 10)
        : '';
    if (dayStr === todayUtc) {
      todayNetMoney += money;
      if (money < 0) {
        dailyLossesCount += 1;
      }
    }
  }

  return {
    consecutiveLosses,
    dailyLossesCount,
    dailyLossUsd: todayNetMoney < 0 ? parseFloat(Math.abs(todayNetMoney).toFixed(2)) : 0,
  };
}

function escapeCsvTextCell(value: string): string {
  const clean = value ?? '';
  // Guard against spreadsheet formula injection on text columns
  const safe = /^[=+\-@\t\r]/.test(clean) ? `'${clean}` : clean;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Builds an RFC-4180 CSV export string for VIP journal exports.
 */
export function buildJournalCsv(entries: readonly JournalEntry[]): string {
  const header = [
    'id',
    'created_at',
    'asset',
    'platform',
    'direction',
    'stake_or_lots',
    'entry',
    'exit',
    'result_money',
    'result_r',
    'followed_plan',
    'notes',
  ].join(',');

  const lines = entries.map((e) =>
    [
      escapeCsvTextCell(String(e.id)),
      escapeCsvTextCell(String(e.created_at)),
      escapeCsvTextCell(String(e.asset)),
      escapeCsvTextCell(String(e.platform)),
      escapeCsvTextCell(String(e.direction)),
      String(e.stake_or_lots),
      String(e.entry),
      String(e.exit),
      String(e.result_money),
      e.result_r === null || e.result_r === undefined ? '' : String(e.result_r),
      e.followed_plan ? 'true' : 'false',
      escapeCsvTextCell(String(e.notes || '')),
    ].join(',')
  );

  return [header, ...lines].join('\n');
}
