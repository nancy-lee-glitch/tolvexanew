import { authenticateRequest } from '../../_lib/auth.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import {
  createSupabaseCreateStore,
  getNowPaymentsEnv,
  processCreatePayment,
  resolveSafeSiteUrl,
} from '../../_lib/payments.js';

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const auth = await authenticateRequest(req);
  if (!auth || !auth.userId) {
    return res.status(401).json({
      ok: false,
      error: 'Please sign in before creating a payment invoice.',
    });
  }

  const rateCheck = await checkRateLimit(`pay_create:${auth.userId}`, 10, 300, true);
  if (!rateCheck.allowed) {
    return res.status(429).json({
      ok: false,
      error: 'Too many payment attempts. Please wait a few minutes and try again.',
    });
  }

  try {
    const nowEnv = getNowPaymentsEnv();
    const origin = resolveSafeSiteUrl(req, nowEnv.siteUrl);
    const ipnCallbackUrl = origin ? `${origin}/api/payments/ipn` : '';
    const store = createSupabaseCreateStore();

    const result = await processCreatePayment({
      userId: auth.userId,
      body: req.body,
      store,
      nowEnv,
      ipnCallbackUrl,
    });

    return res.status(result.statusCode).json(result.body);
  } catch (err: any) {
    console.error('[Payments Create Exception]', err?.message || err);
    return res.status(500).json({
      ok: false,
      error: 'Unable to create payment invoice right now.',
    });
  }
}
