import { z } from 'zod';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { authenticateRequest } from '../../_lib/auth.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import {
  ENTRY_LOCK_DELAY_SECONDS,
  ENTRY_TICK_TIMEOUT_MS,
  fetchTickAtEpochWithTimeout,
  isSyntheticAssetName,
  parseExpirySeconds,
  resolveSignalProfile,
} from '../../_lib/settlement.js';
import { createLiveDerivMarketFetcher, normalizeAssetToDerivSymbol, type DerivMarketFetcher } from './settle.js';

const MAX_BODY_BYTES = 32 * 1024;
const MAX_INPUTS_SNAPSHOT_BYTES = 8 * 1024;
const MAX_CONFLUENCE_ITEMS = 12;
const MAX_CONFLUENCE_ITEM_CHARS = 200;

const SignalLogSchema = z.object({
  asset: z.string().min(1).max(64),
  timeframe: z.string().min(1).max(16),
  direction: z.enum(['CALL', 'PUT', 'BUY', 'SELL', 'WAIT']),
  order_kind: z.enum(['MARKET', 'LIMIT']).optional(),
  entry_price: z.number().nonnegative(),
  target_price: z.number().positive().optional().nullable(),
  stop_loss: z.number().positive().optional().nullable(),
  take_profit_1: z.number().positive().optional().nullable(),
  take_profit_2: z.number().positive().optional().nullable(),
  confidence: z.number().min(0).max(100).optional().default(0),
  confluence_factors: z.array(z.string().max(MAX_CONFLUENCE_ITEM_CHARS)).max(MAX_CONFLUENCE_ITEMS).optional(),
  setup_name: z.string().max(128).optional(),
  engine: z.string().max(64).optional(),
  profile: z.enum(['BINARY_QUICK', 'MT5']).optional(),
  platform: z.string().max(64).optional(),
  expiry: z.string().max(16).optional().nullable(),
  strength: z.enum(['Low', 'Medium', 'High']).optional(),
  inputs_snapshot: z.record(z.string(), z.unknown()).optional(),
  conditions_override: z
    .object({
      overridden: z.boolean(),
      level: z.enum(['NOT_ADVISED', 'CAUTION']).optional(),
      reasonCodes: z.array(z.string().min(1).max(48)).max(20),
      overriddenAt: z.string().max(64).optional(),
    })
    .optional(),
  feed_source: z.string().max(256).optional(),
  valid_until: z.string().optional().nullable(),
});

export interface SignalLogDeps {
  getAdmin?: () => any;
  authFn?: (req: any) => Promise<{ userId: number } | null>;
  rateLimitFn?: (key: string, max: number, windowSec: number, failClosed: boolean) => Promise<{ allowed: boolean; error?: string }>;
  derivFetcher?: DerivMarketFetcher;
  nowMs?: () => number;
}

