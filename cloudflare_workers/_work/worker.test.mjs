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

test("group replies are opt-in, stateless, per-sender, command-rich, and onboarding stays private", () => {
  const src = fs.readFileSync(path.join(__dirname, "bot.src.js"), "utf8");
  const route = src.slice(src.indexOf("async function handleGroupMessage("), src.indexOf("async function sendGroupPrivateStart("));
  assert.match(src, /if \(message\.chat\.type !== "private"\) \{\s*return handleGroupMessage\(message, env, text\);/);
  assert.match(route, /if \(!mentioned && !replied && !addressedCommand\) return;/);
  assert.match(route, /caption_entities/);
  assert.match(route, /grouphelp/);
  for (const mode of ["explain", "quiz", "brainstorm", "steps", "summarize", "translate"]) assert.match(route, new RegExp(mode));
  assert.match(route, /const linked = await platformUser\(env, uid\)/);
  assert.match(route, /aiQuota\(env, uid, linked\?\.ok \? linked\.user_id : null, "chat"\)/);
  assert.match(route, /history: \[\], message: safe\.text, tools: false/);
  assert.match(route, /reply_parameters: \{ message_id: message\.message_id \}/);
  assert.match(route, /from\s+this\s+message|همین پیام/i);
  assert.doesNotMatch(route, /proAiMessage|mbLoadIndex|mbContext|proRunAction|sendStatusCard|premium|profile|admin/i);
  assert.match(src, /https:\/\/t\.me\/\$\{bot\}\?start=group/);
  assert.match(src, /startCmd[\s\S]*sendGroupPrivateStart/);
});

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

// ---------------------------------------------------------------------------
// In-process Durable Object emulation for Edge Runtime v2 (CASPER_TEST_EDGE=1)
// ---------------------------------------------------------------------------
const sqliteMod = process.env.CASPER_TEST_EDGE === "1" ? await import("node:sqlite") : null;
function attachEdgeBindings(env, waitTasks) {
  const { DatabaseSync } = sqliteMod;
  function makeState() {
    const db = new DatabaseSync(":memory:");
    let alarmAt = null;
    let inst = null;
    const state = {
      waitUntil(p) {
        if (p) waitTasks.push(Promise.resolve(p).catch(() => {}));
      },
      storage: {
        sql: {
          exec(q, ...params) {
            const st = db.prepare(q);
            if (/^\s*select/i.test(q)) return st.all(...params);
            if (/^\s*(create)/i.test(q)) {
              db.exec(q);
              return [];
            }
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
          if (delay > 1500) return;
          const job = new Promise((r) => setTimeout(r, delay)).then(async () => {
            if (alarmAt !== at) return;
            alarmAt = null;
            await inst.alarm();
          });
          waitTasks.push(job.catch(() => {}));
        },
      },
      bind(o) {
        inst = o;
      },
    };
    return state;
  }
  function ns(Cls) {
    const objs = new Map();
    return {
      idFromName(n) {
        return String(n);
      },
      get(id) {
        if (!objs.has(id)) {
          const st = makeState();
          const o = new Cls(st, env);
          st.bind(o);
          objs.set(id, o);
        }
        const o = objs.get(id);
        return {
          fetch(input, init) {
            const req = input instanceof Request ? input : new Request(input, init);
            return o.fetch(req);
          },
        };
      },
      _objs: objs,
    };
  }
  env.USER_ACTOR = ns(botMod.CasperUserActor);
  env.DISPATCHER = ns(botMod.CasperDispatcher);
}

function makeMockBackend({ unmigratedSchema = false } = {}) {
  const unmigratedCols = new Set([
    "session_version",
    "screening_stage",
    "screening_goal",
    "screening_motivation",
    "screening_evidence",
    "screening_commitment",
    "signal_score",
    "ai_score",
    "ai_verdict",
    "ai_summary",
    "total_score",
    "screening_submitted_at",
    "admitted_at",
    "admitted_day",
    "app_access_granted",
    "admin_note",
    "policy_version",
    "policy_accepted_at",
    "policy_signature",
    "screening_invited",
    "screening_invited_at",
  ]);
  function stripLegacy(row) {
    if (!unmigratedSchema) return row;
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      if (!unmigratedCols.has(k)) out[k] = v;
    }
    return out;
  }
  const waitlist = new Map([
    [
      "123456719",
      stripLegacy({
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
        screening_stage: "not_started",
        screening_goal: null,
        screening_motivation: null,
        screening_evidence: null,
        screening_commitment: null,
        signal_score: 0,
        ai_score: null,
        ai_verdict: null,
        ai_summary: null,
        total_score: 0,
        screening_submitted_at: null,
        admitted_at: null,
        admitted_day: null,
        app_access_granted: false,
        admin_note: null,
        created_at: "2026-11-20T09:59:00Z",
        updated_at: "2026-11-20T10:01:00Z",
        policy_version: "2026-11",
        policy_accepted_at: "2026-11-20T10:02:00Z",
        policy_signature: "آرش تهرانی",
        screening_invited: true,
        screening_invited_at: "2026-11-20T10:03:00Z",
      }),
    ],
  ]);
  const kv = new Map([
    ["app_download_url", "https://github.com/casper/app/releases/download/latest-apk/Casper-Release.apk"],
  ]);
  const outbox = [];
  const memberNotes = [];
  const relayMessages = [];
  const channelMembers = new Set(["123456719", "777888999", "999"]);
  const pendingUpdates = [];
  const sentMessages = [];
  const answeredCallbacks = [];
  const auditLogs = [];
  const broadcasts = [];
  const broadcastTargets = [];
  const getChatMemberCalls = [];
  const kvWriteKeys = [];
  const rpcCalls = [];
  let failAnswerCallback = false;
  let rateLimitSendCount = 0;
  let rateLimitRetryAfter = 1;
  let nextIdSeq = 1;

  const env = {
    TELEGRAM_BOT_TOKEN: "123456:TEST_BOT_TOKEN_FOR_LOCAL_SUITE",
    LEGAL_NOTICE: "0", // legal.test.mjs covers the one-time legal notice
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
  if (process.env.CASPER_TEST_EDGE === "1") attachEdgeBindings(env, waitTasks);
  async function drainWaitTasks() {
    while (waitTasks.length) {
      const batch = waitTasks.splice(0, waitTasks.length);
      await Promise.allSettled(batch);
    }
  }

  function applyFilters(rows, searchParams) {
    let out = [...rows];
    for (const [k, v] of searchParams.entries()) {
      if (["select", "order", "limit", "offset", "on_conflict"].includes(k)) continue;
      if (k === "or") {
        if (v.includes("phone_number.eq.")) {
          const phones = [...v.matchAll(/phone_number\.eq\.([^,)]+)/g)].map((m) => decodeURIComponent(m[1]));
          out = out.filter((r) => phones.includes(r.phone_number));
        }
        continue;
      }
      if (v.startsWith("eq.")) {
        const expected = decodeURIComponent(v.slice(3));
        out = out.filter((r) => String(r[k] ?? "") === expected);
      } else if (v.startsWith("lte.")) {
        const bound = decodeURIComponent(v.slice(4));
        out = out.filter((r) => String(r[k] ?? "") <= bound);
      } else if (v.startsWith("gte.")) {
        const bound = decodeURIComponent(v.slice(4));
        out = out.filter((r) => String(r[k] ?? "") >= bound);
      } else if (v.startsWith("in.(") && v.endsWith(")")) {
        const items = v.slice(4, -1).split(",").map((x) => decodeURIComponent(x.trim()));
        out = out.filter((r) => items.includes(String(r[k] ?? "")));
      } else if (v === "not.is.null") {
        out = out.filter((r) => r[k] !== null && r[k] !== undefined);
      } else if (v === "is.null") {
        out = out.filter((r) => r[k] === null || r[k] === undefined);
      }
    }
    return out;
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
        getChatMemberCalls.push(uid);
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
        const lim = Number(body.limit || 100);
        const batch = pendingUpdates.filter((up) => up.update_id >= off).slice(0, lim);
        return new Response(JSON.stringify({ ok: true, result: batch }), { status: 200 });
      }
      if (method === "sendMessage") {
        if (rateLimitSendCount > 0) {
          rateLimitSendCount--;
          return new Response(
            JSON.stringify({
              ok: false,
              error_code: 429,
              description: `Too Many Requests: retry after ${rateLimitRetryAfter}`,
              parameters: { retry_after: rateLimitRetryAfter },
            }),
            { status: 429 }
          );
        }
        sentMessages.push(body);
        return new Response(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    }

    if (u.hostname === "mock.supabase.co") {
      if (u.pathname.startsWith("/rest/v1/rpc/")) {
        const fnName = u.pathname.replace("/rest/v1/rpc/", "");
        const body = init.body ? JSON.parse(init.body) : {};
        rpcCalls.push({ fnName, body });
        if (unmigratedSchema) {
          return new Response(
            JSON.stringify({ code: "PGRST202", message: `Could not find the function public.${fnName} in the schema cache` }),
            { status: 404 }
          );
        }
        if (fnName === "casper_member_snapshot") {
          const uid = String(body.p_uid || "");
          const verified = [...waitlist.values()].filter((r) => r.status === "verified");
          const me = waitlist.get(uid);
          const myTime = me?.verified_at || me?.updated_at || new Date().toISOString();
          const pos = Math.max(1, verified.filter((r) => String(r.verified_at || r.updated_at || "") <= String(myTime)).length);
          const refs = verified.filter((r) => String(r.referred_by || "") === uid).length;
          return new Response(JSON.stringify({ position: pos, total_verified: Math.max(pos, verified.length), referrals: refs }), { status: 200 });
        }
        if (fnName === "casper_admin_stats") {
          const rows = [...waitlist.values()];
          const by_status = { invited: 0, awaiting_contact: 0, verified: 0, declined: 0 };
          const by_stage = { ready_for_admin: 0, needs_evidence: 0, admitted: 0, rejected: 0 };
          let referred = 0;
          for (const r of rows) {
            if (r.status === "awaiting_otp" || r.status === "awaiting_contact") by_status.awaiting_contact++;
            else if (r.status in by_status) by_status[r.status]++;
            if ((r.screening_stage || "") in by_stage) by_stage[r.screening_stage]++;
            if (r.status === "verified" && r.referred_by) referred++;
          }
          const obCounts = { pending: 0, processing: 0, sent: 0, blocked: 0, failed: 0 };
          for (const o of outbox) if (o.status in obCounts) obCounts[o.status]++;
          return new Response(JSON.stringify({ by_status, by_stage, referred, daily: [], outbox_counts: obCounts }), { status: 200 });
        }
        if (fnName === "casper_curation_summary") {
          const todayDay = String(body.p_today_day || "");
          const rows = [...waitlist.values()];
          const inProg = new Set(["q_goal", "q_motivation", "q_evidence", "q_commitment", "under_review"]);
          const counts = { verified_waiting: 0, ready_for_admin: 0, needs_evidence: 0, admitted: 0, rejected: 0, in_progress: 0 };
          let today_admitted = 0;
          for (const r of rows) {
            const sg = r.screening_stage || "not_started";
            if (r.status === "verified" && sg === "not_started") counts.verified_waiting++;
            if (sg in counts) counts[sg]++;
            if (inProg.has(sg)) counts.in_progress++;
            if (sg === "admitted" && r.admitted_day === todayDay) today_admitted++;
          }
          return new Response(JSON.stringify({ today_admitted, counts }), { status: 200 });
        }
        if (fnName === "casper_claim_outbox") {
          const lim = Math.max(1, Number(body.p_limit || 25));
          const maxPrio = Number(body.p_max_priority || 3);
          const nowIso = new Date().toISOString();
          const eligible = outbox
            .filter(
              (o) =>
                (o.status === "pending" || (o.status === "processing" && String(o.locked_until || "") <= nowIso)) &&
                Number(o.priority ?? 2) <= maxPrio &&
                (!o.next_retry_at || String(o.next_retry_at) <= nowIso)
            )
            .sort((a, b) => Number(a.priority ?? 2) - Number(b.priority ?? 2) || a.id - b.id)
            .slice(0, lim);
          for (const o of eligible) {
            o.status = "processing";
            o.locked_by = body.p_worker_id || "mock";
            o.locked_until = new Date(Date.now() + Number(body.p_lease_sec || 45) * 1000).toISOString();
          }
          return new Response(JSON.stringify(eligible), { status: 200 });
        }
        if (fnName === "casper_enqueue_broadcast_targets") {
          const bid = Number(body.p_broadcast_id);
          const statuses = Array.isArray(body.p_statuses) ? body.p_statuses : ["verified"];
          let added = 0;
          for (const m of waitlist.values()) {
            if (!statuses.includes(m.status)) continue;
            if (broadcastTargets.some((t) => t.broadcast_id === bid && t.telegram_user_id === m.telegram_user_id)) continue;
            broadcastTargets.push({
              id: nextIdSeq++,
              broadcast_id: bid,
              telegram_user_id: m.telegram_user_id,
              first_name: m.first_name || null,
              lang: m.lang || "fa",
              status: "pending",
              error: null,
            });
            added++;
          }
          return new Response(JSON.stringify(added), { status: 200 });
        }
        if (fnName === "casper_broadcasts_summary") {
          const lim = Number(body.p_limit || 25);
          const list = [...broadcasts]
            .sort((a, b) => b.id - a.id)
            .slice(0, lim)
            .map((b) => {
              const counts = { pending: 0, sent: 0, blocked: 0, failed: 0 };
              for (const t of broadcastTargets) {
                if (t.broadcast_id === b.id && t.status in counts) counts[t.status]++;
              }
              return { id: b.id, body: b.body, status: b.status, photo: !!b.photo_file_id, counts, created_at: b.created_at };
            });
          return new Response(JSON.stringify(list), { status: 200 });
        }
      }

      const table = u.pathname.replace("/rest/v1/", "");
      const method = (init.method || "GET").toUpperCase();
      const body = init.body ? JSON.parse(init.body) : null;

      if (table === "casper_kv") {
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
          const k = decodeURIComponent(kParam.replace(/^eq\./, ""));
          const val = kv.get(k);
          return new Response(JSON.stringify(val !== undefined ? [{ key: k, value: val }] : []), { status: 200 });
        }
        if (method === "POST") {
          const items = Array.isArray(body) ? body : [body];
          for (const item of items) {
            if (item && item.key !== undefined) {
              kv.set(item.key, String(item.value));
              kvWriteKeys.push(String(item.key));
            }
          }
          return new Response(null, { status: 204 });
        }
      }

      if (table === "casper_audit_log") {
        if (unmigratedSchema) {
          return new Response(
            JSON.stringify({ code: "PGRST205", message: "Could not find the table 'public.casper_audit_log' in the schema cache" }),
            { status: 404 }
          );
        }
        if (method === "POST") {
          auditLogs.push({ id: auditLogs.length + 1, ...body, created_at: new Date().toISOString() });
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify(auditLogs), { status: 200 });
      }

      if (table === "casper_broadcasts") {
        if (method === "GET") {
          const rows = applyFilters(broadcasts, u.searchParams);
          return new Response(JSON.stringify(rows), { status: 200, headers: { "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` } });
        }
        if (method === "POST") {
          const row = { id: nextIdSeq++, created_at: new Date().toISOString(), ...body };
          broadcasts.push(row);
          return new Response(JSON.stringify([row]), { status: 201 });
        }
        if (method === "PATCH") {
          const rows = applyFilters(broadcasts, u.searchParams);
          for (const r of rows) Object.assign(r, body);
          return new Response(JSON.stringify(rows), { status: 200 });
        }
      }

      if (table === "casper_broadcast_targets") {
        if (method === "GET") {
          const rows = applyFilters(broadcastTargets, u.searchParams);
          return new Response(JSON.stringify(rows), { status: 200, headers: { "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` } });
        }
        if (method === "POST") {
          const items = Array.isArray(body) ? body : [body];
          for (const item of items) broadcastTargets.push({ id: nextIdSeq++, ...item });
          return new Response(JSON.stringify(items), { status: 201 });
        }
        if (method === "PATCH") {
          const rows = applyFilters(broadcastTargets, u.searchParams);
          for (const r of rows) Object.assign(r, body);
          return new Response(JSON.stringify(rows), { status: 200 });
        }
      }

      if (table === "casper_outbox") {
        if (unmigratedSchema) {
          return new Response(
            JSON.stringify({ code: "PGRST205", message: "Could not find the table 'public.casper_outbox' in the schema cache" }),
            { status: 404 }
          );
        }
        if (method === "GET") {
          const rows = applyFilters(outbox, u.searchParams);
          return new Response(JSON.stringify(rows), {
            status: 200,
            headers: { "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` },
          });
        }
        if (method === "POST") {
          const row = { id: nextIdSeq++, created_at: new Date().toISOString(), ...body };
          outbox.push(row);
          return new Response(JSON.stringify([row]), { status: 201 });
        }
        if (method === "PATCH") {
          const rows = applyFilters(outbox, u.searchParams);
          for (const r of rows) Object.assign(r, body);
          return new Response(JSON.stringify(rows), { status: 200 });
        }
      }

      if (table === "casper_member_notes") {
        if (unmigratedSchema) {
          return new Response(
            JSON.stringify({ code: "PGRST205", message: "Could not find the table 'public.casper_member_notes' in the schema cache" }),
            { status: 404 }
          );
        }
        if (method === "GET") {
          const rows = applyFilters(memberNotes, u.searchParams);
          return new Response(JSON.stringify(rows), { status: 200 });
        }
        if (method === "POST") {
          const row = { id: nextIdSeq++, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...body };
          memberNotes.push(row);
          return new Response(JSON.stringify([row]), { status: 201 });
        }
        if (method === "DELETE") {
          const idEq = Number((u.searchParams.get("id") || "").replace(/^eq\./, ""));
          const uidEq = (u.searchParams.get("telegram_user_id") || "").replace(/^eq\./, "");
          const deleted = [];
          for (let i = memberNotes.length - 1; i >= 0; i--) {
            if (memberNotes[i].id === idEq && (!uidEq || memberNotes[i].telegram_user_id === uidEq)) {
              deleted.push(memberNotes[i]);
              memberNotes.splice(i, 1);
            }
          }
          return new Response(JSON.stringify(deleted), { status: 200 });
        }
      }

      if (table === "casper_relay_messages") {
        if (unmigratedSchema) {
          return new Response(
            JSON.stringify({ code: "PGRST205", message: "Could not find the table 'public.casper_relay_messages' in the schema cache" }),
            { status: 404 }
          );
        }
        if (method === "GET") {
          const rows = applyFilters(relayMessages, u.searchParams);
          return new Response(JSON.stringify(rows), { status: 200 });
        }
        if (method === "POST") {
          const row = { id: nextIdSeq++, created_at: new Date().toISOString(), ...body };
          relayMessages.push(row);
          return new Response(JSON.stringify([row]), { status: 201 });
        }
        if (method === "PATCH") {
          const rows = applyFilters(relayMessages, u.searchParams);
          for (const r of rows) Object.assign(r, body);
          return new Response(JSON.stringify(rows), { status: 200 });
        }
      }

      if (table === "casper_members") {
        if (unmigratedSchema) {
          for (const [k, v] of u.searchParams.entries()) {
            if (k === "select" && v !== "*") {
              for (const col of v.split(",").map((s) => s.trim())) {
                if (unmigratedCols.has(col)) {
                  return new Response(
                    JSON.stringify({ code: "PGRST204", message: `Could not find the '${col}' column of 'casper_members' in the schema cache` }),
                    { status: 400 }
                  );
                }
              }
            }
            if (k === "or" || k === "order") {
              for (const col of unmigratedCols) {
                if (v.includes(col)) {
                  return new Response(
                    JSON.stringify({ code: "PGRST204", message: `Could not find the '${col}' column of 'casper_members' in the schema cache` }),
                    { status: 400 }
                  );
                }
              }
            }
            if (unmigratedCols.has(k)) {
              return new Response(
                JSON.stringify({ code: "PGRST204", message: `Could not find the '${k}' column of 'casper_members' in the schema cache` }),
                { status: 400 }
              );
            }
          }
          if (body && typeof body === "object") {
            const items = Array.isArray(body) ? body : [body];
            for (const item of items) {
              for (const col of Object.keys(item)) {
                if (unmigratedCols.has(col)) {
                  return new Response(
                    JSON.stringify({ code: "PGRST204", message: `Could not find the '${col}' column of 'casper_members' in the schema cache` }),
                    { status: 400 }
                  );
                }
              }
            }
          }
        }
        if (method === "GET") {
          const rows = applyFilters([...waitlist.values()], u.searchParams);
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
          const rows = applyFilters([...waitlist.values()], u.searchParams);
          for (const r of rows) Object.assign(r, body);
          return new Response(JSON.stringify(rows), { status: 200 });
        }
      }
    }

    return new Response("Not mocked: " + urlStr, { status: 500 });
  }

  return {
    env,
    waitlist,
    kv,
    outbox,
    memberNotes,
    relayMessages,
    channelMembers,
    pendingUpdates,
    sentMessages,
    answeredCallbacks,
    auditLogs,
    broadcasts,
    broadcastTargets,
    getChatMemberCalls,
    kvWriteKeys,
    rpcCalls,
    setFailAnswerCallback(v) {
      failAnswerCallback = !!v;
    },
    setRateLimitNextSends(count, retryAfterSec = 1) {
      rateLimitSendCount = Number(count || 0);
      rateLimitRetryAfter = Number(retryAfterSec || 1);
    },
    trackCtx,
    drainWaitTasks,
    mockFetch,
  };
}

test("Mini App and Admin HTML bundles use Apple Porcelain/Midnight palette with ZERO AI tags, leaked tokens, maz naming, or waitlist phrasing", () => {
  const appHtml = fs.readFileSync(path.join(rootDir, "2_bot_worker", "app.html"), "utf8");
  const botJs = fs.readFileSync(path.join(rootDir, "2_bot_worker", "index.js"), "utf8");
  assert.ok(!appHtml.includes("__C0__"));
  assert.ok(appHtml.includes("کاسپیر"));
  assert.ok(appHtml.includes("Vazirmatn"));
  assert.ok(appHtml.includes("app_url"));
  assert.ok(appHtml.includes("#F5F5F7"));
  assert.ok(appHtml.includes("#0071E3"));
  assert.ok(!appHtml.includes("#D9B370"));
  assert.ok(!appHtml.includes("ENGINEERED WITH PRECISION"));
  assert.ok(!appHtml.includes("EDITION I"));
  assert.ok(!appHtml.includes("فهرست انتظار"));
  assert.ok(!appHtml.includes("صف انتظار"));
  assert.ok(!appHtml.includes("لیست انتظار"));
  assert.ok(!appHtml.includes("ویت لیست"));
  assert.ok(!/\bmaz\b/i.test(appHtml) && !appHtml.includes("ماز") && !/maz_/i.test(appHtml));
  assert.ok(!/maz_/i.test(botJs) && !botJs.includes("ماز"));

  const adminJs = fs.readFileSync(path.join(rootDir, "3_admin_worker", "admin.js"), "utf8");
  assert.ok(adminJs.includes("app_download_url"));
  assert.ok(adminJs.includes(".ctrl-grid"));
  assert.ok(adminJs.includes("کیفیت پاسخ"));
  assert.ok(!adminJs.includes("سوابق و شواهد"));
  assert.ok(adminJs.includes("Vazirmatn"));
  assert.ok(adminJs.includes("/api/auth/telegram"));
  assert.ok(adminJs.includes("invite_screening"));
  assert.ok(adminJs.includes("X-Caspier-Admin"));
  assert.ok(!adminJs.includes("casper_adm_tk"));
  assert.ok(!adminJs.includes("X-MAZ-Admin"));
  assert.ok(!/maz_/i.test(adminJs) && !adminJs.includes("ماز"));
  assert.ok(!adminJs.includes("#D9B370"));
  assert.ok(!adminJs.includes("فهرست انتظار"));
  assert.ok(!adminJs.includes("لیست انتظار"));
  assert.ok(!adminJs.includes("ویت لیست"));
});

test("Android OTP lifecycle + 4-stage Screening + Invite + Opt-out revokes token", async () => {
  const { env, sentMessages, waitlist, outbox, drainWaitTasks, trackCtx, mockFetch } = makeMockBackend();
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
      trackCtx
    );
    assert.equal(sendRes.status, 200);
    const otp = sentMessages[0].text.match(/<code>(\d{6})<\/code>/)[1];

    const okRes = await bot.fetch(
      new Request("https://bot.casper.test/api/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4" },
        body: JSON.stringify({ phone: "+989123456789", code: otp }),
      }),
      env,
      trackCtx
    );
    assert.equal(okRes.status, 200);
    const { session_token } = await okRes.json();

    // Submit weak screening -> 400 field validation
    const weakScr = await bot.fetch(
      new Request("https://bot.casper.test/api/screening/submit", {
        method: "POST",
        headers: { Authorization: `Bearer ${session_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ goal: "کوتاه", motivation: "x", commitment: "z" }),
      }),
      env,
      trackCtx
    );
    assert.equal(weakScr.status, 400);

    // Submit single-word repetitive garbage -> rejected at 400 validation
    const repeatScr = await bot.fetch(
      new Request("https://bot.casper.test/api/screening/submit", {
        method: "POST",
        headers: { Authorization: `Bearer ${session_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          goal: "تست تست تست تست تست تست تست تست",
          motivation: "سلام سلام خوبه خوبه تست تست تست تست",
          commitment: "انشاالله ببینیم چی میشه تست تست تست",
        }),
      }),
      env,
      trackCtx
    );
    assert.equal(repeatScr.status, 400);

    // Submit multi-word vague filler text -> accepted with low score (<= 28) & needs_evidence
    const spamScr = await bot.fetch(
      new Request("https://bot.casper.test/api/screening/submit", {
        method: "POST",
        headers: { Authorization: `Bearer ${session_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          goal: "سلام خیلی خوبه ببینیم چی میشه اینجا فقط نگاه میکنم",
          motivation: "الان فعلا همینجوری سلام خوبه ببینیم چی میشه بعدا",
          commitment: "انشالله حالا ببینیم چی میشه خوبه فعلا مشخص نیست",
        }),
      }),
      env,
      trackCtx
    );
    assert.equal(spamScr.status, 200);
    const spamJson = await spamScr.json();
    assert.equal(spamJson.screening_stage, "needs_evidence");
    assert.ok(spamJson.total_score <= 28, `Expected filler spam score <= 28, got ${spamJson.total_score}`);

    // Submit strong natural Persian screening WITHOUT any URL or GitHub link -> ready_for_admin & high score (>= 65)
    const strongScr = await bot.fetch(
      new Request("https://bot.casper.test/api/screening/submit", {
        method: "POST",
        headers: { Authorization: `Bearer ${session_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          goal: "می‌خواهم یک فضای منظم برای طراحی محصول و پیگیری کارهای روزانه تیمی بسازم تا تصمیم‌های مهم گم نشوند.",
          motivation: "در پروژه‌های قبلی به خاطر پراکندگی پیام‌ها و نبود ابزار شفاف خیلی زمان از دست دادیم و دنبال محیطی آرام و دقیق هستم.",
          commitment: "هر روز یک ساعت مشخص و هفته‌ای شش ساعت وقت می‌گذارم تا نسخه اندروید را تست کنم و گزارش دقیق بدهیم.",
        }),
      }),
      env,
      trackCtx
    );
    assert.equal(strongScr.status, 200);
    const scrJson = await strongScr.json();
    assert.equal(scrJson.screening_stage, "ready_for_admin");
    assert.ok(scrJson.total_score >= 65, `Expected natural Persian score >= 65 without URLs, got ${scrJson.total_score}`);
    // Android app not ready: no download link is ever advertised
    assert.ok(!scrJson.app_url, "app_url must be absent while the Android app is not ready");
    await drainWaitTasks();

    const optRes = await bot.fetch(
      new Request("https://bot.casper.test/api/optout", {
        method: "POST",
        headers: { Authorization: `Bearer ${session_token}` },
      }),
      env,
      trackCtx
    );
    assert.equal(optRes.status, 200);
    assert.equal(waitlist.get("123456719").status, "declined");

    const replayRes = await bot.fetch(
      new Request("https://bot.casper.test/api/waitlist", {
        method: "GET",
        headers: { Authorization: `Bearer ${session_token}` },
      }),
      env,
      trackCtx
    );
    assert.equal(replayRes.status, 401);
    assert.ok(outbox.length >= 0);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Admin Telegram WebApp initData auth + link-preview-safe /login + strict 0-3/day admission cap + Self-Test", async () => {
  const { env, waitlist, outbox, sentMessages, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    // 1. Non-admin Telegram initData gets 403
    const nonAdminInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 999888, first_name: "Guest" });
    const badAuth = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1" },
        body: JSON.stringify({ initData: nonAdminInit }),
      }),
      env,
      trackCtx
    );
    assert.equal(badAuth.status, 403);

    // 2. Admin Telegram initData succeeds & issues Bearer session_token (even without cookies)
    const adminInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 123456719, first_name: "آرش" });
    const goodAuth = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1" },
        body: JSON.stringify({ initData: adminInit }),
      }),
      env,
      trackCtx
    );
    assert.equal(goodAuth.status, 200);
    const { session_token: adminBearer } = await goodAuth.json();
    assert.ok(adminBearer);

    // 3. Link-preview safety on /panel /login?t=... (multiple GETs must NOT consume nonce; POST consumes once)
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
    const tokenVal = decodeURIComponent(new URL(loginUrl).searchParams.get("t"));

    const get1 = await admin.fetch(new Request(loginUrl), env, trackCtx);
    const get2 = await admin.fetch(new Request(loginUrl), env, trackCtx);
    assert.equal(get1.status, 200);
    assert.equal(get2.status, 200);

    const post1 = await admin.fetch(
      new Request("https://admin.casper.test/login", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `t=${encodeURIComponent(tokenVal)}`,
      }),
      env,
      trackCtx
    );
    assert.equal(post1.status, 302);
    const postReplay = await admin.fetch(
      new Request("https://admin.casper.test/login", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `t=${encodeURIComponent(tokenVal)}`,
      }),
      env,
      trackCtx
    );
    assert.equal(postReplay.status, 401);

    // 4. Add 4 candidates in ready_for_admin -> admit 3 -> 4th blocked with 409 (daily 0-3 cap enforced!)
    for (const id of ["2001", "2002", "2003", "2004"]) {
      waitlist.set(id, {
        telegram_user_id: id,
        first_name: `کاندید ${id}`,
        status: "verified",
        screening_stage: "ready_for_admin",
        total_score: 82,
        app_access_granted: false,
        admitted_day: null,
        session_version: 1,
        created_at: new Date().toISOString(),
      });
    }

    for (const id of ["2001", "2002", "2003"]) {
      const admRes = await admin.fetch(
        new Request(`https://admin.casper.test/api/curation/${id}/decide`, {
          method: "POST",
          headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
          body: JSON.stringify({ action: "admit", grant_app_access: true, note: "خوش آمدید" }),
        }),
        env,
        trackCtx
      );
      assert.equal(admRes.status, 200);
      assert.equal(waitlist.get(id).screening_stage, "admitted");
      assert.equal(waitlist.get(id).app_access_granted, true);
    }

    const fourthRes = await admin.fetch(
      new Request("https://admin.casper.test/api/curation/2004/decide", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "admit", grant_app_access: true }),
      }),
      env,
      trackCtx
    );
    assert.equal(fourthRes.status, 409);

    // 5. Outbox received notifications and Self-Test resets Admin row to q_goal
    await drainWaitTasks();
    assert.ok(outbox.length >= 3);

    const selfTestRes = await admin.fetch(
      new Request("https://admin.casper.test/api/admin/self-test", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      env,
      trackCtx
    );
    assert.equal(selfTestRes.status, 200);
    assert.equal(waitlist.get("123456719").screening_stage, "q_goal");
    assert.equal(waitlist.get("123456719").app_access_granted, false);
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("Main Workspace Notes, Structured Analyzer, and Two-Way Admin Relay + Outbox Flush work end-to-end", async () => {
  const { env, waitlist, relayMessages, sentMessages, outbox, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    waitlist.get("123456719").screening_stage = "admitted";
    waitlist.get("123456719").app_access_granted = true;

    const memberInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 123456719, first_name: "آرش" });
    const adminAuth = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1" },
        body: JSON.stringify({ initData: memberInit }),
      }),
      env,
      trackCtx
    );
    const { session_token: adminBearer } = await adminAuth.json();

    // 1. Analyze brief (deterministic structured fallback when GEMINI_API_KEY absent)
    const anRes = await bot.fetch(
      new Request("https://bot.casper.test/api/workspace/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: memberInit, text: "برنامه آزمایشی برای هماهنگی تیم اندروید و بک‌اند تا جمعه ساعت ۱۸" }),
      }),
      env,
      trackCtx
    );
    assert.equal(anRes.status, 200);
    const anJson = await anRes.json();
    assert.equal(anJson.mode, "structured");
    assert.ok(anJson.analysis.includes("جمع‌بندی"));

    // 2. Save & fetch member note
    const noteRes = await bot.fetch(
      new Request("https://bot.casper.test/api/workspace/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: memberInit, title: "برنامه اسپرینت", body: "بستن تمام باگ‌های انتقال پیام", ai_analysis: anJson.analysis }),
      }),
      env,
      trackCtx
    );
    assert.equal(noteRes.status, 200);

    // 3. Member sends direct relay message -> stored & forwarded to admin
    const relSend = await bot.fetch(
      new Request("https://bot.casper.test/api/workspace/relay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: memberInit, body: "سلام تیم گزینش، لینک مخزن را ارسال کردم." }),
      }),
      env,
      trackCtx
    );
    assert.equal(relSend.status, 200);
    await drainWaitTasks();
    assert.equal(relayMessages.length, 1);

    // 4. Admin replies via relay -> saved + delivered to Telegram
    const admReply = await admin.fetch(
      new Request("https://admin.casper.test/api/relay/123456719/reply", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ text: "دریافت شد، پرونده شما بررسی می‌شود." }),
      }),
      env,
      trackCtx
    );
    assert.equal(admReply.status, 200);
    await drainWaitTasks();
    assert.equal(relayMessages.length, 2);
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("دریافت شد")));
    assert.ok(outbox.length >= 1);
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("Mandatory @CaspierChannel gate & webhook-free dual-worker continuous poll relay work seamlessly", async () => {
  const { env, kv, pendingUpdates, sentMessages, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    pendingUpdates.push({
      update_id: 9105,
      message: { chat: { id: 123456719, type: "private" }, from: { id: 123456719, first_name: "آرش" }, text: "/apk" },
    });

    await admin.scheduled({}, env, trackCtx);
    await drainWaitTasks();

    assert.equal(kv.get("tg_offset"), "9106");
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("اپلیکیشن هنوز آماده نیست؛ به‌زودی.")));
    assert.ok(!sentMessages.some((m) => JSON.stringify(m.reply_markup || {}).includes("Casper-Release.apk")));
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("Policy Charter digital signature + verify_only gating + Admin 'شما انتخاب شدید' invite + security hardening", async () => {
  const { env, waitlist, outbox, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    // Seed a non-admin verified user without Policy signature and without screening invitation
    waitlist.set("777888999", {
      telegram_user_id: "777888999",
      first_name: "نگین",
      username: "negin_k",
      lang: "fa",
      status: "verified",
      phone_number: "+989129998877",
      verified_at: new Date().toISOString(),
      session_version: 1,
      screening_stage: "not_started",
      policy_version: null,
      policy_accepted_at: null,
      policy_signature: null,
      screening_invited: false,
      screening_invited_at: null,
      created_at: new Date().toISOString(),
    });
    const memberInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 777888999, first_name: "نگین" });
    const adminInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 123456719, first_name: "آرش" });

    // 1. Screening blocked with 403 before Policy signature
    const preSignScr = await bot.fetch(
      new Request("https://bot.casper.test/api/screening/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          initData: memberInit,
          goal: "هدف آزمایشی بسیار دقیق و کامل برای تست سیستم گزینش و ثبت خروجی مشخص",
          motivation: "انگیزه واقعی برای آزمایش قوانین و خط مشی در برنامه با تمرکز کامل",
          commitment: "هفته‌ای ۶ ساعت تست دقیق و گزارش مستمر برای بهبود سیستم",
        }),
      }),
      env,
      trackCtx
    );
    assert.equal(preSignScr.status, 403);

    // 2. Policy sign rejects missing consent or short signature (400)
    const badPolicy = await bot.fetch(
      new Request("https://bot.casper.test/api/policy/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: memberInit, agreed: false, signature: "ا" }),
      }),
      env,
      trackCtx
    );
    assert.equal(badPolicy.status, 400);

    // 3. Valid digital Policy signature succeeds (200)
    const okPolicy = await bot.fetch(
      new Request("https://bot.casper.test/api/policy/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: memberInit, agreed: true, signature: "نگین رضایی" }),
      }),
      env,
      trackCtx
    );
    assert.equal(okPolicy.status, 200);
    const polJson = await okPolicy.json();
    assert.equal(polJson.policy_accepted, true);
    assert.equal(polJson.policy_signature, "نگین رضایی");
    assert.equal(polJson.screening_open, false);

    // 4. Default verify_only still blocks screening (403) until Admin selects user
    const blockedVerifyOnly = await bot.fetch(
      new Request("https://bot.casper.test/api/screening/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          initData: memberInit,
          goal: "هدف آزمایشی بسیار دقیق و کامل برای تست سیستم گزینش و ثبت خروجی مشخص",
          motivation: "انگیزه واقعی برای آزمایش قوانین و خط مشی در برنامه با تمرکز کامل",
          commitment: "هفته‌ای ۶ ساعت تست دقیق و گزارش مستمر برای بهبود سیستم",
        }),
      }),
      env,
      trackCtx
    );
    assert.equal(blockedVerifyOnly.status, 403);

    // 5. Admin invites user -> sends "شما انتخاب شدید!" and unlocks screening
    const adminAuth = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1" },
        body: JSON.stringify({ initData: adminInit }),
      }),
      env,
      trackCtx
    );
    const { session_token: adminBearer } = await adminAuth.json();
    const invRes = await admin.fetch(
      new Request("https://admin.casper.test/api/curation/777888999/decide", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "invite_screening", note: "لطفاً سه پرسش را با دقت پاسخ دهید" }),
      }),
      env,
      trackCtx
    );
    assert.equal(invRes.status, 200);
    await drainWaitTasks();
    assert.equal(waitlist.get("777888999").screening_invited, true);
    assert.ok(outbox.some((o) => o.target_chat_id === "777888999" && String(o.payload?.text || "").includes("شما انتخاب شدید")));

    // 6. Now user can submit screening -> 200
    const openScr = await bot.fetch(
      new Request("https://bot.casper.test/api/screening/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          initData: memberInit,
          goal: "هدف آزمایشی بسیار دقیق و کامل برای تست سیستم گزینش و ثبت خروجی مشخص",
          motivation: "انگیزه واقعی برای آزمایش قوانین و خط مشی در برنامه با تمرکز کامل",
          commitment: "هفته‌ای ۶ ساعت تست دقیق و گزارش مستمر برای بهبود سیستم",
        }),
      }),
      env,
      trackCtx
    );
    assert.equal(openScr.status, 200);

    // 7. Security hardening PoCs:
    // a) Oversized webhook (>64KB) -> 413
    const bigRes = await bot.fetch(
      new Request("https://bot.casper.test/", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
        body: JSON.stringify({ message: { text: "x".repeat(70000) } }),
      }),
      env,
      trackCtx
    );
    assert.equal(bigRes.status, 413);

    // b) Malformed calendar date in broadcast -> 400
    const badDateRes = await admin.fetch(
      new Request("https://admin.casper.test/api/broadcasts", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ body: "پیام تست", statuses: ["verified"], joined_after: "2026-99-99" }),
      }),
      env,
      trackCtx
    );
    assert.equal(badDateRes.status, 400);

    // c) Missing workspace note DELETE -> 404
    const missDel = await bot.fetch(
      new Request("https://bot.casper.test/api/workspace/notes/999999", {
        method: "DELETE",
        headers: { "X-Tg-InitData": adminInit },
      }),
      env,
      trackCtx
    );
    assert.equal(missDel.status, 404);
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("Unmigrated Supabase schema (PGRST204/PGRST205) still works seamlessly across Policy sign, Admin curation, Self-Test, Notes, Relay & Outbox + WebView Auth", async () => {
  const { env, waitlist, kv, sentMessages, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend({ unmigratedSchema: true });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    // Seed a legacy-only verified user row without policy_* or screening_* columns
    waitlist.set("777888999", {
      telegram_user_id: "777888999",
      first_name: "نگین",
      username: "negin_k",
      lang: "fa",
      status: "verified",
      phone_number: "+989129998877",
      verified_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const memberInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 777888999, first_name: "نگین رضایی" });
    const memberInitB64 = Buffer.from(memberInit, "utf8").toString("base64url");
    const adminInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 123456719, first_name: "آرش تهرانی" });
    const adminInitB64 = Buffer.from(adminInit, "utf8").toString("base64url");

    // 1. Mini App policy sign using ASCII X-Tg-InitData-B64 (no raw UTF-8 header crash) on unmigrated schema
    const signRes = await bot.fetch(
      new Request("https://bot.casper.test/api/policy/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tg-InitData-B64": memberInitB64 },
        body: JSON.stringify({ agreed: true, signature: "نگین رضایی" }),
      }),
      env,
      trackCtx
    );
    assert.equal(signRes.status, 200);
    const signedUser = await signRes.json();
    assert.equal(signedUser.policy_accepted, true);
    assert.equal(signedUser.policy_signature, "نگین رضایی");

    // 2. Admin auth via WebView Origin (https://web.telegram.org) + X-Tg-InitData-B64 sets SameSite=None; Partitioned cookie
    const tgAuthRes = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/telegram", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Caspier-Admin": "1",
          "X-Tg-InitData-B64": adminInitB64,
          Origin: "https://web.telegram.org",
        },
        body: JSON.stringify({}),
      }),
      env,
      trackCtx
    );
    assert.equal(tgAuthRes.status, 200);
    const setCookie = tgAuthRes.headers.get("Set-Cookie") || "";
    assert.match(setCookie, /SameSite=None/i);
    assert.match(setCookie, /Partitioned/i);
    const { session_token: adminBearer } = await tgAuthRes.json();
    assert.ok(adminBearer);

    // 3. Manual /api/auth/token with /panel URL & replay guard + CSRF enforcement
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
    const panelUrl = sentMessages[0].text.match(/https:\/\/admin\.casper\.test\/login\?t=([^\s]+)/)[0];
    const tokenAuthRes = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1", Origin: "https://web.telegram.org" },
        body: JSON.stringify({ token: panelUrl }),
      }),
      env,
      trackCtx
    );
    assert.equal(tokenAuthRes.status, 200);
    const tokenAuthReplay = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1", Origin: "https://web.telegram.org" },
        body: JSON.stringify({ token: panelUrl }),
      }),
      env,
      trackCtx
    );
    assert.equal(tokenAuthReplay.status, 401);

    // Missing X-Caspier-Admin CSRF header rejected (403)
    const csrfReject = await admin.fetch(
      new Request("https://admin.casper.test/api/admin/self-test", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      env,
      trackCtx
    );
    assert.equal(csrfReject.status, 403);

    // 4. Admin curation default tab (verified_waiting) returns signed user via KV fallback
    const curListRes = await admin.fetch(
      new Request("https://admin.casper.test/api/curation?stage=verified_waiting", {
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1" },
      }),
      env,
      trackCtx
    );
    assert.equal(curListRes.status, 200);
    const curList = await curListRes.json();
    assert.ok(curList.rows.some((r) => r.telegram_user_id === "777888999" && r.policy_signature === "نگین رضایی"));

    // 5. Invite screening + 3Q submit + admit under unmigrated schema
    const invRes = await admin.fetch(
      new Request("https://admin.casper.test/api/curation/777888999/decide", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "invite_screening", note: "پروفایل شما برای تست باز شد" }),
      }),
      env,
      trackCtx
    );
    assert.equal(invRes.status, 200);
    await drainWaitTasks();

    const scrRes = await bot.fetch(
      new Request("https://bot.casper.test/api/screening/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tg-InitData-B64": memberInitB64 },
        body: JSON.stringify({
          goal: "هدف آزمایشی بسیار دقیق برای تست ساختار فال‌بک در پایگاه‌داده و ارزیابی کیفی",
          motivation: "انگیزه واقعی برای بررسی بی‌نقص بودن جریان تایید و گزینش در محیط عملیاتی",
          commitment: "هفته‌ای ۵ ساعت تست مستمر و ثبت جزئیات فنی و طراحی",
        }),
      }),
      env,
      trackCtx
    );
    assert.equal(scrRes.status, 200);

    const admitRes = await admin.fetch(
      new Request("https://admin.casper.test/api/curation/777888999/decide", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "admit", grant_app_access: true, note: "خوش آمدید" }),
      }),
      env,
      trackCtx
    );
    assert.equal(admitRes.status, 200);
    await drainWaitTasks();

    // 6. Workspace Notes CRUD + Two-way Relay + Outbox/Users/Stats/Audit fallbacks
    const noteCreate = await bot.fetch(
      new Request("https://bot.casper.test/api/workspace/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tg-InitData-B64": memberInitB64 },
        body: JSON.stringify({ title: "یادداشت بدون مهاجرت", body: "ذخیره خودکار در کارپوشه روی casper_kv" }),
      }),
      env,
      trackCtx
    );
    assert.equal(noteCreate.status, 200);
    const createdNoteId = (await noteCreate.json()).note.id;

    const notesList = await bot.fetch(
      new Request("https://bot.casper.test/api/workspace/notes", {
        headers: { "X-Tg-InitData-B64": memberInitB64 },
      }),
      env,
      trackCtx
    );
    assert.equal(notesList.status, 200);
    assert.equal((await notesList.json()).notes.length, 1);

    const noteDel = await bot.fetch(
      new Request(`https://bot.casper.test/api/workspace/notes/${createdNoteId}`, {
        method: "DELETE",
        headers: { "X-Tg-InitData-B64": memberInitB64 },
      }),
      env,
      trackCtx
    );
    assert.equal(noteDel.status, 200);

    const relayReply = await admin.fetch(
      new Request("https://admin.casper.test/api/relay/777888999/reply", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ text: "پیام تستی از پنل روی اسکیمای قدیمی" }),
      }),
      env,
      trackCtx
    );
    assert.equal(relayReply.status, 200);
    await drainWaitTasks();

    const obRes = await admin.fetch(
      new Request("https://admin.casper.test/api/outbox", {
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1" },
      }),
      env,
      trackCtx
    );
    assert.equal(obRes.status, 200);
    const obJson = await obRes.json();
    assert.ok(obJson.rows.length >= 2);
    assert.ok(kv.has("outbox_fallback"));

    const flushRes = await admin.fetch(
      new Request("https://admin.casper.test/api/outbox/flush", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ retry_failed: true }),
      }),
      env,
      trackCtx
    );
    assert.equal(flushRes.status, 200);

    const selfTestRes = await admin.fetch(
      new Request("https://admin.casper.test/api/admin/self-test", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      env,
      trackCtx
    );
    assert.equal(selfTestRes.status, 200);

    for (const ep of ["/api/users", "/api/stats", "/api/audit"]) {
      const r = await admin.fetch(
        new Request(`https://admin.casper.test${ep}`, {
          headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1" },
        }),
        env,
        trackCtx
      );
      assert.equal(r.status, 200, `${ep} failed under unmigratedSchema`);
    }
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("Admin-to-user messages deliver INSTANTLY via direct Telegram or ?drain=1 relay even without TELEGRAM_BOT_TOKEN on Admin Worker", async () => {
  const { env, waitlist, sentMessages, outbox, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    waitlist.set("555666777", {
      telegram_user_id: "555666777",
      first_name: "سارا",
      status: "verified",
      screening_stage: "ready_for_admin",
      session_version: 1,
      created_at: new Date().toISOString(),
    });

    const adminInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 123456719, first_name: "آرش" });
    const adminAuth = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1" },
        body: JSON.stringify({ initData: adminInit }),
      }),
      env,
      trackCtx
    );
    const { session_token: adminBearer } = await adminAuth.json();

    // Remove TELEGRAM_BOT_TOKEN from adminEnv ONLY (bot handler in mockFetch still keeps full env.TELEGRAM_BOT_TOKEN)
    const adminOnlyEnv = { ...env, TELEGRAM_BOT_TOKEN: "" };

    const msgRes = await admin.fetch(
      new Request("https://admin.casper.test/api/users/555666777/message", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ text: "پیام فوری بدون نیاز به زدن start" }),
      }),
      adminOnlyEnv,
      trackCtx
    );
    assert.equal(msgRes.status, 200);
    const msgJson = await msgRes.json();
    assert.equal(msgJson.delivered_now, true);
    assert.ok(sentMessages.some((m) => String(m.chat_id) === "555666777" && String(m.text || "").includes("پیام فوری")));
    assert.ok(outbox.every((o) => o.target_chat_id !== "555666777" || o.status === "sent"));
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("Expanded Telegram Bot commands (/medals, /rules, /help, /note, /notes, free-text relay & /stop confirmation) work cleanly", async () => {
  const { env, waitlist, sentMessages, relayMessages, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    waitlist.get("123456719").screening_stage = "admitted";
    waitlist.get("123456719").app_access_granted = true;

    const sendCmd = async (text) => {
      const res = await bot.fetch(
        new Request("https://bot.casper.test/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
          body: JSON.stringify({
            message: { chat: { id: 123456719, type: "private" }, from: { id: 123456719, first_name: "آرش" }, text },
          }),
        }),
        env,
        trackCtx
      );
      assert.equal(res.status, 200);
    };

    await sendCmd("/medals");
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("نشان‌ها")));

    await sendCmd("/rules");
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("منشور، قوانین و حریم خصوصی کاسپیر")));

    await sendCmd("/help");
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("راهنمای هوشمند ربات کاسپیر")));

    await sendCmd("/note یادداشت آزمایشی مستقیم از ربات کاسپیر");
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("در کارپوشه کاسپیر ذخیره شد")));

    await sendCmd("/notes");
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("یادداشت آزمایشی مستقیم از ربات کاسپیر")));

    // Access holders' free text goes to the AI study assistant (no GEMINI key here → clear Persian "AI off" message)…
    await sendCmd("میتوز و میوز چه فرقی دارند؟");
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("پاسخ‌گوی هوشمند فعلاً خاموش است")));
    assert.ok(!relayMessages.some((r) => String(r.body || "").includes("میتوز")));
    // …and support stays one command away.
    await sendCmd("/support سلام، یک پرسش درباره زمان انتشار نسخه جدید دارم.");
    await drainWaitTasks();
    assert.ok(relayMessages.some((r) => String(r.body || "").includes("زمان انتشار")));
    assert.ok(sentMessages.some((m) => String(m.text || "").includes("پیامت برای تیم کاسپیر ثبت شد")));

    await sendCmd("/stop");
    assert.ok(
      sentMessages.some((m) => m.reply_markup?.inline_keyboard?.flat()?.some((btn) => btn.callback_data === "casper_stop_confirm"))
    );
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("High-concurrency pollLoop (25 parallel users), distributed poll lease, L1 channel cache, and zero ch_ok KV writes", async () => {
  const {
    env,
    waitlist,
    kv,
    channelMembers,
    pendingUpdates,
    sentMessages,
    getChatMemberCalls,
    kvWriteKeys,
    rpcCalls,
    trackCtx,
    drainWaitTasks,
    mockFetch,
  } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    for (let i = 1; i <= 25; i++) {
      const uid = String(900000 + i);
      channelMembers.add(uid);
      waitlist.set(uid, {
        telegram_user_id: uid,
        first_name: `کاربر_${i}`,
        status: "verified",
        policy_version: "2026-11",
        policy_accepted_at: "2026-11-26T10:00:00Z",
        policy_signature: `امضا_${i}`,
        screening_stage: "not_started",
        screening_invited: false,
        session_version: 1,
        created_at: "2026-11-26T10:00:00Z",
      });
      pendingUpdates.push({
        update_id: 5000 + i,
        message: {
          chat: { id: Number(uid), type: "private" },
          from: { id: Number(uid), first_name: `کاربر_${i}` },
          text: "/help",
        },
      });
    }

    const pollRes = await bot.fetch(
      new Request("https://bot.casper.test/api/poll-now", {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET },
      }),
      env,
      trackCtx
    );
    assert.equal(pollRes.status, 200);
    const pollJson = await pollRes.json();
    assert.equal(pollJson.processed, 25);
    assert.equal(sentMessages.length, 25);
    const lease = JSON.parse(kv.get("tg_poll_lease") || "{}");
    assert.equal(lease.exp, 0);

    // L1 memory cache for checkChannelMembership avoids DB writes to ch_ok:* and deduplicates repeated checks
    const initB64 = Buffer.from(
      buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 900001, first_name: "کاربر_1" }),
      "utf8"
    ).toString("base64url");
    for (let r = 0; r < 3; r++) {
      const meRes = await bot.fetch(
        new Request("https://bot.casper.test/api/me", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Tg-InitData-B64": initB64 },
          body: JSON.stringify({}),
        }),
        env,
        trackCtx
      );
      assert.equal(meRes.status, 200);
    }
    const callsForUser = getChatMemberCalls.filter((id) => id === "900001").length;
    assert.equal(callsForUser, 1, "Expected L1 cache to prevent redundant getChatMember calls");
    assert.equal(
      kvWriteKeys.filter((k) => k.startsWith("ch_ok:")).length,
      0,
      "Expected ZERO ch_ok:* writes to casper_kv"
    );
    assert.ok(rpcCalls.some((c) => c.fnName === "casper_member_snapshot"));
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("Priority outbox claiming (casper_claim_outbox RPC), 429 Retry-After circuit pause, and SQL RPC admin fast paths + res.row", async () => {
  const {
    env,
    waitlist,
    outbox,
    sentMessages,
    rpcCalls,
    broadcastTargets,
    setRateLimitNextSends,
    trackCtx,
    drainWaitTasks,
    mockFetch,
  } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    waitlist.set("444555666", {
      telegram_user_id: "444555666",
      first_name: "نازنین",
      username: "nazanin_k",
      status: "verified",
      screening_stage: "not_started",
      screening_invited: false,
      policy_version: "2026-11",
      policy_accepted_at: "2026-11-26T09:00:00Z",
      policy_signature: "نازنین",
      session_version: 1,
      created_at: "2026-11-26T09:00:00Z",
    });

    const nowIso = new Date().toISOString();
    outbox.push(
      { id: 101, target_chat_id: "444555666", kind: "bulk", priority: 3, payload: { text: "بسته عادی" }, status: "pending", attempts: 0, max_attempts: 5, next_retry_at: nowIso },
      { id: 102, target_chat_id: "444555666", kind: "dm", priority: 1, payload: { text: "پیام فوری اولویت یک" }, status: "pending", attempts: 0, max_attempts: 5, next_retry_at: nowIso }
    );

    const adminInit = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 123456719, first_name: "آرش" });
    const adminAuth = await admin.fetch(
      new Request("https://admin.casper.test/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Caspier-Admin": "1" },
        body: JSON.stringify({ initData: adminInit }),
      }),
      env,
      trackCtx
    );
    const { session_token: adminBearer } = await adminAuth.json();

    // Flush via Admin Outbox endpoint (claims ordered by priority ASC via casper_claim_outbox)
    const flushRes = await admin.fetch(
      new Request("https://admin.casper.test/api/outbox/flush", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ retry_failed: true }),
      }),
      env,
      trackCtx
    );
    assert.equal(flushRes.status, 200);
    assert.ok(rpcCalls.some((c) => c.fnName === "casper_claim_outbox"));
    assert.equal(sentMessages[0].text, "پیام فوری اولویت یک");
    assert.equal(sentMessages[1].text, "بسته عادی");

    // Simulate Telegram 429 Retry-After on next outbox flush
    outbox.push({
      id: 103,
      target_chat_id: "444555666",
      kind: "dm",
      priority: 1,
      payload: { text: "تست محدودیت ریت" },
      status: "pending",
      attempts: 0,
      max_attempts: 5,
      next_retry_at: nowIso,
    });
    setRateLimitNextSends(1, 3);
    const pausedFlush = await admin.fetch(
      new Request("https://admin.casper.test/api/outbox/flush", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      env,
      trackCtx
    );
    assert.equal(pausedFlush.status, 200);
    const item103 = outbox.find((o) => o.id === 103);
    assert.equal(item103.status, "pending", "429 must return item to pending cleanly");
    assert.ok(String(item103.last_error || "").includes("429"), "Expected 429 retry metadata");

    // Admin RPCs: stats, curation + optimistic row return, broadcast enqueue & summary
    const statsRes = await admin.fetch(
      new Request("https://admin.casper.test/api/stats", {
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1" },
      }),
      env,
      trackCtx
    );
    assert.equal(statsRes.status, 200);
    assert.ok(rpcCalls.some((c) => c.fnName === "casper_admin_stats"));

    const curRes = await admin.fetch(
      new Request("https://admin.casper.test/api/curation?stage=verified_waiting", {
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1" },
      }),
      env,
      trackCtx
    );
    assert.equal(curRes.status, 200);
    assert.ok(rpcCalls.some((c) => c.fnName === "casper_curation_summary"));

    const decRes = await admin.fetch(
      new Request("https://admin.casper.test/api/curation/444555666/decide", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ action: "invite_screening", note: "تبریک" }),
      }),
      env,
      trackCtx
    );
    assert.equal(decRes.status, 200);
    const decJson = await decRes.json();
    assert.equal(decJson.row?.telegram_user_id, "444555666");
    assert.equal(decJson.row?.screening_invited, true);

    const bcCreate = await admin.fetch(
      new Request("https://admin.casper.test/api/broadcasts", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ body: "سلام {name}", statuses: ["verified"] }),
      }),
      env,
      trackCtx
    );
    assert.equal(bcCreate.status, 200);
    const { id: bcId } = await bcCreate.json();

    const bcStart = await admin.fetch(
      new Request(`https://admin.casper.test/api/broadcasts/${bcId}/start`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ skip_test: true }),
      }),
      env,
      trackCtx
    );
    assert.equal(bcStart.status, 200);
    assert.ok(rpcCalls.some((c) => c.fnName === "casper_enqueue_broadcast_targets"));
    assert.ok(broadcastTargets.length >= 2);

    const bcList = await admin.fetch(
      new Request("https://admin.casper.test/api/broadcasts", {
        headers: { Authorization: `Bearer ${adminBearer}`, "X-Caspier-Admin": "1" },
      }),
      env,
      trackCtx
    );
    assert.equal(bcList.status, 200);
    assert.ok(rpcCalls.some((c) => c.fnName === "casper_broadcasts_summary"));
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

