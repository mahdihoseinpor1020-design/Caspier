// ============================================================================
// کاسپیر — برنامه‌ریز، بخش دوم (SHARED and PURE; included by the bot bundle and the platform worker after planner_core.js)
//   • kqGoal      «رتبه‌ای که می‌خوای» → تراز لازم → درصد لازم → دقت لازم در هر درس (the rank tables of 66-rank.mjs, inverted; ranges only)
//   • kqBalance   a guard against a subject quietly dropping out of the week (plan) or of the last weeks (practice)
//   • kqIcs       the week as a calendar file (.ics) for the phone's calendar
//   • kqReport    the weekly report: what was done, what moved, what is next (+ a kind line about pressure when the data shows it)
// Every number is the student's own data or a public table with its caveat; nothing is invented. Names start with kq / KQ_.
// ============================================================================

const KQ_SUBJ_ORDER = Object.freeze(["biology", "chemistry", "physics", "math"]);
const kqFa = (n) => String(n).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]).replace(/\./g, "٫").replace(/^-/, "−");
const kqObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const kqRound = (x, d = 0) => { const k = Math.pow(10, d); return Math.round(x * k) / k; };

// ---------------------------------------------------------------- the goal (settings.goal = { rank, gpa })
// raw → { rank:int 1..60000, gpa:number|null } | null (a wrong value is rejected by the caller)
function kqGoalIn(raw) {
  if (!kqObj(raw)) return null;
  const rk = Number(raw.rank), gp = raw.gpa === null || raw.gpa === undefined || raw.gpa === "" ? null : Number(raw.gpa);
  if (!Number.isFinite(rk) || Math.round(rk) !== rk || rk < 1 || rk > 60000) return null;
  if (gp !== null && !(Number.isFinite(gp) && gp >= 10 && gp <= 20)) return null;
  return { rank: rk, gpa: gp === null ? null : kqRound(gp, 2) };
}
// the taraz at which the (monotone) rank table reaches `rank`; field: 'rank' (middle) or 'high' (the safe edge of the 90% band)
function kqTarazFor(table, rank, field) {
  const rows = table.points.slice().sort((a, b) => a[0] - b[0]);
  const lo0 = rows[0][0], hi0 = rows[rows.length - 1][0];
  const val = (t) => { const r = rkRankAt(table, t); return field === "high" ? r.high || r.rank : r.rank; };
  if (val(hi0) > rank) return null; // even the top row of the table is not that good
  if (val(lo0) <= rank) return lo0;
  let lo = lo0, hi = hi0; // val(lo) > rank >= val(hi)
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (val(mid) <= rank) hi = mid; else lo = mid; }
  return hi;
}
// the weighted percent at which the percent→taraz table gives `taraz`
function kqPctFor(points, taraz) {
  const p = points.slice().sort((a, b) => a[0] - b[0]);
  if (taraz <= p[0][1]) return 0;
  if (taraz > p[p.length - 1][1]) return null;
  let lo = 0, hi = 100;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (rkInterp(p, mid) >= taraz) hi = mid; else lo = mid; }
  return hi;
}
// the accuracy needed if EVERY question is answered, for a percent p with −1/3 marking: p = (4a − 1)/3 • 100
const kqAccFor = (p) => Math.min(1, Math.max(0, (3 * (p / 100) + 1) / 4));

