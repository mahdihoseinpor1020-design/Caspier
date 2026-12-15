/* ============================================================================================================================
   Learner model — the student's profile («پروندهٔ من»), grade/stream scope, memory items and the nightly learning algorithms.
   SHARED and PURE: no I/O, no globals from other files, every top-level name starts with lm / LM_.
     • the platform worker includes it (worker.src.mjs → parts/58-learner-model.mjs)
     • the bot bundle appends the SAME file (cloudflare_workers/_work/build.py), so both read and write one profile shape
     • other features (tutor, exams, coach) may call these functions; please add new ones here rather than copying them.
   Storage (not here): cloudflare_workers/RUN_THIS_PROFILE_IN_SUPABASE.sql (student_profile, student_memory, student_nightly_runs);
   before that file is run, the scope part of the profile lives in learn_state.data.personal (see learnState in 57-learn.mjs).
   Brand rule: only «کاسپیر» reaches students; nothing here names a model or a provider.
   ============================================================================================================================ */

const LM_GRADES = Object.freeze({ 10: 'دهم', 11: 'یازدهم', 12: 'دوازدهم', 13: 'فارغ‌التحصیل' });
const LM_STREAMS = Object.freeze({ tajrobi: 'تجربی', riazi: 'ریاضی', ensani: 'انسانی' });
const LM_TARGETS = Object.freeze({ konkur: 'کنکور', final: 'امتحان نهایی', both: 'کنکور و امتحان نهایی' });
const LM_STYLES = Object.freeze({ simple: 'ساده و قدم‌به‌قدم', normal: 'معمولی', deep: 'عمیق و کامل' });
const LM_PACES = Object.freeze({ slow: 'آرام', normal: 'متعادل', fast: 'تند' });
const LM_MEM_KINDS = Object.freeze({ goal: 'هدف', struggle: 'جای سخت', strength: 'نقطهٔ قوت', pref: 'سلیقه', habit: 'عادت', note: 'یادداشت', fact: 'دربارهٔ من', session: 'خلاصهٔ جلسه', mistake: 'الگوی خطا' });
const LM_MEM_SOURCES = Object.freeze({ student: 'خودت نوشتی', chat: 'از گفت‌وگو', nightly: 'جمع‌بندی شبانه', coach: 'مربی', onboarding: 'شروع کار' });
const LM_MISTAKE_FA = Object.freeze({
  knowledge_gap: 'شکاف دانشی', conceptual_misunderstanding: 'بدفهمی مفهومی', prerequisite_weakness: 'ضعف پیش‌نیاز',
  procedural_error: 'خطای روندی', calculation_error: 'خطای محاسباتی', reading_error: 'بدخوانی سؤال',
  distractor_confusion: 'گول گزینهٔ مشابه', careless: 'بی‌دقتی', time_pressure_failure: 'فشار زمان',
  transfer_failure: 'انتقال به موقعیت تازه', multi_step_failure: 'استدلال چندمرحله‌ای'
});
const LM_MEM_MAX = 60;            // items per student (oldest non-student items are dropped first)
const LM_MEM_TEXT = 200;          // characters per item
/* subjects of the original question bank (LEARN_TOPICS) each stream studies. Physics of the riazi stream has its own books; the
   chapter titles of grades 10–12 match the tajrobi ones closely, so they share the original chapters until the textbook map is in. */
const LM_LEGACY_SUBJECTS = Object.freeze({ tajrobi: ['biology', 'chemistry', 'physics', 'math'], riazi: ['physics', 'chemistry', 'math'], ensani: [] });
/* core subjects of each stream in the official textbook map (data/curriculum/books-1405.json, kind = core) */
const LM_CUR_SUBJECTS = Object.freeze({
  tajrobi: ['biology', 'chemistry', 'physics', 'math', 'geology', 'persian_lit', 'arabic', 'religion', 'english'],
  riazi: ['physics', 'chemistry', 'math', 'calculus', 'geometry', 'discrete', 'statistics', 'geology', 'persian_lit', 'arabic', 'religion', 'english'],
  ensani: ['literary_arts', 'math_stats', 'economics', 'logic', 'philosophy', 'psychology', 'sociology', 'history', 'geography', 'persian_lit', 'arabic', 'religion', 'english'],
});
const LM_BOX_MS = Object.freeze([10 * 60e3, 24 * 3600e3, 3 * 24 * 3600e3, 7 * 24 * 3600e3, 14 * 24 * 3600e3, 30 * 24 * 3600e3]);   // = LEARN_BOX_MS
const LM_TZ_MS = 210 * 60000;     // Asia/Tehran, UTC+03:30, no DST
const LM_HALF_LIFE_H = 72;        // default memory half-life the review boxes assume (hours)

const lmObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const lmClamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const lmFa = (v) => String(v == null ? '' : v).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
const lmTehranDay = (ms) => new Date(ms + LM_TZ_MS).toISOString().slice(0, 10);
const lmTehranHour = (ms) => new Date(ms + LM_TZ_MS).getUTCHours();

