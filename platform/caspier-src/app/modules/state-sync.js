/* Caspier — live state sync with the bot (online build only).
   The bot and the platform share one account: an answer in the bot, a Stars payment, a new medal or the Tehran day rolling over change
   what the platform should show. This module asks the server a cheap question — GET /api/pulse (one session read + two small reads) —
   when the page comes back (visibilitychange / focus) and every 60 s while it is visible, and only when the answer's `rev` moved does it
   reload the heavy parts (learner state, premium card, the open screen). Hidden tab → no timer, no requests.
   Inert without CaspierAccount (artifact / standalone build). Reads only: nothing here grants or writes anything. No DOM writes. */
(function (root) {
  'use strict';
  var D = root.document, ACC = root.CaspierAccount;
  if (!D || !ACC || typeof ACC.request !== 'function') return;

  var EVERY = 60000, MIN_GAP = 5000;
  var Y = { rev: null, data: null, busy: false, last: 0, timer: 0, pulls: 0, changes: 0 };

  function visible() { return !D.hidden && D.visibilityState !== 'hidden'; }
  function allowed() { return ACC.phase === 'user' && ACC.status === 'approved'; }
  function view() { return (D.body && D.body.dataset && D.body.dataset.view) || ''; }
  function busyScreen() {                     /* never repaint under a student who is answering or inside an exam */
    var v = view();
    if (v === 'practice' || v === 'exam') return true;
    try { if (D.querySelector && D.querySelector('#examScreen.open, .modal-overlay.open')) return true; } catch (e) {}
    return false;
  }
  function repaint() {
    var tasks = [];
    try { if (root.CaspierData && typeof root.CaspierData.reload === 'function') tasks.push(root.CaspierData.reload()); } catch (e) {}
    try { if (root.CaspierPremium && typeof root.CaspierPremium.refresh === 'function') tasks.push(root.CaspierPremium.refresh()); } catch (e) {}
    return Promise.all(tasks.map(function (p) { return Promise.resolve(p).catch(function () { return null; }); })).then(function () {
      if (busyScreen()) return;
      var v = view();
      try {
        if (v === 'home' && typeof root.loadHome === 'function') root.loadHome();
        else if (v === 'progress' && typeof root.loadProgress === 'function') root.loadProgress();
        else if (v === 'profile' && typeof root.loadHome === 'function') { var p = root.loadHome(); if (p && p.then && typeof root.renderProfile === 'function') p.then(root.renderProfile); }
      } catch (e) {}
    });
  }
  function emit(d, changed) {
    try { if (typeof root.CustomEvent === 'function' && root.dispatchEvent) root.dispatchEvent(new root.CustomEvent('caspier:state', { detail: { data: d, changed: changed } })); } catch (e) {}
  }

  function pull(force) {
    if (Y.busy || !allowed() || !visible()) return Promise.resolve(null);
    var t = Date.now();
    if (!force && t - Y.last < MIN_GAP) return Promise.resolve(null);
    Y.busy = true; Y.last = t; Y.pulls++;
    return ACC.request('GET', '/api/pulse', undefined, 15000).then(function (r) {
      Y.busy = false;
      if (!r || !r.ok || !r.body || typeof r.body.rev !== 'string') {
        if (r && (r.status === 401 || r.status === 403) && typeof ACC.refresh === 'function') ACC.refresh();   /* access or session changed in the bot */
        return null;
      }
      var first = Y.rev === null, changed = !first && r.body.rev !== Y.rev;
      Y.rev = r.body.rev; Y.data = r.body;
      if (changed) { Y.changes++; repaint(); }
      emit(r.body, changed);
      return r.body;
    }, function () { Y.busy = false; return null; });
  }

  function arm() {
    clearInterval(Y.timer); Y.timer = 0;
    if (visible()) Y.timer = setInterval(function () { if (visible()) pull(false); else arm(); }, EVERY);
  }
  function wake() { arm(); pull(false); }
  D.addEventListener('visibilitychange', function () { if (visible()) wake(); else { clearInterval(Y.timer); Y.timer = 0; } });
  root.addEventListener('focus', wake);
  root.addEventListener('pageshow', wake);
  if (typeof ACC.onChange === 'function') ACC.onChange(function () { if (allowed()) pull(true); });
  arm();

  root.CaspierSync = Object.freeze({
    pull: function () { return pull(true); },
    get rev() { return Y.rev; },
    get data() { return Y.data; },
    get stats() { return { pulls: Y.pulls, changes: Y.changes, armed: !!Y.timer }; }
  });
})(typeof window !== 'undefined' ? window : this);
