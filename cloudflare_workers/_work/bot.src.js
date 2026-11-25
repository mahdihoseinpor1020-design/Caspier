const TABLE = "maz_waitlist";
const DEFAULT_CHANNEL = "@CaspierChannel";
const POLICY_VERSION = "2026-11";
const SHARE_TEXT = "عضویت من در برنامه کاسپیر ثبت شد؛ از این نشانی مستقیم می‌توانید مسیر گزینش را آغاز کنید:";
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
    return new Response(r.body, { status: resStatus(r), headers: h });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runScheduledCycle(env, ctx).catch(async (e) => {
        const msg = String(e?.message || "scheduled_unknown").slice(0, 220);
        console.error("scheduled poll error:", msg);
        await kvSet(env, "bot_last_error", `${new Date().toISOString()} · ${msg}`).catch(() => {});
      })
    );
  },
};

function resStatus(r) {
  return Number.isInteger(r?.status) ? r.status : 200;
}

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
    await handleUpdate(updateObj, env, ctx);
    await drainOutbox(env, 10).catch(() => {});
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

async function enqueueOutbox(env, chatId, kind, payload, dedupKey = null) {
  const row = {
    target_chat_id: String(chatId),
    kind: String(kind || "telegram_message"),
    payload: { chat_id: String(chatId), ...(payload || {}) },
    status: "pending",
    attempts: 0,
    next_retry_at: new Date().toISOString(),
    ...(dedupKey ? { dedup_key: String(dedupKey).slice(0, 120) } : {}),
    updated_at: new Date().toISOString(),
  };
  const path = dedupKey ? "maz_outbox?on_conflict=dedup_key" : "maz_outbox";
  try {
    return await dbRequest(env, path, {
      method: "POST",
      headers: {
        Prefer: dedupKey ? "resolution=ignore-duplicates,return=representation" : "return=representation",
      },
      body: JSON.stringify(row),
    });
  } catch (e) {
    if (e?.missingTable) {
      return enqueueOutboxKvFallback(env, row);
    }
    console.error("enqueueOutbox error:", e?.message || "unknown");
    return null;
  }
}

async function sendAndGuarantee(env, chatId, kind, payload) {
  const fullPayload = { chat_id: chatId, ...(payload || {}) };
  const direct = await tgRaw(env, "sendMessage", fullPayload, 8500);
  if (direct.ok) return direct.result;

  if (direct.code === 403 || /blocked|deactivated|chat not found/i.test(direct.desc || "")) {
    throw new Error(direct.desc || `Telegram ${direct.code}`);
  }
  await outboxErrorNote(env, `direct send failed (${direct.code}): ${direct.desc}`);
  await enqueueOutbox(env, chatId, kind, payload, null);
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
      if (item.next_retry_at && Date.parse(item.next_retry_at) > now) continue;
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

async function drainOutbox(env, limit = 15) {
  const nowIso = new Date().toISOString();
  let rows = null;
  let tableMissing = false;
  try {
    rows = await dbRequest(
      env,
      `maz_outbox?status=eq.pending&next_retry_at=lte.${encodeURIComponent(nowIso)}&select=*&order=id.asc&limit=${limit}`,
      { method: "GET" }
    );
  } catch (e) {
    if (e?.missingTable) tableMissing = true;
    else rows = null;
  }
  if (tableMissing) return drainOutboxKvFallback(env, limit);
  if (!Array.isArray(rows) || !rows.length) return { attempted: 0, sent: 0 };

  let sent = 0;
  for (const item of rows) {
    const method = item.kind === "telegram_photo" ? "sendPhoto" : "sendMessage";
    const r = await tgRaw(env, method, item.payload || {}, 8500);
    const now = Date.now();
    if (r.ok) {
      sent++;
      await dbRequest(env, `maz_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "sent",
          sent_at: new Date(now).toISOString(),
          last_error: null,
          updated_at: new Date(now).toISOString(),
        }),
      }).catch(() => {});
    } else if (r.code === 403 || /blocked|deactivated|chat not found/i.test(r.desc || "")) {
      await dbRequest(env, `maz_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "blocked",
          attempts: Number(item.attempts || 0) + 1,
          last_error: String(r.desc || `TG ${r.code}`).slice(0, 200),
          updated_at: new Date(now).toISOString(),
        }),
      }).catch(() => {});
    } else if (r.code === 429) {
      const waitSec = Math.max(2, Math.min(45, Number(r.retry_after || 3)));
      await dbRequest(env, `maz_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          next_retry_at: new Date(now + waitSec * 1000).toISOString(),
          last_error: `429 retry_after=${waitSec}s`,
          updated_at: new Date(now).toISOString(),
        }),
      }).catch(() => {});
      break;
    } else {
      const nextAttempts = Number(item.attempts || 0) + 1;
      const dead = nextAttempts >= 6;
      const backoffSec = Math.min(300, Math.pow(3, nextAttempts) * 5);
      await dbRequest(env, `maz_outbox?id=eq.${item.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: dead ? "failed" : "pending",
          attempts: nextAttempts,
          next_retry_at: new Date(now + backoffSec * 1000).toISOString(),
          last_error: String(r.desc || `TG ${r.code}`).slice(0, 200),
          updated_at: new Date(now).toISOString(),
        }),
      }).catch(() => {});
    }
  }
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
  const kvCacheKey = `ch_ok:${key}`;
  const now = Date.now();

  if (!bypassCache) {
    const cached = channelCache.get(key);
    if (cached && cached.exp > now) {
      return { ok: true, status: cached.status, channel: cfg.handle, url: cfg.url };
    }
    const kvCached = await kvGet(env, kvCacheKey).catch(() => null);
    if (kvCached) {
      const expMs = Number(kvCached.split(":")[1] || 0);
      if (expMs > now) {
        const st = kvCached.split(":")[0] || "member";
        channelCache.set(key, { status: st, exp: expMs });
        return { ok: true, status: st, channel: cfg.handle, url: cfg.url };
      }
    }
  }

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
    const exp = Date.now() + 60_000;
    if (channelCache.size > 3000) channelCache.clear();
    channelCache.set(key, { status: st, exp });
    await kvSet(env, kvCacheKey, `${st}:${exp}`).catch(() => {});
    return { ok: true, status: st, channel: cfg.handle, url: cfg.url };
  }

  channelCache.delete(key);
  return { ok: false, apiError: false, status: st || "left", channel: cfg.handle, url: cfg.url };
}

