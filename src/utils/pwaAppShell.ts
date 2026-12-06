import type { CockpitTab, PageView } from '../types.ts';

export const MOBILE_BREAKPOINT_PX = 768;

export const PWA_INSTALL_DISMISS_DAYS = 30;
export const PWA_INSTALL_DISMISS_MS = PWA_INSTALL_DISMISS_DAYS * 24 * 60 * 60 * 1000;
export const PWA_INSTALL_DISMISSED_UNTIL_KEY = 'tickvere_pwa_install_dismissed_until';

export const OFFLINE_MESSAGE = 'You are offline. Prices and briefings need a connection.';

export interface CockpitNavItem {
  id: CockpitTab;
  label: string;
  fullLabel: string;
}

export const COCKPIT_NAV_ITEMS: readonly CockpitNavItem[] = [
  { id: 'briefing', label: 'Briefing', fullLabel: 'Market Briefing' },
  { id: 'scanner', label: 'Scanner', fullLabel: 'Setup Scanner (experimental)' },
  { id: 'risk', label: 'Risk', fullLabel: 'Risk Toolkit' },
  { id: 'journal', label: 'Journal', fullLabel: 'Journal' },
  { id: 'learn', label: 'Learn', fullLabel: 'Learn' },
] as const;

export type NavMode = 'mobile' | 'desktop';

export function getNavigationMode(viewportWidthPx: number): NavMode {
  return viewportWidthPx < MOBILE_BREAKPOINT_PX ? 'mobile' : 'desktop';
}

export function shouldShowBottomNav(params: {
  viewportWidthPx: number;
  isKeyboardOpen: boolean;
}): boolean {
  return params.viewportWidthPx < MOBILE_BREAKPOINT_PX && !params.isKeyboardOpen;
}

export function getNavItemsForBreakpoint(params: {
  viewportWidthPx: number;
  isKeyboardOpen?: boolean;
}): {
  mode: NavMode;
  placement: 'bottom-fixed' | 'top-bar' | 'hidden';
  items: readonly CockpitNavItem[];
} {
  const mode = getNavigationMode(params.viewportWidthPx);
  if (mode === 'mobile') {
    return {
      mode,
      placement: params.isKeyboardOpen ? 'hidden' : 'bottom-fixed',
      items: COCKPIT_NAV_ITEMS,
    };
  }
  return {
    mode,
    placement: 'top-bar',
    items: COCKPIT_NAV_ITEMS,
  };
}

export interface ProfileMenuItem {
  id: 'account' | 'pricing' | 'results' | 'install' | 'admin';
  label: string;
  page?: PageView;
  action?: 'auth' | 'page';
}

export function getProfileMenuItems(params: {
  isAuthenticated: boolean;
  isAdmin: boolean;
}): ProfileMenuItem[] {
  const items: ProfileMenuItem[] = [
    {
      id: 'account',
      label: params.isAuthenticated ? 'Account' : 'Account / Sign In',
      action: 'auth',
    },
    {
      id: 'pricing',
      label: 'Pricing',
      page: 'pricing',
      action: 'page',
    },
    {
      id: 'results',
      label: 'Results',
      page: 'results',
      action: 'page',
    },
    {
      id: 'install',
      label: 'Install',
      page: 'install',
      action: 'page',
    },
  ];

  if (params.isAdmin) {
    items.push({
      id: 'admin',
      label: 'Admin',
      page: 'admin',
      action: 'page',
    });
  }

  return items;
}

export function detectIOSUserAgent(userAgent: string, maxTouchPoints = 0): boolean {
  const ua = (userAgent || '').toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return true;
  // iPadOS desktop-mode Safari reports Macintosh with touch points
  if (/macintosh/.test(ua) && maxTouchPoints > 1) return true;
  return false;
}

export function detectAndroidOrChromiumUA(userAgent: string): boolean {
  const ua = (userAgent || '').toLowerCase();
  return /android|chrome|chromium|edg\//.test(ua) && !detectIOSUserAgent(userAgent);
}

export function isDismissedForWindow(
  dismissedUntilMs: number | null | undefined,
  nowMs: number = Date.now()
): boolean {
  return (
    typeof dismissedUntilMs === 'number' &&
    Number.isFinite(dismissedUntilMs) &&
    dismissedUntilMs > nowMs
  );
}

export function computeDismissedUntilTimestamp(nowMs: number = Date.now()): number {
  return nowMs + PWA_INSTALL_DISMISS_MS;
}

