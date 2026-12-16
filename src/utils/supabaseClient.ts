import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { InstrumentSpec, UserProfile, UserTradingProfile } from '../types.ts';
import { DEFAULT_INSTRUMENT_SPECS, normalizeSpecKey } from './engines/mt5Engine.ts';
import type { ChartHistorySignalItem } from './chartOverlays.ts';
import {
  validateJournalEntryInput,
  type JournalEntry,
  type JournalEntryInput,
} from './journal.ts';
import {
  normalizeCalibrationRows,
  normalizePerformanceRows,
  type PublicConfidenceCalibrationRow,
  type PublicPerformanceStatRow,
  type UserSignalHistoryRow,
} from './performanceHistory.ts';

let supabaseInstance: SupabaseClient | null = null;
let currentConfigKey = '';

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

// Canonical Supabase Project Credentials (public anon key safe for browser)
const DEFAULT_SUPABASE_URL = 'https://uhzodamgzhnicifobnjj.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVoem9kYW1nemhuaWNpZm9ibmpqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk4NDAxNzQsImV4cCI6MjEwNTQxNjE3NH0.SFgqhFDOnZ1bfhI4raCSEhvkmlCTgUDEaJHxAtjMRpA';

/**
 * Get active Supabase configuration strictly from environment variables or project defaults.
 * Zero localStorage overrides allowed.
 */
export function getSupabaseConfig(): SupabaseConfig {
  const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
  const envUrl = meta.env?.VITE_SUPABASE_URL || '';
  const envAnonKey = meta.env?.VITE_SUPABASE_ANON_KEY || '';

  const url = (envUrl || DEFAULT_SUPABASE_URL).trim();
  const anonKey = (envAnonKey || DEFAULT_SUPABASE_ANON_KEY).trim();

  return { url, anonKey };
}

/**
 * Check if valid Supabase credentials are configured
 */
export function isSupabaseConfigured(): boolean {
  const { url, anonKey } = getSupabaseConfig();
  return Boolean(url && url.startsWith('http') && anonKey && anonKey.length > 20);
}

/**
 * Get or initialize Supabase client with persistent session handling
 */
export function getSupabaseClient(): SupabaseClient | null {
  const { url, anonKey } = getSupabaseConfig();

  if (!url || !anonKey || !url.startsWith('http')) {
    return null;
  }

  const keyCombination = `${url}_${anonKey}`;
  if (supabaseInstance && currentConfigKey === keyCombination) {
    return supabaseInstance;
  }

  try {
    supabaseInstance = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    currentConfigKey = keyCombination;
    return supabaseInstance;
  } catch (err) {
    console.warn('[Supabase Client Error]', err);
    return null;
  }
}

/**
 * Robust 10-second fetch wrapper with AbortController and normalized return shape
 */
export async function secureFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data?: any; error?: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(input, {
      ...init,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    let json: any = null;
    try {
      json = await res.json();
    } catch {
      // Non-JSON response
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: json?.error || json?.message || `HTTP error ${res.status}`,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: json,
    };
  } catch (err: any) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      return {
        ok: false,
        status: 408,
        error: 'Network request timed out after 10 seconds. Please check your connection.',
      };
    }
    return {
      ok: false,
      status: 0,
      error: err?.message || 'Unable to establish server connection.',
    };
  }
}

/**
 * Test Supabase connectivity and table presence
 */
export async function testSupabaseConnection(
  url: string,
  anonKey: string
): Promise<{ success: boolean; message: string; activeTraders?: number }> {
  try {
    if (!url.startsWith('https://') && !url.startsWith('http://')) {
      return { success: false, message: 'Invalid URL format. Project URL must start with https://' };
    }
    if (anonKey.length < 25) {
      return { success: false, message: 'Invalid Anon Public Key provided.' };
    }

    const testClient = createClient(url, anonKey);
    const { data, error } = await testClient.rpc('online_count');

    if (error) {
      return { success: false, message: `Database Notice: ${error.message}` };
    }

    return {
      success: true,
      message: 'Successfully connected to Tickvere PostgreSQL database!',
      activeTraders: Number(data) || 1,
    };
  } catch (err: any) {
    return { success: false, message: `Connection failed: ${err?.message || 'Network error'}` };
  }
}

export const DEFAULT_USER_TRADING_PROFILE: UserTradingProfile = {
  accountCurrency: 'USD',
  accountBalance: 1000,
  riskPct: 1.0,
  leverage: 100,
  brokerSpreadPips: 1.2,
  contractSizeOverrides: {},
  dailyLossLimitCount: null,
  dailyLossLimitUsd: null,
  lossStreakBreak: null,
};

function parseTradingProfileFromRow(dbUser?: any): UserTradingProfile {
  const allowedCcy = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF']);
  const rawCcy = typeof dbUser?.account_currency === 'string' ? dbUser.account_currency.toUpperCase() : 'USD';
  const accountCurrency = (allowedCcy.has(rawCcy) ? rawCcy : 'USD') as UserTradingProfile['accountCurrency'];
  const rawBalance = Number(dbUser?.account_balance);
  const rawRisk = Number(dbUser?.risk_pct);
  const rawLeverage = Number(dbUser?.leverage);
  const rawSpread = Number(dbUser?.broker_spread_pips);
  const rawOverrides =
    dbUser?.contract_size_overrides && typeof dbUser.contract_size_overrides === 'object'
      ? dbUser.contract_size_overrides
      : {};

  const rawDailyCount = dbUser?.daily_loss_limit_count !== null && dbUser?.daily_loss_limit_count !== undefined
    ? Number(dbUser.daily_loss_limit_count)
    : NaN;
  const rawDailyUsd = dbUser?.daily_loss_limit_usd !== null && dbUser?.daily_loss_limit_usd !== undefined
    ? Number(dbUser.daily_loss_limit_usd)
    : NaN;
  const rawStreakBreak = dbUser?.loss_streak_break !== null && dbUser?.loss_streak_break !== undefined
    ? Number(dbUser.loss_streak_break)
    : NaN;

  return {
    accountCurrency,
    accountBalance: Number.isFinite(rawBalance) && rawBalance >= 0 ? rawBalance : DEFAULT_USER_TRADING_PROFILE.accountBalance,
    riskPct:
      Number.isFinite(rawRisk) && rawRisk >= 0.1 && rawRisk <= 3.0
        ? rawRisk
        : DEFAULT_USER_TRADING_PROFILE.riskPct,
    leverage:
      Number.isFinite(rawLeverage) && rawLeverage >= 1 && rawLeverage <= 2000
        ? Math.round(rawLeverage)
        : DEFAULT_USER_TRADING_PROFILE.leverage,
    brokerSpreadPips:
      Number.isFinite(rawSpread) && rawSpread >= 0
        ? rawSpread
        : DEFAULT_USER_TRADING_PROFILE.brokerSpreadPips,
    contractSizeOverrides: rawOverrides,
    dailyLossLimitCount:
      Number.isInteger(rawDailyCount) && rawDailyCount >= 1 && rawDailyCount <= 100
        ? rawDailyCount
        : null,
    dailyLossLimitUsd:
      Number.isFinite(rawDailyUsd) && rawDailyUsd > 0 && rawDailyUsd <= 10_000_000
        ? parseFloat(rawDailyUsd.toFixed(2))
        : null,
    lossStreakBreak:
      Number.isInteger(rawStreakBreak) && rawStreakBreak >= 1 && rawStreakBreak <= 20
        ? rawStreakBreak
        : null,
  };
}

