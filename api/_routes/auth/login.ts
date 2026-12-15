import { z } from 'zod';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { getSupabaseAnon } from '../../_lib/supabaseAnon.js';
import { checkRateLimit, type RateLimitResult } from '../../_lib/rateLimit.js';
import { getClientIp } from '../../_lib/ip.js';

const LoginSchema = z.object({
  identity: z
    .string()
    .trim()
    .min(1, 'Please enter your username or email address.')
    .max(100, 'Username or email cannot exceed 100 characters.'),
  password: z
    .string()
    .min(1, 'Please enter your password.')
    .max(128, 'Password cannot exceed 128 characters.'),
});

const GENERIC_LOGIN_ERROR = 'Invalid username/email or password.';

/**
 * Escapes SQL LIKE wildcards (`\`, `%`, `_`) so `.ilike()` matches literally.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function createLoginHandler(overrideDeps?: {
  getAdmin?: () => any;
  getAnon?: () => any;
  rateLimitFn?: (key: string, max: number, windowSec: number, failClosed: boolean) => Promise<RateLimitResult>;
  getIpFn?: (req: any) => string;
}) {
  return async function handler(req: any, res: any) {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    const parseResult = LoginSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        ok: false,
        error: parseResult.error.issues[0]?.message || 'Invalid login credentials.',
      });
    }

    const { identity, password } = parseResult.data;
    const normalizedIdentity = identity.trim().toLowerCase();

    const getIpFn = overrideDeps?.getIpFn ?? getClientIp;
    const rlFn = overrideDeps?.rateLimitFn ?? checkRateLimit;
    const ip = getIpFn(req);

    // Dual burst rate limiting: per-IP and per-identity (10 hits / 10 minutes, fail-closed)
    const ipLimit = await rlFn(`login_ip:${ip}`, 10, 600, true);
    if (!ipLimit.allowed) {
      return res.status(429).json({
        ok: false,
        error: ipLimit.error || `Too many login attempts. Please wait ${ipLimit.retryAfter || 60} seconds.`,
      });
    }

    const idLimit = await rlFn(`login_id:${normalizedIdentity}`, 10, 600, true);
    if (!idLimit.allowed) {
      return res.status(429).json({
        ok: false,
        error: idLimit.error || `Too many login attempts. Please wait ${idLimit.retryAfter || 60} seconds.`,
      });
    }

    try {
      let emailToUse = normalizedIdentity;

      if (!identity.includes('@')) {
        const adminClient = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();
        const escapedUsername = escapeLikePattern(identity.trim());
        const { data: userMatch, error: lookupErr } = await adminClient
          .from('users')
          .select('email')
          .ilike('username', escapedUsername)
          .limit(1)
          .maybeSingle();

        if (lookupErr || !userMatch?.email) {
          return res.status(401).json({
            ok: false,
            error: GENERIC_LOGIN_ERROR,
          });
        }
        emailToUse = String(userMatch.email).trim().toLowerCase();
      }

      const anonClient = overrideDeps?.getAnon ? overrideDeps.getAnon() : getSupabaseAnon();
      const { data: authData, error: authError } = await anonClient.auth.signInWithPassword({
        email: emailToUse,
        password,
      });

      if (authError) {
        const msg = String(authError.message || '').toLowerCase();
        if (msg.includes('email not confirmed')) {
          return res.status(403).json({
            ok: false,
            code: 'EMAIL_NOT_CONFIRMED',
            error: 'Email not confirmed. Check your email (also Spam/Promotions), click the link, then log in.',
          });
        }
        return res.status(401).json({
          ok: false,
          error: GENERIC_LOGIN_ERROR,
        });
      }

      if (!authData?.session?.access_token || !authData?.session?.refresh_token) {
        return res.status(401).json({
          ok: false,
          error: GENERIC_LOGIN_ERROR,
        });
      }

      // Never return email in response payload
      return res.status(200).json({
        ok: true,
        access_token: authData.session.access_token,
        refresh_token: authData.session.refresh_token,
      });
    } catch (err) {
      console.error('[Login Exception]', err);
      return res.status(500).json({
        ok: false,
        error: 'Login temporarily unavailable. Please try again shortly.',
      });
    }
  };
}

export default createLoginHandler();
