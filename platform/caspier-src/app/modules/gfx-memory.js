/* Caspier — graphics memory (runs in <head>, before anything paints).
   The performance governor (perf-governor.js) measures the frame rate and picks a tier: full → mid → lite. This module REMEMBERS that
   tier per device, so the next open starts on the right tier at once — no flash of heavy blur/animation on a weak phone.

   • Device = a short hash of what makes a phone fast or slow: user agent (version numbers removed, so a browser update is not a new
     device), screen size (orientation-free), pixel ratio, CPU cores, memory. Same phone + same browser/webview → same id.
   • First paint: the cached tier for this device id (localStorage 'caspier:gfx') is written to html[data-perf] right here, and the
     flags settings.js reads (__caspierAutoLite / __caspierAutoMid) are set before settings.js runs. The user's own pick (خودکار/سبک)
     travels in the same record.
   • Server copy: for a signed-in student with access, the record is also kept in the learner state (GET/POST /api/learn/ui, session +
     CSRF like every learn route), so a cleared webview or a reinstall opens with the same graphics, and the bot's Mini App can read it.
     A local change is marked dirty until the server accepted it; on sync the server wins for anything this device did not change.
   • Without storage (opaque artifact frame) or without an account everything still works: detection just runs as before.
   No markup, no network on its own (the account module's request() is the only door), no secrets. */
