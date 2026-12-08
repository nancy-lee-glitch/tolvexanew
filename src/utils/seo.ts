import type { AuthModalMode, PageView } from '../types.ts';
import type { BrandSnapshot } from './brand.ts';

export interface ResolvedRoute {
  page: PageView;
  isNotFound: boolean;
  authModal?: AuthModalMode;
}

const KNOWN_VIEW_PARAMS: ReadonlySet<string> = new Set([
  'landing',
  'cockpit',
  'blog',
  'about',
  'pricing',
  'billing',
  'admin',
  'performance',
  'history',
  'results',
  'install',
  'terms',
  'privacy',
  'risk',
  'cookies',
]);

export function resolveRouteFromLocation(input: {
  pathname: string;
  search?: string;
  hash?: string;
}): ResolvedRoute {
  const rawPath = (input.pathname || '/').trim();
  const normalizedPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath || '/';
  const params = new URLSearchParams(input.search || '');
  const viewParam = params.get('view')?.trim().toLowerCase() || '';
  const hash = input.hash || '';

  if (normalizedPath === '/results') {
    return { page: 'results', isNotFound: false };
  }
  if (normalizedPath === '/install') {
    return { page: 'install', isNotFound: false };
  }
  if (normalizedPath === '/billing') {
    return { page: 'billing', isNotFound: false };
  }
  if (normalizedPath === '/history') {
    return { page: 'history', isNotFound: false };
  }

  if (normalizedPath === '/' || normalizedPath === '') {
    if (viewParam === 'reset-password' || hash.includes('type=recovery')) {
      return { page: 'landing', isNotFound: false, authModal: 'reset-password' };
    }
    if (viewParam && KNOWN_VIEW_PARAMS.has(viewParam)) {
      return { page: viewParam as PageView, isNotFound: false };
    }
    if (viewParam && !KNOWN_VIEW_PARAMS.has(viewParam)) {
      return { page: 'not-found', isNotFound: true };
    }
    return { page: 'landing', isNotFound: false };
  }

  return { page: 'not-found', isNotFound: true };
}

export interface PageSeoMeta {
  title: string;
  description: string;
  canonicalUrl: string;
  ogTitle: string;
  ogDescription: string;
  ogUrl: string;
  robots: string;
  jsonLd: {
    '@context': 'https://schema.org';
    '@type': 'Organization';
    name: string;
    url: string;
    logo: string;
    description: string;
  };
}

function getPagePath(page: PageView): string {
  switch (page) {
    case 'results':
      return '/results';
    case 'install':
      return '/install';
    case 'billing':
      return '/billing';
    case 'history':
      return '/history';
    case 'pricing':
      return '/?view=pricing';
    case 'performance':
      return '/?view=performance';
    case 'about':
      return '/?view=about';
    case 'blog':
      return '/?view=blog';
    case 'terms':
      return '/?view=terms';
    case 'privacy':
      return '/?view=privacy';
    case 'risk':
      return '/?view=risk';
    case 'cookies':
      return '/?view=cookies';
    case 'cockpit':
      return '/?view=cockpit';
    case 'admin':
      return '/?view=admin';
    default:
      return '/';
  }
}

