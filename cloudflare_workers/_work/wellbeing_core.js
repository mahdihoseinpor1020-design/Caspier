// ============================================================================
// کاسپیر — «سلامت روان و فشار درس» (SHARED and PURE: the bot bundle and the platform worker include this very file)
//   • نبض روحی: one tap, mood 1-5 + energy 1-5, ONLY the two numbers and the day are kept (no text, no diagnosis)
//   • wbAssess: from the pulses + the student's REAL study data (answers per day, night hours) → a plan factor for today and the
//     coming days, a soft burnout level (none / watch / high) with plain reasons, and a gentle next step. It never labels the student.
//   • the toolkit: guided breathing, the exam-eve / exam-morning routine, the 10-minute worry time, the calm mock-exam mode
//   • wbShareCard: a short summary the STUDENT chooses to forward to a parent / school counselor (nothing is sent automatically)
// Brand rule: only «کاسپیر» reaches students. Every top-level name starts with wb / WB_.
// ============================================================================

const WB_MOOD = Object.freeze({
  1: { fa: "خیلی بد", e: "😣" },
  2: { fa: "بد", e: "😟" },
  3: { fa: "معمولی", e: "😐" },
  4: { fa: "خوب", e: "🙂" },
  5: { fa: "عالی", e: "😄" },
});
const WB_ENERGY = Object.freeze({ 1: "بی‌جون", 2: "کم‌انرژی", 3: "معمولی", 4: "سرحال", 5: "پرانرژی" });
// <shared:help>
const WB_HELP_LINE = "اگه چند روزه حالت خوب نیست، با یه آدم مورد اعتمادت یا مشاور مدرسه حرف بزن؛ صدای مشاور ۱۴۸۰ هم رایگانه.";
// </shared:help>
const wbIso = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + "T00:00:00Z"));
const wbInt15 = (v) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && Math.round(n) === n && n >= 1 && n <= 5 ? n : null;
};
const wbFa = (n) => String(n).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
const wbR5 = (n) => Math.round(n / 5) * 5;
const wbMean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
// «today» in Tehran (UTC+3:30, no daylight saving since 1401)
const wbDay = (now) => new Date((Number.isFinite(now) ? now : Date.now()) + 210 * 60000).toISOString().slice(0, 10);
const wbAddDay = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// ---------------------------------------------------------------- pulses
// any stored shape → [{d, m, e}] oldest first, one per day (the newest wins), the last 30 days only
function wbPulses(raw) {
  const byDay = new Map();
  for (const x of Array.isArray(raw) ? raw : []) {
    if (!x || typeof x !== "object") continue;
    const d = x.d, m = wbInt15(x.m), e = wbInt15(x.e);
    if (wbIso(d) && m && e) byDay.set(d, { d, m, e });
  }
  return [...byDay.values()].sort((a, b) => (a.d < b.d ? -1 : 1)).slice(-30);
}
// → the new list, or null when the numbers are not 1..5
function wbAddPulse(list, p, now) {
  const m = wbInt15(p && p.m), e = wbInt15(p && p.e);
  if (!m || !e) return null;
  const d = wbDay(now);
  return wbPulses(wbPulses(list).filter((x) => x.d !== d).concat([{ d, m, e }]));
}

// ---------------------------------------------------------------- real signals from the learner state
// S.stats.d[iso] = [answers, correct, seconds, timed answers]; S.stats.h[hour] = [answers, correct]
function wbSignals(S, now) {
  const st = S && S.stats && typeof S.stats === "object" ? S.stats : {};
  const d = st.d && typeof st.d === "object" ? st.d : {};
  const today = wbDay(now);
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const iso = wbAddDay(today, -i), row = d[iso];
    days.push({ iso, n: Array.isArray(row) && Number.isFinite(row[0]) ? Math.max(0, row[0]) : 0, ok: Array.isArray(row) && Number.isFinite(row[1]) ? Math.max(0, row[1]) : 0 });
  }
  const last7 = days.slice(7), prev7 = days.slice(0, 7);
  let activeRun = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].n > 0) activeRun++;
    else if (i === days.length - 1) continue; // today may simply not have started yet
    else break;
  }
  // a longer look for the unbroken run (up to 70 stored days)
  let run = 0;
  for (let i = 0; i < 70; i++) {
    const row = d[wbAddDay(today, -i)];
    const n = Array.isArray(row) ? row[0] : 0;
    if (n > 0) run++;
    else if (i === 0) continue;
    else break;
  }
  let idleRun = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].n === 0) idleRun++;
    else break;
  }
  const h = Array.isArray(st.h) ? st.h : [];
  let night = 0, all = 0;
  for (let i = 0; i < 24; i++) {
    const n = Array.isArray(h[i]) && Number.isFinite(h[i][0]) ? h[i][0] : 0;
    all += n;
    if (i <= 4 || i === 23) night += n;
  }
  return {
    days,
    avgLast7: wbMean(last7.map((x) => x.n)) || 0,
    avgPrev7: wbMean(prev7.map((x) => x.n)) || 0,
    activeLast7: last7.filter((x) => x.n > 0).length,
    activePrev7: prev7.filter((x) => x.n > 0).length,
    run, // consecutive study days up to today
    idleRun,
    lateShare: all ? night / all : 0,
    total: all,
    accLast7: (() => { const n = last7.reduce((a, x) => a + x.n, 0), c = last7.reduce((a, x) => a + x.ok, 0); return n >= 10 ? Math.round((c / n) * 100) : null; })(),
  };
}

