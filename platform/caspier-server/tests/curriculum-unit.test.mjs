// Pure tests of the curriculum layer (no database): the textbook-map data and its build, Persian normalisation, citations, the coach's
// grounding block, the grounded generator's two-stage filter, and graceful degradation before RUN_THIS_CURRICULUM_IN_SUPABASE.sql is run.
//   node --test tests/curriculum-unit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { curNorm, curCite, curTargetCite, curGroundingText, curGenerateBatch, curContext, createCurriculum, CUR_REPORT_REASONS, CUR_VERIFY_SCHEMA, learnNorm } from '../worker/worker.mjs';
import { parseToc, withRanges, build, legacyTopics } from '../tools/build-curriculum.mjs';

const books = JSON.parse(fs.readFileSync(new URL('../data/curriculum/books-1405.json', import.meta.url), 'utf8'));
const tocText = fs.readFileSync(new URL('../data/curriculum/toc-1405.txt', import.meta.url), 'utf8');
const learnSrc = fs.readFileSync(new URL('../worker/parts/57-learn.mjs', import.meta.url), 'utf8');

test('CN1 the book list is the official one: 84 books of grades 10–12 in three streams, each with its chap.sch.ir page and PDF, year 1405-1406', () => {
  assert.equal(books.books.length, 84);
  assert.match(books.source.site, /^http:\/\/chap\.sch\.ir$/); assert.equal(books.source.academic_year, '1405-1406'); assert.match(books.source.license, /بدون کسب مجوز/);
  for (const b of books.books) {
    assert.match(b.code, /^11[012]\d{3}$/, b.title); assert.equal(b.grade, { 110: 10, 111: 11, 112: 12 }[b.code.slice(0, 3)]);
    assert.match(b.page_url, /^http:\/\/chap\.sch\.ir\/books\/\d+$/); assert.match(b.pdf_url, /^http:\/\/chap\.sch\.ir\/sites\/default\/files\/lbooks\/\d{4}-\d{4}\/.+\.pdf$/);
    assert.ok(b.streams.length && b.streams.every((s) => ['tajrobi', 'riazi', 'ensani'].includes(s)));
  }
  assert.equal(new Set(books.books.map((b) => b.code)).size, 84);
  const has = (stream, grade, subject) => books.books.some((b) => b.streams.includes(stream) && b.grade === grade && b.subject === subject);
  for (const s of ['tajrobi', 'riazi', 'ensani']) for (const g of [10, 11, 12]) for (const sub of ['persian_lit', 'arabic', 'religion', 'writing']) assert.ok(has(s, g, sub), s + g + sub);
  for (const g of [10, 11, 12]) { assert.ok(has('tajrobi', g, 'biology')); assert.ok(has('riazi', g, 'physics')); assert.ok(has('ensani', g, 'literary_arts')); }
  assert.ok(has('riazi', 11, 'calculus') && has('riazi', 12, 'discrete') && has('ensani', 10, 'logic') && has('ensani', 12, 'philosophy'));
});

