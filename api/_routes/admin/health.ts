import WebSocket from 'ws';
import { authenticateRequest, type AuthContext } from '../../_lib/auth.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { getNowPaymentsEnv } from '../../_lib/payments.js';
import { isSmtpConfigured } from '../../_lib/email.js';
import { getVapidConfig } from '../../_lib/alertsEngine.js';
import { captureApiError, ensureApiSentryInit } from '../../_lib/sentry.js';

ensureApiSentryInit();

const DERIV_PUBLIC_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';

async function probeDerivTick(symbol = 'frxEURUSD', timeoutMs = 6000): Promise<{
  ok: boolean;
  symbol: string;
  price: number | null;
  epoch: number | null;
  latencyMs: number;
  error?: string;
}> {
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;

    const finish = (resObj: {
      ok: boolean;
      price: number | null;
      epoch: number | null;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws && ws.readyState === WebSocket.OPEN) ws.close();
        else if (ws) ws.terminate();
      } catch {
        // ignore
      }
      resolve({
        ...resObj,
        symbol,
        latencyMs: Date.now() - started,
      });
    };

    const timer = setTimeout(() => {
      finish({ ok: false, price: null, epoch: null, error: 'Deriv WebSocket timeout' });
    }, timeoutMs);

    try {
      ws = new WebSocket(DERIV_PUBLIC_WS);
      ws.on('open', () => {
        ws?.send(JSON.stringify({ ticks: symbol, subscribe: 0 }));
      });
      ws.on('message', (raw) => {
        try {
          const parsed = JSON.parse(String(raw));
          if (parsed.error) {
            return finish({
              ok: false,
              price: null,
              epoch: null,
              error: parsed.error.message || 'Deriv tick error',
            });
          }
          if (parsed.tick && Number.isFinite(Number(parsed.tick.quote))) {
            return finish({
              ok: true,
              price: Number(parsed.tick.quote),
              epoch: Number(parsed.tick.epoch) || null,
            });
          }
        } catch {
          // wait
        }
      });
      ws.on('error', (err) => {
        finish({
          ok: false,
          price: null,
          epoch: null,
          error: err instanceof Error ? err.message : 'Deriv connection error',
        });
      });
    } catch (err: any) {
      finish({
        ok: false,
        price: null,
        epoch: null,
        error: err?.message || 'Unable to connect to Deriv',
      });
    }
  });
}

export function createAdminHealthHandler(overrideDeps?: {
  authFn?: (req: any) => Promise<AuthContext | null>;
  getAdmin?: () => any;
  probeDeriv?: (symbol?: string) => Promise<{
    ok: boolean;
    symbol: string;
    price?: number | null;
    quote?: number | null;
    epoch?: number | null;
    latencyMs: number;
    error?: string | null;
  }>;
}) {
  return async function handler(req: any, res: any) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    }

    const authFn = overrideDeps?.authFn ?? authenticateRequest;
    const auth = await authFn(req);
    if (!auth) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }
    if (!auth.isAdmin) {
      return res.status(403).json({ ok: false, error: 'Forbidden: Administrator role required.' });
    }

    try {
      const supabase = overrideDeps?.getAdmin ? overrideDeps.getAdmin() : getSupabaseAdmin();
      const dbStart = Date.now();
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

      const derivProbePromise = overrideDeps?.probeDeriv
        ? overrideDeps.probeDeriv('frxEURUSD').then((r) => ({
            ok: r.ok,
            symbol: r.symbol,
            price: r.price ?? r.quote ?? null,
            epoch: r.epoch ?? null,
            latencyMs: r.latencyMs,
            error: r.error ?? undefined,
          }))
        : probeDerivTick('frxEURUSD', 6000);

      const [
        derivProbe,
        dbHealthRes,
        totalUsersRes,
        vipUsersRes,
        totalSignalsRes,
        signals24hRes,
        activeAlertsRes,
        totalErrorsRes,
        errors24hRes,
        recentErrorsRes,
        cronRunsRes,
      ] = await Promise.all([
        derivProbePromise,
        supabase.from('app_settings').select('key', { head: true, count: 'exact' }),
        supabase.from('users').select('*', { head: true, count: 'exact' }),
        supabase.from('users').select('*', { head: true, count: 'exact' }).eq('is_vip', true),
        supabase.from('signals').select('*', { head: true, count: 'exact' }),
        supabase.from('signals').select('*', { head: true, count: 'exact' }).gte('created_at', since24h),
        supabase.from('alerts').select('*', { head: true, count: 'exact' }).eq('is_active', true),
        supabase.from('error_events').select('*', { head: true, count: 'exact' }),
        supabase.from('error_events').select('*', { head: true, count: 'exact' }).gte('created_at', since24h),
        supabase
          .from('error_events')
          .select('id, source, route, message, created_at')
          .order('created_at', { ascending: false })
          .limit(10),
        supabase.from('cron_runs').select('*').order('last_run_at', { ascending: false }),
      ]);

      const dbLatencyMs = Date.now() - dbStart;
      const nowEnv = getNowPaymentsEnv();
      const vapid = getVapidConfig();

      return res.status(200).json({
        ok: true,
        checkedAt: new Date().toISOString(),
        deriv: derivProbe,
        supabase: {
          ok: !dbHealthRes.error,
          latencyMs: dbLatencyMs,
          error: dbHealthRes.error?.message || null,
        },
        configFlags: {
          nowpaymentsApiKey: Boolean(nowEnv.apiKey),
          nowpaymentsIpnSecret: Boolean(nowEnv.ipnSecret),
          nowpaymentsSandbox: nowEnv.isSandbox,
          supabaseServiceRole: Boolean((process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()),
          cronSecret: Boolean((process.env.CRON_SECRET || '').trim()),
          sentryDsn: Boolean((process.env.SENTRY_DSN || '').trim()),
          sentryClientDsn: Boolean((process.env.VITE_SENTRY_DSN || '').trim()),
          vapidPush: Boolean(vapid),
          smtpConfigured: isSmtpConfigured(),
          turnstileSecret: Boolean((process.env.TURNSTILE_SECRET_KEY || '').trim()),
          siteUrl: Boolean((process.env.SITE_URL || '').trim()),
        },
        counts: {
          totalUsers: totalUsersRes.count ?? 0,
          vipUsers: vipUsersRes.count ?? 0,
          totalScans: totalSignalsRes.count ?? 0,
          scans24h: signals24hRes.count ?? 0,
          activeAlerts: activeAlertsRes.count ?? 0,
        },
        errors: {
          totalCount: totalErrorsRes.count ?? 0,
          last24hCount: errors24hRes.count ?? 0,
          recent: recentErrorsRes.data || [],
        },
        cronRuns: cronRunsRes.data || [],
      });
    } catch (err: any) {
      await captureApiError(err, { route: '/api/admin/health' });
      return res.status(500).json({ ok: false, error: 'Failed to collect system health telemetry.' });
    }
  };
}

export default createAdminHealthHandler();
