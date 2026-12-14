import { getSupabaseAdmin } from '../_lib/supabaseAdmin.js';
import { captureApiError, ensureApiSentryInit } from '../_lib/sentry.js';

ensureApiSentryInit();

export function createHealthHandler(overrideDeps?: {
  checkDb?: () => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
}) {
  return async function handler(req: any, res: any) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    const started = Date.now();
    try {
      if (overrideDeps?.checkDb) {
        const probe = await overrideDeps.checkDb();
        if (!probe.ok) {
          return res.status(503).json({
            ok: false,
            status: 'degraded',
            supabase: { ok: false, latencyMs: probe.latencyMs },
            timestamp: new Date().toISOString(),
          });
        }
        return res.status(200).json({
          ok: true,
          status: 'ok',
          supabase: { ok: true, latencyMs: probe.latencyMs },
          timestamp: new Date().toISOString(),
        });
      }

      const supabase = getSupabaseAdmin();
      const { error } = await supabase
        .from('app_settings')
        .select('key', { head: true, count: 'exact' });

      const latencyMs = Date.now() - started;

      if (error) {
        await captureApiError(new Error(error.message), { route: '/api/health' });
        return res.status(503).json({
          ok: false,
          status: 'degraded',
          supabase: { ok: false, latencyMs },
          timestamp: new Date().toISOString(),
        });
      }

      return res.status(200).json({
        ok: true,
        status: 'ok',
        supabase: { ok: true, latencyMs },
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      const latencyMs = Date.now() - started;
      await captureApiError(err, { route: '/api/health' });
      return res.status(503).json({
        ok: false,
        status: 'error',
        supabase: { ok: false, latencyMs },
        timestamp: new Date().toISOString(),
      });
    }
  };
}

export default createHealthHandler();
