import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { analyzeBinarySignal } from './engines/binaryEngine.ts';
import type { BinaryExpiry } from './engines/types.ts';
import type { AssetConfig, TimestampedTick } from '../types.ts';
import type { Candle } from '../services/liveFeed.ts';
import { buildResultView, getTimeframePeriodSeconds } from './resultView.ts';
import { BINARY_HORIZONS } from '../components/SignalEngine.tsx';
import { SignalHistory, formatHistoryHorizonLabel } from '../components/SignalHistory.tsx';
import { runBinaryWalkForwardForSymbol, generateBacktestReport } from '../../scripts/backtest-real.ts';

const EURUSD: AssetConfig = {
  symbol: 'frxEURUSD',
  name: 'EUR/USD',
  type: 'FOREX',
  decimals: 5,
  pipSize: 0.0001,
};

const NOW_MS = Date.UTC(2026, 7, 12, 13, 30, 25);
const NOW_SEC = Math.floor(NOW_MS / 1000);

function makeCandles(opts: {
  count: number;
  startPrice: number;
  step: number;
  stepSec: number;
  endEpochSec: number;
}): Candle[] {
  const out: Candle[] = [];
  let price = opts.startPrice;
  const first = opts.endEpochSec - (opts.count - 1) * opts.stepSec;
  for (let i = 0; i < opts.count; i++) {
    const open = price;
    const close = price + opts.step;
    const wiggle = Math.abs(opts.step) * (0.25 + 0.15 * ((i % 3) + 1));
    out.push({
      time: first + i * opts.stepSec,
      open: +open.toFixed(5),
      high: +(Math.max(open, close) + wiggle).toFixed(5),
      low: +(Math.min(open, close) - wiggle).toFixed(5),
      close: +close.toFixed(5),
    });
    price = close;
  }
  return out;
}

function makeTicks(count: number, startPrice: number, step: number, endMs: number): TimestampedTick[] {
  const endSec = Math.floor(endMs / 1000);
  const out: TimestampedTick[] = [];
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    p += step;
    out.push({ time: endSec - (count - 1 - i), price: +p.toFixed(5) });
  }
  return out;
}

function makeDecayingM1(lowEnd: number, tailMove: number): Candle[] {
  const arr: Candle[] = [];
  let p = 1.09;
  const start = NOW_SEC - 59 * 60;
  for (let i = 0; i < 60; i++) {
    let move = tailMove;
    let wick = tailMove * 0.72;
    if (i <= lowEnd) {
      move = 0.00004;
      wick = 0.00003;
    } else if (i <= 44) {
      move = 0.00035;
      wick = 0.00025;
    }
    const open = p;
    const close = open + move;
    arr.push({
      time: start + i * 60,
      open: +open.toFixed(5),
      high: +(Math.max(open, close) + wick).toFixed(5),
      low: +(Math.min(open, close) - wick).toFixed(5),
      close: +close.toFixed(5),
    });
    p = close;
  }
  return arr;
}

const m15Bull = makeCandles({ count: 35, startPrice: 1.08, step: 0.0004, stepSec: 900, endEpochSec: NOW_SEC });
const m5Bull = makeCandles({ count: 35, startPrice: 1.088, step: 0.00025, stepSec: 300, endEpochSec: NOW_SEC });
const m1Bull = makeCandles({ count: 60, startPrice: 1.085, step: 0.00018, stepSec: 60, endEpochSec: NOW_SEC });
const bullTicks = makeTicks(20, m1Bull[m1Bull.length - 1].close - 0.0004, 0.00003, NOW_MS);

const m15Bear = makeCandles({ count: 35, startPrice: 1.11, step: -0.0004, stepSec: 900, endEpochSec: NOW_SEC });
const m5Bear = makeCandles({ count: 35, startPrice: 1.098, step: -0.00025, stepSec: 300, endEpochSec: NOW_SEC });
const m5BearConflict = makeCandles({ count: 35, startPrice: 1.095, step: -0.00025, stepSec: 300, endEpochSec: NOW_SEC });
const m1Bear = makeCandles({ count: 60, startPrice: 1.099, step: -0.00018, stepSec: 60, endEpochSec: NOW_SEC });
const bearTicks = makeTicks(20, m1Bear[m1Bear.length - 1].close + 0.0004, -0.00003, NOW_MS);

