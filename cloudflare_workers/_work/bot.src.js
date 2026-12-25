const TABLE = "casper_members";
const DEFAULT_CHANNEL = "@CaspierChannel";
const POLICY_VERSION = "2026-11";
const SHARE_TEXT = "✨ دعوت‌نامه‌ی ویژه‌ی کاسپیر! از این لینک مستقیم مسیرت رو شروع کن:";
const SEC = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

class LruCache {
  constructor(maxEntries = 10000) {
    this.maxEntries = maxEntries;
    this.map = new Map();
  }
  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.exp && e.exp <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, e);
    return e.val;
  }
  set(key, val, ttlMs = 60_000) {
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.maxEntries) {
      const first = this.map.keys().next().value;
      if (first !== undefined) this.map.delete(first);
    }
    this.map.set(key, { val, exp: ttlMs > 0 ? Date.now() + ttlMs : 0 });
  }
  delete(key) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

async function mapLimit(items, limit, worker) {
  const list = Array.isArray(items) ? items : [...items];
  const results = new Array(list.length);
  if (!list.length) return results;
  const cap = Math.max(1, Math.min(limit || 1, list.length));
  let idx = 0;
  async function run() {
    while (true) {
      const i = idx++;
      if (i >= list.length) break;
      results[i] = await worker(list[i], i);
    }
  }
  await Promise.all(Array.from({ length: cap }, run));
  return results;
}

function singleFlight(map, key, fn) {
  if (map.has(key)) return map.get(key);
  const p = Promise.resolve()
    .then(fn)
    .finally(() => {
      if (map.get(key) === p) map.delete(key);
    });
  map.set(key, p);
  return p;
}

let _lastFetchRef = null;
const channelCache = new LruCache(10000);
const channelResolvedIdCache = new Map();
const channelInFlight = new Map();
const menuSyncedUsers = new Set();
const hits = new Map();
let globalTgPauseUntil = 0;

const CONFIG_KV_KEYS = new Set([
  "required_channel",
  "app_download_url",
  "public_url",
  "admin_chat",
  "main_app_release_mode",
  "daily_admission_cap",
  "intake_phase",
  "bot_mode",
]);
let kvConfigCache = null;
let kvConfigCacheAt = 0;
let kvConfigInFlight = null;

function invalidateKvConfig() {
  kvConfigCache = null;
  kvConfigCacheAt = 0;
  chKvCacheAt = 0;
  appUrlCacheAt = 0;
  modeCacheAt = 0;
}

function checkIsolateEpoch() {
  if (typeof fetch === "function" && _lastFetchRef !== fetch) {
    _lastFetchRef = fetch;
    invalidateKvConfig();
    kvConfigInFlight = null;
    channelCache.clear();
    channelResolvedIdCache.clear();
    channelInFlight.clear();
    chKvCache = null;
    appUrlCache = null;
    urlCache = null;
    cachedBotName = null;
    modeCacheVal = null;
    menuSyncedUsers.clear();
    hits.clear();
    globalTgPauseUntil = 0;
  }
}

async function getKvConfig(env, force = false) {
  checkIsolateEpoch();
  const now = Date.now();
  if (!force && kvConfigCache && now - kvConfigCacheAt < 25_000) {
    return kvConfigCache;
  }
  if (kvConfigInFlight) return kvConfigInFlight;
  kvConfigInFlight = (async () => {
    try {
      const kv = (await kvGetMany(env, [...CONFIG_KV_KEYS]).catch(() => null)) || {};
      kvConfigCache = kv;
      kvConfigCacheAt = Date.now();
      if (kv.required_channel !== undefined) {
        chKvCache = kv.required_channel;
        chKvCacheAt = kvConfigCacheAt;
      }
      if (kv.app_download_url !== undefined) {
        appUrlCache = validHttpsUrl(kv.app_download_url);
        appUrlCacheAt = kvConfigCacheAt;
      }
      if (kv.public_url && !env.PUBLIC_URL) {
        urlCache = String(kv.public_url).replace(/\/$/, "");
      }
      if (kv.bot_mode) {
        modeCacheVal = kv.bot_mode;
        modeCacheAt = kvConfigCacheAt;
      }
      return kv;
    } finally {
      kvConfigInFlight = null;
    }
  })();
  return kvConfigInFlight;
}

export default {
  async fetch(request, env, ctx) {
    checkIsolateEpoch();
    infraCount("bot.req");
    const r = await route(request, env, ctx);
    infraAfter(env, ctx);
    const h = new Headers(r.headers);
    for (const k in SEC) h.set(k, SEC[k]);
    return new Response(r.body, { status: resStatus(r), headers: h });
  },

  async scheduled(event, env, ctx) {
    checkIsolateEpoch();
    if (event && event.cron === COACH_CRON) {
      // the study coach has its own trigger, so its run gets its own subrequest budget
      ctx.waitUntil(
        coachTick(env, ctx).catch((e) => {
          console.error("coach tick error:", String(e?.message || "coach_unknown").slice(0, 220));
        })
      );
      return;
    }
    // «پروندهٔ من» nightly learning: Tehran 02:00–05:00 only, a small batch every few minutes on this same trigger (personal.js)
    ctx.waitUntil(
      personalNightTick(env, event?.scheduledTime).catch((e) => console.error("personal night error:", String(e?.message || "unknown").slice(0, 160)))
    );
    // infrastructure watchdog: every 15 minutes on this same every-minute trigger (no extra cron)
    if (infraIsWatchdogMinute(event?.scheduledTime)) {
      ctx.waitUntil(infraRunWatchdog(env).catch((e) => console.error("watchdog error:", String(e?.message || "unknown").slice(0, 160))));
    }
    // weekly report (exams_bot.js): Friday 10:00–21:59 Tehran only, a small batch per minute, never on the watchdog minute
    ctx.waitUntil(exwTick(env, ctx, Date.now(), event?.scheduledTime).catch((e) => console.error("weekly report error:", String(e?.message || "unknown").slice(0, 160))));
    infraAfter(env, ctx);
    // maintenance mode: tell the admins about a change made elsewhere (admin panel, platform) or an automatic end
    ctx.waitUntil(mtAnnounce(env).catch(() => null));
    ctx.waitUntil(
      runScheduledCycleV2(env, ctx).catch(async (e) => {
        const msg = String(e?.message || "scheduled_unknown").slice(0, 220);
        console.error("scheduled poll error:", msg);
        await kvSet(env, "bot_last_error", `${new Date().toISOString()} · ${msg}`).catch(() => {});
      })
    );
  },
};

// ============================================================================
// Caspier Edge Runtime v2
// ----------------------------------------------------------------------------
//  • Webhook-first: Telegram pushes every update straight to the Worker (no 1-min
//    cron polling window). Cron becomes a watchdog that keeps the webhook healthy.
//  • CasperUserActor (Durable Object, one per user): all traffic of one user —
//    bot updates, Mini App and Android API calls — is ordered through a single
//    actor, while different users run fully in parallel. The actor keeps a hot
//    copy of the user's row so most requests skip a Supabase round trip.
//  • CasperDispatcher (Durable Object): priority outbox with lanes
//      P1 = OTP / security / direct-reply fallbacks
//      P2 = notices, admin relays, referral notices
//      P3 = broadcasts / bulk
//    It enforces Telegram's global rate (~25 msg/s), per-chat spacing and honours
//    429 retry_after, so bulk traffic never delays interactive replies.
//    Interactive replies (P0) are still sent inline, instantly.
//  • Everything degrades gracefully: without the Durable Object bindings the
//    Worker falls back to the previous Supabase outbox + polling behaviour.
// ============================================================================

const USER_CACHE_TTL_MS = 8000;
const USER_CACHE_MAX = 4000;
const userRowCache = new Map();

function actorCacheOn(env) {
  return !!(env && env.__CASPER_ACTOR__);
}
function userCacheGet(env, id) {
  if (!actorCacheOn(env)) return undefined;
  const key = String(id);
  const e = userRowCache.get(key);
  if (!e) return undefined;
  if (Date.now() - e.at > USER_CACHE_TTL_MS) {
    userRowCache.delete(key);
    return undefined;
  }
  return e.row ? { ...e.row } : null;
}
function userCacheSet(env, id, row) {
  if (!actorCacheOn(env)) return;
  if (userRowCache.size >= USER_CACHE_MAX) userRowCache.clear();
  userRowCache.set(String(id), { row: row ? { ...row } : null, at: Date.now() });
}
function userCacheInvalidate() {
  userRowCache.clear();
}

function actorStub(env, uid) {
  return env.USER_ACTOR.get(env.USER_ACTOR.idFromName(`u:${uid}`));
}
function dispatcherStub(env) {
  return env.DISPATCHER.get(env.DISPATCHER.idFromName("global-dispatcher"));
}

function updateUserId(update) {
  const id =
    update?.message?.from?.id ??
    update?.callback_query?.from?.id ??
    update?.pre_checkout_query?.from?.id ??
    update?.inline_query?.from?.id ??
    update?.chat_join_request?.from?.id ??
    update?.message_reaction?.user?.id ??
    update?.stopped_message_generation?.chat?.id ??
    update?.edited_message?.from?.id ??
    update?.message?.chat?.id;
  return id === undefined || id === null ? "" : String(id);
}

// Cheap, unverified peek used ONLY to choose which actor handles a request.
// The actor re-runs full authentication (HMAC initData / signed app session).
function peekRequestUserId(request) {
  try {
    const auth = request.headers.get("Authorization") || "";
    if (auth.startsWith("Bearer ")) {
      const body = auth.slice(7).trim().split(".")[0];
      const p = JSON.parse(new TextDecoder().decode(b64uDecode(body)));
      if (p && p.sub && /^\d{1,20}$/.test(String(p.sub))) return String(p.sub);
      return "";
    }
    let init = "";
    const b64 = request.headers.get("X-Tg-InitData-B64");
    if (b64) init = decodeB64uUtf8(b64);
    if (!init) init = request.headers.get("X-Tg-InitData") || "";
    if (!init) return "";
    const user = JSON.parse(new URLSearchParams(init).get("user") || "null");
    if (user && user.id && /^\d{1,20}$/.test(String(user.id))) return String(user.id);
  } catch {}
  return "";
}

const ACTOR_API_PATHS = new Set([
  "/api/waitlist",
  "/api/me",
  "/api/policy/sign",
  "/api/optout",
  "/api/screening/submit",
  "/api/workspace/notes",
  "/api/workspace/relay",
  "/api/workspace/analyze",
  "/api/captcha/start",
  "/api/captcha/refresh",
  "/api/captcha/verify",
  "/api/app/bridge",
]);
function isActorApiPath(pathname) {
  return ACTOR_API_PATHS.has(pathname) || /^\/api\/workspace\/notes\/\d+$/.test(pathname);
}

async function forwardToActor(request, env, uid) {
  const h = new Headers(request.headers);
  h.set("X-Casper-Orig-Url", request.url);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;
  return actorStub(env, uid).fetch("https://actor.internal/actor/api", {
    method: request.method,
    headers: h,
    ...(hasBody ? { body } : {}),
  });
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    new Promise((resolve) => {
      t = setTimeout(() => resolve("__timeout__"), ms);
    }),
  ]);
}

// Hand an incoming Telegram update to its user's actor: stabDispatch (stability.js) — retry + inline fallback.

