import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  COCKPIT_NAV_ITEMS,
  OFFLINE_MESSAGE,
  PWA_INSTALL_DISMISS_MS,
  classifyServiceWorkerRoute,
  computeDismissedUntilTimestamp,
  detectAndroidOrChromiumUA,
  detectIOSUserAgent,
  getInstallBannerState,
  getNavItemsForBreakpoint,
  getProfileMenuItems,
  isDismissedForWindow,
  isLikelyOnScreenKeyboardOpen,
  readDismissedUntilMs,
  shouldBypassServiceWorkerCache,
  shouldShowBottomNav,
  validateWebManifest,
  writeDismissedUntilMs,
} from './pwaAppShell.ts';
import { InstallPage } from '../components/InstallPage.tsx';
import { IOSTwoStepGuide } from '../components/InstallBanner.tsx';

const ROOT = process.cwd();

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(buf.subarray(0, 8).equals(pngSig), `Invalid PNG signature: ${filePath}`);
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `Missing IHDR chunk: ${filePath}`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

// 1. Web Manifest & PNG Icon Integrity
{
  const manifestPath = resolve(ROOT, 'public/manifest.webmanifest');
  assert.ok(existsSync(manifestPath), 'public/manifest.webmanifest must exist');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const check = validateWebManifest(manifest);
  assert.equal(check.valid, true, `Manifest validation failed: ${check.errors.join('; ')}`);

  assert.deepEqual(readPngDimensions(resolve(ROOT, 'public/pwa-192x192.png')), {
    width: 192,
    height: 192,
  });
  assert.deepEqual(readPngDimensions(resolve(ROOT, 'public/pwa-512x512.png')), {
    width: 512,
    height: 512,
  });
  assert.deepEqual(readPngDimensions(resolve(ROOT, 'public/pwa-maskable-512x512.png')), {
    width: 512,
    height: 512,
  });
  assert.deepEqual(readPngDimensions(resolve(ROOT, 'public/apple-touch-icon.png')), {
    width: 180,
    height: 180,
  });
  console.log('PASS: Web manifest fields and PNG icon dimensions (192, 512, maskable 512, apple-touch 180) verified');
}

// 2. Service Worker Caching Policy, Build Hash Stamping & Offline Fallback
{
  const offlinePath = resolve(ROOT, 'public/offline.html');
  assert.ok(existsSync(offlinePath), 'public/offline.html must exist');
  const offlineHtml = readFileSync(offlinePath, 'utf8');
  assert.ok(
    offlineHtml.includes(OFFLINE_MESSAGE),
    `offline.html must include "${OFFLINE_MESSAGE}"`
  );

  // Bypass / non-caching assertions
  assert.equal(shouldBypassServiceWorkerCache('/api/signals/log', 'GET'), true);
  assert.equal(shouldBypassServiceWorkerCache('/api/signals/log', 'POST'), true);
  assert.equal(shouldBypassServiceWorkerCache('/api/admin/users', 'GET'), true);
  assert.equal(
    shouldBypassServiceWorkerCache('https://xyzproject.supabase.co/rest/v1/profiles', 'GET'),
    true
  );
  assert.equal(
    shouldBypassServiceWorkerCache('https://xyzproject.supabase.co/auth/v1/token', 'POST'),
    true
  );
  assert.equal(shouldBypassServiceWorkerCache('wss://ws.derivws.com/websockets/v3', 'GET'), true);

  assert.equal(
    classifyServiceWorkerRoute({ url: 'https://tickvere.app/api/history', mode: 'cors' }),
    'network-only'
  );
  assert.equal(
    classifyServiceWorkerRoute({
      url: 'https://xyzproject.supabase.co/rest/v1/journal_entries',
      appOrigin: 'https://tickvere.app',
    }),
    'network-only'
  );
  assert.equal(
    classifyServiceWorkerRoute({
      url: 'https://tickvere.app/install',
      mode: 'navigate',
      appOrigin: 'https://tickvere.app',
    }),
    'network-first'
  );
  assert.equal(
    classifyServiceWorkerRoute({
      url: 'https://tickvere.app/assets/index-ABC12345.js',
      appOrigin: 'https://tickvere.app',
    }),
    'cache-first'
  );

  const swSrc = readFileSync(resolve(ROOT, 'public/sw.js'), 'utf8');
  assert.ok(swSrc.includes("const BUILD_HASH = '__BUILD_HASH__'"), 'sw.js must define BUILD_HASH placeholder');
  assert.ok(swSrc.includes("'tickvere-pwa-' + BUILD_HASH"), 'sw.js cache name must include BUILD_HASH');
  assert.ok(swSrc.includes("pathname.startsWith('/api/')"), 'sw.js must never cache /api/*');
  assert.ok(swSrc.includes("hostname.includes('supabase.co')"), 'sw.js must never cache Supabase');
  assert.ok(swSrc.includes("request.mode === 'navigate'"), 'sw.js must handle navigations network-first');
  assert.ok(swSrc.includes('/offline.html'), 'sw.js must fall back to /offline.html when offline');
  assert.ok(swSrc.includes("startsWith('/assets/')"), 'sw.js must cache-first Vite hashed /assets/');
  assert.ok(swSrc.includes("event.data.type === 'SKIP_WAITING'"), 'sw.js must activate updates via SKIP_WAITING prompt');
  assert.equal(
    swSrc.includes('self.skipWaiting()') && swSrc.indexOf('self.skipWaiting()') < swSrc.indexOf("addEventListener('message'"),
    false,
    'sw.js must not call self.skipWaiting() unconditionally during install so user gets update prompt'
  );

  const viteSrc = readFileSync(resolve(ROOT, 'vite.config.ts'), 'utf8');
  assert.ok(viteSrc.includes('swBuildHashPlugin'), 'vite.config.ts must stamp SW build hash on closeBundle');
  assert.ok(viteSrc.includes("from 'node:crypto'") || viteSrc.includes("from 'crypto'"), 'vite.config.ts uses built-in Node crypto');

  const swUpdatePromptSrc = readFileSync(resolve(ROOT, 'src/components/SwUpdatePrompt.tsx'), 'utf8');
  assert.ok(swUpdatePromptSrc.includes('A new version is available.'));
  assert.ok(swUpdatePromptSrc.includes('SKIP_WAITING'));

  // Verify dist/sw.js is stamped if dist build is present
  const distSwPath = resolve(ROOT, 'dist/sw.js');
  if (existsSync(distSwPath)) {
    const distSw = readFileSync(distSwPath, 'utf8');
    assert.equal(distSw.includes('__BUILD_HASH__'), false, 'dist/sw.js must have __BUILD_HASH__ replaced');
    assert.match(distSw, /const BUILD_HASH = '[a-f0-9]{8,16}'/);
  }
  console.log('PASS: Service worker bypasses /api and Supabase, uses build hash, network-first navigations, and offline fallback');
}

