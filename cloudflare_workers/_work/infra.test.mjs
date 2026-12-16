// Infrastructure & stability (infra.js + its wiring): watchdog dedup/recovery, quota guard, AI answer cache,
// Telegram 429 recovery, platform host fallback, usage meter, engineer-only /health, broadcast backoff.
// Run: node --test cloudflare_workers/_work/infra.test.mjs   (after python3 cloudflare_workers/_work/build.py)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
// infra.js alone (pure parts), with the two bot helpers it leans on
function loadInfra() {
  const src = fs.readFileSync(path.join(dir, "infra.js"), "utf8");
  const names = [
    "infraDay", "infraLimits", "infraCount", "infraFlush", "infraFlushDue", "infraUsage", "infraQuotaState", "aiqNorm", "aiqScope", "aiqEligible",
    "aiqKey", "aiqGet", "aiqPut", "infraTgRecover", "infraHealthBase", "infraUrlList", "infraPickHost", "infraPlatformUrl", "infraAlertPlan", "infraAlertText", "infraWatchdog",
    "infraIsWatchdogMinute", "infraEngineerOk", "infraAdminIds", "INFRA_MSG", "infraConfirm", "INFRA_CONFIRM_WAITS", "INFRA_DETERMINISTIC",
  ];
  const ct = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && a === b;
  // eslint-disable-next-line no-new-func
  return new Function("constantTimeEqual", "fetchTimeoutSignal", `${src}\nreturn { ${names.join(", ")}, meter: () => infraMeter };`)(ct, () => undefined);
}
const I = loadInfra();
const bcSrc = fs.readFileSync(path.join(dir, "bc_engine.js"), "utf8");
// eslint-disable-next-line no-new-func
const BC = new Function(`${bcSrc}\nreturn { bcxBackoffMs, BCX_MAX_ATTEMPTS };`)();

test("watchdog: one alert per problem per hour, recovery message, no admins → no-op", async () => {
  const sent = [];
  const kv = new Map();
  let ai = "HTTP 503 UNAVAILABLE";
  const io = () => ({
    kvGet: async (k) => kv.get(k) ?? null,
    kvSet: async (k, v) => kv.set(k, v),
    tg: async (m, p) => (sent.push(p), { ok: true }),
    checks: { ai: async () => ai, webhook: async () => null, payments: async () => null },
  });
  const env = { ADMIN_TELEGRAM_IDS: "111, 222" };
  const t0 = Date.UTC(2026, 11, 4, 10, 7);
  let r = await I.infraWatchdog(env, io(), t0);
  assert.deepEqual(r.alerted, ["ai"]);
  assert.equal(sent.length, 2, "one message to each admin");
  assert.match(sent[0].text, /هشدار پایش کاسپیر/);
  assert.match(sent[0].text, /هوش مصنوعی جواب نمی‌دهد/);
  assert.ok(!/gemini|google|supabase/i.test(sent[0].text), "no provider names in alerts");
  r = await I.infraWatchdog(env, io(), t0 + 15 * 60_000);
  assert.deepEqual(r.alerted, [], "same problem inside the hour: deduped");
  assert.equal(sent.length, 2);
  r = await I.infraWatchdog(env, io(), t0 + 61 * 60_000);
  assert.deepEqual(r.alerted, ["ai"], "still failing after an hour: one reminder");
  assert.match(sent.at(-1).text, /از ۱ ساعت و ۱ دقیقه پیش/);
  ai = null;
  r = await I.infraWatchdog(env, io(), t0 + 76 * 60_000);
  assert.deepEqual(r.recovered, ["ai"]);
  assert.match(sent.at(-1).text, /برطرف شد/);
  const n = sent.length;
  r = await I.infraWatchdog(env, io(), t0 + 91 * 60_000);
  assert.equal(sent.length, n, "healthy: silence");
  // a check that throws is a problem; the database being down is detected by the state read itself
  const io2 = { ...io(), kvGet: async () => { throw new Error("db down"); }, checks: { platform: async () => { throw new Error("boom"); } } };
  r = await I.infraWatchdog(env, io2, t0 + 120 * 60_000);
  assert.deepEqual(r.problems.sort(), ["db", "platform"]);
  // no admins configured → nothing is sent
  const before = sent.length;
  await I.infraWatchdog({}, { ...io(), checks: { ai: async () => "x" } }, t0 + 200 * 60_000);
  assert.equal(sent.length, before);
});

