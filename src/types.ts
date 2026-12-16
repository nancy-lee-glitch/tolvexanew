/**
 * Tickvere - Shared TypeScript Definitions
 */

export type DistanceUnit = 'pips' | 'points' | 'price';

export interface AssetConfig {
  symbol: string;
  name: string;
  type: 'FOREX' | 'COMMODITY' | 'SYNTH' | 'CRYPTO' | 'STOCK' | 'INDEX';
  decimals: number;
  pipSize: number;
  tickSize?: number;
  distanceUnit?: DistanceUnit;
  basePrice?: number;
  marketHours?: string;
  category?: string;
  is_otc?: boolean;
  exchange_is_open?: boolean;
}

export interface TimestampedTick {
  time: number;
  price: number;
}

export interface SafeCloseAnalysis {
  volatilityLevel: 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';
  recommendedSeconds: number;
  peakMomentumWindow: string;
  safeProfitPips: number;
  advisoryText: string;
  earlyCloseRecommended: boolean;
  reversalRisk: 'LOW' | 'MODERATE' | 'ELEVATED';
}

export type SignalStrength = 'Low' | 'Medium' | 'High';
export type QuickBinaryExpiry = '1m' | '2m' | '3m' | '4m' | '5m';
export type LongerBinaryExpiry = '10m' | '15m' | '30m' | '60m';
export type BinaryExpiryWindow = QuickBinaryExpiry | LongerBinaryExpiry;
export type BinaryExpirySelection = BinaryExpiryWindow | 'auto';

export type SignalEntrySource = 'server' | 'client';

export interface SignalHistoryItem {
  id: string;
  asset: string;
  timeframe: string;
  direction: 'CALL' | 'PUT' | 'BUY' | 'SELL' | 'WAIT';
  entryPrice: number;
  entryEpoch?: number | null;
  entrySource?: SignalEntrySource | null;
  targetPrice?: number;
  generatedAt: number;
  strength?: SignalStrength;
  confidence?: number;
  outcome?: 'WIN' | 'LOSS' | 'DRAW' | 'IN_TRADE' | 'PENDING' | 'WAIT';
  sparkline: number[];
  pipDiff?: number;
  safeCloseSuggestion?: string;
  platform?: string;
  platformProfile?: AnalysisProfile;
  expiry?: string;
  serverSignalId?: string;
  settlementPrice?: number;
  rMultiple?: number | null;
  integrityFlagged?: boolean;
  expiryEpoch?: number | null;
  settledAt?: string | null;
  userResult?: 'WON' | 'LOST' | 'NOT_TAKEN' | null;
  userResultAt?: string | null;
}

export interface LiveRegimeInfo {
  regime: 'DIRECTIONAL' | 'CHOP' | 'HIGH_VOLATILITY' | 'THIN';
  badgeLabel: string;
  subText: string;
  color: string;
  dotColor: string;
  borderColor: string;
  textColor: string;
  utcSession: string;
  volatilityPips: number;
  efficiencyRatio: number;
}

export interface VipScreenerAsset {
  symbol: string;
  name: string;
  type: 'FOREX' | 'COMMODITY' | 'SYNTH' | 'CRYPTO' | 'STOCK' | 'INDEX';
  price: number;
  decimals: number;
  change24h: number;
  volatility: 'LOW' | 'NORMAL' | 'HIGH';
  safetyRating: 'SAFE TO TRADE' | 'MODERATE RISK' | 'WAIT / VOLATILE';
  recommendedAction: 'CALL' | 'PUT' | 'WAIT';
  bestTimeframe: '1m' | '2m' | '3m' | '4m' | '5m' | 'M15' | 'H1';
  confluenceScore: number;
  strength: SignalStrength;
  safeCloseTiming: string;
  reason: string;
  sparkline: number[];
}

export interface TechnicalAudit {
  rsi: number;
  rsiState: 'OVERSOLD' | 'OVERBOUGHT' | 'NEUTRAL' | 'BULLISH_MOMENTUM' | 'BEARISH_MOMENTUM';
  emaFast: number;
  emaSlow: number;
  emaSpread: number;
  emaTrend: 'BULLISH' | 'BEARISH' | 'CROSSOVER_UP' | 'CROSSOVER_DOWN';
  momentumBuyPct: number;
  momentumSellPct: number;
  tickVelocity: number;
  tickAcceleration: number;
  bollingerBandStatus: 'PIERCED_LOWER' | 'PIERCED_UPPER' | 'MIDDLE_EXPANDING' | 'SQUEEZE';
  bollingerPctB: number;
  confluenceScore: number;
  strength: SignalStrength;
  confluenceFactors: string[];
  recheckSteps: string[];
  setupName: string;
  recommendedAction: 'CALL' | 'PUT' | 'WAIT';
}