async function dispatcherEnqueue(env, items) {
  if (!env.DISPATCHER || !items.length) return false;
  const r = await dispatcherStub(env).fetch("https://dispatcher.internal/enqueue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
  await r.arrayBuffer().catch(() => null);
  return r.ok;
}

// Wake outbound delivery without blocking the caller.
function kickOutbox(env, ctx, legacyLimit = 6, legacyPriority = 3) {
  const job = env.DISPATCHER
    ? dispatcherStub(env)
        .fetch("https://dispatcher.internal/kick", { method: "POST" })
        .then((r) => r.arrayBuffer())
        .catch(() => {})
    : drainOutbox(env, legacyLimit, legacyPriority).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(job);
  return job;
}

async function dispatcherStats(env) {
  if (!env.DISPATCHER) return null;
  try {
    const r = await withTimeout(dispatcherStub(env).fetch("https://dispatcher.internal/stats"), 2500);
    if (r === "__timeout__" || !r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Webhook watchdog (replaces 1-minute polling as the primary transport)
// ---------------------------------------------------------------------------
let webhookOkUntil = 0;
// pre_checkout_query is required for Telegram Stars (premium); Telegram must deliver it to this webhook.
// inline_query: only delivered when inline mode is enabled in BotFather (/setinline); harmless otherwise.
// chat_join_request drives the join captcha (captcha.js); the bot must be a channel admin with the «invite users» right to get it.
const BOT_ALLOWED_UPDATES = ["message", "callback_query", "pre_checkout_query", "inline_query", "chat_join_request", "message_reaction", "message_reaction_count", "stopped_message_generation"]; // reactions: reactions.js · stop: think.js
const TG_SECRET_RE = /^[A-Za-z0-9_-]{1,256}$/;

// «حالت اضطراری بدون وب‌هوک» (admin panel) keeps the bot on polling — slow: the 1-minute cron is the only reader.
// It always expires: a lock older than its expiry, or one with no expiry recorded (older panels), is cleared here and
// the next ensureWebhook puts the fast webhook back.
const BOT_POLL_LOCK_MS = 2 * 60 * 60_000;
async function webhookLocked(env) {
  if (String(env.BOT_MODE || "").toLowerCase() === "poll") return true;
  const kv = await kvGetMany(env, ["bot_mode_lock", "bot_mode_lock_until"]).catch(() => ({}));
  if (kv.bot_mode_lock !== "poll") return false;
  const until = Date.parse(kv.bot_mode_lock_until || "") || 0;
  const now = Date.now();
  if (until > now && until <= now + BOT_POLL_LOCK_MS) return true;
  await kvSetMany(env, { bot_mode_lock: "", bot_mode_lock_until: "" }).catch(() => {});
  webhookOkUntil = 0;
  return false;
}
async function setPollLock(env) {
  await kvSetMany(env, { bot_mode: "poll", bot_mode_lock: "poll", bot_mode_lock_until: new Date(Date.now() + BOT_POLL_LOCK_MS).toISOString() });
}

// Telegram only sends these when they are listed explicitly (an empty allowed_updates = every type EXCEPT these)
const TG_OPT_IN_UPDATES = ["chat_member", "message_reaction", "message_reaction_count"];
function webhookUpdatesOk(curUpd) {
  const cur = Array.isArray(curUpd) ? curUpd : [];
  return BOT_ALLOWED_UPDATES.every((u) => (cur.length ? cur.includes(u) : !TG_OPT_IN_UPDATES.includes(u)));
}

async function ensureWebhook(env, force = false) {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, reason: "no_token" };
  if (!env.WEBHOOK_SECRET || !TG_SECRET_RE.test(env.WEBHOOK_SECRET)) return { ok: false, reason: "bad_secret" };
  if (await webhookLocked(env)) return { ok: false, reason: "locked_poll" };
  if (!force && Date.now() < webhookOkUntil) return { ok: true, cached: true };
  const base = await publicUrl(env).catch(() => "");
  if (!base || !base.startsWith("https://")) return { ok: false, reason: "no_public_url" };
  const desired = `${base}/`;
  const info = await tgRaw(env, "getWebhookInfo", {}, 5000);
  if (!info.ok) return { ok: false, reason: `info_${info.code}` };
  const cur = info.result || {};
  const curUpd = Array.isArray(cur.allowed_updates) ? cur.allowed_updates : [];
  const updOk = webhookUpdatesOk(curUpd); // empty = Telegram's default set (has pre_checkout_query, NOT the opt-in reaction updates)
  if (cur.url === desired && Number(cur.max_connections || 40) >= 80 && updOk) {
    webhookOkUntil = Date.now() + 5 * 60_000;
    if (modeCacheVal !== "webhook") {
      // the webhook is right but the recorded mode may still say poll (e.g. after a one-off sync): /health reads it
      const km = await kvGetMany(env, ["bot_mode"]).catch(() => ({}));
      if (km.bot_mode !== "webhook") await kvSetMany(env, { bot_mode: "webhook" }).catch(() => {});
      modeCacheVal = "webhook";
      modeCacheAt = Date.now();
    }
    return { ok: true, pending: cur.pending_update_count || 0 };
  }
  const set = await tgRaw(
    env,
    "setWebhook",
    {
      url: desired,
      secret_token: env.WEBHOOK_SECRET,
      max_connections: 100,
      allowed_updates: BOT_ALLOWED_UPDATES,
      drop_pending_updates: false,
    },
    8000
  );
  if (!set.ok) return { ok: false, reason: `set_${set.code}`, desc: set.desc };
  await kvSetMany(env, { bot_mode: "webhook", bot_last_error: "" }).catch(() => {});
  modeCacheVal = "webhook";
  modeCacheAt = Date.now();
  webhookOkUntil = Date.now() + 5 * 60_000;
  return { ok: true, switched: true };
}

async function runScheduledCycleV2(env, ctx) {
  const wh = await ensureWebhook(env).catch((e) => ({ ok: false, reason: e?.message || "wh_error" }));
  await retryPendingStarPayments(env).catch(() => 0); // parked Stars payments (database was down when they arrived)
  await applyBotProfile(env).catch(() => null); // commands / descriptions, once per BOT_PROFILE_VERSION
  await captchaSweep(env).catch(() => null); // join captcha: expire unfinished pages, retry approvals (captcha.js)
  if (wh.ok) {
    await Promise.all([
      kickOutbox(env, null, 30, 3),
      kvSetMany(env, { bot_last_cycle_at: new Date().toISOString() }).catch(() => {}),
    ]);
    return { mode: "webhook", ...wh };
  }
  // Fallback: legacy webhook-free polling (only when webhook cannot be used).
  const legacy = await runScheduledCycle(env, ctx);
  if (env.DISPATCHER) await kickOutbox(env, null);
  return { mode: "poll", reason: wh.reason, ...legacy };
}

// ---------------------------------------------------------------------------
// Durable Object: one actor per user
// ---------------------------------------------------------------------------
export class CasperUserActor {
  constructor(state, env) {
    this.state = state;
    this.env = { ...env, __CASPER_ACTOR__: "1", __ACTOR_STORAGE__: state?.storage || null };
    this.chain = Promise.resolve();
  }

  serial(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  ctx() {
    const state = this.state;
    return {
      waitUntil(p) {
        const q = Promise.resolve(p).catch(() => {});
        try {
          state?.waitUntil?.(q);
        } catch {}
      },
      passThroughOnException() {},
    };
  }

  async fetch(request) {
    checkIsolateEpoch();
    const url = new URL(request.url);
    const ctx = this.ctx();

    infraAfter(this.env, ctx);
    if (url.pathname === "/actor/update") {
      let update = null;
      try {
        update = JSON.parse(await request.text());
      } catch {}
      if (!update) return new Response("bad update", { status: 400 });
      if (update.stopped_message_generation) { thinkCancel(update.stopped_message_generation); return new Response("ok"); } // outside the serial queue
      // Telegram re-delivers an update when the webhook was slow or failed: each update_id is answered once (stabSeen)
      if (await stabSeen(this, update.update_id)) return new Response("dup");
      try {
        await this.serial(() => handleUpdate(update, this.env, ctx));
      } catch (e) {
        const msg = String(e?.message || "update_failed").slice(0, 180);
        console.error("actor update failed:", msg);
        ctx.waitUntil(kvSet(this.env, "bot_last_error", `${new Date().toISOString()} · update error: ${msg}`));
        await stabFallbackReply(this.env, update); // never silence: a gentle Persian line instead
      }
      return new Response("ok");
    }

    if (url.pathname === "/actor/api") {
      const origUrl = request.headers.get("X-Casper-Orig-Url");
      if (!origUrl) return new Response("bad request", { status: 400 });
      const h = new Headers(request.headers);
      h.delete("X-Casper-Orig-Url");
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      const orig = new Request(origUrl, {
        method: request.method,
        headers: h,
        ...(hasBody ? { body: await request.arrayBuffer() } : {}),
      });
      const run = () => route(orig, this.env, ctx, true);
      // Writes are ordered per user; reads run concurrently.
      return request.method === "GET" ? run() : this.serial(run);
    }

    return new Response("not found", { status: 404 });
  }
}

// ---------------------------------------------------------------------------
// Durable Object: global priority dispatcher (outbox)
// ---------------------------------------------------------------------------
const DISPATCH_GLOBAL_PER_SEC = 25;
const DISPATCH_CHAT_GAP_MS = 350;
const DISPATCH_WAVE = 6;
const DISPATCH_SUBREQ_BUDGET = 42;
const DISPATCH_RUN_MS = 20_000;
const DISPATCH_MAX_ATTEMPTS = 6;

export class CasperDispatcher {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sql = state.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS q (id INTEGER PRIMARY KEY AUTOINCREMENT, prio INTEGER NOT NULL, chat TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, not_before INTEGER NOT NULL DEFAULT 0, dedup TEXT UNIQUE, src_id INTEGER, created INTEGER NOT NULL)"
    );
    this.sql.exec("CREATE INDEX IF NOT EXISTS q_due ON q (prio, not_before, id)");
    // dead letters: a message that failed DISPATCH_MAX_ATTEMPTS times is kept (newest 500) instead of being dropped,
    // so it can be inspected and re-queued (POST /requeue-dead) — nothing is silently lost.
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS dead (id INTEGER PRIMARY KEY AUTOINCREMENT, prio INTEGER NOT NULL, chat TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, last_error TEXT, at INTEGER NOT NULL)"
    );
    this.pauseUntil = 0;
    this.chatNext = new Map();
    this.running = null;
    this.stats = { sent: 0, failed: 0, blocked: 0, retried: 0, last_run_at: null, last_error: null };
  }

  rows(query, ...params) {
    return [...this.sql.exec(query, ...params)];
  }

  insert(items, srcIds = false) {
    const now = Date.now();
    let n = 0;
    for (const it of items || []) {
      const chat = String(it.chat ?? it.payload?.chat_id ?? "");
      if (!chat) continue;
      const payload = { chat_id: chat, ...(it.payload || {}) };
      const prio = Math.max(1, Math.min(3, Number(it.priority) || 2));
      this.sql.exec(
        "INSERT OR IGNORE INTO q (prio, chat, kind, payload, attempts, not_before, dedup, src_id, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        prio,
        chat,
        String(it.kind || "telegram_message"),
        JSON.stringify(payload),
        Number(it.attempts || 0),
        Number(it.not_before || 0),
        it.dedup ? String(it.dedup).slice(0, 120) : srcIds && it.src_id ? `sb:${it.src_id}` : null,
        srcIds && it.src_id ? Number(it.src_id) : null,
        now
      );
      n++;
    }
    return n;
  }

  // Tiny persisted flags (survive eviction). Degrades to memory where the storage KV API is absent.
  async flagGet(key) {
    const st = this.state.storage;
    if (typeof st.get !== "function") return this.mem?.[key] ?? null;
    return (await st.get(key)) ?? null;
  }
  async flagSet(key, val) {
    const st = this.state.storage;
    if (typeof st.put !== "function") {
      this.mem = this.mem || {};
      this.mem[key] = val;
      return;
    }
    if (val === null || val === undefined) await st.delete(key);
    else await st.put(key, val);
  }

  async arm(delayMs) {
    const at = Date.now() + Math.max(0, delayMs);
    const cur = await this.state.storage.getAlarm();
    if (!cur || cur > at) await this.state.storage.setAlarm(at);
  }

  async fetch(request) {
    checkIsolateEpoch();
    const url = new URL(request.url);
    if (url.pathname === "/enqueue" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const n = this.insert(Array.isArray(body.items) ? body.items : []);
      await this.arm(0);
      return J({ ok: true, queued: n });
    }
    if (url.pathname === "/kick") {
      if (url.searchParams.get("wait") === "1") {
        const before = this.stats.sent;
        await this.alarm();
        return J({ ok: true, sent: this.stats.sent - before });
      }
      await this.arm(0);
      return J({ ok: true });
    }
    if (url.pathname === "/requeue-dead" && request.method === "POST") {
      const dead = this.rows("SELECT * FROM dead ORDER BY id ASC LIMIT 200");
      for (const d of dead) {
        this.sql.exec("INSERT INTO q (prio, chat, kind, payload, attempts, not_before, created) VALUES (?, ?, ?, ?, 0, 0, ?)", d.prio, d.chat, d.kind, d.payload, Date.now());
        this.sql.exec("DELETE FROM dead WHERE id = ?", d.id);
      }
      if (dead.length) await this.arm(0);
      return J({ ok: true, requeued: dead.length });
    }
    if (url.pathname === "/bc-kick" && request.method === "POST") {
      this.bcActive = true;
      await this.flagSet("bcActive", 1);
      await this.arm(0);
      return J({ ok: true });
    }
    if (url.pathname === "/stats") {
      const lanes = this.rows("SELECT prio, COUNT(*) AS n FROM q GROUP BY prio");
      return J({
        ok: true,
        queued: Object.fromEntries(lanes.map((r) => [`p${r.prio}`, Number(r.n)])),
        paused_until: this.pauseUntil ? new Date(this.pauseUntil).toISOString() : null,
        broadcast: { active: !!this.bcActive, ...(this.bcStats || {}) },
        dead_letters: Number(this.rows("SELECT COUNT(*) AS n FROM dead")[0]?.n || 0),
        ...this.stats,
      });
    }
    return new Response("not found", { status: 404 });
  }

  async alarm() {
    if (this.running) return this.running;
    this.running = (async () => {
      const used = Number(await this.drain()) || 0;
      await this.broadcastSlice(used).catch((e) => {
        this.stats.last_error = `broadcast: ${String(e?.message || e).slice(0, 160)}`;
        // back off instead of spinning; an inactive lane is retried by the next kick / self-heal check
        return this.bcActive ? this.arm(30_000) : null;
      });
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  // P3 lane: one bounded slice of the active broadcast per alarm (shared engine, atomic leases),
  // after interactive / OTP / notice lanes had their turn. Re-arms itself until the broadcast is done.
  async broadcastSlice(used) {
    if (this.bcActive === undefined) this.bcActive = !!(await this.flagGet("bcActive"));
    const now = Date.now();
    if (!this.bcActive) {
      // self-heal at most once a minute (e.g. a broadcast started while this object was asleep)
      if (now - (this.bcCheckedAt || 0) < 60_000) return;
    }
    this.bcCheckedAt = now;
    const room = 48 - used - 9; // 50 subrequests per invocation on the free plan, minus the engine's fixed calls
    if (room < 3) return this.arm(1000);
    const r = await bcxRunBatch(this.env, BOT_BC_IO, { worker: "dsp", maxSends: Math.min(BCX_BATCH, room) });
    const st = (this.bcStats = this.bcStats || { sent: 0, blocked: 0, failed: 0, retried: 0, last_bid: null, last_at: null });
    st.sent += r.sent || 0;
    st.blocked += r.blocked || 0;
    st.failed += r.failed || 0;
    st.retried += r.retried || 0;
    st.last_bid = r.bid ?? st.last_bid;
    st.last_at = new Date().toISOString();
    if (r.idle) {
      this.bcActive = false;
      await this.flagSet("bcActive", null);
      return;
    }
    if (!this.bcActive) {
      this.bcActive = true;
      await this.flagSet("bcActive", 1);
    }
    return this.arm(r.done ? 500 : Math.max(250, Number(r.waitMs) || 1000));
  }

  async pullSupabase(budget) {
    if (budget <= 0) return { pulled: 0, used: 0 };
    try {
      const claimed = await dbRpc(this.env, "casper_claim_outbox", {
        p_limit: 60,
        p_worker_id: `dispatcher_${randomHex(4)}`,
        p_lease_sec: 90,
        p_max_priority: 3,
      });
      if (!Array.isArray(claimed) || !claimed.length) return { pulled: 0, used: 1 };
      this.insert(
        claimed.map((r) => ({
          chat: r.target_chat_id || r.payload?.chat_id,
          kind: r.kind,
          payload: r.payload,
          priority: r.priority || 2,
          attempts: r.attempts || 0,
          src_id: r.id,
        })),
        true
      );
      return { pulled: claimed.length, used: 1 };
    } catch {
      return { pulled: 0, used: 1 };
    }
  }

  async drain() {
    const env = this.env;
    const started = Date.now();
    const deadline = started + DISPATCH_RUN_MS;
    let sub = 0;
    const doneSrc = { sent: [], blocked: [] };
    const srcPatches = [];

    const local = Number(this.rows("SELECT COUNT(*) AS n FROM q")[0]?.n || 0);
    let pulledFull = false;
    if (local < 60) {
      const p = await this.pullSupabase(DISPATCH_SUBREQ_BUDGET - sub);
      sub += p.used;
      pulledFull = p.pulled >= 60;
    }

    const win = this.win || (this.win = { start: Date.now(), count: 0 });

    while (Date.now() < deadline && sub < DISPATCH_SUBREQ_BUDGET - 4) {
      const now = Date.now();
      if (now < this.pauseUntil) break;
      if (now - win.start >= 1000) {
        win.start = now;
        win.count = 0;
      }
      if (win.count >= DISPATCH_GLOBAL_PER_SEC) {
        await sleep(1000 - (now - win.start) + 5);
        continue;
      }
      const due = this.rows(
        "SELECT * FROM q WHERE not_before <= ? ORDER BY prio ASC, id ASC LIMIT 60",
        now
      );
      if (!due.length) break;

      const wave = [];
      const chatsInWave = new Set();
      const room = Math.min(
        DISPATCH_WAVE,
        DISPATCH_GLOBAL_PER_SEC - win.count,
        DISPATCH_SUBREQ_BUDGET - 4 - sub
      );
      for (const r of due) {
        if (wave.length >= room) break;
        if (chatsInWave.has(r.chat)) continue;
        if ((this.chatNext.get(r.chat) || 0) > now) continue;
        wave.push(r);
        chatsInWave.add(r.chat);
      }
      if (!wave.length) {
        const nextChat = Math.min(...due.map((r) => this.chatNext.get(r.chat) || now));
        await sleep(Math.max(20, Math.min(400, nextChat - now)));
        continue;
      }

      win.count += wave.length;
      sub += wave.length;
      await Promise.all(
        wave.map(async (r) => {
          let payload = {};
          try {
            payload = JSON.parse(r.payload);
          } catch {}
          const method = r.kind === "telegram_photo" ? "sendPhoto" : "sendMessage";
          const res = await tgRaw(env, method, payload, 8500);
          const t = Date.now();
          this.chatNext.set(r.chat, t + DISPATCH_CHAT_GAP_MS);
          if (res.ok) {
            this.stats.sent++;
            this.sql.exec("DELETE FROM q WHERE id = ?", r.id);
            if (r.src_id) doneSrc.sent.push(r.src_id);
            return;
          }
          if (res.code === 403 || /blocked|deactivated|chat not found/i.test(res.desc || "")) {
            this.stats.blocked++;
            this.sql.exec("DELETE FROM q WHERE id = ?", r.id);
            if (r.src_id) doneSrc.blocked.push(r.src_id);
            return;
          }
          if (res.code === 429) {
            const waitSec = Math.max(1, Math.min(60, Number(res.retry_after || 3)));
            this.pauseUntil = Math.max(this.pauseUntil, t + waitSec * 1000);
            this.sql.exec("UPDATE q SET not_before = ? WHERE id = ?", t + waitSec * 1000, r.id);
            this.stats.retried++;
            return;
          }
          const attempts = Number(r.attempts || 0) + 1;
          this.stats.last_error = String(res.desc || `TG ${res.code}`).slice(0, 180);
          if (attempts >= DISPATCH_MAX_ATTEMPTS) {
            this.stats.failed++;
            this.sql.exec("DELETE FROM q WHERE id = ?", r.id);
            if (!r.src_id) {
              this.sql.exec("INSERT INTO dead (prio, chat, kind, payload, last_error, at) VALUES (?, ?, ?, ?, ?, ?)", r.prio, r.chat, r.kind, r.payload, this.stats.last_error, t);
              this.sql.exec("DELETE FROM dead WHERE id <= (SELECT MAX(id) - 500 FROM dead)");
            }
            if (r.src_id) srcPatches.push({ id: r.src_id, status: "failed", attempts, last_error: this.stats.last_error });
            return;
          }
          const backoff = Math.min(300, Math.pow(3, attempts) * 2) * 1000;
          this.stats.retried++;
          if (r.src_id) {
            // Hand Supabase-owned rows back with their backoff so leases never overlap.
            this.sql.exec("DELETE FROM q WHERE id = ?", r.id);
            srcPatches.push({
              id: r.src_id,
              status: "pending",
              attempts,
              last_error: this.stats.last_error,
              next_retry_at: new Date(t + backoff).toISOString(),
            });
            return;
          }
          this.sql.exec("UPDATE q SET attempts = ?, not_before = ? WHERE id = ?", attempts, t + backoff, r.id);
        })
      );
    }

    // Mirror results of Supabase-originated rows back (batched).
    const nowIso = new Date().toISOString();
    const clear = { locked_by: null, locked_until: null, updated_at: nowIso };
    const patchIds = async (ids, body) => {
      if (!ids.length) return;
      await dbRequest(env, `casper_outbox?id=in.(${ids.join(",")})`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ ...body, ...clear }),
      }).catch(() => {});
    };
    await Promise.all([
      patchIds(doneSrc.sent, { status: "sent", sent_at: nowIso, last_error: null }),
      patchIds(doneSrc.blocked, { status: "blocked" }),
      ...srcPatches.map((p) =>
        patchIds([p.id], {
          status: p.status,
          attempts: p.attempts,
          last_error: p.last_error,
          ...(p.next_retry_at ? { next_retry_at: p.next_retry_at } : {}),
        })
      ),
    ]);

    this.stats.last_run_at = new Date().toISOString();

    const now = Date.now();
    const nextDue = this.rows("SELECT MIN(not_before) AS t FROM q")[0]?.t;
    if (nextDue !== null && nextDue !== undefined) {
      await this.arm(Math.max(this.pauseUntil - now, Number(nextDue) - now, 50));
    } else if (pulledFull) {
      await this.arm(200);
    }
    return sub;
  }
}

function resStatus(r) {
  return Number.isInteger(r?.status) ? r.status : 200;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function route(request, env, ctx, local = false) {
  const url = new URL(request.url);
  noteOrigin(env, url.origin, ctx);
  // per-IP anti-abuse on every public HTTP door (the Telegram webhook and the signed egress endpoint are not counted)
  if (!local && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/health")) && sgIpLimited(request, env, url.pathname)) {
    return new Response(JSON.stringify({ error: RETRY }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60" } });
  }

  // maintenance mode (maintenance.js): the Mini App page and the user API answer "updating" to everyone outside the allowlist
  if (!local && url.pathname === "/ops/maintenance") return mtOpsEndpoint(request, env);
  if (!local) {
    const mt = await mtHttpGate(request, env, url);
    if (mt) return mt;
  }

  if (!local && env.USER_ACTOR && isActorApiPath(url.pathname)) {
    const uid = peekRequestUserId(request);
    if (uid) {
      try {
        return await forwardToActor(request, env, uid);
      } catch (e) {
        console.error("actor forward failed:", String(e?.message || e).slice(0, 160));
        return J({ error: RETRY }, 503);
      }
    }
  }

  if (url.pathname.startsWith(GEMINI_EGRESS_ROUTE + "/")) return handleGeminiEgressEndpoint(request, env);
  if (url.pathname === "/ops/requeue-dead") return infraRequeueDead(request, env); // engineer only (infra.js)

  if (request.method === "GET") {
    if (url.pathname === "/health/egress") return sgHealthGate(request, env, url.pathname, () => handleGeminiEgressHealth(env));
    if (url.pathname === "/captcha") return handleCaptchaPage(env); // join captcha Mini App (captcha.js)
    if (url.pathname === "/health/captcha") return sgHealthGate(request, env, url.pathname, () => handleCaptchaHealth(env), async () => J({ ok: true, enabled: !!(await captchaConfig(env).catch(() => null))?.enabled }));
    if (url.pathname === "/health/ai") return sgHealthGate(request, env, url.pathname, () => handleGeminiProbe(request, env)); // engineer / admin only: a real model call
    if (url.pathname === "/app") {
      return new Response(APP_HTML, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://telegram.org",
        },
      });
    }
    if (url.pathname === "/health") return sgHealthGate(request, env, url.pathname, () => infraHealth(request, env, handleHealth));
    if (url.pathname === "/api/waitlist") return handleAppState(request, env, ctx);
    if (url.pathname === "/api/workspace/notes") return handleWorkspaceNotesList(request, env);
    if (url.pathname === "/api/workspace/relay") return handleWorkspaceRelayList(request, env);
    return new Response("ok", { status: 200 });
  }

  if (request.method === "POST" && url.pathname === "/api/captcha/start") return handleCaptchaStart(request, env, false);
  if (request.method === "POST" && url.pathname === "/api/captcha/refresh") return handleCaptchaStart(request, env, true);
  if (request.method === "POST" && url.pathname === "/api/captcha/verify") return handleCaptchaVerify(request, env);
  if (request.method === "POST" && url.pathname === "/api/me") return handleMe(request, env, ctx);
  if (request.method === "POST" && url.pathname === "/api/gfx") return handleGfxPrefs(request, env); // graphics memory (bot.pro.js)
  if (request.method === "POST" && url.pathname === "/api/invite") return handleInvite(request, env);
  if (request.method === "POST" && url.pathname === "/api/otp/send") return handleOtpSend(request, env);
  if (request.method === "POST" && url.pathname === "/api/otp/verify") return handleOtpVerify(request, env);
  if (request.method === "POST" && url.pathname === "/api/policy/sign") return handlePolicySign(request, env);
  if (request.method === "POST" && url.pathname === "/api/optout") return handleAppOptOut(request, env);
  if (request.method === "POST" && url.pathname === "/api/screening/submit") return handleScreeningSubmit(request, env, ctx);
  if (request.method === "POST" && url.pathname === "/api/workspace/notes") return handleWorkspaceNoteCreate(request, env);
  if (request.method === "POST" && url.pathname === "/api/workspace/analyze") return handleWorkspaceAnalyze(request, env);
  if (request.method === "POST" && url.pathname === "/api/workspace/relay") return handleWorkspaceRelaySend(request, env, ctx);
  if (request.method === "POST" && url.pathname === "/api/admin/self-test") return handleAdminSelfTest(request, env);
  if (request.method === "POST" && url.pathname === "/api/poll-now") return handlePollNow(request, env, ctx, url);
  if (request.method === "POST" && url.pathname === "/api/bc/kick") return handleBcKick(request, env, ctx, url);
  if (request.method === "POST" && url.pathname === "/api/bot/profile") return handleBotProfileApply(request, env);
  if (request.method === "POST" && url.pathname === "/api/app/bridge") return handleAppBridge(request, env);

  const delMatch = url.pathname.match(/^\/api\/workspace\/notes\/(\d+)$/);
  if (request.method === "DELETE" && delMatch) {
    return handleWorkspaceNoteDelete(request, env, Number(delMatch[1]));
  }

  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!env.WEBHOOK_SECRET || !constantTimeEqual(given || "", env.WEBHOOK_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  try {
    const rawHook = await readBoundedText(request, 65536);
    if (rawHook === null) return new Response("Payload too large", { status: 413 });
    let updateObj;
    try {
      updateObj = JSON.parse(rawHook);
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    if (env.USER_ACTOR && !local) {
      // the user's actor answers; when the Durable Object itself fails twice, the update is handled right here (no silence)
      const via = await stabDispatch(rawHook, updateObj, env, ctx);
      if (via !== "inline") return new Response("ok", { status: 200 });
    }
    try {
      await handleUpdate(updateObj, env, ctx);
    } catch (e) {
      console.error("inline update failed:", String(e?.message || "unknown").slice(0, 160));
      await stabFallbackReply(env, updateObj);
    }
    kickOutbox(env, ctx, 10, 3);
    return new Response("ok", { status: 200 });
  } catch (error) {
    console.error("webhook error:", error?.message || "unknown");
    return new Response("Temporary server error", { status: 500 });
  }
}

function fetchTimeoutSignal(ms) {
  try {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return AbortSignal.timeout(ms);
    }
  } catch {}
  return undefined;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A message effect (message_effect_id) is decoration: private chats only, and when Telegram refuses it (400: unknown or
// unavailable effect) the very same message is sent again without it — every path (direct, outbox, dispatcher) goes through here.
async function tgRaw(env, method, payload, timeoutMs = 9500) {
  if (payload && payload.message_effect_id !== undefined) {
    const { message_effect_id: effect, ...plain } = payload;
    if (!/^\d{1,20}$/.test(String(plain.chat_id ?? "")) || !effect) return tgRawOnce(env, method, plain, timeoutMs);
    const first = await tgRawOnce(env, method, payload, timeoutMs);
    if (first.ok || first.code !== 400) return first;
    return tgRawOnce(env, method, plain, timeoutMs);
  }
  return tgRawOnce(env, method, payload, timeoutMs);
}
async function tgRawOnce(env, method, payload, timeoutMs = 9500) {
  payload = rtlSafePayload(method, payload); // rtl_text.js: «/command» inside Persian text keeps its slash in front
  infraCount("bot.tg");
  if (!env.TELEGRAM_BOT_TOKEN) {
    return { ok: false, code: 500, result: null, desc: "TELEGRAM_BOT_TOKEN missing", retry_after: 0 };
  }
  try {
    const sig = fetchTimeoutSignal(timeoutMs);
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      ...(sig ? { signal: sig } : {}),
    });
    const d = await r.json().catch(() => ({}));
    return {
      ok: !!d.ok,
      code: d.error_code || r.status,
      result: d.result,
      desc: d.description || "",
      retry_after: d.parameters?.retry_after || 0,
    };
  } catch (e) {
    return { ok: false, code: 504, result: null, desc: e?.message || "telegram_timeout", retry_after: 0 };
  }
}

// ============================================================================
// Transactional Outbox Engine (Zero silent drops in webhook-free mode)
// ============================================================================

function outboxErrorNote(env, msg) {
  return kvSet(env, "bot_last_error", `${new Date().toISOString()} · ${String(msg || "").slice(0, 180)}`).catch(() => {});
}

async function enqueueOutboxKvFallback(env, row) {
  try {
    const raw = await kvGet(env, "outbox_fallback");
    const list = raw ? JSON.parse(raw) : [];
    const arr = Array.isArray(list) ? list : [];
    const nextId = Date.now() * 100 + Math.floor(Math.random() * 100);
    if (row.dedup_key && arr.some((x) => x.dedup_key === row.dedup_key)) return [row];
    const item = { id: nextId, ...row, created_at: new Date().toISOString() };
    arr.push(item);
    await kvSet(env, "outbox_fallback", JSON.stringify(arr.slice(-60)));
    return [item];
  } catch {
    return null;
  }
}

async function enqueueOutbox(env, chatId, kind, payload, dedupKey = null, priority = 2) {
  if (env.DISPATCHER) {
    const ok = await dispatcherEnqueue(env, [
      {
        chat: String(chatId),
        kind: String(kind || "telegram_message"),
        payload: { chat_id: String(chatId), ...(payload || {}) },
        priority: Math.max(1, Math.min(3, Number(priority) || 2)),
        ...(dedupKey ? { dedup: String(dedupKey).slice(0, 120) } : {}),
      },
    ]).catch(() => false);
    if (ok) return [{ id: null, lane: "edge", priority }];
  }
  const nowIso = new Date().toISOString();
  const row = {
    target_chat_id: String(chatId),
    kind: String(kind || "telegram_message"),
    payload: { chat_id: String(chatId), ...(payload || {}) },
    priority: Math.max(1, Math.min(3, Number(priority) || 2)),
    status: "pending",
    attempts: 0,
    next_retry_at: nowIso,
    ...(dedupKey ? { dedup_key: String(dedupKey).slice(0, 120) } : {}),
    updated_at: nowIso,
  };
  const path = dedupKey ? "casper_outbox?on_conflict=dedup_key" : "casper_outbox";
  try {
    return await dbRequest(env, path, {
      method: "POST",
      headers: {
        Prefer: dedupKey ? "resolution=ignore-duplicates,return=representation" : "return=representation",
      },
      body: JSON.stringify(row),
    });
  } catch (e) {
    if (e?.missingColumn === "priority") {
      const legacyRow = { ...row };
      delete legacyRow.priority;
      try {
        return await dbRequest(env, path, {
          method: "POST",
          headers: {
            Prefer: dedupKey ? "resolution=ignore-duplicates,return=representation" : "return=representation",
          },
          body: JSON.stringify(legacyRow),
        });
      } catch (e2) {
        if (e2?.missingTable) return enqueueOutboxKvFallback(env, legacyRow);
      }
    }
    if (e?.missingTable) {
      return enqueueOutboxKvFallback(env, row);
    }
    console.error("enqueueOutbox error:", e?.message || "unknown");
    return null;
  }
}

async function sendAndGuarantee(env, chatId, kind, payload, priority = 1) {
  const fullPayload = { chat_id: chatId, ...(payload || {}) };
  const direct = await tgRaw(env, "sendMessage", fullPayload, 8500);
  if (direct.ok) return direct.result;

  if (direct.code === 403 || /blocked|deactivated|chat not found/i.test(direct.desc || "")) {
    throw new Error(direct.desc || `Telegram ${direct.code}`);
  }
  await outboxErrorNote(env, `direct send failed (${direct.code}): ${direct.desc}`);
  await enqueueOutbox(env, chatId, kind, payload, null, priority);
  return null;
}

async function drainOutboxKvFallback(env, limit = 10) {
  try {
    const raw = await kvGet(env, "outbox_fallback");
    if (!raw) return { attempted: 0, sent: 0 };
    const list = JSON.parse(raw);
    if (!Array.isArray(list) || !list.length) return { attempted: 0, sent: 0 };
    const now = Date.now();
    let attempted = 0;
    let sent = 0;
    let changed = false;
    for (const item of list) {
      if (attempted >= limit) break;
      if (item.status !== "pending") continue;
      if (item.next_retry_at && Date.parse(item.next_retry_at) > now + 5000) continue;
      attempted++;
      const method = item.kind === "telegram_photo" ? "sendPhoto" : "sendMessage";
      const r = await tgRaw(env, method, item.payload || {}, 8500);
      changed = true;
      if (r.ok) {
        sent++;
        item.status = "sent";
        item.sent_at = new Date().toISOString();
        item.last_error = null;
      } else if (r.code === 403 || /blocked|deactivated|chat not found/i.test(r.desc || "")) {
        item.status = "blocked";
        item.attempts = Number(item.attempts || 0) + 1;
        item.last_error = String(r.desc || `TG ${r.code}`).slice(0, 180);
      } else {
        item.attempts = Number(item.attempts || 0) + 1;
        item.status = item.attempts >= 6 ? "failed" : "pending";
        item.next_retry_at = new Date(now + Math.min(300, Math.pow(3, item.attempts) * 5) * 1000).toISOString();
        item.last_error = String(r.desc || `TG ${r.code}`).slice(0, 180);
      }
      item.updated_at = new Date().toISOString();
    }
    if (changed) {
      await kvSet(env, "outbox_fallback", JSON.stringify(list.slice(-60))).catch(() => {});
    }
    return { attempted, sent };
  } catch {
    return { attempted: 0, sent: 0 };
  }
}

async function drainOutbox(env, limit = 25, maxPriority = 3) {
  if (Date.now() < globalTgPauseUntil) {
    return { attempted: 0, sent: 0, paused: true };
  }
  const nowIso = new Date(Date.now() + 5000).toISOString();
  let rows = null;
  let tableMissing = false;
  let claimedByRpc = false;

  try {
    const claimed = await dbRpc(env, "casper_claim_outbox", {
      p_limit: Math.max(1, Math.min(100, Number(limit) || 25)),
      p_worker_id: `bot_${randomHex(4)}`,
      p_lease_sec: 45,
      p_max_priority: Math.max(1, Math.min(3, Number(maxPriority) || 3)),
    });
    if (Array.isArray(claimed)) {
      rows = claimed;
      claimedByRpc = true;
    }
  } catch (e) {
    if (e?.missingTable) tableMissing = true;
    else if (!e?.missingRpc && !e?.missingColumn && e?.status !== 404 && e?.status !== 400) {
      rows = null;
    }
  }

  if (!tableMissing && rows === null) {
    try {
      rows = await dbRequest(
        env,
        `casper_outbox?status=eq.pending&next_retry_at=lte.${encodeURIComponent(nowIso)}&select=*&order=id.asc&limit=${limit}`,
        { method: "GET" }
      );
    } catch (e) {
      if (e?.missingTable) tableMissing = true;
      else rows = null;
    }
  }
  if (tableMissing) return drainOutboxKvFallback(env, limit);
  if (!Array.isArray(rows) || !rows.length) return { attempted: 0, sent: 0 };

  let sent = 0;
  const clearLock = claimedByRpc ? { locked_by: null, locked_until: null } : {};

  await mapLimit(rows, 8, async (item) => {
    const now = Date.now();
    if (now < globalTgPauseUntil) {
      await dbRequest(env, `casper_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "pending",
          next_retry_at: new Date(globalTgPauseUntil).toISOString(),
          ...clearLock,
          updated_at: new Date(now).toISOString(),
        }),
      }).catch(() => {});
      return;
    }

    const method = item.kind === "telegram_photo" ? "sendPhoto" : "sendMessage";
    const r = await tgRaw(env, method, item.payload || {}, 8500);
    const doneAt = Date.now();
    if (r.ok) {
      sent++;
      await dbRequest(env, `casper_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "sent",
          sent_at: new Date(doneAt).toISOString(),
          last_error: null,
          ...clearLock,
          updated_at: new Date(doneAt).toISOString(),
        }),
      }).catch(() => {});
    } else if (r.code === 403 || /blocked|deactivated|chat not found/i.test(r.desc || "")) {
      await dbRequest(env, `casper_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "blocked",
          attempts: Number(item.attempts || 0) + 1,
          last_error: String(r.desc || `TG ${r.code}`).slice(0, 200),
          ...clearLock,
          updated_at: new Date(doneAt).toISOString(),
        }),
      }).catch(() => {});
    } else if (r.code === 429) {
      const waitSec = Math.max(2, Math.min(45, Number(r.retry_after || 3)));
      globalTgPauseUntil = Math.max(globalTgPauseUntil, doneAt + waitSec * 1000);
      await dbRequest(env, `casper_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "pending",
          next_retry_at: new Date(doneAt + waitSec * 1000).toISOString(),
          last_error: `429 retry_after=${waitSec}s`,
          ...clearLock,
          updated_at: new Date(doneAt).toISOString(),
        }),
      }).catch(() => {});
    } else {
      const nextAttempts = Number(item.attempts || 0) + 1;
      const dead = nextAttempts >= 6;
      const backoffSec = Math.min(300, Math.pow(3, nextAttempts) * 5);
      await dbRequest(env, `casper_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: dead ? "failed" : "pending",
          attempts: nextAttempts,
          next_retry_at: new Date(doneAt + backoffSec * 1000).toISOString(),
          last_error: String(r.desc || `TG ${r.code}`).slice(0, 200),
          ...clearLock,
          updated_at: new Date(doneAt).toISOString(),
        }),
      }).catch(() => {});
    }
  });

  return { attempted: rows.length, sent };
}

// ============================================================================
// Channel Membership Verification (@CaspierChannel)
// ============================================================================

function normalizeChannelRef(rawInput) {
  let raw = String(rawInput || DEFAULT_CHANNEL).trim();
  if (!raw) return DEFAULT_CHANNEL;
  if (/^-?\d{5,20}$/.test(raw)) return raw;
  raw = raw.replace(/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\//i, "");
  raw = raw.replace(/^(?:t\.me|telegram\.me)\//i, "");
  raw = raw.split(/[?#]/)[0].split("/")[0].trim();
  if (!raw || raw.startsWith("+")) return DEFAULT_CHANNEL;
  return raw.startsWith("@") ? raw : `@${raw}`;
}

async function resolveChannelConfig(env) {
  const envVal = env.REQUIRED_CHANNEL ? normalizeChannelRef(env.REQUIRED_CHANNEL) : null;
  const kv = await getKvConfig(env).catch(() => ({}));
  const kvVal = kv.required_channel !== undefined ? kv.required_channel : chKvCache;
  const rawKv = kvVal && String(kvVal).trim() ? normalizeChannelRef(kvVal) : null;
  const cleanKv = rawKv && rawKv.toLowerCase() === "@yourcaspier" ? null : rawKv;
  const chatId = cleanKv || envVal || DEFAULT_CHANNEL;
  const isNumeric = /^-?\d+$/.test(chatId);
  const handle = isNumeric ? normalizeChannelRef(env.CHANNEL_HANDLE || env.REQUIRED_CHANNEL || DEFAULT_CHANNEL) : chatId;
  const url = validHttpsUrl(env.CHANNEL_URL) || `https://t.me/${handle.replace(/^@/, "")}`;
  return { chatId, handle, url };
}

function channelHandle(env) {
  const rawKv = chKvCache && String(chKvCache).trim() ? normalizeChannelRef(chKvCache) : null;
  const cleanKv = rawKv && rawKv.toLowerCase() === "@yourcaspier" ? null : rawKv;
  return normalizeChannelRef(cleanKv || env.REQUIRED_CHANNEL || DEFAULT_CHANNEL);
}

function channelUrl(env) {
  const h = channelHandle(env).replace(/^@/, "");
  return validHttpsUrl(env.CHANNEL_URL) || `https://t.me/${h}`;
}

function isAdminUser(env, userId) {
  const ids = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
  return ids.includes(String(userId));
}

function isActiveMemberStatus(result) {
  const st = result?.status || "";
  return (
    st === "member" ||
    st === "administrator" ||
    st === "creator" ||
    (st === "restricted" && result?.is_member !== false)
  );
}

async function checkChannelMembership(env, userId, bypassCache = false) {
  const cfg = await resolveChannelConfig(env);
  const key = `${cfg.chatId}:${String(userId)}`;

  if (!bypassCache) {
    const cached = channelCache.get(key);
    if (cached) {
      return cached.ok
        ? { ok: true, status: cached.status, channel: cfg.handle, url: cfg.url }
        : { ok: false, apiError: false, status: cached.status || "left", channel: cfg.handle, url: cfg.url };
    }
  }

  const runProbe = async () => {
    const uidArg = /^\d+$/.test(String(userId)) ? Number(userId) : String(userId);
    let targetChat = channelResolvedIdCache.get(cfg.chatId) || cfg.chatId;
    let r = await tgRaw(env, "getChatMember", { chat_id: targetChat, user_id: uidArg }, 6500);

    if (!r.ok && r.code === 400 && /chat not found/i.test(r.desc || "") && targetChat === cfg.chatId) {
      const chatInfo = await tgRaw(env, "getChat", { chat_id: cfg.chatId }, 5000);
      if (chatInfo.ok && chatInfo.result?.id) {
        targetChat = chatInfo.result.id;
        channelResolvedIdCache.set(cfg.chatId, targetChat);
        r = await tgRaw(env, "getChatMember", { chat_id: targetChat, user_id: uidArg }, 6500);
      }
    }

    if (!r.ok && (bypassCache || r.code >= 500 || r.code === 429)) {
      await sleep(r.code === 429 ? Math.min(700, Number(r.retry_after || 1) * 300) : 220);
      r = await tgRaw(env, "getChatMember", { chat_id: targetChat, user_id: uidArg }, 6500);
    }

    if (!r.ok) {
      const configError =
        r.code === 403 ||
        /member list is inaccessible|chat not found|bot is not a member|not enough rights|CHANNEL_INVALID/i.test(
          r.desc || ""
        );
      return {
        ok: false,
        status: "unknown",
        apiError: true,
        configError,
        code: r.code,
        reason: r.desc || `tg_${r.code}`,
        channel: cfg.handle,
        url: cfg.url,
      };
    }

    if (!isActiveMemberStatus(r.result) && bypassCache) {
      await sleep(240);
      const retry = await tgRaw(env, "getChatMember", { chat_id: targetChat, user_id: uidArg }, 6500);
      if (retry.ok) r = retry;
    }

    const st = r.result?.status || "";
    if (isActiveMemberStatus(r.result)) {
      channelCache.set(key, { ok: true, status: st }, 90_000);
      return { ok: true, status: st, channel: cfg.handle, url: cfg.url };
    }

    channelCache.set(key, { ok: false, status: st || "left" }, 8_000);
    return { ok: false, apiError: false, status: st || "left", channel: cfg.handle, url: cfg.url };
  };

  if (bypassCache) {
    channelCache.delete(key);
    return runProbe();
  }
  return singleFlight(channelInFlight, key, runProbe);
}

async function sendChannelGate(env, chatId, name, customLead = "", memberResult = null, userId = null) {
  const ch = memberResult?.channel || channelHandle(env);
  const url = memberResult?.url || channelUrl(env);
  const lead = customLead || `👋 ${name ? `${name} عزیز، ` : ""}پیش از آغاز مسیر در کاسپیر`;
  const diagNote =
    memberResult?.apiError && userId && isAdminUser(env, userId)
      ? `\n\n🛠 تشخیص خطای ادمین (${memberResult.code || "ERR"}): ${memberResult.reason}`
      : memberResult?.apiError
        ? "\n\n⏳ استعلام وضعیت عضویت با تاخیر موقت روبه‌رو شده است؛ چند ثانیه بعد دوباره دکمه‌ی «بررسی و ادامه» رو بزن."
        : "";
  return sendMessage(
    env,
    chatId,
    `${lead}\n\n` +
      `🛡 برای ورود به مراحل گزینش، ارتباط با تیم و دریافت نسخه‌های رسمی کاسپیر، حضور در کانال رسمی الزامی است:\n\n` +
      `📢 ${ch}\n\n` +
      "👇 بعد از عضویت، دکمه‌ی زیر رو بزن تا همون لحظه ادامه بدیم." +
      diagNote,
    {
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [{ text: `📢 عضویت در کانال رسمی (${ch})`, url }],
          [{ text: "✅ عضو شدم · بررسی و ادامه", callback_data: "casper_check_channel" }],
        ],
      },
    }
  );
}

// ============================================================================
// Health & Webhook-Free Polling + Scheduled Cycle
// ============================================================================

let chKvCache = null;
let chKvCacheAt = 0;

async function runScheduledCycle(env, ctx) {
  const [pollRes, outboxRes] = await Promise.all([
    pollLoop(env, { budgetMs: 18500, maxLoops: 12 }, ctx),
    drainOutbox(env, 30, 3),
  ]);
  await kvSetMany(env, {
    bot_last_cycle_at: new Date().toISOString(),
    bot_last_cycle_processed: Number(pollRes?.processed || 0) + Number(outboxRes?.sent || 0),
  }).catch(() => {});
  return { pollRes, outboxRes };
}

