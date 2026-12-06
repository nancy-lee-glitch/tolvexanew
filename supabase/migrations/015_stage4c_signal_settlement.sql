-- =========================================================================
-- STAGE 4C MIGRATION 015: Server-Verified Signal Settlement & Public Performance Views
-- =========================================================================
-- Safe to run multiple times (idempotent).
--
-- 1. Adds server-settlement & entry-integrity columns to public.signals.
-- 2. Locks down public.signals and public.trade_outcomes so users can NEVER
--    insert or update outcomes directly; only service_role writes settlements.
-- 3. Creates public.public_performance_stats view (aggregates ONLY settled,
--    unflagged, non-synthetic signals; DRAW counts as loss; hides any group
--    with < 30 settled signals).
-- 4. Creates public.public_confidence_calibration view (exposes Low/Medium/High
--    observed hit rates ONLY when a profile has >= 200 settled signals).
-- =========================================================================

-- 1. Extend public.signals with settlement and integrity fields
ALTER TABLE public.signals
  ADD COLUMN IF NOT EXISTS outcome TEXT NULL,
  ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS settlement_price NUMERIC(18, 6) NULL,
  ADD COLUMN IF NOT EXISTS r_multiple NUMERIC(10, 4) NULL,
  ADD COLUMN IF NOT EXISTS payout_pct NUMERIC(5, 2) NULL,
  ADD COLUMN IF NOT EXISTS expiry_epoch BIGINT NULL,
  ADD COLUMN IF NOT EXISTS settled_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS outcome_source TEXT NULL,
  ADD COLUMN IF NOT EXISTS integrity_flagged BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS integrity_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS verified_entry_price NUMERIC(18, 6) NULL,
  ADD COLUMN IF NOT EXISTS entry_atr NUMERIC(18, 6) NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  ALTER TABLE public.signals DROP CONSTRAINT IF EXISTS signals_outcome_check;
  ALTER TABLE public.signals ADD CONSTRAINT signals_outcome_check
    CHECK (outcome IS NULL OR outcome IN ('WIN', 'LOSS', 'DRAW'));

  ALTER TABLE public.signals DROP CONSTRAINT IF EXISTS signals_payout_pct_check;
  ALTER TABLE public.signals ADD CONSTRAINT signals_payout_pct_check
    CHECK (payout_pct IS NULL OR (payout_pct > 0 AND payout_pct <= 100));
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_signals_unsettled_queue
  ON public.signals(created_at ASC)
  WHERE settled_at IS NULL AND direction IN ('CALL', 'PUT', 'BUY', 'SELL');

CREATE INDEX IF NOT EXISTS idx_signals_settled_stats
  ON public.signals(profile, asset, settled_at DESC)
  WHERE settled_at IS NOT NULL AND integrity_flagged = FALSE;

-- 2. Strictly enforce server-only writes on public.signals and public.trade_outcomes
-- Users can read only their own signals; public aggregate stats come exclusively from
-- public_performance_stats and public_confidence_calibration views.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.signals FROM PUBLIC, anon, authenticated;
REVOKE SELECT ON TABLE public.signals FROM anon;
GRANT SELECT ON TABLE public.signals TO authenticated;
GRANT ALL ON TABLE public.signals TO service_role;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.trade_outcomes FROM PUBLIC, anon, authenticated;
REVOKE SELECT ON TABLE public.trade_outcomes FROM anon;
GRANT SELECT ON TABLE public.trade_outcomes TO authenticated;
GRANT ALL ON TABLE public.trade_outcomes TO service_role;

DROP POLICY IF EXISTS "signals_public_select" ON public.signals;
DROP POLICY IF EXISTS "signals_admin_insert" ON public.signals;
DROP POLICY IF EXISTS "signals_owner_or_admin_select" ON public.signals;
DROP POLICY IF EXISTS "signals_service_write" ON public.signals;

CREATE POLICY "signals_owner_or_admin_select" ON public.signals
  FOR SELECT TO authenticated
  USING (
    user_id = public.get_current_user_id()
    OR public.is_admin()
    OR auth.jwt()->>'role' = 'service_role'
  );

