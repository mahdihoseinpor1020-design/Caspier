// ============================================================================
// Caspier Bot · «پروندهٔ من» — grade/stream onboarding in the bot and the nightly learning job
// ----------------------------------------------------------------------------
//  • Uses the SHARED learner model (platform/caspier-server/worker/parts/58-learner-model.mjs, lm*), appended to this bundle by
//    build.py, so the bot and the platform read and write exactly the same profile.
//  • Onboarding: an admitted student who has not chosen yet gets two tiny steps on /start or /menu (پایه → رشته, then the goal with
//    a skip). «بعداً» is respected: asked again after 3 days, never blocking the menu. Editable later from the menu (🗂 پایه و رشته).
//  • Storage: student_profile (RUN_THIS_PROFILE_IN_SUPABASE.sql) + a mirror in learn_state.data.personal (practice, exams and the
//    platform read the scope from the state they already load). Before the SQL is run only the mirror is written.
//  • Nightly learning (off-peak, Tehran 02:00–05:00 = 22:30–01:30 UTC): on the EXISTING every-minute trigger (no new cron), every
//    PERSONAL_NIGHT_EVERY minutes (default 2) one small batch: claim (lease) → deterministic algorithms → commit. A dead tick's
//    students are claimed again when the lease runs out (resumable); a student studying at 3 a.m. keeps their newer state.
//    Unchanged students are skipped (no recompute, no AI). Optional AI memory consolidation (two short sentences): active students
//    only, at most weekly, ONE batched call per tick for all of them, only while the shared AI quota guard is far from its limit,
//    capped per night. Each tick stays under ~8 subrequests (Workers Free: 50).
//  • PERSONAL_NIGHT: unset = on, "0" = off. Without the SQL the job is a silent no-op (one call, then skipped for 5 minutes).
// ============================================================================

const PERSONAL_ACTIONS = new Set(["ob", "og", "os", "ot", "oz"]);
const PERSONAL_SKIP_MINUTES = new Set([7, 22, 37, 52]); // the infrastructure watchdog's minutes stay light
let personalMissingUntil = 0;

const personalInt = (v, d, lo, hi) => {
  const x = parseInt(v, 10);
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
};
function personalCfg(env) {
  return {
    on: String(env?.PERSONAL_NIGHT ?? "1") !== "0",
    every: personalInt(env?.PERSONAL_NIGHT_EVERY, 2, 1, 30), // minutes between two ticks inside the window
    batch: personalInt(env?.PERSONAL_NIGHT_BATCH, 4, 1, 12), // students per tick (CPU: 10 ms on the free plan)
    start: personalInt(env?.PERSONAL_NIGHT_START, 2, 0, 23), // Tehran hour
    end: personalInt(env?.PERSONAL_NIGHT_END, 5, 0, 23),
    aiOn: String(env?.PERSONAL_AI ?? "1") !== "0",
    aiNightly: personalInt(env?.PERSONAL_AI_NIGHTLY, 40, 0, 2000), // AI consolidations per night, all students together
    aiMaxRatio: personalInt(env?.PERSONAL_AI_MAX_PCT, 60, 0, 100) / 100, // skip AI when today's AI use is above this share of the daily limit
    activeDays: personalInt(env?.PERSONAL_ACTIVE_DAYS, 30, 1, 90),
  };
}
async function personalRpc(env, fn, p) {
  if (personalMissingUntil > Date.now()) return { missing: true };
  try {
    return { ok: true, r: await lrpc(env, fn, p) };
  } catch (e) {
    if (rpcMissing(e)) {
      personalMissingUntil = Date.now() + 5 * 60e3;
      return { missing: true };
    }
    return { error: true };
  }
}