async function sendChannelGate(env, chatId, name, customLead = "", memberResult = null, userId = null) {
  const ch = memberResult?.channel || channelHandle(env);
  const url = memberResult?.url || channelUrl(env);
  const lead = customLead || `${name ? `${name}، ` : ""}پیش از ادامه در کاسپیر`;
  const diagNote =
    memberResult?.apiError && userId && isAdminUser(env, userId)
      ? `\n\nتشخیص خطای ادمین (${memberResult.code || "ERR"}): ${memberResult.reason}`
      : memberResult?.apiError
        ? "\n\nاستعلام وضعیت عضویت با تاخیر موقت روبه‌رو شده است؛ چند ثانیه بعد دوباره «بررسی عضویت» را بزنید."
        : "";
  return sendMessage(
    env,
    chatId,
    `${lead}\n\n` +
      `برای ورود به مراحل گزینش و دریافت نسخه‌های رسمی برنامه کاسپیر، عضویت در کانال رسمی الزامی است:\n\n` +
      `${ch}\n\n` +
      "پس از عضویت در کانال، دکمهٔ «عضو شدم · بررسی و ادامه» را بزنید." +
      diagNote,
    {
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [{ text: `عضویت در کانال رسمی (${ch})`, url }],
          [{ text: "عضو شدم · بررسی و ادامه", callback_data: "maz_check_channel" }],
        ],
      },
    }
  );
}

// ============================================================================
// Health & Webhook-Free Polling + Scheduled Cycle
// ============================================================================