CREATE POLICY "signals_service_write" ON public.signals
  FOR ALL TO service_role
  USING (auth.jwt()->>'role' = 'service_role')
  WITH CHECK (auth.jwt()->>'role' = 'service_role');

DROP POLICY IF EXISTS "trade_outcomes_public_select" ON public.trade_outcomes;
DROP POLICY IF EXISTS "trade_outcomes_admin_insert" ON public.trade_outcomes;
DROP POLICY IF EXISTS "trade_outcomes_owner_or_admin_select" ON public.trade_outcomes;
DROP POLICY IF EXISTS "trade_outcomes_service_write" ON public.trade_outcomes;

CREATE POLICY "trade_outcomes_owner_or_admin_select" ON public.trade_outcomes
  FOR SELECT TO authenticated
  USING (
    user_id = public.get_current_user_id()
    OR public.is_admin()
    OR auth.jwt()->>'role' = 'service_role'
  );

CREATE POLICY "trade_outcomes_service_write" ON public.trade_outcomes
  FOR ALL TO service_role
  USING (auth.jwt()->>'role' = 'service_role')
  WITH CHECK (auth.jwt()->>'role' = 'service_role');

-- Do not broadcast individual user signal/outcome rows over public realtime
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.signals;
  ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS public.trade_outcomes;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- 3. Public Aggregate View: public.public_performance_stats
