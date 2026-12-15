-- =========================================================================
-- MIGRATION 018: Server-Authoritative Referral Bonus (Idempotent)
-- =========================================================================
-- 1. Adds public.users.referral_code_used TEXT to track one-time referral bonus claim.
-- 2. Adds partial unique index on public.credit_ledger(user_id, reason)
--    WHERE reason = 'referral_bonus' to prevent double-grant race conditions.
-- 3. Creates SECURITY DEFINER RPC public.claim_referral_bonus():
--    - Reads auth.uid() (rejects unauthenticated / anon callers).
--    - Reads raw_user_meta_data->>'referral_code' from auth.users.
--    - Re-checks app_settings ('brokers_settings' -> 'referralBonus', fallback 'referral_bonus').
--    - Validates enabled = true, case-insensitive code match, extraCredits clamped 1..20 (default 5).
--    - Grants extra credits ONCE atomically and writes credit_ledger entry.
-- =========================================================================

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS referral_code_used TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_ledger_referral_bonus_once
  ON public.credit_ledger (user_id, reason)
  WHERE reason = 'referral_bonus';

CREATE OR REPLACE FUNCTION public.claim_referral_bonus()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_user_row RECORD;
  v_meta_code TEXT;
  v_brokers_cfg JSONB;
  v_fallback_cfg JSONB;
  v_ref_cfg JSONB;
  v_enabled BOOLEAN := FALSE;
  v_target_code TEXT := '';
  v_extra INTEGER := 5;
  v_new_credits INTEGER;
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated session required';
  END IF;

  SELECT id, credits, referral_code_used
  INTO v_user_row
  FROM public.users
  WHERE auth_user_id = v_auth_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'granted', false,
      'reason', 'user_not_found'
    );
  END IF;

  -- Lock out replay: already claimed via column or ledger
  IF v_user_row.referral_code_used IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'granted', false,
      'reason', 'already_claimed'
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.credit_ledger
    WHERE user_id = v_user_row.id AND reason = 'referral_bonus'
  ) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'granted', false,
      'reason', 'already_claimed'
    );
  END IF;

  SELECT UPPER(TRIM(COALESCE(raw_user_meta_data->>'referral_code', '')))
  INTO v_meta_code
  FROM auth.users
  WHERE id = v_auth_uid;

  IF v_meta_code IS NULL OR v_meta_code = '' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'granted', false,
      'reason', 'no_referral_code'
    );
  END IF;

  SELECT value->'referralBonus' INTO v_brokers_cfg
  FROM public.app_settings
  WHERE key = 'brokers_settings'
  LIMIT 1;

  IF v_brokers_cfg IS NOT NULL AND jsonb_typeof(v_brokers_cfg) = 'object' THEN
    v_ref_cfg := v_brokers_cfg;
  ELSE
    SELECT value INTO v_fallback_cfg
    FROM public.app_settings
    WHERE key = 'referral_bonus'
    LIMIT 1;
    v_ref_cfg := v_fallback_cfg;
  END IF;

  IF v_ref_cfg IS NULL OR jsonb_typeof(v_ref_cfg) <> 'object' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'granted', false,
      'reason', 'disabled'
    );
  END IF;

  v_enabled := COALESCE((v_ref_cfg->>'enabled')::BOOLEAN, FALSE);
  v_target_code := UPPER(TRIM(COALESCE(v_ref_cfg->>'referralCode', '')));
  v_extra := COALESCE(NULLIF(TRIM(COALESCE(v_ref_cfg->>'extraCredits', '')), '')::INTEGER, 5);
  v_extra := LEAST(20, GREATEST(1, v_extra));

  IF NOT v_enabled OR v_target_code = '' OR v_meta_code <> v_target_code THEN
    RETURN jsonb_build_object(
      'ok', true,
      'granted', false,
      'reason', 'invalid_or_disabled'
    );
  END IF;

  UPDATE public.users
  SET
    credits = COALESCE(credits, 0) + v_extra,
    referral_code_used = v_meta_code,
    updated_at = NOW()
  WHERE id = v_user_row.id
    AND referral_code_used IS NULL
  RETURNING credits INTO v_new_credits;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'granted', false,
      'reason', 'already_claimed'
    );
  END IF;

  INSERT INTO public.credit_ledger (
    user_id,
    delta,
    reason,
    ref_id,
    balance_after
  )
  VALUES (
    v_user_row.id,
    v_extra,
    'referral_bonus',
    v_meta_code,
    v_new_credits
  );

  RETURN jsonb_build_object(
    'ok', true,
    'granted', true,
    'credits_added', v_extra,
    'new_credits', v_new_credits,
    'referral_code', v_meta_code
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_referral_bonus() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_referral_bonus() TO authenticated, service_role;
