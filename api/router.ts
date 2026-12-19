type RouteHandler = (req: any, res: any) => Promise<any> | any;
type RouteLoader = () => Promise<{ default: RouteHandler }>;

export const ROUTES: Record<string, RouteLoader> = {
  'account/delete': () => import('./_routes/account/delete.js'),
  'account/export': () => import('./_routes/account/export.js'),
  'admin/audit': () => import('./_routes/admin/audit.js'),
  'admin/blog': () => import('./_routes/admin/blog.js'),
  'admin/health': () => import('./_routes/admin/health.js'),
  'admin/orders': () => import('./_routes/admin/orders.js'),
  'admin/pricing': () => import('./_routes/admin/pricing.js'),
  'admin/settings': () => import('./_routes/admin/settings.js'),
  'admin/users': () => import('./_routes/admin/users.js'),
  'admin/vip-codes': () => import('./_routes/admin/vip-codes.js'),
  'alerts': () => import('./_routes/alerts/index.js'),
  'alerts/evaluate': () => import('./_routes/alerts/evaluate.js'),
  'auth/login': () => import('./_routes/auth/login.js'),
  'auth/register': () => import('./_routes/auth/register.js'),
  'cron/emails': () => import('./_routes/cron/emails.js'),
  'health': () => import('./_routes/health.js'),
  'history/refresh': () => import('./_routes/history/refresh.js'),
  'payments/billing': () => import('./_routes/payments/billing.js'),
  'payments/config-status': () => import('./_routes/payments/config-status.js'),
  'payments/create': () => import('./_routes/payments/create.js'),
  'payments/direct': () => import('./_routes/payments/direct.js'),
  'payments/status': () => import('./_routes/payments/status.js'),
  'push/subscribe': () => import('./_routes/push/subscribe.js'),
  'signals/log': () => import('./_routes/signals/log.js'),
  'signals/scan-access': () => import('./_routes/signals/scan-access.js'),
  'signals/settle': () => import('./_routes/signals/settle.js'),
};

export const ALIASES: Record<string, string> = {
  settings: 'admin/settings',
};

function hasUnsafeChars(value: string): boolean {
  return value.includes('..') || value.includes('\\') || value.includes('\0');
}

function parsePiecesToKey(
  rawPieces: string[],
  stripLeadingApi: boolean
): { key: string; unsafe: boolean } {
  const segments: string[] = [];

  for (const piece of rawPieces) {
    const cleanPiece = piece.split('?')[0].split('#')[0];
    for (const part of cleanPiece.split('/')) {
      if (!part) continue;
      let decoded: string;
      try {
        decoded = decodeURIComponent(part);
      } catch {
        return { key: '', unsafe: true };
      }
      if (hasUnsafeChars(part) || hasUnsafeChars(decoded)) {
        return { key: '', unsafe: true };
      }
      for (const sub of decoded.split('/')) {
        const trimmed = sub.trim();
        if (!trimmed) continue;
        if (hasUnsafeChars(trimmed)) {
          return { key: '', unsafe: true };
        }
        segments.push(trimmed);
      }
    }
  }

  if (stripLeadingApi && segments[0] === 'api') {
    segments.shift();
  }

  const key = segments.join('/');
  if (hasUnsafeChars(key)) {
    return { key: '', unsafe: true };
  }

  return { key, unsafe: false };
}

export function resolveRouteKey(req: { query?: Record<string, any>; url?: string } | null | undefined): string {
  // Always reject any URL containing "..", a backslash, or a null byte.
  let parsedUrlKey = '';
  if (typeof req?.url === 'string' && req.url.trim().length > 0) {
    const rawUrl = req.url.trim().replace(/^https?:\/\/[^/?#]+/i, '');
    if (hasUnsafeChars(rawUrl)) {
      return '';
    }
    const parsedUrl = parsePiecesToKey([rawUrl], true);
    if (parsedUrl.unsafe) {
      return '';
    }
    parsedUrlKey = parsedUrl.key;
  }

  // Primary source: req.query.path (string or array, decodeURIComponent each piece, "%2F" counts as "/").
  let rawKey = '';
  const queryPath = req?.query?.path ?? req?.query?.['...path'];
  if (Array.isArray(queryPath) && queryPath.length > 0) {
    const parsedQuery = parsePiecesToKey(
      queryPath.map((part) => String(part ?? '')),
      false
    );
    if (parsedQuery.unsafe) {
      return '';
    }
    rawKey = parsedQuery.key;
  } else if (typeof queryPath === 'string' && queryPath.trim().length > 0) {
    const parsedQuery = parsePiecesToKey([queryPath], false);
    if (parsedQuery.unsafe) {
      return '';
    }
    rawKey = parsedQuery.key;
  }

  // Fallback only if req.query.path is empty.
  if (!rawKey) {
    rawKey = parsedUrlKey;
  }

  if (Object.prototype.hasOwnProperty.call(ALIASES, rawKey)) {
    return ALIASES[rawKey];
  }

  return rawKey;
}

export default async function handler(req: any, res: any) {
  const routeKey = resolveRouteKey(req);

  if (!routeKey || !Object.prototype.hasOwnProperty.call(ROUTES, routeKey)) {
    return res.status(404).json({ ok: false, error: 'Not found' });
  }

  try {
    const mod = await ROUTES[routeKey]();
    const routeHandler = mod?.default;
    if (typeof routeHandler !== 'function') {
      console.error(`[API Router] Invalid handler export for route "${routeKey}"`);
      return res.status(500).json({ ok: false, error: 'Internal server error' });
    }
    return await routeHandler(req, res);
  } catch (err) {
    console.error(`[API Router] Unhandled error in route "${routeKey}":`, err);
    if (!res.headersSent) {
      return res.status(500).json({ ok: false, error: 'Internal server error' });
    }
  }
}
