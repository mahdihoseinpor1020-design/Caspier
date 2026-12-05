// ============================================================================
// Join captcha — «من ربات نیستم ✅» for the channel's join requests
// ----------------------------------------------------------------------------
//  Flow (Bot API: chat_join_request, approveChatJoinRequest, declineChatJoinRequest):
//   1. The channel is joined through an invite link with «Request admin approval» (creates_join_request). Telegram then
//      sends the bot a chat_join_request update (the bot must be a channel admin with the «Add/invite users» right and the
//      webhook's allowed_updates must include chat_join_request — BOT_ALLOWED_UPDATES does).
//   2. The bot DMs the person at once through user_chat_id (allowed for 5 minutes, until the request is processed) with a
//      web_app button that opens /captcha?c=<chat id>&t=<one-time token> on this Worker.
//   3. The page sends Telegram's initData with every call; the server checks its HMAC, that the Telegram user is the one
//      who asked to join, the token (only its SHA-256 is stored), the expiry and the attempt budget. Every challenge has
//      its own nonce, used once. A human-speed floor (server-measured), interaction telemetry and an optional Cloudflare
//      Turnstile layer (TURNSTILE_SITEKEY + TURNSTILE_SECRET, free) sit on top; the self-made captcha works alone.
//   4. Pass → approveChatJoinRequest (a welcome DM goes out first, while the DM window is still open).
//      Too many wrong answers / timeout → declineChatJoinRequest (or left for a manual decision: captcha_fail_action=keep).
//  Storage: one casper_kv row per pending request («cap:c:<chat>:<user>», deleted when finished) — works before any SQL;
//  an in-memory copy keeps a session alive through a short database hiccup. Counts (sent / passed / failed / expired)
//  go to casper_kv daily counters and, after RUN_THIS_CAPTCHA_IN_SUPABASE.sql, to public.casper_captcha_events as well.
//  The captcha API runs inside the user's actor (ACTOR_API_PATHS), so one person's calls are strictly ordered: a token or a
//  nonce can never be spent twice by two racing requests.
//  Maintenance mode never stops this flow: a join request that is not answered within minutes is lost for good, and
//  approving someone into the channel touches nothing that maintenance protects.
//  Settings (casper_kv, editable in the admin panel; env as the default):
//   captcha_enabled "1"/"0" (CAPTCHA_ENABLED, default on) · captcha_channel_ids "-100…,@name" (CAPTCHA_CHANNEL_IDS,
//   empty = every chat the bot receives join requests for) · captcha_fail_action decline|keep (CAPTCHA_FAIL_ACTION) ·
//   captcha_when_off approve|manual (CAPTCHA_WHEN_OFF) · CAPTCHA_TTL_MIN 5…10 (default 5) · CAPTCHA_MAX_ATTEMPTS 1…5 (3).
// ============================================================================

const CAP_KEY_PREFIX = "cap:c:";
const CAP_MIN_SOLVE_MS = 1200;
const CAP_MAX_REFRESH = 4;
const CAP_JOIN_PER_HOUR = 6;
const CAP_SWEEP_BATCH = 6;
const CAP_APPROVE_TRIES = 5;
const CAP_CFG_KEYS = ["captcha_enabled", "captcha_channel_ids", "captcha_fail_action", "captcha_when_off"];
const capMem = new Map(); // key -> record (in-memory fallback / hot copy)
let capCfgCache = null;
let capCfgAt = 0;
let capSweepAt = 0;
let capEventsMissingUntil = 0;