const m1Quiet: Candle[] = [];
{
  let qp = 1.09;
  const qStart = NOW_SEC - 59 * 60;
  for (let i = 0; i < 60; i++) {
    let barMove = 0.00011;
    let wick = 0.00008;
    if (i <= 21) {
      barMove = 0.00004;
      wick = 0.00003;
    } else if (i <= 44) {
      barMove = 0.00035;
      wick = 0.00025;
    }
    const open = qp;
    const close = open + barMove;
    m1Quiet.push({
      time: qStart + i * 60,
      open: +open.toFixed(5),
      high: +(Math.max(open, close) + wick).toFixed(5),
      low: +(Math.min(open, close) - wick).toFixed(5),
      close: +close.toFixed(5),
    });
    qp = close;
  }
}
const quietTicks = makeTicks(20, m1Quiet[m1Quiet.length - 1].close - 0.0002, 0.000015, NOW_MS);

// 1. Pre-F2 baseline byte-identical snapshot test for 1m, 2m, 3m, 5m
{
  const BASELINE_SHA256: Record<string, string> = {
    'bullAligned:1m': 'edd1fe3c80fdacc861495ffff1ccdcff495dd6946d3caaef601626413e5a9edc',
    'bullAligned:2m': '255e8ad9aebbf60393b775bec4321044cca07350c9d06fb09746ac4e309e23c4',
    'bullAligned:3m': 'c437d33504abb92f1b0bef1abfc217cf5327a4f104621737a893ea6fb8e6c057',
    'bullAligned:5m': 'd513c7bb5bb03396791f7a97a82a269ce7d36ccdd2b9bd7f670ce2fa164c64b7',
    'bearAligned:1m': '385a583d5164a6ff3942325b73a42e124c4bbd279001fba02d1be585afb1999c',
    'bearAligned:2m': 'e4280b973062d94897b51722d787ca9979bc05fb712fb6e467c5ece3196cadcd',
    'bearAligned:3m': '94269e1fc9afc74468f6369abc0cd7897fd89a5321274d15f7c491784d73b24a',
    'bearAligned:5m': '73c66033658f0b9aef0da66704d960cfc6752b439e38cdbf43e44e4d992ef0d7',
    'quietCalm:1m': 'e0d878d3901d3d22730d4674bf0b76e5d47be3748b88d647f7137190f9de90a3',
    'quietCalm:2m': 'c0cb4594de494aa557cdd476e6166dd92895b2f55eee1c5d5ea125a1bf304a39',
    'quietCalm:3m': '9e6c2f1bf38d52816fda890c1e437a813f05a6619ef4fb7525c25223f7064d8b',
    'quietCalm:5m': '96b4fc6060ee5312e7f018c78cbc3190da929dd4fbdd1ce223d80d947807d99d',
    'm5Conflict:1m': '7d9b382588f864a88dd6bf3b3985c8e9722908bcd86dc4ad08bf8691bd0e18b3',
    'm5Conflict:2m': 'c1d1ca46fe63b24ad43a2645316df344bdf9aedb7646c9bce3705cc33e0a60dd',
    'm5Conflict:3m': '6ea6709c5f4936760819f553c79dc2f1f1218d0f5a052ad59e321457c87239df',
    'm5Conflict:5m': '661e1c6e3a426f13074e3db85a3df3f715f711caa783f07c927676fe293ba0cf',
  };

  const scenarios = [
    { name: 'bullAligned', m1: m1Bull, m5: m5Bull, m15: m15Bull, ticks: bullTicks },
    { name: 'bearAligned', m1: m1Bear, m5: m5Bear, m15: m15Bear, ticks: bearTicks },
    { name: 'quietCalm', m1: m1Quiet, m5: m5Bull, m15: m15Bull, ticks: quietTicks },
    { name: 'm5Conflict', m1: m1Bull, m5: m5BearConflict, m15: m15Bull, ticks: bullTicks },
  ];

  for (const sc of scenarios) {
    for (const exp of ['1m', '2m', '3m', '5m'] as const) {
      const out = analyzeBinarySignal({
        asset: EURUSD,
        platform: 'expert_option',
        platformName: 'ExpertOption',
        m1Candles: sc.m1,
        m5Candles: sc.m5,
        m15Candles: sc.m15,
        ticks: sc.ticks,
        feedStatus: 'LIVE',
        payoutPct: 85,
        preferredExpiry: exp,
        nowMs: NOW_MS,
      });
      const sha = createHash('sha256').update(JSON.stringify(out)).digest('hex');
      assert.equal(
        sha,
        BASELINE_SHA256[`${sc.name}:${exp}`],
        `Snapshot hash for ${sc.name}:${exp} must remain byte-identical`
      );
    }
  }
  console.log('PASS: Pre-F2 1m/2m/3m/5m snapshot outputs are 100% byte-identical across 16 fixtures');
}

