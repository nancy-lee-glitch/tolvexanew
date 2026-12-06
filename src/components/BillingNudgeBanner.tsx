import React, { useMemo, useState } from 'react';
import type { UserProfile } from '../types.ts';
import { getLowCreditNudge, getVipExpiryNudge } from '../utils/billingLogic.ts';

export interface BillingNudgeBannerProps {
  user: UserProfile | null;
  credits: number;
  postPaymentBanner: string | null;
  onDismissPostPayment: () => void;
  onOpenPricing: () => void;
}

export function BillingNudgeBanner({
  user,
  credits,
  postPaymentBanner,
  onDismissPostPayment,
  onOpenPricing,
}: BillingNudgeBannerProps) {
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());

  const vipNudge = useMemo(() => getVipExpiryNudge(user), [user]);
  const creditNudge = useMemo(() => getLowCreditNudge(user, credits), [user, credits]);
  const activeNudge =
    (vipNudge && !dismissedIds.has(vipNudge.id) && vipNudge) ||
    (creditNudge && !dismissedIds.has(creditNudge.id) && creditNudge) ||
    null;

  const dismissNudge = (id: string) => {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  if (!postPaymentBanner && !activeNudge) return null;

  return (
    <div className="space-y-2 font-sans">
      {postPaymentBanner && (
        <div
          data-testid="post-payment-banner"
          className="rounded-2xl border border-emerald-500/50 bg-emerald-950/40 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm text-emerald-100"
        >
          <span className="font-semibold">{postPaymentBanner}</span>
          <button
            type="button"
            onClick={onDismissPostPayment}
            className="min-h-[36px] px-2.5 text-xs font-bold text-emerald-300 hover:text-white cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {activeNudge && (
        <div
          data-testid={`nudge-banner-${activeNudge.kind}`}
          className={`rounded-2xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm ${
            activeNudge.tone === 'rose'
              ? 'border-rose-500/40 bg-rose-950/30 text-rose-100'
              : 'border-amber-500/40 bg-amber-950/30 text-amber-100'
          }`}
        >
          <div className="space-y-0.5">
            <div className="font-bold">{activeNudge.title}</div>
            <p className="text-xs opacity-90">{activeNudge.body}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenPricing}
              className="min-h-[40px] px-4 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black transition cursor-pointer"
            >
              {activeNudge.ctaLabel}
            </button>
            <button
              type="button"
              onClick={() => dismissNudge(activeNudge.id)}
              className="min-h-[40px] px-2.5 text-xs text-slate-300 hover:text-white cursor-pointer"
            >
              Later
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
