// ============================================================================
// Konkur study planner in the bot («برنامه‌ریز کنکور کاسپیر»): the agent's `plan` actions (today, week, make, adjust,
// catch-up, stop). The engine is the shared planner core (planner_core.js, the platform's very same file), so the bot,
// the coach's morning message and the Mini App show one plan. The student is ALWAYS the caller's own account
// (platformUser of the verified Telegram id); no action takes an account id.
// Storage: student_study_plans (RUN_THIS_PLANNER_IN_SUPABASE.sql). Before it is run, the plan still works from the
// coach's copy (profile.kp) or the defaults; a write then lands in the coach's copy only.
// ============================================================================

const PLANNER_BOT_WD = Object.freeze({ sat: 0, sun: 1, mon: 2, tue: 3, wed: 4, thu: 5, fri: 6 });
const PLANNER_BOT_MSG = {
  bad_exam: "تاریخ کنکور باید بین یک هفته تا دو سال دیگر باشد (مثل ۱۴۰۶/۰۴/۱۰).",
  bad_hour: "ساعت یادآوری باید بین ۰ تا ۲۳ باشد.",
  busy: "الان ذخیره نشد؛ چند لحظه بعد دوباره امتحان کن.",
  off: "🗓 برنامهٔ کنکور خاموش است. هر وقت خواستی بگو «برنامهٔ کنکور بساز».",
  stopped: "🔕 برنامهٔ کنکور خاموش شد. مربی دوباره برنامهٔ ساده از نقاط ضعفت می‌فرستد.",
};
const plannerQuiet = (p) => Promise.resolve(p).catch(() => null);

// exam results by subject: mock Konkur (per subject %) + single-subject practice exams — the same rows the platform reads
function plannerBotExamRows(mocks, exams) {
  const out = [];
  for (const m of Array.isArray(mocks) ? mocks : [])
    if (m && m.subjects && typeof m.subjects === "object")
      for (const [k, v] of Object.entries(m.subjects)) if (Number.isFinite(Number(v))) out.push({ subject: k, score_pct: Number(v) });
  for (const e of Array.isArray(exams) ? exams : [])
    if (e && e.submitted_at && LEARN_SUBJECTS[e.subject] && Number.isFinite(Number(e.score_pct))) out.push({ subject: e.subject, score_pct: Number(e.score_pct) });
  return out;
}

async function plannerBotLoad(env, uid, userId) {
  let st = { ok: false, version: 0, data: null };
  try {
    const r = await lrpc(env, "student_plan_get", { user_id: userId });
    st = { ok: true, version: (r && r.version) | 0, data: r && r.data && typeof r.data === "object" ? r.data : {} };
  } catch {}
  const [{ S }, g, mocks, exams, tutor] = await Promise.all([
    learnLoad(env, userId),
    plannerQuiet(coachGet(env, uid)),
    plannerQuiet(lrpc(env, "exam_mock_list", { user_id: userId, limit: 6 })),
    plannerQuiet(lrpc(env, "learn_exam_list", { user_id: userId, limit: 12 })),
    plannerQuiet(lrpc(env, "tutor_profile_get", { user_id: userId })),
  ]);
  const coach = g && g.row ? g.row : null;
  const kp = coach && coach.profile && typeof coach.profile.kp === "object" ? coach.profile.kp : null;
  const saved = !!(st.ok && st.data && Object.keys(st.data).length);
  const raw = saved ? st.data : kp || {};
  const inputs = {
    S,
    topics: typeof personalTopics === "function" ? personalTopics(S) : LEARN_TOPICS,
    exams: plannerBotExamRows(mocks, exams),
    placement: tutor && tutor.data && tutor.data.placement ? tutor.data.placement : null,
    defaultExam: (S && S.personal && S.personal.examDateISO) || env.KONKUR_DATE || "",
    fallbackMins: coach && coach.profile ? coach.profile.mins : null,
    fallbackHour: coach && coach.profile ? coach.profile.evening : null,
  };
  return { st, coach, raw, saved, inputs };
}

async function plannerBotSave(env, uid, userId, cur, next) {
  let persisted = false;
  if (cur.st.ok) {
    const r = await plannerQuiet(lrpc(env, "student_plan_put", { user_id: userId, data: next, expected_version: cur.st.version }));
    persisted = !!(r && r.ok);
    if (r && r.ok === false && r.reason === "conflict") return { conflict: true };
  }
  const prof = cur.coach && cur.coach.profile && typeof cur.coach.profile === "object" ? cur.coach.profile : {};
  const row = await plannerQuiet(coachSave(env, uid, { profile: { ...prof, kp: kpCoachCopy(next) } }));
  return { persisted, coachSynced: !!row };
}

