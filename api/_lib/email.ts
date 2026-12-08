import nodemailer from 'nodemailer';
import { getSupabaseAdmin } from './supabaseAdmin.js';

export type EmailNotificationType =
  | 'welcome'
  | 'payment_received'
  | 'vip_expiring_7d'
  | 'vip_expiring_1d';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

export function getSmtpConfig(
  env: Record<string, string | undefined> = process.env
): SmtpConfig | null {
  const host = (env.SMTP_HOST || '').trim();
  const user = (env.SMTP_USER || '').trim();
  const pass = (env.SMTP_PASS || '').trim();
  const from = (env.SMTP_FROM || user || '').trim();
  const port = Number(env.SMTP_PORT || '587') || 587;
  const secure = String(env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;

  if (!host || !user || !pass || !from) {
    return null;
  }

  return { host, port, secure, user, pass, from };
}

export function isSmtpConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return getSmtpConfig(env) !== null;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface DispatchEmailInput {
  userId?: number | null;
  type: EmailNotificationType;
  dedupeKey: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export async function dispatchTransactionalEmail(
  input: DispatchEmailInput
): Promise<{ ok: boolean; skipped?: boolean; reason?: string }> {
  const to = input.to.trim().toLowerCase();
  if (!to || !to.includes('@')) {
    return { ok: false, skipped: true, reason: 'Invalid recipient email.' };
  }

  const smtp = getSmtpConfig();
  if (!smtp) {
    return { ok: false, skipped: true, reason: 'SMTP provider env vars not configured.' };
  }

  const supabase = getSupabaseAdmin();

  // Dedupe check in email_logs
  const { data: existing } = await supabase
    .from('email_logs')
    .select('id, status')
    .eq('dedupe_key', input.dedupeKey)
    .maybeSingle();

  if (existing && existing.status === 'SENT') {
    return { ok: true, skipped: true, reason: 'Already sent.' };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: {
        user: smtp.user,
        pass: smtp.pass,
      },
    });

    await transporter.sendMail({
      from: smtp.from,
      to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    });

    await supabase.from('email_logs').upsert(
      {
        user_id: input.userId ?? null,
        email_type: input.type,
        dedupe_key: input.dedupeKey,
        recipient_email: to,
        status: 'SENT',
        error_message: null,
        sent_at: new Date().toISOString(),
      },
      { onConflict: 'dedupe_key' }
    );

    return { ok: true };
  } catch (err: any) {
    const errMsg = err?.message || 'SMTP delivery failed';
    await supabase
      .from('email_logs')
      .upsert(
        {
          user_id: input.userId ?? null,
          email_type: input.type,
          dedupe_key: input.dedupeKey,
          recipient_email: to,
          status: 'FAILED',
          error_message: String(errMsg).slice(0, 400),
          sent_at: new Date().toISOString(),
        },
        { onConflict: 'dedupe_key' }
      )
      .then(() => {}, () => {});

    return { ok: false, reason: errMsg };
  }
}

export async function sendWelcomeEmail(params: {
  userId?: number | null;
  email: string;
  username: string;
  siteUrl?: string;
}) {
  const safeName = escapeHtml(params.username || 'Trader');
  const baseUrl = (params.siteUrl || process.env.SITE_URL || 'https://tickvere.com').replace(/\/+$/, '');
  return dispatchTransactionalEmail({
    userId: params.userId ?? null,
    type: 'welcome',
    dedupeKey: `welcome:${params.email.trim().toLowerCase()}`,
    to: params.email,
    subject: 'Welcome to Tickvere – Market Briefing & Risk Tools Ready',
    text: `Hi ${params.username || 'Trader'},\n\nWelcome to Tickvere. Your account is ready with free Market Briefings, Risk Toolkit calculators, Trade Journal, Lessons, and starter credits for the experimental Setup Scanner.\n\nReminder: Tickvere provides market information only and is not a broker.\n\nOpen your workspace: ${baseUrl}/?view=cockpit\n`,
    html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#0f172a;color:#e2e8f0;border-radius:12px"><h1 style="color:#ffffff;font-size:20px;margin-bottom:12px">Welcome to Tickvere</h1><p style="line-height:1.5">Hi ${safeName},</p><p style="line-height:1.5">Your account is set up with free <strong>Market Briefings</strong>, <strong>Risk Toolkit</strong> calculators, <strong>Trade Journal</strong>, and starter scanner credits.</p><p style="line-height:1.5;color:#cbd5e1;font-size:13px">Note: Tickvere provides market information only and is not a broker. The Setup Scanner is experimental with no proven edge.</p><p style="margin-top:20px"><a href="${escapeHtml(baseUrl)}/?view=cockpit" style="display:inline-block;padding:10px 18px;background:#10b981;color:#020617;font-weight:700;text-decoration:none;border-radius:8px">Open Market Briefing</a></p></div>`,
  });
}

