/* ============================================================================
   کاسپیر — STUDENT MEMORY  (v13.1)

   Three things the coach did not have before:

   1. CHAT HISTORY   — conversations are threads that survive a reload (CaspierStore key `chat`). The student can reopen,
                       continue or delete any thread; the open thread's last turns are the "conversation memory" the
                       online model sees, so «ساده‌تر بگو» / «ادامه بده» mean something.
   2. BEHAVIOUR      — analyze() reads the student's REAL attempt log (response time, confidence, mistake category,
      ANALYSIS         difficulty, hints, hour of day, recovery after an error, consistency) and returns only the
                       statements the data supports, each with its own n. Fewer than 6 live answers → no traits at all
                       (seed/demo numbers are never used: the account is seeded so screens are not empty).
   3. LONG-TERM      — facts the student volunteers in chat («ژنتیک رو نمی‌فهمم», «استرس دارم», «ساده‌تر توضیح بده»)
      MEMORY           are kept as counters, never as raw text (CaspierStore key `memory`), and decay (mood: 3 days).

   brief() turns 2+3 into ≤ ~900 characters of Persian for the online model. It never contains the name, e-mail,
   phone, free-text notes or chat text — only aggregates — and is only attached when Settings.onlineMemory is on.
   describe() returns the exact text so the Settings page can show the student what leaves the device.

   Classic script, no network, file://-safe. ES5 (no lookbehind: Safari < 16.4).
   ========================================================================== */
