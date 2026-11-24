const SEC = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const COOKIE_NAME = "maz_admin";
const SESSION_TTL_SEC = 28800; // 8 hours
const VALID_STATUSES = ["invited", "awaiting_contact", "awaiting_otp", "verified", "declined"];

export default {
  async fetch(request, env, ctx) {
    const res = await handleRequest(request, env, ctx);
    const h = new Headers(res.headers);
    for (const k in SEC) h.set(k, SEC[k]);
    return new Response(res.body, { status: res.status, headers: h });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runCron(env, ctx).catch((e) => console.error("admin cron error:", e?.message || "unknown"))
    );
  },
};

async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (method === "GET" && path === "/login") {
    return handleLogin(request, env, url);
  }
  if (method === "GET" && path === "/logout") {
    return new Response(null, {
      status: 302,
      headers: {
        Location: "/",
        "Cache-Control": "no-store",
        "Set-Cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      },
    });
  }

  const admin = await authenticateCookie(request, env);

  if (method === "GET" && path === "/") {
    if (!admin) {
      return new Response(UNAUTH_HTML, {
        status: 401,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }
    return new Response(HTML, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; img-src 'self' blob: data:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://telegram.org",
      },
    });
  }

  if (!path.startsWith("/api/")) {
    return new Response("Not found", { status: 404 });
  }

  if (!admin) {
    return jsonErr("نشست مدیریتی معتبر نیست؛ در ربات تلگرام دستور /panel را بفرستید.", 401);
  }

  if (method === "POST") {
    if (request.headers.get("X-MAZ-Admin") !== "1") {
      return jsonErr("درخواست نامعتبر است (CSRF).", 403);
    }
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) {
      return jsonErr("مبدا درخواست مجاز نیست.", 403);
    }
  }

  try {
    if (method === "GET" && path === "/api/health") return apiHealth(env);
    if (method === "GET" && path === "/api/stats") return apiStats(env, admin);
    if (method === "GET" && path === "/api/users") return apiUsers(env, url);
    if (method === "GET" && path === "/api/export") return apiUsersExport(env, url, admin);
    if (method === "GET" && path === "/api/audience") return apiAudience(env, url);
    if (method === "POST" && path === "/api/photo") return apiPhoto(request, env);
    if (method === "GET" && path === "/api/broadcasts") return apiBroadcastsList(env);
    if (method === "POST" && path === "/api/broadcasts") return apiBroadcastCreate(request, env, admin);
    if (method === "GET" && path === "/api/settings") return apiSettingsGet(env);
    if (method === "POST" && path === "/api/settings") return apiSettingsSave(request, env, admin);
    if (method === "POST" && path === "/api/settings/test") return apiSettingsTest(env);
    if (method === "POST" && path === "/api/bot/polling") return apiBotPolling(env, admin);
    if (method === "POST" && path === "/api/bot/webhook") return apiBotWebhook(request, env, admin);
    if (method === "POST" && path === "/api/bot/menu") return apiBotMenu(env, admin);
    if (method === "POST" && path === "/api/bot/commands") return apiBotCommands(env, admin);
    if (method === "POST" && path === "/api/bot/texts") return apiBotTexts(env, admin);
    if (method === "POST" && path === "/api/bot/test-channel") return apiBotTestChannel(env);
    if (method === "GET" && path === "/api/audit") return apiAudit(env);

    const userMatch = path.match(/^\/api\/users\/([^/]+)\/(message|reveal|erase)$/);
    if (userMatch && method === "POST") {
      const targetId = decodeURIComponent(userMatch[1]);
      if (!/^\d{1,20}$/.test(targetId)) return jsonErr("شناسه کاربر نامعتبر است.", 400);
      if (userMatch[2] === "message") return apiUserMessage(request, env, targetId, admin);
      if (userMatch[2] === "reveal") return apiUserReveal(env, targetId, admin);
      if (userMatch[2] === "erase") return apiUserErase(env, targetId, admin);
    }

    const bcExportMatch = path.match(/^\/api\/broadcasts\/(\d+)\/export$/);
    if (bcExportMatch && method === "GET") {
      return apiBroadcastExport(env, Number(bcExportMatch[1]));
    }

    const bcMatch = path.match(/^\/api\/broadcasts\/(\d+)\/(test|start|tick|pause|resume|cancel|retry)$/);
    if (bcMatch && method === "POST") {
      const bid = Number(bcMatch[1]);
      const action = bcMatch[2];
      if (action === "test") return apiBroadcastTest(env, bid);
      if (action === "start") return apiBroadcastStart(request, env, bid, admin);
      if (action === "tick") return apiBroadcastTick(env, bid);
      if (action === "pause") return apiBroadcastStatusChange(env, bid, "paused", admin, "broadcast_pause");
      if (action === "resume") return apiBroadcastStatusChange(env, bid, "sending", admin, "broadcast_resume");
      if (action === "cancel") return apiBroadcastStatusChange(env, bid, "cancelled", admin, "broadcast_cancel");
      if (action === "retry") return apiBroadcastRetry(env, bid, admin);
    }

    return jsonErr("مسیر پیدا نشد.", 404);
  } catch (e) {
    console.error("admin api error:", e?.message || "unknown");
    return jsonErr(e?.message || "خطای سرور", 500);
  }
}

// ============================================================================
// Authentication (One-time Bot Link -> Signed HttpOnly Session Cookie)
// ============================================================================

