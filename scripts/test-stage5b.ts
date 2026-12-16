import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CREDIT_COSTS,
  DEFAULT_SCANNER_LIMITS,
  aggregateDailyRevenue,
  buildReceiptData,
  buildResumablePayment,
  evaluateScanAccess,
  findBannedPricingTerms,
  formatLedgerReasonPlain,
  getLowCreditNudge,
  getNextStatusPollDelayMs,
  getVipExpiryNudge,
  normalizeUserOrders,
  selectThreePricingCards,
} from '../src/utils/billingLogic.ts';
import type { PricingPackage, UserProfile } from '../src/types.ts';

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 101,
    username: 'tester',
    email: 'tester@example.com',
    role: 'USER',
    credits: 10,
    is_vip: false,
    vip_expires_at: null,
    vip_days_left: 0,
    vip_hours_left: 0,
    vip_seconds_left: 0,
    ...overrides,
  };
}

function run() {
  const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);

  // 1. Scan access enforcement (guest, asset allowlist, cooldown, credit costs, VIP cap, expired VIP, Admin)
  const guestEval = evaluateScanAccess({
    isAuthenticated: false,
    isAdmin: false,
    isVip: false,
    credits: 10,
    nowMs,
    profile: 'binary',
    assetSymbol: 'frxEURUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(guestEval.allowed, false);
  assert.equal(guestEval.code, 'UNAUTHENTICATED');

  const restrictedAssetEval = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: false,
    isVip: false,
    credits: 10,
    nowMs,
    profile: 'binary',
    assetSymbol: 'frxXAUUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(restrictedAssetEval.allowed, false);
  assert.equal(restrictedAssetEval.code, 'ASSET_RESTRICTED');

  const cooldownEval = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: false,
    isVip: false,
    credits: 10,
    lastScanAtMs: nowMs - 22_000,
    nowMs,
    profile: 'binary',
    assetSymbol: 'frxEURUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(cooldownEval.allowed, false);
  assert.equal(cooldownEval.code, 'COOLDOWN');
  assert.equal(cooldownEval.retryAfterSeconds, 38);

  const binaryWith1Credit = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: false,
    isVip: false,
    credits: 1,
    lastScanAtMs: nowMs - 65_000,
    nowMs,
    profile: 'binary',
    assetSymbol: 'frxEURUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(binaryWith1Credit.allowed, true);
  assert.equal(binaryWith1Credit.cost, 1);

  const mt5With1Credit = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: false,
    isVip: false,
    credits: 1,
    lastScanAtMs: nowMs - 65_000,
    nowMs,
    profile: 'mt5',
    assetSymbol: 'frxEURUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(mt5With1Credit.allowed, false);
  assert.equal(mt5With1Credit.code, 'INSUFFICIENT_CREDITS');
  assert.equal(mt5With1Credit.cost, 2);

  const vipAllowedAnyAsset = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: false,
    isVip: true,
    vipExpiresAt: new Date(nowMs + 5 * 86_400_000).toISOString(),
    credits: 0,
    lastScanAtMs: nowMs - 2_000,
    dailyScansDate: todayUtc,
    dailyScansCount: 10,
    nowMs,
    profile: 'mt5',
    assetSymbol: 'frxXAUUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(vipAllowedAnyAsset.allowed, true);
  assert.equal(vipAllowedAnyAsset.cost, 0);
  assert.equal(vipAllowedAnyAsset.isUnlimited, true);
  assert.equal(vipAllowedAnyAsset.remainingDaily, DEFAULT_SCANNER_LIMITS.vipDailyFairUseCap - 11);

  const vipAtCap = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: false,
    isVip: true,
    vipExpiresAt: new Date(nowMs + 5 * 86_400_000).toISOString(),
    credits: 0,
    dailyScansDate: todayUtc,
    dailyScansCount: DEFAULT_SCANNER_LIMITS.vipDailyFairUseCap,
    nowMs,
    profile: 'binary',
    assetSymbol: 'frxXAUUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(vipAtCap.allowed, false);
  assert.equal(vipAtCap.code, 'DAILY_CAP_REACHED');

  const vipCapResetsNextDay = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: false,
    isVip: true,
    vipExpiresAt: new Date(nowMs + 5 * 86_400_000).toISOString(),
    credits: 0,
    dailyScansDate: '2026-12-05',
    dailyScansCount: DEFAULT_SCANNER_LIMITS.vipDailyFairUseCap,
    nowMs,
    profile: 'binary',
    assetSymbol: 'frxXAUUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(vipCapResetsNextDay.allowed, true);

  const expiredVipTreatedAsFree = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: false,
    isVip: true,
    vipExpiresAt: new Date(nowMs - 10_000).toISOString(),
    credits: 5,
    nowMs,
    profile: 'binary',
    assetSymbol: 'frxXAUUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(expiredVipTreatedAsFree.allowed, false);
  assert.equal(expiredVipTreatedAsFree.code, 'ASSET_RESTRICTED');

  const adminBypass = evaluateScanAccess({
    isAuthenticated: true,
    isAdmin: true,
    isVip: false,
    credits: 0,
    dailyScansDate: todayUtc,
    dailyScansCount: 5000,
    nowMs,
    profile: 'mt5',
    assetSymbol: 'frxXAUUSD',
    creditCosts: DEFAULT_CREDIT_COSTS,
    scannerLimits: DEFAULT_SCANNER_LIMITS,
  });
  assert.equal(adminBypass.allowed, true);

  // 2. Low-credit & VIP expiry nudges
  assert.equal(getLowCreditNudge(makeUser(), 3), null);
  assert.equal(getLowCreditNudge(makeUser(), 2)?.kind, 'low_credits');
  assert.equal(getLowCreditNudge(makeUser(), 2)?.tone, 'amber');
  assert.equal(getLowCreditNudge(makeUser(), 0)?.tone, 'rose');
  assert.equal(
    getLowCreditNudge(
      makeUser({ is_vip: true, vip_expires_at: new Date(Date.now() + 86_400_000 * 10).toISOString() }),
      0
    ),
    null
  );

  assert.equal(
    getVipExpiryNudge(
      makeUser({ is_vip: true, vip_expires_at: new Date(nowMs + 10 * 86_400_000).toISOString() }),
      nowMs
    ),
    null
  );
  assert.equal(
    getVipExpiryNudge(
      makeUser({ is_vip: true, vip_expires_at: new Date(nowMs + 5 * 86_400_000).toISOString() }),
      nowMs
    )?.kind,
    'vip_expiring_soon'
  );
  assert.equal(
    getVipExpiryNudge(
      makeUser({ is_vip: true, vip_expires_at: new Date(nowMs + 12 * 3_600_000).toISOString() }),
      nowMs
    )?.kind,
    'vip_expiring_today'
  );

  // 3. Status polling backoff starts at 5s and caps cleanly at 15s
  assert.equal(getNextStatusPollDelayMs(1), 5000);
  assert.equal(getNextStatusPollDelayMs(2), 7500);
  assert.equal(getNextStatusPollDelayMs(3), 10000);
  assert.equal(getNextStatusPollDelayMs(4), 12500);
  assert.equal(getNextStatusPollDelayMs(5), 15000);
  assert.equal(getNextStatusPollDelayMs(25), 15000);

  // 4. Unified orders, resume helper, receipt, daily revenue, ledger labels, and 3-card selection
  const normalized = normalizeUserOrders(
    [
      {
        payment_id: 'np_wait_1',
        order_id: 'TK_1',
        package_name: 'Starter Credits',
        package_type: 'CREDITS',
        price_amount: 9,
        pay_currency: 'usdttrc20',
        pay_address: 'TAddr123',
        pay_amount: 9.05,
        status: 'waiting',
        created_at: '2026-12-06T10:00:00.000Z',
      },
      {
        payment_id: 'np_done_2',
        order_id: 'TK_2',
        package_name: 'VIP Pass',
        package_type: 'VIP_30_DAY',
        price_amount: 49,
        pay_currency: 'btc',
        pay_address: 'bc1qxyz',
        pay_amount: 0.0005,
        status: 'finished',
        processed_at: '2026-12-06T11:00:00.000Z',
        created_at: '2026-12-06T10:50:00.000Z',
      },
    ],
    [
      {
        id: 77,
        package_id: '2',
        package_name: 'Best-Value Pack',
        amount: 19,
        tx_hash: '0xabc123',
        status: 'APPROVED',
        created_at: '2026-12-05T09:00:00.000Z',
      },
    ]
  );
  assert.equal(normalized.length, 3);
  const waitingOrder = normalized.find((o) => o.reference === 'np_wait_1')!;
  const doneOrder = normalized.find((o) => o.reference === 'np_done_2')!;
  assert.equal(waitingOrder.canResume, true);
  assert.equal(doneOrder.canResume, false);
  const resumable = buildResumablePayment(waitingOrder);
  assert.equal(resumable?.paymentId, 'np_wait_1');
  assert.equal(buildResumablePayment(doneOrder), null);

  const receipt = buildReceiptData(doneOrder);
  assert.equal(receipt.amountUsdText, '$49.00 USD');
  assert.equal(receipt.referenceLabel, 'Payment ID');

  const rev = aggregateDailyRevenue(
    [
      { status: 'finished', price_amount: 49, processed_at: '2026-12-06T11:00:00.000Z' },
      { status: 'partially_paid', price_amount: 9, processed_at: null, created_at: '2026-12-06T11:00:00.000Z' },
    ],
    [
      { status: 'APPROVED', amount: 19, processed_at: '2026-12-06T12:00:00.000Z' },
      { status: 'PENDING', amount: 15, created_at: '2026-12-06T12:00:00.000Z' },
    ],
    30
  );
  assert.equal(rev.totalRevenueUsd, 68);
  assert.equal(rev.completedOrdersCount, 2);
  assert.equal(rev.rows[0].gatewayUsd, 49);
  assert.equal(rev.rows[0].manualUsd, 19);

  assert.equal(formatLedgerReasonPlain('signal_computation_mt5'), 'Setup Scanner run (MT5 plan)');
  assert.equal(formatLedgerReasonPlain('admin: invoice adjustment'), 'Admin adjustment (invoice adjustment)');

  const pkgs: PricingPackage[] = [
    { id: 1, name: 'Starter', type: 'CREDITS', credits_amount: 10, bonus_credits: 0, price_usd: 5, is_active: true, sort_order: 1 },
    { id: 2, name: 'Small', type: 'CREDITS', credits_amount: 25, bonus_credits: 0, price_usd: 10, is_active: true, sort_order: 2 },
    { id: 3, name: 'Pro Pack', type: 'CREDITS', credits_amount: 60, bonus_credits: 15, price_usd: 20, badge_label: 'Popular', is_active: true, sort_order: 3 },
    { id: 4, name: 'VIP 30d', type: 'VIP_30_DAY', credits_amount: 0, bonus_credits: 0, price_usd: 49, duration_days: 30, is_active: true, sort_order: 4 },
  ];
  const three = selectThreePricingCards(pkgs);
  assert.equal(three.length, 3);
  assert.deepEqual(three.map((p) => p.id), [1, 3, 4]);

  // 5. Static content, banned pricing words, and brand-token compliance checks
  const pricingContent = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/PricingCheckoutView.tsx'),
    'utf8'
  );
  const bannedFound = findBannedPricingTerms(pricingContent);
  assert.deepEqual(
    bannedFound,
    [],
    `PricingCheckoutView.tsx must not contain banned words: ${bannedFound.join(', ')}`
  );

  for (const rel of [
    'src/components/PricingCheckoutView.tsx',
    'src/components/BillingPage.tsx',
    'src/components/BillingNudgeBanner.tsx',
    'src/components/AdminMoneyTab.tsx',
    'src/components/AdminCenter.tsx',
  ]) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.equal(
      /tickvere/i.test(content),
      false,
      `${rel} must not contain hardcoded literal brand name (use useBrand().siteName)`
    );
  }

  const adminUsersApi = fs.readFileSync(
    path.resolve(process.cwd(), 'api/_routes/admin/users.ts'),
    'utf8'
  );
  assert.equal(
    adminUsersApi.includes('cleanReason.length < 3'),
    true,
    'api/admin/users.ts must require reason >= 3 chars for credit adjustment'
  );
  assert.equal(
    adminUsersApi.includes('credits: 9999'),
    false,
    'api/admin/users.ts must not set credits: 9999 when granting VIP'
  );

  const siteCfgContent = fs.readFileSync(
    path.resolve(process.cwd(), 'src/utils/siteConfigManager.ts'),
    'utf8'
  );
  assert.equal(
    siteCfgContent.includes("rpc('redeem_vip'"),
    false,
    'siteConfigManager.ts must call redeem_vip_code, not broken redeem_vip'
  );
  assert.equal(
    siteCfgContent.includes("rpc('redeem_vip_code'"),
    true,
    'siteConfigManager.ts must call redeem_vip_code'
  );

  console.log('✓ scripts/test-stage5b.ts passed all Stage 5B billing, scanner gate, and compliance checks.');
}

run();
