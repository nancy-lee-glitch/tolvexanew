import React, { useEffect, useMemo, useState } from 'react';
import type { AssetConfig, UserProfile } from '../types.ts';
import {
  JOURNAL_DIRECTIONS,
  JOURNAL_NOTES_MAX_LENGTH,
  buildJournalCsv,
  computeJournalStats,
  validateJournalEntryInput,
  type JournalDirection,
  type JournalEntry,
} from '../utils/journal.ts';
import {
  createJournalEntry,
  deleteJournalEntry,
  fetchJournalEntries,
  updateJournalEntry,
} from '../utils/supabaseClient.ts';

interface JournalTabProps {
  user: UserProfile | null;
  isVIP: boolean;
  activeAsset: AssetConfig;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onOpenPricing?: () => void;
  onEntriesChange?: (entries: JournalEntry[]) => void;
}

interface FormState {
  asset: string;
  platform: string;
  direction: JournalDirection;
  stake_or_lots: string;
  entry: string;
  exit: string;
  result_money: string;
  result_r: string;
  followed_plan: boolean;
  notes: string;
}

function makeInitialForm(assetLabel: string): FormState {
  return {
    asset: assetLabel || 'EUR/USD',
    platform: 'MT5',
    direction: 'BUY',
    stake_or_lots: '0.10',
    entry: '',
    exit: '',
    result_money: '',
    result_r: '',
    followed_plan: true,
    notes: '',
  };
}

