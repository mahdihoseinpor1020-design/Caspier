// Exams & analytics end-to-end against a local PostgreSQL (live bot schema + platform + learning), FIRST without
// RUN_THIS_EXAMS_IN_SUPABASE.sql (everything must keep working: difficulty buckets, no تراز, no history), THEN with it.
// Run with: tests/run.sh tests/exams-db.test.mjs
// What must hold: session + live access on every route; grading on the server only (no correct answer, no rubric before
// submit); a mock Konkur is one learn_exam per subject tied by a signed token that only its owner can submit; one submit
// counts once; analytics come from the student's real answers; adaptive picks use calibrated ratings once the SQL is in.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { psql, startShim, makeHarness, setupRoles, PGDIR, PGPORT, DB } from './helpers.mjs';
import { TG_ENV, initData, makeFakeTelegram } from './tg-helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXAMS_SQL = path.resolve(here, '../../../cloudflare_workers/RUN_THIS_EXAMS_IN_SUPABASE.sql');
const A = 740001, B = 740002, C = 740003;
let shim, h, google = [];
const L = ['الف', 'ب', 'ج', 'د'];

function geminiReply(body) {
  const sch = body.generationConfig && body.generationConfig.responseSchema, text = body.contents[0].parts[0].text;
  if (sch && sch.properties && sch.properties.questions && sch.properties.questions.items.properties.rubric) {     // final paper
    const qs = [];
    for (const m of text.matchAll(/فصل (\d+) «[^»]+».*?: (\d+) سؤال با بارم ([0-9. و]+)/g)) {
      const marks = m[3].split(' و ').map(Number);
      marks.forEach((mk, k) => qs.push({ chapter: +m[1], marks: mk, text: 'سؤال تشریحی آزمایشی فصل ' + m[1] + ' شماره ' + (k + 1) + ' را توضیح بده.',
        answer: 'پاسخ کامل نمونه', rubric: [{ point: 'نکتهٔ محرمانهٔ ریزبارم', marks: mk / 2 }, { point: 'نکتهٔ دوم', marks: mk / 2 }] }));
    }
    return { status: 200, text: JSON.stringify({ questions: qs }) };
  }
  if (sch && sch.properties && sch.properties.items) {                                          // grading
    const items = [...text.matchAll(/سؤال (\d+) \(بارم ([0-9.]+)\)/g)].map((m) => ({ i: +m[1], score: /درست کامل/.test(text.split('سؤال ' + m[1] + ' ')[1] || '') ? 99 : 0.3, feedback: 'بازخورد آزمایشی', missing: '' }));
    return { status: 200, text: JSON.stringify({ items }) };
  }
  return { status: 200, text: '{}' };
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
const GEM = () => ({ ...h.env, AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key', AI_API_KEY: '' });
const correctOfQ = async (qid) => Number(await psql(`select correct_index from public.learn_questions where id = '${qid}'`));

test.before(async () => {
  await setupRoles(); shim = await startShim();
  await psql(`truncate public.casper_members cascade; delete from public.casper_kv where key = 'main_app_release_mode';
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.tg_links, public.panels restart identity cascade;
    delete from public.learn_questions where source = 'gemini';
    insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage) values
      ('${A}', 'verified', now() - interval '3 days', now(), true, 'admitted'),
      ('${B}', 'verified', now() - interval '3 days', null, false, 'under_review'),
      ('${C}', 'verified', now() - interval '3 days', now(), true, 'admitted');`);
  /* a few physics questions next to the seeded biology bank, so the mock has two booklets */
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(`('physics','p12-1','حرکت بر خط راست','مفهوم فیزیک ${i}','${['easy', 'medium', 'hard'][i % 3]}','سؤال فیزیک آزمایشی شماره ${i} درباره‌ی حرکت؟','["a","b","c","d"]',${i % 4},'توضیح فیزیک آزمایشی ${i}','seed',true,'${crypto.createHash('sha256').update('exam-phys-' + i).digest('hex')}')`);
  await psql(`insert into public.learn_questions (subject, topic_id, topic, concept, difficulty, stem, options, correct_index, explanation, source, validated, stem_hash) values ${rows.join(',')} on conflict do nothing`);
  h = makeHarness(shim, { ...TG_ENV, CASPIER_LEGACY_STANDALONE: '', LEARN_GEN_DAILY: '0' }, { fetch: fakeFetch });
});
/* leave ks_test as the other test files expect it (they share the database): no extra bank rows, no exam_* objects */
test.after(async () => {
  await psql(`delete from public.learn_questions where stem_hash in (${Array.from({ length: 12 }, (_, i) => "'" + crypto.createHash('sha256').update('exam-phys-' + i).digest('hex') + "'").join(',')});
    drop table if exists public.exam_weekly_log, public.exam_weekly_prefs, public.exam_finals, public.exam_mocks, public.exam_item_stats cascade;
    do $$ declare r record; begin for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname like 'exam\\_%' loop execute 'drop function ' || r.sig; end loop; end $$;`);
  await shim.close();
});

test('EX1 gate: no session → 401, no live access → 403 on every new route', async () => {
  const routes = [['GET', '/api/learn/analytics'], ['GET', '/api/learn/strategy'], ['GET', '/api/learn/adaptive/plan'], ['GET', '/api/learn/mock/plan'], ['GET', '/api/learn/final/books'],
    ['GET', '/api/learn/weekly'], ['POST', '/api/learn/mock/start', { size: 'mini' }], ['POST', '/api/learn/mock/submit', { token: 'x' }], ['POST', '/api/learn/final/start', { book: '112211' }],
    ['POST', '/api/learn/final/submit', { token: 'x' }], ['POST', '/api/learn/weekly', { on: false }]];
  for (const [m, p, body] of routes) assert.equal((await h.call(m, p, { body })).status, 401, 'guest ' + p);
  const b = await signIn(B);
  for (const [m, p, body] of routes) { const r = await (m === 'GET' ? get(b, p) : post(b, p, body)); assert.equal(r.status, 403, p); }
});

test('EX2 before the exams SQL: practice, analytics, mock (signed, answer-free, graded once) and finals all work; no تراز / history', async () => {
  const a = await signIn(A);
  /* adaptive practice falls back to difficulty buckets */
  const q = await post(a, '/api/learn/question', { subject: 'biology' });
  assert.equal(q.status, 200); assert.equal(q.body.why.calibrated, false); assert.ok(Number.isFinite(q.body.why.target));
  const cIdx = Number(await psql(`select q.correct_index from public.learn_served s join public.learn_questions q on q.id = s.question_id where s.id = '${q.body.questionId}'`));
  const ans = await post(a, '/api/learn/answer', { questionId: q.body.questionId, pickedLetter: L[cIdx], confidence: 'sure', elapsedMs: 31000 });
  assert.equal(ans.status, 200); assert.equal(ans.body.correct, true);
  assert.ok(ans.body.state.ability.all[0] > 1300); assert.equal(Object.values(ans.body.state.stats.d)[0][0], 1);
  /* analytics */
  const an = await get(a, '/api/learn/analytics');
  assert.equal(an.status, 200); assert.equal(an.body.history, false); assert.equal(an.body.timeline.length, an.body.premium ? 56 : 28); assert.equal(an.body.timeline.at(-1).n, 1);
  assert.equal(an.body.timeline.at(-1).avgSec, 31); assert.equal(an.body.mastery[0].subject, 'biology');
  /* mock plan + start (biology + physics, the rest dropped) */
  const plan = await get(a, '/api/learn/mock/plan');
  assert.equal(plan.status, 200); assert.equal(plan.body.structure.source.url, 'https://ana.ir/fa/news/1076547/');
  assert.deepEqual(plan.body.mini.dropped.sort(), ['chemistry', 'math']);
  const st = await post(a, '/api/learn/mock/start', { size: 'mini' });
  assert.equal(st.status, 200, st.text);
  assert.ok(!/correct_index|correctLetter|explanation/.test(st.text), 'no answers before submit');
  const parts = st.body.booklets.flatMap((b) => b.parts);
  assert.deepEqual(parts.map((p) => p.subject), ['biology', 'physics']);
  assert.equal(parts[0].n, 15); assert.equal(parts[1].n, 10);   /* mini = a third of 45 + 30 */
  /* answer: biology all right, physics all wrong (−1/3 each) */
  const answers = {}, times = {};
  for (const p of parts) {
    answers[p.examId] = []; times[p.examId] = [];
    for (const qq of p.questions) { const c = await correctOfQ(qq.id); answers[p.examId].push(L[p.subject === 'biology' ? c : (c + 1) % 4]); times[p.examId].push(p.subject === 'biology' ? 30 : 400); }
  }
  /* a forged / foreign token is refused */
  const c = await signIn(C);
  assert.equal((await post(c, '/api/learn/mock/submit', { token: st.body.token, answers })).status, 404);
  const [body, sig] = st.body.token.split('.');
  assert.equal((await post(a, '/api/learn/mock/submit', { token: body.slice(0, -2) + 'AA.' + sig, answers })).status, 404);
  const sub = await post(a, '/api/learn/mock/submit', { token: st.body.token, answers, times, elapsed: { b1: 300, b2: 1200 } });
  assert.equal(sub.status, 200, sub.text);
  const bio = sub.body.subjects.find((x) => x.subject === 'biology'), phy = sub.body.subjects.find((x) => x.subject === 'physics');
  assert.equal(bio.konkurPct, 100); assert.equal(phy.konkurPct, -33.3);
  assert.equal(sub.body.taraz.ok, false); assert.equal(sub.body.taraz.reason, 'not_ready');
  assert.ok(sub.body.strategy.tips.some((t) => t.kind === 'time' || t.kind === 'skip'), JSON.stringify(sub.body.strategy.tips));
  const again = await post(a, '/api/learn/mock/submit', { token: st.body.token, answers: {}, times });
  assert.equal(again.status, 200); assert.deepEqual(again.body.subjects, sub.body.subjects, 'a repeated submit changes nothing');
  const stt = (await get(a, '/api/learn/state')).body.state;
  assert.equal(stt.exams.count, 1, 'a mock counts as ONE exam'); assert.ok(stt.stats.s.physics[0] >= parts[1].n);
  /* finals: questions without rubric; graded with clamping; an estimate */
  const fb = await get(a, '/api/learn/final/books');
  assert.ok(fb.body.books.some((x) => x.code === '112211'));
  const fs1 = await h.call('POST', '/api/learn/final/start', { cookie: a.cookie, csrf: a.csrf, body: { book: '112211', term: 'first', size: 'short' }, e: GEM() });
  assert.equal(fs1.status, 200, fs1.text + ' ' + h.logs.filter((x) => /exam_final/.test(x)).join(' '));
  assert.ok(!/محرمانه|rubric|answer/.test(JSON.stringify(fs1.body.questions)), 'no rubric / answer before submit');
  assert.ok(!fs1.text.includes('محرمانه'), 'the sealed token does not leak the rubric');
  assert.equal(fs1.body.total, 10);
  const fa = fs1.body.questions.map((x, i) => (i === 0 ? 'درست کامل' : i === 1 ? 'نیمه' : ''));
  const fsub = await h.call('POST', '/api/learn/final/submit', { cookie: a.cookie, csrf: a.csrf, body: { token: fs1.body.token, answers: fa }, e: GEM() });
  assert.equal(fsub.status, 200, fsub.text);
  assert.equal(fsub.body.items[0].score, fsub.body.items[0].marks, 'clamped to the marks'); assert.equal(fsub.body.items[1].score, 0.25);
  assert.equal(fsub.body.items[2].score, 0); assert.equal(fsub.body.estimate, true); assert.match(fsub.body.label, /تخمینی/);
  assert.equal((await post(c, '/api/learn/final/submit', { token: fs1.body.token, answers: fa })).status, 404, 'only the owner');
  /* weekly toggle needs the SQL */
  assert.equal((await get(a, '/api/learn/weekly')).body.available, false);
});

test('EX3 with the exams SQL: calibrated adaptive pick + item update, pool, history lists, weekly preference', async () => {
  execFileSync((process.env.KS_PG_BIN || execFileSync('bash', ['-c', 'ls -d /usr/lib/postgresql/*/bin | tail -1']).toString().trim()) + '/psql', ['-X', '-q', '-h', PGDIR, '-p', PGPORT, '-U', 'postgres', '-d', DB, '-v', 'ON_ERROR_STOP=1', '-f', EXAMS_SQL], { stdio: 'pipe' });
  /* readiness is memoised for 60 s per app: a fresh app below */
  h = makeHarness(shim, { ...TG_ENV, CASPIER_LEGACY_STANDALONE: '', LEARN_GEN_DAILY: '0' }, { fetch: fakeFetch });
  const a = await signIn(A);
  const q = await post(a, '/api/learn/question', { subject: 'physics' });
  assert.equal(q.status, 200, q.text); assert.equal(q.body.why.calibrated, true);
  const cIdx = Number(await psql(`select q.correct_index from public.learn_served s join public.learn_questions q on q.id = s.question_id where s.id = '${q.body.questionId}'`));
  await post(a, '/api/learn/answer', { questionId: q.body.questionId, pickedLetter: L[(cIdx + 1) % 4], confidence: 'think', elapsedMs: 50000 });
  const n = Number(await psql(`select count(*) from public.exam_item_stats s join public.learn_served v on v.question_id = s.question_id where v.id = '${q.body.questionId}'`));
  assert.equal(n, 1, 'the answered question got a calibrated rating');
  /* a mock now lands in the pool and in the history */
  const st = await post(a, '/api/learn/mock/start', { size: 'mini' });
  assert.equal(st.status, 200, st.text);
  const sub = await post(a, '/api/learn/mock/submit', { token: st.body.token, answers: {} });
  assert.equal(sub.status, 200); assert.equal(sub.body.taraz.reason, 'pool_small');
  assert.equal(Number(await psql(`select count(*) from public.exam_mocks`)), 1);
  const an = await get(a, '/api/learn/analytics');
  assert.equal(an.body.history, true); assert.equal(an.body.mocks.length, 1);
  const plan = await get(a, '/api/learn/adaptive/plan');
  assert.equal(plan.status, 200); assert.equal(plan.body.calibrated, true); assert.ok(plan.body.next.length >= 1);
  /* weekly preference from the platform */
  const w0 = await get(a, '/api/learn/weekly'); assert.equal(w0.body.available, true); assert.equal(w0.body.on, true);
  const w1 = await post(a, '/api/learn/weekly', { on: false }); assert.equal(w1.body.on, false);
  assert.equal(await psql(`select off from public.exam_weekly_prefs where tg_id = ${A}`), 't');
});