/**
 * Format a Supabase user into standard UserProfile.
 * Role, VIP status, and credits are strictly derived from the database row.
 */
export function mapToUserProfile(userObj: any, dbUser?: any): UserProfile {
  let isVip = Boolean(dbUser?.is_vip);
  const vipExpiresAt = dbUser?.vip_expires_at || null;

  let vipDaysLeft = 0;
  let vipHoursLeft = 0;
  let vipSecondsLeft = 0;

  if (isVip && vipExpiresAt) {
    const diffMs = new Date(vipExpiresAt).getTime() - Date.now();
    if (diffMs <= 0) {
      isVip = false;
    } else {
      vipSecondsLeft = Math.floor(diffMs / 1000);
      vipDaysLeft = Math.floor(vipSecondsLeft / 86400);
      vipHoursLeft = Math.floor((vipSecondsLeft % 86400) / 3600);
    }
  }

  const role: 'USER' | 'ADMIN' = dbUser?.role === 'ADMIN' ? 'ADMIN' : 'USER';
  const email = (userObj?.email || dbUser?.email || '').toLowerCase();

  let credits = 10;
  if (role === 'ADMIN' || isVip) {
    credits = 9999;
  } else if (typeof dbUser?.credits === 'number') {
    credits = dbUser.credits;
  }

  const metadata = userObj?.user_metadata || {};

  const lessonsRead = Array.isArray(dbUser?.lessons_read)
    ? dbUser.lessons_read.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
    : [];

  return {
    id: dbUser?.id || (userObj?.id ? parseInt(String(userObj.id).replace(/\D/g, '').slice(0, 8)) || 1 : 1),
    username: dbUser?.username || metadata.username || email.split('@')[0] || 'Trader',
    email,
    role,
    credits,
    is_vip: isVip,
    vip_expires_at: vipExpiresAt,
    vip_days_left: vipDaysLeft,
    vip_hours_left: vipHoursLeft,
    vip_seconds_left: vipSecondsLeft,
    trading_profile: parseTradingProfileFromRow(dbUser),
    lessons_read: lessonsRead,
  };
}

/**
 * Register new user with server-side validation & anti-abuse checks via /api/auth/register
 */
export async function signUpWithSupabase(
  email: string,
  password: string,
  username: string,
  vipKey?: string,
  referralCode?: string | number,
  turnstileToken?: string,
  website?: string
): Promise<{ success: boolean; user?: UserProfile; requireEmailConfirmation?: boolean; message: string }> {
  const trimmedEmail = (email || '').trim().toLowerCase();
  const trimmedUsername = (username || '').trim();
  const cleanPassword = password || '';
  const cleanReferral = typeof referralCode === 'string' ? referralCode.trim().toUpperCase() : '';

  if (!trimmedUsername || trimmedUsername.length < 3) {
    return { success: false, message: 'Username must be at least 3 characters long.' };
  }
  if (trimmedUsername.length > 30) {
    return { success: false, message: 'Username cannot exceed 30 characters.' };
  }
  if (!trimmedEmail || !trimmedEmail.includes('@')) {
    return { success: false, message: 'Please enter a valid email address.' };
  }
  if (!cleanPassword || cleanPassword.length < 8) {
    return { success: false, message: 'Password must be at least 8 characters long.' };
  }
  if (cleanPassword.length > 128) {
    return { success: false, message: 'Password cannot exceed 128 characters.' };
  }

  // 1. Call serverless registration endpoint
  const regResult = await secureFetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: trimmedUsername,
      email: trimmedEmail,
      password: cleanPassword,
      ...(cleanReferral ? { referralCode: cleanReferral } : {}),
      turnstileToken: turnstileToken || '',
      website: website || '',
    }),
  });

  if (!regResult.ok) {
    return {
      success: false,
      message: regResult.error || 'Registration failed. Please check your credentials.',
    };
  }

  const mustConfirm = regResult.data?.requireEmailConfirmation !== false;
  if (mustConfirm) {
    return {
      success: true,
      requireEmailConfirmation: true,
      message:
        regResult.data?.message ||
        'Check your email (also Spam/Promotions). Click the link, then log in.',
    };
  }

  // Only auto-login when server explicitly reports requireEmailConfirmation === false
  const loginRes = await signInWithSupabase(trimmedEmail, cleanPassword);
  if (loginRes.success && vipKey && vipKey.trim()) {
    await redeemVipKeyWithSupabase(vipKey, loginRes.user || null);
  }

  return {
    ...loginRes,
    requireEmailConfirmation: false,
  };
}

/**
 * Resend signup confirmation email via Supabase Auth
 */
export async function resendConfirmationEmail(
  email: string
): Promise<{ success: boolean; message: string }> {
  const trimmedEmail = (email || '').trim().toLowerCase();
  if (!trimmedEmail || !trimmedEmail.includes('@')) {
    return { success: false, message: 'Please enter a valid email address.' };
  }

  const client = getSupabaseClient();
  if (!client) {
    return { success: false, message: 'Authentication service is unavailable.' };
  }

  try {
    const { error } = await client.auth.resend({
      type: 'signup',
      email: trimmedEmail,
    });
    if (error) {
      return {
        success: false,
        message: error.message || 'Unable to resend confirmation email right now.',
      };
    }
    return {
      success: true,
      message: 'Confirmation email resent. Check your inbox and Spam/Promotions folder.',
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Unable to resend confirmation email right now.',
    };
  }
}

/**
 * Sign In existing user via server-side /api/auth/login (supports username or email without exposing email)
 */
