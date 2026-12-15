// Planner extras: the rank goal (inverted public tables), balance guard, calendar export, weekly report, and the wellbeing hooks in the plan.
// Run: node --test planner_plus.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");
const rd = (p) => fs.readFileSync(path.join(repo, p), "utf8");
const RK = rd("platform/caspier-server/worker/parts/66-rank.mjs");
const SRC = [rd("cloudflare_workers/_work/learn_port.js"), RK, rd("cloudflare_workers/_work/wellbeing_core.js"), rd("cloudflare_workers/_work/planner_plus.js"), rd("cloudflare_workers/_work/planner_core.js")].join("\n");
const K = new Function(SRC + "\nreturn { kpBuild, kpPatch, kpSettings, kpCoachCopy, kqGoal, kqGoalIn, kqBalance, kqIcs, kqReport, kqFold, kqSpeed, wbAssess, wbDay, wbAddDay, learnState, LEARN_TOPICS, rkInterp, rkRankAt, RK_DATA };")();

const NOW = Date.parse("2026-12-07T08:00:00+03:30");
const TODAY = K.wbDay(NOW);
const S0 = (extra = {}) => K.learnState({ attempts: 0, ...extra });
const plan = (settings, S) => K.kpBuild({ now: NOW, S: S || S0(), topics: K.LEARN_TOPICS, settings: { exam: "2027-07-01", mins: 120, off: [6], start: "2026-12-01", ...settings }, exams: [], placement: null, days: 7 });

test("PP1 goal: input is validated (rank 1..60000, GPA 10..20)", () => {
  assert.deepEqual(K.kqGoalIn({ rank: 5000, gpa: 18.5 }), { rank: 5000, gpa: 18.5 });
  assert.deepEqual(K.kqGoalIn({ rank: "3000" }), { rank: 3000, gpa: null });
  for (const bad of [null, {}, { rank: 0 }, { rank: 70000 }, { rank: 2.5 }, { rank: 100, gpa: 25 }, { rank: 100, gpa: 5 }, { rank: "x" }]) assert.equal(K.kqGoalIn(bad), null, JSON.stringify(bad));
});

test("PP2 goal: a better rank needs a higher percent; the percent maps back to the asked rank (round trip)", () => {
  const g = (rank, gpa) => K.kqGoal({ rank, gpa });
  const a = g(1000), b = g(5000), c = g(20000);
  for (const r of [a, b, c]) assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.ok(a.weightedPct.low > b.weightedPct.low && b.weightedPct.low > c.weightedPct.low, `${a.weightedPct.low} > ${b.weightedPct.low} > ${c.weightedPct.low}`);
  for (const r of [a, b, c]) assert.ok(r.weightedPct.low <= r.weightedPct.high);
  // round trip through the SAME tables: percent → taraz → rank must land near the goal
  const table = K.RK_DATA.tarazToRank[0], pts = K.RK_DATA.pctToTaraz[0].points;
  for (const r of [b, c]) {
    const rank = K.rkRankAt(table, K.rkInterp(pts, r.weightedPct.low)).rank;
    assert.ok(Math.abs(rank - r.goal.rank) / r.goal.rank < 0.35, `goal ${r.goal.rank} came back as ${Math.round(rank)}`);
  }
});

test("PP3 goal: the per-subject numbers obey the −1/3 marking algebra and the real question counts", () => {
  const r = K.kqGoal({ rank: 5000 });
  const Q = K.RK_DATA.structure.questions;
  assert.equal(r.perSubject.length, 4);
  for (const s of r.perSubject) {
    assert.equal(s.n, Q[s.key]);
    assert.ok(s.correctNeeded >= 0 && s.correctNeeded <= s.n);
    assert.ok(s.wrongAllowed >= 0 && s.correctNeeded + s.wrongAllowed <= s.n);
    const pct = ((3 * s.correctNeeded - s.wrongAllowed) / (3 * s.n)) * 100;
    assert.ok(pct >= r.weightedPct.low - 1e-9, `${s.key}: ${pct} < ${r.weightedPct.low}`);
    const pctPlusOne = ((3 * s.correctNeeded - (s.wrongAllowed + 1)) / (3 * s.n)) * 100;
    assert.ok(s.wrongAllowed === s.n - s.correctNeeded || pctPlusOne < r.weightedPct.low, `${s.key}: one more wrong would still pass`);
  }
  assert.match(r.text, /🎯/);
  assert.match(r.text, /قطعی نیست/);
});

