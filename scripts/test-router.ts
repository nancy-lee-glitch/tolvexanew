import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import routerHandler, { ALIASES, ROUTES, resolveRouteKey } from '../api/router.ts';

function collectFiles(dir: string, relBase = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function mockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    headersSent: false,
    body: null as any,
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.headersSent = true;
      this.body = payload;
      return this;
    },
  };
  return res;
}

async function runTests() {
  const root = process.cwd();
  const apiDir = path.join(root, 'api');
  const routesDir = path.join(apiDir, '_routes');

  // 1. Deployable Vercel functions <= 12 (files under api/ with no _-prefixed segment)
  const allApiFiles = collectFiles(apiDir);
  const deployable = allApiFiles
    .filter((rel) => !rel.split('/').some((seg) => seg.startsWith('_')))
    .sort();
  assert.ok(
    deployable.length <= 12,
    `Deployable functions must be <= 12 for Vercel Hobby (found ${deployable.length}: ${deployable.join(', ')})`
  );
  assert.deepEqual(
    deployable,
    ['payments/ipn.ts', 'router.ts'],
    `Expected exact deployable functions [payments/ipn.ts, router.ts], got [${deployable.join(', ')}]`
  );
  console.log(`✓ Deployable functions count = ${deployable.length} (<= 12): ${deployable.join(', ')}`);

  // 2. Every non-IPN file in api/_routes is wired in ROUTES, and every ROUTES entry exists on disk
  const routeFiles = collectFiles(routesDir).sort();
  const nonIpnRouteFiles = routeFiles.filter((rel) => rel !== 'payments/ipn.ts');
  const expectedKeyFromFile = (rel: string) => {
    const noExt = rel.replace(/\.(ts|js)$/, '');
    return noExt === 'alerts/index' ? 'alerts' : noExt;
  };
  const routerSource = fs.readFileSync(path.join(apiDir, 'router.ts'), 'utf8');

  for (const rel of nonIpnRouteFiles) {
    const key = expectedKeyFromFile(rel);
    assert.ok(
      Object.prototype.hasOwnProperty.call(ROUTES, key),
      `Route file api/_routes/${rel} must be wired in ROUTES as "${key}"`
    );
  }

  for (const key of Object.keys(ROUTES)) {
    const match = routerSource.match(
      new RegExp(`['"]${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]\\s*:\\s*\\(\\)\\s*=>\\s*import\\(['"](\\./_routes/[^'"]+\\.js)['"]\\)`)
    );
    assert.ok(match, `ROUTES entry "${key}" must dynamically import from ./_routes/*.js`);
    const tsRel = match[1].replace(/^\.\//, '').replace(/\.js$/, '.ts');
    const diskPath = path.join(apiDir, tsRel);
    assert.ok(
      fs.existsSync(diskPath),
      `ROUTES["${key}"] target ${tsRel} must exist on disk`
    );
  }
  console.log(`✓ All ${Object.keys(ROUTES).length} ROUTES entries exist on disk and cover every non-IPN file in api/_routes`);

  // 3. payments/ipn is NOT served by the catch-all router and stays standalone
  assert.equal(
    Object.prototype.hasOwnProperty.call(ROUTES, 'payments/ipn'),
    false,
    'payments/ipn must NOT be in ROUTES'
  );
  const ipnResQuery = mockRes();
  await routerHandler({ method: 'POST', query: { path: ['payments', 'ipn'] } }, ipnResQuery);
  assert.equal(ipnResQuery.statusCode, 404);
  assert.deepEqual(ipnResQuery.body, { ok: false, error: 'Not found' });

  const ipnResUrl = mockRes();
  await routerHandler({ method: 'POST', url: '/api/payments/ipn', query: {} }, ipnResUrl);
  assert.equal(ipnResUrl.statusCode, 404);
  assert.deepEqual(ipnResUrl.body, { ok: false, error: 'Not found' });

  const standaloneIpnSrc = fs.readFileSync(path.join(apiDir, 'payments/ipn.ts'), 'utf8');
  assert.ok(standaloneIpnSrc.includes('../_routes/payments/ipn.js'));
  assert.ok(standaloneIpnSrc.includes('bodyParser: false'));
  console.log('✓ payments/ipn is excluded from router (returns 404) and remains a standalone raw-body function');

  // 4. Key resolution (query.path primary with %2F and array, req.url fallback, alias)
  assert.equal(resolveRouteKey({ url: '/api/auth/register?x=1' }), 'auth/register');
  assert.equal(
    resolveRouteKey({ url: '/api/auth/register?x=1', query: { path: 'health' } }),
    'health'
  );
  assert.equal(
    resolveRouteKey({ url: '/api/router?path=auth/register', query: { path: 'auth/register' } }),
    'auth/register'
  );
  assert.equal(resolveRouteKey({ query: { path: 'auth%2Fregister' } }), 'auth/register');
  assert.equal(resolveRouteKey({ query: { path: ['auth', 'register'] } }), 'auth/register');
  assert.equal(resolveRouteKey({ url: '/api/', query: { path: 'auth%2Fregister' } }), 'auth/register');
  assert.equal(resolveRouteKey({ query: { path: ['admin', 'users'] } }), 'admin/users');
  assert.equal(resolveRouteKey({ query: { path: 'signals/log' } }), 'signals/log');
  assert.equal(resolveRouteKey({ url: '/api/health?check=1' }), 'health');
  assert.equal(resolveRouteKey({ query: { path: 'alerts' } }), 'alerts');
  assert.equal(ALIASES.settings, 'admin/settings');
  assert.equal(resolveRouteKey({ query: { path: 'settings' } }), 'admin/settings');
  assert.equal(resolveRouteKey({ url: '/api/settings' }), 'admin/settings');
  console.log('✓ resolveRouteKey handles query.path primary (%2F/array), req.url fallback, and settings -> admin/settings alias');

  // 5. Unknown keys, .., backslash, null byte, __proto__, constructor, toString return 404 safely
  for (const badReq of [
    { query: { path: '__proto__' } },
    { query: { path: ['__proto__'] } },
    { url: '/api/__proto__' },
    { query: { path: 'constructor' } },
    { query: { path: 'toString' } },
    { url: '/api/nonexistent/route' },
    { url: '/api/../etc' },
    { url: '/api/../etc', query: { path: 'health' } },
    { url: '/api/../_lib/auth' },
    { url: '/api/%2e%2e/etc' },
    { url: '/api/auth\\register' },
    { url: '/api/auth%5cregister' },
    { url: '/api/auth%00register' },
    { query: { path: 'auth\\register' } },
    { query: { path: 'auth%00register' } },
    { query: {} },
  ]) {
    const r = mockRes();
    await routerHandler({ method: 'GET', ...badReq }, r);
    assert.equal(r.statusCode, 404, `Expected 404 for ${JSON.stringify(badReq)}, got ${r.statusCode}`);
    assert.deepEqual(r.body, { ok: false, error: 'Not found' });
  }
  console.log('✓ Unknown, .., backslash, null byte, __proto__, constructor, and toString return 404');

  // 6. admin/users refuses anonymous callers (401/403)
  const adminAnonRes = mockRes();
  await routerHandler(
    { method: 'GET', query: { path: ['admin', 'users'] }, headers: {} },
    adminAnonRes
  );
  assert.ok(
    adminAnonRes.statusCode === 401 || adminAnonRes.statusCode === 403,
    `Anonymous GET /api/admin/users via router must return 401/403 (got ${adminAnonRes.statusCode})`
  );
  console.log(`✓ Anonymous /api/admin/users via router cleanly rejected with HTTP ${adminAnonRes.statusCode}`);

  console.log('\nRouter tests: all checks passed.\n');
}

runTests().catch((err) => {
  console.error('Router test suite failed:', err);
  process.exit(1);
});
