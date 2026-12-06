// Study coach («مربی کاسپیر»): scheduling in Tehran time, quiet hours, daily caps and backoff, SM-2-lite review cards,
// plan builder, validated AI opener with template fallback, brand rule, 15-min cron batches under the Workers Free
// subrequest limit, buttons, free-text intents, the single invitation, owner commands, and a safe no-op while the
// coach tables are not installed yet.
// Run: node --test cloudflare_workers/_work/coach.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member, SUBREQ_LIMIT } from "./pro_harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CRON = "*/15 * * * *";
const UID = "4242";
const PUID = "11111111-2222-4333-8444-555555555555";
const H = 3600e3;
const D = 864e5;
// Tehran = UTC+03:30. Thursday 2026-12-03 08:05 Tehran = 04:35 UTC.
const T = (iso) => Date.parse(iso);
const THU_0805 = T("2026-12-03T04:35:00Z");

// ------------------------------------------------------------------ pure functions (coach.js + learn_port.js)
function loadPure() {
  const learn = fs.readFileSync(path.join(__dirname, "learn_port.js"), "utf8");
  const coach = fs.readFileSync(path.join(__dirname, "coach.js"), "utf8");
  const pro = fs.readFileSync(path.join(__dirname, "bot.pro.js"), "utf8");
  const brand = pro.slice(pro.indexOf("const BRAND_SAFE_RULES"), pro.indexOf("function sanitizeToolCall"));
  const prelude = `const fa = (n) => Number(n).toLocaleString("fa-IR");
const SUBJECT_KEYS = ["biology", "chemistry", "physics", "math"];
function isAdminUser(env, id) { return String(env.ADMIN_TELEGRAM_IDS || "").split(",").includes(String(id)); }
const proInt = (v, d, lo, hi) => { const x = parseInt(v, 10); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
${brand}`;
  // eslint-disable-next-line no-new-func
  return new Function(`${prelude}\n${learn}\n${coach}\nreturn { coachDecide, coachCompose, coachPlan, coachPlanLines, coachCards, coachDue, coachProfile, coachClock, coachInQuiet, coachValidOpener, coachMode, coachAllowed, detectCoachIntent, coachWeekKey, coachNextSlot, learnState };`)();
}
const C = loadPure();

const S0 = (extra = {}) => ({
  subject: "کنکور تجربی",
  attempts: 40,
  correct: 26,
  streak: { current: 4, best: 6 },
  lastDay: "2026-12-02",
  mastery: { "تنظیم عصبی": 41, "حواس": 62, "دینامیک": 70, "گوارش و جذب مواد": 88 },
  activity: { "2026-12-2": 6, "2026-12-1": 5, "2026-11-30": 4 },
  ...extra,
});
const ROW = (extra = {}) => ({
  tg_id: UID,
  claim_id: "c1",
  profile: { goal: "konkur", mins: 120, morning: 8, evening: 21, weak: [] },
  state: {},
  ustate: {},
  ignored: 0,
  created_at: "2026-11-20T10:00:00Z",
  last_sent_at: null,
  last_engaged_at: null,
  member: { status: "verified", app_access_granted: true, first_name: "سارا" },
  learn: S0(),
  last_attempt_at: "2026-12-02T15:00:00Z",
  recent: [],
  ...extra,
});

test("Tehran clock, quiet hours (wrapping midnight) and the profile's guard rails", () => {
  assert.deepEqual({ ...C.coachClock(THU_0805) }, { day: "2026-12-03", h: 8, m: 5, dow: 4 });
  assert.equal(C.coachClock(T("2026-12-03T20:29:00Z")).day, "2026-12-03"); // 23:59 Tehran
  assert.equal(C.coachClock(T("2026-12-03T20:31:00Z")).day, "2026-12-04"); // 00:01 Tehran
  assert.ok(C.coachInQuiet(23, [23, 8]) && C.coachInQuiet(2, [23, 8]) && C.coachInQuiet(7, [23, 8]));
  assert.ok(!C.coachInQuiet(8, [23, 8]) && !C.coachInQuiet(22, [23, 8]));
  const p = C.coachProfile({ morning: 3, evening: 23, mins: 9999, weak: ["biology", "x"], cap: 9 });
  assert.equal(p.morning, 8, "morning inside quiet hours moves to the end of quiet hours");
  assert.equal(p.evening, 22, "evening never inside quiet hours");
  assert.equal(p.mins, 600);
  assert.deepEqual(p.weak, ["biology"]);
  assert.equal(p.cap, 2);
  assert.equal(C.coachWeekKey(THU_0805), "2026-11-28", "Iranian week starts on Saturday");
});

