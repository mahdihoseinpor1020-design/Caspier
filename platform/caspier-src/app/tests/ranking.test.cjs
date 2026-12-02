const test = require('node:test'), assert = require('node:assert/strict');
const { kit, DAY, T0 } = require('./util.cjs');

test('a weak prerequisite outranks a mastered topic', () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  // mastered: DNA structure + direction (5 right)
  ['q-dnas-1', 'q-dna-1', 'q-dna-2', 'q-dnas-1', 'q-dna-1'].forEach(id => k.rec(A, id, { correct: true, conf: 'خیلی مطمئن', now: t += 60e3 }));
  // struggling downstream: secondary active transport (2 wrongs), pump weak
  k.rec(A, 'q-mem-2', { correct: false, mis: 'pump_stoichiometry', now: t += 60e3 });
  k.rec(A, 'q-mem-1', { correct: false, mis: 'active_vs_passive', now: t += 60e3 });
  k.rec(A, 'q-mem-3', { correct: false, mis: 'secondary_independent', now: t += 60e3 });
  const ranked = k.AE.scoreCandidates(A, { bank: k.bank, graph: k.CG, topicMastery: k.neutral, now: t + 60e3 });
  const pos = id => ranked.findIndex(s => s.q.id === id);
  const prereqBest = Math.min(pos('q-mem-4'), pos('q-diff-1'), pos('q-diff-2'));
  assert.ok(prereqBest < pos('q-dnas-1') && prereqBest < pos('q-dna-1'), 'prereq ' + prereqBest + ' vs mastered ' + pos('q-dnas-1'));
  assert.ok(ranked[prereqBest].terms.prerequisite_value > 0);
});

test('a suspected misconception triggers a verification question that contains the same trap', () => {
  const k = kit(), A = k.AE.initState();
  k.rec(A, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن' });
  const pick = k.select(A, { topic: 'وراثت', served: ['q-gen-1'], now: T0 + 60e3 });
  const traps = Object.values(pick.question.dx).map(d => d.mis);
  assert.ok(traps.includes('genotype_phenotype'), pick.question.id + ' ' + pick.decision.strategy);
  assert.ok(['remediation', 'misconception_check', 'verification'].includes(pick.decision.strategy));
});

test('excessive repetition is penalised: an item served this session is not chosen again while alternatives exist', () => {
  const k = kit(), A = k.AE.initState();
  const first = k.select(A, { topic: 'وراثت' });
  const served = [first.question.id];
  const second = k.select(A, { topic: 'وراثت', served });
  assert.notEqual(second.question.id, first.question.id);
  const ranked = k.AE.scoreCandidates(A, { bank: k.bank, graph: k.CG, topicMastery: k.neutral, now: T0, served, topic: 'وراثت' });
  assert.ok(!ranked.some(s => s.q.id === first.question.id), 'served items leave the pool while it is not exhausted');
});

test('difficulty mismatch is penalised for a struggling learner', () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  ['q-gen-1', 'q-gp-1', 'q-gen-3'].forEach(id => k.rec(A, id, { correct: false, now: t += 60e3 }));
  const ranked = k.AE.scoreCandidates(A, { bank: k.bank, graph: k.CG, topicMastery: k.neutral, now: t, topic: 'وراثت' });
  const hard = ranked.find(s => s.q.id === 'q-gen-4'), easy = ranked.find(s => s.q.id === 'q-gp-1');
  assert.ok(hard.terms.excessive_difficulty < 0, JSON.stringify(hard.terms));
  assert.ok(hard.terms.difficulty_fit < easy.terms.difficulty_fit);
});

test('a transfer question becomes valuable once the recall form is right', () => {
  const k = kit(), A = k.AE.initState();
  const before = k.AE.scoreCandidates(A, { bank: k.bank, graph: k.CG, topicMastery: k.neutral, now: T0 }).find(s => s.q.id === 'q-photo-3');
  k.rec(A, 'q-photo-1', { correct: true, conf: 'خیلی مطمئن' });
  const after = k.AE.scoreCandidates(A, { bank: k.bank, graph: k.CG, topicMastery: k.neutral, now: T0 + 60e3 }).find(s => s.q.id === 'q-photo-3');
  assert.equal(before.terms.cognitive_skill_value, 0);
  assert.ok(after.terms.cognitive_skill_value > 0);
  const pick = k.select(A, { topic: 'فتوسنتز', served: ['q-photo-1'], now: T0 + 60e3 });
  assert.equal(pick.question.id, 'q-photo-3'); assert.equal(pick.decision.strategy, 'transfer');
});

test('ranking is deterministic and every decision is recorded with provenance', () => {
  const k = kit(), A = k.AE.initState(), B = k.AE.initState();
  const a = k.select(A, {}), b = k.select(B, {});
  assert.equal(a.question.id, b.question.id);
  const d = A.decisions[0];
  for (const f of ['decisionId', 'bankId', 'selectedAt', 'candidates', 'strategy', 'reasons', 'relevantConcepts', 'relevantMisconceptions', 'snapshot', 'engineVersion', 'candidateCount'])
    assert.ok(d[f] !== undefined, 'missing ' + f);
  assert.equal(d.engineVersion, 'adaptive-engine@0.1.0');
  assert.ok(d.candidates.length >= 1 && typeof d.candidates[0].terms.mastery_gap === 'number');
  const ex = k.AE.explainDecision(A, d.decisionId);
  assert.equal(ex.bankId, a.question.id);
});

test('weights are configurable and change behaviour traceably', () => {
  const k = kit(), A = k.AE.initState();
  k.rec(A, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن' });
  const base = k.select(A, { topic: 'وراثت', served: ['q-gen-1'], now: T0 + 1 }).decision;
  k.AE.setWeights({ version: 'test-no-mis', mis: 0, pathway: 0 });
  const B = k.AE.initState();
  k.rec(B, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن' });
  const alt = k.select(B, { topic: 'وراثت', served: ['q-gen-1'], now: T0 + 1 }).decision;
  k.AE.setWeights(null);
  assert.equal(alt.weights, 'test-no-mis'); assert.equal(base.weights, 'w1');
  assert.equal(alt.candidates[0].terms.misconception_relevance, 0);
});
