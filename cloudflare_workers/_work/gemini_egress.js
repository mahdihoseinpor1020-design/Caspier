
// ============================================================================
// Gemini US egress (Durable Object pinned to western North America)
// ----------------------------------------------------------------------------
// Gemini answers 400 "User location is not supported" when Cloudflare sends the
// request out of a colo in an unsupported country (for example Hong Kong). A
// Durable Object created with locationHint "wnam" lives in the US West, and a
// fetch made from inside it leaves from there. So every Gemini call of the bot
// (and, through the binding / signed endpoint below, of the learning platform)
// goes:  caller → GeminiEgress (wnam) → generativelanguage.googleapis.com.
//
//  • Free plan: SQLite-backed class (new_sqlite_classes migration), stateless
//    apart from a tiny nonce table for the signed endpoint.
//  • The DO attaches GEMINI_API_KEY itself; callers never send a key to it.
//  • Only POST /v1beta/models/<model>:generateContent|streamGenerateContent is
//    forwarded, only to generativelanguage.googleapis.com, body ≤ 4 MiB.
//  • locationHint applies only when an object is first created, so the pool
//    uses fresh names (gemini-wnam-v1-0..3). Bump the prefix to re-place them.
//  • If the DO is unreachable / misconfigured the caller falls back to the old
//    direct call, and the existing error mapping (region/key/quota) still runs.
// ============================================================================
const GEMINI_HOST = "generativelanguage.googleapis.com";
const GEMINI_EGRESS_HINT = "wnam";
const GEMINI_EGRESS_PREFIX = "gemini-wnam-v1-";
const GEMINI_EGRESS_POOL = 4;
const GEMINI_EGRESS_MAX_BODY = 4 * 1024 * 1024;
const GEMINI_EGRESS_TIMEOUT_MS = 55_000;
const GEMINI_EGRESS_PATH = /^\/v1beta\/models\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}:(?:generateContent|streamGenerateContent)$/;
const GEMINI_REGION_RE = /location is not supported|not available in your country|unsupported_country/i;
const GEMINI_EGRESS_SKEW_S = 120;
const GEMINI_EGRESS_NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const GEMINI_EGRESS_SIG_RE = /^[0-9a-f]{64}$/;

function geminiEgressPathOk(pathname) {
  return GEMINI_EGRESS_PATH.test(String(pathname || ""));
}
function geminiEgressQuery(search) {
  // only ?alt=sse (streaming) survives; anything else (e.g. ?key=) is dropped
  const q = new URLSearchParams(search || "");
  return q.get("alt") === "sse" ? "?alt=sse" : "";
}
function geminiEgressNames() {
  return Array.from({ length: GEMINI_EGRESS_POOL }, (_, i) => `${GEMINI_EGRESS_PREFIX}${i}`);
}
function geminiEgressPick(seed) {
  if (seed) {
    let h = 0;
    for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `${GEMINI_EGRESS_PREFIX}${h % GEMINI_EGRESS_POOL}`;
  }
  return `${GEMINI_EGRESS_PREFIX}${Math.floor(Math.random() * GEMINI_EGRESS_POOL)}`;
}
function geminiEgressStub(env, name) {
  const ns = env.GEMINI_EGRESS;
  return ns.get(ns.idFromName(name), { locationHint: GEMINI_EGRESS_HINT });
}
function geminiEgressOn(env) {
  return !!(env && env.GEMINI_EGRESS && typeof env.GEMINI_EGRESS.get === "function" && String(env.GEMINI_EGRESS_OFF || "") !== "1");
}
function geminiEgressFail(status, code) {
  return new Response(JSON.stringify({ error: { code: status, message: code, status: "EGRESS" } }), {
    status,
    headers: { "content-type": "application/json", "x-caspier-egress-error": code },
  });
}
function geminiRaceSignal(p, signal) {
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason || new DOMException("The operation was aborted.", "AbortError"));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      }
    );
  });
}

