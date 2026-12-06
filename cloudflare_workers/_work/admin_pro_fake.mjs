// In-memory fake of the Supabase REST API (a tiny PostgREST) + Telegram, shared by the admin panel tests.
export const OWNER = "700001", ADMIN = "700002", SUPPORT = "700003", STRANGER = "700009", USER = "123456";
// ------------------------------------------------------------------ fake PostgREST
export const DB = {};
export function reset() {
  for (const k of Object.keys(DB)) delete DB[k];
  Object.assign(DB, {
    casper_members: [
      { telegram_user_id: USER, first_name: "Sara", username: "sara", status: "verified", app_access_granted: true, phone_number: "+989121234567", session_version: 1, screening_stage: "admitted", policy_version: "1", screening_invited: true, created_at: new Date().toISOString() },
      { telegram_user_id: ADMIN, first_name: "Adm", status: "verified", app_access_granted: true, session_version: 1, screening_stage: "admitted", policy_version: "1", screening_invited: true, created_at: new Date().toISOString() },
    ],
    casper_kv: [{ key: "admin_roles", value: JSON.stringify({ [SUPPORT]: { role: "support" } }) }],
    casper_audit_log: [],
    casper_premium: [],
    casper_star_payments: [{ charge_id: "charge_abc123", tg_id: USER, amount: 50, currency: "XTR", days: 30, created_at: new Date().toISOString(), refunded_at: null }],
    casper_feedback: [{ id: 1, telegram_user_id: USER, text: "nice", created_at: new Date().toISOString() }],
    rate_counters: [{ key: `ai:bot:chat:${USER}:d2026-01-01`, bucket: 0, n: 3, updated_at: new Date().toISOString() }],
    learn_questions: [{ id: "11111111-1111-1111-1111-111111111111", subject: "biology", topic: "t", stem: "a long enough stem", options: ["a", "b", "c", "d"], correct_index: 0, explanation: "explanation here", status: "active", validated: true, created_at: new Date().toISOString() }],
    casper_relay_messages: [],
  });
}
const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", ...h } });
const unq = (v) => String(v).replace(/^"|"$/g, "");
function match(row, key, expr) {
  const v = row[key];
  const [op, ...rest] = expr.split(".");
  const arg = rest.join(".");
  if (op === "eq") return String(v) === unq(decodeURIComponent(arg));
  if (op === "in") return arg.replace(/^\(|\)$/g, "").split(",").map(unq).includes(String(v));
  if (op === "is") return arg === "null" ? v == null : arg === "true" ? v === true : v === false;
  if (op === "not") return !match(row, key, arg);
  if (op === "like" || op === "ilike") {
    const re = new RegExp("^" + decodeURIComponent(arg).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$", op === "ilike" ? "i" : "");
    return re.test(String(v ?? ""));
  }
  if (["gt", "gte", "lt", "lte"].includes(op)) {
    const a = String(v ?? ""), b = decodeURIComponent(arg);
    return op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : a <= b;
  }
  return true;
}
const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "or"]);
export function installFake() { globalThis.fetch = fakeFetch; }
export const fakeFetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" ? input : input.url);
  if (u.hostname === "api.telegram.org") {
    if (u.pathname.endsWith("/getWebhookInfo")) return J({ ok: true, result: { url: "https://bot.example/secretpath", pending_update_count: 2 } });
    return J({ ok: true, result: { message_id: 1 } });
  }
  if (u.hostname !== "mock.supabase.co") return J({ ok: false }, 503);
  const p = u.pathname.replace("/rest/v1/", "");
  const method = (init.method || "GET").toUpperCase();
  if (p.startsWith("rpc/")) return J({ code: "PGRST202", message: "Could not find the function" }, 404);
  const table = DB[p];
  if (!table) return J({ code: "PGRST205", message: "Could not find the table" }, 404);
  const filters = [...u.searchParams.entries()].filter(([k]) => !RESERVED.has(k));
  let rows = table.filter((r) => filters.every(([k, e]) => match(r, k, e)));
  const body = init.body ? JSON.parse(init.body) : null;
  if (method === "POST") {
    const key = u.searchParams.get("on_conflict");
    for (const it of [].concat(body)) {
      const ex = key ? table.find((r) => key.split(",").every((k) => String(r[k]) === String(it[k]))) : null;
      if (ex) Object.assign(ex, it);
      else table.push({ id: table.length + 1, created_at: new Date().toISOString(), ...it });
    }
    return J([].concat(body), 201);
  }
  if (method === "PATCH") {
    rows.forEach((r) => Object.assign(r, body));
    return J(rows);
  }
  if (method === "DELETE") {
    DB[p] = table.filter((r) => !rows.includes(r));
    return J(rows);
  }
  const off = Number(u.searchParams.get("offset") || 0), lim = Number(u.searchParams.get("limit") || 1000);
  const total = rows.length;
  rows = rows.slice(off, off + lim);
  return J(rows, 200, { "content-range": `0-${rows.length}/${total}` });
};

