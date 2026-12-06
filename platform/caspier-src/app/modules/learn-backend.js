/* ============================================================================
   کاسپیر — LEARN BACKEND (online build only)
   The app's data layer in the online platform. Every number the screens show comes from the server (Supabase, per signed-in
   account, behind the live access gate): questions from the real bank, answers graded on the server, exams built and scored on
   the server, mastery / streak / study time / mistakes stored there. This file only forwards the app's calls and keeps a read-only
   mirror (CaspierData.state) so the modules that read the learner model synchronously see the real data.
   The offline preview build uses the demo data layer instead; the online build never contains it (app/build.mjs swaps the file).
   No DOM, no HTML, no secrets: requests go through CaspierAccount.request (same origin, HttpOnly cookie, CSRF header).
   ========================================================================== */
(function (root) {
  'use strict';
  var LETTERS = ['الف', 'ب', 'ج', 'د'];
  function fresh() {
    return { name: '', subject: 'کنکور تجربی', examDateISO: null, streak: { current: 0, best: 0 }, studyMinutes: 0, studySec: 0, attempts: 0, correct: 0,
      mastery: {}, trend: [], misses: {}, calib: { sure: { total: 0, correct: 0 }, think: { total: 0, correct: 0 }, guess: { total: 0, correct: 0 } },
      lastDay: null, history: {}, activity: {}, provenance: { seeded: false, seedAttempts: 0, liveAttempts: 0, since: null }, exams: { count: 0, lastPct: null }, adaptive: null };
  }
  var S = fresh();          // the SAME object for the whole session: modules may keep a reference to it
  var BANK = [];            // questions this account has already answered (with their explanation), newest last
  var TOPICS = [];          // chapter titles in the student's scope
  var ALL_TOPICS = [], SUBJECTS = {};   // every chapter {subject, grade, title} + subject key → Persian name (the practice picker)
  var TRUST = Object.freeze({ mode: 'server', authoritativeGrading: true, authoritativeAttempts: true, authoritativeIdentity: true });

  function adopt(st) {
    if (!st || typeof st !== 'object' || Array.isArray(st)) return;
    Object.keys(S).forEach(function (k) { if (!(k in st)) delete S[k]; });
    Object.keys(st).forEach(function (k) { if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') S[k] = st[k]; });
    if (!S.provenance) S.provenance = { seeded: false, seedAttempts: 0, liveAttempts: S.attempts || 0, since: null };
    S.adaptive = null;
  }
  function remember(q) {
    if (!q || !q.bankId) return;
    for (var i = 0; i < BANK.length; i++) if (BANK[i].id === q.bankId) { BANK.splice(i, 1); break; }
    BANK.push({ id: q.bankId, topic: q.topic, conceptTag: q.conceptTag, difficulty: q.difficulty, questionText: q.questionText,
      options: (q.options || []).map(function (o) { return { letter: o.letter, text: o.text }; }), correctLetter: q.correctLetter,
      reasoning: q.reasoning || '', whyTempting: q.whyTempting || '', mistakeKind: q.mistakeKind || 'conceptual' });
    if (BANK.length > 300) BANK.shift();
  }

  /* ------------------------------------------------------------ transport */
  function account() { return root.CaspierAccount || null; }
  var accountReady = null;
  function waitAccount() {                     /* account.js loads after the app; the CSRF token arrives with its first /api/me */
    if (accountReady) return accountReady;
    accountReady = new Promise(function (resolve) {
      var t0 = Date.now();
      (function poll() {
        var A = account();
        if (A && A.phase !== 'loading') return resolve(A);
        if (Date.now() - t0 > 20000) return resolve(A);
        setTimeout(poll, 80);
      })();
    });
    return accountReady;
  }
  function failure(res) {
    var b = (res && res.body) || {}, e = new Error(b.error || ('http_' + (res ? res.status : 0)));
    e.code = b.error || null; e.status = res ? res.status : 0;
    e.userMessage = typeof b.message === 'string' && b.message.length < 400 ? b.message
      : e.status === 0 ? 'به سرور وصل نشدیم. اینترنتت را بررسی کن و دوباره امتحان کن.'
        : b.error === 'not_approved' ? 'دسترسی این حساب به پلتفرم فعال نیست.'
          : b.error === 'unauthenticated' ? 'نشستت تمام شده؛ مینی‌اپ را ببند و دوباره باز کن.'
            : b.error === 'rate_limited' ? 'چند درخواست پشت‌سر هم فرستادی؛ کمی بعد دوباره امتحان کن.'
              : 'الان انجام نشد؛ کمی بعد دوباره امتحان کن.';
    return e;
  }
  function req(method, path, body, ms) {
    return waitAccount().then(function (A) {
      if (!A || typeof A.request !== 'function') throw failure({ status: 0, body: {} });
      return A.request(method, path, body, ms || 30000);
    }).then(function (res) {
      if (res && res.ok) return res.body;
      throw failure(res);
    });
  }
  function strip(r) { if (r && typeof r === 'object') { delete r.ok; delete r.state; } return r; }

  /* ------------------------------------------------------------ the concept map, from the real per-concept history */
  function adaptiveView() {
    var byTopic = {}, h = S.history || {}, m = S.misses || {};
    Object.keys(h).forEach(function (c) {
      var x = h[c]; if (!x || !x.attempts) return;
      var t = x.topic || '—', mi = m[c];
      (byTopic[t] = byTopic[t] || []).push({ id: c, mastery: Math.round((x.correct || 0) / x.attempts * 100), uncertainty: Math.min(30, Math.round(40 / Math.sqrt(x.attempts))),
        evidence: x.attempts, prerequisites: [],
        misconceptions: mi && !mi.resolved && mi.miss >= 2 ? [{ status: mi.miss >= 3 ? 'active' : 'suspected', description: 'اشتباه تکراری روی «' + c + '»', evidence: mi.miss }] : [] });
    });
    var graph = Object.keys(byTopic).map(function (t) { return { topic: t, liveMastery: typeof S.mastery[t] === 'number' ? S.mastery[t] : null, concepts: byTopic[t] }; });
    var n = S.attempts || 0, items = [], practice = [];
    Object.keys(S.mastery || {}).forEach(function (t) {
      var v = S.mastery[t]; if (typeof v !== 'number') return;
      var ev = (byTopic[t] || []).reduce(function (s, c) { return s + c.evidence; }, 0);
      if (ev < 3) return;
      if (v >= 75) items.push({ kind: 'strength', text: '«' + t + '» را خوب بلدی (' + v + '٪)', evidence: ev });
      else if (v <= 45) { items.push({ kind: 'weakness', text: '«' + t + '» هنوز پایه‌ی محکمی ندارد (' + v + '٪)', evidence: ev }); practice.push('تمرین «' + t + '»'); }
    });
    var su = S.calib && S.calib.sure, overall = n ? Math.round((S.correct || 0) / n * 100) : null;
    if (su && su.total >= 4 && overall !== null && overall - Math.round(su.correct / su.total * 100) >= 6) items.push({ kind: 'pattern', text: 'وقتی «مطمئن» می‌زنی، دقتت از میانگینت کمتر است؛ قبل از ثبت یک بار دیگر بخوان.', evidence: su.total });
    return { engine: 'server', graph: graph, profile: { ready: n >= 8, need: Math.max(0, 8 - n), attempts: n, items: items.slice(0, 6), practice: practice.slice(0, 3) },
      liveAttempts: n, persistence: 'server', pathway: null };
  }

  /* ------------------------------------------------------------ the app's calls → the server */
  var ROUTES = [
    [/^\/api\/home\//, function () { return req('GET', '/api/learn/home').then(function (r) { adopt(r.state); return strip(r); }); }],
    [/^\/api\/progress\//, function () { return req('GET', '/api/learn/progress').then(strip); }],
    [/^\/api\/mistakes\//, function () { return req('GET', '/api/learn/mistakes').then(strip); }],
    [/^\/api\/session\/question$/, function (b) {
      /* an empty chapter is written + double-checked on the server first (can take ~a minute): wait up to 90 s */
      return req('POST', '/api/learn/question', { topic: b && b.topic || undefined, concept: b && b.concept || undefined, subject: b && b.subject || undefined }, 90000).then(strip); }],
    [/^\/api\/session\/answer$/, function (b) {
      return req('POST', '/api/learn/answer', { questionId: b && b.questionId, pickedLetter: b && b.pickedLetter, confidence: b && b.confidence, elapsedMs: b && b.elapsedMs })
        .then(function (r) { adopt(r.state); remember(r.question); delete r.question; return strip(r); }); }],
    [/^\/api\/session\/correct-mistake$/, function (b) { return req('POST', '/api/learn/correct-mistake', { conceptTag: b && b.conceptTag, category: b && b.category }).then(strip); }],
    [/^\/api\/coach$/, function (b) {
      return req('POST', '/api/learn/coach', { mode: b && b.mode || 'ask', message: b && b.message || '', history: b && Array.isArray(b.history) ? b.history.slice(-12) : [] }, 40000).then(strip); }],
    [/^\/api\/profile\/name$/, function (b) { return req('POST', '/api/learn/profile/name', { name: b && b.name }).then(function (r) { S.name = r.name; return strip(r); }); }],
    [/^\/api\/profile\/exam-goal$/, function (b) {
      return req('POST', '/api/learn/profile/exam-goal', { subject: b && b.subject, examDateISO: b && b.examDateISO }).then(function (r) { S.subject = r.subject; S.examDateISO = r.examDateISO; return strip(r); }); }],
    [/^\/api\/adaptive\/state$/, function () { return Promise.resolve(adaptiveView()); }],
    [/^\/api\/adaptive\/context$/, function () { return Promise.resolve(null); }],
    [/^\/api\/adaptive\/decision$/, function () { var e = new Error('adaptive engine is not part of the online build'); e.code = 'UNAVAILABLE'; return Promise.reject(e); }]
  ];
  function call(path, body) {
    var clean = String(path).split('?')[0];
    for (var i = 0; i < ROUTES.length; i++) if (ROUTES[i][0].test(clean)) return ROUTES[i][1](body);
    return Promise.reject(new Error('no route for ' + clean));
  }
  function examStart(n, minutes) { return req('POST', '/api/learn/exam/start', { count: n, minutes: minutes }, 90000).then(strip); }
  function examSubmit(id, answers) {
    return req('POST', '/api/learn/exam/submit', { examId: id, answers: answers }, 30000).then(function (r) {
      adopt(r.state); (r.items || []).forEach(remember); return strip(r);
    });
  }
  function load() {
    return req('GET', '/api/learn/state').then(function (r) {
      adopt(r.state); TOPICS.length = 0; (r.topics || []).forEach(function (t) { if (typeof t === 'string') TOPICS.push(t); });
      ALL_TOPICS.length = 0; (Array.isArray(r.allTopics) ? r.allTopics : []).forEach(function (t) { if (t && typeof t.title === 'string' && typeof t.subject === 'string') ALL_TOPICS.push({ subject: t.subject, grade: t.grade | 0, title: t.title }); });
      if (r.subjects && typeof r.subjects === 'object') Object.keys(r.subjects).forEach(function (k) { if (typeof r.subjects[k] === 'string') SUBJECTS[k] = r.subjects[k]; });
      return S;
    });
  }

  root.CaspierData = Object.freeze({
    mode: 'online', trust: TRUST, state: S, bank: BANK, topics: TOPICS, allTopics: ALL_TOPICS, subjects: SUBJECTS, adaptiveOn: false,
    call: call, examStart: examStart, examSubmit: examSubmit, reload: load,
    previewNext: function () { return null; }, letters: LETTERS
  });
  load().catch(function () { /* the screens ask again and show their own message */ });
})(typeof window !== 'undefined' ? window : this);
