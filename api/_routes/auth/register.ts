import { z } from 'zod';
import { getSupabaseAnon } from '../../_lib/supabaseAnon.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import {
  checkRateLimit,
  bumpIpRegistration,
  getIpRegistrationCount,
  type RateLimitResult,
} from '../../_lib/rateLimit.js';
import { verifyTurnstileToken } from '../../_lib/turnstile.js';
import { getClientIp } from '../../_lib/ip.js';
import { sendWelcomeEmail } from '../../_lib/email.js';

const RegisterSchema = z.object({
  username: z
    .string()
    .min(3, 'Username must be at least 3 characters')
    .max(30, 'Username cannot exceed 30 characters')
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Username can only contain alphanumeric characters, underscores, dots, or dashes'),
  email: z.string().email('Invalid email address format').max(100),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters long')
    .max(128, 'Password cannot exceed 128 characters'),
  referralCode: z
    .string()
    .trim()
    .max(32, 'Referral code cannot exceed 32 characters')
    .regex(/^[A-Za-z0-9_-]*$/, 'Referral code can only contain letters, numbers, underscores, or dashes')
    .optional(),
  turnstileToken: z.string().optional(),
  // Anti-bot honeypots
  website: z.string().optional(),
  phone_extra: z.string().optional(),
});

const DUPLICATE_OR_CONFIRM_GENERIC_MESSAGE =
  'If your email address is eligible, a confirmation link has been sent. Check your email (also Spam/Promotions), click the link, then log in.';

export function resolveEligibleReferralCode(
  submittedCode: string | undefined,
  appSettingsRow: any
): { code: string | null; extraCredits: number } {
  const cleanSubmitted = (submittedCode || '').trim().toUpperCase();
  if (!cleanSubmitted) return { code: null, extraCredits: 0 };

  const rawCfg = appSettingsRow?.referralBonus ?? appSettingsRow;
  if (!rawCfg || typeof rawCfg !== 'object') {
    return { code: null, extraCredits: 0 };
  }

  const enabled = Boolean(rawCfg.enabled);
  const targetCode = String(rawCfg.referralCode || '').trim().toUpperCase();
  const parsedExtra = Number(rawCfg.extraCredits);
  const extraCredits = Math.min(20, Math.max(1, Number.isFinite(parsedExtra) && parsedExtra > 0 ? Math.floor(parsedExtra) : 5));

  if (!enabled || !targetCode || cleanSubmitted !== targetCode) {
    return { code: null, extraCredits: 0 };
  }

  return { code: cleanSubmitted, extraCredits };
}

