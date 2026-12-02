/* v13.1 — student memory + behaviour analysis (CaspierMemory) and what it hands to the online model.
   Contract: analysis only from REAL live attempts (seed/demo data never counts); nothing that identifies the student leaves the
   device; limits hold; the switch really switches it off; restore / forget behave; the brief is honest when data is thin. */
const test = require('node:test'), assert = require('node:assert/strict');
const { load, STACK } = require('./harness.cjs');

const json = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });
function mk(opts = {}) {
  const calls = [];
  const globals = { __CASPIER_TEST_NOLOCK: true, AbortController, fetch: async (u, init) => { calls.push({ u: String(u), init }); return opts.fetch ? opts.fetch(String(u), init) : json({}, 500); } };
  const w = load(STACK.concat(['student-memory.js', 'ai-config.js', 'agent.js']), { globals });
  if (opts.setting) w.Settings = { get: k => opts.setting[k] };
  return { w, calls, llm: () => calls.filter(c => /gapgpt/.test(c.u)) };
}
let t0 = Date.now();
function attempts(w, spec) {                                  // spec: [topic, correct, ms] …  newest last
  const st = w.DEMO.state; st.adaptive = st.adaptive || { attempts: [], misconceptions: [], concepts: {} };
  spec.forEach((s, i) => st.adaptive.attempts.push({ at: t0 - (spec.length - i) * 36e5, concept: s[0], topic: s[0], form: 'mcq', difficulty: 'medium', correct: s[1], conf: s[1] ? 0.9 : 0.65, ms: s[2], hints: 0, category: 'x', mode: s[3] || 'live' }));
}
const mixed = () => {
  const a = []; for (let i = 0; i < 12; i++) a.push(['ژنتیک', i % 5 === 0, 31000]); for (let i = 0; i < 12; i++) a.push(['سلول', i % 6 !== 0, 9000]); return a;
};

test('M1 thin data is stated honestly — no invented patterns', () => {
  const { w } = mk(); attempts(w, [['ژنتیک', true, 8000], ['سلول', false, 9000]]);
  const a = w.CaspierMemory.analyze(); assert.equal(a.ready, false); assert.equal(a.n, 2);
  const b = w.CaspierMemory.brief(); assert.match(b, /داده‌ی رفتاری کافی نیست/); assert.match(b, /چیزی درباره‌ی الگوهای او فرض نکن/);
});

test('M2 real attempts produce a grounded analysis (weak topic, speed) and the brief carries it', () => {
  const { w } = mk(); attempts(w, mixed());
  const a = w.CaspierMemory.analyze(); assert.equal(a.ready, true); assert.equal(a.n, 24);
  assert.ok(a.weak.length && /ژنتیک/.test(a.weak[0].t), 'weakest topic is the one answered wrong most');
  assert.ok(a.accuracy > 0.3 && a.accuracy < 0.8);
  assert.match(w.CaspierMemory.brief(), /ژنتیک/);
});

test('M3 seed / demo attempts never count as the student\'s behaviour', () => {
  const { w } = mk(); attempts(w, Array.from({ length: 30 }, () => ['ژنتیک', false, 40000, 'seed']));
  const a = w.CaspierMemory.analyze(); assert.equal(a.n, 0); assert.equal(a.ready, false);
});

test('M4 nothing identifying leaves the device (name, e-mail, phone-like digits) — brief and chat context', () => {
  const { w } = mk(); w.DEMO.state.name = 'علیرضا'; attempts(w, mixed());
  w.CaspierMemory.add('u', 'من علیرضا هستم، ایمیلم ali@example.com و شماره‌ام ۰۹۱۲۳۴۵۶۷۸۹ است. ژنتیک سخته');
  w.CaspierMemory.add('a', 'باشه علیرضا، با ژنتیک شروع می‌کنیم.');
  w.CaspierMemory.add('u', 'ممنون');
  const fm = w.CaspierMemory.forModel(), blob = JSON.stringify(fm);
  assert.ok(!/علیرضا|example\.com|۰۹۱۲۳۴۵۶۷۸۹|09123456789/.test(blob), blob);
  assert.ok(Array.isArray(fm.history) && fm.history.length >= 1 && typeof fm.brief === 'string');
  assert.ok(fm.history.every(m => m.role === 'user' || m.role === 'assistant'));
  assert.ok(fm.history.length <= 6);
});

test('M5 the switch really switches it off: nothing is attached when onlineMemory is false', () => {
  const { w } = mk({ setting: { onlineMemory: false } }); attempts(w, mixed()); w.CaspierMemory.add('u', 'سلام'); w.CaspierMemory.add('a', 'سلام!'); w.CaspierMemory.add('u', 'ژنتیک');
  assert.deepEqual(JSON.parse(JSON.stringify(w.CaspierMemory.forModel())), {});
});

