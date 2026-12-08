import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CryptoWallet,
  NowPaymentsConfig,
  NowPaymentsPayment,
  PricingPackage,
  UserProfile,
} from '../types.ts';
import {
  DEFAULT_CREDIT_COSTS,
  DEFAULT_SCANNER_LIMITS,
  getEnabledCheckoutCoins,
  getNextStatusPollDelayMs,
  isVipUserActive,
  mapGatewayStatus,
  selectThreePricingCards,
  type CreditCostsConfig,
  type ScannerLimitsConfig,
} from '../utils/billingLogic.ts';
import {
  DEFAULT_PRICING_PACKAGES,
  checkNowPaymentsStatus,
  createNowPaymentsPayment,
  fetchPricingPackages,
  fetchRemoteCreditCostsAndLimits,
  fetchRemoteNowPaymentsConfig,
  getNowPaymentsConfig,
  getPricingPackages,
  submitDirectWalletOrder,
} from '../utils/siteConfigManager.ts';
import { useBrand } from '../utils/brand.ts';

export interface PricingCheckoutViewProps {
  user?: UserProfile | null;
  initialResumePayment?: NowPaymentsPayment | null;
  creditCosts?: CreditCostsConfig;
  scannerLimits?: ScannerLimitsConfig;
  onClearResumePayment?: () => void;
  onPaymentComplete: (kind: 'credits' | 'vip', label: string) => void | Promise<void>;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onOpenBilling: () => void;
  onOpenRefundPolicy: () => void;
  onBackToCockpit: () => void;
}

type CheckoutStep = 1 | 2 | 3;
type PaymentMethod = 'crypto' | 'manual';