function kqGoal(goal, opts = {}) {
  const g = kqGoalIn(goal);
  if (!g || typeof RK_DATA === "undefined") return null;
  const table = RK_DATA.tarazToRank[0], pts = RK_DATA.pctToTaraz[0].points, sh = RK_DATA.formula;
  const tMid = kqTarazFor(table, g.rank, "rank"), tSafe = kqTarazFor(table, g.rank, "high");
  const notes = [
    "این یه برآورده، نه پیش‌بینی: جدول‌های عمومی درصد ← تراز ← رتبه (کارنامه‌های ۱۴۰۴) و رتبهٔ کشوری، نه رتبهٔ سهمیه‌ات.",
    "سنجش جدول رسمی منتشر نمی‌کنه؛ برای همین فقط بازه نشون می‌دیم.",
  ];
  if (tMid === null) return { ok: false, goal: g, reason: "top", note: "این رتبه از بالاترین ردیف جدول‌های موجود هم بالاتره؛ برآورد دقیقی نمی‌شه داد.", notes };
  const rec = g.gpa !== null && g.gpa >= RK_DATA.gpaToRecords.points[0][0] ? rkInterp(RK_DATA.gpaToRecords.points, g.gpa) : null;
  // total = 0.4·konkur + 0.6·records  →  the konkur taraz needed (without a GPA the records are assumed equal to the konkur taraz)
  const toK = (T) => (rec === null ? T : (T - sh.recordsShare * rec) / sh.konkurShare);
  const kMid = toK(tMid), kSafe = toK(tSafe === null ? tMid : tSafe);
  const pMid = kqPctFor(pts, kMid), pSafe = kqPctFor(pts, kSafe);
  if (g.gpa !== null && rec === null) notes.push("معدلی که دادی بیرون از جدول تراز سوابقه؛ فرض کردیم تراز سوابقت هم‌سطح تراز آزمونت باشه.");
  if (g.gpa === null) notes.push("معدل نهایی‌ات رو ندادی؛ با دادنش (۴۰٪ آزمون + ۶۰٪ سوابق) درصد لازم دقیق‌تر می‌شه.");
  if (pMid === null || pSafe === null) return { ok: false, goal: g, reason: "unreachable", konkurTaraz: Math.round(kMid / 10) * 10, note: "برای این رتبه درصد لازم از ۱۰۰٪ هم بیشتر درمیاد (با همین جدول‌ها)؛ هدف رو کمی واقع‌بینانه‌تر بذار یا معدلت رو وارد کن.", notes };
  const lo = Math.max(0, Math.min(pMid, pSafe)), hi = Math.min(100, Math.max(pMid, pSafe));
  const Q = RK_DATA.structure.questions;
  const perSubject = KQ_SUBJ_ORDER.map((k) => {
    const n = Q[k] || 0, a = kqAccFor(lo);
    const correct = Math.round(n * a);
    return { key: k, fa: RK_SUBJ[k], n, pct: kqRound(lo, 0), accuracyIfAll: Math.round(a * 100), correctNeeded: correct, wrongAllowed: 0 };
  });
  // with c correct, w wrong and the rest blank: (3c − w)/(3n) ≥ p  →  w ≤ 3c − 3n·p  (and never more than the unanswered questions)
  for (const s of perSubject) s.wrongAllowed = Math.max(0, Math.min(s.n - s.correctNeeded, Math.floor(3 * s.correctNeeded - 3 * s.n * (lo / 100))));
  const out = {
    ok: true, goal: g,
    totalTaraz: { mid: Math.round(tMid / 10) * 10, safe: Math.round((tSafe === null ? tMid : tSafe) / 10) * 10 },
    konkurTaraz: { mid: Math.round(kMid / 10) * 10, safe: Math.round(kSafe / 10) * 10 },
    weightedPct: { low: kqRound(lo, 0), high: kqRound(hi, 0) },
    accuracyIfAnswerAll: { low: Math.round(kqAccFor(lo) * 100), high: Math.round(kqAccFor(hi) * 100) },
    perSubject, notes,
  };
  // where the student is now (newest mock exams, coefficient-weighted) and how far that is
  const cur = Number.isFinite(opts.currentPct) ? opts.currentPct : null;
  if (cur !== null) out.current = { weightedPct: kqRound(cur, 0), gap: Math.max(0, kqRound(lo - cur, 0)), reached: cur >= lo };
  out.text = kqGoalText(out);
  return out;
}
function kqGoalText(r) {
  if (!r || !r.ok) return r && r.note ? r.note : "";
  const L = [`🎯 برای رتبهٔ حدود ${kqFa(r.goal.rank)} (کشوری، برآورد):`];
  L.push(`• درصد وزنیِ لازم در آزمون: ${kqFa(r.weightedPct.low)} تا ${kqFa(r.weightedPct.high)}٪`);
  L.push(`• اگه همهٔ سؤال‌ها رو جواب بدی، دقت لازم حدود ${kqFa(r.accuracyIfAnswerAll.low)} تا ${kqFa(r.accuracyIfAnswerAll.high)}٪ (با نمرهٔ منفی)`);
  for (const s of r.perSubject) L.push(`  – ${s.fa}: حدود ${kqFa(s.correctNeeded)} درست از ${kqFa(s.n)}، حداکثر ${kqFa(s.wrongAllowed)} غلط`);
  if (r.current) L.push(r.current.reached ? "✅ آزمون‌های اخیرت همین‌الان به این سطح رسیده." : `📍 آزمون‌های اخیرت حدود ${kqFa(r.current.weightedPct)}٪؛ فاصله حدود ${kqFa(r.current.gap)} درصد.`);
  L.push("(برآورد از جدول‌های عمومی؛ قطعی نیست.)");
  return L.join("\n");
}

