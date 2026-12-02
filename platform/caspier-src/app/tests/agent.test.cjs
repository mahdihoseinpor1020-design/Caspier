const test = require('node:test'), assert = require('node:assert/strict');
const { load, STACK } = require('./harness.cjs');
function withAgent() {
  const w = load(STACK.concat(['agent.js']), { globals: { __CASPIER_TEST_NOLOCK: true } });   // V5: production seals agent.js at its last line
  const calls = [];
  w.AgentEnv = { ui: { startPractice: (t, c) => { calls.push([t, c]); return { started: true }; }, practiceOpen: () => true, navigate: v => ({ opened: v }), current: () => null } };
  return { w, calls };
}
async function answerSome(w, n, wrongMis) {
  for (let i = 0; i < n; i++) {
    const r = await w.DEMO.call('/api/session/question', { topic: 'وراثت' });
    const q = w.DEMO.bank.find(b => b.id === r.questionId.split('#')[0]);
    let L = q.correctLetter; for (const l in q.dx) if (q.dx[l].mis === wrongMis) L = l;
    await w.DEMO.call('/api/session/answer', { questionId: r.questionId, pickedLetter: L, confidence: 'خیلی مطمئن' });
  }
}

test('"why this question?" is answered from the recorded decision', async () => {
  const { w } = withAgent();
  await w.DEMO.call('/api/session/question', {});
  const res = await w.Agent.run('چرا این سؤال رو دادی؟');
  assert.equal(res.status, 'completed'); assert.equal(res.goal, 'adaptive:why_question');
  const d = w.DEMO.state.adaptive.decisions[0];
  assert.ok(res.text.includes(d.reasons[0].slice(0, 20)));
});

test('"why am I getting these wrong?" cites the real misconception; empty state says so honestly', async () => {
  const a = withAgent();
  const empty = await a.w.Agent.run('چرا اینا رو غلط میزنم؟');
  assert.ok(empty.text.includes('هنوز هیچ پاسخی'));
  await answerSome(a.w, 4, 'genotype_phenotype');
  const res = await a.w.Agent.run('چرا اینا رو غلط میزنم؟');
  assert.ok(res.text.includes('ژنوتیپی'), res.text);
});

test('"give me a question on exactly what I misunderstood" starts practice pinned to that concept (L3, allowlisted)', async () => {
  const { w, calls } = withAgent();
  await answerSome(w, 4, 'genotype_phenotype');
  const res = await w.Agent.run('دقیقا روی همون چیزی که اشتباه کردم سوال بده');
  assert.equal(res.status, 'completed', JSON.stringify(res.steps));
  const top = Object.values(w.DEMO.state.adaptive.misconceptions).sort((a, b) => b.confidence - a.confidence)[0];
  assert.deepEqual(calls[0], [w.ConceptGraph.concepts[top.conceptId].topic, top.conceptId]);
});

test('targeted practice rejects concepts outside the graph (no smuggled input)', async () => {
  const { w, calls } = withAgent();
  /* tool().run no longer exists (V5): exercise the tool through the real run path with a custom planner */
  assert.equal(w.Agent.setPlanner(() => ({ goal: 'x', steps: [{ tool: 'start_targeted_practice', input: { concept: '"); drop' } }], compose: () => 'ok' })), true);
  const res = await w.Agent.run('anything');
  assert.equal(res.status, 'failed');
  assert.ok(/unknown concept/.test(res.steps[0].error), JSON.stringify(res.steps));
  assert.equal(calls.length, 0);
  const tool = w.Agent.tool('start_targeted_practice');
  assert.ok(w.Agent._validate(tool.input, { concept: 'x', extra: 1 }));
});

test('agent lifecycle events fire for real runs (consumed by the activity island)', async () => {
  const { w } = withAgent(); const ev = [];
  w.Agent.on((t, d) => ev.push(t));
  await w.Agent.run('برو به پیشرفت');
  assert.deepEqual(ev, ['run_start', 'step', 'run_end']);
});

test('existing planner cues still work (navigate / practice / review)', () => {
  const { w } = withAgent();
  assert.equal(w.Agent.plan('برو به پروفایل').goal, 'navigate:profile');
  assert.equal(w.Agent.plan('یه سوال بده').goal, 'practice');
  assert.equal(w.Agent.plan('میخوام مرور کنم').goal, 'review');
});
