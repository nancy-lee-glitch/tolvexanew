import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NowPaymentsPayment, SiteSettings, UserProfile } from '../types.ts';
import {
  buildReceiptData,
  buildResumablePayment,
  formatLedgerReasonPlain,
  isVipUserActive,
  normalizeUserOrders,
  type NormalizedOrder,
  type ReceiptData,
} from '../utils/billingLogic.ts';
import {
  fetchUserBillingSummary,
  type UserBillingSummary,
} from '../utils/siteConfigManager.ts';
import { redeemVipKeyWithSupabase } from '../utils/supabaseClient.ts';
import { useBrand } from '../utils/brand.ts';
import { useFocusTrap } from '../utils/useFocusTrap.ts';

export interface BillingPageProps {
  user: UserProfile | null;
  siteSettings: SiteSettings;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onOpenPricing: () => void;
  onResumePayment: (payment: NowPaymentsPayment) => void;
  onUserUpdated: (user: UserProfile | null) => void;
  onOpenRefundPolicy: () => void;
  onBackToCockpit: () => void;
}

function getOrderToneClass(status: NormalizedOrder['status']): string {
  if (status === 'done') return 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10';
  if (status === 'confirming' || status === 'waiting' || status === 'pending_review') {
    return 'text-amber-300 border-amber-500/40 bg-amber-500/10';
  }
  if (status === 'partial_review') return 'text-amber-200 border-amber-500/50 bg-amber-950/40';
  return 'text-rose-300 border-rose-500/40 bg-rose-500/10';
}

