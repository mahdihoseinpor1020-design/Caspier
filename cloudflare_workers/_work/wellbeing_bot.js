// ============================================================================
// «نبض روحی، آرامش و گزارش» in the bot (the shared engines are wellbeing_core.js and planner_plus.js, the platform's very same files)
//   /mood      two taps: how I feel + my energy → today's plan follows it (only the two numbers are stored)
//   /calm      breathing, the night-before / morning / in-the-exam routines, the 10-minute worry time
//   /goal      /goal 5000 [GPA]  → the percent and the accuracy needed for that rank (ranges from public tables)
//   /report    the weekly report;  /calendar  the week as a calendar file
// The student is ALWAYS the caller's own account (platformUser of the verified Telegram id). Nothing here sends anything to anyone else.
// ============================================================================

const WBB_ACTIONS = new Set(["wm", "we", "wb", "wx", "wr", "wi", "wg", "wc", "wt", "ws", "wk", "wh"]);
const WBB_MSG = {
  menu: "🌿 آرامش و حال خوب\n\nیه چیزی رو انتخاب کن. هیچ‌کدوم تشخیص پزشکی نیست؛ فقط ابزار کمکی برای درس‌خوندن بدون فشار.",
  mood: "الان حالت چطوره؟",
  energy: "و انرژیت؟",
  busy: "الان ذخیره نشد؛ چند لحظه بعد دوباره امتحان کن.",
  goal_help: "هدفت رو این‌طوری بگو:\n/goal 5000\nیا همراه با معدل نهایی: /goal 5000 18.5\n(عدد = رتبهٔ کشوری که می‌خوای)",
  goal_bad: "رتبه باید عددی بین ۱ تا ۶۰٬۰۰۰ باشه و معدل (اگه دادی) بین ۱۰ تا ۲۰. مثل: /goal 5000 18.5",
  no_goal: "هنوز هدفی نذاشتی. بگو: /goal 5000",
};
const wbbDigits = (s) => String(s || "").replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/٫/g, ".");

async function wbbMenu(env, chatId, messageId, uid) {
  return showView(env, chatId, messageId, WBB_MSG.menu, await kb(env, uid, [
    [{ t: "😊 نبض امروز", a: "wm", g: "" }, { t: "🫧 تنفس ۶۰ ثانیه", a: "wb", g: "box" }],
    [{ t: "🌙 شب قبل کنکور", a: "wx", g: "night" }, { t: "☀️ صبح کنکور", a: "wx", g: "morning" }],
    [{ t: "📝 سر جلسه", a: "wx", g: "during" }, { t: "🗒 وقت نگرانی", a: "wx", g: "worry" }],
    [{ t: "🧠 فکر مزاحم", a: "wt" }, { t: "⏱ شروع ۵ دقیقه‌ای", a: "ws" }],
    [{ t: "🔁 عقب افتادم", a: "wk" }, { t: "📚 چطور بخونم؟", a: "wh" }],
    [{ t: "📊 گزارش هفته", a: "wr" }, { t: "📅 فایل تقویم", a: "wi" }],
    [{ t: "🎯 هدف رتبه", a: "wg" }, { t: "🏠 منو", a: "h" }],
  ]));
}

async function wbbMoodAsk(env, chatId, messageId, uid) {
  const row = (Object.keys(WB_MOOD)).map((k) => ({ t: WB_MOOD[k].e, a: "wm", g: k }));
  return showView(env, chatId, messageId, WBB_MSG.mood + "\n۱ = خیلی بد … ۵ = عالی", await kb(env, uid, [row]));
}

async function wbbEnergyAsk(env, chatId, messageId, uid, mood) {
  const row = [1, 2, 3, 4, 5].map((k) => ({ t: `${wbFa(k)}`, a: "we", g: String(k) }));
  return showView(env, chatId, messageId, `${WB_MOOD[mood].e} ${WB_MOOD[mood].fa}.\n${WBB_MSG.energy}\n۱ = بی‌جون … ۵ = پرانرژی`, await kb(env, uid, [row]));
}