/* ------------------------------------------------------------------ profile shape */
function lmGrade(v) { const n = typeof v === 'number' ? v : parseInt(String(v == null ? '' : v).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)), 10); return LM_GRADES[n] ? n : null; }
function lmIso(v) { if (typeof v !== 'string' || !v) return null; const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; }
/* any stored / sent value → the canonical profile (unknown keys dropped) */
function lmProfile(raw) {
  const r = lmObj(raw) ? raw : {}, prefs = lmObj(r.prefs) ? r.prefs : {};
  return {
    v: 1,
    grade: lmGrade(r.grade),
    stream: LM_STREAMS[r.stream] ? r.stream : null,
    target: LM_TARGETS[r.target] ? r.target : null,
    examDateISO: lmIso(r.examDateISO),
    examDateAuto: r.examDateAuto === true,
    prefs: { style: LM_STYLES[prefs.style] ? prefs.style : null, pace: LM_PACES[prefs.pace] ? prefs.pace : null },
    onboardedAt: lmIso(r.onboardedAt), skippedAt: lmIso(r.skippedAt), nudgedAt: lmIso(r.nudgedAt),
  };
}
const lmOnboarded = (p) => !!(p && p.grade && p.stream);
/* onboarding is asked on the first open; after «بعداً» it is nudged again (a gentle card) every 3 days, never blocked */
function lmNeedsOnboarding(p, now = Date.now()) {
  if (lmOnboarded(p)) return { ask: false, nudge: false };
  const skipped = p && p.skippedAt ? Date.parse(p.skippedAt) : 0;
  if (!skipped) return { ask: true, nudge: true };
  return { ask: now - skipped > 3 * 864e5, nudge: true };
}
/* a patch from the student (onboarding, settings) → validated fields, or {error} */
function lmProfilePatch(body) {
  const b = lmObj(body) ? body : {}, out = {};
  if ('grade' in b) { const g = lmGrade(b.grade); if (!g) return { error: 'grade' }; out.grade = g; }
  if ('stream' in b) { if (!LM_STREAMS[b.stream]) return { error: 'stream' }; out.stream = b.stream; }
  if ('target' in b) { if (b.target !== null && !LM_TARGETS[b.target]) return { error: 'target' }; out.target = b.target || null; }
  if ('examDateISO' in b) {
    if (b.examDateISO === null || b.examDateISO === '') out.examDateISO = null;
    else { const t = lmIso(b.examDateISO); if (!t) return { error: 'exam_date' }; const ms = Date.parse(t); if (ms < Date.now() - 864e5 || ms > Date.now() + 4 * 366 * 864e5) return { error: 'exam_date' }; out.examDateISO = t; out.examDateAuto = false; }
  }
  if (lmObj(b.prefs)) {
    out.prefs = {};
    if ('style' in b.prefs) { if (b.prefs.style !== null && !LM_STYLES[b.prefs.style]) return { error: 'style' }; out.prefs.style = b.prefs.style || null; }
    if ('pace' in b.prefs) { if (b.prefs.pace !== null && !LM_PACES[b.prefs.pace]) return { error: 'pace' }; out.prefs.pace = b.prefs.pace || null; }
  }
  return { patch: out };
}
function lmApplyPatch(p, patch, now = Date.now()) {
  const n = lmProfile({ ...p, ...patch, prefs: { ...(p && p.prefs), ...((patch && patch.prefs) || {}) } });
  if (lmOnboarded(n) && !n.onboardedAt) n.onboardedAt = new Date(now).toISOString();
  if (!n.target && lmOnboarded(n)) n.target = n.grade >= 12 ? 'konkur' : 'both';
  if (lmOnboarded(n) && (!n.examDateISO || n.examDateAuto) && !(patch && 'examDateISO' in patch)) { n.examDateISO = lmDefaultExamDate(n, now); n.examDateAuto = true; }
  return n;
}

/* ------------------------------------------------------------------ Jalali (only what the default exam date needs) */
function lmJalaliToGregorian(jy, jm, jd) {
  jy += 1595;
  let days = -355668 + 365 * jy + Math.floor(jy / 33) * 8 + Math.floor(((jy % 33) + 3) / 4) + jd + (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  let gy = 400 * Math.floor(days / 146097); days %= 146097;
  if (days > 36524) { gy += 100 * Math.floor(--days / 36524); days %= 36524; if (days >= 365) days++; }
  gy += 4 * Math.floor(days / 1461); days %= 1461;
  if (days > 365) { gy += Math.floor((days - 1) / 365); days = (days - 1) % 365; }
  let gd = days + 1;
  const ml = [0, 31, (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 1; for (; gm <= 12 && gd > ml[gm]; gm++) gd -= ml[gm];
  return Date.UTC(gy, gm - 1, gd);
}
function lmJalaliYear(ms) { const d = new Date(ms + LM_TZ_MS); const gy = d.getUTCFullYear(); return Date.UTC(gy, d.getUTCMonth(), d.getUTCDate()) >= lmJalaliToGregorian(gy - 621, 1, 1) ? gy - 621 : gy - 622; }
/* an honest, editable default: Konkur around mid-Ordibehesht, the final exams from the start of Khordad (09:00 Tehran) */
function lmDefaultExamDate(p, now = Date.now()) {
  const final = p && p.target === 'final', jm = final ? 3 : 2, jd = final ? 1 : 15;
  const at = (jy) => lmJalaliToGregorian(jy, jm, jd) + (9 * 60 - 210) * 60000;
  let jy = lmJalaliYear(now); if (at(jy) <= now) jy++;
  const g = p && p.grade;
  if (!final && (g === 10 || g === 11)) jy += 12 - g;              // Konkur comes after grade 12
  return new Date(at(jy)).toISOString();
}

/* ------------------------------------------------------------------ scope: what this student studies */
/* grades whose books are in scope: the final exam is the current grade only; Konkur covers everything up to the current grade */
function lmGrades(p) {
  const g = p && p.grade;
  if (!g) return [10, 11, 12];
  if (p.target === 'final') return [Math.min(12, g)];
  return [10, 11, 12].filter((x) => x <= Math.min(12, g));
}
function lmLegacyTopicOk(t, p) {
  if (!p || !p.stream || !t) return true;
  if (!LM_LEGACY_SUBJECTS[p.stream].includes(t.subject)) return false;
  if (p.stream === 'riazi' && t.subject === 'math' && t.grade > 10) return false;   // ریاضی ۲ و ۳ تجربی ≠ حسابان/هندسهٔ ریاضی
  return lmGrades(p).includes(t.grade);
}
/* topics of the original bank in this student's scope (falls back to the list unchanged when nothing is set) */
function lmScopeTopics(topics, p) {
  if (!p || !p.stream) return topics;
  return topics.filter((t) => lmLegacyTopicOk(t, p));
}
function lmScopeSubjects(p) { return p && p.stream ? LM_LEGACY_SUBJECTS[p.stream].slice() : ['biology', 'chemistry', 'physics', 'math']; }
/* the curriculum books of this student's scope (rows shaped like data/curriculum books or cur_tree) */
function lmScopeBooks(books, p) {
  if (!p || !p.stream) return books;
  const grades = lmGrades(p), subj = LM_CUR_SUBJECTS[p.stream];
  return books.filter((b) => b && Array.isArray(b.streams) && b.streams.includes(p.stream) && grades.includes(b.grade) && (b.kind !== 'core' || subj.includes(b.subject)));
}
/* the learning goal text the older screens show (learn_state.subject) */
function lmSubjectLabel(p) {
  if (!lmOnboarded(p)) return null;
  if (p.target === 'final') return 'امتحان نهایی ' + LM_GRADES[Math.min(12, p.grade)];
  return 'کنکور ' + LM_STREAMS[p.stream];
}
function lmLabel(p) {
  if (!lmOnboarded(p)) return '';
  return 'پایهٔ ' + LM_GRADES[p.grade] + ' · ' + LM_STREAMS[p.stream] + (p.target ? ' · ' + LM_TARGETS[p.target] : '');
}

/* ------------------------------------------------------------------ memory items (short facts the student can see / fix / delete) */
/* nothing that identifies a person: no e-mail, phone-like digit runs, links or @handles; one line, ≤ 200 characters */
function lmMemText(t) {
  const s = String(t == null ? '' : t).normalize('NFC').replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '').replace(/https?:\/\/\S+|www\.\S+|t\.me\/\S+/gi, '').replace(/@\w{3,}/g, '')
    .replace(/[+]?[\d۰-۹٠-٩][\d۰-۹٠-٩\s-]{6,}[\d۰-۹٠-٩]/g, '').replace(/\s+/g, ' ').trim();
  return s.slice(0, LM_MEM_TEXT);
}
function lmMemItem(raw) {
  if (!lmObj(raw)) return null;
  const text = lmMemText(raw.text);
  if (text.length < 2) return null;
  return { id: typeof raw.id === 'string' ? raw.id.slice(0, 40) : null, kind: LM_MEM_KINDS[raw.kind] ? raw.kind : 'note', text,
    source: LM_MEM_SOURCES[raw.source] ? raw.source : 'student', at: lmIso(raw.at || raw.created_at) || null };
}
const lmMemNorm = (t) => lmMemText(t).replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\s\u200c.،,!?؟]+/g, '').toLowerCase();
/* a fact that can only hold one value at a time (a goal, the preferred style, the name, the grade): a newer one REPLACES the older
   automatic one instead of piling up. Derived from kind + wording, so nothing extra has to be stored (works for the SQL rows too). */
