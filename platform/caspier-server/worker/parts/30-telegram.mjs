/* Telegram Bot API client, Mini App (initData) verification and message helpers. No SDK, no dependencies.
   The bot token only ever travels inside the request URL to Telegram; it is never logged, never returned, never put in an error. */
const TG_MAX_TEXT = 3800;                                   /* Telegram's limit is 4096 characters; HTML tags count, so stay well below */
const TG_INITDATA_MAX_AGE = 6 * 3600;

function tgBase(env) {
  const b = String(env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
  return /^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)/.test(b) ? b : '';
}
const tgConfigured = (env) => !!(env.TELEGRAM_BOT_TOKEN && /^[A-Za-z0-9_]{4,64}$/.test(String(env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '')));
const botUsername = (env) => String(env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '');
const adminIds = (env) => new Set(String(env.ADMIN_TG_IDS || '').split(/[\s,;]+/).filter((x) => /^\d{5,15}$/.test(x)).map(Number));
const isAdminId = (env, id) => adminIds(env).has(Number(id));
async function tgWebhookSecret(env) { return (await hmacHex(env.APP_SECRET, 'tg-webhook')).slice(0, 48); }

/* One Bot API call. Returns {ok, result} or {ok:false, code, desc}. One polite retry on 429 (Telegram says how long to wait). */
async function tgCall(env, fetchImpl, sleep, method, payload, ms = 10000) {
  const base = tgBase(env), token = String(env.TELEGRAM_BOT_TOKEN || '');
  if (!base || !token) return { ok: false, code: 0, desc: 'not_configured' };
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = timeout(ms);
    try {
      const r = await fetchImpl(base + '/bot' + token + '/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload || {}), signal: t.signal });
      const j = await r.json().catch(() => null);
      if (j && j.ok) return { ok: true, result: j.result };
      const code = (j && j.error_code) || r.status;
      if (code === 429 && attempt === 0) { await sleep(Math.min(3, Number(j && j.parameters && j.parameters.retry_after) || 1) * 1000); continue; }
      return { ok: false, code, desc: String((j && j.description) || 'error').slice(0, 160) };
    } catch (e) { return { ok: false, code: 0, desc: e && e.name === 'AbortError' ? 'timeout' : 'network' }; }
    finally { t.done(); }
  }
  return { ok: false, code: 429, desc: 'rate_limited' };
}

/* Split on paragraph, then line, then hard-cut, so a long answer becomes several messages instead of being refused. */
function splitText(text, max = TG_MAX_TEXT) {
  const out = []; let rest = String(text);
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max); if (cut < max * 0.4) cut = rest.lastIndexOf('\n', max); if (cut < max * 0.4) cut = rest.lastIndexOf(' ', max); if (cut < max * 0.4) cut = max;
    out.push(rest.slice(0, cut).trimEnd()); rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

const kbBtn = (text, data) => ({ text, callback_data: data });
const kbWeb = (text, url) => ({ text, web_app: { url } });
const kb = (rows) => ({ inline_keyboard: rows.filter((r) => r.length) });

/* ---- Mini App login: verify the signed launch parameters (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
   secret = HMAC_SHA256(key = "WebAppData", message = bot_token); hash = HMAC_SHA256(key = secret, message = data_check_string).
   data_check_string = every received field except "hash", "key=value", sorted by key, joined with "\n". */
async function hmacRaw(keyBytes, msg) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, typeof msg === 'string' ? enc.encode(msg) : msg));
}
async function verifyInitData(initData, botToken, nowSec = Math.floor(Date.now() / 1000), maxAge = TG_INITDATA_MAX_AGE) {
  if (typeof initData !== 'string' || initData.length < 20 || initData.length > 4096 || !botToken) return { ok: false, reason: 'format' };
  let params; try { params = new URLSearchParams(initData); } catch (e) { return { ok: false, reason: 'format' }; }
  const hash = params.get('hash'); if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: 'format' };
  const pairs = []; params.forEach((v, k) => { if (k !== 'hash') pairs.push([k, v]); });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dcs = pairs.map(([k, v]) => k + '=' + v).join('\n');
  const secretKey = await hmacRaw(enc.encode('WebAppData'), botToken);
  const calc = hex(await hmacRaw(secretKey, dcs));
  if (!safeEqual(calc, hash)) return { ok: false, reason: 'signature' };
  const authDate = parseInt(params.get('auth_date') || '', 10);
  if (!Number.isFinite(authDate) || nowSec - authDate > maxAge || authDate - nowSec > 300) return { ok: false, reason: 'stale' };
  let user; try { user = JSON.parse(params.get('user') || ''); } catch (e) { return { ok: false, reason: 'user' }; }
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0 || user.is_bot) return { ok: false, reason: 'user' };
  return { ok: true, user: { id: user.id, username: typeof user.username === 'string' ? user.username.slice(0, 64) : '', language: typeof user.language_code === 'string' ? user.language_code.slice(0, 8) : '' }, authDate };
}

/* Telegram sends phone numbers as digits without a plus sign ("98912…"). The shared normalizer already accepts that spelling. */
function contactToPhone(c) { return normalizePhone('+' + String((c && c.phone_number) || '').replace(/[^\d]/g, '')); }

/* Uniform integer in [0, n) without modulo bias. */
function randomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  for (;;) { const v = crypto.getRandomValues(new Uint32Array(1))[0]; if (v < limit) return v % n; }
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
