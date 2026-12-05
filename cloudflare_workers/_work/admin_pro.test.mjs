// Admin Pro: server-side roles for every endpoint, CSRF on writes, validation, audit, graceful degradation before
// RUN_THIS_ADMIN_IN_SUPABASE.sql, and the bot-side overrides reader. Supabase is an in-memory fake (a tiny PostgREST);
// nothing leaves the process.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const admin = (await import(pathToFileURL(path.join(__dirname, "..", "3_admin_worker", "admin.js")).href)).default;

import { OWNER, ADMIN, SUPPORT, STRANGER, USER } from "./admin_pro_fake.mjs";
const SECRET = "s".repeat(40);
const env = { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_mock", ADMIN_SESSION_SECRET: SECRET, ADMIN_TELEGRAM_IDS: `${OWNER},${ADMIN}`, TELEGRAM_BOT_TOKEN: "1:x" };

import { DB, reset, installFake } from "./admin_pro_fake.mjs";
installFake();

// ------------------------------------------------------------------ helpers
const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const tok = (payload) => { const body = b64u(JSON.stringify(payload)); return body + "." + b64u(crypto.createHmac("sha256", SECRET).update(body).digest()); };
const sess = (u) => tok({ k: "admin_sess", u, e: Math.floor(Date.now() / 1000) + 3600 });
let ipN = 0;
const call = (who, p, { method = "GET", body, csrf = true, origin } = {}) =>
  admin.fetch(new Request("https://admin.caspier.test" + p, {
    method,
    headers: { Authorization: "Bearer " + sess(who), "content-type": "application/json", "CF-Connecting-IP": `10.0.${(ipN >> 8) & 255}.${ipN++ & 255}`, ...(csrf ? { "X-Caspier-Admin": "1" } : {}), ...(origin ? { Origin: origin } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), env, { waitUntil() {} });
const kv = (k) => { const r = DB.casper_kv.find((x) => x.key === k); return r ? JSON.parse(r.value) : null; };
const audits = () => DB.casper_audit_log.map((a) => a.action);

// Every pro endpoint with a valid body: [method, path, body, minimum role]
const QID = "11111111-1111-1111-1111-111111111111";
const ROUTES = [
  ["GET", "/api/pro/me", undefined, "support"],
  ["GET", "/api/pro/dashboard", undefined, "support"],
  ["GET", "/api/pro/users?q=sara", undefined, "support"],
  ["GET", `/api/pro/users/${USER}`, undefined, "support"],
  ["GET", `/api/pro/users/${USER}/export`, undefined, "admin"],
  ["POST", `/api/pro/users/${USER}/access`, { grant: true }, "admin"],
  ["POST", `/api/pro/users/${USER}/premium`, { action: "extend", days: 7 }, "admin"],
  ["POST", `/api/pro/users/${USER}/quota-reset`, {}, "admin"],
  ["POST", `/api/pro/users/${USER}/limits`, { chat: 50 }, "admin"],
  ["POST", `/api/pro/users/${USER}/logout`, {}, "admin"],
  ["POST", `/api/pro/users/${USER}/message`, { text: "سلام" }, "support"],
  ["GET", "/api/pro/usage?days=7", undefined, "support"],
  ["GET", "/api/pro/flags", undefined, "support"],
  ["POST", "/api/pro/flags", { set: { AI_USER_DAILY: 30 } }, "owner"],
  ["GET", "/api/pro/content/questions", undefined, "support"],
  ["POST", `/api/pro/content/questions/${QID}`, { hidden: true }, "admin"],
  ["GET", "/api/pro/content/reports", undefined, "support"],
  ["GET", "/api/pro/content/coverage", undefined, "support"],
  ["GET", "/api/pro/feedback", undefined, "support"],
  ["POST", "/api/pro/feedback/1", { action: "done" }, "support"],
  ["GET", "/api/pro/payments", undefined, "admin"],
  ["POST", "/api/pro/payments/charge_abc123/refund", { confirm: true }, "owner"],
  ["GET", "/api/pro/broadcasts", undefined, "support"],
  ["GET", `/api/pro/broadcasts/segment-count?seg=${encodeURIComponent('{"kind":"access"}')}`, undefined, "admin"],
  ["GET", "/api/pro/system", undefined, "support"],
  ["GET", "/api/pro/audit", undefined, "support"],
  ["GET", "/api/pro/roles", undefined, "owner"],
  ["POST", "/api/pro/roles", { id: "700050", role: "support" }, "owner"],
  ["POST", `/api/pro/roles/${SUPPORT}/link`, {}, "owner"],
  ["POST", `/api/pro/users/${USER}/ban`, { ban: true, reason: "spam spam" }, "admin"],
  ["POST", `/api/pro/users/${USER}/delete`, { confirm_id: USER, confirm: "حذف" }, "owner"],
];
const LEVEL = { support: 1, admin: 2, owner: 3 };
const WHO = { support: SUPPORT, admin: ADMIN, owner: OWNER };

test("R1 every pro endpoint: allowed for its role and above, 403 below it, and never a server error", async () => {
  for (const [method, p, body, need] of ROUTES) {
    for (const role of ["support", "admin", "owner"]) {
      reset();
      const r = await call(WHO[role], p, { method, body });
      if (LEVEL[role] >= LEVEL[need]) assert.ok(r.status < 400, `${role} ${method} ${p} → ${r.status} ${await r.clone().text()}`);
      else {
        assert.equal(r.status, 403, `${role} must be refused ${method} ${p} (got ${r.status})`);
        assert.equal((await r.json()).forbidden, true);
      }
    }
  }
});

test("R2 a stranger, a revoked member and a forged token get 401; an unknown pro path is 404", async () => {
  reset();
  assert.equal((await call(STRANGER, "/api/pro/me")).status, 401);
  DB.casper_kv[0].value = JSON.stringify({ [SUPPORT]: { role: "revoked" }, [ADMIN]: { role: "revoked" } });
  await new Promise((r) => setTimeout(r, 0));
  // role cache: force a reload by waiting is not possible here, so the owner refreshes it through the roles endpoint
  await call(OWNER, "/api/pro/roles");
  assert.equal((await call(SUPPORT, "/api/pro/me")).status, 401, "revoked support");
  assert.equal((await call(ADMIN, "/api/pro/me")).status, 401, "env admin revoked by the owner");
  const forged = sess(OWNER).split(".")[0] + ".AAAA";
  const r = await admin.fetch(new Request("https://admin.caspier.test/api/pro/me", { headers: { Authorization: "Bearer " + forged } }), env, { waitUntil() {} });
  assert.equal(r.status, 401);
  reset();
  await call(OWNER, "/api/pro/roles");
  assert.equal((await call(OWNER, "/api/pro/nope")).status, 404);
});

test("R3 classic routes are checked too: support cannot write, export, reveal phones or erase", async () => {
  reset();
  await call(OWNER, "/api/pro/roles");
  assert.equal((await call(SUPPORT, "/api/settings", { method: "POST", body: {} })).status, 403);
  assert.equal((await call(SUPPORT, "/api/export")).status, 403);
  assert.equal((await call(SUPPORT, `/api/users/${USER}/reveal`, { method: "POST", body: {} })).status, 403);
  assert.equal((await call(ADMIN, `/api/users/${USER}/erase`, { method: "POST", body: {} })).status, 403, "erase is owner-only");
  assert.equal((await call(SUPPORT, "/api/audit")).status, 200, "reading is fine");
});

test("C1 CSRF: every write needs the X-Caspier-Admin header and a same-origin (or no) Origin", async () => {
  reset();
  for (const [method, p, body] of ROUTES.filter((r) => r[0] === "POST")) {
    assert.equal((await call(OWNER, p, { method, body, csrf: false })).status, 403, `${p} without header`);
  }
  assert.equal((await call(OWNER, "/api/pro/flags", { method: "POST", body: { set: { AI_USER_DAILY: 3 } }, origin: "https://evil.example" })).status, 403);
});

test("V1 validation: bad input is refused with 400/409 and changes nothing", async () => {
  reset();
  const bad = [
    [`/api/pro/users/${USER}/premium`, { action: "extend", days: 0 }, 400],
    [`/api/pro/users/${USER}/premium`, { action: "extend", days: 400 }, 400],
    [`/api/pro/users/${USER}/premium`, { action: "steal", days: 3 }, 400],
    [`/api/pro/users/${USER}/access`, { grant: "yes" }, 400],
    [`/api/pro/users/${USER}/limits`, { chat: -1 }, 400],
    [`/api/pro/users/${USER}/limits`, { voice: 9999 }, 400],
    [`/api/pro/users/${USER}/ban`, { ban: true, reason: "" }, 400],
    [`/api/pro/users/${ADMIN}/ban`, { ban: true, reason: "nope nope" }, 409],
    [`/api/pro/users/${USER}/delete`, { confirm_id: "1", confirm: "حذف" }, 400],
    [`/api/pro/users/${USER}/delete`, { confirm_id: USER, confirm: "delete" }, 400],
    ["/api/pro/users/999999/access", { grant: true }, 404],
    ["/api/pro/flags", { set: { SUPABASE_SECRET_KEY: "x" } }, 400],
    ["/api/pro/flags", { set: { AI_USER_DAILY: 999999 } }, 400],
    ["/api/pro/flags", { set: { COACH_ENABLED: "maybe" } }, 400],
    ["/api/pro/flags", {}, 400],
    [`/api/pro/content/questions/${QID}`, { options: ["a", "b", "c"] }, 400],
    [`/api/pro/content/questions/${QID}`, { correct_index: 7 }, 400],
    [`/api/pro/content/questions/${QID}`, { stem: "short" }, 400],
    [`/api/pro/content/reports/${QID}`, { action: "burn" }, 400],
    ["/api/pro/feedback/1", { action: "explode" }, 400],
    ["/api/pro/payments/charge_abc123/refund", {}, 400],
    ["/api/pro/roles", { id: OWNER, role: "support" }, 409],
    ["/api/pro/roles", { id: "abc", role: "support" }, 400],
    ["/api/pro/roles", { id: "700060", role: "god" }, 400],
    ["/api/pro/broadcasts", { body: "x", segment: { kind: "martians" } }, 400],
    ["/api/pro/broadcasts", { body: "x", segment: { kind: "inactive", days: 0 } }, 400],
    ["/api/pro/broadcasts", { body: "x", segment: { kind: "all" }, scheduled_at: "2001-01-01T00:00:00Z" }, 400],
  ];
  for (const [p, body, code] of bad) {
    const r = await call(OWNER, p, { method: "POST", body });
    assert.equal(r.status, code, `${p} ${JSON.stringify(body)} → ${r.status}`);
  }
  assert.equal(kv("admin_overrides"), null, "no flag was stored");
  assert.equal(DB.casper_premium.length, 0);
  assert.equal(audits().length, 0, "refused actions are not audited");
  for (const q of ["/api/pro/users?page=-1", "/api/pro/users?filter=all'", "/api/pro/usage?days=99", "/api/pro/content/questions?subject=DROP", "/api/pro/audit?from=yesterday", "/api/pro/audit?action=a;b"]) {
    assert.equal((await call(OWNER, q)).status, 400, q);
  }
});

test("A1 successful writes do their job and are audited with the actor's role", async () => {
  reset();
  await call(OWNER, "/api/pro/roles");
  let r = await call(ADMIN, `/api/pro/users/${USER}/premium`, { method: "POST", body: { action: "grant", days: 30 } });
  assert.equal(r.status, 200);
  assert.ok(Date.parse(DB.casper_premium[0].premium_until) > Date.now() + 29 * 86400_000);
  r = await call(ADMIN, `/api/pro/users/${USER}/limits`, { method: "POST", body: { chat: 5, voice: 2 } });
  assert.deepEqual({ chat: kv("ulim_map")[USER].chat, voice: kv("ulim_map")[USER].voice }, { chat: 5, voice: 2 });
  r = await call(OWNER, "/api/pro/flags", { method: "POST", body: { set: { AI_USER_DAILY: 33, COACH_ENABLED: "admins" } } });
  assert.deepEqual(kv("admin_overrides"), { AI_USER_DAILY: "33", COACH_ENABLED: "admins" });
  r = await call(ADMIN, `/api/pro/users/${USER}/ban`, { method: "POST", body: { ban: true, reason: "spam links" } });
  assert.equal(r.status, 200);
  assert.equal(kv("ban_list")[USER].reason, "spam links");
  assert.equal(DB.casper_members[0].app_access_granted, false);
  r = await call(ADMIN, `/api/pro/users/${USER}/ban`, { method: "POST", body: { ban: false } });
  assert.equal(kv("ban_list")[USER], undefined);
  assert.equal(DB.casper_members[0].app_access_granted, true, "access restored on unban");
  const list = audits();
  for (const a of ["user_premium", "user_limits", "flags_set", "user_ban"]) assert.ok(list.includes(a), a);
  const ban = DB.casper_audit_log.find((a) => a.action === "user_ban");
  assert.equal(ban.target_id, USER);
  assert.equal(ban.details.role, "admin");
});

test("D1 before any optional SQL / table the dashboard, user page, usage and system still answer 200", async () => {
  reset();
  delete DB.rate_counters;
  delete DB.learn_questions;
  for (const p of ["/api/pro/dashboard", `/api/pro/users/${USER}`, "/api/pro/usage", "/api/pro/system", "/api/pro/content/questions", "/api/pro/content/coverage"]) {
    const r = await call(OWNER, p);
    assert.equal(r.status, 200, p);
  }
  const d = await (await call(OWNER, "/api/pro/dashboard")).json();
  assert.ok(d.missing.includes("admin_sql"));
  assert.equal(d.kpi.users_total, 2);
  assert.equal(d.kpi.stars_total, 50);
  const s = await (await call(OWNER, "/api/pro/system")).json();
  assert.equal(s.webhook.host, "bot.example", "only the host of the webhook URL is shown (its path may carry a secret)");
  assert.ok(!JSON.stringify(s).includes("secretpath"));
});

test("P1 user data never shows the full phone number; the panel page is RTL and needs no third-party fonts", async () => {
  reset();
  const d = await (await call(OWNER, `/api/pro/users/${USER}`)).json();
  assert.ok(!JSON.stringify(d).includes("1234567"));
  const page = await admin.fetch(new Request("https://admin.caspier.test/"), env, { waitUntil() {} });
  const html = await page.text();
  assert.match(html, /<html lang="fa" dir="rtl">/);
  assert.ok(html.includes("/api/pro/dashboard"));
  assert.ok(!/fonts\.googleapis/.test(html));
  const classic = await admin.fetch(new Request("https://admin.caspier.test/classic"), env, { waitUntil() {} });
  assert.ok((await classic.text()).includes("/api/curation"));
});

test("O1 bot side: overrides, per-user limits and bans are read from casper_kv with a fallback to env", async () => {
  const src = fs.readFileSync(path.join(__dirname, "admin_overrides.js"), "utf8");
  const store = { admin_overrides: JSON.stringify({ AI_USER_DAILY: "7", SUPABASE_SECRET_KEY: "leak" }), ulim_map: JSON.stringify({ 42: { chat: 3, voice: 9999 } }), ban_list: JSON.stringify({ 42: { reason: "x" }, 7: { reason: "y" } }) };
  let reads = 0;
  const ctx = { kvGetMany: async () => { reads++; return store; }, isAdminUser: (e, id) => id === "7", Date, Map, JSON, Number, String, Object, Set };
  vm.createContext(ctx);
  vm.runInContext(src + "\nthis.api = { aovRefresh, ovGet, aovUserLimit, aovBanned, aovBanNoticeDue };", ctx);
  const { aovRefresh, ovGet, aovUserLimit, aovBanned, aovBanNoticeDue } = ctx.api;
  const e = { SUPABASE_URL: "x", AI_USER_DAILY: "20", AI_VOICE_DAILY: "15", SUPABASE_SECRET_KEY: "real" };
  assert.equal(ovGet(e, "AI_USER_DAILY"), "20", "before the first read: env");
  await aovRefresh(e);
  await aovRefresh(e);
  assert.equal(reads, 1, "cached");
  assert.equal(ovGet(e, "AI_USER_DAILY"), "7");
  assert.equal(ovGet(e, "AI_VOICE_DAILY"), "15");
  assert.equal(ovGet(e, "SUPABASE_SECRET_KEY"), "real", "a non-whitelisted key is never overridden");
  assert.equal(aovUserLimit(42, "chat"), 3);
  assert.equal(aovUserLimit(42, "voice"), null, "out-of-range value ignored");
  assert.equal(aovBanned(e, 42), true);
  assert.equal(aovBanned(e, 7), false, "admins are never banned");
  assert.equal(aovBanNoticeDue(42), true);
  assert.equal(aovBanNoticeDue(42), false, "one notice per 10 minutes");
});