function lmMemSlot(item) {
  const it = lmMemItem(item); if (!it) return '';
  const t = it.text;
  if (it.kind === 'goal') return /^رتبهٔ هدف/.test(t) ? 'goal:rank' : 'goal';
  if (it.kind === 'pref' && /^توضیح /.test(t)) return 'pref:style';
  if (it.kind === 'pref' && /^جواب /.test(t)) return 'pref:length';
  if (it.kind === 'habit' && /بهتر درس می‌خوانی/.test(t)) return 'habit:time';
  if (it.kind === 'fact' && /^اسمت /.test(t)) return 'fact:name';
  if (it.kind === 'fact' && /^پایه|^رشته/.test(t)) return 'fact:' + (/^پایه/.test(t) ? 'grade' : 'stream');
  if (it.kind === 'fact' && /^حال و هوا/.test(t)) return 'fact:mood';
  if (it.kind === 'note' && /^بازخورد:/.test(t)) return 'note:feedback';
  if (it.kind === 'mistake' && /^الگوی خطا:/.test(t)) return 'mistake:top';
  if (it.kind === 'session') { const m = t.match(/^جلسهٔ\s+([^:]+):/); if (m) return 'session:' + m[1].trim().slice(0, 20); }
  if (it.kind === 'note' && /^تصمیمت:/.test(t)) return '';
  return '';
}
/* add to a list (fallback storage): dedupe by text, a same-slot automatic item is replaced (updated over time), newest last,
   keep student-written items over automatic ones when full */
function lmMemAdd(list, item, max = 20) {
  const it = lmMemItem(item); if (!it) return { list, added: null };
  let arr = (Array.isArray(list) ? list : []).map(lmMemItem).filter(Boolean);
  const k = lmMemNorm(it.text);
  if (arr.some((x) => lmMemNorm(x.text) === k)) return { list: arr, added: null, duplicate: true };
  const slot = lmMemSlot(it), replaced = [];
  if (slot) arr = arr.filter((x) => { const same = x.source !== 'student' && lmMemSlot(x) === slot; if (same) replaced.push(x); return !same; });
  arr.push(it);
  while (arr.length > max) { const i = arr.findIndex((x) => x.source !== 'student'); arr.splice(i >= 0 ? i : 0, 1); }
  return { list: arr, added: it, replaced };
}
/* facts the student says about themself in chat, kept as short sentences they can see, fix and delete (never raw chat text):
   goals, grade/stream, weak and strong subjects, preferences, study habits, mood signals and decisions. Persian, colloquial. */
