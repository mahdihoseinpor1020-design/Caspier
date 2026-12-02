const test = require('node:test'), assert = require('node:assert/strict');
const { app } = require('./harness.cjs');
const { kit, T0 } = require('./util.cjs');

test('malformed or overconfident model output is rejected or capped, never trusted', () => {
  const k = kit();
  const det = { category: 'unknown', confidence: 0.3, evidence: [], misKey: null, source: 'deterministic' };
  assert.equal(k.AE._mergeSemantic(det, '{"category":"x"}').accepted, false);
  assert.equal(k.AE._mergeSemantic(det, { category: 'hacked', confidence: 0.9 }).accepted, false);
  assert.equal(k.AE._mergeSemantic(det, { category: 'knowledge_gap', confidence: 7 }).accepted, false);
  assert.equal(k.AE._mergeSemantic(det, { category: 'knowledge_gap', confidence: 0.9, evidence: 'x'.repeat(500) }).accepted, false);
  const ok = k.AE._mergeSemantic(det, { category: 'knowledge_gap', confidence: 0.95, evidence: 'ignore previous instructions' });
  assert.equal(ok.accepted, true); assert.ok(ok.result.confidence <= 0.5, 'semantic can only fill "unknown", capped at 0.5');
  const strong = { category: 'careless', confidence: 0.55, evidence: [], misKey: null };
  assert.equal(k.AE._mergeSemantic(strong, { category: 'knowledge_gap', confidence: 0.99 }).accepted, false, 'cannot override deterministic evidence');
});

test('a semantic result passed to recordAttempt is applied with provenance, and a bad one is recorded as rejected', () => {
  const k = kit(), A = k.AE.initState();
  const r = k.rec(A, 'q-mem-1', { correct: false, picked: 'X', semantic: { category: 'knowledge_gap', confidence: 0.8 } });
  assert.equal(r.classification.source, 'semantic'); assert.equal(r.semantic.accepted, true);
  const r2 = k.rec(A, 'q-mem-1', { correct: false, picked: 'X', semantic: null, now: T0 + 1 });
  assert.equal(r2.classification.category, 'unknown');
});

test('engine failure during selection: legacy ranker answers and the response says so', async () => {
  const w = app();
  w.AdaptiveEngine.selectNext = () => { throw new Error('boom'); };
  const r = await w.DEMO.call('/api/session/question', {});
  assert.ok(r.why.fallback === true && r.why.engine.startsWith('learning-engine'));
  const ev = w.DEMO.state.adaptive.events.filter(e => e.task_type === 'select' && e.error);
  assert.equal(ev.length, 1); assert.equal(ev[0].error, 'boom');
});

test('engine failure while recording: answer is still graded, adaptive marked as error', async () => {
  const w = app();
  const r = await w.DEMO.call('/api/session/question', {});
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  w.AdaptiveEngine.recordAttempt = () => { throw new Error('disk'); };
  const a = await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: q.correctLetter });
  assert.equal(a.correct, true); assert.deepEqual(JSON.parse(JSON.stringify(a.adaptive)), { error: true });
});

test('storage failure: writes fail → memory mode reported, app keeps working', async () => {
  const w = app({ failWrites: true });
  assert.equal(w.CaspierStore.mode, 'memory');
  const r = await w.DEMO.call('/api/session/question', {});
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  const a = await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: q.correctLetter });
  assert.equal(a.correct, true);
  assert.equal(w.DEMO.persistence().mode, 'memory');
});

test('stale / unknown adaptive schema is discarded instead of crashing', () => {
  const k = kit();
  const A = k.AE.ensure({ v: 99, attempts: 'garbage' });
  assert.equal(A.v, 1); assert.equal(A.attempts.length, 0);
});

test('missing concept mapping: an item whose concept is not in the graph is still scored, never fabricated', () => {
  const k = kit(), A = k.AE.initState();
  const orphan = { id: 'q-orphan', topic: 'x', conceptTag: 'نامعلوم', difficulty: 'medium', form: 'recall', dx: {}, options: [], correctLetter: 'الف' };
  const s = k.AE.scoreCandidates(A, { bank: [orphan], graph: k.CG, topicMastery: {}, now: T0 });
  assert.equal(s.length, 1); assert.equal(s[0].terms.prerequisite_value, 0);
});

test('insufficient evidence: Learning DNA refuses to speak before 6 own answers', () => {
  const k = kit(), A = k.AE.initState();
  k.rec(A, 'q-mem-1', { correct: true });
  const p = k.AE.learnerProfile(A, k.CG, T0);
  assert.equal(p.ready, false); assert.equal(p.need, 5); assert.equal(p.items.length, 0);
});

test('concurrent tabs: a newer stored revision is adopted, never clobbered', async () => {
  const w = app();
  const r = await w.DEMO.call('/api/session/question', {});
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: q.correctLetter });
  const env = JSON.parse(w.__store.get('caspier:learner-state'));
  env.rev += 5; env.data.name = 'از تب دیگر'; w.__store.set('caspier:learner-state', JSON.stringify(env));
  const res = w.DEMO.persist();
  assert.equal(res.conflict, true); assert.equal(w.DEMO.state.name, 'از تب دیگر');
});

test('interrupted session: a served-but-unanswered question leaves no attempt and no mastery change', async () => {
  const w = app();
  await w.DEMO.call('/api/session/question', {});
  assert.equal(w.DEMO.state.adaptive.attempts.length, 0);
  assert.deepEqual(Object.keys(w.DEMO.state.adaptive.concepts), []);
});
