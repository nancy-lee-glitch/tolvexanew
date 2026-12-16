import type { SignalHistoryItem } from '../types.ts';
import type { UserSignalHistoryRow } from './performanceHistory.ts';

export const HISTORY_STORAGE_PREFIX = 'pulsetrade_signal_history';
export const LEGACY_HISTORY_STORAGE_KEY = 'pulsetrade_signal_history';
export const MAX_SCOPED_HISTORY_ITEMS = 50;
export const MAX_SETTLEMENT_POLL_ATTEMPTS = 20;
export const SETTLEMENT_POLL_INTERVAL_MS = 60_000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

export function getSignalHistoryStorageKey(userId?: number | null): string {
  if (typeof userId === 'number' && Number.isFinite(userId) && userId > 0) {
    return `${HISTORY_STORAGE_PREFIX}:${userId}`;
  }
  return `${HISTORY_STORAGE_PREFIX}:guest`;
}

export function readScopedSignalHistory(
  userId?: number | null,
  storage: StorageLike | null = getDefaultStorage()
): SignalHistoryItem[] {
  if (!storage) return [];
  try {
    const key = getSignalHistoryStorageKey(userId);
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_SCOPED_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

export function writeScopedSignalHistory(
  items: SignalHistoryItem[],
  userId?: number | null,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    const key = getSignalHistoryStorageKey(userId);
    const trimmed = Array.isArray(items) ? items.slice(0, MAX_SCOPED_HISTORY_ITEMS) : [];
    storage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Storage quota or unavailable
  }
}

export function clearScopedSignalHistory(
  userId?: number | null,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(getSignalHistoryStorageKey(userId));
    storage.removeItem(LEGACY_HISTORY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function parseExpiryDurationSeconds(expiryOrTimeframe?: string): number {
  const clean = String(expiryOrTimeframe || '').trim().toLowerCase();
  if (!clean) return 60;
  const secMatch = clean.match(/^(\d+)\s*s$/);
  if (secMatch) return Math.max(5, Number(secMatch[1]));
  const minMatch = clean.match(/^(\d+)\s*m$/);
  if (minMatch) return Math.max(60, Number(minMatch[1]) * 60);
  const hrMatch = clean.match(/^(\d+)\s*h$/);
  if (hrMatch) return Math.max(3600, Number(hrMatch[1]) * 3600);
  return 60;
}

export function resolveBinaryExpiryMs(item: {
  generatedAt: number;
  entryEpoch?: number | null;
  expiryEpoch?: number | null;
  expiry?: string;
  timeframe?: string;
}): number {
  if (typeof item.expiryEpoch === 'number' && Number.isFinite(item.expiryEpoch) && item.expiryEpoch > 0) {
    return item.expiryEpoch * 1000;
  }
  const durSec = parseExpiryDurationSeconds(item.expiry || item.timeframe);
  const entryMs =
    typeof item.entryEpoch === 'number' && Number.isFinite(item.entryEpoch) && item.entryEpoch > 0
      ? item.entryEpoch * 1000
      : (item.generatedAt || Date.now()) + 6000;
  return entryMs + durSec * 1000;
}

export function formatTimeHHMM(epochMsOrIso: number | string | null | undefined): string {
  if (epochMsOrIso === null || epochMsOrIso === undefined || epochMsOrIso === '') return '—';
  const d = typeof epochMsOrIso === 'number' ? new Date(epochMsOrIso) : new Date(epochMsOrIso);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatTimeHHMMSS(epochMsOrIso: number | string | null | undefined): string {
  if (epochMsOrIso === null || epochMsOrIso === undefined || epochMsOrIso === '') return '—';
  const d = typeof epochMsOrIso === 'number' ? new Date(epochMsOrIso) : new Date(epochMsOrIso);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function getSignalStatusLabel(
  item: {
    direction?: string;
    outcome?: string | null;
    integrityFlagged?: boolean;
    platformProfile?: string;
    expiry?: string;
    timeframe?: string;
    generatedAt: number;
    expiryEpoch?: number | null;
  },
  isAuthenticated: boolean,
  nowMs: number = Date.now()
): string {
  if (item.integrityFlagged) {
    return 'FLAGGED (EXCLUDED)';
  }
  if (item.outcome === 'WIN') {
    return 'WON';
  }
  if (item.outcome === 'LOSS') {
    return 'LOST';
  }
  if (item.outcome === 'DRAW') {
    return 'DRAW (LOSS)';
  }
  if (!isAuthenticated) {
    return 'Not recorded — sign in to verify';
  }
  const dir = String(item.direction || '').toUpperCase();
  const isMt5 = item.platformProfile === 'MT5' || dir === 'BUY' || dir === 'SELL';
  if (isMt5) {
    return 'Open — closes at TP1, SL, or after 48 h';
  }
  const expiryMs = resolveBinaryExpiryMs(item);
  if (expiryMs > nowMs) {
    return `Running — ends ${formatTimeHHMM(expiryMs)}`;
  }
  return 'Checking price…';
}

export function mapServerRowToSignalHistoryItem(
  row: UserSignalHistoryRow,
  existingSparkline: number[] = []
): SignalHistoryItem {
  const createdMs = Date.parse(row.created_at);
  return {
    id: row.id,
    serverSignalId: row.id,
    asset: row.asset,
    platform: row.platform || (row.profile === 'MT5' ? 'MT5' : 'Deriv / Binary'),
    platformProfile: row.profile,
    timeframe: row.timeframe,
    expiry: row.expiry || undefined,
    direction: row.direction,
    entryPrice: row.entry_price,
    entryEpoch: row.entry_epoch ?? null,
    entrySource: row.entry_source ?? null,
    targetPrice: row.take_profit_1 ?? undefined,
    strength: row.strength ?? undefined,
    generatedAt: Number.isFinite(createdMs) ? createdMs : Date.now(),
    outcome: row.outcome ?? 'PENDING',
    settlementPrice: row.settlement_price ?? undefined,
    rMultiple: row.r_multiple ?? null,
    integrityFlagged: row.integrity_flagged,
    expiryEpoch: row.expiry_epoch ?? null,
    settledAt: row.settled_at ?? null,
    userResult: row.user_result ?? null,
    userResultAt: row.user_result_at ?? null,
    sparkline: existingSparkline,
  };
}

/**
 * Merges authoritative server history (latest 50) with any still-in-flight local rows
 * whose serverSignalId has not yet been returned from the server query.
 */
export function mergeServerAndLocalHistory(
  serverRows: readonly UserSignalHistoryRow[],
  localItems: readonly SignalHistoryItem[],
  limit: number = MAX_SCOPED_HISTORY_ITEMS
): SignalHistoryItem[] {
  const localByServerId = new Map<string, SignalHistoryItem>();
  for (const item of localItems) {
    if (item.serverSignalId) {
      localByServerId.set(item.serverSignalId, item);
    }
  }

  const serverIds = new Set<string>();
  const merged: SignalHistoryItem[] = [];

  for (const row of serverRows.slice(0, limit)) {
    serverIds.add(row.id);
    const prevLocal = localByServerId.get(row.id);
    merged.push(mapServerRowToSignalHistoryItem(row, prevLocal?.sparkline || []));
  }

  for (const local of localItems) {
    if (local.serverSignalId && !serverIds.has(local.serverSignalId)) {
      merged.push(local);
    }
  }

  return merged
    .sort((a, b) => (b.generatedAt || 0) - (a.generatedAt || 0))
    .slice(0, limit);
}

export function isSignalEligibleForSettlementPoll(
  item: SignalHistoryItem,
  nowMs: number = Date.now()
): boolean {
  if (!item.serverSignalId) return false;
  if (item.direction === 'WAIT') return false;
  if (item.outcome === 'WIN' || item.outcome === 'LOSS' || item.outcome === 'DRAW') {
    return false;
  }
  const dir = String(item.direction || '').toUpperCase();
  const isMt5 = item.platformProfile === 'MT5' || dir === 'BUY' || dir === 'SELL';
  if (isMt5) return true;
  if (
    typeof item.entryEpoch === 'number' &&
    item.entryEpoch > 0 &&
    item.entrySource !== 'server' &&
    item.entryEpoch * 1000 <= nowMs
  ) {
    return true;
  }
  const expiryMs = resolveBinaryExpiryMs(item);
  return expiryMs <= nowMs;
}

export interface SettlementPollResultItem {
  signalId: string;
  status: 'SETTLED' | 'ALREADY_SETTLED' | 'PENDING' | 'SKIPPED' | 'ERROR';
  outcome?: 'WIN' | 'LOSS' | 'DRAW' | null;
  entryEpoch?: number | null;
  entryPrice?: number | null;
  entrySource?: 'server' | 'client' | null;
  settlementPrice?: number | null;
  settledAt?: string | null;
  rMultiple?: number | null;
  integrityFlagged?: boolean;
}

export async function runSettlementPollingPass(params: {
  items: SignalHistoryItem[];
  attemptsBySignalId: Map<string, number>;
  requestSettle: (signalId?: string) => Promise<{
    ok: boolean;
    results: SettlementPollResultItem[];
  }>;
  nowMs?: number;
  maxAttempts?: number;
}): Promise<{
  items: SignalHistoryItem[];
  polledIds: string[];
  newlySettled: Array<{ item: SignalHistoryItem; outcome: 'WIN' | 'LOSS' | 'DRAW' }>;
}> {
  const {
    items,
    attemptsBySignalId,
    requestSettle,
    nowMs = Date.now(),
    maxAttempts = MAX_SETTLEMENT_POLL_ATTEMPTS,
  } = params;

  const eligible = items.filter((item) => {
    if (!isSignalEligibleForSettlementPoll(item, nowMs)) return false;
    const sid = item.serverSignalId!;
    return (attemptsBySignalId.get(sid) ?? 0) < maxAttempts;
  });

  if (eligible.length === 0) {
    return { items, polledIds: [], newlySettled: [] };
  }

  const polledIds: string[] = [];
  const matchMap = new Map<string, SettlementPollResultItem>();

  for (const item of eligible) {
    const sid = item.serverSignalId!;
    attemptsBySignalId.set(sid, (attemptsBySignalId.get(sid) ?? 0) + 1);
    polledIds.push(sid);
    try {
      const res = await requestSettle(sid);
      if (res?.results) {
        for (const r of res.results) {
          if (r?.signalId) matchMap.set(r.signalId, r);
        }
      }
    } catch {
      // Ignore transient poll errors; next pass can retry up to maxAttempts
    }
  }

  const newlySettled: Array<{ item: SignalHistoryItem; outcome: 'WIN' | 'LOSS' | 'DRAW' }> = [];
  const nextItems = items.map((item) => {
    if (!item.serverSignalId) return item;
    const match = matchMap.get(item.serverSignalId);
    if (!match) return item;
    if (
      (match.status === 'SETTLED' || match.status === 'ALREADY_SETTLED') &&
      (match.outcome === 'WIN' || match.outcome === 'LOSS' || match.outcome === 'DRAW')
    ) {
      const updatedItem: SignalHistoryItem = {
        ...item,
        entryEpoch: match.entryEpoch ?? item.entryEpoch,
        entryPrice: typeof match.entryPrice === 'number' && match.entryPrice > 0 ? match.entryPrice : item.entryPrice,
        entrySource: match.entrySource ?? item.entrySource,
        outcome: match.outcome,
        settlementPrice:
          typeof match.settlementPrice === 'number' ? match.settlementPrice : item.settlementPrice,
        settledAt: match.settledAt ?? item.settledAt ?? new Date(nowMs).toISOString(),
        rMultiple: typeof match.rMultiple === 'number' ? match.rMultiple : item.rMultiple,
        integrityFlagged: Boolean(match.integrityFlagged),
      };
      if (item.outcome !== match.outcome) {
        newlySettled.push({ item: updatedItem, outcome: match.outcome });
      }
      return updatedItem;
    }
    if (match.status === 'PENDING' && (typeof match.entryPrice === 'number' || match.entrySource)) {
      return {
        ...item,
        entryEpoch: match.entryEpoch ?? item.entryEpoch,
        entryPrice: typeof match.entryPrice === 'number' && match.entryPrice > 0 ? match.entryPrice : item.entryPrice,
        entrySource: match.entrySource ?? item.entrySource,
      };
    }
    return item;
  });

  return { items: nextItems, polledIds, newlySettled };
}