// both taps done → one optimistic write of the pulse (re-read once on a version conflict), then what it means for today
async function wbbSavePulse(env, chatId, messageId, uid, mood, energy) {
  const pu = await platformUser(env, uid);
  if (!pu.ok) return sendMessage(env, chatId, pu.reason === "not_installed" ? PRO_MSG.bank_off : PRO_MSG.platform_off);
  for (let i = 0; i < 2; i++) {
    let cur;
    try {
      cur = await plannerBotLoad(env, uid, pu.user_id);
    } catch (e) {
      return sendMessage(env, chatId, rpcMissing(e) ? PRO_MSG.bank_off : WBB_MSG.busy);
    }
    const r = kpPatch(cur.raw, { pulse: { m: mood, e: energy } }, Date.now());
    if (r.error) return sendMessage(env, chatId, WBB_MSG.busy);
    const sv = await plannerBotSave(env, uid, pu.user_id, cur, r.settings);
    if (sv.conflict) continue;
    if (!sv.persisted && !sv.coachSynced) return sendMessage(env, chatId, WBB_MSG.busy);
    const v = kpBuild({ ...cur.inputs, settings: r.settings, now: Date.now() });
    const w = v.wellbeing;
    const head = `✅ ثبت شد: ${WB_MOOD[mood].e} حال «${WB_MOOD[mood].fa}» • انرژی «${WB_ENERGY[energy]}»`;
    const adv = w && w.advice && w.advice.length ? "\n\n" + w.advice.map((x) => "• " + x).join("\n") : "";
    const rows = [[{ t: "🫧 تنفس ۶۰ ثانیه", a: "wb", g: "box" }, { t: "📅 امروز", a: "wc", g: "today" }]];
    if (w && w.micro) rows.unshift([{ t: "✅ باشه، برنامهٔ ۱۰ دقیقه‌ای", a: "wc", g: "today" }]);
    return showView(env, chatId, messageId, head + adv, await kb(env, uid, rows));
  }
  return sendMessage(env, chatId, WBB_MSG.busy);
}

async function wbbBreathe(env, chatId, messageId, uid, key) {
  const rows = [Object.keys(WB_BREATH).map((k) => ({ t: WB_BREATH[k].fa, a: "wb", g: k })), [{ t: "🌿 آرامش", a: "wc", g: "menu" }]];
  return showView(env, chatId, messageId, wbBreathText(WB_BREATH[key] ? key : "box", 60), await kb(env, uid, rows));
}

async function wbbExam(env, chatId, messageId, uid, kind) {
  const text = kind === "worry" ? wbWorryText() : wbExamText(kind);
  return showView(env, chatId, messageId, text, await kb(env, uid, [[{ t: "🫧 تنفس", a: "wb", g: kind === "morning" || kind === "during" ? "sigh" : "p478" }, { t: "🌿 آرامش", a: "wc", g: "menu" }]]));
}

// the weekly report (text) from the student's own data
async function wbbReport(env, chatId, messageId, uid) {
  const pu = await platformUser(env, uid);
  if (!pu.ok) return sendMessage(env, chatId, pu.reason === "not_installed" ? PRO_MSG.bank_off : PRO_MSG.platform_off);
  let cur;
  try {
    cur = await plannerBotLoad(env, uid, pu.user_id);
  } catch (e) {
    return sendMessage(env, chatId, rpcMissing(e) ? PRO_MSG.bank_off : WBB_MSG.busy);
  }
  const now = Date.now(), v = kpBuild({ ...cur.inputs, settings: cur.raw, now });
  const r = kqReport({ S: cur.inputs.S, view: v, assess: v.wellbeing, now });
  const sig = wbSignals(cur.inputs.S, now);
  const weak = (v.priorities || []).slice(0, 3).map((x) => x.title);
  const extraParts = [];
  if (v.balance && v.balance.length) extraParts.push("⚖️ " + v.balance[0].text);
  if (typeof wbCalibrateConfidence === "function") { const cal = wbCalibrateConfidence(cur.inputs.S); if (cal.ready && cal.note) extraParts.push("🎯 " + cal.note); }
  if (weak.length && typeof acaDiagnosePrerequisites === "function") { const pre = acaDiagnosePrerequisites(cur.inputs.S, weak[0]); if (pre.recommendation) extraParts.push("🧩 " + pre.recommendation); }
  const extra = extraParts.length ? "\n\n" + extraParts.join("\n") : "";
  return showView(env, chatId, messageId, r.text + extra, await kb(env, uid, [[{ t: "📋 کارت برای والد/مشاور", a: "wc", g: "share" }, { t: "🌿 آرامش", a: "wc", g: "menu" }]]), {});
}

