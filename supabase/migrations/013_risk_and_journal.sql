-- =========================================================================
-- STAGE P3 MIGRATION 013: Risk Limits, Lesson Progress, & Private Trade Journal
-- =========================================================================
-- Safe to run multiple times (idempotent).
--
-- 1. Adds daily loss limits, loss-streak break, and lessons_read columns on
--    public.users with strict CHECK constraints.
-- 2. Exposes SECURITY DEFINER RPC `update_risk_limits` (same validation
--    pattern as `update_trading_profile`) and `update_lessons_read`.
-- 3. Creates private per-user table `public.journal_entries` with RLS enabled,
--    anon/public revoked, and strict owner-only CRUD policies.
-- 4. Removes `journal_entries` from supabase_realtime publication.
-- =========================================================================

-- 1. Extend public.users with daily loss limit, loss-streak break, and read lessons
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS daily_loss_limit_count INTEGER NULL,
  ADD COLUMN IF NOT EXISTS daily_loss_limit_usd NUMERIC(14, 2) NULL,
  ADD COLUMN IF NOT EXISTS loss_streak_break INTEGER NULL,
  ADD COLUMN IF NOT EXISTS lessons_read JSONB NOT NULL DEFAULT '[]'::JSONB;

DO $$
BEGIN
  ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_daily_loss_limit_count_check;
  ALTER TABLE public.users ADD CONSTRAINT users_daily_loss_limit_count_check
    CHECK (daily_loss_limit_count IS NULL OR (daily_loss_limit_count >= 1 AND daily_loss_limit_count <= 100));

  ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_daily_loss_limit_usd_check;
  ALTER TABLE public.users ADD CONSTRAINT users_daily_loss_limit_usd_check
    CHECK (daily_loss_limit_usd IS NULL OR (daily_loss_limit_usd > 0 AND daily_loss_limit_usd <= 10000000));

  ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_loss_streak_break_check;
  ALTER TABLE public.users ADD CONSTRAINT users_loss_streak_break_check
    CHECK (loss_streak_break IS NULL OR (loss_streak_break >= 1 AND loss_streak_break <= 20));

  ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_lessons_read_array_check;
  ALTER TABLE public.users ADD CONSTRAINT users_lessons_read_array_check
    CHECK (jsonb_typeof(lessons_read) = 'array');
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- 2. SECURITY DEFINER RPC: update_risk_limits
-- Replaces all 3 limit fields cleanly (NULL = disabled/off).
CREATE OR REPLACE FUNCTION public.update_risk_limits(
  p_daily_loss_limit_count INTEGER DEFAULT NULL,
  p_daily_loss_limit_usd NUMERIC DEFAULT NULL,
  p_loss_streak_break INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.users%ROWTYPE;
  v_usd NUMERIC;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_row FROM public.users WHERE auth_user_id = v_uid LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'User profile not found.');
  END IF;

  IF p_daily_loss_limit_count IS NOT NULL AND (p_daily_loss_limit_count < 1 OR p_daily_loss_limit_count > 100) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Daily loss count limit must be between 1 and 100.');
  END IF;

  IF p_daily_loss_limit_usd IS NOT NULL THEN
    v_usd := ROUND(p_daily_loss_limit_usd::NUMERIC, 2);
    IF v_usd <= 0 OR v_usd > 10000000 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Daily dollar loss limit must be > 0 and <= 10,000,000.');
    END IF;
  ELSE
    v_usd := NULL;
  END IF;

  IF p_loss_streak_break IS NOT NULL AND (p_loss_streak_break < 1 OR p_loss_streak_break > 20) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Loss-streak break must be between 1 and 20.');
  END IF;

  UPDATE public.users
  SET
    daily_loss_limit_count = p_daily_loss_limit_count,
    daily_loss_limit_usd = v_usd,
    loss_streak_break = p_loss_streak_break,
    updated_at = NOW()
  WHERE id = v_row.id;

  RETURN jsonb_build_object(
    'ok', true,
    'daily_loss_limit_count', p_daily_loss_limit_count,
    'daily_loss_limit_usd', v_usd,
    'loss_streak_break', p_loss_streak_break
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_risk_limits(INTEGER, NUMERIC, INTEGER) FROM public;
REVOKE ALL ON FUNCTION public.update_risk_limits(INTEGER, NUMERIC, INTEGER) FROM anon;
GRANT EXECUTE ON FUNCTION public.update_risk_limits(INTEGER, NUMERIC, INTEGER) TO authenticated, service_role;

-- 3. SECURITY DEFINER RPC: update_lessons_read
CREATE OR REPLACE FUNCTION public.update_lessons_read(
  p_lessons_read TEXT[] DEFAULT '{}'::TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.users%ROWTYPE;
  v_clean JSONB;
  v_item TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_row FROM public.users WHERE auth_user_id = v_uid LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'User profile not found.');
  END IF;

  IF p_lessons_read IS NULL THEN
    v_clean := '[]'::JSONB;
  ELSE
    IF COALESCE(array_length(p_lessons_read, 1), 0) > 50 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Too many lesson entries.');
    END IF;
    FOREACH v_item IN ARRAY p_lessons_read
    LOOP
      IF v_item IS NULL OR char_length(TRIM(v_item)) = 0 OR char_length(v_item) > 80 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Invalid lesson identifier.');
      END IF;
    END LOOP;
    SELECT COALESCE(jsonb_agg(DISTINCT TRIM(x)), '[]'::JSONB)
    INTO v_clean
    FROM unnest(p_lessons_read) AS x;
  END IF;

  UPDATE public.users
  SET
    lessons_read = v_clean,
    updated_at = NOW()
  WHERE id = v_row.id;

  RETURN jsonb_build_object(
    'ok', true,
    'lessons_read', v_clean
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_lessons_read(TEXT[]) FROM public;
REVOKE ALL ON FUNCTION public.update_lessons_read(TEXT[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.update_lessons_read(TEXT[]) TO authenticated, service_role;

-- 4. PRIVATE PER-USER TABLE: public.journal_entries
CREATE TABLE IF NOT EXISTS public.journal_entries (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id BIGINT NOT NULL DEFAULT public.get_current_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  asset VARCHAR(64) NOT NULL,
  platform VARCHAR(64) NOT NULL,
  direction VARCHAR(16) NOT NULL CHECK (direction IN ('BUY', 'SELL', 'CALL', 'PUT')),
  stake_or_lots NUMERIC(16, 4) NOT NULL CHECK (stake_or_lots > 0),
  entry NUMERIC(18, 6) NOT NULL CHECK (entry > 0),
  exit NUMERIC(18, 6) NOT NULL CHECK (exit > 0),
  result_money NUMERIC(16, 2) NOT NULL,
  result_r NUMERIC(10, 4) NULL,
  followed_plan BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 1000)
);

CREATE INDEX IF NOT EXISTS idx_journal_entries_user_created
  ON public.journal_entries(user_id, created_at DESC);

ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;

-- Explicitly revoke all privileges from anon & public; allow authenticated owner CRUD only
REVOKE ALL ON TABLE public.journal_entries FROM public;
REVOKE ALL ON TABLE public.journal_entries FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.journal_entries TO authenticated;
GRANT ALL ON TABLE public.journal_entries TO service_role;

DROP POLICY IF EXISTS "journal_entries_owner_select" ON public.journal_entries;
DROP POLICY IF EXISTS "journal_entries_owner_insert" ON public.journal_entries;
DROP POLICY IF EXISTS "journal_entries_owner_update" ON public.journal_entries;
DROP POLICY IF EXISTS "journal_entries_owner_delete" ON public.journal_entries;

CREATE POLICY "journal_entries_owner_select" ON public.journal_entries
  FOR SELECT TO authenticated
  USING (user_id = public.get_current_user_id());

CREATE POLICY "journal_entries_owner_insert" ON public.journal_entries
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.get_current_user_id());

CREATE POLICY "journal_entries_owner_update" ON public.journal_entries
  FOR UPDATE TO authenticated
  USING (user_id = public.get_current_user_id())
  WITH CHECK (user_id = public.get_current_user_id());

CREATE POLICY "journal_entries_owner_delete" ON public.journal_entries
  FOR DELETE TO authenticated
  USING (user_id = public.get_current_user_id());

-- Ensure private journal rows are never broadcast on public realtime
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.journal_entries;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- =========================================================================
-- VERIFICATION QUERIES (Run in Supabase SQL Editor after migration):
--
-- 1. Verify RLS is enabled on public.journal_entries:
--    SELECT relname, relrowsecurity, relforcerowsecurity
--    FROM pg_class
--    WHERE oid = 'public.journal_entries'::regclass;
--    -- Expected: relrowsecurity = true
--
-- 2. Verify anon cannot read or write journal_entries:
--    SET ROLE anon;
--    SELECT COUNT(*) FROM public.journal_entries;
--    -- Expected: ERROR: permission denied for table journal_entries
--    RESET ROLE;
--
-- 3. Verify User A cannot read User B's journal rows:
--    -- Substitute two real auth.users UUIDs for User A and User B:
--    SET LOCAL ROLE authenticated;
--    SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
--    SELECT COUNT(*) FROM public.journal_entries
--    WHERE user_id <> public.get_current_user_id();
--    -- Expected: 0 rows returned
--    RESET ROLE;
-- =========================================================================
