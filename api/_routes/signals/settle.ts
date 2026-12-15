import crypto from 'node:crypto';
import WebSocket from 'ws';
import { z } from 'zod';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { authenticateRequest } from '../../_lib/auth.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import { captureApiError, recordCronRun } from '../../_lib/sentry.js';
import {
  MT5_TIMEOUT_SECONDS,
  evaluateEntryIntegrity,
  isSyntheticAssetName,
  resolveBinaryExpiryEpoch,
  resolveBinarySettlement,
  resolveMt5Settlement,
  resolveSignalProfile,
  type M5CandleBar,
  type SettledOutcome,
  type SignalRecordForSettlement,
} from '../../_lib/settlement.js';

/**
 * api/signals/settle.ts — Server-authoritative signal settlement & integrity audit.
 *
 * - Binary signals: fetches exact expiry tick from Deriv (`ticks_history`, start=end=expiry, count=1)
 *   and writes WIN / LOSS / DRAW (exact tie is DRAW and counts as loss in public statistics).
 * - MT5 signals: evaluates subsequent M5 candles chronologically for SL vs TP1 (SL wins if both
 *   occur in the same M5 candle), or expires at market close after 48 hours.
 * - Integrity check: flags any signal whose entry_price differs from market price at created_at
 *   by > 0.3 ATR (verified from candles_cache / Deriv M5 bars). Flagged rows are excluded from stats.
 * - Idempotent: already-settled signals are never overwritten; conditional update guards on
 *   `settled_at IS NULL`. Users can never write outcomes.
 * - Vercel Cron: scheduled every 15 minutes (`*\/15 * * * *`) in vercel.json (switch to daily
 *   `0 3 * * *` if deploying on Vercel Hobby tier).
 */

const DERIV_PUBLIC_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';
const WS_TIMEOUT_MS = 14_000;

const SYMBOL_ALIASES: Record<string, string> = {
  'EUR/USD': 'frxEURUSD',
  'GBP/USD': 'frxGBPUSD',
  'USD/JPY': 'frxUSDJPY',
  'AUD/USD': 'frxAUDUSD',
  'USD/CAD': 'frxUSDCAD',
  'USD/CHF': 'frxUSDCHF',
  'GBP/JPY': 'frxGBPJPY',
  'EUR/JPY': 'frxEURJPY',
  'GOLD (XAU)': 'frxXAUUSD',
  'GOLD (XAU/USD)': 'frxXAUUSD',
  'XAU/USD': 'frxXAUUSD',
  'BTC/USD': 'cryBTCUSD',
  'ETH/USD': 'cryETHUSD',
  'VOL 100': 'R_100',
  'VOL 75': 'R_75',
  'VOL 50': 'R_50',
  'VOL 25': 'R_25',
  'VOL 10': 'R_10',
  'VOL 100 (1S)': '1HZ100V',
};

export function normalizeAssetToDerivSymbol(asset: string): string {
  const clean = String(asset || '').trim();
  if (!clean) return clean;
  const upper = clean.toUpperCase();
  if (SYMBOL_ALIASES[upper]) return SYMBOL_ALIASES[upper];
  return clean;
}

const SettleRequestSchema = z
  .object({
    signalId: z.string().uuid().optional(),
    signalIds: z.array(z.string().uuid()).max(25).optional(),
  })
  .strict();

function constantTimeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isAuthorizedCron(req: any): boolean {
  const secret = (process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  const headers = req.headers || {};
  const authHeader = headers['authorization'] || headers['Authorization'];
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token && constantTimeMatch(token, secret)) return true;
  }
  const cronHeader = headers['x-cron-secret'];
  if (typeof cronHeader === 'string' && cronHeader.trim()) {
    if (constantTimeMatch(cronHeader.trim(), secret)) return true;
  }
  return false;
}

export interface DerivMarketFetcher {
  fetchTickAtEpoch(symbol: string, epochSec: number): Promise<number | null>;
  fetchM5Candles(symbol: string, startSec: number, endSec: number): Promise<M5CandleBar[]>;
}

