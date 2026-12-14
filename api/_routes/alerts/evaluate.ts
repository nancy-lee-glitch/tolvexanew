import crypto from 'node:crypto';
import WebSocket from 'ws';
import { authenticateRequest } from '../../_lib/auth.js';
import { getSupabaseAdmin } from '../../_lib/supabaseAdmin.js';
import { checkRateLimit } from '../../_lib/rateLimit.js';
import {
  evaluateWatchAlertRule,
  sendWebPushNotification,
  type WatchAlertRule,
  type WatchConditionState,
} from '../../_lib/alertsEngine.js';
import { captureApiError, ensureApiSentryInit, recordCronRun } from '../../_lib/sentry.js';

ensureApiSentryInit();

const DERIV_PUBLIC_WS = 'wss://api.derivws.com/trading/v1/options/ws/public';

function constantTimeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isAuthorizedCron(req: any): boolean {
  const secret = (process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  const headers = req.headers || {};
  const authHeader = headers['authorization'] || headers['Authorization'];
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token && constantTimeMatch(token, secret)) return true;
  }
  const cronHeader = headers['x-cron-secret'];
  if (typeof cronHeader === 'string' && cronHeader.trim()) {
    if (constantTimeMatch(cronHeader.trim(), secret)) return true;
  }
  return false;
}

async function fetchSpotPriceFromDeriv(symbol: string, timeoutMs = 5000): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;

    const done = (val: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws && ws.readyState === WebSocket.OPEN) ws.close();
        else if (ws) ws.terminate();
      } catch {
        // ignore
      }
      resolve(val);
    };

    const timer = setTimeout(() => done(null), timeoutMs);

    try {
      ws = new WebSocket(DERIV_PUBLIC_WS);
      ws.on('open', () => {
        ws?.send(JSON.stringify({ ticks: symbol, subscribe: 0 }));
      });
      ws.on('message', (raw) => {
        try {
          const parsed = JSON.parse(String(raw));
          if (parsed.error) return done(null);
          if (parsed.tick && Number.isFinite(Number(parsed.tick.quote))) {
            return done(Number(parsed.tick.quote));
          }
        } catch {
          // ignore
        }
      });
      ws.on('error', () => done(null));
    } catch {
      done(null);
    }
  });
}

