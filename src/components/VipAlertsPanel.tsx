import React, { useState, useEffect, useCallback } from 'react';
import { Bell, BellOff, Plus, Trash2, Check, RefreshCw, AlertTriangle } from 'lucide-react';
import type { AssetConfig, UserProfile } from '../types.ts';
import { ASSETS } from './LiveTicker.tsx';
import { getAuthHeaders } from '../utils/siteConfigManager.ts';

export interface WatchAlertRuleItem {
  id: string;
  symbol: string;
  asset_name: string;
  target_price: number | null;
  cross_direction: 'ABOVE' | 'BELOW' | 'BOTH';
  alert_on_conditions: boolean;
  alert_on_news: boolean;
  last_condition: string | null;
  last_price: number | null;
  is_active: boolean;
  updated_at?: string;
}

export interface WatchAlertEventItem {
  id: string;
  alert_id: string | null;
  symbol: string;
  event_type: 'PRICE_CROSS' | 'CONDITION_GOOD' | 'CONDITION_NOT_ADVISED' | 'HIGH_IMPACT_EVENT';
  title: string;
  message: string;
  read_at: string | null;
  created_at: string;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

interface VipAlertsPanelProps {
  user: UserProfile | null;
  isVIP: boolean;
  activeAsset: AssetConfig;
  currentPrice: number | null;
  onSelectAsset?: (asset: AssetConfig) => void;
  onOpenPricing?: () => void;
  onOpenAuth?: (mode: 'login' | 'register') => void;
  onUnreadCountChange?: (count: number) => void;
}

export function VipAlertsPanel({
  user,
  isVIP,
  activeAsset,
  currentPrice,
  onSelectAsset,
  onOpenPricing,
  onOpenAuth,
  onUnreadCountChange,
}: VipAlertsPanelProps) {
  const [rules, setRules] = useState<WatchAlertRuleItem[]>([]);
  const [events, setEvents] = useState<WatchAlertEventItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Add / edit form
  const [selectedSymbol, setSelectedSymbol] = useState<string>(activeAsset.symbol);
  const [targetPrice, setTargetPrice] = useState<string>('');
  const [crossDirection, setCrossDirection] = useState<'BOTH' | 'ABOVE' | 'BELOW'>('BOTH');
  const [alertOnConditions, setAlertOnConditions] = useState(true);
  const [alertOnNews, setAlertOnNews] = useState(true);

  // Web Push permission & state (strictly user-action initiated)
  const [vapidPublicKey, setVapidPublicKey] = useState<string>(
    () => (import.meta.env.VITE_VAPID_PUBLIC_KEY || '').trim()
  );
  const [pushSupported] = useState<boolean>(
    () =>
      typeof window !== 'undefined' &&
      'Notification' in window &&
      'serviceWorker' in navigator &&
      'PushManager' in window
  );
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushPermission, setPushPermission] = useState<NotificationPermission>(
    () => (typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default')
  );
  const [pushBusy, setPushBusy] = useState(false);

  const canUseAlerts = Boolean(user && (isVIP || user.role === 'ADMIN'));

  useEffect(() => {
    setSelectedSymbol(activeAsset.symbol);
  }, [activeAsset.symbol]);

  const loadAlerts = useCallback(async () => {
    if (!canUseAlerts) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/alerts', {
        method: 'GET',
        headers: getAuthHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        const nextRules: WatchAlertRuleItem[] = Array.isArray(json.alerts)
          ? json.alerts
          : Array.isArray(json.rules)
          ? json.rules
          : [];
        const nextEvents: WatchAlertEventItem[] = Array.isArray(json.events) ? json.events : [];
        setRules(nextRules);
        setEvents(nextEvents);
        if (json.vapidPublicKey && !vapidPublicKey) {
          setVapidPublicKey(String(json.vapidPublicKey));
        }
        onUnreadCountChange?.(nextEvents.filter((e) => !e.read_at).length);
      } else if (res.status !== 403) {
        setErrorMsg(json.error || 'Could not load watchlist alerts.');
      }
    } catch {
      setErrorMsg('Network error loading watchlist alerts.');
    } finally {
      setLoading(false);
    }
  }, [canUseAlerts, vapidPublicKey, onUnreadCountChange]);

  const checkExistingPushSubscription = useCallback(async () => {
    if (!pushSupported || !canUseAlerts) return;
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      setPushSubscribed(Boolean(existing));
      setPushPermission(Notification.permission);
    } catch {
      // ignore unavailable SW state
    }
  }, [pushSupported, canUseAlerts]);

  useEffect(() => {
    loadAlerts();
    checkExistingPushSubscription();
  }, [loadAlerts, checkExistingPushSubscription]);

  const handleEnablePushNotifications = async () => {
    if (!pushSupported) {
      setErrorMsg('Browser push notifications are not supported in this browser.');
      return;
    }
    setPushBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      // Request permission strictly inside explicit user click handler
      const permission = await Notification.requestPermission();
      setPushPermission(permission);
      if (permission !== 'granted') {
        setErrorMsg(
          permission === 'denied'
            ? 'Notification permission was denied in your browser settings.'
            : 'Notification permission was dismissed.'
        );
        return;
      }

      if (!vapidPublicKey) {
        setStatusMsg('Browser permission granted. Server Web Push key is not yet configured.');
        return;
      }

      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
        });
      }

      const rawSub = sub.toJSON();
      if (!rawSub.endpoint || !rawSub.keys?.p256dh || !rawSub.keys?.auth) {
        setErrorMsg('Could not read push subscription keys from browser.');
        return;
      }

      const saveRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          endpoint: rawSub.endpoint,
          keys: {
            p256dh: rawSub.keys.p256dh,
            auth: rawSub.keys.auth,
          },
        }),
      });
      const saveJson = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok || !saveJson.ok) {
        setErrorMsg(saveJson.error || 'Could not save push subscription to server.');
        return;
      }

      setPushSubscribed(true);
      setStatusMsg('Push notifications enabled for your VIP watchlist.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not enable browser push alerts.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePushNotifications = async () => {
    setPushBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const endpoint = existing?.endpoint;
      if (existing) {
        await existing.unsubscribe().catch(() => {});
      }
      await fetch('/api/push/subscribe', {
        method: 'DELETE',
        headers: getAuthHeaders(),
        body: JSON.stringify(endpoint ? { endpoint } : { all: true }),
      });
      setPushSubscribed(false);
      setStatusMsg('Push notifications turned off for this device.');
    } catch {
      setErrorMsg('Failed to disable push notifications.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleAddOrUpdateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUseAlerts) return;
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);

    const matchedAsset = ASSETS.find((a) => a.symbol === selectedSymbol) || activeAsset;
    const trimmedPrice = targetPrice.trim();
    const numericPrice = trimmedPrice === '' ? null : Number(trimmedPrice);
    if (trimmedPrice !== '' && (!Number.isFinite(numericPrice) || numericPrice! <= 0)) {
      setErrorMsg('Target price must be a positive number.');
      setSaving(false);
      return;
    }

    try {
      const res = await fetch('/api/alerts', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          symbol: matchedAsset.symbol,
          assetName: matchedAsset.name,
          targetPrice: numericPrice,
          crossDirection,
          alertOnConditions,
          alertOnNews,
          lastPrice:
            matchedAsset.symbol === activeAsset.symbol && Number.isFinite(currentPrice)
              ? currentPrice
              : null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || 'Could not save alert rule.');
        return;
      }
      setTargetPrice('');
      setStatusMsg(`Watch alert saved for ${matchedAsset.name}.`);
      await loadAlerts();
    } catch {
      setErrorMsg('Network error saving watch alert.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRule = async (id: string) => {
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/alerts?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setRules((prev) => prev.filter((r) => r.id !== id));
      } else {
        setErrorMsg(json.error || 'Failed to delete alert rule.');
      }
    } catch {
      setErrorMsg('Network error deleting alert rule.');
    }
  };

  const handleEvaluateNow = async () => {
    if (!canUseAlerts) return;
    setEvaluating(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/alerts/evaluate', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        setErrorMsg(json.error || 'Could not check alerts right now.');
        return;
      }
      setStatusMsg(
        json.triggered > 0
          ? `${json.triggered} alert condition${json.triggered === 1 ? '' : 's'} triggered.`
          : `Checked ${json.checked || 0} watched asset${json.checked === 1 ? '' : 's'} — no new triggers.`
      );
      await loadAlerts();
    } catch {
      setErrorMsg('Network error checking watchlist alerts.');
    } finally {
      setEvaluating(false);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      const res = await fetch('/api/alerts', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'mark_all_read' }),
      });
      if (res.ok) {
        const nowIso = new Date().toISOString();
        setEvents((prev) => prev.map((ev) => (ev.read_at ? ev : { ...ev, read_at: nowIso })));
        onUnreadCountChange?.(0);
      }
    } catch {
      // ignore
    }
  };

  const unreadEvents = events.filter((e) => !e.read_at);

  if (!user) {
    return (
      <section
        aria-label="Watchlist and Alerts"
        className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bell className="w-5 h-5 text-amber-300" aria-hidden="true" />
            <h3 className="text-base font-bold text-white">Watchlist &amp; Alerts (VIP)</h3>
          </div>
          <span className="text-xs font-mono text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-lg">
            Up to 10 assets
          </span>
        </div>
        <p className="text-sm text-slate-300 leading-relaxed">
          Track up to 10 assets with alerts for price crossings, market conditions shifting to Good or Not advised, and high-impact news within 30 minutes.
        </p>
        <button
          type="button"
          onClick={() => onOpenAuth?.('login')}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm transition cursor-pointer"
        >
          Sign in to access VIP alerts
        </button>
      </section>
    );
  }

  if (!canUseAlerts) {
    return (
      <section
        aria-label="Watchlist and Alerts"
        className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bell className="w-5 h-5 text-amber-300" aria-hidden="true" />
            <h3 className="text-base font-bold text-white">Watchlist &amp; Alerts (VIP)</h3>
          </div>
          <span className="text-xs font-mono text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-lg">
            VIP Feature
          </span>
        </div>
        <p className="text-sm text-slate-300 leading-relaxed">
          Save a 10-asset watchlist and receive in-app and browser push notifications when price crosses a level, conditions change to Good or Not advised, or a high-impact event is within 30 minutes.
        </p>
        <button
          type="button"
          onClick={onOpenPricing}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm transition cursor-pointer"
        >
          View VIP Utility Plans
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label="VIP Watchlist and Alerts"
      className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4"
    >
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Bell className="w-5 h-5 text-emerald-400" aria-hidden="true" />
            <h3 className="text-base font-bold text-white">VIP Watchlist &amp; Alerts</h3>
            <span className="text-xs font-mono px-2 py-0.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 tabular-nums">
              {rules.length}/10 assets
            </span>
          </div>
          <p className="text-sm text-slate-400 mt-0.5">
            Alerts on price crosses, Good/Not advised shifts, and high-impact news (&le; 30m).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleEvaluateNow}
            disabled={evaluating || rules.length === 0}
            className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-mono font-bold inline-flex items-center gap-1.5 disabled:opacity-50 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${evaluating ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{evaluating ? 'Checking...' : 'Check Now'}</span>
          </button>

          {pushSupported && (
            pushSubscribed ? (
              <button
                type="button"
                onClick={handleDisablePushNotifications}
                disabled={pushBusy}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-emerald-500/40 text-emerald-300 text-xs font-mono font-bold inline-flex items-center gap-1.5 disabled:opacity-50 transition cursor-pointer"
              >
                <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Push Active (Turn Off)</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="enable-push-alerts-btn"
                onClick={handleEnablePushNotifications}
                disabled={pushBusy || pushPermission === 'denied'}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-mono font-bold inline-flex items-center gap-1.5 disabled:opacity-50 transition cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {pushPermission === 'denied'
                    ? 'Push Blocked in Browser'
                    : pushBusy
                    ? 'Enabling...'
                    : 'Enable Browser Push Alerts'}
                </span>
              </button>
            )
          )}
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-3.5 py-2.5 text-sm text-rose-200 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-3.5 py-2.5 text-sm text-emerald-200">
          {statusMsg}
        </div>
      )}

      {/* Triggered In-App Alert Feed */}
      {events.length > 0 && (
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-mono font-bold uppercase tracking-wider text-amber-300">
              Recent Alert Triggers ({unreadEvents.length} unread)
            </span>
            {unreadEvents.length > 0 && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                className="text-xs font-mono text-emerald-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Mark all read</span>
              </button>
            )}
          </div>
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {events.slice(0, 8).map((ev) => (
              <div
                key={ev.id}
                className={`rounded-lg px-3 py-2 border text-sm ${
                  ev.read_at
                    ? 'bg-slate-900/50 border-slate-800/80 text-slate-300'
                    : 'bg-amber-950/30 border-amber-500/40 text-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">{ev.title}</span>
                  <span className="text-xs font-mono text-slate-400">
                    {new Date(ev.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <p className="text-sm text-slate-300 mt-0.5">{ev.message}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add / Update Watchlist Rule Form */}
      <form
        onSubmit={handleAddOrUpdateRule}
        className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-3"
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div>
            <label htmlFor="vip-alert-asset" className="block text-xs font-mono text-slate-300 mb-1">
              Asset
            </label>
            <select
              id="vip-alert-asset"
              value={selectedSymbol}
              onChange={(e) => setSelectedSymbol(e.target.value)}
              className="w-full min-h-[44px] bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            >
              {ASSETS.map((a) => (
                <option key={a.symbol} value={a.symbol}>
                  {a.name} ({a.category})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="vip-alert-price" className="block text-xs font-mono text-slate-300 mb-1">
              Target Price (optional)
            </label>
            <input
              id="vip-alert-price"
              type="number"
              step="any"
              value={targetPrice}
              onChange={(e) => setTargetPrice(e.target.value)}
              placeholder={currentPrice ? String(currentPrice) : 'e.g. 1.0900'}
              className="w-full min-h-[44px] bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white font-mono tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="vip-alert-dir" className="block text-xs font-mono text-slate-300 mb-1">
              Cross Direction
            </label>
            <select
              id="vip-alert-dir"
              value={crossDirection}
              onChange={(e) => setCrossDirection(e.target.value as 'BOTH' | 'ABOVE' | 'BELOW')}
              className="w-full min-h-[44px] bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            >
              <option value="BOTH">Either direction</option>
              <option value="ABOVE">Crosses above</option>
              <option value="BELOW">Crosses below</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-4 text-sm text-slate-200">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={alertOnConditions}
                onChange={(e) => setAlertOnConditions(e.target.checked)}
                className="w-4 h-4 rounded border-slate-600 bg-slate-900 text-emerald-500"
              />
              <span>Conditions (Good / Not advised)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={alertOnNews}
                onChange={(e) => setAlertOnNews(e.target.checked)}
                className="w-4 h-4 rounded border-slate-600 bg-slate-900 text-emerald-500"
              />
              <span>High-impact event (&le; 30m)</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm inline-flex items-center gap-1.5 disabled:opacity-50 transition cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>{saving ? 'Saving...' : 'Save Watch Alert'}</span>
          </button>
        </div>
      </form>

      {/* Active Watchlist List */}
      {loading && rules.length === 0 ? (
        <p className="text-sm text-slate-400 font-mono">Loading watchlist...</p>
      ) : rules.length === 0 ? (
        <p className="text-sm text-slate-400">
          No assets watched yet. Add up to 10 assets above to monitor price levels, condition shifts, and news windows.
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {rules.map((r) => (
            <div
              key={r.id}
              className="bg-slate-950 border border-slate-800 rounded-xl p-3 flex items-start justify-between gap-2"
            >
              <div className="space-y-1 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    const found = ASSETS.find((a) => a.symbol === r.symbol);
                    if (found && onSelectAsset) onSelectAsset(found);
                  }}
                  className="text-sm font-bold text-white hover:text-emerald-300 transition text-left cursor-pointer"
                >
                  {r.asset_name} <span className="text-xs font-mono text-slate-400">({r.symbol})</span>
                </button>
                <div className="text-xs font-mono text-slate-300 flex flex-wrap gap-x-3 gap-y-1">
                  {r.target_price !== null ? (
                    <span className="text-emerald-300 tabular-nums">
                      Price {r.cross_direction.toLowerCase()} {r.target_price}
                    </span>
                  ) : (
                    <span className="text-slate-400">No price trigger</span>
                  )}
                  {r.alert_on_conditions && <span>• Conditions</span>}
                  {r.alert_on_news && <span>• News 30m</span>}
                </div>
                {r.last_condition && (
                  <div className="text-xs font-mono text-slate-400">
                    Last condition: {r.last_condition}
                  </div>
                )}
              </div>
              <button
                type="button"
                aria-label={`Remove ${r.asset_name} alert`}
                onClick={() => handleDeleteRule(r.id)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-400 hover:bg-slate-900 transition cursor-pointer"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
