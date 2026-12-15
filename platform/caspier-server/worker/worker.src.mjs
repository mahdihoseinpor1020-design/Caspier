/* ============================================================================
   Edge worker — Cloudflare Pages "advanced mode" (_worker.js). ONE file, ZERO dependencies.
   Same origin as the site, so the session cookie is HttpOnly + Secure + SameSite=Lax and there is no CORS at all.

   Routes (everything else falls through to the static site):
     GET  /api/health                     GET  /api/config
     POST /api/auth/otp/request           POST /api/auth/otp/verify
     GET  /api/me                         POST /api/auth/logout        POST /api/auth/logout-all
     GET  /api/sessions                   DELETE /api/sessions/{id}
     POST /api/account/phone/request      POST /api/account/phone/verify     POST /api/account/delete
     GET  /api/sync                       PUT  /api/sync
     POST /api/ai/chat
     POST /api/auth/tg/start  /poll  /webapp      sign in through the Telegram bot (number matching) or the Telegram Mini App
     GET  /api/panel          PUT /api/panel      the student's panel (what the bot reads and edits)
     POST /api/telegram/webhook                    Telegram -> bot (secret header checked)
     GET  /setup              POST /api/telegram/setup     one-time bot setup page (needs SETUP_TOKEN)
     GET  /api/learn/state|home|progress|mistakes|exams|exam/{id}   POST /api/learn/question|answer|coach|exam/start|exam/submit|correct-mistake|profile/*
                                                   the real learning core (parts/57-learn.mjs): session + live access on every call
     GET|POST /api/learn/ui                        the graphics memory (parts/63-ui.mjs): «خودکار/سبک» + each device's settled tier
     POST /api/learn/topup                         scheduled bank top-up (HMAC of APP_SECRET, no session)
     GET  /api/learn/analytics|strategy|adaptive/plan|mock/plan|final/books|weekly   POST /api/learn/mock/start|mock/submit|final/start|final/submit|weekly
                                                   exams & analytics (parts/64-exams.mjs): mock Konkur, school finals, adaptive practice, dashboard
     GET  /api/learn/curriculum|search|blueprint   POST /api/learn/report   GET|POST /api/learn/admin/reports|report-resolve
                                                   the textbook map, grounded search, error reports + admin queue (parts/57-curriculum.mjs)
     GET  /api/profile   POST /api/profile/onboarding|update|memory|memory/update|memory/delete|memory/clear|erase   GET /api/profile/admin/nightly
                                                   «پروندهٔ من»: grade/stream onboarding, the student's file and memory (parts/58-profile.mjs)
     GET  /api/maintenance    POST /api/ops/maintenance   maintenance mode status / signed toggle (parts/58-maintenance.mjs)

   Secrets (Pages -> Settings -> Variables and Secrets), NAMES only here:
     SUPABASE_URL  SUPABASE_SECRET_KEY  APP_SECRET            (required for login / sync / quotas)
     SMS_PROVIDER (mock|kavenegar)  KAVENEGAR_API_KEY  KAVENEGAR_TEMPLATE
     AI_PROVIDER (gemini|openai|mock)  AI_API_KEY | GEMINI_API_KEY  AI_MODEL  AI_BASE_URL
     TELEGRAM_BOT_TOKEN  TELEGRAM_BOT_USERNAME  ADMIN_TG_IDS (comma separated numeric Telegram ids)  ACCESS_MODE (open|waitlist|closed)  SETUP_TOKEN (temporary)
     optional tuning: OTP_LENGTH OTP_TTL OTP_COOLDOWN SMS_GLOBAL_DAILY AI_ANON_DAILY AI_USER_DAILY AI_GLOBAL_DAILY
                      SESSION_IDLE_DAYS SESSION_ABS_DAYS ALLOWED_ORIGINS ALLOW_TEST_PHONES TEST_PHONES
   Nothing in this file logs a phone number, an OTP, a token or a key.
   ============================================================================ */

const VERSION = '1.0.0';
const PERSONA = __PERSONA__;
const COOKIE = '__Host-sid';

/* ------------------------------------------------------------------ helpers */
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uDec = (s) => { const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4); return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0)); };
async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
async function hmacB64u(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg))));
}
async function sha256Hex(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
const randomToken = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
/* uniform random digits (rejection sampling: no modulo bias) */
function randomDigits(n) {
  let out = '';
  const limit = Math.floor(0xffffffff / 10) * 10;
  while (out.length < n) {
    const v = crypto.getRandomValues(new Uint32Array(1))[0];
    if (v >= limit) continue;
    out += String(v % 10);
  }
  return out;
}
function safeEqual(a, b) {                                   /* constant-time string compare */
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
const int = (v, def, min, max) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cfg(env) {
  return {
    otpLength: int(env.OTP_LENGTH, 6, 4, 8), otpTtl: int(env.OTP_TTL, 180, 60, 600), cooldown: int(env.OTP_COOLDOWN, 60, 30, 600),
    otpMaxAttempts: 5, otpPerWindow: int(env.OTP_PER_WINDOW, 3, 1, 10), otpWindow: 900, otpDaily: int(env.OTP_DAILY, 10, 3, 50),
    smsGlobalDaily: int(env.SMS_GLOBAL_DAILY, 500, 10, 100000),
    idle: int(env.SESSION_IDLE_DAYS, 14, 1, 60) * 86400, abs: int(env.SESSION_ABS_DAYS, 60, 1, 365) * 86400,
    aiAnon: env.AI_ANON_DAILY === undefined || env.AI_ANON_DAILY === '' ? null : int(env.AI_ANON_DAILY, 0, 0, 1000), aiUser: int(env.AI_USER_DAILY, 20, 0, 5000), aiGlobal: int(env.AI_GLOBAL_DAILY, 1200, 1, 1000000),
    /* free-tier friendly defaults (Gemini free tier is a few hundred requests a day per project); premium gets more */
    aiPremium: int(env.AI_PREMIUM_DAILY, 80, 0, 5000), voiceUser: int(env.AI_VOICE_DAILY, 15, 0, 500), voicePremium: int(env.AI_VOICE_PREMIUM_DAILY, 60, 0, 500),   /* live voice needs room for a real conversation */
    ttsDaily: int(env.AI_TTS_DAILY, 15, 0, 500), ttsPremium: int(env.AI_TTS_PREMIUM_DAILY, 60, 0, 500),
  };
}

/* -------------------------------------------------------------- Iranian phone */
const MAP = {};
'۰۱۲۳۴۵۶۷۸۹'.split('').forEach((c, i) => { MAP[c] = String(i); });
'٠١٢٣٤٥٦٧٨٩'.split('').forEach((c, i) => { MAP[c] = String(i); });
/* Accepts 09123456789 · 9123456789 · +989123456789 · 989123456789 · 00989123456789, Persian/Arabic digits, spaces, dashes,
   dots, parentheses and invisible bidi marks. Canonical form: +98XXXXXXXXXX. Operator ranges are NOT enforced beyond the
   first two digits because allocations change; control of the number is proven by the OTP, not by its prefix. */
function normalizePhone(input) {
  if (typeof input !== 'string' || input.length > 40) return { ok: false };
  let s = input.replace(/[​-‏‪-‮⁦-⁩﻿]/g, '').replace(/[\s\-().]/g, '');
  s = s.replace(/[۰-۹٠-٩]/g, (c) => MAP[c]);
  let plus = false;
  if (s[0] === '+') { plus = true; s = s.slice(1); }
  if (!/^\d+$/.test(s)) return { ok: false };
  let nat;
  /* people often type "+98 0912…" (country code AND the trunk zero): accept it */
  if (s.startsWith('0098') && (s.length === 14 || (s.length === 15 && s[4] === '0'))) nat = s.slice(s.length === 15 ? 5 : 4);
  else if (s.startsWith('98') && (s.length === 12 || (s.length === 13 && s[2] === '0'))) nat = s.slice(s.length === 13 ? 3 : 2);
  else if (!plus && s.startsWith('0') && s.length === 11) nat = s.slice(1);
  else if (!plus && s.length === 10) nat = s;
  else return { ok: false };
  if (!/^9[0-4]\d{8}$|^99\d{8}$/.test(nat)) return { ok: false };
  const local = '0' + nat;
  return { ok: true, e164: '+98' + nat, local, mask: local.slice(0, 4) + '***' + local.slice(-4) };
}

/* -------------------------------------------------------------- SMS providers */
/* Provider-independent: { name, missing(env) -> [names], send({env, fetchImpl, local, code}) -> {ok, id?, error?} }.
   To add a provider, add one object here and set SMS_PROVIDER — auth code does not change. */
const SMS = {
  /* black hole: for staging. It does NOT reveal the code anywhere. Log in with ALLOW_TEST_PHONES / TEST_PHONES instead. */
  mock: { name: 'mock', missing: () => [], async send() { return { ok: true, id: 'mock' }; } },
  /* Kavenegar "verify lookup" (pattern/template based OTP). The template with the token placeholder must exist in the
     Kavenegar panel. URL shape confirmed from third-party client code, NOT live-verified by the author. */
  kavenegar: {
    name: 'kavenegar',
    missing: (env) => ['KAVENEGAR_API_KEY', 'KAVENEGAR_TEMPLATE'].filter((k) => !env[k]),
    async send({ env, fetchImpl, local, code, signal }) {
      const url = 'https://api.kavenegar.com/v1/' + encodeURIComponent(env.KAVENEGAR_API_KEY) + '/verify/lookup.json?' +
        new URLSearchParams({ receptor: local, token: code, template: env.KAVENEGAR_TEMPLATE }).toString();
      try {
        const r = await fetchImpl(url, { method: 'GET', signal });
        const j = await r.json().catch(() => null);
        const st = j && j.return && j.return.status;
        if (r.ok && st === 200) return { ok: true, id: j.entries && j.entries[0] && String(j.entries[0].messageid || '') };
        return { ok: false, error: 'provider_' + (st || r.status) };       /* never include the URL: it holds the key */
      } catch (e) { return { ok: false, error: e && e.name === 'AbortError' ? 'provider_timeout' : 'provider_network' }; }
    },
  },
};

/* ------------------------------------------------------------------ AI providers */
const AI = {
  mock: { missing: () => [], model: () => 'mock', async chat({ messages }) { return { ok: true, text: 'پاسخ آزمایشی: ' + (messages[messages.length - 1].content || '').slice(0, 80) }; } },
  /* Google Gemini (generateContent). Free-tier availability and model names change: verify in Google AI Studio. */
  gemini: {
    missing: (env) => (env.GEMINI_API_KEY || env.AI_API_KEY ? [] : ['GEMINI_API_KEY']),
    model: (env) => textModel(env),
    async chat({ env, fetchImpl, system, messages, signal }) {
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(AI.gemini.model(env)) + ':generateContent';
      const r = await geminiFetch(env, fetchImpl, url, {
        method: 'POST', signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY || env.AI_API_KEY },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
          generationConfig: { maxOutputTokens: 1024, temperature: 0.4, thinkingConfig: { thinkingBudget: 0 } },   /* thinking would eat the cap → empty replies */
        }),
      });
      if (!r.ok) return { ok: false, error: await geminiError(r) };       /* quota | region | key | provider_<status> */
      const j = await r.json().catch(() => null);
      const t = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts &&
        j.candidates[0].content.parts.map((x) => x.text || '').join('');
      if (!t) console.log(JSON.stringify({ evt: 'gemini_error', error: 'empty', finish: String((j && j.candidates && j.candidates[0] && j.candidates[0].finishReason) || (j && j.promptFeedback && j.promptFeedback.blockReason) || '').slice(0, 40) }));
      return t ? { ok: true, text: t } : { ok: false, error: 'empty' };
    },
  },
  /* any OpenAI-compatible endpoint (GapGPT, OpenRouter, a self-hosted gateway …) */
  openai: {
    missing: (env) => ['AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL'].filter((k) => !env[k]),
    model: (env) => env.AI_MODEL,
    async chat({ env, fetchImpl, system, messages, signal }) {
      const r = await fetchImpl(String(env.AI_BASE_URL).replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST', signal,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.AI_API_KEY },
        body: JSON.stringify({ model: env.AI_MODEL, temperature: 0.4, max_tokens: 500, messages: [{ role: 'system', content: system }].concat(messages) }),
      });
      if (r.status === 429) return { ok: false, error: 'quota' };
      if (!r.ok) return { ok: false, error: 'provider_' + r.status };
      const j = await r.json().catch(() => null);
      const t = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      return t ? { ok: true, text: String(t) } : { ok: false, error: 'empty' };
    },
  },
};
function pickAi(env, table = AI) {
  const name = env.AI_PROVIDER || (env.GEMINI_API_KEY ? 'gemini' : env.AI_API_KEY ? 'openai' : '');
  const p = table[name];
  if (!p) return null;
  return { name, p, missing: p.missing(env) };
}

/* ------------------------------------------------------------- sanitising */
/* U+200C (ZWNJ, «نیم‌فاصله») and U+200D are part of normal Persian writing and must survive; only invisible direction/format marks are removed. */
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const cleanText = (s, max) => String(s == null ? '' : s).replace(CTRL, '').replace(/[<>]/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
/* defence in depth: whatever the client sent, anything that looks like an e-mail address or a phone number never reaches an AI provider */
const deid = (s) => s
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '«ایمیل»')
  .replace(/(?:\+|00)?[\d۰-۹٠-٩][\d۰-۹٠-٩ \-().]{7,}[\d۰-۹٠-٩]/g, (m) => {
    /* only what is really personal: an Iranian mobile number in any spelling, or a bare 10–16 digit run (national ID, card number).
       Decimals (3.14159265358979), dates (۱۴۰۵-۰۸-۲۳) and ordinary maths keep their digits — this is a study app. */
    const digits = m.replace(/[^\d۰-۹٠-٩]/g, '').replace(/[۰-۹٠-٩]/g, (c) => MAP[c]);
    if (normalizePhone(m).ok) return '«شماره»';
    if (!/[.()]/.test(m) && digits.length >= 10 && digits.length <= 16 && !/^\d{4}-\d{2}-\d{2}$/.test(m.trim())) return '«شماره»';
    return m;
  });

function deviceLabel(ua) {
  ua = String(ua || '');
  const b = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'مرورگر';
  const o = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return (b + (o ? ' · ' + o : '')).slice(0, 60);
}
function clientIp(request) {
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (ip.includes(':')) return ip.split(':').slice(0, 4).join(':');            /* IPv6 -> /64 */
  return ip || 'unknown';
}
function parseCookies(h) { const o = {}; String(h || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }); return o; }

const SEC = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()',   /* microphone: the voice question (same origin only) */ 'cross-origin-opener-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};
const json = (status, obj, extra) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SEC, ...(extra || {}) } });
class HttpError extends Error { constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; } }
class DbError extends Error { constructor(fn, status) { super('db_' + fn + '_' + status); } }
/* AI daily allowances reset at midnight in Iran (Asia/Tehran, fixed UTC+03:30), the same day the bot counts — not at UTC midnight.
   rate_hit buckets are epoch-aligned, so the Tehran day goes INTO the key and the window is one huge bucket (no reset inside a day).
   The bot builds the very same keys (ai:u:<uuid>:d<day>, ai:v:…, ai:all:d<day>), so both sides spend one shared allowance. */