export async function signInWithSupabase(
  identity: string,
  password: string
): Promise<{ success: boolean; user?: UserProfile; emailNotConfirmed?: boolean; message: string }> {
  const trimmedIdentity = (identity || '').trim();
  const cleanPassword = password || '';

  if (!trimmedIdentity) {
    return { success: false, message: 'Please enter your username or email address.' };
  }
  if (!cleanPassword) {
    return { success: false, message: 'Please enter your password.' };
  }

  const client = getSupabaseClient();
  if (!client) {
    return {
      success: false,
      message: 'Supabase client is unavailable. Please verify connection credentials.',
    };
  }

  try {
    const loginRes = await secureFetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identity: trimmedIdentity,
        password: cleanPassword,
      }),
    });

    if (!loginRes.ok) {
      const code = loginRes.data?.code;
      const errMsg = String(loginRes.error || loginRes.data?.error || 'Invalid username/email or password.');
      const isUnconfirmed =
        code === 'EMAIL_NOT_CONFIRMED' || errMsg.toLowerCase().includes('email not confirmed');
      return {
        success: false,
        emailNotConfirmed: isUnconfirmed,
        message: isUnconfirmed
          ? 'Check your email (also Spam/Promotions). Click the link, then log in.'
          : errMsg,
      };
    }

    const accessToken = loginRes.data?.access_token;
    const refreshToken = loginRes.data?.refresh_token;
    if (!accessToken || !refreshToken) {
      return { success: false, message: 'Authentication failed. Please verify your credentials.' };
    }

    const { data: sessionData, error: sessionError } = await client.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });

    if (sessionError || !sessionData?.user) {
      return {
        success: false,
        message: sessionError?.message || 'Authentication failed. Please verify your credentials.',
      };
    }

    // Fetch user row from public.users
    let dbUser: any = null;
    try {
      const { data } = await client
        .from('users')
        .select('*')
        .eq('auth_user_id', sessionData.user.id)
        .limit(1)
        .maybeSingle();
      dbUser = data;
    } catch {
      // Ignored
    }

    const profile = mapToUserProfile(sessionData.user, dbUser);
    return {
      success: true,
      user: profile,
      message: 'Authentication successful!',
    };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Sign in request failed.' };
  }
}

/**
 * Claim one-time server-verified referral bonus credits after email confirmation & login.
 */
export async function claimReferralBonusWithSupabase(): Promise<{
  granted: boolean;
  creditsAdded: number;
  newCredits?: number;
}> {
  const client = getSupabaseClient();
  if (!client) return { granted: false, creditsAdded: 0 };

  try {
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData?.session?.user) return { granted: false, creditsAdded: 0 };

    const { data, error } = await client.rpc('claim_referral_bonus');
    if (error || !data?.granted) {
      return { granted: false, creditsAdded: 0 };
    }

    return {
      granted: true,
      creditsAdded: Number(data.credits_added || 0),
      newCredits: typeof data.new_credits === 'number' ? data.new_credits : undefined,
    };
  } catch {
    return { granted: false, creditsAdded: 0 };
  }
}

/**
 * Sign Out
 */
export async function signOutSupabase(): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    await client.auth.signOut();
    return true;
  } catch {
    return false;
  }
}

/**
 * Get current active session user on app boot
 */
export async function getCurrentSupabaseUser(): Promise<UserProfile | null> {
  const client = getSupabaseClient();
  if (!client) return null;

  try {
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError || !sessionData?.session?.user) {
      return null;
    }

    const user = sessionData.session.user;

    let dbUser: any = null;
    try {
      const { data } = await client
        .from('users')
        .select('*')
        .eq('auth_user_id', user.id)
        .limit(1)
        .maybeSingle();
      dbUser = data;
    } catch {
      // Ignored
    }

    return mapToUserProfile(user, dbUser);
  } catch {
    return null;
  }
}

/**
 * Atomic VIP code redemption via SECURITY DEFINER RPC `redeem_vip_code`
 */
export async function redeemVipKeyWithSupabase(
  vipKey: string,
  currentUser: UserProfile | null
): Promise<{ success: boolean; user?: UserProfile; message: string }> {
  if (!currentUser) {
    return { success: false, message: 'Please sign in or create an account first.' };
  }

  const cleanKey = (vipKey || '').trim().toUpperCase();
  if (!cleanKey) {
    return { success: false, message: 'Please enter a valid VIP activation code.' };
  }

  const client = getSupabaseClient();
  if (!client) {
    return { success: false, message: 'Database client not connected.' };
  }

  try {
    // Call atomic RPC
    const { data, error } = await client.rpc('redeem_vip_code', {
      p_code: cleanKey,
    });

    if (error) {
      return { success: false, message: error.message };
    }

    if (!data?.ok) {
      return {
        success: false,
        message: data?.error || 'Invalid or already redeemed VIP access key.',
      };
    }

    const newVipExpiresAt = data.vip_expires_at;
    const diffMs = new Date(newVipExpiresAt).getTime() - Date.now();
    const totalSeconds = Math.max(0, Math.floor(diffMs / 1000));
    const daysLeft = Math.floor(totalSeconds / 86400);
    const hoursLeft = Math.floor((totalSeconds % 86400) / 3600);

    const updatedProfile: UserProfile = {
      ...currentUser,
      is_vip: true,
      vip_expires_at: newVipExpiresAt,
      vip_days_left: daysLeft,
      vip_hours_left: hoursLeft,
      vip_seconds_left: totalSeconds,
      credits: 9999,
    };

    return {
      success: true,
      user: updatedProfile,
      message: `★ ${data.days_granted || 30}-Day VIP Pass activated! Unlimited signals unlocked until ${new Date(newVipExpiresAt).toLocaleDateString()}.`,
    };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Failed to process VIP redemption.' };
  }
}

/**
 * Deduct Credit via atomic SECURITY DEFINER RPC `consume_credit`
 *
 * NOTE: Analysis currently runs in the browser, so this gate protects the credit balance
 * but cannot hide analysis code that ships in the bundle; premium outputs (history,
 * backtests, MT5 plans) move behind server endpoints with entitlement checks in Stage 4.
 */
export async function deductCreditWithSupabase(
  currentUser: UserProfile,
  profile: 'binary' | 'mt5' = 'binary'
): Promise<{ success: boolean; credits: number; is_vip: boolean; message: string }> {
  if (currentUser.is_vip || currentUser.role === 'ADMIN') {
    return {
      success: true,
      credits: currentUser.credits,
      is_vip: true,
      message: 'VIP Unlimited Access Active (0 credits consumed)',
    };
  }

  const client = getSupabaseClient();
  if (!client) {
    if (currentUser.credits <= 0) {
      return {
        success: false,
        credits: 0,
        is_vip: false,
        message: 'Insufficient credits. Upgrade to VIP or top up credits.',
      };
    }
    return {
      success: true,
      credits: currentUser.credits - 1,
      is_vip: false,
      message: '1 credit deducted for algorithmic signal computation.',
    };
  }

  try {
    // The server defines the credit cost in app_settings (binary: 1, mt5: 2)
    const { data, error } = await client.rpc('consume_credit', { p_profile: profile });

    if (error) {
      return { success: false, credits: currentUser.credits, is_vip: false, message: error.message };
    }

    if (!data?.ok) {
      return {
        success: false,
        credits: data?.credits ?? currentUser.credits,
        is_vip: Boolean(data?.unlimited),
        message: data?.error || 'Insufficient credits. Upgrade to VIP or top up credits.',
      };
    }

    return {
      success: true,
      credits: data.credits,
      is_vip: Boolean(data.unlimited),
      message: data.unlimited
        ? 'VIP Unlimited Access Active (0 credits consumed)'
        : `${data.cost || 1} credit deducted for algorithmic signal computation.`,
    };
  } catch (err: any) {
    return {
      success: false,
      credits: currentUser.credits,
      is_vip: false,
      message: err?.message || 'Error executing credit deduction.',
    };
  }
}

/**
 * Real-Time Presence Heartbeat via atomic RPC `presence_ping`
 */
