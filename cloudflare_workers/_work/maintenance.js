// ============================================================================
// Maintenance mode («کاسپیر داره به‌روز می‌شه») — bot side
// ----------------------------------------------------------------------------
//  • One record in casper_kv (key "maintenance", JSON). No new SQL: casper_kv already exists.
//      { on, until (ms), at (ms), msg, by, allow: ["<tg id>", ...] }
//    It always expires by itself: default 30 minutes, never more than MT_MAX_MIN (a deploy that dies can't leave it on).
//  • Read cheaply: one casper_kv read per isolate every MT_CACHE_MS; a database hiccup = "off" (fail open, never lock people out).
//  • Allowlist (pass straight through): ADMIN_TELEGRAM_IDS / ADMIN_TG_IDS (the same list /panel uses), MAINTENANCE_ALLOW_IDS (env),
//    casper_kv "maintenance_allow_ids", and the "allow" list the writer stored (so the platform knows the owner even without env).
//  • While on, everyone else gets ONE friendly message per 10 minutes; callbacks are answered (no spinning buttons); inline
//    queries get an empty answer; pre_checkout_query is answered (politely declined, nothing is charged); successful_payment is
//    ALWAYS processed (handled before this gate in handleUpdate).
//  • Admins are told on Telegram when it turns on and when it turns off (also when it simply runs out): the bot's own toggles
//    announce at once, anything else (admin panel, platform, expiry) within a minute through the every-minute cron (mtAnnounce).
//  • Toggle: /maintenance_on [minutes] · /maintenance_off · /maintenance (with 🛠 روشن / ✅ خاموش buttons, also under /panel),
//    the admin panel, the GitHub "maintenance" workflow, and the deploy workflow
//    through POST /ops/maintenance (HMAC of a key derived from GEMINI_EGRESS_SECRET = HMAC(APP_SECRET, ...), or ENGINEER_TOKEN).
// ============================================================================

const MT_KEY = "maintenance";
const MT_ALLOW_KEY = "maintenance_allow_ids";
const MT_SEEN_KEY = "maintenance_seen"; // the last state the admins were told about ("on:<at>" / "off:<at>" / "off:exp:<at>")
const MT_DEFAULT_MIN = 30;
const MT_MAX_MIN = 120;
const MT_HOLD_MAX_MIN = 360; // a held session (integrator / manual pin) may last up to 6 h; deploys never switch it off
const MT_CACHE_MS = 5000;
const MT_STALE_MS = 60000;
const MT_NOTICE_MS = 600000;
const MT_KDF = "caspier-maintenance-v1";
const MT_TEXT = "کاسپیر داره به‌روز می‌شه 🛠\nشرمنده بابت این وقفه، خیلی زود برمی‌گردیم!";
const MT_SHORT = "کاسپیر داره به‌روز می‌شه 🛠 خیلی زود برمی‌گردیم!";
const MT_PAY_TEXT = "کاسپیر چند دقیقه داره به‌روز می‌شه؛ چیزی ازت کم نشد. چند دقیقه دیگه دوباره امتحان کن 🙏";
let mtCache = { at: 0, okAt: 0, v: null };
const mtNoticeAt = new Map();

function mtIds(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || "").split(/[\s,;]+/);
  return list.map((x) => String(x).trim()).filter((x) => /^\d{3,20}$/.test(x));
}

