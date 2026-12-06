import React from 'react';
import { SafeImage } from './SafeImage.tsx';
import { useBrand } from '../utils/brand.ts';

interface AboutPageProps {
  onGetStarted: () => void;
  onLaunchCockpit: () => void;
}

export function AboutPage({ onGetStarted, onLaunchCockpit }: AboutPageProps) {
  const { siteName } = useBrand();
  return (
    <div className="max-w-5xl mx-auto px-4 py-8 space-y-16">
      {/* Header */}
      <div className="text-center space-y-3 max-w-2xl mx-auto">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-950/80 border border-emerald-500/30 text-xs font-mono text-emerald-400">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span>Quantitative Engineering &amp; Risk Discipline</span>
        </div>
        <h1 className="type-h1 font-black text-white font-mono">
          About {siteName}
        </h1>
        <p className="text-sm text-slate-300 leading-relaxed">
          Transparent multi-timeframe market information and behavioral risk discipline tools for forex, metals, crypto, and indices.
        </p>
      </div>

      {/* Hero Visual */}
      <div className="aspect-[21/9] w-full rounded-3xl overflow-hidden border border-slate-800 relative">
        <SafeImage
          src="/og-image.jpg"
          alt="Quantitative Research Trading Desk"
          fallbackTitle={`${siteName} Quantitative Laboratory`}
          width={1200}
          height={630}
          className="w-full h-full object-cover opacity-85"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/30 to-transparent flex items-end p-6">
          <div className="font-mono text-sm text-emerald-300">
            <strong>{siteName} Core Lab</strong> &bull; Multi-Timeframe Context &amp; Risk Tools
          </div>
        </div>
      </div>

      {/* Mission & Core Philosophy */}
      <div className="grid md:grid-cols-2 gap-8 items-center">
        <div className="space-y-4">
          <span className="text-sm font-mono font-bold uppercase text-emerald-400 tracking-widest">
            Our Mission
          </span>
          <h2 className="type-h2 font-black text-white font-mono">
            Structured Multi-Timeframe Analysis for Retail Traders
          </h2>
          <p className="text-sm text-slate-200 leading-relaxed">
            Large trading firms rely on low-latency data feeds and disciplined risk checks, while retail traders are often sold black-box promises or bots claiming guaranteed accuracy.
          </p>
          <p className="text-sm text-slate-300 leading-relaxed">
            {siteName} is a transparent software companion that presents observable multi-timeframe context, checks adverse market conditions before you size a trade, and encourages strict 1%&ndash;2% risk-per-trade discipline.
          </p>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 space-y-4 font-mono">
          <h3 className="text-sm font-bold text-white uppercase tracking-wider text-emerald-400">
            Non-Custodial Commitment
          </h3>
          <ul className="space-y-3 text-xs text-slate-300">
            <li className="flex items-start gap-2">
              <span className="text-emerald-400 font-bold">✓</span>
              <span><strong>Zero Deposit Handling:</strong> We never accept trading capital or touch user funds. You trade exclusively on your own licensed broker accounts.</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="text-emerald-400 font-bold">✓</span>
              <span><strong>Direct Deriv Feed:</strong> Live ticks stream straight from Deriv&apos;s authoritative WebSocket servers with zero intermediary delays.</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="text-emerald-400 font-bold">✓</span>
              <span><strong>Mandatory Honest Logging:</strong> Every trade is validated through our outcome feedback loop to eliminate survivorship bias in performance stats.</span>
            </li>
          </ul>
        </div>
      </div>

      {/* The 4 Architectural Pillars */}
      <div className="space-y-6">
        <div className="text-center space-y-1">
          <span className="text-xs font-mono font-bold uppercase text-amber-400 tracking-widest">
            Engineering Rigor
          </span>
          <h2 className="text-xl sm:text-2xl font-black text-white font-mono">
            The 4 Architectural Pillars of {siteName}
          </h2>
        </div>

        <div className="grid md:grid-cols-2 gap-4 font-mono text-sm">
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-2">
            <h3 className="text-emerald-400 font-bold type-h3">01. Multi-Timeframe Confluence</h3>
            <p className="font-sans text-sm text-slate-300 leading-relaxed">
              Briefings and experimental scans evaluate M15, H1, H4, and M1/M5 candle structure alongside live tick momentum without black-box claims.
            </p>
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-2">
            <h3 className="text-teal-400 font-bold type-h3">02. Conditions Gate First</h3>
            <p className="font-sans text-sm text-slate-300 leading-relaxed">
              Checks market closure, stale quote feeds, upcoming macro events, daily rollover windows, and loss streaks before scanning.
            </p>
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-2">
            <h3 className="text-amber-400 font-bold type-h3">03. 1%–2% Capital Preservation</h3>
            <p className="font-sans text-sm text-slate-300 leading-relaxed">
              Martingale staking increases ruin risk. Built-in calculators size MT5 lots cleanly and compute break-even win rates before you stake.
            </p>
          </div>

          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-2">
            <h3 className="text-indigo-400 font-bold type-h3">04. Honest Settlement &amp; No Edge Claims</h3>
            <p className="font-sans text-sm text-slate-300 leading-relaxed">
              The Setup Scanner is experimental with no proven statistical edge. Logged scans settle objectively on the server for transparent review.
            </p>
          </div>
        </div>
      </div>

      {/* Regulatory & Risk Transparency */}
      <div className="bg-slate-900/50 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-4 font-sans text-sm text-slate-300">
        <h2 className="type-h3 font-mono font-bold text-slate-100 uppercase">
          Regulatory Compliance &amp; Risk Disclosure
        </h2>
        <p className="leading-relaxed">
          Trading binary options, digital contracts, CFDs, and foreign exchange entails substantial risk of financial loss. Simulated synthetic indices carry no proven technical edge and are intended for practice use only. Past performance, backtests, and historical statistics do not guarantee future results.
        </p>
        <p className="leading-relaxed">
          {siteName} is a market-information and risk software companion, not a registered investment advisor, broker, or financial manager. You must be 18+ and follow local laws. Never trade with money you cannot afford to lose.
        </p>
      </div>

      {/* CTA Footer */}
      <div className="text-center space-y-4 pt-4">
        <h3 className="text-lg font-bold text-white font-mono">Ready to explore the terminal?</h3>
        <div className="flex flex-wrap justify-center gap-3 font-mono">
          <button
            type="button"
            onClick={onGetStarted}
            className="py-3 px-6 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs rounded-xl transition shadow-lg shadow-emerald-500/20"
          >
            Get Started Free (10 Credits) &rarr;
          </button>
          <button
            type="button"
            onClick={onLaunchCockpit}
            className="py-3 px-5 bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs rounded-xl transition"
          >
            Launch Live Cockpit
          </button>
        </div>
      </div>
    </div>
  );
}
