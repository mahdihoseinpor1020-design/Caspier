// ============================================================================
// Caspier · Konkur study planner core («برنامه‌ریز کنکور کاسپیر») — PURE, shared verbatim by the platform Worker
// (worker.src.mjs includes it) and the bot Worker (build.py appends it). No I/O, no globals of either worker:
// every input comes in as an argument (learner state S, the student's plan settings, exam results, placement).
// ----------------------------------------------------------------------------
//  • Target: Konkur Tajrobi — biology 45, chemistry 35, physics 30, math 30 questions (geology 15 is left out, like the
//    mock exams), negative marking (a wrong answer costs a third of a right one).
//  • Back-planned phases from the exam date: foundation → core → comprehensive review → final wrap-up.
//  • Topic priority = Konkur weight of the chapter × the student's MEASURED weakness (mastery, ability, open mistakes,
//    due reviews, subject accuracy, exam scores, placement). A chapter with no data is marked «not measured», never guessed.
//  • Each day: Pomodoro blocks (25/5 or 50/10), Leitner review, per-subject test targets, mock exams by phase,
//    and a catch-up block when earlier days were missed (≤ +20% a day, spread over the next days).
//  • Every block carries a short Persian «why» built only from real numbers.
// ============================================================================

const KP_TZ_MIN = 210; // Asia/Tehran, UTC+03:30
const KP_SUBJ = Object.freeze({
  biology: Object.freeze({ q: 45, fa: "زیست‌شناسی", icon: "🧬", secPerQ: 90 }),
  chemistry: Object.freeze({ q: 35, fa: "شیمی", icon: "⚗️", secPerQ: 120 }),
  physics: Object.freeze({ q: 30, fa: "فیزیک", icon: "🧲", secPerQ: 150 }),
  math: Object.freeze({ q: 30, fa: "ریاضی", icon: "📐", secPerQ: 150 }),
});
const KP_SUBJ_KEYS = Object.freeze(Object.keys(KP_SUBJ));
const KP_TOTAL_Q = KP_SUBJ_KEYS.reduce((s, k) => s + KP_SUBJ[k].q, 0); // 140
const KP_GRADE_W = Object.freeze({ 10: 0.95, 11: 1, 12: 1.08 });
// the next Tajrobi Konkur has no official date yet (Sanjesh); a planning estimate the student / owner can override
const KP_DEFAULT_EXAM = "2027-07-01"; // ≈ ۱۰ تیر ۱۴۰۶
const KP_POMO = Object.freeze({ 25: Object.freeze({ work: 25, rest: 5 }), 50: Object.freeze({ work: 50, rest: 10 }) });
const KP_WEEK_FA = Object.freeze(["شنبه", "یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه"]);
const KP_MONTH_FA = Object.freeze(["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"]);
const KP_PHASES = Object.freeze({
  foundation: Object.freeze({ fa: "پایه‌سازی", mix: { learn: 0.55, test: 0.3, review: 0.15 }, mocks: 0.5, why: "زمان زیاد است: فصل‌های پایه و پرسؤال را عمیق یاد بگیر تا بعداً فقط مرور لازم باشد." }),
  core: Object.freeze({ fa: "یادگیری و تثبیت", mix: { learn: 0.45, test: 0.35, review: 0.2 }, mocks: 1, why: "فصل‌های ضعیف و پرسؤال اول؛ هر چیزی که یاد گرفتی همان هفته با تست تثبیت می‌شود." }),
  review: Object.freeze({ fa: "مرور جامع و تست زمان‌دار", mix: { learn: 0.15, test: 0.55, review: 0.3 }, mocks: 2, why: "یادگیری تازه کم می‌شود؛ تست زمان‌دار و مرور فاصله‌دار، سرعت و دقت کنکوری را بالا می‌برد." }),
  final: Object.freeze({ fa: "جمع‌بندی نهایی", mix: { learn: 0, test: 0.5, review: 0.5 }, mocks: 3.5, why: "روزهای آخر: آزمون شبیه‌ساز یک روز در میان، تحلیل اشتباه‌ها و مرور سبک؛ هیچ مبحث کاملاً تازه‌ای شروع نکن." }),
});

