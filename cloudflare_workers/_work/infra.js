
// ============================================================================
// Infrastructure & stability (bot worker) — generated into 2_bot_worker/index.js by _work/build.py
// ----------------------------------------------------------------------------
//  • Usage meter + quota guard: requests / Telegram / database / AI calls per Tehran day, flushed in batches
//    (≤ 1 extra subrequest per INFRA_FLUSH_EVERY counts), degrade gracefully (friendly Persian message) before
//    the free limits are hit. Works WITHOUT any new SQL (casper_kv fallback); RUN_THIS_INFRA_IN_SUPABASE.sql
//    adds atomic counters + database size.
//  • Watchdog: every 15 minutes, riding the existing every-minute cron (no new trigger) — AI, database,
//    Telegram webhook, payments config, platform, quotas. One Telegram alert per problem per hour to the admins
//    (ADMIN_TELEGRAM_IDS; no-op when unset) and a recovery message when it clears.
//  • AI answer cache: identical normalised study questions (scoped by subject + grade, no personal data) are
//    answered from the shared ai_cache table WITHOUT spending the student's daily allowance.
//  • Telegram sends: 429 retry_after honoured (short waits retried inline, long ones parked in the dispatcher),
//    one retry on a 5xx, so an interactive reply is not lost to a burst.
//  • Platform host fallback: PLATFORM_ALT_URLS / casper_kv platform_alt_urls → the first reachable host.
//  • Engineer-only details on /health (header x-caspier-engineer: ENGINEER_TOKEN).
// Nothing here logs or stores a user's text, id, phone or a secret.
// ============================================================================

const INFRA_TZ_MS = 12_600_000; // Iran: fixed UTC+03:30
const INFRA_FLUSH_EVERY = 500; // counts
const INFRA_FLUSH_MS = 10 * 60_000;
const INFRA_GUARD_TTL_MS = 60_000;
const INFRA_WATCHDOG_EVERY_MIN = 15;
const INFRA_WATCHDOG_SLOT = 7; // minute 7, 22, 37, 52 — away from the coach's */15 trigger
const INFRA_ALERT_EVERY_MS = 60 * 60_000; // one alert per problem per hour
const INFRA_DB_LIMIT_BYTES = 500 * 1024 * 1024; // Supabase free plan

const infraDay = (now = Date.now()) => new Date(now + INFRA_TZ_MS).toISOString().slice(0, 10);
const infraInt = (v, d, lo, hi) => {
  const x = parseInt(v, 10);
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
};

// ------------------------------------------------------------------ limits
function infraLimits(env) {
  return {
    requests: infraInt(env.INFRA_REQUESTS_DAILY, 100_000, 100, 100_000_000), // Workers free: 100k requests / day (account)
    ai: infraInt(typeof ovGet === "function" ? ovGet(env, "INFRA_AI_DAILY") : env.INFRA_AI_DAILY, 1500, 10, 10_000_000), // upstream AI calls / day (all models, all workers)
    dbBytes: infraInt(env.INFRA_DB_BYTES, INFRA_DB_LIMIT_BYTES, 1_000_000, 1e12),
    warn: infraInt(env.INFRA_WARN_PCT, 80, 10, 99) / 100, // admins are told
    degrade: infraInt(env.INFRA_DEGRADE_PCT, 95, 20, 100) / 100, // non-essential work pauses
  };
}

