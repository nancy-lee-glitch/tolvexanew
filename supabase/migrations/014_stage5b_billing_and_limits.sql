-- =========================================================================
-- Migration 014: Stage 5B Billing, Scanner Tier Limits & Ledger Metadata
-- =========================================================================

-- 1. Track per-user scan cooldown and VIP daily fair-use usage on public.users
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS last_scan_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS daily_scans_date DATE,
  ADD COLUMN IF NOT EXISTS daily_scans_count INTEGER NOT NULL DEFAULT 0;

-- 2. Seed admin-configurable product rules (preserve any admin edits already saved)
INSERT INTO public.app_settings (key, value)
VALUES (
  'credit_costs',
  '{"binary": 1, "mt5": 2}'::JSONB
)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.app_settings (key, value)
VALUES (
  'scanner_limits',
  '{
    "freeCooldownSeconds": 60,
    "freeAllowedAssets": ["frxEURUSD", "frxGBPUSD", "R_100", "cryBTCUSD"],
    "vipDailyFairUseCap": 200,
    "welcomeCredits": 10,
    "enabledCoins": ["usdttrc20", "usdtbsc", "btc", "eth", "ton", "sol", "ltc"],
    "directWallets": [
      {
        "id": 1,
        "coinName": "USDT (TRC20)",
        "symbol": "USDT",
        "network": "TRON / TRC-20",
        "address": "TYDzsxdUKGptqTxb3g58FjBvh3y8kK5n2o",
        "active": true
      },
      {
        "id": 2,
        "coinName": "Bitcoin",
        "symbol": "BTC",
        "network": "Bitcoin Native SegWit",
        "address": "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        "active": true
      },
      {
        "id": 3,
        "coinName": "Ethereum",
        "symbol": "ETH",
        "network": "Ethereum (ERC-20)",
        "address": "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
        "active": true
      }
    ]
  }'::JSONB
)
ON CONFLICT (key) DO NOTHING;

