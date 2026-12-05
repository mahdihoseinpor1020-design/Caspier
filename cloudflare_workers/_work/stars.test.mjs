// Telegram Stars premium in the LIVE bot worker (the only webhook): pre_checkout_query gate, successful_payment recording,
// /premium /paysupport /terms /refund, allowed_updates. Everything external (Telegram, Supabase) is an in-memory fake.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bot = (await import(pathToFileURL(path.join(__dirname, "..", "2_bot_worker", "index.js")).href)).default;

const ADMIN = "500001", HOLDER = "500002", WAITING = "500003", STRANGER = "500009";
const env = {
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN_STARS",
  SUPABASE_URL: "https://mock.supabase.co",
  SUPABASE_SECRET_KEY: "sb_secret_mock",
  WEBHOOK_SECRET: "w".repeat(40),
  ADMIN_TELEGRAM_IDS: ADMIN,
  PUBLIC_URL: "https://bot.caspier.test",
  PLATFORM_URL: "https://platform.caspier.test",
  REQUIRED_CHANNEL: "",
};
const S = { members: new Map(), kv: new Map(), tg: [], rpc: [], payments: new Map(), premium: new Map(), dbDown: false, tgFail: {} };
const member = (id, extra) => ({ telegram_user_id: id, status: "verified", first_name: "T", screening_stage: "admitted", app_access_granted: false, policy_version: "x", screening_invited: false, ...extra });
S.members.set(ADMIN, member(ADMIN, { app_access_granted: true }));
S.members.set(HOLDER, member(HOLDER, { app_access_granted: true }));
S.members.set(WAITING, member(WAITING, { screening_stage: "under_review" }));

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  const body = init.body ? JSON.parse(init.body) : {};
  if (u.hostname === "api.telegram.org") {
    const method = u.pathname.split("/").pop();
    S.tg.push({ method, ...body });
    if (S.tgFail[method]) return J({ ok: false, error_code: 400, description: S.tgFail[method] }, 400);
    if (method === "getWebhookInfo") return J({ ok: true, result: { url: "https://bot.caspier.test/", max_connections: 100, allowed_updates: ["message", "callback_query"] } });
    if (method === "getChatMember") return J({ ok: true, result: { status: "member" } });
    return J({ ok: true, result: method === "sendMessage" || method === "sendInvoice" ? { message_id: S.tg.length } : true });
  }
  if (u.hostname !== "mock.supabase.co") throw new Error("unexpected fetch " + u.href);
  if (S.dbDown && !u.pathname.endsWith("/casper_kv")) return J({ message: "down" }, 503);
  const p = u.pathname.replace("/rest/v1/", "");
  if (p.startsWith("rpc/")) {
    const fn = p.slice(4); S.rpc.push({ fn, body });
    const a = body.p || {};
    if (fn === "caspier_premium_apply_payment") {
      if (a.currency !== "XTR" || !a.charge_id) return J({ ok: false, reason: "bad_request" });
      if (S.payments.has(a.charge_id)) return J({ ok: true, duplicate: true, premium_until: S.premium.get(a.tg_id) });
      S.payments.set(a.charge_id, a);
      const base = Math.max(Date.now(), S.premium.get(a.tg_id) ? Date.parse(S.premium.get(a.tg_id)) : 0);
      S.premium.set(a.tg_id, new Date(base + a.days * 864e5).toISOString());
      return J({ ok: true, duplicate: false, premium_until: S.premium.get(a.tg_id) });
    }
    if (fn === "caspier_payment_get") { const x = S.payments.get(a.charge_id); return J(x ? { found: true, tg_id: x.tg_id, amount: x.amount, days: x.days, refunded_at: x.refunded_at || null } : { found: false }); }
    if (fn === "caspier_premium_refund") { const x = S.payments.get(a.charge_id); if (x) x.refunded_at = "now"; return J({ ok: !!x, already: false, tg_id: x && x.tg_id }); }
    if (fn === "casper_member_snapshot") return J({ position: 1, total_verified: 3, referrals: 0 });
    return J(null);
  }
  if (p === "casper_members") {
    const id = decodeURIComponent((u.searchParams.get("telegram_user_id") || "").replace(/^eq\./, ""));
    return J(S.members.has(id) ? [S.members.get(id)] : []);
  }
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
  return J([]);
};

