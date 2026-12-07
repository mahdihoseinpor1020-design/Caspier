/* Curriculum: the official textbook map (streams → books → chapters → lessons with printed pages, from chap.sch.ir), textbook-grounded
   retrieval for the coach, grounded question generation with a two-stage check, and the students' "report an error" + admin queue.
   - Everything reads the cur_* tables (RUN_THIS_CURRICULUM_IN_SUPABASE.sql). Until that file is run, curReady() is false and every
     caller falls back to the existing Tajrobi flow untouched; the new routes answer 503 «به‌زودی».
   - The map holds only titles and page numbers. Textbook body text (cur_passages) is used when the owner loaded it under the
     publisher's permission; otherwise grounding = "this book, this chapter/lesson, these pages", and the model is told so.
   - Users never see model or provider names: citations and messages are plain Persian «کاسپیر». */

const CUR_SUBJECT_FA = Object.freeze({
  biology: 'زیست‌شناسی', chemistry: 'شیمی', physics: 'فیزیک', math: 'ریاضی', geometry: 'هندسه', calculus: 'حسابان', statistics: 'آمار و احتمال',
  discrete: 'ریاضیات گسسته', geology: 'زمین‌شناسی', math_stats: 'ریاضی و آمار', literary_arts: 'علوم و فنون ادبی', sociology: 'جامعه‌شناسی',
  history: 'تاریخ', geography: 'جغرافیا', logic: 'منطق', philosophy: 'فلسفه', psychology: 'روان‌شناسی', economics: 'اقتصاد',
  persian_lit: 'فارسی', arabic: 'عربی، زبان قرآن', religion: 'دین و زندگی', english: 'انگلیسی',
});
const CUR_STREAMS = Object.freeze({ tajrobi: 'علوم تجربی', riazi: 'ریاضی و فیزیک', ensani: 'ادبیات و علوم انسانی' });
const CUR_REPORT_REASONS = Object.freeze({ wrong_key: 'پاسخ درست اشتباه است', ambiguous: 'سؤال مبهم است یا دو جواب دارد', out_of_book: 'خارج از کتاب درسی است', typo: 'غلط تایپی یا نگارشی', other: 'مورد دیگر' });
const CUR_MSG = {
  not_ready: 'این بخش به‌زودی فعال می‌شود.',
  not_found: 'این فصل یا درس در نقشهٔ کتاب‌ها پیدا نشد.',
  reported: 'ممنون! گزارشت ثبت شد و تیم کاسپیر بررسی‌اش می‌کند.',
  reported_dup: 'این سؤال را قبلاً گزارش کرده بودی؛ در صف بررسی است.',
  forbidden: 'این بخش فقط برای مدیران است.',
};
const curFa = (v) => String(v == null ? '' : v).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);

