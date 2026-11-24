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
