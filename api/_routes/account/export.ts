import { authenticateRequest, type AuthContext } from '../../_lib/auth.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import { captureApiError } from '../../_lib/sentry.js';

export function createAccountExportHandler(overrideDeps?: {
  authFn?: (req: any) => Promise<AuthContext | null>;
  rateLimitFn?: (key: string, max: number, windowSec: number, failClosed: boolean) => Promise<{ allowed: boolean; error?: string }>;
  getAdmin?: () => any;
}) {
  return async function handler(req: any, res: any) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    try {
      const authFn = overrideDeps?.authFn ?? authenticateRequest;
      const auth = await authFn(req);
      if (!auth) {
        return res.status(401).json({ ok: false, error: 'Sign in required to export your data.' });
      }

      const rlFn = overrideDeps?.rateLimitFn ?? checkRateLimit;
      const rl = await rlFn(`account:export:${auth.userId}`, 6, 300, true);
      if (!rl.allowed) {
        return res.status(429).json({
          ok: false,
          error: rl.error || 'Please wait before requesting another data export.',
        });
      }

      const supabase = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();

      const [
        { data: profile, error: profErr },
        { data: journal },
        { data: ledger },
        { data: paymentOrders },
        { data: directOrders },
        { data: signals },
        { data: alerts },
        { data: alertEvents },
      ] = await Promise.all([
        supabase
          .from('users')
          .select(
            'id, username, email, role, credits, is_vip, vip_expires_at, trading_profile, lessons_read, created_at'
          )
          .eq('id', auth.userId)
          .maybeSingle(),
        supabase
          .from('journal_entries')
          .select('*')
          .eq('user_id', auth.userId)
          .order('created_at', { ascending: false })
          .limit(2000),
        supabase
          .from('credit_ledger')
          .select('id, delta, balance_after, reason, meta, created_at')
          .eq('user_id', auth.userId)
          .order('created_at', { ascending: false })
          .limit(2000),
        supabase
          .from('payment_orders')
          .select(
            'id, payment_id, order_id, package_id, package_type, price_amount, price_currency, pay_amount, pay_currency, status, processed_at, created_at'
          )
          .eq('user_id', auth.userId)
          .order('created_at', { ascending: false })
          .limit(500),
        supabase
          .from('direct_orders')
          .select('id, package_id, amount, tx_hash, status, created_at, reviewed_at')
          .eq('user_id', auth.userId)
          .order('created_at', { ascending: false })
          .limit(500),
        supabase
          .from('signals')
          .select(
            'id, asset, timeframe, direction, entry_price, stop_loss, take_profit_1, take_profit_2, profile, expiry, strength, outcome, settlement_price, settled_at, created_at'
          )
          .eq('user_id', auth.userId)
          .order('created_at', { ascending: false })
          .limit(2000),
        supabase
          .from('alerts')
          .select(
            'id, symbol, asset_name, target_price, cross_direction, alert_on_conditions, alert_on_news, is_active, created_at, updated_at'
          )
          .eq('user_id', auth.userId)
          .order('created_at', { ascending: false }),
        supabase
          .from('alert_events')
          .select('id, alert_id, symbol, event_type, title, message, read_at, created_at')
          .eq('user_id', auth.userId)
          .order('created_at', { ascending: false })
          .limit(500),
      ]);

      if (profErr || !profile) {
        return res.status(404).json({ ok: false, error: 'Account profile not found.' });
      }

      const payload = {
        ok: true,
        schemaVersion: '1.0',
        exportedAt: new Date().toISOString(),
        profile,
        journal: journal || [],
        ledger: ledger || [],
        paymentOrders: paymentOrders || [],
        directOrders: directOrders || [],
        signals: signals || [],
        alerts: alerts || [],
        alertEvents: alertEvents || [],
      };

      if (String(req.query?.download || '') === '1') {
        const stamp = new Date().toISOString().slice(0, 10);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="tickvere-account-export-${stamp}.json"`
        );
      }

      return res.status(200).json(payload);
    } catch (err: any) {
      await captureApiError(err, { source: 'api', route: '/api/account/export' });
      return res.status(500).json({ ok: false, error: 'Failed to export account data.' });
    }
  };
}

export default createAccountExportHandler();
