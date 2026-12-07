// Pure tests of Bank Pro (parts/57-bank-pro.mjs): Persian lint, near-duplicate detection, answer-key consistency,
// step storage inside explanation + the solution view, the tutor focus and adaptive difficulty.   node --test tests/bank-pro.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LEARN_TOPICS, learnState, learnApply, learnValidate, learnGenerateBatch, BANK_SKILLS, bankFixFa, bankLint, bankKeyCheck, bankOptionNamed, bankSim, bankNearDup,
  bankPro, bankCompose, bankPrepare, bankReview, bankSolution, bankTutorFocus, bankAdaptTarget, bankChapterRef, agrSolutionSteps } from '../worker/worker.mjs';

const T = LEARN_TOPICS.find((t) => t.id === 'p12-2');
const good = (o = {}) => ({ concept: 'قانون دوم نیوتون', difficulty: 'medium', stem: 'جسمی به جرم ۲ کیلوگرم با نیروی خالص ۱۰ نیوتون شتاب می‌گیرد. شتاب آن چند متر بر مجذور ثانیه است؟',
  options: ['۲', '۵', '۱۰', '۲۰'], correct_index: 1, explanation: 'طبق قانون دوم نیوتون شتاب برابر نیرو تقسیم بر جرم است.', why_tempting: '', mistake_kind: 'calculation',
  steps: ['قانون دوم نیوتون: a = F/m', 'جای‌گذاری: a = 10/2', 'نتیجه: ۵ متر بر مجذور ثانیه، یعنی گزینهٔ دوم'], traps: [{ option: 3, why: 'ضرب به جای تقسیم، ۲۰ می‌دهد.' }],
  skills: ['calculation', 'bogus'], concepts: ['نیرو', 'جرم'], time_target_s: 50, ...o });
const memDb = (stems = []) => ({ async rpc(name) { if (name === 'learn_bank_candidates') return stems.map((_, i) => ({ id: 'q' + i })); if (name === 'learn_questions_get') return stems.map((stem) => ({ stem })); return null; } });

test('BP1 Persian lint: letter forms fixed; brand names, copied sources, catch-all options, English prose rejected', () => {
  assert.equal(bankFixFa('كتاب يك  سؤال ؟؟'), 'کتاب یک سؤال؟');
  const q = learnValidate(good(), T).q, pro = bankPro(good(), q, T);
  assert.deepEqual(bankLint(q, pro), { ok: true, issues: [] });
  assert.ok(bankLint({ ...q, explanation: 'این را Gemini حل کرد و درست است.' }, pro).issues.includes('lint_brand'));
  assert.ok(bankLint({ ...q, stem: q.stem + ' (کنکور سراسری ۱۴۰۱)' }, pro).issues.includes('lint_copied_source'));
  assert.ok(bankLint({ ...q, options: ['۲', '۵', '۱۰', 'همه‌ی موارد'] }, pro).issues.includes('lint_catch_all'));
  assert.ok(bankLint({ ...q, explanation: 'The answer is the second option because of the following law.' }, pro).issues.length >= 1);
  assert.ok(bankLint(q, { ...pro, steps: ['TODO later'] }).issues.includes('lint_placeholder'));
});

test('BP2 near-duplicate detection: same wording + same numbers is a duplicate; a numeric variant stays', () => {
  const a = 'جسمی به جرم ۲ کیلوگرم با نیروی خالص ۱۰ نیوتون شتاب می‌گیرد. شتاب آن چند است؟';
  assert.ok(bankSim(a, a) === 1);
  assert.equal(bankNearDup(a.replace('شتاب آن', 'شتاب این جسم'), [{ stem: a }]), true, 'reworded slightly, same givens');
  assert.equal(bankNearDup(a.replace('۱۰', '۱۲'), [{ stem: a }]), false, 'same frame, different givens = a new practice item');
  assert.equal(bankNearDup('کدام اندامک در سلول گیاهی فتوسنتز انجام می‌دهد؟', [{ stem: a }]), false);
});

