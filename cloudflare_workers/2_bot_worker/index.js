const TABLE = "maz_waitlist";
const DEFAULT_CHANNEL = "@CaspierChannel";
const SHARE_TEXT = "من جایگاهم را در فهرست انتظار کاسپیر ثبت کردم. از این مسیر مستقیم می‌توانی وارد شوی:";
const SEC = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

export default {
  async fetch(request, env, ctx) {
    const r = await route(request, env, ctx);
    const h = new Headers(r.headers);
    for (const k in SEC) h.set(k, SEC[k]);
    return new Response(r.body, { status: r.status, headers: h });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      pollLoop(env, {}, ctx).catch((e) => console.error("poll error:", e?.message || "unknown"))
    );
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  noteOrigin(env, url.origin, ctx);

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
    if (url.pathname === "/health") {
      return handleHealth(env);
    }
    if (url.pathname === "/api/waitlist") {
      return handleAppWaitlist(request, env);
    }
    return new Response("ok", { status: 200 });
  }

  if (request.method === "POST" && url.pathname === "/api/me") return handleMe(request, env);
  if (request.method === "POST" && url.pathname === "/api/invite") return handleInvite(request, env);
  if (request.method === "POST" && url.pathname === "/api/otp/send") return handleOtpSend(request, env);
  if (request.method === "POST" && url.pathname === "/api/otp/verify") return handleOtpVerify(request, env);
  if (request.method === "POST" && url.pathname === "/api/optout") return handleAppOptOut(request, env);
  if (request.method === "POST" && url.pathname === "/api/poll-now") return handlePollNow(request, env, ctx, url);

  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!env.WEBHOOK_SECRET || !constantTimeEqual(given || "", env.WEBHOOK_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  try {
    await handleUpdate(await request.json(), env, ctx);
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

let chKvCache = null;
let chKvCacheAt = 0;
async function resolveChannelConfig(env) {
  const envVal = env.REQUIRED_CHANNEL ? normalizeChannelRef(env.REQUIRED_CHANNEL) : null;
  let kvVal = chKvCache;
  const now = Date.now();
  if (now - chKvCacheAt >= 30_000) {
    kvVal = await kvGet(env, "required_channel").catch(() => null);
    chKvCache = kvVal;
    chKvCacheAt = now;
  }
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

const channelCache = new Map();
const channelResolvedIdCache = new Map();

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
  const now = Date.now();
  if (!bypassCache) {
    const cached = channelCache.get(key);
    if (cached && cached.exp > now) {
      return { ok: true, status: cached.status, channel: cfg.handle, url: cfg.url };
    }
  }

  const uidArg = /^\d+$/.test(String(userId)) ? Number(userId) : String(userId);
  let targetChat = channelResolvedIdCache.get(cfg.chatId) || cfg.chatId;
  let r = await tgRaw(env, "getChatMember", { chat_id: targetChat, user_id: uidArg }, 8000);

  if (!r.ok && r.code === 400 && /chat not found/i.test(r.desc || "") && targetChat === cfg.chatId) {
    const chatInfo = await tgRaw(env, "getChat", { chat_id: cfg.chatId }, 6000);
    if (chatInfo.ok && chatInfo.result?.id) {
      targetChat = chatInfo.result.id;
      channelResolvedIdCache.set(cfg.chatId, targetChat);
      r = await tgRaw(env, "getChatMember", { chat_id: targetChat, user_id: uidArg }, 8000);
    }
  }

  if (!r.ok && (bypassCache || r.code >= 500 || r.code === 429)) {
    await sleep(r.code === 429 ? Math.min(800, Number(r.retry_after || 1) * 350) : 250);
    r = await tgRaw(env, "getChatMember", { chat_id: targetChat, user_id: uidArg }, 8000);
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
    await sleep(280);
    const retry = await tgRaw(env, "getChatMember", { chat_id: targetChat, user_id: uidArg }, 8000);
    if (retry.ok) r = retry;
  }

  const st = r.result?.status || "";
  if (isActiveMemberStatus(r.result)) {
    if (channelCache.size > 3000) channelCache.clear();
    channelCache.set(key, { status: st, exp: Date.now() + 45_000 });
    return { ok: true, status: st, channel: cfg.handle, url: cfg.url };
  }

  channelCache.delete(key);
  return { ok: false, apiError: false, status: st || "left", channel: cfg.handle, url: cfg.url };
}

async function sendChannelGate(env, chatId, name, customLead = "", memberResult = null, userId = null) {
  const ch = memberResult?.channel || channelHandle(env);
  const url = memberResult?.url || channelUrl(env);
  const lead =
    customLead ||
    `✦ ${name ? `${name}، ` : ""}پیش از ورود به فهرست انتظار کاسپیر`;
  const diagNote =
    memberResult?.apiError && userId && isAdminUser(env, userId)
      ? `\n\n🛠 تشخیص خطای ادمین (${memberResult.code || "ERR"}): ${memberResult.reason}`
      : memberResult?.apiError
        ? "\n\n⚠️ استعلام وضعیت عضویت با تاخیر موقت روبه‌رو شده است؛ چند ثانیه بعد دوباره «بررسی و ادامه» را بزنید."
        : "";
  return sendMessage(
    env,
    chatId,
    `${lead}\n\n` +
      `برای حفظ اصالت حلقهٔ اولیه و دریافت مستقیم اطلاعیه‌های انتشار و نسخهٔ اندروید، عضویت در کانال رسمی کاسپیر پیش‌نیاز ادامهٔ مسیر است:\n\n` +
      `📣 ${ch}\n\n` +
      "پس از عضویت در کانال، دکمهٔ «عضو شدم · بررسی و ادامه» را بزنید تا بلافاصله ادامه دهیم." +
      diagNote,
    {
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [{ text: `✦ عضویت در کانال رسمی (${ch})`, url }],
          [{ text: "✓ عضو شدم · بررسی و ادامه", callback_data: "maz_check_channel" }],
        ],
      },
    }
  );
}

async function handleHealth(env) {
  try {
    const kv = await kvGetMany(env, [
      "bot_mode",
      "bot_poll_at",
      "tg_offset",
      "app_download_url",
      "public_url",
      "required_channel",
    ]).catch(() => ({}));
    if (kv.required_channel !== undefined) {
      chKvCache = kv.required_channel;
      chKvCacheAt = Date.now();
    }
    const mode = kv.bot_mode || env.BOT_MODE || "poll";
    const pollAt = kv.bot_poll_at || null;
    const pollFresh = !!(pollAt && Date.now() - Date.parse(pollAt) < 180_000);
    const cfg = await resolveChannelConfig(env);
    const appUrl =
      validHttpsUrl(kv.app_download_url) || (await resolveAppUrl(env).catch(() => null));
    return J({
      ok: true,
      mode,
      bot_alive: mode === "webhook" || pollFresh,
      poll_at: pollAt,
      offset: Number(kv.tg_offset || 0),
      required_channel: cfg.handle,
      channel_url: cfg.url,
      app_url: appUrl,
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

    if (
      env.ADMIN_SESSION_SECRET &&
      env.ADMIN_SESSION_SECRET.length >= 24 &&
      adminSyncToken
    ) {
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
    const reqBudget = Math.min(25000, Math.max(4000, Number(url?.searchParams?.get("budget") || 24500)));

    if (isAsyncRelay) {
      modeCacheVal = "poll";
      modeCacheAt = Date.now();
      const job = pollLoop(env, { budgetMs: reqBudget, forcePoll: true }, ctx).catch((e) =>
        console.error("poll relay error:", e?.message || "unknown")
      );
      if (ctx?.waitUntil) ctx.waitUntil(job);
      else await job;
      return J({ ok: true, queued: true }, 202);
    }

    await tgRaw(env, "deleteWebhook", { drop_pending_updates: false });
    await kvSet(env, "bot_mode", "poll");
    modeCacheVal = "poll";
    modeCacheAt = Date.now();
    const res = await pollLoop(env, { budgetMs: 8000, maxLoops: 2, timeoutSec: 0, forcePoll: true }, ctx);
    return J({ ok: true, ...res });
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
    const uid = String(u.message?.from?.id || u.callback_query?.from?.id || `u_${u.update_id}`);
    if (!byUser.has(uid)) byUser.set(uid, []);
    byUser.get(uid).push(u);
  }
  let count = 0;
  await Promise.allSettled(
    [...byUser.values()].map(async (userUps) => {
      for (const u of userUps) {
        try {
          await handleUpdate(u, env, ctx);
          count++;
        } catch (e) {
          console.error("update failed:", e?.message || "unknown");
        }
      }
    })
  );
  return count;
}

async function pollLoop(env, opts = {}, ctx = null) {
  if (!env.TELEGRAM_BOT_TOKEN) return { processed: 0, offset: 0, skipped: "no_token" };
  if (activePollPromise) {
    if (opts.forcePoll) {
      await Promise.race([activePollPromise, sleep(1800)]).catch(() => {});
    }
    if (activePollPromise) return { processed: 0, offset: 0, skipped: "busy" };
  }

  const run = (async () => {
    const budget = Number(opts.budgetMs || env.POLL_BUDGET_MS || 24500);
    const maxLoops = Number(opts.maxLoops || 30);
    const t0 = Date.now();
    const deadline = t0 + budget;

    const kv = await kvGetMany(env, [
      "bot_mode",
      "tg_offset",
      "bot_poll_at",
      "public_url",
      "app_download_url",
      "required_channel",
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

    let offset = Number(kv.tg_offset || 0) || 0;
    const initialOffset = offset;
    const lastPollMs = kv.bot_poll_at ? Date.parse(kv.bot_poll_at) : 0;
    let pollMarked = false;
    let cleared = false;
    let loops = 0;
    let processed = 0;

    while (loops < maxLoops && Date.now() < deadline - 2200) {
      loops++;
      const remainSec = Math.floor((deadline - Date.now()) / 1000) - 2;
      const secs =
        opts.timeoutSec !== undefined
          ? Math.max(0, Math.min(8, Number(opts.timeoutSec)))
          : Math.max(0, Math.min(8, remainSec));

      const r = await tgRaw(
        env,
        "getUpdates",
        {
          offset,
          timeout: secs,
          limit: 30,
          allowed_updates: ["message", "callback_query"],
        },
        (secs + 5) * 1000
      );

      if (!r.ok && r.code === 409 && !cleared) {
        cleared = true;
        await tgRaw(env, "deleteWebhook", { drop_pending_updates: false }, 5000);
        continue;
      }
      if (!r.ok) {
        console.error("getUpdates failed:", r.code, r.desc);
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

      processed += await processUpdatesConcurrently(ups, env, ctx);
      pollMarked = true;
      await kvSetMany(env, {
        tg_offset: offset,
        bot_poll_at: new Date().toISOString(),
      }).catch(() => {});
    }

    if (!pollMarked && (!lastPollMs || Date.now() - lastPollMs > 40_000 || offset !== initialOffset)) {
      await kvSetMany(env, {
        ...(offset !== initialOffset ? { tg_offset: offset } : {}),
        bot_poll_at: new Date().toISOString(),
      }).catch(() => {});
    }
    return { processed, offset };
  })();

  activePollPromise = run;
  try {
    return await run;
  } finally {
    if (activePollPromise === run) activePollPromise = null;
  }
}

async function handleUpdate(update, env, ctx = null) {
  if (update.callback_query) return handleCallback(update.callback_query, env, ctx);
  const message = update.message;
  if (!message?.chat?.id || !message.from) return;
  const text = (message.text || "").trim();
  const cmd = (re) => re.test(text);

  if (message.chat.type !== "private") {
    if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i)) {
      await sendMessage(env, message.chat.id, "برای حفظ حریم خصوصی شمارهٔ شما، ثبت‌نام فقط در گفت‌وگوی خصوصی با ربات انجام می‌شود.");
    }
    return;
  }

  if (cmd(/^\/stop(?:@\w+)?(?:\s|$)/i)) return handleStop(message, env);
  if (cmd(/^\/panel(?:@\w+)?(?:\s|$)/i)) return handlePanel(message, env);
  if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i)) return handleStart(message, env, ctx);

  const userId = String(message.from.id);
  const name = nameOf(message.from);
  const bypassCh = /^(?:عضو شدم|تایید|تأیید|بررسی|ادامه|check|verify)$/i.test(text);
  const member = await checkChannelMembership(env, userId, bypassCh);
  if (!member.ok) {
    return sendChannelGate(env, message.chat.id, name, "", member, userId);
  }

  if (cmd(/^\/apk(?:@\w+)?(?:\s|$)/i) || cmd(/^\/app(?:@\w+)?(?:\s|$)/i)) {
    return sendApkCard(env, message.chat.id);
  }

  if (cmd(/^\/site(?:@\w+)?(?:\s|$)/i)) {
    const site = siteUrl(env);
    return sendMessage(
      env,
      message.chat.id,
      site
        ? "✦ وب‌سایت رسمی کاسپیر آمادهٔ نمایش است؛ بدون خروج از تلگرام باز می‌شود:"
        : "✦ وب‌سایت رسمی کاسپیر در حال تکمیل نهایی است و به محض آماده‌شدن اطلاع‌رسانی می‌کنیم.",
      site ? { reply_markup: { inline_keyboard: [[{ text: "باز کردن وب‌سایت کاسپیر", web_app: { url: site } }]] } } : {}
    );
  }

  if (cmd(/^\/(?:me|card)(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? sendHome(env, message.chat.id, u, "🎖️ کارت عضویت، جایگاه لحظه‌ای و نشان‌های فلزی شما آماده است:", ctx)
      : sendMessage(env, message.chat.id, "برای دریافت کارت اختصاصی و جایگاه فهرست انتظار، ابتدا دستور /start را بزنید.");
  }

  if (cmd(/^\/invite(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? revealInvite(env, message.chat.id, u)
      : sendMessage(env, message.chat.id, "🔑 کد دعوت اختصاصی بلافاصله پس از ثبت‌نام باز می‌شود. برای شروع /start را بزنید.");
  }

  if (message.contact) return handleContact(message, env, ctx);

  if (bypassCh) {
    return handleStart(message, env, ctx, member);
  }

  return sendMessage(
    env,
    message.chat.id,
    "✦ برای ادامه یکی از دستورهای سریع زیر را انتخاب کنید:\n\n" +
      "• /start — شروع یا پیگیری ثبت‌نام\n" +
      "• /me — مشاهده کارت و مدال‌های سه‌بعدی\n" +
      "• /invite — دریافت کلید دعوت اختصاصی\n" +
      "• /apk — دریافت اپلیکیشن اندروید کاسپیر"
  );
}

async function sendApkCard(env, chatId) {
  const apk = await resolveAppUrl(env);
  if (!apk) {
    return sendMessage(
      env,
      chatId,
      "📱 نسخهٔ رسمی اپلیکیشن اندروید کاسپیر به‌زودی منتشر می‌شود؛ به محض انتشار همین‌جا اطلاع می‌دهیم."
    );
  }
  return sendMessage(
    env,
    chatId,
    "📱 اپلیکیشن اختصاصی اندروید کاسپیر آمادهٔ نصب است\n\n" +
      "در نسخهٔ بومی اندروید، نشان فلزی سه‌بعدی با فیزیک روان ۶۰ فریم، کارت جایگاه لحظه‌ای و کد دعوت همیشه مستقل و بدون نیاز به باز کردن تلگرام در دسترس شماست.",
    {
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [[{ text: "📱 دریافت و نصب اپلیکیشن اندروید (APK)", url: apk }]],
      },
    }
  );
}

async function sendWelcomeStep(env, chatId, name) {
  return sendMessage(
    env,
    chatId,
    `✦ ${greeting()}، ${name}\n\n` +
      "به جمع اولیهٔ کاسپیر خوش آمدید — فضایی برای کسانی که پیش از همه‌گیر شدن یک جریان، جایگاه خود را می‌سازند.\n\n" +
      "پس از ثبت‌نام، جایگاه اختصاصی‌تان در فهرست انتظار رزرو می‌شود و نخستین نشان فلزی به نام شما ضرب خواهد شد. کل مسیر کمتر از ۳۰ ثانیه زمان می‌برد و اختیار اطلاعاتتان همیشه با شماست.\n\n" +
      "جایگاهتان را ثبت کنیم؟",
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: "✦ بله، جایگاهم را ثبت کن", callback_data: "maz_register" }],
          [{ text: "فعلاً نه", callback_data: "maz_decline" }],
        ],
      },
    }
  );
}

