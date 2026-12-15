// ============================================================================
// Caspier Bot · Study coach («مربی کاسپیر»)
// ----------------------------------------------------------------------------
//  • Opt-in only. An access holder gets at most ONE in-chat invitation (when they open /menu); nothing else
//    is ever sent unasked to someone who has not opted in. /coach sets it up: goal, daily study time, morning /
//    evening hours, weak subjects, and the yes/no for proactive messages.
//  • Proactive messages come from a 15-minute cron ("*/15 * * * *"): claim ≤ 12 due students per batch
//    (coach_claim, one round trip with profile + access + learner state + new attempts), decide, send, commit
//    (coach_commit, one round trip). Each run stays under ~40 subrequests (Workers Free: 50); an AI opener costs 2.
//  • Kinds: morning plan, evening streak-saver, honest milestones, Friday weekly report, comeback after 3+
//    inactive days. Tehran time (UTC+03:30, no DST), quiet hours 23:00–08:00 by default, at most 2 a day,
//    1 a day after an ignored message, 2/4/7-day backoff after 3/4/5 ignored, silence after 6 (a tap ends it).
//  • SM-2-lite review cards from wrong answers; a daily plan from the weakest chapters; Persian templates
//    with variants; an optional AI opener (tools off) that is validated — no numbers, no provider names,
//    short — otherwise the template opener is used. Every number in a message comes from real data.
//  • COACH_ENABLED: unset = on, "0" = off, "admins" = admins only. Without the coach tables (SQL not run yet)
//    everything is a safe no-op: the cron returns after one call, /coach answers «به‌زودی».
// ============================================================================

const COACH_CRON = "*/15 * * * *";
const COACH_TZ_MIN = 210; // Asia/Tehran, UTC+03:30 (no DST since 2022)
const COACH_BATCH = 12;
const COACH_BUDGET = 40; // subrequests per cron run (the plan allows 50)
const COACH_AI_COST = 2; // one Gemini call through the egress Durable Object
const COACH_GAP_MS = 3 * 3600e3; // minimum gap between two proactive messages
const COACH_IGNORE_MS = 6 * 3600e3; // a message with no reaction for 6 h counts as ignored
const COACH_BACKOFF_DAYS = [2, 4, 7]; // after 3, 4, 5 ignored in a row
const COACH_SILENT_AFTER = 6;
const COACH_STREAK_MS = [3, 7, 14, 21, 30, 50, 75, 100, 150, 200, 365];
const COACH_ATTEMPT_MS = [50, 100, 250, 500, 1000, 2000, 5000];
const COACH_ACTIONS = new Set(["cs", "co", "cg", "cd", "cm", "ce", "cw", "cy", "cq", "cr", "cz", "cn", "cf", "cp", "cx", "cu", "ci", "ct"]);
const COACH_GOALS = { konkur: "کنکور تجربی", school: "امتحان‌های مدرسه", improve: "بهتر شدن در درس‌ها" };
const COACH_SUBJ_ICON = { biology: "🧬 زیست", chemistry: "⚗️ شیمی", physics: "🧲 فیزیک", math: "📐 ریاضی" };
let coachMissingUntil = 0; // the coach tables are not installed yet: skip calls for a while (per isolate)

