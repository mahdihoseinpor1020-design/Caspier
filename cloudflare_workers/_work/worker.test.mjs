import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const botMod = await import(pathToFileURL(path.join(rootDir, "2_bot_worker", "index.js")).href);
const adminMod = await import(pathToFileURL(path.join(rootDir, "3_admin_worker", "admin.js")).href);
const bot = botMod.default;
const admin = adminMod.default;

function buildTelegramInitData(botToken, userObj) {
  const params = new URLSearchParams();
  params.set("auth_date", String(Math.floor(Date.now() / 1000)));
  params.set("user", JSON.stringify(userObj));
  const dcs = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = crypto.createHmac("sha256", secret).update(dcs).digest("hex");
  params.set("hash", hash);
  return params.toString();
}

function makeMockBackend() {
  const waitlist = new Map([
    [
      "123456719",
      {
        telegram_user_id: "123456719",
        first_name: "آرش",
        username: "arash_dev",
        lang: "fa",
        status: "verified",
        phone_number: "+989123456789",
        otp_hash: null,
        otp_expires_at: null,
        attempts: 0,
        referred_by: null,
        consent_at: "2026-11-20T10:00:00Z",
        verified_at: "2026-11-20T10:01:00Z",
        invite_at: null,
        session_version: 1,
        created_at: "2026-11-20T09:59:00Z",
        updated_at: "2026-11-20T10:01:00Z",
      },
    ],
  ]);
  const kv = new Map([
    ["app_download_url", "https://github.com/casper/app/releases/download/latest-apk/Casper-Waitlist-Release.apk"],
  ]);
  const channelMembers = new Set(["123456719", "999"]);
  const pendingUpdates = [];
  const sentMessages = [];
  const answeredCallbacks = [];
  const auditLogs = [];
  let failAnswerCallback = false;

  const env = {
    TELEGRAM_BOT_TOKEN: "123456:TEST_BOT_TOKEN_FOR_LOCAL_SUITE",
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_mock_key_value",
    WEBHOOK_SECRET: "a".repeat(40),
    ADMIN_SESSION_SECRET: "b".repeat(40),
    APP_SESSION_SECRET: "c".repeat(40),
    CASPER_OTP_PEPPER: "d".repeat(32),
    ADMIN_TELEGRAM_IDS: "123456719",
    ADMIN_URL: "https://admin.casper.test",
    BOT_PUBLIC_URL: "https://bot.casper.test",
    REQUIRED_CHANNEL: "@CaspierChannel",
    POLL_RELAY_DELAY_MS: "0",
  };

  const waitTasks = [];
  const trackCtx = {
    waitUntil(p) {
      if (p) waitTasks.push(Promise.resolve(p));
    },
  };
  async function drainWaitTasks() {
    while (waitTasks.length) {
      const batch = waitTasks.splice(0, waitTasks.length);
      await Promise.allSettled(batch);
    }
  }

  async function mockFetch(input, init = {}) {
    const urlStr = typeof input === "string" ? input : input.url;
    const u = new URL(urlStr);

    if (u.hostname === "bot.casper.test" && u.pathname === "/api/poll-now") {
      return bot.fetch(new Request(urlStr, init), env, trackCtx);
    }

    if (u.hostname === "api.telegram.org") {
      const method = u.pathname.split("/").pop();
      const body = init.body ? JSON.parse(init.body) : {};
      if (method === "getMe") {
        return new Response(JSON.stringify({ ok: true, result: { id: 999, username: "CasperBot" } }), { status: 200 });
      }
      if (method === "getChat") {
        const cid = String(body.chat_id || "");
        if (cid === "@CaspierChannel" || cid === "-1001234567890") {
          return new Response(
            JSON.stringify({
              ok: true,
              result: { id: -1001234567890, title: "Caspier Official", username: "CaspierChannel", type: "channel" },
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: chat not found" }), {
          status: 400,
        });
      }
      if (method === "getChatMember") {
        const uid = String(body.user_id || "");
        if (uid === "999") {
          return new Response(JSON.stringify({ ok: true, result: { status: "administrator" } }), { status: 200 });
        }
        const status = channelMembers.has(uid) ? "member" : "left";
        return new Response(JSON.stringify({ ok: true, result: { status } }), { status: 200 });
      }
      if (method === "answerCallbackQuery") {
        answeredCallbacks.push(body);
        if (failAnswerCallback) {
          return new Response(
            JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: query is too old" }),
            { status: 400 }
          );
        }
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      }
      if (method === "getUpdates") {
        const off = Number(body.offset || 0);
        const batch = pendingUpdates.filter((up) => up.update_id >= off);
        return new Response(JSON.stringify({ ok: true, result: batch }), { status: 200 });
      }
      if (method === "sendMessage") {
        sentMessages.push(body);
        return new Response(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }

    if (u.hostname === "mock.supabase.co") {
      const table = u.pathname.replace("/rest/v1/", "");
      const method = (init.method || "GET").toUpperCase();
      const body = init.body ? JSON.parse(init.body) : null;

      if (table === "maz_kv") {
        if (method === "GET") {
          const kParam = u.searchParams.get("key") || "";
          if (kParam.startsWith("in.(") && kParam.endsWith(")")) {
            const keys = kParam
              .slice(4, -1)
              .split(",")
              .map((x) => decodeURIComponent(x.trim()))
              .filter(Boolean);
            const rows = [];
            for (const keyName of keys) {
              const val = kv.get(keyName);
              if (val !== undefined) rows.push({ key: keyName, value: val });
            }
            return new Response(JSON.stringify(rows), { status: 200 });
          }
          const k = kParam.replace(/^eq\./, "");
          const val = kv.get(k);
          return new Response(JSON.stringify(val !== undefined ? [{ key: k, value: val }] : []), { status: 200 });
        }
        if (method === "POST") {
          const items = Array.isArray(body) ? body : [body];
          for (const item of items) {
            if (item && item.key !== undefined) kv.set(item.key, String(item.value));
          }
          return new Response(null, { status: 204 });
        }
      }

      if (table === "maz_audit_log") {
        if (method === "POST") {
          auditLogs.push({ id: auditLogs.length + 1, ...body, created_at: new Date().toISOString() });
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify(auditLogs), { status: 200 });
      }

      if (table === "maz_broadcasts" || table === "maz_broadcast_targets") {
        return new Response(JSON.stringify([]), { status: 200, headers: { "content-range": "0-0/0" } });
      }

      if (table === "maz_waitlist") {
        if (method === "GET") {
          let rows = [...waitlist.values()];
          const idEq = u.searchParams.get("telegram_user_id");
          if (idEq?.startsWith("eq.")) rows = rows.filter((r) => r.telegram_user_id === idEq.slice(3));
          const stEq = u.searchParams.get("status");
          if (stEq?.startsWith("eq.")) rows = rows.filter((r) => r.status === stEq.slice(3));
          const orRaw = u.searchParams.get("or");
          if (orRaw && orRaw.includes("phone_number.eq.")) {
            const phones = [...orRaw.matchAll(/phone_number\.eq\.([^,)]+)/g)].map((m) => decodeURIComponent(m[1]));
            rows = rows.filter((r) => phones.includes(r.phone_number));
          }
          const total = rows.length;
          return new Response(JSON.stringify(rows), {
            status: 200,
            headers: { "content-range": `0-${Math.max(0, total - 1)}/${total}` },
          });
        }
        if (method === "POST") {
          const row = { ...(waitlist.get(body.telegram_user_id) || {}), ...body };
          waitlist.set(String(body.telegram_user_id), row);
          return new Response(JSON.stringify([row]), { status: 201 });
        }
        if (method === "PATCH") {
          const idEq = u.searchParams.get("telegram_user_id");
          const id = idEq?.replace(/^eq\./, "");
          const row = waitlist.get(id);
          if (!row) return new Response(JSON.stringify([]), { status: 200 });
          Object.assign(row, body);
          return new Response(JSON.stringify([row]), { status: 200 });
        }
      }
    }

    return new Response("Not mocked: " + urlStr, { status: 500 });
  }

  return {
    env,
    waitlist,
    kv,
    channelMembers,
    pendingUpdates,
    sentMessages,
    answeredCallbacks,
    auditLogs,
    setFailAnswerCallback(v) {
      failAnswerCallback = !!v;
    },
    trackCtx,
    drainWaitTasks,
    mockFetch,
  };
}

test("Mini App and Admin HTML bundles contain no raw build placeholders and include Vazirmatn", () => {
  const appHtml = fs.readFileSync(path.join(rootDir, "2_bot_worker", "app.html"), "utf8");
  assert.ok(!appHtml.includes("__C0__"));
  assert.ok(!appHtml.includes("__BG__"));
  assert.ok(appHtml.includes("CASPIER"));
  assert.ok(appHtml.includes("Vazirmatn"));
  assert.ok(appHtml.includes("app_url"));

  const adminJs = fs.readFileSync(path.join(rootDir, "3_admin_worker", "admin.js"), "utf8");
  assert.ok(adminJs.includes("app_download_url"));
  assert.ok(adminJs.includes("Vazirmatn"));
});

test("Android OTP lifecycle: send -> wrong code lock -> verify -> waitlist -> opt-out revokes token", async () => {
  const { env, sentMessages, waitlist, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    const sendRes = await bot.fetch(
      new Request("https://bot.casper.test/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
        body: JSON.stringify({ phone: "۰۹۱۲۳۴۵۶۷۸۹" }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(sendRes.status, 200);
    const sendJson = await sendRes.json();
    assert.equal(sendJson.ok, true);
    assert.equal(sendJson.expires_in, 180);
    assert.equal(sentMessages.length, 1);

    const codeMatch = sentMessages[0].text.match(/<code>(\d{6})<\/code>/);
    assert.ok(codeMatch, "OTP message must include 6-digit code");
    const otp = codeMatch[1];

    const badRes = await bot.fetch(
      new Request("https://bot.casper.test/api/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
        body: JSON.stringify({ phone: "+989123456789", code: "000000" }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(badRes.status, 400);
    assert.equal(waitlist.get("123456719").attempts, 1);

    const okRes = await bot.fetch(
      new Request("https://bot.casper.test/api/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
        body: JSON.stringify({ phone: "+989123456789", code: otp }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.ok, true);
    assert.ok(okJson.session_token);

    const wlRes = await bot.fetch(
      new Request("https://bot.casper.test/api/waitlist", {
        method: "GET",
        headers: { Authorization: `Bearer ${okJson.session_token}` },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(wlRes.status, 200);
    const wlJson = await wlRes.json();
    assert.equal(wlJson.channel_required, false);
    assert.equal(wlJson.channel_handle, "@CaspierChannel");
    assert.equal(wlJson.channel_url, "https://t.me/CaspierChannel");
    assert.equal(wlJson.invite_revealed, false);
    assert.equal(wlJson.invite_code, "CSP-21I3TB");
    assert.equal(wlJson.invite_link, "https://t.me/CasperBot?start=ref_21I3TB");
    assert.match(wlJson.app_url, /^https:\/\/.*Casper-Waitlist-Release\.apk$/);
    assert.ok(Array.isArray(wlJson.medals) && wlJson.medals.length === 6);
    assert.equal(wlJson.medals.find((m) => m.id === "explorer").unlocked, false);

    // Reveal invite code via Android Bearer endpoint -> updates DB invite_at & syncs Explorer medal
    const revRes = await bot.fetch(
      new Request("https://bot.casper.test/api/invite", {
        method: "POST",
        headers: { Authorization: `Bearer ${okJson.session_token}` },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(revRes.status, 200);
    const revJson = await revRes.json();
    assert.equal(revJson.invite_revealed, true);
    assert.equal(revJson.medals.find((m) => m.id === "explorer").unlocked, true);
    assert.ok(waitlist.get("123456719").invite_at);

    const optRes = await bot.fetch(
      new Request("https://bot.casper.test/api/optout", {
        method: "POST",
        headers: { Authorization: `Bearer ${okJson.session_token}` },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(optRes.status, 200);

    const replayRes = await bot.fetch(
      new Request("https://bot.casper.test/api/waitlist", {
        method: "GET",
        headers: { Authorization: `Bearer ${okJson.session_token}` },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(replayRes.status, 401);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Mandatory @CaspierChannel channel gate blocks even verified users across Bot, Mini App, and Android", async () => {
  const { env, waitlist, channelMembers, sentMessages, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    // Verified user gets OTP session while member, then leaves @CaspierChannel
    const send1 = await bot.fetch(
      new Request("https://bot.casper.test/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.5" },
        body: JSON.stringify({ phone: "+989123456789" }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(send1.status, 200);
    const otp = sentMessages[0].text.match(/<code>(\d{6})<\/code>/)[1];
    const ver1 = await bot.fetch(
      new Request("https://bot.casper.test/api/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.5" },
        body: JSON.stringify({ phone: "+989123456789", code: otp }),
      }),
      env,
      { waitUntil() {} }
    );
    const { session_token } = await ver1.json();

    // Create a second verified user who is NOT in @CaspierChannel
    waitlist.set("555777999", {
      telegram_user_id: "555777999",
      first_name: "سارا",
      username: "sara_caspier",
      lang: "fa",
      status: "verified",
      phone_number: "+989120001122",
      otp_hash: null,
      otp_expires_at: null,
      attempts: 0,
      referred_by: null,
      consent_at: "2026-11-20T10:00:00Z",
      verified_at: "2026-11-20T10:02:00Z",
      invite_at: null,
      session_version: 1,
      created_at: "2026-11-20T10:00:00Z",
      updated_at: "2026-11-20T10:02:00Z",
    });

    // 1. Bot /me for non-member verified user returns channel gate with @CaspierChannel
    await bot.fetch(
      new Request("https://bot.casper.test/", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
        body: JSON.stringify({
          message: { chat: { id: 555777999, type: "private" }, from: { id: 555777999, first_name: "سارا" }, text: "/me" },
        }),
      }),
      env,
      { waitUntil() {} }
    );
    const gateMsg = sentMessages[sentMessages.length - 1];
    assert.ok(gateMsg.text.includes("@CaspierChannel"));
    assert.equal(gateMsg.reply_markup.inline_keyboard[1][0].callback_data, "maz_check_channel");

    // 2. Mini App /api/me?check=1 returns status: "channel_required" for non-member
    const initData = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 555777999, first_name: "سارا" });
    const meBlocked = await bot.fetch(
      new Request("https://bot.casper.test/api/me?check=1", { method: "POST", body: initData }),
      env,
      { waitUntil() {} }
    );
    assert.equal(meBlocked.status, 200);
    const meBlockedJson = await meBlocked.json();
    assert.equal(meBlockedJson.status, "channel_required");
    assert.equal(meBlockedJson.channel_url, "https://t.me/CaspierChannel");

    // 3. Mini App /api/invite is blocked with 403
    const invBlocked = await bot.fetch(
      new Request("https://bot.casper.test/api/invite", { method: "POST", body: initData }),
      env,
      { waitUntil() {} }
    );
    assert.equal(invBlocked.status, 403);
    assert.equal((await invBlocked.json()).channel_required, true);

    // 4. Android /api/otp/send for non-member is blocked with 403
    const otpBlocked = await bot.fetch(
      new Request("https://bot.casper.test/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.6" },
        body: JSON.stringify({ phone: "+989120001122" }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(otpBlocked.status, 403);
    assert.equal((await otpBlocked.json()).channel_required, true);

    // 5. User 123456719 leaves channel -> /api/waitlist?check=1 flips to channel_required: true, then rejoins -> false
    channelMembers.delete("123456719");
    const wlGate = await bot.fetch(
      new Request("https://bot.casper.test/api/waitlist?check=1", {
        method: "GET",
        headers: { Authorization: `Bearer ${session_token}` },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(wlGate.status, 200);
    assert.equal((await wlGate.json()).channel_required, true);

    channelMembers.add("123456719");
    const wlOpen = await bot.fetch(
      new Request("https://bot.casper.test/api/waitlist?check=1", {
        method: "GET",
        headers: { Authorization: `Bearer ${session_token}` },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(wlOpen.status, 200);
    assert.equal((await wlOpen.json()).channel_required, false);

    // 6. Sara joins channel -> Mini App /api/me?check=1 unlocks verified passport
    channelMembers.add("555777999");
    const meOpen = await bot.fetch(
      new Request("https://bot.casper.test/api/me?check=1", { method: "POST", body: initData }),
      env,
      { waitUntil() {} }
    );
    const meOpenJson = await meOpen.json();
    assert.equal(meOpenJson.status, "verified");
    assert.ok(Array.isArray(meOpenJson.medals) && meOpenJson.medals.length === 6);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Webhook-free polling cron & Admin instant poll-now drain updates and update tg_offset", async () => {
  const { env, kv, pendingUpdates, sentMessages, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    pendingUpdates.push({
      update_id: 8001,
      message: {
        chat: { id: 123456719, type: "private" },
        from: { id: 123456719, first_name: "آرش" },
        text: "/apk",
      },
    });

    let waitPromise = Promise.resolve();
    await bot.scheduled({}, env, {
      waitUntil(p) {
        waitPromise = p;
      },
    });
    await waitPromise;

    assert.equal(kv.get("tg_offset"), "8002");
    assert.ok(kv.get("bot_poll_at"), "bot_poll_at timestamp must be recorded");
    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0].reply_markup.inline_keyboard[0][0].url.includes("Casper-Waitlist-Release.apk"));
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Admin Worker enforces auth, single-use /panel link, CSRF header, and polling sync", async () => {
  const { env, sentMessages, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    const unauth = await admin.fetch(new Request("https://admin.casper.test/api/stats"), env, { waitUntil() {} });
    assert.equal(unauth.status, 401);

    await bot.fetch(
      new Request("https://bot.casper.test/", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET,
        },
        body: JSON.stringify({
          message: {
            chat: { id: 123456719, type: "private" },
            from: { id: 123456719, first_name: "Admin" },
            text: "/panel",
          },
        }),
      }),
      env,
      { waitUntil() {} }
    );
    const linkMatch = sentMessages[0].text.match(/https:\/\/admin\.casper\.test\/login\?t=([^\s]+)/);
    assert.ok(linkMatch, "Admin /panel must dispatch login link");
    const loginUrl = linkMatch[0];

    const loginRes = await admin.fetch(new Request(loginUrl), env, { waitUntil() {} });
    assert.equal(loginRes.status, 302);
    const cookie = loginRes.headers.get("Set-Cookie");
    assert.ok(cookie && cookie.includes("HttpOnly") && cookie.includes("Secure"));
    const cookiePair = cookie.split(";")[0];

    const replayLogin = await admin.fetch(new Request(loginUrl), env, { waitUntil() {} });
    assert.equal(replayLogin.status, 401);

    const noCsrf = await admin.fetch(
      new Request("https://admin.casper.test/api/settings", {
        method: "POST",
        headers: { Cookie: cookiePair, "Content-Type": "application/json" },
        body: JSON.stringify({ app_download_url: "https://example.com/app.apk" }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(noCsrf.status, 403);

    const badUrl = await admin.fetch(
      new Request("https://admin.casper.test/api/settings", {
        method: "POST",
        headers: { Cookie: cookiePair, "X-MAZ-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ app_download_url: "javascript:alert(1)" }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(badUrl.status, 400);

    const goodSave = await admin.fetch(
      new Request("https://admin.casper.test/api/settings", {
        method: "POST",
        headers: { Cookie: cookiePair, "X-MAZ-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ app_download_url: "https://casper.example.com/Casper.apk" }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(goodSave.status, 200);

    const pollSyncRes = await admin.fetch(
      new Request("https://admin.casper.test/api/bot/polling", {
        method: "POST",
        headers: { Cookie: cookiePair, "X-MAZ-Admin": "1" },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(pollSyncRes.status, 200);
    const pollSyncJson = await pollSyncRes.json();
    assert.equal(pollSyncJson.ok, true);
    assert.equal(pollSyncJson.synced, true);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Channel callback expiry falls back to visible gate message and 'عضو شدم' text unlocks flow", async () => {
  const { env, channelMembers, sentMessages, setFailAnswerCallback, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    setFailAnswerCallback(true);
    await bot.fetch(
      new Request("https://bot.casper.test/", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
        body: JSON.stringify({
          callback_query: {
            id: "cb_old_1",
            from: { id: 888111222, first_name: "کیان" },
            data: "maz_check_channel",
            message: { message_id: 10, chat: { id: 888111222, type: "private" } },
          },
        }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0].text.includes("@CaspierChannel"));

    channelMembers.add("888111222");
    await bot.fetch(
      new Request("https://bot.casper.test/", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
        body: JSON.stringify({
          message: {
            chat: { id: 888111222, type: "private" },
            from: { id: 888111222, first_name: "کیان" },
            text: "عضو شدم",
          },
        }),
      }),
      env,
      { waitUntil() {} }
    );
    const welcome = sentMessages[sentMessages.length - 1];
    assert.equal(welcome.reply_markup.inline_keyboard[0][0].callback_data, "maz_register");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Admin /api/bot/test-channel, required_channel normalization, and dual-worker cron relay work seamlessly", async () => {
  const { env, kv, pendingUpdates, sentMessages, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    await bot.fetch(
      new Request("https://bot.casper.test/", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
        body: JSON.stringify({
          message: { chat: { id: 123456719, type: "private" }, from: { id: 123456719, first_name: "Admin" }, text: "/panel" },
        }),
      }),
      env,
      trackCtx
    );
    const loginUrl = sentMessages[0].text.match(/https:\/\/admin\.casper\.test\/login\?t=([^\s]+)/)[0];
    const loginRes = await admin.fetch(new Request(loginUrl), env, trackCtx);
    const cookiePair = loginRes.headers.get("Set-Cookie").split(";")[0];

    const saveCh = await admin.fetch(
      new Request("https://admin.casper.test/api/settings", {
        method: "POST",
        headers: { Cookie: cookiePair, "X-MAZ-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ required_channel: "https://t.me/CaspierChannel/" }),
      }),
      env,
      trackCtx
    );
    assert.equal(saveCh.status, 200);
    assert.equal(kv.get("required_channel"), "@CaspierChannel");

    const testCh = await admin.fetch(
      new Request("https://admin.casper.test/api/bot/test-channel", {
        method: "POST",
        headers: { Cookie: cookiePair, "X-MAZ-Admin": "1" },
      }),
      env,
      trackCtx
    );
    assert.equal(testCh.status, 200);
    const testChJson = await testCh.json();
    assert.equal(testChJson.ok, true);
    assert.equal(testChJson.channel, "@CaspierChannel");
    assert.equal(testChJson.bot_status, "administrator");

    pendingUpdates.push({
      update_id: 9105,
      message: { chat: { id: 123456719, type: "private" }, from: { id: 123456719, first_name: "آرش" }, text: "/apk" },
    });

    await admin.scheduled({}, env, trackCtx);
    await drainWaitTasks();

    assert.equal(kv.get("tg_offset"), "9106");
    assert.ok(sentMessages.some((m) => m.reply_markup?.inline_keyboard?.[0]?.[0]?.url?.includes("Casper-Waitlist-Release.apk")));
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});