const INVOICE_WINDOW_SECONDS = 20 * 60;

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function PricingCheckoutView({
  user,
  initialResumePayment = null,
  creditCosts: propCreditCosts,
  scannerLimits: propScannerLimits,
  onClearResumePayment,
  onPaymentComplete,
  onOpenAuth,
  onOpenBilling,
  onOpenRefundPolicy,
  onBackToCockpit,
}: PricingCheckoutViewProps) {
  const { siteName } = useBrand();
  const [packagesList, setPackagesList] = useState<PricingPackage[]>(() => {
    const active = getPricingPackages().filter((p) => p.is_active);
    return active.length > 0 ? active : DEFAULT_PRICING_PACKAGES;
  });
  const [packagesLoading, setPackagesLoading] = useState<boolean>(true);
  const [packagesError, setPackagesError] = useState<string | null>(null);

  const [creditCosts, setCreditCosts] = useState<CreditCostsConfig>(
    propCreditCosts || DEFAULT_CREDIT_COSTS
  );
  const [scannerLimits, setScannerLimits] = useState<ScannerLimitsConfig>(
    propScannerLimits || DEFAULT_SCANNER_LIMITS
  );
  const [nowConfig, setNowConfig] = useState<NowPaymentsConfig>(() => getNowPaymentsConfig());

  // Checkout navigation state
  const [checkoutPkg, setCheckoutPkg] = useState<PricingPackage | null>(null);
  const [step, setStep] = useState<CheckoutStep>(1);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('crypto');

  // Step 3 (Crypto / NOWPayments) state
  const enabledCoins = useMemo(
    () => getEnabledCheckoutCoins(scannerLimits),
    [scannerLimits]
  );
  const [selectedCoin, setSelectedCoin] = useState<string>(
    () => getEnabledCheckoutCoins(propScannerLimits || DEFAULT_SCANNER_LIMITS)[0]?.code || 'usdttrc20'
  );
  const [creatingInvoice, setCreatingInvoice] = useState<boolean>(false);
  const [activePayment, setActivePayment] = useState<NowPaymentsPayment | null>(initialResumePayment);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pollAttempt, setPollAttempt] = useState<number>(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [completedKind, setCompletedKind] = useState<'credits' | 'vip' | null>(null);

  // Step 3 (Manual wallet transfer) state
  const activeWallets = useMemo<CryptoWallet[]>(() => {
    const active = scannerLimits.directWallets.filter((w) => w.active !== false);
    return active.length > 0 ? active : DEFAULT_SCANNER_LIMITS.directWallets;
  }, [scannerLimits.directWallets]);
  const [selectedWallet, setSelectedWallet] = useState<CryptoWallet>(
    () => activeWallets[0]
  );
  const [txHash, setTxHash] = useState<string>('');
  const [proofUrl, setProofUrl] = useState<string>('');
  const [manualSubmitting, setManualSubmitting] = useState<boolean>(false);
  const [manualSubmittedOrderId, setManualSubmittedOrderId] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);

  const completedPaymentIdsRef = useRef<Set<string>>(new Set());

  // Sync incoming props
  useEffect(() => {
    if (propCreditCosts) setCreditCosts(propCreditCosts);
  }, [propCreditCosts]);

  useEffect(() => {
    if (propScannerLimits) setScannerLimits(propScannerLimits);
  }, [propScannerLimits]);

  // Keep selected coin & wallet valid when admin settings load
  useEffect(() => {
    if (enabledCoins.length > 0 && !enabledCoins.some((c) => c.code === selectedCoin)) {
      setSelectedCoin(enabledCoins[0].code);
    }
  }, [enabledCoins, selectedCoin]);

  useEffect(() => {
    if (activeWallets.length > 0 && !activeWallets.some((w) => w.id === selectedWallet.id)) {
      setSelectedWallet(activeWallets[0]);
    }
  }, [activeWallets, selectedWallet.id]);

  // Sync resumed payment from Credits & billing page
  useEffect(() => {
    if (!initialResumePayment) return;
    setActivePayment(initialResumePayment);
    setPaymentMethod('crypto');
    setStep(3);
    setCompletedKind(null);
    setInvoiceError(null);
    setManualSubmittedOrderId(null);
    const matchingPkg = packagesList.find(
      (p) =>
        p.name === initialResumePayment.orderDescription ||
        (initialResumePayment.orderId || '').includes(String(p.id))
    );
    setCheckoutPkg(
      matchingPkg || {
        id: 'resumed',
        name: initialResumePayment.orderDescription || 'Pending Order',
        type: (initialResumePayment.orderId || '').startsWith('VIP') ? 'VIP_30_DAY' : 'CREDITS',
        credits_amount: 0,
        bonus_credits: 0,
        price_usd: initialResumePayment.priceAmount,
        is_active: true,
        sort_order: 99,
      }
    );
  }, [initialResumePayment, packagesList]);

  // Initial load of packages, product rules, and gateway status
  useEffect(() => {
    let cancelled = false;
    setPackagesLoading(true);
    setPackagesError(null);

    Promise.all([
      fetchPricingPackages(),
      fetchRemoteCreditCostsAndLimits(),
      fetchRemoteNowPaymentsConfig(),
    ])
      .then(([pkgs, rules, gw]) => {
        if (cancelled) return;
        const active = pkgs.filter((p) => p.is_active);
        if (active.length > 0) {
          setPackagesList(active);
        }
        setCreditCosts(rules.creditCosts);
        setScannerLimits(rules.scannerLimits);
        setNowConfig(gw);
      })
      .catch(() => {
        if (!cancelled) {
          setPackagesError('Could not load the latest plans right now.');
        }
      })
      .finally(() => {
        if (!cancelled) setPackagesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Live 1s clock while an invoice is active
  useEffect(() => {
    if (!activePayment || completedKind) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activePayment, completedKind]);

  // NOWPayments polling starting at 5 seconds with stepped backoff up to 15 seconds
  useEffect(() => {
    if (!activePayment?.paymentId || completedKind) return;

    const currentStatus = String(activePayment.paymentStatus || '').toLowerCase();
    if (
      activePayment.applied ||
      currentStatus === 'finished' ||
      currentStatus === 'failed' ||
      currentStatus === 'expired' ||
      currentStatus === 'refunded'
    ) {
      return;
    }

    let cancelled = false;
    let attemptCount = 0;
    let timerId: number | null = null;

    const schedulePoll = (delayMs: number) => {
      if (cancelled) return;
      timerId = window.setTimeout(async () => {
        if (cancelled) return;
        attemptCount += 1;
        setPollAttempt(attemptCount);

        try {
          const res = await checkNowPaymentsStatus(activePayment.paymentId);
          if (cancelled) return;
          if (res.success && res.data) {
            const updated = res.data;
            setActivePayment((prev) => (prev ? { ...prev, ...updated } : updated));

            const nextStatus = String(updated.paymentStatus || '').toLowerCase();
            if (updated.applied || nextStatus === 'finished') {
              if (!completedPaymentIdsRef.current.has(activePayment.paymentId)) {
                completedPaymentIdsRef.current.add(activePayment.paymentId);
                const isVip = checkoutPkg?.type === 'VIP_30_DAY';
                setCompletedKind(isVip ? 'vip' : 'credits');
                const label = checkoutPkg?.name || updated.orderDescription || 'Order';
                await onPaymentComplete(isVip ? 'vip' : 'credits', label);
              }
              return;
            }

            if (nextStatus === 'failed' || nextStatus === 'expired' || nextStatus === 'refunded') {
              return;
            }
          }
        } catch {
          // Continue polling cleanly on transient hiccups
        }

        schedulePoll(getNextStatusPollDelayMs(attemptCount + 1));
      }, delayMs);
    };

    schedulePoll(getNextStatusPollDelayMs(1));

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [activePayment?.paymentId, completedKind, checkoutPkg, onPaymentComplete]);

  const featuredThree = useMemo(() => selectThreePricingCards(packagesList), [packagesList]);
  const extraPackages = useMemo(
    () => packagesList.filter((p) => !featuredThree.some((f) => f.id === p.id)),
    [packagesList, featuredThree]
  );

  const userIsVip = isVipUserActive(user);

  const startCheckoutForPackage = (pkg: PricingPackage) => {
    onClearResumePayment?.();
    setCheckoutPkg(pkg);
    setStep(1);
    setPaymentMethod(nowConfig.enabled ? 'crypto' : 'manual');
    setActivePayment(null);
    setInvoiceError(null);
    setCompletedKind(null);
    setManualSubmittedOrderId(null);
    setManualError(null);
    setTxHash('');
    setProofUrl('');
  };

  const resetToPlans = () => {
    onClearResumePayment?.();
    setCheckoutPkg(null);
    setActivePayment(null);
    setStep(1);
    setCompletedKind(null);
    setInvoiceError(null);
    setManualSubmittedOrderId(null);
    setManualError(null);
  };

  const copyValue = (key: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleCreateInvoice = async () => {
    if (!checkoutPkg) return;
    if (!user) {
      onOpenAuth('login');
      return;
    }

    setCreatingInvoice(true);
    setInvoiceError(null);
    setPollAttempt(0);

    const isVip = checkoutPkg.type === 'VIP_30_DAY';
    const orderId = `${isVip ? 'VIP30D' : 'CREDIT'}_PKG${checkoutPkg.id}_${Date.now()}`;
    const res = await createNowPaymentsPayment({
      packageId: checkoutPkg.id,
      priceAmount: checkoutPkg.price_usd,
      priceCurrency: 'usd',
      payCurrency: selectedCoin,
      orderId,
      orderDescription: checkoutPkg.name,
    });

    setCreatingInvoice(false);

    if (res.success && res.data) {
      setActivePayment(res.data);
    } else {
      setInvoiceError(res.message || 'Could not create the payment invoice.');
    }
  };

  const handleManualCheckNow = async () => {
    if (!activePayment?.paymentId) return;
    const res = await checkNowPaymentsStatus(activePayment.paymentId);
    if (res.success && res.data) {
      const updated = res.data;
      setActivePayment((prev) => (prev ? { ...prev, ...updated } : updated));
      if (updated.applied || String(updated.paymentStatus).toLowerCase() === 'finished') {
        if (!completedPaymentIdsRef.current.has(activePayment.paymentId)) {
          completedPaymentIdsRef.current.add(activePayment.paymentId);
          const isVip = checkoutPkg?.type === 'VIP_30_DAY';
          setCompletedKind(isVip ? 'vip' : 'credits');
          await onPaymentComplete(isVip ? 'vip' : 'credits', checkoutPkg?.name || 'Order');
        }
      }
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutPkg || !txHash.trim() || manualSubmitting) return;
    if (!user) {
      onOpenAuth('login');
      return;
    }

    setManualSubmitting(true);
    setManualError(null);

    try {
      const isVip = checkoutPkg.type === 'VIP_30_DAY';
      const totalCredits =
        Number(checkoutPkg.credits_amount || 0) + Number(checkoutPkg.bonus_credits || 0);
      const res = await submitDirectWalletOrder({
        userId: user.id,
        username: user.username || user.email || 'Member',
        userEmail: user.email,
        package_id: checkoutPkg.id,
        packageType: isVip ? 'VIP_30' : 'CREDITS',
        packageName: checkoutPkg.name,
        amountUsd: checkoutPkg.price_usd,
        creditsAmount: isVip ? 9999 : totalCredits,
        coinSymbol: selectedWallet.symbol,
        network: selectedWallet.network,
        depositAddress: selectedWallet.address,
        txHash: txHash.trim(),
        proofUrl: proofUrl.trim() || undefined,
      });
      setManualSubmittedOrderId(res.orderId);
    } catch (err: any) {
      setManualError(err?.message || 'Could not submit transfer details.');
    } finally {
      setManualSubmitting(false);
    }
  };

  const formatScanEstimate = (pkg: PricingPackage) => {
    if (pkg.type === 'VIP_30_DAY') {
      return `Up to ${scannerLimits.vipDailyFairUseCap} scanner runs per day for 30 days`;
    }
    const total = Number(pkg.credits_amount || 0) + Number(pkg.bonus_credits || 0);
    const binaryRuns = Math.floor(total / Math.max(1, creditCosts.binary));
    const mt5Runs = Math.floor(total / Math.max(1, creditCosts.mt5));
    return `${total} credits (~${binaryRuns} Quick Trade or ~${mt5Runs} MT5 plans)`;
  };

  // =========================================================================
  // CHECKOUT VIEW (3 STEPS + PROGRESS BAR)
  // =========================================================================
  if (checkoutPkg) {
    const isVipPkg = checkoutPkg.type === 'VIP_30_DAY';
    const createdMs = activePayment?.createdAt ? Date.parse(activePayment.createdAt) : nowMs;
    const expiresAtMs =
      (Number.isFinite(createdMs) ? createdMs : nowMs) + INVOICE_WINDOW_SECONDS * 1000;
    const secondsRemaining = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
    const statusInfo = activePayment
      ? mapGatewayStatus(activePayment.paymentStatus, activePayment.applied ? 'done' : null)
      : null;

    const stackedVipUntilLabel = (() => {
      const baseMs =
        user?.vip_expires_at && Number.isFinite(Date.parse(user.vip_expires_at))
          ? Math.max(Date.now(), Date.parse(user.vip_expires_at))
          : Date.now();
      const days = Number(checkoutPkg.duration_days || 30);
      return new Date(baseMs + days * 86_400_000).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    })();

    return (
      <div className="max-w-2xl mx-auto space-y-5 font-sans">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={resetToPlans}
            className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-sm text-slate-200 font-semibold transition cursor-pointer"
          >
            &larr; Back to plans
          </button>
          {user && (
            <button
              type="button"
              onClick={onOpenBilling}
              className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-sm text-emerald-300 font-semibold transition cursor-pointer"
            >
              Credits &amp; billing
            </button>
          )}
        </div>

        {/* Step Progress Bar */}
        <nav
          aria-label="Checkout steps"
          data-testid="checkout-progress-bar"
          className="bg-slate-900 border border-slate-800 rounded-2xl p-3 sm:p-4"
        >
          <ol className="grid grid-cols-3 gap-2 text-xs sm:text-sm font-mono tabular-nums">
            {[
              { num: 1 as CheckoutStep, title: 'Review package' },
              { num: 2 as CheckoutStep, title: 'Choose how to pay' },
              { num: 3 as CheckoutStep, title: 'Pay and confirm' },
            ].map((item) => {
              const isCurrent = step === item.num;
              const isDone = step > item.num || Boolean(completedKind);
              return (
                <li
                  key={item.num}
                  className={`rounded-xl px-2.5 py-2 border transition ${
                    isCurrent
                      ? 'border-emerald-400 bg-emerald-500/10 text-white'
                      : isDone
                      ? 'border-emerald-500/30 bg-slate-950 text-emerald-300'
                      : 'border-slate-800 bg-slate-950 text-slate-500'
                  }`}
                >
                  <div className="text-[11px] uppercase tracking-wider font-bold">
                    Step {item.num}
                  </div>
                  <div className="font-semibold truncate">{item.title}</div>
                </li>
              );
            })}
          </ol>
        </nav>

        {/* STEP 1: REVIEW PACKAGE */}
        {step === 1 && (
          <section
            data-testid="checkout-step-1"
            className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5"
          >
            <div className="space-y-1">
              <h2 className="text-lg font-bold text-white">Review your package</h2>
              <p className="text-sm text-slate-400">
                Confirm what is included before choosing a payment method.
              </p>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3 tabular-nums">
              <div className="flex items-baseline justify-between gap-3 border-b border-slate-800 pb-3">
                <div>
                  <div className="text-base font-bold text-white">{checkoutPkg.name}</div>
                  <div className="text-sm text-slate-400 mt-0.5">
                    {formatScanEstimate(checkoutPkg)}
                  </div>
                </div>
                <div className="text-xl font-black text-emerald-400 font-mono shrink-0">
                  ${Number(checkoutPkg.price_usd).toFixed(2)} USD
                </div>
              </div>

              {isVipPkg ? (
                <ul className="space-y-1.5 text-sm text-slate-300">
                  <li>&bull; Adds 30 days on top of any active VIP time (runs until {stackedVipUntilLabel})</li>
                  <li>&bull; Full asset list on Setup Scanner (up to {scannerLimits.vipDailyFairUseCap}/day)</li>
                  <li>&bull; Briefing history &amp; export, watchlist, alerts, CSV export, saved risk profiles</li>
                  <li>&bull; Uses the exact same scanner logic as Free and Credit accounts</li>
                </ul>
              ) : (
                <ul className="space-y-1.5 text-sm text-slate-300">
                  <li>&bull; Quick Trade scan costs {creditCosts.binary} credit; MT5 trade plan costs {creditCosts.mt5} credits</li>
                  <li>&bull; WAIT / no-setup results never charge a credit</li>
                  <li>&bull; Credits do not expire</li>
                </ul>
              )}
            </div>

            {!user ? (
              <div className="bg-amber-950/30 border border-amber-500/40 rounded-xl p-4 space-y-3">
                <p className="text-sm text-amber-100">
                  Sign in or create a free account so your purchase is added directly to your balance.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenAuth('login')}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm transition cursor-pointer"
                  >
                    Sign in to continue
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAuth('register')}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold text-sm transition cursor-pointer"
                  >
                    Create free account
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-sm text-slate-400">
                  Account: <strong className="text-white">{user.username}</strong>
                </span>
                <button
                  type="button"
                  data-testid="checkout-step1-continue"
                  onClick={() => setStep(2)}
                  className="min-h-[44px] px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm transition cursor-pointer"
                >
                  Continue
                </button>
              </div>
            )}
          </section>
        )}

        {/* STEP 2: CHOOSE HOW TO PAY */}
        {step === 2 && (
          <section
            data-testid="checkout-step-2"
            className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5"
          >
            <div className="space-y-1">
              <h2 className="text-lg font-bold text-white">Choose how to pay</h2>
              <p className="text-sm text-slate-400">
                Total due: <strong className="text-white font-mono tabular-nums">${Number(checkoutPkg.price_usd).toFixed(2)} USD</strong> for {checkoutPkg.name}.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={!nowConfig.enabled}
                onClick={() => setPaymentMethod('crypto')}
                className={`p-4 rounded-xl border text-left transition min-h-[112px] flex flex-col justify-between cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  paymentMethod === 'crypto' && nowConfig.enabled
                    ? 'border-emerald-400 bg-emerald-500/10 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="space-y-1">
                  <div className="font-bold text-sm text-white">Crypto (NOWPayments)</div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    {nowConfig.enabled
                      ? `Pay with ${enabledCoins.slice(0, 3).map((c) => c.code.toUpperCase()).join(', ')} and more. Unlocks automatically once confirmed.`
                      : 'Automated gateway is offline right now. Use manual transfer.'}
                  </p>
                </div>
                <span className="text-xs font-mono text-emerald-400 font-bold pt-2">
                  {nowConfig.enabled ? 'Automatic verification' : 'Unavailable'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentMethod('manual')}
                className={`p-4 rounded-xl border text-left transition min-h-[112px] flex flex-col justify-between cursor-pointer ${
                  paymentMethod === 'manual'
                    ? 'border-emerald-400 bg-emerald-500/10 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="space-y-1">
                  <div className="font-bold text-sm text-white">Manual wallet transfer</div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Send directly to an official wallet address and submit your transaction hash for manual approval.
                  </p>
                </div>
                <span className="text-xs font-mono text-amber-300 font-bold pt-2">
                  Team review required
                </span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-sm text-slate-300 font-semibold transition cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                data-testid="checkout-step2-continue"
                onClick={() => setStep(3)}
                className="min-h-[44px] px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm transition cursor-pointer"
              >
                Continue
              </button>
            </div>
          </section>
        )}

        {/* STEP 3: PAY AND CONFIRM */}
        {step === 3 && (
          <section
            data-testid="checkout-step-3"
            className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5"
          >
            {completedKind ? (
              <div className="text-center py-6 space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-500 flex items-center justify-center mx-auto text-emerald-300 text-xl font-black">
                  &#10003;
                </div>
                <h2 className="text-xl font-bold text-white">Payment confirmed</h2>
                <p className="text-sm text-slate-300 max-w-md mx-auto">
                  {completedKind === 'vip'
                    ? 'Your 30-day VIP access is now active on your account.'
                    : 'Your scanner credits have been added to your balance.'}
                </p>
                <div className="pt-2 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={onBackToCockpit}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm transition cursor-pointer"
                  >
                    Return to Cockpit
                  </button>
                  <button
                    type="button"
                    onClick={onOpenBilling}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold text-sm transition cursor-pointer"
                  >
                    View receipt
                  </button>
                </div>
              </div>
            ) : paymentMethod === 'crypto' ? (
              !activePayment ? (
                <div className="space-y-4">
                  <div className="space-y-1">
                    <h2 className="text-lg font-bold text-white">Choose cryptocurrency</h2>
                    <p className="text-sm text-slate-400">
                      Select an enabled network below to generate your exact payment address.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {enabledCoins.map((coin) => (
                      <button
                        key={coin.code}
                        type="button"
                        onClick={() => setSelectedCoin(coin.code)}
                        className={`min-h-[56px] p-3 rounded-xl border text-left transition cursor-pointer ${
                          selectedCoin === coin.code
                            ? 'border-emerald-400 bg-emerald-500/10 text-white'
                            : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-sm font-bold text-white">{coin.name}</div>
                        <div className="text-xs text-slate-400 flex items-center justify-between mt-0.5">
                          <span>{coin.network}</span>
                          <span className="text-emerald-400">{coin.note}</span>
                        </div>
                      </button>
                    ))}
                  </div>

                  {invoiceError && (
                    <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-sm">
                      {invoiceError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => setStep(2)}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-sm text-slate-300 font-semibold transition cursor-pointer"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      data-testid="checkout-create-invoice-btn"
                      onClick={handleCreateInvoice}
                      disabled={creatingInvoice}
                      className="min-h-[44px] px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-sm transition cursor-pointer"
                    >
                      {creatingInvoice
                        ? 'Creating payment...'
                        : `Create ${selectedCoin.toUpperCase()} invoice ($${Number(checkoutPkg.price_usd).toFixed(2)})`}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Invoice header & timer */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                    <div>
                      <h2 className="text-lg font-bold text-white">Send exact amount</h2>
                      <p className="text-xs font-mono text-slate-400">
                        Payment ID: {activePayment.paymentId}
                      </p>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div className="text-xs text-slate-400">Invoice window</div>
                      <div className="text-sm font-bold text-amber-300">
                        {secondsRemaining > 0 ? formatCountdown(secondsRemaining) : 'Window elapsed'}
                      </div>
                    </div>
                  </div>

                  {/* Step progression bar: Waiting -> Confirming -> Done */}
                  <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                    {[
                      {
                        key: 'waiting',
                        label: 'Waiting for payment',
                        active: statusInfo?.status === 'waiting',
                        done: statusInfo?.status === 'confirming' || statusInfo?.status === 'done',
                      },
                      {
                        key: 'confirming',
                        label: 'Confirming',
                        active: statusInfo?.status === 'confirming',
                        done: statusInfo?.status === 'done',
                      },
                      {
                        key: 'done',
                        label: 'Done',
                        active: statusInfo?.status === 'done',
                        done: statusInfo?.status === 'done',
                      },
                    ].map((s) => (
                      <div
                        key={s.key}
                        className={`p-2 rounded-lg border text-center font-semibold ${
                          s.done || s.active
                            ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                            : 'border-slate-800 bg-slate-950 text-slate-500'
                        }`}
                      >
                        {s.label}
                      </div>
                    ))}
                  </div>

                  {/* Terminal / Partial payment warning */}
                  {(statusInfo?.status === 'partial_review' ||
                    statusInfo?.status === 'failed' ||
                    statusInfo?.status === 'expired') && (
                    <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-500/50 text-amber-100 text-sm space-y-1">
                      <div className="font-bold">{statusInfo.label}</div>
                      <p className="text-xs text-amber-200/90">
                        {statusInfo.status === 'partial_review'
                          ? 'A partial transfer was received. Our team can review and resolve this under Credits & billing.'
                          : 'This payment window is no longer active. Start a new payment or check Credits & billing.'}
                      </p>
                    </div>
                  )}

                  {/* QR + Amount + Address */}
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row items-center gap-4">
                    <div className="w-36 h-36 bg-white rounded-xl p-2 flex items-center justify-center shrink-0">
                      <img
                        src={`https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(
                          activePayment.payAddress
                        )}`}
                        alt="Payment QR code"
                        className="w-full h-full object-contain"
                      />
                    </div>

                    <div className="flex-1 w-full space-y-3 min-w-0">
                      <div>
                        <div className="text-xs text-slate-400">Amount to send</div>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                          <span className="text-base font-black text-white font-mono tabular-nums">
                            {activePayment.payAmount} {String(activePayment.payCurrency).toUpperCase()}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyValue('amount', String(activePayment.payAmount))}
                            className="min-h-[36px] px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white cursor-pointer"
                          >
                            {copiedKey === 'amount' ? 'Copied' : 'Copy amount'}
                          </button>
                        </div>
                      </div>

                      <div>
                        <div className="text-xs text-slate-400">Deposit address</div>
                        <div className="flex gap-2 mt-1">
                          <input
                            type="text"
                            readOnly
                            aria-label="Deposit address"
                            value={activePayment.payAddress}
                            className="flex-1 min-w-0 bg-slate-900 border border-slate-800 rounded-lg py-2 px-2.5 text-xs text-slate-200 font-mono"
                          />
                          <button
                            type="button"
                            onClick={() => copyValue('address', activePayment.payAddress)}
                            className="min-h-[44px] px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs shrink-0 cursor-pointer"
                          >
                            {copiedKey === 'address' ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Safe background tracking notice */}
                  <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-400">
                    <span>
                      Checking status automatically ({pollAttempt > 0 ? `check #${pollAttempt}` : 'starts every 5s'}).
                      You can leave this screen safely and resume anytime from Credits &amp; billing.
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleManualCheckNow}
                        className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold cursor-pointer"
                      >
                        Check now
                      </button>
                      <button
                        type="button"
                        onClick={onOpenBilling}
                        className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-emerald-300 font-semibold cursor-pointer"
                      >
                        Credits &amp; billing
                      </button>
                    </div>
                  </div>
                </div>
              )
            ) : manualSubmittedOrderId ? (
              <div
                data-testid="manual-order-submitted"
                className="bg-amber-950/20 border border-amber-500/40 rounded-xl p-5 space-y-3 text-center"
              >
                <div className="text-base font-bold text-amber-200">Pending review</div>
                <p className="text-sm text-slate-300 max-w-md mx-auto">
                  Your transfer details have been saved (Order #{manualSubmittedOrderId}). Credits or VIP access
                  will unlock as soon as our team verifies the transaction on-chain.
                </p>
                <div className="text-xs font-mono text-slate-400 break-all bg-slate-950 border border-slate-800 rounded-lg p-2.5">
                  TXID: {txHash}
                </div>
                <div className="pt-2 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={onOpenBilling}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm transition cursor-pointer"
                  >
                    Open Credits &amp; billing
                  </button>
                  <button
                    type="button"
                    onClick={onBackToCockpit}
                    className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold text-sm transition cursor-pointer"
                  >
                    Back to Cockpit
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleManualSubmit} className="space-y-4">
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-white">Manual wallet transfer</h2>
                  <p className="text-sm text-slate-400">
                    Send <strong className="text-white font-mono tabular-nums">${Number(checkoutPkg.price_usd).toFixed(2)} USD</strong> worth of crypto to one of the wallets below, then submit your transaction hash.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {activeWallets.map((wallet) => (
                    <button
                      key={wallet.id}
                      type="button"
                      onClick={() => setSelectedWallet(wallet)}
                      className={`min-h-[56px] p-3 rounded-xl border text-left transition cursor-pointer ${
                        selectedWallet.id === wallet.id
                          ? 'border-emerald-400 bg-emerald-500/10 text-white'
                          : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-sm font-bold text-white">{wallet.symbol}</div>
                      <div className="text-xs text-slate-400">{wallet.network}</div>
                    </button>
                  ))}
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
                  <label htmlFor="manual-deposit-address" className="text-xs text-slate-300 block">
                    Official deposit address ({selectedWallet.network})
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="manual-deposit-address"
                      type="text"
                      readOnly
                      value={selectedWallet.address}
                      className="flex-1 min-w-0 bg-slate-900 border border-slate-800 rounded-lg py-2 px-2.5 text-xs text-slate-200 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => copyValue('wallet', selectedWallet.address)}
                      className="min-h-[44px] px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs shrink-0 cursor-pointer"
                    >
                      {copiedKey === 'wallet' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="manual-tx-hash" className="text-xs font-bold text-slate-300 block">
                    Transaction hash / TXID
                  </label>
                  <input
                    id="manual-tx-hash"
                    type="text"
                    required
                    minLength={8}
                    value={txHash}
                    onChange={(e) => setTxHash(e.target.value)}
                    placeholder="Paste your blockchain transaction hash..."
                    className="w-full min-h-[44px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="manual-proof-url" className="text-xs font-bold text-slate-300 block">
                    Explorer or receipt link (optional)
                  </label>
                  <input
                    id="manual-proof-url"
                    type="url"
                    value={proofUrl}
                    onChange={(e) => setProofUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full min-h-[44px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white font-mono focus:border-emerald-500 focus:outline-none"
                  />
                </div>

                {manualError && (
                  <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-sm">
                    {manualError}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-sm text-slate-300 font-semibold transition cursor-pointer"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={manualSubmitting || !txHash.trim()}
                    className="min-h-[44px] px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-sm transition cursor-pointer"
                  >
                    {manualSubmitting ? 'Submitting...' : 'Submit transfer for review'}
                  </button>
                </div>
              </form>
            )}
          </section>
        )}
      </div>
    );
  }

  // =========================================================================
  // PRICING OVERVIEW VIEW (3 CARDS + COMPARISON TABLE + DISCLAIMERS)
  // =========================================================================
  return (
    <div data-testid="pricing-page" className="max-w-4xl mx-auto space-y-6 font-sans">
      {/* Header + fairness promise */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              Simple pricing for {siteName}
            </h1>
            <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
              Market Briefing, Risk Toolkit, Learn, and Journal basics are free for everyone.
              Credits and VIP pay only for extra Setup Scanner runs and workflow tools.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {user && (
              <button
                type="button"
                onClick={onOpenBilling}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-sm text-emerald-300 font-semibold transition cursor-pointer"
              >
                Credits &amp; billing
              </button>
            )}
            <button
              type="button"
              onClick={onBackToCockpit}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-sm text-white font-semibold transition cursor-pointer"
            >
              Back to Cockpit
            </button>
          </div>
        </div>

        {/* Explicit fairness statement */}
        <div
          data-testid="pricing-fairness-statement"
          className="bg-slate-950 border border-emerald-500/30 rounded-xl p-3.5 text-sm text-slate-200"
        >
          <strong className="text-emerald-300">Identical scanner analysis on every tier:</strong>{' '}
          Free, Credit, and VIP accounts run the exact same Market Briefing and Setup Scanner engine
          for the same market input. Upgrading adds convenience tools and higher daily scan limits—never
          priority signals or altered outcomes.
        </div>
      </section>

      {/* Packages Error / Loading State */}
      {packagesError && (
        <div className="bg-rose-950/30 border border-rose-500/40 rounded-xl p-4 text-sm text-rose-200">
          {packagesError}
        </div>
      )}

      {packagesLoading && packagesList.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-64 rounded-2xl bg-slate-900 border border-slate-800 p-5 animate-pulse"
            />
          ))}
        </div>
      ) : (
        /* 3 Core Cards */
        <section
          aria-label="Plans"
          className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch"
        >
          {featuredThree.map((pkg) => {
            const isVipPkg = pkg.type === 'VIP_30_DAY';
            const isPopular =
              !isVipPkg && (pkg.badge_label || '').toLowerCase().includes('popular');
            const totalCredits =
              Number(pkg.credits_amount || 0) + Number(pkg.bonus_credits || 0);

            return (
              <div
                key={pkg.id}
                data-testid={`pricing-card-${pkg.id}`}
                className={`rounded-2xl border p-5 flex flex-col justify-between gap-4 tabular-nums ${
                  isVipPkg
                    ? 'bg-slate-900 border-amber-400/70'
                    : isPopular
                    ? 'bg-slate-900 border-emerald-400'
                    : 'bg-slate-900 border-slate-800'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 min-h-[24px]">
                    <span className="text-xs font-mono uppercase tracking-wider font-bold text-slate-400">
                      {isVipPkg ? '30-Day Pass' : 'Credit Pack'}
                    </span>
                    {isPopular && (
                      <span className="text-xs font-mono font-bold text-emerald-300">
                        Most popular
                      </span>
                    )}
                    {!isPopular && pkg.badge_label && (
                      <span className="text-xs font-mono font-bold text-amber-300">
                        {pkg.badge_label}
                      </span>
                    )}
                  </div>

                  <div>
                    <h2 className="text-lg font-bold text-white">{pkg.name}</h2>
                    <div className="mt-1 flex items-baseline gap-1 font-mono">
                      <span className="text-3xl font-black text-white">
                        ${Number(pkg.price_usd).toFixed(2)}
                      </span>
                      <span className="text-xs text-slate-400">
                        {isVipPkg ? 'USD / 30 days' : 'USD one-time'}
                      </span>
                    </div>
                  </div>

                  <p className="text-sm text-slate-300 leading-relaxed">
                    {pkg.description ||
                      (isVipPkg
                        ? 'Stackable 30-day VIP pass for full scanner access and convenience tools.'
                        : `${totalCredits} Setup Scanner credits that never expire.`)}
                  </p>

                  <ul className="space-y-1.5 text-sm text-slate-300 border-t border-slate-800 pt-3">
                    {isVipPkg ? (
                      <>
                        <li>&bull; Up to {scannerLimits.vipDailyFairUseCap} scans per day (all assets)</li>
                        <li>&bull; Briefing history, CSV export &amp; alerts</li>
                        <li>&bull; Stackable if you buy another 30 days</li>
                      </>
                    ) : (
                      <>
                        <li>&bull; {formatScanEstimate(pkg)}</li>
                        <li>&bull; Works on starter &amp; credit-eligible setups</li>
                        <li>&bull; WAIT outcomes never spend credits</li>
                      </>
                    )}
                  </ul>
                </div>

                <button
                  type="button"
                  data-testid={`pricing-select-${pkg.id}`}
                  onClick={() => startCheckoutForPackage(pkg)}
                  className={`w-full min-h-[44px] py-2.5 px-4 rounded-xl font-black text-sm transition cursor-pointer ${
                    isVipPkg
                      ? 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                      : isPopular
                      ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                      : 'bg-slate-800 hover:bg-slate-700 text-white border border-slate-700'
                  }`}
                >
                  {isVipPkg
                    ? userIsVip
                      ? 'Extend 30 days (stacks)'
                      : 'Get 30-day VIP'
                    : 'Choose pack'}
                </button>
              </div>
            );
          })}
        </section>
      )}

      {/* Additional active credit packs configured by admin beyond the main 3 */}
      {extraPackages.length > 0 && (
        <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
          <h2 className="text-sm font-bold text-white uppercase tracking-wider font-mono">
            More credit packs
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 tabular-nums">
            {extraPackages.map((pkg) => (
              <div
                key={pkg.id}
                className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 flex items-center justify-between gap-3"
              >
                <div>
                  <div className="text-sm font-bold text-white">{pkg.name}</div>
                  <div className="text-xs text-slate-400">{formatScanEstimate(pkg)}</div>
                </div>
                <button
                  type="button"
                  onClick={() => startCheckoutForPackage(pkg)}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-bold font-mono shrink-0 cursor-pointer"
                >
                  ${Number(pkg.price_usd).toFixed(2)}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Free vs Credits vs VIP comparison table (Desktop table + Mobile cards) */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-lg font-bold text-white">Compare Free, Credits, and VIP</h2>
          <p className="text-sm text-slate-400">
            Scan costs today: Quick Trade = {creditCosts.binary} credit; MT5 plan = {creditCosts.mt5} credits.
            Free accounts start with {scannerLimits.welcomeCredits} welcome credits.
          </p>
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto border border-slate-800 rounded-xl">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-950 text-slate-400 text-xs font-mono uppercase">
              <tr>
                <th className="p-3">Feature</th>
                <th className="p-3">Free Account</th>
                <th className="p-3">Credit Packs</th>
                <th className="p-3 text-amber-300">VIP (30 Days)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-slate-200 tabular-nums">
              <tr>
                <td className="p-3 font-medium">Market Briefing (all assets)</td>
                <td className="p-3 text-emerald-300">Included</td>
                <td className="p-3 text-emerald-300">Included</td>
                <td className="p-3 text-emerald-300">Included</td>
              </tr>
              <tr>
                <td className="p-3 font-medium">Risk Toolkit, Learn &amp; Journal basics</td>
                <td className="p-3 text-emerald-300">Included</td>
                <td className="p-3 text-emerald-300">Included</td>
                <td className="p-3 text-emerald-300">Included</td>
              </tr>
              <tr>
                <td className="p-3 font-medium">Setup Scanner assets &amp; pace</td>
                <td className="p-3 text-slate-300">
                  {scannerLimits.freeAllowedAssets.length} starter assets, 1 per {scannerLimits.freeCooldownSeconds}s
                </td>
                <td className="p-3 text-slate-300">Starter assets + packs</td>
                <td className="p-3 text-slate-200">
                  All assets, up to {scannerLimits.vipDailyFairUseCap}/day
                </td>
              </tr>
              <tr>
                <td className="p-3 font-medium">Briefing history, alerts &amp; CSV exports</td>
                <td className="p-3 text-slate-500">Not included</td>
                <td className="p-3 text-slate-500">Not included</td>
                <td className="p-3 text-emerald-300">Included</td>
              </tr>
              <tr>
                <td className="p-3 font-medium">Scanner output for identical market input</td>
                <td className="p-3 font-bold">Identical</td>
                <td className="p-3 font-bold">Identical</td>
                <td className="p-3 font-bold">Identical</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Mobile Stacked Comparison Cards */}
        <div className="md:hidden space-y-2.5 text-sm">
          {[
            {
              title: 'Free Account',
              tone: 'border-slate-800 bg-slate-950',
              lines: [
                'Market Briefing, Risk Toolkit, Learn & Journal basics',
                `${scannerLimits.welcomeCredits} welcome credits (${scannerLimits.freeCooldownSeconds}s cooldown)`,
                'Identical scanner engine output',
              ],
            },
            {
              title: 'Credit Packs',
              tone: 'border-emerald-500/30 bg-slate-950',
              lines: [
                'Top-up Setup Scanner credits with no expiry',
                `Quick Trade: ${creditCosts.binary} credit; MT5: ${creditCosts.mt5} credits`,
                'WAIT states never deduct credits',
              ],
            },
            {
              title: 'VIP (30 Days, stackable)',
              tone: 'border-amber-500/40 bg-slate-950',
              lines: [
                `All assets up to ${scannerLimits.vipDailyFairUseCap} scans/day`,
                'Briefing history, alerts, saved profiles & CSV export',
                'Identical scanner output as Free & Credits',
              ],
            },
          ].map((card) => (
            <div key={card.title} className={`rounded-xl border p-3.5 space-y-1.5 ${card.tone}`}>
              <div className="font-bold text-white">{card.title}</div>
              <ul className="space-y-1 text-slate-300 text-xs">
                {card.lines.map((line) => (
                  <li key={line}>&bull; {line}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* Risk disclaimer + Refund Policy link */}
      <footer className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 sm:p-5 text-xs sm:text-sm text-slate-400 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="leading-relaxed">
          Trading involves substantial risk of loss. Historical tests do not guarantee future
          returns, and all software outputs are informational only.
        </p>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            data-testid="pricing-refund-link"
            onClick={onOpenRefundPolicy}
            className="min-h-[44px] px-3 py-2 text-emerald-300 hover:text-emerald-200 underline font-semibold cursor-pointer"
          >
            Read Refund Policy
          </button>
        </div>
      </footer>
    </div>
  );
}
