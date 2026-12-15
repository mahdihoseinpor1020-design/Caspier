/* Konkur study planner (/api/planner*). The engine is the shared planner core (cloudflare_workers/_work/planner_core.js,
   included above), so the bot, the coach's morning message and the platform show the very same plan.
   Every route: session + live access (worker.src.mjs); writes need the CSRF token. The student is ALWAYS the session's account.
   Inputs are real data only: the learner state (mastery, ability, mistakes, Leitner boxes, daily answers), the student's
   exam results (learn_exams + mock Konkur by subject) and the tutor's placement. Nothing is invented.
   Storage: student_study_plans (RUN_THIS_PLANNER_IN_SUPABASE.sql, optional). Before it is run the plan still works from the
   coach's copy of the settings (profile.kp) or the defaults, and the answer says persisted:false.
   - GET  /api/planner            the whole plan: exam countdown, phases, today, the week, targets, priorities, catch-up, pace
   - POST /api/planner/settings   {exam?, mins?, off?, pomo?, on?, restart?}   save + copy to the study coach (its cron pushes today's plan)
   - POST /api/planner/done       {day, id, undo?}                             tick a block
   - POST /api/planner/missed     {}                                            «today I could not» → today is a missed day, the rest is re-planned
- POST /api/planner/pulse      {m, e}      «نبض روحی»: mood + energy 1..5 → today's minutes follow it; only the two numbers are stored
- POST /api/planner/micro      {on}        today as the 10-minute day (or back to the normal day)
- POST /api/planner/goal       {rank, gpa?} | {clear:true}   the rank goal → the percent / accuracy needed (ranges, public tables)
- GET  /api/planner/toolkit    breathing plans, exam-eve routines, worry time, calm mock mode
- GET  /api/planner/report     the weekly report (text + numbers)
- GET  /api/planner/share      ?mood=1   the card the student may forward to a parent / counselor (nothing is sent automatically)
- GET  /api/planner/ics        ?hour=17  the week as a calendar file */
const PLANNER_MSG = {
  bad_exam: 'تاریخ کنکور باید بین یک هفته تا دو سال دیگر باشد (مثل ۱۴۰۶/۰۴/۱۰).',
  busy: 'الان ذخیره نشد؛ چند لحظه بعد دوباره امتحان کن.',
  bad_pulse: 'حال و انرژی باید عددی بین ۱ تا ۵ باشه.',
  bad_goal: 'رتبه باید عددی بین ۱ تا ۶۰٬۰۰۰ باشه و معدل (اگه دادی) بین ۱۰ تا ۲۰.',
};

