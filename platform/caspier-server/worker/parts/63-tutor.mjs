/* AI tutor & study counselor (/api/tutor/*). The pure logic is the shared tutor core (cloudflare_workers/_work/tutor_core.js,
   included above), so the bot and the platform behave the same. Every route: session + live access; mutating ones a CSRF token.
   - chat: Socratic tutor («فقط جواب رو بگو» reveals the worked solution) or study counselor; through aiCore (cache rules, quota guard,
     premium/free daily allowance, global limit, prompt-injection guard, brand-safe answer). A crisis message never reaches the model:
     it gets the fixed reply with the help lines, and only a per-day COUNT is recorded (no user, no text).
   - placement: an adaptive staircase per subject over the real question bank; the state travels in an HMAC-signed token bound to
     the account; answers are graded by the learning core (/api/learn/answer), so they count as real practice.
   - plan: the weekly plan (adjusted every week from what was really done), written to the study coach too (coach_save), so the
     coach's reminders follow it.
   - mistakes: the open mistakes that are due again (Leitner boxes of the learner state), interleaved; plus the student's own notes.
   - admin/flags: crisis replies per day (day + count only), admins only.
   Before RUN_THIS_TUTOR_IN_SUPABASE.sql is run, every route still works: nothing is persisted (persisted:false) and the
   admin count says so. */

const TUTOR_MSG = {
  bank_empty: 'بانک سؤال این درس هنوز آماده نیست؛ کمی بعد دوباره امتحان کن.',
  token: 'این آزمون تعیین سطح منقضی شده؛ از اول شروعش کن.',
  forbidden: 'این بخش فقط برای مدیران است.',
  note_saved: 'توی دفتر اشتباه‌هات ثبت شد ✅',
};
const TUTOR_MODES = ['socratic', 'counsel'];
const tutorObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const tutorProfile = (raw) => tcProfile(raw, Object.keys(LEARN_SUBJECTS));
const tutorPlacementView = (pl) => (pl ? { at: pl.at, overall: pl.overall, subjects: Object.entries(pl.bySubject).map(([k, v]) => ({ key: k, title: LEARN_SUBJECTS[k] || k, score: v && v.score, level: v && v.level, n: (v && v.n) | 0, correct: (v && v.correct) | 0 })) } : null);