const CAP_TEXT = {
  dm: (name, title, min) =>
    `سلام ${name}! 👋\nبرای عضویت تو کانال «${title}» فقط یه قدم کوچیک مونده: روی دکمه‌ی پایین بزن و نشون بده ربات نیستی. کمتر از یه دقیقه طول می‌کشه.\n\n⏳ تا ${fa(min)} دقیقه وقت داری.`,
  button: "من ربات نیستم ✅",
  welcome: (title) => `🎉 آفرین، تأیید شدی! خوش اومدی به کانال «${title}».\nاز این به بعد تازه‌ترین خبرها و نکته‌های کاسپیر رو اونجا می‌بینی. 💜`,
  failed: "😕 این بار نشد تأییدت کنیم. اشکالی نداره! هر وقت خواستی دوباره از لینک کانال درخواست عضویت بده و از اول امتحان کن.",
  expired: "⏰ وقت تأیید تموم شد. هر وقت خواستی دوباره از لینک کانال درخواست عضویت بده؛ این بار سریع‌تر روی «من ربات نیستم ✅» بزن.",
  invalid: "این لینک دیگه معتبر نیست. دوباره از لینک کانال درخواست عضویت بده تا یه لینک تازه برات بفرستیم.",
  notYou: "این صفحه مال یه حساب دیگه‌ست. از همون حسابی که درخواست عضویت دادی بازش کن.",
  wrong: "نه، این نبود 🙂 یه بار دیگه با دقت نگاه کن.",
  tooFast: "یه کم آروم‌تر! با دقت انتخاب کن و بعد بزن «تأیید».",
  passed: "تأیید شدی! الان عضو کانالی. 🎉",
  passedRetry: "تأیید شدی! عضویتت داره ثبت می‌شه؛ چند ثانیه دیگه دوباره بزن.",
  gone: "درخواست عضویتت دیگه فعال نیست (شاید قبلاً عضو شدی یا درخواست لغو شده).",
  turnstile: "اول تیک بررسی امنیتی رو بزن، بعد «تأیید».",
  busy: "الان نشد؛ چند ثانیه بعد دوباره امتحان کن.",
};

// ---- the challenge pool (Persian names double as accessible labels)
const CAP_CATS = [
  { id: "fruit", label: "میوه‌ها", items: [["🍎", "سیب"], ["🍌", "موز"], ["🍇", "انگور"], ["🍉", "هندونه"], ["🍓", "توت‌فرنگی"], ["🍒", "گیلاس"], ["🍍", "آناناس"], ["🥝", "کیوی"], ["🍑", "هلو"], ["🍐", "گلابی"]] },
  { id: "animal", label: "حیوون‌ها", items: [["🐶", "سگ"], ["🐱", "گربه"], ["🐭", "موش"], ["🐰", "خرگوش"], ["🦊", "روباه"], ["🐻", "خرس"], ["🐼", "پاندا"], ["🐨", "کوآلا"], ["🦁", "شیر"], ["🐸", "قورباغه"]] },
  { id: "vehicle", label: "وسیله‌های نقلیه", items: [["🚗", "ماشین"], ["🚌", "اتوبوس"], ["🚲", "دوچرخه"], ["🚀", "موشک"], ["✈️", "هواپیما"], ["🚂", "قطار"], ["🚕", "تاکسی"], ["🛵", "موتور"], ["🚁", "هلی‌کوپتر"], ["⛵", "قایق"]] },
  { id: "ball", label: "توپ‌ها", items: [["⚽", "توپ فوتبال"], ["🏀", "توپ بسکتبال"], ["🏈", "توپ راگبی"], ["⚾", "توپ بیسبال"], ["🎾", "توپ تنیس"], ["🏐", "توپ والیبال"], ["🎱", "توپ بیلیارد"]] },
  { id: "weather", label: "نمادهای آب‌وهوا", items: [["☀️", "آفتاب"], ["🌧️", "بارون"], ["⛄", "آدم‌برفی"], ["🌈", "رنگین‌کمون"], ["⚡", "رعد و برق"], ["❄️", "دونه‌ی برف"], ["☁️", "ابر"], ["🌪️", "گردباد"]] },
];
const CAP_NUM_WORDS = ["صفر", "یک", "دو", "سه", "چهار", "پنج", "شش", "هفت", "هشت", "نه", "ده", "یازده", "دوازده", "سیزده", "چهارده", "پونزده", "شونزده", "هفده", "هجده", "نوزده", "بیست"];

