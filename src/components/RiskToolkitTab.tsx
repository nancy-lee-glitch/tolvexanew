import React, { useEffect, useMemo, useState } from 'react';
import type { AssetConfig, UserProfile } from '../types.ts';
import { ASSETS } from '../services/symbolMap.ts';
import { getRegisteredAssets, subscribeAssetRegistry } from '../services/assetRegistry.ts';
import {
  BINARY_50_85_PLAIN_TEXT,
  RISK_PCT_DEFAULT,
  RISK_PCT_HARD_CAP,
  buildBinaryExpectedValueTable,
  calculateBinaryExpectedValue,
  calculateConsecutiveLossProbability,
  calculatePositionSizePlan,
  getBinaryBreakEvenWinRate,
  type StopDistanceUnitInput,
} from '../utils/riskToolkit.ts';
import {
  DEFAULT_USER_TRADING_PROFILE,
  saveUserRiskLimits,
  saveUserTradingProfile,
} from '../utils/supabaseClient.ts';
import {
  getUserDailyLossLimitCount,
  getUserDailyLossLimitUsd,
  getUserLossStreakBreak,
  saveUserDailyLossLimitCount,
  saveUserDailyLossLimitUsd,
  saveUserLossStreakBreak,
} from '../utils/siteConfigManager.ts';

interface RiskToolkitTabProps {
  activeAsset: AssetConfig;
  currentPrice: number;
  user: UserProfile | null;
  onUserProfileUpdated?: (nextProfile: NonNullable<UserProfile['trading_profile']>) => void;
  onOpenAuth?: (mode: 'login' | 'register') => void;
}

const ACCOUNT_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF'] as const;

