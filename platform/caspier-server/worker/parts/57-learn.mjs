/* Real learning core: question bank (Gemini-written, verified, cached in Supabase), adaptive practice, timed exams scored on
   the server, the learner model and the study coach. Everything here is per signed-in user and behind the live access gate.
   - The correct answer of a question never reaches the browser before that question (or the whole exam) is submitted.
   - Users mostly read from the database: Gemini only writes NEW questions when a topic's pool runs low (on demand, a little
     traffic-driven top-up, and an optional scheduled top-up), inside a small daily budget that also counts against ai:all.
   - Scope: Iranian Konkur Tajrobi — biology, chemistry, physics, maths of grades 10–12 (one row per textbook chapter). */

const LEARN_SUBJECTS = Object.freeze({ biology: 'زیست‌شناسی', chemistry: 'شیمی', physics: 'فیزیک', math: 'ریاضی' });
const LEARN_DEFAULT_SUBJECT = 'کنکور تجربی';
/* [id, subject, grade, title]. Titles are unique across subjects (mastery is keyed by title in the app). */
const LEARN_TOPICS = Object.freeze([
  ['b10-1', 'biology', 10, 'دنیای زنده'], ['b10-2', 'biology', 10, 'گوارش و جذب مواد'], ['b10-3', 'biology', 10, 'تبادلات گازی'],
  ['b10-4', 'biology', 10, 'گردش مواد در بدن'], ['b10-5', 'biology', 10, 'تنظیم اسمزی و دفع مواد زائد'], ['b10-6', 'biology', 10, 'از یاخته تا گیاه'],
  ['b10-7', 'biology', 10, 'جذب و انتقال مواد در گیاهان'],
  ['b11-1', 'biology', 11, 'تنظیم عصبی'], ['b11-2', 'biology', 11, 'حواس'], ['b11-3', 'biology', 11, 'دستگاه حرکتی'], ['b11-4', 'biology', 11, 'تنظیم شیمیایی'],
  ['b11-5', 'biology', 11, 'ایمنی'], ['b11-6', 'biology', 11, 'تقسیم یاخته'], ['b11-7', 'biology', 11, 'تولیدمثل'], ['b11-8', 'biology', 11, 'تولیدمثل نهان‌دانگان'],
  ['b11-9', 'biology', 11, 'پاسخ گیاهان به محرک‌ها'],
  ['b12-1', 'biology', 12, 'مولکول‌های اطلاعاتی'], ['b12-2', 'biology', 12, 'جریان اطلاعات در یاخته'], ['b12-3', 'biology', 12, 'انتقال اطلاعات در نسل‌ها'],
  ['b12-4', 'biology', 12, 'تغییر در اطلاعات وراثتی'], ['b12-5', 'biology', 12, 'از ماده به انرژی'], ['b12-6', 'biology', 12, 'از انرژی به ماده'],
  ['b12-7', 'biology', 12, 'فناوری‌های نوین زیستی'], ['b12-8', 'biology', 12, 'رفتارهای جانوران'],
  ['c10-1', 'chemistry', 10, 'کیهان زادگاه الفبای هستی'], ['c10-2', 'chemistry', 10, 'ردپای گازها در زندگی'], ['c10-3', 'chemistry', 10, 'آب، آهنگ زندگی'],
  ['c11-1', 'chemistry', 11, 'قدر هدایای زمینی را بدانیم'], ['c11-2', 'chemistry', 11, 'در پی غذای سالم'], ['c11-3', 'chemistry', 11, 'پوشاک، نیازی پایان‌ناپذیر'],
  ['c12-1', 'chemistry', 12, 'مولکول‌ها در خدمت تندرستی'], ['c12-2', 'chemistry', 12, 'آسایش و رفاه در سایه‌ی شیمی'],
  ['c12-3', 'chemistry', 12, 'شیمی جلوه‌ای از هنر، زیبایی و ماندگاری'], ['c12-4', 'chemistry', 12, 'شیمی، راهی به سوی آینده‌ای روشن‌تر'],
  ['p10-1', 'physics', 10, 'فیزیک و اندازه‌گیری'], ['p10-2', 'physics', 10, 'ویژگی‌های فیزیکی مواد'], ['p10-3', 'physics', 10, 'کار، انرژی و توان'],
  ['p10-4', 'physics', 10, 'دما و گرما'],
  ['p11-1', 'physics', 11, 'الکتریسیته‌ی ساکن'], ['p11-2', 'physics', 11, 'جریان الکتریکی و مدارهای جریان مستقیم'], ['p11-3', 'physics', 11, 'مغناطیس و القای الکترومغناطیسی'],
  ['p12-1', 'physics', 12, 'حرکت بر خط راست'], ['p12-2', 'physics', 12, 'دینامیک'], ['p12-3', 'physics', 12, 'نوسان و موج'], ['p12-4', 'physics', 12, 'فیزیک اتمی و هسته‌ای'],
  ['m10-1', 'math', 10, 'ریاضی ۱: مجموعه، الگو و دنباله'], ['m10-2', 'math', 10, 'ریاضی ۱: مثلثات'], ['m10-3', 'math', 10, 'ریاضی ۱: توان‌های گویا و عبارت‌های جبری'],
  ['m10-4', 'math', 10, 'ریاضی ۱: معادله‌ها و نامعادله‌ها'], ['m10-5', 'math', 10, 'ریاضی ۱: تابع'], ['m10-6', 'math', 10, 'ریاضی ۱: شمارش بدون شمردن'],
  ['m10-7', 'math', 10, 'ریاضی ۱: آمار و احتمال'],
  ['m11-1', 'math', 11, 'ریاضی ۲: هندسه‌ی تحلیلی و جبر'], ['m11-2', 'math', 11, 'ریاضی ۲: هندسه'], ['m11-3', 'math', 11, 'ریاضی ۲: تابع'],
  ['m11-4', 'math', 11, 'ریاضی ۲: مثلثات'], ['m11-5', 'math', 11, 'ریاضی ۲: توابع نمایی و لگاریتمی'], ['m11-6', 'math', 11, 'ریاضی ۲: حد و پیوستگی'],
  ['m11-7', 'math', 11, 'ریاضی ۲: آمار و احتمال'],
  ['m12-1', 'math', 12, 'ریاضی ۳: تابع'], ['m12-2', 'math', 12, 'ریاضی ۳: مثلثات'], ['m12-3', 'math', 12, 'ریاضی ۳: حدهای نامتناهی و حد در بی‌نهایت'],
  ['m12-4', 'math', 12, 'ریاضی ۳: مشتق'], ['m12-5', 'math', 12, 'ریاضی ۳: کاربرد مشتق'], ['m12-6', 'math', 12, 'ریاضی ۳: هندسه'], ['m12-7', 'math', 12, 'ریاضی ۳: احتمال'],
].map(([id, subject, grade, title]) => Object.freeze({ id, subject, grade, title })));
const LEARN_TOPIC_BY_ID = new Map(LEARN_TOPICS.map((t) => [t.id, t]));
const LEARN_TOPIC_BY_TITLE = new Map(LEARN_TOPICS.map((t) => [t.title, t]));
const LEARN_LETTERS = Object.freeze(['الف', 'ب', 'ج', 'د']);
const LEARN_KINDS = Object.freeze(['conceptual', 'careless', 'calculation', 'trap']);
const LEARN_DIFFS = Object.freeze(['easy', 'medium', 'hard']);

/* subject words the student may type as an exam goal → subject keys in scope (anything else = all four) */
function learnSubjectScope(subject) {
  const s = String(subject || '');
  if (LEARN_SUBJECTS[s]) return [s];
  const hit = [[/زیست/, 'biology'], [/شیمی/, 'chemistry'], [/فیزیک/, 'physics'], [/ریاضی|حسابان|هندسه/, 'math']].filter(([re]) => re.test(s)).map(([, k]) => k);
  return hit.length ? hit : Object.keys(LEARN_SUBJECTS);
}
const learnTopicsOf = (subjects) => LEARN_TOPICS.filter((t) => subjects.includes(t.subject));

/* ------------------------------------------------------------------ text helpers */
const learnFa = (v) => (v === null || v === undefined || v !== v ? '—' : String(v).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]));
/* duplicate detection: Arabic/Persian letter forms, digits, spaces, ZWNJ, punctuation and case do not make a question new */
function learnNorm(s) {
  return String(s == null ? '' : s).normalize('NFC').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[ۀة]/g, 'ه').replace(/[أإآ]/g, 'ا')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .toLowerCase().replace(/[\s\u200c\u200d\u200e\u200f.,،؛;:!?؟«»"'`()[\]{}\-–—_…]+/g, '');
}
const learnStemHash = (stem) => sha256Hex(learnNorm(stem));
const learnClean = (s, max) => cleanText(String(s == null ? '' : s).replace(/[\r\n]+/g, ' '), max);

/* ------------------------------------------------------------------ question validation (strict) */
/* raw = one item of Gemini's JSON (or a seed row). Returns {ok, q} with the database shape, or {ok:false, reason}. */
function learnValidate(raw, topic) {
  if (!raw || typeof raw !== 'object' || !topic) return { ok: false, reason: 'shape' };
  const stem = learnClean(raw.stem, 1000);
  if (stem.length < 12 || stem.length > 600) return { ok: false, reason: 'stem_length' };
  if (!/[\u0600-\u06ff]/.test(stem)) return { ok: false, reason: 'not_persian' };
  if (!Array.isArray(raw.options) || raw.options.length !== 4) return { ok: false, reason: 'options_count' };
  const options = raw.options.map((o) => learnClean(typeof o === 'string' ? o : '', 400).replace(/^\s*(?:[1-4۱-۴]|الف|ب|ج|د)\s*[).\-:]\s+/, ''));
  if (options.some((o) => !o || o.length > 220)) return { ok: false, reason: 'option_empty_or_long' };
  if (new Set(options.map(learnNorm)).size !== 4) return { ok: false, reason: 'options_not_distinct' };
  if (options.some((o) => learnNorm(o) === learnNorm(stem))) return { ok: false, reason: 'option_equals_stem' };
  const ci = raw.correct_index;
  if (!Number.isInteger(ci) || ci < 0 || ci > 3) return { ok: false, reason: 'correct_index' };
  const explanation = learnClean(raw.explanation, 2000);
  if (explanation.length < 20 || explanation.length > 1200) return { ok: false, reason: 'explanation' };
  const why = learnClean(raw.why_tempting, 800).slice(0, 600);
  const difficulty = LEARN_DIFFS.includes(raw.difficulty) ? raw.difficulty : 'medium';
  const concept = learnClean(raw.concept, 200).slice(0, 60) || topic.title.slice(0, 60);
  const kind = LEARN_KINDS.includes(raw.mistake_kind) ? raw.mistake_kind : 'conceptual';
  return { ok: true, q: { subject: topic.subject, topic_id: topic.id, topic: topic.title, concept: concept.length >= 2 ? concept : topic.title.slice(0, 60),
    difficulty, stem, options, correct_index: ci, explanation, why_tempting: why, mistake_kind: kind } };
}

/* ------------------------------------------------------------------ Gemini (JSON mode) */
const LEARN_GEN_SCHEMA = {
  type: 'OBJECT', required: ['questions'],
  properties: { questions: { type: 'ARRAY', items: { type: 'OBJECT',
    required: ['concept', 'difficulty', 'stem', 'options', 'correct_index', 'explanation', 'why_tempting', 'mistake_kind'],
    properties: {
      concept: { type: 'STRING' }, difficulty: { type: 'STRING', enum: LEARN_DIFFS.slice() }, stem: { type: 'STRING' },
      options: { type: 'ARRAY', items: { type: 'STRING' }, minItems: 4, maxItems: 4 }, correct_index: { type: 'INTEGER' },
      explanation: { type: 'STRING' }, why_tempting: { type: 'STRING' }, mistake_kind: { type: 'STRING', enum: LEARN_KINDS.slice() },
      ...BANK_GEN_PROPS,                                              /* steps, traps, skills, concepts, time target (parts/57-bank-pro.mjs) */
    } } } },
};
LEARN_GEN_SCHEMA.properties.questions.items.required.push('steps', 'traps', 'skills', 'time_target_s');
const LEARN_VERIFY_SCHEMA = {
  type: 'OBJECT', required: ['answers'],
  properties: { answers: { type: 'ARRAY', items: { type: 'OBJECT', required: ['n', 'index', 'sure'],
    properties: { n: { type: 'INTEGER' }, index: { type: 'INTEGER' }, sure: { type: 'BOOLEAN' } } } } },
};
const LEARN_GEN_SYS = 'تو طراح باتجربه‌ی سؤال‌های چهارگزینه‌ای کنکور سراسری رشته‌ی تجربی ایران هستی و دقیقاً مطابق کتاب‌های درسی جدید پایه‌ی دهم، یازدهم و دوازدهم کار می‌کنی. '
  + 'سؤال‌ها فارسی معیار، علمی و بی‌ابهام باشند؛ فقط یک گزینه کاملاً درست باشد و سه گزینه‌ی دیگر قطعاً نادرست ولی فریبنده. گزینه‌ها شماره یا حرف نداشته باشند. '
  + 'از گزینه‌هایی مثل «همه‌ی موارد» یا «هیچ‌کدام» پرهیز کن. فرمول‌ها را با متن ساده بنویس (مثلاً x^2، H2O). در explanation دلیل درستی گزینه‌ی درست را کوتاه و دقیق بگو. '
  + 'در why_tempting بگو چرا گزینه‌ی غلطِ جذاب دانش‌آموز را فریب می‌دهد. concept نام کوتاه مفهوم دقیقِ سؤال است. اگر از درستی محتوایی مطمئن نیستی، آن سؤال را ننویس.' + BANK_GEN_SYS;
