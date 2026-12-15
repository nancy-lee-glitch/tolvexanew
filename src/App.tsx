import React, { useState, useEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import type {
  AnalysisProfile,
  AssetConfig,
  CockpitTab,
  SignalData,
  SessionStats,
  UserProfile,
  BlogArticle,
  PageView,
  AuthModalMode,
  SiteSettings,
  ExternalBrokerConfig,
  BrokersSettings,
  NowPaymentsPayment,
  MaintenanceBannerConfig,
} from './types.ts';
import type { Candle } from './services/liveFeed.ts';
import {
  computeMarketContext,
  type MarketContextSummary,
} from './utils/engines/marketContext.ts';
import type { MarketEventItem } from './utils/engines/types.ts';
import {
  isChartSignalExpiredOrInvalidated,
  type EngineChartSignal,
} from './utils/chartOverlays.ts';
import { MarketRadar } from './components/MarketRadar.tsx';
import { LiveTicker, ASSETS } from './components/LiveTicker.tsx';
import { AssetPicker } from './components/AssetPicker.tsx';
import { getDefaultActiveAsset } from './services/symbolMap.ts';
import { getOrFetchCandles } from './services/candleStore.ts';
import { SignalEngine } from './components/SignalEngine.tsx';
import { RiskAdvisor } from './components/RiskAdvisor.tsx';
import { ConditionsBanner } from './components/ConditionsBanner.tsx';
import { BriefingCard } from './components/BriefingCard.tsx';
import { InstallBanner } from './components/InstallBanner.tsx';
import { SwUpdatePrompt } from './components/SwUpdatePrompt.tsx';
import { RiskToolkitTab } from './components/RiskToolkitTab.tsx';
import { VipAlertsPanel } from './components/VipAlertsPanel.tsx';
import {
  assessConditions,
  type ConditionsAssessment,
  type ConditionsUserState,
} from './utils/conditions.ts';
import { computeJournalRiskCounters, type JournalEntry } from './utils/journal.ts';
import { buildMarketBriefing } from './utils/briefing.ts';
import {
  COCKPIT_NAV_ITEMS,
  isLikelyOnScreenKeyboardOpen,
} from './utils/pwaAppShell.ts';
import { DebugDiagnosticsPanel } from './components/DebugDiagnosticsPanel.tsx';
import { BillingNudgeBanner } from './components/BillingNudgeBanner.tsx';
import {
  DEFAULT_CREDIT_COSTS,
  DEFAULT_SCANNER_LIMITS,
  type CreditCostsConfig,
  type ScannerLimitsConfig,
} from './utils/billingLogic.ts';
import { reportChartDiagnostics } from './utils/chartDiagnostics.ts';
import { LandingPage } from './components/LandingPage.tsx';
import { NotFoundPage } from './components/NotFoundPage.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { VipSafeRadarModal } from './components/VipSafeRadarModal.tsx';
import { OnboardingModal } from './components/OnboardingModal.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { FloatingSupportFAB } from './components/FloatingSupportFAB.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import type { LegalTab } from './components/LegalPages.tsx';
import {
  getSiteSettings,
  applyDocumentBranding,
  getBrokerConfig,
  fetchRemoteBrokerConfig,
  getBrokersSettings,
  fetchRemoteBrokersSettings,
  fetchRemoteConditionsConfig,
  fetchRemoteCreditCostsAndLimits,
  getConditionsConfig,
  getUserDailyLossLimitCount,
  getUserDailyLossLimitUsd,
  getUserLossStreakBreak,
  saveUserDailyLossLimitCount,
  saveUserDailyLossLimitUsd,
  saveUserLossStreakBreak,
  resolveBrokerDestinationUrl,
  DEFAULT_MAINTENANCE_BANNER,
  getMaintenanceBanner,
  fetchRemoteMaintenanceBanner,
  getAuthHeaders,
} from './utils/siteConfigManager.ts';
import { loadBrandOnce, useBrand } from './utils/brand.ts';
import { applyPageSeoMeta, buildPageSeoMeta, resolveRouteFromLocation } from './utils/seo.ts';
import { useFocusTrap } from './utils/useFocusTrap.ts';
import { DERIV_SESSION_TOKEN_KEY } from './services/derivFeed.ts';
import {
  sendSupabasePresence,
  getCurrentSupabaseUser,
  getSupabaseClient,
  deductCreditWithSupabase,
  claimReferralBonusWithSupabase,
  fetchUpcomingMarketEvents,
  fetchJournalEntries,
} from './utils/supabaseClient.ts';
import { clearScopedSignalHistory } from './utils/historyStore.ts';

const AdminCenter = React.lazy(() =>
  import('./components/AdminCenter.tsx').then((m) => ({ default: m.AdminCenter }))
);
const JournalTab = React.lazy(() =>
  import('./components/JournalTab.tsx').then((m) => ({ default: m.JournalTab }))
);
const LearnTab = React.lazy(() =>
  import('./components/LearnTab.tsx').then((m) => ({ default: m.LearnTab }))
);
const ResultsPage = React.lazy(() =>
  import('./components/ResultsPage.tsx').then((m) => ({ default: m.ResultsPage }))
);
const PerformancePage = React.lazy(() =>
  import('./components/PerformancePage.tsx').then((m) => ({ default: m.PerformancePage }))
);
const MyHistoryPage = React.lazy(() =>
  import('./components/MyHistoryPage.tsx').then((m) => ({ default: m.MyHistoryPage }))
);
const LegalPages = React.lazy(() =>
  import('./components/LegalPages.tsx').then((m) => ({ default: m.LegalPages }))
);
const PricingCheckoutView = React.lazy(() =>
  import('./components/PricingCheckoutView.tsx').then((m) => ({ default: m.PricingCheckoutView }))
);
const BillingPage = React.lazy(() =>
  import('./components/BillingPage.tsx').then((m) => ({ default: m.BillingPage }))
);
const InstallPage = React.lazy(() =>
  import('./components/InstallPage.tsx').then((m) => ({ default: m.InstallPage }))
);
const AboutPage = React.lazy(() =>
  import('./components/AboutPage.tsx').then((m) => ({ default: m.AboutPage }))
);
const BlogSection = React.lazy(() =>
  import('./components/BlogSection.tsx').then((m) => ({ default: m.BlogSection }))
);

function ViewLoader({ label = 'view' }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center min-h-[260px] text-slate-300 font-mono text-sm"
    >
      <div className="flex items-center gap-2.5 px-4 py-3 rounded-2xl bg-slate-900 border border-slate-800">
        <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping" aria-hidden="true" />
        <span>Loading {label}...</span>
      </div>
    </div>
  );
}

const VALID_COCKPIT_TABS: readonly CockpitTab[] = [
  'briefing',
  'scanner',
  'risk',
  'journal',
  'learn',
];

function getCockpitTabStorageKey(uid?: number | null): string {
  return `pulsetrade_cockpit_tab_${uid ?? 'guest'}`;
}

function readSavedCockpitTab(uid?: number | null): CockpitTab {
  if (typeof window === 'undefined') return 'briefing';
  try {
    const raw = localStorage.getItem(getCockpitTabStorageKey(uid)) as CockpitTab | null;
    if (raw && VALID_COCKPIT_TABS.includes(raw)) {
      return raw;
    }
  } catch {}
  return 'briefing';
}

const ONBOARDING_STORAGE_KEY = 'tickvere_onboarding_accepted';

