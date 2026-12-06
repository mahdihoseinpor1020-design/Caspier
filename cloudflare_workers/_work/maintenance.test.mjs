// Maintenance mode in the LIVE bot worker (maintenance.js): allowlist pass-through, the one friendly notice per 10 minutes,
// callbacks / inline queries answered, payments never lost, auto-expiry, the admin commands, the signed ops endpoint and the
// Mini App page / API answers. Everything external (Telegram, Supabase) is an in-memory fake.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bot = (await import(pathToFileURL(path.join(__dirname, "..", "2_bot_worker", "index.js")).href)).default;

const ADMIN = "500001", HOLDER = "500002", EXTRA = "500004", STRANGER = "500009";
const APP_SECRET = "a".repeat(48);
const EGRESS = crypto.createHmac("sha256", APP_SECRET).update("caspier-gemini-egress-v1").digest("hex");
const env = {
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN_MAINT",
  LEGAL_NOTICE: "0", // legal.test.mjs covers the one-time legal notice
  SUPABASE_URL: "https://mock.supabase.co",
  SUPABASE_SECRET_KEY: "sb_secret_mock",
  WEBHOOK_SECRET: "w".repeat(40),
  ADMIN_TELEGRAM_IDS: ADMIN,
  MAINTENANCE_ALLOW_IDS: EXTRA,
  GEMINI_EGRESS_SECRET: EGRESS,
  PUBLIC_URL: "https://bot.caspier.test",
  PLATFORM_URL: "https://platform.caspier.test",
  REQUIRED_CHANNEL: "",
};
const S = { members: new Map(), kv: new Map(), tg: [], rpc: [], payments: new Map(), kvDown: false };
const member = (id, extra) => ({ telegram_user_id: id, status: "verified", first_name: "T", screening_stage: "admitted", app_access_granted: true, policy_version: "x", screening_invited: false, ...extra });
for (const id of [ADMIN, HOLDER, EXTRA, STRANGER]) S.members.set(id, member(id));

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  const body = init.body ? JSON.parse(init.body) : {};
  if (u.hostname === "api.telegram.org") {
    const method = u.pathname.split("/").pop();
    S.tg.push({ method, ...body });
    if (method === "getWebhookInfo") return J({ ok: true, result: { url: "https://bot.caspier.test/", allowed_updates: [] } });
    if (method === "getChatMember") return J({ ok: true, result: { status: "member" } });
    return J({ ok: true, result: method === "sendMessage" ? { message_id: S.tg.length } : true });
  }
  if (u.hostname !== "mock.supabase.co") return J({ ok: false }, 404);
  const p = u.pathname.replace("/rest/v1/", "");
  if (p === "casper_kv" && S.kvDown) return J({ message: "down" }, 503);
  if (p.startsWith("rpc/")) {
    const fn = p.slice(4); S.rpc.push({ fn, body });
    const a = body.p || {};
    if (fn === "caspier_premium_apply_payment") { S.payments.set(a.charge_id, a); return J({ ok: true, duplicate: false, premium_until: new Date(Date.now() + 30 * 864e5).toISOString() }); }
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

const realNow = Date.now;
let shift = 0;
Date.now = () => realNow() + shift;
const later = (ms) => { shift += ms; };

let upd = 1;
async function hook(update) {
  const r = await bot.fetch(new Request("https://bot.caspier.test/", { method: "POST", headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET }, body: JSON.stringify({ update_id: upd++, ...update }) }), env, { waitUntil() {} });
  assert.equal(r.status, 200);
}
const get = (p, headers = {}) => bot.fetch(new Request("https://bot.caspier.test" + p, { headers }), env, { waitUntil() {} });
const msg = (from, extra) => ({ message: { message_id: upd, from: { id: Number(from), is_bot: false, first_name: "T" }, chat: { id: Number(from), type: "private" }, date: 1, ...extra } });
const textsTo = (id) => S.tg.filter((c) => c.method === "sendMessage" && String(c.chat_id) === String(id)).map((c) => c.text);
const NOTICE = /کاسپیر داره به‌روز می‌شه/;
function initData(id) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: Number(id), first_name: "T" }) });
  const dcs = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(env.TELEGRAM_BOT_TOKEN).digest();
  p.set("hash", crypto.createHmac("sha256", secret).update(dcs).digest("hex"));
  return p.toString();
}
async function ops(bodyObj, { sign = true, key } = {}) {
  const raw = JSON.stringify(bodyObj), ts = String(Math.floor(Date.now() / 1000));
  const k = key || crypto.createHmac("sha256", EGRESS).update("caspier-maintenance-v1").digest("hex");
  const sig = crypto.createHmac("sha256", k).update(`maint|${ts}|${raw}`).digest("hex");
  return bot.fetch(new Request("https://bot.caspier.test/ops/maintenance", { method: "POST", headers: { "content-type": "application/json", ...(sign ? { "x-caspier-ops": `${ts}.${sig}` } : {}) }, body: raw }), env, { waitUntil() {} });
}