async function sendRequestContactPrompt(env, chatId, name) {
  return sendMessage(
    env,
    chatId,
    `✦ ${name}، ۸۰٪ مسیر را آمده‌اید\n\n` +
      "تنها یک لمس باقی مانده است: با دکمهٔ پایین، شمارهٔ همراه حساب تلگرام خود را تأیید کنید تا جایگاه شما به نام خودتان قفل شود و ورود به اپلیکیشن اندروید برایتان باز بماند.\n\n" +
      "🔒 شمارهٔ شما محرمانه می‌ماند و هر زمان بخواهید با /stop به‌طور کامل پاک می‌شود.",
    {
      reply_markup: {
        keyboard: [[{ text: "📱 ارسال و تأیید شماره من", request_contact: true }]],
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

  const [existing, member] = await Promise.all([
    dbGetUser(env, userId),
    precheckedMember ? Promise.resolve(precheckedMember) : checkChannelMembership(env, userId),
  ]);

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

  // Mandatory channel gate for ALL users (including previously verified members)
  if (!member.ok) {
    await upsertPromise;
    return sendChannelGate(env, chatId, name, "", member, userId);
  }

  await upsertPromise;

  if (existing?.status === "verified") {
    return sendHome(
      env,
      chatId,
      existing,
      `✦ ${greeting()}، ${name}\n\nجایگاه شما در فهرست انتظار کاسپیر محفوظ است و نشان‌هایتان فعال مانده‌اند. به محض گشایش دسترسی عمومی، نخستین دعوت‌نامه مستقیماً برای شما می‌آید.`,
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

  if (data === "maz_check_channel") {
    const [member, u] = await Promise.all([
      checkChannelMembership(env, userId, true),
      dbGetUser(env, userId),
    ]);
    if (!member.ok) {
      const msgText = member.apiError
        ? isAdminUser(env, userId)
          ? `خطای تلگرام (${member.channel}): ${member.reason}`
          : "استعلام عضویت موقتاً با تاخیر روبه‌رو شد؛ چند ثانیه بعد دوباره بررسی را بزنید."
        : `هنوز عضویت شما در ${member.channel} ثبت نشده است. ابتدا روی دکمهٔ عضویت بزنید و پس از پیوستن دوباره بررسی کنید.`;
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

    const ansPromise = answerCallback(env, cb.id, "عضویت شما تأیید شد ✓", false);
    const editPromise = cb.message?.message_id
      ? editMessage(env, chatId, cb.message.message_id, `✓ عضویت شما در کانال رسمی کاسپیر (${member.channel}) تأیید شد.`)
      : Promise.resolve();

    let nextStepPromise;
    if (u?.status === "verified") {
      nextStepPromise = sendHome(
        env,
        chatId,
        u,
        `✦ ${greeting()}، ${name}\n\nخوش برگشتید! جایگاه شما در فهرست انتظار امن است و کارتتان آمادهٔ نمایش است.`,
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

  if (data === "maz_decline") {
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
    return editMessage(
      env,
      chatId,
      cb.message.message_id,
      "انتخاب شما کاملاً محترم است.\n\nهیچ پیامی برایتان ارسال نخواهد شد. هر زمان مایل بودید، با /start می‌توانید دوباره وارد شوید."
    );
  }

  const [, member] = await Promise.all([
    answerCallback(env, cb.id),
    checkChannelMembership(env, userId),
  ]);
  if (!member.ok) {
    return sendChannelGate(env, chatId, name, "", member, userId);
  }

  if (data === "maz_invite") {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? revealInvite(env, chatId, u)
      : sendMessage(env, chatId, "🔑 کد دعوت اختصاصی پس از ثبت‌نام باز می‌شود. برای شروع /start را بزنید.");
  }

  if (data === "maz_register") {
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
      editMessage(env, chatId, cb.message.message_id, "✦ گام نخست ثبت شد."),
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
      "برای حفظ امنیت حساب، فقط شمارهٔ متصل به همین اکانت تلگرام پذیرفته می‌شود. لطفاً از دکمهٔ «ارسال و تأیید شماره من» در پایین صفحه استفاده کنید.",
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
    return sendMessage(env, chatId, "برای شروع ثبت‌نام، لطفاً دستور /start را ارسال کنید.", {
      reply_markup: { remove_keyboard: true },
    });
  }

  const phone = normalizePhone(contact.phone_number);
  if (!phone) {
    return sendMessage(
      env,
      chatId,
      "شماره به‌درستی خوانده نشد. لطفاً یک بار دیگر با دکمهٔ «ارسال و تأیید شماره من» امتحان کنید."
    );
  }

  const now = new Date().toISOString();
  const done = await dbRequest(
    env,
    `${TABLE}?telegram_user_id=eq.${encodeURIComponent(userId)}&status=in.(awaiting_contact,awaiting_otp)`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        phone_number: phone,
        status: "verified",
        verified_at: now,
        consent_at: row.consent_at || now,
        updated_at: now,
      }),
    }
  );
  if (!done?.length) return;

  const [pos, total] = await Promise.all([
    dbCount(env, `status=eq.verified&verified_at=lte.${encodeURIComponent(now)}`),
    dbCount(env, "status=eq.verified"),
  ]).catch(() => [0, 0]);

  await sendMessage(
    env,
    chatId,
    `✦ ${name}، جایگاه شما در کاسپیر تثبیت شد\n\n` +
      (pos
        ? `جایگاه فعلی: ${fa(pos)} از ${fa(total)} عضو تأییدشده\n` +
          (pos <= 100
            ? "🎖️ نشان کمیاب «پیش‌گام» (ویژهٔ ۱۰۰ عضو نخست) هم‌زمان با نشان «عضو کاسپیر» به نام شما ضرب شد.\n\n"
            : "🎖️ نخستین نشان فلزی شما («عضو کاسپیر») هم‌اکنون فعال شد.\n\n")
        : "🎖️ نخستین نشان فلزی شما («عضو کاسپیر») هم‌اکنون فعال شد.\n\n") +
      "دیگر نیازی به پیگیری نیست؛ به‌محض آماده‌شدن دسترسی، نخستین دعوت‌نامه مستقیماً برای شما ارسال خواهد شد.",
    { reply_markup: { remove_keyboard: true } }
  );

  const homePromise = sendHome(env, chatId, { ...done[0] }, "گذرنامهٔ صف انتظار، نشان‌های سه‌بعدی و نسخهٔ اندروید اینجاست:", ctx);
  const cipherPromise = sendMessage(
    env,
    chatId,
    "🔑 یک رمز اختصاصی در پشت صحنه به نام شما ثبت شده است\n\n" +
      "در لایهٔ داخلی کاسپیر، کلیدهای دعوت محدود برای جمع نخست تعریف شده‌اند. کسانی که حلقهٔ اولیه را با افراد درست گسترش دهند، در زمان گشایش دسترسی امتیاز و نشان‌هایی می‌گیرند که به‌سادگی قابل جبران نیست.\n\n" +
      "کد اختصاصیتان را می‌بینید؟",
    { reply_markup: { inline_keyboard: [[{ text: "🔑 گشودن کد دعوت اختصاصی", callback_data: "maz_invite" }]] } }
  );
  const refPromise = row.referred_by
    ? (async () => {
        const n = await dbCount(
          env,
          `referred_by=eq.${encodeURIComponent(row.referred_by)}&status=eq.verified`
        ).catch(() => 0);
        const MS = {
          1: "🎖️ نشان «هم‌مسیر» در کلکسیون شما باز شد.",
          5: "🎖️ نشان «شاخص» برای حلقهٔ ۵ نفرهٔ شما ضرب شد.",
          10: "🎖️ عالی‌ترین نشان طلایی «ستاره» به نام شما ثبت شد.",
        };
        await sendMessage(
          env,
          row.referred_by,
          `✦ خبر خوش: یکی از همراهانی که دعوت کردید هم‌اکنون در کاسپیر تأیید شد.\n` +
            (n ? `تا اینجا ${fa(n)} عضو تأییدشده از مسیر شما پیوسته‌اند.` : "") +
            (MS[n] ? `\n\n${MS[n]}` : "")
        ).catch(() => null);
      })()
    : Promise.resolve();

  await Promise.allSettled([homePromise, cipherPromise, refPromise]);
}

async function homeRows(env) {
  const [base, apk] = await Promise.all([publicUrl(env), resolveAppUrl(env)]);
  const site = siteUrl(env);
  const rows = [];
  if (base.startsWith("https://")) {
    rows.push([{ text: "🎖️ کارت عضویت و مدال‌های سه‌بعدی", web_app: { url: `${base}/app` } }]);
  }
  if (apk) {
    rows.push([{ text: "📱 دریافت اپلیکیشن اندروید (APK)", url: apk }]);
  }
  if (site) {
    rows.push([{ text: "وب‌سایت رسمی کاسپیر", web_app: { url: site } }]);
  }
  return rows;
}

const menuSyncedUsers = new Set();
async function sendHome(env, chatId, row, text, ctx = null) {
  const [base, rows] = await Promise.all([publicUrl(env), homeRows(env)]);
  if (base.startsWith("https://") && !menuSyncedUsers.has(String(chatId))) {
    if (menuSyncedUsers.size > 4000) menuSyncedUsers.clear();
    menuSyncedUsers.add(String(chatId));
    const menuJob = telegramCall(env, "setChatMenuButton", {
      chat_id: chatId,
      menu_button: { type: "web_app", text: "کارت من", web_app: { url: `${base}/app` } },
    }).catch(() => null);
    if (ctx?.waitUntil) ctx.waitUntil(menuJob);
  }
  if (!row.invite_at) rows.push([{ text: "🔑 گشودن کد دعوت اختصاصی", callback_data: "maz_invite" }]);
  return sendMessage(env, chatId, text, {
    disable_web_page_preview: true,
    ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}),
  });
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
        text: "✦ ارسال دعوت‌نامه برای همراهان",
        url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(SHARE_TEXT)}`,
      },
    ]);
  }
  rows.push(...(await homeRows(env)));
  return sendMessage(
    env,
    chatId,
    `🔑 رمز دعوت اختصاصی شما:\n\n` +
      `<code>CSP-${code}</code>\n\n` +
      (link ? `پیوند مستقیم:\n${link}\n\n` : "") +
      "هر همراهی که از این مسیر وارد شود به نام شما ثبت خواهد شد." +
      (first ? "\n\n🎖️ نشان «کاشف» هم‌اکنون در کلکسیون شما گشوده شد." : ""),
    { parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } }
  );
}

async function handleStop(message, env) {
  const userId = String(message.from.id);
  const existing = await dbGetUser(env, userId).catch(() => null);
  const nextVer = Number(existing?.session_version || 1) + 1;
  await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      first_name: null,
      username: null,
      phone_number: null,
      otp_hash: null,
      otp_expires_at: null,
      attempts: 0,
      consent_at: null,
      verified_at: null,
      invite_at: null,
      session_version: nextVer,
      status: "declined",
      updated_at: new Date().toISOString(),
    }),
  });
  await sendMessage(
    env,
    message.chat.id,
    "درخواست شما انجام شد.\n\nنام و شمارهٔ شما به‌طور کامل از فهرست پاک شد و دیگر پیامی ارسال نمی‌شود. هر زمان خواستید برگردید، با /start دوباره خوش‌آمدید.",
    { reply_markup: { remove_keyboard: true } }
  );
}

async function handlePanel(message, env) {
  const ids = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!ids.includes(String(message.from.id))) return;
  if (!env.ADMIN_URL || !env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return sendMessage(
      env,
      message.chat.id,
      "ADMIN_URL یا ADMIN_SESSION_SECRET (حداقل ۳۲ نویسه) تنظیم نشده است."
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
    `✦ پنل مدیریت کاسپیر آماده است.\n\nبرای باز کردن در مرورگر، این لینک ۵ دقیقه اعتبار دارد و فقط متعلق به شماست:\n${base}/login?t=${token}`,
    {
      disable_web_page_preview: true,
      ...(base.startsWith("https://")
        ? { reply_markup: { inline_keyboard: [[{ text: "باز کردن پنل مدیریت", web_app: { url: base } }]] } }
        : {}),
    }
  );
}

// ============================================================================
// Android App Hardened API Routes (Zero Keys in Client APK)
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

    // Channel gate enforced before issuing OTP too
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
      "<b>🔑 کد ورود به اپلیکیشن کاسپیر</b>\n\n" +
      `کد یک‌بارمصرف: <code>${otp}</code>\n` +
      "اعتبار این کد ۳ دقیقه است. اگر شما درخواست نداده‌اید، این پیام را نادیده بگیرید.";

    try {
      await telegramCall(env, "sendMessage", {
        chat_id: row.telegram_user_id,
        text: tgText,
        parse_mode: "HTML",
      });
    } catch (tgErr) {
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
      return J({ error: "شماره یا کد تأیید ۶ رقمی نامعتبر است." }, 400);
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
      return J({ error: "کد تأیید منقضی شده است. لطفاً دوباره درخواست کد بدهید." }, 400);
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
    await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(String(row.telegram_user_id))}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        otp_hash: null,
        otp_expires_at: null,
        attempts: 0,
        status: "verified",
        consent_at: row.consent_at || now,
        verified_at: row.verified_at || now,
        updated_at: now,
      }),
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

async function buildAppWaitlistPayload(env, row, member, appUrl) {
  const id = String(row.telegram_user_id);
  const status = row.status || "verified";
  let pos = 0;
  let total = 0;
  let refs = 0;
  if (status === "verified") {
    const mine = encodeURIComponent(row.verified_at || row.updated_at || new Date().toISOString());
    [pos, total, refs] = await Promise.all([
      dbCount(env, `status=eq.verified&verified_at=lte.${mine}`),
      dbCount(env, "status=eq.verified"),
      dbCount(env, `referred_by=eq.${encodeURIComponent(id)}&status=eq.verified`),
    ]);
    pos = Math.max(1, pos);
    total = Math.max(pos, total);
  }

  const invited = !!row.invite_at;
  const code = inviteCode(id);
  const bot = await botUsername(env).catch(() => null);
  const nextMilestone = [1, 5, 10].find((x) => x > refs) || null;
  const c = { verified: status === "verified", position: pos, referrals: refs, invited };

  return {
    ok: true,
    channel_required: false,
    channel_handle: member.channel,
    channel_url: member.url,
    telegram_user_id: id,
    phone_number: row.phone_number || null,
    name: row.first_name || "عضو کاسپیر",
    username: row.username || null,
    status,
    position: pos,
    total_verified: total,
    referrals: refs,
    next_milestone: nextMilestone,
    joined_iso: row.verified_at || row.created_at || null,
    invite_revealed: invited,
    invite_code: `CSP-${code}`,
    invite_link: bot ? `https://t.me/${bot}?start=ref_${code}` : null,
    site_url: siteUrl(env),
    app_url: appUrl,
    medals: MEDALS.map((m) => ({ id: m.id, unlocked: !!m.test(c), hint: m.hint })),
  };
}

async function handleAppWaitlist(request, env) {
  try {
    const row = await authenticateAppSession(request, env);
    if (!row) return J({ error: "نشست شما منقضی یا لغو شده است؛ لطفاً دوباره وارد شوید." }, 401);

    const id = String(row.telegram_user_id);
    if (limited(`app:${id}`)) return J({ error: RETRY }, 429);

    const bypass = new URL(request.url).searchParams.get("check") === "1";
    const [member, appUrl] = await Promise.all([
      checkChannelMembership(env, id, bypass),
      resolveAppUrl(env).catch(() => null),
    ]);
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
        site_url: siteUrl(env),
        app_url: appUrl,
      });
    }

    return J(await buildAppWaitlistPayload(env, row, member, appUrl));
  } catch (e) {
    console.error("api/waitlist error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

async function handleAppOptOut(request, env) {
  try {
    const row = await authenticateAppSession(request, env);
    if (!row) return J({ error: "نشست نامعتبر است." }, 401);
    const id = String(row.telegram_user_id);
    const nextVer = Number(row.session_version || 1) + 1;

    await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        first_name: null,
        username: null,
        phone_number: null,
        otp_hash: null,
        otp_expires_at: null,
        attempts: 0,
        consent_at: null,
        verified_at: null,
        invite_at: null,
        session_version: nextVer,
        status: "declined",
        updated_at: new Date().toISOString(),
      }),
    });

    await sendMessage(
      env,
      id,
      "درخواست انصراف شما از طریق اپلیکیشن ثبت شد و نام و شماره‌تان از فهرست انتظار پاک شد. هر زمان بخواهید با /start می‌توانید دوباره برگردید."
    ).catch(() => null);

    return J({ ok: true, status: "declined", message: "اطلاعات شما با موفقیت پاک‌سازی شد." });
  } catch (e) {
    console.error("api/optout error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

// ============================================================================
// Mini App Endpoints & Shared Helpers
// ============================================================================

const MEDALS = [
  { id: "member", test: (c) => c.verified, hint: "عضو فهرست انتظار کاسپیر شوید" },
  { id: "pioneer", test: (c) => c.position > 0 && c.position <= 100, hint: "در میان ۱۰۰ جایگاه نخست صف قرار بگیرید" },
  { id: "explorer", test: (c) => c.invited, hint: "رمز دعوت اختصاصی خود را بگشایید" },
  { id: "companion", test: (c) => c.referrals >= 1, hint: "نخستین همراه را با پیوند اختصاصی دعوت کنید" },
  { id: "bright", test: (c) => c.referrals >= 5, hint: "۵ عضو تأییدشده را از مسیر خود بیاورید" },
  { id: "star", test: (c) => c.referrals >= 10, hint: "۱۰ عضو تأییدشده را به جمع کاسپیر دعوت کنید" },
];
const MAX_AGE = 10800;

async function hmacRaw(key, msg) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", k, typeof msg === "string" ? new TextEncoder().encode(msg) : msg)
  );
}

