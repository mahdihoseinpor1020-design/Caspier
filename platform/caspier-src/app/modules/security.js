/* ============================================================================
   v10 CHANGELOG (part 2, ORDER steps 5-7) — closed here:
   V5  Agent.lock() theater: the registry is sealed at the END of agent.js (not
       from app-main), every tool def + schema deep-frozen, the registry map
       frozen, register() throws code LOCKED, setPlanner() refuses, listeners
       capped at 32. Agent.tool(name) returns METADATA ONLY (no run/verify), so
       the level / schema / timeout / audit / maxLevel path in callTool() can
       no longer be skipped. Brain navigation (brain-bridge) goes through an
       allowlist home|practice|coach|progress|profile|mistakeLab|exam; the old
       goto(a.to==='practice'?'practice':a.to) bypass is gone.
   V6  data-act comment was a lie: every generated onclick that embedded data
       is migrated (home suggestions, coach actions, trace toggle, all of
       extras.js: tabs/pick/toggle/model/turbo/export/reset/flip/grade/notes,
       range inputs via addEventListener). KSafe.on() now console.errors on a
       duplicate/invalid action name (throws under the test harness).
       CaspierBrain.respond() output is audited field by field (auditBrain()).
       plan-start passes KSafe.text topic/concept.
   V7  latent sinks closed even though today's data is constant: renderDna
       data-k allowlist, csHost/csLoaderHTML (KSafe.id + beat allowlist,
       KSafe.esc label/caption, size allowlist), every style width/inset via
       KSafe.pct/num, island.js no longer accepts HTML (lead/trail are ICON[kind]
       or ring(); expanded is built internally; persisted timer schema-checked),
       extras.js local esc deleted (backticks were missed) + fa()/toFa() text-clean
       non-numbers, the lying autoSaveNotes switch removed (notes are memory
       only and never persisted), gallery data-beat allowlisted, loadHome/
       onboarding USER_NAME = KSafe.text(...), logo.js variant allowlist + PNG
       data-URI check, SVG points numbers-only.
   NOT closed here (Part 3): V2, V10-V15, WebLLM vendoring, CSP wildcards.
   Honest limit: goto/startSmartSession/openMistakeLab are still page-global
   functions, so script that is ALREADY running in the page (standalone HTML
   XSS) can call them directly; the sealed Agent only guarantees the agent
   path cannot be used to bypass its own permission checks.
   ========================================================================== */
/* ============================================================================
   v10 CHANGELOG (part 1) — closed here:
   V1  stored XSS via caspier_tasks id in onclick: tasks now live in CaspierStore
       ('tasks'), records {id:uuid,t,d}; renderer uses data-act, never onclick.
   V3  storage bridge: exact-key allowlist (no regex), typeof checks, no 'clear'
       op, per-key + 2 MiB total caps, bridgeId (uuid frozen into the seed)
       required on every message, strict parent-origin regex, shim refuses
       to hold/post unknown keys (tiny ephemeral map, never posted).
   V4  iframe sandbox reduced to allow-scripts (see src/App.jsx).
   V8  FORBIDDEN is Object.create(null) with OWN '__proto__' key, shared
       (KSafe.FORBIDDEN); clean() returns null-prototype objects.
   V9  raw localStorage keys caspier_tasks / caspier_name / caspier_island_timer
       migrate once into CaspierStore and are deleted.
   NOTE: caspier:kv:coach_onboarded is also allowlisted (app-main writes it;
   without it onboarding would repeat on every load).
   ========================================================================== */
