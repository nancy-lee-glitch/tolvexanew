// Tickvere - Progressive Web App Service Worker
const BUILD_HASH = '__BUILD_HASH__';
const CACHE_NAME = 'tickvere-pwa-' + BUILD_HASH;
const OFFLINE_FALLBACK_URL = '/offline.html';
const OFFLINE_HTML_FALLBACK =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Offline – Tickvere</title></head><body style="margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:#020617;color:#e2e8f0;font-family:system-ui,sans-serif;padding:24px;text-align:center"><div><h1 style="font-size:20px;color:#fff;margin-bottom:8px">Tickvere Offline</h1><p style="font-size:15px;color:#cbd5e1">You are offline. Prices and briefings need a connection.</p></div></body></html>';

const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  OFFLINE_FALLBACK_URL,
  '/manifest.webmanifest',
  '/favicon.ico',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
];

function shouldBypassCache(url, method) {
  if (method !== 'GET') return true;
  if (url.protocol === 'ws:' || url.protocol === 'wss:') return true;

  const pathname = (url.pathname || '').toLowerCase();
  const hostname = (url.hostname || '').toLowerCase();

  // Never cache Vite dev modules or /api endpoints or Supabase endpoints/requests
  if (
    pathname.startsWith('/node_modules/') ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/@')
  ) {
    return true;
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  if (
    hostname.includes('supabase.co') ||
    hostname.includes('supabase.in') ||
    pathname.includes('/rest/v1/') ||
    pathname.includes('/auth/v1/') ||
    pathname.includes('/realtime/v1/')
  ) {
    return true;
  }

  // Never cache live market WebSockets / payment webhooks
  if (
    hostname.includes('deriv.com') ||
    hostname.includes('derivws.com') ||
    hostname.includes('nowpayments')
  ) {
    return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(PRECACHE_ASSETS).catch((err) => {
        console.warn('[PWA SW Precache Partial Fail]', err);
      })
    )
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (key.startsWith('tickvere-pwa-') && key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return Promise.resolve(false);
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // 1. Network-only for /api, Supabase, live feeds, WebSockets, and mutations
  if (shouldBypassCache(url, event.request.method)) {
    return;
  }

  // 2. Navigation requests: Network-First with dedicated offline fallback page
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(async () => {
          const offlinePage = await caches.match(OFFLINE_FALLBACK_URL);
          if (offlinePage) return offlinePage;
          return new Response(OFFLINE_HTML_FALLBACK, {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        })
    );
    return;
  }

  // Skip cross-origin third-party requests from SW cache
  if (url.origin !== self.location.origin) {
    return;
  }

  // 3. Vite build-hashed bundle assets (/assets/*): Cache-First
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(event.request).then((cachedResponse) => {
        if (cachedResponse) return cachedResponse;
        return fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseClone);
            });
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // 4. Other static same-origin files (icons, manifest, test-results.json): Network-First / SWR safe
  if (url.pathname === '/test-results.json') {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseClone));
          }
          return networkResponse;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      const fetchPromise = fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Tickvere Market Alert',
    body: 'A condition or price level you follow was triggered.',
    url: '/?view=cockpit',
    tag: 'tickvere-alert',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: String(parsed.title || payload.title),
          body: String(parsed.body || payload.body),
          url: String(parsed.url || payload.url),
          tag: String(parsed.tag || payload.tag),
        };
      }
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: payload.tag,
      data: { url: payload.url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification && event.notification.data && event.notification.data.url) ||
    '/?view=cockpit';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client) {
            return client.navigate(targetUrl).catch(() => client);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