async function runScheduledCycle(env, ctx) {
  const [pollRes, outboxRes] = await Promise.all([
    pollLoop(env, { budgetMs: 18500, maxLoops: 12 }, ctx),
    drainOutbox(env, 20),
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
    const [appUrl, outboxPending] = await Promise.all([
      resolveAppUrl(env).catch(() => null),
      tableCount(env, "maz_outbox", "status=eq.pending").catch(() => 0),
    ]);
    return J({
      ok: true,
      mode,
      bot_alive: mode === "webhook" || pollFresh,
      poll_at: pollAt,
      last_error: kv.bot_last_error || null,
      outbox_pending: outboxPending,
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
    const reqBudget = Math.min(18000, Math.max(3000, Number(url?.searchParams?.get("budget") || 13500)));

    if (isAsyncRelay) {
      modeCacheVal = "poll";
      modeCacheAt = Date.now();
      const job = Promise.all([
        pollLoop(env, { budgetMs: reqBudget, forcePoll: true }, ctx),
        drainOutbox(env, 15),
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
    await kvSet(env, "bot_mode", "poll");
    modeCacheVal = "poll";
    modeCacheAt = Date.now();
    const [res, ob] = await Promise.all([
      pollLoop(env, { budgetMs: 8000, maxLoops: 3, timeoutSec: 0, forcePoll: true }, ctx),
      drainOutbox(env, 20),
    ]);
    return J({ ok: true, ...res, outbox_sent: ob.sent });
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
          const msg = String(e?.message || "update_failed").slice(0, 180);
          console.error("update failed:", msg);
          await kvSet(env, "bot_last_error", `${new Date().toISOString()} · update error: ${msg}`).catch(() => {});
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
      await Promise.race([activePollPromise, sleep(1500)]).catch(() => {});
    }
    if (activePollPromise) return { processed: 0, offset: 0, skipped: "busy" };
  }

  const run = (async () => {
    const budget = Number(opts.budgetMs || env.POLL_BUDGET_MS || 18000);
    const maxLoops = Number(opts.maxLoops || 12);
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
          limit: 40,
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
    num: "۱ از ۴",
    title: "هدف مشخص شما از عضویت در کاسپیر",
    prompt:
      "مرحله ۱ از ۴ — هدف مشخص\n\n" +
      "دقیق و روشن بنویسید چرا می‌خواهید وارد نسخه اصلی کاسپیر شوید و اولین کاری که در آن انجام می‌دهید چیست؟ (پاسخ‌های کلی پذیرفته نمی‌شوند.)",
    minLen: 20,
    minWords: 4,
  },
  {
    stage: "q_motivation",
    key: "screening_motivation",
    num: "۲ از ۴",
    title: "انگیزه واقعی و مسئله اصلی",
    prompt:
      "مرحله ۲ از ۴ — انگیزه و چرایی\n\n" +
      "چه مسئله، نیاز یا خلائی باعث شده به سراغ کاسپیر بیایید و چرا اکنون برای شما مهم است؟",
    minLen: 24,
    minWords: 5,
  },
  {
    stage: "q_evidence",
    key: "screening_evidence",
    num: "۳ از ۴",
    title: "سوابق و شواهد قابل راستی‌آزمایی",
    prompt:
      "مرحله ۳ از ۴ — سوابق و شواهد\n\n" +
      "سابقه کاری، مهارت یا شاهد عینی خود را بنویسید (لینک گیت‌هاب، وب‌سایت، نمونه کار، شناسه کاربری یا شرح مستند فعالیت).",
    minLen: 20,
    minWords: 3,
  },
  {
    stage: "q_commitment",
    key: "screening_commitment",
    num: "۴ از ۴",
    title: "تعهد مشارکت در دوره گزینشی",
    prompt:
      "مرحله ۴ از ۴ — تعهد نهایی\n\n" +
      "سهمیه پذیرش محدود به حداکثر ۳ نفر در روز است. هفته‌ای چند ساعت مشارکت عملی خواهید داشت و چه بازخورد یا ارزشی به جمع می‌افزایید؟",
    minLen: 18,
    minWords: 4,
  },
];

function nextStepForStage(stage) {
  return SCREENING_STEPS.find((s) => s.stage === stage) || null;
}

function validateScreeningAnswer(step, rawText, otherTexts = []) {
  const txt = String(rawText || "").replace(/\s+/g, " ").trim();
  if (txt.length < step.minLen) {
    return {
      ok: false,
      error: `پاسخ این بخش باید حداقل ${fa(step.minLen)} نویسه و دارای توضیح مشخص باشد.`,
    };
  }
  if (/^(.)\1{5,}$/.test(txt) || /(.)\1{7,}/.test(txt)) {
    return { ok: false, error: "پاسخ نامعتبر یا تکراری است؛ لطفاً توضیح واقعی و روشن بنویسید." };
  }
  const words = txt.split(/\s+/).filter((w) => w.length >= 2);
  const uniq = new Set(words.map((w) => w.toLowerCase()));
  if (words.length < step.minWords || uniq.size < Math.max(2, step.minWords - 1)) {
    return {
      ok: false,
      error: `لطفاً با جزئیات بیشتری بنویسید (حداقل ${fa(step.minWords)} واژه معنادار).`,
    };
  }
  for (const prev of otherTexts) {
    if (prev && prev.trim().toLowerCase() === txt.toLowerCase()) {
      return { ok: false, error: "پاسخ تکراری قابل قبول نیست؛ هر پرسش نیاز به پاسخ مستقل دارد." };
    }
  }
  return { ok: true, value: txt.slice(0, 1200) };
}

function scoreDeterministicSignals(row) {
  const g = String(row.screening_goal || "").trim();
  const m = String(row.screening_motivation || "").trim();
  const e = String(row.screening_evidence || "").trim();
  const c = String(row.screening_commitment || "").trim();
  const combined = `${g} ${m} ${e} ${c}`.trim();

  let score = 0;

  // Depth & lexical variety across the 4 responses
  const allWords = combined.split(/\s+/).filter((w) => w.length >= 2);
  const uniqWords = new Set(allWords.map((w) => w.toLowerCase()));
  const diversity = allWords.length ? uniqWords.size / allWords.length : 0;

  if (g.length >= 45) score += 14; else if (g.length >= 20) score += 8;
  if (m.length >= 50) score += 14; else if (m.length >= 24) score += 8;
  if (e.length >= 45) score += 14; else if (e.length >= 20) score += 8;
  if (c.length >= 30) score += 10; else if (c.length >= 18) score += 6;

  if (diversity >= 0.65 && allWords.length >= 24) score += 12;
  else if (diversity >= 0.45 && allWords.length >= 14) score += 6;

  // Concrete verifiable evidence markers (URLs, GitHub, handles, numeric metrics)
  if (/https?:\/\/[^\s]+/i.test(e)) score += 12;
  if (/(github\.com|gitlab\.com|t\.me\/|@[a-z0-9_]{3,}|linkedin\.com)/i.test(e)) score += 8;
  if (/\d/.test(c) || /ساعت|روز|هفته|تست|بازخورد|پروژه/.test(c)) score += 6;

  // Account & social trust signals
  if (row.username) score += 4;
  if (row.phone_number) score += 4;
  if (row.referred_by) score += 6;

  // Penalties for copy-paste / overly generic buzzword fillers
  if (/تست|آزمایشی|سلام|خوب است|عالیه/.test(g) && g.length < 30) score -= 12;
  if (g.toLowerCase() === m.toLowerCase()) score -= 20;

  return Math.max(0, Math.min(100, Math.round(score)));
}

async function evaluateWithGemini(env, row, signalScore) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey || apiKey.length < 15) return null;

  const prompt = [
    "You are the strict admissions evaluator for Caspier, an invite-only product selecting 0 to 3 members per day.",
    "Evaluate the applicant's 4 Persian/English answers strictly. Penalize vague generic claims, fluff, or AI-generated boilerplate. Reward specific concrete goals, lived motivation, and verifiable real-world evidence.",
    `Signals score (0-100): ${signalScore}`,
    `Username present: ${Boolean(row.username)}, Referred: ${Boolean(row.referred_by)}`,
    `1) Goal: ${row.screening_goal || ""}`,
    `2) Motivation: ${row.screening_motivation || ""}`,
    `3) Evidence: ${row.screening_evidence || ""}`,
    `4) Commitment: ${row.screening_commitment || ""}`,
    'Return strict JSON with keys: {"ai_score": integer 0..100, "verdict": "strong"|"borderline"|"needs_evidence"|"reject", "summary_fa": "2 short dignified Persian sentences summarizing quality for Admin", "missing_fa": "1 concise Persian sentence if needs_evidence else empty string"}.',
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
      : aiScore >= 70
        ? "strong"
        : aiScore >= 42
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
  const signalScore = scoreDeterministicSignals(row);
  const aiRes = await evaluateWithGemini(env, row, signalScore).catch(() => null);

  const totalScore = aiRes
    ? Math.round(signalScore * 0.4 + aiRes.ai_score * 0.6)
    : signalScore;

  const needsMore =
    totalScore < 38 ||
    (aiRes && (aiRes.ai_verdict === "reject" || (aiRes.ai_verdict === "needs_evidence" && totalScore < 52)));

  const nextStage = needsMore ? "needs_evidence" : "ready_for_admin";
  const summaryFa =
    aiRes?.ai_summary ||
    (needsMore
      ? "پاسخ‌ها یا شواهد ارائه‌شده برای عبور از فیلتر اولیه کافی نبود و نیاز به مستندات دقیق‌تر دارد."
      : `ارزیابی سیگنال‌ها و شواهد انجام شد (امتیاز ترکیبی ${fa(totalScore)} از ۱۰۰). پرونده آماده تصمیم‌گیری ادمین است.`);

  const adminFeedback = needsMore
    ? aiRes?.missing_fa || "لطفاً هدف، انگیزه و به ویژه شواهد یا لینک نمونه کار خود را با جزئیات واقعی تکمیل و دوباره ارسال کنید."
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
    const kvAdmin = await kvGet(env, "admin_chat").catch(() => null);
    const targets = new Set([...adminIds, ...(kvAdmin ? [kvAdmin] : [])]);
    const alertJob = (async () => {
      for (const tid of targets) {
        if (String(tid) === String(row.telegram_user_id)) continue;
        await enqueueOutbox(env, tid, "admin_dossier_alert", {
          text:
            `پرونده جدید آماده گزینش ادمین (${fa(totalScore)}/۱۰۰)\n` +
            `نام: ${row.first_name || "عضو"}${row.username ? ` (@${row.username})` : ""}\n` +
            `خلاصه: ${summaryFa}\n\n` +
            "برای بررسی و تصمیم‌گیری (سهمیه ۰ تا ۳ نفر در روز)، در پنل یا دستور /panel اقدام کنید.",
        });
      }
      await drainOutbox(env, 5).catch(() => {});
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
  const kv = await kvGetMany(env, ["main_app_release_mode", "daily_admission_cap", "intake_phase"]).catch(() => ({}));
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
  if (cmd(/^\/selftest(?:@\w+)?(?:\s|$)/i)) return handleBotSelfTest(message, env);
  if (cmd(/^\/start(?:@\w+)?(?:\s|$)/i)) return handleStart(message, env, ctx);

  const userId = String(message.from.id);
  const name = nameOf(message.from);
  const bypassCh = /^(?:عضو شدم|تایید|تأیید|بررسی|ادامه|check|verify)$/i.test(text);
  const memberRaw = await checkChannelMembership(env, userId, bypassCh);
  const adminBypassConfig = !memberRaw.ok && memberRaw.configError && isAdminUser(env, userId);
  const member = adminBypassConfig
    ? { ...memberRaw, ok: true, adminConfigWarning: `توجه ادمین: ربات هنوز در کانال ${memberRaw.channel} ادمین نشده است (${memberRaw.reason}).` }
    : memberRaw;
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
        ? "وب‌سایت رسمی کاسپیر آمادهٔ نمایش است:"
        : "وب‌سایت رسمی کاسپیر در حال تکمیل نهایی است و به محض آماده‌شدن در همین بخش قرار می‌گیرد.",
      site ? { reply_markup: { inline_keyboard: [[{ text: "باز کردن وب‌سایت کاسپیر", web_app: { url: site } }]] } } : {}
    );
  }

  if (cmd(/^\/(?:me|card)(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? sendHome(env, message.chat.id, u, "پرونده عضویت و برنامه کاسپیر آماده است:", ctx)
      : sendMessage(env, message.chat.id, "برای آغاز مسیر عضویت و گزینش، ابتدا دستور /start را ارسال کنید.");
  }

  if (cmd(/^\/invite(?:@\w+)?(?:\s|$)/i)) {
    const u = await dbGetUser(env, userId);
    return u?.status === "verified"
      ? revealInvite(env, message.chat.id, u)
      : sendMessage(env, message.chat.id, "کد دعوت اختصاصی پس از ثبت اولیه باز می‌شود. برای شروع /start را بزنید.");
  }

  if (message.contact) return handleContact(message, env, ctx);

  if (bypassCh) {
    return handleStart(message, env, ctx, member);
  }

  // Handle interactive text reply if user is inside Telegram screening step
  const existing = await dbGetUser(env, userId);
  const currentStep = existing?.status === "verified" ? nextStepForStage(existing?.screening_stage) : null;
  if (currentStep && text && !text.startsWith("/")) {
    return handleBotScreeningAnswer(message, env, existing, currentStep, text, ctx);
  }

  return sendMessage(
    env,
    message.chat.id,
    "برای ادامه یکی از دستورهای زیر را انتخاب کنید:\n\n" +
      "• /start — آغاز یا پیگیری گزینش و ورود به برنامه\n" +
      "• /me — باز کردن برنامه کاسپیر و وضعیت پرونده\n" +
      "• /invite — دریافت کلید دعوت اختصاصی\n" +
      "• /apk — دریافت نسخه اندروید کاسپیر"
  );
}

async function handleBotScreeningAnswer(message, env, row, step, text, ctx) {
  const chatId = message.chat.id;
  const userId = String(row.telegram_user_id);
  const prevValues = [row.screening_goal, row.screening_motivation, row.screening_evidence, row.screening_commitment]
    .filter((_, idx) => idx < SCREENING_STEPS.findIndex((s) => s.stage === step.stage));

  const val = validateScreeningAnswer(step, text, prevValues);
  if (!val.ok) {
    return sendMessage(env, chatId, `${val.error}\n\n${step.prompt}`);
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
    return sendMessage(env, chatId, `ثبت شد.\n\n${nextStep.prompt}`);
  }

  await sendMessage(env, chatId, "پاسخ‌های شما ثبت شد. موتور راستی‌آزمایی چندمرحله‌ای در حال بررسی پرونده شماست...");
  const evaluated = await runStageTwoEvaluation(env, updated, ctx);
  if (evaluated.screening_stage === "needs_evidence") {
    return sendMessage(
      env,
      chatId,
      `پرونده شما برای عبور از فیلتر اولیه نیازمند تکمیل جزئیات است:\n\n${evaluated.admin_note || evaluated.ai_summary}\n\nبرای ویرایش و ارسال مجدد، مینی‌اپ یا نسخه اندروید را باز کنید و یا /start را بزنید.`
    );
  }
  return sendHome(
    env,
    chatId,
    evaluated,
    "ارزیابی اولیه با موفقیت گذرانده شد و پرونده شما برای تصمیم نهایی ادمین (سهمیه ۰ تا ۳ نفر در روز) ثبت گردید. هر دو محیط گزینش و نشان‌ها در برنامه قابل مشاهده است:",
    ctx
  );
}

async function sendApkCard(env, chatId) {
  const apk = await resolveAppUrl(env);
  if (!apk) {
    return sendMessage(
      env,
      chatId,
      "نسخهٔ رسمی اپلیکیشن اندروید کاسپیر به‌زودی منتشر می‌شود؛ به محض آماده شدن همین‌جا اطلاع می‌دهیم."
    );
  }
  return sendMessage(
    env,
    chatId,
    "اپلیکیشن بومی اندروید کاسپیر آماده نصب است.\n\n" +
      "در نسخه اندروید، علاوه بر گذرنامه گزینش و نشان‌های فلزی سه‌بعدی، پس از تایید دسترسی مستقیم به فضای کار اصلی کاسپیر خواهید داشت.",
    {
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [[{ text: "دریافت اپلیکیشن اندروید (APK)", url: apk }]],
      },
    }
  );
}

async function sendWelcomeStep(env, chatId, name) {
  return sendMessage(
    env,
    chatId,
    `${greeting()}، ${name}\n\n` +
      "به درگاه گزینش و نسخه اصلی کاسپیر خوش آمدید. پذیرش در این مرحله به‌صورت گزینشی و با بررسی هدف، انگیزه و سوابق واقعی (حداکثر ۳ نفر در روز) انجام می‌شود.\n\n" +
      "برای آغاز فرایند و تایید حساب، ادامه دهید؟",
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: "شروع احراز و گزینش", callback_data: "maz_register" }],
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
    `${name}، گام نخست ثبت شد\n\n` +
      "برای تایید اصالت حساب و امکان ورود به اپلیکیشن اندروید و مینی‌اپ، شماره همراه متصل به همین اکانت تلگرام را از دکمه پایین ارسال کنید.\n\n" +
      "شماره شما محرمانه نگه داشته می‌شود و هر زمان بخواهید با /stop به‌طور کامل پاک خواهد شد.",
    {
      reply_markup: {
        keyboard: [[{ text: "ارسال و تایید شماره من", request_contact: true }]],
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
    ? { ...memberRaw, ok: true, adminConfigWarning: `توجه ادمین: ربات هنوز در کانال ${memberRaw.channel} ادمین نشده است.` }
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
        `${greeting()}، ${name}\n\nهویت حساب شما روی سرور تایید شده است. پیش از آغاز مرحله گزینش و نمایش پرونده، وارد برنامه کاسپیر شوید و «قوانین، مقررات و خط مشی» را مطالعه و امضا کنید:${warnLine}`,
        ctx
      );
    }
    const activeStep = nextStepForStage(existing.screening_stage);
    if (activeStep && access.screeningOpen) {
      await sendHome(
        env,
        chatId,
        existing,
        `${greeting()}، ${name}\n\nپرونده گزینش شما هنوز تکمیل نشده است. می‌توانید همین‌جا در چت پاسخ بدهید یا در برنامه فرم را پر کنید:${warnLine}`,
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
          `${greeting()}، ${name}\n\nاحراز اولیه و تعهدنامه شما فعال است. برای ورود به مرحله گزینش (۰ تا ۳ پذیرش روزانه)، ۴ پرسش دقیق زیر را تکمیل کنید (یا در برنامه پاسخ دهید):${warnLine}`,
          ctx
        );
        return sendMessage(env, chatId, SCREENING_STEPS[0].prompt);
      }
      return sendHome(
        env,
        chatId,
        existing,
        `${greeting()}، ${name}\n\nحساب شما با موفقیت توسط سرور وریفای و ثبت شده است. پرسش‌های گزینش هنوز برای عموم فعال نشده‌اند؛ به محض انتخاب حساب شما از سوی مدیریت، پیام «شما انتخاب شدید» همین‌جا ارسال خواهد شد.${warnLine}`,
        ctx
      );
    }
    return sendHome(
      env,
      chatId,
      existing,
      `${greeting()}، ${name}\n\nبرنامه کاسپیر و وضعیت پرونده شما هم‌اکنون در دسترس است:${warnLine}`,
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
        : `هنوز عضویت شما در ${member.channel} ثبت نشده است. ابتدا در کانال عضو شوید و دوباره بررسی کنید.`;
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

    const ansPromise = answerCallback(env, cb.id, "عضویت شما تایید شد", false);
    const editPromise = cb.message?.message_id
      ? editMessage(env, chatId, cb.message.message_id, `عضویت شما در کانال رسمی کاسپیر (${member.channel}) تایید شد.`)
      : Promise.resolve();

    let nextStepPromise;
    if (u?.status === "verified") {
      nextStepPromise = sendHome(
        env,
        chatId,
        u,
        `${greeting()}، ${name}\n\nخوش برگشتید؛ پرونده شما در کاسپیر آماده نمایش است:`,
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
    await kvSet(env, `u_meta:${userId}`, "{}").catch(() => {});
    return editMessage(
      env,
      chatId,
      cb.message.message_id,
      "انتخاب شما محترم است.\n\nپیامی برایتان ارسال نخواهد شد و هر زمان مایل بودید می‌توانید با /start برگردید."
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
      : sendMessage(env, chatId, "کد دعوت اختصاصی پس از ثبت شماره باز می‌شود. برای شروع /start را بزنید.");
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
      editMessage(env, chatId, cb.message.message_id, "درخواست گزینش ثبت شد."),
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
      "برای حفظ امنیت حساب، فقط شماره متصل به همین اکانت تلگرام پذیرفته می‌شود. از دکمه «ارسال و تایید شماره من» در پایین صفحه استفاده کنید.",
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
      "شماره به‌درستی خوانده نشد. لطفاً یک بار دیگر با دکمهٔ «ارسال و تایید شماره من» امتحان کنید."
    );
  }

  const now = new Date().toISOString();
  const intakePhaseVal = await kvGet(env, "intake_phase").catch(() => null);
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
    ? `${name}، هویت و شماره شما تایید شد.\n\nنشان اولیه «عضو کاسپیر» ثبت شد. اکنون ۴ پرسش گزینش را همین‌جا در ربات یا در برنامه تکمیل کنید:`
    : `${name}، هویت و شماره شما توسط سرور با موفقیت وریفای و تایید شد.\n\n` +
      "نشان اولیه «عضو کاسپیر» به نام شما ثبت شد. اکنون برنامه کاسپیر را باز کنید، قوانین و خط مشی را مطالعه و امضا نمایید؛ به محض انتخاب شدن شما از سوی مدیریت، پیام «شما انتخاب شدید» برایتان ارسال خواهد شد.";

  await sendMessage(env, chatId, verifyLead, { reply_markup: { remove_keyboard: true } });

  const homePromise = sendHome(env, chatId, doneRow, "برنامه کاسپیر و وضعیت پرونده در دسترس است:", ctx);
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
          1: "نشان «هم‌مسیر» در کلکسیون شما باز شد.",
          5: "نشان «شاخص» برای حلقه ۵ نفره شما ثبت شد.",
          10: "نشان «ستاره» به نام شما ثبت شد.",
        };
        await enqueueOutbox(env, row.referred_by, "referral_notice", {
          text:
            `یکی از همراهانی که معرفی کردید در کاسپیر تایید اولیه شد.` +
            (n ? ` تا اینجا ${fa(n)} همراه تاییدشده از مسیر شما پیوسته‌اند.` : "") +
            (MS[n] ? `\n\n${MS[n]}` : ""),
        }).catch(() => {});
      })()
    : Promise.resolve();

  await Promise.allSettled([homePromise, firstQuestionPromise, refPromise]);
}

async function homeRows(env) {
  const [base, apk] = await Promise.all([publicUrl(env), resolveAppUrl(env)]);
  const site = siteUrl(env);
  const rows = [];
  if (base.startsWith("https://")) {
    rows.push([{ text: "ورود به برنامه کاسپیر و پرونده من", web_app: { url: `${base}/app` } }]);
  }
  if (apk) {
    rows.push([{ text: "دریافت نسخه اندروید کاسپیر (APK)", url: apk }]);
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
      menu_button: { type: "web_app", text: "کاسپیر", web_app: { url: `${base}/app` } },
    }).catch(() => null);
    if (ctx?.waitUntil) ctx.waitUntil(menuJob);
  }
  if (!row.invite_at) rows.push([{ text: "گشودن کد دعوت اختصاصی", callback_data: "maz_invite" }]);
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
        text: "ارسال دعوت‌نامه برای همراهان",
        url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(SHARE_TEXT)}`,
      },
    ]);
  }
  rows.push(...(await homeRows(env)));
  return sendMessage(
    env,
    chatId,
    `رمز دعوت اختصاصی شما:\n\n` +
      `<code>CSP-${code}</code>\n\n` +
      (link ? `نشانی مستقیم:\n${link}\n\n` : "") +
      "هر همراهی که از این مسیر وارد شود به اعتبار پرونده شما افزوده می‌شود." +
      (first ? "\n\nنشان «کاشف» هم‌اکنون در کلکسیون شما فعال شد." : ""),
    { parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } }
  );
}

async function handleStop(message, env) {
  const userId = String(message.from.id);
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
  await sendMessage(
    env,
    message.chat.id,
    "درخواست شما انجام شد.\n\nتمام اطلاعات پرونده و شماره شما به‌طور کامل پاک شد و دیگر پیامی ارسال نمی‌شود. هر زمان مایل بودید، با /start می‌توانید دوباره شروع کنید.",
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
    `میز مدیریت کاسپیر آماده است.\n\nدکمه پایین به‌طور خودکار با نشست امن تلگرام باز می‌شود. برای باز کردن در مرورگر نیز این لینک ۵ دقیقه اعتبار دارد:\n${base}/login?t=${token}`,
    {
      disable_web_page_preview: true,
      ...(base.startsWith("https://")
        ? { reply_markup: { inline_keyboard: [[{ text: "باز کردن پنل مدیریت کاسپیر", web_app: { url: base } }]] } }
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
    "حالت تست ادمین فعال شد: پرونده شما به مرحله ۱ پرسش‌نامه بازگشت و دسترسی مستقیم نسخه اصلی برای تست موقتاً بسته شد تا کل مراحل را خودتان تجربه و تایید کنید.\n\n" +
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
      "<b>کد ورود به برنامه کاسپیر</b>\n\n" +
      `کد یک‌بارمصرف: <code>${otp}</code>\n` +
      "اعتبار این کد ۳ دقیقه است. اگر شما درخواست نداده‌اید، این پیام را نادیده بگیرید.";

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
    const mine = encodeURIComponent(row.verified_at || row.updated_at || new Date().toISOString());
    [pos, total, refs] = await Promise.all([
      dbCount(env, `status=eq.verified&verified_at=lte.${mine}`).catch(() => 0),
      dbCount(env, "status=eq.verified").catch(() => 0),
      dbCount(env, `referred_by=eq.${encodeURIComponent(id)}&status=eq.verified`).catch(() => 0),
    ]);
    pos = Math.max(1, pos);
    total = Math.max(pos, total);
  }

  const invited = !!row?.invite_at;
  const code = inviteCode(id);
  const bot = await botUsername(env).catch(() => null);
  const nextMilestone = [1, 5, 10].find((x) => x > refs) || null;
  const c = { verified: status === "verified", position: pos, referrals: refs, invited };
  const access = await resolveAccessContext(env, row);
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
  };
}

async function handleAppState(request, env, ctx = null) {
  try {
    const row = await authenticateAppSession(request, env);
    if (!row) return J({ error: "نشست شما منقضی یا لغو شده است؛ لطفاً دوباره وارد شوید." }, 401);

    const id = String(row.telegram_user_id);
    if (limited(`app:${id}`)) return J({ error: RETRY }, 429);

    ctx?.waitUntil?.(drainOutbox(env, 6).catch(() => {}));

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

    ctx?.waitUntil?.(drainOutbox(env, 6).catch(() => {}));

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

    const answers = [body.goal, body.motivation, body.evidence, body.commitment].map((v) => cleanUserText(v, 1500));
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
      screening_evidence: cleanValues[2],
      screening_commitment: cleanValues[3],
      screening_stage: "under_review",
      screening_submitted_at: now,
      updated_at: now,
    });

    const evaluated = await runStageTwoEvaluation(env, saved || {
      ...row,
      screening_goal: cleanValues[0],
      screening_motivation: cleanValues[1],
      screening_evidence: cleanValues[2],
      screening_commitment: cleanValues[3],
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
    const kvAdmin = await kvGet(env, "admin_chat").catch(() => null);
    const targets = new Set([...adminIds, ...(kvAdmin ? [kvAdmin] : [])]);
    const notifyJob = (async () => {
      for (const tid of targets) {
        await enqueueOutbox(env, tid, "member_relay_notice", {
          text:
            `پیام مستقیم از ${auth.row.first_name || "عضو"} (${auth.id}):\n\n` +
            `${text}\n\n` +
            "برای پاسخ، از بخش «اعضا و رله» در پنل مدیریت اقدام کنید.",
        });
      }
      await drainOutbox(env, 5).catch(() => {});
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
      text: "درخواست حذف پرونده از طریق اپلیکیشن ثبت شد و اطلاعات شما پاک گردید. هر زمان بخواهید با /start می‌توانید دوباره شروع کنید.",
    }).catch(() => null);

    return J({ ok: true, status: "declined", message: "اطلاعات شما با موفقیت پاک‌سازی شد." });
  } catch (e) {
    console.error("api/optout error:", e?.message || "unknown");
    return J({ error: RETRY }, 500);
  }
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
  const [rows, metaRaw] = await Promise.all([
    dbRequest(env, `${TABLE}?telegram_user_id=eq.${encodeURIComponent(id)}&select=*`, { method: "GET" }),
    kvGet(env, `u_meta:${id}`).catch(() => null),
  ]);
  const sqlRow = rows?.[0] || null;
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
