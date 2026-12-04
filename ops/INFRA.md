# Caspier — infrastructure & stability

Everything here runs on the free plans (Cloudflare Workers Free, Supabase Free 500 MB, GitHub Actions) and works **before**
`cloudflare_workers/RUN_THIS_INFRA_IN_SUPABASE.sql` is run; the SQL only makes the numbers exact.

| # | What | Where |
|---|---|---|
| 29 | Default text model = **gemini-3.6-flash** (stable) for the bot and the platform; `AI_MODEL` still overrides; the fallback chain (3.6-flash → 3.5-flash-lite → 4-hydrogen → 3.1-flash-lite, first try capped at 7 s) is unchanged | `_work/gemini_egress.js` (`GEMINI_DEFAULT_TEXT_MODEL`), `parts/56-egress.mjs` (`DEFAULT_TEXT_MODEL`) |
| 30 | Watchdog every 15 min on the existing every-minute cron (minutes 7/22/37/52 — no new trigger): AI, database, Telegram webhook, Stars payments config + parked payments, platform health, quotas. One Telegram message per problem per hour to `ADMIN_TELEGRAM_IDS` (no-op when unset) + a «برطرف شد» message on recovery. State in `casper_kv` key `infra_watchdog` | `_work/infra.js` |
| 31 | Daily encrypted Supabase backup + tested restore | `.github/workflows/supabase-backup.yml`, `ops/backup/` (README there) |
| 32 | Shared AI answer cache (bot + platform, table `ai_cache`): identical normalised general questions per subject/grade, answered without the student's data, served **without spending the daily allowance**. Personal / follow-up / number / link questions are never cached | `infra.js` (`aiq*`), `parts/59-infra.mjs` (`aiq*P`) |
| 33 | Telegram: interactive sends retry a short 429 inline and park a long one in the dispatcher (never dropped), 5xx retried once (504 never — no duplicates); dispatcher keeps a dead-letter table (`POST /ops/requeue-dead`, engineer header); broadcasts: 6 attempts with exponential backoff + jitter (≈ 8 min outage survived), every result write retried once (no lost "sent" mark → no double send) | `infra.js`, `bot.src.js`, `bc_engine.js` |
| 34 | Deploy: the live version of each Worker is recorded first, smoke tests run against the live endpoints after the deploy (`ops/smoke.sh`), and on failure every Worker is rolled back to that recorded version (`wrangler rollback <id>`) | `.github/workflows/deploy-workers.yml` |
| 35 | Quota guard: per-day counters (`bot.req/tg/db/ai`, `app.req/db/ai`) batched per isolate (≤ 1 extra subrequest per 500 counts or 10 min); admins warned at 80 %; at 95 % of the AI budget or of the 100k Workers requests the assistant pauses with a friendly Persian message; above 90 % of the 500 MB database optional writes (cache, error log) stop. Engineer-only view on `/health` and `/api/health` | `infra.js`, `parts/59-infra.mjs` |
| 36 | Filtering fallback: `PLATFORM_ALT_URLS` (secret, comma separated) or `casper_kv` key `platform_alt_urls`; the bot hands out the first host whose `/api/health` answers (checked from Cloudflare, cached 5 min) | `infra.js` (`infraPlatformUrl`) |
| 37 | Client errors: the online platform page reports uncaught errors (≤ 5 per page, deduplicated, scrubbed — no URL query, e-mail, digit runs, tokens, stack) to `POST /api/client-error` (same origin, rate limited), logged once per kind per 10 min and counted in the admin stats card | `caspier-src/app/modules/error-report.js`, `worker.src.mjs`, `admin.js` |

## Optional settings (names only)

| Name | Where | Meaning |
|---|---|---|
| `ENGINEER_TOKEN` | GitHub secret (deploy copies it to `caspier` and `caspier-app`) | ≥ 24 random chars. `curl -H "x-caspier-engineer: $T" …/health` (bot) or `…/api/health` (platform) adds usage, quotas, watchdog state. |
| `PLATFORM_ALT_URLS` | GitHub secret (copied to the bot) | alternate platform hosts, e.g. a custom domain routed to `caspier-app`. |
| `INFRA_REQUESTS_DAILY` (100000), `INFRA_AI_DAILY` (1500), `INFRA_DB_BYTES` (500 MB), `INFRA_WARN_PCT` (80), `INFRA_DEGRADE_PCT` (95) | Cloudflare variables (dashboard) | quota guard limits. |
| `BACKUP_PASSPHRASE`, `SUPABASE_DB_URL` | GitHub secrets | daily backup — see `ops/backup/README.md`. |

## Checks in CI
`node --test cloudflare_workers/_work/infra.test.mjs` · `tests/run.sh tests/infra.test.mjs` · `bash cloudflare_workers/_work/infra_sql_check.sh` ·
`bash ops/backup/selftest.sh` · `ops/smoke.sh` (after every deploy from main).