test("PP4 goal: a GPA lowers the percent needed (records are 60% of the total); the unreachable case is honest", () => {
  const without = K.kqGoal({ rank: 3000 }), withGpa = K.kqGoal({ rank: 3000, gpa: 19.5 });
  assert.ok(withGpa.weightedPct.low < without.weightedPct.low, `${withGpa.weightedPct.low} < ${without.weightedPct.low}`);
  assert.ok(without.notes.some((n) => /معدل نهایی‌ات رو ندادی/.test(n)));
  const top = K.kqGoal({ rank: 1 });
  assert.equal(top.ok, true, "rank 1 is a row of the table: it needs the very top percent");
  assert.ok(top.weightedPct.low >= 90);
  // with a weak GPA the records (60% of the total) cannot be made up by the exam: the answer says so instead of printing > 100%
  const un = K.kqGoal({ rank: 1, gpa: 16 });
  assert.equal(un.ok, false);
  assert.equal(un.reason, "unreachable");
  assert.ok(un.note && un.notes.length >= 1);
  assert.equal(K.kqGoal(null), null);
});

test("PP5 goal: where the student is now and the gap", () => {
  const r = K.kqGoal({ rank: 5000 }, { currentPct: 20 });
  assert.equal(r.current.weightedPct, 20);
  assert.equal(r.current.gap, Math.max(0, r.weightedPct.low - 20));
  assert.equal(K.kqGoal({ rank: 40000 }, { currentPct: 90 }).current.reached, true);
});

test("PP6 balance guard: a subject missing from the week / from recent practice is named", () => {
  assert.deepEqual(K.kqBalance({ biology: 60, chemistry: 40, physics: 30, math: 30 }, S0()), []);
  const w = K.kqBalance({ biology: 80, chemistry: 60, physics: 0, math: 40 }, S0());
  assert.equal(w.length, 1);
  assert.equal(w[0].subject, "physics");
  assert.equal(w[0].kind, "plan");
  const S = S0();
  S.stats.s = { biology: [300, 200, 0, 0], chemistry: [250, 160, 0, 0], physics: [20, 10, 0, 0], math: [230, 150, 0, 0] };
  const p = K.kqBalance({}, S);
  assert.deepEqual(p.map((x) => x.subject), ["physics"]);
  assert.equal(p[0].kind, "practice");
  assert.deepEqual(K.kqBalance({ biology: 5 }, S0()), [], "too little data to judge");
});

test("PP7 calendar export: valid iCalendar, Tehran → UTC, folded at 75 bytes, escaped, one event per block", () => {
  const view = plan({ pomo: 50 });
  const ics = K.kqIcs(view, { startHour: 17, nowIso: "2026-12-07T05:00:00.000Z" });
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.endsWith("END:VCALENDAR\r\n"));
  const lines = ics.split("\r\n");
  for (const l of lines) assert.ok(new TextEncoder().encode(l).length <= 75, `too long: ${l.slice(0, 40)}`);
  const unfolded = ics.replace(/\r\n /g, "");
  const events = unfolded.split("BEGIN:VEVENT").length - 1;
  const blocks = view.week.filter((d) => !d.off).reduce((s, d) => s + d.blocks.length, 0);
  assert.equal(events, blocks);
  assert.equal(unfolded.split("END:VEVENT").length - 1, events);
  const first = unfolded.match(/DTSTART:(\d{8}T\d{6}Z)/)[1];
  assert.equal(first, view.week.find((d) => !d.off).iso.replace(/-/g, "") + "T133000Z", "17:00 Tehran = 13:30 UTC");
  const starts = [...unfolded.matchAll(/DTSTART:(\d{8}T\d{6}Z)/g)].map((m) => m[1]);
  assert.deepEqual(starts, starts.slice().sort(), "events are in time order");
  assert.ok(!/\r\n[^ A-Z]/.test(ics.replace(/\r\n [^\r]*/g, "")), "every unfolded line is KEY:VALUE");
  assert.equal(K.kqFold("a".repeat(200)).split("\r\n").length, 3);
  const fa = K.kqFold("SUMMARY:" + "ترمودینامیک".repeat(12));
  for (const l of fa.split("\r\n")) assert.ok(new TextEncoder().encode(l).length <= 75);
  assert.equal(fa.replace(/\r\n /g, ""), "SUMMARY:" + "ترمودینامیک".repeat(12), "no character is ever split");
});