// ---------------------------------------------------------------- the assessment
// → { today:{m,e}|null, factor, trendFactor, micro, effMins, burnout:{level, points, reasons[]}, support, advice[] }
function wbAssess({ pulses, S, now, mins } = {}) {
  const list = wbPulses(pulses), today = wbDay(now), sig = wbSignals(S, now);
  const t = list.find((x) => x.d === today) || null;
  const last5 = list.slice(-5), prev5 = list.slice(-10, -5);
  const reasons = [];
  let points = 0;
  const add = (p, why) => { points += p; reasons.push(why); };
  const moodLast = wbMean(last5.map((x) => x.m)), moodPrev = wbMean(prev5.map((x) => x.m));
  // 1) mood slide
  if (last5.length >= 4 && moodLast !== null && moodLast <= 2.4) add(2, "این چند روز حالت پایین بوده");
  else if (last5.length >= 4 && prev5.length >= 4 && moodLast - moodPrev <= -1) add(2, "حالت نسبت به هفتهٔ قبل افت کرده");
  // 2) energy
  const e3 = list.slice(-3);
  if (e3.length === 3 && e3.every((x) => x.e <= 2)) add(1, "سه روز پشت‌سرهم انرژیت کم بوده");
  // 3) load jumped (real study data)
  if (sig.avgPrev7 > 0 && sig.avgLast7 >= 40 && sig.avgLast7 >= sig.avgPrev7 * 1.6 && (moodLast === null || moodLast <= 3.2)) add(1, "حجم درس این هفته خیلی بیشتر از هفتهٔ قبل بوده");
  // 4) no rest day
  if (sig.run >= 12 && (moodLast === null ? sig.lateShare >= 0.3 : moodLast <= 3.2 || sig.lateShare >= 0.3)) add(2, "بیش از ۱۲ روزه یک روز استراحت نداشتی");
  // 5) late nights
  if (sig.total >= 30 && sig.lateShare >= 0.35) add(1, "بیشتر درس‌خوندنت نزدیک نیمه‌شبه");
  // 6) pulled away: was studying, then stopped, and feels low
  if (sig.activePrev7 >= 5 && sig.idleRun >= 3 && list.length && list[list.length - 1].m <= 2) add(2, "چند روزه درس رو کنار گذاشتی و حالت هم خوب نیست");
  const level = points >= 3 ? "high" : points >= 1 ? "watch" : "none";
  // a long low stretch → say it kindly and point to people, never a label
  const last7p = list.slice(-7);
  const support = last7p.length >= 6 && last7p.filter((x) => x.m <= 2).length >= 6;

  let factor = 1;
  if (t) {
    const s = (t.m + t.e) / 2;
    factor = s <= 1.5 ? 0.4 : s <= 2.5 ? 0.6 : s < 3 ? 0.8 : s < 4 ? 1 : t.m >= 4 && t.e >= 4 ? (s >= 4.5 ? 1.1 : 1.05) : 1;
  }
  const capFor = (lv) => (lv === "high" ? 0.7 : lv === "watch" ? 0.9 : 1.15);
  const todayFactor = Math.min(factor, capFor(level));
  const trendFactor = level === "high" ? 0.75 : level === "watch" ? 0.9 : 1;
  const base = Number.isFinite(mins) ? mins : 0;
  const advice = [];
  if (t && todayFactor <= 0.45) advice.push("امروز روز سبکه: فقط یه برنامهٔ ۱۰ دقیقه‌ای، بقیه‌اش رو ول کن؛ همین هم حسابه.");
  else if (t && todayFactor < 1) advice.push("امروز برنامه رو سبک‌تر چیدم؛ فردا که سرحال‌تر بودی جبران می‌شه.");
  else if (t && todayFactor > 1) advice.push("امروز سرحالی؛ یه کم بیشتر تست بزن.");
  if (level === "high") advice.push("چند نشونه با هم دیدم که فشارت زیاده؛ این هفته رو سبک‌تر چیدم و یه روز کامل استراحت بذار.");
  else if (level === "watch") advice.push("یه کم فشار می‌بینم؛ اگه خواستی ۶۰ ثانیه تنفس هدایت‌شده انجام بده.");
  if (support) advice.push(WB_HELP_LINE);
  return {
    today: t,
    factor: todayFactor,
    trendFactor,
    micro: !!t && todayFactor <= 0.45,
    effMins: base ? Math.max(20, wbR5(base * todayFactor)) : 0,
    burnout: { level, points, reasons },
    support,
    advice: advice.slice(0, 3),
    signals: { run: sig.run, idleRun: sig.idleRun, lateShare: Math.round(sig.lateShare * 100), avgLast7: Math.round(sig.avgLast7), avgPrev7: Math.round(sig.avgPrev7) },
  };
}