test("Native App Bridge (/api/app/bridge) isolates waitlisted users (403) and issues signed bridge ticket for unlocked members", async () => {
  const { env, waitlist, channelMembers, trackCtx, drainWaitTasks, mockFetch } = makeMockBackend();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    // set on env itself: under CASPER_TEST_EDGE=1 the request runs in the emulated Durable Object, which holds the original env
    env.PLATFORM_URL = "https://caspier-app.mahdi-hoseinpor1020.workers.dev";
    const bridgeEnv = env;
    channelMembers.add("811223344");
    waitlist.set("811223344", {
      telegram_user_id: "811223344",
      first_name: "کیان",
      status: "verified",
      policy_version: "2026-11",
      policy_accepted_at: new Date().toISOString(),
      policy_signature: "کیان محمدی",
      screening_stage: "under_review",
      app_access_granted: false,
      session_version: 1,
      created_at: new Date().toISOString(),
    });
    const initWaiting = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 811223344, first_name: "کیان" });

    // Waitlisted user MUST NOT obtain a bridge ticket or platform_url
    const blocked = await bot.fetch(
      new Request("https://bot.casper.test/api/app/bridge", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tg-InitData": initWaiting },
        body: JSON.stringify({}),
      }),
      bridgeEnv,
      trackCtx
    );
    assert.equal(blocked.status, 403);
    const blockedJson = await blocked.json();
    assert.equal(blockedJson.ticket, undefined);
    assert.equal(blockedJson.platform_url, undefined);

    // An unlocked member gets a ticket. (A second account: the edge runtime caches user rows, and the real admit path
    // invalidates that cache through dbPatchUser — mutating the fake table under the same id would read a stale row.)
    channelMembers.add("811223355");
    waitlist.set("811223355", { ...waitlist.get("811223344"), telegram_user_id: "811223355", first_name: "نیلا", policy_signature: "نیلا محمدی", screening_stage: "admitted", app_access_granted: true });
    const initAllowed = buildTelegramInitData(env.TELEGRAM_BOT_TOKEN, { id: 811223355, first_name: "نیلا" });
    const allowed = await bot.fetch(
      new Request("https://bot.casper.test/api/app/bridge", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Tg-InitData": initAllowed },
        body: JSON.stringify({}),
      }),
      bridgeEnv,
      trackCtx
    );
    assert.equal(allowed.status, 200);
    const okJson = await allowed.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.platform_url, "https://caspier-app.mahdi-hoseinpor1020.workers.dev");
    assert.ok(typeof okJson.ticket === "string" && okJson.ticket.split(".").length === 2);
    assert.equal(okJson.expires_in, 90);
  } finally {
    await drainWaitTasks();
    globalThis.fetch = prevFetch;
  }
});