// The default text model when AI_MODEL is not set: a STABLE model, not the "gemini-flash-latest" alias (often overloaded).
// AI_MODEL (Cloudflare variable) still overrides it; the fallback chain below is unchanged.
const GEMINI_DEFAULT_TEXT_MODEL = "gemini-3.6-flash";
const geminiTextModel = (env) => String((env && env.AI_MODEL) || "").trim() || GEMINI_DEFAULT_TEXT_MODEL;
// Current text models (Dec 2026; 2.0 is shut down, 2.5-flash is retired). Order: stable flash, fast lite, newest, older lite.
const GEMINI_FALLBACK_MODELS = ["gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-3.1-flash-lite"];
const GEMINI_TTS_FALLBACK = "gemini-3.8-flash-lite-tts";
const GEMINI_FIRST_TRY_MS = 7000;
// Statuses that move on to the next model: 404 (model gone) and overload/quota/server errors.
const GEMINI_NEXT_MODEL_STATUS = new Set([404, 429, 500, 502, 503, 504]);
const geminiModelSwap = new Map(); // requested model → fallback that answered (per isolate)
const geminiUsedModel = new WeakMap(); // Response → model that produced it
const GEMINI_URL_RE = /^(https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/)([^/:?]+)(:(?:generateContent|streamGenerateContent)(?:\?.*)?)$/;