// ---------------------------------------------------------------------------- small helpers
const kpObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const kpClamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const kpInt = (v, lo, hi, d) => {
  const n = Math.round(Number(String(v ?? "").replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0))));
  return Number.isFinite(n) && String(v ?? "") !== "" ? kpClamp(n, lo, hi) : d;
};
const kpFa = (v) => String(v == null ? "" : v).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
const kpDayIso = (ms) => new Date(ms + KP_TZ_MIN * 60000).toISOString().slice(0, 10);
const kpAddDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const kpDiff = (a, b) => Math.round((Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 864e5);
const kpWeekday = (iso) => (new Date(iso + "T00:00:00Z").getUTCDay() + 1) % 7; // Saturday = 0 (Persian week)
const kpIsIso = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z"));
const kpRound5 = (x) => Math.max(5, Math.round(x / 5) * 5);

// Jalali ⇄ Gregorian (arithmetic, valid for 1300–1500)
function kpJ2G(jy, jm, jd) {
  jy += 1595;
  let days = -355668 + 365 * jy + Math.floor(jy / 33) * 8 + Math.floor(((jy % 33) + 3) / 4) + jd + (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  let gy = 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    gy += 100 * Math.floor(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const ml = [0, 31, (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 0;
  for (gm = 0; gm < 13 && gd > ml[gm]; gm++) gd -= ml[gm];
  return [gy, gm, gd];
}
function kpG2J(gy, gm, gd) {
  const gdm = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days = 355666 + 365 * gy + Math.floor((gy2 + 3) / 4) - Math.floor((gy2 + 99) / 100) + Math.floor((gy2 + 399) / 400) + gd + gdm[gm - 1];
  let jy = -1595 + 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  return days < 186 ? [jy, 1 + Math.floor(days / 31), 1 + (days % 31)] : [jy, 7 + Math.floor((days - 186) / 30), 1 + ((days - 186) % 30)];
}
const kpP = (n) => String(n).padStart(2, "0");
// "1406-04-10" | "۱۴۰۶/۰۴/۱۰" | "2027-07-01" → Gregorian ISO day, or null
function kpParseDate(v) {
  const t = String(v ?? "").replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0)).replace(/[/.]/g, "-").trim();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (y >= 1390 && y <= 1420) {
    if (mo > 6 && d > 30) return null;
    const g = kpJ2G(y, mo, d);
    const back = kpG2J(g[0], g[1], g[2]); // a day that does not exist (۳۰ اسفند in a non-leap year) used to slide silently to ۱ فروردین
    if (back[0] !== y || back[1] !== mo || back[2] !== d) return null;
    return `${g[0]}-${kpP(g[1])}-${kpP(g[2])}`;
  }
  if (y >= 2020 && y <= 2045) {
    const iso = `${y}-${kpP(mo)}-${kpP(d)}`;
    return kpIsIso(iso) && new Date(iso + "T00:00:00Z").getUTCDate() === d ? iso : null;
  }
  return null;
}
function kpJalali(iso) {
  if (!kpIsIso(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const j = kpG2J(y, m, d);
  return `${kpFa(j[2])} ${KP_MONTH_FA[j[1] - 1]} ${kpFa(j[0])}`;
}

// ---------------------------------------------------------------------------- settings (stored per student)
// {on, exam (Gregorian ISO | null), mins (daily study minutes), off ([0..6], Saturday = 0), pomo (25 | 50), start (ISO), skips ([ISO]), done ({ISO: [block ids]})}
function kpSettings(raw, fallbackMins) {
  const r = kpObj(raw) ? raw : {};
  const exam = kpParseDate(r.exam);
  const off = (Array.isArray(r.off) ? r.off : []).map(Number).filter((d, i, a) => Number.isInteger(d) && d >= 0 && d <= 6 && a.indexOf(d) === i).slice(0, 3);
  const done = {};
  if (kpObj(r.done))
    Object.keys(r.done)
      .filter(kpIsIso)
      .sort()
      .slice(-21)
      .forEach((k) => {
        const ids = (Array.isArray(r.done[k]) ? r.done[k] : []).filter((x) => typeof x === "string" && /^[a-z0-9-]{1,40}$/.test(x)).slice(0, 20);
        if (ids.length) done[k] = ids;
      });
  return {
    on: r.on !== false,
    exam,
    mins: kpInt(r.mins, 30, 720, kpInt(fallbackMins, 30, 720, 180)),
    off,
    pomo: Number(r.pomo) === 25 ? 25 : 50,
    start: kpIsIso(r.start) ? r.start : null,
    skips: (Array.isArray(r.skips) ? r.skips : []).filter(kpIsIso).sort().slice(-14),
    done,
    // «نبض روحی» (two numbers per day), the days the student chose the 10-minute plan, and the rank goal
    wb: typeof wbPulses === "function" ? wbPulses(r.wb) : [],
    micro: (Array.isArray(r.micro) ? r.micro : []).filter(kpIsIso).sort().slice(-7),
    goal: typeof kqGoalIn === "function" ? kqGoalIn(r.goal) : null,
    reminderHour: Number.isInteger(r.reminderHour) && r.reminderHour >= 0 && r.reminderHour <= 23 ? r.reminderHour : null,
  };
}
// apply a change from the student (UI / bot) → new settings, or {error}
function kpPatch(cur, patch, now) {
  const S = kpSettings(cur);
  const p = kpObj(patch) ? patch : {};
  const today = kpDayIso(now || Date.now());
  if (p.reminderHour !== undefined) {
    if (p.reminderHour === null || p.reminderHour === "") S.reminderHour = null;
    else { const h = Math.round(Number(p.reminderHour)); if (!Number.isFinite(h) || h < 0 || h > 23) return { error: "bad_hour" }; S.reminderHour = h; }
  }
  if (p.exam !== undefined && p.exam !== null && p.exam !== "") {
    const e = kpParseDate(p.exam);
    if (!e || kpDiff(e, today) < 7 || kpDiff(e, today) > 800) return { error: "bad_exam" };
    S.exam = e;
  }
  if (p.exam === null || p.exam === "") S.exam = null;
  if (p.mins !== undefined) S.mins = kpInt(p.mins, 30, 720, S.mins);
  if (p.hours !== undefined) S.mins = kpInt(Number(p.hours) * 60, 30, 720, S.mins);
  if (Array.isArray(p.off)) S.off = kpSettings({ off: p.off }).off;
  if (p.pomo !== undefined) S.pomo = Number(p.pomo) === 25 ? 25 : 50;
  if (p.on !== undefined) S.on = !!p.on;
  if (p.skip === true && !S.skips.includes(today)) S.skips = S.skips.concat([today]).slice(-14);
  if (p.done && kpObj(p.done) && kpIsIso(p.done.day) && typeof p.done.id === "string" && /^[a-z0-9-]{1,40}$/.test(p.done.id)) {
    const l = S.done[p.done.day] || [];
    S.done[p.done.day] = p.done.undo ? l.filter((x) => x !== p.done.id) : l.includes(p.done.id) ? l : l.concat([p.done.id]).slice(0, 20);
  }
  if (p.pulse !== undefined) {
    const w = typeof wbAddPulse === "function" ? wbAddPulse(S.wb, p.pulse, now || Date.now()) : null;
    if (!w) return { error: "bad_pulse" };
    S.wb = w;
  }
  if (p.micro !== undefined) S.micro = p.micro ? (S.micro.includes(today) ? S.micro : S.micro.concat([today]).slice(-7)) : S.micro.filter((x) => x !== today);
  if (p.goal !== undefined) {
    if (p.goal === null) S.goal = null;
    else {
      const g = typeof kqGoalIn === "function" ? kqGoalIn(p.goal) : null;
      if (!g) return { error: "bad_goal" };
      S.goal = g;
    }
  }
  if (!S.start || p.restart) S.start = today;
  return { settings: S };
}
// the compact copy the study coach keeps in its profile (the 15-minute cron builds today's message from it, no extra read)
const kpCoachCopy = (S) => ({ on: S.on, exam: S.exam, mins: S.mins, off: S.off.slice(), pomo: S.pomo, start: S.start, skips: S.skips.slice(-7), wb: (S.wb || []).slice(-10), micro: (S.micro || []).slice(-3), goal: S.goal || null });

// the exam day: the student's plan > the student's file («پروندهٔ من») > the app's exam date > the default (owner can override)
function kpExam(settings, S, today, defaultExam) {
  const pick = (iso, source) => (iso && kpDiff(iso, today) >= 1 ? { iso, source } : null);
  const pers = kpObj(S && S.personal) ? S.personal.examDateISO : null;
  const fromState = (v) => (typeof v === "string" ? kpParseDate(v.slice(0, 10)) : null);
  let x = pick(settings.exam, "plan") || pick(fromState(pers), "profile") || pick(fromState(S && S.examDateISO), "app");
  if (!x) {
    let d = kpParseDate(defaultExam) || KP_DEFAULT_EXAM;
    while (kpDiff(d, today) < 1) d = kpAddDays(d, 365);
    x = { iso: d, source: "estimate" };
  }
  return { ...x, days: kpDiff(x.iso, today), jalali: kpJalali(x.iso) };
}

// ---------------------------------------------------------------------------- phases (back-planned from the exam)
function kpPhases(startIso, examIso) {
  const D = Math.max(1, kpDiff(examIso, startIso));
  const finalDays = Math.min(D, 14);
  const rest = D - finalDays;
  const reviewDays = Math.min(rest, kpClamp(Math.round(rest * 0.3), rest < 20 ? rest : 14, 75));
  const coreAll = rest - reviewDays;
  const foundDays = coreAll > 150 ? Math.round(coreAll * 0.4) : 0;
  const coreDays = coreAll - foundDays;
  const out = [];
  let at = startIso;
  for (const [key, n] of [["foundation", foundDays], ["core", coreDays], ["review", reviewDays], ["final", finalDays]]) {
    if (n <= 0) continue;
    out.push({ key, fa: KP_PHASES[key].fa, from: at, to: kpAddDays(at, n - 1), days: n, mix: KP_PHASES[key].mix, mocksPerWeek: KP_PHASES[key].mocks, why: KP_PHASES[key].why });
    at = kpAddDays(at, n);
  }
  return out;
}
const kpPhaseOf = (phases, iso) => phases.find((p) => iso >= p.from && iso <= p.to) || phases[phases.length - 1];

// ---------------------------------------------------------------------------- weakness × Konkur weight
// topics: [{id, subject, grade, title}] (LEARN_TOPICS); exams: [{subject, score_pct}] newest first; placement: {bySubject: {k: {score}}}
function kpTopicWeights(topics) {
  const per = {};
  for (const t of topics) per[t.subject] = (per[t.subject] | 0) + 1;
  const w = {};
  for (const t of topics) if (KP_SUBJ[t.subject]) w[t.id] = (KP_SUBJ[t.subject].q / KP_TOTAL_Q) * (topics.length / per[t.subject]) * (KP_GRADE_W[t.grade] || 1);
  return w;
}
function kpSubjectSignals(S, exams, placement) {
  const out = {};
  const st = kpObj(S && S.stats) && kpObj(S.stats.s) ? S.stats.s : {};
  for (const k of KP_SUBJ_KEYS) {
    const row = Array.isArray(st[k]) ? st[k] : null;
    const acc = row && row[0] >= 10 ? Math.round((row[1] / row[0]) * 100) : null;
    const ex = (Array.isArray(exams) ? exams : []).filter((e) => e && e.subject === k && Number.isFinite(Number(e.score_pct))).slice(0, 3);
    const exPct = ex.length ? Math.round(ex.reduce((s, e) => s + Number(e.score_pct), 0) / ex.length) : null;
    const pl = kpObj(placement) && kpObj(placement.bySubject) && kpObj(placement.bySubject[k]) && Number.isFinite(placement.bySubject[k].score) ? Math.round(placement.bySubject[k].score) : null;
    const parts = [acc, exPct, pl].filter((x) => x !== null);
    out[k] = { acc, n: row ? row[0] | 0 : 0, exam: exPct, placement: pl, level: parts.length ? Math.round(parts.reduce((s, x) => s + x, 0) / parts.length) : null };
  }
  return out;
}
function kpRank(S, topics, now, subj) {
  const W = kpTopicWeights(topics);
  const mastery = kpObj(S && S.mastery) ? S.mastery : {};
  const ability = kpObj(S && S.ability) && kpObj(S.ability.t) ? S.ability.t : {};
  const per = {};
  for (const t of topics) per[t.title] = { open: 0, due: 0, n: 0, lastAt: 0 };
  for (const m of Object.values(kpObj(S && S.misses) ? S.misses : {})) if (m && !m.resolved && per[m.topic]) per[m.topic].open += m.miss | 0;
  for (const h of Object.values(kpObj(S && S.history) ? S.history : {})) {
    if (!h || !per[h.topic]) continue;
    per[h.topic].n += h.attempts | 0;
    per[h.topic].lastAt = Math.max(per[h.topic].lastAt, Number(h.lastAt) || 0);
    if (Number(h.dueAt) && h.dueAt <= now) per[h.topic].due++;
  }
  return topics
    .filter((t) => KP_SUBJ[t.subject])
    .map((t) => {
      const x = per[t.title];
      const measured = x.n > 0 && typeof mastery[t.title] === "number";
      const m = measured ? Math.round(mastery[t.title]) : null;
      const ab = Array.isArray(ability[t.title]) && ability[t.title][1] >= 3 ? 1 / (1 + Math.pow(10, (1500 - ability[t.title][0]) / 400)) : null;
      const sl = subj[t.subject].level;
      let weak;
      if (m !== null) weak = ab !== null ? 0.6 * (1 - m / 100) + 0.4 * (1 - ab) : 1 - m / 100;
      else weak = sl !== null ? kpClamp(1 - sl / 100, 0.3, 0.8) : 0.5; // not measured: the subject's level, else neutral
      if (sl !== null && m !== null) weak = 0.8 * weak + 0.2 * (1 - sl / 100);
      if (m !== null && m < 60) weak += 0.1; // measured weakness outranks a guess
      weak += Math.min(x.open, 6) * 0.05 + (x.due ? 0.06 : 0);
      weak = kpClamp(weak, 0.08, 1);
      const days = x.lastAt ? Math.floor((now - x.lastAt) / 864e5) : null;
      const stale = days === null ? 0 : Math.min(0.15, days * 0.01);
      return { id: t.id, title: t.title, subject: t.subject, grade: t.grade, w: W[t.id], weak: Math.round(weak * 100) / 100, m, measured, open: x.open, due: x.due, days, pri: W[t.id] * (weak + stale) };
    })
    .sort((a, b) => b.pri - a.pri || (a.id < b.id ? -1 : 1));
}
// Leitner reviews due today (concepts whose box interval has passed) + repeated open mistakes
function kpDue(S, now) {
  let due = 0;
  const boxes = [0, 0, 0, 0, 0, 0];
  for (const h of Object.values(kpObj(S && S.history) ? S.history : {})) {
    if (!h) continue;
    const b = kpClamp(h.box | 0, 0, 5);
    boxes[b]++;
    if (Number(h.dueAt) && h.dueAt <= now) due++;
  }
  return { due, boxes };
}

// ---------------------------------------------------------------------------- one day
const kpMockDay = (phase, iso, examIso) => {
  const wd = kpWeekday(iso);
  const left = kpDiff(examIso, iso);
  if (left <= 1) return false; // the day before: light review only
  if (phase.key === "final") return left % 2 === 0;
  if (phase.mocksPerWeek >= 2) return wd === 3 || wd === 6; // Tuesday + Friday
  if (phase.mocksPerWeek >= 1) return wd === 6; // Friday
  return wd === 6 && Math.floor(kpDiff(iso, "2026-01-02") / 7) % 2 === 0; // every other Friday
};
function kpTargets(phase, mins) {
  const testMin = mins * phase.mix.test;
  const out = {};
  let tot = 0;
  for (const k of KP_SUBJ_KEYS) {
    const share = KP_SUBJ[k].q / KP_TOTAL_Q;
    out[k] = Math.max(0, Math.round((testMin * share * 60) / KP_SUBJ[k].secPerQ));
    tot += out[k];
  }
  return { bySubject: out, total: tot };
}
// ctx = {S, st (settings), rank, subj, due, phases, exam, now, catchup}
// the coefficient-free mean of the student's exam percents (mocks + subject exams), or null
function kpCurrentPct(exams) {
  const xs = (Array.isArray(exams) ? exams : []).map((e) => Number(e && e.score_pct)).filter((n) => Number.isFinite(n) && n >= -34 && n <= 100);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}
function kpBuildDay(ctx, iso) {
  const { st, phases, exam } = ctx;
  const phase = kpPhaseOf(phases, iso);
  const wd = kpWeekday(iso);
  const left = kpDiff(exam.iso, iso);
  const base = { iso, weekday: KP_WEEK_FA[wd], jalali: kpJalali(iso), phase: phase.key, phaseFa: phase.fa };
  if (left <= 0) return { ...base, off: true, blocks: [], total: 0, q: 0, why: "روز کنکور 🍀 فقط استراحت، خواب کافی و آرامش." };
  if (st.off.includes(wd) && left > 3) return { ...base, off: true, blocks: [], total: 0, q: 0, why: "روز استراحتِ انتخابی خودت؛ استراحت منظم جلوی فرسودگی را می‌گیرد و حافظه را تثبیت می‌کند." };
  // the 10-minute day (the student chose it, or a very bad pulse): one short review + one short test, nothing else — and that counts as a full day
  if (ctx.micro && ctx.micro.has(iso) && left > 1) return kpMicroDay(ctx, iso, base);
  let P = KP_POMO[st.pomo];
  const extra = ctx.catchup && ctx.catchup.days && ctx.catchup.days[iso] ? ctx.catchup.days[iso] : null;
  // the catch-up is pushed as its OWN block below, so the regular budget is the student's minutes only (it used to be counted twice)
  const mins = st.mins;
  // a day shorter than one pomodoro (30 min with the 50/10 rhythm) is ONE block of exactly that length — never more than the student has
  if (mins < P.work + 10) P = { work: Math.max(20, kpRound5(mins)), rest: 0 };
  const slot = P.work + P.rest;
  // n blocks of `work` + (n-1) breaks must fit in `mins`:  n*work + (n-1)*rest <= mins
  let pomos = Math.max(1, Math.floor((mins + P.rest) / slot));
  // the remainder (e.g. 90 min with 50/10 leaves 30) becomes one short extra block instead of being thrown away
  const shortMin = mins - (pomos * P.work + (pomos - 1) * P.rest) >= 20 ? kpRound5(Math.floor(mins - (pomos * P.work + (pomos - 1) * P.rest))) : 0;
  const blocks = [];
  const push = (b) => {
    b.id = `${iso.replace(/-/g, "").slice(2)}-${blocks.length}`;
    b.pomos = Math.max(1, Math.round(b.min / P.work));
    blocks.push(b);
  };
  const tg = kpTargets(phase, st.mins);
  // the day before Konkur: a light review only
  if (left === 1) {
    push({ kind: "review", min: Math.min(90, st.mins), q: 0, why: "فردا کنکور است: فقط مرور سبک خلاصه‌ها و اشتباه‌های پرتکرار؛ زود بخواب." });
    return { ...base, off: false, blocks, total: blocks.reduce((s, b) => s + b.min, 0), q: 0, targets: { bySubject: {}, total: 0 } };
  }
  // a mock exam day: a full simulated Konkur (140 questions without geology) or a short sectioned one, then the analysis
  if (kpMockDay(phase, iso, exam.iso)) {
    const full = st.mins >= 200;
    const mm = full ? 160 : Math.max(P.work, Math.round(st.mins * 0.6 / P.work) * P.work);
    const mq = full ? KP_TOTAL_Q : Math.max(20, Math.round((mm * 60) / 110));
    push({ kind: "mock", min: mm, q: mq, why: `فاز «${phase.fa}»: ${kpFa(phase.mocksPerWeek >= 3 ? "یک روز در میان" : phase.mocksPerWeek + " بار در هفته")} آزمون شبیه‌ساز. ${full ? `${kpFa(KP_TOTAL_Q)} سؤال مثل کنکور (بدون زمین‌شناسی)` : `آزمون کوتاه ${kpFa(mq)} سؤالی (وقت روزانه‌ات برای آزمون کامل کافی نیست)`}؛ با نمرهٔ منفی: هر غلط یک‌سوم یک درست را کم می‌کند.` });
    const rest = mins - mm;
    if (rest >= 20) push({ kind: "analysis", min: Math.min(rest, 60), q: 0, why: "تحلیل آزمون همان روز: هر غلط را دسته‌بندی کن (مفهومی، بی‌دقتی، زمان) تا فردا همان‌ها در مرور بیایند." });
    if (rest - 60 >= 20 && ctx.due.due) push({ kind: "review", min: rest - 60, q: 0, n: ctx.due.due, why: `${kpFa(ctx.due.due)} مفهوم در جعبه‌های مرور (لایتنر) سررسید شده؛ مرور به‌موقع جلوی فراموشی را می‌گیرد.` });
    pomos = 0;
  }
  if (pomos > 0) {
    // review first (spaced repetition), then learning by priority, then tests per subject
    const revShare = ctx.due.due ? phase.mix.review : Math.min(phase.mix.review, 0.1);
    let revP = Math.round(pomos * revShare);
    if (ctx.due.due && !revP) revP = 1;
    let learnP = Math.round(pomos * phase.mix.learn);
    // never more blocks than the day has: take the surplus from learning first (reviews that are due matter more), then from review
    while (revP + learnP > pomos) {
      if (learnP > 0 && (learnP >= revP || !ctx.due.due)) learnP--;
      else if (revP > 0) revP--;
      else learnP--;
    }
    let testP = Math.max(0, pomos - revP - learnP);
    if (!testP && pomos >= 2) {
      testP = 1;
      if (learnP > revP) learnP--;
      else revP--;
    }
    if (revP > 0) {
      const n = ctx.due.due;
      push({ kind: "review", min: revP * P.work, q: 0, n, why: n ? `${kpFa(n)} مفهوم در جعبه‌های مرور (لایتنر) امروز سررسید شده؛ مرور به‌موقع جلوی فراموشی را می‌گیرد.` : "مرور فاصله‌دار خلاصه‌ها و یادداشت‌های فصل‌های اخیر؛ هنوز موردی از جعبه‌های مرور سررسید نشده." });
    }
    // subjects share the day by Konkur weight × measured weakness, balanced over the week (largest deficit first)
    const used = ctx.used || { t: {}, ls: {}, ts: {} };
    const lv = (k) => (ctx.subj[k].level === null ? 50 : ctx.subj[k].level);
    const topW = (k) => {
      const l = ctx.rank.filter((r) => r.subject === k).slice(0, 3);
      return l.length ? l.reduce((x, r) => x + r.weak, 0) / l.length : 0;
    };
    const share = (k, learn) => (KP_SUBJ[k].q / KP_TOTAL_Q) * (learn ? 0.4 + topW(k) : 1 + (50 - lv(k)) / 200);
    const pickSubject = (bag, learn, taken) => {
      const tot = KP_SUBJ_KEYS.reduce((x, k) => x + (bag[k] | 0), 0) + 1;
      const sw = KP_SUBJ_KEYS.reduce((x, k) => x + share(k, learn), 0);
      return KP_SUBJ_KEYS.filter((k) => !taken || (taken[k] | 0) < 2)
        .map((k) => ({ k, d: (share(k, learn) / sw) * tot - (bag[k] | 0) }))
        .sort((x, y) => y.d - x.d || KP_SUBJ[y.k].q - KP_SUBJ[x.k].q)[0].k;
    };
    // learning: in the chosen subject, the highest priority chapter; chapters already planned this week step back
    if (learnP > 0) {
      const chunk = st.pomo === 25 ? 2 : 1;
      const taken = {};
      let need = learnP;
      while (need > 0) {
        const k = pickSubject(used.ls, true, taken);
        const r = ctx.rank.filter((x) => x.subject === k).map((x) => ({ x, s: x.pri * Math.pow(0.5, used.t[x.id] | 0) })).sort((p1, p2) => p2.s - p1.s)[0];
        const p = Math.min(chunk, need);
        need -= p;
        taken[k] = (taken[k] | 0) + 1;
        used.ls[k] = (used.ls[k] | 0) + p;
        if (!r) continue;
        used.t[r.x.id] = (used.t[r.x.id] | 0) + 1;
        const t = r.x;
        const rankNo = ctx.rank.indexOf(t) + 1;
        const why =
          `${KP_SUBJ[t.subject].fa}: ${kpFa(KP_SUBJ[t.subject].q)} سؤال در کنکور؛ ` +
          (t.measured ? `تسلطت در این فصل ${kpFa(t.m)}٪` : "این فصل هنوز با تمرین سنجیده نشده") +
          (t.open ? `، ${kpFa(t.open)} اشتباه باز` : "") +
          (t.days !== null && t.days >= 7 ? `، ${kpFa(t.days)} روز است سراغش نرفته‌ای` : "") +
          `؛ اولویت ${kpFa(rankNo)} از ${kpFa(ctx.rank.length)} (وزن کنکور × ضعف). بعدش چند تست کوتاه از همین فصل.`;
        push({ kind: "learn", subject: t.subject, topic: { id: t.id, title: t.title }, min: p * P.work, q: Math.round((p * P.work * 60) / KP_SUBJ[t.subject].secPerQ / 4), why });
      }
    }
    // tests: subjects by Konkur share, weaker subjects a little more, balanced over the week
    if (testP > 0) {
      const alloc = {};
      for (let i = 0; i < testP; i++) {
        const k = pickSubject(used.ts, false, null);
        used.ts[k] = (used.ts[k] | 0) + 1;
        alloc[k] = (alloc[k] | 0) + 1;
      }
      const calib = kpObj(ctx.S && ctx.S.calib) && kpObj(ctx.S.calib.guess) ? ctx.S.calib.guess : null;
      const guessAcc = calib && calib.total >= 5 ? Math.round((calib.correct / calib.total) * 100) : null;
      for (const k of KP_SUBJ_KEYS) {
        if (!alloc[k]) continue;
        const q = Math.round((alloc[k] * P.work * 60) / KP_SUBJ[k].secPerQ);
        const top = ctx.rank.find((r) => r.subject === k);
        const sg = ctx.subj[k];
        let why = `هدف تست ${KP_SUBJ[k].fa}: ${kpFa(q)} سؤال زمان‌دار (فاز «${phase.fa}»: ${kpFa(Math.round(phase.mix.test * 100))}٪ وقت به تست)`;
        if (sg.acc !== null) why += `؛ دقتت در این درس ${kpFa(sg.acc)}٪ از ${kpFa(sg.n)} پاسخ`;
        if (sg.exam !== null) why += `؛ میانگین آزمون‌هایت ${kpFa(sg.exam)}٪`;
        if (top) why += `؛ بیشتر از «${top.title}»`;
        if (guessAcc !== null && guessAcc < 34) why += `. حدس‌هایت فقط ${kpFa(guessAcc)}٪ درست بوده‌اند؛ با نمرهٔ منفی، سؤال نامطمئن را خالی بگذار`;
        push({ kind: "test", subject: k, topic: top ? { id: top.id, title: top.title } : null, min: alloc[k] * P.work, q, why: why + "." });
      }
    }
  }
  if (shortMin && pomos > 0 && !(left === 1)) {
    const used2 = ctx.used || { t: {}, ls: {}, ts: {} };
    const k2 = KP_SUBJ_KEYS.slice().sort((a, b) => (used2.ts[a] | 0) / KP_SUBJ[a].q - (used2.ts[b] | 0) / KP_SUBJ[b].q)[0];
    used2.ts[k2] = (used2.ts[k2] | 0) + 1;
    const top2 = ctx.rank.find((r) => r.subject === k2);
    push({ kind: "test", subject: k2, topic: top2 ? { id: top2.id, title: top2.title } : null, min: shortMin, q: Math.round((shortMin * 60) / KP_SUBJ[k2].secPerQ), why: `تست کوتاه ${KP_SUBJ[k2].fa} برای پر کردن بقیهٔ وقت امروزت (${kpFa(shortMin)} دقیقه)` + (top2 ? `؛ از «${top2.title}»` : "") + "." });
  }
  if (extra) push({ kind: "catchup", subject: extra.subject || null, min: extra.min, q: extra.q, why: `جبران ${kpFa(ctx.catchup.missedDays)} روز عقب‌افتاده: ${kpFa(extra.q)} سؤال اضافه امروز (حداکثر ۲۰٪ بیشتر از روز عادی، پخش‌شده در چند روز آینده تا فشار یک‌جا نیاید).` });
  const done = st.done[iso] || [];
  for (const b of blocks) b.done = done.includes(b.id);
  return { ...base, off: false, blocks, total: blocks.reduce((s, b) => s + b.min, 0), q: blocks.reduce((s, b) => s + (b.q | 0), 0), targets: tg, pomo: st.pomo };
}

function kpMicroDay(ctx, iso, base) {
  const top = ctx.rank[0] || null, subj = top ? top.subject : KP_SUBJ_KEYS[0];
  const blocks = [];
  const id = () => `${iso.replace(/-/g, "").slice(2)}-${blocks.length}`;
  if (ctx.due.due) blocks.push({ id: id(), kind: "review", min: 5, q: 0, pomos: 1, n: Math.min(3, ctx.due.due), why: `روز سبک: فقط ${kpFa(Math.min(3, ctx.due.due))} مفهوم از مرورهای سررسیدشده (۵ دقیقه).` });
  else blocks.push({ id: id(), kind: "learn", subject: subj, topic: top ? { id: top.id, title: top.title } : null, min: 5, q: 0, pomos: 1, why: `روز سبک: ۵ دقیقه فقط خوندن نکته‌های ${top ? "«" + top.title + "»" : "مهم"}.` });
  blocks.push({ id: id(), kind: "test", subject: subj, topic: top ? { id: top.id, title: top.title } : null, min: 5, q: Math.max(2, Math.round(300 / KP_SUBJ[subj].secPerQ)), pomos: 1, why: "روز سبک: چند تست کوتاه، فقط برای این‌که زنجیره نشکنه." });
  const done = ctx.st.done[iso] || [];
  for (const b of blocks) b.done = done.includes(b.id);
  return { ...base, off: false, micro: true, blocks, total: 10, q: blocks.reduce((s, b) => s + (b.q | 0), 0), targets: { bySubject: {}, total: 0 }, pomo: ctx.st.pomo, why: "امروز فقط ۱۰ دقیقه؛ همین هم یه روز کامل حساب می‌شه." };
}

// ---------------------------------------------------------------------------- catch-up (missed days → spread over the next days)
// a planned day counts as missed when the student told us («نتونستم»), or answered < 30% of its question target
function kpAnswered(S, iso) {
  const d = kpObj(S && S.stats) && kpObj(S.stats.d) && Array.isArray(S.stats.d[iso]) ? S.stats.d[iso][0] | 0 : null;
  if (d !== null) return d;
  const [y, m, dd] = iso.split("-").map(Number);
  const a = kpObj(S && S.activity) ? S.activity[`${y}-${m}-${dd}`] : 0;
  return Number(a) | 0;
}
function kpCatchup(ctx, today) {
  const { st } = ctx;
  const from = st.start && kpDiff(today, st.start) < 7 ? st.start : kpAddDays(today, -7);
  const missed = [];
  let backlog = 0;
  for (let iso = from; iso < today; iso = kpAddDays(iso, 1)) {
    const d = kpBuildDay({ ...ctx, catchup: null }, iso);
    if (d.off || !d.q) continue;
    const got = kpAnswered(ctx.S, iso);
    const skipped = st.skips.includes(iso);
    if (skipped || got < d.q * 0.3) {
      missed.push(iso);
      backlog += Math.max(0, d.q - got);
    }
  }
  if (st.skips.includes(today)) missed.push(today);
  if (!missed.length) return { missedDays: 0, missed: [], backlog: 0, days: {}, note: null };
  const daily = kpTargets(kpPhaseOf(ctx.phases, today), st.mins).total || 20;
  backlog = Math.min(backlog || daily, daily * 2);
  const days = {};
  const cap = Math.max(5, Math.round(st.mins * 0.2));
  const capQ = Math.max(5, Math.round(daily * 0.2));
  let left = backlog;
  let spread = 0;
  for (let i = st.skips.includes(today) ? 1 : 0; i < 14 && left > 0 && spread < 5; i++) {
    const iso = kpAddDays(today, i);
    const d = kpBuildDay({ ...ctx, catchup: null }, iso);
    if (d.off || kpDiff(ctx.exam.iso, iso) <= 2) continue;
    const q = Math.min(capQ, left);
    days[iso] = { q, min: Math.min(cap, kpRound5(q * 1.5)) };
    left -= q;
    spread++;
  }
  const n = missed.length;
  return {
    missedDays: n,
    missed,
    backlog,
    days,
    note: `${kpFa(n)} روز از برنامه عقب افتاده‌ای (${kpFa(backlog)} سؤال). برنامه خودش را تنظیم کرد: ${kpFa(Object.keys(days).length)} روز آینده هر روز کمی بیشتر، بدون اینکه فشار یک‌جا بیاید.`,
  };
}

// ---------------------------------------------------------------------------- the whole plan
// in = {S, settings (raw), topics, exams, placement, now, defaultExam, fallbackMins, days (week length, default 7)}
/* HOW to work a block, not only what: retrieval first, worked examples for problem subjects, error analysis after tests.
   One short line per block; the same text reaches the bot and the app. */
const KP_METHOD = Object.freeze({
  learn: Object.freeze({
    biology: "بخون، کتاب رو ببند و از حفظ بنویس؛ بعد فقط جاهای خالی رو دوباره بخون.",
    chemistry: "مفهوم رو با زبان خودت توضیح بده، یک مثال حل‌شده ببین و بعد بدون نگاه حل کن.",
    physics: "یک مثال حل‌شده رو دنبال کن، ببندش و خودت از اول حل کن؛ بعد دو تمرین مشابه.",
    math: "یک مثال حل‌شده رو دنبال کن، ببندش و خودت از اول حل کن؛ بعد دو تمرین مشابه.",
  }),
  test: "زمان بگیر؛ بعد برای هر غلط مشخص کن مفهوم بود، محاسبه یا عجله.",
  review: "اول از حافظه جواب بده، بعد نگاه کن؛ فقط خطاها رو دوباره مرور کن.",
  mock: "مثل روز آزمون: گوشی دور، بدون توقف، ترتیب درس‌ها رو از قبل بچین.",
  analysis: "برای هر غلط یک جمله بنویس: چرا شد و دفعه‌ی بعد چه کار می‌کنی.",
  catchup: "از ساده‌ترین شروع کن؛ هدف جلو رفتنه، نه بی‌نقص بودن.",
});
function kpMethod(b) {
  if (!b) return "";
  if (b.kind === "learn") return KP_METHOD.learn[b.subject || (b.topic && b.topic.subject)] || KP_METHOD.learn.biology;
  return KP_METHOD[b.kind] || "";
}

function kpBuild(input) {
  const now = input.now || Date.now();
  const today = kpDayIso(now);
  const S = input.S || {};
  const st = kpSettings(input.settings, input.fallbackMins);
  if (!st.start) st.start = today;
  const exam = kpExam(st, S, today, input.defaultExam);
  const topics = (Array.isArray(input.topics) ? input.topics : []).filter((t) => t && KP_SUBJ[t.subject]);
  const phases = kpPhases(today, exam.iso);
  const subj = kpSubjectSignals(S, input.exams, input.placement);
  const rank = kpRank(S, topics, now, subj);
  const due = kpDue(S, now);
  const ctx = { S, st, rank, subj, due, phases, exam, now, catchup: null, used: null, micro: null, wb: null };
  ctx.catchup = kpCatchup(ctx, today);
  ctx.used = { t: {}, ls: {}, ts: {} };
  // wellbeing: today's pulse and the burnout signals scale the day's minutes (never below 20); the coming days follow the trend only
  const wbA = typeof wbAssess === "function" ? wbAssess({ pulses: st.wb, S, now, mins: st.mins }) : null;
  ctx.wb = wbA;
  ctx.micro = new Set(st.micro.concat(wbA && wbA.micro ? [today] : []));
  const week = [];
  for (let i = 0; i < kpClamp(input.days | 0 || 7, 1, 14); i++) {
    const f = !wbA ? 1 : i === 0 ? wbA.factor : wbA.trendFactor;
    ctx.st = f === 1 ? st : { ...st, mins: Math.max(20, kpRound5(st.mins * f)) };
    week.push(kpBuildDay(ctx, kpAddDays(today, i)));
  }
  ctx.st = st;
  for (const d of week) for (const b of d.blocks) { const how = kpMethod(b); if (how) b.how = how; }
  const phase = kpPhaseOf(phases, today);
  // per-subject test volume for the week (tests + mocks + catch-up, by subject share for mixed blocks)
  const weekQ = {};
  for (const k of KP_SUBJ_KEYS) weekQ[k] = 0;
  for (const d of week)
    for (const b of d.blocks) {
      if (b.kind === "test" && b.subject) weekQ[b.subject] += b.q;
      else if (b.kind === "mock" || b.kind === "catchup") for (const k of KP_SUBJ_KEYS) weekQ[k] += Math.round((b.q * KP_SUBJ[k].q) / KP_TOTAL_Q);
    }
  // pace: can the weak chapters be learned before the review phase starts?
  const learnEnd = (phases.find((p) => p.key === "review") || phases.find((p) => p.key === "final") || { from: exam.iso }).from;
  const learnDays = Math.max(0, kpDiff(learnEnd, today));
  const workDays = Math.round(learnDays * ((7 - st.off.length) / 7));
  const needMin = rank.reduce((s, r) => s + (r.measured ? (r.m < 50 ? 240 : r.m < 75 ? 120 : 0) : 180), 0);
  const haveMin = workDays * st.mins * (phase.key === "foundation" ? 0.55 : 0.45);
  const pace = {
    needMin,
    haveMin: Math.round(haveMin),
    ok: haveMin >= needMin,
    extraPerDay: haveMin >= needMin || !workDays ? 0 : kpRound5((needMin - haveMin) / workDays / (phase.key === "foundation" ? 0.55 : 0.45)),
  };
  pace.note = !learnDays
    ? "دیگر وقت یادگیری تازه نیست؛ تمرکز روی مرور و تست است."
    : pace.ok
      ? `با ${kpFa(st.mins)} دقیقه در روز، فصل‌های ضعیف و سنجیده‌نشده تا شروع مرور جامع (${kpJalali(learnEnd)}) پوشش داده می‌شوند.`
      : `برای پوشش همهٔ فصل‌های ضعیف تا ${kpJalali(learnEnd)}، روزی حدود ${kpFa(pace.extraPerDay)} دقیقه بیشتر لازم است؛ یا فصل‌های کم‌سؤال را به فاز مرور بسپار.`;
  const measured = rank.filter((r) => r.measured).length;
  return {
    v: 1,
    today,
    settings: st,
    exam: { ...exam, official: false },
    phase: { key: phase.key, fa: phase.fa, why: phase.why, from: phase.from, to: phase.to, daysLeft: kpDiff(phase.to, today) + 1 },
    phases: phases.map((p) => ({ key: p.key, fa: p.fa, from: p.from, to: p.to, days: p.days, fromFa: kpJalali(p.from), toFa: kpJalali(p.to), mocksPerWeek: p.mocksPerWeek, mix: p.mix, why: p.why })),
    todayPlan: week[0],
    week,
    weekQ,
    subjects: KP_SUBJ_KEYS.map((k) => ({ key: k, fa: KP_SUBJ[k].fa, q: KP_SUBJ[k].q, ...subj[k] })),
    priorities: rank.slice(0, 10).map((r, i) => ({ n: i + 1, id: r.id, title: r.title, subject: r.subject, m: r.m, measured: r.measured, open: r.open, due: r.due, weak: r.weak })),
    review: due,
    catchup: { missedDays: ctx.catchup.missedDays, backlog: ctx.catchup.backlog, note: ctx.catchup.note },
    pace,
    wellbeing: wbA ? { today: wbA.today, factor: wbA.factor, micro: wbA.micro, effMins: wbA.effMins, burnout: wbA.burnout, support: wbA.support, advice: wbA.advice, signals: wbA.signals } : null,
    balance: typeof kqBalance === "function" ? kqBalance(weekQ, S) : [],
    speed: typeof kqSpeed === "function" ? kqSpeed(S) : [],
    goal: typeof kqGoal === "function" && st.goal ? kqGoal(st.goal, { currentPct: kpCurrentPct(input.exams) }) : null,
    data: { measured, topics: rank.length, attempts: (S.attempts | 0) || 0, exams: Array.isArray(input.exams) ? input.exams.length : 0 },
    notes: ["زمین‌شناسی (۱۵ سؤال) در این برنامه نیست؛ مثل آزمون‌های شبیه‌ساز کاسپیر.", exam.source === "estimate" ? "تاریخ کنکور بعدی هنوز رسمی اعلام نشده؛ این تاریخ تخمینی است و هر وقت خواستی عوضش کن." : null].filter(Boolean),
  };
}

// ---------------------------------------------------------------------------- text for Telegram (bot + coach)
const KP_KIND = Object.freeze({ learn: "📖", test: "✏️", review: "🔁", mock: "🧪", analysis: "🔍", catchup: "⏩" });
const KP_KIND_FA = Object.freeze({ learn: "یادگیری", test: "تست", review: "مرور", mock: "آزمون شبیه‌ساز", analysis: "تحلیل آزمون", catchup: "جبران" });
function kpBlockLine(b, withWhy) {
  const what =
    b.kind === "learn"
      ? `${KP_KIND_FA.learn} «${b.topic.title}»`
      : b.kind === "test"
        ? `${KP_KIND_FA.test} ${KP_SUBJ[b.subject].fa}${b.q ? ` (${kpFa(b.q)} سؤال)` : ""}`
        : b.kind === "mock" || b.kind === "catchup"
          ? `${KP_KIND_FA[b.kind]} (${kpFa(b.q)} سؤال)`
          : KP_KIND_FA[b.kind];
  const line = `${b.done ? "✅" : KP_KIND[b.kind] || "•"} ${kpFa(b.min)} دقیقه — ${what}`;
  if (!withWhy) return line;
  return line + (b.why ? `\n   ↳ ${b.why}` : "") + (b.how ? `\n   ✳️ روش: ${b.how}` : "");
}
function kpDayText(day, withWhy) {
  if (day.off) return `🌿 ${day.why}`;
  const P = KP_POMO[day.pomo] || KP_POMO[50];
  return `${day.blocks.map((b) => kpBlockLine(b, withWhy)).join("\n")}\n\n⏱ جمع ${kpFa(day.total)} دقیقه · پومودورو ${kpFa(P.work)}+${kpFa(P.rest)}${day.q ? ` · هدف تست امروز ${kpFa(day.q)} سؤال` : ""}`;
}
// the coach's morning message uses this when the student has a Konkur plan (profile.kp): same block shape as coachPlan
function kpCoachPlan(kp, S, now, topics, defaultExam) {
  if (!kpObj(kp) || kp.on === false) return null;
  const v = kpBuild({ S, settings: kp, topics, now, defaultExam, days: 1 });
  const d = v.todayPlan;
  const main = d.blocks.find((b) => b.topic) || null;
  return {
    kp: true,
    off: d.off,
    blocks: d.off ? [{ kind: "off", min: 0 }] : d.blocks,
    main: main && main.topic ? main.topic : null,
    due: v.review.due,
    total: d.total,
    lines: `🎯 ${kpFa(v.exam.days)} روز تا کنکور · فاز «${v.phase.fa}»\n${kpDayText(d, false)}${v.catchup.note ? `\n\n⏩ ${v.catchup.note}` : ""}`,
  };
}

// Pure parser: explicit duration components only; null rejects ambiguous, invalid, or excessive values.
function kpParseDurationSeconds(value, maxSeconds = 2592000) {
  if (typeof value !== "string" || !Number.isFinite(maxSeconds) || maxSeconds <= 0) return null;
  let s = value.normalize("NFKC").replace(/[۰-۹]/g, c => String(c.charCodeAt(0)-0x6f0)).replace(/[٠-٩]/g, c => String(c.charCodeAt(0)-0x660)).trim().toLowerCase();
  const re = /(\d+(?:\.\d+)?)\s*(ثانیه|دقیقه|ساعت|روز|seconds?|minutes?|hours?|days?)/gy;
  const scale = {ثانیه:1, second:1, seconds:1, دقیقه:60, minute:60, minutes:60, ساعت:3600, hour:3600, hours:3600, روز:86400, day:86400, days:86400};
  let pos=0,total=0,n=0,prev=Infinity,m;
  while(pos<s.length) {
    while(/[\s،,و]/.test(s[pos]||"")) pos++;
    if(pos>=s.length) break; re.lastIndex=pos; m=re.exec(s); if(!m) return null;
    const unit=scale[m[2]], amount=Number(m[1]); if(!unit||!Number.isFinite(amount)||amount<=0||unit>=prev) return null;
    total+=unit*amount; prev=unit; n++; pos=re.lastIndex;
    const rest=s.slice(pos).trim(); if(/^(?:و\s*)?نیم(?:\b|$)/.test(rest)){total+=unit/2;pos=s.length;}
  }
  return n&&total>0&&total<=maxSeconds&&Number.isFinite(total)?total:null;
}
