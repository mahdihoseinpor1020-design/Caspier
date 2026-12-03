/* v13.2 — Panel sync: keeps the small "panel" (tasks, daily goal, exam date, progress summary) of a signed-in, approved account
   in step with the Telegram bot, so what you tick in Caspier is what the bot shows — and the other way round.

   • Inert unless the account module exists (online build). The offline/standalone Caspier never loads any of this.
   • It never touches the learning logic: it READS progress, and WRITES only the three things a person can already change by hand
     (tasks through CaspierStore, the daily goal through the same key the settings screen uses, the exam date through the same endpoint).
   • Conflict rule, the same one the server uses: per task / per field, the newest edit wins; a deletion is a task with a "gone" flag.
   • It remembers what it last agreed on with the server in one device-local note ('panel-meta'): that is how it knows what YOU changed
     since then (and may send) and what only the bot changed (and may take). Nothing is sent that you did not change, except the progress
     summary, which is the point of the panel. The note records which account it belongs to; after signing in to ANOTHER account on the same
     device, existing local tasks are not pushed into it.
   • Any failure is swallowed and retried later; the app never waits for it. */
(function (root) {
  'use strict';
  var A = root.CaspierAccount, St = root.CaspierStore, K = root.KSafe;
  if (!A || !St || !K || typeof A.request !== 'function') return;
  var D = root.document || null;

  var KEY = 'panel-meta', TOMB = 30 * 86400000, MAX_LIVE = 100;
  var POLL = 8000, PULL_EVERY = 45000, STATS_EVERY = 60000, MIN_GAP = 3000, BACKOFF = 5 * 60000;
  var running = false, queued = false, lastRun = 0, lastPull = 0, blockedUntil = 0;
  var info = { lastOk: 0, lastError: '', applied: 0 };

  /* ---------------------------------------------------------------- small helpers */
  function now() { return Date.now(); }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function intIn(v, lo, hi) { var n = typeof v === 'number' ? v : parseInt(v, 10); if (!isFinite(n)) return null; n = Math.round(n); return n < lo || n > hi ? null : n; }
  function clampInt(v, lo, hi) { var n = typeof v === 'number' ? v : parseInt(v, 10); if (!isFinite(n)) return null; return Math.min(hi, Math.max(lo, Math.round(n))); }
  function validDate(s) { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; var d = new Date(s + 'T00:00:00Z'); return isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s; }
  function tehranDate(iso) { var t = Date.parse(iso); return isFinite(t) ? new Date(t + 12600000).toISOString().slice(0, 10) : ''; }
  function newer(x, y) { return x && (!y || (x.at || 0) >= (y.at || 0)) ? x : y; }          /* same tie rule as the server: the incoming side wins */
  function hash(str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); }

  function freshMeta() { return { v: 1, owner: '', stats: '', statsAt: 0, goal: null, exam: null, tasks: {} }; }
  function readMeta() { try { var m = St.load(KEY); return isObj(m) ? m : freshMeta(); } catch (e) { return freshMeta(); } }
  function writeMeta(m) { try { St.save(KEY, m); } catch (e) { /* the next round redoes it */ } }

  /* ---------------------------------------------------------------- reading the local side */
  function localTasks() { try { return root.CaspierTasks && typeof root.CaspierTasks.list === 'function' ? root.CaspierTasks.list() : null; } catch (e) { return null; } }
  /* what can be synced: id + text (non-empty, at most 140 characters, as the server requires) + done flag */
  function syncable(raw) { return raw.map(function (x) { return { id: x.id, t: K.text(x.t, 140), d: !!x.d }; }).filter(function (x) { return x.t; }); }
  function localGoal() { try { var v = St.kv.getItem('coach_goal_minutes'); return v === null || v === undefined ? null : clampInt(v, 10, 180); } catch (e) { return null; } }
  function learner() { try { return root.CaspierData && isObj(root.CaspierData.state) ? root.CaspierData.state : null; } catch (e) { return null; } }
  /* The exam date Caspier starts with is a SEED (today + 63 days, with a time of day). A date the student typed comes from a date field and is exactly midnight UTC.
     Only the second kind counts as "set by the student". */
  function localExam() {
    var L = learner(), iso = L && typeof L.examDateISO === 'string' ? L.examDateISO : '';
    var date = tehranDate(iso); if (!validDate(date)) return null;
    return { date: date, explicit: /T00:00:00\.000Z$/.test(iso) };
  }
  function localName() { try { var n = St.kv.getItem('coach_user_name'); n = n ? K.text(n, 30) : ''; return n && n !== 'دانش‌آموز' ? n : ''; } catch (e) { return ''; } }

  function buildStats(exam) {
    var L = learner(); if (!L) return null;
    var m = isObj(L.mastery) ? L.mastery : {}, rows = [];
    Object.keys(m).forEach(function (t) { var p = Number(m[t]); if (isFinite(p)) rows.push([K.text(t, 40), Math.round(Math.min(100, Math.max(0, p)))]); });
    var weak = rows.filter(function (r) { return r[1] < 65; }).sort(function (a, b) { return a[1] - b[1]; }).slice(0, 5);
    var strong = rows.filter(function (r) { return r[1] >= 75; }).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 5);
    var attempts = clampInt(L.attempts, 0, 1e7) || 0, correct = Math.min(attempts, clampInt(L.correct, 0, 1e7) || 0);
    var st = { attempts: attempts, correct: correct, streak: clampInt(L.streak && L.streak.current, 0, 5000) || 0, best: clampInt(L.streak && L.streak.best, 0, 5000) || 0,
      minutes: clampInt(L.studyMinutes, 0, 1e7) || 0, topics: Math.min(5000, rows.length), weak: weak, strong: strong };
    var nm = localName(); if (nm) st.name = nm;
    if (exam && exam.touched && typeof L.subject === 'string' && L.subject) st.subject = K.text(L.subject, 40);     /* the subject is only meaningful once the student chose an exam */
    if (typeof L.lastDay === 'string' && validDate(L.lastDay)) st.last = L.lastDay;
    return st;
  }

  /* ---------------------------------------------------------------- one round: read → decide → write → apply */
  function plan(meta, remote, ownerChanged, firstLink, t) {
    var out = { patch: {}, meta: null, applyTasks: null, applyGoal: null, applyExam: null, bumps: 0 };
    var M = JSON.parse(JSON.stringify(meta)); M.tasks = M.tasks || {};
    var R = isObj(remote) ? remote : {}, RT = isObj(R.tasks) ? R.tasks : {};
    var baseline = ownerChanged;                         /* a different account on this device: local things are not pushed on their own */

    /* ---- tasks */
    var rawList = localTasks(), list = rawList ? syncable(rawList) : null, changedLocal = false, patchTasks = {};
    if (list) {
      var byId = {}; list.forEach(function (x) { byId[x.id] = x; });
      var ids = {}; Object.keys(byId).concat(Object.keys(M.tasks), Object.keys(RT)).forEach(function (id) { ids[id] = 1; });
      var result = rawList.slice(), live = rawList.length;
      Object.keys(ids).forEach(function (id) {
        var L = byId[id] || null, m = M.tasks[id] || null, r = RT[id] || null, w;
        var mLive = m && !m.x;
        var localChanged = false;
        if (L) { if (!m) localChanged = !baseline; else if (m.x) localChanged = false; else localChanged = m.t !== L.t || (m.d === 1) !== !!L.d; }
        else if (mLive) localChanged = true;                                              /* it was here, it is gone: the student deleted it */
        if (L && !m && baseline) { M.tasks[id] = { t: L.t, d: L.d ? 1 : 0, at: 0 }; m = M.tasks[id]; }
        if (localChanged) {
          var at = Math.max(t, ((r && r.at) || 0) + 1);
          w = L ? { t: L.t, d: L.d ? 1 : 0, at: at } : { t: '', d: 0, at: at, x: 1 };
          patchTasks[id] = w; out.bumps++;
        } else {
          w = newer(r, m);                                                                  /* nothing of ours to say: take whatever is newest */
          if (r && m && (r.at || 0) === (m.at || 0) && (r.x ? 1 : 0) === (m.x ? 1 : 0)) w = m;
        }
        if (!w) return;
        if (w.x) {
          if (L) { result = result.filter(function (x) { return x.id !== id; }); live--; changedLocal = true; }
          M.tasks[id] = { t: '', d: 0, at: w.at || 0, x: 1 };
        } else if (L) {
          var wd = w.d === 1;
          if (L.t !== w.t || !!L.d !== wd) {
            var tn = K.text(w.t, 140) || L.t;
            result = result.map(function (x) { return x.id === id ? { id: id, t: tn, d: wd } : x; }); changedLocal = true;
            M.tasks[id] = { t: tn, d: wd ? 1 : 0, at: w.at || 0 };
          } else M.tasks[id] = { t: L.t, d: L.d ? 1 : 0, at: w.at || 0 };
        } else if (w === patchTasks[id]) { /* a local deletion: the tombstone is already counted */ }
        else {                                                                              /* new from the other side */
          if (live >= MAX_LIVE) return;                                                    /* no room: leave it for later, remember nothing */
          var tx = K.text(w.t, 140); if (!tx) return;
          result.push({ id: id, t: tx, d: w.d === 1 }); live++; changedLocal = true;
          M.tasks[id] = { t: tx, d: w.d === 1 ? 1 : 0, at: w.at || 0 };
        }
        if (patchTasks[id]) M.tasks[id] = patchTasks[id].x ? { t: '', d: 0, at: patchTasks[id].at, x: 1 } : { t: patchTasks[id].t, d: patchTasks[id].d, at: patchTasks[id].at };
      });
      Object.keys(M.tasks).forEach(function (id) { var e = M.tasks[id]; if (e.x && t - (e.at || 0) > TOMB) delete M.tasks[id]; });
      if (Object.keys(patchTasks).length) out.patch.tasks = patchTasks;
      if (changedLocal) out.applyTasks = result;
    }

    /* ---- daily goal */
    var G = localGoal(), mg = M.goal, rg = isObj(R.goal) && intIn(R.goal.v, 10, 180) !== null ? { v: intIn(R.goal.v, 10, 180), at: R.goal.at || 0 } : null, gw;
    var gChanged = false;
    if (G !== null) { if (!mg) { if (baseline) { M.goal = { v: G, at: 0 }; mg = M.goal; } else gChanged = true; } else gChanged = mg.v !== G; }
    if (gChanged) { gw = { v: G, at: Math.max(t, ((rg && rg.at) || 0) + 1) }; out.patch.goal = gw; out.bumps++; }
    else gw = newer(rg, mg);
    if (gw) { M.goal = { v: gw.v, at: gw.at }; if (gw.v !== G && !gChanged) out.applyGoal = gw.v; }

    /* ---- exam date */
    var E = localExam(), me = M.exam, re = isObj(R.exam) && validDate(R.exam.v) ? { v: R.exam.v, at: R.exam.at || 0 } : null, ew, eChanged = false;
    if (E) {
      if (!me) { if (baseline || !E.explicit) { M.exam = { v: E.date, at: 0 }; me = M.exam; } else eChanged = true; }   /* the seed date is a baseline, never pushed */
      else eChanged = me.v !== E.date;
    }
    if (eChanged) { ew = { v: E.date, at: Math.max(t, ((re && re.at) || 0) + 1) }; out.patch.exam = ew; out.bumps++; }
    else ew = newer(re, me);
    if (ew) { M.exam = { v: ew.v, at: ew.at }; if (!eChanged && (!E || ew.v !== E.date) && (ew.at || 0) > 0) out.applyExam = ew.v; }

    out.examTouched = !!(M.exam && M.exam.at > 0);
    out.meta = M; out.localExam = E;
    return out;
  }

  /* Resolves {n, ok}. If any step did not land, ok is false and the caller keeps its old note, so the same plan is simply made again next time
     (writing the note anyway would make the next round believe the student had undone the other side's change). */
  function applyLocal(p) {
    var n = 0, ok = true;
    if (p.applyTasks) {
      try {
        St.load('tasks');
        var r = St.save('tasks', p.applyTasks.map(function (x) { return { id: x.id, t: x.t, d: !!x.d }; }));
        if (r && r.ok === false) ok = false; else n++;
      } catch (e) { ok = false; }
    }
    if (p.applyGoal !== null) {
      try {
        St.kv.setItem('coach_goal_minutes', String(p.applyGoal));
        if (root.Settings && typeof root.Settings.set === 'function') root.Settings.set('dailyGoal', p.applyGoal);
        if (typeof root.renderTodayCard === 'function' && root._homeData) root.renderTodayCard(root._homeData);
        n++;
      } catch (e) { ok = false; }
    }
    var pending = null;
    if (p.applyExam) {
      var L = learner();
      if (root.CaspierData && typeof root.CaspierData.call === 'function') {
        pending = root.CaspierData.call('/api/profile/exam-goal', { subject: (L && L.subject) || 'مرور عمومی', examDateISO: p.applyExam + 'T00:00:00.000Z' })
          .then(function () { n++; if (typeof root.loadHome === 'function') { try { return root.loadHome(); } catch (e) { return null; } } return null; })
          .catch(function () { ok = false; });
      } else ok = false;
    }
    return Promise.resolve(pending).then(function () { return { n: n, ok: ok }; });
  }

  function request(method, path, body) {
    return A.request(method, path, body, 15000).catch(function () { return { ok: false, status: 0, body: {} }; });
  }

  function eligible() {
    return A.phase === 'user' && A.status !== 'pending' && A.status !== 'rejected';
  }

  function round(force) {
    if (!eligible() || now() < blockedUntil) return Promise.resolve();
    if (running) { queued = true; return Promise.resolve(); }
    running = true; lastRun = now();
    return request('GET', '/api/panel').then(function (g) {
      if (!g.ok) {
        if (g.status === 403 && g.body && g.body.error === 'not_approved') { blockedUntil = now() + BACKOFF; try { A.refresh(); } catch (e) {} }
        else if (g.status === 429) blockedUntil = now() + 60000;
        info.lastError = String((g.body && g.body.error) || g.status || 'offline'); return;
      }
      lastPull = now();
      var meta = readMeta(), owner = typeof g.body.owner === 'string' ? g.body.owner : '';
      if (!/^[0-9a-f]{12}$/.test(owner)) { info.lastError = 'no_owner'; return; }
      var firstLink = !meta.owner, ownerChanged = !!meta.owner && meta.owner !== owner;
      if (ownerChanged) meta = freshMeta();
      meta.owner = owner;
      var t = now(), P = plan(meta, g.body.doc, ownerChanged, firstLink, t);
      var statsHashNow = '', statsDoc = null;
      var remoteAttempts = isObj(g.body.doc) && isObj(g.body.doc.stats) ? (g.body.doc.stats.attempts || 0) : -1;
      statsDoc = buildStats({ touched: P.examTouched });
      if (statsDoc) {
        statsHashNow = hash(JSON.stringify(statsDoc));
        if ((statsHashNow !== P.meta.stats || force) && t - P.meta.statsAt >= STATS_EVERY && statsDoc.attempts >= remoteAttempts) {
          statsDoc.at = t; P.patch.stats = statsDoc; P.meta.stats = statsHashNow; P.meta.statsAt = t;
        }
      }
      var needPut = Object.keys(P.patch).length > 0;
      var step = needPut ? request('PUT', '/api/panel', { doc: Object.assign({ v: 1 }, P.patch) }) : Promise.resolve({ ok: true, body: null });
      return step.then(function (w) {
        if (!w.ok) {                                                                        /* nothing was saved: keep the old note, redo later */
          if (w.status === 403 && w.body && w.body.error === 'not_approved') blockedUntil = now() + BACKOFF;
          info.lastError = String((w.body && w.body.error) || w.status || 'offline'); return;
        }
        return applyLocal(P).then(function (res) {
          var n = res.n;
          if (!res.ok) { info.lastError = 'apply_failed'; return; }
          writeMeta(P.meta); info.lastOk = now(); info.lastError = ''; info.applied += n;
          if (n && typeof root.showToast === 'function') { try { root.showToast('تغییرهای ربات تلگرام در کاسپیر اعمال شد', 3000); } catch (e) {} }
        });
      });
    }).catch(function (e) { info.lastError = 'error'; }).then(function () {
      running = false;
      if (queued) { queued = false; setTimeout(function () { round(false); }, MIN_GAP); }
    });
  }

  /* ---------------------------------------------------------------- when to run */
  function dirty() {                                                                      /* a cheap local check: did the student change anything we would send? */
    try {
      var meta = readMeta(); if (!meta.owner) return true;
      var raw = localTasks(), list = raw ? syncable(raw) : null, ids = {};
      if (list) {
        for (var i = 0; i < list.length; i++) { var x = list[i], m = meta.tasks[x.id]; ids[x.id] = 1; if (!m || (!m.x && (m.t !== x.t || (m.d === 1) !== !!x.d))) return true; }
        for (var id in meta.tasks) { if (!ids[id] && !meta.tasks[id].x) return true; }
      }
      var G = localGoal(); if (G !== null && (!meta.goal || meta.goal.v !== G)) return true;
      var E = localExam(); if (E && meta.exam && meta.exam.v !== E.date) return true; if (E && !meta.exam && E.explicit) return true;
      if (now() - meta.statsAt >= STATS_EVERY) { var s = buildStats({ touched: !!(meta.exam && meta.exam.at > 0) }); if (s && hash(JSON.stringify(s)) !== meta.stats) return true; }
    } catch (e) { return false; }
    return false;
  }
  function visible() { return !D || !D.hidden; }
  function tick() {
    if (!eligible() || !visible() || now() < blockedUntil) return;
    if (now() - lastRun < MIN_GAP) return;
    if (now() - lastPull >= PULL_EVERY || dirty()) round(false);
  }
  var kickT = null;
  function kick(ms) { clearTimeout(kickT); kickT = setTimeout(function () { round(false); }, ms); }          /* one pending start at a time, however many things ask for it */

  A.onChange(function () { if (eligible()) kick(1200); });
  if (D) D.addEventListener('visibilitychange', function () { if (!D.hidden && eligible() && now() - lastRun > 20000) kick(300); });
  if (root.addEventListener) root.addEventListener('online', function () { blockedUntil = 0; kick(800); });
  setInterval(tick, POLL);
  if (eligible()) kick(2500);

  root.CaspierPanelSync = Object.freeze({
    syncNow: function () { blockedUntil = 0; return round(true); },
    get lastOk() { return info.lastOk; },
    get lastError() { return info.lastError; },
    get applied() { return info.applied; }
  });
})(window);