test("scheduling: morning plan at the morning hour, evening streak-saver only if not studied, nothing in quiet hours", () => {
  // 07:50 → nothing yet; next look exactly at 08:00
  let d = C.coachDecide(ROW(), T("2026-12-03T04:20:00Z"));
  assert.equal(d.kind, null);
  assert.equal(new Date(d.nextAt).toISOString(), "2026-12-03T04:30:00.000Z");
  // 08:05 → morning plan, next look at least 3 h later
  d = C.coachDecide(ROW(), THU_0805);
  assert.equal(d.kind, "morning");
  assert.ok(d.plan.blocks.length >= 2 && d.plan.main.title === "تنظیم عصبی", "the plan starts with the weakest chapter");
  assert.ok(d.nextAt >= THU_0805 + 3 * H - 60e3);
  assert.equal(d.state.sent, 1);
  // same morning again → not repeated
  const again = C.coachDecide(ROW({ state: d.state, last_engaged_at: new Date(THU_0805 + 60e3).toISOString() }), THU_0805 + 4 * H);
  assert.notEqual(again.kind, "morning");
  // 21:10 and not studied today → evening streak-saver
  const ev = C.coachDecide(ROW({ state: d.state, last_engaged_at: new Date(THU_0805 + 60e3).toISOString() }), T("2026-12-03T17:40:00Z"));
  assert.equal(ev.kind, "evening");
  // studied today → no evening message
  const studied = C.coachDecide(ROW({ learn: S0({ lastDay: "2026-12-03" }), state: { ...d.state, ms: { s: 3 } }, last_engaged_at: new Date(THU_0805 + 60e3).toISOString() }), T("2026-12-03T17:40:00Z"));
  assert.equal(studied.kind, null);
  // "done today" → nothing more today
  const done = C.coachDecide(ROW({ ustate: { doneDay: "2026-12-03" } }), THU_0805);
  assert.equal(done.kind, null);
  // 01:00 Tehran (quiet) → nothing; next look at the morning hour
  const q = C.coachDecide(ROW({ profile: { morning: 8, evening: 21, quiet: [23, 8] } }), T("2026-12-03T21:30:00Z"));
  assert.equal(q.kind, null);
  assert.equal(C.coachClock(q.nextAt).h, 8);
});

test("caps and backoff: 2 a day, 1 after an ignore, 2/4/7-day backoff after 3/4/5 ignored, silence after 6", () => {
  // two already sent today → nothing until tomorrow's slot
  let d = C.coachDecide(ROW({ state: { day: "2026-12-03", sent: 2, lastSentAt: new Date(THU_0805 - 5 * H).toISOString(), ackd: true } }), T("2026-12-03T17:40:00Z"));
  assert.equal(d.kind, null);
  assert.equal(C.coachClock(d.nextAt).day, "2026-12-04");
  // the last message was ignored for 6 h → ignored = 1 and the cap becomes 1 (one was already sent today)
  const sentAt = THU_0805;
  d = C.coachDecide(ROW({ state: { day: "2026-12-03", sent: 1, lastSentAt: new Date(sentAt).toISOString(), ackd: false } }), T("2026-12-03T17:40:00Z"));
  assert.equal(d.ignored, 1);
  assert.ok(d.stats.includes("ignored"));
  assert.equal(d.kind, null, "after an ignore only one message a day");
  // a practice answer after the message counts as a reaction
  d = C.coachDecide(ROW({ ignored: 2, last_attempt_at: new Date(sentAt + H).toISOString(), state: { day: "2026-12-03", sent: 1, lastSentAt: new Date(sentAt).toISOString() } }), T("2026-12-03T17:40:00Z"));
  assert.equal(d.ignored, 0);
  // backoff: 3 ignored → nothing for 2 days after the last message
  const st = { lastSentAt: new Date(THU_0805 - D).toISOString(), ackd: true };
  for (const [ign, days] of [[3, 2], [4, 4], [5, 7]]) {
    d = C.coachDecide(ROW({ ignored: ign, state: st, last_attempt_at: "2026-11-01T10:00:00Z" }), THU_0805);
    assert.equal(d.kind, null, `ignored ${ign}`);
    assert.ok(d.nextAt >= THU_0805 - D + days * D - 60e3, `ignored ${ign} → ${days} days`);
  }
  // silence after 6
  d = C.coachDecide(ROW({ ignored: 6, state: st, last_attempt_at: "2026-11-01T10:00:00Z" }), THU_0805 + 10 * D);
  assert.equal(d.kind, null);
  assert.ok(d.stats.includes("silent"));
  // snooze
  d = C.coachDecide(ROW({ ustate: { snoozeUntil: new Date(THU_0805 + 2 * H).toISOString() } }), THU_0805);
  assert.equal(d.kind, null);
  assert.equal(d.nextAt, THU_0805 + 2 * H);
});

test("kinds: comeback after 3+ inactive days, Friday weekly report, honest milestones", () => {
  const away = ROW({ learn: S0({ lastDay: "2026-11-28", streak: { current: 9, best: 9 } }), last_attempt_at: "2026-11-28T12:00:00Z" });
  const d = C.coachDecide(away, THU_0805);
  assert.equal(d.kind, "comeback");
  assert.equal(d.facts.streak, 0, "a lapsed streak is never claimed");
  const msg = C.coachCompose({ ...d, now: THU_0805, mainTopic: d.plan.main }, "سارا", "s");
  assert.match(msg.text, /۴ روز پیش|۵ روز پیش/);
  assert.ok(!/۹ روز/.test(msg.text), "no stale streak in the text");
  // the same comeback is not repeated within a week
  const d2 = C.coachDecide({ ...away, state: { ...d.state, lastSentAt: new Date(THU_0805 - 5 * H).toISOString(), ackd: true } }, THU_0805 + 2 * D);
  assert.notEqual(d2.kind, "comeback");
  // Friday 19:10 Tehran → weekly report (evening 21 − 2)
  const fri = T("2026-12-04T15:40:00Z");
  const w = C.coachDecide(ROW({ learn: S0({ lastDay: "2026-12-04" }) }), fri);
  assert.equal(w.kind, "weekly");
  const wm = C.coachCompose({ ...w, now: fri }, "سارا", "s");
  assert.match(wm.text, /روزهای فعال: ۳ از ۷/);
  assert.match(wm.text, /پاسخ‌های این هفته: ۱۵/);
  // milestone: 7-day streak reached today (and it is the real number)
  const ms = C.coachDecide(
    ROW({ learn: S0({ lastDay: "2026-12-03", streak: { current: 7, best: 7 }, attempts: 30 }), state: { k: { morning: "2026-12-03" }, day: "2026-12-03", sent: 0 } }),
    T("2026-12-03T09:00:00Z")
  );
  assert.equal(ms.kind, "milestone");
  assert.deepEqual(ms.milestone, { type: "streak", n: 7 });
  assert.match(C.coachCompose({ ...ms, now: T("2026-12-03T09:00:00Z") }, "سارا", "s").text, /۷ روز پیوسته/);
  // already celebrated → not again
  const ms2 = C.coachDecide(ROW({ learn: S0({ lastDay: "2026-12-03", streak: { current: 7, best: 7 }, attempts: 30 }), state: { ...ms.state, lastSentAt: null } }), T("2026-12-03T09:30:00Z"));
  assert.notEqual(ms2.kind, "milestone");
});

