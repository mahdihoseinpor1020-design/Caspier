// Broadcast ("پیام همگانی") end to end: admin panel -> bot dispatcher (P3 lane) -> Telegram.
// Runs against the LIVE schema shape (legacy casper_broadcasts without html/started_at/updated_at, BIGINT member ids)
// and the Workers FREE plan limit of 50 subrequests per invocation.
// Run: node --test cloudflare_workers/_work/broadcast.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { loadWorkers, makeWorld, member, SUBREQ_LIMIT } from "./pro_harness.mjs";

async function world(opts = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, opts);
  globalThis.fetch = w.mockFetch;
  return w;
}
function seedMembers(w, n, start = 5000) {
  const ids = [];
  for (let i = 0; i < n; i++) {
    const id = String(start + i);
    w.db.members.set(id, member(id));
    ids.push(id);
  }
  return ids;
}
const perSecondPeak = (sent) => {
  const buckets = new Map();
  for (const m of sent) {
    const k = Math.floor(m.at / 1000);
    buckets.set(k, (buckets.get(k) || 0) + 1);
  }
  return Math.max(0, ...buckets.values());
};
async function until(fn, ms = 20000, step = 50) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}

test("root cause: creating a broadcast on the LIVE legacy table (no html column) used to fail; now it is stored", async () => {
  const w = await world({ legacyBroadcasts: true });
  const token = await w.adminToken();
  const r = await w.adminCall("/api/broadcasts", { method: "POST", token, json: { body: "<b>سلام {name}</b>", statuses: ["verified"], html: true } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const row = w.db.broadcasts.find((b) => b.id === r.json.id);
  assert.ok(row, "broadcast row stored");
  assert.equal(row.parse_mode, "HTML", "html flag kept as legacy parse_mode");
  assert.equal("html" in row, false);
  assert.equal(row.status, "draft");
});

test("admin -> bot dispatcher -> delivery: 429 retry_after honoured, 403 marked blocked, no duplicates, ≤ 50 subrequests per invocation, ≤ 30 msg/s", async () => {
  const w = await world({ legacyBroadcasts: true });
  const ids = seedMembers(w, 45);
  w.T.blocked.add(ids[3]);
  w.T.blocked.add(ids[17]);
  w.T.fail429 = 3;
  w.T.retryAfter = 1;
  const token = await w.adminToken();

  const aud = await w.adminCall("/api/audience?statuses=verified", { token });
  assert.equal(aud.json.total, 45);

  const c = await w.adminCall("/api/broadcasts", { method: "POST", token, json: { body: "سلام {name}، خبر تازه!", statuses: ["verified"], button_text: "باز کردن", button_url: "https://caspier.example/app" } });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const bid = c.json.id;

  const s = await w.adminCall(`/api/broadcasts/${bid}/start`, { method: "POST", token, json: { skip_test: true } });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  assert.equal(s.json.engine, "bot_dispatcher", "delivery handed to the bot's priority dispatcher");
  assert.equal(s.json.queued, 45);

  // progress is visible while sending
  const t1 = await w.adminCall(`/api/broadcasts/${bid}/tick`, { method: "POST", token, json: {} });
  assert.equal(t1.status, 200);
  assert.equal(t1.json.total, 45);
  assert.ok("pending" in t1.json.counts && "sent" in t1.json.counts);

  const ok = await until(() => w.db.broadcasts.find((b) => b.id === bid)?.status === "done", 25000);
  await w.settle();
  assert.ok(ok, `broadcast finished (status=${w.db.broadcasts.find((b) => b.id === bid)?.status})`);

  const byChat = new Map();
  for (const m of w.T.sent) byChat.set(m.chat_id, (byChat.get(m.chat_id) || 0) + 1);
  for (const id of ids) {
    if (id === ids[3] || id === ids[17]) assert.equal(byChat.get(id) || 0, 0);
    else assert.equal(byChat.get(id), 1, `exactly one message for ${id}`);
  }
  const msg = w.T.sent.find((m) => m.chat_id === ids[0]);
  assert.equal(msg.text, `سلام عضو${ids[0]}، خبر تازه!`);
  assert.equal(msg.reply_markup.inline_keyboard[0][0].url, "https://caspier.example/app");

  const tg = w.db.targets.filter((t) => t.broadcast_id === bid);
  assert.equal(tg.filter((t) => t.status === "sent").length, 43);
  assert.equal(tg.filter((t) => t.status === "blocked").length, 2);
  assert.ok(tg.filter((t) => t.status === "blocked").every((t) => /blocked/i.test(t.error)));
  assert.equal(tg.filter((t) => t.status === "pending").length, 0);

  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT, `max subrequests per invocation = ${w.maxSubrequests()}`);
  assert.ok(perSecondPeak(w.T.sent) <= 30, `peak ${perSecondPeak(w.T.sent)} msg/s`);
  const after429 = w.T.calls.filter((c) => c.method === "sendMessage");
  assert.ok(after429.length >= 45 + 3 - 0, "the three 429-ed sends were retried");

  const t2 = await w.adminCall(`/api/broadcasts/${bid}/tick`, { method: "POST", token, json: {} });
  assert.equal(t2.json.status, "done");
  assert.equal(t2.json.stop, true);
  assert.deepEqual(t2.json.counts, { pending: 0, sent: 43, blocked: 2, failed: 0 });

  const list = await w.adminCall("/api/broadcasts", { token });
  const row = list.json.rows.find((r) => r.id === bid);
  assert.deepEqual(row.counts, { pending: 0, sent: 43, blocked: 2, failed: 0 });
});

test("bot unreachable: the admin page's ticks deliver in bounded slices; cancel stops delivery", async () => {
  const w = await world({ legacyBroadcasts: true, botReachable: false });
  const ids = seedMembers(w, 60, 7000);
  const token = await w.adminToken();
  const c = await w.adminCall("/api/broadcasts", { method: "POST", token, json: { body: "پیام آزمایشی", statuses: ["verified"] } });
  const bid = c.json.id;
  const s = await w.adminCall(`/api/broadcasts/${bid}/start`, { method: "POST", token, json: {} });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  assert.equal(s.json.engine, "admin_inline");
  assert.equal(w.T.sent.length, 20, "one slice = 20 messages");

  const t = await w.adminCall(`/api/broadcasts/${bid}/tick`, { method: "POST", token, json: {} });
  assert.equal(t.status, 200);
  assert.equal(t.json.engine, "admin_inline");
  assert.equal(w.T.sent.length, 40);
  assert.equal(t.json.counts.sent, 40);

  const cancel = await w.adminCall(`/api/broadcasts/${bid}/cancel`, { method: "POST", token, json: {} });
  assert.equal(cancel.status, 200);
  const t3 = await w.adminCall(`/api/broadcasts/${bid}/tick`, { method: "POST", token, json: {} });
  assert.equal(t3.json.status, "cancelled");
  assert.equal(t3.json.stop, true);
  await w.adminCron();
  assert.equal(w.T.sent.length, 40, "nothing more is sent after cancel");
  assert.equal(new Set(w.T.sent.map((m) => m.chat_id)).size, 40, "no duplicates");
  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT, `max subrequests per invocation = ${w.maxSubrequests()}`);
  assert.ok(ids.length === 60);
});