const LEARN_VERIFY_SYS = 'تو یک داور دقیق سؤال‌های کنکور تجربی هستی. هر سؤال را خودت حل کن و شماره‌ی گزینه‌ی درست (۰ تا ۳، از اول فهرست) را بده. '
  + 'اگر سؤال مبهم است یا بیش از یک گزینه درست است یا هیچ گزینه‌ای درست نیست، sure را false بگذار.';

/* thinkingBudget: 0 for verification (a blind solve with a JSON answer), a small budget for writing questions — thinking
   tokens come out of maxOutputTokens, so the caps below leave room for both */
async function geminiJson({ env, fetchImpl, model, system, prompt, schema, maxTokens = 4096, temperature = 0.6, thinkingBudget = 0, signal }) {
  const body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, maxOutputTokens: maxTokens, temperature, thinkingConfig: { thinkingBudget } } };
  let r;
  try { r = await geminiFetch(env, fetchImpl, geminiUrl(env, model), { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey(env) }, body: JSON.stringify(body) }); }
  catch (e) { return { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'network' }; }
  if (!r.ok) return { ok: false, error: await geminiError(r) };
  const raw = geminiText(await r.json().catch(() => null));
  if (!raw) return { ok: false, error: 'empty' };
  try { return { ok: true, data: JSON.parse(raw) }; } catch (e) { return { ok: false, error: 'bad_json' }; }
}

const learnCfg = (env) => ({
  poolMin: int(env.LEARN_POOL_MIN, 12, 0, 500),           // below this a topic is refilled on demand
  poolTarget: int(env.LEARN_POOL_TARGET, 80, 1, 2000),    // the scheduled / traffic top-up fills topics up to this
  batch: int(env.LEARN_GEN_BATCH, 6, 1, 10),              // questions asked per write call
  genDaily: int(env.LEARN_GEN_DAILY, 120, 0, 2000),       // batches per day; each = 1 write call (main model) + 1 blind solve + 1 review (cheap model): ~120 + 240 calls, inside the free daily quotas
  genRpm: int(env.LEARN_GEN_RPM, 3, 1, 60),               // generation calls per minute (all users together)
  genModel: env.LEARN_GEN_MODEL || geminiModel(env),
  verifyModel: env.LEARN_VERIFY_MODEL || 'gemini-flash-lite-latest',
  topupEvery: int(env.LEARN_TOPUP_EVERY, 40, 0, 100000),  // ~1 in N learning requests also tops up one topic in the background (0 = off)
});

/* one generation batch for one topic: write → validate → verify with a second model → dedupe → insert. Returns a report. */
async function learnGenerateBatch({ env, db, fetchImpl, log, topic, n, avoidConcepts }) {
  const c = learnCfg(env), t0 = Date.now();
  if (!geminiKey(env)) return { ok: false, error: 'ai_disabled', inserted: 0 };
  const mix = n >= 3 ? 'ترکیب سختی: حدود یک‌سوم آسان، یک‌سوم متوسط، یک‌سوم سخت.' : 'سختی را متنوع انتخاب کن.';
  const grade = { 10: 'دهم', 11: 'یازدهم', 12: 'دوازدهم' }[topic.grade];
  const prompt = 'درس ' + LEARN_SUBJECTS[topic.subject] + ' پایه‌ی ' + grade + '، فصل «' + topic.title.replace(/^ریاضی [۱۲۳]: /, '') + '». '
    + n + ' سؤال چهارگزینه‌ای تازه در سطح کنکور سراسری تجربی بنویس. ' + mix
    + (avoidConcepts && avoidConcepts.length ? ' این مفهوم‌ها قبلاً سؤال دارند؛ تا جای ممکن سراغ مفهوم‌های دیگرِ همین فصل برو: ' + avoidConcepts.slice(0, 15).join('، ') + '.' : '')
    + ' خروجی فقط JSON مطابق طرح.';
  const t = timeout(28000);
  let gen;
  try { gen = await geminiJson({ env, fetchImpl, model: c.genModel, system: LEARN_GEN_SYS, prompt, schema: LEARN_GEN_SCHEMA, maxTokens: 8192, temperature: 0.7, thinkingBudget: 512, signal: t.signal }); }
  finally { t.done(); }
  if (!gen.ok) { log('learn_gen_failed', { topic: topic.id, error: gen.error }); return { ok: false, error: gen.error, inserted: 0 }; }
  const items = Array.isArray(gen.data && gen.data.questions) ? gen.data.questions.slice(0, 10) : [];
  /* quality gate: shape, Persian lint, key consistency, duplicates + near-duplicates of this chapter (parts/57-bank-pro.mjs) */
  const prep = await bankPrepare({ items, topic, db });
  const valid = prep.valid.map((x) => x.q), rejected = prep.rejected;
  if (!valid.length) return { ok: true, inserted: 0, generated: items.length, rejected };
  /* second, cheap pass: another model solves every question blind; any disagreement (or "not sure") throws the question away */
  const vprompt = valid.map((q, i) => 'سؤال ' + i + ': ' + q.stem + '\n' + q.options.map((o, k) => k + ') ' + o).join('\n')).join('\n\n')
    + '\n\nبرای هر سؤال n (شماره‌ی سؤال)، index (۰ تا ۳) و sure بده. خروجی فقط JSON.';
  const vt = timeout(25000);
  let ver;
  try {
    ver = await geminiJson({ env, fetchImpl, model: c.verifyModel, system: LEARN_VERIFY_SYS, prompt: vprompt, schema: LEARN_VERIFY_SCHEMA, maxTokens: 1536, temperature: 0, thinkingBudget: 0, signal: vt.signal });
    if (!ver.ok && /^provider_404$/.test(ver.error) && c.verifyModel !== c.genModel) {        // the cheap model name is not available: check with the main model instead
      ver = await geminiJson({ env, fetchImpl, model: c.genModel, system: LEARN_VERIFY_SYS, prompt: vprompt, schema: LEARN_VERIFY_SCHEMA, maxTokens: 1536, temperature: 0, thinkingBudget: 0, signal: vt.signal });
    }
  } finally { vt.done(); }
  if (!ver.ok) { log('learn_verify_failed', { topic: topic.id, error: ver.error }); return { ok: false, error: ver.error, inserted: 0, generated: items.length }; }
  const answers = new Map((Array.isArray(ver.data && ver.data.answers) ? ver.data.answers : []).map((a) => [a && a.n, a]));
  const judged = prep.valid.map((x, i) => { const a = answers.get(i); return { x, i, ok: !!(a && a.sure === true && a.index === x.q.correct_index) }; });
  /* the cheap judge (no thinking) is wrong now and then: a rejected question gets ONE second opinion from the strong model with room to think.
     It is rescued only when that solve agrees with the key and is sure; the strict reviewer below still has the last word on everything. */
  const doubted = judged.filter((j) => !j.ok);
  let rescuedByJudge = 0;
  if (doubted.length && c.genModel && String(env.LEARN_REVIEW_RECHECK || '').toLowerCase() !== 'off' && Date.now() - t0 < 40000) {
    const sp = doubted.map((j, k) => 'سؤال ' + k + ': ' + j.x.q.stem + '\n' + j.x.q.options.map((o, m) => m + ') ' + o).join('\n')).join('\n\n') + '\n\nبرای هر سؤال n (شماره‌ی سؤال)، index (۰ تا ۳) و sure بده. خروجی فقط JSON.';
    const st = timeout(25000);
    try {
      const v2 = await geminiJson({ env, fetchImpl, model: c.genModel, system: LEARN_VERIFY_SYS, prompt: sp, schema: LEARN_VERIFY_SCHEMA, maxTokens: 2048, temperature: 0, thinkingBudget: 1024, signal: st.signal });
      if (v2.ok) {
        const a2 = new Map((Array.isArray(v2.data && v2.data.answers) ? v2.data.answers : []).map((a) => [a && a.n, a]));
        doubted.forEach((j, k) => { const a = a2.get(k); if (a && a.sure === true && a.index === j.x.q.correct_index) { j.ok = true; rescuedByJudge++; } });
      }
    } catch (e) { /* the first verdict stands */ } finally { st.done(); }
  }
  const agreed = judged.filter((j) => { if (!j.ok) rejected.verify = (rejected.verify || 0) + 1; return j.ok; }).map((j) => j.x);
  /* third pass: an independent solve that also sees the key and the steps — key, steps, single answer and language must all hold */
  const rv = await bankReview({ env, fetchImpl, log, items: agreed, t0 });
  bankMerge(rejected, rv.rejected);
  const keep = rv.keep.map((x) => ({ ...bankCompose(x.q, x.pro), source: 'gemini', model: c.genModel }));
  const ins = keep.length ? await db.rpc('learn_bank_insert', { questions: keep }) : { inserted: 0, duplicates: 0, rejected: 0 };
  if (ins && ins.duplicates) rejected.duplicate = (rejected.duplicate || 0) + ins.duplicates;
  if (ins && ins.inserted) await bankProPut(db, rv.keep.map((x) => bankProRow(x.q, x.pro, x)));
  log('learn_gen', { topic: topic.id, generated: items.length, inserted: (ins && ins.inserted) || 0 });
  const rescued = rescuedByJudge + (rv.rescued || 0);
  if (rescued) log('learn_gen_rescued', { topic: topic.id, by_judge: rescuedByJudge, by_review: rv.rescued || 0 });
  return { ok: true, inserted: (ins && ins.inserted) || 0, generated: items.length, rejected, rescued, ...(rv.error ? { error: 'review_' + rv.error } : {}) };
}

