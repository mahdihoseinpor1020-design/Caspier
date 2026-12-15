// Pure tests of the learning core (no database): question validation, duplicate hashing, the generator's two-pass pipeline,
// scoring, the learner model and the seed file.   node --test tests/learn-unit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LEARN_TOPICS, LEARN_SUBJECTS, learnNorm, learnStemHash, learnValidate, learnState, learnApply, learnScoreExam, learnSchedule, learnDiagnose,
  learnHomeView, learnMistakesView, learnBrief, learnSubjectScope, learnPublicQ, learnGenerateBatch, LEARN_GEN_SCHEMA } from '../worker/worker.mjs';
import { seedRows } from '../tools/build-learn-seed.mjs';

const T = LEARN_TOPICS.find((t) => t.id === 'p12-2');
const good = (o = {}) => ({ concept: 'قانون دوم نیوتون', difficulty: 'medium', stem: 'جسمی به جرم ۲ کیلوگرم با نیروی خالص ۱۰ نیوتون شتاب می‌گیرد. شتاب آن چند متر بر مجذور ثانیه است؟',
  options: ['۲', '۵', '۱۰', '۲۰'], correct_index: 1, explanation: 'طبق قانون دوم نیوتون a = F/m = 10/2 = 5 متر بر مجذور ثانیه است.', why_tempting: 'گزینه‌ی ۲۰ از ضرب به جای تقسیم می‌آید.', mistake_kind: 'calculation', ...o });

test('L1 topics: four subjects, grades 10–12, unique ids and unique titles', () => {
  assert.deepEqual(Object.keys(LEARN_SUBJECTS).sort(), ['biology', 'chemistry', 'math', 'physics']);
  assert.equal(new Set(LEARN_TOPICS.map((t) => t.id)).size, LEARN_TOPICS.length);
  assert.equal(new Set(LEARN_TOPICS.map((t) => t.title)).size, LEARN_TOPICS.length);
  for (const s of Object.keys(LEARN_SUBJECTS)) for (const g of [10, 11, 12]) assert.ok(LEARN_TOPICS.some((t) => t.subject === s && t.grade === g), s + g);
  assert.ok(LEARN_TOPICS.every((t) => /^[a-z0-9-]{2,20}$/.test(t.id)));
  assert.deepEqual(learnSubjectScope('فیزیک'), ['physics']);
  assert.deepEqual(learnSubjectScope('زیست‌شناسی'), ['biology']);
  assert.equal(learnSubjectScope('کنکور تجربی').length, 4);
});

test('L2 validation accepts a proper Konkur question and rejects every malformed one', () => {
  const v = learnValidate(good(), T);
  assert.equal(v.ok, true); assert.equal(v.q.topic_id, 'p12-2'); assert.equal(v.q.subject, 'physics'); assert.equal(v.q.options.length, 4); assert.equal(v.q.correct_index, 1);
  const bad = {
    shape: null, stem_length: good({ stem: 'کوتاه' }), not_persian: good({ stem: 'What is the acceleration of a 2 kg body?' }),
    options_count: good({ options: ['a', 'b', 'c'] }), option_empty_or_long: good({ options: ['۲', '', '۱۰', '۲۰'] }),
    options_not_distinct: good({ options: ['۲', '۵', '٥', '۲۰'] }), correct_index: good({ correct_index: 4 }),
    explanation: good({ explanation: 'چون.' }),
  };
  for (const [reason, raw] of Object.entries(bad)) { const r = learnValidate(raw, T); assert.equal(r.ok, false, reason); assert.equal(r.reason, reason); }
  assert.equal(learnValidate(good({ correct_index: '1' }), T).ok, false, 'a string index is not an index');
  assert.equal(learnValidate(good({ correct_index: 1.5 }), T).ok, false);
  assert.equal(learnValidate(good({ options: ['۲', '۵', '۱۰', 'x'.repeat(300)] }), T).ok, false);
  const pre = learnValidate(good({ options: ['الف) ۲', 'ب) ۵', 'ج) ۱۰', 'د) ۲۰'] }), T);
  assert.deepEqual(pre.q.options, ['۲', '۵', '۱۰', '۲۰'], 'letter prefixes are stripped (the app draws its own letters)');
  assert.equal(learnValidate(good({ stem: '<b>جسمی</b> به جرم ۲ کیلوگرم با نیروی ۱۰ نیوتون شتاب می‌گیرد؟' }), T).q.stem.includes('<'), false);
  assert.equal(learnValidate(good({ difficulty: 'insane', mistake_kind: 'x' }), T).q.difficulty, 'medium');
});

