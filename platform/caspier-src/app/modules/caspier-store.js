
/* ============================================================================
   کاسپیر — PERSISTENCE  (phase 1)
   Before this file every bit of learning state lived in a JS object and died
   on reload: a student could lose a whole session to an accidental refresh.

   Strategy: probe localStorage for real (Safari private mode and some file://
   origins throw on setItem), fall back to an in-memory map and SAY SO via
   CaspierStore.mode. Records are versioned envelopes {v, rev, savedAt, data}.
   A save never silently overwrites a newer record written by another tab:
   if the stored rev is ahead of the rev we last read, save() refuses and
   reports a conflict so the caller can reload instead of clobbering.
   Classic script, no network, file://-safe.
   ========================================================================== */
(function (root) {
  'use strict';
  var PREFIX = 'caspier:';
  var SCHEMA = 1;
  var mem = Object.create(null);
  var known = Object.create(null);      // key -> rev we last read or wrote
  var backend = null, mode = 'memory', reason = null;

  try {
    var ls = root.localStorage, k = PREFIX + '__probe';
    ls.setItem(k, '1'); ls.removeItem(k);
    backend = ls; mode = 'local';
  } catch (e) {
    reason = (e && e.name) || 'unavailable';
  }

  function rawGet(k) {
    if (Object.prototype.hasOwnProperty.call(mem, k)) return mem[k];
    if (backend) { try { return backend.getItem(PREFIX + k); } catch (e) { return null; } }
    return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
  }
  function rawSet(k, v) {
    if (backend) {
      try { backend.setItem(PREFIX + k, v); delete mem[k]; return true; }
      catch (e) { reason = (e && e.name) || 'write-failed'; mem[k] = v; return false; } // quota: keep in memory, report it
    }
    mem[k] = v; return true;
  }
  function rawDel(k) { if (backend) { try { backend.removeItem(PREFIX + k); } catch (e) {} } delete mem[k]; }

  function readEnv(key) {
    var s = rawGet(key);
    if (!s) return null;
    try {
      var env = JSON.parse(s);
      if (!env || env.v !== SCHEMA || typeof env.rev !== 'number') return null;   // unknown schema: ignore, don't crash
      return env;
    } catch (e) { return null; }
  }

  var K = root.KSafe;
  /* v12.6 schema-specific limits: exact fields and budgets per record type, enforced on BOTH load and save.
     KSafe.clean() stays as the generic first gate; it is no longer the only one. */
  var AVATAR_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/;
  function plain(d) { return d !== null && typeof d === 'object' && !Array.isArray(d); }
  function fnum(x) { return typeof x === 'number' && isFinite(x) ? x : 0; }
  var SCHEMAS = {
    /* the optional final GPA the student typed for the rank estimate (this account only; wiped on account switch / sign-out) */
    'kv:rank_gpa': function (d) { return typeof d === 'string' && /^\d{2}(\.\d{1,2})?$/.test(d) && +d >= 10 && +d <= 20 ? d : null; },
    profile: function (d) {
      if (!plain(d)) return null; var o = {};
      if (typeof d.bio === 'string') o.bio = d.bio.slice(0, 120);
      if (d.avatar === null) o.avatar = null; else if (typeof d.avatar === 'string' && d.avatar.length <= 180000 && AVATAR_RE.test(d.avatar)) o.avatar = d.avatar;
      return o;
    },
    tasks: function (d) {
      if (!Array.isArray(d)) return null;
      return d.slice(0, 200).filter(function (t) { return plain(t) && typeof t.t === 'string' && K.isUuid(t.id); })
        .map(function (t) { return { id: t.id, t: t.t.slice(0, 200), d: t.d === true }; });
    },
    'quick-notes': function (d) {
      if (!Array.isArray(d)) return null;
      return d.slice(0, 50).filter(function (n) { return plain(n) && typeof n.text === 'string'; })
        .map(function (n) { return { text: n.text.slice(0, 2000), at: typeof n.at === 'number' && isFinite(n.at) ? n.at : 0 }; });
    },
    /* v13.1 chat history: plain text only (never markup), bounded per thread / per message / in total */
    chat: function (d) {
      if (!Array.isArray(d)) return null;
      return d.slice(0, 30).filter(function (t) { return plain(t) && K.isUuid(t.id) && Array.isArray(t.m); }).map(function (t) {
        return { id: t.id, title: String(t.title || '').slice(0, 60), at: fnum(t.at), up: fnum(t.up),
          m: t.m.slice(-80).filter(function (m) { return plain(m) && (m.r === 'u' || m.r === 'a') && typeof m.t === 'string' && m.t; }).map(function (m) {
            var o = { r: m.r, t: m.t.slice(0, 1600), at: fnum(m.at) }; if (typeof m.s === 'string') o.s = m.s.slice(0, 40); return o; }) };
      });
    },
    /* v13.1 long-term memory: counters and short labels only — no chat text, no name */
    memory: function (d) {
      if (!plain(d)) return null;
      var o = { v: 1, first: fnum(d.first), last: fnum(d.last), sessions: fnum(d.sessions), turns: fnum(d.turns), pref: {}, topics: {}, struggles: {}, mood: [], goals: [] };
      ['pref', 'topics'].forEach(function (k) { if (plain(d[k])) Object.keys(d[k]).slice(0, 40).forEach(function (x) { if (typeof d[k][x] === 'number' && isFinite(d[k][x])) o[k][x.slice(0, 60)] = d[k][x]; }); });
      if (plain(d.struggles)) Object.keys(d.struggles).slice(0, 40).forEach(function (x) { var v = d.struggles[x]; if (plain(v) && typeof v.n === 'number') o.struggles[x.slice(0, 60)] = { n: fnum(v.n), at: fnum(v.at) }; });
      if (Array.isArray(d.mood)) o.mood = d.mood.slice(-12).filter(function (x) { return plain(x) && /^(stress|tired|low|happy)$/.test(x.k); }).map(function (x) { return { k: x.k, at: fnum(x.at) }; });
      if (Array.isArray(d.goals)) o.goals = d.goals.slice(-4).filter(function (x) { return plain(x) && typeof x.v === 'string'; }).map(function (x) { return { v: x.v.slice(0, 30), at: fnum(x.at) }; });
      return o;
    },
    /* v13.2 notes of the Telegram-panel sync: what this device last agreed on with the server. Device-local; never part of a backup.
       Text is limited to 140 characters, ids must be UUIDs, at most 220 entries, so a damaged value cannot grow without bound. */
    'panel-meta': function (d) {
      if (!plain(d)) return null;
      var o = { v: 1, owner: typeof d.owner === 'string' && /^[0-9a-f]{12}$/.test(d.owner) ? d.owner : '', stats: typeof d.stats === 'string' ? d.stats.slice(0, 24) : '', statsAt: fnum(d.statsAt), goal: null, exam: null, tasks: {} };
      if (plain(d.goal) && typeof d.goal.v === 'number' && d.goal.v >= 10 && d.goal.v <= 180) o.goal = { v: Math.round(d.goal.v), at: fnum(d.goal.at) };
      if (plain(d.exam) && typeof d.exam.v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.exam.v)) o.exam = { v: d.exam.v, at: fnum(d.exam.at) };
      if (plain(d.tasks)) Object.keys(d.tasks).slice(0, 220).forEach(function (id) {
        var t = d.tasks[id]; if (!K.isUuid(id) || !plain(t)) return;
        o.tasks[id] = t.x === 1 ? { t: '', d: 0, at: fnum(t.at), x: 1 } : { t: typeof t.t === 'string' ? t.t.slice(0, 140) : '', d: t.d === 1 ? 1 : 0, at: fnum(t.at) };
      });
      return o;
    },
    /* which account the per-account records on this device belong to (a one-way 12-hex tag from the server, never an id) */
    owner: function (d) { return typeof d === 'string' && /^[0-9a-f]{12}$/.test(d) ? d : null; },
    /* v17 first-run guide: the sections whose tour this account has seen (also kept on the server) */
    tour: function (d) {
      if (!plain(d) || !Array.isArray(d.done)) return null;
      return { done: d.done.filter(function (x, i, a) { return /^(home|practice|coach|progress|profile)$/.test(x) && a.indexOf(x) === i; }), at: fnum(d.at) };
    },
    /* Offline answer queue: only the single answer endpoint and a bounded, typed payload; wiped on account change/sign-out. */
    'sync-queue': function (d) {
      if (!Array.isArray(d)) return null;
      var out = [];
      d.slice(-60).forEach(function (x) {
        if (!plain(x) || !K.isUuid(x.id) || x.path !== '/api/session/answer' || !plain(x.payload)) return;
        var p = x.payload, allowed = ['questionId', 'pickedLetter', 'confidence', 'elapsedMs', 'hintsUsed', 'sessionId'];
        if (Object.keys(p).some(function (k) { return allowed.indexOf(k) < 0; })) return;
        if (typeof p.questionId !== 'string' || typeof p.pickedLetter !== 'string' || (p.confidence != null && typeof p.confidence !== 'string') || (p.sessionId != null && typeof p.sessionId !== 'string')) return;
        var questionId = K.text(p.questionId, 80), pickedLetter = K.text(p.pickedLetter, 12);
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(questionId) || !/^[A-Za-z0-9\u0600-\u06ff]{1,12}$/.test(pickedLetter)) return;
        var confidence = p.confidence == null ? null : K.text(p.confidence, 40);
        if (confidence && confidence.length > 40) return;
        var elapsed = p.elapsedMs == null ? null : p.elapsedMs;
        if (elapsed !== null && (typeof elapsed !== 'number' || !isFinite(elapsed) || elapsed < 0 || elapsed > 3600000)) return;
        var sessionId = p.sessionId == null ? null : p.sessionId;
        if (sessionId !== null && !/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) return;
        var at = fnum(x.at);
        if (!at || at < Date.now() - 7 * 86400000 || at > Date.now() + 60000) return;
        out.push({ id: x.id, path: '/api/session/answer', payload: { questionId: questionId, pickedLetter: pickedLetter,
          confidence: confidence || null, elapsedMs: elapsed, hintsUsed: p.hintsUsed === true, sessionId: sessionId },
          retries: Math.max(0, Math.min(8, x.retries | 0)), at: at, nextAt: Math.min(Date.now() + 3600000, Math.max(0, fnum(x.nextAt))) });
      });
      return out;
    },
    settings: function (d) {
      if (!plain(d)) return null; var o = {}, n = 0;
      Object.keys(d).forEach(function (k) { var v = d[k]; if (n < 60 && /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(k) && (typeof v === 'boolean' || (typeof v === 'number' && isFinite(v)) || (typeof v === 'string' && v.length <= 24))) { o[k] = v; n++; } });
      return o;
    }
  };
  function conform(key, data) { var f = SCHEMAS[key]; return f ? f(data) : data; }
  function load(key) {
    var env = readEnv(key);
    known[key] = env ? env.rev : 0;
    return env ? conform(key, K.clean(env.data)) : null;       // never hand out raw parsed data; schema-checked
  }

  var frozen = false;
  /* Another account signed in on this device: everything that belonged to the previous account is removed and nothing more is written
     until the page reloads (a module flushing its in-memory copy on the way out must not bring the old account's data back). */
  var ACCOUNT_KEYS = ['learner-state', 'tasks', 'island-timer', 'profile', 'quick-notes', 'chat', 'memory', 'panel-meta', 'tour', 'sync-queue', 'kv:caspier_sync_queue_v1',
    'kv:coach_user_name', 'kv:coach_goal_minutes', 'kv:coach_onboarded', 'kv:rank_gpa'];
  function switchOwner(tag) {
    if (typeof tag !== 'string' || !/^[0-9a-f]{12}$/.test(tag)) return false;
    var prev = load('owner');
    if (prev === tag) return false;
    if (!prev) { save('owner', tag); return false; }          // first time this device learns its account: nothing to remove
    ACCOUNT_KEYS.forEach(function (k) { remove(k); });
    known.owner = (readEnv('owner') || { rev: 0 }).rev; save('owner', tag);
    frozen = true;
    return true;
  }

  /* Sign-out on a shared phone (one Telegram webview, several people): everything of this account leaves the device. Device settings stay. */
  function wipeAccount() {
    ACCOUNT_KEYS.concat(['owner', 'tour']).forEach(function (k) { remove(k); });
    frozen = true;
    return true;
  }

  function save(key, data) {
    if (frozen) return { ok: false, frozen: true };
    if (!K.isAllowedKey(PREFIX + key)) return { ok: false, rejected: true };   // never persist unknown keys
    data = conform(key, K.clean(data));
    if (data === null) return { ok: false, invalid: true };     // wrong shape for this key: refuse, never persist
    var cur = readEnv(key);
    var base = known[key] || 0;
    if (cur && cur.rev > base) {
      return { ok: false, conflict: true, storedRev: cur.rev, ourRev: base, storedAt: cur.savedAt };
    }
    var env = { v: SCHEMA, rev: base + 1, savedAt: Date.now(), data: data };
    var persisted = rawSet(key, JSON.stringify(env));
    known[key] = env.rev;
    return { ok: true, persisted: persisted && mode === 'local', rev: env.rev };
  }

  function remove(key) { rawDel(key); known[key] = 0; }

  /* tiny string KV with the same surface index.html already used (demoStore) */
  var kv = {
    getItem: function (k) { var v = load('kv:' + k); return v === null || v === undefined ? null : String(v); },
    setItem: function (k, v) { known['kv:' + k] = (readEnv('kv:' + k) || { rev: 0 }).rev; save('kv:' + k, String(v)); },
    removeItem: function (k) { remove('kv:' + k); }
  };

  /* One-time migration of v9 raw keys -> CaspierStore, then delete the old key.
     Everything read here is attacker-controlled (R4): parse defensively, rebuild. */
  function migrate() {
    if (!backend) return;
    function take(old) { var v = null; try { v = backend.getItem(old); } catch (e) {} return v; }
    function drop(old) { try { backend.removeItem(old); } catch (e) {} }
    var t = take('caspier_tasks');
    if (t !== null) {
      var list = [];
      try {
        var arr = JSON.parse(t);
        if (Array.isArray(arr)) arr.slice(0, 100).forEach(function (x) {
          if (!x || typeof x !== 'object') return;
          var txt = K.text(x.t, 140); if (!txt) return;
          var id = K.isUuid(x.id) ? x.id : (typeof x.id === 'number' && isFinite(x.id) ? K.uuid() : null);
          if (id) list.push({ id: id, t: txt, d: x.d === true });
        });
      } catch (e) {}
      if (list.length && rawGet('tasks') === null) save('tasks', list);
      drop('caspier_tasks');
    }
    var n = take('caspier_name');
    if (n !== null) {
      try { var nm = K.text(JSON.parse(n), 40); if (nm && rawGet('kv:coach_user_name') === null) save('kv:coach_user_name', nm); } catch (e) {}
      drop('caspier_name');
    }
    var it = take('caspier_island_timer');
    if (it !== null) {
      try { var o = JSON.parse(it); if (o && typeof o === 'object' && rawGet('island-timer') === null) save('island-timer', o); } catch (e) {}
      drop('caspier_island_timer');
    }
  }
  migrate();

  root.CaspierStore = {
    get mode() { return mode; },          // 'local' | 'memory'
    get reason() { return reason; },      // why we fell back, if we did
    get frozen() { return frozen; },      // another account took this device: the page is about to restart, nothing may sync
    schema: SCHEMA,
    load: load, save: save, remove: remove, kv: kv, switchOwner: switchOwner, wipeAccount: wipeAccount,
    wipe: function () {
      if (backend) {
        var del = [];
        for (var i = 0; i < backend.length; i++) { var k = backend.key(i); if (k && k.indexOf(PREFIX) === 0) del.push(k); }
        del.forEach(function (k) { try { backend.removeItem(k); } catch (e) {} });
      }
      mem = Object.create(null); known = Object.create(null);
    }
  };
})(typeof window !== 'undefined' ? window : this);