export function readDismissedUntilMs(storage?: Pick<Storage, 'getItem'> | null): number | null {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return null;
    const raw = store.getItem(PWA_INSTALL_DISMISSED_UNTIL_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function writeDismissedUntilMs(
  nowMs: number = Date.now(),
  storage?: Pick<Storage, 'setItem'> | null
): number {
  const until = computeDismissedUntilTimestamp(nowMs);
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (store) {
      store.setItem(PWA_INSTALL_DISMISSED_UNTIL_KEY, String(until));
    }
  } catch {}
  return until;
}

export type InstallBannerVariant =
  | 'installed'
  | 'dismissed'
  | 'android-chrome'
  | 'ios-safari'
  | 'unsupported';

export interface InstallBannerState {
  visible: boolean;
  variant: InstallBannerVariant;
}

export function getInstallBannerState(params: {
  isStandalone: boolean;
  hasBeforeInstallPrompt: boolean;
  isIOS: boolean;
  dismissedUntilMs: number | null;
  nowMs?: number;
}): InstallBannerState {
  const nowMs = params.nowMs ?? Date.now();
  if (params.isStandalone) {
    return { visible: false, variant: 'installed' };
  }
  if (isDismissedForWindow(params.dismissedUntilMs, nowMs)) {
    return { visible: false, variant: 'dismissed' };
  }
  if (params.hasBeforeInstallPrompt) {
    return { visible: true, variant: 'android-chrome' };
  }
  if (params.isIOS) {
    return { visible: true, variant: 'ios-safari' };
  }
  return { visible: false, variant: 'unsupported' };
}

export function isLikelyOnScreenKeyboardOpen(params: {
  layoutViewportHeight: number;
  visualViewportHeight: number;
  activeTagName?: string;
  activeInputType?: string;
}): boolean {
  const heightDiff = params.layoutViewportHeight - params.visualViewportHeight;
  if (params.visualViewportHeight > 0 && heightDiff > 140) {
    return true;
  }
  const tag = (params.activeTagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const inputType = (params.activeInputType || 'text').toLowerCase();
    const nonKeyboardTypes = new Set([
      'checkbox',
      'radio',
      'range',
      'button',
      'submit',
      'reset',
      'file',
      'color',
      'hidden',
      'image',
    ]);
    return !nonKeyboardTypes.has(inputType);
  }
  return false;
}

export type SwCacheStrategy =
  | 'network-only'
  | 'network-first'
  | 'cache-first'
  | 'stale-while-revalidate';

export function shouldBypassServiceWorkerCache(
  urlStr: string,
  method: string = 'GET'
): boolean {
  if (method.toUpperCase() !== 'GET') return true;
  let parsed: URL;
  try {
    parsed = new URL(urlStr, 'https://tickvere.app');
  } catch {
    return true;
  }

  if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') return true;

  const pathname = parsed.pathname.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();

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
  if (
    hostname.includes('deriv.com') ||
    hostname.includes('derivws.com') ||
    hostname.includes('nowpayments')
  ) {
    return true;
  }

  return false;
}

export function classifyServiceWorkerRoute(params: {
  url: string;
  method?: string;
  mode?: string;
  appOrigin?: string;
}): SwCacheStrategy {
  const method = params.method || 'GET';
  if (shouldBypassServiceWorkerCache(params.url, method)) {
    return 'network-only';
  }
  if (params.mode === 'navigate') {
    return 'network-first';
  }
  let parsed: URL;
  try {
    parsed = new URL(params.url, params.appOrigin || 'https://tickvere.app');
  } catch {
    return 'network-only';
  }
  if (params.appOrigin && parsed.origin !== params.appOrigin) {
    return 'network-only';
  }
  if (parsed.pathname.startsWith('/assets/')) {
    return 'cache-first';
  }
  return 'stale-while-revalidate';
}

export interface ManifestValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateWebManifest(manifest: unknown): ManifestValidationResult {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest is not an object'] };
  }
  const m = manifest as Record<string, unknown>;

  if (m.name !== 'Tickvere') errors.push(`Expected name "Tickvere", got ${String(m.name)}`);
  if (m.short_name !== 'Tickvere')
    errors.push(`Expected short_name "Tickvere", got ${String(m.short_name)}`);
  if (m.start_url !== '/') errors.push(`Expected start_url "/", got ${String(m.start_url)}`);
  if (m.scope !== '/') errors.push(`Expected scope "/", got ${String(m.scope)}`);
  if (m.display !== 'standalone')
    errors.push(`Expected display "standalone", got ${String(m.display)}`);
  if (typeof m.theme_color !== 'string' || !m.theme_color.trim())
    errors.push('Missing theme_color');
  if (typeof m.background_color !== 'string' || !m.background_color.trim())
    errors.push('Missing background_color');
  if (!Array.isArray(m.categories) || m.categories.length === 0)
    errors.push('Missing non-empty categories array');

  const icons = Array.isArray(m.icons) ? (m.icons as Array<Record<string, unknown>>) : [];
  const has192 = icons.some(
    (ic) => ic.sizes === '192x192' && ic.type === 'image/png' && String(ic.purpose || 'any').includes('any')
  );
  const has512 = icons.some(
    (ic) => ic.sizes === '512x512' && ic.type === 'image/png' && String(ic.purpose || 'any').includes('any')
  );
  const hasMaskable512 = icons.some(
    (ic) => ic.sizes === '512x512' && ic.type === 'image/png' && String(ic.purpose || '').includes('maskable')
  );

  if (!has192) errors.push('Missing 192x192 PNG icon with purpose "any"');
  if (!has512) errors.push('Missing 512x512 PNG icon with purpose "any"');
  if (!hasMaskable512) errors.push('Missing 512x512 PNG icon with purpose "maskable"');

  return {
    valid: errors.length === 0,
    errors,
  };
}