async function sendDerivWsRequest(payload: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    let finished = false;
    let ws: WebSocket | null = null;

    const cleanup = (err?: Error, data?: any) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        if (ws && ws.readyState === WebSocket.OPEN) ws.close();
        else if (ws) ws.terminate();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(data);
    };

    const timer = setTimeout(() => {
      cleanup(new Error('Deriv WebSocket request timed out'));
    }, WS_TIMEOUT_MS);

    try {
      ws = new WebSocket(DERIV_PUBLIC_WS);
    } catch (err: any) {
      cleanup(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const reqId = 1;
    ws.on('open', () => {
      if (!ws || finished) return;
      ws.send(JSON.stringify({ ...payload, req_id: reqId }));
    });

    ws.on('message', (raw) => {
      if (finished) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.req_id !== reqId) return;
        if (msg.error) {
          cleanup(new Error(msg.error.message || 'Deriv API error'));
          return;
        }
        cleanup(undefined, msg);
      } catch {
        // ignore non-json
      }
    });

    ws.on('error', (err) => {
      cleanup(err instanceof Error ? err : new Error('Deriv WebSocket error'));
    });

    ws.on('close', () => {
      if (!finished) cleanup(new Error('Deriv WebSocket closed prematurely'));
    });
  });
}

export function createLiveDerivMarketFetcher(): DerivMarketFetcher {
  return {
    async fetchTickAtEpoch(symbol: string, epochSec: number): Promise<number | null> {
      try {
        // Primary query per Stage 4C spec: start=end=expiry, count=1
        const exactResp = await sendDerivWsRequest({
          ticks_history: symbol,
          style: 'ticks',
          start: epochSec,
          end: epochSec,
          count: 1,
        });
        const exactPrices = Array.isArray(exactResp?.history?.prices) ? exactResp.history.prices : [];
        if (exactPrices.length > 0 && Number.isFinite(Number(exactPrices[0]))) {
          return Number(exactPrices[0]);
        }

        // Fallback if no tick landed on exact second: latest tick within 60s before expiry
        const fallbackResp = await sendDerivWsRequest({
          ticks_history: symbol,
          style: 'ticks',
          start: Math.max(1, epochSec - 60),
          end: epochSec,
          count: 1,
        });
        const fbPrices = Array.isArray(fallbackResp?.history?.prices) ? fallbackResp.history.prices : [];
        if (fbPrices.length > 0 && Number.isFinite(Number(fbPrices[fbPrices.length - 1]))) {
          return Number(fbPrices[fbPrices.length - 1]);
        }
        return null;
      } catch {
        return null;
      }
    },

    async fetchM5Candles(symbol: string, startSec: number, endSec: number): Promise<M5CandleBar[]> {
      try {
        const resp = await sendDerivWsRequest({
          ticks_history: symbol,
          style: 'candles',
          granularity: 300,
          start: Math.max(1, Math.floor(startSec)),
          end: Math.max(Math.floor(startSec) + 300, Math.floor(endSec)),
          adjust_start_time: 1,
        });
        const rawCandles: any[] = Array.isArray(resp?.candles) ? resp.candles : [];
        const bars: M5CandleBar[] = [];
        for (const c of rawCandles) {
          const openTime = Number(c?.epoch);
          const o = Number(c?.open);
          const h = Number(c?.high);
          const l = Number(c?.low);
          const cl = Number(c?.close);
          if (
            Number.isFinite(openTime) &&
            openTime > 0 &&
            Number.isFinite(o) &&
            Number.isFinite(h) &&
            Number.isFinite(l) &&
            Number.isFinite(cl)
          ) {
            bars.push({ open_time: openTime, o, h, l, c: cl });
          }
        }
        return bars.sort((a, b) => a.open_time - b.open_time);
      } catch {
        return [];
      }
    },
  };
}

export interface SettlementItemSummary {
  signalId: string;
  status: 'SETTLED' | 'ALREADY_SETTLED' | 'PENDING' | 'SKIPPED' | 'ERROR';
  outcome?: SettledOutcome | null;
  settlementPrice?: number | null;
  settledAt?: string | null;
  rMultiple?: number | null;
  integrityFlagged?: boolean;
  integrityReason?: string | null;
  reason?: string;
}

export interface SettleExecutionDeps {
  supabase: any;
  derivFetcher: DerivMarketFetcher;
  nowSec?: () => number;
}