(function (root) {
  'use strict';
  var D = root.document, html = D && D.documentElement;
  if (!html) return;
  var KEY = 'caspier:gfx', TIERS = { full: 1, mid: 1, lite: 1 }, PICKS = { auto: 1, lite: 1, full: 1 }, MAX_DEV = 4;

  /* ---- device id: FNV-1a over the stable traits (two seeds → 12 base-36 chars) ---- */
  function fnv(s, h) { for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; }
  function deviceId() {
    var n = root.navigator || {}, s = root.screen || {};
    var ua = String(n.userAgent || '').replace(/\d+(?:[._]\d+)+/g, '').replace(/\s+/g, ' ').slice(0, 400);
    var w = s.width | 0, h = s.height | 0;
    var key = [ua, Math.min(w, h) + 'x' + Math.max(w, h), Math.round((root.devicePixelRatio || 1) * 100), n.hardwareConcurrency | 0, n.deviceMemory || 0].join('|');
    var a = fnv(key, 2166136261).toString(36), b = fnv(key, 0x811c9dc5 ^ 0x5bd1e995).toString(36);
    return ('000000' + a).slice(-6) + ('000000' + b).slice(-6);
  }
  var FP = deviceId();

  /* ---- local record ---- */
  function blank() { return { v: 1, pick: 'auto', pickDirty: false, dev: {} }; }
  function okRec(r) { return r && typeof r === 'object' && TIERS[r.t] === 1 ? { t: r.t, at: +r.at || 0, up: +r.up || 0, src: String(r.src || '').slice(0, 8), dirty: r.dirty === true } : null; }
  function read() {
    var o = blank();
    try {
      var raw = root.localStorage.getItem(KEY), j = raw ? JSON.parse(raw) : null;
      if (j && typeof j === 'object' && j.v === 1) {
        if (PICKS[j.pick] === 1) o.pick = j.pick;
        o.pickDirty = j.pickDirty === true;
        if (j.dev && typeof j.dev === 'object') Object.keys(j.dev).slice(0, MAX_DEV + 2).forEach(function (k) { var r = okRec(j.dev[k]); if (r && /^[a-z0-9]{6,16}$/.test(k)) o.dev[k] = r; });
      }
    } catch (e) { /* no storage: start blank */ }
    return o;
  }
  var L = read();
  function write() {
    var keys = Object.keys(L.dev).sort(function (a, b) { return (L.dev[b].at || 0) - (L.dev[a].at || 0); });
    keys.slice(MAX_DEV).forEach(function (k) { delete L.dev[k]; });
    try { root.localStorage.setItem(KEY, JSON.stringify(L)); } catch (e) { /* memory only */ }
  }

  /* ---- first paint: the remembered tier for THIS device ---- */
  var mine = L.dev[FP] || null;
  function weakHw() {
    var n = root.navigator || {};
    return !!((n.deviceMemory && n.deviceMemory <= 4) || (n.hardwareConcurrency && n.hardwareConcurrency <= 4) || (n.connection && n.connection.saveData));
  }
  /* unknown device: the old first guess (weak hardware starts light), but now as a GUESS the governor may lift after measuring */
  var startTier = mine ? mine.t : (weakHw() ? 'lite' : 'full');
  function flags(t) { root.__caspierAutoLite = t === 'lite'; root.__caspierAutoMid = t === 'mid'; }
  flags(startTier);
  var paint = L.pick === 'lite' ? 'lite' : L.pick === 'full' ? 'full' : startTier;
  html.setAttribute('data-perf', paint);
  html.setAttribute('data-gfx-saved', mine ? mine.t : '');

  /* ---- server sync (online build, signed-in student with access) ---- */
  var pushT = 0, synced = false, busy = false;
  function acc() { var A = root.CaspierAccount; return A && typeof A.request === 'function' && A.phase === 'user' && A.status === 'approved' ? A : null; }
  function payload() {
    var b = {};
    if (L.pickDirty) b.pick = L.pick;
    var r = L.dev[FP];
    if (r && r.dirty) { b.fp = FP; b.t = r.t; b.up = r.up || 0; b.src = r.src || ''; }
    return Object.keys(b).length ? b : null;
  }
  function adopt(g) {                               /* take what the server holds for anything this device did not change */
    if (!g || typeof g !== 'object') return;
    var changed = false;
    if (!L.pickDirty && PICKS[g.pick] === 1 && g.pick !== L.pick) { L.pick = g.pick; changed = true; if (root.Settings) try { root.Settings.set('performance', g.pick); } catch (e) {} }
    var list = Array.isArray(g.dev) ? g.dev : [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i]; if (!s || s.fp !== FP) continue;
      var r = okRec(s), cur = L.dev[FP];
      if (r && !(cur && cur.dirty && cur.src !== 'hw')) {           /* a measured local tier wins; a mere hardware guess does not */
        r.dirty = false;
        if (!cur || cur.t !== r.t || cur.up !== r.up) { L.dev[FP] = r; changed = true; if (api.onServerTier) try { api.onServerTier(r.t); } catch (e) {} }
      }
    }
    if (changed) write();
  }
  function push() {
    var A = acc(), b = payload(); if (!A || !b || busy) return;
    busy = true;
    A.request('POST', '/api/learn/ui', b, 12000).then(function (r) {
      busy = false;
      if (r && r.ok) {
        if (b.pick !== undefined && L.pick === b.pick) L.pickDirty = false;
        var cur = L.dev[FP]; if (b.fp && cur && cur.t === b.t) cur.dirty = false;
        write();
        if (payload()) schedule();
      }
    }, function () { busy = false; });
  }
  function schedule() { clearTimeout(pushT); pushT = setTimeout(push, 1500); }
  function sync() {
    var A = acc(); if (!A || synced) return;
    synced = true;
    A.request('GET', '/api/learn/ui', undefined, 12000).then(function (r) {
      if (r && r.ok && r.body && r.body.ui) adopt(r.body.ui.gfx);
      if (payload()) schedule();
    }, function () { synced = false; });
  }
  function hook() {
    var A = root.CaspierAccount;
    if (A && typeof A.onChange === 'function') A.onChange(function () { sync(); if (payload()) schedule(); });
    sync();
    if (root.Settings && root.Settings.onChange) root.Settings.onChange(function (s, key) {
      if ((key === 'performance' || key === '*') && PICKS[s.performance] === 1 && s.performance !== L.pick) { L.pick = s.performance; L.pickDirty = true; write(); schedule(); }
    });
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', hook); else hook();

  var api = {
    get id() { return FP; },
    get pick() { return L.pick; },
    known: function () { var r = L.dev[FP]; return r ? { t: r.t, at: r.at, up: r.up, src: r.src } : null; },
    startTier: startTier,
    /* the governor settled on a tier for this device (src: fps | probe | hw); up = earliest time to try a higher tier again (ms, 0 = any time) */
    remember: function (t, src, up) {
      if (TIERS[t] !== 1) return;
      var cur = L.dev[FP];
      up = Math.max(0, +up || 0);
      if (cur && cur.t === t && cur.up === up && !cur.dirty) { cur.at = Date.now(); write(); return; }   /* nothing new for the server */
      L.dev[FP] = { t: t, at: Date.now(), up: up, src: String(src || '').slice(0, 8), dirty: true };
      html.setAttribute('data-gfx-saved', t);
      write(); schedule();
    },
    onServerTier: null,
    sync: function () { synced = false; sync(); }
  };
  root.CaspierGfx = api;
})(window);
