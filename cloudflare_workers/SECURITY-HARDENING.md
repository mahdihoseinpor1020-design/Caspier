# Caspier security hardening (roadmap items 22–28)

Everything below works **before** any manual step: the new protections are on by default in code, and the optional
ones switch on only when their secret exists.

## Owner checklist

1. **Rotate two keys that were shipped inside old APKs (urgent).** The removed Android workflow (`build-apk.yml`,
   deleted in commit `fdd6f53`) wrote `SUPABASE_SECRET_KEY` (service-role) and `TELEGRAM_BOT_TOKEN` into every APK it
   built. The `latest-apk` GitHub release (2026-11-22) still holds those APKs. Anyone who has one of the files can
   pull the keys out of it.
   - Supabase → Project Settings → API keys: create a new secret key (or roll the service-role JWT) and revoke the old one.
     Then update the `SUPABASE_SECRET_KEY` repository secret.
   - Telegram @BotFather → `/revoke` for the bot → update `TELEGRAM_BOT_TOKEN`. Then run the deploy workflow once, so the
     Workers get the new token and the webhook is registered again.
   - Delete the assets of the `latest-apk` release, or the whole release, if nobody needs them.
   - The app now talks only to the Worker (`CASPER_WORKER_URL`). No client ever gets a database key or the bot token.
2. **Run `cloudflare_workers/RUN_THIS_SECURITY_IN_SUPABASE.sql`** in the Supabase SQL Editor, after all the other
   `RUN_THIS_*` files. You can run it again at any time.
3. **Optional: turn on the admin second factor.** Make a random base32 secret (16 or more characters A–Z / 2–7) and
   add it to an authenticator app (Google Authenticator, Aegis, 1Password and so on) as a TOTP: 6 digits, 30 seconds,
   SHA-1. Save it as the repository secret `ADMIN_TOTP_SECRET`, then run the deploy workflow. To turn it off, delete the
   GitHub secret and run `wrangler secret delete ADMIN_TOTP_SECRET` in `cloudflare_workers/3_admin_worker`.
4. Optional tuning (Worker variables): `IP_RATE_PER_MIN` (bot default 120, platform default 600),
   `IP_AUTH_RATE_PER_MIN` (platform sign-in and AI doors, default 120), `FLOOD_PER_MIN` (bot messages per user, default 40).

## What changed

| # | Item | Where |
|---|------|-------|
| 22 | The Android app and `build-apk.yml` are no longer in the repo (commit `fdd6f53`), so no workflow builds or publishes an APK and none can inject keys. **Old APKs that still exist hold real keys: see step 1.** | — |
| 23 | RLS is on for every `casper_*` / `caspier_*` / `learn_*` / `coach_*` table and for the platform tables. A restrictive deny-all policy covers anon and authenticated. Their table and function grants are revoked, and so are the default grants for new objects. service_role is unchanged. The SQL is idempotent, and CI checks it on a throw-away PostgreSQL. | `RUN_THIS_SECURITY_IN_SUPABASE.sql`, `_work/security_sql_check.sh` |
| 24 | Per-IP limits on every public HTTP route of the bot, admin and platform. The sign-in doors have tighter limits. A per-user flood guard in the bot drops messages past the limit and sends one notice. A prompt-injection guard caps input, strips role tags and "ignore your rules" text, and answers requests for keys or the system prompt with a fixed reply (no model call). It also redacts key-shaped strings in answers, and the system prompt is hardened. | `_work/security_guard.js`, `platform/caspier-server/worker/parts/61-guard.mjs` |
| 25 | `pre_checkout_query` already validated the payload, payer, XTR and the configured 50 Stars. Now a `successful_payment` whose payload, payer or amount does not match is never applied. It is refunded automatically once per charge id, and the admins are told. Valid payments stay idempotent by `telegram_payment_charge_id`, and `/refund` is unchanged. | `_work/bot.src.js` |
| 26 | New `security.yml` workflow on PRs: gitleaks (tree + the PR's commits), `npm audit` (high/critical in runtime deps fail), the security tests, the RLS SQL check, and a check that the bundles match their sources. | `.github/workflows/security.yml` |
| 27 | Bot `/deleteme` (with confirmation; `/stop` does the same). It now also deletes the study-coach profile, the chat memory and the linked platform account (`account_delete`, which cascades to `learn_*`). The platform's existing «حذف حساب» now says what it removes. There is a new public Persian page at `/privacy` (also `/terms`), linked from the account screen. | `_work/bot.src.js`, `_work/security_guard.js`, `parts/62-privacy.mjs`, `account.js` |
| 28 | Optional admin TOTP (only when `ADMIN_TOTP_SECRET` is set). A session without the second factor can reach only `/api/auth/totp`. Each code works once, and failures are limited and audited. Admin actions that had no audit line are now recorded too (broadcast create/test/export, photo upload, settings test, channel test). The audit table `casper_audit_log` is created by the SQL file if missing. When it is missing, the panel falls back to the KV copy. | `3_admin_worker/admin.js`, `_work/admin_ui.html` |

Payment records (`casper_star_payments`) are kept after an account deletion so refunds can still be handled. The privacy page says so.

## Round 2 (security audit 2)

- Public health doors (`bot /health`, `/health/egress`, `/health/captcha`, platform `/api/health`) now answer liveness only.
  Provider / model names, egress colos, Telegram update offset, admission settings, queue counters, bank size and admin
  counts need the engineer header (`x-caspier-engineer: ENGINEER_TOKEN`) — or, for the bot, the admin panel's 60-second
  signed `X-Admin-Sync` token (kind `admin_health`), so the panel's System page keeps working without ENGINEER_TOKEN.
- `bot /health/ai` and platform `/api/health?ai=1` make a real paid model call: engineer / admin only (was public).
- `RUN_THIS_SECURITY2_IN_SUPABASE.sql`: RLS + restrictive deny policy + revoked grants for the tables round 1's name filter
  missed (tutor_*, exam_*, cur_*, student_*, infra_*, konkur_*, app_* incl. app_chats, …), views, sequences and every rpc
  function. Run it last; rerunnable. CI: `security2_sql_check.sh`.