export function buildPageSeoMeta(input: {
  page: PageView;
  isNotFound?: boolean;
  brand: Pick<BrandSnapshot, 'siteName' | 'tagline'>;
  origin?: string;
  pathname?: string;
}): PageSeoMeta {
  const name = input.brand.siteName?.trim() || 'Tickvere';
  const tagline = input.brand.tagline?.trim() || 'Live Market Analysis Companion';
  const baseOrigin = (input.origin || 'https://tickvere.com').replace(/\/+$/, '');
  const is404 = Boolean(input.isNotFound || input.page === 'not-found');
  const canonicalPath = is404 ? input.pathname || '/404' : getPagePath(input.page);
  const canonicalUrl = `${baseOrigin}${canonicalPath}`;

  let title = `${name} – ${tagline}`;
  let description = `${name} provides plain-English market briefings, measured volatility checks, and risk management tools. Market information only; Setup Scanner is experimental with no proven edge.`;

  if (is404) {
    title = `Page Not Found (404) – ${name}`;
    description = `The requested page was not found on ${name}. Return to the Market Briefing or historical test results.`;
  } else {
    switch (input.page) {
      case 'cockpit':
        title = `Market Briefing & Workspace – ${name}`;
        description = `Live multi-timeframe market briefing, volatility conditions gate, risk toolkit, and experimental scanner on ${name}.`;
        break;
      case 'results':
        title = `Historical Test Results – ${name}`;
        description = `Out-of-sample backtest measurements across Forex, crypto, and metals. Transparent results including where setups did not beat break-even.`;
        break;
      case 'performance':
        title = `Public Performance Ledger – ${name}`;
        description = `Server-settled signal history and aggregate sample statistics on ${name}. Past measurements do not guarantee future outcomes.`;
        break;
      case 'history':
        title = `My Signal History – ${name}`;
        description = `Personal server-settled scan ledger and outcome audit on ${name}.`;
        break;
      case 'pricing':
        title = `Pricing & Credits – ${name}`;
        description = `Market Briefing and Risk Toolkit are free for everyone. Optional scanner credits and 30-day VIP utility access on ${name}.`;
        break;
      case 'billing':
        title = `Credits & Billing – ${name}`;
        description = `Manage scanner credits, VIP pass status, and payment receipts on ${name}.`;
        break;
      case 'install':
        title = `Install App – ${name}`;
        description = `Install ${name} as a fast mobile or desktop PWA with direct WebSocket market briefings.`;
        break;
      case 'about':
        title = `About & Methodology – ${name}`;
        description = `How ${name} builds plain-English market briefings, conditions checks, and strict risk planning tools without broker custody.`;
        break;
      case 'blog':
        title = `Research Notes – ${name}`;
        description = `Practical notes on position sizing, break-even math, and market volatility regimes from ${name}.`;
        break;
      case 'terms':
        title = `Terms & Refund Policy – ${name}`;
        description = `Terms of Service and Refund Policy for ${name} market information and risk software.`;
        break;
      case 'privacy':
        title = `Privacy Policy – ${name}`;
        description = `How ${name} stores and protects account, journal, and session data.`;
        break;
      case 'risk':
        title = `Risk Disclosure – ${name}`;
        description = `Important risk warnings for Forex, CFDs, crypto, and binary contracts. ${name} is not a broker and offers no performance guarantees.`;
        break;
      case 'cookies':
        title = `Storage & Cookie Notice – ${name}`;
        description = `Essential local browser storage details and conditional cookie notice for ${name}.`;
        break;
      case 'admin':
        title = `Admin Center – ${name}`;
        description = `Administrative configuration workspace for ${name}.`;
        break;
      default:
        break;
    }
  }

  const robots = is404 || input.page === 'admin' ? 'noindex, nofollow' : 'index, follow';

  return {
    title,
    description,
    canonicalUrl,
    ogTitle: title,
    ogDescription: description,
    ogUrl: canonicalUrl,
    robots,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name,
      url: `${baseOrigin}/`,
      logo: `${baseOrigin}/pwa-512x512.png`,
      description: `${name} provides plain-English market information, volatility checks, and risk management calculators. Not a broker or financial advisor.`,
    },
  };
}

function upsertMetaTag(attrName: 'name' | 'property', attrValue: string, content: string): void {
  if (typeof document === 'undefined') return;
  let el = document.querySelector(`meta[${attrName}="${attrValue}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

export function applyPageSeoMeta(meta: PageSeoMeta): void {
  if (typeof document === 'undefined') return;
  if (document.documentElement?.dataset) {
    document.documentElement.dataset.seoManaged = 'true';
  }
  document.title = meta.title;

  upsertMetaTag('name', 'description', meta.description);
  upsertMetaTag('name', 'robots', meta.robots);
  upsertMetaTag('property', 'og:title', meta.ogTitle);
  upsertMetaTag('property', 'og:description', meta.ogDescription);
  upsertMetaTag('property', 'og:url', meta.ogUrl);
  upsertMetaTag('property', 'og:site_name', meta.jsonLd.name);
  upsertMetaTag('name', 'twitter:title', meta.ogTitle);
  upsertMetaTag('name', 'twitter:description', meta.ogDescription);

  let canonical = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!canonical) {
    canonical = document.createElement('link');
    canonical.rel = 'canonical';
    document.head.appendChild(canonical);
  }
  canonical.href = meta.canonicalUrl;

  let jsonLdScript = document.getElementById('org-json-ld') as HTMLScriptElement | null;
  if (!jsonLdScript) {
    jsonLdScript = document.createElement('script');
    jsonLdScript.id = 'org-json-ld';
    jsonLdScript.type = 'application/ld+json';
    document.head.appendChild(jsonLdScript);
  }
  jsonLdScript.textContent = JSON.stringify(meta.jsonLd);
}