test("M1 off by default: nothing is blocked and no notice is sent", async () => {
  await hook(msg(STRANGER, { text: "سلام" }));
  assert.ok(!textsTo(STRANGER).some((t) => NOTICE.test(t)));
  const r = await get("/api/maintenance"); assert.equal((await r.json()).on, false);
});

test("M2 /maintenance_on is admins only; an admin turns it on (30 min default, only the owner stored as the allowlist)", async () => {
  await hook(msg(STRANGER, { text: "/maintenance_on" }));
  assert.ok(!S.kv.has("maintenance"), "a stranger cannot switch it on");
  await hook(msg(ADMIN, { text: "/maintenance_on" }));
  const rec = JSON.parse(S.kv.get("maintenance"));
  assert.equal(rec.on, true); assert.deepEqual(rec.allow, [ADMIN]); assert.equal(rec.owner, ADMIN);
  assert.ok(Math.abs(rec.until - rec.at - 30 * 60000) < 1000);
  assert.match(textsTo(ADMIN).pop(), /حالت به‌روزرسانی روشن شد/);
});

test("M3 a blocked user gets ONE friendly notice per 10 minutes, whatever they send", async () => {
  const before = textsTo(STRANGER).length;
  await hook(msg(STRANGER, { text: "/start" }));
  await hook(msg(STRANGER, { text: "سؤال دارم" }));
  await hook(msg(STRANGER, { text: "/premium" }));
  const got = textsTo(STRANGER).slice(before);
  assert.equal(got.length, 1); assert.match(got[0], NOTICE); assert.match(got[0], /خیلی زود برمی‌گردیم/);
  assert.ok(!S.tg.some((c) => c.method === "sendInvoice"), "no invoice while updating");
  later(10 * 60000 + 1000);
  await hook(msg(STRANGER, { text: "هنوز؟" }));
  assert.equal(textsTo(STRANGER).slice(before).length, 2);
});

test("M4 callbacks are answered (no spinning button) and inline queries get an empty answer", async () => {
  await hook({ callback_query: { id: "cb1", from: { id: Number(STRANGER) }, data: "x.menu", message: { message_id: 1, chat: { id: Number(STRANGER), type: "private" } } } });
  const a = S.tg.filter((c) => c.method === "answerCallbackQuery").pop();
  assert.equal(a.callback_query_id, "cb1"); assert.match(a.text, NOTICE);
  await hook({ inline_query: { id: "iq1", from: { id: Number(STRANGER) }, query: "زیست" } });
  const iq = S.tg.filter((c) => c.method === "answerInlineQuery").pop();
  assert.equal(iq.inline_query_id, "iq1"); assert.deepEqual(iq.results, []);
});

test("M5 payments: pre_checkout declined politely for blocked users; successful_payment is ALWAYS recorded", async () => {
  await hook({ pre_checkout_query: { id: "pq1", from: { id: Number(STRANGER) }, currency: "XTR", total_amount: 50, invoice_payload: `cpm1:${STRANGER}:30:50:abcDEF123` } });
  const a = S.tg.filter((c) => c.method === "answerPreCheckoutQuery").pop();
  assert.equal(a.pre_checkout_query_id, "pq1"); assert.equal(a.ok, false); assert.match(a.error_message, /چیزی ازت کم نشد/);
  await hook(msg(STRANGER, { successful_payment: { currency: "XTR", total_amount: 50, invoice_payload: `cpm1:${STRANGER}:30:50:abcDEF123`, telegram_payment_charge_id: "charge_M", provider_payment_charge_id: "" } }));
  assert.ok(S.payments.has("charge_M"), "the paid update was recorded during maintenance");
});

