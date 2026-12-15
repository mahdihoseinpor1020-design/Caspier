// The wellbeing engine (wellbeing_core.js): pulses, burnout signals from REAL study data, the plan factor, the toolkit.
// Run: node --test wellbeing.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const W = new Function(fs.readFileSync(new URL("./wellbeing_core.js", import.meta.url), "utf8") + "\nreturn {wbPulses,wbAddPulse,wbSignals,wbAssess,wbBreathPlan,wbBreathText,wbExamText,wbWorryText,wbCalmMock,wbShareCard,wbDay,wbAddDay,WB_BREATH,WB_HELP_LINE};")();

const NOW = Date.parse("2026-12-09T09:00:00Z");
const TODAY = W.wbDay(NOW);
const day = (n) => W.wbAddDay(TODAY, -n);
const stateWith = (perDay, hours) => {
  const d = {};
  perDay.forEach((n, i) => { if (n) d[day(perDay.length - 1 - i)] = [n, Math.round(n * 0.7), n * 60, n]; });
  return { stats: { d, h: hours || Array.from({ length: 24 }, (_, h) => (h >= 15 && h <= 21 ? [10, 7] : [0, 0])) } };
};
const pulses = (ms, es) => ms.map((m, i) => ({ d: day(ms.length - 1 - i), m, e: es ? es[i] : 3 }));

test("W1 pulses: only 1..5 integers, one per day (the newest wins), last 30 days, junk dropped", () => {
  const p = W.wbPulses([{ d: "2026-12-01", m: 3, e: 3 }, { d: "2026-12-01", m: 2, e: 2 }, { d: "bad", m: 3, e: 3 }, { d: "2026-12-02", m: 9, e: 3 }, { d: "2026-12-03", m: "4", e: "5" }, null, 7]);
  assert.deepEqual(p, [{ d: "2026-12-01", m: 2, e: 2 }, { d: "2026-12-03", m: 4, e: 5 }]);
  const many = Array.from({ length: 45 }, (_, i) => ({ d: day(44 - i), m: 3, e: 3 }));
  assert.equal(W.wbPulses(many).length, 30);
  assert.equal(W.wbAddPulse([], { m: 0, e: 3 }, NOW), null);
  assert.equal(W.wbAddPulse([], { m: 3.5, e: 3 }, NOW), null);
  const a = W.wbAddPulse([{ d: TODAY, m: 1, e: 1 }], { m: 4, e: 4 }, NOW);
  assert.deepEqual(a, [{ d: TODAY, m: 4, e: 4 }], "same day is replaced");
});

test("W2 the plan factor follows today's pulse; no pulse → unchanged", () => {
  const f = (m, e) => W.wbAssess({ pulses: [{ d: TODAY, m, e }], S: stateWith([30, 30, 30, 30, 30, 30, 30]), now: NOW, mins: 120 });
  assert.equal(f(1, 1).factor, 0.4);
  assert.equal(f(1, 1).micro, true, "a very bad day becomes the 10-minute day");
  assert.equal(f(2, 2).factor, 0.6);
  assert.equal(f(2, 2).micro, false);
  assert.equal(f(3, 3).factor, 1);
  assert.equal(f(5, 5).factor, 1.1);
  assert.equal(f(2, 2).effMins, 70, "120 × 0.6 = 72 → rounded to 5, never under 20");
  assert.equal(W.wbAssess({ pulses: [], S: stateWith([]), now: NOW, mins: 90 }).factor, 1);
  assert.equal(W.wbAssess({ pulses: [], S: stateWith([]), now: NOW, mins: 30 }).effMins, 30);
});

test("W3 burnout is read from REAL data: a sudden load jump + low mood → watch/high with plain reasons", () => {
  const S = stateWith([10, 10, 10, 10, 10, 10, 10, 60, 60, 70, 60, 65, 60, 70]);
  const a = W.wbAssess({ pulses: pulses([2, 2, 3, 2, 2]), S, now: NOW, mins: 120 });
  assert.ok(["watch", "high"].includes(a.burnout.level), a.burnout.level);
  assert.ok(a.burnout.reasons.some((r) => /حجم درس/.test(r)));
  assert.ok(a.trendFactor < 1);
});

