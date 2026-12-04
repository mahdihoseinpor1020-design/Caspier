/* ------------------------------------------------------------ infrastructure & stability (platform side)
   • usage meter + quota guard (same metrics table as the bot: app.req / app.db / app.ai), batched flush
   • AI answer cache key — EXACTLY the bot's algorithm (cloudflare_workers/_work/infra.js), so both share ai_cache
   • client error reports: POST /api/client-error (deduplicated, scrubbed of anything personal), counted for admin stats
   • engineer-only details on /api/health (header x-caspier-engineer: ENGINEER_TOKEN)
   Everything works BEFORE cloudflare_workers/RUN_THIS_INFRA_IN_SUPABASE.sql is run (fallbacks, nothing breaks). */
const INFRA_TZ = 12600000;
const infraDayP = (now = Date.now()) => new Date(now + INFRA_TZ).toISOString().slice(0, 10);
const infraIntP = (v, d, lo, hi) => { const x = parseInt(v, 10); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
function infraLimitsP(env) {
  return {
    requests: infraIntP(env.INFRA_REQUESTS_DAILY, 100000, 100, 1e8), ai: infraIntP(env.INFRA_AI_DAILY, 1500, 10, 1e7),
    dbBytes: infraIntP(env.INFRA_DB_BYTES, 500 * 1024 * 1024, 1e6, 1e12),
    warn: infraIntP(env.INFRA_WARN_PCT, 80, 10, 99) / 100, degrade: infraIntP(env.INFRA_DEGRADE_PCT, 95, 20, 100) / 100,
  };
}
const INFRA_FA = {
  ai_busy: 'کاسپیر امروز حسابی پرکار بوده 😅 دستیار هوشمند تا فردا یه استراحت کوتاه می‌کنه. تمرین، آزمون و پیشرفتت مثل همیشه کار می‌کنن؛ فردا دوباره بپرس!',
};

/* ---- usage meter (per isolate, flushed every 500 counts or 10 minutes) ---- */
let infraMeterP = { day: '', pending: {}, n: 0, at: Date.now(), flushing: null };
function infraCountP(metric, n = 1) {
  const day = infraDayP();
  if (infraMeterP.day !== day) infraMeterP = { day, pending: {}, n: 0, at: Date.now(), flushing: null };
  infraMeterP.pending[metric] = (infraMeterP.pending[metric] || 0) + n; infraMeterP.n += n;
}
const infraFlushDueP = (now = Date.now()) => infraMeterP.n >= 500 || (infraMeterP.n > 0 && now - infraMeterP.at >= 600000);
const infraMissingP = (e) => !!(e && /_(404|400)$/.test(String(e.message || '')));
/* io: { rpc(fn, p) } — see infraIoP */
async function infraFlushP(io, force = false) {
  if (!force && !infraFlushDueP()) return { flushed: false };
  if (infraMeterP.flushing) return infraMeterP.flushing;
  const day = infraMeterP.day || infraDayP(), add = infraMeterP.pending;
  infraMeterP.pending = {}; infraMeterP.n = 0; infraMeterP.at = Date.now();
  if (!Object.keys(add).length) return { flushed: false };
  const requeue = () => { if (infraMeterP.day !== day) return; for (const [k, v] of Object.entries(add)) { infraMeterP.pending[k] = (infraMeterP.pending[k] || 0) + v; infraMeterP.n += v; } };
  infraMeterP.flushing = (async () => {
    try { await io.rpc('infra_usage_add', { day, add }); return { flushed: true, via: 'rpc' }; }
    catch (e) { if (!infraMissingP(e)) requeue(); return { flushed: false }; }   /* before the infra SQL is run the platform's own counts are not kept (the bot's are) */
  })().finally(() => { infraMeterP.flushing = null; });
  return infraMeterP.flushing;
}
let infraUsageCacheP = { at: 0, day: '', v: null };
async function infraUsageP(io, now = Date.now()) {
  const day = infraDayP(now);
  if (infraUsageCacheP.v && infraUsageCacheP.day === day && now - infraUsageCacheP.at < 60000) return infraUsageCacheP.v;
  let v = null;
  try { const r = await io.rpc('infra_usage_get', { day }); if (r && typeof r === 'object') v = { source: 'rpc', metrics: r.metrics || {}, db_bytes: Number.isFinite(Number(r.db_bytes)) ? Number(r.db_bytes) : null, client_errors_today: r.client_errors_today ?? null }; }
  catch (e) { if (!infraMissingP(e)) v = infraUsageCacheP.v; }
  if (!v) v = infraUsageCacheP.v || { source: 'none', metrics: {}, db_bytes: null };
  infraUsageCacheP = { at: now, day, v };
  return v;
}
function infraQuotaP(usage, L, pending = {}) {
  const m = { ...((usage && usage.metrics) || {}) };
  for (const [k, v] of Object.entries(pending || {})) m[k] = (Number(m[k]) || 0) + v;
  const sum = (re) => Object.entries(m).reduce((n, [k, v]) => (re.test(k) ? n + (Number(v) || 0) : n), 0);
  const requests = sum(/\.req$/), ai = sum(/\.ai$/), dbBytes = usage && usage.db_bytes !== undefined ? usage.db_bytes : null;
  const ratio = { requests: requests / L.requests, ai: ai / L.ai, db: dbBytes === null ? null : dbBytes / L.dbBytes };
  const over = (r, t) => r !== null && r >= t;
  return {
    used: { requests, ai, db_bytes: dbBytes, subrequests: sum(/\.(tg|db|ai|sub)$/) }, limits: { requests: L.requests, ai: L.ai, db_bytes: L.dbBytes }, ratio,
    warn: Object.keys(ratio).filter((k) => over(ratio[k], L.warn)),
    degrade: { ai: over(ratio.ai, L.degrade) || over(ratio.requests, L.degrade), writes: over(ratio.db, L.degrade - 0.05), requests: over(ratio.requests, L.degrade) },
  };
}
/* the database the platform already talks to (RPC only) */
function infraIoP(env, fetchImpl) {
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, ''), key = String(env.SUPABASE_SECRET_KEY || '');
  const headers = () => { const h = { 'content-type': 'application/json', apikey: key }; if (key.startsWith('eyJ')) h.authorization = 'Bearer ' + key; return h; };
  const call = async (path, init) => {
    const t = timeout(6000);
    try { const r = await fetchImpl(base + '/rest/v1/' + path, { ...init, headers: { ...headers(), ...(init.headers || {}) }, signal: t.signal }); if (!r.ok) throw new DbError(path.split('?')[0].replace(/\W/g, '_'), r.status); const txt = await r.text(); return txt ? JSON.parse(txt) : null; }
    finally { t.done(); }
  };
  return { rpc: (fn, p) => call('rpc/' + fn, { method: 'POST', body: JSON.stringify({ p: p || {} }) }) };
}