const TEHRAN_DAY_WIN = 2147483647;
const TEHRAN_DAILY_KEY = /^(ai:|learn:gen:day$)/;
function tehranDayWindow(key, windowSeconds, nowMs = Date.now()) {
  if (windowSeconds !== 86400 || !TEHRAN_DAILY_KEY.test(key)) return null;
  const day = new Date(nowMs + 12600000).toISOString().slice(0, 10);
  const next = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + 1) - 12600000;   // next Tehran midnight, in UTC ms
  return { key: key + ':d' + day, window: TEHRAN_DAY_WIN, day, retryAfter: Math.max(1, Math.ceil((next - nowMs) / 1000)) };
}
let vfWarmAt = 0;                                          /* last egress warm-up of this isolate (/api/ai/voice-warm) */
const timeout = (ms) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); return { signal: c.signal, done: () => clearTimeout(t) }; };

//#include parts/10-texts.mjs
//#include parts/20-jalali.mjs
//#include parts/30-telegram.mjs
//#include parts/40-panel.mjs
//#include parts/45-brain.mjs
//#include parts/47-broadcast.mjs
//#include parts/50-bot.mjs
//#include parts/55-caspier.mjs
//#include parts/56-egress.mjs
//#include parts/56-voice-fast.mjs
//#include parts/56-voice-live.mjs
//#include parts/57-bank-pro.mjs
//#include parts/57-learn.mjs
//#include parts/57-authorized-import.mjs
//#include parts/57-academic-engine.mjs
//#include parts/57-curriculum.mjs
//#include parts/58-learner-model.mjs
//#include parts/58-maintenance.mjs
//#include parts/58-profile.mjs
//#include parts/59-infra.mjs
//#include parts/59-priority-infra.mjs
//#include parts/60-setup.mjs
//#include parts/61-guard.mjs
//#include parts/62-legal-text.mjs
//#include parts/62-privacy.mjs
//#include ../../../cloudflare_workers/_work/tutor_core.js
//#include parts/63-tutor.mjs
//#include parts/63-ui.mjs
//#include parts/64-chats.mjs
//#include parts/63-sched.mjs
//#include parts/64-exams-data.mjs
//#include parts/64-exams.mjs
//#include parts/66-rank.mjs
//#include parts/65-agent.mjs
//#include ../../../cloudflare_workers/_work/wellbeing_core.js
//#include ../../../cloudflare_workers/_work/planner_plus.js
//#include ../../../cloudflare_workers/_work/planner_core.js
//#include parts/66-planner.mjs

