import { authenticateRequest } from '../../_lib/auth.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const auth = await authenticateRequest(req);
  if (!auth || !auth.userId) {
    return res.status(401).json({
      ok: false,
      error: 'Please sign in to view your credits and billing history.',
    });
  }

  const rateCheck = await checkRateLimit(`billing:${auth.userId}`, 60, 60, true);
  if (!rateCheck.allowed) {
    return res.status(429).json({
      ok: false,
      error: 'Too many requests. Please wait a moment and try again.',
    });
  }

  try {
    const supabase = getSupabaseAdmin();

    const [userRes, ledgerRes, gatewayRes, directRes, pkgsRes, settingsRes] = await Promise.all([
      supabase
        .from('users')
        .select('id, username, email, role, credits, is_vip, vip_expires_at')
        .eq('id', auth.userId)
        .maybeSingle(),
      supabase
        .from('credit_ledger')
        .select('id, delta, reason, ref_id, balance_after, created_at')
        .eq('user_id', auth.userId)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from('payment_orders')
        .select(
          'id, payment_id, order_id, package_id, package_type, price_amount, price_currency, pay_address, pay_amount, pay_currency, status, processed_at, created_at, updated_at'
        )
        .eq('user_id', auth.userId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('direct_orders')
        .select(
          'id, package_id, amount, tx_hash, proof_url, reviewer_notes, status, reviewed_at, processed_at, created_at'
        )
        .eq('user_id', auth.userId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('pricing_packages')
        .select('id, name, type, credits_amount, bonus_credits, price_usd, duration_days'),
      supabase
        .from('app_settings')
        .select('key, value')
        .in('key', ['credit_costs', 'scanner_limits']),
    ]);

    if (userRes.error || !userRes.data) {
      return res.status(404).json({ ok: false, error: 'Account record not found.' });
    }

    const dbUser = userRes.data;
    const nowMs = Date.now();
    const vipExpMs = dbUser.vip_expires_at ? Date.parse(dbUser.vip_expires_at) : 0;
    const isVipActive = Boolean(dbUser.is_vip) && (!dbUser.vip_expires_at || vipExpMs > nowMs);
    const totalSecondsLeft =
      isVipActive && dbUser.vip_expires_at ? Math.max(0, Math.floor((vipExpMs - nowMs) / 1000)) : 0;

    const pkgById = new Map<string, any>();
    for (const pkg of pkgsRes.data || []) {
      pkgById.set(String(pkg.id), pkg);
    }

    const settingsMap: Record<string, any> = {};
    for (const row of settingsRes.data || []) {
      settingsMap[row.key] = row.value;
    }

    const paymentOrders = (gatewayRes.data || []).map((ord: any) => {
      const pkg = ord.package_id != null ? pkgById.get(String(ord.package_id)) : null;
      return {
        ...ord,
        package_name: pkg?.name || ord.package_type || 'Package',
      };
    });

    const directOrders = (directRes.data || []).map((ord: any) => {
      const pkg = ord.package_id != null ? pkgById.get(String(ord.package_id)) : null;
      return {
        ...ord,
        package_name: pkg?.name || ord.package_id || 'Package',
      };
    });

    return res.status(200).json({
      ok: true,
      profile: {
        id: dbUser.id,
        username: dbUser.username,
        email: dbUser.email,
        credits: Number(dbUser.credits) || 0,
        isVip: isVipActive,
        vipExpiresAt: dbUser.vip_expires_at || null,
        vipDaysLeft: Math.floor(totalSecondsLeft / 86400),
        vipHoursLeft: Math.floor((totalSecondsLeft % 86400) / 3600),
      },
      creditCosts: settingsMap.credit_costs || { binary: 1, mt5: 2 },
      scannerLimits: settingsMap.scanner_limits || null,
      ledger: ledgerRes.data || [],
      paymentOrders,
      directOrders,
    });
  } catch (err: any) {
    console.error('[Billing Fetch Exception]', err?.message || err);
    return res.status(500).json({
      ok: false,
      error: 'Unable to load credits and billing history right now.',
    });
  }
}
