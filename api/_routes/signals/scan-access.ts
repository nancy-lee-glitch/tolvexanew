import { authenticateRequest } from '../../_lib/auth.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';

export const DEFAULT_CREDIT_COSTS = { binary: 1, mt5: 2 };
export const DEFAULT_SCANNER_LIMITS = {
  freeCooldownSeconds: 60,
  freeAllowedAssets: ['frxEURUSD', 'frxGBPUSD', 'R_100', 'cryBTCUSD'],
  vipDailyFairUseCap: 200,
  welcomeCredits: 10,
};

function sanitizeCost(raw: any): { binary: number; mt5: number } {
  const b = Number(raw?.binary);
  const m = Number(raw?.mt5);
  return {
    binary: Number.isFinite(b) && b >= 1 ? Math.min(20, Math.round(b)) : DEFAULT_CREDIT_COSTS.binary,
    mt5: Number.isFinite(m) && m >= 1 ? Math.min(20, Math.round(m)) : DEFAULT_CREDIT_COSTS.mt5,
  };
}

function sanitizeLimits(raw: any) {
  const cooldown = Number(raw?.freeCooldownSeconds);
  const cap = Number(raw?.vipDailyFairUseCap);
  const allowed = Array.isArray(raw?.freeAllowedAssets)
    ? raw.freeAllowedAssets.map((s: any) => String(s || '').trim()).filter(Boolean)
    : DEFAULT_SCANNER_LIMITS.freeAllowedAssets;

  return {
    freeCooldownSeconds:
      Number.isFinite(cooldown) && cooldown >= 0 ? Math.min(3600, Math.round(cooldown)) : 60,
    freeAllowedAssets: allowed.length > 0 ? allowed : DEFAULT_SCANNER_LIMITS.freeAllowedAssets,
    vipDailyFairUseCap: Number.isFinite(cap) && cap >= 1 ? Math.min(5000, Math.round(cap)) : 200,
  };
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const auth = await authenticateRequest(req);
  if (!auth || !auth.userId) {
    return res.status(401).json({
      ok: false,
      code: 'UNAUTHENTICATED',
      error: 'Please sign in with a free account to run the Setup Scanner.',
    });
  }

  const rateCheck = await checkRateLimit(`scan_access:${auth.userId}`, 120, 60, true);
  if (!rateCheck.allowed) {
    return res.status(429).json({
      ok: false,
      code: 'RATE_LIMITED',
      retryAfterSeconds: rateCheck.retryAfter || 10,
      error: 'Too many scanner requests. Please wait a moment.',
    });
  }

  const body = req.body || {};
  const action = body.action === 'consume' ? 'consume' : 'authorize';
  const profile = body.profile === 'mt5' ? 'mt5' : 'binary';
  const asset = String(body.asset || 'frxEURUSD').trim().slice(0, 32);

  try {
    const supabase = getSupabaseAdmin();

    // Primary path: atomic Postgres SECURITY DEFINER RPC from Migration 014
    const { data: rpcRes, error: rpcErr } = await supabase.rpc('authorize_and_consume_scan', {
      p_user_id: auth.userId,
      p_mode: action,
      p_profile: profile,
      p_asset: asset,
    });

    if (!rpcErr && rpcRes && typeof rpcRes.ok === 'boolean') {
      if (rpcRes.ok) {
        return res.status(200).json({
          ok: true,
          unlimited: Boolean(rpcRes.unlimited),
          credits: Number(rpcRes.credits ?? auth.credits),
          cost: Number(rpcRes.cost ?? 0),
          cooldownSeconds: Number(rpcRes.cooldown_seconds ?? 0),
          remainingDaily:
            rpcRes.remaining_daily !== undefined ? Number(rpcRes.remaining_daily) : undefined,
        });
      }

      const code = String(rpcRes.code || 'DENIED');
      const status =
        code === 'INSUFFICIENT_CREDITS'
          ? 402
          : code === 'COOLDOWN' || code === 'DAILY_CAP_REACHED'
          ? 429
          : code === 'ASSET_RESTRICTED'
          ? 403
          : 400;

      return res.status(status).json({
        ok: false,
        code,
        credits: Number(rpcRes.credits ?? auth.credits),
        cost: Number(rpcRes.cost ?? 0),
        retryAfterSeconds: Number(rpcRes.retry_after_seconds ?? 0),
        error: rpcRes.error || 'Scanner access denied.',
      });
    }

    // Fallback when Migration 014 RPC is not yet installed in DB
    const { data: settingsRows } = await supabase
      .from('app_settings')
      .select('key, value')
      .in('key', ['credit_costs', 'scanner_limits']);

    let rawCosts: any = null;
    let rawLimits: any = null;
    for (const row of settingsRows || []) {
      if (row.key === 'credit_costs') rawCosts = row.value;
      if (row.key === 'scanner_limits') rawLimits = row.value;
    }

    const costs = sanitizeCost(rawCosts);
    const limits = sanitizeLimits(rawLimits);
    const cost = profile === 'mt5' ? costs.mt5 : costs.binary;
    const isUnlimited = auth.isAdmin || auth.isVip;

    if (action === 'authorize') {
      if (!isUnlimited) {
        const assetUpper = asset.toUpperCase();
        const isAllowed = limits.freeAllowedAssets.some((a: string) => a.toUpperCase() === assetUpper);
        if (!isAllowed) {
          return res.status(403).json({
            ok: false,
            code: 'ASSET_RESTRICTED',
            credits: auth.credits,
            cost,
            error: 'This asset is available with VIP access. Pick a starter asset or upgrade to VIP.',
          });
        }

        if (limits.freeCooldownSeconds > 0) {
          const cdCheck = await checkRateLimit(
            `scan_cd:${auth.userId}`,
            1,
            limits.freeCooldownSeconds,
            true
          );
          if (!cdCheck.allowed) {
            return res.status(429).json({
              ok: false,
              code: 'COOLDOWN',
              retryAfterSeconds: cdCheck.retryAfter || limits.freeCooldownSeconds,
              credits: auth.credits,
              cost,
              error: `Free plan allows 1 scan every ${limits.freeCooldownSeconds} seconds. Wait ${
                cdCheck.retryAfter || limits.freeCooldownSeconds
              }s or unlock VIP.`,
            });
          }
        }

        if (auth.credits < cost) {
          return res.status(402).json({
            ok: false,
            code: 'INSUFFICIENT_CREDITS',
            credits: auth.credits,
            cost,
            error: `Not enough credits (${cost} required). Top up credits or unlock VIP.`,
          });
        }
      } else if (!auth.isAdmin) {
        const todayKey = new Date().toISOString().slice(0, 10);
        const capCheck = await checkRateLimit(
          `vip_cap:${auth.userId}:${todayKey}`,
          limits.vipDailyFairUseCap,
          86400,
          true
        );
        if (!capCheck.allowed) {
          return res.status(429).json({
            ok: false,
            code: 'DAILY_CAP_REACHED',
            credits: auth.credits,
            cost: 0,
            error: `Daily fair-use limit (${limits.vipDailyFairUseCap} scans/day) reached. Resets at 00:00 UTC.`,
          });
        }
      }

      return res.status(200).json({
        ok: true,
        unlimited: isUnlimited,
        credits: auth.credits,
        cost: isUnlimited ? 0 : cost,
        cooldownSeconds: isUnlimited ? 0 : limits.freeCooldownSeconds,
      });
    }

    // action === 'consume' fallback
    if (isUnlimited) {
      return res.status(200).json({
        ok: true,
        unlimited: true,
        credits: auth.credits,
        cost: 0,
      });
    }

    if (auth.credits < cost) {
      return res.status(402).json({
        ok: false,
        code: 'INSUFFICIENT_CREDITS',
        credits: auth.credits,
        cost,
        error: 'Insufficient credits.',
      });
    }

    const newBalance = Math.max(0, auth.credits - cost);
    const { error: updErr } = await supabase
      .from('users')
      .update({ credits: newBalance, updated_at: new Date().toISOString() })
      .eq('id', auth.userId);

    if (updErr) {
      return res.status(500).json({ ok: false, error: updErr.message });
    }

    await supabase.from('credit_ledger').insert({
      user_id: auth.userId,
      delta: -cost,
      reason: `signal_computation_${profile}`,
      ref_id: asset,
      balance_after: newBalance,
    });

    return res.status(200).json({
      ok: true,
      unlimited: false,
      credits: newBalance,
      cost,
    });
  } catch (err: any) {
    console.error('[Scan Access Error]', err?.message || err);
    return res.status(500).json({
      ok: false,
      error: 'Could not verify scanner access right now. Please try again.',
    });
  }
}
