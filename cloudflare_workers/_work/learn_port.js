// ============================================================================
// Learning core port — VERBATIM copies of the pure functions in
// platform/caspier-server/worker/parts/57-learn.mjs, so the bot and the platform build the
// SAME learner state (learn_state), attempts and exam results. Do not edit by hand:
// _work/learn_sync.test.mjs fails when these drift from the platform file.
// ============================================================================

const LEARN_SUBJECTS = Object.freeze({ biology: 'زیست‌شناسی', chemistry: 'شیمی', physics: 'فیزیک', math: 'ریاضی' });
const LEARN_DEFAULT_SUBJECT = 'کنکور تجربی';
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
function learnSubjectScope(subject) {
  const s = String(subject || '');
  if (LEARN_SUBJECTS[s]) return [s];
  const hit = [[/زیست/, 'biology'], [/شیمی/, 'chemistry'], [/فیزیک/, 'physics'], [/ریاضی|حسابان|هندسه/, 'math']].filter(([re]) => re.test(s)).map(([, k]) => k);
  return hit.length ? hit : Object.keys(LEARN_SUBJECTS);
}
const learnTopicsOf = (subjects) => LEARN_TOPICS.filter((t) => subjects.includes(t.subject));
const learnFa = (v) => (v === null || v === undefined || v !== v ? '—' : String(v).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]));
const LEARN_CONF = { 'خیلی مطمئن': 'sure', 'نسبتاً مطمئن': 'think', 'نامطمئن بودم': 'think', 'حدس زدم': 'guess', sure: 'sure', think: 'think', guess: 'guess' };
const LEARN_BOX_MS = [10 * 60e3, 24 * 3600e3, 3 * 24 * 3600e3, 7 * 24 * 3600e3, 14 * 24 * 3600e3, 30 * 24 * 3600e3];
const LEARN_KIND_FA = { conceptual: 'اشتباه مفهومی', careless: 'بی‌دقتی', timing: 'کمبود وقت', calculation: 'اشتباه محاسباتی', trap: 'گزینه‌ی فریبنده' };
const learnObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const learnNum = (v, lo, hi, d) => { const x = typeof v === 'number' ? v : Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const learnTehran = (now) => new Date(now + 210 * 60000);                                   // Iran: UTC+03:30, no DST
const learnDayIso = (now) => learnTehran(now).toISOString().slice(0, 10);                     // streak day, 2026-12-02
const learnDayKey = (now) => { const d = learnTehran(now); return d.getUTCFullYear() + '-' + (d.getUTCMonth() + 1) + '-' + d.getUTCDate(); };   // the app's LearningEngine.dayKey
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
