import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, CheckCircle2, XCircle, Activity, ShieldCheck, AlertTriangle } from 'lucide-react';
import { getAuthHeaders } from '../utils/siteConfigManager.ts';

interface AdminHealthPayload {
  ok: boolean;
  checkedAt: string;
  deriv: {
    ok: boolean;
    symbol: string;
    price: number | null;
    epoch?: number | null;
    latencyMs: number;
    error?: string | null;
  };
  supabase: {
    ok: boolean;
    latencyMs: number;
    error: string | null;
  };
  configFlags: {
    nowpaymentsApiKey: boolean;
    nowpaymentsIpnSecret: boolean;
    nowpaymentsSandbox: boolean;
    supabaseServiceRole: boolean;
    cronSecret: boolean;
    sentryDsn: boolean;
    sentryClientDsn: boolean;
    vapidPush: boolean;
    smtpConfigured: boolean;
    turnstileSecret: boolean;
    siteUrl?: boolean;
  };
  counts: {
    totalUsers: number;
    vipUsers: number;
    totalScans: number;
    scans24h: number;
    activeAlerts: number;
  };
  errors: {
    totalCount: number;
    last24hCount: number;
    recent: Array<{
      id: number;
      source: string;
      route: string;
      message: string;
      created_at: string;
    }>;
  };
  cronRuns: Array<{
    job_name: string;
    last_run_at: string;
    status: string;
    duration_ms: number | null;
    details: Record<string, unknown>;
  }>;
}

