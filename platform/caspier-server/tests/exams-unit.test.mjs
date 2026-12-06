// Exams & analytics (worker/parts/64-exams.mjs + the learner-model additions in 57-learn.mjs): pure logic, no network, no database.
// Run: node --test tests/exams-unit.test.mjs   (needs worker/worker.mjs: node tools/build-worker.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as W from '../worker/worker.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'x'.repeat(40);
const q = (topic, extra = {}) => ({ id: 'q-' + Math.random(), topic, concept: 'c-' + topic, subject: 'biology', difficulty: 'medium', mistake_kind: 'conceptual', correct_index: 1, options: ['a', 'b', 'c', 'd'], explanation: 'e', ...extra });

test('Konkur 1405 structure: Sanjesh booklets, geology dropped with math keeping its proportional time', () => {
  const K = W.EX_KONKUR;
  assert.equal(K.source.url, 'https://ana.ir/fa/news/1076547/');
  assert.deepEqual(K.official, { questions: 155, minutes: 180 });
  const n = K.booklets.reduce((s, b) => s + b.parts.reduce((x, p) => x + p.n, 0), 0), m = K.booklets.reduce((s, b) => s + b.minutes, 0);
  assert.equal(n + K.dropped.n, 155);
  assert.equal(m, 45 + 75 + 40);                           // 60 × 30/45 = 40 minutes for math
  assert.equal(K.booklets[2].minutes, Math.round(60 * 30 / 45));
});

test('mock plan: full bank → the full Konkur; a small bank scales EVERY subject by the same factor; empty subjects are dropped', () => {
  const full = W.exMockPlan({ biology: 500, physics: 400, chemistry: 400, math: 400 });
  assert.equal(full.ok, true); assert.equal(full.full, true); assert.equal(full.totalQ, 140); assert.equal(full.totalMin, 160);
  const small = W.exMockPlan({ biology: 90, physics: 15, chemistry: 70, math: 60 });     // physics: 15/30 = 0.5 is the smallest ratio
  assert.equal(small.scale, 0.5);
  const n = Object.fromEntries(small.booklets.flatMap((b) => b.parts.map((p) => [p.subject, p.n])));
  assert.deepEqual(n, { biology: 22, physics: 15, chemistry: 17, math: 15 });
  assert.equal(small.booklets.find((b) => b.key === 'b2').minutes, Math.round(75 * 32 / 65));
  const noMath = W.exMockPlan({ biology: 200, physics: 200, chemistry: 200, math: 0 });
  assert.deepEqual(noMath.dropped, ['math']); assert.equal(noMath.booklets.length, 2);
  const mini = W.exMockPlan({ biology: 500, physics: 400, chemistry: 400, math: 400 }, 'mini');
  assert.equal(mini.size, 'mini'); assert.equal(mini.booklets[0].parts[0].n, 15);
  assert.equal(W.exMockPlan({}).ok, false);
});

test('mock token: signed, tamper-proof; sealed final paper: encrypted, rubric unreadable without the key', async () => {
  const t = await W.exSign(SECRET, { v: 1, u: 'user-1', b: [] });
  assert.deepEqual(await W.exVerify(SECRET, t), { v: 1, u: 'user-1', b: [] });
  const [body, sig] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ v: 1, u: 'user-2', b: [] })).toString('base64url');
  assert.equal(await W.exVerify(SECRET, forged + '.' + sig), null);
  assert.equal(await W.exVerify('y'.repeat(40), t), null);
  const sealed = await W.exSeal(SECRET, { paper: [{ rubric: [{ point: 'نکتهٔ محرمانه' }] }] });
  assert.ok(!Buffer.from(sealed.split('.')[1], 'base64url').toString('utf8').includes('محرمانه'));
  assert.equal((await W.exOpen(SECRET, sealed)).paper[0].rubric[0].point, 'نکتهٔ محرمانه');
  assert.equal(await W.exOpen('z'.repeat(40), sealed), null);
  assert.equal(body.length > 5, true);
});

