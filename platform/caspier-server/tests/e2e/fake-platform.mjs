// A local stand-in for the learning platform Worker, for browser tests: it serves the REAL build (dist/_private/app.dat and
// gate.dat, built by tools/build-site.mjs) and answers every /api/* call the pages make with an in-memory backend that uses the
// Worker's OWN pure learning logic (learnState / learnApply / learnScoreExam / learnHomeView / medalView … exported by
// worker/worker.mjs). Only the database, Telegram and the AI are fakes. Never touches a network, a real database or a secret.
//   const p = await startFakePlatform({ user: 'approved' });  →  p.url, p.state, p.calls, p.close()
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as W from '../../worker/worker.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(here, '../../dist');
const LETTERS = W.LEARN_LETTERS;
const SESSION = 'cs_e2e_session';
const faNum = (n) => String(n).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);

/* a small real-looking bank on two real chapters (ids/titles from LEARN_TOPICS) */
function makeBank() {
  const topics = W.LEARN_TOPICS.filter((t) => t.id === 'b10-2' || t.id === 'p10-1' || t.id === 'c10-1');
  const use = topics.length ? topics : W.LEARN_TOPICS.slice(0, 2);
  const out = [];
  use.forEach((t, ti) => {
    for (let i = 0; i < 8; i++) {
      out.push({
        id: crypto.randomUUID(), subject: t.subject, topic_id: t.id, topic: t.title, concept: `مفهوم ${faNum(i + 1)} از ${t.title}`,
        difficulty: ['easy', 'medium', 'hard'][i % 3],
        stem: `سؤال ${faNum(i + 1)} از فصل «${t.title}»: کدام گزینه درست است؟`,
        options: ['گزینه‌ی اول درباره‌ی این مفهوم', 'گزینه‌ی دوم درباره‌ی این مفهوم', 'گزینه‌ی سوم درباره‌ی این مفهوم', 'گزینه‌ی چهارم درباره‌ی این مفهوم'],
        correct_index: (i + ti) % 4, explanation: `پاسخ درست گزینه‌ی ${LETTERS[(i + ti) % 4]} است، چون این مفهوم پایه‌ی فصل «${t.title}» است.`,
        why_tempting: 'گزینه‌ی غلط شبیه تعریف کتاب نوشته شده.', mistake_kind: 'conceptual',
      });
    }
  });
  return out;
}

function wavB64(secs = 0.6) {
  const R = 24000, n = Math.round(R * secs), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 300 * i / R) * 6000), 44 + i * 2);
  return b.toString('base64');
}

