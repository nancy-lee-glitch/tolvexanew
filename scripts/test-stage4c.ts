import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import {
  aggregatePublicPerformanceMirror,
  evaluateEntryIntegrity,
  resolveBinarySettlement,
  resolveMt5Settlement,
  type M5CandleBar,
  type SignalRecordForSettlement,
} from '../api/_lib/settlement.ts';
import {
  createSettleHandler,
  settleSingleSignalRecord,
  type DerivMarketFetcher,
} from '../api/_routes/signals/settle.ts';
import {
  buildMyHistoryCsv,
  computeMyHistorySummary,
  filterUserSignalRows,
  normalizeCalibrationRows,
  normalizePerformanceRows,
  type UserSignalHistoryRow,
} from '../src/utils/performanceHistory.ts';
import { PerformancePage } from '../src/components/PerformancePage.tsx';
import { MyHistoryPage } from '../src/components/MyHistoryPage.tsx';
import type { UserProfile } from '../src/types.ts';

function buildM5Series(baseSec: number, count: number, basePrice = 1.1000, barRange = 0.0010): M5CandleBar[] {
  const bars: M5CandleBar[] = [];
  for (let i = 0; i < count; i++) {
    const open_time = baseSec + i * 300;
    const o = parseFloat((basePrice + (i % 2 === 0 ? 0.0001 : -0.0001)).toFixed(5));
    const c = parseFloat((o + 0.0002).toFixed(5));
    const h = parseFloat((Math.max(o, c) + barRange * 0.4).toFixed(5));
    const l = parseFloat((Math.min(o, c) - barRange * 0.4).toFixed(5));
    bars.push({ open_time, o, h, l, c });
  }
  return bars;
}

class MockSupabaseAdmin {
  signals: SignalRecordForSettlement[];
  candles: Array<{ symbol: string; tf: string; open_time: number; o: number; h: number; l: number; c: number }>;

  constructor(
    signals: SignalRecordForSettlement[],
    candles: Array<{ symbol: string; tf: string; open_time: number; o: number; h: number; l: number; c: number }> = []
  ) {
    this.signals = signals;
    this.candles = candles;
  }

  from(table: string) {
    const db = this;
    const state: {
      op: 'select' | 'update' | 'upsert';
      filters: Array<(row: any) => boolean>;
      patch?: Record<string, unknown>;
      limitCount?: number;
      orderBy?: { col: string; asc: boolean };
    } = {
      op: 'select',
      filters: [],
    };

    const runQuery = () => {
      const source = table === 'signals' ? db.signals : db.candles;
      let matched = source.filter((r) => state.filters.every((fn) => fn(r)));

      if (state.op === 'update' && state.patch) {
        const updated: any[] = [];
        for (const r of matched) {
          Object.assign(r, state.patch);
          updated.push({ ...r });
        }
        return { data: updated, error: null };
      }

      if (state.orderBy) {
        const { col, asc } = state.orderBy;
        matched = [...matched].sort((a: any, b: any) => {
          const av = a[col];
          const bv = b[col];
          if (av === bv) return 0;
          return (av < bv ? -1 : 1) * (asc ? 1 : -1);
        });
      }
      if (typeof state.limitCount === 'number') {
        matched = matched.slice(0, state.limitCount);
      }
      return { data: matched.map((r) => ({ ...r })), error: null };
    };

    const builder: any = {
      select() {
        return builder;
      },
      update(patch: Record<string, unknown>) {
        state.op = 'update';
        state.patch = patch;
        return builder;
      },
      async upsert(rows: any[]) {
        if (table === 'candles_cache') {
          for (const row of rows) {
            const existing = db.candles.find(
              (c) => c.symbol === row.symbol && c.tf === row.tf && c.open_time === row.open_time
            );
            if (existing) Object.assign(existing, row);
            else db.candles.push({ ...row });
          }
        }
        return { error: null };
      },
      eq(col: string, val: unknown) {
        state.filters.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        state.filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      is(col: string, val: unknown) {
        state.filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      gte(col: string, val: number) {
        state.filters.push((r) => Number(r[col]) >= val);
        return builder;
      },
      lte(col: string, val: number) {
        state.filters.push((r) => Number(r[col]) <= val);
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        state.orderBy = { col, asc: opts?.ascending !== false };
        return builder;
      },
      limit(n: number) {
        state.limitCount = n;
        return builder;
      },
      async maybeSingle() {
        const res = runQuery();
        return { data: res.data[0] ?? null, error: res.error };
      },
      then(resolve: any, reject: any) {
        return Promise.resolve(runQuery()).then(resolve, reject);
      },
    };

    return builder;
  }
}

function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    setHeader(k: string, v: string) {
      res.headers[k] = v;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: any) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 42,
    username: 'stage4c_trader',
    email: 'stage4c@example.com',
    role: 'USER',
    credits: 12,
    is_vip: false,
    vip_expires_at: null,
    vip_days_left: 0,
    vip_hours_left: 0,
    vip_seconds_left: 0,
    ...overrides,
  };
}

