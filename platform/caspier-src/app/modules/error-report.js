/* error-report — uncaught errors of the ONLINE platform page go to its own server (POST /api/client-error), so the team
   sees what breaks on students' phones. Privacy first: nothing personal leaves the page — no URL query / fragment, no
   e-mail, no digit runs (phones, ids), no long tokens, no stack, no page text; at most 5 distinct reports per page load,
   each kind once (deduplicated by message + file + line). The standalone / artifact build never sends anything. */
(function (root) {
  'use strict';
  var D = root.document, sent = Object.create(null), count = 0, MAX = 5;
  function online() { try { return D.documentElement.getAttribute('data-build') === 'online' && /^https:$/.test(root.location.protocol); } catch (e) { return false; } }
  function scrub(s, max) {
    return String(s == null ? '' : s)
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
      .replace(/(https?:\/\/[^\s?#'"]*)[?#][^\s'"]*/g, '$1')
      .replace(/(blob:)?https?:\/\/[^\s/'"]+/g, '')
      .replace(/[A-Za-z0-9_-]{24,}/g, '[x]')
      .replace(/[+]?\d[\d\s-]{4,}\d/g, '#')
      .replace(/[\u06F0-\u06F9\u0660-\u0669]{4,}/g, '#')
      .replace(/\s+/g, ' ').trim().slice(0, max);
  }
  function file(src) { return scrub(String(src || '').replace(/[?#].*$/, '').split('/').pop(), 80); }
  function report(kind, message, source, line, col) {
    if (!online() || count >= MAX) return;
    var m = scrub(message, 200) || '(no message)', f = file(source), key = kind + '|' + m + '|' + f + '|' + (line | 0);
    if (sent[key]) return;
    sent[key] = 1; count++;
    var body = JSON.stringify({ kind: kind, message: m, source: f, line: line | 0, col: col | 0, build: (D.documentElement.getAttribute('data-ui') || '') });
    try {
      root.fetch('/api/client-error', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body, credentials: 'same-origin', keepalive: true, cache: 'no-store' })
        .catch(function () { /* reporting must never cause another error */ });
    } catch (e) { /* no fetch: nothing to do */ }
  }
  root.addEventListener('error', function (ev) {
    if (ev && ev.target && ev.target !== root && ev.target.tagName) { report('resource', 'failed to load ' + String(ev.target.tagName).toLowerCase(), ev.target.src || ev.target.href || '', 0, 0); return; }
    report('error', ev && (ev.message || (ev.error && ev.error.message)), ev && ev.filename, ev && ev.lineno, ev && ev.colno);
  }, true);
  root.addEventListener('unhandledrejection', function (ev) {
    var r = ev && ev.reason;
    report('unhandledrejection', r && (r.message || (typeof r === 'string' ? r : r.name)) || 'rejected', '', 0, 0);
  });
})(window);
