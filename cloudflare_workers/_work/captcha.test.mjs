// Join captcha (captcha.js): chat_join_request → DM with a web_app button → /captcha Mini App → approve / decline.
// Covers initData validation, one-time token + nonce, expiry, attempt budget, approve/decline calls, the cron sweep,
// the off switch, the channel filter, optional Turnstile, the admin panel API, webhook allowed_updates and the
// free plan's 50-subrequest budget. Run: node --test cloudflare_workers/_work/captcha.test.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { loadWorkers, makeWorld, tgInitData, SUBREQ_LIMIT } from "./pro_harness.mjs";

const CHAT = -1001234567890;
const USER = 777001;
const OTHER = 777002;
const LEAK = /gemini|gemma|google|openai|gpt-|undefined|null\b|NaN|\[object Object\]|TypeError/i;

async function world(opts = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, ...opts });
  w.mods = mods;
  w.tg = { approveFail: 0, siteverify: true, webhookUpdates: [] };
  const inner = w.mockFetch;
  w.mockFetch = async (input, init = {}) => {
    const u = new URL(typeof input === "string" ? input : input.url);
    if (u.hostname === "api.telegram.org") {
      const method = u.pathname.split("/").pop();
      const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
      if (method === "approveChatJoinRequest" && w.tg.approveFail > 0) {
        const inv = w.als.getStore();
        if (inv) inv.count++;
        w.tg.approveFail--;
        w.T.calls.push({ method, body: JSON.parse(init.body || "{}"), at: Date.now(), failed: true });
        return J({ ok: false, error_code: 500, description: "Internal Server Error" }, 500);
      }
      if (method === "getWebhookInfo" && w.tg.webhookUpdates.length) {
        const inv = w.als.getStore();
        if (inv) inv.count++;
        w.T.calls.push({ method, body: {}, at: Date.now() });
        return J({ ok: true, result: { url: "https://bot.casper.test/", max_connections: 100, allowed_updates: w.tg.webhookUpdates } });
      }
      if (method === "createChatInviteLink") {
        const inv = w.als.getStore();
        if (inv) inv.count++;
        const body = JSON.parse(init.body || "{}");
        w.T.calls.push({ method, body, at: Date.now() });
        return J({ ok: true, result: { invite_link: "https://t.me/+JoinWithCaptcha", creates_join_request: !!body.creates_join_request } });
      }
    }
    if (u.hostname === "challenges.cloudflare.com") {
      const inv = w.als.getStore();
      if (inv) inv.count++;
      return new Response(JSON.stringify({ success: w.tg.siteverify }), { headers: { "content-type": "application/json" } });
    }
    return inner(input, init);
  };
  globalThis.fetch = w.mockFetch;
  return w;
}

let upd = 5000;
function joinUpdate(uid = USER, chat = { id: CHAT, type: "channel", title: "کانال کاسپیر", username: "CaspierChannel" }) {
  return {
    update_id: ++upd,
    chat_join_request: { chat, from: { id: uid, is_bot: false, first_name: "مهسا" }, user_chat_id: uid, date: Math.floor(Date.now() / 1000) },
  };
}
const calls = (w, m) => w.T.calls.filter((c) => c.method === m);
const recKey = (uid = USER, chat = CHAT) => `cap:c:${chat}:${uid}`;
const rec = (w, uid = USER) => (w.db.kv.has(recKey(uid)) && w.db.kv.get(recKey(uid)) ? JSON.parse(w.db.kv.get(recKey(uid))) : null);
function putRec(w, r, uid = USER) {
  w.db.kv.set(recKey(uid), JSON.stringify(r));
}
function stats(w) {
  const k = [...w.db.kv.keys()].find((x) => x.startsWith("captcha_stats:"));
  return k ? JSON.parse(w.db.kv.get(k)) : {};
}