async function verifyInitData(env, raw) {
  if (!env.TELEGRAM_BOT_TOKEN || !raw || raw.length > 4096) return null;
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

const hits = new Map();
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
  } catch {
    // Fallback gracefully to in-memory limiter if KV read/write fails momentarily
  }
  return false;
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
const EXPIRED = "نشستت منقضی شده؛ مینی‌اپ رو ببند و دوباره باز کن.";
const RETRY = "ارتباط قطع شد؛ چند ثانیه بعد دوباره امتحان کن.";

async function card(env, user, row) {
  const id = String(user.id);
  const appUrl = await resolveAppUrl(env).catch(() => null);
  const out = {
    name: user.first_name || "",
    status: row?.status || "none",
    position: 0,
    total: 0,
    referrals: 0,
    medals: [],
    invite: { revealed: false },
    ...(appUrl ? { app_url: appUrl } : {}),
  };
  if (row?.status !== "verified") return out;

  const mine = encodeURIComponent(row.verified_at || row.updated_at || new Date().toISOString());
  [out.position, out.total, out.referrals] = await Promise.all([
    dbCount(env, `status=eq.verified&verified_at=lte.${mine}`),
    dbCount(env, "status=eq.verified"),
    dbCount(env, `referred_by=eq.${encodeURIComponent(id)}&status=eq.verified`),
  ]);
  out.joined = row.verified_at;
  const c = { verified: true, position: out.position, referrals: out.referrals, invited: !!row.invite_at };
  out.medals = MEDALS.map((m) => ({ id: m.id, unlocked: !!m.test(c), hint: m.hint }));
  out.next = [1, 5, 10].find((x) => x > out.referrals) || null;
  if (row.invite_at) {
    out.invite = { revealed: true, code: `CSP-${inviteCode(id)}` };
    const b = await botUsername(env).catch(() => null);
    if (b) out.invite.link = `https://t.me/${b}?start=ref_${inviteCode(id)}`;
  }
  const site = siteUrl(env);
  if (site) out.site = site;
  return out;
}