test("SM-2-lite: wrong answers become review cards, right answers push them out, retired after 30 days", () => {
  const t0 = THU_0805;
  let c = C.coachCards({}, [{ concept: "سیناپس", topic: "تنظیم عصبی", topic_id: "b11-1", correct: false, at: new Date(t0).toISOString() }], t0);
  assert.equal(c["سیناپس"].iv, 1);
  assert.equal(c["سیناپس"].due, t0 + D);
  assert.equal(C.coachDue(c, t0 + D).length, 1);
  c = C.coachCards(c, [{ concept: "سیناپس", topic: "تنظیم عصبی", correct: true, at: new Date(t0 + D).toISOString() }], t0 + D);
  assert.equal(c["سیناپس"].iv, 3);
  for (let i = 0; i < 6 && c["سیناپس"]; i++) c = C.coachCards(c, [{ concept: "سیناپس", topic: "تنظیم عصبی", correct: true, at: new Date(t0 + (i + 2) * 10 * D).toISOString() }], t0);
  assert.equal(c["سیناپس"], undefined, "retired");
  // correct answers on concepts without a card create nothing; the deck is capped at 40
  const many = Array.from({ length: 60 }, (_, i) => ({ concept: `c${i}`, topic: "حواس", correct: false, at: new Date(t0 + i * 1000).toISOString() }));
  assert.equal(Object.keys(C.coachCards({}, many, t0)).length, 40);
  assert.equal(Object.keys(C.coachCards({}, [{ concept: "x", correct: true, at: new Date(t0).toISOString() }], t0)).length, 0);
  // the morning plan shows due reviews
  const d = C.coachDecide(ROW({ recent: [{ concept: "سیناپس", topic: "تنظیم عصبی", topic_id: "b11-1", correct: false, at: new Date(t0 - 2 * D).toISOString() }] }), t0);
  assert.equal(d.plan.due, 1);
  const m = C.coachCompose({ ...d, now: t0, mainTopic: d.plan.main }, "سارا", "s");
  assert.match(m.text, /مرور ۱ اشتباه قبلی/);
  assert.ok(m.rows.flat().some((b) => b.a === "cr"));
});

test("plan builder: weak subjects first, untouched chapters when there is no data, minutes add up", () => {
  const S = C.learnState(S0());
  const p = C.coachPlan({ mins: 180, weak: ["physics"] }, S, {}, THU_0805);
  assert.equal(p.main.subject, "physics");
  assert.equal(p.main.title, "دینامیک");
  assert.ok(Math.abs(p.total - 180) <= 10, `total ${p.total}`);
  const empty = C.coachPlan({ mins: 60 }, C.learnState({}), {}, THU_0805);
  assert.ok(empty.main, "a fresh chapter is suggested");
  assert.match(C.coachPlanLines(empty), /هنوز تمرینی ثبت نشده/);
});

test("plan builder follows the tutor's weekly plan (profile.tplan) on its days; days off and other weeks use the usual plan", () => {
  const S = C.learnState(S0());
  const day = C.coachClock(THU_0805).day;
  const tplan = { wk: "2026-11-29", days: [{ iso: day, off: false, b: [["learn", "b10-2", 0, 35], ["review", "", 3, 15], ["mixed", "p10-1", 0, 10], ["learn", "nope", 0, 20]] }] };
  const p = C.coachPlan({ mins: 120, tplan }, S, {}, THU_0805);
  assert.equal(p.tutor, true);
  assert.deepEqual(p.blocks.map((b) => b.kind), ["study", "review", "quiz"], "an unknown chapter is skipped");
  assert.equal(p.main.id, "b10-2"); assert.equal(p.total, 60);
  assert.match(C.coachPlanLines(p), /مرور ۳ اشتباه قبلی/);
  const off = C.coachPlan({ mins: 120, tplan: { wk: "x", days: [{ iso: day, off: true, b: [] }] } }, S, {}, THU_0805);
  assert.equal(off.tutor, undefined);
  const other = C.coachPlan({ mins: 120, tplan: { wk: "x", days: [{ iso: "2020-01-01", off: false, b: [["learn", "b10-2", 0, 35]] }] } }, S, {}, THU_0805);
  assert.equal(other.tutor, undefined);
});

test("AI opener validation: no numbers, no provider names, short Persian — otherwise the template", () => {
  assert.equal(C.coachValidOpener("صبح بخیر سارا؛ امروز با یک قدم کوچک شروع کنیم 🌱"), "صبح بخیر سارا؛ امروز با یک قدم کوچک شروع کنیم 🌱");
  for (const bad of ["امروز ۳ ساعت بخوان", "today 3 hours", "من Gemini هستم و کمکت می‌کنم", "با کمک گوگل شروع کنیم", "به عنوان هوش مصنوعی می‌گویم شروع کن", "**صبح بخیر**", "کوتاه", "x".repeat(200), "Good morning, let's go!"]) {
    assert.equal(C.coachValidOpener(bad), null, bad);
  }
});