export async function sendSupabasePresence(
  sessionId: string,
  _userId: number | null,
  activeAsset: string
): Promise<number | null> {
  const client = getSupabaseClient();
  if (!client) return null;

  try {
    const { data, error } = await client.rpc('presence_ping', {
      p_session: sessionId,
      p_asset: activeAsset || 'EUR/USD',
    });

    if (error) {
      return null;
    }

    return Number(data) || 1;
  } catch {
    return null;
  }
}

export interface BrokerAssetMeta {
  payoutPct: number;
  isOtc: boolean;
  enabled: boolean;
}

export interface MarketEventRow {
  id: string;
  starts_at: string;
  ends_at?: string | null;
  currency: string;
  title: string;
  impact: 'LOW' | 'MEDIUM' | 'HIGH' | 'HOLIDAY';
}

const brokerMetaCache = new Map<string, { data: BrokerAssetMeta; fetchedAt: number }>();
let marketEventsCache: { data: MarketEventRow[]; fetchedAt: number; hoursAhead: number } | null = null;
const META_TTL_MS = 60_000;

/**
 * Fetch broker asset payout percentage and OTC status from public.broker_assets.
 * Falls back to { payoutPct: 85, isOtc: false, enabled: true } when unavailable.
 */
export async function fetchBrokerAssetMeta(brokerId: string, symbol: string): Promise<BrokerAssetMeta> {
  const key = `${brokerId}:${symbol}`;
  const cached = brokerMetaCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < META_TTL_MS) {
    return cached.data;
  }

  const fallback: BrokerAssetMeta = { payoutPct: 85, isOtc: false, enabled: true };
  const client = getSupabaseClient();
  if (!client || !brokerId || !symbol) return fallback;

  try {
    const { data, error } = await client
      .from('broker_assets')
      .select('payout_pct, is_otc, enabled')
      .eq('broker_id', brokerId)
      .eq('symbol', symbol)
      .limit(1)
      .maybeSingle();

    if (error || !data) {
      brokerMetaCache.set(key, { data: fallback, fetchedAt: Date.now() });
      return fallback;
    }

    const resolved: BrokerAssetMeta = {
      payoutPct: typeof data.payout_pct === 'number' && data.payout_pct > 0 ? Number(data.payout_pct) : 85,
      isOtc: Boolean(data.is_otc),
      enabled: data.enabled !== false,
    };
    brokerMetaCache.set(key, { data: resolved, fetchedAt: Date.now() });
    return resolved;
  } catch {
    return fallback;
  }
}

const instrumentSpecCache = new Map<string, { data: Partial<InstrumentSpec>; fetchedAt: number }>();

/**
 * Fetch admin-editable MT5 contract specifications from public.instrument_specs.
 * Falls back cleanly to DEFAULT_INSTRUMENT_SPECS when unavailable.
 */
export async function fetchInstrumentSpec(symbolOrName: string): Promise<Partial<InstrumentSpec> | undefined> {
  const normKey = normalizeSpecKey(symbolOrName);
  const cacheKey = normKey || symbolOrName;
  const cached = instrumentSpecCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < META_TTL_MS) {
    return cached.data;
  }

  const client = getSupabaseClient();
  const candidates = Array.from(new Set([normKey, symbolOrName].filter(Boolean)));
  if (!client || candidates.length === 0) {
    return DEFAULT_INSTRUMENT_SPECS[normKey];
  }

  try {
    const { data, error } = await client
      .from('instrument_specs')
      .select('symbol, contract_size, min_lot, lot_step, quote_ccy, pip_size, decimals')
      .in('symbol', candidates)
      .limit(1)
      .maybeSingle();

    if (error || !data) {
      const def = DEFAULT_INSTRUMENT_SPECS[normKey];
      if (def) {
        instrumentSpecCache.set(cacheKey, { data: def, fetchedAt: Date.now() });
      }
      return def;
    }

    const resolved: Partial<InstrumentSpec> = {
      symbol: String(data.symbol || normKey),
      contractSize: Number(data.contract_size),
      minLot: Number(data.min_lot),
      lotStep: Number(data.lot_step),
      quoteCcy: String(data.quote_ccy || 'USD').toUpperCase(),
      pipSize: Number(data.pip_size),
      decimals: Number(data.decimals),
    };
    instrumentSpecCache.set(cacheKey, { data: resolved, fetchedAt: Date.now() });
    return resolved;
  } catch {
    return DEFAULT_INSTRUMENT_SPECS[normKey];
  }
}

/**
 * Load authenticated user's saved MT5 risk profile from public.users.
 */
export async function fetchUserTradingProfile(): Promise<UserTradingProfile> {
  const client = getSupabaseClient();
  if (!client) return { ...DEFAULT_USER_TRADING_PROFILE };

  try {
    const { data: sessionData } = await client.auth.getSession();
    const uid = sessionData?.session?.user?.id;
    if (!uid) return { ...DEFAULT_USER_TRADING_PROFILE };

    const { data, error } = await client
      .from('users')
      .select(
        'account_currency, account_balance, risk_pct, leverage, broker_spread_pips, contract_size_overrides, daily_loss_limit_count, daily_loss_limit_usd, loss_streak_break'
      )
      .eq('auth_user_id', uid)
      .limit(1)
      .maybeSingle();

    if (error) {
      // Fallback if pre-013 schema columns are absent
      const { data: legacyData, error: legacyErr } = await client
        .from('users')
        .select('account_currency, account_balance, risk_pct, leverage, broker_spread_pips, contract_size_overrides')
        .eq('auth_user_id', uid)
        .limit(1)
        .maybeSingle();
      if (legacyErr || !legacyData) return { ...DEFAULT_USER_TRADING_PROFILE };
      return parseTradingProfileFromRow(legacyData);
    }

    if (!data) {
      return { ...DEFAULT_USER_TRADING_PROFILE };
    }
    return parseTradingProfileFromRow(data);
  } catch {
    return { ...DEFAULT_USER_TRADING_PROFILE };
  }
}

/**
 * Validate contract_size_overrides JSON structure, bounds, and serialized size (<= 2 KB).
 */
export function validateContractSizeOverrides(
  overrides: unknown
): { ok: boolean; value?: Record<string, number>; error?: string } {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    return { ok: false, error: 'contract_size_overrides must be a JSON object.' };
  }

  const serializedBytes = new TextEncoder().encode(JSON.stringify(overrides)).length;
  if (serializedBytes > 2048) {
    return { ok: false, error: 'contract_size_overrides exceeds maximum serialized size of 2 KB.' };
  }

  const entries = Object.entries(overrides as Record<string, unknown>);
  if (entries.length > 20) {
    return { ok: false, error: 'contract_size_overrides can have at most 20 entries.' };
  }

  const normalized: Record<string, number> = {};
  for (const [key, rawVal] of entries) {
    if (typeof key !== 'string' || key.length === 0 || key.length > 20) {
      return { ok: false, error: 'Each contract_size_overrides key must be 1 to 20 characters.' };
    }
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
      return { ok: false, error: 'Each contract_size_overrides value must be a number.' };
    }
    if (rawVal <= 0 || rawVal > 10000000) {
      return { ok: false, error: 'Each contract_size_overrides value must be > 0 and <= 10000000.' };
    }
    normalized[key] = rawVal;
  }

  return { ok: true, value: normalized };
}

