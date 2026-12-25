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

// ---- the AI judge / reviewer must CHECK AGAIN before it reports a problem (majority of passes), so good questions are not thrown away by one rushed verdict
const OKR = { n: 0, solved_index: 1, key_ok: true, steps_ok: true, single_answer: true, language_ok: true };
const reviewFetch = (script, calls) => async (url, init) => {
  const body = JSON.parse(init.body);
  const sch = body.generationConfig.responseSchema.properties;
  const model = (String(url).match(/models\/([^:]+):/) || [])[1];
  const prompt = body.contents[0].parts[0].text;
  calls.push({ model, kind: sch.reviews ? 'review' : sch.answers ? 'judge' : 'gen', thinking: body.generationConfig.thinkingConfig && body.generationConfig.thinkingConfig.thinkingBudget, prompt, sys: body.systemInstruction && body.systemInstruction.parts[0].text });
  const step = script.shift();
  if (step === 'fail') return new Response('{}', { status: 500 });
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(step) }] } }] }));
};
const rv = (o) => ({ reviews: [{ ...OKR, ...o }] });
async function prepared(n = 1) {
  const base = [good(), good({ stem: 'نیروی خالص ۱۲ نیوتون بر جسمی به جرم ۳ کیلوگرم وارد می‌شود. شتاب آن چند متر بر مجذور ثانیه است؟', options: ['۴', '۳۶', '۹', '۱۵'], correct_index: 0, steps: ['a = F/m = 12/3', 'نتیجه: ۴ متر بر مجذور ثانیه، گزینهٔ اول'] })];
  return (await bankPrepare({ items: base.slice(0, n), topic: T, db: memDb([]) })).valid;
}

test('BP8 review: a clean first pass costs exactly one call (no extra cost on the normal path)', async () => {
  const calls = [];
  const r = await bankReview({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: reviewFetch([rv({})], calls), items: await prepared() });
  assert.equal(r.keep.length, 1); assert.equal(calls.length, 1); assert.equal(r.rescued, 0);
});

test('BP9 review: ONE flag is not enough — the strong model re-reviews, and when it flags too, the question is rejected (2 of 2)', async () => {
  const calls = [];
  const r = await bankReview({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: reviewFetch([rv({ steps_ok: false }), rv({ steps_ok: false })], calls), items: await prepared() });
  assert.deepEqual(r.rejected, { review_steps: 1 }); assert.equal(r.keep.length, 0);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].model, calls[1].model, 'the second opinion comes from the strong model');
  assert.ok(calls[1].thinking > calls[0].thinking, 'and gets more room to think');
  assert.match(calls[1].sys, /بازبینی دوم/);
});

test('BP10 review: flagged once, cleared by the strong model, cleared again by a third pass → KEPT (2 of 3), counted as rescued', async () => {
  const calls = [];
  const r = await bankReview({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: reviewFetch([rv({ language_ok: false }), rv({}), rv({})], calls), items: await prepared() });
  assert.equal(r.keep.length, 1); assert.equal(r.keep[0].reviewed, true); assert.equal(r.rescued, 1); assert.deepEqual(r.rejected, {});
  assert.equal(calls.length, 3);
});

test('BP11 review: a split decision is settled by the third pass: flag, clear, FLAG → rejected; a wrong-key suspicion needs two clean re-checks', async () => {
  const calls = [];
  const r = await bankReview({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: reviewFetch([rv({ solved_index: 2 }), rv({}), rv({ solved_index: 3 })], calls), items: await prepared() });
  assert.deepEqual(r.rejected, { review_disagree: 1 }); assert.equal(r.keep.length, 0); assert.equal(r.rescued, 0);
  assert.equal(calls.length, 3);
});

test('BP12 review: only the FLAGGED questions are re-reviewed (the others are not charged again)', async () => {
  const calls = [];
  const items = await prepared(2);
  const first = { reviews: [{ ...OKR, n: 0 }, { ...OKR, n: 1, solved_index: 0, steps_ok: false }] };
  const r = await bankReview({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: reviewFetch([first, { reviews: [{ ...OKR, n: 0, solved_index: 0 }] }, { reviews: [{ ...OKR, n: 0, solved_index: 0 }] }], calls), items });
  assert.equal(r.keep.length, 2); assert.equal(r.rescued, 1);
  assert.ok(!/سؤال 1:/.test(calls[1].prompt), 'the re-check prompt holds one question only');
  assert.match(calls[1].prompt, /سؤال 0:/);
});

test('BP13 review: if the re-check cannot run (provider error), the first verdict stands — nothing is rescued blindly; RECHECK=off keeps the old single pass', async () => {
  const calls = [];
  const r = await bankReview({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: reviewFetch([rv({ steps_ok: false }), 'fail'], calls), items: await prepared() });
  assert.deepEqual(r.rejected, { review_steps: 1 }); assert.equal(r.rescued, 0);
  const c2 = [];
  const off = await bankReview({ env: { GEMINI_API_KEY: 'k', LEARN_REVIEW_RECHECK: 'off' }, fetchImpl: reviewFetch([rv({ steps_ok: false })], c2), items: await prepared() });
  assert.deepEqual(off.rejected, { review_steps: 1 }); assert.equal(c2.length, 1);
});