// the week as a calendar file (.ics)
async function wbbCalendar(env, chatId, uid, replyTo) {
  const pu = await platformUser(env, uid);
  if (!pu.ok) return sendMessage(env, chatId, pu.reason === "not_installed" ? PRO_MSG.bank_off : PRO_MSG.platform_off);
  let cur;
  try {
    cur = await plannerBotLoad(env, uid, pu.user_id);
  } catch (e) {
    return sendMessage(env, chatId, rpcMissing(e) ? PRO_MSG.bank_off : WBB_MSG.busy);
  }
  const v = kpBuild({ ...cur.inputs, settings: cur.raw, now: Date.now() });
  if (!v.settings.on) return sendMessage(env, chatId, PLANNER_BOT_MSG.off, { reply_markup: await plannerBotRows(env, uid, false) });
  const startHour = Number.isInteger(v.settings.reminderHour) ? v.settings.reminderHour : (Number.isInteger(cur.inputs.fallbackHour) ? cur.inputs.fallbackHour : 17);
  const ics = kqIcs(v, { startHour });
  const sent = await vrUpload(env, "sendDocument", chatId, "document", new Blob([ics], { type: "text/calendar" }), "caspier-plan.ics", `📅 برنامهٔ این هفته. روی فایل بزن و «افزودن به تقویم» رو انتخاب کن. (ساعت شروع پیش‌فرض ${wbFa(startHour)}:۰۰ است؛ تو تقویم می‌تونی جابه‌جاش کنی.)`, null, replyTo);
  if (!sent) return sendMessage(env, chatId, WBB_MSG.busy);
  return null;
}

// /goal 5000 [18.5] — no number: show the current goal
async function wbbGoal(env, chatId, uid, args) {
  const pu = await platformUser(env, uid);
  if (!pu.ok) return sendMessage(env, chatId, pu.reason === "not_installed" ? PRO_MSG.bank_off : PRO_MSG.platform_off);
  const nums = wbbDigits(args).match(/\d+(?:\.\d+)?/g) || [];
  for (let i = 0; i < 2; i++) {
    let cur;
    try {
      cur = await plannerBotLoad(env, uid, pu.user_id);
    } catch (e) {
      return sendMessage(env, chatId, rpcMissing(e) ? PRO_MSG.bank_off : WBB_MSG.busy);
    }
    let settings = cur.raw;
    if (nums.length) {
      const goal = { rank: Number(nums[0]), gpa: nums[1] !== undefined ? Number(nums[1]) : null };
      const r = kpPatch(cur.raw, { goal }, Date.now());
      if (r.error) return sendMessage(env, chatId, WBB_MSG.goal_bad);
      const sv = await plannerBotSave(env, uid, pu.user_id, cur, r.settings);
      if (sv.conflict) continue;
      if (!sv.persisted && !sv.coachSynced) return sendMessage(env, chatId, WBB_MSG.busy);
      settings = r.settings;
    }
    const v = kpBuild({ ...cur.inputs, settings, now: Date.now() });
    if (!v.goal) return sendMessage(env, chatId, nums.length ? WBB_MSG.goal_bad : WBB_MSG.no_goal + "\n\n" + WBB_MSG.goal_help);
    const body = v.goal.ok ? v.goal.text : v.goal.note;
    return sendMessage(env, chatId, body + (v.goal.ok && v.goal.notes.length ? "\n\n" + v.goal.notes.slice(2).join("\n") : ""), { reply_markup: await kb(env, uid, [[{ t: "🗓 برنامه‌ام", a: "tp" }, { t: "🌿 آرامش", a: "wc", g: "menu" }]]) });
  }
  return sendMessage(env, chatId, WBB_MSG.busy);
}

/* «عقب افتادم»: the two top priorities of the student's own plan, or a generic recovery day if the plan is not reachable */
async function wbbComeback(env, chatId, uid) {
  let top = [];
  try {
    const pu = await platformUser(env, uid);
    if (pu.ok) {
      const cur = await plannerBotLoad(env, uid, pu.user_id);
      top = kpBuild({ ...cur.inputs, settings: cur.raw, now: Date.now() }).priorities || [];
    }
  } catch (e) {
    console.log(JSON.stringify({ evt: "comeback_plan_unavailable" }));
  }
  return sendMessage(env, chatId, csComebackText(top));
}