async function handleLogin(request, env, url) {
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) {
    return new Response("ADMIN_SESSION_SECRET is not configured properly.", { status: 500 });
  }
  const token = url.searchParams.get("t") || "";
  const payload = await verifyToken(env.ADMIN_SESSION_SECRET, token);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload || payload.k !== "login" || !payload.u || !Number.isFinite(payload.e) || payload.e < nowSec) {
    return new Response(UNAUTH_HTML, { status: 401, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }

  const allowedIds = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (allowedIds.length && !allowedIds.includes(String(payload.u))) {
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

  await writeAudit(env, `tg:${payload.u}`, "admin_login", String(payload.u), {}).catch(() => {});

  return new Response(null, {
    status: 302,
    headers: {
      Location: "/",
      "Cache-Control": "no-store",
      "Set-Cookie": `${COOKIE_NAME}=${sessionToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}`,
    },
  });
}

async function authenticateCookie(request, env) {
  if (!env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32) return null;
  const cookieHeader = request.headers.get("Cookie") || "";
  const cookies = cookieHeader.split(";").map((c) => c.trim());
  let raw = null;
  for (const c of cookies) {
    if (c.startsWith(`${COOKIE_NAME}=`)) {
      raw = c.slice(COOKIE_NAME.length + 1);
      break;
    }
  }
  if (!raw) return null;
  const payload = await verifyToken(env.ADMIN_SESSION_SECRET, raw);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload || payload.k !== "admin_sess" || !payload.u || !Number.isFinite(payload.e) || payload.e < nowSec) {
    return null;
  }
  const allowedIds = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (allowedIds.length && !allowedIds.includes(String(payload.u))) {
    return null;
  }
  return { id: String(payload.u), label: `ادمین (${payload.u})` };
}

// ============================================================================
// Health & Stats
// ============================================================================

async function apiHealth(env) {
  const checks = [];

  let dbOk = false;
  try {
    await dbRequest(env, "maz_waitlist?select=telegram_user_id&limit=1");
    dbOk = true;
  } catch {}
  checks.push({
    name: "اتصال به Supabase و جدول کاربران",
    ok: dbOk,
    hint: "مقدار SUPABASE_URL و SUPABASE_SECRET_KEY را در تنظیمات کلودفلر بررسی کنید.",
  });

  let tablesOk = false;
  try {
    await Promise.all([
      dbRequest(env, "maz_broadcasts?select=id&limit=1"),
      dbRequest(env, "maz_broadcast_targets?select=id&limit=1"),
      dbRequest(env, "maz_audit_log?select=id&limit=1"),
      dbRequest(env, "maz_kv?select=key&limit=1"),
    ]);
    tablesOk = true;
  } catch {}
  checks.push({
    name: "جدول‌های پیام همگانی و گزارش ادمین",
    ok: tablesOk,
    hint: "اسکریپت RUN_THIS_IN_SUPABASE.sql را در SQL Editor دیتابیس Supabase اجرا کنید.",
  });

  const kv = await kvGetMany(env, ["bot_mode", "bot_poll_at", "admin_cron_at", "required_channel"]).catch(
    () => ({})
  );
  const botMode = kv.bot_mode || null;
  const pollAt = kv.bot_poll_at || null;
  const cronAt = kv.admin_cron_at || null;

  const pollFresh = pollAt && Date.now() - Date.parse(pollAt) < 180_000;
  const botAlive = botMode === "webhook" || !!pollFresh;
  checks.push({
    name: "بات پیام‌های کاربران را دریافت می‌کند",
    ok: botAlive,
    hint: "در بخش «تنظیمات» گزینه‌ی دریافت بدون webhook را بزنید و Cron ورکر ربات را فعال کنید.",
  });

  const cronAlive = !!(cronAt && Date.now() - Date.parse(cronAt) < 180_000);
  checks.push({
    name: "Cron پنل ادمین فعال است",
    ok: cronAlive,
    hint: "یک Cron Trigger با مقدار * * * * * برای ورکر پنل ادمین در Cloudflare بسازید.",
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
      ? `جزئیات خطای تلگرام: ${chDiag} — مطمئن شوید ربات در کانال ${ch} به عنوان Administrator اضافه شده است.`
      : `ربات را در تنظیمات کانال ${ch} به عنوان Administrator اضافه کنید تا عضویت کاربران قابل بررسی باشد.`,
  });

  return J({ checks });
}

async function apiStats(env, admin) {
  const counts = await Promise.all(
    ["invited", "awaiting_contact", "awaiting_otp", "verified", "declined"].map(async (st) => [
      st,
      await dbCount(env, "maz_waitlist", `status=eq.${st}`),
    ])
  );
  const by_status = Object.fromEntries(counts);
  by_status.awaiting_contact = (by_status.awaiting_contact || 0) + (by_status.awaiting_otp || 0);

  const referred = await dbCount(env, "maz_waitlist", "status=eq.verified&referred_by=not.is.null");

  const startDate = new Date(Date.now() - 13 * 86400_000);
  startDate.setUTCHours(0, 0, 0, 0);
  const rows =
    (await dbRequest(
      env,
      `maz_waitlist?select=verified_at&status=eq.verified&verified_at=gte.${encodeURIComponent(startDate.toISOString())}`
    )) || [];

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
  return J({ email: admin.label, by_status, daily, referred });
}

// ============================================================================
// Users Management & Safe CSV Export
// ============================================================================

function buildUsersFilter(url) {
  const status = url.searchParams.get("status") || "";
  const qRaw = (url.searchParams.get("q") || "").trim();
  const params = [];
  if (VALID_STATUSES.includes(status)) {
    params.push(`status=eq.${status}`);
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

async function apiUsers(env, url) {
  const pageSize = 25;
  const page = Math.max(0, Number(url.searchParams.get("page") || 0) || 0);
  const filter = buildUsersFilter(url);
  const baseQuery = filter ? `${filter}&` : "";

  const total = await dbCount(env, "maz_waitlist", filter);
  const rowsRaw =
    (await dbRequest(
      env,
      `maz_waitlist?${baseQuery}select=telegram_user_id,first_name,username,status,phone_number,created_at&order=created_at.desc&limit=${pageSize}&offset=${page * pageSize}`
    )) || [];

  const rows = rowsRaw.map((r) => ({
    telegram_user_id: r.telegram_user_id,
    first_name: r.first_name,
    username: r.username,
    status: r.status,
    phone: maskPhone(r.phone_number),
    created_at: r.created_at,
  }));

  return J({ total, page_size: pageSize, rows });
}

async function apiUsersExport(env, url, admin) {
  const filter = buildUsersFilter(url);
  const baseQuery = filter ? `${filter}&` : "";
  const rows =
    (await dbRequest(
      env,
      `maz_waitlist?${baseQuery}select=telegram_user_id,first_name,username,lang,status,phone_number,referred_by,verified_at,created_at&order=created_at.desc&limit=5000`
    )) || [];

  const lines = [
    ["telegram_user_id", "first_name", "username", "lang", "status", "phone_masked", "referred_by", "verified_at", "created_at"].join(","),
  ];
  for (const r of rows) {
    lines.push(
      [
        r.telegram_user_id,
        r.first_name || "",
        r.username || "",
        r.lang || "",
        r.status || "",
        maskPhone(r.phone_number),
        r.referred_by || "",
        r.verified_at || "",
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
      "Content-Disposition": 'attachment; filename="casper-users.csv"',
      "Cache-Control": "no-store",
    },
  });
}

async function apiUserMessage(request, env, targetId, admin) {
  const body = await request.json().catch(() => ({}));
  const rawText = String(body?.text || "").trim();
  if (!rawText || rawText.length > 4096) return jsonErr("متن پیام نامعتبر است.", 400);

  const row = (await dbRequest(env, `maz_waitlist?telegram_user_id=eq.${encodeURIComponent(targetId)}&select=telegram_user_id,first_name`))?.[0];
  if (!row) return jsonErr("کاربر یافت نشد.", 404);

  const text = rawText.replace(/\{name\}/g, row.first_name || "دوست عزیز");
  await telegramCall(env, "sendMessage", { chat_id: targetId, text });
  await writeAudit(env, admin.label, "user_dm", targetId, {});
  return J({ ok: true });
}

async function apiUserReveal(env, targetId, admin) {
  const row = (await dbRequest(env, `maz_waitlist?telegram_user_id=eq.${encodeURIComponent(targetId)}&select=phone_number`))?.[0];
  if (!row) return jsonErr("کاربر یافت نشد.", 404);
  await writeAudit(env, admin.label, "reveal_phone", targetId, {});
  return J({ ok: true, phone: row.phone_number || "—" });
}

async function apiUserErase(env, targetId, admin) {
  const cur = (await dbRequest(env, `maz_waitlist?telegram_user_id=eq.${encodeURIComponent(targetId)}&select=session_version`))?.[0];
  const nextVer = Number(cur?.session_version || 1) + 1;
  await dbRequest(env, `maz_waitlist?telegram_user_id=eq.${encodeURIComponent(targetId)}`, {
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
  await writeAudit(env, admin.label, "erase_user", targetId, {});
  return J({ ok: true });
}

// ============================================================================
// Broadcasts & Scheduling Engine
// ============================================================================

function audienceFilter(statusesRaw, afterRaw, beforeRaw) {
  const list = String(statusesRaw || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => ["invited", "awaiting_contact", "awaiting_otp", "verified"].includes(s));
  if (!list.length) return null;
  if (list.includes("awaiting_contact") && !list.includes("awaiting_otp")) {
    list.push("awaiting_otp");
  }
  const parts = [`status=in.(${list.join(",")})`];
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
  const total = await dbCount(env, "maz_waitlist", filter);
  return J({ total });
}

async function apiPhoto(request, env) {
  const adminChat = await kvGet(env, "admin_chat");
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

async function apiBroadcastsList(env) {
  const broadcasts =
    (await dbRequest(env, "maz_broadcasts?select=*&order=id.desc&limit=25")) || [];
  const rows = [];
  for (const b of broadcasts) {
    const targets =
      (await dbRequest(env, `maz_broadcast_targets?broadcast_id=eq.${b.id}&select=status`)) || [];
    const counts = { pending: 0, sent: 0, blocked: 0, failed: 0 };
    for (const t of targets) {
      if (counts[t.status] !== undefined) counts[t.status]++;
    }
    rows.push({
      id: b.id,
      body: b.body,
      status: b.status,
      photo: !!b.photo_file_id,
      counts,
      created_at: b.created_at,
    });
  }
  return J({ rows });
}

async function apiBroadcastCreate(request, env, admin) {
  const d = await request.json().catch(() => ({}));
  const body = String(d?.body || "").trim();
  if (!body) return jsonErr("متن پیام نمی‌تواند خالی باشد.", 400);
  if (d?.photo_file_id && body.length > 1024) return jsonErr("متن زیرعکس حداکثر ۱۰۲۴ نویسه است.", 400);
  if (body.length > 4096) return jsonErr("متن پیام حداکثر ۴۰۹۶ نویسه است.", 400);

  let btnUrl = null;
  if (d?.button_url) {
    btnUrl = validHttpsUrl(d.button_url);
    if (!btnUrl) return jsonErr("لینک دکمه باید یک نشانی معتبر با https:// باشد.", 400);
  }
  const btnText = d?.button_text ? String(d.button_text).trim().slice(0, 64) : null;
  const statuses = Array.isArray(d?.statuses)
    ? d.statuses.filter((s) => ["invited", "awaiting_contact", "verified"].includes(s))
    : ["verified"];
  if (!statuses.length) return jsonErr("حداقل یک گروه مخاطب را انتخاب کنید.", 400);

  const scheduledAt = d?.scheduled_at && Number.isFinite(Date.parse(d.scheduled_at))
    ? new Date(d.scheduled_at).toISOString()
    : null;

  const inserted = await dbRequest(env, "maz_broadcasts", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      body,
      photo_file_id: d?.photo_file_id ? String(d.photo_file_id).trim() : null,
      button_text: btnText,
      button_url: btnUrl,
      statuses,
      joined_after: d?.joined_after ? `${d.joined_after}T00:00:00Z` : null,
      joined_before: d?.joined_before ? `${d.joined_before}T23:59:59Z` : null,
      html: !!d?.html,
      translations: typeof d?.translations === "object" && d.translations ? d.translations : {},
      status: "draft",
      scheduled_at: scheduledAt,
      created_by: admin.label,
    }),
  });
  return J({ ok: true, id: inserted[0].id });
}

async function sendBroadcastOne(env, bc, recipient) {
  const lang = (recipient.lang || "").toLowerCase();
  const trBody = bc.translations?.[lang]?.body;
  const template = trBody || bc.body;
  const name = recipient.first_name || "دوست عزیز";
  const text = String(template).replace(/\{name\}/g, bc.html ? escapeHtml(name) : name);

  const extra = {};
  if (bc.html) extra.parse_mode = "HTML";
  if (bc.button_text && bc.button_url) {
    const safeUrl = validHttpsUrl(bc.button_url);
    if (safeUrl) {
      extra.reply_markup = { inline_keyboard: [[{ text: bc.button_text, url: safeUrl }]] };
    }
  }

  if (bc.photo_file_id) {
    return telegramRaw(env, "sendPhoto", {
      chat_id: recipient.telegram_user_id,
      photo: bc.photo_file_id,
      caption: text,
      ...extra,
    });
  }
  return telegramRaw(env, "sendMessage", {
    chat_id: recipient.telegram_user_id,
    text,
    disable_web_page_preview: true,
    ...extra,
  });
}

async function apiBroadcastTest(env, bid) {
  const adminChat = await kvGet(env, "admin_chat");
  if (!adminChat) {
    return jsonErr("ابتدا در بخش «تنظیمات» شناسه تلگرام خود را ذخیره کنید.", 400);
  }
  const bc = (await dbRequest(env, `maz_broadcasts?id=eq.${bid}&select=*`))?.[0];
  if (!bc) return jsonErr("پیام یافت نشد.", 404);

  const r = await sendBroadcastOne(env, bc, {
    telegram_user_id: adminChat,
    first_name: "ادمین",
    lang: "fa",
  });
  if (!r.ok) return jsonErr(r.desc || "ارسال آزمایشی ناموفق بود.", 502);
  return J({ ok: true });
}

async function populateTargetsForBroadcast(env, bc) {
  const filter = audienceFilter(
    (bc.statuses || []).join(","),
    bc.joined_after ? String(bc.joined_after).slice(0, 10) : "",
    bc.joined_before ? String(bc.joined_before).slice(0, 10) : ""
  );
  if (!filter) return 0;
  const recipients =
    (await dbRequest(
      env,
      `maz_waitlist?${filter}&select=telegram_user_id,first_name,lang&limit=10000`
    )) || [];

  for (let i = 0; i < recipients.length; i += 200) {
    const chunk = recipients.slice(i, i + 200).map((u) => ({
      broadcast_id: bc.id,
      telegram_user_id: String(u.telegram_user_id),
      first_name: u.first_name || null,
      lang: u.lang || null,
      status: "pending",
    }));
    await dbRequest(env, "maz_broadcast_targets?on_conflict=broadcast_id,telegram_user_id", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(chunk),
    });
  }
  return recipients.length;
}

async function apiBroadcastStart(request, env, bid, admin) {
  const bc = (await dbRequest(env, `maz_broadcasts?id=eq.${bid}&select=*`))?.[0];
  if (!bc) return jsonErr("پیام یافت نشد.", 404);

  await populateTargetsForBroadcast(env, bc);
  const nowMs = Date.now();
  const isFuture = bc.scheduled_at && Date.parse(bc.scheduled_at) > nowMs + 10_000;
  const nextStatus = isFuture ? "scheduled" : "sending";

  await dbRequest(env, `maz_broadcasts?id=eq.${bid}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      status: nextStatus,
      started_at: isFuture ? null : new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
  });
  await writeAudit(env, admin.label, isFuture ? "broadcast_schedule" : "broadcast_start", String(bid), {});
  return J({ ok: true, scheduled: !!isFuture });
}

async function processBroadcastTick(env, bid, batchSize = 18) {
  const bc = (await dbRequest(env, `maz_broadcasts?id=eq.${bid}&select=*`))?.[0];
  if (!bc) return { done: true, stop: true };
  if (bc.status !== "sending") return { done: bc.status === "done", stop: true };

  const pending =
    (await dbRequest(
      env,
      `maz_broadcast_targets?broadcast_id=eq.${bid}&status=eq.pending&select=*&order=id.asc&limit=${batchSize}`
    )) || [];

  if (!pending.length) {
    await dbRequest(env, `maz_broadcasts?id=eq.${bid}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "done", finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
    });
    return { done: true, stop: true };
  }

  let retryAfter = 0;
  for (const target of pending) {
    const r = await sendBroadcastOne(env, bc, target);
    if (r.ok) {
      await dbRequest(env, `maz_broadcast_targets?id=eq.${target.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "sent", sent_at: new Date().toISOString(), error: null }),
      });
    } else if (r.code === 429) {
      retryAfter = Number(r.retry_after || 3);
      break;
    } else if (r.code === 403 || /blocked|deactivated|chat not found/i.test(r.desc || "")) {
      await dbRequest(env, `maz_broadcast_targets?id=eq.${target.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "blocked", error: String(r.desc || "blocked").slice(0, 180) }),
      });
    } else {
      await dbRequest(env, `maz_broadcast_targets?id=eq.${target.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "failed", error: String(r.desc || "error").slice(0, 180) }),
      });
    }
  }

  const remaining = await dbCount(env, "maz_broadcast_targets", `broadcast_id=eq.${bid}&status=eq.pending`);
  if (remaining === 0) {
    await dbRequest(env, `maz_broadcasts?id=eq.${bid}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "done", finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
    });
    return { done: true, stop: true };
  }
  return { done: false, stop: false, wait: retryAfter || 1 };
}