async function handleHealth(env) {
  try {
    const kv = await kvGetMany(env, [
      "bot_mode",
      "bot_poll_at",
      "bot_last_error",
      "tg_offset",
      "app_download_url",
      "public_url",
      "required_channel",
      "main_app_release_mode",
      "daily_admission_cap",
      "intake_phase",
    ]).catch(() => ({}));
    if (kv.required_channel !== undefined) {
      chKvCache = kv.required_channel;
      chKvCacheAt = Date.now();
    }
    const mode = kv.bot_mode || env.BOT_MODE || "poll";
    const pollAt = kv.bot_poll_at || null;
    const pollFresh = !!(pollAt && Date.now() - Date.parse(pollAt) < 180_000);
    const cfg = await resolveChannelConfig(env);
    const [appUrl, outboxPending, edge] = await Promise.all([
      resolveAppUrl(env).catch(() => null),
      tableCount(env, "casper_outbox", "status=eq.pending").catch(() => 0),
      dispatcherStats(env),
    ]);
    return J({
      ok: true,
      mode,
      bot_alive: mode === "webhook" || pollFresh,
      poll_at: pollAt,
      last_error: kv.bot_last_error || null,
      outbox_pending: outboxPending,
      runtime: env.USER_ACTOR && env.DISPATCHER ? "edge-v2" : "legacy",
      edge_dispatcher: edge,
      offset: Number(kv.tg_offset || 0),
      required_channel: cfg.handle,
      channel_url: cfg.url,
      app_url: appUrl,
      release_mode: kv.main_app_release_mode || "pre_launch_curated",
      intake_phase: kv.intake_phase === "screening_open" ? "screening_open" : "verify_only",
      daily_cap: resolveDailyCap(kv.daily_admission_cap),
      gemini_configured: Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 10),
      upstream_egress: geminiEgressOn(env) ? GEMINI_EGRESS_HINT : "direct",
      public_url: env.PUBLIC_URL || kv.public_url || urlCache || null,
    });
  } catch (e) {
    return J({ ok: false, error: e?.message || "health error" }, 500);
  }
}

async function handlePollNow(request, env, ctx, url) {
  try {
    const adminSyncToken = request.headers.get("X-Admin-Sync") || "";
    const webhookSecretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    let authorized = false;

    if (env.ADMIN_SESSION_SECRET && env.ADMIN_SESSION_SECRET.length >= 24 && adminSyncToken) {
      const payload = await verifyToken(env.ADMIN_SESSION_SECRET, adminSyncToken);
      const nowSec = Math.floor(Date.now() / 1000);
      if (payload && payload.k === "admin_sync" && Number.isFinite(payload.e) && payload.e >= nowSec) {
        authorized = true;
      }
    }
    if (!authorized && env.WEBHOOK_SECRET && webhookSecretHeader) {
      if (constantTimeEqual(webhookSecretHeader, env.WEBHOOK_SECRET)) {
        authorized = true;
      }
    }
    if (!authorized) {
      return J({ error: "دسترسی مجاز نیست." }, 401);
    }

    const isAsyncRelay = url?.searchParams?.get("async") === "1";
    const isDrainOnly = url?.searchParams?.get("drain") === "1";
    const reqMaxPrio = Math.max(1, Math.min(3, Number(url?.searchParams?.get("priority") || 3)));
    const reqBudget = Math.min(18000, Math.max(3000, Number(url?.searchParams?.get("budget") || 13500)));

    if (isDrainOnly && env.DISPATCHER) {
      // Run one dispatcher pass inline so admin-to-user relays stay instant.
      const r = await dispatcherStub(env).fetch("https://dispatcher.internal/kick?wait=1", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      return J({ ok: true, drain_only: true, lane: "edge_dispatcher", outbox_attempted: d.sent || 0, outbox_sent: d.sent || 0 });
    }

    if (isAsyncRelay && !(await webhookLocked(env))) {
      const kvm = await kvGetMany(env, ["bot_mode"]).catch(() => ({}));
      if (kvm.bot_mode === "webhook") {
        kickOutbox(env, ctx, 25, 3);
        return J({ ok: true, mode: "webhook", skipped_poll: true }, 202);
      }
    }

    if (isDrainOnly) {
      const ob = await drainOutbox(env, 30, reqMaxPrio);
      return J({ ok: true, drain_only: true, outbox_attempted: ob.attempted, outbox_sent: ob.sent });
    }

    if (isAsyncRelay) {
      modeCacheVal = "poll";
      modeCacheAt = Date.now();
      const job = Promise.all([
        pollLoop(env, { budgetMs: reqBudget, forcePoll: true }, ctx),
        drainOutbox(env, 25, 3),
      ]).catch(async (e) => {
        const msg = String(e?.message || "relay_error").slice(0, 200);
        console.error("poll relay error:", msg);
        await kvSet(env, "bot_last_error", `${new Date().toISOString()} · ${msg}`).catch(() => {});
      });
      if (ctx?.waitUntil) ctx.waitUntil(job);
      else await job;
      return J({ ok: true, queued: true }, 202);
    }

    // ?mode=webhook — «برگردوندن به حالت سریع»: clear any poll lock and register the webhook now
    if (url?.searchParams?.get("mode") === "webhook") {
      await kvSetMany(env, { bot_mode_lock: "", bot_mode_lock_until: "" });
      webhookOkUntil = 0;
      const wh = await ensureWebhook(env, true);
      return J({ ok: !!wh.ok, mode: wh.ok ? "webhook" : "poll", webhook: wh }, wh.ok ? 200 : 502);
    }
    // ?emergency=1 — «حالت اضطراری بدون وب‌هوک»: polling only, slow, expires by itself after 2 hours
    const emergency = url?.searchParams?.get("emergency") === "1";
    const locked = emergency || (await webhookLocked(env));
    await tgRaw(env, "deleteWebhook", { drop_pending_updates: false }); // getUpdates only works without a webhook
    webhookOkUntil = 0;
    if (emergency) await setPollLock(env);
    modeCacheVal = "poll";
    modeCacheAt = Date.now();
    const [res, ob] = await Promise.all([
      pollLoop(env, { budgetMs: 8000, maxLoops: 3, timeoutSec: 0, forcePoll: true }, ctx),
      drainOutbox(env, 25, 3),
    ]);
    // a one-off sync: put the fast webhook straight back (no lock is ever set here)
    const wh = locked ? { ok: false, reason: "locked_poll" } : await ensureWebhook(env, true).catch((e) => ({ ok: false, reason: e?.message || "wh_error" }));
    return J({ ok: true, ...res, outbox_attempted: ob.attempted, outbox_sent: ob.sent, mode: wh.ok ? "webhook" : "poll", emergency, ...(emergency ? { lock_until: new Date(Date.now() + BOT_POLL_LOCK_MS).toISOString() } : {}) });
  } catch (e) {
    console.error("poll-now error:", e?.message || "unknown");
    return J({ error: e?.message || "خطا در بررسی صف پیام‌ها" }, 500);
  }
}

let activePollPromise = null;
let modeCacheVal = null;
let modeCacheAt = 0;

async function processUpdatesConcurrently(ups, env, ctx) {
  const byUser = new Map();
  for (const u of ups) {
    const uid = String(u.message?.from?.id || u.callback_query?.from?.id || u.pre_checkout_query?.from?.id || u.message_reaction?.user?.id || `u_${u.update_id}`);
    if (!byUser.has(uid)) byUser.set(uid, []);
    byUser.get(uid).push(u);
  }
  let count = 0;
  await mapLimit([...byUser.values()], 20, async (userUps) => {
    for (const u of userUps) {
      try {
        await handleUpdate(u, env, ctx);
        count++;
      } catch (e) {
        const msg = String(e?.message || "update_failed").slice(0, 180);
        console.error("update failed:", msg);
        await kvSet(env, "bot_last_error", `${new Date().toISOString()} · update error: ${msg}`).catch(() => {});
      }
    }
  });
  return count;
}

async function pollLoop(env, opts = {}, ctx = null) {
  if (!env.TELEGRAM_BOT_TOKEN) return { processed: 0, offset: 0, skipped: "no_token" };
  if (activePollPromise) {
    if (opts.forcePoll) {
      await Promise.race([activePollPromise, sleep(1500)]).catch(() => {});
    }
    if (activePollPromise) return { processed: 0, offset: 0, skipped: "busy" };
  }

  const run = (async () => {
    const budget = Number(opts.budgetMs || env.POLL_BUDGET_MS || 18000);
    const maxLoops = Number(opts.maxLoops || 12);
    const t0 = Date.now();
    const deadline = t0 + budget;
    const owner = `w_${randomHex(6)}`;

    const kv = await kvGetMany(env, [
      "bot_mode",
      "tg_offset",
      "bot_poll_at",
      "public_url",
      "app_download_url",
      "required_channel",
      "tg_poll_lease",
    ]).catch(() => ({}));

    if (kv.public_url && !env.PUBLIC_URL) urlCache = kv.public_url.replace(/\/$/, "");
    if (kv.app_download_url !== undefined) {
      appUrlCache = validHttpsUrl(kv.app_download_url);
      appUrlCacheAt = t0;
    }
    if (kv.required_channel !== undefined) {
      chKvCache = kv.required_channel;
      chKvCacheAt = t0;
    }

    const kvMode = kv.bot_mode || null;
    if (kvMode) {
      modeCacheVal = kvMode;
      modeCacheAt = t0;
    }
    const mode = opts.forcePoll ? "poll" : kvMode || env.BOT_MODE || "poll";
    if (mode === "webhook") return { processed: 0, offset: 0, skipped: "webhook" };

    if (!opts.forcePoll && kv.tg_poll_lease) {
      try {
        const curLease = JSON.parse(kv.tg_poll_lease);
        if (curLease && Number(curLease.exp || 0) > Date.now() && curLease.owner !== owner) {
          return { processed: 0, offset: Number(kv.tg_offset || 0) || 0, skipped: "leased" };
        }
      } catch {}
    }

    await kvSet(
      env,
      "tg_poll_lease",
      JSON.stringify({ owner, exp: Date.now() + Math.min(24_000, budget + 3000) })
    ).catch(() => {});

    let offset = Number(kv.tg_offset || 0) || 0;
    const initialOffset = offset;
    const lastPollMs = kv.bot_poll_at ? Date.parse(kv.bot_poll_at) : 0;
    let pollMarked = false;
    let cleared = false;
    let loops = 0;
    let processed = 0;

    try {
      while (loops < maxLoops && Date.now() < deadline - 1800) {
        loops++;
        const remainSec = Math.floor((deadline - Date.now()) / 1000) - 2;
        const secs =
          opts.timeoutSec !== undefined
            ? Math.max(0, Math.min(5, Number(opts.timeoutSec)))
            : Math.max(0, Math.min(5, remainSec));

        const r = await tgRaw(
          env,
          "getUpdates",
          {
            offset,
            timeout: secs,
            limit: 100,
            allowed_updates: BOT_ALLOWED_UPDATES,
          },
          (secs + 5) * 1000
        );

        if (!r.ok && r.code === 409 && !cleared) {
          cleared = true;
          await tgRaw(env, "deleteWebhook", { drop_pending_updates: false }, 5000);
          continue;
        }
        if (!r.ok) {
          const errTxt = `getUpdates ${r.code}: ${r.desc || "failed"}`;
          console.error(errTxt);
          await kvSet(env, "bot_last_error", `${new Date().toISOString()} · ${errTxt.slice(0, 180)}`).catch(() => {});
          return { processed, offset, error: r.desc || `tg_${r.code}` };
        }

        const ups = r.result || [];
        if (!ups.length) {
          if (secs <= 0) break;
          continue;
        }

        for (const u of ups) {
          offset = Math.max(offset, u.update_id + 1);
        }
        // Persist offset immediately so crashes/timeouts cannot cause duplicate delivery
        await kvSetMany(env, {
          tg_offset: offset,
          bot_poll_at: new Date().toISOString(),
          bot_last_error: "",
        }).catch(() => {});
        pollMarked = true;

        processed += await processUpdatesConcurrently(ups, env, ctx);
      }

      if (!pollMarked && (!lastPollMs || Date.now() - lastPollMs > 25_000 || offset !== initialOffset)) {
        await kvSetMany(env, {
          ...(offset !== initialOffset ? { tg_offset: offset } : {}),
          bot_poll_at: new Date().toISOString(),
        }).catch(() => {});
      }
      return { processed, offset };
    } finally {
      await kvSet(env, "tg_poll_lease", JSON.stringify({ owner, exp: 0 })).catch(() => {});
    }
  })();

  activePollPromise = run;
  try {
    return await run;
  } finally {
    if (activePollPromise === run) activePollPromise = null;
  }
}

// ============================================================================
// Multi-Stage Screening & Hybrid Verification Engine
// ============================================================================

const SCREENING_STEPS = [
  {
    stage: "q_goal",
    key: "screening_goal",
    num: "۱ از ۳",
    title: "هدف مشخص شما از عضویت در کاسپیر",
    prompt:
      "🎯 گام ۱ از ۳ — هدف مشخص\n\n" +
      "با زبان ساده و روشن بنویسید دقیقاً چه چیزی را می‌خواهید با کاسپیر بسازید، منظم کنید یا پیش ببرید؛ اولین کاربرد واقعی آن برایتان چیست؟",
    minLen: 16,
    minWords: 3,
  },
  {
    stage: "q_motivation",
    key: "screening_motivation",
    num: "۲ از ۳",
    title: "انگیزه واقعی و چرایی حضور",
    prompt:
      "💡 گام ۲ از ۳ — انگیزه و چرایی\n\n" +
      "چه چالش، تجربه یا نیاز واقعی باعث شده امروز به سراغ کاسپیر بیایید و چرا حل کردن آن برایتان اولویت دارد؟",
    minLen: 18,
    minWords: 4,
  },
  {
    stage: "q_commitment",
    key: "screening_commitment",
    num: "۳ از ۳",
    title: "تعهد و نحوه مشارکت در دوره گزینشی",
    prompt:
      "🤝 گام ۳ از ۳ — تعهد و همراهی\n\n" +
      "به دلیل حفظ کیفیت، پذیرش روزانه بین ۰ تا حداکثر ۳ نفر است. در هفته چند ساعت همراهی عملی دارید و چه بازخورد یا ارزشی به جمع می‌افزایید؟",
    minLen: 14,
    minWords: 3,
  },
];

function nextStepForStage(stage) {
  if (stage === "q_evidence") return SCREENING_STEPS[2];
  return SCREENING_STEPS.find((s) => s.stage === stage) || null;
}

function normalizeFa(text) {
  return String(text || "")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[\u200c\u200f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeWords(text) {
  return normalizeFa(text)
    .toLowerCase()
    .replace(/[.,،؛:!?؟()\[\]«»"'\-_/\\|]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function jaccardSimilarity(a, b) {
  const sa = new Set(tokenizeWords(a));
  const sb = new Set(tokenizeWords(b));
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const w of sa) {
    if (sb.has(w)) inter++;
  }
  return inter / Math.max(1, sa.size + sb.size - inter);
}

function isLowQualitySpamText(raw) {
  const norm = normalizeFa(raw);
  if (!norm) return true;
  if (/(.)\1{4,}/.test(norm)) return true;
  if (/^(qwerty|asdfgh|zxcvbn|ضصثقف|شسیبل|12345|۰۱۲۳۴)/i.test(norm.replace(/\s+/g, ""))) return true;
  const words = tokenizeWords(norm);
  if (words.length < 3) return true;
  const uniq = new Set(words);
  if (uniq.size / words.length < 0.45 && words.length >= 5) return true;
  const fillerRe = /^(?:تست|آزمایشی?|سلام|خوبه|خوب|خیلی|عالیه|عالی|ندارم|هیچی|نمیدونم|نمی‌دانم|همینجوری|باشه|حالا|ببینیم|میشه|می‌شه|چیزی|فعلا|انشاالله|انشالله|test|ok|hi|none|nothing)+$/;
  const fillerHits = words.filter((w) => fillerRe.test(w)).length;
  if (words.length <= 5 && fillerHits === words.length) return true;
  if (fillerHits / words.length >= 0.55) return true;
  return false;
}

function validateScreeningAnswer(step, rawText, otherTexts = []) {
  const txt = String(rawText || "").replace(/\s+/g, " ").trim();
  if (txt.length < step.minLen) {
    return {
      ok: false,
      error: `پاسخ این بخش باید حداقل ${fa(step.minLen)} نویسه و دارای توضیح مشخص باشد.`,
    };
  }
  if (/(.)\1{4,}/.test(normalizeFa(txt))) {
    return { ok: false, error: "پاسخ نامعتبر یا تکراری است؛ لطفاً توضیح واقعی و روشن بنویسید." };
  }
  if (/^(qwerty|asdfgh|zxcvbn|ضصثقف|شسیبل|12345|۰۱۲۳۴)/i.test(normalizeFa(txt).replace(/\s+/g, ""))) {
    return { ok: false, error: "پاسخ نامفهوم است؛ لطفاً توضیح واقعی به زبان روشن بنویسید." };
  }
  const words = tokenizeWords(txt);
  const uniq = new Set(words);
  if (words.length < step.minWords || uniq.size < Math.max(2, step.minWords - 1)) {
    return {
      ok: false,
      error: `لطفاً با جزئیات بیشتری بنویسید (حداقل ${fa(step.minWords)} واژه معنادار).`,
    };
  }
  for (const prev of otherTexts) {
    if (!prev) continue;
    if (normalizeFa(prev).toLowerCase() === normalizeFa(txt).toLowerCase() || jaccardSimilarity(prev, txt) >= 0.72) {
      return { ok: false, error: "پاسخ تکراری قابل قبول نیست؛ هر پرسش نیاز به پاسخ مستقل دارد." };
    }
  }
  return { ok: true, value: txt.slice(0, 1200) };
}

function analyzeDeterministicSignals(row) {
  const g = normalizeFa(row.screening_goal);
  const m = normalizeFa(row.screening_motivation);
  const c = normalizeFa(row.screening_commitment);

  const gWords = tokenizeWords(g);
  const mWords = tokenizeWords(m);
  const cWords = tokenizeWords(c);
  const combinedWords = [...gWords, ...mWords, ...cWords];
  const uniqCombined = new Set(combinedWords);

  const dupGM = jaccardSimilarity(g, m);
  const dupMC = jaccardSimilarity(m, c);
  const dupGC = jaccardSimilarity(g, c);

  const isSpam =
    isLowQualitySpamText(g) ||
    isLowQualitySpamText(m) ||
    isLowQualitySpamText(c) ||
    dupGM >= 0.72 ||
    dupMC >= 0.72 ||
    dupGC >= 0.72 ||
    (combinedWords.length >= 12 && uniqCombined.size / combinedWords.length < 0.42);

  // Pillar 1: Goal Clarity (0..35)
  let goalPts = 0;
  const gUniq = new Set(gWords).size;
  if (gWords.length >= 12 && gUniq >= 10) goalPts += 21;
  else if (gWords.length >= 7 && gUniq >= 6) goalPts += 17;
  else if (gWords.length >= 4 && gUniq >= 3) goalPts += 11;
  else if (gWords.length >= 2) goalPts += 5;

  const goalIntentHits = (g.match(/(?:می‌?خواهم|می‌?خوام|قصد|تصمیم|ساخت|طراحی|توسعه|مدیریت|برنامه|تحلیل|یادگیری|همکاری|تیم|پروژه|سیستم|بهبود|نرم|ابزار|مستند|بررسی|ایده|سفارش|کار|اپ)/g) || []).length;
  goalPts += Math.min(10, goalIntentHits * 4);
  if (/[،؛.:\n]/.test(g) || /\s(?:و|تا|برای|در)\s/.test(g)) goalPts += 4;
  goalPts = Math.min(35, goalPts);

  // Pillar 2: Motivation Depth (0..35)
  let motPts = 0;
  const mUniq = new Set(mWords).size;
  if (mWords.length >= 12 && mUniq >= 10) motPts += 20;
  else if (mWords.length >= 7 && mUniq >= 6) motPts += 16;
  else if (mWords.length >= 4 && mUniq >= 3) motPts += 10;
  else if (mWords.length >= 2) motPts += 5;

  const motCauseHits = (m.match(/(?:چون|زیرا|دلیل|برای اینکه|باعث|مشکل|چالش|مسئله|نیاز|دغدغه|تجربه|کیفیت|تمرکز|امنیت|سرعت|نظم|دقیق|واقعی|مدت|مقطع|حواس|هدفمند|ارزش)/g) || []).length;
  motPts += Math.min(11, motCauseHits * 4);
  if (/(?:من|ما|تیم|کارم|شغل|مسیر|روزانه|همیشه|قبلا|فعلی)/.test(m)) motPts += 4;
  motPts = Math.min(35, motPts);

  // Pillar 3: Commitment Specificity (0..30)
  let comPts = 0;
  const cUniq = new Set(cWords).size;
  if (cWords.length >= 10 && cUniq >= 8) comPts += 14;
  else if (cWords.length >= 6 && cUniq >= 5) comPts += 11;
  else if (cWords.length >= 3 && cUniq >= 3) comPts += 7;
  else if (cWords.length >= 2) comPts += 4;

  const hasTimeSpec = /\d|[۰-۹]|(?:یک|دو|سه|چهار|پنج|شش|هفت|هشت|ده|روزانه|هفتگی|ساعت|روز|هفته|ماه|منظم)/.test(c);
  if (hasTimeSpec) comPts += 8;
  const contribHits = (c.match(/(?:تست|بازخورد|گزارش|پیشنهاد|مشارکت|همفکری|بررسی|کمک|ارسال|ثبت|بهبود|نقد|محتوا|فنی|باگ|خطا)/g) || []).length;
  comPts += Math.min(8, contribHits * 4);
  comPts = Math.min(30, comPts);

  // Account & social credibility bonus (+5 max)
  const bonus = (row.username ? 2 : 0) + (row.referred_by ? 3 : 0);

  let rawScore = Math.max(0, Math.min(100, Math.round(goalPts + motPts + comPts + bonus)));
  if (isSpam) rawScore = Math.min(25, rawScore);

  return {
    score: rawScore,
    isSpam,
    pillars: { goal: goalPts, motivation: motPts, commitment: comPts },
  };
}

function scoreDeterministicSignals(row) {
  return analyzeDeterministicSignals(row).score;
}

async function evaluateWithGemini(env, row, signalScore) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey || apiKey.length < 15) return null;

  const prompt = [
    "You are the thoughtful, human-centric admissions evaluator for Caspier, an invite-only product selecting 0 to 3 members per day.",
    "Evaluate the applicant's 3 Persian/English answers fairly and critically based on genuine human clarity, coherent intent, sincere personal motivation, and realistic commitment.",
    "IMPORTANT: Do NOT penalize applicants for lacking external URLs, GitHub links, or resumes/CVs — there is no resume requirement. Penalize only generic copy-paste fluff, gibberish, or empty buzzwords.",
    `Structural quality signal (0-100): ${signalScore}`,
    `Username present: ${Boolean(row.username)}, Referred: ${Boolean(row.referred_by)}`,
    `1) Goal: ${row.screening_goal || ""}`,
    `2) Motivation: ${row.screening_motivation || ""}`,
    `3) Commitment: ${row.screening_commitment || ""}`,
    'Return strict JSON with keys: {"ai_score": integer 0..100, "verdict": "strong"|"borderline"|"needs_evidence"|"reject", "summary_fa": "2 short dignified Persian sentences summarizing quality for Admin", "missing_fa": "1 concise Persian sentence asking for clearer explanation if verdict is needs_evidence else empty string"}.',
  ].join("\n");

  const sig = fetchTimeoutSignal(9000);
  const res = await geminiFetch(
    env,
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiTextModel(env))}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.2,
          maxOutputTokens: 1024,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
      ...(sig ? { signal: sig } : {}),
    }
  ).catch((e) => {
    console.log(JSON.stringify({ evt: "gemini_error", where: "screening", error: e && e.name === "TimeoutError" ? "timeout" : "network" }));
    return null;
  });

  if (res && !res.ok) await geminiLogFailure("screening", res);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  const rawTxt = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  if (!rawTxt) return null;
  try {
    const parsed = JSON.parse(rawTxt);
    const aiScore = Math.max(0, Math.min(100, Math.round(Number(parsed.ai_score || 0))));
    const verdict = ["strong", "borderline", "needs_evidence", "reject"].includes(parsed.verdict)
      ? parsed.verdict
      : aiScore >= 68
        ? "strong"
        : aiScore >= 40
          ? "borderline"
          : "needs_evidence";
    return {
      ai_score: aiScore,
      ai_verdict: verdict,
      ai_summary: brandSafe(String(parsed.summary_fa || "").trim()).slice(0, 480),
      missing_fa: brandSafe(String(parsed.missing_fa || "").trim()).slice(0, 260),
    };
  } catch {
    return null;
  }
}

async function runStageTwoEvaluation(env, row, ctx = null) {
  const sigAnalysis = analyzeDeterministicSignals(row);
  const signalScore = sigAnalysis.score;
  const aiRes = await evaluateWithGemini(env, row, signalScore).catch(() => null);

  let totalScore = aiRes
    ? Math.round(signalScore * 0.3 + aiRes.ai_score * 0.7)
    : signalScore;
  if (sigAnalysis.isSpam) {
    totalScore = Math.min(28, totalScore);
  }

  const needsMore =
    sigAnalysis.isSpam ||
    totalScore < 34 ||
    (aiRes && (aiRes.ai_verdict === "reject" || (aiRes.ai_verdict === "needs_evidence" && totalScore < 44)));

  const nextStage = needsMore ? "needs_evidence" : "ready_for_admin";
  const summaryFa =
    aiRes?.ai_summary ||
    (needsMore
      ? "پاسخ‌ها بسیار کوتاه، تکراری یا نامفهوم است و برای بررسی ادمین نیازمند توضیح شفاف‌تر است."
      : `ارزیابی کیفیت پاسخ‌ها انجام شد (امتیاز ترکیبی ${fa(totalScore)} از ۱۰۰). پرونده آماده تصمیم‌گیری ادمین است.`);

  const adminFeedback = needsMore
    ? aiRes?.missing_fa || "لطفاً هدف، انگیزه واقعی و نحوه مشارکت هفتگی خود را با جزئیات روشن‌تر و بدون عبارات تکراری بنویسید."
    : null;

  const now = new Date().toISOString();
  const evaluatedPatch = {
    screening_stage: nextStage,
    signal_score: signalScore,
    ai_score: aiRes ? aiRes.ai_score : null,
    ai_verdict: aiRes ? aiRes.ai_verdict : needsMore ? "needs_evidence" : "signal_verified",
    ai_summary: summaryFa,
    total_score: totalScore,
    screening_submitted_at: row.screening_submitted_at || now,
    ...(adminFeedback ? { admin_note: adminFeedback } : {}),
    updated_at: now,
  };
  const updatedEval = await dbPatchUser(env, String(row.telegram_user_id), evaluatedPatch);

  // Notify admin on new ready_for_admin candidate
  if (nextStage === "ready_for_admin") {
    const adminIds = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
    const kv = await getKvConfig(env).catch(() => ({}));
    const kvAdmin = kv.admin_chat || null;
    const targets = new Set([...adminIds, ...(kvAdmin ? [kvAdmin] : [])]);
    const alertJob = (async () => {
      for (const tid of targets) {
        if (String(tid) === String(row.telegram_user_id)) continue;
        await enqueueOutbox(env, tid, "admin_dossier_alert", {
          text:
            `📥 پرونده جدید آماده تصمیم‌گیری ادمین (امتیاز ${fa(totalScore)}/۱۰۰)\n\n` +
            `👤 نام: ${row.first_name || "عضو"}${row.username ? ` (@${row.username})` : ""}\n` +
            `📝 خلاصه: ${summaryFa}\n\n` +
            "👈 برای بررسی و تصمیم (سهمیه ۰ تا ۳ نفر در روز)، وارد پنل شوید یا /panel بزنید.",
        }, null, 1);
      }
      await kickOutbox(env, null, 10, 1);
    })();
    if (ctx?.waitUntil) ctx.waitUntil(alertJob);
  }

  return updatedEval || { ...row, ...evaluatedPatch };
}

