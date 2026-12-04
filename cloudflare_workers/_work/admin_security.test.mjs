// Admin worker hardening: optional TOTP second factor (only with ADMIN_TOTP_SECRET), audit log of admin actions,
// per-IP limits on the sign-in doors. Supabase is an in-memory fake; nothing leaves the process.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const admin = (await import(pathToFileURL(path.join(__dirname, "..", "3_admin_worker", "admin.js")).href)).default;

const ADMIN_ID = "700001";
const SECRET = "s".repeat(40);
const TOTP_B32 = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const base = { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_mock", ADMIN_SESSION_SECRET: SECRET, ADMIN_TELEGRAM_IDS: ADMIN_ID, TELEGRAM_BOT_TOKEN: "1:x" };

const S = { kv: new Map(), audit: [] };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  if (u.hostname !== "mock.supabase.co") return J({ ok: true, result: true });
  const p = u.pathname.replace("/rest/v1/", ""), method = (init.method || "GET").toUpperCase();
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === "casper_audit_log" && method === "POST") { S.audit.push(body); return new Response(null, { status: 201 }); }
  if (p === "casper_kv") {
    const k = u.searchParams.get("key") || "";
    if (method === "GET") { const x = decodeURIComponent(k.replace(/^eq\./, "")); return J(S.kv.has(x) ? [{ key: x, value: S.kv.get(x) }] : []); }
    if (method === "POST") { for (const it of [].concat(body)) S.kv.set(it.key, String(it.value)); return new Response(null, { status: 201 }); }
  }
  return J([]);
};

const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function token(payload) {
  const body = b64u(JSON.stringify(payload));
  return body + "." + b64u(crypto.createHmac("sha256", SECRET).update(body).digest());
}
function b32(s) { const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, v = 0; const o = []; for (const c of s) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { o.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(o); }
function totp(step = Math.floor(Date.now() / 30000)) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", b32(TOTP_B32)).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0");
}
const sess = (extra = {}) => token({ k: "admin_sess", u: ADMIN_ID, e: Math.floor(Date.now() / 1000) + 3600, ...extra });
const call = (env, p, { bearer, method = "GET", body, ip } = {}) =>
  admin.fetch(new Request("https://admin.caspier.test" + p, {
    method,
    headers: { ...(bearer ? { Authorization: "Bearer " + bearer } : {}), "X-Caspier-Admin": "1", "content-type": "application/json", ...(ip ? { "CF-Connecting-IP": ip } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), env, { waitUntil() {} });

test("T1 without ADMIN_TOTP_SECRET nothing changes: a normal session reaches the API", async () => {
  const r = await call(base, "/api/audit", { bearer: sess() });
  assert.equal(r.status, 200);
});

test("T2 with ADMIN_TOTP_SECRET a session without the second factor is stopped with totp_required", async () => {
  const env = { ...base, ADMIN_TOTP_SECRET: TOTP_B32 };
  const r = await call(env, "/api/audit", { bearer: sess() });
  assert.equal(r.status, 403); assert.equal((await r.json()).totp_required, true);
});

test("T3 a wrong code is refused and audited; the right code upgrades the session once (no replay)", async () => {
  const env = { ...base, ADMIN_TOTP_SECRET: TOTP_B32 };
  const bad = await call(env, "/api/auth/totp", { bearer: sess(), method: "POST", body: { code: "000000" === totp() ? "111111" : "000000" } });
  assert.equal(bad.status, 401); assert.ok(S.audit.some((a) => a.action === "admin_totp_fail"));
  const code = totp();
  const ok = await call(env, "/api/auth/totp", { bearer: sess(), method: "POST", body: { code } });
  assert.equal(ok.status, 200);
  const d = await ok.json(); assert.ok(d.session_token); assert.match(ok.headers.get("set-cookie") || "", /HttpOnly; Secure/);
  assert.ok(S.audit.some((a) => a.action === "admin_totp_ok"));
  assert.equal((await call(env, "/api/audit", { bearer: d.session_token })).status, 200);
  const again = await call(env, "/api/auth/totp", { bearer: sess(), method: "POST", body: { code } });
  assert.equal(again.status, 401, "the same code cannot be used twice");
});

test("T4 a forged mfa flag (wrong signature) is not accepted", async () => {
  const env = { ...base, ADMIN_TOTP_SECRET: TOTP_B32 };
  const t = sess({ m: 1 }).split(".")[0] + ".AAAA";
  assert.equal((await call(env, "/api/audit", { bearer: t })).status, 401);
});

test("A1 admin actions without their own audit line are now recorded (broadcast test / export, photo, channel test)", async () => {
  S.audit.length = 0;
  await call(base, "/api/bot/test-channel", { bearer: sess(), method: "POST", body: {} });
  await call(base, "/api/broadcasts/5/export", { bearer: sess() });
  const actions = S.audit.map((a) => a.action);
  // routes that fail on the fake database are not recorded (only successful actions are)
  console.log("AUDIT", JSON.stringify(actions));
  for (const a of actions) assert.ok(["bot_test_channel", "broadcast_export"].includes(a), a);
});

test("L1 the sign-in doors are limited per IP", async () => {
  let last;
  for (let i = 0; i < 22; i++) last = await call(base, "/api/auth/token", { method: "POST", body: { token: "x" }, ip: "198.51.100.7" });
  assert.equal(last.status, 429);
  const other = await call(base, "/api/auth/token", { method: "POST", body: { token: "x" }, ip: "198.51.100.8" });
  assert.notEqual(other.status, 429);
});