/* ------------------------------------------------------------------ learner model (pure; same rules the app's demo used) */
const LEARN_CONF = { 'خیلی مطمئن': 'sure', 'نسبتاً مطمئن': 'think', 'نامطمئن بودم': 'think', 'حدس زدم': 'guess', sure: 'sure', think: 'think', guess: 'guess' };
const LEARN_BOX_MS = [10 * 60e3, 24 * 3600e3, 3 * 24 * 3600e3, 7 * 24 * 3600e3, 14 * 24 * 3600e3, 30 * 24 * 3600e3];
const LEARN_KIND_FA = { conceptual: 'اشتباه مفهومی', careless: 'بی‌دقتی', timing: 'کمبود وقت', calculation: 'اشتباه محاسباتی', trap: 'گزینه‌ی فریبنده' };
const learnObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const learnNum = (v, lo, hi, d) => { const x = typeof v === 'number' ? v : Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const learnTehran = (now) => new Date(now + 210 * 60000);                                   // Iran: UTC+03:30, no DST
const learnDayIso = (now) => learnTehran(now).toISOString().slice(0, 10);                     // streak day, 2026-12-02
const learnDayKey = (now) => { const d = learnTehran(now); return d.getUTCFullYear() + '-' + (d.getUTCMonth() + 1) + '-' + d.getUTCDate(); };   // the app's LearningEngine.dayKey

/* analytics + ability (Elo) kept inside the learner state, so the bot and the platform both feed them (pure, sanitised) */
/* the rating of a question before it has its own calibration */
const LEARN_ELO_DIFF = Object.freeze({ easy: 1350, medium: 1500, hard: 1650 });
function learnStatsOf(raw) {
  const r = learnObj(raw) ? raw : {}, row = (a, n) => { const x = Array.isArray(a) ? a : [], out = []; for (let i = 0; i < n; i++) out.push(Math.round(learnNum(x[i], 0, 1e9, 0))); return out; };
  const d = {}; if (learnObj(r.d)) Object.keys(r.d).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort().slice(-70).forEach((k) => { d[k] = row(r.d[k], 4); });
  const h = []; for (let i = 0; i < 24; i++) h.push(row(Array.isArray(r.h) ? r.h[i] : null, 2));
  const s = {}; if (learnObj(r.s)) Object.keys(r.s).filter((k) => /^[a-z]{2,20}$/.test(k)).slice(0, 16).forEach((k) => { s[k] = row(r.s[k], 4); });
  const e = learnObj(r.e) ? r.e : {};
  return { d, h, s, e: { careless: learnNum(e.careless, 0, 1e7, 0) | 0, gap: learnNum(e.gap, 0, 1e7, 0) | 0, blank: learnNum(e.blank, 0, 1e7, 0) | 0 } };
}
function learnAbilityOf(raw) {
  const r = learnObj(raw) ? raw : {}, pair = (a) => [Array.isArray(a) && a[0] !== null && a[0] !== '' ? Math.round(learnNum(a[0], 600, 2400, 1500)) : 1500, learnNum(Array.isArray(a) ? a[1] : null, 0, 1e6, 0) | 0];
  const t = {}; if (learnObj(r.t)) Object.keys(r.t).slice(0, 250).forEach((k) => { if (k && k.length <= 80) t[k] = pair(r.t[k]); });
  return { all: pair(r.all), t };
}
function learnState(raw) {
  const r = learnObj(raw) ? raw : {};
  const calib = {};
  ['sure', 'think', 'guess'].forEach((k) => { const v = learnObj(r.calib) && learnObj(r.calib[k]) ? r.calib[k] : {}; const total = learnNum(v.total, 0, 1e7, 0) | 0; calib[k] = { total, correct: Math.min(total, learnNum(v.correct, 0, 1e7, 0) | 0) }; });
  const attempts = learnNum(r.attempts, 0, 1e7, 0) | 0;
  return {
    name: typeof r.name === 'string' ? r.name.slice(0, 40) : '',
    subject: typeof r.subject === 'string' && r.subject ? r.subject.slice(0, 40) : LEARN_DEFAULT_SUBJECT,
    examDateISO: typeof r.examDateISO === 'string' && !isNaN(Date.parse(r.examDateISO)) ? r.examDateISO : null,
    streak: { current: learnNum(r.streak && r.streak.current, 0, 1e4, 0) | 0, best: learnNum(r.streak && r.streak.best, 0, 1e4, 0) | 0 },
    studySec: learnNum(r.studySec, 0, 1e9, 0) | 0, studyMinutes: learnNum(r.studyMinutes, 0, 1e7, 0) | 0,
    attempts, correct: Math.min(attempts, learnNum(r.correct, 0, 1e7, 0) | 0),
    mastery: learnObj(r.mastery) ? r.mastery : {}, trend: Array.isArray(r.trend) ? r.trend.slice(-14) : [],
    misses: learnObj(r.misses) ? r.misses : {}, calib, lastDay: typeof r.lastDay === 'string' ? r.lastDay : null,
    history: learnObj(r.history) ? r.history : {}, activity: learnObj(r.activity) ? r.activity : {},
    provenance: { seeded: false, seedAttempts: 0, liveAttempts: learnNum(r.provenance && r.provenance.liveAttempts, 0, 1e7, attempts) | 0,
      since: r.provenance && typeof r.provenance.since === 'string' ? r.provenance.since : null },
    exams: { count: learnNum(r.exams && r.exams.count, 0, 1e6, 0) | 0, lastPct: r.exams && Number.isFinite(r.exams.lastPct) ? r.exams.lastPct : null },
    adaptive: null,
    /* grade / stream / goal («پروندهٔ من», parts/58-profile.mjs): whitelisted keys only, normalised again by lmProfile where it is read */
    personal: learnObj(r.personal) ? ((j) => (j.length <= 12000 ? JSON.parse(j) : null))(JSON.stringify(r.personal, ['grade', 'stream', 'target', 'examDateISO', 'examDateAuto', 'prefs', 'style', 'pace', 'onboardedAt', 'skippedAt', 'nudgedAt', 'memo', 'id', 'kind', 'text', 'source', 'at'])) : null,
    stats: learnStatsOf(r.stats), ability: learnAbilityOf(r.ability),
    ui: learnObj(r.ui) ? r.ui : {},                                                          // graphics memory (parts/63-ui.mjs), validated where it is written
  };
}
/* Elo / one-parameter IRT: the student's ability per chapter (and overall) against the question's rating */
function learnElo(S, q, correct, now) {
  const b = Number.isFinite(q.rating) ? q.rating : LEARN_ELO_DIFF[q.difficulty] || 1500;
  const t = S.ability.t[q.topic] ? S.ability.t[q.topic].slice() : [S.ability.all[0], 0], all = S.ability.all;
  const exp = (r) => 1 / (1 + Math.pow(10, (b - r) / 400)), k = (n) => Math.max(24, Math.round(96 / Math.sqrt(1 + n / 3)));
  const p = exp(t[0]), pa = exp(all[0]), y = correct ? 1 : 0;
  t[0] = Math.round(Math.min(2400, Math.max(600, t[0] + k(t[1]) * (y - p)))); t[1] = Math.min(1e6, t[1] + 1);
  all[0] = Math.round(Math.min(2400, Math.max(600, all[0] + k(all[1]) * (y - pa)))); all[1] = Math.min(1e6, all[1] + 1);
  delete S.ability.t[q.topic]; S.ability.t[q.topic] = t;
  const keys = Object.keys(S.ability.t); if (keys.length > 250) keys.slice(0, keys.length - 250).forEach((x) => { delete S.ability.t[x]; });
  return { p, b, theta: t[0], at: now };
}
/* one answer into the analytics counters: day (Tehran), hour of day, subject, speed, and why a wrong answer was wrong */
function learnStatsAdd(S, q, o) {
  const st = S.stats, now = o.now, picked = o.picked !== null && o.picked !== undefined;
  if (!picked) { st.e.blank++; return null; }
  const day = learnDayIso(now), hour = learnTehran(now).getUTCHours(), ok = o.correct ? 1 : 0;
  let sec = Number(o.qSec) > 0 ? Number(o.qSec) : Number(o.elapsedMs) > 0 ? Number(o.elapsedMs) / 1000 : 0;
  sec = sec >= 1 && sec <= 1800 ? Math.round(sec) : 0;
  const d = st.d[day] || (st.d[day] = [0, 0, 0, 0]); d[0]++; d[1] += ok; if (sec) { d[2] += sec; d[3]++; }
  const dk = Object.keys(st.d).sort(); if (dk.length > 70) dk.slice(0, dk.length - 70).forEach((k) => { delete st.d[k]; });
  st.h[hour][0]++; st.h[hour][1] += ok;
  const t = LEARN_TOPIC_BY_TITLE.get(q.topic), subj = /^[a-z]{2,20}$/.test(String(q.subject || '')) ? q.subject : t ? t.subject : null;
  if (subj) { const s = st.s[subj] || (st.s[subj] = [0, 0, 0, 0]); s[0]++; s[1] += ok; if (sec) { s[2] += sec; s[3]++; } }
  if (ok) return null;
  const h = o.prior, acc = h && h.attempts >= 2 ? h.correct / h.attempts : null;
  const careless = (acc !== null && acc >= 0.7) || (o.conf === 'sure' && (q.mistake_kind === 'careless' || q.mistake_kind === 'calculation'));
  if (careless) st.e.careless++; else st.e.gap++;
  return careless ? 'careless' : 'gap';
}
function learnSchedule(h, correct, conf, now) {
  h = learnObj(h) ? { ...h } : { attempts: 0, correct: 0, box: 0, recent: [] };
  h.attempts = (h.attempts | 0) + 1; if (correct) h.correct = (h.correct | 0) + 1;
  if (correct && conf !== 'guess') h.box = Math.min(LEARN_BOX_MS.length - 1, (h.box | 0) + 1);
  else if (!correct) h.box = 0;
  h.lastAt = now; h.dueAt = now + LEARN_BOX_MS[h.box | 0];
  h.recent = (Array.isArray(h.recent) ? h.recent : []).concat([!!correct]).slice(-5);
  return h;
}
function learnDiagnose(q, correct, conf, h, missCount) {
  const priorAcc = h && h.attempts ? h.correct / h.attempts : null, ev = [];
  let cat;
  if (correct) { cat = conf === 'guess' ? 'lucky_or_fragile' : 'solid'; ev.push(conf === 'guess' ? 'درست ولی با حدس' : 'درست با اطمینان ' + (conf === 'sure' ? 'بالا' : 'متوسط')); }
  else if (q.mistake_kind === 'careless' && priorAcc !== null && priorAcc >= 0.7) { cat = 'careless'; ev.push('سابقه‌ی خوب روی همین مفهوم (' + learnFa(Math.round(priorAcc * 100)) + '٪)'); }
  else if (conf === 'sure') { cat = 'misconception'; ev.push('اشتباه با اطمینان بالا = باور نادرست'); }
  else if (conf === 'guess') { cat = 'knowledge_gap'; ev.push('حدس زدی و غلط شد = هنوز مطلب را نداری'); }
  else { cat = q.mistake_kind === 'careless' ? 'careless' : 'partial_understanding'; ev.push('اطمینان متوسط'); }
  if (!correct && missCount >= 2) ev.push('این مفهوم ' + learnFa(missCount) + ' بار غلط شده — الگوی تکراری');
  const LABEL = { solid: 'تسلط پایدار', lucky_or_fragile: 'درست ولی شکننده', careless: 'بی‌دقتی', misconception: 'بدفهمی مفهومی', knowledge_gap: 'شکاف دانشی', partial_understanding: 'فهم نیمه‌کاره' };
  let next;
  if (correct && cat === 'solid') next = { kind: 'advance', concept: q.concept, topic: q.topic };
  else if (correct || cat === 'careless') next = { kind: 'reassess', concept: q.concept, topic: q.topic };
  else next = { kind: 'micro_practice', concept: q.concept, topic: q.topic, count: missCount >= 2 ? 3 : 2 };
  const nextFa = next.kind === 'advance' ? 'برو سراغ مفهوم بعدی؛ این یکی برای مرور فاصله‌دار زمان‌بندی شد.'
    : next.kind === 'reassess' ? 'یک سؤال دیگر از «' + q.concept + '» تا مطمئن شویم تصادفی نبود.'
      : learnFa(next.count) + ' سؤال کوتاه هدفمند روی «' + q.concept + '»، بعد دوباره سنجش.';
  return { category: cat, recurring: !correct && missCount >= 2, evidence: ev, next, labelFa: LABEL[cat], nextFa };
}
const learnAcc = (S) => (S.attempts ? Math.round(S.correct / S.attempts * 100) : null);
const learnWeak = (S) => Object.entries(S.mastery).filter((e) => typeof e[1] === 'number').sort((a, b) => a[1] - b[1]);
const learnRecurring = (S) => Object.values(S.misses).filter((m) => m && !m.resolved && m.miss >= 3).length;

/* one graded answer → new learner state (mutates S). mode: practice | exam. */
function learnApply(S, q, o) {
  const now = o.now || Date.now(), correct = !!o.correct, conf = o.conf || 'think', practice = o.mode !== 'exam';
  S.attempts++; if (correct) S.correct++;
  S.provenance.liveAttempts++; if (!S.provenance.since) S.provenance.since = new Date(now).toISOString();
  S.studySec += practice ? Math.round(Math.min(300, Math.max(3, (+o.elapsedMs || 0) / 1000)) + 20) : Math.max(0, Math.round(+o.studySec || 0));
  S.studyMinutes = Math.max(1, Math.round(S.studySec / 60));
  const dk = learnDayKey(now); S.activity[dk] = (S.activity[dk] | 0) + 1;
  const ak = Object.keys(S.activity); if (ak.length > 120) ak.slice(0, ak.length - 120).forEach((k) => { delete S.activity[k]; });
  if (practice && S.calib[conf]) { S.calib[conf].total++; if (correct) S.calib[conf].correct++; }
  const cur = typeof S.mastery[q.topic] === 'number' ? S.mastery[q.topic] : 50;
  S.mastery[q.topic] = Math.max(5, Math.min(99, cur + (practice ? (correct ? 3 : -4) : (correct ? 2 : -3))));
  /* streak + trend (Tehran calendar day) */
  const day = learnDayIso(now), fresh = S.lastDay !== day;
  if (fresh) { S.streak.current = S.lastDay === learnDayIso(now - 864e5) ? S.streak.current + 1 : 1; S.streak.best = Math.max(S.streak.best, S.streak.current); S.lastDay = day; }
  const a = learnAcc(S);
  if (a !== null) { if (fresh || !S.trend.length) S.trend.push(a); else S.trend[S.trend.length - 1] = a; if (S.trend.length > 14) S.trend.shift(); }
  /* mistakes, per concept */
  const prior = S.history[q.concept] ? { ...S.history[q.concept] } : null;
  const cause = learnStatsAdd(S, q, { ...o, now, correct, prior });
  const elo = o.picked !== null && o.picked !== undefined ? learnElo(S, q, correct, now) : null;
  let m = S.misses[q.concept];
  if (!correct && (o.picked !== null && o.picked !== undefined)) {
    m = m || (S.misses[q.concept] = { miss: 0, lastWrongDay: 0, kinds: {}, sampleId: q.id, topic: q.topic });
    m.miss++; m.lastWrongDay = 0; m.resolved = false; m.trendDown = false; m.lastAt = now;
    m.kinds[q.mistake_kind] = (m.kinds[q.mistake_kind] | 0) + 1; m.sampleId = q.id;
  } else if (correct && m && m.miss > 0) { m.trendDown = true; if (m.miss <= 1) m.resolved = true; }
  const mk = Object.keys(S.misses); if (mk.length > 300) mk.sort((x, y) => (S.misses[x].lastAt || 0) - (S.misses[y].lastAt || 0)).slice(0, mk.length - 300).forEach((k) => { delete S.misses[k]; });
  S.history[q.concept] = { ...learnSchedule(S.history[q.concept], correct, conf, now), topic: q.topic };
  const hk = Object.keys(S.history); if (hk.length > 400) hk.sort((x, y) => (S.history[x].lastAt || 0) - (S.history[y].lastAt || 0)).slice(0, hk.length - 400).forEach((k) => { delete S.history[k]; });
  return { prior, missCount: correct ? 0 : (S.misses[q.concept] ? S.misses[q.concept].miss : 0), cause, elo };
}

function learnInsightLine(S) {
  const c = S.calib.sure, sureAcc = c.total ? Math.round(c.correct / c.total * 100) : null, overall = learnAcc(S);
  if (sureAcc !== null && overall !== null && overall - sureAcc >= 6) return 'وقتی گزینه‌ی «مطمئن بودم» رو می‌زنی، دقتت ' + learnFa(overall - sureAcc) + ' واحد از میانگین کلی پایین‌تره — بیش‌اعتمادی، نه کم‌دانشی.';
  const w = learnWeak(S)[0];
  if (!w) return 'با چند سؤال شروع کن تا بینش‌ها از پاسخ‌های خودت ساخته شوند.';
  return 'ضعیف‌ترین حلقه‌ی فعلی «' + w[0] + '» است؛ با دو جلسه‌ی کوتاه هدفمند بیشترین جهش را همین‌جا می‌گیری.';
}
function learnHomeView(S) {
  const w = learnWeak(S), weakest = w[0], empty = !weakest;
  return { name: S.name || null, subject: S.subject, examDateISO: S.examDateISO, streak: { current: S.streak.current, best: S.streak.best },
    stats: { studyMinutes: S.studyMinutes, accuracy: learnAcc(S), totalAttempts: S.attempts }, recurringMistakes: learnRecurring(S),
    weak: w.slice(0, 3).map(([topic, score]) => ({ topic, score })), insight: learnInsightLine(S),
    nextAction: { kind: 'practice', topic: empty ? null : weakest[0], title: empty ? 'شروع اولین تمرین' : 'جلسه‌ی هدفمند «' + weakest[0] + '»',
      reasons: empty ? ['هنوز پاسخی ثبت نشده؛ با چند سؤال شروع کن تا نقشه‌ی تسلطت از نتیجه‌ی تمرین واقعی‌ات ساخته شود.'] : [
        'تسلطت روی این مبحث ' + learnFa(weakest[1]) + '٪ است — پایین‌ترین در نقشه‌ی فعلی',
        'در ' + learnFa(Object.values(S.misses).reduce((s, m) => s + (m.topic === weakest[0] ? m.miss : 0), 0)) + ' نوبت اخیر روی همین مبحث اشتباه داشتی',
        S.examDateISO ? 'زمان تا آزمون هنوز اجازه‌ی ساختن پایه را می‌دهد، پس الان ارزان‌تر از هفته‌ی آخر است' : 'هرچه زودتر پایه را بسازی، مرورهای بعدی کوتاه‌تر می‌شوند'] } };
}
function learnMistakesView(S, samples) {
  const top = (m) => { const e = Object.entries(m.kinds || {}).sort((a, b) => b[1] - a[1])[0]; return e ? (LEARN_KIND_FA[e[0]] || e[0]) : null; };
  const status = (m) => (m.resolved ? 'resolved' : m.trendDown ? 'improving' : m.miss >= 3 ? 'recurring' : 'new');
  const patterns = Object.entries(S.misses).filter(([, m]) => m && m.miss > 0).sort((a, b) => b[1].miss - a[1].miss).slice(0, 40).map(([tag, m]) => {
    const s = samples.get(m.sampleId);
    return { topic: m.topic || tag, conceptTag: tag, topCategory: top(m), status: status(m), missCount: m.miss, daysSinceLastWrong: m.lastAt ? Math.max(0, Math.floor((Date.now() - m.lastAt) / 864e5)) : 0,
      userLabel: m.userLabel || null,
      sample: s ? { questionText: s.stem, reasoning: s.explanation, insight: 'الگوی مشترک این خطاها: ' + (top(m) || 'مفهومی') + '. در ' + learnFa(m.miss) + ' نوبت روی «' + tag + '» اشتباه کردی؛ توضیح بالا همان نقطه‌ی گیر را نشان می‌دهد.' } : null };
  });
  const row = (k, label) => ({ label, accuracy: S.calib[k].total ? Math.round(S.calib[k].correct / S.calib[k].total * 100) : null, total: S.calib[k].total });
  const rows = [row('sure', 'مطمئن بودم'), row('think', 'فکر می‌کنم درست بود'), row('guess', 'حدس زدم')];
  let flag = null;
  if (!rows.some((r) => r.accuracy === null)) { if (rows[0].accuracy < rows[2].accuracy + 2) flag = 'overconfident'; else if (rows[2].accuracy > rows[1].accuracy) flag = 'underconfident'; }
  return { patterns, calibration: { rows, flag } };
}
/* topic order for the next practice question: weakness, open mistakes, due reviews, a little novelty and a little randomness */
function learnRankTopics(S, topics, rand = Math.random) {
  const now = Date.now();
  return topics.map((t) => {
    const m = typeof S.mastery[t.title] === 'number' ? S.mastery[t.title] : null;
    let open = 0, due = 0;
    for (const [, x] of Object.entries(S.misses)) if (x && x.topic === t.title && !x.resolved) open += x.miss;
    for (const [, h] of Object.entries(S.history)) if (h && h.topic === t.title && h.dueAt && h.dueAt <= now) due++;
    const score = (100 - (m === null ? 50 : m)) / 100 * 3 + Math.min(open, 6) / 6 * 2 + (due ? 2.5 : 0) + (m === null ? 0.6 : 0) + rand() * 1.2;
    return { t, score, m, open, due };
  }).sort((a, b) => b.score - a.score);
}
const learnTargetDiff = (m) => (m === null || m === undefined ? 'medium' : m < 55 ? 'easy' : m < 78 ? 'medium' : 'hard');
function learnPublicQ(q) {       // database row (no answer) → the app's question shape
  return { topic: q.topic, conceptTag: q.concept, difficulty: q.difficulty, form: null, questionText: q.stem,
    options: (q.options || []).map((t, i) => ({ letter: LEARN_LETTERS[i], text: t })), subject: LEARN_SUBJECTS[q.subject] || null };
}
const learnLetterIndex = (l) => { const i = LEARN_LETTERS.indexOf(String(l == null ? '' : l)); return i >= 0 ? i : null; };

/* exam score (pure) */
function learnScoreExam(questions, letters) {
  const items = questions.map((q, i) => {
    const pickedIdx = learnLetterIndex(letters[i]);
    const ok = pickedIdx !== null && pickedIdx === q.correct_index;
    return { i, bankId: q.id, topic: q.topic, conceptTag: q.concept, difficulty: q.difficulty, questionText: q.stem,
      options: q.options.map((t, k) => ({ letter: LEARN_LETTERS[k], text: t })), picked: pickedIdx === null ? null : LEARN_LETTERS[pickedIdx], pickedIndex: pickedIdx,
      correctLetter: LEARN_LETTERS[q.correct_index], correct: ok, reasoning: q.explanation, whyTempting: q.why_tempting || '', mistakeKind: q.mistake_kind || 'conceptual' };
  });
  const byTopic = {}, kinds = {};
  let correct = 0, blank = 0;
  for (const it of items) {
    byTopic[it.topic] = byTopic[it.topic] || { ok: 0, n: 0 }; byTopic[it.topic].n++;
    if (it.correct) { correct++; byTopic[it.topic].ok++; }
    else { const k = it.picked ? it.mistakeKind : 'blank'; kinds[k] = (kinds[k] | 0) + 1; if (!it.picked) blank++; }
  }
  const entries = Object.entries(byTopic);
  const strong = entries.filter(([, v]) => v.ok === v.n).map(([t]) => t);
  const weak = entries.filter(([, v]) => v.ok < v.n).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).map(([t]) => t);
  const n = items.length, pct = n ? Math.round(correct / n * 100) : 0;
  /* Konkur-style percentage (a wrong answer costs a third of a right one; blanks cost nothing) */
  const wrongAnswered = n - correct - blank, konkurPct = n ? Math.round((3 * correct - wrongAnswered) / (3 * n) * 100) : 0;
  return { items, n, correct, wrong: n - correct, blank, pct, konkurPct, byTopic, strong, weak, kinds };
}

