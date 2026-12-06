import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeNowPaymentsHmac,
  processCreatePayment,
  processIpnWebhook,
  sortObjectKeysRecursive,
  verifyNowPaymentsSignature,
  type NewPaymentOrder,
  type PackageRow,
  type PaymentCreateStore,
  type PaymentEventInsert,
  type PaymentIpnStore,
  type StoredPaymentOrder,
} from '../api/_lib/payments.ts';

const TEST_IPN_SECRET = 'test_ipn_secret_stage5a_987654321';
const TEST_API_KEY = 'TEST-API-KEY-STAGE5A-DO-NOT-USE';

function independentSign(payload: Record<string, unknown>, secret: string): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      return Object.keys(obj)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = sort(obj[k]);
          return acc;
        }, {});
    }
    return v;
  };
  const canonical = JSON.stringify(sort(payload));
  return crypto.createHmac('sha512', secret).update(canonical, 'utf8').digest('hex').toLowerCase();
}

function createInMemoryHarness() {
  const packages: PackageRow[] = [
    {
      id: 2,
      name: 'Popular Pack',
      type: 'CREDITS',
      credits_amount: 25,
      bonus_credits: 5,
      price_usd: 10.0,
      duration_days: null,
      is_active: true,
    },
    {
      id: 5,
      name: 'VIP Pass',
      type: 'VIP_30_DAY',
      credits_amount: 9999,
      bonus_credits: 0,
      price_usd: 49.0,
      duration_days: 30,
      is_active: true,
    },
  ];

  const user = {
    id: 42,
    credits: 10,
    is_vip: false,
    vip_expires_at: null as string | null,
  };

  const orders = new Map<string, StoredPaymentOrder>();
  const events: PaymentEventInsert[] = [];
  const ledger: Array<{ user_id: number; delta: number; ref_id: string; balance_after: number }> = [];
  let fulfillCalls = 0;

  const createStore: PaymentCreateStore = {
    async getPackageById(packageId) {
      return packages.find((p) => p.id === packageId) || null;
    },
    async insertPaymentOrder(order: NewPaymentOrder) {
      orders.set(order.payment_id, {
        id: crypto.randomUUID(),
        ...order,
        processed_at: null,
      });
    },
  };

  const ipnStore: PaymentIpnStore = {
    async insertPaymentEvent(evt) {
      events.push(evt);
    },
    async findPaymentOrder(paymentId) {
      return orders.get(paymentId) || null;
    },
    async updatePaymentOrderStatus(paymentId, status) {
      const existing = orders.get(paymentId);
      if (existing && !existing.processed_at) {
        existing.status = status;
      }
    },
    async fulfillOrder(paymentId) {
      fulfillCalls += 1;
      const existing = orders.get(paymentId);
      if (!existing) return { ok: false, error: 'Payment order not found.' };
      if (existing.processed_at) return { ok: true, already_processed: true };

      const pkg = packages.find((p) => p.id === existing.package_id);
      if (!pkg) return { ok: false, error: 'Package not found.' };

      if (pkg.type === 'VIP_30_DAY') {
        const nowMs = Date.now();
        const currMs = user.vip_expires_at ? Date.parse(user.vip_expires_at) : 0;
        const baseMs = Math.max(nowMs, currMs);
        user.is_vip = true;
        user.vip_expires_at = new Date(
          baseMs + (pkg.duration_days || 30) * 86_400_000
        ).toISOString();
      } else {
        const add = pkg.credits_amount + pkg.bonus_credits;
        user.credits += add;
        ledger.push({
          user_id: user.id,
          delta: add,
          ref_id: paymentId,
          balance_after: user.credits,
        });
      }

      existing.status = 'finished';
      existing.processed_at = new Date().toISOString();
      return { ok: true, already_processed: false };
    },
  };

  return {
    user,
    orders,
    events,
    ledger,
    createStore,
    ipnStore,
    getFulfillCalls: () => fulfillCalls,
  };
}