test("free-text intents and the COACH_ENABLED switch", () => {
  assert.equal(C.detectCoachIntent("امروز چی بخونم؟")?.name, "coach_plan");
  assert.equal(C.detectCoachIntent("برنامه امروزم چیه")?.name, "coach_plan");
  assert.equal(C.detectCoachIntent("خسته‌ام")?.name, "coach_tired");
  assert.equal(C.detectCoachIntent("خیلی خسته ام امروز")?.name, "coach_tired");
  assert.equal(C.detectCoachIntent("مربی رو خاموش کن")?.name, "coach_stop");
  assert.equal(C.detectCoachIntent("دیگه پیام نده")?.name, "coach_stop");
  assert.equal(C.detectCoachIntent("فرق میتوز و میوز چیه؟"), null);
  assert.equal(C.coachMode({}), "on");
  assert.equal(C.coachMode({ COACH_ENABLED: "0" }), "off");
  assert.equal(C.coachMode({ COACH_ENABLED: "admins" }), "admins");
  assert.ok(C.coachAllowed({ COACH_ENABLED: "admins", ADMIN_TELEGRAM_IDS: "111" }, "111"));
  assert.ok(!C.coachAllowed({ COACH_ENABLED: "admins", ADMIN_TELEGRAM_IDS: "111" }, "4242"));
});

test("brand rule: every template, in every variant, names only کاسپیر", () => {
  const banned = /(gemini|google|openai|gpt|claude|anthropic|deepmind|جمینی|گوگل|هوش مصنوعی)/i;
  // the validator's own deny-list and regexes are not user-facing text
  const src = fs
    .readFileSync(path.join(__dirname, "coach.js"), "utf8")
    .split("\n")
    .filter((l) => !/COACH_AI_BANNED|\.test\(s\)/.test(l))
    .join("\n");
  const strings = src.match(/"[^"\n]*[\u0600-\u06FF][^"\n]*"|`[^`]*[\u0600-\u06FF][^`]*`/g) || [];
  const userFacing = strings.filter((s) => !s.includes("هرگز نام هیچ مدل") && !s.includes("gpt|openai"));
  for (const s of userFacing) assert.ok(!banned.test(s), `brand leak in: ${s.slice(0, 80)}`);
  for (const kind of ["morning", "evening", "comeback", "weekly", "milestone"]) {
    for (let i = 0; i < 12; i++) {
      const now = kind === "weekly" ? T("2026-12-04T15:40:00Z") : kind === "evening" ? T("2026-12-03T17:40:00Z") : THU_0805;
      const d = C.coachDecide(ROW(), now);
      const m = C.coachCompose({ ...d, kind, now, milestone: { type: "streak", n: 7 }, plan: d.plan || C.coachPlan({}, d.S, {}, now), mainTopic: null }, "سارا", `seed${i}`);
      assert.ok(!banned.test(m.text), `${kind}: ${m.text}`);
      assert.ok(m.text.length > 20 && m.text.length < 3800);
    }
  }
});

// ------------------------------------------------------------------ the bot world (cron, buttons, chat)
function installLearning(w, data) {
  const L = { state: { version: 1, data: { personal: { grade: 12, stream: "tajrobi" }, ...JSON.parse(JSON.stringify(data)) } }, attempts: [], puts: [] };
  const ok = (J, v) => J(v);
  const P = (b) => b.p || {};
  const Q = { id: "aaaaaaa0-0000-4000-8000-000000000000", subject: "biology", topic_id: "b11-1", topic: "تنظیم عصبی", concept: "سیناپس", difficulty: "easy", stem: "سؤال سیناپس؟", options: ["الف1", "ب1", "ج1", "د1"] };
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => ok(J, { linked: true, user_id: PUID, status: "approved" }),
    learn_state_get: (b, J) => ok(J, { version: L.state.version, data: L.state.data }),
    learn_state_put: (b, J) => {
      const p = P(b);
      if (p.expected_version !== L.state.version) return ok(J, { ok: false, reason: "conflict" });
      L.state = { version: L.state.version + 1, data: p.state };
      L.puts.push(p);
      return ok(J, { ok: true, version: L.state.version });
    },
    learn_bank_counts: (b, J) => ok(J, { "b11-1": 5, "b10-2": 5, "p12-2": 5 }),
    learn_pick: (b, J) => {
      L.picks = [...(L.picks || []), P(b).topic_ids];
      return ok(J, { ok: true, serve_id: "bbbbbbbb-0000-4000-8000-000000000001", question: Q, pool: 5 });
    },
    learn_recent_attempts: (b, J) => ok(J, []),
    caspier_premium_status: (b, J) => ok(J, { active: false }),
    settings_all: (b, J) => ok(J, {}),
    rate_hit: (b, J) => ok(J, { allowed: true }),
  });
  return L;
}