test('BP3 answer-key consistency: a solution naming another option or missing the key number is rejected', () => {
  assert.equal(bankOptionNamed('پس گزینهٔ دوم درست است'), 1); assert.equal(bankOptionNamed('گزینه ۴'), 3); assert.equal(bankOptionNamed('گزینه‌ی ب'), 1); assert.equal(bankOptionNamed('بدون اشاره'), null);
  const q = learnValidate(good(), T).q;
  assert.deepEqual(bankKeyCheck(q, bankPro(good(), q, T)), { ok: true });
  assert.equal(bankKeyCheck(q, { steps: ['a = F/m = 10/2', 'پس گزینهٔ سوم درست است'] }).reason, 'key_mismatch');
  assert.equal(bankKeyCheck(q, { steps: ['a = F/m', 'نتیجه همان مقدار کتاب است'] }).reason, 'key_not_in_solution');
});

test('BP4 step storage: steps ride inside explanation («گام ۱: …»), parse back, and the solution view uses the pro row first', () => {
  const raw = good(), q = learnValidate(raw, T).q, pro = bankPro(raw, q, T);
  assert.deepEqual(pro.skills, ['calculation'], 'unknown skills dropped'); assert.equal(pro.time_target_s, 50); assert.equal(pro.traps.length, 1);
  assert.match(pro.chapter_ref, /فصل/);
  const c = bankCompose(q, pro);
  assert.match(c.explanation, /\nگام ۱: /); assert.match(c.why_tempting, /گزینهٔ چهارم/);
  const back = agrSolutionSteps(c.explanation);
  assert.equal(back.steps.length, 3); assert.equal(back.summary, q.explanation);
  assert.deepEqual(agrSolutionSteps('فقط یک توضیح ساده.'), { summary: 'فقط یک توضیح ساده.', steps: [] });
  const s1 = bankSolution({ ...c, topic_id: T.id }, null);
  assert.equal(s1.steps.length, 3); assert.deepEqual(s1.traps, []); assert.ok(s1.chapterRef);
  const s2 = bankSolution({ ...c, topic_id: T.id }, { steps: ['x1 گام', 'x2 گام'], traps: [{ option: 3, why: 'تله' }, { option: 9, why: 'بد' }], skills: ['graph', 'nope'], time_target_s: 90 });
  assert.deepEqual(s2.steps, ['x1 گام', 'x2 گام']); assert.deepEqual(s2.traps, [{ letter: 'د', why: 'تله' }]); assert.deepEqual(s2.skills, [{ key: 'graph', fa: BANK_SKILLS.graph }]); assert.equal(s2.timeTargetSec, 90);
  assert.equal(bankChapterRef(T, 'کتاب فیزیک ۳، صفحهٔ ۲۰'), 'کتاب فیزیک ۳، صفحهٔ ۲۰');
});

test('BP5 bankPrepare + review: gate order, near-duplicates of the chapter bank; review rejects any doubt', async () => {
  const items = [good(), good({ options: ['۲', '۵', '۱۰', 'هیچ‌کدام'] }), good({ steps: ['a = 10/2', 'پس گزینهٔ اول'] }),
    good({ stem: 'نیروی خالص ۱۲ نیوتون بر جسمی به جرم ۳ کیلوگرم وارد می‌شود. شتاب آن چند متر بر مجذور ثانیه است؟', options: ['۴', '۳۶', '۹', '۱۵'], correct_index: 0, steps: ['a = F/m = 12/3', 'نتیجه: ۴'] })];
  const pre = await bankPrepare({ items, topic: T, db: memDb([items[3].stem]) });
  assert.equal(pre.valid.length, 1); assert.deepEqual(pre.rejected, { lint_catch_all: 1, key_mismatch: 1, near_duplicate: 1 });
  const answer = (reviews) => async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ reviews }) }] } }] }));
  const ok = await bankReview({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: answer([{ n: 0, solved_index: 1, key_ok: true, steps_ok: true, single_answer: true, language_ok: true }]), items: pre.valid });
  assert.equal(ok.keep.length, 1); assert.equal(ok.keep[0].reviewed, true);
  const bad = await bankReview({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: answer([{ n: 0, solved_index: 1, key_ok: true, steps_ok: false, single_answer: true, language_ok: true }]), items: pre.valid });
  assert.deepEqual(bad.rejected, { review_steps: 1 });
  const off = await bankReview({ env: { LEARN_REVIEW: 'off' }, fetchImpl: () => { throw new Error('no call'); }, items: pre.valid });
  assert.equal(off.keep[0].reviewed, false);
});