function mtParse(raw) {
  if (!raw) return null;
  let o = raw;
  if (typeof raw === "string") {
    try {
      o = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!o || typeof o !== "object") return null;
  return {
    on: o.on === true,
    until: Number(o.until) || 0,
    at: Number(o.at) || 0,
    since: Number(o.since) || Number(o.at) || 0,
    msg: typeof o.msg === "string" ? o.msg.slice(0, 300) : "",
    by: typeof o.by === "string" ? o.by.slice(0, 40) : "",
    hold: o.hold === true,
    owner: mtIds([o.owner])[0] || "",
    allow: mtIds(o.allow),
  };
}

// on only while switched on, not yet expired, and never longer than the hard cap (guards against a hand-edited record too)
function mtActive(rec, now = Date.now()) {
  const cap = rec && rec.hold ? MT_HOLD_MAX_MIN : MT_MAX_MIN;
  return !!(rec && rec.on && rec.until > now && rec.until - (rec.at || now) <= cap * 60000 + 60000);
}

async function mtState(env, force = false, now = Date.now()) {
  if (!force && mtCache.v && now - mtCache.at < MT_CACHE_MS) return mtCache.v;
  let v;
  try {
    const kv = (await kvGetMany(env, [MT_KEY, MT_ALLOW_KEY])) || {};
    const rec = mtParse(kv[MT_KEY]);
    v = { rec, on: mtActive(rec, now), allow: [...(rec ? rec.allow : []), ...mtIds(kv[MT_ALLOW_KEY])] };
    mtCache = { at: now, okAt: now, v };
  } catch {
    // database hiccup: keep the last answer for a minute, then fail OPEN (maintenance must never lock everyone out)
    v = mtCache.v && now - mtCache.okAt < MT_STALE_MS ? mtCache.v : { rec: null, on: false, allow: [] };
    mtCache = { at: now, okAt: mtCache.okAt, v };
  }
  if (v.on && v.rec && v.rec.until <= now) return { ...v, on: false };
  return v;
}

function mtAdminIds(env) {
  return [...new Set([...mtIds(env.ADMIN_TELEGRAM_IDS), ...mtIds(env.ADMIN_TG_IDS)])];
}

// The owner: ADMIN_OWNER_ID, else the first id of ADMIN_TELEGRAM_IDS (then ADMIN_TG_IDS). The ONLY account that passes the gate.
function mtOwnerId(env) {
  const o = mtIds([env.ADMIN_OWNER_ID])[0];
  return o || mtIds(env.ADMIN_TELEGRAM_IDS)[0] || mtIds(env.ADMIN_TG_IDS)[0] || "";
}

// the owner controls: ADMIN_TELEGRAM_IDS (the bot's admin list, also what /panel uses) or ADMIN_TG_IDS
function mtIsAdmin(env, uid) {
  return mtAdminIds(env).includes(String(uid || ""));
}

// While maintenance is on EVERYONE sees the update notice — users, access holders, other admins and support staff — except the owner.
function mtAllowed(env, st, uid) {
  const id = String(uid || "");
  if (!/^\d{3,20}$/.test(id)) return false;
  const owner = mtOwnerId(env) || st?.rec?.owner || "";
  return !!owner && id === owner;
}

// hold = a manual pin (the integrator / the owner): deploys never switch it off and their "on" never shortens it; up to 6 h.
// Only an explicit "off" from someone other than a deploy (GitHub switch, the owner's buttons, the admin panel) ends it.
function mtPlan(prev, { on, minutes, msg, by, hold } = {}, owner = "", now = Date.now()) {
  const who = String(by || "").slice(0, 40);
  const prevHeld = !!(prev && prev.hold && mtActive(prev, now));
  if (!on && prevHeld && who === "deploy") return { rec: prev, kept: true };
  const held = !!on && (hold === true || prevHeld);
  const min = Math.min(held ? MT_HOLD_MAX_MIN : MT_MAX_MIN, Math.max(1, Math.round(Number(minutes) || MT_DEFAULT_MIN)));
  const own = owner || (prev && prev.owner) || "";
  const allow = own ? [own] : [];
  // switching on while it is already on EXTENDS it (back-to-back deploys): "since" keeps the original start, so admins are told once
  const since = on && mtActive(prev, now) ? prev.since || prev.at : now;
  let until = now + min * 60000;
  if (on && prevHeld && hold !== true) until = Math.max(until, prev.until); // a deploy's "on" inside a held session never shortens it
  const at = on && prevHeld && hold !== true ? prev.at : now;
  const rec = on
    ? { on: true, at, since, until, msg: typeof msg === "string" ? msg.slice(0, 300) : "", by: held && prevHeld && hold !== true ? prev.by : who, hold: held, owner: own, allow }
    : { on: false, at: now, until: 0, msg: "", by: who, hold: false, owner: own, allow };
  return { rec, kept: false };
}

async function mtSet(env, { on, minutes, msg, by, hold } = {}, now = Date.now()) {
  const prev = mtParse(await kvGet(env, MT_KEY).catch(() => null));
  const { rec, kept } = mtPlan(prev, { on, minutes, msg, by, hold }, mtOwnerId(env), now);
  if (kept) return { ...rec, kept: true };
  await kvSet(env, MT_KEY, JSON.stringify(rec));
  mtCache = { at: 0, okAt: 0, v: null };
  return rec;
}

function mtNoticeDue(uid, now = Date.now()) {
  const k = String(uid);
  const last = mtNoticeAt.get(k) || 0;
  if (now - last < MT_NOTICE_MS) return false;
  if (mtNoticeAt.size > 20000) mtNoticeAt.clear();
  mtNoticeAt.set(k, now);
  return true;
}

function mtText(st) {
  const extra = st?.rec?.msg ? `\n\n${st.rec.msg}` : "";
  return MT_TEXT + extra;
}

function mtMinutesLeft(st, now = Date.now()) {
  return st?.rec?.until ? Math.max(1, Math.ceil((st.rec.until - now) / 60000)) : 0;
}

// The gate for one Telegram update. Returns true when the update was answered here (the user is not allowlisted).
// handleUpdate calls it AFTER successful_payment, so a paid update is always recorded.
async function mtGateUpdate(update, env) {
  const st = await mtState(env);
  if (!st.on) return false;
  const uid = updateUserId(update);
  if (mtAllowed(env, st, uid)) return false;
  if (update.pre_checkout_query) {
    await tgRaw(env, "answerPreCheckoutQuery", { pre_checkout_query_id: update.pre_checkout_query.id, ok: false, error_message: MT_PAY_TEXT }, 6000).catch(() => null);
    return true;
  }
  if (update.callback_query) {
    await answerCallback(env, update.callback_query.id, MT_SHORT.slice(0, 190), false).catch(() => null);
    const chatId = update.callback_query.message?.chat?.id;
    if (chatId && update.callback_query.message?.chat?.type === "private" && mtNoticeDue(uid)) await sendMessage(env, chatId, mtText(st)).catch(() => null);
    return true;
  }
  if (update.inline_query) {
    await tgRaw(env, "answerInlineQuery", { inline_query_id: update.inline_query.id, results: [], cache_time: 30, is_personal: true, button: { text: MT_SHORT.slice(0, 64), start_parameter: "maintenance" } }, 6000).catch(() => null);
    return true;
  }
  const m = update.message || update.edited_message;
  if (m?.chat?.type === "private" && m.chat.id && mtNoticeDue(uid)) await sendMessage(env, m.chat.id, mtText(st)).catch(() => null);
  return true; // groups, channels and everything else: silently skipped while updating
}

// ---- the owner's controls: buttons, status text and the admin announcements -------------------------------------------
function mtKeyboard() {
  return { inline_keyboard: [[{ text: "🛠 روشن", callback_data: "mt:on" }, { text: "✅ خاموش", callback_data: "mt:off" }]] };
}
function mtStatusText(st, now = Date.now()) {
  return st.on
    ? `🛠 حالت به‌روزرسانی روشنه؛ حدود ${fa(mtMinutesLeft(st, now))} دقیقهٔ دیگه خودش خاموش می‌شه.\n👤 الان فقط مالک کاسپیر رو می‌بینه؛ بقیه پیام «داریم به‌روز می‌کنیم» می‌گیرن.\n\nبرای خاموش کردن، دکمهٔ «✅ خاموش» رو بزن.`
    : `✅ حالت به‌روزرسانی خاموشه؛ کاسپیر برای همه بازه.\n\nدکمهٔ «🛠 روشن» اون رو ${fa(MT_DEFAULT_MIN)} دقیقه روشن می‌کنه (با /maintenance_on و یه عدد، زمان دلخواه هم می‌شه؛ حداکثر ${fa(MT_MAX_MIN)} دقیقه).`;
}
function mtSig(rec, now = Date.now()) {
  if (mtActive(rec, now)) return `on:${rec.since || rec.at}`;
  if (rec && rec.on) return `off:exp:${rec.at}`;
  return rec ? `off:${rec.at}` : "off:0";
}
function mtSource(by) {
  const b = String(by || "");
  if (b.startsWith("deploy")) return " برای انتشار نسخهٔ تازه";
  if (b.startsWith("github")) return " از گیت‌هاب";
  if (b.startsWith("tg:")) return " توسط مدیر";
  return "";
}
// Tells every admin (ADMIN_TELEGRAM_IDS / ADMIN_TG_IDS) about a change they have not heard of yet. `skip` = the admin who just
// pressed the button (they already got the answer). Safe to call often: one casper_kv read; it speaks only on a change.
async function mtAnnounce(env, { skip = "", now = Date.now() } = {}) {
  let kv;
  try {
    kv = (await kvGetMany(env, [MT_KEY, MT_SEEN_KEY])) || {};
  } catch {
    return false;
  }
  const rec = mtParse(kv[MT_KEY]);
  const sig = mtSig(rec, now);
  const last = String(kv[MT_SEEN_KEY] || "");
  if (sig === last) return false;
  try {
    await kvSet(env, MT_SEEN_KEY, sig);
  } catch {
    return false; // could not remember it: say nothing rather than repeat it every minute
  }
  let text;
  if (sig.startsWith("on:")) {
    const mins = Math.max(1, Math.round((rec.until - now) / 60000));
    text = `🛠 حالت به‌روزرسانی کاسپیر${mtSource(rec.by)} روشن شد.\n⏳ حدود ${fa(mins)} دقیقهٔ دیگه خودش خاموش می‌شه.\n👤 الان فقط مالک کاسپیر رو می‌بینه؛ بقیه پیام «داریم به‌روز می‌کنیم» می‌گیرن.`;
  } else if (last.startsWith("on:")) {
    text = sig.startsWith("off:exp:")
      ? "✅ زمان حالت به‌روزرسانی تموم شد و خودش خاموش شد؛ کاسپیر دوباره برای همه بازه."
      : `✅ حالت به‌روزرسانی${mtSource(rec?.by)} خاموش شد؛ کاسپیر دوباره برای همه بازه.`;
  } else {
    return false; // nobody was told it was on (first run, or on and off within one minute): nothing to say
  }
  const ids = mtAdminIds(env).filter((id) => id !== String(skip || ""));
  await Promise.all(ids.map((id) => sendMessage(env, id, text, { reply_markup: mtKeyboard() }).catch(() => null)));
  return true;
}

async function mtToggle(env, on, minutes, uid, now) {
  const rec = await mtSet(env, { on, minutes, by: `tg:${uid}` }, now).catch(() => null);
  if (rec) await mtAnnounce(env, { skip: uid, now }).catch(() => null);
  return rec;
}

// /maintenance_on [minutes] · /maintenance_off · /maintenance — admins only (others: silently ignored, like /panel).
// Returns undefined when the text is not one of them.
async function mtCommand(message, env, text) {
  const m = /^\/maintenance(?:_(on|off))?(?:@\w+)?(?:\s+(\d{1,3}))?\s*$/i.exec(text || "");
  if (!m) return undefined;
  const uid = String(message.from?.id || "");
  if (!mtIsAdmin(env, uid)) return null;
  const now = Date.now();
  const act = m[1] ? m[1].toLowerCase() : "";
  if (act) {
    const rec = await mtToggle(env, act === "on", m[2] ? Number(m[2]) : MT_DEFAULT_MIN, uid, now);
    if (!rec) return sendMessage(env, message.chat.id, "⚠️ ذخیره نشد؛ چند ثانیه بعد دوباره بزن.");
    if (act === "on") {
      const mins = Math.round((rec.until - now) / 60000);
      return sendMessage(
        env,
        message.chat.id,
        `🛠 حالت به‌روزرسانی روشن شد.\n\n⏳ خودکار بعد از ${fa(mins)} دقیقه خاموش می‌شه.\n👤 فقط مالک ربات و پلتفرم رو می‌بینه؛ بقیه پیام «داریم به‌روز می‌کنیم» می‌گیرن.\n\nخاموش کردن: دکمهٔ «✅ خاموش» یا /maintenance_off`,
        { reply_markup: mtKeyboard() }
      );
    }
    return sendMessage(env, message.chat.id, "✅ حالت به‌روزرسانی خاموش شد؛ کاسپیر برای همه بازه.", { reply_markup: mtKeyboard() });
  }
  const st = await mtState(env, true, now);
  return sendMessage(env, message.chat.id, mtStatusText(st, now), { reply_markup: mtKeyboard() });
}

// the 🛠 روشن / ✅ خاموش buttons (callback data "mt:on" / "mt:off")
async function mtCallback(cq, env) {
  const uid = String(cq.from?.id || "");
  if (!mtIsAdmin(env, uid)) return answerCallback(env, cq.id, "این دکمه فقط برای مدیرهاست.", false);
  const act = String(cq.data || "").slice(3);
  const now = Date.now();
  if (act !== "on" && act !== "off") return answerCallback(env, cq.id, "", false);
  const rec = await mtToggle(env, act === "on", MT_DEFAULT_MIN, uid, now);
  if (!rec) return answerCallback(env, cq.id, "⚠️ ذخیره نشد؛ چند ثانیه بعد دوباره بزن.", true);
  await answerCallback(env, cq.id, rec.on ? "🛠 روشن شد" : "✅ خاموش شد", false);
  const chatId = cq.message?.chat?.id;
  if (chatId) await sendMessage(env, chatId, mtStatusText(await mtState(env, true, now), now), { reply_markup: mtKeyboard() }).catch(() => null);
  return null;
}

// ---- HTTP side (the bot's own Mini App /app and its /api/*) -------------------------------------------------------------
// the join captcha (captcha.js) stays open during maintenance: a channel join request can't wait, and approving it touches
// nothing an update protects (its page /captcha is not gated either — only /app is)
const MT_OPEN_API = new Set(["/api/maintenance", "/api/poll-now", "/api/bc/kick", "/api/bot/profile", "/api/admin/self-test", "/api/captcha/start", "/api/captcha/refresh", "/api/captcha/verify"]);

function mtHex(u8) {
  return [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function mtHmacHex(secret, msg) {
  return mtHex(await hmacRaw(new TextEncoder().encode(String(secret)), msg));
}
async function mtOpsKey(env) {
  const base = String(env.GEMINI_EGRESS_SECRET || "");
  return base.length >= 32 ? mtHmacHex(base, MT_KDF) : "";
}
// a short-lived pass for /app (an allowlisted Telegram account proved by signed initData)
async function mtPass(env, uid, exp) {
  const base = String(env.WEBHOOK_SECRET || env.TELEGRAM_BOT_TOKEN || "");
  return base ? `${uid}.${exp}.${(await mtHmacHex(base, `mtpass|${uid}|${exp}`)).slice(0, 32)}` : "";
}
async function mtPassOk(env, raw, now = Date.now()) {
  const m = /^(\d{3,20})\.(\d{10,14})\.([0-9a-f]{32})$/.exec(String(raw || ""));
  if (!m || Number(m[2]) < now) return "";
  const want = await mtPass(env, m[1], m[2]);
  return want && constantTimeEqual(want, raw) ? m[1] : "";
}

function mtJson(st, now = Date.now()) {
  const retry = 30;
  return new Response(JSON.stringify({ ok: false, error: "maintenance", message: MT_SHORT, retryAfter: retry, until: st?.rec?.until ? new Date(st.rec.until).toISOString() : null }), {
    status: 503,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": String(retry), "X-Caspier-Maintenance": "1" },
  });
}

function mtPage(nonce, st) {
  const msg = st?.rec?.msg ? String(st.rec.msg).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]) : "";
  return MT_PAGE_HTML.replace("__CSS__", () => MT_PAGE_HTML_CSS).replace("__NONCE__", () => nonce).replace("__MSG__", () => msg);
}
function mtHtml(st) {
  const nonce = mtHex(crypto.getRandomValues(new Uint8Array(16)));
  return new Response(mtPage(nonce, st), {
    status: 200, // 200 on purpose: a service worker or a smoke test must not treat "updating" as "broken"
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "30",
      "X-Caspier-Maintenance": "1",
      "X-Caspier-Doc": "maintenance",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://telegram.org`,
    },
  });
}

