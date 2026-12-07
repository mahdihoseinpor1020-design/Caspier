// Test world for the broadcast pipeline and the bot's Pro layer.
//  • A small PostgREST emulator (eq/neq/in/is/lt/lte/gt/gte/or, order, limit, count=exact, return=representation,
//    PGRST204 for unknown columns so the LIVE legacy casper_broadcasts table can be reproduced).
//  • Telegram mock with programmable 429 / 403 answers and a send log with timestamps.
//  • Durable Object emulation (SQLite + KV storage + alarms) and a per-invocation subrequest counter that
//    throws "Too many subrequests" past 50, exactly like the Workers FREE plan.
import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
let loadSeq = 0;
export async function loadWorkers() {
  const q = `?v=${++loadSeq}-${Date.now()}`;
  const bot = await import(pathToFileURL(path.join(rootDir, "2_bot_worker", "index.js")).href + q);
  const admin = await import(pathToFileURL(path.join(rootDir, "3_admin_worker", "admin.js")).href + q);
  return { bot, admin };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const SUBREQ_LIMIT = 50;

export function tgInitData(botToken, user) {
  const params = new URLSearchParams();
  params.set("auth_date", String(Math.floor(Date.now() / 1000)));
  params.set("user", JSON.stringify(user));
  const dcs = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  params.set("hash", crypto.createHmac("sha256", secret).update(dcs).digest("hex"));
  return params.toString();
}

// ---------------------------------------------------------------- PostgREST filter emulation
function splitTop(s) {
  const out = [];
  let cur = "";
  let q = false;
  let depth = 0;
  for (const ch of s) {
    if (ch === '"') q = !q;
    if (!q && ch === "(") depth++;
    if (!q && ch === ")") depth--;
    if (!q && depth === 0 && ch === ",") {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const unq = (v) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);
function cmp(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (a !== null && a !== "" && b !== "" && Number.isFinite(na) && Number.isFinite(nb) && typeof a !== "boolean") return na - nb;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}
function test1(row, col, opval) {
  const v = row[col];
  const dot = opval.indexOf(".");
  const op = opval.slice(0, dot);
  const raw = unq(opval.slice(dot + 1));
  switch (op) {
    case "eq":
      return v !== null && v !== undefined && String(v) === raw;
    case "neq":
      return String(v) !== raw;
    case "in":
      return raw.replace(/^\(|\)$/g, "").split(",").map((x) => unq(x.trim())).includes(String(v));
    case "is":
      if (raw === "null") return v === null || v === undefined;
      if (raw === "true") return v === true;
      if (raw === "false") return v === false;
      return false;
    case "lt":
      return v !== null && v !== undefined && cmp(v, raw) < 0;
    case "lte":
      return v !== null && v !== undefined && cmp(v, raw) <= 0;
    case "gt":
      return v !== null && v !== undefined && cmp(v, raw) > 0;
    case "gte":
      return v !== null && v !== undefined && cmp(v, raw) >= 0;
    case "like": {
      const re = new RegExp(`^${raw.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
      return re.test(String(v ?? ""));
    }
    default:
      throw new Error(`unsupported op ${op}`);
  }
}
function filterRows(rows, sp) {
  let out = rows;
  for (const [k, v] of sp.entries()) {
    if (["select", "order", "limit", "offset", "on_conflict"].includes(k)) continue;
    if (k === "or") {
      const parts = splitTop(v.replace(/^\(|\)$/g, ""));
      out = out.filter((r) =>
        parts.some((p) => {
          const d = p.indexOf(".");
          return test1(r, p.slice(0, d), p.slice(d + 1));
        })
      );
      continue;
    }
    out = out.filter((r) => test1(r, k, v));
  }
  const order = sp.get("order");
  if (order) {
    const [col, dir] = order.split(".");
    out = [...out].sort((a, b) => (dir === "desc" ? -1 : 1) * cmp(a[col], b[col]));
  }
  const lim = Number(sp.get("limit"));
  if (Number.isFinite(lim) && lim > 0) out = out.slice(0, lim);
  return out;
}

// ---------------------------------------------------------------- the world
export function makeWorld(mods, opts = {}) {
  const als = new AsyncLocalStorage();
  const invocations = [];
  const waitTasks = [];
  const T = { sent: [], calls: [], fail429: 0, retryAfter: 1, blocked: new Set(), edits: [], answers: [], invoices: [], files: {} };
  const db = {
    members: new Map(),
    kv: new Map(),
    broadcasts: [],
    targets: [],
    audit: [],
    outbox: [],
    relay: [],
    legacyBroadcasts: opts.legacyBroadcasts !== false,
    rpc: {},
    rpcCalls: [],
  };
  let seq = 100;
  const LEGACY_BC_COLS = new Set(["id", "created_by", "body", "photo_file_id", "button_text", "button_url", "statuses", "status", "scheduled_at", "tested_at", "created_at", "finished_at", "joined_after", "joined_before", "translations", "parse_mode"]);

  const env = {
    TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN",
    SUPABASE_URL: "https://mock.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_mock",
    WEBHOOK_SECRET: "w".repeat(40),
    ADMIN_SESSION_SECRET: "b".repeat(40),
    APP_SESSION_SECRET: "c".repeat(40),
    CASPER_OTP_PEPPER: "d".repeat(32),
    ADMIN_TELEGRAM_IDS: "111",
    REQUIRED_CHANNEL: "@CaspierChannel",
    PUBLIC_URL: "https://bot.casper.test",
    BOT_PUBLIC_URL: opts.botReachable === false ? "" : "https://bot.casper.test",
    PLATFORM_URL: "https://platform.casper.test",
    POLL_RELAY_DELAY_MS: "0",
    DISABLE_CRON_RELAY: "1",
    LEGAL_NOTICE: "0", // the one-time legal notice has its own suite (legal.test.mjs); off here so «last reply» checks stay exact
    ...(opts.env || {}),
  };

  function invocation(label, fn) {
    const rec = { label, count: 0 };
    invocations.push(rec);
    return als.run(rec, fn);
  }

  // ---- Durable Objects
  function makeState(getInst, label) {
    const sql = new DatabaseSync(":memory:");
    const kv = new Map();
    let alarmAt = null;
    return {
      waitUntil(p) {
        if (p) waitTasks.push(Promise.resolve(p).catch(() => {}));
      },
      storage: {
        sql: {
          exec(q, ...params) {
            if (/^\s*create/i.test(q)) {
              sql.exec(q);
              return [];
            }
            const st = sql.prepare(q);
            if (/^\s*select/i.test(q)) return st.all(...params);
            st.run(...params);
            return [];
          },
        },
        async get(k) {
          return kv.has(k) ? structuredClone(kv.get(k)) : undefined;
        },
        async put(k, v) {
          kv.set(k, structuredClone(v));
        },
        async delete(k) {
          return kv.delete(k);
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
            await invocation(`${label}:alarm`, () => getInst().alarm());
          });
          waitTasks.push(job.catch(() => {}));
        },
      },
    };
  }
  function ns(Cls, label) {
    const objs = new Map();
    return {
      idFromName: (n) => String(n),
      gets: [],
      get(id, opts) {
        this.gets.push({ id, opts });
        if (!objs.has(id)) {
          let inst;
          const st = makeState(() => inst, label);
          inst = new Cls(st, env);
          objs.set(id, inst);
        }
        const o = objs.get(id);
        return {
          // a call into a Durable Object is a fresh invocation with its own subrequest budget
          fetch: (input, init) => {
            const req = input instanceof Request ? input : new Request(input, init);
            const parent = als.getStore();
            if (parent) parent.count++;
            return invocation(`${label}:fetch`, () => o.fetch(req));
          },
        };
      },
      objs,
    };
  }
  if (opts.edge !== false) {
    env.USER_ACTOR = ns(mods.bot.CasperUserActor, "actor");
    env.DISPATCHER = ns(mods.bot.CasperDispatcher, "dispatcher");
  }
  if (opts.egress) env.GEMINI_EGRESS = ns(mods.bot.GeminiEgress, "egress");

  const ctx = {
    waitUntil(p) {
      if (p) waitTasks.push(Promise.resolve(p).catch(() => {}));
    },
  };
  async function settle(maxMs = 30000) {
    const until = Date.now() + maxMs;
    while (waitTasks.length) {
      if (Date.now() > until) throw new Error("settle timeout");
      const batch = waitTasks.splice(0, waitTasks.length);
      await Promise.allSettled(batch);
    }
  }

  const J = (o, status = 200, headers = {}) => new Response(o === null ? null : JSON.stringify(o), { status, headers: { "content-type": "application/json", ...headers } });
  const pgErr = (status, code, message) => J({ code, message }, status);

  function tableRows(table) {
    if (table === "casper_members") return [...db.members.values()];
    if (table === "casper_broadcasts") return db.broadcasts || null;
    if (table === "casper_broadcast_targets") return db.targets;
    if (table === "casper_kv") return [...db.kv.entries()].map(([key, value]) => ({ key, value }));
    if (table === "casper_audit_log") return db.audit;
    if (table === "casper_outbox") return db.outbox;
    if (table === "casper_relay_messages") return db.relay;
    return null;
  }

  async function supabase(u, init) {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    const prefer = String(new Headers(init.headers || {}).get("Prefer") || "");
    if (u.pathname.startsWith("/rest/v1/rpc/")) {
      const fn = u.pathname.slice("/rest/v1/rpc/".length);
      db.rpcCalls.push({ fn, body });
      if (db.rpc[fn]) return db.rpc[fn](body, J);
      if (fn === "casper_enqueue_broadcast_targets") {
        let n = 0;
        for (const m of db.members.values()) {
          if (!body.p_statuses.includes(m.status)) continue;
          // live: telegram_user_id is BIGINT in casper_members, TEXT in casper_broadcast_targets (assignment cast)
          const tid = String(m.telegram_user_id);
          if (db.targets.some((t) => t.broadcast_id === body.p_broadcast_id && t.telegram_user_id === tid)) continue;
          db.targets.push({ id: ++seq, broadcast_id: body.p_broadcast_id, telegram_user_id: tid, first_name: m.first_name || null, lang: m.lang || null, status: "pending", error: null, sent_at: null });
          n++;
        }
        return J(n);
      }
      if (fn === "casper_broadcasts_summary") {
        const rows = [...db.broadcasts].sort((a, b) => b.id - a.id).slice(0, 25).map((b) => {
          const c = { pending: 0, sent: 0, blocked: 0, failed: 0 };
          for (const t of db.targets) if (t.broadcast_id === b.id) c[t.status]++;
          return { id: b.id, body: b.body, status: b.status, photo: !!b.photo_file_id, created_at: b.created_at, counts: c };
        });
        return J(rows);
      }
      return pgErr(404, "PGRST202", `Could not find the function public.${fn} in the schema cache`);
    }
    const table = u.pathname.slice("/rest/v1/".length);
    const rows = tableRows(table);
    if (!rows) return pgErr(404, "PGRST205", `Could not find the table 'public.${table}' in the schema cache`);
    const sp = u.searchParams;
    if (method === "GET") {
      const all = filterRows(rows, new URLSearchParams([...sp.entries()].filter(([k]) => k !== "limit")));
      const out = filterRows(rows, sp);
      const headers = /count=exact/.test(prefer) ? { "content-range": `0-${Math.max(0, out.length - 1)}/${all.length}` } : {};
      if (table === "casper_broadcasts" && db.legacyBroadcasts) {
        const sel = (sp.get("select") || "*").split(",");
        const bad = sel.find((c) => c !== "*" && !LEGACY_BC_COLS.has(c));
        if (bad) return pgErr(400, "42703", `column casper_broadcasts.${bad} does not exist`);
      }
      return J(out.map((r) => ({ ...r })), 200, headers);
    }
    if (method === "POST") {
      const items = Array.isArray(body) ? body : [body];
      if (table === "casper_broadcasts") {
        for (const it of items) {
          if (db.legacyBroadcasts) {
            const bad = Object.keys(it).find((c) => !LEGACY_BC_COLS.has(c));
            if (bad) return pgErr(400, "PGRST204", `Could not find the '${bad}' column of 'casper_broadcasts' in the schema cache`);
            if (!it.created_by) return pgErr(400, "23502", 'null value in column "created_by" violates not-null constraint');
          }
        }
        const created = items.map((it) => ({ id: ++seq, created_at: new Date().toISOString(), status: "draft", ...it }));
        db.broadcasts.push(...created);
        return J(created, 201);
      }
      if (table === "casper_broadcast_targets") {
        for (const it of items) {
          if (db.targets.some((t) => t.broadcast_id === it.broadcast_id && t.telegram_user_id === String(it.telegram_user_id))) continue;
          db.targets.push({ id: ++seq, error: null, sent_at: null, ...it, telegram_user_id: String(it.telegram_user_id) });
        }
        return J(null, 201);
      }
      if (table === "casper_kv") {
        for (const it of items) db.kv.set(it.key, String(it.value));
        return J(null, 201);
      }
      if (table === "casper_audit_log") {
        db.audit.push(...items);
        return J(null, 201);
      }
      if (table === "casper_relay_messages") {
        db.relay.push(...items.map((x) => ({ id: ++seq, ...x })));
        return J(null, 201);
      }
      if (table === "casper_outbox") {
        const created = items.map((x) => ({ id: ++seq, ...x }));
        db.outbox.push(...created);
        return J(created, 201);
      }
      if (table === "casper_members") {
        for (const it of items) db.members.set(String(it.telegram_user_id), { ...(db.members.get(String(it.telegram_user_id)) || {}), ...it });
        return J(items, 201);
      }
    }
    if (method === "PATCH") {
      if (table === "casper_broadcasts" && db.legacyBroadcasts) {
        const bad = Object.keys(body).find((c) => !LEGACY_BC_COLS.has(c));
        if (bad) return pgErr(400, "PGRST204", `Could not find the '${bad}' column of 'casper_broadcasts' in the schema cache`);
      }
      const hit = filterRows(rows, sp);
      for (const r of hit) Object.assign(r, body);
      if (table === "casper_members") for (const r of hit) db.members.set(String(r.telegram_user_id), r);
      return /return=representation/.test(prefer) ? J(hit.map((r) => ({ ...r }))) : J(null, 204);
    }
    if (method === "DELETE") {
      if (table === "casper_kv") {
        for (const r of filterRows(rows, sp)) db.kv.delete(r.key);
        return J(null, 204);
      }
    }
    return pgErr(400, "XX000", `not emulated: ${method} ${table}`);
  }

  async function telegram(u, init) {
    const method = u.pathname.split("/").pop();
    // multipart uploads (sendAudio / sendVoice): fields as strings, files as {name, type, size, bytes}
    const body =
      init.body instanceof FormData
        ? Object.fromEntries(await Promise.all([...init.body].map(async ([k, v]) => [k, typeof v === "string" ? v : { name: v.name, type: v.type, size: v.size, bytes: new Uint8Array(await v.arrayBuffer()) }])))
        : init.body && typeof init.body === "string"
          ? JSON.parse(init.body)
          : {};
    T.calls.push({ method, body, at: Date.now() });
    if ((method === "sendAudio" || method === "sendVoice") && T.failAudio) return J({ ok: false, error_code: 400, description: "Bad Request: wrong file" }, 400);
    if (method === "sendAudio" || method === "sendVoice") return J({ ok: true, result: { message_id: 5000 + T.calls.length } });
    const ok = (result) => J({ ok: true, result });
    if (u.pathname.startsWith("/file/")) {
      const f = T.files[u.pathname.split("/").pop()];
      return f ? new Response(f, { status: 200 }) : new Response("nf", { status: 404 });
    }
    if (method === "getMe") return ok({ id: 999, username: "CaspierTestBot" });
    if (method === "getChatMember") return ok({ status: "member" });
    if (method === "getChat") return ok({ id: -100123, username: "CaspierChannel", type: "channel" });
    if (method === "getWebhookInfo") return ok({ url: "https://bot.casper.test/", max_connections: 100, allowed_updates: [] });
    if (method === "answerCallbackQuery") {
      T.answers.push(body);
      return ok(true);
    }
    if (method === "editMessageText") {
      T.edits.push(body);
      return ok({ message_id: body.message_id });
    }
    if (method === "sendInvoice") {
      T.invoices.push(body);
      return ok({ message_id: 1 });
    }
    if (method === "getFile") return ok({ file_id: body.file_id, file_path: `voice/${body.file_id}.ogg` });
    if (method === "sendMessage" || method === "sendPhoto") {
      if (T.fail429 > 0) {
        T.fail429--;
        return J({ ok: false, error_code: 429, description: `Too Many Requests: retry after ${T.retryAfter}`, parameters: { retry_after: T.retryAfter } }, 429);
      }
      if (T.blocked.has(String(body.chat_id))) return J({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }, 403);
      if (body.message_effect_id && T.rejectEffects > 0) {
        T.rejectEffects--;
        return J({ ok: false, error_code: 400, description: "Bad Request: EFFECT_ID_INVALID" }, 400);
      }
      T.sent.push({ ...body, chat_id: String(body.chat_id), at: Date.now() });
      return ok({ message_id: T.sent.length + 1000 });
    }
    return ok(true);
  }

  let gemini = opts.gemini || null;
  async function mockFetch(input, init = {}) {
    const urlStr = typeof input === "string" ? input : input.url;
    if (input instanceof Request && !init.method) {
      init = { method: input.method, headers: input.headers, body: input.method === "GET" ? undefined : await input.text() };
    }
    const u = new URL(urlStr);
    const inv = als.getStore();
    if (inv) {
      inv.count++;
      if (inv.count > SUBREQ_LIMIT) throw new Error("Too many subrequests.");
    }
    if (u.hostname === "bot.casper.test") {
      // another Worker: its own invocation and budget
      return invocation("bot:fetch", () => mods.bot.default.fetch(new Request(urlStr, init), env, ctx));
    }
    if (u.hostname === "api.telegram.org") return telegram(u, init);
    if (u.hostname === "mock.supabase.co") return supabase(u, init);
    if (u.hostname === "generativelanguage.googleapis.com") {
      if (!gemini) return J({ error: { message: "not configured" } }, 500);
      if (init.body instanceof ArrayBuffer || ArrayBuffer.isView(init.body)) init = { ...init, body: new TextDecoder().decode(init.body) };
      (T.geminiHits = T.geminiHits || []).push({ path: u.pathname, key: new Headers(init.headers || {}).get("x-goog-api-key") || "" });
      return gemini(JSON.parse(init.body), J, u);
    }
    return new Response(`not mocked: ${urlStr}`, { status: 500 });
  }

  return {
    env,
    ctx,
    db,
    T,
    als,
    invocations,
    settle,
    mockFetch,
    setGemini(fn) {
      gemini = fn;
    },
    maxSubrequests: () => Math.max(0, ...invocations.map((i) => i.count)),
    run: (label, fn) => invocation(label, fn),
    async adminCall(path, { method = "GET", json, token } = {}) {
      const headers = { "X-Caspier-Admin": "1" };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (json !== undefined) headers["Content-Type"] = "application/json";
      const res = await invocation(`admin:${path}`, () =>
        mods.admin.default.fetch(new Request(`https://admin.casper.test${path}`, { method, headers, body: json !== undefined ? JSON.stringify(json) : undefined }), env, ctx)
      );
      return { status: res.status, json: await res.json().catch(() => ({})) };
    },
    async adminToken(adminId = 111) {
      const init = tgInitData(env.TELEGRAM_BOT_TOKEN, { id: adminId, first_name: "ادمین" });
      const r = await invocation("admin:auth", () =>
        mods.admin.default.fetch(
          new Request("https://admin.casper.test/api/auth/telegram", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1" },
            body: JSON.stringify({ initData: init }),
          }),
          env,
          ctx
        )
      );
      const d = await r.json();
      if (!d.session_token) throw new Error(`admin auth failed: ${JSON.stringify(d)}`);
      return d.session_token;
    },
    async adminCron() {
      await invocation("admin:cron", async () => {
        await mods.admin.default.scheduled({}, env, ctx);
        await settle();
      });
    },
    async webhook(update) {
      const res = await invocation("bot:webhook", () =>
        mods.bot.default.fetch(
          new Request("https://bot.casper.test/", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
            body: JSON.stringify(update),
          }),
          env,
          ctx
        )
      );
      return res;
    },
  };
}

export function member(id, extra = {}) {
  return {
    telegram_user_id: Number(id), // live column is BIGINT
    first_name: `عضو${id}`,
    username: null,
    lang: "fa",
    status: "verified",
    screening_stage: "not_started",
    app_access_granted: false,
    policy_version: "2026-11",
    policy_accepted_at: "2026-11-20T10:00:00Z",
    policy_signature: "امضا",
    screening_invited: false,
    session_version: 1,
    created_at: "2026-11-20T10:00:00Z",
    updated_at: "2026-11-20T10:00:00Z",
    verified_at: "2026-11-20T10:00:00Z",
    ...extra,
  };
}