export function JournalTab({
  user,
  isVIP,
  activeAsset,
  onOpenAuth,
  onOpenPricing,
  onEntriesChange,
}: JournalTabProps) {
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => makeInitialForm(activeAsset.name));

  const canExportCsv = Boolean(isVIP || user?.is_vip || user?.role === 'ADMIN');

  useEffect(() => {
    if (!user?.id) {
      setEntries([]);
      onEntriesChange?.([]);
      setErrorMsg(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    fetchJournalEntries(user.id)
      .then((res) => {
        if (cancelled) return;
        if (res.success) {
          setEntries(res.entries);
          onEntriesChange?.(res.entries);
        } else {
          setErrorMsg(res.error || 'Could not load journal entries.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const stats = useMemo(() => computeJournalStats(entries), [entries]);

  const resetForm = () => {
    setEditingId(null);
    setForm(makeInitialForm(activeAsset.name));
  };

  const handleStartEdit = (row: JournalEntry) => {
    setEditingId(row.id);
    setConfirmDeleteId(null);
    setErrorMsg(null);
    setForm({
      asset: row.asset,
      platform: row.platform,
      direction: row.direction,
      stake_or_lots: String(row.stake_or_lots),
      entry: String(row.entry),
      exit: String(row.exit),
      result_money: String(row.result_money),
      result_r: row.result_r === null ? '' : String(row.result_r),
      followed_plan: row.followed_plan,
      notes: row.notes,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user?.id) return;
    setErrorMsg(null);

    const payload = {
      asset: form.asset,
      platform: form.platform,
      direction: form.direction,
      stake_or_lots: Number(form.stake_or_lots),
      entry: Number(form.entry),
      exit: Number(form.exit),
      result_money: Number(form.result_money),
      result_r: form.result_r.trim() === '' ? null : Number(form.result_r),
      followed_plan: form.followed_plan,
      notes: form.notes,
    };

    const check = validateJournalEntryInput(payload);
    if (!check.ok || !check.value) {
      setErrorMsg(check.error || 'Invalid journal entry.');
      return;
    }

    setSubmitting(true);
    if (editingId) {
      const res = await updateJournalEntry(user.id, editingId, check.value);
      setSubmitting(false);
      if (!res.success || !res.entry) {
        setErrorMsg(res.error || 'Failed to update entry.');
        return;
      }
      const next = entries.map((item) => (item.id === editingId ? res.entry! : item));
      setEntries(next);
      onEntriesChange?.(next);
      resetForm();
    } else {
      const res = await createJournalEntry(user.id, check.value);
      setSubmitting(false);
      if (!res.success || !res.entry) {
        setErrorMsg(res.error || 'Failed to save entry.');
        return;
      }
      const next = [res.entry, ...entries];
      setEntries(next);
      onEntriesChange?.(next);
      resetForm();
    }
  };

  const handleDelete = async (entryId: string) => {
    if (!user?.id) return;
    setErrorMsg(null);
    const res = await deleteJournalEntry(user.id, entryId);
    if (!res.success) {
      setErrorMsg(res.error || 'Failed to delete entry.');
      return;
    }
    const next = entries.filter((item) => item.id !== entryId);
    setEntries(next);
    onEntriesChange?.(next);
    setConfirmDeleteId(null);
    if (editingId === entryId) resetForm();
  };

  const handleExportCsv = () => {
    if (!canExportCsv || entries.length === 0) return;
    const csv = buildJournalCsv(entries);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trading-journal-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!user) {
    return (
      <div
        data-testid="journal-auth-gate"
        className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-3 font-mono text-xs animate-in fade-in duration-200"
      >
        <h2 className="text-base font-bold text-white">Private Trade Journal</h2>
        <p className="font-sans text-sm text-slate-300 leading-relaxed">
          Sign in to record your own private trades, track your win rate and R-multiples, and
          monitor losing streaks. Each user can only read and edit their own rows, and journal
          entries are never included in public statistics.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={() => onOpenAuth('login')}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm transition cursor-pointer"
          >
            Sign In to Open Journal
          </button>
          <button
            type="button"
            onClick={() => onOpenAuth('register')}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold text-sm transition cursor-pointer"
          >
            Create Free Account
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="journal-tab"
      className="space-y-4 font-mono text-xs animate-in fade-in duration-200"
    >
      {/* PRIVATE STATS STRIP (USER'S OWN ROWS ONLY) */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-white">
              Your Private Journal Summary
            </h2>
            <p className="font-sans text-xs text-slate-400">
              Computed strictly from your own saved entries. Never shared publicly.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {canExportCsv ? (
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={entries.length === 0}
                data-testid="journal-export-csv-btn"
                className="min-h-[44px] px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-emerald-500/40 text-emerald-300 font-bold text-xs transition cursor-pointer disabled:opacity-40"
              >
                Export CSV
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenPricing?.()}
                data-testid="journal-export-vip-locked"
                className="min-h-[44px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-amber-300 font-bold text-xs hover:bg-slate-800 transition cursor-pointer"
              >
                CSV Export (VIP)
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 tabular-nums">
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
            <span className="text-[10px] text-slate-400 uppercase block">Entries</span>
            <span data-testid="journal-stat-count" className="text-base font-black text-white">
              {stats.count}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
            <span className="text-[10px] text-slate-400 uppercase block">Win Rate</span>
            <span data-testid="journal-stat-winrate" className="text-base font-black text-white">
              {stats.winRatePct !== null ? `${stats.winRatePct.toFixed(1)}%` : 'N/A'}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
            <span className="text-[10px] text-slate-400 uppercase block">Average R</span>
            <span data-testid="journal-stat-avgr" className="text-base font-black text-white">
              {stats.avgR !== null
                ? `${stats.avgR >= 0 ? '+' : ''}${stats.avgR.toFixed(2)}R`
                : 'N/A'}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
            <span className="text-[10px] text-slate-400 uppercase block">Total Result</span>
            <span
              data-testid="journal-stat-total"
              className={`text-base font-black ${
                stats.totalResultMoney >= 0 ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {stats.totalResultMoney >= 0 ? '+' : '-'}$
              {Math.abs(stats.totalResultMoney).toFixed(2)}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5">
            <span className="text-[10px] text-slate-400 uppercase block">Max Loss Streak</span>
            <span data-testid="journal-stat-streak" className="text-base font-black text-amber-300">
              {stats.longestLosingStreak}
            </span>
          </div>
        </div>

        {stats.byAsset.length > 0 && (
          <>
            {/* Mobile Cards (< 768px) */}
            <div className="md:hidden space-y-2 pt-1" data-testid="journal-by-asset-mobile-cards">
              {stats.byAsset.map((row) => (
                <div
                  key={row.asset}
                  className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1.5 text-sm tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white">{row.asset}</span>
                    <span
                      className={`font-bold ${
                        row.totalResultMoney >= 0 ? 'text-emerald-300' : 'text-rose-300'
                      }`}
                    >
                      {row.totalResultMoney >= 0 ? '+' : '-'}$
                      {Math.abs(row.totalResultMoney).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
                    <span>Trades: <strong className="text-white">{row.count}</strong></span>
                    <span>
                      Win Rate:{' '}
                      <strong className="text-white">
                        {row.winRatePct !== null ? `${row.winRatePct.toFixed(1)}%` : 'N/A'}
                      </strong>
                    </span>
                    <span>
                      Avg R:{' '}
                      <strong className="text-white">
                        {row.avgR !== null ? `${row.avgR >= 0 ? '+' : ''}${row.avgR.toFixed(2)}R` : '—'}
                      </strong>
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table (>= 768px) */}
            <div className="hidden md:block overflow-x-auto pt-1">
              <table className="w-full text-left border-collapse text-sm tabular-nums">
                <thead>
                  <tr className="border-b border-slate-800 text-xs uppercase text-slate-400">
                    <th className="py-1.5 pr-3">Asset</th>
                    <th className="py-1.5 px-2 text-right">Trades</th>
                    <th className="py-1.5 px-2 text-right">Win Rate</th>
                    <th className="py-1.5 px-2 text-right">Avg R</th>
                    <th className="py-1.5 pl-2 text-right">Total ($)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {stats.byAsset.map((row) => (
                    <tr key={row.asset}>
                      <td className="py-1.5 pr-3 font-bold text-slate-200">{row.asset}</td>
                      <td className="py-1.5 px-2 text-right text-slate-300">{row.count}</td>
                      <td className="py-1.5 px-2 text-right text-slate-300">
                        {row.winRatePct !== null ? `${row.winRatePct.toFixed(1)}%` : 'N/A'}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-300">
                        {row.avgR !== null ? `${row.avgR >= 0 ? '+' : ''}${row.avgR.toFixed(2)}R` : '—'}
                      </td>
                      <td
                        className={`py-1.5 pl-2 text-right font-bold ${
                          row.totalResultMoney >= 0 ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {row.totalResultMoney >= 0 ? '+' : '-'}$
                        {Math.abs(row.totalResultMoney).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* ADD / EDIT FORM */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-white">
            {editingId ? 'Edit Journal Entry' : 'Add Trade Entry'}
          </h3>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="text-xs text-slate-400 hover:text-white underline cursor-pointer"
            >
              Cancel Edit
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
            <label className="space-y-1 block">
              <span className="text-[10px] text-slate-400 uppercase block">Asset</span>
              <input
                type="text"
                required
                maxLength={64}
                value={form.asset}
                onChange={(e) => setForm((f) => ({ ...f, asset: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-1.5 px-2.5 text-white focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-[10px] text-slate-400 uppercase block">Platform</span>
              <input
                type="text"
                required
                maxLength={64}
                value={form.platform}
                onChange={(e) => setForm((f) => ({ ...f, platform: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-1.5 px-2.5 text-white focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-[10px] text-slate-400 uppercase block">Direction</span>
              <select
                value={form.direction}
                onChange={(e) =>
                  setForm((f) => ({ ...f, direction: e.target.value as JournalDirection }))
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-1.5 px-2.5 text-white focus:border-emerald-500 focus:outline-none"
              >
                {JOURNAL_DIRECTIONS.map((dir) => (
                  <option key={dir} value={dir}>
                    {dir}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-[10px] text-slate-400 uppercase block">Stake or Lots</span>
              <input
                type="number"
                required
                min="0.0001"
                step="any"
                value={form.stake_or_lots}
                onChange={(e) => setForm((f) => ({ ...f, stake_or_lots: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-1.5 px-2.5 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-[10px] text-slate-400 uppercase block">Entry Price</span>
              <input
                type="number"
                required
                min="0.000001"
                step="any"
                value={form.entry}
                onChange={(e) => setForm((f) => ({ ...f, entry: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-1.5 px-2.5 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-[10px] text-slate-400 uppercase block">Exit Price</span>
              <input
                type="number"
                required
                min="0.000001"
                step="any"
                value={form.exit}
                onChange={(e) => setForm((f) => ({ ...f, exit: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-1.5 px-2.5 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-[10px] text-slate-400 uppercase block">Result ($)</span>
              <input
                type="number"
                required
                step="any"
                value={form.result_money}
                onChange={(e) => setForm((f) => ({ ...f, result_money: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-1.5 px-2.5 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-[10px] text-slate-400 uppercase block">Result (R, optional)</span>
              <input
                type="number"
                step="any"
                placeholder="e.g. 1.5 or -1"
                value={form.result_r}
                onChange={(e) => setForm((f) => ({ ...f, result_r: e.target.value }))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-1.5 px-2.5 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-2 pt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={form.followed_plan}
                onChange={(e) => setForm((f) => ({ ...f, followed_plan: e.target.checked }))}
                className="rounded border-slate-700 bg-slate-950 text-emerald-500"
              />
              <span className="text-xs text-slate-200">Followed plan</span>
            </label>
          </div>

          <label className="space-y-1 block">
            <div className="flex justify-between text-[10px] text-slate-400 uppercase">
              <span>Notes</span>
              <span className="tabular-nums">
                {form.notes.length} / {JOURNAL_NOTES_MAX_LENGTH}
              </span>
            </div>
            <textarea
              rows={2}
              maxLength={JOURNAL_NOTES_MAX_LENGTH}
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              placeholder="Reason for entry, conditions level, or execution observation..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white font-sans text-xs focus:border-emerald-500 focus:outline-none"
            />
          </label>

          {errorMsg && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-rose-200 font-sans text-xs">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm transition cursor-pointer disabled:opacity-50"
          >
            {submitting
              ? 'Saving...'
              : editingId
              ? 'Update Entry'
              : 'Save Journal Entry'}
          </button>
        </form>
      </section>

      {/* ENTRIES LIST */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <h3 className="text-sm font-bold text-white">Your Recorded Trades</h3>

        {loading && (
          <p className="font-sans text-xs text-slate-400">Loading your journal entries...</p>
        )}

        {!loading && entries.length === 0 && (
          <p className="font-sans text-xs text-slate-400">
            No journal entries saved yet. Add your first closed trade above.
          </p>
        )}

        <div className="space-y-2.5">
          {entries.map((row) => (
            <div
              key={row.id}
              className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-white">{row.asset}</span>
                  <span className="text-slate-400">&middot; {row.platform}</span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-200 text-[10px] font-bold">
                    {row.direction}
                  </span>
                  <span
                    className={`font-bold tabular-nums ${
                      row.result_money >= 0 ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {row.result_money >= 0 ? '+' : '-'}${Math.abs(row.result_money).toFixed(2)}
                  </span>
                  {row.result_r !== null && (
                    <span className="text-slate-300 tabular-nums">
                      ({row.result_r >= 0 ? '+' : ''}
                      {row.result_r.toFixed(2)}R)
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-500 tabular-nums">
                    {row.created_at.slice(0, 10)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleStartEdit(row)}
                    className="min-h-[44px] sm:min-h-[32px] px-2 text-slate-300 hover:text-white underline cursor-pointer"
                  >
                    Edit
                  </button>
                  {confirmDeleteId === row.id ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleDelete(row.id)}
                        className="min-h-[44px] sm:min-h-[32px] px-2 text-rose-300 hover:text-rose-200 font-bold underline cursor-pointer"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[44px] sm:min-h-[32px] px-2 text-slate-400 hover:text-white underline cursor-pointer"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(row.id)}
                      className="min-h-[44px] sm:min-h-[32px] px-2 text-rose-400 hover:text-rose-300 underline cursor-pointer"
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400 tabular-nums">
                <span>Size: {row.stake_or_lots}</span>
                <span>Entry: {row.entry}</span>
                <span>Exit: {row.exit}</span>
                <span>Plan: {row.followed_plan ? 'Followed' : 'Deviated'}</span>
              </div>

              {row.notes && (
                <p className="font-sans text-sm text-slate-300 leading-relaxed">{row.notes}</p>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
