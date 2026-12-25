/* Bank Pro: the teaching layer of every question in the bank, and the stricter quality gate in front of it.
   - Each new question carries a step-by-step solution (گام‌به‌گام), the traps of its wrong options, skill and concept tags,
     a time target and its textbook chapter. All of it is ORIGINAL: the writer is told never to copy past Konkur questions,
     commercial test books or the textbook's own text, and the lint below rejects the usual traces of copying.
   - Quality gate, after the strict shape check (learnValidate): Persian lint (fixes letter forms, rejects brand/model names,
     English-heavy text, catch-all options, copied-source markers) → answer-key consistency (the solution must not point at
     another option and must contain the key's numbers) → near-duplicate check against this chapter's bank → the existing
     blind solve → a SECOND independent solve-and-review pass that sees the key and the steps. Any disagreement = rejected.
   - Storage degrades gracefully: the steps always ride inside `explanation` as «گام ۱: …» lines (any old reader still shows
     a readable solution), and when RUN_THIS_BANK_IN_SUPABASE.sql is in, the structured row also goes to learn_question_pro. */

const BANK_SKILLS = Object.freeze({
  recall: 'یادآوری دقیق کتاب', concept: 'درک مفهومی', calculation: 'محاسبه', graph: 'تحلیل نمودار و شکل', experiment: 'تحلیل آزمایش',
  multi_step: 'استدلال چندمرحله‌ای', comparison: 'مقایسه و تمایز', application: 'کاربرد در موقعیت تازه',
});
const BANK_SKILL_KEYS = Object.freeze(Object.keys(BANK_SKILLS));
const BANK_TIME_DEFAULT = Object.freeze({ easy: 45, medium: 75, hard: 110 });
const BANK_GRADE_FA = Object.freeze({ 10: 'دهم', 11: 'یازدهم', 12: 'دوازدهم' });
const BANK_FA_ORD = ['اول', 'دوم', 'سوم', 'چهارم'];

/* the extra fields the writer returns (merged into LEARN_GEN_SCHEMA in 57-learn.mjs, so both generators ask for them) */
const BANK_GEN_PROPS = Object.freeze({
  steps: { type: 'ARRAY', items: { type: 'STRING' }, minItems: 2, maxItems: 6 },
  traps: { type: 'ARRAY', items: { type: 'OBJECT', required: ['option', 'why'], properties: { option: { type: 'INTEGER' }, why: { type: 'STRING' } } } },
  skills: { type: 'ARRAY', items: { type: 'STRING', enum: BANK_SKILL_KEYS.slice() } },
  concepts: { type: 'ARRAY', items: { type: 'STRING' } },
  time_target_s: { type: 'INTEGER' },
});
/* one compact paragraph appended to both writers' system prompts */
const BANK_GEN_SYS = ' سؤال‌ها کاملاً تألیفی و تازه باشند: هیچ سؤالی از کنکورهای سال‌های قبل، کتاب‌های کمک‌درسی یا آزمون‌های آزمایشی را نقل یا بازنویسی نکن و متن کتاب درسی را رونویسی نکن؛ نام سال، آزمون یا ناشر را ننویس. '
  + 'explanation فقط خلاصهٔ یک‌دوجمله‌ای ایدهٔ اصلی است. steps: ۲ تا ۵ گام کوتاه راه‌حل، هر گام یک کار مشخص (مفهوم کتاب، رابطه، جای‌گذاری، نتیجه)؛ گام آخر جواب را با متن همان گزینه بگوید. '
  + 'traps: برای هر گزینهٔ نادرست (option = شمارهٔ آن از ۰) یک جملهٔ کوتاه که چرا غلط و چرا فریبنده است. skills: ۱ تا ۳ مهارت از فهرست. concepts: حداکثر ۳ مفهوم مرتبط کتاب. '
  + 'time_target_s: زمان منطقی حل در جلسهٔ کنکور به ثانیه (۲۰ تا ۲۴۰).';