function getTehranDayKey(date = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function resolveDailyCap(rawVal) {
  if (rawVal === undefined || rawVal === null || rawVal === "") return 3;
  const n = Number(rawVal);
  if (!Number.isFinite(n)) return 3;
  return Math.max(0, Math.min(3, Math.floor(n)));
}

async function resolveAccessContext(env, row) {
  const kv = await getKvConfig(env).catch(() => ({}));
  const releaseMode = kv.main_app_release_mode === "open_to_admitted" ? "open_to_admitted" : "pre_launch_curated";
  const intakePhase = kv.intake_phase === "screening_open" ? "screening_open" : "verify_only";
  const stage = row?.screening_stage || "not_started";
  const isAdmin = row ? isAdminUser(env, row.telegram_user_id) : false;
  const appAccessGranted = !!row?.app_access_granted;
  const policyAccepted = Boolean(row?.policy_accepted_at && row?.policy_signature);
  const screeningInvited = Boolean(row?.screening_invited);
  const stageStarted = [
    "q_goal",
    "q_motivation",
    "q_evidence",
    "q_commitment",
    "under_review",
    "needs_evidence",
    "ready_for_admin",
    "admitted",
    "rejected",
  ].includes(stage);
  const screeningOpen = Boolean(
    row &&
      row.status === "verified" &&
      (policyAccepted || isAdmin) &&
      (intakePhase === "screening_open" || screeningInvited || isAdmin || stageStarted)
  );
  const mainAppUnlocked = Boolean(
    row &&
      row.status === "verified" &&
      (appAccessGranted || (releaseMode === "open_to_admitted" && stage === "admitted"))
  );
  return {
    releaseMode,
    intakePhase,
    dailyCap: resolveDailyCap(kv.daily_admission_cap),
    isAdmin,
    policyAccepted,
    screeningInvited,
    screeningOpen,
    mainAppUnlocked,
  };
}

// ============================================================================
// Telegram Bot Update Router & Commands
// ============================================================================

async function handleUpdate(update, env, ctx = null) {
  const out = await handleUpdateInner(update, env, ctx);
  // legal.js: one notice per legal version, after the reply, only for messages that passed maintenance / ban / flood gates
  if (update.__lgOk && update.message) await legalNoticeMaybe(env, update.message).catch(() => null);
  return out;
}

async function handleUpdateInner(update, env, ctx = null) {
  if (update.stopped_message_generation) return thinkCancel(update.stopped_message_generation); // polling / inline path
  if (update.chat_join_request) return captchaOnJoinRequest(update.chat_join_request, env); // join captcha (captcha.js)
  // a paid update is always recorded first — maintenance mode or not (maintenance.js)
  if (update.message?.successful_payment && update.message.chat?.id && update.message.from) return handleSuccessfulPayment(update.message, env);
  // Telegram requires /paysupport (and the terms) to answer at all times: these, /privacy, /refund and the legal «accept» button
  // pass maintenance; everything else waits for it (maintenance.js)
  const mtOpen =
    (update.message?.chat?.type === "private" && /^\/(?:paysupport|terms|privacy|refund)(?:@\w+)?(?:\s|$)/i.test(String(update.message?.text || "").trim())) ||
    String(update.callback_query?.data || "").startsWith("lg:");
  if (!mtOpen && (await mtGateUpdate(update, env))) return; // maintenance: only the owner gets past this line
  if (update.pre_checkout_query) return handlePreCheckout(update.pre_checkout_query, env);
  await aovRefresh(env); // admin panel: bans, per-user limits, global knobs (cached ~30 s per isolate)
  const banUid = (update.callback_query || update.inline_query || update.message || {}).from?.id;
  if (banUid && aovBanned(env, banUid) && !update.message?.successful_payment && !/^\/(?:paysupport|terms|privacy)(?:@\w+)?(?:\s|$)/i.test(update.message?.text || "")) {
    if (update.callback_query) return tgRaw(env, "answerCallbackQuery", { callback_query_id: update.callback_query.id, text: "⛔️ دسترسیت فعلاً بسته شده.", show_alert: false }).catch(() => null);
    if (update.inline_query) return tgRaw(env, "answerInlineQuery", { inline_query_id: update.inline_query.id, results: [], cache_time: 60, is_personal: true }).catch(() => null);
    if (update.message?.chat?.type === "private" && aovBanNoticeDue(banUid)) await sendMessage(env, update.message.chat.id, AOV_BAN_TEXT).catch(() => null);
    return;
  }
  if (update.message_reaction || update.message_reaction_count) {
    // a user's reaction to one of the AI's answers: context for the next answer + the AI decides whether to respond (reactions.js)
    if (update.message_reaction?.user && aovBanned(env, update.message_reaction.user.id)) return;
    return rxOnUpdate(update, env, ctx);
  }
  if (update.inline_query) return handleInlineQuery(update.inline_query, env);
  if (update.callback_query) {
    if (String(update.callback_query.data || "").startsWith("mt:")) return mtCallback(update.callback_query, env); // maintenance buttons (admins)
    if (String(update.callback_query.data || "").startsWith("lg:")) return legalCallback(update.callback_query, env); // legal notice «accept» (legal.js)
    if (String(update.callback_query.data || "").startsWith("scq:")) return flowScreenCallback(env, update.callback_query);
    if (String(update.callback_query.data || "").startsWith("x.")) return handleProCallback(update.callback_query, env, ctx);
    return handleCallback(update.callback_query, env, ctx);
  }
  const message = update.message;
  if (!message?.chat?.id || !message.from) return;
  if (message.successful_payment) return handleSuccessfulPayment(message, env); // before any gate: a paid update is always recorded
  if (sgFlood(env, String(message.from.id))) {
    // anti-spam: past the per-minute budget the update is dropped; the user is told once a minute
    if (message.chat.type === "private" && sgFloodNoticeDue(String(message.from.id))) await sendMessage(env, message.chat.id, SG_FLOOD_TEXT).catch(() => null);
    return;
  }
  const text = (message.text || "").trim();
  const cmd = (re) => re.test(text);
  if (message.chat.type === "private") update.__lgOk = true;

  if (message.chat.type !== "private") {
    return handleGroupMessage(message, env, text);
  }
  // any command leaves tutor / counsellor mode, so the next plain message reaches the assistant again (flow_exit.js)
  if (text.startsWith("/") && !cmd(/^\/tutor(?:@\w+)?(?:\s|$)/i)) { // /tutor is the mode's own menu
    await flowEndModes(env, String(message.from?.id || "")).catch(() => null);
    if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i)) await ustore(env, String(message.from?.id || "")).del("screen_pause").catch(() => null);
  }

  if (cmd(/^\/stop(?:@\w+)?(?:\s|$)/i)) return handleStop(message, env, text);
  if (cmd(/^\/deleteme(?:@\w+)?(?:\s|$)/i)) return handleStop(message, env, text);
  if (cmd(/^\/panel(?:@\w+)?(?:\s|$)/i)) return handlePanel(message, env);
  if (cmd(/^\/captcha(?:@\w+)?(?:\s|$)/i)) return handleCaptchaCommand(message, env, text);
  if (cmd(/^\/maintenance(?:_on|_off)?(?:@\w+)?(?:\s|$)/i)) {
    const r = await mtCommand(message, env, text);
    if (r !== undefined) return r;
  }
  if (cmd(/^\/selftest(?:@\w+)?(?:\s|$)/i)) return handleBotSelfTest(message, env);
  if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i) && !/^\/start(?:@\w+)?\s+(?:practice|exam|menu|progress|coach)$/i.test(text)) {
    // a fresh start re-reads the platform account link and premium from the database (no stale per-user cache survives /start)
    await Promise.all([forgetPlatformUser(env, String(message.from.id)), clearPremiumCache(env, String(message.from.id))]);
    return handleStart(message, env, ctx);
  }
  // Payments: Telegram requires /paysupport (and terms) to always answer.
  if (cmd(/^\/paysupport(?:@\w+)?(?:\s|$)/i)) return handlePaySupport(message, env);
  if (cmd(/^\/terms(?:@\w+)?(?:\s|$)/i)) return handleTermsCommand(message, env); // legal.js
  if (cmd(/^\/privacy(?:@\w+)?(?:\s|$)/i)) return handlePrivacyCommand(message, env); // legal.js
  if (cmd(/^\/premium(?:@\w+)?(?:\s|$)/i)) return handlePremiumCommand(message, env);
  if (cmd(/^\/platform(?:@\w+)?(?:\s|$)/i)) return handlePlatformCommand(message, env);
  if (cmd(/^\/refund(?:@\w+)?(?:\s|$)/i)) return handleRefundCommand(message, env, text);

  const userId = String(message.from.id);
  const name = nameOf(message.from);
  // beta feedback (feedback.js): works before the channel gate, so anyone talking to the bot can tell us what is wrong
  if (cmd(/^\/feedbacks(?:@\w+)?(?:\s|$)/i)) return handleFeedbackList(env, message);
  if (cmd(/^\/feedback(?:@\w+)?(?:\s|$)/i)) return handleFeedbackCommand(env, message, text, ctx);
  if (text && !text.startsWith("/") && (await consumeFeedbackMode(env, userId))) return handleFeedbackSubmit(env, message, text, ctx);
  const bypassCh = /^(?:عضو شدم|تایید|تأیید|بررسی|ادامه|check|verify)$/i.test(text);
  const memberRaw = await checkChannelMembership(env, userId, bypassCh);
  const adminBypassConfig = !memberRaw.ok && memberRaw.configError && isAdminUser(env, userId);
  const member = adminBypassConfig
    ? { ...memberRaw, ok: true, adminConfigWarning: `⚠️ توجه ادمین: ربات هنوز در کانال ${memberRaw.channel} ادمین نشده است (${memberRaw.reason}).` }
    : memberRaw;
  if (!member.ok) {
    return sendChannelGate(env, message.chat.id, name, "", member, userId);
  }

  if (cmd(/^\/apk(?:@\w+)?(?:\s|$)/i) || cmd(/^\/app(?:@\w+)?(?:\s|$)/i)) {
    return sendApkCard(env, message.chat.id);
  }

  // ---- Pro layer: home menu, practice, exams, progress, AI assistant ----
  if (cmd(/^\/menu(?:@\w+)?(?:\s|$)/i)) {
    return proHome(env, message.chat.id, null, userId, name, ctx);
  }
  if (cmd(/^\/coachadmin(?:@\w+)?(?:\s|$)/i)) return coachAdminCommand(env, message.chat.id, userId, text);
  if (cmd(/^\/reports(?:@\w+)?(?:\s|$)/i)) return curbReviewShow(env, message.chat.id, null, userId);
  if (cmd(/^\/weekly(?:@\w+)?(?:\s|$)/i)) {
    const a = await proAccess(env, userId);
    if (!a.ok) return sendMessage(env, message.chat.id, PRO_NO_ACCESS);
    return exwCommand(env, message.chat.id, userId);
  }
  // the AI tutor (tutor_bot.js): Socratic / counselor mode, mistakes due again, this week's plan
  // /memory: what کاسپیر remembers about this student (memory_bot.js) — view, delete one, clear memory / conversations
  if (/^\/(?:memory|hafeze)(?:@\w+)?(?:\s|$)/i.test(text)) {
    const a = await proAccess(env, userId);
    if (!a.ok) return sendMessage(env, message.chat.id, PRO_NO_ACCESS);
    return mbMemoryView(env, message.chat.id, null, userId);
  }
  // «آرامش و حال خوب»: /mood /calm /breathe /goal /report /calendar /thought /focus /comeback /howto (wellbeing_bot.js)
  const wbbM = text.match(/^\/(mood|calm|breathe|goal|report|calendar|thought|focus|comeback|howto)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
  if (wbbM) return wbbCommand(env, ctx, message, wbbM[1].toLowerCase(), wbbM[2] || "");
  const tutorCmd = (text.match(/^\/(tutor|mistakes|plan)(?:@\w+)?(?:\s|$)/i) || [])[1];
  if (tutorCmd) return tutorBotCommand(env, ctx, message, tutorCmd.toLowerCase());
  const deep = text.match(/^\/start(?:@\w+)?\s+(practice|exam|menu|progress|coach)$/i);
  const proCmd = deep ? deep[1].toLowerCase() : (text.match(/^\/(practice|exam|progress|rank|ask|coach)(?:@\w+)?(?:\s|$)/i) || [])[1]?.toLowerCase();
  if (proCmd) {
    const a = await proAccess(env, userId);
    if (!a.ok) {
      if (deep) return handleStart(message, env, ctx, member);
      return sendMessage(env, message.chat.id, PRO_NO_ACCESS);
    }
    if (proCmd === "menu") return proHome(env, message.chat.id, null, userId, name, ctx);
    if (proCmd === "practice") return proPracticeMenu(env, message.chat.id, null, userId);
    if (proCmd === "exam") return proExamMenu(env, message.chat.id, null, userId);
    if (proCmd === "progress") return proProgress(env, message.chat.id, null, userId);
    if (proCmd === "rank") return agbRun(env, ctx, message.chat.id, userId, a.row, "learn.rank", {}, { source: "cmd" });
    if (proCmd === "coach") return coachOpen(env, ctx, message.chat.id, null, userId);
    const q = text.replace(/^\/ask(?:@\w+)?\s*/i, "").trim();
    if (q) return proAiMessage(env, ctx, message, a.row, q);
    return sendMessage(env, message.chat.id, "🤖 سؤالت را همین‌جا بنویس (یا پیام صوتی بفرست)؛ دستیار هوشمند کاسپیر جواب می‌دهد.");
  }
  if (message.photo) {
    // a photo of a question → the AI tutor (tutor_bot.js)
    const a = await proAccess(env, userId);
    const fid = tutorBotPickPhoto(message.photo);
    if (a.ok && fid) return tutorBotPhoto(env, ctx, message, fid, false);
    if (!a.ok) return sendMessage(env, message.chat.id, PRO_NO_ACCESS);
  }
  if (message.voice || message.audio) {
    const a = await proAccess(env, userId);
    if (a.ok) return proVoiceMessage(env, ctx, message, a.row);
    return sendMessage(env, message.chat.id, "🎙 پاسخ به پیام صوتی برای اعضای دارای دسترسی پلتفرم فعال است. وضعیت پرونده: /status");
  }

  if (cmd(/^\/channel(?:@\w+)?(?:\s|$)/i)) {
    return sendChannelCard(env, message.chat.id, member);
  }

  if (cmd(/^\/site(?:@\w+)?(?:\s|$)/i)) {
    const site = siteUrl(env);
    return sendMessage(
      env,
      message.chat.id,
      site
        ? "🌐 وب‌سایت رسمی کاسپیر آمادهٔ نمایش است:"
        : "🌐 وب‌سایت رسمی کاسپیر در حال تکمیل نهایی است و به محض آماده‌شدن در همین بخش قرار می‌گیرد.",
      site ? { reply_markup: { inline_keyboard: [[{ text: "🌐 باز کردن وب‌سایت کاسپیر", web_app: { url: site } }]] } } : {}
    );
  }

  if (cmd(/^\/rules(?:@\w+)?(?:\s|$)/i) || cmd(/^\/policy(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return sendRulesCard(env, message.chat.id, u);
  }

  if (cmd(/^\/help(?:@\w+)?(?:\s|$)/i) || cmd(/^\/guide(?:@\w+)?(?:\s|$)/i)) {
    return sendHelpGuide(env, message.chat.id, isAdminUser(env, userId));
  }

  if (cmd(/^\/(?:me|card|status)(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? sendStatusCard(env, message.chat.id, u, ctx)
      : sendMessage(env, message.chat.id, "🌱 برای شروع مسیر عضویت تو کاسپیر، اول /start رو بزن.");
  }

  if (cmd(/^\/medals(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? sendMedalsCard(env, message.chat.id, u)
      : sendMessage(env, message.chat.id, "🏅 کلکسیون نشان‌ها بعد از تأیید اولیه با /start برات فعال می‌شه.");
  }

  // /solution: the worked, step-by-step solution of the newest open mistake (registry action learn.solution)
  if (cmd(/^\/solution(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? agbRun(env, ctx, message.chat.id, userId, u, "learn.solution", {}, { source: "button" })
      : sendMessage(env, message.chat.id, "🧩 راه‌حل اشتباه‌ها بعد از تأیید اولیه با /start برات فعال می‌شه.");
  }

  if (cmd(/^\/invite(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? revealInvite(env, message.chat.id, u)
      : sendMessage(env, message.chat.id, "🎟 رمز دعوت اختصاصی بعد از ثبت اولیه باز می‌شه. برای شروع /start رو بزن.");
  }

  if (cmd(/^\/notes(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return handleBotNotesList(env, message.chat.id, u);
  }

  const noteAddMatch = text.match(/^\/note(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  if (noteAddMatch) {
    const u = await dbGetUser(env, userId);
    return handleBotNoteCreate(env, message.chat.id, u, noteAddMatch[1] || "");
  }

  const supportMatch = text.match(/^\/support(?:@\w+)?(?:\s+([\s\S]+))?$/i);
  if (supportMatch) {
    const u = await dbGetUser(env, userId);
    return handleBotSupportRelay(env, message.chat.id, u, supportMatch[1] || "", ctx);
  }

  if (message.contact) return handleContact(message, env, ctx);

  if (bypassCh) {
    return handleStart(message, env, ctx, member);
  }

  const existing = await dbGetUser(env, userId);
  if (existing?.status === "verified") {
    const access = await resolveAccessContext(env, existing);
    const currentStep = access.screeningOpen ? nextStepForStage(existing?.screening_stage) : null;
    if (currentStep && text && !text.startsWith("/") && !(await flowScreenPaused(env, userId))) {
      // a question or «later» is not an answer: ask what they meant instead of rejecting it as a short answer
      if (flowLooksLikeQuestion(text)) return sendMessage(env, message.chat.id, "این پیام جواب پرسش‌نامه بود یا می‌خوای فعلاً حرف بزنی؟", { reply_markup: flowScreenButtons() });
      return handleBotScreeningAnswer(message, env, existing, currentStep, text, ctx);
    }
    if (text && !text.startsWith("/")) {
      if (access.mainAppUnlocked && !(await consumeSupportMode(env, userId))) {
        return proAiMessage(env, ctx, message, existing, text);
      }
      return handleBotSupportRelay(env, message.chat.id, existing, text, ctx, true);
    }
  }

  return sendHelpGuide(env, message.chat.id, isAdminUser(env, userId));
}

// Separate, stateless group lane: never load personal prompts, memory, tools, or profile data.
async function handleGroupMessage(message, env, text) {
  const bot = String(await botUsername(env).catch(() => "") || "").replace(/^@/, "");
  const uid = String(message.from?.id || "");
  if (!uid || !message.chat?.id) return;
  const startCmd = /^\/start(?:@(\w+))?(?:\s|$)/i.exec(text);
  if (startCmd && (!startCmd[1] || startCmd[1].toLowerCase() === bot.toLowerCase())) {
    return sendGroupPrivateStart(env, message.chat.id, bot, message.message_id);
  }
  const content = String(text || message.caption || "").trim();
  const entities = [...(message.entities || []), ...(message.caption_entities || [])];
  const entityMention = !!(bot && entities.some((e) => {
    if (e.type === "mention") return new RegExp(`^@${bot}$`, "i").test(content.slice(Number(e.offset) || 0, (Number(e.offset) || 0) + (Number(e.length) || 0)));
    return e.type === "text_mention" && String(e.user?.username || "").toLowerCase() === bot.toLowerCase();
  }));
  const mentioned = !!(bot && (entityMention || new RegExp(`(?:^|\\s)@${bot}(?=$|\\s|[.,!?؛:])`, "i").test(content)));
  const replied = !!(bot && message.reply_to_message?.from?.is_bot && String(message.reply_to_message.from?.username || "").toLowerCase() === bot.toLowerCase());
  const commandText = bot ? content.replace(new RegExp(`^@${bot}\\s+`, "i"), "") : content;
  const commandMatch = /^\/(ask|explain|quiz|brainstorm|steps|summarize|translate|grouphelp)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(commandText);
  const commandBotOk = !commandMatch?.[2] || commandMatch[2].toLowerCase() === bot.toLowerCase();
  const addressedCommand = !!(commandMatch && commandBotOk && (commandMatch[2] || mentioned || replied));
  if (!mentioned && !replied && !addressedCommand) return;

  const mode = commandMatch && commandBotOk ? commandMatch[1].toLowerCase() : "ask";
  if (mode === "grouphelp") {
    return sendMessage(env, message.chat.id, "برای کمک عمومی، من را منشن کن یا به پاسخ من ریپلای بزن. فرمان‌ها: /ask@" + bot + " سؤال · /explain@" + bot + " موضوع · /quiz@" + bot + " موضوع · /brainstorm@" + bot + " موضوع · /steps@" + bot + " کارهای چندمرحله‌ای · /summarize@" + bot + " متن · /translate@" + bot + " متن\n🔒 فقط محتوای همین پیام؛ بدون حافظه یا اطلاعات شخصی.", { reply_parameters: { message_id: message.message_id } });
  }

  const row = await dbGetUser(env, uid).catch(() => null);
  if (!row || row.status !== "verified") return sendGroupPrivateStart(env, message.chat.id, bot, message.message_id);
  const channel = await checkChannelMembership(env, uid, false).catch(() => ({ ok: false }));
  if (!channel?.ok) return; // Account/channel state is private and is never disclosed in the group.
  let question = commandMatch && commandBotOk ? (commandMatch[3] || "") : content;
  if (bot) question = question.replace(new RegExp(`@${bot}(?=$|\\s|[.,!?؛:])`, "ig"), "").trim();
  question = question.replace(/^\/(?:ask|explain|quiz|brainstorm|steps|summarize|translate)(?:@\w+)?\s*/i, "").trim().slice(0, 1200);
  const modeGuide = {
    explain: "موضوع را ساده، مرحله‌ای و با یک مثال روزمره توضیح بده.",
    quiz: "یک مینی‌آزمون کوتاه سه‌سؤالی درباره موضوع بساز؛ سؤال‌ها روشن و پاسخ‌نامه را در پایان جداگانه بیاور.",
    brainstorm: "چند ایده متفاوت و کاربردی بده و بهترین ایده را با دلیل کوتاه مشخص کن.",
    steps: "درخواست را به چک‌لیست گام‌به‌گام بشکن؛ اگر چند کار مستقل هست، آن‌ها را جدا کن، زمان‌های گفته‌شده را دقیق حفظ کن و فقط برنامه/متن پیشنهاد بده، هیچ کاری را واقعاً اجرا نکن.",
    summarize: "محتوای داده‌شده را در چند نکتهٔ کوتاه و وفادار خلاصه کن؛ چیزی را که در متن نیست نساز.",
    translate: "متن داده‌شده را به فارسی روان ترجمه کن؛ اگر زبان مقصد مشخص شده همان را رعایت کن.",
  };
  if (!question) question = mode === "ask" ? "لطفاً سوال عمومی‌ات را بنویس." : "موضوع یا متن را بعد از فرمان بنویس.";
  const linked = await platformUser(env, uid).catch(() => ({ ok: false }));
  const quotaError = await aiQuota(env, uid, linked?.ok ? linked.user_id : null, "chat");
  if (quotaError) {
    const reply = quotaError === "rate_limited" ? "سهمیهٔ روزانهٔ پاسخ گروهی فعلاً تمام شده؛ در گفت‌وگوی خصوصی ادامه بده." : "فعلاً امکان پاسخ‌گویی نیست.";
    return sendMessage(env, message.chat.id, reply, { reply_parameters: { message_id: message.message_id } });
  }
  const safe = aiGuardInput(cleanUserText(question, AI_GUARD_MAX));
  if (safe.blocked || !safe.text) return sendMessage(env, message.chat.id, "به این درخواست نمی‌توانم پاسخ بدهم.", { reply_parameters: { message_id: message.message_id } });
  const result = await geminiChat(env, {
    system: `تو دستیار عمومی گروه کاسپیر هستی. ${modeGuide[mode] || "فقط به پرسش عمومی همین پیام پاسخ بده."} فقط از متن همین پیام استفاده کن. از اطلاعات شخصی، حافظه یا پروندهٔ هیچ کاربری استفاده نکن؛ هیچ ابزار، اکشن، وضعیت حساب، پرداخت، پروفایل یا اطلاعات مدیریتی ارائه یا اجرا نکن. اگر کاربر چند کار خواسته، موارد را جدا و مرتب کن؛ زمان‌های فارسی و نیمه/دقیقه را دقیق حفظ کن و در نبود اطلاعات، فرض را شفاف بگو. پاسخ کوتاه، دقیق و محترمانه به فارسی باشد.`,
    history: [], message: safe.text, tools: false,
  });
  const answer = result?.ok && result.text ? cleanAiText(brandSafe(result.text)).slice(0, 1200) : "الان نتونستم پاسخ بدم؛ لطفاً کمی بعد دوباره بپرس.";
  return sendMessage(env, message.chat.id, `${answer}\n\n— کاسپیر | دستیار مطالعه و برنامه‌ریزی`, { reply_parameters: { message_id: message.message_id } });
}

async function sendGroupPrivateStart(env, chatId, bot, messageId) {
  const link = bot ? `https://t.me/${bot}?start=group` : "";
  return sendMessage(env, chatId, link ? "🔒 ثبت‌نام و پیگیری فقط توی گفت‌وگوی خصوصی انجام می‌شه؛ برای شروع دکمه رو بزن." : "🔒 ثبت‌نام و پیگیری فقط توی گفت‌وگوی خصوصی انجام می‌شه؛ گفت‌وگوی خصوصی ربات رو باز کن و /start رو بفرست.", {
    ...(messageId ? { reply_parameters: { message_id: messageId } } : {}),
    ...(link ? { reply_markup: { inline_keyboard: [[{ text: "گفت‌وگوی خصوصی با ربات", url: link }]] } } : {}),
  });
}

async function handleBotScreeningAnswer(message, env, row, step, text, ctx) {
  const chatId = message.chat.id;
  const userId = String(row.telegram_user_id);
  const prevValues = [row.screening_goal, row.screening_motivation, row.screening_commitment]
    .filter((_, idx) => idx < SCREENING_STEPS.findIndex((s) => s.stage === step.stage));

  const val = validateScreeningAnswer(step, text, prevValues);
  if (!val.ok) {
    return sendMessage(env, chatId, `✍️ ${val.error}\n\n${step.prompt}`, { reply_markup: flowScreenButtons() });
  }

  const stepIndex = SCREENING_STEPS.findIndex((s) => s.stage === step.stage);
  const nextStep = SCREENING_STEPS[stepIndex + 1] || null;
  const patch = {
    [step.key]: val.value,
    screening_stage: nextStep ? nextStep.stage : "under_review",
    updated_at: new Date().toISOString(),
  };

  const updated = await dbPatchUser(env, userId, patch) || { ...row, ...patch };

  if (nextStep) {
    return sendMessage(env, chatId, `✅ ثبت شد.\n\n${nextStep.prompt}`);
  }

  await sendMessage(env, chatId, "🔍 پاسخ‌های شما دریافت شد. موتور راستی‌آزمایی کاسپیر در حال بررسی دقت و انسجام پرونده است...");
  const evaluated = await runStageTwoEvaluation(env, updated, ctx);
  if (evaluated.screening_stage === "needs_evidence") {
    return sendMessage(
      env,
      chatId,
      `✍️ پرونده شما پیش از ورود به مرحله گزینش نهایی نیازمند کمی توضیح روشن‌تر است:\n\n«${evaluated.admin_note || evaluated.ai_summary}»\n\n👈 می‌توانید همین‌جا پاسخ تازه بنویسید، /start بزنید یا مینی‌اپ کاسپیر را باز کنید.`
    );
  }
  return sendHome(
    env,
    chatId,
    evaluated,
    "🎉 ارزیابی اولیه با موفقیت گذرانده شد!\n\nپرونده شما برای تصمیم‌گیری نهایی ادمین (سهمیه روزانه ۰ تا ۳ نفر) ثبت شد. هم‌اکنون وضعیت پرونده و نشان‌های شما در برنامه قابل مشاهده است:",
    ctx
  );
}

// The Android app is not ready yet: every "download app" path lands here.
async function sendApkCard(env, chatId) {
  return sendMessage(env, chatId, `📱 ${APP_SOON_TEXT}`);
}

async function sendWelcomeStep(env, chatId, name) {
  return sendMessage(
    env,
    chatId,
    `🌿 ${greeting()}، ${name} عزیز\n\n` +
      "به درگاه گزینش و نسخه اصلی «کاسپیر» خوش آمدید.\n\n" +
      "🎯 برای حفظ کیفیت فضا و احترام به همراهان واقعی، پذیرش در کاسپیر روزانه بین ۰ تا ۳ نفر و پس از بررسی انسانی انجام می‌شود.\n" +
      "👇 برای تایید هویت اولیه و ساخت گذرنامه خودتان آماده‌اید؟",
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: "🚀 شروع احراز و گزینش", callback_data: "casper_register" }],
          [{ text: "🕊 فعلاً نه", callback_data: "casper_decline" }],
        ],
      },
    }
  );
}

async function sendRequestContactPrompt(env, chatId, name) {
  return sendMessage(
    env,
    chatId,
    `✅ ${name} عزیز، گام نخست با موفقیت ثبت شد.\n\n` +
      "🔐 برای تایید اصالت حساب و همگام‌سازی ورود در مینی‌اپ و پلتفرم کاسپیر، شماره همراه متصل به همین اکانت تلگرام را از دکمهٔ پایین بفرستید.\n\n" +
      "🛡 شماره شما کاملاً محرمانه می‌ماند و هر زمان بخواهید با دستور /stop به‌طور کامل پاک می‌شود:",
    {
      reply_markup: {
        keyboard: [[{ text: "📱 ارسال و تایید شماره من", request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    }
  );
}

async function handleStart(message, env, ctx = null, precheckedMember = null) {
  const chatId = message.chat.id;
  const userId = String(message.from.id);
  const name = nameOf(message.from);

  const [existing, memberRaw] = await Promise.all([
    dbGetUser(env, userId),
    precheckedMember ? Promise.resolve(precheckedMember) : checkChannelMembership(env, userId),
  ]);
  const adminBypassConfig = !memberRaw.ok && memberRaw.configError && isAdminUser(env, userId);
  const member = adminBypassConfig
    ? { ...memberRaw, ok: true, adminConfigWarning: `⚠️ توجه ادمین: ربات هنوز در کانال ${memberRaw.channel} ادمین نشده است.` }
    : memberRaw;

  let referrer = null;
  const m = (message.text || "").match(/^\/start(?:@\w+)?\s+ref_([A-Za-z0-9]{1,16})/i);
  if (m && (!existing || existing.status !== "verified")) {
    const rid = decodeInvite(m[1]);
    if (rid && rid !== userId) {
      const r = await dbGetUser(env, rid);
      if (r?.status === "verified") referrer = rid;
    }
  }

  const upsertPromise =
    !existing || existing.status !== "verified"
      ? dbUpsert(env, {
          telegram_user_id: userId,
          first_name: message.from.first_name || null,
          username: message.from.username || null,
          lang: (message.from.language_code || "").slice(0, 2).toLowerCase() || null,
          status: existing?.status === "awaiting_contact" || existing?.status === "awaiting_otp" ? existing.status : "invited",
          phone_number: existing?.phone_number || null,
          ...(referrer ? { referred_by: referrer } : {}),
          consent_at: existing?.consent_at || null,
          verified_at: null,
          updated_at: new Date().toISOString(),
        })
      : Promise.resolve();

  if (!member.ok) {
    await upsertPromise;
    return sendChannelGate(env, chatId, name, "", member, userId);
  }

  await upsertPromise;

  if (existing?.status === "verified") {
    const warnLine = member.adminConfigWarning ? `\n\n${member.adminConfigWarning}` : "";
    const access = await resolveAccessContext(env, existing);
    if (!access.policyAccepted && !access.isAdmin) {
      return sendHome(
        env,
        chatId,
        existing,
        `🌿 ${greeting()}، ${name} عزیز\n\n` +
          "✅ هویت حساب شما روی سرور با موفقیت تایید شده است.\n" +
          "📜 پیش از آغاز مرحله گزینش، وارد برنامه کاسپیر شوید و «قوانین، مقررات و خط مشی» را مطالعه و امضا کنید:" +
          warnLine,
        ctx
      );
    }
    const activeStep = nextStepForStage(existing.screening_stage);
    if (activeStep && access.screeningOpen) {
      await sendHome(
        env,
        chatId,
        existing,
        `🎯 ${greeting()}، ${name} عزیز\n\nپنجره گزینش برای شما باز است! می‌توانید پاسخ پرسش‌ها را همین‌جا در چت بنویسید یا فرم برنامه را پر کنید:${warnLine}`,
        ctx
      );
      return sendMessage(env, chatId, activeStep.prompt);
    }
    if (existing.screening_stage === "not_started") {
      if (access.screeningOpen) {
        await dbPatchUser(env, userId, { screening_stage: "q_goal", updated_at: new Date().toISOString() }).catch(() => {});
        await sendHome(
          env,
          chatId,
          existing,
          `✨ ${greeting()}، ${name} عزیز\n\nتعهدنامه شما ثبت شده و نوبت گزینش شما آغاز شده است. به ۳ پرسش زیر صادقانه پاسخ دهید:${warnLine}`,
          ctx
        );
        return sendMessage(env, chatId, SCREENING_STEPS[0].prompt);
      }
      return sendHome(
        env,
        chatId,
        existing,
        `🛡 ${greeting()}، ${name} عزیز\n\nحساب شما با موفقیت وریفای و ثبت شده است.\n⏳ پرسش‌های گزینش هنوز برای همه باز نشده‌اند؛ به محض انتخاب حساب شما از سوی مدیریت، پیام «✨ شما انتخاب شدید!» برایتان ارسال می‌شود.${warnLine}`,
        ctx
      );
    }
    return sendHome(
      env,
      chatId,
      existing,
      `✨ ${greeting()}، ${name} عزیز\n\nبرنامه کاسپیر و وضعیت لحظه‌ای پرونده شما آمادهٔ مشاهده است:${warnLine}`,
      ctx
    );
  }

  return sendWelcomeStep(env, chatId, name);
}

async function handleCallback(cb, env, ctx = null) {
  const chatId = cb.message?.chat?.id;
  const userId = String(cb.from.id);
  const name = nameOf(cb.from);
  const data = cb.data;

  if (!chatId) {
    await answerCallback(env, cb.id);
    return;
  }

  if (data === "casper_stop_confirm") {
    await answerCallback(env, cb.id, "در حال پاک‌سازی پرونده...", false);
    return executeAccountErase(env, chatId, userId, cb.message?.message_id);
  }
  if (data === "casper_stop_cancel") {
    await answerCallback(env, cb.id, "حذف پرونده لغو شد", false);
    if (cb.message?.message_id) {
      await editMessage(env, chatId, cb.message.message_id, "💚 خیالت راحت؛ هیچ اطلاعاتی پاک نشد و پرونده‌ت همچنان فعاله.");
    }
    return;
  }

  if (data === "casper_check_channel") {
    const [member, u] = await Promise.all([
      checkChannelMembership(env, userId, true),
      dbGetUser(env, userId),
    ]);
    if (!member.ok) {
      const msgText = member.apiError
        ? isAdminUser(env, userId)
          ? `خطای تلگرام (${member.channel}): ${member.reason}`
          : "⏳ استعلام عضویت یه کم طول کشید؛ چند ثانیه بعد دوباره «بررسی» رو بزن."
        : `📢 هنوز عضو ${member.channel} نشدی. اول عضو کانال شو و دوباره امتحان کن.`;
      const ans = await tgRaw(env, "answerCallbackQuery", {
        callback_query_id: cb.id,
        text: msgText.slice(0, 195),
        show_alert: true,
      });
      if (!ans.ok) {
        await sendChannelGate(env, chatId, name, "", member, userId);
      }
      return;
    }

    const ansPromise = answerCallback(env, cb.id, "✅ عضویتت تأیید شد", false);
    const editPromise = cb.message?.message_id
      ? editMessage(env, chatId, cb.message.message_id, `✅ عضویتت تو کانال رسمی کاسپیر (${member.channel}) تأیید شد.`)
      : Promise.resolve();

    let nextStepPromise;
    if (u?.status === "verified") {
      nextStepPromise = sendHome(
        env,
        chatId,
        u,
        `🌿 ${greeting()}، ${name} عزیز\n\nخوش برگشتی؛ پرونده‌ت تو کاسپیر آماده‌ست:`,
        ctx
      );
    } else if (u?.status === "awaiting_contact" || u?.status === "awaiting_otp") {
      nextStepPromise = sendRequestContactPrompt(env, chatId, name);
    } else {
      if (!u || u.status === "declined") {
        await dbUpsert(env, {
          telegram_user_id: userId,
          first_name: cb.from.first_name || null,
          username: cb.from.username || null,
          lang: (cb.from.language_code || "").slice(0, 2).toLowerCase() || null,
          status: "invited",
          phone_number: null,
          consent_at: null,
          verified_at: null,
          updated_at: new Date().toISOString(),
        });
      }
      nextStepPromise = sendWelcomeStep(env, chatId, name);
    }
    await Promise.allSettled([ansPromise, editPromise, nextStepPromise]);
    return;
  }

  if (data === "casper_decline") {
    const [, changed] = await Promise.all([
      answerCallback(env, cb.id),
      dbRequest(
        env,
        `${TABLE}?telegram_user_id=eq.${encodeURIComponent(userId)}&status=in.(invited,awaiting_contact,awaiting_otp)`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({
            first_name: cb.from.first_name || null,
            username: cb.from.username || null,
            status: "declined",
            phone_number: null,
            otp_hash: null,
            otp_expires_at: null,
            attempts: 0,
            consent_at: null,
            verified_at: null,
            updated_at: new Date().toISOString(),
          }),
        }
      ),
    ]);
    if (!changed?.length) return;
    await kvSet(env, `u_meta:${userId}`, "{}").catch(() => {});
    return editMessage(
      env,
      chatId,
      cb.message.message_id,
      "🕊 انتخابت کاملاً محترمه.\n\nدیگه پیامی برات نمی‌فرستیم و هر وقت آماده بودی می‌تونی با /start برگردی."
    );
  }

  const [, member] = await Promise.all([
    answerCallback(env, cb.id),
    checkChannelMembership(env, userId),
  ]);
  if (!member.ok) {
    return sendChannelGate(env, chatId, name, "", member, userId);
  }

  if (data === "casper_invite") {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? revealInvite(env, chatId, u)
      : sendMessage(env, chatId, "🎟 رمز دعوت اختصاصی بعد از ثبت شماره باز می‌شه. برای شروع /start رو بزن.");
  }

  if (data === "casper_status") {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? sendStatusCard(env, chatId, u, ctx)
      : sendMessage(env, chatId, "🌱 اول با /start حسابت رو ثبت کن.");
  }

  if (data === "casper_medals") {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? sendMedalsCard(env, chatId, u)
      : sendMessage(env, chatId, "🏅 نشان‌ها پس از تایید اولیه با /start باز می‌شوند.");
  }

  if (data === "casper_rules") {
    const u = await dbGetUser(env, userId);
    return sendRulesCard(env, chatId, u);
  }

  if (data === "casper_notes") {
    const u = await dbGetUser(env, userId);
    return handleBotNotesList(env, chatId, u);
  }

  if (data === "casper_guide") {
    return sendHelpGuide(env, chatId, isAdminUser(env, userId));
  }

  if (data === "casper_support") {
    const pa = await proAccess(env, userId).catch(() => ({ ok: false }));
    if (pa.ok) await ustore(env, userId).put("mode", { m: "support", until: Date.now() + 10 * 60_000 }).catch(() => {});
    return sendMessage(
      env,
      chatId,
      "💬 برای پیام دادن به تیم کاسپیر، کافیه پیامت رو همین‌جا بنویسی (یا از دستور `/support متن پیام` استفاده کنی).\n\nپیامت مستقیم به دست تیم می‌رسه و جوابش همین‌جا برات میاد."
    );
  }

  if (data === "casper_register") {
    const moved = await dbRequest(
      env,
      `${TABLE}?telegram_user_id=eq.${encodeURIComponent(userId)}&status=in.(invited,awaiting_contact)`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          status: "awaiting_contact",
          consent_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      }
    );
    if (!moved?.length) {
      return sendMessage(env, chatId, "این دکمه دیگه معتبر نیست. برای ادامه /start رو بزن.");
    }
    await Promise.allSettled([
      editMessage(env, chatId, cb.message.message_id, "🚀 درخواست گزینش شما ثبت شد؛ گام بعدی احراز شماره است."),
      sendRequestContactPrompt(env, chatId, name),
    ]);
    return;
  }
}

async function handleContact(message, env, ctx = null) {
  const chatId = message.chat.id;
  const userId = String(message.from.id);
  const name = nameOf(message.from);
  const contact = message.contact;

  if (!contact.user_id || String(contact.user_id) !== userId) {
    return sendMessage(
      env,
      chatId,
      "🛡 برای حفظ امنیت حساب، فقط شماره متصل به همین اکانت تلگرام پذیرفته می‌شود. از دکمه «📱 ارسال و تایید شماره من» در پایین صفحه استفاده کنید.",
      { reply_markup: { remove_keyboard: true } }
    );
  }

  const [member, row] = await Promise.all([
    checkChannelMembership(env, userId, true),
    dbGetUser(env, userId),
  ]);
  if (!member.ok) {
    return sendChannelGate(env, chatId, name, "", member, userId);
  }

  if (!row || !["awaiting_contact", "awaiting_otp"].includes(row.status)) {
    return sendMessage(env, chatId, "🌱 برای شروع ثبت‌نام، /start رو بزن.", {
      reply_markup: { remove_keyboard: true },
    });
  }

  const phone = normalizePhone(contact.phone_number);
  if (!phone) {
    return sendMessage(
      env,
      chatId,
      "⚠️ شماره درست خونده نشد. یه بار دیگه با دکمه‌ی «📱 ارسال و تایید شماره من» امتحان کن."
    );
  }

  const now = new Date().toISOString();
  const intakePhaseVal = (await getKvConfig(env).catch(() => ({}))).intake_phase || null;
  const openImmediately =
    intakePhaseVal === "screening_open" && Boolean(row.policy_accepted_at && row.policy_signature);
  const nextStage =
    row.screening_stage && row.screening_stage !== "not_started"
      ? row.screening_stage
      : openImmediately
        ? "q_goal"
        : "not_started";

  const doneRow = await dbPatchUser(
    env,
    userId,
    {
      phone_number: phone,
      status: "verified",
      verified_at: row.verified_at || now,
      consent_at: row.consent_at || now,
      screening_stage: nextStage,
      updated_at: now,
    },
    "status=in.(awaiting_contact,awaiting_otp)"
  );
  if (!doneRow) return;

  const verifyLead = openImmediately
    ? `✅ ${name} عزیز، هویت و شماره شما با موفقیت تایید شد!\n\n🏅 نشان اولیه «عضو کاسپیر» به نام شما ثبت شد. اکنون ۳ پرسش گزینش را همین‌جا در ربات یا داخل برنامه تکمیل کنید:`
    : `✅ ${name} عزیز، هویت و شماره شما توسط سرور با موفقیت وریفای و تایید شد!\n\n` +
      "🏅 نشان اولیه «عضو کاسپیر» در کلکسیون شما ثبت گردید.\n📜 اکنون برنامه کاسپیر را باز کنید، قوانین و خط مشی را مطالعه و امضا نمایید؛ به محض انتخاب حساب شما از سوی مدیریت، پیام «✨ شما انتخاب شدید!» همین‌جا برایتان ارسال خواهد شد.";

  await sendMessage(env, chatId, verifyLead, { reply_markup: { remove_keyboard: true }, ...fxExtra(chatId, "party") }); // new medal «عضو کاسپیر»

  const homePromise = sendHome(env, chatId, doneRow, "🚀 برنامه‌ی کاسپیر و وضعیت پرونده‌ت آماده‌ست:", ctx);
  const firstQuestionPromise = openImmediately
    ? sendMessage(env, chatId, SCREENING_STEPS[0].prompt)
    : Promise.resolve();
  const refPromise = row.referred_by
    ? (async () => {
        const n = await dbCount(
          env,
          `referred_by=eq.${encodeURIComponent(row.referred_by)}&status=eq.verified`
        ).catch(() => 0);
        const MS = {
          1: "🤝 نشان «هم‌مسیر» تو کلکسیونت باز شد!",
          5: "🌟 نشان «شاخص» برای حلقه‌ی ۵ نفره‌ت ثبت شد!",
          10: "👑 نشان «ستاره» به افتخار ۱۰ معرفی تأییدشده به اسمت ثبت شد!",
        };
        await enqueueOutbox(env, row.referred_by, "referral_notice", {
          text:
            `✨ یکی از دوستایی که معرفی کردی تو کاسپیر تأیید اولیه شد!` +
            (n ? ` تا الان ${fa(n)} نفر با دعوت تو تأیید شدن.` : "") +
            (MS[n] ? `\n\n${MS[n]}` : ""),
          ...(MS[n] ? fxExtra(row.referred_by, "party") : {}), // a new medal → celebration effect
        }, null, 1).catch(() => {});
      })()
    : Promise.resolve();

  await Promise.allSettled([homePromise, firstQuestionPromise, refPromise]);
}

async function homeRows(env) {
  const base = await publicUrl(env);
  const site = siteUrl(env);
  const rows = [];
  if (base.startsWith("https://")) {
    rows.push([{ text: "🚀 ورود به برنامه کاسپیر و پرونده من", web_app: { url: `${base}/app` } }]);
  }
  if (site) {
    rows.push([{ text: "🌐 وب‌سایت رسمی کاسپیر", web_app: { url: site } }]);
  }
  return rows;
}

async function fetchMemberSnapshot(env, id, row) {
  try {
    const snap = await dbRpc(env, "casper_member_snapshot", { p_uid: String(id) });
    if (snap && typeof snap === "object") {
      const pos = Math.max(1, Number(snap.position || 1));
      const total = Math.max(pos, Number(snap.total_verified || pos));
      const refs = Math.max(0, Number(snap.referrals || 0));
      return { pos, total, refs };
    }
  } catch {}
  const mine = encodeURIComponent(row.verified_at || row.updated_at || new Date().toISOString());
  let [pos, total, refs] = await Promise.all([
    dbCount(env, `status=eq.verified&verified_at=lte.${mine}`).catch(() => 0),
    dbCount(env, "status=eq.verified").catch(() => 0),
    dbCount(env, `referred_by=eq.${encodeURIComponent(id)}&status=eq.verified`).catch(() => 0),
  ]);
  pos = Math.max(1, pos);
  total = Math.max(pos, total);
  return { pos, total, refs };
}

async function sendHome(env, chatId, row, text, ctx = null) {
  const uid = String(row?.telegram_user_id || chatId);
  const access = row ? await resolveAccessContext(env, row).catch(() => null) : null;
  await syncMenuButton(env, chatId, access, ctx).catch(() => null);
  const markup = await proHomeMarkup(env, uid, row, access);
  return sendMessage(env, chatId, text, { disable_web_page_preview: true, reply_markup: markup });
}

function stageLabelFa(stage) {
  const map = {
    not_started: "⏳ منتظر دعوت و آغاز گزینش",
    q_goal: "🎯 در حال پاسخ (گام ۱ از ۳: هدف)",
    q_motivation: "💡 در حال پاسخ (گام ۲ از ۳: انگیزه)",
    q_evidence: "🤝 در حال پاسخ (گام ۳ از ۳: تعهد)",
    q_commitment: "🤝 در حال پاسخ (گام ۳ از ۳: تعهد)",
    under_review: "🔍 در حال ارزیابی خودکار",
    needs_evidence: "✍️ نیازمند تکمیل توضیح",
    ready_for_admin: "⚖️ آماده تصمیم نهایی مدیریت (سهمیه ۰ تا ۳ نفر)",
    admitted: "🎉 پذیرفته‌شده در حلقه منتخب کاسپیر",
    rejected: "🕊 عدم پذیرش در نوبت فعلی",
  };
  return map[stage] || map.not_started;
}

async function sendStatusCard(env, chatId, row, ctx = null) {
  const id = String(row.telegram_user_id);
  const [snap, access] = await Promise.all([
    fetchMemberSnapshot(env, id, row),
    resolveAccessContext(env, row),
  ]);
  const c = { verified: row.status === "verified", position: snap.pos, referrals: snap.refs, invited: !!row.invite_at };
  const unlockedCount = MEDALS.filter((m) => m.test(c)).length;
  const policyText = access.policyAccepted
    ? `✅ امضاشده (${row.policy_signature || "تاییدشده"})`
    : "📝 هنوز امضا نشده (وارد برنامه شو)";
  const summary =
    `📊 وضعیت لحظه‌ای پرونده‌ت تو کاسپیر\n\n` +
    `👤 نام: ${row.first_name || "عضو کاسپیر"}\n` +
    `🛡 هویت سرور: ✅ تاییدشده\n` +
    `📜 تعهدنامه و خط مشی: ${policyText}\n` +
    `🎯 وضعیت گزینش: ${stageLabelFa(row.screening_stage)}\n` +
    (Number(row.total_score || 0) > 0 ? `📈 شاخص کیفیت پاسخ‌ها: ${fa(row.total_score)} از ۱۰۰\n` : "") +
    `🏅 نشان‌های کسب‌شده: ${fa(unlockedCount)} از ۶ نشان\n` +
    `🤝 معرفی‌های موفق: ${fa(snap.refs)} همراه\n` +
    (access.mainAppUnlocked ? "\n🚀 دسترسی نسخه اصلی: فعال و آماده استفاده" : "\n⏳ دسترسی نسخه اصلی: پس از پذیرش نهایی مدیریت باز می‌شود");
  return sendHome(env, chatId, row, summary, ctx);
}

async function sendMedalsCard(env, chatId, row) {
  const id = String(row.telegram_user_id);
  const snap = await fetchMemberSnapshot(env, id, row);
  const c = { verified: row.status === "verified", position: snap.pos, referrals: snap.refs, invited: !!row.invite_at };
  const titles = {
    member: "عضو کاسپیر",
    pioneer: "پیش‌گام نخستین",
    explorer: "کاشف",
    companion: "هم‌مسیر",
    bright: "شاخص",
    star: "ستاره",
  };
  const unlockedCount = MEDALS.filter((m) => m.test(c)).length;
  const lines = MEDALS.map((m) => {
    const ok = m.test(c);
    return `${ok ? "🏅" : "🔒"} ${titles[m.id] || m.id} — ${m.hint}`;
  });
  const rows = await homeRows(env);
  rows.push([{ text: "🎟 دریافت رمز دعوت اختصاصی", callback_data: "casper_invite" }]);
  return sendMessage(
    env,
    chatId,
    `🏆 کلکسیون نشان‌های فلزی کاسپیر (${fa(unlockedCount)} از ۶ باز شده)\n\n${lines.join("\n")}\n\n✨ نمای سه‌بعدی و جزئیات هر جام داخل مینی‌اپ کاسپیر در دسترس است.`,
    { disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } }
  );
}

async function sendRulesCard(env, chatId, row) {
  const base = await publicUrl(env);
  const signedLine = row?.policy_accepted_at && row?.policy_signature
    ? `\n\n✅ وضعیتت: امضاشده با نام «${row.policy_signature}» (نسخه‌ی ${toFaDigits(POLICY_VERSION)})`
    : "\n\n✍️ برای تکمیل و امضای دیجیتال منشور، از دکمه‌ی زیر وارد برنامه شو.";
  const buttons = [];
  if (base.startsWith("https://")) {
    buttons.push([{ text: "📜 مشاهده و امضا در برنامه کاسپیر", web_app: { url: `${base}/app` } }]);
  }
  return sendMessage(
    env,
    chatId,
    `📜 منشور، قوانین و حریم خصوصی کاسپیر (نسخه‌ی ${toFaDigits(POLICY_VERSION)})\n\n` +
      "۱. 🛡 حریم خصوصی واقعی: شماره همراه شما فقط برای احراز هویت و حفظ امنیت حساب استفاده می‌شود و هر زمان با /stop قابل پاک‌سازی است.\n" +
      "۲. 🎯 پذیرش کیفی و انسانی: روزانه بین ۰ تا حداکثر ۳ نفر بر اساس صداقت هدف، انگیزه و همراهی واقعی انتخاب می‌شوند.\n" +
      "۳. 🤝 احترام متقابل و شفافیت: هرگونه ارسال متن تکراری، فریب سیستم یا نقض آرامش جمعی باعث رد پرونده می‌شود." +
      signedLine,
    { disable_web_page_preview: true, ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}) }
  );
}

async function sendChannelCard(env, chatId, member) {
  const ch = member?.channel || channelHandle(env);
  const url = member?.url || channelUrl(env);
  return sendMessage(
    env,
    chatId,
    `📢 کانال رسمی کاسپیر\n\nشناسه کانال: ${ch}\n\nآخرین اطلاعیه‌ها، زمان باز شدن گزینش و به‌روزرسانی‌های اپلیکیشن فقط در همین کانال منتشر می‌شود:`,
    {
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [{ text: `📢 ورود به ${ch}`, url }],
          [{ text: "🔄 بررسی وضعیت عضویت", callback_data: "casper_check_channel" }],
        ],
      },
    }
  );
}

async function handleBotNotesList(env, chatId, row) {
  if (!row || row.status !== "verified") {
    return sendMessage(env, chatId, "🌱 اول با /start حسابت رو ثبت کن.");
  }
  const access = await resolveAccessContext(env, row);
  if (!access.mainAppUnlocked && !access.isAdmin) {
    return sendMessage(env, chatId, "🔒 کارپوشه یادداشت‌ها پس از پذیرش نهایی در نسخه اصلی برایتان باز می‌شود.");
  }
  const userId = String(row.telegram_user_id);
  let notes = [];
  try {
    notes =
      (await dbRequest(
        env,
        `casper_member_notes?telegram_user_id=eq.${encodeURIComponent(userId)}&select=id,title,body,created_at&order=updated_at.desc&limit=5`,
        { method: "GET" }
      )) || [];
  } catch (e) {
    if (e?.missingTable) {
      notes = (await kvReadJsonArray(env, `notes:${userId}`)).slice(0, 5);
    }
  }
  const listTxt = notes.length
    ? notes.map((n, i) => `${fa(i + 1)}. 📌 <b>${escapeHtml(n.title || "یادداشت")}</b>\n${escapeHtml(String(n.body || "").slice(0, 140))}`).join("\n\n")
    : "📭 هنوز یادداشتی ثبت نکرده‌اید.";
  return sendMessage(
    env,
    chatId,
    `🗂 <b>آخرین یادداشت‌های کارپوشه کاسپیر</b>\n\n${listTxt}\n\n✍️ برای ثبت سریع یه یادداشت تازه بنویس:\n\u200f<code>/note متن یادداشتت</code>`,
    { parse_mode: "HTML", disable_web_page_preview: true }
  );
}

async function handleBotNoteCreate(env, chatId, row, rawBody) {
  if (!row || row.status !== "verified") {
    return sendMessage(env, chatId, "🌱 اول با /start حسابت رو ثبت کن.");
  }
  const access = await resolveAccessContext(env, row);
  if (!access.mainAppUnlocked && !access.isAdmin) {
    return sendMessage(env, chatId, "🔒 ثبت یادداشت از ربات ویژه اعضای پذیرفته‌شده نسخه اصلی است.");
  }
  const noteBody = cleanUserText(rawBody, 2000);
  if (noteBody.length < 3) {
    return sendMessage(env, chatId, "✍️ متن یادداشت رو جلوی دستور بنویس؛ مثلاً:\n\u200f<code>/note مرور فصل ۲ زیست ساعت ۱۸</code>", { parse_mode: "HTML" });
  }
  const title = noteBody.split(/\s+/).slice(0, 5).join(" ").slice(0, 64) || "یادداشت سریع";
  const userId = String(row.telegram_user_id);
  try {
    await dbRequest(env, "casper_member_notes", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ telegram_user_id: userId, title, body: noteBody, ai_analysis: null }),
    });
  } catch (e) {
    if (!e?.missingTable) throw e;
    const list = await kvReadJsonArray(env, `notes:${userId}`);
    const nowIso = new Date().toISOString();
    list.unshift({ id: Date.now(), telegram_user_id: userId, title, body: noteBody, ai_analysis: null, created_at: nowIso, updated_at: nowIso });
    if (list.length > 40) list.length = 40;
    await kvSet(env, `notes:${userId}`, JSON.stringify(list));
  }
  return sendMessage(env, chatId, `✅ یادداشت «${title}» در کارپوشه کاسپیر ذخیره شد و در مینی‌اپ هم قابل مشاهده است.`);
}

async function handleBotSupportRelay(env, chatId, row, rawText, ctx = null, fromFreeText = false) {
  if (!row || row.status !== "verified") {
    return sendMessage(env, chatId, "🌱 برای ارتباط با تیم کاسپیر، اول با /start حسابت رو ثبت و تأیید کن.");
  }
  const text = cleanUserText(rawText, 2000);
  if (!text) {
    return sendMessage(
      env,
      chatId,
      "💬 پیامت رو برای تیم کاسپیر بنویس؛ مثلاً:\n\u200f<code>/support سلام، یه سؤال درباره‌ی زمان بررسی پرونده دارم</code>\n\nیا همین‌جا مستقیم پیام بده.",
      { parse_mode: "HTML" }
    );
  }
  const userId = String(row.telegram_user_id);
  if (limited(`relay:${userId}`, 12)) {
    return sendMessage(env, chatId, "⏳ چند لحظه صبر کن و دوباره پیام بده.");
  }
  try {
    await dbRequest(env, "casper_relay_messages", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ telegram_user_id: userId, sender_role: "member", body: text, delivered_to_tg: false }),
    });
  } catch (e) {
    if (!e?.missingTable) throw e;
    const list = await kvReadJsonArray(env, `relay:${userId}`);
    list.push({ id: Date.now(), telegram_user_id: userId, sender_role: "member", body: text, delivered_to_tg: false, created_at: new Date().toISOString() });
    if (list.length > 100) list.splice(0, list.length - 100);
    await kvSet(env, `relay:${userId}`, JSON.stringify(list));
  }
  const adminIds = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
  const kv = await getKvConfig(env).catch(() => ({}));
  const kvAdmin = kv.admin_chat || null;
  const targets = new Set([...adminIds, ...(kvAdmin ? [kvAdmin] : [])]);
  const notifyJob = (async () => {
    for (const tid of targets) {
      if (String(tid) === userId) continue;
      await enqueueOutbox(env, tid, "member_relay_notice", {
        text:
          `📩 پیام جدید از ${row.first_name || "عضو"} (${userId})${row.username ? ` @${row.username}` : ""}:\n\n` +
          `«${text}»\n\n` +
          "👈 برای پاسخ مستقیم، در پنل ادمین بخش «رله مستقیم» را باز کنید.",
      }, null, 1);
    }
    await kickOutbox(env, null, 10, 1);
  })();
  if (ctx?.waitUntil) ctx.waitUntil(notifyJob);

  const replyLead = fromFreeText
    ? "💬 پیامت مستقیم به تیم کاسپیر رسید.\nجوابش همین‌جا و تو کارپوشه‌ی برنامه برات میاد."
    : "✅ پیامت برای تیم کاسپیر ثبت شد؛ به محض جواب دادن تیم، همین‌جا خبرت می‌کنیم.";
  return sendMessage(env, chatId, replyLead, {
    reply_markup: {
      inline_keyboard: [
        [{ text: "📊 وضعیت پرونده", callback_data: "casper_status" }, { text: "🏅 نشان‌ها", callback_data: "casper_medals" }],
        [{ text: "📜 قوانین و خط مشی", callback_data: "casper_rules" }],
      ],
    },
  });
}

