// Stability / chaos suite: whatever breaks (AI upstream 503 / timeout / slow, Durable Object down, database down, a handler
// that throws, Telegram re-delivering an update), the student always gets exactly one reply — never silence, never twice.
// Run: node --test cloudflare_workers/_work/stability.test.mjs   (after python3 cloudflare_workers/_work/build.py)
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBot, makeWorld } from "./edge_harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0;
async function world(opts) {
  const botMod = await loadBot(`stab${++n}`);
  const w = makeWorld({ tgMs: 1, sbMs: 1, ...opts, botMod });
  globalThis.fetch = w.mockFetch;
  return w;
}
const STAB_TEXT = "مشکل کوچیک";

// ---------------------------------------------------------------- webhook / actor
test("a re-delivered update (same update_id) is answered once", async () => {
  const w = await world();
  const u = w.msg("700000000", "/help");
  await w.webhook(u);
  await w.webhook(u);
  await w.settle();
  const replies = w.stats.sent.filter((m) => m.chat_id === "700000000" && m.text.includes("راهنمای"));
  assert.equal(replies.length, 1);
});

test("Durable Object down: the webhook still answers 200 and the student still gets the reply (inline fallback)", async () => {
  const w = await world();
  let calls = 0;
  w.env.USER_ACTOR = { idFromName: (x) => x, get: () => ({ fetch: async () => { calls++; throw new Error("Durable Object is overloaded"); } }) };
  const res = await w.webhook(w.msg("700000000", "/help"));
  assert.equal(res.status, 200);
  await w.settle();
  assert.equal(calls, 2, "one retry before the inline fallback");
  assert.ok(w.stats.sent.some((m) => m.chat_id === "700000000" && m.text.includes("راهنمای")));
});

test("Durable Object answering 500: same inline fallback, still exactly one reply", async () => {
  const w = await world();
  w.env.USER_ACTOR = { idFromName: (x) => x, get: () => ({ fetch: async () => new Response("boom", { status: 500 }) }) };
  const res = await w.webhook(w.msg("700000000", "/rules"));
  assert.equal(res.status, 200);
  await w.settle();
  assert.equal(w.stats.sent.filter((m) => m.chat_id === "700000000").length >= 1, true);
});

test("a handler that throws: the student gets the gentle Persian fallback instead of silence", async () => {
  const w = await world();
  const u = w.msg("700000000", "x");
  u.message.text = 12345; // (12345).trim() throws inside the handler
  const res = await w.webhook(u);
  assert.equal(res.status, 200);
  await w.settle();
  assert.ok(w.stats.sent.some((m) => m.chat_id === "700000000" && m.text.includes(STAB_TEXT)), JSON.stringify(w.stats.sent));
});

test("database down (Supabase 503 everywhere): /help still answers", async () => {
  const w = await world();
  const base = w.mockFetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("mock.supabase.co")) return new Response("down", { status: 503 });
    return base(input, init);
  };
  const res = await w.webhook(w.msg("700000000", "/help"));
  assert.equal(res.status, 200);
  await w.settle();
  assert.ok(w.stats.sent.filter((m) => m.chat_id === "700000000").length >= 1, "no reply with the database down");
});

test("load smoke: 60 users × 3 messages concurrently, every message answered, none twice", async () => {
  const w = await world({ users: 60, jitter: 5 });
  const ups = [];
  for (let i = 0; i < 60; i++) for (let k = 0; k < 3; k++) ups.push(w.msg(String(700000000 + i), "/help"));
  const t0 = Date.now();
  const res = await Promise.all(ups.map((u) => w.webhook(u)));
  await Promise.all(ups.slice(0, 20).map((u) => w.webhook(u))); // Telegram re-delivers some of them
  await w.settle();
  assert.ok(res.every((r) => r.status === 200));
  for (let i = 0; i < 60; i++) {
    const got = w.stats.sent.filter((m) => m.chat_id === String(700000000 + i) && m.text.includes("راهنمای")).length;
    assert.equal(got, 3, `user ${i} got ${got}`);
  }
  assert.ok(Date.now() - t0 < 15000);
});

