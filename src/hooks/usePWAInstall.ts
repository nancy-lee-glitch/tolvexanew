import { useCallback, useEffect, useState } from 'react';
import {
  detectAndroidOrChromiumUA,
  detectIOSUserAgent,
  getInstallBannerState,
  readDismissedUntilMs,
  writeDismissedUntilMs,
} from '../utils/pwaAppShell.ts';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const PWA_STATE_EVENT = 'tickvere_pwa_state_changed';

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroidOrChromium, setIsAndroidOrChromium] = useState(false);
  const [dismissedUntilMs, setDismissedUntilMs] = useState<number | null>(() =>
    readDismissedUntilMs()
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const checkStandalone = () =>
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;

    setIsInstalled(checkStandalone());

    const ua = window.navigator.userAgent || '';
    const maxTouch = window.navigator.maxTouchPoints || 0;
    setIsIOS(detectIOSUserAgent(ua, maxTouch));
    setIsAndroidOrChromium(detectAndroidOrChromiumUA(ua));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    const handleStateSync = () => {
      setDismissedUntilMs(readDismissedUntilMs());
      setIsInstalled(checkStandalone());
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener(PWA_STATE_EVENT, handleStateSync);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener(PWA_STATE_EVENT, handleStateSync);
    };
  }, []);

  const dismissBanner = useCallback(() => {
    const nextUntil = writeDismissedUntilMs(Date.now());
    setDismissedUntilMs(nextUntil);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PWA_STATE_EVENT));
    }
  }, []);

  const install = useCallback(async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(PWA_STATE_EVENT));
      }
      return true;
    }
    return false;
  }, [deferredPrompt]);

  const bannerState = getInstallBannerState({
    isStandalone: isInstalled,
    hasBeforeInstallPrompt: Boolean(deferredPrompt),
    isIOS,
    dismissedUntilMs,
  });

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    isAndroidOrChromium,
    isBannerVisible: bannerState.visible,
    bannerVariant: bannerState.variant,
    install,
    dismissBanner,
  };
}