test("watchdog runs on minutes 7/22/37/52 of the every-minute cron only", () => {
  const at = (m) => Date.UTC(2026, 11, 4, 10, m, 0);
  assert.deepEqual([0, 7, 15, 22, 37, 52, 53].map((m) => I.infraIsWatchdogMinute(at(m))), [false, true, false, true, true, true, false]);
  assert.equal(I.infraIsWatchdogMinute(undefined), false);
});

test("quota guard: warn at 80 %, degrade AI at 95 %, optional writes stop before the database fills", () => {
  const L = I.infraLimits({});
  let q = I.infraQuotaState({ metrics: { "bot.req": 50_000, "app.req": 10_000, "bot.ai": 100 }, db_bytes: 100 * 1024 * 1024 }, L);
  assert.deepEqual(q.warn, []);
  assert.equal(q.degrade.ai, false);
  q = I.infraQuotaState({ metrics: { "bot.req": 70_000, "app.req": 11_000 }, db_bytes: null }, L);
  assert.deepEqual(q.warn, ["requests"]);
  assert.equal(q.ratio.db, null, "size unknown without the SQL: never guessed");
  q = I.infraQuotaState({ metrics: { "bot.ai": 1000, "app.ai": 500 } }, L, { "bot.ai": 10 });
  assert.equal(q.degrade.ai, true, "AI budget spent (pending isolate counts included)");
  q = I.infraQuotaState({ metrics: {}, db_bytes: 470 * 1024 * 1024 }, L);
  assert.equal(q.degrade.writes, true);
  assert.equal(q.degrade.ai, false);
  assert.match(I.INFRA_MSG.ai_busy, /کاسپیر/);
  assert.ok(!/gemini|google/i.test(I.INFRA_MSG.ai_busy));
  // env overrides
  const L2 = I.infraLimits({ INFRA_AI_DAILY: "100", INFRA_DEGRADE_PCT: "50" });
  assert.equal(I.infraQuotaState({ metrics: { "bot.ai": 51 } }, L2).degrade.ai, true);
});

test("usage meter: batched flush through the RPC, casper_kv fallback when the SQL is not installed", async () => {
  for (let i = 0; i < 499; i++) I.infraCount("bot.req");
  assert.equal(I.infraFlushDue(), false);
  I.infraCount("bot.db");
  assert.equal(I.infraFlushDue(), true);
  const calls = [];
  let r = await I.infraFlush({ rpc: async (fn, p) => calls.push([fn, p]) });
  assert.equal(r.via, "rpc");
  assert.deepEqual(calls[0][1].add, { "bot.req": 499, "bot.db": 1 });
  I.infraCount("bot.ai", 3);
  const kv = new Map([[`infra_usage:${I.infraDay()}`, JSON.stringify({ "bot.ai": 4 })]]);
  const missing = Object.assign(new Error("nope"), { missingRpc: true });
  r = await I.infraFlush({ rpc: async () => { throw missing; }, kvGet: async (k) => kv.get(k), kvSet: async (k, v) => kv.set(k, v) }, true);
  assert.equal(r.via, "kv");
  assert.deepEqual(JSON.parse(kv.get(`infra_usage:${I.infraDay()}`)), { "bot.ai": 7 });
  // a database error keeps the counts for the next flush
  I.infraCount("bot.tg", 2);
  r = await I.infraFlush({ rpc: async () => { throw new Error("HTTP 500"); } }, true);
  assert.equal(r.flushed, false);
  assert.equal(I.meter().pending["bot.tg"], 2);
});

test("AI cache key: normalised, scoped by subject + grade, personal / follow-up questions never cached", async () => {
  assert.equal(I.aiqNorm("  فرقِ  ميتوز و ميوز چيه؟ "), I.aiqNorm("فرق میتوز و میوز چیه"));
  assert.equal(I.aiqNorm("۱۲ تا"), "12 تا");
  const a = await I.aiqKey(I.aiqEligible("فرق میتوز و میوز چیه؟"));
  const b = await I.aiqKey(I.aiqEligible("فرق ميتوز و ميوز چيه"));
  assert.equal(a, b);
  assert.match(a, /^q1:[0-9a-f]{64}$/);
  assert.equal(I.aiqScope("قانون دوم نیوتن فیزیک دهم"), "physics/10");
  assert.equal(I.aiqScope("انرژی فعال سازی در شیمی دوازدهم چیست"), "chemistry/12");
  assert.notEqual(await I.aiqKey(I.aiqNorm("قانون دوم نیوتن فیزیک دهم")), await I.aiqKey(I.aiqNorm("قانون دوم نیوتن فیزیک یازدهم")));
  for (const q of ["برنامه‌ام برای فردا چیه؟", "من چند درصد زدم توی آزمون", "شمارم 09121234567 هست زنگ بزن", "بیشتر توضیح بده لطفا", "سلام", "https://example.com چی میگه این", "پرمیوم چطوری بخرم الان"]) {
    assert.equal(I.aiqEligible(q), null, q);
  }
});

