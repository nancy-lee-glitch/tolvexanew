-- =========================================================================
-- STAGE 7 MIGRATION 016: VIP Alerts Watchlist, Web Push, Cron/Error Telemetry & Email Logs
-- =========================================================================
-- Safe to run multiple times (idempotent).
--
-- 1. public.alerts: VIP watchlist of up to 10 assets per user, tracking price
--    levels, conditions transitions (GOOD / NOT_ADVISED), and 30m news events.
-- 2. public.alert_events: Private in-app alert delivery log.
-- 3. public.push_subscriptions: Per-user Web Push subscription credentials.
-- 4. public.cron_runs, public.error_events, public.email_logs: Service-role
--    operational telemetry for Admin Health, error counts, and idempotent emails.
-- 5. Strict RLS on every table + verification queries at bottom.
-- =========================================================================

-- 1. VIP Watchlist & Alerts table
CREATE TABLE IF NOT EXISTS public.alerts (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id BIGINT NOT NULL DEFAULT public.get_current_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  symbol VARCHAR(32) NOT NULL,
  asset_name VARCHAR(80) NOT NULL DEFAULT '',
  target_price NUMERIC(18, 6) NULL,
  cross_direction VARCHAR(12) NOT NULL DEFAULT 'BOTH' CHECK (cross_direction IN ('ABOVE', 'BELOW', 'BOTH')),
  last_price NUMERIC(18, 6) NULL,
  alert_on_conditions BOOLEAN NOT NULL DEFAULT TRUE,
  last_condition VARCHAR(24) NULL,
  alert_on_news BOOLEAN NOT NULL DEFAULT TRUE,
  last_news_event_key TEXT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_triggered_at TIMESTAMPTZ NULL,
  last_trigger_summary TEXT NULL,
  unread BOOLEAN NOT NULL DEFAULT FALSE,
  trigger_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, symbol)
);

CREATE INDEX IF NOT EXISTS idx_alerts_user_active
  ON public.alerts(user_id, is_active, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_alerts_active_scan
  ON public.alerts(is_active, symbol)
  WHERE is_active = TRUE;

-- Enforce VIP/ADMIN access and max 10 assets per watchlist on INSERT
CREATE OR REPLACE FUNCTION public.enforce_alerts_vip_and_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_is_vip BOOLEAN := FALSE;
  v_count INTEGER := 0;
BEGIN
  SELECT * INTO v_user FROM public.users WHERE id = NEW.user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User account not found for alert.';
  END IF;

  v_is_vip := (v_user.role = 'ADMIN') OR (
    v_user.is_vip AND (v_user.vip_expires_at IS NULL OR v_user.vip_expires_at > NOW())
  );

  IF NOT v_is_vip THEN
    RAISE EXCEPTION 'Active VIP pass required for watchlist alerts.';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.alerts
  WHERE user_id = NEW.user_id;

  IF v_count >= 10 THEN
    RAISE EXCEPTION 'Watchlist is limited to a maximum of 10 assets.';
  END IF;

  NEW.symbol := UPPER(TRIM(NEW.symbol));
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_alerts_vip_limit ON public.alerts;
CREATE TRIGGER trg_alerts_vip_limit
  BEFORE INSERT ON public.alerts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_alerts_vip_and_limit();

ALTER TABLE public.alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.alerts FROM public, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.alerts TO authenticated;
GRANT ALL ON TABLE public.alerts TO service_role;

DROP POLICY IF EXISTS "alerts_owner_select" ON public.alerts;
DROP POLICY IF EXISTS "alerts_owner_insert" ON public.alerts;
DROP POLICY IF EXISTS "alerts_owner_update" ON public.alerts;
DROP POLICY IF EXISTS "alerts_owner_delete" ON public.alerts;

CREATE POLICY "alerts_owner_select" ON public.alerts
  FOR SELECT TO authenticated
  USING (user_id = public.get_current_user_id());

CREATE POLICY "alerts_owner_insert" ON public.alerts
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.get_current_user_id());

CREATE POLICY "alerts_owner_update" ON public.alerts
  FOR UPDATE TO authenticated
  USING (user_id = public.get_current_user_id())
  WITH CHECK (user_id = public.get_current_user_id());

CREATE POLICY "alerts_owner_delete" ON public.alerts
  FOR DELETE TO authenticated
  USING (user_id = public.get_current_user_id());