function capRandInt(n) {
  const b = new Uint32Array(1);
  const lim = Math.floor(0xffffffff / n) * n;
  do crypto.getRandomValues(b);
  while (b[0] >= lim);
  return b[0] % n;
}
function capShuffle(a) {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = capRandInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
function capRandomToken(bytes = 24) {
  const u = new Uint8Array(bytes);
  crypto.getRandomValues(u);
  return b64u(u);
}

// Build one challenge. "grid": tap every picture of one kind (2–4 of 9). "math": a sum in Persian words, pick the number.
// Returns { pub (sent to the page), answer (canonical string, never sent) }.
function capMakeChallenge(mode) {
  if (mode === "math") {
    const a = 1 + capRandInt(9);
    const b = 1 + capRandInt(9);
    const sum = a + b;
    const opts = new Set([sum]);
    while (opts.size < 6) {
      const d = sum + (capRandInt(2) ? 1 : -1) * (1 + capRandInt(4));
      if (d >= 0 && d <= 20) opts.add(d);
    }
    const choices = capShuffle([...opts]);
    return {
      pub: { mode: "math", prompt: `${CAP_NUM_WORDS[a]} به‌علاوه‌ی ${CAP_NUM_WORDS[b]} چند می‌شه؟`, choices: choices.map((n) => ({ n, label: fa(n) })) },
      answer: String(sum),
    };
  }
  const cat = CAP_CATS[capRandInt(CAP_CATS.length)];
  const k = 2 + capRandInt(3);
  const targets = capShuffle(cat.items).slice(0, k);
  const others = capShuffle(CAP_CATS.filter((c) => c.id !== cat.id).flatMap((c) => c.items)).slice(0, 9 - k);
  const cells = capShuffle([...targets.map((x) => ({ x, hit: true })), ...others.map((x) => ({ x, hit: false }))]);
  const answer = cells
    .map((c, i) => (c.hit ? i : -1))
    .filter((i) => i >= 0)
    .join(",");
  return {
    pub: { mode: "grid", prompt: `همه‌ی ${cat.label} رو انتخاب کن`, items: cells.map((c) => ({ e: c.x[0], n: c.x[1] })) },
    answer,
  };
}
function capCanonAnswer(mode, raw) {
  if (mode === "math") {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 40 ? String(n) : "";
  }
  if (!Array.isArray(raw) || raw.length > 9) return "";
  const s = [...new Set(raw.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < 9))].sort((a, b) => a - b);
  return s.join(",");
}

// ---- settings
function capInt(v, def, lo, hi) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : def;
}
async function captchaConfig(env, fresh = false) {
  if (!fresh && capCfgCache && Date.now() - capCfgAt < 30_000) return capCfgCache;
  const kv = await kvGetMany(env, CAP_CFG_KEYS).catch(() => ({}));
  const pick = (k, e) => (kv[k] !== undefined && kv[k] !== null && String(kv[k]).trim() !== "" ? String(kv[k]).trim() : String(env[e] ?? "").trim());
  const en = pick("captcha_enabled", "CAPTCHA_ENABLED");
  const cfg = {
    enabled: !/^(0|off|false|no)$/i.test(en),
    channels: pick("captcha_channel_ids", "CAPTCHA_CHANNEL_IDS")
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter((x) => /^-?\d{5,20}$/.test(x) || /^@[A-Za-z0-9_]{4,64}$/.test(x)),
    failAction: pick("captcha_fail_action", "CAPTCHA_FAIL_ACTION") === "keep" ? "keep" : "decline",
    whenOff: pick("captcha_when_off", "CAPTCHA_WHEN_OFF") === "manual" ? "manual" : "approve",
    ttlMs: capInt(env.CAPTCHA_TTL_MIN, 5, 5, 10) * 60_000,
    maxAttempts: capInt(env.CAPTCHA_MAX_ATTEMPTS, 3, 1, 5),
    turnstile: !!(env.TURNSTILE_SITEKEY && env.TURNSTILE_SECRET),
  };
  capCfgCache = cfg;
  capCfgAt = Date.now();
  return cfg;
}
function captchaChatAllowed(cfg, chat) {
  if (!cfg.channels.length) return true;
  const id = String(chat?.id ?? "");
  const un = chat?.username ? `@${String(chat.username).toLowerCase()}` : "";
  return cfg.channels.some((c) => c === id || (un && c.toLowerCase() === un));
}

