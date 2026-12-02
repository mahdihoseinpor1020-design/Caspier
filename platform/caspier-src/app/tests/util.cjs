const { app } = require('./harness.cjs');
const DAY = 864e5, T0 = Date.UTC(2026, 8, 1, 8, 0, 0);
function kit() {
  const w = app();
  const AE = w.AdaptiveEngine, CG = w.ConceptGraph, bank = w.DEMO.bank;
  const byId = id => { const q = bank.find(b => b.id === id); if (!q) throw new Error('no item ' + id); return q; };
  const trap = (q, mis) => Object.keys(q.dx).find(l => !mis || q.dx[l].mis === mis);
  const wrongLetter = q => Object.keys(q.dx)[0] || q.options.find(o => o.letter !== q.correctLetter).letter;
  const neutral = {}; w.DEMO.topics.forEach(t => neutral[t] = 50);
  function rec(A, id, opts) {
    opts = opts || {}; const q = byId(id);
    const picked = opts.picked || (opts.correct === false ? (opts.mis ? trap(q, opts.mis) : wrongLetter(q)) : q.correctLetter);
    return AE.recordAttempt(A, { question: q, picked, correct: picked === q.correctLetter, confidence: opts.conf || 'نسبتاً مطمئن',
      ms: opts.ms == null ? 30000 : opts.ms, hints: !!opts.hints, decisionId: opts.decisionId || null, now: opts.now || T0, semantic: opts.semantic },
      { bank, graph: CG, topicMastery: opts.tm || neutral, online: true });
  }
  function select(A, opts) {
    opts = opts || {};
    return AE.selectNext(A, { bank, graph: CG, topicMastery: opts.tm || neutral, served: opts.served || [], topic: opts.topic || null,
      concept: opts.concept || null, now: opts.now || T0 });
  }
  return { w, AE, CG, bank, byId, trap, rec, select, neutral, DAY, T0 };
}
module.exports = { kit, DAY, T0 };
