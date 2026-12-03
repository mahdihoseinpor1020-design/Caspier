# Caspier learning platform — next to the live bot

**What it is.** `platform/` is the v14 learning platform (`caspier-src` = the app, `caspier-server` = its Cloudflare Pages `_worker.js`).
It is deployed as a **Cloudflare Worker with static assets** named `caspier-app` (free plan) at
**https://caspier-app.mahdi-hoseinpor1020.workers.dev**, and opened from the live bot. The live bot (`cloudflare_workers/`)
keeps the **only Telegram webhook**. The old Pages site (https://caspier-platform.pages.dev) is still deployed from the same
build for now, but nothing links to it any more: `*.pages.dev` is filtered in Iran, `*.workers.dev` (where the bot's Mini App
already opens) is not.

## Hosting: Worker + static assets (workers.dev)
- **Same build, two hosts.** `tools/build-site.mjs` makes `dist/` (Pages advanced mode: `_worker.js` + assets);
  `tools/build-app-worker.mjs` packs that exact build as `dist-worker/worker.js` (= `dist/_worker.js`, byte for byte) +
  `dist-worker/public/` (= `dist/` minus the Pages-only `_worker.js`, `_routes.json`). Config: `platform/caspier-server/wrangler.app.toml`
  (`main`, `[assets] directory + binding = "ASSETS"`). The worker code needed no change: it already reads every document through `env.ASSETS`
  and uses no Pages-only variable (`CF_PAGES`).
- **Routing = security.** Workers serve an existing asset *before* the Worker unless told otherwise, so `[assets].run_worker_first`
  is the twin of `_routes.json` (`/*` except `/icons/*`, `/manifest.webmanifest`, `/sw.js`, `/robots.txt`). The build fails if the two
  ever differ or if `/`, `/_private/*` or `/api/*` could bypass the Worker: the app (`_private/app.dat`) is only ever handed to an
  approved session. `html_handling` / `not_found_handling` are `"none"` (exact files only). `_headers` keeps working for the static files.
- **Origin, cookies, service worker:** all host-relative. Writes must come from the page's own origin (`originOk`), so the old pages.dev
  origin cannot write to the new host; the `__Host-sid` cookie is host-only, so users sign in once on the new host (inside Telegram
  this is automatic: the Mini App's signed `initData` is checked with the bot token and does not depend on the host). `sw.js` uses
  `self.location.origin` and scope `/`. No third-party host is loaded on first paint: fonts are embedded (`font-src data:`), scripts are
  inline with hashes; the only outside `connect-src` is Wikipedia for the on-demand "search the web" answer.
- `compatibility_flags = ["global_fetch_strictly_public"]`: a Worker on `*.workers.dev` cannot `fetch()` another Worker on the same
  `workers.dev` subdomain the normal way (error 1042); with this flag outbound fetches go over the public internet, so a call from the
  platform to the bot Worker's URL keeps working as it did from Pages. (A service/Durable Object binding is the alternative.)
- **Free plan:** static assets are free and do not count as Worker requests (icons/manifest/sw are served without the Worker);
  `worker.js` is ~250 KiB (limit 3 MB gzip); no KV/D1/R2/DO bindings.
- **Deploy (CI, `main` or manual run):** step "Deploy learning platform as a Worker" runs `wrangler deploy --config
  platform/caspier-server/wrangler.app.toml`, then `wrangler secret put` for exactly the variables the Pages site gets
  (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `ADMIN_TG_IDS`, `APP_SECRET`, `GEMINI_API_KEY`,
  `AI_PROVIDER=gemini`, `AI_TTS_MODEL`; unset ones are skipped). It runs **before** the bot step and hands the real URL (read from
  wrangler's output) to the bot as `PLATFORM_URL`.
- **Bot links:** the bot's `PLATFORM_URL` is the workers.dev host. A `PLATFORM_URL` GitHub secret is still honoured (e.g. a custom
  domain later) **unless it names a `*.pages.dev` host**, which is ignored. Same rule in `learn-topup.yml`.
- **Removing Pages later:** delete the step "Deploy learning platform (Cloudflare Pages, free plan)"; nothing else depends on it.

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

## Learning core (real data)
The online platform no longer contains the demo data layer: `app/build.mjs` swaps `demo-backend.js` for `learn-backend.js`
(`window.CaspierData`), and the build fails if `window.DEMO`, the demo bank or the «فقط نمایش دمو» button ever reach the online page.
Everything is on the server (`worker/parts/57-learn.mjs`, gated `/api/learn/*`, access holders only):
- **Bank:** the 66 Konkur Tajrobi chapters (biology, chemistry, physics, math, grades 10–12). 33 hand-checked biology questions ship in
  the SQL as a seed; the rest is generated by Gemini (JSON schema) and kept only if a **blind check** on `gemini-flash-lite-latest`
  picks the same answer. Correct answers and explanations never reach the client before the student answers.
- **Practice / exams:** answers graded on the server; timed exams with **negative marking** (−⅓ per wrong answer), built and scored
  on the server; mastery, streak, study time, mistakes and exam history are stored per account (`learn_state`, `learn_attempts`, `learn_exams`).
- **Caps (free tier):** `LEARN_GEN_DAILY` (24 generation calls/day), `LEARN_GEN_RPM` (3/min), `LEARN_GEN_BATCH` (5 questions/call),
  `LEARN_POOL_MIN` / `LEARN_POOL_TARGET` (12 / 30 per chapter), `LEARN_TOPUP_EVERY` (40), `LEARN_GEN_MODEL`, `LEARN_VERIFY_MODEL`.
  All optional Pages variables; the defaults are safe.
- **Scheduled top-up:** `.github/workflows/learn-topup.yml` runs every 6 hours (and by hand: Actions → "Learning bank top-up" → Run).
  It calls `POST {PLATFORM_URL}/api/learn/topup` with `x-caspier-learn-ts` + `x-caspier-learn-sig` = HMAC-SHA256(`APP_SECRET`,
  `learn-topup|<ts>`), using the existing secrets `APP_SECRET` and `PLATFORM_URL` (default https://caspier-app.mahdi-hoseinpor1020.workers.dev; a pages.dev value is ignored).
  Without `APP_SECRET` it only leaves a notice; it never fails.

## One-time setup
1. Supabase → SQL Editor → paste **`cloudflare_workers/RUN_THIS_PLATFORM_IN_SUPABASE.sql`** → Run. Additive only (new platform
   tables + `casper_premium`, `casper_star_payments`, functions `caspier_*`); it only *reads* the bot's tables; safe to run twice;
   it stops with a message if a table with a platform name already exists and is not the platform's.
2. GitHub → Settings → Secrets → Actions: add `APP_SECRET` (≥ 32 random characters, never rotate), `GEMINI_API_KEY`.
   Optional: `TELEGRAM_BOT_USERNAME` (default YourCaspierbot), `PLATFORM_URL` (default https://caspier-app.mahdi-hoseinpor1020.workers.dev; a pages.dev value is ignored),
   `PLATFORM_PAGES_PROJECT` (default caspier-platform), `AI_TTS_MODEL`.
3. **Learning core:** Supabase → SQL Editor → paste **`cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql`** → Run, **after** step 1.
   Additive only (tables `learn_questions`, `learn_served`, `learn_attempts`, `learn_state`, `learn_exams`, functions `learn_*`,
   RLS on, `anon` gets nothing, + the seed questions); safe to run twice. Until it runs, `/api/learn/*` answers an error and the app
   shows no questions.
4. Merge to `main` (or run the workflow manually): CI tests everything, builds `platform/caspier-server/dist` + `dist-worker`, deploys the
   Worker `caspier-app` with its secrets, gives the bot worker `PLATFORM_URL` (the workers.dev host), and still deploys the Pages copy.

## Tests
`node --test platform/caspier-src/app/tests/*.test.cjs` · `cd platform/caspier-server && tests/run.sh tests/bridge.test.mjs tests/db.test.mjs tests/worker.test.mjs tests/telegram.test.mjs tests/db-broadcast.test.mjs tests/learn.test.mjs`
· `node --test platform/caspier-server/tests/app-worker.test.mjs` (the Worker+assets build, routing, links, first-paint hosts)
· `cd platform/caspier-server && tests/run.sh tests/app-worker-db.test.mjs` (Mini App sign-in on the workers.dev host, real PostgreSQL)
· `node --test platform/caspier-server/tests/learn-unit.test.mjs` (real local PostgreSQL with the live bot schema loaded first) · `node --test cloudflare_workers/_work/stars.test.mjs`.