test("M6 only the owner passes: MAINTENANCE_ALLOW_IDS, a hand-added allow entry, other admins and access holders all get the notice", async () => {
  const before = textsTo(ADMIN).length;
  await hook(msg(ADMIN, { text: "/start" }));
  const got = textsTo(ADMIN).slice(before);
  assert.ok(got.length >= 1); assert.ok(!got.some((t) => NOTICE.test(t)));
  // the owner's pre_checkout goes through the normal checks (not the maintenance decline)
  await hook({ pre_checkout_query: { id: "pq2", from: { id: Number(ADMIN) }, currency: "XTR", total_amount: 50, invoice_payload: `cpm1:${ADMIN}:30:50:abcDEF123` } });
  const a = S.tg.filter((c) => c.method === "answerPreCheckoutQuery").pop();
  assert.equal(a.pre_checkout_query_id, "pq2"); assert.ok(!/چیزی ازت کم نشد/.test(a.error_message || ""));
  // an id in MAINTENANCE_ALLOW_IDS and one hand-added to the stored list are NOT exempt any more
  const rec = JSON.parse(S.kv.get("maintenance")); rec.allow.push("500011"); S.kv.set("maintenance", JSON.stringify(rec)); later(6000);
  for (const who of [EXTRA, "500011"]) {
   
    const b = textsTo(who).length; await hook(msg(who, { text: "/start" }));
    assert.ok(textsTo(who).slice(b).some((t) => NOTICE.test(t)), who);
  }
  // a second admin (not the owner) is stopped too; ADMIN_OWNER_ID wins over the first id of the list
  const keep = { ids: env.ADMIN_TELEGRAM_IDS, own: env.ADMIN_OWNER_ID };
  try {
    env.ADMIN_TELEGRAM_IDS = `${ADMIN},500012`;
    let b = textsTo("500012").length; await hook(msg("500012", { text: "/start" }));
    assert.ok(textsTo("500012").slice(b).some((t) => NOTICE.test(t)), "second admin sees the notice");
    env.ADMIN_OWNER_ID = "500012";
    b = textsTo("500012").length; await hook(msg("500012", { text: "/start" }));
    assert.ok(!textsTo("500012").slice(b).some((t) => NOTICE.test(t)), "ADMIN_OWNER_ID passes");
    b = textsTo(ADMIN).length; await hook(msg(ADMIN, { text: "/start" }));
    assert.ok(textsTo(ADMIN).slice(b).some((t) => NOTICE.test(t)), "the first listed admin is no longer the owner");
  } finally {
    env.ADMIN_TELEGRAM_IDS = keep.ids; if (keep.own === undefined) delete env.ADMIN_OWNER_ID; else env.ADMIN_OWNER_ID = keep.own;
  }
});

test("M7 Mini App: blocked users get the RTL maintenance page (200) and API 503 + Retry-After; /health stays open", async () => {
  const page = await get("/app");
  assert.equal(page.status, 200); assert.equal(page.headers.get("x-caspier-maintenance"), "1");
  const html = await page.text();
  assert.match(html, /<html lang="fa" dir="rtl">/); assert.match(html, /کاسپیر/); assert.match(html, /setInterval\(check, 30000\)/);
  assert.match(page.headers.get("content-security-policy"), /script-src 'nonce-[0-9a-f]{32}'/);
  const api = await get("/api/waitlist", { "X-Tg-InitData": initData(STRANGER) });
  assert.equal(api.status, 503); assert.equal(api.headers.get("retry-after"), "30"); assert.equal((await api.json()).error, "maintenance");
  const h = await get("/health"); assert.notEqual(h.status, 503);
  // an admin's Mini App: the status call proves the account with signed initData and gets a short pass for /app
  const st = await (await get("/api/maintenance", { "X-Tg-InitData": initData(ADMIN) })).json();
  assert.equal(st.on, true); assert.equal(st.allowed, true); assert.ok(st.pass);
  const app = await get("/app?mt=" + encodeURIComponent(st.pass));
  assert.equal(app.headers.get("x-caspier-maintenance"), null);
  const forged = await get("/app?mt=" + encodeURIComponent(st.pass.replace(/.$/, (c) => (c === "0" ? "1" : "0"))));
  assert.equal(forged.headers.get("x-caspier-maintenance"), "1");
  const strangerSt = await (await get("/api/maintenance", { "X-Tg-InitData": initData(STRANGER) })).json();
  assert.equal(strangerSt.allowed, undefined); assert.equal(strangerSt.pass, undefined);
});

