# Caspier learning platform — next to the live bot

**What it is.** `platform/` is the v14 learning platform (`caspier-src` = the app, `caspier-server` = its Cloudflare Pages `_worker.js`).
It is deployed as a **separate Cloudflare Pages site** (free plan) and opened from the live bot. The live bot
(`cloudflare_workers/`) stays exactly as it is and keeps the **only Telegram webhook**.

## Who can enter
Only members with access in the live bot — the bot's own rule: `status = 'verified'` and (`app_access_granted`
or release mode `open_to_admitted` with `screening_stage = 'admitted'`). It is checked **server-side on every request**
(`caspier_session_get` in SQL), so revoking access in the bot/admin panel closes the platform on the next request.
Everyone else sees the waiting screen. There is no bypass switch (`GATE_MODE` was removed; `ACCESS_MODE=open` no longer opens anything).

Sign-in: the Mini App's signed `initData` (HMAC with the same bot token). The bot's Mini App button
"ورود به پلتفرم یادگیری" (and `/platform`) opens the platform and hands the signed launch data over in the URL fragment.

## Premium (Telegram Stars)
50 Stars = 30 days (stacks). Invoice: platform `POST /api/premium/invoice` (`createInvoiceLink`, `XTR`, empty provider token) →
`openInvoice` in the Mini App; or `/premium` in the bot (`sendInvoice`). Access is checked when the invoice is made **and** in
`pre_checkout_query` (bot). `successful_payment` is recorded idempotently by `telegram_payment_charge_id`; if the database is down
the payment is parked in `casper_kv` and the cron retries it. `/paysupport`, `/terms`; admins: `/refund <charge_id>` (refundStarPayment).

Free trial: once per member with access, **days = number of medals, minimum 1, maximum 5**, granted at first platform sign-in.

## One-time setup
1. Supabase → SQL Editor → paste **`cloudflare_workers/RUN_THIS_PLATFORM_IN_SUPABASE.sql`** → Run. Additive only (new platform
   tables + `casper_premium`, `casper_star_payments`, functions `caspier_*`); it only *reads* the bot's tables; safe to run twice;
   it stops with a message if a table with a platform name already exists and is not the platform's.
2. GitHub → Settings → Secrets → Actions: add `APP_SECRET` (≥ 32 random characters, never rotate), `GEMINI_API_KEY`.
   Optional: `TELEGRAM_BOT_USERNAME` (default YourCaspierbot), `PLATFORM_URL` (default https://caspier-platform.pages.dev),
   `PLATFORM_PAGES_PROJECT` (default caspier-platform), `AI_TTS_MODEL`.
3. Merge to `main` (or run the workflow manually): CI tests everything, builds `platform/caspier-server/dist`, creates the Pages
   project if needed, sets its secrets, deploys it, and gives the bot worker `PLATFORM_URL`.

## Tests
`node --test platform/caspier-src/app/tests/*.test.cjs` · `cd platform/caspier-server && tests/run.sh tests/bridge.test.mjs tests/db.test.mjs tests/worker.test.mjs tests/telegram.test.mjs tests/db-broadcast.test.mjs`
(real local PostgreSQL with the live bot schema loaded first) · `node --test cloudflare_workers/_work/stars.test.mjs`.