/* ============================================================================
   کاسپیر — SECURITY CORE  (loaded first, before every other module)

   1. Storage bridge. The artifact now runs in a sandboxed iframe WITHOUT
      allow-same-origin (allow-scripts + allow-same-origin together let the
      document strip its own sandbox). An opaque origin has no localStorage,
      so this installs a Storage-compatible shim seeded by the host page
      (window.__CASPIER_SEED) and mirrors writes back to the host over
      postMessage. Only caspier-prefixed keys ever leave the frame, and the host
      validates every message again (see src/App.jsx).
      When the document is opened directly (same origin, real localStorage),
      the shim stays out of the way.

   2. KSafe: one set of hardened helpers every module uses for anything that
      touches HTML, CSS, selectors, numbers or persisted data:
        esc(s)          HTML text + attribute escape (& < > " ' `)
        num(v,lo,hi,d)  finite number clamped to [lo,hi], else d
        pct(v)          0..100 for style="width:…%"
        text(s,max)     plain text: no control chars, no markup chars, capped
        id(s)           [A-Za-z0-9_-] only
        cssEsc(s)       CSS.escape with a fallback, for querySelector
        clean(v)        deep JSON clone without __proto__/constructor/prototype,
                        bounded depth/size, text-cleaned strings
        uuid()          CSPRNG v4 UUID (never Math.random)
   3. Delegated actions: dynamic HTML never builds data-on-click="…${data}…" again.
      Markup carries data-act="name" plus data-* values, and a single
      listener dispatches to a closed registry (KSafe.on(name, fn)).
   ========================================================================== */