test('M6 limits hold: messages per thread, number of threads, text length, markup stripped', () => {
  const { w } = mk();
  for (let i = 0; i < 120; i++) w.CaspierMemory.add(i % 2 ? 'a' : 'u', 'پیام ' + i);
  assert.ok(w.CaspierMemory.currentMessages().length <= 80);
  for (let i = 0; i < 45; i++) { w.CaspierMemory.newThread(); w.CaspierMemory.add('u', 'موضوع ' + i); w.CaspierMemory.add('a', 'پاسخ ' + i); }
  assert.ok(w.CaspierMemory.list().length <= 30);
  w.CaspierMemory.newThread(); const m = w.CaspierMemory.add('u', '<img src=x onerror=alert(1)>' + 'الف'.repeat(4000));
  assert.ok(m.t.length <= 1600 && !/[<>]/.test(m.t));
});

test('M7 persistence: a thread survives a reload and the latest recent thread is resumed', () => {
  const { w } = mk(); w.CaspierMemory.add('u', 'ژنتیک چیست؟'); w.CaspierMemory.add('a', 'علم وراثت است.'); w.CaspierMemory.flush();
  assert.ok([...w.__store.keys()].some(k => /chat/.test(k)), 'chat written through CaspierStore');
  w.CaspierMemory._test.reload();
  const msgs = w.CaspierMemory.currentMessages(); assert.equal(msgs.length, 2); assert.equal(msgs[0].t, 'ژنتیک چیست؟');
});

test('M8 self-analysis questions are recognised, topical ones are not', () => {
  const { w } = mk(), q = w.CaspierMemory.isSelfAnalysisQ;
  ['رفتار من رو تحلیل کن', 'نقاط ضعف من چیه؟', 'منو بشناس', 'الگوی درس خوندن من چطوره'].forEach(s => assert.equal(q(s), true, s));
  ['رفتار حیوانات چیست؟', 'چرا آسمان آبی است؟', 'ژنتیک چیست', 'سلام'].forEach(s => assert.equal(q(s), false, s));
});

test('M9 greeting proves memory only from stored facts; null when there is nothing true to say', () => {
  const { w } = mk(); assert.equal(w.CaspierMemory.greeting(), null);
  w.CaspierMemory.add('u', 'درباره‌ی وراثت بپرس'); w.CaspierMemory.add('a', 'باشه'); w.CaspierMemory.newThread();
  const g = w.CaspierMemory.greeting(); assert.ok(g && /وراثت/.test(g.text) && g.prevId && g.chips.includes('ادامه‌ی همان گفتگو'));
});

test('M10 forget wipes threads, memory and storage; remove() deletes one thread', () => {
  const { w } = mk(); w.CaspierMemory.add('u', 'الف'); w.CaspierMemory.add('a', 'ب'); const id = w.CaspierMemory.currentId; w.CaspierMemory.flush();
  w.CaspierMemory.remove(id); assert.equal(w.CaspierMemory.list().length, 0);
  w.CaspierMemory.add('u', 'ج'); w.CaspierMemory.forgetAll(); w.CaspierMemory.flush();
  const s = w.CaspierMemory.snapshot(); assert.equal(s.threads, 0); assert.equal(s.turns, 0);
  assert.ok(![...w.__store.entries()].some(([k, v]) => /chat|memory/.test(k) && /ج/.test(v)), 'no text survives in storage');
});

test('M11 the online request carries history + brief only while the memory switch is on, and never a name', async () => {
  const llm = async (u) => /gapgpt/.test(u) ? json({ choices: [{ message: { content: 'پاسخ آزمایشی برای تست حافظه نوشته شد.' } }] }) : json({ query: { pages: {} } });
  for (const on of [true, false]) {
    const a = mk({ fetch: llm, setting: { onlineMemory: on } }); a.w.DEMO.state.name = 'علیرضا'; attempts(a.w, mixed());
    a.w.CaspierMemory.add('u', 'ژنتیک رو نمی‌فهمم'); a.w.CaspierMemory.add('a', 'بیا از اول شروع کنیم.'); a.w.CaspierMemory.add('u', 'چرا آسمان آبی است؟');
    const r = await a.w.Agent.askOnline('چرا آسمان آبی است؟', a.w.CaspierMemory.forModel());
    assert.equal(r.ok, true);
    const body = JSON.parse(a.llm()[0].init.body), sys = body.messages[0].content;
    assert.ok(!/علیرضا/.test(JSON.stringify(body)));
    assert.equal(body.messages[body.messages.length - 1].role, 'user'); assert.equal(body.messages[body.messages.length - 1].content, 'چرا آسمان آبی است؟');
    if (on) { assert.match(sys, /پروفایل دانش‌آموز/); assert.ok(body.messages.length > 2, 'history attached'); }
    else { assert.ok(!/پروفایل دانش‌آموز/.test(sys)); assert.equal(body.messages.length, 2); }
  }
});