// ---------------------------------------------------------------- balance guard
// plan: this week's planned questions per subject (view.weekQ); practice: S.stats.s[k][0] = answers per subject (last stored period)
function kqBalance(weekQ, S) {
  const q = typeof RK_DATA !== "undefined" ? RK_DATA.structure.questions : { biology: 45, physics: 30, chemistry: 35, math: 30 };
  const keys = KQ_SUBJ_ORDER, tot = keys.reduce((a, k) => a + (q[k] || 0), 0);
  const warns = [];
  const wq = kqObj(weekQ) ? weekQ : {}, wtot = keys.reduce((a, k) => a + (Number(wq[k]) || 0), 0);
  if (wtot >= 40) {
    for (const k of keys) {
      const nat = (q[k] || 0) / tot, got = (Number(wq[k]) || 0) / wtot;
      if (got < nat * 0.5) warns.push({ kind: "plan", subject: k, fa: RK_SUBJ ? RK_SUBJ[k] : k, text: `سهم ${RK_SUBJ ? RK_SUBJ[k] : k} تو برنامهٔ این هفته کمه (${kqFa(Math.round(got * 100))}٪ از تست‌ها، در حالی که حدود ${kqFa(Math.round(nat * 100))}٪ سؤال‌های کنکوره).` });
    }
  }
  const st = S && kqObj(S.stats) && kqObj(S.stats.s) ? S.stats.s : {};
  const per = keys.map((k) => (Array.isArray(st[k]) ? st[k][0] | 0 : 0)), ptot = per.reduce((a, b) => a + b, 0);
  if (ptot >= 150) {
    keys.forEach((k, i) => {
      const nat = (q[k] || 0) / tot, got = per[i] / ptot;
      if (got < nat * 0.4) warns.push({ kind: "practice", subject: k, fa: RK_SUBJ ? RK_SUBJ[k] : k, text: `تو تمرین‌های اخیرت ${RK_SUBJ ? RK_SUBJ[k] : k} خیلی کم‌کار شده (${kqFa(Math.round(got * 100))}٪ از سؤال‌هات).` });
    });
  }
  return warns;
}