// 3. Navigation Breakpoints, Keyboard Hiding & Profile Menu
{
  for (const mobileWidth of [360, 390, 430]) {
    const openNav = getNavItemsForBreakpoint({ viewportWidthPx: mobileWidth, isKeyboardOpen: false });
    assert.equal(openNav.mode, 'mobile');
    assert.equal(openNav.placement, 'bottom-fixed');
    assert.deepEqual(
      openNav.items.map((i) => i.label),
      ['Briefing', 'Scanner', 'Risk', 'Journal', 'Learn']
    );
    assert.equal(shouldShowBottomNav({ viewportWidthPx: mobileWidth, isKeyboardOpen: false }), true);

    const kbdNav = getNavItemsForBreakpoint({ viewportWidthPx: mobileWidth, isKeyboardOpen: true });
    assert.equal(kbdNav.mode, 'mobile');
    assert.equal(kbdNav.placement, 'hidden');
    assert.equal(shouldShowBottomNav({ viewportWidthPx: mobileWidth, isKeyboardOpen: true }), false);
  }

  for (const desktopWidth of [768, 1280]) {
    const desktopNav = getNavItemsForBreakpoint({ viewportWidthPx: desktopWidth, isKeyboardOpen: false });
    assert.equal(desktopNav.mode, 'desktop');
    assert.equal(desktopNav.placement, 'top-bar');
    assert.deepEqual(
      desktopNav.items.map((i) => i.label),
      COCKPIT_NAV_ITEMS.map((i) => i.label)
    );
    assert.equal(shouldShowBottomNav({ viewportWidthPx: desktopWidth, isKeyboardOpen: false }), false);
  }

  assert.equal(
    isLikelyOnScreenKeyboardOpen({ layoutViewportHeight: 844, visualViewportHeight: 520 }),
    true
  );
  assert.equal(
    isLikelyOnScreenKeyboardOpen({
      layoutViewportHeight: 844,
      visualViewportHeight: 844,
      activeTagName: 'INPUT',
      activeInputType: 'number',
    }),
    true
  );
  assert.equal(
    isLikelyOnScreenKeyboardOpen({
      layoutViewportHeight: 844,
      visualViewportHeight: 844,
      activeTagName: 'INPUT',
      activeInputType: 'checkbox',
    }),
    false
  );

  const guestProfile = getProfileMenuItems({ isAuthenticated: false, isAdmin: false });
  assert.deepEqual(
    guestProfile.map((p) => p.id),
    ['account', 'pricing', 'results', 'install']
  );
  const adminProfile = getProfileMenuItems({ isAuthenticated: true, isAdmin: true });
  assert.deepEqual(
    adminProfile.map((p) => p.id),
    ['account', 'pricing', 'results', 'install', 'admin']
  );
  console.log('PASS: Mobile/desktop navigation rules, keyboard hiding, and profile menu items verified');
}

