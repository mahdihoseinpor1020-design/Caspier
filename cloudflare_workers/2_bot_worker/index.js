const TABLE = "casper_members";
const DEFAULT_CHANNEL = "@CaspierChannel";
const POLICY_VERSION = "2026-11";
const SHARE_TEXT = "✨ دعوت‌نامه ویژه عضویت و گزینش در کاسپیر؛ از این نشانی مستقیم مسیر خود را آغاز کنید:";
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
    const r = await route(request, env, ctx);
    const h = new Headers(r.headers);
    for (const k in SEC) h.set(k, SEC[k]);
    return new Response(r.body, { status: resStatus(r), headers: h });
  },

  async scheduled(event, env, ctx) {
    checkIsolateEpoch();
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

// Hand an incoming Telegram update to its user's actor. Waits up to ~8s so
// Telegram retries if something truly fails; slow work keeps running after.
async function dispatchUpdateToActor(rawHook, update, env, ctx) {
  const uid = updateUserId(update);
  if (!uid) return false;
  const job = actorStub(env, uid)
    .fetch("https://actor.internal/actor/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: rawHook,
    })
    .then(async (r) => {
      await r.arrayBuffer().catch(() => null);
      if (!r.ok) throw new Error(`actor HTTP ${r.status}`);
      return "ok";
    });
  const res = await withTimeout(job, 8000);
  if (res === "__timeout__") ctx?.waitUntil?.(job.catch(() => {}));
  return true;
}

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
const BOT_ALLOWED_UPDATES = ["message", "callback_query", "pre_checkout_query"];
const TG_SECRET_RE = /^[A-Za-z0-9_-]{1,256}$/;