/**
 * Persist MT5 trading risk settings via SECURITY DEFINER RPC `update_trading_profile`.
 */
export async function saveUserTradingProfile(
  updates: Partial<UserTradingProfile>
): Promise<{ success: boolean; profile?: UserTradingProfile; warning?: string; message: string }> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, message: 'Database client not connected.' };
  }

  let validatedOverrides: Record<string, number> | null = null;
  if (updates.contractSizeOverrides !== undefined) {
    const check = validateContractSizeOverrides(updates.contractSizeOverrides);
    if (!check.ok || !check.value) {
      return { success: false, message: check.error || 'Invalid contract_size_overrides.' };
    }
    validatedOverrides = check.value;
  }

  let riskWarning: string | undefined;
  let safeRisk = updates.riskPct;
  if (typeof safeRisk === 'number') {
    if (safeRisk > 3.0) {
      safeRisk = 3.0;
      riskWarning = 'Risk % per trade capped at 3.0% maximum.';
    } else if (safeRisk > 2.0) {
      riskWarning = `High risk warning: ${safeRisk.toFixed(1)}% exceeds conservative 1%–2% sizing.`;
    } else if (safeRisk < 0.1) {
      safeRisk = 0.1;
    }
  }

  try {
    const { data, error } = await client.rpc('update_trading_profile', {
      p_account_currency: updates.accountCurrency ?? null,
      p_account_balance: typeof updates.accountBalance === 'number' ? updates.accountBalance : null,
      p_risk_pct: typeof safeRisk === 'number' ? safeRisk : null,
      p_leverage: typeof updates.leverage === 'number' ? Math.round(updates.leverage) : null,
      p_broker_spread_pips:
        typeof updates.brokerSpreadPips === 'number' ? updates.brokerSpreadPips : null,
      p_contract_size_overrides: validatedOverrides,
    });

    if (error) {
      return { success: false, message: error.message };
    }
    if (!data?.ok) {
      return { success: false, message: data?.error || 'Failed to update trading profile.' };
    }

    return {
      success: true,
      profile: parseTradingProfileFromRow(data),
      warning: riskWarning,
      message: riskWarning || 'Trading risk profile saved.',
    };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Unable to save trading profile.' };
  }
}

/**
 * Fetch upcoming/recent market events (-2h to +hoursAhead) from public.market_events.
 */
export async function fetchUpcomingMarketEvents(hoursAhead = 24): Promise<MarketEventRow[]> {
  if (
    marketEventsCache &&
    marketEventsCache.hoursAhead >= hoursAhead &&
    Date.now() - marketEventsCache.fetchedAt < META_TTL_MS
  ) {
    return marketEventsCache.data;
  }

  const client = getSupabaseClient();
  if (!client) return [];

  try {
    const now = Date.now();
    const minIso = new Date(now - 2 * 60 * 60 * 1000).toISOString();
    const maxIso = new Date(now + Math.max(2, hoursAhead) * 60 * 60 * 1000).toISOString();

    const { data, error } = await client
      .from('market_events')
      .select('id, starts_at, ends_at, currency, title, impact')
      .gte('starts_at', minIso)
      .lte('starts_at', maxIso)
      .order('starts_at', { ascending: true });

    if (error || !Array.isArray(data)) {
      return [];
    }

    const rows = data as MarketEventRow[];
    marketEventsCache = { data: rows, fetchedAt: Date.now(), hoursAhead };
    return rows;
  } catch {
    return [];
  }
}

export interface LoggedSignalAck {
  ok: boolean;
  signalId?: string;
  createdAt?: string;
  entryEpoch?: number | null;
  entrySource?: 'server' | 'client' | null;
  entryPrice?: number | null;
  expiryEpoch?: number | null;
}

/**
 * Record Quantitative Signal via server-authoritative POST /api/signals/log
 * User ID is extracted from verified token on server; client direct inserts to signals are revoked.
 */
export async function logSignalToSupabase(signal: any, _userId?: number | null): Promise<LoggedSignalAck> {
  try {
    const client = getSupabaseClient();
    const session = (await client?.auth.getSession())?.data?.session;
    const token = session?.access_token || '';
    if (!token) return { ok: false };

    const inputsSnapshot: Record<string, unknown> = {
      ...(signal.inputsSnapshot && typeof signal.inputsSnapshot === 'object' ? signal.inputsSnapshot : {}),
      ...(typeof signal.payoutPct === 'number' && signal.payoutPct > 0 ? { payoutPct: signal.payoutPct } : {}),
    };

    const res = await secureFetch('/api/signals/log', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        asset: signal.symbol || signal.asset,
        timeframe: signal.expiry || signal.timeframe,
        direction: signal.direction,
        ...(signal.orderKind ? { order_kind: signal.orderKind } : {}),
        entry_price: Number(signal.entryPrice || 0),
        target_price: signal.targetPrice ? Number(signal.targetPrice) : null,
        stop_loss: signal.mt5?.stopLossPrice ? Number(signal.mt5.stopLossPrice) : null,
        take_profit_1: signal.mt5?.takeProfit1Price ? Number(signal.mt5.takeProfit1Price) : null,
        take_profit_2: signal.mt5?.takeProfit2Price ? Number(signal.mt5.takeProfit2Price) : null,
        confidence: 0,
        confluence_factors: Array.isArray(signal.reasons || signal.technicalAudit?.confluenceFactors)
          ? (signal.reasons || signal.technicalAudit?.confluenceFactors)
              .slice(0, 12)
              .map((item: unknown) => String(item).slice(0, 200))
          : [],
        setup_name: signal.technicalAudit?.setupName || signal.engine || 'Algorithmic Signal',
        engine: signal.engine,
        profile: signal.profile || signal.analysisProfile,
        platform: signal.platform,
        expiry: signal.expiry || signal.timeframe,
        strength: signal.strength,
        inputs_snapshot: inputsSnapshot,
        ...(signal.conditionsOverride
          ? { conditions_override: signal.conditionsOverride }
          : {}),
        feed_source: signal.feedSource || 'deriv_ws',
        valid_until: signal.validUntil || null,
      }),
    });

    if (!res.ok) return { ok: false };
    const body = res.data || {};
    return {
      ok: Boolean(body?.ok ?? true),
      signalId: typeof body?.signalId === 'string' ? body.signalId : undefined,
      createdAt: typeof body?.createdAt === 'string' ? body.createdAt : undefined,
      entryEpoch: typeof body?.entryEpoch === 'number' ? body.entryEpoch : null,
      entrySource:
        body?.entrySource === 'server' || body?.entrySource === 'client' ? body.entrySource : null,
      entryPrice: typeof body?.entryPrice === 'number' ? body.entryPrice : null,
      expiryEpoch: typeof body?.expiryEpoch === 'number' ? body.expiryEpoch : null,
    };
  } catch {
    return { ok: false };
  }
}

