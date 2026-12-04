/* ------------------------------------------------------------ Gemini US egress
   Gemini answers 400 "User location is not supported" when Cloudflare sends the request out of a colo in an unsupported
   country (Hong Kong …). Pages cannot host a Durable Object, so every Gemini call of the platform is handed to the bot
   Worker's GeminiEgress object, created with locationHint "wnam" (US West); the object adds the key and calls Gemini.
   Transports, in order:
     1. env.GEMINI_EGRESS  — Durable Object binding to class GeminiEgress of script "caspier" (set by the deploy workflow)
     2. env.GEMINI_EGRESS_URL — the bot's signed endpoint POST /internal/upstream/<gemini path>, HMAC with
        GEMINI_EGRESS_SECRET or, if unset, hex HMAC-SHA256(APP_SECRET, "caspier-gemini-egress-v1"); timestamp + single-use nonce
     3. the old direct call (key from this project's GEMINI_API_KEY), also used when 1/2 fail or are refused.
   Only https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent|streamGenerateContent ever goes
   through 1/2; the platform never sends its key to them. GEMINI_EGRESS_OFF=1 forces the direct call. */
const EGRESS_HOST = 'generativelanguage.googleapis.com';
const EGRESS_HINT = 'wnam';
const EGRESS_PREFIX = 'gemini-wnam-v1-';                 /* must match the bot (cloudflare_workers/_work/gemini_egress.js) */
const EGRESS_POOL = 4;
const EGRESS_MAX_BODY = 4 * 1024 * 1024;
const EGRESS_PATH = /^\/v1beta\/models\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}:(?:generateContent|streamGenerateContent)$/;
const EGRESS_REGION = /location is not supported|not available in your country|unsupported_country/i;
const EGRESS_ROUTE = '/internal/upstream';
const EGRESS_KDF = 'caspier-gemini-egress-v1';

function egressMode(env) {
  if (!env || String(env.GEMINI_EGRESS_OFF || '') === '1') return 'direct';
  if (env.GEMINI_EGRESS && typeof env.GEMINI_EGRESS.get === 'function') return 'durable_object';
  if (egressBase(env) && (String(env.GEMINI_EGRESS_SECRET || '').length >= 32 || String(env.APP_SECRET || '').length >= 32)) return 'signed_endpoint';
  return 'direct';
}
function egressBase(env) {
  try { const u = new URL(String(env.GEMINI_EGRESS_URL || '')); return u.protocol === 'https:' && !u.username && !u.password ? u.origin : ''; } catch (e) { return ''; }
}
async function egressSecret(env) {
  const own = String(env.GEMINI_EGRESS_SECRET || '');
  return own.length >= 32 ? own : hmacHex(String(env.APP_SECRET), EGRESS_KDF);
}
function egressQuery(search) { return new URLSearchParams(search || '').get('alt') === 'sse' ? '?alt=sse' : ''; }
function egressRace(p, signal) {
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason || new DOMException('The operation was aborted.', 'AbortError'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then((v) => { signal.removeEventListener('abort', stop); resolve(v); }, (e) => { signal.removeEventListener('abort', stop); reject(e); });
  });
}
async function egressSign(env, path, body, nowS = Math.floor(Date.now() / 1000)) {
  const nonce = randomToken(18);                                                      /* 24 url-safe chars */
  const ts = String(nowS);
  const sig = await hmacHex(await egressSecret(env), 'v1\n' + ts + '\n' + nonce + '\n' + path + '\n' + (await sha256Hex(body)));
  return { 'x-caspier-egress-ts': ts, 'x-caspier-egress-nonce': nonce, 'x-caspier-egress-sig': sig };
}