-- 2. In-app Alert Trigger Events (owner read/mark-read, service_role write)
CREATE TABLE IF NOT EXISTS public.alert_events (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  alert_id UUID NULL REFERENCES public.alerts(id) ON DELETE CASCADE,
  symbol VARCHAR(32) NOT NULL,
  event_type VARCHAR(32) NOT NULL CHECK (event_type IN ('PRICE_CROSS', 'CONDITION_GOOD', 'CONDITION_NOT_ADVISED', 'HIGH_IMPACT_EVENT')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  read_at TIMESTAMPTZ NULL,
  delivered_push BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_alert_events_user_created
  ON public.alert_events(user_id, created_at DESC);

ALTER TABLE public.alert_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.alert_events FROM public, anon;
GRANT SELECT, UPDATE, DELETE ON TABLE public.alert_events TO authenticated;
GRANT ALL ON TABLE public.alert_events TO service_role;

DROP POLICY IF EXISTS "alert_events_owner_select" ON public.alert_events;
DROP POLICY IF EXISTS "alert_events_owner_update" ON public.alert_events;
DROP POLICY IF EXISTS "alert_events_owner_delete" ON public.alert_events;

CREATE POLICY "alert_events_owner_select" ON public.alert_events
  FOR SELECT TO authenticated
  USING (user_id = public.get_current_user_id());

CREATE POLICY "alert_events_owner_update" ON public.alert_events
  FOR UPDATE TO authenticated
  USING (user_id = public.get_current_user_id())
  WITH CHECK (user_id = public.get_current_user_id());

CREATE POLICY "alert_events_owner_delete" ON public.alert_events
  FOR DELETE TO authenticated
  USING (user_id = public.get_current_user_id());

-- 3. Web Push Subscriptions (private per-user RLS)
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id BIGINT NOT NULL DEFAULT public.get_current_user_id() REFERENCES public.users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth_secret TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON public.push_subscriptions(user_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_subscriptions FROM public, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO authenticated;
GRANT ALL ON TABLE public.push_subscriptions TO service_role;

DROP POLICY IF EXISTS "push_subscriptions_owner_select" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_owner_insert" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_owner_update" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_owner_delete" ON public.push_subscriptions;

CREATE POLICY "push_subscriptions_owner_select" ON public.push_subscriptions
  FOR SELECT TO authenticated
  USING (user_id = public.get_current_user_id());

CREATE POLICY "push_subscriptions_owner_insert" ON public.push_subscriptions
  FOR INSERT TO authenticated
  WITH CHECK (user_id = public.get_current_user_id());

CREATE POLICY "push_subscriptions_owner_update" ON public.push_subscriptions
  FOR UPDATE TO authenticated
  USING (user_id = public.get_current_user_id())
  WITH CHECK (user_id = public.get_current_user_id());

CREATE POLICY "push_subscriptions_owner_delete" ON public.push_subscriptions
  FOR DELETE TO authenticated
  USING (user_id = public.get_current_user_id());

-- 4. Cron runs telemetry (service_role only)
CREATE TABLE IF NOT EXISTS public.cron_runs (
  job_name TEXT PRIMARY KEY,
  last_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'OK',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '{}'::JSONB
);

ALTER TABLE public.cron_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cron_runs FROM public, anon, authenticated;
GRANT ALL ON TABLE public.cron_runs TO service_role;

DROP POLICY IF EXISTS "cron_runs_service_role_only" ON public.cron_runs;
CREATE POLICY "cron_runs_service_role_only" ON public.cron_runs
  FOR ALL TO service_role
  USING (auth.jwt()->>'role' = 'service_role')
  WITH CHECK (auth.jwt()->>'role' = 'service_role');

-- 5. Server/API Error Events counter table (service_role only)
CREATE TABLE IF NOT EXISTS public.error_events (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'api',
  route TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_error_events_created
  ON public.error_events(created_at DESC);

ALTER TABLE public.error_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.error_events FROM public, anon, authenticated;
GRANT ALL ON TABLE public.error_events TO service_role;

DROP POLICY IF EXISTS "error_events_service_role_only" ON public.error_events;
CREATE POLICY "error_events_service_role_only" ON public.error_events
  FOR ALL TO service_role
  USING (auth.jwt()->>'role' = 'service_role')
  WITH CHECK (auth.jwt()->>'role' = 'service_role');

-- 6. Email notification delivery & idempotency log (service_role only)
CREATE TABLE IF NOT EXISTS public.email_logs (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id BIGINT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  email_type TEXT NOT NULL CHECK (email_type IN ('welcome', 'payment_received', 'vip_expiring_7d', 'vip_expiring_1d')),
  dedupe_key TEXT NOT NULL UNIQUE,
  recipient_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SENT',
  error_message TEXT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_logs_user_sent
  ON public.email_logs(user_id, sent_at DESC);

ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.email_logs FROM public, anon, authenticated;
GRANT ALL ON TABLE public.email_logs TO service_role;

DROP POLICY IF EXISTS "email_logs_service_role_only" ON public.email_logs;
CREATE POLICY "email_logs_service_role_only" ON public.email_logs
  FOR ALL TO service_role
  USING (auth.jwt()->>'role' = 'service_role')
  WITH CHECK (auth.jwt()->>'role' = 'service_role');

-- Keep private operational and alert tables out of public realtime publication
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.alerts;
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.alert_events;
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.push_subscriptions;
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.cron_runs;
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.error_events;
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.email_logs;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- =========================================================================
-- VERIFICATION QUERIES (Run in Supabase SQL Editor after applying migration):
--
-- 1. Confirm RLS is enabled on EVERY Stage 7 & private table:
--    SELECT c.relname, c.relrowsecurity
--    FROM pg_class c
--    JOIN pg_namespace n ON n.oid = c.relnamespace
--    WHERE n.nspname = 'public'
--      AND c.relname IN (
--        'alerts', 'alert_events', 'push_subscriptions',
--        'cron_runs', 'error_events', 'email_logs',
--        'journal_entries', 'payment_orders', 'direct_orders', 'payment_events'
--      )
--    ORDER BY c.relname;
--    -- Expected: relrowsecurity = true on all 10 tables.
--
-- 2. Confirm anon role cannot query alerts, push_subscriptions, email_logs, cron_runs:
--    SET ROLE anon;
--    SELECT COUNT(*) FROM public.alerts;          -- Expected: permission denied
--    SELECT COUNT(*) FROM public.email_logs;      -- Expected: permission denied
--    RESET ROLE;
--
-- 3. Confirm authenticated User A cannot see User B's alerts or push_subscriptions:
--    SET LOCAL ROLE authenticated;
--    SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
--    SELECT COUNT(*) FROM public.alerts WHERE user_id <> public.get_current_user_id();
--    -- Expected: 0
--    RESET ROLE;
--
-- 4. Confirm trigger blocks adding an 11th asset to watchlist or non-VIP insert.
-- =========================================================================