test('L3 duplicate detection: letter forms, digits, spaces, ZWNJ and punctuation do not make a new question', async () => {
  assert.equal(learnNorm('كتاب يك ۱۲۳'), learnNorm('کتاب‌ یک 123'));
  assert.equal(await learnStemHash('شتاب جسم چند است؟'), await learnStemHash('شتاب  جسم چند است ?'));
  assert.notEqual(await learnStemHash('شتاب جسم چند است؟'), await learnStemHash('سرعت جسم چند است؟'));
  assert.match(await learnStemHash('x'), /^[0-9a-f]{64}$/);
});

/* a fake Gemini that answers the write call and the check call */
function fakeGemini({ items, verify, verify2 }) {
  const calls = []; let judged = 0;   /* verify2: what the STRONG second opinion says about the questions the cheap judge doubted */
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url: String(url), body });
    const isGen = !!body.generationConfig.responseSchema.properties.questions;
    const isReview = !!body.generationConfig.responseSchema.properties.reviews;   /* the third pass (bank pro review): agrees with every key it is shown */
    const data = isGen ? { questions: items } : isReview ? { reviews: [...String(body.contents[0].parts[0].text).matchAll(/کلید پیشنهادی: (\d)/g)].map((m, n) => ({ n, solved_index: +m[1], key_ok: true, steps_ok: true, single_answer: true, language_ok: true })) } : { answers: judged++ === 0 || !verify2 ? verify : verify2 };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }] }), { status: 200 });
  };
  return { fetch, calls };
}
const memDb = () => { const ins = []; return { ins, async rpc(name, p) { if (name === 'learn_bank_insert') { ins.push(...p.questions); return { inserted: p.questions.length, duplicates: 0, rejected: 0 }; } throw new Error(name); } }; };

test('L4 generator: JSON mode + schema, strict validation, blind second check — disagreement or doubt discards the question', async () => {
  const items = [good(), good({ stem: 'نیروی خالص وارد بر جسمی به جرم ۴ کیلوگرم که با شتاب ۳ حرکت می‌کند چند نیوتون است؟', options: ['۷', '۱۲', '۱', '۴۳'], correct_index: 1, explanation: 'F = ma = 4 × 3 = 12 نیوتون، پس گزینه‌ی دوم درست است.' }),
    good({ stem: 'کدام کمیت برداری است و جهت دارد؟ (سؤال سوم برای آزمون دوم)', options: ['جرم', 'تندی', 'نیرو', 'انرژی'], correct_index: 2, explanation: 'نیرو اندازه و جهت دارد پس برداری است؛ بقیه نرده‌ای‌اند.' }),
    good({ options: ['۱', '۱', '۲', '۳'] }),                                                   // invalid: not distinct
    good({ stem: good().stem + ' ' })];                                                       // duplicate of the first
  const g = fakeGemini({ items, verify: [{ n: 0, index: 1, sure: true }, { n: 1, index: 0, sure: true }, { n: 2, index: 2, sure: false }],
    verify2: [{ n: 0, index: 0, sure: true }, { n: 1, index: 2, sure: false }] });   // the second opinion on the two doubted questions: it still disagrees / still not sure
  const db = memDb();
  const r = await learnGenerateBatch({ env: { GEMINI_API_KEY: 'k' }, db, fetchImpl: g.fetch, log: () => {}, topic: T, n: 5, avoidConcepts: ['شتاب'] });
  assert.equal(r.ok, true); assert.equal(r.generated, 5); assert.equal(r.inserted, 1);
  assert.equal(r.rejected.options_not_distinct, 1); assert.equal(r.rejected.duplicate, 1); assert.equal(r.rejected.verify, 2);
  assert.equal(db.ins.length, 1); assert.equal(db.ins[0].source, 'gemini'); assert.match(db.ins[0].stem_hash, /^[0-9a-f]{64}$/);
  assert.equal(g.calls.length, 4, 'write + blind solve + second opinion on the two doubted questions + review');
  assert.match(JSON.stringify(g.calls[3].body.generationConfig.responseSchema), /reviews/);
  assert.doesNotMatch(g.calls[2].url, /gemini-flash-lite-latest/, 'the second opinion comes from the strong model');
  const gen = g.calls[0].body;
  assert.equal(gen.generationConfig.responseMimeType, 'application/json'); assert.deepEqual(gen.generationConfig.responseSchema, LEARN_GEN_SCHEMA);
  assert.match(gen.contents[0].parts[0].text, /دینامیک/); assert.match(gen.contents[0].parts[0].text, /شتاب/);
  assert.match(g.calls[1].url, /gemini-flash-lite-latest/, 'the check runs on the cheap model');
  assert.doesNotMatch(JSON.stringify(g.calls[1].body), /explanation|correct_index/, 'the checker never sees the intended answer');
});