/* =================================================================== the app */
function createApp(deps = {}) {
  const fetchImpl = deps.fetch || ((...a) => fetch(...a));
  const providers = { ...SMS, ...(deps.sms || {}) };
  const aiProviders = guardProviders({ ...AI, ...(deps.ai || {}) });   /* every text AI call passes the prompt-injection guard (parts/61-guard.mjs) */
  const log = deps.log || ((evt, f) => { try { console.log(JSON.stringify({ evt, ...f })); } catch (e) { /* ignore */ } });

  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const aiSched = deps.aiSched || createAiSched();                    /* fair AI queue: interactive first, per-student caps (parts/63-sched.mjs) */

  /* AI-only bootstrap mode: before Supabase is connected, the AI proxy still works with per-isolate (weak, non-persistent) counters
     and a small cache. Login, sync and every other route need the real database. */
  const mem = { counters: new Map(), cache: new Map() };
  function makeMemDb() {
    const trim = (m) => { while (m.size > 4000) m.delete(m.keys().next().value); };
    return {
      async rpc(name, p) {
        const now = Date.now();
        if (name === 'rate_hit') {
          const win = p.window_seconds * 1000, b = Math.floor(now / win), k = p.key + '|' + b;
          const n = (mem.counters.get(k) || 0) + 1; mem.counters.set(k, n); trim(mem.counters);
          return { allowed: n <= p.limit, count: n, limit: p.limit, retry_after: Math.ceil(((b + 1) * win - now) / 1000) };
        }
        if (name === 'ai_cache_get') { const h = mem.cache.get(p.key); return h && now - h.t < p.ttl_seconds * 1000 ? { answer: h.answer, provider: h.provider } : null; }
        if (name === 'ai_cache_put') { mem.cache.set(p.key, { answer: p.answer, provider: p.provider, t: now }); trim(mem.cache); return { ok: true }; }
        if (name === 'session_get') return null;
        if (name === 'audit') return { ok: true };
        throw new HttpError(503, 'not_configured');
      },
    };
  }
  const dbConfigured = (env) => !!(env.SUPABASE_URL && env.SUPABASE_SECRET_KEY);

  /* ----- live settings: changed from the admin bot, cached ~15 s per isolate, env var as the fallback ----- */
  const MODES = ['open', 'waitlist', 'closed'];
  let settingsCache = { t: 0, v: null };
  let healthBankCache = null;                                              /* /api/health learn.bank, one minute */
  async function settings(env, db) {
    const ttl = deps.settingsTtl === undefined ? 15000 : deps.settingsTtl, now = Date.now();
    if (!settingsCache.v || now - settingsCache.t >= ttl) {
      try { settingsCache = { t: now, v: (await db.rpc('settings_all', {})) || {} }; }
      catch (e) { settingsCache = { t: now, v: settingsCache.v || {} }; }          /* database hiccup: keep the last known values, try again after the TTL */
    }
    const v = settingsCache.v || {};
    const mode = MODES.includes(v.access_mode) ? v.access_mode : MODES.includes(env.ACCESS_MODE) ? env.ACCESS_MODE : 'waitlist';
    return { mode, ai: v.ai_enabled !== false, aiUserDaily: Number.isInteger(v.ai_user_daily) ? v.ai_user_daily : null };
  }
  async function setSetting(env, db, key, value, by) { await db.rpc('setting_set', { key, value, by }); settingsCache = { t: 0, v: null }; }
  /* admin panel knobs (RUN_THIS_ADMIN_IN_SUPABASE.sql → admin_overrides_get): global daily caps + per-user limits, ~30 s per isolate.
     Before that SQL (or on a database hiccup) nothing changes: the Worker variables stay in charge. */
  let adminOvCache = { t: 0, v: null };
  async function adminOv(env, db) {
    const now = Date.now();
    if (!adminOvCache.v || now - adminOvCache.t >= 30000) {
      let v = adminOvCache.v || { flags: {}, ulim: {} };
      try { const r = await db.rpc('admin_overrides_get', {}); if (r && typeof r === 'object') v = { flags: r.flags && typeof r.flags === 'object' ? r.flags : {}, ulim: r.ulim && typeof r.ulim === 'object' ? r.ulim : {} }; } catch (e) { /* keep the last answer */ }
      adminOvCache = { t: now, v };
    }
    return adminOvCache.v;
  }
  const ADMIN_OV_KEYS = ['AI_USER_DAILY', 'AI_PREMIUM_DAILY', 'AI_VOICE_DAILY', 'AI_VOICE_PREMIUM_DAILY', 'AI_TTS_DAILY', 'AI_TTS_PREMIUM_DAILY', 'AI_GLOBAL_DAILY', 'INFRA_AI_DAILY'];
  function ovEnv(env, ov) {
    const f = (ov && ov.flags) || {}; let out = null;
    for (const k of ADMIN_OV_KEYS) if (f[k] !== undefined && f[k] !== null && f[k] !== '') { if (!out) out = Object.assign(Object.create(env), {}); out[k] = String(f[k]); }
    return out || env;
  }
  function ovUserLimit(ov, tgId, kind) {
    const r = tgId && ov && ov.ulim ? ov.ulim[String(tgId)] : null;
    const v = r && typeof r === 'object' ? r[kind] : undefined;
    return Number.isInteger(v) && v >= 0 && v <= 5000 ? v : null;
  }

  /* database calls: a time limit, ONE retry for reads that hit a passing network/overload error, and a circuit breaker so a struggling
     database is not hammered (callers get a quick friendly "busy, retrying" instead of waiting 8 s each) */
  const dbBreaker = { fails: 0, openUntil: 0 };
  const DB_READ = /(_get|_list|_counts|_candidates|_status|_stats|_tree|_search|_targets|_medals|settings_all|^ping)$/;
  function makeDb(env) {
    const base = String(env.SUPABASE_URL || '').replace(/\/+$/, ''); const key = String(env.SUPABASE_SECRET_KEY || '');
    if (!/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)/.test(base) || !key) throw new HttpError(503, 'not_configured');
    async function once(name, p) {
      infraCountP('app.db');
      const t = timeout(8000);
      try {
        const headers = { 'content-type': 'application/json', apikey: key };
        if (key.startsWith('eyJ')) headers.authorization = 'Bearer ' + key;            /* legacy JWT service_role key */
        const r = await fetchImpl(base + '/rest/v1/rpc/' + name, { method: 'POST', headers, body: JSON.stringify({ p: p || {} }), signal: t.signal });
        if (!r.ok) throw new DbError(name, r.status);
        const txt = await r.text();
        return txt ? JSON.parse(txt) : null;
      } catch (e) { if (e instanceof DbError) throw e; throw new DbError(name, e && e.name === 'AbortError' ? 'timeout' : 'network'); }
      finally { t.done(); }
    }
    const transient = (e) => /_(network|timeout|429|502|503|504|520|522|524)$/.test(String(e && e.message));
    /* the bot's small key/value table (service role only; it keeps its historical name, assembled from fragments like tools/old-brand.mjs does):
       the no-SQL fallback for server-side chats (parts/64-chats.mjs) */
    const KV_TABLE = ['ca', 'sper_kv'].join('');
    async function kvReq(method, qs, body) {
      infraCountP('app.db');
      const t = timeout(8000);
      try {
        const headers = { 'content-type': 'application/json', apikey: key, prefer: 'resolution=merge-duplicates,return=minimal' };
        if (key.startsWith('eyJ')) headers.authorization = 'Bearer ' + key;
        const r = await fetchImpl(base + '/rest/v1/' + KV_TABLE + qs, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: t.signal });
        if (!r.ok) throw new DbError('kv', r.status);
        const txt = await r.text();
        return txt ? JSON.parse(txt) : null;
      } catch (e) { if (e instanceof DbError) throw e; throw new DbError('kv', e && e.name === 'AbortError' ? 'timeout' : 'network'); }
      finally { t.done(); }
    }
    return {
      async kvGet(k) { const rows = await kvReq('GET', '?key=eq.' + encodeURIComponent(k) + '&select=value'); return Array.isArray(rows) && rows[0] ? rows[0].value : null; },
      async kvSet(k, v) { await kvReq('POST', '?on_conflict=key', { key: k, value: String(v), updated_at: new Date().toISOString() }); return true; },
      async rpc(name, p) {
        if (dbBreaker.openUntil > Date.now()) throw new DbError(name, 'circuit');
        try { const v = await once(name, p); dbBreaker.fails = 0; return v; }
        catch (e) {
          if (!transient(e)) throw e;
          if (DB_READ.test(name) && !/_timeout$/.test(e.message)) {
            await sleep(60 + randomInt(140));
            try { const v = await once(name, p); dbBreaker.fails = 0; return v; } catch (e2) { e = e2; }
          }
          if (transient(e) && ++dbBreaker.fails >= 8) { dbBreaker.openUntil = Date.now() + 5000; dbBreaker.fails = 0; log('db_circuit_open', {}); }
          throw e;
        }
      },
    };
  }

  async function readJson(request, max) {
    const ct = request.headers.get('content-type') || '';
    if (!/^application\/json\b/i.test(ct)) throw new HttpError(415, 'unsupported_media_type');
    const len = parseInt(request.headers.get('content-length') || '0', 10);
    if (len > max) throw new HttpError(413, 'too_large');
    const txt = await request.text();
    if (txt.length > max) throw new HttpError(413, 'too_large');
    try { const v = JSON.parse(txt); if (v === null || typeof v !== 'object' || Array.isArray(v)) throw 0; return v; } catch (e) { throw new HttpError(400, 'bad_json'); }
  }

  function extractSessionToken(request) {
    const ck = parseCookies(request.headers.get('cookie'))[COOKIE];
    if (ck && ck.length >= 20 && ck.length <= 100) return { tok: ck, via: 'cookie' };
    const auth = request.headers.get('authorization') || '';
    if (auth.startsWith('Bearer ')) {
      const bt = auth.slice(7).trim();
      if (bt && bt.length >= 20 && bt.length <= 100) return { tok: bt, via: 'bearer' };
    }
    return null;
  }

  function originOk(request, env, url) {
    const o = request.headers.get('origin');
    if (o) {
      if (o === url.origin) return true;
      return String(env.ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean).includes(o);
    }
    /* Native Android client sends no Origin header and no Cookie header; Bearer token + CSRF or native bridge ticket exchange is verified downstream. */
    if (request.headers.get('cookie')) return false;
    if (url.pathname === '/api/auth/native/exchange') return true;
    return !!extractSessionToken(request)?.via && extractSessionToken(request).via === 'bearer';
  }

  const secret = (env) => { if (!env.APP_SECRET || String(env.APP_SECRET).length < 32) throw new HttpError(503, 'not_configured'); return env.APP_SECRET; };

  /* identical session reads that are IN FLIGHT at the same moment (the app opens with several parallel calls) share one database call;
     nothing is kept after it answers, so every later request still sees the live access decision */
  const sessionFlight = new Map();
  async function getSession(request, env, db) {
    const ext = extractSessionToken(request);
    if (!ext) return null;
    const tok = ext.tok;
    const th = await sha256Hex(tok);
    /* bridged (production): caspier_session_get = the session + the LIVE bot's access decision, on every request, no cache */
    const fkey = (bridged(env) ? 'b|' : 's|') + th;
    let pending = sessionFlight.get(fkey);
    if (!pending) {
      pending = db.rpc(bridged(env) ? 'caspier_session_get' : 'session_get', { token_hash: th, idle_seconds: cfg(env).idle });
      sessionFlight.set(fkey, pending);
      const drop = () => { if (sessionFlight.get(fkey) === pending) sessionFlight.delete(fkey); };
      pending.then(drop, drop);
    }
    const s = await pending;
    if (!s) return null;
    return { ...s, token: tok, tokenHash: th, csrf: await hmacHex(secret(env), 'csrf|' + tok) };
  }
  async function requireAuth(request, env, db, url, mutating) {
    const s = await getSession(request, env, db);
    if (!s) throw new HttpError(401, 'unauthenticated');
    if (mutating && !safeEqual(request.headers.get('x-csrf-token') || '', s.csrf)) throw new HttpError(403, 'bad_csrf');
    return s;
  }
  /* An account may use the online features when it is approved — or pending while the door is open. Rejected / suspended never. */
  async function requireApproved(env, db, s) {
    if (s.status === 'approved') return;
    if (bridged(env)) throw new HttpError(403, 'not_approved', { status: s.status === 'rejected' || s.status === 'suspended' ? s.status : 'pending' });   /* live access only; ACCESS_MODE=open never opens it */
    if (s.status === 'pending' && (await settings(env, db)).mode === 'open') return;
    throw new HttpError(403, 'not_approved', { status: s.status, position: s.position || null });
  }
  const cookieHeader = (tok, maxAge) => COOKIE + '=' + tok + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + maxAge;

  const nowMs = () => (deps.now ? deps.now() : Date.now());
  async function limit(db, key, windowSeconds, max) {
    const td = tehranDayWindow(key, windowSeconds, nowMs());                 /* AI daily windows: Tehran calendar day */
    const r = await db.rpc('rate_hit', { key: td ? td.key : key, window_seconds: td ? td.window : windowSeconds, limit: max });
    if (!r.allowed) throw new HttpError(429, 'rate_limited', { retryAfter: td ? td.retryAfter : r.retry_after });
  }
  /* the daily AI allowance as the admin set it (ai_user_daily, from the bot's admin) — the bot reads the same setting */
  const aiLimitsFor = (env, st, premium) => {
    const c = cfg(env);
    return { ai: premium ? c.aiPremium : st && st.aiUserDaily !== null && st.aiUserDaily !== undefined ? st.aiUserDaily : c.aiUser, voice: premium ? c.voicePremium : c.voiceUser };
  };
  const audit = (db, event, f) => db.rpc('audit', { event, uid8: f && f.uid8, ip_hash: f && f.ih, meta: (f && f.meta) || {} }).catch(() => null);

  /* ----- OTP request (login and phone change share one path) ----- */
  async function otpRequest(request, env, db, body, purpose, user) {
    const c = cfg(env), sec = secret(env);
    const ph = normalizePhone(body.phone);
    if (!ph.ok) throw new HttpError(400, 'invalid_phone');
    const ih = await hmacHex(sec, 'ip|' + clientIp(request));
    const phoneHash = await hmacHex(sec, 'phone|' + ph.e164);
    const providerName = env.SMS_PROVIDER || 'mock';
    const provider = providers[providerName];
    if (!provider || provider.missing(env).length) throw new HttpError(503, 'sms_not_configured');

    await limit(db, 'ip:otpreq:' + ih, c.otpWindow, 20);

    const testCode = testPhoneCode(env, ph);
    const code = testCode || randomDigits(c.otpLength);
    const codeHash = await hmacHex(sec, 'otp|' + phoneHash + '|' + purpose + '|' + code);
    const r = await db.rpc('otp_issue', {
      phone_hash: phoneHash, phone_mask: ph.mask, purpose, user_id: user ? user.user_id : '', code_hash: codeHash, ttl: c.otpTtl, cooldown: c.cooldown,
      max_attempts: c.otpMaxAttempts, per_window_max: c.otpPerWindow, window_seconds: c.otpWindow, daily_max: c.otpDaily, ip_hash: ih,
    });
    if (!r.ok) throw new HttpError(429, r.reason === 'cooldown' ? 'too_soon' : 'rate_limited', { retryAfter: r.retry_after });
    if (!testCode) {
      /* the global SMS budget is spent only by requests that would really send (a cooldown hit above never drains it) */
      const g = await db.rpc('rate_hit', { key: 'all:sms:day', window_seconds: 86400, limit: c.smsGlobalDaily });
      if (!g.allowed) { await db.rpc('otp_cancel', { id: r.id }).catch(() => null); throw new HttpError(429, 'rate_limited', { retryAfter: g.retry_after }); }
      const t = timeout(10000);
      const sent = await provider.send({ env, fetchImpl, local: ph.local, code, signal: t.signal }).catch(() => ({ ok: false, error: 'provider_exception' }));
      t.done();
      if (!sent.ok) {
        await db.rpc('otp_cancel', { id: r.id }).catch(() => null);
        log('sms_failed', { provider: providerName, error: sent.error });
        throw new HttpError(502, 'sms_unavailable');
      }
    }
    log('otp_sent', { purpose, provider: testCode ? 'test' : providerName });
    return { ok: true, length: testCode ? testCode.length : c.otpLength, expiresIn: c.otpTtl, resendIn: c.cooldown };
  }
  function testPhoneCode(env, ph) {
    if (String(env.ALLOW_TEST_PHONES) !== '1' || !env.TEST_PHONES) return '';
    for (const pair of String(env.TEST_PHONES).split(',')) {
      const [p, code] = pair.split('=').map((x) => (x || '').trim());
      const n = normalizePhone(p);
      if (n.ok && n.e164 === ph.e164 && /^\d{4,8}$/.test(code || '')) return code;
    }
    return '';
  }

  async function otpVerify(request, env, db, body, purpose, user) {
    const c = cfg(env), sec = secret(env);
    const ph = normalizePhone(body.phone);
    const code = typeof body.code === 'string' ? body.code.replace(/[۰-۹٠-٩]/g, (d) => MAP[d]).replace(/\s/g, '') : '';
    if (!ph.ok || !/^\d{4,8}$/.test(code)) throw new HttpError(400, 'invalid_code');
    const ih = await hmacHex(sec, 'ip|' + clientIp(request));
    const phoneHash = await hmacHex(sec, 'phone|' + ph.e164);
    await limit(db, 'ip:otpver:' + ih, c.otpWindow, 60);
    await limit(db, 'ph:otpver:' + phoneHash, c.otpWindow, 30);
    const codeHash = await hmacHex(sec, 'otp|' + phoneHash + '|' + purpose + '|' + code);
    const st = await settings(env, db);
    const r = await db.rpc('otp_verify', { phone_hash: phoneHash, purpose, code_hash: codeHash, user_id: user ? user.user_id : '',
      new_status: st.mode === 'open' ? 'approved' : 'pending', allow_new: st.mode !== 'closed' });
    if (!r.ok) {
      if (r.reason === 'unavailable') throw new HttpError(409, 'phone_unavailable');
      if (r.reason === 'closed') throw new HttpError(403, 'registration_closed');
      if (r.reason === 'locked') await audit(db, 'otp_locked', { ih });
      throw new HttpError(400, 'invalid_code');                          /* wrong / expired / used / locked all look the same */
    }
    return { r, ih };
  }

  async function startSession(request, env, db, userId, ih) {
    const c = cfg(env), sec = secret(env);
    const old = parseCookies(request.headers.get('cookie'))[COOKIE];     /* rotation: an old cookie is revoked, never reused (no fixation) */
    if (old && old.length >= 20) await db.rpc('session_revoke', { user_id: userId, token_hash: await sha256Hex(old) }).catch(() => null);
    const token = randomToken(32);
    await db.rpc('session_create', { user_id: userId, token_hash: await sha256Hex(token), device: deviceLabel(request.headers.get('user-agent')), ip_hash: ih, abs_seconds: c.abs, max_sessions: 8 });
    return { token, csrf: await hmacHex(sec, 'csrf|' + token), cookie: cookieHeader(token, c.abs) };
  }

  /* ----- AI: one core for the web proxy and the Telegram consultant ----- */
  async function aiCore(env0, db, o) {
    const ov = await adminOv(env0, db), env = ovEnv(env0, ov);
    const c = cfg(env), st = await settings(env, db), pick = pickAi(env, aiProviders), prov = pick && pick.p;
    if (!st.ai || !pick || pick.missing.length || !prov) throw new HttpError(503, 'ai_disabled', { message: AI_MSG.ai_disabled });
    const anonMax = o.noGuests ? 0 : c.aiAnon === null ? (st.mode === 'open' ? 15 : 0) : c.aiAnon;     /* guests get free answers only while the door is open (or when AI_ANON_DAILY says so); never in the bridged platform */
    const userOv = ovUserLimit(ov, o.tgId, 'chat');
    const userMax = userOv !== null ? userOv : aiLimitsFor(env, st, !!o.premium).ai;
    if (!o.userId && anonMax <= 0) throw new HttpError(401, 'login_required');

    /* shared answer cache (parts/59-infra.mjs, same key as the bot): a GENERAL single-turn study question — nothing personal in it —
       is answered without the student's profile, cached per subject/grade, and a cache hit spends no allowance. */
    const aiqN = o.cacheable && o.msgs.length === 1 ? aiqEligibleP(o.msgs[0].content) : null;
    const cacheable = !!aiqN;
    const ckey = cacheable ? await aiqKeyP(aiqN, { subject: o.subject, grade: o.grade }) : '';
    if (cacheable) {
      const hit = await db.rpc('ai_cache_get', { key: ckey, ttl_seconds: 7 * 86400 }).catch(() => null);
      if (hit && hit.answer) { infraCountP('app.aiqhit'); return { ok: true, text: brandSafe(hit.answer), provider: pick.name, cached: true }; }
      infraCountP('app.aiqmiss');
    }
    /* quota guard: close to the free daily limits the assistant pauses with a friendly note (nothing else is affected) */
    const guard = dbConfigured(env) ? infraQuotaP(await infraUsageP(infraIoP(env, fetchImpl)).catch(() => null), infraLimitsP(env), infraMeterP.pending) : null;
    if (guard && guard.degrade.ai) throw new HttpError(503, 'ai_busy', { message: INFRA_FA.ai_busy });
    if (o.userId) {
      if (userMax <= 0) throw new HttpError(429, 'rate_limited', { retryAfter: tehranDayWindow('ai:u:' + o.userId, 86400, nowMs()).retryAfter });   /* 0 = no AI today (the bot reads it the same way) */
      await limit(db, 'ai:u:' + o.userId, 86400, userMax);
    }
    else {
      /* a guest who used the day's allowance is told so explicitly ("sign in for more"), not the generic busy message */
      try { await limit(db, 'ai:ip:' + o.ih, 86400, anonMax); }
      catch (e) { if (e instanceof HttpError && e.status === 429) throw new HttpError(429, 'guest_quota', e.extra); throw e; }
    }
    await limit(db, 'ai:all', 86400, c.aiGlobal);

    const system = o.system + '\n\n' + AI_IDENTITY + (o.brief && !cacheable ? '\n\n' + PERSONA.MEM_SYS + '\nپروفایل دانش‌آموز:\n' + o.brief : '');
    const rel = await aiSched.acquire(o.userId || o.ih);
    const t = timeout(15000);
    let out;
    try { out = await prov.chat({ env, fetchImpl, system, messages: o.msgs, signal: t.signal }); }
    catch (e) { out = { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'network' }; }
    finally { t.done(); rel(); }
    if (!out.ok) {
      log('ai_failed', { provider: pick.name, error: out.error });
      throw aiFail(out.error);
    }
    const text = cacheable ? cleanText(brandSafe(out.text), 1800) : brandSafe(out.text).trim().slice(0, 3000);
    if (!text) throw new HttpError(502, 'ai_unavailable');
    if (cacheable && !(guard && guard.degrade.writes)) await db.rpc('ai_cache_put', { key: ckey, answer: text, provider: 'caspier' }).catch(() => null);
    return { ok: true, text, provider: pick.name, cached: false };
  }

  function aiFail(error) {                                 /* provider error → HttpError with a Persian message the app can show as-is */
    if (error === 'quota') return new HttpError(429, 'ai_quota', { message: AI_MSG.ai_quota });
    if (error === 'region') return new HttpError(503, 'ai_region_blocked', { message: AI_MSG.ai_region_blocked });
    if (error === 'key') return new HttpError(503, 'ai_key_invalid', { message: AI_MSG.ai_key_invalid });
    return new HttpError(502, 'ai_unavailable', { message: AI_MSG.ai_unavailable });
  }

  async function aiChat(request, env, db, body) {
    const sec = secret(env);
    const pick = pickAi(env, aiProviders);
    if (!pick || pick.missing.length || !pick.p) throw new HttpError(503, 'ai_disabled', { message: AI_MSG.ai_disabled });
    const ih = await hmacHex(sec, 'ip|' + clientIp(request));
    let sess = null;
    if (bridged(env)) {                                       /* access holders only: no session or no live access → no AI at all */
      sess = await requireAuth(request, env, db, new URL(request.url), false);   /* the app's proxy call carries no CSRF header; Origin is already checked for every POST and the cookie is SameSite=Lax */
      await requireApproved(env, db, sess);
    } else { try { sess = await getSession(request, env, db); } catch (e) { sess = null; } if (sess) await requireApproved(env, db, sess); }
    /* cheap burst guard, cache hits included: per student when signed in (a shared address must not lock a class out), per address for guests */
    await limit(db, sess ? 'ai:burst:' + sess.user_id : 'ip:ai:' + ih, 600, 30);

    const raw = Array.isArray(body.messages) ? body.messages : [];
    const msgs = [];
    const recent = raw.slice(-13);                                     /* up to 12 earlier turns (older ones shortened) + the new one */
    for (let i = 0; i < recent.length; i++) {
      const m = recent[i];
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;   /* client "system" turns are dropped on purpose */
      const t = deid(cleanText(m.content, i === recent.length - 1 ? 1500 : m.role === 'assistant' ? 500 : 700));   /* older turns are context only: shortened */
      if (t) msgs.push({ role: m.role, content: t });
    }
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw new HttpError(400, 'bad_messages');
    /* a crisis in the newest message never reaches a model and costs no quota: the fixed warm help message, and a per-day count for the admins */
    { const cr = tcCrisis(msgs[msgs.length - 1].content); if (cr.level === 'high') { await db.rpc('tutor_flag_add', {}).catch(() => null); log('tutor_crisis', { kind: cr.kind, via: 'chat' }); return { ok: true, text: TC_CRISIS_REPLY, crisis: true, provider: 'caspier', cached: false }; } }
    let brief = typeof body.brief === 'string' ? deid(cleanText(body.brief, 900)) : '';
    if (sess && dbConfigured(env)) {                                 /* «پروندهٔ من»: the same long-term memory the bot and the coach read and grow */
      const lastU = msgs[msgs.length - 1].content;
      const ps = await prof.summary(db, sess.user_id, null).catch(() => null);
      if (ps && ps.text) brief = (brief ? brief + '\n' : '') + ps.text;
      await prof.learnFromChat(db, sess.user_id, lastU).catch(() => 0);
    }

    /* the agent (parts/65-agent.mjs): the product map rides along only when the student asks about کاسپیر itself; a plain
       "open <screen>" request also comes back as {agent: {screen, action}} so the app opens it (registry = one source of truth) */
    const lastQ = msgs[msgs.length - 1].content;
    const sysA = agrNeedsMap(lastQ) ? PERSONA.LLM_SYS + '\n\n' + agrProductMap(false) : PERSONA.LLM_SYS;
    const nav = agrNavIntent(lastQ);
    const out = await aiCore(env, db, { system: sysA, msgs, brief, userId: sess ? sess.user_id : null, tgId: sess ? sess.tg_id : null, ih, cacheable: true, premium: !!(sess && sess.premium_active), noGuests: bridged(env) });
    return { ok: true, text: cleanText(out.text, 1800), provider: out.provider, cached: out.cached, ...(nav ? { agent: { screen: nav.screen, action: nav.action } } : {}) };
  }

  const bot = createBot({ fetchImpl, log, sleep, settings, setSetting, aiRun: aiCore });
  const prof = createProfile({ log, limit });
  const curriculum = createCurriculum({ log });
  const learn = createLearn({ fetchImpl, log, limit, aiCore, aiFail, aiSched, cur: curriculum, secretOf: secret, prof });
  const tutor = createTutor({ log, limit, aiCore, aiFail, cur: curriculum, learn, secret, fetchImpl, settings,
    quotaGuard: async (env) => (dbConfigured(env) ? infraQuotaP(await infraUsageP(infraIoP(env, fetchImpl)).catch(() => null), infraLimitsP(env), infraMeterP.pending) : null) });   /* parts/63-tutor.mjs: Socratic tutor, counselor, placement, weekly plan, mistakes */
  const planner = createPlanner({ log, limit, prof });   /* parts/66-planner.mjs: Konkur study planner (shared engine with the bot + coach) */

  /* scheduled top-up of the question bank (GitHub Actions cron or any caller that knows APP_SECRET): x-caspier-learn-ts + x-caspier-learn-sig */
  async function learnTopupRoute(request, env, ctx) {
    if (!dbConfigured(env)) throw new HttpError(503, 'not_configured');
    const sec = secret(env), ts = request.headers.get('x-caspier-learn-ts') || '', sig = request.headers.get('x-caspier-learn-sig') || '';
    if (!/^\d{9,11}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300 || !safeEqual(sig, await hmacHex(sec, 'learn-topup|' + ts))) throw new HttpError(401, 'unauthorized');
    const body = await readJson(request, 512).catch(() => ({}));
    const db = makeDb(env);
    await limit(db, 'learn:topup', 600, 6);
    /* stream=tajrobi: only the Konkur Tajrobi books (biology, chemistry, physics, math, geology) — the curriculum map covers geology too */
    const subjects = body.stream === 'tajrobi' ? ['biology', 'chemistry', 'physics', 'math', 'geology'] : undefined;
    const done = await learn.topup(env, db, int(body.batches, 1, 1, 4), subjects, body.scope === 'curriculum' ? 'curriculum' : 'legacy');   /* curriculum: every mapped core book, with citations */
    return json(200, { ok: true, batches: done.map((d) => ({ topic: d.topic, ...(d.lesson ? { lesson: d.lesson } : {}), before: d.before, inserted: d.inserted || 0, skipped: !!d.skipped, error: d.error || null })) });
  }

  /* ----- sync ----- */
  const depth = (v, d = 0) => (d > 8 ? 99 : v && typeof v === 'object' ? Math.max(0, ...Object.values(v).map((x) => depth(x, d + 1))) + 1 : 0);

  /* ----- Telegram: webhook, setup page, sign-in endpoints ----- */
  /* ---- broadcasts: the sender works in short ticks that chain themselves (each tick is a fresh request with a fresh budget of outgoing calls) ---- */
  const bcToken = async (env, jobId) => hmacHex(secret(env), 'bc-tick|' + jobId);
  async function bcKickNow(env, origin, jobId) {
    try { await fetchImpl(origin + '/api/telegram/bc-tick', { method: 'POST', headers: { 'content-type': 'application/json', 'x-caspier-bc': await bcToken(env, jobId) }, body: JSON.stringify({ job: jobId }) }); }
    catch (e) { /* not fatal: the "continue" button and the stale-job restart pick it up */ }
  }
  async function bcRun(env, db, jobId, origin) {
    const r = await bot.broadcastTick(env, db, jobId, { maxCalls: Number(env.BC_SUBREQ) || undefined });
    if (r.more) { await sleep(r.delayMs || 0); await bcKickNow(env, origin, jobId); }
  }
  async function bcRestartStale(env, db, origin) {
    const ids = await db.rpc('admin_bc_stale', { older_than: 30 }).catch(() => []);
    for (const id of Array.isArray(ids) ? ids : []) await bcKickNow(env, origin, id);
  }
  async function bcTickRoute(request, env, url, ctx) {
    if (!tgConfigured(env) || !dbConfigured(env) || !env.APP_SECRET || String(env.APP_SECRET).length < 32) throw new HttpError(503, 'not_configured');
    const body = await readJson(request, 1024), jobId = String(body.job || '');
    if (!UUID.test(jobId)) throw new HttpError(400, 'bad_request');
    if (!safeEqual(request.headers.get('x-caspier-bc') || '', await bcToken(env, jobId))) throw new HttpError(401, 'unauthorized');
    const work = bcRun(env, makeDb(env), jobId, url.origin).catch((e) => log('bc_run_error', { kind: (e && e.name) || 'Error' }));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work); else await work;     /* answer at once; the work continues after the response */
    return json(202, { ok: true });
  }
  async function telegramWebhook(request, env, url, ctx) {
    if (!tgConfigured(env) || !dbConfigured(env) || !env.APP_SECRET || String(env.APP_SECRET).length < 32) throw new HttpError(503, 'not_configured');
    const got = request.headers.get('x-telegram-bot-api-secret-token') || '';
    if (!safeEqual(got, await tgWebhookSecret(env))) throw new HttpError(401, 'unauthorized');
    const update = await readJson(request, 64 * 1024);
    if (!Number.isSafeInteger(update.update_id)) throw new HttpError(400, 'bad_update');
    const db = makeDb(env);
    let seen;
    try { seen = await db.rpc('tg_update_seen', { update_id: update.update_id }); }
    catch (e) { throw new HttpError(503, 'db_unavailable'); }                 /* non-2xx: Telegram will deliver this update again later */
    if (seen && seen.dup) return json(200, { ok: true, dup: true });
    const kick = (jobId) => { if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(bcKickNow(env, url.origin, jobId)); };
    await bot.handleUpdate(env, db, update, { origin: url.origin, country: request.headers.get('cf-ipcountry') || '', kick });
    if (ctx && typeof ctx.waitUntil === 'function' && update.update_id % 8 === 0) ctx.waitUntil(bcRestartStale(env, db, url.origin).catch(() => null));   /* a broken chain is revived by ordinary traffic */
    return json(200, { ok: true });
  }

  async function telegramSetup(request, env, db, url) {
    if (!env.SETUP_TOKEN || String(env.SETUP_TOKEN).length < 12) throw new HttpError(404, 'not_found');
    const ih = await hmacHex(secret(env), 'ip|' + clientIp(request));
    try { await limit(db, 'ip:setup:' + ih, 600, 8); } catch (e) { return setupForm('تعداد تلاش‌ها زیاد بود؛ ده دقیقه بعد دوباره امتحان کن.'); }
    let token = ''; try { token = String((new URLSearchParams(await request.text())).get('token') || ''); } catch (e) { token = ''; }
    if (!safeEqual(token, env.SETUP_TOKEN)) { await audit(db, 'setup_denied', { ih }); return setupForm('کد راه‌اندازی درست نیست.'); }
    if (!tgConfigured(env)) return setupResult([{ ok: false, title: 'تنظیمات', detail: 'TELEGRAM_BOT_TOKEN و TELEGRAM_BOT_USERNAME هنوز در Cloudflare ذخیره نشده‌اند.' }], url.origin);
    const steps = await runTelegramSetup(env, fetchImpl, sleep, url.origin);
    await audit(db, 'setup_run', { ih, meta: { ok: steps.every((x) => x.ok) } });
    return setupResult(steps, url.origin);
  }

  /* number matching: the page shows a 2-digit number; the Telegram message offers four numbers; only the right one finishes the sign-in */
  async function tgStart(request, env, db) {
    if (!tgConfigured(env)) throw new HttpError(503, 'telegram_not_configured');
    const sec = secret(env), ih = await hmacHex(sec, 'ip|' + clientIp(request));
    await limit(db, 'ip:tgstart:' + ih, 600, 12);
    const nonce = randomToken(16), sck = randomToken(24), number = 10 + randomInt(90);
    await db.rpc('tg_challenge_new', { nonce_hash: await hmacHex(sec, 'tgnonce|' + nonce), secret_hash: await hmacHex(sec, 'tgsecret|' + sck), number, ttl: 300, ip_hash: ih,
      device: deviceLabel(request.headers.get('user-agent')), country: (request.headers.get('cf-ipcountry') || '').slice(0, 2).toUpperCase() });
    return { ok: true, nonce, secret: sck, number, link: 'https://t.me/' + botUsername(env) + '?start=L' + nonce, expiresIn: 300 };
  }
  async function tgPoll(request, env, db, body) {
    const sec = secret(env), ih = await hmacHex(sec, 'ip|' + clientIp(request));
    if (typeof body.nonce !== 'string' || typeof body.secret !== 'string' || !/^[A-Za-z0-9_-]{16,40}$/.test(body.nonce) || !/^[A-Za-z0-9_-]{16,80}$/.test(body.secret)) throw new HttpError(400, 'bad_request');
    await limit(db, 'ip:tgpoll:' + ih, 600, 400);
    const nh = await hmacHex(sec, 'tgnonce|' + body.nonce);
    await limit(db, 'tg:poll:' + nh, 600, 260);
    const r = await db.rpc('tg_challenge_poll', { nonce_hash: nh, secret_hash: await hmacHex(sec, 'tgsecret|' + body.secret) });
    if (!r || !r.ok) return { ok: true, status: 'gone' };
    if (r.status !== 'done') return { ok: true, status: r.status };
    const s = await startSession(request, env, db, r.user_id, ih);
    await audit(db, 'login_ok', { uid8: String(r.user_id).slice(0, 8), ih, meta: { via: 'telegram' } });
    return { ok: true, status: 'done', csrf: s.csrf, user: { phoneMask: r.phone_mask, status: await effStatus(env, db, r.user_status) }, _cookie: s.cookie };
  }
  /* the Mini App hands over Telegram's signed launch data: it proves WHICH Telegram account is opening the page */
  async function tgWebApp(request, env, db, body) {
    if (!tgConfigured(env)) throw new HttpError(503, 'telegram_not_configured');
    const sec = secret(env), ih = await hmacHex(sec, 'ip|' + clientIp(request));
    const v = await verifyInitData(body.initData, env.TELEGRAM_BOT_TOKEN);
    if (!v.ok) { await limit(db, 'ip:tgweb:' + ih, 600, 40); await audit(db, 'tg_webapp_denied', { ih, meta: { reason: v.reason } }); throw new HttpError(401, 'bad_init_data'); }
    /* signed by Telegram: limited per account; the address only gets a large backstop (many students share one address) */
    await Promise.all([limit(db, 'tgweb:u:' + v.user.id, 600, 30), limit(db, 'ip:tgweb2:' + ih, 600, 600)]);
    if (bridged(env)) return tgWebAppBridged(request, env, db, v, ih);
    const r = await db.rpc('tg_user_by_tg', { tg_id: v.user.id });
    if (!r || !r.linked) return { ok: true, linked: false, bot: botUsername(env) };
    if (r.status === 'suspended') throw new HttpError(403, 'not_approved', { status: 'suspended' });
    const s = await startSession(request, env, db, r.user_id, ih);
    await audit(db, 'login_ok', { uid8: String(r.user_id).slice(0, 8), ih, meta: { via: 'miniapp' } });
    const me = await db.rpc('session_get', { token_hash: await sha256Hex(s.token), idle_seconds: cfg(env).idle });
    return { ok: true, linked: true, csrf: s.csrf, user: { phoneMask: me && me.phone_mask, status: await effStatus(env, db, r.status), position: me && me.position }, _cookie: s.cookie };
  }
  /* Bridged: a member of the live bot gets (or re-uses) a platform account linked to the Telegram id. Whether it may enter is the
     live bot's decision (caspier_session_get), so a member without access gets a session that only ever sees the waiting gate. */
  async function tgWebAppBridged(request, env, db, v, ih) {
    const id = String(v.user.id);
    /* The webview may still carry the cookie of ANOTHER Telegram account used on this phone. The signed initData says who is here now,
       so the cookie is only kept when it belongs to that same account; any other session is ended here and never reused. */
    const cur = await getSession(request, env, db).catch(() => null);
    const dropCur = async () => { if (cur) await db.rpc('session_revoke', { user_id: cur.user_id, token_hash: cur.tokenHash }).catch(() => null); };
    const r = await db.rpc('caspier_platform_link', { tg_id: id, phone_hash: await hmacHex(secret(env), 'tg|' + id), phone_mask: 'TG ••' + id.slice(-4) });
    if (!r || !r.ok) {
      await audit(db, 'tg_webapp_not_member', { ih });
      if (cur) { await dropCur(); return { ok: true, linked: false, bot: botUsername(env), switched: true, _cookie: cookieHeader('', 0) }; }
      return { ok: true, linked: false, bot: botUsername(env) };
    }
    const same = !!cur && String(cur.user_id) === String(r.user_id);
    if (r.status === 'suspended') { if (cur && !same) await dropCur(); throw new HttpError(403, 'not_approved', { status: 'suspended' }); }
    const owner = await ownerTag(env, { user_id: r.user_id });
    if (same) {                                                              /* same account, live session: nothing to create (one read instead of four writes) */
      if (cur.status === 'approved') await db.rpc('caspier_premium_grant_trial', { tg_id: id }).catch(() => null);
      return { ok: true, linked: true, csrf: cur.csrf, owner, switched: false, user: { phoneMask: cur.phone_mask, status: cur.status || 'pending', position: null } };
    }
    await dropCur();
    const s = await startSession(request, env, db, r.user_id, ih);
    await audit(db, 'login_ok', { uid8: String(r.user_id).slice(0, 8), ih, meta: { via: 'miniapp', access: !!r.access, ...(cur ? { switched: true } : {}) } });
    const me = await db.rpc('caspier_session_get', { token_hash: await sha256Hex(s.token), idle_seconds: cfg(env).idle });
    if (me && me.status === 'approved') await db.rpc('caspier_premium_grant_trial', { tg_id: id }).catch(() => null);   /* once per user; idempotent */
    return { ok: true, linked: true, csrf: s.csrf, owner, switched: !!cur, user: { phoneMask: me && me.phone_mask, status: (me && me.status) || 'pending', position: null }, _cookie: s.cookie };
  }

  async function nativeBridgeKey(env) {
    if (env.NATIVE_BRIDGE_SECRET && String(env.NATIVE_BRIDGE_SECRET).trim().length >= 24) {
      return String(env.NATIVE_BRIDGE_SECRET).trim();
    }
    if (!env.TELEGRAM_BOT_TOKEN) return null;
    const raw = await crypto.subtle.digest('SHA-256', enc.encode('caspier_native_bridge_v1|' + env.TELEGRAM_BOT_TOKEN));
    return b64u(new Uint8Array(raw));
  }
  async function verifyBridgeTicket(env, ticket) {
    const key = await nativeBridgeKey(env);
    if (!key) throw new HttpError(503, 'not_configured');
    const parts = String(ticket || '').split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1] || parts[0].length > 1024) throw new HttpError(401, 'bad_bridge_ticket');
    const expected = await hmacB64u(key, parts[0]);
    if (!safeEqual(expected, parts[1])) throw new HttpError(401, 'bad_bridge_ticket');
    let p;
    try { p = JSON.parse(new TextDecoder().decode(b64uDec(parts[0]))); } catch (e) { throw new HttpError(401, 'bad_bridge_ticket'); }
    const nowSec = Math.floor(nowMs() / 1000);
    if (!p || p.k !== 'caspier_native_bridge_v1' || !/^\d{1,20}$/.test(String(p.sub || '')) || !/^[0-9a-f]{16,48}$/i.test(String(p.jti || ''))) {
      throw new HttpError(401, 'bad_bridge_ticket');
    }
    if (!Number.isFinite(p.exp) || !Number.isFinite(p.iat) || p.exp < nowSec || p.iat > nowSec + 30 || p.exp - p.iat > 180) {
      throw new HttpError(401, 'bridge_ticket_expired');
    }
    return { id: String(p.sub), jti: String(p.jti) };
  }
  async function nativeExchange(request, env, db, body) {
    if (!bridged(env)) throw new HttpError(404, 'not_found');
    const sec = secret(env), ih = await hmacHex(sec, 'ip|' + clientIp(request));
    await limit(db, 'nbridge:ip:' + ih, 600, 40);
    const v = await verifyBridgeTicket(env, body && body.ticket);
    await limit(db, 'nbridge:u:' + v.id, 600, 20);
    const jtiUse = await db.rpc('rate_hit', { key: 'nbridge:jti:' + v.jti, window_seconds: 300, limit: 1 });
    if (!jtiUse || !jtiUse.allowed) throw new HttpError(401, 'bridge_ticket_used');

    const r = await db.rpc('caspier_platform_link', { tg_id: v.id, phone_hash: await hmacHex(sec, 'tg|' + v.id), phone_mask: 'TG ••' + v.id.slice(-4) });
    if (!r || !r.ok) { await audit(db, 'native_bridge_not_member', { ih }); throw new HttpError(403, 'not_approved', { status: 'pending' }); }
    if (r.status === 'suspended') throw new HttpError(403, 'not_approved', { status: 'suspended' });
    if (r.status !== 'approved') throw new HttpError(403, 'not_approved', { status: r.status || 'pending' });

    const s = await startSession(request, env, db, r.user_id, ih);
    await audit(db, 'login_ok', { uid8: String(r.user_id).slice(0, 8), ih, meta: { via: 'android_native' } });
    const me = await db.rpc('caspier_session_get', { token_hash: await sha256Hex(s.token), idle_seconds: cfg(env).idle });
    if (!me || me.status !== 'approved') {
      await db.rpc('session_revoke', { user_id: r.user_id, token_hash: await sha256Hex(s.token) }).catch(() => null);
      throw new HttpError(403, 'not_approved', { status: (me && me.status) || 'pending' });
    }
    await db.rpc('caspier_premium_grant_trial', { tg_id: v.id }).catch(() => null);
    const meFinal = await db.rpc('caspier_session_get', { token_hash: await sha256Hex(s.token), idle_seconds: cfg(env).idle }).catch(() => me);
    const cur = meFinal || me;
    return {
      ok: true,
      linked: true,
      token: s.token,
      csrf: s.csrf,
      owner: await ownerTag(env, { user_id: r.user_id }),
      user: {
        phoneMask: cur.phone_mask,
        status: cur.status,
        position: null,
        premium: !!cur.premium_active,
        premiumUntil: cur.premium_until || null,
      },
    };
  }
  /* In "open" mode a waiting account can already use everything, so the app must not show it a waiting list (standalone only). */
  const effStatus = async (env, db, st) => (!bridged(env) && st === 'pending' && (await settings(env, db)).mode === 'open' ? 'approved' : st);
  const userView = async (env, db, s) => ({ phoneMask: s.phone_mask, createdAt: s.created_at, status: await effStatus(env, db, s.status), position: s.position || null, tgLinked: !!s.tg_linked,
    ...(bridged(env) ? { premium: !!s.premium_active, premiumUntil: s.premium_until || null } : {}) });
  /* A short, one-way tag of the account. The app keeps it next to its local sync notes so that tasks of one account are never pushed into another one after a sign-out / sign-in on a shared device. */
  const ownerTag = async (env, s) => (await hmacHex(secret(env), 'owner|' + s.user_id)).slice(0, 12);

  /* ----- router ----- */
  const APP_ASSET = '/_private/app.dat', GATE_ASSET = '/_private/gate.dat';
  async function serveDoc(request, env, url, method) {
    let approved = false;                                                    /* no bypass switch (GATE_MODE was removed): only a session with live access gets the app */
    try {
      const db = makeDb(env), s = await getSession(request, env, db);        /* no cookie -> no database call at all */
      if (s) approved = (await effStatus(env, db, s.status)) === 'approved';
    } catch (e) { approved = false; }                                        /* fail closed: any doubt shows the gate */
    const res = await env.ASSETS.fetch(new Request(new URL(approved ? APP_ASSET : GATE_ASSET, url.origin), { method: 'GET' }));
    if (!res.ok) throw new HttpError(503, 'asset_missing');
    /* the app (~1.6 MB) is the same file for every approved student: after the live access check above, a copy the phone already has is
       confirmed with 304 (a few hundred bytes) instead of sent again. private + no-cache: only the student's own device keeps it and it
       asks every time, so access revoked in the bot still turns the next open into the gate. The gate itself is never stored. */
    const etag = approved ? res.headers.get('etag') : null;
    const head = { 'content-type': 'text/html; charset=utf-8', 'cache-control': approved && etag ? 'private, no-cache' : 'no-store', vary: 'Cookie',
      'content-security-policy': "frame-ancestors 'none'", 'x-caspier-doc': approved ? 'app' : 'gate', ...(etag ? { etag } : {}), ...SEC };
    if (etag && (request.headers.get('if-none-match') || '').split(/\s*,\s*/).includes(etag)) { try { res.body && res.body.cancel(); } catch (e) { /* nothing to free */ } return new Response(null, { status: 304, headers: head }); }
    return new Response(method === 'HEAD' ? null : res.body, { status: 200, headers: head });
  }
  /* ----- maintenance mode (parts/58-maintenance.mjs): while the team updates, only the allowlist (admins) gets through ----- */
  const MTP_OPEN = new Set(['/api/health', '/api/config', '/api/maintenance', '/api/ops/maintenance', '/api/client-error', '/api/learn/topup', '/api/auth/logout', '/api/auth/logout-all']);
  const mtpSeen = new Map();                                                 /* session token hash -> { tg, at }: one lookup per 30 s */
  async function mtpCaller(request, env) {
    const ext = extractSessionToken(request);
    if (!ext) return '';
    const th = await sha256Hex(ext.tok), now = nowMs(), hit = mtpSeen.get(th);
    if (hit && now - hit.at < 30000) return hit.tg;
    let tg = '';
    try { const s = await getSession(request, env, makeDb(env)); tg = s && s.tg_id ? String(s.tg_id) : ''; } catch (e) { tg = ''; }
    if (mtpSeen.size > 5000) mtpSeen.clear();
    mtpSeen.set(th, { tg, at: now });
    return tg;
  }
  async function maintOps(request, env, method) {                           /* POST /api/ops/maintenance: deploy workflow / engineer only */
    if (method !== 'POST') throw new HttpError(404, 'not_found');
    const raw = await request.text(); if (raw.length > 2048) throw new HttpError(413, 'too_large');
    let ok = infraEngineerOkP(request, env);
    if (!ok) {
      const key = await mtpOpsKey(env), m = /^(\d{9,11})\.([0-9a-f]{64})$/.exec(request.headers.get('x-caspier-ops') || '');
      if (key && m && Math.abs(nowMs() / 1000 - Number(m[1])) <= 300) ok = safeEqual(await hmacHex(key, 'maint|' + m[1] + '|' + raw), m[2]);
    }
    if (!ok) throw new HttpError(404, 'not_found');
    let b; try { b = JSON.parse(raw || '{}'); } catch (e) { throw new HttpError(400, 'bad_json'); }
    const rec = await mtpSet(env, fetchImpl, { on: b.on === true, minutes: b.minutes, msg: b.msg, by: String(b.by || 'ops'), hold: b.hold === true }, nowMs()).catch(() => null);
    if (!rec) throw new HttpError(503, 'db_unreachable');
    if (!rec.kept) mtpSeen.clear();
    return json(200, { ok: true, on: rec.on, hold: !!rec.hold, kept: !!rec.kept, until: rec.on ? new Date(rec.until).toISOString() : null, allow_count: rec.allow.length });
  }
  async function maintGate(request, env, path, method) {
    if (path === '/api/maintenance' && (method === 'GET' || method === 'HEAD')) {
      const st = await mtpState(env, fetchImpl, nowMs());
      const allowed = st.on && dbConfigured(env) ? mtpAllowed(env, st, await mtpCaller(request, env)) : false;
      return json(200, { ok: true, on: st.on, hold: !!(st.on && st.rec && st.rec.hold), until: st.on && st.rec ? new Date(st.rec.until).toISOString() : null, retryAfter: st.on ? MTP_RETRY : 0, ...(allowed ? { allowed: true } : {}) });
    }
    if (path === '/api/ops/maintenance') return maintOps(request, env, method);
    const isDoc = path === '/' && (method === 'GET' || method === 'HEAD');
    const isApi = path.startsWith('/api/') && !MTP_OPEN.has(path) && !path.startsWith('/api/telegram/');
    if ((!isDoc && !isApi) || !dbConfigured(env)) return null;
    const st = await mtpState(env, fetchImpl, nowMs());
    if (!st.on) return null;
    if (method === 'POST' && path === '/api/auth/tg/webapp') {            /* the Mini App sign-in: only an allowlisted Telegram account (signed initData) */
      let id = '';
      try { const b = await request.clone().json(); const v = await verifyInitData(b && b.initData, env.TELEGRAM_BOT_TOKEN); if (v.ok) id = String(v.user.id); } catch (e) { id = ''; }
      return mtpAllowed(env, st, id) ? null : mtpJson(st);
    }
    if (method === 'POST' && path === '/api/auth/native/exchange') {
      let id = '';
      try { const b = await request.clone().json(); const v = await verifyBridgeTicket(env, b && b.ticket); id = v.id; } catch (e) { id = ''; }
      return mtpAllowed(env, st, id) ? null : mtpJson(st);
    }
    if (mtpAllowed(env, st, await mtpCaller(request, env))) return null;
    return isDoc ? mtpHtml(st, method) : mtpJson(st);
  }

  async function handle(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method;
    /* anti-abuse on the public API (memory only): per session when signed in (+ a large per-address backstop: many students share one
       address in Iran), per address otherwise. Telegram and the signed server-to-server calls are not counted. */
    if (path.startsWith('/api/') && !path.startsWith('/api/telegram/') && path !== '/api/learn/topup') {
      const ext = extractSessionToken(request), sk = ext ? ext.tok.slice(0, 32) : '';
      const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
      const strict = path.startsWith('/api/auth/') || path.startsWith('/api/ai/');
      if (strict ? guardRequestLimited(request, 'auth', sk, num(env.SESSION_AUTH_RATE_PER_MIN, 60), num(env.IP_AUTH_RATE_PER_MIN, 1200), num(env.IP_AUTH_ANON_PER_MIN, Math.min(120, num(env.IP_AUTH_RATE_PER_MIN, 120))))
        : guardRequestLimited(request, 'api', sk, num(env.SESSION_RATE_PER_MIN, 240), num(env.IP_RATE_PER_MIN, 4000), num(env.IP_ANON_RATE_PER_MIN, Math.min(600, num(env.IP_RATE_PER_MIN, 600))))) {
        throw new HttpError(429, 'rate_limited', { retryAfter: 20, message: 'درخواست‌ها زیاد بود؛ چند ثانیه صبر کن، خودش دوباره امتحان می‌کنه.' });
      }
    }

    { const mt = await maintGate(request, env, path, method); if (mt) return mt; }

    /* Bridged platform: the live bot owns the ONLY webhook and the sign-up. These doors of the standalone product stay shut. */
    if (bridged(env) && (path === '/setup' || path === '/api/telegram/webhook' || path === '/api/telegram/bc-tick' || path === '/api/telegram/setup'
      || path.startsWith('/api/auth/otp/') || path === '/api/auth/tg/start' || path === '/api/auth/tg/poll' || path.startsWith('/api/account/phone/'))) throw new HttpError(404, 'not_found');

    if (path === '/setup' && (method === 'GET' || method === 'HEAD')) {
      if (!env.SETUP_TOKEN || String(env.SETUP_TOKEN).length < 12) throw new HttpError(404, 'not_found');
      return setupForm('');
    }
    if (!path.startsWith('/api/') && path !== '/api') {
      /* ---- the approval gate: the app is NOT a public file. Only an approved session ever receives it; everyone else (guests, waiting,
         rejected, suspended — and anyone when the database is unreachable) gets the tiny gate page and nothing else of the product. ---- */
      let dp; try { dp = decodeURIComponent(path).replace(/[\\/]{2,}/g, '/'); } catch (e) { throw new HttpError(400, 'bad_request'); }   /* decoded + slashes collapsed: the static layer may do the same, so we judge the path the way it would */
      if (/(^|\/)_private(\/|$)/i.test(dp)) throw new HttpError(404, 'not_found');
      if ((dp === '/privacy' || dp === '/terms') && (method === 'GET' || method === 'HEAD')) return legalResponse(dp.slice(1), method, env);
      if (dp === '/index.html' || dp === '/app' || dp === '/app.html') return new Response(null, { status: 308, headers: { location: '/' + url.search, 'cache-control': 'no-store', ...SEC } });
      if (dp === '/') {
        if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'method_not_allowed');
        return serveDoc(request, env, url, method);
      }
      const res = await env.ASSETS.fetch(request);
      const h = new Headers(res.headers);
      Object.entries(SEC).forEach(([k, v]) => h.set(k, v));
      if ((h.get('content-type') || '').includes('text/html')) h.set('content-security-policy', "frame-ancestors 'none'");
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
    }

    /* questions in the bank per subject (+ total), cached a minute per isolate; null when the database does not answer */
    async function healthBank(env) {
      if (healthBankCache && Date.now() - healthBankCache.at < 60000) return healthBankCache.v;
      let v = null;
      try {
        const db = makeDb(env); await limit(db, 'health:bank', 60, 30);
        const counts = (await db.rpc('learn_bank_counts', {})) || {};
        v = { total: 0 }; for (const k of Object.keys(LEARN_SUBJECTS)) v[k] = 0;
        for (const [id, n] of Object.entries(counts)) { const t = LEARN_TOPIC_BY_ID.get(id); if (!t) continue; v[t.subject] += n | 0; v.total += n | 0; }
      } catch (e) { v = null; }
      healthBankCache = { at: Date.now(), v };
      return v;
    }
    if (method === 'GET' && path === '/api/health') {
      const sms = providers[env.SMS_PROVIDER || 'mock']; const ai = pickAi(env, aiProviders);
      const out = {
        ok: true, version: VERSION, time: new Date().toISOString(),
        config: {
          database: !!(env.SUPABASE_URL && env.SUPABASE_SECRET_KEY), appSecret: !!(env.APP_SECRET && String(env.APP_SECRET).length >= 32),
          sms: { provider: env.SMS_PROVIDER || 'mock', configured: !!sms && sms.missing(env).length === 0, live: (env.SMS_PROVIDER || 'mock') !== 'mock' },
          ai: { provider: ai ? ai.name : null, configured: !!ai && ai.missing.length === 0 },
          testPhonesEnabled: String(env.ALLOW_TEST_PHONES) === '1' && !!env.TEST_PHONES,
          telegram: { configured: tgConfigured(env), admins: adminIds(env).size, setupOpen: !!env.SETUP_TOKEN },
          learn: { topics: LEARN_TOPICS.length, generator: !!geminiKey(env) },
          upstreamEgress: egressMode(env),
        },
      };
      /* public callers (and competitors) get liveness only: no provider, model, egress, bank size or admin counts. The full
         view — and the ?ai=1 probe, a real paid model call — needs the engineer header (ENGINEER_TOKEN). */
      const engineer = infraEngineerOkP(request, env);
      if (!engineer) { out.config = { database: out.config.database, appSecret: out.config.appSecret }; }
      if (engineer && env.SUPABASE_URL && env.SUPABASE_SECRET_KEY) out.config.learn.bank = await healthBank(env);
      if (engineer && url.searchParams.get('ai') === '1') out.ai = await geminiProbe(env, fetchImpl, request);
      if (engineer) {                       /* engineer only: today's usage, quotas, what is paused */
        const u = dbConfigured(env) ? await infraUsageP(infraIoP(env, fetchImpl)).catch(() => null) : null;
        out.infra = { day: infraDayP(), defaultTextModel: textModel(env), quota: infraQuotaP(u, infraLimitsP(env), infraMeterP.pending), isolatePending: infraMeterP.pending, usageSource: u ? u.source : null, clientErrorsToday: u ? u.client_errors_today ?? null : null };
      }
      if (url.searchParams.get('deep') === '1') {
        try { const db = makeDb(env); await limit(db, 'health:' + (await hmacHex(secret(env), 'ip|' + clientIp(request))), 60, 20); await db.rpc('ping', {}); out.database = 'reachable'; }
        catch (e) { out.ok = false; out.database = e instanceof HttpError && e.status === 429 ? 'rate_limited' : 'unreachable'; }
      }
      return json(out.ok ? 200 : 503, out);
    }
    if (method === 'GET' && path === '/api/config') {
      const c = cfg(env), ai = pickAi(env, aiProviders), ready = dbConfigured(env) && !!env.APP_SECRET && String(env.APP_SECRET).length >= 32;
      const smsLive = (providers[env.SMS_PROVIDER || 'mock'] || { missing: () => [1] }).missing(env).length === 0 && (env.SMS_PROVIDER || 'mock') !== 'mock';
      const channels = { telegram: ready && tgConfigured(env), sms: !bridged(env) && ready && (smsLive || String(env.ALLOW_TEST_PHONES) === '1') };
      let access = MODES.includes(env.ACCESS_MODE) ? env.ACCESS_MODE : 'waitlist';
      if (ready) { try { access = (await settings(env, makeDb(env))).mode; } catch (e) { /* defaults */ } }
      return json(200, { ok: true, version: VERSION, login: channels.telegram || channels.sms, channels, bot: channels.telegram ? botUsername(env) : null, access: bridged(env) ? 'live' : access, bridge: bridged(env), otpLength: c.otpLength, resendIn: c.cooldown, ai: !!ai && ai.missing.length === 0 });
    }

    /* Telegram calls the webhook without an Origin header, so it is answered before the same-origin rule below. It proves itself with a secret header instead. */
    if (method === 'POST' && path === '/api/telegram/webhook') return telegramWebhook(request, env, url, ctx);
    if (method === 'POST' && path === '/api/telegram/bc-tick') return bcTickRoute(request, env, url, ctx);      /* server-to-server, proves itself with an HMAC header */
    if (method === 'POST' && path === '/api/learn/topup') return learnTopupRoute(request, env, ctx);            /* server-to-server (cron), HMAC header */

    if (method !== 'GET' && method !== 'HEAD') {
      if (!originOk(request, env, url)) throw new HttpError(403, 'bad_origin');
    }
    if (method === 'POST' && path === '/api/client-error') return clientErrorRoute(request, env);
    const db = (path === '/api/ai/chat' && !dbConfigured(env)) ? makeMemDb() : makeDb(env);

    if (method === 'POST' && path === '/api/telegram/setup') return telegramSetup(request, env, db, url);

    if (method === 'POST' && path === '/api/auth/otp/request') {
      const body = await readJson(request, 2048);
      return json(200, await otpRequest(request, env, db, body, 'login', null));
    }
    if (method === 'POST' && path === '/api/auth/otp/verify') {
      const body = await readJson(request, 2048);
      const { r, ih } = await otpVerify(request, env, db, body, 'login', null);
      const s = await startSession(request, env, db, r.user_id, ih);
      await audit(db, 'login_ok', { uid8: String(r.user_id).slice(0, 8), ih, meta: { is_new: !!r.is_new } });
      const ph = normalizePhone(body.phone);
      if (r.is_new && r.status === 'pending' && tgConfigured(env)) await bot.announceSignup(env, db, { id: r.user_id, mask: ph.mask });
      return json(200, { ok: true, isNew: !!r.is_new, user: { phoneMask: ph.mask, status: await effStatus(env, db, r.status) }, csrf: s.csrf }, { 'set-cookie': s.cookie });
    }
    if (method === 'GET' && path === '/api/me') {
      /* ?soft=1 is what the web app uses on every page load: "nobody is signed in" is a normal answer (200), not an error,
         so the browser console stays free of red 401 lines. Everything else keeps the strict 401. */
      if (url.searchParams.get('soft') === '1') {
        const s0 = await getSession(request, env, db);
        return json(200, s0 ? { ok: true, user: await userView(env, db, s0), csrf: s0.csrf, owner: await ownerTag(env, s0) } : { ok: true, user: null });
      }
      const s = await requireAuth(request, env, db, url, false);
      return json(200, { ok: true, user: await userView(env, db, s), csrf: s.csrf, owner: await ownerTag(env, s) });
    }
    if (method === 'POST' && path === '/api/auth/logout') {
      const s = await requireAuth(request, env, db, url, true);
      await db.rpc('session_revoke', { user_id: s.user_id, session_id: s.session_id });
      return json(200, { ok: true }, { 'set-cookie': cookieHeader('', 0) });
    }
    if (method === 'POST' && path === '/api/auth/logout-all') {
      const s = await requireAuth(request, env, db, url, true);
      await db.rpc('session_revoke', { user_id: s.user_id, all: true });
      await audit(db, 'logout_all', { uid8: String(s.user_id).slice(0, 8) });
      return json(200, { ok: true }, { 'set-cookie': cookieHeader('', 0) });
    }
    if (method === 'GET' && path === '/api/sessions') {
      const s = await requireAuth(request, env, db, url, false);
      const list = await db.rpc('sessions_list', { user_id: s.user_id });
      return json(200, { ok: true, sessions: list.map((x) => ({ id: x.id, device: x.device, createdAt: x.created_at, lastSeenAt: x.last_seen_at, current: x.id === s.session_id })) });
    }
    let m;
    if (method === 'DELETE' && (m = path.match(/^\/api\/sessions\/([^/]+)$/))) {
      const s = await requireAuth(request, env, db, url, true);
      if (!UUID.test(m[1])) throw new HttpError(400, 'bad_id');
      const r = await db.rpc('session_revoke', { user_id: s.user_id, session_id: m[1] });
      return json(200, { ok: true, revoked: r.revoked }, m[1] === s.session_id ? { 'set-cookie': cookieHeader('', 0) } : {});
    }
    if (method === 'POST' && path === '/api/account/phone/request') {
      const s = await requireAuth(request, env, db, url, true);
      const body = await readJson(request, 2048);
      return json(200, await otpRequest(request, env, db, body, 'change_phone', s));
    }
    if (method === 'POST' && path === '/api/account/phone/verify') {
      const s = await requireAuth(request, env, db, url, true);
      const body = await readJson(request, 2048);
      const { r, ih } = await otpVerify(request, env, db, body, 'change_phone', s);
      const ns = await startSession(request, env, db, r.user_id, ih);       /* all sessions were revoked in SQL; this device gets a fresh one */
      await audit(db, 'phone_changed', { uid8: String(r.user_id).slice(0, 8), ih });
      return json(200, { ok: true, user: { phoneMask: normalizePhone(body.phone).mask }, csrf: ns.csrf }, { 'set-cookie': ns.cookie });
    }
    if (method === 'POST' && path === '/api/account/delete') {
      const s = await requireAuth(request, env, db, url, true);
      const body = await readJson(request, 512);
      if (body.confirm !== 'DELETE') throw new HttpError(400, 'confirm_required');
      await db.rpc('chats_delete', { user_id: s.user_id }).catch(() => null);      /* the chats table cascades too; this also covers an older schema */
      await db.rpc('account_delete', { user_id: s.user_id });
      return json(200, { ok: true }, { 'set-cookie': cookieHeader('', 0) });
    }
    if (method === 'GET' && path === '/api/sync') {
      const s = await requireAuth(request, env, db, url, false);
      await requireApproved(env, db, s);
      const r = await db.rpc('sync_get', { user_id: s.user_id });
      return json(200, { ok: true, version: r.version, data: r.data, updatedAt: r.updated_at || null });
    }
    if (method === 'PUT' && path === '/api/sync') {
      const s = await requireAuth(request, env, db, url, true);
      await requireApproved(env, db, s);
      const body = await readJson(request, 200 * 1024);
      const ev = body.expectedVersion;
      if (!Number.isInteger(ev) || ev < 0 || !body.data || typeof body.data !== 'object' || Array.isArray(body.data) || depth(body.data) > 8 || Object.keys(body.data).length > 40) throw new HttpError(400, 'bad_sync');
      await limit(db, 'sync:' + s.user_id, 60, 20);
      const r = await db.rpc('sync_put', { user_id: s.user_id, expected_version: ev, data: body.data });
      if (!r.ok) throw new HttpError(409, 'conflict', { version: r.version });
      return json(200, { ok: true, version: r.version });
    }
    if (method === 'POST' && path === '/api/auth/tg/start') { await readJson(request, 256).catch(() => null); return json(200, await tgStart(request, env, db)); }
    if (method === 'POST' && path === '/api/auth/tg/poll') {
      const out = await tgPoll(request, env, db, await readJson(request, 512)); const ck = out._cookie; delete out._cookie;
      return json(200, out, ck ? { 'set-cookie': ck } : {});
    }
    if (method === 'POST' && path === '/api/auth/tg/webapp') {
      const out = await tgWebApp(request, env, db, await readJson(request, 6 * 1024)); const ck = out._cookie; delete out._cookie;
      return json(200, out, ck ? { 'set-cookie': ck } : {});
    }
    if (method === 'POST' && path === '/api/auth/native/exchange') {
      return json(200, await nativeExchange(request, env, db, await readJson(request, 4 * 1024)));
    }
    if (method === 'GET' && path === '/api/panel') {
      const s = await requireAuth(request, env, db, url, false); await requireApproved(env, db, s);
      const g = await db.rpc('panel_get', { user_id: s.user_id });
      return json(200, { ok: true, version: g.version, doc: g.doc, owner: await ownerTag(env, s) });
    }
    if (method === 'PUT' && path === '/api/panel') {
      const s = await requireAuth(request, env, db, url, true); await requireApproved(env, db, s);
      const body = await readJson(request, 64 * 1024);
      const inc = sanitizePanel(body.doc);
      await limit(db, 'panel:' + s.user_id, 60, 30);
      const r = await panelUpdate(db, s.user_id, (cur) => mergePanel(cur, inc));
      return json(200, { ok: true, version: r.version, doc: r.doc, owner: await ownerTag(env, s) });
    }
    if (method === 'POST' && path === '/api/ai/chat') {
      const body = await readJson(request, 24 * 1024);
      return json(200, await aiChat(request, env, db, body));
    }
    /* ---- v16 graphics memory (parts/63-ui.mjs): the «خودکار/سبک» pick + each device's settled graphics tier, kept in the learner state ---- */
    if (path === '/api/learn/ui' && (method === 'GET' || method === 'POST')) {
      const s = await requireAuth(request, env, db, url, method === 'POST'); await requireApproved(env, db, s);
      if (method === 'GET') { const r = await db.rpc('learn_state_get', { user_id: s.user_id }); return json(200, { ok: true, ui: uiView(r && r.data && r.data.ui) }); }
      const body = await readJson(request, 1024);
      uiMerge(null, body, nowMs());                                  /* validate before touching the database */
      await limit(db, 'learn:ui:' + s.user_id, 3600, 60);
      for (let i = 0; i < 4; i++) {
        const r = await db.rpc('learn_state_get', { user_id: s.user_id });
        const S = learnState(r && r.data), ui = uiMerge(S.ui, body, nowMs());
        S.ui = ui;
        const w = await db.rpc('learn_state_put', { user_id: s.user_id, state: S, expected_version: (r && r.version) | 0 });
        if (w && w.ok) return json(200, { ok: true, ui });
      }
      throw new HttpError(409, 'busy');
    }
    /* ---- v17 conversations kept per account on the server (parts/64-chats.mjs): session + live access, CSRF on writes ---- */
    if (path === '/api/chats' || path.startsWith('/api/chats/')) {
      const s = await requireAuth(request, env, db, url, method !== 'GET' && method !== 'HEAD'); await requireApproved(env, db, s);
      return json(200, await chatsRoute({ method, path, url, request, db, s, readJson, limit }));
    }
    /* ---- the learning core: every route needs a session AND live access (no access => 403 not_approved), mutating ones a CSRF token ---- */
    if (path.startsWith('/api/learn/')) {
      const mutating = method !== 'GET' && method !== 'HEAD';
      const s = await requireAuth(request, env, db, url, mutating); await requireApproved(env, db, s);
      const ih = await hmacHex(secret(env), 'ip|' + clientIp(request));
      const out = await learn.route({ method, path, url, request, env, db, s, ctx, readJson, ih });
      if (out === undefined) throw new HttpError(404, 'not_found');
      return json(200, out);
    }
    /* ---- «پروندهٔ من» (parts/58-profile.mjs): onboarding, the student's file and memory. Same gate as the learning core. ---- */
    if (path === '/api/profile' || path.startsWith('/api/profile/')) {
      const mutating = method !== 'GET' && method !== 'HEAD';
      const s = await requireAuth(request, env, db, url, mutating); await requireApproved(env, db, s);
      const out = await prof.route({ method, path, request, env, db, s, readJson });
      if (out === undefined) throw new HttpError(404, 'not_found');
      return json(200, out);
    }
    /* ---- the AI tutor & counselor (parts/63-tutor.mjs): same rules as the learning core — session + live access, CSRF on writes ---- */
    if (path.startsWith('/api/tutor/')) {
      const mutating = method !== 'GET' && method !== 'HEAD';
      const s = await requireAuth(request, env, db, url, mutating); await requireApproved(env, db, s);
      const ih = await hmacHex(secret(env), 'ip|' + clientIp(request));
      const out = await tutor.route({ method, path, url, request, env, db, s, ctx, readJson, ih });
      if (out === undefined) throw new HttpError(404, 'not_found');
      return json(200, out);
    }
    /* ---- Konkur study planner (parts/66-planner.mjs): session + live access, CSRF on writes; always the session's own account ---- */
    if (path === '/api/planner' || path.startsWith('/api/planner/')) {
      const mutating = method !== 'GET' && method !== 'HEAD';
      const s = await requireAuth(request, env, db, url, mutating); await requireApproved(env, db, s);
      const out = await planner.route({ method, path, request, env, db, s, readJson });
      if (out === undefined) throw new HttpError(404, 'not_found');
      return out instanceof Response ? out : json(200, out);   /* the calendar file is a raw response */
    }
    /* ---- bridged platform: premium (Telegram Stars), medals, voice, admin kill switch. Every route: session + LIVE access. ---- */
    /* ---- the cheap "did anything change?" read the platform polls (focus / visibility / every 60 s while visible): ONE session read +
       two small reads in parallel. The app compares `rev` and reloads the heavy views only when it moved (a bot answer, a Stars payment,
       a new medal, the Tehran day rolling over). ---- */
    if (method === 'GET' && path === '/api/pulse') {
      const s = await requireAuth(request, env, db, url, false); await requireApproved(env, db, s);
      const [ls, md, st] = await Promise.all([
        db.rpc('learn_state_get', { user_id: s.user_id }).catch(() => null),
        s.tg_id ? db.rpc('caspier_member_medals', { tg_id: s.tg_id }).catch(() => null) : Promise.resolve(null),
        settings(env, db)]);
      const S = learnState(ls && ls.data), now = nowMs();
      const view = {
        premium: { active: !!s.premium_active, until: s.premium_until || null },
        streak: { current: (S.streak && S.streak.current) | 0, best: (S.streak && S.streak.best) | 0 },
        attempts: S.attempts | 0, correct: S.correct | 0, studyMinutes: S.studyMinutes | 0, exams: (S.exams && S.exams.count) | 0,
        medalCount: (md && md.count) | 0, learnVersion: (ls && ls.version) | 0,
        limits: aiLimitsFor(env, st, !!s.premium_active), ai: st.ai, day: tehranToday(now) };
      const rev = (await sha256Hex(JSON.stringify(view))).slice(0, 16);
      return json(200, { ok: true, rev, ...view, next: 60 });
    }
    if (method === 'GET' && path === '/api/premium') {
      const s = await requireAuth(request, env, db, url, false); await requireApproved(env, db, s);
      if (!s.tg_id) throw new HttpError(403, 'not_approved', { status: 'rejected' });
      const trial = await db.rpc('caspier_premium_grant_trial', { tg_id: s.tg_id });             /* idempotent: grants once, then just reports */
      const [st, md] = await Promise.all([db.rpc('caspier_premium_status', { tg_id: s.tg_id }), db.rpc('caspier_member_medals', { tg_id: s.tg_id })]);
      const k = STARS(env), pick = pickAi(env, aiProviders);
      return json(200, { ok: true,
        premium: { active: !!(st && st.active), until: (st && st.premium_until) || null, paidCount: (st && st.paid_count) || 0 },
        trial: { granted: !!(st && st.trial_granted), days: (st && st.trial_days) || null, until: (st && st.trial_until) || null, justGranted: !!(trial && trial.granted) },
        medals: medalView(md && md.medals), medalCount: (md && md.count) || 0,
        price: { stars: k.price, days: k.days, currency: 'XTR' },
        ai: { chat: !!pick && !pick.missing.length, voice: !!pick && pick.name === 'gemini' && !pick.missing.length, tts: !!(ttsModel(env) && geminiKey(env)) },
        limits: aiLimitsFor(env, await settings(env, db), !!s.premium_active),
        isAdmin: isAdminId(env, s.tg_id) });
    }
    if (method === 'POST' && path === '/api/premium/invoice') {
      const s = await requireAuth(request, env, db, url, true); await requireApproved(env, db, s);   /* offered ONLY to access holders */
      if (!s.tg_id) throw new HttpError(403, 'not_approved', { status: 'rejected' });
      await readJson(request, 256).catch(() => null);
      if (!env.TELEGRAM_BOT_TOKEN) throw new HttpError(503, 'telegram_not_configured');
      await limit(db, 'stars:inv:' + s.tg_id, 600, 10);
      const k = STARS(env);
      const r = await tgCall(env, fetchImpl, sleep, 'createInvoiceLink', {
        title: 'پرمیوم کاسپیر — ' + learnFa(k.days) + ' روز', description: 'دسترسی پرمیوم پلتفرم یادگیری کاسپیر برای ' + learnFa(k.days) + ' روز (روی اشتراک فعلیت اضافه می‌شه). پشتیبانی پرداخت: /paysupport',
        payload: premiumPayload(s.tg_id, k.days, k.price), provider_token: '', currency: 'XTR', prices: [{ label: 'پرمیوم ' + learnFa(k.days) + ' روزه', amount: k.price }] });
      if (!r.ok || typeof r.result !== 'string') { log('stars_invoice_failed', { code: r.code }); throw new HttpError(502, 'invoice_failed', { message: 'ساخت صورتحساب انجام نشد. کمی بعد دوباره امتحان کن.' }); }
      await audit(db, 'stars_invoice', { uid8: String(s.user_id).slice(0, 8) });
      return json(200, { ok: true, link: r.result, slug: invoiceSlug(r.result), stars: k.price, days: k.days });
    }
    if (method === 'POST' && path === '/api/ai/voice') {
      const s = await requireAuth(request, env, db, url, true); await requireApproved(env, db, s);
      const body = await readJson(request, VOICE_MAX_B64_WAV + 8192);
      const mime = String(body.mime || ''), b64 = typeof body.audio === 'string' ? body.audio : '';
      const maxB64 = /^audio\/(x-)?wav$/i.test(mime) ? VOICE_MAX_B64_WAV : VOICE_MAX_B64, live = body.live === true, history = live ? voiceHistory(body.history) : [];
      if (!VOICE_MIME.test(mime) || b64.length < 200 || b64.length > maxB64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new HttpError(400, 'bad_audio', { message: AI_MSG.bad_audio });
      /* latency: the gate reads and the two quota writes run side by side (each is a database round trip) */
      const [ov, st] = await Promise.all([adminOv(env, db), settings(env, db)]);
      const c = cfg(ovEnv(env, ov)), pick = pickAi(env, aiProviders);
      if (!st.ai || !pick || pick.name !== 'gemini' || pick.missing.length) throw new HttpError(503, 'ai_disabled', { message: AI_MSG.ai_disabled });
      const vOv = ovUserLimit(ov, s.tg_id, 'voice');
      const quota = await Promise.allSettled([limit(db, 'ai:v:' + s.user_id, 86400, vOv !== null ? vOv : s.premium_active ? c.voicePremium : c.voiceUser), limit(db, 'ai:all', 86400, c.aiGlobal)]);
      if (quota[0].status === 'rejected') { const e = quota[0].reason; if (e instanceof HttpError && e.status === 429) throw new HttpError(429, 'rate_limited', { ...e.extra, message: AI_MSG.rate_limited }); throw e; }
      if (quota[1].status === 'rejected') throw quota[1].reason;
      const rel = await aiSched.acquire(s.user_id);
      const t = timeout(25000); let out;
      try { out = await geminiVoice({ env, fetchImpl, system: PERSONA.LLM_SYS + '\n\n' + AI_IDENTITY + '\n\n' + AI_GUARD_SYS, mime, b64, signal: t.signal, history, live }); }
      catch (e) { out = { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'network' }; } finally { t.done(); rel(); }
      if (!out.ok) { log('ai_voice_failed', { error: out.error }); throw aiFail(out.error); }
      { const cr = tcCrisis(out.transcript || ''); if (cr.level === 'high') { await db.rpc('tutor_flag_add', {}).catch(() => null); log('tutor_crisis', { kind: cr.kind, via: 'voice' }); return json(200, { ok: true, transcript: aiGuardOutput(cleanText(out.transcript, 1200)), text: TC_CRISIS_REPLY, crisis: true }); } }
      return json(200, { ok: true, transcript: aiGuardOutput(cleanText(out.transcript, 1200)), text: aiGuardOutput(cleanText(brandSafe(out.answer), 1800)) });
    }
    /* ---- fast live voice (parts/56-voice-fast.mjs): raw audio up, streamed sentences + speech down ----
       request  application/octet-stream: [meta length u32 BE][meta JSON {mime, history, tts}][audio bytes] (no base64 on the way up)
       response application/octet-stream frames (vfFrame): JSON events {t:'heard'|'say'|'done'|'error'} + raw PCM audio per sentence.
       Same gates, quota (one voice turn) and fair queue as /api/ai/voice; an upstream failure BEFORE the first event answers JSON
       like every other route, so the app falls back to the classic path. */
    if (method === 'POST' && path === '/api/ai/voice-warm') {                  /* the live screen opened: warm the isolate, the gates and the egress */
      const s = await requireAuth(request, env, db, url, true); await requireApproved(env, db, s);
      await Promise.all([settings(env, db).catch(() => null), adminOv(env, db).catch(() => null)]);
      const ns = env.GEMINI_EGRESS;
      if (ns && typeof ns.get === 'function' && Date.now() - vfWarmAt > 30000) {
        vfWarmAt = Date.now();
        const w = Promise.all([0, 1, 2, 3].map((i) => ns.get(ns.idFromName(EGRESS_PREFIX + i), { locationHint: EGRESS_HINT }).fetch('https://gemini-egress/__egress/health').then((r) => r.body && r.body.cancel()).catch(() => null)));
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(w);
      }
      return json(200, { ok: true, vad: { hangoverMs: vfVadHangover(env) }, tts: vfTtsModels(env).length > 0, live: { on: vlOn(env), hangoverMs: vlOn(env) ? vlSilence(env) + 100 : 0 } });
    }
    /* ---- realtime live voice (parts/56-voice-live.mjs): ticket (all gates + one voice turn), then the WebSocket handed to the relay ---- */
    if (method === 'POST' && path === '/api/ai/voice-live-ticket') {
      const s = await requireAuth(request, env, db, url, true); await requireApproved(env, db, s);
      const body = await readJson(request, 2048).catch(() => ({}));
      if (body && body.prev && typeof body.prev === 'object') {
        const n = (v) => Math.max(0, Math.min(60000, parseInt(v, 10) || 0));
        log('voice_live_client', { ok: body.prev.ok === true, first_audio: n(body.prev.first_audio), ready: n(body.prev.ready), path: body.prev.path === 'live' ? 'live' : 'stream' });
      }
      if (!vlOn(env)) return json(200, { ok: true, live: false });
      const [ov, st] = await Promise.all([adminOv(env, db), settings(env, db)]);
      const c = cfg(ovEnv(env, ov)), pick = pickAi(env, aiProviders);
      if (!st.ai || !pick || pick.name !== 'gemini' || pick.missing.length) throw new HttpError(503, 'ai_disabled', { message: AI_MSG.ai_disabled });
      const vOv = ovUserLimit(ov, s.tg_id, 'voice');
      const quota = await Promise.allSettled([limit(db, 'ai:v:' + s.user_id, 86400, vOv !== null ? vOv : s.premium_active ? c.voicePremium : c.voiceUser), limit(db, 'ai:all', 86400, c.aiGlobal)]);
      if (quota[0].status === 'rejected') { const e = quota[0].reason; if (e instanceof HttpError && e.status === 429) throw new HttpError(429, 'rate_limited', { ...e.extra, message: AI_MSG.rate_limited }); throw e; }
      if (quota[1].status === 'rejected') throw quota[1].reason;
      return json(200, { ok: true, live: true, url: '/api/ai/voice-live?t=' + encodeURIComponent(await vlTicket(env, s.user_id, nowMs())), hangoverMs: vfVadHangover(env) });
    }
    if (method === 'GET' && path === '/api/ai/voice-live') {
      if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') throw new HttpError(426, 'upgrade_required');
      const org = request.headers.get('origin') || '';
      if (org && org !== url.origin) throw new HttpError(403, 'bad_origin');
      if (!vlOn(env)) throw new HttpError(503, 'live_off');
      const v = await vlVerify(env, url.searchParams.get('t'), nowMs());
      if (!v.ok) throw new HttpError(401, v.code);
      const system = VF_SPOKEN_SYS + '\n\n' + AI_GUARD_SYS;
      let res;
      try { res = await vlStub(env, v.uid).fetch('https://gemini-egress/__live', { headers: { upgrade: 'websocket', 'x-caspier-live': vlConfig(env, system, 'app') } }); }
      catch (e) { log('voice_live_failed', { error: 'egress_unreachable' }); throw new HttpError(503, 'live_unreachable'); }
      if (res.status !== 101 || !res.webSocket) { log('voice_live_failed', { error: res.headers.get('x-caspier-egress-error') || 'http_' + res.status }); throw new HttpError(503, 'live_unavailable'); }
      return res;
    }
    if (method === 'POST' && path === '/api/ai/voice-stream') {
      const tIn = Date.now();
      const s = await requireAuth(request, env, db, url, true); await requireApproved(env, db, s);
      if (!/^application\/octet-stream\b/i.test(request.headers.get('content-type') || '')) throw new HttpError(415, 'unsupported_media_type');
      const maxBytes = Math.ceil(VOICE_MAX_B64_WAV * 3 / 4) + 16384;
      if (parseInt(request.headers.get('content-length') || '0', 10) > maxBytes) throw new HttpError(413, 'too_large');
      const raw = new Uint8Array(await request.arrayBuffer());
      if (raw.length > maxBytes || raw.length < 8) throw new HttpError(400, 'bad_audio', { message: AI_MSG.bad_audio });
      const metaLen = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0);
      if (metaLen > 16384 || 4 + metaLen > raw.length) throw new HttpError(400, 'bad_audio', { message: AI_MSG.bad_audio });
      let meta = null; try { meta = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + metaLen))); } catch (e) { meta = null; }
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new HttpError(400, 'bad_json');
      const mime = String(meta.mime || ''), audio = raw.subarray(4 + metaLen);
      const maxAudio = /^audio\/(x-)?wav$/i.test(mime) ? Math.ceil(VOICE_MAX_B64_WAV * 3 / 4) : Math.ceil(VOICE_MAX_B64 * 3 / 4);
      if (!VOICE_MIME.test(mime) || audio.length < 150 || audio.length > maxAudio) throw new HttpError(400, 'bad_audio', { message: AI_MSG.bad_audio });
      /* latency: the gate reads and the two quota writes run side by side (each is a database round trip) */
      const [ov, st] = await Promise.all([adminOv(env, db), settings(env, db)]);
      const c = cfg(ovEnv(env, ov)), pick = pickAi(env, aiProviders);
      if (!st.ai || !pick || pick.name !== 'gemini' || pick.missing.length) throw new HttpError(503, 'ai_disabled', { message: AI_MSG.ai_disabled });
      const vOv = ovUserLimit(ov, s.tg_id, 'voice');
      const quota = await Promise.allSettled([limit(db, 'ai:v:' + s.user_id, 86400, vOv !== null ? vOv : s.premium_active ? c.voicePremium : c.voiceUser), limit(db, 'ai:all', 86400, c.aiGlobal)]);
      if (quota[0].status === 'rejected') { const e = quota[0].reason; if (e instanceof HttpError && e.status === 429) throw new HttpError(429, 'rate_limited', { ...e.extra, message: AI_MSG.rate_limited }); throw e; }
      if (quota[1].status === 'rejected') throw quota[1].reason;
      const tGate = Date.now() - tIn;
      if (meta.prev && typeof meta.prev === 'object') log('voice_fast_client', { first_audio: Math.max(0, Math.min(60000, parseInt(meta.prev.client_first_audio, 10) || 0)), server_first_audio: Math.max(0, Math.min(60000, parseInt(meta.prev.server_first_audio, 10) || 0)) });
      const rel = await aiSched.acquire(s.user_id);
      const t = timeout(30000);
      const { readable, writable } = new TransformStream();
      const wr = writable.getWriter();
      const put = (u8) => { wr.write(u8).catch(() => {}); };
      let started; const first = new Promise((r) => { started = r; });
      const system = VF_SPOKEN_SYS + '\n\n' + AI_GUARD_SYS;
      const turn = vfTurn({
        call: (u, init) => geminiFetchChain(env, fetchImpl, u, init), env, system, history: voiceHistory(meta.history),
        audio: { mime, b64: vfBytesToB64(audio) }, tts: meta.tts !== false, signal: t.signal,
        guard: (x) => aiGuardOutput(brandSafe(String(x || '')), system),
        crisis: (tr) => { const cr = tcCrisis(tr); if (cr.level !== 'high') return null; log('tutor_crisis', { kind: cr.kind, via: 'voice_stream' }); db.rpc('tutor_flag_add', {}).catch(() => null); return TC_CRISIS_VOICE; },
        waitUntil: ctx && typeof ctx.waitUntil === 'function' ? (p) => ctx.waitUntil(p) : null,
        emit: (ev) => { started(); put(ev.t === 'audio' && ev.pcm ? vfAudioFrame(ev.i, ev.rate, ev.pcm) : vfJsonFrame(ev)); },
      }).catch(() => ({ ok: false, error: 'network' }));
      const early = await Promise.race([first.then(() => null), turn]);
      if (early && !early.ok) {
        t.done(); rel(); wr.close().catch(() => {});
        log('ai_voice_stream_failed', { error: early.error || 'http', http: early.res ? early.res.status : 0 });
        throw aiFail(early.res ? await geminiError(early.res) : early.error);
      }
      const finish = turn.then((out) => {
        if (out.ok) put(vfJsonFrame({ t: 'done', transcript: out.transcript, chunks: out.chunks, ms: { ...out.ms, gate: tGate } }));
        else put(vfJsonFrame({ t: 'error', message: AI_MSG.ai_unavailable }));
        log('voice_fast', { ok: !!out.ok, gate: tGate, first_text: out.ms ? out.ms.first_text : 0, first_audio: out.ms ? out.ms.first_audio : 0, total: out.ms ? out.ms.total : 0, chunks: out.chunks || 0, cached: out.cached || 0 });
      }).finally(() => { t.done(); rel(); wr.close().catch(() => {}); });
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(finish);
      return new Response(readable, { status: 200, headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store, no-transform', 'x-caspier-voice': 'stream', ...SEC } });
    }
    if (method === 'POST' && path === '/api/ai/tts') {
      const s = await requireAuth(request, env, db, url, true); await requireApproved(env, db, s);
      const body = await readJson(request, 4096);
      if (!ttsModel(env) || !geminiKey(env) || !(await settings(env, db)).ai) throw new HttpError(503, 'tts_off', { message: AI_MSG.tts_off });
      const text = cleanText(body.text, 900); if (!text) throw new HttpError(400, 'bad_request');
      const tov = await adminOv(env, db), tc = cfg(ovEnv(env, tov)), tUser = ovUserLimit(tov, s.tg_id, 'tts');
      await limit(db, 'ai:tts:' + s.user_id, 86400, tUser !== null ? tUser : s.premium_active ? tc.ttsPremium : tc.ttsDaily); await limit(db, 'ai:all', 86400, tc.aiGlobal);
      const rel = await aiSched.acquire(s.user_id);
      const t = timeout(25000); let out;
      try { out = await geminiTts({ env, fetchImpl, text, signal: t.signal }); } catch (e) { out = { ok: false, error: 'network' }; } finally { t.done(); rel(); }
      if (!out.ok) { log('ai_tts_failed', { error: out.error }); throw aiFail(out.error); }
      return json(200, { ok: true, mime: 'audio/wav', audio: out.wav });
    }
    if (method === 'POST' && path === '/api/admin/ai') {           /* kill switch for admins (ADMIN_TG_IDS), from inside the platform */
      const s = await requireAuth(request, env, db, url, true); await requireApproved(env, db, s);
      if (!s.tg_id || !isAdminId(env, s.tg_id)) throw new HttpError(403, 'forbidden');
      const body = await readJson(request, 256);
      if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'bad_request');
      await setSetting(env, db, 'ai_enabled', body.enabled, 'tg:' + s.tg_id);
      await audit(db, 'ai_switch', { uid8: String(s.user_id).slice(0, 8), meta: { enabled: body.enabled } });
      return json(200, { ok: true, enabled: body.enabled });
    }
    throw new HttpError(404, 'not_found');
  }

  /* POST /api/client-error — an uncaught error in the platform page (deduplicated in the page, scrubbed here). Same-origin only (checked
     above), no session needed, rate limited per network, one log line per kind every 10 minutes, counted for the admin stats. */
  async function clientErrorRoute(request, env) {
    const body = await readJson(request, 4096);
    const e = infraClientErrorP(body);
    const fp = (await sha256Hex('cerr|' + e.kind + '|' + e.message + '|' + e.source + '|' + e.line)).slice(0, 32);
    const now = nowMs();
    if (!dbConfigured(env)) return json(202, { ok: true });
    const db = makeDb(env);
    const ih = await hmacHex(secret(env), 'ip|' + clientIp(request));
    await limit(db, 'cerr:ip:' + ih, 3600, 30);
    if (!infraErrSeenP.has(fp) || now - infraErrSeenP.get(fp) > 600000) {
      if (infraErrSeenP.size > 500) infraErrSeenP.clear();
      infraErrSeenP.set(fp, now);
      log('client_error', { fp: fp.slice(0, 12), kind: e.kind, message: e.message, source: e.source, line: e.line, build: e.build });
    }
    try { await db.rpc('infra_client_error_add', { fp, kind: e.kind, message: e.message, source: e.source, line: e.line, col: e.col, build: e.build, day: infraDayP(now) }); }
    catch (err) { await db.rpc('rate_hit', { key: 'cerr:all:d' + infraDayP(now), window_seconds: TEHRAN_DAY_WIN, limit: 1000000000 }).catch(() => null); }   /* SQL not run yet: still counted */
    return json(202, { ok: true });
  }

  return {
    async fetch(request, env, ctx) {
      infraCountP('app.req');
      if (ctx && typeof ctx.waitUntil === 'function' && dbConfigured(env) && infraFlushDueP()) { try { ctx.waitUntil(infraFlushP(infraIoP(env, fetchImpl)).catch(() => null)); } catch (e) { /* metering only */ } }
      /* Cloudflare Pages has no timer, so housekeeping rides on real traffic: about one POST in 400 also clears expired codes, sessions and counters
         (the function is idempotent and cheap). Failure is ignored; the optional pg_cron script in db/ does the same on a schedule. */
      if (ctx && typeof ctx.waitUntil === 'function' && request.method === 'POST' && dbConfigured(env) && randomInt(400) === 0) {
        try { ctx.waitUntil(makeDb(env).rpc('purge_expired', {}).catch(() => null)); ctx.waitUntil(makeDb(env).rpc('admin_bc_purge', {}).catch(() => null)); ctx.waitUntil(makeDb(env).rpc('learn_purge', {}).catch(() => null)); } catch (e) { /* housekeeping only */ }
      }
      try { return await handle(request, env, ctx); }
      catch (e) {
        if (e instanceof HttpError) return json(e.status, { ok: false, error: e.code, ...e.extra }, e.extra && e.extra.retryAfter ? { 'retry-after': String(e.extra.retryAfter) } : {});
        log('error', { kind: e instanceof DbError ? e.message : (e && e.name) || 'Error' });   /* never the message of unknown errors: it could carry data */
        if (e instanceof DbError && /_(network|timeout|circuit|429|502|503|504|520|522|524)$/.test(e.message)) {
          return json(503, { ok: false, error: 'busy', retryAfter: 3, message: 'کاسپیر یه لحظه شلوغه؛ چند ثانیه دیگه خودش دوباره امتحان می‌کنه 🙏' }, { 'retry-after': '3' });
        }
        return json(500, { ok: false, error: 'server_error' });
      }
    },
  };
}