export default function App() {
  const initialRoute = useMemo(() => {
    if (typeof window === 'undefined') {
      return { page: 'landing' as PageView, isNotFound: false };
    }
    return resolveRouteFromLocation({
      pathname: window.location.pathname,
      search: window.location.search,
      hash: window.location.hash,
    });
  }, []);

  const brand = useBrand();
  const [currentPage, setCurrentPage] = useState<PageView>(initialRoute.page);
  const [notFoundPath, setNotFoundPath] = useState<string>(() =>
    initialRoute.isNotFound && typeof window !== 'undefined' ? window.location.pathname : ''
  );
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>(
    initialRoute.authModal ?? null
  );
  const [user, setUser] = useState<UserProfile | null>(null);
  const [selectedArticle, setSelectedArticle] = useState<BlogArticle | null>(null);
  const [isVipRadarOpen, setIsVipRadarOpen] = useState<boolean>(false);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState<boolean>(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState<boolean>(false);
  const [isHeaderAssetPickerOpen, setIsHeaderAssetPickerOpen] = useState<boolean>(false);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState<boolean>(false);
  const [unreadAlertsCount, setUnreadAlertsCount] = useState<number>(0);
  const lastAlertEvalRef = useRef<number>(0);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const headerAssetPickerRef = useRef<HTMLDivElement | null>(null);

  const closeHeaderAssetPicker = useCallback(() => {
    setIsHeaderAssetPickerOpen(false);
  }, []);

  useFocusTrap(isHeaderAssetPickerOpen, headerAssetPickerRef, closeHeaderAssetPicker);

  // Broker & Referral Integration State
  const [brokersSettings, setBrokersSettings] = useState<BrokersSettings>(getBrokersSettings());

  useEffect(() => {
    fetchRemoteBrokersSettings().then((cfg) => {
      if (cfg) setBrokersSettings(cfg);
    });
    const handleBrokersChanged = (e: any) => {
      if (e.detail) setBrokersSettings(e.detail);
    };
    window.addEventListener('pulsetrade_brokers_changed', handleBrokersChanged);
    return () => window.removeEventListener('pulsetrade_brokers_changed', handleBrokersChanged);
  }, []);

  // Detect on-screen virtual keyboard so mobile bottom navigation stays out of the way
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let baselineHeight = window.innerHeight;

    const evaluateKeyboard = () => {
      const active = document.activeElement as HTMLElement | null;
      const activeTag = active?.tagName || '';
      const activeType = active instanceof HTMLInputElement ? active.type : '';
      const vvHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      if (window.innerHeight > baselineHeight && !activeTag) {
        baselineHeight = window.innerHeight;
      }
      setIsKeyboardOpen(
        isLikelyOnScreenKeyboardOpen({
          layoutViewportHeight: baselineHeight,
          visualViewportHeight: vvHeight,
          activeTagName: activeTag,
          activeInputType: activeType,
        })
      );
    };

    const handleFocusOut = () => {
      window.setTimeout(evaluateKeyboard, 120);
    };

    window.visualViewport?.addEventListener('resize', evaluateKeyboard);
    window.addEventListener('focusin', evaluateKeyboard);
    window.addEventListener('focusout', handleFocusOut);
    return () => {
      window.visualViewport?.removeEventListener('resize', evaluateKeyboard);
      window.removeEventListener('focusin', evaluateKeyboard);
      window.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  // Close profile menu on outside click or Escape key
  useEffect(() => {
    if (!isProfileMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setIsProfileMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isProfileMenuOpen]);

  const [cockpitTab, setCockpitTab] = useState<CockpitTab>(() => readSavedCockpitTab(null));

  // Restore user's last cockpit tab when auth state changes
  useEffect(() => {
    setCockpitTab(readSavedCockpitTab(user?.id ?? null));
  }, [user?.id]);

  const handleCockpitTabChange = useCallback(
    (tab: CockpitTab) => {
      setCockpitTab(tab);
      try {
        localStorage.setItem(getCockpitTabStorageKey(user?.id ?? null), tab);
      } catch {}
    },
    [user?.id]
  );

  const [legalInitialTab, setLegalInitialTab] = useState<LegalTab>('terms');
  const [resumePayment, setResumePayment] = useState<NowPaymentsPayment | null>(null);
  const [postPaymentBanner, setPostPaymentBanner] = useState<string | null>(null);

  const navigateToPage = useCallback((page: PageView) => {
    if (page === 'terms' || page === 'privacy' || page === 'risk' || page === 'cookies') {
      setLegalInitialTab(page);
    }
    setNotFoundPath('');
    setCurrentPage(page);
    setIsProfileMenuOpen(false);
    if (typeof window !== 'undefined' && window.history?.pushState) {
      if (page === 'results' && window.location.pathname !== '/results') {
        window.history.pushState({ page: 'results' }, '', '/results');
      } else if (page === 'install' && window.location.pathname !== '/install') {
        window.history.pushState({ page: 'install' }, '', '/install');
      } else if (page === 'billing' && window.location.pathname !== '/billing') {
        window.history.pushState({ page: 'billing' }, '', '/billing');
      } else if (page === 'history' && window.location.pathname !== '/history') {
        window.history.pushState({ page: 'history' }, '', '/history');
      } else if (
        page !== 'results' &&
        page !== 'install' &&
        page !== 'billing' &&
        page !== 'history' &&
        page !== 'not-found' &&
        window.location.pathname !== '/'
      ) {
        window.history.pushState({ page }, '', '/');
      }
    }
  }, []);

  const openRefundPolicy = useCallback(() => {
    setLegalInitialTab('refund');
    navigateToPage('terms');
  }, [navigateToPage]);

  // Keep browser URL synced when leaving /results, /install, /billing, /history, or an unknown path
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      currentPage !== 'results' &&
      currentPage !== 'install' &&
      currentPage !== 'billing' &&
      currentPage !== 'history' &&
      currentPage !== 'not-found' &&
      (window.location.pathname === '/results' ||
        window.location.pathname === '/install' ||
        window.location.pathname === '/billing' ||
        window.location.pathname === '/history') &&
      window.history?.replaceState
    ) {
      window.history.replaceState({ page: currentPage }, '', '/');
    }
  }, [currentPage]);

  // Listen to browser history popstate for path + ?view= routes & 404 fallback
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const resolved = resolveRouteFromLocation({
        pathname: window.location.pathname,
        search: window.location.search,
        hash: window.location.hash,
      });
      setCurrentPage(resolved.page);
      setNotFoundPath(resolved.isNotFound ? window.location.pathname : '');
      if (resolved.authModal) {
        setAuthModalMode(resolved.authModal);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // 3-screen first-run onboarding trigger when entering cockpit
  useEffect(() => {
    try {
      const accepted = localStorage.getItem(ONBOARDING_STORAGE_KEY);
      if (accepted !== 'true' && currentPage === 'cockpit') {
        setIsOnboardingOpen(true);
      }
    } catch {}
  }, [currentPage]);

  const handleCompleteOnboarding = () => {
    setIsOnboardingOpen(false);
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, 'true');
    } catch {}
  };

  // Dynamic Branding, Maintenance Banner & Platform Settings
  const [siteSettings, setSiteSettings] = useState<SiteSettings>(getSiteSettings());
  const [maintenanceBanner, setMaintenanceBanner] = useState<MaintenanceBannerConfig>(() =>
    getMaintenanceBanner()
  );
  const [bannerDismissed, setBannerDismissed] = useState<boolean>(false);
  const [creditCosts, setCreditCosts] = useState<CreditCostsConfig>(DEFAULT_CREDIT_COSTS);
  const [scannerLimits, setScannerLimits] = useState<ScannerLimitsConfig>(DEFAULT_SCANNER_LIMITS);

  // Sync per-page title, description, canonical link, and Organization JSON-LD
  useEffect(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://tickvere.com';
    const meta = buildPageSeoMeta({
      page: currentPage,
      isNotFound: currentPage === 'not-found',
      brand: {
        siteName: brand.siteName || siteSettings.siteName,
        tagline: brand.tagline || siteSettings.siteTagline,
      },
      origin,
      pathname: notFoundPath || (typeof window !== 'undefined' ? window.location.pathname : '/'),
    });
    applyPageSeoMeta(meta);
  }, [
    currentPage,
    notFoundPath,
    brand.siteName,
    brand.tagline,
    siteSettings.siteName,
    siteSettings.siteTagline,
  ]);

  // Trading engine states
  const [activeAsset, setActiveAsset] = useState<AssetConfig>(() => getDefaultActiveAsset());
  const [currentPrice, setCurrentPrice] = useState<number>(0);
  const [liveTicks, setLiveTicks] = useState<number[]>([]);
  const [credits, setCredits] = useState<number>(10);
  const [isVIP, setIsVIP] = useState<boolean>(false);
  const [onlineUsers, setOnlineUsers] = useState<number>(1);
  const [isFeedActive, setIsFeedActive] = useState<boolean>(true);
  const [feedHealthStatus, setFeedHealthStatus] = useState<string>('CONNECTING');
  const [tickAgeSeconds, setTickAgeSeconds] = useState<number | undefined>(undefined);
  const [activeChartSignal, setActiveChartSignal] = useState<EngineChartSignal | null>(null);
  const [activeMarketContext, setActiveMarketContext] = useState<MarketContextSummary | null>(null);
  const [activeAnalysisProfile, setActiveAnalysisProfile] = useState<AnalysisProfile>('BINARY_QUICK');
  const [cockpitConditions, setCockpitConditions] = useState<ConditionsAssessment | null>(null);
  const [conditionsExpanded, setConditionsExpanded] = useState<boolean>(true);
  const [briefingD1Candles, setBriefingD1Candles] = useState<Candle[]>([]);
  const [briefingCandleCounts, setBriefingCandleCounts] = useState<{
    m15: number;
    h1: number;
    h4: number;
    d1: number;
  }>({ m15: 0, h1: 0, h4: 0, d1: 0 });
  const [briefingEvents, setBriefingEvents] = useState<MarketEventItem[]>([]);
  const [briefingLoading, setBriefingLoading] = useState<boolean>(false);
  const [briefingNowMs, setBriefingNowMs] = useState<number>(() => Date.now());
  const [briefingLastUpdatedMs, setBriefingLastUpdatedMs] = useState<number>(() => Date.now());
  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([]);
  const [riskLimits, setRiskLimits] = useState<{
    dailyLossLimitCount: number | null;
    dailyLossLimitUsd: number | null;
    lossStreakBreak: number | null;
  }>(() => ({
    dailyLossLimitCount: getUserDailyLossLimitCount(),
    dailyLossLimitUsd: getUserDailyLossLimitUsd(),
    lossStreakBreak: getUserLossStreakBreak(),
  }));
  const currentPriceRef = useRef<number>(currentPrice);
  currentPriceRef.current = currentPrice;
  const tickAgeSecondsRef = useRef<number | undefined>(tickAgeSeconds);
  tickAgeSecondsRef.current = tickAgeSeconds;

  // Keep user risk limits synchronized with profile and browser events
  useEffect(() => {
    const syncFromStorage = () => {
      setRiskLimits({
        dailyLossLimitCount: getUserDailyLossLimitCount(),
        dailyLossLimitUsd: getUserDailyLossLimitUsd(),
        lossStreakBreak: getUserLossStreakBreak(),
      });
    };
    window.addEventListener('pulsetrade_risk_limits_changed', syncFromStorage);
    window.addEventListener('pulsetrade_daily_loss_limit_changed', syncFromStorage);
    return () => {
      window.removeEventListener('pulsetrade_risk_limits_changed', syncFromStorage);
      window.removeEventListener('pulsetrade_daily_loss_limit_changed', syncFromStorage);
    };
  }, []);

  useEffect(() => {
    const tp = user?.trading_profile;
    if (!tp) return;
    if (tp.dailyLossLimitCount !== undefined) {
      saveUserDailyLossLimitCount(tp.dailyLossLimitCount ?? null);
    }
    if (tp.dailyLossLimitUsd !== undefined) {
      saveUserDailyLossLimitUsd(tp.dailyLossLimitUsd ?? null);
    }
    if (tp.lossStreakBreak !== undefined) {
      saveUserLossStreakBreak(tp.lossStreakBreak ?? null);
    }
  }, [
    user?.id,
    user?.trading_profile?.dailyLossLimitCount,
    user?.trading_profile?.dailyLossLimitUsd,
    user?.trading_profile?.lossStreakBreak,
  ]);

  // Load authenticated user's private journal entries for Conditions Gate & Journal tab
  useEffect(() => {
    if (!user?.id) {
      setJournalEntries([]);
      return;
    }
    let cancelled = false;
    fetchJournalEntries(user.id)
      .then((res) => {
        if (!cancelled && res.success) {
          setJournalEntries(res.entries);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const cockpitUserState = useMemo<ConditionsUserState>(() => {
    const counters = computeJournalRiskCounters(journalEntries, briefingNowMs);
    return {
      consecutiveLosses: counters.consecutiveLosses,
      lossStreakBreak: riskLimits.lossStreakBreak,
      dailyLossesCount: counters.dailyLossesCount,
      dailyLossLimitCount: riskLimits.dailyLossLimitCount,
      dailyLossUsd: counters.dailyLossUsd,
      dailyLossLimitUsd: riskLimits.dailyLossLimitUsd,
    };
  }, [journalEntries, briefingNowMs, riskLimits]);

  const cockpitUserStateRef = useRef<ConditionsUserState>(cockpitUserState);
  cockpitUserStateRef.current = cockpitUserState;

  const handleClearChartSignal = useCallback(() => {
    setActiveChartSignal(null);
  }, []);

  const handleFeedStatusChange = useCallback(
    (active: boolean, status: string, ageSec?: number) => {
      setIsFeedActive(active);
      setFeedHealthStatus(status);
      if (typeof ageSec === 'number') setTickAgeSeconds(ageSec);
    },
    []
  );

  // Clear chart signal & context when active asset changes, and sync chart diagnostics symbol
  useEffect(() => {
    setActiveChartSignal(null);
    setActiveMarketContext(null);
    setBriefingD1Candles([]);
    setBriefingCandleCounts({ m15: 0, h1: 0, h4: 0, d1: 0 });
    reportChartDiagnostics({ activeSymbol: activeAsset.symbol });
  }, [activeAsset.symbol]);

  // 60-second Cockpit data refresh (keeps Market Briefing & Conditions current even when Setup Scanner tab is inactive)
  useEffect(() => {
    if (currentPage !== 'cockpit') return;
    let cancelled = false;

    const refreshBriefingData = async (isInitial: boolean) => {
      if (isInitial) {
        setBriefingLoading(true);
      }
      try {
        const [m15Candles, h1Candles, h4Candles, d1Candles, events, remoteCfg] = await Promise.all([
          getOrFetchCandles(activeAsset.symbol, '15m', 160).catch(() => [] as Candle[]),
          getOrFetchCandles(activeAsset.symbol, '1h', 1400).catch(() => [] as Candle[]),
          getOrFetchCandles(activeAsset.symbol, '4h', 120).catch(() => [] as Candle[]),
          getOrFetchCandles(activeAsset.symbol, '1d', 90).catch(() => [] as Candle[]),
          fetchUpcomingMarketEvents(24).catch(() => []),
          fetchRemoteConditionsConfig().catch(() => null),
        ]);
        if (cancelled) return;

        const nowMs = Date.now();
        const spotForCtx = currentPriceRef.current > 0 ? currentPriceRef.current : null;
        const ctx = computeMarketContext({
          asset: activeAsset,
          currentPrice: spotForCtx,
          m15Candles,
          h1Candles,
          h4Candles,
          d1Candles,
          nowSec: Math.floor(nowMs / 1000),
        });
        const cond = assessConditions({
          asset: activeAsset,
          platformProfile: activeAnalysisProfile,
          feedStatus: feedHealthStatus,
          tickAgeSeconds: tickAgeSecondsRef.current,
          nowMs,
          marketContext: ctx,
          upcomingEvents: events,
          userState: cockpitUserStateRef.current,
          config: remoteCfg || getConditionsConfig(),
        });

        setActiveMarketContext(ctx);
        setBriefingD1Candles(d1Candles);
        setBriefingCandleCounts({
          m15: m15Candles.length,
          h1: h1Candles.length,
          h4: h4Candles.length,
          d1: d1Candles.length,
        });
        setBriefingEvents(events);
        setCockpitConditions(cond);
        setBriefingNowMs(nowMs);
        setBriefingLastUpdatedMs(nowMs);
      } finally {
        if (!cancelled) {
          setBriefingLoading(false);
        }
      }
    };

    refreshBriefingData(true);
    const intervalId = window.setInterval(() => {
      refreshBriefingData(false);
    }, 60_000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [currentPage, activeAsset, activeAnalysisProfile, feedHealthStatus]);

  const liveBriefingConditions = useMemo<ConditionsAssessment>(() => {
    return assessConditions({
      asset: activeAsset,
      platformProfile: cockpitTab === 'scanner' ? activeAnalysisProfile : 'MT5',
      feedStatus: feedHealthStatus,
      tickAgeSeconds,
      nowMs: briefingNowMs,
      marketContext: activeMarketContext,
      upcomingEvents: briefingEvents,
      userState: cockpitUserState,
      config: getConditionsConfig(),
    });
  }, [
    activeAsset,
    cockpitTab,
    activeAnalysisProfile,
    feedHealthStatus,
    tickAgeSeconds,
    briefingNowMs,
    activeMarketContext,
    briefingEvents,
    cockpitUserState,
  ]);

  const marketBriefing = useMemo(() => {
    return buildMarketBriefing({
      asset: activeAsset,
      spot: currentPrice > 0 ? currentPrice : null,
      marketContext: activeMarketContext,
      conditions: liveBriefingConditions,
      upcomingEvents: briefingEvents,
      nowMs: briefingNowMs,
      lastUpdatedMs: briefingLastUpdatedMs,
      feedStatus: feedHealthStatus,
      d1Candles: briefingD1Candles,
      candleCounts: briefingCandleCounts,
    });
  }, [
    activeAsset,
    currentPrice,
    activeMarketContext,
    liveBriefingConditions,
    briefingEvents,
    briefingNowMs,
    briefingLastUpdatedMs,
    feedHealthStatus,
    briefingD1Candles,
    briefingCandleCounts,
  ]);

  // Auto-clear chart signal when validity window expires or MT5 invalidation level triggers
  useEffect(() => {
    if (!activeChartSignal || activeChartSignal.direction === 'WAIT') return;
    if (isChartSignalExpiredOrInvalidated(activeChartSignal, currentPrice, Date.now())) {
      setActiveChartSignal(null);
      return;
    }
    const timer = window.setInterval(() => {
      if (isChartSignalExpiredOrInvalidated(activeChartSignal, currentPrice, Date.now())) {
        setActiveChartSignal(null);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [activeChartSignal, currentPrice]);

  const isDebugMode =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1';

  const [stats, setStats] = useState<SessionStats>({
    total: 0,
    wins: 0,
    losses: 0,
    winRate: null,
  });

  // Check initial user authentication & VIP 30-day status via Supabase Auth
  const referralClaimedUserRef = useRef<number | null>(null);
  const currentUserIdRef = useRef<number | null>(null);
  useEffect(() => {
    currentUserIdRef.current = user?.id ?? null;
  }, [user?.id]);

  useEffect(() => {
    let isMounted = true;

    const claimPendingReferralIfAny = async (profile: UserProfile) => {
      if (referralClaimedUserRef.current === profile.id) return;
      referralClaimedUserRef.current = profile.id;
      const claimRes = await claimReferralBonusWithSupabase();
      if (isMounted && claimRes.granted && typeof claimRes.newCredits === 'number') {
        setCredits(claimRes.newCredits);
        setUser((prev) =>
          prev && prev.id === profile.id ? { ...prev, credits: claimRes.newCredits! } : prev
        );
      }
    };

    const checkAuthStatus = async () => {
      try {
        const supaUser = await getCurrentSupabaseUser();
        if (isMounted && supaUser) {
          setUser(supaUser);
          setCredits(supaUser.credits);
          setIsVIP(Boolean(supaUser.is_vip));
          void claimPendingReferralIfAny(supaUser);
          return;
        }
      } catch {
        // Silently ignore missing auth session on public views
      }
    };

    checkAuthStatus();

    // Listen to Supabase Auth state changes across tabs/devices in real time
    const client = getSupabaseClient();
    if (client) {
      const { data: authListener } = client.auth.onAuthStateChange(async (event, session) => {
        if (!isMounted) return;
        if (event === 'PASSWORD_RECOVERY') {
          setAuthModalMode('reset-password');
        } else if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
          if (session?.user) {
            const freshUser = await getCurrentSupabaseUser();
            if (isMounted && freshUser) {
              setUser(freshUser);
              setCredits(freshUser.credits);
              setIsVIP(Boolean(freshUser.is_vip));
              if (event === 'SIGNED_IN') {
                void claimPendingReferralIfAny(freshUser);
              }
            }
          }
        } else if (event === 'SIGNED_OUT') {
          clearScopedSignalHistory(currentUserIdRef.current);
          referralClaimedUserRef.current = null;
          setUser(null);
          setCredits(10);
          setIsVIP(false);
        }
      });

      return () => {
        isMounted = false;
        authListener?.subscription.unsubscribe();
      };
    }

    return () => {
      isMounted = false;
    };
  }, []);

  // Evaluate VIP watchlist alerts on app open / foreground fallback
  useEffect(() => {
    if (!user || !(user.is_vip || isVIP || user.role === 'ADMIN')) {
      setUnreadAlertsCount(0);
      return;
    }

    const triggerAlertCheck = () => {
      const now = Date.now();
      if (now - lastAlertEvalRef.current < 120_000) return;
      lastAlertEvalRef.current = now;

      const headers = getAuthHeaders();
      if (!headers.Authorization) return;

      fetch('/api/alerts/evaluate', {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.ok) {
            fetch('/api/alerts', { headers })
              .then((ar) => (ar.ok ? ar.json() : null))
              .then((alData) => {
                if (alData?.ok && Array.isArray(alData.events)) {
                  setUnreadAlertsCount(alData.events.filter((e: any) => !e.read_at).length);
                }
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
    };

    triggerAlertCheck();
    const onVisible = () => {
      if (document.visibilityState === 'visible') triggerAlertCheck();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [user?.id, user?.is_vip, user?.role, isVIP]);

  // Live dynamic presence tracking: connects to Supabase active_sessions via presence_ping RPC (25s + jitter)
  useEffect(() => {
    let sessionId = '';
    try {
      sessionId = localStorage.getItem('pulsetrade_session_id') || '';
      if (!sessionId) {
        sessionId = 'sess_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now();
        localStorage.setItem('pulsetrade_session_id', sessionId);
      }
    } catch {
      sessionId = 'sess_' + Date.now();
    }

    let timerId: NodeJS.Timeout | null = null;
    let isCancelled = false;

    const fetchHeartbeat = async () => {
      try {
        const presenceCount = await sendSupabasePresence(sessionId, user?.id || null, activeAsset.symbol);
        if (!isCancelled && typeof presenceCount === 'number' && presenceCount > 0) {
          setOnlineUsers(presenceCount);
        }
      } catch {
        // Silently handled
      }
    };

    const scheduleNext = () => {
      if (isCancelled) return;
      // 25s heartbeat with +/- 2000ms jitter
      const jitterMs = 25000 + Math.floor((Math.random() - 0.5) * 4000);
      timerId = setTimeout(async () => {
        await fetchHeartbeat();
        scheduleNext();
      }, jitterMs);
    };

    // Immediate initial ping
    fetchHeartbeat();
    scheduleNext();

    // Trigger immediate ping upon tab returning to foreground
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        fetchHeartbeat();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isCancelled = true;
      if (timerId) clearTimeout(timerId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user?.id, activeAsset.symbol]);

  // Synchronize dynamic site settings, branding & maintenance banner
  useEffect(() => {
    loadBrandOnce().then((s) => {
      setSiteSettings(s);
      applyDocumentBranding(s);
    });
    fetchRemoteMaintenanceBanner()
      .then((m) => setMaintenanceBanner(m))
      .catch(() => {});

    const handleSettingsChange = (e: any) => {
      if (e.detail) {
        setSiteSettings(e.detail);
        applyDocumentBranding(e.detail);
      }
    };
    const handleMaintenanceChange = (e: Event) => {
      const detail = (e as CustomEvent<MaintenanceBannerConfig>)?.detail;
      if (detail) {
        setMaintenanceBanner(detail);
      }
    };

    window.addEventListener('pulsetrade_settings_changed', handleSettingsChange as EventListener);
    window.addEventListener('tickvere_maintenance_banner_changed', handleMaintenanceChange);
    return () => {
      window.removeEventListener('pulsetrade_settings_changed', handleSettingsChange as EventListener);
      window.removeEventListener('tickvere_maintenance_banner_changed', handleMaintenanceChange);
    };
  }, []);

  // Synchronize remote credit costs & scanner tier rules
  useEffect(() => {
    fetchRemoteCreditCostsAndLimits()
      .then((rules) => {
        setCreditCosts(rules.creditCosts);
        setScannerLimits(rules.scannerLimits);
      })
      .catch(() => {});

    const handleProductRulesChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ creditCosts?: CreditCostsConfig; scannerLimits?: ScannerLimitsConfig }>)?.detail;
      if (detail?.creditCosts) setCreditCosts(detail.creditCosts);
      if (detail?.scannerLimits) setScannerLimits(detail.scannerLimits);
    };
    window.addEventListener('pulsetrade_product_rules_changed', handleProductRulesChanged);
    return () => window.removeEventListener('pulsetrade_product_rules_changed', handleProductRulesChanged);
  }, []);

  // Handle credit deduction per signal in database
  const handleDeductCredit = async (): Promise<boolean> => {
    if (!user) {
      setAuthModalMode('login');
      return false;
    }
    if (isVIP || user.is_vip) return true;
    if (credits <= 0) {
      setCurrentPage('pricing');
      return false;
    }

    const res = await deductCreditWithSupabase(user);
    if (res.success) {
      setCredits(res.credits);
      setUser({ ...user, credits: res.credits });
      return true;
    }
    setCurrentPage('pricing');
    return false;
  };

  const handleLogOutcome = useCallback((outcome: 'WIN' | 'LOSS', _signal: SignalData) => {
    setStats((prev) => {
      const wins = outcome === 'WIN' ? prev.wins + 1 : prev.wins;
      const losses = outcome === 'LOSS' ? prev.losses + 1 : prev.losses;
      const total = wins + losses;
      const winRate = total > 0 ? parseFloat(((wins / total) * 100).toFixed(1)) : null;
      return { total, wins, losses, winRate };
    });
  }, []);

  const handleUserUpdated = (updatedUser: UserProfile | null) => {
    const previousUserId = user?.id ?? null;
    setUser(updatedUser);
    if (updatedUser) {
      setCredits(updatedUser.credits);
      setIsVIP(Boolean(updatedUser.is_vip));
      // Auto-route to Trading Cockpit as default post-login destination
      setCurrentPage('cockpit');
    } else {
      clearScopedSignalHistory(previousUserId);
      referralClaimedUserRef.current = null;
      setCredits(10);
      setIsVIP(false);
      try {
        sessionStorage.removeItem(DERIV_SESSION_TOKEN_KEY);
      } catch {
        // Silently handled
      }
    }
  };

  return (
    <div className="min-h-screen min-h-dvh w-full max-w-full overflow-x-hidden bg-slate-950 text-slate-100 font-sans antialiased selection:bg-emerald-500 selection:text-slate-950 flex flex-col justify-between">
      {/* Global Maintenance Banner (Controlled via app_settings.maintenance_banner) */}
      {maintenanceBanner.enabled && maintenanceBanner.message && (
        <div
          role="status"
          aria-live="polite"
          data-testid="maintenance-banner"
          className={`border-b px-4 py-2.5 text-sm font-sans flex items-center justify-center gap-2 ${
            maintenanceBanner.severity === 'warning'
              ? 'bg-amber-950/90 border-amber-500/50 text-amber-100'
              : 'bg-sky-950/90 border-sky-500/50 text-sky-100'
          }`}
        >
          <span aria-hidden="true" className="font-bold shrink-0">
            {maintenanceBanner.severity === 'warning' ? '⚠' : 'ℹ'}
          </span>
          <span className="font-mono font-bold uppercase text-xs tracking-wider shrink-0">
            {maintenanceBanner.severity === 'warning' ? 'Maintenance:' : 'Notice:'}
          </span>
          <span className="font-medium text-center">{maintenanceBanner.message}</span>
        </div>
      )}

      {/* Top Announcement Banner (Configurable in Admin) */}
      {siteSettings.bannerEnabled && siteSettings.bannerText && !bannerDismissed && (
        <div className="bg-gradient-to-r from-amber-500/20 via-emerald-500/20 to-amber-500/20 border-b border-amber-500/30 px-3 py-1.5 text-sm font-mono flex items-center justify-between text-amber-100">
          <div className="max-w-6xl mx-auto flex items-center gap-2 overflow-hidden text-ellipsis whitespace-nowrap">
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0" aria-hidden="true" />
            <span className="font-bold truncate">{siteSettings.bannerText}</span>
          </div>
          <button
            type="button"
            aria-label="Dismiss announcement banner"
            onClick={() => setBannerDismissed(true)}
            className="text-amber-300 hover:text-white shrink-0 px-2 font-bold min-h-[36px]"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top Floating Market Radar */}
      <ErrorBoundary variant="panel" panelName="Market Schedule Bar">
        <MarketRadar />
      </ErrorBoundary>

      {/* Compact Mobile-First Header: Logo, Asset Picker, Status Pill, Desktop Top Nav, Profile Menu */}
      <header className="sticky top-0 z-40 bg-slate-950/95 backdrop-blur-md border-b border-slate-800/80 px-3 sm:px-6 py-2 pt-[max(env(safe-area-inset-top,0px),8px)]">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-2">
          {/* Left: Logo + Header Asset Picker Trigger */}
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => navigateToPage('landing')}
              className="flex items-center gap-2 min-h-[44px] pr-1 rounded-xl text-left cursor-pointer select-none group shrink-0"
              title={`${siteSettings.siteName} Overview`}
            >
              {siteSettings.logoUrl ? (
                <div className="w-8 h-8 rounded-xl bg-slate-900 border border-slate-700 flex items-center justify-center overflow-hidden p-1 shadow-sm">
                  <img
                    src={siteSettings.logoUrl}
                    alt={siteSettings.siteName}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              ) : (
                <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-slate-950 font-black shadow-sm">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                </div>
              )}
              <span className="font-black text-sm sm:text-base font-mono tracking-wider text-white hidden sm:inline">
                {siteSettings.siteName}
              </span>
            </button>

            <button
              type="button"
              data-testid="header-asset-picker-btn"
              onClick={() => setIsHeaderAssetPickerOpen(true)}
              className="min-h-[44px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-white text-xs sm:text-sm font-mono font-bold flex items-center gap-1.5 transition cursor-pointer min-w-0 max-w-[145px] sm:max-w-[190px]"
              title="Switch market asset"
            >
              <span className="truncate">{activeAsset.name}</span>
              <svg className="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>

          {/* Center (Desktop >= 768px): 5-item Top Navigation */}
          <nav
            aria-label="Desktop Navigation"
            data-testid="desktop-top-nav"
            className="hidden md:flex items-center gap-1 font-mono text-sm"
          >
            {COCKPIT_NAV_ITEMS.map((item) => {
              const isActive = currentPage === 'cockpit' && cockpitTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`cockpit-tab-${item.id}`}
                  onClick={() => {
                    handleCockpitTabChange(item.id);
                    navigateToPage('cockpit');
                  }}
                  className={`min-h-[44px] px-3 py-2 rounded-xl text-sm font-bold transition cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-slate-300 hover:text-white hover:bg-slate-900 border border-transparent'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Right: Compact Status Pill + Top-Right Profile Menu */}
          <div data-tour="credits-control" className="flex items-center gap-2 font-mono shrink-0 relative" ref={profileMenuRef}>
            {/* Feed Status Pill */}
            <button
              type="button"
              onClick={() => {
                handleCockpitTabChange('briefing');
                navigateToPage('cockpit');
              }}
              data-testid="header-status-pill"
              className={`min-h-[44px] px-2.5 py-1.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                isFeedActive
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : feedHealthStatus === 'MARKET_CLOSED'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : feedHealthStatus === 'IDLE'
                  ? 'bg-slate-900 border-slate-700 text-slate-300'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}
              title={`Feed status: ${feedHealthStatus}`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isFeedActive
                    ? 'bg-emerald-400 animate-pulse'
                    : feedHealthStatus === 'MARKET_CLOSED'
                    ? 'bg-amber-400'
                    : feedHealthStatus === 'IDLE'
                    ? 'bg-slate-400'
                    : 'bg-rose-500'
                }`}
              />
              <span>
                {isFeedActive
                  ? 'LIVE'
                  : feedHealthStatus === 'MARKET_CLOSED'
                  ? 'CLOSED'
                  : feedHealthStatus === 'IDLE'
                  ? 'IDLE'
                  : 'SYNC'}
              </span>
            </button>

            {/* Profile Menu Trigger */}
            <button
              type="button"
              data-testid="profile-menu-trigger"
              aria-haspopup="menu"
              aria-expanded={isProfileMenuOpen}
              onClick={() => setIsProfileMenuOpen((prev) => !prev)}
              className="min-h-[44px] px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition cursor-pointer"
              title="Account, Pricing, Results, Install & Settings"
            >
              <svg className="w-4 h-4 text-emerald-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
              <span className="max-w-[78px] truncate">
                {user ? user.username : 'Account'}
              </span>
              <svg className="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {/* Top-Right Profile Menu Dropdown (Account, Pricing, Results, Install, Admin + secondary links) */}
            {isProfileMenuOpen && (
              <div
                role="menu"
                aria-label="Profile Menu"
                data-testid="profile-menu-dropdown"
                className="absolute right-0 top-full mt-2 w-72 max-w-[calc(100vw-24px)] rounded-2xl bg-slate-900 border border-slate-700/90 shadow-2xl p-2 z-50 space-y-1 font-sans text-sm"
              >
                {/* Account Status & Sign In / Manage */}
                <div className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-white truncate">
                      {user ? user.username : 'Guest session'}
                    </span>
                    <span
                      data-tour="credits-badge"
                      className={`text-xs font-mono font-bold px-2 py-0.5 rounded-lg border ${
                        user?.is_vip || isVIP
                          ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                          : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      }`}
                    >
                      {user?.is_vip || isVIP ? `★ VIP ${user?.vip_days_left ?? 30}d` : `${credits} CR`}
                    </span>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsProfileMenuOpen(false);
                      setAuthModalMode(user ? 'profile' : 'login');
                    }}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-white text-sm font-semibold text-left transition cursor-pointer"
                  >
                    {user ? 'Account & Profile' : 'Sign In / Create Account'}
                  </button>
                </div>

                {/* Primary Profile Menu Routes: Pricing, Credits & billing, Results, Install, Admin */}
                <button
                  type="button"
                  role="menuitem"
                  data-tour="pricing-btn"
                  onClick={() => navigateToPage('pricing')}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-left font-semibold transition cursor-pointer flex items-center justify-between ${
                    currentPage === 'pricing'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  <span>Pricing</span>
                  <span className="text-xs font-mono text-emerald-400">VIP &amp; Credits</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => navigateToPage('billing')}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-left font-semibold transition cursor-pointer flex items-center justify-between ${
                    currentPage === 'billing'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  <span>Credits &amp; billing</span>
                  <span className="text-xs font-mono text-slate-400">/billing</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => navigateToPage('results')}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-left font-semibold transition cursor-pointer flex items-center justify-between ${
                    currentPage === 'results'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  <span>Results</span>
                  <span className="text-xs font-mono text-slate-400">/results</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => navigateToPage('install')}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-left font-semibold transition cursor-pointer flex items-center justify-between ${
                    currentPage === 'install'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  <span>Install</span>
                  <span className="text-xs font-mono text-slate-400">/install</span>
                </button>

                {user?.role === 'ADMIN' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => navigateToPage('admin')}
                    className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-left font-bold transition cursor-pointer flex items-center justify-between ${
                      currentPage === 'admin'
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                    }`}
                  >
                    <span>Admin</span>
                    <span className="text-xs font-mono">Portal</span>
                  </button>
                )}

                <div className="border-t border-slate-800 pt-1.5 space-y-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsProfileMenuOpen(false);
                      setIsVipRadarOpen(true);
                    }}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left text-slate-300 hover:text-white hover:bg-slate-800 text-sm transition cursor-pointer"
                  >
                    Market Radar
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-tour="help-btn"
                    onClick={() => {
                      setIsProfileMenuOpen(false);
                      setIsOnboardingOpen(true);
                    }}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl text-left text-slate-300 hover:text-white hover:bg-slate-800 text-sm transition cursor-pointer"
                  >
                    Quick Start Guide
                  </button>

                  <div className="grid grid-cols-2 gap-1 pt-1">
                    <button
                      type="button"
                      onClick={() => navigateToPage('landing')}
                      className="min-h-[44px] px-2.5 py-2 rounded-xl text-left text-sm text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                    >
                      Overview
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedArticle(null);
                        navigateToPage('blog');
                      }}
                      className="min-h-[44px] px-2.5 py-2 rounded-xl text-left text-sm text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                    >
                      Blog
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateToPage('about')}
                      className="min-h-[44px] px-2.5 py-2 rounded-xl text-left text-sm text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                    >
                      Methodology
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateToPage('performance')}
                      className="min-h-[44px] px-2.5 py-2 rounded-xl text-left text-sm text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                    >
                      Performance
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateToPage('history')}
                      className={`min-h-[44px] col-span-2 px-2.5 py-2 rounded-xl text-left text-sm font-semibold transition cursor-pointer flex items-center justify-between ${
                        currentPage === 'history'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'text-cyan-300 hover:text-white hover:bg-slate-800'
                      }`}
                    >
                      <span>My history</span>
                      <span className="text-xs font-mono text-slate-400">/history</span>
                    </button>
                  </div>

                  <div className="px-1 pt-1">
                    <PWAInstallButton className="w-full justify-center" />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Non-intrusive 30-day Dismissible Install Banner */}
      <InstallBanner onOpenInstallPage={() => navigateToPage('install')} />

      {/* Main Responsive View Container */}
      <main className="flex-1 w-full max-w-none md:max-w-6xl mx-0 md:mx-auto px-3 sm:px-4 py-2.5 sm:py-4 pb-28 md:pb-8 overflow-x-hidden">
        {isDebugMode && (
          <div className="mb-4">
            <ErrorBoundary variant="panel" panelName="Debug Diagnostics">
              <DebugDiagnosticsPanel />
            </ErrorBoundary>
          </div>
        )}
        {/* VIEW 1: LANDING PAGE */}
        {currentPage === 'landing' && (
          <LandingPage
            user={user}
            onGetStarted={() => setAuthModalMode('register')}
            onOpenLogin={() => setAuthModalMode('login')}
            onLaunchCockpit={() => navigateToPage('cockpit')}
            onSelectArticle={(article) => {
              setSelectedArticle(article);
              navigateToPage('blog');
            }}
            onNavigateToPricing={() => navigateToPage('pricing')}
            onNavigateToAbout={() => navigateToPage('about')}
            onNavigateToResults={() => navigateToPage('results')}
          />
        )}

        {/* VIEW 2: TRADING COCKPIT (The Mobile-First Cockpit) */}
        {currentPage === 'cockpit' && (() => {
          const resolvedConditions: ConditionsAssessment =
            cockpitTab === 'scanner' && cockpitConditions
              ? cockpitConditions
              : liveBriefingConditions;
          const pillTone =
            resolvedConditions.level === 'NOT_ADVISED'
              ? 'bg-rose-500/20 text-rose-200 border-rose-500/50 hover:bg-rose-500/30'
              : resolvedConditions.level === 'CAUTION'
              ? 'bg-amber-500/20 text-amber-200 border-amber-500/50 hover:bg-amber-500/30'
              : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30';

          return (
            <div className="max-w-2xl mx-auto space-y-3.5 animate-in fade-in duration-200">
              {/* Post-payment, VIP expiry, and low-credit banners */}
              <BillingNudgeBanner
                user={user}
                credits={credits}
                postPaymentBanner={postPaymentBanner}
                onDismissPostPayment={() => setPostPaymentBanner(null)}
                onOpenPricing={() => navigateToPage('pricing')}
              />

              {/* Quick Context Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-2xl px-3.5 py-2 font-mono text-xs sm:text-sm">
                <div className="flex flex-wrap items-center gap-2 text-slate-300">
                  <span className="font-bold text-white">
                    {COCKPIT_NAV_ITEMS.find((t) => t.id === cockpitTab)?.fullLabel || 'Market Briefing'}
                  </span>
                  <button
                    type="button"
                    data-testid="cockpit-conditions-pill"
                    data-condition-level={resolvedConditions.level}
                    onClick={() => {
                      setConditionsExpanded((prev) => (resolvedConditions.reasons.length > 0 ? !prev : true));
                      const el = document.getElementById('cockpit-conditions-banner');
                      el?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                    }}
                    title="Tap to toggle trading conditions details"
                    className={`min-h-[44px] sm:min-h-[36px] text-xs px-2.5 py-1 rounded-full font-mono font-black border cursor-pointer transition ${pillTone}`}
                  >
                    {resolvedConditions.level}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  {unreadAlertsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        handleCockpitTabChange('briefing');
                        const el = document.getElementById('vip-watchlist-alerts');
                        el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                      }}
                      className="min-h-[36px] text-xs bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2.5 py-1 rounded-full font-bold cursor-pointer"
                    >
                      {unreadAlertsCount} Alert{unreadAlertsCount === 1 ? '' : 's'}
                    </button>
                  )}
                  <span className="font-black text-emerald-400 font-mono">
                    {isVIP || user?.is_vip ? 'UNLIMITED' : `${credits} CR`}
                  </span>
                  {!isVIP && !user?.is_vip && (
                    <button
                      type="button"
                      onClick={() => navigateToPage('pricing')}
                      className="min-h-[44px] sm:min-h-[36px] text-xs bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 px-2.5 py-1 rounded-xl font-bold hover:bg-emerald-500/30 cursor-pointer"
                    >
                      + Top-Up
                    </button>
                  )}
                </div>
              </div>

              {/* Full-Width Trading Conditions Gate Banner at Top of Cockpit */}
              {(cockpitTab === 'briefing' || cockpitTab === 'scanner') && (
                <ErrorBoundary variant="panel" panelName="Trading Conditions" resetKey={activeAsset.symbol}>
                  <ConditionsBanner
                    assessment={resolvedConditions}
                    isExpanded={conditionsExpanded}
                    onToggleExpand={() => setConditionsExpanded((v) => !v)}
                    assetName={activeAsset.name}
                  />
                </ErrorBoundary>
              )}

              {/* Deriv WebSocket Ticker & Asset Switcher */}
              {(cockpitTab === 'briefing' || cockpitTab === 'scanner') && (
                <ErrorBoundary variant="panel" panelName="Price Chart & Feed" resetKey={activeAsset.symbol}>
                  <LiveTicker
                    activeAsset={activeAsset}
                    onAssetChange={setActiveAsset}
                    onPriceUpdate={setCurrentPrice}
                    onTicksUpdate={setLiveTicks}
                    isVIP={isVIP || Boolean(user?.is_vip)}
                    onOpenVipRadar={() => setIsVipRadarOpen(true)}
                    onFeedStatusChange={handleFeedStatusChange}
                    user={user}
                    signal={cockpitTab === 'scanner' ? activeChartSignal : null}
                    marketContext={activeMarketContext}
                    analysisProfile={activeAnalysisProfile}
                    onClearSignal={handleClearChartSignal}
                  />
                </ErrorBoundary>
              )}

              {/* TAB 1: MARKET BRIEFING (Default, free for everyone, 0 credits) */}
              {cockpitTab === 'briefing' && (
                <div className="space-y-4">
                  <ErrorBoundary variant="panel" panelName="Market Briefing" resetKey={`briefing:${activeAsset.symbol}`}>
                    <BriefingCard
                      briefing={marketBriefing}
                      marketContext={activeMarketContext}
                      isLoading={briefingLoading}
                      feedStatus={feedHealthStatus}
                      siteName={siteSettings.siteName}
                    />
                  </ErrorBoundary>
                  <div id="vip-watchlist-alerts">
                    <ErrorBoundary variant="panel" panelName="Watchlist & Alerts" resetKey={`alerts:${user?.id ?? 'guest'}`}>
                      <VipAlertsPanel
                        user={user}
                        isVIP={isVIP || Boolean(user?.is_vip)}
                        activeAsset={activeAsset}
                        currentPrice={currentPrice > 0 ? currentPrice : null}
                        onSelectAsset={setActiveAsset}
                        onOpenPricing={() => navigateToPage('pricing')}
                        onOpenAuth={(mode) => setAuthModalMode(mode)}
                        onUnreadCountChange={setUnreadAlertsCount}
                      />
                    </ErrorBoundary>
                  </div>
                </div>
              )}

              {/* TAB 2: SETUP SCANNER (EXPERIMENTAL) */}
              {cockpitTab === 'scanner' && (
                <ErrorBoundary variant="panel" panelName="Setup Scanner" resetKey={`scanner:${activeAsset.symbol}`}>
                  <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                    <div className="text-amber-200">
                      <span className="font-bold">Experimental Setup Scanner:</span> technical
                      pattern scan only, not a predictive guarantee.
                    </div>
                    <button
                      type="button"
                      onClick={() => navigateToPage('results')}
                      className="min-h-[44px] sm:min-h-0 flex items-center text-emerald-300 hover:underline font-bold cursor-pointer"
                    >
                      What our tests found (/results) &rarr;
                    </button>
                  </div>

                  <SignalEngine
                    activeAsset={activeAsset}
                    currentPrice={currentPrice}
                    credits={credits}
                    isVIP={isVIP || Boolean(user?.is_vip)}
                    onDeductCredit={handleDeductCredit}
                    onLogOutcome={handleLogOutcome}
                    stats={stats}
                    ticks={liveTicks}
                    user={user}
                    onOpenAuth={(mode) => setAuthModalMode(mode)}
                    onOpenVipRadar={() => setIsVipRadarOpen(true)}
                    isFeedActive={isFeedActive}
                    feedHealthStatus={feedHealthStatus}
                    tickAgeSeconds={tickAgeSeconds}
                    onSignalOutput={setActiveChartSignal}
                    onMarketContextUpdate={setActiveMarketContext}
                    onProfileChange={setActiveAnalysisProfile}
                    onConditionsChange={setCockpitConditions}
                    onNavigateToResults={() => navigateToPage('results')}
                    journalEntries={journalEntries}
                    creditCosts={creditCosts}
                    scannerLimits={scannerLimits}
                    onCreditsSync={(next) => {
                      setCredits(next);
                      setUser((prev) => (prev ? { ...prev, credits: next } : prev));
                    }}
                    onOpenPricing={() => navigateToPage('pricing')}
                    onOpenBilling={() => navigateToPage('billing')}
                    onOpenMyHistory={() => navigateToPage('history')}
                  />

                  <RiskAdvisor />
                </ErrorBoundary>
              )}

              {/* TAB 3: RISK TOOLKIT (Free for everyone) */}
              {cockpitTab === 'risk' && (
                <ErrorBoundary variant="panel" panelName="Risk Toolkit" resetKey={`risk:${activeAsset.symbol}`}>
                  <RiskToolkitTab
                    activeAsset={activeAsset}
                    currentPrice={currentPrice}
                    user={user}
                    onOpenAuth={(mode) => setAuthModalMode(mode)}
                    onUserProfileUpdated={(nextProfile) => {
                      setUser((prev) =>
                        prev ? { ...prev, trading_profile: nextProfile } : prev
                      );
                    }}
                  />
                </ErrorBoundary>
              )}

              {/* TAB 4: JOURNAL (Private per-user RLS table) */}
              {cockpitTab === 'journal' && (
                <ErrorBoundary variant="panel" panelName="Trade Journal" resetKey={`journal:${user?.id ?? 'guest'}`}>
                  <Suspense fallback={<ViewLoader label="Trade Journal" />}>
                    <JournalTab
                      user={user}
                      isVIP={isVIP || Boolean(user?.is_vip)}
                      activeAsset={activeAsset}
                      onOpenAuth={(mode) => setAuthModalMode(mode)}
                      onOpenPricing={() => navigateToPage('pricing')}
                      onEntriesChange={setJournalEntries}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}

              {/* TAB 5: LEARN (8 plain-English lessons + 3-question quizzes) */}
              {cockpitTab === 'learn' && (
                <ErrorBoundary variant="panel" panelName="Learn Center" resetKey={`learn:${user?.id ?? 'guest'}`}>
                  <div className="space-y-4">
                    <Suspense fallback={<ViewLoader label="Lessons" />}>
                      <LearnTab
                        user={user}
                        onLessonsReadChange={(lessonIds) => {
                          setUser((prev) =>
                            prev ? { ...prev, lessons_read: lessonIds } : prev
                          );
                        }}
                      />
                    </Suspense>

                    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2 font-mono text-sm">
                      <span className="text-slate-300">More study &amp; verification pages:</span>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedArticle(null);
                            navigateToPage('blog');
                          }}
                          className="min-h-[44px] py-2 px-3 rounded-xl bg-slate-950 border border-slate-700 text-slate-200 font-bold hover:bg-slate-800 transition cursor-pointer"
                        >
                          Research Blog
                        </button>
                        <button
                          type="button"
                          onClick={() => navigateToPage('about')}
                          className="min-h-[44px] py-2 px-3 rounded-xl bg-slate-950 border border-slate-700 text-slate-200 font-bold hover:bg-slate-800 transition cursor-pointer"
                        >
                          About &amp; Methodology
                        </button>
                        <button
                          type="button"
                          onClick={() => navigateToPage('results')}
                          className="min-h-[44px] py-2 px-3 rounded-xl bg-slate-950 border border-slate-700 text-emerald-300 font-bold hover:bg-slate-800 transition cursor-pointer"
                        >
                          View /results
                        </button>
                      </div>
                    </div>
                  </div>
                </ErrorBoundary>
              )}
            </div>
          );
        })()}

        {/* VIEW 3: EDUCATIONAL BLOG & SEO ACADEMY */}
        {currentPage === 'blog' && (
          <ErrorBoundary variant="panel" panelName="Research Blog" resetKey={currentPage}>
            <Suspense fallback={<ViewLoader label="Research Blog" />}>
              <BlogSection
                selectedArticle={selectedArticle}
                onSelectArticle={setSelectedArticle}
                onGetStarted={() => setAuthModalMode('register')}
                onLaunchCockpit={() => navigateToPage('cockpit')}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* VIEW 4: ABOUT & METHODOLOGY */}
        {currentPage === 'about' && (
          <ErrorBoundary variant="panel" panelName="About & Methodology" resetKey={currentPage}>
            <Suspense fallback={<ViewLoader label="Methodology" />}>
              <AboutPage
                onGetStarted={() => setAuthModalMode('register')}
                onLaunchCockpit={() => navigateToPage('cockpit')}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* VIEW 5: MEASURED PERFORMANCE & STATISTICAL AUDIT */}
        {currentPage === 'performance' && (
          <ErrorBoundary variant="panel" panelName="Public Performance Ledger" resetKey={currentPage}>
            <Suspense fallback={<ViewLoader label="Public Performance Ledger" />}>
              <PerformancePage
                onLaunchCockpit={() => navigateToPage('cockpit')}
                onNavigateToResults={() => navigateToPage('results')}
                onOpenMyHistory={() => navigateToPage('history')}
                onGetStarted={() => setAuthModalMode('register')}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* VIEW 5A: /history (User's server-settled signal ledger + VIP CSV export) */}
        {currentPage === 'history' && (
          <ErrorBoundary variant="panel" panelName="My Signal History" resetKey={`${currentPage}:${user?.id ?? 'guest'}`}>
            <Suspense fallback={<ViewLoader label="My Signal History" />}>
              <MyHistoryPage
                user={user}
                isVIP={isVIP || Boolean(user?.is_vip)}
                onOpenAuth={(mode) => setAuthModalMode(mode)}
                onOpenPricing={() => navigateToPage('pricing')}
                onOpenCockpit={() => {
                  handleCockpitTabChange('scanner');
                  navigateToPage('cockpit');
                }}
                onOpenPerformance={() => navigateToPage('performance')}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* VIEW 5B: /results (Stage P2 Historical Backtest & Research Results) */}
        {currentPage === 'results' && (
          <ErrorBoundary variant="panel" panelName="Historical Results" resetKey={currentPage}>
            <Suspense fallback={<ViewLoader label="Historical Results" />}>
              <ResultsPage
                onOpenBriefing={() => {
                  handleCockpitTabChange('briefing');
                  navigateToPage('cockpit');
                }}
                onBackHome={() => navigateToPage('landing')}
                onOpenPerformance={() => navigateToPage('performance')}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* VIEW 5C: /install (Stage F3 PWA Installation Guide) */}
        {currentPage === 'install' && (
          <ErrorBoundary variant="panel" panelName="Install Guide" resetKey={currentPage}>
            <Suspense fallback={<ViewLoader label="Install Guide" />}>
              <InstallPage
                onOpenBriefing={() => {
                  handleCockpitTabChange('briefing');
                  navigateToPage('cockpit');
                }}
                onBackHome={() => navigateToPage('landing')}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* VIEW 6: LEGAL POLICIES (Terms, Privacy, Risk Disclosure, Cookies, Refund) */}
        {(currentPage === 'terms' || currentPage === 'privacy' || currentPage === 'risk' || currentPage === 'cookies') && (
          <ErrorBoundary variant="panel" panelName="Legal Policies" resetKey={currentPage}>
            <Suspense fallback={<ViewLoader label="Legal Policies" />}>
              <LegalPages
                initialTab={legalInitialTab}
                onBack={() => navigateToPage('landing')}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* VIEW 7: PRICING & CHECKOUT (Free vs Credits vs VIP + 3-Step Checkout) */}
        {currentPage === 'pricing' && (
          <div className="max-w-4xl mx-auto animate-in fade-in duration-200">
            <ErrorBoundary variant="panel" panelName="Pricing & Checkout" resetKey={currentPage}>
              <Suspense fallback={<ViewLoader label="Pricing & Checkout" />}>
                <PricingCheckoutView
                  user={user}
                  initialResumePayment={resumePayment}
                  creditCosts={creditCosts}
                  scannerLimits={scannerLimits}
                  onClearResumePayment={() => setResumePayment(null)}
                  onPaymentComplete={async (kind, label) => {
                    const freshUser = await getCurrentSupabaseUser();
                    if (freshUser) {
                      setUser(freshUser);
                      setCredits(freshUser.credits);
                      setIsVIP(Boolean(freshUser.is_vip));
                    }
                    setResumePayment(null);
                    setPostPaymentBanner(
                      kind === 'vip'
                        ? `${label} active — all assets and VIP exports unlocked.`
                        : `${label} applied to your balance.`
                    );
                    navigateToPage('cockpit');
                  }}
                  onOpenAuth={(mode) => setAuthModalMode(mode)}
                  onOpenBilling={() => navigateToPage('billing')}
                  onOpenRefundPolicy={openRefundPolicy}
                  onBackToCockpit={() => navigateToPage('cockpit')}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {/* VIEW 7B: CREDITS & BILLING HISTORY */}
        {currentPage === 'billing' && (
          <div className="max-w-4xl mx-auto animate-in fade-in duration-200">
            <ErrorBoundary variant="panel" panelName="Credits & Billing" resetKey={currentPage}>
              <Suspense fallback={<ViewLoader label="Credits & Billing" />}>
                <BillingPage
                  user={user}
                  siteSettings={siteSettings}
                  onOpenAuth={(mode) => setAuthModalMode(mode)}
                  onOpenPricing={() => navigateToPage('pricing')}
                  onResumePayment={(payment) => {
                    setResumePayment(payment);
                    navigateToPage('pricing');
                  }}
                  onUserUpdated={handleUserUpdated}
                  onOpenRefundPolicy={openRefundPolicy}
                  onBackToCockpit={() => navigateToPage('cockpit')}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {/* VIEW 8: 404 NOT FOUND */}
        {currentPage === 'not-found' && (
          <NotFoundPage
            requestedPath={notFoundPath}
            onGoHome={() => navigateToPage('landing')}
            onOpenBriefing={() => {
              handleCockpitTabChange('briefing');
              navigateToPage('cockpit');
            }}
            onOpenResults={() => navigateToPage('results')}
          />
        )}

        {/* VIEW 9: MASTER ADMIN COMMAND CENTER (RESTRICTED GATEWAY) */}
        {currentPage === 'admin' && (
          <div className="max-w-5xl mx-auto animate-in fade-in duration-200">
            <ErrorBoundary variant="panel" panelName="Admin Center" resetKey={currentPage}>
              <Suspense fallback={<ViewLoader label="Admin Controls" />}>
                <AdminCenter
                  user={user}
                  onUserUpdated={handleUserUpdated}
                  onExitAdmin={() => navigateToPage('cockpit')}
                  onlineUsers={onlineUsers}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}
      </main>

      {/* Global Auth Modal (Register / Login / Profile) */}
      {authModalMode && (
        <ErrorBoundary
          variant="panel"
          panelName="Account Modal"
          resetKey={authModalMode}
          onClose={() => setAuthModalMode(null)}
        >
          <AuthModal
            mode={authModalMode}
            user={user}
            onClose={() => setAuthModalMode(null)}
            onUserUpdated={handleUserUpdated}
            onNavigateToCheckout={() => setCurrentPage('pricing')}
          />
        </ErrorBoundary>
      )}

      {/* Global Header Asset Picker Modal */}
      {isHeaderAssetPickerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Select Asset"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-3 sm:p-4"
        >
          <div
            className="fixed inset-0"
            onClick={() => setIsHeaderAssetPickerOpen(false)}
          />
          <div ref={headerAssetPickerRef} tabIndex={-1} className="relative w-full max-w-lg z-10 focus:outline-none">
            <ErrorBoundary
              variant="panel"
              panelName="Asset Picker"
              onClose={() => setIsHeaderAssetPickerOpen(false)}
            >
              <AssetPicker
                activeAsset={activeAsset}
                user={user}
                onSelectAsset={(asset) => {
                  setActiveAsset(asset);
                  setIsHeaderAssetPickerOpen(false);
                }}
                onClose={() => setIsHeaderAssetPickerOpen(false)}
              />
            </ErrorBoundary>
          </div>
        </div>
      )}

      {/* Market Radar Conditions Ranking Modal */}
      {isVipRadarOpen && (
        <ErrorBoundary
          variant="panel"
          panelName="Market Radar"
          resetKey={isVipRadarOpen ? 'open' : 'closed'}
          onClose={() => setIsVipRadarOpen(false)}
        >
          <VipSafeRadarModal
            isOpen={isVipRadarOpen}
            onClose={() => setIsVipRadarOpen(false)}
            isVIP={isVIP || Boolean(user?.is_vip)}
            feedStatus={feedHealthStatus}
            userState={cockpitUserState}
            onSelectAsset={(asset) => {
              setActiveAsset(asset);
              setIsVipRadarOpen(false);
              setCurrentPage('cockpit');
            }}
            onUpgradeVip={() => {
              setIsVipRadarOpen(false);
              setCurrentPage('pricing');
            }}
          />
        </ErrorBoundary>
      )}

      {/* Global Footer */}
      <footer className="border-t border-slate-900 bg-slate-950/80 px-4 pt-6 pb-28 md:py-6 font-mono text-sm text-slate-300">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="space-y-1 text-center sm:text-left">
            <div className="flex items-center justify-center sm:justify-start gap-2">
              <span className="font-bold text-white">{siteSettings.siteName}</span>
              <span aria-hidden="true">•</span>
              <span className="text-emerald-400">{siteSettings.badgeText || 'Deriv WebSocket Sync'}</span>
            </div>
            <p className="text-sm text-slate-400">
              {siteSettings.siteTagline}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 text-sm">
            <button
              type="button"
              onClick={() => setCurrentPage('landing')}
              className="hover:text-white transition"
            >
              Overview
            </button>
            <span>•</span>
            <button
              type="button"
              onClick={() => {
                setSelectedArticle(null);
                setCurrentPage('blog');
              }}
              className="hover:text-white transition"
            >
              Research Blog
            </button>
            <span>•</span>
            <button
              type="button"
              onClick={() => setCurrentPage('about')}
              className="hover:text-white transition"
            >
              About &amp; Methodology
            </button>
            <span>•</span>
            <button
              type="button"
              onClick={() => navigateToPage('performance')}
              className="hover:text-emerald-400 font-bold transition text-emerald-300"
            >
              Measured Performance
            </button>
            <span>•</span>
            <a
              href="/results"
              onClick={(e) => {
                e.preventDefault();
                navigateToPage('results');
              }}
              className="hover:text-amber-300 font-bold transition text-amber-300/90"
            >
              What our tests found
            </a>
            <span>•</span>
            <a
              href="/install"
              onClick={(e) => {
                e.preventDefault();
                navigateToPage('install');
              }}
              className="hover:text-emerald-300 font-bold transition text-emerald-300/90"
            >
              Install App
            </a>
            <span>•</span>
            <button
              type="button"
              onClick={() => navigateToPage('pricing')}
              className="hover:text-white transition"
            >
              VIP Access
            </button>
            <span>•</span>
            <button
              type="button"
              onClick={() => navigateToPage('terms')}
              className="hover:text-white transition"
            >
              Terms
            </button>
            <span>•</span>
            <button
              type="button"
              onClick={() => navigateToPage('privacy')}
              className="hover:text-white transition"
            >
              Privacy
            </button>
            <span>•</span>
            <button
              type="button"
              onClick={() => navigateToPage('risk')}
              className="hover:text-rose-400 transition"
            >
              Risk Disclosure
            </button>
            <span>•</span>
            <button
              type="button"
              onClick={() => navigateToPage('cookies')}
              className="hover:text-white transition"
            >
              Cookies
            </button>
            {user?.role === 'ADMIN' && (
              <>
                <span>•</span>
                <button
                  type="button"
                  onClick={() => navigateToPage('admin')}
                  className="text-amber-400 hover:text-amber-300 font-bold transition flex items-center gap-1"
                >
                  <span>👑 Admin Center</span>
                </button>
              </>
            )}
            {siteSettings.supportTelegram && (
              <>
                <span>•</span>
                <a
                  href={siteSettings.supportTelegram}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400 hover:underline"
                >
                  Telegram
                </a>
              </>
            )}
            {siteSettings.supportWhatsapp && (
              <>
                <span>•</span>
                <a
                  href={siteSettings.supportWhatsapp}
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-400 hover:underline"
                >
                  WhatsApp
                </a>
              </>
            )}
          </div>
        </div>
      </footer>

      {/* ========================================================================= */}
      {/* MOBILE BOTTOM NAVIGATION BAR (< 768px Viewports, Hides While Keyboard Open) */}
      {/* ========================================================================= */}
      {!isKeyboardOpen && (
        <nav
          aria-label="Mobile Bottom Navigation"
          data-testid="mobile-bottom-nav"
          className="fixed bottom-0 left-0 right-0 z-40 md:hidden bg-slate-950/95 backdrop-blur-xl border-t border-slate-800/90 px-1 pt-1 pb-[max(env(safe-area-inset-bottom,0px),8px)] flex items-center justify-around shadow-2xl select-none"
        >
          {COCKPIT_NAV_ITEMS.map((item) => {
            const isActive = currentPage === 'cockpit' && cockpitTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`mobile-nav-tab-${item.id}`}
                onClick={() => {
                  handleCockpitTabChange(item.id);
                  navigateToPage('cockpit');
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`flex flex-col items-center justify-center flex-1 min-h-[48px] min-w-[48px] rounded-xl px-1 transition cursor-pointer ${
                  isActive
                    ? 'bg-emerald-500/15 text-emerald-400 font-bold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {item.id === 'briefing' && (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                )}
                {item.id === 'scanner' && (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                )}
                {item.id === 'risk' && (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                  </svg>
                )}
                {item.id === 'journal' && (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                  </svg>
                )}
                {item.id === 'learn' && (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 14l9-5-9-5-9 5 9 5z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 14l6.16-3.422a12.083 12.083 0 01.665 6.479A11.952 11.952 0 0012 20.055a11.952 11.952 0 00-6.824-2.998 12.078 12.078 0 01.665-6.479L12 14z" />
                  </svg>
                )}
                <span className="text-xs tracking-tight mt-0.5">{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* 3-Screen First-Run Onboarding */}
      {isOnboardingOpen && (
        <ErrorBoundary
          variant="panel"
          panelName="Quick Start Guide"
          resetKey={isOnboardingOpen ? 'open' : 'closed'}
          onClose={handleCompleteOnboarding}
        >
          <OnboardingModal
            isOpen={isOnboardingOpen}
            onComplete={handleCompleteOnboarding}
          />
        </ErrorBoundary>
      )}

      {/* Non-intrusive Service Worker Update Prompt */}
      <SwUpdatePrompt />

      {/* Floating WhatsApp & Telegram Support Stack */}
      <FloatingSupportFAB settings={siteSettings} hidden={isKeyboardOpen} />
    </div>
  );
}
