import type {
  CryptoWallet,
  NowPaymentsPayment,
  PricingPackage,
  UserProfile,
} from '../types.ts';

export interface CreditCostsConfig {
  binary: number;
  mt5: number;
}

export interface ScannerLimitsConfig {
  freeCooldownSeconds: number;
  freeAllowedAssets: string[];
  vipDailyFairUseCap: number;
  welcomeCredits: number;
  enabledCoins: string[];
  directWallets: CryptoWallet[];
}

export const DEFAULT_CREDIT_COSTS: CreditCostsConfig = {
  binary: 1,
  mt5: 2,
};

export const DEFAULT_DIRECT_WALLETS: CryptoWallet[] = [
  {
    id: 1,
    coinName: 'USDT (TRC20)',
    symbol: 'USDT',
    network: 'TRON / TRC-20',
    address: 'TYDzsxdUKGptqTxb3g58FjBvh3y8kK5n2o',
    active: true,
  },
  {
    id: 2,
    coinName: 'Bitcoin',
    symbol: 'BTC',
    network: 'Bitcoin Native SegWit',
    address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
    active: true,
  },
  {
    id: 3,
    coinName: 'Ethereum',
    symbol: 'ETH',
    network: 'Ethereum (ERC-20)',
    address: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
    active: true,
  },
];

export interface CheckoutCoinOption {
  code: string;
  name: string;
  network: string;
  note: string;
}

export const ALL_CHECKOUT_COINS: CheckoutCoinOption[] = [
  { code: 'usdttrc20', name: 'USDT (TRC-20)', network: 'Tron', note: 'Low network fee' },
  { code: 'usdtbsc', name: 'USDT (BEP-20)', network: 'BNB Smart Chain', note: 'Low network fee' },
  { code: 'btc', name: 'Bitcoin (BTC)', network: 'Bitcoin', note: 'Standard chain' },
  { code: 'eth', name: 'Ethereum (ETH)', network: 'Ethereum', note: 'ERC-20' },
  { code: 'ton', name: 'TON', network: 'The Open Network', note: 'Fast finality' },
  { code: 'sol', name: 'Solana (SOL)', network: 'Solana', note: 'Fast finality' },
  { code: 'ltc', name: 'Litecoin (LTC)', network: 'Litecoin', note: 'Low fee' },
];

export const DEFAULT_SCANNER_LIMITS: ScannerLimitsConfig = {
  freeCooldownSeconds: 60,
  freeAllowedAssets: ['frxEURUSD', 'frxGBPUSD', 'R_100', 'cryBTCUSD'],
  vipDailyFairUseCap: 200,
  welcomeCredits: 10,
  enabledCoins: ALL_CHECKOUT_COINS.map((c) => c.code),
  directWallets: DEFAULT_DIRECT_WALLETS,
};

export function normalizeCreditCosts(raw: Partial<CreditCostsConfig> | null | undefined): CreditCostsConfig {
  const binary = Number(raw?.binary);
  const mt5 = Number(raw?.mt5);
  return {
    binary: Number.isFinite(binary) && binary >= 1 ? Math.min(20, Math.round(binary)) : DEFAULT_CREDIT_COSTS.binary,
    mt5: Number.isFinite(mt5) && mt5 >= 1 ? Math.min(20, Math.round(mt5)) : DEFAULT_CREDIT_COSTS.mt5,
  };
}

