// Gemini US egress: GeminiEgress Durable Object, signed endpoint, /health/ai probe, fallbacks.
// Run: node --test cloudflare_workers/_work/egress.test.mjs   (after python3 cloudflare_workers/_work/build.py)
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { loadBot } from "./edge_harness.mjs";
const ENG_T = "e".repeat(32);
const ENG_H = { headers: { "x-caspier-engineer": ENG_T } };

const bot = await loadBot("egress");
const { GeminiEgress } = bot;
const KEY = "AIza" + "x".repeat(35);
const SECRET = "s".repeat(64);
const GOOD_PATH = "/v1beta/models/gemini-flash-latest:generateContent";

function sqlState() {
  const db = new DatabaseSync(":memory:");
  return {
    storage: {
      sql: {
        exec(q, ...p) {
          if (/^\s*create/i.test(q)) {
            db.exec(q);
            return [];
          }
          const st = db.prepare(q);
          if (/^\s*select/i.test(q)) return st.all(...p);
          st.run(...p);
          return [];
        },
      },
    },
  };
}
function fakeNs(env, { throwOnFetch = false } = {}) {
  const objs = new Map();
  const gets = [];
  return {
    gets,
    objs,
    idFromName: (n) => `id:${n}`,
    get(id, opts) {
      gets.push({ id, opts });
      if (!objs.has(id)) objs.set(id, new GeminiEgress(sqlState(), env));
      const o = objs.get(id);
      return {
        fetch: async (input, init) => {
          if (throwOnFetch) throw new Error("Durable Object unreachable");
          return o.fetch(input instanceof Request ? input : new Request(input, init));
        },
      };
    },
  };
}
// global fetch mock: Gemini + the Cloudflare trace
let calls = [];
let gemini = () => Response.json({ candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }] });
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  const u = new URL(url);
  const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
  calls.push({ url, headers, body: init.body });
  if (u.hostname === "www.cloudflare.com") return new Response("fl=1\ncolo=SJC\nloc=US\n");
  if (u.hostname === "generativelanguage.googleapis.com") return gemini(u, headers);
  return new Response("not mocked", { status: 500 });
};
const reset = () => {
  calls = [];
  gemini = () => Response.json({ candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }] });
};
const ctx = { waitUntil() {}, passThroughOnException() {} };
const hex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const sign = (secret, ts, nonce, path, body) => crypto.createHmac("sha256", secret).update(`v1\n${ts}\n${nonce}\n${path}\n${hex(body)}`).digest("hex");
async function signed(env, { path = GOOD_PATH, body = '{"contents":[]}', ts = Math.floor(Date.now() / 1000), nonce = crypto.randomBytes(12).toString("hex"), sig, secret = SECRET } = {}) {
  const s = sig || sign(secret, ts, nonce, path, body);
  return bot.default.fetch(
    new Request(`https://bot.test/internal/upstream${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-caspier-egress-ts": String(ts), "x-caspier-egress-nonce": nonce, "x-caspier-egress-sig": s },
      body,
    }),
    env,
    ctx
  );
}

test("DO forwards only allowed Gemini paths, adds the key itself, drops query keys", async () => {
  reset();
  const o = new GeminiEgress(sqlState(), { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY });
  const ok = await o.fetch(new Request(`https://gemini-egress${GOOD_PATH}?key=stolen&alt=sse`, { method: "POST", body: "{}" }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("x-caspier-egress"), "wnam");
  const g = calls.find((c) => c.url.includes("generativelanguage"));
  assert.equal(g.url, `https://generativelanguage.googleapis.com${GOOD_PATH}?alt=sse`);
  assert.equal(g.headers.get("x-goog-api-key"), KEY);
  for (const bad of ["/v1beta/models/x:countTokens", "/v1/files", "/v1beta/models/../../x:generateContent", "/https://evil.example/x"]) {
    calls = [];
    const r = await o.fetch(new Request(`https://gemini-egress${bad}`, { method: "POST", body: "{}" }));
    assert.equal(r.status, 404, bad);
    assert.ok(r.headers.get("x-caspier-egress-error"));
    assert.equal(calls.filter((c) => !c.url.includes("cloudflare.com")).length, 0, "nothing forwarded for " + bad);
  }
  const get = await o.fetch(new Request(`https://gemini-egress${GOOD_PATH}`));
  assert.equal(get.status, 405);
  const big = await o.fetch(new Request(`https://gemini-egress${GOOD_PATH}`, { method: "POST", body: "x".repeat(4 * 1024 * 1024 + 1) }));
  assert.equal(big.status, 413);
  const nokey = await new GeminiEgress(sqlState(), {}).fetch(new Request(`https://gemini-egress${GOOD_PATH}`, { method: "POST", body: "{}" }));
  assert.equal(nokey.status, 503);
  assert.equal(nokey.headers.get("x-caspier-egress-error"), "egress_no_key");
});

test("DO passes Gemini errors through unchanged (region/key/quota mapping happens in the caller)", async () => {
  reset();
  gemini = () => Response.json({ error: { code: 400, status: "FAILED_PRECONDITION", message: "User location is not supported for the API use." } }, { status: 400 });
  const o = new GeminiEgress(sqlState(), { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY });
  const r = await o.fetch(new Request(`https://gemini-egress${GOOD_PATH}`, { method: "POST", body: "{}" }));
  assert.equal(r.status, 400);
  assert.match(await r.text(), /location is not supported/);
});

test("health endpoint uses locationHint wnam on a fixed pool and reports colo", async () => {
  reset();
  const env = { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY };
  env.GEMINI_EGRESS = fakeNs(env);
  const r = await bot.default.fetch(new Request("https://bot.test/health/egress", ENG_H), env, ctx);
  const j = await r.json();
  assert.equal(j.configured, true);
  assert.equal(j.objects.length, 4);
  assert.ok(j.objects.every((o) => o.colo === "SJC" && o.loc === "US"));
  assert.equal(j.ok, true);
  assert.ok(env.GEMINI_EGRESS.gets.every((g) => g.opts && g.opts.locationHint === "wnam"));
  assert.deepEqual([...new Set(env.GEMINI_EGRESS.gets.map((g) => g.id))].sort(), [0, 1, 2, 3].map((i) => `id:gemini-wnam-v1-${i}`));
});

test("signed endpoint: good signature forwards; bad sig / expired / replay / bad path / no secret are refused", async () => {
  reset();
  const env = { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY, GEMINI_EGRESS_SECRET: SECRET };
  env.GEMINI_EGRESS = fakeNs(env);
  const nonce = "n" + "0123456789abcdef".repeat(2);
  const ok = await signed(env, { nonce });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("x-caspier-egress"), "wnam");
  assert.ok(env.GEMINI_EGRESS.gets.every((g) => g.opts.locationHint === "wnam"));
  const replay = await signed(env, { nonce });
  assert.equal(replay.status, 401, "replayed nonce");
  assert.equal((await signed(env, { sig: "0".repeat(64) })).status, 401, "bad sig");
  assert.equal((await signed(env, { secret: "t".repeat(64) })).status, 401, "wrong secret");
  assert.equal((await signed(env, { ts: Math.floor(Date.now() / 1000) - 600 })).status, 401, "expired");
  assert.equal((await signed(env, { ts: Math.floor(Date.now() / 1000) + 600 })).status, 401, "future");
  const tampered = await bot.default.fetch(
    new Request(`https://bot.test/internal/upstream${GOOD_PATH}`, {
      method: "POST",
      headers: { "x-caspier-egress-ts": String(Math.floor(Date.now() / 1000)), "x-caspier-egress-nonce": "abcdefabcdefabcdef12", "x-caspier-egress-sig": sign(SECRET, Math.floor(Date.now() / 1000), "abcdefabcdefabcdef12", GOOD_PATH, "{}") },
      body: '{"other":1}',
    }),
    env,
    ctx
  );
  assert.equal(tampered.status, 401, "body changed after signing");
  assert.equal((await signed(env, { path: "/v1beta/models/x:countTokens" })).status, 404, "path not allowed");
  const off = { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY };
  off.GEMINI_EGRESS = fakeNs(off);
  assert.equal((await signed(off)).status, 404, "no secret → endpoint off");
  const gCalls = calls.filter((c) => c.url.includes("generativelanguage"));
  assert.equal(gCalls.length, 1, "only the first, valid request reached Gemini");
});