/* the same normalisation as public.cur_norm (search + dedupe): letter forms, digits, harakat, ZWNJ, punctuation */
function curNorm(s) {
  return String(s == null ? '' : s).normalize('NFC')
    .replace(/[\u064B-\u065F\u0670\u0640\u200C\u200D\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[ۀة]/g, 'ه').replace(/[أإآٱ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ئ/g, 'ی')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .toLowerCase().replace(/[^0-9a-z\u0620-\u064A\u066E-\u06D3\u06D5\u06FA-\u06FF]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/* «کتاب زیست شناسی (۲)، فصل ۵ «ایمنی»، «دومین خط دفاعی…»، صفحهٔ ۶۶ تا ۷۱» — pages are the book's printed page numbers */
function curCite(x) {
  if (!x || !x.book_title) return null;
  const pf = x.page_from, pt = x.page_to;
  const pages = pf ? (pt && pt !== pf ? 'صفحهٔ ' + curFa(pf) + ' تا ' + curFa(pt) : 'صفحهٔ ' + curFa(pf)) : '';
  const lesson = x.lesson_title && !x.whole_chapter && x.lesson_title !== x.chapter_title ? '، «' + x.lesson_title + '»' : '';
  return ('کتاب ' + x.book_title + (x.chapter_n ? '، فصل ' + curFa(x.chapter_n) : '') + (x.chapter_title ? ' «' + x.chapter_title + '»' : '') + lesson + (pages ? '، ' + pages : '')).slice(0, 240);
}
/* a generation target (cur_gen_targets row) → cite fields of its lesson */
const curTargetCite = (t) => curCite({ book_title: t.book_title, chapter_n: t.chapter_n, chapter_title: t.chapter_title,
  lesson_title: t.lesson && t.lesson.title, whole_chapter: !t.lesson || t.lesson.whole_chapter,
  page_from: (t.lesson && t.lesson.page_from) || t.page_from, page_to: (t.lesson && t.lesson.page_to) || t.page_to });

/* the coach's grounding block: which official pages answer this, plus licensed passages when there are any */
function curGroundingText(found) {
  const ls = Array.isArray(found && found.lessons) ? found.lessons : [], ps = Array.isArray(found && found.passages) ? found.passages : [];
  if (!ls.length && !ps.length) return { text: '', sources: [] };
  const sources = [], seen = new Set();
  for (const p of ps) { const c = curCite({ ...p, page_from: p.page, page_to: p.page }); if (c && !seen.has(c)) { seen.add(c); sources.push(c); } }
  for (const l of ls) { const c = curCite(l); if (c && !seen.has(c)) { seen.add(c); sources.push(c); } }
  let text = '\n\nمنابع کتاب درسی رسمی (سال تحصیلی ۱۴۰۵-۱۴۰۶) که به این پرسش مربوط‌اند:\n' + sources.slice(0, 4).map((s) => '- ' + s).join('\n');
  let budget = 1600;
  for (const p of ps.slice(0, 3)) {
    const body = String(p.body || '').slice(0, Math.max(0, Math.min(600, budget)));
    if (!body) break; budget -= body.length;
    text += '\nمتن کتاب [' + (p.book_title || '') + '، صفحهٔ ' + curFa(p.page) + ']: ' + body;
  }
  text += '\nپاسخ را مطابق همین کتاب درسی بده و اگر از این منابع استفاده کردی، در پایان پاسخ در یک خط بنویس: «منبع: …» (نام کتاب و صفحه دقیقاً همان‌طور که بالا آمده). '
    + 'اگر متن کتاب بالا نیامده، فقط نام کتاب و صفحه‌ها را ارجاع بده و از کتاب نقل‌قول نساز. اگر پرسش به این منابع ربطی ندارد، منبع ننویس.';
  return { text, sources: sources.slice(0, 4) };
}

/* ------------------------------------------------------------------ grounded generation + two-stage verification */
const CUR_GEN_SYS = 'تو طراح باتجربهٔ سؤال‌های چهارگزینه‌ای کنکور سراسری و امتحان نهایی ایران هستی و فقط بر پایهٔ کتاب درسی رسمی همان پایه (سال تحصیلی ۱۴۰۵-۱۴۰۶) سؤال می‌نویسی. '
  + 'هر سؤال باید فقط با مطالب همان فصل/درس و همان صفحه‌هایی که گفته می‌شود پاسخ‌پذیر باشد و از کتاب بیرون نزند. '
  + 'متن سؤال باید دست‌کم یک جملهٔ فارسی داشته باشد (برای درس انگلیسی یا عربی، دستور سؤال فارسی باشد و متن انگلیسی/عربی در ادامه بیاید). '
  + 'فقط یک گزینه کاملاً درست باشد و سه گزینهٔ دیگر قطعاً نادرست ولی فریبنده؛ گزینه‌ها شماره یا حرف نداشته باشند؛ از «همهٔ موارد» و «هیچ‌کدام» پرهیز کن. '
  + 'فرمول‌ها را با متن ساده بنویس (مثلاً x^2، H2O). explanation: دلیل درستی گزینهٔ درست، دقیق و آموزشی، با اشاره به مفهوم کتاب. '
  + 'why_tempting: برای هر گزینهٔ نادرست کوتاه بگو چرا غلط است و چرا ممکن است دانش‌آموز را فریب دهد. concept: نام کوتاه مفهوم دقیق سؤال مطابق کتاب. '
  + 'اگر متنی از کتاب داده شده، سؤال را فقط بر همان متن بنا کن. اگر از درستی محتوایی یا هم‌خوانی با کتاب مطمئن نیستی، آن سؤال را ننویس.' + BANK_GEN_SYS;
const CUR_VERIFY_SYS = 'تو داور مستقل و سخت‌گیر سؤال‌های کنکور و امتحان نهایی ایران هستی. هر سؤال را خودت از اول حل کن (به پاسخ پیشنهادی دسترسی نداری) '
  + 'و شمارهٔ گزینهٔ درست را از ۰ تا ۳ بده. sure را فقط وقتی true بگذار که دقیقاً یک گزینه درست است. '
  + 'in_scope: آیا سؤال فقط با مطالب همان کتاب درسی رسمی و همان فصل/درس و صفحه‌هایی که گفته شده پاسخ‌پذیر است؟ '
  + 'consistent: آیا گزینهٔ درست با متن کتاب داده‌شده (اگر داده شده) و با محتوای رسمی همان کتاب درسی سازگار است؟ اگر شک داری false بگذار.';
const CUR_VERIFY_SCHEMA = {
  type: 'OBJECT', required: ['answers'],
  properties: { answers: { type: 'ARRAY', items: { type: 'OBJECT', required: ['n', 'index', 'sure', 'in_scope', 'consistent'],
    properties: { n: { type: 'INTEGER' }, index: { type: 'INTEGER' }, sure: { type: 'BOOLEAN' }, in_scope: { type: 'BOOLEAN' }, consistent: { type: 'BOOLEAN' } } } } },
};
const CUR_GRADE_FA = { 10: 'دهم', 11: 'یازدهم', 12: 'دوازدهم' };

/* the part of the prompt that pins a question to the book: title, chapter, lesson, printed pages, and licensed passages */
function curContext(t, passages) {
  const l = t.lesson || {}, pf = l.page_from || t.page_from, pt = l.page_to || t.page_to;
  let s = 'کتاب درسی «' + t.book_title + '» پایهٔ ' + (CUR_GRADE_FA[t.grade] || curFa(t.grade)) + '، فصل «' + t.chapter_title + '»'
    + (l.title && !l.whole_chapter ? '، درس/گفتار «' + l.title + '»' : '') + (pf ? '، صفحه‌های ' + curFa(pf) + (pt ? ' تا ' + curFa(pt) : '') : '') + '.';
  const ps = Array.isArray(passages) ? passages.slice(0, 4) : [];
  if (ps.length) s += '\nمتن همین بخش از کتاب (برای استناد):\n' + ps.map((p) => '[صفحهٔ ' + curFa(p.page) + '] ' + String(p.body).slice(0, 900)).join('\n');
  return s;
}

/* one batch for one lesson: write (grounded) → strict validation → independent solve + scope/consistency check → insert with citation */
async function curGenerateBatch({ env, db, fetchImpl, log, target, n, avoidConcepts }) {
  const c = learnCfg(env);
  if (!geminiKey(env)) return { ok: false, error: 'ai_disabled', inserted: 0 };
  const topic = { id: target.topic_id, subject: target.subject, grade: target.grade, title: target.topic_title };
  const lesson = await db.rpc('cur_lesson_get', { key: target.lesson && target.lesson.key, passages: 4 }).catch(() => null);
  const passages = lesson && lesson.found ? lesson.passages || [] : [];
  const ctx = curContext(target, passages);
  const mix = n >= 3 ? 'ترکیب سختی: حدود یک‌سوم آسان، یک‌سوم متوسط، یک‌سوم سخت.' : 'سختی را متنوع انتخاب کن.';
  const prompt = ctx + '\n' + n + ' سؤال چهارگزینه‌ای تازه در سطح کنکور سراسری و امتحان نهایی فقط از همین بخش کتاب بنویس. ' + mix
    + (avoidConcepts && avoidConcepts.length ? ' این مفهوم‌ها قبلاً سؤال دارند؛ تا جای ممکن سراغ مفهوم‌های دیگر همین بخش برو: ' + avoidConcepts.slice(0, 15).join('، ') + '.' : '')
    + ' خروجی فقط JSON مطابق طرح.';
  const t = timeout(28000);
  let gen;
  try { gen = await geminiJson({ env, fetchImpl, model: c.genModel, system: CUR_GEN_SYS, prompt, schema: LEARN_GEN_SCHEMA, maxTokens: 8192, temperature: 0.6, thinkingBudget: 512, signal: t.signal }); }
  finally { t.done(); }
  if (!gen.ok) { log('cur_gen_failed', { topic: topic.id, error: gen.error }); return { ok: false, error: gen.error, inserted: 0 }; }
  const items = Array.isArray(gen.data && gen.data.questions) ? gen.data.questions.slice(0, 10) : [];
  const cite = curTargetCite(target);
  /* quality gate: shape, Persian lint, key consistency, duplicates + near-duplicates of this chapter (parts/57-bank-pro.mjs) */
  const prep = await bankPrepare({ items, topic, db, cite });
  const valid = prep.valid.map((x) => x.q), rejected = prep.rejected;
  if (!valid.length) return { ok: true, inserted: 0, generated: items.length, rejected };
  /* stage 2: another pass that never sees the key solves every question and judges scope + consistency with the book */
  const vprompt = ctx + '\n\n' + valid.map((q, i) => 'سؤال ' + i + ': ' + q.stem + '\n' + q.options.map((o, k) => k + ') ' + o).join('\n')).join('\n\n')
    + '\n\nبرای هر سؤال n (شمارهٔ سؤال)، index (۰ تا ۳)، sure، in_scope و consistent بده. خروجی فقط JSON.';
  const vt = timeout(25000);
  let ver;
  try {
    ver = await geminiJson({ env, fetchImpl, model: c.verifyModel, system: CUR_VERIFY_SYS, prompt: vprompt, schema: CUR_VERIFY_SCHEMA, maxTokens: 2048, temperature: 0, thinkingBudget: 0, signal: vt.signal });
    if (!ver.ok && /^provider_404$/.test(ver.error) && c.verifyModel !== c.genModel) {
      ver = await geminiJson({ env, fetchImpl, model: c.genModel, system: CUR_VERIFY_SYS, prompt: vprompt, schema: CUR_VERIFY_SCHEMA, maxTokens: 2048, temperature: 0, thinkingBudget: 0, signal: vt.signal });
    }
  } finally { vt.done(); }
  if (!ver.ok) { log('cur_verify_failed', { topic: topic.id, error: ver.error }); return { ok: false, error: ver.error, inserted: 0, generated: items.length }; }
  const answers = new Map((Array.isArray(ver.data && ver.data.answers) ? ver.data.answers : []).map((a) => [a && a.n, a]));
  const at = new Date().toISOString(), passageIds = passages.map((p) => p.id).filter(Boolean);
  const agreed = [];
  prep.valid.forEach((x, i) => {
    const a = answers.get(i), q = x.q;
    const why = !a ? 'verify_missing' : a.sure !== true ? 'verify_unsure' : a.index !== q.correct_index ? 'verify_disagree'
      : a.in_scope !== true ? 'verify_out_of_book' : a.consistent !== true ? 'verify_inconsistent' : null;
    if (why) { rejected[why] = (rejected[why] || 0) + 1; return; }
    agreed.push(x);
  });
  /* stage 3: an independent solve that also sees the key and the steps (parts/57-bank-pro.mjs) */
  const rv = await bankReview({ env, fetchImpl, log, items: agreed, ctx });
  bankMerge(rejected, rv.rejected);
  const keep = rv.keep.map((x) => ({ ...bankCompose(x.q, x.pro), source: 'gemini', model: c.genModel, lesson_key: target.lesson && target.lesson.key, book_code: target.book_code, cite,
    verify: { stage1: 'blind_solve_agreed', stage2: 'in_scope_and_consistent', stage3: x.reviewed ? 'review_agreed' : 'review_skipped', gate: 'lint_key_neardup_ok',
      grounded_on: passageIds.length ? 'passages' : 'book_pages', passages: passageIds, at,
      pro: { skills: x.pro.skills, concepts: x.pro.concepts, time_target_s: x.pro.time_target_s, traps: x.pro.traps } } }));
  const ins = keep.length ? await db.rpc('cur_bank_insert', { questions: keep }) : { inserted: 0, duplicates: 0, rejected: 0 };
  if (ins && ins.duplicates) rejected.duplicate = (rejected.duplicate || 0) + ins.duplicates;
  if (ins && ins.inserted) await bankProPut(db, rv.keep.map((x) => bankProRow(x.q, x.pro, x)));
  log('cur_gen', { topic: topic.id, lesson: target.lesson && target.lesson.key, generated: items.length, inserted: (ins && ins.inserted) || 0 });
  return { ok: true, inserted: (ins && ins.inserted) || 0, generated: items.length, rejected, ...(rv.error ? { error: 'review_' + rv.error } : {}) };
}

/* ------------------------------------------------------------------ the module the learning routes use */
function createCurriculum({ log }) {
  let readyMemo = { at: 0, v: null };
  /* is RUN_THIS_CURRICULUM_IN_SUPABASE.sql in? (cached a minute per isolate; a missing function = not yet) */
  async function ready(db) {
    if (readyMemo.v !== null && Date.now() - readyMemo.at < 60e3) return readyMemo.v;
    let v = false;
    try { const r = await db.rpc('cur_status', {}); v = !!(r && r.ready); } catch (e) { v = false; }
    readyMemo = { at: Date.now(), v };
    return v;
  }
  const citeMemo = new Map();                                              // topic_id → chapter-level citation (the map changes only with a new seed)
  async function citeForTopic(db, topicId) {
    if (!topicId) return null;
    if (citeMemo.has(topicId)) return citeMemo.get(topicId);
    const r = await db.rpc('cur_gen_targets', { topic_id: topicId, limit: 1 }).catch(() => null);
    const t = Array.isArray(r) && r[0];
    const cite = t ? curCite({ book_title: t.book_title, chapter_n: t.chapter_n, chapter_title: t.chapter_title, page_from: t.page_from, page_to: t.page_to }) : null;
    if (citeMemo.size > 500) citeMemo.clear();
    citeMemo.set(topicId, cite);
    return cite;
  }
  async function target(db, sel) {                                         // one chapter (and one lesson) by topic_id / chapter_key / lesson_key
    const r = await db.rpc('cur_gen_targets', { ...sel, limit: 1 }).catch(() => null);
    return Array.isArray(r) && r[0] ? r[0] : null;
  }
  async function targets(db, n, subjects) {
    const r = await db.rpc('cur_gen_targets', { limit: n, subjects: subjects || [] }).catch(() => null);
    return Array.isArray(r) ? r : [];
  }
  async function grounding(db, text, subjects) {
    const q = String(text || '').slice(0, 400);
    if (curNorm(q).length < 2) return { text: '', sources: [] };
    const found = await db.rpc('cur_search', { q, limit: 4, subjects: subjects || [] }).catch(() => null);
    return curGroundingText(found);
  }
  return { ready, citeForTopic, target, targets, grounding, log };
}