/* the thought check: the crisis lines come first, always, even for a user without Pro access; the text is never stored */
async function wbbThought(env, chatId, text) {
  if (tcCrisis(text).level === "high") {
    lrpc(env, "tutor_flag_add", {}).catch(() => null);
    console.log(JSON.stringify({ evt: "tutor_crisis", kind: "thought_tool" }));
    return sendMessage(env, chatId, TC_CRISIS_REPLY);
  }
  return sendMessage(env, chatId, csThoughtText(text));
}

async function wbbCommand(env, ctx, message, name, args) {
  const chatId = message.chat.id, uid = String(message.from.id);
  if (name === "thought" && tcCrisis(args).level === "high") return wbbThought(env, chatId, args);
  const a = await proAccess(env, uid);
  if (!a.ok) return sendMessage(env, chatId, PRO_NO_ACCESS);
  if (name === "thought") return wbbThought(env, chatId, args);
  if (name === "focus") return sendMessage(env, chatId, csFocusText(args));
  if (name === "comeback") return wbbComeback(env, chatId, uid);
  if (name === "howto") return sendMessage(env, chatId, csHowToText(args));
  if (name === "mood") return wbbMoodAsk(env, chatId, null, uid);
  if (name === "goal") return wbbGoal(env, chatId, uid, args);
  if (name === "report") return wbbReport(env, chatId, null, uid);
  if (name === "calendar") return wbbCalendar(env, chatId, uid, message.message_id);
  if (name === "breathe") return wbbBreathe(env, chatId, null, uid, "box");
  return wbbMenu(env, chatId, null, uid);
}

async function wbbCallback(env, ctx, cb, p, chatId, mid, uid) {
  const store = ustore(env, uid);
  if (p.action === "wm") {
    await answerCallback(env, cb.id);
    const m = Number(p.arg);
    if (!(m >= 1 && m <= 5)) return wbbMoodAsk(env, chatId, mid, uid);
    await store.put("wmood", { m, at: Date.now() }).catch(() => {});
    return wbbEnergyAsk(env, chatId, mid, uid, m);
  }
  if (p.action === "we") {
    const e = Number(p.arg), pend = await store.get("wmood").catch(() => null);
    if (!(e >= 1 && e <= 5) || !pend || !(pend.m >= 1 && pend.m <= 5) || Date.now() - (pend.at || 0) > 15 * 60000) {
      await answerCallback(env, cb.id, "دوباره از اول بزن: /mood", true);
      return null;
    }
    await answerCallback(env, cb.id);
    await store.del("wmood").catch(() => {});
    return wbbSavePulse(env, chatId, mid, uid, pend.m, e);
  }
  await answerCallback(env, cb.id);
  if (p.action === "wt") return sendMessage(env, chatId, CS_HELP_THOUGHT);
  if (p.action === "ws") return sendMessage(env, chatId, csFocusText(""));
  if (p.action === "wk") return wbbComeback(env, chatId, uid);
  if (p.action === "wh") return sendMessage(env, chatId, csHowToText(""));
  if (p.action === "wb") return wbbBreathe(env, chatId, mid, uid, p.arg);
  if (p.action === "wx") return wbbExam(env, chatId, mid, uid, p.arg);
  if (p.action === "wr") return wbbReport(env, chatId, mid, uid);
  if (p.action === "wi") return wbbCalendar(env, chatId, uid, null);
  if (p.action === "wg") return wbbGoal(env, chatId, uid, "");
  if (p.action === "wc") {
    if (p.arg === "today") return plannerBotShow(env, chatId, uid, "today");
    if (p.arg === "share") {
      const pu = await platformUser(env, uid);
      if (!pu.ok) return sendMessage(env, chatId, PRO_MSG.platform_off);
      let cur;
      try {
        cur = await plannerBotLoad(env, uid, pu.user_id);
      } catch (e) {
        return sendMessage(env, chatId, WBB_MSG.busy);
      }
      const now = Date.now(), v = kpBuild({ ...cur.inputs, settings: cur.raw, now }), sig = wbSignals(cur.inputs.S, now);
      return sendMessage(env, chatId, wbShareCard({ name: cur.inputs.S.name, assess: v.wellbeing, signals: sig, accuracy: sig.accLast7, weak: (v.priorities || []).slice(0, 3).map((x) => x.title), includeMood: false }) + "\n\n(این کارت فقط برای توئه؛ هر وقت خواستی خودت برای والد یا مشاور مدرسه بفرست.)");
    }
    return wbbMenu(env, chatId, mid, uid);
  }
  return null;
}
