-- =========================================================================
-- Migration 012: NOWPayments & Direct Order Backend Hardening (Idempotent)
-- Stage 5A: Payments backend only
-- =========================================================================

-- 1. PRICING PACKAGES: Add explicit duration_days for VIP/timed plans
ALTER TABLE public.pricing_packages
  ADD COLUMN IF NOT EXISTS duration_days INTEGER;

UPDATE public.pricing_packages
SET duration_days = CASE
  WHEN UPPER(COALESCE(type, '')) LIKE 'VIP%' THEN COALESCE(duration_days, 30)
  ELSE duration_days
END
WHERE UPPER(COALESCE(type, '')) LIKE 'VIP%' AND duration_days IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'pricing_packages_duration_days_check'
  ) THEN
    ALTER TABLE public.pricing_packages
      ADD CONSTRAINT pricing_packages_duration_days_check
      CHECK (duration_days IS NULL OR duration_days > 0);
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- 2. DIRECT ORDERS: Add processed_at idempotency marker + prevent duplicate open pending orders
ALTER TABLE public.direct_orders
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ;

UPDATE public.direct_orders
SET processed_at = COALESCE(reviewed_at, created_at, NOW())
WHERE status = 'APPROVED' AND processed_at IS NULL;

-- Safely deduplicate any historical duplicate PENDING rows (keeping newest) before adding unique index
DO $$
BEGIN
  WITH ranked AS (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY user_id, package_id
             ORDER BY created_at DESC NULLS LAST, id DESC
           ) AS rn
    FROM public.direct_orders
    WHERE status = 'PENDING' AND user_id IS NOT NULL
  )
  UPDATE public.direct_orders d
  SET status = 'REJECTED',
      reviewer_notes = COALESCE(NULLIF(d.reviewer_notes, ''), 'Superseded duplicate pending order'),
      reviewed_at = COALESCE(d.reviewed_at, NOW())
  FROM ranked r
  WHERE d.id = r.id AND r.rn > 1;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_direct_orders_one_open_pending
  ON public.direct_orders (user_id, package_id)
  WHERE status = 'PENDING' AND user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_orders_user_id
  ON public.payment_orders (user_id, created_at DESC);

-- Direct orders must only be inserted via authenticated server endpoint (/api/payments/direct)
-- so package prices cannot be forged client-side.
DROP POLICY IF EXISTS "direct_orders_user_insert" ON public.direct_orders;

-- Ensure no legacy gateway secrets remain in app_settings
DELETE FROM public.app_settings WHERE key = 'nowpayments_config';

