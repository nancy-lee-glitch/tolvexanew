# Tickvere Deployment & Launch Runbook (`docs/DEPLOY.md`)

This guide documents all environment variable **names**, Preview vs. Production key isolation, database migrations, cron setup, pre-launch security checks, smoke testing, and rollback steps for deploying **Tickvere** (`https://tickvere.com`) on Vercel + Supabase.

> **Security rule:** Never place server secrets in browser code or `VITE_*` variables. Client bundles (`dist/`) must only contain public URLs/keys (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_TURNSTILE_SITE_KEY`, `VITE_DERIV_APP_ID`, `VITE_SENTRY_DSN`, `VITE_VAPID_PUBLIC_KEY`).

---

## 1. Environment Variable Names

### Client-Side (`VITE_*` — Exposed in Browser Bundle)
Set these in Vercel for both **Preview** and **Production**:
- `VITE_SUPABASE_URL` — Supabase project HTTPS URL.
- `VITE_SUPABASE_ANON_KEY` — Supabase public `anon` JWT key (RLS-protected).
- `VITE_TURNSTILE_SITE_KEY` — Cloudflare Turnstile widget site key.
- `VITE_DERIV_APP_ID` — Deriv registered Application ID (`developers.deriv.com`).
- `VITE_SENTRY_DSN` — Sentry browser DSN (public ingest key).
- `VITE_VAPID_PUBLIC_KEY` — Web Push VAPID public key (must match `VAPID_PUBLIC_KEY`).

### Server-Side Only (`/api/*` Serverless Functions — Never Exposed to Browser)
Configure strictly in Vercel **Environment Variables** (unchecked for `VITE_` prefix):
- `SUPABASE_URL` — Supabase project HTTPS URL.
- `SUPABASE_ANON_KEY` — Supabase public `anon` key.
- `SUPABASE_SERVICE_ROLE_KEY` — **Sensitive.** Full-access service role key for server routes (`/api/admin/*`, `/api/signals/settle`, `/api/payments/ipn`, `/api/account/delete`).
- `TURNSTILE_SECRET_KEY` — **Sensitive.** Server-side Turnstile verification secret.
- `NOWPAYMENTS_API_KEY` — **Sensitive.** NOWPayments invoice & status API key.
- `NOWPAYMENTS_IPN_SECRET` — **Sensitive.** HMAC-SHA512 webhook verification secret.
- `NOWPAYMENTS_SANDBOX` — `'true'` in Preview/Staging, `'false'` in Production.
- `SITE_URL` — Canonical origin (`https://tickvere.com` in Production, preview URL in Staging).
- `CRON_SECRET` — **Sensitive.** High-entropy bearer token required by `/api/history/refresh`, `/api/signals/settle`, `/api/alerts/evaluate`, and `/api/cron/emails`.
- `SENTRY_DSN` — Server-side Sentry DSN.
- `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` — Optional CI source map upload credentials (Vite uses `build.sourcemap = 'hidden'` so source maps are never linked publicly in `dist/`).
- `VAPID_PUBLIC_KEY` — Web Push VAPID public key.
- `VAPID_PRIVATE_KEY` — **Sensitive.** Web Push VAPID private key (`npx web-push generate-vapid-keys`).
- `VAPID_SUBJECT` — Contact URI (e.g. `mailto:support@tickvere.com`).
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — Supabase SMTP provider credentials for transactional emails (welcome, payment received, VIP expiring 7d/1d).

---

## 2. Preview vs. Production Key Separation

Always use **separate** Supabase projects, payment sandbox keys, and bot keys between Vercel **Preview** and **Production**:

| Service | Vercel Preview / Staging | Vercel Production |
| --- | --- | --- |
| Supabase | Dedicated staging project (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) | Production project |
| NOWPayments | Sandbox dashboard keys + `NOWPAYMENTS_SANDBOX="true"` | Live keys + `NOWPAYMENTS_SANDBOX="false"` |
| Cloudflare Turnstile | Test site key/secret or staging hostname | Production domain `tickvere.com` |
| Sentry | Distinct environment (`preview`) | Distinct environment (`production`) |
| `SITE_URL` | Staging URL | `https://tickvere.com` |
| Web Push VAPID | Staging key pair | Production key pair |

---

## 3. Database Migrations (Idempotent)

Apply all SQL files under `supabase/migrations/` in numerical order (`001` through `016_stage7_launch_readiness.sql`) via Supabase SQL Editor or `supabase db push`.

Before launching, run the verification query block at the bottom of `supabase/migrations/016_stage7_launch_readiness.sql` to confirm:
1. RLS is `TRUE` on `alerts`, `alert_events`, `push_subscriptions`, `cron_runs`, `error_events`, `email_logs`, `journal_entries`, `payment_orders`, `direct_orders`, `signals`, and `users`.
2. `enforce_alerts_vip_and_limit()` trigger is active on `public.alerts`.

---

## 4. Vercel Cron Schedules (`vercel.json`)

`vercel.json` defines:
- `/api/alerts/evaluate` (`*/5 * * * *`) — Evaluates VIP watchlist price crossings, condition shifts, and 30-minute high-impact events every 5 minutes (also automatically triggered by logged-in VIP users on app open if running on Vercel Hobby).
- `/api/signals/settle` (`*/15 * * * *`) — Sweeps unsettled actionable signals against Deriv ticks/M5 candles every 15 minutes.
- `/api/cron/emails` (`0 9 * * *`) — Sends idempotent 7-day and 1-day VIP expiry reminder emails via configured SMTP.
- `/api/history/refresh?symbol=...&tf=ALL` (`02:00–02:57 UTC`) — Daily candle cache refresh for 20 core assets.

> **Vercel Plan Note:** Vercel Hobby plans limit cron frequency to daily and limit cron count per deployment. On Hobby, change `*/5` and `*/15` schedules to daily or trigger those URLs from an external scheduler passing `Authorization: Bearer <CRON_SECRET>`, and trim extra asset refresh crons.

---

## 5. Pre-Launch Verification & Smoke Test

1. **Automated Security Verification (Staging / Non-Prod DB):**
   ```bash
   API_BASE_URL="https://staging.tickvere.com" npm run verify:security
   ```
   Confirms RLS policies on `users`, `signals`, `journal_entries`, `alerts`, `alert_events`, `push_subscriptions`, `payment_orders`, `cron_runs`, `401` on `/api/admin/health` without auth, strict CSP headers, and zero leaked secrets in `dist/`.

2. **Live Smoke Test (After Production Deploy):**
   ```bash
   node scripts/smoke-test.mjs https://tickvere.com
   ```
   Verifies `/`, deep links, `/results`, `/api/health` (`supabase.ok === true`), `/api/admin/health` returns `401`, `/manifest.webmanifest` validity, and live Deriv WebSocket tick arrival within 10 seconds.

3. **Admin Health Check:**
   Sign in as an `ADMIN` user, open **Admin -> System Health**, and confirm Deriv tick status, Supabase DB latency, all required `SET` env booleans, and zero unaddressed errors.

---

## 6. Rollback Procedure

### Application Rollback (Instant — Under 60 Seconds)
1. Open the **Vercel Dashboard -> Deployments**.
2. Locate the last verified healthy Production deployment.
3. Click the options menu (`...`) -> **Promote to Production** (or **Instant Rollback**).
4. Re-run `node scripts/smoke-test.mjs https://tickvere.com` to confirm recovery.

### Emergency Maintenance Mode
1. If an upstream dependency (Deriv or Supabase maintenance) is degraded without needing a code rollback, open **Admin -> Site Branding -> Maintenance Banner**, enable the banner with an explanation, and save.

### Database Migration Rollback
- All Stage 5–7 migrations (`012` through `016`) are additive and idempotent. Never run destructive `DROP TABLE` commands on production user tables (`users`, `credit_ledger`, `signals`, `journal_entries`, `payment_orders`). If a newly added RPC or trigger misbehaves, revert the function definition via `CREATE OR REPLACE FUNCTION ...` in Supabase SQL Editor and redeploy the previous app version.
