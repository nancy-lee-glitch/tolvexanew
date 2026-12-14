import { requireAdmin } from '../../_lib/auth.js';
import {
  NOWPAYMENTS_TIMEOUT_MS,
  fetchWithTimeout,
  getNowPaymentsEnv,
} from '../../_lib/payments.js';

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const env = getNowPaymentsEnv();
  const apiKeyConfigured = Boolean(env.apiKey);
  const ipnSecretConfigured = Boolean(env.ipnSecret);

  const shouldPing = String(req?.query?.ping || '').toLowerCase() === 'true';
  let gatewayReachable: boolean | undefined;
  let gatewayMessage: string | undefined;

  if (shouldPing) {
    if (!apiKeyConfigured) {
      gatewayReachable = false;
      gatewayMessage = 'NOWPAYMENTS_API_KEY is not set in server environment variables.';
    } else {
      try {
        const upstreamRes = await fetchWithTimeout(
          `${env.baseUrl}/status`,
          {
            method: 'GET',
            headers: { 'x-api-key': env.apiKey },
          },
          NOWPAYMENTS_TIMEOUT_MS
        );
        const data: any = await upstreamRes.json().catch(() => null);
        if (upstreamRes.ok && data?.message === 'OK') {
          gatewayReachable = true;
          gatewayMessage = `NOWPayments ${env.isSandbox ? 'Sandbox' : 'Live'} API responded OK.`;
        } else {
          gatewayReachable = false;
          gatewayMessage = data?.message || `Provider returned HTTP ${upstreamRes.status}.`;
        }
      } catch (err: any) {
        gatewayReachable = false;
        gatewayMessage =
          err?.name === 'AbortError'
            ? 'Connection test timed out after 15 seconds.'
            : 'Unable to reach NOWPayments API.';
      }
    }
  }

  return res.status(200).json({
    ok: true,
    apiKeyConfigured,
    ipnSecretConfigured,
    sandbox: env.isSandbox,
    ...(shouldPing ? { gatewayReachable, gatewayMessage } : {}),
  });
}