// ---------------------------------------------------------------------------- profile read / write (bot side)
async function personalRead(env, puid) {
  const { version, S } = await learnLoad(env, puid);
  const g = await personalRpc(env, "student_profile_get", { user_id: puid });
  if (!g.ok || !g.r) {
    const per = S.personal || {};
    return { sql: false, version: 0, profile: lmProfile(per), model: null, memory: (Array.isArray(per.memo) ? per.memo : []).map(lmMemItem).filter(Boolean), S, sVersion: version };
  }
  let profile = lmProfile(g.r.profile);
  if (!lmOnboarded(profile) && S.personal && lmOnboarded(lmProfile(S.personal))) profile = lmProfile(S.personal);
  return { sql: true, version: g.r.version | 0, profile, model: g.r.model && g.r.model.v ? g.r.model : null, memory: (Array.isArray(g.r.memory) ? g.r.memory : []).map(lmMemItem).filter(Boolean), S, sVersion: version };
}
function personalMirror(S, p) {
  const keepMemo = S.personal && Array.isArray(S.personal.memo) ? S.personal.memo : [];
  S.personal = {
    grade: p.grade, stream: p.stream, target: p.target, examDateISO: p.examDateISO, examDateAuto: p.examDateAuto,
    prefs: { style: p.prefs.style, pace: p.prefs.pace }, onboardedAt: p.onboardedAt, skippedAt: p.skippedAt, nudgedAt: p.nudgedAt, memo: keepMemo,
  };
  const label = lmSubjectLabel(p);
  if (label) S.subject = label;
  if (p.examDateISO) S.examDateISO = p.examDateISO;
}
async function personalWrite(env, puid, change) {
  for (let i = 0; i < 4; i++) {
    const cur = await personalRead(env, puid);
    const next = change(cur.profile);
    if (cur.sql) {
      const w = await personalRpc(env, "student_profile_put", { user_id: puid, profile: next, expected_version: cur.version });
      if (w.ok && w.r && w.r.ok === false && w.r.reason === "conflict") continue;
    }
    const S = cur.S;
    personalMirror(S, next);
    const r = await lrpc(env, "learn_state_put", { user_id: puid, state: S, expected_version: cur.sVersion });
    if (r && r.ok) return next;
  }
  return null;
}
// the compact summary the assistant reads (one round trip, never throws)
async function personalSummary(env, puid, S) {
  try {
    const g = await personalRpc(env, "student_profile_get", { user_id: puid });
    if (g.ok && g.r) {
      let p = lmProfile(g.r.profile);
      if (!lmOnboarded(p) && S?.personal) p = lmProfile(S.personal);
      return lmPromptSummary(p, g.r.model && g.r.model.v ? g.r.model : null, g.r.memory);
    }
  } catch {}
  return S?.personal ? lmPromptSummary(lmProfile(S.personal), null, S.personal.memo) : "";
}
// the student's scope inside the bot's practice / exam pickers
function personalTopics(S, subjects) {
  const p = lmProfile(S?.personal);
  if (!p.stream) return learnTopicsOf(subjects || learnSubjectScope(S?.subject));
  return lmScopeTopics(learnTopicsOf(subjects || lmScopeSubjects(p)), p);
}
function personalSubjectKeys(S) {
  const p = lmProfile(S?.personal);
  return p.stream ? lmScopeSubjects(p) : SUBJECT_KEYS.slice();
}

