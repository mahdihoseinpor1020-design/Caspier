/* ============================================================================
   Caspier realtime live voice (the biggest latency lever): the student's audio streams up WHILE they speak and the answer
   streams back as audio as it is spoken — one realtime audio model, no upload after the speech, no separate speech step.
     1. POST /api/ai/voice-live-ticket  (session + CSRF + approval + AI switch + ONE voice turn of quota, like /api/ai/voice-stream)
        → {live:true, url:'/api/ai/voice-live?t=<single-use ticket, 45 s>'}  or {live:false} (switched off → the phone keeps the old path)
     2. GET /api/ai/voice-live?t=…  (WebSocket; same-origin only) → handed through to the bot Worker's GeminiEgress object (wnam, US
        West, the key lives there) which relays to the provider's realtime API (cloudflare_workers/_work/live_relay.js).
   Every failure before the first audio sends the phone back to /api/ai/voice-stream with the same recorded turn (automatic fallback).
   Switches: VOICE_LIVE_OFF=1 (off) · AI_LIVE_MODEL · VOICE_LIVE_SILENCE_MS (end-of-turn silence, 200…1500, default 450)
             · VOICE_LIVE_MODE auto|manual (provider's end-of-speech detection, or only the phone's) · VOICE_LIVE_NOTHINK=1 (send a zero thinking budget; newer realtime models refuse it).
   ============================================================================ */
/* measured 2026-12-07 (tools/eval/voice-latency.mjs, US runner, end of speech → first audio, 400 ms silence): 3.1-flash-live 707/853 ms,
   4-live 744/921 ms, 3.8-live ~1000 ms, 2.5-native-audio 1.7–5.5 s; the current turn path: 11.3 s (its first model was overloaded) */
const VL_MODEL_DEFAULT = 'gemini-3.1-flash-live-preview';
const VL_MODEL_BACKUP = 'gemini-4-live';
const VL_TICKET_TTL_S = 45;
const VL_KDF = 'caspier-voice-live-v1';
const VL_POOL = 8;
const vlSeen = new Map();                                   /* ticket nonce → expiry (single use, per isolate) */

function vlOn(env) {
  return !!(env && String(env.VOICE_LIVE_OFF || '') !== '1' && String(env.GEMINI_EGRESS_OFF || '') !== '1' && env.GEMINI_EGRESS && typeof env.GEMINI_EGRESS.get === 'function' && String(env.APP_SECRET || '').length >= 32);
}
const vlModel = (env) => { const m = String((env && env.AI_LIVE_MODEL) || '').trim(); return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(m) ? m : VL_MODEL_DEFAULT; };
function vlSilence(env) { const n = parseInt(env && env.VOICE_LIVE_SILENCE_MS, 10); return Number.isFinite(n) ? Math.max(200, Math.min(1500, n)) : 450; }
function vlB64url(s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
async function vlKey(env) { return hmacHex(String(env.APP_SECRET), VL_KDF); }

/* ticket = <uid>.<exp s>.<nonce>.<hex hmac> — never carries anything the student said */
async function vlTicket(env, uid, nowMs = Date.now()) {
  const body = String(uid).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) + '.' + (Math.floor(nowMs / 1000) + VL_TICKET_TTL_S) + '.' + randomToken(12);
  return body + '.' + (await hmacHex(await vlKey(env), 'vl1\n' + body));
}
async function vlVerify(env, t, nowMs = Date.now()) {
  const m = /^([A-Za-z0-9_-]{1,64})\.(\d{9,11})\.([A-Za-z0-9_-]{8,40})\.([0-9a-f]{64})$/.exec(String(t || ''));
  if (!m) return { ok: false, code: 'bad_ticket' };
  const body = m[1] + '.' + m[2] + '.' + m[3];
  if (!safeEqual(await hmacHex(await vlKey(env), 'vl1\n' + body), m[4])) return { ok: false, code: 'bad_ticket' };
  if (Number(m[2]) * 1000 < nowMs) return { ok: false, code: 'expired' };
  for (const [k, exp] of vlSeen) if (exp < nowMs) vlSeen.delete(k);
  if (vlSeen.has(m[3])) return { ok: false, code: 'used' };
  vlSeen.set(m[3], Number(m[2]) * 1000);
  return { ok: true, uid: m[1] };
}
/* what the relay object needs for one turn (header x-caspier-live, base64url JSON; no student data) */
function vlConfig(env, system, tag = '') {
  return vlB64url(JSON.stringify({
    model: vlModel(env), models: [vlModel(env), VL_MODEL_DEFAULT, VL_MODEL_BACKUP], voice: String((env && env.AI_TTS_VOICE) || 'Sulafat'), system, silenceMs: vlSilence(env),
    mode: String((env && env.VOICE_LIVE_MODE) || '') === 'manual' ? 'manual' : 'auto', nothink: String((env && env.VOICE_LIVE_NOTHINK) || '') === '1', tag,
  }));
}
function vlStub(env, uid) {
  let h = 0; for (const ch of String(uid)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const ns = env.GEMINI_EGRESS;
  return ns.get(ns.idFromName(EGRESS_PREFIX + 'live-' + (h % VL_POOL)), { locationHint: EGRESS_HINT });
}