/* the coach's compact brief of THIS student's real data (numbers only from the database) */
function learnBrief(S, recent) {
  const w = learnWeak(S), a = learnAcc(S), lines = [];
  lines.push('هدف: ' + S.subject + (S.examDateISO ? '؛ ' + Math.max(0, Math.ceil((Date.parse(S.examDateISO) - Date.now()) / 864e5)) + ' روز تا آزمون' : ''));
  lines.push('پاسخ‌های ثبت‌شده: ' + S.attempts + (a !== null ? '؛ دقت کلی ' + a + '٪' : '') + '؛ پیوستگی ' + S.streak.current + ' روز؛ زمان مطالعه ' + S.studyMinutes + ' دقیقه');
  if (w.length) lines.push('ضعیف‌ترین مباحث: ' + w.slice(0, 4).map(([t, m]) => t + ' ' + m + '٪').join('، '));
  if (w.length > 1) lines.push('قوی‌ترین مباحث: ' + w.slice(-2).reverse().map(([t, m]) => t + ' ' + m + '٪').join('، '));
  const wrong = []; for (const r of Array.isArray(recent) ? recent : []) if (r && !r.correct && r.concept && !wrong.includes(r.concept + ' (' + r.topic + ')')) wrong.push(r.concept + ' (' + r.topic + ')');
  if (wrong.length) lines.push('اشتباه‌های اخیر: ' + wrong.slice(0, 6).join('، '));
  const rec = Object.entries(S.misses).filter(([, m]) => m && !m.resolved && m.miss >= 2).sort((x, y) => y[1].miss - x[1].miss).slice(0, 3);
  if (rec.length) lines.push('اشتباه تکراری: ' + rec.map(([c, m]) => c + ' ×' + m.miss).join('، '));
  const s = S.calib.sure; if (s.total >= 3) lines.push('دقت وقتی «مطمئن» است: ' + Math.round(s.correct / s.total * 100) + '٪ از ' + s.total);
  if (S.exams.count) lines.push('آزمون‌های داده‌شده: ' + S.exams.count + (S.exams.lastPct !== null ? '؛ آخرین درصد ' + S.exams.lastPct : ''));
  return lines.join('\n').slice(0, 1100);
}
const LEARN_COACH_SYS = '\n\nتو مربی و مدرس ارشد کنکور و امتحان نهایی (متناسب با پایه و رشتهٔ دانش‌آموز در پرونده‌اش) هستی. '
  + 'پاسخ درسی باید کاملاً دقیق، علمی، مطابق آخرین کتاب درسی رسمی، بدون حاشیه و قابل فهم باشد: ابتدا ایدهٔ اصلی و مرجع مبحث را روشن کن، '
  + 'اگر محاسبه یا استدلال چندمرحله‌ای دارد گام‌ها را شفاف و کوتاه بچین، و در پایان یک دام رایج کنکوری یا نکتهٔ کلیدی را گوشزد کن. '
  + 'اگر منبع کتاب داده شد دقیقاً به همان کتاب و صفحه ارجاع بده؛ اگر مطمئن نیستی حدس نزن و صادقانه بگو. '
  + 'اگر درباره‌ی وضعیت، پیشرفت یا برنامه‌ی خودش پرسید فقط از خلاصه‌ی داده‌ی واقعی‌اش استفاده کن و هرگز عددی نساز. '
  + 'اگر خواست کاری در برنامه انجام شود (مثل شروع تمرین یا آزمون)، بگو از دکمه‌ها یا جمله‌ی کوتاه دستوری استفاده کند.';
const LEARN_MSG = {
  bank_empty: 'بانک سؤال این بخش هنوز آماده نیست؛ چند دقیقه‌ی دیگر دوباره امتحان کن.',
  exam_unavailable: 'هنوز سؤال کافی برای ساختن این آزمون در بانک نیست؛ کمی بعد دوباره امتحان کن یا تعداد سؤال را کمتر کن.',
  question_gone: 'این سؤال منقضی شده یا مال این حساب نیست؛ سؤال بعدی را بیاور.',
  exam_gone: 'این آزمون پیدا نشد.',
  busy: 'سرور پرمشغله بود؛ دوباره امتحان کن.',
  scope_soon: 'بانک سؤال درس‌های رشته‌ات به‌زودی آماده می‌شه؛ تا اون موقع هر سؤالی داری از کاسپیر بپرس.',
};