// 2. Fixed '4m' is honoured & uses interpolated M5/M15 weights with 3m filters
{
  const out3m = analyzeBinarySignal({
    asset: EURUSD,
    platform: 'expert_option',
    m1Candles: m1Bull,
    m5Candles: m5Bull,
    m15Candles: m15Bull,
    ticks: bullTicks,
    feedStatus: 'LIVE',
    payoutPct: 85,
    preferredExpiry: '3m',
    nowMs: NOW_MS,
  });
  const out4m = analyzeBinarySignal({
    asset: EURUSD,
    platform: 'expert_option',
    m1Candles: m1Bull,
    m5Candles: m5Bull,
    m15Candles: m15Bull,
    ticks: bullTicks,
    feedStatus: 'LIVE',
    payoutPct: 85,
    preferredExpiry: '4m',
    nowMs: NOW_MS,
  });
  const out5m = analyzeBinarySignal({
    asset: EURUSD,
    platform: 'expert_option',
    m1Candles: m1Bull,
    m5Candles: m5Bull,
    m15Candles: m15Bull,
    ticks: bullTicks,
    feedStatus: 'LIVE',
    payoutPct: 85,
    preferredExpiry: '5m',
    nowMs: NOW_MS,
  });

  assert.equal(out4m.expiry, '4m');
  assert.equal(out4m.expirySeconds, 240);
  assert.equal(out4m.direction, 'CALL');
  assert.equal(out4m.rawScore, (out3m.rawScore + out5m.rawScore) / 2, '4m score must sit halfway between 3m and 5m');

  // Same M5 filter as 3m
  const conflict4m = analyzeBinarySignal({
    asset: EURUSD,
    platform: 'expert_option',
    m1Candles: m1Bull,
    m5Candles: m5Bear,
    m15Candles: m15Bull,
    ticks: bullTicks,
    feedStatus: 'LIVE',
    payoutPct: 85,
    preferredExpiry: '4m',
    nowMs: NOW_MS,
  });
  assert.equal(conflict4m.direction, 'WAIT');
  assert.equal(conflict4m.expiry, '4m');
  assert.equal(conflict4m.expirySeconds, 240);
  assert.equal((conflict4m.inputsSnapshot as Record<string, unknown>).blocker, 'EXPIRY_4M_M5_ALIGNMENT');

  // Same atrPct < 14 filter as 3m (while 5m passes)
  const m1Sub14 = makeDecayingM1(13, 0.00005);
  const sub14Ticks = Array.from({ length: 20 }, (_, i) => ({
    time: NOW_SEC - (19 - i),
    price: +(m1Sub14[m1Sub14.length - 1].close - 0.0002 + i * 0.000012).toFixed(5),
  }));
  const quiet4m = analyzeBinarySignal({
    asset: EURUSD,
    platform: 'expert_option',
    m1Candles: m1Sub14,
    m5Candles: m5Bull,
    m15Candles: m15Bull,
    ticks: sub14Ticks,
    feedStatus: 'LIVE',
    payoutPct: 85,
    preferredExpiry: '4m',
    nowMs: NOW_MS,
  });
  assert.equal(quiet4m.direction, 'WAIT');
  assert.equal(quiet4m.expiry, '4m');
  assert.equal((quiet4m.inputsSnapshot as Record<string, unknown>).blocker, 'EXPIRY_4M_TOO_QUIET');
  console.log('PASS: Fixed 4m is honoured with 240s expiry, interpolated M5/M15 weights, and 3m-matching filters');
}

// 3. Auto mode can return 4m
{
  const m1Auto4m = makeDecayingM1(16, 0.00006);
  const autoTicks = Array.from({ length: 20 }, (_, i) => ({
    time: NOW_SEC - (19 - i),
    price: +(m1Auto4m[m1Auto4m.length - 1].close - 0.0002 + i * 0.000012).toFixed(5),
  }));
  const autoRes = analyzeBinarySignal({
    asset: EURUSD,
    platform: 'expert_option',
    m1Candles: m1Auto4m,
    m5Candles: m5Bull,
    m15Candles: m15Bull,
    ticks: autoTicks,
    feedStatus: 'LIVE',
    payoutPct: 85,
    preferredExpiry: 'auto',
    nowMs: NOW_MS,
  });
  assert.equal(autoRes.expiry, '4m');
  assert.equal(autoRes.expirySeconds, 240);
  assert.equal(autoRes.direction, 'CALL');
  console.log('PASS: Auto mode returns 4m / 240s under moderate-calm volatility');
}