test('BP14 the blind judge: a cheap "disagree" gets ONE second opinion from the strong model; rescued only when that one agrees and is sure (the reviewer still has the last word)', async () => {
  const gen = (qs) => ({ questions: qs });
  const run = async (script) => {
    const calls = [], put = [];
    const db = { async rpc(name, p) { if (name === 'learn_bank_insert') return { inserted: p.questions.length }; if (name === 'learn_pro_put') { put.push(...p.items); return { ok: true }; } return null; } };
    const r = await learnGenerateBatch({ env: { GEMINI_API_KEY: 'k' }, db, fetchImpl: reviewFetch(script, calls), log: () => {}, topic: T, n: 1 });
    return { r, calls };
  };
  // judge says index 2 (wrong) → second opinion says 1 (the key) and sure → goes on to the reviewer, which clears it → inserted
  let o = await run([gen([good()]), { answers: [{ n: 0, index: 2, sure: true }] }, { answers: [{ n: 0, index: 1, sure: true }] }, rv({})]);
  assert.equal(o.r.inserted, 1); assert.equal(o.r.rescued, 1);
  assert.deepEqual(o.calls.map((c) => c.kind), ['gen', 'judge', 'judge', 'review']);
  assert.notEqual(o.calls[1].model, o.calls[2].model);
  // the second opinion agrees with the judge → rejected as before (2 of 2)
  o = await run([gen([good()]), { answers: [{ n: 0, index: 2, sure: true }] }, { answers: [{ n: 0, index: 2, sure: true }] }]);
  assert.equal(o.r.inserted, 0); assert.deepEqual(o.r.rejected, { verify: 1 }); assert.equal(o.r.rescued, 0);
  // "not sure" twice is also a rejection; a normal agreeing judge costs no extra call
  o = await run([gen([good()]), { answers: [{ n: 0, index: 1, sure: false }] }, { answers: [{ n: 0, index: 1, sure: false }] }]);
  assert.deepEqual(o.r.rejected, { verify: 1 });
  o = await run([gen([good()]), { answers: [{ n: 0, index: 1, sure: true }] }, rv({})]);
  assert.equal(o.calls.length, 3); assert.equal(o.r.inserted, 1); assert.equal(o.r.rescued, 0);
});

test('BP-S1 a correct option far longer than every distractor is rejected (it gives itself away)', () => {
  const q = { subject: 'physics', stem: 'کدام گزینه قانون دوم نیوتون را درست بیان می‌کند؟', explanation: 'شتاب با نیروی خالص متناسب است.',
    options: ['شتاب جسم با نیروی خالص متناسب و با جرم آن نسبت وارون دارد و هم‌جهت نیرو است', 'سرعت ثابت', 'نیرو صفر', 'جرم متغیر'], correct_index: 0 };
  assert.ok(bankLint(q, null).issues.includes('lint_length_cue'));
  assert.ok(!bankLint({ ...q, correct_index: 1 }, null).issues.includes('lint_length_cue'), 'a long distractor is fine');
});

test('BP-S2 the stored answer position is re-drawn, traps follow their option, and positional wording is left alone', async () => {
  const plain = { steps: ['قانون دوم نیوتون: a = F/m', 'جای‌گذاری: a = 10/2 و جواب ۵ است'], traps: [{ option: 3, why: 'ضرب به جای تقسیم، ۲۰ می‌دهد.' }] };
  const seen = new Set();
  for (let n = 0; n < 40; n++) {
    const stem = 'جسمی به جرم ۲ کیلوگرم با نیروی خالص ' + (10 + n * 2) + ' نیوتون کشیده می‌شود؛ شتاب آن چقدر است؟ نمونهٔ ' + 'الف'.repeat(n % 3) + n;
    const r = await bankPrepare({ items: [good({ stem, ...plain })], topic: T, db: memDb() });
    if (!r.valid.length) continue;
    const q = bankCompose(r.valid[0].q, r.valid[0].pro);
    assert.equal(q.options[q.correct_index], '۵', 'the key still points at the right text');
    const at = ['اول', 'دوم', 'سوم', 'چهارم'][q.options.indexOf('۲۰')];
    assert.ok(q.why_tempting.startsWith('گزینهٔ ' + at + ':'), 'the trap still names the same option: ' + q.why_tempting);
    seen.add(q.correct_index);
  }
  assert.ok(seen.size >= 3, 'positions vary: ' + [...seen]);
  const ref = await bankPrepare({ items: [good()], topic: T, db: memDb() });
  assert.deepEqual(bankCompose(ref.valid[0].q, ref.valid[0].pro).options, ['۲', '۵', '۱۰', '۲۰'], '«گزینهٔ دوم» in a step keeps the order');
});
