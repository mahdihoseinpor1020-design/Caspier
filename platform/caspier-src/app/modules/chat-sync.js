/* ============================================================================
   کاسپیر — CHATS ON THE SERVER  (v17)

   Every conversation with کاسپیر is kept per ACCOUNT on the server (GET/PUT/DELETE /api/chats, parts/64-chats.mjs),
   so it follows the student to every device and survives a cleared Telegram webview. The device copy (student-memory.js)
   stays the fast path: this module only mirrors it.

   • On open (signed in, access approved): the newest pages are pulled and merged (the newer copy of a thread wins).
   • A changed thread is pushed ~1.5 s after the last change (one PUT per thread, the whole thread, plain text only, no audio).
   • Deleting one chat / «پاک کردن همه» deletes it on the server too.
   • Before the owner runs RUN_THIS_CHATS_IN_SUPABASE.sql the server answers 503 chats_unavailable: the module switches
     itself off for this page load and the app behaves exactly as before (chats on this device only).
   Classic script, ES5, no dependencies. Does nothing without CaspierAccount (the offline preview).
   ========================================================================== */
(function (root) {
  'use strict';
  var A = function () { return root.CaspierAccount; }, M = function () { return root.CaspierMemory; };
  var UUID = /^[0-9a-f-]{36}$/i;
  var state = 'idle';                      // idle | ready | off (server has no chats table yet / not signed in)
  var next = null, pulling = false, dirty = {}, timer = 0, booted = false, listeners = [], quiet = false;
  var ext = {}, extDirty = {};             // other chats (tutor / counselor): newest thread per kind, kept by their own screens
  var resolvePulled, pulled = new Promise(function (r) { resolvePulled = r; });
  function emit() { listeners.forEach(function (f) { try { f(state); } catch (e) {} }); }
  /* after an account switch on this phone the store is frozen until the page restarts: the previous account's threads still in
     memory must never be pulled against or pushed to the new account */
  function frozen() { var st = root.CaspierStore; return !!(st && st.frozen); }
  function signedIn() { var a = A(); return !frozen() && !!(a && a.phase === 'user' && (a.status === 'approved' || a.status === null)); }
  function req(method, path, body) { var a = A(); return a && a.request ? a.request(method, path, body, 15000) : Promise.resolve({ status: 0, ok: false, body: {} }); }
  function unavailable(r) { return r && (r.status === 503 && r.body && r.body.error === 'chats_unavailable'); }

  function pull(more) {
    if (pulling || state === 'off' || !signedIn() || !M()) return Promise.resolve(0);
    if (more && !next) return Promise.resolve(0);
    pulling = true;
    var q = '/api/chats?limit=20' + (more && next ? '&before=' + encodeURIComponent(next) : '');
    return req('GET', q).then(function (r) {
      pulling = false;
      if (unavailable(r)) { state = 'off'; resolvePulled(); emit(); return 0; }
      if (!r.ok || !Array.isArray(r.body.threads)) { if (!more) resolvePulled(); return 0; }
      next = r.body.next || null; state = 'ready'; if (!more) resolvePulled();
      var coach = [];
      r.body.threads.forEach(function (t) { var k = t.kind || 'coach'; if (k === 'coach') coach.push(t); else if (!ext[k] || ext[k].up < t.up) ext[k] = t; });
      var n = M().importThreads(coach);
      /* threads that exist only on this device (made before the server kept chats, or offline) go up once */
      if (!more) { var have = {}; coach.forEach(function (t) { have[t.id] = 1; }); M().list().forEach(function (t) { if (!have[t.id] && (!next || t.up >= next)) mark(t.id); }); }
      emit();
      return n;
    }, function () { pulling = false; resolvePulled(); return 0; });
  }
  function mark(id) { if (!UUID.test(String(id))) return; dirty[id] = 1; if (!timer) timer = setTimeout(push, 1500); }
  function push() {
    timer = 0;
    if (state === 'off' || !signedIn() || !M()) return;
    var ids = Object.keys(dirty); dirty = {};
    ids.reduce(function (p, id) {
      return p.then(function () {
        var t = extDirty[id] || M().get(id); delete extDirty[id];
        if (!t || !t.m.length) return;
        t.kind = t.kind || 'coach';
        return req('PUT', '/api/chats/' + id, t).then(function (r) {
          if (unavailable(r)) { state = 'off'; emit(); return; }
          if (!r.ok && r.status !== 400) dirty[id] = 1;                    // offline / busy: try again with the next change
        });
      });
    }, Promise.resolve());
  }
  function del(id) {
    if (state === 'off' || !signedIn()) return;
    delete dirty[id];
    req('DELETE', id ? '/api/chats/' + id : '/api/chats').then(function (r) { if (unavailable(r)) { state = 'off'; emit(); } });
  }
  function boot() {
    if (booted || !M() || !A()) return; booted = true;
    M().onChange(function (type, id) { if (quiet) return; if (type === 'put') mark(id); else if (type === 'del') del(id); else if (type === 'clear') { dirty = {}; extDirty = {}; ext = {}; del(''); } });
    var tryPull = function () { if (signedIn() && state === 'idle') pull(false); };
    try { A().onChange(tryPull); } catch (e) {}
    tryPull(); setTimeout(tryPull, 2500);
    try { root.addEventListener('pagehide', function () { if (timer) { clearTimeout(timer); push(); } }); } catch (e) {}
  }

  root.ChatSync = {
    get state() { return state; },               // 'ready' = chats are kept on the server for this account
    get hasMore() { return !!next && state === 'ready'; },
    more: function () { return pull(true); },
    /* tutor / counselor screens: their newest thread from the server, and a way to keep one there (same compact shape) */
    latest: function (kind) { var t = ext[kind]; return t ? { id: t.id, title: t.title, at: t.at, up: t.up, m: t.m.slice() } : null; },
    put: function (kind, id, title, msgs) {
      if (!/^(tutor|counselor|assistant)$/.test(kind) || !UUID.test(String(id)) || !Array.isArray(msgs)) return false;
      var now = Date.now(), t = { id: id, kind: kind, title: String(title || '').slice(0, 60), at: (ext[kind] && ext[kind].id === id ? ext[kind].at : now), up: now,
        m: msgs.filter(function (x) { return x && typeof x.t === 'string' && x.t; }).slice(-80).map(function (x) { return { r: x.r === 'u' ? 'u' : 'a', t: x.t.slice(0, 1600), at: +x.at || now }; }) };
      ext[kind] = t; extDirty[id] = t; dirty[id] = 1; if (!timer) timer = setTimeout(push, 1500);
      return true;
    },
    ready: function () { return pulled; },
    /* «پاک کردن همه»: run the local removal quietly, then ONE request deletes every chat of this account on the server */
    clearAll: function (localFn) { quiet = true; try { if (typeof localFn === 'function') localFn(); } finally { quiet = false; } dirty = {}; extDirty = {}; ext = {}; next = null; del(''); },
    refresh: function () { state = state === 'off' ? 'off' : 'idle'; return pull(false); },
    onChange: function (f) { if (typeof f === 'function') listeners.push(f); },
    _test: { push: push, mark: mark }
  };
  if (root.document && root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', boot); else setTimeout(boot, 0);
})(typeof window !== 'undefined' ? window : this);
