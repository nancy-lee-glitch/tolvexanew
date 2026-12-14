import {
  createSupabaseIpnStore,
  getNowPaymentsEnv,
  processIpnWebhook,
  readRawBody,
} from '../../_lib/payments.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  let rawBody = '';
  try {
    rawBody = await readRawBody(req);
  } catch (err: any) {
    const tooLarge = err?.message === 'PAYLOAD_TOO_LARGE';
    return res.status(tooLarge ? 413 : 400).json({
      ok: false,
      error: tooLarge ? 'Webhook payload too large.' : 'Unable to read request body.',
    });
  }

  if (!rawBody) {
    return res.status(400).json({ ok: false, error: 'Empty webhook payload.' });
  }

  const sigHeader =
    req?.headers?.['x-nowpayments-sig'] || req?.headers?.['X-Nowpayments-Sig'];
  const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;

  try {
    const nowEnv = getNowPaymentsEnv();
    const store = createSupabaseIpnStore();
    const result = await processIpnWebhook({
      rawBody,
      signatureHeader: signature,
      ipnSecret: nowEnv.ipnSecret,
      store,
    });
    return res.status(result.statusCode).json(result.body);
  } catch (err: any) {
    console.error('[Payments IPN Exception]', err?.message || err);
    return res.status(500).json({
      ok: false,
      error: 'Webhook processing error.',
    });
  }
}
