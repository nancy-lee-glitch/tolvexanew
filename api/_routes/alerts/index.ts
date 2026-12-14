import { z } from 'zod';
import { authenticateRequest, type AuthContext } from '../../_lib/auth.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { getVapidConfig } from '../../_lib/alertsEngine.js';
import { captureApiError, ensureApiSentryInit } from '../../_lib/sentry.js';

ensureApiSentryInit();

const MAX_WATCHLIST_ASSETS = 10;

const UpsertAlertSchema = z
  .object({
    symbol: z.string().trim().min(2).max(32),
    assetName: z.string().trim().max(80).optional().default(''),
    targetPrice: z.number().finite().positive().nullable().optional().default(null),
    crossDirection: z.enum(['ABOVE', 'BELOW', 'BOTH']).optional().default('BOTH'),
    alertOnConditions: z.boolean().optional().default(true),
    alertOnNews: z.boolean().optional().default(true),
    isActive: z.boolean().optional().default(true),
    lastPrice: z.number().finite().positive().nullable().optional(),
    lastCondition: z.enum(['GOOD', 'CAUTION', 'NOT_ADVISED']).nullable().optional(),
  })
  .strict();

const PatchAlertSchema = z
  .object({
    action: z.enum(['mark_all_read', 'mark_read', 'toggle_active']),
    alertId: z.string().uuid().optional(),
    eventId: z.string().uuid().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export function createAlertsHandler(overrideDeps?: {
  authFn?: (req: any) => Promise<AuthContext | null>;
  getAdmin?: () => any;
}) {
  return async function handler(req: any, res: any) {
    const authFn = overrideDeps?.authFn ?? authenticateRequest;
    const auth = await authFn(req);
    if (!auth) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }

    const canManageAlerts = auth.isVip || auth.isAdmin;
    const vapidPublicKey = getVapidConfig()?.publicKey || (process.env.VITE_VAPID_PUBLIC_KEY || '').trim() || null;

    if (req.method !== 'GET' && !canManageAlerts) {
      return res.status(403).json({
        ok: false,
        code: 'VIP_REQUIRED',
        error: 'Watchlist alerts (up to 10 assets) are included with an active VIP pass.',
      });
    }

    const supabase = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();

    try {
    if (req.method === 'GET') {
      const [{ data: alerts, error: alertsErr }, { data: events, error: eventsErr }, { data: subs }] =
        await Promise.all([
          supabase
            .from('alerts')
            .select('*')
            .eq('user_id', auth.userId)
            .order('created_at', { ascending: true }),
          supabase
            .from('alert_events')
            .select('*')
            .eq('user_id', auth.userId)
            .order('created_at', { ascending: false })
            .limit(30),
          supabase
            .from('push_subscriptions')
            .select('id, endpoint, created_at')
            .eq('user_id', auth.userId),
        ]);

      if (alertsErr) {
        return res.status(500).json({ ok: false, error: alertsErr.message });
      }
      if (eventsErr) {
        return res.status(500).json({ ok: false, error: eventsErr.message });
      }

      return res.json({
        ok: true,
        isVip: canManageAlerts,
        maxAssets: MAX_WATCHLIST_ASSETS,
        vapidPublicKey,
        pushSubscribed: Boolean(subs && subs.length > 0),
        alerts: alerts || [],
        events: events || [],
      });
    }

    if (req.method === 'POST') {
      const check = UpsertAlertSchema.safeParse(req.body);
      if (!check.success) {
        return res.status(400).json({
          ok: false,
          error: check.error.issues[0]?.message || 'Invalid alert payload.',
        });
      }

      const payload = check.data;
      const cleanSymbol = payload.symbol.toUpperCase();

      const { data: existingRows, error: listErr } = await supabase
        .from('alerts')
        .select('id, symbol')
        .eq('user_id', auth.userId);

      if (listErr) {
        return res.status(500).json({ ok: false, error: listErr.message });
      }

      const existingMatch = (existingRows || []).find(
        (r: any) => String(r.symbol).toUpperCase() === cleanSymbol
      );

      if (!existingMatch && (existingRows || []).length >= MAX_WATCHLIST_ASSETS) {
        return res.status(400).json({
          ok: false,
          code: 'WATCHLIST_LIMIT',
          error: `Watchlist is full (${MAX_WATCHLIST_ASSETS} assets maximum). Remove an asset first.`,
        });
      }

      if (existingMatch) {
        const updateData: Record<string, any> = {
          asset_name: payload.assetName || cleanSymbol,
          target_price: payload.targetPrice,
          cross_direction: payload.crossDirection,
          alert_on_conditions: payload.alertOnConditions,
          alert_on_news: payload.alertOnNews,
          is_active: payload.isActive,
          updated_at: new Date().toISOString(),
        };
        if (payload.lastPrice !== undefined) updateData.last_price = payload.lastPrice;
        if (payload.lastCondition !== undefined) updateData.last_condition = payload.lastCondition;

        const { data: updated, error: upErr } = await supabase
          .from('alerts')
          .update(updateData)
          .eq('id', existingMatch.id)
          .eq('user_id', auth.userId)
          .select()
          .single();

        if (upErr) {
          return res.status(500).json({ ok: false, error: upErr.message });
        }
        return res.json({ ok: true, alert: updated });
      }

      const { data: inserted, error: inErr } = await supabase
        .from('alerts')
        .insert({
          user_id: auth.userId,
          symbol: cleanSymbol,
          asset_name: payload.assetName || cleanSymbol,
          target_price: payload.targetPrice,
          cross_direction: payload.crossDirection,
          last_price: payload.lastPrice ?? null,
          alert_on_conditions: payload.alertOnConditions,
          last_condition: payload.lastCondition ?? null,
          alert_on_news: payload.alertOnNews,
          is_active: payload.isActive,
        })
        .select()
        .single();

      if (inErr) {
        return res.status(400).json({ ok: false, error: inErr.message });
      }

      return res.json({ ok: true, alert: inserted });
    }

    if (req.method === 'PATCH') {
      const check = PatchAlertSchema.safeParse(req.body);
      if (!check.success) {
        return res.status(400).json({
          ok: false,
          error: check.error.issues[0]?.message || 'Invalid patch payload.',
        });
      }

      const nowIso = new Date().toISOString();
      const { action, alertId, eventId, isActive } = check.data;

      if (action === 'mark_all_read') {
        await Promise.all([
          supabase
            .from('alert_events')
            .update({ read_at: nowIso })
            .eq('user_id', auth.userId)
            .is('read_at', null),
          supabase.from('alerts').update({ unread: false }).eq('user_id', auth.userId),
        ]);
        return res.json({ ok: true });
      }

      if (action === 'mark_read' && eventId) {
        await supabase
          .from('alert_events')
          .update({ read_at: nowIso })
          .eq('id', eventId)
          .eq('user_id', auth.userId);
        return res.json({ ok: true });
      }

      if (action === 'toggle_active' && alertId && typeof isActive === 'boolean') {
        const { data: updated, error: togErr } = await supabase
          .from('alerts')
          .update({ is_active: isActive, updated_at: nowIso })
          .eq('id', alertId)
          .eq('user_id', auth.userId)
          .select()
          .single();

        if (togErr) {
          return res.status(500).json({ ok: false, error: togErr.message });
        }
        return res.json({ ok: true, alert: updated });
      }

      return res.status(400).json({ ok: false, error: 'Unsupported PATCH action.' });
    }

    if (req.method === 'DELETE') {
      const idParam = String(req.query?.id || req.body?.id || '').trim();
      const symbolParam = String(req.query?.symbol || req.body?.symbol || '').trim().toUpperCase();

      if (!idParam && !symbolParam) {
        return res.status(400).json({ ok: false, error: 'Alert id or symbol is required.' });
      }

      let delQuery = supabase.from('alerts').delete().eq('user_id', auth.userId);
      if (idParam) {
        delQuery = delQuery.eq('id', idParam);
      } else {
        delQuery = delQuery.eq('symbol', symbolParam);
      }

      const { error: delErr } = await delQuery;
      if (delErr) {
        return res.status(500).json({ ok: false, error: delErr.message });
      }
      return res.json({ ok: true });
    }

    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  } catch (err: any) {
    await captureApiError(err, { route: '/api/alerts' });
    return res.status(500).json({ ok: false, error: 'Watchlist alerts request failed.' });
  }
  };
}

export default createAlertsHandler();
