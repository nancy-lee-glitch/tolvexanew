-- =========================================================================
-- Stage 5A Local PostgreSQL Verification Script for 012_payments.sql
-- Execute inside a rollback-safe transaction against local/staging DB:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/verify-payments-012.sql
-- =========================================================================

BEGIN;

DO $$
DECLARE
  v_user_id BIGINT;
  v_credit_pkg_id INTEGER;
  v_vip_pkg_id INTEGER;
  v_credits_before INTEGER;
  v_credits_after INTEGER;
  v_ledger_count INTEGER;
  v_res JSONB;
  v_res2 JSONB;
  v_direct_id UUID;
  v_exp1 TIMESTAMPTZ;
  v_exp2 TIMESTAMPTZ;
BEGIN
  -- 1. Create ephemeral test user
  INSERT INTO public.users (username, email, role, credits, is_vip)
  VALUES ('pay_test_user', 'pay_test_user@example.test', 'USER', 10, FALSE)
  RETURNING id, credits INTO v_user_id, v_credits_before;

  -- 2. Create credit package + VIP package
  INSERT INTO public.pricing_packages (name, type, credits_amount, bonus_credits, price_usd, duration_days, is_active, sort_order)
  VALUES ('Test Credits', 'CREDITS', 25, 5, 10.00, NULL, TRUE, 98)
  RETURNING id INTO v_credit_pkg_id;

  INSERT INTO public.pricing_packages (name, type, credits_amount, bonus_credits, price_usd, duration_days, is_active, sort_order)
  VALUES ('Test VIP', 'VIP_30_DAY', 0, 0, 49.00, 30, TRUE, 99)
  RETURNING id INTO v_vip_pkg_id;

  -- 3. Test fulfill_order idempotency for credit package
  INSERT INTO public.payment_orders (payment_id, user_id, order_id, package_id, package_type, price_amount, price_currency, status)
  VALUES ('np_test_credits_1', v_user_id, 'TK_test_1', v_credit_pkg_id, 'CREDITS', 10.00, 'USD', 'waiting');

  v_res := public.fulfill_order('np_test_credits_1');
  v_res2 := public.fulfill_order('np_test_credits_1');

  SELECT credits INTO v_credits_after FROM public.users WHERE id = v_user_id;
  SELECT COUNT(*) INTO v_ledger_count FROM public.credit_ledger WHERE ref_id = 'np_test_credits_1';

  IF (v_res->>'ok')::BOOLEAN IS NOT TRUE OR (v_res2->>'already_processed')::BOOLEAN IS NOT TRUE THEN
    RAISE EXCEPTION 'fulfill_order idempotency check failed: % / %', v_res, v_res2;
  END IF;
  IF v_credits_after <> v_credits_before + 30 OR v_ledger_count <> 1 THEN
    RAISE EXCEPTION 'Expected credits=% and ledger_count=1, got % and %', v_credits_before + 30, v_credits_after, v_ledger_count;
  END IF;

  -- 4. Test fulfill_order VIP extension from GREATEST(now(), vip_expires_at)
  INSERT INTO public.payment_orders (payment_id, user_id, order_id, package_id, package_type, price_amount, price_currency, status)
  VALUES ('np_test_vip_1', v_user_id, 'TK_test_vip_1', v_vip_pkg_id, 'VIP_30_DAY', 49.00, 'USD', 'waiting');

  v_res := public.fulfill_order('np_test_vip_1');
  SELECT vip_expires_at INTO v_exp1 FROM public.users WHERE id = v_user_id;

  INSERT INTO public.payment_orders (payment_id, user_id, order_id, package_id, package_type, price_amount, price_currency, status)
  VALUES ('np_test_vip_2', v_user_id, 'TK_test_vip_2', v_vip_pkg_id, 'VIP_30_DAY', 49.00, 'USD', 'waiting');

  v_res2 := public.fulfill_order('np_test_vip_2');
  SELECT vip_expires_at INTO v_exp2 FROM public.users WHERE id = v_user_id;

  IF v_exp2 <= v_exp1 + INTERVAL '29 days' THEN
    RAISE EXCEPTION 'VIP extension did not stack from current vip_expires_at: % -> %', v_exp1, v_exp2;
  END IF;

  -- 5. Test fulfill_direct_order idempotency
  INSERT INTO public.direct_orders (user_id, package_id, amount, tx_hash, status)
  VALUES (v_user_id, v_credit_pkg_id::TEXT, 10.00, '0xTestTxHash123456', 'PENDING')
  RETURNING id INTO v_direct_id;

  v_res := public.fulfill_direct_order(v_direct_id, NULL, 'Verified SQL test');
  v_res2 := public.fulfill_direct_order(v_direct_id, NULL, 'Replay attempt');

  SELECT credits INTO v_credits_after FROM public.users WHERE id = v_user_id;
  IF (v_res2->>'already_processed')::BOOLEAN IS NOT TRUE OR v_credits_after <> v_credits_before + 60 THEN
    RAISE EXCEPTION 'fulfill_direct_order idempotency failed: balance=% res2=%', v_credits_after, v_res2;
  END IF;

  RAISE NOTICE 'ALL Stage 5A SQL assertions passed cleanly.';
END $$;

ROLLBACK;