export function BillingPage({
  user,
  siteSettings,
  onOpenAuth,
  onOpenPricing,
  onResumePayment,
  onUserUpdated,
  onOpenRefundPolicy,
  onBackToCockpit,
}: BillingPageProps) {
  const { siteName } = useBrand();
  const [summary, setSummary] = useState<UserBillingSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [vipCode, setVipCode] = useState<string>('');
  const [redeeming, setRedeeming] = useState<boolean>(false);
  const [redeemFeedback, setRedeemFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const [receiptOrder, setReceiptOrder] = useState<NormalizedOrder | null>(null);

  const loadBilling = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    const res = await fetchUserBillingSummary();
    setLoading(false);
    if (res.success && res.data) {
      setSummary(res.data);
    } else {
      setError(res.error || 'Could not load billing history.');
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      loadBilling();
    } else {
      setSummary(null);
    }
  }, [user, loadBilling]);

  const orders = useMemo(
    () =>
      summary
        ? normalizeUserOrders(summary.paymentOrders, summary.directOrders)
        : [],
    [summary]
  );

  const receiptData = useMemo<ReceiptData | null>(
    () => (receiptOrder ? buildReceiptData(receiptOrder) : null),
    [receiptOrder]
  );

  const receiptDialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(Boolean(receiptData), receiptDialogRef, () =>
    setReceiptOrder(null)
  );

  const handleRedeemCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !vipCode.trim() || redeeming) return;
    setRedeeming(true);
    setRedeemFeedback(null);

    const res = await redeemVipKeyWithSupabase(vipCode.trim(), user);
    setRedeeming(false);

    if (res.success) {
      setRedeemFeedback({ ok: true, message: res.message });
      setVipCode('');
      if (res.user) {
        onUserUpdated(res.user);
      }
      await loadBilling();
    } else {
      setRedeemFeedback({ ok: false, message: res.message });
    }
  };

  if (!user) {
    return (
      <div
        data-testid="billing-guest-gate"
        className="max-w-xl mx-auto bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4 text-center font-sans"
      >
        <h1 className="text-xl font-bold text-white">Credits &amp; billing</h1>
        <p className="text-sm text-slate-300 leading-relaxed">
          Sign in to view your scanner credits, VIP status, credit history, and open payment orders.
        </p>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => onOpenAuth('login')}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm transition cursor-pointer"
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={onOpenPricing}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold text-sm transition cursor-pointer"
          >
            See plans
          </button>
        </div>
      </div>
    );
  }

  const activeVip = summary ? summary.profile.isVip : isVipUserActive(user);
  const creditsBalance = summary ? summary.profile.credits : user.credits;
  const vipDaysLeft = summary ? summary.profile.vipDaysLeft : user.vip_days_left ?? 0;
  const vipHoursLeft = summary ? summary.profile.vipHoursLeft : user.vip_hours_left ?? 0;
  const vipExpiresAt = summary ? summary.profile.vipExpiresAt : user.vip_expires_at;

  return (
    <div data-testid="billing-page" className="max-w-4xl mx-auto space-y-6 font-sans">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-white">Credits &amp; billing</h1>
          <p className="text-sm text-slate-400">
            Account balance, VIP pass status, orders, and credit changes for {user.username}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onBackToCockpit}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-sm text-slate-200 font-semibold transition cursor-pointer"
          >
            Back to Cockpit
          </button>
          <button
            type="button"
            onClick={onOpenPricing}
            className="min-h-[44px] px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm transition cursor-pointer"
          >
            {activeVip ? 'Extend VIP or buy credits' : 'Buy credits or VIP'}
          </button>
        </div>
      </div>

      {/* Summary Balance + VIP Card */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4 tabular-nums">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="space-y-1">
            <div className="text-xs font-mono uppercase tracking-wider text-slate-400 font-bold">
              Scanner Credits
            </div>
            <div className="text-3xl font-black text-emerald-400 font-mono">
              {creditsBalance} CR
            </div>
            {summary && (
              <p className="text-xs text-slate-400">
                Quick Trade scan: {summary.creditCosts.binary} CR &bull; MT5 plan: {summary.creditCosts.mt5} CR. WAIT outcomes are always free.
              </p>
            )}
          </div>
          {!activeVip && (
            <button
              type="button"
              onClick={onOpenPricing}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-bold w-fit transition cursor-pointer"
            >
              Top up credits
            </button>
          )}
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="space-y-1">
            <div className="text-xs font-mono uppercase tracking-wider text-slate-400 font-bold">
              VIP Pass Status
            </div>
            {activeVip ? (
              <>
                <div className="text-2xl font-black text-amber-300 font-mono">
                  Active ({vipDaysLeft}d {vipHoursLeft}h left)
                </div>
                <p className="text-xs text-slate-400">
                  {vipExpiresAt
                    ? `Expires ${new Date(vipExpiresAt).toLocaleDateString('en-US', {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                      })}. Renewing stacks 30 extra days on top.`
                    : 'VIP pass active.'}
                </p>
              </>
            ) : (
              <>
                <div className="text-2xl font-bold text-slate-200">Free / Credits tier</div>
                <p className="text-xs text-slate-400">
                  Upgrade to 30-day VIP for all scanner assets, exports, alerts, and saved profiles.
                </p>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onOpenPricing}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-sm font-black w-fit transition cursor-pointer"
          >
            {activeVip ? 'Extend 30 days' : 'Get 30-day VIP'}
          </button>
        </div>
      </section>

      {/* VIP Activation Code Redeem */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
        <div>
          <h2 className="text-base font-bold text-white">Have a VIP activation code?</h2>
          <p className="text-xs text-slate-400">
            Codes extend your VIP time right away (stacking on top of any active days).
          </p>
        </div>
        <form onSubmit={handleRedeemCode} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={vipCode}
            onChange={(e) => setVipCode(e.target.value)}
            placeholder="Enter code (e.g. PT-VIP-...)"
            className="flex-1 min-h-[44px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white font-mono uppercase focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={redeeming || !vipCode.trim()}
            className="min-h-[44px] px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black text-sm transition cursor-pointer shrink-0"
          >
            {redeeming ? 'Redeeming...' : 'Redeem code'}
          </button>
        </form>
        {redeemFeedback && (
          <div
            className={`text-sm px-3 py-2 rounded-xl border ${
              redeemFeedback.ok
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
            }`}
          >
            {redeemFeedback.message}
          </div>
        )}
      </section>

      {/* Orders & Payments Section */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold text-white">Orders &amp; payments</h2>
          <button
            type="button"
            onClick={loadBilling}
            disabled={loading}
            className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs font-mono text-slate-300 cursor-pointer"
          >
            {loading ? 'Loading...' : 'Refresh'}
          </button>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-500/40 text-rose-200 text-sm flex items-center justify-between gap-2">
            <span>{error}</span>
            <button
              type="button"
              onClick={loadBilling}
              className="px-3 py-1.5 rounded-lg bg-rose-900 text-white text-xs font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {loading && !summary ? (
          <div className="h-28 rounded-xl bg-slate-950 border border-slate-800 animate-pulse" />
        ) : orders.length === 0 ? (
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-6 text-center space-y-2">
            <p className="text-sm text-slate-300">You have not placed any orders yet.</p>
            <button
              type="button"
              onClick={onOpenPricing}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-semibold cursor-pointer"
            >
              Browse credit packs &amp; VIP
            </button>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto border border-slate-800 rounded-xl">
              <table className="w-full text-left text-sm tabular-nums">
                <thead className="bg-slate-950 text-slate-400 text-xs font-mono uppercase">
                  <tr>
                    <th className="p-3">Date</th>
                    <th className="p-3">Package</th>
                    <th className="p-3">Amount</th>
                    <th className="p-3">Method</th>
                    <th className="p-3">Status</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 text-slate-200">
                  {orders.map((ord) => {
                    const resumable = buildResumablePayment(ord);
                    return (
                      <tr key={`${ord.source}-${ord.id}`}>
                        <td className="p-3 text-xs text-slate-400 whitespace-nowrap">
                          {new Date(ord.createdAt).toLocaleDateString()}
                        </td>
                        <td className="p-3 font-semibold text-white">{ord.packageName}</td>
                        <td className="p-3 font-mono">${ord.amountUsd.toFixed(2)}</td>
                        <td className="p-3 text-xs text-slate-300">{ord.methodLabel}</td>
                        <td className="p-3">
                          <span
                            className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-lg border ${getOrderToneClass(
                              ord.status
                            )}`}
                          >
                            {ord.statusLabel}
                          </span>
                        </td>
                        <td className="p-3 text-right space-x-2 whitespace-nowrap">
                          {resumable && (
                            <button
                              type="button"
                              onClick={() => onResumePayment(resumable)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer"
                            >
                              Resume payment
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setReceiptOrder(ord)}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
                          >
                            Receipt
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Order Cards */}
            <div className="md:hidden space-y-2.5 tabular-nums">
              {orders.map((ord) => {
                const resumable = buildResumablePayment(ord);
                return (
                  <div
                    key={`${ord.source}-${ord.id}`}
                    className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-white text-sm">{ord.packageName}</div>
                        <div className="text-xs text-slate-400">
                          {new Date(ord.createdAt).toLocaleDateString()} &bull; {ord.methodLabel}
                        </div>
                      </div>
                      <div className="font-mono font-bold text-white text-sm">
                        ${ord.amountUsd.toFixed(2)}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 rounded-lg border ${getOrderToneClass(
                          ord.status
                        )}`}
                      >
                        {ord.statusLabel}
                      </span>
                      <div className="flex items-center gap-2">
                        {resumable && (
                          <button
                            type="button"
                            onClick={() => onResumePayment(resumable)}
                            className="min-h-[40px] px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer"
                          >
                            Resume
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setReceiptOrder(ord)}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold cursor-pointer"
                        >
                          Receipt
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Credit History Ledger */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
        <h2 className="text-base font-bold text-white">Credit history</h2>

        {loading && !summary ? (
          <div className="h-24 rounded-xl bg-slate-950 border border-slate-800 animate-pulse" />
        ) : !summary || summary.ledger.length === 0 ? (
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-5 text-center text-sm text-slate-400">
            No credit activity recorded yet.
          </div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto border border-slate-800 rounded-xl">
              <table className="w-full text-left text-sm tabular-nums">
                <thead className="bg-slate-950 text-slate-400 text-xs font-mono uppercase">
                  <tr>
                    <th className="p-3">When</th>
                    <th className="p-3">Activity</th>
                    <th className="p-3 text-right">Change</th>
                    <th className="p-3 text-right">Balance after</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 text-slate-200">
                  {summary.ledger.map((row) => (
                    <tr key={row.id}>
                      <td className="p-3 text-xs text-slate-400 whitespace-nowrap">
                        {new Date(row.created_at).toLocaleString()}
                      </td>
                      <td className="p-3 text-slate-200">{formatLedgerReasonPlain(row.reason)}</td>
                      <td
                        className={`p-3 text-right font-mono font-bold ${
                          row.delta >= 0 ? 'text-emerald-400' : 'text-amber-300'
                        }`}
                      >
                        {row.delta > 0 ? `+${row.delta}` : row.delta}
                      </td>
                      <td className="p-3 text-right font-mono text-white">
                        {row.balance_after} CR
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="md:hidden space-y-2 tabular-nums">
              {summary.ledger.map((row) => (
                <div
                  key={row.id}
                  className="bg-slate-950 border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">
                      {formatLedgerReasonPlain(row.reason)}
                    </div>
                    <div className="text-xs text-slate-400">
                      {new Date(row.created_at).toLocaleDateString()}
                    </div>
                  </div>
                  <div className="text-right font-mono shrink-0">
                    <div
                      className={`text-sm font-bold ${
                        row.delta >= 0 ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {row.delta > 0 ? `+${row.delta}` : row.delta}
                    </div>
                    <div className="text-xs text-slate-400">{row.balance_after} CR</div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      {/* Need help with a payment? */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-white">Need help with a payment?</h2>
          <p className="text-xs text-slate-400 max-w-xl">
            Include your Payment ID or transaction hash when reaching out to {siteName} support.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {siteSettings.supportEmail && (
            <a
              href={`mailto:${siteSettings.supportEmail}`}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-semibold inline-flex items-center"
            >
              Email support
            </a>
          )}
          {siteSettings.supportTelegram && (
            <a
              href={siteSettings.supportTelegram}
              target="_blank"
              rel="noreferrer"
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-300 text-sm font-semibold inline-flex items-center"
            >
              Telegram
            </a>
          )}
          {siteSettings.supportWhatsapp && (
            <a
              href={siteSettings.supportWhatsapp}
              target="_blank"
              rel="noreferrer"
              className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 text-sm font-semibold inline-flex items-center"
            >
              WhatsApp
            </a>
          )}
          <button
            type="button"
            onClick={onOpenRefundPolicy}
            className="min-h-[44px] px-3 py-2 text-xs text-slate-300 hover:text-white underline cursor-pointer"
          >
            Refund policy
          </button>
        </div>
      </section>

      {/* Printable Receipt Modal */}
      {receiptData && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="billing-receipt-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
        >
          <div
            ref={receiptDialogRef}
            tabIndex={-1}
            className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl focus:outline-none"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <div className="text-xs font-mono text-slate-400 uppercase">{siteName} Receipt</div>
                <h2 id="billing-receipt-title" className="text-lg font-bold text-white">
                  {receiptData.packageName}
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close receipt modal"
                onClick={() => setReceiptOrder(null)}
                className="min-h-[44px] px-3 text-slate-300 hover:text-white cursor-pointer"
              >
                Close
              </button>
            </div>

            <dl className="space-y-2 text-sm tabular-nums">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Order ID</dt>
                <dd className="font-mono text-white text-right break-all">{receiptData.orderId}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Date</dt>
                <dd className="text-white text-right">{receiptData.dateText}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Amount</dt>
                <dd className="font-mono font-bold text-emerald-400 text-right">
                  {receiptData.amountUsdText}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Method</dt>
                <dd className="text-white text-right">{receiptData.methodLabel}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Status</dt>
                <dd className="text-white text-right">{receiptData.statusLabel}</dd>
              </div>
              <div className="pt-2 border-t border-slate-800">
                <dt className="text-xs text-slate-400">{receiptData.referenceLabel}</dt>
                <dd className="font-mono text-xs text-slate-200 break-all mt-0.5">
                  {receiptData.referenceValue}
                </dd>
              </div>
            </dl>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm cursor-pointer"
              >
                Print receipt
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