async function loadCandlesForWindow(params: {
  supabase: any;
  derivFetcher: DerivMarketFetcher;
  derivSymbol: string;
  startSec: number;
  endSec: number;
  requiredCoverSec: number;
  isSynthetic: boolean;
}): Promise<M5CandleBar[]> {
  const { supabase, derivFetcher, derivSymbol, startSec, endSec, requiredCoverSec, isSynthetic } = params;

  const { data: cachedRows } = await supabase
    .from('candles_cache')
    .select('open_time, o, h, l, c')
    .eq('symbol', derivSymbol)
    .eq('tf', 'M5')
    .gte('open_time', Math.floor(startSec))
    .lte('open_time', Math.floor(endSec))
    .order('open_time', { ascending: true });

  const cached: M5CandleBar[] = Array.isArray(cachedRows)
    ? cachedRows.map((r: any) => ({
        open_time: Number(r.open_time),
        o: Number(r.o),
        h: Number(r.h),
        l: Number(r.l),
        c: Number(r.c),
      }))
    : [];

  const hasCoverForEntry = cached.some(
    (c) => c.open_time <= requiredCoverSec && requiredCoverSec < c.open_time + 300
  );
  const newestCachedEnd = cached.length > 0 ? cached[cached.length - 1].open_time + 300 : 0;
  const needsRemote =
    cached.length < 15 || !hasCoverForEntry || newestCachedEnd < Math.floor(endSec) - 600;

  if (!needsRemote) {
    return cached;
  }

  const remote = await derivFetcher.fetchM5Candles(derivSymbol, startSec, endSec);
  if (remote.length === 0) {
    return cached;
  }

  // Upsert non-synthetic remote M5 candles into candles_cache for shared auditability
  if (!isSynthetic) {
    const upsertPayload = remote.map((b) => ({
      symbol: derivSymbol,
      tf: 'M5',
      open_time: b.open_time,
      o: b.o,
      h: b.h,
      l: b.l,
      c: b.c,
    }));
    for (let i = 0; i < upsertPayload.length; i += 500) {
      await supabase
        .from('candles_cache')
        .upsert(upsertPayload.slice(i, i + 500), { onConflict: 'symbol,tf,open_time' });
    }
  }

  const byTime = new Map<number, M5CandleBar>();
  for (const bar of cached) byTime.set(bar.open_time, bar);
  for (const bar of remote) byTime.set(bar.open_time, bar);
  return Array.from(byTime.values()).sort((a, b) => a.open_time - b.open_time);
}

