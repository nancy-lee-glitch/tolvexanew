import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LegalPages } from '../src/components/LegalPages.tsx';
import { NotFoundPage } from '../src/components/NotFoundPage.tsx';
import { OnboardingModal } from '../src/components/OnboardingModal.tsx';
import {
  buildPageSeoMeta,
  resolveRouteFromLocation,
} from '../src/utils/seo.ts';
import { normalizeMaintenanceBanner } from '../src/utils/siteConfigManager.ts';

const ROOT = process.cwd();

function readText(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function getJpegDimensions(buf: Buffer): { width: number; height: number } {
  assert.equal(buf[0], 0xff, 'Expected valid JPEG header byte 0');
  assert.equal(buf[1], 0xd8, 'Expected valid JPEG header byte 1');
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = buf[offset + 1];
    // SOF0..SOF2
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      return { width, height };
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01) {
      offset += 2;
      continue;
    }
    const segmentLen = buf.readUInt16BE(offset + 2);
    offset += 2 + segmentLen;
  }
  throw new Error('Could not parse JPEG SOF frame dimensions');
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  PASS: ${name}`);
}

console.log('Running Stage 6 Final Polish verification suite...');

test('1. Self-hosted fonts configured cleanly with Google Fonts removed', () => {
  const mainTsx = readText('src/main.tsx');
  assert.ok(mainTsx.includes("@fontsource-variable/inter/wght.css"));
  assert.ok(mainTsx.includes("@fontsource/jetbrains-mono/400.css"));
  assert.ok(mainTsx.includes("@fontsource/jetbrains-mono/700.css"));

  const indexHtml = readText('index.html');
  assert.ok(!indexHtml.includes('fonts.googleapis.com'));
  assert.ok(!indexHtml.includes('fonts.gstatic.com'));

  const vercelJson = readText('vercel.json');
  assert.ok(!vercelJson.includes('fonts.googleapis.com'));
  assert.ok(!vercelJson.includes('fonts.gstatic.com'));

  const viteConfig = readText('vite.config.ts');
  assert.ok(viteConfig.includes('fontPreloadPlugin'));
  assert.ok(viteConfig.includes('inter-latin-wght-normal'));
  assert.ok(viteConfig.includes('jetbrains-mono-latin-400-normal'));
  assert.ok(viteConfig.includes('jetbrains-mono-latin-700-normal'));
});

test('2. Typography, spacing tokens, focus states, and >=4.5:1 semantic contrast', () => {
  const css = readText('src/index.css');
  assert.ok(css.includes('--space-1: 4px;'));
  assert.ok(css.includes('--space-2: 8px;'));
  assert.ok(css.includes('--space-3: 12px;'));
  assert.ok(css.includes('--space-4: 16px;'));
  assert.ok(css.includes('--space-5: 24px;'));
  assert.ok(css.includes('--space-6: 32px;'));
  assert.ok(css.includes('--space-7: 48px;'));
  assert.ok(css.includes('--text-body: 1rem;'));
  assert.ok(css.includes('--leading-body: 1.5;'));
  assert.ok(css.includes('--text-secondary: 0.875rem;'));
  assert.ok(css.includes('--text-h1: clamp(2rem, 3.8vw, 2.5rem);'));
  assert.ok(css.includes('--text-h2: 1.5rem;'));
  assert.ok(css.includes('--text-h3: 1.1875rem;'));
  assert.ok(css.includes('font-variant-numeric: tabular-nums;'));
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));

  const surfaceBg = '#0f172a';
  const semanticTokens = ['#f8fafc', '#cbd5e1', '#94a3b8', '#34d399', '#fbbf24', '#fb7185'];
  for (const fg of semanticTokens) {
    const ratio = contrastRatio(fg, surfaceBg);
    assert.ok(ratio >= 4.5, `Expected ${fg} on ${surfaceBg} contrast >= 4.5:1, got ${ratio.toFixed(2)}`);
  }
});

test('3. SEO files, 1200x630 OG image, canonical, and Organization-only JSON-LD', () => {
  const robots = readText('public/robots.txt');
  assert.ok(robots.includes('Disallow: /admin'));
  assert.ok(robots.includes('Disallow: /api'));
  assert.ok(robots.includes('Sitemap:'));

  const sitemap = readText('public/sitemap.xml');
  assert.ok(sitemap.includes('<urlset'));
  assert.ok(sitemap.includes('/results'));
  assert.ok(sitemap.includes('/install'));

  const ogBuf = fs.readFileSync(path.join(ROOT, 'public/og-image.jpg'));
  const dims = getJpegDimensions(ogBuf);
  assert.equal(dims.width, 1200);
  assert.equal(dims.height, 630);

  const indexHtml = readText('index.html');
  assert.ok(indexHtml.includes('rel="canonical"'));
  assert.ok(indexHtml.includes('property="og:image" content="/og-image.jpg"'));
  assert.ok(!indexHtml.includes('AggregateRating'));
  assert.ok(!indexHtml.includes('"Review"'));

  const pricingMeta = buildPageSeoMeta({
    page: 'pricing',
    brand: { siteName: 'CustomPulse', tagline: 'Calm Market Tools' },
    origin: 'https://example.com',
  });
  assert.ok(pricingMeta.title.includes('CustomPulse'));
  assert.equal(pricingMeta.canonicalUrl, 'https://example.com/?view=pricing');
  assert.equal(pricingMeta.jsonLd['@type'], 'Organization');
  assert.equal((pricingMeta.jsonLd as Record<string, unknown>).aggregateRating, undefined);

  const adminMeta = buildPageSeoMeta({
    page: 'admin',
    brand: { siteName: 'Tickvere', tagline: 'Live Market Analysis Companion' },
  });
  assert.equal(adminMeta.robots, 'noindex, nofollow');
});

test('4. 404 route resolution and NotFoundPage rendering', () => {
  const unknownPath = resolveRouteFromLocation({ pathname: '/this-does-not-exist' });
  assert.equal(unknownPath.page, 'not-found');
  assert.equal(unknownPath.isNotFound, true);

  const unknownView = resolveRouteFromLocation({ pathname: '/', search: '?view=bogus' });
  assert.equal(unknownView.page, 'not-found');
  assert.equal(unknownView.isNotFound, true);

  const validResults = resolveRouteFromLocation({ pathname: '/results' });
  assert.equal(validResults.page, 'results');
  assert.equal(validResults.isNotFound, false);

  const html = renderToStaticMarkup(
    React.createElement(NotFoundPage, {
      requestedPath: '/bad-link',
      onGoHome: () => {},
      onOpenBriefing: () => {},
      onOpenResults: () => {},
    })
  );
  assert.ok(html.includes('404'));
  assert.ok(html.includes('/bad-link'));
  assert.ok(html.includes('Open Market Briefing'));
});

test('5. Maintenance banner normalization, API schema, Admin controls, and App banner', () => {
  const normalized = normalizeMaintenanceBanner({
    enabled: true,
    message: '  Scheduled maintenance at 22:00 UTC  ',
    severity: 'warning',
  });
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.message, 'Scheduled maintenance at 22:00 UTC');
  assert.equal(normalized.severity, 'warning');

  const fallback = normalizeMaintenanceBanner({ enabled: 'yes', severity: 'bogus', message: 123 });
  assert.equal(fallback.enabled, false);
  assert.equal(fallback.severity, 'warning');
  assert.equal(fallback.message, '');

  const apiSettings = readText('api/_routes/admin/settings.ts');
  assert.ok(apiSettings.includes('MaintenanceBannerSchema'));
  assert.ok(apiSettings.includes("'maintenance_banner'"));

  const adminTsx = readText('src/components/AdminCenter.tsx');
  assert.ok(adminTsx.includes('admin-maint-enabled'));
  assert.ok(adminTsx.includes('admin-maint-severity'));
  assert.ok(adminTsx.includes('admin-maint-message'));

  const appTsx = readText('src/App.tsx');
  assert.ok(appTsx.includes('data-testid="maintenance-banner"'));
});

test('6. Legal pages reflect Stage 6 positioning, disclosures, and ARIA tabs', () => {
  const termsHtml = renderToStaticMarkup(
    React.createElement(LegalPages, { initialTab: 'terms' })
  );
  assert.ok(termsHtml.includes('Have a lawyer review before launch'));
  assert.ok(termsHtml.includes('not a broker'));
  assert.ok(termsHtml.includes('experimental'));
  assert.ok(termsHtml.includes('no proven edge'));
  assert.ok(termsHtml.includes('no performance promises'));
  assert.ok(termsHtml.includes('18 years old'));
  assert.ok(termsHtml.includes('local laws'));
  assert.ok(termsHtml.includes('role="tablist"'));
  assert.ok(termsHtml.includes('role="tab"'));

  const riskHtml = renderToStaticMarkup(
    React.createElement(LegalPages, { initialTab: 'risk' })
  );
  assert.ok(riskHtml.includes('not a broker'));
  assert.ok(riskHtml.includes('experimental'));

  const cookiesHtml = renderToStaticMarkup(
    React.createElement(LegalPages, { initialTab: 'cookies' })
  );
  assert.ok(cookiesHtml.includes('No analytics or advertising cookies are currently added'));
  assert.ok(cookiesHtml.includes('only if analytics'));
});

test('7. First-run 3-screen OnboardingModal & risk acknowledgement gate', () => {
  const onboardingSrc = readText('src/components/OnboardingModal.tsx');
  assert.ok(onboardingSrc.includes('What ${siteName} is'));
  assert.ok(onboardingSrc.includes('How to read the Market Briefing'));
  assert.ok(onboardingSrc.includes('Risk reminder before you start'));
  assert.ok(onboardingSrc.includes('disabled={!understood}'));
  assert.ok(onboardingSrc.includes('I understand'));

  const html = renderToStaticMarkup(
    React.createElement(OnboardingModal, {
      isOpen: true,
      onComplete: () => {},
    })
  );
  assert.ok(html.includes('role="dialog"'));
  assert.ok(html.includes('aria-modal="true"'));
  assert.ok(html.includes('Step 1 of 3'));
  assert.ok(html.includes('no proven edge'));

  const appTsx = readText('src/App.tsx');
  assert.ok(appTsx.includes('tickvere_onboarding_accepted'));
});

test('8. Code-splitting, lazy images, dead-file cleanup, and dependency hygiene', () => {
  const appTsx = readText('src/App.tsx');
  assert.ok(appTsx.includes('React.lazy('));
  assert.ok(appTsx.includes("import('./components/AdminCenter.tsx')"));
  assert.ok(appTsx.includes("import('./components/JournalTab.tsx')"));
  assert.ok(appTsx.includes("import('./components/LearnTab.tsx')"));

  const safeImage = readText('src/components/SafeImage.tsx');
  assert.ok(safeImage.includes("loading = 'lazy'"));

  assert.equal(fs.existsSync(path.join(ROOT, 'src/components/WelcomeTutorial.tsx')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/components/GuidedTourCoachMark.tsx')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/components/CryptoCheckout.tsx')), false);

  const pkg = JSON.parse(readText('package.json'));
  assert.equal(pkg.dependencies.motion, undefined);
  assert.ok(pkg.dependencies['@fontsource-variable/inter']);
  assert.ok(pkg.dependencies['@fontsource/jetbrains-mono']);

  // Verify dist preloads and lazy chunks when build artifacts exist
  const distIndexPath = path.join(ROOT, 'dist/index.html');
  if (fs.existsSync(distIndexPath)) {
    const distHtml = fs.readFileSync(distIndexPath, 'utf8');
    assert.ok(
      distHtml.includes('rel="preload" as="font" type="font/woff2"'),
      'Expected built dist/index.html to preload critical self-hosted .woff2 weights'
    );
    const assetFiles = fs.readdirSync(path.join(ROOT, 'dist/assets'));
    assert.ok(assetFiles.some((f) => f.includes('AdminCenter')), 'Expected lazy chunk for AdminCenter');
    assert.ok(assetFiles.some((f) => f.includes('JournalTab')), 'Expected lazy chunk for JournalTab');
    assert.ok(assetFiles.some((f) => f.includes('LearnTab')), 'Expected lazy chunk for LearnTab');
  }
});

console.log(`\nStage 6 suite finished: ${passed}/8 checks passed.`);
