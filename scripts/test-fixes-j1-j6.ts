/**
 * scripts/test-fixes-j1-j6.ts
 * Regression suite verifying fixes J1 through J6:
 * - J1: Registration `requireEmailConfirmation`, duplicate-email generic response, AuthModal resend flow
 * - J2: Server-side `/api/auth/login` username/email login, LIKE escaping, rate limits, no email leak, Vercel <= 12 fn count
 * - J3: Referral bonus settings validation, migration `018_referral_bonus.sql` security, dynamic hiding in AuthModal
 * - J4: Private `user_result` RPC migration `019_my_trade_result.sql`, discrepancy note, strict separation from verified stats
 * - J5: Scoped per-user history, polling loop (retry & 20-attempt cap), guest/binary/MT5 status labels, live entry price & exit time
 * - J6: Admin Setup check boolean flags (`SITE_URL`, Turnstile, Cron, SMTP/Resend, Supabase service key)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createRegisterHandler,
  resolveEligibleReferralCode,
} from '../api/_routes/auth/register.ts';
import {
  createLoginHandler,
  escapeLikePattern,
} from '../api/_routes/auth/login.ts';
import { createAdminHealthHandler } from '../api/_routes/admin/health.ts';
import {
  computeMyHistorySummary,
  computeMyRecordedSummary,
  type UserSignalHistoryRow,
} from '../src/utils/performanceHistory.ts';
import {
  clearScopedSignalHistory,
  getSignalHistoryStorageKey,
  getSignalStatusLabel,
  mergeServerAndLocalHistory,
  readScopedSignalHistory,
  runSettlementPollingPass,
  writeScopedSignalHistory,
  type StorageLike,
} from '../src/utils/historyStore.ts';
import type { SignalHistoryItem } from '../src/types.ts';

function mockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

async function runTests() {
  let passed = 0;
  const check = async (label: string, fn: () => void | Promise<void>) => {
    await fn();
    passed++;
    console.log(`✓ ${label}`);
  };

  // =========================================================================
  // J1: Registration email confirmation & duplicate email parity
  // =========================================================================
  await check('J1: register returns requireEmailConfirmation=true when session is null and false when session exists', async () => {
    const baseDeps = {
      rateLimitFn: async () => ({ allowed: true, remaining: 4, retryAfter: 0 }),
      getIpCountFn: async () => ({ count: 0 }),
      bumpIpFn: async () => ({ count: 1 }),
      verifyTurnstileFn: async () => ({ success: true }),
      getIpFn: () => '1.2.3.4',
      sendWelcomeFn: async () => ({ ok: true }),
      getAdmin: () => ({
        from: () => ({
          select: () => ({
            in: async () => ({ data: [] }),
          }),
        }),
      }),
    };

    const handlerNoSession = createRegisterHandler({
      ...baseDeps,
      getAnon: () => ({
        auth: {
          signUp: async () => ({
            data: { user: { id: 'u1', identities: [{ id: 'i1' }] }, session: null },
            error: null,
          }),
        },
      }),
    });

    const req1 = {
      method: 'POST',
      body: { username: 'trader_one', email: 'one@example.com', password: 'Password123!' },
    };
    const res1 = mockRes();
    await handlerNoSession(req1, res1);
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.body.ok, true);
    assert.equal(res1.body.requireEmailConfirmation, true);

    const handlerWithSession = createRegisterHandler({
      ...baseDeps,
      getAnon: () => ({
        auth: {
          signUp: async () => ({
            data: {
              user: { id: 'u2', identities: [{ id: 'i2' }] },
              session: { access_token: 'tok', refresh_token: 'ref' },
            },
            error: null,
          }),
        },
      }),
    });
    const res2 = mockRes();
    await handlerWithSession(req1, res2);
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.body.requireEmailConfirmation, false);
  });

  await check('J1: duplicate email registration returns identical generic message and requireEmailConfirmation=true', async () => {
    const baseDeps = {
      rateLimitFn: async () => ({ allowed: true, remaining: 4, retryAfter: 0 }),
      getIpCountFn: async () => ({ count: 0 }),
      bumpIpFn: async () => ({ count: 1 }),
      verifyTurnstileFn: async () => ({ success: true }),
      getIpFn: () => '1.2.3.4',
      sendWelcomeFn: async () => ({ ok: true }),
      getAnon: () => ({
        auth: {
          signUp: async () => ({
            data: { user: { id: 'dup', identities: [] }, session: null },
            error: null,
          }),
        },
      }),
    };
    const handler = createRegisterHandler(baseDeps);
    const res = mockRes();
    await handler(
      {
        method: 'POST',
        body: { username: 'dup_user', email: 'dup@example.com', password: 'Password123!' },
      },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.requireEmailConfirmation, true);
    assert.match(res.body.message, /Spam\/Promotions/i);
  });

  await check('J1: AuthModal & supabaseClient implement confirmation screen, resend cooldown, and back-to-login', () => {
    const authModalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AuthModal.tsx'), 'utf8');
    const supaClientSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/supabaseClient.ts'), 'utf8');

    assert.ok(authModalSrc.includes('Check your email (also Spam/Promotions). Click the link, then log in.'));
    assert.ok(authModalSrc.includes('Resend confirmation email'));
    assert.ok(authModalSrc.includes('Back to log in'));
    assert.ok(authModalSrc.includes('resendCooldown'));
    assert.ok(supaClientSrc.includes('requireEmailConfirmation'));
    assert.ok(supaClientSrc.includes('resendConfirmationEmail'));
  });

  // =========================================================================
  // J2: Server-side username/email login route
  // =========================================================================
  await check('J2: escapeLikePattern escapes %, _, and backslash cleanly', () => {
    assert.equal(escapeLikePattern('john_doe%1\\a'), 'john\\_doe\\%1\\\\a');
  });

  await check('J2: login supports username & email, never leaks email, enforces identical errors, 403 unconfirmed, and 429 rate limit', async () => {
    let seenIlikePattern = '';
    const adminMock = {
      from: () => ({
        select: () => ({
          ilike: (_col: string, pattern: string) => {
            seenIlikePattern = pattern;
            return {
              limit: () => ({
                maybeSingle: async () =>
                  pattern === 'Alpha\\_User'
                    ? { data: { email: 'alpha@example.com' }, error: null }
                    : { data: null, error: null },
              }),
            };
          },
        }),
      }),
    };

    const anonMock = {
      auth: {
        signInWithPassword: async ({ email, password }: { email: string; password: string }) => {
          if (email === 'unconfirmed@example.com') {
            return { data: null, error: { message: 'Email not confirmed' } };
          }
          if (email === 'alpha@example.com' && password === 'CorrectPass99') {
            return {
              data: { session: { access_token: 'acc-1', refresh_token: 'ref-1' } },
              error: null,
            };
          }
          return { data: null, error: { message: 'Invalid login credentials' } };
        },
      },
    };

    const loginHandler = createLoginHandler({
      getAdmin: () => adminMock,
      getAnon: () => anonMock,
      rateLimitFn: async () => ({ allowed: true, remaining: 9, retryAfter: 0 }),
      getIpFn: () => '9.9.9.9',
    });

    // Successful username login with LIKE metacharacter `_`
    const resOk = mockRes();
    await loginHandler({ method: 'POST', body: { identity: 'Alpha_User', password: 'CorrectPass99' } }, resOk);
    assert.equal(seenIlikePattern, 'Alpha\\_User');
    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.ok, true);
    assert.equal(resOk.body.access_token, 'acc-1');
    assert.equal(resOk.body.refresh_token, 'ref-1');
    assert.equal('email' in resOk.body, false, 'Login response must never return email');

    // Unknown username vs wrong password give identical 401 message
    const resUnknown = mockRes();
    await loginHandler({ method: 'POST', body: { identity: 'Nobody_Here', password: 'Password123!' } }, resUnknown);
    const resWrongPw = mockRes();
    await loginHandler({ method: 'POST', body: { identity: 'alpha@example.com', password: 'WrongPassword' } }, resWrongPw);
    assert.equal(resUnknown.statusCode, 401);
    assert.equal(resWrongPw.statusCode, 401);
    assert.equal(resUnknown.body.error, resWrongPw.body.error);

    // Unconfirmed email returns 403 EMAIL_NOT_CONFIRMED
    const resUnconfirmed = mockRes();
    await loginHandler({ method: 'POST', body: { identity: 'unconfirmed@example.com', password: 'Password123!' } }, resUnconfirmed);
    assert.equal(resUnconfirmed.statusCode, 403);
    assert.equal(resUnconfirmed.body.code, 'EMAIL_NOT_CONFIRMED');

    // Rate limited returns 429
    const rlHandler = createLoginHandler({
      getAdmin: () => adminMock,
      getAnon: () => anonMock,
      rateLimitFn: async () => ({ allowed: false, remaining: 0, retryAfter: 120, error: 'Too many attempts' }),
      getIpFn: () => '9.9.9.9',
    });
    const resRl = mockRes();
    await rlHandler({ method: 'POST', body: { identity: 'Alpha_User', password: 'CorrectPass99' } }, resRl);
    assert.equal(resRl.statusCode, 429);
  });

  await check('J2: api/[...path].ts & vite.config.ts wire auth/login and Vercel deployable API functions stay <= 12 (strictly 2)', () => {
    const routerSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/[...path].ts'), 'utf8');
    const viteSrc = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    assert.ok(routerSrc.includes("'auth/login'"));
    assert.ok(viteSrc.includes("'/api/auth/login'"));

    const apiEntries = fs.readdirSync(path.resolve(process.cwd(), 'api'), { withFileTypes: true });
    let deployableCount = 0;
    for (const ent of apiEntries) {
      if (ent.name.startsWith('_')) continue;
      if (ent.isFile() && ent.name.endsWith('.ts')) deployableCount++;
      if (ent.isDirectory()) {
        const subFiles = fs.readdirSync(path.resolve(process.cwd(), 'api', ent.name));
        deployableCount += subFiles.filter((f) => !f.startsWith('_') && f.endsWith('.ts')).length;
      }
    }
    assert.ok(deployableCount <= 12 && deployableCount === 2, `Expected 2 deployable functions, found ${deployableCount}`);
  });

  // =========================================================================
  // J3: Server-authoritative referral bonus & AuthModal conditional input
  // =========================================================================
  await check('J3: resolveEligibleReferralCode ignores disabled/mismatched codes and caps extraCredits to 1..20 (default 5)', () => {
    assert.deepEqual(
      resolveEligibleReferralCode('VIP10', { enabled: false, referralCode: 'VIP10', extraCredits: 10 }),
      { code: null, extraCredits: 0 }
    );
    assert.deepEqual(
      resolveEligibleReferralCode('WRONG', { enabled: true, referralCode: 'VIP10', extraCredits: 10 }),
      { code: null, extraCredits: 0 }
    );
    assert.deepEqual(
      resolveEligibleReferralCode(' vip10 ', { enabled: true, referralCode: 'VIP10', extraCredits: 99 }),
      { code: 'VIP10', extraCredits: 20 }
    );
    assert.deepEqual(
      resolveEligibleReferralCode('BONUS', { enabled: true, referralCode: 'BONUS' }),
      { code: 'BONUS', extraCredits: 5 }
    );
  });

  await check('J3: registration only stores matched referral_code in signUp options.data & migration 018 locks down RPC', async () => {
    let capturedMeta: any = null;
    const handler = createRegisterHandler({
      rateLimitFn: async () => ({ allowed: true, remaining: 4, retryAfter: 0 }),
      getIpCountFn: async () => ({ count: 0 }),
      bumpIpFn: async () => ({ count: 1 }),
      verifyTurnstileFn: async () => ({ success: true }),
      getIpFn: () => '1.2.3.4',
      sendWelcomeFn: async () => ({ ok: true }),
      getAdmin: () => ({
        from: () => ({
          select: () => ({
            in: async () => ({
              data: [
                {
                  key: 'brokers_settings',
                  value: { referralBonus: { enabled: true, referralCode: 'FRIEND5', extraCredits: 5 } },
                },
              ],
            }),
          }),
        }),
      }),
      getAnon: () => ({
        auth: {
          signUp: async (args: any) => {
            capturedMeta = args?.options?.data;
            return { data: { user: { id: 'u', identities: [{ id: '1' }] }, session: null }, error: null };
          },
        },
      }),
    });

    const resWrong = mockRes();
    await handler(
      { method: 'POST', body: { username: 'ref_user1', email: 'r1@example.com', password: 'Password123!', referralCode: 'NOPE' } },
      resWrong
    );
    assert.equal(capturedMeta.referral_code, undefined);

    const resRight = mockRes();
    await handler(
      { method: 'POST', body: { username: 'ref_user2', email: 'r2@example.com', password: 'Password123!', referralCode: 'friend5' } },
      resRight
    );
    assert.equal(capturedMeta.referral_code, 'FRIEND5');

    const mig018 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/018_referral_bonus.sql'), 'utf8');
    assert.ok(mig018.includes('referral_code_used'));
    assert.ok(mig018.includes('idx_credit_ledger_referral_bonus_once'));
    assert.ok(mig018.includes('CREATE OR REPLACE FUNCTION public.claim_referral_bonus()'));
    assert.ok(mig018.includes('SECURITY DEFINER'));
    assert.ok(mig018.includes('REVOKE ALL ON FUNCTION public.claim_referral_bonus() FROM PUBLIC, anon'));
    assert.ok(mig018.includes('GRANT EXECUTE ON FUNCTION public.claim_referral_bonus() TO authenticated'));
  });

  // =========================================================================
  // J4: Private self-reported "My result" completely separate from verified stats
  // =========================================================================
  await check('J4: migration 019 adds user_result RPC, keeps direct UPDATE revoked, and summary math separates verified vs private', () => {
    const mig019 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/019_my_trade_result.sql'), 'utf8');
    assert.ok(mig019.includes('user_result'));
    assert.ok(mig019.includes("'WON', 'LOST', 'NOT_TAKEN'"));
    assert.ok(mig019.includes('CREATE OR REPLACE FUNCTION public.set_my_trade_result'));
    assert.ok(mig019.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.signals FROM PUBLIC, anon, authenticated'));
    assert.ok(mig019.includes('REVOKE ALL ON FUNCTION public.set_my_trade_result(UUID, TEXT) FROM PUBLIC, anon'));

    const mig015 = fs.readFileSync(path.resolve(process.cwd(), 'supabase/migrations/015_stage4c_signal_settlement.sql'), 'utf8');
    assert.equal(mig015.includes('user_result'), false, 'public_performance_stats must never reference user_result');

    const rows: UserSignalHistoryRow[] = [
      {
        id: 's1',
        asset: 'EUR/USD',
        timeframe: '1m',
        expiry: '1m',
        direction: 'CALL',
        profile: 'BINARY_QUICK',
        platform: 'Deriv',
        entry_price: 1.1,
        stop_loss: null,
        take_profit_1: null,
        strength: 'High',
        payout_pct: 85,
        expiry_epoch: 1000,
        created_at: '2026-01-01T00:00:00Z',
        settled_at: '2026-01-01T00:01:00Z',
        outcome: 'LOSS', // Server settled LOSS
        settlement_price: 1.099,
        r_multiple: -1,
        settled_reason: 'Expired below entry',
        integrity_flagged: false,
        integrity_reason: null,
        user_result: 'WON', // User marked WON privately
        user_result_at: '2026-01-01T00:02:00Z',
      },
      {
        id: 's2',
        asset: 'GBP/USD',
        timeframe: '5m',
        expiry: '5m',
        direction: 'PUT',
        profile: 'BINARY_QUICK',
        platform: 'Deriv',
        entry_price: 1.25,
        stop_loss: null,
        take_profit_1: null,
        strength: 'Medium',
        payout_pct: 85,
        expiry_epoch: 2000,
        created_at: '2026-01-01T01:00:00Z',
        settled_at: '2026-01-01T01:05:00Z',
        outcome: 'WIN',
        settlement_price: 1.249,
        r_multiple: 0.85,
        settled_reason: 'Expired below entry',
        integrity_flagged: false,
        integrity_reason: null,
        user_result: 'NOT_TAKEN',
        user_result_at: '2026-01-01T01:06:00Z',
      },
    ];

    const verified = computeMyHistorySummary(rows);
    const recorded = computeMyRecordedSummary(rows);

    // Verified stats reflect 1 server WIN and 1 server LOSS (50%), unaffected by user_result
    assert.equal(verified.wins, 1);
    assert.equal(verified.losses, 1);
    assert.equal(verified.winRatePct, 50);

    // Recorded stats reflect 1 user WON, 0 LOST, 1 NOT_TAKEN (100% self-reported)
    assert.equal(recorded.wonCount, 1);
    assert.equal(recorded.lostCount, 0);
    assert.equal(recorded.notTakenCount, 1);
    assert.equal(recorded.selfReportedWinRatePct, 100);

    const historyUi = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SignalHistory.tsx'), 'utf8');
    const myHistoryUi = fs.readFileSync(path.resolve(process.cwd(), 'src/components/MyHistoryPage.tsx'), 'utf8');
    assert.ok(historyUi.includes('Your own record (private, not verified)'));
    assert.ok(historyUi.includes('Your result differs from the market result (broker price/timing can differ)'));
    assert.ok(myHistoryUi.includes('Verified by market data'));
    assert.ok(myHistoryUi.includes('Your recorded results'));
  });

  // =========================================================================
  // J5: Scoped history, guest/binary/MT5 status labels & settlement polling loop
  // =========================================================================
  await check('J5: scoped history storage isolates users and clears cleanly on logout', () => {
    const store = createMemoryStorage();
    assert.equal(getSignalHistoryStorageKey(11), 'pulsetrade_signal_history:11');
    assert.equal(getSignalHistoryStorageKey(null), 'pulsetrade_signal_history:guest');

    const itemUser1: SignalHistoryItem = {
      id: 'local-1',
      serverSignalId: 'srv-1',
      asset: 'EUR/USD',
      platform: 'Deriv',
      platformProfile: 'BINARY_QUICK',
      timeframe: '1m',
      direction: 'CALL',
      entryPrice: 1.085,
      generatedAt: 1000,
      outcome: 'PENDING',
      sparkline: [],
    };
    const itemUser2: SignalHistoryItem = {
      ...itemUser1,
      id: 'local-2',
      serverSignalId: 'srv-2',
      asset: 'BTC/USD',
    };

    writeScopedSignalHistory([itemUser1], 11, store);
    writeScopedSignalHistory([itemUser2], 22, store);

    assert.equal(readScopedSignalHistory(11, store)[0].asset, 'EUR/USD');
    assert.equal(readScopedSignalHistory(22, store)[0].asset, 'BTC/USD');
    assert.equal(readScopedSignalHistory(null, store).length, 0);

    clearScopedSignalHistory(11, store);
    assert.equal(readScopedSignalHistory(11, store).length, 0);
    assert.equal(readScopedSignalHistory(22, store).length, 1);

    // Merging server rows replaces outcome with authoritative server row
    const merged = mergeServerAndLocalHistory(
      [
        {
          id: 'srv-2',
          asset: 'BTC/USD',
          timeframe: '1m',
          expiry: '1m',
          direction: 'CALL',
          profile: 'BINARY_QUICK',
          platform: 'Deriv',
          entry_price: 90000,
          stop_loss: null,
          take_profit_1: null,
          strength: 'High',
          payout_pct: 85,
          expiry_epoch: 1200,
          created_at: '2026-01-01T00:00:00Z',
          settled_at: '2026-01-01T00:01:00Z',
          outcome: 'WIN',
          settlement_price: 90100,
          r_multiple: 0.85,
          settled_reason: 'Won',
          integrity_flagged: false,
          integrity_reason: null,
          user_result: null,
          user_result_at: null,
        },
      ],
      [itemUser2]
    );
    assert.equal(merged[0].outcome, 'WIN');
    assert.equal(merged[0].settlementPrice, 90100);
  });

  await check('J5: status labels show guest notice, Running — ends HH:MM, Checking price…, and MT5 open copy', () => {
    const baseMs = new Date(2026, 0, 1, 12, 0, 0).getTime();
    const guestLabel = getSignalStatusLabel(
      { direction: 'CALL', outcome: 'PENDING', platformProfile: 'BINARY_QUICK', generatedAt: baseMs, expiry: '1m' },
      false,
      baseMs
    );
    assert.equal(guestLabel, 'Not recorded — sign in to verify');

    const runningLabel = getSignalStatusLabel(
      {
        direction: 'CALL',
        outcome: 'PENDING',
        platformProfile: 'BINARY_QUICK',
        generatedAt: baseMs,
        expiryEpoch: Math.floor((baseMs + 120_000) / 1000),
      },
      true,
      baseMs + 30_000
    );
    assert.equal(runningLabel, 'Running — ends 12:02');

    const checkingLabel = getSignalStatusLabel(
      {
        direction: 'CALL',
        outcome: 'PENDING',
        platformProfile: 'BINARY_QUICK',
        generatedAt: baseMs,
        expiryEpoch: Math.floor((baseMs + 60_000) / 1000),
      },
      true,
      baseMs + 70_000
    );
    assert.equal(checkingLabel, 'Checking price…');

    const mt5Label = getSignalStatusLabel(
      { direction: 'BUY', outcome: 'PENDING', platformProfile: 'MT5', timeframe: 'H1', generatedAt: baseMs },
      true,
      baseMs
    );
    assert.equal(mt5Label, 'Open — closes at TP1, SL, or after 48 h');
  });

  await check('J5: runSettlementPollingPass settles expired signals, stores price & timestamp, and caps attempts at 20', async () => {
    const nowMs = 1_770_000_200_000;
    const item: SignalHistoryItem = {
      id: 'sig-poll-1',
      serverSignalId: 'uuid-poll-1',
      asset: 'EUR/USD',
      platform: 'Deriv',
      platformProfile: 'BINARY_QUICK',
      timeframe: '1m',
      direction: 'CALL',
      entryPrice: 1.1,
      generatedAt: nowMs - 120_000,
      expiryEpoch: Math.floor((nowMs - 30_000) / 1000),
      outcome: 'PENDING',
      sparkline: [],
    };

    const attempts = new Map<string, number>();
    let callNum = 0;

    // Pass 1 returns PENDING -> stays PENDING and records attempt 1
    const pass1 = await runSettlementPollingPass({
      items: [item],
      attemptsBySignalId: attempts,
      nowMs,
      requestSettle: async (sid) => {
        callNum++;
        return {
          ok: true,
          results: [{ signalId: sid!, status: 'PENDING', outcome: null }],
        };
      },
    });
    assert.equal(callNum, 1);
    assert.equal(pass1.newlySettled.length, 0);
    assert.equal(pass1.items[0].outcome, 'PENDING');
    assert.equal(attempts.get('uuid-poll-1'), 1);

    // Pass 2 settles with WIN, settlementPrice & settledAt
    const pass2 = await runSettlementPollingPass({
      items: pass1.items,
      attemptsBySignalId: attempts,
      nowMs: nowMs + 60_000,
      requestSettle: async (sid) => {
        callNum++;
        return {
          ok: true,
          results: [
            {
              signalId: sid!,
              status: 'SETTLED',
              outcome: 'WIN',
              settlementPrice: 1.1012,
              settledAt: '2026-02-01T10:01:00.000Z',
              rMultiple: 0.85,
              integrityFlagged: false,
            },
          ],
        };
      },
    });
    assert.equal(callNum, 2);
    assert.equal(pass2.newlySettled.length, 1);
    assert.equal(pass2.items[0].outcome, 'WIN');
    assert.equal(pass2.items[0].settlementPrice, 1.1012);
    assert.equal(pass2.items[0].settledAt, '2026-02-01T10:01:00.000Z');

    // Pass 3 skips already settled item
    const pass3 = await runSettlementPollingPass({
      items: pass2.items,
      attemptsBySignalId: attempts,
      nowMs: nowMs + 120_000,
      requestSettle: async () => {
        callNum++;
        return { ok: true, results: [] };
      },
    });
    assert.equal(callNum, 2);
    assert.equal(pass3.polledIds.length, 0);

    // Exhaust 20-attempt cap on a permanently pending signal
    const stuckAttempts = new Map<string, number>();
    let stuckCalls = 0;
    let cur = [item];
    for (let i = 0; i < 25; i++) {
      const r = await runSettlementPollingPass({
        items: cur,
        attemptsBySignalId: stuckAttempts,
        nowMs,
        maxAttempts: 20,
        requestSettle: async (sid) => {
          stuckCalls++;
          return { ok: true, results: [{ signalId: sid!, status: 'PENDING', outcome: null }] };
        },
      });
      cur = r.items;
    }
    assert.equal(stuckCalls, 20);
  });

  // =========================================================================
  // J6: Admin Setup check booleans (no secret leakage)
  // =========================================================================
  await check('J6: /api/admin/health exposes boolean configFlags.siteUrl without raw env values, and AdminCenter renders Setup check', async () => {
    const prevSiteUrl = process.env.SITE_URL;
    const prevTurnstile = process.env.TURNSTILE_SECRET_KEY;
    process.env.SITE_URL = 'https://secret-check.example';
    process.env.TURNSTILE_SECRET_KEY = 'super-secret-turnstile-token-value';

    try {
      const healthHandler = createAdminHealthHandler({
        authFn: async () => ({
          userId: 1,
          authUserId: 'auth-admin-1',
          username: 'admin',
          role: 'ADMIN',
          isAdmin: true,
          isVip: true,
          credits: 100,
          email: 'admin@example.com',
        }),
        getAdmin: () => ({
          from: () => ({
            select: () => ({
              eq: () => ({ data: [], count: 0, error: null }),
              gt: () => ({ data: [], count: 0, error: null }),
              gte: () => ({ data: [], count: 0, error: null }),
              order: () => ({ limit: async () => ({ data: [], error: null }) }),
              limit: async () => ({ data: [{ id: 1 }], count: 0, error: null }),
            }),
          }),
        }),
        probeDeriv: async () => ({ ok: true, symbol: 'R_100', price: 1000, latencyMs: 12 }),
      });

      const res = mockRes();
      await healthHandler({ method: 'GET', headers: {} }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.configFlags.siteUrl, true);
      assert.equal(res.body.configFlags.turnstileSecret, true);
      const serialized = JSON.stringify(res.body);
      assert.equal(serialized.includes('super-secret-turnstile-token-value'), false);
      assert.equal(serialized.includes('https://secret-check.example'), false);

      const adminSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminCenter.tsx'), 'utf8');
      assert.ok(adminSrc.includes('Setup check'));
      assert.ok(adminSrc.includes('SITE_URL set'));
      assert.ok(adminSrc.includes('TURNSTILE_SECRET_KEY set'));
      assert.ok(adminSrc.includes('VITE_TURNSTILE_SITE_KEY present in build'));
      assert.ok(adminSrc.includes('CRON_SECRET set'));
      assert.ok(adminSrc.includes('SMTP/Resend set'));
      assert.ok(adminSrc.includes('Supabase service key set'));
    } finally {
      if (prevSiteUrl === undefined) delete process.env.SITE_URL;
      else process.env.SITE_URL = prevSiteUrl;
      if (prevTurnstile === undefined) delete process.env.TURNSTILE_SECRET_KEY;
      else process.env.TURNSTILE_SECRET_KEY = prevTurnstile;
    }
  });

  console.log(`\nPASSED: ${passed}/${passed} J1–J6 regression checks.`);
}

runTests().catch((err) => {
  console.error('J1–J6 test suite failed:', err);
  process.exit(1);
});
