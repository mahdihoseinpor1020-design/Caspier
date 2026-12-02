/* Deterministic evaluation of adaptive-engine against synthetic learners with
   KNOWN ground truth (true mastery per concept + the misconceptions they hold).
   Baselines: random item, and static weakest-topic (the pre-adaptive policy).
   Run: node app/eval/evaluate.cjs   → writes report.json + prints a table.  */
const path = require('path'), fs = require('fs');
const { kit } = require('../tests/util.cjs');
const DAY = 864e5, MIN = 60e3, T0 = Date.UTC(2026, 8, 1, 8);
const DIFF = { easy: 1, medium: 2, hard: 3 };

function rng(seed) { let s = seed % 2147483647; return () => (s = (s * 16807) % 2147483647) / 2147483647; }

/* synthetic learner */
function Learner(spec, seed) {
  const r = rng(seed); const truth = Object.assign({}, spec.mastery); const mis = new Set(spec.misconceptions || []);
  const exposures = {};
  return {
    truth, mis,
    answer(q) {
      for (const l in q.dx) if (q.dx[l].mis && mis.has(q.dx[l].mis) && r() < 0.85) return { letter: l, conf: 'خیلی مطمئن' };
      let p = truth[q.conceptTag] != null ? truth[q.conceptTag] : 0.5;
      if (spec.byDifficulty) p = spec.byDifficulty[q.difficulty];
      p += { easy: 0.08, medium: 0, hard: -0.12 }[q.difficulty];
      if (r() < Math.max(0.02, Math.min(0.98, p))) return { letter: q.correctLetter, conf: r() < 0.7 ? 'خیلی مطمئن' : 'نسبتاً مطمئن' };
      const ls = Object.keys(q.dx).filter(l => !q.dx[l].mis || !mis.size); const pool = ls.length ? ls : q.options.map(o => o.letter).filter(l => l !== q.correctLetter);
      return { letter: pool[Math.floor(r() * pool.length)], conf: r() < 0.5 ? 'نامطمئن بودم' : 'حدس زدم' };
    },
    learn(q, correct) {          // practice helps a bit; repeated exposure to a trap after an error can dissolve the misconception
      const c = q.conceptTag; truth[c] = Math.min(0.97, (truth[c] == null ? 0.5 : truth[c]) + (correct ? 0.02 : 0.05));
      for (const l in q.dx) { const m = q.dx[l].mis; if (m && mis.has(m)) { exposures[m] = (exposures[m] || 0) + 1; if (exposures[m] >= 3 && r() < 0.4) mis.delete(m); } }
    }
  };
}

function run(policy, spec, opts) {
  const k = kit(), A = k.AE.initState(), L = Learner(spec, opts.seed || 11), r = rng((opts.seed || 11) + 1);
  const tm = spec.topicMastery || k.neutral;
  let now = opts.start || T0; const picks = []; const lat = [];
  (spec.history || []).forEach(h => k.rec(A, h.id, { correct: h.correct, mis: h.mis, conf: h.conf || 'خیلی مطمئن', now: h.at, tm }));
  const sessions = opts.sessions || 3, per = opts.per || 4;
  for (let s = 0; s < sessions; s++) {
    const served = [];
    for (let i = 0; i < per; i++) {
      let q, strategy = null; const t = Date.now();
      if (policy === 'adaptive') { const p = k.select(A, { topic: opts.topic, served, now, tm }); q = p.question; strategy = p.decision.strategy;
        var decisionId = p.decision.decisionId; }
      else if (policy === 'random') { const pool = k.bank.filter(b => (!opts.topic || b.topic === opts.topic) && !served.includes(b.id)); q = pool[Math.floor(r() * pool.length)]; }
      else { const topic = opts.topic || Object.keys(tm).sort((a, b) => tm[a] - tm[b])[0]; const pool = k.bank.filter(b => b.topic === topic && !served.includes(b.id)); q = pool[0] || k.bank.find(b => b.topic === topic); }
      lat.push(Date.now() - t);
      served.push(q.id);
      const a = L.answer(q); const correct = a.letter === q.correctLetter;
      k.AE.recordAttempt(A, { question: q, picked: a.letter, correct, confidence: a.conf, ms: 30000, decisionId: policy === 'adaptive' ? decisionId : null, now },
        { bank: k.bank, graph: k.CG, topicMastery: tm });
      L.learn(q, correct);
      picks.push({ s, id: q.id, concept: q.conceptTag, form: q.form, difficulty: q.difficulty, correct, strategy, truth: +((spec.mastery[q.conceptTag] != null ? spec.mastery[q.conceptTag] : 0.5)).toFixed(2) });
      now += 2 * MIN;
    }
    now += DAY;
  }
  return { k, A, L, picks, lat };
}