/* ---- AI answer cache key: the SAME normalisation, scope and eligibility as the bot (cloudflare_workers/_work/infra.js) ---- */
function aiqNormP(raw) {
  return String(raw || '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[ۀة]/g, 'ه').replace(/[أإآ]/g, 'ا').replace(/ؤ/g, 'و')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[\u200c\u200d\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .toLowerCase().replace(/[.,!?؟،؛;:«»"'()\[\]{}…\-_*`~]+/g, ' ').replace(/\s+/g, ' ').trim();
}
const AIQ_SUBJECTS_P = [['biology', /زیست/], ['chemistry', /شیمی/], ['physics', /فیزیک/], ['math', /ریاضی|حسابان|هندسه|آمار و احتمال/]];
const AIQ_GRADES_P = [['12', /دوازدهم|پایه 12\b/], ['11', /یازدهم|پایه 11\b/], ['10', /دهم|پایه 10\b/]];
function aiqScopeP(norm, hint = {}) {
  const s = (AIQ_SUBJECTS_P.find(([, re]) => re.test(norm)) || [])[0] || (/^(biology|chemistry|physics|math)$/.test(hint.subject || '') ? hint.subject : 'any');
  const g = (AIQ_GRADES_P.find(([, re]) => re.test(norm)) || [])[0] || (/^(10|11|12)$/.test(String(hint.grade || '')) ? String(hint.grade) : 'any');
  return s + '/' + g;
}
const AIQ_PERSONAL_P = /(^| )(من|منو|مرا|برام|برای من|بهم|خودم|خودمو|م رو|اسمم|شمارم|شماره من|پرونده|وضعیت|برنامه ام|برنامه م|پیشرفتم|نمرم|نمره ام|درصدم|رتبم|رتبه ام|کارنامه|اشتراک|پرمیوم|پرداخت|پول|حساب|ادمین|تو کی هستی|کی ساختت|چه مدلی)( |$)/;
const AIQ_FOLLOWUP_P = /^(بیشتر|ادامه|یعنی چی|مثال بزن|دوباره|خلاصه کن|ساده تر|بازم|اینو|این رو|اونو|همین)( |$)/;
function aiqEligibleP(raw) {
  if (/https?:|www\.|t\.me\/|@\w/i.test(String(raw || ''))) return null;
  const n = aiqNormP(raw);
  if (n.length < 12 || n.length > 400) return null;
  if (/\d{5,}/.test(n) || AIQ_PERSONAL_P.test(n) || AIQ_FOLLOWUP_P.test(n) || n.split(' ').length < 3) return null;
  return n;
}
async function aiqKeyP(norm, hint = {}) { return 'q1:' + (await sha256Hex('aiq|v1|' + aiqScopeP(norm, hint) + '|' + norm)); }

/* ---- client error reports ---- */
/* nothing personal survives: no query strings / fragments, no e-mail, no long digit runs (phones, ids), no tokens */
function infraScrubP(s, max) {
  return String(s || '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '[email]')
    .replace(/(https?:\/\/[^\s?#'"]*)[?#][^\s'"]*/g, '$1')
    .replace(/(blob:)?https?:\/\/[^\s/'"]+/g, '')
    .replace(/[A-Za-z0-9_-]{24,}/g, '[x]')
    .replace(/[+]?\d[\d\s-]{4,}\d/g, '#')
    .replace(/[۰-۹٠-٩]{4,}/g, '#')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}
function infraClientErrorP(body) {
  const kind = ['error', 'unhandledrejection', 'csp', 'resource'].includes(body && body.kind) ? body.kind : 'error';
  const message = infraScrubP(body && body.message, 200) || '(بدون پیام)';
  const source = infraScrubP(String((body && body.source) || '').replace(/[?#].*$/, '').split('/').pop(), 80);
  const line = infraIntP(body && body.line, 0, 0, 10000000), col = infraIntP(body && body.col, 0, 0, 100000);
  const build = String((body && body.build) || '').replace(/[^\w.-]/g, '').slice(0, 24);
  return { kind, message, source, line, col, build };
}
const infraErrSeenP = new Map();   /* fp → last log time (per isolate): one log line per kind every 10 minutes */

function infraEngineerOkP(request, env) {
  const tok = String(env.ENGINEER_TOKEN || '');
  return tok.length >= 24 && safeEqual(request.headers.get('x-caspier-engineer') || '', tok);
}