// ---------------------------------------------------------------------------- onboarding in the bot
const PERSONAL_GRADE_BTNS = [
  [{ t: "دهم", g: "10" }, { t: "یازدهم", g: "11" }],
  [{ t: "دوازدهم", g: "12" }, { t: "فارغ‌التحصیل", g: "13" }],
];
async function personalOnboardStart(env, chatId, messageId, uid, lead = "") {
  return showView(
    env,
    chatId,
    messageId,
    `${lead}🗂 بیا کاسپیر رو مخصوص خودت کنیم!\n\nپایه‌ت چنده؟ (بعداً هم از منو عوضش می‌کنی)`,
    await kb(env, uid, [
      ...PERSONAL_GRADE_BTNS.map((row) => row.map((b) => ({ t: b.t, a: "og", g: b.g }))),
      [{ t: "⏭ بعداً", a: "oz" }],
    ])
  );
}
async function personalOnboardGrade(env, chatId, messageId, uid, g) {
  const grade = lmGrade(g);
  if (!grade) return personalOnboardStart(env, chatId, messageId, uid);
  return showView(
    env,
    chatId,
    messageId,
    `✅ پایهٔ ${LM_GRADES[grade]}\n\nرشته‌ت چیه؟`,
    await kb(env, uid, [
      [{ t: "🧬 تجربی", a: "os", g: `${grade}~tajrobi` }, { t: "📐 ریاضی", a: "os", g: `${grade}~riazi` }],
      [{ t: "📚 انسانی", a: "os", g: `${grade}~ensani` }],
      [{ t: "↩️ برگرد", a: "ob" }, { t: "⏭ بعداً", a: "oz" }],
    ])
  );
}
async function personalOnboardStream(env, chatId, messageId, uid, arg) {
  const [g, s] = String(arg || "").split("~");
  const grade = lmGrade(g);
  if (!grade || !LM_STREAMS[s]) return personalOnboardStart(env, chatId, messageId, uid);
  const pu = await platformUser(env, uid);
  if (!pu.ok) return showView(env, chatId, messageId, PRO_MSG.platform_off, await kb(env, uid, [[{ t: "🏠 منوی اصلی", a: "h" }]]));
  const p = await personalWrite(env, pu.user_id, (cur) => lmApplyPatch(cur, { grade, stream: s }));
  if (!p) return showView(env, chatId, messageId, PRO_MSG.busy, await kb(env, uid, [[{ t: "🔁 دوباره", a: "ob" }]]));
  return showView(
    env,
    chatId,
    messageId,
    `✅ ${lmLabel({ ...p, target: null })}\n\nهدف اصلیت چیه؟ (اختیاری)`,
    await kb(env, uid, [
      [{ t: "🎯 کنکور", a: "ot", g: "konkur" }, { t: "📝 امتحان نهایی", a: "ot", g: "final" }],
      [{ t: "🔀 هر دو", a: "ot", g: "both" }],
      [{ t: "⏭ فعلاً نه", a: "h" }],
    ])
  );
}
async function personalOnboardTarget(env, chatId, messageId, uid, t, ctx) {
  if (!LM_TARGETS[t]) return proHome(env, chatId, messageId, uid, "", ctx);
  const pu = await platformUser(env, uid);
  const p = pu.ok ? await personalWrite(env, pu.user_id, (cur) => lmApplyPatch(cur, { target: t })) : null;
  const when = p && p.examDateISO ? new Date(p.examDateISO).toLocaleDateString("fa-IR-u-ca-persian", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Tehran" }) : "";
  const lead = p
    ? `🎉 عالیه! از این به بعد تمرین، آزمون و مربی بر اساس «${lmLabel(p)}» برات تنظیم می‌شه.${when ? `\n📅 تاریخ تقریبی آزمونت: ${when} (توی پلتفرم عوضش می‌کنی)` : ""}\n\n`
    : "";
  return proHome(env, chatId, messageId, uid, "", ctx, lead);
}
async function personalOnboardSkip(env, chatId, messageId, uid, ctx) {
  const pu = await platformUser(env, uid);
  if (pu.ok) await personalWrite(env, pu.user_id, (cur) => ({ ...cur, skippedAt: new Date().toISOString() })).catch(() => null);
  return proHome(env, chatId, messageId, uid, "", ctx, "👌 باشه، هر وقت خواستی از منو «🗂 پایه و رشته» رو بزن.\n\n");
}
// proHome asks this before drawing the menu for an access holder (fresh /start or /menu only)
async function personalShouldAsk(env, uid) {
  try {
    const pu = await platformUser(env, uid);
    if (!pu.ok) return false;
    const { S } = await learnLoad(env, pu.user_id);
    const p = lmProfile(S.personal);
    if (lmOnboarded(p)) return false;
    if (!(S.personal && S.personal.skippedAt)) {
      // chosen on the platform after the SQL was run but before the mirror? one more read settles it
      const g = await personalRpc(env, "student_profile_get", { user_id: pu.user_id });
      if (g.ok && g.r && lmOnboarded(lmProfile(g.r.profile))) return false;
    }
    return lmNeedsOnboarding(p).ask;
  } catch {
    return false;
  }
}
async function personalCallback(env, ctx, cb, p, chatId, mid, uid) {
  await answerCallback(env, cb.id);
  switch (p.action) {
    case "ob":
      return personalOnboardStart(env, chatId, mid, uid);
    case "og":
      return personalOnboardGrade(env, chatId, mid, uid, p.arg);
    case "os":
      return personalOnboardStream(env, chatId, mid, uid, p.arg);
    case "ot":
      return personalOnboardTarget(env, chatId, mid, uid, p.arg, ctx);
    case "oz":
      return personalOnboardSkip(env, chatId, mid, uid, ctx);
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------- the nightly learning job
// Unchanged student (no new attempt since the last model, same profile): nothing is recomputed and no AI is spent — the row is only
// marked learned for tonight. AI: ONE call per tick for all eligible students together (compact one-line facts each).
function personalUnchanged(row) {
  const m = row.model, rows = Array.isArray(row.rows) ? row.rows : [];
  if (!m || !m.v || !m.stats || !m.profileKey) return false;
  const last = rows.length ? new Date(Number(rows[rows.length - 1][0]) * 1000).toISOString() : null;
  return m.stats.lastAt === last && m.stats.attempts === rows.length && m.profileKey === personalProfileKey(row.profile);
}
function personalProfileKey(p) {
  const x = lmProfile(p);
  return [x.grade, x.stream, x.target, x.examDateISO, x.prefs.style, x.prefs.pace].join("|");
}
// one student: model + re-timed reviews. Pure (no I/O).
function personalLearnOne(row, now) {
  if (personalUnchanged(row)) return { item: { user_id: String(row.user_id) }, retuned: 0, unchanged: true };
  const S = learnState(row.state && row.state.data);
  const { model } = lmNightly({ profile: row.profile, S, rows: row.rows, now });
  model.profileKey = personalProfileKey(row.profile);
  const retuned = lmRetune(S.history, model.srs.factor, now);
  const item = { user_id: String(row.user_id), model };
  if (retuned) {
    item.state = S;
    item.expected_version = (row.state && row.state.version) | 0;
  }
  return { item, retuned, model };
}
async function personalAiBatch(env, batch) {
  if (!batch.length) return {};
  const r = await geminiChat(env, {
    system: LM_CONSOLIDATE_SYS,
    history: [],
    message: lmConsolidatePrompt(batch.map((b) => lmConsolidateLine(lmProfile(b.row.profile), b.model))),
    tools: false,
  }).catch(() => ({ ok: false }));
  return r && r.ok ? lmParseConsolidation(r.text, batch.length, brandSafe) : {};
}
async function personalNightTick(env, scheduledTime = Date.now(), opts = {}) {
  const c = personalCfg(env);
  if (!c.on || !env.SUPABASE_URL) return { ok: true, off: true };
  const now = Number(scheduledTime) || Date.now();
  const w = lmNightWindow(now, c.start, c.end);
  if (!w.in) return { ok: true, outside: true };
  if (!opts.force && (w.minute % c.every !== 0 || PERSONAL_SKIP_MINUTES.has(w.minute))) return { ok: true, waiting: true };
  const t0 = Date.now();
  const claim = await personalRpc(env, "student_nightly_claim", { night: w.night, limit: c.batch, lease_sec: 300, active_days: c.activeDays });
  if (claim.missing) return { ok: true, missing: true };
  if (!claim.ok || !claim.r || claim.r.ok === false) return { ok: false, error: "claim" };
  const rows = Array.isArray(claim.r.rows) ? claim.r.rows : [];
  if (!rows.length) return { ok: true, done: true, claimed: 0 };
  const items = [], eligible = [];
  let retuned = 0, unchanged = 0;
  for (const row of rows) {
    try {
      const one = personalLearnOne(row, now);
      items.push(one.item);
      retuned += one.retuned;
      if (one.unchanged) unchanged++;
      else if (lmAiEligible(one.model, row.model, now)) eligible.push({ row, model: one.model, item: one.item });
    } catch (e) {
      console.log(JSON.stringify({ evt: "personal_learn_error", msg: String(e?.message || e).slice(0, 120) }));
      items.push({ user_id: String(row.user_id), error: true });
    }
  }
  // AI only far from the shared daily limit (quota guard) and within the nightly cap; one call for the whole batch
  let aiLeft = 0;
  if (eligible.length && c.aiOn && c.aiNightly > 0) {
    const guard = await infraGuard(env).catch(() => null);
    const ratio = guard && guard.ratio ? guard.ratio.ai : 1;
    if (guard && !guard.degrade.ai && ratio !== null && ratio < c.aiMaxRatio) aiLeft = Math.max(0, c.aiNightly - ((claim.r.run && claim.r.run.ai_used) | 0));
  }
  const batch = eligible.slice(0, aiLeft);
  const notes = await personalAiBatch(env, batch);
  batch.forEach((b, i) => {
    if (notes[i + 1]) {
      b.item.notes = notes[i + 1];
      b.item.ai = true;
    }
  });
  const commit = await personalRpc(env, "student_nightly_commit", {
    night: w.night,
    token: claim.r.token,
    items,
    stats: { duration_ms: Date.now() - t0, ai_skipped: eligible.length - batch.length, retuned },
  });
  const res = { ok: !!commit.ok, claimed: rows.length, done: commit.ok && commit.r ? commit.r.done | 0 : 0, unchanged, ai: items.filter((x) => x.ai).length, aiCalls: batch.length ? 1 : 0, retuned, ms: Date.now() - t0 };
  console.log(JSON.stringify({ evt: "personal_night", ...res }));
  return res;
}

// ---------------------------------------------------------------------------- the practice / exam pickers show only the student's subjects
const PERSONAL_SUBJ_BTN = { biology: "🧬 زیست", chemistry: "⚗️ شیمی", physics: "🧲 فیزیک", math: "📐 ریاضی" };
async function personalScopeState(env, uid) {
  try {
    const pu = await platformUser(env, uid);
    if (!pu.ok) return null;
    return (await learnLoad(env, pu.user_id)).S;
  } catch {
    return null;
  }
}
async function personalSubjectRows(env, uid, action) {
  const S = await personalScopeState(env, uid);
  const keys = S ? personalSubjectKeys(S) : SUBJECT_KEYS.slice();
  const rows = [];
  for (let i = 0; i < keys.length; i += 2) rows.push(keys.slice(i, i + 2).map((k) => ({ t: PERSONAL_SUBJ_BTN[k] || k, a: action, g: k })));
  return rows;
}
async function personalMenuNote(env, uid) {
  const S = await personalScopeState(env, uid);
  const p = lmProfile(S?.personal);
  if (!lmOnboarded(p)) return "";
  if (!lmScopeSubjects(p).length) return "\n\n📚 بانک سؤال درس‌های رشتهٔ انسانی به‌زودی اضافه می‌شه؛ فعلاً می‌تونی از پلتفرم یا دستیار کاسپیر کمک بگیری.";
  return `\n\n🗂 ${lmLabel(p)}`;
}
