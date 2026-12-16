-- =========================================================================
-- MIGRATION 020: K1 Server-Side Entry Lock Window (entry_epoch & entry_source)
-- =========================================================================
-- 1. Adds entry_epoch (BIGINT) and entry_source ('server' | 'client') to
--    public.signals. Existing rows remain NULL for both columns.
-- 2. Partial index supports fast sweeps for unsettled rows with pending entry_epoch.
-- 3. Keeps direct client INSERT/UPDATE/DELETE revoked so only service_role can
--    record or update server-verified entry_price, entry_epoch, and entry_source.
-- =========================================================================

ALTER TABLE public.signals
  ADD COLUMN IF NOT EXISTS entry_epoch BIGINT NULL,
  ADD COLUMN IF NOT EXISTS entry_source TEXT NULL;

DO $$
BEGIN
  ALTER TABLE public.signals DROP CONSTRAINT IF EXISTS signals_entry_source_check;
  ALTER TABLE public.signals ADD CONSTRAINT signals_entry_source_check
    CHECK (entry_source IS NULL OR entry_source IN ('server', 'client'));
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_signals_unsettled_entry_epoch
  ON public.signals(entry_epoch)
  WHERE settled_at IS NULL AND entry_epoch IS NOT NULL;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.signals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.signals TO authenticated;
GRANT ALL ON TABLE public.signals TO service_role;