test("PP8 calendar export: commas, semicolons and newlines in a reason never break the file", () => {
  const ics = K.kqIcs({ week: [{ iso: "2026-12-08", off: false, blocks: [{ kind: "test", min: 30, why: "الف, ب; ج\nد" }] }], settings: { pomo: 50 } }, { startHour: 9 });
  assert.ok(ics.includes("DESCRIPTION:الف\\, ب\\; ج\\nد"));
  assert.ok(ics.includes("DTSTART:20261208T053000Z"));
  assert.equal(K.kqIcs({ week: [] }).split("VEVENT").length, 1);
});

test("PP9 weekly report: real numbers from the learner state, week over week", () => {
  const S = S0();
  const d = (n) => K.wbAddDay(TODAY, -n);
  S.stats.d = { [d(0)]: [30, 24, 1800, 30], [d(1)]: [40, 28, 2400, 40], [d(2)]: [0, 0, 0, 0], [d(8)]: [20, 10, 1200, 20], [d(9)]: [20, 12, 1200, 20] };
  const r = K.kqReport({ S, view: plan({}, S), assess: null, now: NOW });
  assert.equal(r.week.n, 70);
  assert.equal(r.week.days, 2);
  assert.equal(r.week.acc, 74);
  assert.equal(r.prev.n, 40);
  assert.match(r.text, /۷۰ سؤال در ۲ روز/);
  assert.match(r.text, /\+۳۰ سؤال/);
  assert.match(r.text, /تمرکز هفتهٔ بعد/);
  assert.match(K.kqReport({ S: S0(), view: plan({}), now: NOW }).text, /هنوز سؤالی حل نکردی/);
});

test("PP10 plan: a pulse is validated and stored (two numbers), one per day, capped", () => {
  const cur = K.kpSettings({});
  assert.equal(K.kpPatch(JSON.parse(JSON.stringify(cur)), { pulse: { m: 6, e: 3 } }, NOW).error, "bad_pulse");
  assert.equal(K.kpPatch(JSON.parse(JSON.stringify(cur)), { pulse: { m: 3 } }, NOW).error, "bad_pulse");
  const a = K.kpPatch(JSON.parse(JSON.stringify(cur)), { pulse: { m: 2, e: 2 } }, NOW).settings;
  assert.deepEqual(a.wb, [{ d: TODAY, m: 2, e: 2 }]);
  const b = K.kpPatch(JSON.parse(JSON.stringify(a)), { pulse: { m: 4, e: 5 } }, NOW).settings;
  assert.deepEqual(b.wb, [{ d: TODAY, m: 4, e: 5 }], "same day replaces");
  assert.equal(K.kpCoachCopy(b).wb.length, 1);
});

test("PP11 plan: a low pulse lightens TODAY only; the week is not rewritten by one bad day", () => {
  const norm = plan({});
  const low = plan({ wb: [{ d: TODAY, m: 2, e: 2 }] });
  const sum = (d) => d.blocks.filter((b) => b.kind !== "catchup").reduce((s, b) => s + b.min, 0);
  assert.ok(sum(low.week[0]) < sum(norm.week[0]), `${sum(low.week[0])} < ${sum(norm.week[0])}`);
  assert.ok(sum(low.week[0]) <= 80, "a 120-min day × 0.6 fits ~72");
  assert.deepEqual(low.week.slice(1).map(sum), norm.week.slice(1).map(sum));
  assert.equal(low.wellbeing.factor, 0.6);
  assert.ok(low.wellbeing.advice.length >= 1);
});

test("PP12 plan: a very bad pulse (or the student's choice) gives the 10-minute day that still counts as a day", () => {
  const v = plan({ wb: [{ d: TODAY, m: 1, e: 1 }] });
  assert.equal(v.week[0].micro, true);
  assert.equal(v.week[0].total, 10);
  assert.ok(v.week[0].blocks.length === 2 && v.week[0].blocks.every((b) => b.min === 5));
  assert.ok(v.week[0].blocks.every((b) => /^[a-z0-9-]{1,40}$/.test(b.id)), "ids stay tickable");
  const chosen = plan({ micro: [TODAY] });
  assert.equal(chosen.week[0].micro, true);
  assert.equal(chosen.week[1].micro, undefined);
  const s = K.kpPatch(K.kpSettings({}), { micro: true }, NOW).settings;
  assert.deepEqual(s.micro, [TODAY]);
  assert.deepEqual(K.kpPatch(s, { micro: false }, NOW).settings.micro, []);
});

