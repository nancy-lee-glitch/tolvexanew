import React, { useEffect, useState } from 'react';
import { useBrand } from '../utils/brand.ts';
import { SIGNAL_INFO_DISCLAIMER } from '../utils/resultView.ts';

export type LegalTab = 'terms' | 'privacy' | 'risk' | 'cookies' | 'refund';

interface LegalPagesProps {
  initialTab?: LegalTab;
  onClose?: () => void;
  onBack?: () => void;
  onLaunchCockpit?: () => void;
}

const LEGAL_TABS: Array<{ id: 'terms' | 'privacy' | 'risk' | 'cookies'; label: string }> = [
  { id: 'terms', label: 'Terms & Refund Policy' },
  { id: 'privacy', label: 'Privacy Policy' },
  { id: 'risk', label: 'Risk Disclosure' },
  { id: 'cookies', label: 'Cookie & Storage Notice' },
];

export function LegalPages({ initialTab = 'terms', onClose, onBack, onLaunchCockpit }: LegalPagesProps) {
  const { siteName } = useBrand();
  const [activeTab, setActiveTab] = useState<'terms' | 'privacy' | 'risk' | 'cookies'>(
    initialTab === 'refund' ? 'terms' : initialTab
  );
  const focusRefund = initialTab === 'refund';

  useEffect(() => {
    setActiveTab(initialTab === 'refund' ? 'terms' : initialTab);
    if (initialTab === 'refund' && typeof document !== 'undefined') {
      window.setTimeout(() => {
        document.getElementById('refund-policy')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }, [initialTab]);

  const handleExit = onBack || onClose || onLaunchCockpit;

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in duration-200">
      {/* Visible Legal Review Notice */}
      <div
        role="note"
        data-testid="legal-lawyer-review-banner"
        className="rounded-2xl border border-amber-500/50 bg-amber-950/40 px-4 py-3 text-sm text-amber-200 flex items-center gap-2.5"
      >
        <span className="font-mono font-bold text-amber-300 shrink-0">NOTICE:</span>
        <span>Have a lawyer review before launch.</span>
      </div>

      {/* Header */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-sm font-mono font-bold uppercase tracking-wider text-slate-300 block">
            Policies &amp; Disclosures
          </span>
          <h1 className="type-h1 text-white mt-1">
            Legal &amp; Risk Information
          </h1>
          <p className="type-secondary text-slate-300 mt-1">
            {siteName} provides market information and risk management tools.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {handleExit && (
            <button
              type="button"
              onClick={handleExit}
              className="min-h-[44px] py-2 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-mono font-bold transition border border-slate-700 cursor-pointer"
            >
              &larr; Back
            </button>
          )}
          {onClose && onBack && (
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] py-2 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-mono font-bold transition cursor-pointer"
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Accessible Tabs */}
      <div
        role="tablist"
        aria-label="Legal sections"
        className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-slate-800"
      >
        {LEGAL_TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`legal-tab-${tab.id}`}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={`legal-panel-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[44px] py-2 px-4 rounded-xl text-sm font-mono transition font-bold whitespace-nowrap cursor-pointer ${
                selected
                  ? 'bg-emerald-500 text-slate-950 font-black shadow-md shadow-emerald-500/20'
                  : 'text-slate-300 hover:text-white hover:bg-slate-900 border border-slate-800'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Content Container */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-6 text-slate-200 type-body leading-relaxed">
        {/* TAB 1: TERMS OF SERVICE & REFUND POLICY */}
        {activeTab === 'terms' && (
          <section
            id="legal-panel-terms"
            role="tabpanel"
            aria-labelledby="legal-tab-terms"
            className="space-y-4"
          >
            <h2 className="type-h2 text-white">1. Terms of Service</h2>
            <p>
              By accessing or creating an account on <strong>{siteName}</strong>, you agree to these Terms of Service.
              If you do not agree with any provision, please discontinue use immediately.
            </p>

            <h3 className="type-h3 text-white pt-2">1.1 Market Information &amp; Risk Tools Only</h3>
            <p>
              {siteName} provides descriptive market briefings, volatility regime checks, trade journaling, educational
              lessons, and position sizing calculators. {siteName} is <strong>not a broker</strong>, dealer, custodian,
              investment fund, or licensed financial advisor. We do not accept, hold, or transmit trading deposits. Any
              trades you place are executed solely on third-party platforms at your own discretion and risk.
            </p>

            <h3 className="type-h3 text-white pt-2">1.2 Experimental Setup Scanner &amp; No Proven Edge</h3>
            <p>
              The Setup Scanner is an <strong>experimental</strong> technical inspection tool with <strong>no proven edge</strong>.
              Outputs represent rule-based indicator checks on recent candle data and make <strong>no performance promises</strong>,
              win-rate guarantees, or profit projections.
            </p>

            <h3 className="type-h3 text-white pt-2">1.3 Age 18+ &amp; Local Law Compliance</h3>
            <p>
              You must be at least <strong>18 years old</strong> (or the age of majority where you live) to use {siteName}.
              Users must follow local laws and regulations in their jurisdiction regarding forex, CFDs, digital options,
              and cryptocurrency products.
            </p>

            <div
              id="refund-policy"
              className={
                focusRefund
                  ? 'rounded-2xl border border-emerald-500/40 bg-emerald-950/25 p-4 space-y-2'
                  : 'space-y-2 pt-2'
              }
            >
              <h3 className="type-h3 text-white">1.4 Credits, VIP Access &amp; Refund Policy</h3>
              <p>
                Market Briefing, Risk Toolkit, Learn, and basic Journal features are free. Paid scanner credits and
                stackable 30-day VIP utility passes grant access to software utility features (such as scanning runs,
                history exports, and extended watchlists) and never promise better signals or outcomes.
              </p>
              <p>
                Because digital software credits and cryptocurrency transfers settle upon confirmation, completed credit
                and VIP activations are generally non-refundable once delivered. If a transfer is underpaid, duplicated,
                or fails to credit due to a verified system error, contact support with your Order ID or transaction hash
                for manual billing review.
              </p>
            </div>
          </section>
        )}

        {/* TAB 2: PRIVACY POLICY */}
        {activeTab === 'privacy' && (
          <section
            id="legal-panel-privacy"
            role="tabpanel"
            aria-labelledby="legal-tab-privacy"
            className="space-y-4"
          >
            <h2 className="type-h2 text-white">2. Privacy Policy</h2>
            <p>
              This policy explains what personal data {siteName} collects and how it is used to operate your account and
              risk tools.
            </p>

            <h3 className="type-h3 text-white pt-2">2.1 Information We Store</h3>
            <ul className="list-disc pl-5 space-y-2 text-slate-300">
              <li>
                <strong>Account details:</strong> Email address, username, credit balance, VIP expiry timestamp, and
                saved risk calculator preferences stored in Supabase Authentication and profile tables.
              </li>
              <li>
                <strong>Journal &amp; scan records:</strong> Trade journal notes, lesson completion progress, and
                scanner logs linked to your user ID under Row Level Security (RLS).
              </li>
              <li>
                <strong>Abuse &amp; rate-limit protection:</strong> Server logs may record hashed network identifiers to
                enforce fair-use limits and protect payment endpoints.
              </li>
            </ul>

            <h3 className="type-h3 text-white pt-2">2.2 How Information Is Used</h3>
            <p>
              We use your data strictly to authenticate your account, persist your journal and risk settings, settle
              logged experimental scans, and verify billing orders. We do not sell user profiles to third-party brokers
              or advertisers.
            </p>
          </section>
        )}

        {/* TAB 3: RISK DISCLOSURE */}
        {activeTab === 'risk' && (
          <section
            id="legal-panel-risk"
            role="tabpanel"
            aria-labelledby="legal-tab-risk"
            className="space-y-4"
          >
            <h2 className="type-h2 text-rose-300 flex items-center gap-2">
              <span aria-hidden="true">⚠</span>
              <span>3. Risk Disclosure</span>
            </h2>

            <div className="p-4 rounded-2xl bg-rose-950/40 border border-rose-500/40 text-rose-100 text-sm">
              <strong>HIGH RISK WARNING:</strong> Trading foreign exchange, CFDs, digital/binary contracts, commodities,
              and cryptocurrencies involves substantial risk of losing all deposited funds. Never trade with money you
              cannot afford to lose.
            </div>

            <h3 className="type-h3 text-white pt-2">3.1 Setup Scanner Is Experimental With No Proven Edge</h3>
            <p>
              The Setup Scanner applies deterministic technical rules across recent market data and is provided purely as
              an <strong>experimental</strong> informational tool with <strong>no proven edge</strong>. It makes{' '}
              <strong>no performance promises</strong>. In fixed-payout binary contracts, negative mathematical expectancy
              overcomes naive entries (for example, at an 85% payout, breaking even requires over 54.05% wins).
            </p>

            <h3 className="type-h3 text-white pt-2">3.2 Not a Broker or Financial Advisor</h3>
            <p>
              {siteName} is <strong>not a broker</strong> and does not provide personalized investment advice. You must
              be at least <strong>18+</strong> and follow local laws in your country or state. Historical backtests
              shown on /results and live ledger statistics on /performance reflect past samples and do not predict future
              outcomes. {SIGNAL_INFO_DISCLAIMER}
            </p>
          </section>
        )}

        {/* TAB 4: COOKIE & STORAGE NOTICE */}
        {activeTab === 'cookies' && (
          <section
            id="legal-panel-cookies"
            role="tabpanel"
            aria-labelledby="legal-tab-cookies"
            className="space-y-4"
          >
            <h2 className="type-h2 text-white">4. Storage &amp; Cookie Notice</h2>
            <p>
              <strong>No analytics or advertising cookies are currently added or active on {siteName}.</strong> A separate
              cookie consent notice is required only if analytics or non-essential tracking tools are added in the
              future.
            </p>

            <h3 className="type-h3 text-white pt-2">4.1 Essential Browser Storage</h3>
            <p>
              {siteName} uses strictly necessary browser storage (<code>localStorage</code> and{' '}
              <code>sessionStorage</code>) solely to keep you signed in, remember your chosen market/profile settings,
              cache non-sensitive public branding configuration, and dismiss the PWA install prompt for 30 days.
            </p>
          </section>
        )}
      </div>

      {/* Footer Back Button */}
      <div className="flex flex-wrap justify-between items-center gap-3 text-sm text-slate-300 font-mono pt-2">
        <span>{siteName} &bull; Market Information &amp; Risk Tools (18+)</span>
        {onLaunchCockpit && (
          <button
            type="button"
            onClick={onLaunchCockpit}
            className="min-h-[44px] px-3 py-2 text-emerald-300 hover:underline font-bold cursor-pointer"
          >
            Return to Market Briefing &rarr;
          </button>
        )}
      </div>
    </div>
  );
}
