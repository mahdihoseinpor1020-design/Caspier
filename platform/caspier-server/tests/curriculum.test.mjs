// The curriculum layer end-to-end against a local PostgreSQL holding the live bot schema + the platform + 005 learning + 006/007 curriculum.
// Run with tests/run.sh tests/curriculum.test.mjs
// What must hold: the official textbook map is served behind session + live access; search finds lessons by Persian text whatever the
// letter forms; a chapter of any mapped book can be practised and its empty pool is filled by GROUNDED generation that keeps only
// questions the independent check solved the same way AND judged in-scope and consistent with the book; every such question carries a
// «کتاب …، صفحهٔ …» citation; the coach gets the matching book pages; a student can report an error, three reports hide the question,
// admins (only) review the queue and keep / fix / retire; the scheduled top-up with scope=curriculum walks the emptiest mapped chapters.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { psql, startShim, makeHarness, setupRoles } from './helpers.mjs';
import { TG_ENV, ADMIN, initData, makeFakeTelegram } from './tg-helpers.mjs';

const A = 740001, B = 740002, E = 740003;
let shim, h, google = [], genN = 0, verifyMode = 'mixed';

function geminiReply(body) {
  const sch = body.generationConfig && body.generationConfig.responseSchema;
  const text = body.contents[0].parts[0].text;
  if (sch && sch.properties && sch.properties.questions) {                 // write call: 4 questions about the asked chapter (+1 broken)
    const ch = (text.match(/فصل «([^»]+)»/) || [])[1] || 'فصل';
    const qs = [0, 1, 2, 3].map((k) => { const n = ++genN; return { concept: 'مفهوم ' + n, difficulty: ['easy', 'medium', 'hard', 'medium'][k],
      stem: 'سؤال درسی شماره ' + n + ' دربارهٔ «' + ch + '»: کدام گزینه درست است؟', options: ['گزینهٔ اول ' + n, 'گزینهٔ دوم ' + n, 'گزینهٔ سوم ' + n, 'گزینهٔ چهارم ' + n],
      correct_index: n % 4, explanation: 'توضیح آموزشی سؤال ' + n + ' که دلیل درستی گزینه را مطابق کتاب می‌گوید.', why_tempting: 'گزینهٔ فریبنده', mistake_kind: 'conceptual' }; });
    qs.push({ ...qs[0], stem: 'کوتاه' });
    return { status: 200, text: JSON.stringify({ questions: qs }) };
  }
  if (sch && sch.properties && sch.properties.reviews) {                  // third pass (bank pro review): agrees with every key it is shown
    return { status: 200, text: JSON.stringify({ reviews: [...String(text).matchAll(/کلید پیشنهادی: (\d)/g)].map((m, n) => ({ n, solved_index: +m[1], key_ok: true, steps_ok: true, single_answer: true, language_ok: true })) }) };
  }
  if (sch && sch.properties && sch.properties.answers) {                  // the independent check
    const grounded = !!(sch.properties.answers.items.properties.in_scope);
    const answers = [...text.matchAll(/سؤال (\d+): [^\n]*شماره (\d+) /g)].map((m) => ({ n: +m[1], index: (+m[2]) % 4, sure: true, ...(grounded ? { in_scope: true, consistent: true } : {}) }));
    if (verifyMode === 'mixed') {
      if (answers[1]) answers[1].index = (answers[1].index + 1) % 4;      // disagrees with the key → dropped
      if (answers[2] && grounded) answers[2].in_scope = false;            // outside this part of the book → dropped
      if (answers[3] && grounded) answers[3].consistent = false;          // not consistent with the book → dropped
    }
    return { status: 200, text: JSON.stringify({ answers }) };
  }
  return { status: 200, text: 'قانون لنز می‌گوید جریان القایی با تغییر شار مخالفت می‌کند.\nمنبع: کتاب فیزیک (۲)' };
}
async function fakeFetch(url, init) {
  const u = String(url);
  if (u.startsWith('https://generativelanguage.googleapis.com/')) {
    const body = JSON.parse(init.body); google.push({ url: u, body });
    const r = geminiReply(body);
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: r.text }] } }] }), { status: r.status });
  }
  return makeFakeTelegram().fetch(url, init);
}
async function signIn(id) { const r = await h.call('POST', '/api/auth/tg/webapp', { body: { initData: initData({ id }) } }); return { cookie: r.cookie, csrf: r.body.csrf, r }; }
const get = (s, p, o = {}) => h.call('GET', p, { cookie: s.cookie, ...o });
const post = (s, p, body, o = {}) => h.call('POST', p, { cookie: s.cookie, csrf: s.csrf, body, ...o });
const L = ['الف', 'ب', 'ج', 'د'];