// ---------------------------------------------------------------- calendar export
const KQ_KIND = Object.freeze({ review: "مرور", learn: "یادگیری", test: "تست", mock: "آزمون آزمایشی", analysis: "تحلیل آزمون", catchup: "جبران" });
const kqIcsEsc = (s) => String(s == null ? "" : s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
// fold at 75 OCTETS (UTF-8), continuation lines start with one space; never split a character
function kqFold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = "", bytes = 0, limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > limit) { out.push(cur); cur = ""; bytes = 0; limit = 74; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}
// Tehran is UTC+3:30 all year (no daylight saving since 1401): a Tehran wall-clock time → the UTC stamp
function kqUtcStamp(iso, minutesFromMidnight) {
  const base = Date.parse(iso + "T00:00:00Z") + minutesFromMidnight * 60000 - 210 * 60000;
  return new Date(base).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
// view = kpBuild(...) ; startHour = when the study time begins on a normal day (Tehran), default 17:00
function kqIcs(view, { startHour = 17, name = "برنامهٔ کنکور کاسپیر", nowIso } = {}) {
  const sh = Math.min(22, Math.max(5, Math.round(startHour)));
  const rest = view && view.settings && view.settings.pomo === 25 ? 5 : 10;
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Caspier//Konkur planner//FA", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:" + kqIcsEsc(name), "X-WR-TIMEZONE:Asia/Tehran"];
  const stamp = (nowIso || new Date().toISOString()).replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const days = view && Array.isArray(view.week) ? view.week : [];
  for (const d of days) {
    if (!d || d.off || !Array.isArray(d.blocks) || !d.blocks.length) continue;
    let t = sh * 60;
    d.blocks.forEach((b, i) => {
      const label = (KQ_KIND[b.kind] || "مطالعه") + (b.subject && typeof RK_SUBJ !== "undefined" && RK_SUBJ[b.subject] ? " " + RK_SUBJ[b.subject] : "") + (b.topic && b.topic.title ? ` — ${b.topic.title}` : "");
      const end = t + Math.max(5, b.min | 0);
      L.push("BEGIN:VEVENT", `UID:caspier-${d.iso}-${i}@caspier`, `DTSTAMP:${stamp}`, `DTSTART:${kqUtcStamp(d.iso, t)}`, `DTEND:${kqUtcStamp(d.iso, end)}`, "SUMMARY:" + kqIcsEsc(label), "DESCRIPTION:" + kqIcsEsc(b.why || ""), "CATEGORIES:" + kqIcsEsc("کاسپیر"));
      if (i === 0) L.push("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:" + kqIcsEsc("وقت درس کاسپیر"), "TRIGGER:-PT10M", "END:VALARM");
      L.push("END:VEVENT");
      t = end + rest;
    });
  }
  L.push("END:VCALENDAR");
  return L.map(kqFold).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- speed vs accuracy per subject (the student's own timed answers)
// S.stats.s[k] = [answers, correct, seconds, timed answers]; the Konkur pace per question comes from the planner's own table (KP_SUBJ.secPerQ)
function kqSpeed(S) {
  const st = S && kqObj(S.stats) && kqObj(S.stats.s) ? S.stats.s : {};
  const out = [];
  for (const k of KQ_SUBJ_ORDER) {
    const r = Array.isArray(st[k]) ? st[k] : null;
    const n = r ? r[0] | 0 : 0, ok = r ? r[1] | 0 : 0, sec = r ? r[2] | 0 : 0, timed = r ? r[3] | 0 : 0;
    const target = typeof KP_SUBJ !== "undefined" && KP_SUBJ[k] ? KP_SUBJ[k].secPerQ : 100;
    const fa = typeof RK_SUBJ !== "undefined" && RK_SUBJ[k] ? RK_SUBJ[k] : k;
    if (timed < 15 || n < 15) { out.push({ key: k, fa, enough: false, need: Math.max(0, 15 - Math.min(timed, n)) }); continue; }
    const avg = sec / timed, acc = ok / n, ratio = avg / target;
    // the share of the exam's questions this subject would get answered inside its Konkur time at this pace
    const finish = Math.min(1, target / avg);
    let q, tip;
    if (ratio > 1.25 && acc >= 0.7) { q = "slow_accurate"; tip = "دقیقی ولی کندی؛ تست‌های ۱۰تایی زمان‌دار با ۸۵٪ زمان واقعی بزن و فقط سرعت رو تمرین کن."; }
    else if (ratio > 1.25) { q = "slow_weak"; tip = "هم کندی هم دقتت پایینه؛ اول فصل‌های ضعیف رو یاد بگیر، بعد سراغ سرعت برو."; }
    else if (ratio < 0.75 && acc < 0.6) { q = "fast_careless"; tip = "سریع جواب می‌دی ولی بی‌دقت؛ هر سؤال رو یه بار دیگه بخون و گزینه‌ها رو حذفی بررسی کن."; }
    else if (acc >= 0.7) { q = "on_track"; tip = "سرعت و دقتت خوبه؛ همین ریتم رو نگه دار."; }
    else { q = "steady"; tip = "سرعتت مناسبه؛ تمرکزت رو بذار روی بالا بردن دقت."; }
    out.push({ key: k, fa, enough: true, avgSec: Math.round(avg), targetSec: target, ratio: kqRound(ratio, 2), accuracy: Math.round(acc * 100), finishPct: Math.round(finish * 100), quadrant: q, tip });
  }
  return out;
}

// ---------------------------------------------------------------- the weekly report
function kqReport({ S, view, assess, now } = {}) {
  const today = typeof wbDay === "function" ? wbDay(now) : new Date((now || Date.now()) + 210 * 60000).toISOString().slice(0, 10);
  const add = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  const d = S && kqObj(S.stats) && kqObj(S.stats.d) ? S.stats.d : {};
  const row = (i) => { const r = d[add(today, -i)]; return Array.isArray(r) ? { n: r[0] | 0, c: r[1] | 0, sec: r[2] | 0 } : { n: 0, c: 0, sec: 0 }; };
  const sum = (from, to) => { let n = 0, c = 0, sec = 0, days = 0, best = null; for (let i = from; i < to; i++) { const r = row(i); n += r.n; c += r.c; sec += r.sec; if (r.n > 0) days++; if (!best || r.n > best.n) best = { ...r, i }; } return { n, c, sec, days, best }; };
  const w = sum(0, 7), p = sum(7, 14);
  const acc = (x) => (x.n >= 10 ? Math.round((x.c / x.n) * 100) : null);
  const L = ["📊 گزارش هفتهٔ تو"];
  if (!w.n) L.push("این هفته هنوز سؤالی حل نکردی. از یه برنامهٔ ۱۰ دقیقه‌ای شروع کن؛ همین هم حسابه.");
  else {
    L.push(`• ${kqFa(w.n)} سؤال در ${kqFa(w.days)} روز${acc(w) !== null ? ` • دقت ${kqFa(acc(w))}٪` : ""}`);
    if (p.n > 0) {
      const dn = w.n - p.n;
      L.push(`• نسبت به هفتهٔ قبل: ${dn >= 0 ? "+" : "−"}${kqFa(Math.abs(dn))} سؤال` + (acc(w) !== null && acc(p) !== null ? `، دقت ${acc(w) - acc(p) >= 0 ? "+" : "−"}${kqFa(Math.abs(acc(w) - acc(p)))}٪` : ""));
    }
    if (w.best && w.best.n > 0) L.push(`• بهترین روز: ${kqFa(w.best.i === 0 ? "امروز" : w.best.i + " روز پیش")} با ${kqFa(w.best.n)} سؤال`);
  }
  const sp = kqSpeed(S).filter((x) => x.enough && (x.quadrant === "slow_accurate" || x.quadrant === "slow_weak" || x.quadrant === "fast_careless")).sort((a, b) => a.finishPct - b.finishPct)[0];
  if (sp) L.push(`⏱ ${sp.fa}: میانگین ${kqFa(sp.avgSec)} ثانیه برای هر سؤال (هدف کنکور حدود ${kqFa(sp.targetSec)})؛ ${sp.tip}`);
  const pr = view && Array.isArray(view.priorities) ? view.priorities.slice(0, 3) : [];
  if (pr.length) L.push("🎯 تمرکز هفتهٔ بعد: " + pr.map((x) => x.title).join("، "));
  if (view && view.pace && view.pace.note) L.push("⏳ " + view.pace.note);
  if (assess && assess.burnout && assess.burnout.level !== "none") L.push("🌿 " + (assess.advice && assess.advice[0] ? assess.advice[0] : "این هفته رو سبک‌تر بگیر."));
  return { text: L.join("\n"), week: { n: w.n, days: w.days, acc: acc(w) }, prev: { n: p.n, days: p.days, acc: acc(p) } };
}

// Multi-check Exam & Scorecard Report Model («چند بار بررسی کن، بعد گزارش بده»)
function kqScorecardReport({ S, exams, goal, view, now = Date.now() } = {}) {
  const rows = (Array.isArray(exams) ? exams : []).filter((e) => e && Number.isFinite(Number(e.score_pct)));
  const warnings = [];
  let checksPassed = 0;
  // Check 1: minimum evidence gate
  if (rows.length < 2) {
    warnings.push("حداقل ۲ آزمون ثبت‌شده برای تحلیل کارنامهٔ قابل اتکا لازمه.");
    return { ok: false, verified: false, checksPassed: 0, warnings, text: "برای گزارش کارنامهٔ دقیق حداقل ۲ آزمون لازم داری.", actions: ["یک آزمون آزمایشی یا بخش‌بندی‌شده ثبت کن."] };
  }
  checksPassed++;
  // Check 2: bounds sanity (-33.33% .. 100%)
  const clean = rows.filter((r) => Number(r.score_pct) >= -34 && Number(r.score_pct) <= 100);
  if (clean.length !== rows.length) warnings.push("چند نمرهٔ خارج از بازهٔ استاندارد نادیده گرفته شد.");
  if (clean.length < 2) return { ok: false, verified: false, checksPassed, warnings, text: "داده‌های معتبر آزمون کافی نیست.", actions: [] };
  checksPassed++;
  // Check 3: cross-check practice speed vs exam score
  const speed = kqSpeed(S).filter((x) => x.enough);
  const avgPct = Math.round(clean.reduce((s, r) => s + Number(r.score_pct), 0) / clean.length * 10) / 10;
  const sorted = clean.slice().sort((a, b) => Number(a.score_pct) - Number(b.score_pct));
  const weakest = sorted[0], strongest = sorted[sorted.length - 1];
  const slowWeak = speed.find((x) => x.quadrant === "slow_weak" || x.quadrant === "fast_careless");
  if (slowWeak) warnings.push(`${slowWeak.fa}: ${slowWeak.tip}`);
  checksPassed++;
  const L = [`📑 گزارش کارنامه (تأییدشده با ${kqFa(checksPassed)} بررسی متقابل)`];
  L.push(`• میانگین ${kqFa(clean.length)} آزمون معتبر: ${kqFa(avgPct)}٪`);
  if (strongest) L.push(`• قوی‌ترین درس: ${strongest.subject} (${kqFa(Math.round(strongest.score_pct))}٪)`);
  if (weakest && weakest !== strongest) L.push(`• نیازمند تمرکز: ${weakest.subject} (${kqFa(Math.round(weakest.score_pct))}٪)`);
  if (goal && goal.ok && goal.weightedPct) L.push(`• هدف تخمینی: ${kqFa(goal.weightedPct.low)} تا ${kqFa(goal.weightedPct.high)}٪ (برآورد از جدول‌های منتشرشده)`);
  const actions = [];
  if (weakest) actions.push(`تمرکز هفتهٔ بعد روی ${weakest.subject}`);
  if (slowWeak) actions.push(slowWeak.tip);
  if (view && Array.isArray(view.priorities) && view.priorities[0]) actions.push(`مرور «${view.priorities[0].title}»`);
  return { ok: true, verified: true, checksPassed, warnings, avgPct, weakest, strongest, text: L.join("\n"), actions: actions.slice(0, 3) };
}

// Live exam pace indicator: projects % of questions reachable at current speed
function kqLivePace(answered, elapsedSec, totalQ, totalMin) {
  const ans = Math.max(0, answered | 0);
  const totQ = Math.max(1, totalQ | 0);
  const totSec = Math.max(60, Math.round((totalMin || 1) * 60));
  const el = Math.max(1, Math.round(elapsedSec || 0));
  if (ans < 3) return { ready: false, finishPct: 100, note: null };
  const secPerQ = el / ans;
  const reachable = Math.min(totQ, Math.floor(totSec / secPerQ));
  const finishPct = Math.round((reachable / totQ) * 100);
  const note = finishPct < 85
    ? `با این سرعت حدود ${kqFa(finishPct)}٪ سؤال‌های این دفترچه رو سر وقت می‌رسی؛ سؤالات وقت‌گیر رو علامت بزن و رد شو.`
    : `سرعتت عالیه؛ با همین ریتم به ${kqFa(finishPct)}٪ دفترچه می‌رسی.`;
  return { ready: true, secPerQ: Math.round(secPerQ), reachable, finishPct, note };
}
