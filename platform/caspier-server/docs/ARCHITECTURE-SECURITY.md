# Caspier online layer — architecture, security and operations

Audience: whoever maintains this later. The student-facing guide is `START-HERE-fa.md`.

## 1. Shape of the system

```
 Student ──(browser / PWA / Telegram Mini App)──► Cloudflare Pages  (static Caspier + _worker.js, ONE origin)
 Student ──(Telegram chat)──► Telegram ──webhook──► same _worker.js  /api/telegram/webhook
                                                     │  HTTPS, secret key, RPC only
                                                     ▼
                                           Supabase PostgreSQL  (RLS on, no policies; logic in SECURITY DEFINER functions)
```

* Caspier itself (learning logic, texts, options) is untouched and works fully offline. The online layer adds: accounts, waiting list, backup/restore, shared AI quota, the Telegram bot (login + consultant + admin console) and the "panel" that keeps tasks / daily goal / exam date in step between Caspier and the bot.
* The Worker is one file, zero dependencies, built from `worker/parts/*.mjs` + `worker/worker.src.mjs` by `tools/build-worker.mjs` (concatenated into one scope; a duplicate top-level name fails the build; the build also refuses any leftover old product name). Brand strings live in `worker/brand.json`.
* The browser never talks to the database. Only the Worker does, with the Supabase **secret** key. Every table has RLS enabled and **no policies**, every function is executable by `service_role` only (explicit revokes for `public`, `anon`, `authenticated`) — a leaked anon key reads nothing.

## 2. What is stored (data minimisation)

| Data | Stored as | Why |
|---|---|---|
| Phone number | `HMAC-SHA256(APP_SECRET, 'phone|' + E.164)` + a mask like `0912•••6789`. Never the number. | one account per person across SMS and Telegram |
| SMS code | HMAC only, short TTL, attempt-limited | verification |
| Session token | SHA-256 of a random token; cookie holds the token | login |
| Telegram numeric id | in `tg_links` (needed to answer the user). No name, no username, no message text. | bot |
| Login challenge | nonce / secret as HMAC; 5-minute TTL; one wrong tap = failed | number matching |
| Panel | one JSON ≤ 64 KB per user: summary of progress (counts, weak/strong topic names, streak), goal, exam date, tasks | what the bot shows and edits |
| Consultant chat | last ≤ 6 turns per user, de-identified, deletable (`/forget`) | context for the bot's AI |
| Backup | the JSON backup blob of progress, settings and tasks (chat history is excluded by design) | restore on a new device |
| Audit | event names, times and an internal account reference — no phone number, no text — 90 days | investigations |

Admins see **only the mask**, never the full number. Housekeeping (`purge_expired`) removes expired codes, sessions, counters, caches, challenges, Telegram updates; the Worker runs it on about one POST in 400 (Pages has no cron), and `db/optional-cron-purge.sql` schedules it hourly if you prefer.

**APP_SECRET is the root of lookup.** Phone hashes, OTP hashes, the webhook secret and the panel owner tag derive from it. Rotating it orphans every account (they would all look new). Do not rotate except in a declared incident, and back it up.

## 3. Authentication

All three doors end in the same session: an `HttpOnly; Secure; SameSite=Lax; __Host-` cookie, a CSRF token (HMAC, header `x-csrf-token`) for every non-GET, and an Origin check for every non-GET except the Telegram webhook (which uses its own secret header). Sessions: idle 14 days, absolute 60, at most 8 per account, listable and revocable.

1. **SMS code** (`/api/auth/otp/*`): Iranian mobile numbers, provider `mock` or `kavenegar`, per-phone / per-IP / global daily limits, cooldown, constant-time compare, new-number-revokes-old-sessions.
2. **Telegram number matching** (`/api/auth/tg/start|poll`): the page shows a 2-digit number and a deep link `t.me/<bot>?start=L<nonce>`. The first Telegram account that opens it *owns* the attempt, sees the device / country / time, and gets four shuffled numbers; one wrong tap = the attempt is dead. A new Telegram account then shares its contact (`request_contact`, only its own number, Iranian mobile). The browser polls with a separate secret; the result is consumed once.
3. **Mini App** (`/api/auth/tg/webapp`): `initData` verified with `HMAC(HMAC("WebAppData", bot_token), data_check_string)`, `auth_date` ≤ 6 h, future skew ≤ 5 min. An unlinked Telegram account gets `linked:false` and is sent to the bot.

Relinking rule: the newest verified contact for a phone replaces the older link and revokes sessions; the same Telegram with a new phone is a phone change.