-- Aggregates ONLY settled, unflagged, non-synthetic directional signals.
-- DRAW counts as a loss in win_rate_pct and Wilson 95% CI.
-- Returns NO rows for any (profile, asset) group with fewer than 30 settled signals.
CREATE OR REPLACE VIEW public.public_performance_stats AS
WITH clean_signals AS (
  SELECT
    CASE
      WHEN UPPER(COALESCE(s.profile, '')) IN ('BINARY_QUICK', 'MT5') THEN UPPER(s.profile)
      WHEN UPPER(s.direction) IN ('BUY', 'SELL') THEN 'MT5'
      ELSE 'BINARY_QUICK'
    END AS resolved_profile,
    s.asset,
    s.outcome,
    s.r_multiple,
    COALESCE(s.payout_pct, 85.0)::NUMERIC AS effective_payout_pct,
    s.created_at
  FROM public.signals s
  WHERE s.settled_at IS NOT NULL
    AND s.outcome IN ('WIN', 'LOSS', 'DRAW')
    AND UPPER(s.direction) IN ('CALL', 'PUT', 'BUY', 'SELL')
    AND COALESCE(s.integrity_flagged, FALSE) = FALSE
    AND s.asset !~* '^(R_|1HZ|BOOM|CRASH|JD[0-9]+|STPRNG|RDBEAR|RDBULL)'
    AND s.asset !~* '(volatility|boom|crash|jump|step|range\s*break|synthetic)'
    AND COALESCE(s.inputs_snapshot->>'market', '') <> 'synthetic_index'
),
grouped AS (
  SELECT
    cs.resolved_profile AS profile,
    cs.asset,
    COUNT(*)::INTEGER AS settled_count,
    COUNT(*) FILTER (WHERE cs.outcome = 'WIN')::INTEGER AS wins,
    COUNT(*) FILTER (WHERE cs.outcome IN ('LOSS', 'DRAW'))::INTEGER AS losses,
    COUNT(*) FILTER (WHERE cs.outcome = 'DRAW')::INTEGER AS draws,
    MIN(cs.created_at) AS first_signal_at,
    MAX(cs.created_at) AS last_signal_at,
    (COUNT(*) FILTER (WHERE cs.outcome = 'WIN'))::DOUBLE PRECISION / COUNT(*)::DOUBLE PRECISION AS p_hat,
    AVG(cs.effective_payout_pct) FILTER (WHERE cs.resolved_profile = 'BINARY_QUICK') AS avg_payout_raw,
    AVG(cs.r_multiple::DOUBLE PRECISION) FILTER (WHERE cs.resolved_profile = 'MT5' AND cs.r_multiple IS NOT NULL) AS avg_r_raw,
    STDDEV_SAMP(cs.r_multiple::DOUBLE PRECISION) FILTER (WHERE cs.resolved_profile = 'MT5' AND cs.r_multiple IS NOT NULL) AS sd_r_raw,
    COUNT(cs.r_multiple) FILTER (WHERE cs.resolved_profile = 'MT5' AND cs.r_multiple IS NOT NULL)::INTEGER AS r_count
  FROM clean_signals cs
  GROUP BY cs.resolved_profile, cs.asset
  HAVING COUNT(*) >= 30
),
with_ci AS (
  SELECT
    g.*,
    (1.96::DOUBLE PRECISION * 1.96::DOUBLE PRECISION) AS z2,
    1.0::DOUBLE PRECISION + ((1.96::DOUBLE PRECISION * 1.96::DOUBLE PRECISION) / g.settled_count::DOUBLE PRECISION) AS wilson_denom
  FROM grouped g
)
SELECT
  w.profile,
  w.asset,
  w.settled_count,
  w.wins,
  w.losses,
  w.draws,
  w.first_signal_at,
  w.last_signal_at,
  ROUND((w.p_hat * 100.0)::NUMERIC, 2) AS win_rate_pct,
  ROUND(
    (
      GREATEST(
        0.0::DOUBLE PRECISION,
        (
          (w.p_hat + w.z2 / (2.0 * w.settled_count::DOUBLE PRECISION))
          - 1.96 * SQRT((w.p_hat * (1.0 - w.p_hat)) / w.settled_count::DOUBLE PRECISION + w.z2 / (4.0 * w.settled_count::DOUBLE PRECISION * w.settled_count::DOUBLE PRECISION))
        ) / w.wilson_denom
      ) * 100.0
    )::NUMERIC,
    2
  ) AS ci95_low_pct,
  ROUND(
    (
      LEAST(
        1.0::DOUBLE PRECISION,
        (
          (w.p_hat + w.z2 / (2.0 * w.settled_count::DOUBLE PRECISION))
          + 1.96 * SQRT((w.p_hat * (1.0 - w.p_hat)) / w.settled_count::DOUBLE PRECISION + w.z2 / (4.0 * w.settled_count::DOUBLE PRECISION * w.settled_count::DOUBLE PRECISION))
        ) / w.wilson_denom
      ) * 100.0
    )::NUMERIC,
    2
  ) AS ci95_high_pct,
  CASE
    WHEN w.profile = 'BINARY_QUICK' AND w.avg_payout_raw IS NOT NULL AND w.avg_payout_raw > 0
      THEN ROUND(w.avg_payout_raw::NUMERIC, 2)
    ELSE NULL
  END AS avg_payout_pct,
  CASE
    WHEN w.profile = 'BINARY_QUICK' AND w.avg_payout_raw IS NOT NULL AND w.avg_payout_raw > 0
      THEN ROUND((100.0 / (1.0 + (w.avg_payout_raw / 100.0)))::NUMERIC, 2)
    ELSE NULL
  END AS break_even_win_rate_pct,
  CASE
    WHEN w.profile = 'MT5' AND w.avg_r_raw IS NOT NULL
      THEN ROUND(w.avg_r_raw::NUMERIC, 3)
    ELSE NULL
  END AS avg_r,
  CASE
    WHEN w.profile = 'MT5' AND w.avg_r_raw IS NOT NULL AND w.sd_r_raw IS NOT NULL AND w.r_count >= 2
      THEN ROUND((w.avg_r_raw - 1.96 * (w.sd_r_raw / SQRT(w.r_count::DOUBLE PRECISION)))::NUMERIC, 3)
    ELSE NULL
  END AS r_ci95_low,
  CASE
    WHEN w.profile = 'MT5' AND w.avg_r_raw IS NOT NULL AND w.sd_r_raw IS NOT NULL AND w.r_count >= 2
      THEN ROUND((w.avg_r_raw + 1.96 * (w.sd_r_raw / SQRT(w.r_count::DOUBLE PRECISION)))::NUMERIC, 3)
    ELSE NULL
  END AS r_ci95_high
FROM with_ci w
ORDER BY w.settled_count DESC, w.profile ASC, w.asset ASC;

GRANT SELECT ON public.public_performance_stats TO anon, authenticated, service_role;