/**
 * Trigger server-side objective signal settlement via POST /api/signals/settle.
 * Clients can never write outcomes; they can only ask the server to evaluate their expired signals.
 */
export async function requestSignalSettlement(signalId?: string): Promise<{
  ok: boolean;
  settledCount: number;
  results: Array<{
    signalId: string;
    status: 'SETTLED' | 'ALREADY_SETTLED' | 'PENDING' | 'SKIPPED' | 'ERROR';
    outcome?: 'WIN' | 'LOSS' | 'DRAW' | null;
    entryEpoch?: number | null;
    entryPrice?: number | null;
    entrySource?: 'server' | 'client' | null;
    settlementPrice?: number | null;
    settledAt?: string | null;
    rMultiple?: number | null;
    integrityFlagged?: boolean;
    integrityReason?: string | null;
    reason?: string;
  }>;
  error?: string;
}> {
  try {
    const client = getSupabaseClient();
    const session = (await client?.auth.getSession())?.data?.session;
    const token = session?.access_token || '';
    if (!token) {
      return { ok: false, settledCount: 0, results: [], error: 'Sign in required.' };
    }

    const res = await secureFetch('/api/signals/settle', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(signalId ? { signalId } : {}),
    });

    const body = res.data || {};
    if (!res.ok || !body?.ok) {
      return {
        ok: false,
        settledCount: 0,
        results: [],
        error: res.error || body?.error || 'Could not refresh signal settlement.',
      };
    }

    return {
      ok: true,
      settledCount: Number(body.settledCount ?? 0),
      results: Array.isArray(body.results)
        ? body.results.map((r: any) => ({
            ...r,
            settledAt: r?.settledAt ?? null,
          }))
        : [],
    };
  } catch (err: any) {
    return {
      ok: false,
      settledCount: 0,
      results: [],
      error: err?.message || 'Network error requesting settlement.',
    };
  }
}

/**
 * Fetch public aggregate performance strictly from public.public_performance_stats
 * and public.public_confidence_calibration (never raw user rows or client outcomes).
 */
export async function fetchPublicPerformanceStats(): Promise<{
  ok: boolean;
  rows: PublicPerformanceStatRow[];
  calibrationByProfile: Record<'BINARY_QUICK' | 'MT5', PublicConfidenceCalibrationRow[]>;
  error?: string;
}> {
  const emptyCalibration: Record<'BINARY_QUICK' | 'MT5', PublicConfidenceCalibrationRow[]> = {
    BINARY_QUICK: [],
    MT5: [],
  };

  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) {
    return { ok: false, rows: [], calibrationByProfile: emptyCalibration, error: 'Database not connected.' };
  }

  try {
    const [statsRes, calRes] = await Promise.all([
      client.from('public_performance_stats').select('*'),
      client.from('public_confidence_calibration').select('*'),
    ]);

    if (statsRes.error) {
      return {
        ok: false,
        rows: [],
        calibrationByProfile: emptyCalibration,
        error: statsRes.error.message,
      };
    }

    const rows = normalizePerformanceRows(Array.isArray(statsRes.data) ? statsRes.data : []);
    const calibrationByProfile =
      !calRes.error && Array.isArray(calRes.data)
        ? normalizeCalibrationRows(calRes.data)
        : emptyCalibration;

    return {
      ok: true,
      rows,
      calibrationByProfile,
    };
  } catch (err: any) {
    return {
      ok: false,
      rows: [],
      calibrationByProfile: emptyCalibration,
      error: err?.message || 'Failed to load public performance ledger.',
    };
  }
}

/**
 * Fetch the authenticated user's own signals with server-settled outcomes for "My history".
 */
export async function fetchUserSignalHistory(
  userId: number,
  limit: number = 500
): Promise<{
  ok: boolean;
  rows: UserSignalHistoryRow[];
  error?: string;
}> {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, rows: [], error: 'Database client not connected.' };
  }

  try {
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData?.session?.user) {
      return { ok: false, rows: [], error: 'Sign in required to view your signal history.' };
    }

    const { data, error } = await client
      .from('signals')
      .select(
        'id, asset, timeframe, expiry, direction, profile, platform, entry_price, entry_epoch, entry_source, stop_loss, take_profit_1, strength, payout_pct, expiry_epoch, created_at, settled_at, outcome, settlement_price, r_multiple, settled_reason, integrity_flagged, integrity_reason, user_result, user_result_at'
      )
      .eq('user_id', userId)
      .neq('direction', 'WAIT')
      .order('created_at', { ascending: false })
      .limit(Math.max(1, Math.min(500, limit)));

    if (error) {
      return { ok: false, rows: [], error: error.message };
    }

    const rows: UserSignalHistoryRow[] = (Array.isArray(data) ? data : []).map((r: any) => {
      const dir = String(r.direction || 'CALL').toUpperCase() as UserSignalHistoryRow['direction'];
      const rawProf = String(r.profile || '').toUpperCase();
      const profile: 'BINARY_QUICK' | 'MT5' =
        rawProf === 'MT5' || (rawProf !== 'BINARY_QUICK' && (dir === 'BUY' || dir === 'SELL'))
          ? 'MT5'
          : 'BINARY_QUICK';
      return {
        id: String(r.id),
        asset: String(r.asset || ''),
        timeframe: String(r.timeframe || ''),
        expiry: r.expiry ? String(r.expiry) : null,
        direction: dir,
        profile,
        platform: r.platform ? String(r.platform) : null,
        entry_price: Number(r.entry_price || 0),
        entry_epoch:
          r.entry_epoch !== null && r.entry_epoch !== undefined ? Number(r.entry_epoch) : null,
        entry_source:
          r.entry_source === 'server' || r.entry_source === 'client' ? r.entry_source : null,
        stop_loss: r.stop_loss !== null && r.stop_loss !== undefined ? Number(r.stop_loss) : null,
        take_profit_1:
          r.take_profit_1 !== null && r.take_profit_1 !== undefined ? Number(r.take_profit_1) : null,
        strength:
          r.strength === 'Low' || r.strength === 'Medium' || r.strength === 'High'
            ? r.strength
            : null,
        payout_pct: r.payout_pct !== null && r.payout_pct !== undefined ? Number(r.payout_pct) : null,
        expiry_epoch:
          r.expiry_epoch !== null && r.expiry_epoch !== undefined ? Number(r.expiry_epoch) : null,
        created_at: String(r.created_at || ''),
        settled_at: r.settled_at ? String(r.settled_at) : null,
        outcome:
          r.outcome === 'WIN' || r.outcome === 'LOSS' || r.outcome === 'DRAW'
            ? r.outcome
            : null,
        settlement_price:
          r.settlement_price !== null && r.settlement_price !== undefined
            ? Number(r.settlement_price)
            : null,
        r_multiple:
          r.r_multiple !== null && r.r_multiple !== undefined ? Number(r.r_multiple) : null,
        settled_reason: r.settled_reason ? String(r.settled_reason) : null,
        integrity_flagged: Boolean(r.integrity_flagged),
        integrity_reason: r.integrity_reason ? String(r.integrity_reason) : null,
        user_result:
          r.user_result === 'WON' || r.user_result === 'LOST' || r.user_result === 'NOT_TAKEN'
            ? r.user_result
            : null,
        user_result_at: r.user_result_at ? String(r.user_result_at) : null,
      };
    });

    return { ok: true, rows };
  } catch (err: any) {
    return {
      ok: false,
      rows: [],
      error: err?.message || 'Unable to load your signal history.',
    };
  }
}