test('BP6 adaptive difficulty from real mistakes + the tutor focus (compact, level and open knots)', () => {
  const S = learnState({});
  const q = { id: 'q1', topic: T.title, concept: 'قانون دوم', mistake_kind: 'calculation' };
  const t0 = Date.UTC(2026, 11, 1, 10);
  learnApply(S, q, { correct: false, conf: 'sure', elapsedMs: 30000, picked: 2, now: t0 });
  const tgt = { rating: 1500, difficulty: 'medium' };
  assert.deepEqual(bankAdaptTarget(S, T.title, tgt), { tgt, concept: null }, 'one miss does not move the target');
  learnApply(S, q, { correct: false, conf: 'sure', elapsedMs: 30000, picked: 2, now: t0 + 6e4 });
  const ad = bankAdaptTarget(S, T.title, tgt);
  assert.equal(ad.concept, 'قانون دوم'); assert.equal(ad.tgt.difficulty, 'easy'); assert.equal(ad.tgt.rating, 1380);
  assert.equal(bankAdaptTarget(S, T.title, { rating: 1300, difficulty: 'easy' }).tgt.difficulty, 'easy', 'never below easy');
  const f = bankTutorFocus(S);
  assert.ok(f.length <= 420); assert.match(f, /قانون دوم ×۲/); assert.match(f, /نامعلوم/);
  assert.equal(bankTutorFocus(null), '');
});

test('BP7 the generator stores structured rows after insert; learn-topup asks for Tajrobi every hour; SQL is service_role only', async () => {
  const put = [];
  const db = { async rpc(name, p) { if (name === 'learn_bank_insert') return { inserted: p.questions.length }; if (name === 'learn_pro_put') { put.push(...p.items); return { ok: true }; } return null; } };
  const fetchImpl = async (url, init) => {
    const sch = JSON.parse(init.body).generationConfig.responseSchema.properties;
    const data = sch.questions ? { questions: [good()] } : sch.reviews ? { reviews: [{ n: 0, solved_index: 1, key_ok: true, steps_ok: true, single_answer: true, language_ok: true }] } : { answers: [{ n: 0, index: 1, sure: true }] };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }] }));
  };
  const r = await learnGenerateBatch({ env: { GEMINI_API_KEY: 'k' }, db, fetchImpl, log: () => {}, topic: T, n: 1 });
  assert.equal(r.inserted, 1); assert.equal(put.length, 1); assert.match(put[0].stem_hash, /^[0-9a-f]{64}$/); assert.equal(put[0].quality.review, 'agreed');
  const sql = fs.readFileSync(new URL('../../../cloudflare_workers/RUN_THIS_BANK_IN_SUPABASE.sql', import.meta.url), 'utf8');
  assert.match(sql, /learn_question_pro[\s\S]*stem_hash\s+text primary key/); assert.match(sql, /enable row level security/); assert.doesNotMatch(sql, /create policy/i);
  for (const f of ['learn_pro_put', 'learn_pro_get', 'learn_pro_status']) assert.match(sql, new RegExp('create or replace function public\\.' + f));
  assert.match(sql, /grant execute on function[^;]*to service_role/); assert.doesNotMatch(sql, /to (anon|authenticated)/);
  const wf = fs.readFileSync(new URL('../../../.github/workflows/learn-topup.yml', import.meta.url), 'utf8');
  assert.match(wf, /cron: "17 \* \* \* \*"/); assert.match(wf, /\\"stream\\":\\"tajrobi\\"/); assert.match(wf, /--max-time 280/);
});