test('mock score: −1/3 negative marking per subject, coefficient-weighted total', () => {
  const sc = (n, correct, blank) => ({ n, correct, blank });
  const r = W.exMockScore([{ subject: 'biology', sc: sc(45, 30, 6) }, { subject: 'math', sc: sc(30, 10, 20) }]);
  const bio = r.subjects.find((x) => x.subject === 'biology'), math = r.subjects.find((x) => x.subject === 'math');
  assert.equal(bio.wrong, 9); assert.equal(bio.konkurPct, Math.round((90 - 9) / 135 * 1000) / 10);
  assert.equal(math.konkurPct, Math.round((30 - 0) / 90 * 1000) / 10);
  assert.equal(r.weightedPct, Math.round((4 * bio.konkurPct + 2 * math.konkurPct) / 6 * 10) / 10);
});

test('تراز تخمینی: Sanjesh z-score scale over the pool; hidden while the pool is small; rank band only for a large pool', () => {
  const subjects = [{ subject: 'biology', konkurPct: 60 }, { subject: 'physics', konkurPct: 20 }];
  assert.equal(W.exTaraz(subjects, { n: 3 }).ok, false);
  const pool = { n: 40, subjects: { biology: { n: 40, mean: 40, sd: 20 }, physics: { n: 40, mean: 20, sd: 10 } }, below: 30 };
  const t = W.exTaraz(subjects, pool);
  assert.equal(t.ok, true); assert.equal(t.estimate, true); assert.match(t.label, /تخمینی/);
  assert.equal(t.bySubject.find((x) => x.subject === 'biology').taraz, 6000);
  assert.equal(t.bySubject.find((x) => x.subject === 'physics').taraz, 5000);
  assert.equal(t.taraz, Math.round((4 * 6000 + 2 * 5000) / 6));
  assert.equal(W.exRankBand(pool).ok, false);                  // 40 < 50
  const big = W.exRankBand({ n: 200, below: 190 });
  assert.equal(big.ok, true); assert.equal(big.band, '۵٪ برتر');
});

test('strategy coach: negative marking, unused risk, slow questions, fatigue and booklet order come from the numbers', () => {
  const items = (spec) => spec.map(([c, p, s]) => ({ correct: !!c, picked: !!p, sec: s }));
  const s = W.exStrategy([
    { subject: 'biology', booklet: 'b1', minutes: 45, items: items([[1, 1, 40], [1, 1, 50], [1, 1, 45], [1, 1, 60], [1, 1, 55], [0, 1, 200], [0, 1, 230], [0, 1, 210], [0, 1, 190], [0, 1, 220]]) },
    { subject: 'physics', booklet: 'b2', minutes: 75, items: items([[1, 1, 60], [1, 1, 60], [1, 1, 60], [1, 1, 60], [1, 1, 60], [1, 1, 60], [0, 0, null], [0, 0, null]]) },
    { subject: 'chemistry', booklet: 'b2', minutes: 75, items: items([[1, 1, 200], [0, 1, 300], [1, 1, 200], [0, 1, 250]]) },
  ], { b1: 1000, b2: 4400 });
  const kinds = s.tips.map((t) => t.kind);
  assert.ok(kinds.includes('time'), JSON.stringify(s.tips));
  assert.ok(kinds.includes('order'));
  assert.ok(s.tips.every((t) => !/[0-9]/.test(t.text)), 'Persian digits only');
  const bio = s.metrics.find((m) => m.subject === 'biology');
  assert.equal(bio.wrong, 5); assert.equal(bio.acc1, 100); assert.equal(bio.acc2, 0);
  const risky = W.exStrategy([{ subject: 'math', booklet: 'b3', minutes: 40, items: items([[0, 1, 30], [0, 1, 30], [0, 1, 30], [1, 1, 30], [0, 1, 30], [1, 1, 30]]) }], {});
  assert.equal(risky.tips[0].kind, 'skip');
});