export async function startFakePlatform(opts = {}) {
  const state = {
    user: opts.user || 'approved',         // approved | pending | unlinked | rejected
    signedIn: !!opts.signedIn,
    S: W.learnState(null),
    account: 'A',                           // v17: which account is signed in (two students on one phone); each has its own chats
    chats: { A: new Map(), B: new Map() },
    version: 0,
    bank: makeBank(),
    served: new Map(), exams: new Map(),
    premium: { active: false, until: null, paidCount: 0 },
    medals: [{ id: 'member', unlocked: true }, { id: 'pioneer', unlocked: true }],
    voiceTurns: [], coach: [], invoices: 0, tutor: [], tutorPlan: { dailyMin: 60, offDays: [] }, place: 0,
    examDurationSec: opts.examDurationSec || null,
    failExamSubmit: 0,
    profile: W.lmProfile(opts.profile === undefined ? { grade: 12, stream: 'tajrobi', target: 'konkur', onboardedAt: new Date().toISOString() } : opts.profile), memory: [], profileCalls: [],
    mocks: [], mockTokens: new Map(), finals: new Map(), weeklyOn: true,
    uiCalls: [],
  };
  /* a returning student has seen the first-run guide (v17); opts.tour = true starts as a brand-new account */
  if (!opts.tour) state.S.ui = W.uiMerge(W.uiMerge(W.uiMerge(W.uiMerge(W.uiMerge(null, { tourDone: 'home', tourV: 1 }, 1), { tourDone: 'practice', tourV: 1 }, 1), { tourDone: 'coach', tourV: 1 }, 1), { tourDone: 'progress', tourV: 1 }, 1), { tourDone: 'profile', tourV: 1 }, 1);
  const ownerOf = () => (state.account === 'B' ? 'bbbbbbbbbbbb' : 'aaaaaaaaaaaa');
  /* /api/chats: the Worker's own route (parts/64-chats.mjs) over an in-memory table keyed by (account, thread) */
  const chatDb = { async rpc(fn, p) {
    if (fn === 'rate_hit') return { allowed: true };
    if (opts.noChats) throw new W.DbError(fn, 404);
    const m = state.chats[p.user_id];
    if (fn === 'chats_put') { m.set(p.id, { ...p }); return { ok: true, n: p.m.length }; }
    if (fn === 'chats_list') { const all = [...m.values()].filter((r) => !p.before || r.up < p.before).sort((a, b) => b.up - a.up); const pg = all.slice(0, p.limit); return { threads: pg, next: all.length > p.limit ? pg[pg.length - 1].up : null }; }
    if (fn === 'chats_delete') { let d = 0; for (const k of [...m.keys()]) if (!p.id || k === p.id) { m.delete(k); d++; } return { ok: true, deleted: d }; }
    return null;
  } };
  async function chatsApi(req, p, raw, cookie) {
    if (!(state.signedIn && cookie.includes(SESSION))) return { status: 401, obj: { ok: false, error: 'unauthenticated' } };
    if (req.method !== 'GET' && req.headers['x-csrf-token'] !== 'csrf-e2e') return { status: 403, obj: { ok: false, error: 'bad_csrf' } };
    const url = new URL('http://x' + req.url);
    const request = new Request(url, { method: req.method, headers: { 'content-type': 'application/json' }, body: raw && req.method !== 'GET' ? raw : undefined });
    try { return { status: 200, obj: await W.chatsRoute({ method: req.method, path: p, url, request, db: chatDb, s: { user_id: state.account }, readJson: async (r) => JSON.parse(await r.text()), limit: async () => {} }) }; }
    catch (e) { return { status: e.status || 500, obj: { ok: false, error: e.code || 'error' } }; }
  }
  /* /api/planner*: the Worker's OWN route (parts/66-planner.mjs, with the shared planner / wellbeing engines) over an in-memory plan table */
  const planStore = { version: 0, data: {} };
  const planDb = { async rpc(fn, p) {
    if (fn === 'rate_hit') return { allowed: true };
    if (fn === 'student_plan_get') return { found: planStore.version > 0, version: planStore.version, data: planStore.data };
    if (fn === 'student_plan_put') { if (p.expected_version !== planStore.version) return { ok: false, reason: 'conflict' }; planStore.version++; planStore.data = p.data; return { ok: true, version: planStore.version }; }
    if (fn === 'learn_state_get') return { version: state.version, data: state.S };
    return null;
  } };
  const planner = W.createPlanner({ log: () => {}, limit: async () => {} });
  async function plannerApi(req, p, raw, cookie) {
    if (!(state.signedIn && cookie.includes(SESSION))) return { status: 401, obj: { ok: false, error: 'unauthenticated' } };
    if (req.method !== 'GET' && req.headers['x-csrf-token'] !== 'csrf-e2e') return { status: 403, obj: { ok: false, error: 'bad_csrf' } };
    const url = new URL('http://x' + req.url);
    const request = new Request(url, { method: req.method, headers: { 'content-type': 'application/json' }, body: raw && req.method !== 'GET' ? raw : undefined });
    try {
      const out = await planner.route({ method: req.method, path: p, request, env: {}, db: planDb, s: { user_id: 'aaaaaaaaaaaa', tg_id: null }, readJson: async (r) => JSON.parse(await r.text()) });
      if (out === undefined) return { status: 404, obj: { ok: false, error: 'not_found' } };
      if (out instanceof Response) return { status: out.status, raw: await out.text(), type: out.headers.get('content-type') };
      return { status: 200, obj: out };
    } catch (e) { return { status: e.status || 500, obj: { ok: false, error: e.code || 'error', message: e.extra && e.extra.message } }; }
  }
  const calls = [];
  const appHtml = () => fs.readFileSync(path.join(DIST, '_private/app.dat'));
  const gateHtml = () => fs.readFileSync(path.join(DIST, '_private/gate.dat'));
  const bankById = () => new Map(state.bank.map((q) => [q.id, q]));
  const conf = (c) => (/خیلی|sure/.test(String(c || '')) ? 'sure' : /حدس|guess/.test(String(c || '')) ? 'guess' : 'think');
  const userView = () => ({ phoneMask: '۰۹۱۲•••۴۵۶۷', status: state.user === 'approved' ? 'approved' : state.user, position: state.user === 'pending' ? 37 : null, tgLinked: true });

  function api(method, p, body, cookie, query = new URLSearchParams()) {
    const authed = state.signedIn && cookie.includes(SESSION);
    const J = (status, obj, headers = {}) => ({ status, obj, headers });
    if (p === '/api/config') return J(200, { ok: true, version: 'e2e', login: true, channels: { telegram: true, sms: false }, bot: 'CaspierTestBot', access: 'live', bridge: true, otpLength: 6, resendIn: 60, ai: true });
    if (p === '/api/me') return J(200, authed ? { ok: true, user: userView(), csrf: 'csrf-e2e', owner: ownerOf() } : { ok: true, user: null });
    if (p === '/api/auth/tg/webapp') {
      if (state.user === 'unlinked') return J(200, { ok: true, linked: false, bot: 'CaspierTestBot' });
      if (state.user === 'rejected') return J(403, { ok: false, error: 'not_approved', status: 'rejected' });
      state.signedIn = true;
      return J(200, { ok: true, linked: true, user: userView(), csrf: 'csrf-e2e', owner: ownerOf() }, { 'set-cookie': `${SESSION}=1; Path=/; HttpOnly; SameSite=Lax` });
    }
    if (p === '/api/auth/logout') { state.signedIn = false; return J(200, { ok: true }, { 'set-cookie': `${SESSION}=; Path=/; Max-Age=0` }); }
    if (!authed) return J(401, { ok: false, error: 'unauthenticated' });
    if (state.user !== 'approved') return J(403, { ok: false, error: 'not_approved', status: state.user });
    if (method !== 'GET' && method !== 'HEAD' && body && body.__csrf !== 'csrf-e2e') return J(403, { ok: false, error: 'bad_csrf' });

    const S = state.S;
    switch (p) {
      case '/api/learn/state':
        return J(200, { ok: true, state: S, topics: W.LEARN_TOPICS.filter((t) => W.learnSubjectScope(S.subject).includes(t.subject)).map((t) => t.title),
          allTopics: W.LEARN_TOPICS.map((t) => ({ id: t.id, subject: t.subject, grade: t.grade, title: t.title })), subjects: W.LEARN_SUBJECTS });
      case '/api/learn/home': return J(200, { ok: true, ...W.learnHomeView(S), state: S });
      case '/api/learn/progress': return J(200, { ok: true, subject: S.subject, trend: S.trend.slice(), mastery: { ...S.mastery } });
      case '/api/learn/mistakes': return J(200, { ok: true, ...W.learnMistakesView(S, bankById()) });
      case '/api/learn/question': {
        const want = body && body.topic;
        const pool = state.bank.filter((q) => !want || q.topic === want);
        const q = (pool.length ? pool : state.bank)[state.served.size % (pool.length || state.bank.length)];
        const sid = crypto.randomUUID();
        state.served.set(sid, { q, at: Date.now(), result: null });
        return J(200, { ok: true, questionId: sid, why: { engine: 'server', strategyFa: 'انتخاب از بانک سؤال کاسپیر', reasons: ['سختی سؤال با سطح فعلی‌ات جور است'], targetDifficulty: 'medium' }, question: W.learnPublicQ(q) });
      }
      case '/api/learn/answer': {
        const sv = state.served.get(body && body.questionId);
        if (!sv) return J(404, { ok: false, error: 'question_not_found', message: 'این سؤال دیگر در دسترس نیست.' });
        if (sv.result) return J(200, { ok: true, ...sv.result, duplicate: true });
        const q = sv.q, picked = LETTERS.indexOf(body.pickedLetter), correct = picked === q.correct_index, c = conf(body.confidence);
        const info = W.learnApply(S, q, { correct, conf: c, elapsedMs: body.elapsedMs, picked, mode: 'practice' });
        state.version++;
        const result = { adaptive: null, diagnosis: W.learnDiagnose(q, correct, c, info && info.prior, info && info.missCount), correct, correctLetter: LETTERS[q.correct_index],
          reasoning: q.explanation, whyTempting: q.why_tempting, insight: correct ? 'درست بود و اطمینانت هم متعادل — همین نقطه‌ی سالمِ یادگیری است.' : 'یک مرور کوتاه همین مفهوم احتمالاً کافی است.',
          conceptTag: q.concept, topic: q.topic, mistakeKind: correct ? null : q.mistake_kind, bankId: q.id };
        sv.result = result;
        return J(200, { ok: true, ...result, state: S, question: { ...W.learnPublicQ(q), bankId: q.id, correctLetter: LETTERS[q.correct_index], reasoning: q.explanation, whyTempting: q.why_tempting } });
      }
      case '/api/learn/coach': {
        state.coach.push(body);
        const msg = String(body.message || '');
        if (!msg) return J(200, { ok: true, reply: W.learnHomeView(S).nextAction.reasons[0], actions: ['تمرین هوشمند', 'برنامه‌ی من چیه؟'], source: 'data' });
        return J(200, { ok: true, reply: 'بیا با هم ببینیمش: میتوکندری اندامکیه که انرژی سلول رو به شکل ATP می‌سازه. می‌خوای یه سؤال از همین مبحث بپرسم؟', actions: ['یه مثال بزن', 'ساده‌تر بگو', 'از همین مبحث سؤال بده'], source: 'gemini' });
      }
      case '/api/learn/exam/start': {
        const n = Math.max(3, Math.min(40, body.count | 0 || 10)), qs = state.bank.slice(0, Math.min(n, state.bank.length));
        const eid = crypto.randomUUID(), dur = state.examDurationSec || Math.max(60, Math.min(180, body.minutes | 0 || 20) * 60);
        state.exams.set(eid, { qs, dur, startedAt: Date.now(), result: null });
        return J(200, { ok: true, examId: eid, startedAt: new Date().toISOString(), durationSec: dur, questions: qs.map((q) => ({ id: q.id, bankId: q.id, ...W.learnPublicQ(q) })) });
      }
      case '/api/learn/exam/submit': {
        const ex = state.exams.get(body.examId);
        if (!ex) return J(404, { ok: false, error: 'exam_not_found', message: 'این آزمون پیدا نشد.' });
        if (state.failExamSubmit > 0) { state.failExamSubmit--; return J(503, { ok: false, error: 'busy', message: 'الان ثبت نشد؛ دوباره «ثبت» رو بزن.' }); }
        if (ex.result) return J(200, { ok: true, ...ex.result, duplicate: true });
        const letters = ex.qs.map((_, i) => (Array.isArray(body.answers) ? body.answers[i] : null) || null);
        const sc = W.learnScoreExam(ex.qs, letters), elapsedSec = Math.round((Date.now() - ex.startedAt) / 1000);
        ex.qs.forEach((q, i) => W.learnApply(S, q, { correct: sc.items[i].correct, conf: 'think', picked: sc.items[i].pickedIndex, mode: 'exam', studySec: 10 }));
        S.exams.count++; S.exams.lastPct = sc.pct; state.version++;
        ex.result = { examId: body.examId, n: sc.n, correct: sc.correct, wrong: sc.wrong, blank: sc.blank, pct: sc.pct, konkurPct: sc.konkurPct, elapsedSec, durationSec: ex.dur,
          overtime: false, strong: sc.strong, weak: sc.weak, kinds: sc.kinds, byTopic: sc.byTopic, items: sc.items };
        return J(200, { ok: true, ...ex.result, state: S });
      }
      /* ---- exams & analytics (parts/64-exams.mjs): the Worker's own pure functions, the database is this object ---- */
      case '/api/learn/analytics': return J(200, { ...W.exAnalytics(S, { days: 28 }), mocks: state.mocks.slice(), finals: [], exams: [], history: false, premium: false });
      case '/api/learn/rank': return J(200, { ...W.rkReport({ S, mocks: state.mocks.slice(), topics: W.LEARN_TOPICS, gpa: query.get('gpa'), stream: state.profile.stream }), history: false });
      case '/api/learn/strategy': return J(200, { ok: true, tips: W.exStrategyFromState(S), lastMock: null });
      case '/api/learn/weekly':
        if (method === 'POST') state.weeklyOn = !!body.on;
        return J(200, { ok: true, available: true, on: state.weeklyOn });
      case '/api/learn/mock/plan': {
        const counts = {}; for (const q of state.bank) counts[q.subject] = (counts[q.subject] || 0) + 1;
        return J(200, { ok: true, structure: W.EX_KONKUR, full: W.exMockPlan(counts, 'full'), mini: W.exMockPlan(counts, 'mini'), bank: counts,
          limits: { premium: false, full: { per: 'week', n: 1 }, mini: { per: 'day', n: 2 } }, pool: { tarazAt: 10, rankAt: 50 } });
      }
      case '/api/learn/mock/start': {
        const counts = {}; for (const q of state.bank) counts[q.subject] = (counts[q.subject] || 0) + 1;
        const plan = W.exMockPlan(counts, body.size === 'full' ? 'full' : 'mini');
        const token = 'mock-' + crypto.randomUUID(), booklets = plan.booklets.map((b) => ({ key: b.key, title: b.title, minutes: b.minutes, parts: b.parts.map((pp) => {
          const qs = state.bank.filter((q) => q.subject === pp.subject).slice(0, pp.n), eid = crypto.randomUUID();
          state.exams.set(eid, { qs, dur: b.minutes * 60, startedAt: Date.now(), result: null });
          return { subject: pp.subject, title: pp.title, examId: eid, n: qs.length, questions: qs.map((q) => ({ id: q.id, bankId: q.id, ...W.learnPublicQ(q) })) };
        }) }));
        state.mockTokens.set(token, booklets);
        return J(200, { ok: true, mockId: token, token, size: plan.size, plan: { scale: plan.scale, full: plan.full, totalQ: plan.totalQ, totalMin: plan.totalMin, dropped: plan.dropped },
          structure: { source: W.EX_KONKUR.source, dropped: W.EX_KONKUR.dropped }, booklets });
      }
      case '/api/learn/mock/submit': {
        const bks = state.mockTokens.get(body.token);
        if (!bks) return J(404, { ok: false, error: 'mock_not_found', message: 'این آزمون منقضی شده.' });
        const parts = [], sections = [];
        for (const b of bks) for (const pp of b.parts) {
          const ex = state.exams.get(pp.examId), letters = ex.qs.map((_, i) => ((body.answers || {})[pp.examId] || [])[i] || null), t = (body.times || {})[pp.examId] || [];
          const sc = W.learnScoreExam(ex.qs, letters);
          ex.qs.forEach((q, i) => W.learnApply(S, q, { correct: sc.items[i].correct, conf: 'think', picked: sc.items[i].pickedIndex, mode: 'exam', studySec: 10, qSec: t[i] }));
          parts.push({ subject: pp.subject, booklet: b.key, sc, items: sc.items });
          sections.push({ subject: pp.subject, booklet: b.key, minutes: b.minutes, items: sc.items.map((it, i) => ({ correct: it.correct, picked: !!it.picked, sec: t[i] || null })) });
        }
        S.exams.count++; state.version++;
        const score = W.exMockScore(parts);
        state.mocks.push({ id: body.token, size: 'mini', weighted: score.weightedPct, taraz: null, created_at: new Date().toISOString() });
        return J(200, { ok: true, mockId: body.token, subjects: score.subjects, weightedPct: score.weightedPct,
          total: { n: parts.reduce((a, x) => a + x.sc.n, 0), correct: parts.reduce((a, x) => a + x.sc.correct, 0), blank: parts.reduce((a, x) => a + x.sc.blank, 0) },
          taraz: { ok: false, reason: 'pool_small' }, rank: { ok: false, reason: 'pool_small' }, strategy: W.exStrategy(sections, body.elapsed || {}),
          negativeMarking: 'هر جواب غلط یک‌سوم یک جواب درست کم می‌کنه؛ سفید گذاشتن نمرهٔ منفی نداره.',
          parts: parts.map((x) => ({ subject: x.subject, booklet: x.booklet, items: x.items, weak: x.sc.weak, strong: x.sc.strong })) });
      }
      case '/api/learn/final/books': return J(200, { ok: true, source: W.EX_FINALS.source, note: 'بارم‌بندی رسمی برای زیست‌شناسی ۳ هنوز منتشر نشده.',
        books: W.EX_FINALS.books.map((b) => ({ code: b.code, title: b.title, subject: b.subject, streams: b.streams, terms: Object.keys(b.terms), chapters: b.chapters.map((c) => ({ n: c[0], title: c[1] })) })) });
      case '/api/learn/final/start': {
        const plan = W.exFinalPlan(body.book, body.term, body.size);
        if (!plan.ok) return J(404, { ok: false, error: 'book_unknown', message: 'برای این کتاب بارم‌بندی رسمی پیدا نکردم.' });
        const paper = W.exFinalValidate(plan, { questions: plan.parts.flatMap((x) => x.questions.map((m, k) => ({ chapter: x.chapter, marks: m, text: 'سؤال تشریحی ' + faNum(k + 1) + ' از فصل «' + x.title + '» را با دلیل توضیح بده.', answer: 'پاسخ نمونهٔ کامل', rubric: [{ point: 'نکتهٔ اصلی', marks: m }] }))) });
        const token = 'final-' + crypto.randomUUID(); state.finals.set(token, paper);
        return J(200, { ok: true, finalId: token, token, book: plan.book, term: plan.term, size: plan.size, minutes: plan.minutes, total: paper.reduce((a, q) => a + q.marks, 0), source: W.EX_FINALS.source,
          questions: paper.map((q, i) => ({ i, chapter: q.chapter, chapterTitle: q.chapterTitle, marks: q.marks, text: q.text })) });
      }
      case '/api/learn/final/submit': {
        const paper = state.finals.get(body.token);
        if (!paper) return J(404, { ok: false, error: 'final_not_found', message: 'این برگه منقضی شده.' });
        const ans = Array.isArray(body.answers) ? body.answers : [];
        const sc = W.exFinalScore(paper, { items: paper.map((q, i) => ({ i, score: String(ans[i] || '').trim() ? q.marks / 2 : 0, feedback: String(ans[i] || '').trim() ? 'نیمی از نکته‌ها رو گفتی.' : 'این سؤال رو جواب ندادی.' })) });
        return J(200, { ok: true, finalId: body.token, ...sc });
      }
      case '/api/learn/ui': {                                     /* graphics memory: the Worker's own pure merge (parts/63-ui.mjs) */
        state.uiCalls.push({ method, body: body && { ...body, __csrf: undefined } });
        if (method === 'GET') return J(200, { ok: true, ui: W.uiView(S.ui) });
        try { S.ui = W.uiMerge(S.ui, body, Date.now()); } catch (e) { return J(e.status || 400, { ok: false, error: e.code || 'validation' }); }
        return J(200, { ok: true, ui: S.ui });
      }
      case '/api/learn/profile/name': S.name = String(body.name || '').slice(0, 40); return J(200, { ok: true, name: S.name });
      case '/api/learn/profile/exam-goal': S.subject = body.subject || S.subject; S.examDateISO = body.examDateISO || null; return J(200, { ok: true, subject: S.subject, examDateISO: S.examDateISO });
      case '/api/pulse': return J(200, { ok: true, rev: 'r' + state.version, premium: state.premium, streak: S.streak, attempts: S.attempts, correct: S.correct, studyMinutes: S.studyMinutes, exams: S.exams.count, medalCount: 2, learnVersion: state.version, limits: { chat: 30, voice: 10, tts: 20 }, ai: true, day: '1405-09-13', next: 60 });
      case '/api/premium': return J(200, { ok: true, premium: state.premium, trial: { granted: true, days: 2, until: null, justGranted: false }, medals: W.medalView(state.medals), medalCount: 2,
        price: { stars: 50, days: 30, currency: 'XTR' }, ai: { chat: true, voice: true, tts: true }, limits: { chat: 30, voice: 10, tts: 20 }, isAdmin: false });
      case '/api/premium/invoice': state.invoices++; return J(200, { ok: true, link: 'https://t.me/$AbCdEfGhIjKl', slug: 'AbCdEfGhIjKl', stars: 50, days: 30 });
      case '/api/ai/voice': {
        state.voiceTurns.push({ bytes: String(body.audio || '').length, history: body.history || [], live: body.live });
        const n = state.voiceTurns.length;
        return J(200, { ok: true, transcript: 'جمله‌ی شماره‌ی ' + faNum(n), text: 'پاسخ کاسپیر به پرسش ' + faNum(n) });
      }
      case '/api/ai/tts': return J(200, { ok: true, mime: 'audio/wav', audio: wavB64(0.6) });
      case '/api/ai/voice-warm': return J(200, { ok: true, vad: { hangoverMs: 700 }, tts: true });
      case '/api/ai/chat': return J(200, { ok: true, text: 'پاسخ کاسپیر', reply: 'پاسخ کاسپیر' });
      case '/api/tutor/chat': {
        state.tutor.push(body);
        if (W.tcCrisis(body.message).level === 'high') return J(200, { ok: true, crisis: true, reply: W.TC_CRISIS_REPLY, lines: [{ name: 'اورژانس اجتماعی', number: '۱۲۳', tel: '123' }, { name: 'صدای مشاور', number: '۱۴۸۰', tel: '1480' }], actions: [] });
        return J(200, { ok: true, crisis: false, mode: body.mode, revealed: !!body.reveal, reply: body.reveal ? 'راه‌حل: شتاب برابر نیرو تقسیم بر جرم است، یعنی ۵ متر بر مجذور ثانیه.' : 'خودت بگو: کدوم قانون نیرو و شتاب رو به هم وصل می‌کنه؟', actions: body.reveal ? ['یه سؤال مشابه بده'] : ['یه راهنمایی دیگه', 'فقط جواب رو بگو'] });
      }
      case '/api/tutor/placement': {
        state.place++;
        if (state.place > 2) return J(200, { ok: true, done: true, persisted: true, placement: { overall: 55, subjects: [{ key: 'biology', title: 'زیست‌شناسی', score: 65, level: 'متوسط', n: 1, correct: 1 }, { key: 'physics', title: 'فیزیک', score: 35, level: 'پایه', n: 1, correct: 0 }] } });
        const q = state.bank[state.place - 1];
        return J(200, { ok: true, done: false, token: 'tok' + state.place, n: state.place, total: 2, subject: 'زیست‌شناسی', difficulty: 'medium', questionId: crypto.randomUUID(), question: W.learnPublicQ(q) });
      }
      case '/api/tutor/plan': {
        if (method === 'POST') state.tutorPlan = { dailyMin: body.dailyMin, offDays: body.offDays };
        const plan = W.tcWeekPlan({ topics: W.LEARN_TOPICS.filter((t) => t.subject === 'biology'), mastery: S.mastery, misses: S.misses, history: S.history, dailyMin: state.tutorPlan.dailyMin, offDays: state.tutorPlan.offDays, now: Date.now() });
        return J(200, { ok: true, plan, adjust: null, persisted: true, coachSynced: true, settings: { ...state.tutorPlan, subjects: [] }, placement: null });
      }
      case '/api/tutor/photo': state.tutor.push({ photo: true, reveal: !!body.reveal, bytes: String(body.image || '').length }); return J(200, { ok: true, revealed: !!body.reveal, cached: false, reply: body.reveal ? 'راه‌حل کامل عکس: جواب ۵ است.' : 'سؤال: شتاب جسم. قدم اول: کدوم قانون؟' });
      case '/api/tutor/lesson': return J(200, { ok: true, kind: body.kind, title: 'گوارش و جذب مواد', cite: 'کتاب زیست‌شناسی (۱)، فصل ۲، صفحهٔ ۱۷ تا ۳۰', cached: false,
        body: body.kind === 'cards' ? { cards: [{ q: 'آنزیم چیست؟', a: 'پروتئینی که واکنش را سریع می‌کند.' }, { q: 'جذب کجاست؟', a: 'بیشتر در روده‌ی باریک.' }] } : { points: ['گوارش یعنی خرد کردن غذا.', 'آنزیم‌ها واکنش را سریع می‌کنند.', 'جذب در روده‌ی باریک است.'] } });
      case '/api/tutor/voice-class': return J(200, body.step === 'grade' ? { ok: true, transcript: 'واحد زندگی', verdict: 'correct', feedback: 'آفرین، درست گفتی.' } : { ok: true, topic: 'دنیای زنده', lesson: 'سلول کوچک‌ترین واحد زندگی است.', question: 'سلول چیست؟' });
      case '/api/tutor/mistakes': return J(200, { ok: true, queue: W.tcReviewQueue(S, Date.now(), 20), notes: [], persisted: true });
      case '/api/panel': return J(200, { ok: true, version: 0, doc: {}, owner: 'e2e' });
      case '/api/sync': return J(200, { ok: true, version: 0, blob: null });
      case '/api/sessions': return J(200, { ok: true, sessions: [{ id: crypto.randomUUID(), device: 'Telegram · Android', createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), current: true }] });
      /* «پروندهٔ من» (parts/58-profile.mjs) with the Worker's own pure functions */
      case '/api/profile': {
        const v = W.lmFileView({ profile: state.profile, model: null, memory: state.memory, S });
        const need = W.lmNeedsOnboarding(state.profile);
        return J(200, { ok: true, sql: true, ...v, needsOnboarding: need.ask, nudge: need.nudge, scope: { subjects: W.lmScopeSubjects(state.profile), grades: W.lmGrades(state.profile), label: W.lmLabel(state.profile) } });
      }
      case '/api/profile/onboarding': case '/api/profile/update': {
        state.profileCalls.push({ p, body });
        if (body.skip) { state.profile = { ...state.profile, skippedAt: new Date().toISOString() }; return J(200, { ok: true, skipped: true, profile: state.profile }); }
        const pt = W.lmProfilePatch(body);
        if (pt.error) return J(400, { ok: false, error: 'validation', message: 'این مقدار درست نیست؛ دوباره انتخاب کن.' });
        state.profile = W.lmApplyPatch(state.profile, pt.patch);
        S.subject = W.lmSubjectLabel(state.profile) || S.subject; S.personal = { grade: state.profile.grade, stream: state.profile.stream, target: state.profile.target };
        return J(200, { ok: true, profile: state.profile, label: W.lmLabel(state.profile) });
      }
      case '/api/profile/memory': {
        const it = W.lmMemItem({ text: body.text, kind: body.kind, source: 'student' });
        if (!it) return J(400, { ok: false, error: 'validation', message: 'یادداشت باید بین ۲ تا ۲۰۰ نویسه باشد.' });
        state.memory.push({ ...it, id: crypto.randomUUID(), at: new Date().toISOString() }); return J(200, { ok: true });
      }
      case '/api/profile/memory/update': { const m = state.memory.find((x) => x.id === body.id); if (!m) return J(404, { ok: false }); m.text = W.lmMemText(body.text); m.source = 'student'; return J(200, { ok: true }); }
      case '/api/profile/memory/delete': state.memory = state.memory.filter((x) => x.id !== body.id); return J(200, { ok: true });
      case '/api/profile/erase': state.profile = W.lmProfile(null); state.memory = []; return J(200, { ok: true });
      default: return J(404, { ok: false, error: 'not_found' });
    }
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname, cookie = String(req.headers.cookie || '');
    const parts = []; let size = 0;
    req.on('data', (d) => { parts.push(d); size += d.length; if (size > 2e6) req.destroy(); });
    req.on('end', () => {
      const buf = Buffer.concat(parts), raw = buf.toString();
      /* the realtime socket is not faked: the ticket says «live: false» (exactly what the Worker answers when VOICE_LIVE_OFF is set) → the phone keeps the streamed turn path */
      if (p === '/api/ai/voice-live-ticket') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, live: false })); }
      /* the fast live voice path: binary in ([meta length][meta JSON][audio]), binary frames out (the Worker's own vfJsonFrame / vfAudioFrame) */
      if (p === '/api/ai/voice-stream') {
        const ml = buf.length >= 4 ? buf.readUInt32BE(0) : 0;
        let meta = {}; try { meta = JSON.parse(buf.subarray(4, 4 + ml).toString()); } catch (e) { meta = {}; }
        state.voiceTurns.push({ bytes: Math.ceil(Math.max(0, buf.length - 4 - ml) * 4 / 3), history: meta.history || [], live: true, stream: true });
        const n = state.voiceTurns.length, wav = Buffer.from(wavB64(0.6), 'base64');
        calls.push({ method: req.method, path: p, status: 200 });
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
        const frames = [W.vfJsonFrame({ t: 'heard', text: 'جمله‌ی شماره‌ی ' + faNum(n) }), W.vfJsonFrame({ t: 'say', i: 0, text: 'پاسخ کاسپیر به پرسش ' + faNum(n) }),
          W.vfAudioFrame(0, wav.readUInt32LE(24), new Uint8Array(wav.subarray(44))), W.vfJsonFrame({ t: 'done', transcript: '', chunks: 1, ms: { first_text: 80, first_audio: 160, total: 200 } })];
        frames.forEach((f, i) => setTimeout(() => { res.write(Buffer.from(f)); if (i === frames.length - 1) res.end(); }, 60 * (i + 1)));
        return;
      }
      if (p === '/api/planner' || p.startsWith('/api/planner/')) {
        plannerApi(req, p, raw, cookie).then((r) => {
          calls.push({ method: req.method, path: p + u.search, status: r.status });
          if (r.raw !== undefined) return res.writeHead(r.status, { 'content-type': r.type || 'text/plain', 'cache-control': 'no-store' }).end(r.raw);
          res.writeHead(r.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(r.obj));
        });
        return;
      }
      if (p === '/api/chats' || p.startsWith('/api/chats/')) {
        chatsApi(req, p, raw, cookie).then((r) => {
          calls.push({ method: req.method, path: p + u.search, status: r.status });
          res.writeHead(r.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(r.obj));
        });
        return;
      }
      if (p.startsWith('/api/')) {
        let body = null; try { body = raw ? JSON.parse(raw) : null; } catch (e) { body = null; }
        if (body && typeof body === 'object') body.__csrf = req.headers['x-csrf-token'];
        const r = api(req.method, p, body, cookie, u.searchParams);
        calls.push({ method: req.method, path: p, status: r.status, body: body && { ...body, __csrf: undefined } });
        res.writeHead(r.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...r.headers }).end(JSON.stringify(r.obj));
        return;
      }
      const pub = { '/sw.js': 'application/javascript', '/manifest.webmanifest': 'application/manifest+json', '/robots.txt': 'text/plain' };
      if (pub[p] || p.startsWith('/icons/')) {
        const f = path.join(DIST, p);
        if (f.startsWith(DIST + path.sep) && fs.existsSync(f)) { res.writeHead(200, { 'content-type': pub[p] || 'image/png' }).end(fs.readFileSync(f)); return; }
        res.writeHead(404).end(); return;
      }
      /* like the Worker: approved sessions get the app, everybody else the gate */
      const app = state.signedIn && state.user === 'approved' && cookie.includes(SESSION);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(app ? appHtml() : gateHtml());
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port;
  return { url, state, calls, SESSION, close: () => new Promise((r) => server.close(r)) };
}
