const test = require('node:test'), assert = require('node:assert/strict');
const { kit, DAY, T0 } = require('./util.cjs');

test('one isolated confident mistake stays a weak "suspected" hypothesis', () => {
  const k = kit(), A = k.AE.initState();
  const r = k.rec(A, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن' });
  const h = A.misconceptions.genotype_phenotype;
  assert.ok(h.confidence <= 0.35, 'conf=' + h.confidence);
  assert.equal(h.status, 'suspected');
  assert.equal(r.classification.category, 'conceptual_misunderstanding');
});

test('repeated distinct evidence raises confidence and status', () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  k.rec(A, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 60e3 });
  const c1 = A.misconceptions.genotype_phenotype.confidence;
  k.rec(A, 'q-gp-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 60e3 });
  const h = A.misconceptions.genotype_phenotype;
  assert.ok(h.confidence > c1); assert.equal(h.status, 'active');
  k.rec(A, 'q-gen-3', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 60e3 });
  assert.equal(A.misconceptions.genotype_phenotype.status, 'confirmed');
  assert.equal(A.misconceptions.genotype_phenotype.distinct, 3);
});

test('the same item failed twice is not counted as independent evidence', () => {
  const k = kit(), A = k.AE.initState(), B = k.AE.initState(); let t = T0;
  k.rec(A, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 1 });
  k.rec(A, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 1 });
  k.rec(B, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 1 });
  k.rec(B, 'q-gp-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 1 });
  assert.ok(A.misconceptions.genotype_phenotype.confidence < B.misconceptions.genotype_phenotype.confidence);
  assert.equal(A.misconceptions.genotype_phenotype.status, 'suspected');
});

test('a resolved misconception recovers through counter-evidence, and can relapse', () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  ['q-gen-1', 'q-gp-1', 'q-gen-3'].forEach(id => k.rec(A, id, { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 60e3 }));
  const peak = A.misconceptions.genotype_phenotype.confidence;
  ['q-gen-1', 'q-gp-1', 'q-gen-3', 'q-gen-1', 'q-gp-1'].forEach(id => k.rec(A, id, { correct: true, conf: 'خیلی مطمئن', now: t += DAY }));
  const h = A.misconceptions.genotype_phenotype;
  assert.ok(h.confidence < 0.15 && h.status === 'resolved', JSON.stringify({ peak, c: h.confidence, s: h.status }));
  k.rec(A, 'q-gp-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += DAY });
  assert.equal(A.misconceptions.genotype_phenotype.relapses, 1);
  assert.notEqual(A.misconceptions.genotype_phenotype.status, 'resolved');
});

test('errors on unrelated concepts do not contaminate other hypotheses', () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  k.rec(A, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 1 });
  k.rec(A, 'q-gp-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t += 1 });
  const before = A.misconceptions.genotype_phenotype.confidence;
  k.rec(A, 'q-photo-1', { correct: false, mis: 'o2_from_co2', now: t += 1 });   // photosynthesis error
  k.rec(A, 'q-resp-1', { correct: true, now: t += 1 });                        // respiration right
  assert.equal(A.misconceptions.genotype_phenotype.confidence, before);
  assert.deepEqual(Object.keys(A.misconceptions).sort(), ['genotype_phenotype', 'o2_from_co2']);
  assert.equal(A.concepts['ژنوتیپ و فنوتیپ'].n, 1); assert.equal(A.concepts['واکنش‌های نوری'].n, 1);
});

test('careless: fast wrong answer on a well-mastered concept is classified careless and barely moves mastery', () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  for (let i = 0; i < 4; i++) k.rec(A, i % 2 ? 'q-mem-2' : 'q-mem-4', { correct: true, conf: 'خیلی مطمئن', now: t += 60e3 });
  const r = k.rec(A, 'q-mem-2', { correct: false, picked: 'ج', ms: 3000, now: t += 60e3 });     // 'ج' = gap distractor
  assert.equal(r.classification.category, 'careless');
  assert.ok(r.mastery.from - r.mastery.to < 0.08, JSON.stringify(r.mastery));
});

test('transfer failure: right on recall, wrong on the transfer form of the same concept', () => {
  const k = kit(), A = k.AE.initState();
  k.rec(A, 'q-dna-1', { correct: true, conf: 'خیلی مطمئن' });
  const r = k.rec(A, 'q-dna-2', { correct: false, mis: 'template_vs_new_direction', conf: 'خیلی مطمئن', now: T0 + 60e3 });
  assert.equal(r.classification.category, 'transfer_failure');
});

test('prerequisite weakness: weak base concept is named as the likely cause', () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  k.rec(A, 'q-mem-2', { correct: false, mis: 'pump_stoichiometry', now: t += 60e3 });
  k.rec(A, 'q-mem-4', { correct: false, mis: 'secondary_independent', now: t += 60e3 });
  const r = k.rec(A, 'q-mem-1', { correct: false, mis: 'active_vs_passive', now: t += 60e3 });
  assert.equal(r.classification.category, 'prerequisite_weakness');
  assert.ok(r.classification.evidence.some(e => e.includes('پمپ سدیم-پتاسیم')));
});

test('a wrong option with no authored meaning is reported as unknown, not invented', () => {
  const k = kit(), A = k.AE.initState();
  const r = k.rec(A, 'q-mem-1', { correct: false, picked: 'ب' === k.byId('q-mem-1').correctLetter ? 'X' : 'X' });
  assert.equal(r.classification.category, 'unknown');
  assert.equal(r.classification.misKey, null);
  assert.deepEqual(Object.keys(A.misconceptions), []);
});