test('L5 generator: a failed check call inserts nothing; a Gemini error is reported, never thrown', async () => {
  const db = memDb();
  let n = 0;
  const fetch = async (url, init) => { n++; const body = JSON.parse(init.body);
    if (body.generationConfig.responseSchema.properties.questions) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: [good()] }) }] } }] }));
    return new Response('{"error":{"status":"RESOURCE_EXHAUSTED"}}', { status: 429 }); };
  const r = await learnGenerateBatch({ env: { GEMINI_API_KEY: 'k' }, db, fetchImpl: fetch, log: () => {}, topic: T, n: 1 });
  assert.equal(r.ok, false); assert.equal(r.error, 'quota'); assert.equal(db.ins.length, 0); assert.equal(n, 6, "429 on the check call walks the model chain (configured + 4 fallbacks)");
  const r2 = await learnGenerateBatch({ env: { GEMINI_API_KEY: 'k' }, db, fetchImpl: async () => new Response('User location is not supported for the API use.', { status: 400 }), log: () => {}, topic: T, n: 1 });
  assert.equal(r2.ok, false); assert.equal(r2.error, 'region');
  const r3 = await learnGenerateBatch({ env: {}, db, fetchImpl: fetch, log: () => {}, topic: T, n: 1 });
  assert.equal(r3.error, 'ai_disabled');
});

test('L6 scoring: per-question result, strengths/weaknesses, mistake kinds, Konkur negative marking', () => {
  const q = (topic, ci, kind = 'conceptual') => ({ id: topic + ci, topic, concept: 'c-' + topic, difficulty: 'easy', stem: 's', options: ['a', 'b', 'c', 'd'], correct_index: ci, explanation: 'e', why_tempting: '', mistake_kind: kind });
  const qs = [q('A', 0), q('A', 1), q('B', 2, 'careless'), q('C', 3)];
  const r = learnScoreExam(qs, ['الف', 'ب', 'الف', null]);
  assert.equal(r.correct, 2); assert.equal(r.blank, 1); assert.equal(r.pct, 50); assert.equal(r.konkurPct, Math.round((3 * 2 - 1) / 12 * 100));
  assert.deepEqual(r.strong, ['A']); assert.deepEqual(r.weak.sort(), ['B', 'C']); assert.deepEqual(r.kinds, { careless: 1, blank: 1 });
  assert.equal(r.items[2].correctLetter, 'ج'); assert.equal(r.items[2].picked, 'الف'); assert.equal(r.items[3].picked, null);
  assert.equal(learnScoreExam(qs, ['x', 'y', 'z', 'w']).correct, 0, 'unknown letters are blanks, not answers');
});