async function run() {
  const baseSec = 1_760_000_000;
  const candles = buildM5Series(baseSec - 30 * 300, 40, 1.1000, 0.0010);
  const creationSec = baseSec;
  const creationCandle = candles.find((c) => c.open_time <= creationSec && creationSec < c.open_time + 300)!;
  const validEntryPrice = creationCandle.c;

  // 1. Binary exact tie settles as DRAW and counts as a loss in statistics
  const tieRes = resolveBinarySettlement({
    direction: 'CALL',
    entryPrice: validEntryPrice,
    settlementPrice: validEntryPrice,
    expiryEpochSec: creationSec + 60,
    payoutPct: 85,
  });
  assert.equal(tieRes.settled, true);
  assert.equal(tieRes.outcome, 'DRAW');
  assert.equal(tieRes.settledReason, 'TIE_DRAW');
  assert.equal(tieRes.rMultiple, -1);

  const binWin = resolveBinarySettlement({
    direction: 'PUT',
    entryPrice: 1.1000,
    settlementPrice: 1.0992,
    expiryEpochSec: creationSec + 120,
    payoutPct: 80,
  });
  assert.equal(binWin.outcome, 'WIN');
  assert.equal(binWin.rMultiple, 0.8);

  // 2. MT5 same-candle SL + TP1 resolves conservatively as LOSS (SL first)
  const mt5SameCandleBars: M5CandleBar[] = [
    ...candles.filter((c) => c.open_time <= creationSec),
    {
      open_time: creationSec + 300,
      o: 1.1000,
      h: 1.1050, // touches TP1 1.1030
      l: 1.0970, // ALSO touches SL 1.0985
      c: 1.1040,
    },
  ];
  const mt5SameRes = resolveMt5Settlement({
    direction: 'BUY',
    entryPrice: 1.1000,
    stopLoss: 1.0985,
    takeProfit1: 1.1030,
    createdAtSec: creationSec,
    nowSec: creationSec + 900,
    m5Candles: mt5SameCandleBars,
  });
  assert.equal(mt5SameRes.settled, true);
  assert.equal(mt5SameRes.outcome, 'LOSS');
  assert.equal(mt5SameRes.settlementPrice, 1.0985);
  assert.equal(mt5SameRes.settledReason, 'SL_FIRST_SAME_CANDLE');
  assert.equal(mt5SameRes.rMultiple, -1);

  // 3. MT5 unresolved before 48h stays open; settles at close after 48h timeout
  const bars48h = buildM5Series(creationSec - 30 * 300, 620, 1.1000, 0.0004);
  // Keep every bar cleanly inside [1.0994, 1.1006] so neither SL (1.0980) nor TP1 (1.1040) triggers
  const quietBars48h = bars48h.map((b, idx) =>
    idx === bars48h.length - 1
      ? { ...b, l: 1.0996, h: 1.1015, c: 1.1012 }
      : { ...b, o: 1.1000, h: 1.1005, l: 1.0995, c: 1.1001 }
  );
  const before48h = resolveMt5Settlement({
    direction: 'BUY',
    entryPrice: 1.1000,
    stopLoss: 1.0980,
    takeProfit1: 1.1040,
    createdAtSec: creationSec,
    nowSec: creationSec + 47 * 3600,
    m5Candles: quietBars48h,
  });
  assert.equal(before48h.settled, false);
  assert.equal(before48h.settledReason, 'STILL_OPEN');

  const deadlineSec = creationSec + 48 * 3600;
  // Set close right on the last bar strictly before deadlineSec
  const timeoutBars = quietBars48h.map((b) =>
    b.open_time < deadlineSec && b.open_time + 300 >= deadlineSec - 300
      ? { ...b, c: 1.1010, h: 1.1012, l: 1.0996 }
      : b
  );
  const after48h = resolveMt5Settlement({
    direction: 'BUY',
    entryPrice: 1.1000,
    stopLoss: 1.0980,
    takeProfit1: 1.1040,
    createdAtSec: creationSec,
    nowSec: deadlineSec + 120,
    m5Candles: timeoutBars,
  });
  assert.equal(after48h.settled, true);
  assert.equal(after48h.settledReason, 'TIMEOUT_48H');
  assert.equal(after48h.outcome, 'WIN');
  assert.equal(after48h.rMultiple, 0.5); // (1.1010 - 1.1000) / (1.1000 - 1.0980)

  // 4. Integrity check flags > 0.3 ATR forged entry price and passes accurate entry price
  const cleanCheck = evaluateEntryIntegrity({
    entryPrice: validEntryPrice,
    createdAtSec: creationSec,
    m5Candles: candles,
  });
  assert.equal(cleanCheck.flagged, false);
  assert.ok((cleanCheck.atr ?? 0) > 0);

  const forgedCheck = evaluateEntryIntegrity({
    entryPrice: validEntryPrice + 0.015, // far > 0.3 ATR
    createdAtSec: creationSec,
    m5Candles: candles,
  });
  assert.equal(forgedCheck.flagged, true);
  assert.ok((forgedCheck.reason || '').includes('ATR'));

  // 5. End-to-end settleSingleSignalRecord + idempotency + createSettleHandler security
  const binSignalId = '11111111-1111-4111-8111-111111111111';
  const forgedSignalId = '22222222-2222-4222-8222-222222222222';
  const otherUserSignalId = '33333333-3333-4333-8333-333333333333';

  const cachedRows = candles.map((b) => ({
    symbol: 'frxEURUSD',
    tf: 'M5',
    ...b,
  }));

  const mockSignals: SignalRecordForSettlement[] = [
    {
      id: binSignalId,
      user_id: 42,
      asset: 'EUR/USD',
      timeframe: '1m',
      expiry: '1m',
      direction: 'CALL',
      profile: 'BINARY_QUICK',
      entry_price: validEntryPrice,
      payout_pct: 85,
      expiry_epoch: creationSec + 60,
      created_at: new Date(creationSec * 1000).toISOString(),
      settled_at: null,
      outcome: null,
    },
    {
      id: forgedSignalId,
      user_id: 42,
      asset: 'EUR/USD',
      timeframe: '1m',
      expiry: '1m',
      direction: 'CALL',
      profile: 'BINARY_QUICK',
      entry_price: validEntryPrice - 0.025, // forged far below market
      payout_pct: 85,
      expiry_epoch: creationSec + 60,
      created_at: new Date(creationSec * 1000).toISOString(),
      settled_at: null,
      outcome: null,
    },
    {
      id: otherUserSignalId,
      user_id: 99,
      asset: 'EUR/USD',
      timeframe: '1m',
      expiry: '1m',
      direction: 'PUT',
      profile: 'BINARY_QUICK',
      entry_price: validEntryPrice,
      payout_pct: 85,
      expiry_epoch: creationSec + 60,
      created_at: new Date(creationSec * 1000).toISOString(),
      settled_at: null,
      outcome: null,
    },
  ];

  const mockDb = new MockSupabaseAdmin(mockSignals, cachedRows);
  let tickReturnPrice = validEntryPrice + 0.0005;
  const mockFetcher: DerivMarketFetcher = {
    async fetchTickAtEpoch() {
      return tickReturnPrice;
    },
    async fetchM5Candles() {
      return candles;
    },
  };

  // First settlement settles binSignalId as WIN
  const firstSettle = await settleSingleSignalRecord(mockSignals[0], {
    supabase: mockDb,
    derivFetcher: mockFetcher,
    nowSec: () => creationSec + 120,
  });
  assert.equal(firstSettle.status, 'SETTLED');
  assert.equal(firstSettle.outcome, 'WIN');
  assert.equal(firstSettle.integrityFlagged, false);

  // Idempotent second settlement even if tick price changed must return ALREADY_SETTLED & never mutate
  tickReturnPrice = validEntryPrice - 0.01;
  const secondSettle = await settleSingleSignalRecord(mockSignals[0], {
    supabase: mockDb,
    derivFetcher: mockFetcher,
    nowSec: () => creationSec + 180,
  });
  assert.equal(secondSettle.status, 'ALREADY_SETTLED');
  assert.equal(secondSettle.outcome, 'WIN');
  assert.equal(mockSignals[0].outcome, 'WIN');

  // Forged entry gets settled AND flagged so it is excluded from all statistics
  const forgedSettle = await settleSingleSignalRecord(mockSignals[1], {
    supabase: mockDb,
    derivFetcher: mockFetcher,
    nowSec: () => creationSec + 120,
  });
  assert.equal(forgedSettle.status, 'SETTLED');
  assert.equal(forgedSettle.integrityFlagged, true);

  // HTTP handler tests
  process.env.CRON_SECRET = 'test-stage4c-cron-secret-1234';
  const handler = createSettleHandler({
    getAdmin: () => mockDb,
    authFn: async (req) => (req.headers?.authorization === 'Bearer user-42' ? { userId: 42 } : null),
    rateLimitFn: async () => ({ allowed: true }),
    derivFetcher: mockFetcher,
    nowSec: () => creationSec + 120,
  });

  // Client passing outcome -> 400
  const spoofRes = createMockRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer user-42' }, body: { outcome: 'WIN' } },
    spoofRes
  );
  assert.equal(spoofRes.statusCode, 400);

  // Unauthenticated without cron secret -> 401
  const unauthRes = createMockRes();
  await handler({ method: 'POST', headers: {}, body: {} }, unauthRes);
  assert.equal(unauthRes.statusCode, 401);

  // User 42 cannot settle User 99's signal -> 404
  const crossUserRes = createMockRes();
  await handler(
    {
      method: 'POST',
      headers: { authorization: 'Bearer user-42' },
      body: { signalId: otherUserSignalId },
    },
    crossUserRes
  );
  assert.equal(crossUserRes.statusCode, 404);

  // Cron sweep settles remaining User 99's unsettled signal
  const cronRes = createMockRes();
  await handler(
    { method: 'GET', headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, query: {} },
    cronRes
  );
  assert.equal(cronRes.statusCode, 200);
  assert.equal(cronRes.body.mode, 'cron_sweep');
  assert.equal(cronRes.body.settledCount, 1);
  assert.equal(mockSignals[2].outcome, 'WIN'); // PUT entry > (entry - 0.01)

  // 6. Public performance aggregation thresholds (>= 30 per group, >= 200 calibration), DRAW counts as loss, synthetic & flagged excluded
  const makeSettledRow = (
    idx: number,
    overrides: Partial<SignalRecordForSettlement> = {}
  ): SignalRecordForSettlement => ({
    id: `row-${idx}`,
    asset: 'EUR/USD',
    timeframe: '2m',
    direction: 'CALL',
    profile: 'BINARY_QUICK',
    entry_price: 1.1,
    payout_pct: 85,
    strength: idx % 3 === 0 ? 'High' : idx % 3 === 1 ? 'Medium' : 'Low',
    created_at: new Date((creationSec + idx * 60) * 1000).toISOString(),
    settled_at: new Date((creationSec + idx * 60 + 120) * 1000).toISOString(),
    outcome: idx % 2 === 0 ? 'WIN' : 'LOSS',
    integrity_flagged: false,
    ...overrides,
  });

  // 29 EUR/USD rows + 40 R_100 synthetic rows + 5 flagged EUR/USD rows -> 0 public groups!
  const underThresholdRows: SignalRecordForSettlement[] = [
    ...Array.from({ length: 29 }, (_, i) => makeSettledRow(i)),
    ...Array.from({ length: 40 }, (_, i) =>
      makeSettledRow(100 + i, {
        asset: 'R_100',
        inputs_snapshot: { market: 'synthetic_index' },
      })
    ),
    ...Array.from({ length: 5 }, (_, i) =>
      makeSettledRow(200 + i, { integrity_flagged: true })
    ),
  ];
  const agg29 = aggregatePublicPerformanceMirror(underThresholdRows);
  assert.equal(agg29.groups.length, 0, 'Groups < 30 and synthetic/flagged must produce zero public groups');
  assert.equal(agg29.calibration.length, 0, 'Calibration < 200 must stay locked');

  // Adding a 30th row (DRAW) unlocks EUR/USD group, and DRAW counts as loss in win_rate_pct
  const atThresholdRows: SignalRecordForSettlement[] = [
    ...Array.from({ length: 18 }, (_, i) => makeSettledRow(i, { outcome: 'WIN' })),
    ...Array.from({ length: 10 }, (_, i) => makeSettledRow(18 + i, { outcome: 'LOSS' })),
    makeSettledRow(28, { outcome: 'DRAW' }),
    makeSettledRow(29, { outcome: 'DRAW' }),
  ];
  const agg30 = aggregatePublicPerformanceMirror(atThresholdRows);
  assert.equal(agg30.groups.length, 1);
  assert.equal(agg30.groups[0].settled_count, 30);
  assert.equal(agg30.groups[0].wins, 18);
  assert.equal(agg30.groups[0].draws, 2);
  assert.equal(agg30.groups[0].losses, 12, 'DRAW must count as a loss');
  assert.equal(agg30.groups[0].win_rate_pct, 60); // 18 / 30 = 60%
  assert.equal(agg30.groups[0].break_even_win_rate_pct, 54.05);
  assert.equal(agg30.calibration.length, 0);

  // 199 rows -> calibration locked; 200 rows -> calibration unlocked
  const rows199 = Array.from({ length: 199 }, (_, i) => makeSettledRow(i));
  assert.equal(aggregatePublicPerformanceMirror(rows199).calibration.length, 0);
  const rows200 = [...rows199, makeSettledRow(199)];
  const agg200 = aggregatePublicPerformanceMirror(rows200);
  assert.equal(agg200.calibration.length, 3, 'At 200 settled signals, High/Medium/Low calibration rows unlock');

  // Client normalizer guards also reject < 30 and < 200
  assert.equal(normalizePerformanceRows([{ ...agg30.groups[0], settled_count: 29 }]).length, 0);
  assert.equal(
    normalizeCalibrationRows(agg200.calibration.map((c) => ({ ...c, settled_count: 10 }))).BINARY_QUICK.length,
    0
  );

  // 7. My history summary, DRAW-as-loss streaks, flagged exclusion, filtering, CSV formula safety
  const historyRows: UserSignalHistoryRow[] = [
    {
      id: 'h1',
      asset: 'EUR/USD',
      timeframe: '1m',
      expiry: '1m',
      direction: 'CALL',
      profile: 'BINARY_QUICK',
      platform: 'ExpertOption',
      entry_price: 1.1,
      stop_loss: null,
      take_profit_1: null,
      strength: 'High',
      payout_pct: 80,
      expiry_epoch: creationSec + 60,
      created_at: '2026-12-01T10:00:00Z',
      settled_at: '2026-12-01T10:01:00Z',
      outcome: 'WIN',
      settlement_price: 1.101,
      r_multiple: 0.8,
      settled_reason: 'EXPIRY_TICK',
      integrity_flagged: false,
      integrity_reason: null,
    },
    {
      id: 'h2',
      asset: 'EUR/USD',
      timeframe: '1m',
      expiry: '1m',
      direction: 'CALL',
      profile: 'BINARY_QUICK',
      platform: 'ExpertOption',
      entry_price: 1.1,
      stop_loss: null,
      take_profit_1: null,
      strength: 'Medium',
      payout_pct: 80,
      expiry_epoch: creationSec + 180,
      created_at: '2026-12-01T10:02:00Z',
      settled_at: '2026-12-01T10:03:00Z',
      outcome: 'DRAW',
      settlement_price: 1.1,
      r_multiple: -1,
      settled_reason: 'TIE_DRAW',
      integrity_flagged: false,
      integrity_reason: null,
    },
    {
      id: 'h3',
      asset: 'GBP/USD',
      timeframe: 'H1',
      expiry: null,
      direction: 'BUY',
      profile: 'MT5',
      platform: 'MetaTrader 5',
      entry_price: 1.25,
      stop_loss: 1.245,
      take_profit_1: 1.26,
      strength: 'High',
      payout_pct: null,
      expiry_epoch: null,
      created_at: '2026-12-01T11:00:00Z',
      settled_at: '2026-12-01T14:00:00Z',
      outcome: 'WIN',
      settlement_price: 1.26,
      r_multiple: 2.0,
      settled_reason: 'TP1',
      integrity_flagged: false,
      integrity_reason: null,
    },
    {
      id: 'h4',
      asset: '=CMD()',
      timeframe: '1m',
      expiry: '1m',
      direction: 'CALL',
      profile: 'BINARY_QUICK',
      platform: 'ExpertOption',
      entry_price: 1.9,
      stop_loss: null,
      take_profit_1: null,
      strength: 'Low',
      payout_pct: 85,
      expiry_epoch: null,
      created_at: '2026-12-01T12:00:00Z',
      settled_at: '2026-12-01T12:01:00Z',
      outcome: 'WIN',
      settlement_price: 1.95,
      r_multiple: 0.85,
      settled_reason: 'EXPIRY_TICK',
      integrity_flagged: true,
      integrity_reason: 'Deviated 5.0 ATR',
    },
  ];

  const mySummary = computeMyHistorySummary(historyRows);
  assert.equal(mySummary.flaggedCount, 1);
  assert.equal(mySummary.settledCount, 3, 'Flagged signal must be excluded from summary');
  assert.equal(mySummary.wins, 2);
  assert.equal(mySummary.losses, 1);
  assert.equal(mySummary.draws, 1);
  assert.equal(mySummary.winRatePct, 66.67);
  assert.equal(mySummary.mt5AvgR, 2);
  assert.equal(mySummary.binaryNetUnitsPer100, -20); // +80 win - 100 draw

  assert.equal(filterUserSignalRows(historyRows, { profile: 'ALL', outcome: 'FLAGGED', search: '' }).length, 1);
  const csv = buildMyHistoryCsv(historyRows);
  assert.ok(csv.includes("'=CMD()"), 'CSV must neutralize leading = formula injection');

  // 8. SSR component tests (no hardcoded brand in source, <30 empty state, >=30 stats, <200 lock, >=200 unlock, VIP CSV gate)
  const rootDir = process.cwd();
  const perfSrc = fs.readFileSync(path.join(rootDir, 'src/components/PerformancePage.tsx'), 'utf8');
  const histPageSrc = fs.readFileSync(path.join(rootDir, 'src/components/MyHistoryPage.tsx'), 'utf8');
  assert.ok(!perfSrc.includes('Tickvere'), 'PerformancePage.tsx must use useBrand().siteName instead of hardcoding Tickvere');
  assert.ok(!histPageSrc.includes('Tickvere'), 'MyHistoryPage.tsx must use useBrand().siteName instead of hardcoding Tickvere');

  const emptyPerfHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(PerformancePage, {
      onLaunchCockpit: () => {},
      initialStats: [],
      initialCalibration: { BINARY_QUICK: [], MT5: [] },
    })
  );
  assert.ok(emptyPerfHtml.includes('Not enough data yet'));
  assert.ok(emptyPerfHtml.includes('Hit rate locked'));

  const populatedPerfHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(PerformancePage, {
      onLaunchCockpit: () => {},
      initialStats: agg30.groups,
      initialCalibration: normalizeCalibrationRows(agg200.calibration),
    })
  );
  assert.ok(populatedPerfHtml.includes('EUR/USD'));
  assert.ok(populatedPerfHtml.includes('60.0%'));
  assert.ok(populatedPerfHtml.includes('54.05%'));
  assert.ok(!populatedPerfHtml.includes('Hit rate locked'));

  const freeHistoryHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(MyHistoryPage, {
      user: makeUser({ is_vip: false }),
      isVIP: false,
      onOpenAuth: () => {},
      onOpenPricing: () => {},
      onOpenCockpit: () => {},
      onOpenPerformance: () => {},
      initialRows: historyRows,
    })
  );
  assert.ok(freeHistoryHtml.includes('Export CSV (VIP)'));
  assert.ok(freeHistoryHtml.includes('DRAW (LOSS)'));
  assert.ok(freeHistoryHtml.includes('FLAGGED (EXCLUDED)'));

  const vipHistoryHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(MyHistoryPage, {
      user: makeUser({ is_vip: true, vip_expires_at: '2099-01-01T00:00:00Z' }),
      isVIP: true,
      onOpenAuth: () => {},
      onOpenPricing: () => {},
      onOpenCockpit: () => {},
      onOpenPerformance: () => {},
      initialRows: historyRows,
    })
  );
  assert.ok(vipHistoryHtml.includes('Export CSV (4)'));

  // 9. Static guardrails: no manual client outcome controls, migration lockouts, and cron config
  const signalEngineSrc = fs.readFileSync(path.join(rootDir, 'src/components/SignalEngine.tsx'), 'utf8');
  const signalHistorySrc = fs.readFileSync(path.join(rootDir, 'src/components/SignalHistory.tsx'), 'utf8');
  assert.ok(!signalEngineSrc.includes('btn-outcome-won'), 'Manual TRADE WON button must be removed');
  assert.ok(!signalEngineSrc.includes('btn-outcome-lost'), 'Manual TRADE LOST button must be removed');
  assert.ok(!signalEngineSrc.includes('logOutcomeToSupabase'), 'Client outcome write calls must be removed');
  assert.ok(!signalHistorySrc.includes('onUpdateOutcome'), 'Manual +W/+L buttons must be removed from SignalHistory');

  const migrationSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/015_stage4c_signal_settlement.sql'),
    'utf8'
  );
  assert.ok(migrationSql.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.signals FROM PUBLIC, anon, authenticated'));
  assert.ok(migrationSql.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.trade_outcomes FROM PUBLIC, anon, authenticated'));
  assert.ok(migrationSql.includes('HAVING COUNT(*) >= 30'));
  assert.ok(migrationSql.includes('HAVING COUNT(*) >= 200'));

  const vercelJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
  const crons: Array<{ path: string; schedule: string }> = Array.isArray(vercelJson.crons) ? vercelJson.crons : [];
  assert.ok(
    crons.some((c) => c.path === '/api/signals/settle'),
    'vercel.json must register /api/signals/settle cron job'
  );

  console.log('PASS: Stage 4C server settlement, integrity flags, public thresholds (>=30/>=200), and My History suite');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
