/* «پروندهٔ من» on the platform: onboarding (grade + stream), the student's file, and the memory list they can see / fix / delete.
   Routes (session + live access, mutating ones CSRF — mounted next to /api/learn/* in worker.src.mjs):
     GET  /api/profile                       the file: profile, what Caspier learned, memory, scope; and whether to ask onboarding
     POST /api/profile/onboarding            {grade, stream, target?, examDateISO?} | {skip:true}
     POST /api/profile/update                {grade?, stream?, target?, examDateISO?, prefs?:{style, pace}}   (settings)
     POST /api/profile/memory                {text, kind?}           POST /api/profile/memory/update  {id, text, kind?}
     POST /api/profile/memory/delete         {id}                    POST /api/profile/memory/clear
     POST /api/profile/erase                 wipes the file (profile, learned model, memory) — the account stays
     GET  /api/profile/admin/nightly         admins: the nightly job's runs and counts
   Storage: student_profile / student_memory (cloudflare_workers/RUN_THIS_PROFILE_IN_SUPABASE.sql). Before that file is run every
   route still works on learn_state.data.personal (grade, stream, target, preferences, ≤ 20 memory items); the nightly model is
   simply empty. Either way the scope part is mirrored into learn_state (personal, subject, examDateISO) so practice, exams, the
   coach and the bot read it from the state they already load — no extra round trip. */

const PROF_MSG = {
  validation: 'این مقدار درست نیست؛ دوباره انتخاب کن.',
  memory_text: 'یادداشت باید بین ۲ تا ۲۰۰ نویسه باشد.',
  memory_gone: 'این یادداشت پیدا نشد.',
  busy: 'سرور لحظه‌ای شلوغ بود؛ دوباره امتحان کن.',
  forbidden: 'این بخش فقط برای مدیران است.',
};
const profMissing = (e) => !!(e && /_(404|400)$/.test(String(e.message || '')));   /* PostgREST: 404 = function not installed (the local test shim answers 400) */