function misStats(A, truthSet, exposedKeys) {
  const flagged = Object.values(A.misconceptions).filter(h => h.status === 'active' || h.status === 'confirmed').map(h => h.key);
  const tp = flagged.filter(k => truthSet.has(k)).length, fp = flagged.length - tp;
  const negatives = exposedKeys.filter(k => !truthSet.has(k)).length;
  return { flagged, precision: flagged.length ? tp / flagged.length : null, falsePositiveRate: negatives ? fp / negatives : 0,
    maxConfidenceNonHeld: Math.max(0, ...Object.values(A.misconceptions).filter(h => !truthSet.has(h.key)).map(h => h.confidence)) };
}
function exposed(picks, bank) { const s = new Set(); picks.forEach(p => { const q = bank.find(b => b.id === p.id); Object.values(q.dx).forEach(d => d.mis && s.add(d.mis)); }); return [...s]; }
function common(picks, k, topic) {
  const rep = picks.filter((p, i) => picks.findIndex(x => x.s === p.s && x.id === p.id) !== i).length;
  const consec = picks.filter((p, i) => i && picks[i - 1].s === p.s && picks[i - 1].concept === p.concept).length;
  const concepts = new Set(Object.keys(k.CG.concepts).filter(c => !topic || k.CG.concepts[c].topic === topic));
  const covered = new Set(picks.map(p => p.concept));
  const fit = picks.filter(p => Math.abs(DIFF[p.difficulty] - (1 + 2 * Math.max(0, Math.min(1, (p.truth - 0.3) / 0.6)))) <= 1).length / picks.length;
  return { repetitionRate: rep / picks.length, sameConceptBackToBack: consec / picks.length, coverage: covered.size / concepts.size, difficultyAppropriate: fit };
}
const r2 = x => x == null ? null : Math.round(x * 100) / 100;