test.before(async () => {
  await setupRoles(); shim = await startShim();
  await psql(`truncate public.casper_members cascade; delete from public.casper_kv where key = 'main_app_release_mode';
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.tg_links, public.panels restart identity cascade;
    delete from public.learn_reports; delete from public.learn_questions where source = 'gemini'; delete from public.cur_passages; delete from public.cur_concepts;
    insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage) values
      ('${A}', 'verified', now() - interval '3 days', now(), true, 'admitted'),
      ('${B}', 'verified', now() - interval '3 days', null, false, 'under_review'),
      ('${E}', 'verified', now() - interval '3 days', now(), true, 'admitted'),
      ('${ADMIN}', 'verified', now() - interval '3 days', now(), true, 'admitted');`);
  h = makeHarness(shim, { ...TG_ENV, CASPIER_LEGACY_STANDALONE: '', AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key', AI_API_KEY: '', AI_USER_DAILY: '5', AI_PREMIUM_DAILY: '5',
    LEARN_VERIFY_MODEL: 'checker-model', LEARN_GEN_RPM: '30' }, { fetch: fakeFetch });
});
test.after(async () => { await shim.close(); });

test('CU1 the textbook map: session + live access required; books of a stream and grade with chapters, lessons and printed pages', async () => {
  assert.equal((await h.call('GET', '/api/learn/curriculum')).status, 401);
  const b = await signIn(B);
  assert.equal((await get(b, '/api/learn/curriculum')).status, 403);
  const a = await signIn(A);
  const r = await get(a, '/api/learn/curriculum?stream=tajrobi&grade=10');
  assert.equal(r.status, 200, r.text);
  const bio = r.body.books.find((x) => x.code === '110216');
  assert.equal(bio.title, 'زیست شناسی (۱)'); assert.equal(bio.toc_status, 'mapped'); assert.match(bio.page_url, /^http:\/\/chap\.sch\.ir\/books\/\d+$/);
  assert.equal(bio.chapters.length, 7); assert.equal(bio.chapters[1].title, 'گوارش و جذب مواد'); assert.equal(bio.chapters[1].topic_id, 'b10-2', 'the Tajrobi topic it continues');
  assert.deepEqual(bio.chapters[1].lessons.map((l) => [l.page_from, l.page_to]), [[18, 24], [25, 29], [30, 32]]);
  assert.ok(r.body.books.every((x) => x.grade === 10 && x.streams.includes('tajrobi')));
  assert.ok(r.body.books.some((x) => x.subject === 'persian_lit'), 'general subjects are in every stream');
  const en = await get(a, '/api/learn/curriculum?stream=ensani&grade=12');
  assert.ok(en.body.books.some((x) => x.subject === 'philosophy' && x.chapters.length === 3));
  assert.ok(!en.body.books.some((x) => x.subject === 'biology'));
});