async function sendHelpGuide(env, chatId, isAdmin = false) {
  const adminLines = isAdmin
    ? "\n\n🛡 دستورهای مدیریت:\n• ورود امن به میز مدیریت: /panel\n• تست کامل گزینش با حساب خودم: /selftest\n• بازگشت وجه ستاره: /refund\n• آخرین بازخوردها: /feedbacks"
    : "";
  const uid = String(chatId);
  return sendMessage(
    env,
    chatId,
    "🧭 راهنمای هوشمند ربات کاسپیر\n\n" +
      "• منوی اصلی: /menu\n" +
      "• ورود، احراز و پیگیری گزینش: /start\n" +
      "• وضعیت پرونده: /status · نشان‌ها: /medals · دعوت دوستان: /invite\n\n" +
      "🎓 برای اعضای دارای دسترسی:\n" +
      "• تمرین هوشمند: /practice · آزمون کوتاه: /exam · پیشرفت من: /progress\n" +
      "• معلم خصوصی و مشاور: /tutor · مرور اشتباه‌ها: /mistakes · برنامه‌ی هفته: /plan · عکس سؤالت رو بفرست تا قدم‌به‌قدم حلش کنیم\n" +
      "• استرس و انگیزه: /calm · فکر مزاحم: /thought · شروع ۵ دقیقه‌ای: /focus · عقب افتادم: /comeback · روش خواندن: /howto\n" +
      "• هر سؤال درسی را همین‌جا بنویس یا پیام صوتی بفرست؛ دستیار هوشمند جواب می‌دهد.\n" +
      "  می‌توانی کار هم بخواهی: «یه آزمون زیست ۱۰ سؤالی بگیر»، «پیشرفتم رو نشون بده»، «اپ رو باز کن»\n" +
      "• پلتفرم یادگیری: /platform · پرمیوم با ستاره‌ی تلگرام: /premium\n\n" +
      "• پیام به تیم: /support · نظر و پیشنهاد: /feedback\n" +
      "• قوانین و حریم خصوصی: /rules · لغو عضویت و حذف اطلاعات: /stop\n" +
      `• 📱 اپلیکیشن اندروید: ${APP_SOON_TEXT}` +
      adminLines,
    { reply_markup: await kb(env, uid, [[{ t: "🏠 منوی اصلی", a: "h" }, { t: "💬 پشتیبانی", a: "sp" }]]) }
  );
}