export function normalizeScannerLimits(raw: Partial<ScannerLimitsConfig> | null | undefined): ScannerLimitsConfig {
  const freeCooldownSeconds = Number(raw?.freeCooldownSeconds);
  const vipDailyFairUseCap = Number(raw?.vipDailyFairUseCap);
  const welcomeCredits = Number(raw?.welcomeCredits);

  const freeAllowedAssets = Array.isArray(raw?.freeAllowedAssets)
    ? raw.freeAllowedAssets.map((s) => String(s || '').trim()).filter(Boolean)
    : DEFAULT_SCANNER_LIMITS.freeAllowedAssets;

  const enabledCoins = Array.isArray(raw?.enabledCoins)
    ? raw.enabledCoins.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
    : DEFAULT_SCANNER_LIMITS.enabledCoins;

  const directWallets =
    Array.isArray(raw?.directWallets) && raw.directWallets.length > 0
      ? raw.directWallets
          .filter((w) => w && w.address && w.symbol)
          .map((w, idx) => ({
            id: Number(w.id) || idx + 1,
            coinName: String(w.coinName || w.symbol),
            symbol: String(w.symbol),
            network: String(w.network || 'Mainnet'),
            address: String(w.address).trim(),
            active: w.active !== false,
          }))
      : DEFAULT_DIRECT_WALLETS;

  return {
    freeCooldownSeconds:
      Number.isFinite(freeCooldownSeconds) && freeCooldownSeconds >= 0
        ? Math.min(3600, Math.round(freeCooldownSeconds))
        : DEFAULT_SCANNER_LIMITS.freeCooldownSeconds,
    freeAllowedAssets:
      freeAllowedAssets.length > 0 ? freeAllowedAssets : DEFAULT_SCANNER_LIMITS.freeAllowedAssets,
    vipDailyFairUseCap:
      Number.isFinite(vipDailyFairUseCap) && vipDailyFairUseCap >= 5
        ? Math.min(5000, Math.round(vipDailyFairUseCap))
        : DEFAULT_SCANNER_LIMITS.vipDailyFairUseCap,
    welcomeCredits:
      Number.isFinite(welcomeCredits) && welcomeCredits >= 0
        ? Math.min(200, Math.round(welcomeCredits))
        : DEFAULT_SCANNER_LIMITS.welcomeCredits,
    enabledCoins: enabledCoins.length > 0 ? enabledCoins : DEFAULT_SCANNER_LIMITS.enabledCoins,
    directWallets,
  };
}

export function getEnabledCheckoutCoins(limits: ScannerLimitsConfig): CheckoutCoinOption[] {
  const allowed = new Set(limits.enabledCoins.map((c) => c.toLowerCase()));
  const filtered = ALL_CHECKOUT_COINS.filter((c) => allowed.has(c.code));
  if (filtered.length > 0) return filtered;
  return limits.enabledCoins.map((code) => ({
    code,
    name: code.toUpperCase(),
    network: 'Crypto network',
    note: 'Supported',
  }));
}

export function getScanCost(profile: 'binary' | 'mt5', costs: CreditCostsConfig): number {
  return profile === 'mt5' ? costs.mt5 : costs.binary;
}

export function isVipUserActive(
  user: Pick<UserProfile, 'is_vip' | 'vip_expires_at' | 'role'> | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  if (!user.is_vip) return false;
  if (!user.vip_expires_at) return true;
  const expMs = Date.parse(user.vip_expires_at);
  return Number.isFinite(expMs) ? expMs > nowMs : false;
}

export function isAssetAllowedForTier(
  assetSymbol: string,
  isUnlimited: boolean,
  limits: ScannerLimitsConfig
): boolean {
  if (isUnlimited) return true;
  const clean = String(assetSymbol || '').trim().toUpperCase();
  if (!clean) return false;
  return limits.freeAllowedAssets.some((a) => a.trim().toUpperCase() === clean);
}

export interface ScanAccessInput {
  isAuthenticated: boolean;
  isAdmin: boolean;
  isVip: boolean;
  vipExpiresAt?: string | null;
  credits: number;
  lastScanAtMs?: number | null;
  dailyScansDate?: string | null;
  dailyScansCount?: number;
  nowMs?: number;
  profile: 'binary' | 'mt5';
  assetSymbol: string;
  creditCosts: CreditCostsConfig;
  scannerLimits: ScannerLimitsConfig;
}

export type ScanAccessDenialCode =
  | 'UNAUTHENTICATED'
  | 'ASSET_RESTRICTED'
  | 'COOLDOWN'
  | 'INSUFFICIENT_CREDITS'
  | 'DAILY_CAP_REACHED';

export interface ScanAccessEvaluation {
  allowed: boolean;
  code?: ScanAccessDenialCode;
  error?: string;
  cost: number;
  isUnlimited: boolean;
  retryAfterSeconds: number;
  remainingDaily?: number;
}