// ---------------------------------------------------------------------------- switches
function coachMode(env) {
  const v = String((typeof ovGet === "function" ? ovGet(env, "COACH_ENABLED") : env?.COACH_ENABLED) ?? "").trim().toLowerCase();
  if (v === "0" || v === "off" || v === "false" || v === "no") return "off";
  if (v === "admins" || v === "admin") return "admins";
  return "on";
}
function coachAllowed(env, uid) {
  const m = coachMode(env);
  return m === "on" || (m === "admins" && isAdminUser(env, uid));
}
function coachAdminIds(env) {
  return String(env?.ADMIN_TELEGRAM_IDS || "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => /^\d{1,20}$/.test(x))
    .slice(0, 30);
}

// ---------------------------------------------------------------------------- Tehran time
function coachClock(ms) {
  const d = new Date(ms + COACH_TZ_MIN * 60000);
  return { day: d.toISOString().slice(0, 10), h: d.getUTCHours(), m: d.getUTCMinutes(), dow: d.getUTCDay() };
}
const coachAt = (dayIso, hour, minute = 0) => Date.parse(`${dayIso}T00:00:00Z`) + (hour * 60 + minute - COACH_TZ_MIN) * 60000;
const coachAddDays = (dayIso, n) => new Date(Date.parse(`${dayIso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const coachDayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5);
function coachWeekKey(ms) {
  const c = coachClock(ms);
  return coachAddDays(c.day, -((c.dow + 1) % 7)); // the Iranian week starts on Saturday
}
function coachInQuiet(h, q) {
  const [s, e] = q;
  if (s === e) return false;
  return s > e ? h >= s || h < e : h >= s && h < e;
}
const coachInt = (v, lo, hi, d) => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d;
};
const coachObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const coachTs = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const t = Date.parse(v || "");
  return Number.isFinite(t) ? t : 0;
};

// ---------------------------------------------------------------------------- profile
function coachProfile(raw) {
  const r = coachObj(raw) ? raw : {};
  const q = Array.isArray(r.quiet) && r.quiet.length === 2 ? [coachInt(r.quiet[0], 0, 23, 23), coachInt(r.quiet[1], 0, 23, 8)] : [23, 8];
  const p = {
    goal: COACH_GOALS[r.goal] ? r.goal : "konkur",
    mins: coachInt(r.mins, 30, 600, 120),
    morning: coachInt(r.morning, 5, 12, 8),
    evening: coachInt(r.evening, 15, 23, 21),
    weak: (Array.isArray(r.weak) ? r.weak : []).filter((s) => SUBJECT_KEYS.includes(s)).slice(0, 4),
    quiet: q,
    cap: coachInt(r.cap, 1, 2, 2),
  };
  if (coachInQuiet(p.morning, p.quiet)) p.morning = p.quiet[1];
  for (let i = 0; i < 24 && coachInQuiet(p.evening, p.quiet); i++) p.evening = (p.evening + 23) % 24;
  return p;
}

// ---------------------------------------------------------------------------- SM-2-lite review cards
// One card per concept answered wrong. Wrong → back to 1 day (ease −0.2); right → 3 days, then interval × ease
// (ease +0.1, max 2.8); retired past 30 days. At most 40 cards (the soonest due are kept).
function coachCards(cards, recent, now) {
  const C = coachObj(cards) ? { ...cards } : {};
  const list = (Array.isArray(recent) ? recent : []).filter((a) => a && (a.concept || a.topic)).sort((a, b) => coachTs(a.at) - coachTs(b.at));
  for (const a of list) {
    const key = String(a.concept || a.topic).slice(0, 80);
    const at = coachTs(a.at) || now;
    const c = coachObj(C[key]) ? C[key] : null;
    if (!a.correct) {
      C[key] = {
        t: String(a.topic_id || c?.t || "").slice(0, 12) || null,
        n: String(a.topic || c?.n || "").slice(0, 60),
        ef: Math.max(1.3, Math.round(((c?.ef || 2.5) - 0.2) * 100) / 100),
        iv: 1,
        due: at + 864e5,
        r: 0,
        miss: (c?.miss | 0) + 1,
      };
    } else if (c) {
      const r = (c.r | 0) + 1;
      const ef = Math.min(2.8, Math.round(((c.ef || 2.5) + 0.1) * 100) / 100);
      const iv = r === 1 ? 3 : Math.round((c.iv || 1) * ef);
      if (iv > 30) delete C[key];
      else C[key] = { ...c, r, ef, iv, due: at + iv * 864e5 };
    }
  }
  const keys = Object.keys(C);
  if (keys.length > 40) keys.sort((x, y) => C[x].due - C[y].due).slice(40).forEach((k) => delete C[k]);
  return C;
}
function coachDue(cards, now) {
  return Object.entries(coachObj(cards) ? cards : {})
    .filter(([, c]) => c && c.due <= now)
    .sort((a, b) => a[1].due - b[1].due)
    .map(([k, c]) => ({ concept: k, ...c }));
}
function coachCardTopic(card) {
  if (!card) return null;
  if (card.t && LEARN_TOPIC_BY_ID.has(card.t)) return LEARN_TOPIC_BY_ID.get(card.t);
  return LEARN_TOPIC_BY_TITLE.get(card.n) || null;
}

// ---------------------------------------------------------------------------- learner facts (real data only)
function coachFacts(S, lastAttemptAt, createdAt, now) {
  const today = coachClock(now).day;
  const yday = coachAddDays(today, -1);
  const alive = S.lastDay === today || S.lastDay === yday;
  const streak = alive ? S.streak.current : 0;
  let inactive = null;
  const la = coachTs(lastAttemptAt);
  if (la) inactive = Math.floor((now - la) / 864e5);
  else if (S.lastDay) inactive = Math.max(0, coachDayDiff(today, S.lastDay));
  else if (coachTs(createdAt)) inactive = Math.floor((now - coachTs(createdAt)) / 864e5);
  return { today, studiedToday: S.lastDay === today, studiedYesterday: S.lastDay === yday, streak, best: S.streak.best, inactive, acc: learnAcc(S) };
}
// answers per day in the last 7 Tehran days (S.activity uses the app's unpadded "Y-M-D" keys)
function coachWeek(S, now) {
  let answers = 0;
  let days = 0;
  for (let i = 0; i < 7; i++) {
    const n = S.activity[learnDayKey(now - i * 864e5)] | 0;
    answers += n;
    if (n > 0) days++;
  }
  return { answers, days };
}

// ---------------------------------------------------------------------------- daily plan from the weak chapters
const coachRound5 = (x) => Math.max(5, Math.round(x / 5) * 5);
// The tutor's weekly plan (tutor_core.js tcCoachPlan, saved by the platform's /api/tutor/plan as profile.tplan) wins for its own days:
// today's blocks come from it, so the coach's morning message follows the plan the student made. Days off / other weeks: the usual plan.
function coachTutorPlan(profile, S, cards, now) {
  const tp = coachObj(profile) && coachObj(profile.tplan) && Array.isArray(profile.tplan.days) ? profile.tplan : null;
  if (!tp) return null;
  const today = coachClock(now).day;
  const d = tp.days.find((x) => x && x.iso === today);
  if (!d || d.off || !Array.isArray(d.b) || !d.b.length) return null;
  const due = coachDue(cards, now);
  const blocks = [];
  for (const b of d.b.slice(0, 6)) {
    if (!Array.isArray(b)) continue;
    const min = coachInt(b[3], 5, 240, 20);
    const topic = LEARN_TOPIC_BY_ID.get(String(b[1] || "")) || null;
    if (b[0] === "learn" && topic) blocks.push({ kind: "study", topic, m: typeof S.mastery[topic.title] === "number" ? Math.round(S.mastery[topic.title]) : null, min });
    else if (b[0] === "review") blocks.push({ kind: "review", n: due.length || coachInt(b[2], 1, 40, 3), min });
    else if (b[0] === "mixed" && topic) blocks.push({ kind: "quiz", topic, min });
  }
  if (!blocks.length) return null;
  const main = (blocks.find((b) => b.kind === "study") || blocks.find((b) => b.topic) || {}).topic || null;
  return { blocks, main, due: due.length, total: blocks.reduce((s, b) => s + b.min, 0), tutor: true };
}
function coachPlan(profile, S, cards, now) {
  // the Konkur study planner (planner_core.js, saved as profile.kp by /api/planner + the bot's «برنامه» actions) wins when it is on
  if (coachObj(profile) && coachObj(profile.kp) && typeof kpCoachPlan === "function") {
    const kp = kpCoachPlan(profile.kp, S, now, LEARN_TOPICS);
    if (kp) return kp;
  }
  const fromTutor = coachTutorPlan(profile, S, cards, now);
  if (fromTutor) return fromTutor;
  const P = coachProfile(profile);
  const scope = P.weak.length ? P.weak : learnSubjectScope(S.subject);
  const topics = learnTopicsOf(scope.length ? scope : SUBJECT_KEYS);
  const known = topics
    .map((t) => ({ t, m: typeof S.mastery[t.title] === "number" ? Math.round(S.mastery[t.title]) : null }))
    .filter((x) => x.m !== null)
    .sort((a, b) => a.m - b.m);
  const weak = known.filter((x) => x.m < 80);
  const fresh = topics.filter((t) => typeof S.mastery[t.title] !== "number");
  const dayNo = Math.floor((now + COACH_TZ_MIN * 60000) / 864e5);
  const pickFresh = (k) => (fresh.length ? { t: fresh[(dayNo + k) % fresh.length], m: null } : null);
  const main = weak[0] || pickFresh(0) || known[0] || null;
  let second = weak[1] || pickFresh(1) || null;
  if (second && main && second.t.id === main.t.id) second = null;
  const due = coachDue(cards, now);
  const total = P.mins;
  const blocks = [];
  const reviewMin = due.length ? Math.min(40, coachRound5(total * 0.2)) : 0;
  const quizMin = Math.min(30, coachRound5(total * 0.15));
  const mainMin = coachRound5((total - reviewMin - quizMin) * (second ? 0.6 : 1));
  if (main) blocks.push({ kind: "study", topic: main.t, m: main.m, min: mainMin });
  if (second) blocks.push({ kind: "study", topic: second.t, m: second.m, min: Math.max(5, total - reviewMin - quizMin - mainMin) });
  if (reviewMin) blocks.push({ kind: "review", n: due.length, min: reviewMin });
  if (main) blocks.push({ kind: "quiz", topic: main.t, min: quizMin });
  return { blocks, main: main ? main.t : null, due: due.length, total: blocks.reduce((s, b) => s + b.min, 0) };
}
function coachPlanLines(plan) {
  if (plan && plan.kp && typeof plan.lines === "string") return plan.lines;
  return plan.blocks
    .map((b) => {
      if (b.kind === "study") return `• ${fa(b.min)} دقیقه — «${b.topic.title}» ${b.m === null ? "(هنوز تمرینی ثبت نشده؛ شروع تازه)" : `(تسلط فعلی ${fa(b.m)}٪)`}`;
      if (b.kind === "review") return `• ${fa(b.min)} دقیقه — مرور ${fa(b.n)} اشتباه قبلی که امروز سررسید شده`;
      return `• ${fa(b.min)} دقیقه — تست سنجش «${b.topic.title}»`;
    })
    .join("\n");
}

// ---------------------------------------------------------------------------- the decision (pure)
function coachMilestone(S, facts, st) {
  const ms = st.ms || {};
  const s = [...COACH_STREAK_MS].reverse().find((m) => facts.streak >= m && facts.streak - m < 2);
  if (s && (ms.s | 0) < s) return { type: "streak", n: s };
  const a = [...COACH_ATTEMPT_MS].reverse().find((m) => S.attempts >= m);
  if (a && (ms.a | 0) < a) return { type: "attempts", n: a };
  return null;
}
function coachNextSlot(now, P, after) {
  const base = Math.max(now, after || 0) + 60e3;
  const day = coachClock(base).day;
  const c = [];
  for (let k = 0; k < 3; k++) {
    const d = coachAddDays(day, k);
    c.push(coachAt(d, P.morning), coachAt(d, P.evening));
    if (coachClock(coachAt(d, 12)).dow === 5) c.push(coachAt(d, Math.max(P.morning + 1, P.evening - 2)));
  }
  return Math.min(...c.filter((t) => t >= base));
}
// row: what coach_claim returns. Returns { kind, nextAt, state, ignored, stats, milestone?, plan?, facts, S }
function coachDecide(row, now) {
  const P = coachProfile(row.profile);
  const us = coachObj(row.ustate) ? row.ustate : {};
  const st = coachObj(row.state) ? JSON.parse(JSON.stringify(row.state)) : {};
  st.k = coachObj(st.k) ? st.k : {};
  const S = learnState(row.learn);
  const clk = coachClock(now);
  const stats = [];
  // review cards from the attempts since the last look
  const recent = Array.isArray(row.recent) ? row.recent : [];
  st.cards = coachCards(st.cards, recent, now);
  const newest = recent.reduce((m, a) => Math.max(m, coachTs(a.at)), coachTs(st.seenAt));
  if (newest) st.seenAt = new Date(newest).toISOString();
  // reaction to the last proactive message
  let ignored = row.ignored | 0;
  const lastSent = coachTs(st.lastSentAt);
  const engagedAt = Math.max(coachTs(row.last_engaged_at), coachTs(row.last_attempt_at));
  if (lastSent && engagedAt >= lastSent) {
    if (!st.ackd) stats.push("engaged");
    st.ackd = true;
    ignored = 0;
  } else if (lastSent && !st.ackd && now - lastSent >= COACH_IGNORE_MS) {
    st.ackd = true;
    ignored += 1;
    stats.push("ignored");
  }
  if (st.day !== clk.day) {
    st.day = clk.day;
    st.sent = 0;
  }
  const facts = coachFacts(S, row.last_attempt_at, row.created_at, now);
  const out = (kind, nextAt, extra = {}) => ({ kind, nextAt: Math.max(nextAt, now + 10 * 60e3), state: st, ignored, stats, facts, S, P, ...extra });

  if (ignored >= COACH_SILENT_AFTER) {
    stats.push("silent");
    return out(null, now + 30 * 864e5);
  }
  let notBefore = 0;
  if (ignored >= 3 && lastSent) notBefore = Math.max(notBefore, lastSent + COACH_BACKOFF_DAYS[Math.min(2, ignored - 3)] * 864e5);
  if (coachTs(us.snoozeUntil) > now) notBefore = Math.max(notBefore, coachTs(us.snoozeUntil));
  if (lastSent) notBefore = Math.max(notBefore, lastSent + COACH_GAP_MS);
  const cap = ignored >= 1 ? 1 : P.cap;
  if ((st.sent | 0) >= cap) notBefore = Math.max(notBefore, coachNextSlot(now, P, coachAt(coachAddDays(clk.day, 1), 0)));
  if (notBefore > now) return out(null, notBefore);
  if (coachInQuiet(clk.h, P.quiet)) return out(null, coachNextSlot(now, P));

  // "done for today" (or a used streak freeze) means no more messages today, whatever the kind
  if (us.doneDay === clk.day) return out(null, coachNextSlot(now, P, coachAt(coachAddDays(clk.day, 1), 0)));
  const day = clk.h >= P.morning && clk.h <= P.evening + 1;
  const gentle = typeof wbGentleFollowupDue === "function" && us.gentleFollowup ? wbGentleFollowupDue(us.gentleFollowup, now) : { due: false, message: null };
  const tilt = typeof wbDetectTilt === "function" ? wbDetectTilt(recent) : { tilted: false };
  let kind = null;
  let milestone = null;
  if (day && gentle.due && st.gentleAt !== us.gentleFollowup.at && st.k.gentle !== clk.day) kind = "gentle";
  else if (day && facts.inactive !== null && facts.inactive >= 3 && now - coachTs(st.k.comeback) >= 7 * 864e5) kind = "comeback";
  else if (clk.dow === 5 && clk.h >= Math.max(P.morning + 1, P.evening - 2) && st.k.weekly !== coachWeekKey(now) && S.attempts > 0) kind = "weekly";
  else if (clk.h >= P.evening && st.k.evening !== clk.day && !facts.studiedToday) kind = "evening";
  else if (clk.h >= P.morning && clk.h < P.morning + 4 && st.k.morning !== clk.day) kind = "morning";
  else if (day && (milestone = coachMilestone(S, facts, st))) kind = "milestone";
  if (!kind) return out(null, coachNextSlot(now, P));

  st.sent = (st.sent | 0) + 1;
  st.k[kind] = kind === "comeback" ? now : kind === "weekly" ? coachWeekKey(now) : clk.day;
  if (kind === "gentle" && us.gentleFollowup && us.gentleFollowup.at) st.gentleAt = us.gentleFollowup.at;
  if (kind === "comeback") st.k.morning = clk.day; // the comeback replaces today's morning plan
  if (milestone) {
    st.ms = coachObj(st.ms) ? st.ms : {};
    if (milestone.type === "streak") st.ms.s = milestone.n;
    else st.ms.a = milestone.n;
  }
  if (kind === "weekly") st.wk = { week: coachWeekKey(now), ...coachWeek(S, now) };
  st.lastSentAt = new Date(now).toISOString();
  st.lastKind = kind;
  st.ackd = false;
  const plan = kind === "morning" || kind === "comeback" ? coachPlan(row.profile, S, st.cards, now) : null;
  return out(kind, coachNextSlot(now, P, now + COACH_GAP_MS - 60e3), { milestone, plan, prevWeek: row.state?.wk || null, gentleMsg: gentle.due ? gentle.message : null, tilt });
}

// ---------------------------------------------------------------------------- Persian messages
function coachHash(s) {
  let h = 2166136261;
  for (const ch of String(s)) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return h;
}
const coachPick = (arr, seed) => arr[coachHash(seed) % arr.length];
const COACH_OPENERS = {
  morning: ["☀️ صبح بخیر {name}! امروز را با یک برنامهٔ جمع‌وجور شروع کنیم.", "🌱 {name}، روز تازه، فرصت تازه. این برنامهٔ امروزته:", "☕️ سلام {name}! یک برنامهٔ دقیق از روی تمرین‌های خودت چیدم:"],
  evening: ["🌙 {name}، امروز هنوز تمرینی ثبت نکردی.", "🌙 شب بخیر {name}؛ قبل از خواب یک قدم کوچک؟", "⏳ {name}، روز هنوز تمام نشده."],
  comeback: ["👋 {name}، دلم برای تمرین‌هات تنگ شده!", "🌿 {name}، برگشتن از هر جا ممکنه؛ از همین امروز.", "🤝 {name}، چند روزی نبودی؛ بیا آروم برگردیم."],
  weekly: ["📊 {name}، گزارش این هفته‌ات آماده است:", "🗓 جمعه است {name}؛ مرور هفته:"],
  milestone: ["🏅 {name}، یک نقطهٔ عطف واقعی!", "🎉 آفرین {name}!"],
  gentle: ["🌿 {name}، فقط یه احوالپرسی کوتاه."],
  invite: ["🧭 {name}، می‌خوای مربی کاسپیر کنارت باشه؟"],
};
function coachOpener(kind, name, seed) {
  return coachPick(COACH_OPENERS[kind] || COACH_OPENERS.morning, seed).replace("{name}", name || "دوست من");
}
// Builds the text and the button spec of one proactive message. Every number comes from `d` (real data).
function coachCompose(d, name, seed, opener = null) {
  const head = opener || coachOpener(d.kind, name, seed);
  const f = d.facts;
  const S = d.S;
  const lines = [head, ""];
  const rows = [];
  const quiz = (t) => (t ? { t: `🎯 شروع: ${t.title.slice(0, 26)}`, a: "cq", g: t.id } : { t: "🎯 یک سؤال تمرینی", a: "cq", g: "auto" });
  if (d.kind === "gentle") {
    lines.push(d.gentleMsg || "امروز حالت چطوره؟ اگه حوصله نداری اصلاً اشکالی نداره، می‌تونی فقط ۵ دقیقه مرور سبک کنی یا استراحت کنی.");
    rows.push([{ t: "🫧 تنفس ۶۰ ثانیه", a: "wb", g: "box" }, { t: "🎯 فقط ۱ سؤال سبک", a: "cq", g: "auto" }], [{ t: "💬 گفت‌وگو با مشاور", a: "tm", g: "c" }]);
  } else if (d.kind === "morning" || d.kind === "comeback") {
    const plan = d.plan || { blocks: [], due: 0, main: null, total: 0 };
    if (d.kind === "comeback") {
      lines.push(f.inactive !== null ? `آخرین تمرینت ${fa(f.inactive)} روز پیش بود. لازم نیست جبران کنی؛ فقط امروز را شروع کن.` : "لازم نیست جبران کنی؛ فقط امروز را شروع کن.");
      if (plan.main) lines.push(`پیشنهاد امروز: ۱۰ دقیقه روی «${plan.main.title}».`);
      rows.push([quiz(plan.main)], [{ t: "⏸ سه روز مکث", a: "cp", g: "3" }, { t: "🔕 دیگر پیام نده", a: "cx" }]);
    } else {
      lines.push(plan.blocks.length ? `🗓 برنامهٔ امروز (${fa(plan.total)} دقیقه):\n${coachPlanLines(plan)}` : "🗓 امروز با چند سؤال تمرینی شروع کن تا برنامه از جواب‌های خودت ساخته شود.");
      if (f.streak > 0) lines.push(`\n🔥 پیوستگی فعلی: ${fa(f.streak)} روز`);
      if (d.tilt && d.tilt.tilted && d.tilt.message) { lines.push(`\n🌿 ${d.tilt.message}`); rows.push([{ t: "🫧 تنفس ۶۰ ثانیه", a: "wb", g: "box" }]); }
      rows.push([quiz(plan.main)]);
      if (plan.due) rows.push([{ t: `🔁 مرور اشتباه‌ها (${fa(plan.due)})`, a: "cr" }]);
      rows.push([{ t: "😴 دو ساعت بعد", a: "cz", g: "2" }, { t: "✅ امروز خوندم", a: "cn" }]);
    }
  } else if (d.kind === "evening") {
    if (f.streak > 0) lines.push(`🔥 پیوستگی ${fa(f.streak)} روزه‌ات امشب تمام می‌شود، مگر اینکه امروز حتی یک تمرین ثبت کنی. ده دقیقه کافی است.`);
    else lines.push("یک تمرین کوتاه ده‌دقیقه‌ای امروز را هم جزو روزهای خوانده‌شده می‌کند.");
    if (d.tilt && d.tilt.tilted && d.tilt.message) { lines.push(`\n🌿 ${d.tilt.message}`); rows.push([{ t: "🫧 تنفس ۶۰ ثانیه", a: "wb", g: "box" }]); }
    rows.push([quiz(d.mainTopic)]);
    const fr = [];
    if (f.streak > 0 && f.studiedYesterday && d.freezeOk) fr.push({ t: "🧊 فریز پیوستگی (هفته‌ای یک بار)", a: "cf" });
    if (fr.length) rows.push(fr);
    rows.push([{ t: "✅ امروز خوندم", a: "cn" }, { t: "😴 فردا", a: "cz", g: "t" }]);
  } else if (d.kind === "weekly") {
    const w = coachWeek(S, d.now);
    lines.push(`• روزهای فعال: ${fa(w.days)} از ۷`);
    lines.push(`• پاسخ‌های این هفته: ${fa(w.answers)}`);
    const pw = d.prevWeek;
    if (pw && pw.week && pw.week !== coachWeekKey(d.now) && Number.isFinite(pw.answers)) {
      const diff = w.answers - pw.answers;
      lines.push(diff === 0 ? "• هم‌اندازهٔ هفتهٔ قبل" : `• ${diff > 0 ? "بیشتر" : "کمتر"} از هفتهٔ قبل: ${fa(Math.abs(diff))} پاسخ`);
    }
    if (f.acc !== null) lines.push(`• دقت کلی: ${fa(f.acc)}٪ از ${fa(S.attempts)} پاسخ`);
    if (f.streak > 0) lines.push(`• پیوستگی: ${fa(f.streak)} روز (بهترین: ${fa(f.best)})`);
    const wk = learnWeak(S);
    if (wk.length) {
      lines.push(`\n🔻 تمرکز هفتهٔ بعد: «${wk[0][0]}» (${fa(Math.round(wk[0][1]))}٪)`);
      if (typeof acaDiagnosePrerequisites === "function") {
        const pre = acaDiagnosePrerequisites(S, wk[0][0]);
        if (pre.recommendation) lines.push(`🧩 ${pre.recommendation}`);
      }
    }
    if (typeof wbCalibrateConfidence === "function") {
      const cal = wbCalibrateConfidence(S);
      if (cal.ready && cal.note) lines.push(`🎯 ${cal.note}`);
    }
    const t = wk.length ? LEARN_TOPIC_BY_TITLE.get(wk[0][0]) : null;
    rows.push([quiz(t)], [{ t: "⚙️ تنظیمات مربی", a: "cs" }]);
  } else if (d.kind === "milestone") {
    const m = d.milestone;
    lines.push(m.type === "streak" ? `🔥 ${fa(m.n)} روز پیوسته تمرین کردی.` : `🧩 از ${fa(m.n)} پاسخ ثبت‌شده رد شدی.`);
    if (f.acc !== null) lines.push(`دقت کلی‌ات: ${fa(f.acc)}٪.`);
    rows.push([quiz(d.mainTopic)]);
  }
  if (d.kind !== "weekly" && d.kind !== "comeback") rows.push([{ t: "⚙️ تنظیمات", a: "cs" }, { t: "⏸ مکث", a: "cp", g: "3" }]);
  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 3800), rows };
}

// ---------------------------------------------------------------------------- AI opener (optional, validated)
const COACH_AI_SYS =
  "تو «مربی کاسپیر» هستی، مربی درسی مهربان و دقیق کنکور تجربی. فقط یک جملهٔ کوتاه فارسی (حداکثر ۲۰ کلمه) بنویس که پیام امروز را شروع کند. " +
  "هیچ عدد، تاریخ، درصد یا آماری ننویس. Markdown، فهرست و نقل‌قول ننویس. حداکثر یک ایموجی. خطاب صمیمی و محترمانه. " +
  "هرگز نام هیچ مدل، شرکت، سرویس یا فناوری را نیاور؛ تو فقط «مربی کاسپیر» هستی.";
const COACH_AI_BANNED = /(gpt|openai|chatgpt|claude|anthropic|llama|mistral|gemini|google|bard|deepmind|llm|مدل زبانی|هوش مصنوعی|جمینی|گوگل|چت‌?\s?جی‌?پی‌?تی|دستیار مجازی)/i;
function coachValidOpener(t) {
  const s = String(t || "").replace(/\s+/g, " ").trim();
  if (s.length < 8 || s.length > 160) return null;
  if (/[0-9۰-۹٠-٩]/.test(s)) return null; // no invented numbers
  if (/[*_`#<>[\]{}|\\]/.test(s) || /https?:|www\./i.test(s)) return null;
  if (COACH_AI_BANNED.test(s) || brandSafe(s) !== s) return null;
  if (!/[\u0600-\u06FF]/.test(s)) return null;
  return s;
}
async function coachAiOpener(env, kind, name, topicTitle) {
  const what = { morning: "شروع برنامهٔ امروز", comeback: "برگشتن بعد از چند روز دوری از درس" }[kind] || "شروع پیام";
  const r = await geminiChat(env, {
    system: COACH_AI_SYS,
    history: [],
    message: `موقعیت: ${what}. نام دانش‌آموز: ${String(name || "دوست من").slice(0, 30)}.${topicTitle ? ` مبحث پیشنهادی امروز: ${topicTitle}.` : ""}`,
    tools: false,
  }).catch(() => ({ ok: false }));
  return r && r.ok ? coachValidOpener(r.text) : null;
}

// ---------------------------------------------------------------------------- storage (no-op without the tables)
function coachMissing() {
  return coachMissingUntil > Date.now();
}
async function coachRpc(env, fn, p) {
  if (coachMissing()) return { missing: true };
  try {
    return { ok: true, r: await lrpc(env, fn, p) };
  } catch (e) {
    if (rpcMissing(e)) {
      coachMissingUntil = Date.now() + 5 * 60e3;
      return { missing: true };
    }
    return { error: true };
  }
}
async function coachGet(env, uid) {
  const x = await coachRpc(env, "coach_get", { tg_id: String(uid) });
  if (!x.ok) return { missing: !!x.missing, error: !!x.error, row: null };
  return { row: x.r && x.r.found ? x.r : null };
}
async function coachSave(env, uid, patch) {
  const x = await coachRpc(env, "coach_save", { tg_id: String(uid), ...patch });
  return x.ok ? x.r : null;
}
function coachTouch(env, ctx, uid, kind) {
  const job = coachRpc(env, "coach_touch", { tg_id: String(uid), kind: String(kind || "x").slice(0, 20) }).catch(() => null);
  if (ctx?.waitUntil) ctx.waitUntil(job);
  return job;
}

// ---------------------------------------------------------------------------- the cron run
async function coachTick(env, ctx, now = Date.now()) {
  const mode = coachMode(env);
  if (mode === "off") return { ok: true, off: true };
  if (!env.SUPABASE_URL || coachMissing()) return { ok: true, skipped: true };
  const t0 = Date.now();
  let budget = COACH_BUDGET;
  const only = mode === "admins" ? coachAdminIds(env) : null;
  if (only && !only.length) return { ok: true, skipped: true };
  const aiCap = proInt(env.COACH_AI_DAILY, 150, 0, 100000);
  const aiOn = String(env.COACH_AI ?? "1") !== "0";
  const res = { ok: true, claimed: 0, sent: 0, ai: 0, released: 0, batches: 0 };
  let kvLoaded = false;
  for (let b = 0; b < 3; b++) {
    if (budget < 6 || Date.now() - t0 > 20000) break;
    const lim = Math.min(COACH_BATCH, budget - 3);
    budget -= 1;
    const c = await coachRpc(env, "coach_claim", { limit: lim, lease_sec: 300, ...(only ? { only } : {}) });
    if (c.missing) return { ...res, missing: true };
    if (!c.ok) break;
    const rows = Array.isArray(c.r?.rows) ? c.r.rows : [];
    res.batches++;
    if (!rows.length) break;
    res.claimed += rows.length;
    budget -= 1; // the commit
    if (!kvLoaded) {
      budget -= 1; // the access settings (cached per isolate afterwards)
      await getKvConfig(env).catch(() => ({}));
      kvLoaded = true;
    }
    let aiToday = c.r.ai_today | 0;
    const items = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const base = { tg_id: String(row.tg_id), claim_id: String(row.claim_id) };
      if (budget < rows.length - i || Date.now() - t0 > 24000) {
        items.push({ ...base, release: true });
        res.released++;
        continue;
      }
      let it;
      try {
        it = await coachProcess(env, row, now, {
          spareAi: () => aiOn && aiToday < aiCap && budget - (rows.length - i) >= COACH_AI_COST + 6,
          spend: (n) => {
            budget -= n;
          },
        });
      } catch (e) {
        console.log(JSON.stringify({ evt: "coach_error", msg: String(e?.message || e).slice(0, 120) }));
        it = { next_at: new Date(now + 3600e3).toISOString(), stats: ["error"] };
      }
      if (it.ai) {
        aiToday++;
        res.ai++;
      }
      if (it.sent) res.sent++;
      delete it.ai;
      items.push({ ...base, ...it });
    }
    const w = await coachRpc(env, "coach_commit", { items });
    if (!w.ok) console.log(JSON.stringify({ evt: "coach_commit_failed" }));
    if (rows.length < lim) break;
  }
  const clk = coachClock(now);
  if (clk.h === 4 && clk.m < 15 && budget >= 1) await coachRpc(env, "coach_purge", {});
  return res;
}

async function coachProcess(env, row, now, io) {
  const tg = String(row.tg_id);
  const m = row.member;
  const access = m ? await resolveAccessContext(env, { ...m, telegram_user_id: tg }) : null;
  if (!access || !access.mainAppUnlocked) return { next_at: new Date(now + 864e5).toISOString(), stats: ["noaccess"] };
  if (row.tg_blocked) return { stop: true, stats: ["blocked"] };
  const d = coachDecide(row, now);
  const keep = { state: d.state, ignored: d.ignored, next_at: new Date(d.nextAt).toISOString(), stats: d.stats };
  if (!d.kind) return keep;
  const name = String(m.first_name || "").trim().slice(0, 30);
  const seed = `${tg}|${d.kind}|${coachClock(now).day}`;
  const us = coachObj(row.ustate) ? row.ustate : {};
  const ranked = learnWeak(d.S);
  const mainTopic = d.plan?.main || (ranked.length ? LEARN_TOPIC_BY_TITLE.get(ranked[0][0]) || null : null);
  let opener = null;
  let ai = false;
  if ((d.kind === "morning" || d.kind === "comeback") && io.spareAi()) {
    io.spend(COACH_AI_COST);
    ai = true;
    opener = await coachAiOpener(env, d.kind, name, mainTopic?.title);
    if (opener) opener = `🧭 ${opener}`;
  }
  const msg = coachCompose({ ...d, now, mainTopic, freezeOk: us.freezeWeek !== coachWeekKey(now) }, name, seed, opener);
  io.spend(1);
  const r = await tgRaw(env, "sendMessage", { chat_id: tg, text: msg.text, disable_web_page_preview: true, reply_markup: await kb(env, tg, msg.rows) });
  const stats = [...d.stats, ...(ai ? ["ai", opener ? "ai_ok" : "ai_fallback"] : [])];
  if (r.ok) return { ...keep, sent: true, ai, stats: [...stats, `send:${d.kind}`] };
  if (r.code === 403 || /blocked|deactivated|chat not found/i.test(r.desc || "")) return { stop: true, ai, stats: [...stats, "blocked"] };
  // not delivered: keep the cards, do not count the message, try again soon
  const prev = coachObj(row.state) ? row.state : {};
  return {
    state: { ...prev, cards: d.state.cards, seenAt: d.state.seenAt },
    next_at: new Date(now + (r.code === 429 ? Math.max(15 * 60e3, (r.retry_after | 0) * 1000) : 30 * 60e3)).toISOString(),
    ai,
    stats: [...stats, "send_failed"],
  };
}

// ---------------------------------------------------------------------------- chat side
const COACH_SOON = "🧭 مربی کاسپیر به‌زودی فعال می‌شود.";
async function coachGuard(env, chatId, messageId, uid) {
  if (!coachAllowed(env, uid)) {
    await showView(env, chatId, messageId, COACH_SOON, await kb(env, uid, [[{ t: "🏠 منوی اصلی", a: "h" }]]));
    return false;
  }
  return true;
}
const coachTyping = (env, chatId) => tgRaw(env, "sendChatAction", { chat_id: chatId, action: "typing" }, 4000).catch(() => null);

async function coachOpen(env, ctx, chatId, messageId, uid) {
  if (!(await coachGuard(env, chatId, messageId, uid))) return null;
  const g = await coachGet(env, uid);
  if (g.missing || g.error) return showView(env, chatId, messageId, COACH_SOON, await kb(env, uid, [[{ t: "🏠 منوی اصلی", a: "h" }]]));
  if (!g.row || !g.row.onboarded) return coachStep(env, chatId, messageId, uid, "goal");
  return coachSettings(env, chatId, messageId, uid, g.row);
}

async function coachDraft(env, uid, patch = null) {
  const st = ustore(env, uid);
  const cur = (await st.get("cob").catch(() => null)) || {};
  if (!patch) return cur;
  const next = { ...cur, ...patch };
  await st.put("cob", next).catch(() => {});
  return next;
}

async function coachStep(env, chatId, messageId, uid, step, draft = null) {
  const back = [{ t: "🏠 منو", a: "h" }];
  if (step === "goal") {
    await ustore(env, uid).put("cob", {}).catch(() => {});
    return showView(
      env,
      chatId,
      messageId,
      "🧭 مربی کاسپیر\n\nهر روز از روی تمرین‌های واقعی خودت یک برنامهٔ کوتاه می‌چینم، اشتباه‌ها را سر وقت برای مرور برمی‌گردانم و حواسم به پیوستگی‌ات هست. حداکثر دو پیام در روز، نه در ساعت خواب، و هر وقت بخواهی ساکت می‌شوم.\n\n۱/۵ · هدفت چیه؟",
      await kb(env, uid, [[{ t: "🎯 کنکور تجربی", a: "cg", g: "konkur" }], [{ t: "📚 امتحان‌های مدرسه", a: "cg", g: "school" }], [{ t: "📈 فقط بهتر شدن", a: "cg", g: "improve" }], back])
    );
  }
  if (step === "mins") {
    return showView(
      env,
      chatId,
      messageId,
      "۲/۵ · روزی چقدر وقت برای درس داری؟",
      await kb(env, uid, [
        [{ t: "۱ ساعت", a: "cd", g: "60" }, { t: "۲ ساعت", a: "cd", g: "120" }, { t: "۳ ساعت", a: "cd", g: "180" }],
        [{ t: "۴ ساعت", a: "cd", g: "240" }, { t: "۶ ساعت", a: "cd", g: "360" }, { t: "۸ ساعت", a: "cd", g: "480" }],
        back,
      ])
    );
  }
  if (step === "morning") {
    return showView(
      env,
      chatId,
      messageId,
      "۳/۵ · برنامهٔ صبح را چه ساعتی بفرستم؟ (به وقت تهران)",
      await kb(env, uid, [[6, 7, 8].map((h) => ({ t: `${fa(h)}:۰۰`, a: "cm", g: String(h) })), [9, 10, 11].map((h) => ({ t: `${fa(h)}:۰۰`, a: "cm", g: String(h) })), back])
    );
  }
  if (step === "evening") {
    return showView(
      env,
      chatId,
      messageId,
      "۴/۵ · یادآوری عصر (فقط اگر آن روز هنوز تمرین نکرده باشی) چه ساعتی؟",
      await kb(env, uid, [[17, 18, 19].map((h) => ({ t: `${fa(h)}:۰۰`, a: "ce", g: String(h) })), [20, 21, 22].map((h) => ({ t: `${fa(h)}:۰۰`, a: "ce", g: String(h) })), back])
    );
  }
  if (step === "weak") {
    const d = draft || (await coachDraft(env, uid));
    const sel = new Set(Array.isArray(d.weak) ? d.weak : []);
    const b = (s) => ({ t: `${sel.has(s) ? "✅ " : ""}${COACH_SUBJ_ICON[s]}`, a: "cw", g: s });
    return showView(
      env,
      chatId,
      messageId,
      "۵/۵ · کدام درس‌ها برایت سخت‌ترند؟ (چندتا را می‌توانی انتخاب کنی؛ اگر هیچ‌کدام، از روی تمرین‌هایت تشخیص می‌دهم)",
      await kb(env, uid, [[b("biology"), b("chemistry")], [b("physics"), b("math")], [{ t: sel.size ? "➡️ ادامه" : "➡️ ادامه (تشخیص خودکار)", a: "cw", g: "ok" }]])
    );
  }
  // opt-in
  const d = draft || (await coachDraft(env, uid));
  const P = coachProfile(d);
  return showView(
    env,
    chatId,
    messageId,
    `✨ تقریباً تمام شد.\n\n🎯 هدف: ${COACH_GOALS[P.goal]}\n⏱ زمان روزانه: ${fa(P.mins / 60)} ساعت\n☀️ برنامهٔ صبح: ${fa(P.morning)}:۰۰ · 🌙 یادآوری عصر: ${fa(P.evening)}:۰۰\n📚 درس‌های سخت: ${P.weak.length ? P.weak.map((s) => LEARN_SUBJECTS[s]).join("، ") : "تشخیص خودکار"}\n\nبفرستم؟ حداکثر دو پیام در روز، هیچ‌وقت بین ${fa(P.quiet[0])}:۰۰ تا ${fa(P.quiet[1])}:۰۰، و با یک دکمه مکث یا خاموش می‌شود.`,
    await kb(env, uid, [[{ t: "✅ آره، کنارم باش", a: "cy", g: "1" }], [{ t: "فقط وقتی خودم خواستم", a: "cy", g: "0" }]])
  );
}

function coachStatusLine(row) {
  if (!row || !row.enabled || row.stopped) return "🔕 پیام‌های مربی خاموش است (برنامهٔ امروز همیشه از همین‌جا در دسترس است).";
  if (row.admin_blocked) return "🔕 پیام‌های مربی برای این حساب غیرفعال شده است.";
  if (row.paused_until && Date.parse(row.paused_until) > Date.now()) {
    const c = coachClock(Date.parse(row.paused_until));
    return `⏸ در مکث تا ${fa(c.day.slice(5).replace("-", "/"))} ساعت ${fa(c.h)}:${String(c.m).padStart(2, "0").replace(/[0-9]/g, (x) => "۰۱۲۳۴۵۶۷۸۹"[x])}`;
  }
  return "🔔 مربی فعال است.";
}

async function coachSettings(env, chatId, messageId, uid, row, lead = "") {
  const P = coachProfile(row?.profile);
  const on = row && row.enabled && !row.stopped;
  const paused = row && row.paused_until && Date.parse(row.paused_until) > Date.now();
  const text =
    (lead ? `${lead}\n\n` : "") +
    `🧭 مربی من\n\n${coachStatusLine(row)}\n\n🎯 هدف: ${COACH_GOALS[P.goal]}\n⏱ زمان روزانه: ${fa(P.mins / 60)} ساعت\n☀️ صبح: ${fa(P.morning)}:۰۰ · 🌙 عصر: ${fa(P.evening)}:۰۰\n📚 درس‌های سخت: ${P.weak.length ? P.weak.map((s) => LEARN_SUBJECTS[s]).join("، ") : "تشخیص خودکار"}`;
  const rows = [[{ t: "📋 برنامهٔ امروز", a: "ct" }, { t: "🔁 مرور اشتباه‌ها", a: "cr" }], [{ t: "✏️ تنظیم دوباره", a: "co" }]];
  if (on && !paused) rows.push([{ t: "⏸ مکث ۳ روز", a: "cp", g: "3" }, { t: "⏸ مکث ۷ روز", a: "cp", g: "7" }], [{ t: "🔕 خاموش کردن پیام‌ها", a: "cx" }]);
  else rows.push([{ t: "🔔 روشن کردن پیام‌ها", a: "cu" }]);
  rows.push([{ t: "🏠 منوی اصلی", a: "h" }]);
  return showView(env, chatId, messageId, text, await kb(env, uid, rows));
}

async function coachTodayPlan(env, ctx, chatId, messageId, uid) {
  await coachTyping(env, chatId);
  const pu = await learnGate(env, chatId, messageId, uid);
  if (!pu) return null;
  let S;
  try {
    S = (await learnLoad(env, pu.user_id)).S;
  } catch (e) {
    if (rpcMissing(e)) return showView(env, chatId, messageId, PRO_MSG.bank_off, await kb(env, uid, [[{ t: "🏠 منوی اصلی", a: "h" }]]));
    throw e;
  }
  const g = coachAllowed(env, uid) ? await coachGet(env, uid) : { row: null };
  const row = g.row;
  const now = Date.now();
  const plan = coachPlan(row?.profile, S, row?.state?.cards, now);
  const facts = coachFacts(S, null, null, now);
  const text =
    `📋 برنامهٔ امروز${S.attempts ? "" : " (شروع)"}\n\n` +
    (plan.blocks.length ? `${coachPlanLines(plan)}\n\nجمع: ${fa(plan.total)} دقیقه` : "با چند سؤال تمرینی شروع کن تا برنامه از جواب‌های خودت ساخته شود.") +
    (facts.studiedToday ? "\n\n✅ امروز تمرین ثبت کرده‌ای." : facts.streak > 0 ? `\n\n🔥 پیوستگی ${fa(facts.streak)} روزه؛ امروز هم یک تمرین ثبت کن.` : "") +
    (plan.main && typeof acaDiagnosePrerequisites === "function" ? (() => { const pre = acaDiagnosePrerequisites(S, plan.main.title); return pre.recommendation ? `\n\n🧩 ${pre.recommendation}` : ""; })() : "") +
    (typeof wbCalibrateConfidence === "function" ? (() => { const cal = wbCalibrateConfidence(S); return cal.ready && cal.status !== "balanced" && cal.note ? `\n\n🎯 ${cal.note}` : ""; })() : "");
  const rows = [[plan.main ? { t: `🎯 شروع: ${plan.main.title.slice(0, 26)}`, a: "cq", g: plan.main.id } : { t: "🎯 یک سؤال تمرینی", a: "cq", g: "auto" }]];
  if (plan.due) rows.push([{ t: `🔁 مرور اشتباه‌ها (${fa(plan.due)})`, a: "cr" }]);
  if (coachAllowed(env, uid) && !(row && row.onboarded)) rows.push([{ t: "🧭 تنظیم مربی", a: "co" }]);
  rows.push([{ t: "🏠 منوی اصلی", a: "h" }]);
  return showView(env, chatId, messageId, text, await kb(env, uid, rows));
}

function coachTomorrowMorning(P, now) {
  return coachAt(coachAddDays(coachClock(now).day, 1), P.morning);
}

// Buttons: x.<c?>.<arg>.<sig> — access was checked by the caller.
async function coachCallback(env, ctx, cb, p, chatId, mid, uid) {
  if (!coachAllowed(env, uid)) {
    await answerCallback(env, cb.id, COACH_SOON, true);
    return null;
  }
  const a = p.action;
  const arg = String(p.arg || "");
  const now = Date.now();
  if (!["co", "cg", "cd", "cm", "ce", "cw", "cy"].includes(a)) coachTouch(env, ctx, uid, a);
  if (a === "cq") {
    await answerCallback(env, cb.id);
    const tp = LEARN_TOPIC_BY_ID.get(arg);
    return proPracticeStart(env, chatId, null, uid, tp ? tp.subject : "auto", tp ? tp.id : null);
  }
  if (a === "cr") {
    await answerCallback(env, cb.id);
    const g = await coachGet(env, uid);
    const due = coachDue(g.row?.state?.cards, now);
    const tp = coachCardTopic(due[0]);
    if (!tp) {
      await sendMessage(env, chatId, "👌 الان مروری سررسید نشده؛ یک سؤال از ضعیف‌ترین مبحثت می‌آورم.");
      return proPracticeStart(env, chatId, null, uid, "auto");
    }
    return proPracticeStart(env, chatId, null, uid, tp.subject, tp.id);
  }
  if (a === "ct") {
    await answerCallback(env, cb.id);
    return coachTodayPlan(env, ctx, chatId, null, uid);
  }
  if (a === "cs" || a === "co") {
    await answerCallback(env, cb.id);
    if (a === "co") return coachStep(env, chatId, mid, uid, "goal");
    return coachOpen(env, ctx, chatId, mid, uid);
  }
  // onboarding
  if (a === "cg") {
    await answerCallback(env, cb.id);
    await coachDraft(env, uid, { goal: COACH_GOALS[arg] ? arg : "konkur" });
    return coachStep(env, chatId, mid, uid, "mins");
  }
  if (a === "cd") {
    await answerCallback(env, cb.id);
    await coachDraft(env, uid, { mins: coachInt(arg, 30, 600, 120) });
    return coachStep(env, chatId, mid, uid, "morning");
  }
  if (a === "cm") {
    await answerCallback(env, cb.id);
    await coachDraft(env, uid, { morning: coachInt(arg, 5, 12, 8) });
    return coachStep(env, chatId, mid, uid, "evening");
  }
  if (a === "ce") {
    await answerCallback(env, cb.id);
    await coachDraft(env, uid, { evening: coachInt(arg, 15, 22, 21) });
    return coachStep(env, chatId, mid, uid, "weak");
  }
  if (a === "cw") {
    await answerCallback(env, cb.id);
    const d = await coachDraft(env, uid);
    if (arg === "ok") return coachStep(env, chatId, mid, uid, "optin", d);
    if (!SUBJECT_KEYS.includes(arg)) return null;
    const w = new Set(Array.isArray(d.weak) ? d.weak : []);
    if (w.has(arg)) w.delete(arg);
    else w.add(arg);
    return coachStep(env, chatId, mid, uid, "weak", await coachDraft(env, uid, { weak: [...w] }));
  }
  if (a === "cy") {
    const d = await coachDraft(env, uid);
    const P = coachProfile(d);
    const yes = arg === "1";
    const row = await coachSave(env, uid, { profile: P, onboarded: true, enabled: yes });
    if (!row) {
      await answerCallback(env, cb.id, COACH_SOON, true);
      return null;
    }
    await answerCallback(env, cb.id, yes ? "✅ مربی فعال شد" : "ذخیره شد", false);
    await ustore(env, uid).del("cob").catch(() => {});
    coachTouch(env, ctx, uid, "optin");
    return coachSettings(env, chatId, mid, uid, row, yes ? `✅ از ${fa(P.morning)}:۰۰ صبح‌ها برنامه را می‌فرستم.` : "👌 فقط وقتی خودت بخواهی؛ برنامهٔ امروز همیشه از همین‌جا در دسترس است.");
  }
  // invitation answer
  if (a === "ci") {
    await answerCallback(env, cb.id);
    if (arg === "1") return coachStep(env, chatId, mid, uid, "goal");
    await coachSave(env, uid, { ustate_patch: { declinedAt: new Date(now).toISOString() } });
    return showView(env, chatId, mid, "👌 باشه. هر وقت خواستی از منو «🧭 مربی من» را بزن یا /coach را بفرست.", null);
  }
  // student controls on proactive messages
  const g = await coachGet(env, uid);
  if (g.missing || !g.row) {
    await answerCallback(env, cb.id, COACH_SOON, true);
    return null;
  }
  const P = coachProfile(g.row.profile);
  const today = coachClock(now).day;
  if (a === "cz") {
    const until = arg === "t" ? coachTomorrowMorning(P, now) : now + coachInt(arg, 1, 12, 2) * 3600e3;
    await coachSave(env, uid, { ustate_patch: { snoozeUntil: new Date(until).toISOString() }, wake_at: new Date(until).toISOString() });
    await answerCallback(env, cb.id, arg === "t" ? "😴 فردا صبح" : `😴 ${fa(coachInt(arg, 1, 12, 2))} ساعت بعد`, false);
    return null;
  }
  if (a === "cn") {
    await coachSave(env, uid, { ustate_patch: { doneDay: today }, wake_at: new Date(coachTomorrowMorning(P, now)).toISOString() });
    await answerCallback(env, cb.id, "✅ عالی! امروز دیگر پیامی نمی‌فرستم.", false);
    return null;
  }
  if (a === "cf") {
    const wk = coachWeekKey(now);
    if (g.row.ustate?.freezeWeek === wk) return answerCallback(env, cb.id, "🧊 فریز این هفته را قبلاً استفاده کرده‌ای.", true);
    const pu = await platformUser(env, uid);
    if (!pu.ok) return answerCallback(env, cb.id, PRO_MSG.platform_off.slice(0, 190), true);
    const verdictOf = (S) => (S.lastDay === today ? "today" : S.lastDay === coachAddDays(today, -1) && S.streak.current > 0 ? "ok" : "none");
    let verdict = verdictOf((await learnLoad(env, pu.user_id).catch(() => ({ S: learnState(null) }))).S);
    if (verdict === "ok") {
      // today counts as kept (not as studied): tomorrow's practice continues the streak
      const c = await learnCommit(env, pu.user_id, "learn_state_put", (S) => {
        verdict = verdictOf(S);
        if (verdict === "ok") S.lastDay = today;
        return { payload: {}, out: verdict };
      }).catch(() => ({ busy: true }));
      if (c.busy || c.notFound) return answerCallback(env, cb.id, PRO_MSG.busy, true);
    }
    if (verdict === "today") return answerCallback(env, cb.id, "✅ امروز تمرین کرده‌ای؛ پیوستگی‌ات امن است.", true);
    if (verdict !== "ok") return answerCallback(env, cb.id, "پیوستگی فعالی برای فریز نیست؛ از امروز یک پیوستگی تازه بساز.", true);
    await coachSave(env, uid, { ustate_patch: { freezeWeek: wk, doneDay: today }, wake_at: new Date(coachTomorrowMorning(P, now)).toISOString() });
    return answerCallback(env, cb.id, "🧊 پیوستگی‌ات برای امروز حفظ شد (یک بار در هفته).", true);
  }
  if (a === "cp") {
    const days = coachInt(arg, 1, 30, 3);
    const row = await coachSave(env, uid, { pause_days: days });
    await answerCallback(env, cb.id, `⏸ ${fa(days)} روز پیامی نمی‌فرستم.`, false);
    return row ? coachSettings(env, chatId, mid, uid, row) : null;
  }
  if (a === "cx") {
    const row = await coachSave(env, uid, { stopped: true });
    await answerCallback(env, cb.id, "🔕 پیام‌های مربی خاموش شد.", false);
    return row ? coachSettings(env, chatId, mid, uid, row) : null;
  }
  if (a === "cu") {
    const row = await coachSave(env, uid, g.row.onboarded ? { resume: true } : { resume: true, onboarded: true });
    await answerCallback(env, cb.id, "🔔 مربی دوباره فعال شد.", false);
    return row ? coachSettings(env, chatId, mid, uid, row) : null;
  }
  return answerCallback(env, cb.id);
}

// The single invitation: sent once per access holder, only right after they open /menu themselves.
async function coachMaybeInvite(env, chatId, uid, name) {
  if (!coachAllowed(env, uid)) return null;
  const store = ustore(env, uid);
  if (await store.get("cinv").catch(() => null)) return null;
  const g = await coachGet(env, uid);
  if (g.missing || g.error) return null; // tables not installed yet: never mark, never send
  if (g.row && (g.row.onboarded || g.row.ustate?.invitedAt || g.row.ustate?.declinedAt)) {
    await store.put("cinv", 1).catch(() => {});
    return null;
  }
  const saved = await coachSave(env, uid, { ustate_patch: { invitedAt: new Date().toISOString() } });
  if (!saved) return null;
  await store.put("cinv", 1).catch(() => {});
  return sendMessage(
    env,
    chatId,
    `${coachOpener("invite", name, uid)}\n\nهر صبح یک برنامهٔ کوتاه از روی تمرین‌های خودت، مرور به‌موقع اشتباه‌ها و یک یادآوری عصر وقتی پیوستگی‌ات در خطر است. حداکثر دو پیام در روز و هر وقت بخواهی خاموش.`,
    { reply_markup: await kb(env, uid, [[{ t: "✅ آره، تنظیمش کن", a: "ci", g: "1" }, { t: "فعلاً نه", a: "ci", g: "0" }]]) }
  );
}

// ---------------------------------------------------------------------------- free-text intents
function detectCoachIntent(raw) {
  const t = String(raw || "").replace(/\u200c/g, " ").replace(/\s+/g, " ").trim();
  if (!t || t.length > 120) return null;
  if (/(مربی|کوچ|یادآوری|یادآور).*(خاموش|قطع|غیرفعال|نفرست|نده|بسه|استاپ|stop)|(دیگه|دیگر) پیام (نده|نفرست)|^stop coach$/i.test(t)) return { name: "coach_stop", args: {} };
  if (/(امروز|الان|امشب).{0,12}(چی|چه|کدوم|کدام).{0,12}(بخونم|بخوانم|بخونیم|مطالعه کنم|کار کنم)|برنامه ?(ی|ٔ)? ?(امروز|امروزم)|برنامه امروزم/.test(t)) return { name: "coach_plan", args: {} };
  if (/(خسته ?(ا|ه)?م|خیلی خسته|حوصله ندارم|بی ?حوصله|کلافه ?(ا|ه)?م|انگیزه ندارم|نمی ?کشم|بریدم|دیگه نمیتونم|دیگه نمی‌تونم)/.test(t)) return { name: "coach_tired", args: {} };
  return null;
}

async function coachTired(env, ctx, chatId, uid) {
  await coachTyping(env, chatId);
  const g = coachAllowed(env, uid) ? await coachGet(env, uid) : { row: null };
  const on = !!(g.row && g.row.enabled && !g.row.stopped);
  const text = coachPick(
    [
      "💛 خستگی یعنی زحمت کشیده‌ای. لازم نیست امروز همه‌چیز را تمام کنی.\n\nیک پیشنهاد: فقط یک سؤال دودقیقه‌ای، یا امروز را همین‌جا ببند و فردا تازه شروع کن.",
      "🌿 حق داری خسته باشی. ذهن خسته با استراحت کوتاه بهتر از فشار جواب می‌دهد.\n\nیا یک سؤال کوچک بزن و تمام، یا امروز را ببند.",
      "🤍 قبول دارم که سخت است. یک لیوان آب، ده دقیقه دور از صفحه، بعد اگر خواستی فقط یک سؤال.",
    ],
    `${uid}|tired|${coachClock(Date.now()).day}`
  );
  const rows = [[{ t: "🎯 فقط یک سؤال کوتاه", a: "cq", g: "auto" }]];
  if (on) rows.push([{ t: "✅ امروز بسه", a: "cn" }, { t: "😴 دو ساعت دیگه", a: "cz", g: "2" }]);
  rows.push([{ t: "🏠 منو", a: "h" }]);
  if (g.row) coachTouch(env, ctx, uid, "tired");
  return sendMessage(env, chatId, text, { reply_markup: await kb(env, uid, rows) });
}

async function coachStopFromText(env, ctx, chatId, uid) {
  const g = coachAllowed(env, uid) ? await coachGet(env, uid) : { row: null };
  if (!g.row || !g.row.enabled || g.row.stopped) return sendMessage(env, chatId, "🔕 مربی برایت پیامی نمی‌فرستد. هر وقت خواستی /coach را بزن.");
  const row = await coachSave(env, uid, { stopped: true });
  return sendMessage(env, chatId, row ? "🔕 خاموش شد؛ دیگر پیام خودکاری از مربی نمی‌گیری." : COACH_SOON, row ? { reply_markup: await kb(env, uid, [[{ t: "🔔 دوباره روشن کن", a: "cu" }]]) } : {});
}

// ---------------------------------------------------------------------------- owner: /coachadmin
async function coachAdminCommand(env, chatId, uid, text) {
  if (!isAdminUser(env, uid)) return sendMessage(env, chatId, "⛔️ این دستور فقط برای مدیران است.");
  const m = String(text || "").replace(/^\/coachadmin(?:@\w+)?\s*/i, "").trim();
  const blk = m.match(/^(block|unblock)\s+(\d{1,20})$/i);
  if (blk) {
    const x = await coachRpc(env, "coach_admin_block", { tg_id: blk[2], blocked: blk[1].toLowerCase() === "block" });
    if (x.missing) return sendMessage(env, chatId, "🧭 جدول‌های مربی هنوز نصب نشده‌اند؛ فایل RUN_THIS_COACH_IN_SUPABASE.sql را در Supabase اجرا کنید.");
    if (!x.ok || !x.r?.ok) return sendMessage(env, chatId, "انجام نشد؛ دوباره امتحان کن.");
    return sendMessage(env, chatId, `${x.r.blocked ? "🔕 پیام‌های مربی برای" : "🔔 مربی دوباره مجاز شد برای"} ${blk[2]}`);
  }
  const days = coachInt((m.match(/^stats\s+(\d{1,2})$/i) || [])[1], 1, 60, 7);
  const x = await coachRpc(env, "coach_admin_stats", { days });
  if (x.missing) return sendMessage(env, chatId, "🧭 جدول‌های مربی هنوز نصب نشده‌اند؛ فایل RUN_THIS_COACH_IN_SUPABASE.sql را در Supabase اجرا کنید.");
  if (!x.ok || !x.r) return sendMessage(env, chatId, "آمار در دسترس نیست؛ دوباره امتحان کن.");
  const s = x.r;
  const by = s.by_key || {};
  const sends = Object.entries(by).filter(([k]) => k.startsWith("send:")).map(([k, n]) => `${k.slice(5)} ${fa(n)}`).join(" · ") || "—";
  const today = s.today || {};
  return sendMessage(
    env,
    chatId,
    `🧭 مربی کاسپیر · آمار ${fa(days)} روز\n\n` +
      `حالت: ${coachMode(env) === "on" ? "روشن" : coachMode(env) === "admins" ? "فقط مدیران" : "خاموش"}\n` +
      `پروفایل‌ها: ${fa(s.profiles | 0)} · تنظیم‌شده: ${fa(s.onboarded | 0)}\n` +
      `فعال: ${fa(s.opted_in | 0)} · مکث: ${fa(s.paused | 0)} · خاموش: ${fa(s.stopped | 0)} · مسدود: ${fa(s.blocked | 0)}\n` +
      `در عقب‌نشینی (بی‌پاسخ): ${fa(s.backing_off | 0)}\n` +
      `کل پیام‌ها: ${fa(s.sends_total | 0)}\n\n` +
      `پیام‌ها: ${sends}\n` +
      `واکنش‌ها: ${fa(by.tap | 0)} · بی‌پاسخ: ${fa(by.ignored | 0)} · ورود: ${fa(by.optin | 0)} · خروج: ${fa(by.optout | 0)}\n` +
      `بازگشایی هوشمند: ${fa(by.ai | 0)} (موفق ${fa(by.ai_ok | 0)})\n` +
      `امروز: ${Object.entries(today).filter(([k]) => k.startsWith("send:")).reduce((a, [, n]) => a + (n | 0), 0).toLocaleString("fa-IR")} پیام\n\n` +
      "دستورها: /coachadmin stats 30 · /coachadmin block <id> · /coachadmin unblock <id>"
  );
}
