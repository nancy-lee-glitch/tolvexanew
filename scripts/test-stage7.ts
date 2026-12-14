/**
 * scripts/test-stage7.ts
 * Stage 7 verification suite:
 * - VIP watchlist alert evaluator (price cross, condition GOOD / NOT_ADVISED, 30m HIGH-impact news)
 * - /api/health & /api/admin/health 401 / 403 gating & boolean-only config flags
 * - /api/alerts VIP-only enforcement & max 10-asset watchlist limit
 * - /api/push/subscribe HTTPS endpoint validation
 * - /api/cron/emails VIP reminder window selection (7d and 1d) & SMTP config parser
 * - /api/account/export & /api/account/delete strict DELETE confirmation + admin self-delete block
 * - Migration 016 SQL verification queries, SW push handlers, CSP, .env.example, smoke-test.mjs, CI, DEPLOY.md
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  evaluateWatchAlertRule,
  extractAssetCurrencies,
  type WatchAlertRule,
} from '../api/_lib/alertsEngine.ts';
import { getSmtpConfig, isSmtpConfigured } from '../api/_lib/email.ts';
import { createHealthHandler } from '../api/_routes/health.ts';
import { createAdminHealthHandler } from '../api/_routes/admin/health.ts';
import { createAlertsHandler } from '../api/_routes/alerts/index.ts';
import { createPushSubscribeHandler } from '../api/_routes/push/subscribe.ts';
import { pickVipReminderWindowDays } from '../api/_routes/cron/emails.ts';
import { createAccountExportHandler } from '../api/_routes/account/export.ts';
import { createAccountDeleteHandler } from '../api/_routes/account/delete.ts';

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

async function runTests() {
  let passed = 0;
  const check = async (label: string, fn: () => void | Promise<void>) => {
    await fn();
    passed++;
    console.log(`✓ ${label}`);
  };

  // 1. Asset currency extraction & Alert evaluator
  await check('extractAssetCurrencies parses Forex & Crypto symbols cleanly', () => {
    assert.deepEqual(extractAssetCurrencies('frxEURUSD'), ['EUR', 'USD']);
    assert.deepEqual(extractAssetCurrencies('cryBTCUSD'), ['BTC', 'USD']);
    assert.deepEqual(extractAssetCurrencies('GBP/JPY'), ['GBP', 'JPY']);
  });

  await check('evaluateWatchAlertRule detects price crossings respecting direction', () => {
    const baseRule: WatchAlertRule = {
      id: 'rule-1',
      user_id: 7,
      symbol: 'frxEURUSD',
      asset_name: 'EUR/USD',
      target_price: 1.09,
      cross_direction: 'ABOVE',
      last_price: 1.088,
      alert_on_conditions: false,
      last_condition: 'CAUTION',
      alert_on_news: false,
      last_news_event_key: null,
      is_active: true,
    };

    const up = evaluateWatchAlertRule({
      rule: baseRule,
      currentPrice: 1.091,
      currentCondition: 'CAUTION',
      events: [],
    });
    assert.equal(up.triggers.length, 1);
    assert.equal(up.triggers[0].eventType, 'PRICE_CROSS');

    // Cross down while ABOVE only should NOT fire
    const downIgnored = evaluateWatchAlertRule({
      rule: { ...baseRule, last_price: 1.092 },
      currentPrice: 1.089,
      currentCondition: 'CAUTION',
      events: [],
    });
    assert.equal(downIgnored.triggers.length, 0);

    // BOTH direction fires downward cross too
    const downBoth = evaluateWatchAlertRule({
      rule: { ...baseRule, cross_direction: 'BOTH', last_price: 1.092 },
      currentPrice: 1.089,
      currentCondition: 'CAUTION',
      events: [],
    });
    assert.equal(downBoth.triggers.length, 1);
    assert.equal(downBoth.triggers[0].eventType, 'PRICE_CROSS');
  });

  await check('evaluateWatchAlertRule detects condition changes to GOOD and NOT_ADVISED only', () => {
    const baseRule: WatchAlertRule = {
      id: 'rule-2',
      user_id: 7,
      symbol: 'frxEURUSD',
      asset_name: 'EUR/USD',
      target_price: null,
      cross_direction: 'BOTH',
      last_price: 1.09,
      alert_on_conditions: true,
      last_condition: 'CAUTION',
      alert_on_news: false,
      last_news_event_key: null,
      is_active: true,
    };

    const toGood = evaluateWatchAlertRule({
      rule: baseRule,
      currentPrice: 1.09,
      currentCondition: 'GOOD',
      events: [],
    });
    assert.equal(toGood.triggers.length, 1);
    assert.equal(toGood.triggers[0].eventType, 'CONDITION_GOOD');

    const toNotAdvised = evaluateWatchAlertRule({
      rule: { ...baseRule, last_condition: 'GOOD' },
      currentPrice: 1.09,
      currentCondition: 'NOT_ADVISED',
      events: [],
    });
    assert.equal(toNotAdvised.triggers.length, 1);
    assert.equal(toNotAdvised.triggers[0].eventType, 'CONDITION_NOT_ADVISED');

    // Transition to CAUTION should not spam
    const toCaution = evaluateWatchAlertRule({
      rule: { ...baseRule, last_condition: 'GOOD' },
      currentPrice: 1.09,
      currentCondition: 'CAUTION',
      events: [],
    });
    assert.equal(toCaution.triggers.length, 0);
  });

  await check('evaluateWatchAlertRule detects HIGH-impact event within 30m and deduplicates', () => {
    const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
    const rule: WatchAlertRule = {
      id: 'rule-3',
      user_id: 7,
      symbol: 'frxEURUSD',
      asset_name: 'EUR/USD',
      target_price: null,
      cross_direction: 'BOTH',
      last_price: 1.09,
      alert_on_conditions: false,
      last_condition: 'GOOD',
      alert_on_news: true,
      last_news_event_key: null,
      is_active: true,
    };

    const events = [
      {
        id: 'ev-1',
        currency: 'JPY',
        title: 'BOJ Rate Decision',
        impact: 'HIGH',
        event_time: new Date(nowMs + 10 * 60_000).toISOString(),
      },
      {
        id: 'ev-2',
        currency: 'USD',
        title: 'US CPI YoY',
        impact: 'HIGH',
        event_time: new Date(nowMs + 20 * 60_000).toISOString(),
      },
    ];

    const first = evaluateWatchAlertRule({
      rule,
      currentPrice: 1.09,
      currentCondition: 'GOOD',
      events,
      nowMs,
    });
    assert.equal(first.triggers.length, 1);
    assert.equal(first.triggers[0].eventType, 'HIGH_IMPACT_EVENT');
    assert.ok(first.nextNewsEventKey);

    // Same key should not re-trigger on next sweep
    const second = evaluateWatchAlertRule({
      rule: { ...rule, last_news_event_key: first.nextNewsEventKey },
      currentPrice: 1.09,
      currentCondition: 'GOOD',
      events,
      nowMs: nowMs + 60_000,
    });
    assert.equal(second.triggers.length, 0);
  });

  // 2. /api/health real DB check behavior
  await check('/api/health returns 200 when Supabase succeeds and 503 when DB check fails', async () => {
    const okHandler = createHealthHandler({
      checkDb: async () => ({ ok: true, latencyMs: 12 }),
    });
    const resOk = mockRes();
    await okHandler({ method: 'GET' }, resOk);
    assert.equal(resOk.statusCode, 200);
    assert.equal(resOk.body.ok, true);
    assert.equal(resOk.body.supabase.ok, true);

    const failHandler = createHealthHandler({
      checkDb: async () => ({ ok: false, latencyMs: 5, error: 'DB timeout' }),
    });
    const resFail = mockRes();
    await failHandler({ method: 'GET' }, resFail);
    assert.equal(resFail.statusCode, 503);
    assert.equal(resFail.body.ok, false);
  });

  // 3. /api/admin/health auth gating (401 unauthenticated, 403 non-admin, 200 admin)
  await check('/api/admin/health returns 401 unauthenticated, 403 non-admin, and boolean flags for admin', async () => {
    const unauthHandler = createAdminHealthHandler({
      authFn: async () => null,
    });
    const res401 = mockRes();
    await unauthHandler({ method: 'GET', headers: {} }, res401);
    assert.equal(res401.statusCode, 401);

    const nonAdminHandler = createAdminHealthHandler({
      authFn: async () => ({
        userId: 2,
        authUserId: 'uid-2',
        email: 'trader@test.com',
        username: 'trader',
        role: 'USER',
        isAdmin: false,
        isVip: false,
        credits: 5,
      }),
    });
    const res403 = mockRes();
    await nonAdminHandler({ method: 'GET', headers: {} }, res403);
    assert.equal(res403.statusCode, 403);

    const fakeSupabase = {
      from: (table: string) => ({
        select: (_cols: string, opts?: any) => {
          if (opts?.head) {
            const chain: any = {
              eq: () => chain,
              gte: () => chain,
              then: (resolve: any) => resolve({ count: table === 'users' ? 12 : 4, error: null }),
            };
            return chain;
          }
          return {
            order: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          };
        },
      }),
    };

    const okAdminHandler = createAdminHealthHandler({
      authFn: async () => ({
        userId: 1,
        authUserId: 'uid-1',
        email: 'admin@test.com',
        username: 'admin',
        role: 'ADMIN',
        isAdmin: true,
        isVip: true,
        credits: 100,
      }),
      probeDeriv: async () => ({ ok: true, symbol: 'frxEURUSD', quote: 1.09, latencyMs: 42, error: null }),
      getAdmin: () => fakeSupabase,
    });
    const res200 = mockRes();
    await okAdminHandler({ method: 'GET', headers: {} }, res200);
    assert.equal(res200.statusCode, 200);
    assert.equal(res200.body.ok, true);
    assert.equal(res200.body.deriv.ok, true);
    assert.equal(typeof res200.body.configFlags.nowpaymentsApiKey, 'boolean');
    assert.equal(typeof res200.body.configFlags.smtpConfigured, 'boolean');
    assert.equal(typeof res200.body.configFlags.vapidPush, 'boolean');
  });

  // 4. /api/alerts VIP requirement & 10-asset cap
  await check('/api/alerts enforces 403 for non-VIP and rejects adding an 11th distinct asset', async () => {
    const nonVipHandler = createAlertsHandler({
      authFn: async () => ({
        userId: 10,
        authUserId: 'u10',
        email: 'free@test.com',
        username: 'free',
        role: 'USER',
        isAdmin: false,
        isVip: false,
        credits: 5,
      }),
    });
    const r403 = mockRes();
    await nonVipHandler({ method: 'POST', body: { symbol: 'frxEURUSD', assetName: 'EUR/USD' } }, r403);
    assert.equal(r403.statusCode, 403);

    const existingTen = Array.from({ length: 10 }, (_, idx) => ({
      id: `id-${idx}`,
      symbol: `SYM${idx}`,
    }));
    const vipFullHandler = createAlertsHandler({
      authFn: async () => ({
        userId: 11,
        authUserId: 'u11',
        email: 'vip@test.com',
        username: 'vip',
        role: 'USER',
        isAdmin: false,
        isVip: true,
        credits: 5,
      }),
      getAdmin: () => ({
        from: () => ({
          select: () => ({
            eq: async () => ({ data: existingTen, error: null }),
          }),
        }),
      }),
    });
    const r11 = mockRes();
    await vipFullHandler(
      { method: 'POST', body: { symbol: 'frxXAUUSD', assetName: 'Gold' } },
      r11
    );
    assert.equal(r11.statusCode, 400);
    assert.ok(String(r11.body.error).includes('10'));
  });

  // 5. /api/push/subscribe HTTPS check
  await check('/api/push/subscribe rejects non-HTTPS push endpoints', async () => {
    const pushHandler = createPushSubscribeHandler({
      authFn: async () => ({
        userId: 12,
        authUserId: 'u12',
        email: 'u@test.com',
        username: 'u12',
        role: 'USER',
        isAdmin: false,
        isVip: true,
        credits: 5,
      }),
      getAdmin: () => ({}),
    });
    const rBad = mockRes();
    await pushHandler(
      {
        method: 'POST',
        body: {
          endpoint: 'http://insecure.example.com/sub',
          keys: { p256dh: 'abcdefghijkl', auth: 'mnopqrstuvwx' },
        },
      },
      rBad
    );
    assert.equal(rBad.statusCode, 400);
  });

  // 6. Email config & VIP expiring window check
  await check('SMTP config parser & pickVipReminderWindowDays handle 7d/1d thresholds', () => {
    assert.equal(isSmtpConfigured({}), false);
    assert.ok(
      getSmtpConfig({
        SMTP_HOST: 'smtp.supabase.co',
        SMTP_PORT: '587',
        SMTP_USER: 'postgres',
        SMTP_PASS: 'test-pass',
        SMTP_FROM: 'Tickvere <no-reply@tickvere.com>',
      })
    );
    const now = Date.UTC(2026, 6, 1, 12, 0, 0);
    assert.equal(pickVipReminderWindowDays(new Date(now + 7 * 86_400_000).toISOString(), now), 7);
    assert.equal(pickVipReminderWindowDays(new Date(now + 1 * 86_400_000).toISOString(), now), 1);
    assert.equal(pickVipReminderWindowDays(new Date(now + 15 * 86_400_000).toISOString(), now), null);
    assert.equal(pickVipReminderWindowDays(new Date(now - 60_000).toISOString(), now), null);
  });

  // 7. Data rights endpoints (/api/account/export & /api/account/delete)
  await check('/api/account/export returns user data bundle and blocks unauthenticated callers', async () => {
    const unauthExport = createAccountExportHandler({ authFn: async () => null });
    const r401 = mockRes();
    await unauthExport({ method: 'GET', query: {} }, r401);
    assert.equal(r401.statusCode, 401);

    const okExport = createAccountExportHandler({
      authFn: async () => ({
        userId: 55,
        authUserId: 'auth-55',
        email: 'trader@test.com',
        username: 'trader55',
        role: 'USER',
        isAdmin: false,
        isVip: false,
        credits: 10,
      }),
      rateLimitFn: async () => ({ allowed: true }),
      getAdmin: () => ({
        from: (table: string) => {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            order: () => chain,
            limit: () => Promise.resolve({ data: [{ table }], error: null }),
            maybeSingle: () =>
              Promise.resolve({ data: { id: 55, username: 'trader55' }, error: null }),
            then: (resolve: any) => resolve({ data: [{ table }], error: null }),
          };
          return chain;
        },
      }),
    });
    const r200 = mockRes();
    await okExport({ method: 'GET', query: {} }, r200);
    assert.equal(r200.statusCode, 200);
    assert.equal(r200.body.ok, true);
    assert.equal(r200.body.profile.id, 55);
    assert.ok(Array.isArray(r200.body.journal));
    assert.ok(Array.isArray(r200.body.ledger));
  });

  await check('/api/account/delete requires literal DELETE, blocks admins, and deletes user records cleanly', async () => {
    const deleteAdminHandler = createAccountDeleteHandler({
      authFn: async () => ({
        userId: 1,
        authUserId: 'auth-1',
        email: 'admin@test.com',
        username: 'admin',
        role: 'ADMIN',
        isAdmin: true,
        isVip: true,
        credits: 100,
      }),
    });
    const rAdmin403 = mockRes();
    await deleteAdminHandler({ method: 'POST', body: { confirmText: 'DELETE' } }, rAdmin403);
    assert.equal(rAdmin403.statusCode, 403);

    const deletedTables: string[] = [];
    let authDeletedId = '';
    const deleteUserHandler = createAccountDeleteHandler({
      authFn: async () => ({
        userId: 99,
        authUserId: 'auth-99',
        email: 'bye@test.com',
        username: 'bye',
        role: 'USER',
        isAdmin: false,
        isVip: false,
        credits: 3,
      }),
      getAdmin: () => ({
        from: (table: string) => ({
          delete: () => ({
            eq: async () => {
              deletedTables.push(table);
              return { error: null };
            },
          }),
        }),
        auth: {
          admin: {
            deleteUser: async (uid: string) => {
              authDeletedId = uid;
              return { error: null };
            },
          },
        },
      }),
    });

    const rBadConfirm = mockRes();
    await deleteUserHandler({ method: 'POST', body: { confirmText: 'remove' } }, rBadConfirm);
    assert.equal(rBadConfirm.statusCode, 400);

    const rDeleted = mockRes();
    await deleteUserHandler({ method: 'POST', body: { confirmText: 'DELETE' } }, rDeleted);
    assert.equal(rDeleted.statusCode, 200);
    assert.equal(rDeleted.body.deleted, true);
    assert.equal(authDeletedId, 'auth-99');
    assert.ok(deletedTables.includes('journal_entries'));
    assert.ok(deletedTables.includes('credit_ledger'));
    assert.ok(deletedTables.includes('alerts'));
    assert.ok(deletedTables.includes('users'));
  });

  // 8. Static launch-readiness artifacts check
  await check('Launch artifacts exist cleanly (migration 016, SW push, smoke test, CI, DEPLOY.md, .env.example)', () => {
    const root = process.cwd();
    const mig = fs.readFileSync(path.join(root, 'supabase/migrations/016_stage7_launch_readiness.sql'), 'utf8');
    assert.ok(mig.includes('ENABLE ROW LEVEL SECURITY'));
    assert.ok(mig.includes('VERIFICATION QUERIES'));

    const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
    assert.ok(sw.includes("addEventListener('push'"));
    assert.ok(sw.includes("addEventListener('notificationclick'"));

    const smoke = fs.readFileSync(path.join(root, 'scripts/smoke-test.mjs'), 'utf8');
    assert.ok(smoke.includes('/api/health') && smoke.includes('/api/admin/health'));

    const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
    assert.ok(ci.includes('npm run lint') && ci.includes('npm run build') && ci.includes('npm test'));

    const deployDoc = fs.readFileSync(path.join(root, 'docs/DEPLOY.md'), 'utf8');
    assert.ok(deployDoc.includes('SUPABASE_SERVICE_ROLE_KEY') && deployDoc.includes('Rollback'));

    const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
    assert.ok(envExample.includes('SENTRY_DSN') && envExample.includes('VAPID_PUBLIC_KEY') && envExample.includes('SMTP_HOST'));

    const vercel = fs.readFileSync(path.join(root, 'vercel.json'), 'utf8');
    const scheduledJobsPath = path.join(root, '.github/workflows/scheduled-jobs.yml');
    const scheduledJobs = fs.existsSync(scheduledJobsPath)
      ? fs.readFileSync(scheduledJobsPath, 'utf8')
      : '';
    assert.ok(
      (vercel.includes('/api/alerts/evaluate') || scheduledJobs.includes('/api/alerts/evaluate')) &&
        vercel.includes('/api/cron/emails')
    );
    assert.ok(vercel.includes('ingest.sentry.io'));
  });

  console.log(`\nStage 7 tests: ${passed} passed.\n`);
}

runTests().catch((err) => {
  console.error('Stage 7 test suite failed:', err);
  process.exit(1);
});