export type MarketStructureType = 'BULLISH' | 'BEARISH' | 'RANGING' | 'NEUTRAL';
export type StructureCue = 'HH_HL' | 'LH_LL' | 'RANGE_CONSOLIDATION' | 'COMPRESSION' | 'EXPANSION' | 'INSUFFICIENT_DATA';
export type AnalysisMode = 'quick' | 'mt5';
export type FactorSeverity = 'HARD' | 'CORE' | 'SOFT' | 'CONTEXT';

export interface ConfluenceFactorItem {
  id: 'live_path' | 'ema' | 'rsi' | 'price_momentum' | 'liquidity_sweep' | 'fvg' | 'volatility';
  name: string;
  status: 'PASS' | 'FAIL' | 'UNSURE' | 'WARN';
  detail: string;
  severity: FactorSeverity;
  isAdvanced?: boolean;
}

export interface PriceDistributionProxy {
  modePrice: number;
  valueAreaHigh: number;
  valueAreaLow: number;
  highDensityNodePips: number;
  rangeHigh: number;
  rangeLow: number;
}

export interface ConfluenceGateResult {
  passed: boolean;
  blocked: boolean;
  blockedReason?: string;
  mode: AnalysisMode;
  structure: MarketStructureType;
  structureCue: StructureCue;
  structureSummary: string;
  factors: ConfluenceFactorItem[];
  allFactorsPassed: boolean;
  corePassed: boolean;
  failReasons: string[];
  priceDistribution?: PriceDistributionProxy;
}

export interface EntryZone {
  min: number;
  max: number;
}

export interface InstrumentSpec {
  symbol: string;
  contractSize: number;
  minLot: number;
  lotStep: number;
  maxLot?: number;
  quoteCcy: string;
  pipSize: number;
  decimals: number;
  distanceUnit?: DistanceUnit;
}

export interface UserTradingProfile {
  accountCurrency: 'USD' | 'EUR' | 'GBP' | 'JPY' | 'AUD' | 'CAD' | 'CHF';
  accountBalance: number;
  riskPct: number;
  leverage: number;
  brokerSpreadPips: number;
  contractSizeOverrides: Record<string, number>;
  dailyLossLimitCount?: number | null;
  dailyLossLimitUsd?: number | null;
  lossStreakBreak?: number | null;
}

export interface MT5TradeParameters {
  symbol: string;
  orderType: 'BUY' | 'SELL';
  orderKind: 'MARKET' | 'LIMIT';
  entryPrice: number;
  entryZone?: EntryZone;
  stopLossPrice: number;
  stopLossPips: number;
  takeProfit1Price: number;
  takeProfit1Pips: number;
  takeProfit2Price: number;
  takeProfit2Pips: number;
  distanceUnit?: DistanceUnit;
  rewardRiskTp1: number;
  rewardRiskTp2: number;
  riskRewardRatio: string;
  recommendedLot: number;
  accountRiskAmount: number;
  accountCurrency?: string;
  contractSizeUsed?: number;
  quoteCcy?: string;
  quoteToAccountRate?: number;
  spreadUsedPips?: number;
  leverageUsed?: number;
  validityCandles?: number;
  validityWindowDesc?: string;
  validUntil?: string;
  invalidationLevel?: number;
  invalidationRule?: string;
  sessionNote?: string;
  tradeManagementNote?: string;
  formattedText: string;
  accountSizingWarning?: string;
}

export interface SignalData {
  // Shared Engine Contract (Section C)
  engine?: string;
  profile?: AnalysisProfile;
  asset: string;
  symbol?: string;
  timeframe: string;
  direction: 'CALL' | 'PUT' | 'BUY' | 'SELL' | 'WAIT';
  orderKind?: 'MARKET' | 'LIMIT';
  strength?: SignalStrength;
  rawScore?: number;
  confidence?: number;
  trend: 'Bullish' | 'Bearish' | 'Neutral';
  velocity: string;
  generatedAt: number;
  createdAt?: string;
  validUntil?: string;
  validityWindowDesc?: string;
  enterWithinSeconds?: number;
  expiry?: BinaryExpiryWindow | string;
  reasons?: string[];
  whyNotTrade?: string;
  payoutPct?: number;
  breakEvenWinRatePct?: number;
  breakEvenMessage?: string;
  feedSource?: string;
  inputsSnapshot?: Record<string, unknown>;

