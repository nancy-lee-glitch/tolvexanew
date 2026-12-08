import crypto from 'crypto';
import { z } from 'zod';
import { getSupabaseAdmin } from './supabaseAdmin.js';
import { isSmtpConfigured, sendPaymentReceivedEmail } from './email.js';

export interface NowPaymentsEnvConfig {
  apiKey: string;
  ipnSecret: string;
  isSandbox: boolean;
  baseUrl: string;
  siteUrl: string;
}

export interface PackageRow {
  id: number;
  name: string;
  type: string;
  credits_amount: number;
  bonus_credits: number;
  price_usd: number | string;
  duration_days?: number | null;
  is_active: boolean;
}

export interface StoredPaymentOrder {
  id: string;
  payment_id: string;
  user_id: number;
  order_id: string;
  package_id: number;
  package_type: string;
  price_amount: number | string;
  price_currency: string;
  pay_address: string | null;
  pay_amount: number | string | null;
  pay_currency: string | null;
  status: string;
  processed_at: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface NewPaymentOrder {
  payment_id: string;
  user_id: number;
  order_id: string;
  package_id: number;
  package_type: string;
  price_amount: number;
  price_currency: string;
  pay_address: string;
  pay_amount: number;
  pay_currency: string;
  status: string;
}

export interface PaymentEventInsert {
  payment_id: string | null;
  provider: string;
  status: string | null;
  payload: Record<string, unknown>;
  signature_valid: boolean;
}

export interface PaymentCreateStore {
  getPackageById(packageId: number): Promise<PackageRow | null>;
  insertPaymentOrder(order: NewPaymentOrder): Promise<void>;
}

export interface PaymentIpnStore {
  insertPaymentEvent(event: PaymentEventInsert): Promise<void>;
  findPaymentOrder(paymentId: string): Promise<StoredPaymentOrder | null>;
  updatePaymentOrderStatus(paymentId: string, status: string): Promise<void>;
  fulfillOrder(
    paymentId: string
  ): Promise<{ ok: boolean; already_processed?: boolean; error?: string }>;
}

export const NOWPAYMENTS_TIMEOUT_MS = 15_000;
export const FINAL_PAYMENT_STATUSES = new Set([
  'finished',
  'failed',
  'expired',
  'refunded',
  'partially_paid',
]);

export const INTERMEDIATE_PAYMENT_STATUSES = new Set([
  'waiting',
  'confirming',
  'confirmed',
  'sending',
]);

export const FAILED_PAYMENT_STATUSES = new Set([
  'failed',
  'expired',
  'refunded',
]);

export const CreatePaymentInputSchema = z.object({
  packageId: z.union([
    z.number().int().positive(),
    z.string().trim().regex(/^\d+$/, 'Invalid packageId.'),
  ]),
  payCurrency: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]{2,20}$/, 'Unsupported cryptocurrency ticker.'),
});

export function getNowPaymentsEnv(
  env: Record<string, string | undefined> = process.env
): NowPaymentsEnvConfig {
  const apiKey = (env.NOWPAYMENTS_API_KEY || '').trim();
  const ipnSecret = (env.NOWPAYMENTS_IPN_SECRET || '').trim();
  const isSandbox = String(env.NOWPAYMENTS_SANDBOX || '').trim().toLowerCase() === 'true';
  const baseUrl = isSandbox
    ? 'https://api-sandbox.nowpayments.io/v1'
    : 'https://api.nowpayments.io/v1';
  const siteUrl = (env.SITE_URL || env.NEXT_PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
  return { apiKey, ipnSecret, isSandbox, baseUrl, siteUrl };
}

export function resolveSafeSiteUrl(req: any, envSiteUrl: string): string {
  if (envSiteUrl) {
    try {
      const u = new URL(envSiteUrl);
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        return envSiteUrl;
      }
    } catch {
      // Ignore malformed SITE_URL and fall back to request host
    }
  }
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').trim();
  if (!host || /[\s/\\]/.test(host)) return '';
  const protoHeader = String(req?.headers?.['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const proto = protoHeader === 'http' ? 'http' : 'https';
  return `${proto}://${host}`;
}

/**
 * Recursively sorts plain object keys alphabetically (exact NOWPayments IPN spec).
 */
export function sortObjectKeysRecursive(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortObjectKeysRecursive(item));
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = sortObjectKeysRecursive(obj[key]);
    }
    return sorted;
  }
  return value;
}

export function computeNowPaymentsHmac(
  payloadOrRaw: string | Record<string, unknown>,
  ipnSecret: string
): string {
  const parsed =
    typeof payloadOrRaw === 'string'
      ? (JSON.parse(payloadOrRaw) as Record<string, unknown>)
      : payloadOrRaw;
  const canonical = JSON.stringify(sortObjectKeysRecursive(parsed));
  return crypto
    .createHmac('sha512', ipnSecret)
    .update(canonical, 'utf8')
    .digest('hex')
    .toLowerCase();
}