export function evaluateScanAccess(input: ScanAccessInput): ScanAccessEvaluation {
  const nowMs = input.nowMs ?? Date.now();
  const cost = getScanCost(input.profile, input.creditCosts);

  if (!input.isAuthenticated) {
    return {
      allowed: false,
      code: 'UNAUTHENTICATED',
      error: 'Create a free account or sign in to run the Setup Scanner.',
      cost,
      isUnlimited: false,
      retryAfterSeconds: 0,
    };
  }

  const vipExpOk =
    !input.vipExpiresAt ||
    (Number.isFinite(Date.parse(input.vipExpiresAt)) && Date.parse(input.vipExpiresAt) > nowMs);
  const isUnlimited = input.isAdmin || (input.isVip && vipExpOk);

  if (!isUnlimited) {
    if (!isAssetAllowedForTier(input.assetSymbol, false, input.scannerLimits)) {
      return {
        allowed: false,
        code: 'ASSET_RESTRICTED',
        error: 'This asset is available with VIP access. Pick a starter asset or unlock 30-day VIP.',
        cost,
        isUnlimited: false,
        retryAfterSeconds: 0,
      };
    }

    if (
      input.scannerLimits.freeCooldownSeconds > 0 &&
      typeof input.lastScanAtMs === 'number' &&
      Number.isFinite(input.lastScanAtMs)
    ) {
      const unlockAtMs = input.lastScanAtMs + input.scannerLimits.freeCooldownSeconds * 1000;
      if (unlockAtMs > nowMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((unlockAtMs - nowMs) / 1000));
        return {
          allowed: false,
          code: 'COOLDOWN',
          error: `Free plan allows 1 scan every ${input.scannerLimits.freeCooldownSeconds} seconds. Wait ${retryAfterSeconds}s or unlock VIP.`,
          cost,
          isUnlimited: false,
          retryAfterSeconds,
        };
      }
    }

    if (input.credits < cost) {
      return {
        allowed: false,
        code: 'INSUFFICIENT_CREDITS',
        error: `Not enough credits for this scan (${cost} required). Top up credits or unlock VIP.`,
        cost,
        isUnlimited: false,
        retryAfterSeconds: 0,
      };
    }

    return {
      allowed: true,
      cost,
      isUnlimited: false,
      retryAfterSeconds: 0,
    };
  }

  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);
  const todayCount =
    input.dailyScansDate === todayUtc ? Math.max(0, Number(input.dailyScansCount) || 0) : 0;

  if (!input.isAdmin && todayCount >= input.scannerLimits.vipDailyFairUseCap) {
    return {
      allowed: false,
      code: 'DAILY_CAP_REACHED',
      error: `Daily fair-use cap (${input.scannerLimits.vipDailyFairUseCap} scans/day) reached. Resets at 00:00 UTC.`,
      cost: 0,
      isUnlimited: true,
      retryAfterSeconds: 0,
      remainingDaily: 0,
    };
  }

  return {
    allowed: true,
    cost: 0,
    isUnlimited: true,
    retryAfterSeconds: 0,
    remainingDaily: input.isAdmin
      ? 9999
      : Math.max(0, input.scannerLimits.vipDailyFairUseCap - (todayCount + 1)),
  };
}

export interface NudgeMessage {
  id: string;
  kind: 'low_credits' | 'vip_expiring_soon' | 'vip_expiring_today';
  tone: 'amber' | 'rose';
  title: string;
  body: string;
  ctaLabel: string;
}

export function getLowCreditNudge(
  user: UserProfile | null | undefined,
  credits: number
): NudgeMessage | null {
  if (!user) return null;
  if (user.role === 'ADMIN' || isVipUserActive(user)) return null;
  const bal = Math.max(0, Math.floor(Number(credits) || 0));
  if (bal > 2) return null;

  if (bal === 0) {
    return {
      id: 'low-credits-0',
      kind: 'low_credits',
      tone: 'rose',
      title: '0 scanner credits remaining',
      body: 'Market Briefing, Risk Toolkit, and Learn remain free. Top up credits or unlock VIP when you want more Setup Scanner runs.',
      ctaLabel: 'See plans',
    };
  }

  return {
    id: `low-credits-${bal}`,
    kind: 'low_credits',
    tone: 'amber',
    title: `${bal} scanner ${bal === 1 ? 'credit' : 'credits'} remaining`,
    body: 'Top up before your balance runs out, or get a 30-day VIP pass for convenience tools and higher daily limits.',
    ctaLabel: 'Top up credits',
  };
}

