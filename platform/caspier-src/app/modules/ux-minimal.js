/* ============================================================================
   کاسپیر — MINIMAL SCREENS  (v17)

   Each main screen now has ONE clear primary action and a calm, short page; nothing was removed — the secondary parts
   are tucked behind a single «بیشتر» entry per screen (a disclosure button, aria-expanded/aria-controls, 48 px tall):
     خانه     primary: the composer («هر چیزی می‌خوای بپرس…»)   more: the starter shortcuts + today's numbers
     تمرین    primary: تمرین هوشمند (+ the timed exam)           more: the other practice modes
     پیشرفت   primary: the summary + «قدم بعدی»                  more: trend, mastery map, concept map, DNA, review route
   Elements keep their ids and classes (they are moved, not rebuilt), so every renderer keeps working. UxMore.reveal(el|selector)
   opens the group that holds an element (the assistant uses it when it points at a widget). Classic script, ES5, no innerHTML.
   ========================================================================== */
(function (root) {
  'use strict';
  var doc = root.document; if (!doc) return;
  var groups = {};
  function q(sel, ctx) { return (ctx || doc).querySelector(sel); }
  function qa(sel, ctx) { return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel)); }
  function setOpen(name, open) {
    var g = groups[name]; if (!g) return;
    g.box.hidden = !open; g.btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    g.lbl.textContent = open ? g.less : g.more;
    g.btn.classList.toggle('is-open', open);
  }
  function tuck(name, nodes, more, less, opts) {
    nodes = nodes.filter(Boolean); if (!nodes.length || groups[name]) return null;
    var first = nodes[0], host = (opts && opts.host) || first.parentNode;
    var btn = doc.createElement('button'); btn.type = 'button'; btn.className = 'mx-more-btn'; btn.setAttribute('data-mx', name);
    btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', 'mx-' + name);
    var lbl = doc.createElement('span'); lbl.textContent = more; btn.appendChild(lbl);
    var ch = doc.createElement('i'); ch.className = 'mx-chev'; ch.setAttribute('aria-hidden', 'true'); btn.appendChild(ch);
    var box = doc.createElement('div'); box.className = 'mx-more ' + ((opts && opts.cls) || ''); box.id = 'mx-' + name; box.hidden = true;
    if (opts && opts.before) host.insertBefore(btn, opts.before); else host.insertBefore(btn, first.parentNode === host ? first : null);
    host.insertBefore(box, btn.nextSibling);
    nodes.forEach(function (n) { box.appendChild(n); });
    groups[name] = { btn: btn, box: box, lbl: lbl, more: more, less: less };
    btn.addEventListener('click', function () { setOpen(name, box.hidden); });
    return groups[name];
  }
  function home() {
    var main = q('[data-view="home"] .home-main'); if (!main) return;
    var stats = qa('[data-view="home"] .home-side .side-card').filter(function (c) { return !c.classList.contains('today-card'); });
    var nodes = [q('.starter-label', main), q('.starter-grid', main)].concat(stats);
    tuck('home', nodes, 'ابزارهای بیشتر', 'بستن ابزارها', { host: main, cls: 'mx-home' });
  }
  function practice() {
    var grid = q('[data-view="practice"] .mode-grid'); if (!grid) return;
    var rest = qa('.mode-card', grid).filter(function (c) { return !c.classList.contains('featured') && c.id !== 'examSimCard'; });
    if (!rest.length) return;
    var inner = doc.createElement('div'); inner.className = 'mode-grid';
    var g = tuck('practice', [inner], 'حالت‌های بیشتر', 'بستن حالت‌ها', { host: grid.parentNode, cls: 'mx-practice', before: grid.nextSibling });
    if (g) rest.forEach(function (c) { inner.appendChild(c); });
  }
  function progress() {
    var grid = q('[data-view="progress"] .progress-grid'); if (!grid) return;
    tuck('progress', ['.atlas-trend', '.atlas-mastery', '.atlas-concepts', '.atlas-dna', '.atlas-road'].map(function (s) { return q(s, grid); }),
      'جزئیات بیشتر', 'بستن جزئیات', { host: grid, cls: 'mx-progress' });
  }
  function reveal(x) {
    var el = typeof x === 'string' ? q(x) : x; if (!el || !el.closest) return false;
    var box = el.closest('.mx-more'); if (!box) return false;
    Object.keys(groups).forEach(function (k) { if (groups[k].box === box) setOpen(k, true); });
    return true;
  }
  function boot() {
    doc.documentElement.classList.add('ux17');
    try { home(); practice(); progress(); } catch (e) { /* never break the app over layout */ }
  }
  root.UxMore = { reveal: reveal, open: function (n) { setOpen(n, true); }, close: function (n) { setOpen(n, false); }, get groups() { return Object.keys(groups); } };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot); else boot();
})(typeof window !== 'undefined' ? window : this);