export function verifyNowPaymentsSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  ipnSecret: string
): {
  valid: boolean;
  parsedPayload: Record<string, unknown> | null;
  reason?: string;
} {
  let parsedPayload: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, parsedPayload: null, reason: 'invalid_json_object' };
    }
    parsedPayload = parsed as Record<string, unknown>;
  } catch {
    return { valid: false, parsedPayload: null, reason: 'invalid_json' };
  }

  if (!ipnSecret) {
    return { valid: false, parsedPayload, reason: 'ipn_secret_unconfigured' };
  }

  const sig = String(signatureHeader || '').trim().toLowerCase();
  if (!/^[a-f0-9]{128}$/.test(sig)) {
    return { valid: false, parsedPayload, reason: 'missing_or_malformed_signature' };
  }

  const expected = computeNowPaymentsHmac(parsedPayload, ipnSecret);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (sigBuf.length !== expectedBuf.length) {
    return { valid: false, parsedPayload, reason: 'signature_length_mismatch' };
  }

  const match = crypto.timingSafeEqual(sigBuf, expectedBuf);
  return {
    valid: match,
    parsedPayload,
    reason: match ? undefined : 'signature_mismatch',
  };
}

export function buildCreatePaymentRequestBody(params: {
  pkg: PackageRow;
  payCurrency: string;
  orderId: string;
  ipnCallbackUrl: string;
}): Record<string, unknown> {
  const priceUsd = Number(params.pkg.price_usd);
  return {
    price_amount: priceUsd,
    price_currency: 'usd',
    pay_currency: params.payCurrency.toLowerCase(),
    order_id: params.orderId,
    order_description: params.pkg.name,
    ipn_callback_url: params.ipnCallbackUrl,
  };
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = NOWPAYMENTS_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function readRawBody(req: any, maxBytes: number = 128 * 1024): Promise<string> {
  if (typeof req?.rawBody === 'string') return req.rawBody;
  if (Buffer.isBuffer(req?.rawBody)) return req.rawBody.toString('utf8');

  if (typeof req?.on === 'function' && req?.readable !== false && !req?.body) {
    return await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer | string) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
        total += buf.length;
        if (total > maxBytes) {
          reject(new Error('PAYLOAD_TOO_LARGE'));
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', (err: Error) => reject(err));
    });
  }

  if (typeof req?.body === 'string') return req.body;
  if (Buffer.isBuffer(req?.body)) return req.body.toString('utf8');
  if (req?.body && typeof req.body === 'object') return JSON.stringify(req.body);
  return '';
}

export function isMatchingOrderAmountAndCurrency(
  order: Pick<StoredPaymentOrder, 'price_amount' | 'price_currency'>,
  incomingAmountRaw: unknown,
  incomingCurrencyRaw: unknown
): boolean {
  const expectedAmount = Number(order.price_amount);
  const incomingAmount = Number(incomingAmountRaw);
  if (!Number.isFinite(expectedAmount) || !Number.isFinite(incomingAmount)) return false;
  if (Math.abs(expectedAmount - incomingAmount) > 0.0001) return false;

  const expectedCurrency = String(order.price_currency || 'USD').trim().toLowerCase();
  const incomingCurrency = String(incomingCurrencyRaw || '').trim().toLowerCase();
  if (!expectedCurrency || !incomingCurrency) return false;
  return expectedCurrency === incomingCurrency;
}