test('learner model: Elo ability per chapter + analytics counters (speed, hour, careless vs gap, blanks)', () => {
  const S = W.learnState(null), now = Date.parse('2026-12-05T08:00:00Z');   // 11:30 Tehran
  const t = 'گوارش و جذب مواد';
  W.learnApply(S, q(t, { difficulty: 'hard' }), { correct: true, conf: 'sure', picked: 1, mode: 'practice', elapsedMs: 42000, now });
  assert.ok(S.ability.t[t][0] > 1500 && S.ability.all[0] > 1500);
  assert.deepEqual(S.stats.d['2026-12-05'], [1, 1, 42, 1]);
  assert.deepEqual(S.stats.h[11], [1, 1]);
  assert.deepEqual(S.stats.s.biology, [1, 1, 42, 1]);
  for (let i = 0; i < 3; i++) W.learnApply(S, q(t), { correct: true, conf: 'think', picked: 1, mode: 'practice', elapsedMs: 20000, now });
  W.learnApply(S, q(t), { correct: false, conf: 'think', picked: 0, mode: 'practice', elapsedMs: 20000, now });   // 4/4 before → careless
  W.learnApply(S, q('تبادلات گازی'), { correct: false, conf: 'guess', picked: 0, mode: 'practice', elapsedMs: 20000, now });   // new concept → gap
  W.learnApply(S, q(t), { correct: false, conf: 'think', picked: null, mode: 'exam', now });   // blank
  assert.deepEqual(S.stats.e, { careless: 1, gap: 1, blank: 1 });
  const again = W.learnState(JSON.parse(JSON.stringify(S)));
  assert.deepEqual(again.stats, S.stats); assert.deepEqual(again.ability, S.ability);
  const bad = W.learnState({ stats: { d: { 'x': 1, '2026-01-01': ['9', -3] }, h: 'no', s: { 'Bad Key': [1] }, e: { careless: -4 } }, ability: { all: [99999, 'a'], t: { a: [1] } } });
  assert.deepEqual(bad.stats.d, { '2026-01-01': [9, 0, 0, 0] }); assert.equal(bad.stats.h.length, 24); assert.deepEqual(bad.stats.s, {});
  assert.equal(bad.ability.all[0], 2400); assert.deepEqual(bad.ability.t.a, [600, 0]);
});

test('analytics view, week comparison, best hour, adaptive target and spaced-repetition plan', () => {
  const S = W.learnState(null), now = Date.parse('2026-12-05T08:00:00Z');
  const t = 'گوارش و جذب مواد';
  for (let i = 0; i < 10; i++) W.learnApply(S, q(t, { concept: 'k' + (i % 3) }), { correct: i % 2 === 0, conf: 'think', picked: i % 2 === 0 ? 1 : 0, mode: 'practice', elapsedMs: 30000, now });
  for (let i = 0; i < 4; i++) W.learnApply(S, q(t), { correct: true, conf: 'think', picked: 1, mode: 'practice', elapsedMs: 30000, now: now - 8 * 864e5 });
  const a = W.exAnalytics(S, { now, days: 28 });
  assert.equal(a.timeline.length, 28); assert.equal(a.timeline[27].day, '2026-12-05'); assert.equal(a.timeline[27].n, 10);
  assert.equal(a.mastery[0].subject, 'biology'); assert.equal(a.mastery[0].chapters[0].title, t);
  assert.equal(a.week.this.n, 10); assert.equal(a.week.last.n, 4); assert.equal(a.week.deltaAcc, 50 - 100);
  assert.equal(a.bestHour.h, 11);
  const tg = W.exTarget(S, t);
  assert.equal(tg.rating, tg.theta - 150);
  const plan = W.exReviewPlan(S, now + 2 * 864e5);
  assert.equal(plan.books[0].subject, 'biology'); assert.ok(plan.dueTotal >= 1);
  assert.ok(W.exDueConcept(S, t, now + 2 * 864e5));
  assert.ok(W.exStrategyFromState(S).length >= 1);
});