// 4. Install Banner 30-Day State Machine & /install Page SSR
{
  const t0 = Date.UTC(2026, 11, 1, 12, 0, 0);
  const memoryMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => memoryMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memoryMap.set(k, v);
    },
  };

  assert.deepEqual(
    getInstallBannerState({
      isStandalone: true,
      hasBeforeInstallPrompt: true,
      isIOS: false,
      dismissedUntilMs: null,
      nowMs: t0,
    }),
    { visible: false, variant: 'installed' }
  );

  assert.deepEqual(
    getInstallBannerState({
      isStandalone: false,
      hasBeforeInstallPrompt: true,
      isIOS: false,
      dismissedUntilMs: null,
      nowMs: t0,
    }),
    { visible: true, variant: 'android-chrome' }
  );

  assert.deepEqual(
    getInstallBannerState({
      isStandalone: false,
      hasBeforeInstallPrompt: false,
      isIOS: true,
      dismissedUntilMs: null,
      nowMs: t0,
    }),
    { visible: true, variant: 'ios-safari' }
  );

  const dismissedUntil = writeDismissedUntilMs(t0, mockStorage);
  assert.equal(dismissedUntil, computeDismissedUntilTimestamp(t0));
  assert.equal(dismissedUntil - t0, PWA_INSTALL_DISMISS_MS);
  assert.equal(readDismissedUntilMs(mockStorage), dismissedUntil);
  assert.equal(isDismissedForWindow(dismissedUntil, t0 + 29 * 24 * 60 * 60 * 1000), true);
  assert.equal(isDismissedForWindow(dismissedUntil, t0 + 30 * 24 * 60 * 60 * 1000 + 1), false);

  assert.deepEqual(
    getInstallBannerState({
      isStandalone: false,
      hasBeforeInstallPrompt: true,
      isIOS: false,
      dismissedUntilMs: readDismissedUntilMs(mockStorage),
      nowMs: t0 + 15 * 24 * 60 * 60 * 1000,
    }),
    { visible: false, variant: 'dismissed' }
  );

  assert.deepEqual(
    getInstallBannerState({
      isStandalone: false,
      hasBeforeInstallPrompt: true,
      isIOS: false,
      dismissedUntilMs: readDismissedUntilMs(mockStorage),
      nowMs: t0 + PWA_INSTALL_DISMISS_MS + 1000,
    }),
    { visible: true, variant: 'android-chrome' }
  );

  // User-Agent helpers
  assert.equal(
    detectIOSUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15'),
    true
  );
  assert.equal(detectIOSUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true);
  assert.equal(
    detectAndroidOrChromiumUA('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile'),
    true
  );

  // /install page & 2-step guide SSR markup
  const installHtml = renderToStaticMarkup(
    React.createElement(InstallPage, {
      onOpenBriefing: () => {},
      onBackHome: () => {},
    })
  );
  assert.ok(installHtml.includes('Install Tickvere on your phone or computer'));
  assert.ok(installHtml.includes('Step 1: Tap Share'));
  assert.ok(installHtml.includes('Step 2: Add to Home Screen'));
  assert.ok(installHtml.includes('<svg'), 'Install page includes inline SVG illustrations');

  const iosModalHtml = renderToStaticMarkup(
    React.createElement(IOSTwoStepGuide, { onClose: () => {} })
  );
  assert.ok(iosModalHtml.includes('1. Tap Share'));
  assert.ok(iosModalHtml.includes('2. Add to Home Screen'));
  console.log('PASS: 30-day install banner dismissal logic and /install page verified');
}

// 5. CSS, Viewport Meta, Chart Clamp & Mobile Table->Card Conversion Checks
{
  const cssSrc = readFileSync(resolve(ROOT, 'src/index.css'), 'utf8');
  assert.ok(cssSrc.includes('100dvh'), 'index.css must use dvh viewport height');
  assert.ok(cssSrc.includes(':focus-visible'), 'index.css must define visible focus state');
  assert.ok(cssSrc.includes('prefers-reduced-motion'), 'index.css must respect prefers-reduced-motion');

  const htmlSrc = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
  assert.ok(htmlSrc.includes('viewport-fit=cover'), 'index.html must include viewport-fit=cover');
  assert.ok(htmlSrc.includes('/manifest.webmanifest'), 'index.html must reference manifest.webmanifest');
  assert.ok(htmlSrc.includes('/pwa-512x512.png'), 'index.html must reference local /pwa-512x512.png');
  assert.equal(htmlSrc.includes('unsplash.com'), false, 'index.html must not rely on third-party Unsplash og:image');

  const chartSrc = readFileSync(resolve(ROOT, 'src/components/LiveChart.tsx'), 'utf8');
  assert.ok(chartSrc.includes('clamp('), 'LiveChart.tsx must use clamp() height so verdict & key facts fit on screen');

  for (const relPath of [
    'src/components/ResultsPage.tsx',
    'src/components/JournalTab.tsx',
    'src/components/RiskToolkitTab.tsx',
    'src/components/VipSafeRadarModal.tsx',
    'src/components/MarketContextPanel.tsx',
  ]) {
    const compSrc = readFileSync(resolve(ROOT, relPath), 'utf8');
    assert.ok(compSrc.includes('md:hidden'), `${relPath} must provide mobile card alternative for tables (< 768px)`);
  }
  console.log('PASS: Responsive CSS (dvh, focus-visible, reduced-motion), chart clamp(), and mobile card views verified');
}