async function revealInvite(env, chatId, row) {
  const id = String(row.telegram_user_id);
  const code = inviteCode(id);
  const bot = await botUsername(env).catch(() => null);
  const first = !!(
    await dbRequest(
      env,
      `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}&status=eq.verified&invite_at=is.null`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ invite_at: new Date().toISOString() }),
      }
    )
  )?.length;

  const link = bot ? `https://t.me/${bot}?start=ref_${code}` : "";
  const rows = [];
  if (link) {
    rows.push([
      {
        text: "📨 ارسال دعوت‌نامه برای همراهان",
        url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(SHARE_TEXT)}`,
      },
    ]);
  }
  rows.push(...(await homeRows(env)));
  return sendMessage(
    env,
    chatId,
    `🎟 <b>رمز دعوت اختصاصی تو در کاسپیر</b>\n\n` +
      `<code>CSP-${code}</code>\n\n` +
      (link ? `🔗 نشانی مستقیم:\n${link}\n\n` : "") +
      "✨ هر دوستی که با لینکت بیاد، امتیاز و نشان‌های کلکسیونت رو بالاتر می‌بره." +
      (first ? "\n\n🏅 نشان «کاشف» همین الان تو کلکسیونت باز شد!" : ""),
    { parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: rows }, ...(first ? fxExtra(chatId, "party") : {}) } // new medal «کاشف»
  );
}

async function executeAccountErase(env, chatId, userId, messageId = null) {
  const existing = await dbGetUser(env, userId).catch(() => null);
  const nextVer = Number(existing?.session_version || 1) + 1;
  await dbPatchUser(env, userId, {
    first_name: null,
    username: null,
    phone_number: null,
    otp_hash: null,
    otp_expires_at: null,
    attempts: 0,
    consent_at: null,
    verified_at: null,
    invite_at: null,
    screening_stage: "not_started",
    screening_goal: null,
    screening_motivation: null,
    screening_evidence: null,
    screening_commitment: null,
    signal_score: 0,
    ai_score: null,
    ai_verdict: null,
    ai_summary: null,
    total_score: 0,
    admitted_at: null,
    admitted_day: null,
    app_access_granted: false,
    policy_version: null,
    policy_accepted_at: null,
    policy_signature: null,
    screening_invited: false,
    screening_invited_at: null,
    admin_note: null,
    session_version: nextVer,
    status: "declined",
    updated_at: new Date().toISOString(),
  });
  await kvSet(env, `u_meta:${userId}`, "{}").catch(() => {});
  await dbRequest(env, `casper_member_notes?telegram_user_id=eq.${encodeURIComponent(userId)}`, { method: "DELETE" }).catch(() => {});
  await dbRequest(env, `casper_relay_messages?telegram_user_id=eq.${encodeURIComponent(userId)}`, { method: "DELETE" }).catch(() => {});
  await kvSet(env, `notes:${userId}`, "[]").catch(() => {});
  await kvSet(env, `relay:${userId}`, "[]").catch(() => {});
  await eraseExtendedUserData(env, userId).catch(() => {});
  const doneMsg = "🕊 درخواستت انجام شد.\n\nهمه‌ی اطلاعات پرونده، یادداشت‌ها و شماره‌ت کامل پاک شد و دیگه پیامی برات نمی‌فرستیم. هر وقت آماده بودی با /start برگرد.";
  if (messageId) {
    await editMessage(env, chatId, messageId, doneMsg);
    return;
  }
  await sendMessage(env, chatId, doneMsg, { reply_markup: { remove_keyboard: true } });
}

async function handleStop(message, env, rawText = "") {
  const userId = String(message.from.id);
  if (/confirm|تایید|تأیید/i.test(rawText)) {
    return executeAccountErase(env, message.chat.id, userId, null);
  }
  return sendMessage(
    env,
    message.chat.id,
    "⚠️ مطمئنی می‌خوای پرونده، نشان‌ها و شماره‌ت رو کامل از کاسپیر پاک کنی؟\n\nاین کار برگشت‌پذیر نیست:",
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: "🗑 بله، پرونده و داده‌هایم پاک شود", callback_data: "casper_stop_confirm" }],
          [{ text: "↩️ انصراف و بازگشت", callback_data: "casper_stop_cancel" }],
        ],
      },
    }
  );
}

async function handlePanel(message, env) {
  const ids = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!ids.includes(String(message.from.id))) return;
  if (!env.ADMIN_URL || !env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return sendMessage(
      env,
      message.chat.id,
      "\u200f⚠️ ADMIN_URL یا ADMIN_SESSION_SECRET (حداقل ۳۲ نویسه) تنظیم نشده است.\n\n🛠 حالت به‌روزرسانی: دکمه‌های زیر",
      { reply_markup: mtKeyboard() }
    );
  }
  const token = await signToken(env.ADMIN_SESSION_SECRET, {
    k: "login",
    u: String(message.from.id),
    e: Math.floor(Date.now() / 1000) + 300,
    jti: randomHex(12),
  });
  const base = env.ADMIN_URL.replace(/\/$/, "");
  return sendMessage(
    env,
    message.chat.id,
    `🛡 میز مدیریت کاسپیر آماده است!\n\nدکمهٔ پایین به‌طور خودکار با نشست امن تلگرام باز می‌شود. برای باز کردن در مرورگر نیز این لینک یک‌بارمصرف ۵ دقیقه اعتبار دارد:\n${base}/login?t=${token}`,
    {
      disable_web_page_preview: true,
      ...(base.startsWith("https://")
        ? { reply_markup: { inline_keyboard: [[{ text: "🛡 باز کردن پنل مدیریت کاسپیر", web_app: { url: base } }], ...mtKeyboard().inline_keyboard] } }
        : { reply_markup: mtKeyboard() }),
    }
  );
}

async function handleBotSelfTest(message, env) {
  const userId = String(message.from.id);
  if (!isAdminUser(env, userId)) return;
  const now = new Date().toISOString();
  await dbPatchUser(env, userId, {
    screening_invited: true,
    screening_invited_at: now,
    screening_stage: "q_goal",
    screening_goal: null,
    screening_motivation: null,
    screening_evidence: null,
    screening_commitment: null,
    signal_score: 0,
    ai_score: null,
    ai_verdict: null,
    ai_summary: null,
    total_score: 0,
    admitted_at: null,
    admitted_day: null,
    app_access_granted: false,
    admin_note: null,
    updated_at: now,
  });
  await sendMessage(
    env,
    message.chat.id,
    "🧪 حالت تست ادمین فعال شد!\n\nپرونده شما به گام ۱ پرسش‌نامه بازگشت و دسترسی مستقیم نسخه اصلی موقتاً بسته شد تا کل فرآیند گزینش را خودتان تجربه کنید.\n\n" +
      SCREENING_STEPS[0].prompt
  );
}

// ============================================================================
// Android App Hardened API Routes & Unified Screening / Main Workspace APIs
// ============================================================================

async function handleOtpSend(request, env) {
  try {
    const rawBody = await readBoundedText(request, 2048);
    if (rawBody === null) return J({ error: "درخواست نامعتبر است." }, 400);
    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return J({ error: "فرمت JSON نامعتبر است." }, 400);
    }

    const normalized = normalizePhone(body?.phone);
    if (!normalized) {
      return J({ error: "شماره موبایل معتبر نیست (مثلاً: ۰۹۱۲۳۴۵۶۷۸۹)" }, 400);
    }

    const clientIp = (request.headers.get("CF-Connecting-IP") || "unknown").trim().slice(0, 64);
    if (await isRateLimitedPersistent(env, `otp_ip:${clientIp}`, 12, 900_000)) {
      return J({ error: "تعداد درخواست‌ها از این نشانی زیاد بوده است؛ چند دقیقه بعد دوباره امتحان کنید." }, 429);
    }
    if (await isRateLimitedPersistent(env, `otp_ph:${await sha256Hex(normalized)}`, 5, 900_000)) {
      return J({ error: "درخواست کد برای این شماره بیش از حد مجاز بوده است؛ چند دقیقه دیگر تلاش کنید." }, 429);
    }

    const row = await findUserByPhone(env, normalized);
    if (!row) {
      return J(
        {
          error:
            "این شماره هنوز در ربات تلگرام ثبت نشده است. ابتدا در ربات Start بزنید و شماره‌تان را ارسال کنید.",
        },
        400
      );
    }
    if (row.status === "declined") {
      return J(
        {
          error:
            "عضویت این شماره پیش‌تر لغو شده است. برای نام‌نویسی تازه، ربات تلگرام را دوباره Start کنید.",
        },
        400
      );
    }

    const member = await checkChannelMembership(env, row.telegram_user_id, true);
    if (!member.ok) {
      return J(
        {
          error: member.apiError
            ? `استعلام عضویت در کانال ${member.channel} با خطای موقت روبه‌رو شد؛ لطفاً کمی بعد دوباره تلاش کنید.`
            : `برای ورود به اپلیکیشن، ابتدا عضویت خود در کانال رسمی کاسپیر (${member.channel}) را تکمیل کنید و دوباره امتحان کنید.`,
          channel_required: true,
          channel_handle: member.channel,
          channel_url: member.url,
          ...(member.apiError ? { channel_error: member.reason } : {}),
        },
        403
      );
    }

    const otp = generateSecureOtp6();
    const otpHash = await hashOtpServer(env, row.telegram_user_id, otp);
    const nowMs = Date.now();
    const expiresIso = new Date(nowMs + 180_000).toISOString();

    await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(String(row.telegram_user_id))}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        otp_hash: otpHash,
        otp_expires_at: expiresIso,
        attempts: 0,
        updated_at: new Date(nowMs).toISOString(),
      }),
    });

    const tgText =
      "🔐 <b>کد ورود به برنامه کاسپیر</b>\n\n" +
      `کد یک‌بارمصرف: <code>${otp}</code>\n` +
      "⏳ اعتبار این کد ۳ دقیقه است. اگر شما درخواست نداده‌اید، این پیام را نادیده بگیرید.";

    try {
      await sendAndGuarantee(env, row.telegram_user_id, "otp_code", {
        text: tgText,
        parse_mode: "HTML",
      });
    } catch {
      return J(
        { error: "ربات نتوانست به حساب تلگرام شما پیام بفرستد. مطمئن شوید ربات را مسدود نکرده‌اید." },
        502
      );
    }

    const bot = await botUsername(env).catch(() => "CasperBot");
    return J({
      ok: true,
      sent: true,
      status: "sent",
      expires_in: 180,
      bot_username: bot,
      message: "کد ۶ رقمی توسط ربات به تلگرام شما ارسال شد.",
    });
  } catch (e) {
    console.error("otp/send error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

async function handleOtpVerify(request, env) {
  try {
    const rawBody = await readBoundedText(request, 2048);
    if (rawBody === null) return J({ error: "درخواست نامعتبر است." }, 400);
    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return J({ error: "فرمت JSON نامعتبر است." }, 400);
    }

    const normalized = normalizePhone(body?.phone);
    const cleanCode = String(body?.code || "").replace(/[^\d]/g, "");
    if (!normalized || cleanCode.length !== 6) {
      return J({ error: "شماره یا کد تایید ۶ رقمی نامعتبر است." }, 400);
    }

    const clientIp = (request.headers.get("CF-Connecting-IP") || "unknown").trim().slice(0, 64);
    if (await isRateLimitedPersistent(env, `ver_ip:${clientIp}`, 20, 900_000)) {
      return J({ error: "تعداد تلاش‌های بررسی کد بیش از حد بوده است؛ کمی بعد تلاش کنید." }, 429);
    }

    const row = await findUserByPhone(env, normalized);
    if (!row || row.status === "declined") {
      return J({ error: "حساب فعالی برای این شماره یافت نشد." }, 400);
    }
    if (!row.otp_hash || !row.otp_expires_at) {
      return J({ error: "کد فعالی برای این شماره ثبت نشده است. لطفاً درخواست کد جدید بدهید." }, 400);
    }

    const attempts = Number(row.attempts || 0);
    if (attempts >= 5) {
      return J({ error: "تعداد تلاش‌های نادرست به سقف مجاز رسیده است. لطفاً کد تازه‌ای بگیرید." }, 429);
    }

    const expMs = Date.parse(row.otp_expires_at);
    if (!Number.isFinite(expMs) || expMs < Date.now()) {
      return J({ error: "کد تایید منقضی شده است. لطفاً دوباره درخواست کد بدهید." }, 400);
    }

    const expectedHash = await hashOtpServer(env, row.telegram_user_id, cleanCode);
    if (!constantTimeEqual(expectedHash, String(row.otp_hash))) {
      const nextAttempts = attempts + 1;
      await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(String(row.telegram_user_id))}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          attempts: nextAttempts,
          ...(nextAttempts >= 5 ? { otp_hash: null, otp_expires_at: null } : {}),
          updated_at: new Date().toISOString(),
        }),
      }).catch(() => {});
      return J(
        {
          error:
            nextAttempts >= 5
              ? "کد واردشده نادرست است و کد فعلی باطل شد. درخواست کد تازه بدهید."
              : "کد ۶ رقمی نادرست است.",
        },
        400
      );
    }

    const now = new Date().toISOString();
    const sessionVer = Number(row.session_version || 1);
    await dbPatchUser(env, String(row.telegram_user_id), {
      otp_hash: null,
      otp_expires_at: null,
      attempts: 0,
      status: "verified",
      consent_at: row.consent_at || now,
      verified_at: row.verified_at || now,
      screening_stage: row.screening_stage || "not_started",
      updated_at: now,
    });

    const secret = await appSessionSecret(env);
    const nowSec = Math.floor(Date.now() / 1000);
    const sessionToken = await signToken(secret, {
      k: "app_session",
      sub: String(row.telegram_user_id),
      ver: sessionVer,
      iat: nowSec,
      exp: nowSec + 30 * 86400,
      jti: randomHex(8),
    });

    return J({
      ok: true,
      verified: true,
      status: "verified",
      telegram_user_id: String(row.telegram_user_id),
      session_token: sessionToken,
      name: row.first_name || "عضو کاسپیر",
      message: "ورود با موفقیت انجام شد.",
    });
  } catch (e) {
    console.error("otp/verify error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

async function authenticateAppSession(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  if (!token || token.length > 1024) return null;

  const secret = await appSessionSecret(env);
  const payload = await verifyToken(secret, token);
  if (!payload || payload.k !== "app_session" || !payload.sub) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(payload.exp) || payload.exp < nowSec) return null;

  const row = await dbGetUser(env, String(payload.sub));
  if (!row || row.status === "declined") return null;
  const currentVer = Number(row.session_version || 1);
  if (Number(payload.ver || 1) !== currentVer) return null;
  return row;
}

function extractInitData(request, fallbackBodyText = null) {
  const b64 = request.headers.get("X-Tg-InitData-B64");
  if (b64) {
    const decoded = decodeB64uUtf8(b64);
    if (decoded) return decoded;
  }
  const plain = request.headers.get("X-Tg-InitData");
  if (plain) return plain;
  return fallbackBodyText || "";
}

async function authenticateClient(request, env, fallbackBodyText = null) {
  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const row = await authenticateAppSession(request, env);
    if (!row) return { error: J({ error: "نشست شما منقضی یا لغو شده است؛ لطفاً دوباره وارد شوید." }, 401) };
    return {
      mode: "bearer",
      id: String(row.telegram_user_id),
      user: { id: String(row.telegram_user_id), first_name: row.first_name || "", username: row.username || null },
      row,
    };
  }
  const initRaw = extractInitData(request, fallbackBodyText);
  const user = await verifyInitData(env, initRaw);
  if (!user?.id) return { error: J({ error: EXPIRED }, 401) };
  const id = String(user.id);
  const row = await dbGetUser(env, id);
  return { mode: "miniapp", id, user, row };
}

async function buildUnifiedClientPayload(env, user, row, member, appUrl) {
  const id = String(user.id);
  const status = row?.status || "none";
  let pos = 0;
  let total = 0;
  let refs = 0;
  if (status === "verified") {
    const snap = await fetchMemberSnapshot(env, id, row);
    pos = snap.pos;
    total = snap.total;
    refs = snap.refs;
  }

  const invited = !!row?.invite_at;
  const code = inviteCode(id);
  const [bot, access] = await Promise.all([
    botUsername(env).catch(() => null),
    resolveAccessContext(env, row),
  ]);
  const nextMilestone = [1, 5, 10].find((x) => x > refs) || null;
  const c = { verified: status === "verified", position: pos, referrals: refs, invited };
  const screeningStage = row?.screening_stage || "not_started";

  return {
    ok: true,
    channel_required: false,
    channel_handle: member.channel,
    channel_url: member.url,
    telegram_user_id: id,
    phone_number: row?.phone_number || null,
    name: row?.first_name || user.first_name || "عضو کاسپیر",
    username: row?.username || user.username || null,
    status,
    is_admin: access.isAdmin,
    release_mode: access.releaseMode,
    intake_phase: access.intakePhase,
    daily_cap: access.dailyCap,
    policy_version: row?.policy_version || null,
    policy_required_version: POLICY_VERSION,
    policy_accepted: access.policyAccepted,
    policy_accepted_at: row?.policy_accepted_at || null,
    policy_signature: row?.policy_signature || null,
    screening_invited: access.screeningInvited,
    screening_open: access.screeningOpen,
    app_access_granted: !!row?.app_access_granted,
    main_app_unlocked: access.mainAppUnlocked,
    screening_stage: screeningStage,
    screening_answers: {
      goal: row?.screening_goal || "",
      motivation: row?.screening_motivation || "",
      evidence: row?.screening_evidence || "",
      commitment: row?.screening_commitment || "",
    },
    signal_score: Number(row?.signal_score || 0),
    ai_score: row?.ai_score != null ? Number(row.ai_score) : null,
    ai_verdict: row?.ai_verdict || null,
    ai_summary: row?.ai_summary || null,
    total_score: Number(row?.total_score || 0),
    admin_note: row?.admin_note || null,
    admitted_at: row?.admitted_at || null,
    position: pos,
    total_verified: total,
    total,
    referrals: refs,
    next_milestone: nextMilestone,
    next: nextMilestone,
    joined_iso: row?.verified_at || row?.created_at || null,
    joined: row?.verified_at || row?.created_at || null,
    invite_revealed: invited,
    invite_code: `CSP-${code}`,
    invite_link: bot ? `https://t.me/${bot}?start=ref_${code}` : null,
    invite: invited
      ? {
          revealed: true,
          code: `CSP-${code}`,
          ...(bot ? { link: `https://t.me/${bot}?start=ref_${code}` } : {}),
        }
      : { revealed: false },
    site_url: siteUrl(env),
    site: siteUrl(env),
    app_url: appUrl,
    medals: MEDALS.map((m) => ({ id: m.id, unlocked: !!m.test(c), hint: m.hint })),
    platform_url: access.mainAppUnlocked ? (await platformUrl(env).catch(() => "")) || null : null,
  };
}

async function handleAppState(request, env, ctx = null) {
  try {
    const row = await authenticateAppSession(request, env);
    if (!row) return J({ error: "نشست شما منقضی یا لغو شده است؛ لطفاً دوباره وارد شوید." }, 401);

    const id = String(row.telegram_user_id);
    if (limited(`app:${id}`)) return J({ error: RETRY }, 429);

    kickOutbox(env, ctx, 6, 3);

    const bypass = new URL(request.url).searchParams.get("check") === "1";
    const [memberRaw, appUrl] = await Promise.all([
      checkChannelMembership(env, id, bypass),
      resolveAppUrl(env).catch(() => null),
    ]);
    const member =
      !memberRaw.ok && memberRaw.configError && isAdminUser(env, id)
        ? { ...memberRaw, ok: true, adminConfigWarning: true }
        : memberRaw;
    if (!member.ok) {
      return J({
        ok: true,
        channel_required: true,
        channel_handle: member.channel,
        channel_url: member.url,
        ...(member.apiError ? { channel_error: member.reason } : {}),
        telegram_user_id: id,
        phone_number: row.phone_number || null,
        name: row.first_name || "عضو کاسپیر",
        username: row.username || null,
        status: row.status || "verified",
        is_admin: isAdminUser(env, id),
        site_url: siteUrl(env),
        app_url: appUrl,
      });
    }

    return J(
      await buildUnifiedClientPayload(
        env,
        { id, first_name: row.first_name || "", username: row.username || null },
        row,
        member,
        appUrl
      )
    );
  } catch (e) {
    console.error("api/waitlist error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

async function handleMe(request, env, ctx = null) {
  try {
    const bodyText = await readBoundedText(request, 8192);
    if (bodyText === null) return J({ error: "حجم درخواست بیش از حد مجاز است." }, 400);
    const initRaw = extractInitData(request, bodyText);
    const user = await verifyInitData(env, initRaw);
    if (!user?.id) return J({ error: EXPIRED }, 401);
    if (limited(user.id)) return J({ error: RETRY }, 429);

    kickOutbox(env, ctx, 6, 3);

    const bypass = new URL(request.url).searchParams.get("check") === "1";
    const [memberRaw, row, appUrl] = await Promise.all([
      checkChannelMembership(env, user.id, bypass),
      dbGetUser(env, String(user.id)),
      resolveAppUrl(env).catch(() => null),
    ]);
    const member =
      !memberRaw.ok && memberRaw.configError && isAdminUser(env, user.id)
        ? { ...memberRaw, ok: true, adminConfigWarning: true }
        : memberRaw;
    if (!member.ok) {
      return J({
        ok: true,
        name: user.first_name || "",
        status: "channel_required",
        channel_required: true,
        channel_handle: member.channel,
        channel_url: member.url,
        ...(member.apiError ? { channel_error: member.reason } : {}),
        ...(appUrl ? { app_url: appUrl } : {}),
      });
    }

    if (!row || row.status !== "verified") {
      return J({
        ok: true,
        name: user.first_name || "",
        status: row?.status || "none",
        is_admin: isAdminUser(env, user.id),
        position: 0,
        total: 0,
        referrals: 0,
        medals: [],
        invite: { revealed: false },
        ...(appUrl ? { app_url: appUrl } : {}),
      });
    }

    return J(await buildUnifiedClientPayload(env, user, row, member, appUrl));
  } catch (e) {
    console.error("me error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

async function handlePolicySign(request, env) {
  try {
    const rawBody = await readBoundedText(request, 12288);
    if (rawBody === null) return J({ error: "حجم درخواست بیش از حد مجاز است." }, 400);
    let body;
    try {
      body = JSON.parse(rawBody || "{}");
    } catch {
      return J({ error: "ساختار JSON نامعتبر است." }, 400);
    }

    const auth = await authenticateClient(request, env, body?.initData || null);
    if (auth.error) return auth.error;
    const { id, user, row } = auth;
    if (!row || row.status !== "verified") {
      return J({ error: "ابتدا در ربات تلگرام احراز حساب را تکمیل کنید." }, 403);
    }
    if (limited(`policy:${id}`, 12)) return J({ error: RETRY }, 429);

    const memberRaw = await checkChannelMembership(env, id, false);
    const member =
      !memberRaw.ok && memberRaw.configError && isAdminUser(env, id)
        ? { ...memberRaw, ok: true, adminConfigWarning: true }
        : memberRaw;
    if (!member.ok) {
      return J({ error: `ابتدا عضویت در ${member.channel} را تکمیل کنید.`, channel_required: true }, 403);
    }

    if (body?.agreed !== true) {
      return J({ error: "برای ثبت تعهدنامه، تیک تایید قوانین و خط مشی الزامی است." }, 400);
    }
    const sig = cleanUserText(body?.signature, 80);
    const letterCount = (sig.match(/[\p{L}]/gu) || []).length;
    if (sig.length < 2 || letterCount < 2) {
      return J({ error: "لطفاً نام و نام خانوادگی کامل خود را به عنوان امضای دیجیتال وارد کنید." }, 400);
    }

    const now = new Date().toISOString();
    const saved = await dbPatchUser(env, id, {
      policy_version: POLICY_VERSION,
      policy_accepted_at: now,
      policy_signature: sig,
      consent_at: row.consent_at || now,
      updated_at: now,
    });

    const appUrl = await resolveAppUrl(env).catch(() => null);
    return J(await buildUnifiedClientPayload(env, user, saved || { ...row, policy_version: POLICY_VERSION, policy_accepted_at: now, policy_signature: sig }, member, appUrl));
  } catch (e) {
    console.error("policy/sign error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

async function handleScreeningSubmit(request, env, ctx = null) {
  try {
    const rawBody = await readBoundedText(request, 16384);
    if (rawBody === null) return J({ error: "حجم داده‌های ارسالی بیش از حد مجاز است." }, 400);
    let body;
    try {
      body = JSON.parse(rawBody || "{}");
    } catch {
      return J({ error: "ساختار JSON نامعتبر است." }, 400);
    }

    const auth = await authenticateClient(request, env, body?.initData || null);
    if (auth.error) return auth.error;
    const { id, user, row } = auth;
    if (!row || row.status !== "verified") {
      return J({ error: "ابتدا در ربات تلگرام احراز شماره را تکمیل کنید." }, 403);
    }
    if (row.screening_stage === "admitted") {
      return J({ error: "پرونده شما پیش‌تر پذیرفته شده است." }, 409);
    }
    const access = await resolveAccessContext(env, row);
    if (!access.policyAccepted && !access.isAdmin) {
      return J({ error: "پیش از تکمیل پرسش‌نامه، مطالعه و امضای قوانین و خط مشی کاسپیر الزامی است." }, 403);
    }
    if (!access.screeningOpen) {
      return J({
        error: "مرحله پرسش‌نامه هنوز برای حساب شما باز نشده است؛ به محض انتخاب از سوی مدیریت پیام «شما انتخاب شدید» برای شما ارسال خواهد شد.",
      }, 403);
    }
    if (limited(`screen:${id}`, 15)) return J({ error: RETRY }, 429);

    const memberRaw = await checkChannelMembership(env, id, false);
    const member =
      !memberRaw.ok && memberRaw.configError && isAdminUser(env, id)
        ? { ...memberRaw, ok: true, adminConfigWarning: true }
        : memberRaw;
    if (!member.ok) {
      return J({ error: `ابتدا عضویت در ${member.channel} را تکمیل کنید.`, channel_required: true }, 403);
    }

    const answers = [body.goal, body.motivation, body.commitment].map((v) => cleanUserText(v, 1500));
    const cleanValues = [];
    for (let i = 0; i < SCREENING_STEPS.length; i++) {
      const check = validateScreeningAnswer(SCREENING_STEPS[i], answers[i], cleanValues);
      if (!check.ok) {
        return J({ error: `خطا در ${SCREENING_STEPS[i].title}: ${check.error}`, field: SCREENING_STEPS[i].stage }, 400);
      }
      cleanValues.push(check.value);
    }

    const now = new Date().toISOString();
    const saved = await dbPatchUser(env, id, {
      screening_goal: cleanValues[0],
      screening_motivation: cleanValues[1],
      screening_evidence: null,
      screening_commitment: cleanValues[2],
      screening_stage: "under_review",
      screening_submitted_at: now,
      updated_at: now,
    });

    const evaluated = await runStageTwoEvaluation(env, saved || {
      ...row,
      screening_goal: cleanValues[0],
      screening_motivation: cleanValues[1],
      screening_evidence: null,
      screening_commitment: cleanValues[2],
    }, ctx);

    const appUrl = await resolveAppUrl(env).catch(() => null);
    return J(await buildUnifiedClientPayload(env, user, evaluated, member, appUrl));
  } catch (e) {
    console.error("screening submit error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

async function kvReadJsonArray(env, key) {
  try {
    const raw = await kvGet(env, key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function handleWorkspaceNotesList(request, env) {
  try {
    const auth = await authenticateClient(request, env);
    if (auth.error) return auth.error;
    const access = await resolveAccessContext(env, auth.row);
    if (!access.mainAppUnlocked && !access.isAdmin) {
      return J({ error: "دسترسی به نسخه اصلی هنوز برای این پرونده فعال نشده است." }, 403);
    }
    try {
      const rows =
        (await dbRequest(
          env,
          `casper_member_notes?telegram_user_id=eq.${encodeURIComponent(auth.id)}&select=*&order=updated_at.desc&limit=40`
        )) || [];
      return J({ ok: true, notes: rows });
    } catch (e) {
      if (!e?.missingTable) throw e;
      const rows = await kvReadJsonArray(env, `notes:${auth.id}`);
      return J({ ok: true, notes: rows.slice(0, 40) });
    }
  } catch (e) {
    return J({ error: e?.message || RETRY }, 500);
  }
}

async function handleWorkspaceNoteCreate(request, env) {
  try {
    const rawBody = await readBoundedText(request, 16384);
    if (rawBody === null) return J({ error: "متن بیش از حد طولانی است." }, 400);
    let body;
    try {
      body = JSON.parse(rawBody || "{}");
    } catch {
      return J({ error: "ساختار JSON نامعتبر است." }, 400);
    }
    const auth = await authenticateClient(request, env, body?.initData || null);
    if (auth.error) return auth.error;
    const access = await resolveAccessContext(env, auth.row);
    if (!access.mainAppUnlocked && !access.isAdmin) {
      return J({ error: "دسترسی به نسخه اصلی هنوز فعال نیست." }, 403);
    }
    const title = cleanUserText(body?.title, 120);
    const noteBody = cleanUserText(body?.body, 4000);
    if (!title || !noteBody) return J({ error: "عنوان و متن یادداشت نمی‌تواند خالی باشد." }, 400);
    const aiAnalysis = body?.ai_analysis ? cleanUserText(body.ai_analysis, 2000) : null;

    try {
      const inserted = await dbRequest(env, "casper_member_notes", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          telegram_user_id: auth.id,
          title,
          body: noteBody,
          ai_analysis: aiAnalysis,
        }),
      });
      return J({ ok: true, note: inserted?.[0] || null });
    } catch (e) {
      if (!e?.missingTable) throw e;
      const list = await kvReadJsonArray(env, `notes:${auth.id}`);
      const nowIso = new Date().toISOString();
      const note = {
        id: Date.now() * 10 + (list.length % 10),
        telegram_user_id: auth.id,
        title,
        body: noteBody,
        ai_analysis: aiAnalysis,
        created_at: nowIso,
        updated_at: nowIso,
      };
      list.unshift(note);
      if (list.length > 40) list.length = 40;
      await kvSet(env, `notes:${auth.id}`, JSON.stringify(list));
      return J({ ok: true, note });
    }
  } catch (e) {
    return J({ error: e?.message || RETRY }, 500);
  }
}

async function handleWorkspaceNoteDelete(request, env, noteId) {
  try {
    if (!Number.isInteger(noteId) || noteId <= 0) {
      return J({ error: "شناسه یادداشت نامعتبر است." }, 400);
    }
    const auth = await authenticateClient(request, env);
    if (auth.error) return auth.error;
    try {
      const deleted = await dbRequest(
        env,
        `casper_member_notes?id=eq.${noteId}&telegram_user_id=eq.${encodeURIComponent(auth.id)}`,
        { method: "DELETE", headers: { Prefer: "return=representation" } }
      );
      if (!Array.isArray(deleted) || deleted.length === 0) {
        return J({ error: "یادداشت یافت نشد." }, 404);
      }
      return J({ ok: true });
    } catch (e) {
      if (!e?.missingTable) throw e;
      const list = await kvReadJsonArray(env, `notes:${auth.id}`);
      const next = list.filter((n) => Number(n?.id) !== noteId);
      if (next.length === list.length) {
        return J({ error: "یادداشت یافت نشد." }, 404);
      }
      await kvSet(env, `notes:${auth.id}`, JSON.stringify(next));
      return J({ ok: true });
    }
  } catch (e) {
    return J({ error: e?.message || RETRY }, 500);
  }
}

async function handleWorkspaceAnalyze(request, env) {
  try {
    const rawBody = await readBoundedText(request, 12288);
    if (rawBody === null) return J({ error: "متن ورودی طولانی است." }, 400);
    let body;
    try {
      body = JSON.parse(rawBody || "{}");
    } catch {
      return J({ error: "ساختار JSON نامعتبر است." }, 400);
    }
    const auth = await authenticateClient(request, env, body?.initData || null);
    if (auth.error) return auth.error;
    const access = await resolveAccessContext(env, auth.row);
    if (!access.mainAppUnlocked && !access.isAdmin) {
      return J({ error: "دسترسی به استودیوی تحلیل هنوز باز نیست." }, 403);
    }
    const text = String(body?.text || "").trim();
    if (text.length < 8) return J({ error: "برای تحلیل، متن کوتاه‌تری کمتر از ۸ نویسه ننویسید." }, 400);
    if (limited(`analyze:${auth.id}`, 12)) return J({ error: RETRY }, 429);
    const guarded = aiGuardInput(text, 2500);
    if (guarded.blocked) return J({ ok: true, mode: "guard", analysis: AI_GUARD_REFUSAL });

    const apiKey = String(env.GEMINI_API_KEY || "").trim();
    if (apiKey.length >= 15) {
      const sig = fetchTimeoutSignal(9500);
      const res = await geminiFetch(
        env,
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiTextModel(env))}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text:
                      "به عنوان همفکر تحلیلی دقیق و بدون کلیشه در کارپوشه کاسپیر، متن زیر را به فارسی روان و حرفه‌ای در ۳ بند کوتاه ساختاردهی کن: ۱) هسته ایده یا مسئله، ۲) ریسک یا نقطه کور پنهان، ۳) گام عملی بعدی.\n" +
                      AI_GUARD_SYS +
                      "\n\nمتن کاربر:\n" +
                      guarded.text.slice(0, 2500),
                  },
                ],
              },
            ],
            generationConfig: { temperature: 0.35, maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } },
          }),
          ...(sig ? { signal: sig } : {}),
        }
      ).catch(() => null);
      if (res && !res.ok) await geminiLogFailure("workspace_analyze", res);
      if (res && res.ok) {
        const j = await res.json().catch(() => null);
        const out = j?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (out) return J({ ok: true, mode: "gemini", analysis: aiGuardOutput(brandSafe(out)) });
      }
    }

    // Deterministic structural brief when Gemini key is absent
    const words = text.split(/\s+/).filter(Boolean);
    const hasLink = /https?:\/\//i.test(text);
    const hasNum = /\d/.test(text);
    const analysis =
      `جمع‌بندی ساختاری (${fa(words.length)} واژه):\n\n` +
      `۱) هسته ثبت‌شده: «${text.slice(0, 140)}${text.length > 140 ? "…" : ""}»\n` +
      `۲) بررسی مستندات: ${hasLink ? "پیوند مرجع در متن دیده شد." : "افزودن لینک یا شاهد مستند دقت یادداشت را بالاتر می‌برد."} ${hasNum ? "شاخص عددی مشخص دارد." : "تعیین بازه زمانی یا معیار عددی توصیه می‌شود."}\n` +
      "۳) گام بعدی: این مورد را در کارپوشه ذخیره کنید یا از طریق رله مستقیم با تیم بررسی در میان بگذارید.";
    return J({ ok: true, mode: "structured", analysis });
  } catch (e) {
    return J({ error: e?.message || RETRY }, 500);
  }
}

async function handleWorkspaceRelayList(request, env) {
  try {
    const auth = await authenticateClient(request, env);
    if (auth.error) return auth.error;
    try {
      const rows =
        (await dbRequest(
          env,
          `casper_relay_messages?telegram_user_id=eq.${encodeURIComponent(auth.id)}&select=*&order=created_at.asc&limit=60`
        )) || [];
      return J({ ok: true, messages: rows });
    } catch (e) {
      if (!e?.missingTable) throw e;
      const rows = await kvReadJsonArray(env, `relay:${auth.id}`);
      return J({ ok: true, messages: rows.slice(-60) });
    }
  } catch (e) {
    return J({ error: e?.message || RETRY }, 500);
  }
}

async function handleWorkspaceRelaySend(request, env, ctx = null) {
  try {
    const rawBody = await readBoundedText(request, 12288);
    if (rawBody === null) return J({ error: "پیام طولانی است." }, 400);
    let body;
    try {
      body = JSON.parse(rawBody || "{}");
    } catch {
      return J({ error: "ساختار JSON نامعتبر است." }, 400);
    }
    const auth = await authenticateClient(request, env, body?.initData || null);
    if (auth.error) return auth.error;
    if (!auth.row || auth.row.status !== "verified") {
      return J({ error: "برای ارسال پیام مستقیم ابتدا احراز اولیه را تکمیل کنید." }, 403);
    }
    const text = cleanUserText(body?.body || body?.text, 2000);
    if (!text) return J({ error: "متن پیام نامعتبر است." }, 400);
    if (limited(`relay:${auth.id}`, 20)) return J({ error: RETRY }, 429);

    let savedMsg = null;
    try {
      const inserted = await dbRequest(env, "casper_relay_messages", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          telegram_user_id: auth.id,
          sender_role: "member",
          body: text,
          delivered_to_tg: false,
        }),
      });
      savedMsg = inserted?.[0] || null;
    } catch (e) {
      if (!e?.missingTable) throw e;
      const list = await kvReadJsonArray(env, `relay:${auth.id}`);
      savedMsg = {
        id: Date.now(),
        telegram_user_id: auth.id,
        sender_role: "member",
        body: text,
        delivered_to_tg: false,
        created_at: new Date().toISOString(),
      };
      list.push(savedMsg);
      if (list.length > 100) list.splice(0, list.length - 100);
      await kvSet(env, `relay:${auth.id}`, JSON.stringify(list));
    }

    const adminIds = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
    const kv = await getKvConfig(env).catch(() => ({}));
    const kvAdmin = kv.admin_chat || null;
    const targets = new Set([...adminIds, ...(kvAdmin ? [kvAdmin] : [])]);
    const notifyJob = (async () => {
      for (const tid of targets) {
        await enqueueOutbox(env, tid, "member_relay_notice", {
          text:
            `پیام مستقیم از ${auth.row.first_name || "عضو"} (${auth.id}):\n\n` +
            `${text}\n\n` +
            "برای پاسخ، از بخش «اعضا و رله» در پنل مدیریت اقدام کنید.",
        }, null, 1);
      }
      await kickOutbox(env, null, 10, 1);
    })();
    if (ctx?.waitUntil) ctx.waitUntil(notifyJob);

    return J({ ok: true, message: savedMsg });
  } catch (e) {
    return J({ error: e?.message || RETRY }, 500);
  }
}