const SC = {};
/* A — strong basics, weak advanced */
SC.A = () => {
  const spec = { mastery: { 'انتشار و شیب غلظت': 0.95, 'پمپ سدیم-پتاسیم': 0.92, 'انتقال فعال ثانویه': 0.3 }, misconceptions: ['secondary_independent'] };
  const out = {};
  for (const pol of ['adaptive', 'random', 'weakestTopic']) {
    const r = run(pol, spec, { topic: 'انتقال غشایی', seed: 3 });
    const rel = r.picks.filter(p => p.concept === 'انتقال فعال ثانویه').length / r.picks.length;
    const basicsAfterMastered = r.picks.slice(4).filter(p => p.truth >= 0.9).length / Math.max(1, r.picks.length - 4);
    out[pol] = { relevance: r2(rel), basicsDrillRateAfterWarmup: r2(basicsAfterMastered), ...Object.fromEntries(Object.entries(common(r.picks, r.k, 'انتقال غشایی')).map(([a, b]) => [a, r2(b)])),
      ...(pol === 'adaptive' ? { misconceptions: misStats(r.A, new Set(spec.misconceptions), exposed(r.picks, r.k.bank)), strategies: r.picks.map(p => p.strategy) } : {}) };
  }
  out.pass = out.adaptive.relevance > out.random.relevance && out.adaptive.basicsDrillRateAfterWarmup <= 0.25;
  out.expectation = 'target the advanced weakness without drilling mastered basics';
  return out;
};
/* B — one accidental mistake */
SC.B = () => {
  const k = kit(), A = k.AE.initState(); let t = T0;
  const items = ['q-gp-1', 'q-gen-1', 'q-gen-3', 'q-gen-4', 'q-gen-2'];
  k.rec(A, 'q-gen-1', { correct: false, mis: 'genotype_phenotype', conf: 'خیلی مطمئن', now: t });
  items.forEach(id => k.rec(A, id, { correct: true, conf: 'خیلی مطمئن', now: t += 2 * MIN }));
  const h = A.misconceptions.genotype_phenotype;
  const after1 = 0.3 * 1.0 * (0.6 + 0.5 * 0.9);
  return { expectation: 'no strong misconception from one slip', confidenceAfterSlip: r2(after1), finalConfidence: r2(h.confidence), finalStatus: h.status,
    everActive: h.peak >= 0.4, pass: h.peak < 0.4 && h.status !== 'active' && h.status !== 'confirmed' };
};
/* C — repeated prerequisite failure */
SC.C = () => {
  const spec = { mastery: { 'انتشار و شیب غلظت': 0.85, 'پمپ سدیم-پتاسیم': 0.2, 'انتقال فعال ثانویه': 0.25 }, misconceptions: ['pump_stoichiometry', 'secondary_independent'] };
  const out = {};
  for (const pol of ['adaptive', 'random', 'weakestTopic']) {
    const r = run(pol, spec, { topic: 'انتقال غشایی', seed: 5, sessions: 3, per: 4 });
    const firstSecFail = r.picks.findIndex(p => p.concept === 'انتقال فعال ثانویه' && !p.correct);
    const firstHardSec = r.picks.findIndex(p => p.id === 'q-mem-5');
    const pumpBetween = firstSecFail >= 0 ? r.picks.slice(firstSecFail + 1, firstHardSec < 0 ? undefined : firstHardSec).some(p => p.concept === 'پمپ سدیم-پتاسیم') : null;
    out[pol] = { prerequisiteShare: r2(r.picks.filter(p => p.concept === 'پمپ سدیم-پتاسیم' || p.concept === 'انتشار و شیب غلظت').length / r.picks.length),
      prereqRepairedBeforeEscalation: pumpBetween, firstHardSecondaryAt: firstHardSec,
      ...(pol === 'adaptive' ? { strategies: r.picks.map(p => p.strategy), categories: r.A.attempts.filter(a => !a.correct).map(a => a.category), misconceptions: misStats(r.A, new Set(spec.misconceptions), exposed(r.picks, r.k.bank)),
        truePumpMasteryEnd: r2(r.L.truth['پمپ سدیم-پتاسیم']) } : { truePumpMasteryEnd: r2(r.L.truth['پمپ سدیم-پتاسیم']) }) };
  }
  out.expectation = 'repair the prerequisite before escalating to the hard item';
  out.pass = out.adaptive.prereqRepairedBeforeEscalation === true && out.adaptive.categories.includes('prerequisite_weakness');
  return out;
};
/* D — mastered concept, old memory */
SC.D = () => {
  const k0 = kit(); const hist = [];
  const all = Object.keys(k0.CG.concepts);
  // everything mastered recently except 'ساختار DNA', mastered 20 days ago
  let t = T0 - 20 * DAY;
  for (let i = 0; i < 3; i++) hist.push({ id: 'q-dnas-1', correct: true, at: t += MIN });
  t = T0 - 2 * 3600e3;
  k0.bank.filter(b => b.conceptTag !== 'ساختار DNA').forEach(b => { hist.push({ id: b.id, correct: true, at: t += MIN }); hist.push({ id: b.id, correct: true, at: t += MIN }); });
  const spec = { mastery: Object.fromEntries(all.map(c => [c, 0.9])), history: hist };
  const r = run('adaptive', spec, { seed: 9, sessions: 1, per: 5, start: T0 });
  const at = r.picks.findIndex(p => p.concept === 'ساختار DNA');
  return { expectation: 'schedule reinforcement of the stale concept, not permanent exclusion', staleConceptPickedAt: at, strategyThen: at >= 0 ? r.picks[at].strategy : null,
    picks: r.picks.map(p => p.concept + ':' + p.strategy), pass: at >= 0 && at <= 2 && r.picks[at].strategy === 'retention' };
};
/* E — correct only on easy questions */
SC.E = () => {
  const spec = { mastery: {}, byDifficulty: { easy: 0.95, medium: 0.45, hard: 0.15 } };
  const r = run('adaptive', spec, { topic: 'وراثت', seed: 13, sessions: 3, per: 4 });
  const firstHard = r.picks.findIndex(p => p.difficulty === 'hard');
  const mediumRightBeforeHard = firstHard < 0 ? true : r.picks.slice(0, firstHard).some(p => p.difficulty === 'medium' && p.correct);
  const transferAsked = r.picks.some(p => p.form === 'transfer' || p.form === 'multistep');
  return { expectation: 'raise difficulty cautiously and verify transfer', firstHardAt: firstHard, mediumRightBeforeHard, transferAsked,
    sequence: r.picks.map(p => p.id + ':' + p.difficulty + ':' + (p.correct ? '✓' : '✕') + ':' + p.strategy), pass: mediumRightBeforeHard && transferAsked };
};
/* misconception precision over many synthetic learners */
SC.precision = () => {
  const k = kit(); const keys = Object.keys(k.CG.misconceptions); const res = []; let tp = 0, fp = 0, flagged = 0, held = 0, found = 0, neg = 0;
  for (let i = 0; i < 40; i++) {
    const r0 = rng(100 + i); const truth = new Set([keys[Math.floor(r0() * keys.length)]]);
    const topic = k.CG.concepts[k.CG.misconceptions[[...truth][0]].concept].topic;
    const r = run('adaptive', { mastery: {}, misconceptions: [...truth] }, { topic, seed: 200 + i, sessions: 3, per: 4 });
    const ex = exposed(r.picks, r.k.bank); const st = misStats(r.A, truth, ex);
    flagged += st.flagged.length; const t = st.flagged.filter(x => truth.has(x)).length; tp += t; fp += st.flagged.length - t;
    neg += ex.filter(x => !truth.has(x)).length; if (ex.some(x => truth.has(x))) { held++; if (t) found++; }
  }
  return { learners: 40, precision: r2(flagged ? tp / flagged : null), falsePositiveRate: r2(neg ? fp / neg : 0), recallWhenExposed: r2(held ? found / held : null),
    pass: (flagged ? tp / flagged : 0) >= 0.8 && (neg ? fp / neg : 0) <= 0.1 };
};
SC.learningProgression = () => {
  const spec = { mastery: { 'انتشار و شیب غلظت': 0.6, 'پمپ سدیم-پتاسیم': 0.35, 'انتقال فعال ثانویه': 0.3 }, misconceptions: ['secondary_independent'] };
  const out = {};
  for (const pol of ['adaptive', 'random', 'weakestTopic']) {
    let gain = 0, misGone = 0;
    for (let s = 0; s < 20; s++) { const r = run(pol, spec, { topic: 'انتقال غشایی', seed: 300 + s, sessions: 3, per: 4 });
      gain += ['پمپ سدیم-پتاسیم', 'انتقال فعال ثانویه'].reduce((a, c) => a + r.L.truth[c] - spec.mastery[c], 0) / 2; if (!r.L.mis.size) misGone++; }
    out[pol] = { meanTrueGainWeakConcepts: r2(gain / 20), misconceptionDissolvedRate: r2(misGone / 20) };
  }
  out.note = 'simulated learner gains +0.05 per wrong-with-feedback, +0.02 per right; trap exposure can dissolve a misconception. Toy dynamics, not a claim about real students.';
  out.pass = out.adaptive.misconceptionDissolvedRate >= out.random.misconceptionDissolvedRate;
  return out;
};
SC.latencyAndCost = () => {
  const k = kit(), A = k.AE.initState(); let t = T0; const ms = [];
  for (let i = 0; i < 200; i++) { const s = process.hrtime.bigint(); const p = k.select(A, { now: t, served: [] }); ms.push(Number(process.hrtime.bigint() - s) / 1e6);
    k.rec(A, p.question.id, { correct: i % 3 !== 0, now: t += MIN }); }
  ms.sort((a, b) => a - b);
  return { selections: 200, bankSize: k.bank.length, meanMs: r2(ms.reduce((a, b) => a + b, 0) / ms.length), p95Ms: r2(ms[Math.floor(ms.length * 0.95)]), maxMs: r2(ms[ms.length - 1]),
    modelCalls: 0, tokens: 0, note: 'ranking, mastery, misconception and profile updates are local deterministic code; no provider is called', pass: ms[Math.floor(ms.length * 0.95)] < 20 };
};
SC.failureRecovery = async () => {
  const { app } = require('../tests/harness.cjs'); const w = app();
  w.AdaptiveEngine.selectNext = () => { throw new Error('injected'); };
  const r = await w.DEMO.call('/api/session/question', {});
  const k = kit();
  const bad = k.AE._mergeSemantic({ category: 'unknown', confidence: 0.3, evidence: [] }, { category: 'drop table', confidence: 2 });
  return { engineThrowFallsBackVisibly: r.why.fallback === true, malformedModelOutputRejected: bad.accepted === false, pass: r.why.fallback === true && bad.accepted === false };
};

(async () => {
  const report = { engine: 'adaptive-engine@0.1.0', generatedAt: new Date().toISOString(), scenarios: {} };
  for (const k of Object.keys(SC)) report.scenarios[k] = await SC[k]();
  fs.writeFileSync(path.join(__dirname, 'report.json'), JSON.stringify(report, null, 2));
  const rows = Object.entries(report.scenarios).map(([k, v]) => `${v.pass ? 'PASS' : 'FAIL'}  ${k}`);
  console.log(rows.join('\n'));
  if (Object.values(report.scenarios).some(v => !v.pass)) process.exitCode = 1;
})();