const app = createApp();
export default { fetch: (request, env, ctx) => app.fetch(request, env, ctx) };
export { tehranDayWindow, TEHRAN_DAY_WIN, LEARN_TOPICS, LEARN_SUBJECTS, LEARN_LETTERS, learnNorm, learnStemHash, learnValidate, learnState, learnApply, learnScoreExam, learnSchedule, learnDiagnose, learnHomeView, learnMistakesView, learnBrief, learnSubjectScope, learnPublicQ, learnGenerateBatch, LEARN_GEN_SCHEMA, CASPIER_MEDALS, medalView, trialDaysFor, premiumPayload, parsePremiumPayload, invoiceSlug, pcmToWavB64, bridged, legacyStandalone, STARS, geminiVoice, geminiTts, voiceHistory, ttsModel, VOICE_LIVE_STYLE, VOICE_MAX_B64, VOICE_MAX_B64_WAV, bcParseMessage, bcParseFilterText, bcCleanFilter, bcDescribe, bcRender, bcClassify, bcView, createBroadcaster, createBroadcastConsole, BC_CFG, brainRoute, brainNorm, createApp, normalizePhone, cfg, VERSION, deid, cleanText, deviceLabel, toJalali, fromJalali, jalaliLabel, parseDateFa, daysUntil, tehranToday, validIso,
  brandSafe, AI_IDENTITY, DEFAULT_TEXT_MODEL, textModel, aiqNormP, aiqEligibleP, aiqKeyP, aiqScopeP, infraScrubP, infraClientErrorP, infraQuotaP, infraLimitsP, infraFlushP, infraCountP, INFRA_FA, geminiFetch, geminiProbe, egressMode, egressErrorInfo, egressIsRegion, egressSign, geminiError,
  verifyInitData, sanitizePanel, mergePanel, panelBrief, planText, progressText, splitText, tgWebhookSecret, contactToPhone };