test("AI cache store: memory front, database behind; a nearly full database keeps it in memory only", async () => {
  const puts = [];
  const io = { rpc: async (fn, p) => (fn === "ai_cache_put" ? (puts.push(p), { ok: true }) : null) };
  assert.equal(await I.aiqPut(io, "q1:x", "جواب", { degrade: { writes: true } }), false);
  assert.equal(puts.length, 0);
  assert.equal(await I.aiqGet({ rpc: async () => { throw new Error("down"); } }, "q1:x"), "جواب", "served from the isolate copy");
  assert.equal(await I.aiqPut(io, "q1:y", "جواب دو", null), true);
  assert.equal(puts[0].provider, "caspier");
});

test("Telegram 429: short wait retried inline, long wait parked in the dispatcher, 5xx retried once, 504 never", async () => {
  const sleeps = [];
  const io = (answers, park = null) => ({ sleep: async (ms) => sleeps.push(ms), tg: async () => answers.shift(), park });
  let r = await I.infraTgRecover({}, "sendMessage", { chat_id: 1 }, { ok: false, code: 429, retry_after: 2 }, io([{ ok: true, code: 200 }]));
  assert.equal(r.ok, true);
  assert.equal(sleeps.at(-1), 2100);
  const parked = [];
  r = await I.infraTgRecover({}, "sendMessage", { chat_id: 1, text: "x" }, { ok: false, code: 429, retry_after: 30 }, io([], async (m, p, nb) => (parked.push({ m, p, nb }), true)));
  assert.equal(r.ok, true);
  assert.equal(r.result.queued, true);
  assert.ok(parked[0].nb > Date.now() + 25_000);
  r = await I.infraTgRecover({}, "answerCallbackQuery", {}, { ok: false, code: 429, retry_after: 30 }, io([], async () => true));
  assert.equal(r.ok, false, "only messages are parked");
  r = await I.infraTgRecover({}, "sendMessage", {}, { ok: false, code: 502 }, io([{ ok: true }]));
  assert.equal(r.ok, true);
  r = await I.infraTgRecover({}, "sendMessage", {}, { ok: false, code: 504 }, io([{ ok: true }]));
  assert.equal(r.ok, false, "a timeout may have been delivered: no duplicate");
});

test("platform host fallback: first reachable host, cached; one host → no probe", async () => {
  const list = I.infraUrlList("https://a.workers.dev/", "https://b.example.com, http://insecure.test ,https://a.workers.dev");
  assert.deepEqual(list, ["https://a.workers.dev", "https://b.example.com"]);
  const probed = [];
  const pick = await I.infraPickHost(list, async (u) => (probed.push(u), u.includes("b.")), 1_000_000);
  assert.equal(pick, "https://b.example.com");
  await I.infraPickHost(list, async (u) => (probed.push(u), true), 1_000_000 + 60_000);
  assert.equal(probed.length, 2, "cached for 5 minutes");
  assert.equal(await I.infraPickHost(list, async () => false, 9_000_000), "https://a.workers.dev", "none reachable → the primary");
  assert.equal(await I.infraPickHost(["https://only.test"], async () => { throw new Error("never called"); }), "https://only.test");
});

test("platform health URLs: strip legacy health suffixes, retain app path, reject unsafe schemes", () => {
  assert.equal(I.infraHealthBase("https://caspier-app.example/api/health"), "https://caspier-app.example");
  assert.equal(I.infraHealthBase("https://caspier-app.example/health/"), "https://caspier-app.example");
  assert.equal(I.infraHealthBase("https://app.example/learn/api/health?token=ignored"), "https://app.example/learn");
  assert.equal(I.infraHealthBase("http://app.example/health"), "");
  assert.deepEqual(I.infraUrlList("https://a.example/api/health,https://b.example/health", "https://a.example"), ["https://a.example", "https://b.example"]);
});