/* ------------------------------------------------------------------ Persian lint */
const BANK_BRAND_RE = /gemini|google|openai|chat\s*gpt|\bgpt[-\s]?\d|claude|llama|گوگل|جمینای|جمنای|جِمینای|مدل زبانی|language model/i;
const BANK_COPY_RE = /(?:کنکور|سراسری|خارج از کشور|آزمون آزمایشی|قلم[\u200c ]?چی|کانون فرهنگی|گاج|خیلی سبز|مهروماه)\s*[-–(]?\s*(?:سال\s*)?[۰-۹0-9]{2,4}|قلم[\u200c ]?چی|کانون فرهنگی آموزش|انتشارات گاج|خیلی سبز|مهروماه/;
const BANK_CATCHALL_RE = /^(?:همه(?:[\u200c ]?ی)? (?:موارد|گزینه[\u200c ]?ها)|هیچ[\u200c ]?کدام|موارد [الفبجد] و [الفبجد])/;
const BANK_EN_RE = /\b(?:the|and|which|answer|option|correct|following|is|are)\b/i;
/* fixes letter forms and spacing; returns the cleaned text */
function bankFixFa(s) {
  return String(s == null ? '' : s).replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/\s+([،؛:.؟!])/g, '$1').replace(/([؟!])\1+/g, '$1').replace(/\.{4,}/g, '…').replace(/[ \t]{2,}/g, ' ').trim();
}
/* {issues:[…]} for the whole question (stem + options + explanation + steps + traps) */
function bankLint(q, pro) {
  const issues = [];
  const prose = [q.stem, q.explanation].concat(pro && pro.steps ? pro.steps : []).join(' ');
  const all = [prose, (q.options || []).join(' '), q.why_tempting || '', pro && pro.traps ? pro.traps.map((t) => t.why).join(' ') : ''].join(' ');
  if (BANK_BRAND_RE.test(all)) issues.push('lint_brand');
  if (BANK_COPY_RE.test(all)) issues.push('lint_copied_source');
  if ((q.options || []).some((o) => BANK_CATCHALL_RE.test(String(o).trim()))) issues.push('lint_catch_all');
  if (bankLengthCue(q)) issues.push('lint_length_cue');
  const latin = (prose.match(/[A-Za-z]/g) || []).length, fa = (prose.match(/[\u0600-\u06ff]/g) || []).length;
  if (latin > 14 && latin > fa * 0.45) issues.push('lint_latin_heavy');
  if (BANK_EN_RE.test(prose.replace(/[A-Z][a-z]?\d*/g, ' '))) issues.push('lint_english');
  if (/lorem|todo|xxx|\?\?\?/i.test(all)) issues.push('lint_placeholder');
  return { ok: !issues.length, issues };
}