test('L7 learner model: mastery, streak (Tehran day), study time, calibration, misses, spaced review', () => {
  const S = learnState({});
  assert.equal(S.attempts, 0); assert.equal(S.subject, 'کنکور تجربی'); assert.equal(S.examDateISO, null);
  const q = { id: 'q1', topic: 'دینامیک', concept: 'قانون دوم', mistake_kind: 'calculation' };
  const t0 = Date.UTC(2026, 11, 1, 10);
  learnApply(S, q, { correct: false, conf: 'sure', elapsedMs: 40000, picked: 2, now: t0 });
  assert.equal(S.attempts, 1); assert.equal(S.correct, 0); assert.equal(S.mastery['دینامیک'], 46); assert.equal(S.studySec, 60);
  assert.equal(S.calib.sure.total, 1); assert.equal(S.misses['قانون دوم'].miss, 1); assert.equal(S.misses['قانون دوم'].kinds.calculation, 1);
  assert.equal(S.streak.current, 1); assert.equal(S.history['قانون دوم'].box, 0);
  learnApply(S, q, { correct: true, conf: 'think', elapsedMs: 1e9, picked: 1, now: t0 + 864e5 });
  assert.equal(S.streak.current, 2, 'next Tehran day continues the streak'); assert.equal(S.studySec, 60 + 320, 'a forgotten sheet is capped at 5 min');
  assert.equal(S.misses['قانون دوم'].resolved, true); assert.equal(S.history['قانون دوم'].box, 1);
  learnApply(S, q, { correct: true, conf: 'guess', mode: 'exam', studySec: 30, picked: 1, now: t0 + 3 * 864e5 });
  assert.equal(S.streak.current, 1, 'a missed day restarts the streak'); assert.equal(S.streak.best, 2); assert.equal(S.calib.guess.total, 0, 'exams do not feed calibration');
  const h = learnHomeView(S); assert.equal(h.stats.totalAttempts, 3); assert.equal(h.weak[0].topic, 'دینامیک');
  const mv = learnMistakesView(S, new Map([['q1', { stem: 'متن سؤال', explanation: 'توضیح' }]]));
  assert.equal(mv.patterns[0].sample.questionText, 'متن سؤال'); assert.equal(mv.calibration.rows.length, 3);
  const b = learnBrief(S, [{ correct: false, concept: 'قانون دوم', topic: 'دینامیک' }]);
  assert.match(b, /پاسخ‌های ثبت‌شده: 3/); assert.match(b, /دینامیک/); assert.ok(b.length <= 1100);
  assert.equal(learnSchedule(null, true, 'sure', 0).box, 1);
  assert.equal(learnDiagnose({ concept: 'c', topic: 't', mistake_kind: 'conceptual' }, false, 'sure', null, 0).category, 'misconception');
  assert.equal(learnState({ attempts: 5, correct: 99 }).correct, 5, 'correct never exceeds attempts');
});

test('L8 the public question shape never carries the answer', () => {
  const p = learnPublicQ({ topic: 't', concept: 'c', difficulty: 'easy', stem: 's', options: ['a', 'b', 'c', 'd'], correct_index: 2, explanation: 'x', subject: 'math' });
  assert.deepEqual(Object.keys(p).sort(), ['conceptTag', 'difficulty', 'form', 'options', 'questionText', 'subject', 'topic']);
  assert.deepEqual(p.options.map((o) => o.letter), ['الف', 'ب', 'ج', 'د']);
});