const LM_ZW = '[\u200c ]?';
const LM_WORD = '[^\\s.?!\\u060C\\u061F]{2,14}';   // one word (no space or sentence mark)
const LM_SUBJ = '(زیست(?:' + LM_ZW + 'شناسی)?|شیمی|فیزیک|ریاضی|حسابان|هندسه|گسسته|آمار|عربی|ادبیات|فارسی|دینی|زبان(?: انگلیسی)?|زمین' + LM_ZW + 'شناسی|ژنتیک|فتوسنتز|الکتریسیته|استوکیومتری|مشتق|انتگرال|حد|مثلثات|' + LM_WORD + '(?: ' + LM_WORD + ')?)';
const LM_FA_DIG = (t) => String(t).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
const LM_CHAT_FACTS = [
  [new RegExp('(?:^|\\s)(?:من\\s+)?(?:تو|در|توی)\\s+' + LM_SUBJ + '\\s+(?:رو|را)?\\s*(?:نمی' + LM_ZW + 'فهمم|مشکل دارم|ضعیفم|ضعیف' + LM_ZW + 'ام|گیر دارم|بدم)'), (m) => 'در «' + m[1].trim() + '» احساس ضعف می‌کنی.', 'struggle'],
  [new RegExp('(?:^|\\s)' + LM_SUBJ + '\\s+(?:رو|را)\\s+(?:اصلا\\s+)?(?:نمی' + LM_ZW + 'فهمم|بلد نیستم|نمی' + LM_ZW + 'تونم)'), (m) => 'در «' + m[1].trim() + '» احساس ضعف می‌کنی.', 'struggle'],
  [new RegExp('(?:^|\\s)(?:تو|در|توی)\\s+' + LM_SUBJ + '\\s+(?:قوی' + LM_ZW + '(?:ام|م)|خوبم|عالی' + LM_ZW + '(?:ام|م))'), (m) => 'در «' + m[1].trim() + '» قوی هستی.', 'strength'],
  [new RegExp('(?:^|\\s)' + LM_SUBJ + '\\s+(?:رو|را)\\s+(?:خیلی\\s+)?(?:خوب\\s+)?(?:بلدم|دوست دارم)'), (m) => '«' + m[1].trim() + '» را خوب بلدی یا دوستش داری.', 'strength'],
  [/(?:ساده[‌ ]?تر|ساده)\s+(?:توضیح بده|بگو)|قدم به قدم بگو/, () => 'توضیح ساده و قدم‌به‌قدم را بیشتر دوست داری.', 'pref'],
  [/(?:کامل[‌ ]?تر|مفصل[‌ ]?تر|عمیق[‌ ]?تر)\s+(?:توضیح بده|بگو)/, () => 'توضیح کامل و عمیق را بیشتر دوست داری.', 'pref'],
  [/(?:کوتاه[‌ ]?تر|خلاصه[‌ ]?تر|مختصر)\s+(?:بگو|جواب بده|بنویس)/, () => 'جواب کوتاه و خلاصه را بیشتر دوست داری.', 'pref'],
  [/(?:شب[‌ ]?ها|آخر شب)\s+(?:درس می[‌ ]?خونم|می[‌ ]?خونم|تمرکزم بیشتره)/, () => 'شب‌ها بهتر درس می‌خوانی.', 'habit'],
  [/(?:صبح[‌ ]?ها|صبح زود)\s+(?:درس می[‌ ]?خونم|می[‌ ]?خونم|تمرکزم بیشتره)/, () => 'صبح‌ها بهتر درس می‌خوانی.', 'habit'],
  [/(?:می[‌ ]?خوام|هدفم|دوست دارم)\s+(?:رشته[‌ ]?ی?\s+)?(پزشکی|دندان[‌ ]?پزشکی|داروسازی|پرستاری|مامایی|فیزیوتراپی|مهندسی\s+\S+|حقوق|روان[‌ ]?شناسی|معماری|علوم کامپیوتر)\s*(?:قبول بشم|بخونم|بشم)?/, (m) => 'هدفت: ' + m[1].trim() + '.', 'goal'],
  [/(?:رتبه|رتبه[‌ ]?ی)\s*(?:زیر|کمتر از|بالای)?\s*([0-9۰-۹٠-٩]{1,6})\s*(?:می[‌ ]?خوام|بیارم|هدفمه|بشم)/, (m) => 'رتبهٔ هدف: زیر ' + LM_FA_DIG(m[1]) + '.', 'goal'],
  [/(?:^|\s)(?:من\s+)?(?:پایه[‌ ]?ی?\s+)?(دهم|یازدهم|دوازدهم|کنکوری|پشت کنکوری)(?:\s+(?:هستم|ام|م|ـم))(?:\s|$|[.!،])/, (m) => 'پایه: ' + (m[1] === 'کنکوری' || m[1] === 'پشت کنکوری' ? 'پشت کنکور/کنکوری' : m[1]) + '.', 'fact'],
  [/(?:رشته[‌ ]?(?:ام|م|ی من)?)\s+(تجربی|ریاضی|انسانی)(?:\s+(?:است|هست|ه))?|(?:^|\s)(تجربی|ریاضی|انسانی)\s+(?:می[‌ ]?خونم|هستم)/, (m) => 'رشته: ' + (m[1] || m[2]) + '.', 'fact'],
  [/(?:^|\s)(?:اسمم|اسم من)\s+([\u0600-\u06FFa-zA-Z]{2,15})(?:\s+(?:است|هست|ه))?(?:\s|$|[.!،])/, (m) => 'اسمت ' + m[1].replace(/ه$/, (x) => (m[1].length > 3 ? '' : x)) + ' است.', 'fact'],
  [/(?:استرس|اضطراب)\s+(?:دارم|گرفتم)|(?:می[‌ ]?ترسم|نگرانم)\s+(?:از\s+)?(?:کنکور|امتحان|آزمون)/, () => 'حال و هوا: این روزها استرس امتحان داری.', 'fact'],
  [/(?:انگیزه ندارم|بی[‌ ]?انگیزه[‌ ]?(?:ام|م)|خسته شدم از درس)/, () => 'حال و هوا: این روزها انگیزه‌ات پایین آمده.', 'fact'],
  [/(?:تصمیم گرفتم|قرار گذاشتم|از فردا)\s+(.{4,60}?)(?:[.!؟?]|$)/, (m) => 'تصمیمت: ' + m[1].trim() + '.', 'note'],
];
function lmChatFacts(text) {
  const t = String(text || '').slice(0, 600), out = [];
  for (const [re, make, kind] of LM_CHAT_FACTS) { const m = t.match(re); if (m) { const s = lmMemText(make(m)); if (s.length >= 6 && s.length <= 120 && !out.some((o) => o.text === s)) out.push({ kind, text: s, source: 'chat' }); } }
  return out.slice(0, 3);
}

