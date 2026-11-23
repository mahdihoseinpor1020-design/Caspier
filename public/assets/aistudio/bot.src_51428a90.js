const TABLE = "maz_waitlist";
const SHARE_TEXT = "من توی لیست انتظار کاسپیر هستم. اگه دوست داشتی، تو هم بیا:";
const SEC = { "Strict-Transport-Security": "max-age=31536000; includeSubDomains", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Permissions-Policy": "camera=(), microphone=(), geolocation=()" };

export default {
  async fetch(request, env, ctx) {
    const r = await route(request, env, ctx);
    const h = new Headers(r.headers);
    for (const k in SEC) h.set(k, SEC[k]);
    return new Response(r.body, { status: r.status, headers: h });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(pollLoop(env).catch((e) => console.error("poll error:", e?.message || "unknown")));
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  noteOrigin(env, url.origin, ctx);

  if (request.method === "GET") {
    if (url.pathname === "/app") {
      return new Response(APP_HTML, { headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://telegram.org",
      } });
    }
    return new Response("ok", { status: 200 });
  }
  if (request.method === "POST" && url.pathname === "/api/me") return handleMe(request, env);
  if (request.method === "POST" && url.pathname === "/api/invite") return handleInvite(request, env);
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!env.WEBHOOK_SECRET || !constantTimeEqual(given || "", env.WEBHOOK_SECRET)) return new Response("Unauthorized", { status: 401 });
  try {
    await handleUpdate(await request.json(), env);
    return new Response("ok", { status: 200 });
  } catch (error) {
    console.error("webhook error:", error?.message || "unknown");
    return new Response("Temporary server error", { status: 500 });
  }
}

async function tgRaw(env, method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const d = await r.json().catch(() => ({}));
  return { ok: !!d.ok, code: d.error_code || r.status, result: d.result, desc: d.description || "" };
}

async function pollLoop(env) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const budget = Number(env.POLL_BUDGET_MS) || 50000, t0 = Date.now();
  const mode = env.BOT_MODE || (await kvGet(env, "bot_mode").catch(() => null)) || "poll";
  if (mode === "webhook") return;
  let subs = 1;
  await kvSet(env, "bot_poll_at", new Date().toISOString()).catch(() => {}); subs++;
  let offset = Number(await kvGet(env, "tg_offset").catch(() => 0)) || 0; subs++;
  let cleared = false;
  while (Date.now() - t0 < budget - 6000 && subs < 38) {
    const secs = Math.max(0, Math.min(20, Math.floor((budget - (Date.now() - t0)) / 1000) - 8));
    const r = await tgRaw(env, "getUpdates", { offset, timeout: secs, allowed_updates: ["message", "callback_query"] }); subs++;
    if (!r.ok && r.code === 409 && !cleared) { cleared = true; await tgRaw(env, "deleteWebhook", { drop_pending_updates: false }); subs++; continue; }
    if (!r.ok) { console.error("getUpdates failed:", r.code); return; }
    const ups = r.result || [];
    for (const u of ups) {
      offset = Math.max(offset, u.update_id + 1);
      try { await handleUpdate(u, env); } catch (e) { console.error("update failed:", e?.message || "unknown"); }
      subs += 6;
    }
    if (ups.length) { await kvSet(env, "tg_offset", offset).catch(() => {}); subs++; }
  }
}