## 4. Access control

`users.status`: `pending | approved | rejected | suspended`. `ACCESS_MODE` (`open | waitlist | closed`, default waitlist; overridable live from the bot, cached ~15 s):

* open — new accounts are approved at once; waiting accounts count as approved (the API also *reports* them as approved).
* waitlist — a pending user can use `/api/me`, logout and account deletion only; `/api/sync`, `/api/panel`, `/api/ai/chat` answer 403 `not_approved`.
* closed — no new accounts (`registration_closed`).
* suspended — sessions revoked, sign-in refused.

Admins are Telegram ids in `ADMIN_TG_IDS`; the console exists only inside the bot. New sign-ups notify every admin with approve / reject buttons.

## 5. Threat model

| Threat | Mitigation | Residual risk |
|---|---|---|
| Stolen database | no phone numbers, tokens or codes in clear; RLS; HMAC with a key that lives only in Cloudflare | Telegram ids are stored (needed); with APP_SECRET an attacker could test guessed phone numbers |
| Leaked anon / publishable key | no table privileges, no policies, no executable functions for anon | none for data |
| Leaked Supabase secret key | rotate in Supabase and in Cloudflare; the key never reaches the browser, logs or errors | full database access until rotated |
| Leaked bot token | `/revoke` in BotFather, set the new token, re-run `/setup` | attacker can impersonate the bot until revoked |
| Forged webhook | secret header = first 48 hex of HMAC(APP_SECRET, 'tg-webhook'); constant-time compare | none known |
| Replayed / duplicate updates | `tg_update_seen` dedupe (DB error → 503 so Telegram retries) | — |
| Phishing the matching step ("tap this number for me") | the bot shows device, country and time, and the page warns; one wrong tap kills the attempt; 5-minute TTL | a student who is talked into tapping can still lose an account — same class of risk as sharing an SMS code |
| Brute force / abuse | per-IP and per-account limits on every entry point, global daily SMS and AI caps, kill switch for AI in the admin console | distributed abuse inside the free tiers can exhaust quotas |
| XSS | strict CSP (no inline script except hashed, no remote script), Trusted Types, DOM-API-only account UI, all text through `textContent`; bot output HTML-escaped | — |
| CSRF / cross-site | `SameSite=Lax` cookie, Origin check, CSRF token, same-origin only (no CORS) | — |
| Clickjacking | `frame-ancestors 'none'` | Mini App inside *Telegram Web* is therefore blocked (native apps work) |
| Prompt injection through the consultant | the AI can only *propose* an action (`<<ACTION …>>` marker, whitelist: add/tick task, set goal, set exam); it is executed only after the student presses a confirm button; markers and leftovers are stripped from output | the AI can still say wrong things in text |
| Number recycling | same as every SMS system: a new owner of a recycled number could claim it | mitigated by the approval step |
| Account takeover through a stolen phone | per-device session list, "sign out everywhere", approval of new sign-ups | physical access defeats any phone-based login |

## 6. API (all JSON, same origin)

| Route | Notes |
|---|---|
| `GET /api/health` | no secrets; shows which parts are configured |
| `GET /api/config` | channels (telegram / sms), bot name, access mode |
| `POST /api/auth/otp/request` `…/verify` | SMS door |
| `POST /api/auth/tg/start` `…/poll` `…/webapp` | Telegram doors |
| `GET /api/me` (`?soft=1` → 200 with `user:null` instead of 401) | status, queue position, phone mask |
| `POST /api/auth/logout` `…/logout-all`, `GET /api/sessions`, `DELETE /api/sessions/{id}` | |
| `POST /api/account/phone/request` `…/verify`, `POST /api/account/delete` | |
| `GET/PUT /api/sync` | backup blob, approved only |
| `GET/PUT /api/panel` | the panel; returns `owner` (12-hex one-way tag) |
| `POST /api/ai/chat` | shared quota, approved (or open mode) |
| `POST /api/telegram/webhook` | secret header, not Origin-checked |
| `GET /setup`, `POST /api/telegram/setup` | 404 unless `SETUP_TOKEN` (≥ 12 chars) is set |

## 7. Bot

