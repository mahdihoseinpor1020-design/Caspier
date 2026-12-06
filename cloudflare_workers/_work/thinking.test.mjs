// Thinking models: thinkingConfig is sent, a model that rejects it is retried without it, and an empty
// MAX_TOKENS answer is retried once with thinkingBudget 0 and a bigger cap.
// Run: node --test cloudflare_workers/_work/thinking.test.mjs   (after python3 cloudflare_workers/_work/build.py)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBot } from "./edge_harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const KEY = "AIza" + "t".repeat(35);
const ctx = { waitUntil() {}, passThroughOnException() {} };
let bodies = [];
let gemini = () => Response.json({ candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }] });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  if (u.hostname === "www.cloudflare.com") return new Response("colo=SJC\nloc=US\n");
  if (u.hostname === "generativelanguage.googleapis.com") { const b = JSON.parse(init.body); bodies.push(b); return gemini(b, bodies.length); }
  return new Response("not mocked", { status: 500 });
};
const probe = async (tag, env) => {
  const bot = await loadBot(tag);
  env.ENGINEER_TOKEN = "e".repeat(32);
  return (await bot.default.fetch(new Request("https://bot.test/health/ai", { headers: { "x-caspier-engineer": "e".repeat(32) } }), env, ctx)).json();
};

test("empty MAX_TOKENS answer → one retry with thinkingBudget 0 and a larger cap", async () => {
  bodies = [];
  gemini = (b, n) => (n === 1
    ? Response.json({ candidates: [{ content: { role: "model" }, finishReason: "MAX_TOKENS" }] })
    : Response.json({ candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }] }));
  const j = await probe("think1", { GEMINI_API_KEY: KEY });
  assert.equal(j.ok, true); assert.equal(j.has_text, true);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.deepEqual(bodies[1].generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.ok(bodies[1].generationConfig.maxOutputTokens >= 1024);
});

test("400 INVALID_ARGUMENT for thinkingConfig → retried without it; key errors are not retried", async () => {
  bodies = [];
  gemini = (b) => (b.generationConfig.thinkingConfig
    ? Response.json({ error: { code: 400, status: "INVALID_ARGUMENT", message: "thinking_budget is not supported by this model" } }, { status: 400 })
    : Response.json({ candidates: [{ content: { parts: [{ text: "pong" }] }, finishReason: "STOP" }] }));
  const j = await probe("think2", { GEMINI_API_KEY: KEY, AI_MODEL: "gemini-2.0-flash" });
  assert.equal(j.ok, true);
  assert.equal(bodies.length, 2); assert.equal(bodies[1].generationConfig.thinkingConfig, undefined);
  bodies = [];
  gemini = () => Response.json({ error: { code: 400, status: "INVALID_ARGUMENT", message: "API key not valid." } }, { status: 400 });
  const k = await probe("think3", { GEMINI_API_KEY: KEY, AI_MODEL: "gemini-2.0-flash" });
  assert.equal(k.ok, false); assert.equal(bodies.length, 1);
});

test("every bot Gemini text call sends thinkingConfig and a cap ≥ 1024", () => {
  for (const f of ["bot.pro.js", "bot.src.js"]) {
    const src = fs.readFileSync(path.join(here, f), "utf8");
    const caps = [...src.matchAll(/maxOutputTokens:\s*(\d+)/g)].map((m) => +m[1]);
    assert.ok(caps.length > 0, f);
    for (const c of caps) assert.ok(c >= 1024, `${f}: maxOutputTokens ${c}`);
    assert.equal((src.match(/maxOutputTokens/g) || []).length, (src.match(/thinkingConfig/g) || []).length, `${f}: every call sets thinkingConfig`);
  }
});