async function join(w, uid = USER, chat) {
  const r = await w.webhook(joinUpdate(uid, chat));
  assert.equal(r.status, 200);
  await w.settle();
  const dm = calls(w, "sendMessage").filter((c) => String(c.body.chat_id) === String(uid)).at(-1);
  if (!dm) return null;
  const btn = dm.body.reply_markup?.inline_keyboard?.[0]?.[0];
  const url = new URL(btn.web_app.url);
  return { dm, btn, url, c: url.searchParams.get("c"), t: url.searchParams.get("t") };
}

async function api(w, path, body, { uid = USER, initData } = {}) {
  const init = initData ?? tgInitData(w.env.TELEGRAM_BOT_TOKEN, { id: uid, first_name: "مهسا" });
  const res = await w.run(`bot:${path}`, () =>
    w.mods.bot.default.fetch(
      new Request(`https://bot.casper.test${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tg-InitData": init },
        body: JSON.stringify({ initData: init, ...body }),
      }),
      w.env,
      w.ctx
    )
  );
  await w.settle();
  return { status: res.status, json: await res.json() };
}

// brute-force the right answer from the stored hash (the test plays a perfect human)
function solve(r) {
  const h = (a) => crypto.createHash("sha256").update(`ans|${r.ch.n}|${a}`).digest("hex");
  if (r.ch.m === "math") {
    for (let n = 0; n <= 40; n++) if (h(String(n)) === r.ch.ah) return n;
  } else {
    for (let mask = 1; mask < 512; mask++) {
      const idx = [];
      for (let i = 0; i < 9; i++) if (mask & (1 << i)) idx.push(i);
      if (h(idx.join(",")) === r.ch.ah) return idx;
    }
  }
  throw new Error("unsolvable");
}
function wrongAnswer(r) {
  const right = solve(r);
  if (r.ch.m === "math") return right + 1;
  return right.length === 1 ? [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((i) => i !== right[0]) : right.slice(1);
}
function age(w, ms = 5000, uid = USER) {
  const r = rec(w, uid);
  r.ch.at -= ms;
  putRec(w, r, uid);
}
const human = { taps: 4, wd: false, touch: true };

test("C1 join request → DM with a web_app «من ربات نیستم ✅» button to /captcha, one-time token stored only as a hash", async () => {
  const w = await world();
  const j = await join(w);
  assert.ok(j, "a DM went out");
  assert.equal(j.btn.text, "من ربات نیستم ✅");
  assert.equal(j.url.origin + j.url.pathname, "https://bot.casper.test/captcha");
  assert.equal(j.c, String(CHAT));
  assert.match(j.t, /^[A-Za-z0-9_-]{30,}$/);
  assert.match(j.dm.body.text, /کانال «کانال کاسپیر»/);
  assert.doesNotMatch(j.dm.body.text, LEAK);
  const r = rec(w);
  assert.equal(r.st, "pending");
  assert.ok(!JSON.stringify(r).includes(j.t), "the raw token is never stored");
  assert.equal(stats(w).sent, 1);
  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT);
});

test("C2 the page is served with a strict CSP (Telegram script only) and the health route reports join updates", async () => {
  const w = await world();
  const res = await w.run("page", () => w.mods.bot.default.fetch(new Request("https://bot.casper.test/captcha?c=1&t=x"), w.env, w.ctx));
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<html lang="fa" dir="rtl">/);
  assert.match(html, /من ربات نیستم/);
  const csp = res.headers.get("Content-Security-Policy");
  assert.match(csp, /script-src 'unsafe-inline' https:\/\/telegram\.org;/);
  assert.match(csp, /frame-ancestors https:\/\/web\.telegram\.org/);
  assert.doesNotMatch(csp, /challenges\.cloudflare\.com/);
  const pub = await (await w.run("health-public", () => w.mods.bot.default.fetch(new Request("https://bot.casper.test/health/captcha"), w.env, w.ctx))).json();
  assert.deepEqual(Object.keys(pub).sort(), ["enabled", "ok"], "public health: liveness only");
  w.env.ENGINEER_TOKEN = "e".repeat(32);
  const h = await w.run("health", () => w.mods.bot.default.fetch(new Request("https://bot.casper.test/health/captcha", { headers: { "x-caspier-engineer": "e".repeat(32) } }), w.env, w.ctx));
  const hj = await h.json();
  assert.equal(hj.ok, true);
  assert.equal(hj.bot_allowed_updates_has_join, true);
  assert.equal(hj.webhook_join_requests, true);
  assert.ok(!JSON.stringify(hj).includes(w.env.TELEGRAM_BOT_TOKEN));
});

test("C3 initData validation: forged hash, stale auth_date, another account and a wrong token are all refused", async () => {
  const w = await world();
  const j = await join(w);
  const good = tgInitData(w.env.TELEGRAM_BOT_TOKEN, { id: USER, first_name: "مهسا" });
  const forged = good.replace(/hash=[0-9a-f]+/, "hash=" + "0".repeat(64));
  assert.equal((await api(w, "/api/captcha/start", { c: j.c, t: j.t }, { initData: forged })).status, 401);
  const p = new URLSearchParams();
  p.set("auth_date", String(Math.floor(Date.now() / 1000) - 4 * 3600));
  p.set("user", JSON.stringify({ id: USER }));
  const dcs = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const sec = crypto.createHmac("sha256", "WebAppData").update(w.env.TELEGRAM_BOT_TOKEN).digest();
  p.set("hash", crypto.createHmac("sha256", sec).update(dcs).digest("hex"));
  assert.equal((await api(w, "/api/captcha/start", { c: j.c, t: j.t }, { initData: p.toString() })).status, 401, "stale initData");
  assert.equal((await api(w, "/api/captcha/start", { c: j.c, t: j.t }, { uid: OTHER })).status, 404, "another account has no request here");
  assert.equal((await api(w, "/api/captcha/start", { c: j.c, t: "A".repeat(32) })).status, 403, "wrong token");
  assert.equal((await api(w, "/api/captcha/start", { c: "abc", t: j.t })).status, 400);
  const ok = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.state, "challenge");
  assert.equal(calls(w, "approveChatJoinRequest").length, 0);
});

test("C4 a right answer at human speed → welcome DM first, then approveChatJoinRequest; token and nonce are dead afterwards", async () => {
  const w = await world();
  const j = await join(w);
  const s = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  assert.ok(["grid", "math"].includes(s.json.challenge.mode));
  assert.equal(s.json.attempts_left, 3);
  assert.ok(s.json.expires_in > 200 && s.json.expires_in <= 300, "default expiry 5 minutes");
  assert.equal(JSON.stringify(s.json).includes(rec(w).ch.ah), false, "the answer hash never leaves the server");
  const again = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  assert.equal(again.json.challenge.nonce, s.json.challenge.nonce, "reloading shows the same challenge (no free re-rolls)");
  age(w);
  const answer = solve(rec(w));
  const nonce = s.json.challenge.nonce;
  const v = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce, answer, tel: human });
  assert.equal(v.status, 200);
  assert.equal(v.json.state, "passed");
  assert.equal(v.json.link, "https://t.me/CaspierChannel");
  const ap = calls(w, "approveChatJoinRequest");
  assert.equal(ap.length, 1);
  assert.equal(String(ap[0].body.chat_id), String(CHAT));
  assert.equal(String(ap[0].body.user_id), String(USER));
  const welcome = calls(w, "sendMessage").filter((c) => String(c.body.chat_id) === String(USER)).at(-1);
  assert.match(welcome.body.text, /خوش اومدی/);
  assert.ok(welcome.at <= ap[0].at, "the welcome goes out while the DM window is still open");
  assert.equal(rec(w), null, "the record is gone");
  assert.equal(stats(w).passed, 1);
  // replay of the very same verify call: nothing left to spend
  const replay = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce, answer, tel: human });
  assert.equal(replay.status, 404);
  assert.equal(calls(w, "approveChatJoinRequest").length, 1, "never approved twice");
  assert.equal(calls(w, "declineChatJoinRequest").length, 0);
});

test("C5 one-time nonce: a wrong answer burns it; resending the old nonce is refused without costing an attempt", async () => {
  const w = await world();
  const j = await join(w);
  const s = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  age(w);
  const bad = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: s.json.challenge.nonce, answer: wrongAnswer(rec(w)), tel: human });
  assert.equal(bad.json.state, "retry");
  assert.equal(bad.json.attempts_left, 2);
  assert.notEqual(bad.json.challenge.nonce, s.json.challenge.nonce, "a fresh challenge with a fresh nonce");
  assert.match(bad.json.message, /دقت/);
  const stale = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: s.json.challenge.nonce, answer: [0], tel: human });
  assert.equal(stale.status, 409);
  assert.equal(rec(w).att, 1, "a stale nonce costs nothing");
  // too fast: right answer, but faster than a human can read
  const fast = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: bad.json.challenge.nonce, answer: solve(rec(w)), tel: human });
  assert.equal(fast.json.state, "retry");
  assert.match(fast.json.message, /آروم‌تر/);
  // automation flag
  age(w);
  const bot = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: fast.json.challenge.nonce, answer: solve(rec(w)), tel: { taps: 3, wd: true } });
  assert.equal(bot.json.state, "failed", "third strike");
  assert.equal(calls(w, "approveChatJoinRequest").length, 0);
});

test("C6 max attempts → failure DM, declineChatJoinRequest (default) and a «failed» count; «keep» leaves it for a manual decision", async () => {
  for (const keep of [false, true]) {
    const w = await world();
    if (keep) w.db.kv.set("captcha_fail_action", "keep");
    const j = await join(w);
    let s = (await api(w, "/api/captcha/start", { c: j.c, t: j.t })).json;
    for (let i = 0; i < 3; i++) {
      age(w);
      s = (await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: s.challenge.nonce, answer: wrongAnswer(rec(w)), tel: human })).json;
    }
    assert.equal(s.state, "failed");
    assert.equal(calls(w, "declineChatJoinRequest").length, keep ? 0 : 1);
    if (!keep) assert.equal(String(calls(w, "declineChatJoinRequest")[0].body.user_id), String(USER));
    const last = calls(w, "sendMessage").filter((c) => String(c.body.chat_id) === String(USER)).at(-1);
    assert.match(last.body.text, /نشد تأییدت کنیم/);
    assert.equal(rec(w), null);
    assert.equal(stats(w).failed, 1);
    assert.equal(calls(w, "approveChatJoinRequest").length, 0);
  }
});

test("C7 expiry: an expired page is refused and declined; the cron sweep expires pages that were never opened", async () => {
  const w = await world();
  const j = await join(w);
  const r = rec(w);
  r.exp = Date.now() - 1000;
  putRec(w, r);
  const s = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  assert.equal(s.json.state, "expired");
  assert.equal(calls(w, "declineChatJoinRequest").length, 1);
  assert.equal(rec(w), null);
  // never opened: the minute cron sweeps it
  await join(w, OTHER);
  const r2 = rec(w, OTHER);
  r2.exp = Date.now() - 1000;
  putRec(w, r2, OTHER);
  await w.run("cron", async () => {
    await w.mods.bot.default.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, w.env, w.ctx);
    await w.settle();
  });
  assert.equal(calls(w, "declineChatJoinRequest").length, 2);
  assert.equal(rec(w, OTHER), null);
  assert.equal(stats(w).expired, 2);
  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT, `subrequests ${w.maxSubrequests()}`);
});

test("C8 an approval hiccup is retried (page and cron) until Telegram accepts it", async () => {
  const w = await world();
  const j = await join(w);
  const s = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  age(w);
  w.tg.approveFail = 2;
  const v = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: s.json.challenge.nonce, answer: solve(rec(w)), tel: human });
  assert.equal(v.json.state, "passed_retry");
  assert.equal(rec(w).st, "passed");
  const v2 = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: "", answer: [], tel: human });
  assert.equal(v2.json.state, "passed_retry");
  await w.run("cron", async () => {
    await w.mods.bot.default.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, w.env, w.ctx);
    await w.settle();
  });
  assert.equal(calls(w, "approveChatJoinRequest").filter((c) => !c.failed).length, 1);
  assert.equal(rec(w), null);
  assert.equal(calls(w, "sendMessage").filter((c) => /خوش اومدی/.test(c.body.text || "")).length, 1, "one welcome only");
});

test("C9 off switch (approve automatically / leave for manual), channel filter and the per-user join rate limit", async () => {
  const w = await world();
  w.db.kv.set("captcha_enabled", "0");
  await join(w);
  assert.equal(calls(w, "approveChatJoinRequest").length, 1, "off + approve → straight in");
  assert.equal(calls(w, "sendMessage").length, 0);
  const w2 = await world();
  w2.db.kv.set("captcha_enabled", "0");
  w2.db.kv.set("captcha_when_off", "manual");
  await join(w2);
  assert.equal(calls(w2, "approveChatJoinRequest").length + calls(w2, "sendMessage").length, 0, "off + manual → untouched");
  const w3 = await world();
  w3.db.kv.set("captcha_channel_ids", "@SomeOtherChannel");
  await join(w3);
  assert.equal(w3.T.calls.filter((c) => /ChatJoinRequest|sendMessage/.test(c.method)).length, 0, "a chat outside the list is ignored");
  w3.db.kv.set("captcha_channel_ids", "@caspierchannel");
  const w4 = await world({ env: { CAPTCHA_CHANNEL_IDS: String(CHAT) } });
  assert.ok(await join(w4), "env list by numeric id");
  for (let i = 0; i < 6; i++) await join(w4);
  assert.ok(calls(w4, "declineChatJoinRequest").length >= 1, "past 6 join requests an hour the request is declined");
});

test("C10 optional Turnstile layer: required when configured, verified server-side", async () => {
  const w = await world({ env: { TURNSTILE_SITEKEY: "0x4AAAAAAAtestsitekey", TURNSTILE_SECRET: "test-secret-not-real" } });
  const j = await join(w);
  const s = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  assert.equal(s.json.turnstile, "0x4AAAAAAAtestsitekey");
  age(w);
  const no = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: s.json.challenge.nonce, answer: solve(rec(w)), tel: human });
  assert.equal(no.json.state, "turnstile");
  assert.equal(rec(w).att, 0, "a missing check costs no attempt");
  const yes = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: s.json.challenge.nonce, answer: solve(rec(w)), ts: "tok", tel: human });
  assert.equal(yes.json.state, "passed");
  const page = await w.run("page", () => w.mods.bot.default.fetch(new Request("https://bot.casper.test/captcha"), w.env, w.ctx));
  assert.match(page.headers.get("Content-Security-Policy"), /challenges\.cloudflare\.com/);
});

test("C11 webhook allowed_updates gains chat_join_request when Telegram's list lacks it", async () => {
  const w = await world();
  w.tg.webhookUpdates = ["message", "callback_query", "pre_checkout_query", "inline_query"];
  await w.run("cron", async () => {
    await w.mods.bot.default.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, w.env, w.ctx);
    await w.settle();
  });
  const set = calls(w, "setWebhook").at(-1);
  assert.ok(set, "setWebhook was called");
  assert.ok(set.body.allowed_updates.includes("chat_join_request"));
  assert.ok(set.body.allowed_updates.includes("pre_checkout_query"));
});

test("C12 admin panel: toggle, channels, counts, and a join-request invite link", async () => {
  const w = await world();
  const token = await w.adminToken();
  await join(w);
  let g = await w.adminCall("/api/captcha", { token });
  assert.equal(g.status, 200);
  assert.equal(g.json.enabled, true);
  assert.equal(g.json.stats.today.sent, 1);
  const bad = await w.adminCall("/api/captcha", { method: "POST", token, json: { channel_ids: "not a channel!!" } });
  assert.equal(bad.status, 400);
  const sv = await w.adminCall("/api/captcha", { method: "POST", token, json: { enabled: false, channel_ids: "@CaspierChannel, -1001234567890", fail_action: "keep", when_off: "manual" } });
  assert.equal(sv.status, 200);
  g = await w.adminCall("/api/captcha", { token });
  assert.equal(g.json.enabled, false);
  assert.deepEqual(g.json.channel_ids, ["@CaspierChannel", "-1001234567890"]);
  assert.equal(g.json.fail_action, "keep");
  assert.equal(g.json.when_off, "manual");
  const l = await w.adminCall("/api/captcha/link", { method: "POST", token, json: { channel: "@CaspierChannel" } });
  assert.equal(l.status, 200);
  assert.equal(l.json.link, "https://t.me/+JoinWithCaptcha");
  assert.equal(calls(w, "createChatInviteLink").at(-1).body.creates_join_request, true);
  g = await w.adminCall("/api/captcha", { token });
  assert.ok(g.json.links.some((x) => x.link === "https://t.me/+JoinWithCaptcha"));
  const anon = await w.adminCall("/api/captcha");
  assert.ok(anon.status === 401 || anon.status === 403, "admin only");
});

test("C13 /captcha in the bot: admins get status + counts, others are refused", async () => {
  const w = await world();
  let id = 9000;
  const msg = (from, text) => ({ update_id: ++id, message: { message_id: id, chat: { id: from, type: "private" }, from: { id: from, first_name: "مدیر" }, date: Math.floor(Date.now() / 1000), text } });
  await w.webhook(msg(111, "/captcha"));
  await w.settle();
  const out = calls(w, "sendMessage").filter((c) => String(c.body.chat_id) === "111").at(-1);
  assert.match(out.body.text, /کپچای عضویت: روشن/);
  assert.doesNotMatch(out.body.text, LEAK);
  await w.webhook(msg(111, "/captcha off"));
  await w.settle();
  assert.equal(w.db.kv.get("captcha_enabled"), "0");
  await w.webhook(msg(111, "/captcha link @CaspierChannel"));
  await w.settle();
  assert.match(calls(w, "sendMessage").at(-1).body.text, /https:\/\/t\.me\/\+JoinWithCaptcha/);
  await w.webhook(msg(4242, "/captcha off"));
  await w.settle();
  assert.match(calls(w, "sendMessage").at(-1).body.text, /فقط برای مدیرهاست/);
  assert.equal(w.db.kv.get("captcha_enabled"), "0");
});

test("C14 without the Durable Object bindings (legacy runtime) the whole flow still works on casper_kv", async () => {
  const w = await world({ edge: false });
  const j = await join(w);
  const s = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  age(w);
  const v = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: s.json.challenge.nonce, answer: solve(rec(w)), tel: human });
  assert.equal(v.json.state, "passed");
  assert.equal(calls(w, "approveChatJoinRequest").length, 1);
});

test("C15 maintenance mode on: join requests are still answered and the captcha still approves", async () => {
  const w = await world();
  w.db.kv.set("maintenance", JSON.stringify({ on: true, until: Date.now() + 20 * 60_000, at: Date.now(), msg: "", by: "test", allow: [] }));
  const j = await join(w);
  assert.ok(j, "the DM still goes out during maintenance");
  const s = await api(w, "/api/captcha/start", { c: j.c, t: j.t });
  assert.equal(s.json.state, "challenge");
  age(w);
  const v = await api(w, "/api/captcha/verify", { c: j.c, t: j.t, nonce: s.json.challenge.nonce, answer: solve(rec(w)), tel: human });
  assert.equal(v.json.state, "passed");
  assert.equal(calls(w, "approveChatJoinRequest").length, 1);
  const page = await w.run("page", () => w.mods.bot.default.fetch(new Request("https://bot.casper.test/captcha"), w.env, w.ctx));
  assert.match(await page.text(), /من ربات نیستم/);
});
