import { requireAdmin } from '../../_lib/auth.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { logAdminAudit } from '../../_lib/audit.js';
import { isSmtpConfigured, sendPaymentReceivedEmail } from '../../_lib/email.js';

export default async function handler(req: any, res: any) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  const supabase = getSupabaseAdmin();

  // GET: Fetch direct orders & payment orders (up to 300 recent for revenue aggregation)
  if (req.method === 'GET') {
    const [{ data: directOrders, error: directErr }, { data: gatewayOrders, error: gatewayErr }, { data: packages }] =
      await Promise.all([
        supabase
          .from('direct_orders')
          .select('*, users:user_id(username, email)')
          .order('created_at', { ascending: false })
          .limit(300),
        supabase
          .from('payment_orders')
          .select('*, users:user_id(username, email)')
          .order('created_at', { ascending: false })
          .limit(300),
        supabase.from('pricing_packages').select('id, name, type, price_usd'),
      ]);

    if (directErr) {
      return res.status(500).json({ ok: false, error: directErr.message });
    }
    if (gatewayErr) {
      return res.status(500).json({ ok: false, error: gatewayErr.message });
    }

    const pkgMap = new Map<string, any>();
    for (const p of packages || []) {
      pkgMap.set(String(p.id), p);
    }

    const enrichedDirect = (directOrders || []).map((o: any) => ({
      ...o,
      package_name: pkgMap.get(String(o.package_id))?.name || o.package_id,
    }));

    const enrichedGateway = (gatewayOrders || []).map((o: any) => ({
      ...o,
      package_name: pkgMap.get(String(o.package_id))?.name || o.package_type || 'Package',
    }));

    return res.json({
      ok: true,
      directOrders: enrichedDirect,
      gatewayOrders: enrichedGateway,
    });
  }

  // POST: Review actions on direct orders (approve, reject) or partially paid gateway orders (approve_gateway, mark_gateway_failed)
  if (req.method === 'POST') {
    const { action, orderId, paymentId, notes } = req.body || {};

    if (action === 'approve_gateway' || action === 'mark_gateway_failed') {
      const cleanPid = String(paymentId || '').trim();
      if (!cleanPid) {
        return res.status(400).json({ ok: false, error: 'paymentId is required.' });
      }

      const { data: gwOrder, error: gwErr } = await supabase
        .from('payment_orders')
        .select('*')
        .eq('payment_id', cleanPid)
        .maybeSingle();

      if (gwErr || !gwOrder) {
        return res.status(404).json({ ok: false, error: 'Gateway order not found.' });
      }

      if (gwOrder.processed_at) {
        return res.status(400).json({ ok: false, error: 'Gateway order was already fulfilled.' });
      }

      if (action === 'approve_gateway') {
        const { data: fulfillResult, error: fulfillErr } = await supabase.rpc('fulfill_order', {
          p_payment_id: cleanPid,
        });
        if (fulfillErr || !fulfillResult?.ok) {
          return res.status(500).json({
            ok: false,
            error: fulfillErr?.message || fulfillResult?.error || 'Could not fulfill gateway order.',
          });
        }
        await logAdminAudit(admin.userId, 'APPROVE_GATEWAY_ORDER', 'payment_orders', cleanPid, {
          notes: notes || 'Admin approved partially paid / pending gateway order',
        });
        if (!fulfillResult.already_processed && isSmtpConfigured()) {
          void (async () => {
            const { data: usr } = await supabase
              .from('users')
              .select('email, username')
              .eq('id', gwOrder.user_id)
              .maybeSingle();
            if (usr?.email) {
              await sendPaymentReceivedEmail({
                userId: gwOrder.user_id,
                email: usr.email,
                username: usr.username,
                orderId: gwOrder.order_id || cleanPid,
                packageName: gwOrder.package_type || 'Package',
                amountUsd: gwOrder.price_amount,
                benefitSummary: 'Credits or 30-day VIP access added to your account.',
              });
            }
          })().catch(() => {});
        }
        return res.json({
          ok: true,
          message: `Gateway payment ${cleanPid} verified and fulfilled.`,
        });
      }

      const { error: failErr } = await supabase
        .from('payment_orders')
        .update({ status: 'failed', updated_at: new Date().toISOString() })
        .eq('payment_id', cleanPid)
        .is('processed_at', null);

      if (failErr) {
        return res.status(500).json({ ok: false, error: failErr.message });
      }

      await logAdminAudit(admin.userId, 'MARK_GATEWAY_FAILED', 'payment_orders', cleanPid, {
        reason: notes || 'Marked failed by administrator',
      });

      return res.json({
        ok: true,
        message: `Gateway payment ${cleanPid} marked as failed.`,
      });
    }

    if (!orderId) {
      return res.status(400).json({ ok: false, error: 'Order ID is required.' });
    }

    const { data: order, error: fetchErr } = await supabase
      .from('direct_orders')
      .select('*')
      .eq('id', orderId)
      .maybeSingle();

    if (fetchErr || !order) {
      return res.status(404).json({ ok: false, error: 'Direct order record not found.' });
    }

    if (order.status !== 'PENDING') {
      return res.status(400).json({
        ok: false,
        error: `Order has already been reviewed (current status: ${order.status}).`,
      });
    }

    if (action === 'approve') {
      const { data: fulfillResult, error: fulfillErr } = await supabase.rpc('fulfill_direct_order', {
        p_order_id: String(order.id),
        p_admin_id: admin.userId,
        p_notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
      });

      if (fulfillErr) {
        return res.status(500).json({ ok: false, error: fulfillErr.message });
      }

      if (!fulfillResult?.ok) {
        return res.status(400).json({
          ok: false,
          error: fulfillResult?.error || 'Unable to fulfill direct order.',
        });
      }

      const { data: updatedOrder } = await supabase
        .from('direct_orders')
        .select('*')
        .eq('id', order.id)
        .maybeSingle();

      if (!fulfillResult.already_processed && isSmtpConfigured()) {
        void (async () => {
          const [{ data: usr }, { data: pkg }] = await Promise.all([
            supabase.from('users').select('email, username').eq('id', order.user_id).maybeSingle(),
            supabase
              .from('pricing_packages')
              .select('name, credits_amount, bonus_credits, type, duration_days')
              .eq('id', order.package_id)
              .maybeSingle(),
          ]);
          if (usr?.email) {
            const totalCredits = Number(pkg?.credits_amount || 0) + Number(pkg?.bonus_credits || 0);
            const summary =
              pkg?.type === 'VIP_30_DAY'
                ? `+${pkg?.duration_days || 30} days of VIP utility access`
                : pkg?.type === 'BUNDLE'
                ? `+${totalCredits} Scanner Credits and +${pkg?.duration_days || 30} days VIP`
                : `+${totalCredits} Scanner Credits`;
            await sendPaymentReceivedEmail({
              userId: order.user_id,
              email: usr.email,
              username: usr.username,
              orderId: `direct_${order.id}`,
              packageName: pkg?.name || 'Direct Wallet Order',
              amountUsd: order.amount,
              benefitSummary: summary,
            });
          }
        })().catch(() => {});
      }

      return res.json({
        ok: true,
        alreadyProcessed: Boolean(fulfillResult.already_processed),
        message: fulfillResult.already_processed
          ? 'Order was already processed previously.'
          : 'Order approved and benefits granted to user.',
        order: updatedOrder || order,
      });
    }

    if (action === 'reject') {
      const { data: updatedOrder, error: updateErr } = await supabase
        .from('direct_orders')
        .update({
          status: 'REJECTED',
          reviewer_notes: notes || 'Rejected by administrator',
          reviewed_at: new Date().toISOString(),
          reviewed_by: admin.userId,
        })
        .eq('id', orderId)
        .select()
        .single();

      if (updateErr) {
        return res.status(500).json({ ok: false, error: updateErr.message });
      }

      await logAdminAudit(
        admin.userId,
        'REJECT_DIRECT_ORDER',
        'direct_orders',
        String(orderId),
        { reason: notes }
      );

      return res.json({
        ok: true,
        message: 'Order status marked as rejected.',
        order: updatedOrder,
      });
    }

    return res.status(400).json({ ok: false, error: `Unsupported action: ${action}` });
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
}