test('L9 the seed = the app\'s own 33 hand-written biology questions, valid, mapped to Konkur chapters, in the SQL file', async () => {
  const rows = await seedRows();
  assert.equal(rows.length, 33);
  assert.ok(rows.every((r) => r.subject === 'biology' && LEARN_TOPICS.some((t) => t.id === r.topic_id && t.title === r.topic)));
  const sql = fs.readFileSync(new URL('../db/005_learning.sql', import.meta.url), 'utf8');
  for (const r of rows) assert.ok(sql.includes(r.stem_hash), r.legacy_id);
  const run = fs.readFileSync(new URL('../../../cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql', import.meta.url), 'utf8');
  assert.ok(run.includes(sql.trimEnd()), 'RUN_THIS_LEARNING_IN_SUPABASE.sql carries db/005_learning.sql');
  assert.match(run, /enable row level security/); assert.doesNotMatch(run.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n'), /telegram_user_id|casper_members/, 'the learning SQL never touches the bot\'s Telegram id column');
  assert.doesNotMatch(run, /\b(drop table|truncate|alter table public\.(users|casper_))/i, 'additive only');
});

/* ---- v16 graphics memory (parts/63-ui.mjs) ---- */
test('graphics memory: uiMerge validates, keeps one record per device (newest first), caps devices and the retry time; learnState keeps ui', async () => {
  const W = await import('../worker/worker.mjs');
  const now = 1_800_000_000_000;
  assert.deepEqual(W.uiView(null), { gfx: { pick: 'auto', pickAt: 0, dev: [] }, tour: { done: [], at: 0, v: 0 } });
  for (const bad of [{}, { pick: 'ultra' }, { fp: 'x', t: 'lite' }, { fp: 'abcdef123456', t: 'turbo' }, { fp: 'ABCDEF123456', t: 'lite' }, null, []])
    assert.throws(() => W.uiMerge(null, bad, now), (e) => e.status === 400, JSON.stringify(bad));
  let ui = W.uiMerge(null, { pick: 'lite' }, now);
  assert.equal(ui.gfx.pick, 'lite'); assert.equal(ui.gfx.pickAt, now);
  ui = W.uiMerge(ui, { fp: 'abcdef123456', t: 'mid', up: now + 999 * 86400000, src: 'fps<script>' }, now);
  assert.deepEqual(ui.gfx.dev, [{ fp: 'abcdef123456', t: 'mid', at: now, up: now + 60 * 86400000, src: 'fpsscrip' }]);
  ui = W.uiMerge(ui, { fp: 'abcdef123456', t: 'lite', up: now - 5 }, now + 1);
  assert.equal(ui.gfx.dev.length, 1); assert.equal(ui.gfx.dev[0].t, 'lite'); assert.equal(ui.gfx.dev[0].up, 0);
  for (let i = 0; i < 9; i++) ui = W.uiMerge(ui, { fp: 'dev' + String(i).padStart(6, '0'), t: 'full' }, now + 10 + i);
  assert.equal(ui.gfx.dev.length, W.UI_MAX_DEV); assert.equal(ui.gfx.dev[0].fp, 'dev000008');
  assert.equal(ui.gfx.pick, 'lite', 'a device record leaves the pick alone');
  /* the learner state carries it untouched (the bot's verbatim copy does the same), so a bot answer never wipes it */
  const S = W.learnState({ ui });
  assert.deepEqual(S.ui, ui);
  assert.deepEqual(W.learnState(null).ui, {});
});

test('first-run guide: tour progress is kept per account in learner state ui.tour, validated, reset by «replay guide», and keeps the graphics memory', async () => {
  const W = await import('../worker/worker.mjs');
  const now = 1_800_000_000_000;
  for (const bad of [{ tourDone: 'admin' }, { tourDone: 1 }, { tourReset: 'yes' }, { tourDone: '<x>' }])
    assert.throws(() => W.uiMerge(null, bad, now), (e) => e.status === 400, JSON.stringify(bad));
  let ui = W.uiMerge(null, { pick: 'lite' }, now);
  ui = W.uiMerge(ui, { tourDone: 'home' }, now + 1);
  ui = W.uiMerge(ui, { tourDone: 'home' }, now + 2);
  ui = W.uiMerge(ui, { tourDone: 'coach' }, now + 3);
  assert.deepEqual(ui.tour, { done: ['home', 'coach'], at: now + 3, v: 0 });
  assert.equal(ui.gfx.pick, 'lite', 'a tour step leaves the graphics memory alone');
  ui = W.uiMerge(ui, { fp: 'abcdef123456', t: 'mid' }, now + 4);
  assert.deepEqual(ui.tour.done, ['home', 'coach'], 'a graphics record leaves the tour alone');
  ui = W.uiMerge(ui, { tourReset: true }, now + 5);
  assert.deepEqual(ui.tour, { done: [], at: now + 5, v: 0 });
  assert.deepEqual(W.uiView({ tour: { done: ['home', 'home', 'evil', 'profile'], at: -4 } }).tour, { done: ['home', 'profile'], at: 0, v: 0 });
});