/* ------------------------------------------------------------------ answer-key consistency (deterministic) */
const bankDigits = (s) => String(s == null ? '' : s).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[٫،](?=\d)/g, '.');
const bankNums = (s) => (bankDigits(s).match(/\d+(?:\.\d+)?/g) || []).map((n) => String(Number(n)));
/* which option does a piece of solution text name? «گزینهٔ ۲» / «گزینهٔ دوم» / «گزینهٔ ب» → index, else null */
function bankOptionNamed(text) {
  const t = bankDigits(text).replace(/\u200c/g, ' ');
  const m = /گزینه(?:\s*ی|ٔ|\s*ٔ)?\s*(?:شماره\s*)?(\d|اول|دوم|سوم|چهارم|الف|ب|ج|د)(?![\u0600-\u06ff\d])/.exec(t);
  if (!m) return null;
  const v = m[1];
  if (/^\d$/.test(v)) return Number(v) >= 1 && Number(v) <= 4 ? Number(v) - 1 : null;
  const i = BANK_FA_ORD.indexOf(v); if (i >= 0) return i;
  return { الف: 0, ب: 1, ج: 2, د: 3 }[v] ?? null;
}
function bankKeyCheck(q, pro) {
  const steps = pro && pro.steps ? pro.steps : [];
  const last = steps.length ? steps[steps.length - 1] : q.explanation;
  const named = bankOptionNamed(last);
  if (named !== null && named !== q.correct_index) return { ok: false, reason: 'key_mismatch' };
  const key = String(q.options[q.correct_index] || '');
  const kn = bankNums(key);
  if (kn.length && kn.length <= 3 && key.length <= 40) {                 /* a numeric answer: its numbers must appear in the worked solution */
    const hay = new Set(bankNums(q.explanation + ' ' + steps.join(' ')));
    if (!kn.every((n) => hay.has(n))) return { ok: false, reason: 'key_not_in_solution' };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ near-duplicates */
function bankGrams(s) {
  const t = learnNorm(s), g = new Set();
  for (let i = 0; i + 3 <= t.length; i++) g.add(t.slice(i, i + 3));
  return g;
}
function bankSim(a, b) {
  const A = a instanceof Set ? a : bankGrams(a), B = b instanceof Set ? b : bankGrams(b);
  if (!A.size || !B.size) return 0;
  let n = 0; for (const x of A) if (B.has(x)) n++;
  return n / (A.size + B.size - n);
}
/* same wording (≥ 0.82 trigram Jaccard) with the same numbers, or practically identical (≥ 0.95) = a near-duplicate.
   A numeric variant (same frame, different givens) is a different practice item and stays. */
function bankNearDup(stem, pool) {
  const G = bankGrams(stem), N = bankNums(stem).sort().join(',');
  for (const p of pool) {
    const s = bankSim(G, p.g || bankGrams(p.stem));
    if (s >= 0.95 || (s >= 0.82 && (p.n !== undefined ? p.n : bankNums(p.stem).sort().join(',')) === N)) return true;
  }
  return false;
}
const bankPoolEntry = (stem) => ({ stem, g: bankGrams(stem), n: bankNums(stem).sort().join(',') });
/* this chapter's existing stems (two reads: ids, then the rows), for the near-duplicate check; [] on any error */
async function bankExistingStems(db, topicId, n = 60) {
  try {
    const c = await db.rpc('learn_bank_candidates', { topic_ids: [topicId], limit: n });
    const ids = (Array.isArray(c) ? c : []).map((x) => x && x.id).filter(Boolean);
    if (!ids.length) return [];
    const rows = await db.rpc('learn_questions_get', { ids });
    return (Array.isArray(rows) ? rows : []).map((r) => r && r.stem).filter(Boolean).map(bankPoolEntry);
  } catch (e) { return []; }
}

/* ------------------------------------------------------------------ the pro fields of one written item */
function bankChapterRef(topic, cite) {
  if (cite) return String(cite).slice(0, 240);
  if (!topic) return null;
  const subj = (typeof LEARN_SUBJECTS !== 'undefined' && LEARN_SUBJECTS[topic.subject]) || (typeof CUR_SUBJECT_FA !== 'undefined' && CUR_SUBJECT_FA[topic.subject]) || '';
  return (subj + (BANK_GRADE_FA[topic.grade] ? ' پایهٔ ' + BANK_GRADE_FA[topic.grade] : '') + '، فصل «' + String(topic.title || '').replace(/^ریاضی [۱۲۳]: /, '') + '»').trim().slice(0, 240);
}
const bankSentences = (s) => String(s || '').split(/(?<=[.!؟?؛])\s+/).map((x) => x.trim()).filter((x) => x.length >= 8);
/* raw = the writer's item, q = learnValidate's row. Returns the cleaned pro object (never throws). */
function bankPro(raw, q, topic, cite) {
  const r = raw && typeof raw === 'object' ? raw : {};
  let steps = (Array.isArray(r.steps) ? r.steps : []).map((s) => bankFixFa(learnClean(typeof s === 'string' ? s : '', 300)).replace(/^\s*(?:گام\s*)?[0-9۰-۹]+\s*[).:\-]\s*/, '').slice(0, 220)).filter((s) => s.length >= 6).slice(0, 6);
  let derived = false;
  if (steps.length < 2) { const ss = bankSentences(q.explanation).slice(0, 5); if (ss.length >= 2) { steps = ss.map((s) => s.slice(0, 220)); derived = true; } else steps = []; }
  const traps = [], seenT = new Set();
  for (const t of Array.isArray(r.traps) ? r.traps : []) {
    const o = t && Number.isInteger(t.option) ? t.option : -1, why = bankFixFa(learnClean(t && t.why, 300)).slice(0, 200);
    if (o < 0 || o > 3 || o === q.correct_index || seenT.has(o) || why.length < 6) continue;
    seenT.add(o); traps.push({ option: o, why });
  }
  const skills = [...new Set((Array.isArray(r.skills) ? r.skills : []).filter((k) => BANK_SKILL_KEYS.includes(k)))].slice(0, 3);
  const concepts = [...new Set((Array.isArray(r.concepts) ? r.concepts : []).map((c) => bankFixFa(learnClean(c, 80)).slice(0, 40)).filter((c) => c.length >= 2 && c !== q.concept))].slice(0, 3);
  const tt = Number.isInteger(r.time_target_s) ? r.time_target_s : NaN;
  const time = tt >= 20 && tt <= 240 ? tt : BANK_TIME_DEFAULT[q.difficulty] || 75;
  return { steps, steps_derived: derived, traps, skills: skills.length ? skills : ['concept'], concepts, time_target_s: time, chapter_ref: bankChapterRef(topic, cite) };
}
/* the steps ride inside explanation («گام ۱: …» lines) so every existing reader shows a full solution without the new table */
function bankCompose(q, pro) {
  ({ q, pro } = bankShuffle(q, pro));                                // storage time, after both solvers agreed on the generator's own order
  const summary = q.explanation;
  let steps = pro.steps_derived ? [] : pro.steps.slice();
  const build = () => summary + (steps.length ? '\n' + steps.map((s, i) => 'گام ' + learnFa(i + 1) + ': ' + s).join('\n') : '');
  let text = build();
  while (text.length > 1580 && steps.length) { steps.pop(); text = build(); }
  const why = q.why_tempting || pro.traps.map((t) => 'گزینهٔ ' + BANK_FA_ORD[t.option] + ': ' + t.why).join('؛ ').slice(0, 600);
  return { ...q, explanation: text, why_tempting: why };
}

/* ------------------------------------------------------------------ the second, independent solve-and-review pass */
const BANK_REVIEW_SCHEMA = {
  type: 'OBJECT', required: ['reviews'],
  properties: { reviews: { type: 'ARRAY', items: { type: 'OBJECT', required: ['n', 'solved_index', 'key_ok', 'steps_ok', 'single_answer', 'language_ok'],
    properties: { n: { type: 'INTEGER' }, solved_index: { type: 'INTEGER' }, key_ok: { type: 'BOOLEAN' }, steps_ok: { type: 'BOOLEAN' }, single_answer: { type: 'BOOLEAN' }, language_ok: { type: 'BOOLEAN' } } } } },
};
const BANK_REVIEW_SYS = 'تو بازبین ارشد و سخت‌گیر سؤال‌های کنکور ایران هستی. برای هر سؤال: ۱) اول خودت مستقل و دقیق حل کن و solved_index (۰ تا ۳) را بده. '
  + '۲) key_ok: کلید پیشنهادی درست است؟ ۳) steps_ok: همهٔ گام‌های راه‌حل از نظر علمی و محاسباتی درست‌اند و به همان کلید می‌رسند؟ '
  + '۴) single_answer: دقیقاً یک گزینه درست است و بقیه قطعاً نادرست؟ ۵) language_ok: فارسی معیار، روان، بی‌غلط و بی‌ابهام است؟ در هر شکی false بگذار.';
function bankReviewPrompt(items, ctx) {
  return (ctx ? ctx + '\n\n' : '') + items.map(({ q, pro }, i) => 'سؤال ' + i + ': ' + q.stem + '\n' + q.options.map((o, k) => k + ') ' + o).join('\n')
    + '\nکلید پیشنهادی: ' + q.correct_index + '\nراه‌حل: ' + (pro.steps.length ? pro.steps.map((s, k) => (k + 1) + ') ' + s).join(' ') : q.explanation)).join('\n\n')
    + '\n\nبرای هر سؤال n، solved_index، key_ok، steps_ok، single_answer و language_ok بده. خروجی فقط JSON.';
}
/* One review pass over `items` with `model` → Map(index → reason|null), or null when the call failed. The verdict rules are the same for every pass. */
async function bankReviewPass({ env, fetchImpl, log, items, ctx, model, thinking, hint }) {
  const c = learnCfg(env), t = timeout(28000);
  let r;
  try {
    const system = BANK_REVIEW_SYS + (hint || '');
    r = await geminiJson({ env, fetchImpl, model, system, prompt: bankReviewPrompt(items, ctx), schema: BANK_REVIEW_SCHEMA, maxTokens: 3072, temperature: 0, thinkingBudget: thinking, signal: t.signal });
    if (!r.ok && /^provider_404$/.test(r.error) && model !== c.genModel) r = await geminiJson({ env, fetchImpl, model: c.genModel, system, prompt: bankReviewPrompt(items, ctx), schema: BANK_REVIEW_SCHEMA, maxTokens: 3072, temperature: 0, thinkingBudget: thinking, signal: t.signal });
  } finally { t.done(); }
  if (!r.ok) { if (log) log('bank_review_failed', { error: r.error }); return { error: r.error, why: null }; }
  const byN = new Map((Array.isArray(r.data && r.data.reviews) ? r.data.reviews : []).map((a) => [a && a.n, a]));
  const why = new Map();
  items.forEach((x, i) => {
    const a = byN.get(i);
    why.set(i, !a ? 'review_missing' : a.solved_index !== x.q.correct_index ? 'review_disagree' : a.key_ok !== true ? 'review_key' : a.steps_ok !== true ? 'review_steps'
      : a.single_answer !== true ? 'review_ambiguous' : a.language_ok !== true ? 'review_language' : null);
  });
  return { why };
}
/* a cheap single pass flags questions wrongly now and then (a rushed solve, a nit in the wording). Nothing is thrown away on ONE flag any more:
   a flagged question is re-reviewed by the strong model with room to think, and only when that also flags it is it rejected (2 of 2).
   If the two disagree (1 flag, 1 clear) a third, independent pass decides: the question is kept only if 2 of 3 passes cleared it.
   A re-check that cannot run (provider error, no time left) never rescues anything: the first verdict stands. */
const BANK_RECHECK_HINT = ' این بازبینی دوم است: هر سؤال را از صفر و مرحله‌به‌مرحله حل کن، بعد کلید و گام‌ها را بسنج؛ فقط وقتی false بگذار که اشکال علمی، محاسباتی یا ابهام واقعی پیدا کردی، نه برای نگارش جزئی.';
/* items = [{q, pro}] that already passed the blind solve → {keep:[…], rejected:{…}, rescued:n, error?} */
async function bankReview({ env, fetchImpl, log, items, ctx, t0 }) {
  const rejected = {};
  if (!items.length) return { keep: [], rejected, rescued: 0 };
  if (String(env.LEARN_REVIEW || '').toLowerCase() === 'off') return { keep: items.map((x) => ({ ...x, reviewed: false })), rejected, rescued: 0 };
  const c = learnCfg(env), model = env.LEARN_REVIEW_MODEL || c.verifyModel, start = Number.isFinite(t0) ? t0 : Date.now();
  const p1 = await bankReviewPass({ env, fetchImpl, log, items, ctx, model, thinking: 512 });
  if (p1.error) return { keep: [], rejected: { review_failed: items.length }, error: p1.error, rescued: 0 };
  const verdict = new Map(items.map((_, i) => [i, p1.why.get(i)]));
  const recheckOn = String(env.LEARN_REVIEW_RECHECK || '').toLowerCase() !== 'off';
  const flagged = items.map((_, i) => i).filter((i) => verdict.get(i));
  let rescued = 0;
  if (recheckOn && flagged.length && Date.now() - start < 40000) {
    const sub2 = flagged.map((i) => items[i]);
    const p2 = await bankReviewPass({ env, fetchImpl, log, items: sub2, ctx, model: c.genModel, thinking: 1024, hint: BANK_RECHECK_HINT });
    if (p2.why) {
      const split = [];                                              // flagged once, cleared once → needs the third opinion
      flagged.forEach((i, k) => { if (!p2.why.get(k)) split.push(i); });
      let p3 = null;
      if (split.length && Date.now() - start < 48000) p3 = await bankReviewPass({ env, fetchImpl, log, items: split.map((i) => items[i]), ctx, model: c.genModel, thinking: 2048, hint: BANK_RECHECK_HINT });
      if (p3 && p3.why) split.forEach((i, k) => { if (!p3.why.get(k)) { verdict.set(i, null); rescued++; } });   // 2 of 3 passes cleared it
    }
  }
  const keep = [];
  items.forEach((x, i) => {
    const why = verdict.get(i);
    if (why) { rejected[why] = (rejected[why] || 0) + 1; return; }
    keep.push({ ...x, reviewed: true });
  });
  return { keep, rejected, rescued };
}

/* a correct option far longer than every distractor gives itself away without any knowledge */
function bankLengthCue(q) {
  const o = q.options || [], ci = q.correct_index;
  if (o.length !== 4 || !Number.isInteger(ci)) return false;
  const right = String(o[ci] || '').length, other = Math.max(...o.filter((_, i) => i !== ci).map((x) => String(x).length));
  return right >= 40 && right > other * 2;
}
/* models favour certain answer positions, so the stored order is re-drawn from the stem hash (same question → same order).
   Skipped when any text points at an option by position («گزینهٔ ۲», «مورد اول»): moving it would break the explanation. */
const BANK_POSITION_REF_RE = /(?:گزینه|مورد)\S{0,2}\s*(?:ی\s*)?(?:شماره\s*)?(?:[1-4۱-۴]|اول|دوم|سوم|چهارم|الف|ب|ج|د)(?![\u0600-\u06ff0-9])/;
function bankShuffle(q, pro) {
  const texts = [q.stem, q.explanation, q.why_tempting || ''].concat(q.options, (pro && pro.steps) || [], ((pro && pro.traps) || []).map((t) => t.why));
  const hex = String(q.stem_hash || '');
  if (hex.length < 8 || texts.some((t) => BANK_POSITION_REF_RE.test(String(t).replace(/\u200c/g, ' ')))) return { q, pro };
  const order = [0, 1, 2, 3];                                        // order[new position] = old position
  for (let i = 3; i > 0; i--) {
    const j = (parseInt(hex.slice((3 - i) * 2, (3 - i) * 2 + 2), 16) || 0) % (i + 1);
    const t = order[i]; order[i] = order[j]; order[j] = t;
  }
  const to = (old) => order.indexOf(old);
  return {
    q: { ...q, options: order.map((i) => q.options[i]), correct_index: to(q.correct_index) },
    pro: pro && pro.traps ? { ...pro, traps: pro.traps.map((t) => ({ ...t, option: to(t.option) })) } : pro,
  };
}

/* validate → pro fields → lint → key check → near-duplicates (batch + this chapter's bank). Shared by both generators. */
async function bankPrepare({ items, topic, db, cite, learnTopicId }) {
  const rejected = {}, out = [], pool = await bankExistingStems(db, learnTopicId || topic.id);
  const bump = (k) => { rejected[k] = (rejected[k] || 0) + 1; };
  for (const it of items) {
    const fixed = it && typeof it === 'object' ? { ...it, stem: bankFixFa(it.stem), explanation: bankFixFa(it.explanation), why_tempting: bankFixFa(it.why_tempting),
      options: Array.isArray(it.options) ? it.options.map((o) => bankFixFa(o)) : it.options } : it;
    const v = learnValidate(fixed, topic);
    if (!v.ok) { bump(v.reason); continue; }
    const pro = bankPro(fixed, v.q, topic, cite);
    const lint = bankLint(v.q, pro);
    if (!lint.ok) { bump(lint.issues[0]); continue; }
    const kc = bankKeyCheck(v.q, pro);
    if (!kc.ok) { bump(kc.reason); continue; }
    v.q.stem_hash = await learnStemHash(v.q.stem);
    if (out.some((x) => x.q.stem_hash === v.q.stem_hash)) { bump('duplicate'); continue; }
    if (bankNearDup(v.q.stem, pool)) { bump('near_duplicate'); continue; }
    pool.push(bankPoolEntry(v.q.stem));
    out.push({ q: v.q, pro });
  }
  return { valid: out, rejected };
}
const bankMerge = (a, b) => { for (const [k, v] of Object.entries(b || {})) a[k] = (a[k] || 0) + v; return a; };

/* ------------------------------------------------------------------ storage of the structured row (optional SQL) */
let bankProMemo = { off: 0 };
const bankProOff = () => Date.now() < bankProMemo.off;
async function bankProPut(db, rows) {
  if (!rows.length || bankProOff()) return false;
  try { const r = await db.rpc('learn_pro_put', { items: rows }); return !!(r && r.ok); }
  catch (e) { bankProMemo = { off: Date.now() + 10 * 60e3 }; return false; }
}
async function bankProGet(db, ids) {
  const want = (ids || []).filter((x) => typeof UUID === 'undefined' || UUID.test(String(x || ''))).slice(0, 60);
  if (!want.length || bankProOff()) return new Map();
  try {
    const r = await db.rpc('learn_pro_get', { ids: want });
    return new Map((Array.isArray(r) ? r : []).filter((x) => x && x.id).map((x) => [x.id, x]));
  } catch (e) { bankProMemo = { off: Date.now() + 10 * 60e3 }; return new Map(); }
}
const bankProRow = (q, pro, meta) => ({ stem_hash: q.stem_hash, steps: pro.steps, traps: pro.traps, skills: pro.skills, concepts: pro.concepts,
  time_target_s: pro.time_target_s, chapter_ref: pro.chapter_ref, quality: { lint: 'ok', key_check: 'ok', near_dup: 'ok', blind_solve: 'agreed', review: meta && meta.reviewed ? 'agreed' : 'skipped', at: new Date().toISOString() } });

/* ------------------------------------------------------------------ the public solution of a question (after it is answered) */
function bankSolution(q, proRow) {
  if (!q) return null;
  const parsed = agrSolutionSteps(q.explanation);
  const steps = proRow && Array.isArray(proRow.steps) && proRow.steps.length ? proRow.steps.slice(0, 6).map((s) => String(s).slice(0, 240)) : parsed.steps;
  const traps = proRow && Array.isArray(proRow.traps) ? proRow.traps.filter((t) => t && Number.isInteger(t.option) && t.option >= 0 && t.option <= 3)
    .map((t) => ({ letter: LEARN_LETTERS[t.option], why: String(t.why || '').slice(0, 240) })) : [];
  const skills = (proRow && Array.isArray(proRow.skills) ? proRow.skills : []).filter((k) => BANK_SKILLS[k]).map((k) => ({ key: k, fa: BANK_SKILLS[k] }));
  const tt = proRow && Number.isInteger(proRow.time_target_s) ? proRow.time_target_s : BANK_TIME_DEFAULT[q.difficulty] || null;
  return { summary: parsed.summary || q.explanation, steps, traps, skills, concepts: proRow && Array.isArray(proRow.concepts) ? proRow.concepts.slice(0, 3) : [],
    concept: q.concept || null, timeTargetSec: tt, chapterRef: (proRow && proRow.chapter_ref) || q.cite || bankChapterRef(LEARN_TOPIC_BY_ID.get(q.topic_id), null) };
}

/* ------------------------------------------------------------------ the tutor's teaching focus (compact; from THIS student's real data) */
/* level from the student's real ability; open misconceptions to revisit; one firm teaching rule. ≤ 420 chars. */
function bankTutorFocus(S) {
  if (!S) return '';
  const th = S.ability && S.ability.all ? S.ability.all[0] : 1500, n = S.attempts | 0;
  const level = n < 8 ? 'هنوز نامعلوم (از سؤال ساده شروع کن)' : th < 1420 ? 'پایه' : th < 1580 ? 'متوسط' : 'پیشرفته';
  const open = Object.entries(S.misses || {}).filter(([, m]) => m && !m.resolved && m.miss >= 1).sort((a, b) => b[1].miss - a[1].miss || (b[1].lastAt || 0) - (a[1].lastAt || 0)).slice(0, 3)
    .map(([c, m]) => c + (m.miss >= 2 ? ' ×' + learnFa(m.miss) : ''));
  return ('\n\nسطح دانش‌آموز: ' + level + '. ' + (open.length ? 'گره‌های بازِ دفتر اشتباهش: ' + open.join('، ') + '؛ اگر پرسش به این‌ها ربط دارد، صریح وصلش کن. ' : '')
    + 'روش: اول مفهوم کتاب را نام ببر، بعد فقط یک سؤال راهنما بپرس؛ اگر باز گیر کرد، گام بعدی را بگو نه همه را. سختی مثال را با سطحش تنظیم کن.').slice(0, 420);
}
/* adaptive difficulty from real mistakes: a concept missed twice or more in this chapter pulls the target down one notch */
function bankAdaptTarget(S, topicTitle, tgt) {
  const rec = Object.entries(S && S.misses ? S.misses : {}).filter(([, m]) => m && !m.resolved && m.topic === topicTitle && m.miss >= 2).sort((a, b) => b[1].miss - a[1].miss)[0];
  if (!rec || !tgt) return { tgt, concept: null };
  const order = ['easy', 'medium', 'hard'], i = Math.max(0, order.indexOf(tgt.difficulty) - 1);
  return { tgt: { ...tgt, rating: Math.round((tgt.rating || 1500) - 120), difficulty: order[i] }, concept: rec[0] };
}