// In-memory twin of RUN_THIS_COACH_IN_SUPABASE.sql (same inputs and outputs).
function installCoach(w, L, clock) {
  const rows = new Map();
  const stats = new Map();
  const calls = [];
  const now = () => clock();
  const bump = (k, n = 1) => stats.set(k, (stats.get(k) || 0) + n);
  const json = (c) => ({ found: true, tg_id: String(c.tg_id), enabled: c.enabled, onboarded: c.onboarded, stopped: c.stopped, admin_blocked: c.admin_blocked, paused_until: c.paused_until, profile: c.profile, state: c.state, ustate: c.ustate, next_at: new Date(c.next_at).toISOString(), ignored: c.ignored, last_sent_at: c.last_sent_at, last_engaged_at: c.last_engaged_at });
  const fresh = (id) => ({ tg_id: String(id), enabled: false, onboarded: false, stopped: false, admin_blocked: false, paused_until: null, profile: {}, state: {}, ustate: {}, next_at: now(), claim_id: null, claim_until: 0, last_sent_at: null, last_engaged_at: null, ignored: 0, sends_total: 0, created_at: new Date(now()).toISOString() });
  const P = (b) => b.p || {};
  let claimSeq = 0;
  Object.assign(w.db.rpc, {
    coach_get: (b, J) => {
      calls.push("get");
      const c = rows.get(String(P(b).tg_id));
      return J(c ? json(c) : { found: false });
    },
    coach_save: (b, J) => {
      calls.push("save");
      const p = P(b);
      const id = String(p.tg_id);
      const c = rows.get(id) || fresh(id);
      rows.set(id, c);
      const was = c.enabled && !c.stopped;
      if (p.profile && typeof p.profile === "object") {
        c.profile = p.profile;
        c.next_at = now();
      }
      if (p.ustate_patch) c.ustate = { ...c.ustate, ...p.ustate_patch };
      if ("onboarded" in p) c.onboarded = !!p.onboarded;
      if ("enabled" in p) {
        c.enabled = !!p.enabled;
        c.next_at = now();
        if (c.enabled) c.stopped = false;
      }
      if ("stopped" in p) c.stopped = !!p.stopped;
      if ("pause_days" in p) {
        c.paused_until = new Date(now() + Math.min(30, Math.max(1, p.pause_days)) * D).toISOString();
        c.next_at = Date.parse(c.paused_until);
        bump("pause");
      }
      if (p.resume) Object.assign(c, { paused_until: null, stopped: false, enabled: true, next_at: now(), ignored: 0 });
      if (p.wake_at) c.next_at = Math.min(now() + 30 * D, Math.max(now(), Date.parse(p.wake_at)));
      if (c.enabled && !c.stopped && !was) bump("optin");
      if (was && !(c.enabled && !c.stopped)) bump("optout");
      return J(json(c));
    },
    coach_touch: (b, J) => {
      calls.push("touch");
      const c = rows.get(String(P(b).tg_id));
      if (!c) return J({ ok: false });
      c.last_engaged_at = new Date(now()).toISOString();
      if (c.ignored > 0) c.next_at = Math.min(c.next_at, now() + 2 * H);
      c.ignored = 0;
      bump("tap");
      return J({ ok: true });
    },
    coach_claim: (b, J) => {
      calls.push("claim");
      const p = P(b);
      const cid = `claim-${++claimSeq}`;
      const due = [...rows.values()]
        .filter((c) => c.enabled && !c.stopped && !c.admin_blocked && c.next_at <= now() && (!c.paused_until || Date.parse(c.paused_until) <= now()) && (!c.claim_until || c.claim_until < now()) && (!p.only || p.only.includes(c.tg_id)))
        .sort((a, b2) => a.next_at - b2.next_at)
        .slice(0, p.limit);
      const out = due.map((c) => {
        c.claim_id = cid;
        c.claim_until = now() + (p.lease_sec || 600) * 1000;
        const m = w.db.members.get(c.tg_id);
        return {
          tg_id: c.tg_id,
          claim_id: cid,
          profile: c.profile,
          state: c.state,
          ustate: c.ustate,
          ignored: c.ignored,
          created_at: c.created_at,
          last_sent_at: c.last_sent_at,
          last_engaged_at: c.last_engaged_at,
          member: m ? { status: m.status, app_access_granted: m.app_access_granted, screening_stage: m.screening_stage, first_name: m.first_name } : null,
          tg_blocked: false,
          pu: PUID,
          learn: L.state.data,
          last_attempt_at: L.lastAttemptAt || null,
          recent: L.attempts.filter((a) => Date.parse(a.at) > (Date.parse(c.state.seenAt || "") || now() - 14 * D)),
        };
      });
      return J({ claim_id: cid, ai_today: stats.get(`ai`) || 0, rows: out });
    },
    coach_commit: (b, J) => {
      calls.push("commit");
      let n = 0;
      for (const it of P(b).items || []) {
        const c = rows.get(String(it.tg_id));
        if (!c || c.claim_id !== it.claim_id) continue;
        if (it.state) c.state = it.state;
        c.next_at = it.next_at ? Date.parse(it.next_at) : it.release ? c.next_at : now() + H;
        if (it.sent) {
          c.last_sent_at = new Date(now()).toISOString();
          c.sends_total++;
        }
        if ("ignored" in it) c.ignored = it.ignored;
        if (it.stop) c.stopped = true;
        c.claim_id = null;
        c.claim_until = 0;
        for (const k of it.stats || []) bump(k);
        n++;
      }
      return J({ ok: true, updated: n });
    },
    coach_admin_stats: (b, J) => {
      const all = [...rows.values()];
      return J({ profiles: all.length, onboarded: all.filter((c) => c.onboarded).length, opted_in: all.filter((c) => c.enabled && !c.stopped && !c.admin_blocked).length, paused: 0, stopped: all.filter((c) => c.stopped).length, blocked: all.filter((c) => c.admin_blocked).length, backing_off: 0, sends_total: all.reduce((s, c) => s + c.sends_total, 0), by_key: Object.fromEntries(stats), today: Object.fromEntries(stats) });
    },
    coach_admin_block: (b, J) => {
      const p = P(b);
      const c = rows.get(String(p.tg_id)) || fresh(p.tg_id);
      rows.set(String(p.tg_id), c);
      c.admin_blocked = !!p.blocked;
      return J({ ok: true, tg_id: String(p.tg_id), blocked: !!p.blocked });
    },
    coach_purge: (b, J) => J({ ok: true, deleted: 0 }),
  });
  return { rows, stats, calls };
}