test('first-run guide versions: progress from an older guide is dropped so existing students see the new guide once', async () => {
  const W = await import('../worker/worker.mjs');
  const now = 1_800_000_000_000;
  assert.throws(() => W.uiMerge(null, { tourDone: 'home', tourV: 'x' }, now), (e) => e.status === 400);
  let ui = W.uiMerge(null, { tourDone: 'home' }, now);                       // the old guide (no version) was finished
  assert.deepEqual(ui.tour, { done: ['home'], at: now, v: 0 });
  ui = W.uiMerge(ui, { tourDone: 'practice', tourV: 1 }, now + 1);           // v1: starts over, keeps only what v1 finished
  assert.deepEqual(ui.tour, { done: ['practice'], at: now + 1, v: 1 });
  ui = W.uiMerge(ui, { tourDone: 'home', tourV: 1 }, now + 2);
  assert.deepEqual(ui.tour.done, ['practice', 'home']);
  ui = W.uiMerge(ui, { tourReset: true, tourV: 1 }, now + 3);
  assert.deepEqual(ui.tour, { done: [], at: now + 3, v: 1 });
  const src = (await import('node:fs')).readFileSync(new URL('../../caspier-src/app/modules/tour.js', import.meta.url), 'utf8');
  assert.match(src, /TOUR_V = \d+/); assert.match(src, /tour\.v \|\| 0\) === TOUR_V/); assert.match(src, /\.sp-onb/, 'never over the grade/stream step');
  assert.match(src, /'راهنما'/, 'a «راهنما» entry in «بیشتر»');
});

test('v18 UI pass: one motion language — unify18.css reuses the app keyframes only, motion18.js animates transform/opacity only, both respect reduced motion', async () => {
  const fs = await import('node:fs');
  const rd = (p) => fs.readFileSync(new URL('../../caspier-src/app/' + p, import.meta.url), 'utf8');
  const css = rd('unify18.css'), js = rd('modules/motion18.js'), all = ['index.template.html', 'v12.css', 'v13.css'].map(rd).join('\n');
  assert.doesNotMatch(css, /@keyframes/, 'no new keyframes: reuse the app ones');
  for (const k of new Set([...css.matchAll(/animation:\s*([a-z0-9-]+)\s/gi)].map((m) => m[1]).filter((k) => k !== 'none')))
    assert.match(all, new RegExp('@keyframes ' + k + '\\b'), 'keyframe exists in the app: ' + k);
  assert.match(css, /prefers-reduced-motion: reduce/); assert.match(css, /motion-still/);
  for (const m of js.matchAll(/\.animate\(\[([^\]]*)\]/g)) assert.doesNotMatch(m[1], /\b(width|height|top|left|margin|padding)\s*:/, 'GPU-only flight');
  assert.match(js, /prefers-reduced-motion/); assert.match(js, /passive: true/); assert.match(js, /رفتن به آخرین پیام/); assert.match(js, /برگشت به بالا/);
  const tpl = rd('index.template.html');
  assert.ok(tpl.indexOf('unify18.css') > tpl.indexOf('ux17.css'), 'loaded after the v17 styles');
  assert.match(tpl, /@inline motion18\.js/);
});
