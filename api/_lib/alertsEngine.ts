import { setVapidDetails, sendNotification } from 'web-push';

export type WatchConditionState = 'GOOD' | 'CAUTION' | 'NOT_ADVISED';

export interface WatchAlertRule {
  id: string;
  user_id: number;
  symbol: string;
  asset_name: string;
  target_price: number | null;
  cross_direction: 'ABOVE' | 'BELOW' | 'BOTH';
  last_price: number | null;
  alert_on_conditions: boolean;
  last_condition: string | null;
  alert_on_news: boolean;
  last_news_event_key: string | null;
  is_active: boolean;
}

export interface MarketEventRowLike {
  id?: string | number;
  currency?: string;
  title?: string;
  impact?: string;
  event_time?: string;
}

export interface EvaluatedAlertTrigger {
  eventType: 'PRICE_CROSS' | 'CONDITION_GOOD' | 'CONDITION_NOT_ADVISED' | 'HIGH_IMPACT_EVENT';
  title: string;
  message: string;
  newsEventKey?: string;
}

export interface AlertEvaluationInput {
  rule: WatchAlertRule;
  currentPrice: number | null;
  currentCondition: WatchConditionState | null;
  events: MarketEventRowLike[];
  nowMs?: number;
}

export interface AlertEvaluationOutput {
  triggers: EvaluatedAlertTrigger[];
  nextLastPrice: number | null;
  nextLastCondition: string | null;
  nextNewsEventKey: string | null;
}

export function extractAssetCurrencies(symbol: string): string[] {
  const s = String(symbol || '').toUpperCase().trim();
  if (!s) return [];
  if (s.startsWith('FRX') && s.length >= 9) {
    return [s.slice(3, 6), s.slice(6, 9)];
  }
  if (s.startsWith('CRY') && s.length >= 9) {
    return [s.slice(3, 6), s.slice(6, 9)];
  }
  if (s.includes('/')) {
    return s.split('/').map((p) => p.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Pure alert rule evaluator: detects price level crossings, condition transitions to
 * GOOD or NOT_ADVISED, and HIGH-impact scheduled events within the next 30 minutes.
 */
export function evaluateWatchAlertRule(input: AlertEvaluationInput): AlertEvaluationOutput {
  const { rule, currentPrice, currentCondition, events } = input;
  const nowMs = input.nowMs ?? Date.now();
  const triggers: EvaluatedAlertTrigger[] = [];

  // 1. Price crossing a configured level
  if (
    rule.target_price !== null &&
    Number.isFinite(Number(rule.target_price)) &&
    currentPrice !== null &&
    Number.isFinite(currentPrice) &&
    rule.last_price !== null &&
    Number.isFinite(Number(rule.last_price))
  ) {
    const target = Number(rule.target_price);
    const prev = Number(rule.last_price);
    const curr = currentPrice;

    const crossedAbove = prev < target && curr >= target;
    const crossedBelow = prev > target && curr <= target;

    if (
      (crossedAbove && (rule.cross_direction === 'ABOVE' || rule.cross_direction === 'BOTH')) ||
      (crossedBelow && (rule.cross_direction === 'BELOW' || rule.cross_direction === 'BOTH'))
    ) {
      const dirWord = crossedAbove ? 'rose above' : 'dropped below';
      triggers.push({
        eventType: 'PRICE_CROSS',
        title: `${rule.asset_name || rule.symbol} crossed ${target}`,
        message: `${rule.asset_name || rule.symbol} ${dirWord} ${target} (live spot ${curr}).`,
      });
    }
  }

  // 2. Conditions changing to GOOD or NOT_ADVISED
  if (rule.alert_on_conditions && currentCondition) {
    const prevCond = rule.last_condition ? String(rule.last_condition).toUpperCase() : null;
    if (prevCond && prevCond !== currentCondition) {
      if (currentCondition === 'GOOD') {
        triggers.push({
          eventType: 'CONDITION_GOOD',
          title: `${rule.asset_name || rule.symbol}: Conditions GOOD`,
          message: `Market conditions for ${rule.asset_name || rule.symbol} changed from ${prevCond} to GOOD.`,
        });
      } else if (currentCondition === 'NOT_ADVISED') {
        triggers.push({
          eventType: 'CONDITION_NOT_ADVISED',
          title: `${rule.asset_name || rule.symbol}: Conditions NOT ADVISED`,
          message: `Market conditions for ${rule.asset_name || rule.symbol} changed from ${prevCond} to NOT ADVISED.`,
        });
      }
    }
  }

  // 3. High-impact event within 30 minutes
  let nextNewsEventKey = rule.last_news_event_key || null;
  if (rule.alert_on_news && Array.isArray(events) && events.length > 0) {
    const relevantCurrencies = new Set(extractAssetCurrencies(rule.symbol));
    const windowMs = 30 * 60 * 1000;

    for (const ev of events) {
      const impact = String(ev.impact || '').toUpperCase();
      if (impact !== 'HIGH') continue;
      const evCurrency = String(ev.currency || '').toUpperCase().trim();
      if (relevantCurrencies.size > 0 && evCurrency && !relevantCurrencies.has(evCurrency) && evCurrency !== 'ALL') {
        continue;
      }
      if (!ev.event_time) continue;
      const evMs = new Date(ev.event_time).getTime();
      if (!Number.isFinite(evMs)) continue;
      const diffMs = evMs - nowMs;
      if (diffMs > 0 && diffMs <= windowMs) {
        const eventKey = `${ev.id ?? ev.title ?? evCurrency}:${ev.event_time}`;
        if (eventKey !== rule.last_news_event_key) {
          const minsAway = Math.max(1, Math.round(diffMs / 60_000));
          triggers.push({
            eventType: 'HIGH_IMPACT_EVENT',
            title: `High-impact ${evCurrency || rule.symbol} event in ${minsAway}m`,
            message: `${ev.title || 'High-impact scheduled release'} for ${evCurrency || rule.symbol} starts in about ${minsAway} minute${minsAway === 1 ? '' : 's'}.`,
            newsEventKey: eventKey,
          });
          nextNewsEventKey = eventKey;
          break;
        }
      }
    }
  }

  return {
    triggers,
    nextLastPrice:
      currentPrice !== null && Number.isFinite(currentPrice) ? currentPrice : rule.last_price,
    nextLastCondition: currentCondition || rule.last_condition,
    nextNewsEventKey,
  };
}

export function getVapidConfig(
  env: Record<string, string | undefined> = process.env
): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = (env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (env.VAPID_SUBJECT || 'mailto:support@tickvere.com').trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject };
}

export async function sendWebPushNotification(
  subscription: { endpoint: string; p256dh: string; auth_secret: string },
  payload: { title: string; body: string; url?: string; tag?: string }
): Promise<{ ok: boolean; statusCode?: number }> {
  const vapid = getVapidConfig();
  if (!vapid) return { ok: false };

  try {
    setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
    const res = await sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth_secret,
        },
      },
      JSON.stringify({
        title: payload.title,
        body: payload.body,
        url: payload.url || '/?view=cockpit',
        tag: payload.tag || 'tickvere-alert',
      })
    );
    return { ok: true, statusCode: res.statusCode };
  } catch (err: any) {
    return { ok: false, statusCode: err?.statusCode };
  }
}