// ---------------------------------------------------------------- the toolkit
const WB_BREATH = Object.freeze({
  box: { fa: "تنفس مربعی", why: "برای آروم‌شدن و تمرکز قبل از درس یا آزمون", steps: [["دم از بینی", 4], ["نفس رو نگه دار", 4], ["بازدم آهسته", 4], ["نفس رو نگه دار", 4]] },
  p478: { fa: "تنفس ۴-۷-۸", why: "برای شب، وقتی ذهنت خاموش نمی‌شه", steps: [["دم از بینی", 4], ["نفس رو نگه دار", 7], ["بازدم آهسته از دهان", 8]] },
  sigh: { fa: "آه عمیق", why: "برای وقتی که یهو دلشوره می‌گیری؛ ۳ تا ۵ بار", steps: [["دم عمیق", 2], ["یه دمِ کوتاه دیگه", 1], ["بازدم خیلی بلند", 6]] },
});
// → { key, fa, why, cycles, total, timeline:[{label, secs, at}] } for about `seconds` seconds (whole cycles only, at least one)
function wbBreathPlan(key, seconds) {
  const p = WB_BREATH[key] || WB_BREATH.box;
  const k = WB_BREATH[key] ? key : "box";
  const cycle = p.steps.reduce((a, s) => a + s[1], 0);
  const want = Number.isFinite(seconds) ? Math.min(600, Math.max(20, Math.round(seconds))) : 60;
  const cycles = Math.max(1, Math.round(want / cycle));
  const timeline = [];
  let at = 0;
  for (let c = 0; c < cycles; c++) for (const [label, secs] of p.steps) { timeline.push({ label, secs, at }); at += secs; }
  return { key: k, fa: p.fa, why: p.why, cycles, total: at, timeline };
}
function wbBreathText(key, seconds) {
  const b = wbBreathPlan(key, seconds), p = WB_BREATH[b.key];
  return `🫧 ${b.fa} (حدود ${wbFa(b.total)} ثانیه)\n${b.why}\n\nهر دور: ` + p.steps.map((s) => `${s[0]} ${wbFa(s[1])} ثانیه`).join(" ← ") + `\n${wbFa(b.cycles)} دور انجام بده. راحت بشین، شونه‌ها شل.`;
}
const WB_EXAM_EVE = Object.freeze({
  night: [
    "مرور سنگین نکن؛ فقط یه نگاه به خلاصه‌نکته‌ها و اشتباه‌های تکراریت.",
    "کارت ورود، مدارک، مداد و پاک‌کن رو همین امشب کنار در بذار.",
    "مسیر و ساعت رسیدن به حوزه رو یه بار دیگه چک کن؛ نیم ساعت زودتر برنامه بریز.",
    "یه شام سبک بخور و موبایل رو یه ساعت قبل از خواب کنار بذار.",
    "اگه خوابت نبرد، «تنفس ۴-۷-۸» رو انجام بده؛ یه شب کم‌خوابی نتیجه رو خراب نمی‌کنه.",
  ],
  morning: [
    "صبحانهٔ سبک بخور و آب بنوش.",
    "درس جدید شروع نکن؛ فقط ده دقیقه خلاصهٔ فرمول‌ها یا نکته‌های طلایی.",
    "قبل از ورود سه بار «آه عمیق» انجام بده.",
    "جواب سؤال‌های قبلی رو با بقیه چک نکن؛ ذهنت رو برای همین آزمون نگه دار.",
  ],
  during: [
    "اول یه دور سریع کل دفترچه رو ببین و سؤال‌های راحت‌تر رو اول بزن.",
    "روی هر سؤال سخت بیش از زمانش نمون؛ علامت بزن و برگرد.",
    "اگه ذهنت قفل شد، ۳۰ ثانیه چشم‌هات رو ببند و یه «آه عمیق» بکش.",
    "به نمرهٔ منفی فکر کن: سؤالی که اصلاً نمی‌دونی رو می‌تونی خالی بذاری.",
  ],
});
const WB_WORRY = Object.freeze({
  minutes: 10,
  steps: [
    [4, "هر چی نگرانی داری بدون سانسور بنویس (کاغذ یا یادداشت گوشی)."],
    [3, "کنار هر مورد بنویس: «دست خودمه» یا «دست خودم نیست»."],
    [3, "برای هر «دست خودمه» فقط یه قدم کوچیک بنویس؛ بقیه رو امروز رها کن."],
  ],
  rule: "هر روز یه ساعت ثابت، فقط ۱۰ دقیقه نگران باش. بیرون از اون ساعت، اگه نگرانی اومد، یادداشتش کن و بذار برای وقت نگرانی.",
});
function wbWorryText() {
  return `📝 «وقت نگرانی» — ${wbFa(WB_WORRY.minutes)} دقیقه\n` + WB_WORRY.steps.map((s, i) => `${wbFa(i + 1)}. (${wbFa(s[0])} دقیقه) ${s[1]}`).join("\n") + `\n\n${WB_WORRY.rule}`;
}
function wbExamText(kind) {
  const k = kind === "morning" || kind === "during" ? kind : "night";
  const title = { night: "🌙 شب قبل از کنکور", morning: "☀️ صبح روز کنکور", during: "📝 سر جلسه" }[k];
  return `${title}\n` + WB_EXAM_EVE[k].map((x) => `• ${x}`).join("\n");
}
// calm mock-exam mode: no big countdown, gentle checkpoints, one breathing pause in the middle
function wbCalmMock(nQuestions, minutes) {
  const n = Math.max(1, Math.min(200, Math.round(nQuestions) || 1)), m = Math.max(5, Math.min(300, Math.round(minutes) || 5));
  const every = n >= 30 ? 15 : Math.max(5, Math.ceil(n / 3));
  const cps = [];
  for (let q = every; q < n; q += every) {
    const spentPct = Math.round((q / n) * 100);
    cps.push({ atQuestion: q, hint: `سؤال ${wbFa(q)} از ${wbFa(n)}؛ حدود ${wbFa(spentPct)}٪ آزمون رو رد کردی. با همین ریتم ادامه بده.` });
  }
  return { hideCountdown: true, minutes: m, questions: n, checkpoints: cps, midBreath: { atQuestion: Math.round(n / 2), key: "sigh", seconds: 20 } };
}