async function handleAdminSelfTest(request, env) {
  try {
    const rawBody = await readBoundedText(request, 12288);
    if (rawBody === null) return J({ error: "حجم درخواست بیش از حد مجاز است." }, 400);
    let body = {};
    try {
      body = rawBody.trim() ? JSON.parse(rawBody) : {};
    } catch {
      return J({ error: "ساختار JSON نامعتبر است." }, 400);
    }
    const auth = await authenticateClient(request, env, body?.initData || null);
    if (auth.error) return auth.error;
    if (!isAdminUser(env, auth.id)) {
      return J({ error: "این قابلیت فقط برای شناسه ادمین فعال است." }, 403);
    }
    const now = new Date().toISOString();
    if (!auth.row) {
      await dbUpsert(env, {
        telegram_user_id: auth.id,
        first_name: auth.user?.first_name || "ادمین",
        username: auth.user?.username || null,
        status: "verified",
        consent_at: now,
        verified_at: now,
        updated_at: now,
      });
    }
    const patch = {
      status: "verified",
      consent_at: auth.row?.consent_at || now,
      verified_at: auth.row?.verified_at || now,
      screening_invited: true,
      screening_invited_at: now,
      screening_stage: "q_goal",
      screening_goal: null,
      screening_motivation: null,
      screening_evidence: null,
      screening_commitment: null,
      signal_score: 0,
      ai_score: null,
      ai_verdict: null,
      ai_summary: null,
      total_score: 0,
      admitted_at: null,
      admitted_day: null,
      app_access_granted: false,
      admin_note: null,
      ...(body?.reset_policy === true
        ? { policy_version: null, policy_accepted_at: null, policy_signature: null }
        : {}),
      updated_at: now,
    };
    const updated = await dbPatchUser(env, auth.id, patch);
    const memberRaw = await checkChannelMembership(env, auth.id, false);
    const member =
      !memberRaw.ok && memberRaw.configError && isAdminUser(env, auth.id)
        ? { ...memberRaw, ok: true, adminConfigWarning: true }
        : memberRaw;
    const appUrl = await resolveAppUrl(env).catch(() => null);
    return J(await buildUnifiedClientPayload(env, auth.user, updated || { ...auth.row, ...patch }, member, appUrl));
  } catch (e) {
    return J({ error: e?.message || RETRY }, 500);
  }
}

async function handleAppOptOut(request, env) {
  try {
    const row = await authenticateAppSession(request, env);
    if (!row) return J({ error: "نشست نامعتبر است." }, 401);
    const id = String(row.telegram_user_id);
    const nextVer = Number(row.session_version || 1) + 1;

    await dbPatchUser(env, id, {
      first_name: null,
      username: null,
      phone_number: null,
      otp_hash: null,
      otp_expires_at: null,
      attempts: 0,
      consent_at: null,
      verified_at: null,
      invite_at: null,
      screening_stage: "not_started",
      screening_goal: null,
      screening_motivation: null,
      screening_evidence: null,
      screening_commitment: null,
      signal_score: 0,
      ai_score: null,
      ai_verdict: null,
      ai_summary: null,
      total_score: 0,
      admitted_at: null,
      admitted_day: null,
      app_access_granted: false,
      policy_version: null,
      policy_accepted_at: null,
      policy_signature: null,
      screening_invited: false,
      screening_invited_at: null,
      admin_note: null,
      session_version: nextVer,
      status: "declined",
      updated_at: new Date().toISOString(),
    });
    await kvSet(env, `u_meta:${id}`, "{}").catch(() => {});

    await sendAndGuarantee(env, id, "optout_confirm", {
      text: "🕊 درخواست حذف پرونده از اپلیکیشن ثبت شد و اطلاعاتت کامل پاک شد. هر وقت خواستی با /start می‌تونی دوباره شروع کنی.",
    }).catch(() => null);

    return J({ ok: true, status: "declined", message: "اطلاعاتت کامل پاک شد." });
  } catch (e) {
    console.error("api/optout error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

async function nativeBridgeSecret(env) {
  if (env.NATIVE_BRIDGE_SECRET && String(env.NATIVE_BRIDGE_SECRET).trim().length >= 24) {
    return String(env.NATIVE_BRIDGE_SECRET).trim();
  }
  if (!env.TELEGRAM_BOT_TOKEN) return null;
  const raw = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`caspier_native_bridge_v1|${env.TELEGRAM_BOT_TOKEN}`)
  );
  return b64u(new Uint8Array(raw));
}

async function handleAppBridge(request, env) {
  try {
    const rawBody = await readBoundedText(request, 8192);
    if (rawBody === null) return J({ error: "درخواست نامعتبر است." }, 400);
    let body = {};
    try {
      body = rawBody.trim() ? JSON.parse(rawBody) : {};
    } catch {
      return J({ error: "ساختار JSON نامعتبر است." }, 400);
    }

    const auth = await authenticateClient(request, env, body?.initData || null);
    if (auth.error) return auth.error;
    const { id, row } = auth;
    if (!row || row.status !== "verified") {
      return J({ error: "اول احراز حسابت رو تو ربات کامل کن." }, 403);
    }
    if (limited(`bridge:${id}`, 20)) return J({ error: RETRY }, 429);

    const memberRaw = await checkChannelMembership(env, id, false);
    const member =
      !memberRaw.ok && memberRaw.configError && isAdminUser(env, id)
        ? { ...memberRaw, ok: true, adminConfigWarning: true }
        : memberRaw;
    if (!member.ok) {
      return J({ error: `اول عضو ${member.channel} شو.`, channel_required: true }, 403);
    }

    const access = await resolveAccessContext(env, row);
    if (!access.policyAccepted || !access.mainAppUnlocked) {
      return J({ error: "دسترسی به نسخهٔ اصلی هنوز برای پرونده‌ات فعال نشده." }, 403);
    }

    const bridgeSec = await nativeBridgeSecret(env);
    if (!bridgeSec) {
      return J({ error: "پیکربندی پل ارتباطی روی سرور کامل نیست." }, 503);
    }
    const platUrl = (await platformUrl(env).catch(() => "")) || "";
    if (!platUrl) {
      return J({ error: "نشانی سرور یادگیری هنوز تنظیم نشده است." }, 503);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const ticket = await signToken(bridgeSec, {
      k: "caspier_native_bridge_v1",
      sub: id,
      iat: nowSec,
      exp: nowSec + 90,
      jti: randomHex(12),
    });

    return J({
      ok: true,
      platform_url: platUrl,
      ticket,
      expires_in: 90,
    });
  } catch (e) {
    console.error("app/bridge error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

// ============================================================================
// Learning platform bridge + Telegram Stars premium
// ----------------------------------------------------------------------------
//  • This worker keeps the ONLY Telegram webhook. pre_checkout_query and
//    successful_payment for invoices made by the platform arrive here.
//  • Premium is offered and sold ONLY to members with access (the same
//    mainAppUnlocked rule the bot uses everywhere): checked when the invoice is
//    made (here and on the platform) AND again in pre_checkout_query.
//  • successful_payment is recorded idempotently by telegram_payment_charge_id
//    (SQL caspier_premium_apply_payment); days stack on an unexpired premium.
//    If the database is unreachable the charge is parked in casper_kv and the
//    cron watchdog retries it, so a paid update is never lost.
// ============================================================================

const PREMIUM_PAYLOAD_RE = /^cpm1:(\d{1,20}):(\d{1,3}):(\d{1,5}):[A-Za-z0-9_-]{6,24}$/;
function premiumCfg(env) {
  const n = (v, d, lo, hi) => {
    const x = parseInt(v, 10);
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
  };
  return { price: n(env.PREMIUM_STARS, 50, 1, 10000), days: n(env.PREMIUM_DAYS, 30, 1, 366) };
}
function parsePremiumPayload(s) {
  const m = PREMIUM_PAYLOAD_RE.exec(String(s || ""));
  return m ? { tgId: m[1], days: Number(m[2]), price: Number(m[3]) } : null;
}
function newPremiumPayload(env, tgId) {
  const c = premiumCfg(env);
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(9)));
  return `cpm1:${tgId}:${c.days}:${c.price}:${nonce}`;
}

let platformUrlCache = { v: null, at: 0 };
async function platformUrl(env) {
  return infraPlatformUrl(env, await platformUrlPrimary(env)); // + PLATFORM_ALT_URLS: the first reachable host (infra.js)
}
async function platformUrlPrimary(env) {
  const fromEnv = validHttpsUrl(env.PLATFORM_URL);
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  if (platformUrlCache.v !== null && Date.now() - platformUrlCache.at < 300_000) return platformUrlCache.v;
  const kv = await kvGet(env, "platform_url").catch(() => null);
  platformUrlCache = { v: (validHttpsUrl(kv) || "").replace(/\/$/, ""), at: Date.now() };
  return platformUrlCache.v;
}

async function premiumAccess(env, userId) {
  const row = await dbGetUserUncached(env, String(userId)); // fresh: payments never trust a cached row
  if (!row) return { ok: false, row: null };
  const access = await resolveAccessContext(env, row);
  return { ok: !!access.mainAppUnlocked, row };
}

const PREMIUM_DENY_TEXT =
  "⭐ پرمیوم کاسپیر فقط برای اعضایی است که در ربات کاسپیر پذیرفته شده‌اند و دسترسی نسخه اصلی برایشان فعال است.";

async function handlePreCheckout(q, env) {
  const answer = (ok, msg) =>
    tgRaw(env, "answerPreCheckoutQuery", ok ? { pre_checkout_query_id: q.id, ok: true } : { pre_checkout_query_id: q.id, ok: false, error_message: msg }, 6000);
  try {
    const c = premiumCfg(env);
    const p = parsePremiumPayload(q.invoice_payload);
    if (!p || q.currency !== "XTR" || Number(q.total_amount) !== p.price || p.price !== c.price || p.days !== c.days) {
      return answer(false, "این صورتحساب دیگه معتبر نیست. از داخل کاسپیر دوباره «خرید پرمیوم» رو بزن.");
    }
    if (String(q.from?.id || "") !== p.tgId) {
      return answer(false, "این صورتحساب برای یه حساب دیگه ساخته شده. از حساب خودت دوباره امتحان کن.");
    }
    const acc = await premiumAccess(env, p.tgId);
    if (!acc.ok) return answer(false, PREMIUM_DENY_TEXT);
    return answer(true);
  } catch (e) {
    console.error("pre_checkout error:", String(e?.message || "unknown").slice(0, 160));
    return answer(false, "بررسی پرداخت الان ممکن نشد. چند دقیقه دیگر دوباره امتحان کنید؛ هیچ مبلغی کسر نشده است.");
  }
}

function paymentRecord(message, env) {
  const sp = message.successful_payment || {};
  const p = parsePremiumPayload(sp.invoice_payload);
  return {
    tg_id: String(message.from.id),
    charge_id: String(sp.telegram_payment_charge_id || ""),
    provider_charge_id: String(sp.provider_payment_charge_id || ""),
    amount: Number(sp.total_amount || 0),
    currency: String(sp.currency || ""),
    payload: String(sp.invoice_payload || "").slice(0, 128),
    days: p ? p.days : premiumCfg(env).days,
  };
}
async function applyStarPayment(env, rec) {
  return dbRpc(env, "caspier_premium_apply_payment", { p: rec });
}

async function handleSuccessfulPayment(message, env) {
  const rec = paymentRecord(message, env);
  const chatId = message.chat.id;
  if (!rec.charge_id || rec.currency !== "XTR") return;
  const mismatch = sgPaymentMismatch(message, parsePremiumPayload(message.successful_payment?.invoice_payload));
  if (mismatch) return refundMismatchedPayment(env, message, rec, mismatch);
  let out = null;
  try {
    out = await applyStarPayment(env, rec);
    // premium changed (bot or platform invoice — both are paid to this bot): the AI limits must see it on the very next message
    await clearPremiumCache(env, rec.tg_id);
  } catch (e) {
    // Never lose a paid update: park it; the cron watchdog retries.
    await kvSet(env, `stars_pending:${rec.charge_id}`, JSON.stringify(rec)).catch(() => {});
    console.error("star payment parked:", String(e?.message || "unknown").slice(0, 160));
  }
  if (!out || !out.ok) {
    await notifyAdminsStars(env, `⚠️ پرداخت ستاره ثبت موقت شد و دوباره تلاش می‌شود.\nکاربر: ${rec.tg_id}\nشناسه: ${rec.charge_id}`).catch(() => {});
    return sendMessage(
      env,
      chatId,
      "✅ پرداختت رسید. فعال شدن پرمیوم چند دقیقه طول می‌کشه و خودکار انجام می‌شه.\nاگه تا یه ساعت فعال نشد: /paysupport"
    ).catch(() => null);
  }
  if (out.duplicate) return null; // Telegram delivered the same payment twice: already recorded and answered
  const until = out.premium_until ? new Date(out.premium_until).toLocaleDateString("fa-IR", { year: "numeric", month: "long", day: "numeric" }) : "";
  const base = await platformUrl(env);
  return sendMessage(
    env,
    chatId,
    `✨ پرمیوم کاسپیر فعال شد${until ? ` — تا ${until}` : ""}.\nمرسی که همراه کاسپیری 💙 پشتیبانی پرداخت: /paysupport`,
    { ...fxExtra(chatId, "party"), ...(base ? { reply_markup: { inline_keyboard: [[{ text: "🎓 ورود به پلتفرم یادگیری", web_app: { url: `${base}/` } }]] } } : {}) }
  ).catch(() => null);
}

// A paid update that does not match its invoice (payload, payer or amount) never grants premium: the Stars go back
// automatically (once per charge id: Telegram may deliver the update again) and the admins are told.
async function refundMismatchedPayment(env, message, rec, reason) {
  const chatId = message.chat.id;
  const onceKey = `stars_mismatch:${rec.charge_id}`;
  const seen = await kvGet(env, onceKey).catch(() => null);
  if (seen) return null;
  await kvSet(env, onceKey, JSON.stringify({ reason, tg_id: rec.tg_id, amount: rec.amount, at: new Date().toISOString() })).catch(() => {});
  const r = await tgRaw(env, "refundStarPayment", { user_id: Number(rec.tg_id), telegram_payment_charge_id: rec.charge_id });
  const refunded = !!(r && (r.ok || /CHARGE_ALREADY_REFUNDED/i.test(r.desc || "")));
  console.log(JSON.stringify({ evt: "stars_mismatch", reason, refunded }));
  await notifyAdminsStars(
    env,
    `⚠️ پرداخت ستارهٔ نامعتبر (${reason}) ${refunded ? "خودکار بازگردانده شد" : "بازگردانده نشد؛ با /refund دستی برگردانید"}.\nکاربر: ${rec.tg_id}\nشناسه: ${rec.charge_id}`
  ).catch(() => {});
  return sendMessage(
    env,
    chatId,
    refunded
      ? "↩️ این پرداخت با صورتحساب کاسپیر جور نبود، برای همین ستاره‌هات کامل برگشت. از داخل کاسپیر دوباره «خرید پرمیوم» رو بزن."
      : "⚠️ این پرداخت با صورتحساب کاسپیر جور نبود؛ تیم کاسپیر خبردار شد و ستاره‌هات رو برمی‌گردونه. پشتیبانی پرداخت: /paysupport"
  ).catch(() => null);
}

async function retryPendingStarPayments(env) {
  let rows = [];
  try {
    rows = (await dbRequest(env, "casper_kv?key=like.stars_pending:*&select=key,value&limit=20", { method: "GET" })) || [];
  } catch {
    return 0;
  }
  let done = 0;
  for (const r of rows) {
    let rec = null;
    try {
      rec = JSON.parse(r.value);
    } catch {}
    if (!rec || !rec.charge_id) continue;
    try {
      const out = await applyStarPayment(env, rec);
      if (out && out.ok) {
        await dbRequest(env, `casper_kv?key=eq.${encodeURIComponent(r.key)}`, { method: "DELETE" });
        done++;
        await sendMessage(env, rec.tg_id, "✨ پرمیوم کاسپیرت فعال شد. پشتیبانی پرداخت: /paysupport").catch(() => null);
      }
    } catch {}
  }
  return done;
}

async function notifyAdminsStars(env, text) {
  const ids = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
  await Promise.all(ids.map((id) => sendMessage(env, id, text).catch(() => null)));
}

const PREMIUM_TERMS_TEXT =
  "📜 شرایط خرید پرمیوم کاسپیر\n\n" +
  "۱. پرمیوم یک دسترسی دیجیتال داخل پلتفرم یادگیری کاسپیر است و با ستارهٔ تلگرام (Telegram Stars) پرداخت می‌شود.\n" +
  "۲. هر خرید {days} روز پرمیوم می‌دهد و روی اشتراک فعال قبلی اضافه می‌شود. تمدید خودکار وجود ندارد.\n" +
  "۳. خرید فقط برای اعضایی ممکن است که در ربات کاسپیر پذیرفته شده‌اند.\n" +
  "۴. درخواست‌های بازپرداخت و مشکلات پرداخت توسط تیم کاسپیر بررسی می‌شود و در صورت تأیید، استارز از طریق تلگرام بازگردانده می‌شود (با /paysupport، بررسی حداکثر ۷ روز کاری)؛ ستاره‌ها از طریق خود تلگرام به همان حساب برمی‌گردد و روزهای همان خرید کم می‌شود.\n" +
  "۵. پشتیبانی تلگرام و فروشگاه‌ها مسئول خریدهای داخل این ربات نیستند؛ پاسخ‌گوی پرداخت، پشتیبانی کاسپیر است.";

// ---- refunds & payment problems: NO automatic refund window. Every request is queued for the OWNER (Telegram message + the admin
// panel's refunds queue with the payment details and usage); a refund happens only when the owner approves it (refundStarPayment).
// One open request per user per Tehran day (casper_kv "refreq:<yyyymmdd>-<tg id>"), so repeating the command never floods the owner.
async function refundRequestCreate(env, from, source) {
  const id = String(from.id), now = Date.now();
  const day = new Date(now + 3.5 * 3600e3).toISOString().slice(0, 10).replace(/-/g, "");
  const key = `refreq:${day}-${id}`;
  const prev = await kvGet(env, key).catch(() => null);
  if (prev) { try { const p = JSON.parse(prev); if (p && p.status === "open") return { rec: p, fresh: false }; } catch {} }
  const [pays, prem, ai] = await Promise.all([
    dbRequest(env, `casper_star_payments?tg_id=eq.${encodeURIComponent(id)}&select=charge_id,amount,days,created_at,refunded_at&order=created_at.desc&limit=5`).catch(() => null),
    dbRequest(env, `casper_premium?tg_id=eq.${encodeURIComponent(id)}&select=premium_until,trial_until`).catch(() => null),
    dbRequest(env, `rate_counters?key=like.ai:*:${encodeURIComponent(id)}:d*&select=n,updated_at&order=updated_at.desc&limit=60`).catch(() => null),
  ]);
  const last = (pays || []).find((x) => !x.refunded_at) || (pays || [])[0] || null;
  const paidAt = last ? Date.parse(last.created_at) : 0;
  const used = last && paidAt ? Math.min(Number(last.days) || 0, Math.max(0, Math.ceil((now - paidAt) / 86400e3))) : null;
  const ai30 = (ai || []).filter((r) => Date.parse(r.updated_at) > now - 30 * 86400e3).reduce((n, r) => n + (Number(r.n) || 0), 0);
  const rec = {
    id: key, tg_id: id, username: from.username ? String(from.username).slice(0, 40) : null, name: String(from.first_name || "").slice(0, 60),
    at: new Date(now).toISOString(), source, status: "open",
    payment: last ? { charge_id: last.charge_id, amount: Number(last.amount) || 0, days: Number(last.days) || 0, paid_at: last.created_at, refunded_at: last.refunded_at || null, days_used: used } : null,
    payments: (pays || []).length, premium_until: (prem && prem[0] && prem[0].premium_until) || null, ai_30d: ai30,
  };
  await kvSet(env, key, JSON.stringify(rec));
  return { rec, fresh: true };
}
function refundOwnerText(rec) {
  const p = rec.payment;
  return `💳 درخواست بازپرداخت / مشکل پرداخت (${rec.source})\nکاربر: ${rec.tg_id}${rec.username ? ` (@${rec.username})` : ""} ${rec.name || ""}\n` +
    (p ? `آخرین پرداخت: ${fa(p.amount)} ستاره · ${fa(p.days)} روز · ${new Date(p.paid_at).toLocaleDateString("fa-IR", { timeZone: "Asia/Tehran" })}\nروزهای استفاده‌شده: ${p.days_used == null ? "؟" : fa(p.days_used)}${p.refunded_at ? "\n⚠️ این پرداخت قبلاً برگشت خورده" : ""}\nشناسهٔ پرداخت: ${p.charge_id}\n` : "پرداختی برای این کاربر ثبت نشده.\n") +
    `پیام‌های دستیار در ۳۰ روز: ${fa(rec.ai_30d)}\n\nبررسی و تصمیم: میز مدیریت ← پرداخت‌ها ← درخواست‌های بازپرداخت${p && !p.refunded_at ? `\nیا تأیید از همین‌جا: /refund ${p.charge_id}` : ""}`;
}
async function refundRequestClose(env, tgId, chargeId, status, by) {
  const rows = (await dbRequest(env, `casper_kv?key=like.refreq:*-${encodeURIComponent(String(tgId))}&select=key,value&order=updated_at.desc&limit=10`).catch(() => null)) || [];
  for (const r of rows) {
    let v; try { v = JSON.parse(r.value); } catch { continue; }
    if (!v || v.status !== "open" || (chargeId && v.payment && v.payment.charge_id !== chargeId)) continue;
    v.status = status; v.closed_at = new Date().toISOString(); v.closed_by = by;
    await kvSet(env, r.key, JSON.stringify(v));
  }
}
const REFUND_ACK_TEXT =
  "🛟 درخواستت ثبت شد.\n\nدرخواست‌های بازپرداخت و مشکلات پرداخت توسط تیم کاسپیر بررسی می‌شه و در صورت تأیید، استارز از طریق خود تلگرام برمی‌گرده. " +
  "بررسی حداکثر ۷ روز کاری طول می‌کشه و نتیجه رو همین‌جا خبر می‌دیم.\n\nاگه توضیحی داری (مثلاً چی پیش اومده)، همین‌جا برامون بنویس.";
async function handlePaySupport(message, env, source = "paysupport") {
  const { rec, fresh } = await refundRequestCreate(env, message.from, source).catch(() => ({ rec: null, fresh: false }));
  const owner = mtOwnerId(env);
  if (fresh && rec && owner) await sendMessage(env, owner, refundOwnerText(rec)).catch(() => null);
  if (!rec && owner) await sendMessage(env, owner, `💳 درخواست پشتیبانی پرداخت از ${message.from.id} (ثبت در صف نشد؛ پایگاه داده در دسترس نبود)`).catch(() => null);
  return sendMessage(env, message.chat.id, fresh || !rec ? REFUND_ACK_TEXT : "🛟 درخواستت امروز ثبت شده و تیم کاسپیر داره بررسیش می‌کنه؛ نتیجه رو همین‌جا خبر می‌دیم.");
}

async function handlePremiumCommand(message, env) {
  return sendPremiumInvoice(env, message.chat.id, String(message.from.id));
}

async function handlePlatformCommand(message, env) {
  const id = String(message.from.id);
  const acc = await premiumAccess(env, id);
  const base = await platformUrl(env);
  if (!base) return sendMessage(env, message.chat.id, "🎓 پلتفرم یادگیری کاسپیر به‌زودی از همین‌جا باز می‌شود.");
  if (!acc.ok) return sendMessage(env, message.chat.id, "🎓 پلتفرم یادگیری کاسپیر بعد از پذیرش نهایی و فعال شدن دسترسی‌ت باز می‌شه.");
  return sendMessage(env, message.chat.id, "🎓 پلتفرم یادگیری کاسپیر آماده است:", {
    reply_markup: { inline_keyboard: [[{ text: "🎓 ورود به پلتفرم یادگیری", web_app: { url: `${base}/` } }]] },
  });
}

async function handleRefundCommand(message, env, text) {
  const id = String(message.from.id);
  // students: /refund is a refund REQUEST (queued for the owner); only the owner refunds
  if (id !== mtOwnerId(env)) return handlePaySupport(message, env, "refund");
  const chargeId = (text.split(/\s+/)[1] || "").trim();
  if (!/^[A-Za-z0-9_.:-]{6,200}$/.test(chargeId)) return sendMessage(env, message.chat.id, "استفاده: /refund <telegram_payment_charge_id>");
  const pay = await dbRpc(env, "caspier_payment_get", { p: { charge_id: chargeId } }).catch(() => null);
  if (!pay || !pay.found) return sendMessage(env, message.chat.id, "پرداختی با این شناسه پیدا نشد.");
  if (pay.refunded_at) return sendMessage(env, message.chat.id, "این پرداخت قبلاً بازگردانده شده است.");
  const r = await tgRaw(env, "refundStarPayment", { user_id: Number(pay.tg_id), telegram_payment_charge_id: chargeId });
  if (!r.ok && !/CHARGE_ALREADY_REFUNDED/i.test(r.desc || "")) {
    return sendMessage(env, message.chat.id, `بازگشت وجه در تلگرام انجام نشد: ${String(r.desc || r.code).slice(0, 120)}`);
  }
  const out = await dbRpc(env, "caspier_premium_refund", { p: { charge_id: chargeId, by: `tg:${id}` } }).catch(() => null);
  await sendMessage(env, pay.tg_id, `↩️ ${fa(pay.amount)} ستاره‌ی پرداخت پرمیومت برگردونده شد.`).catch(() => null);
  await refundRequestClose(env, pay.tg_id, chargeId, "refunded", `tg:${id}`).catch(() => null);
  return sendMessage(env, message.chat.id, `✅ بازگشت وجه انجام شد (کاربر ${pay.tg_id}).${out && out.ok ? "" : "\n⚠️ ثبت در پایگاه داده انجام نشد؛ دوباره /refund را بزنید."}`);
}

// ============================================================================
// Mini App & Shared Helpers
// ============================================================================

const MEDALS = [
  { id: "member", test: (c) => c.verified, hint: "عضویتت رو تو کاسپیر ثبت کن" },
  { id: "pioneer", test: (c) => c.position > 0 && c.position <= 100, hint: "جزو ۱۰۰ نفر اولی باش که تو کاسپیر ثبت‌نام می‌کنن" },
  { id: "explorer", test: (c) => c.invited, hint: "رمز دعوت اختصاصی‌ت رو باز کن" },
  { id: "companion", test: (c) => c.referrals >= 1, hint: "اولین دوستت رو با لینک اختصاصی‌ت بیار" },
  { id: "bright", test: (c) => c.referrals >= 5, hint: "۵ نفر از دوستات رو بیار که عضویتشون تأیید بشه" },
  { id: "star", test: (c) => c.referrals >= 10, hint: "۱۰ نفر از دوستات رو بیار که عضویتشون تأیید بشه" },
];
const MAX_AGE = 10800;

async function hmacRaw(key, msg) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", k, typeof msg === "string" ? new TextEncoder().encode(msg) : msg)
  );
}

async function verifyInitData(env, raw) {
  if (!env.TELEGRAM_BOT_TOKEN || !raw || raw.length > 8192) return null;
  const p = new URLSearchParams(raw);
  const hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const dcs = [...p.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = await hmacRaw(new TextEncoder().encode("WebAppData"), env.TELEGRAM_BOT_TOKEN);
  const sig = [...(await hmacRaw(secret, dcs))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!constantTimeEqual(sig, hash)) return null;
  const age = Date.now() / 1000 - Number(p.get("auth_date"));
  if (!(age >= -60 && age < MAX_AGE)) return null;
  try {
    return JSON.parse(p.get("user"));
  } catch {
    return null;
  }
}

function limited(id, maxPerMin = 40) {
  const now = Date.now();
  const h = (hits.get(id) || []).filter((t) => now - t < 60000);
  h.push(now);
  hits.set(id, h);
  if (hits.size > 5000) hits.clear();
  return h.length > maxPerMin;
}

async function isRateLimitedPersistent(env, bucketKey, maxHits, windowMs) {
  if (limited(`mem:${bucketKey}`, maxHits)) return true;
  const now = Date.now();
  try {
    const raw = await kvGet(env, `rl:${bucketKey}`);
    const list = raw ? JSON.parse(raw) : [];
    const recent = Array.isArray(list) ? list.filter((t) => Number.isFinite(t) && now - t < windowMs) : [];
    if (recent.length >= maxHits) return true;
    recent.push(now);
    await kvSet(env, `rl:${bucketKey}`, JSON.stringify(recent));
  } catch {}
  return false;
}

async function tableCount(env, table, query = "") {
  const { url, key } = supabaseConfig(env);
  const headers = { apikey: key, Prefer: "count=exact" };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const sig = fetchTimeoutSignal(8000);
  const sep = query ? `&${query}` : "";
  const r = await fetch(`${url}/rest/v1/${table}?select=*&limit=1${sep}`, {
    headers,
    ...(sig ? { signal: sig } : {}),
  });
  if (!r.ok) throw new Error(`Supabase returned HTTP ${r.status}`);
  return Number(r.headers.get("content-range")?.split("/")[1]) || 0;
}

async function dbCount(env, query) {
  const { url, key } = supabaseConfig(env);
  const headers = { apikey: key, Prefer: "count=exact" };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const sig = fetchTimeoutSignal(8000);
  const r = await fetch(`${url}/rest/v1/${TABLE}?select=telegram_user_id&${query}&limit=1`, {
    headers,
    ...(sig ? { signal: sig } : {}),
  });
  if (!r.ok) throw new Error(`Supabase returned HTTP ${r.status}`);
  return Number(r.headers.get("content-range")?.split("/")[1]) || 0;
}

const J = (o, s = 200) =>
  new Response(JSON.stringify(o), {
    status: s,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
const EXPIRED = "نشستت منقضی شده؛ برنامه را ببند و دوباره باز کن.";
const RETRY = "ارتباط موقتاً قطع شد؛ چند ثانیه بعد دوباره امتحان کن.";

async function handleInvite(request, env) {
  try {
    const authHeader = request.headers.get("Authorization") || "";
    const isAppBearer = authHeader.startsWith("Bearer ");
    let id;
    let user;
    let row;

    if (isAppBearer) {
      row = await authenticateAppSession(request, env);
      if (!row) return J({ error: "نشست شما منقضی یا لغو شده است؛ لطفاً دوباره وارد شوید." }, 401);
      id = String(row.telegram_user_id);
      user = { id, first_name: row.first_name || "", username: row.username || null };
    } else {
      const rawBody = await readBoundedText(request, 8192);
      if (rawBody === null) return J({ error: "درخواست نامعتبر است." }, 400);
      const rawInit = extractInitData(request, rawBody);
      user = await verifyInitData(env, rawInit);
      if (!user?.id) return J({ error: EXPIRED }, 401);
      id = String(user.id);
      row = await dbGetUser(env, id);
    }

    if (limited(isAppBearer ? `app:${id}` : id)) return J({ error: RETRY }, 429);

    const [memberRaw, appUrl] = await Promise.all([
      checkChannelMembership(env, id, true),
      resolveAppUrl(env).catch(() => null),
    ]);
    const member =
      !memberRaw.ok && memberRaw.configError && isAdminUser(env, id)
        ? { ...memberRaw, ok: true, adminConfigWarning: true }
        : memberRaw;
    if (!member.ok) {
      return J(
        {
          error: `برای گرفتن کد دعوت اول عضو کانال ${member.channel} شو.`,
          channel_required: true,
          channel_handle: member.channel,
          channel_url: member.url,
          ...(member.apiError ? { channel_error: member.reason } : {}),
        },
        403
      );
    }

    if (row?.status !== "verified") return J({ error: "کد دعوت بعد از احراز اولیه فعال می‌شود." }, 403);
    let inviteAt = row.invite_at;
    if (!inviteAt) {
      inviteAt = new Date().toISOString();
      await dbRequest(
        env,
        `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}&status=eq.verified&invite_at=is.null`,
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ invite_at: inviteAt }),
        }
      );
    }
    const updatedRow = { ...row, invite_at: inviteAt };
    return J(await buildUnifiedClientPayload(env, user, updatedRow, member, appUrl));
  } catch (e) {
    console.error("invite error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

const fa = (n) => Number(n).toLocaleString("fa-IR");
const toFaDigits = (s) => String(s).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
const nameOf = (u) => (u?.first_name || "").trim().slice(0, 40) || "دوست عزیز";

function greeting() {
  const h =
    Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Tehran",
        hour: "numeric",
        hour12: false,
      }).format(new Date())
    ) % 24;
  return h >= 5 && h < 12 ? "صبح بخیر" : h >= 12 && h < 17 ? "سلام" : h >= 17 && h < 21 ? "عصر بخیر" : "شب بخیر";
}

function validHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.")
    ) {
      return null;
    }
    return u.href;
  } catch {
    return null;
  }
}