test("M8 auto-expiry: after the window everything is open again, without anyone switching it off", async () => {
  later(31 * 60000);
  const before = textsTo(STRANGER).length;
  await hook(msg(STRANGER, { text: "/start" }));
  assert.ok(!textsTo(STRANGER).slice(before).some((t) => NOTICE.test(t)));
  assert.equal((await (await get("/api/maintenance")).json()).on, false);
  // a hand-edited record longer than the hard cap is ignored too
  S.kv.set("maintenance", JSON.stringify({ on: true, at: Date.now(), until: Date.now() + 10 * 3600e3, allow: [] })); later(6000);
  assert.equal((await (await get("/api/maintenance")).json()).on, false);
});

test("M9 ops endpoint: signed (key derived from APP_SECRET) or nothing; turns on and off; minutes are capped", async () => {
  assert.equal((await ops({ on: true }, { sign: false })).status, 404);
  assert.equal((await ops({ on: true }, { key: "f".repeat(64) })).status, 404);
  const on = await ops({ on: true, minutes: 999, by: "deploy" });
  assert.equal(on.status, 200);
  const rec = JSON.parse(S.kv.get("maintenance"));
  assert.equal(rec.on, true); assert.ok(rec.until - rec.at <= 120 * 60000); assert.ok(rec.allow.includes(ADMIN));
  assert.equal((await (await get("/api/maintenance")).json()).on, true);
  const off = await ops({ on: false, by: "deploy" });
  assert.equal(off.status, 200); assert.equal((await (await get("/api/maintenance")).json()).on, false);
});

test("M10 /maintenance_off and the database being down both mean open (fail open)", async () => {
  await hook(msg(ADMIN, { text: "/maintenance_on 5" }));
  assert.equal(JSON.parse(S.kv.get("maintenance")).on, true);
  await hook(msg(ADMIN, { text: "/maintenance_off" }));
  assert.equal(JSON.parse(S.kv.get("maintenance")).on, false); assert.match(textsTo(ADMIN).pop(), /خاموش شد/);
  await hook(msg(ADMIN, { text: "/maintenance_on" }));
  S.kvDown = true; later(61000);
  const r = await get("/api/maintenance"); assert.equal((await r.json()).on, false);
  S.kvDown = false;
  await hook(msg(ADMIN, { text: "/maintenance_off" }));
});