// ---------------------------------------------------------------- the card the student may forward (nothing is sent automatically)
function wbShareCard({ name, assess, signals, accuracy, weak, includeMood } = {}) {
  const L = ["📋 خلاصهٔ هفتهٔ درسی (به انتخاب خود دانش‌آموز)"];
  if (name) L.push(`نام: ${String(name).slice(0, 40)}`);
  if (signals) L.push(`میانگین پاسخ‌دهی در روزهای اخیر: ${wbFa(Math.round(signals.avgLast7 || 0))} سؤال در روز • ${wbFa(signals.run || 0)} روز پشت‌سرهم`);
  if (Number.isFinite(accuracy)) L.push(`دقت هفته: ${wbFa(Math.round(accuracy))}٪`);
  if (Array.isArray(weak) && weak.length) L.push("فصل‌های نیازمند تمرین: " + weak.slice(0, 3).join("، "));
  if (includeMood && assess && assess.today) L.push(`حال امروز: ${WB_MOOD[assess.today.m].fa} • انرژی ${WB_ENERGY[assess.today.e]}`);
  if (assess && assess.burnout && assess.burnout.level !== "none") L.push("نشانهٔ فشار: " + assess.burnout.reasons.slice(0, 2).join("؛ "));
  L.push("این متن تشخیص پزشکی یا روان‌شناسی نیست؛ فقط برای گفت‌وگوی بهتر.");
  return L.join("\n");
}

