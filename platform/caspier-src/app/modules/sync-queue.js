/* Caspier — Offline Sync Queue (sync-queue.js).
   Stores only bounded, validated answers for one endpoint; data expires and is account-scoped. */
(function (root) {
  'use strict';
  var KEY = 'sync-queue', MAX_ITEMS = 60, MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000, MAX_RETRIES = 8, flushing = false, generation = 0;

  function store() { return root.CaspierStore || null; }
  function cleanPayload(path, payload) {
    if (path !== '/api/session/answer' || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    var allowed = ['questionId', 'pickedLetter', 'confidence', 'elapsedMs', 'hintsUsed', 'sessionId'];
    if (Object.keys(payload).some(function (k) { return allowed.indexOf(k) < 0; })) return null;
    if (typeof payload.questionId !== 'string' || typeof payload.pickedLetter !== 'string' || (payload.confidence != null && typeof payload.confidence !== 'string') || (payload.sessionId != null && typeof payload.sessionId !== 'string')) return null;
    var qid = payload.questionId.trim(), letter = payload.pickedLetter.trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(qid) || !/^[A-Za-z0-9\u0600-\u06ff]{1,12}$/.test(letter)) return null;
    var confidence = payload.confidence == null ? null : String(payload.confidence).replace(/[<>\u0000-\u001f]/g, '').slice(0, 40);
    var elapsed = payload.elapsedMs == null ? null : payload.elapsedMs;
    if (elapsed !== null && (typeof elapsed !== 'number' || !isFinite(elapsed) || elapsed < 0 || elapsed > 3600000)) return null;
    var sessionId = payload.sessionId == null ? null : String(payload.sessionId);
    if (sessionId !== null && !/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) return null;
    return { questionId: qid, pickedLetter: letter, confidence: confidence || null, elapsedMs: elapsed,
      hintsUsed: payload.hintsUsed === true, sessionId: sessionId };
  }
  function read() {
    try {
      var s = store(), arr = s && typeof s.load === 'function' ? s.load(KEY) : null;
      if (!Array.isArray(arr)) return [];
      var cutoff = Date.now() - MAX_AGE_MS;
      return arr.filter(function (item) {
        return item && item.path === '/api/session/answer' && item.at >= cutoff && item.at <= Date.now() + 60000 && cleanPayload(item.path, item.payload);
      }).slice(-MAX_ITEMS);
    } catch (e) { return []; }
  }
  function write(arr) {
    try {
      var s = store();
      if (!s || typeof s.save !== 'function') return { ok: false, persisted: false };
      var r = s.save(KEY, arr.slice(-MAX_ITEMS));
      return r && r.ok ? { ok: true, persisted: r.persisted !== false } : { ok: false, persisted: false };
    } catch (e) { return { ok: false, persisted: false }; }
  }
  function enqueue(path, payload) {
    var clean = cleanPayload(path, payload);
    if (!clean) return { ok: false, persisted: false, reason: 'invalid_payload' };
    var q = read();
    if (q.length >= MAX_ITEMS) return { ok: false, persisted: false, reason: 'queue_full' };
    var id = root.KSafe && typeof root.KSafe.uuid === 'function' ? root.KSafe.uuid() : Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
    q.push({ id: id, path: '/api/session/answer', payload: clean, retries: 0, at: Date.now(), nextAt: 0 });
    return write(q);
  }
  function size() { return read().length; }
  function clear() { generation++; return write([]).ok; }
  function flush(sender) {
    if (typeof sender !== 'function') return Promise.resolve({ sent: 0, remaining: size() });
    if (flushing) return Promise.resolve({ sent: 0, remaining: size(), busy: true });
    var q = read();
    if (!q.length) return Promise.resolve({ sent: 0, remaining: 0 });
    var runGeneration = generation, s0 = store();
    var ownerAtStart = s0 && typeof s0.load === 'function' ? s0.load('owner') : null;
    flushing = true;
    var sent = 0, keep = [], chain = Promise.resolve();
    q.forEach(function (item) {
      chain = chain.then(function () {
        if (item.nextAt > Date.now()) { keep.push(item); return null; }
        return Promise.resolve(sender(item.path, item.payload)).then(function (ok) {
          if (ok === true) { sent++; return; }
          item.retries = Math.min(MAX_RETRIES, (item.retries | 0) + 1);
          item.nextAt = Date.now() + Math.min(60 * 60 * 1000, 2000 * Math.pow(2, item.retries)); keep.push(item);
        }, function () {
          item.retries = Math.min(MAX_RETRIES, (item.retries | 0) + 1);
          item.nextAt = Date.now() + Math.min(60 * 60 * 1000, 2000 * Math.pow(2, item.retries)); keep.push(item);
        });
      });
    });
    return chain.then(function () {
      var s1 = store(), ownerNow = s1 && typeof s1.load === 'function' ? s1.load('owner') : null;
      if (generation !== runGeneration || ownerNow !== ownerAtStart) return { sent: sent, remaining: size(), persisted: false, cancelled: true };
      /* Preserve answers enqueued while the network request was in flight, without restoring completed snapshot entries. */
      var processed = Object.create(null), merged = [], seen = Object.create(null);
      q.forEach(function (item) { processed[item.id] = true; });
      read().forEach(function (item) { if (!processed[item.id]) keep.push(item); });
      keep.forEach(function (item) { if (!seen[item.id]) { seen[item.id] = true; merged.push(item); } });
      var r = write(merged); return { sent: sent, remaining: merged.length, persisted: r.persisted };
    })
      .finally(function () { flushing = false; });
  }

  if (root.CaspierStore) {
    root.CaspierStore.syncQueue = { enqueue: enqueue, flush: flush, size: size, clear: clear, read: read };
  }
})(typeof window !== 'undefined' ? window : this);
