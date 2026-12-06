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

const PRO_BUILD = "__PRO_BUILD__";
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