  targetPrice?: number;
  entryPrice?: number;
  entryEpoch?: number | null;
  entrySource?: SignalEntrySource | null;
  expiryEpoch?: number | null;
  serverSignalId?: string | null;
  technicalAudit?: TechnicalAudit;
  expirySeconds?: number;
  mt5?: MT5TradeParameters;

  // Dual Analysis Mode Extensions
  mode?: AnalysisMode;
  status?: 'READY' | 'ANALYSIS_BLOCKED';
  blockedReason?: string;
  marketStructure?: MarketStructureType;
  structureCue?: StructureCue;
  structureSummary?: string;
  confluenceFactorsList?: ConfluenceFactorItem[];
  gatePassed?: boolean;
  entryZone?: EntryZone;
  invalidationLevel?: number;
  invalidationReason?: string;
  plainLanguageReason?: string;
  riskNote?: string;
  tradeManagementNote?: string;
  shortHoldGuidance?: string;
  peakMomentumWindow?: string;
  priceDistribution?: PriceDistributionProxy;
  accountSizingWarning?: string;
  whyBullets?: string[];
  sessionNote?: string;
  sessionQuality?: 'PRIME' | 'NORMAL' | 'CAUTION' | 'THIN';
  suggestedExpiryWindow?: string;
  suggestedExpiryMinutes?: number;
  suggestedExpiryReason?: string;
  platform?: string;
  platformName?: string;
  analysisProfile?: AnalysisProfile;
  multiWindow?: MultiWindowConfirmation;
  historyLearning?: HistoryLearningContext;
  conditionsOverride?: {
    overridden: boolean;
    level?: 'NOT_ADVISED' | 'CAUTION';
    reasonCodes: string[];
    overriddenAt?: string;
  };
}

export type AnalysisProfile = 'BINARY_QUICK' | 'MT5';

export interface BrokerPlatformItem {
  id: string;
  name: string;
  profile: AnalysisProfile;
  enabled: boolean;
  referralUrl?: string;
  badge?: string;
  icon?: string;
  description?: string;
  sortOrder: number;
}

export interface MultiWindowConfirmation {
  longWindowDesc: string;
  longBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  midWindowDesc: string;
  midBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  shortWindowDesc: string;
  shortBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  allAgreed: boolean;
  conflictSummary?: string;
  suggestedExpiryMinutes?: number;
  suggestedExpiryReason?: string;
}

export interface HistoryLearningContext {
  totalRecent: number;
  wins: number;
  losses: number;
  winRatePct: number;
  penaltyApplied: number;
  adjustedWaitThreshold: number;
  status: 'FAVORABLE' | 'NEUTRAL' | 'CAUTION_RAISED_THRESHOLD';
  note: string;
}

export interface DirectWalletOrder {
  id: string;
  user_id?: string | number;
  userId?: string | number;
  username: string;
  email?: string;
  userEmail?: string;
  package_id?: string | number;
  package_name?: string;
  packageName?: string;
  package_type?: 'CREDITS' | 'VIP_30_DAY' | 'BUNDLE' | 'VIP_30';
  packageType?: 'CREDITS' | 'VIP_30_DAY' | 'BUNDLE' | 'VIP_30';
  credits_amount?: number;
  creditsAmount?: number;
  price_usd?: number;
  amountUsd?: number;
  coin_symbol?: string;
  coinSymbol?: string;
  network?: string;
  wallet_address?: string;
  depositAddress?: string;
  tx_hash?: string;
  txHash?: string;
  notes?: string;
  proof_url?: string;
  status: 'pending_admin' | 'approved' | 'rejected';
  created_at?: string;
  createdAt?: string;
  reviewed_at?: string;
  reviewed_by?: string;
  processedAt?: string;
}

export interface SessionStats {
  total: number;
  wins: number;
  losses: number;
  winRate: number | null;
}

export interface PricingTier {
  id: number;
  credits: number;
  bonus: number;
  price: number;
  label: string;
  badge?: string;
}

export interface PricingPackage {
  id: number | string;
  name: string;
  type: 'CREDITS' | 'VIP_30_DAY' | 'BUNDLE';
  credits_amount: number;
  bonus_credits: number;
  price_usd: number;
  duration_days?: number | null;
  badge_label?: string;
  description?: string;
  is_active: boolean;
  sort_order: number;
}

export interface VipCodeItem {
  id: string | number;
  code: string;
  duration_days: number;
  is_active: boolean;
  is_redeemed: boolean;
  redeemed_by?: string | null;
  redeemed_by_username?: string | null;
  redeemed_by_user_id?: string | number | null;
  redeemed_at?: string | null;
  created_at: string;
  created_by?: string | null;
}