export function getVipExpiryNudge(
  user: UserProfile | null | undefined,
  nowMs = Date.now()
): NudgeMessage | null {
  if (!user || !user.is_vip || !user.vip_expires_at) return null;
  const expMs = Date.parse(user.vip_expires_at);
  if (!Number.isFinite(expMs) || expMs <= nowMs) return null;

  const msLeft = expMs - nowMs;
  const hoursLeft = msLeft / 3_600_000;
  const daysLeft = Math.ceil(hoursLeft / 24);
  const expDateLabel = new Date(expMs).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });

  if (hoursLeft <= 24) {
    const roundedHours = Math.max(1, Math.ceil(hoursLeft));
    return {
      id: `vip-expiry-1d-${expDateLabel}`,
      kind: 'vip_expiring_today',
      tone: 'rose',
      title: `VIP ends in ${roundedHours} ${roundedHours === 1 ? 'hour' : 'hours'}`,
      body: `Renew before ${expDateLabel} to keep exports, alerts, and saved profiles. Renewals stack onto your remaining time.`,
      ctaLabel: 'Renew VIP',
    };
  }

  if (msLeft <= 7 * 86_400_000) {
    return {
      id: `vip-expiry-7d-${daysLeft}`,
      kind: 'vip_expiring_soon',
      tone: 'amber',
      title: `VIP expires in ${daysLeft} days (${expDateLabel})`,
      body: 'Renew any time to add 30 days on top of your remaining pass without losing a day.',
      ctaLabel: 'Renew VIP',
    };
  }

  return null;
}

/**
 * Polling interval starting at 5 seconds with gentle exponential backoff up to 15 seconds.
 */
export function getNextStatusPollDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  if (safeAttempt <= 1) return 5000;
  if (safeAttempt === 2) return 7500;
  if (safeAttempt === 3) return 10000;
  if (safeAttempt === 4) return 12500;
  return 15000;
}

export type UnifiedOrderStatus =
  | 'waiting'
  | 'confirming'
  | 'done'
  | 'pending_review'
  | 'partial_review'
  | 'failed'
  | 'expired'
  | 'rejected';

export interface NormalizedOrder {
  id: string;
  source: 'gateway' | 'manual';
  createdAt: string;
  packageName: string;
  packageType: string;
  amountUsd: number;
  methodLabel: string;
  rawStatus: string;
  status: UnifiedOrderStatus;
  statusLabel: string;
  reference: string;
  payAddress?: string;
  payAmount?: number;
  payCurrency?: string;
  proofUrl?: string;
  reviewerNotes?: string;
  canResume: boolean;
  isRevenueCounted: boolean;
}

export function mapGatewayStatus(rawStatus: string, processedAt?: string | null): {
  status: UnifiedOrderStatus;
  label: string;
  canResume: boolean;
  isRevenueCounted: boolean;
} {
  const clean = String(rawStatus || 'waiting').trim().toLowerCase();
  if (processedAt || clean === 'finished') {
    return { status: 'done', label: 'Done', canResume: false, isRevenueCounted: true };
  }
  if (clean === 'confirming' || clean === 'confirmed' || clean === 'sending') {
    return { status: 'confirming', label: 'Confirming', canResume: true, isRevenueCounted: false };
  }
  if (clean === 'partially_paid') {
    return {
      status: 'partial_review',
      label: 'Partially paid — needs review',
      canResume: false,
      isRevenueCounted: false,
    };
  }
  if (clean === 'expired') {
    return { status: 'expired', label: 'Expired', canResume: false, isRevenueCounted: false };
  }
  if (clean === 'failed' || clean === 'refunded') {
    return { status: 'failed', label: 'Failed', canResume: false, isRevenueCounted: false };
  }
  return { status: 'waiting', label: 'Waiting for payment', canResume: true, isRevenueCounted: false };
}

export function mapDirectStatus(rawStatus: string): {
  status: UnifiedOrderStatus;
  label: string;
  isRevenueCounted: boolean;
} {
  const clean = String(rawStatus || 'PENDING').trim().toUpperCase();
  if (clean === 'APPROVED') {
    return { status: 'done', label: 'Done', isRevenueCounted: true };
  }
  if (clean === 'REJECTED') {
    return { status: 'rejected', label: 'Rejected', isRevenueCounted: false };
  }
  return { status: 'pending_review', label: 'Pending review', isRevenueCounted: false };
}

