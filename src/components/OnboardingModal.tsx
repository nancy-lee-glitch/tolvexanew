import React, { useRef, useState } from 'react';
import { useBrand } from '../utils/brand.ts';
import { useFocusTrap } from '../utils/useFocusTrap.ts';

interface OnboardingModalProps {
  isOpen: boolean;
  onComplete: () => void;
}

export function OnboardingModal({ isOpen, onComplete }: OnboardingModalProps) {
  const { siteName } = useBrand();
  const [step, setStep] = useState<number>(0);
  const [understood, setUnderstood] = useState<boolean>(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap(isOpen, dialogRef, () => {
    if (step === 2 && understood) {
      onComplete();
    }
  });

  if (!isOpen) return null;

  const isFirst = step === 0;
  const isLast = step === 2;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-modal-title"
      data-testid="onboarding-modal"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="w-full max-w-lg bg-slate-900 border border-slate-700 rounded-3xl p-5 sm:p-7 shadow-2xl space-y-5 text-slate-100 focus:outline-none"
      >
        {/* Header & Progress */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div className="space-y-1">
            <span className="text-sm font-mono font-bold text-emerald-300 uppercase tracking-wider block">
              Step {step + 1} of 3
            </span>
            <h2 id="onboarding-modal-title" className="type-h2 text-white">
              {step === 0 && `What ${siteName} is — and is not`}
              {step === 1 && 'How to read the Market Briefing'}
              {step === 2 && 'Risk reminder before you start'}
            </h2>
          </div>

          <div className="flex items-center gap-1.5" aria-label={`Progress: step ${step + 1} of 3`}>
            {[0, 1, 2].map((idx) => (
              <span
                key={idx}
                className={`h-2 rounded-full transition-all ${
                  idx === step ? 'w-6 bg-emerald-400' : idx < step ? 'w-2.5 bg-emerald-600' : 'w-2.5 bg-slate-700'
                }`}
              />
            ))}
          </div>
        </div>

        {/* Screen 1: What this site is and is not */}
        {step === 0 && (
          <div className="space-y-4 type-body text-slate-200" data-testid="onboarding-screen-1">
            <div className="rounded-2xl border border-emerald-500/35 bg-emerald-950/25 p-4 space-y-1.5">
              <div className="font-mono text-sm font-bold text-emerald-300">What {siteName} IS</div>
              <p className="text-sm text-slate-200 leading-relaxed">
                A plain-English Market Briefing, volatility Conditions Gate, Risk Toolkit, Journal, and short Lessons
                plus an experimental Setup Scanner (1m, 2m, 3m, 4m, or 5m binary and MT5 setups).
              </p>
            </div>
            <div className="rounded-2xl border border-amber-500/35 bg-amber-950/25 p-4 space-y-1.5">
              <div className="font-mono text-sm font-bold text-amber-300">What {siteName} IS NOT</div>
              <p className="text-sm text-slate-200 leading-relaxed">
                Not a broker, custodian, or financial advisor. The Setup Scanner has no proven edge and never guarantees
                profits or win rates.
              </p>
            </div>
          </div>
        )}

        {/* Screen 2: How to read the Market Briefing */}
        {step === 1 && (
          <div className="space-y-3 type-body text-slate-200" data-testid="onboarding-screen-2">
            <p className="text-sm text-slate-300">
              Start on the free Market Briefing tab before checking any setup:
            </p>
            <ul className="space-y-2.5 text-sm">
              <li className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                <strong className="text-white block">1. Trend &amp; Volatility</strong>
                <span className="text-slate-300">
                  Check whether D1, H4, H1, and M15 point the same way and how today&rsquo;s volatility compares with the last 30 days.
                </span>
              </li>
              <li className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                <strong className="text-white block">2. Hours, Levels &amp; News</strong>
                <span className="text-slate-300">
                  See whether UTC session hours are busier or quieter, note the nearest support/resistance levels, and spot high-impact news windows.
                </span>
              </li>
              <li className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                <strong className="text-white block">3. Conditions Gate</strong>
                <span className="text-slate-300">
                  Watch for CAUTION or NOT ADVISED flags when spreads, news, or daily loss limits indicate sitting out.
                </span>
              </li>
            </ul>
          </div>
        )}

        {/* Screen 3: Risk reminder with required "I understand" tap */}
        {step === 2 && (
          <div className="space-y-4 type-body text-slate-200" data-testid="onboarding-screen-3">
            <div className="rounded-2xl border border-rose-500/40 bg-rose-950/30 p-4 space-y-2 text-sm text-rose-100">
              <p className="font-bold text-rose-200">Capital Risk Reminder (18+)</p>
              <p>
                Losses are normal even in structured trading. Keep risk small (1% default, never above 3% per trade), set
                your daily loss limit and loss-streak break in the Risk Toolkit, and verify every setup on a demo account
                first.
              </p>
            </div>

            <label
              htmlFor="onboarding-understand-checkbox"
              className="flex items-start gap-3 p-3.5 rounded-2xl bg-slate-950 border border-slate-700 cursor-pointer select-none"
            >
              <input
                id="onboarding-understand-checkbox"
                type="checkbox"
                checked={understood}
                onChange={(e) => setUnderstood(e.target.checked)}
                data-testid="onboarding-understand-checkbox"
                className="mt-1 w-5 h-5 rounded border-slate-600 bg-slate-900 text-emerald-500 shrink-0 cursor-pointer"
              />
              <span className="text-sm text-slate-100 leading-relaxed">
                <strong>I understand</strong> that {siteName} provides market information only, the Setup Scanner is
                experimental with no proven edge, and I am responsible for my own trades and local laws.
              </span>
            </label>
          </div>
        )}

        {/* Footer Controls */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-800 pt-4">
          {!isFirst ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-mono font-bold transition cursor-pointer"
            >
              &larr; Back
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setStep(2)}
              className="min-h-[44px] px-3 py-2 text-sm text-slate-300 hover:text-white font-mono cursor-pointer"
            >
              Skip to risk check
            </button>
          )}

          {!isLast ? (
            <button
              type="button"
              data-testid="onboarding-next-btn"
              onClick={() => setStep((s) => Math.min(2, s + 1))}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-mono font-black transition cursor-pointer"
            >
              Next &rarr;
            </button>
          ) : (
            <button
              type="button"
              data-testid="onboarding-complete-btn"
              disabled={!understood}
              onClick={onComplete}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-400 text-slate-950 text-sm font-mono font-black transition cursor-pointer disabled:cursor-not-allowed"
            >
              Enter {siteName}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