async function handleMe(request, env) {
  try {
    const user = await verifyInitData(env, await request.text());
    if (!user?.id) return J({ error: EXPIRED }, 401);
    if (limited(user.id)) return J({ error: RETRY }, 429);

    const bypass = new URL(request.url).searchParams.get("check") === "1";
    const [member, row] = await Promise.all([
      checkChannelMembership(env, user.id, bypass),
      dbGetUser(env, String(user.id)),
    ]);
    if (!member.ok) {
      const appUrl = await resolveAppUrl(env).catch(() => null);
      return J({
        name: user.first_name || "",
        status: "channel_required",
        channel_handle: member.channel,
        channel_url: member.url,
        ...(member.apiError ? { channel_error: member.reason } : {}),
        ...(appUrl ? { app_url: appUrl } : {}),
      });
    }

    return J(await card(env, user, row));
  } catch (e) {
    console.error("me error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
}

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
      user = { id, first_name: row.first_name || "" };
    } else {
      user = await verifyInitData(env, await request.text());
      if (!user?.id) return J({ error: EXPIRED }, 401);
      id = String(user.id);
      row = await dbGetUser(env, id);
    }

    if (limited(isAppBearer ? `app:${id}` : id)) return J({ error: RETRY }, 429);

    const [member, appUrl] = await Promise.all([
      checkChannelMembership(env, id, true),
      isAppBearer ? resolveAppUrl(env).catch(() => null) : Promise.resolve(null),
    ]);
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

    if (row?.status !== "verified") return J({ error: "کدِ دعوت بعد از ثبت‌نام باز می‌شه." }, 403);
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
    if (isAppBearer) {
      return J(await buildAppWaitlistPayload(env, updatedRow, member, appUrl));
    }
    return J(await card(env, user, updatedRow));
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
    ? `https://github.com/${repoClean}/releases/download/latest-apk/Casper-Waitlist-Release.apk`
    : null;
  const fromEnv = validHttpsUrl(env.APP_DOWNLOAD_URL) || repoRelease;
  const now = Date.now();
  if (now - appUrlCacheAt < 30_000 && appUrlCache !== undefined) {
    return appUrlCache || fromEnv || null;
  }
  const fromKv = await kvGet(env, "app_download_url").catch(() => null);
  appUrlCache = validHttpsUrl(fromKv);
  appUrlCacheAt = now;
  return appUrlCache || fromEnv || null;
}

const inviteCode = (id) => {
  try {
    const b = BigInt(String(id).trim());
    return b > 0n ? b.toString(36).toUpperCase() : "";
  } catch {
    return Number(id).toString(36).toUpperCase();
  }
};

function decodeInvite(code) {
  const clean = String(code || "")
    .trim()
    .replace(/^CSP-/i, "")
    .toUpperCase();
  if (!/^[A-Z0-9]{1,16}$/.test(clean)) return null;
  const n = parseInt(clean, 36);
  if (Number.isSafeInteger(n) && n > 0 && inviteCode(n) === clean) return String(n);
  return null;
}

let urlCache = null;
function noteOrigin(env, origin, ctx) {
  if (env.PUBLIC_URL || urlCache === origin || !origin.startsWith("https://")) return;
  urlCache = origin;
  ctx?.waitUntil?.(kvSet(env, "public_url", origin).catch(() => {}));
}

async function publicUrl(env) {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/$/, "");
  if (urlCache === null) urlCache = (await kvGet(env, "public_url").catch(() => null)) || "";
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
    set.add(normalized.slice(1)); // 989...
    set.add("0" + normalized.slice(3)); // 09...
    set.add("00" + normalized.slice(1)); // 00989...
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

async function readBoundedText(request, maxBytes) {
  const txt = await request.text();
  if (txt.length > maxBytes) return null;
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
  const headers = { apikey: key, "Content-Type": "application/json", ...(options.headers || {}) };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const sig = fetchTimeoutSignal(9000);
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers,
    ...(sig && !options.signal ? { signal: sig } : {}),
  });
  if (!response.ok) {
    console.error("Supabase request failed with HTTP", response.status);
    throw new Error(`Supabase returned HTTP ${response.status}`);
  }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