test('CN2 the transcribed tables of contents parse strictly; ranges partition each chapter; the 66 Tajrobi topics are chapters of their books', () => {
  const toc = parseToc(tocText);
  assert.ok(toc.size >= 44);
  const { summary, sql } = build({ booksJson: books, tocText, learnSrc });
  assert.equal(summary.books, 84); assert.equal(summary.legacy_chapters, 66); assert.ok(summary.chapters >= 217 && summary.lessons >= 600);
  const bio2 = withRanges(toc.get('111216'), 152);
  assert.equal(bio2.length, 9); assert.deepEqual([bio2[4].from, bio2[4].to], [63, 78]);
  assert.deepEqual(bio2[4].lessons.map((l) => [l.from, l.to]), [[64, 65], [66, 71], [72, 78]]);
  for (const [code, t] of toc) {
    const b = books.books.find((x) => x.code === code); assert.ok(b, code);
    for (const c of withRanges(t, b.last_printed_page)) for (const l of c.lessons) { assert.ok(l.from >= c.from && (c.to === null || l.to <= c.to)); }
  }
  assert.match(sql, /^-- 007 — curriculum seed, GENERATED/m); assert.doesNotMatch(sql, /cur_passages/, 'the seed never carries textbook text');
  assert.equal(legacyTopics(learnSrc).size, 66);
  /* the official current title wins over the old one in the map (the topic keeps its old title for the learners' mastery) */
  assert.match(sql, /'k110210-1', '110210', 1, 'کیهان زادگاه عنصرها'.*'c10-1', 'کیهان زادگاه الفبای هستی', true/);
  assert.throws(() => withRanges(parseToc('@ 123456\nC 1 | الف | 10\nC 2 | ب | 5\n').get('123456'), null), /starts before|ends before/);
  assert.throws(() => withRanges(parseToc('@ 123456\nC 1 | الف | 10\nL 1 | ب | 9\n').get('123456'), null), /before its chapter/);
  assert.throws(() => parseToc('C 1 | الف | 1\n'), /before the first @/);
  assert.throws(() => build({ booksJson: books, tocText: '@ 999999\nC 1 | x | 1\n', learnSrc }), /unknown book/);
});