export function createRegisterHandler(overrideDeps?: {
  getAnon?: () => any;
  getAdmin?: () => any;
  rateLimitFn?: (key: string, max: number, windowSec: number, failClosed: boolean) => Promise<RateLimitResult>;
  getIpCountFn?: (ip: string) => Promise<{ count: number; error?: string }>;
  bumpIpFn?: (ip: string) => Promise<{ count: number; error?: string }>;
  verifyTurnstileFn?: (token: string | undefined, ip: string) => Promise<{ success: boolean; error?: string }>;
  getIpFn?: (req: any) => string;
  sendWelcomeFn?: typeof sendWelcomeEmail;
}) {
  return async function handler(req: any, res: any) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    // 1. Zod Validation
    const parseResult = RegisterSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        ok: false,
        error: parseResult.error.issues[0]?.message || 'Invalid registration data',
      });
    }

    const { username, email, password, referralCode, turnstileToken, website, phone_extra } =
      parseResult.data;

    // 2. Honeypot Verification
    if ((website && website.trim() !== '') || (phone_extra && phone_extra.trim() !== '')) {
      return res.status(400).json({ ok: false, error: 'Registration request rejected.' });
    }

    // 3. Trustworthy Client IP Extraction
    const getIpFn = overrideDeps?.getIpFn ?? getClientIp;
    const ip = getIpFn(req);

    // 4. Cloudflare Turnstile Server-Side Verification (fails closed in production)
    const verifyTurnstileFn = overrideDeps?.verifyTurnstileFn ?? verifyTurnstileToken;
    const turnstileCheck = await verifyTurnstileFn(turnstileToken, ip);
    if (!turnstileCheck.success) {
      return res.status(400).json({
        ok: false,
        error: turnstileCheck.error || 'Security verification failed.',
      });
    }

    // 5. Short-term burst rate limiting (read from env with default 5 per 10 minutes)
    const rlFn = overrideDeps?.rateLimitFn ?? checkRateLimit;
    const burstLimit = Number(process.env.REGISTER_BURST_PER_IP) || 5;
    const rateLimit = await rlFn(`register_ip:${ip}`, burstLimit, 600, true);
    if (!rateLimit.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Too many registration attempts. Please wait ${rateLimit.retryAfter || 60} seconds.`,
      });
    }

    // 6. Pre-check 24-hour per-IP registration limit WITHOUT incrementing it
    const maxPerDay = Number(process.env.REGISTER_MAX_PER_IP_DAY) || 10;
    const getIpCountFn = overrideDeps?.getIpCountFn ?? getIpRegistrationCount;
    const currentIpCount = await getIpCountFn(ip);
    if (currentIpCount.count >= maxPerDay) {
      return res.status(429).json({
        ok: false,
        error: `Registration limit reached for this network (maximum ${maxPerDay} accounts per 24 hours).`,
      });
    }

    // 7. Validate optional referralCode against app_settings (never trust client extraCredits)
    let matchedReferralCode: string | null = null;
    if (referralCode && referralCode.trim()) {
      try {
        const adminClient = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();
        const { data: settingsRows } = await adminClient
          .from('app_settings')
          .select('key, value')
          .in('key', ['brokers_settings', 'referral_bonus']);
        const brokersRow = (settingsRows || []).find((r: any) => r.key === 'brokers_settings');
        const fallbackRow = (settingsRows || []).find((r: any) => r.key === 'referral_bonus');
        const resolved = resolveEligibleReferralCode(
          referralCode,
          brokersRow?.value ?? fallbackRow?.value ?? null
        );
        matchedReferralCode = resolved.code;
      } catch {
        matchedReferralCode = null;
      }
    }

    // 8. Supabase Auth Account Creation via Anon Client (Requires Email Confirmation)
    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = username.trim();
    const siteUrl = (process.env.SITE_URL || 'https://tickvere.com').replace(/\/+$/, '');

    try {
      const anonClient = overrideDeps?.getAnon ? overrideDeps.getAnon() : getSupabaseAnon();
      const userMetadata: Record<string, string> = {
        username: cleanUsername,
      };
      if (matchedReferralCode) {
        userMetadata.referral_code = matchedReferralCode;
      }

      const { data: authData, error: authError } = await anonClient.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: userMetadata,
          emailRedirectTo: `${siteUrl}/`,
        },
      });

      // Check for user enumeration prevention (empty identities array) or duplicate error
      const isDuplicate =
        (authData?.user && Array.isArray(authData.user.identities) && authData.user.identities.length === 0) ||
        (authError && authError.message.toLowerCase().includes('already registered'));

      if (isDuplicate) {
        // Generic response that does not reveal whether the email exists; always requireEmailConfirmation: true
        return res.status(200).json({
          ok: true,
          requireEmailConfirmation: true,
          message: DUPLICATE_OR_CONFIRM_GENERIC_MESSAGE,
        });
      }

      if (authError) {
        return res.status(400).json({
          ok: false,
          error: authError.message || 'Registration could not be completed. Please check your credentials.',
        });
      }

      // 9. Atomic IP Registration Tracker: Bump ONLY when signUp succeeds as a NEW account
      const bumpIpFn = overrideDeps?.bumpIpFn ?? bumpIpRegistration;
      const ipBump = await bumpIpFn(ip);
      if (ipBump.count > maxPerDay) {
        return res.status(429).json({
          ok: false,
          error: `Registration limit reached for this network (maximum ${maxPerDay} accounts per 24 hours).`,
        });
      }

      const sendWelcomeFn = overrideDeps?.sendWelcomeFn ?? sendWelcomeEmail;
      void sendWelcomeFn({
        email: cleanEmail,
        username: cleanUsername,
        siteUrl,
      }).catch(() => {});

      const requireEmailConfirmation = !authData?.session;

      return res.status(200).json({
        ok: true,
        requireEmailConfirmation,
        message: requireEmailConfirmation
          ? DUPLICATE_OR_CONFIRM_GENERIC_MESSAGE
          : 'Account created successfully!',
      });
    } catch (err: any) {
      console.error('[Registration Exception]', err);
      return res.status(500).json({
        ok: false,
        error: 'An unexpected error occurred during registration. Please try again later.',
      });
    }
  };
}

export default createRegisterHandler();
