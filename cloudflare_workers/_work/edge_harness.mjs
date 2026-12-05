// Shared harness for Edge Runtime v2 tests and benchmarks.
// Emulates Telegram + Supabase with configurable latency, and Durable Objects in-process.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

export async function loadBot(tag = "") {
  const href = pathToFileURL(path.join(rootDir, "2_bot_worker", "index.js")).href + (tag ? `?${tag}` : "");
  return import(href);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeWorld({ tgMs = 60, sbMs = 90, jitter = 0, edge = true, botMod, users = 1 } = {}) {
  const waitTasks = [];
  const stats = { tg: 0, sb: 0, sbMemberGets: 0, sent: [], perMethod: {} };
  const members = new Map();
  for (let i = 0; i < users; i++) {
    const id = String(700000000 + i);
    members.set(id, {
      telegram_user_id: id,
      first_name: `U${i}`,
      status: "verified",
      phone_number: "+98912000" + String(i).padStart(4, "0"),
      session_version: 1,
      screening_stage: "not_started",
      policy_version: "2026-11",
      policy_accepted_at: "2026-11-20T10:00:00Z",
      policy_signature: "sig",
      screening_invited: false,
      app_access_granted: false,
      created_at: "2026-11-20T10:00:00Z",
    });
  }
  const kv = new Map();
  let tg429 = 0;

  const lat = (base) => base + (jitter ? Math.random() * jitter : 0);

  async function mockFetch(input, init = {}) {
    const urlStr = typeof input === "string" ? input : input.url;
    const u = new URL(urlStr);
    const method = init.method || (typeof input !== "string" ? input.method : "GET") || "GET";
    if (u.hostname === "api.telegram.org") {
      stats.tg++;
      const tgMethod = u.pathname.split("/").pop();
      stats.perMethod[tgMethod] = (stats.perMethod[tgMethod] || 0) + 1;
      const body = init.body ? JSON.parse(init.body) : {};
      await sleep(lat(tgMs));
      if (tgMethod === "getChatMember") {
        return Response.json({ ok: true, result: { status: "member", user: { id: body.user_id } } });
      }
      if (tgMethod === "getMe") return Response.json({ ok: true, result: { id: 1, username: "CasperBot" } });
      if (tgMethod === "sendMessage" || tgMethod === "sendPhoto") {
        if (tg429 > 0) {
          tg429--;
          return Response.json({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 1 } });
        }
        stats.sent.push({ chat_id: String(body.chat_id), text: body.text || body.caption || "", at: performance.now() });
        return Response.json({ ok: true, result: { message_id: stats.sent.length } });
      }
      return Response.json({ ok: true, result: true });
    }
    if (u.hostname === "mock.supabase.co") {
      stats.sb++;
      await sleep(lat(sbMs));
      const p = u.pathname.replace("/rest/v1/", "");
      if (p.startsWith("rpc/")) return new Response("[]", { status: 200 });
      if (p === "casper_members") {
        if (method === "GET") {
          stats.sbMemberGets++;
          const id = (u.searchParams.get("telegram_user_id") || "").replace(/^eq\./, "");
          const row = members.get(decodeURIComponent(id));
          return Response.json(row ? [row] : []);
        }
        return Response.json([]);
      }
      if (p === "casper_kv") {
        if (method === "GET") {
          const k = u.searchParams.get("key") || "";
          if (k.startsWith("in.(")) {
            const keys = k.slice(4, -1).split(",").map(decodeURIComponent);
            return Response.json(keys.filter((x) => kv.has(x)).map((x) => ({ key: x, value: kv.get(x) })));
          }
          const one = decodeURIComponent(k.replace(/^eq\./, ""));
          return Response.json(kv.has(one) ? [{ value: kv.get(one) }] : []);
        }
        const body = init.body ? JSON.parse(init.body) : [];
        for (const r of Array.isArray(body) ? body : [body]) kv.set(r.key, r.value);
        return new Response(null, { status: 201 });
      }
      if (method === "GET") return Response.json([]);
      return new Response(null, { status: 201 });
    }
    return new Response("not mocked", { status: 404 });
  }

  const env = {
    TELEGRAM_BOT_TOKEN: "123456:TEST",
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_mock",
    WEBHOOK_SECRET: "w".repeat(40),
    TERMS_NOTICE: "off", // the one-time terms notice is tested in stars.test.mjs (L1)
    ADMIN_SESSION_SECRET: "b".repeat(40),
    APP_SESSION_SECRET: "c".repeat(40),
    CASPER_OTP_PEPPER: "d".repeat(32),
    ADMIN_TELEGRAM_IDS: "1",
    REQUIRED_CHANNEL: "@CaspierChannel",
    PUBLIC_URL: "https://bot.casper.test",
  };

  const ctx = {
    waitUntil(p) {
      if (p) waitTasks.push(Promise.resolve(p).catch(() => {}));
    },
  };

  function makeState(getInst) {
    const db = new DatabaseSync(":memory:");
    let alarmAt = null;
    return {
      waitUntil(p) {
        if (p) waitTasks.push(Promise.resolve(p).catch(() => {}));
      },
      storage: {
        sql: {
          exec(q, ...params) {
            if (/^\s*create/i.test(q)) {
              db.exec(q);
              return [];
            }
            const st = db.prepare(q);
            if (/^\s*select/i.test(q)) return st.all(...params);
            st.run(...params);
            return [];
          },
        },
        async getAlarm() {
          return alarmAt;
        },
        async setAlarm(at) {
          alarmAt = at;
          const delay = Math.max(0, at - Date.now());
          const job = sleep(delay).then(async () => {
            if (alarmAt !== at) return;
            alarmAt = null;
            await getInst().alarm();
          });
          waitTasks.push(job.catch(() => {}));
        },
      },
    };
  }
  function ns(Cls) {
    const objs = new Map();
    return {
      idFromName: (n) => String(n),
      get(id) {
        if (!objs.has(id)) {
          let inst;
          const st = makeState(() => inst);
          inst = new Cls(st, env);
          objs.set(id, inst);
        }
        const o = objs.get(id);
        return {
          fetch: (input, init) => o.fetch(input instanceof Request ? input : new Request(input, init)),
        };
      },
      objs,
    };
  }
  if (edge) {
    env.USER_ACTOR = ns(botMod.CasperUserActor);
    env.DISPATCHER = ns(botMod.CasperDispatcher);
  }

  async function settle() {
    while (waitTasks.length) {
      const batch = waitTasks.splice(0, waitTasks.length);
      await Promise.allSettled(batch);
    }
  }

  function webhook(update) {
    return botMod.default.fetch(
      new Request("https://bot.casper.test/", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
        body: JSON.stringify(update),
      }),
      env,
      ctx
    );
  }

  let updateId = 1;
  function msg(uid, text) {
    return {
      update_id: updateId++,
      message: {
        message_id: updateId,
        chat: { id: Number(uid), type: "private" },
        from: { id: Number(uid), first_name: "T" },
        date: Math.floor(Date.now() / 1000),
        text,
      },
    };
  }

  return {
    env,
    ctx,
    stats,
    members,
    kv,
    mockFetch,
    settle,
    webhook,
    msg,
    set429(n) {
      tg429 = n;
    },
  };
}