Commands: `/start /menu /progress /tasks /plan /goal /exam /chat /account /app /help /whoami /forget /add /admin`. Free text goes to the consultant (persona + a small brief of the student's panel; no names). Admin console: stats, approval queue (5 per page), lists, search by last 4 digits, user card (approve / reject / suspend), settings (access mode, AI switch). Groups and other bots are ignored; 30 messages / minute / user; outbound: HTML escaped, long texts split, one retry on 429, 403 marks the user as blocked. Callback data ≤ 64 bytes.

## 8. Panel sync (Caspier ⇄ bot)

`app/modules/panel-sync.js` runs only in the online build. Per task and per field the newest edit wins (server rule: incoming wins a tie); deletion = a flagged entry kept 30 days. The device keeps a note (`panel-meta`) of what it last agreed on, so it can tell the student's own edits (sent) from the bot's (taken). The seeded exam date is never sent; the goal is sent only if the student set it; another account on the same device never inherits the previous account's tasks. Failures keep the old note, so the same plan is redone later; nothing blocks the UI; a 403 `not_approved` pauses it for 5 minutes.

## 9. Operations

* **Deploy**: upload `caspier-site.zip` (Pages → Direct Upload). Variables change only with a new deployment.
* **Variables** (names only; values live in Cloudflare): `SUPABASE_URL SUPABASE_SECRET_KEY APP_SECRET TELEGRAM_BOT_TOKEN TELEGRAM_BOT_USERNAME ADMIN_TG_IDS ACCESS_MODE SETUP_TOKEN(temporary) AI_PROVIDER AI_API_KEY|GEMINI_API_KEY AI_MODEL AI_BASE_URL SMS_PROVIDER KAVENEGAR_API_KEY KAVENEGAR_TEMPLATE` and tuning `OTP_LENGTH OTP_TTL OTP_COOLDOWN OTP_PER_WINDOW OTP_DAILY SMS_GLOBAL_DAILY AI_ANON_DAILY AI_USER_DAILY AI_GLOBAL_DAILY SESSION_IDLE_DAYS SESSION_ABS_DAYS ALLOWED_ORIGINS`. Test-only: `ALLOW_TEST_PHONES TEST_PHONES TELEGRAM_API_BASE` — never in production.
* **Database changes**: edit the numbered files in `db/`, run `node tools/build-sql.mjs`, paste `db/ALL.sql` into the SQL editor (idempotent). `tests/check-all-sql.sh` proves ALL.sql applies twice on an empty database with identical functions/grants, anon executes nothing and RLS covers every table. Never re-run `001` alone after `002` (it would restore old function bodies); always use ALL.sql.
* **Rollback**: Pages keeps previous deployments (Deployments → "Rollback to this deployment"). Database changes are additive; a rollback of the Worker works with the newer schema.
* **Backups**: Supabase free has none — export regularly (Database → Backups on paid plans, or `pg_dump`). Without APP_SECRET a backup cannot be matched to phone numbers: store it separately.
* **Incidents**: bot token leaked → `/revoke` and replace; Supabase key leaked → rotate and replace; abusive user → suspend from the admin console; flood → set `ACCESS_MODE=closed` from the bot or Cloudflare; AI abuse → AI switch off in the console.
* **Switching to Turnstile** (recommended before a public launch): add Cloudflare Turnstile to the "start" endpoints (`/api/auth/otp/request`, `/api/auth/tg/start`); not implemented yet.

## 10. Tests

`node --test app/tests/*.test.cjs` (Caspier, 180) · `tests/run.sh tests/db.test.mjs tests/worker.test.mjs tests/unit.test.mjs tests/telegram.test.mjs` (server, 80, real PostgreSQL 16 + fake Telegram) · `tests/run.sh tests/e2e.test.mjs tests/e2e-telegram.test.mjs` (real Chromium against the real built site + Worker + PostgreSQL; set `KS_SHOTS=<dir>` for screenshots) · `tests/check-all-sql.sh` · `node tools/sec-scan.mjs` · `node tools/motion-lint.cjs --strict`.

## 11. Known limits (be honest with yourself)

* Real Telegram clients, real Cloudflare and real Supabase were not reachable while this was built; behaviour was checked against self-built fakes of their documented APIs. The first live run is the real test.
* Telegram and `pages.dev` can be filtered in Iran; a Mini App does not travel through MTProto proxies. The platform is therefore served from `caspier-app.<sub>.workers.dev` (Worker + static assets, `wrangler.app.toml`); a custom domain helps further; neither is a guarantee.
* No reminders (Pages has no scheduler). The bot only reacts.
* Number-matching login is as strong as the student's attention; it is not hardware-bound.
* Native Android / iOS / desktop apps are **not built**. The PWA and the Mini App are the supported surfaces. (A Capacitor/Tauri shell around the same web build is possible later; it needs a machine with the Android SDK / Xcode and store accounts.)