let clockOffset = 0;
const realNow = Date.now.bind(Date);
function setClock(ms) {
  clockOffset = ms - realNow();
  Date.now = () => realNow() + clockOffset;
}
test.after(() => {
  Date.now = realNow;
});

async function world(opts = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, ...opts });
  globalThis.fetch = w.mockFetch;
  w.mods = mods;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  w.db.members.set("5151", member("5151", { first_name: "نوید" })); // verified, no access
  return w;
}
const msg = (from, text) => ({
  update_id: Math.floor(Math.random() * 1e9),
  message: { message_id: Math.floor(Math.random() * 1e6), chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "سارا" }, date: Math.floor(Date.now() / 1000), text },
});
const press = (from, data, messageId = 77) => ({
  update_id: Math.floor(Math.random() * 1e9),
  callback_query: { id: `cb${Math.random()}`, from: { id: Number(from), first_name: "سارا" }, data, message: { message_id: messageId, chat: { id: Number(from), type: "private" } } },
});
async function send(w, update) {
  const r = await w.webhook(update);
  assert.equal(r.status, 200);
  await w.settle();
}
async function cron(w, label = "bot:coach-cron") {
  const before = w.invocations.length;
  await w.run(label, async () => {
    await w.mods.bot.default.scheduled({ cron: CRON, scheduledTime: Date.now() }, w.env, w.ctx);
    await w.settle();
  });
  return w.invocations[before];
}
const outs = (w) => w.T.calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").map((c) => c.body);
const lastOut = (w) => outs(w).at(-1);
const buttons = (m) => (m?.reply_markup?.inline_keyboard || []).flat();
const findBtn = (m, re) => buttons(m).find((b) => re.test(b.text));

test("safe no-op without the coach tables: cron makes one call and sends nothing; /coach says «به‌زودی»; no invitation", async () => {
  setClock(THU_0805);
  const w = await world();
  installLearning(w, S0());
  const inv = await cron(w);
  assert.equal(inv.count, 1, "one coach_claim call (404) and nothing else");
  assert.equal(w.T.sent.length, 0);
  const inv2 = await cron(w);
  assert.equal(inv2.count, 0, "the missing tables are remembered for a while");
  await send(w, msg(UID, "/coach"));
  assert.match(lastOut(w).text, /به‌زودی/);
  const n = outs(w).length;
  await send(w, msg(UID, "/menu"));
  assert.equal(outs(w).length, n + 1, "only the menu, no invitation");
  assert.ok(findBtn(lastOut(w), /مربی من/), "home menu has the coach row");
  await send(w, msg("111", "/coachadmin"));
  assert.match(lastOut(w).text, /RUN_THIS_COACH_IN_SUPABASE\.sql/);
});

test("invitation: at most one per access holder, only after /menu; non-members of the coach get nothing from cron", async () => {
  setClock(THU_0805);
  const w = await world();
  const L = installLearning(w, S0());
  const K = installCoach(w, L, () => Date.now());
  await send(w, msg(UID, "/menu"));
  const inv = outs(w).filter((m) => /مربی کاسپیر کنارت باشه/.test(m.text));
  assert.equal(inv.length, 1, "one invitation");
  await send(w, msg(UID, "/menu"));
  await send(w, msg(UID, "/menu"));
  assert.equal(outs(w).filter((m) => /مربی کاسپیر کنارت باشه/.test(m.text)).length, 1, "never twice");
  assert.ok(K.rows.get(UID).ustate.invitedAt);
  assert.equal(K.rows.get(UID).enabled, false);
  // the no-access member gets no invitation
  await send(w, msg("5151", "/menu"));
  assert.equal(outs(w).filter((m) => String(m.chat_id) === "5151" && /مربی/.test(m.text)).length, 0);
  // cron: invited but not opted in → nothing
  const before = w.T.sent.length;
  await cron(w);
  assert.equal(w.T.sent.length, before);
  // declining keeps the coach quiet and remembers it
  const no = findBtn(inv[0], /فعلاً نه/);
  await send(w, press(UID, no.callback_data));
  assert.ok(K.rows.get(UID).ustate.declinedAt);
});