async function webhookLocked(env) {
  if (String(env.BOT_MODE || "").toLowerCase() === "poll") return true;
  const kv = await kvGetMany(env, ["bot_mode_lock"]).catch(() => ({}));
  return kv.bot_mode_lock === "poll";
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
  const updOk = !curUpd.length || BOT_ALLOWED_UPDATES.every((u) => curUpd.includes(u)); // empty = Telegram's default set (includes pre_checkout_query)
  if (cur.url === desired && Number(cur.max_connections || 40) >= 80 && updOk) {
    webhookOkUntil = Date.now() + 5 * 60_000;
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
    this.env = { ...env, __CASPER_ACTOR__: "1" };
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

    if (url.pathname === "/actor/update") {
      let update = null;
      try {
        update = JSON.parse(await request.text());
      } catch {}
      if (!update) return new Response("bad update", { status: 400 });
      try {
        await this.serial(() => handleUpdate(update, this.env, ctx));
      } catch (e) {
        const msg = String(e?.message || "update_failed").slice(0, 180);
        console.error("actor update failed:", msg);
        ctx.waitUntil(kvSet(this.env, "bot_last_error", `${new Date().toISOString()} · update error: ${msg}`));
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
    if (url.pathname === "/stats") {
      const lanes = this.rows("SELECT prio, COUNT(*) AS n FROM q GROUP BY prio");
      return J({
        ok: true,
        queued: Object.fromEntries(lanes.map((r) => [`p${r.prio}`, Number(r.n)])),
        paused_until: this.pauseUntil ? new Date(this.pauseUntil).toISOString() : null,
        ...this.stats,
      });
    }
    return new Response("not found", { status: 404 });
  }

  async alarm() {
    if (this.running) return this.running;
    this.running = this.drain().finally(() => {
      this.running = null;
    });
    return this.running;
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

  if (request.method === "GET") {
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
    if (url.pathname === "/health") return handleHealth(env);
    if (url.pathname === "/api/waitlist") return handleAppState(request, env, ctx);
    if (url.pathname === "/api/workspace/notes") return handleWorkspaceNotesList(request, env);
    if (url.pathname === "/api/workspace/relay") return handleWorkspaceRelayList(request, env);
    return new Response("ok", { status: 200 });
  }

  if (request.method === "POST" && url.pathname === "/api/me") return handleMe(request, env, ctx);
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
    if (env.USER_ACTOR && !local && (await dispatchUpdateToActor(rawHook, updateObj, env, ctx))) {
      return new Response("ok", { status: 200 });
    }
    await handleUpdate(updateObj, env, ctx);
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

async function tgRaw(env, method, payload, timeoutMs = 9500) {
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
        ? "\n\n⏳ استعلام وضعیت عضویت با تاخیر موقت روبه‌رو شده است؛ چند ثانیه بعد دوباره دکمهٔ «بررسی و ادامه» را بزنید."
        : "";
  return sendMessage(
    env,
    chatId,
    `${lead}\n\n` +
      `🛡 برای ورود به مراحل گزینش، ارتباط با تیم و دریافت نسخه‌های رسمی کاسپیر، حضور در کانال رسمی الزامی است:\n\n` +
      `📢 ${ch}\n\n` +
      "👇 پس از عضویت، دکمهٔ زیر را بزنید تا بلافاصله ادامه بدهیم." +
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

    await tgRaw(env, "deleteWebhook", { drop_pending_updates: false });
    await kvSetMany(env, { bot_mode: "poll", bot_mode_lock: "poll" });
    webhookOkUntil = 0;
    modeCacheVal = "poll";
    modeCacheAt = Date.now();
    const [res, ob] = await Promise.all([
      pollLoop(env, { budgetMs: 8000, maxLoops: 3, timeoutSec: 0, forcePoll: true }, ctx),
      drainOutbox(env, 25, 3),
    ]);
    return J({ ok: true, ...res, outbox_attempted: ob.attempted, outbox_sent: ob.sent });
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
    const uid = String(u.message?.from?.id || u.callback_query?.from?.id || u.pre_checkout_query?.from?.id || `u_${u.update_id}`);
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
  const res = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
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
          maxOutputTokens: 350,
        },
      }),
      ...(sig ? { signal: sig } : {}),
    }
  ).catch(() => null);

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
      ai_summary: String(parsed.summary_fa || "").trim().slice(0, 480),
      missing_fa: String(parsed.missing_fa || "").trim().slice(0, 260),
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
  if (update.pre_checkout_query) return handlePreCheckout(update.pre_checkout_query, env);
  if (update.callback_query) return handleCallback(update.callback_query, env, ctx);
  const message = update.message;
  if (!message?.chat?.id || !message.from) return;
  if (message.successful_payment) return handleSuccessfulPayment(message, env); // before any gate: a paid update is always recorded
  const text = (message.text || "").trim();
  const cmd = (re) => re.test(text);

  if (message.chat.type !== "private") {
    if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i)) {
      await sendMessage(env, message.chat.id, "🔒 برای حفظ امنیت و حریم خصوصی شمارهٔ شما، ثبت‌نام و گزینش فقط در گفت‌وگوی خصوصی با ربات انجام می‌شود.");
    }
    return;
  }

  if (cmd(/^\/stop(?:@\w+)?(?:\s|$)/i)) return handleStop(message, env, text);
  if (cmd(/^\/panel(?:@\w+)?(?:\s|$)/i)) return handlePanel(message, env);
  if (cmd(/^\/selftest(?:@\w+)?(?:\s|$)/i)) return handleBotSelfTest(message, env);
  if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i)) return handleStart(message, env, ctx);
  // Payments: Telegram requires /paysupport (and terms) to always answer.
  if (cmd(/^\/paysupport(?:@\w+)?(?:\s|$)/i)) return handlePaySupport(message, env);
  if (cmd(/^\/terms(?:@\w+)?(?:\s|$)/i)) return sendMessage(env, message.chat.id, PREMIUM_TERMS_TEXT.replace("{days}", fa(premiumCfg(env).days)));
  if (cmd(/^\/premium(?:@\w+)?(?:\s|$)/i)) return handlePremiumCommand(message, env);
  if (cmd(/^\/platform(?:@\w+)?(?:\s|$)/i)) return handlePlatformCommand(message, env);
  if (cmd(/^\/refund(?:@\w+)?(?:\s|$)/i)) return handleRefundCommand(message, env, text);

  const userId = String(message.from.id);
  const name = nameOf(message.from);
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
      : sendMessage(env, message.chat.id, "🌱 برای آغاز مسیر عضویت و گزینش در کاسپیر، ابتدا دستور /start را ارسال کنید.");
  }

  if (cmd(/^\/medals(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? sendMedalsCard(env, message.chat.id, u)
      : sendMessage(env, message.chat.id, "🏅 کلکسیون نشان‌های فلزی پس از تایید اولیه با /start برای شما فعال می‌شود.");
  }

  if (cmd(/^\/invite(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? revealInvite(env, message.chat.id, u)
      : sendMessage(env, message.chat.id, "🎟 رمز دعوت اختصاصی پس از ثبت اولیه باز می‌شود. برای شروع /start را بزنید.");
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
    if (currentStep && text && !text.startsWith("/")) {
      return handleBotScreeningAnswer(message, env, existing, currentStep, text, ctx);
    }
    if (text && !text.startsWith("/")) {
      return handleBotSupportRelay(env, message.chat.id, existing, text, ctx, true);
    }
  }

  return sendHelpGuide(env, message.chat.id, isAdminUser(env, userId));
}

async function handleBotScreeningAnswer(message, env, row, step, text, ctx) {
  const chatId = message.chat.id;
  const userId = String(row.telegram_user_id);
  const prevValues = [row.screening_goal, row.screening_motivation, row.screening_commitment]
    .filter((_, idx) => idx < SCREENING_STEPS.findIndex((s) => s.stage === step.stage));

  const val = validateScreeningAnswer(step, text, prevValues);
  if (!val.ok) {
    return sendMessage(env, chatId, `✍️ ${val.error}\n\n${step.prompt}`);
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
      `✍️ پرونده شما پیش از ورود به مرحله گزینش نهایی نیازمند کمی توضیح روشن‌تر است:\n\n«${evaluated.admin_note || evaluated.ai_summary}»\n\n👈 می‌توانید همین‌جا پاسخ تازه بنویسید، /start بزنید یا مینی‌اپ/اپلیکیشن اندروید را باز کنید.`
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

async function sendApkCard(env, chatId) {
  const apk = await resolveAppUrl(env);
  if (!apk) {
    return sendMessage(
      env,
      chatId,
      "📱 نسخهٔ رسمی اپلیکیشن اندروید کاسپیر به‌زودی منتشر می‌شود؛ به محض آماده شدن همین‌جا خبرتان می‌کنیم."
    );
  }
  return sendMessage(
    env,
    chatId,
    "📱 اپلیکیشن بومی اندروید کاسپیر آمادهٔ نصب است!\n\n" +
      "✨ در نسخه اندروید علاوه بر گذرنامه گزینش و کلکسیون نشان‌های فلزی سه‌بعدی، پس از پذیرش به فضای کار اصلی و یادداشت‌های اختصاصی دسترسی مستقیم دارید:",
    {
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [[{ text: "📲 دریافت اپلیکیشن اندروید (APK)", url: apk }]],
      },
    }
  );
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
      "🔐 برای تایید اصالت حساب و همگام‌سازی ورود در اپلیکیشن اندروید و مینی‌اپ، شماره همراه متصل به همین اکانت تلگرام را از دکمهٔ پایین بفرستید.\n\n" +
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
      await editMessage(env, chatId, cb.message.message_id, "💚 خیال‌تان راحت؛ هیچ اطلاعاتی حذف نشد و پرونده شما همچنان فعال است.");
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
          : "⏳ استعلام عضویت موقتاً با تاخیر روبه‌رو شد؛ چند ثانیه بعد دوباره بررسی را بزنید."
        : `📢 هنوز عضویت شما در ${member.channel} ثبت نشده است. ابتدا عضو کانال شوید و دوباره امتحان کنید.`;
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

    const ansPromise = answerCallback(env, cb.id, "✅ عضویت شما تایید شد", false);
    const editPromise = cb.message?.message_id
      ? editMessage(env, chatId, cb.message.message_id, `✅ عضویت شما در کانال رسمی کاسپیر (${member.channel}) با موفقیت تایید شد.`)
      : Promise.resolve();

    let nextStepPromise;
    if (u?.status === "verified") {
      nextStepPromise = sendHome(
        env,
        chatId,
        u,
        `🌿 ${greeting()}، ${name} عزیز\n\nخوش برگشتید؛ پرونده شما در کاسپیر آماده نمایش است:`,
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
      "🕊 انتخاب شما کاملاً محترم است.\n\nپیامی برایتان ارسال نخواهد شد و هر زمان آماده بودید می‌توانید با /start برگردید."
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
      : sendMessage(env, chatId, "🎟 رمز دعوت اختصاصی پس از ثبت شماره باز می‌شود. برای شروع /start را بزنید.");
  }

  if (data === "casper_status") {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? sendStatusCard(env, chatId, u, ctx)
      : sendMessage(env, chatId, "🌱 ابتدا با دستور /start حساب خود را ثبت کنید.");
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
    return sendMessage(
      env,
      chatId,
      "💬 برای ارسال پیام به تیم گزینش و پشتیبانی کاسپیر، کافیست پیام‌تان را همین‌جا بنویسید (یا از دستور `/support متن پیام` استفاده کنید).\n\nپیام شما مستقیم در کارتابل مدیریت ثبت می‌شود و پاسخ همان‌جا برایتان می‌آید."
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
      return sendMessage(env, chatId, "این دکمه دیگر معتبر نیست. برای ادامه /start را بزنید.");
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
    return sendMessage(env, chatId, "🌱 برای شروع ثبت‌نام، لطفاً دستور /start را ارسال کنید.", {
      reply_markup: { remove_keyboard: true },
    });
  }

  const phone = normalizePhone(contact.phone_number);
  if (!phone) {
    return sendMessage(
      env,
      chatId,
      "⚠️ شماره به‌درستی خوانده نشد. لطفاً یک بار دیگر با دکمهٔ «📱 ارسال و تایید شماره من» امتحان کنید."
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

  await sendMessage(env, chatId, verifyLead, { reply_markup: { remove_keyboard: true } });

  const homePromise = sendHome(env, chatId, doneRow, "🚀 برنامه کاسپیر و وضعیت پرونده شما آماده است:", ctx);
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
          1: "🤝 نشان «هم‌مسیر» در کلکسیون شما باز شد!",
          5: "🌟 نشان «شاخص» برای حلقه ۵ نفره شما ثبت شد!",
          10: "👑 نشان «ستاره» به افتخار ۱۰ معرفی تاییدشده به نام شما ثبت شد!",
        };
        await enqueueOutbox(env, row.referred_by, "referral_notice", {
          text:
            `✨ یکی از همراهانی که معرفی کردید در کاسپیر تایید اولیه شد!` +
            (n ? ` تا اینجا ${fa(n)} همراه تاییدشده از مسیر شما پیوسته‌اند.` : "") +
            (MS[n] ? `\n\n${MS[n]}` : ""),
        }, null, 1).catch(() => {});
      })()
    : Promise.resolve();

  await Promise.allSettled([homePromise, firstQuestionPromise, refPromise]);
}

async function homeRows(env) {
  const [base, apk] = await Promise.all([publicUrl(env), resolveAppUrl(env)]);
  const site = siteUrl(env);
  const rows = [];
  if (base.startsWith("https://")) {
    rows.push([{ text: "🚀 ورود به برنامه کاسپیر و پرونده من", web_app: { url: `${base}/app` } }]);
  }
  if (apk) {
    rows.push([{ text: "📲 دریافت نسخه اندروید کاسپیر (APK)", url: apk }]);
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
  const [base, rows] = await Promise.all([publicUrl(env), homeRows(env)]);
  if (base.startsWith("https://") && !menuSyncedUsers.has(String(chatId))) {
    if (menuSyncedUsers.size > 4000) menuSyncedUsers.clear();
    menuSyncedUsers.add(String(chatId));
    const menuJob = telegramCall(env, "setChatMenuButton", {
      chat_id: chatId,
      menu_button: { type: "web_app", text: "کاسپیر", web_app: { url: `${base}/app` } },
    }).catch(() => null);
    if (ctx?.waitUntil) ctx.waitUntil(menuJob);
  }
  const quickRow = [{ text: "📊 وضعیت پرونده", callback_data: "casper_status" }, { text: "🏅 نشان‌های من", callback_data: "casper_medals" }];
  rows.push(quickRow);
  const utilRow = [{ text: "📜 قوانین و خط مشی", callback_data: "casper_rules" }, { text: "💬 پیام به پشتیبانی", callback_data: "casper_support" }];
  rows.push(utilRow);
  if (!row.invite_at) rows.push([{ text: "🎟 گشودن رمز دعوت اختصاصی", callback_data: "casper_invite" }]);
  return sendMessage(env, chatId, text, {
    disable_web_page_preview: true,
    ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
  });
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
    : "📝 هنوز امضا نشده (وارد برنامه شوید)";
  const summary =
    `📊 وضعیت لحظه‌ای پرونده شما در کاسپیر\n\n` +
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
    pioneer: "پیشگام نخستین",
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
    `🏆 کلکسیون نشان‌های فلزی کاسپیر (${fa(unlockedCount)} از ۶ باز شده)\n\n${lines.join("\n")}\n\n✨ نمای سه‌بعدی و جزئیات هر جام داخل مینی‌اپ و اپلیکیشن اندروید در دسترس است.`,
    { disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } }
  );
}

async function sendRulesCard(env, chatId, row) {
  const base = await publicUrl(env);
  const signedLine = row?.policy_accepted_at && row?.policy_signature
    ? `\n\n✅ وضعیت شما: امضاشده توسط «${row.policy_signature}» (نسخه ${POLICY_VERSION})`
    : "\n\n✍️ برای تکمیل و امضای دیجیتال منشور، از دکمه زیر وارد برنامه شوید.";
  const buttons = [];
  if (base.startsWith("https://")) {
    buttons.push([{ text: "📜 مشاهده و امضا در برنامه کاسپیر", web_app: { url: `${base}/app` } }]);
  }
  return sendMessage(
    env,
    chatId,
    `📜 منشور، قوانین و حریم خصوصی کاسپیر (نسخه ${POLICY_VERSION})\n\n` +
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
    return sendMessage(env, chatId, "🌱 ابتدا با دستور /start حساب خود را ثبت کنید.");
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
    `🗂 <b>آخرین یادداشت‌های کارپوشه کاسپیر</b>\n\n${listTxt}\n\n✍️ برای ثبت سریع یادداشت تازه بنویسید:\n<code>/note متن یادداشت شما</code>`,
    { parse_mode: "HTML", disable_web_page_preview: true }
  );
}

async function handleBotNoteCreate(env, chatId, row, rawBody) {
  if (!row || row.status !== "verified") {
    return sendMessage(env, chatId, "🌱 ابتدا با دستور /start حساب خود را ثبت کنید.");
  }
  const access = await resolveAccessContext(env, row);
  if (!access.mainAppUnlocked && !access.isAdmin) {
    return sendMessage(env, chatId, "🔒 ثبت یادداشت از ربات ویژه اعضای پذیرفته‌شده نسخه اصلی است.");
  }
  const noteBody = cleanUserText(rawBody, 2000);
  if (noteBody.length < 3) {
    return sendMessage(env, chatId, "✍️ متن یادداشت را جلوی دستور بنویسید؛ مثال:\n<code>/note هماهنگی تست نسخه اندروید ساعت ۱۸</code>", { parse_mode: "HTML" });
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
  return sendMessage(env, chatId, `✅ یادداشت «${title}» در کارپوشه کاسپیر ذخیره شد و در مینی‌اپ و اپلیکیشن اندروید هم قابل مشاهده است.`);
}

async function handleBotSupportRelay(env, chatId, row, rawText, ctx = null, fromFreeText = false) {
  if (!row || row.status !== "verified") {
    return sendMessage(env, chatId, "🌱 برای ارتباط با تیم گزینش، ابتدا با دستور /start حساب خود را ثبت و تایید کنید.");
  }
  const text = cleanUserText(rawText, 2000);
  if (!text) {
    return sendMessage(
      env,
      chatId,
      "💬 پیام خود را برای تیم گزینش و پشتیبانی بنویسید؛ مثلاً:\n<code>/support سلام، یک سوال درباره زمان بررسی پرونده دارم</code>\n\nیا در همین چت مستقیم پیام بدهید.",
      { parse_mode: "HTML" }
    );
  }
  const userId = String(row.telegram_user_id);
  if (limited(`relay:${userId}`, 12)) {
    return sendMessage(env, chatId, "⏳ لطفاً چند لحظه صبر کنید و دوباره پیام ارسال کنید.");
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
    ? "💬 پیام شما مستقیم به تیم مدیریت کاسپیر ارسال شد.\nپاسخ مدیریت همین‌جا و در کارپوشه برنامه برایتان می‌آید."
    : "✅ پیام شما با موفقیت در رله مستقیم مدیریت ثبت و ارسال شد؛ به محض پاسخ تیم، همین‌جا اطلاع می‌گیرید.";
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
    ? "\n\n🛡 دستورهای ویژه مدیریت:\n• /panel — ورود امن به میز مدیریت\n• /selftest — بازگردانی پرونده ادمین برای تست گزینش"
    : "";
  return sendMessage(
    env,
    chatId,
    "🧭 راهنمای هوشمند ربات کاسپیر\n\n" +
      "• /start — ورود، احراز و پیگیری گزینش\n" +
      "• /status — مشاهده وضعیت لحظه‌ای پرونده و ورود به برنامه\n" +
      "• /medals — مشاهده کلکسیون ۶ نشان فلزی کاسپیر\n" +
      "• /invite — دریافت رمز و لینک دعوت اختصاصی\n" +
      "• /notes و /note — مشاهده و ثبت سریع یادداشت در کارپوشه\n" +
      "• /rules — مطالعه منشور، قوانین و تعهدنامه حریم خصوصی\n" +
      "• /apk — دریافت مستقیم اپلیکیشن اندروید\n" +
      "• /channel — دسترسی سریع به کانال رسمی\n" +
      "• /support — گفت‌وگوی مستقیم با تیم مدیریت\n" +
      "• /stop — لغو عضویت و حذف کامل اطلاعات" +
      adminLines,
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: "📊 وضعیت پرونده", callback_data: "casper_status" }, { text: "🏅 نشان‌های من", callback_data: "casper_medals" }],
          [{ text: "📜 قوانین و خط مشی", callback_data: "casper_rules" }, { text: "💬 پیام به پشتیبانی", callback_data: "casper_support" }],
        ],
      },
    }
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
    `🎟 <b>رمز دعوت اختصاصی شما در کاسپیر</b>\n\n` +
      `<code>CSP-${code}</code>\n\n` +
      (link ? `🔗 نشانی مستقیم:\n${link}\n\n` : "") +
      "✨ هر همراهی که با لینک شما وارد شود، امتیاز اجتماعی و نشان‌های کلکسیون شما را ارتقا می‌دهد." +
      (first ? "\n\n🏅 نشان «کاشف» هم‌اکنون در کلکسیون شما باز شد!" : ""),
    { parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } }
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
  const doneMsg = "🕊 درخواست شما با احترام انجام شد.\n\nتمام اطلاعات پرونده، یادداشت‌ها و شماره شما به‌طور کامل پاک شد و دیگر پیامی برایتان ارسال نمی‌شود. هر زمان آماده بودید با /start برگردید.";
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
    "⚠️ آیا مطمئن هستید که می‌خواهید پرونده، نشان‌ها و شماره خود را از کاسپیر به‌طور کامل پاک کنید؟\n\nاین کار غیرقابل بازگشت است:",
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
      "⚠️ ADMIN_URL یا ADMIN_SESSION_SECRET (حداقل ۳۲ نویسه) تنظیم نشده است."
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
        ? { reply_markup: { inline_keyboard: [[{ text: "🛡 باز کردن پنل مدیریت کاسپیر", web_app: { url: base } }]] } }
        : {}),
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
      return J({ error: "شماره موبایل معتبر نیست (مثال: 09123456789)" }, 400);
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

    const apiKey = String(env.GEMINI_API_KEY || "").trim();
    if (apiKey.length >= 15) {
      const sig = fetchTimeoutSignal(9500);
      const res = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text:
                      "به عنوان همفکر تحلیلی دقیق و بدون کلیشه در کارپوشه کاسپیر، متن زیر را به فارسی روان و حرفه‌ای در ۳ بند کوتاه ساختاردهی کن: ۱) هسته ایده یا مسئله، ۲) ریسک یا نقطه کور پنهان، ۳) گام عملی بعدی.\n\nمتن کاربر:\n" +
                      text.slice(0, 2500),
                  },
                ],
              },
            ],
            generationConfig: { temperature: 0.35, maxOutputTokens: 500 },
          }),
          ...(sig ? { signal: sig } : {}),
        }
      ).catch(() => null);
      if (res && res.ok) {
        const j = await res.json().catch(() => null);
        const out = j?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (out) return J({ ok: true, mode: "gemini", analysis: out });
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
      text: "🕊 درخواست حذف پرونده از طریق اپلیکیشن ثبت شد و اطلاعات شما به‌طور کامل پاک گردید. هر زمان بخواهید با /start می‌توانید دوباره شروع کنید.",
    }).catch(() => null);

    return J({ ok: true, status: "declined", message: "اطلاعات شما با موفقیت پاک‌سازی شد." });
  } catch (e) {
    console.error("api/optout error:", e?.message || "unknown");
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
      return answer(false, "این صورتحساب دیگر معتبر نیست. لطفاً از داخل کاسپیر دوباره «خرید پرمیوم» را بزنید.");
    }
    if (String(q.from?.id || "") !== p.tgId) {
      return answer(false, "این صورتحساب برای حساب دیگری ساخته شده است. لطفاً از حساب خودتان دوباره اقدام کنید.");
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
  let out = null;
  try {
    out = await applyStarPayment(env, rec);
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
      "✅ پرداخت شما دریافت شد. فعال‌سازی پرمیوم چند دقیقه طول می‌کشد و خودکار انجام می‌شود.\nاگر تا یک ساعت فعال نشد: /paysupport"
    ).catch(() => null);
  }
  if (out.duplicate) return null; // Telegram delivered the same payment twice: already recorded and answered
  const until = out.premium_until ? new Date(out.premium_until).toLocaleDateString("fa-IR", { year: "numeric", month: "long", day: "numeric" }) : "";
  const base = await platformUrl(env);
  return sendMessage(
    env,
    chatId,
    `✨ پرمیوم کاسپیر فعال شد${until ? ` — تا ${until}` : ""}.\nسپاس از همراهی شما. پشتیبانی پرداخت: /paysupport`,
    base ? { reply_markup: { inline_keyboard: [[{ text: "🎓 ورود به پلتفرم یادگیری", web_app: { url: `${base}/` } }]] } } : {}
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
        await sendMessage(env, rec.tg_id, "✨ پرمیوم کاسپیر شما فعال شد. پشتیبانی پرداخت: /paysupport").catch(() => null);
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
  "۴. اگر مشکلی در پرداخت یا فعال‌سازی داشتید، با /paysupport اطلاع دهید؛ درخواست بازگشت وجه بررسی و در صورت تأیید، ستاره‌ها از طریق خود تلگرام برگردانده می‌شود و روزهای همان خرید کم می‌شود.\n" +
  "۵. پشتیبانی تلگرام و فروشگاه‌ها مسئول خریدهای داخل این ربات نیستند؛ پاسخ‌گوی پرداخت، پشتیبانی کاسپیر است.";

async function handlePaySupport(message, env) {
  const id = String(message.from.id);
  await notifyAdminsStars(env, `💬 درخواست پشتیبانی پرداخت\nکاربر: ${id}${message.from.username ? ` (@${message.from.username})` : ""}\nبرای بازگشت وجه: /refund <charge_id>`).catch(() => {});
  return sendMessage(
    env,
    message.chat.id,
    "🛟 پشتیبانی پرداخت کاسپیر\n\nدرخواست شما برای تیم کاسپیر ارسال شد. لطفاً در پیام بعدی (از بخش «ارتباط مستقیم با تیم مدیریت» یا همین گفتگو) شرح مشکل و در صورت امکان تاریخ پرداخت را بنویسید.\n\nشرایط خرید: /terms"
  );
}

async function handlePremiumCommand(message, env) {
  const id = String(message.from.id);
  const acc = await premiumAccess(env, id);
  if (!acc.ok) return sendMessage(env, message.chat.id, PREMIUM_DENY_TEXT);
  const c = premiumCfg(env);
  const r = await tgRaw(env, "sendInvoice", {
    chat_id: message.chat.id,
    title: `پرمیوم کاسپیر — ${c.days} روز`,
    description: `دسترسی پرمیوم پلتفرم یادگیری کاسپیر برای ${c.days} روز (روی اشتراک فعلی اضافه می‌شود). شرایط: /terms`,
    payload: newPremiumPayload(env, id),
    provider_token: "",
    currency: "XTR",
    prices: [{ label: `پرمیوم ${c.days} روزه`, amount: c.price }],
  });
  if (!r.ok) return sendMessage(env, message.chat.id, "ساخت صورتحساب انجام نشد. کمی بعد دوباره امتحان کنید.");
  return r.result;
}

async function handlePlatformCommand(message, env) {
  const id = String(message.from.id);
  const acc = await premiumAccess(env, id);
  const base = await platformUrl(env);
  if (!base) return sendMessage(env, message.chat.id, "🎓 پلتفرم یادگیری کاسپیر به‌زودی از همین‌جا باز می‌شود.");
  if (!acc.ok) return sendMessage(env, message.chat.id, "🎓 پلتفرم یادگیری کاسپیر پس از پذیرش نهایی و فعال‌شدن دسترسی شما باز می‌شود.");
  return sendMessage(env, message.chat.id, "🎓 پلتفرم یادگیری کاسپیر آماده است:", {
    reply_markup: { inline_keyboard: [[{ text: "🎓 ورود به پلتفرم یادگیری", web_app: { url: `${base}/` } }]] },
  });
}

async function handleRefundCommand(message, env, text) {
  const id = String(message.from.id);
  if (!isAdminUser(env, id)) return sendMessage(env, message.chat.id, "این دستور فقط برای مدیران است.");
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
  await sendMessage(env, pay.tg_id, `↩️ ${fa(pay.amount)} ستارهٔ پرداخت پرمیوم شما بازگردانده شد.`).catch(() => null);
  return sendMessage(env, message.chat.id, `✅ بازگشت وجه انجام شد (کاربر ${pay.tg_id}).${out && out.ok ? "" : "\n⚠️ ثبت در پایگاه داده انجام نشد؛ دوباره /refund را بزنید."}`);
}

// ============================================================================
// Mini App & Shared Helpers
// ============================================================================

const MEDALS = [
  { id: "member", test: (c) => c.verified, hint: "هویت و عضویت اولیه خود را در کاسپیر ثبت کنید" },
  { id: "pioneer", test: (c) => c.position > 0 && c.position <= 100, hint: "جزو ۱۰۰ پرونده نخست ثبت‌شده در کاسپیر باشید" },
  { id: "explorer", test: (c) => c.invited, hint: "رمز دعوت اختصاصی خود را بگشایید" },
  { id: "companion", test: (c) => c.referrals >= 1, hint: "نخستین همراه را با پیوند اختصاصی معرفی کنید" },
  { id: "bright", test: (c) => c.referrals >= 5, hint: "۵ عضو تاییدشده را از مسیر خود بیاورید" },
  { id: "star", test: (c) => c.referrals >= 10, hint: "۱۰ عضو تاییدشده را به جمع کاسپیر معرفی کنید" },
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
          error: `برای دریافت کد دعوت ابتدا در کانال ${member.channel} عضو شوید.`,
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
  const res = await tgRaw(env, method, payload, 9500);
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
  telegramCall(env, "answerCallbackQuery", {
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

const APP_HTML = String.raw`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no">
<meta name="theme-color" content="#F5F5F7">
<title>کاسپیر</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
:root{
  --bg:#F5F5F7;
  --s1:#FFFFFF;
  --s2:#E8E8ED;
  --glass:rgba(255,255,255,.78);
  --glass-hi:rgba(255,255,255,.92);
  --ln:rgba(29,29,31,.09);
  --ln2:rgba(29,29,31,.16);
  --tx:#1D1D1F;
  --tx2:#515154;
  --mu:#6E6E73;
  --acc:#0071E3;
  --acc2:#005BB5;
  --acc-tint:rgba(0,113,227,.10);
  --acc-border:rgba(0,113,227,.26);
  --silver:#7D8491;
  --ok:#248A3D;
  --ok-bg:rgba(36,138,61,.11);
  --ok-border:rgba(36,138,61,.28);
  --bad:#D70015;
  --bad-bg:rgba(215,0,21,.09);
  --bad-border:rgba(215,0,21,.26);
  --shadow:0 12px 34px -14px rgba(0,0,0,.10), 0 2px 6px rgba(0,0,0,.04);
  --dock-bg:rgba(255,255,255,.84);
  --scrim:rgba(245,245,247,0);
  --scrim2:rgba(245,245,247,.94);
  --field-bg:#F5F5F7;
  --ease:cubic-bezier(0.22,1,0.36,1);
  --spring:cubic-bezier(0.34,1.56,0.64,1);
  color-scheme:light;
}
html.dark{
  --bg:#0A0B0E;
  --s1:#16181D;
  --s2:#1E2027;
  --glass:rgba(22,24,29,.76);
  --glass-hi:rgba(30,32,39,.90);
  --ln:rgba(245,245,247,.10);
  --ln2:rgba(245,245,247,.19);
  --tx:#F5F5F7;
  --tx2:#C2C4CC;
  --mu:#9A9CA6;
  --acc:#2997FF;
  --acc2:#5AC8FA;
  --acc-tint:rgba(41,151,255,.14);
  --acc-border:rgba(41,151,255,.32);
  --silver:#B8BEC8;
  --ok:#30D158;
  --ok-bg:rgba(48,209,88,.14);
  --ok-border:rgba(48,209,88,.34);
  --bad:#FF453A;
  --bad-bg:rgba(255,69,58,.14);
  --bad-border:rgba(255,69,58,.32);
  --shadow:0 20px 44px -16px rgba(0,0,0,.62), inset 0 1px 0 rgba(255,255,255,.07);
  --dock-bg:rgba(22,24,29,.84);
  --scrim:rgba(10,11,14,0);
  --scrim2:rgba(10,11,14,.94);
  --field-bg:#101217;
  color-scheme:dark;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#0A0B0E;--s1:#16181D;--s2:#1E2027;--glass:rgba(22,24,29,.76);--glass-hi:rgba(30,32,39,.90);
    --ln:rgba(245,245,247,.10);--ln2:rgba(245,245,247,.19);--tx:#F5F5F7;--tx2:#C2C4CC;--mu:#9A9CA6;
    --acc:#2997FF;--acc2:#5AC8FA;--acc-tint:rgba(41,151,255,.14);--acc-border:rgba(41,151,255,.32);
    --silver:#B8BEC8;--ok:#30D158;--ok-bg:rgba(48,209,88,.14);--ok-border:rgba(48,209,88,.34);
    --bad:#FF453A;--bad-bg:rgba(255,69,58,.14);--bad-border:rgba(255,69,58,.32);
    --shadow:0 20px 44px -16px rgba(0,0,0,.62), inset 0 1px 0 rgba(255,255,255,.07);
    --dock-bg:rgba(22,24,29,.84);--scrim:rgba(10,11,14,0);--scrim2:rgba(10,11,14,.94);--field-bg:#101217;
    color-scheme:dark;
  }
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;height:100%;background:var(--bg);color:var(--tx);overflow:hidden}
body{
  font:14.5px/1.8 "Vazirmatn",-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Tahoma,sans-serif;
  font-feature-settings:"ss01","tnum";
  -webkit-font-smoothing:antialiased;
}
.bg{
  position:fixed;inset:0;pointer-events:none;z-index:0;
  background:
    radial-gradient(72% 44% at 50% -6%, var(--acc-tint) 0%, transparent 68%),
    linear-gradient(180deg, var(--bg) 0%, var(--bg) 100%);
}
.dock-scrim{
  position:fixed;inset:auto 0 0 0;height:96px;pointer-events:none;z-index:8;
  background:linear-gradient(180deg, var(--scrim) 0%, var(--scrim2) 72%);
}
.dock-scrim[hidden]{display:none}
main{
  position:relative;z-index:2;height:100%;display:flex;flex-direction:column;align-items:center;
  padding:max(14px,env(safe-area-inset-top)) 18px max(108px,calc(96px + env(safe-area-inset-bottom)));
  overflow-y:auto;-webkit-overflow-scrolling:touch;
}
.headbar{
  width:100%;max-width:480px;display:flex;align-items:center;justify-content:space-between;
  padding:2px 2px 10px;direction:rtl;
}
.brand{
  font-size:15px;font-weight:800;letter-spacing:-.01em;color:var(--tx);
  display:inline-flex;align-items:center;gap:7px;
}
.brand-dot{
  width:8px;height:8px;border-radius:50%;background:var(--acc);
  box-shadow:0 0 0 4px var(--acc-tint);
}
.edition{
  font-size:11.5px;font-weight:600;color:var(--tx2);
  padding:5px 12px;border-radius:999px;
  border:1px solid var(--ln);background:var(--glass);
  backdrop-filter:blur(16px) saturate(160%);-webkit-backdrop-filter:blur(16px) saturate(160%);
}
.stage-wrap{
  position:relative;width:min(48vw,186px);aspect-ratio:1;margin:6px 0 4px;flex:none;
  display:grid;place-items:center;
}
.dial-ring{
  position:absolute;inset:8%;border-radius:50%;pointer-events:none;
  border:1px solid var(--ln);
}
#gl{position:relative;z-index:1;width:100%;height:100%;display:block;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none}
#ui{width:100%;max-width:480px;display:flex;flex-direction:column;align-items:center}
h1{font-size:clamp(22px,5.6vw,27px);line-height:1.36;margin:.2em 0 0;text-align:center;font-weight:800;text-wrap:balance;letter-spacing:-.02em;color:var(--tx)}
.sub{color:var(--mu);text-align:center;max-width:26em;margin:.5em 0 1em;text-wrap:balance;font-size:13.5px;line-height:1.76}

/* Apple Porcelain & Midnight Glass Surfaces */
.gallery-sec{position:relative;width:100%;margin-top:18px;padding:4px 2px}
.hairline{width:100%;height:1px;background:var(--ln);margin:18px 0;border:0}
.sec,.glass-vessel{
  position:relative;width:100%;margin-top:14px;padding:20px 18px;border-radius:26px;
  background:var(--glass);
  backdrop-filter:blur(24px) saturate(170%);-webkit-backdrop-filter:blur(24px) saturate(170%);
  border:1px solid var(--ln);
  box-shadow:var(--shadow);
}
.sec.accent,.glass-vessel.accent{
  border-color:var(--acc-border);
  background:var(--glass-hi);
}
.eyebrow{
  font-size:11.5px;font-weight:700;color:var(--acc);margin-bottom:4px;display:inline-block;
}
.sec h3,.gallery-sec h3,.glass-vessel h3{margin:0 0 6px;font-size:16px;font-weight:700;color:var(--tx);letter-spacing:-.01em}
.sec p,.gallery-sec p,.glass-vessel p,.of{margin:0;color:var(--tx2);font-size:13.5px;line-height:1.78;text-wrap:pretty}
.sec small,.gallery-sec small,.glass-vessel small{color:var(--mu);display:block;font-size:12px}

/* Verified Animated Apple Checkmark Halo */
.verify-halo{
  width:68px;height:68px;border-radius:50%;margin:4px auto 12px;
  display:grid;place-items:center;
  background:var(--ok-bg);border:1.5px solid var(--ok-border);
  animation:popIn .52s var(--spring) both;
}
.verify-halo svg{width:34px;height:34px;stroke:var(--ok);stroke-width:3;fill:none;stroke-linecap:round;stroke-linejoin:round}
.verify-halo svg path{stroke-dasharray:48;stroke-dashoffset:48;animation:drawCheck .5s var(--ease) .18s forwards}
@keyframes popIn{from{opacity:0;transform:scale(.76)}to{opacity:1;transform:scale(1)}}
@keyframes drawCheck{to{stroke-dashoffset:0}}

/* Policy Charter Clauses & Signature */
.policy-clauses{display:flex;flex-direction:column;gap:9px;margin:14px 0}
.policy-clause{
  padding:11px 13px;border-radius:16px;background:var(--field-bg);border:1px solid var(--ln);
  font-size:13px;line-height:1.75;color:var(--tx2);
}
.agree-row{
  display:flex;align-items:center;gap:10px;margin:14px 0 12px;padding:12px 13px;
  border-radius:16px;background:var(--acc-tint);border:1px solid var(--acc-border);
  cursor:pointer;user-select:none;font-size:13px;font-weight:600;color:var(--tx);
}
.agree-row input{width:20px;height:20px;flex:none;accent-color:var(--acc);cursor:pointer}

/* Hairline Metric Strip */
.passport{
  display:grid;grid-template-columns:1fr 1px 1fr;gap:0;align-items:center;
  padding:14px 4px 4px;margin-top:10px;border-top:1px solid var(--ln);
}
.pcol{display:flex;flex-direction:column;align-items:center;text-align:center;padding:4px 8px}
.pdiv{width:1px;height:44px;background:var(--ln)}
.num{font-size:28px;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.2;color:var(--tx);margin:3px 0}
.num.cobalt{color:var(--acc)}

/* Quotation Callout */
.callout{
  margin-top:14px;padding:4px 14px 4px 0;
  border-inline-start:2.5px solid var(--acc);
  color:var(--tx);font-size:13.5px;line-height:1.8;
}
.callout small{color:var(--acc);font-weight:700;margin-bottom:3px;font-size:11.5px}

/* Bento Pair */
.bento{display:grid;grid-template-columns:1.12fr .9fr;gap:12px;margin-top:14px;width:100%}
.bento-tile{
  display:flex;flex-direction:column;justify-content:space-between;align-items:flex-start;
  text-align:right;min-height:128px;padding:16px;border-radius:24px;
  background:var(--glass);border:1px solid var(--ln);box-shadow:var(--shadow);
  backdrop-filter:blur(22px) saturate(165%);-webkit-backdrop-filter:blur(22px) saturate(165%);
  cursor:pointer;transition:transform .36s var(--spring),border-color .22s ease;
}
.bento-tile.warm{border-color:var(--acc-border);background:var(--glass-hi)}
.bento-tile:active{transform:scale(.965)}
.bento-tile b{display:block;font-size:15px;font-weight:700;color:var(--tx);margin:6px 0 3px}
.bento-tile span{display:block;font-size:12px;color:var(--mu);line-height:1.6}

.link{
  direction:ltr;text-align:left;font:500 12px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;
  color:var(--tx2);background:var(--field-bg);border:1px solid var(--ln);
  border-radius:14px;padding:10px 13px;margin:10px 0;overflow-wrap:anywhere;word-break:break-all;
}
.code{
  direction:ltr;text-align:center;font:700 22px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;
  letter-spacing:.16em;margin:12px 0;padding:13px 14px;border-radius:16px;
  background:var(--field-bg);border:1px solid var(--acc-border);color:var(--acc);overflow-wrap:anywhere;
}
.btns{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap}
button,input,textarea{font:inherit}
button{
  flex:1;font:inherit;font-weight:700;font-size:13.5px;color:#FFFFFF;
  background:var(--acc);border:0;border-radius:999px;
  box-shadow:0 8px 20px -8px rgba(0,113,227,.45);
  padding:12px 18px;min-height:48px;cursor:pointer;
  transition:transform .34s var(--spring),opacity .2s ease,background .2s ease;
}
button.g{
  background:var(--s2);color:var(--tx);border:1px solid var(--ln);font-weight:600;box-shadow:none;
}
button.ok{
  background:var(--ok-bg);color:var(--ok);border:1px solid var(--ok-border);box-shadow:none;
}
button.d{
  background:var(--bad-bg);color:var(--bad);border:1px solid var(--bad-border);box-shadow:none;
}
button:disabled{opacity:.44;cursor:default}
button:active:not(:disabled){transform:scale(.965)}
button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
input[type=text],input:not([type]),textarea{
  width:100%;background:var(--field-bg);color:var(--tx);border:1px solid var(--ln2);
  border-radius:16px;padding:11px 14px;font-size:14px;
  transition:border-color .22s ease,background .22s ease,box-shadow .22s ease;
}
input:focus,textarea:focus{border-color:var(--acc);background:var(--s1);box-shadow:0 0 0 3px var(--acc-tint)}
textarea{min-height:110px;resize:vertical}
.foot{color:var(--mu);font-size:12px;margin:16px 0 4px;text-align:center;text-wrap:balance}
.tag{margin:20px 0 6px;color:var(--mu);font-size:11.5px;text-align:center;flex:none;font-weight:500}
.bar{height:4px;background:var(--ln);border-radius:999px;overflow:hidden}
.bar i{display:block;height:100%;background:var(--acc);border-radius:999px;transition:width .6s var(--ease)}
.in{animation:in .44s var(--ease) both}
@keyframes in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.mhead{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px}
.pill{
  font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--tx2);
  background:var(--s2);border:1px solid var(--ln);border-radius:999px;padding:3px 11px;
}
.pill.cobalt{color:var(--acc);background:var(--acc-tint);border-color:var(--acc-border)}
.pill.ok{color:var(--ok);background:var(--ok-bg);border-color:var(--ok-border)}
.pill.bad{color:var(--bad);background:var(--bad-bg);border-color:var(--bad-border)}

/* Open Medal Gallery */
.mgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px 10px;margin:14px 0 4px}
.mt{
  flex:none;background:transparent;border:0;border-radius:20px;box-shadow:none;
  color:var(--tx);min-height:48px;padding:6px 4px;
  display:flex;flex-direction:column;align-items:center;gap:6px;font-weight:600;
  transition:transform .34s var(--spring);
}
.mt:active{transform:scale(.94)}
.mt canvas{width:100%;max-width:86px;aspect-ratio:1;display:block;border-radius:50%}
.mt span{font-size:12px;text-align:center;text-wrap:balance;color:var(--tx)}
.mt.lock canvas{opacity:.66}
.mt.lock span{color:var(--mu);font-weight:500}

.ch-handle{
  direction:ltr;text-align:center;font:700 16px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;
  color:var(--acc);background:var(--field-bg);border:1px solid var(--acc-border);
  border-radius:16px;padding:11px 14px;margin:12px 0;
}
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:8px 0 14px}
.step-dot{height:4px;border-radius:999px;background:var(--ln);transition:background .35s var(--ease)}
.step-dot.on{background:var(--acc)}
.step-dot.done{background:var(--ok)}
.err-box{background:var(--bad-bg);border:1px solid var(--bad-border);color:var(--bad);border-radius:14px;padding:10px 13px;font-size:12.5px;margin:10px 0}
.note-item{padding:13px 2px;border-bottom:1px solid var(--ln);margin-top:2px}
.note-item:last-child{border-bottom:0}
.note-item h4{margin:0 0 4px;font-size:14.5px;color:var(--tx)}
.note-item p{margin:0;font-size:13.5px;white-space:pre-wrap;word-break:break-word;color:var(--tx2)}
.chat-box{display:flex;flex-direction:column;gap:9px;max-height:240px;overflow-y:auto;margin:10px 0;padding:4px 0}
.chat-b{padding:10px 13px;border-radius:18px;font-size:13px;max-width:86%;white-space:pre-wrap;word-break:break-word;line-height:1.7}
.chat-b.member{align-self:flex-start;background:var(--acc-tint);border:1px solid var(--acc-border);border-bottom-right-radius:6px}
.chat-b.admin{align-self:flex-end;background:var(--s2);border:1px solid var(--ln);border-bottom-left-radius:6px}
.chat-b small{display:block;font-size:10.5px;color:var(--mu);margin-top:3px}

/* Hovering Apple Capsule Navigation */
.nav{
  position:fixed;left:50%;bottom:max(12px,env(safe-area-inset-bottom));transform:translateX(-50%);
  width:calc(100% - 28px);max-width:440px;z-index:10;
  display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:5px;
  border-radius:999px;background:var(--dock-bg);
  backdrop-filter:blur(26px) saturate(180%);-webkit-backdrop-filter:blur(26px) saturate(180%);
  border:1px solid var(--ln);box-shadow:var(--shadow);
}
.nav[hidden]{display:none}
.nav button{
  flex:none;background:transparent;border:0;border-radius:999px;box-shadow:none;
  min-height:48px;padding:4px 2px;color:var(--mu);
  font-size:11.5px;font-weight:500;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;
  transition:background .28s var(--ease),color .22s ease,transform .28s var(--ease);
}
.nav button[aria-current=true]{background:var(--acc-tint);color:var(--acc);font-weight:700}

#sheet{
  position:fixed;inset:0;z-index:14;background:rgba(0,0,0,.48);
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
  display:flex;align-items:flex-end;justify-content:center;
}
#sheet[hidden]{display:none}
.sh{
  width:100%;max-width:480px;background:var(--s1);
  border-top:1px solid var(--ln);border-radius:30px 30px 0 0;
  padding:12px 24px max(26px,env(safe-area-inset-bottom));text-align:center;
  animation:up .36s var(--ease) both;
}
.sh::before{content:"";display:block;width:36px;height:4px;border-radius:999px;background:var(--ln2);margin:0 auto 12px}
@keyframes up{from{transform:translateY(32px);opacity:0}to{transform:none;opacity:1}}
.sh-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
#mc{width:min(60vw,232px);aspect-ratio:1;touch-action:none;cursor:grab;display:block;margin:0 auto}
.sh h3{margin:6px 0 0;font-size:21px;font-weight:800;color:var(--tx)}
.sh p{margin:8px auto 16px;color:var(--tx2);font-size:13.5px;max-width:24em;text-wrap:balance;line-height:1.8}
.sk{height:124px;width:100%;border-radius:26px;background:var(--s2);border:1px solid var(--ln);margin-top:16px}
@media (prefers-reduced-motion:reduce){.in,.sh,.verify-halo,.verify-halo svg path{animation:none!important}.bar i,button,.bento-tile,.nav button{transition:none}}
@media (max-height:660px){.stage-wrap{width:min(42vw,156px)}}
</style>
</head>
<body>
<div class="bg"></div>
<main>
<div class="headbar">
  <span class="brand"><span class="brand-dot"></span>کاسپیر</span>
  <span class="edition" id="ed-badge">نسخه اصلی</span>
</div>
<div class="stage-wrap" id="hero-wrap">
  <div class="dial-ring"></div>
  <canvas id="gl" aria-label="نشان فلزی کاسپیر"></canvas>
</div>
<div id="ui">
  <h1 id="sk-title">در حال آماده‌سازی...</h1>
  <p class="sub">در حال دریافت وضعیت پرونده از درگاه کاسپیر</p>
  <div class="sk"></div>
</div>
<div class="tag">طراحی و ساخت اختصاصی کاسپیر</div>
</main>
<div class="dock-scrim" id="dock-scrim" hidden></div>
<nav class="nav" id="main-nav" hidden>
  <button data-tab="hub">هسته</button>
  <button data-tab="studio">کارپوشه</button>
  <button data-tab="circle">نشان‌ها</button>
  <button data-tab="dossier">پرونده</button>
</nav>
<div id="sheet" hidden>
  <div class="sh">
    <div class="sh-bar">
      <span class="pill" id="mst"></span>
      <span class="eyebrow" id="med"></span>
    </div>
    <canvas id="mc"></canvas>
    <h3 id="mn"></h3>
    <p id="md"></p>
    <button id="mx" class="g">بستن</button>
  </div>
</div>
<noscript><p style="position:fixed;inset:auto 0 40% 0;text-align:center">برای اجرا، جاوااسکریپت لازم است.</p></noscript>
<script>
(function () {
"use strict";
var $ = function (s) { return document.querySelector(s); };
var $$ = function (s) { return [].slice.call(document.querySelectorAll(s)); };
var RM = matchMedia("(prefers-reduced-motion: reduce)").matches, TAU = Math.PI * 2;
var fa = function (n) { return Number(n || 0).toLocaleString("fa-IR"); };
function E(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
function clamp(v, a, b) { return Math.min(Math.max(v, a), b); }
function safeHttps(u) { try { var x = new URL(String(u || "")); return x.protocol === "https:" ? x.href : null; } catch (e) { return null; } }
function tehranGreeting() {
  try {
    var h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tehran", hour: "numeric", hour12: false }).format(new Date())) % 24;
    return h >= 5 && h < 12 ? "صبح بخیر" : h >= 12 && h < 17 ? "سلام" : h >= 17 && h < 21 ? "عصر بخیر" : "شب بخیر";
  } catch (e) { return "سلام"; }
}
function post(ev, d) {
  try {
    if (window.TelegramWebviewProxy && window.TelegramWebviewProxy.postEvent) window.TelegramWebviewProxy.postEvent(ev, JSON.stringify(d || {}));
    else if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: ev, eventData: d || {} }), "*");
  } catch (e) {}
}
function hap(k) { post("web_app_trigger_haptic_feedback", k === "ok" ? { type: "notification", notification_type: "success" } : { type: "impact", impact_style: "light" }); }

function syncTheme() {
  var tgDark = window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.colorScheme === "dark";
  var sysDark = matchMedia("(prefers-color-scheme: dark)").matches;
  var dark = Boolean(tgDark || sysDark);
  document.documentElement.classList.toggle("dark", dark);
  var bgCol = dark ? "#0A0B0E" : "#F5F5F7";
  var mc = document.querySelector("meta[name=theme-color]");
  if (mc) mc.setAttribute("content", bgCol);
  post("web_app_set_header_color", { color: bgCol });
  post("web_app_set_background_color", { color: bgCol });
}
if (window.parent !== window && !window.TelegramWebviewProxy) post("iframe_ready", { reload_supported: true });
post("web_app_ready"); post("web_app_expand");
syncTheme();
try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncTheme); } catch (e) {}

var dpr = Math.min(window.devicePixelRatio || 1, 2), mx = 0, my = 0;
var ptr = { x: -1e4, y: -1e4, t: -1e9 };
function pointer(e) { var t = e.touches ? e.touches[0] : e; if (!t) return; mx = (t.clientX / innerWidth - 0.5) * 2; my = (t.clientY / innerHeight - 0.5) * 2; ptr.x = t.clientX * dpr; ptr.y = t.clientY * dpr; ptr.t = performance.now(); }
addEventListener("pointermove", pointer, { passive: true }); addEventListener("touchmove", pointer, { passive: true });

/* ---------- Apple Titanium Silver & Anodized Cobalt 3D WebGL Shader ---------- */
function gfx(cv, opts) {
  var gl = null; try { gl = cv.getContext("webgl", opts) || cv.getContext("experimental-webgl", opts); } catch (e) {}
  if (!gl) return null;
  var NL = String.fromCharCode(10);
  function sh(t, s) { var o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; }
  var vs = [
    "attribute vec3 aP;attribute vec3 aN;",
    "uniform mat3 uR;uniform float uS;uniform float uO;uniform vec3 uOff;",
    "varying vec3 vN;varying vec3 vP;varying vec3 vObjN;varying vec3 vModel;",
    "void main(){",
    "  vObjN=aN;vModel=aP;",
    "  vec3 p=uR*(aP+uOff);",
    "  vN=uR*aN;vP=p;",
    "  float w=1.0/(1.0-p.z*0.2);",
    "  gl_Position=vec4(p.x*0.86*w*uS,p.y*0.86*w*uS+uO,-p.z*0.5,1.0);",
    "}"
  ].join(NL);
  var fs = [
    "#ifdef GL_FRAGMENT_PRECISION_HIGH",
    "precision highp float;",
    "#else",
    "precision mediump float;",
    "#endif",
    "varying vec3 vN;varying vec3 vP;varying vec3 vObjN;varying vec3 vModel;",
    "uniform vec3 uL;uniform float uT;uniform float uPr;uniform vec3 uAlb;uniform float uMet;uniform float uGray;uniform float uRim;uniform float uReed;uniform float uObsBack;",
    "vec3 env(vec3 r){",
    "  float y=r.y*.5+.5;",
    "  vec3 c=mix(vec3(.12,.14,.18),vec3(.92,.95,.99),smoothstep(.10,.92,y+r.x*.14));",
    "  c+=vec3(.98,.99,1.)*1.2*smoothstep(.58,.96,dot(r,normalize(vec3(-.42,.76,.5))));",
    "  c+=vec3(.16,.48,.94)*.82*smoothstep(.38,.94,dot(r,normalize(vec3(.88,.12,.38))));",
    "  c+=vec3(.68,.73,.80)*.42*smoothstep(.45,1.,dot(r,normalize(vec3(.15,-.78,.52))));",
    "  return c;",
    "}",
    "void main(){",
    "  vec3 n=normalize(vN+vec3(vP.xy*.16,0.));",
    "  vec3 V=vec3(0.,0.,1.);",
    "  float nv=clamp(n.z,0.,1.);",
    "  vec3 r=reflect(-V,n);",
    "  vec3 L=normalize(uL);",
    "  vec3 H=normalize(L+V);",
    "  float hd=max(dot(n,H),0.);",
    "  float diff=pow(max(dot(n,L)*.5+.5,0.),1.5);",
    "  float fr=pow(1.-nv,3.);",
    "  vec3 e=env(r);",
    "  float brush=0.93+0.07*sin(length(vModel.xy)*58.0);",
    "  float isWall=clamp(1.0-abs(vObjN.z)*1.5,0.0,1.0);",
    "  float ang=atan(vModel.y,vModel.x);",
    "  float reed=mix(1.0, 0.74+0.26*sin(ang*44.0), uReed*isWall);",
    "  vec3 alb=uAlb*brush*reed;",
    "  float glint=pow(hd,86.)*1.38+pow(hd,16.)*.18;",
    "  vec3 matteSpace=alb*(.34+.64*diff)+e*(.16+.24*fr)+vec3(.96,.98,1.)*glint*.56+vec3(.18,.52,.96)*fr*uRim;",
    "  vec3 forgedMetal=e*alb*1.18+alb*.22*diff+vec3(.98,.99,1.)*glint+vec3(.22,.56,.98)*fr*(.20+uRim*.40);",
    "  vec3 col=mix(matteSpace,forgedMetal,uMet);",
    "  if(uObsBack>0.5 && vObjN.z<-0.35){",
    "    vec3 obs=vec3(.12,.14,.18)*brush;",
    "    float ring=smoothstep(.76,.81,length(vModel.xy))-smoothstep(.83,.88,length(vModel.xy));",
    "    col=mix(obs*(.42+.58*diff)+e*.24+vec3(1.)*pow(hd,48.)*.34, vec3(.18,.52,.96)*.86, ring*.48);",
    "  }",
    "  col+=uPr*.08*vec3(.18,.52,.96);",
    "  float lum=dot(col,vec3(.3,.59,.11));",
    "  col=mix(col,vec3(lum*.52,.53,.56),uGray*.82);",
    "  col=col/(1.+col*.20);",
    "  gl_FragColor=vec4(col,1.);",
    "}"
  ].join(NL);
  var pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error("link");
  gl.useProgram(pr);
  var aP = gl.getAttribLocation(pr, "aP"), aN = gl.getAttribLocation(pr, "aN"), U = {};
  ["uR", "uS", "uO", "uOff", "uL", "uT", "uPr", "uAlb", "uMet", "uGray", "uRim", "uReed", "uObsBack"].forEach(function (n) { U[n] = gl.getUniformLocation(pr, n); });
  gl.enableVertexAttribArray(aP); gl.enableVertexAttribArray(aN); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.clearColor(0, 0, 0, 0);
  return {
    gl: gl, cv: cv,
    mesh: function (M) {
      if (M.V.length / 6 > 65000) throw new Error("big");
      var vb = gl.createBuffer(), ib = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(M.V), gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(M.I), gl.STATIC_DRAW);
      return { vb: vb, ib: ib, n: M.I.length };
    },
    resize: function (n) { if (cv.width !== n) cv.width = cv.height = n; gl.viewport(0, 0, cv.width, cv.height); },
    clear: function () { gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); },
    draw: function (b, o) {
      gl.bindBuffer(gl.ARRAY_BUFFER, b.vb); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b.ib);
      gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, 24, 0); gl.vertexAttribPointer(aN, 3, gl.FLOAT, false, 24, 12);
      gl.uniformMatrix3fv(U.uR, false, o.R); gl.uniform1f(U.uS, o.S); gl.uniform1f(U.uO, o.O || 0); gl.uniform3f(U.uOff, o.off[0], o.off[1], o.off[2]);
      gl.uniform3f(U.uL, o.L[0], o.L[1], o.L[2]); gl.uniform1f(U.uT, o.T || 0); gl.uniform1f(U.uPr, o.Pr || 0);
      gl.uniform3f(U.uAlb, o.alb[0], o.alb[1], o.alb[2]); gl.uniform1f(U.uMet, o.met == null ? 1 : o.met); gl.uniform1f(U.uGray, o.gray || 0);
      gl.uniform1f(U.uRim, o.rim == null ? 0.35 : o.rim); gl.uniform1f(U.uReed, o.reed || 0); gl.uniform1f(U.uObsBack, o.obsBack || 0);
      gl.drawElements(gl.TRIANGLES, b.n, gl.UNSIGNED_SHORT, 0);
    }
  };
}
function mat(ry, rx) { var cy = Math.cos(ry), sy = Math.sin(ry), cp = Math.cos(rx), sp = Math.sin(rx); return [cy, sp * sy, -cp * sy, 0, cp, sp, sy, -sp * cy, cp * cy]; }
function earclip(P) {
  var n = P.length, V = [], out = [], i, g = 0; for (i = 0; i < n; i++) V.push(i);
  function ar(a, b, c) { return (P[b][0] - P[a][0]) * (P[c][1] - P[a][1]) - (P[b][1] - P[a][1]) * (P[c][0] - P[a][0]); }
  function inT(q, a, b, c) { return ar(a, b, q) > 1e-10 && ar(b, c, q) > 1e-10 && ar(c, a, q) > 1e-10; }
  while (V.length > 3 && g++ < n * 4) {
    var found = false;
    for (i = 0; i < V.length; i++) {
      var a = V[(i + V.length - 1) % V.length], b = V[i], c = V[(i + 1) % V.length], A = ar(a, b, c);
      if (Math.abs(A) < 1e-12) { V.splice(i, 1); found = true; break; }
      if (A < 0) continue;
      var ok = true; for (var k = 0; k < V.length; k++) { var q = V[k]; if (q === a || q === b || q === c) continue; if (inT(q, a, b, c)) { ok = false; break; } }
      if (ok) { out.push(a, b, c); V.splice(i, 1); found = true; break; }
    }
    if (!found) break;
  }
  if (V.length === 3) out.push(V[0], V[1], V[2]); return out;
}
function mesh(P, H, b, S) {
  var n = P.length, nx = [], ny = [], mi = [], en = [], i, k, V = [], I = [];
  for (i = 0; i < n; i++) { var p0 = P[i], p1 = P[(i + 1) % n], dx = p1[0] - p0[0], dy = p1[1] - p0[1], l = Math.sqrt(dx * dx + dy * dy) || 1; en.push([dy / l, -dx / l]); }
  for (i = 0; i < n; i++) { var e0 = en[(i + n - 1) % n], e1 = en[i], bx = e0[0] + e1[0], by = e0[1] + e1[1], bl = Math.sqrt(bx * bx + by * by) || 1; bx /= bl; by /= bl; nx.push(bx); ny.push(by); mi.push(1 / Math.max(0.4, bx * e1[0] + by * e1[1])); }
  function ring(sd, off, z, cz, cn) { var base = V.length / 6; for (var q = 0; q < n; q++) { var d = off * mi[q]; V.push(P[q][0] - nx[q] * d, P[q][1] - ny[q] * d, sd * z, nx[q] * cn, ny[q] * cn, sd * cz); } return base; }
  function strip(a, c) { for (var q = 0; q < n; q++) { var j = (q + 1) % n; I.push(a + q, a + j, c + q, a + j, c + j, c + q); } }
  var fr = [], bk = [];
  for (k = 0; k <= S; k++) { var th = k / S * Math.PI / 2, cs = Math.cos(th), sn = Math.sin(th); fr.push(ring(1, b * (1 - cs), H - b + b * sn, sn, cs)); if (k) strip(fr[k - 1], fr[k]); }
  for (k = 0; k <= S; k++) { var t2 = k / S * Math.PI / 2, c2 = Math.cos(t2), s2 = Math.sin(t2); bk.push(ring(-1, b * (1 - c2), H - b + b * s2, s2, c2)); if (k) strip(bk[k - 1], bk[k]); }
  strip(fr[0], bk[0]);
  var inner = []; for (i = 0; i < n; i++) { var dd = b * mi[i]; inner.push([P[i][0] - nx[i] * dd, P[i][1] - ny[i] * dd]); }
  var tri = earclip(P);
  [1, -1].forEach(function (sd) { var base = V.length / 6; for (var q = 0; q < n; q++) V.push(inner[q][0], inner[q][1], sd * H, 0, 0, sd); for (var t = 0; t < tri.length; t += 3) { if (sd > 0) I.push(base + tri[t], base + tri[t + 1], base + tri[t + 2]); else I.push(base + tri[t], base + tri[t + 2], base + tri[t + 1]); } });
  return { V: V, I: I };
}
function decode(s64, n) { var s = atob(s64), u = new Uint8Array(s.length), i; for (i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); var a = new Int16Array(u.buffer), Q = []; for (i = 0; i < n; i++) Q.push([a[i * 2] / 10000, a[i * 2 + 1] / 10000]); return Q; }
var LOGO = [decode("zP4oG0j+DRvD/fYaPP3yGrf84Bo2/LkatPuTGi/7ghqr+mcaLfo3Gqv5FRon+fwZpvjUGSX4rRmj94sZJfdYGaj2KBkr9vUYrvXDGDH1kRi39FcYOvQjGL3z8hdE87YXz/JyF1jyNRfh8fQWcPGrFv7wYxaI8CIWEfDiFZ/vmhUv71AVv+4FFU/uuhTh7WwUde0aFAntyhOd7HkTMewpE8br1hJc64MS9+oqEo/q0xEk6oIRu+ktEVjp0hD16HcQjOgiECnoxg/I52gPZOcODwLnsg6i5lMOQ+bzDeTllA2E5TUNJOXWDMDkfAxV5CoM7uPTC43jdQsu4xYLz+K2CnLiVAoY4vAJwOGKCWrhIgkO4b8Ir+BgCFDgAAjx36EHkd9CBzPf4Qba3nwGiN4RBjDeqwXS3UoFc93rBBPdjAS03CwEVdzNA/jbawOj2wIDUNuYAvnaMQKn2sYBUdpeAfTZ/QCV2Z0AONk8APDYy/8d2VT/mdkl/x/aIP+m2iD/Ldsg/7TbIP873CD/wdwg/0jdIP/P3SD/Vt4g/93eIP9k3yD/6t8g/3HgIP/44CD/f+Eg/wbiIP+N4iD/E+Mg/5rjIP8h5CD/qOQg/y/lIP+25SD/POYg/8PmIP9K5yD/0ecg/1joIP/f6CD/Zekg/+zpIP9z6iD/+uog/4HrIP8I7CD/juwg/xXtIP+c7SD/I+4g/6ruIP8u7zX/nu99/+3v6f8q8GIAZ/DaAKXwUgHp8MYBLfE6AnfxqwLI8RcDH/J+A3Hy6QPG8lIEG/O6BG7zJQXJ84gFMPTfBZr0MQYC9YgGbPXaBtb1LgdB9oAHt/bAByz3BAid904IEPiUCIj40AgG+QIJgvk2Cfz5bwl5+qIJ+frNCXn79gn9+xMKgfwtCgL9VQqE/XgKCv6ECpD+iwoU/6cKmf+6CiAAvQqnAL0KLgG9CrUBvQo7Ar0KwgK9CkkDvQrQA70KVwS9Ct4EvQpkBb0K6wW9CnIGvQr5Br0KgAe9CgcIvQqNCL0KFAm9CpsJvQoiCr0KqQq9CjALvQq2C70KPQy9CsQMvQpLDb0K0g29ClkOvQrfDr0KZg+9Cu0PvQp0EL0K+xC9CoIRvQoIEr0KjxK9ChYTvQqdE70KJBS9CqsUvQoxFb0KuBW9Cj8WvQrGFr0KTRe9CtQXvQpaGL0K4Ri9CmgZvQrvGb0Kdhq9Cv0avQqDG70KChy9CpEcvQoYHb0Knx29CiYevQqsHr0KMx++Crgf1AonIBwLICCZC8ofAAxrH2AMDh/CDLgeKQ1mHpQNCx74DawdWA5NHbcO7RwWD44cdg8vHNUPzxs0EG0bkRAJG+sQoxpDETsamRHYGfQRdBlPEgsZoxKiGPgSPRhSE9UXpxNpF/gT/hZJFI8WlhQfFuEUrhUrFT4VdhXOFMEVXRQKFugTThZ1E5QWARPZFooSGBcVEloXnxGbFyYR1xetEBIYMBBHGLYPgBg7D7UYvQ7mGEAOGhnCDUoZRg19GcUMpBlEDM0Zxgv9GUILExq9CikaPwpZGr0JfBo3CYsatQisGjQI1RqwB+8aKgf1GqQGBBsgBiEbmgUtGxQFPRuRBFobCgRjG4QDZBv9AmQbdgJkG+8BZBtoAWQb4QBkG1sAZBvU/10bUP9BGw==", 310), decode("hNoz+tLaxvkw22b5kNsG+fDbqPhT3Ez4uNzy9x/dm/eG3UT36N3o9k3ejva43jz2H9/l9YDfh/Xi3yv1S+DW9LXggvQX4Sb0eOHI89/hcPNJ4h7zr+LF8g/jZ/Jv4wjy0eOr8TrkV/Gl5ATxDOWt8HflW/Dg5QbwSOaw77PmXu8Z5wbvf+et7urnW+5V6Aruwui57S3paO2a6RftBerG7HHqdezd6iTsSuvV67rriesq7D7rnOz36hHts+qE7Wzq+e0p6nDu6unk7qXpWO9f6c/vIelI8OXowfCp6DnxbOiy8TDoK/L056fyvucl847nn/NW5xv0IOed9PzmHPXP5pv1oeYd9oDmnvZX5h/3Meai9xHmI/jo5aX4w+Uq+azlrPmK5S36YuWx+kjlOPtA5bz7JuU//Ablwvzm5Ej91uTP/dTkVv7U5Nz+0eRh/7vk5v+h5GwAnOTzAJzkegGc5AECnOSIAp/kDQOy5JEDzuQYBNTknwTU5CYF1eSsBd7kMAb85LUGE+U4BzDlvQdE5UMIWOXECH/lRQml5coJvOVNCt3lzQoG5lELI+bTC0bmTgx95s8MpeZNDdXmzQ0A504OJufJDlznRA+U58IPxOc9EPvnthA36C8Rc+ioEbDoHxLu6JMSM+kHE3npfhO46fMT+ullFETq1RSO6kkV1Oq9FRjrLhZi654WresPF/frfhdD7OkXlexRGOvsvRg77S0Zh+2aGdftARou7msage7UGtbuORsw76Ebhe8MHNjvcxwv8NwchPBBHd3wph028Q0ejvF1HuPx2B4/8jkfnfKeH/fy/x9U818gs/O+IBL0HiFx9IIhzPTtIR71VCJ19bYi0vUVIzH2dSOR9tQj8PYzJFD3kySv9/IkDvhSJW74sSXN+BAmLflwJoz5zCbv+RAnYfrmJtb6ZCb0+t0l9vpWJfb60CT2+kkk9vrCI/b6OyP2+rQi9votIvb6piH2+h8h9vqYIPb6ESD2+oof9voDH/b6fR72+vYd9vpvHfb66Bz2+mEc9vraG/b6Uxv2+swa9vpFGvb6vhn2+jcZ9vqwGPb6Khj2+qMX9vocF/b6lRb2+g4W9vqHFfb6ABX2+nkU9vryE/b6axP2+uQS9vpdEvb61hH2+lAR9vrJEPb6QhD2+rsP9vo0D/b6rQ72+iYO9vqfDfb6GA32+pEM9voKDPb6gwv2+v0K9vp2Cvb67wn2+mgJ9vrhCPb6Wgj2+tMH9vpMB/b6xQb2+j4G9vq3Bfb6MAX2+qoE9vojBPb6nAP2+hUD9vqOAvb6BwL2+oAB9vr5APb6cgD2+uv/9vpk//b63f72+lb+9vrQ/fb6Sf32+sL89vo7/Pb6tPv2+i379vqm+vb6H/r2+pj59voR+fb6ivj2+gP49vp99/b69vb2+m/29vro9fb6YfX2+tr09vpT9Pb6zPP2+kXz9vq+8vb6N/L2+rDx9voq8fb6o/D2+hzw9vqV7/b6Du/2+ofu9voA7vb6ee32+vLs9vpr7Pb65Ov2+l3r9vrW6vb6UOr2+snp9vpC6fb6u+j2+jTo9vqt5/b6Juf2+p/m9voY5vb6keX2+grl9vqD5Pb6/eP2+nbj9vrv4vb6aOL2+uHh9vpa4fb60+D2+kzg9vrF3/b6Pt/2+rfe9vow3vb6qd32+iPd9vqc3Pb6Fdz2+o7b9voH2+z6kdqx+g==", 319)];

/* ---------- interactive 2-piece Titanium Silver + Cobalt hero emblem ---------- */
var K = { rotY: 2.5, rotX: 0, vY: 0, vX: 0, bY: 2.5, bX: 0, bvY: 0, bvX: 0, down: false, moved: 0, lx: 0, ly: 0, lt: 0, sc: 0.78, sv: 0, pr: 0, ex: 0, ev: 0, L: [-0.5, 0.6, 0.8] };
var heroStarted = false;
function hero() {
  if (heroStarted) return;
  var cv = $("#gl"), g = null;
  if (!cv) return;
  heroStarted = true;
  try { g = gfx(cv, { alpha: true, antialias: true, premultipliedAlpha: true }); if (!g) throw 0; } catch (e) { return flat(cv); }
  var B = LOGO.map(function (Pq) { return g.mesh(mesh(Pq, 0.11, 0.013, 5)); });
  var t0 = performance.now(), last = t0, running = false;
  function kick() { if (!running && !$("#hero-wrap").hidden) { running = true; last = performance.now(); requestAnimationFrame(frame); } }
  function frame(now) {
    if ($("#hero-wrap").hidden) { running = false; return; }
    var t = (now - t0) / 1000, dt = Math.min((now - last) / 1000, 0.05); last = now;
    g.resize(Math.round(cv.clientWidth * Math.min(window.devicePixelRatio || 1, 2)));
    if (!K.down) {
      var restY = Math.round(K.rotY / TAU) * TAU + (RM ? 0 : Math.sin(t * 0.5) * 0.24), restX = RM ? 0 : Math.sin(t * 0.4) * 0.06;
      K.vY += ((restY - K.rotY) * 6 - K.vY * 2.2) * dt; K.vX += ((restX - K.rotX) * 6 - K.vX * 2.2) * dt; K.rotY += K.vY * dt; K.rotX = clamp(K.rotX + K.vX * dt, -1.2, 1.2);
    }
    K.bvY += ((K.rotY - K.bY) * 140 - K.bvY * 13) * dt; K.bY += K.bvY * dt; K.bvX += ((K.rotX - K.bX) * 140 - K.bvX * 13) * dt; K.bX += K.bvX * dt;
    K.sv += (((K.down ? 0.94 : 1) - K.sc) * 90 - K.sv * 9) * dt; K.sc += K.sv * dt; K.pr += ((K.down ? 1 : 0) - K.pr) * Math.min(1, dt * 10);
    K.ev += (((K.down ? 0.45 : 0) - K.ex) * 70 - K.ev * 8) * dt; K.ex += K.ev * dt;
    var r = cv.getBoundingClientRect(), near = (now - ptr.t) < 1500;
    var tl = near ? [clamp((ptr.x / dpr - (r.left + r.width / 2)) / (r.width * 0.8), -1.6, 1.6), clamp(-(ptr.y / dpr - (r.top + r.height / 2)) / (r.height * 0.8), -1.6, 1.6)] : [-0.5 + Math.cos(t * 0.5) * 0.3, 0.6 + Math.sin(t * 0.4) * 0.2];
    K.L[0] += (tl[0] - K.L[0]) * Math.min(1, dt * 6); K.L[1] += (tl[1] - K.L[1]) * Math.min(1, dt * 6);
    g.clear();
    [0, 1].forEach(function (k) {
      var up = k === 0 ? 1 : -1, fl = RM ? 0 : Math.sin(t * 1.1 + k);
      g.draw(B[k], {
        R: k === 0 ? mat(K.rotY, K.rotX) : mat(K.bY, K.bX),
        S: K.sc,
        O: RM ? 0 : fl * 0.01,
        off: [0, up * 0.055 * K.ex, up * (0.01 * fl + 0.085 * K.ex)],
        L: K.L, T: t, Pr: K.pr,
        alb: k === 0 ? [0.91, 0.93, 0.96] : [0.14, 0.46, 0.90],
        met: 0.88, gray: 0, rim: k === 1 ? 0.54 : 0.34, reed: 0, obsBack: 1
      });
    });
    var calm = !K.down && Math.abs(K.vY) + Math.abs(K.vX) + Math.abs(K.sv) + Math.abs(K.ev) + Math.abs(K.bvY) < 0.08 && Math.abs(K.sc - 1) < 0.01 && Math.abs(K.ex) < 0.01 && t > 2.5;
    if (!RM || !calm) requestAnimationFrame(frame); else running = false;
  }
  cv.addEventListener("pointerdown", function (e) { K.down = true; K.moved = 0; K.vY = K.vX = 0; K.lx = e.clientX; K.ly = e.clientY; K.lt = performance.now(); pointer(e);
    try { cv.setPointerCapture(e.pointerId); } catch (x) {} post("web_app_setup_swipe_behavior", { allow_vertical_swipe: false }); hap(); kick(); });
  cv.addEventListener("pointermove", function (e) { if (!K.down) return; var now = performance.now(), dt = Math.max(1, now - K.lt) / 1000, dx = e.clientX - K.lx, dy = e.clientY - K.ly;
    K.rotY += dx * 0.011; K.rotX = clamp(K.rotX + dy * 0.009, -1.2, 1.2); K.vY = K.vY * 0.55 + (dx * 0.011 / dt) * 0.45; K.vX = K.vX * 0.55 + (dy * 0.009 / dt) * 0.45;
    K.moved += Math.abs(dx) + Math.abs(dy); K.lx = e.clientX; K.ly = e.clientY; K.lt = now; });
  function end() { if (!K.down) return; K.down = false; post("web_app_setup_swipe_behavior", { allow_vertical_swipe: true });
    if (performance.now() - K.lt > 120) { K.vY *= 0.2; K.vX *= 0.2; } if (K.moved < 8) { K.sv = -2.0; K.vY += 5.5; K.ev = 3.2; } hap(); kick(); }
  cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
  addEventListener("pointermove", kick, { passive: true }); addEventListener("resize", kick); kick();
}
function flat(cv) {
  var n = 512; cv.width = cv.height = n; var x = cv.getContext("2d"), g = x.createLinearGradient(0, 0, n, n); g.addColorStop(0, "#E2E6EE"); g.addColorStop(1, "#0071E3"); x.fillStyle = g;
  LOGO.forEach(function (Pq) { x.beginPath(); Pq.forEach(function (p, i) { var X = (p[0] * 0.43 + 0.5) * n, Y = (0.5 - p[1] * 0.43) * n; if (i) x.lineTo(X, Y); else x.moveTo(X, Y); }); x.closePath(); x.fill(); });
}

/* ---------- 6 Titanium-Cobalt cast-metal medals (synced cleanly with Android MedalGraphics.kt) ---------- */
function xf(Pq, s, dx, dy) { return Pq.map(function (p) { return [p[0] * s + (dx || 0), p[1] * s + (dy || 0)]; }); }
function revX(Pq) { return Pq.map(function (p) { return [-p[0], p[1]]; }).reverse(); }
function circ(r, cx, cy) { var Q = []; for (var i = 0; i < 64; i++) { var a = i / 64 * TAU; Q.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } return Q; }
function rnd(Pq, rad) {
  var Q = [], n = Pq.length;
  for (var i = 0; i < n; i++) {
    var a = Pq[(i + n - 1) % n], b = Pq[i], c = Pq[(i + 1) % n], l1 = Math.hypot(a[0] - b[0], a[1] - b[1]), l2 = Math.hypot(c[0] - b[0], c[1] - b[1]), r = Array.isArray(rad) ? rad[i] : rad;
    var t1 = Math.min(r, l1 * 0.45), t2 = Math.min(r, l2 * 0.45), p1 = [b[0] + (a[0] - b[0]) / l1 * t1, b[1] + (a[1] - b[1]) / l1 * t1], p2 = [b[0] + (c[0] - b[0]) / l2 * t2, b[1] + (c[1] - b[1]) / l2 * t2];
    for (var k = 0; k <= 6; k++) { var u = k / 6, w = 1 - u; Q.push([w * w * p1[0] + 2 * w * u * b[0] + u * u * p2[0], w * w * p1[1] + 2 * w * u * b[1] + u * u * p2[1]]); }
  }
  return Q;
}
function polyStar(R, r) { var Q = []; for (var i = 0; i < 10; i++) { var a = Math.PI / 2 + i / 10 * TAU, rr = i % 2 ? r : R; Q.push([Math.cos(a) * rr, Math.sin(a) * rr]); } return rnd(Q, 0.07); }
var SHAPES = {
  disc: function () { return circ(1, 0, 0); },
  hex: function () { var Q = []; for (var i = 0; i < 6; i++) { var a = Math.PI / 2 + i / 6 * TAU; Q.push([Math.cos(a) * 1.03, Math.sin(a) * 1.03]); } return rnd(Q, 0.18); },
  banner: function () { return rnd([[-0.88, 1.02], [-0.88, -0.96], [0, -0.48], [0.88, -0.96], [0.88, 1.02]], [0.18, 0.09, 0.07, 0.09, 0.18]); },
  star: function () { return polyStar(1.12, 0.62); }
};
var PLAT = [0.91, 0.93, 0.96], TITAN = [0.58, 0.62, 0.69], COBALT = [0.12, 0.45, 0.88], GRAPH = [0.09, 0.10, 0.13];
var MD = {
  member: {
    name: "عضو کاسپیر", code: "سری یکم", shape: "disc", rim: PLAT, plate: GRAPH, emb: [0.95, 0.97, 1.0],
    inlays: [{ P: circ(0.68, 0, 0), c: COBALT, met: 0.78 }, { P: circ(0.54, 0, 0), c: GRAPH, met: 0.12 }],
    emblem: [0.36, 0, 0],
    story: "هویت شما در برنامه کاسپیر ثبت شد و این نشان اولیه به نام شما ضرب شده است."
  },
  pioneer: {
    name: "پیش‌گام", code: "نخستین صد نفر", shape: "hex", rim: [0.84, 0.87, 0.92], plate: [0.08, 0.10, 0.14], emb: PLAT,
    inlays: [{ P: circ(0.64, 0, 0), c: TITAN, met: 0.76 }, { P: circ(0.50, 0, 0), c: GRAPH, met: 0.1 }],
    emblem: [0.34, 0, 0],
    story: "شما جزو ۱۰۰ پرونده نخست ثبت‌شده در کاسپیر هستید؛ نشانی ماندگار برای آغازگران."
  },
  explorer: {
    name: "کاشف", code: "کلید دعوت", shape: "banner", rim: [0.76, 0.80, 0.86], plate: [0.09, 0.10, 0.13], emb: [0.96, 0.98, 1.0],
    inlays: [{ P: circ(0.50, 0, 0.10), c: COBALT, met: 0.82 }, { P: circ(0.38, 0, 0.10), c: GRAPH, met: 0.1 }],
    emblem: [0.34, 0, -0.06],
    story: "رمز دعوت اختصاصی خود را گشودید و دسترسی دعوت از همراهان فعال شد."
  },
  companion: {
    name: "هم‌مسیر", code: "همراه یکم", shape: "banner", rim: [0.80, 0.83, 0.88], plate: [0.09, 0.10, 0.12], emb: PLAT,
    inlays: [{ P: circ(0.50, 0, 0.10), c: [0.82, 0.24, 0.22], met: 0.68 }, { P: circ(0.38, 0, 0.10), c: GRAPH, met: 0.1 }],
    emblem: [0.34, 0, -0.06],
    story: "نخستین همراه با پیوند شما وارد مسیر گزینش شد و اعتبار حلقه شما شکل گرفت."
  },
  bright: {
    name: "شاخص", code: "رده پنجم", shape: "hex", rim: TITAN, plate: [0.07, 0.11, 0.09], emb: PLAT,
    inlays: [{ P: polyStar(0.68, 0.38), c: [0.22, 0.68, 0.42], met: 0.72 }],
    emblem: [0.30, 0, 0],
    story: "پنج عضو تاییدشده با دعوت شما وارد شبکه شدند و اعتبار پرونده شما تثبیت شد."
  },
  star: {
    name: "ستاره", code: "نشان دهم", shape: "star", rim: COBALT, plate: [0.08, 0.10, 0.15], emb: [0.96, 0.98, 1.0],
    inlays: [{ P: polyStar(0.66, 0.36), c: PLAT, met: 0.86 }],
    emblem: [0.30, 0, 0],
    story: "ده عضو تاییدشده از مسیر شما پیوستند؛ عالی‌ترین نشان فلزی برنامه کاسپیر."
  }
};
var MORDER = ["member", "pioneer", "explorer", "companion", "bright", "star"], MG = null, MB = {};
function medalLayers(id) {
  var d = MD[id], S = SHAPES[d.shape](), L = [];
  L.push({ P: S, z: 0, h: 0.095, b: 0.032, alb: d.rim, met: 0.92, rim: 0.38, reed: 1 });
  L.push({ P: xf(S, 0.84), z: 0.075, h: 0.03, b: 0.016, alb: d.plate, met: 0.08, rim: 0.16, reed: 0 });
  d.inlays.forEach(function (n) { L.push({ P: n.P, z: 0.096, h: 0.02, b: 0.012, alb: n.c, met: n.met, rim: 0.24, reed: 0 }); });
  var e = d.emblem;
  LOGO.forEach(function (Pq) {
    L.push({ P: xf(Pq, e[0], e[1], e[2]), z: 0.118, h: 0.028, b: 0.01, alb: d.emb, met: 0.96, rim: 0.32, reed: 0 });
    L.push({ P: revX(xf(Pq, e[0] * 0.82, e[1], e[2])), z: -0.105, h: 0.022, b: 0.008, alb: d.rim, met: 0.78, rim: 0.26, reed: 0 });
  });
  L.push({ P: xf(S, 0.84), z: -0.075, h: 0.028, b: 0.015, alb: GRAPH, met: 0.12, rim: 0.20, reed: 0 });
  return L;
}
function medalGfx() {
  if (MG === null) { try { var oc = document.createElement("canvas"); oc.width = oc.height = 224; MG = gfx(oc, { alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false }) || false; } catch (e) { MG = false; } }
  return MG;
}
function drawMedal(id, ry, rx, locked, L, px, t) {
  var g = medalGfx(); if (!g) return false;
  if (!MB[id]) MB[id] = medalLayers(id).map(function (l) { return { l: l, b: g.mesh(mesh(l.P, l.h, l.b, 3)) }; });
  g.resize(px); g.clear(); var R = mat(ry, rx);
  MB[id].forEach(function (m) {
    var alb = locked ? [m.l.alb[0] * 0.44 + 0.08, m.l.alb[1] * 0.44 + 0.09, m.l.alb[2] * 0.44 + 0.11] : m.l.alb;
    g.draw(m.b, { R: R, S: 0.94, off: [0, 0, m.l.z], L: L, T: t || 0, alb: alb, met: locked ? m.l.met * 0.35 : m.l.met, gray: locked ? 0.92 : 0, rim: locked ? 0.1 : m.l.rim, reed: m.l.reed, obsBack: 0 });
  });
  return true;
}
function paintTile(cv, id, locked) {
  var px = Math.round(92 * Math.min(window.devicePixelRatio || 1, 2)); cv.width = cv.height = px;
  if (drawMedal(id, -0.26, 0.12, locked, [-0.5, 0.65, 0.8], px, 0)) cv.getContext("2d").drawImage(MG.cv, 0, 0, px, px);
}
var SH = { id: null, ry: -1.2, rx: 0, vy: 0, vx: 0, down: false, lx: 0, ly: 0, lt: 0, L: [-0.5, 0.65, 0.8], run: false, locked: false };
function openSheet(id, locked, hint) {
  var sheet = $("#sheet"), cv = $("#mc"), x = cv.getContext("2d");
  SH.id = id; SH.locked = locked; SH.ry = -1.4; SH.rx = 0; SH.vy = 0; SH.vx = 0;
  $("#mn").textContent = MD[id].name;
  $("#med").textContent = MD[id].code;
  var st = $("#mst");
  st.textContent = locked ? "قفل" : "نشان فعال";
  st.className = "pill" + (locked ? "" : " ok");
  $("#md").textContent = locked ? "شرط دریافت: " + hint : MD[id].story;
  sheet.hidden = false; hap();
  var px = Math.round(232 * Math.min(window.devicePixelRatio || 1, 2)); cv.width = cv.height = px;
  var t0 = performance.now(), last = t0; SH.run = true;
  function frame(now) {
    if (!SH.run) return; var t = (now - t0) / 1000, dt = Math.min((now - last) / 1000, 0.05); last = now;
    if (!SH.down) { var rest = Math.round(SH.ry / TAU) * TAU + (RM ? 0 : Math.sin(t * 0.6) * 0.25); SH.vy += ((rest - SH.ry) * 7 - SH.vy * 2.4) * dt; SH.vx += ((RM ? 0 : Math.sin(t * 0.5) * 0.08) - SH.rx) * 7 * dt - SH.vx * 2.4 * dt; SH.ry += SH.vy * dt; SH.rx = clamp(SH.rx + SH.vx * dt, -1.1, 1.1); }
    var r = cv.getBoundingClientRect(), near = (now - ptr.t) < 1500;
    var tl = near ? [clamp((ptr.x / dpr - (r.left + r.width / 2)) / (r.width * 0.8), -1.6, 1.6), clamp(-(ptr.y / dpr - (r.top + r.height / 2)) / (r.height * 0.8), -1.6, 1.6)] : [-0.5 + Math.cos(t * 0.6) * 0.3, 0.65];
    SH.L[0] += (tl[0] - SH.L[0]) * Math.min(1, dt * 6); SH.L[1] += (tl[1] - SH.L[1]) * Math.min(1, dt * 6);
    if (drawMedal(id, SH.ry, SH.rx, locked, SH.L, px, t)) { x.clearRect(0, 0, px, px); x.drawImage(MG.cv, 0, 0, px, px); }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
function closeSheet() { SH.run = false; $("#sheet").hidden = true; }
(function () {
  var cv = $("#mc");
  cv.addEventListener("pointerdown", function (e) { SH.down = true; SH.vy = SH.vx = 0; SH.lx = e.clientX; SH.ly = e.clientY; SH.lt = performance.now(); pointer(e); try { cv.setPointerCapture(e.pointerId); } catch (x) {} hap(); });
  cv.addEventListener("pointermove", function (e) { if (!SH.down) return; var now = performance.now(), dt = Math.max(1, now - SH.lt) / 1000, dx = e.clientX - SH.lx, dy = e.clientY - SH.ly;
    SH.ry += dx * 0.012; SH.rx = clamp(SH.rx + dy * 0.01, -1.1, 1.1); SH.vy = SH.vy * 0.55 + (dx * 0.012 / dt) * 0.45; SH.vx = SH.vx * 0.55 + (dy * 0.01 / dt) * 0.45; SH.lx = e.clientX; SH.ly = e.clientY; SH.lt = now; });
  function up() { if (!SH.down) return; SH.down = false; if (performance.now() - SH.lt > 120) { SH.vy *= 0.2; SH.vx *= 0.2; } hap(); }
  cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
  $("#mx").onclick = closeSheet; $("#sheet").addEventListener("pointerdown", function (e) { if (e.target === this) closeSheet(); });
})();

/* ---------- helpers ---------- */
function copy(txt) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(txt);
  return new Promise(function (ok, no) { var a = E("textarea"); a.value = txt; a.style.cssText = "position:fixed;opacity:0"; document.body.appendChild(a); a.select(); try { document.execCommand("copy") ? ok() : no(); } catch (e) { no(); } a.remove(); });
}
function head(ui, h, sub, nameEl) {
  var t = E("h1", "in"); if (nameEl) { t.appendChild(nameEl); t.appendChild(document.createTextNode("، ")); } t.appendChild(document.createTextNode(h)); ui.appendChild(t);
  var s = E("p", "sub in", sub); s.style.animationDelay = ".06s"; ui.appendChild(s);
}
function btn(txt, cls, fn) { var b = E("button", cls || "", txt); b.onclick = fn; return b; }
function bar(p) { var b = E("div", "bar"), i = E("i"); i.style.width = Math.max(4, Math.min(100, p)) + "%"; b.appendChild(i); return b; }
function openSite(u) { var safe = safeHttps(u); if (!safe) return; hap(); if (window.TelegramWebviewProxy || window.parent !== window) post("web_app_open_link", { url: safe }); else window.open(safe, "_blank", "noopener,noreferrer"); }
function openTgChannel(u) {
  var safe = safeHttps(u); if (!safe) return; hap();
  var m = safe.match(/^https:\/\/t\.me\/(.+)$/);
  if (m && (window.TelegramWebviewProxy || window.parent !== window)) post("web_app_open_tg_link", { path_full: "/" + m[1] });
  else window.open(safe, "_blank", "noopener,noreferrer");
}
function share(link) { hap(); var p = "/share/url?url=" + encodeURIComponent(link) + "&text=" + encodeURIComponent("عضویت من در برنامه کاسپیر ثبت شد؛ از این نشانی مستقیم می‌توانید مسیر گزینش را آغاز کنید:");
  if (window.TelegramWebviewProxy || window.parent !== window) post("web_app_open_tg_link", { path_full: p }); else window.open("https://t.me" + p, "_blank", "noopener,noreferrer"); }

function b64uStr(str) {
  try {
    var bytes = new TextEncoder().encode(String(str || ""));
    var bin = "", i;
    for (i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  } catch (e) { return ""; }
}
function apiJson(path, opts) {
  opts = opts || {};
  var d = initData();
  var h = { "Content-Type": "application/json" };
  var b64 = b64uStr(d);
  if (b64) h["X-Tg-InitData-B64"] = b64;
  var bodyObj = opts.body;
  if (bodyObj && typeof bodyObj === "object" && !bodyObj.initData && d) {
    var copyObj = {}, k;
    for (k in bodyObj) { if (Object.prototype.hasOwnProperty.call(bodyObj, k)) copyObj[k] = bodyObj[k]; }
    copyObj.initData = d;
    bodyObj = copyObj;
  }
  var fetchOpts = { method: opts.method || "GET", headers: h, body: bodyObj ? JSON.stringify(bodyObj) : undefined };
  if (opts.signal) fetchOpts.signal = opts.signal;
  return fetch(path, fetchOpts)
    .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || ("خطا " + r.status)); return j; }); });
}
function makeCheckHalo() {
  var wrap = E("div", "verify-halo");
  var ns = "http://www.w3.org/2000/svg";
  var svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  var p = document.createElementNS(ns, "path");
  p.setAttribute("d", "M5 13l4.2 4.2L19 7.4");
  svg.appendChild(p);
  wrap.appendChild(svg);
  return wrap;
}

var curData = null, curTab = "hub", wizStep = 0;
var wizDraft = { goal: "", motivation: "", commitment: "" };
var WIZ_META = [
  { key: "goal", title: "گام ۱ از ۳ · هدف دقیق شما", hint: "چه چیزی می‌خواهید با کاسپیر بسازید یا مدیریت کنید و اولین کاربرد واقعی آن برای شما چیست؟", ph: "مثال: برای هماهنگی کارهای فنی تیم و ثبت یادداشت‌های روزانه پروژه...", min: 16 },
  { key: "motivation", title: "گام ۲ از ۳ · انگیزه شخصی", hint: "چه مسئله، نیاز یا دغدغه‌ای باعث شده در این مقطع متقاضی پیوستن به کاسپیر باشید؟", ph: "انگیزه واقعی خود را با بیان روشن و بدون کلیشه بنویسید...", min: 18 },
  { key: "commitment", title: "گام ۳ از ۳ · تعهد مشارکت هفتگی", hint: "سهمیه پذیرش ۰ تا ۳ نفر در روز است. هفته‌ای چند ساعت مشارکت و چه بازخوردی ارائه می‌دهید؟", ph: "مثال: هفته‌ای ۴ ساعت تست نسخه اندروید و گزارش خطاها...", min: 14 }
];

function inviteCard(d) {
  var c = E("div", "glass-vessel in");
  var mh = E("div", "mhead");
  mh.appendChild(E("h3", "", "رمز دعوت اختصاصی"));
  mh.appendChild(E("span", "pill " + (d.invite && d.invite.revealed ? "ok" : "cobalt"), d.invite && d.invite.revealed ? "فعال" : "شناسه اختصاصی"));
  c.appendChild(mh);
  if (!d.invite || !d.invite.revealed) {
    c.appendChild(E("p", "", "با گشودن رمز اختصاصی، نشان «کاشف» فعال می‌شود و همراهانی که از مسیر شما می‌آیند امتیاز پرونده شما را بالا می‌برند."));
    var b = btn("گشودن رمز دعوت اختصاصی", "", function () {
      b.disabled = true;
      var dInit = initData(), hdr = { "Content-Type": "text/plain" }, b64 = b64uStr(dInit);
      if (b64) hdr["X-Tg-InitData-B64"] = b64;
      fetch("/api/invite", { method: "POST", headers: hdr, body: dInit })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) { if (x.ok) { hap("ok"); cacheSave(x.j); show(x.j); } else { b.disabled = false; if (x.j && x.j.channel_required) load(true); } }, function () { b.disabled = false; });
    });
    b.style.marginTop = "14px"; c.appendChild(b);
  } else {
    c.appendChild(E("div", "code", d.invite.code));
    c.appendChild(E("p", "", "هر عضو تاییدشده از مسیر شما به سطح نشان‌های بالاتر می‌افزاید."));
    if (d.invite.link) {
      c.appendChild(E("div", "link", d.invite.link));
      var bs = E("div", "btns");
      var cb = btn("کپی پیوند", "g", function () { copy(d.invite.code + "\n" + d.invite.link).then(function () { cb.textContent = "کپی شد ✓"; hap("ok"); setTimeout(function () { cb.textContent = "کپی پیوند"; }, 1800); }); });
      bs.appendChild(cb); bs.appendChild(btn("ارسال دعوت‌نامه", "", function () { share(d.invite.link); }));
      c.appendChild(bs);
    }
  }
  return c;
}

function medalsCard(d) {
  var mc = E("div", "gallery-sec in");
  mc.appendChild(E("div", "hairline"));
  var mh = E("div", "mhead"), got = (d.medals || []).filter(function (m) { return m.unlocked; }).length;
  mh.appendChild(E("h3", "", "کلکسیون نشان‌های فلزی"));
  mh.appendChild(E("span", "pill cobalt", fa(got) + " از " + fa(MORDER.length)));
  mc.appendChild(mh);
  mc.appendChild(E("p", "", got === 1 ? "نخستین نشان به نام شما ضرب شد؛ پنج نشان دیگر در مسیر شماست." : "برای بررسی سه‌بعدی، هر نشان را لمس کنید و بچرخانید."));
  var grid = E("div", "mgrid"), by = {}; (d.medals || []).forEach(function (m) { by[m.id] = m; });
  MORDER.forEach(function (id, idx) {
    var m = by[id] || { unlocked: false, hint: "" }, t = E("button", "mt" + (m.unlocked ? "" : " lock")), cv = E("canvas");
    t.appendChild(cv); t.appendChild(E("span", "", MD[id].name));
    t.onclick = function () { openSheet(id, !m.unlocked, m.hint); };
    grid.appendChild(t);
    setTimeout(function () { paintTile(cv, id, !m.unlocked); }, 60 + idx * 25);
  });
  mc.appendChild(grid);
  return mc;
}

function appInstallCard(appUrl) {
  var safe = safeHttps(appUrl);
  if (!safe) return null;
  var c = E("div", "glass-vessel accent in");
  var mh = E("div", "mhead");
  mh.appendChild(E("span", "eyebrow", "نسخه بومی اندروید"));
  mh.appendChild(E("span", "pill cobalt", "انتشار رسمی"));
  c.appendChild(mh);
  c.appendChild(E("h3", "", "اپلیکیشن اندروید کاسپیر"));
  c.appendChild(E("p", "", "دسترسی مستقیم به درگاه گزینش، کارپوشه اصلی، نشان‌های فلزی سه‌بعدی و رله ارتباطی بدون نیاز به باز کردن مداوم تلگرام."));
  var ab = btn("دریافت و نصب نسخه اندروید (APK)", "", function () { openSite(safe); });
  ab.style.marginTop = "14px"; c.appendChild(ab);
  return c;
}

// Learning platform (separate site) for members with access. Inside Telegram the signed launch data is handed over in the
// URL fragment (never sent to any server but ours: the fragment is not part of the HTTP request), so the platform signs in
// with the same Telegram identity; the platform re-checks access on its own server for every request.
function openPlatform(url) {
  var safe = safeHttps(url); if (!safe) return; hap();
  var init = initData();
  if (init && (window.TelegramWebviewProxy || window.parent !== window)) {
    location.href = safe.replace(/#.*$/, "") + "#tgWebAppData=" + encodeURIComponent(init) + "&tgWebAppVersion=7.0";
    return;
  }
  openSite(safe);
}
function platformCard(d) {
  if (!d || !d.platform_url || !safeHttps(d.platform_url)) return null;
  var c = E("div", "glass-vessel accent in");
  var mh = E("div", "mhead");
  mh.appendChild(E("span", "eyebrow", "پلتفرم یادگیری"));
  mh.appendChild(E("span", "pill ok", "ویژه اعضای پذیرفته‌شده"));
  c.appendChild(mh);
  c.appendChild(E("h3", "", "پلتفرم یادگیری کاسپیر"));
  c.appendChild(E("p", "", "تمرین تطبیقی، مشاور هوشمند (متنی و صوتی)، نشان‌ها و پرمیوم با ستارهٔ تلگرام."));
  var b = btn("ورود به پلتفرم یادگیری", "", function () { openPlatform(d.platform_url); });
  b.style.marginTop = "14px"; c.appendChild(b);
  return c;
}

function relayCard(d) {
  var rc = E("div", "glass-vessel in");
  var mh = E("div", "mhead");
  mh.appendChild(E("h3", "", "ارتباط مستقیم با تیم مدیریت"));
  mh.appendChild(E("span", "pill", "رله دوطرفه"));
  rc.appendChild(mh);
  var box = E("div", "chat-box");
  var curMsgs = subCacheRead("relay") || [];
  function renderMsgs(list) {
    box.textContent = "";
    if (!list || !list.length) {
      box.appendChild(E("small", "", "هنوز پیامی ثبت نشده است. اگر سوال یا مستندی دارید همین‌جا بفرستید."));
      return;
    }
    list.forEach(function (m) {
      var b = E("div", "chat-b " + (m.sender_role === "admin" ? "admin" : "member"));
      b.appendChild(document.createTextNode(m.body));
      b.appendChild(E("small", "", (m.sender_role === "admin" ? "مدیریت کاسپیر" : "شما") + " · " + new Date(m.created_at || Date.now()).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" })));
      box.appendChild(b);
    });
    box.scrollTop = box.scrollHeight;
  }
  if (curMsgs.length) renderMsgs(curMsgs);
  else box.appendChild(E("small", "", "در حال بارگذاری گفتگو..."));
  rc.appendChild(box);
  var inp = E("textarea"); inp.style.minHeight = "74px"; inp.placeholder = "پیام یا توضیح تکمیلی برای ادمین بنویسید...";
  rc.appendChild(inp);
  var errEl = E("div", "err-box"); errEl.hidden = true; rc.appendChild(errEl);
  function refresh() {
    apiJson("/api/workspace/relay").then(function (res) {
      curMsgs = Array.isArray(res.messages) ? res.messages : [];
      subCacheSave("relay", curMsgs);
      renderMsgs(curMsgs);
    }).catch(function () {
      if (!curMsgs.length) {
        box.textContent = "";
        box.appendChild(E("small", "", "عدم دسترسی موقت به تاریخچه رله."));
      }
    });
  }
  refresh();
  var sb = btn("ارسال پیام به تیم گزینش", "g", function () {
    var v = inp.value.trim(); errEl.hidden = true;
    if (!v) { errEl.textContent = "لطفاً متن پیام را بنویسید."; errEl.hidden = false; return; }
    var prevMsgs = curMsgs.slice();
    var optMsg = { id: "tmp-" + Date.now(), sender_role: "member", body: v, created_at: new Date().toISOString() };
    curMsgs = curMsgs.concat([optMsg]);
    renderMsgs(curMsgs);
    inp.value = "";
    sb.disabled = true;
    apiJson("/api/workspace/relay", { method: "POST", body: { body: v } }).then(function (res) {
      sb.disabled = false; hap("ok");
      if (res && res.message && res.message.id) {
        curMsgs = prevMsgs.concat([res.message]);
        subCacheSave("relay", curMsgs);
        renderMsgs(curMsgs);
      } else {
        refresh();
      }
    }).catch(function (e) {
      curMsgs = prevMsgs;
      renderMsgs(curMsgs);
      inp.value = v;
      sb.disabled = false; errEl.textContent = e.message || "خطا در ارسال"; errEl.hidden = false;
    });
  });
  sb.style.marginTop = "10px"; rc.appendChild(sb);
  return rc;
}

/* ---------- Policy & Terms Digital Signature Charter Gate ---------- */
function renderPolicyCharter(ui, d) {
  var c = E("div", "glass-vessel accent in");
  var mh = E("div", "mhead");
  mh.appendChild(E("span", "eyebrow", "منشور قوانین و خط مشی"));
  mh.appendChild(E("span", "pill cobalt", "نسخه " + (d.policy_required_version || "2026-11")));
  c.appendChild(mh);
  c.appendChild(E("h3", "", "تعهدنامه قوانین، مقررات و حریم خصوصی کاسپیر"));
  c.appendChild(E("p", "", "برای ادامه و فعال‌سازی تایید سرور روی حساب شما، مطالعه دقیق بندهای زیر و ثبت امضای دیجیتال الزامی است."));

  var cl = E("div", "policy-clauses");
  [
    "۱. امنیت و محرمانگی داده‌ها: تمام اطلاعات هویتی، یادداشت‌ها و شواهد شما به‌صورت امن نگهداری می‌شوند و به هیچ شخص ثالثی واگذار نخواهند شد.",
    "۲. صداقت و اصالت مدارک: تمام پاسخ‌ها، نمونه‌کارها و شواهد ارسالی باید واقعی و متعلق به شخص شما باشد؛ ارائه داده نادرست منجر به لغو دائم حساب می‌شود.",
    "۳. فرایند گزینش و ظرفیت محدود: پذیرش روزانه محدود به ۰ تا ۳ نفر است و تایید هویت روی سرور به معنی ورود خودکار به پرسش‌نامه پیش از دریافت دعوت‌نامه «شما انتخاب شدید» نیست.",
    "۴. حق پاک‌سازی و خروج فوری: در هر زمان می‌توانید با ارسال دستور /stop در ربات یا از بخش پرونده، تمام داده‌های خود را برای همیشه پاک کنید."
  ].forEach(function (txt) {
    cl.appendChild(E("div", "policy-clause", txt));
  });
  c.appendChild(cl);

  var agreeRow = E("label", "agree-row");
  var chk = E("input"); chk.type = "checkbox"; chk.checked = false;
  agreeRow.appendChild(chk);
  agreeRow.appendChild(document.createTextNode("تمام بندهای قوانین، مقررات و خط مشی حریم خصوصی کاسپیر را خوانده و می‌پذیرم."));
  c.appendChild(agreeRow);

  var sigInp = E("input"); sigInp.type = "text"; sigInp.maxLength = 80;
  sigInp.placeholder = "نام و نام خانوادگی خود را به عنوان امضای دیجیتال بنویسید...";
  sigInp.value = d.name || "";
  c.appendChild(sigInp);

  var errBox = E("div", "err-box"); errBox.hidden = true; c.appendChild(errBox);

  var b = btn("تایید و امضای منشور", "", function () {
    errBox.hidden = true;
    var sig = sigInp.value.replace(/\s+/g, " ").trim();
    if (!chk.checked) {
      errBox.textContent = "لطفاً ابتدا تیک موافقت با قوانین و مقررات را فعال کنید."; errBox.hidden = false; return;
    }
    if (sig.length < 2) {
      errBox.textContent = "لطفاً نام و نام خانوادگی معتبر خود را به عنوان امضای دیجیتال وارد کنید."; errBox.hidden = false; return;
    }
    b.disabled = true; b.textContent = "در حال ثبت امضا روی سرور...";
    apiJson("/api/policy/sign", { method: "POST", body: { agreed: true, signature: sig, initData: initData() } }).then(function (updated) {
      hap("ok"); cacheSave(updated); show(updated);
    }).catch(function (e) {
      b.disabled = false; b.textContent = "تایید و امضای منشور";
      errBox.textContent = e.message || "خطا در ثبت امضا"; errBox.hidden = false;
    });
  });
  b.style.marginTop = "12px";
  c.appendChild(b);
  ui.appendChild(c);
}

/* ---------- Verify-Only Confirmed Screen ---------- */
function renderVerifyOnlyView(ui, d) {
  var c = E("div", "glass-vessel accent in");
  c.style.textAlign = "center";
  c.appendChild(makeCheckHalo());
  var mh = E("div", "mhead");
  mh.style.justifyContent = "center";
  mh.appendChild(E("span", "pill ok", "هویت تاییدشده روی سرور"));
  c.appendChild(mh);
  c.appendChild(E("h3", "", "احراز هویت و منشور شما با موفقیت تایید شد"));
  c.appendChild(E("p", "", "در مرحله کنونی، سرور تک‌تک حساب‌ها را با دقت تایید و آماده نگه می‌دارد و پرسش‌نامه ارزیابی هنوز به‌صورت عمومی فعال نشده است. به‌محض انتخاب پرونده شما از سوی مدیریت، پیام رسمی «شما انتخاب شدید!» برای شما ارسال شده و پرسش‌نامه همین‌جا باز خواهد شد."));
  if (d.policy_signature) {
    var sigInfo = E("div", "callout");
    sigInfo.style.textAlign = "right";
    sigInfo.appendChild(E("small", "", "امضای دیجیتال ثبت‌شده"));
    sigInfo.appendChild(document.createTextNode(d.policy_signature + " · نسخه " + (d.policy_version || d.policy_required_version || "2026-11")));
    c.appendChild(sigInfo);
  }
  ui.appendChild(c);
}

function renderScreeningWizard(ui, d) {
  var st = d.screening_stage || "not_started";
  if (d.screening_answers) {
    if (!wizDraft.goal && d.screening_answers.goal) wizDraft.goal = d.screening_answers.goal;
    if (!wizDraft.motivation && d.screening_answers.motivation) wizDraft.motivation = d.screening_answers.motivation;
    if (!wizDraft.commitment && d.screening_answers.commitment) wizDraft.commitment = d.screening_answers.commitment;
  }
  var c = E("div", "glass-vessel accent in");
  var mh = E("div", "mhead");
  mh.appendChild(E("span", "eyebrow", "ارزیابی گزینش"));
  mh.appendChild(E("span", "pill cobalt", st === "needs_evidence" ? "نیازمند تکمیل" : "سهمیه روزانه ۰ تا ۳ نفر"));
  c.appendChild(mh);

  if (d.admin_note) {
    var note = E("div", "callout");
    note.appendChild(E("small", "", "یادداشت ادمین و درخواست بازنگری"));
    note.appendChild(document.createTextNode(d.admin_note));
    c.appendChild(note);
  }

  var stepRow = E("div", "steps");
  for (var i = 0; i < 3; i++) {
    stepRow.appendChild(E("div", "step-dot" + (i < wizStep ? " done" : i === wizStep ? " on" : "")));
  }
  c.appendChild(stepRow);

  var meta = WIZ_META[wizStep];
  c.appendChild(E("h3", "", meta.title));
  c.appendChild(E("p", "", meta.hint));
  var ta = E("textarea"); ta.style.marginTop = "12px"; ta.placeholder = meta.ph; ta.value = wizDraft[meta.key] || "";
  ta.oninput = function () { wizDraft[meta.key] = ta.value; cnt.textContent = fa(ta.value.trim().length) + " از حداقل " + fa(meta.min) + " نویسه"; };
  c.appendChild(ta);
  var cnt = E("small", "", fa(ta.value.trim().length) + " از حداقل " + fa(meta.min) + " نویسه");
  cnt.style.marginTop = "8px"; c.appendChild(cnt);

  var errBox = E("div", "err-box"); errBox.hidden = true; c.appendChild(errBox);

  var bs = E("div", "btns");
  if (wizStep > 0) {
    bs.appendChild(btn("مرحله قبل", "g", function () { wizDraft[meta.key] = ta.value; wizStep--; show(curData); }));
  }
  if (wizStep < 2) {
    bs.appendChild(btn("تایید و گام بعد", "", function () {
      var val = ta.value.replace(/\s+/g, " ").trim();
      if (val.length < meta.min) { errBox.textContent = "لطفاً حداقل " + fa(meta.min) + " نویسه توضیح دقیق بنویسید."; errBox.hidden = false; return; }
      wizDraft[meta.key] = val; wizStep++; hap(); show(curData);
    }));
  } else {
    var subBtn = btn("ارسال نهایی به موتور بررسی و ادمین", "", function () {
      var val = ta.value.replace(/\s+/g, " ").trim();
      if (val.length < meta.min) { errBox.textContent = "لطفاً تعهد هفتگی را با حداقل " + fa(meta.min) + " نویسه بنویسید."; errBox.hidden = false; return; }
      wizDraft[meta.key] = val; errBox.hidden = true; subBtn.disabled = true; subBtn.textContent = "در حال بررسی چندمرحله‌ای...";
      apiJson("/api/screening/submit", { method: "POST", body: wizDraft }).then(function (updated) {
        hap("ok"); wizStep = 0; cacheSave(updated); show(updated);
      }).catch(function (e) {
        subBtn.disabled = false; subBtn.textContent = "ارسال نهایی به موتور بررسی و ادمین";
        errBox.textContent = e.message || "خطا در ارسال فرم"; errBox.hidden = false;
      });
    });
    bs.appendChild(subBtn);
  }
  c.appendChild(bs);
  ui.appendChild(c);
}

function renderReviewStatus(ui, d) {
  var st = d.screening_stage;
  var c = E("div", "gallery-sec in");
  var mh = E("div", "mhead");
  mh.appendChild(E("span", "eyebrow", "وضعیت پرونده"));
  mh.appendChild(E("span", "pill " + (st === "admitted" ? "ok" : st === "rejected" ? "bad" : "cobalt"),
    st === "admitted" ? "پذیرفته‌شده" : st === "rejected" ? "منتخب این نوبت نشد" : "در حال تصمیم‌گیری ادمین"));
  c.appendChild(mh);

  c.appendChild(E("h3", "", st === "admitted"
    ? "پرونده شما پذیرفته شده است"
    : st === "rejected"
      ? "نتیجه بررسی این نوبت"
      : "پرونده از فیلتر اولیه عبور کرده است"));

  if (st === "ready_for_admin" || st === "under_review") {
    c.appendChild(E("p", "", "درخواست شما شامل هدف، انگیزه و برنامه مشارکت بررسی شده و نزد مدیریت است. روزانه بین ۰ تا ۳ نفر به نسخه اصلی راه می‌یابند."));
  } else if (st === "admitted") {
    c.appendChild(E("p", "", d.main_app_unlocked
      ? "دسترسی شما به فضای کار اصلی باز است."
      : "پرونده شما پذیرفته شده و به‌محض گشایش دسترسی ادمین وارد محیط اصلی می‌شوید."));
  } else {
    c.appendChild(E("p", "", d.admin_note || "در این نوبت با توجه به سهمیه محدود ۰ تا ۳ نفر در روز، امکان پذیرش فراهم نشد."));
  }

  var scores = E("div", "passport");
  var s1 = E("div", "pcol"), s2 = E("div", "pcol"), pd = E("div", "pdiv");
  s1.appendChild(E("small", "", "امتیاز کیفیت پاسخ‌ها")); s1.appendChild(E("div", "num", fa(d.signal_score)));
  s2.appendChild(E("small", "", "امتیاز ترکیبی پرونده")); s2.appendChild(E("div", "num cobalt", fa(d.total_score) + "/۱۰۰"));
  scores.appendChild(s1); scores.appendChild(pd); scores.appendChild(s2);
  c.appendChild(scores);

  if (d.ai_summary) {
    var sum = E("div", "callout");
    sum.appendChild(E("small", "", "خلاصه ارزیابی پرونده"));
    sum.appendChild(document.createTextNode(d.ai_summary));
    c.appendChild(sum);
  }
  ui.appendChild(c);
}

function renderMainWorkspace(ui, d) {
  $("#hero-wrap").hidden = true;
  $("#main-nav").hidden = false;
  $("#dock-scrim").hidden = false;
  $("#ed-badge").textContent = "محیط اصلی";
  $$("#main-nav button").forEach(function (b) { b.setAttribute("aria-current", b.getAttribute("data-tab") === curTab); });
  var nm = d.name ? E("bdi", "", d.name) : null;

  if (curTab === "hub") {
    head(ui, tehranGreeting() + "؛ فضای اصلی کاسپیر", "محیط یکپارچه کار، یادداشت‌های تحلیلی، نشان‌ها و ارتباط مستقیم شما آماده است.", nm);
    var ov = E("div", "gallery-sec in");
    var mh = E("div", "mhead"); mh.appendChild(E("span", "eyebrow", "هسته مرکزی")); mh.appendChild(E("span", "pill ok", "دسترسی فعال"));
    ov.appendChild(mh);
    ov.appendChild(E("h3", "", "پیشخوان کار"));
    ov.appendChild(E("p", "", "نسخه اصلی کاسپیر روی ساختار ماژولار طراحی شده است تا یادداشت‌ها، ابزار تحلیل و بخش‌های جدید پروژه پیوسته در دسترس باشند."));
    ui.appendChild(ov);

    var bento = E("div", "bento in");
    var t1 = E("button", "bento-tile warm");
    t1.appendChild(E("span", "eyebrow", "بخش ۱ · کارپوشه"));
    var b1 = E("div");
    b1.appendChild(E("b", "", "کارپوشه و تحلیل"));
    b1.appendChild(E("span", "", "ثبت یادداشت و ساختاردهی هوشمند"));
    t1.appendChild(b1);
    t1.onclick = function () { curTab = "studio"; hap(); show(curData); };

    var unlockedCount = (d.medals || []).filter(function (x) { return x.unlocked; }).length;
    var t2 = E("button", "bento-tile");
    t2.appendChild(E("span", "eyebrow", "بخش ۲ · نشان‌ها"));
    var b2 = E("div");
    b2.appendChild(E("b", "", "نشان‌ها و رله"));
    b2.appendChild(E("span", "", fa(unlockedCount) + " نشان · حلقه " + fa(d.referrals) + " نفر"));
    t2.appendChild(b2);
    t2.onclick = function () { curTab = "circle"; hap(); show(curData); };

    bento.appendChild(t1); bento.appendChild(t2);
    ui.appendChild(bento);

    var plat = platformCard(d); if (plat) ui.appendChild(plat);

    var apk = appInstallCard(d.app_url); if (apk) ui.appendChild(apk);
  } else if (curTab === "studio") {
    head(ui, "کارپوشه و تحلیلگر", "یادداشت‌های کلیدی خود را ساختاردهی، تحلیل و ذخیره کنید.", null);
    var sc = E("div", "glass-vessel accent in");
    var tInp = E("input"); tInp.type = "text"; tInp.placeholder = "عنوان یادداشت یا ایده...";
    var bInp = E("textarea"); bInp.style.marginTop = "10px"; bInp.placeholder = "شرح مسئله، ایده یا متن مورد نظر برای تحلیل ساختاری و ذخیره...";
    var outBox = E("div", "callout"); outBox.hidden = true;
    var err = E("div", "err-box"); err.hidden = true;
    var bs = E("div", "btns");
    var bAn = btn("تحلیل ساختاری / هوشمند", "g", function () {
      var txt = bInp.value.trim(); err.hidden = true;
      if (txt.length < 8) { err.textContent = "متن باید حداقل ۸ نویسه باشد."; err.hidden = false; return; }
      bAn.disabled = true; bAn.textContent = "در حال تحلیل...";
      apiJson("/api/workspace/analyze", { method: "POST", body: { text: txt } }).then(function (res) {
        bAn.disabled = false; bAn.textContent = "تحلیل ساختاری / هوشمند";
        outBox.textContent = ""; outBox.appendChild(E("small", "", res.mode === "gemini" ? "تحلیل هوشمند" : "جمع‌بندی ساختاری"));
        outBox.appendChild(document.createTextNode(res.analysis)); outBox.dataset.val = res.analysis; outBox.hidden = false; hap("ok");
      }).catch(function (e) { bAn.disabled = false; bAn.textContent = "تحلیل ساختاری / هوشمند"; err.textContent = e.message; err.hidden = false; });
    });
    var curNotes = subCacheRead("notes") || [];
    var nList = E("div");
    function renderNotesList(notes) {
      nList.textContent = "";
      if (!notes || !notes.length) { nList.appendChild(E("small", "", "هنوز یادداشتی ذخیره نشده است.")); return; }
      notes.forEach(function (n) {
        var it = E("div", "note-item");
        var rw = E("div", "mhead"); rw.appendChild(E("h4", "", n.title));
        var db = btn("حذف", "d", function () {
          var prevNotes = curNotes.slice();
          curNotes = curNotes.filter(function (x) { return String(x.id) !== String(n.id); });
          subCacheSave("notes", curNotes);
          renderNotesList(curNotes);
          if (String(n.id).indexOf("tmp-") === 0) return;
          apiJson("/api/workspace/notes/" + n.id, { method: "DELETE" }).then(function () {
            hap("ok");
          }).catch(function (e) {
            curNotes = prevNotes;
            subCacheSave("notes", curNotes);
            renderNotesList(curNotes);
            err.textContent = (e && e.message) || "حذف یادداشت ناموفق بود.";
            err.hidden = false;
          });
        });
        db.style.flex = "none"; db.style.minHeight = "32px"; db.style.padding = "2px 12px"; db.style.fontSize = "11.5px";
        rw.appendChild(db); it.appendChild(rw);
        it.appendChild(E("p", "", n.body));
        if (n.ai_analysis) { var ap = E("div", "callout"); ap.style.marginTop = "8px"; ap.appendChild(document.createTextNode(n.ai_analysis)); it.appendChild(ap); }
        nList.appendChild(it);
      });
    }
    function loadNotes() {
      apiJson("/api/workspace/notes").then(function (res) {
        curNotes = Array.isArray(res.notes) ? res.notes : [];
        subCacheSave("notes", curNotes);
        renderNotesList(curNotes);
      }).catch(function () {
        if (!curNotes.length) {
          nList.textContent = "";
          nList.appendChild(E("small", "", "خطا در بارگذاری یادداشت‌ها."));
        }
      });
    }
    var bSv = btn("ذخیره در کارپوشه", "", function () {
      var title = tInp.value.trim(), body = bInp.value.trim(); err.hidden = true;
      if (!title || !body) { err.textContent = "عنوان و متن یادداشت لازم است."; err.hidden = false; return; }
      var analysisVal = outBox.dataset.val || null;
      var prevNotes = curNotes.slice();
      var optNote = { id: "tmp-" + Date.now(), title: title, body: body, ai_analysis: analysisVal, created_at: new Date().toISOString() };
      curNotes = [optNote].concat(curNotes);
      renderNotesList(curNotes);
      tInp.value = ""; bInp.value = ""; outBox.hidden = true; outBox.dataset.val = "";
      bSv.disabled = true;
      apiJson("/api/workspace/notes", { method: "POST", body: { title: title, body: body, ai_analysis: analysisVal } }).then(function (res) {
        bSv.disabled = false; hap("ok");
        if (res && res.note) {
          curNotes = [res.note].concat(prevNotes);
          subCacheSave("notes", curNotes);
          renderNotesList(curNotes);
        } else {
          loadNotes();
        }
      }).catch(function (e) {
        bSv.disabled = false;
        curNotes = prevNotes;
        renderNotesList(curNotes);
        tInp.value = title; bInp.value = body;
        if (analysisVal) { outBox.dataset.val = analysisVal; outBox.hidden = false; }
        err.textContent = e.message; err.hidden = false;
      });
    });
    bs.appendChild(bAn); bs.appendChild(bSv);
    sc.appendChild(tInp); sc.appendChild(bInp); sc.appendChild(outBox); sc.appendChild(err); sc.appendChild(bs);
    ui.appendChild(sc);

    var nl = E("div", "gallery-sec in");
    nl.appendChild(E("div", "hairline"));
    nl.appendChild(E("h3", "", "بایگانی یادداشت‌های من"));
    if (curNotes.length) renderNotesList(curNotes);
    else nList.appendChild(E("small", "", "در حال دریافت..."));
    nl.appendChild(nList);
    ui.appendChild(nl);
    loadNotes();
  } else if (curTab === "circle") {
    head(ui, "ارتباط مستقیم و نشان‌ها", "مدال‌های کلکسیونی، رمز دعوت اختصاصی و پیام‌رسانی مستقیم با مدیریت.", null);
    ui.appendChild(medalsCard(d));
    ui.appendChild(inviteCard(d));
    ui.appendChild(relayCard(d));
  } else {
    head(ui, "پرونده و حساب کاربری", "خلاصه وضعیت گزینش، امتیازات پرونده و تنظیمات دسترسی.", null);
    renderReviewStatus(ui, d);
    var apk2 = appInstallCard(d.app_url); if (apk2) ui.appendChild(apk2);
    if (d.is_admin) {
      var adm = E("div", "gallery-sec in");
      adm.appendChild(E("div", "hairline"));
      adm.appendChild(E("h3", "", "ابزار تست مدیر"));
      adm.appendChild(E("p", "", "برای آزمایش مجدد تمام مراحل گزینش از دید کاربر واقعی، پرونده خودتان را به گام ۱ برگردانید."));
      var stErr = E("div", "err-box"); stErr.hidden = true;
      var rb = btn("شروع تست کامل با حساب خودم", "g", function () {
        rb.disabled = true; stErr.hidden = true;
        apiJson("/api/admin/self-test", { method: "POST", body: {} }).then(function (u) {
          wizDraft = { goal: "", motivation: "", commitment: "" }; wizStep = 0; curTab = "hub";
          cacheSave(u); show(u);
        }).catch(function (e) { rb.disabled = false; stErr.textContent = (e && e.message) || "خطا در اجرای تست مدیر"; stErr.hidden = false; });
      });
      rb.style.marginTop = "12px"; adm.appendChild(stErr); adm.appendChild(rb); ui.appendChild(adm);
    }
  }
  hap("ok");
}

function show(d) {
  curData = d;
  var ui = $("#ui"); ui.textContent = ""; var nm = d.name ? E("bdi", "", d.name) : null;

  if (d.status === "channel_required") {
    $("#hero-wrap").hidden = false; $("#main-nav").hidden = true; $("#dock-scrim").hidden = true; $("#ed-badge").textContent = "تایید کانال";
    head(ui, "عضویت در کانال رسمی کاسپیر", "پیش از نمایش پرونده و ادامه مسیر، عضویت در کانال رسمی کاسپیر ضروری است.", nm);
    var gc = E("div", "glass-vessel accent in");
    var gh = E("div", "mhead"); gh.appendChild(E("span", "eyebrow", "تایید عضویت")); gh.appendChild(E("span", "pill cobalt", "الزامی"));
    gc.appendChild(gh);
    gc.appendChild(E("h3", "", "پیوستن به کانال رسمی"));
    gc.appendChild(E("p", "", "اطلاعیه‌های گشایش دسترسی، نتایج گزینش روزانه و نسخه‌های تازه منحصراً در این کانال منتشر می‌شوند."));
    gc.appendChild(E("div", "ch-handle", d.channel_handle || "@CaspierChannel"));
    if (d.channel_error) {
      var errNote = E("small", "", "استعلام عضویت موقتاً با تاخیر روبه‌رو شده است؛ چند ثانیه بعد دوباره بررسی را بزنید.");
      errNote.style.color = "var(--acc)"; errNote.style.marginBottom = "8px"; errNote.style.textAlign = "center";
      gc.appendChild(errNote);
    }
    gc.appendChild(btn("عضویت در کانال رسمی", "", function () { openTgChannel(d.channel_url || "https://t.me/CaspierChannel"); }));
    var vBtn = btn("عضو شدم · بررسی و ورود", "g", function () {
      vBtn.disabled = true; vBtn.textContent = "در حال بررسی عضویت...";
      load(true, function () { vBtn.disabled = false; vBtn.textContent = "عضو شدم · بررسی و ورود"; });
    });
    vBtn.style.marginTop = "10px"; gc.appendChild(vBtn); ui.appendChild(gc);
    return;
  }

  if (d.status === "verified") {
    if (d.main_app_unlocked) {
      renderMainWorkspace(ui, d);
      return;
    }

    $("#hero-wrap").hidden = false; $("#main-nav").hidden = true; $("#dock-scrim").hidden = true;

    if (!d.policy_accepted) {
      $("#ed-badge").textContent = "منشور و قوانین";
      head(ui, tehranGreeting() + "؛ منشور کاسپیر", "پیش از ادامه مسیر، قوانین، مقررات و خط مشی حریم خصوصی را تایید و امضا کنید.", nm);
      renderPolicyCharter(ui, d);
      if (d.joined) ui.appendChild(E("div", "foot", "تاریخ ثبت اولیه: " + new Date(d.joined).toLocaleDateString("fa-IR")));
      hap("ok");
      return;
    }

    var st = d.screening_stage || "not_started";
    var canShowWizard = Boolean(d.screening_open) && (st === "not_started" || st === "q_goal" || st === "q_motivation" || st === "q_evidence" || st === "q_commitment" || st === "needs_evidence");

    if (!canShowWizard && st === "not_started") {
      $("#ed-badge").textContent = "حساب تاییدشده";
      head(ui, tehranGreeting() + "؛ هویت شما تایید شد", "پرونده شما روی سرور تایید شده و در انتظار نوبت اعلام‌شده از سوی مدیریت است.", nm);
      renderVerifyOnlyView(ui, d);
    } else if (canShowWizard) {
      $("#ed-badge").textContent = "پرسش‌نامه گزینش";
      head(ui, tehranGreeting() + "؛ شما انتخاب شدید", "اکنون پرسش‌نامه ارزیابی سه‌مرحله‌ای برای شما باز است؛ پذیرش نهایی بین ۰ تا ۳ نفر در روز است.", nm);
      renderScreeningWizard(ui, d);
    } else {
      $("#ed-badge").textContent = "نتیجه ارزیابی";
      head(ui, tehranGreeting() + "؛ وضعیت پرونده", "پرونده شما ثبت شده است و از همین صفحه قابل پیگیری است.", nm);
      renderReviewStatus(ui, d);
    }

    ui.appendChild(medalsCard(d));
    ui.appendChild(inviteCard(d));
    var apk = appInstallCard(d.app_url); if (apk) ui.appendChild(apk);
    if (!canShowWizard) ui.appendChild(relayCard(d));

    if (d.is_admin) {
      var ad = E("div", "gallery-sec in");
      ad.appendChild(E("div", "hairline"));
      ad.appendChild(E("h3", "", "ابزار تست مدیر"));
      ad.appendChild(E("p", "", "شما با شناسه ادمین وارد شده‌اید و می‌توانید با بازنشانی حساب، کل فرایند گزینش را از ابتدا آزمایش کنید."));
      var stErr2 = E("div", "err-box"); stErr2.hidden = true;
      var bTest = btn("شروع تست کامل از مرحله ۱", "g", function () {
        bTest.disabled = true; stErr2.hidden = true;
        apiJson("/api/admin/self-test", { method: "POST", body: {} }).then(function (u) {
          wizDraft = { goal: "", motivation: "", commitment: "" }; wizStep = 0; cacheSave(u); show(u);
        }).catch(function (e) { bTest.disabled = false; stErr2.textContent = (e && e.message) || "خطا در اجرای تست مدیر"; stErr2.hidden = false; });
      });
      bTest.style.marginTop = "12px"; ad.appendChild(stErr2); ad.appendChild(bTest); ui.appendChild(ad);
    }
    if (d.joined) ui.appendChild(E("div", "foot", "تاریخ ثبت اولیه: " + new Date(d.joined).toLocaleDateString("fa-IR")));
    hap("ok");
  } else if (d.status === "invited" || d.status === "awaiting_contact" || d.status === "awaiting_otp") {
    $("#hero-wrap").hidden = false; $("#main-nav").hidden = true; $("#dock-scrim").hidden = true; $("#ed-badge").textContent = "احراز هویت";
    var late = d.status !== "invited";
    head(ui, "یک گام تا تایید حساب", late ? "تنها ارسال شماره متصل به تلگرام برای احراز اصالت حساب باقی مانده است." : "تایید حساب کمتر از ۳۰ ثانیه زمان می‌برد و اختیار داده‌ها همیشه با شماست.", nm);
    var pc = E("div", "glass-vessel in"); pc.appendChild(bar(late ? 80 : 40));
    pc.appendChild(E("p", "", late ? "در گفت‌وگوی ربات دکمه تایید شماره را لمس کنید." : "در ربات روی «شروع احراز هویت» بزنید."));
    pc.lastChild.style.marginTop = "12px";
    ui.appendChild(pc);
    var apk2 = appInstallCard(d.app_url); if (apk2) ui.appendChild(apk2);
    var b = btn("ادامه در گفت‌وگوی ربات", "", function () { hap(); post("web_app_close"); }); b.style.marginTop = "14px"; ui.appendChild(b);
  } else {
    $("#hero-wrap").hidden = false; $("#main-nav").hidden = true; $("#dock-scrim").hidden = true; $("#ed-badge").textContent = "شروع مسیر";
    head(ui, "به کاسپیر خوش آمدید", "برای آغاز احراز هویت، در ربات دستور /start را ارسال کنید.", nm);
    var apk3 = appInstallCard(d.app_url); if (apk3) ui.appendChild(apk3);
    var b3 = btn("رفتن به گفت‌وگوی ربات", "", function () { hap(); post("web_app_close"); }); b3.style.marginTop = "14px"; ui.appendChild(b3);
  }
}

$$("#main-nav button").forEach(function (b) {
  b.onclick = function () { curTab = b.getAttribute("data-tab"); if (curData) show(curData); };
});

function fail(msg) {
  $("#hero-wrap").hidden = false; $("#main-nav").hidden = true; $("#dock-scrim").hidden = true;
  var ui = $("#ui"); ui.textContent = ""; head(ui, msg, "اتصال را بررسی کنید و دوباره امتحان کنید.", null);
  var b = btn("تلاش دوباره", "", function () { load(true); }); b.style.marginTop = "12px"; ui.appendChild(b);
}
function initData() {
  try {
    var v = new URLSearchParams(location.hash.replace(/^#/, "")).get("tgWebAppData") ||
      new URLSearchParams(location.search || "").get("tgWebAppData") ||
      (window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData) || "";
    if (v) { try { sessionStorage.setItem("tgd", v); } catch (e) {} return v; }
    return sessionStorage.getItem("tgd") || "";
  } catch (e) { return ""; }
}
function tgUserIdHint() {
  try {
    if (curData && curData.telegram_user_id) return String(curData.telegram_user_id);
    var raw = initData();
    if (!raw) return "anon";
    var u = new URLSearchParams(raw).get("user");
    if (!u) return "anon";
    var parsed = JSON.parse(u);
    return parsed && parsed.id ? String(parsed.id) : "anon";
  } catch (e) { return "anon"; }
}
function subCacheSave(kind, val) {
  try {
    var key = "casper_" + kind + "_v2_" + tgUserIdHint();
    localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data: val }));
  } catch (e) {}
}
function subCacheRead(kind) {
  try {
    var key = "casper_" + kind + "_v2_" + tgUserIdHint();
    var raw = localStorage.getItem(key);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || (Date.now() - Number(parsed.ts || 0) > 7 * 86400000)) return null;
    return parsed.data;
  } catch (e) { return null; }
}
function cacheSave(j) {
  try {
    if (j && j.status && j.status !== "channel_required") {
      var slim = {};
      for (var k in j) { if (Object.prototype.hasOwnProperty.call(j, k) && k !== "phone_number") slim[k] = j[k]; }
      var serialized = JSON.stringify(slim);
      sessionStorage.setItem("casper_me_cache", serialized);
      var uid = j.telegram_user_id ? String(j.telegram_user_id) : tgUserIdHint();
      localStorage.setItem("casper_swr_v2_" + uid, JSON.stringify({ ts: Date.now(), data: slim }));
    }
  } catch (e) {}
}
function cacheRead() {
  try {
    var s = sessionStorage.getItem("casper_me_cache");
    if (s) return JSON.parse(s);
  } catch (e) {}
  try {
    var uid = tgUserIdHint();
    var raw = localStorage.getItem("casper_swr_v2_" + uid);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || !parsed.data || (Date.now() - Number(parsed.ts || 0) > 7 * 86400000)) return null;
    return parsed.data;
  } catch (e) { return null; }
}

var inFlightLoad = null, prefetchedUid = "";
function prefetchWorkspace(d) {
  if (!d || !d.main_app_unlocked || !d.telegram_user_id) return;
  var uid = String(d.telegram_user_id);
  if (prefetchedUid === uid) return;
  prefetchedUid = uid;
  Promise.all([
    apiJson("/api/workspace/notes").then(function (res) {
      if (res && Array.isArray(res.notes)) subCacheSave("notes", res.notes);
    }).catch(function () {}),
    apiJson("/api/workspace/relay").then(function (res) {
      if (res && Array.isArray(res.messages)) subCacheSave("relay", res.messages);
    }).catch(function () {})
  ]);
}

function load(check, onFailBtn) {
  var d = initData();
  if (!d) { var ui = $("#ui"); ui.textContent = ""; head(ui, "برنامه را از داخل تلگرام باز کنید", "در ربات تلگرام دستور /me یا دکمه ورود به کاسپیر را بزنید.", null); return Promise.resolve(); }
  if (!check) {
    var cached = cacheRead();
    if (cached) {
      show(cached);
      prefetchWorkspace(cached);
    }
    if (inFlightLoad) return inFlightLoad;
  }
  var hdr = { "Content-Type": "text/plain" }, b64 = b64uStr(d);
  if (b64) hdr["X-Tg-InitData-B64"] = b64;
  var req = fetch("/api/me" + (check ? "?check=1" : ""), { method: "POST", headers: hdr, body: d })
    .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
    .then(function (x) {
      if (x.ok) {
        cacheSave(x.j);
        show(x.j);
        prefetchWorkspace(x.j);
        if (x.j && x.j.status === "channel_required" && onFailBtn) { onFailBtn(); post("web_app_trigger_haptic_feedback", { type: "notification", notification_type: "warning" }); }
      } else { fail(x.j && x.j.error ? x.j.error : "نشست شما منقضی شده است"); if (onFailBtn) onFailBtn(); }
    }, function () { if (!cacheRead()) fail("ارتباط با سرور برقرار نشد"); if (onFailBtn) onFailBtn(); })
    .then(function () { inFlightLoad = null; }, function () { inFlightLoad = null; });
  inFlightLoad = req;
  return req;
}

load(false);
var startHero = function () { setTimeout(hero, 40); };
if (typeof requestAnimationFrame === "function") requestAnimationFrame(startHero); else startHero();
})();
</script>
</body>
</html>
`;