function plannerBotText(v, mode) {
  const head = `🎯 ${kpFa(v.exam.days)} روز تا کنکور (${v.exam.jalali}${v.exam.source === "estimate" ? "، تخمینی" : ""}) · فاز «${v.phase.fa}»`;
  if (mode === "week") {
    const days = v.week.map((d) => `• ${d.weekday}: ${d.off ? "استراحت" : `${kpFa(d.total)} دقیقه${d.q ? ` · ${kpFa(d.q)} تست` : ""}`}`).join("\n");
    const top = v.priorities.slice(0, 3).map((p) => `«${p.title}»`).join("، ");
    return `🗓 برنامهٔ کنکور این هفته\n${head}\n\n${days}${top ? `\n\nاولویت‌ها: ${top}` : ""}\n\n${v.pace.note}${v.notes.length ? `\n\nℹ️ ${v.notes.join("\n")}` : ""}`;
  }
  return `🗓 برنامهٔ کنکور امروز\n${head}\n\n${kpDayText(v.todayPlan, true)}${v.catchup.note ? `\n\n⏩ ${v.catchup.note}` : ""}`;
}

async function plannerBotRows(env, uid, on) {
  return kb(env, uid, on
    ? [[agbBtn("🗓 این هفته", "plan.week"), agbBtn("📅 امروز", "plan.today")], [agbBtn("😕 امروز نشد", "plan.catchup"), agbBtn("⚙️ تغییر برنامه", "plan.adjust")]]
    : [[agbBtn("🗓 ساختن برنامهٔ کنکور", "plan.make")]]);
}

// show today / the week (read only)
async function plannerBotShow(env, chatId, uid, mode) {
  const pu = await platformUser(env, uid);
  if (!pu.ok) return sendMessage(env, chatId, pu.reason === "not_installed" ? PRO_MSG.bank_off : PRO_MSG.platform_off);
  let cur;
  try {
    cur = await plannerBotLoad(env, uid, pu.user_id);
  } catch (e) {
    return sendMessage(env, chatId, rpcMissing(e) ? PRO_MSG.bank_off : PLANNER_BOT_MSG.busy);
  }
  const v = kpBuild({ ...cur.inputs, settings: cur.raw, now: Date.now() });
  if (!v.settings.on) return sendMessage(env, chatId, PLANNER_BOT_MSG.off, { reply_markup: await plannerBotRows(env, uid, false) });
  return sendMessage(env, chatId, plannerBotText(v, mode), { reply_markup: await plannerBotRows(env, uid, true) });
}

// agent params {hours, exam_date, weekday} → a planner patch (only what the student gave)
function plannerBotPatch(p, extra) {
  const patch = { ...(extra || {}) };
  if (p && p.hours) patch.hours = p.hours;
  if (p && p.exam_date) patch.exam = p.exam_date;
  if (p && p.weekday) patch.off = p.weekday === "none" ? [] : [PLANNER_BOT_WD[p.weekday]];
  if (p && p.reminder_hour !== undefined) patch.reminderHour = p.reminder_hour;
  return patch;
}

// make / adjust / catch-up / stop: one optimistic write (re-read once on a version conflict)
async function plannerBotApply(env, chatId, uid, patch, lead) {
  const pu = await platformUser(env, uid);
  if (!pu.ok) return sendMessage(env, chatId, pu.reason === "not_installed" ? PRO_MSG.bank_off : PRO_MSG.platform_off);
  for (let i = 0; i < 2; i++) {
    let cur;
    try {
      cur = await plannerBotLoad(env, uid, pu.user_id);
    } catch (e) {
      return sendMessage(env, chatId, rpcMissing(e) ? PRO_MSG.bank_off : PLANNER_BOT_MSG.busy);
    }
    const r = kpPatch(cur.raw, patch, Date.now());
    if (r.error) return sendMessage(env, chatId, PLANNER_BOT_MSG[r.error] || PLANNER_BOT_MSG.busy);
    const sv = await plannerBotSave(env, uid, pu.user_id, cur, r.settings);
    if (sv.conflict) continue;
    if (!sv.persisted && !sv.coachSynced) return sendMessage(env, chatId, PLANNER_BOT_MSG.busy);
    if (r.settings.on === false) return sendMessage(env, chatId, PLANNER_BOT_MSG.stopped, { reply_markup: await plannerBotRows(env, uid, false) });
    const v = kpBuild({ ...cur.inputs, settings: r.settings, now: Date.now() });
    return sendMessage(env, chatId, `${lead}\n\n${plannerBotText(v, "today")}`, { reply_markup: await plannerBotRows(env, uid, true) });
  }
  return sendMessage(env, chatId, PLANNER_BOT_MSG.busy);
}