test("/coach onboarding → opt-in → morning plan from the cron with real numbers, signed buttons, typing-free", async () => {
  setClock(T("2026-12-03T04:00:00Z")); // 07:30 Tehran
  const w = await world();
  const L = installLearning(w, S0());
  const K = installCoach(w, L, () => Date.now());
  await send(w, msg(UID, "/coach"));
  let m = lastOut(w);
  assert.match(m.text, /هدفت چیه/);
  await send(w, press(UID, findBtn(m, /کنکور/).callback_data));
  m = lastOut(w);
  await send(w, press(UID, findBtn(m, /^۲ ساعت/).callback_data));
  m = lastOut(w);
  await send(w, press(UID, findBtn(m, /^۸:۰۰/).callback_data));
  m = lastOut(w);
  await send(w, press(UID, findBtn(m, /^۲۱:۰۰/).callback_data));
  m = lastOut(w);
  await send(w, press(UID, findBtn(m, /زیست/).callback_data));
  m = lastOut(w);
  assert.ok(findBtn(m, /✅ 🧬 زیست/), "toggle shows the selection");
  await send(w, press(UID, findBtn(m, /ادامه/).callback_data));
  m = lastOut(w);
  assert.match(m.text, /برنامهٔ صبح: ۸:۰۰/);
  await send(w, press(UID, findBtn(m, /آره/).callback_data));
  const c = K.rows.get(UID);
  assert.equal(c.enabled, true);
  assert.equal(c.onboarded, true);
  assert.deepEqual(c.profile.weak, ["biology"]);
  assert.equal(c.profile.mins, 120);
  assert.match(lastOut(w).text, /مربی فعال است/);
  // 07:30: due now (profile saved) but too early → nothing sent, next look at 08:00
  const sent0 = w.T.sent.length;
  await cron(w);
  assert.equal(w.T.sent.length, sent0);
  assert.equal(new Date(K.rows.get(UID).next_at).toISOString(), "2026-12-03T04:30:00.000Z");
  // 08:05
  setClock(THU_0805);
  await cron(w);
  const plan = w.T.sent.at(-1);
  assert.equal(plan.chat_id, UID);
  assert.match(plan.text, /برنامهٔ امروز \(۱۲۰ دقیقه\)/);
  assert.match(plan.text, /«تنظیم عصبی» \(تسلط فعلی ۴۱٪\)/, "the weakest biology chapter with its real mastery");
  assert.match(plan.text, /پیوستگی فعلی: ۴ روز/);
  for (const b of buttons(plan)) assert.ok(b.callback_data.length <= 64 && b.callback_data.startsWith("x.c"), b.callback_data);
  assert.equal(K.stats.get("send:morning"), 1);
  // the same tick again → nothing (not due)
  await cron(w);
  assert.equal(w.T.sent.filter((s) => s.chat_id === UID && /برنامهٔ امروز/.test(s.text)).length, 1);

  // buttons: quiz the topic → practice question restricted to that chapter
  await send(w, press(UID, findBtn(plan, /شروع/).callback_data));
  assert.deepEqual(L.picks.at(-1), ["b11-1"]);
  assert.ok(K.stats.get("tap") >= 1, "a tap counts as a reaction");
  assert.match(lastOut(w).text, /سؤال سیناپس/);
  // snooze 2 h → next look in 2 h
  await send(w, press(UID, findBtn(plan, /دو ساعت/).callback_data));
  assert.ok(Math.abs(K.rows.get(UID).next_at - (Date.now() + 2 * H)) < 5000);
  // done today → next look tomorrow morning
  await send(w, press(UID, findBtn(plan, /امروز خوندم/).callback_data));
  assert.equal(K.rows.get(UID).ustate.doneDay, "2026-12-03");
  assert.equal(new Date(K.rows.get(UID).next_at).toISOString(), "2026-12-04T04:30:00.000Z");
  assert.ok(w.T.answers.some((a) => /امروز دیگر پیامی نمی‌فرستم/.test(a.text || "")));
});

test("evening streak-saver, weekly streak freeze (once a week), pause / stop / resume", async () => {
  setClock(T("2026-12-03T17:40:00Z")); // 21:10 Tehran, studied yesterday, not today
  const w = await world();
  const L = installLearning(w, S0());
  const K = installCoach(w, L, () => Date.now());
  w.db.rpc.coach_save({ p: { tg_id: UID, profile: { morning: 8, evening: 21 }, enabled: true, onboarded: true } }, (x) => x);
  await cron(w);
  const ev = w.T.sent.at(-1);
  assert.match(ev.text, /پیوستگی ۴ روزه‌ات امشب تمام می‌شود/);
  const fr = findBtn(ev, /فریز/);
  assert.ok(fr);
  await send(w, press(UID, fr.callback_data));
  assert.equal(L.state.data.lastDay, "2026-12-03", "today kept without counting as studied");
  assert.equal(L.state.data.streak.current, 4);
  assert.equal(K.rows.get(UID).ustate.freezeWeek, "2026-11-28");
  await send(w, press(UID, fr.callback_data));
  assert.match(w.T.answers.at(-1).text, /قبلاً استفاده/);
  assert.equal(L.puts.length, 1);
  // pause 3 days
  await send(w, press(UID, findBtn(ev, /مکث/).callback_data));
  assert.ok(Date.parse(K.rows.get(UID).paused_until) > Date.now() + 2 * D);
  const n = w.T.sent.length;
  setClock(T("2026-12-04T04:35:00Z"));
  await cron(w);
  assert.equal(w.T.sent.length, n, "paused: nothing");
  // stop from text, resume with a button
  await send(w, msg(UID, "مربی رو خاموش کن"));
  assert.equal(K.rows.get(UID).stopped, true);
  await send(w, press(UID, findBtn(lastOut(w), /دوباره روشن/).callback_data));
  assert.equal(K.rows.get(UID).stopped, false);
  assert.equal(K.rows.get(UID).paused_until, null);
});