let upd = 1;
async function hook(update) {
  const r = await bot.fetch(new Request("https://bot.caspier.test/", { method: "POST", headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET }, body: JSON.stringify({ update_id: upd++, ...update }) }), env, { waitUntil() {} });
  assert.equal(r.status, 200);
}
const payload = (id, days = 30, price = 50) => `cpm1:${id}:${days}:${price}:abcDEF123`;
const pcq = (from, extra = {}) => ({ pre_checkout_query: { id: "q" + upd, from: { id: Number(from), is_bot: false, first_name: "T" }, currency: "XTR", total_amount: 50, invoice_payload: payload(from), ...extra } });
const lastAnswer = () => S.tg.filter((c) => c.method === "answerPreCheckoutQuery").pop();
const msg = (from, extra) => ({ message: { message_id: upd, from: { id: Number(from), is_bot: false, first_name: "T" }, chat: { id: Number(from), type: "private" }, date: 1, ...extra } });
const paid = (from, charge, extra = {}) => msg(from, { successful_payment: { currency: "XTR", total_amount: 50, invoice_payload: payload(from), telegram_payment_charge_id: charge, provider_payment_charge_id: "", ...extra } });
const textsTo = (id) => S.tg.filter((c) => c.method === "sendMessage" && String(c.chat_id) === String(id)).map((c) => c.text);

test("S1 pre_checkout_query: accepted for an access holder (valid payload, XTR, 50 Stars)", async () => {
  await hook(pcq(HOLDER));
  assert.deepEqual(lastAnswer(), { method: "answerPreCheckoutQuery", pre_checkout_query_id: lastAnswer().pre_checkout_query_id, ok: true });
});

test("S2 pre_checkout_query: rejected with a Persian message for members without access and strangers", async () => {
  for (const who of [WAITING, STRANGER]) {
    await hook(pcq(who));
    const a = lastAnswer(); assert.equal(a.ok, false, who); assert.match(a.error_message, /پرمیوم کاسپیر فقط برای اعضایی/);
  }
});

test("S3 pre_checkout_query: rejected when payload, buyer, currency or amount do not match", async () => {
  for (const extra of [{ currency: "USD" }, { total_amount: 1 }, { invoice_payload: "garbage" }, { invoice_payload: payload(ADMIN) }, { invoice_payload: payload(HOLDER, 300, 50) }]) {
    await hook(pcq(HOLDER, extra));
    assert.equal(lastAnswer().ok, false, JSON.stringify(extra));
  }
});

test("S4 pre_checkout_query: database down → rejected (never accept money we cannot check)", async () => {
  S.dbDown = true; await hook(pcq(HOLDER)); S.dbDown = false;
  const a = lastAnswer(); assert.equal(a.ok, false); assert.match(a.error_message, /هیچ مبلغی کسر نشده/);
});

test("S5 successful_payment: recorded once by charge id (duplicate delivery → no second extension, no second message)", async () => {
  const before = textsTo(HOLDER).length;
  await hook(paid(HOLDER, "charge_A"));
  const rpc = S.rpc.filter((r) => r.fn === "caspier_premium_apply_payment").pop();
  assert.deepEqual({ ...rpc.body.p, payload: undefined }, { tg_id: HOLDER, charge_id: "charge_A", provider_charge_id: "", amount: 50, currency: "XTR", payload: undefined, days: 30 });
  assert.equal(textsTo(HOLDER).length, before + 1); assert.match(textsTo(HOLDER).pop(), /پرمیوم کاسپیر فعال شد/);
  const until = S.premium.get(HOLDER);
  await hook(paid(HOLDER, "charge_A"));
  assert.equal(S.premium.get(HOLDER), until); assert.equal(textsTo(HOLDER).length, before + 1);
  await hook(paid(HOLDER, "charge_B"));
  const days = (Date.parse(S.premium.get(HOLDER)) - Date.now()) / 864e5; assert.ok(days > 59.9 && days <= 60.01, "stacked " + days);
});

test("S6 successful_payment while the database is down: parked in casper_kv, user told, cron retries and activates", async () => {
  S.dbDown = true; await hook(paid(HOLDER, "charge_C")); S.dbDown = false;
  assert.ok(S.kv.has("stars_pending:charge_C")); assert.match(textsTo(HOLDER).pop(), /فعال شدن پرمیوم چند دقیقه/);
  const tasks = []; await bot.scheduled({}, env, { waitUntil: (p) => tasks.push(p) }); await Promise.allSettled(tasks);
  assert.ok(!S.kv.has("stars_pending:charge_C")); assert.ok(S.payments.has("charge_C"));
});

test("S7 /premium sends a Stars invoice only to access holders; /paysupport and /terms always answer", async () => {
  await hook(msg(HOLDER, { text: "/premium" }));
  const inv = S.tg.filter((c) => c.method === "sendInvoice").pop();
  assert.equal(inv.currency, "XTR"); assert.equal(inv.provider_token, ""); assert.deepEqual(inv.prices.map((p) => p.amount), [50]); assert.match(inv.payload, new RegExp("^cpm1:" + HOLDER + ":30:50:"));
  const n = S.tg.filter((c) => c.method === "sendInvoice").length;
  await hook(msg(WAITING, { text: "/premium" }));
  assert.equal(S.tg.filter((c) => c.method === "sendInvoice").length, n); assert.match(textsTo(WAITING).pop(), /فقط برای اعضایی/);
  await hook(msg(STRANGER, { text: "/paysupport" })); assert.match(textsTo(STRANGER).pop(), /پشتیبانی پرداخت/); assert.match(textsTo(ADMIN).pop(), /درخواست پشتیبانی پرداخت/);
  await hook(msg(STRANGER, { text: "/terms" })); assert.match(textsTo(STRANGER).pop(), /۳۰ روز پرمیوم/);
});

