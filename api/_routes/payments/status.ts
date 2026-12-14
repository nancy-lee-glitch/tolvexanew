import { authenticateRequest } from '../../_lib/auth.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import {
  FAILED_PAYMENT_STATUSES,
  FINAL_PAYMENT_STATUSES,
  INTERMEDIATE_PAYMENT_STATUSES,
  NOWPAYMENTS_TIMEOUT_MS,
  fetchWithTimeout,
  getNowPaymentsEnv,
  isMatchingOrderAmountAndCurrency,
} from '../../_lib/payments.js';

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const auth = await authenticateRequest(req);
  if (!auth || !auth.userId) {
    return res.status(401).json({
      ok: false,
      error: 'Authentication required to inspect payment status.',
    });
  }

  const rateCheck = await checkRateLimit(`pay_status:${auth.userId}`, 60, 60, true);
  if (!rateCheck.allowed) {
    return res.status(429).json({
      ok: false,
      error: 'Status check rate limit reached. Please wait a moment.',
    });
  }

  const paymentId = String(req?.query?.paymentId || req?.query?.payment_id || '').trim();
  if (!paymentId || paymentId.length > 128) {
    return res.status(400).json({ ok: false, error: 'Valid paymentId query parameter is required.' });
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data: order, error } = await supabase
      .from('payment_orders')
      .select('*')
      .eq('payment_id', paymentId)
      .maybeSingle();

    if (error || !order) {
      return res.status(404).json({ ok: false, error: 'Payment order not found.' });
    }

    if (Number(order.user_id) !== auth.userId && !auth.isAdmin) {
      return res.status(403).json({
        ok: false,
        error: 'You do not have access to this payment order.',
      });
    }

    let currentStatus = String(order.status || 'waiting').toLowerCase();
    let processedAt: string | null = order.processed_at || null;
    let updatedAt: string = order.updated_at || order.created_at || new Date().toISOString();

    const nowEnv = getNowPaymentsEnv();
    if (!processedAt && !FINAL_PAYMENT_STATUSES.has(currentStatus) && nowEnv.apiKey) {
      try {
        const upstreamRes = await fetchWithTimeout(
          `${nowEnv.baseUrl}/payment/${encodeURIComponent(paymentId)}`,
          {
            method: 'GET',
            headers: {
              'x-api-key': nowEnv.apiKey,
              'Content-Type': 'application/json',
            },
          },
          NOWPAYMENTS_TIMEOUT_MS
        );

        if (upstreamRes.ok) {
          const upstreamJson: any = await upstreamRes.json().catch(() => null);
          const remoteStatus = String(
            upstreamJson?.payment_status || upstreamJson?.status || ''
          )
            .trim()
            .toLowerCase();

          if (remoteStatus) {
            if (
              remoteStatus === 'finished' &&
              isMatchingOrderAmountAndCurrency(
                order,
                upstreamJson?.price_amount,
                upstreamJson?.price_currency
              )
            ) {
              const { data: fulfillData, error: fulfillErr } = await supabase.rpc('fulfill_order', {
                p_payment_id: paymentId,
              });
              if (!fulfillErr && fulfillData?.ok) {
                currentStatus = 'finished';
                processedAt = fulfillData.processed_at || new Date().toISOString();
                updatedAt = new Date().toISOString();
              }
            } else if (
              remoteStatus === 'partially_paid' ||
              FAILED_PAYMENT_STATUSES.has(remoteStatus) ||
              INTERMEDIATE_PAYMENT_STATUSES.has(remoteStatus)
            ) {
              currentStatus = remoteStatus;
              updatedAt = new Date().toISOString();
              await supabase
                .from('payment_orders')
                .update({ status: currentStatus, updated_at: updatedAt })
                .eq('payment_id', paymentId)
                .is('processed_at', null);
            }
          }
        }
      } catch (pollErr: any) {
        console.warn('[NOWPayments Status Refresh Warning]', pollErr?.message || pollErr);
      }
    }

    return res.status(200).json({
      ok: true,
      paymentId: order.payment_id,
      orderId: order.order_id,
      status: currentStatus,
      applied: Boolean(processedAt),
      processedAt,
      payAddress: order.pay_address || '',
      payAmount: Number(order.pay_amount) || 0,
      payCurrency: String(order.pay_currency || '').toLowerCase(),
      priceAmount: Number(order.price_amount) || 0,
      priceCurrency: String(order.price_currency || 'USD').toLowerCase(),
      createdAt: order.created_at || updatedAt,
      updatedAt,
    });
  } catch (err: any) {
    console.error('[Payments Status Exception]', err?.message || err);
    return res.status(500).json({
      ok: false,
      error: 'Unable to check payment status.',
    });
  }
}