export function AdminHealthTab() {
  const [data, setData] = useState<AdminHealthPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/health', {
        method: 'GET',
        headers: getAuthHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        setError(json.error || `Health check failed (${res.status})`);
        return;
      }
      setData(json as AdminHealthPayload);
    } catch (err: any) {
      setError(err?.message || 'Network error running health probe.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHealth();
  }, [loadHealth]);

  const flagRows: Array<{ label: string; enabled: boolean }> = data
    ? [
        { label: 'Site URL (SITE_URL)', enabled: Boolean(data.configFlags.siteUrl) },
        { label: 'NOWPayments API Key', enabled: data.configFlags.nowpaymentsApiKey },
        { label: 'NOWPayments IPN Secret', enabled: data.configFlags.nowpaymentsIpnSecret },
        { label: 'Supabase Service Role', enabled: data.configFlags.supabaseServiceRole },
        { label: 'Turnstile Bot Secret', enabled: data.configFlags.turnstileSecret },
        { label: 'Vercel Cron Secret', enabled: data.configFlags.cronSecret },
        { label: 'Sentry API DSN', enabled: data.configFlags.sentryDsn },
        { label: 'Sentry Frontend DSN', enabled: data.configFlags.sentryClientDsn },
        { label: 'Supabase SMTP Provider', enabled: data.configFlags.smtpConfigured },
        { label: 'Web Push VAPID Keys', enabled: data.configFlags.vapidPush },
      ]
    : [];

  return (
    <div className="space-y-4 font-mono text-xs">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-white uppercase flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-400" aria-hidden="true" />
            <span>Production Health &amp; Telemetry</span>
          </h3>
          <p className="text-slate-400 font-sans text-xs mt-0.5">
            Live server-side Deriv tick probe, Supabase status, env key readiness booleans, cron history, and error telemetry.
          </p>
        </div>

        <button
          type="button"
          onClick={loadHealth}
          disabled={loading}
          className="min-h-[44px] px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-xl inline-flex items-center gap-2 disabled:opacity-50 transition cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{loading ? 'Probing...' : 'Run Live Check'}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="bg-rose-950/50 border border-rose-500/40 rounded-xl p-3 text-rose-200 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {data && (
        <>
          {/* Live Probes & Counts */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 uppercase text-[10px]">Deriv Live Tick</span>
                {data.deriv.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-400" aria-hidden="true" />
                )}
              </div>
              <div className="text-lg font-black text-white tabular-nums">
                {data.deriv.ok && data.deriv.price !== null ? data.deriv.price : 'Unreachable'}
              </div>
              <div className="text-[11px] text-slate-400">
                {data.deriv.symbol} • {data.deriv.latencyMs}ms
                {data.deriv.error ? ` • ${data.deriv.error}` : ''}
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 uppercase text-[10px]">Supabase Database</span>
                {data.supabase.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-400" aria-hidden="true" />
                )}
              </div>
              <div className="text-lg font-black text-white">
                {data.supabase.ok ? 'Connected' : 'Degraded'}
              </div>
              <div className="text-[11px] text-slate-400">
                Query latency: {data.supabase.latencyMs}ms
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1.5">
              <span className="text-slate-400 uppercase text-[10px] block">Accounts &amp; Scans</span>
              <div className="text-lg font-black text-emerald-400 tabular-nums">
                {data.counts.totalUsers} users • {data.counts.totalScans} scans
              </div>
              <div className="text-[11px] text-slate-400">
                {data.counts.vipUsers} active VIP • {data.counts.scans24h} scans (24h) • {data.counts.activeAlerts} alerts
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1.5">
              <span className="text-slate-400 uppercase text-[10px] block">Server Error Count</span>
              <div
                className={`text-lg font-black tabular-nums ${
                  data.errors.last24hCount > 0 ? 'text-amber-300' : 'text-emerald-400'
                }`}
              >
                {data.errors.last24hCount} in 24h
              </div>
              <div className="text-[11px] text-slate-400">
                {data.errors.totalCount} total recorded events
              </div>
            </div>
          </div>

          {/* Environment Secret Readiness Booleans (no raw values exposed) */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-white uppercase flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                <span>Server Environment Keys (Read-Only Booleans)</span>
              </h4>
              <span className="text-[11px] text-slate-400">
                Sandbox mode: {data.configFlags.nowpaymentsSandbox ? 'TRUE' : 'FALSE'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {flagRows.map((f) => (
                <div
                  key={f.label}
                  className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 flex items-center justify-between"
                >
                  <span className="text-slate-300">{f.label}</span>
                  <span
                    className={`px-2 py-0.5 rounded font-bold text-[10px] ${
                      f.enabled
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {f.enabled ? 'SET' : 'MISSING'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Last Cron Runs */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
            <h4 className="font-bold text-white uppercase">Recent Cron Runs</h4>
            {data.cronRuns.length === 0 ? (
              <p className="text-slate-400 font-sans text-xs">No scheduled cron runs recorded yet.</p>
            ) : (
              <div className="overflow-x-auto border border-slate-800 rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950 text-slate-400 uppercase text-[10px]">
                    <tr>
                      <th className="p-2.5">Job</th>
                      <th className="p-2.5">Status</th>
                      <th className="p-2.5">Last Run</th>
                      <th className="p-2.5">Duration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {data.cronRuns.map((c) => (
                      <tr key={c.job_name}>
                        <td className="p-2.5 text-white font-bold">{c.job_name}</td>
                        <td className="p-2.5">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              c.status === 'OK'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {c.status}
                          </span>
                        </td>
                        <td className="p-2.5 text-slate-300">
                          {new Date(c.last_run_at).toLocaleString()}
                        </td>
                        <td className="p-2.5 text-slate-400 tabular-nums">
                          {c.duration_ms !== null ? `${c.duration_ms}ms` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Recent Server Errors */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
            <h4 className="font-bold text-white uppercase">Recent Server Error Events</h4>
            {data.errors.recent.length === 0 ? (
              <p className="text-emerald-300 font-sans text-xs">No server error events recorded.</p>
            ) : (
              <div className="space-y-1.5">
                {data.errors.recent.map((errItem) => (
                  <div
                    key={errItem.id}
                    className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <span className="text-rose-300 font-bold">{errItem.route}</span>{' '}
                      <span className="text-slate-400">({errItem.source})</span>
                      <div className="text-slate-200 mt-0.5">{errItem.message}</div>
                    </div>
                    <span className="text-slate-400 text-[10px]">
                      {new Date(errItem.created_at).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