// ---- records
const capKey = (chatId, uid) => `${CAP_KEY_PREFIX}${chatId}:${uid}`;
async function capLoad(env, key) {
  try {
    const raw = await kvGet(env, key);
    if (raw === null || raw === undefined || raw === "") {
      capMem.delete(key);
      return null;
    }
    const rec = JSON.parse(raw);
    capMem.set(key, rec);
    return rec;
  } catch {
    return capMem.has(key) ? structuredClone(capMem.get(key)) : null;
  }
}
async function capSave(env, key, rec) {
  capMem.set(key, structuredClone(rec));
  if (capMem.size > 5000) capMem.clear();
  await kvSet(env, key, JSON.stringify(rec)).catch(() => {});
}
async function capDrop(env, key) {
  capMem.delete(key);
  await dbRequest(env, `casper_kv?key=eq.${encodeURIComponent(key)}`, { method: "DELETE" }).catch(() => {});
}

// ---- counts (passed / failed / expired / sent …) for the admin panel
function capDay(ms = Date.now()) {
  return new Date(ms + 3.5 * 3600_000).toISOString().slice(0, 10); // Tehran calendar day (UTC+3:30, no DST)
}
async function captchaLog(env, outcome, rec, detail = "") {
  const key = `captcha_stats:${capDay()}`;
  try {
    const cur = JSON.parse((await kvGet(env, key)) || "{}") || {};
    cur[outcome] = Number(cur[outcome] || 0) + 1;
    await kvSet(env, key, JSON.stringify(cur));
  } catch {}
  if (Date.now() < capEventsMissingUntil) return;
  try {
    await dbRequest(env, "casper_captcha_events", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        chat_id: Number(rec?.chat) || null,
        telegram_user_id: Number(rec?.uid) || null,
        outcome,
        detail: String(detail || "").slice(0, 120) || null,
      }),
    });
  } catch (e) {
    if (e?.missingTable) capEventsMissingUntil = Date.now() + 10 * 60_000; // before RUN_THIS_CAPTCHA_IN_SUPABASE.sql
  }
}
async function captchaStats(env, days = 7) {
  const keys = [];
  for (let i = 0; i < days; i++) keys.push(`captcha_stats:${capDay(Date.now() - i * 86400_000)}`);
  const kv = await kvGetMany(env, keys).catch(() => ({}));
  const sum = {};
  let today = {};
  keys.forEach((k, i) => {
    let o = {};
    try {
      o = JSON.parse(kv[k] || "{}") || {};
    } catch {}
    if (i === 0) today = o;
    for (const [n, v] of Object.entries(o)) sum[n] = Number(sum[n] || 0) + Number(v || 0);
  });
  return { today, week: sum };
}

// ---- Telegram calls (raw: their refusals are expected answers, not errors)
async function capTg(env, method, payload) {
  return tgRaw(env, method, payload, 8000).catch((e) => ({ ok: false, code: 0, desc: String(e?.message || e) }));
}
function capRequestGone(res) {
  return /HIDE_REQUESTER_MISSING|USER_ALREADY_PARTICIPANT|request.*not found|INVITE_REQUEST_SENT/i.test(String(res?.desc || ""));
}
async function capApprove(env, rec) {
  const res = await capTg(env, "approveChatJoinRequest", { chat_id: Number(rec.chat), user_id: Number(rec.uid) });
  if (res.ok || /USER_ALREADY_PARTICIPANT/i.test(String(res.desc || ""))) return "ok";
  if (capRequestGone(res)) return "gone";
  return "retry";
}
async function capDecline(env, rec) {
  const res = await capTg(env, "declineChatJoinRequest", { chat_id: Number(rec.chat), user_id: Number(rec.uid) });
  return res.ok || capRequestGone(res);
}
async function capNotify(env, rec, text, extra = {}) {
  const to = rec.ucid || rec.uid;
  const res = await capTg(env, "sendMessage", { chat_id: to, text, ...extra });
  return !!res.ok;
}