export function normalizeUserOrders(
  gatewayOrders: any[] = [],
  directOrders: any[] = []
): NormalizedOrder[] {
  const gw: NormalizedOrder[] = (gatewayOrders || []).map((o) => {
    const mapped = mapGatewayStatus(o.status, o.processed_at);
    const payCurrency = String(o.pay_currency || '').toLowerCase();
    return {
      id: String(o.order_id || o.payment_id || o.id),
      source: 'gateway',
      createdAt: String(o.created_at || new Date().toISOString()),
      packageName: String(o.package_name || o.package_type || 'Package'),
      packageType: String(o.package_type || 'CREDITS'),
      amountUsd: Number(o.price_amount) || 0,
      methodLabel: payCurrency ? `Crypto (${payCurrency.toUpperCase()})` : 'Crypto (NOWPayments)',
      rawStatus: String(o.status || 'waiting'),
      status: mapped.status,
      statusLabel: mapped.label,
      reference: String(o.payment_id || ''),
      payAddress: o.pay_address || undefined,
      payAmount: Number(o.pay_amount) || 0,
      payCurrency: payCurrency || undefined,
      canResume: Boolean(mapped.canResume && o.pay_address && o.payment_id),
      isRevenueCounted: mapped.isRevenueCounted,
    };
  });

  const dir: NormalizedOrder[] = (directOrders || []).map((o) => {
    const mapped = mapDirectStatus(o.status);
    return {
      id: String(o.id),
      source: 'manual',
      createdAt: String(o.created_at || new Date().toISOString()),
      packageName: String(o.package_name || o.package_id || 'Package'),
      packageType: String(o.package_id || '').toLowerCase().includes('vip') ? 'VIP_30_DAY' : 'CREDITS',
      amountUsd: Number(o.amount) || 0,
      methodLabel: 'Manual transfer',
      rawStatus: String(o.status || 'PENDING'),
      status: mapped.status,
      statusLabel: mapped.label,
      reference: String(o.tx_hash || ''),
      proofUrl: o.proof_url || undefined,
      reviewerNotes: o.reviewer_notes || undefined,
      canResume: false,
      isRevenueCounted: mapped.isRevenueCounted,
    };
  });

  return [...gw, ...dir].sort(
    (a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || '')
  );
}

export function buildResumablePayment(order: NormalizedOrder): NowPaymentsPayment | null {
  if (order.source !== 'gateway' || !order.canResume || !order.payAddress || !order.reference) {
    return null;
  }
  const cleanStatus = String(order.rawStatus || 'waiting').toLowerCase() as NowPaymentsPayment['paymentStatus'];
  return {
    paymentId: order.reference,
    payAddress: order.payAddress,
    payAmount: order.payAmount || 0,
    payCurrency: order.payCurrency || 'usdttrc20',
    priceAmount: order.amountUsd,
    priceCurrency: 'usd',
    orderId: order.id,
    orderDescription: order.packageName,
    paymentStatus: cleanStatus,
    createdAt: order.createdAt,
    applied: order.status === 'done',
  };
}

export interface ReceiptData {
  orderId: string;
  packageName: string;
  amountUsdText: string;
  dateText: string;
  methodLabel: string;
  statusLabel: string;
  referenceLabel: string;
  referenceValue: string;
}

export function buildReceiptData(order: NormalizedOrder): ReceiptData {
  const dt = new Date(order.createdAt);
  const dateText = Number.isNaN(dt.getTime())
    ? order.createdAt
    : dt.toLocaleString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short',
      });

  return {
    orderId: order.id,
    packageName: order.packageName,
    amountUsdText: `$${order.amountUsd.toFixed(2)} USD`,
    dateText,
    methodLabel: order.methodLabel,
    statusLabel: order.statusLabel,
    referenceLabel: order.source === 'gateway' ? 'Payment ID' : 'Transaction hash',
    referenceValue: order.reference || 'Pending reference',
  };
}

export interface DailyRevenueRow {
  day: string;
  totalUsd: number;
  ordersCount: number;
  gatewayUsd: number;
  manualUsd: number;
}