export interface AdminUserItem {
  id: number | string;
  auth_user_id?: string;
  username: string;
  email: string;
  role: 'USER' | 'ADMIN' | 'VIP';
  credits: number;
  is_vip: boolean;
  vip_expires_at?: string | null;
  vip_days_left: number;
  vip_hours_left: number;
  registration_ip?: string;
  created_at?: string;
  status?: string;
}

export interface BlogPostItem {
  id: string;
  title: string;
  slug: string;
  excerpt: string;
  body: string;
  cover_url?: string;
  category?: string;
  author?: string;
  author_role?: string;
  read_time?: string;
  is_published: boolean;
  created_at: string;
  updated_at?: string;
}

export interface CryptoWallet {
  id: number;
  coinName: string;
  symbol: string;
  network: string;
  address: string;
  active: boolean;
}

export interface UserProfile {
  id: number;
  username: string;
  email: string;
  role: 'USER' | 'ADMIN';
  credits: number;
  is_vip: boolean;
  vip_expires_at?: string | null;
  vip_days_left: number;
  vip_hours_left: number;
  vip_seconds_left: number;
  trading_profile?: UserTradingProfile;
  lessons_read?: string[];
}

export interface BlogArticle {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  content: string[];
  author: string;
  authorRole: string;
  readTime: string;
  date: string;
  category: string;
  imageUrl: string;
  tags: string[];
  keyTakeaways: string[];
}

export interface BrokerItemConfig {
  enabled: boolean;
  label: string;
  referralUrl: string;
  openInNewTab: boolean;
}

export interface ReferralBonusConfig {
  enabled: boolean;
  extraCredits: number;
  message: string;
  referralCode?: string;
}

export interface BrokersSettings {
  brokers: {
    deriv: BrokerItemConfig;
    expertOption: BrokerItemConfig;
  };
  referralBonus: ReferralBonusConfig;
}

export interface ExternalBrokerConfig {
  enabled: boolean;
  brokerName: string;
  brokerUrl: string;
  openInNewTab: boolean;
  buttonLabel: string;
}

export interface SiteSettings {
  siteName: string;
  siteTagline: string;
  logoUrl?: string;
  faviconUrl?: string;
  logoIcon: 'zap' | 'activity' | 'shield' | 'flame' | 'trending';
  badgeText: string;
  bannerText: string;
  bannerEnabled: boolean;
  supportTelegram: string;
  supportWhatsapp: string;
  supportEmail: string;
  vipPriceUsd: number;
  starterPriceUsd: number;
  themeAccent: 'emerald' | 'amber' | 'blue' | 'purple';
}

export interface NowPaymentsConfig {
  apiKey: string;
  ipnSecret: string;
  isSandbox: boolean;
  enabled: boolean;
  payoutAddress?: string;
}

export interface PaymentGatewayStatus {
  apiKeyConfigured: boolean;
  ipnSecretConfigured: boolean;
  sandbox: boolean;
  gatewayReachable?: boolean;
  gatewayMessage?: string;
}

export interface NowPaymentsPayment {
  paymentId: string;
  payAddress: string;
  payAmount: number;
  payCurrency: string;
  priceAmount: number;
  priceCurrency: string;
  orderId: string;
  orderDescription: string;
  paymentStatus:
    | 'waiting'
    | 'confirming'
    | 'confirmed'
    | 'sending'
    | 'finished'
    | 'partially_paid'
    | 'failed'
    | 'refunded'
    | 'expired';
  createdAt: string;
  updatedAt?: string;
  expiresAt?: string | null;
  applied?: boolean;
  actuallyPaid?: number;
}

export type FeedHealthStatus = 'CONNECTING' | 'IDLE' | 'LIVE' | 'DELAYED' | 'RECONNECTING' | 'OFFLINE' | 'MARKET_CLOSED';

export interface MaintenanceBannerConfig {
  enabled: boolean;
  message: string;
  severity: 'info' | 'warning';
}

export type PageView =
  | 'landing'
  | 'cockpit'
  | 'blog'
  | 'about'
  | 'pricing'
  | 'billing'
  | 'admin'
  | 'performance'
  | 'history'
  | 'results'
  | 'install'
  | 'terms'
  | 'privacy'
  | 'risk'
  | 'cookies'
  | 'not-found';

export type CockpitTab = 'briefing' | 'scanner' | 'risk' | 'journal' | 'learn';

export type AuthModalMode = 'login' | 'register' | 'profile' | 'redeem-vip' | 'forgot-password' | 'reset-password' | null;