// GET /api/maintenance → { on, until, allowed?, pass? }   (the page polls it every 30 s; initData proves an allowlisted account)
async function mtStatusEndpoint(request, env) {
  const st = await mtState(env);
  const out = { ok: true, on: st.on, hold: !!(st.on && st.rec && st.rec.hold), until: st.on && st.rec ? new Date(st.rec.until).toISOString() : null, retryAfter: st.on ? 30 : 0 };
  if (st.on) {
    let init = "";
    const b64 = request.headers.get("X-Tg-InitData-B64");
    try {
      if (b64) init = decodeB64uUtf8(b64);
    } catch {}
    if (!init) init = request.headers.get("X-Tg-InitData") || "";
    const user = init ? await verifyInitData(env, init).catch(() => null) : null;
    if (user && mtAllowed(env, st, user.id)) {
      out.allowed = true;
      out.pass = await mtPass(env, String(user.id), Date.now() + 15 * 60000);
    }
  }
  return new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

// POST /ops/maintenance  {"on":true|false,"minutes":30,"msg":"","by":"deploy"}
//   x-caspier-ops: <unix seconds>.<hex HMAC(opsKey, "maint|<ts>|<raw body>")>   or   x-caspier-engineer: ENGINEER_TOKEN
async function mtOpsEndpoint(request, env) {
  if (request.method !== "POST") return J({ error: "not_found" }, 404);
  const raw = await readBoundedText(request, 2048);
  if (raw === null) return J({ error: "too_large" }, 413);
  let authed = typeof infraEngineerOk === "function" && infraEngineerOk(request, env);
  if (!authed) {
    const key = await mtOpsKey(env);
    const m = /^(\d{9,11})\.([0-9a-f]{64})$/.exec(request.headers.get("x-caspier-ops") || "");
    if (key && m && Math.abs(Date.now() / 1000 - Number(m[1])) <= 300) {
      authed = constantTimeEqual(await mtHmacHex(key, `maint|${m[1]}|${raw}`), m[2]);
    }
  }
  if (!authed) return J({ error: "not_found" }, 404);
  let body;
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    return J({ error: "bad_json" }, 400);
  }
  const rec = await mtSet(env, { on: body.on === true, minutes: body.minutes, msg: body.msg, by: String(body.by || "ops"), hold: body.hold === true }).catch(() => null);
  if (!rec) return J({ ok: false, error: "db_unreachable" }, 503);
  if (!rec.kept) await mtAnnounce(env).catch(() => null); // the admins hear about a deploy / GitHub toggle at once
  return J({ ok: true, on: rec.on, hold: !!rec.hold, kept: !!rec.kept, until: rec.on ? new Date(rec.until).toISOString() : null, allow_count: rec.allow.length });
}