-- 4. Public Confidence Calibration View: public.public_confidence_calibration
-- Only reveals observed hit rates per strength band (Low / Medium / High) once a profile
-- reaches >= 200 settled, unflagged, non-synthetic signals.
CREATE OR REPLACE VIEW public.public_confidence_calibration AS
WITH clean_signals AS (
  SELECT
    CASE
      WHEN UPPER(COALESCE(s.profile, '')) IN ('BINARY_QUICK', 'MT5') THEN UPPER(s.profile)
      WHEN UPPER(s.direction) IN ('BUY', 'SELL') THEN 'MT5'
      ELSE 'BINARY_QUICK'
    END AS resolved_profile,
    s.strength,
    s.outcome
  FROM public.signals s
  WHERE s.settled_at IS NOT NULL
    AND s.outcome IN ('WIN', 'LOSS', 'DRAW')
    AND UPPER(s.direction) IN ('CALL', 'PUT', 'BUY', 'SELL')
    AND COALESCE(s.integrity_flagged, FALSE) = FALSE
    AND s.strength IN ('Low', 'Medium', 'High')
    AND s.asset !~* '^(R_|1HZ|BOOM|CRASH|JD[0-9]+|STPRNG|RDBEAR|RDBULL)'
    AND s.asset !~* '(volatility|boom|crash|jump|step|range\s*break|synthetic)'
    AND COALESCE(s.inputs_snapshot->>'market', '') <> 'synthetic_index'
),
eligible_profiles AS (
  SELECT resolved_profile
  FROM clean_signals
  GROUP BY resolved_profile
  HAVING COUNT(*) >= 200
),
grouped AS (
  SELECT
    cs.resolved_profile AS profile,
    cs.strength,
    COUNT(*)::INTEGER AS settled_count,
    COUNT(*) FILTER (WHERE cs.outcome = 'WIN')::INTEGER AS wins,
    COUNT(*) FILTER (WHERE cs.outcome IN ('LOSS', 'DRAW'))::INTEGER AS losses,
    (COUNT(*) FILTER (WHERE cs.outcome = 'WIN'))::DOUBLE PRECISION / COUNT(*)::DOUBLE PRECISION AS p_hat
  FROM clean_signals cs
  INNER JOIN eligible_profiles ep ON ep.resolved_profile = cs.resolved_profile
  GROUP BY cs.resolved_profile, cs.strength
),
with_ci AS (
  SELECT
    g.*,
    (1.96::DOUBLE PRECISION * 1.96::DOUBLE PRECISION) AS z2,
    1.0::DOUBLE PRECISION + ((1.96::DOUBLE PRECISION * 1.96::DOUBLE PRECISION) / g.settled_count::DOUBLE PRECISION) AS wilson_denom
  FROM grouped g
)
SELECT
  w.profile,
  w.strength,
  w.settled_count,
  w.wins,
  w.losses,
  ROUND((w.p_hat * 100.0)::NUMERIC, 2) AS win_rate_pct,
  ROUND(
    (
      GREATEST(
        0.0::DOUBLE PRECISION,
        (
          (w.p_hat + w.z2 / (2.0 * w.settled_count::DOUBLE PRECISION))
          - 1.96 * SQRT((w.p_hat * (1.0 - w.p_hat)) / w.settled_count::DOUBLE PRECISION + w.z2 / (4.0 * w.settled_count::DOUBLE PRECISION * w.settled_count::DOUBLE PRECISION))
        ) / w.wilson_denom
      ) * 100.0
    )::NUMERIC,
    2
  ) AS ci95_low_pct,
  ROUND(
    (
      LEAST(
        1.0::DOUBLE PRECISION,
        (
          (w.p_hat + w.z2 / (2.0 * w.settled_count::DOUBLE PRECISION))
          + 1.96 * SQRT((w.p_hat * (1.0 - w.p_hat)) / w.settled_count::DOUBLE PRECISION + w.z2 / (4.0 * w.settled_count::DOUBLE PRECISION * w.settled_count::DOUBLE PRECISION))
        ) / w.wilson_denom
      ) * 100.0
    )::NUMERIC,
    2
  ) AS ci95_high_pct
FROM with_ci w
ORDER BY w.profile ASC,
  CASE w.strength WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END;

GRANT SELECT ON public.public_confidence_calibration TO anon, authenticated, service_role;