/* ------------------------------------------------------------------ nightly algorithms (deterministic; rows = compact attempts) */
/* rows: [[tSec, ok(0|1), diff(0 easy,1 medium,2 hard), concept, topic, elapsedSec, mode(0 practice,1 exam)]] oldest → newest */
function lmRows(raw) {
  return (Array.isArray(raw) ? raw : []).map((r) => (Array.isArray(r) ? r : [])).filter((r) => Number.isFinite(+r[0]) && +r[0] > 0)
    .map((r) => [+r[0], +r[1] ? 1 : 0, lmClamp(+r[2] | 0, 0, 2), String(r[3] || '').slice(0, 80), String(r[4] || '').slice(0, 80), Math.max(0, +r[5] || 0), +r[6] ? 1 : 0])
    .sort((a, b) => a[0] - b[0]);
}
const lmSig = (x) => 1 / (1 + Math.exp(-x));
/* ability per concept and per topic: an Elo / one-parameter IRT update (question difficulty from its level), shrinking steps */
function lmAbility(rows) {
  const C = {}, B = [-1, 0, 1];
  for (const r of rows) {
    const key = r[3] || r[4]; if (!key) continue;
    const c = C[key] || (C[key] = { theta: 0, n: 0, ok: 0, topic: r[4] || null, last: 0 });
    const p = lmSig(c.theta - B[r[2]]), k = 1.2 / Math.sqrt(1 + c.n);
    c.theta = lmClamp(c.theta + k * (r[1] - p), -3, 3); c.n++; c.ok += r[1]; c.last = r[0];
  }
  const T = {};
  for (const c of Object.values(C)) {
    if (!c.topic) continue;
    const t = T[c.topic] || (T[c.topic] = { w: 0, s: 0, n: 0 });
    const w = Math.min(c.n, 8); t.w += w; t.s += w * c.theta; t.n += c.n;
  }
  const topics = {};
  for (const [k, t] of Object.entries(T)) topics[k] = { m: Math.round(lmSig(t.s / t.w) * 100), n: t.n };
  const concepts = {};
  for (const [k, c] of Object.entries(C)) concepts[k] = { m: Math.round(lmSig(c.theta) * 100), n: c.n, topic: c.topic, last: c.last };
  return { concepts, topics };
}
/* personal forgetting: P(recall after gap g) = 0.1 + 0.85·2^(−g/h); h by maximum likelihood over a grid, shrunk toward the default */
function lmForgetting(rows) {
  const lastBy = {}, pairs = [];
  for (const r of rows) {
    const key = r[3] || r[4]; if (!key) continue;
    if (lastBy[key] && lastBy[key].ok) { const gapH = (r[0] - lastBy[key].t) / 3600; if (gapH >= 1 && gapH <= 120 * 24) pairs.push([gapH, r[1]]); }
    lastBy[key] = { t: r[0], ok: r[1] };
  }
  const n = pairs.length;
  if (n < 6) return { halfLifeH: LM_HALF_LIFE_H, factor: 1, pairs: n, fitted: false };
  let best = LM_HALF_LIFE_H, bestLL = -Infinity;
  for (let h = 6; h <= 60 * 24; h *= 1.15) {
    let ll = 0;
    for (const [g, ok] of pairs) { const p = 0.1 + 0.85 * Math.pow(2, -g / h); ll += ok ? Math.log(p) : Math.log(1 - p); }
    if (ll > bestLL) { bestLL = ll; best = h; }
  }
  const w = n / (n + 12), h = Math.exp(w * Math.log(best) + (1 - w) * Math.log(LM_HALF_LIFE_H));
  return { halfLifeH: Math.round(h), factor: Math.round(lmClamp(h / LM_HALF_LIFE_H, 0.6, 1.8) * 100) / 100, pairs: n, fitted: true };
}
/* re-time the spaced-repetition boxes with the personal factor (only future reviews move; nothing is lost). Returns the count changed. */
function lmRetune(history, factor, now = Date.now()) {
  if (!lmObj(history) || !(factor > 0) || Math.abs(factor - 1) < 0.05) return 0;
  let changed = 0;
  for (const h of Object.values(history)) {
    if (!lmObj(h) || !(h.lastAt > 0) || !((h.box | 0) > 0)) continue;
    const due = Math.round(h.lastAt + LM_BOX_MS[Math.min(LM_BOX_MS.length - 1, h.box | 0)] * factor);
    if (h.dueAt > now && due !== h.dueAt) { h.dueAt = Math.max(now + 10 * 60e3, due); changed++; }
  }
  return changed;
}
/* study habits from the attempt times (Tehran clock): best hours, session length, consistency, favourite day */
function lmHabits(rows, now = Date.now()) {
  const hours = Array.from({ length: 24 }, () => ({ n: 0, ok: 0 })), days = {}, dows = [0, 0, 0, 0, 0, 0, 0];
  const sessions = []; let cur = null;
  for (const r of rows) {
    const ms = r[0] * 1000, h = lmTehranHour(ms); hours[h].n++; hours[h].ok += r[1];
    const d = lmTehranDay(ms); days[d] = (days[d] | 0) + 1; dows[new Date(ms + LM_TZ_MS).getUTCDay()]++;
    if (cur && ms - cur.end <= 30 * 60e3) { cur.end = ms; cur.n++; } else { if (cur) sessions.push(cur); cur = { start: ms, end: ms, n: 1 }; }
  }
  if (cur) sessions.push(cur);
  /* the best hour is the platform's one definition (exBestHour, parts/64-exams.mjs: the most accurate hour with enough answers), over this student's hour table */
  const best = exBestHour({ stats: { h: hours.map((x) => [x.n, x.ok]) } });
  const lens = sessions.map((s) => Math.round((s.end - s.start) / 60e3 + s.n * 1.5)).sort((a, b) => a - b);
  const med = lens.length ? lens[lens.length >> 1] : null;
  const within = (k) => { let c = 0; for (let i = 0; i < k; i++) if (days[lmTehranDay(now - i * 864e5)]) c++; return c; };
  const bestDow = dows.some((x) => x > 0) ? dows.indexOf(Math.max(...dows)) : null;
  const peak = best ? best.h : null;
  return { bestHour: peak, bestHours: peak === null ? null : [peak, (peak + 2) % 24], sessionMin: med === null ? null : lmClamp(med, 5, 180),
    sessions: sessions.length, active14: within(14), active28: within(28), consistency: Math.round(within(14) / 14 * 100), bestDow };
}
/* weak and strong topics: low ability, open mistakes and little evidence first */
function lmRankTopics(S, ability) {
  const misses = lmObj(S && S.misses) ? S.misses : {}, mastery = lmObj(S && S.mastery) ? S.mastery : {}, open = {};
  for (const m of Object.values(misses)) if (m && !m.resolved && m.topic) open[m.topic] = (open[m.topic] | 0) + (m.miss | 0);
  const names = new Set([...Object.keys(mastery), ...Object.keys((ability && ability.topics) || {})]);
  const rows = [...names].map((t) => {
    const a = ability && ability.topics[t], ms = typeof mastery[t] === 'number' ? mastery[t] : null;
    const m = a && a.n >= 3 ? Math.round(ms === null ? a.m : (a.m + ms) / 2) : ms !== null ? ms : a ? a.m : 50;
    const n = a ? a.n : 0, o = open[t] | 0;
    return { topic: t, m, n, open: o, score: (100 - m) / 100 * 3 + Math.min(o, 6) / 6 * 2 + (n < 5 ? 0.4 : 0) };
  });
  const weak = rows.filter((r) => r.m < 70 || r.open > 0).sort((a, b) => b.score - a.score).slice(0, 6).map(({ topic, m, n, open: o }) => ({ topic, m, n, open: o }));
  const strong = rows.filter((r) => r.m >= 75 && r.n >= 5 && !r.open).sort((a, b) => b.m - a.m).slice(0, 4).map(({ topic, m, n }) => ({ topic, m, n }));
  return { weak, strong };
}
function lmMistakes(S) {
  const kinds = {}, rec = [];
  for (const [c, m] of Object.entries(lmObj(S && S.misses) ? S.misses : {})) {
    if (!m || !(m.miss > 0)) continue;
    for (const [k, n] of Object.entries(m.kinds || {})) kinds[k] = (kinds[k] | 0) + (n | 0);
    if (!m.resolved && m.miss >= 2) rec.push({ concept: c, topic: m.topic || null, miss: m.miss | 0 });
  }
  const total = Object.values(kinds).reduce((s, x) => s + x, 0);
  return { total, kinds, top: Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k), recurring: rec.sort((a, b) => b.miss - a.miss).slice(0, 5) };
}
/* next week's plan: the tutor's weekly planner (tcWeekPlan, tutor_core.js) is the one implementation — the weakest topics of this
   student's scope (the nightly ability ranking first), reviews and mixed practice — shown for the next 7 days at the student's best hour */