-- 3. Atomic scanner authorization & credit consumption RPC (service_role only)
-- p_mode = 'authorize': enforces allow-list, cooldown, daily fair-use cap, and verifies credit balance;
--   updates last_scan_at & daily_scans_count so one scan per cooldown window is strictly enforced.
-- p_mode = 'consume': deducts server-configured credit_costs when an actionable setup is emitted
--   and writes an immutable credit_ledger entry.
CREATE OR REPLACE FUNCTION public.authorize_and_consume_scan(
  p_user_id BIGINT,
  p_mode TEXT DEFAULT 'authorize',
  p_profile TEXT DEFAULT 'binary',
  p_asset TEXT DEFAULT 'frxEURUSD'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_mode TEXT := LOWER(TRIM(COALESCE(p_mode, 'authorize')));
  v_profile TEXT := LOWER(TRIM(COALESCE(p_profile, 'binary')));
  v_asset TEXT := UPPER(TRIM(COALESCE(p_asset, 'frxEURUSD')));
  v_costs JSONB;
  v_limits JSONB;
  v_cost INT := 1;
  v_cooldown_sec INT := 60;
  v_daily_cap INT := 200;
  v_allowed_assets JSONB;
  v_is_vip_active BOOLEAN := FALSE;
  v_is_admin BOOLEAN := FALSE;
  v_asset_allowed BOOLEAN := TRUE;
  v_today DATE := (NOW() AT TIME ZONE 'UTC')::DATE;
  v_daily_count INT := 0;
  v_retry_after INT := 0;
  v_balance_after INT := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'UNAUTHENTICATED', 'error', 'Sign in required.');
  END IF;

  SELECT value INTO v_costs FROM public.app_settings WHERE key = 'credit_costs';
  IF v_profile = 'mt5' THEN
    v_cost := GREATEST(1, COALESCE((v_costs->>'mt5')::INT, 2));
  ELSE
    v_cost := GREATEST(1, COALESCE((v_costs->>'binary')::INT, 1));
  END IF;

  SELECT value INTO v_limits FROM public.app_settings WHERE key = 'scanner_limits';
  v_cooldown_sec := GREATEST(0, COALESCE((v_limits->>'freeCooldownSeconds')::INT, 60));
  v_daily_cap := GREATEST(1, COALESCE((v_limits->>'vipDailyFairUseCap')::INT, 200));
  v_allowed_assets := v_limits->'freeAllowedAssets';

  SELECT * INTO v_user
  FROM public.users
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'error', 'Account not found.');
  END IF;

  v_is_admin := (v_user.role = 'ADMIN');
  v_is_vip_active := v_is_admin OR (
    v_user.is_vip AND (v_user.vip_expires_at IS NULL OR v_user.vip_expires_at > NOW())
  );

  IF v_user.daily_scans_date = v_today THEN
    v_daily_count := GREATEST(0, COALESCE(v_user.daily_scans_count, 0));
  ELSE
    v_daily_count := 0;
  END IF;

  IF v_mode = 'authorize' THEN
    -- Free/credit user restrictions: allow-list + cooldown + balance precheck
    IF NOT v_is_vip_active THEN
      IF v_allowed_assets IS NOT NULL AND jsonb_typeof(v_allowed_assets) = 'array' AND jsonb_array_length(v_allowed_assets) > 0 THEN
        SELECT EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(v_allowed_assets) AS elem
          WHERE UPPER(TRIM(elem)) = v_asset
        ) INTO v_asset_allowed;

        IF NOT v_asset_allowed THEN
          RETURN jsonb_build_object(
            'ok', false,
            'code', 'ASSET_RESTRICTED',
            'credits', v_user.credits,
            'cost', v_cost,
            'error', 'This asset is available with VIP access. Pick a starter asset or upgrade to VIP.'
          );
        END IF;
      END IF;

      IF v_cooldown_sec > 0 AND v_user.last_scan_at IS NOT NULL THEN
        IF v_user.last_scan_at + (v_cooldown_sec || ' seconds')::INTERVAL > NOW() THEN
          v_retry_after := GREATEST(
            1,
            CEIL(EXTRACT(EPOCH FROM ((v_user.last_scan_at + (v_cooldown_sec || ' seconds')::INTERVAL) - NOW())))::INT
          );
          RETURN jsonb_build_object(
            'ok', false,
            'code', 'COOLDOWN',
            'retry_after_seconds', v_retry_after,
            'credits', v_user.credits,
            'cost', v_cost,
            'error', 'Free plan allows 1 scan every ' || v_cooldown_sec || ' seconds. Wait ' || v_retry_after || 's or unlock VIP.'
          );
        END IF;
      END IF;

      IF v_user.credits < v_cost THEN
        RETURN jsonb_build_object(
          'ok', false,
          'code', 'INSUFFICIENT_CREDITS',
          'credits', v_user.credits,
          'cost', v_cost,
          'error', 'Not enough credits for this scan (' || v_cost || ' required). Top up credits or unlock VIP.'
        );
      END IF;
    ELSE
      -- VIP daily fair-use cap (Admins are exempt)
      IF NOT v_is_admin AND v_daily_count >= v_daily_cap THEN
        RETURN jsonb_build_object(
          'ok', false,
          'code', 'DAILY_CAP_REACHED',
          'credits', v_user.credits,
          'cost', 0,
          'remaining_daily', 0,
          'error', 'Daily fair-use limit (' || v_daily_cap || ' scans/day) reached. Resets at 00:00 UTC.'
        );
      END IF;
    END IF;

    -- Record scan timestamp & daily count
    UPDATE public.users
    SET last_scan_at = NOW(),
        daily_scans_date = v_today,
        daily_scans_count = v_daily_count + 1,
        updated_at = NOW()
    WHERE id = v_user.id;

    RETURN jsonb_build_object(
      'ok', true,
      'unlimited', v_is_vip_active,
      'credits', v_user.credits,
      'cost', CASE WHEN v_is_vip_active THEN 0 ELSE v_cost END,
      'cooldown_seconds', CASE WHEN v_is_vip_active THEN 0 ELSE v_cooldown_sec END,
      'remaining_daily', CASE WHEN v_is_admin THEN 9999 ELSE GREATEST(0, v_daily_cap - (v_daily_count + 1)) END
    );
  END IF;

  -- p_mode = 'consume': deduct server-configured credits for actionable setup
  IF v_is_vip_active THEN
    RETURN jsonb_build_object(
      'ok', true,
      'unlimited', true,
      'credits', v_user.credits,
      'cost', 0
    );
  END IF;

  IF v_user.credits < v_cost THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CREDITS',
      'credits', v_user.credits,
      'cost', v_cost,
      'error', 'Insufficient credits.'
    );
  END IF;

  v_balance_after := v_user.credits - v_cost;

  UPDATE public.users
  SET credits = v_balance_after,
      updated_at = NOW()
  WHERE id = v_user.id;

  INSERT INTO public.credit_ledger (
    user_id,
    delta,
    reason,
    ref_id,
    balance_after
  ) VALUES (
    v_user.id,
    -v_cost,
    'signal_computation_' || v_profile,
    v_asset,
    v_balance_after
  );

  RETURN jsonb_build_object(
    'ok', true,
    'unlimited', false,
    'credits', v_balance_after,
    'cost', v_cost
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_and_consume_scan(BIGINT, TEXT, TEXT, TEXT) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_and_consume_scan(BIGINT, TEXT, TEXT, TEXT) TO service_role;