export function RiskToolkitTab({
  activeAsset,
  currentPrice,
  user,
  onUserProfileUpdated,
  onOpenAuth,
}: RiskToolkitTabProps) {
  // Registry assets (live Deriv registry or curated fallback)
  const [registryAssets, setRegistryAssets] = useState<AssetConfig[]>(() => {
    const reg = getRegisteredAssets();
    return reg.length > 0 ? reg : ASSETS;
  });

  useEffect(() => {
    const unsub = subscribeAssetRegistry((next) => {
      if (next.length > 0) setRegistryAssets(next);
    });
    return unsub;
  }, []);

  // Position size calculator state
  const [calcSymbol, setCalcSymbol] = useState<string>(activeAsset.symbol);
  useEffect(() => {
    setCalcSymbol(activeAsset.symbol);
  }, [activeAsset.symbol]);

  const selectedAsset = useMemo(
    () =>
      registryAssets.find((a) => a.symbol === calcSymbol) ||
      ASSETS.find((a) => a.symbol === calcSymbol) ||
      activeAsset,
    [registryAssets, calcSymbol, activeAsset]
  );

  const [accountCurrency, setAccountCurrency] = useState<
    (typeof ACCOUNT_CURRENCIES)[number]
  >(
    () =>
      user?.trading_profile?.accountCurrency ||
      DEFAULT_USER_TRADING_PROFILE.accountCurrency
  );
  const [accountBalance, setAccountBalance] = useState<number>(
    () =>
      user?.trading_profile?.accountBalance ??
      DEFAULT_USER_TRADING_PROFILE.accountBalance
  );
  const [riskPctInput, setRiskPctInput] = useState<number>(
    () => user?.trading_profile?.riskPct ?? RISK_PCT_DEFAULT
  );
  const [leverage, setLeverage] = useState<number>(
    () => user?.trading_profile?.leverage ?? DEFAULT_USER_TRADING_PROFILE.leverage
  );
  const [stopDistance, setStopDistance] = useState<number>(25);
  const [stopUnit, setStopUnit] = useState<StopDistanceUnitInput>(() =>
    selectedAsset.distanceUnit === 'points' ? 'points' : 'pips'
  );
  const [entryPriceInput, setEntryPriceInput] = useState<string>(() =>
    currentPrice > 0 ? String(currentPrice) : ''
  );
  const [crossRateInput, setCrossRateInput] = useState<string>('');
  const [profileSaveNote, setProfileSaveNote] = useState<string>('');
  const [savingProfile, setSavingProfile] = useState<boolean>(false);

  // Sync reference price when switching to active cockpit asset & live spot updates
  useEffect(() => {
    if (selectedAsset.symbol === activeAsset.symbol && currentPrice > 0) {
      setEntryPriceInput(String(currentPrice));
    }
  }, [selectedAsset.symbol, activeAsset.symbol, currentPrice]);

  // Sync user's saved account profile when user logs in
  useEffect(() => {
    if (!user?.trading_profile) return;
    setAccountCurrency(user.trading_profile.accountCurrency);
    setAccountBalance(user.trading_profile.accountBalance);
    setRiskPctInput(user.trading_profile.riskPct);
    setLeverage(user.trading_profile.leverage);
  }, [user?.id, user?.trading_profile]);

  const parsedEntryPrice = useMemo(() => {
    const n = parseFloat(entryPriceInput);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [entryPriceInput]);

  const conversionRates = useMemo(() => {
    const map: Record<string, number> = {};
    const r = parseFloat(crossRateInput);
    if (Number.isFinite(r) && r > 0) {
      // Allow explicit quote->account FX conversion rate override
      map[`__EXPLICIT__`] = r;
    }
    return map;
  }, [crossRateInput]);

  const positionPlan = useMemo(() => {
    const rates: Record<string, number> = {};
    const explicitRate = conversionRates.__EXPLICIT__;
    if (explicitRate && explicitRate > 0) {
      // Populate quote/account pair key dynamically after resolving quoteCcy via plan
      const prelim = calculatePositionSizePlan({
        asset: selectedAsset,
        accountCurrency,
        accountBalance,
        riskPct: riskPctInput,
        leverage,
        stopDistance,
        stopUnit,
        entryPrice: parsedEntryPrice,
      });
      if (prelim.quoteCcy && prelim.quoteCcy !== accountCurrency) {
        rates[`${prelim.quoteCcy}${accountCurrency}`] = explicitRate;
      }
    }

    return calculatePositionSizePlan({
      asset: selectedAsset,
      accountCurrency,
      accountBalance,
      riskPct: riskPctInput,
      leverage,
      stopDistance,
      stopUnit,
      entryPrice: parsedEntryPrice,
      conversionRates: rates,
    });
  }, [
    selectedAsset,
    accountCurrency,
    accountBalance,
    riskPctInput,
    leverage,
    stopDistance,
    stopUnit,
    parsedEntryPrice,
    conversionRates,
  ]);

  const handleSaveAccountProfile = async () => {
    if (!user) return;
    setSavingProfile(true);
    setProfileSaveNote('');
    const cappedRisk = Math.min(RISK_PCT_HARD_CAP, Math.max(0.1, riskPctInput || RISK_PCT_DEFAULT));
    const res = await saveUserTradingProfile({
      accountCurrency,
      accountBalance,
      riskPct: cappedRisk,
      leverage,
    });
    setSavingProfile(false);
    setProfileSaveNote(res.message);
    if (res.success && res.profile) {
      onUserProfileUpdated?.(res.profile);
    }
  };

  // Binary stake planner state
  const [payoutPct, setPayoutPct] = useState<number>(85);
  const [binaryStake, setBinaryStake] = useState<number>(10);
  const [plannerWinRate, setPlannerWinRate] = useState<number>(50);
  const [streakN, setStreakN] = useState<number>(5);

  const breakEvenWinRate = useMemo(
    () => getBinaryBreakEvenWinRate(payoutPct),
    [payoutPct]
  );
  const evForUserInput = useMemo(
    () => calculateBinaryExpectedValue(plannerWinRate, payoutPct, binaryStake),
    [plannerWinRate, payoutPct, binaryStake]
  );
  const evTable = useMemo(
    () => buildBinaryExpectedValueTable(payoutPct, binaryStake),
    [payoutPct, binaryStake]
  );
  const lossStreak = useMemo(
    () => calculateConsecutiveLossProbability(plannerWinRate, streakN),
    [plannerWinRate, streakN]
  );

  // Daily loss limit & loss-streak break state
  const [dailyLossCount, setDailyLossCount] = useState<number | null>(
    () =>
      user?.trading_profile?.dailyLossLimitCount ??
      getUserDailyLossLimitCount()
  );
  const [dailyLossUsdInput, setDailyLossUsdInput] = useState<string>(() => {
    const val =
      user?.trading_profile?.dailyLossLimitUsd ?? getUserDailyLossLimitUsd();
    return val !== null && val !== undefined ? String(val) : '';
  });
  const [lossStreakBreak, setLossStreakBreak] = useState<number | null>(
    () =>
      user?.trading_profile?.lossStreakBreak ?? getUserLossStreakBreak()
  );
  const [limitsStatusMsg, setLimitsStatusMsg] = useState<string>('');
  const [savingLimits, setSavingLimits] = useState<boolean>(false);

  useEffect(() => {
    if (!user?.trading_profile) return;
    if (user.trading_profile.dailyLossLimitCount !== undefined) {
      setDailyLossCount(user.trading_profile.dailyLossLimitCount ?? null);
      saveUserDailyLossLimitCount(user.trading_profile.dailyLossLimitCount ?? null);
    }
    if (user.trading_profile.dailyLossLimitUsd !== undefined) {
      const usdVal = user.trading_profile.dailyLossLimitUsd ?? null;
      setDailyLossUsdInput(usdVal !== null ? String(usdVal) : '');
      saveUserDailyLossLimitUsd(usdVal);
    }
    if (user.trading_profile.lossStreakBreak !== undefined) {
      setLossStreakBreak(user.trading_profile.lossStreakBreak ?? null);
      saveUserLossStreakBreak(user.trading_profile.lossStreakBreak ?? null);
    }
  }, [
    user?.id,
    user?.trading_profile?.dailyLossLimitCount,
    user?.trading_profile?.dailyLossLimitUsd,
    user?.trading_profile?.lossStreakBreak,
  ]);

  const handleSaveLimits = async () => {
    setLimitsStatusMsg('');
    const parsedUsd = dailyLossUsdInput.trim() === '' ? null : Number(dailyLossUsdInput);
    if (
      parsedUsd !== null &&
      (!Number.isFinite(parsedUsd) || parsedUsd <= 0 || parsedUsd > 10_000_000)
    ) {
      setLimitsStatusMsg('Daily dollar loss limit must be empty or greater than 0.');
      return;
    }

    const cleanCount = saveUserDailyLossLimitCount(dailyLossCount);
    const cleanUsd = saveUserDailyLossLimitUsd(parsedUsd);
    const cleanStreak = saveUserLossStreakBreak(lossStreakBreak);

    if (!user) {
      setLimitsStatusMsg(
        'Saved in this browser for the Conditions Gate & Scanner. Sign in to sync across devices.'
      );
      return;
    }

    setSavingLimits(true);
    const res = await saveUserRiskLimits({
      dailyLossLimitCount: cleanCount,
      dailyLossLimitUsd: cleanUsd,
      lossStreakBreak: cleanStreak,
    });
    setSavingLimits(false);

    if (res.success) {
      setLimitsStatusMsg('Saved to your account. Active in Conditions Gate and Setup Scanner.');
      onUserProfileUpdated?.({
        ...(user.trading_profile || DEFAULT_USER_TRADING_PROFILE),
        dailyLossLimitCount: res.dailyLossLimitCount,
        dailyLossLimitUsd: res.dailyLossLimitUsd,
        lossStreakBreak: res.lossStreakBreak,
      });
    } else {
      setLimitsStatusMsg(`Saved locally; server sync notice: ${res.message}`);
    }
  };

  return (
    <div
      data-testid="risk-toolkit-tab"
      className="space-y-4 font-mono text-xs animate-in fade-in duration-200"
    >
      {/* SECTION A: MT5 POSITION SIZE CALCULATOR */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-white">
              Position Size Calculator
            </h2>
            <p className="font-sans text-xs text-slate-400">
              Free for everyone. Uses verified instrument specs and hard-caps risk at 3% per trade.
            </p>
          </div>
          {user && (
            <button
              type="button"
              onClick={handleSaveAccountProfile}
              disabled={savingProfile}
              className="min-h-[44px] px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-emerald-300 font-bold text-xs sm:text-sm transition cursor-pointer disabled:opacity-50"
            >
              {savingProfile ? 'Saving...' : 'Save Account Defaults'}
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">Asset</span>
            <select
              value={selectedAsset.symbol}
              onChange={(e) => setCalcSymbol(e.target.value)}
              data-testid="calc-asset-select"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white focus:border-emerald-500 focus:outline-none"
            >
              {registryAssets.map((a) => (
                <option key={a.symbol} value={a.symbol}>
                  {a.name} ({a.symbol})
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 block">
              <span className="text-[11px] text-slate-400 uppercase block">Currency</span>
              <select
                value={accountCurrency}
                onChange={(e) =>
                  setAccountCurrency(e.target.value as (typeof ACCOUNT_CURRENCIES)[number])
                }
                data-testid="calc-currency-select"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white focus:border-emerald-500 focus:outline-none"
              >
                {ACCOUNT_CURRENCIES.map((ccy) => (
                  <option key={ccy} value={ccy}>
                    {ccy}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-[11px] text-slate-400 uppercase block">Balance</span>
              <input
                type="number"
                min={0}
                step="any"
                value={accountBalance}
                onChange={(e) => setAccountBalance(Math.max(0, parseFloat(e.target.value) || 0))}
                data-testid="calc-balance-input"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 block">
              <span className="text-[11px] text-slate-400 uppercase block">
                Risk % (default 1%, cap 3%)
              </span>
              <input
                type="number"
                min={0.1}
                max={10}
                step="0.1"
                value={riskPctInput}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setRiskPctInput(Number.isFinite(val) ? val : RISK_PCT_DEFAULT);
                }}
                data-testid="calc-risk-input"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-[11px] text-slate-400 uppercase block">Leverage (1:X)</span>
              <input
                type="number"
                min={1}
                max={2000}
                step={1}
                value={leverage}
                onChange={(e) =>
                  setLeverage(Math.min(2000, Math.max(1, parseInt(e.target.value, 10) || 100)))
                }
                data-testid="calc-leverage-input"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 block">
              <span className="text-[11px] text-slate-400 uppercase block">Stop Distance</span>
              <input
                type="number"
                min={0}
                step="any"
                value={stopDistance}
                onChange={(e) => setStopDistance(Math.max(0, parseFloat(e.target.value) || 0))}
                data-testid="calc-stop-input"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-[11px] text-slate-400 uppercase block">Unit</span>
              <select
                value={stopUnit}
                onChange={(e) => setStopUnit(e.target.value as StopDistanceUnitInput)}
                data-testid="calc-stop-unit-select"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white focus:border-emerald-500 focus:outline-none"
              >
                <option value="pips">Pips ({positionPlan.pipSize})</option>
                <option value="points">Points ({positionPlan.tickSize})</option>
                <option value="price">Price Distance</option>
              </select>
            </label>
          </div>

          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">
              Reference Price (for margin &amp; cross conversion)
            </span>
            <input
              type="number"
              min={0}
              step="any"
              placeholder="Optional or live spot"
              value={entryPriceInput}
              onChange={(e) => setEntryPriceInput(e.target.value)}
              data-testid="calc-entry-price-input"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </label>

          {positionPlan.quoteCcy !== accountCurrency && (
            <label className="space-y-1 block">
              <span className="text-[11px] text-slate-400 uppercase block">
                {positionPlan.quoteCcy}/{accountCurrency} Conversion Rate (optional override)
              </span>
              <input
                type="number"
                min={0}
                step="any"
                placeholder="Auto from pair price when direct"
                value={crossRateInput}
                onChange={(e) => setCrossRateInput(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
              />
            </label>
          )}
        </div>

        {/* Outputs */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 tabular-nums">
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] text-slate-400 uppercase block">Position Size</span>
            <span
              data-testid="calc-output-lots"
              className="text-lg sm:text-xl font-black text-emerald-300 mt-0.5 block"
            >
              {positionPlan.lots.toFixed(2)} lots
            </span>
            <span className="text-[10px] text-slate-500">
              Contract {positionPlan.contractSize.toLocaleString()}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] text-slate-400 uppercase block">
              Risk ({positionPlan.effectiveRiskPct.toFixed(1)}%)
            </span>
            <span
              data-testid="calc-output-risk-money"
              className="text-lg sm:text-xl font-black text-white mt-0.5 block"
            >
              {accountCurrency} {positionPlan.riskMoney.toFixed(2)}
            </span>
            <span className="text-[10px] text-slate-500">
              Stop {positionPlan.slDistancePrice.toFixed(5)}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] text-slate-400 uppercase block">Est. Margin (1:{leverage})</span>
            <span
              data-testid="calc-output-margin"
              className="text-lg sm:text-xl font-black text-slate-200 mt-0.5 block"
            >
              {positionPlan.estimatedMargin !== null
                ? `${accountCurrency} ${positionPlan.estimatedMargin.toFixed(2)}`
                : 'Enter price'}
            </span>
            <span className="text-[10px] text-slate-500">
              {positionPlan.marginPctOfBalance !== null
                ? `${positionPlan.marginPctOfBalance.toFixed(1)}% of balance`
                : 'Needed for margin estimate'}
            </span>
          </div>
        </div>

        {/* Warnings */}
        {positionPlan.warnings.length > 0 && (
          <div className="space-y-1.5" data-testid="calc-warnings">
            {positionPlan.warnings.map((w) => (
              <div
                key={w.code}
                className={`rounded-xl border px-3 py-2 font-sans text-sm leading-relaxed ${
                  w.severity === 'error'
                    ? 'bg-rose-950/30 border-rose-500/40 text-rose-200'
                    : 'bg-amber-950/30 border-amber-500/40 text-amber-200'
                }`}
              >
                {w.text}
              </div>
            ))}
          </div>
        )}

        {profileSaveNote && (
          <p className="font-sans text-xs text-emerald-300">{profileSaveNote}</p>
        )}
      </section>

      {/* SECTION B: BINARY STAKE PLANNER */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="border-b border-slate-800 pb-3">
          <h2 className="text-sm sm:text-base font-bold text-white">Binary Stake Planner</h2>
          <p className="font-sans text-sm text-slate-300 mt-1">{BINARY_50_85_PLAIN_TEXT}</p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">Payout %</span>
            <input
              type="number"
              min={1}
              max={100}
              step={1}
              value={payoutPct}
              onChange={(e) => setPayoutPct(Math.min(100, Math.max(1, parseFloat(e.target.value) || 85)))}
              data-testid="binary-payout-input"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">Stake ($)</span>
            <input
              type="number"
              min={0.5}
              step="any"
              value={binaryStake}
              onChange={(e) => setBinaryStake(Math.max(0, parseFloat(e.target.value) || 0))}
              data-testid="binary-stake-input"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">Win Rate %</span>
            <input
              type="number"
              min={0}
              max={100}
              step={0.5}
              value={plannerWinRate}
              onChange={(e) =>
                setPlannerWinRate(Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)))
              }
              data-testid="binary-winrate-input"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">Losses in a Row (N)</span>
            <input
              type="number"
              min={1}
              max={50}
              step={1}
              value={streakN}
              onChange={(e) =>
                setStreakN(Math.min(50, Math.max(1, parseInt(e.target.value, 10) || 1)))
              }
              data-testid="binary-streak-input"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 tabular-nums">
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] text-slate-400 uppercase block">Break-Even Win Rate</span>
            <span
              data-testid="binary-breakeven-output"
              className="text-lg font-black text-amber-300 mt-0.5 block"
            >
              {breakEvenWinRate.toFixed(2)}%
            </span>
            <span className="text-[10px] text-slate-500">Formula: 1 / (1 + {payoutPct}%)</span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] text-slate-400 uppercase block">
              Expected Result ({plannerWinRate}%)
            </span>
            <span
              data-testid="binary-ev-output"
              className={`text-lg font-black mt-0.5 block ${
                evForUserInput.evPerDollar >= 0 ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {evForUserInput.evPerDollar >= 0 ? '+' : ''}
              ${evForUserInput.evPerDollar.toFixed(3)} / $1
            </span>
            <span className="text-[10px] text-slate-500">
              On ${binaryStake.toFixed(2)} stake: {evForUserInput.evForStake >= 0 ? '+' : ''}
              ${evForUserInput.evForStake.toFixed(2)}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] text-slate-400 uppercase block">
              Chance of {lossStreak.streakLength} Losses in a Row
            </span>
            <span
              data-testid="binary-streak-output"
              className="text-lg font-black text-white mt-0.5 block"
            >
              {lossStreak.probabilityPct.toFixed(2)}%
            </span>
            <span className="text-[10px] text-slate-500">
              {lossStreak.oneInOdds ? `About 1 in ${lossStreak.oneInOdds} streaks` : '(1-p)^N'}
            </span>
          </div>
        </div>

        {/* 45% to 60% Expected Value Cards (< 768px) */}
        <div className="md:hidden grid grid-cols-2 gap-2" data-testid="risk-ev-mobile-cards">
          {evTable.map((row) => {
            const isPos = row.evPerDollar >= 0;
            return (
              <div
                key={row.winRatePct}
                className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1 text-sm tabular-nums"
              >
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 text-xs">Win Rate</span>
                  <span className="font-bold text-white">{row.winRatePct}%</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 text-xs">/ $1</span>
                  <span className={`font-bold ${isPos ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {isPos ? '+' : ''}${row.evPerDollar.toFixed(3)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 text-xs">/ ${binaryStake.toFixed(0)}</span>
                  <span className="text-slate-200 font-semibold">
                    {row.evForStake >= 0 ? '+' : ''}${row.evForStake.toFixed(2)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop Expected Value Table (>= 768px) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm tabular-nums">
            <thead>
              <tr className="border-b border-slate-800 text-xs uppercase text-slate-400">
                <th className="py-1.5 pr-3">Win Rate</th>
                <th className="py-1.5 px-3 text-right">Expected / $1 Staked</th>
                <th className="py-1.5 pl-3 text-right">
                  Expected / ${binaryStake.toFixed(2)} Stake
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {evTable.map((row) => {
                const isPos = row.evPerDollar >= 0;
                return (
                  <tr key={row.winRatePct} className="hover:bg-slate-950/60">
                    <td className="py-1.5 pr-3 text-slate-200 font-bold">{row.winRatePct}%</td>
                    <td
                      className={`py-1.5 px-3 text-right font-bold ${
                        isPos ? 'text-emerald-300' : 'text-rose-300'
                      }`}
                    >
                      {isPos ? '+' : ''}${row.evPerDollar.toFixed(3)}
                    </td>
                    <td className="py-1.5 pl-3 text-right text-slate-300">
                      {row.evForStake >= 0 ? '+' : ''}${row.evForStake.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* SECTION C: DAILY LOSS LIMIT & LOSS-STREAK BREAK */}
      <section className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="border-b border-slate-800 pb-3">
          <h2 className="text-sm sm:text-base font-bold text-white">
            Daily Loss Limit &amp; Loss-Streak Break
          </h2>
          <p className="font-sans text-xs text-slate-400">
            Used directly by the Conditions Gate and Setup Scanner to pause scanning when reached.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">
              Daily Loss Count Limit
            </span>
            <select
              value={dailyLossCount === null ? '' : String(dailyLossCount)}
              onChange={(e) =>
                setDailyLossCount(e.target.value ? parseInt(e.target.value, 10) : null)
              }
              data-testid="limits-daily-count-select"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white focus:border-emerald-500 focus:outline-none"
            >
              <option value="">Off</option>
              {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
                <option key={n} value={n}>
                  {n} losses / UTC day
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">
              Daily Loss Money Limit ($)
            </span>
            <input
              type="number"
              min={1}
              step="any"
              placeholder="Off"
              value={dailyLossUsdInput}
              onChange={(e) => setDailyLossUsdInput(e.target.value)}
              data-testid="limits-daily-usd-input"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white tabular-nums focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400 uppercase block">
              Loss-Streak Break
            </span>
            <select
              value={lossStreakBreak === null ? '' : String(lossStreakBreak)}
              onChange={(e) =>
                setLossStreakBreak(e.target.value ? parseInt(e.target.value, 10) : null)
              }
              data-testid="limits-streak-break-select"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl py-2 px-3 text-white focus:border-emerald-500 focus:outline-none"
            >
              <option value="">Platform default (3 losses)</option>
              {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => (
                <option key={n} value={n}>
                  Pause after {n} consecutive {n === 1 ? 'loss' : 'losses'}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleSaveLimits}
            disabled={savingLimits}
            data-testid="limits-save-button"
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs sm:text-sm transition cursor-pointer disabled:opacity-50"
          >
            {savingLimits ? 'Saving...' : user ? 'Save Limits to Account' : 'Save Limits Locally'}
          </button>

          {!user && onOpenAuth && (
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="text-xs text-slate-300 hover:text-white underline cursor-pointer"
            >
              Sign in to sync limits on server
            </button>
          )}
        </div>

        {limitsStatusMsg && (
          <p data-testid="limits-status-msg" className="font-sans text-xs text-emerald-300">
            {limitsStatusMsg}
          </p>
        )}
      </section>
    </div>
  );
}