test("platform URL resolver returns canonical health base even when stored setting contains /health", async () => {
  assert.equal(await I.infraPlatformUrl({ PLATFORM_ALT_URLS: "", __INFRA_NO_KV_ALT__: true }, "https://platform.example/api/health"), "https://platform.example");
});

test("broadcast: transient failures back off exponentially (capped, jittered) and get 6 attempts", () => {
  assert.equal(BC.BCX_MAX_ATTEMPTS, 6);
  assert.deepEqual([1, 2, 3, 4, 5].map((a) => BC.bcxBackoffMs(a, 0.5)), [15_000, 30_000, 60_000, 120_000, 240_000]);
  assert.equal(BC.bcxBackoffMs(20, 0.5), 600_000);
  assert.ok(BC.bcxBackoffMs(1, 0) >= 12_000 && BC.bcxBackoffMs(1, 1) <= 18_000);
});

// ---------------------------------------------------------------- through the real bot bundle
const UID = "4242";
const PUID = "11111111-2222-4333-8444-555555555555";
async function world(env = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { GEMINI_API_KEY: "k".repeat(30), ...env } });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  w.db.members.set("4343", member("4343", { first_name: "نیما", screening_stage: "admitted", app_access_granted: true }));
  const rate = new Map();
  const cache = new Map();
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J({ linked: true, user_id: PUID, status: "approved" }),
    caspier_premium_status: (b, J) => J({ active: false }),
    settings_all: (b, J) => J({}),
    learn_state_get: (b, J) => J({ version: 0, data: {} }),
    learn_recent_attempts: (b, J) => J([]),
    rate_hit: (b, J) => {
      const n = (rate.get(b.p.key) || 0) + 1;
      rate.set(b.p.key, n);
      return J({ allowed: n <= b.p.limit, count: n, limit: b.p.limit });
    },
    ai_cache_get: (b, J) => J(cache.has(b.p.key) ? { answer: cache.get(b.p.key), provider: "caspier" } : null),
    ai_cache_put: (b, J) => (cache.set(b.p.key, b.p.answer), J({ ok: true })),
  });
  return { w, rate, cache, mods };
}
const msg = (from, text) => ({
  update_id: Math.floor(Math.random() * 1e9),
  message: { message_id: Math.floor(Math.random() * 1e6), chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" }, date: Math.floor(Date.now() / 1000), text },
});
const lastText = (w) => w.T.calls.filter((c) => c.method === "sendMessage").at(-1)?.body?.text || "";

test("bot: an identical general question is answered from the shared cache without spending anyone's allowance", async () => {
  const { w, rate, cache } = await world();
  const bodies = [];
  w.setGemini((body, J) => (bodies.push(body), J({ candidates: [{ content: { parts: [{ text: "میتوز دو سلول یکسان می‌سازد و میوز چهار سلول هاپلوئید." }] }, finishReason: "STOP" }] })));
  await w.webhook(msg(UID, "فرق میتوز و میوز در زیست یازدهم چیه؟"));
  await w.settle();
  assert.equal(bodies.length, 1);
  assert.equal(cache.size, 1);
  assert.ok(!/خلاصه‌ی داده‌ی واقعی دانش‌آموز:/.test(bodies[0].systemInstruction.parts[0].text), "a cacheable answer is made without personal data");
  const used = [...rate.values()].reduce((a, b) => a + b, 0);
  await w.webhook(msg("4343", "فرق ميتوز و ميوز در زيست يازدهم چيه"));
  await w.settle();
  assert.equal(bodies.length, 1, "no new AI call");
  assert.equal([...rate.values()].reduce((a, b) => a + b, 0), used, "no allowance spent");
  assert.match(lastText(w), /میتوز دو سلول یکسان/);
  // a personal question never touches the cache
  await w.webhook(msg(UID, "من امروز چند تا تست زدم؟"));
  await w.settle();
  assert.equal(bodies.length, 2);
  assert.equal(cache.size, 1);
});

test("group lane: ignores unaddressed chatter and answers an opted-in quiz from caption mention without personal context", async () => {
  const { w } = await world();
  const bodies = [];
  w.setGemini((body, J) => (bodies.push(body), J({ candidates: [{ content: { parts: [{ text: "۱) پرسش اول؟\n۲) پرسش دوم؟\n۳) پرسش سوم؟\nپاسخ‌نامه: الف، ب، ج" }] } }] })));
  const base = { update_id: 991, message: { message_id: 77, chat: { id: -100555, type: "supergroup" }, from: { id: Number(UID), first_name: "T" }, date: Math.floor(Date.now() / 1000) } };
  await w.webhook({ ...base, message: { ...base.message, message_id: 78, text: "سلام همگی" } });
  await w.settle();
  assert.equal(bodies.length, 0, "no response unless the bot is mentioned, commanded or replied to");
  const caption = "@CaspierTestBot /quiz زیست یازدهم";
  await w.webhook({ ...base, update_id: 992, message: { ...base.message, caption, caption_entities: [{ type: "mention", offset: 0, length: 15 }] } });
  await w.settle();
  assert.equal(bodies.length, 1);
  assert.match(bodies[0].systemInstruction.parts[0].text, /مینی‌آزمون کوتاه سه‌سؤالی/);
  assert.match(lastText(w), /پاسخ‌نامه/);
  assert.ok(!bodies[0].tools, "group lane never enables tools");
  assert.ok(!/حافظه|پرونده/.test(bodies[0].contents?.[0]?.parts?.[0]?.text || ""), "no personal history is loaded");
});

test("bot: close to the daily AI budget the assistant pauses with a friendly Persian note", async () => {
  const { w } = await world({ INFRA_AI_DAILY: "10" });
  w.db.rpc.infra_usage_get = (b, J) => J({ metrics: { "bot.ai": 6, "app.ai": 4 }, db_bytes: 1000 });
  let hits = 0;
  w.setGemini((body, J) => (hits++, J({ candidates: [{ content: { parts: [{ text: "x" }] } }] })));
  await w.webhook(msg(UID, "انرژی فعال سازی یعنی چه دقیقا در شیمی"));
  await w.settle();
  assert.equal(hits, 0);
  assert.match(lastText(w), /استراحت/);
  assert.ok(!/gemini|google/i.test(lastText(w)));
});

test("bot: /health shows infra details only with the engineer token", async () => {
  const { w, mods } = await world({ ENGINEER_TOKEN: "e".repeat(32) });
  const bot = mods.bot;
  const plain = await (await bot.default.fetch(new Request("https://bot.casper.test/health"), w.env, w.ctx)).json();
  assert.equal(plain.infra, undefined);
  const wrong = await (await bot.default.fetch(new Request("https://bot.casper.test/health", { headers: { "x-caspier-engineer": "nope" } }), w.env, w.ctx)).json();
  assert.equal(wrong.infra, undefined);
  const eng = await (await bot.default.fetch(new Request("https://bot.casper.test/health", { headers: { "x-caspier-engineer": "e".repeat(32) } }), w.env, w.ctx)).json();
  assert.ok(eng.infra && eng.infra.quota && eng.infra.quota.limits.requests === 100_000);
  assert.equal(eng.infra.default_text_model, "gemini-3.6-flash");
  const rq = await bot.default.fetch(new Request("https://bot.casper.test/ops/requeue-dead", { method: "POST" }), w.env, w.ctx);
  assert.equal(rq.status, 404, "engineer only");
});

test("bot: the watchdog alerts the admins once from the every-minute cron (minute 7), deduped on the next run", async () => {
  const { w, mods } = await world();
  w.setGemini((body, J) => J({ error: { code: 503, status: "UNAVAILABLE", message: "high demand" } }, 503));
  const minute7 = Date.UTC(2026, 11, 4, 10, 7);
  await w.run("cron", async () => {
    await mods.bot.default.scheduled({ cron: "* * * * *", scheduledTime: minute7 }, w.env, w.ctx);
    await w.settle();
  });
  const alerts = () => w.T.sent.filter((m) => m.chat_id === "111" && /هشدار پایش کاسپیر/.test(m.text || ""));
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0].text, /هوش مصنوعی جواب نمی‌دهد/);
  await w.run("cron2", async () => {
    await mods.bot.default.scheduled({ cron: "* * * * *", scheduledTime: minute7 + 15 * 60_000 }, w.env, w.ctx);
    await w.settle();
  });
  assert.equal(alerts().length, 1, "deduped within the hour");
  assert.ok(w.maxSubrequests() <= 50);
});