// Called at the top of route(): returns a Response when the request is stopped by maintenance, else null.
async function mtHttpGate(request, env, url) {
  const p = url.pathname;
  if (p === "/api/maintenance" && request.method === "GET") return mtStatusEndpoint(request, env);
  const isApp = request.method === "GET" && p === "/app";
  const isApi = p.startsWith("/api/") && !MT_OPEN_API.has(p);
  if (!isApp && !isApi) return null; // /health*, /ops/*, the webhook (its own gate), the egress endpoint
  const st = await mtState(env);
  if (!st.on) return null;
  if (isApp) {
    const passUid = await mtPassOk(env, url.searchParams.get("mt"));
    if (passUid && mtAllowed(env, st, passUid)) return null;
    return mtHtml(st);
  }
  // the API: the caller's Telegram id (initData / app session). Unverified here on purpose: every handler authenticates fully,
  // so a forged id only reaches the normal checks — it never skips them.
  const uid = peekRequestUserId(request);
  if (uid && mtAllowed(env, st, uid)) return null;
  return mtJson(st);
}

// the page style lives in its own string (no Persian text in it), so the Persian lint reads only the words
const MT_PAGE_HTML_CSS = String.raw`
:root{--bg1:#0b1020;--bg2:#141c3a;--ink:#f3f5ff;--mute:#a9b2d6;--line:rgba(255,255,255,.12);--card:rgba(255,255,255,.07);--acc:#7dd3fc;--tile-line:rgba(255,255,255,.3);--cs-logo-ink:#f6f6f6;--cs-logo-paper:#0b0b0c}
@media (prefers-color-scheme:light){:root{--bg1:#f4f6ff;--bg2:#e4e9ff;--ink:#101633;--mute:#4b5578;--line:rgba(16,22,51,.14);--card:rgba(255,255,255,.8);--acc:#0b6aa2;--tile-line:transparent;--cs-logo-ink:#0b0b0c;--cs-logo-paper:#f6f6f6}}
*{box-sizing:border-box;margin:0}
html,body{height:100%;overflow-x:hidden}
body{font-family:system-ui,-apple-system,"Segoe UI","Vazirmatn","Noto Sans Arabic",Tahoma,sans-serif;color:var(--ink);background:linear-gradient(160deg,var(--bg1),var(--bg2));-webkit-text-size-adjust:100%;line-height:1.8;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.stage{min-height:100%;display:flex;align-items:center;justify-content:center;padding:24px 16px}
.card{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:24px;padding:30px 22px 24px;text-align:center}
.brand{font-size:26px;font-weight:700}
.orb{position:relative;width:96px;height:96px;margin:20px auto 14px}
.orb i{position:absolute;inset:0;border-radius:50%;border:2px solid var(--acc);opacity:0;animation:ring 3.2s ease-out infinite}
.orb i:nth-child(2){animation-delay:1.05s}.orb i:nth-child(3){animation-delay:2.1s}
.orb svg{position:absolute;left:20px;top:20px;width:56px;height:56px;display:block}.orb .cs-logo{color:var(--cs-logo-ink)}.orb .cs-logo-eye{fill:var(--cs-logo-paper)}
@keyframes ring{0%{transform:scale(.35);opacity:.65}100%{transform:scale(1);opacity:0}}
@media (prefers-reduced-motion:reduce){.orb i{animation:none}}
h1{font-size:20px;margin:6px 0 8px}
p{color:var(--mute);font-size:15px;overflow-wrap:anywhere}
.small{font-size:13px;margin-top:16px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--acc);margin-inline-end:6px;vertical-align:middle;animation:blink 1.6s ease-in-out infinite}
@keyframes blink{50%{opacity:.25}}
`;
const MT_PAGE_HTML = String.raw`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#0b1020">
<meta name="robots" content="noindex,nofollow">
<title>کاسپیر</title>
<style>__CSS__</style>
</head>
<body>
<main class="stage">
<section class="card" role="status" aria-live="polite">
<div class="brand">کاسپیر</div>
<div class="orb" aria-hidden="true"><i></i><i></i><i></i><svg class="cs-logo" viewBox="215 243 482 467" aria-hidden="true"><rect class="tile" x="215" y="243" width="482" height="467" rx="92" fill="currentColor"/><path class="cs-logo-eye" d="M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z" fill="#f6f6f6"/><path class="cs-logo-eye" d="M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z" fill="#f6f6f6"/></svg></div>
<h1>داریم کاسپیر رو به‌روز می‌کنیم 🛠</h1>
<p>شرمنده بابت این وقفه؛ خیلی زود برمی‌گردیم!</p>
<p>__MSG__</p>
<p class="small"><span class="dot"></span>هر ۳۰ ثانیه خودم دوباره سر می‌زنم و تا آماده شد، برمی‌گردی سر کارت.</p>
</section>
</main>
<script nonce="__NONCE__">
(function () {
  'use strict';
  var init = '';
  try { init = new URLSearchParams(location.hash.replace(/^#/, '')).get('tgWebAppData') || ''; } catch (e) { init = ''; }
  function b64(s) { try { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); } catch (e) { return ''; } }
  function check() {
    var h = { 'cache-control': 'no-cache' };
    if (init && init.length < 6000) h['X-Tg-InitData-B64'] = b64(init);
    fetch('/api/maintenance', { headers: h, credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j || !j.on) { location.reload(); return; }
      if (j.allowed && j.pass) { var u = new URL(location.href); u.searchParams.set('mt', j.pass); location.replace(u.toString()); }
    }).catch(function () { /* offline: try again later */ });
  }
  if (init) check();
  setInterval(check, 30000);
})();
</script>
</body>
</html>`;
