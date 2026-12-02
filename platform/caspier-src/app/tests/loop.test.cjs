/* Acceptance scenario through the real API surface the UI uses (DEMO.call):
   answer → analyze → misconception → mastery → candidates → rank → next → answer → model changes → next changes */
const test = require('node:test'), assert = require('node:assert/strict');
const { app } = require('./harness.cjs');

async function ask(w, body) { return w.DEMO.call('/api/session/question', body || {}); }
async function answer(w, r, letter, conf) {
  return w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: letter, confidence: conf || 'خیلی مطمئن', elapsedMs: 30000, sessionId: 's' });
}
const bankOf = (w, r) => w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);

test('closed loop: a repeated weakness emerges, is targeted, and the recommendation changes after recovery', async () => {
  const w = app(); const trail = [];
  const MIS = ['secondary_independent', 'active_means_direct_atp'];
  const learnerPicks = q => { for (const l in q.dx) if (MIS.includes(q.dx[l].mis)) return l; return q.correctLetter; };  // a learner with ONE real misconception
  for (let i = 0; i < 6; i++) {
    const r = await ask(w, { topic: 'انتقال غشایی', sessionId: 's' });
    const q = bankOf(w, r);
    assert.ok(r.why && r.why.decisionId && r.why.engine === 'adaptive-engine@0.1.0', 'every pick is an engine decision');
    const a = await answer(w, r, learnerPicks(q));
    trail.push({ id: q.id, strategy: r.why.strategy, correct: a.correct, cat: a.adaptive.category, mis: a.adaptive.misconceptions.map(m => m.key + ':' + m.to) });
  }
  const A = w.DEMO.state.adaptive;
  const top = Object.values(A.misconceptions).sort((a, b) => b.confidence - a.confidence)[0];
  assert.ok(MIS.includes(top.key), 'the misconception the learner actually has is the strongest: ' + top.key);
  assert.ok(top.distinct >= 2 && top.confidence > 0.35, JSON.stringify(top));
  // every non-target hypothesis stays weak (precision)
  Object.values(A.misconceptions).filter(h => !MIS.includes(h.key)).forEach(h => assert.ok(h.confidence < 0.35, 'false positive ' + h.key));
  assert.ok(trail.some(t => ['misconception_check', 'prerequisite_repair', 'remediation', 'verification', 'transfer'].includes(t.strategy)), JSON.stringify(trail));
  const before = A.concepts['انتقال فعال ثانویه'];
  assert.ok(before && before.n >= 2);
  const decisionsBefore = A.decisions.length;

  // the learner now understands: answers correctly from here on
  const after = [];
  for (let i = 0; i < 6; i++) {
    const r = await ask(w, { topic: 'انتقال غشایی', sessionId: 's2' });
    const q = bankOf(w, r);
    const a = await answer(w, r, q.correctLetter);
    after.push({ id: q.id, strategy: r.why.strategy, mis: a.adaptive.misconceptions.map(m => m.key + ':' + m.to + ':' + m.status) });
  }
  const top2 = A.misconceptions[top.key];
  assert.ok(top2.confidence < top.confidence * 0.8 || top2.status === 'resolving' || top2.status === 'resolved', 'counter-evidence lowers it: ' + JSON.stringify(top2));
  assert.ok(A.decisions.length === decisionsBefore + 6);
  const firstWave = new Set(trail.map(t => t.strategy)), secondWave = new Set(after.map(t => t.strategy));
  assert.notDeepEqual([...firstWave].sort(), [...secondWave].sort(), 'strategy mix changes with the learner model');
  // why-was-question-X-selected is answerable after the fact
  const any = A.decisions[A.decisions.length - 1];
  const ex = await w.DEMO.call('/api/adaptive/decision', { id: any.servedId });
  assert.equal(ex.decisionId, any.decisionId); assert.ok(ex.outcome && typeof ex.outcome.correct === 'boolean');
});

test('adaptive vs static vs random: the engine concentrates on the learner\'s real weakness', async () => {
  const runs = { adaptive: 0, random: 0, weakestTopic: 0 };
  // simulated learner: has misconception genotype_phenotype; a static weakest-topic baseline never targets it
  for (const mode of Object.keys(runs)) {
    const w = app(); let rng = 7; const rand = () => (rng = (rng * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 12; i++) {
      let q, r = null;
      if (mode === 'adaptive') { r = await ask(w, {}); q = bankOf(w, r); }
      else if (mode === 'random') q = w.DEMO.bank[Math.floor(rand() * w.DEMO.bank.length)];
      else { const t = 'انتقال غشایی'; /* static baseline: a fixed "weakest topic" that ignores the hidden misconception */ const pool = w.DEMO.bank.filter(b => b.topic === t); q = pool[i % pool.length]; }
      const hasTrap = Object.values(q.dx).some(d => d.mis === 'genotype_phenotype');
      if (hasTrap) runs[mode]++;
      if (mode === 'adaptive') {
        const pick = hasTrap ? Object.keys(q.dx).find(l => q.dx[l].mis === 'genotype_phenotype') : q.correctLetter;
        await answer(w, r, pick);
      }
    }
  }
  assert.ok(runs.adaptive > runs.random && runs.adaptive > runs.weakestTopic, JSON.stringify(runs));
});