// ---- 1) the join request
async function captchaOnJoinRequest(req, env) {
  const chat = req?.chat;
  const from = req?.from;
  if (!chat?.id || !from?.id || from.is_bot) return;
  const cfg = await captchaConfig(env);
  if (!captchaChatAllowed(cfg, chat)) return;
  const base = { chat: String(chat.id), uid: String(from.id), ucid: String(req.user_chat_id || from.id) };
  if (!cfg.enabled) {
    if (cfg.whenOff === "approve") {
      const r = await capApprove(env, base);
      await captchaLog(env, r === "ok" ? "auto_approved" : "auto_approve_failed", base);
    }
    return;
  }
  if (await isRateLimitedPersistent(env, `capj:${from.id}`, CAP_JOIN_PER_HOUR, 3600_000)) {
    await captchaLog(env, "rate_limited", base);
    if (cfg.failAction === "decline") await capDecline(env, base);
    return;
  }
  const site = await publicUrl(env).catch(() => "");
  if (!site || !site.startsWith("https://")) {
    console.error("captcha: no public https url; join request left for a manual decision");
    await captchaLog(env, "no_public_url", base);
    return;
  }
  const token = capRandomToken();
  const key = capKey(base.chat, base.uid);
  const now = Date.now();
  const rec = {
    v: 1,
    ...base,
    title: String(chat.title || "کاسپیر").slice(0, 80),
    un: chat.username ? String(chat.username) : "",
    th: await sha256Hex(`cap|${token}`),
    t0: now,
    exp: now + cfg.ttlMs,
    att: 0,
    ref: 0,
    st: "pending",
    ch: null,
  };
  await capSave(env, key, rec);
  const url = `${site}/captcha?c=${encodeURIComponent(base.chat)}&t=${encodeURIComponent(token)}`;
  const name = String(from.first_name || "دوست عزیز").replace(/[<>]/g, "").slice(0, 40);
  const ok = await capNotify(env, rec, CAP_TEXT.dm(name, rec.title, cfg.ttlMs / 60_000), {
    reply_markup: { inline_keyboard: [[{ text: CAP_TEXT.button, web_app: { url } }]] },
  });
  await captchaLog(env, ok ? "sent" : "dm_failed", rec);
}

// ---- 2) the page's API
function capPub(rec, cfg, ch) {
  return {
    ok: true,
    state: "challenge",
    title: rec.title,
    challenge: { nonce: rec.ch.n, ...ch },
    attempts_left: Math.max(0, cfg.maxAttempts - rec.att),
    refresh_left: Math.max(0, CAP_MAX_REFRESH - rec.ref),
    expires_in: Math.max(0, Math.floor((rec.exp - Date.now()) / 1000)),
    turnstile: cfg.turnstile ? String(cfg.__sitekey || "") : null,
  };
}
async function capIssue(env, key, rec, mode) {
  const c = capMakeChallenge(mode === "math" ? "math" : "grid");
  const n = capRandomToken(12);
  rec.ch = { n, m: c.pub.mode, ah: await sha256Hex(`ans|${n}|${c.answer}`), at: Date.now(), p: c.pub };
  await capSave(env, key, rec);
  return c.pub;
}

async function capAuth(request, env) {
  let body = null;
  try {
    const raw = await readBoundedText(request, 16384);
    body = raw ? JSON.parse(raw) : null;
  } catch {}
  if (!body || typeof body !== "object") return { err: J({ ok: false, state: "invalid", message: CAP_TEXT.invalid }, 400) };
  const chat = String(body.c || "");
  const token = String(body.t || "");
  if (!/^-?\d{5,20}$/.test(chat) || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) return { err: J({ ok: false, state: "invalid", message: CAP_TEXT.invalid }, 400) };
  const user = await verifyInitData(env, String(body.initData || request.headers.get("X-Tg-InitData") || ""));
  if (!user?.id) return { err: J({ ok: false, state: "auth", message: CAP_TEXT.invalid }, 401) };
  const key = capKey(chat, String(user.id));
  const rec = await capLoad(env, key);
  if (!rec) {
    // a different Telegram account opening someone else's link gets a clear note instead of a generic error
    return { err: J({ ok: false, state: "invalid", message: CAP_TEXT.invalid }, 404) };
  }
  if (String(rec.uid) !== String(user.id)) return { err: J({ ok: false, state: "not_you", message: CAP_TEXT.notYou }, 403) };
  if (!constantTimeEqual(await sha256Hex(`cap|${token}`), String(rec.th || ""))) return { err: J({ ok: false, state: "invalid", message: CAP_TEXT.invalid }, 403) };
  const cfg = { ...(await captchaConfig(env)), __sitekey: env.TURNSTILE_SITEKEY || "" };
  return { body, key, rec, cfg, user };
}