test("admin: the stats card carries the infra numbers (client errors, database size) once the infra SQL is run", async () => {
  const { w } = await world();
  const token = await w.adminToken(111);
  let r = await w.adminCall("/api/stats", { token });
  assert.equal(r.status, 200);
  assert.equal(r.json.infra, undefined, "before the SQL: no infra block, the card works as before");
  w.db.rpc.infra_admin_stats = (b, J) => J({ client_errors_today: 4, client_errors_7d: 9, client_error_kinds: 2, db_mb: 12.5, requests_today: 800, ai_today: 12 });
  r = await w.adminCall("/api/stats", { token });
  assert.equal(r.json.infra.client_errors_today, 4);
  assert.ok(r.json.by_status, "the original stats are still there");
});

test("watchdog alerts go to the owner only when ADMIN_OWNER_ID is set; otherwise to the admin list; junk ids are dropped", () => {
  assert.deepEqual(I.infraAdminIds({ ADMIN_OWNER_ID: "8468501108", ADMIN_TELEGRAM_IDS: "111,222" }), ["8468501108"]);
  assert.deepEqual(I.infraAdminIds({ ADMIN_TELEGRAM_IDS: "111, 222,abc,111" }), ["111", "222"]);
  assert.deepEqual(I.infraAdminIds({ ADMIN_OWNER_ID: "not-a-number", ADMIN_TELEGRAM_IDS: "333" }), ["333"]);
  assert.deepEqual(I.infraAdminIds({}), []);
});


