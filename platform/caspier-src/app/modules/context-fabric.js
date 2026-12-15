
/* ============================================================================
   کاسپیر — CONTEXT FABRIC  (phase 1)
   One canonical place where the app records "what is true right now", so the
   coach can resolve «این سؤال» / «همین مبحث» from application state instead of
   guessing. Every entry carries id, timestamp, source, confidence, scope and a
   TTL; snapshot() returns a compact, model-safe view — never the whole app.

   Privacy: DeviceContext/CapabilityContext only record coarse booleans and
   buckets needed to adapt the product (touch? reduced motion? WebGPU?). No
   user-agent string, no canvas/audio fingerprinting, no hardware IDs.
   Classic script, no modules, no network: safe on file://.
   ========================================================================== */
(function (root) {
  'use strict';

  var KINDS = ['application', 'user', 'session', 'page', 'section', 'component',
    'task', 'learning', 'exam', 'content', 'permission', 'localization',
    'device', 'capability', 'network', 'ai', 'question', 'lastAnswer', 'vault'];

  /* default freshness per kind, ms. null = valid until replaced */
  var TTL = {
    page: null, section: 60000, component: 30000, question: null,
    lastAnswer: 30 * 60000, network: null, device: null, capability: null,
    learning: 5 * 60000
  };

  var store = Object.create(null);
  var listeners = [];
  var seq = 0;
  var now = function () { return Date.now(); };

  function set(kind, data, meta) {
    if (KINDS.indexOf(kind) < 0) throw new Error('ContextFabric: unknown kind ' + kind);
    meta = meta || {};
    var entry = {
      id: kind + ':' + (++seq),
      kind: kind,
      data: data,
      ts: now(),
      source: meta.source || 'app',
      confidence: typeof meta.confidence === 'number' ? meta.confidence : 1,
      scope: meta.scope || 'session',
      auth: meta.auth || 'user',           // who may read it: user | system
      ttl: meta.ttl !== undefined ? meta.ttl : (TTL[kind] !== undefined ? TTL[kind] : 10 * 60000)
    };
    store[kind] = entry;
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](entry); } catch (e) { /* a bad listener must not break the app */ }
    }
    return entry;
  }

  function fresh(e) { return !!e && (e.ttl === null || now() - e.ts <= e.ttl); }

  /* returns the entry (with metadata) only while it is fresh */
  function entry(kind) { var e = store[kind]; return fresh(e) ? e : null; }
  function get(kind) { var e = entry(kind); return e ? e.data : null; }
  function clear(kind) { if (kind) delete store[kind]; else store = Object.create(null); }
  function on(fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; }

  /* ------------------------------------------------ device / capability
     Coarse, adaptation-only signals. Every probe is try/catch: a missing API
     must never crash boot. */
  function safe(fn, dflt) { try { var v = fn(); return v === undefined ? dflt : v; } catch (e) { return dflt; } }
  function mq(q) { return safe(function () { return root.matchMedia ? root.matchMedia(q).matches : false; }, false); }

  function probeDevice() {
    var w = safe(function () { return root.innerWidth; }, 0);
    var d = {
      widthBucket: w < 380 ? 'xs' : w < 600 ? 'sm' : w < 900 ? 'md' : w < 1280 ? 'lg' : w < 1920 ? 'xl' : 'xxl',
      dpr: Math.min(4, Math.round(safe(function () { return root.devicePixelRatio; }, 1) * 2) / 2),
      touch: mq('(pointer: coarse)') || safe(function () { return navigator.maxTouchPoints > 0; }, false),
      finePointer: mq('(pointer: fine)'),
      reducedMotion: mq('(prefers-reduced-motion: reduce)'),
      darkScheme: mq('(prefers-color-scheme: dark)'),
      memoryGB: safe(function () { return navigator.deviceMemory; }, null),       // Chromium only; bucketed by spec
      cores: safe(function () { return navigator.hardwareConcurrency; }, null)
    };
    d.lowEnd = (d.memoryGB !== null && d.memoryGB <= 2) || (d.cores !== null && d.cores <= 2);
    return d;
  }

  function probeCapability() {
    var hasLS = safe(function () {
      var k = '__caspier_probe__'; root.localStorage.setItem(k, '1'); root.localStorage.removeItem(k); return true;
    }, false);
    return {
      webgpu: safe(function () { return !!navigator.gpu; }, false),     // presence only; real limits are probed by local-ai.js
      webgl: safe(function () { var c = document.createElement('canvas'); return !!(c.getContext('webgl') || c.getContext('experimental-webgl')); }, false),
      wasm: typeof root.WebAssembly === 'object',
      worker: typeof root.Worker === 'function',
      indexedDB: safe(function () { return !!root.indexedDB; }, false),
      localStorage: hasLS,
      serviceWorker: safe(function () { return 'serviceWorker' in navigator; }, false),
      webAudio: !!(root.AudioContext || root.webkitAudioContext),
      backdropFilter: safe(function () { return !!(root.CSS && (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'))); }, false),
      dvh: safe(function () { return !!(root.CSS && CSS.supports('height', '100dvh')); }, false),
      origin: safe(function () { return location.protocol.replace(':', ''); }, 'unknown')
    };
  }

  function probeNetwork() {
    var c = safe(function () { return navigator.connection; }, null);
    return {
      online: safe(function () { return navigator.onLine !== false; }, true),
      effectiveType: c ? (c.effectiveType || null) : null,
      saveData: c ? !!c.saveData : false
    };
  }

  function refreshEnvironment() {
    set('device', probeDevice(), { source: 'probe', scope: 'device' });
    set('capability', probeCapability(), { source: 'probe', scope: 'device' });
    set('network', probeNetwork(), { source: 'probe', scope: 'device' });
  }

  /* ---------------------------------------------------------- snapshot
     Compact, model-safe. Only fresh entries; only fields the coach needs. */
  function snapshot() {
    var out = { at: now() };
    var page = get('page'); if (page) out.page = page.name;
    var q = get('question');
    if (q) out.question = { id: q.id, topic: q.topic, concept: q.conceptTag, difficulty: q.difficulty };
    var a = get('lastAnswer');
    if (a) out.lastAnswer = {
      questionId: a.questionId, topic: a.topic, concept: a.conceptTag, correct: a.correct,
      picked: a.pickedLetter, expected: a.correctLetter, confidence: a.confidence,
      mistakeKind: a.mistakeKind || null, ageSec: Math.round((now() - entry('lastAnswer').ts) / 1000)
    };
    var n = get('network'); if (n) out.online = n.online;
    var d = get('device'); if (d) out.device = { size: d.widthBucket, touch: d.touch, reducedMotion: d.reducedMotion, lowEnd: d.lowEnd };
    var ex = get('exam'); if (ex) out.exam = ex;
    var vl = get('vault'); if (vl) out.vault = vl;
    return out;
  }

  /* the topic the user most plausibly means by «همین مبحث» */
  function activeTopic() {
    var q = get('question'); if (q && q.topic) return { topic: q.topic, from: 'question' };
    var a = get('lastAnswer'); if (a && a.topic) return { topic: a.topic, from: 'lastAnswer' };
    return null;
  }

  function init() {
    refreshEnvironment();
    set('application', { name: 'caspier', build: (document.documentElement.getAttribute('data-build') || 'source') }, { source: 'boot', ttl: null });
    set('localization', { lang: 'fa', dir: 'rtl', digits: 'fa' }, { source: 'boot', ttl: null });
    safe(function () {
      root.addEventListener('online', function () { set('network', probeNetwork(), { source: 'event' }); });
      root.addEventListener('offline', function () { set('network', probeNetwork(), { source: 'event' }); });
      var t = null;
      root.addEventListener('resize', function () { clearTimeout(t); t = setTimeout(function () { set('device', probeDevice(), { source: 'event', scope: 'device' }); }, 200); });
    });
  }

  root.ContextFabric = {
    KINDS: KINDS, set: set, get: get, entry: entry, clear: clear, on: on,
    snapshot: snapshot, activeTopic: activeTopic, refreshEnvironment: refreshEnvironment,
    _setClock: function (fn) { now = fn; }      // tests only
  };
  try { init(); } catch (e) { /* environment probes are best-effort */ }
})(typeof window !== 'undefined' ? window : this);