function geminiIsRegion(text) {
  const t = String(text || "");
  return GEMINI_REGION_RE.test(t) || (/FAILED_PRECONDITION/.test(t) && /location|region|country/i.test(t));
}
// error.message without anything that looks like a key or token; at most 120 chars
function geminiRedact(s) {
  return String(s || "")
    .replace(/AIza[0-9A-Za-z_-]{8,}/g, "[key]")
    .replace(/([?&]key=)[^&\s"]+/gi, "$1[key]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}
function geminiErrorInfo(http, text) {
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {}
  const e = (j && (Array.isArray(j) ? j[0]?.error : j.error)) || {};
  return { http, status: String(e.status || "").replace(/[^A-Z_]/g, "").slice(0, 40), message: geminiRedact(e.message || (j ? "" : text)) };
}
// safe log line for a failed Gemini answer: status words only, never the key or the user's text
async function geminiLogFailure(where, res) {
  try {
    const info = geminiErrorInfo(res.status, await res.clone().text());
    console.log(JSON.stringify({ evt: "gemini_error", where, ...info, via: res.headers.get("x-caspier-egress") ? "egress" : "direct", colo: res.headers.get("x-caspier-egress-colo") || "" }));
  } catch {}
}

// Thinking models (gemini-flash-latest → 2.5/3 flash) spend "thinking" tokens out of maxOutputTokens; with a small cap
// the answer comes back EMPTY with finishReason MAX_TOKENS (the "⚠️ unavailable" replies). Callers send
// generationConfig.thinkingConfig {thinkingBudget: 0}; here, for every Gemini call of the bot:
//   • 400 INVALID_ARGUMENT while thinkingConfig was sent (a model that rejects it) → once more without thinkingConfig;
//   • 200 with no text / no function call and finishReason MAX_TOKENS → once more with thinkingBudget 0 and twice the cap.
const GEMINI_THINK_MAX_CAP = 8192;
function geminiThinkBody(init) {
  if (!init || typeof init.body !== "string") return null;
  try { const b = JSON.parse(init.body); return b && typeof b === "object" ? b : null; } catch { return null; }
}
function geminiCandidateInfo(j) {
  const c = j?.candidates?.[0];
  const parts = Array.isArray(c?.content?.parts) ? c.content.parts : [];
  const text = parts.map((x) => (x && !x.thought && typeof x.text === "string" ? x.text : "")).join("");
  const other = parts.some((x) => x && (x.inlineData || x.functionCall));
  return { finish: String(c?.finishReason || ""), empty: !text.trim() && !other };
}
async function geminiFetch(env, url, init = {}, direct = (u, i) => fetch(u, i)) {
  const { thinkRetried, ...plain } = init || {};
  const res = await geminiFetchChain(env, url, plain, direct);
  const b = geminiThinkBody(plain);
  if (!b || !b.generationConfig) return res;
  const gc = b.generationConfig;
  if (res && res.status === 400 && gc.thinkingConfig && typeof res.clone === "function") {
    const t = await res.clone().text().catch(() => "");
    if (/INVALID_ARGUMENT/.test(t) && !/API key not valid|API_KEY_INVALID/i.test(t) && !geminiIsRegion(t)) {
      const nb = { ...b, generationConfig: { ...gc } };
      delete nb.generationConfig.thinkingConfig;
      console.log(JSON.stringify({ evt: "gemini_thinking_unsupported" }));
      return geminiFetch(env, url, { ...plain, body: JSON.stringify(nb) }, direct);
    }
    return res;
  }
  if (res && res.ok && typeof res.clone === "function" && !thinkRetried) {
    const j = await res.clone().json().catch(() => null);
    const info = geminiCandidateInfo(j);
    if (info.empty && info.finish === "MAX_TOKENS") {
      const cap = Math.min(GEMINI_THINK_MAX_CAP, Math.max(1024, (Number(gc.maxOutputTokens) || 1024) * 2));
      const nb = { ...b, generationConfig: { ...gc, maxOutputTokens: cap, thinkingConfig: { thinkingBudget: 0 } } };
      console.log(JSON.stringify({ evt: "gemini_max_tokens_retry", cap }));
      const again = await geminiFetch(env, url, { ...plain, thinkRetried: true, body: JSON.stringify(nb) }, direct);
      if (again && again.ok) return again;
    }
  }
  return res;
}

// Circuit breaker (per isolate): a model that failed or hung STAB_BREAK_FAILS times within STAB_BREAK_WINDOW_MS is
// skipped (moved to the end of the chain, still a last resort) for STAB_BREAK_OPEN_MS, so a sick model costs nobody 7 s.
const GEMINI_HOP_MS = 7000;            // a hop with no response headers by then: try the next model (it keeps running)
const GEMINI_HOP_SLOW_MS = 15000;      // speech / audio hops (larger, slower first byte)
const GEMINI_LAST_HOP_MS = 25000;      // the last resort still ends: a synthetic 504 instead of a silent hang
const GEMINI_BREAK_FAILS = 2;
const GEMINI_BREAK_WINDOW_MS = 60_000;
const GEMINI_BREAK_OPEN_MS = 60_000;
const geminiBreaker = new Map(); // model → { fails, at, until }
function geminiBreakerOpen(model, now = Date.now()) {
  const b = geminiBreaker.get(model);
  return !!b && b.until > now;
}
function geminiBreakerNote(model, ok, now = Date.now()) {
  if (ok) {
    geminiBreaker.delete(model);
    return;
  }
  const b = geminiBreaker.get(model) || { fails: 0, at: 0, until: 0 };
  if (now - b.at > GEMINI_BREAK_WINDOW_MS) b.fails = 0;
  b.fails++;
  b.at = now;
  if (b.fails >= GEMINI_BREAK_FAILS) {
    b.until = now + GEMINI_BREAK_OPEN_MS;
    console.log(JSON.stringify({ evt: "gemini_breaker_open", model: String(model).slice(0, 60) }));
  }
  geminiBreaker.set(model, b);
}
// healthy models first (in order), the ones with an open breaker after them
function geminiBreakerOrder(chain, now = Date.now()) {
  const ok = chain.filter((m) => !geminiBreakerOpen(m, now));
  return ok.length ? ok.concat(chain.filter((m) => geminiBreakerOpen(m, now))) : chain.slice();
}
function geminiTimeoutResponse(model) {
  return new Response(JSON.stringify({ error: { code: 504, message: "model_timeout", status: "DEADLINE_EXCEEDED" } }), {
    status: 504,
    headers: { "content-type": "application/json", "x-caspier-ai-timeout": String(model || "").slice(0, 60) },
  });
}
// One AbortController per hop, linked to the caller's signal: cancelling it reaches the relay object (stub.fetch gets the signal),
// so a hop that timed out stops burning the US relay instead of hanging until its own 55 s ceiling.
function geminiHopSignal(parent) {
  if (typeof AbortController !== "function") return null;
  const ctrl = new AbortController();
  const onParent = () => ctrl.abort(parent.reason);
  if (parent) {
    if (parent.aborted) ctrl.abort(parent.reason);
    else parent.addEventListener("abort", onParent, { once: true });
  }
  return {
    signal: ctrl.signal,
    cancel: () => {
      try {
        ctrl.abort(new DOMException("hop deadline", "TimeoutError"));
      } catch {}
    },
    done: () => {
      if (parent) parent.removeEventListener("abort", onParent);
    },
  };
}
function geminiHopRace(attempt, ms) {
  let t;
  return Promise.race([attempt.finally(() => clearTimeout(t)), new Promise((r) => (t = setTimeout(() => r(null), ms)))]);
}

// Drop-in replacement for fetch(url, init) at every Gemini call site of the bot.
// `init` keeps its x-goog-api-key header: it is used only by the direct fallback.
// Every hop has a deadline (no hop can hang the student), a model that keeps failing is skipped for a minute (breaker),
// and the chain always ends in a Response (a synthetic 504 when every model hung) so callers send their graceful reply.
async function geminiFetchChain(env, url, init = {}, direct = (u, i) => fetch(u, i)) {
  const m = GEMINI_URL_RE.exec(String(url));
  if (!m) return geminiFetchOnce(env, url, init, direct);
  const asked = decodeURIComponent(m[2]);
  const first = geminiModelSwap.get(asked) || asked;
  const slow = /tts|audio/i.test(asked);
  const base = /tts/i.test(asked) ? [...new Set([first, GEMINI_TTS_FALLBACK])] : /image|embed|audio/i.test(asked) ? [asked] : [first, ...GEMINI_FALLBACK_MODELS.filter((x) => x !== first)];
  const chain = base.length > 1 ? geminiBreakerOrder(base) : base;
  let res;
  let gone404 = false;
  for (let i = 0; i < chain.length; i++) {
    if (init.signal && init.signal.aborted) break;
    const last = i === chain.length - 1;
    const hop = geminiHopSignal(init.signal);
    const attempt = geminiFetchOnce(env, m[1] + encodeURIComponent(chain[i]) + m[3], hop ? { ...init, signal: hop.signal } : init, direct);
    const ms = last ? (chain.length > 1 ? GEMINI_LAST_HOP_MS : 0) : slow ? GEMINI_HOP_SLOW_MS : GEMINI_HOP_MS;
    try {
      res = ms ? await geminiHopRace(attempt, ms) : await attempt;
    } catch (e) {
      if (hop) hop.done();
      if (init.signal && init.signal.aborted) throw e;
      geminiBreakerNote(chain[i], false);
      console.log(JSON.stringify({ evt: "gemini_model_error", model: chain[i].slice(0, 60), next: chain[i + 1] || null }));
      if (last) throw e;
      continue;
    }
    if (res === null) {
      if (hop) hop.cancel(); // tell the relay to stop: the hop is given up, nobody will read its answer
      attempt.catch(() => {});
      geminiBreakerNote(chain[i], false);
      console.log(JSON.stringify({ evt: "gemini_model_slow", model: chain[i].slice(0, 60), next: chain[i + 1] || null }));
      res = geminiTimeoutResponse(chain[i]);
      continue;
    }
    if (hop) hop.done();
    geminiUsedModel.set(res, chain[i]);
    const retryable = GEMINI_NEXT_MODEL_STATUS.has(res.status);
    if (res.status !== 404) geminiBreakerNote(chain[i], !retryable);
    if (!retryable || last) {
      if (res.ok && chain[i] !== asked && gone404) geminiModelSwap.set(asked, chain[i]);
      return res;
    }
    if (res.status === 404) gone404 = true;
    console.log(JSON.stringify({ evt: res.status === 404 ? "gemini_model_404" : "gemini_model_busy", http: res.status, model: chain[i].slice(0, 60), next: chain[i + 1] }));
    if (chain[i] === first && first !== asked) geminiModelSwap.delete(asked);
  }
  if (!res && init.signal && init.signal.aborted) throw init.signal.reason || new DOMException("The operation was aborted.", "AbortError");
  return res || geminiTimeoutResponse(chain[chain.length - 1]);
}

// One attempt through the egress object (or direct when it is off / refuses / is unreachable).
async function geminiFetchOnce(env, url, init = {}, direct = (u, i) => fetch(u, i)) {
  if (typeof infraCount === "function") infraCount("bot.ai");
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return direct(url, init);
  }
  if (!geminiEgressOn(env) || u.hostname !== GEMINI_HOST || !geminiEgressPathOk(u.pathname)) return direct(url, init);
  const body = typeof init.body === "string" ? init.body : null;
  if (body === null || body.length > GEMINI_EGRESS_MAX_BODY) return direct(url, init);
  let res;
  try {
    const stub = geminiEgressStub(env, geminiEgressPick());
    res = await geminiRaceSignal(
      stub.fetch(`https://gemini-egress${u.pathname}${geminiEgressQuery(u.search)}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(init.egressProbe ? { "x-caspier-egress-probe": "1" } : {}) },
        body,
        ...(init.signal ? { signal: init.signal } : {}),
      }),
      init.signal
    );
  } catch (e) {
    if (init.signal && init.signal.aborted) throw e;
    console.warn("gemini egress unreachable; direct fallback:", String(e?.message || e).slice(0, 120));
    return direct(url, init);
  }
  const egressErr = res.headers.get("x-caspier-egress-error");
  if (egressErr || !res.headers.get("x-caspier-egress")) {
    console.warn("gemini egress refused (" + (egressErr || "status " + res.status) + "); direct fallback");
    return direct(url, init);
  }
  if (res.status === 400) {
    // the object itself landed somewhere Gemini refuses: one direct try may leave from a better colo
    const t = await res.clone().text().catch(() => "");
    if (geminiIsRegion(t)) {
      console.warn("gemini egress region-blocked at", res.headers.get("x-caspier-egress-colo") || "?", "; direct retry");
      try {
        return await direct(url, init);
      } catch (e) {
        if (init.signal && init.signal.aborted) throw e;
        return res;
      }
    }
  }
  return res;
}

// What the object does with one request (pure: testable without workerd).
async function geminiEgressForward(request, env, fetchImpl = (u, i) => fetch(u, i), colo = "") {
  if (request.method !== "POST") return geminiEgressFail(405, "egress_method");
  const u = new URL(request.url);
  if (!geminiEgressPathOk(u.pathname)) return geminiEgressFail(404, "egress_path");
  const key = String(env.GEMINI_API_KEY || env.AI_API_KEY || "").trim();
  if (key.length < 10) return geminiEgressFail(503, "egress_no_key");
  const len = Number(request.headers.get("content-length") || 0);
  if (len > GEMINI_EGRESS_MAX_BODY) return geminiEgressFail(413, "egress_too_large");
  const buf = await request.arrayBuffer();
  if (buf.byteLength > GEMINI_EGRESS_MAX_BODY) return geminiEgressFail(413, "egress_too_large");
  let r;
  try {
    const sig = fetchTimeoutSignal(GEMINI_EGRESS_TIMEOUT_MS);
    r = await fetchImpl(`https://${GEMINI_HOST}${u.pathname}${geminiEgressQuery(u.search)}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: buf,
      ...(sig ? { signal: sig } : {}),
    });
  } catch (e) {
    return geminiEgressFail(502, e && e.name === "TimeoutError" ? "egress_timeout" : "egress_network");
  }
  const h = new Headers();
  h.set("content-type", r.headers.get("content-type") || "application/json");
  h.set("x-caspier-egress", GEMINI_EGRESS_HINT);
  if (colo) h.set("x-caspier-egress-colo", colo);
  return new Response(r.body, { status: r.status, headers: h });
}

async function geminiEgressTrace(fetchImpl = (u, i) => fetch(u, i)) {
  try {
    const sig = fetchTimeoutSignal(5000);
    const r = await fetchImpl("https://www.cloudflare.com/cdn-cgi/trace", sig ? { signal: sig } : {});
    const t = await r.text();
    const get = (k) => (new RegExp(`^${k}=(.*)$`, "m").exec(t) || [])[1] || "";
    return { colo: get("colo").slice(0, 8), loc: get("loc").slice(0, 4) };
  } catch {
    return { colo: "", loc: "" };
  }
}

export class GeminiEgress {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.where = null;
    this.whereAt = 0;
    this.locating = null;
    this.sql = null;
    try {
      this.sql = state?.storage?.sql || null;
      if (this.sql) this.sql.exec("CREATE TABLE IF NOT EXISTS nonce (n TEXT PRIMARY KEY, exp INTEGER NOT NULL)");
    } catch {
      this.sql = null;
    }
    this.seen = 0;
  }

  async locate() {
    if (!this.where || Date.now() - this.whereAt > 600_000) {
      this.where = await geminiEgressTrace();
      this.whereAt = Date.now();
    }
    return this.where;
  }

  // true = first time this nonce is seen inside its window (replay protection of the signed endpoint)
  fresh(nonce) {
    if (!this.sql) return false;
    const now = Date.now();
    if (++this.seen % 50 === 1) this.sql.exec("DELETE FROM nonce WHERE exp < ?", now);
    const hit = [...this.sql.exec("SELECT exp FROM nonce WHERE n = ?", nonce)];
    if (hit.length && hit[0].exp >= now) return false;
    this.sql.exec("INSERT OR REPLACE INTO nonce (n, exp) VALUES (?, ?)", nonce, now + 2 * GEMINI_EGRESS_SKEW_S * 1000 + 60_000);
    return true;
  }

  async fetch(request) {
    const u = new URL(request.url);
    if (u.pathname === "/__live") return handleLiveUpgrade(request, this.env);
    if (u.pathname === "/__egress/health") {
      const w = await this.locate();
      return new Response(JSON.stringify({ ok: true, hint: GEMINI_EGRESS_HINT, ...w }), { headers: { "content-type": "application/json" } });
    }
    const nonce = request.headers.get("x-caspier-egress-nonce");
    if (nonce !== null && !(GEMINI_EGRESS_NONCE_RE.test(nonce) && this.fresh(nonce))) {
      return geminiEgressFail(401, "egress_replay");
    }
    if (request.headers.get("x-caspier-egress-probe") === "1") await this.locate();
    else if (!this.where && !this.locating) this.locating = this.locate().catch(() => null).finally(() => (this.locating = null));
    const w = this.where || { colo: "" };
    return geminiEgressForward(request, this.env, undefined, w.colo);
  }
}