/**
 * Save user's private self-reported result ('WON' | 'LOST' | 'NOT_TAKEN') via owner-only RPC set_my_trade_result.
 */
export async function setMyTradeResultWithSupabase(
  signalId: string,
  result: 'WON' | 'LOST' | 'NOT_TAKEN'
): Promise<{
  ok: boolean;
  userResult?: 'WON' | 'LOST' | 'NOT_TAKEN';
  userResultAt?: string;
  error?: string;
}> {
  const client = getSupabaseClient();
  if (!client) {
    return { ok: false, error: 'Database client not connected.' };
  }
  try {
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData?.session?.user) {
      return { ok: false, error: 'Sign in required.' };
    }
    const { data, error } = await client.rpc('set_my_trade_result', {
      p_signal: signalId,
      p_result: result,
    });
    if (error) {
      return { ok: false, error: error.message || 'Unable to save your private record.' };
    }
    return {
      ok: true,
      userResult: result,
      userResultAt: typeof data?.user_result_at === 'string' ? data.user_result_at : new Date().toISOString(),
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to save your private record.' };
  }
}

/**
 * Disabled legacy client outcome mutator.
 * Trade outcomes are settled exclusively on the server via /api/signals/settle.
 */
export async function logOutcomeToSupabase(
  _outcome: 'WIN' | 'LOSS',
  _signal: any,
  _userId?: number | null
): Promise<boolean> {
  return false;
}

/**
 * Fetch recent non-WAIT signals and server-settled outcomes for a specific asset and VIP user.
 * Used exclusively to plot historical markers on the chart for VIP accounts.
 */
export async function fetchUserAssetSignalMarkers(
  symbol: string,
  assetName: string,
  userId?: number | null,
  isVip?: boolean
): Promise<ChartHistorySignalItem[]> {
  if (!isVip || !userId || !isSupabaseConfigured()) {
    return [];
  }

  const client = getSupabaseClient();
  if (!client) return [];

  const assetCandidates = Array.from(new Set([symbol, assetName].filter(Boolean)));
  if (assetCandidates.length === 0) return [];

  try {
    const { data: sigRows, error: sigErr } = await client
      .from('signals')
      .select('id, asset, direction, entry_price, timeframe, created_at, outcome')
      .eq('user_id', userId)
      .in('asset', assetCandidates)
      .neq('direction', 'WAIT')
      .order('created_at', { ascending: false })
      .limit(25);

    if (sigErr || !Array.isArray(sigRows) || sigRows.length === 0) {
      return [];
    }

    const sigIds = sigRows.filter((r) => !r.outcome).map((r) => r.id).filter(Boolean);
    const outcomeMap = new Map<string, 'WIN' | 'LOSS' | 'DRAW'>();

    for (const r of sigRows) {
      if (r.outcome === 'WIN' || r.outcome === 'LOSS' || r.outcome === 'DRAW') {
        outcomeMap.set(String(r.id), r.outcome);
      }
    }

    if (sigIds.length > 0) {
      const { data: outcomeRows, error: outErr } = await client
        .from('trade_outcomes')
        .select('signal_id, outcome')
        .in('signal_id', sigIds);

      if (!outErr && Array.isArray(outcomeRows)) {
        for (const o of outcomeRows) {
          if (o?.signal_id && (o.outcome === 'WIN' || o.outcome === 'LOSS' || o.outcome === 'DRAW')) {
            outcomeMap.set(String(o.signal_id), o.outcome);
          }
        }
      }
    }

    const validDirections = new Set(['CALL', 'PUT', 'BUY', 'SELL']);
    const items: ChartHistorySignalItem[] = [];
    for (const row of sigRows) {
      const dir = String(row.direction || '').toUpperCase();
      if (!validDirections.has(dir)) continue;
      const entry = Number(row.entry_price);
      if (!Number.isFinite(entry) || entry <= 0) continue;
      items.push({
        id: String(row.id),
        asset: String(row.asset || symbol),
        direction: dir as 'CALL' | 'PUT' | 'BUY' | 'SELL',
        entryPrice: entry,
        timeframe: String(row.timeframe || ''),
        createdAt: String(row.created_at || ''),
        outcome: outcomeMap.get(String(row.id)) ?? null,
      });
    }

    return items;
  } catch {
    return [];
  }
}

/**
 * Send password reset email instructions via Supabase Auth
 */
export async function sendPasswordResetEmail(email: string): Promise<{ success: boolean; message: string }> {
  const client = getSupabaseClient();
  if (!client) {
    return {
      success: false,
      message: 'Authentication service is currently not connected.',
    };
  }

  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return {
      success: false,
      message: 'Please provide a valid email address.',
    };
  }

  try {
    const redirectTo = typeof window !== 'undefined'
      ? `${window.location.origin}/?view=reset-password`
      : undefined;

    const { error } = await client.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo,
    });

    if (error) {
      return { success: false, message: error.message };
    }

    return {
      success: true,
      message: `Password reset instructions have been sent to ${cleanEmail}. Please check your inbox and spam folder.`,
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Unable to process password reset request at this time.',
    };
  }
}

/**
 * Update user password after clicking reset link
 */
export async function updateUserPassword(newPassword: string): Promise<{ success: boolean; message: string }> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, message: 'Authentication service not available.' };
  }

  if (!newPassword || newPassword.length < 6) {
    return { success: false, message: 'Password must be at least 6 characters long.' };
  }

  try {
    const { error } = await client.auth.updateUser({ password: newPassword });
    if (error) {
      return { success: false, message: error.message };
    }
    return { success: true, message: 'Your password has been successfully updated! You can now log in.' };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Failed to update password.' };
  }
}

/**
 * Persist user daily loss limit and loss-streak break via SECURITY DEFINER RPC `update_risk_limits`.
 */