async function handleUpdate(update, env) {
  if (update.callback_query) return handleCallback(update.callback_query, env);
  const message = update.message;
  if (!message?.chat?.id || !message.from) return;
  const text = message.text || "";
  const cmd = (re) => re.test(text);

  if (message.chat.type !== "private") {
    if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i)) await sendMessage(env, message.chat.id, "برای ثبت‌نام، لطفاً از گفت‌وگوی خصوصی بات استفاده کن.");
    return;
  }
  if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i)) return handleStart(message, env);
  if (cmd(/^\/site(?:@\w+)?(?:\s|$)/i)) {
    const site = siteUrl(env);
    return sendMessage(env, message.chat.id, site ? "وب‌سایت کاسپیر همین‌جا و بدون خروج از تلگرام باز می‌شه:" : "وب‌سایت هنوز آماده نشده؛ به‌زودی خبرت می‌کنیم.",
      site ? { reply_markup: { inline_keyboard: [[{ text: "باز کردن وب‌سایت", web_app: { url: site } }]] } } : {});
  }
  if (cmd(/^\/(?:me|card)(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, String(message.from.id));
    return u?.status === "verified" ? sendHome(env, message.chat.id, u, "مدال‌ها و کارت اختصاصیت اینجاست؛ ببین تا الان چی باز کردی.") : sendMessage(env, message.chat.id, "برای دیدن کارتت اول ثبت‌نام رو کامل کنیم؛ فقط /start رو بزن.");
  }
  if (cmd(/^\/invite(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, String(message.from.id));
    return u?.status === "verified" ? revealInvite(env, message.chat.id, u) : sendMessage(env, message.chat.id, "کدِ دعوت بعد از ثبت‌نام باز می‌شه. /start رو بزن.");
  }
  if (cmd(/^\/panel(?:@\w+)?(?:\s|$)/i)) return handlePanel(message, env);
  if (cmd(/^\/stop(?:@\w+)?(?:\s|$)/i)) return handleStop(message, env);
  if (message.contact) return handleContact(message, env);
}

async function handleStart(message, env) {
  const chatId = message.chat.id, userId = String(message.from.id), name = nameOf(message.from);
  const existing = await dbGetUser(env, userId);
  if (existing?.status === "verified") {
    return sendHome(env, chatId, existing, `${greeting()} ${name}\n\nخوشحالیم که دوباره می‌بینیمت. جات توی لیست انتظار کاسپیر امنه؛ هر وقت خبری شد، اول از همه به تو می‌گیم.`);
  }
  let referrer = null;
  const m = (message.text || "").match(/^\/start(?:@\w+)?\s+ref_([A-Za-z0-9]{1,12})/i);
  if (m && !existing) { const rid = decodeInvite(m[1]); if (rid && rid !== userId) { const r = await dbGetUser(env, rid); if (r?.status === "verified") referrer = rid; } }
  await dbUpsert(env, {
    telegram_user_id: userId, first_name: message.from.first_name || null, username: message.from.username || null,
    lang: (message.from.language_code || "").slice(0, 2).toLowerCase() || null, status: "invited", phone_number: null,
    ...(referrer ? { referred_by: referrer } : {}), consent_at: null, verified_at: null, updated_at: new Date().toISOString(),
  });
  await sendMessage(env, chatId,
    `${greeting()} ${name}\n\nخوشحالیم که اومدی. کاسپیر هنوز در حال آماده شدنه و تو جزو اولین نفرهایی هستی که قبل از انتشار می‌بینیش.\n\nبرای ثبت‌نام فقط یک قدم کوتاه مونده؛ کمتر از یک دقیقه طول می‌کشه و هر لحظه که بخوای می‌تونی کنار بکشی.\n\nشروع کنیم؟`,
    { reply_markup: { inline_keyboard: [[{ text: "بله، شروع کنیم", callback_data: "maz_register" }], [{ text: "فعلاً نه", callback_data: "maz_decline" }]] } });
}

async function handleCallback(cb, env) {
  const chatId = cb.message?.chat?.id, userId = String(cb.from.id), data = cb.data;
  await answerCallback(env, cb.id);
  if (!chatId) return;
  if (data === "maz_invite") {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified" ? revealInvite(env, chatId, u) : sendMessage(env, chatId, "کدِ دعوت بعد از ثبت‌نام باز می‌شه. /start رو بزن.");
  }
  if (data === "maz_decline") {
    const changed = await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(userId)}&status=in.(invited,awaiting_contact,awaiting_otp)`, {
      method: "PATCH", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ first_name: cb.from.first_name || null, username: cb.from.username || null, status: "declined", phone_number: null, otp_hash: null, otp_expires_at: null, attempts: 0, consent_at: null, verified_at: null, updated_at: new Date().toISOString() }),
    });
    if (!changed?.length) return;
    return editMessage(env, chatId, cb.message.message_id, "مشکلی نیست، هر طور راحتی.\n\nپیامی برات نمی‌فرستیم. هر وقت خواستی برگردی /start رو بزن؛ جات همین‌جا می‌مونه.");
  }
  if (data === "maz_register") {
    const moved = await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(userId)}&status=in.(invited,awaiting_contact)`, {
      method: "PATCH", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ status: "awaiting_contact", consent_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
    });
    if (!moved?.length) return sendMessage(env, chatId, "این دکمه دیگه کار نمی‌کنه. /start رو بزن تا از همین‌جا ادامه بدیم.");
    await editMessage(env, chatId, cb.message.message_id, "ممنون.");
    return sendMessage(env, chatId,
      `${nameOf(cb.from)}، ۸۰٪ راه رو اومدی و فقط یک قدم مونده.\n\nبا دکمه‌ی پایین شماره‌ی خودت رو بفرست تا مطمئن بشیم حساب واقعیه؛ یک لمس کافیه.\n\nشماره فقط برای همین تأیید و خبر دادن به خودت نگه داشته می‌شه و هر وقت خواستی با /stop کامل پاک می‌شه.`,
      { reply_markup: { keyboard: [[{ text: "ارسال شماره‌ی من", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } });
  }
}

async function handleContact(message, env) {
  const chatId = message.chat.id, userId = String(message.from.id), contact = message.contact;
  if (!contact.user_id || String(contact.user_id) !== userId) {
    return sendMessage(env, chatId, "این شماره مال حساب خودت نیست و فقط شماره‌ی خودت رو می‌تونیم تأیید کنیم. لطفاً با دکمه‌ی «ارسال شماره‌ی من» بفرستش؛ لازم نیست چیزی تایپ کنی.", { reply_markup: { remove_keyboard: true } });
  }
  const row = await dbGetUser(env, userId);
  if (!row || !["awaiting_contact", "awaiting_otp"].includes(row.status)) {
    return sendMessage(env, chatId, "برای شروع /start رو بزن تا قدم‌به‌قدم جلو بریم.", { reply_markup: { remove_keyboard: true } });
  }
  const phone = normalizePhone(contact.phone_number);
  if (!phone) return sendMessage(env, chatId, "شماره درست به دستمون نرسید. اشکالی نداره، یک بار دیگه با دکمه‌ی «ارسال شماره‌ی من» امتحان کن.");
  const now = new Date().toISOString();
  const done = await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(userId)}&status=in.(awaiting_contact,awaiting_otp)`, {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ phone_number: phone, status: "verified", verified_at: now, consent_at: row.consent_at || now, updated_at: now }),
  });
  if (!done?.length) return;

  const name = nameOf(message.from);
  const [pos, total] = await Promise.all([dbCount(env, `status=eq.verified&verified_at=lte.${encodeURIComponent(now)}`), dbCount(env, "status=eq.verified")]).catch(() => [0, 0]);
  await sendMessage(env, chatId,
    `${name}، خوش اومدی به جمع اولین‌های کاسپیر.\n\n` +
    (pos ? `جایگاه تو: ${fa(pos)} از ${fa(total)}${pos <= 100 ? "\nجزو ۱۰۰ نفر اولی که بهمون اعتماد کردن" : ""}\n\n` : "") +
    "اولین مدالت باز شد: «عضو کاسپیر». بقیه‌ی مدال‌ها منتظرتن.\n\nکار دیگه‌ای لازم نیست؛ وقتش که برسه، اول از همه به خودت خبر می‌دیم. ممنون که بهمون فرصت دادی.",
    { reply_markup: { remove_keyboard: true } });
  await sendHome(env, chatId, { ...done[0] }, "مدال‌ها و کارت اختصاصیت اینجاست:");
  await sendMessage(env, chatId,
    "یه چیز دیگه هم هست.\n\nیه کدِ مخصوص وجود داره که هنوز کم‌کسی ازش خبر داره. می‌گن هر کسی این کد رو با آدم‌های درست به اشتراک بذاره، وقتی نوبتِ اهدای جایزه‌ها برسه، چیزی نصیبش می‌شه که انتظارش رو نداره.\n\nجزئیاتش رو عمداً نمی‌گیم. بعضی چیزها وقتی غافلگیرت می‌کنن قشنگ‌ترن.\n\nکدت رو ببینی؟",
    { reply_markup: { inline_keyboard: [[{ text: "دریافت کد دعوتم", callback_data: "maz_invite" }]] } });
  if (row.referred_by) {
    const n = await dbCount(env, `referred_by=eq.${encodeURIComponent(row.referred_by)}&status=eq.verified`).catch(() => 0);
    const MS = { 1: "مدال «همراه» برای توئه.", 5: "مدال «درخشان» رو گرفتی.", 10: "به مدال «ستاره» رسیدی." };
    await sendMessage(env, row.referred_by,
      `خبر خوب: یکی از آدم‌هایی که دعوت کردی همین الان وارد کاسپیر شد.\n${n ? `تا الان ${fa(n)} نفر رو آوردی. ` : ""}ممنون که این مسیر رو برای دیگران باز می‌کنی.` + (MS[n] ? `\n\n${MS[n]}` : "")).catch(() => null);
  }
}

async function homeRows(env) {
  const base = await publicUrl(env), site = siteUrl(env), rows = [];
  if (base.startsWith("https://")) rows.push([{ text: "مدال‌ها و کارتم", web_app: { url: `${base}/app` } }]);
  if (site) rows.push([{ text: "وب‌سایت کاسپیر", web_app: { url: site } }]);
  return rows;
}
async function sendHome(env, chatId, row, text) {
  const base = await publicUrl(env), rows = await homeRows(env);
  if (base.startsWith("https://")) await telegramCall(env, "setChatMenuButton", { chat_id: chatId, menu_button: { type: "web_app", text: "کارت من", web_app: { url: `${base}/app` } } }).catch(() => null);
  if (!row.invite_at) rows.push([{ text: "دریافت کد دعوتم", callback_data: "maz_invite" }]);
  return sendMessage(env, chatId, text, { disable_web_page_preview: true, ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}) });
}
async function revealInvite(env, chatId, row) {
  const id = String(row.telegram_user_id), code = inviteCode(id), bot = await botUsername(env).catch(() => null);
  const first = !!(await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}&status=eq.verified&invite_at=is.null`, {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ invite_at: new Date().toISOString() }) }))?.length;
  const link = bot ? `https://t.me/${bot}?start=ref_${code}` : "";
  const rows = [];
  if (link) rows.push([{ text: "فرستادن برای دوستام", url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(SHARE_TEXT)}` }]);
  rows.push(...(await homeRows(env)));
  return sendMessage(env, chatId,
    `کدِ توئه:\n\nCSP-${code}\n\n` + (link ? `لینک مخصوصت:\n${link}\n\n` : "") +
    "هر کسی با این لینک بیاد، به نام تو ثبت می‌شه و تو یک قدم به غافلگیری نزدیک‌تر می‌شی." + (first ? "\n\nمدال «کاشف» هم همین الان باز شد." : ""),
    { disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } });
}
async function handleStop(message, env) {
  const userId = String(message.from.id);
  await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(userId)}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ first_name: null, username: null, phone_number: null, otp_hash: null, otp_expires_at: null, attempts: 0, consent_at: null, verified_at: null, status: "declined", updated_at: new Date().toISOString() }),
  });
  await sendMessage(env, message.chat.id, "انتخابت محترمه.\n\nشماره و نامت کامل پاک شد و دیگه هیچ پیامی از ما نمی‌گیری. هر وقت خواستی برگردی /start رو بزن.", { reply_markup: { remove_keyboard: true } });
}
async function handlePanel(message, env) {
  const ids = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!ids.includes(String(message.from.id))) return;
  if (!env.ADMIN_URL || !env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return sendMessage(env, message.chat.id, "ADMIN_URL یا ADMIN_SESSION_SECRET (حداقل ۳۲ نویسه) تنظیم نشده است.");
  }
  const token = await signToken(env.ADMIN_SESSION_SECRET, { k: "login", u: String(message.from.id), e: Math.floor(Date.now() / 1000) + 300 });
  const base = env.ADMIN_URL.replace(/\/$/, "");
  return sendMessage(env, message.chat.id,
    `پنل مدیریت آماده‌ست. با دکمه‌ی زیر داخل تلگرام باز می‌شه.\n\nبرای مرورگر، این لینک ۵ دقیقه اعتبار داره و فقط برای توئه؛ با کسی به اشتراک نگذار:\n${base}/login?t=${token}`,
    { disable_web_page_preview: true, ...(base.startsWith("https://") ? { reply_markup: { inline_keyboard: [[{ text: "باز کردن پنل", web_app: { url: base } }]] } } : {}) });
}

const MEDALS = [
  { id: "member", test: (c) => c.verified, hint: "عضو لیست انتظار شو" },
  { id: "pioneer", test: (c) => c.position > 0 && c.position <= 100, hint: "جزو ۱۰۰ نفر اول باش" },
  { id: "explorer", test: (c) => c.invited, hint: "کدِ دعوتت رو کشف کن" },
  { id: "companion", test: (c) => c.referrals >= 1, hint: "اولین دوستت رو بیار" },
  { id: "bright", test: (c) => c.referrals >= 5, hint: "۵ دوست بیار" },
  { id: "star", test: (c) => c.referrals >= 10, hint: "۱۰ دوست بیار" },
];
const MAX_AGE = 10800;
async function hmacRaw(key, msg) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, typeof msg === "string" ? new TextEncoder().encode(msg) : msg));
}
async function verifyInitData(env, raw) {
  if (!env.TELEGRAM_BOT_TOKEN || !raw || raw.length > 4096) return null;
  const p = new URLSearchParams(raw), hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const dcs = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = await hmacRaw(new TextEncoder().encode("WebAppData"), env.TELEGRAM_BOT_TOKEN);
  const sig = [...(await hmacRaw(secret, dcs))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!constantTimeEqual(sig, hash)) return null;
  const age = Date.now() / 1000 - Number(p.get("auth_date"));
  if (!(age >= -60 && age < MAX_AGE)) return null;
  try { return JSON.parse(p.get("user")); } catch { return null; }
}
const hits = new Map();
function limited(id) {
  const now = Date.now(), h = (hits.get(id) || []).filter((t) => now - t < 60000);
  h.push(now); hits.set(id, h);
  if (hits.size > 5000) hits.clear();
  return h.length > 40;
}
async function dbCount(env, query) {
  const { url, key } = supabaseConfig(env);
  const headers = { apikey: key, Prefer: "count=exact" };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const r = await fetch(`${url}/rest/v1/${TABLE}?select=telegram_user_id&${query}&limit=1`, { headers });
  if (!r.ok) throw new Error(`Supabase returned HTTP ${r.status}`);
  return Number(r.headers.get("content-range")?.split("/")[1]) || 0;
}
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const EXPIRED = "نشستت منقضی شده؛ مینی‌اپ رو ببند و دوباره باز کن.", RETRY = "ارتباط قطع شد؛ چند ثانیه بعد دوباره امتحان کن.";
async function card(env, user, row) {
  const id = String(user.id), out = { name: user.first_name || "", status: row?.status || "none", position: 0, total: 0, referrals: 0, medals: [], invite: { revealed: false } };
  if (row?.status !== "verified") return out;
  const mine = encodeURIComponent(row.verified_at || row.updated_at || new Date().toISOString());
  [out.position, out.total, out.referrals] = await Promise.all([dbCount(env, `status=eq.verified&verified_at=lte.${mine}`), dbCount(env, "status=eq.verified"), dbCount(env, `referred_by=eq.${encodeURIComponent(id)}&status=eq.verified`)]);
  out.joined = row.verified_at;
  const c = { verified: true, position: out.position, referrals: out.referrals, invited: !!row.invite_at };
  out.medals = MEDALS.map((m) => ({ id: m.id, unlocked: !!m.test(c), hint: m.hint }));
  out.next = [1, 5, 10].find((x) => x > out.referrals) || null;
  if (row.invite_at) { out.invite = { revealed: true, code: `CSP-${inviteCode(id)}` }; const b = await botUsername(env).catch(() => null); if (b) out.invite.link = `https://t.me/${b}?start=ref_${inviteCode(id)}`; }
  const site = siteUrl(env); if (site) out.site = site;
  return out;
}
async function handleMe(request, env) {
  try {
    const user = await verifyInitData(env, await request.text());
    if (!user?.id) return J({ error: EXPIRED }, 401);
    if (limited(user.id)) return J({ error: RETRY }, 429);
    return J(await card(env, user, await dbGetUser(env, String(user.id))));
  } catch (e) { console.error("me error:", e?.message || "unknown"); return J({ error: RETRY }, 500); }
}
async function handleInvite(request, env) {
  try {
    const user = await verifyInitData(env, await request.text());
    if (!user?.id) return J({ error: EXPIRED }, 401);
    if (limited(user.id)) return J({ error: RETRY }, 429);
    const id = String(user.id), row = await dbGetUser(env, id);
    if (row?.status !== "verified") return J({ error: "کدِ دعوت بعد از ثبت‌نام باز می‌شه." }, 403);
    await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}&status=eq.verified&invite_at=is.null`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ invite_at: new Date().toISOString() }) });
    return J(await card(env, user, await dbGetUser(env, id)));
  } catch (e) { console.error("invite error:", e?.message || "unknown"); return J({ error: RETRY }, 500); }
}

const fa = (n) => Number(n).toLocaleString("fa-IR");
const nameOf = (u) => (u?.first_name || "").trim().slice(0, 40) || "دوست عزیز";
function greeting() {
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tehran", hour: "numeric", hour12: false }).format(new Date())) % 24;
  return h >= 5 && h < 12 ? "صبح بخیر" : h >= 12 && h < 17 ? "سلام" : h >= 17 && h < 21 ? "عصر بخیر" : "شب بخیر";
}
function siteUrl(env) { try { const u = new URL(env.SITE_URL || ""); return u.protocol === "https:" ? u.href : null; } catch { return null; } }
const inviteCode = (id) => Number(id).toString(36).toUpperCase();
function decodeInvite(code) { const n = parseInt(code, 36); return Number.isSafeInteger(n) && n > 0 && inviteCode(n) === String(code).toUpperCase() ? String(n) : null; }
let urlCache = null;
function noteOrigin(env, origin, ctx) {
  if (env.PUBLIC_URL || urlCache === origin || !origin.startsWith("https://")) return;
  urlCache = origin; ctx?.waitUntil?.(kvSet(env, "public_url", origin).catch(() => {}));
}
async function publicUrl(env) {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/$/, "");
  if (urlCache === null) urlCache = (await kvGet(env, "public_url").catch(() => null)) || "";
  return urlCache;
}
let cachedBotName = null;
async function botUsername(env) { return (cachedBotName ||= (await telegramCall(env, "getMe", {})).username); }

function normalizePhone(raw) {
  if (!raw || typeof raw !== "string") return null;
  let phone = raw.trim().replace(/[\s().-]/g, "");
  if (phone.startsWith("00")) phone = `+${phone.slice(2)}`;
  if (/^09\d{9}$/.test(phone)) phone = `+98${phone.slice(1)}`;
  if (/^9\d{9}$/.test(phone)) phone = `+98${phone}`;
  if (/^\d{8,15}$/.test(phone)) phone = `+${phone}`;
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}
function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}
async function telegramCall(env, method, payload) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN is missing");
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(`Telegram API ${method} failed`);
  return data.result;
}
const sendMessage = (env, chatId, text, extra = {}) => telegramCall(env, "sendMessage", { chat_id: chatId, text, ...extra });
const editMessage = (env, chatId, messageId, text) => telegramCall(env, "editMessageText", { chat_id: chatId, message_id: messageId, text, reply_markup: { inline_keyboard: [] } }).catch(() => null);
const answerCallback = (env, id) => telegramCall(env, "answerCallbackQuery", { callback_query_id: id }).catch(() => null);
function supabaseConfig(env) {
  const url = env.SUPABASE_URL?.replace(/\/$/, ""), key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase configuration is missing");
  return { url, key };
}
async function dbRequest(env, path, options = {}) {
  const { url, key } = supabaseConfig(env);
  const headers = { apikey: key, "Content-Type": "application/json", ...(options.headers || {}) };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${url}/rest/v1/${path}`, { ...options, headers });
  if (!response.ok) { console.error("Supabase request failed with HTTP", response.status); throw new Error(`Supabase returned HTTP ${response.status}`); }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
const dbGetUser = async (env, id) => (await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}&select=*`, { method: "GET" }))?.[0] || null;
const dbUpsert = (env, row) => dbRequest(env, `${TABLE}?on_conflict=telegram_user_id`, { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify(row) });
const kvGet = async (env, key) => (await dbRequest(env, `maz_kv?key=eq.${encodeURIComponent(key)}&select=value`, { method: "GET" }))?.[0]?.value ?? null;
const kvSet = (env, key, value) => dbRequest(env, "maz_kv?on_conflict=key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ key, value: String(value), updated_at: new Date().toISOString() }) });

const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function signToken(secret, payload) {
  const body = b64u(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${body}.${b64u(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))))}`;
}
