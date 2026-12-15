import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter/wght.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/700.css';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { initFrontendSentry } from './utils/monitoring.ts';
import './index.css';

initFrontendSentry();

function emitSwUpdate(registration: ServiceWorkerRegistration) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('app_sw_update', {
      detail: { registration },
    })
  );
}

// Register PWA Service Worker with explicit reload update prompt (production builds only)
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    let refreshing = false;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => {
          if (reg.waiting && navigator.serviceWorker.controller) {
            emitSwUpdate(reg);
          }

          reg.addEventListener('updatefound', () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (
                installing.state === 'installed' &&
                navigator.serviceWorker.controller
              ) {
                emitSwUpdate(reg);
              }
            });
          });
        })
        .catch(() => {
          // Service worker unavailable in restricted context
        });
    });
  } else {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
    if ('caches' in window) {
      caches
        .keys()
        .then((keys) =>
          Promise.all(keys.filter((k) => k.startsWith('tickvere-pwa-')).map((k) => caches.delete(k)))
        )
        .catch(() => {});
    }
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary variant="root" fallbackTitle="Something went wrong loading the app">
      <App />
    </ErrorBoundary>
  </StrictMode>
);
