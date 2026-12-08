#!/usr/bin/env node
/**
 * scripts/smoke-test.mjs
 *
 * Production / staging smoke verification for Tickvere.
 * Usage:
 *   node scripts/smoke-test.mjs https://tickvere.com
 */

import WebSocket from 'ws';

const rawBaseUrl = process.argv[2] || process.env.SMOKE_TEST_URL || 'https://tickvere.com';
const baseUrl = rawBaseUrl.replace(/\/+$/, '');

const results = [];

function record(name, passed, detail) {
  results.push({ name, passed, detail });
  const prefix = passed ? '[PASS]' : '[FAIL]';
  console.log(`${prefix} ${name}: ${detail}`);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function checkHtmlPage(name, path) {
  try {
    const res = await fetchWithTimeout(`${baseUrl}${path}`);
    const html = await res.text();
    const ok =
      res.status === 200 &&
      html.includes('<!doctype html') &&
      html.includes('<div id="root"') &&
      html.includes('<title>');
    record(name, ok, `HTTP ${res.status}, bytes=${html.length}`);
  } catch (err) {
    record(name, false, err?.message || String(err));
  }
}

async function checkHealthEndpoint() {
  try {
    const res = await fetchWithTimeout(`${baseUrl}/api/health`);
    const json = await res.json().catch(() => ({}));
    const ok = res.status === 200 && json?.ok === true && json?.supabase?.ok === true;
    record(
      '/api/health',
      ok,
      `HTTP ${res.status}, ok=${json?.ok}, supabase=${json?.supabase?.ok}, latencyMs=${json?.supabase?.latencyMs}`
    );
  } catch (err) {
    record('/api/health', false, err?.message || String(err));
  }
}

async function checkAdminUnauthorized() {
  try {
    const res = await fetchWithTimeout(`${baseUrl}/api/admin/health`);
    const ok = res.status === 401;
    record('/api/admin/health unauthenticated -> 401', ok, `HTTP ${res.status} (expected 401)`);
  } catch (err) {
    record('/api/admin/health unauthenticated -> 401', false, err?.message || String(err));
  }
}

async function checkManifest() {
  try {
    const res = await fetchWithTimeout(`${baseUrl}/manifest.webmanifest`);
    const manifest = await res.json().catch(() => null);
    const icons = Array.isArray(manifest?.icons) ? manifest.icons : [];
    const has192 = icons.some((i) => String(i.sizes || '').includes('192x192'));
    const has512 = icons.some((i) => String(i.sizes || '').includes('512x512'));
    const hasMaskable = icons.some((i) => String(i.purpose || '').includes('maskable'));
    const ok =
      res.status === 200 &&
      manifest &&
      manifest.name === 'Tickvere' &&
      manifest.short_name === 'Tickvere' &&
      manifest.display === 'standalone' &&
      has192 &&
      has512 &&
      hasMaskable;
    record(
      '/manifest.webmanifest',
      Boolean(ok),
      `HTTP ${res.status}, name=${manifest?.name}, icons=${icons.length} (192=${has192}, 512=${has512}, maskable=${hasMaskable})`
    );
  } catch (err) {
    record('/manifest.webmanifest', false, err?.message || String(err));
  }
}

async function checkLiveDerivTick() {
  const appId = (process.env.VITE_DERIV_APP_ID || process.env.DERIV_APP_ID || '1089').trim();
  const wsUrl = `wss://api.derivws.com/trading/v1/options/ws/public?app_id=${encodeURIComponent(appId)}`;

  const startedAt = Date.now();
  const res = await new Promise((resolve) => {
    let settled = false;
    let ws = null;
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws && ws.readyState === WebSocket.OPEN) ws.close();
        else if (ws) ws.terminate();
      } catch {
        // ignore
      }
      resolve({ ok, detail });
    };

    const timer = setTimeout(() => {
      finish(false, 'Timed out waiting 10s for Deriv live tick');
    }, 10000);

    try {
      ws = new WebSocket(wsUrl);
      ws.on('open', () => {
        ws.send(JSON.stringify({ ticks: 'frxEURUSD', subscribe: 1, req_id: 1 }));
      });
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.error) {
            finish(false, msg.error.message || 'Deriv error response');
            return;
          }
          const quote = Number(msg?.tick?.quote);
          if (Number.isFinite(quote) && quote > 0) {
            finish(true, `frxEURUSD quote=${quote} in ${Date.now() - startedAt}ms`);
          }
        } catch {
          // ignore
        }
      });
      ws.on('error', (err) => finish(false, err?.message || 'WebSocket error'));
      ws.on('close', () => finish(false, 'WebSocket closed before tick received'));
    } catch (err) {
      finish(false, err?.message || String(err));
    }
  });

  record('Deriv live tick (<10s)', res.ok, res.detail);
}

async function main() {
  console.log(`\nRunning Tickvere smoke test against ${baseUrl}\n${'='.repeat(60)}`);
  await checkHtmlPage('Home (/)', '/');
  await checkHtmlPage('Deep link (/?view=pricing)', '/?view=pricing');
  await checkHtmlPage('Results (/results)', '/results');
  await checkHealthEndpoint();
  await checkAdminUnauthorized();
  await checkManifest();
  await checkLiveDerivTick();

  const failed = results.filter((r) => !r.passed);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} checks passed.\n`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main();
