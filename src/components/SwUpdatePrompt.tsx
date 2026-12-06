import React, { useEffect, useState } from 'react';
import { useBrand } from '../utils/brand.ts';

interface SwUpdateEventDetail {
  registration: ServiceWorkerRegistration;
}

export function SwUpdatePrompt() {
  const [waitingRegistration, setWaitingRegistration] =
    useState<ServiceWorkerRegistration | null>(null);
  const [isReloading, setIsReloading] = useState(false);
  const { siteName } = useBrand();

  useEffect(() => {
    const handleUpdateEvent = (e: Event) => {
      const detail = (e as CustomEvent<SwUpdateEventDetail>).detail;
      if (detail?.registration?.waiting) {
        setWaitingRegistration(detail.registration);
      }
    };

    window.addEventListener('app_sw_update', handleUpdateEvent);
    return () => window.removeEventListener('app_sw_update', handleUpdateEvent);
  }, []);

  if (!waitingRegistration) return null;

  const handleReload = () => {
    setIsReloading(true);
    if (waitingRegistration.waiting) {
      waitingRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="sw-update-prompt"
      className="fixed bottom-20 md:bottom-5 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-50 rounded-2xl bg-slate-900 border border-emerald-500/50 shadow-2xl px-4 py-3 flex items-center justify-between gap-3"
    >
      <div className="min-w-0">
        <p className="text-sm font-semibold text-white leading-snug">
          A new version is available.
        </p>
        <p className="text-xs text-slate-400">
          Reload to update {siteName} cleanly.
        </p>
      </div>
      <button
        type="button"
        onClick={handleReload}
        disabled={isReloading}
        data-testid="sw-update-reload-btn"
        className="shrink-0 min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-bold transition cursor-pointer disabled:opacity-60"
      >
        {isReloading ? 'Updating...' : 'Reload'}
      </button>
    </div>
  );
}