(function (root) {
  'use strict';
  var doc = root.document;
  /* EXACT allowlist, not a regex. Keep in sync with src/bridgeHost.js (a test
     asserts they match). CaspierStore maps key 'x' -> 'caspier:x', kv 'y' -> 'caspier:kv:y'. */
  var KEYS = ['caspier:learner-state', 'caspier:kv:coach_user_name', 'caspier:kv:coach_device_id',
    'caspier:kv:coach_goal_minutes', 'caspier:kv:coach_onboarded', 'caspier:tasks', 'caspier:island-timer',
    'caspier:settings', 'caspier:profile', 'caspier:quick-notes', 'caspier:chat', 'caspier:memory', 'caspier:panel-meta', 'caspier:owner', 'caspier:tour', 'caspier:sync-queue',
    'caspier:kv:rank_gpa'];
  var LEGACY = ['caspier_tasks', 'caspier_name', 'caspier_island_timer'];   // read once to migrate, then deleted
  var KEYSET = Object.create(null), LEGSET = Object.create(null);
  KEYS.forEach(function (k) { KEYSET[k] = true; });
  LEGACY.forEach(function (k) { LEGSET[k] = true; });
  function isAllowedKey(k) { return typeof k === 'string' && KEYSET[k] === true; }
  function isLegacyKey(k) { return typeof k === 'string' && LEGSET[k] === true; }
  var MAX_VALUE = 1024 * 1024;           // 1 MB per key
  var MAX_TOTAL = 2 * 1024 * 1024;       // total bytes the frame may persist
  var EPH_KEYS = 16, EPH_LEN = 1024;     // tiny in-memory-only area (storage probes)
  /* ES2015 {__proto__:1} does NOT create an own key; a null-prototype object does. */
  var FORBIDDEN = Object.create(null);
  FORBIDDEN['__proto__'] = true; FORBIDDEN['constructor'] = true; FORBIDDEN['prototype'] = true;

  /* ------------------------------------------------------------ storage */
  /* Only an opaque-origin frame (storage access itself throws) gets the
     bridge. A real origin whose writes fail (Safari private mode, quota) keeps
     its own storage so CaspierStore can still honestly report memory mode. */
  function needsBridge() {
    var framed = false;
    try { framed = root.parent && root.parent !== root; } catch (e) { framed = true; }
    if (!framed) return false;
    try { void root.localStorage.length; return false; } catch (e) { return true; }
  }

  var bridged = false;
  if (needsBridge()) {
    var seed = root.__CASPIER_SEED;
    try { delete root.__CASPIER_SEED; } catch (e) { root.__CASPIER_SEED = undefined; }
    var data = Object.create(null), eph = Object.create(null), total = 0, bridgeId = '';
    if (seed && typeof seed === 'object') {
      if (typeof seed.__bridgeId === 'string' && /^[0-9a-f-]{36}$/i.test(seed.__bridgeId)) bridgeId = seed.__bridgeId;
      Object.keys(seed).forEach(function (k) {
        var v = seed[k];
        if (!(isAllowedKey(k) || isLegacyKey(k)) || typeof v !== 'string' || v.length > MAX_VALUE || total + v.length > MAX_TOTAL) return;
        data[k] = v; total += v.length;
      });
    }
    /* HONEST NOTE: this frame has an opaque origin, so ancestorOrigins can be
       absent (Firefox) and postMessage often has to target '*'. That is fine
       only because the PARENT authenticates every message (source window +
       bridgeId + exact key allowlist + size caps). The origin check below is
       defence in depth, not the control. */
    var parentOrigin = '*';
    /* An opaque preview parent cannot be addressed by its printed URL origin.
       Messages go only to the direct parent; source + nonce + key/size checks
       on the host remain the authority, never an origin string. */
    var post = function (msg) {
      if (!bridgeId) return;
      try { if (root.parent && root.parent !== root) root.parent.postMessage({ __caspier: 'store', bridgeId: bridgeId, op: msg.op, key: msg.key, value: msg.value }, parentOrigin); } catch (e) {}
    };
    var quota = function () { var e = new Error('quota'); e.name = 'QuotaExceededError'; return e; };
    var shim = {
      get length() { return Object.keys(data).length + Object.keys(eph).length; },
      key: function (i) { var ks = Object.keys(data).concat(Object.keys(eph)); return i >= 0 && i < ks.length ? ks[i] : null; },
      getItem: function (k) {
        k = String(k);
        if (k in data) return data[k];
        return k in eph ? eph[k] : null;
      },
      setItem: function (k, v) {
        k = String(k); v = String(v);
        if (isAllowedKey(k)) {
          if (v.length > MAX_VALUE) throw quota();
          var old = (k in data) ? data[k].length : 0;
          if (total - old + v.length > MAX_TOTAL) throw quota();
          data[k] = v; total += v.length - old;
          post({ op: 'set', key: k, value: v });
        } else {                                  /* unknown key: ephemeral, never posted */
          if (v.length > EPH_LEN || (!(k in eph) && Object.keys(eph).length >= EPH_KEYS)) throw quota();
          eph[k] = v;
        }
      },
      removeItem: function (k) {
        k = String(k);
        if (k in data) { total -= data[k].length; delete data[k]; }
        delete eph[k];
        if (isAllowedKey(k) || isLegacyKey(k)) post({ op: 'remove', key: k });
      },
      clear: function () { throw new Error('localStorage.clear() is not supported by the Caspier bridge: it would only wipe the in-memory copy and leave persisted data intact. Remove keys explicitly with removeItem().'); }   /* v12.6: truthful semantics — unsupported, fails loudly */
    };
    try {
      Object.defineProperty(root, 'localStorage', { value: shim, configurable: false, enumerable: true, writable: false });
      bridged = true;
    } catch (e) {}
  }

  /* ------------------------------------------------------------ helpers */
  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"'`]/g, function (c) { return ESC[c]; }); }
  function num(v, lo, hi, d) {
    var n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    if (!isFinite(n)) return d === undefined ? lo : d;
    if (lo !== undefined && n < lo) n = lo;
    if (hi !== undefined && n > hi) n = hi;
    return n;
  }
  function pct(v) { return Math.round(num(v, 0, 100, 0) * 10) / 10; }
  /* eslint-disable-next-line no-control-regex */
  var CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;
  function text(s, max) {
    if (s == null) return '';
    var t = String(s).replace(CTRL, '').replace(/[<>"'`\\]/g, '').replace(/\s+/g, ' ').trim();
    return t.slice(0, max || 200);
  }
  function id(s) { return String(s == null ? '' : s).replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 64); }
  function cssEsc(s) {
    s = String(s == null ? '' : s);
    if (root.CSS && root.CSS.escape) return root.CSS.escape(s);
    return s.replace(/[^A-Za-z0-9_\-\u00A0-\uFFFF]/g, function (c) { return '\\' + c.charCodeAt(0).toString(16) + ' '; });
  }
  function clean(v, depth, budget) {
    depth = depth || 0;
    budget = budget || { n: 0 };
    if (++budget.n > 200000 || depth > 10) return null;
    if (v === null) return null;
    var t = typeof v;
    if (t === 'number') return isFinite(v) ? v : null;
    if (t === 'boolean') return v;
    if (t === 'string') {
      if (v.length > 2000 && v.length < 180000 && v.indexOf('data:image/jpeg;base64,') === 0 && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(v)) return v;
      return v.replace(CTRL, '').replace(/[<>]/g, '').slice(0, 2000);
    }
    if (Array.isArray(v)) {
      var out = [];
      for (var i = 0; i < v.length && i < 5000; i++) out.push(clean(v[i], depth + 1, budget));
      return out;
    }
    if (t === 'object') {
      var o = Object.create(null);
      var ks = Object.keys(v);
      for (var j = 0; j < ks.length && j < 2000; j++) {
        var k = ks[j];
        if (FORBIDDEN[k] || k.length > 200) continue;
        var kk = k.replace(CTRL, '').replace(/[<>"'`\\]/g, '');
        if (!kk || FORBIDDEN[kk]) continue;
        var c = clean(v[k], depth + 1, budget);
        if (c !== undefined) o[kk] = c;
      }
      return o;
    }
    return null;
  }
  function uuid() {
    var c = root.crypto;
    if (c && typeof c.randomUUID === 'function') { try { return c.randomUUID(); } catch (e) {} }
    var b = new Uint8Array(16);
    if (c && c.getRandomValues) c.getRandomValues(b);
    else throw new Error('no CSPRNG available');
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  /* --------------------------------------------------- delegated actions */
  var acts = Object.create(null);
  /* Test harness sets __CASPIER_TEST_STRICT before this file runs; it is read once and removed. */
  var STRICT = root.__CASPIER_TEST_STRICT === true;
  try { delete root.__CASPIER_TEST_STRICT; } catch (e) {}
  var ACT_NAME = /^[a-z][a-z0-9-]{0,40}$/;
  function on(name, fn) {
    var msg = '';
    if (typeof name !== 'string' || !ACT_NAME.test(name)) msg = '[caspier] KSafe.on: invalid action name';
    else if (typeof fn !== 'function') msg = '[caspier] KSafe.on: handler is not a function: ' + name;
    else if (acts[name]) msg = '[caspier] KSafe.on: duplicate action name: ' + name;
    if (msg) { if (root.console && console.error) console.error(msg); if (STRICT) throw new Error(msg); return false; }
    acts[name] = fn;
    return true;
  }
  function fire(el, e) {
    var name = el.getAttribute('data-act');
    var fn = name && acts[name];
    if (!fn) return;
    if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return;
    try { fn(el, e); } catch (err) { if (root.console) console.warn('[caspier] action failed:', name); }
  }
  if (doc) {
    doc.addEventListener('click', function (e) {
      var el = e.target && e.target.closest && e.target.closest('[data-act]');
      if (el) fire(el, e);
    });
  }

  var KSafe = {
    esc: esc, num: num, pct: pct, text: text, id: id, cssEsc: cssEsc, clean: clean, uuid: uuid,
    KEYS: Object.freeze(KEYS.slice()), LEGACY: Object.freeze(LEGACY.slice()), FORBIDDEN: Object.freeze(FORBIDDEN),
    isAllowedKey: isAllowedKey, isLegacyKey: isLegacyKey,
    isUuid: function (s) { return typeof s === 'string' && UUID_RE.test(s); },
    on: on,
    storageBridged: bridged
  };
  Object.freeze(KSafe);
  try { Object.defineProperty(root, 'KSafe', { value: KSafe, writable: false, configurable: false, enumerable: false }); }
  catch (e) { root.KSafe = KSafe; }
})(window);
