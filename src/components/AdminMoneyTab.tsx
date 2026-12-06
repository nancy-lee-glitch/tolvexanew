import React from 'react';
import type { DirectWalletOrder } from '../types.ts';
import {
  ALL_CHECKOUT_COINS,
  aggregateDailyRevenue,
  type CreditCostsConfig,
  type ScannerLimitsConfig,
} from '../utils/billingLogic.ts';
import { SYMBOL_REGISTRY } from '../services/symbolMap.ts';

export interface AdminMoneyTabProps {
  directOrders: DirectWalletOrder[];
  moneyDirectRaw: any[];
  moneyGatewayRaw: any[];
  ordersLoading: boolean;
  orderActionLoading: string | null;
  onRefreshOrders: () => void;
  onApproveOrder: (order: DirectWalletOrder) => void;
  onRejectOrder: (order: DirectWalletOrder) => void;
  onGatewayOrderAction: (paymentId: string, action: 'approve_gateway' | 'mark_gateway_failed') => void;
  creditCosts: CreditCostsConfig;
  setCreditCosts: React.Dispatch<React.SetStateAction<CreditCostsConfig>>;
  scannerLimits: ScannerLimitsConfig;
  setScannerLimits: React.Dispatch<React.SetStateAction<ScannerLimitsConfig>>;
  rulesSaving: boolean;
  onSaveCreditCosts: () => void;
  onSaveScannerRules: () => void;
  auditLogs: any[];
  auditLoading: boolean;
  auditActionFilter: string;
  setAuditActionFilter: (val: string) => void;
  onRefreshAuditLogs: (filterVal?: string) => void;
}