// a record whose time is up is finished here and now (and by the cron sweep for pages that were never opened)
async function capExpire(env, key, rec, cfg) {
  rec.st = "expired";
  await capSave(env, key, rec);
  await capNotify(env, rec, CAP_TEXT.expired);
  if (cfg.failAction === "decline") await capDecline(env, rec);
  await captchaLog(env, "expired", rec);
  await capDrop(env, key);
}
async function capFinishPassed(env, key, rec) {
  if (!rec.wl) {
    rec.wl = 1;
    await capSave(env, key, rec);
    await capNotify(env, rec, CAP_TEXT.welcome(rec.title)); // while the DM window is still open (it closes on approval)
  }
  const r = await capApprove(env, rec);
  if (r === "retry") {
    rec.apt = Number(rec.apt || 0) + 1;
    await capSave(env, key, rec);
    return "retry";
  }
  await captchaLog(env, r === "ok" ? "passed" : "passed_gone", rec);
  await capDrop(env, key);
  return r;
}
function capDone(rec, extra = {}) {
  const link = rec.un ? `https://t.me/${rec.un}` : "";
  return J({ ok: true, state: "passed", message: CAP_TEXT.passed, link, ...extra });
}

async function handleCaptchaStart(request, env, refresh = false) {
  const a = await capAuth(request, env);
  if (a.err) return a.err;
  const { key, rec, cfg, body } = a;
  if (rec.st === "passed") {
    const r = await capFinishPassed(env, key, rec);
    return r === "retry" ? J({ ok: true, state: "passed_retry", message: CAP_TEXT.passedRetry }) : capDone(rec);
  }
  if (rec.st !== "pending") return J({ ok: false, state: rec.st, message: rec.st === "expired" ? CAP_TEXT.expired : CAP_TEXT.failed });
  if (Date.now() > rec.exp) {
    await capExpire(env, key, rec, cfg);
    return J({ ok: false, state: "expired", message: CAP_TEXT.expired });
  }
  let pub;
  if (refresh) {
    if (rec.ref >= CAP_MAX_REFRESH) return J({ ...capPub(rec, cfg, rec.ch?.p || {}), ok: false, state: "challenge", message: CAP_TEXT.busy });
    rec.ref++;
    pub = await capIssue(env, key, rec, body.mode);
  } else if (rec.ch && rec.ch.p && (!body.mode || body.mode === rec.ch.m)) {
    pub = rec.ch.p; // reopening the page shows the same challenge (no free re-rolls by reloading)
  } else {
    pub = await capIssue(env, key, rec, body.mode);
  }
  return J(capPub(rec, cfg, pub));
}

async function capTurnstileOk(env, token, request) {
  if (!token || String(token).length > 2048) return false;
  try {
    const form = new FormData();
    form.append("secret", env.TURNSTILE_SECRET);
    form.append("response", String(token));
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip) form.append("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    const d = await r.json().catch(() => ({}));
    return d && d.success === true;
  } catch {
    return false;
  }
}