export { EX_KONKUR, EX_FINALS, exMockPlan, exSign, exVerify, exMockScore, exTaraz, exRankBand, exStrategy, exStrategyFromState, exCauses, exBestHour, exWeekCompare, exAnalytics, exAbilityLabel, exTarget, exDueConcept, exReviewPlan, exFinalPlan, exFinalValidate, exFinalScore, exSeal, exOpen, learnElo, learnStatsAdd, learnStatsOf, LEARN_ELO_DIFF };
export { AGR_ACTIONS, AGR_SCREENS, AGR_PARAMS, AGR_GROUPS, agrResolve, agrToolDecls, agrProductMap, agrNavIntent, agrNeedsMap, agrValidate, agrAllowed, agrIsOwner, agrSolutionSteps };
export { createAiSched, guardRequestLimited };
export { RK_DATA, RK_MIN_MOCKS, RK_MIN_Q, rkReport, rkText, rkEstimate, rkMockRows, rkMoves, rkRankAt, rkInterp, rkRound, rkGpa };
export { ttsStyle, ttsPrompt, ttsClean, vfTtsClean, vfTtsPrompt, TTS_STYLE_DEFAULT };
export { vlTicket, vlVerify, vlConfig, vlOn, vlModel, vlSilence, VL_MODEL_DEFAULT };
export { vfCleanPcm, vfSplitter, vfSseText, vfTurn, vfTts, vfTtsModels, vfModel, vfVadHangover, vfWav, vfFrame, vfJsonFrame, vfAudioFrame, vfSpeakable, VF_SEP, VF_SPOKEN_SYS, VF_MODEL_DEFAULT, VF_TTS_DEFAULT };
export { BANK_SKILLS, BANK_GEN_PROPS, BANK_REVIEW_SCHEMA, bankFixFa, bankLint, bankKeyCheck, bankOptionNamed, bankSim, bankNearDup, bankPro, bankCompose, bankReview, bankPrepare, bankSolution, bankTutorFocus, bankAdaptTarget, bankChapterRef };
export { curNorm, curCite, curTargetCite, curGroundingText, curGenerateBatch, curContext, createCurriculum, CUR_SUBJECT_FA, CUR_REPORT_REASONS, CUR_VERIFY_SCHEMA };
export { LM_GRADES, LM_STREAMS, LM_TARGETS, LM_CUR_SUBJECTS, lmProfile, lmProfilePatch, lmApplyPatch, lmOnboarded, lmNeedsOnboarding, lmDefaultExamDate, lmGrades, lmScopeTopics, lmScopeSubjects, lmScopeBooks, lmLabel, lmSubjectLabel, lmMemText, lmMemItem, lmMemAdd, lmChatFacts, lmRows, lmAbility, lmForgetting, lmRetune, lmHabits, lmRankTopics, lmWeekPlan, lmNightly, lmAiEligible, lmValidConsolidation, lmConsolidatePrompt, lmConsolidateLine, lmParseConsolidation, lmPromptSummary, lmFileView, lmNightWindow, lmJalaliToGregorian, createProfile };
export { createPlanner, PLANNER_MSG, wbPulses, wbAddPulse, wbAssess, wbBreathPlan, wbBreathText, wbExamText, wbWorryText, wbCalmMock, wbShareCard, kqGoal, kqBalance, kqIcs, kqReport, kqGoalIn, tcNorm, tcCrisis, tcJustTell, tcDistress, tcPlaceNext, tcPlaceResult, tcPlaceTotal, tcWeekPlan, tcWeekAdjust, tcWeekStart, tcReviewQueue, tcInterleave, tcCoachPlan, tcPlanLines, tcLessonClean, tcLessonPrompt, TC_CRISIS_REPLY, TC_CRISIS_VOICE, TC_SOCRATIC_SYS, TC_REVEAL_SYS, TC_COUNSEL_SYS, tutorProfile, createTutor };
export { uiView, uiMerge, UI_MAX_DEV, UI_TOURS };
export { chatsRoute, chatClean, chatView, CHAT_LIM, DbError, HttpError };
export { impNormalizeProvenance, impValidateBatch, impAllocateByBlueprint };
export { ACA_PREREQS, acaDiagnosePrerequisites, ACA_TRAPS, acaAnalyzeTrap };
export { PQ_TIERS, pqClassify, pqBudgetCheck, pqObserve, pqValidateDiagram, pqBuildOfflinePack, pqRouteModel, pqCacheKey };
export { wbGentleFollowupMark, wbGentleFollowupDue, wbSegmentedExam, wbDetectTilt, wbCalibrateConfidence, kqScorecardReport, kqLivePace };
export { lmSummarizeSession, lmVaultView };
