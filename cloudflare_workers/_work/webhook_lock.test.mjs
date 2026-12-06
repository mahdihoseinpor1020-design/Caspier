// The bot stays on the fast webhook: «همگام‌سازی فوری» reads once and puts the webhook back (no lock); only the explicit
// «حالت اضطراری بدون وب‌هوک» sets a poll lock, and it expires after 2 hours (a lock with no expiry is stale and cleared);
// «برگردوندن به حالت سریع» clears the lock and registers the webhook. Telegram and Supabase are in-memory fakes.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bot = (await import(pathToFileURL(path.join(__dirname, "..", "2_bot_worker", "index.js")).href)).default;

const env = {
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN_WH",
  SUPABASE_URL: "https://mock.supabase.co",
  SUPABASE_SECRET_KEY: "sb_secret_mock",
  WEBHOOK_SECRET: "w".repeat(40),
  ADMIN_TELEGRAM_IDS: "500001",
  PUBLIC_URL: "https://bot.caspier.test",
  REQUIRED_CHANNEL: "",
  LEGAL_NOTICE: "0",
};
const S = { kv: new Map(), tg: [], hook: "" };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  const body = init.body ? JSON.parse(init.body) : {};
  if (u.hostname === "api.telegram.org") {
    const method = u.pathname.split("/").pop();
    S.tg.push({ method, ...body });
    if (method === "getWebhookInfo") return J({ ok: true, result: { url: S.hook, max_connections: 100, allowed_updates: [] } });
    if (method === "setWebhook") { S.hook = body.url; return J({ ok: true, result: true }); }
    if (method === "deleteWebhook") { S.hook = ""; return J({ ok: true, result: true }); }
    if (method === "getUpdates") return S.hook ? J({ ok: false, error_code: 409, description: "webhook is active" }, 409) : J({ ok: true, result: [] });
    return J({ ok: true, result: true });
  }
  if (u.hostname !== "mock.supabase.co") throw new Error("unexpected fetch " + u.href);
  const p = u.pathname.replace("/rest/v1/", "");
  if (p === "casper_kv") {
    const method = (init.method || "GET").toUpperCase(), k = u.searchParams.get("key") || "";
    if (method === "GET") {
      if (k.startsWith("in.(")) return J(k.slice(4, -1).split(",").map(decodeURIComponent).filter((x) => S.kv.has(x)).map((x) => ({ key: x, value: S.kv.get(x) })));
      if (k.startsWith("like.")) { const pre = k.slice(5).replace(/\*$/, ""); return J([...S.kv].filter(([x]) => x.startsWith(pre)).map(([key, value]) => ({ key, value }))); }
      const x = decodeURIComponent(k.replace(/^eq\./, "")); return J(S.kv.has(x) ? [{ key: x, value: S.kv.get(x) }] : []);
    }
    if (method === "POST") { for (const it of [].concat(body)) S.kv.set(it.key, String(it.value)); return new Response(null, { status: 201 }); }
    if (method === "DELETE") { S.kv.delete(decodeURIComponent(k.replace(/^eq\./, ""))); return new Response(null, { status: 204 }); }
  }
  if (p.startsWith("rpc/")) return J(null);
  return J([]);
};

const cron = async () => { const t = []; await bot.scheduled({}, env, { waitUntil: (p) => t.push(p) }); await Promise.allSettled(t); };
const pollNow = async (qs = "") => {
  const r = await bot.fetch(new Request("https://bot.caspier.test/api/poll-now" + qs, { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET } }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json() };
};
const locked = () => S.kv.get("bot_mode_lock") === "poll";

test("W1 a legacy poll lock (no expiry recorded) is cleared by the cron, which puts the webhook back", async () => {
  S.kv.set("bot_mode", "poll"); S.kv.set("bot_mode_lock", "poll"); S.hook = "";
  await cron();
  assert.equal(locked(), false, "stale lock cleared");
  assert.equal(S.hook, "https://bot.caspier.test/");
  assert.equal(S.kv.get("bot_mode"), "webhook");
});

test("W2 «همگام‌سازی فوری» reads once and goes straight back to the webhook; it never sets a lock", async () => {
  S.tg = [];
  const r = await pollNow();
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.mode, "webhook");
  const m = S.tg.map((c) => c.method);
  assert.ok(m.indexOf("deleteWebhook") < m.indexOf("getUpdates") && m.lastIndexOf("setWebhook") > m.indexOf("getUpdates"), m.join(","));
  assert.equal(locked(), false);
  assert.equal(S.hook, "https://bot.caspier.test/");
  assert.equal(S.kv.get("bot_mode"), "webhook");
});

test("W3 the emergency mode locks polling for 2 hours, the cron respects it, and it expires by itself", async () => {
  const r = await pollNow("?emergency=1");
  assert.equal(r.body.emergency, true); assert.equal(r.body.mode, "poll");
  assert.ok(locked());
  const until = Date.parse(S.kv.get("bot_mode_lock_until"));
  assert.ok(Math.abs(until - (Date.now() + 2 * 3600_000)) < 60_000, "expires in 2 h");
  assert.equal(S.hook, "");
  await cron();
  assert.equal(S.hook, "", "still polling while the lock is valid");
  S.kv.set("bot_mode_lock_until", new Date(Date.now() - 1000).toISOString()); // 2 hours later
  await cron();
  assert.equal(locked(), false); assert.equal(S.hook, "https://bot.caspier.test/"); assert.equal(S.kv.get("bot_mode"), "webhook");
});

test("W4 «برگردوندن به حالت سریع» clears an active emergency lock and registers the webhook now", async () => {
  await pollNow("?emergency=1");
  assert.ok(locked()); assert.equal(S.hook, "");
  const r = await pollNow("?mode=webhook");
  assert.equal(r.status, 200); assert.equal(r.body.mode, "webhook");
  assert.equal(locked(), false); assert.equal(S.hook, "https://bot.caspier.test/"); assert.equal(S.kv.get("bot_mode"), "webhook");
});

test("W5 a lock with an expiry beyond 2 hours is not trusted (cleared)", async () => {
  S.kv.set("bot_mode_lock", "poll"); S.kv.set("bot_mode_lock_until", new Date(Date.now() + 30 * 864e5).toISOString()); S.hook = "";
  await cron();
  assert.equal(locked(), false); assert.equal(S.hook, "https://bot.caspier.test/");
});