-- 3. PAYMENT EVENTS AUDIT TABLE (Service-role only, never accessible from browser)
CREATE TABLE IF NOT EXISTS public.payment_events (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  payment_id TEXT,
  provider TEXT NOT NULL DEFAULT 'nowpayments',
  status TEXT,
  payload JSONB NOT NULL,
  signature_valid BOOLEAN NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_events_payment_id
  ON public.payment_events (payment_id, received_at DESC);

ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_events FROM public, anon, authenticated;
GRANT ALL ON TABLE public.payment_events TO service_role;

DROP POLICY IF EXISTS "payment_events_service_role_only" ON public.payment_events;
CREATE POLICY "payment_events_service_role_only" ON public.payment_events
  FOR ALL
  USING (auth.jwt()->>'role' = 'service_role')
  WITH CHECK (auth.jwt()->>'role' = 'service_role');

-- 4. ATOMIC IDEMPOTENT GATEWAY FULFILLMENT: public.fulfill_order(p_payment_id TEXT)
CREATE OR REPLACE FUNCTION public.fulfill_order(p_payment_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_payment_id TEXT := TRIM(COALESCE(p_payment_id, ''));
  v_order public.payment_orders%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_pkg public.pricing_packages%ROWTYPE;
  v_pkg_found BOOLEAN := FALSE;
  v_is_vip BOOLEAN := FALSE;
  v_has_credits BOOLEAN := FALSE;
  v_credits_to_add INTEGER := 0;
  v_new_balance INTEGER := 0;
  v_duration_days INTEGER := 30;
  v_base_time TIMESTAMPTZ;
  v_new_expiry TIMESTAMPTZ := NULL;
BEGIN
  IF v_clean_payment_id = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Payment ID is required.');
  END IF;

  -- Lock order row for update inside transaction
  SELECT * INTO v_order
  FROM public.payment_orders
  WHERE payment_id = v_clean_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Payment order not found.');
  END IF;

  -- Strict idempotency guard: never double-credit or extend twice
  IF v_order.processed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already_processed', true,
      'payment_id', v_clean_payment_id,
      'processed_at', v_order.processed_at
    );
  END IF;

  IF v_order.user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Order has no associated user.');
  END IF;

  -- Lock target user row
  SELECT * INTO v_user
  FROM public.users
  WHERE id = v_order.user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'User account not found.');
  END IF;

  IF v_order.package_id IS NOT NULL THEN
    SELECT * INTO v_pkg
    FROM public.pricing_packages
    WHERE id = v_order.package_id;
    v_pkg_found := FOUND;
  END IF;

  IF NOT v_pkg_found THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Associated pricing package not found.');
  END IF;

  v_is_vip := (
    UPPER(COALESCE(v_pkg.type, v_order.package_type, '')) LIKE 'VIP%'
    OR COALESCE(v_pkg.duration_days, 0) > 0
  );

  v_credits_to_add := GREATEST(0, COALESCE(v_pkg.credits_amount, 0) + COALESCE(v_pkg.bonus_credits, 0));
  v_has_credits := (NOT v_is_vip) OR (UPPER(COALESCE(v_pkg.type, '')) = 'BUNDLE' AND v_credits_to_add > 0);
  v_new_balance := v_user.credits;

  IF v_has_credits AND v_credits_to_add > 0 THEN
    v_new_balance := v_user.credits + v_credits_to_add;

    UPDATE public.users
    SET credits = v_new_balance,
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
      v_credits_to_add,
      'nowpayments_purchase',
      v_clean_payment_id,
      v_new_balance
    );
  END IF;

  IF v_is_vip THEN
    v_duration_days := GREATEST(1, COALESCE(v_pkg.duration_days, 30));
    v_base_time := GREATEST(NOW(), COALESCE(v_user.vip_expires_at, NOW()));
    v_new_expiry := v_base_time + make_interval(days => v_duration_days);

    UPDATE public.users
    SET is_vip = TRUE,
        vip_expires_at = v_new_expiry,
        updated_at = NOW()
    WHERE id = v_user.id;
  END IF;

  UPDATE public.payment_orders
  SET status = 'finished',
      processed_at = NOW(),
      updated_at = NOW()
  WHERE id = v_order.id;

  INSERT INTO public.audit_logs (
    admin_id,
    action,
    target_type,
    target_id,
    details
  ) VALUES (
    NULL,
    'FULFILL_PAYMENT_ORDER',
    'payment_orders',
    v_clean_payment_id,
    jsonb_build_object(
      'user_id', v_user.id,
      'package_id', v_pkg.id,
      'package_type', v_pkg.type,
      'credits_added', CASE WHEN v_has_credits THEN v_credits_to_add ELSE 0 END,
      'balance_after', v_new_balance,
      'vip_expires_at', v_new_expiry
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'already_processed', false,
    'payment_id', v_clean_payment_id,
    'user_id', v_user.id,
    'credits_added', CASE WHEN v_has_credits THEN v_credits_to_add ELSE 0 END,
    'balance_after', v_new_balance,
    'is_vip', CASE WHEN v_is_vip THEN TRUE ELSE v_user.is_vip END,
    'vip_expires_at', v_new_expiry
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fulfill_order(TEXT) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_order(TEXT) TO service_role;

-- 5. ATOMIC IDEMPOTENT DIRECT ORDER FULFILLMENT: public.fulfill_direct_order(p_order_id UUID, ...)
CREATE OR REPLACE FUNCTION public.fulfill_direct_order(
  p_order_id UUID,
  p_admin_id BIGINT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.direct_orders%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_pkg public.pricing_packages%ROWTYPE;
  v_pkg_found BOOLEAN := FALSE;
  v_is_vip BOOLEAN := FALSE;
  v_has_credits BOOLEAN := FALSE;
  v_credits_to_add INTEGER := 0;
  v_new_balance INTEGER := 0;
  v_duration_days INTEGER := 30;
  v_base_time TIMESTAMPTZ;
  v_new_expiry TIMESTAMPTZ := NULL;
  v_clean_pkg_id TEXT;
BEGIN
  IF p_order_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Order ID is required.');
  END IF;

  SELECT * INTO v_order
  FROM public.direct_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Direct order not found.');
  END IF;

  -- Strict idempotency guard
  IF v_order.processed_at IS NOT NULL OR v_order.status = 'APPROVED' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already_processed', true,
      'order_id', v_order.id,
      'processed_at', COALESCE(v_order.processed_at, v_order.reviewed_at)
    );
  END IF;

  IF v_order.status = 'REJECTED' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Order was already rejected.');
  END IF;

  IF v_order.user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Associated user not found.');
  END IF;

  SELECT * INTO v_user
  FROM public.users
  WHERE id = v_order.user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'User account not found.');
  END IF;

  v_clean_pkg_id := TRIM(COALESCE(v_order.package_id, ''));
  IF v_clean_pkg_id ~ '^\d+$' THEN
    SELECT * INTO v_pkg
    FROM public.pricing_packages
    WHERE id = v_clean_pkg_id::INTEGER;
    v_pkg_found := FOUND;
  ELSIF UPPER(v_clean_pkg_id) LIKE 'VIP%' THEN
    SELECT * INTO v_pkg
    FROM public.pricing_packages
    WHERE UPPER(type) LIKE 'VIP%'
    ORDER BY sort_order ASC
    LIMIT 1;
    v_pkg_found := FOUND;
  END IF;

  IF v_pkg_found THEN
    v_is_vip := (
      UPPER(COALESCE(v_pkg.type, '')) LIKE 'VIP%'
      OR COALESCE(v_pkg.duration_days, 0) > 0
    );
    v_credits_to_add := GREATEST(0, COALESCE(v_pkg.credits_amount, 0) + COALESCE(v_pkg.bonus_credits, 0));
    v_has_credits := (NOT v_is_vip) OR (UPPER(COALESCE(v_pkg.type, '')) = 'BUNDLE' AND v_credits_to_add > 0);
    v_duration_days := GREATEST(1, COALESCE(v_pkg.duration_days, 30));
  ELSE
    -- Legacy fallback if an old pre-Stage5A order referenced 'CREDITS' without numeric package id
    IF v_clean_pkg_id ~ '^\d+$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Associated pricing package not found.');
    END IF;
    v_is_vip := UPPER(v_clean_pkg_id) LIKE 'VIP%' OR COALESCE(v_order.amount, 0) >= 40;
    v_has_credits := NOT v_is_vip;
    v_credits_to_add := CASE WHEN v_has_credits THEN (CASE WHEN COALESCE(v_order.amount, 0) >= 20 THEN 80 ELSE 10 END) ELSE 0 END;
    v_duration_days := 30;
  END IF;

  v_new_balance := v_user.credits;

  IF v_has_credits AND v_credits_to_add > 0 THEN
    v_new_balance := v_user.credits + v_credits_to_add;

    UPDATE public.users
    SET credits = v_new_balance,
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
      v_credits_to_add,
      'manual_order_credit_approval',
      v_order.id::TEXT,
      v_new_balance
    );
  END IF;

  IF v_is_vip THEN
    v_base_time := GREATEST(NOW(), COALESCE(v_user.vip_expires_at, NOW()));
    v_new_expiry := v_base_time + make_interval(days => v_duration_days);

    UPDATE public.users
    SET is_vip = TRUE,
        vip_expires_at = v_new_expiry,
        updated_at = NOW()
    WHERE id = v_user.id;
  END IF;

  UPDATE public.direct_orders
  SET status = 'APPROVED',
      processed_at = NOW(),
      reviewed_at = NOW(),
      reviewed_by = COALESCE(p_admin_id, reviewed_by),
      reviewer_notes = COALESCE(NULLIF(TRIM(p_notes), ''), reviewer_notes, 'Payment verified by administrator')
  WHERE id = v_order.id;

  INSERT INTO public.audit_logs (
    admin_id,
    action,
    target_type,
    target_id,
    details
  ) VALUES (
    p_admin_id,
    'APPROVE_DIRECT_ORDER',
    'direct_orders',
    v_order.id::TEXT,
    jsonb_build_object(
      'user_id', v_user.id,
      'amount', v_order.amount,
      'package_id', v_order.package_id,
      'is_vip', v_is_vip,
      'credits_added', CASE WHEN v_has_credits THEN v_credits_to_add ELSE 0 END,
      'balance_after', v_new_balance,
      'vip_expires_at', v_new_expiry
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'already_processed', false,
    'order_id', v_order.id,
    'user_id', v_user.id,
    'credits_added', CASE WHEN v_has_credits THEN v_credits_to_add ELSE 0 END,
    'balance_after', v_new_balance,
    'is_vip', CASE WHEN v_is_vip THEN TRUE ELSE v_user.is_vip END,
    'vip_expires_at', v_new_expiry
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fulfill_direct_order(UUID, BIGINT, TEXT) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_direct_order(UUID, BIGINT, TEXT) TO service_role;