test('school finals: official blueprint (oerp.ir 1404-1405), marks split ≤ 2 per question, short paper = half marks', () => {
  const p = W.exFinalPlan('112211', 'first');
  assert.equal(p.ok, true); assert.equal(p.total, 20);
  assert.ok(p.parts.every((x) => x.questions.every((m) => m > 0 && m <= 2)));
  assert.equal(p.parts.reduce((s, x) => s + x.questions.reduce((a, m) => a + m, 0), 0), 20);
  assert.equal(W.exFinalPlan('112211', 'first', 'short').total, 10);
  assert.equal(W.exFinalPlan('112244', 'first').parts.length, 3);
  assert.equal(W.exFinalPlan('999999', 'first').ok, false);
  assert.equal(W.exFinalPlan('112244', 'final').ok, false);   // the official guide has no final-term row for this book
  const paper = W.exFinalValidate(p, { questions: p.parts.flatMap((x) => x.questions.map((m) => ({ chapter: x.chapter, marks: m, text: 'متن یک سؤال تشریحی آزمایشی', answer: 'پاسخ کامل', rubric: [{ point: 'نکته‌ی اول', marks: m * 2 }] }))) });
  assert.equal(paper.length, p.nQuestions);
  assert.ok(paper.every((x) => Math.abs(x.rubric.reduce((s, r) => s + r.marks, 0) - x.marks) < 1e-9), 'rubric rescaled to the marks');
  const sc = W.exFinalScore(paper, { items: [{ i: 0, score: 99, feedback: 'خوب' }, { i: 1, score: 0.3, feedback: 'نیمه' }] });
  assert.equal(sc.items[0].score, paper[0].marks); assert.equal(sc.items[1].score, 0.25); assert.equal(sc.estimate, true);
  assert.equal(sc.outOf20, Math.round((paper[0].marks + 0.25) / 20 * 20 * 4) / 4);
});

test('EX_FINALS is in sync with data/curriculum (blueprints + books + toc)', () => {
  const bp = JSON.parse(fs.readFileSync(path.join(root, 'data/curriculum/blueprints-1404-1405.json'), 'utf8'));
  const books = new Set(bp.rows.map((r) => r.book));
  assert.deepEqual(W.EX_FINALS.books.map((b) => b.code).sort(), [...books].sort());
  for (const r of bp.rows) {
    const b = W.EX_FINALS.books.find((x) => x.code === r.book), row = b.terms[r.term].find((x) => x[0] === r.chapter);
    assert.ok(row, r.book + ' ' + r.term + ' ' + r.chapter); assert.equal(row[1], r.marks);
  }
  assert.equal(W.EX_FINALS.source.year, bp.source.academic_year);
  const toc = fs.readFileSync(path.join(root, 'data/curriculum/toc-1405.txt'), 'utf8');
  for (const b of W.EX_FINALS.books) for (const [n, title] of b.chapters) assert.ok(toc.includes('C ' + n + ' | ' + title + ' |'), b.code + ' chapter ' + n);
});

test('the bot copy of the analytics helpers (exams_bot.js) is verbatim', () => {
  const bot = fs.readFileSync(path.join(root, '../../cloudflare_workers/_work/exams_bot.js'), 'utf8');
  const src = fs.readFileSync(path.join(root, 'worker/parts/64-exams.mjs'), 'utf8');
  const fn = (text, name) => { const i = text.indexOf('function ' + name + '('); assert.ok(i >= 0, name); const j = text.indexOf('\n}\n', i); return text.slice(i, j + 2); };
  for (const name of ['exCauses', 'exBestHour', 'exWeekCompare', 'exAbilityLabel']) assert.equal(fn(bot, name), fn(src, name), name + ' drifted');
});