async function handleCaptchaVerify(request, env) {
  const a = await capAuth(request, env);
  if (a.err) return a.err;
  const { key, rec, cfg, body } = a;
  if (rec.st === "passed") {
    const r = await capFinishPassed(env, key, rec);
    return r === "retry" ? J({ ok: true, state: "passed_retry", message: CAP_TEXT.passedRetry }) : capDone(rec);
  }
  if (rec.st !== "pending") return J({ ok: false, state: rec.st, message: CAP_TEXT.failed });
  if (Date.now() > rec.exp) {
    await capExpire(env, key, rec, cfg);
    return J({ ok: false, state: "expired", message: CAP_TEXT.expired });
  }
  const ch = rec.ch;
  // the nonce must be the challenge on screen, and it is spent by this very call (no replays)
  if (!ch || !constantTimeEqual(String(body.nonce || ""), String(ch.n || ""))) {
    return J({ ...(ch ? capPub(rec, cfg, ch.p) : {}), ok: false, state: "stale", message: CAP_TEXT.busy }, 409);
  }
  if (cfg.turnstile && !(await capTurnstileOk(env, body.ts, request))) {
    return J({ ...capPub(rec, cfg, ch.p), ok: false, state: "turnstile", message: CAP_TEXT.turnstile }, 400);
  }
  const tel = body.tel && typeof body.tel === "object" ? body.tel : {};
  const elapsed = Date.now() - Number(ch.at || 0);
  const answer = capCanonAnswer(ch.m, body.answer);
  const right = !!answer && constantTimeEqual(await sha256Hex(`ans|${ch.n}|${answer}`), ch.ah);
  const human = elapsed >= CAP_MIN_SOLVE_MS && tel.wd !== true && Number(tel.taps || 0) >= 1;
  if (right && human) {
    rec.st = "passed";
    rec.ch = null;
    await capSave(env, key, rec);
    const r = await capFinishPassed(env, key, rec);
    return r === "retry" ? J({ ok: true, state: "passed_retry", message: CAP_TEXT.passedRetry }) : capDone(rec);
  }
  rec.att++;
  const reason = !right ? "wrong" : elapsed < CAP_MIN_SOLVE_MS ? "too_fast" : tel.wd === true ? "automation" : "no_interaction";
  if (rec.att >= cfg.maxAttempts) {
    rec.st = "failed";
    rec.ch = null;
    await capSave(env, key, rec);
    await capNotify(env, rec, CAP_TEXT.failed);
    if (cfg.failAction === "decline") await capDecline(env, rec);
    await captchaLog(env, "failed", rec, reason);
    await capDrop(env, key);
    return J({ ok: false, state: "failed", message: CAP_TEXT.failed });
  }
  const pub = await capIssue(env, key, rec, ch.m);
  return J({ ...capPub(rec, cfg, pub), ok: false, state: "retry", message: reason === "too_fast" ? CAP_TEXT.tooFast : CAP_TEXT.wrong });
}

function handleCaptchaPage(env) {
  const ts = !!(env.TURNSTILE_SITEKEY && env.TURNSTILE_SECRET);
  const scripts = `'unsafe-inline' https://telegram.org${ts ? " https://challenges.cloudflare.com" : ""}`;
  return new Response(CAPTCHA_HTML, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${scripts}; connect-src 'self'; ` +
        `${ts ? "frame-src https://challenges.cloudflare.com; " : ""}base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://telegram.org`,
    },
  });
}

// ---- 3) the cron sweep: expire pages that were never finished, retry approvals that hit a hiccup
async function captchaSweep(env, force = false) {
  if (!force && Date.now() - capSweepAt < 55_000) return { swept: 0 };
  capSweepAt = Date.now();
  let rows = [];
  try {
    rows = (await dbRequest(env, `casper_kv?key=like.${encodeURIComponent(CAP_KEY_PREFIX)}*&select=key,value&limit=${CAP_SWEEP_BATCH * 3}`, { method: "GET" })) || [];
  } catch {
    return { swept: 0 };
  }
  const cfg = await captchaConfig(env);
  const now = Date.now();
  let done = 0;
  for (const row of rows) {
    if (done >= CAP_SWEEP_BATCH) break;
    let rec = null;
    try {
      rec = JSON.parse(row.value || "null");
    } catch {}
    if (!rec || !rec.chat) {
      await capDrop(env, row.key);
      continue;
    }
    if (rec.st === "pending" && now > Number(rec.exp || 0)) {
      done++;
      await capExpire(env, row.key, rec, cfg);
    } else if (rec.st === "passed") {
      done++;
      if (Number(rec.apt || 0) >= CAP_APPROVE_TRIES) {
        await captchaLog(env, "approve_failed", rec);
        await capDrop(env, row.key);
      } else await capFinishPassed(env, row.key, rec);
    } else if (rec.st !== "pending" && now > Number(rec.exp || 0) + 3600_000) {
      await capDrop(env, row.key);
    }
  }
  return { swept: done };
}