(function (root) {
  'use strict';
  var KS = root.KSafe, DAY = 864e5;
  var LIM = { threads: 30, msgs: 80, text: 1600, title: 56, ctxMsgs: 12, ctxChars: 5200, topics: 40, mood: 12 };
  var MIN_LIVE = 6;

  var threads = [], cur = null, mem = blank(), saveT = 0, ready = false;
  /* v17: listeners (chat-sync.js keeps every thread on the server too): fn('put', id) | fn('del', id) | fn('clear') */
  var hooks = [];
  function emit(type, id) { hooks.forEach(function (f) { try { f(type, id); } catch (e) {} }); }

  function blank() {
    return { v: 1, first: 0, last: 0, sessions: 0, turns: 0, pref: {}, topics: {}, struggles: {}, mood: [], goals: [], sessionsLog: [] };
  }
  function now() { return Date.now(); }
  function S() { return root.CaspierData && root.CaspierData.state ? root.CaspierData.state : null; }
  function numerals() { try { return root.Settings && root.Settings.get('numerals') === 'en' ? 'en' : 'fa'; } catch (e) { return 'fa'; } }
  function fa(n) { var s = String(n); return numerals() === 'en' ? s : s.replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[+d]; }); }
  function pct(x) { return fa(Math.round(x * 100)) + '٪'; }
  function norm(t) {
    return String(t == null ? '' : t).replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[ً-ٰٟـ]/g, '').replace(/‌/g, ' ')
      .replace(/[ \t\r\n]+/g, ' ').toLowerCase().trim();
  }
  function dayKey(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function median(a) { if (!a.length) return null; var s = a.slice().sort(function (x, y) { return x - y; }), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function setting(k, dflt) { try { var v = root.Settings && root.Settings.get(k); return v === undefined ? dflt : v; } catch (e) { return dflt; } }

  /* ----------------------------------------------------------- privacy helpers */
  function studentName() {
    var n = null; try { var s = S(); n = s && s.name; } catch (e) {}
    if (!n) { try { n = root.CaspierStore && root.CaspierStore.kv.getItem('coach_user_name'); } catch (e) {} }
    return n && String(n).trim().length >= 2 ? String(n).trim() : null;
  }
  /* what may leave the device inside a chat line: no name, e-mail, phone-like digit runs */
  function deid(t) {
    t = String(t == null ? '' : t)
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[ایمیل]')
      .replace(/[\d۰-۹٠-٩][\d۰-۹٠-٩\s\-]{7,}[\d۰-۹٠-٩]/g, '[عدد]');
    var nm = studentName();
    if (nm) { try { t = t.split(nm).join('دانش‌آموز'); } catch (e) {} }
    return t.replace(/\s+/g, ' ').trim();
  }

  /* --------------------------------------------------------------- persistence */
  function load() {
    var st = root.CaspierStore; if (!st) { ready = true; return; }
    try {
      var c = st.load('chat'); if (Array.isArray(c)) threads = c.filter(function (t) { return t && t.id && Array.isArray(t.m); });
      var m = st.load('memory'); if (m && typeof m === 'object') mem = merge(blank(), m);
    } catch (e) { /* unreadable record: start clean, never crash the app */ }
    threads.sort(function (a, b) { return b.up - a.up; });
    mem.sessions = (mem.sessions || 0) + 1; if (!mem.first) mem.first = now(); mem.last = mem.last || now();
    var t0 = threads[0];
    cur = t0 && now() - t0.up < 12 * 3600e3 ? t0.id : null;           /* resume only a conversation from the last 12 h */
    ready = true; schedule();
  }
  function merge(base, m) {
    ['first', 'last', 'sessions', 'turns'].forEach(function (k) { if (typeof m[k] === 'number' && isFinite(m[k])) base[k] = m[k]; });
    ['pref', 'topics'].forEach(function (k) { if (m[k] && typeof m[k] === 'object') Object.keys(m[k]).slice(0, LIM.topics).forEach(function (x) { if (typeof m[k][x] === 'number') base[k][x] = m[k][x]; }); });
    if (m.struggles && typeof m.struggles === 'object') Object.keys(m.struggles).slice(0, LIM.topics).forEach(function (x) { var v = m.struggles[x]; if (v && typeof v.n === 'number') base.struggles[x] = { n: v.n, at: +v.at || 0 }; });
    if (Array.isArray(m.mood)) base.mood = m.mood.filter(function (x) { return x && typeof x.k === 'string' && typeof x.at === 'number'; }).slice(-LIM.mood);
    if (Array.isArray(m.goals)) base.goals = m.goals.filter(function (x) { return x && typeof x.v === 'string'; }).slice(-4);
    if (Array.isArray(m.sessionsLog)) base.sessionsLog = m.sessionsLog.filter(function (x) { return x && typeof x.summary === 'string'; }).slice(-8);
    return base;
  }
  function schedule() { if (saveT) return; saveT = setTimeout(function () { saveT = 0; flush(); }, 450); }
  function flush() {
    var st = root.CaspierStore; if (!st) return;
    if (saveT) { clearTimeout(saveT); saveT = 0; }
    try {
      trimAll();
      var r = st.save('chat', threads);
      if (r && r.conflict) { var other = st.load('chat') || []; threads = mergeThreads(threads, other); st.save('chat', threads); }
      st.save('memory', mem);
    } catch (e) {}
  }
  function mergeThreads(a, b) {
    var by = {}; a.concat(b).forEach(function (t) { if (t && t.id && Array.isArray(t.m) && (!by[t.id] || by[t.id].up < t.up)) by[t.id] = t; });
    return Object.keys(by).map(function (k) { return by[k]; }).sort(function (x, y) { return y.up - x.up; });
  }
  function trimAll() {
    threads.sort(function (a, b) { return b.up - a.up; });
    if (threads.length > LIM.threads) threads.length = LIM.threads;
    /* the bridge allows ~1 MB per key and 2 MB in total for everything: keep chat ≤ ~340 KB by dropping the OLDEST lines first */
    var guard = 0;
    while (guard++ < 400 && threads.length && JSON.stringify(threads).length > 340000) {
      var old = threads[threads.length - 1];
      if (old.m.length > 4 && old.id !== cur) old.m.splice(0, Math.ceil(old.m.length / 2)); else threads.pop();
    }
    if (cur && !find(cur)) cur = null;
  }
  function find(id) { for (var i = 0; i < threads.length; i++) if (threads[i].id === id) return threads[i]; return null; }

  /* ------------------------------------------------------------------ threads */
  function ensureThread(firstText) {
    var t = cur && find(cur);
    if (t) return t;
    t = { id: KS.uuid(), title: String(firstText || '').replace(/\s+/g, ' ').slice(0, LIM.title) || 'گفتگوی تازه', at: now(), up: now(), m: [] };
    threads.unshift(t); cur = t.id; trimAll();
    return t;
  }
  function add(role, text, meta) {
    text = String(text == null ? '' : text).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[<>]/g, '').trim();
    if (!text) return null;
    var t = ensureThread(role === 'u' ? text : '');
    var m = { r: role === 'u' ? 'u' : 'a', t: text.slice(0, LIM.text), at: now() };
    if (meta && meta.src) m.s = String(meta.src).slice(0, 40);
    t.m.push(m);
    if (t.m.length > LIM.msgs) t.m.splice(0, t.m.length - LIM.msgs);
    t.up = now();
    if (m.r === 'u') { if (t.title === 'گفتگوی تازه') t.title = text.replace(/\s+/g, ' ').slice(0, LIM.title); learn(text); mem.turns++; mem.last = now(); }
    schedule(); emit('put', t.id);
    return m;
  }
  function list() {
    return threads.map(function (t) { return { id: t.id, title: t.title, at: t.at, up: t.up, n: t.m.length, current: t.id === cur }; });
  }
  function open(id) { var t = find(id); if (!t) return null; cur = t.id; schedule(); return t.m.map(function (m) { return { r: m.r, t: m.t, s: m.s || '', at: m.at }; }); }
  function newThread() { cur = null; }
  function remove(id) { var gone = find(id); threads = threads.filter(function (t) { return t.id !== id; }); if (cur === id) cur = null; flush(); emit('del', id); return gone; }
  /* one whole thread, for the server copy (chat-sync.js) */
  function get(id) { var t = find(id); return t ? { id: t.id, title: t.title, at: t.at, up: t.up, m: t.m.map(function (m) { var o = { r: m.r, t: m.t, at: m.at }; if (m.s) o.s = m.s; return o; }) } : null; }
  /* threads from the server: the newer copy of each thread wins; nothing is announced back (it came from there) */
  function importThreads(list) {
    if (!Array.isArray(list) || !list.length) return 0;
    var n = 0, clean = list.filter(function (t) { return t && typeof t.id === 'string' && /^[0-9a-f-]{36}$/i.test(t.id) && Array.isArray(t.m); }).map(function (t) {
      return { id: t.id, title: String(t.title || 'گفتگوی تازه').slice(0, LIM.title), at: +t.at || 0, up: +t.up || 0,
        m: t.m.filter(function (m) { return m && typeof m.t === 'string' && m.t; }).slice(-LIM.msgs).map(function (m) {
          var o = { r: m.r === 'u' ? 'u' : 'a', t: String(m.t).replace(/[<>]/g, '').slice(0, LIM.text), at: +m.at || 0 }; if (typeof m.s === 'string' && m.s) o.s = m.s.slice(0, 40); return o; }) };
    });
    clean.forEach(function (t) { var have = find(t.id); if (!have || have.up < t.up) n++; });
    if (!n) return 0;
    threads = mergeThreads(threads, clean); trimAll(); schedule();
    return n;
  }
  function reinstate(t) { if (t && t.id && Array.isArray(t.m) && !find(t.id)) { threads.push(t); trimAll(); schedule(); emit('put', t.id); } }
  function currentMessages() { var t = cur && find(cur); return t ? t.m.map(function (m) { return { r: m.r, t: m.t, s: m.s || '', at: m.at }; }) : []; }
  function forgetAll() { threads = []; cur = null; mem = blank(); mem.first = now(); try { root.CaspierStore && root.CaspierStore.remove('chat'); root.CaspierStore && root.CaspierStore.remove('memory'); } catch (e) {} schedule(); emit('clear'); }

  /* The last turns of THIS thread as model messages (the question being asked now is excluded by the caller via `skipLast`). */
  function context(skipLast) {
    var t = cur && find(cur); if (!t) return [];
    var ms = t.m.slice(); if (skipLast && ms.length && ms[ms.length - 1].r === 'u') ms.pop();
    ms = ms.slice(-LIM.ctxMsgs);
    var out = [], total = 0;
    for (var i = ms.length - 1; i >= 0; i--) {
      var c = deid(ms[i].t).slice(0, ms[i].r === 'a' ? 500 : 300);
      if (!c) continue;
      total += c.length; if (total > LIM.ctxChars) break;
      out.unshift({ role: ms[i].r === 'u' ? 'user' : 'assistant', content: c });
    }
    while (out.length && out[0].role !== 'user') out.shift();
    return out;
  }

  /* -------------------------------------------------- facts learned from what the student says */
  var RX = {
    simple: /(ساده ?تر|راحت ?تر|ساده بگو|ساده توضیح|مثل بچه)/, example: /(مثال|نمونه)/, short: /(خلاصه|کوتاه|مختصر)/,
    deep: /(کامل ?تر|بیشتر توضیح|دقیق ?تر|مفصل|عمیق)/, step: /(قدم به قدم|مرحله به مرحله|گام به گام)/,
    stress: /(استرس|اضطراب|می ?ترسم|نگرانم|دلشوره)/, tired: /(خسته|بی ?حوصله|خوابم|کلافه|داغونم)/,
    low: /(ناامید|نمی ?تونم|بی ?انگیزه|دلم نمی ?خواد|حالم بد|دیگه نمی ?کشم)/, happy: /(خوشحال|عالی بود|دمت گرم|بهتر شدم)/,
    struggle: /(نمی ?فهمم|نفهمیدم|گیج|سخته|سخت می ?شه|مشکل دارم|بلد نیستم|یادم نمی ?مونه|قاطی)/,
    goal: /(کنکور|المپیاد|امتحان نهایی|نهایی|امتحان)\s*([^\s،.؟?!]+)?/
  };
  function topicVocabulary() {
    var v = [], s = S(); if (!s) return v;
    try { Object.keys(s.mastery || {}).forEach(function (k) { v.push(k); }); } catch (e) {}
    try { var cs = s.adaptive && s.adaptive.concepts; if (cs) Object.keys(cs).forEach(function (k) { v.push(k); }); } catch (e) {}
    return v;
  }
  function learn(text) {
    var t = norm(text), k;
    ['simple', 'example', 'short', 'deep', 'step'].forEach(function (p) { if (RX[p].test(t)) mem.pref[p] = Math.min(999, (mem.pref[p] || 0) + 1); });
    ['stress', 'tired', 'low', 'happy'].forEach(function (m) { if (RX[m].test(t)) { mem.mood.push({ k: m, at: now() }); } });
    if (mem.mood.length > LIM.mood) mem.mood = mem.mood.slice(-LIM.mood);
    var hit = null;
    topicVocabulary().forEach(function (name) { var n = norm(name); if (n.length >= 3 && t.indexOf(n) !== -1 && (!hit || n.length > hit.length)) hit = n; });
    if (hit) {
      var key = null; topicVocabulary().forEach(function (name) { if (norm(name) === hit) key = name; });
      if (key) {
        mem.topics[key] = (mem.topics[key] || 0) + 1;
        if (RX.struggle.test(t)) { var o = mem.struggles[key] || { n: 0, at: 0 }; o.n++; o.at = now(); mem.struggles[key] = o; }
      }
    }
    var g = t.match(RX.goal);
    if (g && g[1]) { var gv = (g[1] + (g[2] ? ' ' + g[2] : '')).slice(0, 30); if (!mem.goals.some(function (x) { return x.v === gv; })) { mem.goals.push({ v: gv, at: now() }); if (mem.goals.length > 4) mem.goals.shift(); } }
    var ks = Object.keys(mem.topics); if (ks.length > LIM.topics) { ks.sort(function (a, b) { return mem.topics[a] - mem.topics[b]; }); delete mem.topics[ks[0]]; }
  }
  function recentMood() {
    var cut = now() - 3 * DAY, c = {}; mem.mood.forEach(function (m) { if (m.at >= cut) c[m.k] = (c[m.k] || 0) + 1; });
    return c;
  }
  function preference() {
    var p = mem.pref, best = null, bv = 1;
    Object.keys(p).forEach(function (k) { if (p[k] > bv || (p[k] === bv && !best)) { bv = p[k]; best = k; } });
    var FA = { simple: 'توضیح ساده‌تر', example: 'مثال‌های حل‌شده', short: 'پاسخ کوتاه و خلاصه', deep: 'توضیح کامل‌تر و دقیق‌تر', step: 'گام‌به‌گام' };
    return best && bv >= 2 ? { id: best, fa: FA[best], n: bv } : null;
  }

  /* ------------------------------------------------------------ behaviour analysis */
  var CAT_FA = {
    knowledge_gap: 'شکاف دانشی', conceptual_misunderstanding: 'بدفهمی مفهومی', prerequisite_weakness: 'ضعف پیش‌نیاز', procedural_error: 'خطای روندی',
    calculation_error: 'خطای محاسباتی', reading_error: 'بدخوانی سؤال', distractor_confusion: 'گول گزینه‌ی مشابه', careless: 'بی‌دقتی',
    time_pressure_failure: 'فشار زمان', transfer_failure: 'ناتوانی در انتقال به موقعیت تازه', multi_step_failure: 'گیر در استدلال چندمرحله‌ای'
  };
  var WINDOWS = [['بامداد', 0, 5], ['صبح', 5, 11], ['ظهر', 11, 15], ['عصر', 15, 19], ['شب', 19, 24]];
  function windowOf(h) { for (var i = 0; i < WINDOWS.length; i++) if (h >= WINDOWS[i][1] && h < WINDOWS[i][2]) return WINDOWS[i][0]; return 'شب'; }
  function acc(list) { return list.length ? list.filter(function (a) { return a.correct; }).length / list.length : null; }

  function liveAttempts() {
    var s = S(), a = s && s.adaptive && s.adaptive.attempts;
    return Array.isArray(a) ? a.filter(function (x) { return x && typeof x.correct === 'boolean' && x.mode !== 'seed' && typeof x.at === 'number'; }).sort(function (x, y) { return x.at - y.at; }) : [];
  }

  function analyze() {
    var s = S(), out = { ready: false, n: 0, need: MIN_LIVE, accuracy: null, trend: null, medianMs: null, traits: [], weak: [], strong: [], rhythm: null,
      activeDays7: 0, streak: 0, daysSince: null, exam: null, subject: null, misconceptions: [], practice: [] };
    if (!s) return out;
    out.subject = s.subject || null; out.streak = (s.streak && s.streak.current) || 0;
    if (s.examDateISO) { var d = Math.ceil((new Date(s.examDateISO) - now()) / DAY); if (isFinite(d) && d >= 0) out.exam = d; }
    var act = s.activity || {}, today = new Date();
    for (var i = 0; i < 7; i++) if (act[dayKey(new Date(today.getTime() - i * DAY))] > 0) out.activeDays7++;
    var at = liveAttempts(); out.n = at.length;
    if (at.length) out.daysSince = Math.max(0, Math.floor((now() - at[at.length - 1].at) / DAY));
    if (at.length < MIN_LIVE) { out.need = MIN_LIVE - at.length; return out; }
    out.ready = true; out.need = 0; out.accuracy = acc(at);
    var T = out.traits;
    function trait(id, tone, me, llm, n) { T.push({ id: id, tone: tone, me: me, llm: llm, n: n }); }

    /* trend: last 10 vs the 10 before */
    if (at.length >= 16) {
      var l10 = at.slice(-10), p10 = at.slice(-20, -10), dl = acc(l10) - acc(p10);
      out.trend = dl;
      if (dl >= 0.15) trait('improving', 'strength', 'در ۱۰ پاسخ اخیر نسبت به ۱۰ پاسخ قبل‌تر ' + fa(Math.round(dl * 100)) + ' واحد بهتر شده‌ای', 'در ۱۰ پاسخ اخیر ' + fa(Math.round(dl * 100)) + ' واحد بهبود داشته', 20);
      else if (dl <= -0.15) trait('declining', 'watch', 'در ۱۰ پاسخ اخیر ' + fa(Math.round(-dl * 100)) + ' واحد افت داشته‌ای', 'در ۱۰ پاسخ اخیر ' + fa(Math.round(-dl * 100)) + ' واحد افت کرده', 20);
    }
    /* speed: wrong answers that were much faster / slower than this student's own median */
    var timed = at.filter(function (a) { return typeof a.ms === 'number' && a.ms > 500 && a.ms < 30 * 60e3; });
    var med = median(timed.map(function (a) { return a.ms; }));
    out.medianMs = med;
    if (timed.length >= 8 && med) {
      var wrongT = timed.filter(function (a) { return !a.correct; });
      if (wrongT.length >= 4) {
        var fast = wrongT.filter(function (a) { return a.ms < med * 0.55; }).length, slow = wrongT.filter(function (a) { return a.ms > med * 1.6; }).length;
        if (fast / wrongT.length >= 0.5) trait('rushing', 'watch', 'بیشتر اشتباه‌هایت در پاسخ‌های خیلی سریع‌اند (' + fa(fast) + ' از ' + fa(wrongT.length) + ')', 'بیشتر اشتباه‌هایش در پاسخ‌های خیلی سریع است؛ عجله می‌کند', wrongT.length);
        else if (slow / wrongT.length >= 0.5) trait('hesitant', 'watch', 'روی چند سؤال خیلی مکث می‌کنی و باز هم غلط می‌زنی (' + fa(slow) + ' از ' + fa(wrongT.length) + ')', 'روی سؤال‌ها زیاد مکث می‌کند و باز هم اشتباه می‌کند؛ احتمالاً تردید یا شکاف دانشی', wrongT.length);
      }
    }
    /* confidence vs. reality */
    var sure = at.filter(function (a) { return typeof a.conf === 'number' && a.conf >= 0.85; }), guess = at.filter(function (a) { return typeof a.conf === 'number' && a.conf <= 0.25; });
    if (sure.length >= 5 && acc(sure) < 0.65) trait('overconfident', 'watch', 'وقتی «خیلی مطمئنم» می‌زنی فقط ' + pct(acc(sure)) + ' درست می‌شود (' + fa(sure.length) + ' پاسخ)', 'وقتی خیلی مطمئن است فقط ' + pct(acc(sure)) + ' درست می‌زند؛ بیش‌اعتماد', sure.length);
    else if (sure.length >= 5 && acc(sure) >= 0.85) trait('calibrated', 'strength', 'وقتی مطمئنی، ' + pct(acc(sure)) + ' درست می‌زنی؛ اطمینانت قابل‌اعتماد است', 'اطمینانش با نتیجه هم‌خوان است', sure.length);
    if (guess.length >= 5 && acc(guess) >= 0.6) trait('underconfident', 'info', 'وقتی «حدس می‌زنم» می‌گویی ' + pct(acc(guess)) + ' درست می‌شود؛ بیشتر از آنچه فکر می‌کنی بلدی', 'کم‌اعتماد است؛ حدس‌هایش ' + pct(acc(guess)) + ' درست است', guess.length);
    /* what kind of mistake dominates */
    var wrong = at.filter(function (a) { return !a.correct; }), cats = {};
    wrong.forEach(function (a) { if (CAT_FA[a.category]) cats[a.category] = (cats[a.category] || 0) + 1; });
    var top = Object.keys(cats).sort(function (a, b) { return cats[b] - cats[a]; })[0];
    if (wrong.length >= 4 && top && cats[top] / wrong.length >= 0.4) trait('cat:' + top, 'watch', 'بیشترین نوع اشتباهت «' + CAT_FA[top] + '» است (' + fa(cats[top]) + ' از ' + fa(wrong.length) + ')', 'نوع غالب اشتباهش «' + CAT_FA[top] + '» است', wrong.length);
    /* hints */
    var hinted = at.filter(function (a) { return a.hints; });
    if (at.length >= 8 && hinted.length / at.length >= 0.35) trait('hints', 'info', 'در ' + fa(hinted.length) + ' از ' + fa(at.length) + ' پاسخ از راهنما کمک گرفته‌ای', 'به راهنما تکیه می‌کند (' + fa(hinted.length) + ' از ' + fa(at.length) + ')', at.length);
    /* difficulty */
    var easy = at.filter(function (a) { return a.difficulty === 'easy'; }), hard = at.filter(function (a) { return a.difficulty === 'hard'; });
    if (easy.length >= 3 && hard.length >= 3 && acc(easy) - acc(hard) >= 0.3) trait('hardDrop', 'info', 'سؤال‌های آسان ' + pct(acc(easy)) + ' ولی سخت‌ها ' + pct(acc(hard)) + ' درست می‌شود', 'در سؤال‌های سخت افت می‌کند (آسان ' + pct(acc(easy)) + '، سخت ' + pct(acc(hard)) + ')', easy.length + hard.length);
    /* after a mistake */
    var after = [], k;
    for (k = 1; k < at.length; k++) if (!at[k - 1].correct && at[k].at - at[k - 1].at < 30 * 60e3) after.push(at[k]);
    if (after.length >= 4) {
      var ra = acc(after);
      if (ra >= 0.65) trait('resilient', 'strength', 'بعد از یک اشتباه معمولاً سؤال بعدی را درست می‌زنی (' + pct(ra) + ')', 'بعد از اشتباه خوب برمی‌گردد (' + pct(ra) + ')', after.length);
      else if (ra <= 0.35) trait('tilt', 'watch', 'بعد از یک اشتباه، سؤال بعدی هم معمولاً غلط می‌شود (' + pct(ra) + ' درست)؛ یک مکث کوتاه کمک می‌کند', 'بعد از یک اشتباه افت زنجیره‌ای دارد (' + pct(ra) + ' درست)', after.length);
    }
    /* when */
    if (at.length >= 10) {
      var byW = {}; at.forEach(function (a) { var w = windowOf(new Date(a.at).getHours()); (byW[w] = byW[w] || []).push(a); });
      var main = Object.keys(byW).sort(function (a, b) { return byW[b].length - byW[a].length; })[0];
      if (byW[main].length / at.length >= 0.5) {
        out.rhythm = { main: main, share: byW[main].length / at.length, n: at.length };
        trait('rhythm', 'info', 'بیشتر پاسخ‌هایت در «' + main + '» ثبت شده (' + pct(byW[main].length / at.length) + ')', 'بیشتر در «' + main + '» تمرین می‌کند', at.length);
      }
      var best = Object.keys(byW).filter(function (w) { return byW[w].length >= 4; }).sort(function (a, b) { return acc(byW[b]) - acc(byW[a]); })[0];
      if (best && acc(byW[best]) - out.accuracy >= 0.15) trait('bestTime', 'strength', 'دقتت در «' + best + '» بهتر است (' + pct(acc(byW[best])) + ' در برابر ' + pct(out.accuracy) + ' کلی)', 'در «' + best + '» دقیق‌تر است (' + pct(acc(byW[best])) + ')', byW[best].length);
    }
    /* consistency */
    if (out.activeDays7 >= 5) trait('consistent', 'strength', fa(out.activeDays7) + ' روز از ۷ روز اخیر تمرین کرده‌ای', 'منظم است (' + fa(out.activeDays7) + ' از ۷ روز اخیر فعال)', 7);
    else if (out.activeDays7 <= 1 && out.exam != null && out.exam <= 60) trait('irregular', 'watch', 'فقط ' + fa(out.activeDays7) + ' روز از ۷ روز اخیر تمرین کرده‌ای و ' + fa(out.exam) + ' روز تا آزمون مانده', 'نامنظم تمرین می‌کند و آزمون نزدیک است', 7);
    if (out.daysSince >= 3) trait('returning', 'info', fa(out.daysSince) + ' روز از آخرین تمرینت گذشته؛ بهتر است با مرور سبک شروع کنی', 'چند روز تمرین نکرده؛ بازگشت', 1);
    /* topics from the real attempt log */
    var byT = {}; at.forEach(function (a) { if (a.topic) (byT[a.topic] = byT[a.topic] || []).push(a); });
    var tl = Object.keys(byT).filter(function (t) { return byT[t].length >= 3; }).map(function (t) { return { t: t, acc: acc(byT[t]), n: byT[t].length }; });
    tl.sort(function (a, b) { return a.acc - b.acc; });
    out.weak = tl.filter(function (x) { return x.acc < 0.6; }).slice(0, 3);
    out.strong = tl.filter(function (x) { return x.acc >= 0.8; }).slice(-2).reverse();
    /* active misconceptions (the adaptive engine's own evidence) */
    try {
      var ms = s.adaptive && s.adaptive.misconceptions;
      if (ms) out.misconceptions = Object.keys(ms).map(function (k) { return ms[k]; }).filter(function (h) { return h && !h.resolvedAt && h.description; })
        .sort(function (a, b) { return (b.confidence || 0) - (a.confidence || 0); }).slice(0, 2).map(function (h) { return { text: String(h.description).slice(0, 90), concept: h.conceptId || '' }; });
    } catch (e) {}
    /* what to do about it */
    var has = function (id) { return T.some(function (x) { return x.id === id; }); };
    if (has('rushing')) out.practice.push('قبل از انتخاب گزینه، صورت سؤال را یک بار کامل بخوان');
    if (has('hesitant')) out.practice.push('اگر بعد از یک دقیقه گیر کردی، گزینه‌های غلط را حذف کن و برو جلو');
    if (has('overconfident')) out.practice.push('روی گزینه‌ای که «خیلی مطمئنم» می‌زنی، یک لحظه دلیلش را بگو');
    if (has('underconfident')) out.practice.push('به اولین حدس آگاهانه‌ات بیشتر اعتماد کن');
    if (has('tilt')) out.practice.push('بعد از هر اشتباه یک نفس عمیق و بعد سؤال بعدی');
    if (has('hardDrop')) out.practice.push('سختی را پله‌پله بالا ببر، نه یکباره');
    if (has('hints')) out.practice.push('اول خودت یک بار تلاش کن، بعد راهنما');
    if (T.some(function (x) { return /^cat:(careless|reading_error)/.test(x.id); })) out.practice.push('پاسخت را قبل از ثبت یک بار مرور کن');
    if (T.some(function (x) { return /^cat:(conceptual|knowledge|prerequisite)/.test(x.id); })) out.practice.push('اول مفهوم را با یک مثال حل‌شده ببین، بعد تمرین');
    if (out.weak[0]) out.practice.push('«' + out.weak[0].t + '» را این هفته در جلسه‌های کوتاه تکرار کن');
    return out;
  }

  /* ------------------------------------------------------------------ outputs */
  /* ≤ ~900 chars, third person, aggregates only: this is the exact text the online model receives (never the name or chat text). */
  function brief() {
    var a = analyze(), L = [];
    var head = 'دانش‌آموزی که با او گفتگو می‌کنی';
    if (a.subject) head += ' (درس: ' + a.subject + (a.exam != null ? '، ' + fa(a.exam) + ' روز تا آزمون' : '') + ')';
    L.push(head + '.');
    if (!a.ready) L.push('داده‌ی رفتاری کافی نیست (' + fa(a.n) + ' پاسخ ثبت‌شده)؛ چیزی درباره‌ی الگوهای او فرض نکن.');
    else {
      L.push(fa(a.n) + ' پاسخ ثبت‌شده؛ دقت کلی ' + pct(a.accuracy) + (a.trend != null ? (a.trend >= 0.15 ? '، رو به بهبود' : a.trend <= -0.15 ? '، رو به افت' : '، تقریباً ثابت') : '') + '.');
      if (a.weak.length) L.push('مباحث ضعیف: ' + a.weak.map(function (w) { return w.t + ' ' + pct(w.acc); }).join('، ') + '.');
      if (a.strong.length) L.push('مباحث قوی: ' + a.strong.map(function (w) { return w.t + ' ' + pct(w.acc); }).join('، ') + '.');
      if (a.misconceptions.length) L.push('بدفهمی فعال: ' + a.misconceptions.map(function (m) { return m.text; }).join('؛ ') + '.');
      if (a.traits.length) L.push('الگوها: ' + a.traits.slice(0, 5).map(function (t) { return t.llm; }).join('؛ ') + '.');
    }
    var p = preference(); if (p) L.push('ترجیح گفتگو: ' + p.fa + '.');
    var mo = recentMood(), mk = Object.keys(mo);
    if (mk.length) {
      var MF = { stress: 'استرس', tired: 'خستگی', low: 'ناامیدی/بی‌انگیزگی', happy: 'حال خوب' };
      L.push('در ۳ روز اخیر از ' + mk.map(function (k) { return MF[k]; }).join(' و ') + ' گفته است.');
    }
    var st = Object.keys(mem.struggles).filter(function (k) { return mem.struggles[k].n >= 1 && now() - mem.struggles[k].at < 14 * DAY; }).slice(0, 2);
    if (st.length) L.push('خودش گفته در «' + st.join('» و «') + '» مشکل دارد.');
    var tp = Object.keys(mem.topics).sort(function (x, y) { return mem.topics[y] - mem.topics[x]; }).slice(0, 3);
    if (tp.length) L.push('موضوع‌های پرسیده‌شده: ' + tp.join('، ') + '.');
    if (Array.isArray(mem.sessionsLog) && mem.sessionsLog.length) {
      var lastS = mem.sessionsLog[mem.sessionsLog.length - 1];
      if (lastS && lastS.summary) L.push('آخرین جلسه: ' + deid(lastS.summary).slice(0, 120));
    }
    return L.join('\n').slice(0, 1000);
  }
  function describe() { return brief(); }
  /* what is attached to an online question — nothing at all when the student switched the feature off */
  function forModel() {
    if (setting('onlineMemory', true) === false) return {};
    return { history: context(true), brief: brief() };
  }

  /* The coach's own spoken analysis (deterministic; every line carries its n). */
  function report() {
    var a = analyze(), o = [];
    if (!a.ready) {
      return 'برای تحلیل رفتارت هنوز داده‌ی واقعی کافی نیست: ' + fa(a.n) + ' پاسخ ثبت شده و حداقل ' + fa(MIN_LIVE) + ' لازم است. ' +
        'عددهای نمونه‌ی اولیه را وارد تحلیل نمی‌کنم، چون مال تو نیستند. چند سؤال تمرین کن و دوباره بپرس.';
    }
    o.push('تحلیل رفتار تو، فقط از ' + fa(a.n) + ' پاسخ واقعی خودت:');
    o.push('• دقت کلی ' + pct(a.accuracy) + (a.trend != null ? (a.trend >= 0.15 ? ' و رو به بهبود' : a.trend <= -0.15 ? ' و رو به افت' : ' و تقریباً ثابت') : ''));
    var good = a.traits.filter(function (t) { return t.tone === 'strength'; }), watch = a.traits.filter(function (t) { return t.tone === 'watch'; }), info = a.traits.filter(function (t) { return t.tone === 'info'; });
    if (good.length) o.push('\nنقاط قوت\n' + good.map(function (t) { return '• ' + t.me; }).join('\n'));
    if (watch.length) o.push('\nجاهایی که باید حواست باشد\n' + watch.map(function (t) { return '• ' + t.me; }).join('\n'));
    if (info.length) o.push('\nالگوها و ریتم\n' + info.map(function (t) { return '• ' + t.me; }).join('\n'));
    if (a.weak.length) o.push('\nمباحث ضعیف‌تر (از پاسخ‌های خودت)\n' + a.weak.map(function (w) { return '• ' + w.t + ': ' + pct(w.acc) + ' از ' + fa(w.n) + ' پاسخ'; }).join('\n'));
    if (a.misconceptions.length) o.push('\nبدفهمی‌هایی که موتور تطبیقی دیده\n' + a.misconceptions.map(function (m) { return '• ' + m.text; }).join('\n'));
    var p = preference(); if (p) o.push('\nیادم هست که معمولاً «' + p.fa + '» می‌خواهی.');
    if (a.practice.length) o.push('\nپیشنهاد من\n' + a.practice.slice(0, 4).map(function (x) { return '• ' + x; }).join('\n'));
    if (!a.traits.length && !a.weak.length) o.push('\nهنوز الگوی معناداری بیرون نیامده؛ با ادامه‌ی تمرین دقیق‌تر می‌شود.');
    return o.join('\n');
  }
  function isSelfAnalysisQ(text) {
    var t = norm(text);
    return /(رفتار|الگو|سبک|عادت|نقاط? (قوت|ضعف)|طرز)/.test(t) && /(من|منو|خودم|درس خوندن|مطالعه|تمرین|یادگیری|ازم)/.test(t) && !/(حیوان|جامعه|ژنتیک|سلول|گیاه)/.test(t)
      || /(تحلیل|بررسی) (کن|کنی|بکن).*(خودم|من|عملکرد|درس)/.test(t) || /(چطور|چجوری) درس می ?خونم/.test(t) || /منو بشناس|من رو بشناس|منو تحلیل|من رو تحلیل/.test(t);
  }

  /* a welcome line that proves the coach remembers — built only from real stored facts, null when there is nothing true to say */
  function greeting() {
    var a = analyze(), parts = [], chips = [], prevId = null;
    var prev = null; for (var i = 0; i < threads.length; i++) if (threads[i].id !== cur && threads[i].m.length >= 2) { prev = threads[i]; break; }
    var mo = recentMood();
    if (prev && now() - prev.up < 5 * DAY) {
      var when = now() - prev.up < DAY ? 'قبلاً' : fa(Math.max(1, Math.round((now() - prev.up) / DAY))) + ' روز پیش';
      parts.push('خوش برگشتی! ' + when + ' درباره‌ی «' + prev.title.slice(0, 40) + '» حرف زده بودیم.');
      chips.push('ادامه‌ی همان گفتگو'); prevId = prev.id;
    }
    if ((mo.stress || mo.low || mo.tired) && parts.length < 2) { parts.push('دفعه‌ی قبل گفتی کمی ' + (mo.stress ? 'استرس' : mo.low ? 'بی‌انگیزگی' : 'خستگی') + ' داری؛ امروز با یک قدم کوچک شروع کنیم؟'); chips.push('یه تمرین سبک بده'); }
    if (a.ready && a.weak[0] && parts.length < 2) { parts.push('طبق پاسخ‌های واقعی‌ات، «' + a.weak[0].t + '» الان بیشتر از بقیه نیاز به کار دارد.'); chips.push('«' + a.weak[0].t + '» رو توضیح بده'); }
    else if (a.daysSince >= 3 && parts.length < 2) { parts.push(fa(a.daysSince) + ' روز تمرین نکرده‌ای؛ با یک مرور سبک برگردیم؟'); chips.push('برنامه بریز'); }
    if (a.ready && a.traits.length) chips.push('رفتار من رو تحلیل کن');
    return parts.length ? { text: parts.join('\n'), chips: chips.slice(0, 3), prevId: prevId } : null;
  }

  function recordSessionSummary(info) {
    if (!info || typeof info !== 'object') return null;
    var kind = String(info.kind || 'practice').slice(0, 16);
    var topic = deid(String(info.topic || '').slice(0, 40));
    var parts = [];
    if (typeof info.attempts === 'number' && info.attempts > 0) {
      var ok = typeof info.correct === 'number' ? Math.max(0, Math.min(info.attempts, info.correct)) : null;
      parts.push(fa(info.attempts) + ' سؤال' + (ok !== null ? ' (دقت ' + pct(ok / info.attempts) + ')' : ''));
    }
    if (typeof info.durationMin === 'number' && info.durationMin > 0) parts.push(fa(Math.round(info.durationMin)) + ' دقیقه');
    if (info.mistakeTop && CAT_FA[info.mistakeTop]) parts.push('خطای غالب: ' + CAT_FA[info.mistakeTop]);
    var summary = (topic ? topic + ': ' : '') + (parts.join(' • ') || 'انجام شد');
    if (!Array.isArray(mem.sessionsLog)) mem.sessionsLog = [];
    mem.sessionsLog.push({ kind: kind, summary: summary.slice(0, 140), at: now() });
    if (mem.sessionsLog.length > 8) mem.sessionsLog = mem.sessionsLog.slice(-8);
    schedule();
    return mem.sessionsLog[mem.sessionsLog.length - 1];
  }
  function vaultSummary() {
    return {
      analysis: analyze(),
      preference: preference(),
      recentMood: recentMood(),
      goals: (mem.goals || []).slice(),
      sessionsLog: (mem.sessionsLog || []).slice(),
      brief: brief()
    };
  }
  function snapshot() {
    return { threads: threads.length, current: cur, turns: mem.turns, sessions: mem.sessions, topics: Object.keys(mem.topics).length, moods: mem.mood.length,
      prefs: Object.keys(mem.pref).length, goals: mem.goals.length };
  }

  load();
  try {
    root.addEventListener('pagehide', flush);
    root.document.addEventListener('visibilitychange', function () { if (root.document.hidden) flush(); });
  } catch (e) {}

  root.CaspierMemory = {
    add: add, list: list, open: open, newThread: newThread, remove: remove, currentMessages: currentMessages, context: context,
    analyze: analyze, brief: brief, describe: describe, forModel: forModel, report: report, isSelfAnalysisQ: isSelfAnalysisQ, greeting: greeting,
    preference: preference, forgetAll: forgetAll, reinstate: reinstate, flush: flush, snapshot: snapshot, recordSessionSummary: recordSessionSummary, vaultSummary: vaultSummary,
    get: get, importThreads: importThreads, onChange: function (fn) { if (typeof fn === 'function') hooks.push(fn); },
    get ready() { return ready; }, get currentId() { return cur; },
    _test: { reload: function () { threads = []; cur = null; mem = blank(); load(); }, mem: function () { return mem; } }
  };
})(typeof window !== 'undefined' ? window : this);