test("/health/ai probe: egress path, colo, model 404 fallback, redaction, rate limit", async () => {
  reset();
  gemini = (u) =>
    u.pathname.includes("gemini-flash-latest")
      ? Response.json({ error: { code: 404, status: "NOT_FOUND", message: `models/gemini-flash-latest is not found; key=${KEY}` } }, { status: 404 })
      : Response.json({ candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }] });
  // AI_MODEL still overrides the default (here: a retired alias → the chain answers with the stable model)
  const env = { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY, AI_MODEL: "gemini-flash-latest" };
  env.GEMINI_EGRESS = fakeNs(env);
  const r = await bot.default.fetch(new Request("https://bot.test/health/ai", ENG_H), env, ctx);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.via, "egress");
  assert.equal(j.proxy_colo, "SJC");
  assert.equal(j.model_configured, "gemini-flash-latest");
  assert.equal(j.model_used, "gemini-3.6-flash");
  assert.equal(j.upstream_http_status, 200);
  assert.equal(j.has_text, true);
  assert.ok(typeof j.latency_ms === "number");
  assert.ok(!JSON.stringify(j).includes(KEY));
  // without AI_MODEL the default is the stable model (not the overloaded alias), asked first
  reset();
  const env0 = { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY };
  env0.GEMINI_EGRESS = fakeNs(env0);
  const j0 = await (await bot.default.fetch(new Request("https://bot.test/health/ai", ENG_H), env0, ctx)).json();
  assert.equal(j0.model_configured, "gemini-3.6-flash");
  assert.equal(j0.model_used, "gemini-3.6-flash");
  assert.match(calls.find((c) => c.url.includes("generativelanguage")).url, /\/models\/gemini-3\.6-flash:generateContent/);
  // a failing call reports Google's status word and a redacted reason
  gemini = () => Response.json({ error: { code: 400, status: "INVALID_ARGUMENT", message: `API key not valid. key ${KEY} please pass a valid API key.` } }, { status: 400 });
  const env2 = { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY, AI_MODEL: "gemini-2.5-flash" };
  env2.GEMINI_EGRESS = fakeNs(env2);
  const j2 = await (await bot.default.fetch(new Request("https://bot.test/health/ai", ENG_H), env2, ctx)).json();
  assert.equal(j2.ok, false);
  assert.equal(j2.upstream_http_status, 400);
  assert.equal(j2.upstream_error_status, "INVALID_ARGUMENT");
  assert.ok(j2.upstream_error_message.length <= 120);
  assert.ok(!j2.upstream_error_message.includes(KEY) && j2.upstream_error_message.includes("[key]"));
  await bot.default.fetch(new Request("https://bot.test/health/ai", ENG_H), env2, ctx);
  const limited = await bot.default.fetch(new Request("https://bot.test/health/ai", ENG_H), env2, ctx);
  assert.equal(limited.status, 429);
});

test("signed endpoint reports an unreachable object with an egress error (callers then go direct)", async () => {
  reset();
  const env = { ENGINEER_TOKEN: ENG_T, GEMINI_API_KEY: KEY, GEMINI_EGRESS_SECRET: SECRET };
  env.GEMINI_EGRESS = fakeNs(env, { throwOnFetch: true });
  const r = await signed(env);
  assert.equal(r.status, 502);
  assert.equal(r.headers.get("x-caspier-egress-error"), "egress_unreachable");
});
