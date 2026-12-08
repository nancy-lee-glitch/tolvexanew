import * as Sentry from '@sentry/node';
import { getSupabaseAdmin } from './supabaseAdmin.js';

let sentryInitialized = false;

export function ensureApiSentryInit(): boolean {
  const dsn = (process.env.SENTRY_DSN || '').trim();
  if (!dsn) return false;
  if (!sentryInitialized) {
    Sentry.init({
      dsn,
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'production',
      tracesSampleRate: 0.1,
    });
    sentryInitialized = true;
  }
  return true;
}

export async function captureApiError(
  err: unknown,
  context: { source?: 'api' | 'cron'; route: string }
): Promise<void> {
  const message =
    err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown server error';

  try {
    if (ensureApiSentryInit()) {
      Sentry.captureException(err instanceof Error ? err : new Error(message), {
        tags: {
          source: context.source || 'api',
          route: context.route,
        },
      });
      await Sentry.flush(1500).catch(() => {});
    }
  } catch {
    // Do not throw inside error reporting
  }

  try {
    const supabase = getSupabaseAdmin();
    await supabase.from('error_events').insert({
      source: context.source || 'api',
      route: context.route.slice(0, 120),
      message: message.slice(0, 500),
    });
  } catch {
    // Non-blocking best-effort DB error counter
  }
}

export async function recordCronRun(
  jobName: string,
  status: 'OK' | 'ERROR',
  durationMs: number,
  details: Record<string, unknown> = {}
): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    await supabase.from('cron_runs').upsert(
      {
        job_name: jobName,
        last_run_at: new Date().toISOString(),
        status,
        duration_ms: Math.max(0, Math.round(durationMs)),
        details,
      },
      { onConflict: 'job_name' }
    );
  } catch {
    // Do not fail cron on telemetry insert error
  }
}