// ---------------------------------------------------------------------------
// Signed endpoint for callers that cannot bind the Durable Object (fallback
// transport of the learning platform). POST /internal/upstream/v1beta/models/<m>:generateContent
//   x-caspier-egress-ts    unix seconds (±120 s)
//   x-caspier-egress-nonce 16-64 chars [A-Za-z0-9_-], single use
//   x-caspier-egress-sig   hex HMAC-SHA256(GEMINI_EGRESS_SECRET, "v1\n<ts>\n<nonce>\n<path>\n<hex sha256(body)>")
// GEMINI_EGRESS_SECRET = hex HMAC-SHA256(APP_SECRET, "caspier-gemini-egress-v1") (derived in the deploy workflow;
// the bot never holds APP_SECRET). Without that secret the endpoint answers 404.
// ---------------------------------------------------------------------------
const GEMINI_EGRESS_ROUTE = "/internal/upstream";
const geminiHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function geminiSha256Hex(data) {
  return geminiHex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data));
}
async function geminiHmacHex(secret, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return geminiHex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
}
function geminiEqual(a, b) {
  a = String(a || "");
  b = String(b || "");
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function geminiEgressVerify(request, env, nowS = Math.floor(Date.now() / 1000)) {
  const secret = String(env.GEMINI_EGRESS_SECRET || "");
  if (secret.length < 32) return { ok: false, status: 404, code: "not_found" };
  if (request.method !== "POST") return { ok: false, status: 405, code: "method" };
  const u = new URL(request.url);
  const path = u.pathname.slice(GEMINI_EGRESS_ROUTE.length);
  if (!geminiEgressPathOk(path)) return { ok: false, status: 404, code: "egress_path" };
  const ts = request.headers.get("x-caspier-egress-ts") || "";
  const nonce = request.headers.get("x-caspier-egress-nonce") || "";
  const sig = (request.headers.get("x-caspier-egress-sig") || "").toLowerCase();
  if (!/^\d{9,11}$/.test(ts) || !GEMINI_EGRESS_NONCE_RE.test(nonce) || !GEMINI_EGRESS_SIG_RE.test(sig)) return { ok: false, status: 401, code: "bad_auth" };
  if (Math.abs(nowS - Number(ts)) > GEMINI_EGRESS_SKEW_S) return { ok: false, status: 401, code: "expired" };
  if (Number(request.headers.get("content-length") || 0) > GEMINI_EGRESS_MAX_BODY) return { ok: false, status: 413, code: "too_large" };
  const buf = await request.arrayBuffer();
  if (buf.byteLength > GEMINI_EGRESS_MAX_BODY) return { ok: false, status: 413, code: "too_large" };
  const want = await geminiHmacHex(secret, `v1\n${ts}\n${nonce}\n${path}\n${await geminiSha256Hex(buf)}`);
  if (!geminiEqual(want, sig)) return { ok: false, status: 401, code: "bad_sig" };
  return { ok: true, path, query: geminiEgressQuery(u.search), nonce, body: buf };
}
async function handleGeminiEgressEndpoint(request, env) {
  if (!env.GEMINI_EGRESS) return J({ error: "not_found" }, 404);
  const v = await geminiEgressVerify(request, env);
  if (!v.ok) return J({ error: v.code }, v.status);
  try {
    // the nonce decides the object, so a replayed nonce always meets the object that remembers it
    const stub = geminiEgressStub(env, geminiEgressPick(v.nonce));
    const r = await stub.fetch(`https://gemini-egress${v.path}${v.query}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-caspier-egress-nonce": v.nonce },
      body: v.body,
    });
    return new Response(r.body, { status: r.status, headers: r.headers });
  } catch (e) {
    console.error("gemini egress endpoint:", String(e?.message || e).slice(0, 120));
    return geminiEgressFail(502, "egress_unreachable");
  }
}

// GET /health/egress → where each pooled object (and so each Gemini call) leaves from.
async function handleGeminiEgressHealth(env) {
  if (!env.GEMINI_EGRESS) return J({ ok: false, configured: false }, 200);
  const out = await Promise.all(
    geminiEgressNames().map(async (name, n) => {
      try {
        const r = await geminiEgressStub(env, name).fetch("https://gemini-egress/__egress/health");
        const j = await r.json();
        return { n, colo: j.colo || "", loc: j.loc || "" };
      } catch (e) {
        return { n, error: String(e?.message || "unreachable").slice(0, 80) };
      }
    })
  );
  const blocked = new Set(["HK", "CN", "IR", "RU", "KP", "SY", "CU", "BY"]);
  return J({
    ok: out.every((o) => o.loc && !blocked.has(o.loc)),
    configured: true,
    hint: GEMINI_EGRESS_HINT,
    key_configured: String(env.GEMINI_API_KEY || env.AI_API_KEY || "").trim().length >= 10,
    signed_endpoint: String(env.GEMINI_EGRESS_SECRET || "").length >= 32,
    objects: out,
  });
}

// GET /health/ai → one tiny real Gemini call through the same path the bot uses. Returns only diagnostics:
// path (egress/direct), colo, HTTP status, Google's error.status word, ≤120 chars of error.message (keys redacted),
// model, latency. Never the key, never user text. At most 3 probes per minute per isolate.
let geminiProbeHits = [];
async function handleGeminiProbe(request, env) {
  const now = Date.now();
  geminiProbeHits = geminiProbeHits.filter((t) => now - t < 60_000);
  if (geminiProbeHits.length >= 3) return J({ ok: false, error: "rate_limited" }, 429);
  geminiProbeHits.push(now);
  const key = String(env.GEMINI_API_KEY || env.AI_API_KEY || "").trim();
  const model = geminiTextModel(env);
  const base = { worker_colo: String(request?.cf?.colo || ""), egress: geminiEgressOn(env) ? GEMINI_EGRESS_HINT : "direct", model_configured: model };
  if (key.length < 10) return J({ ok: false, ...base, error: "no_key" });
  const t0 = Date.now();
  let res;
  try {
    const sig = fetchTimeoutSignal(20_000);
    res = await geminiFetch(env, `https://${GEMINI_HOST}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "ping" }] }], generationConfig: { maxOutputTokens: 64, temperature: 0, thinkingConfig: { thinkingBudget: 0 } } }),
      egressProbe: true,
      ...(sig ? { signal: sig } : {}),
    });
  } catch (e) {
    return J({ ok: false, ...base, error: e && e.name === "TimeoutError" ? "timeout" : "network", latency_ms: Date.now() - t0 });
  }
  const text = await res.text().catch(() => "");
  const info = res.ok ? { status: "", message: "" } : geminiErrorInfo(res.status, text);
  let finish = "";
  let hasText = false;
  if (res.ok) {
    try {
      const j = JSON.parse(text);
      finish = String(j?.candidates?.[0]?.finishReason || j?.promptFeedback?.blockReason || "").slice(0, 40);
      hasText = (j?.candidates?.[0]?.content?.parts || []).some((p) => p && typeof p.text === "string" && p.text.trim());
    } catch {}
  }
  if (!res.ok) console.log(JSON.stringify({ evt: "gemini_probe", http: res.status, status: info.status, message: info.message }));
  return J({
    ok: res.ok,
    ...base,
    via: res.headers.get("x-caspier-egress") ? "egress" : "direct",
    proxy_colo: res.headers.get("x-caspier-egress-colo") || "",
    upstream_http_status: res.status,
    upstream_error_status: info.status,
    upstream_error_message: info.message,
    region_blocked: !res.ok && geminiIsRegion(text),
    finish_reason: finish,
    has_text: hasText,
    model_used: geminiUsedModel.get(res) || model,
    latency_ms: Date.now() - t0,
  });
}