test('CN2b final-exam blueprints come from the official evaluation guide with page citations, and every term adds up to 20', () => {
  const bp = JSON.parse(fs.readFileSync(new URL('../data/curriculum/blueprints-1404-1405.json', import.meta.url), 'utf8'));
  assert.match(bp.source.pdf, /^https:\/\/www\.oerp\.ir\/Portals\/0\/.+Aazmoon%20nahaei%20Paye%2012\.pdf$/);
  const { summary, sql } = build({ booksJson: books, tocText, learnSrc, blueprints: bp });
  assert.equal(summary.blueprints.books, 7); assert.equal(summary.blueprints.year, '1404-1405');
  assert.match(sql, /\('112210', 'فصل ۱ «مولکول‌ها در خدمت تندرستی»', 'k112210-1', 6\.5, 'final', 'https:\/\/www\.oerp\.ir\/.+#page=103'/);
  const broken = { ...bp, rows: bp.rows.map((r, i) => (i ? r : { ...r, marks: r.marks + 1 })) };
  assert.throws(() => build({ booksJson: books, tocText, learnSrc, blueprints: broken }), /adds up to/);
});

test('CN3 Persian normalisation: letter forms, digits, harakat, ZWNJ, punctuation — the same rules as the SQL cur_norm', () => {
  assert.equal(curNorm('مي‌شود ۱۲ «زیستْ شناسي»، أکسیژن؟'), 'میشود 12 زیست شناسی اکسیژن');
  assert.equal(curNorm('كتاب‌هاي درسيِ ٣'), 'کتابهای درسی 3');
  assert.equal(curNorm('تبادلات   گازیٔ!'), curNorm('تبادلات گازی'));
  assert.equal(curNorm('Lesson 2: A Healthy Lifestyle'), 'lesson 2 a healthy lifestyle');
  assert.equal(learnNorm('می‌شود'), learnNorm('میشود'), 'the dedupe hash already ignored ZWNJ');
});

test('CN4 citations: book, chapter, lesson and printed pages in Persian digits; one page; whole-chapter lessons; nothing without a book', () => {
  assert.equal(curCite({ book_title: 'زیست شناسی (۲)', chapter_n: 5, chapter_title: 'ایمنی', lesson_title: 'سومین خط دفاعی: دفاع اختصاصی', page_from: 72, page_to: 78 }),
    'کتاب زیست شناسی (۲)، فصل ۵ «ایمنی»، «سومین خط دفاعی: دفاع اختصاصی»، صفحهٔ ۷۲ تا ۷۸');
  assert.equal(curCite({ book_title: 'شیمی (۱)', chapter_n: 2, chapter_title: 'ردپای گازها در زندگی', lesson_title: 'ردپای گازها در زندگی', whole_chapter: true, page_from: 47, page_to: 84 }),
    'کتاب شیمی (۱)، فصل ۲ «ردپای گازها در زندگی»، صفحهٔ ۴۷ تا ۸۴');
  assert.equal(curCite({ book_title: 'منطق', chapter_n: 1, chapter_title: 'منطق و مباحث آن', page_from: 3, page_to: 3 }), 'کتاب منطق، فصل ۱ «منطق و مباحث آن»، صفحهٔ ۳');
  assert.equal(curCite({}), null);
  const t = { book_title: 'فیزیک (۳)', chapter_n: 4, chapter_title: 'برهم‌کنش‌های موج', page_from: 89, page_to: 114, lesson: { key: 'k112209-4-2', title: 'شکست موج', page_from: 94, page_to: 100 } };
  assert.equal(curTargetCite(t), 'کتاب فیزیک (۳)، فصل ۴ «برهم‌کنش‌های موج»، «شکست موج»، صفحهٔ ۹۴ تا ۱۰۰');
  assert.ok(Object.keys(CUR_REPORT_REASONS).includes('wrong_key'));
});

test('CN5 grounding block: sources first, licensed passages with their page, a firm "cite, never invent" instruction; empty when nothing matched', () => {
  assert.deepEqual(curGroundingText({ lessons: [], passages: [] }), { text: '', sources: [] });
  const g = curGroundingText({ lessons: [{ book_title: 'فیزیک (۲)', chapter_n: 3, chapter_title: 'مغناطیس و القای الکترومغناطیسی', lesson_title: 'قانون لنز', page_from: 91, page_to: 92 }],
    passages: [{ book_title: 'زیست شناسی (۲)', chapter_n: 5, chapter_title: 'ایمنی', lesson_title: 'دومین خط دفاعی', page: 67, body: 'متن آزمایشی صفحه' }] });
  assert.equal(g.sources.length, 2); assert.match(g.sources[0], /صفحهٔ ۶۷$/); assert.match(g.sources[1], /«قانون لنز»، صفحهٔ ۹۱ تا ۹۲$/);
  assert.match(g.text, /متن کتاب \[زیست شناسی \(۲\)، صفحهٔ ۶۷\]: متن آزمایشی صفحه/); assert.match(g.text, /از کتاب نقل‌قول نساز/);
  const ctx = curContext({ book_title: 'شیمی (۲)', grade: 11, chapter_title: 'در پی غذای سالم', page_from: 51, page_to: 98, lesson: { title: 'در پی غذای سالم', whole_chapter: true } }, []);
  assert.equal(ctx, 'کتاب درسی «شیمی (۲)» پایهٔ یازدهم، فصل «در پی غذای سالم»، صفحه‌های ۵۱ تا ۹۸.');
});

test('CN6 grounded generation keeps a question only when the blind solve agrees AND it is in scope AND consistent; the checker never sees the key', async () => {
  const calls = [], inserted = [];
  const target = { topic_id: 'k112213-3', topic_title: 'هندسه (۳): بردارها', subject: 'geometry', grade: 12, book_no: '112213', book_code: '112213', book_title: 'هندسه (۳)',
    chapter_n: 3, chapter_title: 'بردارها', page_from: 61, page_to: 86, lesson: { key: 'k112213-3-2', title: 'ضرب داخلی و ضرب خارجی بردارها', page_from: 77, page_to: 86 } };
  const mk = (n) => ({ concept: 'ضرب داخلی ' + n, difficulty: 'medium', stem: 'سؤال آزمون شماره ' + n + ' دربارهٔ ضرب داخلی دو بردار: کدام گزینه درست است؟',
    options: ['الف ' + n, 'ب ' + n, 'ج ' + n, 'د ' + n], correct_index: n % 4, explanation: 'توضیح کافی و دقیق برای سؤال شماره ' + n + ' مطابق کتاب.', why_tempting: 'فریب', mistake_kind: 'conceptual' });
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body); calls.push(body);
    const sch = body.generationConfig.responseSchema;
    if (sch.properties.questions) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: [mk(1), mk(2), mk(3), mk(4)] }) }] } }] }));
    if (sch.properties.reviews) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ reviews: [...String(body.contents[0].parts[0].text).matchAll(/کلید پیشنهادی: (\d)/g)].map((m, n) => ({ n, solved_index: +m[1], key_ok: true, steps_ok: true, single_answer: true, language_ok: true })) }) }] } }] }));
    const answers = [{ n: 0, index: 1, sure: true, in_scope: true, consistent: true }, { n: 1, index: 2, sure: true, in_scope: false, consistent: true },
      { n: 2, index: 3, sure: true, in_scope: true, consistent: false }, { n: 3, index: 1, sure: true, in_scope: true, consistent: true }];
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ answers }) }] } }] }));
  };
  const db = { rpc: async (name, p) => { if (name === 'cur_lesson_get') return { found: true, passages: [] }; if (name === 'cur_bank_insert') { inserted.push(...p.questions); return { inserted: p.questions.length }; } return null; } };
  const r = await curGenerateBatch({ env: { GEMINI_API_KEY: 'k', LEARN_VERIFY_MODEL: 'checker' }, db, fetchImpl, log: () => {}, target, n: 4 });
  assert.equal(r.inserted, 1); assert.deepEqual(r.rejected, { verify_out_of_book: 1, verify_inconsistent: 1, verify_disagree: 1 });
  assert.equal(inserted[0].lesson_key, 'k112213-3-2'); assert.equal(inserted[0].subject, 'geometry'); assert.equal(inserted[0].topic_id, 'k112213-3');
  assert.equal(inserted[0].cite, 'کتاب هندسه (۳)، فصل ۳ «بردارها»، «ضرب داخلی و ضرب خارجی بردارها»، صفحهٔ ۷۷ تا ۸۶');
  assert.deepEqual(Object.keys(CUR_VERIFY_SCHEMA.properties.answers.items.properties).sort(), ['consistent', 'in_scope', 'index', 'n', 'sure']);
  const vtext = calls[1].contents[0].parts[0].text;
  assert.doesNotMatch(vtext, /correct_index|explanation|توضیح کافی/, 'the checker sees stems and options only');
  assert.equal(calls[1].generationConfig.temperature, 0);
  assert.equal(calls.length, 3, 'write + blind solve + review'); assert.ok(calls[2].generationConfig.responseSchema.properties.reviews);
});

test('CN7 before RUN_THIS_CURRICULUM_IN_SUPABASE.sql: the module reports not-ready (cached), grounding is empty, nothing throws', async () => {
  let n = 0;
  const db = { rpc: async (name) => { n++; const e = new Error('missing'); e.status = 404; throw e; } };
  const cur = createCurriculum({ log: () => {} });
  assert.equal(await cur.ready(db), false); assert.equal(await cur.ready(db), false); assert.equal(n, 1, 'one probe a minute');
  assert.deepEqual(await cur.grounding(db, 'قانون لنز'), { text: '', sources: [] });
  assert.equal(await cur.citeForTopic(db, 'b10-1'), null);
  assert.deepEqual(await cur.targets(db, 3), []);
});

test('CN8 the scheduled top-up asks for the curriculum scope every hour and stays inside the free plan', () => {
  const wf = fs.readFileSync(new URL('../../../.github/workflows/learn-topup.yml', import.meta.url), 'utf8');
  assert.match(wf, /cron: "17 \* \* \* \*"/); assert.match(wf, /\\"scope\\":\\"curriculum\\",\\"stream\\":\\"tajrobi\\"/);
});