test("M11 admin panel toggle: admins only; writes the same record (with the admin allowlist); the bot follows it", async () => {
  const admin = (await import(pathToFileURL(path.join(__dirname, "..", "3_admin_worker", "admin.js")).href)).default;
  const SECRET = "s".repeat(40);
  const aenv = { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_mock", ADMIN_SESSION_SECRET: SECRET, ADMIN_TELEGRAM_IDS: ADMIN, TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN };
  const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const tok = (u) => { const body = b64u(JSON.stringify({ k: "admin_sess", u, e: Math.floor(Date.now() / 1000) + 3600 })); return body + "." + b64u(crypto.createHmac("sha256", SECRET).update(body).digest()); };
  const call = (u, method = "GET", body) => admin.fetch(new Request("https://admin.caspier.test/api/maintenance", { method, headers: { Authorization: "Bearer " + tok(u), "X-Caspier-Admin": "1", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), aenv, { waitUntil() {} });
  assert.equal((await call(STRANGER)).status, 401, "not an admin");
  const on = await call(ADMIN, "POST", { on: true, minutes: 30 });
  assert.equal(on.status, 200); assert.equal((await on.json()).on, true);
  const rec = JSON.parse(S.kv.get("maintenance")); assert.ok(rec.allow.includes(ADMIN)); assert.ok(rec.until - rec.at <= 30 * 60000 + 1000);
  assert.equal((await (await call(ADMIN)).json()).on, true);
  later(6000);
  const before = textsTo(STRANGER).length; later(10 * 60000);
  await hook(msg(STRANGER, { text: "سلام" })); assert.match(textsTo(STRANGER).slice(before)[0] || "", NOTICE);
  assert.equal((await (await call(ADMIN, "POST", { on: false })).json()).on, false);
  assert.equal((await (await call(ADMIN)).json()).on, false);
});

// ---- the owner's manual controls and the admin announcements ----------------------------------------------------------
const ADMIN2 = "500003";
const kbOf = (c) => JSON.stringify(c?.reply_markup || {});
const lastTo = (id) => S.tg.filter((c) => c.method === "sendMessage" && String(c.chat_id) === String(id)).pop();
async function tick() {
  const jobs = [];
  // Deterministic: the infra watchdog runs on minutes 7/22/37/52 and would add an unrelated admin alert
  // (no AI key / platform in the test env) whenever the shifted clock lands there. Keep the tick off that slot.
  while (Math.floor(Date.now() / 60000) % 15 === 7) later(60000);
  await bot.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, env, { waitUntil: (p) => jobs.push(p) });
  await Promise.allSettled(jobs);
}

test("M12 /maintenance shows the state with the 🛠 روشن / ✅ خاموش buttons; strangers are ignored", async () => {
  S.kv.delete("maintenance"); later(6000);
  const n = S.tg.length;
  await hook(msg(STRANGER, { text: "/maintenance" }));
  assert.ok(!textsTo(STRANGER).slice(-1).some((t) => /حالت به‌روزرسانی/.test(t || "")) || S.tg.length === n);
  await hook(msg(ADMIN, { text: "/maintenance" }));
  const c = lastTo(ADMIN);
  assert.match(c.text, /خاموشه/); assert.match(kbOf(c), /mt:on/); assert.match(kbOf(c), /mt:off/); assert.match(kbOf(c), /🛠 روشن/); assert.match(kbOf(c), /✅ خاموش/);
});

test("M13 the buttons: admins switch it on and off; a stranger's press changes nothing", async () => {
  await hook({ callback_query: { id: "mtx", from: { id: Number(HOLDER) }, data: "mt:on", message: { message_id: 1, chat: { id: Number(HOLDER), type: "private" } } } });
  assert.ok(!S.kv.has("maintenance") || JSON.parse(S.kv.get("maintenance")).on === false, "a non-admin press does nothing");
  await hook({ callback_query: { id: "mt1", from: { id: Number(ADMIN) }, data: "mt:on", message: { message_id: 1, chat: { id: Number(ADMIN), type: "private" } } } });
  let rec = JSON.parse(S.kv.get("maintenance"));
  assert.equal(rec.on, true); assert.ok(Math.abs(rec.until - rec.at - 30 * 60000) < 1000); assert.equal(rec.by, `tg:${ADMIN}`);
  assert.equal(S.tg.filter((c) => c.method === "answerCallbackQuery").pop().callback_query_id, "mt1");
  assert.match(lastTo(ADMIN).text, /روشنه/);
  await hook({ callback_query: { id: "mt2", from: { id: Number(ADMIN) }, data: "mt:off", message: { message_id: 1, chat: { id: Number(ADMIN), type: "private" } } } });
  rec = JSON.parse(S.kv.get("maintenance")); assert.equal(rec.on, false);
  assert.match(lastTo(ADMIN).text, /خاموشه/);
});

test("M14 /panel carries the maintenance buttons too", async () => {
  await hook(msg(ADMIN, { text: "/panel" }));
  const c = lastTo(ADMIN); assert.match(kbOf(c), /mt:on/); assert.match(kbOf(c), /mt:off/);
});

test("M15 every admin is told when it turns on and off — by a deploy, by another admin, and when it simply runs out", async () => {
  env.ADMIN_TELEGRAM_IDS = `${ADMIN},${ADMIN2}`;
  try {
    S.kv.delete("maintenance_seen");
    // a deploy turns it on → both admins hear at once
    const a0 = textsTo(ADMIN).length, b0 = textsTo(ADMIN2).length;
    assert.equal((await ops({ on: true, minutes: 20, by: "deploy" })).status, 200);
    assert.match(textsTo(ADMIN).slice(a0).join("\n"), /برای انتشار نسخهٔ تازه روشن شد/);
    assert.match(textsTo(ADMIN2).slice(b0).join("\n"), /روشن شد/);
    assert.match(kbOf(lastTo(ADMIN2)), /mt:off/);
    // the cron does not repeat it
    const a1 = textsTo(ADMIN).length; await tick(); assert.equal(textsTo(ADMIN).length, a1);
    // the deploy turns it off → both hear "off"
    assert.equal((await ops({ on: false, by: "deploy" })).status, 200);
    assert.match(textsTo(ADMIN).slice(a1).join("\n"), /خاموش شد/);
    // one admin uses the command → only the OTHER admin gets the announcement (the first gets the command's own answer)
    const b2 = textsTo(ADMIN2).length, a2 = textsTo(ADMIN).length;
    await hook(msg(ADMIN, { text: "/maintenance_on 1" }));
    assert.equal(textsTo(ADMIN).slice(a2).length, 1);
    assert.match(textsTo(ADMIN2).slice(b2).join("\n"), /توسط مدیر روشن شد/);
    // it runs out by itself → the cron tells both admins once
    later(2 * 60000);
    const a3 = textsTo(ADMIN).length, b3 = textsTo(ADMIN2).length;
    await tick(); await tick();
    assert.equal(textsTo(ADMIN).slice(a3).filter((t) => /خودش خاموش شد/.test(t)).length, 1);
    assert.equal(textsTo(ADMIN2).slice(b3).filter((t) => /خودش خاموش شد/.test(t)).length, 1);
    // a change made elsewhere (admin panel / platform writes the record) is announced by the cron
    S.kv.set("maintenance", JSON.stringify({ on: true, at: Date.now(), until: Date.now() + 10 * 60000, by: `tg:${ADMIN}`, allow: [ADMIN] }));
    const a4 = textsTo(ADMIN2).length; await tick();
    assert.match(textsTo(ADMIN2).slice(a4).join("\n"), /روشن شد/);
  } finally {
    env.ADMIN_TELEGRAM_IDS = ADMIN;
    S.kv.set("maintenance", JSON.stringify({ on: false, at: Date.now(), until: 0, allow: [] }));
  }
});

test("M16 back-to-back deploys: 'on' while on extends the expiry, keeps the start, and admins are told only once", async () => {
  env.ADMIN_TELEGRAM_IDS = `${ADMIN},${ADMIN2}`;
  try {
    S.kv.set("maintenance", JSON.stringify({ on: false, at: Date.now(), until: 0, allow: [] })); S.kv.delete("maintenance_seen"); await tick();
    const b0 = textsTo(ADMIN2).length;
    assert.equal((await ops({ on: true, minutes: 30, by: "deploy" })).status, 200);
    const first = JSON.parse(S.kv.get("maintenance"));
    later(20 * 60000);
    assert.equal((await ops({ on: true, minutes: 30, by: "deploy" })).status, 200);
    const second = JSON.parse(S.kv.get("maintenance"));
    assert.equal(second.since, first.since); assert.ok(second.until > first.until + 19 * 60000, "expiry extended");
    later(15 * 60000); later(6000);
    assert.equal((await (await get("/api/maintenance")).json()).on, true, "still on after the first window");
    assert.equal(textsTo(ADMIN2).slice(b0).filter((t) => /روشن شد/.test(t)).length, 1);
  } finally {
    env.ADMIN_TELEGRAM_IDS = ADMIN;
    S.kv.set("maintenance", JSON.stringify({ on: false, at: Date.now(), until: 0, allow: [] }));
  }
});

test("M17 hold: a held session survives deploys (their 'off' is ignored, their 'on' never shortens it), lasts past 2 h, and only a real 'off' ends it", async () => {
  S.kv.delete("maintenance"); later(6000);
  let r = await ops({ on: true, minutes: 300, by: "integrator", hold: true });
  assert.equal(r.status, 200);
  let rec = JSON.parse(S.kv.get("maintenance"));
  assert.equal(rec.on, true); assert.equal(rec.hold, true); assert.ok(Math.abs(rec.until - Date.now() - 300 * 60000) < 2000, "up to 6 h when held");
  const until0 = rec.until;
  // a deploy switches it "on" for 30 min → the held expiry is kept
  assert.equal((await ops({ on: true, minutes: 30, by: "deploy" })).status, 200);
  rec = JSON.parse(S.kv.get("maintenance")); assert.equal(rec.hold, true); assert.equal(rec.until, until0);
  // the deploy's "off" (success or always) is ignored
  r = await ops({ on: false, by: "deploy" }); assert.equal(r.status, 200);
  rec = JSON.parse(S.kv.get("maintenance")); assert.equal(rec.on, true); assert.equal(rec.hold, true);
  // still on after 2.5 h (the plain cap is 2 h)
  later(150 * 60000);
  const b = textsTo(STRANGER).length; await hook(msg(STRANGER, { text: "/start" }));
  assert.ok(textsTo(STRANGER).slice(b).some((t) => NOTICE.test(t)), "held session still on after 2.5 h");
  // a held session can never be stretched beyond 6 h
  rec = JSON.parse(S.kv.get("maintenance")); rec.until = rec.at + 7 * 3600e3; S.kv.set("maintenance", JSON.stringify(rec)); later(6000);
  const st = await (await get("/api/maintenance")).json(); assert.equal(st.on, false, "a held record longer than 6 h is not honoured");
  // re-pin, then a real "off" (GitHub switch) ends it
  await ops({ on: true, minutes: 60, by: "integrator", hold: true });
  r = await ops({ on: false, by: "github" }); assert.equal(r.status, 200);
  rec = JSON.parse(S.kv.get("maintenance")); assert.equal(rec.on, false); assert.equal(rec.hold, false);
  // without hold, a deploy's "off" still switches it off as before
  await ops({ on: true, minutes: 20, by: "deploy" }); await ops({ on: false, by: "deploy" });
  assert.equal(JSON.parse(S.kv.get("maintenance")).on, false);
});

test("M18 admin panel during maintenance: only the owner gets in; other admins / support get the update notice (API 503 + page)", async () => {
  const admin = (await import(pathToFileURL(path.join(__dirname, "..", "3_admin_worker", "admin.js")).href)).default;
  const SECRET = "s".repeat(40), SECOND = "500012";
  const aenv = { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_mock", ADMIN_SESSION_SECRET: SECRET, ADMIN_TELEGRAM_IDS: `${ADMIN},${SECOND}`, TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN };
  const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const tok = (u) => { const body = b64u(JSON.stringify({ k: "admin_sess", u, e: Math.floor(Date.now() / 1000) + 3600 })); return body + "." + b64u(crypto.createHmac("sha256", SECRET).update(body).digest()); };
  const call = (u, p = "/api/maintenance", method = "GET", body) => admin.fetch(new Request("https://admin.caspier.test" + p, { method, headers: { Authorization: "Bearer " + tok(u), "X-Caspier-Admin": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), aenv, { waitUntil() {} });
  S.kv.delete("maintenance"); later(6000);
  assert.equal((await call(SECOND)).status, 200, "off: every admin works");
  await ops({ on: true, minutes: 240, by: "integrator", hold: true }); later(6000);
  const blocked = await call(SECOND);
  assert.equal(blocked.status, 503); assert.equal((await blocked.json()).maintenance, true);
  const page = await call(SECOND, "/");
  assert.equal(page.headers.get("x-caspier-maintenance"), "1"); assert.match(await page.text(), /کاسپیر داره به‌روز می‌شه/);
  const own = await call(ADMIN); assert.equal(own.status, 200); assert.equal((await own.json()).on, true, "the owner sees the panel; a held 4 h session counts as on");
  // the owner's panel "on" keeps the hold and never shortens it
  const u0 = JSON.parse(S.kv.get("maintenance")).until;
  await call(ADMIN, "/api/maintenance", "POST", { on: true, minutes: 30 });
  let rec = JSON.parse(S.kv.get("maintenance")); assert.equal(rec.hold, true); assert.equal(rec.until, u0); assert.deepEqual(rec.allow, [ADMIN]);
  // the owner switches it off → everyone back
  await call(ADMIN, "/api/maintenance", "POST", { on: false }); later(6000);
  rec = JSON.parse(S.kv.get("maintenance")); assert.equal(rec.on, false); assert.equal(rec.hold, false);
  assert.equal((await call(SECOND)).status, 200);
});
