// Builds db/007_curriculum_seed.sql (the curriculum map as idempotent upserts) and data/curriculum/summary.json from
//   data/curriculum/books-1405.json   every official book of grades 10–12 (تجربی، ریاضی، انسانی) as listed on chap.sch.ir
//   data/curriculum/toc-1405.txt      chapters / lessons / first printed pages, transcribed from each book's own «فهرست»
// Usage: node tools/build-curriculum.mjs [--check]     (--check: fail when the generated files are out of date; CI runs it)
// No dependencies. The parser is strict: a page that goes backwards, a lesson outside its chapter or an unknown book code is an error.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(root, 'data/curriculum');
const OUT_SQL = path.join(root, 'db/007_curriculum_seed.sql');
const OUT_SUM = path.join(DATA, 'summary.json');

export const faDigits = (s) => String(s).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
export const STREAMS = [
  ['tajrobi', 'علوم تجربی', 1, true], ['riazi', 'ریاضی و فیزیک', 2, true], ['ensani', 'ادبیات و علوم انسانی', 3, true],
  ['maaref', 'علوم و معارف اسلامی', 4, false], ['honar', 'هنر', 5, false], ['zaban', 'زبان‌های خارجی', 6, false],
];
const STREAM_FA = { tajrobi: 'تجربی', riazi: 'ریاضی', ensani: 'انسانی' };
/* the 66 Tajrobi topics the bank started with ↔ the chapters of these books (topic id = <letter><grade>-<chapter n>) */
const LEGACY_BOOKS = { 110216: 'b10', 111216: 'b11', 112216: 'b12', 110210: 'c10', 111210: 'c11', 112210: 'c12',
  110214: 'p10', 111244: 'p11', 112244: 'p12', 110211: 'm10', 111211: 'm11', 112211: 'm12' };

export function parseToc(text) {
  const books = new Map(); let book = null, chapter = null;
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\s+$/, ''), at = 'toc line ' + (i + 1);
    if (!line.trim() || line.trimStart().startsWith('#')) return;
    let m;
    if ((m = line.match(/^@ (\d{6})$/))) {
      if (books.has(m[1])) throw new Error(at + ': book ' + m[1] + ' listed twice');
      book = { code: m[1], chapters: [], end: null }; chapter = null; books.set(m[1], book); return;
    }
    if (!book) throw new Error(at + ': entry before the first @ book line');
    if ((m = line.match(/^([CL]) (\d{1,2}) \| (.+?) \| (\d{1,3})$/))) {
      const e = { n: Number(m[2]), title: m[3].trim(), page: Number(m[4]) };
      if (m[1] === 'C') { chapter = { ...e, lessons: [] }; book.chapters.push(chapter); }
      else { if (!chapter) throw new Error(at + ': lesson before any chapter'); chapter.lessons.push(e); }
      return;
    }
    if ((m = line.match(/^E (\d{1,3})$/))) { book.end = Number(m[1]); return; }
    throw new Error(at + ': cannot read «' + line + '»');
  });
  return books;
}

/* chapters/lessons with page ranges; throws on any inconsistency */
export function withRanges(book, lastPage) {
  const cs = book.chapters, out = [];
  cs.forEach((c, i) => {
    if (i && c.page <= cs[i - 1].page) throw new Error(book.code + ': chapter ' + c.n + ' starts before the previous one');
    const next = cs[i + 1] ? cs[i + 1].page - 1 : (book.end || lastPage || null);
    if (next !== null && next < c.page) throw new Error(book.code + ': chapter ' + c.n + ' ends before it starts');
    const ls = c.lessons.length ? c.lessons : [{ n: 1, title: c.title, page: c.page, whole: true }];
    const lessons = ls.map((l, k) => {
      if (l.page < c.page) throw new Error(book.code + ': lesson «' + l.title + '» starts before its chapter');
      if (k && l.page <= ls[k - 1].page) throw new Error(book.code + ': lesson «' + l.title + '» starts before the previous lesson');
      if (next !== null && l.page > next) throw new Error(book.code + ': lesson «' + l.title + '» starts after its chapter ends');
      const to = ls[k + 1] ? ls[k + 1].page - 1 : next;
      return { n: l.n, title: l.title, from: l.page, to, whole: !!l.whole };
    });
    if (new Set(lessons.map((l) => l.n)).size !== lessons.length) throw new Error(book.code + ': two lessons with one number in chapter ' + c.n);
    out.push({ n: c.n, title: c.title, from: c.page, to: next, lessons });
  });
  if (new Set(out.map((c) => c.n)).size !== out.length) throw new Error(book.code + ': two chapters with one number');
  return out;
}