test("cron keeps a broadcast moving with nobody on the admin page, and starts scheduled ones", async () => {
  const w = await world({ legacyBroadcasts: true, botReachable: false });
  seedMembers(w, 30, 9000);
  const token = await w.adminToken();
  const c = await w.adminCall("/api/broadcasts", {
    method: "POST",
    token,
    json: { body: "زمان‌بندی‌شده", statuses: ["verified"], scheduled_at: new Date(Date.now() + 60_000).toISOString() },
  });
  const bid = c.json.id;
  const s = await w.adminCall(`/api/broadcasts/${bid}/start`, { method: "POST", token, json: {} });
  assert.equal(s.json.scheduled, true);
  assert.equal(w.T.sent.length, 0);
  w.db.broadcasts.find((b) => b.id === bid).scheduled_at = new Date(Date.now() - 1000).toISOString();
  await w.adminCron();
  assert.equal(w.db.broadcasts.find((b) => b.id === bid).status, "sending");
  assert.equal(w.T.sent.length, 20);
  await w.adminCron();
  assert.equal(w.T.sent.length, 30);
  assert.equal(w.db.broadcasts.find((b) => b.id === bid).status, "done");
  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT, `max subrequests per invocation = ${w.maxSubrequests()}`);
});

test("test send goes to the signed-in admin even when no admin chat id was saved; access-holder audience", async () => {
  const w = await world({ legacyBroadcasts: true });
  seedMembers(w, 5, 3000);
  w.db.members.get("3001").app_access_granted = true;
  w.db.members.get("3002").app_access_granted = true;
  const token = await w.adminToken(111);
  const aud = await w.adminCall("/api/audience?statuses=access", { token });
  assert.equal(aud.json.total, 2);
  const c = await w.adminCall("/api/broadcasts", { method: "POST", token, json: { body: "برای دارندگان دسترسی", statuses: ["access", "verified"] } });
  assert.equal(c.status, 200);
  const bc = w.db.broadcasts.find((b) => b.id === c.json.id);
  assert.deepEqual(bc.statuses, ["access"], "access audience is exclusive");
  const t = await w.adminCall(`/api/broadcasts/${c.json.id}/test`, { method: "POST", token, json: {} });
  assert.equal(t.status, 200, JSON.stringify(t.json));
  assert.equal(w.T.sent.at(-1).chat_id, "111");
  const s = await w.adminCall(`/api/broadcasts/${c.json.id}/start`, { method: "POST", token, json: {} });
  assert.equal(s.json.queued, 2);
  await until(() => w.db.broadcasts.find((b) => b.id === c.json.id)?.status === "done", 15000);
  await w.settle();
  assert.deepEqual(new Set(w.T.sent.filter((m) => m.chat_id !== "111").map((m) => m.chat_id)), new Set(["3001", "3002"]));
});

test("the bot's internal broadcast endpoint refuses unsigned calls", async () => {
  const w = await world();
  const r = await w.run("x", () => w.mockFetch("https://bot.casper.test/api/bc/kick", { method: "POST" }));
  assert.equal(r.status, 401);
  const r2 = await w.run("x", () => w.mockFetch("https://bot.casper.test/api/bot/profile", { method: "POST", headers: { "X-Admin-Sync": "forged.token" } }));
  assert.equal(r2.status, 401);
});

test("admin API errors come back as JSON with a message (they used to escape the try/catch and crash the Worker)", async () => {
  const w = await world({ legacyBroadcasts: true });
  const token = await w.adminToken();
  w.db.broadcasts = null; // table missing
  const r = await w.adminCall("/api/broadcasts", { method: "POST", token, json: { body: "x", statuses: ["verified"] } });
  assert.equal(r.status, 500);
  assert.ok(typeof r.json.error === "string" && r.json.error.length > 0);
});