export async function processCreatePayment(params: {
  userId: number;
  body: unknown;
  store: PaymentCreateStore;
  nowEnv: NowPaymentsEnvConfig;
  ipnCallbackUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const parsed = CreatePaymentInputSchema.safeParse(params.body);
  if (!parsed.success) {
    return {
      statusCode: 400,
      body: {
        ok: false,
        error: parsed.error.issues[0]?.message || 'Invalid payment creation request.',
      },
    };
  }

  if (!params.nowEnv.apiKey) {
    return {
      statusCode: 503,
      body: {
        ok: false,
        error: 'Automated crypto payments are not configured yet. Please use Direct Wallet Transfer.',
      },
    };
  }

  if (!params.ipnCallbackUrl) {
    return {
      statusCode: 500,
      body: {
        ok: false,
        error: 'Server webhook callback URL is not configured.',
      },
    };
  }

  const packageId = Number(parsed.data.packageId);
  const pkg = await params.store.getPackageById(packageId);
  if (!pkg || !pkg.is_active) {
    return {
      statusCode: 404,
      body: { ok: false, error: 'Selected package is not available.' },
    };
  }

  const priceAmount = Number(pkg.price_usd);
  if (!Number.isFinite(priceAmount) || priceAmount <= 0) {
    return {
      statusCode: 400,
      body: { ok: false, error: 'Selected package has an invalid price.' },
    };
  }

  // Always ignore any client-supplied amount/price/orderId
  const orderId = `TK_${pkg.id}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const upstreamRequest = buildCreatePaymentRequestBody({
    pkg,
    payCurrency: parsed.data.payCurrency,
    orderId,
    ipnCallbackUrl: params.ipnCallbackUrl,
  });

  let upstreamRes: Response;
  try {
    upstreamRes = await fetchWithTimeout(
      `${params.nowEnv.baseUrl}/payment`,
      {
        method: 'POST',
        headers: {
          'x-api-key': params.nowEnv.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(upstreamRequest),
      },
      NOWPAYMENTS_TIMEOUT_MS,
      params.fetchImpl || fetch
    );
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    return {
      statusCode: isTimeout ? 504 : 502,
      body: {
        ok: false,
        error: isTimeout
          ? 'Payment provider timed out. Please try again or use Direct Wallet Transfer.'
          : 'Unable to reach payment provider. Please try again.',
      },
    };
  }

  const upstreamJson: any = await upstreamRes.json().catch(() => null);
  if (!upstreamRes.ok || !upstreamJson || !upstreamJson.payment_id || !upstreamJson.pay_address) {
    console.error('[NOWPayments Create Error]', upstreamRes.status, upstreamJson?.message || '');
    return {
      statusCode: 502,
      body: {
        ok: false,
        error: upstreamJson?.message || 'Payment provider rejected invoice creation.',
      },
    };
  }

  const paymentId = String(upstreamJson.payment_id).trim();
  const payAddress = String(upstreamJson.pay_address);
  const payAmount = Number(upstreamJson.pay_amount);
  const payCurrency = String(upstreamJson.pay_currency || parsed.data.payCurrency).toLowerCase();
  const status = String(upstreamJson.payment_status || upstreamJson.status || 'waiting').toLowerCase();
  const expiresAt =
    upstreamJson.expiration_estimate_date || upstreamJson.valid_until || null;

  await params.store.insertPaymentOrder({
    payment_id: paymentId,
    user_id: params.userId,
    order_id: orderId,
    package_id: pkg.id,
    package_type: pkg.type,
    price_amount: priceAmount,
    price_currency: 'USD',
    pay_address: payAddress,
    pay_amount: Number.isFinite(payAmount) ? payAmount : 0,
    pay_currency: payCurrency,
    status,
  });

  return {
    statusCode: 201,
    body: {
      ok: true,
      paymentId,
      payAddress,
      payAmount: Number.isFinite(payAmount) ? payAmount : 0,
      payCurrency,
      priceAmount,
      priceCurrency: 'USD',
      orderId,
      status,
      expiresAt,
    },
  };
}

export async function processIpnWebhook(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  ipnSecret: string;
  store: PaymentIpnStore;
}): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const verification = verifyNowPaymentsSignature(
    params.rawBody,
    params.signatureHeader,
    params.ipnSecret
  );

  const payload = verification.parsedPayload;
  const paymentId =
    payload && payload.payment_id !== undefined && payload.payment_id !== null
      ? String(payload.payment_id).trim()
      : null;

  const rawStatus =
    payload && typeof payload.payment_status === 'string'
      ? payload.payment_status
      : payload && typeof payload.status === 'string'
      ? payload.status
      : null;
  const normalizedStatus = rawStatus ? rawStatus.trim().toLowerCase() : null;

  await params.store.insertPaymentEvent({
    payment_id: paymentId || null,
    provider: 'nowpayments',
    status: normalizedStatus,
    payload: payload || { invalid_raw_body: true },
    signature_valid: verification.valid,
  });

  if (!verification.valid) {
    return {
      statusCode: 401,
      body: { ok: false, error: 'Invalid IPN signature.' },
    };
  }

  if (!paymentId) {
    return {
      statusCode: 200,
      body: { ok: false, ignored: 'missing_payment_id' },
    };
  }

  const order = await params.store.findPaymentOrder(paymentId);
  if (!order) {
    return {
      statusCode: 200,
      body: { ok: false, ignored: 'unknown_payment_id' },
    };
  }

  if (
    !isMatchingOrderAmountAndCurrency(
      order,
      payload?.price_amount,
      payload?.price_currency
    )
  ) {
    return {
      statusCode: 200,
      body: { ok: false, ignored: 'amount_or_currency_mismatch' },
    };
  }

  // Already fulfilled -> strictly idempotent 200 OK without touching user balance/VIP
  if (order.processed_at) {
    return {
      statusCode: 200,
      body: {
        ok: true,
        paymentId,
        status: order.status,
        alreadyProcessed: true,
      },
    };
  }

  if (normalizedStatus === 'finished') {
    const fulfill = await params.store.fulfillOrder(paymentId);
    if (!fulfill.ok) {
      return {
        statusCode: 500,
        body: { ok: false, error: fulfill.error || 'Order fulfillment failed.' },
      };
    }
    if (!fulfill.already_processed && isSmtpConfigured()) {
      void (async () => {
        try {
          const supabase = getSupabaseAdmin();
          const { data: usr } = await supabase
            .from('users')
            .select('email, username')
            .eq('id', order.user_id)
            .maybeSingle();
          if (usr?.email) {
            await sendPaymentReceivedEmail({
              userId: order.user_id,
              email: usr.email,
              username: usr.username,
              orderId: order.order_id || paymentId,
              packageName: order.package_type || 'Package',
              amountUsd: order.price_amount,
              benefitSummary: 'Credits or 30-day VIP access added to your account.',
            });
          }
        } catch {
          // Non-blocking email error
        }
      })();
    }
    return {
      statusCode: 200,
      body: {
        ok: true,
        paymentId,
        status: 'finished',
        alreadyProcessed: Boolean(fulfill.already_processed),
      },
    };
  }

  if (normalizedStatus === 'partially_paid') {
    await params.store.updatePaymentOrderStatus(paymentId, 'partially_paid');
    return {
      statusCode: 200,
      body: {
        ok: true,
        paymentId,
        status: 'partially_paid',
        manualReviewRequired: true,
      },
    };
  }

  if (normalizedStatus && FAILED_PAYMENT_STATUSES.has(normalizedStatus)) {
    await params.store.updatePaymentOrderStatus(paymentId, normalizedStatus);
    return {
      statusCode: 200,
      body: { ok: true, paymentId, status: normalizedStatus },
    };
  }

  if (normalizedStatus && INTERMEDIATE_PAYMENT_STATUSES.has(normalizedStatus)) {
    await params.store.updatePaymentOrderStatus(paymentId, normalizedStatus);
    return {
      statusCode: 200,
      body: { ok: true, paymentId, status: normalizedStatus },
    };
  }

  return {
    statusCode: 200,
    body: {
      ok: true,
      paymentId,
      status: order.status,
      ignored: 'unhandled_status',
    },
  };
}

export function createSupabaseCreateStore(): PaymentCreateStore {
  const supabase = getSupabaseAdmin();
  return {
    async getPackageById(packageId: number): Promise<PackageRow | null> {
      const { data, error } = await supabase
        .from('pricing_packages')
        .select('id, name, type, credits_amount, bonus_credits, price_usd, duration_days, is_active')
        .eq('id', packageId)
        .maybeSingle();
      if (error || !data) return null;
      return data as PackageRow;
    },
    async insertPaymentOrder(order: NewPaymentOrder): Promise<void> {
      const { error } = await supabase.from('payment_orders').insert(order);
      if (error) {
        throw new Error(error.message);
      }
    },
  };
}

export function createSupabaseIpnStore(): PaymentIpnStore {
  const supabase = getSupabaseAdmin();
  return {
    async insertPaymentEvent(event: PaymentEventInsert): Promise<void> {
      const { error } = await supabase.from('payment_events').insert(event);
      if (error) {
        console.error('[PaymentEvent Insert Error]', error.message);
      }
    },
    async findPaymentOrder(paymentId: string): Promise<StoredPaymentOrder | null> {
      const { data, error } = await supabase
        .from('payment_orders')
        .select('*')
        .eq('payment_id', paymentId)
        .maybeSingle();
      if (error || !data) return null;
      return data as StoredPaymentOrder;
    },
    async updatePaymentOrderStatus(paymentId: string, status: string): Promise<void> {
      const { error } = await supabase
        .from('payment_orders')
        .update({ status, updated_at: new Date().toISOString() })
        .eq('payment_id', paymentId)
        .is('processed_at', null);
      if (error) {
        console.error('[PaymentOrder Status Update Error]', error.message);
      }
    },
    async fulfillOrder(
      paymentId: string
    ): Promise<{ ok: boolean; already_processed?: boolean; error?: string }> {
      const { data, error } = await supabase.rpc('fulfill_order', {
        p_payment_id: paymentId,
      });
      if (error) {
        return { ok: false, error: error.message };
      }
      return (data || { ok: false, error: 'Empty fulfillment response' }) as {
        ok: boolean;
        already_processed?: boolean;
        error?: string;
      };
    },
  };
}