function createTutor({ log, limit, aiCore, aiFail, cur, learn, secret }) {
  /* ---- storage (graceful before the SQL is run) ---- */
  async function loadProfile(db, uid) {
    try { const r = await db.rpc('tutor_profile_get', { user_id: uid }); return { ok: true, P: tutorProfile(r && r.data) }; }
    catch (e) { return { ok: false, P: tutorProfile(null) }; }
  }
  async function saveProfile(db, uid, P) {
    try { const r = await db.rpc('tutor_profile_put', { user_id: uid, data: P }); return !!(r && r.ok); } catch (e) { return false; }
  }
  async function learnS(db, uid) { const r = await db.rpc('learn_state_get', { user_id: uid }); return learnState(r && r.data); }
  const scopeOf = (S, P) => (P.subjects.length ? P.subjects : learnSubjectScope(S.subject));

  /* the study coach follows the plan: daily minutes, the weakest subjects first, and this week's blocks */
  async function syncCoach(db, s, P, plan) {
    if (!s.tg_id) return false;
    try {
      const g = await db.rpc('coach_get', { tg_id: String(s.tg_id) });
      const r = await db.rpc('coach_save', { tg_id: String(s.tg_id), profile: tcCoachProfile(g && g.found ? g.profile : {}, P, plan) });
      return !!(r && r.found !== false);
    } catch (e) { return false; }
  }

  /* this week's plan: the stored one while the week lasts; a new week is planned from last week's real activity */
  async function currentPlan(db, s, opt = {}) {
    const [{ ok, P }, S] = await Promise.all([loadProfile(db, s.user_id), learnS(db, s.user_id)]);
    const r = tcCurrentPlan(P, S, learnTopicsOf(scopeOf(S, P)), Date.now(), !!opt.force);
    if (!r.changed) return { P, S, plan: r.plan, persisted: ok, adjust: r.adjust };
    const saved = ok ? await saveProfile(db, s.user_id, P) : false;
    const coach = await syncCoach(db, s, P, r.plan);
    return { P, S, plan: r.plan, persisted: saved, adjust: r.adjust, coach };
  }
  const planView = (r) => ({ plan: r.plan, adjust: r.adjust || null, persisted: !!r.persisted, ...(r.coach !== undefined ? { coachSynced: !!r.coach } : {}),
    settings: { dailyMin: r.P.dailyMin, offDays: r.P.offDays, subjects: r.P.subjects }, placement: tutorPlacementView(r.P.placement) });

  /* ---- chat: Socratic tutor / counselor ---- */
  async function chat(env, db, s, body, ih) {
    const mode = TUTOR_MODES.includes(body.mode) ? body.mode : 'socratic';
    const msg = typeof body.message === 'string' ? deid(cleanText(body.message, 1500)) : '';
    if (!msg) throw new HttpError(400, 'bad_request');
    const crisis = tcCrisis(msg);
    if (crisis.level === 'high') {                                        /* no model, no quota: the help lines, and a count for the admins */
      await db.rpc('tutor_flag_add', {}).catch(() => null);
      log('tutor_crisis', { kind: crisis.kind });
      return { reply: TC_CRISIS_REPLY, crisis: true, lines: [{ name: 'اورژانس اجتماعی', number: '۱۲۳', tel: '123' }, { name: 'صدای مشاور', number: '۱۴۸۰', tel: '1480' }, { name: 'اورژانس', number: '۱۱۵', tel: '115' }], mode, actions: [] };
    }
    await limit(db, 'tutor:chat:' + s.user_id, 600, 40);
    const reveal = mode === 'socratic' && (body.reveal === true || tcJustTell(msg));
    const msgs = [];
    for (const m of (Array.isArray(body.history) ? body.history : []).slice(-8)) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
      const t = deid(cleanText(m.content, m.role === 'user' ? 600 : 900)); if (t) msgs.push({ role: m.role, content: t });
    }
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();
    msgs.push({ role: 'user', content: body.reveal === true && !tcJustTell(msg) ? msg + '\n(فقط جواب رو بگو)' : msg });
    const S = await learnS(db, s.user_id).catch(() => learnState(null));
    let g = null;
    if (mode === 'socratic') { try { g = cur && (await cur.ready(db)) ? await cur.grounding(db, msg) : null; } catch (e) { g = null; } }
    const system = (mode === 'counsel' ? TC_COUNSEL_SYS : TC_SOCRATIC_SYS + (reveal ? TC_REVEAL_SYS : '')) + (g && g.text ? g.text : '');
    let out;
    try { out = await aiCore(env, db, { system, msgs, brief: learnBrief(S, []), userId: s.user_id, ih, cacheable: false, premium: !!s.premium_active, noGuests: true }); }
    catch (e) {
      if (e instanceof HttpError && e.status === 429 && !e.extra.message) throw new HttpError(429, e.code, { ...e.extra, message: AI_MSG.rate_limited });
      throw e;
    }
    const t = cleanText(aiGuardOutput(brandSafe(String(out.text || ''))).replace(/```[\s\S]*?```/g, '').replace(/\*\*|__/g, '').replace(/^#{1,6}\s*/gm, ''), 1800);
    if (!t) throw aiFail('empty');
    const distress = mode === 'socratic' && tcDistress(msg);
    return { reply: t, mode, revealed: reveal, crisis: false, ...(g && g.sources && g.sources.length ? { sources: g.sources.slice(0, 3) } : {}), ...(distress ? { suggest: 'counsel' } : {}),
      actions: mode === 'counsel' ? ['یه برنامه‌ی سبک برای امروز', 'برای استرس امتحان چی‌کار کنم؟'] : reveal ? ['یه سؤال مشابه بده', 'به دفتر اشتباه‌ها اضافه کن'] : ['یه راهنمایی دیگه', 'فقط جواب رو بگو'] };
  }

  /* ---- adaptive placement ---- */
  const placeKey = (env) => secret(env);
  async function placeSign(env, uid, st) {
    const payload = b64u(enc.encode(JSON.stringify(st)));
    return payload + '.' + (await hmacHex(placeKey(env), 'tutor-place|' + uid + '|' + payload)).slice(0, 32);
  }
  async function placeOpen(env, uid, token) {
    const m = /^([A-Za-z0-9_-]{8,3000})\.([0-9a-f]{32})$/.exec(String(token || ''));
    if (!m || !safeEqual(m[2], (await hmacHex(placeKey(env), 'tutor-place|' + uid + '|' + m[1])).slice(0, 32))) return null;
    try {
      const st = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
      if (!tutorObj(st) || !Array.isArray(st.s) || !Array.isArray(st.a) || !(st.e > Date.now())) return null;
      return st;
    } catch (e) { return null; }
  }
  async function placement(env, db, s, body, ctx, ih) {
    await limit(db, 'tutor:place:' + s.user_id, 3600, 80);
    const S = await learnS(db, s.user_id);
    let st;
    if (body.token) {
      st = await placeOpen(env, s.user_id, body.token);
      if (!st) throw new HttpError(400, 'placement_expired', { message: TUTOR_MSG.token });
      if (st.q) {
        if (String(body.questionId || '') !== st.q || learnLetterIndex(body.letter) === null) throw new HttpError(400, 'bad_answer');
        const r = await learn.route({ method: 'POST', path: '/api/learn/answer', url: null, request: null, env, db, s, ctx, ih,
          readJson: async () => ({ questionId: st.q, pickedLetter: body.letter, confidence: 'think' }) });
        st.a.push([st.cs, st.cd, r && r.correct ? 1 : 0]);
        st.q = null;
      }
    } else {
      const want = (Array.isArray(body.subjects) ? body.subjects : []).filter((k) => LEARN_SUBJECTS[k]);
      const subs = want.length ? want : learnSubjectScope(S.subject);
      st = { s: subs.slice(0, 4), a: [], q: null, e: Date.now() + 2 * 3600e3 };
    }
    const asked = () => st.a.map(([si, di, c]) => ({ s: st.s[si], d: TC_DIFFS[di], c: !!c }));
    const counts = (await db.rpc('learn_bank_counts', {}).catch(() => null)) || {};
    for (let guard = 0; guard < 5; guard++) {
      const next = tcPlaceNext(asked(), st.s);
      if (!next) break;
      const topics = learnTopicsOf([next.subject]).filter((t) => (counts[t.id] | 0) > 0);
      const shift = st.a.length % Math.max(1, topics.length);
      const order = topics.slice(shift).concat(topics.slice(0, shift));
      const pick = order.length ? await db.rpc('learn_pick', { user_id: s.user_id, topic_ids: order.map((t) => t.id), difficulty: next.difficulty, concept: null }).catch(() => null) : null;
      if (!pick || !pick.ok || !pick.question) {                          /* no question for this subject: leave it out of this placement */
        const i = st.s.indexOf(next.subject);
        if (st.a.some(([si]) => si === i)) { st.a = st.a.filter(([si]) => si !== i).map(([si, di, c]) => [si > i ? si - 1 : si, di, c]); }
        st.s.splice(i, 1);
        continue;
      }
      st.q = pick.serve_id; st.cs = st.s.indexOf(next.subject); st.cd = TC_DIFFS.indexOf(next.difficulty);
      return { done: false, token: await placeSign(env, s.user_id, st), n: next.n, total: tcPlaceTotal(st.s), subject: LEARN_SUBJECTS[next.subject], difficulty: next.difficulty,
        questionId: pick.serve_id, question: learnPublicQ(pick.question) };
    }
    if (!st.a.length) throw new HttpError(503, 'bank_empty', { message: TUTOR_MSG.bank_empty });
    const result = tcPlaceResult(asked(), st.s);
    const { ok, P } = await loadProfile(db, s.user_id);
    P.placement = { at: new Date().toISOString(), bySubject: result.bySubject, overall: result.overall };
    if (!P.subjects.length) P.subjects = st.s.slice();
    P.plan = null;                                                          /* the next plan uses the new levels */
    const saved = ok ? await saveProfile(db, s.user_id, P) : false;
    return { done: true, persisted: saved, placement: tutorPlacementView(P.placement) };
  }

  /* ---- mistakes ---- */
  async function mistakes(db, s) {
    const S = await learnS(db, s.user_id);
    let notes = [], persisted = true;
    try { const r = await db.rpc('tutor_mistake_list', { user_id: s.user_id, limit: 50 }); notes = Array.isArray(r) ? r : []; } catch (e) { persisted = false; }
    return { queue: tcReviewQueue(S, Date.now(), 20), notes, persisted };
  }

  async function route({ method, path, url, request, env, db, s, ctx, readJson, ih }) {
    if (method === 'GET' && path === '/api/tutor/state') {
      const r = await currentPlan(db, s);
      return { ok: true, ...planView(r), reviewDue: tcReviewQueue(r.S, Date.now(), 40).length, crisisLines: TC_CRISIS_SHORT };
    }
    if (method === 'GET' && path === '/api/tutor/plan') return { ok: true, ...planView(await currentPlan(db, s)) };
    if (method === 'GET' && path === '/api/tutor/mistakes') return { ok: true, ...(await mistakes(db, s)) };
    if (method === 'GET' && path === '/api/tutor/admin/flags') {
      if (!s.tg_id || !isAdminId(env, s.tg_id)) throw new HttpError(403, 'forbidden', { message: TUTOR_MSG.forbidden });
      try { const r = await db.rpc('tutor_flag_counts', { days: int(url && url.searchParams.get('days'), 30, 1, 180) }); return { ok: true, ready: true, days: Array.isArray(r) ? r.map((x) => ({ day: String(x.day), count: x.n | 0 })) : [] }; }
      catch (e) { return { ok: true, ready: false, days: [] }; }
    }
    if (method !== 'POST') return undefined;
    if (path === '/api/tutor/chat') return { ok: true, ...(await chat(env, db, s, await readJson(request, 16 * 1024), ih)) };
    if (path === '/api/tutor/placement') return { ok: true, ...(await placement(env, db, s, await readJson(request, 4096), ctx, ih)) };
    if (path === '/api/tutor/plan') {
      const b = await readJson(request, 1024);
      await limit(db, 'tutor:plan:' + s.user_id, 600, 30);
      const { ok, P } = await loadProfile(db, s.user_id);
      if (b.dailyMin !== undefined) P.dailyMin = tcClampMin(b.dailyMin);
      if (Array.isArray(b.offDays)) P.offDays = b.offDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).slice(0, 6);
      if (Array.isArray(b.subjects)) { const sub = b.subjects.filter((k) => LEARN_SUBJECTS[k]).slice(0, 4); if (sub.length) P.subjects = sub; }
      if (ok) await saveProfile(db, s.user_id, P);
      return { ok: true, ...planView(await currentPlan(db, s, { force: true })) };
    }
    if (path === '/api/tutor/mistakes') {
      const b = await readJson(request, 2048);
      const note = cleanText(b.note, 400), topic = cleanText(b.topic, 80), concept = cleanText(b.concept, 80);
      if (!note) throw new HttpError(400, 'bad_request');
      await limit(db, 'tutor:note:' + s.user_id, 3600, 60);
      try { const r = await db.rpc('tutor_mistake_add', { user_id: s.user_id, topic, concept, note, source: b.source === 'photo' ? 'photo' : 'chat' }); return { ok: true, saved: !!(r && r.ok), id: (r && r.id) || null, message: TUTOR_MSG.note_saved }; }
      catch (e) { return { ok: true, saved: false, persisted: false }; }
    }
    if (path === '/api/tutor/mistakes/resolve') {
      const b = await readJson(request, 512);
      if (!UUID.test(String(b.id || ''))) throw new HttpError(400, 'bad_request');
      try { const r = await db.rpc('tutor_mistake_resolve', { user_id: s.user_id, id: b.id }); return { ok: true, resolved: !!(r && r.ok) }; }
      catch (e) { return { ok: true, resolved: false, persisted: false }; }
    }
    return undefined;
  }
  return { route, chat, placement, currentPlan, mistakes };
}
