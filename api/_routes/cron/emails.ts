import crypto from 'node:crypto';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { isSmtpConfigured, sendVipExpiringEmail } from '../../_lib/email.js';
import { captureApiError, recordCronRun } from '../../_lib/sentry.js';

function constantTimeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isAuthorizedCron(req: any): boolean {
  const secret = (process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  const headers = req.headers || {};
  const authHeader = headers['authorization'] || headers['Authorization'];
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token && constantTimeMatch(token, secret)) return true;
  }
  const cronHeader = headers['x-cron-secret'];
  if (typeof cronHeader === 'string' && cronHeader.trim()) {
    if (constantTimeMatch(cronHeader.trim(), secret)) return true;
  }
  return false;
}

export function pickVipReminderWindowDays(
  expiresAtIso: string,
  nowMs: number = Date.now()
): 7 | 1 | null {
  const expMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expMs)) return null;
  const remainingMs = expMs - nowMs;
  if (remainingMs <= 0) return null;
  const daysLeft = remainingMs / 86_400_000;
  if (daysLeft <= 1.5) return 1;
  if (daysLeft >= 6 && daysLeft <= 7.5) return 7;
  return null;
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  if (!isAuthorizedCron(req)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized: Valid CRON_SECRET required.' });
  }

  const startedAt = Date.now();

  try {
    if (!isSmtpConfigured()) {
      await recordCronRun('cron_emails', 'OK', Date.now() - startedAt, {
        skipped: true,
        reason: 'SMTP not configured',
      });
      return res.status(200).json({
        ok: true,
        smtpConfigured: false,
        checked: 0,
        sent7d: 0,
        sent1d: 0,
      });
    }

    const supabase = getSupabaseAdmin();
    const nowIso = new Date().toISOString();
    const { data: vipUsers, error } = await supabase
      .from('users')
      .select('id, email, username, vip_expires_at')
      .eq('is_vip', true)
      .not('vip_expires_at', 'is', null)
      .gt('vip_expires_at', nowIso)
      .limit(500);

    if (error) {
      throw new Error(error.message);
    }

    const nowMs = Date.now();
    let sent7d = 0;
    let sent1d = 0;
    let skipped = 0;
    let failed = 0;

    for (const u of vipUsers || []) {
      const windowDays = pickVipReminderWindowDays(u.vip_expires_at, nowMs);
      if (!windowDays) {
        skipped++;
        continue;
      }

      const result = await sendVipExpiringEmail({
        userId: u.id,
        email: u.email,
        username: u.username,
        daysLeft: windowDays,
        expiresAtIso: u.vip_expires_at,
      });

      if (result.ok && !result.skipped) {
        if (windowDays === 7) sent7d++;
        else sent1d++;
      } else if (result.skipped) {
        skipped++;
      } else {
        failed++;
      }
    }

    const summary = {
      smtpConfigured: true,
      checked: (vipUsers || []).length,
      sent7d,
      sent1d,
      skipped,
      failed,
    };

    await recordCronRun('cron_emails', 'OK', Date.now() - startedAt, summary);

    return res.status(200).json({ ok: true, ...summary });
  } catch (err: any) {
    await captureApiError(err, { source: 'cron', route: '/api/cron/emails' });
    await recordCronRun('cron_emails', 'ERROR', Date.now() - startedAt, {
      error: err?.message || 'Unknown error',
    });
    return res.status(500).json({ ok: false, error: 'Failed to process expiry reminder emails.' });
  }
}
