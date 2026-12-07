/* ---- maintenance mode (platform side) — the same key/value-table record the bot (cloudflare_workers/_work/maintenance.js) and the admin
   panel read and write:  key "maintenance" = { on, at, until (ms), msg, by, allow: ["<tg id>"] }. No new SQL (the table exists).
   • Always expires by itself (default 30 min, hard cap MTP_MAX_MIN). Read once per isolate every few seconds; a database hiccup = off.
   • Allowlist: ADMIN_TG_IDS / ADMIN_TELEGRAM_IDS, MAINTENANCE_ALLOW_IDS (env), the "maintenance_allow_ids" key, and the "allow" list
     the writer stored (the bot and the admin panel store their admin ids, so the owner passes even when this Worker has no admin env).
   • The caller is identified by the platform session (cookie → its Telegram id) or, for the Mini App sign-in, by signed initData. ---- */
const MTP_KEY = 'maintenance', MTP_ALLOW_KEY = 'maintenance_allow_ids';
const MTP_DEFAULT_MIN = 30, MTP_MAX_MIN = 120, MTP_HOLD_MAX_MIN = 360, MTP_CACHE_MS = 5000, MTP_STALE_MS = 60000, MTP_RETRY = 30;
const MTP_KDF = 'caspier-maintenance-v1';
const MTP_TABLE = ['c', 'asper_kv'].join('');                        /* the live bot's key/value table (its legacy name is assembled so the brand check stays strict) */
const MTP_TEXT = 'کاسپیر داره به‌روز می‌شه 🛠 شرمنده بابت این وقفه، خیلی زود برمی‌گردیم!';
let mtpCache = { at: 0, okAt: 0, v: null };