function lmWeekPlan(p, weak, habits, S, now = Date.now()) {
  const examMs = p && p.examDateISO ? Date.parse(p.examDateISO) : NaN;
  const daysLeft = Number.isFinite(examMs) ? Math.max(0, Math.ceil((examMs - now) / 864e5)) : null;
  const base = habits && habits.sessionMin ? lmClamp(habits.sessionMin, 20, 60) : 30;
  const pace = p && p.prefs && p.prefs.pace === 'fast' ? 1.2 : p && p.prefs && p.prefs.pace === 'slow' ? 0.8 : 1;
  const mins = Math.round(lmClamp(base * pace * (daysLeft !== null && daysLeft <= 60 ? 1.3 : 1), 15, 90) / 5) * 5;
  const hour = habits && habits.bestHour !== null && habits.bestHour !== undefined ? habits.bestHour : 18;
  let due = 0; for (const h of Object.values(lmObj(S && S.history) ? S.history : {})) if (h && h.dueAt && h.dueAt <= now + 7 * 864e5) due++;
  const byTitle = new Map(LEARN_TOPICS.map((t) => [t.title, t])), topics = lmScopeTopics(LEARN_TOPICS, p).slice();
  const mastery = { ...(lmObj(S && S.mastery) ? S.mastery : {}) };
  for (const w of weak || []) { mastery[w.topic] = w.m; const t = byTitle.get(w.topic); if (t && !topics.includes(t)) topics.push(t); }
  const today = lmTehranDay(now), days = [];
  for (const at of [now, now + 7 * 864e5]) {
    const tp = tcWeekPlan({ topics, mastery, misses: S && S.misses, history: S && S.history, dailyMin: mins, now: at });
    for (const d of tp.days) {
      if (d.iso <= today || days.length >= 7 || days.some((x) => x.day === d.iso)) continue;
      const learn = d.blocks.find((b) => b.kind === 'learn'), review = d.blocks.find((b) => b.kind === 'review');
      days.push({ day: d.iso, hour, minutes: d.total || mins, kind: d.off ? 'rest' : learn ? 'learn' : review ? 'review' : 'practice', topic: learn ? learn.title : null });
    }
  }
  return { daysLeft, minutes: mins, hour, dueReviews: due, days };
}
/* one night of learning for one student → the compact model stored in student_profile.model (≤ ~12 KB) */
function lmNightly({ profile, S, rows, now = Date.now() }) {
  const R = lmRows(rows), p = lmProfile(profile);
  const ability = lmAbility(R), forget = lmForgetting(R), habits = lmHabits(R, now), rank = lmRankTopics(S, ability);
  const cut7 = now / 1000 - 7 * 86400, cut28 = now / 1000 - 28 * 86400;
  const r7 = R.filter((r) => r[0] >= cut7), r28 = R.filter((r) => r[0] >= cut28);
  const acc = (rs) => (rs.length ? Math.round(rs.reduce((s, r) => s + r[1], 0) / rs.length * 100) : null);
  const conceptsWeak = Object.entries(ability.concepts).filter(([, c]) => c.n >= 2).sort((a, b) => a[1].m - b[1].m).slice(0, 8).map(([concept, c]) => ({ concept, topic: c.topic, m: c.m, n: c.n }));
  const topicMap = Object.entries(ability.topics).sort((a, b) => b[1].n - a[1].n).slice(0, 40).reduce((o, [k, v]) => { o[k] = v; return o; }, {});
  const lastAt = R.length ? R[R.length - 1][0] * 1000 : null;
  const model = {
    v: 1, at: new Date(now).toISOString(), night: lmTehranDay(now),
    stats: { attempts: R.length, n7: r7.length, n28: r28.length, acc7: acc(r7), acc28: acc(r28), lastAt: lastAt ? new Date(lastAt).toISOString() : null },
    ability: topicMap, weakConcepts: conceptsWeak, weak: rank.weak, strong: rank.strong,
    srs: forget, habits, mistakes: lmMistakes(S), plan: lmWeekPlan(p, rank.weak, habits, S, now),
  };
  return { model, retuned: 0 };
}
/* the AI memory consolidation is only for students who are really studying, and at most weekly */
function lmAiEligible(model, prev, now = Date.now()) {
  if (!model || !model.stats || model.stats.n7 < 10) return false;
  if (!model.stats.lastAt || now - Date.parse(model.stats.lastAt) > 3 * 864e5) return false;
  const last = prev && prev.aiAt ? Date.parse(prev.aiAt) : 0;
  return !(last && now - last < 6 * 864e5);
}
/* ONE short call per tick for several students (minimal tokens): each student is one compact line of facts (no names, no numbers
   beyond hours), the answer is two short sentences per student, "<n>| sentence | sentence" — parsed and validated below. */