export function createSignalLogHandler(overrideDeps?: SignalLogDeps) {
  return async function handler(req: any, res: any) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    // 0. Enforce strict payload size ceilings (413 Payload Too Large)
    let rawBodyObj: Record<string, unknown> | null = null;
    try {
      if (typeof req.body === 'string') {
        if (Buffer.byteLength(req.body, 'utf8') > MAX_BODY_BYTES) {
          return res.status(413).json({ ok: false, error: 'Signal payload exceeds maximum allowed size.' });
        }
        rawBodyObj = JSON.parse(req.body);
      } else if (req.body && typeof req.body === 'object') {
        const serialized = JSON.stringify(req.body);
        if (Buffer.byteLength(serialized, 'utf8') > MAX_BODY_BYTES) {
          return res.status(413).json({ ok: false, error: 'Signal payload exceeds maximum allowed size.' });
        }
        rawBodyObj = req.body as Record<string, unknown>;
      }
    } catch {
      return res.status(400).json({ ok: false, error: 'Malformed JSON signal payload.' });
    }

    if (rawBodyObj) {
      if (rawBodyObj.inputs_snapshot !== undefined && rawBodyObj.inputs_snapshot !== null) {
        const snapshotBytes = Buffer.byteLength(JSON.stringify(rawBodyObj.inputs_snapshot), 'utf8');
        if (snapshotBytes > MAX_INPUTS_SNAPSHOT_BYTES) {
          return res.status(413).json({
            ok: false,
            error: 'inputs_snapshot exceeds the 8 KB serialized limit.',
          });
        }
      }

      if (Array.isArray(rawBodyObj.confluence_factors)) {
        if (
          rawBodyObj.confluence_factors.length > MAX_CONFLUENCE_ITEMS ||
          rawBodyObj.confluence_factors.some(
            (item) => typeof item === 'string' && item.length > MAX_CONFLUENCE_ITEM_CHARS
          )
        ) {
          return res.status(413).json({
            ok: false,
            error: 'confluence_factors exceeds 12 items of 200 characters max.',
          });
        }
      }
    }

    // 1. Zod input validation (strips/ignores client created_at)
    const parseResult = SignalLogSchema.safeParse(rawBodyObj ?? req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        ok: false,
        error: parseResult.error.issues[0]?.message || 'Invalid signal data payload',
      });
    }

    const payload = parseResult.data;

    // Reject WAIT signals that carry a stop_loss or price targets
    if (
      payload.direction === 'WAIT' &&
      (payload.stop_loss != null ||
        payload.target_price != null ||
        payload.take_profit_1 != null ||
        payload.take_profit_2 != null)
    ) {
      return res.status(400).json({
        ok: false,
        error: 'WAIT signals cannot carry stop_loss or target price fields.',
      });
    }

    const resolvedProfile = resolveSignalProfile({
      profile: payload.profile ?? null,
      direction: payload.direction,
    });

    // Reject unsupported binary expiries (> 60m or 0m) upfront
    let binaryDurationSec: number | null = null;
    if (resolvedProfile === 'BINARY_QUICK' && payload.direction !== 'WAIT') {
      try {
        binaryDurationSec = parseExpirySeconds(payload.expiry || payload.timeframe);
      } catch (err: any) {
        return res.status(400).json({
          ok: false,
          error: err?.message || 'Unsupported binary expiry window.',
        });
      }
    }

    const mergedInputsSnapshot: Record<string, unknown> = {
      ...(payload.inputs_snapshot || {}),
      ...(payload.conditions_override
        ? { conditions_override: payload.conditions_override }
        : {}),
    };

    // Re-verify serialized inputs_snapshot after parsing & override merge
    const parsedSnapshotBytes = Buffer.byteLength(JSON.stringify(mergedInputsSnapshot), 'utf8');
    if (parsedSnapshotBytes > MAX_INPUTS_SNAPSHOT_BYTES) {
      return res.status(413).json({
        ok: false,
        error: 'inputs_snapshot exceeds the 8 KB serialized limit.',
      });
    }

    // 2. Authentication check: derive user_id from verified token, reject unauthenticated
    const authFn = overrideDeps?.authFn ?? authenticateRequest;
    const auth = await authFn(req);
    if (!auth || !auth.userId) {
      return res.status(401).json({
        ok: false,
        error: 'Unauthorized: Authentication required to record signals.',
      });
    }
    const verifiedUserId = auth.userId;

    // 3. Rate limiting per user
    const rlFn = overrideDeps?.rateLimitFn ?? checkRateLimit;
    const rateKey = `signal_user:${verifiedUserId}`;
    const rateCheck = await rlFn(rateKey, 40, 60, true);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        ok: false,
        error: 'Signal recording rate limit exceeded. Please wait.',
      });
    }

    // 4. Insert into public.signals using service role (created_at generated exclusively by DB/server)
    try {
      const supabase = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();
      const nowMs = overrideDeps?.nowMs ? overrideDeps.nowMs() : Date.now();
      const createdAtIso = new Date(nowMs).toISOString();
      const createdAtSec = Math.floor(nowMs / 1000);

      let entryEpoch: number | null = null;
      let entrySource: 'server' | 'client' | null = null;
      let expiryEpoch: number | null = null;
      let payoutPct: number | null = null;
      let entryPriceToSave = payload.entry_price;

      if (resolvedProfile === 'BINARY_QUICK' && payload.direction !== 'WAIT' && binaryDurationSec !== null) {
        entryEpoch = createdAtSec + ENTRY_LOCK_DELAY_SECONDS;
        expiryEpoch = entryEpoch + binaryDurationSec;
        entrySource = 'client';
        const snapPayout = Number(mergedInputsSnapshot.payoutPct);
        payoutPct =
          Number.isFinite(snapPayout) && snapPayout > 0 && snapPayout <= 100
            ? parseFloat(snapPayout.toFixed(2))
            : 85;
      } else if (resolvedProfile === 'MT5' && payload.direction !== 'WAIT') {
        const orderKind =
          payload.order_kind ??
          (String(mergedInputsSnapshot.orderKind || '').toUpperCase() === 'LIMIT' ? 'LIMIT' : 'MARKET');
        if (orderKind === 'MARKET') {
          entryEpoch = createdAtSec + ENTRY_LOCK_DELAY_SECONDS;
          entrySource = 'client';
        }
      }

      // If entryEpoch has already arrived (e.g., delayed log call or deterministic test), try server tick lock now
      if (entryEpoch !== null && createdAtSec >= entryEpoch && overrideDeps?.derivFetcher) {
        const derivSymbol = normalizeAssetToDerivSymbol(payload.asset);
        const tickAttempt = await fetchTickAtEpochWithTimeout(
          (sym, ep) => overrideDeps.derivFetcher!.fetchTickAtEpoch(sym, ep),
          derivSymbol,
          entryEpoch,
          ENTRY_TICK_TIMEOUT_MS
        );
        if (tickAttempt.price !== null) {
          entryPriceToSave = tickAttempt.price;
          entrySource = 'server';
        }
      } else if (entryEpoch !== null && createdAtSec >= entryEpoch) {
        const derivFetcher = createLiveDerivMarketFetcher();
        const derivSymbol = normalizeAssetToDerivSymbol(payload.asset);
        const tickAttempt = await fetchTickAtEpochWithTimeout(
          (sym, ep) => derivFetcher.fetchTickAtEpoch(sym, ep),
          derivSymbol,
          entryEpoch,
          ENTRY_TICK_TIMEOUT_MS
        );
        if (tickAttempt.price !== null) {
          entryPriceToSave = tickAttempt.price;
          entrySource = 'server';
        }
      }

      const { data, error } = await supabase
        .from('signals')
        .insert({
          user_id: verifiedUserId,
          asset: payload.asset,
          timeframe: payload.timeframe,
          direction: payload.direction,
          entry_price: entryPriceToSave,
          entry_epoch: entryEpoch,
          entry_source: entrySource,
          target_price: payload.target_price ?? null,
          stop_loss: payload.stop_loss ?? null,
          take_profit_1: payload.take_profit_1 ?? null,
          take_profit_2: payload.take_profit_2 ?? null,
          confidence: payload.confidence ?? 0,
          confluence_factors: payload.confluence_factors || [],
          setup_name: payload.setup_name || 'Algorithmic Signal',
          engine: payload.engine || null,
          profile: resolvedProfile,
          platform: payload.platform || null,
          expiry: payload.expiry || null,
          strength: payload.strength || null,
          inputs_snapshot: {
            ...mergedInputsSnapshot,
            ...(isSyntheticAssetName(payload.asset) ? { market: 'synthetic_index' } : {}),
          },
          feed_source: payload.feed_source || null,
          created_at: createdAtIso,
          valid_until: payload.valid_until || null,
          expiry_epoch: expiryEpoch,
          payout_pct: payoutPct,
        })
        .select('id, created_at, entry_epoch, entry_source, expiry_epoch, entry_price')
        .single();

      if (error) {
        console.error('[Signal Log DB Error]', error.message);
        return res.status(500).json({ ok: false, error: 'Unable to record signal.' });
      }

      return res.status(201).json({
        ok: true,
        signalId: data.id,
        createdAt: data.created_at,
        entryEpoch: data.entry_epoch ?? entryEpoch,
        entrySource: data.entry_source ?? entrySource,
        entryPrice: typeof data.entry_price === 'number' ? data.entry_price : entryPriceToSave,
        expiryEpoch: data.expiry_epoch ?? expiryEpoch,
      });
    } catch (err: any) {
      console.error('[Signal Log Exception]', err);
      return res.status(500).json({ ok: false, error: 'Internal server error recording signal.' });
    }
  };
}

export default createSignalLogHandler();
