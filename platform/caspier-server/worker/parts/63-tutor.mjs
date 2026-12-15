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
const TUTOR_PHOTO_MIME = /^image\/(jpeg|png|webp)$/;
const TUTOR_PHOTO_MAX_B64 = 1100 * 1024;                                    /* ≈ 800 KB image: the app downsizes to 1280 px first */
const tutorLimits = (env, premium) => ({ photo: premium ? int(env.AI_PHOTO_PREMIUM_DAILY, 25, 0, 500) : int(env.AI_PHOTO_DAILY, 5, 0, 500), lesson: premium ? 30 : 10 });
const tutorObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const tutorProfile = (raw) => tcProfile(raw, Object.keys(LEARN_SUBJECTS));
const tutorPlacementView = (pl) => (pl ? { at: pl.at, overall: pl.overall, subjects: Object.entries(pl.bySubject).map(([k, v]) => ({ key: k, title: LEARN_SUBJECTS[k] || k, score: v && v.score, level: v && v.level, n: (v && v.n) | 0, correct: (v && v.correct) | 0 })) } : null);

function createTutor({ log, limit, aiCore, aiFail, cur, learn, secret, fetchImpl, settings, quotaGuard, prof = null }) {
  /* direct model calls (image / audio / JSON): the same guards as aiCore — identity, injection rule, output scrub, brand-safe */
  async function model(env, db, { system, parts, schema, maxTokens = 1024, quota }) {
    const st = await settings(env, db);
    if (!st.ai || !geminiKey(env)) throw new HttpError(503, 'ai_disabled', { message: AI_MSG.ai_disabled });
    const guard = await quotaGuard(env).catch(() => null);
    if (guard && guard.degrade.ai) throw new HttpError(503, 'ai_busy', { message: INFRA_FA.ai_busy });
    try { await limit(db, quota.key, 86400, quota.max); }
    catch (e) { if (e instanceof HttpError && e.status === 429) throw new HttpError(429, 'rate_limited', { ...e.extra, message: AI_MSG.rate_limited }); throw e; }
    await limit(db, 'ai:all', 86400, cfg(env).aiGlobal);
    const sys = system + '\n\n' + AI_IDENTITY + '\n\n' + AI_GUARD_SYS;
    const body = { systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.4, thinkingConfig: { thinkingBudget: 0 }, ...(schema ? { responseMimeType: 'application/json', responseSchema: schema } : {}) } };
    const t = timeout(25000); let r;
    try { r = await geminiFetch(env, fetchImpl, geminiUrl(env, textModel(env)), { method: 'POST', signal: t.signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey(env) }, body: JSON.stringify(body) }); }
    catch (e) { t.done(); throw aiFail(e && e.name === 'AbortError' ? 'timeout' : 'network'); }
    t.done();
    if (!r.ok) { const er = await geminiError(r); log('tutor_ai_failed', { error: er }); throw aiFail(er); }
    const raw = geminiText(await r.json().catch(() => null));
    if (!raw) throw aiFail('empty');
    const clean = (x) => aiGuardOutput(brandSafe(String(x || '')), sys);
    if (!schema) return { text: cleanText(clean(raw).replace(/\*\*|__/g, '').replace(/^#{1,6}\s*/gm, ''), 1800) };
    let data; try { data = JSON.parse(raw); } catch (e) { throw aiFail('empty'); }
    return { data: JSON.parse(clean(JSON.stringify(data))) };
  }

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
    /* Socratic tutor: pitched at this student's real level, tied to the open knots of their mistake notebook (parts/57-bank-pro.mjs) */
    const ps = prof ? await prof.summary(db, s.user_id, S).catch(() => null) : null;
    if (prof) await prof.learnFromChat(db, s.user_id, msg).catch(() => 0);
    const system = (mode === 'counsel' ? TC_COUNSEL_SYS : TC_SOCRATIC_SYS + (reveal ? TC_REVEAL_SYS : bankTutorFocus(S))) + (g && g.text ? g.text : '');
    const brief = learnBrief(S, []) + (ps && ps.text ? '\n' + ps.text : '');
    let out;
    try { out = await aiCore(env, db, { system, msgs, brief, userId: s.user_id, ih, cacheable: false, premium: !!s.premium_active, noGuests: true }); }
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

  /* ---- photo of a question: own daily quota, cached by image hash (a cache hit spends nothing) ---- */
  async function photo(env, db, s, body) {
    const mime = String(body.mime || ''), b64 = typeof body.image === 'string' ? body.image : '', reveal = body.reveal === true;
    if (!TUTOR_PHOTO_MIME.test(mime) || b64.length < 1000 || b64.length > TUTOR_PHOTO_MAX_B64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new HttpError(400, 'bad_image', { message: 'این عکس قابل خواندن نیست؛ یه عکس واضح‌تر (JPG یا PNG) بفرست.' });
    const key = 'tutor:photo:' + (await sha256Hex(b64)) + (reveal ? ':r' : ':h');
    const hit = await db.rpc('ai_cache_get', { key, ttl_seconds: 30 * 86400 }).catch(() => null);
    if (hit && hit.answer) return { reply: brandSafe(hit.answer), revealed: reveal, cached: true };
    const L = tutorLimits(env, !!s.premium_active);
    const ps = prof ? await prof.summary(db, s.user_id, null).catch(() => null) : null;
    const pSys = TC_PHOTO_SYS + (reveal ? TC_PHOTO_REVEAL : '') + (ps && ps.text ? '\n\nپروندهٔ دانش‌آموز:\n' + ps.text : '');
    const out = await model(env, db, { system: pSys, parts: [{ inlineData: { mimeType: mime, data: b64 } }, { text: reveal ? 'راه‌حل کامل' : 'کمکم کن' }], quota: { key: 'ai:p:' + s.user_id, max: L.photo } });
    if (!out.text) throw aiFail('empty');
    await db.rpc('ai_cache_put', { key, answer: out.text, provider: 'caspier' }).catch(() => null);
    return { reply: out.text, revealed: reveal, cached: false };
  }

  /* ---- lesson summary / flashcards: cached per lesson (first writer wins), own words, cite = book + pages from the map ---- */
  async function lesson(env, db, s, body) {
    const kind = body.kind === 'cards' ? 'cards' : body.kind === 'example' ? 'example' : 'summary';
    /* «ساده‌تر» / «عمیق‌تر» and the worked example are NOT cached (the lesson table only knows summary + cards): each tap is one counted AI call */
    const level = kind !== 'example' && (body.level === 'simple' || body.level === 'deep') ? body.level : null;
    const cacheable = kind !== 'example' && !level;
    let key, title, cite = null;
    const lk = typeof body.lessonKey === 'string' && /^k\d{6}-\d{1,2}-\d{1,2}$/.test(body.lessonKey) ? body.lessonKey : null;
    if (lk) {
      const t = cur && (await cur.ready(db)) ? await cur.target(db, { lesson_key: lk }).catch(() => null) : null;
      if (!t) throw new HttpError(404, 'lesson_not_found', { message: CUR_MSG.not_found });
      key = lk; title = (t.lesson && t.lesson.title) || t.chapter_title || t.topic_title; cite = curTargetCite(t);
    } else {
      const t = LEARN_TOPIC_BY_ID.get(String(body.topicId || ''));
      if (!t) throw new HttpError(400, 'bad_request');
      key = t.id; title = t.title;
      cite = cur && (await cur.ready(db).catch(() => false)) ? await cur.citeForTopic(db, t.id).catch(() => null) : null;
    }
    const hit = cacheable ? await db.rpc('tutor_lesson_get', { lesson_key: key, kind }).catch(() => null) : null;
    if (hit && hit.found && hit.body) return { kind, title, cite: hit.cite || cite, body: hit.body, cached: true };
    const ps = prof ? await prof.summary(db, s.user_id, null).catch(() => null) : null;
    const lSys = TC_LESSON_SYS + (ps && ps.text ? '\n\nپروندهٔ دانش‌آموز (فقط لحن و سطح مثال را با این تنظیم کن):\n' + ps.text : '');
    const out = await model(env, db, { system: lSys, parts: [{ text: tcLessonPrompt(kind, title, cite, level) }], schema: TC_LESSON_SCHEMA[kind], maxTokens: 1536,
      quota: { key: 'tutor:lesson:' + s.user_id, max: tutorLimits(env, !!s.premium_active).lesson } });
    const clean = tcLessonClean(kind, out.data);
    if (!clean) throw aiFail('empty');
    if (cacheable) await db.rpc('tutor_lesson_put', { lesson_key: key, kind, body: clean, cite }).catch(() => null);
    return { kind, title, cite, level, body: clean, cached: false };
  }

  /* ---- voice class: a short spoken mini-lesson + an oral question, then the spoken answer graded (voice allowance) ---- */
  async function voiceClass(env, db, s, body) {
    const vq = { key: 'ai:v:' + s.user_id, max: s.premium_active ? cfg(env).voicePremium : cfg(env).voiceUser };
    if (body.step === 'grade') {
      const mime = String(body.mime || ''), b64 = typeof body.audio === 'string' ? body.audio : '', question = cleanText(body.question, 300);
      if (!question || !VOICE_MIME.test(mime) || b64.length < 200 || b64.length > VOICE_MAX_B64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new HttpError(400, 'bad_audio', { message: AI_MSG.bad_audio });
      const out = await model(env, db, { system: TC_ORAL_SYS, parts: [{ text: 'سؤال: ' + question }, { inlineData: { mimeType: mime.split(';')[0], data: b64 } }], schema: TC_ORAL_SCHEMA, quota: vq });
      const d = out.data || {};
      return { transcript: cleanText(d.transcript, 600), verdict: ['correct', 'partial', 'wrong'].includes(d.verdict) ? d.verdict : 'partial', feedback: cleanText(d.feedback, 600) };
    }
    const t = LEARN_TOPIC_BY_ID.get(String(body.topicId || ''));
    if (!t) throw new HttpError(400, 'bad_request');
    const out = await model(env, db, { system: TC_VOICE_LESSON_SYS, parts: [{ text: 'مبحث: «' + t.title + '» (' + (LEARN_SUBJECTS[t.subject] || '') + ')' }], schema: TC_VOICE_LESSON_SCHEMA, quota: vq });
    const lessonText = cleanText(out.data && out.data.lesson, 900), q = cleanText(out.data && out.data.question, 300);
    if (!lessonText || !q) throw aiFail('empty');
    return { topic: t.title, lesson: lessonText, question: q };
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
    if (path === '/api/tutor/photo') return { ok: true, ...(await photo(env, db, s, await readJson(request, TUTOR_PHOTO_MAX_B64 + 2048))) };
    if (path === '/api/tutor/lesson') { await limit(db, 'tutor:lessonq:' + s.user_id, 600, 60); return { ok: true, ...(await lesson(env, db, s, await readJson(request, 1024))) }; }
    if (path === '/api/tutor/voice-class') return { ok: true, ...(await voiceClass(env, db, s, await readJson(request, VOICE_MAX_B64 + 4096))) };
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
  return { route, chat, placement, currentPlan, mistakes, photo, lesson, voiceClass };
}