export function AdminMoneyTab({
  directOrders,
  moneyDirectRaw,
  moneyGatewayRaw,
  ordersLoading,
  orderActionLoading,
  onRefreshOrders,
  onApproveOrder,
  onRejectOrder,
  onGatewayOrderAction,
  creditCosts,
  setCreditCosts,
  scannerLimits,
  setScannerLimits,
  rulesSaving,
  onSaveCreditCosts,
  onSaveScannerRules,
  auditLogs,
  auditLoading,
  auditActionFilter,
  setAuditActionFilter,
  onRefreshAuditLogs,
}: AdminMoneyTabProps) {
  const revSummary = aggregateDailyRevenue(moneyGatewayRaw, moneyDirectRaw, 30);
  const partialOrIssueGateway = moneyGatewayRaw.filter((g) => {
    const st = String(g.status || '').toLowerCase();
    return st === 'partially_paid' || st === 'failed' || st === 'expired' || st === 'waiting' || st === 'confirming';
  });

  return (
    <div className="space-y-6 font-mono text-xs tabular-nums">
      {/* Revenue Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
          <div className="text-[11px] text-slate-400 uppercase font-bold">Total Completed Revenue</div>
          <div className="text-2xl font-black text-emerald-400">
            ${revSummary.totalRevenueUsd.toFixed(2)}
          </div>
          <div className="text-[11px] text-slate-500">
            {revSummary.completedOrdersCount} completed orders (last 300)
          </div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
          <div className="text-[11px] text-slate-400 uppercase font-bold">Pending Manual Reviews</div>
          <div className="text-2xl font-black text-amber-300">
            {directOrders.filter((o) => o.status === 'pending_admin').length}
          </div>
          <div className="text-[11px] text-slate-500">Direct wallet TXIDs awaiting decision</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-1">
          <div className="text-[11px] text-slate-400 uppercase font-bold">Partial / Stuck Gateway</div>
          <div className="text-2xl font-black text-rose-300">
            {moneyGatewayRaw.filter((g) => String(g.status || '').toLowerCase() === 'partially_paid').length}
          </div>
          <div className="text-[11px] text-slate-500">Partially paid gateway orders</div>
        </div>
      </div>

      {/* 1. Direct Wallet Deposit Queue */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-white uppercase">
              Pending Manual &amp; Direct Wallet Orders
            </h3>
            <p className="text-xs text-slate-400 font-sans">
              Manual transfers only unlock credits or VIP after explicit approval here.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefreshOrders}
            disabled={ordersLoading}
            className="py-1.5 px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs transition self-start sm:self-auto cursor-pointer"
          >
            {ordersLoading ? 'Refreshing...' : 'Refresh Orders'}
          </button>
        </div>

        <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-950/60">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400 uppercase text-[10px] bg-slate-950">
                <th className="p-3">Order &amp; Time</th>
                <th className="p-3">Trader</th>
                <th className="p-3">Package</th>
                <th className="p-3">TXID / Proof</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {directOrders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-slate-500 font-sans">
                    No manual orders submitted yet.
                  </td>
                </tr>
              ) : (
                directOrders.map((ord) => (
                  <tr key={ord.id} className="hover:bg-slate-900/50">
                    <td className="p-3">
                      <div className="font-bold text-white">#{ord.id}</div>
                      <div className="text-[10px] text-slate-500">
                        {new Date(ord.createdAt).toLocaleString()}
                      </div>
                    </td>
                    <td className="p-3">
                      <div className="font-bold text-emerald-400">{ord.username}</div>
                      {ord.userEmail && <div className="text-[10px] text-slate-500">{ord.userEmail}</div>}
                    </td>
                    <td className="p-3">
                      <div className="text-white font-bold">
                        {ord.packageName} (${ord.amountUsd})
                      </div>
                    </td>
                    <td className="p-3 max-w-[200px]">
                      <div className="truncate text-slate-300 bg-slate-950 p-1 rounded border border-slate-800 text-[10px]">
                        {ord.txHash}
                      </div>
                      {ord.proof_url && (
                        <a
                          href={ord.proof_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[10px] text-sky-400 hover:underline inline-block mt-0.5"
                        >
                          Proof link &rarr;
                        </a>
                      )}
                    </td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                          ord.status === 'pending_admin'
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                            : ord.status === 'approved'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                            : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                        }`}
                      >
                        {ord.status.toUpperCase()}
                      </span>
                    </td>
                    <td className="p-3 text-right">
                      {ord.status === 'pending_admin' ? (
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={orderActionLoading === ord.id}
                            onClick={() => onApproveOrder(ord)}
                            className="py-1 px-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-lg text-[11px] cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={orderActionLoading === ord.id}
                            onClick={() => onRejectOrder(ord)}
                            className="py-1 px-2.5 bg-rose-950 hover:bg-rose-900 border border-rose-800 text-rose-300 font-bold rounded-lg text-[11px] cursor-pointer"
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-500">Processed</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Gateway Orders Queue (Partial / Open / Failed) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div>
          <h3 className="text-sm font-black text-white uppercase">
            Gateway Orders Queue (Partial, Open &amp; Failed)
          </h3>
          <p className="text-xs text-slate-400 font-sans">
            Review partially paid or stuck crypto gateway invoices and resolve them via atomic order fulfillment.
          </p>
        </div>
        <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-950/60">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400 uppercase text-[10px] bg-slate-950">
                <th className="p-3">Payment ID</th>
                <th className="p-3">Trader</th>
                <th className="p-3">Package</th>
                <th className="p-3">Coin / Amount</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {partialOrIssueGateway.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-slate-500 font-sans">
                    No partial or open gateway orders needing attention.
                  </td>
                </tr>
              ) : (
                partialOrIssueGateway.map((gw) => {
                  const st = String(gw.status || '').toLowerCase();
                  return (
                    <tr key={gw.payment_id}>
                      <td className="p-3 text-white font-bold">{gw.payment_id}</td>
                      <td className="p-3 text-slate-300">
                        {gw.users?.username || `User #${gw.user_id}`}
                      </td>
                      <td className="p-3 text-white">
                        {gw.package_name} (${Number(gw.price_amount || 0).toFixed(2)})
                      </td>
                      <td className="p-3 text-slate-300">
                        {gw.pay_amount} {String(gw.pay_currency || '').toUpperCase()}
                      </td>
                      <td className="p-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            st === 'partially_paid'
                              ? 'bg-amber-500/20 text-amber-300'
                              : st === 'failed' || st === 'expired'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {st}
                        </span>
                      </td>
                      <td className="p-3 text-right space-x-1.5">
                        {!gw.processed_at &&
                          (st === 'partially_paid' || st === 'confirming' || st === 'waiting') && (
                            <button
                              type="button"
                              disabled={orderActionLoading === gw.payment_id}
                              onClick={() => onGatewayOrderAction(gw.payment_id, 'approve_gateway')}
                              className="py-1 px-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-lg text-[11px] cursor-pointer"
                            >
                              Fulfill
                            </button>
                          )}
                        {!gw.processed_at && st !== 'failed' && (
                          <button
                            type="button"
                            disabled={orderActionLoading === gw.payment_id}
                            onClick={() => onGatewayOrderAction(gw.payment_id, 'mark_gateway_failed')}
                            className="py-1 px-2 bg-rose-950 hover:bg-rose-900 border border-rose-800 text-rose-300 font-bold rounded-lg text-[11px] cursor-pointer"
                          >
                            Mark Failed
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3. Revenue by Day */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <h3 className="text-sm font-black text-white uppercase">Revenue by Day (UTC)</h3>
        <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-950/60">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400 uppercase text-[10px] bg-slate-950">
                <th className="p-3">Date</th>
                <th className="p-3 text-right">Orders</th>
                <th className="p-3 text-right">Gateway USD</th>
                <th className="p-3 text-right">Manual USD</th>
                <th className="p-3 text-right">Total USD</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {revSummary.rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-5 text-center text-slate-500 font-sans">
                    No completed revenue recorded yet.
                  </td>
                </tr>
              ) : (
                revSummary.rows.map((r) => (
                  <tr key={r.day}>
                    <td className="p-3 font-bold text-white">{r.day}</td>
                    <td className="p-3 text-right text-slate-300">{r.ordersCount}</td>
                    <td className="p-3 text-right text-slate-300">${r.gatewayUsd.toFixed(2)}</td>
                    <td className="p-3 text-right text-slate-300">${r.manualUsd.toFixed(2)}</td>
                    <td className="p-3 text-right font-bold text-emerald-400">
                      ${r.totalUsd.toFixed(2)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 4. Scanner Credit Costs & Tier Rules */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div>
          <h3 className="text-sm font-black text-white uppercase">
            Credit Costs, Free-Tier Limits &amp; Checkout Coins
          </h3>
          <p className="text-xs text-slate-400 font-sans">
            Changes save to app_settings and take effect immediately on Pricing, Checkout, and Setup Scanner.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="text-[10px] text-slate-400 uppercase block font-bold mb-1">
              Binary scan cost (CR)
            </label>
            <input
              type="number"
              min="1"
              max="20"
              value={creditCosts.binary}
              onChange={(e) =>
                setCreditCosts((p) => ({
                  ...p,
                  binary: Math.max(1, Number(e.target.value) || 1),
                }))
              }
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white font-bold"
            />
          </div>
          <div>
            <label className="text-[10px] text-slate-400 uppercase block font-bold mb-1">
              MT5 scan cost (CR)
            </label>
            <input
              type="number"
              min="1"
              max="20"
              value={creditCosts.mt5}
              onChange={(e) =>
                setCreditCosts((p) => ({
                  ...p,
                  mt5: Math.max(1, Number(e.target.value) || 1),
                }))
              }
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white font-bold"
            />
          </div>
          <div>
            <label className="text-[10px] text-slate-400 uppercase block font-bold mb-1">
              Free cooldown (sec)
            </label>
            <input
              type="number"
              min="0"
              max="3600"
              value={scannerLimits.freeCooldownSeconds}
              onChange={(e) =>
                setScannerLimits((p) => ({
                  ...p,
                  freeCooldownSeconds: Math.max(0, Number(e.target.value) || 0),
                }))
              }
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white font-bold"
            />
          </div>
          <div>
            <label className="text-[10px] text-slate-400 uppercase block font-bold mb-1">
              VIP daily fair-use cap
            </label>
            <input
              type="number"
              min="5"
              max="5000"
              value={scannerLimits.vipDailyFairUseCap}
              onChange={(e) =>
                setScannerLimits((p) => ({
                  ...p,
                  vipDailyFairUseCap: Math.max(5, Number(e.target.value) || 5),
                }))
              }
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white font-bold"
            />
          </div>
          <div>
            <label className="text-[10px] text-slate-400 uppercase block font-bold mb-1">
              Welcome credits
            </label>
            <input
              type="number"
              min="0"
              max="200"
              value={scannerLimits.welcomeCredits}
              onChange={(e) =>
                setScannerLimits((p) => ({
                  ...p,
                  welcomeCredits: Math.max(0, Number(e.target.value) || 0),
                }))
              }
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white font-bold"
            />
          </div>
        </div>

        {/* Free Allowed Assets Selector */}
        <div className="space-y-1.5">
          <div className="text-[10px] text-slate-400 uppercase font-bold">
            Starter Assets Allowed on Free &amp; Credit Tier ({scannerLimits.freeAllowedAssets.length}{' '}
            selected)
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-1.5">
            {SYMBOL_REGISTRY.map((sym) => {
              const checked = scannerLimits.freeAllowedAssets.includes(sym.derivSymbol);
              return (
                <label
                  key={sym.derivSymbol}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border cursor-pointer text-[11px] ${
                    checked
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                      : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setScannerLimits((prev) => ({
                        ...prev,
                        freeAllowedAssets: checked
                          ? prev.freeAllowedAssets.filter((x) => x !== sym.derivSymbol)
                          : [...prev.freeAllowedAssets, sym.derivSymbol],
                      }))
                    }
                  />
                  <span className="truncate">{sym.uiLabel}</span>
                </label>
              );
            })}
          </div>
        </div>

        {/* Enabled Checkout Coins */}
        <div className="space-y-1.5">
          <div className="text-[10px] text-slate-400 uppercase font-bold">
            Enabled Checkout Coins ({scannerLimits.enabledCoins.length} selected)
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {ALL_CHECKOUT_COINS.map((coin) => {
              const checked = scannerLimits.enabledCoins.includes(coin.code);
              return (
                <label
                  key={coin.code}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border cursor-pointer text-[11px] ${
                    checked
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                      : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setScannerLimits((prev) => {
                        const next = checked
                          ? prev.enabledCoins.filter((x) => x !== coin.code)
                          : [...prev.enabledCoins, coin.code];
                        return {
                          ...prev,
                          enabledCoins: next.length > 0 ? next : [coin.code],
                        };
                      })
                    }
                  />
                  <span>{coin.name}</span>
                </label>
              );
            })}
          </div>
        </div>

        {/* Manual Direct Wallets Editor */}
        <div className="space-y-2">
          <div className="text-[10px] text-slate-400 uppercase font-bold">
            Direct Transfer Deposit Addresses
          </div>
          <div className="space-y-2">
            {scannerLimits.directWallets.map((w, idx) => (
              <div
                key={w.id}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2 bg-slate-950 p-2.5 rounded-xl border border-slate-800"
              >
                <input
                  type="text"
                  value={w.symbol}
                  onChange={(e) =>
                    setScannerLimits((prev) => ({
                      ...prev,
                      directWallets: prev.directWallets.map((item, i) =>
                        i === idx
                          ? { ...item, symbol: e.target.value, coinName: e.target.value }
                          : item
                      ),
                    }))
                  }
                  placeholder="USDT"
                  className="sm:col-span-2 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-white"
                />
                <input
                  type="text"
                  value={w.network}
                  onChange={(e) =>
                    setScannerLimits((prev) => ({
                      ...prev,
                      directWallets: prev.directWallets.map((item, i) =>
                        i === idx ? { ...item, network: e.target.value } : item
                      ),
                    }))
                  }
                  placeholder="Network"
                  className="sm:col-span-3 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-slate-300"
                />
                <input
                  type="text"
                  value={w.address}
                  onChange={(e) =>
                    setScannerLimits((prev) => ({
                      ...prev,
                      directWallets: prev.directWallets.map((item, i) =>
                        i === idx ? { ...item, address: e.target.value } : item
                      ),
                    }))
                  }
                  placeholder="Wallet address"
                  className="sm:col-span-6 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1.5 text-emerald-300"
                />
                <label className="sm:col-span-1 flex items-center justify-center gap-1 text-[10px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={w.active !== false}
                    onChange={(e) =>
                      setScannerLimits((prev) => ({
                        ...prev,
                        directWallets: prev.directWallets.map((item, i) =>
                          i === idx ? { ...item, active: e.target.checked } : item
                        ),
                      }))
                    }
                  />
                  <span>On</span>
                </label>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={rulesSaving}
            onClick={onSaveCreditCosts}
            className="py-2 px-4 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-black rounded-xl transition cursor-pointer"
          >
            Save Credit Costs
          </button>
          <button
            type="button"
            disabled={rulesSaving}
            onClick={onSaveScannerRules}
            className="py-2 px-4 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black rounded-xl transition cursor-pointer"
          >
            Save Scanner &amp; Checkout Rules
          </button>
        </div>
      </div>

      {/* 5. Audit Log Viewer */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="text-sm font-black text-white uppercase">Admin Audit Log</h3>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={auditActionFilter}
              onChange={(e) => setAuditActionFilter(e.target.value)}
              placeholder="Filter action (e.g. adjust_credits)"
              className="bg-slate-950 border border-slate-800 rounded-lg py-1.5 px-2.5 text-xs text-white"
            />
            <button
              type="button"
              onClick={() => onRefreshAuditLogs(auditActionFilter)}
              disabled={auditLoading}
              className="py-1.5 px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs cursor-pointer"
            >
              {auditLoading ? 'Loading...' : 'Refresh'}
            </button>
          </div>
        </div>
        <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-950/60 max-h-80 overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400 uppercase text-[10px] bg-slate-950">
                <th className="p-2.5">When</th>
                <th className="p-2.5">Admin ID</th>
                <th className="p-2.5">Action</th>
                <th className="p-2.5">Target</th>
                <th className="p-2.5">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-5 text-center text-slate-500 font-sans">
                    No audit log entries match your filter.
                  </td>
                </tr>
              ) : (
                auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="p-2.5 text-[10px] text-slate-400 whitespace-nowrap">
                      {new Date(log.created_at).toLocaleString()}
                    </td>
                    <td className="p-2.5 text-slate-300">#{log.admin_user_id}</td>
                    <td className="p-2.5 font-bold text-amber-300">{log.action}</td>
                    <td className="p-2.5 text-slate-300">
                      {log.target_table}:{log.target_id}
                    </td>
                    <td className="p-2.5 text-[10px] text-slate-400 max-w-xs truncate">
                      {JSON.stringify(log.details || {})}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