test("S8 /refund: admins only; calls refundStarPayment and takes the days back", async () => {
  await hook(msg(HOLDER, { text: "/refund charge_B" }));
  assert.equal(S.tg.filter((c) => c.method === "refundStarPayment").length, 0); assert.match(textsTo(HOLDER).pop(), /فقط برای مدیران/);
  await hook(msg(ADMIN, { text: "/refund charge_B" }));
  const r = S.tg.filter((c) => c.method === "refundStarPayment").pop();
  assert.deepEqual([r.user_id, r.telegram_payment_charge_id], [Number(HOLDER), "charge_B"]);
  assert.ok(S.rpc.some((x) => x.fn === "caspier_premium_refund" && x.body.p.charge_id === "charge_B"));
  assert.match(textsTo(ADMIN).pop(), /بازگشت وجه انجام شد/);
});

test("S9 webhook watchdog re-registers the webhook when pre_checkout_query is missing from allowed_updates", async () => {
  const tasks = []; await bot.scheduled({}, env, { waitUntil: (p) => tasks.push(p) }); await Promise.allSettled(tasks);
  const set = S.tg.filter((c) => c.method === "setWebhook").pop();
  assert.ok(set, "setWebhook called"); assert.ok(set.allowed_updates.includes("pre_checkout_query"));
});

test("S10 /platform opens the learning platform only for access holders", async () => {
  await hook(msg(HOLDER, { text: "/platform" }));
  const m = S.tg.filter((c) => c.method === "sendMessage" && String(c.chat_id) === HOLDER).pop();
  assert.equal(m.reply_markup.inline_keyboard[0][0].web_app.url, "https://platform.caspier.test/");
  await hook(msg(WAITING, { text: "/platform" }));
  const w = S.tg.filter((c) => c.method === "sendMessage" && String(c.chat_id) === WAITING).pop();
  assert.ok(!w.reply_markup, "no platform button without access");
});

test("L1 privacy/terms: /privacy and /terms link the full pages; a changed terms version is announced once per user, never on /deleteme", async () => {
  const NEWBIE = "500077", LEAVER = "500078";
  const sends = (id) => S.tg.filter((c) => c.method === "sendMessage" && String(c.chat_id) === String(id));
  await hook(msg(NEWBIE, { text: "/terms" }));
  let out = sends(NEWBIE);
  assert.equal(out.length, 2, "one notice, then the answer");
  assert.match(out[0].text, /حریم خصوصی و قوانین کاسپیر به‌روز شد/); assert.match(out[0].text, /۱۴ آذر ۱۴۰۵/); assert.match(out[0].text, /۱۲۳/);
  assert.match(out[1].text, /۳۰ روز پرمیوم/); assert.match(out[1].text, /\/privacy/);
  const urls = (m) => (m.reply_markup?.inline_keyboard || []).flat().map((b) => b.url);
  assert.deepEqual(urls(out[1]), [env.PLATFORM_URL + "/privacy", env.PLATFORM_URL + "/terms"]);
  assert.equal(S.kv.get(`px:${NEWBIE}:tv`), JSON.stringify("2.0"));
  await hook(msg(NEWBIE, { text: "/privacy" }));
  out = sends(NEWBIE);
  assert.equal(out.length, 3, "no second notice");
  assert.match(out[2].text, /اورژانس اجتماعی ۱۲۳/); assert.deepEqual(urls(out[2]), [env.PLATFORM_URL + "/privacy", env.PLATFORM_URL + "/terms"]);
  await hook(msg(LEAVER, { text: "/deleteme" }));
  assert.ok(!sends(LEAVER).some((m) => /به‌روز شد/.test(m.text)), "no notice in the way of /deleteme");
  // the bot and the public pages carry the same version
  const page = fs.readFileSync(path.join(__dirname, "..", "..", "platform", "caspier-server", "worker", "parts", "62-privacy.mjs"), "utf8");
  const src = fs.readFileSync(path.join(__dirname, "bot.src.js"), "utf8");
  assert.equal(/const LEGAL_VERSION = '([^']+)'/.exec(page)[1], /const LEGAL_VERSION = "([^"]+)"/.exec(src)[1]);
});
