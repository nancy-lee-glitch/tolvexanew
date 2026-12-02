/**
 * stageP3.test.ts — Deterministic Stage P3 test suite:
 *  - Binary Stake Planner (80%, 85%, 90% break-even, EV table 45%-60%, -0.075 at 50%/85%)
 *  - Loss-streak formula (1 - p)^N
 *  - MT5 Position Size Calculator (EUR/USD, USD/JPY, XAU/USD, units, cap & warnings)
 *  - Private Trade Journal stats, daily/streak counters, validation, CSV formula escaping
 *  - Learn tab 8 lessons (<= 250 words each, 3 questions each, no profit promises)
 *  - Conditions Gate integration (lossStreakBreak & dailyLossLimitUsd)
 *  - Migration 013 SQL policy/RLS/RPC assertions
 *  - SSR render sanity checks for RiskToolkitTab, JournalTab, LearnTab
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ASSETS, getAssetConfigBySymbol } from '../services/symbolMap.ts';
import { calculateMT5PositionSize } from './engines/mt5Engine.ts';
import { resolveBaseInstrumentSpec } from './instrumentMeta.ts';
import {
  BINARY_50_85_PLAIN_TEXT,
  RISK_PCT_HARD_CAP,
  buildBinaryExpectedValueTable,
  calculateBinaryExpectedValue,
  calculateConsecutiveLossProbability,
  calculatePositionSizePlan,
  getBinaryBreakEvenWinRate,
  resolveStopDistancePrice,
} from './riskToolkit.ts';
import {
  buildJournalCsv,
  computeJournalRiskCounters,
  computeJournalStats,
  validateJournalEntryInput,
  type JournalEntry,
} from './journal.ts';
import {
  LESSONS,
  LESSON_MAX_WORDS,
  countLessonWords,
} from '../content/lessons.ts';
import { assessConditions } from './conditions.ts';
import { RiskToolkitTab } from '../components/RiskToolkitTab.tsx';
import { JournalTab } from '../components/JournalTab.tsx';
import { LearnTab } from '../components/LearnTab.tsx';
import type { UserProfile } from '../types.ts';

function runStageP3Tests() {
  // 1. Binary Stake Planner: 80%, 85%, 90% payouts & EV table
  const be80 = getBinaryBreakEvenWinRate(80);
  const be85 = getBinaryBreakEvenWinRate(85);
  const be90 = getBinaryBreakEvenWinRate(90);
  assert.equal(be80, 55.56, '80% payout break-even must be 55.56%');
  assert.equal(be85, 54.05, '85% payout break-even must be 54.05%');
  assert.equal(be90, 52.63, '90% payout break-even must be 52.63%');

  const ev50_85 = calculateBinaryExpectedValue(50, 85, 1);
  assert.equal(
    ev50_85.evPerDollar,
    -0.075,
    '50% win rate at 85% payout must lose $0.075 per $1 staked'
  );
  assert.ok(
    BINARY_50_85_PLAIN_TEXT.includes('7.5 cents per $1 staked'),
    'Plain text statement must cite 7.5 cents per $1 staked'
  );

  const table85 = buildBinaryExpectedValueTable(85, 10);
  assert.equal(table85.length, 16, 'EV table must cover 45%..60% inclusive (16 rows)');
  assert.equal(table85[0].winRatePct, 45);
  assert.equal(table85[15].winRatePct, 60);
  const row54 = table85.find((r) => r.winRatePct === 54)!;
  const row55 = table85.find((r) => r.winRatePct === 55)!;
  assert.ok(row54.evPerDollar < 0, '54% is still below 54.05% break-even');
  assert.ok(row55.evPerDollar > 0, '55% is above 54.05% break-even');
  assert.equal(table85[5].winRatePct, 50);
  assert.equal(table85[5].evForStake, -0.75, '$10 stake at 50%/85% expects -$0.75');

  // 2. Loss-streak probability formula (1 - p)^N
  const streak50x3 = calculateConsecutiveLossProbability(50, 3);
  assert.ok(Math.abs(streak50x3.probability - 0.125) < 1e-12);
  assert.ok(Math.abs(streak50x3.probabilityPct - 12.5) < 1e-9);
  assert.equal(streak50x3.oneInOdds, 8);

  const streak60x4 = calculateConsecutiveLossProbability(60, 4);
  assert.ok(Math.abs(streak60x4.probability - Math.pow(0.4, 4)) < 1e-12);

  assert.equal(calculateConsecutiveLossProbability(0, 5).probability, 1);
  assert.equal(calculateConsecutiveLossProbability(100, 5).probability, 0);

  // 3. Position Size Calculator: EUR/USD, USD/JPY, XAU/USD
  const eurusd = getAssetConfigBySymbol('frxEURUSD')!;
  const usdjpy = getAssetConfigBySymbol('frxUSDJPY')!;
  const xauusd = getAssetConfigBySymbol('frxXAUUSD')!;
  assert.ok(eurusd && usdjpy && xauusd, 'Registry assets EUR/USD, USD/JPY, XAU/USD must resolve');

  // EUR/USD: $10,000 balance, 1% ($100 risk), 25 pips = 0.0025 -> $250/lot -> 0.40 lots
  const eurPlan = calculatePositionSizePlan({
    asset: eurusd,
    accountCurrency: 'USD',
    accountBalance: 10_000,
    riskPct: 1,
    leverage: 100,
    stopDistance: 25,
    stopUnit: 'pips',
    entryPrice: 1.1,
  });
  assert.equal(eurPlan.lots, 0.4);
  assert.equal(eurPlan.riskMoney, 100);
  assert.equal(eurPlan.slDistancePrice, 0.0025);
  assert.equal(eurPlan.estimatedMargin, 440);
  assert.equal(eurPlan.warnings.length, 0);

  // Verify direct equivalence with calculateMT5PositionSize (zero duplicated math)
  const eurEngineCheck = calculateMT5PositionSize({
    accountBalance: 10_000,
    riskPct: 1,
    slDistancePrice: 0.0025,
    spec: resolveBaseInstrumentSpec(eurusd),
    quoteToAccountRate: 1,
    accountCurrency: 'USD',
  });
  assert.equal(eurPlan.lots, eurEngineCheck.lotSize);

  // Stop unit conversions: 250 points on 5-decimal EUR/USD === 25 pips === 0.0025 price
  assert.ok(
    Math.abs(resolveStopDistancePrice(eurusd, 250, 'points').slDistancePrice - 0.0025) < 1e-9
  );
  assert.ok(
    Math.abs(resolveStopDistancePrice(eurusd, 0.0025, 'price').slDistancePrice - 0.0025) < 1e-9
  );

  // USD/JPY: $10,000 balance, 1% ($100 risk), 25 pips (0.25 JPY) @ 150.00
  // 1 lot = 100,000 USD -> 0.25 * 100,000 = 25,000 JPY = $166.6667/lot -> 100 / 166.6667 = 0.60 lots
  const jpyPlan = calculatePositionSizePlan({
    asset: usdjpy,
    accountCurrency: 'USD',
    accountBalance: 10_000,
    riskPct: 1,
    leverage: 100,
    stopDistance: 25,
    stopUnit: 'pips',
    entryPrice: 150.0,
  });
  assert.equal(jpyPlan.lots, 0.6);
  assert.equal(jpyPlan.riskMoney, 100);
  assert.equal(jpyPlan.estimatedMargin, 600);
  assert.equal(jpyPlan.warnings.length, 0);

  // XAU/USD: $10,000 balance, 1% ($100 risk), 200 pips ($2.00 move), contractSize 100 -> $200/lot -> 0.50 lots
  const xauPlan = calculatePositionSizePlan({
    asset: xauusd,
    accountCurrency: 'USD',
    accountBalance: 10_000,
    riskPct: 1,
    leverage: 100,
    stopDistance: 200,
    stopUnit: 'pips',
    entryPrice: 2600,
  });
  assert.equal(xauPlan.lots, 0.5);
  assert.equal(xauPlan.riskMoney, 100);
  assert.equal(xauPlan.estimatedMargin, 1300);
  assert.equal(xauPlan.warnings.length, 0);

  // Over-risk warning > 2% & hard cap at 3%
  const warnPlan = calculatePositionSizePlan({
    asset: eurusd,
    accountCurrency: 'USD',
    accountBalance: 10_000,
    riskPct: 2.5,
    leverage: 100,
    stopDistance: 25,
    stopUnit: 'pips',
    entryPrice: 1.1,
  });
  assert.ok(warnPlan.warnings.some((w) => w.code === 'OVER_RISK'));
  assert.equal(warnPlan.effectiveRiskPct, 2.5);

  const cappedPlan = calculatePositionSizePlan({
    asset: eurusd,
    accountCurrency: 'USD',
    accountBalance: 10_000,
    riskPct: 5.0,
    leverage: 100,
    stopDistance: 25,
    stopUnit: 'pips',
    entryPrice: 1.1,
  });
  assert.equal(cappedPlan.effectiveRiskPct, RISK_PCT_HARD_CAP);
  assert.equal(cappedPlan.riskWasCapped, true);
  assert.ok(cappedPlan.warnings.some((w) => w.code === 'RISK_HARD_CAPPED'));

  // Account too small + stop too wide warning ($50 balance, 1% = $0.50 risk, 50 pips = $5 min lot risk)
  const smallPlan = calculatePositionSizePlan({
    asset: eurusd,
    accountCurrency: 'USD',
    accountBalance: 50,
    riskPct: 1,
    leverage: 100,
    stopDistance: 50,
    stopUnit: 'pips',
    entryPrice: 1.1,
  });
  assert.equal(smallPlan.lots, 0);
  assert.ok(smallPlan.warnings.some((w) => w.code === 'ACCOUNT_TOO_SMALL'));
  assert.ok(smallPlan.warnings.some((w) => w.code === 'STOP_TOO_WIDE'));

  // 4. Trade Journal stats, risk counters, validation, and CSV export
  const nowRefMs = Date.parse('2026-12-01T14:00:00.000Z');
  const fixtureEntries: JournalEntry[] = [
    {
      id: 'j1',
      created_at: '2026-11-28T09:00:00.000Z',
      asset: 'EUR/USD',
      platform: 'MT5',
      direction: 'BUY',
      stake_or_lots: 0.2,
      entry: 1.08,
      exit: 1.084,
      result_money: 80,
      result_r: 2.0,
      followed_plan: true,
      notes: 'London pullback',
    },
    {
      id: 'j2',
      created_at: '2026-11-29T10:00:00.000Z',
      asset: 'EUR/USD',
      platform: 'MT5',
      direction: 'SELL',
      stake_or_lots: 0.2,
      entry: 1.085,
      exit: 1.087,
      result_money: -40,
      result_r: -1.0,
      followed_plan: true,
      notes: 'Stopped at SL',
    },
    {
      id: 'j3',
      created_at: '2026-11-29T14:00:00.000Z',
      asset: 'USD/JPY',
      platform: 'MT5',
      direction: 'BUY',
      stake_or_lots: 0.2,
      entry: 150.0,
      exit: 149.7,
      result_money: -60,
      result_r: -1.0,
      followed_plan: false,
      notes: 'Early entry',
    },
    {
      id: 'j4',
      created_at: '2026-11-30T11:00:00.000Z',
      asset: 'XAU/USD',
      platform: 'MT5',
      direction: 'SELL',
      stake_or_lots: 0.1,
      entry: 2650,
      exit: 2655,
      result_money: -50,
      result_r: null,
      followed_plan: true,
      notes: 'Gold reversal',
    },
    {
      id: 'j5',
      created_at: '2026-12-01T10:00:00.000Z',
      asset: 'EUR/USD',
      platform: 'Deriv Binary',
      direction: 'CALL',
      stake_or_lots: 20,
      entry: 1.09,
      exit: 1.09,
      result_money: 0,
      result_r: null,
      followed_plan: true,
      notes: 'Flat tie',
    },
    {
      id: 'j6',
      created_at: '2026-12-01T12:00:00.000Z',
      asset: 'EUR/USD',
      platform: 'Deriv Binary',
      direction: 'PUT',
      stake_or_lots: 25,
      entry: 1.091,
      exit: 1.092,
      result_money: -25,
      result_r: null,
      followed_plan: false,
      notes: '=SUM(1,1) note test',
    },
  ];

  // Reverse input order to verify chronological sorting guarantees longest streak = 3 (j2, j3, j4)
  const jStats = computeJournalStats([...fixtureEntries].reverse());
  assert.equal(jStats.count, 6);
  assert.equal(jStats.wins, 1);
  assert.equal(jStats.losses, 4);
  assert.equal(jStats.breakevens, 1);
  assert.equal(jStats.winRatePct, 16.67);
  assert.equal(jStats.avgR, 0); // (2.0 - 1.0 - 1.0) / 3
  assert.equal(jStats.rSampleCount, 3);
  assert.equal(jStats.totalResultMoney, -95);
  assert.equal(jStats.longestLosingStreak, 3);
  assert.equal(jStats.followedPlanPct, 66.7);
  assert.equal(jStats.byAsset.length, 3);
  assert.equal(jStats.byAsset[0].asset, 'EUR/USD');
  assert.equal(jStats.byAsset[0].count, 4);

  const riskCounters = computeJournalRiskCounters(fixtureEntries, nowRefMs);
  assert.equal(riskCounters.consecutiveLosses, 1); // j6 (-25), broken by j5 breakeven (0)
  assert.equal(riskCounters.dailyLossesCount, 1);
  assert.equal(riskCounters.dailyLossUsd, 25);

  const csvOut = buildJournalCsv(fixtureEntries);
  assert.ok(csvOut.startsWith('id,created_at,asset,platform,'));
  assert.ok(csvOut.includes("'=SUM(1,1) note test"), 'Formula injection prefix must be neutralized');

  assert.equal(
    validateJournalEntryInput({
      asset: 'EUR/USD',
      platform: 'MT5',
      direction: 'BUY',
      stake_or_lots: 0.1,
      entry: 1.1,
      exit: 1.105,
      result_money: 50,
      result_r: null,
      followed_plan: true,
      notes: 'x'.repeat(1001),
    }).ok,
    false,
    'Notes > 1000 chars must fail validation'
  );

  // 5. Learn tab: 8 lessons, <= 250 words each, 3 questions each, honest language
  assert.equal(LESSONS.length, 8, 'Learn tab must have exactly 8 lessons');
  const forbiddenPhrases = [
    'guaranteed profit',
    'guaranteed win',
    'never lose',
    '100% accurate',
    'get rich',
    'financial advice',
  ];
  for (const lesson of LESSONS) {
    const wc = countLessonWords(lesson);
    assert.ok(
      wc <= LESSON_MAX_WORDS,
      `Lesson ${lesson.number} ("${lesson.title}") exceeds ${LESSON_MAX_WORDS} words (got ${wc})`
    );
    assert.equal(lesson.quiz.length, 3, `Lesson ${lesson.number} must have 3 quiz questions`);
    for (const q of lesson.quiz) {
      assert.ok(
        q.correctIndex >= 0 && q.correctIndex < q.options.length,
        `Question ${q.id} has invalid correctIndex`
      );
    }
    const fullLower = [
      lesson.title,
      lesson.summary,
      ...lesson.paragraphs,
      lesson.keyTakeaway,
    ]
      .join(' ')
      .toLowerCase();
    for (const phrase of forbiddenPhrases) {
      assert.equal(
        fullLower.includes(phrase),
        false,
        `Lesson ${lesson.number} contains forbidden phrase "${phrase}"`
      );
    }
  }

  // 6. Conditions Gate integration with userState.lossStreakBreak & dailyLossLimitUsd
  const wednesdayLondonMs = Date.UTC(2026, 11, 2, 10, 0, 0);
  const condStreakBreak = assessConditions({
    asset: eurusd,
    platformProfile: 'MT5',
    feedStatus: 'LIVE',
    tickAgeSeconds: 1,
    nowMs: wednesdayLondonMs,
    userState: {
      consecutiveLosses: 2,
      lossStreakBreak: 2,
    },
  });
  assert.equal(condStreakBreak.level, 'NOT_ADVISED');
  assert.ok(
    condStreakBreak.reasons.some((r) => r.code === 'CONSECUTIVE_LOSSES'),
    'User lossStreakBreak=2 must trigger CONSECUTIVE_LOSSES at 2 consecutive losses'
  );

  const condDollarLimit = assessConditions({
    asset: eurusd,
    platformProfile: 'MT5',
    feedStatus: 'LIVE',
    tickAgeSeconds: 1,
    nowMs: wednesdayLondonMs,
    userState: {
      dailyLossUsd: 150,
      dailyLossLimitUsd: 100,
    },
  });
  assert.equal(condDollarLimit.level, 'NOT_ADVISED');
  assert.ok(
    condDollarLimit.reasons.some((r) => r.code === 'DAILY_LOSS_LIMIT'),
    'Exceeding dailyLossLimitUsd must trigger DAILY_LOSS_LIMIT'
  );

  // 7. Migration 013 SQL integrity checks
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/013_risk_and_journal.sql'
  );
  assert.ok(fs.existsSync(migrationPath), '013_risk_and_journal.sql must exist');
  const migrationSql = fs.readFileSync(migrationPath, 'utf8');
  assert.ok(migrationSql.includes('CREATE OR REPLACE FUNCTION public.update_risk_limits'));
  assert.ok(migrationSql.includes('SECURITY DEFINER'));
  assert.ok(migrationSql.includes('CREATE TABLE IF NOT EXISTS public.journal_entries'));
  assert.ok(migrationSql.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(migrationSql.includes('REVOKE ALL ON TABLE public.journal_entries FROM anon'));
  assert.ok(migrationSql.includes('user_id = public.get_current_user_id()'));
  assert.ok(migrationSql.includes('VERIFICATION QUERIES'));

  // 8. SSR render sanity check on all three new tabs
  const mockUser: UserProfile = {
    id: 42,
    username: 'trader',
    email: 'trader@example.com',
    role: 'USER',
    credits: 10,
    is_vip: false,
    vip_days_left: 0,
    vip_hours_left: 0,
    vip_seconds_left: 0,
    lessons_read: ['lesson-1-pips-and-points'],
  };

  const riskHtml = renderToStaticMarkup(
    React.createElement(RiskToolkitTab, {
      activeAsset: ASSETS[0],
      currentPrice: 1.1,
      user: null,
    })
  );
  assert.ok(riskHtml.includes('Position Size Calculator'));
  assert.ok(riskHtml.includes('Binary Stake Planner'));
  assert.ok(riskHtml.includes('7.5 cents per $1 staked'));

  const journalGuestHtml = renderToStaticMarkup(
    React.createElement(JournalTab, {
      user: null,
      isVIP: false,
      activeAsset: ASSETS[0],
      onOpenAuth: () => {},
    })
  );
  assert.ok(journalGuestHtml.includes('Private Trade Journal'));

  const journalUserHtml = renderToStaticMarkup(
    React.createElement(JournalTab, {
      user: mockUser,
      isVIP: false,
      activeAsset: ASSETS[0],
      onOpenAuth: () => {},
    })
  );
  assert.ok(journalUserHtml.includes('Your Private Journal Summary'));
  assert.ok(journalUserHtml.includes('CSV Export (VIP)'));

  const learnHtml = renderToStaticMarkup(
    React.createElement(LearnTab, {
      user: mockUser,
    })
  );
  assert.ok(learnHtml.includes('Short Risk &amp; Market Lessons'));
  assert.ok(learnHtml.includes('What a pip and a point are'));
  assert.ok(learnHtml.includes('Quick Check (3 Questions)'));

  console.log('✓ Stage P3 tests passed (risk toolkit, stake planner, journal, 8 lessons, migration 013, UI render).');
}

runStageP3Tests();