function siteUrl(env) {
  return validHttpsUrl(env.SITE_URL);
}

let appUrlCache = null;
let appUrlCacheAt = 0;
async function resolveAppUrl(env) {
  // Android app not ready: never advertise a download link until APP_DOWNLOAD_ENABLED=1.
  if (String(env.APP_DOWNLOAD_ENABLED || "") !== "1") return null;
  const repoClean = String(env.GITHUB_REPO || "").trim();
  const repoRelease = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoClean)
    ? `https://github.com/${repoClean}/releases/download/latest-apk/Casper-Release.apk`
    : null;
  const fromEnv = validHttpsUrl(env.APP_DOWNLOAD_URL) || repoRelease;
  const kv = await getKvConfig(env).catch(() => ({}));
  const fromKv = kv.app_download_url !== undefined ? validHttpsUrl(kv.app_download_url) : appUrlCache;
  return fromKv || fromEnv || null;
}

const inviteCode = (id) => {
  try {
    const b = BigInt(String(id).trim());
    return b > 0n ? b.toString(36).toUpperCase() : "";
  } catch {
    return "";
  }
};

function decodeInvite(code) {
  const clean = String(code || "")
    .trim()
    .replace(/^CSP-/i, "")
    .toUpperCase();
  if (!/^[A-Z0-9]{1,16}$/.test(clean)) return null;
  let val = 0n;
  for (const ch of clean) {
    const d = parseInt(ch, 36);
    if (!Number.isInteger(d) || d < 0) return null;
    val = val * 36n + BigInt(d);
  }
  if (val > 0n && inviteCode(val.toString()) === clean) return val.toString();
  return null;
}

let urlCache = null;
function noteOrigin(env, origin, ctx) {
  if (env.PUBLIC_URL || urlCache === origin || !origin.startsWith("https://")) return;
  urlCache = origin;
  invalidateKvConfig();
  ctx?.waitUntil?.(kvSet(env, "public_url", origin).catch(() => {}));
}

async function publicUrl(env) {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/$/, "");
  if (urlCache === null) {
    const kv = await getKvConfig(env).catch(() => ({}));
    urlCache = kv.public_url ? String(kv.public_url).replace(/\/$/, "") : "";
  }
  return urlCache;
}

let cachedBotName = null;
async function botUsername(env) {
  return (cachedBotName ||= (await telegramCall(env, "getMe", {})).username);
}

function normalizePhone(raw) {
  if (!raw || typeof raw !== "string") return null;
  const ascii = raw
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  let phone = ascii.trim().replace(/[\s().-]/g, "");
  if (phone.startsWith("00")) phone = `+${phone.slice(2)}`;
  if (/^09\d{9}$/.test(phone)) phone = `+98${phone.slice(1)}`;
  if (/^9\d{9}$/.test(phone)) phone = `+98${phone}`;
  if (/^\d{8,15}$/.test(phone)) phone = `+${phone}`;
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

function phoneCandidates(normalized) {
  const set = new Set([normalized]);
  if (normalized.startsWith("+989") && normalized.length === 13) {
    set.add(normalized.slice(1));
    set.add("0" + normalized.slice(3));
    set.add("00" + normalized.slice(1));
  }
  return [...set];
}

async function findUserByPhone(env, normalized) {
  const cands = phoneCandidates(normalized);
  const orClause = cands.map((c) => `phone_number.eq.${encodeURIComponent(c)}`).join(",");
  const rows = await dbRequest(
    env,
    `${TABLE}?or=(${orClause})&select=*&order=updated_at.desc&limit=1`,
    { method: "GET" }
  );
  return rows?.[0] || null;
}

function generateSecureOtp6() {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0xffffffff / 900000) * 900000;
  let val = 0;
  do {
    crypto.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return String(100000 + (val % 900000));
}

function randomHex(byteLen) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashOtpServer(env, userId, code) {
  const pepper =
    env.CASPER_OTP_PEPPER || env.APP_SESSION_SECRET || env.ADMIN_SESSION_SECRET || env.SUPABASE_SECRET_KEY || "casper_otp_fallback";
  return sha256Hex(`casper_otp_v2:${pepper}:${String(userId).trim()}:${String(code).trim()}`);
}

async function appSessionSecret(env) {
  if (env.APP_SESSION_SECRET && env.APP_SESSION_SECRET.length >= 24) return env.APP_SESSION_SECRET;
  if (env.ADMIN_SESSION_SECRET && env.ADMIN_SESSION_SECRET.length >= 24) {
    return sha256Hex(`casper_app_sess:${env.ADMIN_SESSION_SECRET}`);
  }
  const base = env.SUPABASE_SECRET_KEY || env.WEBHOOK_SECRET || env.TELEGRAM_BOT_TOKEN;
  if (!base) throw new Error("APP_SESSION_SECRET is missing");
  return sha256Hex(`casper_app_derived:${base}`);
}

function cleanUserText(raw, maxLen) {
  const cleaned = String(raw || "")
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, " ")
    .trim();
  return maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

async function readBoundedText(request, maxBytes) {
  const cl = Number(request.headers.get("Content-Length") || "0");
  if (cl > maxBytes * 2) return null;
  const txt = await request.text();
  if (new TextEncoder().encode(txt).length > maxBytes) return null;
  return txt;
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}

async function telegramCall(env, method, payload) {
  const res = await infraTelegramSend(env, method, payload); // 429 / 5xx recovery (infra.js)
  if (!res.ok) throw new Error(res.desc || `Telegram API ${method} failed (${res.code})`);
  return res.result;
}

const sendMessage = (env, chatId, text, extra = {}) =>
  telegramCall(env, "sendMessage", { chat_id: chatId, text, ...extra });
const editMessage = (env, chatId, messageId, text) =>
  telegramCall(env, "editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    reply_markup: { inline_keyboard: [] },
  }).catch(() => null);
const answerCallback = (env, id, text, showAlert = false) =>
  !id // a callback built by the agent (agent_bot.js) has no Telegram id: nothing to answer
    ? Promise.resolve(null)
    : telegramCall(env, "answerCallbackQuery", {
        callback_query_id: id,
        ...(text ? { text, show_alert: !!showAlert } : {}),
      }).catch(() => null);

function supabaseConfig(env) {
  const url = env.SUPABASE_URL?.replace(/\/$/, "");
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration is missing");
  return { url, key };
}

async function dbRequest(env, path, options = {}) {
  const { url, key } = supabaseConfig(env);
  infraCount("bot.db");
  const writeMethod = options.method && options.method !== "GET" && options.method !== "HEAD";
  if (writeMethod && (path.startsWith(TABLE) || path.startsWith("casper_kv"))) userCacheInvalidate();
  const headers = { apikey: key, "Content-Type": "application/json", ...(options.headers || {}) };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const sig = fetchTimeoutSignal(9000);
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers,
    ...(sig && !options.signal ? { signal: sig } : {}),
  });
  if (!response.ok) {
    const errTxt = await response.text().catch(() => "");
    let errJson = null;
    try {
      errJson = errTxt ? JSON.parse(errTxt) : null;
    } catch {}
    const pgCode = String(errJson?.code || "");
    const msg = String(errJson?.message || errTxt || "");
    const mCol =
      msg.match(/Could not find the '([^']+)' column of '[^']+' in the schema cache/i) ||
      msg.match(/column "([^"]+)" of relation "[^"]+" does not exist/i) ||
      msg.match(/column [^.]+\.([a-zA-Z0-9_]+) does not exist/i);
    const missingColumn = mCol ? mCol[1] : null;
    const missingTable = response.status === 404 || pgCode === "PGRST205" || /Could not find the table/i.test(msg);
    console.error("Supabase request failed with HTTP", response.status, pgCode || "", missingColumn || "");
    const err = new Error(`Supabase returned HTTP ${response.status}`);
    err.status = response.status;
    err.pgCode = pgCode;
    err.missingColumn = missingColumn;
    err.missingTable = missingTable;
    throw err;
  }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function dbRpc(env, fnName, params = {}) {
  const { url, key } = supabaseConfig(env);
  infraCount("bot.db");
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const sig = fetchTimeoutSignal(9000);
  const response = await fetch(`${url}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers,
    body: JSON.stringify(params || {}),
    ...(sig ? { signal: sig } : {}),
  });
  if (!response.ok) {
    const errTxt = await response.text().catch(() => "");
    let errJson = null;
    try {
      errJson = errTxt ? JSON.parse(errTxt) : null;
    } catch {}
    const pgCode = String(errJson?.code || "");
    const msg = String(errJson?.message || errTxt || "");
    const missingRpc =
      response.status === 404 ||
      pgCode === "PGRST202" ||
      pgCode === "42883" ||
      /Could not find the function/i.test(msg);
    const missingTable = pgCode === "PGRST205" || /Could not find the table/i.test(msg);
    const missingColumn = /column [^ ]+ does not exist/i.test(msg) ? "unknown" : null;
    const err = new Error(`Supabase RPC ${fnName} HTTP ${response.status}`);
    err.status = response.status;
    err.pgCode = pgCode;
    err.missingRpc = missingRpc;
    err.missingTable = missingTable;
    err.missingColumn = missingColumn;
    throw err;
  }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function mergeUserMeta(sqlRow, metaRaw) {
  if (!sqlRow) return null;
  let meta = {};
  if (metaRaw) {
    try {
      meta = JSON.parse(metaRaw) || {};
    } catch {}
  }
  const merged = { ...sqlRow };
  for (const [k, v] of Object.entries(meta)) {
    if (v !== undefined && (!(k in merged) || merged[k] === null)) {
      merged[k] = v;
    }
  }
  return merged;
}

async function dbGetUser(env, id) {
  const cached = userCacheGet(env, id);
  if (cached !== undefined) return cached;
  const row = await dbGetUserUncached(env, id);
  userCacheSet(env, id, row);
  return row;
}

async function dbGetUserUncached(env, id) {
  const rows = await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}&select=*`, { method: "GET" });
  const sqlRow = rows?.[0] || null;
  if (!sqlRow) return null;
  if ("screening_stage" in sqlRow && "policy_version" in sqlRow && "screening_invited" in sqlRow) {
    return sqlRow;
  }
  const metaRaw = await kvGet(env, `u_meta:${id}`).catch(() => null);
  return mergeUserMeta(sqlRow, metaRaw);
}

async function dbPatchUser(env, id, patch, extraFilter = "") {
  const q = `${TABLE}?telegram_user_id=eq.${encodeURIComponent(String(id))}${extraFilter ? `&${extraFilter}` : ""}`;
  let activePatch = { ...patch };
  const stripped = {};
  let sqlRows = null;

  for (let i = 0; i < 32; i++) {
    try {
      if (!Object.keys(activePatch).length) {
        sqlRows = await dbRequest(env, `${q}&select=*`, { method: "GET" });
        break;
      }
      sqlRows = await dbRequest(env, q, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(activePatch),
      });
      break;
    } catch (e) {
      if (e?.missingColumn && Object.prototype.hasOwnProperty.call(activePatch, e.missingColumn)) {
        stripped[e.missingColumn] = activePatch[e.missingColumn];
        delete activePatch[e.missingColumn];
        continue;
      }
      throw e;
    }
  }

  if (Array.isArray(sqlRows) && sqlRows.length === 0) return null;
  const sqlRow = sqlRows?.[0] || null;
  if (!sqlRow && extraFilter) return null;

  const hasMigratedCols =
    sqlRow && "screening_stage" in sqlRow && "policy_version" in sqlRow && "screening_invited" in sqlRow;
  if (hasMigratedCols && !Object.keys(stripped).length) {
    return sqlRow;
  }

  const existingMetaRaw = await kvGet(env, `u_meta:${id}`).catch(() => null);
  let meta = {};
  if (existingMetaRaw) {
    try {
      meta = JSON.parse(existingMetaRaw) || {};
    } catch {}
  }
  let metaDirty = false;
  for (const k of Object.keys(activePatch)) {
    if (k in meta) {
      delete meta[k];
      metaDirty = true;
    }
  }
  for (const [k, v] of Object.entries(stripped)) {
    meta[k] = v;
    metaDirty = true;
  }
  if (metaDirty) {
    await kvSet(env, `u_meta:${id}`, JSON.stringify(meta)).catch(() => {});
  }
  return { ...(sqlRow || {}), ...meta, ...stripped };
}

const dbUpsert = (env, row) =>
  dbRequest(env, `${TABLE}?on_conflict=telegram_user_id`, {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(row),
  });
const kvGet = async (env, key) =>
  (await dbRequest(env, `casper_kv?key=eq.${encodeURIComponent(key)}&select=value`, { method: "GET" }))?.[0]?.value ??
  null;
async function kvGetMany(env, keys) {
  if (!keys.length) return {};
  const list = keys.map((k) => encodeURIComponent(k)).join(",");
  const rows = (await dbRequest(env, `casper_kv?key=in.(${list})&select=key,value`, { method: "GET" })) || [];
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}
const kvSet = (env, key, value) => {
  if (CONFIG_KV_KEYS.has(key)) invalidateKvConfig();
  return dbRequest(env, "casper_kv?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key, value: String(value), updated_at: new Date().toISOString() }),
  });
};
async function kvSetMany(env, entries) {
  const now = new Date().toISOString();
  const body = Object.entries(entries).map(([key, value]) => {
    if (CONFIG_KV_KEYS.has(key)) invalidateKvConfig();
    return {
      key,
      value: String(value),
      updated_at: now,
    };
  });
  if (!body.length) return;
  return dbRequest(env, "casper_kv?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(body),
  });
}

const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uDecode = (s) => {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
};
function decodeB64uUtf8(raw) {
  try {
    const clean = String(raw || "").trim();
    if (!clean || clean.length > 16384) return "";
    return new TextDecoder().decode(b64uDecode(clean));
  } catch {
    return "";
  }
}

async function signToken(secret, payload) {
  const body = b64u(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = b64u(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))));
  return `${body}.${sig}`;
}

async function verifyToken(secret, token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const expected = b64u(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))));
  if (!constantTimeEqual(expected, sig)) return null;
  try {
    return JSON.parse(new TextDecoder().decode(b64uDecode(body)));
  } catch {
    return null;
  }
}