// 4. UI horizon selector, resultView, SignalHistory, tutorial & tour text
{
  assert.deepEqual(
    BINARY_HORIZONS.map((h) => h.id),
    ['auto', '1m', '2m', '3m', '4m', '5m']
  );
  const cfg4m = BINARY_HORIZONS.find((h) => h.id === '4m');
  assert.equal(cfg4m?.seconds, 240);
  assert.equal(cfg4m?.label, '4 MIN');

  assert.equal(getTimeframePeriodSeconds('4m'), 240);
  const out4m = analyzeBinarySignal({
    asset: EURUSD,
    platform: 'expert_option',
    m1Candles: m1Bull,
    m5Candles: m5Bull,
    m15Candles: m15Bull,
    ticks: bullTicks,
    feedStatus: 'LIVE',
    payoutPct: 85,
    preferredExpiry: '4m',
    nowMs: NOW_MS,
  });
  const view4m = buildResultView(out4m, 'BINARY_QUICK', { nowMs: NOW_MS, decimals: 5 });
  assert.ok(view4m && view4m.kind === 'BINARY');
  if (view4m.kind === 'BINARY') {
    assert.equal(view4m.keyFacts.expiryLabel, '4 MIN');
    assert.equal(view4m.keyFacts.expiryRaw, '4m');
    assert.ok(view4m.verdict.plainSentence.toLowerCase().includes('4 minutes'));
  }

  assert.equal(formatHistoryHorizonLabel('4m'), '4 MIN');
  const histHtml = renderToStaticMarkup(
    React.createElement(SignalHistory, {
      activeAsset: EURUSD,
      signals: [
        {
          id: 'hist_4m',
          asset: 'EUR/USD',
          timeframe: '4m',
          expiry: '4m',
          direction: 'CALL',
          entryPrice: 1.095,
          generatedAt: NOW_MS - 30000,
          strength: 'High',
          outcome: 'WIN',
          sparkline: [1.0948, 1.095, 1.0952],
          platformProfile: 'BINARY_QUICK',
        },
      ],
    })
  );
  assert.ok(histHtml.includes('4 MIN'), 'SignalHistory renders 4 MIN horizon label');

  const root = process.cwd();
  const tutSrc = readFileSync(resolve(root, 'src/components/WelcomeTutorial.tsx'), 'utf8');
  const tourSrc = readFileSync(resolve(root, 'src/components/GuidedTourCoachMark.tsx'), 'utf8');
  assert.ok(tutSrc.includes('1m, 2m, 3m, 4m, or 5m'));
  assert.ok(tourSrc.includes('1m, 2m, 3m, 4m, or 5m'));
  console.log('PASS: Selector, resultView, SignalHistory, WelcomeTutorial, and GuidedTourCoachMark support 4m');
}

// 5. Backtest side-by-side recording across 1m..5m including 4m
{
  const startEpochSec = Date.UTC(2026, 7, 12, 5, 0, 0) / 1000;
  const ticks: TimestampedTick[] = [];
  let p = 1.09;
  for (let sec = startEpochSec; sec <= startEpochSec + 6 * 3600; sec += 2) {
    p += 0.0000025 + Math.sin(sec / 90) * 0.000015;
    ticks.push({ time: sec, price: +p.toFixed(5) });
  }

  const wf = runBinaryWalkForwardForSymbol({
    asset: EURUSD,
    ticks,
  });
  const sig4m = wf.signals.filter((s) => s.mode === '4m');
  assert.ok(sig4m.length > 0, `Expected walk-forward to generate 4m mode signals (got ${sig4m.length})`);
  for (const s of wf.signals) {
    for (const h of ['1m', '2m', '3m', '4m', '5m'] as BinaryExpiry[]) {
      assert.ok(h in s.outcomesByHorizon, `Signal missing outcomesByHorizon['${h}']`);
    }
  }
  const report = generateBacktestReport({
    generatedAtIso: new Date(NOW_MS).toISOString(),
    mt5PerSymbolResults: [],
    binaryPerSymbolResults: [{ asset: EURUSD, signals: wf.signals, startSec: wf.startSec, endSec: wf.endSec }],
    engineBugsFound: [],
  });
  assert.ok(report.includes('@4m WR'), 'Backtest report table includes @4m WR side-by-side column');
  assert.ok(report.includes('| 4m |'), 'Backtest report table includes 4m mode row');
  console.log('PASS: Walk-forward backtest records and reports 1m..5m including 4m side by side');
}