const dbGetUser = async (env, id) =>
  (await dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}&select=*`, { method: "GET" }))?.[0] ||
  null;
const dbUpsert = (env, row) =>
  dbRequest(env, `${TABLE}?on_conflict=telegram_user_id`, {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(row),
  });
const kvGet = async (env, key) =>
  (await dbRequest(env, `maz_kv?key=eq.${encodeURIComponent(key)}&select=value`, { method: "GET" }))?.[0]?.value ??
  null;
async function kvGetMany(env, keys) {
  if (!keys.length) return {};
  const list = keys.map((k) => encodeURIComponent(k)).join(",");
  const rows = (await dbRequest(env, `maz_kv?key=in.(${list})&select=key,value`, { method: "GET" })) || [];
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}
const kvSet = (env, key, value) =>
  dbRequest(env, "maz_kv?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key, value: String(value), updated_at: new Date().toISOString() }),
  });
async function kvSetMany(env, entries) {
  const now = new Date().toISOString();
  const body = Object.entries(entries).map(([key, value]) => ({
    key,
    value: String(value),
    updated_at: now,
  }));
  if (!body.length) return;
  return dbRequest(env, "maz_kv?on_conflict=key", {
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
<meta name="theme-color" content="#050607">
<title>کاسپیر · گذرنامه انتظار</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700&family=Space+Grotesk:wght@500;700&family=Vazirmatn:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
:root{
  --bg:#06080B;
  --tx:#F4F7FC;
  --tx2:#C7D0DF;
  --mu:#8A95AA;
  --pn:rgba(15,20,30,.86);
  --pn2:rgba(21,28,42,.92);
  --bd:rgba(255,255,255,.11);
  --bd-top:rgba(255,255,255,.24);
  --sap:#1657F5;
  --ice:#8DB2FF;
  --gold:#F2C15A;
  --ok:#4FCB82;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;height:100%;background:var(--bg);color:var(--tx);overflow:hidden}
body{
  font:15px/1.85 "Vazirmatn",system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;
  font-feature-settings:"ss01","tnum";
}
.bg{
  position:fixed;inset:-8%;pointer-events:none;z-index:0;
  background:
    radial-gradient(60% 42% at 50% 14%, rgba(22,87,245,.25) 0%, rgba(22,87,245,.07) 44%, rgba(6,8,11,0) 76%),
    radial-gradient(52% 38% at 86% 84%, rgba(141,178,255,.11) 0%, rgba(6,8,11,0) 72%),
    radial-gradient(46% 34% at 12% 70%, rgba(22,87,245,.09) 0%, rgba(6,8,11,0) 70%),
    linear-gradient(180deg,#050607 0%,#080C15 55%,#06080B 100%);
  animation:drift 34s ease-in-out infinite alternate;
}
@keyframes drift{
  from{transform:scale(1.02) translate3d(-1%,0,0)}
  to{transform:scale(1.09) translate3d(1%,-1%,0)}
}
#sp{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:3}
main{
  position:relative;z-index:2;height:100%;display:flex;flex-direction:column;align-items:center;
  padding:max(16px,env(safe-area-inset-top)) 16px max(24px,env(safe-area-inset-bottom));
  overflow-y:auto;-webkit-overflow-scrolling:touch;
}
.headbar{
  width:100%;max-width:460px;display:flex;align-items:center;justify-content:space-between;
  padding:2px 4px 0;direction:ltr;
}
.brand{
  font-family:"Space Grotesk",sans-serif;font-size:13px;letter-spacing:.42em;
  color:var(--ice);font-weight:700;
}
.edition{
  font-family:"JetBrains Mono",monospace;font-size:10px;letter-spacing:.18em;
  color:var(--mu);padding:3px 9px;border-radius:99px;
  border:1px solid rgba(141,178,255,.22);background:rgba(22,87,245,.08);
}
.stage-wrap{
  position:relative;width:min(62vw,248px);aspect-ratio:1;margin:8px 0 4px;flex:none;
  display:grid;place-items:center;
}
.dial-ring{
  position:absolute;inset:8%;border-radius:50%;pointer-events:none;
  border:1px solid rgba(141,178,255,.16);
  box-shadow:inset 0 0 28px rgba(22,87,245,.12);
}
.dial-ring::before{
  content:"";position:absolute;inset:-10px;border-radius:50%;
  border:1px dashed rgba(255,255,255,.08);
}
#gl{position:relative;z-index:1;width:100%;height:100%;display:block;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none}
#ui{width:100%;max-width:460px;display:flex;flex-direction:column;align-items:center}
h1{font-size:clamp(21px,5.8vw,26px);line-height:1.5;margin:.15em 0 0;text-align:center;font-weight:800;text-wrap:balance;letter-spacing:-.01em}
.sub{color:var(--tx2);text-align:center;max-width:25em;margin:.4em 0 1.05em;text-wrap:balance;font-size:14px}
.sec{
  position:relative;width:100%;margin-top:12px;padding:16px 18px;border-radius:22px;
  background:linear-gradient(175deg,var(--pn2) 0%,var(--pn) 100%);
  border:1px solid var(--bd);
  border-top-color:var(--bd-top);
  backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);
  box-shadow:0 16px 40px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.06);
}
.passport{
  display:grid;grid-template-columns:1fr 1px 1fr;gap:0;align-items:center;padding:16px 14px;
}
.pcol{display:flex;flex-direction:column;align-items:center;text-align:center;padding:2px 6px}
.pdiv{width:1px;height:68px;background:linear-gradient(180deg,transparent,rgba(255,255,255,.16),transparent)}
.eyebrow{
  font-family:"JetBrains Mono",monospace;font-size:10px;letter-spacing:.18em;color:var(--ice);
  text-transform:uppercase;direction:ltr;margin-bottom:4px;opacity:.9;
}
.sec h3{margin:0 0 6px;font-size:15.5px;font-weight:700;color:var(--tx)}
.sec p,.of{margin:0;color:var(--tx2);font-size:13.5px;text-wrap:pretty}
.sec small{color:var(--mu);display:block;font-size:12px;font-weight:500}
.num{
  font-family:"Vazirmatn",sans-serif;font-size:31px;font-weight:800;
  font-variant-numeric:tabular-nums;line-height:1.25;color:var(--tx);margin:2px 0;
}
.num.ice{color:var(--ice)}
.passport-bar{grid-column:1 / -1;padding:12px 4px 0}
.link{
  direction:ltr;text-align:left;font:500 12.5px/1.65 "JetBrains Mono",ui-monospace,monospace;
  color:#D4DCEB;background:#070A10;border:1px solid rgba(255,255,255,.1);
  border-radius:12px;padding:10px 12px;margin:10px 0;overflow-wrap:anywhere;word-break:break-all;
}
.code{
  direction:ltr;text-align:center;font:700 23px/1.45 "JetBrains Mono",ui-monospace,monospace;
  letter-spacing:.18em;margin:10px 0;padding:12px 14px;border-radius:14px;
  background:linear-gradient(180deg,#0A0F1A 0%,#06080D 100%);
  border:1px solid rgba(141,178,255,.32);color:var(--ice);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.06);overflow-wrap:anywhere;
}
.btns{display:flex;gap:8px;margin-top:10px}
button{
  flex:1;font:inherit;font-weight:700;font-size:14px;color:#fff;
  background:linear-gradient(180deg,#2464FF 0%,#144FE0 100%);
  border:1px solid rgba(141,178,255,.35);border-radius:14px;
  padding:12px 14px;min-height:48px;cursor:pointer;
  box-shadow:0 8px 22px rgba(22,87,245,.28),inset 0 1px 0 rgba(255,255,255,.22);
}
button.g{
  background:rgba(255,255,255,.04);color:var(--tx);
  border:1px solid var(--bd);box-shadow:inset 0 1px 0 rgba(255,255,255,.06);
}
button.apk{
  background:linear-gradient(135deg,#1657F5 0%,#2E73FF 100%);
  border:1px solid rgba(141,178,255,.45);
  box-shadow:0 10px 26px rgba(22,87,245,.34),inset 0 1px 0 rgba(255,255,255,.25);
}
button:active{opacity:.86;transform:scale(.99)}
button:focus-visible{outline:2px solid var(--ice);outline-offset:2px}
.foot{color:var(--mu);font-size:12px;margin:12px 0 2px;text-align:center;text-wrap:balance}
.tag{
  margin:14px 0 4px;color:#7C879C;font-family:"Space Grotesk",sans-serif;
  font-size:11px;letter-spacing:.32em;direction:ltr;text-align:center;flex:none;font-weight:600;
}
.bar{height:6px;background:#090D16;border-radius:99px;overflow:hidden;border:1px solid rgba(255,255,255,.05)}
.bar i{display:block;height:100%;background:linear-gradient(90deg,var(--sap),var(--ice));border-radius:99px;transition:width 1s cubic-bezier(.2,.8,.2,1)}
.in{animation:in .55s ease both}
@keyframes in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.mhead{display:flex;justify-content:space-between;align-items:center;gap:8px}
.pill{
  font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--ice);
  background:rgba(22,87,245,.16);border:1px solid rgba(141,178,255,.38);
  border-radius:99px;padding:2px 11px;
}
.pill.gold{color:var(--gold);background:rgba(242,193,90,.11);border-color:rgba(242,193,90,.35)}
.pill.ok{color:var(--ok);background:rgba(79,203,130,.12);border-color:rgba(79,203,130,.36)}
.mgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px 8px;margin:14px 0 4px}
.mt{
  background:linear-gradient(180deg,rgba(12,16,25,.9) 0%,rgba(8,11,17,.92) 100%);
  border:1px solid rgba(255,255,255,.08);border-radius:16px;
  color:var(--tx);min-height:48px;padding:8px 4px 10px;box-shadow:none;
  display:flex;flex-direction:column;align-items:center;gap:4px;font-weight:600;
}
.mt canvas{width:100%;max-width:92px;aspect-ratio:1;display:block}
.mt span{font-size:12px;text-align:center;text-wrap:balance}
.mt.lock{border-color:rgba(255,255,255,.04);opacity:.82}
.mt.lock span{color:var(--mu)}
.apk-card{
  background:linear-gradient(155deg,rgba(22,87,245,.18) 0%,rgba(14,19,30,.94) 60%);
  border:1px solid rgba(141,178,255,.34);border-top-color:rgba(195,216,255,.45);
}
.gate-card{
  background:linear-gradient(160deg,rgba(22,87,245,.15) 0%,rgba(14,19,29,.95) 68%);
  border:1px solid rgba(141,178,255,.36);border-top-color:rgba(255,255,255,.28);
}
.ch-handle{
  direction:ltr;text-align:center;font:700 17px/1.4 "JetBrains Mono",monospace;
  color:var(--ice);background:#070A10;border:1px solid rgba(141,178,255,.28);
  border-radius:12px;padding:10px 12px;margin:12px 0;
}
#sheet{position:fixed;inset:0;z-index:10;background:rgba(2,4,8,.90);backdrop-filter:blur(10px);display:flex;align-items:flex-end;justify-content:center}
#sheet[hidden]{display:none}
.sh{
  width:100%;max-width:460px;background:linear-gradient(180deg,#161D2C 0%,#0E131E 100%);
  border-top:1px solid var(--bd-top);border-radius:28px 28px 0 0;
  padding:16px 20px max(24px,env(safe-area-inset-bottom));text-align:center;animation:up .32s ease both;
}
@keyframes up{from{transform:translateY(30px);opacity:0}to{transform:none;opacity:1}}
.sh-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
#mc{width:min(64vw,252px);aspect-ratio:1;touch-action:none;cursor:grab;display:block;margin:0 auto}
.sh h3{margin:4px 0 0;font-size:21px;font-weight:800}
.sh p{margin:8px auto 16px;color:var(--tx2);font-size:14px;max-width:24em;text-wrap:balance}
@media (prefers-reduced-motion:reduce){.bg,.in,.sh{animation:none!important}.bar i{transition:none}}
@media (max-height:660px){.stage-wrap{width:min(44vw,176px)}}
</style>
</head>
<body>
<div class="bg"></div>
<canvas id="sp"></canvas>
<main>
<div class="headbar">
  <span class="brand">CASPIER</span>
  <span class="edition">OBSIDIAN EDITION</span>
</div>
<div class="stage-wrap">
  <div class="dial-ring"></div>
  <canvas id="gl" aria-label="نشان سه‌بعدی فلزی کاسپیر"></canvas>
</div>
<div id="ui"></div>
<div class="tag">BEYOND THE VISIBLE</div>
</main>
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
<noscript><p style="position:fixed;inset:auto 0 40% 0;text-align:center">برای نمایش، جاوااسکریپت لازم است.</p></noscript>
<script>
(function () {
"use strict";
var $ = function (s) { return document.querySelector(s); };
var RM = matchMedia("(prefers-reduced-motion: reduce)").matches, TAU = Math.PI * 2;
var fa = function (n) { return Number(n).toLocaleString("fa-IR"); };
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
if (window.parent !== window && !window.TelegramWebviewProxy) post("iframe_ready", { reload_supported: true });
post("web_app_ready"); post("web_app_expand");
post("web_app_set_header_color", { color: "#050607" }); post("web_app_set_background_color", { color: "#050607" });

/* ---------- cosmic starfield ---------- */
var sc = $("#sp"), sx = sc.getContext("2d"), P = [], W = 0, H = 0, dpr = Math.min(window.devicePixelRatio || 1, 2), mx = 0, my = 0;
var ptr = { x: -1e4, y: -1e4, t: -1e9 };
function size() { W = sc.width = Math.round(innerWidth * dpr); H = sc.height = Math.round(innerHeight * dpr); }
function mk(burst, x, y, spd) {
  var big = Math.random() < 0.34;
  return {
    x: x != null ? x : Math.random() * W,
    y: y != null ? y : Math.random() * H,
    z: 0.3 + Math.random() * 0.7,
    r: (big ? 4.6 + Math.random() * 3.6 : 1.2 + Math.random() * 2.0) * dpr,
    t: Math.random() * TAU, s: 0.6 + Math.random() * 1.7, k: big ? 1 : 0,
    c: Math.random() < 0.30 ? "141,178,255" : "238,243,251",
    rot: Math.random() * 1.5,
    vx: burst ? (Math.random() - 0.5) * (spd || 6) * dpr : (Math.random() - 0.5) * 0.14 * dpr,
    vy: burst ? (Math.random() - 0.7) * (spd || 6) * dpr : (-0.08 - Math.random() * 0.22) * dpr,
    life: burst ? 1 : 99
  };
}
function spark(x, y, r, a, c, rot) {
  sx.save(); sx.translate(x, y); sx.rotate(rot); sx.globalAlpha = a; sx.fillStyle = "rgb(" + c + ")"; sx.beginPath();
  sx.moveTo(0, -r); sx.quadraticCurveTo(r * 0.1, -r * 0.1, r, 0); sx.quadraticCurveTo(r * 0.1, r * 0.1, 0, r);
  sx.quadraticCurveTo(-r * 0.1, r * 0.1, -r, 0); sx.quadraticCurveTo(-r * 0.1, -r * 0.1, 0, -r); sx.fill(); sx.restore();
}
function burst(n, x, y) { for (var i = 0; i < (n || 24); i++) P.push(mk(true, x != null ? x : W / 2 + (Math.random() - 0.5) * W * 0.3, y != null ? y : H * 0.28 + (Math.random() - 0.5) * H * 0.12)); }
function trail(e) { if (P.length < 220) P.push(mk(true, e.clientX * dpr, e.clientY * dpr, 1.8)); }
function sparkTick(t, dt) {
  sx.clearRect(0, 0, W, H); sx.globalCompositeOperation = "lighter";
  for (var i = P.length - 1; i >= 0; i--) {
    var p = P[i];
    p.x += p.vx * dt * 60 + mx * 0.15 * p.z * dpr; p.y += p.vy * dt * 60;
    if (t * 1000 - ptr.t < 1500) { var ddx = p.x - ptr.x, ddy = p.y - ptr.y, d2 = ddx * ddx + ddy * ddy, RR = 150 * dpr; if (d2 < RR * RR) { var dd = Math.sqrt(d2) + 1, f = (1 - dd / RR) * 3.0 * dpr * dt * 60; p.x += ddx / dd * f; p.y += ddy / dd * f; } }
    if (p.life < 99) { p.life -= dt * 0.55; p.vx *= 0.97; p.vy *= 0.97; if (p.life <= 0) { P.splice(i, 1); continue; } }
    else { if (p.y < -20) p.y = H + 20; if (p.x < -20) p.x = W + 20; if (p.x > W + 20) p.x = -20; }
    var tw = 0.5 + 0.5 * Math.sin(t * p.s + p.t), a = (p.life < 99 ? p.life : 1) * (0.24 + 0.72 * tw) * (0.4 + 0.6 * p.z) * (p.y > H * 0.55 ? 0.5 : 1);
    if (p.k) spark(p.x, p.y, p.r * (0.7 + 0.5 * tw), a, p.c, p.rot);
    else { sx.globalAlpha = a * 0.8; sx.fillStyle = "rgb(" + p.c + ")"; sx.beginPath(); sx.arc(p.x, p.y, p.r * 0.5, 0, TAU); sx.fill(); }
  }
  sx.globalCompositeOperation = "source-over"; sx.globalAlpha = 1;
}
size(); for (var q = 0; q < (innerWidth < 500 ? 32 : 52); q++) P.push(mk(false));
addEventListener("resize", size);
function pointer(e) { var t = e.touches ? e.touches[0] : e; if (!t) return; mx = (t.clientX / innerWidth - 0.5) * 2; my = (t.clientY / innerHeight - 0.5) * 2; ptr.x = t.clientX * dpr; ptr.y = t.clientY * dpr; ptr.t = performance.now(); }
addEventListener("pointermove", pointer, { passive: true }); addEventListener("touchmove", pointer, { passive: true });

/* ---------- cast-metal WebGL shader (Titanium + Mirror Platinum + Engraved Obsidian) ---------- */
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
    "  vec3 c=mix(vec3(.025,.032,.055),vec3(.78,.83,.92),smoothstep(.12,.92,y+r.x*.16));",
    "  c+=vec3(1.,.98,.95)*1.25*smoothstep(.58,.96,dot(r,normalize(vec3(-.42,.76,.5))));",
    "  c+=vec3(.12,.38,1.)*1.05*smoothstep(.32,.9,dot(r,normalize(vec3(.9,.08,.36))));",
    "  c+=vec3(.55,.72,1.)*.42*smoothstep(.45,1.,dot(r,normalize(vec3(.15,-.78,.52))));",
    "  return c;",
    "}",
    "void main(){",
    "  vec3 n=normalize(vN+vec3(vP.xy*.18,0.));",
    "  vec3 V=vec3(0.,0.,1.);",
    "  float nv=clamp(n.z,0.,1.);",
    "  vec3 r=reflect(-V,n);",
    "  vec3 L=normalize(uL);",
    "  vec3 H=normalize(L+V);",
    "  float hd=max(dot(n,H),0.);",
    "  float diff=pow(max(dot(n,L)*.5+.5,0.),1.6);",
    "  float fr=pow(1.-nv,3.);",
    "  vec3 e=env(r);",
    "  float brush=0.92+0.08*sin(length(vModel.xy)*58.0);",
    "  float isWall=clamp(1.0-abs(vObjN.z)*1.5,0.0,1.0);",
    "  float ang=atan(vModel.y,vModel.x);",
    "  float reed=mix(1.0, 0.72+0.28*sin(ang*44.0), uReed*isWall);",
    "  vec3 alb=uAlb*brush*reed;",
    "  float glint=pow(hd,86.)*1.45+pow(hd,16.)*.18;",
    "  vec3 matteObs=alb*(.26+.68*diff)+e*(.14+.22*fr)+vec3(1.,.97,.94)*glint*.55+vec3(.10,.36,1.)*fr*uRim;",
    "  vec3 forgedMetal=e*alb*1.32+alb*.16*diff+vec3(1.)*glint+vec3(.14,.42,1.)*fr*(.26+uRim*.45);",
    "  vec3 col=mix(matteObs,forgedMetal,uMet);",
    "  if(uObsBack>0.5 && vObjN.z<-0.35){",
    "    vec3 obs=vec3(.07,.09,.13)*brush;",
    "    float ring=smoothstep(.76,.81,length(vModel.xy))-smoothstep(.83,.88,length(vModel.xy));",
    "    col=mix(obs*(.4+.6*diff)+e*.22+vec3(1.)*pow(hd,48.)*.35, vec3(.14,.42,1.)*.85, ring*.45);",
    "  }",
    "  col+=uPr*.09*vec3(.3,.52,1.);",
    "  float lum=dot(col,vec3(.3,.59,.11));",
    "  col=mix(col,vec3(lum*.42,.44,.48),uGray*.85);",
    "  col=col/(1.+col*.22);",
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
      gl.uniform1f(U.uRim, o.rim == null ? 0.45 : o.rim); gl.uniform1f(U.uReed, o.reed || 0); gl.uniform1f(U.uObsBack, o.obsBack || 0);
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

/* ---------- interactive 2-piece cast-metal hero logo ---------- */
var K = { rotY: 2.6, rotX: 0, vY: 0, vX: 0, bY: 2.6, bX: 0, bvY: 0, bvX: 0, down: false, moved: 0, lx: 0, ly: 0, lt: 0, sc: 0.72, sv: 0, pr: 0, ex: 0, ev: 0, L: [-0.5, 0.6, 0.8] };
function hero() {
  var cv = $("#gl"), g = null;
  try { g = gfx(cv, { alpha: true, antialias: true, premultipliedAlpha: true }); if (!g) throw 0; } catch (e) { return flat(cv); }
  var B = LOGO.map(function (Pq) { return g.mesh(mesh(Pq, 0.11, 0.013, 5)); });
  var t0 = performance.now(), last = t0, running = false;
  function kick() { if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); } }
  function frame(now) {
    var t = (now - t0) / 1000, dt = Math.min((now - last) / 1000, 0.05); last = now;
    g.resize(Math.round(cv.clientWidth * Math.min(window.devicePixelRatio || 1, 2)));
    if (!K.down) {
      var restY = Math.round(K.rotY / TAU) * TAU + (RM ? 0 : Math.sin(t * 0.5) * 0.28), restX = RM ? 0 : Math.sin(t * 0.4) * 0.07;
      K.vY += ((restY - K.rotY) * 6 - K.vY * 2.2) * dt; K.vX += ((restX - K.rotX) * 6 - K.vX * 2.2) * dt; K.rotY += K.vY * dt; K.rotX = clamp(K.rotX + K.vX * dt, -1.2, 1.2);
    }
    K.bvY += ((K.rotY - K.bY) * 140 - K.bvY * 13) * dt; K.bY += K.bvY * dt; K.bvX += ((K.rotX - K.bX) * 140 - K.bvX * 13) * dt; K.bX += K.bvX * dt;
    K.sv += (((K.down ? 0.93 : 1) - K.sc) * 90 - K.sv * 9) * dt; K.sc += K.sv * dt; K.pr += ((K.down ? 1 : 0) - K.pr) * Math.min(1, dt * 10);
    K.ev += (((K.down ? 0.5 : 0) - K.ex) * 70 - K.ev * 8) * dt; K.ex += K.ev * dt;
    var r = cv.getBoundingClientRect(), near = (now - ptr.t) < 1500;
    var tl = near ? [clamp((ptr.x / dpr - (r.left + r.width / 2)) / (r.width * 0.8), -1.6, 1.6), clamp(-(ptr.y / dpr - (r.top + r.height / 2)) / (r.height * 0.8), -1.6, 1.6)] : [-0.5 + Math.cos(t * 0.5) * 0.3, 0.6 + Math.sin(t * 0.4) * 0.2];
    K.L[0] += (tl[0] - K.L[0]) * Math.min(1, dt * 6); K.L[1] += (tl[1] - K.L[1]) * Math.min(1, dt * 6);
    g.clear();
    [0, 1].forEach(function (k) {
      var up = k === 0 ? 1 : -1, fl = RM ? 0 : Math.sin(t * 1.1 + k);
      g.draw(B[k], {
        R: k === 0 ? mat(K.rotY, K.rotX) : mat(K.bY, K.bX),
        S: K.sc,
        O: RM ? 0 : fl * 0.012,
        off: [0, up * 0.06 * K.ex, up * (0.012 * fl + 0.09 * K.ex)],
        L: K.L, T: t, Pr: K.pr,
        alb: k === 0 ? [0.92, 0.95, 0.99] : [0.80, 0.87, 0.98],
        met: 0.82, gray: 0, rim: k === 1 ? 0.72 : 0.45, reed: 0, obsBack: 1
      });
    });
    var calm = !K.down && Math.abs(K.vY) + Math.abs(K.vX) + Math.abs(K.sv) + Math.abs(K.ev) + Math.abs(K.bvY) < 0.08 && Math.abs(K.sc - 1) < 0.01 && Math.abs(K.ex) < 0.01 && t > 2.5;
    if (!RM || !calm) requestAnimationFrame(frame); else running = false;
  }
  cv.addEventListener("pointerdown", function (e) { K.down = true; K.moved = 0; K.vY = K.vX = 0; K.lx = e.clientX; K.ly = e.clientY; K.lt = performance.now(); pointer(e);
    try { cv.setPointerCapture(e.pointerId); } catch (x) {} post("web_app_setup_swipe_behavior", { allow_vertical_swipe: false }); hap(); kick(); });
  cv.addEventListener("pointermove", function (e) { if (!K.down) return; var now = performance.now(), dt = Math.max(1, now - K.lt) / 1000, dx = e.clientX - K.lx, dy = e.clientY - K.ly;
    K.rotY += dx * 0.011; K.rotX = clamp(K.rotX + dy * 0.009, -1.2, 1.2); K.vY = K.vY * 0.55 + (dx * 0.011 / dt) * 0.45; K.vX = K.vX * 0.55 + (dy * 0.009 / dt) * 0.45;
    K.moved += Math.abs(dx) + Math.abs(dy); K.lx = e.clientX; K.ly = e.clientY; K.lt = now; trail(e); });
  function end() { if (!K.down) return; K.down = false; post("web_app_setup_swipe_behavior", { allow_vertical_swipe: true });
    if (performance.now() - K.lt > 120) { K.vY *= 0.2; K.vX *= 0.2; } if (K.moved < 8) { K.sv = -2.2; K.vY += 6; K.ev = 3.5; burst(); } hap(); kick(); }
  cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
  addEventListener("pointermove", kick, { passive: true }); addEventListener("resize", kick); kick();
}
function flat(cv) {
  var n = 640; cv.width = cv.height = n; var x = cv.getContext("2d"), g = x.createLinearGradient(0, 0, n, n); g.addColorStop(0, "#ffffff"); g.addColorStop(1, "#aab3c6"); x.fillStyle = g;
  LOGO.forEach(function (Pq) { x.beginPath(); Pq.forEach(function (p, i) { var X = (p[0] * 0.43 + 0.5) * n, Y = (0.5 - p[1] * 0.43) * n; if (i) x.lineTo(X, Y); else x.moveTo(X, Y); }); x.closePath(); x.fill(); });
}

/* ---------- 6 solid cast-metal medals (synced with Android MedalGraphics.kt) ---------- */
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
var PLAT = [0.92, 0.94, 0.98], TITAN = [0.64, 0.70, 0.80], GOLD = [0.95, 0.76, 0.35], OBS = [0.055, 0.075, 0.114];
var MD = {
  member: {
    name: "عضو کاسپیر", code: "SERIES 01", shape: "disc", rim: PLAT, plate: [0.055, 0.075, 0.114], emb: [0.96, 0.97, 1.0],
    inlays: [{ P: circ(0.68, 0, 0), c: [0.09, 0.34, 0.96], met: 0.6 }, { P: circ(0.54, 0, 0), c: [0.06, 0.08, 0.12], met: 0.1 }],
    emblem: [0.36, 0, 0],
    story: "هویت شما در شبکهٔ کاسپیر ثبت شد و این نشان اولیه به نام شما ضرب شده است."
  },
  pioneer: {
    name: "پیش‌گام", code: "TOP 100", shape: "hex", rim: [0.76, 0.83, 0.95], plate: [0.043, 0.067, 0.118], emb: PLAT,
    inlays: [{ P: circ(0.64, 0, 0), c: [0.55, 0.70, 1.0], met: 0.75 }, { P: circ(0.50, 0, 0), c: [0.05, 0.08, 0.14], met: 0.1 }],
    emblem: [0.34, 0, 0],
    story: "شما در میان ۱۰۰ عضو نخست فهرست انتظار قرار دارید؛ نشانی ماندگار برای آغازگران."
  },
  explorer: {
    name: "کاشف", code: "CIPHER", shape: "banner", rim: [0.72, 0.76, 0.84], plate: [0.070, 0.070, 0.086], emb: [1.0, 0.95, 0.84],
    inlays: [{ P: circ(0.50, 0, 0.10), c: [0.95, 0.76, 0.35], met: 0.8 }, { P: circ(0.38, 0, 0.10), c: [0.07, 0.07, 0.09], met: 0.1 }],
    emblem: [0.34, 0, -0.06],
    story: "رمز دعوت اختصاصی خود را گشودید و دسترسی مستقیم برای همراهان جدید فعال شد."
  },
  companion: {
    name: "هم‌مسیر", code: "ALLY I", shape: "banner", rim: [0.74, 0.79, 0.88], plate: [0.067, 0.075, 0.106], emb: PLAT,
    inlays: [{ P: circ(0.50, 0, 0.10), c: [0.91, 0.29, 0.44], met: 0.65 }, { P: circ(0.38, 0, 0.10), c: [0.07, 0.08, 0.11], met: 0.1 }],
    emblem: [0.34, 0, -0.06],
    story: "نخستین همراه با دعوت شما به جمع پیوست و حلقهٔ اولیه شکل گرفت."
  },
  bright: {
    name: "شاخص", code: "TIER V", shape: "hex", rim: TITAN, plate: [0.047, 0.086, 0.094], emb: PLAT,
    inlays: [{ P: polyStar(0.68, 0.38), c: [0.31, 0.80, 0.51], met: 0.7 }],
    emblem: [0.30, 0, 0],
    story: "پنج عضو تأییدشده با دعوت شما وارد فهرست شدند و اعتبار حلقهٔ شما تثبیت شد."
  },
  star: {
    name: "ستاره", code: "APEX X", shape: "star", rim: GOLD, plate: [0.059, 0.063, 0.118], emb: [1.0, 0.96, 0.82],
    inlays: [{ P: polyStar(0.66, 0.36), c: [0.47, 0.32, 0.93], met: 0.75 }],
    emblem: [0.30, 0, 0],
    story: "ده همراه تازه از مسیر شما به شبکه پیوستند؛ عالی‌ترین نشان طلایی فهرست انتظار."
  }
};
var MORDER = ["member", "pioneer", "explorer", "companion", "bright", "star"], MG = null, MB = {};
function medalLayers(id) {
  var d = MD[id], S = SHAPES[d.shape](), L = [];
  L.push({ P: S, z: 0, h: 0.095, b: 0.032, alb: d.rim, met: 0.92, rim: 0.42, reed: 1 });
  L.push({ P: xf(S, 0.84), z: 0.075, h: 0.03, b: 0.016, alb: d.plate, met: 0.08, rim: 0.18, reed: 0 });
  d.inlays.forEach(function (n) { L.push({ P: n.P, z: 0.096, h: 0.02, b: 0.012, alb: n.c, met: n.met, rim: 0.25, reed: 0 }); });
  var e = d.emblem;
  LOGO.forEach(function (Pq) {
    L.push({ P: xf(Pq, e[0], e[1], e[2]), z: 0.118, h: 0.028, b: 0.01, alb: d.emb, met: 0.96, rim: 0.35, reed: 0 });
    L.push({ P: revX(xf(Pq, e[0] * 0.82, e[1], e[2])), z: -0.105, h: 0.022, b: 0.008, alb: d.rim, met: 0.78, rim: 0.28, reed: 0 });
  });
  L.push({ P: xf(S, 0.84), z: -0.075, h: 0.028, b: 0.015, alb: OBS, met: 0.12, rim: 0.22, reed: 0 });
  return L;
}
function medalGfx() {
  if (MG === null) { try { var oc = document.createElement("canvas"); oc.width = oc.height = 256; MG = gfx(oc, { alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false }) || false; } catch (e) { MG = false; } }
  return MG;
}
function drawMedal(id, ry, rx, locked, L, px, t) {
  var g = medalGfx(); if (!g) return false;
  if (!MB[id]) MB[id] = medalLayers(id).map(function (l) { return { l: l, b: g.mesh(mesh(l.P, l.h, l.b, 3)) }; });
  g.resize(px); g.clear(); var R = mat(ry, rx);
  MB[id].forEach(function (m) {
    var alb = locked ? [m.l.alb[0] * 0.46 + 0.05, m.l.alb[1] * 0.48 + 0.055, m.l.alb[2] * 0.52 + 0.065] : m.l.alb;
    g.draw(m.b, { R: R, S: 0.94, off: [0, 0, m.l.z], L: L, T: t || 0, alb: alb, met: locked ? m.l.met * 0.35 : m.l.met, gray: locked ? 0.92 : 0, rim: locked ? 0.1 : m.l.rim, reed: m.l.reed, obsBack: 0 });
  });
  return true;
}
function paintTile(cv, id, locked) {
  var px = Math.round(96 * Math.min(window.devicePixelRatio || 1, 2.5)); cv.width = cv.height = px;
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
  sheet.hidden = false; hap(); if (!locked) burst(14, W / 2, H * 0.62);
  var px = Math.round(252 * Math.min(window.devicePixelRatio || 1, 2)); cv.width = cv.height = px;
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
    SH.ry += dx * 0.012; SH.rx = clamp(SH.rx + dy * 0.01, -1.1, 1.1); SH.vy = SH.vy * 0.55 + (dx * 0.012 / dt) * 0.45; SH.vx = SH.vx * 0.55 + (dy * 0.01 / dt) * 0.45; SH.lx = e.clientX; SH.ly = e.clientY; SH.lt = now; trail(e); });
  function up() { if (!SH.down) return; SH.down = false; if (performance.now() - SH.lt > 120) { SH.vy *= 0.2; SH.vx *= 0.2; } hap(); }
  cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
  $("#mx").onclick = closeSheet; $("#sheet").addEventListener("pointerdown", function (e) { if (e.target === this) closeSheet(); });
})();

/* ---------- UI state ---------- */
function count(el, to) { var s = performance.now(), D = RM ? 1 : 950; (function f(t) { var k = Math.min(1, (t - s) / D); el.textContent = fa(Math.round(to * (1 - Math.pow(1 - k, 3)))); if (k < 1) requestAnimationFrame(f); })(s); }
function copy(txt) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(txt);
  return new Promise(function (ok, no) { var a = E("textarea"); a.value = txt; a.style.cssText = "position:fixed;opacity:0"; document.body.appendChild(a); a.select(); try { document.execCommand("copy") ? ok() : no(); } catch (e) { no(); } a.remove(); });
}
function head(ui, h, sub, nameEl) {
  var t = E("h1", "in"); if (nameEl) { t.appendChild(nameEl); t.appendChild(document.createTextNode("، ")); } t.appendChild(document.createTextNode(h)); ui.appendChild(t);
  var s = E("p", "sub in", sub); s.style.animationDelay = ".1s"; ui.appendChild(s);
}
function btn(txt, cls, fn) { var b = E("button", cls || "", txt); b.onclick = fn; return b; }
function bar(p) { var b = E("div", "bar"), i = E("i"); i.style.width = "4%"; b.appendChild(i); setTimeout(function () { i.style.width = Math.max(4, Math.min(100, p)) + "%"; }, 280); return b; }
function openSite(u) { var safe = safeHttps(u); if (!safe) return; hap(); if (window.TelegramWebviewProxy || window.parent !== window) post("web_app_open_link", { url: safe }); else window.open(safe, "_blank", "noopener,noreferrer"); }
function openTgChannel(u) {
  var safe = safeHttps(u); if (!safe) return; hap();
  var m = safe.match(/^https:\/\/t\.me\/(.+)$/);
  if (m && (window.TelegramWebviewProxy || window.parent !== window)) post("web_app_open_tg_link", { path_full: "/" + m[1] });
  else window.open(safe, "_blank", "noopener,noreferrer");
}
function share(link) { hap(); var p = "/share/url?url=" + encodeURIComponent(link) + "&text=" + encodeURIComponent("من جایگاهم را در فهرست انتظار کاسپیر ثبت کردم. از این مسیر مستقیم می‌توانی وارد شوی:");
  if (window.TelegramWebviewProxy || window.parent !== window) post("web_app_open_tg_link", { path_full: p }); else window.open("https://t.me" + p, "_blank", "noopener,noreferrer"); }

function inviteCard(d) {
  var c = E("div", "sec in"); c.style.animationDelay = ".36s";
  var mh = E("div", "mhead");
  mh.appendChild(E("h3", "", "دسترسی و کد دعوت اختصاصی"));
  if (d.invite && d.invite.revealed) {
    mh.appendChild(E("span", "pill ok", "فعال شد"));
  } else {
    mh.appendChild(E("span", "pill gold", "CIPHER KEY"));
  }
  c.appendChild(mh);

  if (!d.invite || !d.invite.revealed) {
    c.appendChild(E("p", "", "در لایهٔ داخلی کاسپیر یک رمز اختصاصی به نام شما ثبت شده است. با گشودن آن، نشان «کاشف» فعال می‌شود و هر همراه جدید رتبهٔ شما را تثبیت می‌کند."));
    var b = btn("🔑 گشودن کد دعوت اختصاصی", "", function () { b.disabled = true;
      fetch("/api/invite", { method: "POST", headers: { "Content-Type": "text/plain" }, body: initData() }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) { if (x.ok) { hap("ok"); burst(36, W / 2, H * 0.55); show(x.j); } else { b.disabled = false; if (x.j && x.j.channel_required) { load(true); } } }, function () { b.disabled = false; }); });
    b.style.marginTop = "14px"; c.appendChild(b);
  } else {
    c.appendChild(E("div", "code", d.invite.code));
    c.appendChild(E("p", "", "هر عضو تأییدشده‌ای که با این پیوند بپیوندد، نشان‌های بالاتر را برایتان فعال می‌کند."));
    if (d.invite.link) {
      c.appendChild(E("div", "link", d.invite.link)); var bs = E("div", "btns");
      var cb = btn("کپی پیوند", "g", function () { copy(d.invite.code + "\n" + d.invite.link).then(function () { cb.textContent = "کپی شد ✓"; hap("ok"); setTimeout(function () { cb.textContent = "کپی پیوند"; }, 1800); }, function () { cb.textContent = "پیوند را نگه دارید و کپی کنید"; }); });
      bs.appendChild(cb); bs.appendChild(btn("دعوت از همراهان", "", function () { share(d.invite.link); })); c.appendChild(bs);
    }
  }
  return c;
}

function appInstallCard(appUrl) {
  var safe = safeHttps(appUrl);
  if (!safe) return null;
  var c = E("div", "sec apk-card in"); c.style.animationDelay = ".42s";
  var mh = E("div", "mhead");
  mh.appendChild(E("span", "eyebrow", "ANDROID BUILD · APK"));
  mh.appendChild(E("span", "pill", "۶۰ FPS NATIVE"));
  c.appendChild(mh);
  c.appendChild(E("h3", "", "اپلیکیشن اختصاصی اندروید کاسپیر"));
  c.appendChild(E("p", "", "تجربهٔ بومی با موتور سه‌بعدی فلزی ۶۰ فریم، گذرنامهٔ صف انتظار و ورود یک‌بارمصرف بدون نیاز به باز کردن مداوم تلگرام."));
  var ab = btn("📱 دریافت و نصب اپلیکیشن اندروید", "apk", function () { openSite(safe); });
  ab.style.marginTop = "14px";
  c.appendChild(ab);
  return c;
}

function show(d) {
  var ui = $("#ui"); ui.textContent = ""; var nm = d.name ? E("bdi", "", d.name) : null;

  if (d.status === "channel_required") {
    head(ui, "عضویت در کانال رسمی کاسپیر", "پیش از نمایش کارت و ادامهٔ فهرست انتظار، عضویت در کانال رسمی کاسپیر برای همهٔ اعضا ضروری است.", nm);
    var gc = E("div", "sec gate-card in"); gc.style.animationDelay = ".22s";
    var gh = E("div", "mhead");
    gh.appendChild(E("span", "eyebrow", "VERIFICATION GATE"));
    gh.appendChild(E("span", "pill gold", "الزامی"));
    gc.appendChild(gh);
    gc.appendChild(E("h3", "", "پیوستن به جمع رسمی کاسپیر"));
    gc.appendChild(E("p", "", "اطلاعیه‌های گشایش دسترسی و نسخه‌های تازه منحصراً از همین کانال منتشر می‌شوند."));
    gc.appendChild(E("div", "ch-handle", d.channel_handle || "@CaspierChannel"));
    if (d.channel_error) {
      var errNote = E("small", "", "استعلام عضویت با تاخیر موقت روبه‌رو شده است؛ چند ثانیه بعد دوباره دکمهٔ بررسی را بزنید.");
      errNote.style.color = "var(--gold)";
      errNote.style.marginBottom = "10px";
      errNote.style.textAlign = "center";
      gc.appendChild(errNote);
    }
    var jBtn = btn("✦ عضویت در کانال رسمی کاسپیر", "apk", function () { openTgChannel(d.channel_url || "https://t.me/CaspierChannel"); });
    gc.appendChild(jBtn);
    var vBtn = btn("✓ عضو شدم · بررسی و ورود", "g", function () {
      vBtn.disabled = true; vBtn.textContent = "در حال بررسی عضویت…";
      load(true, function () { vBtn.disabled = false; vBtn.textContent = "✓ عضو شدم · بررسی و ورود"; });
    });
    vBtn.style.marginTop = "8px";
    gc.appendChild(vBtn);
    ui.appendChild(gc);
    return;
  }

  if (d.status === "verified") {
    head(ui, tehranGreeting() + "؛ عضو تأییدشدهٔ کاسپیر", "جایگاه شما در جمع اولیهٔ کاسپیر ثبت و تثبیت شده است.", nm);

    var pass = E("div", "sec passport in"); pass.style.animationDelay = ".20s";
    var c1 = E("div", "pcol"), c2 = E("div", "pcol"), pdiv = E("div", "pdiv");
    var n1 = E("div", "num"), n2 = E("div", "num ice");
    c1.appendChild(E("span", "eyebrow", "RANK PASSPORT"));
    c1.appendChild(E("small", "", "جایگاه در صف"));
    c1.appendChild(n1);
    c1.appendChild(E("div", "of", "از " + fa(d.total) + " عضو تأییدشده"));
    c2.appendChild(E("span", "eyebrow", "CIRCLE"));
    c2.appendChild(E("small", "", "دعوت‌های موفق"));
    c2.appendChild(n2);
    c2.appendChild(E("div", "of", d.next ? fa(d.next - d.referrals) + " دعوت تا نشان بعدی" : "تمام سطوح نشان باز شد"));
    pass.appendChild(c1); pass.appendChild(pdiv); pass.appendChild(c2);
    if (d.next) {
      var pb = E("div", "passport-bar");
      pb.appendChild(bar(d.referrals / d.next * 100));
      pass.appendChild(pb);
    }
    ui.appendChild(pass);
    count(n1, d.position); count(n2, d.referrals);

    var mc = E("div", "sec in"); mc.style.animationDelay = ".28s";
    var mh = E("div", "mhead"), got = (d.medals || []).filter(function (m) { return m.unlocked; }).length;
    mh.appendChild(E("h3", "", "🎖️ کلکسیون نشان‌های فلزی"));
    mh.appendChild(E("span", "pill", fa(got) + " از " + fa(MORDER.length)));
    mc.appendChild(mh);
    mc.appendChild(E("p", "", got === 1 ? "نخستین نشان به نام شما ضرب شد؛ پنج نشان دیگر در مسیرتان منتظرند." : "هر نشان بازتاب یک گام واقعی در مسیر کاسپیر است."));
    var grid = E("div", "mgrid"), by = {}; (d.medals || []).forEach(function (m) { by[m.id] = m; });
    MORDER.forEach(function (id) {
      var m = by[id] || { unlocked: false, hint: "" }, t = E("button", "mt" + (m.unlocked ? "" : " lock")), cv = E("canvas");
      t.appendChild(cv); t.appendChild(E("span", "", MD[id].name));
      t.onclick = function () { openSheet(id, !m.unlocked, m.hint); };
      grid.appendChild(t); setTimeout(function () { paintTile(cv, id, !m.unlocked); }, 50);
    });
    mc.appendChild(grid);
    ui.appendChild(mc);
    ui.appendChild(inviteCard(d));

    var apk = appInstallCard(d.app_url);
    if (apk) ui.appendChild(apk);

    if (safeHttps(d.site)) {
      var sc2 = E("div", "sec in"); sc2.style.animationDelay = ".48s";
      sc2.appendChild(E("h3", "", "وب‌سایت رسمی کاسپیر"));
      sc2.appendChild(E("p", "", "مرور معرفی و جزئیات کاسپیر بدون خروج از محیط تلگرام."));
      var so = btn("باز کردن وب‌سایت", "g", function () { openSite(d.site); }); so.style.marginTop = "12px"; sc2.appendChild(so); ui.appendChild(sc2);
    }
    if (d.joined) ui.appendChild(E("div", "foot", "تاریخ ثبت عضویت: " + new Date(d.joined).toLocaleDateString("fa-IR")));
    ui.appendChild(E("div", "foot", "برای بررسی سه‌بعدی، نشان اصلی و مدال‌ها را با انگشت بچرخانید."));
    hap("ok");
  } else if (d.status === "invited" || d.status === "awaiting_contact" || d.status === "awaiting_otp") {
    var late = d.status !== "invited";
    head(ui, "یک قدم تا جمع اولین‌ها", late ? "۸۰٪ مسیر را آمده‌اید؛ تنها ارسال شماره برای قفل‌کردن جایگاه باقی است." : "ثبت‌نام کمتر از ۳۰ ثانیه زمان می‌برد و اختیار اطلاعاتتان همیشه با خودتان است.", nm);
    var pc = E("div", "sec in"); pc.appendChild(bar(late ? 80 : 40));
    pc.appendChild(E("p", "", late ? "شماره فقط برای اصالت جایگاه شما نگه داشته می‌شود و هر زمان با /stop پاک خواهد شد." : "در گفت‌وگوی ربات روی «بله، جایگاهم را ثبت کن» بزنید."));
    ui.appendChild(pc);
    var apk2 = appInstallCard(d.app_url);
    if (apk2) ui.appendChild(apk2);
    var b = btn("ادامه در گفت‌وگوی ربات", "", function () { hap(); post("web_app_close"); }); b.style.marginTop = "12px"; ui.appendChild(b);
  } else if (d.status === "declined") {
    head(ui, "در همیشه به رویتان باز است", "هر زمان مایل بودید برگردید، در چت ربات دستور /start را ارسال کنید.", nm);
    var b2 = btn("بازگشت به ربات", "g", function () { post("web_app_close"); }); b2.style.marginTop = "12px"; ui.appendChild(b2);
  } else {
    head(ui, "به کاسپیر خوش آمدید", "برای رزرو جایگاه خود، در گفت‌وگوی ربات دستور /start را ارسال کنید.", nm);
    var apk3 = appInstallCard(d.app_url);
    if (apk3) ui.appendChild(apk3);
    var b3 = btn("رفتن به گفت‌وگوی ربات", "", function () { post("web_app_close"); }); b3.style.marginTop = "12px"; ui.appendChild(b3);
  }
}
function fail(msg) { var ui = $("#ui"); ui.textContent = ""; head(ui, msg, "اتصال شبکه را بررسی کنید و دوباره امتحان کنید.", null); var b = btn("تلاش دوباره", "", function () { load(true); }); ui.appendChild(b); }
function initData() { try { var v = new URLSearchParams(location.hash.replace(/^#/, "")).get("tgWebAppData"); if (v) { try { sessionStorage.setItem("tgd", v); } catch (e) {} return v; } return sessionStorage.getItem("tgd") || ""; } catch (e) { return ""; } }
function load(check, onFailBtn) {
  var d = initData(); if (!d) { var ui = $("#ui"); ui.textContent = ""; head(ui, "گذرنامه را از داخل تلگرام باز کنید", "در ربات تلگرام روی «کارت عضویت و مدال‌های سه‌بعدی» بزنید.", null); return; }
  fetch("/api/me" + (check ? "?check=1" : ""), { method: "POST", headers: { "Content-Type": "text/plain" }, body: d })
    .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
    .then(function (x) {
      if (x.ok) {
        show(x.j);
        if (x.j && x.j.status === "channel_required" && onFailBtn) { onFailBtn(); post("web_app_trigger_haptic_feedback", { type: "notification", notification_type: "warning" }); }
      } else { fail(x.j && x.j.error ? x.j.error : "نشست شما منقضی شده است"); if (onFailBtn) onFailBtn(); }
    }, function () { fail("ارتباط با سرور برقرار نشد"); if (onFailBtn) onFailBtn(); });
}
hero(); load(false);
var last = performance.now(); (function loop(now) { var dt = Math.min((now - last) / 1000, 0.05); last = now; if (!document.hidden) sparkTick(now / 1000, dt); if (!RM) requestAnimationFrame(loop); })(last);
if (RM) { sparkTick(1, 0.016); }
})();
</script>
</body>
</html>
`;