export async function saveUserRiskLimits(params: {
  dailyLossLimitCount: number | null;
  dailyLossLimitUsd: number | null;
  lossStreakBreak: number | null;
}): Promise<{
  success: boolean;
  dailyLossLimitCount: number | null;
  dailyLossLimitUsd: number | null;
  lossStreakBreak: number | null;
  message: string;
}> {
  const cleanCount =
    typeof params.dailyLossLimitCount === 'number' && Number.isFinite(params.dailyLossLimitCount)
      ? Math.min(100, Math.max(1, Math.round(params.dailyLossLimitCount)))
      : null;
  const cleanUsd =
    typeof params.dailyLossLimitUsd === 'number' &&
    Number.isFinite(params.dailyLossLimitUsd) &&
    params.dailyLossLimitUsd > 0
      ? Math.min(10_000_000, parseFloat(params.dailyLossLimitUsd.toFixed(2)))
      : null;
  const cleanStreak =
    typeof params.lossStreakBreak === 'number' && Number.isFinite(params.lossStreakBreak)
      ? Math.min(20, Math.max(1, Math.round(params.lossStreakBreak)))
      : null;

  const client = getSupabaseClient();
  if (!client) {
    return {
      success: false,
      dailyLossLimitCount: cleanCount,
      dailyLossLimitUsd: cleanUsd,
      lossStreakBreak: cleanStreak,
      message: 'Database client not connected.',
    };
  }

  try {
    const { data, error } = await client.rpc('update_risk_limits', {
      p_daily_loss_limit_count: cleanCount,
      p_daily_loss_limit_usd: cleanUsd,
      p_loss_streak_break: cleanStreak,
    });

    if (error) {
      return {
        success: false,
        dailyLossLimitCount: cleanCount,
        dailyLossLimitUsd: cleanUsd,
        lossStreakBreak: cleanStreak,
        message: error.message,
      };
    }

    if (!data?.ok) {
      return {
        success: false,
        dailyLossLimitCount: cleanCount,
        dailyLossLimitUsd: cleanUsd,
        lossStreakBreak: cleanStreak,
        message: data?.error || 'Failed to save risk limits.',
      };
    }

    return {
      success: true,
      dailyLossLimitCount:
        typeof data.daily_loss_limit_count === 'number' ? data.daily_loss_limit_count : null,
      dailyLossLimitUsd:
        typeof data.daily_loss_limit_usd === 'number' ? Number(data.daily_loss_limit_usd) : null,
      lossStreakBreak:
        typeof data.loss_streak_break === 'number' ? data.loss_streak_break : null,
      message: 'Risk limits saved to your account.',
    };
  } catch (err: any) {
    return {
      success: false,
      dailyLossLimitCount: cleanCount,
      dailyLossLimitUsd: cleanUsd,
      lossStreakBreak: cleanStreak,
      message: err?.message || 'Unable to save risk limits.',
    };
  }
}

/**
 * Persist completed lesson IDs via SECURITY DEFINER RPC `update_lessons_read`.
 */
export async function saveUserLessonsReadRemote(
  lessonIds: string[]
): Promise<{ success: boolean; lessonsRead: string[]; message?: string }> {
  const clean = Array.from(
    new Set(lessonIds.filter((x) => typeof x === 'string' && x.trim().length > 0))
  );
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, lessonsRead: clean, message: 'Database client not connected.' };
  }

  try {
    const { data, error } = await client.rpc('update_lessons_read', {
      p_lessons_read: clean,
    });
    if (error || !data?.ok) {
      return {
        success: false,
        lessonsRead: clean,
        message: error?.message || data?.error || 'Could not sync lesson progress.',
      };
    }
    const saved = Array.isArray(data.lessons_read)
      ? data.lessons_read.filter((x: unknown): x is string => typeof x === 'string')
      : clean;
    return { success: true, lessonsRead: saved };
  } catch (err: any) {
    return { success: false, lessonsRead: clean, message: err?.message };
  }
}

function normalizeJournalRow(row: any): JournalEntry {
  return {
    id: String(row.id),
    user_id: row.user_id,
    created_at: String(row.created_at || new Date().toISOString()),
    asset: String(row.asset || ''),
    platform: String(row.platform || ''),
    direction: String(row.direction || 'BUY').toUpperCase() as JournalEntry['direction'],
    stake_or_lots: Number(row.stake_or_lots || 0),
    entry: Number(row.entry || 0),
    exit: Number(row.exit || 0),
    result_money: Number(row.result_money || 0),
    result_r:
      row.result_r !== null && row.result_r !== undefined && Number.isFinite(Number(row.result_r))
        ? Number(row.result_r)
        : null,
    followed_plan: Boolean(row.followed_plan),
    notes: String(row.notes || ''),
  };
}

/**
 * Fetch strictly the authenticated user's own rows from public.journal_entries.
 */
export async function fetchJournalEntries(
  userId: number
): Promise<{ success: boolean; entries: JournalEntry[]; error?: string }> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, entries: [], error: 'Database client not connected.' };
  }

  try {
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData?.session?.user) {
      return { success: false, entries: [], error: 'Sign in required to access your journal.' };
    }

    const { data, error } = await client
      .from('journal_entries')
      .select('id, user_id, created_at, asset, platform, direction, stake_or_lots, entry, exit, result_money, result_r, followed_plan, notes')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) {
      return { success: false, entries: [], error: error.message };
    }

    return {
      success: true,
      entries: Array.isArray(data) ? data.map(normalizeJournalRow) : [],
    };
  } catch (err: any) {
    return { success: false, entries: [], error: err?.message || 'Unable to load journal entries.' };
  }
}

export async function createJournalEntry(
  userId: number,
  rawInput: Partial<JournalEntryInput>
): Promise<{ success: boolean; entry?: JournalEntry; error?: string }> {
  const validated = validateJournalEntryInput(rawInput);
  if (!validated.ok || !validated.value) {
    return { success: false, error: validated.error || 'Invalid journal entry.' };
  }

  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Database client not connected.' };
  }

  try {
    const { data, error } = await client
      .from('journal_entries')
      .insert({
        user_id: userId,
        ...validated.value,
      })
      .select('id, user_id, created_at, asset, platform, direction, stake_or_lots, entry, exit, result_money, result_r, followed_plan, notes')
      .single();

    if (error || !data) {
      return { success: false, error: error?.message || 'Failed to add journal entry.' };
    }

    return { success: true, entry: normalizeJournalRow(data) };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to add journal entry.' };
  }
}

export async function updateJournalEntry(
  userId: number,
  entryId: string,
  rawInput: Partial<JournalEntryInput>
): Promise<{ success: boolean; entry?: JournalEntry; error?: string }> {
  const validated = validateJournalEntryInput(rawInput);
  if (!validated.ok || !validated.value) {
    return { success: false, error: validated.error || 'Invalid journal entry.' };
  }

  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Database client not connected.' };
  }

  try {
    const { data, error } = await client
      .from('journal_entries')
      .update(validated.value)
      .eq('id', entryId)
      .eq('user_id', userId)
      .select('id, user_id, created_at, asset, platform, direction, stake_or_lots, entry, exit, result_money, result_r, followed_plan, notes')
      .single();

    if (error || !data) {
      return { success: false, error: error?.message || 'Failed to update journal entry.' };
    }

    return { success: true, entry: normalizeJournalRow(data) };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to update journal entry.' };
  }
}

export async function deleteJournalEntry(
  userId: number,
  entryId: string
): Promise<{ success: boolean; error?: string }> {
  const client = getSupabaseClient();
  if (!client) {
    return { success: false, error: 'Database client not connected.' };
  }

  try {
    const { error } = await client
      .from('journal_entries')
      .delete()
      .eq('id', entryId)
      .eq('user_id', userId);

    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to delete journal entry.' };
  }
}