test("free text: «امروز چی بخونم؟» shows the plan, «خسته‌ام» answers kindly with typing — no AI quota spent", async () => {
  setClock(THU_0805);
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const L = installLearning(w, S0());
  installCoach(w, L, () => Date.now());
  let hits = 0;
  w.setGemini((b, J) => {
    hits++;
    return J({ candidates: [{ content: { parts: [{ text: "x" }] } }] });
  });
  await send(w, msg(UID, "امروز چی بخونم؟"));
  assert.match(lastOut(w).text, /برنامهٔ امروز/);
  assert.match(lastOut(w).text, /تنظیم عصبی/);
  assert.ok(findBtn(lastOut(w), /تنظیم مربی/), "not set up yet → offers the coach (on demand only)");
  await send(w, msg(UID, "خسته‌ام"));
  assert.match(lastOut(w).text, /خستگی|خسته|سخت است/);
  assert.ok(w.T.calls.some((c) => c.method === "sendChatAction" && c.body.action === "typing"));
  assert.equal(hits, 0);
});

test("cron batches: 30 opted-in students, AI openers on — every run stays under the 50-subrequest limit, nobody is lost", async () => {
  setClock(THU_0805);
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const L = installLearning(w, S0());
  const K = installCoach(w, L, () => Date.now());
  let ai = 0;
  w.setGemini((b, J) => {
    ai++;
    assert.equal(b.tools, undefined, "tools off for the opener");
    return J({ candidates: [{ content: { parts: [{ text: ai % 2 ? "صبح بخیر؛ امروز با یک قدم کوچک و دقیق شروع کنیم" : "امروز ۵ ساعت با Gemini بخوان" }] } }] });
  });
  for (let i = 0; i < 30; i++) {
    const id = String(7000 + i);
    w.db.members.set(id, member(id, { first_name: `دانش‌آموز${i}`, app_access_granted: true, screening_stage: "admitted" }));
    w.db.rpc.coach_save({ p: { tg_id: id, profile: { morning: 8 }, enabled: true, onboarded: true } }, (x) => x);
  }
  const runs = [];
  for (let k = 0; k < 4; k++) runs.push(await cron(w));
  for (const r of runs) assert.ok(r.count <= 42, `run used ${r.count} subrequests`);
  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT);
  const got = new Set(w.T.sent.filter((s) => /برنامهٔ امروز/.test(s.text)).map((s) => s.chat_id));
  assert.equal(got.size, 30, "everyone got exactly today's plan across the runs");
  assert.equal(w.T.sent.filter((s) => /برنامهٔ امروز/.test(s.text)).length, 30, "nobody twice");
  assert.ok(runs[0].count >= 20, "a run uses its budget");
  // validated opener: the good one is used, the bad one (numbers + provider name) falls back to the template
  for (const s of w.T.sent) assert.ok(!/gemini|google|گوگل/i.test(s.text), s.text);
  assert.ok(w.T.sent.some((s) => s.text.startsWith("🧭 صبح بخیر؛ امروز با یک قدم کوچک")));
  assert.ok(K.stats.get("ai_fallback") >= 1);
  assert.ok(!w.T.sent.some((s) => /۵ ساعت/.test(s.text)));
});

test("COACH_ENABLED=0 → the cron does nothing; =admins → only admins are claimed and see the coach", async () => {
  setClock(THU_0805);
  let w = await world({ env: { COACH_ENABLED: "0" } });
  let L = installLearning(w, S0());
  let K = installCoach(w, L, () => Date.now());
  w.db.rpc.coach_save({ p: { tg_id: UID, profile: {}, enabled: true, onboarded: true } }, (x) => x);
  const r = await cron(w);
  assert.equal(r.count, 0);
  assert.equal(K.calls.filter((c) => c === "claim").length, 0);
  await send(w, msg(UID, "/menu"));
  assert.ok(!findBtn(lastOut(w), /مربی من/));

  w = await world({ env: { COACH_ENABLED: "admins", ADMIN_TELEGRAM_IDS: "111" } });
  L = installLearning(w, S0());
  K = installCoach(w, L, () => Date.now());
  w.db.members.set("111", member("111", { first_name: "ادمین", app_access_granted: true }));
  for (const id of [UID, "111"]) w.db.rpc.coach_save({ p: { tg_id: id, profile: {}, enabled: true, onboarded: true } }, (x) => x);
  await cron(w);
  assert.deepEqual([...new Set(w.T.sent.map((s) => s.chat_id))], ["111"]);
});

test("blocked bot / lost access: the coach stops itself; /coachadmin stats + block for admins only", async () => {
  setClock(THU_0805);
  const w = await world({ env: { ADMIN_TELEGRAM_IDS: "111" } });
  const L = installLearning(w, S0());
  const K = installCoach(w, L, () => Date.now());
  w.db.members.set("8001", member("8001", { app_access_granted: true }));
  w.db.members.set("8002", member("8002", { app_access_granted: false }));
  for (const id of [UID, "8001", "8002"]) w.db.rpc.coach_save({ p: { tg_id: id, profile: {}, enabled: true, onboarded: true } }, (x) => x);
  w.T.blocked.add("8001");
  await cron(w);
  assert.equal(K.rows.get("8001").stopped, true, "403 → stopped");
  assert.ok(K.rows.get("8002").next_at > Date.now() + 20 * H, "no access → looked at again tomorrow, nothing sent");
  assert.ok(!w.T.sent.some((s) => s.chat_id === "8002"));
  await send(w, msg(UID, "/coachadmin"));
  assert.match(lastOut(w).text, /فقط برای مدیران/);
  w.db.members.set("111", member("111", { first_name: "ادمین", app_access_granted: true }));
  await send(w, msg("111", "/coachadmin"));
  assert.match(lastOut(w).text, /آمار ۷ روز/);
  assert.match(lastOut(w).text, /morning ۱/);
  await send(w, msg("111", "/coachadmin block 4242"));
  assert.equal(K.rows.get(UID).admin_blocked, true);
});
