import { z } from 'zod';
import { authenticateRequest, type AuthContext } from '../../_lib/auth.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { captureApiError } from '../../_lib/sentry.js';
import { getVapidConfig } from '../../_lib/alertsEngine.js';

const SubscribeBodySchema = z.object({
  endpoint: z.string().url().max(1500),
  keys: z.object({
    p256dh: z.string().min(8).max(512),
    auth: z.string().min(8).max(512),
  }),
  userAgent: z.string().max(240).optional(),
});

const DeleteBodySchema = z.object({
  endpoint: z.string().url().max(1500).optional(),
  all: z.boolean().optional(),
});

function isSafePushEndpoint(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && !parsed.hostname.endsWith('.local');
  } catch {
    return false;
  }
}

export function createPushSubscribeHandler(overrideDeps?: {
  authFn?: (req: any) => Promise<AuthContext | null>;
  getAdmin?: () => any;
}) {
  return async function handler(req: any, res: any) {
    try {
      const authFn = overrideDeps?.authFn ?? authenticateRequest;
      const auth = await authFn(req);
      if (!auth) {
        return res.status(401).json({ ok: false, error: 'Sign in required.' });
      }

      const supabase = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();
      const vapid = getVapidConfig();

      if (req.method === 'GET') {
        const { data, error } = await supabase
          .from('push_subscriptions')
          .select('id, endpoint, created_at')
          .eq('user_id', auth.userId)
          .order('created_at', { ascending: false });

        if (error) {
          return res.status(500).json({ ok: false, error: error.message });
        }

        return res.status(200).json({
          ok: true,
          pushConfigured: Boolean(vapid),
          vapidPublicKey: vapid?.publicKey || (process.env.VITE_VAPID_PUBLIC_KEY || '').trim() || null,
          subscriptions: data || [],
        });
      }

      if (req.method === 'POST') {
        const parsed = SubscribeBodySchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            ok: false,
            error: parsed.error.issues[0]?.message || 'Invalid push subscription payload.',
          });
        }

        if (!isSafePushEndpoint(parsed.data.endpoint)) {
          return res.status(400).json({
            ok: false,
            error: 'Push subscription endpoint must use HTTPS.',
          });
        }

        const { data, error } = await supabase
          .from('push_subscriptions')
          .upsert(
            {
              user_id: auth.userId,
              endpoint: parsed.data.endpoint,
              p256dh: parsed.data.keys.p256dh,
              auth_secret: parsed.data.keys.auth,
              user_agent:
                parsed.data.userAgent ||
                String(req.headers?.['user-agent'] || '').slice(0, 240) ||
                null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'endpoint' }
          )
          .select('id, endpoint, created_at')
          .single();

        if (error) {
          return res.status(500).json({ ok: false, error: error.message });
        }

        return res.status(201).json({
          ok: true,
          subscription: data,
          pushConfigured: Boolean(vapid),
        });
      }

      if (req.method === 'DELETE') {
        const parsed = DeleteBodySchema.safeParse(req.body || {});
        if (!parsed.success) {
          return res.status(400).json({ ok: false, error: 'Invalid delete request.' });
        }

        const endpointQuery = req.query?.endpoint ? String(req.query.endpoint).trim() : '';
        const targetEndpoint = parsed.data.endpoint || endpointQuery;

        if (parsed.data.all || String(req.query?.all || '') === 'true') {
          const { error } = await supabase
            .from('push_subscriptions')
            .delete()
            .eq('user_id', auth.userId);
          if (error) return res.status(500).json({ ok: false, error: error.message });
          return res.status(200).json({ ok: true, cleared: true });
        }

        if (!targetEndpoint) {
          return res.status(400).json({ ok: false, error: 'endpoint or all=true is required.' });
        }

        const { error } = await supabase
          .from('push_subscriptions')
          .delete()
          .eq('user_id', auth.userId)
          .eq('endpoint', targetEndpoint);

        if (error) return res.status(500).json({ ok: false, error: error.message });
        return res.status(200).json({ ok: true });
      }

      res.setHeader('Allow', 'GET, POST, DELETE');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    } catch (err: any) {
      await captureApiError(err, { source: 'api', route: '/api/push/subscribe' });
      return res.status(500).json({ ok: false, error: 'Could not update push subscription.' });
    }
  };
}

export default createPushSubscribeHandler();