export async function settleSingleSignalRecord(
  row: SignalRecordForSettlement,
  deps: SettleExecutionDeps
): Promise<SettlementItemSummary> {
  const { supabase, derivFetcher } = deps;
  const nowSec = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);

  // Strict idempotency: never re-settle or overwrite an already-settled signal
  if (row.settled_at && (row.outcome === 'WIN' || row.outcome === 'LOSS' || row.outcome === 'DRAW')) {
    return {
      signalId: row.id,
      status: 'ALREADY_SETTLED',
      outcome: row.outcome,
      settlementPrice: row.settlement_price ?? null,
      settledAt: row.settled_at ?? null,
      rMultiple: row.r_multiple ?? null,
      integrityFlagged: Boolean(row.integrity_flagged),
      integrityReason: row.integrity_reason ?? null,
      reason: 'Already settled on server.',
    };
  }

  const dir = String(row.direction || '').toUpperCase();
  if (dir === 'WAIT' || !['CALL', 'PUT', 'BUY', 'SELL'].includes(dir)) {
    return {
      signalId: row.id,
      status: 'SKIPPED',
      reason: 'WAIT signals are never settled as trade outcomes.',
    };
  }

  const derivSymbol = normalizeAssetToDerivSymbol(row.asset);
  const isSynthetic =
    isSyntheticAssetName(row.asset) ||
    isSyntheticAssetName(derivSymbol) ||
    row.inputs_snapshot?.market === 'synthetic_index';
  const profile = resolveSignalProfile(row);
  const createdMs = Date.parse(row.created_at);
  const createdAtSec = Number.isFinite(createdMs) ? Math.floor(createdMs / 1000) : nowSec;
  const entryPrice = Number(row.entry_price);

  if (profile === 'BINARY_QUICK') {
    const expiryEpoch = resolveBinaryExpiryEpoch(row);
    if (nowSec < expiryEpoch) {
      return {
        signalId: row.id,
        status: 'PENDING',
        reason: `Waiting for binary expiry (${expiryEpoch - nowSec}s remaining).`,
      };
    }

    const m5Candles = await loadCandlesForWindow({
      supabase,
      derivFetcher,
      derivSymbol,
      startSec: createdAtSec - 35 * 300,
      endSec: Math.max(expiryEpoch + 300, createdAtSec + 600),
      requiredCoverSec: createdAtSec,
      isSynthetic,
    });

    const expiryPrice = await derivFetcher.fetchTickAtEpoch(derivSymbol, expiryEpoch);
    if (expiryPrice === null || !Number.isFinite(expiryPrice) || expiryPrice <= 0) {
      return {
        signalId: row.id,
        status: 'PENDING',
        reason: 'Deriv expiry price unavailable yet; will retry on next sweep.',
      };
    }

    const integrity = evaluateEntryIntegrity({
      entryPrice,
      createdAtSec,
      m5Candles,
    });

    const settled = resolveBinarySettlement({
      direction: dir as 'CALL' | 'PUT',
      entryPrice,
      settlementPrice: expiryPrice,
      expiryEpochSec: expiryEpoch,
      payoutPct: row.payout_pct,
    });

    if (!settled.settled || !settled.outcome) {
      return {
        signalId: row.id,
        status: 'ERROR',
        reason: settled.settledReason,
      };
    }

    const settledAtIso = new Date((settled.settledAtSec ?? expiryEpoch) * 1000).toISOString();
    const { data: updated, error: updateErr } = await supabase
      .from('signals')
      .update({
        outcome: settled.outcome,
        settled_at: settledAtIso,
        settlement_price: settled.settlementPrice,
        r_multiple: settled.rMultiple,
        payout_pct: row.payout_pct ?? 85,
        expiry_epoch: expiryEpoch,
        settled_reason: settled.settledReason,
        outcome_source: 'server_deriv_ticks',
        integrity_flagged: integrity.flagged,
        integrity_reason: integrity.reason,
        verified_entry_price: integrity.referencePrice,
        entry_atr: integrity.atr,
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .is('settled_at', null)
      .select('id, outcome, settlement_price, settled_at, r_multiple, integrity_flagged, integrity_reason')
      .maybeSingle();

    if (updateErr) {
      return {
        signalId: row.id,
        status: 'ERROR',
        reason: updateErr.message,
      };
    }

    // If concurrent worker already settled this row between read & conditional write:
    if (!updated) {
      const { data: existing } = await supabase
        .from('signals')
        .select('id, outcome, settlement_price, settled_at, r_multiple, integrity_flagged, integrity_reason')
        .eq('id', row.id)
        .maybeSingle();
      return {
        signalId: row.id,
        status: 'ALREADY_SETTLED',
        outcome: (existing?.outcome as SettledOutcome) ?? settled.outcome,
        settlementPrice: existing?.settlement_price ?? settled.settlementPrice ?? null,
        settledAt: existing?.settled_at ?? settledAtIso,
        rMultiple: existing?.r_multiple ?? settled.rMultiple ?? null,
        integrityFlagged: Boolean(existing?.integrity_flagged ?? integrity.flagged),
        integrityReason: existing?.integrity_reason ?? integrity.reason,
        reason: 'Already settled by concurrent worker.',
      };
    }

    return {
      signalId: row.id,
      status: 'SETTLED',
      outcome: updated.outcome as SettledOutcome,
      settlementPrice: updated.settlement_price ?? settled.settlementPrice ?? null,
      settledAt: updated.settled_at ?? settledAtIso,
      rMultiple: updated.r_multiple ?? settled.rMultiple ?? null,
      integrityFlagged: Boolean(updated.integrity_flagged),
      integrityReason: updated.integrity_reason ?? null,
      reason: settled.settledReason,
    };
  }

  // MT5 settlement using M5 candles after creation
  const stopLoss = Number(row.stop_loss);
  const tp1 = Number(row.take_profit_1 ?? row.target_price);
  if (!Number.isFinite(stopLoss) || stopLoss <= 0 || !Number.isFinite(tp1) || tp1 <= 0) {
    return {
      signalId: row.id,
      status: 'SKIPPED',
      reason: 'MT5 signal lacks stop_loss or take_profit_1 levels.',
    };
  }

  const maxEndSec = Math.min(nowSec, createdAtSec + MT5_TIMEOUT_SECONDS + 600);
  const m5Candles = await loadCandlesForWindow({
    supabase,
    derivFetcher,
    derivSymbol,
    startSec: createdAtSec - 35 * 300,
    endSec: Math.max(maxEndSec, createdAtSec + 600),
    requiredCoverSec: createdAtSec,
    isSynthetic,
  });

  const integrity = evaluateEntryIntegrity({
    entryPrice,
    createdAtSec,
    m5Candles,
  });

  const mt5Res = resolveMt5Settlement({
    direction: dir as 'BUY' | 'SELL',
    entryPrice,
    stopLoss,
    takeProfit1: tp1,
    createdAtSec,
    nowSec,
    m5Candles,
  });

  if (!mt5Res.settled || !mt5Res.outcome) {
    // Persist integrity flag early if entry price was forged, even while trade remains open
    if (integrity.flagged && !row.integrity_flagged) {
      await supabase
        .from('signals')
        .update({
          integrity_flagged: true,
          integrity_reason: integrity.reason,
          verified_entry_price: integrity.referencePrice,
          entry_atr: integrity.atr,
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id);
    }
    return {
      signalId: row.id,
      status: 'PENDING',
      integrityFlagged: integrity.flagged,
      integrityReason: integrity.reason,
      reason: mt5Res.settledReason,
    };
  }

  const settledAtIso = new Date((mt5Res.settledAtSec ?? nowSec) * 1000).toISOString();
  const { data: updated, error: updateErr } = await supabase
    .from('signals')
    .update({
      outcome: mt5Res.outcome,
      settled_at: settledAtIso,
      settlement_price: mt5Res.settlementPrice,
      r_multiple: mt5Res.rMultiple,
      settled_reason: mt5Res.settledReason,
      outcome_source: 'server_candles_m5',
      integrity_flagged: integrity.flagged,
      integrity_reason: integrity.reason,
      verified_entry_price: integrity.referencePrice,
      entry_atr: integrity.atr,
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id)
    .is('settled_at', null)
    .select('id, outcome, settlement_price, settled_at, r_multiple, integrity_flagged, integrity_reason')
    .maybeSingle();

  if (updateErr) {
    return {
      signalId: row.id,
      status: 'ERROR',
      reason: updateErr.message,
    };
  }

  if (!updated) {
    const { data: existing } = await supabase
      .from('signals')
      .select('id, outcome, settlement_price, settled_at, r_multiple, integrity_flagged, integrity_reason')
      .eq('id', row.id)
      .maybeSingle();
    return {
      signalId: row.id,
      status: 'ALREADY_SETTLED',
      outcome: (existing?.outcome as SettledOutcome) ?? mt5Res.outcome,
      settlementPrice: existing?.settlement_price ?? mt5Res.settlementPrice ?? null,
      settledAt: existing?.settled_at ?? settledAtIso,
      rMultiple: existing?.r_multiple ?? mt5Res.rMultiple ?? null,
      integrityFlagged: Boolean(existing?.integrity_flagged ?? integrity.flagged),
      integrityReason: existing?.integrity_reason ?? integrity.reason,
      reason: 'Already settled by concurrent worker.',
    };
  }

  return {
    signalId: row.id,
    status: 'SETTLED',
    outcome: updated.outcome as SettledOutcome,
    settlementPrice: updated.settlement_price ?? mt5Res.settlementPrice ?? null,
    settledAt: updated.settled_at ?? settledAtIso,
    rMultiple: updated.r_multiple ?? mt5Res.rMultiple ?? null,
    integrityFlagged: Boolean(updated.integrity_flagged),
    integrityReason: updated.integrity_reason ?? null,
    reason: mt5Res.settledReason,
  };
}

export function createSettleHandler(overrideDeps?: {
  getAdmin?: () => any;
  authFn?: (req: any) => Promise<{ userId: number } | null>;
  rateLimitFn?: (key: string, max: number, windowSec: number, failClosed: boolean) => Promise<{ allowed: boolean; error?: string }>;
  derivFetcher?: DerivMarketFetcher;
  nowSec?: () => number;
}) {
  return async function handler(req: any, res: any) {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    const rawBody =
      req.method === 'POST'
        ? typeof req.body === 'string'
          ? (() => {
              try {
                return JSON.parse(req.body);
              } catch {
                return null;
              }
            })()
          : req.body ?? {}
        : {
            ...(req.query?.signalId ? { signalId: String(req.query.signalId) } : {}),
          };

    if (rawBody === null) {
      return res.status(400).json({ ok: false, error: 'Malformed JSON body.' });
    }

    // Strictly reject any attempt to supply client outcome overrides
    if (
      rawBody &&
      typeof rawBody === 'object' &&
      ('outcome' in rawBody || 'settlement_price' in rawBody || 'r_multiple' in rawBody)
    ) {
      return res.status(400).json({
        ok: false,
        error: 'Outcomes are verified exclusively by the server and cannot be supplied by clients.',
      });
    }

    const parsed = SettleRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: parsed.error.issues[0]?.message || 'Invalid settle request parameters.',
      });
    }

    const isCron = isAuthorizedCron(req);
    let callerUserId: number | null = null;

    if (!isCron) {
      const authFn = overrideDeps?.authFn ?? authenticateRequest;
      const auth = await authFn(req);
      if (!auth || !auth.userId) {
        return res.status(401).json({
          ok: false,
          error: 'Unauthorized: Valid session token or CRON_SECRET required.',
        });
      }
      callerUserId = auth.userId;

      const rlFn = overrideDeps?.rateLimitFn ?? checkRateLimit;
      const rl = await rlFn(`settle:user:${callerUserId}`, 30, 60, true);
      if (!rl.allowed) {
        return res.status(429).json({
          ok: false,
          error: rl.error || 'Too many settlement requests. Please wait shortly.',
        });
      }
    }

    const supabase = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();
    const derivFetcher = overrideDeps?.derivFetcher ?? createLiveDerivMarketFetcher();
    const targetIds = Array.from(
      new Set([
        ...(parsed.data.signalId ? [parsed.data.signalId] : []),
        ...(parsed.data.signalIds || []),
      ])
    );

    const selectCols =
      'id, user_id, asset, timeframe, direction, entry_price, target_price, stop_loss, take_profit_1, take_profit_2, profile, expiry, strength, payout_pct, expiry_epoch, created_at, settled_at, outcome, settlement_price, r_multiple, settled_reason, integrity_flagged, integrity_reason, inputs_snapshot';

    let rows: SignalRecordForSettlement[] = [];

    if (targetIds.length > 0) {
      let query = supabase.from('signals').select(selectCols).in('id', targetIds);
      if (!isCron && callerUserId !== null) {
        query = query.eq('user_id', callerUserId);
      }
      const { data, error } = await query;
      if (error) {
        return res.status(500).json({ ok: false, error: 'Failed to load signals for settlement.' });
      }
      rows = Array.isArray(data) ? data : [];
      if (rows.length === 0 && !isCron) {
        return res.status(404).json({ ok: false, error: 'No matching signal found for your account.' });
      }
    } else {
      let query = supabase
        .from('signals')
        .select(selectCols)
        .is('settled_at', null)
        .in('direction', ['CALL', 'PUT', 'BUY', 'SELL'])
        .order('created_at', { ascending: true })
        .limit(isCron ? 40 : 20);

      if (!isCron && callerUserId !== null) {
        query = query.eq('user_id', callerUserId);
      }

      const { data, error } = await query;
      if (error) {
        return res.status(500).json({ ok: false, error: 'Failed to query pending signals.' });
      }
      rows = Array.isArray(data) ? data : [];
    }

    const startedAt = Date.now();
    const results: SettlementItemSummary[] = [];
    try {
      for (const row of rows) {
        const summary = await settleSingleSignalRecord(row, {
          supabase,
          derivFetcher,
          nowSec: overrideDeps?.nowSec,
        });
        results.push(summary);
      }
      const settledCount = results.filter((r) => r.status === 'SETTLED').length;
      if (isCron && !overrideDeps?.getAdmin) {
        await recordCronRun('signals_settle', 'OK', Date.now() - startedAt, {
          processed: results.length,
          settledCount,
        });
      }
      return res.status(200).json({
        ok: true,
        mode: isCron ? 'cron_sweep' : 'user_trigger',
        processed: results.length,
        settledCount,
        results,
      });
    } catch (err: any) {
      if (!overrideDeps?.getAdmin) {
        await captureApiError(err, { source: isCron ? 'cron' : 'api', route: '/api/signals/settle' });
        if (isCron) {
          await recordCronRun('signals_settle', 'ERROR', Date.now() - startedAt, {
            error: err?.message || 'Settlement failure',
          });
        }
      }
      return res.status(500).json({ ok: false, error: 'Signal settlement failed.' });
    }
  };
}

export default createSettleHandler();