export function aggregateDailyRevenue(
  gatewayOrders: any[] = [],
  directOrders: any[] = [],
  daysLimit = 30
): { totalRevenueUsd: number; completedOrdersCount: number; rows: DailyRevenueRow[] } {
  const byDay = new Map<string, DailyRevenueRow>();
  let totalRevenueUsd = 0;
  let completedOrdersCount = 0;

  const ensureDay = (day: string): DailyRevenueRow => {
    let row = byDay.get(day);
    if (!row) {
      row = { day, totalUsd: 0, ordersCount: 0, gatewayUsd: 0, manualUsd: 0 };
      byDay.set(day, row);
    }
    return row;
  };

  for (const o of gatewayOrders || []) {
    const cleanStatus = String(o.status || '').toLowerCase();
    if (cleanStatus !== 'finished' && !o.processed_at) continue;
    const amt = Math.max(0, Number(o.price_amount) || 0);
    const ts = o.processed_at || o.updated_at || o.created_at;
    const day = ts ? new Date(ts).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    const row = ensureDay(day);
    row.totalUsd = parseFloat((row.totalUsd + amt).toFixed(2));
    row.gatewayUsd = parseFloat((row.gatewayUsd + amt).toFixed(2));
    row.ordersCount += 1;
    totalRevenueUsd = parseFloat((totalRevenueUsd + amt).toFixed(2));
    completedOrdersCount += 1;
  }

  for (const o of directOrders || []) {
    const cleanStatus = String(o.status || '').toUpperCase();
    if (cleanStatus !== 'APPROVED') continue;
    const amt = Math.max(0, Number(o.amount) || 0);
    const ts = o.processed_at || o.reviewed_at || o.created_at;
    const day = ts ? new Date(ts).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
    const row = ensureDay(day);
    row.totalUsd = parseFloat((row.totalUsd + amt).toFixed(2));
    row.manualUsd = parseFloat((row.manualUsd + amt).toFixed(2));
    row.ordersCount += 1;
    totalRevenueUsd = parseFloat((totalRevenueUsd + amt).toFixed(2));
    completedOrdersCount += 1;
  }

  const rows = Array.from(byDay.values())
    .sort((a, b) => b.day.localeCompare(a.day))
    .slice(0, daysLimit);

  return { totalRevenueUsd, completedOrdersCount, rows };
}

export function formatLedgerReasonPlain(reason: string): string {
  const raw = String(reason || '').trim();
  const lower = raw.toLowerCase();
  if (!lower) return 'Account update';
  if (lower === 'signal_computation_binary') return 'Setup Scanner run (Quick Trade)';
  if (lower === 'signal_computation_mt5') return 'Setup Scanner run (MT5 plan)';
  if (lower === 'nowpayments_purchase') return 'Crypto credit pack purchase';
  if (lower === 'manual_order_credit_approval') return 'Manual transfer approved';
  if (lower === 'welcome_bonus' || lower === 'signup_bonus') return 'Welcome credits';
  if (lower === 'referral_bonus') return 'Referral bonus';
  if (lower === 'admin_manual_adjustment') return 'Support adjustment';
  if (lower.startsWith('admin:')) return `Admin adjustment (${raw.slice(6).trim()})`;
  return raw.replace(/_/g, ' ');
}

export function selectThreePricingCards(packages: PricingPackage[]): PricingPackage[] {
  const active = (packages || [])
    .filter((p) => p.is_active)
    .slice()
    .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));

  if (active.length <= 3) return active;

  const creditPacks = active.filter((p) => p.type !== 'VIP_30_DAY');
  const vipPacks = active.filter((p) => p.type === 'VIP_30_DAY');

  const starter = creditPacks[0];
  const popular =
    creditPacks.find((p) => (p.badge_label || '').toLowerCase().includes('popular')) ||
    creditPacks[1] ||
    creditPacks[0];
  const vip = vipPacks[0] || active[active.length - 1];

  const picked: PricingPackage[] = [];
  for (const item of [starter, popular, vip]) {
    if (item && !picked.some((x) => x.id === item.id)) {
      picked.push(item);
    }
  }
  for (const item of active) {
    if (picked.length >= 3) break;
    if (!picked.some((x) => x.id === item.id)) picked.push(item);
  }
  return picked;
}

export const PRICING_BANNED_TERMS = ['accuracy', 'win rate', 'profit'] as const;

export function findBannedPricingTerms(copy: string): string[] {
  const lower = String(copy || '').toLowerCase();
  return PRICING_BANNED_TERMS.filter((term) => {
    const escaped = term.replace(/\s+/g, '\\s+');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
  });
}
