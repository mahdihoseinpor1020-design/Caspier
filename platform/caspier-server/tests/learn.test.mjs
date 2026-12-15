// The REAL learning core end-to-end against a local PostgreSQL holding the live bot schema + the platform + db/005_learning.sql.
// Run with tests/run.sh tests/learn.test.mjs
// What must hold: every learning endpoint needs a session AND live access (403 otherwise); answers are graded on the server and the
// correct answer is never sent before submit; one submit counts once; exams are built from the bank and scored on the server; the bank
// grows from Gemini (JSON mode, validated, double-checked) when a topic is empty; the coach's free text goes to Gemini with the
// student's real progress and within the daily limits; quota / region / key errors come back as clear Persian messages.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { psql, startShim, makeHarness, setupRoles } from './helpers.mjs';
import { TG_ENV, initData, makeFakeTelegram } from './tg-helpers.mjs';

const A = 730001, B = 730002, E = 730003;
let shim, h, google = [], mode = { gen: 'ok', chat: null }, genN = 0;

function geminiReply(body) {
  const sch = body.generationConfig && body.generationConfig.responseSchema;
  if (sch && sch.properties && sch.properties.questions) {                 // write call: 4 fresh questions about the asked chapter (+1 broken)
    if (mode.gen === 'quota') return { status: 429, body: '{"error":{"status":"RESOURCE_EXHAUSTED"}}' };
    const topic = (body.contents[0].parts[0].text.match(/فصل «([^»]+)»/) || [])[1] || 'فصل';
    const qs = [0, 1, 2, 3].map((k) => { const n = ++genN; return { concept: 'مفهوم ' + n, difficulty: ['easy', 'medium', 'hard', 'medium'][k],
      stem: 'سؤال آزمایشی شماره ' + n + ' درباره‌ی «' + topic + '»: کدام گزینه درست است؟', options: ['گزینه‌ی اول ' + n, 'گزینه‌ی دوم ' + n, 'گزینه‌ی سوم ' + n, 'گزینه‌ی چهارم ' + n],
      correct_index: n % 4, explanation: 'توضیح آزمایشی برای سؤال ' + n + ' که دلیل درستی گزینه را می‌گوید.', why_tempting: 'گزینه‌ی فریبنده', mistake_kind: 'conceptual' }; });
    qs.push({ ...qs[0], stem: 'کوتاه' });
    return { status: 200, text: JSON.stringify({ questions: qs }) };
  }
  if (sch && sch.properties && sch.properties.reviews) {                  // third pass (bank pro review): agrees with every key it is shown
    return { status: 200, text: JSON.stringify({ reviews: [...String(body.contents[0].parts[0].text).matchAll(/کلید پیشنهادی: (\d)/g)].map((m, n) => ({ n, solved_index: +m[1], key_ok: true, steps_ok: true, single_answer: true, language_ok: true })) }) };
  }
  if (sch && sch.properties && sch.properties.answers) {                  // check call: agrees on all but the third question
    const text = body.contents[0].parts[0].text;
    const answers = [...text.matchAll(/سؤال (\d+): [^\n]*شماره (\d+) /g)].map((m) => ({ n: +m[1], index: (+m[2]) % 4, sure: true }));
    if (answers[2]) answers[2].index = (answers[2].index + 1) % 4;
    return { status: 200, text: JSON.stringify({ answers }) };
  }
  if (mode.chat) return mode.chat;
  return { status: 200, text: 'پاسخ جمینای: در دینامیک، شتاب برابر نیروی خالص تقسیم بر جرم است.' };
}
async function fakeFetch(url, init) {
  const u = String(url);
  if (u.startsWith('https://generativelanguage.googleapis.com/')) {
    const body = JSON.parse(init.body); google.push({ url: u, body });
    const r = geminiReply(body);
    const payload = r.body !== undefined ? r.body : JSON.stringify({ candidates: [{ content: { parts: [{ text: r.text }] } }] });
    return new Response(payload, { status: r.status });
  }
  return makeFakeTelegram().fetch(url, init);
}
async function signIn(id) { const r = await h.call('POST', '/api/auth/tg/webapp', { body: { initData: initData({ id }) } }); return { cookie: r.cookie, csrf: r.body.csrf, r }; }
const get = (s, p, o = {}) => h.call('GET', p, { cookie: s.cookie, ...o });
const post = (s, p, body, o = {}) => h.call('POST', p, { cookie: s.cookie, csrf: s.csrf, body, ...o });
const correctOf = async (serveId) => Number(await psql(`select q.correct_index from public.learn_served s join public.learn_questions q on q.id = s.question_id where s.id = '${serveId}'`));
const L = ['الف', 'ب', 'ج', 'د'];
const GEM = () => ({ ...h.env, AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key', AI_API_KEY: '' });

test.before(async () => {
  await setupRoles(); shim = await startShim();
  await psql(`truncate public.casper_members cascade; delete from public.casper_kv where key = 'main_app_release_mode';
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.tg_links, public.panels restart identity cascade;
    delete from public.learn_questions where source = 'gemini';
    insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage) values
      ('${A}', 'verified', now() - interval '3 days', now(), true, 'admitted'),
      ('${B}', 'verified', now() - interval '3 days', null, false, 'under_review'),
      ('${E}', 'verified', now() - interval '3 days', now(), true, 'admitted');`);
  h = makeHarness(shim, { ...TG_ENV, CASPIER_LEGACY_STANDALONE: '', AI_USER_DAILY: '3', AI_PREMIUM_DAILY: '3', LEARN_VERIFY_MODEL: 'checker-model', LEARN_GEN_RPM: '30' }, { fetch: fakeFetch });
});
test.after(async () => { await shim.close(); });

test('LR1 gate: no session → 401; member WITHOUT live access → 403 not_approved on every learning endpoint; nothing reaches Gemini', async () => {
  const routes = [['GET', '/api/learn/state'], ['GET', '/api/learn/home'], ['GET', '/api/learn/progress'], ['GET', '/api/learn/mistakes'], ['GET', '/api/learn/exams'],
    ['POST', '/api/learn/question', {}], ['POST', '/api/learn/answer', { questionId: crypto.randomUUID(), pickedLetter: 'الف' }], ['POST', '/api/learn/coach', { mode: 'ask', message: 'سلام' }],
    ['POST', '/api/learn/exam/start', { count: 5 }], ['POST', '/api/learn/exam/submit', { examId: crypto.randomUUID(), answers: [] }], ['POST', '/api/learn/profile/name', { name: 'x' }]];
  for (const [m, p, body] of routes) assert.equal((await h.call(m, p, { body })).status, 401, 'guest ' + p);
  const b = await signIn(B);
  assert.equal(b.r.body.user.status, 'pending');
  for (const [m, p, body] of routes) { const r = await (m === 'GET' ? get(b, p) : post(b, p, body)); assert.equal(r.status, 403, p); assert.equal(r.body.error, 'not_approved', p); }
  assert.equal(google.length, 0);
});

test('LR2 a fresh learner: real empty state (no fake history), the topic list, home without invented numbers', async () => {
  const a = await signIn(A);
  const st = await get(a, '/api/learn/state');
  assert.equal(st.status, 200); assert.equal(st.body.state.attempts, 0); assert.deepEqual(st.body.state.mastery, {}); assert.equal(st.body.state.streak.current, 0);
  assert.equal(st.body.topics.length, 66); assert.equal(Object.keys(st.body.subjects).length, 4);
  const home = await get(a, '/api/learn/home');
  assert.equal(home.body.stats.totalAttempts, 0); assert.equal(home.body.stats.accuracy, null); assert.deepEqual(home.body.weak, []);
  assert.equal(Number(await psql(`select count(*) from public.learn_questions where source = 'seed' and validated`)), 33);
});

test('LR3 practice: question without the answer → server grading → state moves once; a repeated submit is idempotent', async () => {
  const a = await signIn(A);
  assert.equal((await h.call('POST', '/api/learn/question', { cookie: a.cookie, body: {} })).status, 403, 'POST without CSRF');
  const q = await post(a, '/api/learn/question', {});
  assert.equal(q.status, 200, q.text);
  assert.match(q.body.questionId, /^[0-9a-f-]{36}$/); assert.equal(q.body.question.options.length, 4);
  assert.doesNotMatch(q.text, /correct|explanation|reasoning|why_tempting|whyTempting/i, 'nothing about the answer before submit');
  const ci = await correctOf(q.body.questionId);
  const ans = await post(a, '/api/learn/answer', { questionId: q.body.questionId, pickedLetter: L[ci], confidence: 'خیلی مطمئن', elapsedMs: 30000 });
  assert.equal(ans.status, 200, ans.text);
  assert.equal(ans.body.correct, true); assert.equal(ans.body.correctLetter, L[ci]); assert.ok(ans.body.reasoning.length > 10); assert.ok(ans.body.diagnosis);
  assert.equal(ans.body.state.attempts, 1); assert.equal(ans.body.state.correct, 1); assert.equal(ans.body.state.mastery[q.body.question.topic], 53);
  assert.equal(ans.body.state.calib.sure.total, 1); assert.equal(ans.body.state.studySec, 50);
  const dup = await post(a, '/api/learn/answer', { questionId: q.body.questionId, pickedLetter: L[(ci + 1) % 4] });
  assert.equal(dup.status, 200); assert.equal(dup.body.duplicate, true); assert.equal(dup.body.correct, true, 'the first answer stands');
  assert.equal((await get(a, '/api/learn/state')).body.state.attempts, 1, 'counted once');
  /* a wrong answer → a mistake pattern with the real question as its sample */
  const q2 = await post(a, '/api/learn/question', {});
  const ci2 = await correctOf(q2.body.questionId);
  const w = await post(a, '/api/learn/answer', { questionId: q2.body.questionId, pickedLetter: L[(ci2 + 1) % 4], confidence: 'حدس زدم' });
  assert.equal(w.body.correct, false); assert.equal(w.body.diagnosis.category, 'knowledge_gap');
  const mk = await get(a, '/api/learn/mistakes');
  assert.equal(mk.body.patterns.length, 1); assert.equal(mk.body.patterns[0].sample.questionText, q2.body.question.questionText);
  assert.equal(Number(await psql(`select count(*) from public.learn_attempts a join public.tg_links l on l.user_id = a.user_id where l.tg_id = ${A}`)), 2);
  const pr = await get(a, '/api/learn/progress'); assert.equal(Object.keys(pr.body.mastery).length >= 1, true); assert.equal(pr.body.trend.length, 1);
});

test('LR4 a question belongs to the account that got it; unknown / foreign ids are 404 with a Persian message', async () => {
  const a = await signIn(A), e = await signIn(E);
  const q = await post(a, '/api/learn/question', {});
  const r = await post(e, '/api/learn/answer', { questionId: q.body.questionId, pickedLetter: 'الف' });
  assert.equal(r.status, 404); assert.match(r.body.message, /سؤال/);
  assert.equal((await post(e, '/api/learn/answer', { questionId: 'not-a-uuid', pickedLetter: 'الف' })).status, 404);
  assert.equal((await post(a, '/api/learn/answer', { questionId: q.body.questionId, pickedLetter: 'ه' })).status, 400);
});

test('LR5 an empty chapter is filled on demand by Gemini (JSON mode, validated, double-checked) and then served from the database', async () => {
  const a = await signIn(A);
  const before = google.length;
  const q = await post(a, '/api/learn/question', { topic: 'دینامیک' });
  assert.equal(q.status, 200, q.text);
  assert.equal(q.body.question.topic, 'دینامیک'); assert.equal(q.body.question.subject, 'فیزیک');
  const calls = google.slice(before);
  assert.equal(calls.length, 4, 'one write + one blind check + one selective strong-model recheck + one Bank Pro review');
  assert.equal(calls[0].body.generationConfig.responseMimeType, 'application/json'); assert.ok(calls[0].body.generationConfig.responseSchema);
  assert.match(calls[1].url, /checker-model/);
  assert.notEqual(calls[2].url, calls[1].url);
  assert.equal(calls[2].body.generationConfig.thinkingConfig.thinkingBudget, 1024);
  assert.ok(calls[3].body.generationConfig.responseSchema.properties.reviews);
  assert.equal(Number(await psql(`select count(*) from public.learn_questions where topic_id = 'p12-2' and source = 'gemini' and validated`)), 4, '4 valid questions remain after the strong-model recheck rescues the blind-judge false negative');
  const again = await post(a, '/api/learn/question', { topic: 'دینامیک' });
  assert.equal(again.status, 200); assert.equal(google.length, before + 4, 'the next one comes from the database');
});

test('LR6 bank empty and Gemini out of quota → 503 with a clear Persian message (no fake question)', async () => {
  const a = await signIn(A);
  mode.gen = 'quota';
  const r = await post(a, '/api/learn/question', { topic: 'نوسان و موج' });
  mode.gen = 'ok';
  assert.equal(r.status, 503); assert.equal(r.body.error, 'bank_empty'); assert.match(r.body.message, /بانک سؤال/);
});

test('LR7 exam: built from the bank, no answers sent, scored on the server, stored once, feeds the learner model', async () => {
  const e = await signIn(E);
  await post(e, '/api/learn/profile/exam-goal', { subject: 'زیست‌شناسی', examDateISO: '2027-06-20T00:00:00.000Z' });
  const st = await post(e, '/api/learn/exam/start', { count: 5, minutes: 10 });
  assert.equal(st.status, 200, st.text);
  assert.equal(st.body.questions.length, 5); assert.equal(st.body.durationSec, 600);
  assert.ok(st.body.questions.every((q) => q.subject === 'زیست‌شناسی'), 'the exam follows the student\'s subject');
  assert.doesNotMatch(st.text, /correct|explanation|reasoning|why/i);
  const ids = st.body.questions.map((q) => q.bankId);
  const cis = (await psql(`select id, correct_index from public.learn_questions where id in (${ids.map((x) => `'${x}'`).join(',')})`)).split('\n').reduce((m, l) => { const [id, c] = l.split('|'); m[id] = +c; return m; }, {});
  const answers = ids.map((id, i) => (i === 4 ? null : i === 3 ? L[(cis[id] + 1) % 4] : L[cis[id]]));
  const sub = await post(e, '/api/learn/exam/submit', { examId: st.body.examId, answers });
  assert.equal(sub.status, 200, sub.text);
  assert.equal(sub.body.correct, 3); assert.equal(sub.body.blank, 1); assert.equal(sub.body.pct, 60); assert.equal(sub.body.items.length, 5);
  assert.equal(sub.body.items[3].correct, false); assert.equal(sub.body.items[3].correctLetter, L[cis[ids[3]]]); assert.ok(sub.body.items[3].reasoning);
  assert.ok(Array.isArray(sub.body.strong) && Array.isArray(sub.body.weak)); assert.equal(sub.body.kinds.blank, 1);
  assert.equal(sub.body.state.exams.count, 1); assert.equal(sub.body.state.attempts, 5);
  const again = await post(e, '/api/learn/exam/submit', { examId: st.body.examId, answers: ids.map((id) => L[cis[id]]) });
  assert.equal(again.body.duplicate, true); assert.equal(again.body.correct, 3, 'cannot be re-submitted for a better score');
  assert.equal(Number(await psql(`select count(*) from public.learn_attempts where exam_id = '${st.body.examId}'`)), 5);
  const res = await get(e, '/api/learn/exam/' + st.body.examId); assert.equal(res.body.submitted, true); assert.equal(res.body.result.pct, 60);
  const list = await get(e, '/api/learn/exams'); assert.equal(list.body.exams[0].score_pct, 60);
  const a = await signIn(A); assert.equal((await get(a, '/api/learn/exam/' + st.body.examId)).status, 404, 'someone else\'s exam');
});

test('LR8 coach: chips answer from real data (no AI spent); free text goes to Gemini with the real progress brief; daily limit respected', async () => {
  const a = await signIn(A);
  const g0 = google.length, c0 = h.aiCalls.length;
  const plan = await post(a, '/api/learn/coach', { mode: 'plan' });
  assert.equal(plan.status, 200); assert.equal(plan.body.source, 'data'); assert.match(plan.body.reply, /دقت کلی/);
  assert.equal(google.length, g0); assert.equal(h.aiCalls.length, c0);
  const r = await post(a, '/api/learn/coach', { mode: 'ask', message: 'قانون دوم نیوتون رو توضیح بده', history: [{ role: 'user', content: 'سلام' }, { role: 'assistant', content: 'سلام! بپرس.' }] }, { e: GEM() });
  assert.equal(r.status, 200, r.text); assert.equal(r.body.source, 'gemini'); assert.match(r.body.reply, /شتاب/);
  const call = google[google.length - 1].body;
  const sys = call.systemInstruction.parts[0].text;
  assert.match(sys, /کنکور تجربی/); assert.match(sys, /پاسخ‌های ثبت‌شده: [0-9]+/); assert.match(sys, /اشتباه‌های اخیر|ضعیف‌ترین مباحث/);
  assert.equal(call.contents[call.contents.length - 1].parts[0].text, 'قانون دوم نیوتون رو توضیح بده'); assert.equal(call.contents.length, 3);
  await post(a, '/api/learn/coach', { message: 'دوم' }, { e: GEM() });
  await post(a, '/api/learn/coach', { message: 'سوم' }, { e: GEM() });
  const over = await post(a, '/api/learn/coach', { message: 'چهارم' }, { e: GEM() });
  assert.equal(over.status, 429); assert.match(over.body.message, /سهمیه/);
});

test('LR9 Gemini quota / region / bad key → clear Persian messages', async () => {
  const e = await signIn(E);
  const cases = [[{ status: 429, body: '{"error":{"status":"RESOURCE_EXHAUSTED"}}' }, 429, 'ai_quota', /سهمیه/],
    [{ status: 400, body: '{"error":{"message":"User location is not supported for the API use."}}' }, 503, 'ai_region_blocked', /منطقه/],
    [{ status: 400, body: '{"error":{"message":"API key not valid. Please pass a valid API key."}}' }, 503, 'ai_key_invalid', /کلید/]];
  for (const [reply, status, code, re] of cases) {
    mode.chat = reply;
    const r = await post(e, '/api/learn/coach', { message: 'سؤال ' + code }, { e: GEM() });
    assert.equal(r.status, status, code); assert.equal(r.body.error, code); assert.match(r.body.message, re);
  }
  mode.chat = null;
});

test('LR10 profile name / exam goal persist on the server; subject scopes practice', async () => {
  const e = await signIn(E);
  assert.equal((await post(e, '/api/learn/profile/name', { name: '  سارا  ' })).body.name, 'سارا');
  assert.equal((await get(e, '/api/learn/state')).body.state.name, 'سارا');
  assert.doesNotMatch((await post(e, '/api/learn/profile/name', { name: '<b>سارا</b>' })).body.name, /[<>]/);
  assert.equal((await post(e, '/api/learn/profile/name', { name: '   ' })).status, 400);
  const g = await post(e, '/api/learn/profile/exam-goal', { subject: 'فیزیک', examDateISO: '2027-06-20' });
  assert.equal(g.body.subject, 'فیزیک');
  const q = await post(e, '/api/learn/question', {});
  assert.equal(q.status, 200); assert.equal(q.body.question.subject, 'فیزیک', 'only physics after choosing physics');
  assert.equal((await post(e, '/api/learn/profile/exam-goal', { subject: 'x', examDateISO: 'nope' })).status, 400);
});

test('LR11 the scheduled top-up needs the HMAC of APP_SECRET; with it, it fills the emptiest chapters inside the budget', async () => {
  assert.equal((await h.call('POST', '/api/learn/topup', { body: {}, origin: null })).status, 401);
  const ts = String(Math.floor(Date.now() / 1000));
  const bad = await h.call('POST', '/api/learn/topup', { body: {}, origin: null, headers: { 'x-caspier-learn-ts': ts, 'x-caspier-learn-sig': 'f'.repeat(64) } });
  assert.equal(bad.status, 401);
  const old = String(Math.floor(Date.now() / 1000) - 3600);
  const sigOld = crypto.createHmac('sha256', h.env.APP_SECRET).update('learn-topup|' + old).digest('hex');
  assert.equal((await h.call('POST', '/api/learn/topup', { body: {}, origin: null, headers: { 'x-caspier-learn-ts': old, 'x-caspier-learn-sig': sigOld } })).status, 401, 'replayed');
  const sig = crypto.createHmac('sha256', h.env.APP_SECRET).update('learn-topup|' + ts).digest('hex');
  const before = Number(await psql(`select count(*) from public.learn_questions where validated`));
  const r = await h.call('POST', '/api/learn/topup', { body: { batches: 2 }, origin: null, headers: { 'x-caspier-learn-ts': ts, 'x-caspier-learn-sig': sig } });
  assert.equal(r.status, 200, r.text); assert.equal(r.body.batches.length, 2); assert.equal(r.body.batches[0].before, 0, 'the emptiest chapters first');
  const added = r.body.batches.reduce((n, b) => n + b.inserted, 0);
  assert.ok(added > 0); assert.equal(Number(await psql(`select count(*) from public.learn_questions where validated`)), before + added);
});

test('LR12 the database: RLS on every learning table, anon/authenticated can execute no learning function', async () => {
  assert.equal(await psql(`select count(*) from pg_tables where schemaname = 'public' and tablename like 'learn\\_%' and not rowsecurity`), '0');
  assert.equal(await psql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'learn\\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`), '0');
  await assert.rejects(psql('select count(*) from public.learn_questions', { user: 'anon' }));
});

test('LR13 two learners asking for the same empty chapter at once share ONE generation job; /api/health shows the bank per subject', async () => {
  const { LEARN_TOPICS } = await import('../worker/worker.mjs');
  const have = new Set((await psql(`select string_agg(distinct topic_id, ',') from public.learn_questions`)).split(','));
  const t = LEARN_TOPICS.find((x) => !have.has(x.id));
  assert.ok(t, 'an empty chapter');
  const a = await signIn(A), e = await signIn(E);
  const before = google.length;
  const [q1, q2] = await Promise.all([post(a, '/api/learn/question', { topic: t.title }), post(e, '/api/learn/question', { topic: t.title })]);
  assert.equal(q1.status, 200, q1.text); assert.equal(q2.status, 200, q2.text);
  assert.equal(google.length - before, 4, 'one write + one blind check + one selective strong-model recheck + one review for both learners');
  const hl = await h.call('GET', '/api/health', { headers: { 'x-caspier-engineer': 'e'.repeat(32) } });
  const bank = hl.body.config.learn.bank;
  assert.ok(bank && typeof bank.total === 'number' && bank.total >= 33);
  for (const s of ['biology', 'chemistry', 'physics', 'math']) assert.equal(typeof bank[s], 'number', s);
  assert.equal(bank.biology + bank.chemistry + bank.physics + bank.math, bank.total);
});