// ------------------------------------------------------------------ usage meter (per isolate, batched)
let infraMeter = { day: "", pending: {}, n: 0, at: Date.now(), flushing: null };
function infraCount(metric, n = 1) {
  const day = infraDay();
  if (infraMeter.day !== day) infraMeter = { day, pending: {}, n: 0, at: Date.now(), flushing: null };
  infraMeter.pending[metric] = (infraMeter.pending[metric] || 0) + n;
  infraMeter.n += n;
}
function infraFlushDue(now = Date.now()) {
  return infraMeter.n >= INFRA_FLUSH_EVERY || (infraMeter.n > 0 && now - infraMeter.at >= INFRA_FLUSH_MS);
}
// io: { rpc(fn, p), kvGet(key), kvSet(key, value) }
async function infraFlush(io, force = false) {
  if (!force && !infraFlushDue()) return { flushed: false };
  if (infraMeter.flushing) return infraMeter.flushing;
  const day = infraMeter.day || infraDay();
  const add = infraMeter.pending;
  infraMeter.pending = {};
  infraMeter.n = 0;
  infraMeter.at = Date.now();
  if (!Object.keys(add).length) return { flushed: false };
  infraMeter.flushing = (async () => {
    try {
      await io.rpc("infra_usage_add", { day, add });
      return { flushed: true, via: "rpc" };
    } catch (e) {
      if (!infraRpcMissing(e)) {
        infraRequeue(day, add);
        return { flushed: false, error: true };
      }
    }
    // no SQL installed yet: approximate merge in casper_kv (read + write; a lost race only under-counts a little)
    try {
      const cur = infraParse(await io.kvGet(`infra_usage:${day}`)) || {};
      for (const [k, v] of Object.entries(add)) cur[k] = (Number(cur[k]) || 0) + v;
      await io.kvSet(`infra_usage:${day}`, JSON.stringify(cur));
      return { flushed: true, via: "kv" };
    } catch {
      infraRequeue(day, add);
      return { flushed: false, error: true };
    }
  })().finally(() => {
    infraMeter.flushing = null;
  });
  return infraMeter.flushing;
}
function infraRequeue(day, add) {
  if (infraMeter.day !== day) return;
  for (const [k, v] of Object.entries(add)) infraMeter.pending[k] = (infraMeter.pending[k] || 0) + v;
  infraMeter.n += Object.values(add).reduce((a, b) => a + b, 0);
}
function infraRpcMissing(e) {
  return !!(e && (e.missingRpc || e.missingTable || e.status === 404 || e.pgCode === "PGRST202" || e.pgCode === "42883" || e.pgCode === "PGRST205"));
}
function infraParse(v) {
  if (!v) return null;
  if (typeof v === "object") return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

// Today's totals (all workers) + database size. Cached per isolate for a minute.
let infraUsageCache = { at: 0, day: "", v: null };
async function infraUsage(io, now = Date.now()) {
  const day = infraDay(now);
  if (infraUsageCache.v && infraUsageCache.day === day && now - infraUsageCache.at < INFRA_GUARD_TTL_MS) return infraUsageCache.v;
  let v = null;
  try {
    const r = await io.rpc("infra_usage_get", { day });
    if (r && typeof r === "object") v = { source: "rpc", metrics: r.metrics || {}, db_bytes: Number.isFinite(Number(r.db_bytes)) ? Number(r.db_bytes) : null, tables: r.tables || null };
  } catch (e) {
    if (!infraRpcMissing(e)) v = infraUsageCache.v;
  }
  if (!v) {
    try {
      v = { source: "kv", metrics: infraParse(await io.kvGet(`infra_usage:${day}`)) || {}, db_bytes: null, tables: null };
    } catch {
      v = infraUsageCache.v || { source: "none", metrics: {}, db_bytes: null, tables: null };
    }
  }
  infraUsageCache = { at: now, day, v };
  return v;
}
const infraSum = (m, re) => Object.entries(m || {}).reduce((n, [k, v]) => (re.test(k) ? n + (Number(v) || 0) : n), 0);

// Pure: usage + limits → ratios and what to pause.
function infraQuotaState(usage, L, pending = {}) {
  const m = { ...(usage?.metrics || {}) };
  for (const [k, v] of Object.entries(pending || {})) m[k] = (Number(m[k]) || 0) + v;
  const requests = infraSum(m, /\.req$/);
  const ai = infraSum(m, /\.ai$/);
  const dbBytes = usage?.db_bytes ?? null;
  const ratio = {
    requests: requests / L.requests,
    ai: ai / L.ai,
    db: dbBytes === null ? null : dbBytes / L.dbBytes,
  };
  const over = (r, t) => r !== null && r >= t;
  return {
    used: { requests, ai, db_bytes: dbBytes, subrequests: infraSum(m, /\.(tg|db|ai|sub)$/) },
    limits: { requests: L.requests, ai: L.ai, db_bytes: L.dbBytes },
    ratio,
    warn: Object.keys(ratio).filter((k) => over(ratio[k], L.warn)),
    degrade: {
      ai: over(ratio.ai, L.degrade) || over(ratio.requests, L.degrade), // AI is the costliest optional work
      writes: over(ratio.db, L.degrade - 0.05), // optional writes (cache, error log) stop before the database fills
      requests: over(ratio.requests, L.degrade),
    },
  };
}

const INFRA_MSG = {
  ai_busy:
    "کاسپیر امروز حسابی پرکار بوده 😅 دستیار هوشمند تا فردا یه استراحت کوتاه می‌کنه. تمرین، آزمون و پیشرفتت مثل همیشه کار می‌کنن؛ فردا دوباره بپرس!",
};

// ------------------------------------------------------------------ AI answer cache (shared with the platform)
// Normalisation is the SAME on the platform (platform/caspier-server/worker/parts/58-infra.mjs): one cache for both.
function aiqNorm(raw) {
  return String(raw || "")
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ۀة]/g, "ه")
    .replace(/[أإآ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "") // harakat + tatweel
    .replace(/[\u200c\u200d\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ")
    .toLowerCase()
    .replace(/[.,!?؟،؛;:«»"'()\[\]{}…\-_*`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
const AIQ_SUBJECTS = [
  ["biology", /زیست/],
  ["chemistry", /شیمی/],
  ["physics", /فیزیک/],
  ["math", /ریاضی|حسابان|هندسه|آمار و احتمال/],
];
const AIQ_GRADES = [
  ["12", /دوازدهم|پایه 12\b/],
  ["11", /یازدهم|پایه 11\b/],
  ["10", /دهم|پایه 10\b/],
];
function aiqScope(norm, hint = {}) {
  const s = (AIQ_SUBJECTS.find(([, re]) => re.test(norm)) || [])[0] || (/^(biology|chemistry|physics|math)$/.test(hint.subject || "") ? hint.subject : "any");
  const g = (AIQ_GRADES.find(([, re]) => re.test(norm)) || [])[0] || (/^(10|11|12)$/.test(String(hint.grade || "")) ? String(hint.grade) : "any");
  return `${s}/${g}`;
}
// A question is cacheable only when it is a general study question: no first-person / personal context, no numbers that
// could be a phone or an id, no links, not a follow-up of an earlier turn ("more", "why?").
const AIQ_PERSONAL =
  /(^| )(من|منو|مرا|برام|برای من|بهم|خودم|خودمو|م رو|اسمم|شمارم|شماره من|پرونده|وضعیت|برنامه ام|برنامه م|پیشرفتم|نمرم|نمره ام|درصدم|رتبم|رتبه ام|کارنامه|اشتراک|پرمیوم|پرداخت|پول|حساب|ادمین|تو کی هستی|کی ساختت|چه مدلی)( |$)/;
const AIQ_FOLLOWUP = /^(بیشتر|ادامه|یعنی چی|مثال بزن|دوباره|خلاصه کن|ساده تر|بازم|اینو|این رو|اونو|همین)( |$)/;
function aiqEligible(raw) {
  if (/https?:|www\.|t\.me\/|@\w/i.test(String(raw || ""))) return null;
  const n = aiqNorm(raw);
  if (n.length < 12 || n.length > 400) return null;
  if (/\d{5,}|@|https?:|www\.|t\.me/.test(n)) return null;
  if (AIQ_PERSONAL.test(n) || AIQ_FOLLOWUP.test(n)) return null;
  if (n.split(" ").length < 3) return null;
  return n;
}
async function aiqKey(norm, hint = {}) {
  const data = new TextEncoder().encode(`aiq|v1|${aiqScope(norm, hint)}|${norm}`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return "q1:" + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const AIQ_TTL_S = 7 * 86400;
const aiqLocal = new Map(); // tiny per-isolate front (key → {answer, at})
async function aiqGet(io, key, now = Date.now()) {
  const l = aiqLocal.get(key);
  if (l && now - l.at < 10 * 60_000) {
    infraCount("bot.aiqhit");
    return l.answer;
  }
  try {
    const hit = await io.rpc("ai_cache_get", { key, ttl_seconds: AIQ_TTL_S });
    if (hit && typeof hit.answer === "string" && hit.answer.trim()) {
      aiqLocal.set(key, { answer: hit.answer, at: now });
      infraCount("bot.aiqhit");
      return hit.answer;
    }
  } catch {}
  infraCount("bot.aiqmiss"); // hit rate for the admin dashboard
  return null;
}
async function aiqPut(io, key, answer, guard) {
  const a = String(answer || "").trim();
  if (a.length < 2) return false;
  if (aiqLocal.size > 500) aiqLocal.clear();
  aiqLocal.set(key, { answer: a, at: Date.now() });
  if (guard && guard.degrade && guard.degrade.writes) return false; // the database is nearly full: memory only
  try {
    await io.rpc("ai_cache_put", { key, answer: a.slice(0, 4000), provider: "caspier" });
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ Telegram send recovery
// After a failed send: 429 with a short retry_after → wait and send once more; a long one → park the message in the
// dispatcher (sent when Telegram allows) instead of dropping it; 500/502/503 → one retry. 504 (timeout) is NOT retried:
// the first message may already have been delivered.
const INFRA_TG_PARKABLE = new Set(["sendMessage", "sendPhoto"]);
async function infraTgRecover(env, method, payload, res, io) {
  if (res.ok) return res;
  if (res.code === 429) {
    const wait = Math.max(1, Number(res.retry_after || 1));
    if (wait <= 3) {
      await io.sleep(wait * 1000 + 100);
      const again = await io.tg(method, payload);
      if (again.ok || again.code !== 429) return again;
      res = again;
    }
    if (INFRA_TG_PARKABLE.has(method) && io.park) {
      const parked = await io.park(method, payload, Date.now() + Math.max(1, Number(res.retry_after || wait)) * 1000).catch(() => false);
      if (parked) return { ok: true, code: 202, result: { queued: true }, desc: "parked_429", retry_after: 0 };
    }
    return res;
  }
  if (res.code === 500 || res.code === 502 || res.code === 503) {
    await io.sleep(400);
    return io.tg(method, payload);
  }
  return res;
}

// ------------------------------------------------------------------ platform host fallback (filtering)
function infraHealthBase(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return "";
    let path = u.pathname.replace(/\/+$/, "");
    while (/(?:\/api)?\/health$/i.test(path)) path = path.replace(/(?:\/api)?\/health$/i, "").replace(/\/+$/, "");
    return u.origin + path;
  } catch { return ""; }
}
function infraUrlList(...lists) {
  const out = [];
  for (const l of lists) {
    for (const raw of String(l || "").split(/[\s,]+/)) {
      try {
        const v = infraHealthBase(raw);
        if (!v) continue;
        if (!out.includes(v)) out.push(v);
      } catch {}
    }
  }
  return out;
}
let infraHostCache = { key: "", at: 0, v: "" };
// first host whose /api/health answers (2.5 s each), cached 5 minutes; the primary when none answers
async function infraPickHost(urls, probe, now = Date.now()) {
  if (!urls.length) return "";
  if (urls.length === 1) return urls[0];
  const key = urls.join("|");
  if (infraHostCache.key === key && now - infraHostCache.at < 300_000) return infraHostCache.v;
  let pick = urls[0];
  for (const u of urls) {
    if (await probe(u).catch(() => false)) {
      pick = u;
      break;
    }
  }
  infraHostCache = { key, at: now, v: pick };
  return pick;
}
async function infraProbeHost(base) {
  const sig = fetchTimeoutSignal(2500);
  const r = await fetch(`${base}/api/health`, { method: "GET", ...(sig ? { signal: sig } : {}) });
  if (!r.ok) return false;
  const j = await r.json().catch(() => null);
  return !!(j && j.ok);
}

// ------------------------------------------------------------------ watchdog
const INFRA_PROBLEM_TEXT = {
  db: "پایگاه داده جواب نمی‌دهد",
  ai: "هوش مصنوعی جواب نمی‌دهد",
  ai_config: "کلید هوش مصنوعی تنظیم نشده",
  webhook: "وب‌هوک تلگرام سالم نیست",
  payments: "تنظیمات پرداخت ستاره‌ای ناقص است",
  payments_pending: "پرداخت‌های ستاره‌ای در صف مانده‌اند",
  platform: "پلتفرم یادگیری در دسترس نیست",
  quota_requests: "سهمیه‌ی روزانه‌ی درخواست‌های ورکر نزدیک سقف است",
  quota_ai: "سهمیه‌ی روزانه‌ی هوش مصنوعی نزدیک سقف است",
  quota_db: "حجم پایگاه داده نزدیک سقف رایگان است",
};
function infraAdminIds(env) {
  // alerts go to the OWNER only (ADMIN_OWNER_ID) when it is set; otherwise to the admin list (ADMIN_TELEGRAM_IDS), as before
  const owner = String(env.ADMIN_OWNER_ID || "").trim();
  if (/^-?\d{1,20}$/.test(owner)) return [owner];
  return [...new Set(String(env.ADMIN_TELEGRAM_IDS || env.ADMIN_TG_IDS || "").split(",").map((x) => x.trim()).filter((x) => /^-?\d{1,20}$/.test(x)))];
}
function infraIsWatchdogMinute(scheduledTime) {
  if (!Number.isFinite(Number(scheduledTime)) || !scheduledTime) return false; // Cloudflare always passes it
  const min = Math.floor(Number(scheduledTime) / 60_000);
  return min % INFRA_WATCHDOG_EVERY_MIN === INFRA_WATCHDOG_SLOT;
}
// Pure: previous state + current problems → what to send and the next state.
function infraAlertPlan(prev, problems, now = Date.now()) {
  const before = (prev && prev.problems) || {};
  const next = {};
  const alert = [];
  const recovered = [];
  for (const [k, detail] of Object.entries(problems)) {
    const p = before[k];
    if (!p) {
      next[k] = { since: now, last_alert: now, detail };
      alert.push(k);
    } else if (now - (p.last_alert || 0) >= INFRA_ALERT_EVERY_MS) {
      next[k] = { ...p, last_alert: now, detail };
      alert.push(k);
    } else next[k] = { ...p, detail };
  }
  for (const [k, p] of Object.entries(before)) if (!(k in problems)) recovered.push({ k, since: p.since });
  return { alert, recovered, state: { problems: next, last_run: now } };
}
function infraFaTime(ms) {
  const m = Math.max(1, Math.round(ms / 60_000));
  const fa = (n) => String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
  return m < 60 ? `${fa(m)} دقیقه` : `${fa(Math.floor(m / 60))} ساعت${m % 60 ? ` و ${fa(m % 60)} دقیقه` : ""}`;
}
function infraAlertText(plan, problems, now = Date.now()) {
  const parts = [];
  if (plan.alert.length) {
    parts.push(
      "🚨 هشدار پایش کاسپیر\n\n" +
        plan.alert
          .map((k) => {
            const s = plan.state.problems[k];
            const age = now - s.since > 60_000 ? ` (از ${infraFaTime(now - s.since)} پیش)` : "";
            return `• ${INFRA_PROBLEM_TEXT[k.split(":")[0]] || k}${age}${problems[k] ? `\n  ${String(problems[k]).slice(0, 140)}` : ""}`;
          })
          .join("\n")
    );
  }
  if (plan.recovered.length) {
    parts.push("✅ برطرف شد\n\n" + plan.recovered.map((r) => `• ${INFRA_PROBLEM_TEXT[r.k.split(":")[0]] || r.k} (بعد از ${infraFaTime(now - (r.since || now))})`).join("\n"));
  }
  return parts.join("\n\n");
}

// io: { kvGet, kvSet, tg(method, payload), checks: { ai(), webhook(), payments(), platform() }, usage() }
// each check resolves to null (healthy) or a short detail string (problem); a throw counts as a problem.
// the waits (ms) before look 1, 2 and 3; configuration problems (no key, wrong price) do not heal by waiting, so they are judged on the first look
const INFRA_CONFIRM_WAITS = [0, 2000, 5000];
const INFRA_DETERMINISTIC = new Set(["ai_config", "payments"]);
async function infraConfirm(fn, sleep) {
  let last = null, thrown = null, looks = 0;
  for (let i = 0; i < INFRA_CONFIRM_WAITS.length; i++) {
    if (INFRA_CONFIRM_WAITS[i]) await sleep(INFRA_CONFIRM_WAITS[i]);
    looks++;
    thrown = null;
    try {
      last = await fn();
    } catch (e) {
      thrown = String(e?.message || "خطا").slice(0, 120);
      last = null;
    }
    if (!thrown && !last) return { ok: true, looks, flaky: i > 0 };
    if (!thrown && last && typeof last === "object" && Object.keys(last).length && Object.keys(last).every((x) => INFRA_DETERMINISTIC.has(x))) break;
  }
  return { ok: false, last, thrown, looks };
}
async function infraWatchdog(env, io, now = Date.now()) {
  const problems = {};
  let prev = null;
  let dbOk = true;
  try {
    prev = infraParse(await io.kvGet("infra_watchdog"));
  } catch {
    dbOk = false;
    problems.db = "خواندن از پایگاه داده ناموفق بود";
    prev = infraWatchdogMem;
  }
  const flaky = [];
  const sleep = typeof io.sleep === "function" ? io.sleep : (ms) => new Promise((res) => setTimeout(res, ms));
  const runs = Object.entries(io.checks || {}).map(async ([k, fn]) => {
    // nothing is reported on ONE failed look: a failing check is re-run (3 looks in all, with a short wait between) and only a problem that
    // is still there on every look is real. A timeout / 5xx / network blip that heals on the next look is only noted (flaky), never alerted.
    const c = await infraConfirm(fn, sleep);
    if (c.ok) { if (c.flaky) flaky.push(k); return; }
    if (c.thrown) problems[k] = c.thrown;
    else if (c.last && typeof c.last === "object") Object.assign(problems, c.last);
    else if (c.last) problems[k] = String(c.last);
  });
  await Promise.all(runs);
  if (io.usage) {
    try {
      const q = infraQuotaState(await io.usage(), infraLimits(env));
      for (const k of q.warn) problems[`quota_${k}`] = `${Math.round((q.ratio[k] || 0) * 100)}٪ مصرف شده`;
    } catch {}
  }
  const plan = infraAlertPlan(prev, problems, now);
  const text = infraAlertText(plan, problems, now);
  const admins = infraAdminIds(env);
  let sent = 0;
  if (text && admins.length) {
    for (const id of admins.slice(0, 10)) {
      const r = await io.tg("sendMessage", { chat_id: id, text, disable_web_page_preview: true }).catch(() => ({ ok: false }));
      if (r && r.ok) sent++;
    }
  }
  // an alert that reached nobody is tried again next run (unless there are no admins at all: then the dedup state is kept)
  if (text && admins.length && !sent) for (const k of plan.alert) if (plan.state.problems[k]) plan.state.problems[k].last_alert = 0;
  // uptime record: per Tehran-less UTC day, how many watchdog rounds ran and how many found nothing wrong (14 days kept)
  plan.state.uptime = infraUptimeNote(prev && prev.uptime, !Object.keys(problems).length, now);
  infraWatchdogMem = plan.state;
  if (dbOk) await io.kvSet("infra_watchdog", JSON.stringify(plan.state)).catch(() => {});
  return { ok: !Object.keys(problems).length, problems: Object.keys(problems), flaky, alerted: plan.alert, recovered: plan.recovered.map((r) => r.k), sent };
}
let infraWatchdogMem = null;
function infraUptimeNote(prev, ok, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const u = prev && typeof prev === "object" ? { ...prev } : {};
  const d = u[day] && typeof u[day] === "object" ? { ...u[day] } : { runs: 0, ok: 0 };
  d.runs = (Number(d.runs) || 0) + 1;
  d.ok = (Number(d.ok) || 0) + (ok ? 1 : 0);
  u[day] = d;
  for (const k of Object.keys(u).sort().slice(0, -14)) delete u[k];
  return u;
}
function infraUptimeSummary(u) {
  const days = Object.keys(u || {}).sort();
  let runs = 0, ok = 0;
  for (const k of days) { runs += Number(u[k].runs) || 0; ok += Number(u[k].ok) || 0; }
  return { days: days.length, rounds: runs, healthy_pct: runs ? Math.round((ok / runs) * 1000) / 10 : null };
}

// ------------------------------------------------------------------ engineer-only access
function infraEngineerOk(request, env) {
  const tok = String(env.ENGINEER_TOKEN || "");
  if (tok.length < 24) return false;
  const h = request.headers.get("x-caspier-engineer") || "";
  return constantTimeEqual(h, tok);
}

// ======================================================================== wiring into this bot
function infraBotIo(env) {
  return {
    rpc: (fn, p) => lrpc(env, fn, p),
    kvGet: (k) => kvGet(env, k),
    kvSet: (k, v) => kvSet(env, k, v),
  };
}
function infraAfter(env, ctx) {
  if (!infraFlushDue() || !env.SUPABASE_URL) return;
  const p = infraFlush(infraBotIo(env)).catch(() => null);
  try {
    ctx?.waitUntil?.(p);
  } catch {}
}
async function infraGuard(env) {
  if (!env.SUPABASE_URL) return infraQuotaState(null, infraLimits(env));
  const u = await infraUsage(infraBotIo(env)).catch(() => null);
  return infraQuotaState(u, infraLimits(env), infraMeter.pending);
}

async function infraTelegramSend(env, method, payload) {
  const first = await tgRaw(env, method, payload, 9500);
  if (first.ok) return first;
  return infraTgRecover(env, method, payload, first, {
    sleep,
    tg: (m, p) => tgRaw(env, m, p, 9500),
    park: env.DISPATCHER
      ? async (m, p, notBefore) => {
          return dispatcherEnqueue(env, [{ chat: String(p.chat_id), priority: 1, kind: m === "sendPhoto" ? "telegram_photo" : "telegram_message", payload: p, not_before: notBefore }]);
        }
      : null,
  });
}

async function infraPlatformUrl(env, primary) {
  let alt = String(env.PLATFORM_ALT_URLS || "");
  if (!env.__INFRA_NO_KV_ALT__) {
    if (infraAltKv.at && Date.now() - infraAltKv.at < 300_000) alt += "," + infraAltKv.v;
    else if (env.SUPABASE_URL) {
      const v = await kvGet(env, "platform_alt_urls").catch(() => null);
      infraAltKv = { at: Date.now(), v: String(v || "") };
      alt += "," + infraAltKv.v;
    }
  }
  const urls = infraUrlList(primary, alt);
  if (urls.length <= 1) return urls[0] || "";
  return infraPickHost(urls, infraProbeHost);
}
let infraAltKv = { at: 0, v: "" };

// the watchdog's checks, built from this bot's own functions
function infraBotChecks(env) {
  return {
    ai: async () => {
      const key = String(env.GEMINI_API_KEY || env.AI_API_KEY || "").trim();
      if (key.length < 10) return { ai_config: "GEMINI_API_KEY" };
      const sig = fetchTimeoutSignal(20_000);
      const r = await geminiFetch(env, `https://${GEMINI_HOST}/v1beta/models/${encodeURIComponent(geminiTextModel(env))}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "ping" }] }], generationConfig: { maxOutputTokens: 16, temperature: 0, thinkingConfig: { thinkingBudget: 0 } } }),
        ...(sig ? { signal: sig } : {}),
      });
      if (r.ok) return null;
      const info = geminiErrorInfo(r.status, await r.text().catch(() => ""));
      return `HTTP ${info.http}${info.status ? ` ${info.status}` : ""}`;
    },
    webhook: async () => {
      if (await webhookLocked(env).catch(() => false)) return null; // poll mode on purpose
      const info = await tgRaw(env, "getWebhookInfo", {}, 6000);
      if (!info.ok) return `getWebhookInfo ${info.code}`;
      const w = info.result || {};
      const base = await publicUrl(env).catch(() => "");
      if (!w.url) return "وب‌هوک تنظیم نشده";
      if (base && w.url !== `${base}/`) return "نشانی وب‌هوک با ورکر یکی نیست";
      const recentErr = w.last_error_date && Date.now() / 1000 - Number(w.last_error_date) < 15 * 60;
      if (recentErr && Number(w.pending_update_count || 0) > 20) return `${w.pending_update_count} پیام در صف تلگرام · ${String(w.last_error_message || "").slice(0, 60)}`;
      if (Number(w.pending_update_count || 0) > 200) return `${w.pending_update_count} پیام در صف تلگرام`;
      return null;
    },
    payments: async () => {
      if (!env.TELEGRAM_BOT_TOKEN) return { payments: "TELEGRAM_BOT_TOKEN" };
      const price = Number(env.PREMIUM_STARS ?? 50);
      if (env.PREMIUM_STARS !== undefined && !(Number.isInteger(price) && price >= 1 && price <= 10000)) return { payments: "PREMIUM_STARS" };
      const rows = (await dbRequest(env, "casper_kv?key=like.stars_pending:*&select=key,updated_at&limit=20", { method: "GET" }).catch(() => [])) || [];
      const stale = rows.filter((r) => !r.updated_at || Date.now() - Date.parse(r.updated_at) > 30 * 60_000);
      return stale.length ? { payments_pending: `${stale.length} پرداخت` } : null;
    },
    platform: async () => {
      const base = await platformUrl(env).catch(() => "");
      if (!base) return null;
      const sig = fetchTimeoutSignal(8000);
      const r = await fetch(`${base}/api/health`, { method: "GET", ...(sig ? { signal: sig } : {}) });
      const j = await r.json().catch(() => null);
      if (r.ok && j && j.ok) return null;
      let target = "/api/health";
      try { const u = new URL(`${base}/api/health`); target = `${u.host}${u.pathname}`; } catch {}
      return `HTTP ${r.status} · ${target}`;
    },
  };
}
async function infraRunWatchdog(env) {
  if (!env.SUPABASE_URL || !env.TELEGRAM_BOT_TOKEN) return { skipped: true };
  return infraWatchdog(env, {
    kvGet: (k) => kvGet(env, k),
    kvSet: (k, v) => kvSet(env, k, v),
    tg: (m, p) => tgRaw(env, m, p, 8000),
    checks: infraBotChecks(env),
    usage: () => infraUsage(infraBotIo(env)),
  });
}

// /health: the public answer as before; with the engineer header also usage, quotas and the watchdog's last state.
async function infraHealth(request, env, base) {
  const res = await base(env);
  if (!infraEngineerOk(request, env)) return res;
  let j = null;
  try {
    j = await res.clone().json();
  } catch {
    return res;
  }
  const q = await infraGuard(env).catch(() => null);
  const wd = env.SUPABASE_URL ? infraParse(await kvGet(env, "infra_watchdog").catch(() => null)) : null;
  j.infra = {
    day: infraDay(),
    default_text_model: geminiTextModel(env),
    quota: q,
    isolate_pending: infraMeter.pending,
    watchdog: wd ? { last_run: wd.last_run ? new Date(wd.last_run).toISOString() : null, problems: Object.keys(wd.problems || {}), uptime: infraUptimeSummary(wd.uptime) } : null,
    admins_for_alerts: infraAdminIds(env).length,
    platform_hosts: infraUrlList(env.PLATFORM_URL, env.PLATFORM_ALT_URLS).length,
  };
  return J(j, res.status);
}

// POST /ops/requeue-dead (engineer header): messages the dispatcher gave up on go back into the queue.
async function infraRequeueDead(request, env) {
  if (request.method !== "POST" || !infraEngineerOk(request, env)) return J({ error: "not_found" }, 404);
  if (!env.DISPATCHER) return J({ ok: true, requeued: 0 });
  const r = await dispatcherStub(env).fetch("https://dispatcher.internal/requeue-dead", { method: "POST" });
  return J(await r.json().catch(() => ({ ok: false })), r.ok ? 200 : 502);
}