function deriveQuickConditionState(
  candlesH1: Array<{ close: number; high: number; low: number }>,
  symbol: string,
  events: Array<{ currency?: string; impact?: string; event_time?: string }>,
  nowMs: number
): WatchConditionState {
  const upper = symbol.toUpperCase();
  const isSynthetic =
    upper.startsWith('R_') ||
    upper.startsWith('1HZ') ||
    upper.startsWith('BOOM') ||
    upper.startsWith('CRASH');

  const nowDate = new Date(nowMs);
  const utcDay = nowDate.getUTCDay();
  const utcHour = nowDate.getUTCHours();

  // Check immediate rollover window on non-synthetics (21:00 - 23:59 UTC)
  if (!isSynthetic) {
    if (utcDay === 6 || (utcDay === 0 && utcHour < 22) || (utcDay === 5 && utcHour >= 22)) {
      return 'NOT_ADVISED';
    }
    if (utcHour >= 21) {
      return 'NOT_ADVISED';
    }
  }

  // Check HIGH-impact event within +/- 30 min
  for (const ev of events) {
    if (String(ev.impact || '').toUpperCase() !== 'HIGH' || !ev.event_time) continue;
    const evCcy = String(ev.currency || '').toUpperCase().trim();
    if (evCcy && !upper.includes(evCcy) && evCcy !== 'ALL') continue;
    const diffMin = (new Date(ev.event_time).getTime() - nowMs) / 60_000;
    if (Math.abs(diffMin) <= 30) {
      return 'NOT_ADVISED';
    }
    if (Math.abs(diffMin) <= 60) {
      return 'CAUTION';
    }
  }

  // Check ATR compression / expansion on cached H1 bars if present
  if (candlesH1.length >= 20) {
    const recent = candlesH1.slice(-14);
    const prev = candlesH1.slice(-34, -14);
    const avgRangeRecent =
      recent.reduce((acc, b) => acc + Math.max(0, Number(b.high) - Number(b.low)), 0) /
      recent.length;
    const avgRangeBaseline =
      prev.length > 0
        ? prev.reduce((acc, b) => acc + Math.max(0, Number(b.high) - Number(b.low)), 0) /
          prev.length
        : avgRangeRecent;

    if (avgRangeBaseline > 0) {
      const ratio = avgRangeRecent / avgRangeBaseline;
      if (ratio < 0.3 || ratio > 2.8) return 'NOT_ADVISED';
      if (ratio < 0.55 || ratio > 1.9) return 'CAUTION';
    }
  }

  return 'GOOD';
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  const cronOk = isAuthorizedCron(req);
  let targetUserId: number | null = null;

  if (!cronOk) {
    const auth = await authenticateRequest(req);
    if (!auth) {
      return res.status(401).json({ ok: false, error: 'Authentication or CRON_SECRET required.' });
    }
    if (!auth.isVip && !auth.isAdmin) {
      return res.json({ ok: true, evaluated: 0, triggered: 0, events: [] });
    }

    const rl = await checkRateLimit(`alerts_eval_user:${auth.userId}`, 3, 60, false);
    if (!rl.allowed) {
      return res.json({ ok: true, throttled: true, evaluated: 0, triggered: 0, events: [] });
    }
    targetUserId = auth.userId;
  }

  const startedAt = Date.now();
  const supabase = getSupabaseAdmin();

  try {
    let query = supabase
      .from('alerts')
      .select('*, users:user_id(id, is_vip, vip_expires_at, role)')
      .eq('is_active', true);

    if (targetUserId !== null) {
      query = query.eq('user_id', targetUserId);
    }

    const { data: rawRules, error: rulesErr } = await query.limit(250);
    if (rulesErr) {
      throw new Error(rulesErr.message);
    }

    const nowMs = Date.now();
    const rules = (rawRules || []).filter((r: any) => {
      const u = r.users;
      if (!u) return false;
      if (u.role === 'ADMIN') return true;
      if (!u.is_vip) return false;
      if (u.vip_expires_at && new Date(u.vip_expires_at).getTime() <= nowMs) return false;
      return true;
    }) as WatchAlertRule[];

    if (rules.length === 0) {
      if (cronOk) {
        await recordCronRun('alerts_evaluate', 'OK', Date.now() - startedAt, {
          evaluated: 0,
          triggered: 0,
        });
      }
      return res.json({ ok: true, evaluated: 0, triggered: 0, events: [] });
    }

    const uniqueSymbols: string[] = Array.from(new Set(rules.map((r) => r.symbol.toUpperCase())));

    // Fetch upcoming HIGH/MEDIUM news in next 2 hours
    const fromIso = new Date(nowMs - 60 * 60_000).toISOString();
    const toIso = new Date(nowMs + 2 * 60 * 60_000).toISOString();
    const { data: newsRows } = await supabase
      .from('market_events')
      .select('id, currency, title, impact, event_time')
      .gte('event_time', fromIso)
      .lte('event_time', toIso)
      .order('event_time', { ascending: true });

    const eventsList = newsRows || [];

    // Fetch spot prices & cached H1 candles per unique symbol cleanly in parallel (bounded concurrency)
    const symbolStateMap = new Map<
      string,
      { price: number | null; condition: WatchConditionState }
    >();

    await Promise.all(
      uniqueSymbols.map(async (sym) => {
        const [spotPrice, candleRes] = await Promise.all([
          fetchSpotPriceFromDeriv(sym, 4500),
          supabase
            .from('candles_cache')
            .select('candles')
            .eq('symbol', sym)
            .eq('timeframe', 'H1')
            .maybeSingle(),
        ]);

        const bars = Array.isArray(candleRes.data?.candles) ? candleRes.data.candles : [];
        const fallbackClose =
          bars.length > 0 && Number.isFinite(Number(bars[bars.length - 1]?.close))
            ? Number(bars[bars.length - 1].close)
            : null;

        const condition = deriveQuickConditionState(bars, sym, eventsList, nowMs);
        symbolStateMap.set(sym, {
          price: spotPrice ?? fallbackClose,
          condition,
        });
      })
    );

    // Preload push subscriptions for users who have active alerts
    const userIds = Array.from(new Set(rules.map((r) => r.user_id)));
    const { data: pushSubs } = await supabase
      .from('push_subscriptions')
      .select('id, user_id, endpoint, p256dh, auth_secret')
      .in('user_id', userIds);

    const subsByUser = new Map<number, any[]>();
    for (const sub of pushSubs || []) {
      const arr = subsByUser.get(sub.user_id) || [];
      arr.push(sub);
      subsByUser.set(sub.user_id, arr);
    }

    const emittedEvents: any[] = [];

    for (const rule of rules) {
      const symState = symbolStateMap.get(rule.symbol.toUpperCase());
      if (!symState) continue;

      const evalRes = evaluateWatchAlertRule({
        rule,
        currentPrice: symState.price,
        currentCondition: symState.condition,
        events: eventsList,
        nowMs,
      });

      const alertUpdates: Record<string, any> = {
        last_price: evalRes.nextLastPrice,
        last_condition: evalRes.nextLastCondition,
        last_news_event_key: evalRes.nextNewsEventKey,
        updated_at: new Date(nowMs).toISOString(),
      };

      if (evalRes.triggers.length > 0) {
        alertUpdates.unread = true;
        alertUpdates.last_triggered_at = new Date(nowMs).toISOString();
        alertUpdates.last_trigger_summary = evalRes.triggers[0].title;
        alertUpdates.trigger_count = Number((rule as any).trigger_count || 0) + evalRes.triggers.length;

        const userSubs = subsByUser.get(rule.user_id) || [];

        for (const trig of evalRes.triggers) {
          let pushedAny = false;
          for (const sub of userSubs) {
            const pushRes = await sendWebPushNotification(sub, {
              title: trig.title,
              body: trig.message,
              url: `/?view=cockpit`,
              tag: `tickvere-${rule.symbol}-${trig.eventType}`,
            });
            if (pushRes.ok) {
              pushedAny = true;
            } else if (pushRes.statusCode === 404 || pushRes.statusCode === 410) {
              await supabase.from('push_subscriptions').delete().eq('id', sub.id);
            }
          }

          const { data: insertedEvent } = await supabase
            .from('alert_events')
            .insert({
              user_id: rule.user_id,
              alert_id: rule.id,
              symbol: rule.symbol,
              event_type: trig.eventType,
              title: trig.title,
              message: trig.message,
              delivered_push: pushedAny,
            })
            .select()
            .single();

          if (insertedEvent) {
            emittedEvents.push(insertedEvent);
          }
        }
      }

      await supabase.from('alerts').update(alertUpdates).eq('id', rule.id);
    }

    if (cronOk) {
      await recordCronRun('alerts_evaluate', 'OK', Date.now() - startedAt, {
        evaluated: rules.length,
        triggered: emittedEvents.length,
      });
    }

    return res.json({
      ok: true,
      evaluated: rules.length,
      triggered: emittedEvents.length,
      events: emittedEvents,
    });
  } catch (err: any) {
    await captureApiError(err, {
      source: cronOk ? 'cron' : 'api',
      route: '/api/alerts/evaluate',
    });
    if (cronOk) {
      await recordCronRun('alerts_evaluate', 'ERROR', Date.now() - startedAt, {
        error: err?.message || 'Evaluation failed',
      });
    }
    return res.status(500).json({ ok: false, error: 'Failed to evaluate alerts.' });
  }
}
