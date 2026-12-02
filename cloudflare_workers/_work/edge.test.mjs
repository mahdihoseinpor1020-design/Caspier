// Edge Runtime v2 tests: actors, priority dispatcher, ordering, caching, concurrency.
// Run: node --test cloudflare_workers/_work/edge.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { loadBot, makeWorld } from "./edge_harness.mjs";

let n = 0;
async function world(opts) {
  const botMod = await loadBot(`edge${++n}`);
  const w = makeWorld({ ...opts, botMod });
  globalThis.fetch = w.mockFetch;
  return w;
}

test("webhook update is handled by the user's actor and answered", async () => {
  const w = await world({ tgMs: 5, sbMs: 5, users: 1 });
  const res = await w.webhook(w.msg("700000000", "/help"));
  assert.equal(res.status, 200);
  await w.settle();
  assert.ok(w.stats.sent.some((m) => m.chat_id === "700000000"));
  assert.equal(w.env.USER_ACTOR.objs.size, 1);
});

test("updates of one user are processed strictly in order, even with network jitter", async () => {
  const w = await world({ tgMs: 2, sbMs: 2, jitter: 40, users: 1 });
  const uid = "700000000";
  const cmds = ["/help", "/rules", "/channel", "/help", "/rules", "/channel"];
  await Promise.all(cmds.map((c) => w.webhook(w.msg(uid, c))));
  await w.settle();
  const kinds = w.stats.sent
    .filter((m) => m.chat_id === uid)
    .map((m) =>
      m.text.includes("راهنمای") ? "/help" : m.text.includes("منشور") ? "/rules" : m.text.includes("کانال") ? "/channel" : "?"
    );
  assert.deepEqual(kinds, cmds);
});

test("hot user row cache inside the actor removes repeated Supabase reads", async () => {
  const w = await world({ tgMs: 1, sbMs: 1, users: 1 });
  for (let i = 0; i < 6; i++) await w.webhook(w.msg("700000000", "/rules"));
  await w.settle();
  assert.ok(w.stats.sbMemberGets <= 2, `member GETs = ${w.stats.sbMemberGets}`);

  const legacy = makeWorld({ tgMs: 1, sbMs: 1, users: 1, edge: false, botMod: await loadBot(`legacy${++n}`) });
  globalThis.fetch = legacy.mockFetch;
  for (let i = 0; i < 6; i++) await legacy.webhook(legacy.msg("700000000", "/rules"));
  await legacy.settle();
  assert.equal(legacy.stats.sbMemberGets, 6);
});

test("dispatcher sends higher priority lanes first", async () => {
  const w = await world({ tgMs: 1, sbMs: 1 });
  const items = [];
  for (let i = 0; i < 8; i++) items.push({ chat: String(800 + i), priority: 3, payload: { text: `bulk ${i}` } });
  items.push({ chat: "900", priority: 1, payload: { text: "OTP 123456" } });
  items.push({ chat: "901", priority: 2, payload: { text: "notice" } });
  const stub = w.env.DISPATCHER.get(w.env.DISPATCHER.idFromName("global-dispatcher"));
  // enqueue without letting the alarm run yet
  const disp = w.env.DISPATCHER.objs.get("global-dispatcher");
  disp.insert(items);
  await stub.fetch("https://dispatcher.internal/kick?wait=1", { method: "POST" });
  await w.settle();
  const order = w.stats.sent.map((m) => m.text);
  assert.equal(order[0], "OTP 123456");
  assert.equal(order[1], "notice");
  assert.equal(order.length, 10);
});

test("dispatcher honours Telegram 429 retry_after and still delivers", async () => {
  const w = await world({ tgMs: 1, sbMs: 1 });
  w.set429(1);
  const stub = w.env.DISPATCHER.get(w.env.DISPATCHER.idFromName("global-dispatcher"));
  await stub.fetch("https://dispatcher.internal/enqueue", {
    method: "POST",
    body: JSON.stringify({ items: [{ chat: "42", priority: 2, payload: { text: "after 429" } }] }),
  });
  await w.settle();
  assert.ok(w.stats.sent.some((m) => m.text === "after 429"));
  const st = await (await stub.fetch("https://dispatcher.internal/stats")).json();
  assert.ok(st.retried >= 1);
});

test("dispatcher dedups by key and respects the global rate", async () => {
  const w = await world({ tgMs: 1, sbMs: 1 });
  const disp = w.env.DISPATCHER.get(w.env.DISPATCHER.idFromName("global-dispatcher"));
  const items = [];
  for (let i = 0; i < 60; i++) items.push({ chat: String(1000 + i), priority: 3, payload: { text: `m${i}` } });
  items.push({ chat: "1000", priority: 3, payload: { text: "dup" }, dedup: "same" });
  items.push({ chat: "1000", priority: 3, payload: { text: "dup" }, dedup: "same" });
  const t0 = performance.now();
  await disp.fetch("https://dispatcher.internal/enqueue", { method: "POST", body: JSON.stringify({ items }) });
  await w.settle();
  const secs = (performance.now() - t0) / 1000;
  assert.equal(w.stats.sent.filter((m) => m.text === "dup").length, 1);
  assert.equal(w.stats.sent.length, 61);
  // 61 messages at <=25 per 1s window need at least two full windows.
  assert.ok(secs >= 1.95, `61 messages in ${secs}s breaks the 25/s cap`);
});

test("100 users at once: every user is answered, users run in parallel", async () => {
  const w = await world({ tgMs: 30, sbMs: 40, jitter: 20, users: 100 });
  const t0 = performance.now();
  const res = await Promise.all([...w.members.keys()].map((uid) => w.webhook(w.msg(uid, "/rules"))));
  await w.settle();
  const ms = performance.now() - t0;
  assert.ok(res.every((r) => r.status === 200));
  const answered = new Set(w.stats.sent.map((m) => m.chat_id));
  assert.equal(answered.size, 100);
  assert.ok(ms < 2500, `took ${ms}ms`);
});
