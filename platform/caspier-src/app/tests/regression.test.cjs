/* Existing behaviour that must keep working */
const test = require('node:test'), assert = require('node:assert/strict');
const { app, load } = require('./harness.cjs');

test('legacy endpoints still respond with their original shapes', async () => {
  const w = app();
  const h = await w.DEMO.call('/api/home/x');
  /* v12: a new account starts empty — real data only, no invented history */
  assert.ok(h.name && h.stats && Array.isArray(h.weak) && h.nextAction);
  assert.equal(h.stats.totalAttempts, 0); assert.equal(h.stats.accuracy, null); assert.equal(h.streak.current, 0);
  assert.equal(h.nextAction.topic, null); assert.equal(h.weak.length, 0);
  const p = await w.DEMO.call('/api/progress/x');
  assert.ok(Array.isArray(p.trend) && p.trend.length === 0 && Object.keys(p.mastery).length === 0);
  const m = await w.DEMO.call('/api/mistakes/x');
  assert.ok(Array.isArray(m.patterns) && m.calibration.rows.length === 3);
  const c = await w.DEMO.call('/api/coach', { mode: 'plan', message: '' });
  assert.ok(typeof c.reply === 'string');
  const n = await w.DEMO.call('/api/profile/name', { name: 'سارا' });
  assert.equal(n.name, 'سارا');
});

test('legacy topic mastery update (+3/−4) and miss tracking are preserved', async () => {
  const w = app();
  const r = await w.DEMO.call('/api/session/question', { topic: 'فتوسنتز' });
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  const before = typeof w.DEMO.state.mastery['فتوسنتز'] === 'number' ? w.DEMO.state.mastery['فتوسنتز'] : 50; /* neutral prior for a topic's first answer */
  const wrong = q.options.find(o => o.letter !== q.correctLetter).letter;
  const a = await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: wrong, confidence: 'خیلی مطمئن' });
  assert.equal(a.correct, false); assert.equal(w.DEMO.state.mastery['فتوسنتز'], before - 4);
  assert.ok(w.DEMO.state.misses[q.conceptTag].miss >= 1);
  assert.ok(a.diagnosis && a.diagnosis.category, 'legacy diagnosis still returned');
  assert.equal(a.correctLetter, q.correctLetter); assert.ok(a.reasoning && a.whyTempting);
});

test('double submit is idempotent and unknown questionId is rejected, not faked', async () => {
  const w = app();
  const r = await w.DEMO.call('/api/session/question', {});
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  const a1 = await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: q.correctLetter });
  const n = w.DEMO.state.adaptive.attempts.length;
  const a2 = await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: q.correctLetter });
  assert.deepEqual(a1, a2); assert.equal(w.DEMO.state.adaptive.attempts.length, n);
  await assert.rejects(w.DEMO.call('/api/session/answer', { questionId: 'nope#1', pickedLetter: 'الف' }), e => e.code === 'QUESTION_NOT_FOUND');
});

test('bug fix: Persian confidence labels now reach calibration and the legacy diagnosis', async () => {
  const w = app();
  const sureBefore = w.DEMO.state.calib.sure.total;
  const r = await w.DEMO.call('/api/session/question', { topic: 'وراثت' });
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  const wrong = q.options.find(o => o.letter !== q.correctLetter).letter;
  const a = await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: wrong, confidence: 'خیلی مطمئن' });
  assert.equal(w.DEMO.state.calib.sure.total, sureBefore + 1);
  assert.ok(['misconception', 'careless'].includes(a.diagnosis.category), a.diagnosis.category);
});

test('without the adaptive modules the app falls back to the original LearningEngine path', async () => {
  const w = load(['security.js', 'caspier-store.js', 'learning-engine.js', 'demo-backend.js']);
  assert.equal(w.DEMO.adaptiveOn, false);
  assert.equal(w.DEMO.bank.length, 14, 'original bank untouched');
  const r = await w.DEMO.call('/api/session/question', {});
  assert.ok(r.why && r.why.engine.startsWith('learning-engine') && !r.why.fallback);
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  const a = await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: q.correctLetter });
  assert.equal(a.adaptive, null); assert.ok(a.diagnosis);
});

test('original 14 items keep their authored content (only annotations added)', () => {
  const plain = load(['security.js', 'caspier-store.js', 'learning-engine.js', 'demo-backend.js']).DEMO.bank;
  const rich = app().DEMO.bank;
  plain.forEach(p => {
    const r = rich.find(x => x.id === p.id);
    for (const k of ['questionText', 'correctLetter', 'reasoning', 'whyTempting', 'topic', 'conceptTag', 'difficulty']) assert.equal(r[k], p[k]);
    assert.deepEqual(JSON.parse(JSON.stringify(r.options)), JSON.parse(JSON.stringify(p.options)));
  });
});

test('learner state, including the adaptive model, survives a reload', async () => {
  const w = app();
  const r = await w.DEMO.call('/api/session/question', {});
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: q.correctLetter });
  const saved = JSON.parse(w.__store.get('caspier:learner-state'));
  assert.equal(saved.data.adaptive.attempts.length, 1);
  assert.equal(saved.data.adaptive.decisions.length, 1);
});

test('v12 real data: first answers create mastery, accuracy, trend and a streak; nothing is invented', async () => {
  const w = app();
  const r = await w.DEMO.call('/api/session/question', { topic: 'فتوسنتز' });
  const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
  await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: q.correctLetter, confidence: 'فکر می‌کنم' });
  const h = await w.DEMO.call('/api/home/x');
  assert.equal(h.stats.totalAttempts, 1); assert.equal(h.stats.accuracy, 100);
  assert.equal(h.streak.current, 1); assert.equal(h.streak.best, 1);
  assert.equal(w.DEMO.state.mastery['فتوسنتز'], 53);
  const p = await w.DEMO.call('/api/progress/x');
  assert.equal(JSON.stringify(p.trend), '[100]');
  const m = await w.DEMO.call('/api/mistakes/x');
  assert.ok(m.calibration.rows.every(x => x.accuracy === null || typeof x.accuracy === 'number'));
});