/* ------------------------------------------------------------------ the routes */
function createLearn({ fetchImpl, log, limit, aiCore, aiFail, aiSched = null, cur = null, secretOf = null, prof = null }) {
  const curOn = async (db) => !!(cur && await cur.ready(db));             /* the curriculum SQL is in (else: the Tajrobi flow exactly as before) */
  async function loadState(db, uid) { const r = await db.rpc('learn_state_get', { user_id: uid }); return { version: (r && r.version) | 0, S: learnState(r && r.data) }; }
  /* optimistic write: recompute on a version conflict (two tabs answering at once) */
  async function commit(db, uid, rpcName, build) {
    for (let i = 0; i < 4; i++) {
      const { version, S } = await loadState(db, uid);
      const { payload, out } = build(S);
      const r = await db.rpc(rpcName, { ...payload, user_id: uid, state: S, expected_version: version });
      if (r && r.ok && r.dup) return { dup: true, result: r.result };
      if (r && r.ok) return { dup: false, out, S };
      if (r && r.reason === 'not_found') return { notFound: true };
    }
    throw new HttpError(409, 'busy', { message: LEARN_MSG.busy });
  }
  /* questions per chapter: the same answer for everyone, read by every «next question» → shared per isolate for 20 s, one read in flight */
  let countsMemo = { at: 0, v: null, p: null };
  function bankCounts(db) {
    const now = Date.now();
    if (countsMemo.v && now - countsMemo.at < 20000) return Promise.resolve(countsMemo.v);
    if (countsMemo.p) return countsMemo.p;
    const p = db.rpc('learn_bank_counts', {}).then((v) => { countsMemo = { at: Date.now(), v: v || {}, p: null }; return countsMemo.v; },
      (e) => { countsMemo.p = null; if (countsMemo.v) return countsMemo.v; throw e; });
    countsMemo.p = p;
    return p;
  }
  const bankChanged = () => { countsMemo = { at: 0, v: null, p: null }; };
  const inFlight = new Map();                                            // topic id → the running generation (one per topic per isolate)
  async function ensurePool(env, db, topic, opts = {}) {
    const c = learnCfg(env);
    if (!geminiKey(env) || c.genDaily <= 0) return { ok: false, skipped: true };
    /* a second request for the same topic never starts a second job: a waiting (sync) caller joins the running one */
    if (inFlight.has(topic.id)) return opts.sync ? inFlight.get(topic.id).catch(() => ({ ok: false, error: 'exception' })) : { ok: false, skipped: true, reason: 'running' };
    /* students first: background top-up only takes an AI slot when a reserve is free; a student waiting on an empty chapter queues fairly */
    let rel = null;
    if (aiSched) {
      if (opts.sync) { try { rel = await aiSched.acquire('~gen'); } catch (e) { return { ok: false, skipped: true, reason: 'busy' }; } }
      else if (!(rel = aiSched.tryBackground())) return { ok: false, skipped: true, reason: 'yield' };
    }
    if (inFlight.has(topic.id)) { if (rel) rel(); return opts.sync ? inFlight.get(topic.id).catch(() => ({ ok: false, error: 'exception' })) : { ok: false, skipped: true, reason: 'running' }; }
    const job = (async () => {
      try {
        await limit(db, 'learn:gen:t:' + topic.id, 120, 1);                  // one batch per topic per two minutes, across isolates
        await limit(db, 'learn:gen:min', 60, c.genRpm);                      // Gemini free tier: a few requests a minute
        await limit(db, 'learn:gen:day', 86400, c.genDaily);
        await limit(db, 'ai:all', 86400, cfg(env).aiGlobal);
      } catch (e) { return { ok: false, skipped: true, reason: 'budget' }; }
      try {
        const cands = await db.rpc('learn_bank_candidates', { topic_ids: [topic.id], limit: 40 }).catch(() => []);
        const avoid = [...new Set((Array.isArray(cands) ? cands : []).map((x) => x.concept))];
        /* a chapter of the textbook map: grounded generation with the two-stage check; otherwise the original Tajrobi generator */
        if (topic._target) return await curGenerateBatch({ env, db, fetchImpl, log, target: topic._target, n: c.batch, avoidConcepts: avoid });
        return await learnGenerateBatch({ env, db, fetchImpl, log, topic, n: c.batch, avoidConcepts: avoid });
      } catch (e) { log('learn_gen_error', { topic: topic.id, kind: (e && e.name) || 'Error' }); return { ok: false, error: 'exception' }; }
    })();
    inFlight.set(topic.id, job);
    try { const r = await job; if (r && r.inserted) bankChanged(); return r; } finally { inFlight.delete(topic.id); if (rel) rel(); }
  }
  /* fill the emptiest topics (scheduled / traffic top-up) */
  async function topup(env, db, batches = 1, subjects, scope) {
    if (scope === 'curriculum' && await curOn(db)) {                      /* every core book with a mapped table of contents, emptiest chapter first */
      const done = [];
      for (const t of await cur.targets(db, Math.max(0, batches), subjects && subjects.length ? subjects : undefined)) {
        const topic = { id: t.topic_id, subject: t.subject, grade: t.grade, title: t.topic_title, _target: t };
        done.push({ topic: t.topic_id, lesson: t.lesson && t.lesson.key, before: t.questions | 0, ...(await ensurePool(env, db, topic)) });
      }
      return done;
    }
    const c = learnCfg(env), counts = (await db.rpc('learn_bank_counts', {})) || {};
    const legacy = (subjects || Object.keys(LEARN_SUBJECTS)).filter((k) => LEARN_SUBJECTS[k]);
    const topics = learnTopicsOf(legacy.length ? legacy : Object.keys(LEARN_SUBJECTS)).map((t) => ({ t, n: counts[t.id] | 0 }))
      .filter((x) => x.n < c.poolTarget).sort((a, b) => a.n - b.n || Math.random() - 0.5);
    const done = [];
    for (const x of topics.slice(0, Math.max(0, batches))) done.push({ topic: x.t.id, before: x.n, ...(await ensurePool(env, db, x.t)) });
    return done;
  }
  const bg = (ctx, job) => { if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(Promise.resolve().then(job).catch(() => null)); };   // only where the platform keeps the work alive after the response

  /* the student's own scope («پروندهٔ من», parts/58-learner-model.mjs): grade + stream filter the chapters; nothing chosen yet = as before */
  function myTopics(S, subjects) {
    const p = lmProfile(S.personal);
    if (!p.stream) return learnTopicsOf(subjects || learnSubjectScope(S.subject));
    return lmScopeTopics(learnTopicsOf(subjects || lmScopeSubjects(p)), p);
  }
  function scopeTopics(S, body) {
    const want = body && typeof body.topic === 'string' ? LEARN_TOPIC_BY_TITLE.get(body.topic) : null;
    if (want) return { topics: [want], forced: true };
    const sub = body && typeof body.subject === 'string' && LEARN_SUBJECTS[body.subject] ? [body.subject] : null;
    return { topics: myTopics(S, sub), forced: false };
  }
  /* a stream the original bank does not cover (انسانی): the chapters of its own books from the textbook map, when that is in */
  async function scopeOrBooks(db, S, body) {
    const sc = scopeTopics(S, body);
    if (sc.topics.length) return sc;
    const p = lmProfile(S.personal);
    if (p.stream && (await curOn(db))) {
      const grades = lmGrades(p);
      const ts = (await cur.targets(db, 20, LM_CUR_SUBJECTS[p.stream])).filter((t) => grades.includes(t.grade) && (!Array.isArray(t.streams) || t.streams.includes(p.stream)));
      if (ts.length) return { topics: ts.map((t) => ({ id: t.topic_id, subject: t.subject, grade: t.grade, title: t.topic_title, _target: t })), forced: false };
    }
    throw new HttpError(503, 'scope_soon', { message: LEARN_MSG.scope_soon });
  }

  /* {chapterKey | lessonKey} → that chapter of the textbook map as a topic (null when the curriculum SQL is not in yet) */
  async function curTopic(db, body) {
    const ck = body && typeof body.chapterKey === 'string' && /^k\d{6}-\d{1,2}$/.test(body.chapterKey) ? body.chapterKey : null;
    const lk = body && typeof body.lessonKey === 'string' && /^k\d{6}-\d{1,2}-\d{1,2}$/.test(body.lessonKey) ? body.lessonKey : null;
    if (!ck && !lk) return null;
    if (!(await curOn(db))) throw new HttpError(503, 'curriculum_not_ready', { message: CUR_MSG.not_ready });
    const t = await cur.target(db, lk ? { lesson_key: lk } : { chapter_key: ck });
    if (!t) throw new HttpError(404, 'curriculum_not_found', { message: CUR_MSG.not_found });
    return { id: t.topic_id, subject: t.subject, grade: t.grade, title: t.topic_title, _target: t };
  }

  async function question(env, db, s, body, ctx) {
    /* independent reads in parallel: one round trip instead of four */
    const [, { S }, ct, counts] = await Promise.all([limit(db, 'learn:q:' + s.user_id, 600, 150), loadState(db, s.user_id), curTopic(db, body), bankCounts(db).catch(() => null)]);
    const { topics, forced } = ct ? { topics: [ct], forced: true } : await scopeOrBooks(db, S, body);
    const ranked = forced ? [{ t: topics[0], m: S.mastery[topics[0].title] }] : learnRankTopics(S, topics);
    const order = counts ? ranked.filter((x) => (counts[x.t.id] | 0) > 0) : ranked;   /* counts unknown (database hiccup): let the pick decide */
    const first = ranked[0];
    /* adaptive: the question's rating near the student's ability on this chapter (≈70% success, Elo), and a concept that is due for review first */
    /* a concept this student keeps missing in this chapter pulls the target one notch easier and is asked first (parts/57-bank-pro.mjs) */
    const ad = order.length ? bankAdaptTarget(S, order[0].t.title, exTarget(S, order[0].t.title)) : { tgt: null, concept: null };
    const tgt = ad.tgt;
    const concept = body && typeof body.concept === 'string' ? body.concept.slice(0, 80) : order.length ? ad.concept || exDueConcept(S, order[0].t.title, Date.now()) : null;
    let pick = order.length ? await exams.pickAdaptive(db, s.user_id, order.map((x) => x.t.id), tgt.rating, concept) : null;
    if (!pick) pick = order.length ? await db.rpc('learn_pick', { user_id: s.user_id, topic_ids: order.map((x) => x.t.id), difficulty: tgt.difficulty, concept })
      : { ok: false, reason: 'empty' };
    if (!pick || !pick.ok) {
      const g = await ensurePool(env, db, first.t, { sync: true });         // nothing at all to serve: wait for one batch
      if (g && g.inserted) pick = await db.rpc('learn_pick', { user_id: s.user_id, topic_ids: [first.t.id], difficulty: learnTargetDiff(first.m), concept });
      if (!pick || !pick.ok) throw new HttpError(503, 'bank_empty', { message: LEARN_MSG.bank_empty });
    }
    const q = pick.question, topic = LEARN_TOPIC_BY_ID.get(q.topic_id);
    const c = learnCfg(env);
    if (topic && (pick.pool | 0) < c.poolMin) bg(ctx, () => ensurePool(env, db, topic));              // this topic is running low: refill in the background
    if (topic && first.t.id !== topic.id && counts && (counts[first.t.id] | 0) < c.poolMin) bg(ctx, () => ensurePool(env, db, first.t));   // the best topic for this learner has few questions yet
    else if (c.topupEvery && randomInt(c.topupEvery) === 0) bg(ctx, () => topup(env, db, 1));
    const m = S.mastery[q.topic];
    const reasons = [];
    if (forced) reasons.push('مبحثی که خودت انتخاب کردی');
    if (concept && concept === q.concept && ad.concept === concept) reasons.push('این مفهوم را چند بار اشتباه زدی؛ با سؤالی یک پله ساده‌تر دوباره می‌سازیمش');
    else if (concept && concept === q.concept) reasons.push('وقت مرور فاصله‌دار این مفهوم رسیده');
    else if (typeof m === 'number' && m < 60) reasons.push('تسلط این مبحث پایین است');
    else if (typeof m !== 'number') reasons.push('این مبحث را هنوز تمرین نکرده‌ای');
    if (Object.values(S.misses).some((x) => x && x.topic === q.topic && !x.resolved)) reasons.push('روی همین مبحث اشتباه حل‌نشده داری');
    reasons.push('سختی سؤال با سطح فعلی‌ات جور است');
    const tq = exTarget(S, q.topic);
    const source = (await curOn(db)) ? await cur.citeForTopic(db, q.topic_id).catch(() => null) : null;
    return { questionId: pick.serve_id, why: { engine: 'server', strategyFa: 'تمرین تطبیقی کاسپیر', reasons, targetDifficulty: tq.difficulty, ability: tq.theta, target: tq.rating, calibrated: !!pick.calibrated },
      question: { ...learnPublicQ(q), ...(source ? { source } : {}), ...(ct ? { subject: CUR_SUBJECT_FA[ct.subject] || null } : {}) } };
  }

  async function answer(env, db, s, body) {
    const sid = String((body && body.questionId) || '');
    if (!UUID.test(sid)) throw new HttpError(404, 'question_not_found', { message: LEARN_MSG.question_gone });
    const [, sv] = await Promise.all([limit(db, 'learn:a:' + s.user_id, 600, 200), db.rpc('learn_serve_get', { user_id: s.user_id, serve_id: sid })]);
    if (!sv || !sv.found) throw new HttpError(404, 'question_not_found', { message: LEARN_MSG.question_gone });
    if (sv.answered && sv.result) return { ...sv.result, duplicate: true };
    const q = sv.question, pickedIdx = learnLetterIndex(body.pickedLetter);
    if (pickedIdx === null) throw new HttpError(400, 'bad_answer');
    const [rts, pros] = await Promise.all([exams.ratings(db, [q.id]), bankProGet(db, [q.id])]);
    const rt = rts.get(q.id); if (Number.isFinite(rt)) q.rating = rt;
    const solution = bankSolution(q, pros.get(q.id));                   /* step-by-step solution, traps, skills, time target, chapter */
    const correct = pickedIdx === q.correct_index, confRaw = typeof body.confidence === 'string' ? body.confidence : null, conf = LEARN_CONF[confRaw] || 'think';
    const source = q.cite || ((await curOn(db)) ? await cur.citeForTopic(db, q.topic_id).catch(() => null) : null);   /* «کتاب …، صفحهٔ …» */
    let elapsed = Number(body.elapsedMs); if (!(elapsed > 0 && elapsed < 30 * 60e3)) elapsed = Math.min(30 * 60e3, Math.max(0, Date.now() - Date.parse(sv.served_at)));
    const c = await commit(db, s.user_id, 'learn_answer_commit', (S) => {
      const info = learnApply(S, q, { correct, conf, elapsedMs: elapsed, picked: pickedIdx, mode: 'practice' });
      let insight;
      if (correct && conf === 'guess') insight = 'حدس زدی و درست شد — یعنی احتمالاً بیشتر از آنچه فکر می‌کنی این مبحث را بلدی. یک تکرار دیگر کافی است تا مطمئن شویم شانس نبوده.';
      else if (correct && conf === 'sure') insight = 'اطمینانت با نتیجه هم‌خوان بود؛ همین هم‌خوانی است که در آزمون واقعی سرعت می‌سازد.';
      else if (!correct && conf === 'sure') insight = 'با اطمینان بالا اشتباه زدی — این پرارزش‌ترین نوع خطاست، چون یک باور نادرست را نشان می‌دهد نه یک بی‌دقتی. همین را در آزمایشگاه اشتباهات نشانه‌گذاری کردم.';
      else if (!correct) insight = 'اشتباه با اطمینان پایین یعنی مفهوم نیم‌بند است، نه غایب. یک مرور کوتاه «' + q.concept + '» احتمالاً کافی است.';
      else insight = 'درست بود و اطمینانت هم متعادل — همین نقطه‌ی سالمِ یادگیری است.';
      const result = { adaptive: null, diagnosis: learnDiagnose(q, correct, conf, info.prior, info.missCount), correct, correctLetter: LEARN_LETTERS[q.correct_index],
        reasoning: solution.summary, whyTempting: q.why_tempting || '', insight, conceptTag: q.concept, topic: q.topic, mistakeKind: correct ? null : q.mistake_kind, bankId: q.id,
        solution: { ...solution, pickedTrap: !correct ? (solution.traps.find((t) => t.letter === LEARN_LETTERS[pickedIdx]) || null) : null, overTime: !!(solution.timeTargetSec && elapsed > solution.timeTargetSec * 1500) },
        notebook: !correct ? { concept: q.concept, misses: info.missCount, screen: 'mistakeLab' } : null,
        ...(source ? { source } : {}) };
      return { payload: { serve_id: sid, picked: pickedIdx, correct, confidence: confRaw ? confRaw.slice(0, 20) : null, elapsed_ms: Math.round(elapsed), result }, out: result };
    });
    if (c.notFound) throw new HttpError(404, 'question_not_found', { message: LEARN_MSG.question_gone });
    if (c.dup) return { ...c.result, duplicate: true };
    const th = c.S.ability.t[q.topic];
    await exams.itemUpdate(db, [{ id: q.id, correct, theta: th ? th[0] : c.S.ability.all[0] }]);
    const prereq = !correct ? acaDiagnosePrerequisites(c.S, q.topic) : null;
    const trap = !correct ? acaAnalyzeTrap({ stem: q.stem, pickedText: q.options[pickedIdx], subject: q.subject }) : null;
    return { ...c.out, state: c.S, ...(prereq && prereq.recommendation ? { prereqTip: prereq.recommendation } : {}), ...(trap ? { trapTip: trap } : {}), question: { ...learnPublicQ(q), bankId: q.id, correctLetter: LEARN_LETTERS[q.correct_index], reasoning: solution.summary, whyTempting: q.why_tempting || '' } };
  }

  async function mistakes(db, s) {
    const { S } = await loadState(db, s.user_id);
    const ids = [...new Set(Object.values(S.misses).map((m) => m && m.sampleId).filter((x) => UUID.test(String(x || ''))))].slice(0, 60);
    const [rows, pros] = ids.length ? await Promise.all([db.rpc('learn_questions_get', { ids }), bankProGet(db, ids)]) : [[], new Map()];
    const map = new Map((Array.isArray(rows) ? rows : []).map((q) => [q.id, q]));
    const v = learnMistakesView(S, map);
    /* the notebook links every pattern to its question's worked solution (only questions THIS student missed) */
    for (const p of v.patterns) {
      const m = S.misses[p.conceptTag], q = m && map.get(m.sampleId);
      if (p.sample && q) { p.sample.bankId = q.id; p.sample.solution = bankSolution(q, pros.get(q.id)); p.sample.reasoning = p.sample.solution.summary; }
    }
    return v;
  }
  /* one worked solution from the student's own notebook: only a question that is the sample of one of THEIR mistakes */
  async function solutionOf(db, s, body) {
    const id = String((body && body.bankId) || '');
    if (!UUID.test(id)) throw new HttpError(400, 'validation');
    await limit(db, 'learn:sol:' + s.user_id, 600, 120);
    const { S } = await loadState(db, s.user_id);
    const owned = Object.values(S.misses).some((m) => m && m.sampleId === id);
    if (!owned) throw new HttpError(404, 'question_not_found', { message: LEARN_MSG.question_gone });
    const [rows, pros] = await Promise.all([db.rpc('learn_questions_get', { ids: [id] }), bankProGet(db, [id])]);
    const q = Array.isArray(rows) && rows[0];
    if (!q) throw new HttpError(404, 'question_not_found', { message: LEARN_MSG.question_gone });
    return { bankId: q.id, question: { ...learnPublicQ(q), correctLetter: LEARN_LETTERS[q.correct_index] }, solution: bankSolution(q, pros.get(q.id)) };
  }

  async function sampleFor(db, topicTitle) {
    const t = LEARN_TOPIC_BY_TITLE.get(topicTitle); if (!t) return null;
    const c = await db.rpc('learn_bank_candidates', { topic_ids: [t.id], limit: 1 }).catch(() => []);
    if (!Array.isArray(c) || !c.length) return null;
    const rows = await db.rpc('learn_questions_get', { ids: [c[0].id] }).catch(() => []);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function coach(env, db, s, body, ih) {
    const mode = typeof body.mode === 'string' ? body.mode.slice(0, 20) : 'ask';
    const msg = typeof body.message === 'string' ? deid(cleanText(body.message, 1500)) : '';
    const { S } = await loadState(db, s.user_id);
    const w = learnWeak(S), NOD = !w.length, a = learnAcc(S), rec = learnRecurring(S);
    const days = S.examDateISO ? Math.max(0, Math.ceil((Date.parse(S.examDateISO) - Date.now()) / 864e5)) : null;
    const scope = myTopics(S);
    const weakest = w[0] || [(scope[0] || LEARN_TOPICS[0]).title, null], strongest = w[w.length - 1] || weakest;
    if (!msg) {                                                            /* the mode chips: answered from the real data, no AI quota spent */
      if (NOD && (mode === 'plan' || mode === 'challenge')) return { reply: 'هنوز پاسخی از تو ثبت نشده، پس عدد ساختگی نمی‌دهم. با چند سؤال شروع کن تا برنامه و نقشه‌ی تسلطت از تمرین‌های واقعی‌ات بیاید.', actions: ['تمرین هوشمند', 'تمرین سریع'], source: 'data' };
      if (mode === 'plan') return { reply: (days !== null ? learnFa(days) + ' روز تا آزمون ' + S.subject + ' مونده و ' : '') + 'دقت کلی‌ات ' + learnFa(a) + '٪ است. '
        + 'پیشنهادم سه بلوک در هفته است: دو بلوک ۲۵ دقیقه‌ای روی «' + weakest[0] + '» که پایین‌ترین تسلط رو داره (' + learnFa(weakest[1]) + '٪)، و یک بلوک ۱۵ دقیقه‌ای مرور فاصله‌دار روی «' + strongest[0] + '» تا اونی که ساختی نریزه. '
        + (rec ? 'قبل از هر بلوک، ' + learnFa(rec) + ' الگوی اشتباه تکراری‌ات رو یک‌بار مرور کن.' : ''), actions: ['برنامه‌ی مطالعه رو باز کن', 'همین حالا شروع کن', 'اشتباهات تکراری'], source: 'data' };
      if (mode === 'explain' || mode === 'quiz' || mode === 'challenge') {
        const target = mode === 'challenge' ? strongest : weakest, q = await sampleFor(db, target[0]);
        if (!q) return { reply: 'برای «' + target[0] + '» هنوز سؤالی در بانک نیست؛ یک تمرین شروع کن تا بانک این مبحث ساخته شود.', actions: ['تمرین هوشمند'], source: 'data' };
        if (mode === 'explain') return { reply: 'بیا از همون جایی شروع کنیم که بیشتر گیر می‌کنی — «' + q.concept + '». ' + q.explanation + (q.why_tempting ? ' دلیل اینکه گزینه‌ی غلط جذاب به نظر می‌رسه: ' + q.why_tempting : ''), actions: ['یک سوال از همین مفهوم', 'مثال دیگه‌ای بزن', 'فهمیدم، برو بعدی'], source: 'data' };
        if (mode === 'quiz') return { reply: 'باشه — از «' + target[0] + '» شروع می‌کنم' + (target[1] !== null ? ' که الان ' + learnFa(target[1]) + '٪ تسلط داری' : '') + '. اولین سوال: ' + q.stem + ' قبل از جواب، یک جمله بنویس که چرا اون گزینه رو انتخاب می‌کنی.', actions: ['جلسه‌ی تمرین رو شروع کن', 'سوال ساده‌تر بپرس', 'جواب رو بگو'], source: 'data' };
        return { reply: 'چالش رو از جایی می‌گیرم که فکر می‌کنی بلدی: «' + target[0] + '» با ' + learnFa(target[1]) + '٪ تسلط. ' + q.stem + ' اگر درست زدی، همین مفهوم رو طوری توضیح بده که یک نفر دیگه بفهمه.', actions: ['شبیه‌سازی آزمون', 'سوال سخت‌تر', 'برگرد به نقطه‌ی ضعف'], source: 'data' };
      }
      if (mode === 'mistakes') {
        const tags = Object.entries(S.misses).filter(([, m]) => m && m.miss > 0).sort((x, y) => y[1].miss - x[1].miss), top = tags[0];
        const rows = top && UUID.test(String(top[1].sampleId || '')) ? await db.rpc('learn_questions_get', { ids: [top[1].sampleId] }).catch(() => []) : [];
        const sm = Array.isArray(rows) && rows[0];
        return { reply: (rec ? learnFa(rec) + ' الگوی اشتباه تکراری داری و ' : 'الان الگوی تکراری فعالی نداری' + (top ? '، اما ' : '.')) + (top ? 'پرتکرارترین‌شون «' + top[0] + '» با ' + learnFa(top[1].miss) + ' بار اشتباهه. ' : '')
          + (sm ? 'نمونه‌اش: ' + sm.stem + ' — ' + sm.explanation : ''), actions: ['آزمایشگاه اشتباهات', 'همین رو تمرین کن', 'نقشه‌ی تسلط'], source: 'data' };
      }
      return { reply: learnInsightLine(S), actions: ['تمرین «' + weakest[0] + '»', 'برنامه‌ی من چیه؟', 'اشتباهات تکراری'], source: 'data' };
    }
    /* a crisis in what the student wrote (this is the Mini App's MAIN chat): no model, no quota — the fixed, warm help message and a per-day count only */
    { const cr = tcCrisis(msg); if (cr.level === 'high') {
      await db.rpc('tutor_flag_add', {}).catch(() => null);
      log('tutor_crisis', { kind: cr.kind, via: 'coach' });
      return { reply: TC_CRISIS_REPLY, actions: ['برنامهٔ سبک امروز', 'تمرین تنفس'], source: 'caspier', crisis: true };
    } }
    /* free text: Gemini is the brain, with the student's real progress summary */
    /* recent attempts and the textbook grounding are independent: read them together */
    const [recent, g] = await Promise.all([db.rpc('learn_recent_attempts', { user_id: s.user_id, limit: 20 }).catch(() => []),
      curOn(db).then((on) => (on ? cur.grounding(db, msg).catch(() => null) : null))]);
    const msgs = [];
    for (const m of (Array.isArray(body.history) ? body.history : []).slice(-12)) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
      const t = deid(cleanText(m.content, m.role === 'user' ? 600 : 900)); if (t) msgs.push({ role: m.role, content: t });
    }
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();          // the new message is added below
    msgs.push({ role: 'user', content: msg });
    let out;
    /* textbook grounding: the official book pages (and licensed passages) that match the question, so the answer can cite «کتاب X، صفحه Y» */
    /* «پروندهٔ من»: grade/stream, preferred explanation style, what Caspier learned and the student's own notes (≤ ~480 characters) */
    const ps = prof ? await prof.summary(db, s.user_id, S) : { text: '', profile: lmProfile(S.personal) };
    const pp = ps.profile || lmProfile(null);
    const mine = (lmOnboarded(pp) ? '\nاین دانش‌آموز ' + lmLabel(pp) + ' است؛ مطابق کتاب‌های درسی همین پایه و رشته جواب بده.' : '')
      + (pp.prefs.style === 'simple' ? '\nتوضیح را ساده و قدم‌به‌قدم بده.' : pp.prefs.style === 'deep' ? '\nتوضیح را کامل و عمیق بده.' : '');
    try { out = await aiCore(env, db, { system: PERSONA.LLM_SYS + LEARN_COACH_SYS + mine + (g && g.text ? g.text : ''), msgs, brief: learnBrief(S, recent) + (ps.text ? '\n' + ps.text : ''), userId: s.user_id, tgId: s.tg_id || null, ih, cacheable: false, premium: !!s.premium_active, noGuests: true }); }
    catch (e) {
      if (e instanceof HttpError && e.status === 429 && !e.extra.message) throw new HttpError(429, e.code, { ...e.extra, message: AI_MSG.rate_limited });
      throw e;
    }
    const t = cleanText(String(out.text || '').replace(/```[\s\S]*?```/g, '').replace(/\*\*|__/g, '').replace(/^#{1,6}\s*/gm, ''), 1800);
    if (!t) throw aiFail('empty');
    if (prof) await prof.learnFromChat(db, s.user_id, msg).catch(() => 0);         /* «ژنتیک رو نمی‌فهمم» → a note the student can see and delete */
    return { reply: t, actions: ['یه مثال بزن', 'ساده‌تر بگو', 'از همین مبحث سؤال بده'], source: 'gemini', ...(g && g.sources.length ? { sources: g.sources } : {}) };
  }

  async function examStart(env, db, s, body, ctx) {
    await limit(db, 'learn:exam:' + s.user_id, 86400, 40);
    const { S } = await loadState(db, s.user_id);
    const count = int(body.count, 10, 3, 40), minutes = int(body.minutes, 20, 1, 180);
    let topics;
    if (Array.isArray(body.chapterKeys) && body.chapterKeys.length) {         /* an exam on chosen chapters of the textbook map */
      topics = [];
      for (const k of body.chapterKeys.slice(0, 12)) { const t = await curTopic(db, { chapterKey: k }); if (t && !topics.some((x) => x.id === t.id)) topics.push(t); }
      if (!topics.length) throw new HttpError(404, 'curriculum_not_found', { message: CUR_MSG.not_found });
    } else ({ topics } = await scopeOrBooks(db, S, body));
    const ids = topics.map((t) => t.id);
    let cands = await db.rpc('learn_bank_candidates', { topic_ids: ids, limit: 400 });
    if (!Array.isArray(cands) || cands.length < Math.min(count, 3)) {
      const weakest = learnRankTopics(S, topics)[0];
      if (weakest) await ensurePool(env, db, weakest.t, { sync: true });
      cands = await db.rpc('learn_bank_candidates', { topic_ids: ids, limit: 400 });
    }
    if (!Array.isArray(cands) || cands.length < 3) throw new HttpError(503, 'exam_unavailable', { message: LEARN_MSG.exam_unavailable });
    /* «متناسب با سطح تو»: each question is weighted by how weak its topic is (100 − mastery, floor 10), sampled without replacement */
    const pool = cands.slice(), chosen = [];
    while (chosen.length < Math.min(count, cands.length)) {
      let total = 0; const wts = pool.map((q) => { const m = S.mastery[q.topic]; const x = Math.max(10, 100 - (typeof m === 'number' ? m : 50)); total += x; return x; });
      let r = Math.random() * total, k = 0; while (k < pool.length - 1 && r >= wts[k]) { r -= wts[k]; k++; }
      chosen.push(pool.splice(k, 1)[0]);
    }
    const ex = await db.rpc('learn_exam_create', { user_id: s.user_id, question_ids: chosen.map((q) => q.id), duration_sec: minutes * 60, subject: S.subject });
    if (!ex || !ex.ok) throw new HttpError(503, 'exam_unavailable', { message: LEARN_MSG.exam_unavailable });
    const counts = (await db.rpc('learn_bank_counts', {}).catch(() => null)) || {};
    const low = topics.filter((t) => (counts[t.id] | 0) < learnCfg(env).poolMin).sort(() => Math.random() - 0.5)[0];
    if (low) bg(ctx, () => ensurePool(env, db, low));
    return { examId: ex.exam_id, startedAt: ex.started_at, durationSec: ex.duration_sec,
      questions: ex.questions.map((q) => ({ id: q.id, bankId: q.id, ...learnPublicQ(q) })) };
  }

  async function examSubmit(env, db, s, body) {
    await limit(db, 'learn:examsub:' + s.user_id, 3600, 60);
    return submitExam(env, db, s, String(body.examId || ''), body.answers, { times: Array.isArray(body.times) ? body.times : [] });
  }
  /* one exam (or one subject of a mock Konkur) graded on the server; times = seconds per question (analytics only), countExam = counts as an exam */
  async function submitExam(env, db, s, eid, raw, opts = {}) {
    if (!UUID.test(eid)) throw new HttpError(404, 'exam_not_found', { message: LEARN_MSG.exam_gone });
    const ex = await db.rpc('learn_exam_get', { user_id: s.user_id, exam_id: eid });
    if (!ex || !ex.found) throw new HttpError(404, 'exam_not_found', { message: LEARN_MSG.exam_gone });
    if (ex.submitted && ex.result) return { ...ex.result, duplicate: true };
    const qs = ex.questions || [];
    const letters = qs.map((_, i) => (Array.isArray(raw) ? raw[i] : learnObj(raw) ? raw[i] : null) || null);
    const times = qs.map((_, i) => { const v = Number(Array.isArray(opts.times) ? opts.times[i] : null); return v > 0 && v < 3600 ? Math.round(v) : null; });
    const rts = await exams.ratings(db, qs.map((q) => q.id)); qs.forEach((q) => { const r = rts.get(q.id); if (Number.isFinite(r)) q.rating = r; });
    const sc = learnScoreExam(qs, letters);
    const elapsedSec = Math.max(0, ex.elapsed_sec | 0), overtime = elapsedSec > (ex.duration_sec | 0) + 120;
    const c = await commit(db, s.user_id, 'learn_exam_commit', (S) => {
      const share = Math.min(elapsedSec, ex.duration_sec | 0) / Math.max(1, qs.length);
      qs.forEach((q, i) => learnApply(S, q, { correct: sc.items[i].correct, conf: 'think', picked: sc.items[i].pickedIndex, mode: 'exam', studySec: share, qSec: times[i] }));
      if (opts.countExam !== false) { S.exams.count++; S.exams.lastPct = sc.pct; }
      const result = { examId: eid, n: sc.n, correct: sc.correct, wrong: sc.wrong, blank: sc.blank, pct: sc.pct, konkurPct: sc.konkurPct, elapsedSec, durationSec: ex.duration_sec,
        overtime, strong: sc.strong, weak: sc.weak, kinds: sc.kinds, byTopic: sc.byTopic, items: sc.items };
      return { payload: { exam_id: eid, answers: letters, result, score_pct: sc.pct,
        attempts: sc.items.map((it) => ({ question_id: it.bankId, picked: it.pickedIndex, correct: it.correct })) }, out: result };
    });
    if (c.notFound) throw new HttpError(404, 'exam_not_found', { message: LEARN_MSG.exam_gone });
    if (c.dup) return { ...c.result, duplicate: true };
    await exams.itemUpdate(db, qs.map((q, i) => ({ q, it: sc.items[i] })).filter((x) => x.it.pickedIndex !== null)
      .map((x) => { const th = c.S.ability.t[x.q.topic]; return { id: x.q.id, correct: x.it.correct, theta: th ? th[0] : c.S.ability.all[0] }; }));
    return { ...c.out, state: c.S };
  }

  async function examGet(db, s, id) {
    if (!UUID.test(id)) throw new HttpError(404, 'exam_not_found', { message: LEARN_MSG.exam_gone });
    const ex = await db.rpc('learn_exam_get', { user_id: s.user_id, exam_id: id });
    if (!ex || !ex.found) throw new HttpError(404, 'exam_not_found', { message: LEARN_MSG.exam_gone });
    if (ex.submitted) return { examId: id, submitted: true, result: ex.result };
    return { examId: id, submitted: false, startedAt: ex.started_at, durationSec: ex.duration_sec, remainingSec: Math.max(0, (ex.duration_sec | 0) - (ex.elapsed_sec | 0)),
      questions: (ex.questions || []).map((q) => ({ id: q.id, bankId: q.id, ...learnPublicQ(q) })) };   // learnPublicQ never copies the answer
  }

  async function setProfile(db, s, patch) {
    for (let i = 0; i < 4; i++) {
      const { version, S } = await loadState(db, s.user_id);
      patch(S);
      const r = await db.rpc('learn_state_put', { user_id: s.user_id, state: S, expected_version: version });
      if (r && r.ok) return S;
    }
    throw new HttpError(409, 'busy', { message: LEARN_MSG.busy });
  }

  /* ---- exams & analytics (parts/64-exams.mjs) share this learner state, the commit and the exam grading ---- */
  const exams = createExams({ fetchImpl, log, limit, secretOf: secretOf || ((env) => env.APP_SECRET), loadState, submitExam, ensurePool });

  /* ---- curriculum routes (textbook map, search, error reports, admin review queue, final-exam blueprint) ---- */
  async function curRoute({ method, path, url, request, env, db, s, readJson }) {
    if (!(await curOn(db))) throw new HttpError(503, 'curriculum_not_ready', { message: CUR_MSG.not_ready });
    if (method === 'GET' && path === '/api/learn/curriculum') {
      let stream = url.searchParams.get('stream'), grade = int(url.searchParams.get('grade'), 0, 0, 12);
      if (!url.searchParams.has('stream') && !url.searchParams.has('grade') && url.searchParams.get('all') !== '1') {   /* default: the student's own books */
        const p = lmProfile((await loadState(db, s.user_id)).S.personal);
        if (p.stream) { stream = p.stream; grade = lmGrades(p).length === 1 ? lmGrades(p)[0] : 0; }
      }
      await limit(db, 'learn:cur:' + s.user_id, 600, 120);
      return { ok: true, streams: CUR_STREAMS, subjects: CUR_SUBJECT_FA,
        books: await db.rpc('cur_tree', { stream: stream && CUR_STREAMS[stream] ? stream : null, grade: grade >= 10 ? grade : null }),
        source: { name: 'کتاب‌های درسی رسمی سال تحصیلی ۱۴۰۵-۱۴۰۶', url: 'http://chap.sch.ir' } };
    }
    if (method === 'GET' && path === '/api/learn/search') {
      const q = cleanText(url.searchParams.get('q'), 300);
      if (!q) throw new HttpError(400, 'validation');
      await limit(db, 'learn:search:' + s.user_id, 600, 60);
      const r = await db.rpc('cur_search', { q, limit: int(url.searchParams.get('limit'), 5, 1, 10) });
      const lessons = (r && Array.isArray(r.lessons) ? r.lessons : []).map((l) => ({ ...l, cite: curCite(l) }));
      const passages = (r && Array.isArray(r.passages) ? r.passages : []).map((p) => ({ ...p, cite: curCite({ ...p, page_from: p.page, page_to: p.page }) }));
      return { ok: true, lessons, passages };
    }
    if (method === 'GET' && path === '/api/learn/blueprint') {
      const code = String(url.searchParams.get('book') || '');
      if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'validation');
      return { ok: true, book: code, parts: await db.rpc('cur_blueprint_get', { book_code: code }) };
    }
    if (method === 'POST' && path === '/api/learn/report') {               /* «گزارش اشتباه» on a question the student has seen */
      const b = await readJson(request, 2048);
      const qid = String(b.bankId || b.questionId || '');
      if (!UUID.test(qid)) throw new HttpError(400, 'validation');
      const reason = CUR_REPORT_REASONS[b.reason] ? b.reason : 'other';
      await limit(db, 'learn:report:' + s.user_id, 86400, 30);
      const r = await db.rpc('learn_report_add', { question_id: qid, user_id: s.user_id, reason, note: cleanText(b.note, 500) || null, via: 'platform' });
      if (!r || !r.ok) throw new HttpError(r && r.reason === 'not_found' ? 404 : 400, (r && r.reason) || 'bad_request');
      return { ok: true, duplicate: !!r.duplicate, message: r.duplicate ? CUR_MSG.reported_dup : CUR_MSG.reported, reasons: CUR_REPORT_REASONS };
    }
    if (path.startsWith('/api/learn/admin/')) {                            /* the review queue: admins (ADMIN_TG_IDS) only */
      if (!s.tg_id || !isAdminId(env, s.tg_id)) throw new HttpError(403, 'forbidden', { message: CUR_MSG.forbidden });
      if (method === 'GET' && path === '/api/learn/admin/reports') return { ok: true, queue: await db.rpc('learn_report_queue', { limit: int(url.searchParams.get('limit'), 10, 1, 50) }), reasons: CUR_REPORT_REASONS };
      if (method === 'POST' && path === '/api/learn/admin/report-resolve') {
        const b = await readJson(request, 4096), qid = String(b.questionId || '');
        if (!UUID.test(qid) || !['retire', 'keep', 'fix'].includes(b.action)) throw new HttpError(400, 'validation');
        const fix = b.action === 'fix' && learnObj(b.fix) ? { correct_index: Number.isInteger(b.fix.correctIndex) ? b.fix.correctIndex : null, explanation: cleanText(b.fix.explanation, 1200) || null } : undefined;
        const r = await db.rpc('learn_report_resolve', { question_id: qid, action: b.action, by: 'tg:' + s.tg_id, ...(fix ? { fix } : {}) });
        if (!r || !r.ok) throw new HttpError(r && r.reason === 'not_found' ? 404 : 400, (r && r.reason) || 'bad_request');
        log('learn_report_resolved', { action: b.action });
        return { ok: true, status: r.status };
      }
    }
    return undefined;
  }

  /* router: returns a JSON body, or undefined when the path is not ours. The caller has ALREADY checked session + live access. */
  async function route({ method, path, url, request, env, db, s, ctx, readJson, ih }) {
    if (method === 'GET' && path === '/api/learn/state') { const { S } = await loadState(db, s.user_id); const p = lmProfile(S.personal); return { ok: true, state: S, topics: myTopics(S).map((t) => t.title), allTopics: lmScopeTopics(LEARN_TOPICS, p).map((t) => ({ id: t.id, subject: t.subject, grade: t.grade, title: t.title })), subjects: p.stream ? lmScopeSubjects(p).reduce((o, k) => { o[k] = LEARN_SUBJECTS[k]; return o; }, {}) : LEARN_SUBJECTS, profile: lmOnboarded(p) ? { grade: p.grade, stream: p.stream, target: p.target, label: lmLabel(p) } : null }; }
    if (method === 'GET' && path === '/api/learn/home') { const { S } = await loadState(db, s.user_id); return { ok: true, ...learnHomeView(S), state: S }; }
    if (method === 'GET' && path === '/api/learn/progress') { const { S } = await loadState(db, s.user_id); return { ok: true, subject: S.subject, trend: S.trend.slice(), mastery: { ...S.mastery } }; }
    if (method === 'GET' && path === '/api/learn/mistakes') return { ok: true, ...(await mistakes(db, s)) };
    if (method === 'GET' && path === '/api/learn/bedtime-review') {
      const { S } = await loadState(db, s.user_id);
      const misses = Object.entries(S.misses || {}).filter(([, m]) => m && !m.resolved && m.miss > 0).sort((a, b) => (b[1].miss | 0) - (a[1].miss | 0)).slice(0, 3);
      return { ok: true, count: misses.length, items: misses.map(([concept, m]) => ({ concept, topic: m.topic || '', miss: m.miss | 0 })) };
    }
    if (method === 'GET' && path === '/api/learn/quick-one') {
      const q = await question(env, db, s, { difficulty: 'easy', mode: 'quick' }, ctx);
      return { ok: true, mode: 'quick', ...q };
    }
        if (method === 'GET' && path === '/api/learn/offline-pack') {
      const { S } = await loadState(db, s.user_id);
      const p = lmProfile(S.personal);
      const topics = lmScopeTopics(LEARN_TOPICS, p).slice(0, 8).map((t) => t.id);
      const cands = topics.length ? await db.rpc('learn_bank_candidates', { topic_ids: topics, limit: 20 }).catch(() => []) : [];
      const ids = (Array.isArray(cands) ? cands : []).map((x) => x && x.id).filter(Boolean).slice(0, 20);
      const rows = ids.length ? await db.rpc('learn_questions_get', { ids }).catch(() => []) : [];
      return { ok: true, ...pqBuildOfflinePack({ questions: rows, profile: p, limit: 20 }) };
    }
        if (method === 'GET' && path === '/api/learn/exams') return { ok: true, exams: await db.rpc('learn_exam_list', { user_id: s.user_id, limit: int(url.searchParams.get('limit'), 10, 1, 50) }) };
    let m;
    if (method === 'GET' && (m = path.match(/^\/api\/learn\/exam\/([^/]+)$/))) return { ok: true, ...(await examGet(db, s, m[1])) };
    if (/^\/api\/learn\/(analytics|strategy|adaptive\/plan|mock\/|final\/|weekly$)/.test(path)) {
      const r = await exams.route({ method, path, url, request, env, db, s, ctx, readJson });
      if (r !== undefined) return r;
    }
    if (path.startsWith('/api/learn/curriculum') || path === '/api/learn/report' || path.startsWith('/api/learn/admin/') || path === '/api/learn/search' || path === '/api/learn/blueprint') {
      const r = await curRoute({ method, path, url, request, env, db, s, readJson });
      if (r !== undefined) return r;
    }
    if (method !== 'POST') return undefined;
    if (path === '/api/learn/question') return { ok: true, ...(await question(env, db, s, await readJson(request, 2048), ctx)) };
    if (path === '/api/learn/question-from-mistake') {
      const b = await readJson(request, 1024).catch(() => ({})) || {};
      const { S } = await loadState(db, s.user_id);
      const misses = Object.entries(S.misses || {}).filter(([, m]) => m && !m.resolved && m.miss > 0).sort((a, b2) => (b2[1].miss | 0) - (a[1].miss | 0));
      const targetConcept = String(b.concept || (misses[0] && misses[0][0]) || '').slice(0, 80);
      const targetTopic = String(b.topic || (misses[0] && misses[0][1] && misses[0][1].topic) || '').slice(0, 80);
      const qRes = await question(env, db, s, { topic: targetTopic || undefined, difficulty: 'medium', mode: 'mistake_review' }, ctx);
      return { ok: true, targetedConcept: targetConcept || null, targetedTopic: targetTopic || null, ...qRes };
    }
    if (path === '/api/learn/admin/import') {
      if (!s.tg_id || !isAdminId(env, s.tg_id)) throw new HttpError(403, 'forbidden');
      const b = await readJson(request, 128 * 1024);
      const topic = LEARN_TOPICS.find((t) => t.id === (b && b.topicId));
      if (!topic) throw new HttpError(400, 'invalid_topic');
      const res = impValidateBatch({ meta: b && b.meta, items: (b && (b.questions || b.items)) || [], topic });
      if (!res.ok) throw new HttpError(400, 'validation', { errors: res.errors });
      if (!res.valid.length) throw new HttpError(422, 'no_valid_questions', { rejected_count: res.rejected.length, rejected: res.rejected });
      const questions = await Promise.all(res.valid.map(async (q) => ({
        subject: q.subject, topic_id: q.topic_id, topic: q.topic, concept: q.concept, difficulty: q.difficulty,
        stem: q.stem, options: q.options, correct_index: q.correct_index, explanation: q.explanation,
        why_tempting: q.why_tempting || '', mistake_kind: q.mistake_kind || 'conceptual',
        source: 'seed', model: null, stem_hash: await learnStemHash(q.stem),
      })));
      let saved;
      try {
        saved = await db.rpc('learn_import_batch_apply', {
          meta: res.provenance,
          topic: { id: topic.id, subject: topic.subject, title: topic.title },
          questions,
        });
      } catch (_) {
        throw new HttpError(503, 'import_unavailable');
      }
      if (!saved || saved.ok !== true || saved.inserted !== questions.length) {
        const reason = saved && saved.reason;
        if (reason === 'duplicate_batch' || reason === 'duplicate_question' || reason === 'duplicate_questions') throw new HttpError(409, 'duplicate_import');
        if (reason && reason.startsWith('invalid_')) throw new HttpError(422, 'import_rejected');
        throw new HttpError(503, 'import_unavailable');
      }
      return { ok: true, imported: true, batch_id: saved.batch_id, valid_count: saved.inserted, rejected_count: res.rejected.length, rejected: res.rejected };
    }
    if (path === '/api/learn/admin/import-revoke') {
      if (!s.tg_id || !isAdminId(env, s.tg_id)) throw new HttpError(403, 'forbidden');
      const b = await readJson(request, 1024);
      const batchId = String((b && b.batch_id) || '').slice(0, 48);
      if (!/^[A-Za-z0-9_-]{4,48}$/.test(batchId)) throw new HttpError(400, 'validation');
      let revoked;
      try { revoked = await db.rpc('learn_import_batch_revoke', { batch_id: batchId }); }
      catch (_) { throw new HttpError(503, 'revoke_unavailable'); }
      if (!revoked || revoked.ok !== true) {
        if (revoked && revoked.reason === 'batch_not_found') throw new HttpError(404, 'batch_not_found');
        throw new HttpError(503, 'revoke_unavailable');
      }
      return { ok: true, batch_id: batchId, revoked: true, retired_count: revoked.retired || 0 };
    }
    if (path === '/api/learn/answer') return { ok: true, ...(await answer(env, db, s, await readJson(request, 2048))) };
    if (path === '/api/learn/solution') return { ok: true, ...(await solutionOf(db, s, await readJson(request, 1024))) };
    if (path === '/api/learn/coach') return { ok: true, ...(await coach(env, db, s, await readJson(request, 16 * 1024), ih)) };
    if (path === '/api/learn/exam/start') return { ok: true, ...(await examStart(env, db, s, await readJson(request, 2048), ctx)) };
    if (path === '/api/learn/exam/submit') return { ok: true, ...(await examSubmit(env, db, s, await readJson(request, 8 * 1024))) };
    if (path === '/api/learn/quality-vote') {
      const b = await readJson(request, 1024);
      const qid = String((b && b.questionId) || '').slice(0, 64);
      const vote = b && (b.vote === 'up' || b.vote === 'down') ? b.vote : '';
      if (!qid || !vote) throw new HttpError(400, 'validation');
      const reason = String((b && b.reason) || '').replace(/[<>]/g, '').slice(0, 200);
      const r = await db.rpc('learn_quality_vote_add', { p_user_id: s.user_id, p_question_id: qid, p_vote: vote, p_reason: reason }).catch(() => ({ ok: false, pending_sql: true }));
      return { ok: true, saved: !!(r && r.ok) };
    }
        if (path === '/api/learn/correct-mistake') {
      const b = await readJson(request, 1024), key = typeof b.conceptTag === 'string' ? b.conceptTag.slice(0, 80) : '';
      await setProfile(db, s, (S) => { if (key && S.misses[key]) S.misses[key].userLabel = cleanText(b.category, 40) || null; });
      return { ok: true };
    }
    if (path === '/api/learn/profile/name') {
      const b = await readJson(request, 1024), name = cleanText(b.name, 40);
      if (!name) throw new HttpError(400, 'validation');
      await setProfile(db, s, (S) => { S.name = name; });
      return { ok: true, name };
    }
    if (path === '/api/learn/profile/exam-goal') {
      const b = await readJson(request, 1024), subject = cleanText(b.subject, 40), t = Date.parse(b.examDateISO);
      if (!subject || isNaN(t)) throw new HttpError(400, 'validation');
      const S = await setProfile(db, s, (x) => { x.subject = subject; x.examDateISO = new Date(t).toISOString(); });
      return { ok: true, subject: S.subject, examDateISO: S.examDateISO };
    }
    return undefined;
  }
  return { route, topup, ensurePool, exams, mistakes, solutionOf };
}
