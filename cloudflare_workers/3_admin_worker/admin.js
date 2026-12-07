const SEC = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const COOKIE_NAME = "caspier_admin";
const SESSION_TTL_SEC = 28800; // 8 hours
const VALID_STATUSES = ["invited", "awaiting_contact", "awaiting_otp", "verified", "declined"];
const VALID_STAGES = ["not_started", "q_goal", "q_motivation", "q_evidence", "q_commitment", "under_review", "needs_evidence", "ready_for_admin", "admitted", "rejected"];
const DEFAULT_CHANNEL = "@CaspierChannel";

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

const ADMIN_CONFIG_KEYS = new Set([
  "admin_chat",
  "bot_mode",
  "public_url",
  "app_download_url",
  "required_channel",
  "daily_admission_cap",
  "main_app_release_mode",
  "intake_phase",
]);
let _lastAdminFetchRef = null;
let adminKvCache = null;
let adminKvCacheAt = 0;
let adminKvInFlight = null;
let globalAdminTgPauseUntil = 0;

function invalidateAdminKvConfig() {
  adminKvCache = null;
  adminKvCacheAt = 0;
}

function checkAdminIsolateEpoch() {
  if (typeof fetch === "function" && _lastAdminFetchRef !== fetch) {
    _lastAdminFetchRef = fetch;
    invalidateAdminKvConfig();
    adminKvInFlight = null;
    globalAdminTgPauseUntil = 0;
  }
}

async function getAdminKvConfig(env, force = false) {
  checkAdminIsolateEpoch();
  const now = Date.now();
  if (!force && adminKvCache && now - adminKvCacheAt < 20_000) {
    return adminKvCache;
  }
  if (adminKvInFlight) return adminKvInFlight;
  adminKvInFlight = (async () => {
    try {
      const kv = (await kvGetMany(env, [...ADMIN_CONFIG_KEYS]).catch(() => null)) || {};
      adminKvCache = kv;
      adminKvCacheAt = Date.now();
      return kv;
    } finally {
      adminKvInFlight = null;
    }
  })();
  return adminKvInFlight;
}

function randomAdminHex(byteLen = 4) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(request, env, ctx) {
    checkAdminIsolateEpoch();
    const res = await handleRequest(request, env, ctx);
    const h = new Headers(res.headers);
    for (const k in SEC) h.set(k, SEC[k]);
    return new Response(res.body, { status: res.status, headers: h });
  },

  async scheduled(event, env, ctx) {
    checkAdminIsolateEpoch();
    ctx.waitUntil(
      runCron(env, ctx).catch((e) => console.error("admin cron error:", e?.message || "unknown"))
    );
  },
};

async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // per-IP anti-abuse: sign-in doors get a tight bucket, the rest of the API a wide one (memory only, per isolate)
  if (path === "/login" || path.startsWith("/api/auth/")) {
    if (admIpLimited(request, "auth", 20)) return jsonErr("تلاش‌های ورود زیاد بود؛ یک دقیقه بعد دوباره امتحان کنید.", 429);
  } else if (path.startsWith("/api/") && admIpLimited(request, "api", 600)) {
    return jsonErr("درخواست‌ها زیاد بود؛ چند ثانیه بعد دوباره امتحان کنید.", 429);
  }

  if (path === "/login") {
    if (method === "GET") return handleLoginGet(env, url);
    if (method === "POST") return handleLoginPost(request, env, url);
    return new Response("Method not allowed", { status: 405 });
  }

  if (method === "GET" && path === "/logout") {
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/",
        "Cache-Control": "no-store",
        "Set-Cookie": buildAdminCookie("", 0),
      },
    });
  }

  if (method === "POST" && path === "/api/auth/telegram") {
    return handleTelegramAuth(request, env, url);
  }
  if (method === "POST" && path === "/api/auth/token") {
    return handleTokenAuth(request, env, url);
  }

  const admin = await authenticateAdmin(request, env);
  const mtBlocked = await admMtBlocked(env, admin);

  if (method === "GET" && (path === "/" || path === "/classic")) {
    if (mtBlocked) return admMtPage();
    return new Response(path === "/" ? PRO_HTML : HTML, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; img-src 'self' blob: data:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline' https://telegram.org; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors https://web.telegram.org https://telegram.org",
      },
    });
  }

  if (!path.startsWith("/api/")) {
    return new Response("Not found", { status: 404 });
  }

  if (!admin) {
    return jsonErr("نشست مدیریتی فعال نیست؛ در ربات تلگرام دستور /panel را بفرستید.", 401);
  }
  if (mtBlocked) return admMtJson(); // maintenance: only the owner uses the panel

  if (method === "POST") {
    if (request.headers.get("X-Caspier-Admin") !== "1") {
      return jsonErr("درخواست نامعتبر است (CSRF).", 403);
    }
    const origin = request.headers.get("Origin");
    if (!isAllowedPostOrigin(origin, url, admin.via === "bearer")) {
      return jsonErr("مبدا درخواست مجاز نیست.", 403);
    }
  }

  // optional second factor: only when ADMIN_TOTP_SECRET is set; a session without it reaches nothing but this door
  if (method === "POST" && path === "/api/auth/totp") return handleTotpVerify(request, env, admin);
  if (!admin.mfa) return J({ error: "کد تأیید دومرحله‌ای لازم است.", totp_required: true }, 403);

  // roles: every route is checked on the server (owner / admin / support), see _work/admin_pro.js
  const denied = proGuard(admin, method, path);
  if (denied) return denied;

  try {
    const proRes = await proRoute(request, env, ctx, admin, url, path, method);
    if (proRes) return proRes;
    if (method === "GET" && path === "/api/health") return await apiHealth(env);
    if (method === "GET" && path === "/api/stats") return await infraStatsAugment(env, await apiStats(env, admin));
    if (method === "GET" && path === "/api/curation") return await apiCurationList(env, url);
    if (method === "GET" && path === "/api/users") return await apiUsers(env, url);
    if (method === "GET" && path === "/api/export") return await apiUsersExport(env, url, admin);
    if (method === "GET" && path === "/api/audience") return await apiAudience(env, url);
    if (method === "POST" && path === "/api/photo") return await admAudited(env, ctx, admin, "photo_upload", null, apiPhoto(request, env, admin));
    if (method === "GET" && path === "/api/broadcasts") return await apiBroadcastsList(env);
    if (method === "POST" && path === "/api/broadcasts") return await admAudited(env, ctx, admin, "broadcast_create", null, apiBroadcastCreate(request, env, admin));
    if (method === "GET" && path === "/api/outbox") return await apiOutboxList(env);
    if (method === "POST" && path === "/api/outbox/flush") return await apiOutboxFlush(request, env, admin);
    if (method === "GET" && path === "/api/relay") return await apiRelayList(env, url);
    if (method === "GET" && path === "/api/settings") return await apiSettingsGet(env);
    if (method === "POST" && path === "/api/settings") return await apiSettingsSave(request, env, admin);
    if (method === "POST" && path === "/api/settings/test") return await admAudited(env, ctx, admin, "settings_test", null, apiSettingsTest(env, ctx));
    if (method === "POST" && path === "/api/admin/self-test") return await apiAdminSelfTest(request, env, admin, ctx);
    if (method === "POST" && path === "/api/bot/polling") return await apiBotPolling(env, admin);
    if (method === "POST" && path === "/api/bot/emergency-poll") return await apiBotPolling(env, admin, true);
    if (method === "POST" && path === "/api/bot/fast") return await apiBotFast(env, admin);
    if (method === "POST" && path === "/api/bot/webhook") return await apiBotWebhook(request, env, admin);
    if (method === "POST" && path === "/api/bot/menu") return await apiBotMenu(env, admin);
    if (method === "POST" && path === "/api/bot/commands") return await apiBotCommands(env, admin);
    if (method === "POST" && path === "/api/bot/texts") return await apiBotTexts(env, admin);
    if (method === "POST" && path === "/api/bot/test-channel") return await admAudited(env, ctx, admin, "bot_test_channel", null, apiBotTestChannel(env));
    if (method === "GET" && path === "/api/captcha") return await apiCaptchaGet(env);
    if (method === "POST" && path === "/api/captcha") return await apiCaptchaSave(request, env, admin);
    if (method === "POST" && path === "/api/captcha/link") return await admAudited(env, ctx, admin, "captcha_link", null, apiCaptchaLink(request, env));
    if (method === "GET" && path === "/api/audit") return await apiAudit(env);
    if (method === "GET" && path === "/api/maintenance") return await apiMaintenanceGet(env);
    if (method === "POST" && path === "/api/maintenance") return await admAudited(env, ctx, admin, "maintenance_toggle", null, apiMaintenanceSet(request, env, admin));

    const curationMatch = path.match(/^\/api\/curation\/([^/]+)\/decide$/);
    if (curationMatch && method === "POST") {
      const targetId = decodeURIComponent(curationMatch[1]);
      if (!/^\d{1,20}$/.test(targetId)) return jsonErr("شناسه کاربر نامعتبر است.", 400);
      return await apiCurationDecide(request, env, targetId, admin, ctx);
    }

    const relayMatch = path.match(/^\/api\/relay\/([^/]+)\/reply$/);
    if (relayMatch && method === "POST") {
      const targetId = decodeURIComponent(relayMatch[1]);
      if (!/^\d{1,20}$/.test(targetId)) return jsonErr("شناسه کاربر نامعتبر است.", 400);
      return await apiRelayReply(request, env, targetId, admin, ctx);
    }

    const userMatch = path.match(/^\/api\/users\/([^/]+)\/(message|reveal|erase)$/);
    if (userMatch && method === "POST") {
      const targetId = decodeURIComponent(userMatch[1]);
      if (!/^\d{1,20}$/.test(targetId)) return jsonErr("شناسه کاربر نامعتبر است.", 400);
      if (userMatch[2] === "message") return await apiUserMessage(request, env, targetId, admin, ctx);
      if (userMatch[2] === "reveal") return await apiUserReveal(env, targetId, admin);
      if (userMatch[2] === "erase") return await apiUserErase(env, targetId, admin);
    }

    const bcExportMatch = path.match(/^\/api\/broadcasts\/(\d+)\/export$/);
    if (bcExportMatch && method === "GET") {
      const bid = Number(bcExportMatch[1]);
      if (!Number.isSafeInteger(bid) || bid <= 0) return jsonErr("شناسه پیام نامعتبر است.", 400);
      return await admAudited(env, ctx, admin, "broadcast_export", String(bid), apiBroadcastExport(env, bid));
    }

    const bcMatch = path.match(/^\/api\/broadcasts\/(\d+)\/(test|start|tick|pause|resume|cancel|retry)$/);
    if (bcMatch && method === "POST") {
      const bid = Number(bcMatch[1]);
      if (!Number.isSafeInteger(bid) || bid <= 0) return jsonErr("شناسه پیام نامعتبر است.", 400);
      const action = bcMatch[2];
      if (action === "test") return await admAudited(env, ctx, admin, "broadcast_test", String(bid), apiBroadcastTest(env, bid, admin));
      if (action === "start") return await apiBroadcastStart(request, env, bid, admin);
      if (action === "tick") return await apiBroadcastTick(env, bid);
      if (action === "pause") return await apiBroadcastStatusChange(env, bid, "paused", admin, "broadcast_pause");
      if (action === "resume") return await apiBroadcastStatusChange(env, bid, "sending", admin, "broadcast_resume");
      if (action === "cancel") return await apiBroadcastStatusChange(env, bid, "cancelled", admin, "broadcast_cancel");
      if (action === "retry") return await apiBroadcastRetry(env, bid, admin);
    }

    return jsonErr("مسیر پیدا نشد.", 404);
  } catch (e) {
    console.error("admin api error:", e?.message || "unknown");
    await proRecordError(env, path, e);
    return jsonErr(e?.message || "خطای سرور", 500);
  }
}

// ============================================================================
// Authentication (Dual: Telegram WebApp HMAC initData + Nonce-Safe /login + Token)
// ============================================================================

function buildAdminCookie(token, maxAge = SESSION_TTL_SEC) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAge}`;
}

function isAllowedWebViewOrigin(origin, url) {
  if (!origin) return true;
  if (origin === url.origin) return true;
  return origin === "https://web.telegram.org" || origin === "https://telegram.org" || origin === "null";
}

function isAllowedPostOrigin(origin, url, isBearer) {
  if (!origin) return true;
  if (origin === url.origin) return true;
  return Boolean(isBearer && isAllowedWebViewOrigin(origin, url));
}

function allowedAdminIds(env) {
  return (env.ADMIN_TELEGRAM_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function isAllowedAdminId(env, uid) {
  const allowed = allowedAdminIds(env);
  if (!allowed.length) return false;
  return allowed.includes(String(uid));
}

async function handleTelegramAuth(request, env, url) {
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return jsonErr("ADMIN_SESSION_SECRET روی سرور تنظیم نشده است.", 500);
  }
  if (request.headers.get("X-Caspier-Admin") !== "1") {
    return jsonErr("درخواست نامعتبر است.", 403);
  }
  const origin = request.headers.get("Origin");
  if (!isAllowedWebViewOrigin(origin, url)) {
    return jsonErr("مبدا درخواست مجاز نیست.", 403);
  }

  const parsed = await readJsonBounded(request, 16384);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const body = parsed.data;
  const b64Header = request.headers.get("X-Tg-InitData-B64");
  const initRaw = (b64Header ? decodeB64uUtf8(b64Header) : "") || String(body?.initData || "").trim();
  const user = await verifyTelegramInitData(env, initRaw);
  if (!user?.id) {
    return jsonErr("احراز تلگرام معتبر نیست؛ پنل را از دکمه /panel داخل ربات باز کنید.", 401);
  }
  const uid = String(user.id);
  if (!(await proIsStaff(env, uid))) {
    return jsonErr("این شناسه تلگرام دسترسی مدیریت ندارد.", 403);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const sessionToken = await signToken(env.ADMIN_SESSION_SECRET, {
    k: "admin_sess",
    u: uid,
    e: nowSec + SESSION_TTL_SEC,
  });

  await writeAudit(env, `tg:${uid}`, "admin_tg_auth", uid, { via: "webapp" }).catch(() => {});

  return new Response(
    JSON.stringify({
      ok: true,
      admin_id: uid,
      label: `ادمین (${uid})`,
      session_token: sessionToken,
      expires_in: SESSION_TTL_SEC,
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Set-Cookie": buildAdminCookie(sessionToken, SESSION_TTL_SEC),
      },
    }
  );
}

async function handleTokenAuth(request, env, url) {
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return jsonErr("ADMIN_SESSION_SECRET روی سرور تنظیم نشده است.", 500);
  }
  if (request.headers.get("X-Caspier-Admin") !== "1") {
    return jsonErr("درخواست نامعتبر است.", 403);
  }
  const origin = request.headers.get("Origin");
  if (!isAllowedWebViewOrigin(origin, url)) {
    return jsonErr("مبدا درخواست مجاز نیست.", 403);
  }

  const parsed = await readJsonBounded(request, 8192);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  let rawInput = String(parsed.data?.token || parsed.data?.t || "").trim();
  if (!rawInput) return jsonErr("لینک یا توکن ورود را وارد کنید.", 400);
  if (/^https?:\/\//i.test(rawInput)) {
    try {
      rawInput = new URL(rawInput).searchParams.get("t") || "";
    } catch {
      rawInput = "";
    }
  } else if (rawInput.includes("t=")) {
    try {
      rawInput = new URLSearchParams(rawInput.replace(/^[^?]*\?/, "")).get("t") || rawInput;
    } catch {}
  }

  const payload = await verifyToken(env.ADMIN_SESSION_SECRET, rawInput);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload || payload.k !== "login" || !payload.u || !Number.isFinite(payload.e) || payload.e < nowSec) {
    return jsonErr("لینک یا توکن ورود منقضی یا نامعتبر است؛ دوباره در ربات /panel بزنید.", 401);
  }
  const uid = String(payload.u);
  if (!(await proIsStaff(env, uid))) {
    return jsonErr("این شناسه دسترسی مدیریت ندارد.", 403);
  }

  const nonceKey = `adm_nonce:${await sha256Hex(payload.jti || rawInput)}`;
  const alreadyUsed = await kvGet(env, nonceKey).catch(() => null);
  if (alreadyUsed) {
    return jsonErr("این توکن ورود پیش‌تر مصرف شده است؛ دوباره در ربات /panel بزنید.", 401);
  }
  await kvSet(env, nonceKey, new Date().toISOString()).catch(() => {});

  const sessionToken = await signToken(env.ADMIN_SESSION_SECRET, {
    k: "admin_sess",
    u: uid,
    e: nowSec + SESSION_TTL_SEC,
  });
  await writeAudit(env, `tg:${uid}`, "admin_login", uid, { via: "token_api" }).catch(() => {});

  return new Response(
    JSON.stringify({
      ok: true,
      admin_id: uid,
      label: `ادمین (${uid})`,
      session_token: sessionToken,
      expires_in: SESSION_TTL_SEC,
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Set-Cookie": buildAdminCookie(sessionToken, SESSION_TTL_SEC),
      },
    }
  );
}

// GET /login?t=... renders an auto-POST bridge WITHOUT consuming the one-time nonce
// so Telegram link preview crawlers never invalidate the user's login URL.
async function handleLoginGet(env, url) {
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return new Response("ADMIN_SESSION_SECRET is not configured properly.", { status: 500 });
  }
  const token = url.searchParams.get("t") || "";
  const payload = await verifyToken(env.ADMIN_SESSION_SECRET, token);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload || payload.k !== "login" || !payload.u || !Number.isFinite(payload.e) || payload.e < nowSec) {
    return new Response(UNAUTH_HTML, { status: 401, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (!(await proIsStaff(env, payload.u))) {
    return new Response("Forbidden", { status: 403 });
  }
  const nonceKey = `adm_nonce:${await sha256Hex(payload.jti || token)}`;
  const alreadyUsed = await kvGet(env, nonceKey).catch(() => null);
  if (alreadyUsed) {
    return new Response("این لینک ورود پیش‌تر مصرف شده است؛ لطفاً دوباره در ربات /panel بزنید.", {
      status: 401,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const escapedToken = escapeHtml(token);
  const bridge = `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ورود امن مدیریت کاسپیر</title><style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F5F5F7;color:#1D1D1F;font:15px/1.8 system-ui,-apple-system,Tahoma,sans-serif;padding:24px;text-align:center}.c{max-width:400px;width:100%;background:#FFFFFF;border:1px solid rgba(0,0,0,.08);border-radius:22px;padding:24px;box-shadow:0 16px 36px -14px rgba(0,0,0,.10)}p{margin:0 0 18px;color:#6E6E73;font-size:13.5px}button{width:100%;min-height:46px;background:#0071E3;color:#FFFFFF;border:0;border-radius:999px;font:700 15px inherit;cursor:pointer}@media(prefers-color-scheme:dark){body{background:#0A0B0E;color:#F5F5F7}.c{background:#16181D;border-color:rgba(255,255,255,.10)}p{color:#9A9CA6}button{background:#2997FF}}</style><body><form id="f" class="c" method="POST" action="/login"><input type="hidden" name="t" value="${escapedToken}"><h1 style="margin:0 0 8px;font-size:18px">تایید نشست مدیریتی کاسپیر</h1><p>در حال انتقال امن به میز گزینش و مدیریت...</p><button type="submit">ورود به پنل مدیریت</button></form><script>try{document.getElementById("f").submit()}catch(e){}</script></body></html>`;
  return new Response(bridge, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
    },
  });
}

async function handleLoginPost(request, env, url) {
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return new Response("ADMIN_SESSION_SECRET is not configured properly.", { status: 500 });
  }
  const ctype = request.headers.get("Content-Type") || "";
  let token = url.searchParams.get("t") || "";
  if (ctype.includes("application/x-www-form-urlencoded")) {
    const rawForm = await readBoundedText(request, 8192);
    if (rawForm === null) return new Response("Payload too large", { status: 413 });
    const fd = new URLSearchParams(rawForm);
    token = fd.get("t") || token;
  } else if (ctype.includes("application/json")) {
    const parsed = await readJsonBounded(request, 8192);
    if (!parsed.ok) return new Response(parsed.error, { status: parsed.status });
    token = parsed.data?.t || token;
  }

  const payload = await verifyToken(env.ADMIN_SESSION_SECRET, token);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload || payload.k !== "login" || !payload.u || !Number.isFinite(payload.e) || payload.e < nowSec) {
    return new Response(UNAUTH_HTML, { status: 401, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (!(await proIsStaff(env, payload.u))) {
    return new Response("Forbidden", { status: 403 });
  }

  const nonceKey = `adm_nonce:${await sha256Hex(payload.jti || token)}`;
  const alreadyUsed = await kvGet(env, nonceKey).catch(() => null);
  if (alreadyUsed) {
    return new Response("این لینک ورود پیش‌تر استفاده شده است؛ لطفاً دوباره /panel بزنید.", {
      status: 401,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  await kvSet(env, nonceKey, new Date().toISOString()).catch(() => {});

  const sessionToken = await signToken(env.ADMIN_SESSION_SECRET, {
    k: "admin_sess",
    u: String(payload.u),
    e: nowSec + SESSION_TTL_SEC,
  });

  await writeAudit(env, `tg:${payload.u}`, "admin_login", String(payload.u), { via: "link_post" }).catch(() => {});

  return new Response(null, {
    status: 302,
    headers: {
      Location: "/",
      "Cache-Control": "no-store",
      "Set-Cookie": buildAdminCookie(sessionToken, SESSION_TTL_SEC),
    },
  });
}

async function authenticateAdmin(request, env) {
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) return null;

  let raw = null;
  let via = "cookie";
  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    raw = authHeader.slice(7).trim();
    via = "bearer";
  }
  if (!raw) {
    const cookieHeader = request.headers.get("Cookie") || "";
    const cookies = cookieHeader.split(";").map((c) => c.trim());
    for (const c of cookies) {
      if (c.startsWith(`${COOKIE_NAME}=`)) {
        raw = c.slice(COOKIE_NAME.length + 1);
        via = "cookie";
        break;
      }
    }
  }
  if (!raw) return null;

  const payload = await verifyToken(env.ADMIN_SESSION_SECRET, raw);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload || payload.k !== "admin_sess" || !payload.u || !Number.isFinite(payload.e) || payload.e < nowSec) {
    return null;
  }
  const role = await proRoleOf(env, payload.u);
  if (!role) {
    return null;
  }
  return { id: String(payload.u), label: `ادمین (${payload.u})`, role, via, mfa: !adminTotpSecret(env) || payload.m === 1, exp: payload.e };
}

// ============================================================================
// Health & Stats
// ============================================================================

async function apiHealth(env) {
  const checks = [];

  let dbOk = false;
  try {
    await dbRequest(env, "casper_members?select=telegram_user_id,screening_stage,app_access_granted&limit=1");
    dbOk = true;
  } catch {}
  checks.push({
    name: "اتصال به Supabase و ستون‌های گزینش",
    ok: dbOk,
    hint: "اسکریپت به‌روزشده RUN_THIS_IN_SUPABASE.sql را در SQL Editor دیتابیس Supabase اجرا کنید.",
  });

  let tablesOk = false;
  try {
    await Promise.all([
      dbRequest(env, "casper_broadcasts?select=id&limit=1"),
      dbRequest(env, "casper_broadcast_targets?select=id&limit=1"),
      dbRequest(env, "casper_audit_log?select=id&limit=1"),
      dbRequest(env, "casper_kv?select=key&limit=1"),
      dbRequest(env, "casper_outbox?select=id&limit=1"),
      dbRequest(env, "casper_member_notes?select=id&limit=1"),
      dbRequest(env, "casper_relay_messages?select=id&limit=1"),
    ]);
    tablesOk = true;
  } catch {}
  checks.push({
    name: "جدول‌های صف پیام، کارپوشه و ارتباط دوطرفه",
    ok: tablesOk,
    hint: "اسکریپت کامل RUN_THIS_IN_SUPABASE.sql را در Supabase اجرا کنید تا جدول‌های casper_* ساخته شوند.",
  });

  // Broadcast pipeline: the live casper_broadcasts may be the legacy table (no html/started_at/updated_at).
  // The sender tolerates that; this line only tells the admin which shape is live.
  let bcSchema = "modern";
  try {
    await dbRequest(env, "casper_broadcasts?select=id,html,started_at,updated_at&limit=1");
  } catch (e) {
    bcSchema = e?.missingColumn ? `legacy (${e.missingColumn})` : "unreachable";
  }
  checks.push({
    name: "ارسال همگانی (صف و موتور ارسال)",
    ok: bcSchema !== "unreachable",
    hint:
      bcSchema === "modern"
        ? "ارسال همگانی از صف اولویت‌دار ربات (لایه P3) با رعایت محدودیت تلگرام انجام می‌شود."
        : bcSchema === "unreachable"
          ? "جدول casper_broadcasts در دسترس نیست؛ RUN_THIS_IN_SUPABASE.sql را اجرا کنید."
          : "جدول پیام همگانی نسخه قدیمی است و ارسال با سازگاری خودکار انجام می‌شود. (اختیاری) برای ستون‌های کامل، RUN_THIS_BROADCAST_FIX.sql را در Supabase اجرا کنید.",
  });

  const kv = await kvGetMany(env, [
    "bot_mode",
    "bot_poll_at",
    "admin_cron_at",
    "required_channel",
    "bot_last_error",
  ]).catch(() => ({}));
  const botMode = kv.bot_mode || null;
  const pollAt = kv.bot_poll_at || null;
  const cronAt = kv.admin_cron_at || null;

  const pollFresh = pollAt && Date.now() - Date.parse(pollAt) < 180_000;
  const botAlive = botMode === "webhook" || !!pollFresh;
  checks.push({
    name: "همگام‌سازی مداوم ربات فعال است",
    ok: botAlive,
    hint: kv.bot_last_error
      ? `آخرین خطا: ${kv.bot_last_error}`
      : "در بخش «تنظیمات» دکمه‌ی همگام‌سازی بدون وب‌هوک را بزنید و Cron هر دو ورکر را فعال کنید.",
  });

  const cronAlive = !!(cronAt && Date.now() - Date.parse(cronAt) < 180_000);
  checks.push({
    name: "Cron پنل مدیریت و رله بیدارباش",
    ok: cronAlive,
    hint: "یک Cron Trigger با مقدار * * * * * برای ورکر پنل ادمین در Cloudflare بسازید.",
  });

  let pendingOutbox = 0;
  let failedOutbox = 0;
  try {
    pendingOutbox = await dbCount(env, "casper_outbox", "status=eq.pending");
    failedOutbox = await dbCount(env, "casper_outbox", "status=eq.failed");
  } catch {
    const fb = await kvReadJsonArray(env, "outbox_fallback");
    pendingOutbox = fb.filter((x) => x.status === "pending").length;
    failedOutbox = fb.filter((x) => x.status === "failed").length;
  }
  checks.push({
    name: `صف تضمین تحویل پیام (${pendingOutbox} در صف / ${failedOutbox} خطا)`,
    ok: failedOutbox === 0,
    hint: failedOutbox > 0 ? "در تب «صف و سلامت» خطاها را بررسی و دکمه‌ی ارسال دوباره را بزنید." : "همه پیام‌ها سالم ارسال شده‌اند.",
  });

  const hasGemini = Boolean(env.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim().length >= 15);
  checks.push({
    name: hasGemini ? "موتور ارزیابی ترکیبی (سیگنال + هوش کاسپیر)" : "موتور ارزیابی سیگنال قطعی (هوش کاسپیر خاموش)",
    ok: true,
    hint: hasGemini
      ? "کلید هوش کاسپیر متصل است و ارزیابی دوگانه کار می‌کند."
      : "در صورت تمایل کلید هوش کاسپیر را در Secrets کلودفلر قرار دهید تا تحلیل متنی هوشمند هم فعال شود.",
  });

  const ch = channelHandle(env, kv.required_channel);
  let chAdminOk = false;
  let chDiag = "";
  try {
    const meRes = await telegramRaw(env, "getMe", {});
    if (!meRes.ok) {
      chDiag = meRes.desc || `getMe HTTP ${meRes.code}`;
    } else {
      const cmRes = await telegramRaw(env, "getChatMember", { chat_id: ch, user_id: meRes.result.id });
      if (!cmRes.ok) {
        chDiag = cmRes.desc || `getChatMember HTTP ${cmRes.code}`;
      } else {
        const st = cmRes.result?.status || "";
        chAdminOk = st === "administrator" || st === "creator";
        if (!chAdminOk) chDiag = `وضعیت فعلی ربات در کانال: ${st || "نامشخص"}`;
      }
    }
  } catch (e) {
    chDiag = e?.message || "خطای ارتباط با تلگرام";
  }
  checks.push({
    name: `ربات ادمین کانال رسمی (${ch}) است`,
    ok: chAdminOk,
    hint: chDiag
      ? `جزئیات تلگرام: ${chDiag} — مطمئن شوید ربات در کانال ${ch} به عنوان Administrator اضافه شده است.`
      : `ربات را در تنظیمات کانال ${ch} به عنوان Administrator اضافه کنید.`,
  });

  return J({ checks });
}

// Infrastructure numbers for the stats card (RUN_THIS_INFRA_IN_SUPABASE.sql): today's usage, database size and the
// platform's client-side errors (deduplicated, no personal data). Before that SQL is run the card simply has no infra block.
async function infraStatsAugment(env, res) {
  try {
    if (!res || res.status !== 200) return res;
    const body = await res.clone().json();
    const infra = await dbRpc(env, "infra_admin_stats", { p: {} }).catch(() => null);
    if (!infra || typeof infra !== "object") return res;
    return J({ ...body, infra });
  } catch {
    return res;
  }
}

async function apiStats(env, admin) {
  try {
    const rpc = await dbRpc(env, "casper_admin_stats", {});
    if (rpc && rpc.by_status) {
      return J({
        email: admin.label,
        by_status: rpc.by_status,
        by_stage: rpc.by_stage || { ready_for_admin: 0, needs_evidence: 0, admitted: 0, rejected: 0 },
        daily: Array.isArray(rpc.daily) ? rpc.daily : [],
        referred: Number(rpc.referred || 0),
        outbox_counts: rpc.outbox_counts || null,
      });
    }
  } catch (e) {
    if (!e?.missingRpc && !e?.missingTable && !e?.missingColumn && e?.status !== 404 && e?.status !== 400) {
      console.error("casper_admin_stats rpc fallback:", e?.message || "unknown");
    }
  }

  const counts = await Promise.all(
    ["invited", "awaiting_contact", "awaiting_otp", "verified", "declined"].map(async (st) => [
      st,
      await dbCount(env, "casper_members", `status=eq.${st}`).catch(() => 0),
    ])
  );
  const by_status = Object.fromEntries(counts);
  by_status.awaiting_contact = (by_status.awaiting_contact || 0) + (by_status.awaiting_otp || 0);

  let by_stage = { ready_for_admin: 0, needs_evidence: 0, admitted: 0, rejected: 0 };
  try {
    const stageCounts = await Promise.all(
      ["ready_for_admin", "needs_evidence", "admitted", "rejected"].map(async (sg) => [
        sg,
        await dbCount(env, "casper_members", `screening_stage=eq.${sg}`),
      ])
    );
    by_stage = Object.fromEntries(stageCounts);
  } catch {
    const allVer = await fetchWaitlistMerged(env, "status=eq.verified&limit=500").catch(() => []);
    for (const r of allVer) {
      const sg = r.screening_stage || "not_started";
      if (sg in by_stage) by_stage[sg]++;
    }
  }
  const referred = await dbCount(env, "casper_members", "status=eq.verified&referred_by=not.is.null").catch(() => 0);

  const startDate = new Date(Date.now() - 13 * 86400_000);
  startDate.setUTCHours(0, 0, 0, 0);
  const rows =
    (await dbRequest(
      env,
      `casper_members?select=verified_at&status=eq.verified&verified_at=gte.${encodeURIComponent(startDate.toISOString())}`
    ).catch(() => [])) || [];

  const buckets = new Map();
  for (let i = 0; i < 14; i++) {
    const d = new Date(startDate.getTime() + i * 86400_000).toISOString().slice(0, 10);
    buckets.set(d, 0);
  }
  for (const r of rows) {
    if (!r.verified_at) continue;
    const key = String(r.verified_at).slice(0, 10);
    if (buckets.has(key)) buckets.set(key, buckets.get(key) + 1);
  }
  const daily = [...buckets.entries()].map(([d, n]) => ({ d, n }));
  return J({ email: admin.label, by_status, by_stage, daily, referred });
}

// ============================================================================
// Selective Admission Curation (0-3/day cap + Global Release + Self-Test)
// ============================================================================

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

function projectCurationRow(r) {
  return {
    telegram_user_id: r.telegram_user_id,
    first_name: r.first_name || null,
    username: r.username || null,
    screening_stage: r.screening_stage || "not_started",
    screening_goal: r.screening_goal || null,
    screening_motivation: r.screening_motivation || null,
    screening_evidence: r.screening_evidence || null,
    screening_commitment: r.screening_commitment || null,
    signal_score: Number(r.signal_score || 0),
    ai_score: r.ai_score != null ? Number(r.ai_score) : null,
    ai_verdict: r.ai_verdict || null,
    ai_summary: r.ai_summary || null,
    total_score: Number(r.total_score || 0),
    screening_submitted_at: r.screening_submitted_at || null,
    admitted_at: r.admitted_at || null,
    admitted_day: r.admitted_day || null,
    app_access_granted: !!r.app_access_granted,
    policy_version: r.policy_version || null,
    policy_accepted_at: r.policy_accepted_at || null,
    policy_signature: r.policy_signature || null,
    screening_invited: !!r.screening_invited,
    screening_invited_at: r.screening_invited_at || null,
    admin_note: r.admin_note || null,
    created_at: r.created_at || null,
  };
}

function matchesSearchQ(r, qLower) {
  if (!qLower) return true;
  return (
    String(r.first_name || "").toLowerCase().includes(qLower) ||
    String(r.username || "").toLowerCase().includes(qLower) ||
    String(r.telegram_user_id || "").toLowerCase().includes(qLower)
  );
}

async function apiCurationList(env, url) {
  const stageFilter = String(url.searchParams.get("stage") || "verified_waiting").trim();
  const qRaw = String(url.searchParams.get("q") || "").trim();
  const todayDay = getTehranDayKey();

  const kv = await getAdminKvConfig(env).catch(() => ({}));
  const dailyCap = resolveDailyCap(kv.daily_admission_cap);
  const releaseMode = kv.main_app_release_mode === "open_to_admitted" ? "open_to_admitted" : "pre_launch_curated";
  const intakePhase = kv.intake_phase === "screening_open" ? "screening_open" : "verify_only";

  const IN_PROGRESS = new Set(["q_goal", "q_motivation", "q_evidence", "q_commitment", "under_review"]);
  let todayAdmitted = 0;
  let waitingCount = 0;
  let readyCount = 0;
  let needsEvCount = 0;
  let admittedCount = 0;
  let rejectedCount = 0;
  let inProgCount = 0;
  let rows = [];

  try {
    const filters = ["status=eq.verified"];
    if (stageFilter === "verified_waiting") {
      filters.push("or=(screening_stage.eq.not_started,screening_stage.is.null)");
    } else if (stageFilter && stageFilter !== "all" && VALID_STAGES.includes(stageFilter)) {
      filters.push(`screening_stage=eq.${stageFilter}`);
    } else if (stageFilter === "in_progress") {
      filters.push("screening_stage=in.(q_goal,q_motivation,q_evidence,q_commitment,under_review)");
    }
    if (qRaw) {
      const safeQ = qRaw.replace(/[^a-zA-Z0-9\u0600-\u06FF\s_@+.-]/g, "").slice(0, 60);
      if (safeQ) {
        const pat = `*${safeQ}*`;
        filters.push(
          `or=(first_name.ilike.${encodeURIComponent(pat)},username.ilike.${encodeURIComponent(pat)},telegram_user_id.ilike.${encodeURIComponent(pat)})`
        );
      }
    }

    const summaryPromise = dbRpc(env, "casper_curation_summary", { p_today_day: todayDay }).catch(() => null);
    const listPromise = fetchWaitlistMerged(
      env,
      `${filters.join("&")}&order=total_score.desc,screening_submitted_at.desc.nullslast,created_at.desc&limit=40`
    );
    const [summaryRpc, rawRows] = await Promise.all([summaryPromise, listPromise]);

    if (summaryRpc && summaryRpc.counts) {
      todayAdmitted = Number(summaryRpc.today_admitted || 0);
      waitingCount = Number(summaryRpc.counts.verified_waiting || 0);
      readyCount = Number(summaryRpc.counts.ready_for_admin || 0);
      needsEvCount = Number(summaryRpc.counts.needs_evidence || 0);
      admittedCount = Number(summaryRpc.counts.admitted || 0);
      rejectedCount = Number(summaryRpc.counts.rejected || 0);
      inProgCount = Number(summaryRpc.counts.in_progress || 0);
    } else {
      [todayAdmitted, readyCount, waitingCount, needsEvCount, admittedCount, rejectedCount, inProgCount] = await Promise.all([
        dbCount(env, "casper_members", `screening_stage=eq.admitted&admitted_day=eq.${encodeURIComponent(todayDay)}`),
        dbCount(env, "casper_members", "screening_stage=eq.ready_for_admin"),
        dbCount(env, "casper_members", "status=eq.verified&or=(screening_stage.eq.not_started,screening_stage.is.null)"),
        dbCount(env, "casper_members", "screening_stage=eq.needs_evidence"),
        dbCount(env, "casper_members", "screening_stage=eq.admitted"),
        dbCount(env, "casper_members", "screening_stage=eq.rejected"),
        dbCount(env, "casper_members", "screening_stage=in.(q_goal,q_motivation,q_evidence,q_commitment,under_review)"),
      ]);
    }
    rows = rawRows.map(projectCurationRow);
  } catch (e) {
    if (!e?.missingColumn && e?.status !== 400) throw e;
    // Schema-drift resilience: base DB lacks screening_* columns -> merge casper_kv u_meta & compute counts in memory
    const allVerified = await fetchWaitlistMerged(env, "status=eq.verified&order=created_at.desc&limit=500");
    for (const r of allVerified) {
      const sg = r.screening_stage || "not_started";
      if (sg === "not_started") waitingCount++;
      else if (sg === "ready_for_admin") readyCount++;
      else if (sg === "needs_evidence") needsEvCount++;
      else if (sg === "admitted") {
        admittedCount++;
        if (r.admitted_day === todayDay) todayAdmitted++;
      } else if (sg === "rejected") rejectedCount++;
      else if (IN_PROGRESS.has(sg)) inProgCount++;
    }
    const qLower = qRaw.toLowerCase();
    const filtered = allVerified.filter((r) => {
      const sg = r.screening_stage || "not_started";
      if (stageFilter === "verified_waiting" && sg !== "not_started") return false;
      else if (stageFilter === "in_progress" && !IN_PROGRESS.has(sg)) return false;
      else if (stageFilter && stageFilter !== "all" && stageFilter !== "verified_waiting" && stageFilter !== "in_progress" && sg !== stageFilter) return false;
      return matchesSearchQ(r, qLower);
    });
    filtered.sort((a, b) => {
      const ds = Number(b.total_score || 0) - Number(a.total_score || 0);
      if (ds !== 0) return ds;
      return String(b.screening_submitted_at || b.created_at || "").localeCompare(
        String(a.screening_submitted_at || a.created_at || "")
      );
    });
    rows = filtered.slice(0, 40).map(projectCurationRow);
  }

  return J({
    ok: true,
    today_day: todayDay,
    today_admitted: todayAdmitted,
    daily_cap: dailyCap,
    release_mode: releaseMode,
    intake_phase: intakePhase,
    counts: {
      verified_waiting: waitingCount,
      ready_for_admin: readyCount,
      needs_evidence: needsEvCount,
      admitted: admittedCount,
      rejected: rejectedCount,
      in_progress: inProgCount,
    },
    rows,
  });
}

async function countTodayAdmittedResilient(env, todayDay) {
  try {
    const rpc = await dbRpc(env, "casper_curation_summary", { p_today_day: todayDay });
    if (rpc && rpc.today_admitted !== undefined) return Number(rpc.today_admitted || 0);
  } catch {}
  try {
    return await dbCount(env, "casper_members", `screening_stage=eq.admitted&admitted_day=eq.${encodeURIComponent(todayDay)}`);
  } catch (e) {
    if (!e?.missingColumn && e?.status !== 400) throw e;
    const allVerified = await fetchWaitlistMerged(env, "status=eq.verified&limit=500");
    return allVerified.filter((r) => r.screening_stage === "admitted" && r.admitted_day === todayDay).length;
  }
}

async function apiCurationDecide(request, env, targetId, admin, ctx) {
  const parsed = await readJsonBounded(request, 16384);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const body = parsed.data;
  const action = String(body?.action || "").trim();
  const note = cleanUserText(body?.note, 800);
  const validActions = ["invite_screening", "admit", "needs_evidence", "reject", "grant_app", "revoke_app"];
  if (!validActions.includes(action)) return jsonErr("عملیات گزینش نامعتبر است.", 400);

  const cur = await dbGetUserAdmin(env, targetId);
  if (!cur) return jsonErr("پرونده کاربر یافت نشد.", 404);

  const nowIso = new Date().toISOString();
  const todayDay = getTehranDayKey();
  let patch = { updated_at: nowIso };
  let notifyText = null;
  let dailyCapCheck = null;

  if (action === "invite_screening") {
    if (cur.status !== "verified") {
      return jsonErr("این کاربر هنوز احراز شماره اولیه را تکمیل نکرده است.", 400);
    }
    const nextStage =
      cur.screening_stage === "not_started" || cur.screening_stage === "rejected" || !cur.screening_stage
        ? "q_goal"
        : cur.screening_stage;
    patch = {
      ...patch,
      screening_invited: true,
      screening_invited_at: nowIso,
      screening_stage: nextStage,
      ...(note ? { admin_note: note } : {}),
    };
    notifyText =
      "✨ شما انتخاب شدید!\n\n" +
      `${cur.first_name || "همراه گرامی"} عزیز، درود 🌱\n` +
      "از میان پرونده‌های بررسی‌شده، حساب شما برای ورود به گام گزینش کاسپیر برگزیده شد.\n\n" +
      "🎯 کافیست همین حالا ربات (/start)، مینی‌اپ کاسپیر را باز کنید و به ۳ پرسش کوتاه و صادقانه درباره هدف، انگیزه و همراهی‌تان پاسخ دهید." +
      (note ? `\n\n💬 پیام مدیریت:\n${note}` : "");
  } else if (action === "admit") {
    const kv = await kvGetMany(env, ["daily_admission_cap"]).catch(() => ({}));
    dailyCapCheck = resolveDailyCap(kv.daily_admission_cap);
    if (cur.screening_stage !== "admitted" || cur.admitted_day !== todayDay) {
      const todayCount = await countTodayAdmittedResilient(env, todayDay);
      if (todayCount >= dailyCapCheck) {
        return jsonErr(
          `سقف پذیرش امروز (${dailyCapCheck} نفر از حداکثر ۳ نفر در روز) پر شده است. برای حفظ کیفیت پذیرش، این پرونده را برای روز بعد نگه دارید.`,
          409
        );
      }
    }
    const grantApp = body?.grant_app_access !== false;
    patch = {
      ...patch,
      screening_stage: "admitted",
      admitted_at: nowIso,
      admitted_day: todayDay,
      app_access_granted: grantApp,
      admin_note: note || null,
    };
    notifyText =
      "🎉 تبریک! شما انتخاب و پذیرفته شدید!\n\n" +
      `${cur.first_name || "عضو گرامی"} عزیز، پاسخ‌های شما با دقت خوانده شد و پرونده‌تان در حلقه منتخب کاسپیر پذیرفته گردید.\n\n` +
      (grantApp
        ? "🚀 دسترسی شما به فضای اصلی نسخه کاسپیر هم‌اکنون باز است؛ کافیست مینی‌اپ کاسپیر را باز کنید."
        : "🛡️ پرونده شما تایید نهایی شد و هم‌زمان با گشایش پنجره دسترسی اصلی برایتان فعال می‌شود.") +
      (note ? `\n\n💬 یادداشت تیم گزینش:\n${note}` : "");
  } else if (action === "needs_evidence") {
    const cleanNote = note || "لطفاً هدف، انگیزه و میزان همراهی خود را کمی دقیق‌تر و شفاف‌تر بنویسید.";
    patch = {
      ...patch,
      screening_invited: true,
      screening_stage: "needs_evidence",
      app_access_granted: false,
      admin_note: cleanNote,
    };
    notifyText =
      `✍️ ${cur.first_name || "همراه گرامی"} عزیز، یک نکته برای تکمیل پرونده شما ثبت شد:\n\n` +
      `«${cleanNote}»\n\n` +
      "🎯 فرصت ویرایش و ارسال دوباره باز است؛ وارد ربات (/start) یا مینی‌اپ کاسپیر شوید و پاسخ خود را کامل‌تر بنویسید.";
  } else if (action === "reject") {
    patch = {
      ...patch,
      screening_stage: "rejected",
      app_access_granted: false,
      admin_note: note || null,
    };
    if (body?.notify !== false) {
      notifyText =
        `🕊 ${cur.first_name || "همراه گرامی"} عزیز، ممنون از وقتی که گذاشتید.\n\n` +
        "به دلیل محدودیت شدید پذیرش روزانه (۰ تا ۳ نفر در روز)، در این نوبت امکان انتخاب پرونده شما فراهم نشد؛ اما عضویت و نشان‌های شما در کاسپیر محفوظ است." +
        (note ? `\n\n💬 توضیح مدیریت:\n${note}` : "");
    }
  } else if (action === "grant_app") {
    patch = {
      ...patch,
      app_access_granted: true,
      ...(note ? { admin_note: note } : {}),
    };
    notifyText =
      `🚀 ${cur.first_name || "همراه گرامی"} عزیز، دسترسی مستقیم شما به نسخه اصلی کاسپیر هم‌اکنون فعال شد! برنامه یا مینی‌اپ را باز کنید.`;
  } else if (action === "revoke_app") {
    patch = {
      ...patch,
      app_access_granted: false,
      ...(note ? { admin_note: note } : {}),
    };
  }

  const savedRow = await dbPatchUserAdmin(env, targetId, patch);

  if (action === "admit" && dailyCapCheck !== null && (cur.screening_stage !== "admitted" || cur.admitted_day !== todayDay)) {
    const postCount = await countTodayAdmittedResilient(env, todayDay).catch(() => dailyCapCheck);
    if (postCount > dailyCapCheck) {
      await dbPatchUserAdmin(env, targetId, {
        screening_stage: cur.screening_stage || "ready_for_admin",
        admitted_at: cur.admitted_at || null,
        admitted_day: cur.admitted_day || null,
        app_access_granted: !!cur.app_access_granted,
        updated_at: new Date().toISOString(),
      }).catch(() => {});
      return jsonErr("سقف پذیرش هم‌زمان امروز تکمیل شد؛ لطفاً پرونده را فردا بررسی کنید.", 409);
    }
  }

  let delivery = { delivered_now: false, blocked: false, error: null };
  if (notifyText) {
    delivery = await deliverMessageNowOrRelay(env, ctx, targetId, `curation_${action}`, { text: notifyText }, 1);
  }

  await writeAudit(env, admin.label, `curation_${action}`, targetId, {
    today_day: todayDay,
    note: note.slice(0, 120),
    delivered_now: delivery.delivered_now,
  });
  return J({
    ok: true,
    action,
    today_day: todayDay,
    delivered_now: delivery.delivered_now,
    blocked: delivery.blocked,
    delivery_error: delivery.error,
    row: projectCurationRow(savedRow || { ...cur, ...patch }),
  });
}

async function apiAdminSelfTest(request, env, admin, ctx) {
  const parsed = await readJsonBounded(request, 4096);
  const resetPolicy = parsed.ok && parsed.data?.reset_policy === true;
  const uid = String(admin.id);
  const cur = await dbGetUserAdmin(env, uid);
  if (!cur) {
    return jsonErr("ابتدا با حساب تلگرام خودتان یک بار ربات را /start و شماره خود را تایید کنید.", 404);
  }
  const nowIso = new Date().toISOString();
  await dbPatchUserAdmin(env, uid, {
    screening_invited: true,
    screening_invited_at: nowIso,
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
    ...(resetPolicy ? { policy_version: null, policy_accepted_at: null, policy_signature: null } : {}),
    updated_at: nowIso,
  });

  const delivery = await deliverMessageNowOrRelay(env, ctx, uid, "admin_self_test", {
    text:
      "🧪 تست زنده با حساب ادمین آغاز شد!\n\n" +
      "پرونده شما به گام اول پرسش‌نامه بازگشت و دسترسی نسخه اصلی موقتاً بسته شد تا کل فرآیند ورودی، پرسش‌نامه ۳ مرحله‌ای و پذیرش را خودتان تجربه و تایید کنید.\n\n" +
      "👈 اکنون /start یا مینی‌اپ کاسپیر را باز کنید.",
  });
  await writeAudit(env, admin.label, "admin_self_test_reset", uid, { reset_policy: resetPolicy });
  return J({ ok: true, delivered_now: delivery.delivered_now, blocked: delivery.blocked });
}

// ============================================================================
// Direct Two-Way Relay & Transactional Outbox Queue
// ============================================================================

async function apiRelayList(env, url) {
  const uid = String(url.searchParams.get("user_id") || "").trim();
  if (!/^\d{1,20}$/.test(uid)) return jsonErr("شناسه کاربر نامعتبر است.", 400);
  try {
    const rows =
      (await dbRequest(
        env,
        `casper_relay_messages?telegram_user_id=eq.${encodeURIComponent(uid)}&select=*&order=created_at.asc&limit=80`
      )) || [];
    return J({ ok: true, rows });
  } catch (e) {
    if (!e?.missingTable) throw e;
    const rows = await kvReadJsonArray(env, `relay:${uid}`);
    return J({ ok: true, rows: rows.slice(-80) });
  }
}

async function apiRelayReply(request, env, targetId, admin, ctx) {
  const parsed = await readJsonBounded(request, 16384);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const body = parsed.data;
  const text = cleanUserText(body?.text || body?.body, 2000);
  if (!text) return jsonErr("متن پیام نامعتبر است.", 400);

  const cur = (
    await dbRequest(env, `casper_members?telegram_user_id=eq.${encodeURIComponent(targetId)}&select=telegram_user_id,first_name`)
  )?.[0];
  if (!cur) return jsonErr("کاربر یافت نشد.", 404);

  let savedRow = null;
  let usedNativeTable = false;
  try {
    const inserted = await dbRequest(env, "casper_relay_messages", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        telegram_user_id: targetId,
        sender_role: "admin",
        body: text,
        delivered_to_tg: false,
      }),
    });
    savedRow = inserted?.[0] || null;
    usedNativeTable = true;
  } catch (e) {
    if (!e?.missingTable) throw e;
    const list = await kvReadJsonArray(env, `relay:${targetId}`);
    savedRow = {
      id: Date.now(),
      telegram_user_id: targetId,
      sender_role: "admin",
      body: text,
      delivered_to_tg: false,
      created_at: new Date().toISOString(),
    };
    list.push(savedRow);
    if (list.length > 100) list.splice(0, list.length - 100);
    await kvSet(env, `relay:${targetId}`, JSON.stringify(list));
  }

  const delivery = await deliverMessageNowOrRelay(env, ctx, targetId, "admin_relay_reply", {
    text: `💬 پیام مستقیم از تیم مدیریت کاسپیر:\n\n${text}\n\n✨ برای پاسخ می‌توانید همین‌جا بنویسید.`,
  });

  if (delivery.delivered_now && savedRow) {
    if (usedNativeTable && savedRow.id) {
      await dbRequest(env, `casper_relay_messages?id=eq.${savedRow.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ delivered_to_tg: true }),
      }).catch(() => {});
    } else if (!usedNativeTable) {
      savedRow.delivered_to_tg = true;
    }
  }

  await writeAudit(env, admin.label, "relay_reply", targetId, {
    outbox_id: delivery.queued_id || null,
    delivered_now: delivery.delivered_now,
  });
  return J({ ok: true, message: savedRow, delivered_now: delivery.delivered_now, blocked: delivery.blocked });
}

async function apiOutboxList(env) {
  const kv = await kvGetMany(env, ["bot_poll_at", "bot_last_error", "admin_cron_at", "bot_mode"]).catch(() => ({}));
  const telemetry = {
    bot_mode: kv.bot_mode || "poll",
    bot_poll_at: kv.bot_poll_at || null,
    admin_cron_at: kv.admin_cron_at || null,
    bot_last_error: kv.bot_last_error || null,
  };
  try {
    const [pendingCount, sentCount, failedCount, blockedCount, recent] = await Promise.all([
      dbCount(env, "casper_outbox", "status=eq.pending"),
      dbCount(env, "casper_outbox", "status=eq.sent"),
      dbCount(env, "casper_outbox", "status=eq.failed"),
      dbCount(env, "casper_outbox", "status=eq.blocked"),
      dbRequest(env, "casper_outbox?select=*&order=id.desc&limit=35"),
    ]);
    return J({
      ok: true,
      counts: { pending: pendingCount, sent: sentCount, failed: failedCount, blocked: blockedCount },
      rows: recent || [],
      telemetry,
    });
  } catch (e) {
    if (!e?.missingTable) {
      return J({ ok: true, counts: { pending: 0, sent: 0, failed: 0, blocked: 0 }, rows: [], telemetry });
    }
    const fb = await kvReadJsonArray(env, "outbox_fallback");
    const counts = { pending: 0, sent: 0, failed: 0, blocked: 0 };
    for (const r of fb) {
      if (r?.status in counts) counts[r.status]++;
    }
    return J({ ok: true, counts, rows: fb.slice(-35).reverse(), telemetry });
  }
}

async function apiOutboxFlush(request, env, admin) {
  const parsed = await readJsonBounded(request, 8192);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const body = parsed.data;
  if (body?.retry_failed) {
    try {
      await dbRequest(env, "casper_outbox?status=eq.failed", {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "pending",
          attempts: 0,
          next_retry_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      });
    } catch (e) {
      if (e?.missingTable) {
        const fb = await kvReadJsonArray(env, "outbox_fallback");
        let changed = false;
        const nowIso = new Date().toISOString();
        for (const r of fb) {
          if (r?.status === "failed") {
            r.status = "pending";
            r.attempts = 0;
            r.next_retry_at = nowIso;
            r.updated_at = nowIso;
            changed = true;
          }
        }
        if (changed) await kvSet(env, "outbox_fallback", JSON.stringify(fb)).catch(() => {});
      }
    }
  }
  const drain = await drainOutbox(env, 25);
  let botSent = 0;
  try {
    const r = await wakeBotPollNow(env, false, 7000, "drain=1");
    if (r && r.ok) {
      const wd = await r.json().catch(() => ({}));
      botSent = Number(wd.outbox_sent || 0);
    }
  } catch {}
  const totalSent = Number(drain.sent || 0) + botSent;
  await writeAudit(env, admin.label, "outbox_flush", null, { ...drain, bot_sent: botSent, total_sent: totalSent });
  return J({ ok: true, attempted: Number(drain.attempted || 0) + botSent, sent: totalSent });
}

async function enqueueOutboxKvFallback(env, row) {
  try {
    const queue = await kvReadJsonArray(env, "outbox_fallback");
    if (row.dedup_key && queue.some((q) => q.dedup_key === row.dedup_key)) return [row];
    const item = { id: Date.now() + Math.floor(Math.random() * 1000), ...row, created_at: new Date().toISOString() };
    queue.push(item);
    if (queue.length > 80) queue.splice(0, queue.length - 80);
    await kvSet(env, "outbox_fallback", JSON.stringify(queue));
    return [item];
  } catch {
    return null;
  }
}

async function drainOutboxKvFallback(env, limit = 15) {
  const queue = await kvReadJsonArray(env, "outbox_fallback");
  if (!queue.length) return { attempted: 0, sent: 0 };
  const now = Date.now();
  let sent = 0;
  let attempted = 0;
  let dirty = false;

  for (const item of queue) {
    if (attempted >= limit) break;
    if (item.status !== "pending") continue;
    if (item.next_retry_at && Date.parse(item.next_retry_at) > now + 5000) continue;
    attempted++;
    const method = item.kind === "telegram_photo" ? "sendPhoto" : "sendMessage";
    const r = await telegramRaw(env, method, item.payload || {}).catch((e) => ({ ok: false, code: 502, desc: e?.message || "tg_error" }));
    dirty = true;
    const t = Date.now();
    if (r.ok) {
      sent++;
      item.status = "sent";
      item.sent_at = new Date(t).toISOString();
      item.last_error = null;
      item.updated_at = item.sent_at;
    } else if (r.code === 403 || /blocked|deactivated|chat not found/i.test(r.desc || "")) {
      item.status = "blocked";
      item.attempts = Number(item.attempts || 0) + 1;
      item.last_error = String(r.desc || `TG ${r.code}`).slice(0, 200);
      item.updated_at = new Date(t).toISOString();
    } else if (r.code === 429) {
      const waitSec = Math.max(2, Math.min(45, Number(r.retry_after || 3)));
      item.next_retry_at = new Date(t + waitSec * 1000).toISOString();
      item.last_error = `429 retry_after=${waitSec}s`;
      item.updated_at = new Date(t).toISOString();
      break;
    } else {
      const nextAttempts = Number(item.attempts || 0) + 1;
      const dead = nextAttempts >= 6;
      const backoffSec = Math.min(300, Math.pow(3, nextAttempts) * 5);
      item.status = dead ? "failed" : "pending";
      item.attempts = nextAttempts;
      item.next_retry_at = new Date(t + backoffSec * 1000).toISOString();
      item.last_error = String(r.desc || `TG ${r.code}`).slice(0, 200);
      item.updated_at = new Date(t).toISOString();
    }
  }
  if (dirty) {
    const active = queue.filter((q) => q.status === "pending" || q.status === "failed");
    const done = queue.filter((q) => q.status !== "pending" && q.status !== "failed");
    const keepDone = Math.max(0, 80 - active.length);
    const compacted = [...done.slice(-keepDone), ...active].slice(-80);
    await kvSet(env, "outbox_fallback", JSON.stringify(compacted)).catch(() => {});
  }
  return { attempted, sent };
}

async function enqueueOutbox(env, chatId, kind, payload, dedupKey = null, initialStatus = "pending", lastError = null, priority = 2) {
  const nowIso = new Date().toISOString();
  const row = {
    target_chat_id: String(chatId),
    kind: String(kind || "telegram_message"),
    payload: { chat_id: String(chatId), ...(payload || {}) },
    priority: Math.max(1, Math.min(3, Number(priority) || 2)),
    status: initialStatus,
    attempts: initialStatus === "pending" ? 0 : 1,
    next_retry_at: nowIso,
    ...(initialStatus === "sent" ? { sent_at: nowIso } : {}),
    ...(lastError ? { last_error: String(lastError).slice(0, 200) } : {}),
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
    if (e?.missingTable) return enqueueOutboxKvFallback(env, row);
    return null;
  }
}

async function drainOutbox(env, limit = 30, maxPriority = 3) {
  if (Date.now() < globalAdminTgPauseUntil) {
    return { attempted: 0, sent: 0, paused: true };
  }
  const nowIso = new Date(Date.now() + 5000).toISOString();
  let rows = null;
  let tableUnavailable = false;
  let claimedByRpc = false;

  try {
    const claimed = await dbRpc(env, "casper_claim_outbox", {
      p_limit: Math.max(1, Math.min(100, Number(limit) || 30)),
      p_worker_id: `adm_${randomAdminHex(4)}`,
      p_lease_sec: 45,
      p_max_priority: Math.max(1, Math.min(3, Number(maxPriority) || 3)),
    });
    if (Array.isArray(claimed)) {
      rows = claimed;
      claimedByRpc = true;
    }
  } catch (e) {
    if (e?.missingTable) tableUnavailable = true;
    else if (!e?.missingRpc && !e?.missingColumn && e?.status !== 404 && e?.status !== 400) {
      rows = null;
    }
  }

  if (!tableUnavailable && rows === null) {
    try {
      rows = await dbRequest(
        env,
        `casper_outbox?status=eq.pending&next_retry_at=lte.${encodeURIComponent(nowIso)}&select=*&order=id.asc&limit=${limit}`
      );
    } catch (e) {
      if (e?.missingTable) tableUnavailable = true;
    }
  }
  if (tableUnavailable) return drainOutboxKvFallback(env, limit);

  let sent = 0;
  let attempted = 0;
  const clearLock = claimedByRpc ? { locked_by: null, locked_until: null } : {};

  if (Array.isArray(rows) && rows.length) {
    attempted = rows.length;
    await mapLimit(rows, 8, async (item) => {
      const now = Date.now();
      if (now < globalAdminTgPauseUntil) {
        await dbRequest(env, `casper_outbox?id=eq.${item.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({
            status: "pending",
            next_retry_at: new Date(globalAdminTgPauseUntil).toISOString(),
            ...clearLock,
            updated_at: new Date(now).toISOString(),
          }),
        }).catch(() => {});
        return;
      }

      const method = item.kind === "telegram_photo" ? "sendPhoto" : "sendMessage";
      const r = await telegramRaw(env, method, item.payload || {}).catch((e) => ({ ok: false, code: 502, desc: e?.message || "tg_error" }));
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
        globalAdminTgPauseUntil = Math.max(globalAdminTgPauseUntil, doneAt + waitSec * 1000);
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
  }
  const fbRes = await drainOutboxKvFallback(env, Math.max(1, limit - attempted)).catch(() => ({ attempted: 0, sent: 0 }));
  return { attempted: attempted + fbRes.attempted, sent: sent + fbRes.sent };
}

async function scheduleRelayAndDrain(env, ctx) {
  const job = drainOutbox(env, 12, 3).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(job);
  else await job;
}

async function wakeBotPollNow(env, asyncMode = false, budget = 18000, extraQuery = "") {
  const kv = await getAdminKvConfig(env).catch(() => ({}));
  const botUrl = String(kv.public_url || env.BOT_PUBLIC_URL || "").trim();
  if (!botUrl.startsWith("https://") || !env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 24) {
    return null;
  }
  const syncToken = await signToken(env.ADMIN_SESSION_SECRET, {
    k: "admin_sync",
    e: Math.floor(Date.now() / 1000) + 60,
  });
  const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(6500) : undefined;
  const cleanExtra = String(extraQuery || "").replace(/^[?&]+/, "");
  const qs = asyncMode
    ? `?async=1&budget=${budget}${cleanExtra ? `&${cleanExtra}` : ""}`
    : cleanExtra
      ? `?${cleanExtra}`
      : "";
  return fetch(`${botUrl.replace(/\/$/, "")}/api/poll-now${qs}`, {
    method: "POST",
    headers: { "X-Admin-Sync": syncToken },
    ...(sig ? { signal: sig } : {}),
  });
}

async function deliverMessageNowOrRelay(env, ctx, chatId, kind, payload, priority = 1) {
  const method = kind === "telegram_photo" ? "sendPhoto" : "sendMessage";
  const msgPayload = { chat_id: String(chatId), ...(payload || {}) };

  if (env.TELEGRAM_BOT_TOKEN) {
    const direct = await telegramRaw(env, method, msgPayload).catch((e) => ({
      ok: false,
      code: 502,
      desc: e?.message || "tg_error",
    }));
    if (direct.ok) {
      const logSent = enqueueOutbox(env, chatId, kind, payload, null, "sent", null, priority).catch(() => null);
      if (ctx?.waitUntil) ctx.waitUntil(logSent);
      else await logSent;
      return { delivered_now: true, blocked: false, queued_id: null, via: "direct", error: null };
    }
    const isBlocked = direct.code === 403 || /blocked|deactivated|chat not found/i.test(direct.desc || "");
    if (isBlocked) {
      const logBlk = enqueueOutbox(env, chatId, kind, payload, null, "blocked", direct.desc || "blocked", priority).catch(() => null);
      if (ctx?.waitUntil) ctx.waitUntil(logBlk);
      else await logBlk;
      return {
        delivered_now: false,
        blocked: true,
        queued_id: null,
        via: "direct",
        error: "کاربر هنوز ربات را /start نزده یا ربات را مسدود کرده است.",
      };
    }
  }

  const queued = await enqueueOutbox(env, chatId, kind, payload, null, "pending", null, priority);
  const queuedId = queued?.[0]?.id || null;
  let botSent = false;
  let errHint = null;
  try {
    const wakeRes = await wakeBotPollNow(env, false, 7000, "drain=1&priority=1");
    if (wakeRes && wakeRes.ok) {
      const wd = await wakeRes.json().catch(() => ({}));
      if (Number(wd.outbox_sent || 0) > 0) botSent = true;
    } else if (wakeRes) {
      errHint = `bot_${wakeRes.status}`;
    }
  } catch (e) {
    errHint = e?.message || "wake_error";
  }

  if (!botSent) {
    const local = await drainOutbox(env, 12, 1).catch(() => ({ sent: 0 }));
    if (Number(local?.sent || 0) > 0) botSent = true;
  }
  if (!botSent) {
    await scheduleRelayAndDrain(env, ctx);
  }
  return {
    delivered_now: botSent,
    blocked: false,
    queued_id: queuedId,
    via: botSent ? "bot_drain" : "queued",
    error: botSent ? null : errHint,
  };
}

// ============================================================================
// Users Management & Safe CSV Export
// ============================================================================

function buildUsersFilter(url) {
  const status = url.searchParams.get("status") || "";
  const stage = url.searchParams.get("stage") || "";
  const qRaw = (url.searchParams.get("q") || "").trim();
  const params = [];
  if (VALID_STATUSES.includes(status)) {
    params.push(`status=eq.${status}`);
  }
  if (VALID_STAGES.includes(stage)) {
    params.push(`screening_stage=eq.${stage}`);
  }
  if (qRaw) {
    const safeQ = qRaw.replace(/[^a-zA-Z0-9\u0600-\u06FF\s_@+.-]/g, "").slice(0, 60);
    if (safeQ) {
      const pat = `*${safeQ}*`;
      params.push(
        `or=(first_name.ilike.${encodeURIComponent(pat)},username.ilike.${encodeURIComponent(pat)},telegram_user_id.ilike.${encodeURIComponent(pat)})`
      );
    }
  }
  return params.join("&");
}

function projectUserRow(r) {
  return {
    telegram_user_id: r.telegram_user_id,
    first_name: r.first_name || null,
    username: r.username || null,
    status: r.status,
    screening_stage: r.screening_stage || "not_started",
    total_score: Number(r.total_score || 0),
    app_access_granted: !!r.app_access_granted,
    policy_accepted: !!r.policy_accepted_at,
    screening_invited: !!r.screening_invited,
    phone: maskPhone(r.phone_number),
    created_at: r.created_at,
  };
}

async function apiUsers(env, url) {
  const pageSize = 25;
  const page = Math.max(0, Number(url.searchParams.get("page") || 0) || 0);
  const filter = buildUsersFilter(url);
  const baseQuery = filter ? `${filter}&` : "";

  try {
    const [total, rowsRaw] = await Promise.all([
      dbCount(env, "casper_members", filter),
      fetchWaitlistMerged(env, `${baseQuery}order=created_at.desc&limit=${pageSize}&offset=${page * pageSize}`),
    ]);
    return J({ total, page_size: pageSize, rows: rowsRaw.map(projectUserRow) });
  } catch (e) {
    if (!e?.missingColumn && e?.status !== 400) throw e;
    const status = url.searchParams.get("status") || "";
    const stage = url.searchParams.get("stage") || "";
    const qRaw = (url.searchParams.get("q") || "").trim().toLowerCase();
    const baseFilter = VALID_STATUSES.includes(status) ? `status=eq.${status}&` : "";
    const allRows = await fetchWaitlistMerged(env, `${baseFilter}order=created_at.desc&limit=500`);
    const filtered = allRows.filter((r) => {
      if (VALID_STAGES.includes(stage) && (r.screening_stage || "not_started") !== stage) return false;
      return matchesSearchQ(r, qRaw);
    });
    const slice = filtered.slice(page * pageSize, (page + 1) * pageSize);
    return J({ total: filtered.length, page_size: pageSize, rows: slice.map(projectUserRow) });
  }
}

async function apiUsersExport(env, url, admin) {
  const filter = buildUsersFilter(url);
  const baseQuery = filter ? `${filter}&` : "";
  let rows = [];
  try {
    rows = await fetchWaitlistMerged(env, `${baseQuery}order=created_at.desc&limit=5000`);
  } catch (e) {
    if (!e?.missingColumn && e?.status !== 400) throw e;
    const status = url.searchParams.get("status") || "";
    const stage = url.searchParams.get("stage") || "";
    const qRaw = (url.searchParams.get("q") || "").trim().toLowerCase();
    const baseFilter = VALID_STATUSES.includes(status) ? `status=eq.${status}&` : "";
    const allRows = await fetchWaitlistMerged(env, `${baseFilter}order=created_at.desc&limit=5000`);
    rows = allRows.filter((r) => {
      if (VALID_STAGES.includes(stage) && (r.screening_stage || "not_started") !== stage) return false;
      return matchesSearchQ(r, qRaw);
    });
  }

  const lines = [
    ["telegram_user_id", "first_name", "username", "lang", "status", "screening_stage", "total_score", "app_access_granted", "phone_masked", "referred_by", "verified_at", "admitted_at", "created_at"].join(","),
  ];
  for (const r of rows) {
    lines.push(
      [
        r.telegram_user_id,
        r.first_name || "",
        r.username || "",
        r.lang || "",
        r.status || "",
        r.screening_stage || "not_started",
        r.total_score ?? 0,
        r.app_access_granted ? "true" : "false",
        maskPhone(r.phone_number),
        r.referred_by || "",
        r.verified_at || "",
        r.admitted_at || "",
        r.created_at || "",
      ]
        .map(csvCell)
        .join(",")
    );
  }
  await writeAudit(env, admin.label, "export_users_csv", null, { count: rows.length }).catch(() => {});

  return new Response("\uFEFF" + lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="caspier-members.csv"',
      "Cache-Control": "no-store",
    },
  });
}

async function apiUserMessage(request, env, targetId, admin, ctx) {
  const parsed = await readJsonBounded(request, 16384);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const body = parsed.data;
  const rawText = cleanUserText(body?.text, 4096);
  if (!rawText) return jsonErr("متن پیام نامعتبر است.", 400);

  const row = (await dbRequest(env, `casper_members?telegram_user_id=eq.${encodeURIComponent(targetId)}&select=telegram_user_id,first_name`))?.[0];
  if (!row) return jsonErr("کاربر یافت نشد.", 404);

  const text = rawText.replace(/\{name\}/g, row.first_name || "عضو گرامی");
  const delivery = await deliverMessageNowOrRelay(env, ctx, targetId, "admin_user_dm", { text });
  let savedRow = null;
  try {
    const inserted = await dbRequest(env, "casper_relay_messages", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        telegram_user_id: targetId,
        sender_role: "admin",
        body: text,
        delivered_to_tg: delivery.delivered_now,
      }),
    });
    savedRow = inserted?.[0] || null;
  } catch (e) {
    if (e?.missingTable) {
      const list = await kvReadJsonArray(env, `relay:${targetId}`);
      list.push({
        id: Date.now(),
        telegram_user_id: targetId,
        sender_role: "admin",
        body: text,
        delivered_to_tg: delivery.delivered_now,
        created_at: new Date().toISOString(),
      });
      if (list.length > 100) list.splice(0, list.length - 100);
      await kvSet(env, `relay:${targetId}`, JSON.stringify(list)).catch(() => {});
    }
  }
  await writeAudit(env, admin.label, "user_dm", targetId, {
    delivered_now: delivery.delivered_now,
    blocked: delivery.blocked,
    msg_id: savedRow?.id || null,
  });
  return J({
    ok: true,
    delivered_now: delivery.delivered_now,
    queued: !delivery.delivered_now && !delivery.blocked,
    blocked: delivery.blocked,
    delivery_error: delivery.error,
  });
}

async function apiUserReveal(env, targetId, admin) {
  const row = (await dbRequest(env, `casper_members?telegram_user_id=eq.${encodeURIComponent(targetId)}&select=phone_number`))?.[0];
  if (!row) return jsonErr("کاربر یافت نشد.", 404);
  await writeAudit(env, admin.label, "reveal_phone", targetId, {});
  return J({ ok: true, phone: row.phone_number || "—" });
}

async function apiUserErase(env, targetId, admin) {
  const cur = await dbGetUserAdmin(env, targetId);
  const nextVer = Number(cur?.session_version || 1) + 1;
  await dbPatchUserAdmin(env, targetId, {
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
  await kvSet(env, `u_meta:${targetId}`, "{}").catch(() => {});
  await dbRequest(env, `casper_member_notes?telegram_user_id=eq.${encodeURIComponent(targetId)}`, { method: "DELETE" }).catch(() => {});
  await dbRequest(env, `casper_relay_messages?telegram_user_id=eq.${encodeURIComponent(targetId)}`, { method: "DELETE" }).catch(() => {});
  await kvSet(env, `notes:${targetId}`, "[]").catch(() => {});
  await kvSet(env, `relay:${targetId}`, "[]").catch(() => {});
  await writeAudit(env, admin.label, "erase_user", targetId, {});
  return J({ ok: true });
}

// ============================================================================
// Broadcasts & Scheduling Engine
// ============================================================================

// Audience: "access" = members who hold access to the learning platform (verified + app_access_granted);
// it is exclusive (the other chips are ignored when it is chosen).
const BC_AUDIENCE_KEYS = ["invited", "awaiting_contact", "awaiting_otp", "verified", "access"];
function audienceFilter(statusesRaw, afterRaw, beforeRaw) {
  const list = String(statusesRaw || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => BC_AUDIENCE_KEYS.includes(s));
  if (!list.length) return null;
  const parts = [];
  if (list.includes("access")) {
    parts.push("status=eq.verified", "app_access_granted=is.true");
  } else {
    if (list.includes("awaiting_contact") && !list.includes("awaiting_otp")) list.push("awaiting_otp");
    parts.push(`status=in.(${list.join(",")})`);
  }
  if (afterRaw && /^\d{4}-\d{2}-\d{2}$/.test(afterRaw)) {
    parts.push(`created_at=gte.${encodeURIComponent(afterRaw + "T00:00:00Z")}`);
  }
  if (beforeRaw && /^\d{4}-\d{2}-\d{2}$/.test(beforeRaw)) {
    parts.push(`created_at=lte.${encodeURIComponent(beforeRaw + "T23:59:59Z")}`);
  }
  return parts.join("&");
}

async function apiAudience(env, url) {
  const filter = audienceFilter(
    url.searchParams.get("statuses"),
    url.searchParams.get("after"),
    url.searchParams.get("before")
  );
  if (!filter) return J({ total: 0 });
  const total = await dbCount(env, "casper_members", filter);
  return J({ total });
}

// The admin is signed in with Telegram, so their own chat is the natural default for previews and tests.
async function adminPreviewChat(env, admin) {
  const saved = await kvGet(env, "admin_chat").catch(() => null);
  if (saved && /^-?\d{1,20}$/.test(String(saved).trim())) return String(saved).trim();
  return admin?.id && /^\d{1,20}$/.test(String(admin.id)) ? String(admin.id) : null;
}

async function apiPhoto(request, env, admin) {
  const adminChat = await adminPreviewChat(env, admin);
  if (!adminChat) {
    return jsonErr("ابتدا در بخش «تنظیمات ← حساب تلگرام من» شناسه عددی خود را ذخیره کنید.", 400);
  }
  const form = await request.formData();
  const file = form.get("photo");
  if (!file || typeof file.arrayBuffer !== "function") {
    return jsonErr("فایل تصویر یافت نشد.", 400);
  }
  const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
  if (!allowedTypes.includes(file.type)) {
    return jsonErr("فقط فرمت‌های JPEG، PNG یا WebP مجاز هستند.", 400);
  }
  if (file.size > 5 * 1024 * 1024) {
    return jsonErr("حجم تصویر نباید بیشتر از ۵ مگابایت باشد.", 400);
  }

  const tgForm = new FormData();
  tgForm.append("chat_id", adminChat);
  tgForm.append("photo", file, file.name || "photo.jpg");
  tgForm.append("caption", "پیش‌نمایش فایل تصویر برای ارسال همگانی");
  tgForm.append("disable_notification", "true");

  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, {
    method: "POST",
    body: tgForm,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.ok || !d.result?.photo?.length) {
    return jsonErr("آپلود تصویر در تلگرام ناموفق بود. مطمئن شوید به ربات /start زده‌اید.", 502);
  }
  const photos = d.result.photo;
  const fileId = photos[photos.length - 1].file_id;
  return J({ ok: true, file_id: fileId });
}

// Engine I/O for the admin worker.
const ADMIN_BC_IO = {
  db: (env, path, options) => dbRequest(env, path, options),
  count: (env, table, query) => dbCount(env, table, query),
  tg: (env, method, payload) => telegramRaw(env, method, payload),
};

function bcRowView(b, counts) {
  return {
    id: b.id,
    body: b.body,
    status: b.status,
    photo: b.photo === true || !!b.photo_file_id,
    counts: counts || b.counts || { pending: 0, sent: 0, blocked: 0, failed: 0 },
    created_at: b.created_at,
    scheduled_at: b.scheduled_at || null,
  };
}

async function apiBroadcastsList(env) {
  try {
    const summary = await dbRpc(env, "casper_broadcasts_summary", { p_limit: 25 });
    if (Array.isArray(summary)) {
      return J({ rows: summary.map((r) => bcRowView(r)) });
    }
  } catch (e) {
    if (!e?.missingRpc && !e?.missingTable && !e?.missingColumn && e?.status !== 404 && e?.status !== 400) {
      console.error("casper_broadcasts_summary rpc fallback:", e?.message || "unknown");
    }
  }
  const broadcasts =
    (await dbRequest(env, "casper_broadcasts?select=id,body,status,photo_file_id,created_at,scheduled_at&order=id.desc&limit=10").catch(() => [])) || [];
  const rows = await mapLimit(broadcasts, 2, async (b) => bcRowView(b, await bcxCounts(env, ADMIN_BC_IO, b.id)));
  return J({ rows });
}

// Insert into casper_broadcasts. The live table may be the legacy one (parse_mode instead of html, no
// started_at/updated_at): unknown columns are dropped and the insert retried, so creating a broadcast never fails on schema drift.
async function insertBroadcastRow(env, row) {
  let r = { ...row };
  for (let i = 0; i < 6; i++) {
    try {
      const inserted = await dbRequest(env, "casper_broadcasts", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(r),
      });
      return Array.isArray(inserted) ? inserted[0] : inserted;
    } catch (e) {
      const col = e?.missingColumn;
      if (!col || !(col in r)) throw e;
      if (col === "html" && r.html) r.parse_mode = "HTML";
      delete r[col];
    }
  }
  throw new Error("ساخت پیام همگانی در پایگاه داده ناموفق بود.");
}

async function apiBroadcastCreate(request, env, admin) {
  const parsed = await readJsonBounded(request, 32768);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const d = parsed.data;
  const body = cleanUserText(d?.body, 4096);
  if (!body) return jsonErr("متن پیام نمی‌تواند خالی باشد.", 400);
  if (d?.photo_file_id && body.length > 1024) return jsonErr("متن زیرعکس حداکثر ۱۰۲۴ نویسه است.", 400);

  let btnUrl = null;
  if (d?.button_url) {
    btnUrl = validHttpsUrl(d.button_url);
    if (!btnUrl) return jsonErr("لینک دکمه باید یک نشانی معتبر با https:// باشد.", 400);
  }
  const btnText = d?.button_text ? cleanUserText(d.button_text, 64) : null;
  if (btnUrl && !btnText) return jsonErr("برای دکمه، متن دکمه را هم بنویسید.", 400);
  let statuses = Array.isArray(d?.statuses)
    ? d.statuses.filter((s) => ["invited", "awaiting_contact", "verified", "access"].includes(s))
    : ["verified"];
  if (statuses.includes("access")) statuses = ["access"];
  if (!statuses.length) return jsonErr("حداقل یک گروه مخاطب را انتخاب کنید.", 400);

  const afterRaw = d?.joined_after ? String(d.joined_after).trim() : "";
  const beforeRaw = d?.joined_before ? String(d.joined_before).trim() : "";
  if (afterRaw && (!/^\d{4}-\d{2}-\d{2}$/.test(afterRaw) || !Number.isFinite(Date.parse(`${afterRaw}T00:00:00Z`)))) {
    return jsonErr("فرمت تاریخ شروع نامعتبر است.", 400);
  }
  if (beforeRaw && (!/^\d{4}-\d{2}-\d{2}$/.test(beforeRaw) || !Number.isFinite(Date.parse(`${beforeRaw}T23:59:59Z`)))) {
    return jsonErr("فرمت تاریخ پایان نامعتبر است.", 400);
  }

  const scheduledAt = d?.scheduled_at && Number.isFinite(Date.parse(d.scheduled_at))
    ? new Date(d.scheduled_at).toISOString()
    : null;

  const row = await insertBroadcastRow(env, {
    body,
    photo_file_id: d?.photo_file_id ? String(d.photo_file_id).trim() : null,
    button_text: btnUrl ? btnText : null,
    button_url: btnUrl,
    statuses,
    joined_after: afterRaw ? `${afterRaw}T00:00:00Z` : null,
    joined_before: beforeRaw ? `${beforeRaw}T23:59:59Z` : null,
    html: !!d?.html,
    translations: typeof d?.translations === "object" && d.translations ? d.translations : {},
    status: "draft",
    scheduled_at: scheduledAt,
    created_by: admin.label,
  });
  if (!row?.id) return jsonErr("ساخت پیام همگانی ناموفق بود.", 502);
  return J({ ok: true, id: row.id });
}

async function apiBroadcastTest(env, bid, admin) {
  const adminChat = await adminPreviewChat(env, admin);
  if (!adminChat) {
    return jsonErr("ابتدا در بخش «تنظیمات» شناسه تلگرام خود را ذخیره کنید.", 400);
  }
  const bc = (await dbRequest(env, `casper_broadcasts?id=eq.${bid}&select=*`))?.[0];
  if (!bc) return jsonErr("پیام یافت نشد.", 404);
  const { method, payload } = bcxPayload(bc, { telegram_user_id: adminChat, first_name: "ادمین", lang: "fa" });
  const r = await telegramRaw(env, method, payload);
  if (!r.ok) {
    const hint = r.code === 403 ? " (ابتدا در ربات /start بزنید)" : "";
    return jsonErr(`${r.desc || "ارسال آزمایشی ناموفق بود."}${hint}`, 502);
  }
  await bcxPatchBroadcast(env, ADMIN_BC_IO, bid, { tested_at: new Date().toISOString() }).catch(() => false);
  return J({ ok: true });
}

async function populateTargetsForBroadcast(env, bc) {
  // a broadcast made in the new panel may target a segment (premium, inactive N days, grade/stream): see admin_pro.js
  const seg = await proSegmentFor(env, bc.id);
  if (seg) return proPopulateSegment(env, bc, seg);
  const rawStatuses = Array.isArray(bc.statuses) ? [...bc.statuses] : [];
  const accessOnly = rawStatuses.includes("access");
  if (!accessOnly) {
    if (rawStatuses.includes("awaiting_contact") && !rawStatuses.includes("awaiting_otp")) rawStatuses.push("awaiting_otp");
    const cleanStatuses = rawStatuses.filter((s) => ["invited", "awaiting_contact", "awaiting_otp", "verified"].includes(s));
    if (!cleanStatuses.length) return 0;
    try {
      const insertedCount = await dbRpc(env, "casper_enqueue_broadcast_targets", {
        p_broadcast_id: bc.id,
        p_statuses: cleanStatuses,
        p_after: bc.joined_after || null,
        p_before: bc.joined_before || null,
      });
      if (typeof insertedCount === "number") return insertedCount;
    } catch (e) {
      if (!e?.missingRpc && !e?.missingTable && !e?.missingColumn && e?.status !== 404 && e?.status !== 400) {
        console.error("casper_enqueue_broadcast_targets rpc fallback:", e?.message || "unknown");
      }
    }
  }

  const filter = audienceFilter(
    (bc.statuses || []).join(","),
    bc.joined_after ? String(bc.joined_after).slice(0, 10) : "",
    bc.joined_before ? String(bc.joined_before).slice(0, 10) : ""
  );
  if (!filter) return 0;
  const recipients =
    (await dbRequest(env, `casper_members?${filter}&select=telegram_user_id,first_name,lang&limit=10000`)) || [];
  // 500 per insert keeps a 10 000-person audience at 20 subrequests (free plan: 50 per invocation).
  for (let i = 0; i < recipients.length; i += 500) {
    const chunk = recipients.slice(i, i + 500).map((u) => ({
      broadcast_id: bc.id,
      telegram_user_id: String(u.telegram_user_id),
      first_name: u.first_name || null,
      lang: u.lang || null,
      status: "pending",
    }));
    await dbRequest(env, "casper_broadcast_targets?on_conflict=broadcast_id,telegram_user_id", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(chunk),
    });
  }
  return recipients.length;
}

// Ask the bot worker's priority dispatcher (Durable Object, P3 lane) to deliver. It keeps sending in
// alarm-driven slices without the admin page being open. Returns true when the bot accepted the job.
async function kickBotBroadcast(env, bid = null) {
  try {
    const kv = await getAdminKvConfig(env).catch(() => ({}));
    const botUrl = String(kv.public_url || env.BOT_PUBLIC_URL || "").trim();
    if (!botUrl.startsWith("https://") || !env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) return false;
    const token = await signToken(env.ADMIN_SESSION_SECRET, { k: "admin_bc", e: Math.floor(Date.now() / 1000) + 60 });
    const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(4000) : undefined;
    const r = await fetch(`${botUrl.replace(/\/$/, "")}/api/bc/kick${bid ? `?bid=${Number(bid)}` : ""}`, {
      method: "POST",
      headers: { "X-Admin-Sync": token },
      ...(sig ? { signal: sig } : {}),
    });
    const d = await r.json().catch(() => ({}));
    return !!(r.ok && d && d.ok);
  } catch {
    return false;
  }
}

// Deliver: the bot dispatcher first; if the bot cannot be reached, one bounded slice right here.
async function driveBroadcast(env, bid) {
  const kicked = await kickBotBroadcast(env, bid);
  if (kicked) return { engine: "bot_dispatcher", slice: null };
  const slice = await bcxRunBatch(env, ADMIN_BC_IO, { bid, worker: `adm${randomAdminHex(2)}` }).catch((e) => ({
    error: String(e?.message || "send_error").slice(0, 160),
  }));
  return { engine: "admin_inline", slice };
}

async function broadcastProgress(env, bid) {
  const bc = (await dbRequest(env, `casper_broadcasts?id=eq.${bid}&select=id,status`))?.[0];
  if (!bc) return null;
  const counts = await bcxCounts(env, ADMIN_BC_IO, bid);
  const total = counts.pending + counts.sent + counts.blocked + counts.failed;
  return { id: bc.id, status: bc.status, counts, total, done: bc.status === "done" || (bc.status === "sending" && total > 0 && counts.pending === 0) };
}

async function apiBroadcastStart(request, env, bid, admin) {
  const bc = (await dbRequest(env, `casper_broadcasts?id=eq.${bid}&select=*`))?.[0];
  if (!bc) return jsonErr("پیام یافت نشد.", 404);
  if (!["draft", "scheduled", "paused"].includes(bc.status)) {
    return jsonErr("این پیام قبلاً ارسال یا لغو شده است.", 409);
  }
  const nowMs = Date.now();
  const isFuture = bc.scheduled_at && Date.parse(bc.scheduled_at) > nowMs + 10_000;
  const queued = await populateTargetsForBroadcast(env, bc);
  const nowIso = new Date().toISOString();
  await bcxPatchBroadcast(env, ADMIN_BC_IO, bid, {
    status: isFuture ? "scheduled" : "sending",
    ...(isFuture ? {} : { started_at: nowIso }),
    updated_at: nowIso,
  });
  await writeAudit(env, admin.label, isFuture ? "broadcast_schedule" : "broadcast_start", String(bid), { queued });
  let drive = null;
  if (!isFuture) drive = await driveBroadcast(env, bid);
  return J({ ok: true, scheduled: !!isFuture, queued, engine: drive?.engine || null, slice: drive?.slice || null });
}

// Called by the open admin page every few seconds: progress + make sure delivery keeps running.
async function apiBroadcastTick(env, bid) {
  let p = await broadcastProgress(env, bid);
  if (!p) return J({ done: true, stop: true });
  if (p.status !== "sending") return J({ ...p, stop: true, wait: 0 });
  let engine = null;
  let slice = null;
  if (p.counts.pending > 0) {
    const d = await driveBroadcast(env, bid);
    engine = d.engine;
    slice = d.slice;
    if (slice) p = (await broadcastProgress(env, bid)) || p;
  } else if (p.total > 0) {
    await bcxPatchBroadcast(env, ADMIN_BC_IO, bid, { status: "done", finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).catch(() => false);
    p = { ...p, status: "done", done: true };
  }
  const wait = engine === "admin_inline" ? Math.max(1, Math.ceil((slice?.waitMs || 1000) / 1000)) : 3;
  return J({ ...p, engine, slice, stop: p.status !== "sending", wait });
}

async function apiBroadcastStatusChange(env, bid, status, admin, auditAction) {
  const bc = (await dbRequest(env, `casper_broadcasts?id=eq.${bid}&select=id,status`))?.[0];
  if (!bc) return jsonErr("پیام یافت نشد.", 404);
  const allowed = {
    paused: ["sending"],
    sending: ["paused"],
    cancelled: ["draft", "scheduled", "sending", "paused"],
  }[status] || [];
  if (!allowed.includes(bc.status)) return jsonErr("این تغییر وضعیت برای این پیام ممکن نیست.", 409);
  await bcxPatchBroadcast(env, ADMIN_BC_IO, bid, {
    status,
    updated_at: new Date().toISOString(),
    ...(status === "cancelled" ? { finished_at: new Date().toISOString() } : {}),
  });
  await writeAudit(env, admin.label, auditAction, String(bid), {});
  let engine = null;
  if (status === "sending") engine = (await driveBroadcast(env, bid)).engine;
  return J({ ok: true, status, engine });
}

async function apiBroadcastRetry(env, bid, admin) {
  await dbRequest(env, `casper_broadcast_targets?broadcast_id=eq.${bid}&status=eq.failed`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status: "pending", error: null }),
  });
  await bcxPatchBroadcast(env, ADMIN_BC_IO, bid, { status: "sending", finished_at: null, updated_at: new Date().toISOString() });
  await writeAudit(env, admin.label, "broadcast_retry", String(bid), {});
  const d = await driveBroadcast(env, bid);
  return J({ ok: true, engine: d.engine, slice: d.slice });
}

async function apiBroadcastExport(env, bid) {
  const rows =
    (await dbRequest(
      env,
      `casper_broadcast_targets?broadcast_id=eq.${bid}&select=telegram_user_id,first_name,status,error,sent_at&order=id.asc&limit=10000`
    )) || [];
  const lines = [["telegram_user_id", "first_name", "status", "error", "sent_at"].join(",")];
  for (const r of rows) {
    lines.push(
      [r.telegram_user_id, r.first_name || "", r.status, r.error || "", r.sent_at || ""]
        .map(csvCell)
        .join(",")
    );
  }
  return new Response("\uFEFF" + lines.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="broadcast-${bid}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

async function runCron(env, ctx) {
  await kvSet(env, "admin_cron_at", new Date().toISOString());
  const nowIso = new Date().toISOString();

  // Free plan: one cron invocation may make at most 50 subrequests. Broadcasts go first and stay bounded
  // (≈30 subrequests worst case); the legacy outbox drain only runs with what is left.
  // 1) Start due scheduled broadcasts
  const due =
    (await dbRequest(
      env,
      `casper_broadcasts?status=eq.scheduled&scheduled_at=lte.${encodeURIComponent(nowIso)}&select=*&limit=2`
    ).catch(() => [])) || [];
  for (const b of due) {
    const existing = await dbCount(env, "casper_broadcast_targets", `broadcast_id=eq.${b.id}`).catch(() => 0);
    if (existing === 0) await populateTargetsForBroadcast(env, b).catch(() => {});
    await bcxPatchBroadcast(env, ADMIN_BC_IO, b.id, { status: "sending", started_at: nowIso, updated_at: nowIso }).catch(() => false);
  }

  // 2) Keep active broadcasts moving even when nobody has the admin page open.
  const active = (await dbRequest(env, "casper_broadcasts?status=eq.sending&select=id&order=id.asc&limit=1").catch(() => [])) || [];
  let inline = false;
  if (active.length) {
    const d = await driveBroadcast(env, active[0].id).catch(() => null);
    inline = d?.engine === "admin_inline";
  }

  // 3) Legacy outbox safety net (the bot's dispatcher normally drains it first).
  if (!inline) await drainOutbox(env, 8, 3).catch(() => {});

  // 4) Dual-worker continuous relay: wake Bot Worker mid-minute for webhook-free sync
  if (!env.DISABLE_CRON_RELAY && env.ADMIN_SESSION_SECRET && env.ADMIN_SESSION_SECRET.length >= 24) {
    const kv = await getAdminKvConfig(env).catch(() => ({}));
    const mode = kv.bot_mode || env.BOT_MODE || "poll";
    const botUrl = String(kv.public_url || env.BOT_PUBLIC_URL || "").trim();
    if (mode !== "webhook" && botUrl.startsWith("https://")) {
      const delayMs = Math.max(0, Math.min(26000, Number(env.POLL_RELAY_DELAY_MS ?? 24000)));
      const relayJob = (async () => {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        await wakeBotPollNow(env, true, 24000).catch(() => {});
      })();
      if (ctx?.waitUntil) ctx.waitUntil(relayJob);
      else await relayJob;
    }
  }
}

// ============================================================================
// Settings, Bot Setup & Audit Log
// ============================================================================

async function apiSettingsGet(env) {
  const kv = await kvGetMany(env, [
    "admin_chat",
    "bot_mode",
    "public_url",
    "bot_poll_at",
    "admin_cron_at",
    "bot_last_error",
    "app_download_url",
    "required_channel",
    "daily_admission_cap",
    "main_app_release_mode",
    "intake_phase",
    "bot_mode_lock",
    "bot_mode_lock_until",
  ]);
  const resolvedPublicUrl = kv.public_url || env.BOT_PUBLIC_URL || "";
  const repoClean = String(env.GITHUB_REPO || "").trim();
  const repoApk = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoClean)
    ? `https://github.com/${repoClean}/releases/download/latest-apk/Casper-Release.apk`
    : "";
  const pollFresh = !!(kv.bot_poll_at && Date.now() - Date.parse(kv.bot_poll_at) < 180_000);
  const cron_alive = !!(kv.admin_cron_at && Date.now() - Date.parse(kv.admin_cron_at) < 180_000);
  return J({
    admin_chat: kv.admin_chat || "",
    bot_mode: kv.bot_mode || "poll",
    public_url: resolvedPublicUrl,
    app_download_url: kv.app_download_url || env.APP_DOWNLOAD_URL || repoApk || "",
    github_repo: repoClean,
    required_channel: channelHandle(env, kv.required_channel),
    daily_admission_cap: resolveDailyCap(kv.daily_admission_cap),
    main_app_release_mode: kv.main_app_release_mode === "open_to_admitted" ? "open_to_admitted" : "pre_launch_curated",
    intake_phase: kv.intake_phase === "screening_open" ? "screening_open" : "verify_only",
    bot_last_error: kv.bot_last_error || null,
    cron_alive,
    bot_alive: kv.bot_mode === "webhook" || pollFresh,
    poll_lock_until: kv.bot_mode_lock === "poll" && (Date.parse(kv.bot_mode_lock_until || "") || 0) > Date.now() ? kv.bot_mode_lock_until : null,
  });
}

async function apiSettingsSave(request, env, admin) {
  const parsed = await readJsonBounded(request, 16384);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const body = parsed.data;
  if (body.admin_chat !== undefined) {
    const val = String(body.admin_chat || "").trim();
    if (val && !/^-?\d{4,20}$/.test(val)) {
      return jsonErr("شناسه عددی تلگرام نامعتبر است.", 400);
    }
    await kvSet(env, "admin_chat", val);
    await writeAudit(env, admin.label, "save_admin_chat", null, {});
  }
  if (body.app_download_url !== undefined) {
    const rawUrl = String(body.app_download_url || "").trim();
    if (rawUrl) {
      const safe = validHttpsUrl(rawUrl);
      if (!safe) return jsonErr("آدرس دانلود APK باید یک لینک https:// معتبر و عمومی باشد.", 400);
      await kvSet(env, "app_download_url", safe);
    } else {
      await kvSet(env, "app_download_url", "");
    }
    await writeAudit(env, admin.label, "save_app_download_url", null, {});
  }
  if (body.required_channel !== undefined) {
    const rawCh = String(body.required_channel || "").trim();
    const normalized = rawCh ? normalizeChannelRef(rawCh) : "";
    if (rawCh && !normalized) {
      return jsonErr("شناسه یا لینک کانال معتبر نیست (مثال: @CaspierChannel).", 400);
    }
    await kvSet(env, "required_channel", normalized);
    await writeAudit(env, admin.label, "save_required_channel", null, { channel: normalized || DEFAULT_CHANNEL });
  }
  if (body.daily_admission_cap !== undefined) {
    const cap = Number(body.daily_admission_cap);
    if (!Number.isFinite(cap) || cap < 0 || cap > 3) {
      return jsonErr("سقف پذیرش روزانه باید عددی بین ۰ تا ۳ نفر در روز باشد.", 400);
    }
    await kvSet(env, "daily_admission_cap", String(Math.floor(cap)));
    await writeAudit(env, admin.label, "save_daily_cap", null, { daily_cap: Math.floor(cap) });
  }
  if (body.main_app_release_mode !== undefined) {
    const mode = body.main_app_release_mode === "open_to_admitted" ? "open_to_admitted" : "pre_launch_curated";
    await kvSet(env, "main_app_release_mode", mode);
    await writeAudit(env, admin.label, "save_release_mode", null, { mode });
  }
  if (body.intake_phase !== undefined) {
    const phase = body.intake_phase === "screening_open" ? "screening_open" : "verify_only";
    await kvSet(env, "intake_phase", phase);
    await writeAudit(env, admin.label, "save_intake_phase", null, { phase });
  }
  return J({ ok: true });
}

// ============================================================================
// Join captcha settings + counts (the flow itself lives in the bot: _work/captcha.js)
// ============================================================================
const CAPTCHA_KEYS = ["captcha_enabled", "captcha_channel_ids", "captcha_fail_action", "captcha_when_off"];
function captchaTehranDay(ms) {
  return new Date(ms + 3.5 * 3600_000).toISOString().slice(0, 10);
}
function captchaCleanChannels(raw) {
  return String(raw || "")
    .split(/[\s,،]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => (/^-?\d{5,20}$/.test(x) ? x : normalizeChannelRef(x)))
    .filter((x) => /^-?\d{5,20}$/.test(x) || /^@[A-Za-z0-9_]{4,64}$/.test(x));
}
async function apiCaptchaGet(env) {
  const now = Date.now();
  const days = Array.from({ length: 7 }, (_, i) => `captcha_stats:${captchaTehranDay(now - i * 86400_000)}`);
  const kv = await kvGetMany(env, [...CAPTCHA_KEYS, "required_channel", ...days]).catch(() => ({}));
  const pick = (k, e) => (kv[k] !== undefined && kv[k] !== null && String(kv[k]).trim() !== "" ? String(kv[k]).trim() : String(env[e] ?? "").trim());
  const week = {};
  let today = {};
  days.forEach((k, i) => {
    let o = {};
    try {
      o = JSON.parse(kv[k] || "{}") || {};
    } catch {}
    if (i === 0) today = o;
    for (const [n, v] of Object.entries(o)) week[n] = Number(week[n] || 0) + Number(v || 0);
  });
  const channels = captchaCleanChannels(pick("captcha_channel_ids", "CAPTCHA_CHANNEL_IDS"));
  const linkKeys = (channels.length ? channels : [channelHandle(env, kv.required_channel)]).map((c) => `captcha_link:${c}`);
  const links = await kvGetMany(env, linkKeys).catch(() => ({}));
  return J({
    enabled: !/^(0|off|false|no)$/i.test(pick("captcha_enabled", "CAPTCHA_ENABLED")),
    channel_ids: channels,
    fail_action: pick("captcha_fail_action", "CAPTCHA_FAIL_ACTION") === "keep" ? "keep" : "decline",
    when_off: pick("captcha_when_off", "CAPTCHA_WHEN_OFF") === "manual" ? "manual" : "approve",
    required_channel: channelHandle(env, kv.required_channel),
    turnstile: !!(env.TURNSTILE_SITEKEY && env.TURNSTILE_SECRET),
    links: Object.entries(links).map(([k, v]) => ({ channel: k.slice("captcha_link:".length), link: v })),
    stats: { today, week },
  });
}
async function apiCaptchaSave(request, env, admin) {
  const parsed = await readJsonBounded(request, 8192);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const b = parsed.data || {};
  const out = {};
  if (b.enabled !== undefined) out.captcha_enabled = b.enabled ? "1" : "0";
  if (b.channel_ids !== undefined) {
    const raw = Array.isArray(b.channel_ids) ? b.channel_ids.join(",") : String(b.channel_ids || "");
    const list = captchaCleanChannels(raw);
    if (raw.trim() && !list.length) return jsonErr("شناسه‌ی کانال معتبر نیست (مثلاً @CaspierChannel یا شناسه‌ی عددی).", 400);
    out.captcha_channel_ids = list.join(",");
  }
  if (b.fail_action !== undefined) out.captcha_fail_action = b.fail_action === "keep" ? "keep" : "decline";
  if (b.when_off !== undefined) out.captcha_when_off = b.when_off === "manual" ? "manual" : "approve";
  for (const [k, v] of Object.entries(out)) await kvSet(env, k, v);
  await writeAudit(env, admin.label, "save_captcha", null, out).catch(() => {});
  return J({ ok: true });
}
async function apiCaptchaLink(request, env) {
  const parsed = await readJsonBounded(request, 4096);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const kv = await kvGetMany(env, ["required_channel"]).catch(() => ({}));
  const raw = String(parsed.data?.channel || "").trim();
  const ref = raw ? captchaCleanChannels(raw)[0] : channelHandle(env, kv.required_channel);
  if (!ref) return jsonErr("شناسه‌ی کانال معتبر نیست.", 400);
  const res = await telegramRaw(env, "createChatInviteLink", { chat_id: ref, name: "کاسپیر ✅", creates_join_request: true });
  if (!res.ok) {
    return jsonErr(`نشد لینک بسازم؛ ربات باید تو کانال ${ref} مدیر باشه و اجازه‌ی «دعوت کاربران» داشته باشه. (${res.desc || res.code})`, 400);
  }
  const link = res.result?.invite_link || "";
  if (link) await kvSet(env, `captcha_link:${ref}`, link);
  return J({ ok: true, channel: ref, link });
}

async function apiBotTestChannel(env) {
  const kv = await kvGetMany(env, ["required_channel", "admin_chat"]).catch(() => ({}));
  const ch = channelHandle(env, kv.required_channel);
  const meRes = await telegramRaw(env, "getMe", {});
  if (!meRes.ok) {
    return jsonErr(`خطای getMe: ${meRes.desc || meRes.code}`, 502);
  }
  const chatRes = await telegramRaw(env, "getChat", { chat_id: ch });
  if (!chatRes.ok) {
    return jsonErr(
      `کانال ${ch} پیدا نشد یا ربات به آن دسترسی ندارد (${chatRes.desc || chatRes.code}).`,
      400
    );
  }
  const botMember = await telegramRaw(env, "getChatMember", { chat_id: chatRes.result.id, user_id: meRes.result.id });
  const botStatus = botMember.ok ? botMember.result?.status : `error: ${botMember.desc}`;
  const isAdmin = botMember.ok && (botStatus === "administrator" || botStatus === "creator");
  let adminJoinStatus = null;
  if (kv.admin_chat) {
    const am = await telegramRaw(env, "getChatMember", { chat_id: chatRes.result.id, user_id: Number(kv.admin_chat) || kv.admin_chat });
    adminJoinStatus = am.ok ? am.result?.status : `error: ${am.desc}`;
  }
  return J({
    ok: isAdmin,
    channel: ch,
    chat_id: chatRes.result.id,
    chat_title: chatRes.result.title || ch,
    bot_username: meRes.result.username,
    bot_status: botStatus,
    admin_member_status: adminJoinStatus,
    message: isAdmin
      ? `ربات (@${meRes.result.username}) ادمین کانال «${chatRes.result.title || ch}» است و استعلام عضویت به‌درستی کار می‌کند`
      : `ربات ادمین کانال نیست (وضعیت: ${botStatus}). ربات @${meRes.result.username} را در ${ch} ادمین کنید.`,
  });
}

async function apiSettingsTest(env, ctx) {
  const adminChat = await kvGet(env, "admin_chat");
  if (!adminChat) return jsonErr("ابتدا شناسه عددی تلگرام را ذخیره کنید.", 400);
  const delivery = await deliverMessageNowOrRelay(env, ctx, adminChat, "settings_test", {
    text: "✅ اتصال پنل مدیریت کاسپیر به حساب تلگرام شما با موفقیت آزمایش و تایید شد.",
  });
  if (delivery.blocked) {
    return jsonErr("کاربر یا ادمین هنوز ربات را /start نزده یا ربات مسدود است.", 400);
  }
  return J({ ok: true, delivered_now: delivery.delivered_now, queued: !delivery.delivered_now });
}

// «همگام‌سازی فوری»: the bot reads the waiting messages once and puts the fast webhook straight back (no lock).
// emergency = «حالت اضطراری بدون وب‌هوک»: polling only (slow — the 1-minute cron reads), expires by itself after 2 hours.
async function apiBotPolling(env, admin, emergency = false) {
  let synced = false;
  let processed = 0;
  let mode = null;
  let lockUntil = null;
  try {
    const r = await wakeBotPollNow(env, false, 18000, emergency ? "emergency=1" : "");
    if (r) {
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.ok) {
        synced = true;
        processed = Number(d.processed || 0);
        mode = d.mode || null;
        lockUntil = d.lock_until || null;
      }
    }
  } catch {}
  await writeAudit(env, admin.label, emergency ? "bot_mode_emergency_poll" : "bot_sync_now", null, { synced, processed, mode });
  return J({ ok: true, synced, processed, mode, emergency, lock_until: lockUntil });
}

// «برگردوندن به حالت سریع (وب‌هوک)»: the bot clears any poll lock and registers its webhook on its own public URL
async function apiBotFast(env, admin) {
  await kvSet(env, "bot_mode_lock", "");
  await kvSet(env, "bot_mode_lock_until", "");
  let mode = null;
  let reason = null;
  try {
    const r = await wakeBotPollNow(env, false, 18000, "mode=webhook");
    if (r) {
      const d = await r.json().catch(() => ({}));
      mode = d.mode || null;
      reason = (d.webhook && d.webhook.reason) || null;
    } else reason = "no_public_url";
  } catch (e) {
    reason = "bot_unreachable";
  }
  await writeAudit(env, admin.label, "bot_mode_webhook", null, { mode, reason });
  if (mode !== "webhook") return jsonErr(`حالت سریع فعال نشد (${reason || "نامشخص"}). نشانی عمومی ورکر ربات را بررسی کنید.`, 502);
  return J({ ok: true, mode });
}

async function apiBotWebhook(request, env, admin) {
  const parsed = await readJsonBounded(request, 8192);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const body = parsed.data;
  const safeUrl = validHttpsUrl(body?.url);
  if (!safeUrl) return jsonErr("آدرس Worker بات باید یک لینک معتبر https:// باشد.", 400);
  if (!env.WEBHOOK_SECRET || env.WEBHOOK_SECRET.length < 16) {
    return jsonErr("متغیر WEBHOOK_SECRET روی سرور تنظیم نشده است.", 400);
  }
  await telegramCall(env, "setWebhook", {
    url: safeUrl.replace(/\/$/, ""),
    secret_token: env.WEBHOOK_SECRET,
    max_connections: 100,
    // the same list as the bot (BOT_ALLOWED_UPDATES in _work/bot.src.js): payments, inline, join captcha, reactions
    allowed_updates: ["message", "callback_query", "pre_checkout_query", "inline_query", "chat_join_request", "message_reaction", "message_reaction_count"],
    drop_pending_updates: false,
  });
  await kvSet(env, "bot_mode", "webhook");
  await kvSet(env, "bot_mode_lock", "");
  await kvSet(env, "bot_mode_lock_until", "");
  await kvSet(env, "public_url", new URL(safeUrl).origin);
  await writeAudit(env, admin.label, "bot_mode_webhook", null, { origin: new URL(safeUrl).origin });
  return J({ ok: true });
}

// The bot worker owns its Telegram profile (commands per scope, descriptions, menu button) so there is
// one source of truth; these buttons ask it to apply the profile now.
async function applyBotProfileViaBot(env) {
  const kv = await getAdminKvConfig(env).catch(() => ({}));
  const botUrl = String(kv.public_url || env.BOT_PUBLIC_URL || "").trim();
  if (!botUrl.startsWith("https://")) return { ok: false, error: "آدرس عمومی ورکر ربات هنوز ثبت نشده است؛ یک‌بار آدرس ورکر ربات را باز کنید." };
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) return { ok: false, error: "ADMIN_SESSION_SECRET تنظیم نشده است." };
  const token = await signToken(env.ADMIN_SESSION_SECRET, { k: "admin_bc", e: Math.floor(Date.now() / 1000) + 60 });
  try {
    const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(15000) : undefined;
    const r = await fetch(`${botUrl.replace(/\/$/, "")}/api/bot/profile`, { method: "POST", headers: { "X-Admin-Sync": token }, ...(sig ? { signal: sig } : {}) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      const bad = Array.isArray(d.steps) ? d.steps.filter((x) => !x.ok).map((x) => `${x.name}: ${x.desc || "خطا"}`).join("، ") : "";
      return { ok: false, error: bad || d.error || `ورکر ربات پاسخ نداد (${r.status}).` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "ورکر ربات در دسترس نیست." };
  }
}

async function apiBotMenu(env, admin) {
  const r = await applyBotProfileViaBot(env);
  if (!r.ok) return jsonErr(r.error, 502);
  await writeAudit(env, admin.label, "bot_set_menu", null, {});
  return J({ ok: true });
}

async function apiBotCommands(env, admin) {
  const r = await applyBotProfileViaBot(env);
  if (!r.ok) return jsonErr(r.error, 502);
  await writeAudit(env, admin.label, "bot_set_commands", null, {});
  return J({ ok: true });
}

async function apiBotTexts(env, admin) {
  const r = await applyBotProfileViaBot(env);
  if (!r.ok) return jsonErr(r.error, 502);
  await writeAudit(env, admin.label, "bot_set_texts", null, {});
  return J({ ok: true });
}

async function apiAudit(env) {
  try {
    const rows = (await dbRequest(env, "casper_audit_log?select=*&order=created_at.desc&limit=50")) || [];
    return J({ rows });
  } catch (e) {
    if (!e?.missingTable) throw e;
    const rows = await kvReadJsonArray(env, "audit_fallback");
    return J({ rows: rows.slice(0, 50) });
  }
}

// ============================================================================
// Shared Security, Telegram & Supabase Helpers
// ============================================================================

const J = (o, status = 200) =>
  new Response(JSON.stringify(o), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
const jsonErr = (msg, status = 400) => J({ error: msg }, status);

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

async function readJsonBounded(request, maxBytes = 65536) {
  const raw = await readBoundedText(request, maxBytes);
  if (raw === null) return { ok: false, status: 413, error: "حجم داده‌های ارسالی بیش از حد مجاز است." };
  if (!raw.trim()) return { ok: true, data: {} };
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, error: "ساختار JSON نامعتبر است." };
  }
}

function maskPhone(phone) {
  if (!phone) return null;
  const s = String(phone);
  return s.length < 7 ? "••••" : `${s.slice(0, 4)}••••${s.slice(-3)}`;
}

function csvCell(val) {
  let s = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function normalizeChannelRef(rawInput) {
  let raw = String(rawInput || DEFAULT_CHANNEL).trim();
  if (!raw) return DEFAULT_CHANNEL;
  if (/^-?\d{5,20}$/.test(raw)) return raw;
  raw = raw.replace(/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\//i, "");
  raw = raw.replace(/^(?:t\.me|telegram\.me)\//i, "");
  raw = raw.split(/[?#]/)[0].split("/")[0].trim();
  if (!raw || raw.startsWith("+")) return "";
  return raw.startsWith("@") ? raw : `@${raw}`;
}

function channelHandle(env, kvOverride = null) {
  const rawKv = kvOverride && String(kvOverride).trim() ? normalizeChannelRef(kvOverride) : "";
  const cleanKv = rawKv && rawKv.toLowerCase() === "@yourcaspier" ? "" : rawKv;
  const chosen = cleanKv || env.REQUIRED_CHANNEL || DEFAULT_CHANNEL;
  return normalizeChannelRef(chosen) || DEFAULT_CHANNEL;
}

function validHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return null;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "::1" ||
      h.startsWith("10.") ||
      h.startsWith("192.168.") ||
      h.startsWith("169.254.")
    ) {
      return null;
    }
    return u.href;
  } catch {
    return null;
  }
}

function supabaseConfig(env) {
  const url = env.SUPABASE_URL?.replace(/\/$/, "");
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("تنظیمات Supabase روی سرور کامل نیست.");
  return { url, key };
}

async function dbRequest(env, path, options = {}) {
  const { url, key } = supabaseConfig(env);
  const headers = { apikey: key, "Content-Type": "application/json", ...(options.headers || {}) };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(9000) : undefined;
  const r = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers,
    ...(sig && !options.signal ? { signal: sig } : {}),
  });
  if (!r.ok) {
    const errTxt = await r.text().catch(() => "");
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
    const missingTable = r.status === 404 || pgCode === "PGRST205" || /Could not find the table/i.test(msg);
    const err = new Error(`Supabase HTTP ${r.status}`);
    err.status = r.status;
    err.pgCode = pgCode;
    err.missingColumn = missingColumn;
    err.missingTable = missingTable;
    throw err;
  }
  if (r.status === 204) return null;
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}

async function dbCount(env, table, query = "") {
  const { url, key } = supabaseConfig(env);
  const headers = { apikey: key, Prefer: "count=exact" };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const sep = query ? `&${query}` : "";
  const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(9000) : undefined;
  const r = await fetch(`${url}/rest/v1/${table}?select=*&limit=1${sep}`, {
    headers,
    ...(sig ? { signal: sig } : {}),
  });
  if (!r.ok) {
    const errTxt = await r.text().catch(() => "");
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
    const err = new Error(`Supabase HTTP ${r.status}`);
    err.status = r.status;
    err.pgCode = pgCode;
    err.missingColumn = mCol ? mCol[1] : null;
    err.missingTable = r.status === 404 || pgCode === "PGRST205" || /Could not find the table/i.test(msg);
    throw err;
  }
  return Number(r.headers.get("content-range")?.split("/")[1]) || 0;
}

async function dbRpc(env, fnName, params = {}) {
  const { url, key } = supabaseConfig(env);
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(9000) : undefined;
  const r = await fetch(`${url}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers,
    body: JSON.stringify(params || {}),
    ...(sig ? { signal: sig } : {}),
  });
  if (!r.ok) {
    const errTxt = await r.text().catch(() => "");
    let errJson = null;
    try {
      errJson = errTxt ? JSON.parse(errTxt) : null;
    } catch {}
    const pgCode = String(errJson?.code || "");
    const msg = String(errJson?.message || errTxt || "");
    const missingRpc =
      r.status === 404 ||
      pgCode === "PGRST202" ||
      pgCode === "42883" ||
      /Could not find the function/i.test(msg);
    const missingTable = pgCode === "PGRST205" || /Could not find the table/i.test(msg);
    const missingColumn = /column [^ ]+ does not exist/i.test(msg) ? "unknown" : null;
    const err = new Error(`Supabase RPC ${fnName} HTTP ${r.status}`);
    err.status = r.status;
    err.pgCode = pgCode;
    err.missingRpc = missingRpc;
    err.missingTable = missingTable;
    err.missingColumn = missingColumn;
    throw err;
  }
  if (r.status === 204) return null;
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}

const kvGet = async (env, key) =>
  (await dbRequest(env, `casper_kv?key=eq.${encodeURIComponent(key)}&select=value`))?.[0]?.value ?? null;
async function kvGetMany(env, keys) {
  if (!keys.length) return {};
  const list = keys.map((k) => encodeURIComponent(k)).join(",");
  const rows = (await dbRequest(env, `casper_kv?key=in.(${list})&select=key,value`)) || [];
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}
const kvSet = (env, key, value) => {
  if (ADMIN_CONFIG_KEYS.has(key)) invalidateAdminKvConfig();
  return dbRequest(env, "casper_kv?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ key, value: String(value), updated_at: new Date().toISOString() }),
  });
};

async function kvReadJsonArray(env, key) {
  try {
    const raw = await kvGet(env, key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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

function isMigratedMemberRow(r) {
  return Boolean(r && "screening_stage" in r && "policy_version" in r && "screening_invited" in r);
}

async function dbGetUserAdmin(env, id) {
  const rows = await dbRequest(env, `casper_members?telegram_user_id=eq.${encodeURIComponent(id)}&select=*`);
  const sqlRow = rows?.[0] || null;
  if (!sqlRow) return null;
  if (isMigratedMemberRow(sqlRow)) return sqlRow;
  const metaRaw = await kvGet(env, `u_meta:${id}`).catch(() => null);
  return mergeUserMeta(sqlRow, metaRaw);
}

async function fetchWaitlistMerged(env, query) {
  const sqlRows = (await dbRequest(env, `casper_members?${query}&select=*`)) || [];
  if (!sqlRows.length) return [];
  const legacyKeys = [];
  for (const r of sqlRows) {
    if (!isMigratedMemberRow(r)) legacyKeys.push(`u_meta:${r.telegram_user_id}`);
  }
  if (!legacyKeys.length) return sqlRows;
  const metas = {};
  for (let i = 0; i < legacyKeys.length; i += 80) {
    const chunk = legacyKeys.slice(i, i + 80);
    const part = await kvGetMany(env, chunk).catch(() => ({}));
    Object.assign(metas, part);
  }
  return sqlRows.map((r) => (isMigratedMemberRow(r) ? r : mergeUserMeta(r, metas[`u_meta:${r.telegram_user_id}`])));
}

async function dbPatchUserAdmin(env, id, patch) {
  const q = `casper_members?telegram_user_id=eq.${encodeURIComponent(String(id))}`;
  let activePatch = { ...patch };
  const stripped = {};
  let sqlRows = null;

  for (let i = 0; i < 32; i++) {
    try {
      if (!Object.keys(activePatch).length) {
        sqlRows = await dbRequest(env, `${q}&select=*`);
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

  const sqlRow = sqlRows?.[0] || null;
  if (isMigratedMemberRow(sqlRow) && !Object.keys(stripped).length) {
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

async function writeAudit(env, adminEmail, action, targetId, details) {
  const row = {
    admin_email: String(adminEmail || "admin"),
    action: String(action),
    target_id: targetId ? String(targetId) : null,
    details: details || {},
  };
  try {
    await dbRequest(env, "casper_audit_log", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(row),
    });
  } catch (e) {
    if (e?.missingTable) {
      const logs = await kvReadJsonArray(env, "audit_fallback");
      logs.unshift({ id: Date.now(), ...row, created_at: new Date().toISOString() });
      if (logs.length > 50) logs.length = 50;
      await kvSet(env, "audit_fallback", JSON.stringify(logs)).catch(() => {});
    }
  }
}

async function telegramRaw(env, method, payload) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN تنظیم نشده است.");
  const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(9000) : undefined;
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
}

async function telegramCall(env, method, payload) {
  const res = await telegramRaw(env, method, payload);
  if (!res.ok) throw new Error(res.desc || `Telegram ${method} failed (${res.code})`);
  return res.result;
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}

async function hmacRaw(key, msg) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", k, typeof msg === "string" ? new TextEncoder().encode(msg) : msg)
  );
}

async function verifyTelegramInitData(env, raw) {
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
  if (!(age >= -60 && age < 10800)) return null;
  try {
    return JSON.parse(p.get("user"));
  } catch {
    return null;
  }
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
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

// ============================================================================
// Security: per-IP limiter, optional TOTP second factor, audit wrapper
// ============================================================================

const ADM_HITS = new Map();
function admIpLimited(request, bucket, maxPerMin) {
  const raw = request.headers.get("CF-Connecting-IP") || "";
  if (!raw) return false; // unknown client (tests / internal): never limited
  const ip = raw.includes(":") ? raw.split(":").slice(0, 4).join(":") : raw;
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const list = (ADM_HITS.get(key) || []).filter((t) => now - t < 60000);
  list.push(now);
  ADM_HITS.set(key, list);
  if (ADM_HITS.size > 20000) ADM_HITS.clear();
  return list.length > maxPerMin;
}

// Runs a route, then records the admin action when it succeeded (never blocks or breaks the answer).
// ---- Maintenance mode (same casper_kv record the bot and the platform read; see _work/maintenance.js) ----
const ADM_MT_KEY = "maintenance";
const ADM_MT_MAX_MIN = 120;
const ADM_MT_HOLD_MAX_MIN = 360; // a held session (integrator / manual pin) — see _work/maintenance.js mtPlan
function admMtIds(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || "").split(/[\s,;]+/);
  return list.map((x) => String(x).trim()).filter((x) => /^\d{3,20}$/.test(x));
}
function admMtParse(raw) {
  try {
    const o = typeof raw === "string" ? JSON.parse(raw) : raw;
    return o && typeof o === "object" ? { on: o.on === true, at: Number(o.at) || 0, until: Number(o.until) || 0, allow: admMtIds(o.allow), by: String(o.by || ""), since: Number(o.since) || Number(o.at) || 0, hold: o.hold === true, owner: admMtIds([o.owner])[0] || "" } : null;
  } catch {
    return null;
  }
}
function admMtActive(rec, now = Date.now()) {
  const cap = rec && rec.hold ? ADM_MT_HOLD_MAX_MIN : ADM_MT_MAX_MIN;
  return !!(rec && rec.on && rec.until > now && rec.until - (rec.at || now) <= cap * 60000 + 60000);
}
// While maintenance is on, only the owner (ADMIN_OWNER_ID, else the first of ADMIN_TELEGRAM_IDS) uses the panel; other admins and
// support staff see the update notice like everyone else. Read once per isolate every few seconds; a database hiccup = open.
let admMtCache = { at: 0, rec: null };
const ADM_MT_TEXT = "کاسپیر داره به‌روز می‌شه 🛠 شرمنده بابت این وقفه، خیلی زود برمی‌گردیم!";
async function admMtBlocked(env, admin, now = Date.now()) {
  if (!admin) return false;
  if (now - admMtCache.at > 5000) {
    let rec = null;
    try { rec = admMtParse(await kvGet(env, ADM_MT_KEY)); } catch { rec = null; }
    admMtCache = { at: now, rec };
  }
  const rec = admMtCache.rec;
  if (!admMtActive(rec, now)) return false;
  const owner = proOwnerId(env) || rec.owner || "";
  return !(owner && String(admin.id) === owner);
}
function admMtJson() {
  return new Response(JSON.stringify({ ok: false, error: ADM_MT_TEXT, maintenance: true }), { status: 503, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "30" } });
}
function admMtPage() {
  const body = `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>کاسپیر</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,Tahoma,sans-serif;background:#0b1020;color:#f3f5ff;text-align:center;padding:24px}p{max-width:380px;line-height:1.9;font-size:17px}</style></head><body><p>${ADM_MT_TEXT}</p></body></html>`;
  return new Response(body, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "30", "X-Caspier-Maintenance": "1", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });
}
async function apiMaintenanceGet(env) {
  const rec = admMtParse(await kvGet(env, ADM_MT_KEY).catch(() => null));
  const on = admMtActive(rec);
  return J({ ok: true, on, until: on ? new Date(rec.until).toISOString() : null, by: on ? rec.by : null });
}
async function apiMaintenanceSet(request, env, admin) {
  const parsed = await readJsonBounded(request, 2048);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const on = parsed.data?.on === true;
  const prev = admMtParse(await kvGet(env, ADM_MT_KEY).catch(() => null));
  const now = Date.now();
  const prevHeld = !!(prev && prev.hold && admMtActive(prev, now));
  const min = Math.min(prevHeld ? ADM_MT_HOLD_MAX_MIN : ADM_MT_MAX_MIN, Math.max(1, Math.round(Number(parsed.data?.minutes) || 30)));
  const owner = proOwnerId(env) || (prev && prev.owner) || "";
  const allow = owner ? [owner] : [];
  const since = on && admMtActive(prev, now) ? prev.since || prev.at : now;
  // "on" inside a held session keeps the pin and never shortens it; "off" from the panel ends it
  const rec = on
    ? { on: true, at: prevHeld ? prev.at : now, since, until: prevHeld ? Math.max(prev.until, now + min * 60000) : now + min * 60000, msg: "", by: `tg:${admin.id}`, hold: prevHeld, owner, allow }
    : { on: false, at: now, until: 0, msg: "", by: `tg:${admin.id}`, hold: false, owner, allow };
  await kvSet(env, ADM_MT_KEY, JSON.stringify(rec));
  admMtCache = { at: 0, rec: null };
  return J({ ok: true, on, until: on ? new Date(rec.until).toISOString() : null });
}

async function admAudited(env, ctx, admin, action, targetId, pending) {
  const res = await pending;
  if (res && res.status < 400) {
    const job = writeAudit(env, admin.label, action, targetId, { via: admin.via || "cookie" }).catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(job);
    else await job;
  }
  return res;
}

// RFC 6238 TOTP (SHA-1, 6 digits, 30 s) — enabled only when ADMIN_TOTP_SECRET holds a base32 secret (16+ chars).
function adminTotpSecret(env) {
  const s = String((env && env.ADMIN_TOTP_SECRET) || "").replace(/[\s=-]/g, "").toUpperCase();
  return /^[A-Z2-7]{16,128}$/.test(s) ? s : "";
}
function base32ToBytes(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0;
  const out = [];
  for (const ch of s) {
    val = (val << 5) | A.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}
async function totpAt(secretB32, step) {
  const key = await crypto.subtle.importKey("raw", base32ToBytes(secretB32), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new Uint8Array(8);
  let x = step;
  for (let i = 7; i >= 0; i--) {
    msg[i] = x & 255;
    x = Math.floor(x / 256);
  }
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1000000).padStart(6, "0");
}
// → the matched time step, or -1. Accepts the previous / next step for clock drift.
async function verifyTotpCode(secretB32, code, nowMs = Date.now()) {
  const c = String(code || "").replace(/[\s-]/g, "").replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
  if (!/^\d{6}$/.test(c)) return -1;
  const step = Math.floor(nowMs / 30000);
  for (const s of [step, step - 1, step + 1]) {
    if (constantTimeEqual(await totpAt(secretB32, s), c)) return s;
  }
  return -1;
}
async function handleTotpVerify(request, env, admin) {
  const secretB32 = adminTotpSecret(env);
  if (!secretB32) return J({ ok: true, totp: false });
  if (admIpLimited(request, `totp:${admin.id}`, 5)) return jsonErr("تلاش زیاد بود؛ یک دقیقه بعد دوباره کد را بزنید.", 429);
  const failKey = `adm_totp_fail:${admin.id}`;
  let fails = [];
  try {
    fails = JSON.parse((await kvGet(env, failKey)) || "[]").filter((t) => Date.now() - t < 900_000);
  } catch {}
  if (fails.length >= 8) return jsonErr("تلاش‌های ناموفق زیاد بود؛ ۱۵ دقیقه بعد دوباره امتحان کنید.", 429);
  const parsed = await readJsonBounded(request, 1024);
  if (!parsed.ok) return jsonErr(parsed.error, parsed.status);
  const step = await verifyTotpCode(secretB32, parsed.data?.code);
  const usedKey = `adm_totp_used:${admin.id}:${step}`;
  if (step < 0 || (await kvGet(env, usedKey).catch(() => null))) {
    fails.push(Date.now());
    await kvSet(env, failKey, JSON.stringify(fails)).catch(() => {});
    await writeAudit(env, admin.label, "admin_totp_fail", admin.id, {}).catch(() => {});
    return jsonErr("کد تأیید درست نیست یا قبلاً استفاده شده.", 401);
  }
  await kvSet(env, usedKey, "1").catch(() => {}); // a code is good for one sign-in only
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = Math.min(Number(admin.exp) || nowSec + SESSION_TTL_SEC, nowSec + SESSION_TTL_SEC);
  const sessionToken = await signToken(env.ADMIN_SESSION_SECRET, { k: "admin_sess", u: admin.id, e: exp, m: 1 });
  await writeAudit(env, admin.label, "admin_totp_ok", admin.id, {}).catch(() => {});
  return new Response(JSON.stringify({ ok: true, session_token: sessionToken, expires_in: exp - nowSec }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Set-Cookie": buildAdminCookie(sessionToken, Math.max(60, exp - nowSec)) },
  });
}

const UNAUTH_HTML = `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>میز مدیریت کاسپیر</title><style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F5F5F7;color:#1D1D1F;font:15px/1.8 system-ui,-apple-system,Tahoma,sans-serif;padding:24px;text-align:center}.c{max-width:420px;background:#FFFFFF;border:1px solid rgba(0,0,0,.08);border-radius:22px;padding:24px;box-shadow:0 16px 36px -14px rgba(0,0,0,.10)}p{margin:0;color:#6E6E73}code{color:#0071E3;font-weight:700}@media(prefers-color-scheme:dark){body{background:#0A0B0E;color:#F5F5F7}.c{background:#16181D;border-color:rgba(255,255,255,.10)}p{color:#9A9CA6}code{color:#2997FF}}</style><body><div class="c"><h1 style="margin:0 0 8px;font-size:18px">میز مدیریت کاسپیر</h1><p>برای ورود امن، در ربات تلگرام دستور <code>/panel</code> را بفرستید و از دکمه پنل یا لینک امن وارد شوید.</p></div></body></html>`;

const HTML = String.raw`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#F5F5F7">
<title>کاسپیر · میز گزینش و مدیریت</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700;800&display=swap">
<script src="https://telegram.org/js/telegram-web-app.js" defer></script>
<style>
:root{
  --bg:#F5F5F7;--s1:#FFFFFF;--s2:#E8E8ED;--glass:rgba(255,255,255,.80);--ln:rgba(29,29,31,.09);--ln2:rgba(29,29,31,.16);
  --tx:#1D1D1F;--tx2:#515154;--mu:#6E6E73;--acc:#0071E3;--acc-tint:rgba(0,113,227,.10);--acc-border:rgba(0,113,227,.28);
  --ok:#248A3D;--ok-bg:rgba(36,138,61,.11);--ok-border:rgba(36,138,61,.30);
  --bad:#D70015;--bad-bg:rgba(215,0,21,.10);--bad-border:rgba(215,0,21,.30);
  --warn:#B25000;--warn-bg:rgba(178,80,0,.10);--warn-border:rgba(178,80,0,.28);
  --field:#F5F5F7;--dock:rgba(255,255,255,.86);
  --shadow:0 12px 32px -14px rgba(0,0,0,.10), 0 2px 6px rgba(0,0,0,.04);
  --ease:cubic-bezier(0.22,1,0.36,1);--spring:cubic-bezier(0.34,1.56,0.64,1);color-scheme:light;
}
html.dark{
  --bg:#0A0B0E;--s1:#16181D;--s2:#1E2027;--glass:rgba(22,24,29,.78);--ln:rgba(245,245,247,.10);--ln2:rgba(245,245,247,.18);
  --tx:#F5F5F7;--tx2:#C2C4CC;--mu:#9A9CA6;--acc:#2997FF;--acc-tint:rgba(41,151,255,.15);--acc-border:rgba(41,151,255,.34);
  --ok:#30D158;--ok-bg:rgba(48,209,88,.14);--ok-border:rgba(48,209,88,.34);
  --bad:#FF453A;--bad-bg:rgba(255,69,58,.14);--bad-border:rgba(255,69,58,.32);
  --warn:#FF9F0A;--warn-bg:rgba(255,159,10,.14);--warn-border:rgba(255,159,10,.34);
  --field:#101217;--dock:rgba(22,24,29,.86);
  --shadow:0 18px 40px -16px rgba(0,0,0,.62), inset 0 1px 0 rgba(255,255,255,.07);color-scheme:dark;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#0A0B0E;--s1:#16181D;--s2:#1E2027;--glass:rgba(22,24,29,.78);--ln:rgba(245,245,247,.10);--ln2:rgba(245,245,247,.18);
    --tx:#F5F5F7;--tx2:#C2C4CC;--mu:#9A9CA6;--acc:#2997FF;--acc-tint:rgba(41,151,255,.15);--acc-border:rgba(41,151,255,.34);
    --ok:#30D158;--ok-bg:rgba(48,209,88,.14);--ok-border:rgba(48,209,88,.34);
    --bad:#FF453A;--bad-bg:rgba(255,69,58,.14);--bad-border:rgba(255,69,58,.32);
    --warn:#FF9F0A;--warn-bg:rgba(255,159,10,.14);--warn-border:rgba(255,159,10,.34);
    --field:#101217;--dock:rgba(22,24,29,.86);
    --shadow:0 18px 40px -16px rgba(0,0,0,.62), inset 0 1px 0 rgba(255,255,255,.07);color-scheme:dark;
  }
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;overflow-x:hidden;background:radial-gradient(70% 40% at 50% -10%,var(--acc-tint),transparent 62%),var(--bg);color:var(--tx)}
body{font:14.5px/1.75 "Vazirmatn",-apple-system,BlinkMacSystemFont,"SF Pro Text",Tahoma,sans-serif;padding-bottom:calc(96px + env(safe-area-inset-bottom));min-height:100vh;-webkit-font-smoothing:antialiased}
.top{position:sticky;top:0;z-index:8;display:flex;align-items:center;gap:8px;padding:max(10px,env(safe-area-inset-top)) 14px 10px;background:var(--dock);backdrop-filter:blur(22px) saturate(165%);-webkit-backdrop-filter:blur(22px) saturate(165%);border-bottom:1px solid var(--ln)}
.wm{font-weight:800;font-size:15px;color:var(--tx);display:inline-flex;align-items:center;gap:7px;flex-shrink:0}
/* the official Caspier mark */
.cs-logo{display:block;color:var(--cs-logo-ink,#0B0B0C);overflow:visible;flex:none}
.cs-logo .cs-logo-eye{fill:var(--cs-logo-paper,#F6F6F6)}
html.dark{--cs-logo-ink:#F6F6F6;--cs-logo-paper:#0B0B0C}
.wm .cs-logo{width:20px;height:20px}
.top .sub{color:var(--mu);font-size:12px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.top a,.top button.ghost{color:var(--tx);font-size:12px;text-decoration:none;border:1px solid var(--ln);background:var(--s2);border-radius:999px;padding:4px 13px;min-height:36px;display:inline-flex;align-items:center;font-weight:600;flex-shrink:0}
main{max-width:1020px;margin:0 auto;padding:12px 12px 28px}
section.v[hidden]{display:none}
h2{font-size:15.5px;font-weight:700;margin:0 0 8px;letter-spacing:-.01em;color:var(--tx)}
h3{font-size:13px;margin:12px 0 6px;color:var(--mu);font-weight:600}
.card,.dossier,.stat{background:var(--glass);backdrop-filter:blur(22px) saturate(165%);-webkit-backdrop-filter:blur(22px) saturate(165%);border:1px solid var(--ln);border-radius:22px;padding:14px;margin-bottom:12px;box-shadow:var(--shadow)}
.mu{color:var(--mu);font-size:12.5px}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ctrl-grid{display:grid;grid-template-columns:1fr;gap:10px;border-top:1px solid var(--ln);padding-top:12px;margin-top:10px}
.ctrl-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.ctrl-field label{font-size:12px;color:var(--mu);font-weight:600}
.chips-scroll{display:flex;gap:7px;flex-wrap:wrap;align-items:center}
.grid4{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:12px}
.stat{padding:14px;margin-bottom:0}
.stat b{display:block;font-size:24px;line-height:1.2;font-variant-numeric:tabular-nums;color:var(--tx);letter-spacing:-.02em}
.stat span{color:var(--mu);font-size:12px}
button,input,select,textarea{font:inherit;color:var(--tx)}
button{min-height:42px;background:var(--s2);border:1px solid var(--ln);border-radius:999px;padding:7px 14px;cursor:pointer;font-weight:600;font-size:13px;transition:transform .28s var(--spring),border-color .18s,opacity .18s}
button:active:not(:disabled){transform:scale(.965)}
button.p{background:var(--acc);color:#FFFFFF;border:0;font-weight:700;box-shadow:0 8px 18px -8px rgba(0,113,227,.45)}
button.ok{background:var(--ok-bg);border:1px solid var(--ok-border);color:var(--ok);font-weight:700}
button.d{border:1px solid var(--bad-border);color:var(--bad);background:var(--bad-bg)}
button:disabled{opacity:.45;cursor:default}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
input,select,textarea{width:100%;background:var(--field);border:1px solid var(--ln2);border-radius:16px;padding:10px 13px;transition:border-color .2s,box-shadow .2s}
input:focus,select:focus,textarea:focus{border-color:var(--acc);box-shadow:0 0 0 3px var(--acc-tint)}
textarea{min-height:105px;resize:vertical}
.chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ln);border-radius:999px;padding:5px 13px;cursor:pointer;background:var(--s1);min-height:38px;user-select:none;font-size:12.5px;color:var(--tx2)}
.chip[aria-pressed=true],.chip.on{background:var(--acc-tint);border-color:var(--acc-border);color:var(--acc);font-weight:700}
.chip input{width:auto;accent-color:var(--acc)}
.badge{display:inline-block;border:1px solid var(--ln);border-radius:999px;padding:2px 9px;font-size:11px;color:var(--mu);background:var(--s2);margin:1px 0}
.badge.admitted,.badge.verified{border-color:var(--ok-border);color:var(--ok);background:var(--ok-bg)}
.badge.ready_for_admin,.badge.invited_scr{border-color:var(--acc-border);color:var(--acc);background:var(--acc-tint)}
.badge.needs_evidence{border-color:var(--warn-border);color:var(--warn);background:var(--warn-bg)}
.badge.rejected,.badge.declined{border-color:var(--bad-border);color:var(--bad);background:var(--bad-bg)}
.bar{height:4px;border-radius:999px;background:var(--ln);overflow:hidden}
.bar i{display:block;height:100%;background:var(--acc);border-radius:999px;transition:width .5s var(--ease)}
.dossier-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid var(--ln)}
.score-pill{display:flex;gap:10px;justify-content:space-between;width:100%;background:var(--field);border:1px solid var(--ln);border-radius:14px;padding:6px 12px;font-size:12px}
.score-pill b{color:var(--acc)}
.qa-grid{display:grid;grid-template-columns:1fr;gap:10px;margin:12px 0}
.qa-item{border-inline-start:2.5px solid var(--acc);padding:2px 11px 2px 0}
.qa-item label{display:block;font-size:11.5px;color:var(--acc);font-weight:700;margin-bottom:2px}
.qa-item p{margin:0;font-size:13px;white-space:pre-wrap;word-break:break-word;color:var(--tx)}
.acts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:12px}
.acts button{min-height:42px;padding:7px 10px;font-size:12.5px;white-space:normal;line-height:1.35}
.acts button.span2{grid-column:1/-1}
.hrow{display:flex;gap:10px;padding:9px 0;border-bottom:1px solid var(--ln);align-items:flex-start}
.hrow:last-child{border:0}
.hi{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-size:12px;flex:none;margin-top:2px;font-weight:700}
.hi.ok{background:var(--ok-bg);color:var(--ok)}.hi.no{background:var(--bad-bg);color:var(--bad)}
.hrow p{margin:0;font-size:12.5px;color:var(--mu)}
.fun{display:grid;grid-template-columns:96px 1fr 40px;gap:8px;align-items:center;margin:7px 0;font-size:12.5px}
.spark{display:flex;align-items:flex-end;gap:4px;height:66px;margin-top:8px}.spark i{flex:1;background:var(--acc);border-radius:4px 4px 0 0;min-height:3px;opacity:.85}
.u{display:grid;grid-template-columns:1fr;gap:8px;padding:14px;border:1px solid var(--ln);border-radius:20px;margin-bottom:10px;background:var(--glass);box-shadow:var(--shadow)}
.u .ua{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.u .ua button{min-height:40px;font-size:12px;padding:5px 10px}.u .ua button.span2{grid-column:1/-1}
.bc{padding:14px;border:1px solid var(--ln);border-radius:20px;margin-bottom:10px;background:var(--glass)}.bc .ba{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.bc .ba button{min-height:38px;font-size:12.5px;padding:5px 12px}
.thumb{max-width:120px;max-height:120px;border-radius:16px;border:1px solid var(--ln);display:block;margin-top:8px}
.tabs{position:fixed;left:50%;bottom:max(10px,env(safe-area-inset-bottom));transform:translateX(-50%);width:calc(100% - 18px);max-width:480px;z-index:9;display:grid;grid-template-columns:repeat(5,1fr);gap:2px;padding:5px;border-radius:999px;background:var(--dock);backdrop-filter:blur(26px) saturate(180%);-webkit-backdrop-filter:blur(26px) saturate(180%);border:1px solid var(--ln);box-shadow:var(--shadow)}
.tabs button{border:0;background:transparent;border-radius:999px;min-height:52px;color:var(--mu);font-size:10.5px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;padding:4px 2px;transition:background .25s var(--ease),color .2s}
.tabs button svg{width:18px;height:18px;stroke:currentColor;stroke-width:1.9;fill:none;stroke-linecap:round;stroke-linejoin:round;flex:none}
.tabs button[aria-current=true]{background:var(--acc-tint);color:var(--acc);font-weight:700}
.modal-bg{position:fixed;inset:0;z-index:30;background:rgba(0,0,0,.46);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);display:grid;place-items:center;padding:16px}
.modal-bg[hidden]{display:none}
.modal-box{width:100%;max-width:460px;background:var(--s1);border:1px solid var(--ln);border-radius:26px;padding:18px;max-height:86vh;overflow-y:auto;display:flex;flex-direction:column;gap:10px;box-shadow:var(--shadow)}
.chat-list{max-height:260px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:6px 0}
.chat-msg{padding:10px 13px;border-radius:18px;font-size:13px;max-width:88%;word-break:break-word;white-space:pre-wrap;line-height:1.7}
.chat-msg.admin{align-self:flex-start;background:var(--acc-tint);border:1px solid var(--acc-border);border-bottom-right-radius:6px}
.chat-msg.member{align-self:flex-end;background:var(--s2);border:1px solid var(--ln);border-bottom-left-radius:6px}
.chat-msg small{display:block;font-size:10.5px;color:var(--mu);margin-top:3px}
#toast{position:fixed;left:50%;bottom:calc(88px + env(safe-area-inset-bottom));transform:translateX(-50%);background:var(--tx);color:var(--bg);border-radius:999px;padding:9px 18px;font-weight:700;z-index:40;max-width:92vw;text-align:center;font-size:13px;box-shadow:0 12px 30px rgba(0,0,0,.28)}
#toast.bad{background:var(--bad);color:#fff}
#toast[hidden]{display:none}
#auth-gate{position:fixed;inset:0;z-index:35;background:var(--bg);display:grid;place-items:center;padding:18px;text-align:center}
#auth-gate[hidden]{display:none}
details{margin:8px 0}summary{cursor:pointer;color:var(--mu)}
@media(max-width:899px){input,select,textarea{font-size:16px}}
@media(max-width:720px){
 .chips-scroll{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;padding-bottom:4px;scrollbar-width:none}
 .chips-scroll::-webkit-scrollbar{display:none}
 .chips-scroll .chip{flex:none;white-space:nowrap}
 .modal-bg{align-items:end;justify-items:stretch;padding:0}
 .modal-box{max-width:none;border-radius:26px 26px 0 0;max-height:88dvh;padding:14px 16px calc(16px + env(safe-area-inset-bottom))}
 .modal-box::before{content:"";display:block;width:36px;height:4px;border-radius:999px;background:var(--ln2);margin:0 auto 4px;flex:none}
}
@media(min-width:900px){
 main{padding:18px 16px 34px}
 .card,.dossier,.stat{border-radius:24px;padding:18px;margin-bottom:14px}
 body{padding:0 0 34px 0}
 .tabs{position:sticky;top:57px;left:auto;bottom:auto;transform:none;width:auto;max-width:none;border-radius:0;grid-template-columns:repeat(5,auto);justify-content:center;gap:6px;border:0;border-bottom:1px solid var(--ln);background:var(--dock);padding:8px;box-shadow:none}
 .tabs button{min-height:40px;flex-direction:row;gap:7px;padding:0 15px;border-radius:999px;font-size:13px}
 .ctrl-grid{grid-template-columns:1fr 1fr auto;align-items:end}
 .score-pill{width:auto;border-radius:999px;padding:4px 12px}
 .acts{display:flex;flex-wrap:wrap}
 .grid4{grid-template-columns:repeat(4,1fr)}
 .qa-grid{grid-template-columns:repeat(3,1fr)}
 #toast{bottom:24px}
 .u{grid-template-columns:1.2fr 1fr auto}
 .u .ua{display:flex;flex-wrap:wrap;grid-column:auto}
}
</style>
</head>
<body>
<div id="auth-gate" hidden>
 <div class="card" style="max-width:440px;width:100%">
  <div class="wm" style="margin-bottom:8px;justify-content:center"><i></i>کاسپیر</div>
  <h2 id="ag-title">احراز هویت میز مدیریت</h2>
  <p id="ag-msg" class="mu">در حال بررسی نشست مدیریتی تلگرام...</p>
  <button id="ag-retry" class="p" style="margin-top:10px;width:100%" hidden>تلاش دوباره با تلگرام</button>
  <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--ln);text-align:right">
   <label for="ag-token" class="mu" style="display:block;margin-bottom:6px">ورود دستی با لینک /panel یا توکن یک‌بارمصرف:</label>
   <input id="ag-token" dir="ltr" class="mono" placeholder="https://.../login?t=... یا توکن">
   <button id="ag-token-btn" style="margin-top:8px;width:100%">ورود با لینک یا توکن</button>
  </div>
  <div id="ag-totp" hidden style="margin-top:14px;padding-top:12px;border-top:1px solid var(--ln);text-align:right">
   <label for="ag-totp-code" class="mu" style="display:block;margin-bottom:6px">کد ۶ رقمی برنامهٔ احراز هویت (تأیید دومرحله‌ای):</label>
   <input id="ag-totp-code" dir="ltr" class="mono" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="123456">
   <button id="ag-totp-btn" class="p" style="margin-top:8px;width:100%">تأیید کد</button>
  </div>
 </div>
</div>

<header class="top"><span class="wm"><svg class="cs-logo" viewBox="215 243 482 467" aria-hidden="true" focusable="false"><rect x="215" y="243" width="482" height="467" rx="92" fill="currentColor"/><path class="cs-logo-eye" fill="#f6f6f6" d="M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z"/><path class="cs-logo-eye" fill="#f6f6f6" d="M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z"/></svg>کاسپیر</span><span class="sub">میز گزینش و مدیریت</span><a href="/logout">خروج</a></header>
<nav class="tabs" aria-label="بخش‌ها">
 <button data-t="curation"><svg viewBox="0 0 24 24"><path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg><span>گزینش</span></button>
 <button data-t="users"><svg viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg><span>اعضا</span></button>
 <button data-t="msg"><svg viewBox="0 0 24 24"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg><span>همگانی</span></button>
 <button data-t="health"><svg viewBox="0 0 24 24"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg><span>صف و سلامت</span></button>
 <button data-t="set"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/></svg><span>تنظیمات</span></button>
</nav>

<main>
<section class="v" id="v-curation">
 <div class="card">
  <div class="row" style="justify-content:space-between;align-items:flex-end">
   <div style="flex:1 1 200px">
    <h2 style="margin:0">سهمیه پذیرش روزانه (۰ تا ۳ نفر)</h2>
    <div class="mu" id="cur-quota-sub">در حال دریافت وضعیت سهمیه امروز...</div>
   </div>
   <div style="min-width:112px">
    <label for="cur-cap" class="mu" style="display:block;font-size:11.5px;margin-bottom:3px">سقف روزانه</label>
    <select id="cur-cap">
     <option value="0">۰ نفر</option>
     <option value="1">۱ نفر</option>
     <option value="2">۲ نفر</option>
     <option value="3">۳ نفر</option>
    </select>
   </div>
  </div>
  <div class="bar" style="margin:10px 0 4px"><i id="cur-quota-bar" style="width:0%"></i></div>
  <div class="ctrl-grid">
   <div class="ctrl-field">
    <label for="intake-phase">مرحله پرسش‌نامه</label>
    <select id="intake-phase">
     <option value="verify_only">فقط تایید هویت و امضای قوانین (پرسش‌نامه بسته)</option>
     <option value="screening_open">گشایش پرسش‌نامه برای همه</option>
    </select>
   </div>
   <div class="ctrl-field">
    <label for="rel-mode">انتشار نسخه اصلی</label>
    <select id="rel-mode">
     <option value="pre_launch_curated">پیش‌انتشار گزینشی (باز فقط با اجازه ادمین)</option>
     <option value="open_to_admitted">گشایش عمومی برای پذیرفته‌شدگان</option>
    </select>
   </div>
   <button id="btn-selftest" class="p">شروع تست کامل با حساب خودم</button>
  </div>
 </div>

 <div class="card">
  <div class="row" style="margin-bottom:8px">
   <input id="cq" type="search" placeholder="جستجوی نام، نام‌کاربری یا شناسه تلگرام" style="flex:1 1 200px">
   <button id="cref" style="flex:none">بروزرسانی</button>
  </div>
  <div class="chips-scroll" id="cfilters"></div>
 </div>
 <div id="clist"></div>
</section>

<section class="v" id="v-users" hidden>
 <div class="card">
  <input id="uq" type="search" placeholder="جستجو: نام، یوزرنیم یا شناسه تلگرام" aria-label="جستجو">
  <div class="chips-scroll" style="margin-top:8px" id="uf"></div>
  <div class="row" style="margin-top:8px"><button id="ux" style="width:100%">دریافت فایل CSV</button></div>
 </div>
 <div id="ul"></div>
 <div class="row" style="justify-content:space-between"><button id="un">بعدی</button><span class="mu" id="ui"></span><button id="up">قبلی</button></div>
</section>

<section class="v" id="v-msg" hidden>
 <div class="card">
  <h2>ارسال پیام همگانی</h2>
  <select id="tpl" aria-label="قالب آماده"></select>
  <textarea id="bt" placeholder="متن پیام؛ برای درج نام کاربر بنویسید {name}" style="margin-top:8px"></textarea>
  <div class="row" style="margin-top:6px"><span class="mu" id="cnt"></span><button id="nm" style="min-height:32px;padding:2px 10px;font-size:12.5px">درج {name}</button></div>
  <h3>تصویر ضمیمه (اختیاری)</h3>
  <input id="ph" type="file" accept="image/jpeg,image/png,image/webp"><img id="pv" class="thumb" alt="" hidden>
  <details><summary>دکمه لینک‌دار (اختیاری)</summary><div class="row" style="margin-top:8px"><input id="btn" placeholder="متن دکمه" style="flex:1 1 140px"><input id="url" dir="ltr" placeholder="https://..." style="flex:2 1 200px"></div></details>
  <h3>مخاطبان هدف</h3>
  <div class="row" id="aud"></div>
  <div class="mu" id="audn" style="margin-top:6px"></div>
  <details><summary>فیلتر زمانی و زمان‌بندی (اختیاری)</summary>
   <div class="row" style="margin-top:8px"><label class="mu">ثبت‌نام از <input id="ja" type="date"></label><label class="mu">تا <input id="jb" type="date"></label></div>
   <label class="mu" style="display:block;margin-top:8px">ارسال در زمان مشخص <input id="sch" type="datetime-local"></label>
   <label class="chip" style="margin-top:8px"><input id="html" type="checkbox"> قالب‌بندی HTML</label>
   <div class="row" style="margin-top:8px"><input id="trl" dir="ltr" maxlength="2" placeholder="زبان (en)" style="flex:0 0 110px"><input id="trt" placeholder="متن جایگزین برای کاربران این زبان" style="flex:1 1 200px"></div>
  </details>
  <div class="row" style="margin-top:12px"><button id="tst">ارسال آزمایشی به من</button><button id="snd" class="p">ارسال نهایی</button></div>
  <p class="mu" id="mmsg" style="margin:8px 0 0"></p>
 </div>
 <h2>گزارش ارسال‌ها</h2>
 <div id="bl"></div>
</section>

<section class="v" id="v-health" hidden>
 <div class="card">
  <div class="row"><h2 style="margin:0;flex:1">سلامت سرویس و همگام‌سازی</h2><span class="mu" id="hc"></span></div>
  <div class="bar" style="margin:10px 0"><i id="hp" style="width:0%"></i></div>
  <div id="hl"></div>
  <div class="row" style="margin-top:10px"><button id="hb">بررسی دوباره</button></div>
 </div>

 <div class="grid4">
  <div class="stat"><b id="s1">–</b><span>کل حساب‌ها</span></div>
  <div class="stat"><b id="s2">–</b><span>احراز شده</span></div>
  <div class="stat"><b id="s3">–</b><span>احراز در ۱۴ روز اخیر</span></div>
  <div class="stat"><b id="s4">–</b><span>ورودی با دعوت</span></div>
 </div>
 <div class="card"><h2>روند احراز و پذیرش</h2><div id="fun"></div><h3>۱۴ روز گذشته</h3><div class="spark" id="sp"></div><p class="mu" id="infra-stats"></p></div>

 <div class="card">
  <div class="row" style="justify-content:space-between">
   <h2 style="margin:0">صف تضمین ارسال پیام</h2>
   <div class="row">
    <button id="ob-ref">تازه‌سازی</button>
    <button id="ob-flush" class="p">ارسال فوری صف و همگام‌سازی</button>
   </div>
  </div>
  <div class="mu" id="ob-meta" style="margin:8px 0"></div>
  <div id="ob-list"></div>
 </div>
</section>

<section class="v" id="v-set" hidden>
 <div class="card" id="mt-card">
  <h2>حالت به‌روزرسانی 🛠</h2>
  <p class="mu" style="margin:0 0 10px">وقتی روشنه، فقط مدیرها ربات و پلتفرم رو می‌بینن و بقیه پیام «کاسپیر داره به‌روز می‌شه» می‌گیرن. خودش بعد از مدت انتخابی خاموش می‌شه؛ موقع انتشار نسخهٔ تازه هم خودکار روشن و بعد خاموش می‌شه.</p>
  <div class="mu" id="mt-st">در حال بررسی…</div>
  <div class="row" style="margin-top:10px"><button id="mt-on" class="p">روشن کردن (۳۰ دقیقه)</button><button id="mt-off">خاموش کردن</button></div>
 </div>

 <div class="card">
  <h2>اتصال ربات به تلگرام</h2>
  <p class="mu" style="margin:0 0 10px">حالت عادی و سریع ربات «وب‌هوک» است. «همگام‌سازی فوری» پیام‌های جامونده رو یک بار می‌خونه و ربات رو در همون حالت سریع نگه می‌داره.</p>
  <div class="mu" id="bs"></div>
  <div id="bpw" hidden style="margin-top:10px;padding:10px 12px;border-radius:12px;border:1px solid #e5484d;background:rgba(229,72,77,.12);color:#e5484d"><b>⚠️ ربات در حالت کُند (بدون وب‌هوک) است.</b><div id="bpwt" style="margin:4px 0 8px"></div><button id="bfast" class="p">برگردوندن به حالت سریع (وب‌هوک)</button></div>
  <div class="row" style="margin-top:10px"><button id="b1" class="p">همگام‌سازی فوری</button><button id="b2">ثبت وب‌هوک (پیشرفته)</button><button id="bemg">حالت اضطراری بدون وب‌هوک</button></div>
 </div>

 <div class="card">
  <h2>کانال رسمی و بررسی خودکار عضویت</h2>
  <p class="mu" style="margin:0 0 10px">شناسه یا نشانی کانال رسمی (پیش‌فرض: @CaspierChannel). ربات باید در کانال دسترسی ادمین داشته باشد.</p>
  <div class="row"><input id="rch" class="mono" dir="ltr" placeholder="@CaspierChannel" style="flex:1 1 200px"><button id="rchs">ذخیره</button><button id="rcht" class="p">آزمایش اتصال کانال</button></div>
  <p class="mu" id="rchm" style="margin:8px 0 0"></p>
 </div>

 <div class="card">
  <h2>کپچای عضویت کانال «من ربات نیستم ✅»</h2>
  <p class="mu" style="margin:0 0 10px">وقتی کسی با لینک «درخواست عضویت» می‌خواد عضو کانال بشه، ربات براش یه مینی‌اپ کوچیک می‌فرسته. اگه نشون بده ربات نیست، درخواستش خودکار تأیید می‌شه. ربات باید تو کانال مدیر باشه و اجازه‌ی «دعوت کاربران» داشته باشه.</p>
  <div class="row" style="margin-bottom:8px"><label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="cpen"> کپچا روشن باشه</label>
   <select id="cpfa"><option value="decline">شکست یا تموم شدن وقت: رد خودکار</option><option value="keep">شکست یا تموم شدن وقت: بمونه برای تصمیم دستی</option></select>
   <select id="cpwo"><option value="approve">وقتی کپچا خاموشه: تأیید خودکار</option><option value="manual">وقتی کپچا خاموشه: تأیید دستی</option></select></div>
  <div class="row"><input id="cpch" class="mono" dir="ltr" placeholder="@CaspierChannel" style="flex:1 1 220px"><button id="cps" class="p">ذخیره</button><button id="cpl">ساخت لینک عضویت با کپچا</button></div>
  <p class="mu" style="margin:6px 0 0">خالی بذاری یعنی همه‌ی کانال‌هایی که ربات توشون مدیره.</p>
  <p class="mu" id="cpm" style="margin:8px 0 0"></p>
  <div class="mu" id="cpst" style="margin-top:6px"></div>
 </div>

 <div class="card">
  <h2>اپلیکیشن اندروید <span class="badge needs_evidence">به‌زودی</span></h2>
  <p class="mu" style="margin:0 0 10px">اپلیکیشن هنوز آماده نیست؛ به‌زودی. دکمه‌ها و دستور دریافت اپ در ربات و مینی‌اپ فعلاً خاموش است و به کاربر پیام «اپلیکیشن هنوز آماده نیست؛ به‌زودی.» نشان داده می‌شود.</p>
  <div class="row" style="margin-bottom:8px"><input id="ghrepo" class="mono" dir="ltr" placeholder="owner/repo" style="flex:1 1 200px" disabled><button id="ghfill" disabled>به‌زودی</button></div>
  <div class="row"><input id="appu" class="mono" dir="ltr" placeholder="به‌زودی" style="flex:1 1 240px" disabled><button id="appus" class="p" disabled>به‌زودی</button></div>
 </div>

 <div class="card">
  <h2>پیکربندی شناسنامه ربات در تلگرام</h2>
  <p class="mu" style="margin:0 0 10px">ثبت دکمه منو، فهرست دستورات و متن معرفی ربات بدون عبارات موقت.</p>
  <div class="row"><button id="b3">تنظیم دکمه منو و دستورات</button><button id="b4">تنظیم متن معرفی ربات</button></div>
 </div>

 <div class="card">
  <h2>حساب تلگرام ادمین</h2>
  <p class="mu" style="margin:0 0 10px">شناسه عددی شما برای دریافت اعلان پرونده‌های جدید، ارسال آزمایشی و پیام‌های رله مستقیم.</p>
  <div class="row"><input id="ac" class="mono" inputmode="numeric" placeholder="شناسه عددی تلگرام" dir="ltr" style="flex:1 1 180px"><button id="acs">ذخیره</button><button id="act" class="p">آزمایش اتصال</button></div>
 </div>

 <div class="card"><h2>گزارش عملیات مدیریت</h2><div id="au" class="mu"></div></div>
</section>
</main>

<div class="modal-bg" id="modal" hidden>
 <div class="modal-box">
  <div class="row" style="justify-content:space-between">
   <h2 id="m-title" style="margin:0"></h2>
   <button id="m-close" style="min-height:32px;padding:2px 10px">بستن</button>
  </div>
  <div id="m-desc" class="mu"></div>
  <div id="m-chat" class="chat-list" hidden></div>
  <input id="m-input" hidden>
  <textarea id="m-text" hidden placeholder="متن خود را بنویسید..."></textarea>
  <div class="row" style="justify-content:flex-end;margin-top:4px">
   <button id="m-cancel">انصراف</button>
   <button id="m-ok" class="p">تایید</button>
  </div>
 </div>
</div>

<div id="toast" hidden></div>
<script>
var $=function(s){return document.querySelector(s)},$$=function(s){return [].slice.call(document.querySelectorAll(s))};
var fa=function(n){return Number(n||0).toLocaleString("fa-IR")};
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
var NL=String.fromCharCode(10);
/* Bearers strictly in JS memory; regular browsers rely on HttpOnly cookie */
var authToken="";
var rawTgInit="";
function extractTgDataSync(){
 try{
  var h=new URLSearchParams((location.hash||"").replace(/^#/,"")).get("tgWebAppData");
  if(h){rawTgInit=h;try{sessionStorage.setItem("casper_adm_tgd",h)}catch(e){}return h}
  var s=new URLSearchParams(location.search||"").get("tgWebAppData");
  if(s){rawTgInit=s;try{sessionStorage.setItem("casper_adm_tgd",s)}catch(e){}return s}
  if(window.Telegram&&window.Telegram.WebApp&&window.Telegram.WebApp.initData){
   rawTgInit=window.Telegram.WebApp.initData;
   try{sessionStorage.setItem("casper_adm_tgd",rawTgInit)}catch(e){}
   return rawTgInit;
  }
  return rawTgInit||sessionStorage.getItem("casper_adm_tgd")||"";
 }catch(e){return rawTgInit||""}
}
extractTgDataSync();
function b64uStr(str){
 try{
  var bytes=new TextEncoder().encode(String(str||""));
  var bin="",i;
  for(i=0;i<bytes.length;i++)bin+=String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
 }catch(e){return ""}
}

function syncTheme(){
 var tg=window.Telegram&&window.Telegram.WebApp;
 var tgDark=tg&&tg.colorScheme==="dark";
 var sysDark=matchMedia("(prefers-color-scheme: dark)").matches;
 var dark=Boolean(tgDark||sysDark);
 document.documentElement.classList.toggle("dark",dark);
 var bgCol=dark?"#0A0B0E":"#F5F5F7";
 var mc=document.querySelector("meta[name=theme-color]");
 if(mc)mc.setAttribute("content",bgCol);
 try{if(tg){tg.setHeaderColor(bgCol);tg.setBackgroundColor(bgCol)}}catch(e){}
}
syncTheme();
try{matchMedia("(prefers-color-scheme: dark)").addEventListener("change",syncTheme)}catch(e){}

function authHeaders(base){
 var h={};
 for(var k in (base||{}))h[k]=base[k];
 h["X-Caspier-Admin"]="1";
 if(authToken)h["Authorization"]="Bearer "+authToken;
 return h;
}

function showAuthGate(title,msg){
 $("#ag-title").textContent=title||"نشست مدیریتی فعال نیست";
 $("#ag-msg").textContent=msg||"در ربات تلگرام دستور /panel را ارسال کنید و لینک یا دکمه ورود را بزنید.";
 $("#ag-retry").hidden=false;
 $("#auth-gate").hidden=false;
}

function tryTelegramLogin(){
 var tg=window.Telegram&&window.Telegram.WebApp;
 var init=(tg&&tg.initData)||extractTgDataSync();
 if(!init)return Promise.resolve(false);
 try{if(tg){tg.ready();tg.expand();syncTheme()}}catch(e){}
 var hdrs={"Content-Type":"application/json","X-Caspier-Admin":"1"};
 var b64=b64uStr(init);
 if(b64)hdrs["X-Tg-InitData-B64"]=b64;
 return fetch("/api/auth/telegram",{
  method:"POST",
  headers:hdrs,
  body:JSON.stringify({initData:init})
 }).then(function(r){
  return r.json().catch(function(){return{}}).then(function(d){
   if(!r.ok||!d.session_token)throw new Error(d.error||"خطای احراز هویت");
   authToken=d.session_token;
   $("#auth-gate").hidden=true;
   return true;
  });
 }).catch(function(e){
  showAuthGate("دسترسی مدیریتی احراز نشد",e.message||"در ربات تلگرام دستور /panel را بفرستید و از دکمه یا لینک ورود استفاده کنید.");
  return false;
 });
}

function loginWithManualToken(raw){
 var val=(raw||"").trim();
 if(!val){toast("لینک یا توکن ورود را وارد کنید.",true);return Promise.resolve(false)}
 return fetch("/api/auth/token",{
  method:"POST",
  headers:{"Content-Type":"application/json","X-Caspier-Admin":"1"},
  body:JSON.stringify({token:val})
 }).then(function(r){
  return r.json().catch(function(){return{}}).then(function(d){
   if(!r.ok||!d.session_token)throw new Error(d.error||"توکن نامعتبر یا منقضی شده است");
   authToken=d.session_token;
   $("#ag-token").value="";
   $("#auth-gate").hidden=true;
   toast("نشست مدیریتی فعال شد ✓");
   return true;
  });
 }).catch(function(e){fail(e);return false});
}

var totpWait=null;
function askTotp(){
 if(totpWait)return totpWait.p;
 var w={};w.p=new Promise(function(res){w.res=res});totpWait=w;
 $("#ag-title").textContent="تأیید دومرحله‌ای";
 $("#ag-msg").textContent="برای ادامه، کد ۶ رقمی برنامهٔ احراز هویت را وارد کنید.";
 $("#ag-retry").hidden=true;$("#ag-totp").hidden=false;$("#auth-gate").hidden=false;
 setTimeout(function(){try{$("#ag-totp-code").focus()}catch(e){}},50);
 return w.p;
}
function submitTotp(){
 var code=($("#ag-totp-code").value||"").trim();
 if(!code){toast("کد را وارد کنید.",true);return}
 var b=$("#ag-totp-btn");b.disabled=true;
 fetch("/api/auth/totp",{method:"POST",headers:authHeaders({"Content-Type":"application/json"}),body:JSON.stringify({code:code})}).then(function(r){
  return r.json().catch(function(){return{}}).then(function(d){
   b.disabled=false;
   if(!r.ok){toast(d.error||"کد درست نیست.",true);return}
   if(d.session_token)authToken=d.session_token;
   $("#ag-totp-code").value="";$("#ag-totp").hidden=true;$("#auth-gate").hidden=true;
   var w=totpWait;totpWait=null;if(w)w.res(true);
  });
 }).catch(function(e){b.disabled=false;fail(e)});
}

var viewCtrls={},admSwrMem={};
function nextSignal(k){
 try{if(viewCtrls[k])viewCtrls[k].abort()}catch(e){}
 if(typeof AbortController==="function"){var c=new AbortController();viewCtrls[k]=c;return c.signal}
 return undefined;
}
function admSwrSave(k,v){
 admSwrMem[k]={ts:Date.now(),data:v};
 try{localStorage.setItem("casper_adm_swr_v1_"+k,JSON.stringify({ts:Date.now(),data:v}))}catch(e){}
}
function admSwrRead(k){
 var m=admSwrMem[k];
 if(m&&Date.now()-m.ts<600000)return m.data;
 try{
  var raw=localStorage.getItem("casper_adm_swr_v1_"+k);
  if(!raw)return null;
  var p=JSON.parse(raw);
  if(!p||Date.now()-Number(p.ts||0)>600000)return null;
  admSwrMem[k]=p;
  return p.data;
 }catch(e){return null}
}
function isAbortErr(e){return Boolean(e&&(e.name==="AbortError"||String(e.message||"").indexOf("aborted")>=0))}

function api(p,o,retried){
 o=o||{};
 var headers=authHeaders(o.json!==undefined?{"Content-Type":"application/json"}:o.form?{}:o.method==="POST"?{"Content-Type":"application/json"}:{});
 var fetchOpt={method:o.method||(o.json!==undefined||o.form?"POST":"GET"),headers:headers};
 if(o.signal)fetchOpt.signal=o.signal;
 if(o.json!==undefined)fetchOpt.body=JSON.stringify(o.json);
 else if(o.form)fetchOpt.body=o.form;
 return fetch(p,fetchOpt).then(function(r){
  if(r.status===401&&!retried){
   return tryTelegramLogin().then(function(ok){
    if(ok)return api(p,o,true);
    showAuthGate("نشست مدیریتی فعال نیست","در ربات تلگرام دستور /panel را ارسال کنید و از دکمه یا لینک ورود استفاده کنید.");
    throw new Error("نشست مدیریتی معتبر نیست.");
   });
  }
  return r.json().catch(function(){return{}}).then(function(j){
   if(r.status===403&&j.totp_required&&!retried){
    return askTotp().then(function(ok){
     if(ok)return api(p,o,true);
     throw new Error(j.error||"کد تأیید دومرحله‌ای لازم است.");
    });
   }
   if(!r.ok)throw new Error(j.error||("خطا "+r.status));
   $("#auth-gate").hidden=true;
   return j;
  });
 });
}

var tt;function toast(m,bad){var t=$("#toast");t.textContent=m;t.className=bad?"bad":"";t.hidden=false;clearTimeout(tt);tt=setTimeout(function(){t.hidden=true},3800)}
function fail(e){if(isAbortErr(e))return;toast((e&&e.message)||"خطا",true)}
function fd(d){return d?new Date(d).toLocaleDateString("fa-IR"):"—"}
function fdt(d){return d?new Date(d).toLocaleString("fa-IR"):"—"}

/* ---------- in-page modal engine ---------- */
var modalCb=null;
function closeModal(){$("#modal").hidden=true;modalCb=null;$("#m-chat").hidden=true;$("#m-input").hidden=true;$("#m-text").hidden=true}
$("#m-close").onclick=closeModal;$("#m-cancel").onclick=closeModal;
$("#m-ok").onclick=function(){if(modalCb)modalCb()};
function openConfirm(title,desc,okLabel,danger,fn){
 $("#m-title").textContent=title;$("#m-desc").textContent=desc||"";
 $("#m-chat").hidden=true;$("#m-input").hidden=true;$("#m-text").hidden=true;
 $("#m-ok").textContent=okLabel||"تایید";$("#m-ok").className=danger?"d":"p";
 modalCb=function(){closeModal();fn()};
 $("#modal").hidden=false;
}
function openTextModal(title,desc,placeholder,multiline,initial,okLabel,fn){
 $("#m-title").textContent=title;$("#m-desc").textContent=desc||"";
 $("#m-chat").hidden=true;
 if(multiline){$("#m-input").hidden=true;$("#m-text").hidden=false;$("#m-text").value=initial||"";$("#m-text").placeholder=placeholder||""}
 else{$("#m-text").hidden=true;$("#m-input").hidden=false;$("#m-input").value=initial||"";$("#m-input").placeholder=placeholder||""}
 $("#m-ok").textContent=okLabel||"ارسال";$("#m-ok").className="p";
 modalCb=function(){
  var val=(multiline?$("#m-text").value:$("#m-input").value).trim();
  closeModal();fn(val);
 };
 $("#modal").hidden=false;
 setTimeout(function(){(multiline?$("#m-text"):$("#m-input")).focus()},50);
}
function notifyDelivery(res, okText){
 if(res&&res.blocked){toast(res.delivery_error||"ارسال به تلگرام مسدود است (کاربر ربات را /start نزده).",true);return}
 if(res&&res.delivered_now===false){toast(okText+" (در صف ارسال قرار گرفت)");return}
 toast(okText+" · تحویل فوری ✓");
}
function openRelayModal(userId,userName){
 $("#m-title").textContent="ارتباط مستقیم با "+(userName||userId);
 $("#m-desc").textContent="پیام‌های این بخش در رله داخلی ذخیره و هم‌زمان از طریق ربات به تلگرام کاربر ارسال می‌شود.";
 $("#m-chat").hidden=false;$("#m-input").hidden=true;$("#m-text").hidden=false;
 $("#m-text").value="";$("#m-text").placeholder="پاسخ یا پیام مستقیم را بنویسید...";
 $("#m-ok").textContent="ارسال به کاربر";$("#m-ok").className="p";
 function loadMsgs(){
  var box=$("#m-chat");box.textContent="در حال دریافت گفتگو...";
  api("/api/relay?user_id="+encodeURIComponent(userId)).then(function(d){
   box.textContent="";
   if(!d.rows||!d.rows.length){box.appendChild(el("div","mu","هنوز پیامی ردوبدل نشده است."));return}
   d.rows.forEach(function(m){
    var c=el("div","chat-msg "+(m.sender_role==="admin"?"admin":"member"));
    c.appendChild(document.createTextNode(m.body));
    c.appendChild(el("small","", (m.sender_role==="admin"?"ادمین":"کاربر")+" · "+fdt(m.created_at)));
    box.appendChild(c);
   });
   box.scrollTop=box.scrollHeight;
  }).catch(function(e){box.textContent=e.message||"خطا"});
 }
 loadMsgs();
 modalCb=function(){
  var txt=$("#m-text").value.trim();
  if(!txt){toast("متن پیام خالی است.",true);return}
  api("/api/relay/"+encodeURIComponent(userId)+"/reply",{json:{text:txt}}).then(function(res){
   $("#m-text").value="";notifyDelivery(res,"پیام ثبت شد");loadMsgs();
  }).catch(fail);
 };
 $("#modal").hidden=false;
}

var L={invited:"دعوت‌شده",awaiting_contact:"منتظر شماره",awaiting_otp:"منتظر کد",verified:"احرازشده",declined:"لغوشده"},FUN=["invited","awaiting_contact","verified","declined"];
var SL={not_started:"تایید هویت",q_goal:"سوال ۱",q_motivation:"سوال ۲",q_evidence:"سوال ۳",q_commitment:"سوال ۳",under_review:"در حال تحلیل",needs_evidence:"نیازمند توضیح بیشتر",ready_for_admin:"آماده تصمیم",admitted:"پذیرفته‌شده",rejected:"ردشده"};
var CF=[["verified_waiting","تاییدشده · منتظر انتخاب"],["ready_for_admin","آماده تصمیم"],["needs_evidence","نیازمند تکمیل"],["admitted","پذیرفته‌شده"],["in_progress","در حال تکمیل"],["rejected","ردشده"],["all","همه"]];

/* ---------- tabs ---------- */
function go(id){
 $$("section.v").forEach(function(s){s.hidden=s.id!=="v-"+id});
 $$(".tabs button").forEach(function(b){b.setAttribute("aria-current",b.getAttribute("data-t")===id)});
 try{location.hash=id}catch(e){}
 if(id==="curation")curation();
 if(id==="users")users();
 if(id==="msg"){aud();bl()}
 if(id==="health"){health();stats();outbox()}
 if(id==="set"){settings();audit()}
 window.scrollTo(0,0);
}
$$(".tabs button").forEach(function(b){b.onclick=function(){go(b.getAttribute("data-t"))}});

/* ---------- curation (verified waiting + invite_screening + 0-3/day + release) ---------- */
var curStage="verified_waiting",curQ="",curQt,curSnapshot=null;
function renderCurationChips(counts){
 var f=$("#cfilters");f.textContent="";
 CF.forEach(function(pair){
  var k=pair[0],label=pair[1];
  var cnt=counts&&counts[k]!=null?" ("+fa(counts[k])+")":"";
  var b=el("button","chip",label+cnt);
  b.setAttribute("aria-pressed",String(curStage===k));
  b.onclick=function(){curStage=k;curation()};
  f.appendChild(b);
 });
}
function matchesCurationFilter(r,stage){
 if(!r)return false;
 if(stage==="all")return true;
 if(stage==="verified_waiting")return r.status==="verified"&&!r.screening_invited&&r.screening_stage!=="admitted";
 if(stage==="in_progress")return ["not_started","q_goal","q_motivation","q_evidence","q_commitment","under_review"].indexOf(r.screening_stage||"not_started")>=0;
 return (r.screening_stage||"")===stage;
}
function applyCurationDecisionLocal(userId,action,updatedRow){
 if(!curSnapshot||!Array.isArray(curSnapshot.rows))return;
 var uid=String(userId),prev=null,idx=-1,i;
 for(i=0;i<curSnapshot.rows.length;i++){if(String(curSnapshot.rows[i].telegram_user_id)===uid){prev=curSnapshot.rows[i];idx=i;break}}
 if(!prev)return;
 var nextRow=updatedRow||Object.assign({},prev);
 if(!updatedRow){
  if(action==="invite_screening")nextRow.screening_invited=true;
  else if(action==="admit"){nextRow.screening_stage="admitted";nextRow.app_access_granted=true;nextRow.screening_invited=true}
  else if(action==="needs_evidence")nextRow.screening_stage="needs_evidence";
  else if(action==="reject")nextRow.screening_stage="rejected";
  else if(action==="grant_app")nextRow.app_access_granted=true;
  else if(action==="revoke_app")nextRow.app_access_granted=false;
 }
 if(curSnapshot.counts){
  CF.forEach(function(pair){
   var k=pair[0];
   if(k==="all")return;
   var wasIn=matchesCurationFilter(prev,k),nowIn=matchesCurationFilter(nextRow,k);
   if(wasIn&&!nowIn&&curSnapshot.counts[k]>0)curSnapshot.counts[k]--;
   if(!wasIn&&nowIn)curSnapshot.counts[k]=(curSnapshot.counts[k]||0)+1;
  });
 }
 if(action==="admit"&&prev.screening_stage!=="admitted"){
  curSnapshot.today_admitted=Number(curSnapshot.today_admitted||0)+1;
 }
 if(matchesCurationFilter(nextRow,curStage))curSnapshot.rows[idx]=nextRow;
 else curSnapshot.rows.splice(idx,1);
 renderCurationView(curSnapshot);
}
function renderCurationView(d){
 if(!d)return;
 curSnapshot=d;
 renderCurationChips(d.counts||{});
 var cap=Number(d.daily_cap!=null?d.daily_cap:3),adm=Number(d.today_admitted||0);
 $("#cur-cap").value=String(cap);
 $("#intake-phase").value=d.intake_phase||"verify_only";
 $("#rel-mode").value=d.release_mode||"pre_launch_curated";
 $("#cur-quota-sub").textContent="امروز ("+(d.today_day||"—")+"): "+fa(adm)+" نفر از سقف مجاز "+fa(cap)+" پذیرش روزانه انتخاب شده‌اند.";
 $("#cur-quota-bar").style.width=(cap>0?Math.min(100,adm/cap*100):100)+"%";

 var l=$("#clist");l.textContent="";
 if(!d.rows||!d.rows.length){l.appendChild(el("div","card mu","پرونده‌ای در این وضعیت یافت نشد."));return}
 d.rows.forEach(function(r){
  var box=el("div","dossier");
  var head=el("div","dossier-head");
  var left=el("div");
  var title=el("b","",r.first_name||"عضو");
  left.appendChild(title);
  left.appendChild(document.createTextNode(" "));
  left.appendChild(el("span","badge "+(r.screening_stage||""),SL[r.screening_stage]||r.screening_stage));
  if(r.policy_accepted_at){
   left.appendChild(document.createTextNode(" "));
   left.appendChild(el("span","badge admitted","منشور امضاشده"+(r.policy_signature?" · "+r.policy_signature:"")));
  }else{
   left.appendChild(document.createTextNode(" "));
   left.appendChild(el("span","badge needs_evidence","در انتظار امضای منشور"));
  }
  if(r.screening_invited){
   left.appendChild(document.createTextNode(" "));
   left.appendChild(el("span","badge invited_scr","منتخب پرسش‌نامه"));
  }
  if(r.app_access_granted){left.appendChild(document.createTextNode(" "));left.appendChild(el("span","badge admitted","دسترسی اپ باز"))}
  left.appendChild(el("div","mu mono",(r.username?"@"+r.username+" · ":"")+r.telegram_user_id+" · ثبت: "+fd(r.screening_submitted_at||r.created_at)));

  var sc=el("div","score-pill");
  var sp1=el("span","","کیفیت پاسخ: ");sp1.appendChild(el("b","",fa(r.signal_score)));
  var sp2=el("span","","هوش مصنوعی: ");sp2.appendChild(el("b","",r.ai_score!=null?fa(r.ai_score):"—"));
  var sp3=el("span","","کل: ");sp3.appendChild(el("b","",fa(r.total_score)+"/۱۰۰"));
  sc.appendChild(sp1);sc.appendChild(sp2);sc.appendChild(sp3);
  head.appendChild(left);head.appendChild(sc);box.appendChild(head);

  if(r.ai_summary){
   var sum=el("div","mu",r.ai_summary);sum.style.marginTop="8px";sum.style.color="var(--tx)";box.appendChild(sum);
  }
  if(r.admin_note){
   var an=el("div","mu","یادداشت ادمین: "+r.admin_note);an.style.marginTop="4px";an.style.color="var(--acc)";box.appendChild(an);
  }

  var qa=el("div","qa-grid");
  [["هدف مشخص",r.screening_goal],["انگیزه شخصی",r.screening_motivation],["تعهد هفتگی",r.screening_commitment]].forEach(function(it){
   if(!it[1])return;
   var q=el("div","qa-item");q.appendChild(el("label","",it[0]));q.appendChild(el("p","",it[1]));qa.appendChild(q);
  });
  if(qa.childNodes.length)box.appendChild(qa);

  var acts=el("div","acts");
  if(!r.screening_invited&&r.screening_stage!=="admitted"){
   var bSel=el("button","p span2","انتخاب برای پرسش‌نامه (ارسال «شما انتخاب شدید»)");
   bSel.onclick=function(){
    openTextModal("انتخاب "+ (r.first_name||"")+" برای پرسش‌نامه","با تایید، پرسش‌نامه ۳ مرحله‌ای برای این کاربر باز شده و پیام «شما انتخاب شدید!» برای او ارسال می‌شود.","یادداشت اختصاصی برای کاربر (اختیاری)",false,"","ارسال پیام انتخاب و بازکردن پرسش‌نامه",function(note){
     api("/api/curation/"+r.telegram_user_id+"/decide",{json:{action:"invite_screening",note:note}}).then(function(res){notifyDelivery(res,"انتخاب و پیام انتخاب ثبت شد");applyCurationDecisionLocal(r.telegram_user_id,"invite_screening",res&&res.row);curation(true)}).catch(fail);
    });
   };
   acts.appendChild(bSel);
  }
  if(r.screening_stage!=="admitted"){
   var bAdmit=el("button","ok span2","پذیرش و گشودن اپ اصلی");
   bAdmit.onclick=function(){
    openTextModal("پذیرش نهایی "+ (r.first_name||""),"با تایید، ۱ سهمیه از سقف روزانه ۰ تا ۳ نفر مصرف شده و دسترسی نسخه اصلی باز می‌شود.","یادداشت خوش‌آمدگویی برای کاربر (اختیاری)",false,"","تایید پذیرش",function(note){
     api("/api/curation/"+r.telegram_user_id+"/decide",{json:{action:"admit",grant_app_access:true,note:note}}).then(function(res){notifyDelivery(res,"پذیرش ثبت و به کاربر اطلاع داده شد");applyCurationDecisionLocal(r.telegram_user_id,"admit",res&&res.row);curation(true)}).catch(fail);
    });
   };
   acts.appendChild(bAdmit);
  }
  var bEv=el("button","","درخواست تکمیل پاسخ");
  bEv.onclick=function(){
   openTextModal("درخواست تکمیل توضیحات","بازخورد دقیق شما به تلگرام و پرونده کاربر فرستاده می‌شود تا پاسخ را اصلاح کند.","چه توضیح یا جزئیاتی نیاز است؟",true,r.admin_note||"","ارسال درخواست",function(note){
    api("/api/curation/"+r.telegram_user_id+"/decide",{json:{action:"needs_evidence",note:note}}).then(function(res){notifyDelivery(res,"درخواست تکمیل پاسخ ثبت شد");applyCurationDecisionLocal(r.telegram_user_id,"needs_evidence",res&&res.row);curation(true)}).catch(fail);
   });
  };
  acts.appendChild(bEv);

  var bToggle=el("button","",r.app_access_granted?"بستن دسترسی اپ":"گشودن مستقیم اپ");
  bToggle.onclick=function(){
   var actName=r.app_access_granted?"revoke_app":"grant_app";
   api("/api/curation/"+r.telegram_user_id+"/decide",{json:{action:actName}}).then(function(res){notifyDelivery(res,"وضعیت دسترسی اپ بروزرسانی شد");applyCurationDecisionLocal(r.telegram_user_id,actName,res&&res.row);curation(true)}).catch(fail);
  };
  acts.appendChild(bToggle);

  var bChat=el("button","","گفتگوی مستقیم");
  bChat.onclick=function(){openRelayModal(r.telegram_user_id,r.first_name)};
  acts.appendChild(bChat);

  if(r.screening_stage!=="rejected"){
   var bRej=el("button","d","رد پرونده");
   bRej.onclick=function(){
    openTextModal("رد پرونده "+ (r.first_name||""),"دلیل رد (اختیاری) — پیام محترمانه فوراً به تلگرام ارسال می‌شود.","دلیل کوتاه (اختیاری)",false,"","ثبت رد پرونده",function(note){
     api("/api/curation/"+r.telegram_user_id+"/decide",{json:{action:"reject",note:note}}).then(function(res){notifyDelivery(res,"پرونده رد شد");applyCurationDecisionLocal(r.telegram_user_id,"reject",res&&res.row);curation(true)}).catch(fail);
    });
   };
   acts.appendChild(bRej);
  }
  box.appendChild(acts);
  l.appendChild(box);
 });
}
function curation(silent){
 var p=new URLSearchParams();p.set("stage",curStage);if(curQ)p.set("q",curQ);
 var swrKey="cur_"+curStage+"_"+curQ;
 if(!silent){
  var cached=admSwrRead(swrKey);
  if(cached)renderCurationView(cached);
 }
 api("/api/curation?"+p,{signal:nextSignal("curation")}).then(function(d){
  admSwrSave(swrKey,d);
  renderCurationView(d);
 }).catch(fail);
}
$("#cq").oninput=function(e){clearTimeout(curQt);curQt=setTimeout(function(){curQ=e.target.value;curation()},280)};
$("#cref").onclick=function(){curation()};
$("#cur-cap").onchange=function(){
 api("/api/settings",{json:{daily_admission_cap:Number(this.value)}}).then(function(){toast("سقف پذیرش روزانه ذخیره شد ✓");curation(true)}).catch(fail);
};
$("#intake-phase").onchange=function(){
 api("/api/settings",{json:{intake_phase:this.value}}).then(function(){toast("وضعیت مرحله پرسش‌نامه ذخیره شد ✓");curation(true)}).catch(fail);
};
$("#rel-mode").onchange=function(){
 api("/api/settings",{json:{main_app_release_mode:this.value}}).then(function(){toast("حالت انتشار نسخه اصلی ذخیره شد ✓");curation(true)}).catch(fail);
};
$("#btn-selftest").onclick=function(){
 openConfirm("بازنشانی پرونده ادمین برای تست کامل؟","پرونده تلگرام خودتان به مرحله ۱ پرسش‌نامه برمی‌گردد تا تمام فیلترها و تایید نهایی را از صفر تجربه کنید.","شروع تست زنده",false,function(){
  api("/api/admin/self-test",{json:{}}).then(function(res){notifyDelivery(res,"حالت تست فعال شد؛ /start یا مینی‌اپ را باز کنید");curation(true)}).catch(fail);
 });
};

/* ---------- users & relay ---------- */
var st="",pg=0,q="",qt;
function chips(){var c=$("#uf");c.textContent="";[""].concat(FUN).forEach(function(k){var b=el("button","chip",k?L[k]:"همه");b.setAttribute("aria-pressed",String(st===k));b.onclick=function(){st=k;pg=0;chips();users()};c.appendChild(b)})}
function qs(){var p=new URLSearchParams();if(st)p.set("status",st);if(q)p.set("q",q);return p}
function renderUsersList(d){
 if(!d)return;
 var l=$("#ul");l.textContent="";
 if(!d.rows||!d.rows.length)l.appendChild(el("div","card mu","کاربری با این فیلتر پیدا نشد."));
 (d.rows||[]).forEach(function(r){
  var u=el("div","u"),a=el("div"),b=el("div"),ac=el("div","ua"),pc=el("span","mu mono",r.phone||"—");
  a.appendChild(el("b","",r.first_name||"—"));
  a.appendChild(el("div","mu mono",(r.username?"@"+r.username+" · ":"")+r.telegram_user_id));
  b.appendChild(el("span","badge "+r.status,L[r.status]||r.status));
  b.appendChild(document.createTextNode(" "));
  b.appendChild(el("span","badge "+(r.screening_stage||""),SL[r.screening_stage]||r.screening_stage));
  if(r.policy_accepted){b.appendChild(document.createTextNode(" "));b.appendChild(el("span","badge admitted","منشور امضاشده"))}
  b.appendChild(document.createTextNode(" "));b.appendChild(pc);
  b.appendChild(el("div","mu","ثبت: "+fd(r.created_at)+" · امتیاز: "+fa(r.total_score)));

  if(!r.screening_invited&&r.status==="verified"){
   var selB=el("button","ok span2","انتخاب برای پرسش‌نامه");
   selB.onclick=function(){
    api("/api/curation/"+r.telegram_user_id+"/decide",{json:{action:"invite_screening"}}).then(function(res){notifyDelivery(res,"پیام «شما انتخاب شدید» ثبت شد");users(true)}).catch(fail);
   };
   ac.appendChild(selB);
  }

  var rel=el("button","p","رله و گفتگوی مستقیم");
  rel.onclick=function(){openRelayModal(r.telegram_user_id,r.first_name)};
  ac.appendChild(rel);

  var m=el("button","","ارسال پیام تکی");
  m.onclick=function(){
   openTextModal("پیام تکی به "+(r.first_name||""),"برای نام کاربر می‌توانید {name} بنویسید.","متن پیام...",true,"","ارسال پیام",function(val){
    if(val)api("/api/users/"+r.telegram_user_id+"/message",{json:{text:val}}).then(function(res){notifyDelivery(res,"پیام ارسال شد");audit()}).catch(fail);
   });
  };
  ac.appendChild(m);

  var tgBtn=el("button","",r.app_access_granted?"بستن اپ اصلی":"بازکردن اپ اصلی");
  tgBtn.onclick=function(){
   api("/api/curation/"+r.telegram_user_id+"/decide",{json:{action:r.app_access_granted?"revoke_app":"grant_app"}}).then(function(res){notifyDelivery(res,"دسترسی اپ تغییر کرد");users(true)}).catch(fail);
  };
  ac.appendChild(tgBtn);

  if(r.phone){
   var v=el("button","","نمایش شماره");
   v.onclick=function(){
    openConfirm("نمایش کامل شماره؟","مشاهده شماره کامل در گزارش حسابرسی ادمین ثبت می‌شود.","نمایش شماره",false,function(){
     api("/api/users/"+r.telegram_user_id+"/reveal",{json:{}}).then(function(x){pc.textContent=x.phone;v.remove();audit()}).catch(fail);
    });
   };
   ac.appendChild(v);
  }
  var e=el("button","d","پاک‌سازی");
  e.onclick=function(){
   openConfirm("پاک‌سازی کامل پرونده؟","تمام اطلاعات این کاربر پاک و نشست او بسته می‌شود. این کار برگشت‌ناپذیر است.","پاک‌سازی دائمی",true,function(){
    api("/api/users/"+r.telegram_user_id+"/erase",{json:{}}).then(function(){toast("پاک شد");users(true)}).catch(fail);
   });
  };
  ac.appendChild(e);

  u.appendChild(a);u.appendChild(b);u.appendChild(ac);l.appendChild(u);
 });
 var pages=Math.max(1,Math.ceil((d.total||0)/(d.page_size||25)));
 $("#ui").textContent="صفحه "+fa(pg+1)+" از "+fa(pages)+" · "+fa(d.total||0)+" نفر";
 $("#up").disabled=pg<=0;$("#un").disabled=pg+1>=pages;
}
function users(silent){
 var p=qs();p.set("page",pg);
 var swrKey="usr_"+st+"_"+pg+"_"+q;
 if(!silent){
  var cached=admSwrRead(swrKey);
  if(cached)renderUsersList(cached);
 }
 api("/api/users?"+p,{signal:nextSignal("users")}).then(function(d){
  admSwrSave(swrKey,d);
  renderUsersList(d);
 }).catch(fail);
}
$("#uq").oninput=function(e){clearTimeout(qt);qt=setTimeout(function(){q=e.target.value;pg=0;users()},280)};
$("#up").onclick=function(){pg--;users()};$("#un").onclick=function(){pg++;users()};
$("#ux").onclick=function(){
 fetch("/api/export?"+qs(),{headers:authHeaders()}).then(function(r){if(!r.ok)throw new Error("خطا در دریافت فایل");return r.blob()}).then(function(b){
  var a=document.createElement("a");a.href=URL.createObjectURL(b);a.download="caspier-members.csv";a.click();
 }).catch(fail);
};

/* ---------- broadcasts ---------- */
var TPL=[["قالب آماده (اختیاری)",[]],
["گشایش مرحله گزینش",["{name} عزیز، سلام","","فرایند بررسی و گزینش دوره جدید کاسپیر فعال است. هر روز حداکثر ۳ پرونده با تمرکز بر هدف، انگیزه و تعهد همکاری پذیرفته می‌شوند. از بخش برنامه وضعیت پرونده خود را دنبال کنید."]],
["دعوت به تمرین در ربات",["{name} عزیز، سلام","","حالا می‌توانی داخل خود ربات کاسپیر تمرین کنی، آزمون کوتاه بدهی و از دستیار هوشمند سؤال درسی بپرسی. کافی است /start را بزنی و «🎓 تمرین و آزمون» را انتخاب کنی."]],
["تکمیل پرونده نیمه‌تمام",["{name}، سلام","","پرونده شما در گام اولیه متوقف مانده است. برای تکمیل پرسش‌نامه سه‌مرحله‌ای، برنامه کاسپیر یا دستور /start را باز کنید."]],
["دعوت به تکمیل توضیحات",["{name}، سلام","","برای نهایی‌سازی بررسی پرونده شما، لطفاً هدف و انگیزه خود را با جزئیات دقیق‌تر از داخل برنامه یا ربات ثبت کنید."]]];
var tp=$("#tpl");TPL.forEach(function(t,i){var o=el("option","",t[0]);o.value=i;tp.appendChild(o)});tp.onchange=function(){var t=TPL[tp.value];if(t&&t[1].length){$("#bt").value=t[1].join(NL);lim()}};
function lim(){var n=$("#ph").files[0]?1024:4096;$("#cnt").textContent=fa($("#bt").value.length)+" از "+fa(n)+" نویسه"}
$("#bt").oninput=lim;$("#ph").onchange=function(){lim();var f=this.files[0],i=$("#pv");if(f){i.src=URL.createObjectURL(f);i.hidden=false}else i.hidden=true;cur=null};
$("#nm").onclick=function(){var t=$("#bt");t.setRangeText("{name}",t.selectionStart,t.selectionEnd,"end");t.focus();lim()};
var AUDL={invited:"دعوت‌شده",awaiting_contact:"منتظر شماره",verified:"احرازشده",access:"دارای دسترسی پلتفرم"};
function aud(){var a=$("#aud");if(a.childNodes.length)return cnt();["access","verified","awaiting_contact","invited"].forEach(function(k){var l=el("label","chip"+(k==="verified"?" on":"")),i=el("input");i.type="checkbox";i.value=k;i.checked=k==="verified";i.onchange=function(){if(i.checked){$$("#aud input").forEach(function(o){if(o!==i&&((k==="access")!==(o.value==="access"))){o.checked=false;o.parentNode.className="chip"}})}l.className="chip"+(i.checked?" on":"");cnt()};l.appendChild(i);l.appendChild(document.createTextNode(AUDL[k]));a.appendChild(l)});$("#ja").onchange=cnt;$("#jb").onchange=cnt;lim();cnt()}
function chosen(){return $$("#aud input:checked").map(function(x){return x.value})}
function cnt(){api("/api/audience?statuses="+chosen().join(",")+"&after="+$("#ja").value+"&before="+$("#jb").value).then(function(d){$("#audn").textContent=d.total?"این پیام برای "+fa(d.total)+" نفر ارسال می‌شود.":"مخاطبی در این گروه یافت نشد."}).catch(function(){})}
var cur=null;
function prepare(){
 var f=$("#ph").files[0],sig=JSON.stringify([$("#bt").value,$("#btn").value,$("#url").value,chosen(),$("#ja").value,$("#jb").value,$("#html").checked,$("#trl").value,$("#trt").value,$("#sch").value,f&&f.name+f.size]);
 if(cur&&cur.sig===sig)return Promise.resolve(cur);
 var up=f?(function(){var fm=new FormData();fm.append("photo",f);return api("/api/photo",{form:fm}).then(function(d){return d.file_id})})():Promise.resolve(null);
 return up.then(function(fid){
  var tr={};if($("#trl").value.trim()&&$("#trt").value.trim())tr[$("#trl").value.trim().toLowerCase()]={body:$("#trt").value.trim()};
  return api("/api/broadcasts",{json:{body:$("#bt").value.trim(),photo_file_id:fid,button_text:$("#btn").value.trim()||null,button_url:$("#url").value.trim()||null,statuses:chosen(),joined_after:$("#ja").value||null,joined_before:$("#jb").value||null,html:$("#html").checked,translations:tr,scheduled_at:$("#sch").value?new Date($("#sch").value).toISOString():null}});
 }).then(function(d){cur={id:d.id,sig:sig,tested:false};return cur});
}
$("#tst").onclick=function(){var b=this,m=$("#mmsg");b.disabled=true;m.textContent="در حال آماده‌سازی...";prepare().then(function(c){return api("/api/broadcasts/"+c.id+"/test",{json:{}}).then(function(){c.tested=true;m.textContent="نمونه به تلگرام خودتان ارسال شد.";toast("ارسال آزمایشی انجام شد ✓")})}).catch(function(e){m.textContent="";fail(e)}).then(function(){b.disabled=false;bl()})};
$("#snd").onclick=function(){
 var b=this,m=$("#mmsg");b.disabled=true;m.textContent="در حال آماده‌سازی...";
 prepare().then(function(c){
  return api("/api/audience?statuses="+chosen().join(",")+"&after="+$("#ja").value+"&before="+$("#jb").value).then(function(a){
   if(!a.total)throw new Error("مخاطبی برای این پیام وجود ندارد.");
   b.disabled=false;
   openConfirm("تایید ارسال همگانی",(c.tested?"":"هشدار: ارسال آزمایشی هنوز انجام نشده. ")+"این پیام برای "+fa(a.total)+" نفر ارسال شود؟","شروع ارسال",false,function(){
    api("/api/broadcasts/"+c.id+"/start",{json:{skip_test:true}}).then(function(r){
     cur=null;m.textContent=r.scheduled?"زمان‌بندی شد ✓":"ارسال در حال انجام است...";bl();drive(c.id);
    }).catch(fail);
   });
  });
 }).catch(function(e){m.textContent="";b.disabled=false;fail(e)});
};
var driving={};
var ENG={bot_dispatcher:"صف اولویت‌دار ربات",admin_inline:"ارسال مستقیم پنل"};
function drive(id){if(driving[id])return;driving[id]=true;var fails=0;(function loop(){api("/api/broadcasts/"+id+"/tick",{json:{}}).then(function(r){fails=0;if(r&&r.engine)lastEng[id]=r.engine;bl();if(r.done||r.stop){driving[id]=false;if(r.done)toast("ارسال همگانی #"+fa(id)+" تمام شد ✓");return}setTimeout(loop,Math.max(1,Math.min(60,r.wait||3))*1000)}).catch(function(e){if(++fails>=4){driving[id]=false;fail(e);return}setTimeout(loop,4000)})})()}
var lastEng={};
var BS={draft:"پیش‌نویس",scheduled:"زمان‌بندی‌شده",sending:"در حال ارسال",paused:"متوقف",done:"تمام‌شده",cancelled:"لغوشده"};
function renderBroadcasts(d){
 if(!d)return;
 var l=$("#bl");l.textContent="";if(!d.rows||!d.rows.length)l.appendChild(el("div","card mu","هنوز پیامی ثبت نشده است."));
 (d.rows||[]).forEach(function(r){
  var c=r.counts||{},tot=0,k;for(k in c)tot+=c[k];var done=(c.sent||0)+(c.failed||0)+(c.blocked||0),x=el("div","bc"),bar=el("div","bar"),i=el("i");i.style.width=(tot?done/tot*100:0)+"%";bar.appendChild(i);
  var t=el("div","row");t.appendChild(el("b","","#"+r.id+" "+r.body+(r.photo?" [تصویر]":"")));x.appendChild(t);x.appendChild(el("div","mu",(BS[r.status]||r.status)+(tot?" · "+fa(Math.round(done/tot*100))+"٪ · "+fa(c.sent||0)+" موفق · "+fa(c.blocked||0)+" مسدود (ربات را بسته‌اند) · "+fa(c.failed||0)+" خطا · "+fa(tot-done)+" مانده":"")+(r.status==="sending"&&lastEng[r.id]?" · "+(ENG[lastEng[r.id]]||lastEng[r.id]):"")));x.appendChild(bar);
  if(r.status==="sending"&&!driving[r.id])setTimeout(function(){drive(r.id)},50);
  var a=el("div","ba");function B(txt,fn,cls){var b=el("button",cls||"",txt);b.onclick=fn;a.appendChild(b)}
  if(r.status==="sending"){B("ادامه ارسال",function(){drive(r.id)},"p");B("توقف",function(){api("/api/broadcasts/"+r.id+"/pause",{json:{}}).then(bl)})}
  if(r.status==="paused")B("ادامه",function(){api("/api/broadcasts/"+r.id+"/resume",{json:{}}).then(function(){bl();drive(r.id)})},"p");
  if(["draft","scheduled","sending","paused"].indexOf(r.status)>=0)B("لغو",function(){openConfirm("لغو ارسال همگانی؟","ادامه ارسال متوقف خواهد شد.","لغو ارسال",true,function(){api("/api/broadcasts/"+r.id+"/cancel",{json:{}}).then(bl)})},"d");
  if((c.failed||0)>0&&["done","paused"].indexOf(r.status)>=0)B("تلاش دوباره ("+fa(c.failed)+")",function(){api("/api/broadcasts/"+r.id+"/retry",{json:{}}).then(function(){bl();drive(r.id)})});
  if(tot)B("دریافت CSV",function(){
   fetch("/api/broadcasts/"+r.id+"/export",{headers:authHeaders()}).then(function(res){return res.blob()}).then(function(b){var ln=document.createElement("a");ln.href=URL.createObjectURL(b);ln.download="broadcast-"+r.id+".csv";ln.click()});
  });
  x.appendChild(a);l.appendChild(x);
 });
}
function bl(){
 var cached=admSwrRead("bl");
 if(cached)renderBroadcasts(cached);
 api("/api/broadcasts",{signal:nextSignal("bl")}).then(function(d){
  admSwrSave("bl",d);
  renderBroadcasts(d);
 }).catch(function(){});
}

/* ---------- health, stats & outbox ---------- */
function renderHealth(d){
 if(!d||!d.checks)return;
 var h=$("#hl");h.textContent="";var ok=d.checks.filter(function(c){return c.ok}).length;
 $("#hc").textContent=fa(ok)+" از "+fa(d.checks.length)+" مورد آماده";
 $("#hp").style.width=(ok/d.checks.length*100)+"%";
 d.checks.forEach(function(c){
  var r=el("div","hrow"),i=el("div","hi "+(c.ok?"ok":"no"),c.ok?"✓":"!"),b=el("div");
  b.appendChild(el("div","",c.name));if(!c.ok||c.hint)b.appendChild(el("p","",c.hint));
  r.appendChild(i);r.appendChild(b);h.appendChild(r);
 });
}
function health(){
 var cached=admSwrRead("health");
 if(cached)renderHealth(cached);
 else $("#hl").textContent="در حال بررسی...";
 api("/api/health",{signal:nextSignal("health")}).then(function(d){
  admSwrSave("health",d);
  renderHealth(d);
 }).catch(function(e){if(!isAbortErr(e)&&!cached){$("#hl").textContent="بررسی ناموفق بود.";fail(e)}});
}
$("#hb").onclick=health;

function renderStats(d){
 if(!d)return;
 var b=d.by_status||{},T=0,mx=1;FUN.forEach(function(k){T+=b[k]||0;mx=Math.max(mx,b[k]||0)});
 $("#s1").textContent=fa(T);$("#s2").textContent=fa(b.verified);$("#s4").textContent=fa(d.referred);
 var dl=d.daily||[],sum=0,m=1;dl.forEach(function(x){sum+=x.n;m=Math.max(m,x.n)});$("#s3").textContent=fa(sum);
 var f=$("#fun");f.textContent="";FUN.forEach(function(k){var r=el("div","fun"),bar=el("div","bar"),i=el("i");i.style.width=((b[k]||0)/mx*100)+"%";if(k==="declined")i.style.background="var(--bad)";bar.appendChild(i);r.appendChild(el("span","",L[k]));r.appendChild(bar);r.appendChild(el("b","",fa(b[k])));f.appendChild(r)});
 var s=$("#sp");s.textContent="";dl.forEach(function(x){var i=el("i");i.style.height=(x.n/m*100)+"%";i.title=fd(x.d)+": "+x.n;s.appendChild(i)});
 var inf=$("#infra-stats");if(inf){var I=d.infra;inf.textContent=I?("خطاهای مرورگر پلتفرم امروز: "+fa(I.client_errors_today||0)+" · ۷ روز: "+fa(I.client_errors_7d||0)+" · انواع: "+fa(I.client_error_kinds||0)+(I.db_mb!=null?" · حجم پایگاه داده: "+fa(I.db_mb)+" مگابایت":"")+(I.requests_today!=null?" · درخواست‌های امروز: "+fa(I.requests_today):"")+(I.ai_today!=null?" · فراخوانی هوش مصنوعی امروز: "+fa(I.ai_today):"")):""}
}
function stats(){
 var cached=admSwrRead("stats");
 if(cached)renderStats(cached);
 api("/api/stats",{signal:nextSignal("stats")}).then(function(d){
  admSwrSave("stats",d);
  renderStats(d);
 }).catch(fail);
}

function renderOutbox(d){
 if(!d)return;
 var c=d.counts||{},t=d.telemetry||{};
 $("#ob-meta").textContent="در صف: "+fa(c.pending)+" · ارسال‌شده: "+fa(c.sent)+" · خطادار: "+fa(c.failed)+" · مسدود: "+fa(c.blocked)+(t.bot_poll_at?" · آخرین همگام‌سازی: "+fdt(t.bot_poll_at):"")+(t.bot_last_error?" · آخرین خطا: "+t.bot_last_error:"");
 var l=$("#ob-list");l.textContent="";
 if(!d.rows||!d.rows.length){l.appendChild(el("div","mu","صف پیام خالی است."));return}
 d.rows.slice(0,15).forEach(function(r){
  var row=el("div","hrow");
  row.appendChild(el("span","badge "+(r.status==="sent"?"admitted":r.status==="failed"?"rejected":""),r.status));
  var info=el("div");info.style.flex="1";
  info.appendChild(el("div","",r.kind+" → "+r.target_chat_id+" (تلاش: "+fa(r.attempts)+")"));
  if(r.last_error)info.appendChild(el("p","",r.last_error));
  row.appendChild(info);
  l.appendChild(row);
 });
}
function outbox(){
 var cached=admSwrRead("outbox");
 if(cached)renderOutbox(cached);
 api("/api/outbox",{signal:nextSignal("outbox")}).then(function(d){
  admSwrSave("outbox",d);
  renderOutbox(d);
 }).catch(function(){});
}
$("#ob-ref").onclick=outbox;
$("#ob-flush").onclick=function(){
 api("/api/outbox/flush",{json:{retry_failed:true}}).then(function(d){
  toast("صف پیام پردازش شد ("+fa(d.sent)+" ارسال موفق) ✓");outbox();health();
 }).catch(fail);
};

/* ---------- settings ---------- */
function mtLoad(){
 api("/api/maintenance").then(function(d){
  var s=$("#mt-st");
  s.textContent=d.on?("🛠 روشنه؛ تا "+fdt(d.until)+" خودکار خاموش می‌شه."):"✅ خاموشه؛ کاسپیر برای همه بازه.";
  $("#mt-on").disabled=!!d.on;$("#mt-off").disabled=!d.on;
 }).catch(function(e){$("#mt-st").textContent="وضعیت خونده نشد.";fail(e)});
}
function mtSave(on){
 api("/api/maintenance",{json:{on:on,minutes:30}}).then(function(d){toast(d.on?"حالت به‌روزرسانی روشن شد 🛠":"حالت به‌روزرسانی خاموش شد ✓");mtLoad()}).catch(fail);
}
$("#mt-on").onclick=function(){mtSave(true)};
$("#mt-off").onclick=function(){mtSave(false)};
function settings(){
 captchaPanel();
 mtLoad();
 api("/api/settings").then(function(d){
  var s=$("#bs");s.textContent="";function L2(t){s.appendChild(el("div","",t))}
  L2((d.bot_alive?"✓ ":"! ")+(d.bot_alive?"همگام‌سازی زنده ربات فعال است ("+(d.bot_mode==="webhook"?"webhook":"بدون وب‌هوک")+")":"همگام‌سازی زنده هنوز ثبت نشده؛ دکمه زیر را بزنید."));
  L2((d.cron_alive?"✓ ":"! ")+(d.cron_alive?"Cron فعال است؛ همگام‌سازی مداوم و ارسال‌های صف با بسته بودن پنل هم اجرا می‌شوند.":"Cron پنل هنوز ثبت نشده؛ Trigger دقیقه‌ای Cloudflare را فعال کنید."));
  L2("کانال رسمی: "+(d.required_channel||"@CaspierChannel"));
  L2((d.public_url?"✓ نشانی مینی‌اپ: "+d.public_url:"! نشانی عمومی ورکر ربات هنوز ثبت نشده است."));
  if(d.bot_last_error)L2("! آخرین خطای ثبت‌شده: "+d.bot_last_error);
  var pw=$("#bpw");pw.hidden=d.bot_mode==="webhook";$("#bpwt").textContent=d.poll_lock_until?"حالت اضطراری روشنه و ربات فقط هر یک دقیقه پیام‌ها رو می‌خونه؛ خودکار ساعت "+new Date(d.poll_lock_until).toLocaleTimeString("fa-IR",{hour:"2-digit",minute:"2-digit",timeZone:"Asia/Tehran"})+" خاموش می‌شه.":"ربات فقط هر یک دقیقه پیام‌ها رو می‌خونه و جواب‌ها دیر می‌رسن.";
  $("#ac").value=d.admin_chat||"";$("#appu").value=d.app_download_url||"";$("#rch").value=d.required_channel||"@CaspierChannel";if(d.github_repo)$("#ghrepo").value=d.github_repo;
 }).catch(fail);
}
function captchaPanel(){
 api("/api/captcha").then(function(d){
  $("#cpen").checked=!!d.enabled;$("#cpfa").value=d.fail_action||"decline";$("#cpwo").value=d.when_off||"approve";$("#cpch").value=(d.channel_ids||[]).join(", ");
  var t=d.stats&&d.stats.today||{},w=d.stats&&d.stats.week||{},n=function(o,k){return fa(Number(o[k]||0))};
  var s=$("#cpst");s.textContent="";
  s.appendChild(el("div","","امروز — ارسال: "+n(t,"sent")+" · قبول: "+n(t,"passed")+" · رد: "+n(t,"failed")+" · وقت تموم‌شده: "+n(t,"expired")));
  s.appendChild(el("div","","هفت روز اخیر — ارسال: "+n(w,"sent")+" · قبول: "+n(w,"passed")+" · رد: "+n(w,"failed")+" · وقت تموم‌شده: "+n(w,"expired")));
  (d.links||[]).forEach(function(x){if(x.link)s.appendChild(el("div","mono","🔗 "+x.channel+" → "+x.link))});
 }).catch(function(){});
}
$("#cps").onclick=function(){api("/api/captcha",{json:{enabled:$("#cpen").checked,fail_action:$("#cpfa").value,when_off:$("#cpwo").value,channel_ids:$("#cpch").value.trim()}}).then(function(){toast("تنظیمات کپچا ذخیره شد ✓");captchaPanel()}).catch(fail)};
$("#cpl").onclick=function(){var b=this,m=$("#cpm");b.disabled=true;m.textContent="در حال ساخت لینک…";api("/api/captcha/link",{json:{channel:($("#cpch").value.split(/[\s,،]+/)[0]||"").trim()}}).then(function(d){m.textContent="لینک آماده‌ست؛ همین رو همه‌جا تبلیغ کن: "+d.link;m.style.color="var(--ok)";captchaPanel()}).catch(function(e){m.textContent=e.message||"نشد لینک بسازم";m.style.color="var(--bad)"}).then(function(){b.disabled=false})};
function act(path,body,ok){return api(path,{json:body||{}}).then(function(d){toast(typeof ok==="function"?ok(d):(ok||"انجام شد ✓"));settings();return d}).catch(fail)}
$("#b1").onclick=function(){act("/api/bot/polling",{},function(d){return d.synced?"همگام شد ("+fa(d.processed)+" پیام بررسی شد)"+(d.mode==="webhook"?"؛ ربات در حالت سریع ✓":""):"درخواست همگام‌سازی فرستاده شد"})};
$("#bfast").onclick=function(){act("/api/bot/fast",{},"ربات برگشت به حالت سریع (وب‌هوک) ✓")};
$("#bemg").onclick=function(){if(!confirm("حالت اضطراری بدون وب‌هوک ربات رو کُند می‌کنه (جواب‌ها تا یک دقیقه دیر می‌رسن). فقط وقتی وب‌هوک کار نمی‌کنه روشنش کن؛ بعد از ۲ ساعت خودش خاموش می‌شه. روشن بشه؟"))return;act("/api/bot/emergency-poll",{},"حالت اضطراری روشن شد؛ ۲ ساعت دیگه خودش خاموش می‌شه")};
$("#b2").onclick=function(){
 openTextModal("ثبت وب‌هوک ربات (اختیاری)","فقط در صورت استفاده از وب‌هوک، آدرس کامل Worker ربات را با https:// وارد کنید.","https://casper-bot.example.workers.dev",false,$("#bs").textContent.indexOf("https://")>=0?"":"","ثبت وب‌هوک",function(u){
  if(u)act("/api/bot/webhook",{url:u},"وب‌هوک ثبت شد ✓");
 });
};
$("#rchs").onclick=function(){act("/api/settings",{required_channel:$("#rch").value.trim()},"کانال رسمی ذخیره شد ✓")};
$("#rcht").onclick=function(){var b=this,m=$("#rchm");b.disabled=true;m.style.color="var(--mu)";m.textContent="در حال بررسی دسترسی ادمین ربات در کانال...";api("/api/bot/test-channel",{json:{}}).then(function(d){m.textContent=d.message||"بررسی انجام شد ✓";m.style.color=d.ok?"var(--ok)":"var(--bad)";toast(d.ok?"ربات ادمین کانال است ✓":"ربات هنوز ادمین کانال نیست",!d.ok)}).catch(function(e){m.textContent=e.message||"بررسی ناموفق بود";m.style.color="var(--bad)";fail(e)}).then(function(){b.disabled=false})};
$("#b3").onclick=function(){act("/api/bot/menu",{}).then(function(){return act("/api/bot/commands",{},"دکمه منو و دستورات تنظیم شد ✓")})};
$("#b4").onclick=function(){act("/api/bot/texts",{},"متن معرفی ربات تنظیم شد ✓")};
$("#ghfill").onclick=function(){var v=($("#ghrepo").value||"").trim().replace(/^https?:\/\/github\.com\//i,"").replace(/\/+$/,"");if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)){toast("فرمت مخزن گیت‌هاب باید مانند user/repo باشد.",true);return}$("#appu").value="https://github.com/"+v+"/releases/download/latest-apk/Casper-Release.apk";toast("لینک Releases ساخته شد؛ برای ثبت «ذخیره لینک APK» را بزنید.")};
$("#appus").onclick=function(){act("/api/settings",{app_download_url:$("#appu").value.trim()},"آدرس دانلود اندروید ذخیره شد ✓")};
$("#acs").onclick=function(){act("/api/settings",{admin_chat:$("#ac").value.trim()},"شناسه ادمین ذخیره شد ✓")};
$("#act").onclick=function(){api("/api/settings/test",{json:{}}).then(function(){toast("پیام آزمایشی ارسال شد ✓")}).catch(fail)};
function audit(){api("/api/audit").then(function(d){var a=$("#au");a.textContent="";d.rows.slice(0,12).forEach(function(r){a.appendChild(el("div","",fdt(r.created_at)+" · "+r.admin_email+" · "+r.action))})}).catch(function(){})}

function activeTab(){
 var raw=(location.hash||"#curation").slice(1);
 if(raw.indexOf("tgWebAppData")>=0)return "curation";
 var h=raw.replace(/[^a-z]/g,"")||"curation";
 return $("#v-"+h)?h:"curation";
}
$("#ag-totp-btn").onclick=submitTotp;
$("#ag-totp-code").addEventListener("keydown",function(e){if(e.key==="Enter")submitTotp()});
$("#ag-retry").onclick=function(){tryTelegramLogin().then(function(ok){if(ok)go(activeTab())})};
$("#ag-token-btn").onclick=function(){var b=this;b.disabled=true;loginWithManualToken($("#ag-token").value).then(function(ok){b.disabled=false;if(ok)go(activeTab())})};
addEventListener("hashchange",function(){var h=activeTab();if($("#v-"+h)&&$("#v-"+h).hidden)go(h)});
chips();
(function boot(){
 var initHash=activeTab();
 var init=extractTgDataSync();
 if(!authToken&&init){
  $("#auth-gate").hidden=false;
  tryTelegramLogin().then(function(ok){if(ok)go(initHash)});
  return;
 }
 setTimeout(function(){
  if(!authToken&&!$("#auth-gate").hidden&&window.Telegram&&window.Telegram.WebApp&&window.Telegram.WebApp.initData){
   tryTelegramLogin().then(function(ok){if(ok)go(initHash)});
  }
 },250);
 go(initHash);
})();
</script>
</body>
</html>













`;

// ==== BC_ENGINE (generated from _work/bc_engine.js; do not edit here) ====
// ============================================================================
// Broadcast delivery engine (shared by the bot worker and the admin worker).
// GENERATED INTO BOTH BUNDLES by _work/build.py from _work/bc_engine.js — edit it there.
// ----------------------------------------------------------------------------
//  • Built for the Workers FREE plan: one batch never makes more than
//    BCX_BATCH + 9 subrequests (Telegram sends + a fixed handful of Supabase
//    calls), far under the 50-subrequest cap of a single invocation.
//  • Claims are atomic without any new SQL: a pending target is "leased" by a
//    conditional PATCH (status=pending AND lease free/expired), so the bot's
//    dispatcher and the admin fallback can never send the same row twice.
//    The lease lives in the existing `error` column ("lease:<until-ms>:<who>:a<n>").
//  • Telegram rules: ≤ BCX_BATCH messages per slice (≈20/s when slices are
//    chained every second, below the ~30/s bot limit), 429 retry_after honoured
//    (the rest of the slice is re-leased until then), 403 / blocked / deactivated
//    → status "blocked", other permanent errors → "failed", transient errors
//    (5xx, timeouts) retried up to BCX_MAX_ATTEMPTS times.
//  • Works on the LIVE schema too: casper_broadcasts may be the legacy table
//    (no html / started_at / updated_at columns, parse_mode instead of html);
//    writes drop unknown columns and retry.
// ============================================================================

const BCX_BATCH = 20;
const BCX_LEASE_MS = 90_000;
const BCX_MAX_ATTEMPTS = 6; // transient errors: 15 s, 30 s, 1, 2, 4 min (+ jitter) ≈ 8 min of outage survived
// Exponential backoff for a transient failure (attempt a = 1, 2, …), capped at 10 minutes, ±20 % jitter so a recovered
// Telegram is not hit by every leased row in the same second.
function bcxBackoffMs(a, rnd = Math.random()) {
  const base = Math.min(600_000, 15_000 * Math.pow(2, Math.max(0, a - 1)));
  return Math.round(base * (0.8 + 0.4 * rnd));
}
const BCX_WAVE = 6;
const BCX_FIELDS = "id,telegram_user_id,first_name,lang,error";

function bcxEscape(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function bcxLease(untilMs, who, attempts = 0) {
  return `lease:${String(Math.max(0, Math.floor(untilMs))).padStart(13, "0")}:${String(who || "w").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24)}:a${attempts}`;
}
function bcxLeaseAttempts(err) {
  const m = /^lease:\d{13}:[A-Za-z0-9_-]*:a(\d{1,2})$/.exec(String(err || ""));
  return m ? Number(m[1]) : 0;
}
// PostgREST filter: lease free (NULL) or expired (lexically smaller than "lease:<now>").
function bcxFreeFilter(nowMs) {
  return `or=(error.is.null,error.lt.${encodeURIComponent(`"lease:${String(Math.floor(nowMs)).padStart(13, "0")}"`)})`;
}

function bcxIsHtml(bc) {
  return !!(bc && (bc.html === true || String(bc.parse_mode || "").toUpperCase() === "HTML"));
}

function bcxSafeUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return null;
    return u.href;
  } catch {
    return null;
  }
}

// One Telegram payload for one recipient (personalised {name}, translation by language, button, photo).
function bcxPayload(bc, recipient) {
  const lang = String(recipient?.lang || "").toLowerCase();
  const tr = bc?.translations && typeof bc.translations === "object" ? bc.translations[lang]?.body : null;
  const html = bcxIsHtml(bc);
  const name = recipient?.first_name || "عضو گرامی";
  const text = String(tr || bc?.body || "").replace(/\{name\}/g, html ? bcxEscape(name) : name);
  const extra = {};
  if (html) extra.parse_mode = "HTML";
  const url = bc?.button_text && bc?.button_url ? bcxSafeUrl(bc.button_url) : null;
  if (url) extra.reply_markup = { inline_keyboard: [[{ text: String(bc.button_text).slice(0, 64), url }]] };
  const chat_id = String(recipient?.telegram_user_id ?? "");
  if (bc?.photo_file_id) {
    return { method: "sendPhoto", payload: { chat_id, photo: bc.photo_file_id, caption: text.slice(0, 1024), ...extra } };
  }
  return { method: "sendMessage", payload: { chat_id, text: text.slice(0, 4096), disable_web_page_preview: true, ...extra } };
}

function bcxClassify(res) {
  if (res && res.ok) return "sent";
  const code = Number(res?.code || 0);
  const desc = String(res?.desc || "");
  if (code === 429) return "retry_after";
  if (code === 403 || /blocked|deactivated|chat not found|user not found|PEER_ID_INVALID|kicked/i.test(desc)) return "blocked";
  if (code >= 500 || code === 0 || /timeout|timed out|network|fetch/i.test(desc)) return "transient";
  return "failed";
}

// PATCH a broadcast row; columns missing on the live (legacy) table are dropped and the write retried.
async function bcxPatchBroadcast(env, io, bid, body) {
  let b = { ...body };
  for (let i = 0; i < 4; i++) {
    try {
      await io.db(env, `casper_broadcasts?id=eq.${Number(bid)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify(b),
      });
      return true;
    } catch (e) {
      const col = e?.missingColumn;
      if (col && col in b) {
        delete b[col];
        if (!Object.keys(b).length) return false;
        continue;
      }
      throw e;
    }
  }
  return false;
}

async function bcxCounts(env, io, bid) {
  const q = (s) => io.count(env, "casper_broadcast_targets", `broadcast_id=eq.${Number(bid)}&status=eq.${s}`).catch(() => 0);
  const [pending, sent, blocked, failed] = await Promise.all([q("pending"), q("sent"), q("blocked"), q("failed")]);
  return { pending, sent, blocked, failed };
}

// Deliver one slice of the oldest active broadcast (or of `opts.bid`).
// io = { db(env, path, options), count(env, table, query), tg(env, method, payload) }
async function bcxRunBatch(env, io, opts = {}) {
  const who = opts.worker || "w";
  const max = Math.max(1, Math.min(BCX_BATCH, Number(opts.maxSends) || BCX_BATCH));
  const now = Date.now();
  const out = { idle: false, bid: null, status: null, claimed: 0, sent: 0, blocked: 0, failed: 0, retried: 0, retryAfter: 0, remaining: null, done: false };

  const bcRows = opts.bid
    ? await io.db(env, `casper_broadcasts?id=eq.${Number(opts.bid)}&select=*`)
    : await io.db(env, "casper_broadcasts?status=eq.sending&select=*&order=id.asc&limit=1");
  const bc = Array.isArray(bcRows) ? bcRows[0] : null;
  if (!bc) return { ...out, idle: true };
  out.bid = bc.id;
  out.status = bc.status;
  if (bc.status !== "sending") return { ...out, idle: true };

  // 1) pick candidates, 2) lease them atomically (only rows still pending + free come back)
  const cand =
    (await io.db(
      env,
      `casper_broadcast_targets?broadcast_id=eq.${Number(bc.id)}&status=eq.pending&${bcxFreeFilter(now)}&select=id,error&order=id.asc&limit=${max}`
    )) || [];
  let claimed = [];
  if (cand.length) {
    const ids = cand.map((r) => Number(r.id)).filter(Number.isFinite);
    claimed =
      (await io.db(
        env,
        `casper_broadcast_targets?id=in.(${ids.join(",")})&status=eq.pending&${bcxFreeFilter(now)}&select=${BCX_FIELDS}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ error: bcxLease(now + BCX_LEASE_MS, who, 0) }),
        }
      )) || [];
    // carry the previous attempt count (transient failures) on each row
    const prevById = new Map(cand.map((r) => [Number(r.id), r]));
    claimed = claimed.map((r) => ({ ...r, attempts: bcxLeaseAttempts(prevById.get(Number(r.id))?.error) }));
  }
  out.claimed = claimed.length;

  const res = { sent: [], blocked: new Map(), failed: new Map(), later: [], retry: [] };
  let pauseUntil = 0;
  for (let i = 0; i < claimed.length; i += BCX_WAVE) {
    const wave = claimed.slice(i, i + BCX_WAVE);
    if (pauseUntil) {
      res.later.push(...wave);
      continue;
    }
    await Promise.all(
      wave.map(async (t) => {
        if (pauseUntil) {
          res.later.push(t);
          return;
        }
        const { method, payload } = bcxPayload(bc, t);
        let r;
        try {
          r = await io.tg(env, method, payload);
        } catch (e) {
          r = { ok: false, code: 0, desc: String(e?.message || "network") };
        }
        const kind = bcxClassify(r);
        if (kind === "sent") res.sent.push(t.id);
        else if (kind === "retry_after") {
          const wait = Math.max(1, Math.min(120, Number(r.retry_after || 3)));
          pauseUntil = Math.max(pauseUntil, Date.now() + wait * 1000);
          out.retryAfter = Math.max(out.retryAfter, wait);
          res.later.push(t);
        } else if (kind === "blocked") {
          const k = String(r.desc || "blocked").slice(0, 180);
          if (!res.blocked.has(k)) res.blocked.set(k, []);
          res.blocked.get(k).push(t.id);
        } else if (kind === "transient" && (t.attempts || 0) + 1 < BCX_MAX_ATTEMPTS) {
          res.retry.push(t);
        } else {
          const k = String(r.desc || `error ${r.code || ""}`).slice(0, 180);
          if (!res.failed.has(k)) res.failed.set(k, []);
          res.failed.get(k).push(t.id);
        }
      })
    );
  }

  const tasks = []; // thunks: each write can be run again
  const nowIso = new Date().toISOString();
  if (res.sent.length) {
    tasks.push(() =>
      io.db(env, `casper_broadcast_targets?id=in.(${res.sent.join(",")})`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "sent", sent_at: nowIso, error: null }),
      })
    );
  }
  for (const [desc, ids] of res.blocked) {
    tasks.push(() =>
      io.db(env, `casper_broadcast_targets?id=in.(${ids.join(",")})`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "blocked", error: desc }),
      })
    );
  }
  for (const [desc, ids] of res.failed) {
    tasks.push(() =>
      io.db(env, `casper_broadcast_targets?id=in.(${ids.join(",")})`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "failed", error: desc }),
      })
    );
  }
  if (res.later.length) {
    // 429: keep them pending, leased until Telegram allows sending again.
    const until = Math.max(pauseUntil, Date.now() + 1000);
    tasks.push(() =>
      io.db(env, `casper_broadcast_targets?id=in.(${res.later.map((t) => t.id).join(",")})&status=eq.pending`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ error: bcxLease(until, who, 0) }),
      })
    );
  }
  if (res.retry.length) {
    const byAttempt = new Map();
    for (const t of res.retry) {
      const a = (t.attempts || 0) + 1;
      if (!byAttempt.has(a)) byAttempt.set(a, []);
      byAttempt.get(a).push(t.id);
    }
    for (const [a, ids] of byAttempt) {
      tasks.push(() =>
        io.db(env, `casper_broadcast_targets?id=in.(${ids.join(",")})&status=eq.pending`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ error: bcxLease(Date.now() + bcxBackoffMs(a), who, a) }),
        })
      );
    }
  }
  // Every result write is tried twice: a "sent" mark that never lands would let the lease expire and the row be sent again,
  // a lost "pending" lease would let it be retried too early. Writes are idempotent (same PATCH), so a retry is safe.
  const settled = await Promise.allSettled(
    tasks.map((run) =>
      run().catch(async () => {
        await new Promise((r) => setTimeout(r, 300));
        return run();
      })
    )
  );
  if (settled.some((s) => s.status === "rejected")) out.writeError = true;

  out.sent = res.sent.length;
  out.blocked = [...res.blocked.values()].reduce((n, a) => n + a.length, 0);
  out.failed = [...res.failed.values()].reduce((n, a) => n + a.length, 0);
  out.retried = res.later.length + res.retry.length;

  const remaining = await io
    .count(env, "casper_broadcast_targets", `broadcast_id=eq.${Number(bc.id)}&status=eq.pending`)
    .catch(() => null);
  out.remaining = remaining;
  if (remaining === 0) {
    await bcxPatchBroadcast(env, io, bc.id, { status: "done", finished_at: nowIso, updated_at: nowIso }).catch(() => false);
    out.done = true;
    out.status = "done";
  }
  // When to run the next slice: after a 429 wait, soon when work is flowing, later when every row is leased elsewhere.
  out.waitMs = out.done ? 0 : out.retryAfter ? out.retryAfter * 1000 : out.claimed ? 1000 : 5000;
  return out;
}
// ==== /BC_ENGINE ====

// ==== ADMIN_PRO (generated from _work/admin_pro.js + _work/admin_pro_ui.html; do not edit here) ====
// ============================================================================
// Admin Pro («میز مدیریت کاسپیر») — generated into 3_admin_worker/admin.js by _work/build.py
// ----------------------------------------------------------------------------
//  • Roles: owner (ADMIN_OWNER_ID, else the first id of ADMIN_TELEGRAM_IDS) · admin · support (read-only + feedback).
//    Staff beyond ADMIN_TELEGRAM_IDS live in casper_kv "admin_roles"; the owner manages them in the panel.
//    Every /api/* route is checked here on the server (proGuard), every successful write is audited.
//  • Everything degrades gracefully before RUN_THIS_ADMIN_IN_SUPABASE.sql: aggregates come from small direct
//    queries (bounded: free plan = 50 subrequests per invocation), optional tables are feature-detected.
//  • Global limits / flags: casper_kv "admin_overrides" (non-secret keys only, white-listed with ranges).
//    Per-user AI limits: casper_kv "ulim_map"; bans: casper_kv "ban_list". The bot (admin_overrides.js) and the
//    platform read them (cached ~30 s).
//  • No secret, token, phone number or raw IP ever leaves this file in a response (phones are masked).
// ============================================================================

const PRO_BUILD = "4c9854c5b0";
const PRO_LEVEL = { support: 1, admin: 2, owner: 3 };
const PRO_ROLES_KEY = "admin_roles";
const PRO_OVR_KEY = "admin_overrides";
const PRO_ULIM_KEY = "ulim_map";
const PRO_BAN_KEY = "ban_list";
const PRO_FB_DONE_KEY = "feedback_done";
const PRO_ERR_RING_KEY = "admin_err_ring";
const PRO_TZ_MS = 12_600_000; // Iran: fixed UTC+03:30
const PRO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRO_SUBJECT = /^[a-z][a-z0-9_]{1,23}$/;
const PRO_PAGE = 20;

// White-listed global flags (never secrets). [min, max] for numbers, a list for enums.
const PRO_FLAGS = {
  AI_USER_DAILY: { kind: "int", min: 0, max: 5000, def: 20, label: "پیام هوش کاسپیر در روز (عادی)" },
  AI_PREMIUM_DAILY: { kind: "int", min: 0, max: 5000, def: 80, label: "پیام هوش کاسپیر در روز (پرمیوم)" },
  AI_VOICE_DAILY: { kind: "int", min: 0, max: 500, def: 15, label: "پیام صوتی در روز (عادی)" },
  AI_VOICE_PREMIUM_DAILY: { kind: "int", min: 0, max: 500, def: 60, label: "پیام صوتی در روز (پرمیوم)" },
  AI_TTS_DAILY: { kind: "int", min: 0, max: 500, def: 15, label: "خواندن پاسخ با صدا در روز (عادی)" },
  AI_TTS_PREMIUM_DAILY: { kind: "int", min: 0, max: 500, def: 60, label: "خواندن پاسخ با صدا در روز (پرمیوم)" },
  AI_GLOBAL_DAILY: { kind: "int", min: 1, max: 1000000, def: 240, label: "سقف کل هوش کاسپیر در روز (همه)" },
  INFRA_AI_DAILY: { kind: "int", min: 10, max: 10000000, def: 1500, label: "سقف نگهبان مصرف هوش در روز" },
  FLOOD_PER_MIN: { kind: "int", min: 5, max: 10000, def: 40, label: "سقف پیام هر کاربر در دقیقه (ضد اسپم)" },
  IP_RATE_PER_MIN: { kind: "int", min: 10, max: 100000, def: 120, label: "سقف درخواست هر آی‌پی در دقیقه" },
  COACH_ENABLED: { kind: "enum", values: ["on", "off", "admins"], def: "on", label: "مربی کاسپیر" },
};

// ------------------------------------------------------------------ small helpers
const proDay = (now = Date.now()) => new Date(now + PRO_TZ_MS).toISOString().slice(0, 10);
const proDayStartIso = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - PRO_TZ_MS).toISOString();
const proDaysAgo = (n, now = Date.now()) => proDay(now - n * 86400_000);
const proIsoAgo = (ms) => new Date(Date.now() - ms).toISOString();
function proParse(raw, def) {
  if (raw == null || raw === "") return def;
  if (typeof raw === "object") return raw;
  try {
    const v = JSON.parse(raw);
    return v == null ? def : v;
  } catch {
    return def;
  }
}
function proMissing(e) {
  return !!(e && (e.missingRpc || e.missingTable || e.missingColumn || e.status === 404 || e.pgCode === "PGRST202" || e.pgCode === "42883" || e.pgCode === "PGRST205" || e.pgCode === "42P01" || e.pgCode === "42703"));
}
// a query that may hit an optional table: null on any failure (the panel shows "not installed yet")
async function proTry(p) {
  try {
    return await p;
  } catch {
    return null;
  }
}
function proStrictInt(v, lo, hi) {
  if (typeof v === "string" && /^-?\d{1,12}$/.test(v.trim())) v = Number(v.trim());
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) return null;
  return v;
}
function proFaDigits(s) {
  return String(s == null ? "" : s)
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660));
}
function proQuoteIn(list) {
  return list.map((x) => `"${String(x).replace(/["\\]/g, "")}"`).join(",");
}
function proSafeText(v, max) {
  return String(v == null ? "" : v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, max);
}
async function proBody(request, max = 16384) {
  const parsed = await readJsonBounded(request, max);
  if (!parsed.ok) return { err: jsonErr(parsed.error, parsed.status) };
  const d = parsed.data;
  if (!d || typeof d !== "object" || Array.isArray(d)) return { err: jsonErr("بدنهٔ درخواست نامعتبره.", 400) };
  return { d };
}

// ------------------------------------------------------------------ roles
let proRolesCache = { at: 0, v: null };
function proOwnerId(env) {
  const o = String(env.ADMIN_OWNER_ID || "").trim();
  if (/^\d{1,20}$/.test(o)) return o;
  const ids = allowedAdminIds(env).filter((x) => /^\d{1,20}$/.test(x));
  return ids[0] || null;
}
async function proLoadRoles(env, force = false) {
  const now = Date.now();
  if (!force && proRolesCache.v && now - proRolesCache.at < 20_000) return proRolesCache.v;
  let v = proRolesCache.v || {};
  try {
    const raw = await kvGet(env, PRO_ROLES_KEY);
    const o = proParse(raw, {});
    v = o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    // database hiccup: the last known list (env admins and the owner keep working anyway)
  }
  proRolesCache = { at: now, v };
  return v;
}
// → "owner" | "admin" | "support" | null
async function proRoleOf(env, uid) {
  const id = String(uid || "");
  if (!/^\d{1,20}$/.test(id)) return null;
  if (id === proOwnerId(env)) return "owner";
  const roles = await proLoadRoles(env);
  const r = roles[id];
  if (r && typeof r === "object") {
    if (r.role === "revoked") return null;
    if (r.role === "admin" || r.role === "support") return r.role;
  }
  if (allowedAdminIds(env).includes(id)) return "admin";
  return null;
}
async function proIsStaff(env, uid) {
  return !!(await proRoleOf(env, uid));
}
function proCan(role, need) {
  return (PRO_LEVEL[role] || 0) >= (PRO_LEVEL[need] || 99);
}

// Server-side permission for every /api/* route (classic and pro). Returns a 403 response or null.
const PRO_CLASSIC_RULES = [
  [/^POST \/api\/users\/\d{1,20}\/erase$/, "owner"],
  [/^GET \/api\/export$/, "admin"],
  [/^GET \/api\/broadcasts\/\d+\/export$/, "admin"],
  [/^POST \/api\/users\/\d{1,20}\/reveal$/, "admin"],
  [/^POST \/api\/relay\/\d{1,20}\/reply$/, "support"],
  [/^POST \/api\/users\/\d{1,20}\/message$/, "support"],
  [/^POST \/api\/auth\/totp$/, "support"],
  [/^POST \/api\/maintenance$/, "admin"],
  [/^GET /, "support"],
  [/^POST /, "admin"],
];
function proNeedFor(method, path) {
  if (path.startsWith("/api/pro/")) {
    for (const r of PRO_ROUTES) if (r.m === method && r.re.test(path)) return r.need;
    return "support"; // unknown pro path: the router answers 404
  }
  const key = `${method} ${path}`;
  for (const [re, need] of PRO_CLASSIC_RULES) if (re.test(key)) return need;
  return "owner";
}
function proGuard(admin, method, path) {
  const need = proNeedFor(method, path);
  if (proCan(admin.role, need)) return null;
  return J({ error: "این کار با نقشی که داری مجاز نیست.", forbidden: true, need }, 403);
}

// ------------------------------------------------------------------ audit + error ring
async function proAudit(env, admin, action, targetId, details) {
  await writeAudit(env, admin.label, action, targetId, { role: admin.role, ...(details || {}) }).catch(() => {});
}
async function proRecordError(env, path, e) {
  try {
    const list = proParse(await kvGet(env, PRO_ERR_RING_KEY), []);
    const arr = Array.isArray(list) ? list : [];
    arr.unshift({ at: new Date().toISOString(), path: String(path || "").replace(/\d{5,}/g, ":id").slice(0, 80), msg: String(e?.message || "unknown").slice(0, 160) });
    await kvSet(env, PRO_ERR_RING_KEY, JSON.stringify(arr.slice(0, 30)));
  } catch {}
}

// ------------------------------------------------------------------ overrides (read by the workers)
async function proKvJson(env, key, def) {
  return proParse(await kvGet(env, key).catch(() => null), def);
}
function proOverrideEnv(env, flags) {
  const out = {};
  for (const k of Object.keys(PRO_FLAGS)) {
    const v = flags && flags[k] != null && flags[k] !== "" ? flags[k] : env[k];
    out[k] = v == null ? null : String(v);
  }
  return out;
}
function proEffInt(env, flags, key) {
  const f = PRO_FLAGS[key];
  const raw = flags && flags[key] != null ? flags[key] : env[key];
  const x = parseInt(raw, 10);
  return Number.isFinite(x) ? Math.min(f.max, Math.max(f.min, x)) : f.def;
}
function proEffectiveLimits(env, flags) {
  return {
    chat: proEffInt(env, flags, "AI_USER_DAILY"),
    chat_premium: proEffInt(env, flags, "AI_PREMIUM_DAILY"),
    voice: proEffInt(env, flags, "AI_VOICE_DAILY"),
    voice_premium: proEffInt(env, flags, "AI_VOICE_PREMIUM_DAILY"),
    tts: proEffInt(env, flags, "AI_TTS_DAILY"),
    tts_premium: proEffInt(env, flags, "AI_TTS_PREMIUM_DAILY"),
    global: proEffInt(env, flags, "AI_GLOBAL_DAILY"),
    guard_ai: proEffInt(env, flags, "INFRA_AI_DAILY"),
  };
}

// rate_counters key → { feature, who, day }   (keys built by the bot and the platform)
function proParseAiKey(key) {
  const k = String(key || "");
  let m = k.match(/^ai:bot:(chat|voice):(\d{1,20}):d(\d{4}-\d{2}-\d{2})$/);
  if (m) return { feature: m[1], tg: m[2], day: m[3] };
  m = k.match(/^ai:(u|v|tts|p|photo|img):([0-9a-f-]{36}):d(\d{4}-\d{2}-\d{2})$/i);
  if (m) return { feature: { u: "chat", v: "voice", tts: "tts", p: "photo", photo: "photo", img: "photo" }[m[1].toLowerCase()], uid: m[2].toLowerCase(), day: m[3] };
  m = k.match(/^ai:all:d(\d{4}-\d{2}-\d{2})$/);
  if (m) return { feature: "all", day: m[1] };
  m = k.match(/^ai:ip:[0-9a-f]+:d(\d{4}-\d{2}-\d{2})$/i);
  if (m) return { feature: "guest", day: m[1] };
  return null;
}

// Telegram id → platform account (uuid) through tg_links (optional table)
async function proLinkOf(env, tg) {
  const rows = await proTry(dbRequest(env, `tg_links?tg_id=eq.${encodeURIComponent(tg)}&select=tg_id,user_id,tg_username,language,blocked,created_at,last_seen_at,state&limit=1`));
  return rows && rows[0] ? rows[0] : null;
}

function proMemberView(r, full = false) {
  if (!r) return null;
  const v = {
    telegram_user_id: String(r.telegram_user_id),
    first_name: r.first_name || null,
    username: r.username || null,
    lang: r.lang || null,
    status: r.status || null,
    screening_stage: r.screening_stage || "not_started",
    total_score: Number(r.total_score || 0),
    app_access_granted: !!r.app_access_granted,
    phone: maskPhone(r.phone_number),
    referred_by: r.referred_by || null,
    created_at: r.created_at || null,
    updated_at: r.updated_at || null,
    verified_at: r.verified_at || null,
    admitted_at: r.admitted_at || null,
    policy_accepted_at: r.policy_accepted_at || null,
    session_version: Number(r.session_version || 1),
  };
  if (full) {
    v.screening = {
      goal: r.screening_goal || null,
      motivation: r.screening_motivation || null,
      evidence: r.screening_evidence || null,
      commitment: r.screening_commitment || null,
      signal_score: r.signal_score ?? null,
      ai_score: r.ai_score ?? null,
      ai_verdict: r.ai_verdict || null,
      ai_summary: r.ai_summary || null,
      submitted_at: r.screening_submitted_at || null,
    };
    v.admin_note = r.admin_note || null;
  }
  return v;
}

function proPremiumView(p, now = Date.now()) {
  if (!p) return { active: false, until: null, trial_until: null, trial_days: null, kind: "none" };
  const pu = p.premium_until ? Date.parse(p.premium_until) : 0;
  const tu = p.trial_until ? Date.parse(p.trial_until) : 0;
  const active = pu > now || tu > now;
  return {
    active,
    kind: pu > now ? "paid" : tu > now ? "trial" : "none",
    until: p.premium_until || null,
    trial_until: p.trial_until || null,
    trial_days: p.trial_days ?? null,
    trial_granted_at: p.trial_granted_at || null,
  };
}

// ============================================================================ handlers
async function proMe({ env, admin }) {
  return J({ ok: true, id: admin.id, role: admin.role, owner: admin.role === "owner", build: PRO_BUILD, mfa: !!adminTotpSecret(env) });
}

// ------------------------------------------------------------------ dashboard
async function proDashboard({ env }) {
  const now = Date.now();
  const today = proDay(now);
  const dayStart = proDayStartIso(today);
  const since14 = proDaysAgo(13, now);
  const kv = (await kvGetMany(env, ["infra_watchdog", "maintenance", PRO_OVR_KEY, "backup_last", "bot_last_error", "admin_cron_at", "public_url"]).catch(() => ({}))) || {};
  const flags = proParse(kv[PRO_OVR_KEY], {});
  const L = proEffectiveLimits(env, flags);

  let sql = await dbRpc(env, "admin_pro_dashboard", { p: { day: today } }).catch((e) => (proMissing(e) ? null : null));
  const missing = [];
  let k;
  if (sql && typeof sql === "object" && sql.users_total != null) {
    k = sql;
  } else {
    missing.push("admin_sql");
    const cnt = (t, q) => proTry(dbCount(env, t, q));
    const [usersTotal, newToday, new7, act1, act7, act30, premPaid, premTrial, dlqOutbox, payRows, bank] = await Promise.all([
      cnt("casper_members", ""),
      cnt("casper_members", `created_at=gte.${encodeURIComponent(dayStart)}`),
      cnt("casper_members", `created_at=gte.${encodeURIComponent(proIsoAgo(7 * 86400_000))}`),
      cnt("tg_links", `last_seen_at=gte.${encodeURIComponent(dayStart)}`),
      cnt("tg_links", `last_seen_at=gte.${encodeURIComponent(proIsoAgo(7 * 86400_000))}`),
      cnt("tg_links", `last_seen_at=gte.${encodeURIComponent(proIsoAgo(30 * 86400_000))}`),
      cnt("casper_premium", `premium_until=gt.${encodeURIComponent(new Date(now).toISOString())}`),
      cnt("casper_premium", `trial_until=gt.${encodeURIComponent(new Date(now).toISOString())}`),
      cnt("casper_outbox", "status=eq.failed"),
      proTry(dbRequest(env, "casper_star_payments?select=amount,created_at,refunded_at&order=created_at.desc&limit=2000")),
      proTry(dbRpc(env, "learn_bank_stats", { p: {} })),
    ]);
    let revenue = 0;
    let revenue30 = 0;
    const revDaily = {};
    for (const r of payRows || []) {
      if (r.refunded_at) continue;
      const a = Number(r.amount) || 0;
      revenue += a;
      if (Date.parse(r.created_at) > now - 30 * 86400_000) revenue30 += a;
      const d = proDay(Date.parse(r.created_at));
      if (d >= since14) revDaily[d] = (revDaily[d] || 0) + a;
    }
    const signupRows = await proTry(dbRequest(env, `casper_members?select=created_at&created_at=gte.${encodeURIComponent(proDayStartIso(since14))}&limit=10000`));
    const sDaily = {};
    for (const r of signupRows || []) {
      const d = proDay(Date.parse(r.created_at));
      sDaily[d] = (sDaily[d] || 0) + 1;
    }
    k = {
      users_total: usersTotal,
      new_today: newToday,
      new_7d: new7,
      active_today: act1,
      active_7d: act7,
      active_30d: act30,
      premium_active: premPaid,
      trial_active: premTrial,
      stars_total: payRows ? revenue : null,
      stars_30d: payRows ? revenue30 : null,
      dead_letters_outbox: dlqOutbox,
      bank: bank && typeof bank === "object" ? bank : null,
      series: { signups: sDaily, stars: revDaily, active: null },
    };
  }

  // usage meter (RUN_THIS_INFRA): today's AI calls, cache hits and the 14-day AI series
  const usageRows = await proTry(dbRequest(env, `infra_usage?day=gte.${since14}&select=day,metric,n&limit=2000`));
  const aiDaily = {};
  let aiToday = 0;
  let reqToday = 0;
  let cacheHit = 0;
  let cacheMiss = 0;
  for (const r of usageRows || []) {
    const n = Number(r.n) || 0;
    if (/\.ai$/.test(r.metric)) {
      aiDaily[r.day] = (aiDaily[r.day] || 0) + n;
      if (r.day === today) aiToday += n;
    }
    if (r.day === today && /\.req$/.test(r.metric)) reqToday += n;
    if (r.day === today && /\.aiqhit$/.test(r.metric)) cacheHit += n;
    if (r.day === today && /\.aiqmiss$/.test(r.metric)) cacheMiss += n;
  }
  if (!usageRows) missing.push("infra_sql");
  const allRow = await proTry(dbRequest(env, `rate_counters?key=eq.${encodeURIComponent(`ai:all:d${today}`)}&select=n&limit=1`));
  const aiAllCounter = allRow && allRow[0] ? Number(allRow[0].n) || 0 : null;
  const infra = await proTry(dbRpc(env, "infra_admin_stats", { p: {} }));

  // the bot's own health (dispatcher dead letters) — one short call, never blocks the dashboard
  const bot = await proFetchJson(proBotUrl(env, kv), "/health", env, 3500, { adminHealth: true });
  const wd = proParse(kv.infra_watchdog, null);
  const mt = proParse(kv.maintenance, null);
  const mtOn = !!(mt && mt.on === true && Number(mt.until) > now);
  const backup = proParse(kv.backup_last, null);

  return J({
    ok: true,
    at: new Date(now).toISOString(),
    day: today,
    missing,
    kpi: {
      users_total: k.users_total ?? null,
      new_today: k.new_today ?? null,
      new_7d: k.new_7d ?? null,
      active_today: k.active_today ?? null,
      active_7d: k.active_7d ?? null,
      active_30d: k.active_30d ?? null,
      premium_active: k.premium_active ?? null,
      trial_active: k.trial_active ?? null,
      stars_total: k.stars_total ?? null,
      stars_30d: k.stars_30d ?? null,
      ai_today: usageRows ? aiToday : aiAllCounter,
      ai_counter_today: aiAllCounter,
      ai_quota: L.guard_ai,
      ai_global_cap: L.global,
      requests_today: usageRows ? reqToday : null,
      cache_hits: cacheHit,
      cache_misses: cacheMiss,
      cache_hit_rate: cacheHit + cacheMiss > 0 ? Math.round((cacheHit / (cacheHit + cacheMiss)) * 1000) / 10 : null,
      errors_today: infra && infra.client_errors_today != null ? Number(infra.client_errors_today) : null,
      errors_7d: infra && infra.client_errors_7d != null ? Number(infra.client_errors_7d) : null,
      dead_letters: (Number(k.dead_letters_outbox) || 0) + (Number(bot?.edge_dispatcher?.dead_letters) || 0),
      dead_letters_outbox: k.dead_letters_outbox ?? null,
      dead_letters_dispatcher: bot?.edge_dispatcher?.dead_letters ?? null,
      bank_total: k.bank ? Number(k.bank.total) || 0 : null,
      bank_by_subject: k.bank ? k.bank.by_subject || {} : null,
    },
    watchdog: wd ? { last_run: wd.last_run ? new Date(wd.last_run).toISOString() : null, problems: Object.keys(wd.problems || {}) } : null,
    maintenance: { on: mtOn, until: mtOn ? new Date(Number(mt.until)).toISOString() : null },
    backup: backup && typeof backup === "object" ? { ok: backup.ok !== false, at: backup.at || null } : null,
    bot: bot ? { ok: bot.ok !== false, mode: bot.mode || null, runtime: bot.runtime || null } : null,
    series: {
      days: proDayList(since14, today),
      signups: k.series?.signups || {},
      stars: k.series?.stars || {},
      active: k.series?.active || null,
      ai: aiDaily,
    },
  });
}
function proDayList(from, to) {
  const out = [];
  let t = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let i = 0; t <= end && i < 400; i++, t += 86400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
function proBotUrl(env, kv) {
  const u = String((kv && kv.public_url) || env.BOT_PUBLIC_URL || "").trim();
  return u.startsWith("https://") ? u.replace(/\/$/, "") : "";
}
async function proFetchJson(base, path, env, ms = 4000, opts = {}) {
  if (!base) return null;
  try {
    const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
    const headers = {};
    if (env && env.ENGINEER_TOKEN) headers["x-caspier-engineer"] = String(env.ENGINEER_TOKEN);
    // the bot's /health shows its details only to the engineer header or to this panel's 60-second signed token
    if (opts.adminHealth && env && env.ADMIN_SESSION_SECRET && String(env.ADMIN_SESSION_SECRET).length >= 32 && typeof signToken === "function") {
      try {
        headers["X-Admin-Sync"] = await signToken(env.ADMIN_SESSION_SECRET, { k: "admin_health", e: Math.floor(Date.now() / 1000) + 60 });
      } catch {}
    }
    const r = await fetch(base + path, { headers, ...(sig ? { signal: sig } : {}) });
    const d = await r.json().catch(() => null);
    return d && typeof d === "object" ? { ...d, _status: r.status } : { ok: false, _status: r.status };
  } catch {
    return { ok: false, unreachable: true };
  }
}

// ------------------------------------------------------------------ users
function proUserSearchFilter(qRaw) {
  const q = proFaDigits(String(qRaw || "")).trim().slice(0, 60);
  if (!q) return "";
  const digits = q.replace(/[\s\-()+]/g, "");
  if (/^\d{4,20}$/.test(digits)) {
    let phone = digits;
    if (phone.startsWith("0098")) phone = phone.slice(4);
    else if (phone.startsWith("98") && phone.length >= 12) phone = phone.slice(2);
    else if (phone.startsWith("0")) phone = phone.slice(1);
    const parts = [`telegram_user_id.eq.${digits}`];
    if (phone.length >= 4) parts.push(`phone_number.ilike.${encodeURIComponent(`*${phone}*`)}`);
    return `or=(${parts.join(",")})`;
  }
  const safe = q.replace(/^@/, "").replace(/[^a-zA-Z0-9\u0600-\u06FF\u200c\s_.-]/g, "").slice(0, 40);
  if (!safe) return "";
  const pat = encodeURIComponent(`*${safe}*`);
  return `or=(first_name.ilike.${pat},username.ilike.${pat})`;
}

async function proUsers({ env, url }) {
  const page = proStrictInt(url.searchParams.get("page") || "0", 0, 5000);
  if (page === null) return jsonErr("شمارهٔ صفحه نامعتبره.", 400);
  const filter = url.searchParams.get("filter") || "";
  if (filter && !["access", "premium", "banned", "verified", "pending", "declined"].includes(filter)) return jsonErr("فیلتر نامعتبره.", 400);
  const parts = [];
  const s = proUserSearchFilter(url.searchParams.get("q"));
  if (s) parts.push(s);
  if (filter === "access") parts.push("app_access_granted=is.true");
  if (filter === "verified") parts.push("status=eq.verified");
  if (filter === "declined") parts.push("status=eq.declined");
  if (filter === "pending") parts.push("status=in.(invited,awaiting_contact,awaiting_otp)");
  const ban = await proKvJson(env, PRO_BAN_KEY, {});
  let idSet = null;
  if (filter === "banned") idSet = Object.keys(ban || {}).filter((x) => /^\d{1,20}$/.test(x)).slice(0, 300);
  if (filter === "premium") {
    const nowIso = encodeURIComponent(new Date().toISOString());
    const rows = (await proTry(dbRequest(env, `casper_premium?or=(premium_until.gt.${nowIso},trial_until.gt.${nowIso})&select=tg_id&limit=300`))) || [];
    idSet = rows.map((r) => String(r.tg_id)).filter((x) => /^\d{1,20}$/.test(x));
  }
  if (idSet) {
    if (!idSet.length) return J({ total: 0, page, page_size: PRO_PAGE, rows: [] });
    parts.push(`telegram_user_id=in.(${idSet.join(",")})`);
  }
  const q = parts.join("&");
  const [total, rows] = await Promise.all([
    dbCount(env, "casper_members", q).catch(() => null),
    dbRequest(env, `casper_members?${q ? q + "&" : ""}select=*&order=created_at.desc&limit=${PRO_PAGE}&offset=${page * PRO_PAGE}`),
  ]);
  const ids = (rows || []).map((r) => String(r.telegram_user_id));
  let prem = {};
  let seen = {};
  if (ids.length) {
    const [p, l] = await Promise.all([
      proTry(dbRequest(env, `casper_premium?tg_id=in.(${proQuoteIn(ids)})&select=tg_id,premium_until,trial_until`)),
      proTry(dbRequest(env, `tg_links?tg_id=in.(${ids.join(",")})&select=tg_id,last_seen_at,blocked`)),
    ]);
    for (const r of p || []) prem[String(r.tg_id)] = proPremiumView(r);
    for (const r of l || []) seen[String(r.tg_id)] = r;
  }
  return J({
    total,
    page,
    page_size: PRO_PAGE,
    rows: (rows || []).map((r) => {
      const id = String(r.telegram_user_id);
      return {
        ...proMemberView(r),
        premium: prem[id] ? prem[id].kind : "none",
        last_seen_at: seen[id]?.last_seen_at || null,
        bot_blocked: !!seen[id]?.blocked,
        banned: !!(ban && ban[id]),
      };
    }),
  });
}

async function proUserDetailData(env, id, { forExport = false } = {}) {
  const member = await dbGetUserAdmin(env, id).catch(() => null);
  if (!member) return null;
  const link = await proLinkOf(env, id);
  const uid = link && PRO_UUID.test(String(link.user_id || "")) ? String(link.user_id) : null;
  const since = proDaysAgo(13);
  const kv = (await kvGetMany(env, [PRO_OVR_KEY, PRO_ULIM_KEY, PRO_BAN_KEY, `gfx:${id}`, `graphics:${id}`]).catch(() => ({}))) || {};
  const flags = proParse(kv[PRO_OVR_KEY], {});
  const ulim = proParse(kv[PRO_ULIM_KEY], {});
  const ban = proParse(kv[PRO_BAN_KEY], {});
  const lim = forExport ? 1000 : 20;
  const [prem, pays, medals, coach, feedback, audit, botCounters, user, sessions, lstate, exams, attemptsN, correctN, reports, appCounters, learnSql] = await Promise.all([
    proTry(dbRequest(env, `casper_premium?tg_id=eq.${encodeURIComponent(id)}&select=*`)),
    proTry(dbRequest(env, `casper_star_payments?tg_id=eq.${encodeURIComponent(id)}&select=charge_id,amount,currency,days,created_at,refunded_at,refunded_by&order=created_at.desc&limit=50`)),
    proTry(dbRpc(env, "caspier_member_medals", { p: { tg_id: id } })),
    proTry(dbRequest(env, `coach_profiles?tg_id=eq.${encodeURIComponent(id)}&select=enabled,onboarded,stopped,admin_blocked,paused_until,profile,last_sent_at,last_engaged_at,next_at`)),
    proTry(dbRequest(env, `casper_feedback?telegram_user_id=eq.${encodeURIComponent(id)}&select=id,text,created_at&order=created_at.desc&limit=${lim}`)),
    proTry(dbRequest(env, `casper_audit_log?target_id=eq.${encodeURIComponent(id)}&select=id,admin_email,action,details,created_at&order=id.desc&limit=${forExport ? 200 : 30}`)),
    proTry(dbRequest(env, `rate_counters?key=like.ai:bot:*:${encodeURIComponent(id)}:d*&select=key,n,updated_at&order=updated_at.desc&limit=200`)),
    uid ? proTry(dbRequest(env, `users?id=eq.${uid}&select=id,phone_mask,created_at,last_login_at`)) : null,
    uid ? proTry(dbRequest(env, `sessions?user_id=eq.${uid}&select=id,device,created_at,last_seen_at,expires_at,revoked_at&order=last_seen_at.desc&limit=${lim}`)) : null,
    uid ? proTry(dbRequest(env, `learn_state?user_id=eq.${uid}&select=version,data,updated_at`)) : null,
    uid ? proTry(dbRequest(env, `learn_exams?user_id=eq.${uid}&select=id,subject,started_at,submitted_at,score_pct,duration_sec&order=started_at.desc&limit=${lim}`)) : null,
    uid ? proTry(dbCount(env, "learn_attempts", `user_id=eq.${uid}`)) : null,
    uid ? proTry(dbCount(env, "learn_attempts", `user_id=eq.${uid}&correct=is.true`)) : null,
    uid ? proTry(dbRequest(env, `learn_reports?user_id=eq.${uid}&select=id,question_id,reason,note,status,created_at&order=created_at.desc&limit=${lim}`)) : null,
    uid ? proTry(dbRequest(env, `rate_counters?key=like.ai:*:${uid}:d*&select=key,n,updated_at&order=updated_at.desc&limit=200`)) : null,
    uid ? proTry(dbRpc(env, "admin_pro_user_learning", { p: { user_id: uid, since } })) : null,
  ]);

  // AI usage per day and feature (Tehran days)
  const usage = {};
  for (const r of [...(botCounters || []), ...(appCounters || [])]) {
    const k = proParseAiKey(r.key);
    if (!k || !k.feature || k.feature === "all" || k.feature === "guest") continue;
    if (!usage[k.day]) usage[k.day] = { chat: 0, voice: 0, photo: 0, tts: 0 };
    usage[k.day][k.feature] = (usage[k.day][k.feature] || 0) + (Number(r.n) || 0);
  }
  const today = proDay();
  const p = proPremiumView(prem && prem[0]);
  const L = proEffectiveLimits(env, flags);
  const u = ulim && ulim[id] && typeof ulim[id] === "object" ? ulim[id] : {};
  const limits = {
    chat: { base: p.active ? L.chat_premium : L.chat, override: Number.isInteger(u.chat) ? u.chat : null },
    voice: { base: p.active ? L.voice_premium : L.voice, override: Number.isInteger(u.voice) ? u.voice : null },
    tts: { base: p.active ? L.tts_premium : L.tts, override: Number.isInteger(u.tts) ? u.tts : null },
  };

  // learning summary: mastery / streak from the learner model (shape is the platform's; only numbers are passed on)
  const ls = lstate && lstate[0] ? lstate[0] : null;
  const learn = proLearnSummary(ls && ls.data);
  // graphics level (feature-detected: written by the app / bot when that feature ships)
  const uiG = ls && ls.data && ls.data.ui && ls.data.ui.gfx && typeof ls.data.ui.gfx === "object" ? ls.data.ui.gfx : null; // platform v16 graphics memory
  const gfx =
    (uiG ? { pick: String(uiG.pick || "auto"), devices: (Array.isArray(uiG.dev) ? uiG.dev : []).slice(0, 6).map((d) => ({ tier: String((d && d.t) || ""), at: d && d.at ? new Date(Number(d.at)).toISOString() : null })) } : null) ??
    proParse(kv[`gfx:${id}`], null) ??
    proParse(kv[`graphics:${id}`], null) ??
    (link && link.state && (link.state.gfx ?? link.state.graphics)) ??
    (ls && ls.data && (ls.data.graphics ?? ls.data.gfx ?? (ls.data.settings && (ls.data.settings.graphics ?? ls.data.settings.gfx)))) ??
    null;

  const pays2 = pays || [];
  return {
    member: proMemberView(member, true),
    link: link
      ? { linked: !!uid, platform_user: uid ? uid.slice(0, 8) : null, tg_username: link.tg_username || null, language: link.language || null, bot_blocked: !!link.blocked, created_at: link.created_at, last_seen_at: link.last_seen_at }
      : null,
    platform: user && user[0] ? { created_at: user[0].created_at, last_login_at: user[0].last_login_at, phone_mask: user[0].phone_mask || null } : null,
    premium: p,
    payments: pays2.map((x) => ({ charge_id: x.charge_id, amount: x.amount, days: x.days, created_at: x.created_at, refunded_at: x.refunded_at, refunded_by: x.refunded_by })),
    stars_paid: pays2.filter((x) => !x.refunded_at).reduce((n, x) => n + (Number(x.amount) || 0), 0),
    medals: medals && typeof medals === "object" ? medals : null,
    ai: { today: usage[today] || { chat: 0, voice: 0, photo: 0, tts: 0 }, by_day: usage, limits },
    learning: {
      attempts: attemptsN,
      correct: correctN,
      accuracy: attemptsN ? Math.round(((correctN || 0) / attemptsN) * 100) : null,
      summary: learn,
      by_subject: learnSql && learnSql.by_subject ? learnSql.by_subject : null,
      daily: learnSql && learnSql.daily ? learnSql.daily : null,
      updated_at: ls ? ls.updated_at : null,
    },
    exams: (exams || []).map((e) => ({ id: String(e.id).slice(0, 8), subject: e.subject, started_at: e.started_at, submitted_at: e.submitted_at, score_pct: e.score_pct, duration_sec: e.duration_sec })),
    coach: coach && coach[0] ? coach[0] : null,
    feedback: feedback || [],
    reports: reports || [],
    sessions: (sessions || []).map((s) => ({ id: String(s.id).slice(0, 8), device: s.device || "", created_at: s.created_at, last_seen_at: s.last_seen_at, expires_at: s.expires_at, revoked: !!s.revoked_at, active: !s.revoked_at && Date.parse(s.expires_at) > Date.now() })),
    graphics: gfx,
    ban: ban && ban[id] ? { reason: ban[id].reason || "", at: ban[id].at || null, by: ban[id].by || null } : null,
    audit: audit || [],
    _uid: uid,
  };
}

function proLearnSummary(data) {
  if (!data || typeof data !== "object") return null;
  const out = {};
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  for (const k of ["streak", "bestStreak", "xp", "level", "studyMinutes", "minutes", "answered", "correct", "goal"]) {
    if (num(data[k]) !== null) out[k] = data[k];
  }
  const m = data.mastery || data.topics || null;
  if (m && typeof m === "object") {
    const list = [];
    for (const [topic, v] of Object.entries(m).slice(0, 80)) {
      const val = typeof v === "number" ? v : v && typeof v === "object" ? num(v.mastery) ?? num(v.p) ?? num(v.score) : null;
      if (val !== null) list.push({ topic: String(topic).slice(0, 40), mastery: Math.round((val > 1 ? val : val * 100) * 10) / 10 });
    }
    list.sort((a, b) => a.mastery - b.mastery);
    out.mastery = list.slice(0, 40);
  }
  return Object.keys(out).length ? out : null;
}

async function proUserDetail({ env, params }) {
  const d = await proUserDetailData(env, params[0]);
  if (!d) return jsonErr("کاربر پیدا نشد.", 404);
  delete d._uid;
  return J({ ok: true, ...d });
}

async function proUserExport({ env, params, admin }) {
  const d = await proUserDetailData(env, params[0], { forExport: true });
  if (!d) return jsonErr("کاربر پیدا نشد.", 404);
  const uid = d._uid;
  delete d._uid;
  let attempts = null;
  if (uid) attempts = await proTry(dbRequest(env, `learn_attempts?user_id=eq.${uid}&select=subject,topic,concept,mode,picked,correct,elapsed_ms,created_at&order=created_at.desc&limit=2000`));
  const body = JSON.stringify({ exported_at: new Date().toISOString(), exported_by_role: admin.role, user: d, learn_attempts: attempts }, null, 2);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="caspier-user-${params[0]}.json"`,
      "Cache-Control": "no-store",
    },
  });
}

async function proRequireMember(env, id) {
  const rows = await dbRequest(env, `casper_members?telegram_user_id=eq.${encodeURIComponent(id)}&select=telegram_user_id,first_name,app_access_granted,session_version,admitted_at`);
  return rows && rows[0] ? rows[0] : null;
}
async function proRevokeSessions(env, id) {
  const link = await proLinkOf(env, id);
  const uid = link && PRO_UUID.test(String(link.user_id || "")) ? String(link.user_id) : null;
  let revoked = 0;
  if (uid) {
    const rows = await proTry(
      dbRequest(env, `sessions?user_id=eq.${uid}&revoked_at=is.null`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ revoked_at: new Date().toISOString() }),
      })
    );
    revoked = Array.isArray(rows) ? rows.length : 0;
  }
  return { uid, revoked };
}

async function proUserAccess({ request, env, params }) {
  const id = params[0];
  const { d, err } = await proBody(request, 1024);
  if (err) return err;
  if (typeof d.grant !== "boolean") return jsonErr("مقدار grant باید true یا false باشه.", 400);
  const m = await proRequireMember(env, id);
  if (!m) return jsonErr("کاربر پیدا نشد.", 404);
  const patch = { app_access_granted: d.grant, updated_at: new Date().toISOString() };
  if (d.grant && !m.admitted_at) patch.admitted_at = new Date().toISOString();
  if (!d.grant) patch.session_version = Number(m.session_version || 1) + 1;
  await dbPatchUserAdmin(env, id, patch);
  let revoked = 0;
  if (!d.grant) revoked = (await proRevokeSessions(env, id)).revoked;
  const res = J({ ok: true, app_access_granted: d.grant, sessions_revoked: revoked });
  proDetails.set(res, { grant: d.grant });
  return res;
}

async function proUserPremium({ request, env, params }) {
  const id = params[0];
  const { d, err } = await proBody(request, 1024);
  if (err) return err;
  const action = d.action;
  if (!["grant", "extend", "revoke"].includes(action)) return jsonErr("کار نامعتبره (grant / extend / revoke).", 400);
  const days = action === "revoke" ? 0 : proStrictInt(d.days, 1, 366);
  if (days === null) return jsonErr("تعداد روز باید بین ۱ تا ۳۶۶ باشه.", 400);
  if (!(await proRequireMember(env, id))) return jsonErr("کاربر پیدا نشد.", 404);
  const cur = (await dbRequest(env, `casper_premium?tg_id=eq.${encodeURIComponent(id)}&select=*`).catch((e) => {
    if (proMissing(e)) throw Object.assign(new Error("جدول پرمیوم هنوز ساخته نشده (اسکریپت پلتفرم رو اجرا کن)."), { status: 409 });
    throw e;
  })) || [];
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  let row;
  if (action === "revoke") {
    row = { tg_id: id, premium_until: nowIso, updated_at: nowIso };
    if (cur[0] && cur[0].trial_until && Date.parse(cur[0].trial_until) > now) row.trial_until = nowIso;
  } else {
    const base = cur[0] && cur[0].premium_until && Date.parse(cur[0].premium_until) > now ? Date.parse(cur[0].premium_until) : now;
    row = { tg_id: id, premium_until: new Date(base + days * 86400_000).toISOString(), updated_at: nowIso };
  }
  const out = await dbRequest(env, "casper_premium?on_conflict=tg_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(row),
  });
  const res = J({ ok: true, premium: proPremiumView(Array.isArray(out) ? out[0] : row), note: "ربات تا چند دقیقه وضعیت تازه رو می‌بینه." });
  proDetails.set(res, { action, days });
  return res;
}

async function proUserQuotaReset({ env, params }) {
  const id = params[0];
  if (!(await proRequireMember(env, id))) return jsonErr("کاربر پیدا نشد.", 404);
  const day = proDay();
  const link = await proLinkOf(env, id);
  const uid = link && PRO_UUID.test(String(link.user_id || "")) ? String(link.user_id) : null;
  const keys = [`ai:bot:chat:${id}:d${day}`, `ai:bot:voice:${id}:d${day}`];
  if (uid) for (const p of ["u", "v", "tts", "p"]) keys.push(`ai:${p}:${uid}:d${day}`);
  const del = await proTry(
    dbRequest(env, `rate_counters?key=in.(${proQuoteIn(keys)})`, { method: "DELETE", headers: { Prefer: "return=representation" } })
  );
  const res = J({ ok: true, cleared: Array.isArray(del) ? del.length : 0, day });
  proDetails.set(res, { day });
  return res;
}

async function proKvMapUpdate(env, key, fn, cap = 5000) {
  const cur = await proKvJson(env, key, {});
  const map = cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {};
  fn(map);
  const keys = Object.keys(map);
  if (keys.length > cap) return { error: "فهرست خیلی بزرگ شده؛ اول چندتا رو پاک کن." };
  await kvSet(env, key, JSON.stringify(map));
  return { map };
}

async function proUserLimits({ request, env, params }) {
  const id = params[0];
  const { d, err } = await proBody(request, 1024);
  if (err) return err;
  const next = {};
  for (const k of ["chat", "voice", "tts"]) {
    if (!(k in d) || d[k] === null || d[k] === "") continue;
    const v = proStrictInt(d[k], 0, k === "chat" ? 5000 : 500);
    if (v === null) return jsonErr(`مقدار ${k} نامعتبره.`, 400);
    next[k] = v;
  }
  if (!(await proRequireMember(env, id))) return jsonErr("کاربر پیدا نشد.", 404);
  const r = await proKvMapUpdate(env, PRO_ULIM_KEY, (map) => {
    if (Object.keys(next).length) map[id] = { ...next, at: new Date().toISOString() };
    else delete map[id];
  });
  if (r.error) return jsonErr(r.error, 409);
  const res = J({ ok: true, limits: Object.keys(next).length ? next : null });
  proDetails.set(res, { limits: next });
  return res;
}

async function proUserBan({ request, env, params, admin }) {
  const id = params[0];
  const { d, err } = await proBody(request, 2048);
  if (err) return err;
  if (typeof d.ban !== "boolean") return jsonErr("مقدار ban باید true یا false باشه.", 400);
  const reason = proSafeText(d.reason, 200);
  if (d.ban && reason.length < 3) return jsonErr("دلیل مسدودسازی رو بنویس (حداقل ۳ نویسه).", 400);
  if (d.ban && (await proRoleOf(env, id))) return jsonErr("اعضای تیم مدیریت رو نمی‌شه مسدود کرد.", 409);
  const m = await proRequireMember(env, id);
  if (!m) return jsonErr("کاربر پیدا نشد.", 404);
  let prev = null;
  const r = await proKvMapUpdate(env, PRO_BAN_KEY, (map) => {
    prev = map[id] || null;
    if (d.ban) map[id] = { reason, at: new Date().toISOString(), by: `tg:${admin.id}`, had_access: prev ? !!prev.had_access : !!m.app_access_granted };
    else delete map[id];
  });
  if (r.error) return jsonErr(r.error, 409);
  let revoked = 0;
  if (d.ban) {
    await dbPatchUserAdmin(env, id, { app_access_granted: false, session_version: Number(m.session_version || 1) + 1, updated_at: new Date().toISOString() });
    revoked = (await proRevokeSessions(env, id)).revoked;
  } else if (prev && prev.had_access) {
    await dbPatchUserAdmin(env, id, { app_access_granted: true, updated_at: new Date().toISOString() });
  }
  const res = J({ ok: true, banned: d.ban, sessions_revoked: revoked, access_restored: !d.ban && !!(prev && prev.had_access) });
  proDetails.set(res, { ban: d.ban, reason });
  return res;
}

async function proUserMessage({ request, env, params, admin, ctx }) {
  return apiUserMessage(request, env, params[0], admin, ctx);
}

async function proUserLogout({ env, params }) {
  const id = params[0];
  const m = await proRequireMember(env, id);
  if (!m) return jsonErr("کاربر پیدا نشد.", 404);
  await dbPatchUserAdmin(env, id, { session_version: Number(m.session_version || 1) + 1, updated_at: new Date().toISOString() });
  const { revoked } = await proRevokeSessions(env, id);
  const res = J({ ok: true, sessions_revoked: revoked });
  proDetails.set(res, { revoked });
  return res;
}

async function proUserDelete({ request, env, params, admin }) {
  const id = params[0];
  const { d, err } = await proBody(request, 1024);
  if (err) return err;
  if (String(d.confirm_id || "") !== id || d.confirm !== "حذف") return jsonErr("برای حذف، شناسهٔ کاربر و کلمهٔ «حذف» رو دقیق وارد کن.", 400);
  if (await proRoleOf(env, id)) return jsonErr("حساب اعضای تیم مدیریت از اینجا حذف نمی‌شه.", 409);
  if (!(await proRequireMember(env, id))) return jsonErr("کاربر پیدا نشد.", 404);
  const link = await proLinkOf(env, id);
  const uid = link && PRO_UUID.test(String(link.user_id || "")) ? String(link.user_id) : null;
  const erased = await apiUserErase(env, id, admin);
  if (erased.status >= 400) return erased;
  const extra = await Promise.all([
    proTry(dbRequest(env, `coach_profiles?tg_id=eq.${encodeURIComponent(id)}`, { method: "DELETE" })),
    uid ? proTry(dbRpc(env, "account_delete", { p: { user_id: uid } })) : null,
    proKvMapUpdate(env, PRO_ULIM_KEY, (map) => delete map[id]).catch(() => null),
  ]);
  const res = J({ ok: true, platform_deleted: !!(uid && extra[1]) });
  proDetails.set(res, { platform: !!uid });
  return res;
}

// ------------------------------------------------------------------ usage & costs
const PRO_LIMIT_HINTS = [
  [/^ip:otpreq:/, 20, "درخواست کد ورود (آی‌پی)"],
  [/^ip:otpver:/, 60, "بررسی کد ورود (آی‌پی)"],
  [/^ph:otpver:/, 30, "بررسی کد ورود (شماره)"],
  [/^ip:ai:/, 30, "هوش کاسپیر (آی‌پی)"],
  [/^ip:tgstart:/, 12, "ورود تلگرامی (آی‌پی)"],
  [/^ip:tgpoll:/, 400, "انتظار ورود تلگرامی (آی‌پی)"],
  [/^ip:tgweb:/, 40, "ورود از مینی‌اپ (آی‌پی)"],
  [/^ip:setup:/, 8, "صفحهٔ راه‌اندازی (آی‌پی)"],
  [/^tg:poll:/, 260, "انتظار ورود تلگرامی"],
  [/^tg:\d/, 30, "پیام ربات به پلتفرم"],
  [/^learn:q:/, 150, "گرفتن سؤال"],
  [/^learn:a:/, 200, "ثبت جواب"],
  [/^learn:exam:/, 40, "ساخت آزمون"],
  [/^learn:examsub:/, 60, "ثبت آزمون"],
  [/^learn:search:/, 60, "جست‌وجوی درس"],
  [/^learn:report:/, 30, "گزارش اشتباه"],
  [/^stars:inv:/, 10, "ساخت صورتحساب ستاره"],
  [/^sync:/, 20, "همگام‌سازی"],
  [/^panel:/, 30, "پنل"],
  [/^cerr:ip:/, 30, "گزارش خطای برنامه (آی‌پی)"],
];
function proLimitHint(key) {
  for (const [re, max, label] of PRO_LIMIT_HINTS) if (re.test(key)) return { max, label };
  return null;
}
function proMaskKey(key) {
  // hashes / uuids are cut short; Telegram ids stay (they are not secret, admins see them anyway)
  return String(key).replace(/[0-9a-f]{20,}/gi, (h) => h.slice(0, 6) + "…").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{23,}/gi, (u) => u.slice(0, 8) + "…");
}

async function proUsage({ env, url }) {
  const days = proStrictInt(url.searchParams.get("days") || "7", 1, 30);
  if (days === null) return jsonErr("بازهٔ روز نامعتبره.", 400);
  const today = proDay();
  const since = proDaysAgo(days - 1);
  const flags = await proKvJson(env, PRO_OVR_KEY, {});
  const L = proEffectiveLimits(env, flags);
  const [usageRows, todayCounters, recent] = await Promise.all([
    proTry(dbRequest(env, `infra_usage?day=gte.${since}&select=day,metric,n&order=day.asc&limit=3000`)),
    proTry(dbRequest(env, `rate_counters?key=like.ai:*:d${today}&select=key,n&order=n.desc&limit=1000`)),
    proTry(dbRequest(env, `rate_counters?updated_at=gte.${encodeURIComponent(proIsoAgo(3600_000))}&key=not.like.ai:*&select=key,n,updated_at&order=n.desc&limit=60`)),
  ]);
  // per-feature today + top users
  const feature = { chat: 0, voice: 0, photo: 0, tts: 0, guest: 0 };
  const perUser = {};
  let all = null;
  for (const r of todayCounters || []) {
    const k = proParseAiKey(r.key);
    if (!k) continue;
    const n = Number(r.n) || 0;
    if (k.feature === "all") {
      all = n;
      continue;
    }
    feature[k.feature] = (feature[k.feature] || 0) + n;
    const who = k.tg ? `tg:${k.tg}` : k.uid ? `u:${k.uid}` : null;
    if (!who) continue;
    if (!perUser[who]) perUser[who] = { chat: 0, voice: 0, photo: 0, tts: 0, total: 0 };
    perUser[who][k.feature] = (perUser[who][k.feature] || 0) + n;
    perUser[who].total += n;
  }
  const top = Object.entries(perUser)
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 20);
  const uuids = top.map(([w]) => w).filter((w) => w.startsWith("u:")).map((w) => w.slice(2));
  const links = uuids.length ? (await proTry(dbRequest(env, `tg_links?user_id=in.(${uuids.join(",")})&select=tg_id,user_id`))) || [] : [];
  const tgOf = {};
  for (const l of links) tgOf[String(l.user_id).toLowerCase()] = String(l.tg_id);
  const tgIds = [...new Set(top.map(([w]) => (w.startsWith("tg:") ? w.slice(3) : tgOf[w.slice(2)])).filter(Boolean))];
  const names = tgIds.length ? (await proTry(dbRequest(env, `casper_members?telegram_user_id=in.(${tgIds.join(",")})&select=telegram_user_id,first_name,username`))) || [] : [];
  const nameOf = {};
  for (const n of names) nameOf[String(n.telegram_user_id)] = n;
  const topUsers = top.map(([w, v]) => {
    const tg = w.startsWith("tg:") ? w.slice(3) : tgOf[w.slice(2)] || null;
    return { tg_id: tg, name: tg && nameOf[tg] ? nameOf[tg].first_name || nameOf[tg].username || null : null, ...v };
  });

  // series by metric family
  const series = {};
  const metricsToday = {};
  for (const r of usageRows || []) {
    const fam = String(r.metric).split(".")[1] || r.metric;
    if (!series[fam]) series[fam] = {};
    series[fam][r.day] = (series[fam][r.day] || 0) + (Number(r.n) || 0);
    if (r.day === today) metricsToday[r.metric] = Number(r.n) || 0;
  }
  const sum = (re) => Object.entries(metricsToday).reduce((n, [k, v]) => (re.test(k) ? n + v : n), 0);
  const reqCap = proStrictInt(String(env.INFRA_REQUESTS_DAILY || "100000"), 100, 100_000_000) || 100_000;
  const warnPct = proStrictInt(String(env.INFRA_WARN_PCT || "80"), 10, 99) || 80;
  const degradePct = proStrictInt(String(env.INFRA_DEGRADE_PCT || "95"), 20, 100) || 95;
  const aiUsed = sum(/\.ai$/);
  const reqUsed = sum(/\.req$/);
  const ratio = { ai: L.guard_ai ? aiUsed / L.guard_ai : 0, requests: reqCap ? reqUsed / reqCap : 0 };
  const guard = {
    ai: { used: aiUsed, cap: L.guard_ai, pct: Math.round(ratio.ai * 1000) / 10, state: ratio.ai >= degradePct / 100 ? "degrade" : ratio.ai >= warnPct / 100 ? "warn" : "ok" },
    requests: { used: reqUsed, cap: reqCap, pct: Math.round(ratio.requests * 1000) / 10, state: ratio.requests >= degradePct / 100 ? "degrade" : ratio.requests >= warnPct / 100 ? "warn" : "ok" },
    ai_global: { used: all, cap: L.global },
    warn_pct: warnPct,
    degrade_pct: degradePct,
  };
  const hits = (recent || []).map((r) => {
    const h = proLimitHint(r.key);
    return { key: proMaskKey(r.key), n: Number(r.n) || 0, label: h ? h.label : null, max: h ? h.max : null, at_limit: !!(h && Number(r.n) >= h.max), ip: /^ip:|^cerr:ip:/.test(r.key), at: r.updated_at };
  });
  return J({
    ok: true,
    day: today,
    days: proDayList(since, today),
    missing: [...(usageRows ? [] : ["infra_sql"]), ...(todayCounters ? [] : ["rate_counters"])],
    feature_today: feature,
    ai_all_today: all,
    top_users: topUsers,
    series,
    metrics_today: metricsToday,
    guard,
    limits: L,
    rate_hits: hits,
    ip_blocks: hits.filter((h) => h.ip && h.at_limit),
  });
}

async function proFlagsGet({ env }) {
  const flags = await proKvJson(env, PRO_OVR_KEY, {});
  const settings = await proTry(dbRpc(env, "settings_all", { p: {} }));
  const list = Object.entries(PRO_FLAGS).map(([key, f]) => ({
    key,
    label: f.label,
    kind: f.kind,
    min: f.min ?? null,
    max: f.max ?? null,
    values: f.values || null,
    override: flags && flags[key] != null ? String(flags[key]) : null,
    env: env[key] != null && env[key] !== "" ? String(env[key]) : null,
    default: String(f.def),
  }));
  return J({
    ok: true,
    flags: list,
    platform: settings && typeof settings === "object" ? { ai_enabled: settings.ai_enabled !== false, ai_user_daily: Number.isInteger(settings.ai_user_daily) ? settings.ai_user_daily : null, access_mode: settings.access_mode || null } : null,
  });
}

async function proFlagsSet({ request, env, admin }) {
  const { d, err } = await proBody(request, 4096);
  if (err) return err;
  const set = d.set && typeof d.set === "object" && !Array.isArray(d.set) ? d.set : {};
  const changes = {};
  for (const [key, raw] of Object.entries(set)) {
    const f = PRO_FLAGS[key];
    if (!f) return jsonErr(`کلید ${String(key).slice(0, 40)} مجاز نیست.`, 400);
    if (raw === null || raw === "") {
      changes[key] = null;
      continue;
    }
    if (f.kind === "int") {
      const v = proStrictInt(raw, f.min, f.max);
      if (v === null) return jsonErr(`مقدار ${key} باید بین ${f.min} و ${f.max} باشه.`, 400);
      changes[key] = String(v);
    } else {
      if (!f.values.includes(String(raw))) return jsonErr(`مقدار ${key} نامعتبره.`, 400);
      changes[key] = String(raw);
    }
  }
  let platform = null;
  if (d.platform && typeof d.platform === "object") {
    const p = d.platform;
    if ("ai_enabled" in p) {
      if (typeof p.ai_enabled !== "boolean") return jsonErr("ai_enabled باید true یا false باشه.", 400);
      platform = { ...(platform || {}), ai_enabled: p.ai_enabled };
    }
    if ("ai_user_daily" in p) {
      if (p.ai_user_daily !== null && proStrictInt(p.ai_user_daily, 0, 5000) === null) return jsonErr("ai_user_daily باید بین ۰ تا ۵۰۰۰ باشه.", 400);
      platform = { ...(platform || {}), ai_user_daily: p.ai_user_daily === null ? null : proStrictInt(p.ai_user_daily, 0, 5000) };
    }
  }
  if (!Object.keys(changes).length && !platform) return jsonErr("چیزی برای تغییر نفرستادی.", 400);
  if (Object.keys(changes).length) {
    const cur = await proKvJson(env, PRO_OVR_KEY, {});
    const next = cur && typeof cur === "object" && !Array.isArray(cur) ? { ...cur } : {};
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) delete next[k];
      else next[k] = v;
    }
    for (const k of Object.keys(next)) if (!PRO_FLAGS[k]) delete next[k];
    await kvSet(env, PRO_OVR_KEY, JSON.stringify(next));
  }
  const platformErrors = [];
  if (platform) {
    for (const [key, value] of Object.entries(platform)) {
      try {
        await dbRpc(env, "setting_set", { p: { key, value, by: `tg:${admin.id}` } });
      } catch {
        platformErrors.push(key);
      }
    }
  }
  const res = J({ ok: true, changed: changes, platform, platform_errors: platformErrors });
  proDetails.set(res, { changed: changes, platform });
  return res;
}

// ------------------------------------------------------------------ content
async function proQuestions({ env, url }) {
  const page = proStrictInt(url.searchParams.get("page") || "0", 0, 10000);
  if (page === null) return jsonErr("شمارهٔ صفحه نامعتبره.", 400);
  const subject = url.searchParams.get("subject") || "";
  const status = url.searchParams.get("status") || "";
  if (subject && !PRO_SUBJECT.test(subject)) return jsonErr("درس نامعتبره.", 400);
  if (status && !["active", "flagged", "retired"].includes(status)) return jsonErr("وضعیت نامعتبره.", 400);
  const parts = [];
  if (subject) parts.push(`subject=eq.${subject}`);
  if (status) parts.push(`status=eq.${status}`);
  const q = proSafeText(url.searchParams.get("q"), 60).replace(/[*(),"\\]/g, " ").trim();
  if (q) parts.push(`stem=ilike.${encodeURIComponent(`*${q}*`)}`);
  const filter = parts.join("&");
  const cols = "id,subject,topic_id,topic,concept,difficulty,stem,options,correct_index,explanation,source,validated,served_count,answered_count,correct_count,created_at";
  let rows;
  let total;
  try {
    [total, rows] = await Promise.all([
      dbCount(env, "learn_questions", filter).catch(() => null),
      dbRequest(env, `learn_questions?${filter ? filter + "&" : ""}select=${cols},status,report_count&order=created_at.desc&limit=${PRO_PAGE}&offset=${page * PRO_PAGE}`),
    ]);
  } catch (e) {
    if (e?.missingTable) return J({ ok: true, installed: false, rows: [], total: 0 });
    if (!e?.missingColumn || status) throw e;
    rows = await dbRequest(env, `learn_questions?${filter ? filter + "&" : ""}select=${cols}&order=created_at.desc&limit=${PRO_PAGE}&offset=${page * PRO_PAGE}`);
  }
  return J({ ok: true, installed: true, total, page, page_size: PRO_PAGE, rows: rows || [] });
}

async function proQuestionEdit({ request, env, params, admin }) {
  const qid = params[0];
  const { d, err } = await proBody(request, 16384);
  if (err) return err;
  const patch = {};
  if ("stem" in d) {
    const s = proSafeText(d.stem, 700);
    if (s.length < 8) return jsonErr("صورت سؤال باید بین ۸ تا ۷۰۰ نویسه باشه.", 400);
    patch.stem = s;
  }
  if ("options" in d) {
    if (!Array.isArray(d.options) || d.options.length !== 4) return jsonErr("دقیقاً ۴ گزینه لازمه.", 400);
    const opts = d.options.map((o) => proSafeText(o, 300));
    if (opts.some((o) => !o)) return jsonErr("هیچ گزینه‌ای نباید خالی باشه.", 400);
    patch.options = opts;
  }
  if ("correct_index" in d) {
    const ci = proStrictInt(d.correct_index, 0, 3);
    if (ci === null) return jsonErr("گزینهٔ درست باید بین ۰ تا ۳ باشه.", 400);
    patch.correct_index = ci;
  }
  if ("explanation" in d) {
    const ex = proSafeText(d.explanation, 1600);
    if (ex.length < 10) return jsonErr("پاسخ تشریحی باید بین ۱۰ تا ۱۶۰۰ نویسه باشه.", 400);
    patch.explanation = ex;
  }
  if ("hidden" in d) {
    if (typeof d.hidden !== "boolean") return jsonErr("hidden باید true یا false باشه.", 400);
    patch.validated = !d.hidden;
    patch.status = d.hidden ? "retired" : "active";
  }
  if (!Object.keys(patch).length) return jsonErr("چیزی برای تغییر نفرستادی.", 400);
  let rows;
  try {
    rows = await dbRequest(env, `learn_questions?id=eq.${qid}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(patch) });
  } catch (e) {
    if (e?.missingColumn === "status") {
      delete patch.status;
      rows = await dbRequest(env, `learn_questions?id=eq.${qid}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(patch) });
    } else if (e?.status === 400) {
      return jsonErr("پایگاه داده این تغییر رو قبول نکرد (طول متن یا قالب رو بررسی کن).", 400);
    } else throw e;
  }
  if (!rows || !rows[0]) return jsonErr("سؤال پیدا نشد.", 404);
  const res = J({ ok: true, question: { id: rows[0].id, status: rows[0].status || null, validated: rows[0].validated } });
  proDetails.set(res, { fields: Object.keys(patch) });
  return res;
}

async function proReports({ env }) {
  const q = await dbRpc(env, "learn_report_queue", { p: { limit: 30 } }).catch((e) => (proMissing(e) ? null : Promise.reject(e)));
  if (Array.isArray(q)) return J({ ok: true, installed: true, rows: q });
  const raw = await proTry(dbRequest(env, "learn_reports?status=eq.open&select=id,question_id,reason,note,via,created_at&order=created_at.asc&limit=100"));
  if (!raw) return J({ ok: true, installed: false, rows: [] });
  const byQ = {};
  for (const r of raw) (byQ[r.question_id] = byQ[r.question_id] || []).push(r);
  const ids = Object.keys(byQ).slice(0, 30);
  const qs = ids.length ? (await proTry(dbRequest(env, `learn_questions?id=in.(${ids.join(",")})&select=id,subject,topic,stem,options,correct_index,explanation`))) || [] : [];
  return J({ ok: true, installed: true, rows: qs.map((x) => ({ question: x, open: byQ[x.id].length, reports: byQ[x.id] })) });
}

async function proReportResolve({ request, env, params, admin }) {
  const qid = params[0];
  const { d, err } = await proBody(request, 8192);
  if (err) return err;
  const map = { approve: "keep", keep: "keep", hide: "retire", retire: "retire", fix: "fix" };
  const action = map[d.action];
  if (!action) return jsonErr("کار نامعتبره (keep / fix / hide).", 400);
  const p = { question_id: qid, action, by: `tg:${admin.id}` };
  if (action === "fix") {
    const fix = {};
    if (d.correct_index != null) {
      const ci = proStrictInt(d.correct_index, 0, 3);
      if (ci === null) return jsonErr("گزینهٔ درست باید بین ۰ تا ۳ باشه.", 400);
      fix.correct_index = ci;
    }
    if (d.explanation != null) {
      const ex = proSafeText(d.explanation, 1600);
      if (ex.length < 10) return jsonErr("پاسخ تشریحی خیلی کوتاهه.", 400);
      fix.explanation = ex;
    }
    if (!Object.keys(fix).length) return jsonErr("برای اصلاح، گزینهٔ درست یا پاسخ تشریحی رو بفرست.", 400);
    p.fix = fix;
  }
  let out;
  try {
    out = await dbRpc(env, "learn_report_resolve", { p });
  } catch (e) {
    if (!proMissing(e)) throw e;
    return jsonErr("صف گزارش‌ها هنوز نصب نشده (اسکریپت محتوای درسی رو اجرا کن).", 409);
  }
  if (out && out.ok === false) return jsonErr(out.reason === "not_found" ? "سؤال پیدا نشد." : "این تغییر انجام نشد.", out.reason === "not_found" ? 404 : 400);
  const res = J({ ok: true, result: out || null });
  proDetails.set(res, { action });
  return res;
}

async function proCoverage({ env }) {
  const [cur, bank, byTopic, gen, newDay] = await Promise.all([
    proTry(dbRpc(env, "cur_status", { p: {} })),
    proTry(dbRpc(env, "learn_bank_stats", { p: {} })),
    proTry(dbRpc(env, "learn_bank_counts", { p: {} })),
    proTry(dbRequest(env, `rate_counters?key=like.learn:gen:day*&select=key,n,updated_at&order=updated_at.desc&limit=3`)),
    proTry(dbCount(env, "learn_questions", `created_at=gte.${encodeURIComponent(proIsoAgo(86400_000))}`)),
  ]);
  const topic = byTopic && typeof byTopic === "object" ? Object.entries(byTopic).map(([t, n]) => ({ topic_id: t, n: Number(n) || 0 })) : [];
  topic.sort((a, b) => a.n - b.n);
  return J({
    ok: true,
    curriculum: cur || null,
    bank: bank || null,
    thin_topics: topic.slice(0, 25),
    topics_total: topic.length,
    topup: { generated_today: gen && gen[0] ? Number(gen[0].n) || 0 : null, last_at: gen && gen[0] ? gen[0].updated_at : null, new_24h: newDay },
  });
}

async function proFeedback({ env, url }) {
  const page = proStrictInt(url.searchParams.get("page") || "0", 0, 5000);
  if (page === null) return jsonErr("شمارهٔ صفحه نامعتبره.", 400);
  const rows = await proTry(dbRequest(env, `casper_feedback?select=id,telegram_user_id,text,created_at&order=id.desc&limit=${PRO_PAGE}&offset=${page * PRO_PAGE}`));
  if (!rows) return J({ ok: true, installed: false, rows: [] });
  const done = await proKvJson(env, PRO_FB_DONE_KEY, []);
  const doneSet = new Set(Array.isArray(done) ? done.map(String) : []);
  const ids = [...new Set(rows.map((r) => String(r.telegram_user_id)))];
  const names = ids.length ? (await proTry(dbRequest(env, `casper_members?telegram_user_id=in.(${ids.join(",")})&select=telegram_user_id,first_name,username`))) || [] : [];
  const nameOf = {};
  for (const n of names) nameOf[String(n.telegram_user_id)] = n.first_name || n.username || null;
  return J({ ok: true, installed: true, page, rows: rows.map((r) => ({ ...r, telegram_user_id: String(r.telegram_user_id), name: nameOf[String(r.telegram_user_id)] || null, done: doneSet.has(String(r.id)) })) });
}

async function proFeedbackAction({ request, env, params, admin, ctx }) {
  const fid = params[0];
  const { d, err } = await proBody(request, 8192);
  if (err) return err;
  if (!["done", "reopen", "reply"].includes(d.action)) return jsonErr("کار نامعتبره (done / reopen / reply).", 400);
  const row = (await dbRequest(env, `casper_feedback?id=eq.${fid}&select=id,telegram_user_id`))?.[0];
  if (!row) return jsonErr("بازخورد پیدا نشد.", 404);
  if (d.action === "reply") {
    const text = cleanUserText(d.text, 3500);
    if (!text) return jsonErr("متن جواب خالیه.", 400);
    const delivery = await deliverMessageNowOrRelay(env, ctx, String(row.telegram_user_id), "admin_user_dm", { text: `💬 جواب تیم کاسپیر به بازخوردت:\n\n${text}` });
    await proMarkFeedback(env, fid, true);
    const res = J({ ok: true, delivered_now: !!delivery.delivered_now, blocked: !!delivery.blocked });
    proDetails.set(res, { action: "reply", delivered: !!delivery.delivered_now });
    return res;
  }
  await proMarkFeedback(env, fid, d.action === "done");
  const res = J({ ok: true, done: d.action === "done" });
  proDetails.set(res, { action: d.action });
  return res;
}
async function proMarkFeedback(env, fid, done) {
  const cur = await proKvJson(env, PRO_FB_DONE_KEY, []);
  const set = new Set(Array.isArray(cur) ? cur.map(String) : []);
  if (done) set.add(String(fid));
  else set.delete(String(fid));
  await kvSet(env, PRO_FB_DONE_KEY, JSON.stringify([...set].slice(-3000)));
}

// ------------------------------------------------------------------ payments
async function proPayments({ env, url }) {
  const page = proStrictInt(url.searchParams.get("page") || "0", 0, 5000);
  if (page === null) return jsonErr("شمارهٔ صفحه نامعتبره.", 400);
  const filter = url.searchParams.get("filter") || "";
  if (filter && !["refunded", "paid"].includes(filter)) return jsonErr("فیلتر نامعتبره.", 400);
  const f = filter === "refunded" ? "refunded_at=not.is.null&" : filter === "paid" ? "refunded_at=is.null&" : "";
  let rows;
  try {
    rows = await dbRequest(env, `casper_star_payments?${f}select=charge_id,tg_id,amount,currency,days,created_at,refunded_at,refunded_by&order=created_at.desc&limit=${PRO_PAGE}&offset=${page * PRO_PAGE}`);
  } catch (e) {
    if (proMissing(e)) return J({ ok: true, installed: false, rows: [] });
    throw e;
  }
  const [total, sums, mism, pend] = await Promise.all([
    proTry(dbCount(env, "casper_star_payments", f.replace(/&$/, ""))),
    proTry(dbRequest(env, "casper_star_payments?select=amount,refunded_at&limit=5000")),
    proTry(dbRequest(env, "casper_kv?key=like.stars_mismatch:*&select=key,value,updated_at&order=updated_at.desc&limit=30")),
    proTry(dbRequest(env, "casper_kv?key=like.stars_pending:*&select=key,value,updated_at&order=updated_at.desc&limit=30")),
  ]);
  const ids = [...new Set((rows || []).map((r) => String(r.tg_id)).filter((x) => /^\d{1,20}$/.test(x)))];
  const names = ids.length ? (await proTry(dbRequest(env, `casper_members?telegram_user_id=in.(${ids.join(",")})&select=telegram_user_id,first_name,username`))) || [] : [];
  const nameOf = {};
  for (const n of names) nameOf[String(n.telegram_user_id)] = n.first_name || n.username || null;
  let gross = 0;
  let refunded = 0;
  for (const s of sums || []) {
    if (s.refunded_at) refunded += Number(s.amount) || 0;
    else gross += Number(s.amount) || 0;
  }
  const kvView = (list, kind) =>
    (list || []).map((r) => {
      const v = proParse(r.value, {}) || {};
      return { kind, charge_id: String(r.key).split(":").slice(1).join(":"), tg_id: v.tg_id || null, amount: v.amount || null, reason: v.reason || null, at: v.at || r.updated_at };
    });
  return J({
    ok: true,
    installed: true,
    page,
    total,
    totals: sums ? { stars_net: gross, stars_refunded: refunded } : null,
    rows: (rows || []).map((r) => ({ ...r, name: nameOf[String(r.tg_id)] || null })),
    mismatches: [...kvView(mism, "mismatch"), ...kvView(pend, "pending")],
  });
}

async function proRefund({ request, env, params, admin }) {
  const charge = params[0];
  const { d, err } = await proBody(request, 1024);
  if (err) return err;
  if (d.confirm !== true) return jsonErr("برای بازگشت وجه، تأیید لازمه.", 400);
  const pay = (await dbRequest(env, `casper_star_payments?charge_id=eq.${encodeURIComponent(charge)}&select=*`))?.[0];
  if (!pay) return jsonErr("پرداخت پیدا نشد.", 404);
  if (pay.refunded_at) return jsonErr("این پرداخت قبلاً برگشت خورده.", 409);
  const r = await telegramRaw(env, "refundStarPayment", { user_id: Number(pay.tg_id), telegram_payment_charge_id: pay.charge_id });
  const already = /CHARGE_ALREADY_REFUNDED/i.test(r.desc || "");
  if (!r.ok && !already) return jsonErr(`تلگرام بازگشت رو قبول نکرد: ${String(r.desc || r.code).slice(0, 120)}`, 502);
  let out = null;
  try {
    out = await dbRpc(env, "caspier_premium_refund", { p: { charge_id: pay.charge_id, by: `tg:${admin.id}` } });
  } catch (e) {
    if (!proMissing(e)) throw e;
    await dbRequest(env, `casper_star_payments?charge_id=eq.${encodeURIComponent(charge)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ refunded_at: new Date().toISOString(), refunded_by: `tg:${admin.id}` }),
    });
  }
  await proRefundReqClose(env, String(pay.tg_id), pay.charge_id, "refunded", admin).catch(() => null);
  await telegramRaw(env, "sendMessage", { chat_id: Number(pay.tg_id), text: `↩️ درخواستت تأیید شد و ${Number(pay.amount) || ""} ستارهٔ پرداخت پرمیومت از طریق تلگرام برگردونده شد.` }).catch(() => null);
  const res = J({ ok: true, telegram: already ? "already_refunded" : "refunded", premium_until: out && out.premium_until ? out.premium_until : null });
  proDetails.set(res, { amount: pay.amount, tg_id: String(pay.tg_id) });
  return res;
}

// ---- refund requests (bot /paysupport, /refund): the owner's queue. No automatic refund window: the owner reads the payment and
// usage details here and either refunds (proRefund above, which also closes the request) or declines with a short note to the user.
async function proRefundReqClose(env, tgId, chargeId, status, admin, note) {
  const rows = (await proTry(dbRequest(env, `casper_kv?key=like.refreq:*-${encodeURIComponent(tgId)}&select=key,value&order=updated_at.desc&limit=10`))) || [];
  let n = 0;
  for (const r of rows) {
    const v = proParse(r.value, null);
    if (!v || v.status !== "open" || (chargeId && v.payment && v.payment.charge_id !== chargeId)) continue;
    v.status = status; v.closed_at = new Date().toISOString(); v.closed_by = `tg:${admin.id}`; if (note) v.note = String(note).slice(0, 300);
    await kvSet(env, r.key, JSON.stringify(v)); n++;
  }
  return n;
}
async function proRefundRequests({ env, url }) {
  const all = url.searchParams.get("all") === "1";
  const rows = (await proTry(dbRequest(env, `casper_kv?key=like.refreq:*&select=key,value,updated_at&order=updated_at.desc&limit=100`))) || [];
  const items = rows.map((r) => proParse(r.value, null)).filter((v) => v && v.tg_id && (all || v.status === "open"));
  return J({ ok: true, items, open: items.filter((v) => v.status === "open").length });
}
async function proRefundRequestDecline({ request, env, params, admin }) {
  const { d, err } = await proBody(request, 2048);
  if (err) return err;
  const key = String(params[0]);
  const v = proParse(await kvGet(env, key).catch(() => null), null);
  if (!v || v.status !== "open") return jsonErr("این درخواست باز نیست.", 409);
  const note = typeof d.note === "string" ? d.note.trim().slice(0, 300) : "";
  v.status = "declined"; v.closed_at = new Date().toISOString(); v.closed_by = `tg:${admin.id}`; if (note) v.note = note;
  await kvSet(env, key, JSON.stringify(v));
  await telegramRaw(env, "sendMessage", { chat_id: Number(v.tg_id), text: "🛟 درخواست پرداختت توسط تیم کاسپیر بررسی شد و این بار بازپرداخت انجام نمی‌شه." + (note ? `\n\n${note}` : "") + "\n\nاگه سؤالی داری، با /support بپرس." }).catch(() => null);
  const res = J({ ok: true });
  proDetails.set(res, { tg_id: String(v.tg_id) });
  return res;
}

// ------------------------------------------------------------------ broadcast segments
// A broadcast row keeps its legacy columns; the segment lives in casper_kv "bc_seg:<id>" and is honoured by
// populateTargetsForBroadcast (start now, scheduled start by the cron, and retries).
function proCleanSegment(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const kind = String(s.kind || "all");
  if (!["all", "access", "premium", "inactive", "grade"].includes(kind)) return { error: "گروه مخاطب نامعتبره." };
  const out = { kind };
  if (kind === "inactive") {
    const days = proStrictInt(s.days, 1, 365);
    if (days === null) return { error: "تعداد روزهای غیرفعال باید بین ۱ تا ۳۶۵ باشه." };
    out.days = days;
  }
  if (kind === "grade") {
    const grade = s.grade == null || s.grade === "" ? null : proStrictInt(s.grade, 1, 12);
    const stream = s.stream ? String(s.stream).trim().slice(0, 20) : null;
    if (grade === null && !stream) return { error: "پایه یا رشته رو انتخاب کن." };
    if (stream && !/^[a-z_]{2,20}$|^[\u0600-\u06FF\u200c ]{2,20}$/.test(stream)) return { error: "رشته نامعتبره." };
    out.grade = grade;
    out.stream = stream;
  }
  return { seg: out };
}

// → [{ telegram_user_id, first_name, lang }]   (banned users and people who blocked the bot are left out)
async function proSegmentRecipients(env, seg) {
  const viaSql = await dbRpc(env, "admin_pro_segment", { p: seg }).catch((e) => (proMissing(e) ? null : Promise.reject(e)));
  let list;
  if (Array.isArray(viaSql)) {
    list = viaSql.map((r) => ({ telegram_user_id: String(r.id ?? r.telegram_user_id), first_name: r.first_name || null, lang: r.lang || null }));
  } else {
    const base =
      seg.kind === "all"
        ? "status=in.(invited,awaiting_contact,awaiting_otp,verified)"
        : "status=eq.verified" + (seg.kind === "access" || seg.kind === "premium" || seg.kind === "inactive" || seg.kind === "grade" ? "&app_access_granted=is.true" : "");
    const members = (await dbRequest(env, `casper_members?${base}&select=telegram_user_id,first_name,lang&limit=10000`)) || [];
    let keep = null;
    if (seg.kind === "premium") {
      const nowIso = encodeURIComponent(new Date().toISOString());
      const rows = (await proTry(dbRequest(env, `casper_premium?or=(premium_until.gt.${nowIso},trial_until.gt.${nowIso})&select=tg_id&limit=10000`))) || [];
      keep = new Set(rows.map((r) => String(r.tg_id)));
    } else if (seg.kind === "inactive") {
      const rows = (await proTry(dbRequest(env, `tg_links?last_seen_at=lt.${encodeURIComponent(proIsoAgo(seg.days * 86400_000))}&select=tg_id&limit=10000`))) || [];
      keep = new Set(rows.map((r) => String(r.tg_id)));
    } else if (seg.kind === "grade") {
      const parts = [];
      if (seg.grade) parts.push(`profile->>grade=eq.${seg.grade}`);
      if (seg.stream) parts.push(`profile->>stream=eq.${encodeURIComponent(seg.stream)}`);
      const rows = (await proTry(dbRequest(env, `coach_profiles?${parts.join("&")}&select=tg_id&limit=10000`))) || [];
      keep = new Set(rows.map((r) => String(r.tg_id)));
    }
    list = members
      .map((m) => ({ telegram_user_id: String(m.telegram_user_id), first_name: m.first_name || null, lang: m.lang || null }))
      .filter((m) => !keep || keep.has(m.telegram_user_id));
  }
  const ban = await proKvJson(env, PRO_BAN_KEY, {});
  return list.filter((m) => /^\d{1,20}$/.test(m.telegram_user_id) && !(ban && ban[m.telegram_user_id]));
}

async function proSegmentFor(env, bid) {
  const raw = await kvGet(env, `bc_seg:${bid}`).catch(() => null);
  const s = proParse(raw, null);
  return s && typeof s === "object" && s.kind ? s : null;
}

async function proPopulateSegment(env, bc, seg) {
  const recipients = await proSegmentRecipients(env, seg);
  for (let i = 0; i < recipients.length; i += 500) {
    const chunk = recipients.slice(i, i + 500).map((u) => ({ broadcast_id: bc.id, telegram_user_id: u.telegram_user_id, first_name: u.first_name, lang: u.lang, status: "pending" }));
    await dbRequest(env, "casper_broadcast_targets?on_conflict=broadcast_id,telegram_user_id", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(chunk),
    });
  }
  return recipients.length;
}

async function proSegmentCount({ env, url }) {
  let raw;
  try {
    raw = JSON.parse(url.searchParams.get("seg") || "{}");
  } catch {
    return jsonErr("گروه مخاطب نامعتبره.", 400);
  }
  const c = proCleanSegment(raw);
  if (c.error) return jsonErr(c.error, 400);
  const list = await proSegmentRecipients(env, c.seg);
  return J({ ok: true, total: list.length, segment: c.seg });
}

async function proBroadcasts({ env }) {
  const res = await apiBroadcastsList(env);
  const body = await res.json().catch(() => ({ rows: [] }));
  const rows = Array.isArray(body.rows) ? body.rows : [];
  const segs = rows.length ? (await kvGetMany(env, rows.map((r) => `bc_seg:${r.id}`)).catch(() => ({}))) || {} : {};
  return J({ ok: true, rows: rows.map((r) => ({ ...r, segment: proParse(segs[`bc_seg:${r.id}`], null) })) });
}

async function proBroadcastCreate({ request, env, admin }) {
  const { d, err } = await proBody(request, 32768);
  if (err) return err;
  const c = proCleanSegment(d.segment);
  if (c.error) return jsonErr(c.error, 400);
  if (d.scheduled_at != null && d.scheduled_at !== "") {
    const t = Date.parse(d.scheduled_at);
    if (!Number.isFinite(t)) return jsonErr("زمان ارسال نامعتبره.", 400);
    if (t < Date.now() - 60_000) return jsonErr("زمان ارسال گذشته؛ یه زمان آینده انتخاب کن.", 400);
    if (t > Date.now() + 60 * 86400_000) return jsonErr("زمان ارسال حداکثر تا ۶۰ روز آینده‌ست.", 400);
  }
  const statuses = c.seg.kind === "all" ? ["invited", "awaiting_contact", "verified"] : ["access"];
  const inner = new Request(request.url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      body: d.body,
      html: !!d.html,
      button_text: d.button_text || null,
      button_url: d.button_url || null,
      photo_file_id: d.photo_file_id || null,
      statuses,
      scheduled_at: d.scheduled_at || null,
    }),
  });
  const res = await apiBroadcastCreate(inner, env, admin);
  if (res.status >= 400) return res;
  const out = await res.json().catch(() => ({}));
  if (!out.id) return jsonErr("ساخت پیام همگانی ناموفق بود.", 502);
  if (c.seg.kind !== "all" && c.seg.kind !== "access") await kvSet(env, `bc_seg:${out.id}`, JSON.stringify(c.seg));
  const r = J({ ok: true, id: out.id, segment: c.seg });
  proDetails.set(r, { segment: c.seg.kind, scheduled: !!d.scheduled_at });
  return r;
}

// ------------------------------------------------------------------ system
async function proSystem({ env, admin }) {
  const kv = (await kvGetMany(env, ["public_url", "platform_url", "infra_watchdog", "maintenance", "backup_last", "bot_last_error", "bot_mode", "admin_cron_at", PRO_ERR_RING_KEY, "learn_topup_last"]).catch(() => ({}))) || {};
  const botBase = proBotUrl(env, kv);
  const platBase = String(env.PLATFORM_URL || kv.platform_url || "").trim().replace(/\/$/, "");
  const [bot, plat, wh, errs] = await Promise.all([
    proFetchJson(botBase, "/health", env, 4500, { adminHealth: true }),
    platBase.startsWith("https://") ? proFetchJson(platBase, "/api/health", env, 4500) : null,
    telegramRaw(env, "getWebhookInfo", {}).catch(() => null),
    proTry(dbRequest(env, "infra_client_errors?select=fp,kind,message,source,line,build,total,first_seen,last_seen&order=last_seen.desc&limit=20")),
  ]);
  let webhook = null;
  if (wh && wh.ok && wh.result) {
    const w = wh.result;
    let host = null;
    try {
      host = w.url ? new URL(w.url).host : null;
    } catch {}
    webhook = {
      set: !!w.url,
      host,
      pending: w.pending_update_count || 0,
      last_error_at: w.last_error_date ? new Date(w.last_error_date * 1000).toISOString() : null,
      last_error: w.last_error_message ? String(w.last_error_message).slice(0, 160) : null,
      max_connections: w.max_connections || null,
      ip: null,
    };
  } else if (wh) webhook = { set: false, error: String(wh.desc || "").slice(0, 120) };
  const wd = proParse(kv.infra_watchdog, null);
  const mt = proParse(kv.maintenance, null);
  const now = Date.now();
  const engineer = admin.role === "owner" || admin.role === "admin";
  const ai = bot
    ? {
        configured: bot.gemini_configured ?? null,
        egress: bot.upstream_egress || null,
        ...(engineer && bot.infra ? { model: bot.infra.default_text_model || null, quota: bot.infra.quota || null } : {}),
      }
    : null;
  return J({
    ok: true,
    at: new Date(now).toISOString(),
    admin: { ok: true, build: PRO_BUILD, cron_at: kv.admin_cron_at || null },
    bot: bot
      ? { reachable: !bot.unreachable, ok: bot.ok !== false && !bot.unreachable, mode: bot.mode || null, runtime: bot.runtime || null, alive: bot.bot_alive ?? null, dispatcher: bot.edge_dispatcher || null, outbox_pending: bot.outbox_pending ?? null, version: bot.version || null }
      : { reachable: false, note: "نشانی ربات (public_url) تنظیم نشده." },
    app: plat ? { reachable: !plat.unreachable, ok: plat.ok !== false && !plat.unreachable, version: plat.version || plat.build || null, database: plat.database || null } : null,
    ai,
    webhook,
    watchdog: wd ? { last_run: wd.last_run ? new Date(wd.last_run).toISOString() : null, problems: Object.entries(wd.problems || {}).map(([k, v]) => ({ key: k, since: v && v.since ? new Date(v.since).toISOString() : null, detail: v && v.detail ? String(v.detail).slice(0, 140) : null })) } : null,
    maintenance: { on: !!(mt && mt.on === true && Number(mt.until) > now), until: mt && Number(mt.until) > now ? new Date(Number(mt.until)).toISOString() : null, by: mt && mt.by ? String(mt.by) : null },
    backup: proParse(kv.backup_last, null),
    errors: {
      client: errs ? errs.map((e) => ({ ...e, message: String(e.message || "").slice(0, 200) })) : null,
      bot_last: kv.bot_last_error ? String(kv.bot_last_error).slice(0, 240) : null,
      admin: proParse(kv[PRO_ERR_RING_KEY], []),
    },
    engineer,
  });
}

async function proAuditList({ env, url }) {
  const page = proStrictInt(url.searchParams.get("page") || "0", 0, 5000);
  if (page === null) return jsonErr("شمارهٔ صفحه نامعتبره.", 400);
  const parts = [];
  const action = (url.searchParams.get("action") || "").trim();
  if (action) {
    if (!/^[a-z0-9_]{2,40}$/.test(action)) return jsonErr("نام کار نامعتبره.", 400);
    parts.push(`action=ilike.${encodeURIComponent(`*${action}*`)}`);
  }
  const who = (url.searchParams.get("admin") || "").trim();
  if (who) {
    if (!/^\d{1,20}$/.test(who)) return jsonErr("شناسهٔ مدیر نامعتبره.", 400);
    parts.push(`admin_email=ilike.${encodeURIComponent(`*${who}*`)}`);
  }
  const target = (url.searchParams.get("target") || "").trim();
  if (target) {
    if (!/^[\w:-]{1,64}$/.test(target)) return jsonErr("هدف نامعتبره.", 400);
    parts.push(`target_id=eq.${encodeURIComponent(target)}`);
  }
  for (const [k, op] of [["from", "gte"], ["to", "lte"]]) {
    const v = (url.searchParams.get(k) || "").trim();
    if (!v) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v))) return jsonErr("تاریخ نامعتبره.", 400);
    parts.push(`created_at=${op}.${encodeURIComponent(k === "from" ? proDayStartIso(v) : new Date(Date.parse(proDayStartIso(v)) + 86400_000 - 1).toISOString())}`);
  }
  const q = parts.join("&");
  try {
    const [total, rows] = await Promise.all([
      dbCount(env, "casper_audit_log", q).catch(() => null),
      dbRequest(env, `casper_audit_log?${q ? q + "&" : ""}select=id,admin_email,action,target_id,details,created_at&order=id.desc&limit=30&offset=${page * 30}`),
    ]);
    return J({ ok: true, total, page, page_size: 30, rows: rows || [] });
  } catch (e) {
    if (!proMissing(e)) throw e;
    const fb = await kvReadJsonArray(env, "audit_fallback");
    return J({ ok: true, total: fb.length, page: 0, page_size: 30, rows: fb.slice(0, 30), fallback: true });
  }
}

// ------------------------------------------------------------------ roles
async function proRolesGet({ env }) {
  const roles = await proLoadRoles(env, true);
  const owner = proOwnerId(env);
  const envAdmins = allowedAdminIds(env).filter((x) => /^\d{1,20}$/.test(x) && x !== owner);
  const ids = [...new Set([owner, ...envAdmins, ...Object.keys(roles)].filter(Boolean))].slice(0, 100);
  const names = ids.length ? (await proTry(dbRequest(env, `casper_members?telegram_user_id=in.(${ids.join(",")})&select=telegram_user_id,first_name,username`))) || [] : [];
  const nameOf = {};
  for (const n of names) nameOf[String(n.telegram_user_id)] = n.first_name || n.username || null;
  const staff = [];
  for (const id of ids) {
    const r = roles[id] || null;
    const role = id === owner ? "owner" : r && r.role ? r.role : "admin";
    staff.push({ id, role, source: id === owner ? "owner" : envAdmins.includes(id) ? "env" : "panel", name: (r && r.name) || nameOf[id] || null, at: r ? r.at || null : null, by: r ? r.by || null : null });
  }
  return J({ ok: true, owner, staff });
}

async function proRolesSet({ request, env, admin }) {
  const { d, err } = await proBody(request, 2048);
  if (err) return err;
  const id = String(d.id || "").trim();
  if (!/^\d{3,20}$/.test(id)) return jsonErr("شناسهٔ تلگرام نامعتبره.", 400);
  if (id === proOwnerId(env)) return jsonErr("نقش مالک تغییر نمی‌کنه.", 409);
  const role = d.role === null || d.role === "" ? null : String(d.role);
  if (role !== null && !["admin", "support", "revoked"].includes(role)) return jsonErr("نقش نامعتبره (admin / support / revoked).", 400);
  const name = proSafeText(d.name, 60);
  const r = await proKvMapUpdate(
    env,
    PRO_ROLES_KEY,
    (map) => {
      if (role === null) delete map[id];
      else map[id] = { role, name: name || (map[id] && map[id].name) || null, at: new Date().toISOString(), by: `tg:${admin.id}` };
    },
    200
  );
  if (r.error) return jsonErr(r.error, 409);
  proRolesCache = { at: 0, v: null };
  const res = J({ ok: true, id, role });
  proDetails.set(res, { role });
  return res;
}

// a one-time login link for a staff member (signed like the bot's /panel links; valid 30 minutes, single use)
async function proRoleLink({ env, params, url }) {
  const id = params[0];
  const role = await proRoleOf(env, id);
  if (!role) return jsonErr("اول برای این شناسه نقش تعیین کن.", 409);
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) return jsonErr("کلید نشست مدیریتی روی سرور تنظیم نشده.", 500);
  const token = await signToken(env.ADMIN_SESSION_SECRET, { k: "login", u: id, e: Math.floor(Date.now() / 1000) + 1800, jti: randomAdminHex(12) });
  const res = J({ ok: true, url: `${url.origin}/login?t=${encodeURIComponent(token)}`, expires_in: 1800, role });
  proDetails.set(res, { role });
  return res;
}

// ------------------------------------------------------------------ router
const proDetails = new WeakMap();
const PRO_ID = "(\\d{1,20})";
const PRO_ROUTES = [
  { m: "GET", re: /^\/api\/pro\/me$/, need: "support", fn: proMe },
  { m: "GET", re: /^\/api\/pro\/dashboard$/, need: "support", fn: proDashboard },
  { m: "GET", re: /^\/api\/pro\/users$/, need: "support", fn: proUsers },
  { m: "GET", re: new RegExp(`^/api/pro/users/${PRO_ID}$`), need: "support", fn: proUserDetail },
  { m: "GET", re: new RegExp(`^/api/pro/users/${PRO_ID}/export$`), need: "admin", fn: proUserExport, audit: "user_export" },
  { m: "POST", re: new RegExp(`^/api/pro/users/${PRO_ID}/access$`), need: "admin", fn: proUserAccess, audit: "user_access" },
  { m: "POST", re: new RegExp(`^/api/pro/users/${PRO_ID}/premium$`), need: "admin", fn: proUserPremium, audit: "user_premium" },
  { m: "POST", re: new RegExp(`^/api/pro/users/${PRO_ID}/quota-reset$`), need: "admin", fn: proUserQuotaReset, audit: "user_quota_reset" },
  { m: "POST", re: new RegExp(`^/api/pro/users/${PRO_ID}/limits$`), need: "admin", fn: proUserLimits, audit: "user_limits" },
  { m: "POST", re: new RegExp(`^/api/pro/users/${PRO_ID}/ban$`), need: "admin", fn: proUserBan, audit: "user_ban" },
  { m: "POST", re: new RegExp(`^/api/pro/users/${PRO_ID}/message$`), need: "support", fn: proUserMessage, audit: null },
  { m: "POST", re: new RegExp(`^/api/pro/users/${PRO_ID}/logout$`), need: "admin", fn: proUserLogout, audit: "user_logout" },
  { m: "POST", re: new RegExp(`^/api/pro/users/${PRO_ID}/delete$`), need: "owner", fn: proUserDelete, audit: "user_delete" },
  { m: "GET", re: /^\/api\/pro\/usage$/, need: "support", fn: proUsage },
  { m: "GET", re: /^\/api\/pro\/flags$/, need: "support", fn: proFlagsGet },
  { m: "POST", re: /^\/api\/pro\/flags$/, need: "owner", fn: proFlagsSet, audit: "flags_set" },
  { m: "GET", re: /^\/api\/pro\/content\/questions$/, need: "support", fn: proQuestions },
  { m: "POST", re: /^\/api\/pro\/content\/questions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i, need: "admin", fn: proQuestionEdit, audit: "question_edit" },
  { m: "GET", re: /^\/api\/pro\/content\/reports$/, need: "support", fn: proReports },
  { m: "POST", re: /^\/api\/pro\/content\/reports\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i, need: "admin", fn: proReportResolve, audit: "report_resolve" },
  { m: "GET", re: /^\/api\/pro\/content\/coverage$/, need: "support", fn: proCoverage },
  { m: "GET", re: /^\/api\/pro\/feedback$/, need: "support", fn: proFeedback },
  { m: "POST", re: /^\/api\/pro\/feedback\/(\d{1,18})$/, need: "support", fn: proFeedbackAction, audit: "feedback_action" },
  { m: "GET", re: /^\/api\/pro\/payments$/, need: "admin", fn: proPayments },
  { m: "POST", re: /^\/api\/pro\/payments\/([A-Za-z0-9_:.-]{6,160})\/refund$/, need: "owner", fn: proRefund, audit: "payment_refund" },
  { m: "GET", re: /^\/api\/pro\/refund-requests$/, need: "owner", fn: proRefundRequests },
  { m: "POST", re: /^\/api\/pro\/refund-requests\/(refreq:\d{8}-\d{1,20})\/decline$/, need: "owner", fn: proRefundRequestDecline, audit: "refund_request_decline" },
  { m: "GET", re: /^\/api\/pro\/broadcasts$/, need: "support", fn: proBroadcasts },
  { m: "GET", re: /^\/api\/pro\/broadcasts\/segment-count$/, need: "admin", fn: proSegmentCount },
  { m: "POST", re: /^\/api\/pro\/broadcasts$/, need: "admin", fn: proBroadcastCreate, audit: "broadcast_create" },
  { m: "GET", re: /^\/api\/pro\/system$/, need: "support", fn: proSystem },
  { m: "GET", re: /^\/api\/pro\/audit$/, need: "support", fn: proAuditList },
  { m: "GET", re: /^\/api\/pro\/roles$/, need: "owner", fn: proRolesGet },
  { m: "POST", re: /^\/api\/pro\/roles$/, need: "owner", fn: proRolesSet, audit: "role_set" },
  { m: "POST", re: new RegExp(`^/api/pro/roles/${PRO_ID}/link$`), need: "owner", fn: proRoleLink, audit: "role_login_link" },
];

// → a Response for /api/pro/* (permission already checked by proGuard), or null for any other path
async function proRoute(request, env, ctx, admin, url, path, method) {
  if (!path.startsWith("/api/pro/")) return null;
  for (const r of PRO_ROUTES) {
    if (r.m !== method) continue;
    const m = path.match(r.re);
    if (!m) continue;
    if (!proCan(admin.role, r.need)) return J({ error: "این کار با نقشی که داری مجاز نیست.", forbidden: true, need: r.need }, 403);
    let res;
    try {
      res = await r.fn({ request, env, ctx, admin, url, params: m.slice(1) });
    } catch (e) {
      if (e && e.status === 409) return jsonErr(e.message, 409);
      throw e;
    }
    if (r.audit && res && res.status < 400) {
      const target = m[1] && /^\d{1,20}$/.test(m[1]) ? m[1] : m[1] ? String(m[1]).slice(0, 64) : null;
      await proAudit(env, admin, r.audit, target, proDetails.get(res) || {});
    }
    return res;
  }
  return jsonErr("مسیر پیدا نشد.", 404);
}

const PRO_HTML = String.raw`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#F5F5F7">
<title>کاسپیر · میز مدیریت</title>
<script src="https://telegram.org/js/telegram-web-app.js" defer></script>
<style>
:root{--bg:#F5F5F7;--s1:#FFFFFF;--s2:#ECECF0;--ln:rgba(29,29,31,.10);--tx:#1D1D1F;--mu:#6E6E73;--acc:#0071E3;--tint:rgba(0,113,227,.10);--ok:#248A3D;--okb:rgba(36,138,61,.12);--bad:#D70015;--badb:rgba(215,0,21,.10);--warn:#B25000;--warnb:rgba(178,80,0,.12);color-scheme:light}
html.dark{--bg:#0A0B0E;--s1:#16181D;--s2:#1E2027;--ln:rgba(245,245,247,.12);--tx:#F5F5F7;--mu:#9A9CA6;--acc:#2997FF;--tint:rgba(41,151,255,.16);--ok:#30D158;--okb:rgba(48,209,88,.14);--bad:#FF453A;--badb:rgba(255,69,58,.14);--warn:#FF9F0A;--warnb:rgba(255,159,10,.14);color-scheme:dark}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;max-width:100%;overflow-x:hidden;background:var(--bg);color:var(--tx)}
body{font:14px/1.7 Vazirmatn,"Segoe UI",Tahoma,system-ui,sans-serif;padding-bottom:calc(76px + env(safe-area-inset-bottom));min-height:100vh}
header{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:8px;padding:max(10px,env(safe-area-inset-top)) 12px 10px;background:var(--s1);border-bottom:1px solid var(--ln)}
header b{font-size:15px}
.cs-logo{display:block;color:var(--cs-logo-ink,#0B0B0C);overflow:visible;flex:none}
.cs-logo .cs-logo-eye{fill:var(--cs-logo-paper,#F6F6F6)}
html.dark{--cs-logo-ink:#F6F6F6;--cs-logo-paper:#0B0B0C}
header .cs-logo{width:20px;height:20px}header .sp{flex:1}
.role{font-size:11px;border-radius:999px;padding:2px 9px;background:var(--tint);color:var(--acc);font-weight:700}
main{max-width:860px;margin:0 auto;padding:10px}
section[hidden]{display:none}
h2{font-size:15px;margin:4px 0 8px}h3{font-size:13px;margin:10px 0 6px;color:var(--mu)}
.card{background:var(--s1);border:1px solid var(--ln);border-radius:18px;padding:12px;margin-bottom:10px;min-width:0;overflow-wrap:anywhere}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:10px}
@media(min-width:640px){.grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
.k{background:var(--s1);border:1px solid var(--ln);border-radius:16px;padding:10px;min-width:0}
.k b{display:block;font-size:20px;line-height:1.3;font-variant-numeric:tabular-nums}.k span{color:var(--mu);font-size:11.5px}
.k.warn{border-color:var(--warn)}.k.bad{border-color:var(--bad)}
.mu{color:var(--mu);font-size:12px}.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
button,input,select,textarea{font:inherit;color:var(--tx)}
button{min-height:40px;border-radius:999px;border:1px solid var(--ln);background:var(--s2);padding:6px 13px;font-weight:600;font-size:13px;cursor:pointer}
button.p{background:var(--acc);color:#FFFFFF;border:0}button.d{background:var(--badb);color:var(--bad);border-color:var(--bad)}
button.ok{background:var(--okb);color:var(--ok)}button:disabled{opacity:.45}
input,select,textarea{width:100%;min-width:0;background:var(--bg);border:1px solid var(--ln);border-radius:12px;padding:9px 11px}
textarea{min-height:96px;resize:vertical}
.list .it{display:flex;gap:8px;align-items:center;padding:10px 2px;border-bottom:1px solid var(--ln);cursor:pointer;min-width:0}
.list .it:last-child{border-bottom:0}.it .t{flex:1;min-width:0}.it .t div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tag{display:inline-block;font-size:11px;border-radius:999px;padding:1px 8px;background:var(--s2);color:var(--mu);margin:1px 2px}
.tag.ok{background:var(--okb);color:var(--ok)}.tag.bad{background:var(--badb);color:var(--bad)}.tag.warn{background:var(--warnb);color:var(--warn)}.tag.acc{background:var(--tint);color:var(--acc)}
.kv{display:grid;grid-template-columns:minmax(0,40%) minmax(0,60%);gap:4px 8px;font-size:13px}.kv span:nth-child(odd){color:var(--mu)}
.chart{width:100%;height:110px;display:block}.chart rect{fill:var(--acc)}.chart text{fill:var(--mu);font-size:9px}
.tabs{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;margin-bottom:6px;scrollbar-width:none}.tabs::-webkit-scrollbar{display:none}
.tabs button{flex:0 0 auto;min-height:34px;font-size:12.5px}.tabs button.on{background:var(--tint);color:var(--acc);border-color:var(--acc)}
nav{position:fixed;bottom:0;left:0;right:0;z-index:6;display:flex;background:var(--s1);border-top:1px solid var(--ln);padding:4px 4px calc(4px + env(safe-area-inset-bottom))}
nav a{flex:1;text-align:center;font-size:11px;color:var(--mu);text-decoration:none;padding:5px 0;border-radius:12px;min-width:0}
nav a i{display:block;font-style:normal;font-size:18px;line-height:1.2}nav a.on{color:var(--acc);background:var(--tint)}
.more{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.more a{display:block;padding:14px;border-radius:16px;background:var(--s1);border:1px solid var(--ln);color:var(--tx);text-decoration:none;font-weight:600}
.pager{display:flex;justify-content:space-between;align-items:center;margin-top:8px}
#toast{position:fixed;bottom:calc(84px + env(safe-area-inset-bottom));left:12px;right:12px;z-index:9;background:var(--tx);color:var(--bg);padding:10px 14px;border-radius:14px;text-align:center}
#toast.bad{background:var(--bad);color:#FFFFFF}
#gate,#modal{position:fixed;inset:0;z-index:10;background:rgba(0,0,0,.45);display:grid;place-items:center;padding:16px}
#gate[hidden],#modal[hidden],#toast[hidden]{display:none}
.box{background:var(--s1);border-radius:20px;padding:16px;width:100%;max-width:420px;max-height:90vh;overflow:auto}
.bar{height:8px;border-radius:99px;background:var(--s2);overflow:hidden}.bar i{display:block;height:100%;background:var(--acc)}
.bar.warn i{background:var(--warn)}.bar.bad i{background:var(--bad)}
pre{white-space:pre-wrap;word-break:break-word;font-size:12px;margin:0}
.skel{color:var(--mu);padding:16px;text-align:center}
</style>
</head>
<body>
<header><svg class="cs-logo" viewBox="215 243 482 467" aria-hidden="true" focusable="false"><rect x="215" y="243" width="482" height="467" rx="92" fill="currentColor"/><path class="cs-logo-eye" fill="#f6f6f6" d="M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z"/><path class="cs-logo-eye" fill="#f6f6f6" d="M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z"/></svg><b>میز مدیریت کاسپیر</b><span class="role" id="role">…</span><span class="sp"></span><button id="refresh" aria-label="تازه‌سازی">⟳</button></header>
<main>
<section id="v-dash"><div class="skel">در حال بارگذاری…</div></section>
<section id="v-users" hidden></section>
<section id="v-user" hidden></section>
<section id="v-usage" hidden></section>
<section id="v-content" hidden></section>
<section id="v-more" hidden>
 <h2>بخش‌های دیگه</h2>
 <div class="more">
  <a href="#pay">💫 پرداخت‌ها</a><a href="#bc">📣 پیام همگانی</a><a href="#sys">🩺 سلامت سیستم</a><a href="#audit">🧾 گزارش کارها</a>
  <a href="#roles" id="m-roles">👥 نقش‌ها</a><a href="#fb">💬 بازخوردها</a><a href="/classic">🗂 میز گزینش و تنظیمات ربات</a><a href="/logout">🚪 خروج</a>
 </div>
</section>
<section id="v-pay" hidden></section>
<section id="v-bc" hidden></section>
<section id="v-sys" hidden></section>
<section id="v-audit" hidden></section>
<section id="v-roles" hidden></section>
<section id="v-fb" hidden></section>
</main>
<nav>
 <a href="#dash" data-v="dash"><i>📊</i>داشبورد</a><a href="#users" data-v="users"><i>👤</i>کاربرها</a><a href="#usage" data-v="usage"><i>⚡️</i>مصرف</a><a href="#content" data-v="content"><i>📚</i>محتوا</a><a href="#more" data-v="more"><i>☰</i>بیشتر</a>
</nav>
<div id="toast" hidden></div>
<div id="gate" hidden><div class="box"><h2 id="g-t">نشست مدیریتی فعال نیست</h2><p class="mu" id="g-m">توی ربات دستور /panel رو بفرست و از دکمهٔ پنل وارد شو.</p>
 <div id="g-totp" hidden><input id="g-code" inputmode="numeric" autocomplete="one-time-code" placeholder="کد ۶ رقمی"><div class="row" style="margin-top:8px"><button class="p" id="g-go">تأیید</button></div></div>
 <div id="g-tok"><input id="g-token" placeholder="لینک یا توکن ورود"><div class="row" style="margin-top:8px"><button class="p" id="g-login">ورود</button></div></div></div></div>
<div id="modal" hidden><div class="box"><h2 id="m-t"></h2><p class="mu" id="m-d"></p><div id="m-f"></div><div class="row" style="margin-top:10px"><button class="p" id="m-ok">تأیید</button><button id="m-no">بی‌خیال</button></div></div></div>
<script>
(function(){
"use strict";
var $=function(s,r){return (r||document).querySelector(s)};
var NL=String.fromCharCode(10);
var FA="۰۱۲۳۴۵۶۷۸۹";
function fd(x){return String(x==null?"":x).replace(/[0-9]/g,function(d){return FA[d]})}
function fa(n){if(n==null||n==="")return "—";var v=Number(n);return isFinite(v)?v.toLocaleString("fa-IR"):fd(n)}
function dt(d){return d?new Date(d).toLocaleString("fa-IR",{dateStyle:"short",timeStyle:"short"}):"—"}
function dd(d){return d?new Date(d).toLocaleDateString("fa-IR"):"—"}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function add(p){for(var i=1;i<arguments.length;i++){var c=arguments[i];if(c!=null)p.appendChild(typeof c==="string"?document.createTextNode(c):c)}return p}
function btn(label,cls,fn){var b=el("button",cls||"",label);b.type="button";b.onclick=fn;return b}
function tag(t,c){return el("span","tag"+(c?" "+c:""),t)}
var auth="",ME={role:""},tgInit="";
try{var h=new URLSearchParams((location.hash||"").replace(/^#/,"")).get("tgWebAppData");if(h){tgInit=h;sessionStorage.setItem("cpro_tgd",h)}else tgInit=sessionStorage.getItem("cpro_tgd")||""}catch(e){}
function theme(){var tg=window.Telegram&&window.Telegram.WebApp;var dark=(tg&&tg.colorScheme==="dark")||matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.classList.toggle("dark",!!dark)}
theme();
var tt;function toast(m,bad){var t=$("#toast");t.textContent=m;t.className=bad?"bad":"";t.hidden=false;clearTimeout(tt);tt=setTimeout(function(){t.hidden=true},3500)}
function fail(e){toast((e&&e.message)||"یه خطا پیش اومد",true)}
function b64u(s){try{var b=new TextEncoder().encode(s),x="";for(var i=0;i<b.length;i++)x+=String.fromCharCode(b[i]);return btoa(x).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")}catch(e){return ""}}
function gate(t,m){$("#g-t").textContent=t;$("#g-m").textContent=m;$("#g-totp").hidden=true;$("#g-tok").hidden=false;$("#gate").hidden=false}
function tgLogin(){
 var tg=window.Telegram&&window.Telegram.WebApp,init=(tg&&tg.initData)||tgInit;
 if(!init)return Promise.resolve(false);
 try{tg&&tg.ready();tg&&tg.expand()}catch(e){}
 return fetch("/api/auth/telegram",{method:"POST",headers:{"Content-Type":"application/json","X-Caspier-Admin":"1","X-Tg-InitData-B64":b64u(init)},body:JSON.stringify({initData:init})}).then(function(r){return r.json().then(function(d){if(!r.ok||!d.session_token)throw new Error(d.error||"ورود ناموفق بود");auth=d.session_token;$("#gate").hidden=true;return true})}).catch(function(e){gate("دسترسی تأیید نشد",e.message);return false});
}
var totpP=null;
function askTotp(){if(totpP)return totpP.p;var w={};w.p=new Promise(function(r){w.r=r});totpP=w;$("#g-t").textContent="تأیید دومرحله‌ای";$("#g-m").textContent="کد ۶ رقمی برنامهٔ احراز هویتت رو بزن.";$("#g-tok").hidden=true;$("#g-totp").hidden=false;$("#gate").hidden=false;return w.p}
$("#g-go").onclick=function(){fetch("/api/auth/totp",{method:"POST",headers:hdr({"Content-Type":"application/json"}),body:JSON.stringify({code:($("#g-code").value||"").trim()})}).then(function(r){return r.json().then(function(d){if(!r.ok)throw new Error(d.error||"کد درست نیست");if(d.session_token)auth=d.session_token;$("#gate").hidden=true;var w=totpP;totpP=null;w&&w.r(true)})}).catch(fail)};
$("#g-login").onclick=function(){fetch("/api/auth/token",{method:"POST",headers:{"Content-Type":"application/json","X-Caspier-Admin":"1"},body:JSON.stringify({token:$("#g-token").value})}).then(function(r){return r.json().then(function(d){if(!r.ok||!d.session_token)throw new Error(d.error||"توکن معتبر نیست");auth=d.session_token;$("#gate").hidden=true;boot()})}).catch(fail)};
function hdr(b){var h={"X-Caspier-Admin":"1"};for(var k in b||{})h[k]=b[k];if(auth)h.Authorization="Bearer "+auth;return h}
function api(p,body,again){
 var o={method:body!==undefined?"POST":"GET",headers:hdr(body!==undefined?{"Content-Type":"application/json"}:{})};
 if(body!==undefined)o.body=JSON.stringify(body);
 return fetch(p,o).then(function(r){
  if(r.status===401&&!again)return tgLogin().then(function(ok){if(ok)return api(p,body,true);gate("نشست مدیریتی فعال نیست","توی ربات دستور /panel رو بفرست و از دکمهٔ پنل وارد شو.");throw new Error("نشست فعال نیست")});
  return r.json().catch(function(){return {}}).then(function(j){
   if(r.status===403&&j.totp_required&&!again)return askTotp().then(function(){return api(p,body,true)});
   if(!r.ok)throw new Error(j.error||("خطا "+fd(r.status)));
   return j;
  });
 });
}
function download(p,name){fetch(p,{headers:hdr()}).then(function(r){if(!r.ok)throw new Error("دریافت فایل نشد");return r.blob()}).then(function(b){var a=el("a");a.href=URL.createObjectURL(b);a.download=name;document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove()},500)}).catch(fail)}
var mcb=null;
function modal(title,desc,fields,okLabel,danger,cb){$("#m-t").textContent=title;$("#m-d").textContent=desc||"";var f=$("#m-f");f.textContent="";(fields||[]).forEach(function(x){f.appendChild(x)});var ok=$("#m-ok");ok.textContent=okLabel||"تأیید";ok.className=danger?"d":"p";mcb=cb;$("#modal").hidden=false}
$("#m-no").onclick=function(){$("#modal").hidden=true;mcb=null};
$("#m-ok").onclick=function(){var c=mcb;$("#modal").hidden=true;mcb=null;if(c)c()};
function inp(ph,type,val){var i=el(type==="area"?"textarea":"input");if(type&&type!=="area")i.type=type;i.placeholder=ph||"";if(val!=null)i.value=val;i.style.marginTop="6px";return i}
function can(need){var L={support:1,admin:2,owner:3};return (L[ME.role]||0)>=(L[need]||9)}
function chart(days,map,label){
 var w=320,h=110,n=days.length||1,max=1,i;for(i=0;i<days.length;i++)max=Math.max(max,Number((map||{})[days[i]])||0);
 var bw=w/n,s='<svg class="chart" viewBox="0 0 '+w+' '+h+'" preserveAspectRatio="none" role="img" aria-label="'+label+'">';
 for(i=0;i<days.length;i++){var v=Number((map||{})[days[i]])||0,bh=Math.round((v/max)*(h-22));s+='<rect x="'+(i*bw+1)+'" y="'+(h-12-bh)+'" width="'+Math.max(1,bw-2)+'" height="'+bh+'" rx="2"><title>'+fd(days[i])+": "+fa(v)+'</title></rect>'}
 s+='<text x="'+(w-2)+'" y="'+(h-1)+'" text-anchor="end">'+fd(days[0]?days[0].slice(5):"")+'</text><text x="2" y="'+(h-1)+'">'+fd(days.length?days[days.length-1].slice(5):"")+'</text><text x="'+(w-2)+'" y="9" text-anchor="end">'+fa(max)+'</text></svg>';
 var c=el("div","card");add(c,el("h3","",label));var d=el("div");d.innerHTML=s;c.appendChild(d);return c;
}
function kpi(label,val,cls){var k=el("div","k"+(cls?" "+cls:""));add(k,el("b","",val),el("span","",label));return k}
function pager(page,total,size,go){var p=el("div","pager");var pages=Math.max(1,Math.ceil((total||0)/size));add(p,btn("قبلی","",function(){go(page-1)}),el("span","mu","صفحهٔ "+fa(page+1)+" از "+fa(pages)),btn("بعدی","",function(){go(page+1)}));p.firstChild.disabled=page<=0;p.lastChild.disabled=page+1>=pages;return p}
function missingNote(m){if(!m||!m.length)return null;return el("div","card mu","بعضی آمارها تقریبی‌ان؛ برای عدد دقیق، فایل RUN_THIS_ADMIN_IN_SUPABASE.sql رو توی Supabase اجرا کن.")}
var SUBJ={biology:"زیست",chemistry:"شیمی",physics:"فیزیک",math:"ریاضی"};
var STL={invited:"دعوت‌شده",awaiting_contact:"منتظر شماره",awaiting_otp:"منتظر کد",verified:"تأییدشده",declined:"انصراف"};
var STG={not_started:"شروع نشده",q_goal:"سؤال هدف",q_motivation:"سؤال انگیزه",q_evidence:"سؤال شواهد",q_commitment:"سؤال تعهد",under_review:"در حال بررسی",needs_evidence:"نیاز به شواهد",ready_for_admin:"آمادهٔ تصمیم",admitted:"پذیرفته",rejected:"رد شده"};
var FEAT={chat:"گفت‌وگو",voice:"صوتی",photo:"عکس",tts:"خواندن با صدا",guest:"مهمان"};

/* ---------------- dashboard ---------------- */
function vDash(){
 var v=$("#v-dash");
 return api("/api/pro/dashboard").then(function(d){
  v.textContent="";var k=d.kpi;
  add(v,missingNote(d.missing));
  var g=el("div","grid");
  add(g,kpi("کل کاربرها",fa(k.users_total)),kpi("ثبت‌نام امروز / ۷ روز",fa(k.new_today)+" / "+fa(k.new_7d)),kpi("فعال امروز",fa(k.active_today)),kpi("فعال ۷ / ۳۰ روز",fa(k.active_7d)+" / "+fa(k.active_30d)),
   kpi("پرمیوم فعال (+آزمایشی)",fa(k.premium_active)+" (+"+fa(k.trial_active)+")"),kpi("درآمد ستاره (۳۰ روز)",fa(k.stars_total)+" ("+fa(k.stars_30d)+")"),
   kpi("هوش امروز از سقف",fa(k.ai_today)+" / "+fa(k.ai_quota),k.ai_quota&&k.ai_today/k.ai_quota>0.8?"warn":""),kpi("بازدهی حافظهٔ پاسخ",k.cache_hit_rate==null?"—":fa(k.cache_hit_rate)+"٪"),
   kpi("خطای برنامه امروز / ۷ روز",fa(k.errors_today)+" / "+fa(k.errors_7d),k.errors_today>0?"warn":""),kpi("پیام‌های گیرکرده",fa(k.dead_letters),k.dead_letters>0?"bad":""),
   kpi("بانک سؤال",fa(k.bank_total)),kpi("به‌روزرسانی",d.maintenance&&d.maintenance.on?"روشن 🛠":"خاموش ✅",d.maintenance&&d.maintenance.on?"warn":""));
  v.appendChild(g);
  var st=el("div","card");add(st,el("h3","","وضعیت"));
  var wd=d.watchdog;add(st,el("div","",wd?(wd.problems.length?"🚨 پایشگر: "+wd.problems.length.toLocaleString("fa-IR")+" مشکل باز":"✅ پایشگر: همه‌چی سالمه")+" · آخرین بررسی "+dt(wd.last_run):"پایشگر هنوز گزارشی نداده."));
  add(st,el("div","",d.bot?(d.bot.ok?"✅ ربات در دسترسه":"⚠️ ربات جواب نمی‌ده"):"نشانی ربات تنظیم نشده."));
  add(st,el("div","",d.backup?(d.backup.ok?"✅ آخرین پشتیبان: "+dt(d.backup.at):"⚠️ پشتیبان آخر ناموفق بود"):"از پشتیبان روزانه هنوز خبری ثبت نشده."));
  v.appendChild(st);
  if(k.bank_by_subject){var bs=el("div","card");add(bs,el("h3","","بانک سؤال به تفکیک درس"));var r=el("div","row");Object.keys(k.bank_by_subject).forEach(function(s){r.appendChild(tag((SUBJ[s]||s)+": "+fa(k.bank_by_subject[s]),"acc"))});bs.appendChild(r);v.appendChild(bs)}
  var S=d.series;add(v,chart(S.days,S.signups,"ثبت‌نام روزانه"),chart(S.days,S.ai,"درخواست‌های هوش کاسپیر"),chart(S.days,S.stars,"درآمد ستاره"));
  if(S.active)add(v,chart(S.days,S.active,"دانش‌آموزهای فعال در تمرین"));
  add(v,el("p","mu","به‌روز شده: "+dt(d.at)));
 });
}

/* ---------------- users ---------------- */
var US={q:"",filter:"",page:0};
function vUsers(){
 var v=$("#v-users");v.textContent="";
 var c=el("div","card"),q=inp("جست‌وجو: اسم، یوزرنیم، شناسهٔ تلگرام یا شماره","search",US.q);q.style.marginTop="0";
 q.onkeydown=function(e){if(e.key==="Enter"){US.q=q.value;US.page=0;load()}};
 var tabs=el("div","tabs");[["","همه"],["access","دسترسی دارن"],["premium","پرمیوم"],["verified","تأییدشده"],["pending","در انتظار"],["banned","مسدود"],["declined","انصراف"]].forEach(function(f){var b=btn(f[1],US.filter===f[0]?"on":"",function(){US.filter=f[0];US.page=0;vUsers()});tabs.appendChild(b)});
 add(c,q,el("div","row"),tabs);c.children[1].style.marginTop="6px";add(c.children[1],btn("بگرد","p",function(){US.q=q.value;US.page=0;load()}));
 var list=el("div","card list");add(v,c,list);
 function load(){list.textContent="";list.appendChild(el("div","skel","در حال جست‌وجو…"));
  var p=new URLSearchParams({page:String(US.page)});if(US.q)p.set("q",US.q);if(US.filter)p.set("filter",US.filter);
  return api("/api/pro/users?"+p).then(function(d){list.textContent="";
   add(list,el("div","mu",fa(d.total)+" نفر"));
   if(!d.rows.length)add(list,el("div","skel","کسی پیدا نشد."));
   d.rows.forEach(function(u){var it=el("div","it"),t=el("div","t");
    add(t,el("div","",(u.first_name||"بی‌نام")+(u.username?" · @"+u.username:"")),el("div","mu",fd(u.telegram_user_id)+" · "+(u.phone||"—")+" · دیده‌شده "+dt(u.last_seen_at)));
    var tg=el("div");if(u.app_access_granted)tg.appendChild(tag("دسترسی","ok"));if(u.premium!=="none")tg.appendChild(tag(u.premium==="trial"?"آزمایشی":"پرمیوم","acc"));if(u.banned)tg.appendChild(tag("مسدود","bad"));if(u.bot_blocked)tg.appendChild(tag("ربات رو بسته","warn"));
    add(it,t,tg);it.onclick=function(){location.hash="user/"+u.telegram_user_id};list.appendChild(it)});
   list.appendChild(pager(US.page,d.total,d.page_size,function(n){US.page=n;load()}));
  }).catch(function(e){list.textContent="";fail(e)});
 }
 return load();
}

/* ---------------- user detail ---------------- */
function act(path,body,ok,after){return api(path,body).then(function(r){toast(typeof ok==="function"?ok(r):ok||"انجام شد ✓");if(after)after(r);return r}).catch(fail)}
function vUser(id){
 var v=$("#v-user");v.textContent="";v.appendChild(el("div","skel","در حال بارگذاری…"));
 return api("/api/pro/users/"+id).then(function(d){
  v.textContent="";var m=d.member,base="/api/pro/users/"+id,reload=function(){vUser(id)};
  var h=el("div","card");add(h,el("h2","",(m.first_name||"بی‌نام")+(m.username?" · @"+m.username:"")),el("div","mu","شناسه "+fd(m.telegram_user_id)+" · "+(m.phone||"—")));
  var tg=el("div","row");tg.style.marginTop="6px";tg.appendChild(tag(m.app_access_granted?"دسترسی داره":"دسترسی نداره",m.app_access_granted?"ok":""));tg.appendChild(tag(d.premium.active?(d.premium.kind==="trial"?"آزمایشی تا ":"پرمیوم تا ")+dd(d.premium.kind==="trial"?d.premium.trial_until:d.premium.until):"بدون پرمیوم",d.premium.active?"acc":""));
  if(d.ban)tg.appendChild(tag("مسدود: "+d.ban.reason,"bad"));if(d.link&&d.link.bot_blocked)tg.appendChild(tag("ربات رو بسته","warn"));h.appendChild(tg);v.appendChild(h);
  /* actions */
  var a=el("div","card");add(a,el("h3","","کارها"));var r=el("div","row");
  if(can("admin")){
   r.appendChild(btn(m.app_access_granted?"گرفتن دسترسی":"دادن دسترسی",m.app_access_granted?"d":"ok",function(){var g=!m.app_access_granted;modal(g?"دادن دسترسی":"گرفتن دسترسی",g?"این کاربر وارد پلتفرم یادگیری می‌شه.":"نشست‌های فعالش هم بسته می‌شه.",[],"تأیید",!g,function(){act(base+"/access",{grant:g},null,reload)})}));
   r.appendChild(btn("پرمیوم","",function(){var days=inp("چند روز؟ (۱ تا ۳۶۶)","number","30");var sel=el("select");[["extend","تمدید / اضافه"],["grant","دادن"],["revoke","گرفتن پرمیوم"]].forEach(function(o){var op=el("option","",o[1]);op.value=o[0];sel.appendChild(op)});sel.style.marginTop="6px";
    modal("پرمیوم","",[sel,days],"ثبت",false,function(){act(base+"/premium",{action:sel.value,days:Number(fdLatin(days.value))},"پرمیوم به‌روز شد ✓",reload)})}));
   r.appendChild(btn("صفر کردن سهمیهٔ امروز","",function(){modal("صفر کردن سهمیه","شمارندهٔ امروز هوش کاسپیر برای این کاربر صفر می‌شه.",[],"صفر کن",false,function(){act(base+"/quota-reset",{},"سهمیه صفر شد ✓",reload)})}));
   r.appendChild(btn("سقف شخصی","",function(){var L=d.ai.limits,c=inp("گفت‌وگو در روز (خالی = پیش‌فرض)","number",L.chat.override),vo=inp("صوتی در روز","number",L.voice.override),t=inp("خواندن با صدا در روز","number",L.tts.override);
    modal("سقف شخصی هوش کاسپیر","پیش‌فرض الان: گفت‌وگو "+fa(L.chat.base)+"، صوتی "+fa(L.voice.base)+"، صدا "+fa(L.tts.base),[c,vo,t],"ذخیره",false,function(){act(base+"/limits",{chat:numOrNull(c.value),voice:numOrNull(vo.value),tts:numOrNull(t.value)},"سقف ذخیره شد ✓",reload)})}));
   r.appendChild(btn(d.ban?"رفع مسدودی":"مسدود کردن",d.ban?"ok":"d",function(){if(d.ban){modal("رفع مسدودی","",[],"رفع کن",false,function(){act(base+"/ban",{ban:false},"مسدودی برداشته شد ✓",reload)});return}var why=inp("دلیل (لازمه)","area");modal("مسدود کردن","دسترسی و نشست‌هاش بسته می‌شه و ربات هم جوابش رو نمی‌ده.",[why],"مسدود کن",true,function(){act(base+"/ban",{ban:true,reason:why.value},"مسدود شد",reload)})}));
   r.appendChild(btn("خروج از همهٔ دستگاه‌ها","",function(){modal("خروج اجباری","همهٔ نشست‌های پلتفرمش بسته می‌شه.",[],"خارجش کن",true,function(){act(base+"/logout",{},function(x){return fa(x.sessions_revoked)+" نشست بسته شد"},reload)})}));
   r.appendChild(btn("خروجی JSON","",function(){download(base+"/export","caspier-user-"+id+".json")}));
  }
  r.appendChild(btn("پیام مستقیم","p",function(){var t=inp("متن پیام","area");modal("پیام به "+(m.first_name||"کاربر"),"",[t],"بفرست",false,function(){act(base+"/message",{text:t.value},function(x){return x.delivered_now?"پیام رسید ✓":x.blocked?"کاربر ربات رو بسته":"توی صف ارسال قرار گرفت"})})}));
  if(can("owner"))r.appendChild(btn("حذف حساب","d",function(){var i1=inp("شناسهٔ کاربر رو دوباره بنویس"),i2=inp("کلمهٔ «حذف» رو بنویس");modal("حذف کامل حساب","این کار برگشت نداره: اطلاعات، نشست‌ها و حساب پلتفرمش پاک می‌شه (سابقهٔ پرداخت می‌مونه).",[i1,i2],"حذف همیشگی",true,function(){act(base+"/delete",{confirm_id:fdLatin(i1.value).trim(),confirm:i2.value.trim()},"حساب حذف شد",function(){location.hash="users"})})}));
  a.appendChild(r);v.appendChild(a);
  /* profile */
  var p=el("div","card");add(p,el("h3","","نمایه و پذیرش"));var kv=el("div","kv");
  [["وضعیت",STL[m.status]||m.status],["مرحلهٔ گزینش",STG[m.screening_stage]||m.screening_stage],["امتیاز",fa(m.total_score)],["ثبت‌نام",dt(m.created_at)],["تأیید",dt(m.verified_at)],["پذیرش",dt(m.admitted_at)],["معرف",m.referred_by?fd(m.referred_by):"—"],["زبان",m.lang||"—"],["آخرین حضور",dt(d.link&&d.link.last_seen_at)],["حساب پلتفرم",d.platform?"از "+dd(d.platform.created_at)+" · ورود "+dt(d.platform.last_login_at):"وصل نیست"],["سطح گرافیک",gfxText(d.graphics)]].forEach(function(x){add(kv,el("span","",x[0]),el("span","",x[1]==null?"—":String(x[1])))});
  p.appendChild(kv);
  if(m.screening&&(m.screening.goal||m.screening.ai_summary)){var det=el("details");add(det,el("summary","mu","پاسخ‌های گزینش"),el("pre","",[m.screening.goal,m.screening.motivation,m.screening.evidence,m.screening.commitment,m.screening.ai_summary].filter(Boolean).join(NL+NL)));p.appendChild(det)}
  v.appendChild(p);
  /* AI usage */
  var ai=el("div","card");add(ai,el("h3","","مصرف هوش کاسپیر"));var today=d.ai.today,L2=d.ai.limits;
  [["chat",L2.chat],["voice",L2.voice],["tts",L2.tts],["photo",null]].forEach(function(x){var used=today[x[0]]||0,cap=x[1]?(x[1].override!=null?x[1].override:x[1].base):null;var row=el("div");add(row,el("div","",FEAT[x[0]]+": "+fa(used)+(cap!=null?" از "+fa(cap)+(x[1].override!=null?" (سقف شخصی)":""):"")));if(cap){var b=el("div","bar"+(used>=cap?" bad":used/cap>0.8?" warn":""));var i=el("i");i.style.width=Math.min(100,Math.round(used/cap*100))+"%";b.appendChild(i);row.appendChild(b)}ai.appendChild(row)});
  var days=Object.keys(d.ai.by_day).sort().reverse().slice(0,14);if(days.length){var t2=el("div","mu");t2.style.marginTop="8px";days.forEach(function(dy){var u=d.ai.by_day[dy];add(t2,el("div","",fd(dy)+" · گفت‌وگو "+fa(u.chat)+" · صوتی "+fa(u.voice)+" · عکس "+fa(u.photo)+" · صدا "+fa(u.tts)))});ai.appendChild(t2)}
  v.appendChild(ai);
  /* learning */
  var le=el("div","card");add(le,el("h3","","یادگیری"));var lg=d.learning;
  add(le,el("div","",lg.attempts==null?"هنوز تمرینی ثبت نشده.":fa(lg.attempts)+" جواب · درصد درستی "+(lg.accuracy==null?"—":fa(lg.accuracy)+"٪")));
  if(lg.by_subject){var rr=el("div","row");Object.keys(lg.by_subject).forEach(function(s){var x=lg.by_subject[s];rr.appendChild(tag((SUBJ[s]||s)+": "+fa(x.correct)+"/"+fa(x.n)))});le.appendChild(rr)}
  if(lg.summary&&lg.summary.mastery&&lg.summary.mastery.length){add(le,el("div","mu","ضعیف‌ترین مباحث:"));lg.summary.mastery.slice(0,8).forEach(function(x){add(le,el("div","",fd(x.topic)+" · "+fa(x.mastery)+"٪"))})}
  if(d.exams.length){add(le,el("h3","","آزمون‌ها"));d.exams.forEach(function(e){add(le,el("div","",(SUBJ[e.subject]||e.subject||"ترکیبی")+" · "+(e.score_pct==null?"نیمه‌کاره":fa(e.score_pct)+"٪")+" · "+dt(e.started_at)))})}
  if(d.coach){add(le,el("h3","","مربی کاسپیر"),el("div","",(d.coach.enabled?"روشن":"خاموش")+(d.coach.admin_blocked?" · بسته‌شده توسط مدیر":"")+(d.coach.stopped?" · کاربر خاموشش کرده":"")+" · آخرین پیام "+dt(d.coach.last_sent_at)))}
  v.appendChild(le);
  /* payments */
  var pay=el("div","card");add(pay,el("h3","","پرمیوم و پرداخت‌ها"),el("div","","جمع پرداخت: "+fa(d.stars_paid)+" ستاره"+(d.premium.trial_days!=null?" · دورهٔ آزمایشی "+fa(d.premium.trial_days)+" روز":"")));
  d.payments.forEach(function(x){add(pay,el("div","mu",fa(x.amount)+" ستاره · "+fa(x.days)+" روز · "+dt(x.created_at)+(x.refunded_at?" · برگشت خورده":"")))});
  if(d.medals&&d.medals.list){var mr=el("div","row");(d.medals.list||[]).forEach(function(md){mr.appendChild(tag(md.title||md.id||"مدال","acc"))});pay.appendChild(mr)}
  v.appendChild(pay);
  /* sessions */
  var se=el("div","card");add(se,el("h3","","نشست‌ها و دستگاه‌ها"));if(!d.sessions.length)add(se,el("div","mu","نشستی ثبت نشده."));d.sessions.forEach(function(s){add(se,el("div","",(s.device||"دستگاه نامشخص")+" · "+(s.active?"فعال":"بسته")+" · آخرین حضور "+dt(s.last_seen_at)))});v.appendChild(se);
  /* feedback / reports / audit */
  var fb=el("div","card");add(fb,el("h3","","بازخورد و گزارش‌ها"));if(!d.feedback.length&&!d.reports.length)add(fb,el("div","mu","چیزی نفرستاده."));
  d.feedback.forEach(function(f){add(fb,el("div","","💬 "+f.text),el("div","mu",dt(f.created_at)))});d.reports.forEach(function(x){add(fb,el("div","","🚩 "+x.reason+(x.note?" · "+x.note:"")+" · "+x.status))});v.appendChild(fb);
  var au=el("div","card");add(au,el("h3","","سابقهٔ کارهای مدیریتی"));if(!d.audit.length)add(au,el("div","mu","هنوز کاری ثبت نشده."));d.audit.forEach(function(x){add(au,el("div","mu",dt(x.created_at)+" · "+x.admin_email+" · "+x.action))});v.appendChild(au);
 });
}
function gfxText(g){if(g==null)return "ثبت نشده";if(typeof g!=="object")return fd(g);var P={auto:"خودکار",lite:"سبک",full:"کامل"},T={full:"کامل",mid:"متوسط",lite:"سبک"};if(g.pick){var t=(g.devices||[]).map(function(x){return T[x.tier]||x.tier}).join("، ");return "انتخاب: "+(P[g.pick]||g.pick)+(t?" · دستگاه‌ها: "+t:"")}return fd(JSON.stringify(g))}
function fdLatin(s){return String(s||"").replace(/[۰-۹]/g,function(c){return String(FA.indexOf(c))})}
function numOrNull(s){s=fdLatin(s).trim();return s===""?null:Number(s)}

/* ---------------- usage ---------------- */
function vUsage(){
 var v=$("#v-usage");
 return Promise.all([api("/api/pro/usage?days=14"),api("/api/pro/flags")]).then(function(res){
  var d=res[0],f=res[1];v.textContent="";add(v,missingNote(d.missing));
  var g=el("div","grid");Object.keys(d.feature_today).forEach(function(k){g.appendChild(kpi(FEAT[k]+" امروز",fa(d.feature_today[k])))});g.appendChild(kpi("کل امروز از سقف",fa(d.ai_all_today)+" / "+fa(d.limits.global)));v.appendChild(g);
  var gu=el("div","card");add(gu,el("h3","","نگهبان مصرف"));[["ai","هوش کاسپیر"],["requests","درخواست‌ها"]].forEach(function(x){var q=d.guard[x[0]];add(gu,el("div","",x[1]+": "+fa(q.used)+" از "+fa(q.cap)+" ("+fa(q.pct)+"٪)"));var b=el("div","bar"+(q.state==="degrade"?" bad":q.state==="warn"?" warn":""));var i=el("i");i.style.width=Math.min(100,q.pct)+"%";b.appendChild(i);gu.appendChild(b)});v.appendChild(gu);
  if(d.series.ai)v.appendChild(chart(d.days,d.series.ai,"درخواست‌های هوش کاسپیر"));if(d.series.req)v.appendChild(chart(d.days,d.series.req,"درخواست‌های کل"));
  var tu=el("div","card list");add(tu,el("h3","","پرمصرف‌ترین‌های امروز"));if(!d.top_users.length)add(tu,el("div","mu","امروز هنوز مصرفی نبوده."));
  d.top_users.forEach(function(u){var it=el("div","it"),t=el("div","t");add(t,el("div","",(u.name||"کاربر")+(u.tg_id?" · "+fd(u.tg_id):"")),el("div","mu","گفت‌وگو "+fa(u.chat)+" · صوتی "+fa(u.voice)+" · صدا "+fa(u.tts)+" · عکس "+fa(u.photo)));add(it,t,tag(fa(u.total),"acc"));if(u.tg_id)it.onclick=function(){location.hash="user/"+u.tg_id};tu.appendChild(it)});v.appendChild(tu);
  var rh=el("div","card");add(rh,el("h3","","برخورد با سقف‌ها (یک ساعت اخیر)"));if(!d.rate_hits.length)add(rh,el("div","mu","موردی نیست."));
  d.rate_hits.slice(0,25).forEach(function(x){var row=el("div","");add(row,el("span","",(x.label||x.key)+" · "+fa(x.n)+(x.max?" از "+fa(x.max):"")),x.at_limit?tag(x.ip?"آی‌پی مسدود موقت":"به سقف رسیده","bad"):null);rh.appendChild(row)});v.appendChild(rh);
  /* flags */
  var fc=el("div","card");add(fc,el("h3","","تنظیم سقف‌ها و کلیدها"),el("div","mu",can("owner")?"خالی بذاری یعنی مقدار پیش‌فرض سرور. تغییرها تا یک دقیقه به ربات و پلتفرم می‌رسه.":"فقط مالک می‌تونه این‌ها رو تغییر بده."));
  var inputs={};f.flags.forEach(function(x){var lab=el("div","mu",x.label+" — الان: "+fd(x.override!=null?x.override:x.env!=null?x.env:x.default)+(x.override!=null?" (از پنل)":""));lab.style.marginTop="8px";var i;
   if(x.kind==="enum"){i=el("select");[["","پیش‌فرض سرور"],["on","روشن"],["off","خاموش"],["admins","فقط مدیرها"]].forEach(function(o){var op=el("option","",o[1]);op.value=o[0];i.appendChild(op)});i.value=x.override||""}else{i=inp(fd(x.min)+" تا "+fd(x.max),"number",x.override)}
   i.disabled=!can("owner");inputs[x.key]=i;add(fc,lab,i)});
  var pf=f.platform;var aiSel=null;if(pf){aiSel=el("select");[["1","هوش کاسپیر روشن"],["0","هوش کاسپیر خاموش (همه‌جا)"]].forEach(function(o){var op=el("option","",o[1]);op.value=o[0];aiSel.appendChild(op)});aiSel.value=pf.ai_enabled?"1":"0";aiSel.disabled=!can("owner");aiSel.style.marginTop="10px";fc.appendChild(aiSel)}
  if(can("owner"))add(fc,el("div","row"),null).lastChild.appendChild(btn("ذخیرهٔ تنظیم‌ها","p",function(){var set={};Object.keys(inputs).forEach(function(k){var val=fdLatin(inputs[k].value).trim();var cur=f.flags.filter(function(x){return x.key===k})[0].override;if((cur||"")!==val)set[k]=val===""?null:(inputs[k].tagName==="SELECT"?val:Number(val))});var body={set:set};if(aiSel&&(aiSel.value==="1")!==pf.ai_enabled)body.platform={ai_enabled:aiSel.value==="1"};
   if(!Object.keys(set).length&&!body.platform){toast("چیزی تغییر نکرده");return}modal("ذخیرهٔ تنظیم‌ها","این تغییرها برای همهٔ کاربرها اعمال می‌شه.",[],"ذخیره",false,function(){act("/api/pro/flags",body,"ذخیره شد ✓",function(){vUsage()})})}));
  if(fc.lastChild&&fc.lastChild.className==="row")fc.lastChild.style.marginTop="10px";
  v.appendChild(fc);
 });
}

/* ---------------- content ---------------- */
var CS={tab:"reports",page:0,subject:"",status:"",q:""};
function vContent(){
 var v=$("#v-content");v.textContent="";var tabs=el("div","tabs");
 [["reports","گزارش‌های اشتباه"],["bank","بانک سؤال"],["coverage","پوشش درسی"]].forEach(function(t){tabs.appendChild(btn(t[1],CS.tab===t[0]?"on":"",function(){CS.tab=t[0];CS.page=0;vContent()}))});v.appendChild(tabs);
 var box=el("div");v.appendChild(box);
 if(CS.tab==="reports")return api("/api/pro/content/reports").then(function(d){
  if(!d.installed){box.appendChild(el("div","card mu","صف گزارش‌ها هنوز نصب نشده."));return}
  if(!d.rows.length)box.appendChild(el("div","card skel","گزارش بازی نیست 🎉"));
  d.rows.forEach(function(r){var q=r.question||{},c=el("div","card");add(c,el("div","mu",(SUBJ[q.subject]||q.subject||"")+" · "+(q.topic||"")+" · "+fa(r.open)+" گزارش"),el("div","",q.stem||""));
   (q.options||[]).forEach(function(o,i){add(c,el("div",i===q.correct_index?"tag ok":"",fd(i+1)+") "+o))});
   (r.reports||[]).forEach(function(x){add(c,el("div","mu","🚩 "+x.reason+(x.note?": "+x.note:"")))});
   if(can("admin")){var row=el("div","row");row.style.marginTop="8px";
    row.appendChild(btn("سؤال درسته","ok",function(){act("/api/pro/content/reports/"+q.id,{action:"keep"},"گزارش‌ها بسته شد ✓",vContent)}));
    row.appendChild(btn("اصلاح","",function(){var ci=inp("شمارهٔ گزینهٔ درست (۱ تا ۴)","number",q.correct_index!=null?q.correct_index+1:"");var ex=inp("پاسخ تشریحی تازه (اختیاری)","area",q.explanation||"");modal("اصلاح سؤال","",[ci,ex],"ثبت",false,function(){var body={action:"fix"};var n=numOrNull(ci.value);if(n!=null)body.correct_index=n-1;if(ex.value.trim()&&ex.value!==q.explanation)body.explanation=ex.value;act("/api/pro/content/reports/"+q.id,body,"اصلاح شد ✓",vContent)})}));
    row.appendChild(btn("مخفی کن","d",function(){act("/api/pro/content/reports/"+q.id,{action:"hide"},"سؤال مخفی شد",vContent)}));c.appendChild(row)}
   box.appendChild(c)});
 });
 if(CS.tab==="coverage")return api("/api/pro/content/coverage").then(function(d){
  var c=el("div","card");add(c,el("h3","","بانک و برنامهٔ درسی"));var kv=el("div","kv");var cur=d.curriculum||{},b=d.bank||{};
  [["کل سؤال‌های تأییدشده",fa(b.total)],["کتاب‌ها (نقشه‌دار)",fa(cur.books)+" ("+fa(cur.mapped_books)+")"],["فصل‌ها / درس‌ها",fa(cur.chapters)+" / "+fa(cur.lessons)],["گزارش باز",fa(cur.open_reports)],["سؤال تازه در ۲۴ ساعت",fa(d.topup.new_24h)],["تولید خودکار امروز",fa(d.topup.generated_today)+" · "+dt(d.topup.last_at)],["مبحث‌ها",fa(d.topics_total)]].forEach(function(x){add(kv,el("span","",x[0]),el("span","",x[1]))});c.appendChild(kv);box.appendChild(c);
  var t=el("div","card");add(t,el("h3","","کم‌سؤال‌ترین مبحث‌ها"));d.thin_topics.forEach(function(x){add(t,el("div","",fd(x.topic_id)+" · "+fa(x.n)+" سؤال"))});box.appendChild(t);
 });
 /* bank */
 var f=el("div","card"),q=inp("جست‌وجو در صورت سؤال","search",CS.q);q.style.marginTop="0";var sub=el("select"),stt=el("select");
 [["","همهٔ درس‌ها"],["biology","زیست"],["chemistry","شیمی"],["physics","فیزیک"],["math","ریاضی"]].forEach(function(o){var op=el("option","",o[1]);op.value=o[0];sub.appendChild(op)});sub.value=CS.subject;
 [["","همهٔ وضعیت‌ها"],["active","فعال"],["flagged","گزارش‌شده"],["retired","مخفی"]].forEach(function(o){var op=el("option","",o[1]);op.value=o[0];stt.appendChild(op)});stt.value=CS.status;
 var row=el("div","row");row.style.marginTop="6px";sub.style.flex=stt.style.flex="1";add(row,sub,stt,btn("بگرد","p",function(){CS.q=q.value;CS.subject=sub.value;CS.status=stt.value;CS.page=0;vContent()}));add(f,q,row);box.appendChild(f);
 var p=new URLSearchParams({page:String(CS.page)});if(CS.q)p.set("q",CS.q);if(CS.subject)p.set("subject",CS.subject);if(CS.status)p.set("status",CS.status);
 return api("/api/pro/content/questions?"+p).then(function(d){
  if(!d.installed){box.appendChild(el("div","card mu","بانک سؤال هنوز نصب نشده."));return}
  add(box,el("div","mu",fa(d.total)+" سؤال"));
  d.rows.forEach(function(x){var c=el("div","card");add(c,el("div","mu",(SUBJ[x.subject]||x.subject)+" · "+x.topic+" · "+x.difficulty+" · "+(x.status||(x.validated?"active":"retired"))+" · درستی "+(x.answered_count?fa(Math.round(x.correct_count/x.answered_count*100))+"٪":"—")),el("div","",x.stem));
   if(can("admin")){var r2=el("div","row");r2.style.marginTop="6px";r2.appendChild(btn("ویرایش","",function(){editQ(x)}));var hid=x.status==="retired"||x.validated===false;r2.appendChild(btn(hid?"نمایش دوباره":"مخفی کن",hid?"ok":"d",function(){act("/api/pro/content/questions/"+x.id,{hidden:!hid},"انجام شد ✓",vContent)}));c.appendChild(r2)}
   box.appendChild(c)});
  box.appendChild(pager(CS.page,d.total,d.page_size,function(n){CS.page=n;vContent()}));
 });
}
function editQ(x){var st=inp("صورت سؤال","area",x.stem),ops=(x.options||[]).map(function(o,i){return inp("گزینهٔ "+fd(i+1),"text",o)}),ci=inp("شمارهٔ گزینهٔ درست (۱ تا ۴)","number",x.correct_index+1),ex=inp("پاسخ تشریحی","area",x.explanation);
 modal("ویرایش سؤال","",[st].concat(ops,[ci,ex]),"ذخیره",false,function(){act("/api/pro/content/questions/"+x.id,{stem:st.value,options:ops.map(function(o){return o.value}),correct_index:(numOrNull(ci.value)||1)-1,explanation:ex.value},"ذخیره شد ✓",vContent)})}

/* ---------------- feedback ---------------- */
var FB={page:0};
function vFb(){var v=$("#v-fb");return api("/api/pro/feedback?page="+FB.page).then(function(d){v.textContent="";add(v,el("h2","","بازخوردهای کاربرها"));
 if(!d.installed){v.appendChild(el("div","card mu","جدول بازخورد هنوز ساخته نشده."));return}
 d.rows.forEach(function(f){var c=el("div","card");add(c,el("div","mu",(f.name||"کاربر")+" · "+fd(f.telegram_user_id)+" · "+dt(f.created_at)),el("div","",f.text));var r=el("div","row");r.style.marginTop="6px";
  r.appendChild(btn("جواب","p",function(){var t=inp("متن جواب","area");modal("جواب بازخورد","",[t],"بفرست",false,function(){act("/api/pro/feedback/"+f.id,{action:"reply",text:t.value},"جواب فرستاده شد ✓",vFb)})}));
  r.appendChild(btn(f.done?"باز کن":"رسیدگی شد",f.done?"":"ok",function(){act("/api/pro/feedback/"+f.id,{action:f.done?"reopen":"done"},null,vFb)}));
  r.appendChild(btn("نمایه","",function(){location.hash="user/"+f.telegram_user_id}));if(f.done)c.style.opacity=".6";c.appendChild(r);v.appendChild(c)});
 v.appendChild(pager(FB.page,(FB.page+1)*20+(d.rows.length===20?1:0),20,function(n){FB.page=n;vFb()}));
})}

/* ---------------- payments ---------------- */
var PY={page:0,filter:""};
function vRefReq(v){var c=el("div","card");add(c,el("h3","","درخواست‌های بازپرداخت"),el("div","mu","بازپرداخت خودکار نداریم: هر درخواست را بررسی کن و تصمیم بگیر."));v.insertBefore(c,v.children[1]||null);
 api("/api/pro/refund-requests").then(function(d){var l=el("div","list");(d.items||[]).forEach(function(q){var p=q.payment,it=el("div","it"),t=el("div","t");
  add(t,el("div","",(q.name||"کاربر")+(q.username?" · @"+q.username:"")+" · "+fd(q.tg_id)),el("div","mu",dt(q.at)+" · "+(p?fa(p.amount)+" ستاره · "+fa(p.days)+" روز · استفاده‌شده "+(p.days_used==null?"؟":fa(p.days_used))+" روز · پرداخت "+dt(p.paid_at):"پرداختی ثبت نشده")+" · پیام دستیار ۳۰ روز: "+fa(q.ai_30d||0)));it.appendChild(t);
  if(p&&!p.refunded_at)it.appendChild(btn("بازپرداخت","d",function(e){e.stopPropagation();modal("بازپرداخت",fa(p.amount)+" ستاره از طریق تلگرام به کاربر برمی‌گرده و روزهای پرمیوم همین خرید کم می‌شه.",[],"تأیید بازپرداخت",true,function(){act("/api/pro/payments/"+encodeURIComponent(p.charge_id)+"/refund",{confirm:true},"بازپرداخت انجام شد ✓",vPay)})}));
  it.appendChild(btn("رد","",function(e){e.stopPropagation();var n=el("textarea","");n.placeholder="توضیح کوتاه برای کاربر (اختیاری)";n.maxLength=300;modal("رد درخواست","به کاربر خبر داده می‌شه که بازپرداخت انجام نمی‌شه.",[n],"رد کن",false,function(){act("/api/pro/refund-requests/"+q.id+"/decline",{note:n.value},"رد شد",vPay)})}));
  it.onclick=function(){location.hash="user/"+q.tg_id};l.appendChild(it)});if(!(d.items||[]).length)add(l,el("div","mu","درخواست بازی نیست."));c.appendChild(l)}).catch(function(){add(c,el("div","mu","فهرست درخواست‌ها باز نشد."))})}
function vPay(){var v=$("#v-pay");return api("/api/pro/payments?page="+PY.page+(PY.filter?"&filter="+PY.filter:"")).then(function(d){v.textContent="";add(v,el("h2","","پرداخت‌های ستاره‌ای"));
 if(!d.installed){v.appendChild(el("div","card mu","جدول پرداخت هنوز ساخته نشده."));return}
 if(d.totals){var g=el("div","grid");add(g,kpi("درآمد خالص",fa(d.totals.stars_net)+" ستاره"),kpi("برگشت‌خورده",fa(d.totals.stars_refunded)+" ستاره"));v.appendChild(g)}
 var tabs=el("div","tabs");[["","همه"],["paid","پرداخت‌شده"],["refunded","برگشت‌خورده"]].forEach(function(t){tabs.appendChild(btn(t[1],PY.filter===t[0]?"on":"",function(){PY.filter=t[0];PY.page=0;vPay()}))});v.appendChild(tabs);
 var l=el("div","card list");d.rows.forEach(function(p){var it=el("div","it"),t=el("div","t");add(t,el("div","",(p.name||"کاربر")+" · "+fa(p.amount)+" ستاره · "+fa(p.days)+" روز"),el("div","mu",dt(p.created_at)+(p.refunded_at?" · برگشت "+dt(p.refunded_at):"")));it.appendChild(t);
  if(!p.refunded_at&&can("owner"))it.appendChild(btn("برگشت","d",function(e){e.stopPropagation();modal("بازگشت وجه",fa(p.amount)+" ستاره به کاربر برمی‌گرده و روزهای پرمیومش کم می‌شه.",[],"برگردون",true,function(){act("/api/pro/payments/"+encodeURIComponent(p.charge_id)+"/refund",{confirm:true},"ستاره‌ها برگشت ✓",vPay)})}));
  it.onclick=function(){location.hash="user/"+p.tg_id};l.appendChild(it)});if(!d.rows.length)add(l,el("div","skel","پرداختی نیست."));v.appendChild(l);
 v.appendChild(pager(PY.page,d.total,20,function(n){PY.page=n;vPay()}));
 if(can("owner"))vRefReq(v);
 if(d.mismatches.length){var m=el("div","card");add(m,el("h3","","پرداخت‌های ناجور یا معلق"));d.mismatches.forEach(function(x){add(m,el("div","",(x.kind==="pending"?"⏳ معلق":"⚠️ ناجور")+" · "+fd(x.tg_id||"")+" · "+fa(x.amount)+" · "+(x.reason||"")+" · "+dt(x.at)))});v.appendChild(m)}
})}

/* ---------------- broadcast ---------------- */
function vBc(){var v=$("#v-bc");v.textContent="";add(v,el("h2","","پیام همگانی"));
 if(can("admin")){var c=el("div","card"),body=inp("متن پیام ({name} = اسم کاربر)","area");body.style.marginTop="0";var kind=el("select");[["all","همه"],["access","کسایی که دسترسی دارن"],["premium","پرمیوم‌ها"],["inactive","غیرفعال‌ها"],["grade","پایه / رشته"]].forEach(function(o){var op=el("option","",o[1]);op.value=o[0];kind.appendChild(op)});kind.style.marginTop="6px";
  var days=inp("چند روزه غیرفعال؟","number","14"),grade=inp("پایه (مثلاً ۱۲)","number"),stream=inp("رشته (مثلاً تجربی)","text"),when=inp("","datetime-local"),bt=inp("متن دکمه (اختیاری)","text"),bu=inp("لینک دکمه https://… (اختیاری)","url"),cnt=el("div","mu","");
  function vis(){days.hidden=kind.value!=="inactive";grade.hidden=stream.hidden=kind.value!=="grade"}vis();
  function seg(){var s={kind:kind.value};if(s.kind==="inactive")s.days=numOrNull(days.value);if(s.kind==="grade"){s.grade=numOrNull(grade.value);s.stream=stream.value.trim()||null}return s}
  function count(){cnt.textContent="در حال شمردن…";api("/api/pro/broadcasts/segment-count?seg="+encodeURIComponent(JSON.stringify(seg()))).then(function(d){cnt.textContent="این پیام به "+fa(d.total)+" نفر می‌رسه."}).catch(function(e){cnt.textContent=e.message})}
  kind.onchange=function(){vis();count()};days.onchange=grade.onchange=stream.onchange=count;
  var wl=el("div","mu","زمان ارسال (خالی = همین الان):");wl.style.marginTop="6px";
  var prev=el("div","card");prev.style.marginTop="8px";prev.style.background="var(--bg)";body.oninput=function(){prev.textContent=body.value.replace(/\{name\}/g,"علی")||"پیش‌نمایش پیام اینجا میاد."};body.oninput();
  add(c,body,kind,days,grade,stream,wl,when,bt,bu,cnt,el("h3","","پیش‌نمایش"),prev);
  var row=el("div","row");row.style.marginTop="8px";row.appendChild(btn("ساخت پیام","p",function(){var b={body:body.value,segment:seg(),button_text:bt.value||null,button_url:bu.value||null,scheduled_at:when.value?new Date(when.value).toISOString():null};
   api("/api/pro/broadcasts",b).then(function(r){toast("پیام ساخته شد؛ حالا آزمایشی بفرست یا شروعش کن ✓");body.value="";body.oninput();list()}).catch(fail)}));c.appendChild(row);v.appendChild(c);count()}
 var l=el("div");v.appendChild(l);
 function list(){api("/api/pro/broadcasts").then(function(d){l.textContent="";if(!d.rows.length)l.appendChild(el("div","card skel","هنوز پیام همگانی‌ای نساختی."));
  d.rows.forEach(function(b){var c=el("div","card"),k=b.counts||{},tot=(k.pending||0)+(k.sent||0)+(k.blocked||0)+(k.failed||0);
   add(c,el("div","mu","#"+fa(b.id)+" · "+b.status+" · "+dt(b.created_at)+(b.scheduled_at?" · زمان‌بندی "+dt(b.scheduled_at):"")+(b.segment?" · گروه "+b.segment.kind:"")),el("div","",String(b.body||"").slice(0,180)));
   if(tot){var bar=el("div","bar");var i=el("i");i.style.width=Math.round(((k.sent||0)+(k.blocked||0)+(k.failed||0))/tot*100)+"%";bar.appendChild(i);add(c,bar,el("div","mu","رسیده "+fa(k.sent)+" · بسته "+fa(k.blocked)+" · خطا "+fa(k.failed)+" · مونده "+fa(k.pending)))}
   if(can("admin")){var r=el("div","row");r.style.marginTop="6px";var base="/api/broadcasts/"+b.id+"/";
    if(b.status==="draft"||b.status==="paused"||b.status==="scheduled")r.appendChild(btn("آزمایشی برای خودم","",function(){act(base+"test",{},"پیش‌نمایش برات فرستاده شد ✓")}));
    if(b.status==="draft"||b.status==="paused")r.appendChild(btn(b.scheduled_at&&b.status==="draft"?"زمان‌بندی":"شروع ارسال","p",function(){modal("شروع ارسال","از این لحظه پیام برای گروه انتخابی فرستاده می‌شه.",[],"شروع",false,function(){act(base+(b.status==="paused"?"resume":"start"),{},"ارسال شروع شد ✓",list)})}));
    if(b.status==="sending")r.appendChild(btn("مکث","",function(){act(base+"pause",{},"مکث شد",list)}));
    if(["draft","scheduled","sending","paused"].indexOf(b.status)>=0)r.appendChild(btn("لغو","d",function(){modal("لغو پیام","",[],"لغو کن",true,function(){act(base+"cancel",{},"لغو شد",list)})}));
    if(k.failed)r.appendChild(btn("ارسال دوبارهٔ خطاها","",function(){act(base+"retry",{},"دوباره فرستاده شد",list)}));
    c.appendChild(r)}
   l.appendChild(c)})}).catch(fail)}
 list();return Promise.resolve();
}

/* ---------------- system ---------------- */
function vSys(){var v=$("#v-sys");return Promise.all([api("/api/pro/system"),api("/api/maintenance").catch(function(){return null})]).then(function(res){var d=res[0],mt=res[1];v.textContent="";add(v,el("h2","","سلامت سیستم"));
 var g=el("div","grid");add(g,kpi("پنل مدیریت","سالم ✅"),kpi("ربات",d.bot.ok?"سالم ✅":d.bot.reachable?"مشکل داره ⚠️":"در دسترس نیست ⛔️",d.bot.ok?"":"bad"),kpi("پلتفرم",d.app?(d.app.ok?"سالم ✅":"مشکل داره ⚠️"):"تنظیم نشده",d.app&&!d.app.ok?"bad":""),kpi("هوش کاسپیر",d.ai?(d.ai.configured?"وصل ✅":"وصل نیست ⚠️"):"—",d.ai&&!d.ai.configured?"warn":""));v.appendChild(g);
 var m=el("div","card");add(m,el("h3","","حالت به‌روزرسانی"),el("div","",d.maintenance.on?"🛠 روشنه تا "+dt(d.maintenance.until):"✅ خاموشه؛ کاسپیر برای همه بازه."));
 if(mt&&can("admin")){var r=el("div","row");r.style.marginTop="6px";r.appendChild(btn("روشن (۳۰ دقیقه)","",function(){modal("روشن کردن حالت به‌روزرسانی","بقیهٔ کاربرها تا خاموش شدنش پیام «کاسپیر داره به‌روز می‌شه» می‌گیرن.",[],"روشن کن",true,function(){act("/api/maintenance",{on:true,minutes:30},"روشن شد 🛠",vSys)})}));r.appendChild(btn("خاموش","ok",function(){act("/api/maintenance",{on:false},"خاموش شد ✅",vSys)}));m.appendChild(r)}else if(!mt)add(m,el("div","mu","کلید این بخش با نسخهٔ حالت به‌روزرسانی فعال می‌شه."));v.appendChild(m);
 var w=el("div","card");add(w,el("h3","","وب‌هوک تلگرام"));if(d.webhook){var kv=el("div","kv");[["وضعیت",d.webhook.set?"تنظیم شده":"تنظیم نشده (حالت دریافت دوره‌ای)"],["میزبان",d.webhook.host||"—"],["در صف",fa(d.webhook.pending)],["آخرین خطا",d.webhook.last_error?d.webhook.last_error+" · "+dt(d.webhook.last_error_at):"—"]].forEach(function(x){add(kv,el("span","",x[0]),el("span","",x[1]))});w.appendChild(kv)}v.appendChild(w);
 var wd=el("div","card");add(wd,el("h3","","پایشگر و پشتیبان"));add(wd,el("div","",d.watchdog?"آخرین بررسی "+dt(d.watchdog.last_run):"پایشگر هنوز اجرا نشده."));(d.watchdog&&d.watchdog.problems||[]).forEach(function(p){add(wd,el("div","","🚨 "+p.key+(p.detail?" · "+p.detail:"")+" · از "+dt(p.since)))});
 add(wd,el("div","",d.backup?((d.backup.ok!==false?"✅ ":"⚠️ ")+"پشتیبان: "+dt(d.backup.at)):"از پشتیبان روزانه خبری ثبت نشده."));v.appendChild(wd);
 var er=el("div","card");add(er,el("h3","","خطاهای اخیر"));if(d.errors.bot_last)add(er,el("div","","🤖 "+d.errors.bot_last));(d.errors.admin||[]).slice(0,10).forEach(function(x){add(er,el("div","mu","🧭 "+dt(x.at)+" · "+x.path+" · "+x.msg))});
 (d.errors.client||[]).forEach(function(x){add(er,el("div","mu","📱 "+fa(x.total)+"× · "+x.message+" · "+dt(x.last_seen)))});if(!d.errors.bot_last&&!(d.errors.admin||[]).length&&!(d.errors.client||[]).length)add(er,el("div","mu","خطایی ثبت نشده 🎉"));v.appendChild(er);
 var dp=el("div","card");add(dp,el("h3","","نسخه‌ها"),el("div","mu","پنل: "+d.admin.build+" · ربات: "+(d.bot.runtime||"—")+(d.app&&d.app.version?" · پلتفرم: "+d.app.version:"")));
 if(d.engineer&&d.ai){var det=el("details");add(det,el("summary","mu","جزئیات فنی (مهندس)"),el("pre","",JSON.stringify({ai:d.ai,dispatcher:d.bot.dispatcher},null,1)));dp.appendChild(det)}v.appendChild(dp);
})}

/* ---------------- audit ---------------- */
var AU={page:0,action:"",admin:"",target:"",from:"",to:""};
function vAudit(){var v=$("#v-audit");v.textContent="";add(v,el("h2","","گزارش کارهای مدیریتی"));
 var f=el("div","card"),a=inp("نوع کار (مثلاً user_ban)","text",AU.action),ad=inp("شناسهٔ مدیر","text",AU.admin),t=inp("هدف (شناسهٔ کاربر)","text",AU.target),fr=inp("","date",AU.from),to=inp("","date",AU.to);a.style.marginTop="0";
 add(f,a,ad,t,el("div","mu","از تاریخ / تا تاریخ"),fr,to);var r=el("div","row");r.style.marginTop="6px";r.appendChild(btn("فیلتر","p",function(){AU={page:0,action:a.value.trim(),admin:fdLatin(ad.value).trim(),target:fdLatin(t.value).trim(),from:fr.value,to:to.value};vAudit()}));f.appendChild(r);v.appendChild(f);
 var l=el("div","card");v.appendChild(l);var p=new URLSearchParams({page:String(AU.page)});["action","admin","target","from","to"].forEach(function(k){if(AU[k])p.set(k,AU[k])});
 return api("/api/pro/audit?"+p).then(function(d){add(l,el("div","mu",fa(d.total)+" مورد"));d.rows.forEach(function(x){var it=el("div");it.style.padding="6px 0";it.style.borderBottom="1px solid var(--ln)";add(it,el("div","",x.action+(x.target_id?" → "+fd(x.target_id):"")),el("div","mu",dt(x.created_at)+" · "+x.admin_email+(x.details&&x.details.role?" · "+x.details.role:"")));l.appendChild(it)});l.appendChild(pager(AU.page,d.total,d.page_size,function(n){AU.page=n;vAudit()}))});
}

/* ---------------- roles ---------------- */
function vRoles(){var v=$("#v-roles");return api("/api/pro/roles").then(function(d){v.textContent="";add(v,el("h2","","نقش‌های تیم"),el("div","card mu","مالک همه‌کاره‌ست؛ مدیر همه‌چی جز نقش‌ها، تنظیم سقف‌ها، حذف حساب و بازگشت وجه؛ پشتیبان فقط می‌بینه و به بازخوردها و پیام‌ها جواب می‌ده."));
 var RL={owner:"مالک",admin:"مدیر",support:"پشتیبان",revoked:"بدون دسترسی"};var l=el("div","card list");
 d.staff.forEach(function(s){var it=el("div","it"),t=el("div","t");add(t,el("div","",(s.name||"عضو تیم")+" · "+fd(s.id)),el("div","mu",RL[s.role]+(s.source==="env"?" · از تنظیمات سرور":"")));it.appendChild(t);
  if(s.role!=="owner"){it.appendChild(btn("تغییر","",function(e){e.stopPropagation();roleEdit(s.id,s.role,s.name)}));if(s.role!=="revoked")it.appendChild(btn("لینک ورود","p",function(e){e.stopPropagation();link(s.id)}))}l.appendChild(it)});v.appendChild(l);
 var c=el("div","card");add(c,el("h3","","افزودن عضو تازه"));c.appendChild(btn("افزودن","p",function(){roleEdit("","support","")}));v.appendChild(c);
})}
function roleEdit(id,role,name){var i=inp("شناسهٔ عددی تلگرام","text",id),n=inp("اسم (اختیاری)","text",name),s=el("select");[["admin","مدیر"],["support","پشتیبان"],["revoked","بدون دسترسی"],["","پاک کردن از فهرست"]].forEach(function(o){var op=el("option","",o[1]);op.value=o[0];s.appendChild(op)});s.value=role||"support";s.style.marginTop="6px";i.disabled=!!id;
 modal("نقش عضو تیم","",[i,n,s],"ذخیره",false,function(){act("/api/pro/roles",{id:fdLatin(i.value).trim(),role:s.value||null,name:n.value},"ذخیره شد ✓",vRoles)})}
function link(id){api("/api/pro/roles/"+id+"/link",{}).then(function(d){var i=inp("","text",d.url);i.readOnly=true;modal("لینک ورود یک‌بارمصرف","این لینک تا ۳۰ دقیقه و فقط یک بار کار می‌کنه؛ فقط برای خود اون شخص بفرستش.",[i],"کپی",false,function(){try{navigator.clipboard.writeText(d.url);toast("کپی شد ✓")}catch(e){}})}).catch(fail)}

/* ---------------- router ---------------- */
var VIEWS={dash:vDash,users:vUsers,usage:vUsage,content:vContent,more:function(){return Promise.resolve()},pay:vPay,bc:vBc,sys:vSys,audit:vAudit,roles:vRoles,fb:vFb};
function route(){
 var h=(location.hash||"#dash").replace(/^#/,"");if(h.indexOf("tgWebAppData")>=0)h="dash";
 var m=h.match(/^user\/(\d{1,20})$/),name=m?"user":(VIEWS[h]?h:"dash");
 Array.prototype.forEach.call(document.querySelectorAll("main>section"),function(s){s.hidden=s.id!=="v-"+name});
 Array.prototype.forEach.call(document.querySelectorAll("nav a"),function(a){var t=a.getAttribute("data-v");a.className=(t===name||(name==="user"&&t==="users")||(["pay","bc","sys","audit","roles","fb"].indexOf(name)>=0&&t==="more"))?"on":""});
 window.scrollTo(0,0);
 var p=m?vUser(m[1]):VIEWS[name]();
 if(p&&p.catch)p.catch(fail);
}
window.addEventListener("hashchange",route);
$("#refresh").onclick=route;
function boot(){api("/api/pro/me").then(function(me){ME=me;var R={owner:"مالک",admin:"مدیر",support:"پشتیبان"};$("#role").textContent=R[me.role]||me.role;$("#m-roles").hidden=me.role!=="owner";route()}).catch(fail)}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);else boot();
})();
</script>
</body>
</html>`;
// ==== /ADMIN_PRO ====