export function legacyTopics(learnSrc) {
  const m = new Map();
  for (const x of learnSrc.matchAll(/\['([bcpm]\d{2}-\d+)', '(\w+)', (\d+), '([^']+)'\]/g)) m.set(x[1], x[4]);
  return m;
}

const q = (s) => (s === null || s === undefined ? 'null' : "'" + String(s).replace(/'/g, "''") + "'");
const n = (v) => (v === null || v === undefined ? 'null' : String(Number(v)));
const arr = (a) => "array[" + a.map(q).join(', ') + "]::text[]";

export function build({ booksJson, tocText, learnSrc, blueprints = null }) {
  const toc = parseToc(tocText), legacy = legacyTopics(learnSrc), byCode = new Map(booksJson.books.map((b) => [b.code, b]));
  for (const code of toc.keys()) if (!byCode.has(code)) throw new Error('toc lists unknown book ' + code);
  const titleCount = {}; booksJson.books.forEach((b) => { titleCount[b.title] = (titleCount[b.title] || 0) + 1; });
  const shortTitle = (b) => faDigits(b.title) + (titleCount[b.title] > 1 ? ' ' + b.streams.map((s) => STREAM_FA[s]).join('/') : '');
  const lines = [], sum = { books: 0, mapped_books: 0, chapters: 0, lessons: 0, whole_chapter_lessons: 0, legacy_chapters: 0, by_stream: {}, by_subject: {}, pending_books: [] };
  const topicTitles = new Set();
  const rows = { books: [], chapters: [], lessons: [] };
  lines.push('-- ============================================================================',
    '-- 007 — curriculum seed, GENERATED by tools/build-curriculum.mjs from data/curriculum/books-1405.json + toc-1405.txt. Do not edit.',
    '-- Source: ' + booksJson.source.site + ' (' + booksJson.source.name + '), academic year ' + booksJson.source.academic_year + ', crawled ' + booksJson.source.crawled + '.',
    '-- Titles and printed page numbers only (bibliographic facts for citations); no textbook body text. Upserts: safe to run again.',
    '-- ============================================================================', '');
  for (const [key, title, ord, active] of STREAMS) lines.push(`insert into public.cur_streams (key, title, ord, active) values (${q(key)}, ${q(title)}, ${ord}, ${active}) on conflict (key) do update set title = excluded.title, ord = excluded.ord;`);
  lines.push('');
  for (const b of booksJson.books) {
    const t = toc.get(b.code), status = t ? 'mapped' : 'pending';
    sum.books++; if (t) sum.mapped_books++; else sum.pending_books.push(b.code + ' ' + b.title);
    for (const s of b.streams) { sum.by_stream[s] = sum.by_stream[s] || { books: 0, mapped_books: 0, chapters: 0, lessons: 0 }; sum.by_stream[s].books++; if (t) sum.by_stream[s].mapped_books++; }
    rows.books.push(`(${q(b.code)}, ${q(faDigits(b.title))}, ${n(b.grade)}, ${q(b.subject)}, ${q(b.kind)}, ${b.konkur_general ? 'true' : 'false'}, ${arr(b.streams)}, ${q(b.academic_year)}, ${q(b.page_url)}, ${q(b.pdf_url)}, ${n(b.pdf_pages)}, ${n((t && t.end) || b.last_printed_page)}, ${q(status)}, now())`);
    if (!t) continue;
    const chapters = withRanges(t, b.last_printed_page);
    for (const c of chapters) {
      const key = `k${b.code}-${c.n}`, lg = LEGACY_BOOKS[b.code] ? LEGACY_BOOKS[b.code] + '-' + c.n : null;
      const isLegacy = !!(lg && legacy.has(lg));
      const topicId = isLegacy ? lg : key, topicTitle = isLegacy ? legacy.get(lg) : (shortTitle(b) + ': ' + c.title).slice(0, 80);
      if (topicTitles.has(topicTitle)) throw new Error('two chapters share the topic title «' + topicTitle + '»');
      topicTitles.add(topicTitle);
      sum.chapters++; if (isLegacy) sum.legacy_chapters++;
      for (const s of b.streams) sum.by_stream[s].chapters++;
      sum.by_subject[b.subject] = sum.by_subject[b.subject] || { books: 0, chapters: 0, lessons: 0 };
      sum.by_subject[b.subject].chapters++;
      rows.chapters.push(`(${q(key)}, ${q(b.code)}, ${c.n}, ${q(c.title)}, ${n(c.from)}, ${n(c.to)}, ${q(topicId)}, ${q(topicTitle)}, ${isLegacy})`);
      for (const l of c.lessons) {
        sum.lessons++; if (l.whole) sum.whole_chapter_lessons++;
        for (const s of b.streams) sum.by_stream[s].lessons++;
        sum.by_subject[b.subject].lessons++;
        const lk = `${key}-${l.n}`, search = [faDigits(b.title), c.title, l.whole ? '' : l.title].filter(Boolean).join(' ');
        rows.lessons.push(`(${q(lk)}, ${q(key)}, ${l.n}, ${q(l.title)}, ${n(l.from)}, ${n(l.to)}, ${l.whole}, public.cur_norm(${q(search)}))`);
      }
    }
    sum.by_subject[b.subject] = sum.by_subject[b.subject] || { books: 0, chapters: 0, lessons: 0 };
  }
  const emit = (head, list, tail) => { for (let i = 0; i < list.length; i += 80) lines.push(head + '\n  ' + list.slice(i, i + 80).join(',\n  ') + '\n' + tail + '\n'); };
  emit('insert into public.cur_books (book_no, title, grade, subject, kind, konkur_general, streams, academic_year, page_url, pdf_url, pdf_pages, last_printed_page, toc_status, updated_at) values', rows.books,
    'on conflict (book_no) do update set title = excluded.title, grade = excluded.grade, subject = excluded.subject, kind = excluded.kind, konkur_general = excluded.konkur_general, streams = excluded.streams, academic_year = excluded.academic_year, page_url = excluded.page_url, pdf_url = excluded.pdf_url, pdf_pages = excluded.pdf_pages, last_printed_page = excluded.last_printed_page, toc_status = excluded.toc_status, updated_at = now();');
  emit('insert into public.cur_chapters (key, book_no, n, title, page_from, page_to, topic_id, topic_title, legacy) values', rows.chapters,
    'on conflict (key) do update set n = excluded.n, title = excluded.title, page_from = excluded.page_from, page_to = excluded.page_to, topic_id = excluded.topic_id, topic_title = excluded.topic_title, legacy = excluded.legacy;');
  emit('insert into public.cur_lessons (key, chapter_key, n, title, page_from, page_to, whole_chapter, search_norm) values', rows.lessons,
    'on conflict (key) do update set n = excluded.n, title = excluded.title, page_from = excluded.page_from, page_to = excluded.page_to, whole_chapter = excluded.whole_chapter, search_norm = excluded.search_norm;');
  /* final-exam blueprints (بارم‌بندی) from the official evaluation guide: every book's term must add up to 20 */
  if (blueprints) {
    const totals = {}, bp = [], chTitle = new Map();
    for (const [code, t] of toc) t.chapters.forEach((c) => chTitle.set(code + '-' + c.n, c.title));
    for (const r of blueprints.rows) {
      if (!byCode.has(r.book)) throw new Error('blueprint for unknown book ' + r.book);
      const title = chTitle.get(r.book + '-' + r.chapter); if (!title) throw new Error('blueprint for unknown chapter ' + r.book + '/' + r.chapter);
      totals[r.book + '/' + r.term] = (totals[r.book + '/' + r.term] || 0) + r.marks;
      bp.push(`(${q(r.book)}, ${q('فصل ' + faDigits(r.chapter) + ' «' + title + '»' + (r.note ? ' — ' + r.note : ''))}, ${q('k' + r.book + '-' + r.chapter)}, ${r.marks}, ${q(r.term)}, ${q(blueprints.source.pdf + '#page=' + r.pdf_page)}, ${q(blueprints.source.title)}, ${q(blueprints.source.academic_year)})`);
    }
    for (const [k, v] of Object.entries(totals)) if (Math.abs(v - 20) > 1e-9) throw new Error('blueprint ' + k + ' adds up to ' + v + ', not 20');
    emit('insert into public.cur_blueprints (book_no, part, chapter_key, marks, term, source_url, source_title, year) values', bp,
      'on conflict (book_no, term, part, source_url) do update set chapter_key = excluded.chapter_key, marks = excluded.marks, source_title = excluded.source_title, year = excluded.year;');
    sum.blueprints = { books: new Set(blueprints.rows.map((r) => r.book)).size, rows: bp.length, year: blueprints.source.academic_year };
  }
  for (const b of booksJson.books) { sum.by_subject[b.subject] = sum.by_subject[b.subject] || { books: 0, chapters: 0, lessons: 0 }; sum.by_subject[b.subject].books++; }
  if (sum.legacy_chapters !== legacy.size) throw new Error('only ' + sum.legacy_chapters + ' of the ' + legacy.size + ' Tajrobi topics matched a chapter');
  sum.source = { site: booksJson.source.site, academic_year: booksJson.source.academic_year, crawled: booksJson.source.crawled };
  return { sql: lines.join('\n') + '\n', summary: sum };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { sql, summary } = build({
    booksJson: JSON.parse(fs.readFileSync(path.join(DATA, 'books-1405.json'), 'utf8')),
    tocText: fs.readFileSync(path.join(DATA, 'toc-1405.txt'), 'utf8'),
    learnSrc: fs.readFileSync(path.join(root, 'worker/parts/57-learn.mjs'), 'utf8'),
    blueprints: JSON.parse(fs.readFileSync(path.join(DATA, 'blueprints-1404-1405.json'), 'utf8')),
  });
  const sumText = JSON.stringify(summary, null, 1) + '\n';
  if (process.argv.includes('--check')) {
    for (const [f, t] of [[OUT_SQL, sql], [OUT_SUM, sumText]]) if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== t) { console.error(path.relative(root, f) + ' is out of date: run node tools/build-curriculum.mjs'); process.exit(1); }
    console.log('curriculum seed up to date: ' + summary.books + ' books (' + summary.mapped_books + ' mapped), ' + summary.chapters + ' chapters, ' + summary.lessons + ' lessons');
  } else {
    fs.writeFileSync(OUT_SQL, sql); fs.writeFileSync(OUT_SUM, sumText);
    console.log('wrote db/007_curriculum_seed.sql + data/curriculum/summary.json: ' + summary.books + ' books (' + summary.mapped_books + ' mapped), ' + summary.chapters + ' chapters, ' + summary.lessons + ' lessons');
  }
}