/* current text models (Dec 2026; 2.0 is shut down, 2.5-flash is retired) */
/* the default text model when AI_MODEL is not set: a STABLE model (the gemini-flash-latest alias is often overloaded); AI_MODEL overrides */
const DEFAULT_TEXT_MODEL = 'gemini-3.6-flash';
const textModel = (env) => String((env && env.AI_MODEL) || '').trim() || DEFAULT_TEXT_MODEL;
const EGRESS_FALLBACK_MODELS = ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
const EGRESS_TTS_FALLBACK = 'gemini-3.8-flash-lite-tts';
const EGRESS_FIRST_TRY_MS = 7000;
/* statuses that move on to the next model: 404 (model gone) and overload/quota/server errors */
const EGRESS_NEXT_MODEL_STATUS = new Set([404, 429, 500, 502, 503, 504]);
const egressModelSwap = new Map();                    /* requested model → fallback that answered (per isolate) */
const egressUsedModel = new WeakMap();                /* Response → model that produced it */
const EGRESS_URL = /^(https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/)([^/:?]+)(:(?:generateContent|streamGenerateContent)(?:\?.*)?)$/;
function egressIsRegion(text) {
  const t = String(text || '');
  return EGRESS_REGION.test(t) || (/FAILED_PRECONDITION/.test(t) && /location|region|country/i.test(t));
}
/* error.message without anything that looks like a key or token; at most 120 chars */
function egressRedact(s) {
  return String(s || '').replace(/AIza[0-9A-Za-z_-]{8,}/g, '[key]').replace(/([?&]key=)[^&\s"]+/gi, '$1[key]')
    .replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]').replace(/\s+/g, ' ').trim().slice(0, 120);
}
function egressErrorInfo(http, text) {
  let j = null; try { j = JSON.parse(text); } catch (e) { j = null; }
  const e = (j && (Array.isArray(j) ? j[0] && j[0].error : j.error)) || {};
  return { http, status: String(e.status || '').replace(/[^A-Z_]/g, '').slice(0, 40), message: egressRedact(e.message || (j ? '' : text)) };
}

/* Thinking models (gemini-flash-latest → 2.5/3 flash) spend "thinking" tokens out of maxOutputTokens; with a small cap the
   answer comes back EMPTY with finishReason MAX_TOKENS (the "⚠️ unavailable" replies). Callers send
   generationConfig.thinkingConfig {thinkingBudget: 0} (or a small budget). Here, for every Gemini call:
     • 400 INVALID_ARGUMENT while thinkingConfig was sent (a model that rejects it) → once more without thinkingConfig;
     • 200 with no text and finishReason MAX_TOKENS → once more with thinkingBudget 0 and twice the token cap. */
const THINK_MAX_CAP = 8192;
function thinkBody(init) {
  if (!init || typeof init.body !== 'string') return null;
  try { const b = JSON.parse(init.body); return b && typeof b === 'object' ? b : null; } catch (e) { return null; }
}
function thinkCandidateInfo(j) {
  const c = j && j.candidates && j.candidates[0];
  const text = c && c.content && Array.isArray(c.content.parts) ? c.content.parts.map((x) => (x && !x.thought && x.text) || '').join('') : '';
  const audio = !!(c && c.content && Array.isArray(c.content.parts) && c.content.parts.some((x) => x && (x.inlineData || x.functionCall)));
  return { finish: String((c && c.finishReason) || ''), empty: !text.trim() && !audio };
}
async function geminiFetch(env, fetchImpl, url, init = {}) {
  const { thinkRetried, ...plain } = init || {};
  let res = await geminiFetchChain(env, fetchImpl, url, plain);
  const b = thinkBody(init);
  if (!b || !b.generationConfig) return res;
  const gc = b.generationConfig;
  if (res && res.status === 400 && gc.thinkingConfig && typeof res.clone === 'function') {
    const t = await res.clone().text().catch(() => '');
    if (/INVALID_ARGUMENT/.test(t) && !/API key not valid|API_KEY_INVALID/i.test(t) && !egressIsRegion(t)) {
      const nb = { ...b, generationConfig: { ...gc } }; delete nb.generationConfig.thinkingConfig;
      console.log(JSON.stringify({ evt: 'gemini_thinking_unsupported' }));
      return geminiFetch(env, fetchImpl, url, { ...init, body: JSON.stringify(nb) });
    }
    return res;
  }
  if (res && res.ok && typeof res.clone === 'function' && !thinkRetried) {
    const j = await res.clone().json().catch(() => null);
    const info = thinkCandidateInfo(j);
    if (info.empty && info.finish === 'MAX_TOKENS') {
      const cap = Math.min(THINK_MAX_CAP, Math.max(1024, (Number(gc.maxOutputTokens) || 1024) * 2));
      const nb = { ...b, generationConfig: { ...gc, maxOutputTokens: cap, thinkingConfig: { thinkingBudget: 0 } } };
      console.log(JSON.stringify({ evt: 'gemini_max_tokens_retry', cap }));
      const again = await geminiFetch(env, fetchImpl, url, { ...init, thinkRetried: true, body: JSON.stringify(nb) });
      if (again && again.ok) return again;
    }
  }
  return res;
}

/* drop-in for fetchImpl(url, init) at every Gemini call site; `init` keeps its key header for the direct fallback only.
   A 404 for the model (alias retired / renamed) retries gemini-2.5-flash, then gemini-2.0-flash (not for TTS models). */
async function geminiFetchChain(env, fetchImpl, url, init = {}) {
  const m = EGRESS_URL.exec(String(url));
  if (!m) return egressOnce(env, fetchImpl, url, init);
  const asked = decodeURIComponent(m[2]);
  const first = egressModelSwap.get(asked) || asked;
  const chain = /tts/i.test(asked) ? [...new Set([first, EGRESS_TTS_FALLBACK])] : /image|embed|audio/i.test(asked) ? [asked] : [first].concat(EGRESS_FALLBACK_MODELS.filter((x) => x !== first));
  let res;
  let gone404 = false;
  for (let i = 0; i < chain.length; i++) {
    const attempt = egressOnce(env, fetchImpl, m[1] + encodeURIComponent(chain[i]) + m[3], init);
    /* the configured model (often an overloaded alias) may hang: after EGRESS_FIRST_TRY_MS move on to the next model */
    res = i === 0 && chain.length > 1 ? await Promise.race([attempt, new Promise((r) => setTimeout(() => r(null), EGRESS_FIRST_TRY_MS))]) : await attempt;
    if (res === null) { attempt.catch(() => {}); console.log(JSON.stringify({ evt: 'gemini_model_slow', model: chain[i].slice(0, 60), next: chain[i + 1] })); continue; }
    try { egressUsedModel.set(res, chain[i]); } catch (e) { /* non-object mock */ }
    if (!EGRESS_NEXT_MODEL_STATUS.has(res.status) || i === chain.length - 1) { if (res.ok && chain[i] !== asked && gone404) egressModelSwap.set(asked, chain[i]); return res; }
    if (res.status === 404) gone404 = true;
    console.log(JSON.stringify({ evt: res.status === 404 ? 'gemini_model_404' : 'gemini_model_busy', http: res.status, model: chain[i].slice(0, 60), next: chain[i + 1] }));
    if (chain[i] === first && first !== asked) egressModelSwap.delete(asked);
  }
  return res;
}

async function egressOnce(env, fetchImpl, url, init = {}) {
  infraCountP('app.ai');                                                               /* usage meter (parts/59-infra.mjs) */
  const direct = () => fetchImpl(url, init);
  let u; try { u = new URL(String(url)); } catch (e) { return direct(); }
  const mode = egressMode(env);
  if (mode === 'direct' || u.hostname !== EGRESS_HOST || !EGRESS_PATH.test(u.pathname)) return direct();
  const body = typeof init.body === 'string' ? init.body : null;
  if (body === null || body.length > EGRESS_MAX_BODY) return direct();
  const path = u.pathname + egressQuery(u.search);
  let res;
  try {
    if (mode === 'durable_object') {
      const ns = env.GEMINI_EGRESS;
      const stub = ns.get(ns.idFromName(EGRESS_PREFIX + randomInt(EGRESS_POOL)), { locationHint: EGRESS_HINT });
      const headers = { 'content-type': 'application/json', ...(init.egressProbe ? { 'x-caspier-egress-probe': '1' } : {}) };
      res = await egressRace(stub.fetch('https://gemini-egress' + path, { method: 'POST', headers, body }), init.signal);
    } else {
      const headers = { 'content-type': 'application/json', ...(init.egressProbe ? { 'x-caspier-egress-probe': '1' } : {}), ...(await egressSign(env, u.pathname, body)) };
      res = await fetchImpl(egressBase(env) + EGRESS_ROUTE + path, { method: 'POST', headers, body, signal: init.signal });
    }
  } catch (e) {
    if (init.signal && init.signal.aborted) throw e;
    console.warn(JSON.stringify({ evt: 'gemini_egress_unreachable', mode }));
    return direct();
  }
  /* only an answer that really came through the object counts; any refusal (auth, missing key, misconfig) → direct */
  if (!res.headers.get('x-caspier-egress') || res.headers.get('x-caspier-egress-error')) {
    console.warn(JSON.stringify({ evt: 'gemini_egress_refused', mode, status: res.status, code: res.headers.get('x-caspier-egress-error') || '' }));
    return direct();
  }
  if (res.status === 400) {                     /* the object itself is somewhere Gemini refuses: one direct try may leave from a better colo */
    const t = await res.clone().text().catch(() => '');
    if (egressIsRegion(t)) {
      console.warn(JSON.stringify({ evt: 'gemini_egress_region', colo: res.headers.get('x-caspier-egress-colo') || '' }));
      try { return await direct(); } catch (e) { if (init.signal && init.signal.aborted) throw e; return res; }
    }
  }
  return res;
}

/* GET /api/health?ai=1 → one tiny real Gemini call through the same path chat uses. Only diagnostics come back
   (path, proxy colo, HTTP status, Google's status word, ≤120 chars of the reason with keys redacted, model, latency). */
let egressProbeHits = [];
async function geminiProbe(env, fetchImpl, request) {
  const now = Date.now();
  egressProbeHits = egressProbeHits.filter((t) => now - t < 60000);
  if (egressProbeHits.length >= 3) return { ok: false, error: 'rate_limited' };
  egressProbeHits.push(now);
  const model = geminiModel(env);
  const base = { worker_colo: String((request && request.cf && request.cf.colo) || ''), egress: egressMode(env), model_configured: model };
  if (!geminiKey(env)) return { ok: false, ...base, error: 'no_key' };
  const t0 = Date.now();
  let res;
  try {
    res = await geminiFetch(env, fetchImpl, geminiUrl(env, model), { method: 'POST', signal: AbortSignal.timeout(20000), egressProbe: true,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey(env) },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 64, temperature: 0, thinkingConfig: { thinkingBudget: 0 } } }) });
  } catch (e) { return { ok: false, ...base, error: e && e.name === 'TimeoutError' ? 'timeout' : 'network', latency_ms: Date.now() - t0 }; }
  const text = await res.text().catch(() => '');
  const info = res.ok ? { status: '', message: '' } : egressErrorInfo(res.status, text);
  let finish = '', hasText = false;
  if (res.ok) {
    try {
      const j = JSON.parse(text), c = j && j.candidates && j.candidates[0];
      finish = String((c && c.finishReason) || (j.promptFeedback && j.promptFeedback.blockReason) || '').slice(0, 40);
      hasText = !!(c && c.content && Array.isArray(c.content.parts) && c.content.parts.some((p) => p && typeof p.text === 'string' && p.text.trim()));
    } catch (e) { /* not JSON */ }
  }
  return { ok: res.ok, ...base, via: res.headers.get('x-caspier-egress') ? 'egress' : 'direct', proxy_colo: res.headers.get('x-caspier-egress-colo') || '',
    upstream_http_status: res.status, upstream_error_status: info.status, upstream_error_message: info.message, region_blocked: !res.ok && egressIsRegion(text),
    finish_reason: finish, has_text: hasText, model_used: egressUsedModel.get(res) || model, latency_ms: Date.now() - t0 };
}