test("W4 no rest for 12+ days with a low mood → high; a rest day breaks the run", () => {
  const busy = stateWith(Array.from({ length: 14 }, () => 40));
  const hi = W.wbAssess({ pulses: pulses([2, 2, 2, 2, 2, 2]), S: busy, now: NOW, mins: 120 });
  assert.equal(hi.burnout.level, "high");
  assert.ok(hi.factor <= 0.7 && hi.trendFactor === 0.75);
  const rest = stateWith([40, 40, 40, 40, 40, 40, 0, 40, 40, 40, 40, 40, 40, 40]);
  assert.ok(W.wbSignals(rest, NOW).run < 12);
});

test("W5 a healthy week is left alone (no false alarms)", () => {
  const S = stateWith([30, 35, 0, 30, 32, 30, 0, 31, 30, 0, 33, 30, 34, 0]);
  const a = W.wbAssess({ pulses: pulses([4, 3, 4, 4, 3, 4], [4, 3, 4, 3, 4, 4]), S, now: NOW, mins: 120 });
  assert.equal(a.burnout.level, "none");
  assert.deepEqual(a.burnout.reasons, []);
  assert.equal(a.support, false);
  assert.equal(a.trendFactor, 1);
});

test("W6 a long low stretch points to people (counselor line), never to a label", () => {
  const a = W.wbAssess({ pulses: pulses([2, 1, 2, 2, 1, 2, 2]), S: stateWith([20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20]), now: NOW, mins: 90 });
  assert.equal(a.support, true);
  assert.ok(a.advice.some((x) => /۱۴۸۰/.test(x)));
  assert.ok(!JSON.stringify(a).match(/افسرد|اختلال|بیمار|تشخیص/), "no diagnosis words");
});

test("W7 withdrawal: was studying, stopped for 3 days and feels low → watch", () => {
  const S = stateWith([30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 0, 0, 0]);
  const a = W.wbAssess({ pulses: [{ d: day(1), m: 2, e: 2 }], S, now: NOW, mins: 90 });
  assert.ok(a.burnout.reasons.some((r) => /کنار گذاشتی/.test(r)));
});

test("W8 breathing plan: whole cycles, timeline adds up, bounds are clamped", () => {
  for (const k of Object.keys(W.WB_BREATH)) {
    const p = W.wbBreathPlan(k, 60);
    const cyc = W.WB_BREATH[k].steps.reduce((a, s) => a + s[1], 0);
    assert.equal(p.total, p.cycles * cyc);
    assert.equal(p.timeline.length, p.cycles * W.WB_BREATH[k].steps.length);
    assert.equal(p.timeline.at(-1).at + p.timeline.at(-1).secs, p.total);
    assert.ok(p.total >= 20 && p.total <= 700);
  }
  assert.equal(W.wbBreathPlan("nope", 60).key, "box");
  assert.ok(W.wbBreathPlan("box", 100000).total <= 700);
  assert.ok(W.wbBreathPlan("box", 1).cycles >= 1);
  assert.match(W.wbBreathText("p478", 60), /۴ ثانیه/);
});

test("W9 exam routines, worry time and the calm mock mode", () => {
  for (const k of ["night", "morning", "during"]) assert.ok(W.wbExamText(k).split("\n").length >= 4);
  assert.match(W.wbWorryText(), /۱۰ دقیقه/);
  const c = W.wbCalmMock(45, 30);
  assert.equal(c.hideCountdown, true);
  assert.deepEqual(c.checkpoints.map((x) => x.atQuestion), [15, 30]);
  assert.equal(c.midBreath.atQuestion, 23);
  assert.equal(W.wbCalmMock(0, 0).questions, 1);
});

test("W10 the share card: nothing the student did not allow; never a diagnosis", () => {
  const a = W.wbAssess({ pulses: [{ d: TODAY, m: 2, e: 2 }], S: stateWith([20, 20, 20, 20, 20, 20, 20]), now: NOW, mins: 90 });
  const off = W.wbShareCard({ name: "سارا", assess: a, signals: a.signals, accuracy: 71.4, weak: ["ترمودینامیک", "ژنتیک"], includeMood: false });
  assert.ok(!/حال امروز/.test(off));
  assert.match(off, /۷۱٪/);
  const on = W.wbShareCard({ assess: a, signals: a.signals, includeMood: true });
  assert.match(on, /حال امروز: بد/);
  assert.match(on, /تشخیص پزشکی یا روان‌شناسی نیست/);
});