const LM_CONSOLIDATE_SYS = 'برای هر دانش‌آموز دو جملهٔ کوتاه فارسی و خودمانی خطاب به خودش (با «تو») دربارهٔ روش درس‌خواندنش بنویس، فقط از همین داده‌ها. '
  + 'قالب هر خط دقیقاً: شماره| جملهٔ اول | جملهٔ دوم. هیچ عدد، نام، لینک یا ایموجی در جمله‌ها ننویس؛ هر جمله حداکثر ۱۰۰ نویسه.';
function lmConsolidateLine(p, model) {
  const f = [], h = (model && model.habits) || {}, mk = (model && model.mistakes) || {};
  if (model && model.weak && model.weak.length) f.push('ضعف:' + model.weak.slice(0, 2).map((w) => w.topic).join('،'));
  if (model && model.strong && model.strong.length) f.push('قوت:' + model.strong[0].topic);
  if (h.bestHours) f.push('ساعت:' + h.bestHours[0] + '-' + h.bestHours[1]);
  if (h.consistency !== undefined) f.push(h.consistency >= 60 ? 'منظم' : h.consistency >= 30 ? 'نیمه‌منظم' : 'نامنظم');
  if (mk.top && mk.top.length) f.push('خطا:' + mk.top[0]);
  if (model && model.srs && model.srs.fitted) f.push(model.srs.factor < 0.9 ? 'فراموشی‌سریع' : model.srs.factor > 1.1 ? 'حافظه‌قوی' : 'فراموشی‌عادی');
  return f.join('؛ ').slice(0, 200);
}
function lmConsolidatePrompt(lines) { return lines.map((l, i) => (i + 1) + ') ' + l).join('\n'); }
/* "<n>| a | b" lines → {n: [a, b]} (each sentence validated: Persian, no digits/links/markup/brand words) */
function lmParseConsolidation(text, n, brand = (t) => t) {
  const out = {};
  for (const raw of String(text || '').split(/\n+/)) {
    const m = raw.match(/^\s*([0-9۰-۹]+)\s*[|)\-:]\s*(.+)$/); if (!m) continue;
    const k = parseInt(m[1].replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)), 10);
    if (!(k >= 1 && k <= n) || out[k]) continue;
    const ok = lmValidConsolidation(m[2].split('|').join('\n'), brand).slice(0, 2);
    if (ok.length) out[k] = ok;
  }
  return out;
}
function lmValidConsolidation(text, brand = (t) => t) {
  const out = [];
  for (const raw of String(text || '').split(/\n+/)) {
    const s = raw.replace(/^[\s\-•*\d۰-۹.)]+/, '').replace(/\s+/g, ' ').trim();
    if (s.length < 10 || s.length > 140) continue;
    if (/[0-9۰-۹٠-٩]/.test(s) || /[*_`#<>[\]{}|\\]/.test(s) || /https?:|www\./i.test(s)) continue;
    if (!/[\u0600-\u06FF]/.test(s) || brand(s) !== s || /کاسپیر|هوش مصنوعی|مدل زبانی/.test(s)) continue;
    out.push(s); if (out.length === 3) break;
  }
  return out;
}

/* ------------------------------------------------------------------ the compact summary the tutor / coach / chat read (token budget) */
/* privacy-safe structured summary of one study/practice/exam/chat session (never raw chat text) */
function lmSummarizeSession(raw) {
  const r = lmObj(raw) ? raw : {};
  const kindMap = { practice: 'تمرین', exam: 'آزمون', lesson: 'درس', tutor: 'معلم', chat: 'گفت‌وگو', review: 'مرور' };
  const k = kindMap[r.kind] || 'مطالعه';
  const topic = lmMemText(r.topic || r.subject || '');
  const parts = [];
  if (Number.isFinite(+r.attempts) && +r.attempts > 0) {
    const att = Math.min(500, Math.max(1, Math.round(+r.attempts)));
    const ok = Number.isFinite(+r.correct) ? Math.min(att, Math.max(0, Math.round(+r.correct))) : null;
    parts.push(lmFa(att) + ' سؤال' + (ok !== null ? ' (دقت ' + lmFa(Math.round(ok / att * 100)) + '٪)' : ''));
  }
  if (Number.isFinite(+r.durationMin) && +r.durationMin > 0) parts.push(lmFa(Math.min(360, Math.round(+r.durationMin))) + ' دقیقه');
  if (r.mistakeTop && LM_MISTAKE_FA[r.mistakeTop]) parts.push('خطای غالب: ' + LM_MISTAKE_FA[r.mistakeTop]);
  const note = lmMemText(r.note || '');
  if (note && note.length >= 3) parts.push(note.slice(0, 60));
  const head = 'جلسهٔ ' + k + (topic ? ' «' + topic.slice(0, 32) + '»' : '') + ': ';
  const text = lmMemText(head + (parts.length ? parts.join(' • ') : 'ثبت شد'));
  return text.length >= 6 ? { kind: 'session', text, source: r.source && LM_MEM_SOURCES[r.source] ? r.source : 'coach' } : null;
}

function lmPromptSummary(p, model, memory, max = 640) {
  const parts = [];
  if (lmOnboarded(p)) parts.push('پایه و رشته: ' + lmLabel(p));
  if (p && p.examDateISO) { const d = Math.ceil((Date.parse(p.examDateISO) - Date.now()) / 864e5); if (d >= 0) parts.push(d + ' روز تا ' + (p.target === 'final' ? 'امتحان نهایی' : 'آزمون')); }
  if (p && p.prefs && p.prefs.style) parts.push('سبک توضیح دلخواه: ' + LM_STYLES[p.prefs.style]);
  if (p && p.prefs && p.prefs.pace) parts.push('سرعت دلخواه: ' + LM_PACES[p.prefs.pace]);
  if (model && model.habits && model.habits.bestHours) parts.push('بهترین ساعت تمرکز: ' + model.habits.bestHours[0] + ' تا ' + model.habits.bestHours[1]);
  if (model && model.weak && model.weak.length) parts.push('نیازمند تمرین: ' + model.weak.slice(0, 3).map((w) => w.topic).join('، '));
  if (model && model.strong && model.strong.length) parts.push('قوی در: ' + model.strong.slice(0, 2).map((w) => w.topic).join('، '));
  if (model && model.mistakes && Array.isArray(model.mistakes.top) && model.mistakes.top.length) {
    const mk = model.mistakes.top.slice(0, 2).map((k) => LM_MISTAKE_FA[k] || k).join('، ');
    parts.push('الگوی خطای رایج: ' + mk);
  }
  /* the most useful facts first (who they are, goals, what is hard, how they like answers, recent session), newest first inside a kind */
  const PRI = { fact: 0, goal: 1, struggle: 2, mistake: 3, pref: 4, strength: 5, habit: 6, session: 7, note: 8 };
  const mem = (Array.isArray(memory) ? memory : []).map(lmMemItem).filter(Boolean).map((m, i) => [m, i])
    .sort((a, b) => (PRI[a[0].kind] ?? 9) - (PRI[b[0].kind] ?? 9) || b[1] - a[1]).slice(0, 9).map(([m]) => m.text.slice(0, 68));
  if (mem.length) parts.push('دربارهٔ دانش‌آموز: ' + mem.join(' | '));
  let s = parts.join('\n');
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  return s;
}

/* ------------------------------------------------------------------ «پروندهٔ من»: what the student sees */
function lmFileView({ profile, model, memory, S, now = Date.now() }) {
  const p = lmProfile(profile), st = S || {}, m = lmObj(model) ? model : null;
  const acc = st.attempts ? Math.round((st.correct || 0) / st.attempts * 100) : null;
  const mastery = Object.entries(lmObj(st.mastery) ? st.mastery : {}).filter(([, v]) => typeof v === 'number').sort((a, b) => a[1] - b[1]).slice(0, 30).map(([topic, v]) => ({ topic, m: v }));
  const live = lmRankTopics(st, null);
  return {
    profile: p, label: lmLabel(p), onboarded: lmOnboarded(p),
    options: { grades: LM_GRADES, streams: LM_STREAMS, targets: LM_TARGETS, styles: LM_STYLES, paces: LM_PACES, memKinds: LM_MEM_KINDS, memSources: LM_MEM_SOURCES },
    stats: { attempts: st.attempts | 0, accuracy: acc, streak: st.streak ? st.streak.current | 0 : 0, studyMinutes: st.studyMinutes | 0, exams: st.exams ? st.exams.count | 0 : 0 },
    mastery, weak: m && m.weak ? m.weak : live.weak, strong: m && m.strong ? m.strong : live.strong,
    habits: m ? m.habits : null, srs: m ? m.srs : null, plan: m ? m.plan : null, mistakes: m ? m.mistakes : lmMistakes(st),
    learnedAt: m ? m.at : null,
    memory: (Array.isArray(memory) ? memory : []).map(lmMemItem).filter(Boolean),
  };
}

/* organized «گاوصندوق حافظه» view with full student control (view / edit / delete / clear) and prompt preview */
function lmVaultView({ profile, model, memory, S, now = Date.now() }) {
  const base = lmFileView({ profile, model, memory, S, now });
  const items = base.memory || [];
  const sessions = items.filter((m) => m.kind === 'session');
  const studentNotes = items.filter((m) => m.kind !== 'session');
  const mistakes = base.mistakes && Array.isArray(base.mistakes.top)
    ? { total: base.mistakes.total | 0, top: base.mistakes.top.map((k) => ({ id: k, fa: LM_MISTAKE_FA[k] || k })), recurring: base.mistakes.recurring || [] }
    : { total: 0, top: [], recurring: [] };
  return {
    ...base,
    vault: {
      basics: { grade: base.profile.grade, stream: base.profile.stream, target: base.profile.target, label: base.label, examDateISO: base.profile.examDateISO },
      mastery: { weak: base.weak, strong: base.strong },
      styleAndPeak: { style: base.profile.prefs.style, pace: base.profile.prefs.pace, bestHours: base.habits ? base.habits.bestHours : null, sessionMin: base.habits ? base.habits.sessionMin : null },
      mistakePattern: mistakes,
      sessions,
      studentNotes,
      promptPreview: lmPromptSummary(base.profile, model, items),
      controls: { canView: true, canEdit: true, canDelete: true, canClear: true }
    }
  };
}

/* ------------------------------------------------------------------ the off-peak window (Tehran night) */
/* default 02:00–05:00 Tehran = 22:30–01:30 UTC. night = the Tehran date the window belongs to. */
function lmNightWindow(nowMs, startH = 2, endH = 5) {
  const h = lmTehranHour(nowMs), m = new Date(nowMs + LM_TZ_MS).getUTCMinutes();
  const mins = h * 60 + m, inWin = startH <= endH ? mins >= startH * 60 && mins < endH * 60 : mins >= startH * 60 || mins < endH * 60;
  return { in: inWin, night: lmTehranDay(nowMs - (startH > endH && h < endH ? 864e5 : 0)), hour: h, minute: m };
}