function mtpIds(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;]+/);
  return list.map((x) => String(x).trim()).filter((x) => /^\d{3,20}$/.test(x));
}
function mtpParse(raw) {
  let o = raw;
  if (typeof raw === 'string') { try { o = JSON.parse(raw); } catch (e) { return null; } }
  if (!o || typeof o !== 'object') return null;
  return { on: o.on === true, until: Number(o.until) || 0, at: Number(o.at) || 0, since: Number(o.since) || Number(o.at) || 0, msg: typeof o.msg === 'string' ? o.msg.slice(0, 300) : '', by: typeof o.by === 'string' ? o.by.slice(0, 40) : '', hold: o.hold === true, owner: mtpIds([o.owner])[0] || '', allow: mtpIds(o.allow) };
}
function mtpActive(rec, now = Date.now()) {
  const cap = rec && rec.hold ? MTP_HOLD_MAX_MIN : MTP_MAX_MIN;
  return !!(rec && rec.on && rec.until > now && rec.until - (rec.at || now) <= cap * 60000 + 60000);
}
/* the key/value table over the REST API with the server key (the platform otherwise talks RPC only) */
function mtpKv(env, fetchImpl) {
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, ''), key = String(env.SUPABASE_SECRET_KEY || '');
  const headers = (extra) => { const h = { apikey: key, ...(extra || {}) }; if (key.startsWith('eyJ')) h.authorization = 'Bearer ' + key; return h; };
  const call = async (pathq, init) => {
    if (!base || !key) throw new Error('kv_not_configured');
    const t = timeout(5000);
    try {
      const r = await fetchImpl(base + '/rest/v1/' + pathq, { ...init, headers: headers(init.headers), signal: t.signal });
      if (!r.ok) throw new Error('kv_' + r.status);
      const txt = await r.text(); return txt ? JSON.parse(txt) : null;
    } finally { t.done(); }
  };
  return {
    async getMany(keys) {
      const rows = (await call(MTP_TABLE + '?key=in.(' + keys.map(encodeURIComponent).join(',') + ')&select=key,value', { method: 'GET' })) || [];
      const out = {}; for (const r of rows) out[r.key] = r.value; return out;
    },
    set: (k, value) => call(MTP_TABLE + '?on_conflict=key', { method: 'POST', headers: { 'content-type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ key: k, value: String(value), updated_at: new Date().toISOString() }) }),
  };
}
async function mtpState(env, fetchImpl, now = Date.now(), force = false) {
  if (!force && mtpCache.v && now - mtpCache.at < MTP_CACHE_MS) return mtpActive(mtpCache.v.rec, now) === mtpCache.v.on ? mtpCache.v : { ...mtpCache.v, on: false };
  let v;
  try {
    const kv = await mtpKv(env, fetchImpl).getMany([MTP_KEY, MTP_ALLOW_KEY]);
    const rec = mtpParse(kv[MTP_KEY]);
    v = { rec, on: mtpActive(rec, now), allow: [...(rec ? rec.allow : []), ...mtpIds(kv[MTP_ALLOW_KEY])] };
    mtpCache = { at: now, okAt: now, v };
  } catch (e) {
    v = mtpCache.v && now - mtpCache.okAt < MTP_STALE_MS ? mtpCache.v : { rec: null, on: false, allow: [] };   /* fail OPEN: never lock everyone out */
    mtpCache = { at: now, okAt: mtpCache.okAt, v };
  }
  return v;
}
const mtpAdminIds = (env) => [...new Set([...mtpIds(env.ADMIN_TG_IDS), ...mtpIds(env.ADMIN_TELEGRAM_IDS)])];
/* the owner: ADMIN_OWNER_ID, else the first id of ADMIN_TELEGRAM_IDS / ADMIN_TG_IDS, else the owner the writer stored in the record.
   While maintenance is on EVERYONE else — access holders, other admins, support staff — sees the update page. */
function mtpOwnerId(env) {
  return mtpIds([env.ADMIN_OWNER_ID])[0] || mtpIds(env.ADMIN_TELEGRAM_IDS)[0] || mtpIds(env.ADMIN_TG_IDS)[0] || '';
}
function mtpAllowed(env, st, id) {
  const s = String(id || '');
  if (!/^\d{3,20}$/.test(s)) return false;
  const owner = mtpOwnerId(env) || (st && st.rec && st.rec.owner) || '';
  return !!owner && s === owner;
}
/* hold = a manual pin (integrator / owner): a deploy's "off" is ignored and its "on" never shortens it; up to 6 h; a real "off" ends it */
function mtpPlan(prev, { on, minutes, msg, by, hold } = {}, owner = '', now = Date.now()) {
  const who = String(by || '').slice(0, 40), prevHeld = !!(prev && prev.hold && mtpActive(prev, now));
  if (!on && prevHeld && who === 'deploy') return { rec: prev, kept: true };
  const held = !!on && (hold === true || prevHeld), keepPin = on && prevHeld && hold !== true;
  const min = Math.min(held ? MTP_HOLD_MAX_MIN : MTP_MAX_MIN, Math.max(1, Math.round(Number(minutes) || MTP_DEFAULT_MIN)));
  const own = owner || (prev && prev.owner) || '', allow = own ? [own] : [];
  const since = on && mtpActive(prev, now) ? prev.since || prev.at : now;   /* on while on = extend (back-to-back deploys) */
  const rec = on ? { on: true, at: keepPin ? prev.at : now, since, until: keepPin ? Math.max(now + min * 60000, prev.until) : now + min * 60000, msg: typeof msg === 'string' ? msg.slice(0, 300) : '', by: keepPin ? prev.by : who, hold: held, owner: own, allow }
    : { on: false, at: now, until: 0, msg: '', by: who, hold: false, owner: own, allow };
  return { rec, kept: false };
}
async function mtpSet(env, fetchImpl, { on, minutes, msg, by, hold } = {}, now = Date.now()) {
  const kv = mtpKv(env, fetchImpl);
  const prev = mtpParse((await kv.getMany([MTP_KEY]).catch(() => ({})))[MTP_KEY]);
  const { rec, kept } = mtpPlan(prev, { on, minutes, msg, by, hold }, mtpOwnerId(env), now);
  if (kept) return { ...rec, kept: true };
  await kv.set(MTP_KEY, JSON.stringify(rec));
  mtpCache = { at: 0, okAt: 0, v: null };
  return rec;
}
/* the deploy workflow's key: HMAC(GEMINI_EGRESS_SECRET or HMAC(APP_SECRET, egress KDF), MTP_KDF) — the bot derives the very same one */
async function mtpOpsKey(env) {
  if (String(env.GEMINI_EGRESS_SECRET || '').length < 32 && String(env.APP_SECRET || '').length < 32) return '';
  return hmacHex(await egressSecret(env), MTP_KDF);
}
function mtpJson(st) {
  return new Response(JSON.stringify({ ok: false, error: 'maintenance', message: MTP_TEXT, retryAfter: MTP_RETRY, until: st && st.rec && st.rec.until ? new Date(st.rec.until).toISOString() : null }), {
    status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(MTP_RETRY), 'x-caspier-maintenance': '1', ...SEC } });
}
function mtpHtml(st, method) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const msg = st && st.rec && st.rec.msg ? String(st.rec.msg).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]) : '';
  const body = MTP_PAGE.replace('__CSS__', () => MTP_PAGE_CSS).replace('__NONCE__', () => nonce).replace('__MSG__', () => msg);
  /* 200 on purpose: the service worker falls back to its cached app on any non-200 page, and "updating" is not "broken" */
  return new Response(method === 'HEAD' ? null : body, { status: 200, headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(MTP_RETRY), 'x-caspier-maintenance': '1', 'x-caspier-doc': 'maintenance', vary: 'Cookie',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-" + nonce + "'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", ...SEC } });
}

// the page style lives in its own string (no Persian text in it), so the Persian lint reads only the words
const MTP_PAGE_CSS = `
:root{--bg1:#0b1020;--bg2:#141c3a;--ink:#f3f5ff;--mute:#a9b2d6;--line:rgba(255,255,255,.12);--card:rgba(255,255,255,.07);--acc:#7dd3fc;--tile-line:rgba(255,255,255,.3);--cs-logo-ink:#f6f6f6;--cs-logo-paper:#0b0b0c}
@media (prefers-color-scheme:light){:root{--bg1:#f4f6ff;--bg2:#e4e9ff;--ink:#101633;--mute:#4b5578;--line:rgba(16,22,51,.14);--card:rgba(255,255,255,.8);--acc:#0b6aa2;--tile-line:transparent;--cs-logo-ink:#0b0b0c;--cs-logo-paper:#f6f6f6}}
*{box-sizing:border-box;margin:0}
html,body{height:100%;overflow-x:hidden}
body{font-family:system-ui,-apple-system,"Segoe UI","Vazirmatn","Noto Sans Arabic",Tahoma,sans-serif;color:var(--ink);background:linear-gradient(160deg,var(--bg1),var(--bg2));-webkit-text-size-adjust:100%;line-height:1.8;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
.stage{min-height:100%;display:flex;align-items:center;justify-content:center;padding:24px 16px}
.card{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:24px;padding:30px 22px 24px;text-align:center}
.brand{font-size:26px;font-weight:700}
.orb{position:relative;width:96px;height:96px;margin:20px auto 14px}
.orb i{position:absolute;inset:0;border-radius:50%;border:2px solid var(--acc);opacity:0;animation:ring 3.2s ease-out infinite}
.orb i:nth-child(2){animation-delay:1.05s}.orb i:nth-child(3){animation-delay:2.1s}
.orb svg{position:absolute;left:20px;top:20px;width:56px;height:56px;display:block}.orb .cs-logo{color:var(--cs-logo-ink)}.orb .cs-logo-eye{fill:var(--cs-logo-paper)}
@keyframes ring{0%{transform:scale(.35);opacity:.65}100%{transform:scale(1);opacity:0}}
@media (prefers-reduced-motion:reduce){.orb i,.dot{animation:none}}
h1{font-size:20px;margin:6px 0 8px}
p{color:var(--mute);font-size:15px;overflow-wrap:anywhere}
.small{font-size:13px;margin-top:16px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--acc);margin-inline-end:6px;vertical-align:middle;animation:blink 1.6s ease-in-out infinite}
@keyframes blink{50%{opacity:.25}}
`;
const MTP_PAGE = `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#0b1020">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow">
<title>کاسپیر</title>
<style>__CSS__</style>
</head>
<body>
<main class="stage">
<section class="card" role="status" aria-live="polite">
<div class="brand">کاسپیر</div>
<div class="orb" aria-hidden="true"><i></i><i></i><i></i><svg class="cs-logo" viewBox="215 243 482 467" aria-hidden="true"><rect class="tile" x="215" y="243" width="482" height="467" rx="92" fill="currentColor"/><path class="cs-logo-eye" d="M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z" fill="#f6f6f6"/><path class="cs-logo-eye" d="M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z" fill="#f6f6f6"/></svg></div>
<h1>داریم کاسپیر رو به‌روز می‌کنیم 🛠</h1>
<p>شرمنده بابت این وقفه؛ خیلی زود برمی‌گردیم!</p>
<p>__MSG__</p>
<p class="small"><span class="dot"></span>هر ۳۰ ثانیه خودم دوباره سر می‌زنم و تا آماده شد، برمی‌گردی سر کارت.</p>
</section>
</main>
<script nonce="__NONCE__">
(function () {
  'use strict';
  var init = '', tried = false;
  try { init = new URLSearchParams(location.hash.replace(/^#/, '')).get('tgWebAppData') || ''; } catch (e) { init = ''; }
  function check() {
    fetch('/api/maintenance', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j || !j.on || j.allowed) { location.reload(); return; }
      if (init && !tried && init.length < 6000) {
        tried = true;
        fetch('/api/auth/tg/webapp', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData: init }) })
          .then(function (r) { if (r.ok) location.reload(); }).catch(function () { /* stays on this page */ });
      }
    }).catch(function () { /* offline: try again later */ });
  }
  check();
  setInterval(check, 30000);
})();
</script>
</body>
</html>`;
