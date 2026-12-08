import * as Sentry from '@sentry/react';

let frontendSentryStarted = false;

export function initFrontendSentry(): boolean {
  if (typeof window === 'undefined') return false;
  const dsn = (import.meta.env?.VITE_SENTRY_DSN || '').trim();
  if (!dsn) return false;

  if (!frontendSentryStarted) {
    Sentry.init({
      dsn,
      environment: import.meta.env?.MODE || 'production',
      integrations: [Sentry.browserTracingIntegration()],
      tracesSampleRate: 0.1,
    });
    frontendSentryStarted = true;
  }
  return true;
}

export function captureFrontendException(
  error: unknown,
  context?: { componentStack?: string; panelName?: string }
): void {
  if (!frontendSentryStarted) return;
  try {
    Sentry.captureException(error instanceof Error ? error : new Error(String(error)), {
      extra: {
        panelName: context?.panelName,
        componentStack: context?.componentStack,
      },
    });
  } catch {
    // Non-blocking error telemetry
  }
}