export async function sendPaymentReceivedEmail(params: {
  userId: number;
  email: string;
  username?: string;
  orderId: string;
  packageName: string;
  amountUsd: string | number;
  benefitSummary: string;
  siteUrl?: string;
}) {
  const safeName = escapeHtml(params.username || 'Trader');
  const safePkg = escapeHtml(params.packageName);
  const safeBenefit = escapeHtml(params.benefitSummary);
  const baseUrl = (params.siteUrl || process.env.SITE_URL || 'https://tickvere.com').replace(/\/+$/, '');
  return dispatchTransactionalEmail({
    userId: params.userId,
    type: 'payment_received',
    dedupeKey: `payment_received:${params.orderId}`,
    to: params.email,
    subject: `Tickvere Payment Confirmed – ${params.packageName}`,
    text: `Hi ${params.username || 'Trader'},\n\nWe received and credited your payment for ${params.packageName} ($${params.amountUsd} USD, Order ${params.orderId}).\n\nAdded to your account: ${params.benefitSummary}\n\nView your receipt and balance: ${baseUrl}/billing\n`,
    html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#0f172a;color:#e2e8f0;border-radius:12px"><h1 style="color:#ffffff;font-size:20px;margin-bottom:12px">Payment Confirmed</h1><p style="line-height:1.5">Hi ${safeName},</p><p style="line-height:1.5">Your payment for <strong>${safePkg}</strong> ($${escapeHtml(String(params.amountUsd))} USD) has been confirmed.</p><p style="padding:12px;background:#020617;border-radius:8px;color:#34d399;font-weight:600">${safeBenefit}</p><p style="margin-top:20px"><a href="${escapeHtml(baseUrl)}/billing" style="display:inline-block;padding:10px 18px;background:#10b981;color:#020617;font-weight:700;text-decoration:none;border-radius:8px">View Credits &amp; Billing</a></p></div>`,
  });
}

export async function sendVipExpiringEmail(params: {
  userId: number;
  email: string;
  username?: string;
  daysLeft: 7 | 1;
  expiresAtIso: string;
  siteUrl?: string;
}) {
  const type: EmailNotificationType = params.daysLeft === 1 ? 'vip_expiring_1d' : 'vip_expiring_7d';
  const datePart = params.expiresAtIso.slice(0, 10);
  const baseUrl = (params.siteUrl || process.env.SITE_URL || 'https://tickvere.com').replace(/\/+$/, '');
  const label = params.daysLeft === 1 ? '1 day' : '7 days';

  return dispatchTransactionalEmail({
    userId: params.userId,
    type,
    dedupeKey: `${type}:${params.userId}:${datePart}`,
    to: params.email,
    subject: `Tickvere VIP expires in ${label}`,
    text: `Hi ${params.username || 'Trader'},\n\nYour Tickvere VIP utility access is scheduled to expire in ${label} (${datePart}). Extending adds 30 days on top of your current expiry.\n\nManage your plan: ${baseUrl}/?view=pricing\n`,
    html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#0f172a;color:#e2e8f0;border-radius:12px"><h1 style="color:#ffffff;font-size:20px;margin-bottom:12px">VIP Access Expiring in ${label}</h1><p style="line-height:1.5">Hi ${escapeHtml(params.username || 'Trader')},</p><p style="line-height:1.5">Your 30-day VIP utility access expires on <strong>${escapeHtml(datePart)}</strong>. Any remaining credits stay in your balance, and renewing stacks cleanly onto your remaining days.</p><p style="margin-top:20px"><a href="${escapeHtml(baseUrl)}/?view=pricing" style="display:inline-block;padding:10px 18px;background:#10b981;color:#020617;font-weight:700;text-decoration:none;border-radius:8px">View Plans</a></p></div>`,
  });
}