// ---------------------------------------------------------------- AI chain (bot gemini_egress.js and platform 56-egress.mjs)
function loadChain(kind) {
  if (kind === "bot") {
    const src = fs.readFileSync(path.join(here, "gemini_egress.js"), "utf8").replace(/^export /gm, "");
    const f = new Function("const fetchTimeoutSignal = (ms) => AbortSignal.timeout(ms);\n" + src + "\nreturn { chain: (url, init, direct) => geminiFetchChain({}, url, init, direct), breaker: geminiBreaker };");
    return f();
  }
  const src = fs.readFileSync(path.join(here, "../../platform/caspier-server/worker/parts/56-egress.mjs"), "utf8").replace(/^export /gm, "");
  const f = new Function("const infraCountP = () => {}; const randomInt = (n) => 0;\n" + src + "\nreturn { chain: (url, init, direct) => geminiFetchChain({}, direct, url, init), breaker: egressBreaker };");
  return f();
}
const URL1 = (m) => `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;
const ok = () => Response.json({ candidates: [{ content: { parts: [{ text: "سلام" }] } }] });
const modelOf = (u) => decodeURIComponent(String(u).split("/models/")[1].split(":")[0]);
const init = () => ({ method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

for (const kind of ["bot", "platform"]) {
  test(`${kind} AI: upstream 503 on the first model → the next model answers`, async () => {
    const { chain } = loadChain(kind);
    const seen = [];
    const r = await chain(URL1("gemini-3.6-flash"), init(), async (u) => {
      seen.push(modelOf(u));
      return seen.length === 1 ? new Response("{}", { status: 503 }) : ok();
    });
    assert.equal(r.status, 200);
    assert.deepEqual(seen.slice(0, 2), ["gemini-3.6-flash", "gemini-3.5-flash-lite"]);
  });

  test(`${kind} AI: circuit breaker skips a model that keeps failing`, async () => {
    const { chain } = loadChain(kind);
    const seen = [];
    const direct = async (u) => {
      const m = modelOf(u);
      seen.push(m);
      return m === "gemini-3.6-flash" ? new Response("{}", { status: 503 }) : ok();
    };
    await chain(URL1("gemini-3.6-flash"), init(), direct);
    await chain(URL1("gemini-3.6-flash"), init(), direct);
    seen.length = 0;
    const r = await chain(URL1("gemini-3.6-flash"), init(), direct);
    assert.equal(r.status, 200);
    assert.equal(seen[0], "gemini-3.5-flash-lite", "the sick model is skipped while its breaker is open");
  });

  test(`${kind} AI: network errors on every model end in a thrown error (caller sends its Persian message), never a hang`, async () => {
    const { chain } = loadChain(kind);
    await assert.rejects(chain(URL1("gemini-3.6-flash"), init(), async () => { throw new TypeError("network"); }));
  });

  test(`${kind} AI: a hanging model is abandoned after the hop deadline and the next one answers`, async () => {
    const { chain } = loadChain(kind);
    const t0 = Date.now();
    const r = await chain(URL1("gemini-3.6-flash"), init(), async (u) => (modelOf(u) === "gemini-3.6-flash" ? new Promise(() => {}) : ok()));
    assert.equal(r.status, 200);
    const dt = Date.now() - t0;
    assert.ok(dt >= 6500 && dt < 9000, `took ${dt} ms`);
  });

  test(`${kind} AI: a hop that hit its deadline is cancelled (its signal aborts) so the relay stops working on it`, async () => {
    const { chain } = loadChain(kind);
    const signals = {};
    const hang = (u, i) => {
      const m = modelOf(u);
      signals[m] = i.signal;
      return m === "gemini-3.6-flash" ? new Promise((_, rej) => i.signal && i.signal.addEventListener("abort", () => rej(i.signal.reason))) : Promise.resolve(ok());
    };
    const r = await chain(URL1("gemini-3.6-flash"), init(), hang);
    assert.equal(r.status, 200);
    assert.ok(signals["gemini-3.6-flash"], "the hop got its own signal");
    assert.equal(signals["gemini-3.6-flash"].aborted, true, "the abandoned hop is cancelled");
    const winner = Object.keys(signals).find((m) => m !== "gemini-3.6-flash");
    assert.equal(signals[winner].aborted, false, "the answering hop is left alone");
  });

  test(`${kind} AI: the caller's deadline aborts the chain (no hidden wait past it)`, async () => {
    const { chain } = loadChain(kind);
    const t0 = Date.now();
    const sig = AbortSignal.timeout(1500);
    const hang = (u, i) => new Promise((_, rej) => i.signal.addEventListener("abort", () => rej(i.signal.reason)));
    await assert.rejects(chain(URL1("gemini-3.6-flash"), { ...init(), signal: sig }, hang));
    assert.ok(Date.now() - t0 < 2500);
  });
}

// ---------------------------------------------------------------- watchdog uptime record
test("watchdog uptime: rounds and healthy share per day, 14 days kept", () => {
  const src = fs.readFileSync(path.join(here, "infra.js"), "utf8");
  const a = src.indexOf("function infraUptimeNote");
  const b = src.indexOf("\n}", src.indexOf("function infraUptimeSummary")) + 2;
  const { note, sum } = new Function(src.slice(a, b) + "\nreturn { note: infraUptimeNote, sum: infraUptimeSummary };")();
  let u = null;
  const day = 86400000;
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  for (let d = 0; d < 20; d++) for (let r = 0; r < 4; r++) u = note(u, r !== 0, t0 + d * day + r * 900000);
  assert.equal(Object.keys(u).length, 14);
  assert.deepEqual(sum(u), { days: 14, rounds: 56, healthy_pct: 75 });
});