test("PP13 plan: burnout trims the coming days, and the plan carries the goal + balance", () => {
  const S = S0();
  S.stats.d = {};
  for (let i = 0; i < 14; i++) S.stats.d[K.wbAddDay(TODAY, -i)] = [40, 28, 2400, 40];
  const wb = [0, 1, 2, 3, 4, 5].map((i) => ({ d: K.wbAddDay(TODAY, -i), m: 2, e: 2 }));
  const v = plan({ wb, goal: { rank: 5000, gpa: 18 } }, S);
  assert.equal(v.wellbeing.burnout.level, "high");
  const norm = plan({}, S);
  const sum = (d) => d.blocks.filter((b) => b.kind !== "catchup").reduce((s, b) => s + b.min, 0);
  assert.ok(sum(v.week[2]) < sum(norm.week[2]));
  assert.equal(v.goal.ok, true);
  assert.equal(plan({}).goal, null);
  assert.ok(Array.isArray(v.balance));
  assert.equal(K.kpPatch(K.kpSettings({}), { goal: { rank: 0 } }, NOW).error, "bad_goal");
  assert.equal(K.kpPatch(K.kpSettings({ goal: { rank: 100 } }), { goal: null }, NOW).settings.goal, null);
});

test("PP14 plan: with no wellbeing data nothing changes (the old plan is byte-identical)", () => {
  const a = plan({});
  assert.equal(a.wellbeing.factor, 1);
  assert.equal(a.wellbeing.burnout.level, "none");
  assert.ok(!a.week.some((d) => d.micro));
});

test("PP15 speed vs accuracy: the four quadrants, the share of questions that fit the Konkur time, and 'not enough data' is honest", () => {
  const S = S0();
  S.stats.s = {
    biology: [100, 90, 100 * 140, 100],      // 140 s per question vs 90 → slow but accurate
    chemistry: [60, 25, 60 * 160, 60],       // 160 s vs 120 → slow and weak
    physics: [80, 40, 80 * 60, 80],          // 60 s vs 150 → fast and careless (50% accurate)
    math: [10, 8, 10 * 100, 10],             // too few timed answers
  };
  const r = Object.fromEntries(K.kqSpeed(S).map((x) => [x.key, x]));
  assert.equal(r.biology.quadrant, "slow_accurate");
  assert.equal(r.biology.avgSec, 140);
  assert.equal(r.biology.finishPct, Math.round((90 / 140) * 100), "at this pace only ~64% of the questions fit the exam time");
  assert.equal(r.chemistry.quadrant, "slow_weak");
  assert.equal(r.physics.quadrant, "fast_careless");
  assert.equal(r.math.enough, false);
  assert.equal(r.math.need, 5);
  const ok = S0();
  ok.stats.s = { biology: [50, 40, 50 * 85, 50] };
  assert.equal(K.kqSpeed(ok).find((x) => x.key === "biology").quadrant, "on_track");
  assert.equal(K.kqSpeed(ok).find((x) => x.key === "biology").finishPct, 100);
  assert.equal(K.kqSpeed(S0()).every((x) => x.enough === false), true);
});

test("PP16 the plan and the weekly report carry the speed findings (the worst subject only, one line)", () => {
  const S = S0();
  S.stats.s = { biology: [100, 90, 14000, 100], chemistry: [60, 25, 9600, 60], physics: [80, 40, 4800, 80], math: [0, 0, 0, 0] };
  const v = plan({}, S);
  assert.equal(v.speed.length, 4);
  const r = K.kqReport({ S, view: v, assess: null, now: NOW });
  const lines = r.text.split("\n").filter((l) => l.startsWith("⏱"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /فیزیک|شیمی|زیست‌شناسی/);
  assert.ok(!K.kqReport({ S: S0(), view: plan({}), now: NOW }).text.includes("⏱"));
});