async function apiBroadcastTick(env, bid) {
  return J(await processBroadcastTick(env, bid, 18));
}

async function apiBroadcastStatusChange(env, bid, status, admin, auditAction) {
  await dbRequest(env, `maz_broadcasts?id=eq.${bid}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status, updated_at: new Date().toISOString() }),
  });
  await writeAudit(env, admin.label, auditAction, String(bid), {});
  return J({ ok: true });
}

async function apiBroadcastRetry(env, bid, admin) {
  await dbRequest(env, `maz_broadcast_targets?broadcast_id=eq.${bid}&status=eq.failed`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status: "pending", error: null }),
  });
  await dbRequest(env, `maz_broadcasts?id=eq.${bid}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status: "sending", updated_at: new Date().toISOString() }),
  });
  await writeAudit(env, admin.label, "broadcast_retry", String(bid), {});
  return J({ ok: true });
}

async function apiBroadcastExport(env, bid) {
  const rows =
    (await dbRequest(
      env,
      `maz_broadcast_targets?broadcast_id=eq.${bid}&select=telegram_user_id,first_name,status,error,sent_at&order=id.asc&limit=10000`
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
  const due =
    (await dbRequest(
      env,
      `maz_broadcasts?status=eq.scheduled&scheduled_at=lte.${encodeURIComponent(nowIso)}&select=id`
    )) || [];
  for (const b of due) {
    await dbRequest(env, `maz_broadcasts?id=eq.${b.id}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "sending", started_at: nowIso, updated_at: nowIso }),
    });
  }

  const active = (await dbRequest(env, "maz_broadcasts?status=eq.sending&select=id&limit=2")) || [];
  for (const b of active) {
    await processBroadcastTick(env, b.id, 18);
  }

  // Dual-worker relay: wake Bot Worker ~25s into the minute for 2nd-half webhook-free polling
  if (!env.DISABLE_CRON_RELAY && env.ADMIN_SESSION_SECRET && env.ADMIN_SESSION_SECRET.length >= 24) {
    const kv = await kvGetMany(env, ["bot_mode", "public_url"]).catch(() => ({}));
    const mode = kv.bot_mode || env.BOT_MODE || "poll";
    const botUrl = String(kv.public_url || env.BOT_PUBLIC_URL || "").trim();
    if (mode !== "webhook" && botUrl.startsWith("https://")) {
      const delayMs = Math.max(0, Math.min(27000, Number(env.POLL_RELAY_DELAY_MS ?? 25000)));
      const relayJob = (async () => {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        const syncToken = await signToken(env.ADMIN_SESSION_SECRET, {
          k: "admin_sync",
          e: Math.floor(Date.now() / 1000) + 60,
        });
        const sig = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(4500) : undefined;
        await fetch(`${botUrl.replace(/\/$/, "")}/api/poll-now?async=1&budget=24500`, {
          method: "POST",
          headers: { "X-Admin-Sync": syncToken },
          ...(sig ? { signal: sig } : {}),
        }).catch(() => {});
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
    "app_download_url",
    "required_channel",
  ]);
  const admin_chat = kv.admin_chat;
  const bot_mode = kv.bot_mode;
  const public_url = kv.public_url;
  const pollAt = kv.bot_poll_at;
  const cronAt = kv.admin_cron_at;
  const app_download_url = kv.app_download_url;

  const resolvedPublicUrl = public_url || env.BOT_PUBLIC_URL || "";
  const repoClean = String(env.GITHUB_REPO || "").trim();
  const repoApk = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoClean)
    ? `https://github.com/${repoClean}/releases/download/latest-apk/Casper-Waitlist-Release.apk`
    : "";
  const pollFresh = !!(pollAt && Date.now() - Date.parse(pollAt) < 180_000);
  const cron_alive = !!(cronAt && Date.now() - Date.parse(cronAt) < 180_000);
  return J({
    admin_chat: admin_chat || "",
    bot_mode: bot_mode || "poll",
    public_url: resolvedPublicUrl,
    app_download_url: app_download_url || env.APP_DOWNLOAD_URL || repoApk || "",
    github_repo: repoClean,
    required_channel: channelHandle(env, kv.required_channel),
    cron_alive,
    bot_alive: bot_mode === "webhook" || pollFresh,
  });
}

async function apiSettingsSave(request, env, admin) {
  const body = await request.json().catch(() => ({}));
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
    await writeAudit(env, admin.label, "save_required_channel", null, { channel: normalized || "@CaspierChannel" });
  }
  return J({ ok: true });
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
      ? `ربات (@${meRes.result.username}) ادمین کانال «${chatRes.result.title || ch}» است و استعلام عضویت به‌درستی کار می‌کند ✓`
      : `ربات ادمین کانال نیست (وضعیت: ${botStatus}). ربات @${meRes.result.username} را در ${ch} ادمین کنید.`,
  });
}

async function apiSettingsTest(env) {
  const adminChat = await kvGet(env, "admin_chat");
  if (!adminChat) return jsonErr("ابتدا شناسه عددی تلگرام را ذخیره کنید.", 400);
  await telegramCall(env, "sendMessage", {
    chat_id: adminChat,
    text: "✅ اتصال پنل مدیریت کاسپیر به حساب تلگرام شما با موفقیت آزمایش شد.",
  });
  return J({ ok: true });
}

async function apiBotPolling(env, admin) {
  await telegramCall(env, "deleteWebhook", { drop_pending_updates: false });
  await kvSet(env, "bot_mode", "poll");
  const publicUrl = (await kvGet(env, "public_url").catch(() => null)) || env.BOT_PUBLIC_URL || "";
  let synced = false;
  let processed = 0;
  if (publicUrl.startsWith("https://") && env.ADMIN_SESSION_SECRET && env.ADMIN_SESSION_SECRET.length >= 24) {
    try {
      const syncToken = await signToken(env.ADMIN_SESSION_SECRET, {
        k: "admin_sync",
        e: Math.floor(Date.now() / 1000) + 60,
      });
      const r = await fetch(`${publicUrl.replace(/\/$/, "")}/api/poll-now`, {
        method: "POST",
        headers: { "X-Admin-Sync": syncToken },
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.ok) {
        synced = true;
        processed = Number(d.processed || 0);
      }
    } catch {}
  }
  await writeAudit(env, admin.label, "bot_mode_polling", null, { synced, processed });
  return J({ ok: true, synced, processed });
}

async function apiBotWebhook(request, env, admin) {
  const body = await request.json().catch(() => ({}));
  const safeUrl = validHttpsUrl(body?.url);
  if (!safeUrl) return jsonErr("آدرس Worker بات باید یک لینک معتبر https:// باشد.", 400);
  if (!env.WEBHOOK_SECRET || env.WEBHOOK_SECRET.length < 16) {
    return jsonErr("متغیر WEBHOOK_SECRET روی سرور تنظیم نشده است.", 400);
  }
  await telegramCall(env, "setWebhook", {
    url: safeUrl.replace(/\/$/, ""),
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query"],
  });
  await kvSet(env, "bot_mode", "webhook");
  await kvSet(env, "public_url", new URL(safeUrl).origin);
  await writeAudit(env, admin.label, "bot_mode_webhook", null, { origin: new URL(safeUrl).origin });
  return J({ ok: true });
}

async function apiBotMenu(env, admin) {
  const publicUrl = (await kvGet(env, "public_url")) || env.BOT_PUBLIC_URL || "";
  if (!publicUrl.startsWith("https://")) {
    return jsonErr("آدرس عمومی ورکر بات هنوز ثبت نشده است؛ یک‌بار آدرس ورکر بات را باز کنید.", 400);
  }
  await telegramCall(env, "setChatMenuButton", {
    menu_button: {
      type: "web_app",
      text: "کارت من",
      web_app: { url: `${publicUrl.replace(/\/$/, "")}/app` },
    },
  });
  await writeAudit(env, admin.label, "bot_set_menu", null, {});
  return J({ ok: true });
}

async function apiBotCommands(env, admin) {
  await telegramCall(env, "setMyCommands", {
    commands: [
      { command: "start", description: "شروع و عضویت در فهرست انتظار کاسپیر" },
      { command: "me", description: "مشاهده مدال‌ها و کارت عضویت" },
      { command: "invite", description: "دریافت کد و لینک دعوت اختصاصی" },
      { command: "apk", description: "دریافت اپلیکیشن اندروید کاسپیر" },
      { command: "site", description: "باز کردن وب‌سایت کاسپیر" },
      { command: "stop", description: "لغو عضویت و پاک‌سازی اطلاعات" },
    ],
  });
  await writeAudit(env, admin.label, "bot_set_commands", null, {});
  return J({ ok: true });
}

async function apiBotTexts(env, admin) {
  await telegramCall(env, "setMyShortDescription", {
    short_description: "کاسپیر · ثبت‌نام لیست انتظار، کلکسیون مدال‌های فلزی و دریافت اپلیکیشن اندروید",
  });
  await telegramCall(env, "setMyDescription", {
    description:
      "به فهرست انتظار رسمی کاسپیر خوش آمدید.\n" +
      "پس از ثبت‌نام، جایگاه اختصاصی و مدال‌های کلکسیونی خود را در مینی‌اپ یا اپلیکیشن اندروید کاسپیر (/apk) دنبال کنید.",
  });
  await writeAudit(env, admin.label, "bot_set_texts", null, {});
  return J({ ok: true });
}

async function apiAudit(env) {
  const rows = (await dbRequest(env, "maz_audit_log?select=*&order=created_at.desc&limit=50")) || [];
  return J({ rows });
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
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function normalizeChannelRef(rawInput) {
  let raw = String(rawInput || "@CaspierChannel").trim();
  if (!raw) return "@CaspierChannel";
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
  const chosen = cleanKv || env.REQUIRED_CHANNEL || "@CaspierChannel";
  return normalizeChannelRef(chosen) || "@CaspierChannel";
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
    throw new Error(`Supabase HTTP ${r.status}`);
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
  if (!r.ok) throw new Error(`Supabase HTTP ${r.status}`);
  return Number(r.headers.get("content-range")?.split("/")[1]) || 0;
}

const kvGet = async (env, key) =>
  (await dbRequest(env, `maz_kv?key=eq.${encodeURIComponent(key)}&select=value`))?.[0]?.value ?? null;
async function kvGetMany(env, keys) {
  if (!keys.length) return {};
  const list = keys.map((k) => encodeURIComponent(k)).join(",");
  const rows = (await dbRequest(env, `maz_kv?key=in.(${list})&select=key,value`)) || [];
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

async function writeAudit(env, adminEmail, action, targetId, details) {
  await dbRequest(env, "maz_audit_log", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      admin_email: String(adminEmail || "admin"),
      action: String(action),
      target_id: targetId ? String(targetId) : null,
      details: details || {},
    }),
  });
}

async function telegramRaw(env, method, payload) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN تنظیم نشده است.");
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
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

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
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

const UNAUTH_HTML = `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ورود ادمین کاسپیر</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0B0F18;color:#EEF1F8;font:15px/1.8 system-ui,Vazirmatn,sans-serif;padding:24px;text-align:center"><div style="max-width:420px;background:#121826;border:1px solid #232d45;border-radius:20px;padding:24px"><h1 style="margin:0 0 8px;font-size:19px">پنل مدیریت کاسپیر</h1><p style="margin:0;color:#8D98B2">برای ورود امن، در ربات تلگرام دستور <code style="color:#8DB2FF">/panel</code> را بفرستید و با لینک یک‌بارمصرف اختصاصی وارد شوید.</p></div></body></html>`;

const HTML = String.raw`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#07090F">
<title>کاسپیر · پنل مدیریت</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;600&family=Space+Grotesk:wght@600;700&family=Vazirmatn:wght@400;500;600;700;800&display=swap">
<style>
:root{--bg:#07090F;--p1:#0E131E;--p2:#141C2B;--ln:#1D2740;--tx:#F0F3FA;--mu:#8B96B0;--br:#2563EB;--br2:#6094FF;--ok:#4CD38A;--bad:#F0685B;--warn:#F2B84B;color-scheme:dark}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;background:radial-gradient(circle at 50% -10%,#121C33 0%,#07090F 55%);background-color:var(--bg);color:var(--tx)}
body{font:15px/1.75 "Vazirmatn",system-ui,-apple-system,Tahoma,sans-serif;padding-bottom:calc(78px + env(safe-area-inset-bottom));min-height:100vh}
.top{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:10px;padding:max(10px,env(safe-area-inset-top)) 16px 10px;background:rgba(7,9,15,.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border-bottom:1px solid var(--ln)}
.wm{font-family:"Space Grotesk",sans-serif;font-weight:700;letter-spacing:.34em;font-size:13px;direction:ltr}
.top .sub{color:var(--mu);font-size:12.5px;flex:1}.top a{color:var(--mu);font-size:12.5px;text-decoration:none;border:1px solid var(--ln);border-radius:99px;padding:3px 12px}
main{max-width:980px;margin:0 auto;padding:14px 14px 30px}
section.v[hidden]{display:none}
h2{font-size:15px;font-weight:700;margin:0 0 10px}h3{font-size:13.5px;margin:14px 0 6px;color:var(--mu);font-weight:600}
.card{position:relative;background:linear-gradient(180deg,rgba(20,28,43,.92),rgba(14,19,30,.96));border:1px solid var(--ln);box-shadow:inset 0 1px 0 rgba(255,255,255,.06),0 14px 36px rgba(0,0,0,.35);border-radius:18px;padding:15px;margin-bottom:12px}
.mu{color:var(--mu);font-size:13px}.mono{font-family:"JetBrains Mono",monospace;font-size:12.5px}.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.grid4{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:12px}
.stat{background:var(--p1);border:1px solid var(--ln);box-shadow:inset 0 1px 0 rgba(255,255,255,.05);border-radius:16px;padding:13px}.stat b{display:block;font-size:26px;line-height:1.25;font-variant-numeric:tabular-nums}.stat span{color:var(--mu);font-size:12.5px}
button,input,select,textarea{font:inherit;color:var(--tx)}
button{min-height:42px;background:var(--p2);border:1px solid var(--ln);border-radius:12px;padding:8px 14px;cursor:pointer;transition:transform .12s,border-color .15s}
button:active{transform:scale(.98)}
button.p{background:linear-gradient(180deg,#2F6FF4,#1B54D9);border-color:rgba(96,148,255,.45);font-weight:700;box-shadow:0 8px 22px rgba(27,84,217,.32)}
button.d{border-color:rgba(240,104,91,.5);color:#FFB3AB}button:disabled{opacity:.5;cursor:default}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--br2);outline-offset:2px}
input,select,textarea{width:100%;background:#080B12;border:1px solid var(--ln);border-radius:12px;padding:10px 12px}
textarea{min-height:130px;resize:vertical}
.chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--ln);border-radius:99px;padding:6px 14px;cursor:pointer;background:var(--p1);min-height:38px;user-select:none}
.chip[aria-pressed=true],.chip.on{background:rgba(37,99,235,.22);border-color:var(--br2)}
.chip input{width:auto;accent-color:var(--br)}
.hrow{display:flex;gap:10px;padding:8px 0;border-bottom:1px solid rgba(29,39,64,.7);align-items:flex-start}.hrow:last-child{border:0}
.hi{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-size:12.5px;flex:none;margin-top:2px}.hi.ok{background:rgba(76,211,138,.16);color:var(--ok)}.hi.no{background:rgba(240,104,91,.16);color:var(--bad)}
.hrow p{margin:0;font-size:12.5px;color:var(--mu)}
.bar{height:8px;border-radius:99px;background:#0A0F1A;border:1px solid var(--ln);overflow:hidden}.bar i{display:block;height:100%;background:linear-gradient(90deg,var(--br),var(--br2));border-radius:99px;transition:width .6s}
.fun{display:grid;grid-template-columns:96px 1fr 44px;gap:10px;align-items:center;margin:7px 0}
.spark{display:flex;align-items:flex-end;gap:4px;height:70px;margin-top:8px}.spark i{flex:1;background:linear-gradient(180deg,var(--br2),var(--br));border-radius:3px 3px 0 0;min-height:3px;opacity:.92}
.u{display:grid;grid-template-columns:1fr auto;gap:6px 10px;padding:12px;border:1px solid var(--ln);border-radius:14px;margin-bottom:8px;background:var(--p1)}
.u .ua{grid-column:1/-1;display:flex;gap:6px;flex-wrap:wrap}.u .ua button{min-height:36px;font-size:13px;padding:4px 12px}
.badge{border:1px solid var(--ln);border-radius:99px;padding:1px 10px;font-size:12px}.badge.verified{border-color:var(--br2);color:#A9C2FF}.badge.declined{border-color:var(--bad);color:var(--bad)}
.bc{padding:12px;border:1px solid var(--ln);border-radius:14px;margin-bottom:8px;background:var(--p1)}.bc .ba{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.bc .ba button{min-height:36px;font-size:13px;padding:4px 12px}
.thumb{max-width:120px;max-height:120px;border-radius:12px;border:1px solid var(--ln);display:block;margin-top:8px}
.tabs{position:fixed;inset:auto 0 0 0;z-index:6;display:grid;grid-template-columns:repeat(4,1fr);background:rgba(7,9,15,.94);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border-top:1px solid var(--ln);padding-bottom:env(safe-area-inset-bottom)}
.tabs button{border:0;background:none;border-radius:0;min-height:60px;color:var(--mu);font-size:12px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}.tabs button b{font-size:17px;line-height:1}.tabs button[aria-current=true]{color:#fff}.tabs button[aria-current=true] b{color:var(--br2)}
#toast{position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom));transform:translateX(-50%);background:#F8FAFC;color:#0A0F1A;border-radius:12px;padding:10px 18px;font-weight:700;z-index:20;max-width:90vw;box-shadow:0 12px 34px rgba(0,0,0,.6)}#toast.bad{background:var(--bad);color:#fff}#toast[hidden]{display:none}
details{margin:8px 0}summary{cursor:pointer;color:var(--mu)}
@media(min-width:900px){body{padding:0 0 30px 0}.tabs{position:sticky;top:55px;inset:auto;grid-template-columns:repeat(4,auto);justify-content:center;gap:6px;border:0;border-bottom:1px solid var(--ln);background:rgba(7,9,15,.92);padding:6px}.tabs button{min-height:44px;flex-direction:row;gap:8px;padding:0 20px;border-radius:12px}.grid4{grid-template-columns:repeat(4,1fr)}#toast{bottom:24px}.u{grid-template-columns:1.2fr 1fr auto}.u .ua{grid-column:auto}}
@media(prefers-reduced-motion:reduce){.bar i{transition:none}}
</style>
</head>
<body>
<header class="top"><span class="wm">CASPIER</span><span class="sub">پنل مدیریت</span><a href="/logout">خروج</a></header>
<nav class="tabs" aria-label="بخش‌ها"><button data-t="home"><b>◈</b>خانه</button><button data-t="users"><b>◎</b>کاربران</button><button data-t="msg"><b>✦</b>پیام‌ها</button><button data-t="set"><b>⚙</b>تنظیمات</button></nav>
<main>
<section class="v" id="v-home">
 <div class="card"><div class="row"><h2 style="margin:0;flex:1">آماده‌سازی و سلامت سامانه</h2><span class="mu" id="hc"></span></div><div class="bar" style="margin:10px 0"><i id="hp" style="width:0"></i></div><div id="hl"></div><div class="row" style="margin-top:10px"><button id="hb">بررسی دوباره</button></div></div>
 <div class="grid4"><div class="stat"><b id="s1">–</b><span>کل ثبت‌نام‌ها</span></div><div class="stat"><b id="s2">–</b><span>تأییدشده</span></div><div class="stat"><b id="s3">–</b><span>تأیید در ۱۴ روز اخیر</span></div><div class="stat"><b id="s4">–</b><span>آمده از طریق دعوت</span></div></div>
 <div class="card"><h2>مسیر ثبت‌نام</h2><div id="fun"></div><h3>تأییدهای ۱۴ روز اخیر</h3><div class="spark" id="sp"></div></div>
</section>

<section class="v" id="v-users" hidden>
 <div class="card"><input id="uq" type="search" placeholder="جستجو: نام، یوزرنیم یا شناسه تلگرام" aria-label="جستجو">
  <div class="row" style="margin-top:8px" id="uf"></div><div class="row" style="margin-top:8px"><button id="ux">دریافت CSV</button></div></div>
 <div id="ul"></div>
 <div class="row" style="justify-content:space-between"><button id="un">بعدی</button><span class="mu" id="ui"></span><button id="up">قبلی</button></div>
</section>

<section class="v" id="v-msg" hidden>
 <div class="card"><h2>پیام تازه</h2>
  <select id="tpl" aria-label="قالب آماده"></select>
  <textarea id="bt" placeholder="متن پیام؛ برای نام هر کاربر بنویس {name}" style="margin-top:8px"></textarea>
  <div class="row"><span class="mu" id="cnt"></span><button id="nm" style="min-height:32px;padding:2px 10px;font-size:13px">درج نام {name}</button></div>
  <h3>عکس (اختیاری)</h3><input id="ph" type="file" accept="image/jpeg,image/png,image/webp"><img id="pv" class="thumb" alt="" hidden>
  <details><summary>دکمه‌ی لینک‌دار (اختیاری)</summary><div class="row" style="margin-top:8px"><input id="btn" placeholder="متن دکمه" style="flex:1 1 140px"><input id="url" dir="ltr" placeholder="https://…" style="flex:2 1 200px"></div></details>
  <h3>این پیام برای چه کسانی؟</h3><div class="row" id="aud"></div><div class="mu" id="audn" style="margin-top:6px"></div>
  <details><summary>فیلتر و زمان‌بندی (اختیاری)</summary><div class="row" style="margin-top:8px"><label class="mu">ثبت‌نام از <input id="ja" type="date"></label><label class="mu">تا <input id="jb" type="date"></label></div><label class="mu" style="display:block;margin-top:8px">ارسال در زمان مشخص <input id="sch" type="datetime-local"></label><label class="chip" style="margin-top:8px"><input id="html" type="checkbox"> قالب‌بندی HTML</label>
   <div class="row" style="margin-top:8px"><input id="trl" dir="ltr" maxlength="2" placeholder="زبان (en)" style="flex:0 0 110px"><input id="trt" placeholder="متن ترجمه برای کاربران این زبان" style="flex:1 1 200px"></div></details>
  <div class="row" style="margin-top:12px"><button id="tst">ارسال آزمایشی به من</button><button id="snd" class="p">ارسال برای همه</button></div>
  <p class="mu" id="mmsg" style="margin:8px 0 0"></p></div>
 <h2>تاریخچه و پیشرفت</h2><div id="bl"></div>
</section>

<section class="v" id="v-set" hidden>
 <div class="card"><h2>✦ دریافت پیام‌های کاربران (بدون وب‌هوک)</h2><p class="mu" style="margin:0 0 10px">در حالت بدون webhook، دو ورکر بات و ادمین با همگام‌سازی خودکار حدود ۵۲ ثانیه در هر دقیقه پیام‌ها را زنده و سریع دریافت می‌کنند و با زدن دکمه‌ی پایین همگام‌سازی فوری اجرا می‌شود.</p>
  <div class="mu" id="bs"></div><div class="row" style="margin-top:10px"><button id="b1" class="p">فعال‌سازی و بررسی فوری بدون webhook</button><button id="b2">ثبت webhook (پیشرفته)</button></div></div>
 <div class="card"><h2>📣 کانال عضویت اجباری</h2><p class="mu" style="margin:0 0 10px">شناسه کانال (مانند @CaspierChannel، لینک t.me یا شناسه عددی -100...) را ثبت کنید. برای استعلام دقیق عضویت، ربات باید ادمین کانال باشد.</p>
  <div class="row"><input id="rch" class="mono" dir="ltr" placeholder="@CaspierChannel" style="flex:1 1 200px"><button id="rchs">ذخیره کانال</button><button id="rcht" class="p">آزمایش اتصال کانال</button></div>
  <p class="mu" id="rchm" style="margin:8px 0 0"></p></div>
 <div class="card"><h2>📱 اپلیکیشن اندروید (APK · GitHub Releases)</h2><p class="mu" style="margin:0 0 10px">آدرس دانلود نسخه‌ی رسمی اندروید را از Releases گیت‌هاب یا لینک مستقیم ثبت کنید تا در چت ربات (/apk) و مینی‌اپ نمایش داده شود.</p>
  <div class="row" style="margin-bottom:8px"><input id="ghrepo" class="mono" dir="ltr" placeholder="owner/repo (مثال: myuser/casper-app)" style="flex:1 1 200px"><button id="ghfill">ساخت لینک GitHub Releases</button></div>
  <div class="row"><input id="appu" class="mono" dir="ltr" placeholder="https://github.com/OWNER/REPO/releases/download/latest-apk/Casper-Waitlist-Release.apk" style="flex:1 1 240px"><button id="appus" class="p">ذخیره لینک APK</button></div></div>
 <div class="card"><h2>◈ ظاهر بات در تلگرام</h2><p class="mu" style="margin:0 0 10px">دکمه‌ی منو، فهرست دستورها (از جمله /apk و /invite) و متن معرفی بات را یک‌جا تنظیم می‌کند.</p><div class="row"><button id="b3">دکمه منو و دستورها</button><button id="b4">متن معرفی بات</button></div></div>
 <div class="card"><h2>◎ حساب تلگرام من</h2><p class="mu" style="margin:0 0 10px">برای ارسال آزمایشی و آپلود عکس لازم است. شناسه‌ی عددی‌ات را از @userinfobot بگیر و حتماً یک بار به بات کاسپیر /start بزن.</p>
  <div class="row"><input id="ac" class="mono" inputmode="numeric" placeholder="شناسه عددی تلگرام" dir="ltr" style="flex:1 1 180px"><button id="acs">ذخیره</button><button id="act" class="p">آزمایش اتصال</button></div></div>
 <div class="card"><h2>⏱ گزارش عملیات ادمین</h2><div id="au" class="mu"></div></div>
</section>
</main>
<div id="toast" hidden></div>
<script>
var $=function(s){return document.querySelector(s)},$$=function(s){return [].slice.call(document.querySelectorAll(s))};
var fa=function(n){return Number(n||0).toLocaleString("fa-IR")};
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
var H={"X-MAZ-Admin":"1","Content-Type":"application/json"},NL=String.fromCharCode(10);
function api(p,o){o=o||{};if(o.json!==undefined){o.method="POST";o.headers=H;o.body=JSON.stringify(o.json)}else if(o.form){o.method="POST";o.headers={"X-MAZ-Admin":"1"};o.body=o.form}else if(o.method==="POST"){o.headers=H}
 return fetch(p,o).then(function(r){return r.json().catch(function(){return{}}).then(function(j){if(!r.ok)throw new Error(j.error||("خطا "+r.status));return j})})}
var tt;function toast(m,bad){var t=$("#toast");t.textContent=m;t.className=bad?"bad":"";t.hidden=false;clearTimeout(tt);tt=setTimeout(function(){t.hidden=true},3800)}
function fail(e){toast(e.message||"خطا",true)}
var L={invited:"دعوت‌شده",awaiting_contact:"منتظر شماره",awaiting_otp:"منتظر کد",verified:"تأییدشده",declined:"انصراف"},FUN=["invited","awaiting_contact","verified","declined"];
function fd(d){return d?new Date(d).toLocaleDateString("fa-IR"):"—"}

/* ---------- tabs ---------- */
function go(id){$$("section.v").forEach(function(s){s.hidden=s.id!=="v-"+id});$$(".tabs button").forEach(function(b){b.setAttribute("aria-current",b.getAttribute("data-t")===id)});try{location.hash=id}catch(e){}
 if(id==="home"){health();stats()}if(id==="users")users();if(id==="msg"){aud();bl()}if(id==="set"){settings();audit()}window.scrollTo(0,0)}
$$(".tabs button").forEach(function(b){b.onclick=function(){go(b.getAttribute("data-t"))}});

/* ---------- home ---------- */
function health(){var h=$("#hl");h.textContent="در حال بررسی…";api("/api/health").then(function(d){h.textContent="";var ok=d.checks.filter(function(c){return c.ok}).length;$("#hc").textContent=fa(ok)+" از "+fa(d.checks.length)+" مورد آماده است";$("#hp").style.width=(ok/d.checks.length*100)+"%";
 d.checks.forEach(function(c){var r=el("div","hrow"),i=el("div","hi "+(c.ok?"ok":"no"),c.ok?"✓":"!"),b=el("div");b.appendChild(el("div","",c.name));if(!c.ok)b.appendChild(el("p","",c.hint));r.appendChild(i);r.appendChild(b);h.appendChild(r)})}).catch(function(e){h.textContent="بررسی ناموفق بود.";fail(e)})}
$("#hb").onclick=health;
function stats(){api("/api/stats").then(function(d){var b=d.by_status||{},T=0,mx=1;FUN.forEach(function(k){T+=b[k]||0;mx=Math.max(mx,b[k]||0)});
 $("#s1").textContent=fa(T);$("#s2").textContent=fa(b.verified);$("#s4").textContent=fa(d.referred);var dl=d.daily||[],sum=0,m=1;dl.forEach(function(x){sum+=x.n;m=Math.max(m,x.n)});$("#s3").textContent=fa(sum);
 var f=$("#fun");f.textContent="";FUN.forEach(function(k){var r=el("div","fun"),bar=el("div","bar"),i=el("i");i.style.width=((b[k]||0)/mx*100)+"%";if(k==="declined")i.style.background="var(--bad)";bar.appendChild(i);r.appendChild(el("span","",L[k]));r.appendChild(bar);r.appendChild(el("b","",fa(b[k])));f.appendChild(r)});
 var s=$("#sp");s.textContent="";dl.forEach(function(x){var i=el("i");i.style.height=(x.n/m*100)+"%";i.title=fd(x.d)+": "+x.n;s.appendChild(i)})}).catch(fail)}

/* ---------- users ---------- */
var st="",pg=0,q="",qt;
function chips(){var c=$("#uf");c.textContent="";[""].concat(FUN).forEach(function(k){var b=el("button","chip",k?L[k]:"همه");b.setAttribute("aria-pressed",String(st===k));b.onclick=function(){st=k;pg=0;chips();users()};c.appendChild(b)})}
function qs(){var p=new URLSearchParams();if(st)p.set("status",st);if(q)p.set("q",q);return p}
function users(){var p=qs();p.set("page",pg);api("/api/users?"+p).then(function(d){var l=$("#ul");l.textContent="";
 if(!d.rows.length)l.appendChild(el("div","card mu","کاربری با این فیلتر پیدا نشد."));
 d.rows.forEach(function(r){var u=el("div","u"),a=el("div"),b=el("div"),ac=el("div","ua"),pc=el("span","mu mono",r.phone||"—");
  var nb=el("b","",r.first_name||"—");a.appendChild(nb);a.appendChild(el("div","mu mono",(r.username?"@"+r.username+" · ":"")+r.telegram_user_id));
  b.appendChild(el("span","badge "+r.status,L[r.status]||r.status));b.appendChild(document.createTextNode(" "));b.appendChild(pc);b.appendChild(el("div","mu","ثبت: "+fd(r.created_at)));
  var m=el("button","","پیام");m.onclick=function(){var x=prompt("متن پیام (برای نام کاربر بنویس {name}):");if(x&&x.trim())api("/api/users/"+r.telegram_user_id+"/message",{json:{text:x.trim()}}).then(function(){toast("ارسال شد ✓");audit()}).catch(fail)};ac.appendChild(m);
  if(r.phone){var v=el("button","","نمایش شماره");v.onclick=function(){if(confirm("نمایش شماره‌ی کامل در گزارش عملیات ثبت می‌شود. ادامه؟"))api("/api/users/"+r.telegram_user_id+"/reveal",{json:{}}).then(function(x){pc.textContent=x.phone;v.remove();audit()}).catch(fail)};ac.appendChild(v)}
  var e=el("button","d","پاک‌سازی");e.onclick=function(){if(confirm("اطلاعات این کاربر پاک و او از همه‌ی ارسال‌ها کنار گذاشته می‌شود. برگشت‌ناپذیر است. ادامه؟"))api("/api/users/"+r.telegram_user_id+"/erase",{json:{}}).then(function(){toast("پاک شد");users()}).catch(fail)};ac.appendChild(e);
  u.appendChild(a);u.appendChild(b);u.appendChild(ac);l.appendChild(u)});
 var pages=Math.max(1,Math.ceil(d.total/d.page_size));$("#ui").textContent="صفحه "+fa(pg+1)+" از "+fa(pages)+" · "+fa(d.total)+" نفر";$("#up").disabled=pg<=0;$("#un").disabled=pg+1>=pages}).catch(fail)}
$("#uq").oninput=function(e){clearTimeout(qt);qt=setTimeout(function(){q=e.target.value;pg=0;users()},300)};
$("#up").onclick=function(){pg--;users()};$("#un").onclick=function(){pg++;users()};$("#ux").onclick=function(){location.href="/api/export?"+qs()};

/* ---------- messages ---------- */
var TPL=[["قالب آماده (اختیاری)",[]],
["خوش‌آمدگویی گرم",["✦ {name} عزیز، سلام","","خوشحالیم که جزو حلقهٔ نخست کاسپیر هستید. با دقت و وسواس در حال ساخت تجربهٔ نهایی هستیم و به‌محض گشایش دسترسی، از نخستین نفراتی خواهید بود که خبر می‌گیرید."]],
["دعوت به نصب اپلیکیشن اندروید",["📱 {name}، نسخهٔ اختصاصی اندروید کاسپیر آماده است","","برای تجربهٔ بومی با فونت وزیرمتن، نشان‌های سه‌بعدی فلزی ۶۰ فریم و دسترسی سریع به کارت و کلید دعوت، همین حالا اپلیکیشن را نصب کنید. در ربات دستور /apk را بزنید."]],
["یادآوری مهربان (برای نیمه‌کاره‌ها)",["✦ {name}، سلام","","مسیر عضویت شما در کاسپیر فقط یک قدم تا تثبیت جایگاه فاصله دارد. اگر آماده هستید در ربات /start را بزنید؛ هر زمان راحت‌تر بودید کنار شما هستیم."]],
["قدردانی",["✦ {name}، یک تشکر صمیمی","","اعتماد شما در جمع پیش‌گامان کاسپیر برای ما ارزشمند است. ممنون که از روز نخست همراهمان هستید."]],
["کنجکاوی (کلید دعوت)",["🔑 {name}، یک رمز اختصاصی منتظر شماست","","در چت ربات، کلید دعوت شما آمادهٔ گشایش است. کسانی که حلقهٔ نخست را با همراهان درست گسترش دهند، در گشایش دسترسی امتیازهای ویژه دریافت می‌کنند. دستور /invite را ببینید."]],
["خبر انتشار (فقط هنگام انتشار واقعی)",["✦ {name}، زمانش رسید","","کاسپیر منتشر شد و شما جزو نخستین نفراتی هستید که دعوت‌نامه را دریافت می‌کنید. از صبوری و همراهی شما سپاسگزاریم."]]];
var tp=$("#tpl");TPL.forEach(function(t,i){var o=el("option","",t[0]);o.value=i;tp.appendChild(o)});tp.onchange=function(){var t=TPL[tp.value];if(t&&t[1].length){$("#bt").value=t[1].join(NL);lim()}};
function lim(){var n=$("#ph").files[0]?1024:4096;$("#cnt").textContent=fa($("#bt").value.length)+" از "+fa(n)+" نویسه"}
$("#bt").oninput=lim;$("#ph").onchange=function(){lim();var f=this.files[0],i=$("#pv");if(f){i.src=URL.createObjectURL(f);i.hidden=false}else i.hidden=true;cur=null};
$("#nm").onclick=function(){var t=$("#bt");t.setRangeText("{name}",t.selectionStart,t.selectionEnd,"end");t.focus();lim()};
function aud(){var a=$("#aud");if(a.childNodes.length)return cnt();["invited","awaiting_contact","verified"].forEach(function(k){var l=el("label","chip"+(k==="verified"?" on":"")),i=el("input");i.type="checkbox";i.value=k;i.checked=k==="verified";i.onchange=function(){l.className="chip"+(i.checked?" on":"");cnt()};l.appendChild(i);l.appendChild(document.createTextNode(L[k]));a.appendChild(l)});$("#ja").onchange=cnt;$("#jb").onchange=cnt;lim();cnt()}
function chosen(){return $$("#aud input:checked").map(function(x){return x.value})}
function cnt(){api("/api/audience?statuses="+chosen().join(",")+"&after="+$("#ja").value+"&before="+$("#jb").value).then(function(d){$("#audn").textContent=d.total?"این پیام برای "+fa(d.total)+" نفر ارسال می‌شود.":"هنوز کسی در این گروه نیست. اگر انتظار داشتی کاربر باشد، از «تنظیمات» مطمئن شو بات پیام‌ها را دریافت می‌کند."}).catch(function(){})}
var cur=null;
function prepare(){var f=$("#ph").files[0],sig=JSON.stringify([$("#bt").value,$("#btn").value,$("#url").value,chosen(),$("#ja").value,$("#jb").value,$("#html").checked,$("#trl").value,$("#trt").value,$("#sch").value,f&&f.name+f.size]);
 if(cur&&cur.sig===sig)return Promise.resolve(cur);
 var up=f?(function(){var fm=new FormData();fm.append("photo",f);return api("/api/photo",{form:fm}).then(function(d){return d.file_id})})():Promise.resolve(null);
 return up.then(function(fid){var tr={};if($("#trl").value.trim()&&$("#trt").value.trim())tr[$("#trl").value.trim().toLowerCase()]={body:$("#trt").value.trim()};
  return api("/api/broadcasts",{json:{body:$("#bt").value.trim(),photo_file_id:fid,button_text:$("#btn").value.trim()||null,button_url:$("#url").value.trim()||null,statuses:chosen(),joined_after:$("#ja").value||null,joined_before:$("#jb").value||null,html:$("#html").checked,translations:tr,scheduled_at:$("#sch").value?new Date($("#sch").value).toISOString():null}})}).then(function(d){cur={id:d.id,sig:sig,tested:false};return cur})}
$("#tst").onclick=function(){var b=this,m=$("#mmsg");b.disabled=true;m.textContent="در حال آماده‌سازی…";prepare().then(function(c){return api("/api/broadcasts/"+c.id+"/test",{json:{}}).then(function(){c.tested=true;m.textContent="✓ نمونه به تلگرام خودت رفت. اگر خوب بود، «ارسال برای همه» را بزن.";toast("ارسال آزمایشی انجام شد ✓")})}).catch(function(e){m.textContent="";fail(e)}).then(function(){b.disabled=false;bl()})};
$("#snd").onclick=function(){var b=this,m=$("#mmsg");b.disabled=true;m.textContent="در حال آماده‌سازی…";
 prepare().then(function(c){return api("/api/audience?statuses="+chosen().join(",")+"&after="+$("#ja").value+"&before="+$("#jb").value).then(function(a){
  if(!a.total)throw new Error("مخاطبی برای این پیام وجود ندارد.");if(!confirm((c.tested?"":"ارسال آزمایشی انجام نشده. ")+"این پیام برای "+fa(a.total)+" نفر ارسال شود؟"))return null;
  return api("/api/broadcasts/"+c.id+"/start",{json:{skip_test:true}}).then(function(r){cur=null;m.textContent=r.scheduled?"زمان‌بندی شد ✓":"ارسال شروع شد؛ تا پایان کار این صفحه را باز نگه دار (یا Cron را فعال کن).";bl();drive(c.id)})})}).catch(function(e){m.textContent="";fail(e)}).then(function(){b.disabled=false})};
var driving={};
function drive(id){if(driving[id])return;driving[id]=true;(function loop(){api("/api/broadcasts/"+id+"/tick",{json:{}}).then(function(r){bl();if(r.done||r.stop){driving[id]=false;return}setTimeout(loop,(r.wait?r.wait*1000:900))}).catch(function(){driving[id]=false})})()}
var BS={draft:"پیش‌نویس",scheduled:"زمان‌بندی‌شده",sending:"در حال ارسال",paused:"متوقف",done:"تمام‌شده",cancelled:"لغوشده"};
function bl(){api("/api/broadcasts").then(function(d){var l=$("#bl");l.textContent="";if(!d.rows.length)l.appendChild(el("div","card mu","هنوز پیامی نفرستاده‌ای."));
 d.rows.forEach(function(r){var c=r.counts||{},tot=0,k;for(k in c)tot+=c[k];var done=(c.sent||0)+(c.failed||0)+(c.blocked||0),x=el("div","bc"),bar=el("div","bar"),i=el("i");i.style.width=(tot?done/tot*100:0)+"%";bar.appendChild(i);
  var t=el("div","row");t.appendChild(el("b","","#"+r.id+" "+r.body+(r.photo?" 🖼":"")));x.appendChild(t);x.appendChild(el("div","mu",(BS[r.status]||r.status)+(tot?" · "+fa(c.sent||0)+" موفق · "+fa(c.blocked||0)+" بلاک · "+fa(c.failed||0)+" ناموفق · "+fa(tot-done)+" مانده":"")));x.appendChild(bar);
  var a=el("div","ba");function B(txt,fn,cls){var b=el("button",cls||"",txt);b.onclick=fn;a.appendChild(b)}
  if(r.status==="sending"){B("ادامه‌ی ارسال",function(){drive(r.id)},"p");B("توقف",function(){api("/api/broadcasts/"+r.id+"/pause",{json:{}}).then(bl)})}
  if(r.status==="paused")B("ادامه",function(){api("/api/broadcasts/"+r.id+"/resume",{json:{}}).then(function(){bl();drive(r.id)})},"p");
  if(["draft","scheduled","sending","paused"].indexOf(r.status)>=0)B("لغو",function(){if(confirm("این ارسال لغو شود؟"))api("/api/broadcasts/"+r.id+"/cancel",{json:{}}).then(bl)},"d");
  if((c.failed||0)>0&&["done","paused"].indexOf(r.status)>=0)B("تلاش دوباره ("+fa(c.failed)+")",function(){api("/api/broadcasts/"+r.id+"/retry",{json:{}}).then(function(){bl();drive(r.id)})});
  if(tot)B("CSV نتیجه",function(){location.href="/api/broadcasts/"+r.id+"/export"});x.appendChild(a);l.appendChild(x)})}).catch(function(){})}

/* ---------- settings ---------- */
function settings(){api("/api/settings").then(function(d){var s=$("#bs");s.textContent="";function L2(t){s.appendChild(el("div","",t))}
 L2((d.bot_alive?"✓ ":"! ")+(d.bot_alive?"بات پیام‌ها را دریافت می‌کند ("+(d.bot_mode==="webhook"?"webhook":"بدون webhook")+")":"هنوز دریافت پیامی ثبت نشده. «فعال‌سازی و بررسی فوری بدون webhook» را بزنید."));
 L2((d.cron_alive?"✓ ":"! ")+(d.cron_alive?"Cron فعال است؛ ارسال‌ها حتی با بسته بودن این صفحه ادامه می‌یابند.":"Cron هنوز اجرا نشده. در Cloudflare برای این Worker یک Cron Trigger با * * * * * بسازید."));
 L2("📣 کانال عضویت اجباری: "+(d.required_channel||"@CaspierChannel"));
 L2((d.public_url?"✓ آدرس مینی‌اپ: "+d.public_url:"! آدرس عمومی بات هنوز ثبت نشده؛ یک بار آدرس Worker بات را در مرورگر باز کنید."));
 $("#ac").value=d.admin_chat||"";$("#appu").value=d.app_download_url||"";$("#rch").value=d.required_channel||"@CaspierChannel";if(d.github_repo)$("#ghrepo").value=d.github_repo}).catch(fail)}
function act(path,body,ok){return api(path,{json:body||{}}).then(function(d){toast(typeof ok==="function"?ok(d):(ok||"انجام شد ✓"));settings();return d}).catch(fail)}
$("#b1").onclick=function(){act("/api/bot/polling",{},function(d){return d.synced?"بدون webhook فعال و همگام شد ("+fa(d.processed)+" پیام بررسی شد) ✓":"حالت بدون webhook فعال شد؛ دریافت سریع پیام‌ها فعال است ✓"})};
$("#b2").onclick=function(){var u=prompt("آدرس کامل Worker بات (https://…):");if(u)act("/api/bot/webhook",{url:u.trim()},"webhook ثبت شد ✓")};
$("#rchs").onclick=function(){act("/api/settings",{required_channel:$("#rch").value.trim()},"کانال عضویت اجباری ذخیره شد ✓")};
$("#rcht").onclick=function(){var b=this,m=$("#rchm");b.disabled=true;m.style.color="var(--mu)";m.textContent="در حال بررسی اتصال ربات به کانال…";api("/api/bot/test-channel",{json:{}}).then(function(d){m.textContent=d.message||"بررسی انجام شد ✓";m.style.color=d.ok?"var(--ok)":"var(--bad)";toast(d.ok?"اتصال ربات به کانال تأیید شد ✓":"ربات هنوز دسترسی ادمین ندارد",!d.ok)}).catch(function(e){m.textContent=e.message||"بررسی ناموفق بود";m.style.color="var(--bad)";fail(e)}).then(function(){b.disabled=false})};
$("#b3").onclick=function(){act("/api/bot/menu",{}).then(function(){return act("/api/bot/commands",{},"دکمه منو و دستورها تنظیم شد ✓")})};
$("#b4").onclick=function(){act("/api/bot/texts",{},"متن معرفی بات تنظیم شد ✓")};
$("#ghfill").onclick=function(){var v=($("#ghrepo").value||"").trim().replace(/^https?:\/\/github\.com\//i,"").replace(/\/+$/,"");if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)){toast("فرمت مخزن گیت‌هاب باید مانند user/repo باشد.",true);return}$("#appu").value="https://github.com/"+v+"/releases/download/latest-apk/Casper-Waitlist-Release.apk";toast("لینک Releases ساخته شد؛ برای نهایی‌شدن «ذخیره لینک APK» را بزنید.")};
$("#appus").onclick=function(){act("/api/settings",{app_download_url:$("#appu").value.trim()},"آدرس دانلود اندروید ذخیره شد ✓")};
$("#acs").onclick=function(){act("/api/settings",{admin_chat:$("#ac").value.trim()},"ذخیره شد ✓")};
$("#act").onclick=function(){api("/api/settings/test",{json:{}}).then(function(){toast("پیام آزمایشی به تلگرامت رفت ✓")}).catch(fail)};
function audit(){api("/api/audit").then(function(d){var a=$("#au");a.textContent="";d.rows.slice(0,12).forEach(function(r){a.appendChild(el("div","",new Date(r.created_at).toLocaleString("fa-IR")+" · "+r.admin_email+" · "+r.action))})}).catch(function(){})}

addEventListener("hashchange",function(){var h=(location.hash||"#home").slice(1).replace(/[^a-z]/g,"")||"home";if($("#v-"+h)&&$("#v-"+h).hidden)go(h)});
chips();go((location.hash||"#home").slice(1).replace(/[^a-z]/g,"")||"home");
</script>
</body>
</html>





`;
