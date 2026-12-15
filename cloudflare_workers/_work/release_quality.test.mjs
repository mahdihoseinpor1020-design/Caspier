// Release-quality regression tests for the Telegram Bot upgrades (Node 18+ compatible, no node:sqlite).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");

// Load shared pure modules + coach/planner_bot in a single isolated Function scope
const boot = new Function(
  [
    "const SUBJECT_KEYS = ['biology', 'chemistry', 'physics', 'math'];",
    "const LEARN_SUBJECTS = { biology: 'زیست‌شناسی', chemistry: 'شیمی', physics: 'فیزیک', math: 'ریاضی' };",
    "const LEARN_TOPICS = [{ id: 'bio1', subject: 'biology', title: 'یاخته و غشا' }, { id: 'bio2', subject: 'biology', title: 'تنظیم عصبی' }, { id: 'math1', subject: 'math', title: 'حد و پیوستگی' }, { id: 'math2', subject: 'math', title: 'مشتق' }];",
    "const LEARN_TOPIC_BY_ID = new Map(LEARN_TOPICS.map(t => [t.id, t]));",
    "const LEARN_TOPIC_BY_TITLE = new Map(LEARN_TOPICS.map(t => [t.title, t]));",
    "const fa = (n) => String(n).replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);",
    "const learnDayKey = (ms) => { const d = new Date(ms + 210 * 60000); return `${d.getUTCFullYear()}-${d.getUTCMonth()+1}-${d.getUTCDate()}`; };",
    "const learnState = (s) => ({ attempts: 0, correct: 0, streak: { current: 0, best: 0 }, activity: {}, mastery: {}, misses: {}, calib: {}, ...(s || {}) });",
    "const learnAcc = (S) => S.attempts ? Math.round((S.correct / S.attempts) * 100) : null;",
    "const learnWeak = (S) => Object.entries(S.mastery || {}).filter(([, v]) => typeof v === 'number' && v < 80).sort((a, b) => a[1] - b[1]);",
    "const learnSubjectScope = () => SUBJECT_KEYS;",
    "const learnTopicsOf = (subs) => LEARN_TOPICS.filter(t => !subs || subs.includes(t.subject));",
    "const brandSafe = (s) => String(s || '');",
    read("../../platform/caspier-server/worker/parts/57-academic-engine.mjs"),
    read("../../platform/caspier-server/worker/parts/59-priority-infra.mjs"),
    read("./wellbeing_core.js"),
    read("./planner_plus.js"),
    read("./planner_core.js"),
    read("./planner_bot.js"),
    read("./coach.js"),
    "return { wbGentleFollowupMark, wbGentleFollowupDue, wbDetectTilt, wbCalibrateConfidence, acaDiagnosePrerequisites, acaAnalyzeTrap, coachDecide, coachCompose, plannerBotPatch, pqObserve };",
  ].join("\n\n")
);

const B = boot();

test("production deploy workflow is restricted to main, including manual dispatch", () => {
  const workflow = read("../../.github/workflows/deploy-workers.yml");
  assert.match(workflow, /^on:\n  push:\n    branches: \[main\]/m);
  assert.match(workflow, /^  build-and-deploy:\n    if: github\.ref == 'refs\/heads\/main'/m);
});

test("RQ1 coachDecide & coachCompose: gentle follow-up fires once per distress event and never repeats next day", () => {
  const t0 = Date.parse("2026-12-10T10:00:00Z"); // 13:30 Tehran
  const flag = B.wbGentleFollowupMark(t0);
  const now1 = t0 + 21 * 3600e3; // next morning 10:30 Tehran
  const row = {
    profile: { goal: "konkur", mins: 120, morning: 8, evening: 21 },
    ustate: { gentleFollowup: flag },
    state: {},
    learn: { attempts: 10, correct: 6, mastery: { "حد و پیوستگی": 45 } },
    recent: [],
  };
  const d1 = B.coachDecide(row, now1);
  assert.equal(d1.kind, "gentle");
  assert.equal(d1.state.gentleAt, flag.at);

  const msg = B.coachCompose({ ...d1, now: now1 }, "علی", "seed1");
  assert.ok(msg.text.includes("احوالپرسی کوتاه"));
  assert.ok(msg.rows.flat().some((b) => b.a === "wb"));

  // Next day (still within 44h window): must NOT fire gentle again for same flag.at
  const now2 = t0 + 42 * 3600e3;
  const d2 = B.coachDecide({ ...row, state: d1.state }, now2);
  assert.notEqual(d2.kind, "gentle");
});

test("RQ2 coachDecide & coachCompose: real-time tilt + prerequisite + confidence calibration surface in morning/weekly", () => {
  const now = Date.parse("2026-12-11T05:30:00Z"); // Friday 09:00 Tehran
  const row = {
    profile: { goal: "konkur", mins: 120, morning: 8, evening: 21 },
    ustate: {},
    state: {},
    learn: {
      attempts: 20,
      correct: 10,
      mastery: { "حد و پیوستگی": 40, "مشتق": 35 },
      calib: { sure: { total: 8, correct: 3 }, guess: { total: 2, correct: 1 } },
    },
    recent: [
      { topic: "مشتق", concept: "مشتق", correct: false, elapsedMs: 2500, at: now - 30000 },
      { topic: "مشتق", concept: "مشتق", correct: false, elapsedMs: 3100, at: now - 20000 },
      { topic: "مشتق", concept: "مشتق", correct: false, elapsedMs: 3500, at: now - 10000 },
    ],
  };
  const d = B.coachDecide(row, now);
  assert.equal(d.kind, "morning");
  assert.equal(d.tilt.tilted, true);
  const msg = B.coachCompose({ ...d, now }, "سارا", "seed2");
  assert.ok(msg.text.includes("خیلی سریع"));
  assert.ok(msg.rows.flat().some((b) => b.a === "wb"));

  // Weekly report on Friday afternoon includes prerequisite + confidence calibration
  const fri = Date.parse("2026-12-11T16:00:00Z"); // Friday 19:30 Tehran
  const dw = B.coachDecide({ ...row, state: { k: { morning: d.state.k.morning } } }, fri);
  assert.equal(dw.kind, "weekly");
  const wmsg = B.coachCompose({ ...dw, now: fri }, "سارا", "seed3");
  assert.ok(wmsg.text.includes("حد و پیوستگی"));
  assert.ok(wmsg.text.includes("مطمئنم"));
});

test("RQ3 plannerBotPatch supports reminder_hour cleanly", () => {
  const p = B.plannerBotPatch({ hours: 4, weekday: "fri", reminder_hour: 19 }, { on: true });
  assert.equal(p.hours, 4);
  assert.deepEqual(p.off, [6]);
  assert.equal(p.reminderHour, 19);
  assert.equal(p.on, true);
});