// ---- 4) admin: «/captcha» in the bot (status, on/off, a join-request link for a channel)
async function captchaWebhookAllows(env) {
  const info = await capTg(env, "getWebhookInfo", {});
  if (!info.ok) return null;
  const list = Array.isArray(info.result?.allowed_updates) ? info.result.allowed_updates : [];
  return !list.length || list.includes("chat_join_request");
}
async function handleCaptchaHealth(env) {
  const cfg = await captchaConfig(env).catch(() => null);
  const allows = await captchaWebhookAllows(env).catch(() => null);
  return J({
    ok: true,
    enabled: !!cfg?.enabled,
    channels: cfg?.channels?.length || 0,
    fail_action: cfg?.failAction || "decline",
    webhook_join_requests: allows,
    bot_allowed_updates_has_join: BOT_ALLOWED_UPDATES.includes("chat_join_request"),
    turnstile: !!cfg?.turnstile,
  });
}

async function captchaCreateLink(env, chatRef) {
  const ref = String(chatRef || "").trim();
  if (!/^-?\d{5,20}$/.test(ref) && !/^@[A-Za-z0-9_]{4,64}$/.test(ref)) return { ok: false, error: "bad_chat" };
  const res = await capTg(env, "createChatInviteLink", { chat_id: ref, name: "کاسپیر ✅", creates_join_request: true });
  if (!res.ok) return { ok: false, error: String(res.desc || res.code || "failed").slice(0, 160) };
  const link = res.result?.invite_link || "";
  if (link) await kvSet(env, `captcha_link:${ref}`, link).catch(() => {});
  return { ok: true, link };
}

async function handleCaptchaCommand(message, env, text) {
  if (!isAdminUser(env, message.from.id)) return sendMessage(env, message.chat.id, "⛔️ این دستور فقط برای مدیرهاست.");
  const arg = text.replace(/^\/captcha(?:@\w+)?\s*/i, "").trim();
  if (/^(on|off)$/i.test(arg)) {
    await kvSet(env, "captcha_enabled", /^on$/i.test(arg) ? "1" : "0");
    capCfgCache = null;
    return sendMessage(env, message.chat.id, /^on$/i.test(arg) ? "✅ کپچای عضویت روشن شد." : "⏸️ کپچای عضویت خاموش شد.");
  }
  const lm = arg.match(/^link\s+(\S+)$/i);
  if (lm) {
    const r = await captchaCreateLink(env, lm[1]);
    if (!r.ok) {
      return sendMessage(env, message.chat.id, `😕 نشد لینک بسازم. مطمئن شو ربات تو کانال مدیره و اجازه‌ی «دعوت کاربران» داره.\n(${r.error})`);
    }
    return sendMessage(env, message.chat.id, `🔗 لینک عضویت با کپچا آماده‌ست؛ همین رو همه‌جا تبلیغ کن:\n${r.link}`);
  }
  const cfg = await captchaConfig(env, true);
  const [st, allows] = await Promise.all([captchaStats(env), captchaWebhookAllows(env).catch(() => null)]);
  const n = (o, k) => fa(Number(o?.[k] || 0));
  const lines = [
    `🛡️ کپچای عضویت: ${cfg.enabled ? "روشن ✅" : "خاموش ⏸️"}`,
    `کانال‌ها: ${cfg.channels.length ? cfg.channels.join("، ") : "همه‌ی کانال‌هایی که ربات توشون مدیره"}`,
    `رد خودکار بعد از شکست یا تموم شدن وقت: ${cfg.failAction === "decline" ? "بله" : "نه (دستی)"}`,
    `دریافت درخواست‌های عضویت: ${allows === null ? "نامعلوم" : allows ? "فعاله ✅" : "هنوز فعال نشده ⚠️"}`,
    "",
    `امروز — ارسال: ${n(st.today, "sent")} · قبول: ${n(st.today, "passed")} · رد: ${n(st.today, "failed")} · وقت تموم‌شده: ${n(st.today, "expired")}`,
    `هفت روز — ارسال: ${n(st.week, "sent")} · قبول: ${n(st.week, "passed")} · رد: ${n(st.week, "failed")} · وقت تموم‌شده: ${n(st.week, "expired")}`,
    "",
    "دستورها: «/captcha on» · «/captcha off» · «/captcha link @کانال»",
  ];
  return sendMessage(env, message.chat.id, lines.join("\n"));
}