test('CU2 search finds lessons by Persian text whatever the letter forms; each hit carries a «کتاب …، صفحهٔ …» citation', async () => {
  const a = await signIn(A);
  const r = await get(a, '/api/learn/search?q=' + encodeURIComponent('قانون لنز چيست؟'));     // Arabic yeh on purpose
  assert.equal(r.status, 200, r.text);
  const hit = r.body.lessons.find((l) => l.lesson_title === 'قانون لنز');
  assert.ok(hit, JSON.stringify(r.body.lessons.map((l) => l.lesson_title)));
  assert.match(hit.cite, /^کتاب فیزیک \(۲\)، فصل [۳۴] «.+»، «قانون لنز»، صفحهٔ [۰-۹]+ تا [۰-۹]+$/);
  assert.equal((await get(a, '/api/learn/search?q=')).status, 400);
  const bp = await get(a, '/api/learn/blueprint?book=112210');
  assert.equal(bp.status, 200, bp.text); assert.equal(bp.body.parts.filter((x) => x.term === 'final').reduce((n, x) => n + Number(x.marks), 0), 20);
  assert.ok(bp.body.parts.every((x) => /^https:\/\/www\.oerp\.ir\//.test(x.source_url) && x.year === '1404-1405'));
  assert.equal((await get(a, '/api/learn/blueprint?book=x')).status, 400);
});

test('CU3 practise a chapter of any mapped book: grounded generation keeps only questions the independent check agreed with, in scope and consistent', async () => {
  const a = await signIn(A);
  google.length = 0;
  const q = await post(a, '/api/learn/question', { chapterKey: 'k112209-4' });            // فیزیک (۳) ریاضی — برهم‌کنش‌های موج: empty pool
  assert.equal(q.status, 200, q.text);
  const gen = google.find((g) => g.body.generationConfig.responseSchema.properties.questions);
  const prompt = gen.body.contents[0].parts[0].text;
  assert.match(prompt, /کتاب درسی «فیزیک \(۳\)» پایهٔ دوازدهم، فصل «برهم‌کنش‌های موج»/); assert.match(prompt, /صفحه‌های [۰-۹]+ تا [۰-۹]+/);
  assert.match(gen.body.systemInstruction.parts[0].text, /فقط بر پایهٔ کتاب درسی رسمی/);
  const chk = google.find((g) => g.body.generationConfig.responseSchema.properties.answers);
  assert.ok(!/correct_index|گزینهٔ درست:/.test(chk.body.contents[0].parts[0].text), 'the checker never sees the key');
  const rows = JSON.parse(await psql(`select coalesce(json_agg(json_build_object('lesson', lesson_key, 'cite', cite, 'verify', verify, 'subject', subject, 'topic', topic_id)), '[]') from public.learn_questions where source = 'gemini' and topic_id = 'k112209-4'`));
  assert.equal(rows.length, 1, 'of 4 valid: one disagreed, one out of the book, one inconsistent → 1 kept');
  assert.match(rows[0].lesson, /^k112209-4-\d$/); assert.equal(rows[0].subject, 'physics');
  assert.match(rows[0].cite, /^کتاب فیزیک \(۳\)، فصل ۴ «برهم‌کنش‌های موج»/); assert.equal(rows[0].verify.stage2, 'in_scope_and_consistent'); assert.equal(rows[0].verify.grounded_on, 'book_pages');
  assert.match(q.body.question.source, /^کتاب فیزیک \(۳\)، فصل ۴/); assert.equal(q.body.question.subject, 'فیزیک');
  assert.doesNotMatch(q.text, /correct|explanation|why_tempting/i);
  const ci = Number(await psql(`select q.correct_index from public.learn_served s join public.learn_questions q on q.id = s.question_id where s.id = '${q.body.questionId}'`));
  const ans = await post(a, '/api/learn/answer', { questionId: q.body.questionId, pickedLetter: L[ci] });
  assert.equal(ans.status, 200, ans.text); assert.equal(ans.body.correct, true); assert.equal(ans.body.source, rows[0].cite);
  /* a Tajrobi question of the original bank gets the chapter's citation too */
  const t = await post(a, '/api/learn/question', { topic: 'گوارش و جذب مواد' });
  assert.equal(t.status, 200, t.text); assert.match(t.body.question.source, /^کتاب زیست شناسی \(۱\)، فصل ۲ «گوارش و جذب مواد»، صفحهٔ ۱۷ تا ۳۲$/);
  assert.equal((await post(a, '/api/learn/question', { chapterKey: 'k999999-1' })).status, 404);
  assert.equal(Number(await psql(`select count(*) from public.cur_concepts where lesson_key like 'k112209-4-%'`)), 1, 'concepts come only from kept questions');
});

test('CU4 the scheduled top-up with scope=curriculum fills the emptiest mapped chapters (inside the budget); without scope it is the old Tajrobi top-up', async () => {
  verifyMode = 'all';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', h.env.APP_SECRET).update('learn-topup|' + ts).digest('hex');
  const r = await h.call('POST', '/api/learn/topup', { body: { batches: 2, scope: 'curriculum' }, origin: null, headers: { 'x-caspier-learn-ts': ts, 'x-caspier-learn-sig': sig } });
  assert.equal(r.status, 200, r.text); assert.equal(r.body.batches.length, 2);
  assert.ok(r.body.batches.every((b) => /^k\d{6}-\d+-\d+$/.test(b.lesson) && b.before === 0), JSON.stringify(r.body.batches));
  const added = r.body.batches.reduce((n, b) => n + b.inserted, 0);
  assert.equal(added, 8, 'all four of each batch pass when the check agrees');
  assert.equal(Number(await psql(`select count(*) from public.learn_questions where source = 'gemini' and (cite is null or lesson_key is null)`)), 0);
  verifyMode = 'mixed';
});

test('CU5 «گزارش اشتباه»: one report per person, three hide the question, only admins see the queue and keep / fix / retire', async () => {
  const [a, e, adm] = [await signIn(A), await signIn(E), await signIn(ADMIN)];
  const qid = await psql(`select id from public.learn_questions where source = 'gemini' and topic_id = 'k112209-4' limit 1`);
  const r1 = await post(a, '/api/learn/report', { bankId: qid, reason: 'wrong_key', note: 'به نظرم گزینهٔ دوم درست است' });
  assert.equal(r1.status, 200, r1.text); assert.equal(r1.body.duplicate, false); assert.match(r1.body.message, /گزارشت ثبت شد/);
  assert.equal((await post(a, '/api/learn/report', { bankId: qid, reason: 'typo' })).body.duplicate, true);
  assert.equal((await post(a, '/api/learn/report', { bankId: 'nope' })).status, 400);
  assert.equal((await post(a, '/api/learn/report', { bankId: crypto.randomUUID() })).status, 404);
  await post(e, '/api/learn/report', { bankId: qid, reason: 'ambiguous' });
  assert.equal(await psql(`select validated::text || status from public.learn_questions where id = '${qid}'`), 'trueactive', 'two reports: still served');
  await post(adm, '/api/learn/report', { bankId: qid, reason: 'out_of_book' });
  assert.equal(await psql(`select validated::text || status from public.learn_questions where id = '${qid}'`), 'falseflagged', 'three reports: hidden until reviewed');
  assert.equal((await get(a, '/api/learn/admin/reports')).status, 403, 'students do not see the queue');
  const qu = await get(adm, '/api/learn/admin/reports');
  assert.equal(qu.status, 200, qu.text); assert.equal(qu.body.queue.length, 1); assert.equal(qu.body.queue[0].open, 3);
  assert.equal(qu.body.queue[0].question.id, qid); assert.ok(Number.isInteger(qu.body.queue[0].question.correct_index)); assert.match(qu.body.queue[0].question.cite, /^کتاب /);
  assert.equal((await post(a, '/api/learn/admin/report-resolve', { questionId: qid, action: 'keep' })).status, 403);
  const k = await post(adm, '/api/learn/admin/report-resolve', { questionId: qid, action: 'fix', fix: { correctIndex: 1, explanation: 'کلید درست گزینهٔ دوم است؛ مطابق متن کتاب اصلاح شد.' } });
  assert.equal(k.status, 200, k.text); assert.equal(k.body.status, 'active');
  assert.equal(await psql(`select correct_index::text || validated::text from public.learn_questions where id = '${qid}'`), '1true');
  assert.equal(Number(await psql(`select count(*) from public.learn_reports where question_id = '${qid}' and status = 'accepted'`)), 3);
  await post(e, '/api/learn/report', { bankId: qid, reason: 'typo' });
  assert.equal((await post(adm, '/api/learn/admin/report-resolve', { questionId: qid, action: 'retire' })).body.status, 'retired');
  assert.equal(await psql(`select validated::text from public.learn_questions where id = '${qid}'`), 'false', 'a retired question is never served again');
});

test('CU6 the coach answers with the matching official book pages in its instructions and returns them as sources', async () => {
  const a = await signIn(A);
  google.length = 0;
  const r = await post(a, '/api/learn/coach', { mode: 'ask', message: 'قانون لنز را با یک مثال توضیح بده' });
  assert.equal(r.status, 200, r.text);
  const sys = google[google.length - 1].body.systemInstruction.parts[0].text;
  assert.match(sys, /منابع کتاب درسی رسمی/); assert.match(sys, /«قانون لنز»، صفحهٔ/); assert.match(sys, /منبع: …/);
  assert.ok(Array.isArray(r.body.sources) && r.body.sources.some((s) => /قانون لنز/.test(s)), JSON.stringify(r.body));
  assert.doesNotMatch(r.body.reply + r.body.sources.join(' '), /gemini|google|openai|claude|جمینای/i, 'no provider names in what the student reads');
});

test('CU7 licensed passages (when the owner loads them) are searched first and given to the generator with their page', async () => {
  const lk = 'k111216-5-2';
  await psql(`insert into public.cur_passages (lesson_key, page, body, norm, source_url, license)
    values ('${lk}', 67, 'متن آزمایشی برای آزمون خودکار: پاسخ التهابی با گشاد شدن رگ‌ها و افزایش نفوذپذیری همراه است.', public.cur_norm('متن آزمایشی برای آزمون خودکار: پاسخ التهابی با گشاد شدن رگ‌ها و افزایش نفوذپذیری همراه است.'), 'http://chap.sch.ir/books/14331', 'test fixture only')`);
  const a = await signIn(A);
  const s = await get(a, '/api/learn/search?q=' + encodeURIComponent('پاسخ التهابی'));
  assert.equal(s.body.passages.length, 1); assert.equal(s.body.passages[0].page, 67); assert.match(s.body.passages[0].cite, /صفحهٔ ۶۷$/);
  google.length = 0;
  const q = await post(a, '/api/learn/question', { lessonKey: lk });
  assert.equal(q.status, 200, q.text);
  const gen = google.find((g) => g.body.generationConfig.responseSchema.properties.questions);
  assert.match(gen.body.contents[0].parts[0].text, /متن همین بخش از کتاب \(برای استناد\):\n\[صفحهٔ ۶۷\] متن آزمایشی/);
  assert.equal(await psql(`select distinct verify->>'grounded_on' from public.learn_questions where lesson_key = '${lk}'`), 'passages');
  await psql(`delete from public.cur_passages where license = 'test fixture only'`);
});

test('CU8 the database: RLS on every curriculum table, anon/authenticated can execute no curriculum function, the map has the official counts', async () => {
  assert.equal(await psql(`select count(*) from pg_tables where schemaname = 'public' and (tablename like 'cur\\_%' or tablename like 'konkur\\_%' or tablename = 'learn_reports') and not rowsecurity`), '0');
  assert.equal(await psql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'cur\\_%' or p.proname like 'learn\\_report%') and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`), '0');
  await assert.rejects(psql('select count(*) from public.cur_books', { user: 'anon' }));
  const st = JSON.parse(await psql(`select public.cur_status('{}')`));
  assert.equal(st.books, 84); assert.ok(st.mapped_books >= 44); assert.ok(st.chapters >= 217); assert.ok(st.lessons >= 600);
  assert.equal(await psql(`select public.cur_norm('مي‌شود ۱۲ «زیستْ شناسي»، أکسیژن؟')`), 'میشود 12 زیست شناسی اکسیژن');
});