async function run() {
  // 1. Recursive sort + HMAC-SHA512 signature verification against independent implementation
  const nestedPayload = {
    z_key: 'last',
    a_key: {
      d: 4,
      b: [{ y: 2, x: 1 }],
      a: 'first',
    },
    payment_id: '55112233',
    payment_status: 'finished',
  };
  const reorderedSamePayload = {
    payment_status: 'finished',
    payment_id: '55112233',
    a_key: {
      a: 'first',
      b: [{ x: 1, y: 2 }],
      d: 4,
    },
    z_key: 'last',
  };

  const sortedA = JSON.stringify(sortObjectKeysRecursive(nestedPayload));
  const sortedB = JSON.stringify(sortObjectKeysRecursive(reorderedSamePayload));
  assert.equal(sortedA, sortedB, 'Recursive key sort must canonicalize nested objects');

  const expectedSig = independentSign(nestedPayload, TEST_IPN_SECRET);
  assert.equal(computeNowPaymentsHmac(nestedPayload, TEST_IPN_SECRET), expectedSig);

  const okSig = verifyNowPaymentsSignature(
    JSON.stringify(reorderedSamePayload),
    expectedSig,
    TEST_IPN_SECRET
  );
  assert.equal(okSig.valid, true, 'Valid reordered JSON payload signature must verify');

  const badSecret = verifyNowPaymentsSignature(
    JSON.stringify(reorderedSamePayload),
    expectedSig,
    'wrong_secret'
  );
  assert.equal(badSecret.valid, false, 'Wrong IPN secret must fail');

  const shortSig = verifyNowPaymentsSignature(
    JSON.stringify(reorderedSamePayload),
    'deadbeef',
    TEST_IPN_SECRET
  );
  assert.equal(shortSig.valid, false, 'Malformed short signature must fail cleanly');

  const emptySig = verifyNowPaymentsSignature(
    JSON.stringify(reorderedSamePayload),
    undefined,
    TEST_IPN_SECRET
  );
  assert.equal(emptySig.valid, false, 'Missing signature header must fail cleanly');

  // 2. Client-sent amount ignored in /create + secret safety
  const harness = createInMemoryHarness();
  let capturedUpstreamBody: Record<string, unknown> | null = null;

  const mockFetch: typeof fetch = async (_url, init) => {
    capturedUpstreamBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        payment_id: 99887766,
        payment_status: 'waiting',
        pay_address: 'TTestAddress123',
        pay_amount: 10.02,
        pay_currency: 'usdttrc20',
        expiration_estimate_date: '2026-12-31T00:00:00.000Z',
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const createRes = await processCreatePayment({
    userId: 42,
    body: {
      packageId: 2,
      payCurrency: 'usdttrc20',
      priceAmount: 0.01,
      price_amount: 0.01,
      amount: 0.01,
      orderId: 'SPOOFED_ORDER_ID',
    },
    store: harness.createStore,
    nowEnv: {
      apiKey: TEST_API_KEY,
      ipnSecret: TEST_IPN_SECRET,
      isSandbox: false,
      baseUrl: 'https://api.nowpayments.io/v1',
      siteUrl: 'https://tickvere.com',
    },
    ipnCallbackUrl: 'https://tickvere.com/api/payments/ipn',
    fetchImpl: mockFetch,
  });

  assert.equal(createRes.statusCode, 201);
  assert.equal(createRes.body.ok, true);
  assert.equal(createRes.body.paymentId, '99887766');
  assert.equal(createRes.body.priceAmount, 10.0, 'Must use DB package price ($10), not client $0.01');
  assert.notEqual(capturedUpstreamBody, null);
  assert.equal(capturedUpstreamBody!.price_amount, 10.0, 'Upstream body must ignore client amount');
  assert.notEqual(capturedUpstreamBody!.order_id, 'SPOOFED_ORDER_ID');
  assert.equal(harness.orders.get('99887766')?.price_amount, 10.0);
  assert.equal(
    JSON.stringify(createRes.body).includes(TEST_API_KEY),
    false,
    'API key must never leak in response'
  );

  // 3. Invalid IPN signature rejects 401 and records event without altering order
  const invalidIpn = await processIpnWebhook({
    rawBody: JSON.stringify({
      payment_id: '99887766',
      payment_status: 'finished',
      price_amount: 10.0,
      price_currency: 'usd',
    }),
    signatureHeader: '0'.repeat(128),
    ipnSecret: TEST_IPN_SECRET,
    store: harness.ipnStore,
  });
  assert.equal(invalidIpn.statusCode, 401);
  assert.equal(harness.getFulfillCalls(), 0);
  assert.equal(harness.events[harness.events.length - 1]?.signature_valid, false);

  // 4. Amount tampering in signed IPN is ignored and never fulfills
  const tamperedAmountPayload = {
    payment_id: '99887766',
    payment_status: 'finished',
    price_amount: 0.5,
    price_currency: 'usd',
  };
  const tamperedRes = await processIpnWebhook({
    rawBody: JSON.stringify(tamperedAmountPayload),
    signatureHeader: independentSign(tamperedAmountPayload, TEST_IPN_SECRET),
    ipnSecret: TEST_IPN_SECRET,
    store: harness.ipnStore,
  });
  assert.equal(tamperedRes.statusCode, 200);
  assert.equal(tamperedRes.body.ignored, 'amount_or_currency_mismatch');
  assert.equal(harness.getFulfillCalls(), 0);
  assert.equal(harness.user.credits, 10);

  // 5. Currency tampering in signed IPN is ignored
  const tamperedCcyPayload = {
    payment_id: '99887766',
    payment_status: 'finished',
    price_amount: 10.0,
    price_currency: 'rub',
  };
  const tamperedCcyRes = await processIpnWebhook({
    rawBody: JSON.stringify(tamperedCcyPayload),
    signatureHeader: independentSign(tamperedCcyPayload, TEST_IPN_SECRET),
    ipnSecret: TEST_IPN_SECRET,
    store: harness.ipnStore,
  });
  assert.equal(tamperedCcyRes.statusCode, 200);
  assert.equal(tamperedCcyRes.body.ignored, 'amount_or_currency_mismatch');
  assert.equal(harness.getFulfillCalls(), 0);

  // 6. Unknown payment_id returns 200 ignored and never fulfills
  const unknownPayload = {
    payment_id: 'does_not_exist_123',
    payment_status: 'finished',
    price_amount: 10.0,
    price_currency: 'usd',
  };
  const unknownRes = await processIpnWebhook({
    rawBody: JSON.stringify(unknownPayload),
    signatureHeader: independentSign(unknownPayload, TEST_IPN_SECRET),
    ipnSecret: TEST_IPN_SECRET,
    store: harness.ipnStore,
  });
  assert.equal(unknownRes.statusCode, 200);
  assert.equal(unknownRes.body.ignored, 'unknown_payment_id');
  assert.equal(harness.getFulfillCalls(), 0);

  // 7. Intermediate statuses ('confirming', 'confirmed', 'sending') do NOT call fulfill_order
  for (const intermediateStatus of ['confirming', 'confirmed', 'sending']) {
    const midPayload = {
      payment_id: '99887766',
      payment_status: intermediateStatus,
      price_amount: 10.0,
      price_currency: 'usd',
    };
    const midRes = await processIpnWebhook({
      rawBody: JSON.stringify(midPayload),
      signatureHeader: independentSign(midPayload, TEST_IPN_SECRET),
      ipnSecret: TEST_IPN_SECRET,
      store: harness.ipnStore,
    });
    assert.equal(midRes.statusCode, 200);
    assert.equal(midRes.body.status, intermediateStatus);
    assert.equal(harness.getFulfillCalls(), 0, `${intermediateStatus} must not trigger fulfillment`);
    assert.equal(harness.user.credits, 10);
  }

  // 8. 'partially_paid' flags manual review and does NOT grant credits
  const partialPayload = {
    payment_id: '99887766',
    payment_status: 'partially_paid',
    price_amount: 10.0,
    price_currency: 'usd',
  };
  const partialRes = await processIpnWebhook({
    rawBody: JSON.stringify(partialPayload),
    signatureHeader: independentSign(partialPayload, TEST_IPN_SECRET),
    ipnSecret: TEST_IPN_SECRET,
    store: harness.ipnStore,
  });
  assert.equal(partialRes.statusCode, 200);
  assert.equal(partialRes.body.manualReviewRequired, true);
  assert.equal(harness.orders.get('99887766')?.status, 'partially_paid');
  assert.equal(harness.getFulfillCalls(), 0);
  assert.equal(harness.user.credits, 10);

  // 9. 'finished' IPN grants credits once; replay does NOT double-credit
  const finishedPayload = {
    payment_id: '99887766',
    payment_status: 'finished',
    price_amount: 10.0,
    price_currency: 'usd',
  };
  const finishedSig = independentSign(finishedPayload, TEST_IPN_SECRET);

  const firstFinish = await processIpnWebhook({
    rawBody: JSON.stringify(finishedPayload),
    signatureHeader: finishedSig,
    ipnSecret: TEST_IPN_SECRET,
    store: harness.ipnStore,
  });
  assert.equal(firstFinish.statusCode, 200);
  assert.equal(firstFinish.body.status, 'finished');
  assert.equal(harness.user.credits, 40, 'User started with 10 + (25 + 5 bonus) = 40');
  assert.equal(harness.ledger.length, 1);
  assert.equal(harness.ledger[0].balance_after, 40);
  assert.equal(harness.getFulfillCalls(), 1);

  const replayFinish = await processIpnWebhook({
    rawBody: JSON.stringify(finishedPayload),
    signatureHeader: finishedSig,
    ipnSecret: TEST_IPN_SECRET,
    store: harness.ipnStore,
  });
  assert.equal(replayFinish.statusCode, 200);
  assert.equal(replayFinish.body.alreadyProcessed, true);
  assert.equal(harness.user.credits, 40, 'Replayed IPN must NOT double-credit');
  assert.equal(harness.ledger.length, 1, 'Replayed IPN must NOT write duplicate ledger entry');
  assert.equal(harness.getFulfillCalls(), 1, 'Processed order must skip repeat fulfill_order calls');

  // 10. Failed / expired / refunded IPNs do NOT fulfill
  await harness.createStore.insertPaymentOrder({
    payment_id: 'fail_order_1',
    user_id: 42,
    order_id: 'TK_5_fail',
    package_id: 5,
    package_type: 'VIP_30_DAY',
    price_amount: 49.0,
    price_currency: 'USD',
    pay_address: 'TTestFail',
    pay_amount: 49,
    pay_currency: 'usdttrc20',
    status: 'waiting',
  });
  for (const terminalErr of ['failed', 'expired', 'refunded']) {
    const errPayload = {
      payment_id: 'fail_order_1',
      payment_status: terminalErr,
      price_amount: 49.0,
      price_currency: 'usd',
    };
    const errRes = await processIpnWebhook({
      rawBody: JSON.stringify(errPayload),
      signatureHeader: independentSign(errPayload, TEST_IPN_SECRET),
      ipnSecret: TEST_IPN_SECRET,
      store: harness.ipnStore,
    });
    assert.equal(errRes.statusCode, 200);
    assert.equal(harness.orders.get('fail_order_1')?.status, terminalErr);
    assert.equal(harness.user.is_vip, false);
  }

  // 11. Client bundle & source safety scan: zero server payment secrets referenced in src/
  const srcRoot = path.resolve(process.cwd(), 'src');
  const forbidden = ['NOWPAYMENTS_API_KEY', 'NOWPAYMENTS_IPN_SECRET', 'nowpayments_config'];
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const filePath of walk(srcRoot)) {
    const rel = path.relative(process.cwd(), filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    // AdminCenter only mentions env var names inside human checklist documentation text — never reads process.env or writes secrets
    if (rel === 'src/components/AdminCenter.tsx') {
      assert.equal(content.includes('nowpayments_config'), false);
      assert.equal(content.includes('process.env.NOWPAYMENTS'), false);
    } else {
      for (const token of forbidden) {
        assert.equal(content.includes(token), false, `${rel} must not contain ${token}`);
      }
    }
  }

  const distRoot = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distRoot)) {
    for (const filePath of walk(distRoot)) {
      const rel = path.relative(process.cwd(), filePath);
      const content = fs.readFileSync(filePath, 'utf8');
      assert.equal(content.includes('nowpayments_config'), false, `${rel} must not contain nowpayments_config`);
      assert.equal(content.includes('process.env.NOWPAYMENTS'), false, `${rel} must not contain process.env.NOWPAYMENTS`);
    }
  }

  console.log('✓ scripts/test-payments.ts passed all 11 Stage 5A assertions.');
}

run().catch((err) => {
  console.error('❌ Payment test failed:', err);
  process.exit(1);
});