test("watchdog: ONE failed look is never reported — a failing check is re-run (3 looks) and only a problem still there on every look is alerted", async () => {
  const I = loadInfra();
  const kv = new Map(), sent = [], waits = [];
  const mk = (checks) => ({ kvGet: async (k) => kv.get(k) || null, kvSet: async (k, v) => kv.set(k, v), tg: async (m, p) => (sent.push(p), { ok: true }), checks, sleep: async (ms) => { waits.push(ms); } });
  const env = { ADMIN_OWNER_ID: "111" };
  const t0 = Date.UTC(2026, 11, 9, 10, 7);
  // 1) a blip: fails once (timeout), fine on the second look → no problem, no alert, only noted as flaky
  let n = 0;
  let r = await I.infraWatchdog(env, mk({ ai: async () => (++n === 1 ? "HTTP 503" : null) }), t0);
  assert.deepEqual(r.problems, []); assert.deepEqual(r.alerted, []); assert.deepEqual(r.flaky, ["ai"]); assert.equal(sent.length, 0); assert.equal(n, 2);
  // 2) a check that THROWS once and heals is the same
  n = 0;
  r = await I.infraWatchdog(env, mk({ platform: async () => { if (++n === 1) throw new Error("fetch failed"); return null; } }), t0 + 15 * 60_000);
  assert.deepEqual(r.alerted, []); assert.equal(sent.length, 0);
  // 3) a fail-fail-ok sequence still heals on the third look
  n = 0;
  r = await I.infraWatchdog(env, mk({ ai: async () => (++n < 3 ? "HTTP 500" : null) }), t0 + 30 * 60_000);
  assert.deepEqual(r.alerted, []); assert.equal(n, 3);
  // 4) a real outage: three failed looks with the waits 2 s and 5 s → ONE alert, to the owner only
  waits.length = 0; n = 0;
  r = await I.infraWatchdog(env, mk({ ai: async () => (++n, "HTTP 503") }), t0 + 45 * 60_000);
  assert.deepEqual(r.alerted, ["ai"]); assert.equal(n, 3); assert.deepEqual(waits, [2000, 5000]); assert.equal(sent.length, 1);
  assert.equal(String(sent[0].chat_id), "111");
  // 5) configuration problems do not heal by waiting: judged on the first look, no waits
  waits.length = 0; n = 0;
  r = await I.infraWatchdog({ ADMIN_OWNER_ID: "111" }, mk({ ai: async () => (++n, { ai_config: "GEMINI_API_KEY" }) }), t0 + 2 * 3600_000);
  assert.ok(r.problems.includes("ai_config")); assert.equal(n, 1); assert.deepEqual(waits, []);
  // 6) a healthy check costs one look and no wait
  waits.length = 0; n = 0;
  await I.infraWatchdog(env, mk({ ai: async () => { n++; return null; } }), t0 + 3 * 3600_000);
  assert.equal(n, 1); assert.deepEqual(waits, []);
});