// gentle next-day follow-up flag (timestamp only, zero raw text)
function wbGentleFollowupMark(now = Date.now()) {
  const t = Number(now) || Date.now();
  return { kind: "gentle", at: t, dueAt: t + 20 * 3600e3, expiresAt: t + 44 * 3600e3 };
}
function wbGentleFollowupDue(flag, now = Date.now()) {
  if (!flag || typeof flag !== "object" || !(flag.dueAt > 0)) return { due: false, message: null };
  const t = Number(now) || Date.now();
  if (t < flag.dueAt || (flag.expiresAt && t > flag.expiresAt)) return { due: false, message: null };
  return {
    due: true,
    message: "سلام! فقط یه احوالپرسی کوتاه: امروز حالت چطوره؟ اگه حوصله نداری اصلاً اشکالی نداره، می‌تونی فقط ۵ دقیقه مرور سبک کنی یا استراحت کنی."
  };
}
// segmented exam plan with calm breaks
function wbSegmentedExam(items, minsPerSeg = 25) {
  const list = Array.isArray(items) ? items : [];
  const segMin = Math.max(10, Math.min(45, Math.round(minsPerSeg) || 25));
  return list.map((it, i) => ({
    index: i + 1,
    title: String((it && it.title) || ("بخش " + wbFa(i + 1))).slice(0, 60),
    questions: Math.max(1, (it && it.questions) | 0),
    minutes: Math.max(5, Math.round((it && it.minutes) || segMin)),
    breakAfterSec: i < list.length - 1 ? 180 : 0,
    breathKey: "box"
  }));
}

// Real-time tilt/fatigue detector: fast impulsive errors (< 6s) or 4+ consecutive errors
function wbDetectTilt(recentAttempts) {
  const list = Array.isArray(recentAttempts) ? recentAttempts : [];
  const tail = list.slice(-5);
  let fastErr = 0, streakErr = 0;
  for (let i = tail.length - 1; i >= 0; i--) {
    const a = tail[i];
    if (!a || a.correct) break;
    streakErr++;
    if (Number.isFinite(a.elapsedMs) && a.elapsedMs > 0 && a.elapsedMs < 6000) fastErr++;
  }
  if (fastErr >= 3) {
    return {
      tilted: true,
      kind: "impulsive",
      action: "breath_60s",
      message: "چند تا سؤال رو خیلی سریع و بدون مکث جواب دادی؛ انگار ذهن خسته شده. بیا ۶۰ ثانیه نفس بکشیم یا فقط ۱ سؤال خیلی سبک بزنیم."
    };
  }
  if (streakErr >= 4) {
    return {
      tilted: true,
      kind: "frustration",
      action: "easy_reboot",
      message: "چند تا غلط پشت‌سرهم طبیعیه، ولی فشار آوردن الکی خسته‌ت می‌کنه. یه استراحت کوتاه کن یا با یه سؤال ساده‌تر برگرد."
    };
  }
  return { tilted: false, kind: null, action: null, message: null };
}

// Confidence calibration coach (overconfidence vs underconfidence)
function wbCalibrateConfidence(S) {
  const cal = S && typeof S.calib === "object" ? S.calib : {};
  const sure = cal.sure || { total: 0, correct: 0 };
  const guess = cal.guess || { total: 0, correct: 0 };
  const out = { ready: false, status: "balanced", note: null, sureAcc: null, guessAcc: null };
  if ((sure.total | 0) >= 5) {
    out.ready = true;
    out.sureAcc = Math.round((sure.correct / sure.total) * 100);
    if (out.sureAcc < 65) {
      out.status = "overconfident";
      out.note = `وقتی زدی «مطمئنم»، دقتت ${wbFa(out.sureAcc)}٪ بوده؛ یعنی بعضی دام‌های تستی شبیه نکتهٔ درست به نظر میان. قبل از زدن گزینه، یه بار قیدها و یکاها رو چک کن.`;
    }
  }
  if ((guess.total | 0) >= 5) {
    out.ready = true;
    out.guessAcc = Math.round((guess.correct / guess.total) * 100);
    if (!out.note && out.guessAcc >= 60) {
      out.status = "underconfident";
      out.note = `حتی وقتی حس می‌کردی شک داری، ${wbFa(out.guessAcc)}٪ جواب‌هات درست بوده؛ به دانشت بیشتر اعتماد کن.`;
    }
  }
  if (out.ready && !out.note) {
    out.note = "تشخیصت بین «مطمئنم» و «شک دارم» خیلی خوب و واقع‌بینانه‌ست.";
  }
  return out;
}
