const test = require('node:test'), assert = require('node:assert/strict');
const { kit, DAY, T0 } = require('./util.cjs');

test('correct answer increases concept mastery; incorrect decreases it', () => {
  const k = kit(), A = k.AE.initState();
  const r1 = k.rec(A, 'q-dnas-1', { correct: true });
  assert.ok(r1.mastery.to > r1.mastery.from, JSON.stringify(r1.mastery));
  const r2 = k.rec(A, 'q-dna-1', { correct: false, now: T0 + 60e3 });
  assert.ok(r2.mastery.to < r2.mastery.from, JSON.stringify(r2.mastery));
});

test('difficulty sensitivity: hard correct moves more than easy correct; easy wrong hurts more than hard wrong', () => {
  const k = kit();
  const A = k.AE.initState(), B = k.AE.initState();
  const easy = k.rec(A, 'q-gp-1', { correct: true });          // easy
  const hard = k.rec(B, 'q-gen-4', { correct: true });         // hard (different concept, same 50% prior)
  assert.ok(hard.mastery.to - hard.mastery.from > easy.mastery.to - easy.mastery.from);
  const C = k.AE.initState(), D = k.AE.initState();
  const ew = k.rec(C, 'q-gp-1', { correct: false });
  const hw = k.rec(D, 'q-gen-4', { correct: false });
  assert.ok(ew.mastery.from - ew.mastery.to > hw.mastery.from - hw.mastery.to);
});

test('a guessed correct answer counts less than a confident one', () => {
  const k = kit(), A = k.AE.initState(), B = k.AE.initState();
  const g = k.rec(A, 'q-dnas-1', { correct: true, conf: 'حدس زدم' });
  const s = k.rec(B, 'q-dnas-1', { correct: true, conf: 'خیلی مطمئن' });
  assert.ok(s.mastery.to > g.mastery.to);
});

test('recent evidence dominates: after 4 wrongs, 4 rights pull mastery back above the midpoint', () => {
  const k = kit(), A = k.AE.initState(); let t = T0, last;
  for (let i = 0; i < 4; i++) last = k.rec(A, i % 2 ? 'q-dna-2' : 'q-dna-1', { correct: false, now: t += 60e3 });
  const low = last.mastery.to;
  for (let i = 0; i < 4; i++) last = k.rec(A, i % 2 ? 'q-dna-2' : 'q-dna-1', { correct: true, now: t += 60e3 });
  assert.ok(low < 0.35, 'low=' + low);
  assert.ok(last.mastery.to > 0.5, 'recovered=' + last.mastery.to);
  // same evidence, opposite order: the order alone must change the estimate
  const B = k.AE.initState(); let u = T0, lb;
  for (let i = 0; i < 4; i++) lb = k.rec(B, i % 2 ? 'q-dna-2' : 'q-dna-1', { correct: true, now: u += 60e3 });
  for (let i = 0; i < 4; i++) lb = k.rec(B, i % 2 ? 'q-dna-2' : 'q-dna-1', { correct: false, now: u += 60e3 });
  assert.ok(last.mastery.to > lb.mastery.to + 0.1, 'wrong→right ' + last.mastery.to + ' vs right→wrong ' + lb.mastery.to);
});

test('repeated consistent evidence converges monotonically and uncertainty shrinks', () => {
  const k = kit(), A = k.AE.initState(); let t = T0, prev = 0;
  const sds = [];
  for (let i = 0; i < 6; i++) {
    const r = k.rec(A, i % 2 ? 'q-expr-3' : 'q-expr-1', { correct: true, now: t += 3600e3 });
    assert.ok(r.mastery.to >= prev); prev = r.mastery.to;
    sds.push(k.AE.conceptView(A, 'رونویسی', k.CG, k.neutral, t).sd);
  }
  assert.ok(sds[5] < sds[0], JSON.stringify(sds));
});

test('old evidence decays: certainty widens after a month without practice', () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  for (let i = 0; i < 5; i++) k.rec(A, 'q-dnas-1', { correct: true, now: t += 60e3 });
  const now = k.AE.conceptView(A, 'ساختار DNA', k.CG, k.neutral, t);
  assert.ok(now.recall > 0.9);
  const later = k.AE.conceptView(A, 'ساختار DNA', k.CG, k.neutral, t + 40 * DAY);
  assert.ok(later.recall < 0.3, 'recall estimate drops with time: ' + later.recall);
});

test('mastery model is replaceable behind its interface', () => {
  const k = kit(), A = k.AE.initState();
  const id = k.AE.setMasteryModel({ id: 'always-half', prior: () => ({ a: 1, b: 1 }), update: c => c, read: () => ({ mastery: 0.5, sd: 0.1 }) });
  assert.equal(id, 'always-half');
  const r = k.rec(A, 'q-dnas-1', { correct: true });
  assert.equal(r.mastery.to, 0.5); assert.equal(r.mastery.model, 'always-half');
  k.AE.setMasteryModel(null);
});

test('topic aggregation only counts concepts with live evidence', () => {
  const k = kit(), A = k.AE.initState();
  k.rec(A, 'q-gp-1', { correct: true });
  const g = k.AE.graphView(A, k.CG, k.neutral, T0);
  const her = g.find(t => t.topic === 'وراثت'), org = g.find(t => t.topic === 'اندامک‌ها');
  assert.ok(her.liveMastery != null); assert.equal(org.liveMastery, null);
  assert.equal(her.concepts.find(c => c.id === 'وراثت وابسته به X').mastery, null, 'no evidence => no fake percentage');
});