function createPlanner({ log, limit, prof = null }) {
  const quiet = (p) => Promise.resolve(p).catch(() => null);
  async function loadStore(db, uid) {
    try {
      const r = await db.rpc('student_plan_get', { user_id: uid });
      return { ok: true, version: (r && r.version) | 0, data: r && r.data && typeof r.data === 'object' ? r.data : {} };
    } catch (e) { return { ok: false, version: 0, data: null }; }
  }
  async function coachRow(db, s) {
    if (!s.tg_id) return null;
    const g = await quiet(db.rpc('coach_get', { tg_id: String(s.tg_id) }));
    return g && g.found ? g : null;
  }
  /* the exam results by subject: mock Konkur (konkurPct per subject, negative marking) + single-subject practice exams */
  function examRows(mocks, exams) {
    const out = [];
    for (const m of Array.isArray(mocks) ? mocks : []) if (m && m.subjects && typeof m.subjects === 'object') for (const [k, v] of Object.entries(m.subjects)) if (Number.isFinite(Number(v))) out.push({ subject: k, score_pct: Number(v) });
    for (const e of Array.isArray(exams) ? exams : []) if (e && e.submitted_at && LEARN_SUBJECTS[e.subject] && Number.isFinite(Number(e.score_pct))) out.push({ subject: e.subject, score_pct: Number(e.score_pct) });
    return out;
  }
  async function build(env, db, s) {
    const statePromise = db.rpc('learn_state_get', { user_id: s.user_id });
    const profilePromise = prof ? statePromise.then((sr) => prof.read(db, s.user_id, learnState(sr && sr.data))) : Promise.resolve(null);
    const [st, sr, coach, mocks, exams, tutor, pf] = await Promise.all([
      loadStore(db, s.user_id), statePromise, coachRow(db, s),
      quiet(db.rpc('exam_mock_list', { user_id: s.user_id, limit: 6 })), quiet(db.rpc('learn_exam_list', { user_id: s.user_id, limit: 12 })),
      quiet(db.rpc('tutor_profile_get', { user_id: s.user_id })),
      profilePromise,
    ]);
    const rawState = learnState(sr && sr.data);
    const kp = coach && coach.profile && typeof coach.profile.kp === 'object' ? coach.profile.kp : null;
    const raw = st.ok && st.data && Object.keys(st.data).length ? st.data : kp || {};
    const placement = tutor && tutor.data && tutor.data.placement ? tutor.data.placement : null;
    const pProf = pf && pf.profile ? pf.profile : lmProfile(rawState.personal);
    const S = { ...rawState, personal: { ...(rawState.personal || {}), ...pProf } };
    const scopedTopics = lmOnboarded(pProf) ? lmScopeTopics(LEARN_TOPICS, pProf) : LEARN_TOPICS;
    const profExam = pProf && pProf.examDateISO ? String(pProf.examDateISO).slice(0, 10) : '';
    const bestHour = pf && pf.model && pf.model.habits && pf.model.habits.bestHour != null ? pf.model.habits.bestHour : null;
    const inputs = { S, topics: scopedTopics.length ? scopedTopics : LEARN_TOPICS, exams: examRows(mocks, exams), placement, defaultExam: profExam || env.KONKUR_DATE || '', fallbackMins: coach && coach.profile ? coach.profile.mins : null, bestHour };
    return { st, coach, raw, inputs, view: kpBuild({ ...inputs, settings: raw, now: Date.now() }), saved: !!(st.ok && st.data && Object.keys(st.data).length) };
  }
  /* save: the planner table (when installed) + the coach's compact copy (so the 15-minute cron pushes today's plan) */
  async function save(db, s, cur, next) {
    let persisted = false;
    if (cur.st.ok) {
      const r = await quiet(db.rpc('student_plan_put', { user_id: s.user_id, data: next, expected_version: cur.st.version }));
      if (r && r.ok === false && r.reason === 'conflict') throw new HttpError(409, 'conflict', { message: PLANNER_MSG.busy });
      persisted = !!(r && r.ok);
    }
    let coachSynced = false;
    if (s.tg_id) {
      const prof = cur.coach && cur.coach.profile && typeof cur.coach.profile === 'object' ? cur.coach.profile : {};
      const r = await quiet(db.rpc('coach_save', { tg_id: String(s.tg_id), profile: { ...prof, kp: kpCoachCopy(next) } }));
      coachSynced = !!(r && r.found !== false);
    }
    return { persisted, coachSynced, coachOn: !!(cur.coach && cur.coach.enabled && !cur.coach.stopped) };
  }
  const out = (b, extra) => ({ ok: true, persisted: b.saved, coachOn: !!(b.coach && b.coach.enabled && !b.coach.stopped), ...b.view, ...(extra || {}) });

  async function route({ method, path, request, env, db, s, readJson }) {
    if (method === 'GET' && path === '/api/planner') {
      await limit(db, 'plan:get:' + s.user_id, 600, 240);
      return out(await build(env, db, s));
    }
    if (method === 'GET' && path === '/api/planner/toolkit') {
      await limit(db, 'plan:get:' + s.user_id, 600, 240);
      return { ok: true, breathing: Object.keys(WB_BREATH).map((k) => wbBreathPlan(k, 60)), exam: { night: WB_EXAM_EVE.night, morning: WB_EXAM_EVE.morning, during: WB_EXAM_EVE.during }, worry: WB_WORRY, calmMock: wbCalmMock(45, 30), helpLine: WB_HELP_LINE };
    }
    if (method === 'GET' && (path === '/api/planner/report' || path === '/api/planner/scorecard' || path === '/api/planner/share' || path === '/api/planner/ics')) {
      await limit(db, 'plan:get:' + s.user_id, 600, 240);
      const b = await build(env, db, s), now = Date.now();
      const asm = b.view.wellbeing || wbAssess({ pulses: b.view.settings.wb, S: b.inputs.S, now, mins: b.view.settings.mins });
      if (path === '/api/planner/report') { const r = kqReport({ S: b.inputs.S, view: b.view, assess: asm, now }); return { ok: true, ...r }; }
      if (path === '/api/planner/scorecard') { return { ok: true, ...kqScorecardReport({ S: b.inputs.S, exams: b.inputs.exams, goal: b.view.goal, view: b.view, now }) }; }
      if (path === '/api/planner/share') {
        const u = new URL(request.url), sig = wbSignals(b.inputs.S, now);
        const weak = (b.view.priorities || []).slice(0, 3).map((x) => x.title);
        return { ok: true, text: wbShareCard({ name: b.inputs.S.name, assess: asm, signals: sig, accuracy: sig.accLast7, weak, includeMood: u.searchParams.get('mood') === '1' }) };
      }
      const u = new URL(request.url), hRaw = u.searchParams.get('hour');
      const hour = hRaw !== null && hRaw !== '' ? Number(hRaw) : NaN;
      const defHour = (b.view.settings && Number.isFinite(b.view.settings.reminderHour)) ? b.view.settings.reminderHour : (Number.isFinite(b.inputs.bestHour) ? b.inputs.bestHour : 17);
      const ics = kqIcs(b.view, { startHour: Number.isFinite(hour) ? hour : defHour });
      return new Response(ics, { status: 200, headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="caspier-plan.ics"', 'cache-control': 'no-store', ...SEC } });
    }
    if (method !== 'POST') return undefined;
    if (!['/api/planner/settings', '/api/planner/done', '/api/planner/missed', '/api/planner/pulse', '/api/planner/micro', '/api/planner/goal'].includes(path)) return undefined;
    await limit(db, 'plan:set:' + s.user_id, 600, 60);
    const body = await readJson(request, 2048).catch(() => ({})) || {};
    const cur = await build(env, db, s);
    let patch;
    if (path === '/api/planner/settings') {
      patch = {};
      if (body.exam !== undefined) patch.exam = typeof body.exam === 'string' ? body.exam.slice(0, 12) : null;
      if (body.mins !== undefined) patch.mins = body.mins;
      if (Array.isArray(body.off)) patch.off = body.off.slice(0, 7);
      if (body.pomo !== undefined) patch.pomo = body.pomo;
      if (body.on !== undefined) patch.on = !!body.on;
      if (body.restart) patch.restart = true;
      if (body.reminderHour !== undefined) patch.reminderHour = body.reminderHour;
    } else if (path === '/api/planner/pulse') {
      patch = { pulse: { m: body.m, e: body.e } };
    } else if (path === '/api/planner/micro') {
      patch = { micro: !!body.on };
    } else if (path === '/api/planner/goal') {
      patch = body.clear ? { goal: null } : { goal: { rank: body.rank, gpa: body.gpa } };
    } else if (path === '/api/planner/done') {
      patch = { done: { day: String(body.day || '').slice(0, 10), id: String(body.id || '').slice(0, 40), undo: !!body.undo } };
    } else patch = { skip: true };
    const r = kpPatch(cur.raw, patch, Date.now());
    if (r.error) throw new HttpError(400, r.error, { message: PLANNER_MSG[r.error] || PLANNER_MSG.busy });
    const sv = await save(db, s, cur, r.settings);
    log('planner_write', { kind: path.slice(13), persisted: sv.persisted, coach: sv.coachSynced });
    const b = { ...cur, saved: sv.persisted || cur.saved, view: kpBuild({ ...cur.inputs, settings: r.settings, now: Date.now() }) };
    return { ...out(b), persisted: sv.persisted, coachSynced: sv.coachSynced };
  }
  return { route, build };
}