function createProfile({ log, limit }) {
  let sqlMemo = { at: 0, v: null };                                   /* is the profile SQL in? (per isolate, a minute) */
  async function rpc(db, fn, p) {
    if (sqlMemo.v === false && Date.now() - sqlMemo.at < 60e3) return { missing: true };
    try { const r = await db.rpc(fn, p); sqlMemo = { at: Date.now(), v: true }; return { ok: true, r }; }
    catch (e) { if (profMissing(e)) { sqlMemo = { at: Date.now(), v: false }; return { missing: true }; } throw e; }
  }
  const loadS = async (db, uid) => { const r = await db.rpc('learn_state_get', { user_id: uid }); return { version: (r && r.version) | 0, S: learnState(r && r.data) }; };
  /* optimistic write of the learn state (the scope mirror and the fallback store) */
  async function putS(db, uid, mutate) {
    for (let i = 0; i < 4; i++) {
      const { version, S } = await loadS(db, uid);
      mutate(S);
      const r = await db.rpc('learn_state_put', { user_id: uid, state: S, expected_version: version });
      if (r && r.ok) return S;
    }
    throw new HttpError(409, 'busy', { message: PROF_MSG.busy });
  }
  /* profile → the copy inside learn_state, plus the goal text / exam date the older screens and the bot already show */
  function mirror(S, p) {
    const keepMemo = S.personal && Array.isArray(S.personal.memo) ? S.personal.memo : [];
    S.personal = { grade: p.grade, stream: p.stream, target: p.target, examDateISO: p.examDateISO, examDateAuto: p.examDateAuto,
      prefs: { style: p.prefs.style, pace: p.prefs.pace }, onboardedAt: p.onboardedAt, skippedAt: p.skippedAt, nudgedAt: p.nudgedAt, memo: keepMemo };
    const label = lmSubjectLabel(p); if (label) S.subject = label;
    if (p.examDateISO) S.examDateISO = p.examDateISO;
  }

  /* everything one student's file needs, from whichever store is there */
  async function read(db, uid, S0) {
    const S = S0 || (await loadS(db, uid)).S;
    const g = await rpc(db, 'student_profile_get', { user_id: uid });
    if (g.missing) {
      const per = S.personal || {};
      return { sql: false, version: 0, profile: lmProfile(per), model: null, memory: (Array.isArray(per.memo) ? per.memo : []).map(lmMemItem).filter(Boolean), S };
    }
    const r = g.r || {};
    let profile = lmProfile(r.profile);
    if (!lmOnboarded(profile) && S.personal && lmOnboarded(lmProfile(S.personal))) profile = lmProfile(S.personal);   /* chosen before the SQL was run */
    return { sql: true, version: r.version | 0, profile, model: learnObj(r.model) && r.model.v ? r.model : null, memory: (Array.isArray(r.memory) ? r.memory : []).map(lmMemItem).filter(Boolean), S };
  }
  async function write(db, uid, change) {
    for (let i = 0; i < 4; i++) {
      const cur = await read(db, uid);
      const next = change(cur.profile);
      if (cur.sql) {
        const w = await rpc(db, 'student_profile_put', { user_id: uid, profile: next, expected_version: cur.version });
        if (w.ok && w.r && !w.r.ok && w.r.reason === 'conflict') continue;
        if (!w.ok && !w.missing) continue;
      }
      await putS(db, uid, (S) => mirror(S, next));
      return next;
    }
    throw new HttpError(409, 'busy', { message: PROF_MSG.busy });
  }

  async function view(db, uid, env) {
    const f = await read(db, uid);
    const v = lmFileView({ profile: f.profile, model: f.model, memory: f.memory, S: f.S });
    const need = lmNeedsOnboarding(f.profile);
    return { ok: true, sql: f.sql, ...v, needsOnboarding: need.ask, nudge: need.nudge,
      scope: { subjects: lmScopeSubjects(f.profile), grades: lmGrades(f.profile), label: lmLabel(f.profile) },
      examDefault: lmOnboarded(f.profile) ? lmDefaultExamDate(f.profile) : null, nightly: !!f.model };
  }

  async function vaultView(db, uid) {
    const f = await read(db, uid);
    const v = lmVaultView({ profile: f.profile, model: f.model, memory: f.memory, S: f.S });
    const need = lmNeedsOnboarding(f.profile);
    return { ok: true, sql: f.sql, ...v, needsOnboarding: need.ask, nudge: need.nudge };
  }

  async function recordSession(db, uid, raw) {
    const it = lmSummarizeSession(raw);
    if (!it) return null;
    const slot = lmMemSlot(it);
    if (slot) {
      const f = await read(db, uid).catch(() => null);
      if (f && f.sql) for (const m of f.memory) if (m.id && UUID.test(m.id) && m.source !== 'student' && lmMemSlot(m) === slot) await rpc(db, 'student_memory_delete', { user_id: uid, id: m.id }).catch(() => null);
    }
    return addMemory(db, uid, it).catch(() => null);
  }

  /* the compact summary the coach / tutor read (token budget ~480 characters); never throws */
  async function summary(db, uid, S) {
    try { const f = await read(db, uid, S); return { text: lmPromptSummary(f.profile, f.model, f.memory), profile: f.profile }; }
    catch (e) { return { text: S && S.personal ? lmPromptSummary(lmProfile(S.personal), null, null) : '', profile: S && S.personal ? lmProfile(S.personal) : lmProfile(null) }; }
  }
  /* facts the student says about themself in chat → visible, deletable memory items (best effort, never blocks the answer) */
  async function learnFromChat(db, uid, text) {
    const facts = lmChatFacts(text);
    if (!facts.length) return 0;
    /* a newer goal / style / grade replaces the older automatic one (SQL rows: delete the same-slot chat items first) */
    const slots = new Set(facts.map(lmMemSlot).filter(Boolean));
    if (slots.size) {
      const f = await read(db, uid).catch(() => null);
      if (f && f.sql) for (const m of f.memory) if (m.id && UUID.test(m.id) && m.source !== 'student' && slots.has(lmMemSlot(m)) && !facts.some((x) => lmMemText(x.text) === m.text)) await rpc(db, 'student_memory_delete', { user_id: uid, id: m.id }).catch(() => null);
    }
    for (const f of facts) await addMemory(db, uid, f).catch(() => null);
    return facts.length;
  }
  async function addMemory(db, uid, item) {
    const it = lmMemItem(item); if (!it) throw new HttpError(400, 'validation', { message: PROF_MSG.memory_text });
    const a = await rpc(db, 'student_memory_add', { user_id: uid, kind: it.kind, text: it.text, source: it.source });
    if (a.ok) { if (a.r && a.r.ok === false) throw new HttpError(400, 'validation', { message: PROF_MSG.memory_text }); return { id: a.r && a.r.id, duplicate: !!(a.r && a.r.duplicate) }; }
    let out = null;
    await putS(db, uid, (S) => {
      S.personal = S.personal || {};
      const r = lmMemAdd(S.personal.memo, { ...it, id: 'm' + randomToken(6), at: new Date().toISOString() }, 20);
      S.personal.memo = r.list; out = r.added ? { id: r.added.id, duplicate: false } : { id: null, duplicate: true };
    });
    return out;
  }

  async function route({ method, path, request, env, db, s, readJson }) {
    const uid = s.user_id;
    if (method === 'GET' && path === '/api/profile') return view(db, uid, env);
    if (method === 'GET' && path === '/api/profile/vault') return vaultView(db, uid);
    if (method === 'GET' && path === '/api/profile/admin/nightly') {
      if (!s.tg_id || !isAdminId(env, s.tg_id)) throw new HttpError(403, 'forbidden', { message: PROF_MSG.forbidden });
      const r = await rpc(db, 'student_nightly_stats', { days: 14 });
      return { ok: true, installed: !r.missing, stats: r.ok ? r.r : null };
    }
    if (method !== 'POST') return undefined;
    await limit(db, 'prof:' + uid, 600, 120);
    if (path === '/api/profile/onboarding' || path === '/api/profile/update') {
      const b = await readJson(request, 2048);
      if (path === '/api/profile/onboarding' && b && b.skip === true) {
        const p = await write(db, uid, (cur) => ({ ...cur, skippedAt: new Date().toISOString() }));
        return { ok: true, skipped: true, profile: p };
      }
      const pt = lmProfilePatch(b);
      if (pt.error) throw new HttpError(400, 'validation', { field: pt.error, message: PROF_MSG.validation });
      if (path === '/api/profile/onboarding' && (!pt.patch.grade || !pt.patch.stream)) throw new HttpError(400, 'validation', { field: 'grade_stream', message: PROF_MSG.validation });
      const p = await write(db, uid, (cur) => lmApplyPatch(cur, pt.patch));
      log('profile_saved', { kind: path.endsWith('onboarding') ? 'onboarding' : 'update', grade: p.grade, stream: p.stream });
      return { ok: true, profile: p, label: lmLabel(p), scope: { subjects: lmScopeSubjects(p), grades: lmGrades(p) } };
    }
    if (path === '/api/profile/session') {
      const b = await readJson(request, 2048);
      const r = await recordSession(db, uid, b);
      if (!r) throw new HttpError(400, 'validation', { message: PROF_MSG.validation });
      return { ok: true, ...r };
    }
    if (path === '/api/profile/memory') {
      const b = await readJson(request, 2048);
      const r = await addMemory(db, uid, { text: b.text, kind: b.kind, source: 'student' });
      return { ok: true, ...r };
    }
    if (path === '/api/profile/memory/update' || path === '/api/profile/memory/delete') {
      const b = await readJson(request, 2048), id = String((b && b.id) || '').slice(0, 40);
      if (!id) throw new HttpError(400, 'validation');
      const del = path.endsWith('delete'), text = del ? '' : lmMemText(b.text);
      if (!del && text.length < 2) throw new HttpError(400, 'validation', { message: PROF_MSG.memory_text });
      if (UUID.test(id)) {
        const r = await rpc(db, del ? 'student_memory_delete' : 'student_memory_update', del ? { user_id: uid, id } : { user_id: uid, id, text, kind: LM_MEM_KINDS[b.kind] ? b.kind : null });
        if (r.ok) { if (!r.r || !r.r.ok) throw new HttpError(404, 'not_found', { message: PROF_MSG.memory_gone }); return { ok: true }; }
      }
      let hit = false;
      await putS(db, uid, (S) => {
        const memo = S.personal && Array.isArray(S.personal.memo) ? S.personal.memo : [];
        const i = memo.findIndex((m) => m && m.id === id); hit = i >= 0;
        if (!hit) return;
        if (del) memo.splice(i, 1); else memo[i] = { ...memo[i], text, source: 'student', kind: LM_MEM_KINDS[b.kind] ? b.kind : memo[i].kind };
      });
      if (!hit) throw new HttpError(404, 'not_found', { message: PROF_MSG.memory_gone });
      return { ok: true };
    }
    if (path === '/api/profile/memory/clear') {
      await rpc(db, 'student_memory_clear', { user_id: uid });
      await putS(db, uid, (S) => { if (S.personal) S.personal.memo = []; });
      return { ok: true };
    }
    if (path === '/api/profile/erase') {
      await rpc(db, 'student_profile_erase', { user_id: uid });
      await putS(db, uid, (S) => { S.personal = null; });
      log('profile_erased', {});
      return { ok: true };
    }
    return undefined;
  }
  return { route, read, summary, learnFromChat, addMemory, recordSession };
}
