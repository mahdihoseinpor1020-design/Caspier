// Bot ⇄ platform sync (bot side): premium cache cleared on payment, platform account id with a TTL + invalidation, the admin's
// ai_user_daily, and AI daily counters on the Tehran calendar day with the SAME keys the platform builds.
// Run: node --test cloudflare_workers/_work/sync.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const platform = await import(pathToFileURL(path.join(__dirname, "..", "..", "platform", "caspier-server", "worker", "worker.mjs")).href);

const UID = "4343";
const PUID = "11111111-2222-4333-8444-666666666666";
const realNow = Date.now;
let offset = 0;
const setClock = (ms) => {
  offset = ms - realNow();
};
Date.now = () => realNow() + offset;
test.after(() => {
  Date.now = realNow;
});

async function world({ settings = {}, premium = false } = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { GEMINI_API_KEY: "k".repeat(30) } });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  const S = { premium, settings, rate: new Map(), windows: new Map(), lookups: 0, statusReads: 0 };
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => {
      S.lookups++;
      return J(P(b).tg_id === UID ? { linked: true, user_id: PUID, status: "approved" } : { linked: false });
    },
    caspier_platform_link: (b, J) => J({ ok: true, user_id: PUID, status: "approved", access: true }),
    learn_state_get: (b, J) => J({ version: 0, data: {} }),
    learn_recent_attempts: (b, J) => J([]),
    caspier_premium_status: (b, J) => {
      S.statusReads++;
      return J({ active: S.premium });
    },
    caspier_premium_apply_payment: (b, J) => {
      S.premium = true;
      return J({ ok: true, duplicate: false, premium_until: new Date(Date.now() + 30 * 864e5).toISOString() });
    },
    settings_all: (b, J) => J(S.settings),
    rate_hit: (b, J) => {
      const p = P(b);
      const n = (S.rate.get(p.key) || 0) + 1;
      S.rate.set(p.key, n);
      S.windows.set(p.key, p.window_seconds);
      return J({ allowed: n <= p.limit, count: n, limit: p.limit });
    },
  });
  const gem = [];
  w.setGemini((body, J) => {
    gem.push(body);
    return J({ candidates: [{ content: { parts: [{ text: "پاسخ کوتاه." }] } }] });
  });
  return { w, S, gem };
}
let seq = 1;
const msg = (text, extra = {}) => ({
  update_id: 900000 + seq++,
  message: { message_id: seq, chat: { id: Number(UID), type: "private" }, from: { id: Number(UID), first_name: "T" }, date: 1, text, ...extra },
});
const paid = (charge) =>
  msg(undefined, {
    successful_payment: { currency: "XTR", total_amount: 50, invoice_payload: `cpm1:${UID}:30:50:abcDEF123`, telegram_payment_charge_id: charge, provider_payment_charge_id: "" },
  });
async function send(w, u) {
  const r = await w.webhook(u);
  assert.equal(r.status, 200);
  await w.settle();
}
const lastText = (w) => w.T.calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").at(-1)?.body?.text || "";
const ask = (w, i) => send(w, msg(`سؤال درسی شماره ${i} درباره‌ی فتوسنتز چیست`));

test("Z1 AI daily counters: Tehran calendar day in the key, one huge bucket — identical to the platform's keys", async () => {
  setClock(Date.UTC(2026, 11, 3, 20, 20)); // 23:50 Tehran
  const { w, S, gem } = await world({ settings: { ai_user_daily: 1 } });
  await ask(w, 1);
  assert.equal(gem.length, 1);
  const k = platform.tehranDayWindow(`ai:u:${PUID}`, 86400, Date.now());
  assert.equal(S.rate.get(k.key), 1, `bot key == platform key (${k.key})`);
  assert.equal(S.windows.get(k.key), platform.TEHRAN_DAY_WIN);
  assert.equal(S.rate.get(platform.tehranDayWindow("ai:all", 86400, Date.now()).key), 1);
  await ask(w, 2);
  assert.equal(gem.length, 1, "admin allowance 1 → second question refused");
  assert.match(lastText(w), /سهمیهٔ امروزت تمام شد/);
  setClock(Date.UTC(2026, 11, 3, 20, 40)); // 00:10 Tehran next day (still Dec 3 in UTC)
  await ask(w, 3);
  assert.equal(gem.length, 2, "new Tehran day → fresh allowance");
  assert.equal(S.rate.get(`ai:u:${PUID}:d2026-12-04`), 1);
  setClock(Date.UTC(2026, 11, 4, 0, 10)); // 03:40 Tehran: UTC midnight passed, same Tehran day
  await ask(w, 4);
  assert.equal(gem.length, 2, "UTC midnight does not reset the allowance");
  setClock(realNow());
});

test("Z2 the admin's ai_user_daily is the free allowance (0 = no AI today); env AI_USER_DAILY only without it", async () => {
  const a = await world({ settings: { ai_user_daily: 2 } });
  for (const i of [1, 2, 3]) await ask(a.w, i);
  assert.equal(a.gem.length, 2);
  const z = await world({ settings: { ai_user_daily: 0 } });
  await ask(z.w, 1);
  assert.equal(z.gem.length, 0);
  assert.match(lastText(z.w), /سهمیهٔ امروزت تمام شد/);
});

test("Z3 successful_payment clears the premium cache: the premium allowance applies on the very next message", async () => {
  const { w, S, gem } = await world({ settings: { ai_user_daily: 1 } });
  await ask(w, 1);
  await ask(w, 2);
  assert.equal(gem.length, 1, "free allowance used up (premium=false is cached)");
  const reads = S.statusReads;
  await send(w, paid("sync_charge_1"));
  assert.match(lastText(w), /پرمیوم کاسپیر فعال شد/);
  await ask(w, 3);
  assert.equal(gem.length, 2, "premium seen at once (cache cleared, status re-read)");
  assert.ok(S.statusReads > reads);
});

test("Z4 a payment made on the platform while the bot holds a stale 'not premium': re-read within 60 s, never 10 min", async () => {
  const t0 = realNow();
  setClock(t0);
  const { w, S, gem } = await world({ settings: { ai_user_daily: 1 } });
  await ask(w, 1);
  await ask(w, 2);
  assert.equal(gem.length, 1);
  S.premium = true; // recorded elsewhere (cron retry / admin), the bot's actor never saw the payment update
  setClock(t0 + 61_000);
  await ask(w, 3);
  assert.equal(gem.length, 2, "inactive premium is cached for 60 s only");
  const reads = S.statusReads;
  setClock(t0 + 5 * 60_000);
  await ask(w, 4);
  assert.equal(S.statusReads, reads, "active premium stays cached (10 min)");
  setClock(realNow());
});

test("Z5 the cached platform account id expires after 30 min and is dropped on /start", async () => {
  const t0 = realNow();
  setClock(t0);
  const { w, S } = await world({ settings: { ai_user_daily: 50 } });
  await ask(w, 1);
  await ask(w, 2);
  assert.equal(S.lookups, 1, "cached between messages");
  setClock(t0 + 31 * 60_000);
  await ask(w, 3);
  assert.equal(S.lookups, 2, "TTL passed → looked up again");
  await send(w, msg("/start"));
  await ask(w, 4);
  assert.equal(S.lookups, 3, "/start dropped the cached id");
  setClock(realNow());
});
