-- =========================================================================
-- MIGRATION 019: Private "My result" User Trade Record on public.signals
-- =========================================================================
-- 1. Adds user_result ('WON' | 'LOST' | 'NOT_TAKEN') and user_result_at to public.signals.
-- 2. Creates SECURITY DEFINER RPC public.set_my_trade_result(p_signal UUID, p_result TEXT)
--    which ONLY updates user_result and user_result_at for signals owned by auth.uid().
-- 3. Direct UPDATE on public.signals remains revoked from authenticated/anon so users
--    can never mutate server-verified outcome, settlement_price, r_multiple, or integrity_flagged.
-- =========================================================================

ALTER TABLE public.signals
  ADD COLUMN IF NOT EXISTS user_result TEXT NULL,
  ADD COLUMN IF NOT EXISTS user_result_at TIMESTAMPTZ NULL;

DO $$
BEGIN
  ALTER TABLE public.signals DROP CONSTRAINT IF EXISTS signals_user_result_check;
  ALTER TABLE public.signals ADD CONSTRAINT signals_user_result_check
    CHECK (user_result IS NULL OR user_result IN ('WON', 'LOST', 'NOT_TAKEN'));
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.signals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.signals TO authenticated;
GRANT ALL ON TABLE public.signals TO service_role;

CREATE OR REPLACE FUNCTION public.set_my_trade_result(
  p_signal UUID,
  p_result TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid UUID := auth.uid();
  v_user_id BIGINT;
  v_clean_result TEXT := UPPER(TRIM(COALESCE(p_result, '')));
  v_updated_at TIMESTAMPTZ;
  v_updated_id UUID;
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated session required';
  END IF;

  IF p_signal IS NULL THEN
    RAISE EXCEPTION 'Signal ID is required';
  END IF;

  IF v_clean_result NOT IN ('WON', 'LOST', 'NOT_TAKEN') THEN
    RAISE EXCEPTION 'Invalid trade result. Must be WON, LOST, or NOT_TAKEN';
  END IF;

  SELECT id INTO v_user_id
  FROM public.users
  WHERE auth_user_id = v_auth_uid
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'User profile not found';
  END IF;

  UPDATE public.signals
  SET
    user_result = v_clean_result,
    user_result_at = NOW(),
    updated_at = NOW()
  WHERE id = p_signal
    AND user_id = v_user_id
  RETURNING id, user_result_at INTO v_updated_id, v_updated_at;

  IF v_updated_id IS NULL THEN
    RAISE EXCEPTION 'Signal not found or access denied';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'signal_id', v_updated_id,
    'user_result', v_clean_result,
    'user_result_at', v_updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_my_trade_result(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_my_trade_result(UUID, TEXT) TO authenticated, service_role;
