/* dock13.js — the "Capsule Dock" companion of the v13 redesign.
   The five tabs, their names and goto() stay exactly as they were. This module only adds ONE thing:
   a round «ابزارهای کوچک» launcher beside the dock (and at the foot of the side rail) that opens a glass
   popover with the app's seven small tools — the six existing decks (same names, same [data-open-deck]
   → refined.js opens them in the Island) plus the focus timer (CaspierIsland.startTimer).
   Motion: the popover grows out of the launcher (spring, blur → sharp), tiles stagger in.
   Safety: DOM API only (no innerHTML → Trusted Types / CSP safe), no new window global (test hook hangs off
   CaspierMark), pure placement maths (unit-tested), closes on Esc / outside tap / resize / view change,
   inert while closed, every effect has a data-perf=lite / motion-still / reduced-motion fallback in v13.css. */
(function () {
  'use strict';
  var D = document, html = D.documentElement, NS = 'http://www.w3.org/2000/svg';
  var GAP = 10, EDGE = 12;

  /* ---- the tools: names are the ones the app already uses (refined.js titles + the Island timer label) ---- */
  var TOOLS = [
    { k: 'breathing', t: 'یک دقیقه مکث',     ic: ['M3 9h11a3 3 0 1 0-3-3', 'M3 15h14a3 3 0 1 1-3 3', 'M3 12h7'] },
    { k: 'note',      t: 'یادداشت سریع',      ic: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'] },
    { k: 'checklist', t: 'مسیر این جلسه',     ic: ['M9 6h11M9 12h11M9 18h11', 'M3.5 6l1.2 1.2L7 5M3.5 12l1.2 1.2L7 11M3.5 18l1.2 1.2L7 17'] },
    { k: 'counter',   t: 'شمارنده‌ی تمرین',   ic: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 8v8M8 12h8'] },
    { k: 'recap',     t: 'کارنامه‌ی یادگیری', ic: ['M4 20V10M10 20V4M16 20v-7M22 20H2'] },
    { k: 'route',     t: 'قدم بعدی',          ic: ['M5 12h14M13 6l6 6-6 6'] }
  ];
  var TIMER_IC = ['M12 5a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'M12 9v4l2.5 2', 'M9.5 2.5h5'];
  var TIMER_MIN = [15, 25, 50];
  var CAPTION = 'ابزارهای کوچک، تمرکز بیشتر';

  function fa(n) { return String(n).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[d]; }); }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function el(tag, cls, text) { var e = D.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function svg(paths, cls) {
    var s = D.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    if (cls) s.setAttribute('class', cls);
    paths.forEach(function (d) { var p = D.createElementNS(NS, 'path'); p.setAttribute('d', d); s.appendChild(p); });
    return s;
  }
  function mmss(ms) { var s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60); s %= 60; return fa((m < 10 ? '0' : '') + m) + ':' + fa((s < 10 ? '0' : '') + s); }

  /* ---- pure placement maths (unit-tested). a = launcher rect, w/h = popover size, vw/vh = viewport.
          mode "bottom": above the launcher, hugging its edge;  mode "rail": beside the rail (host = its rect), bottoms aligned.
          Returns left/bottom (px, for position:fixed) and the transform-origin that points back at the launcher. */
  function placement(a, w, h, vw, vh, mode, host) {
    var cx = (a.left + a.right) / 2, cy = (a.top + a.bottom) / 2, left, bottom;
    if (mode === 'rail') {
      var e = host || a;                                    /* clear the whole rail, not just the launcher inside it */
      left = cx > vw / 2 ? e.left - w - GAP : e.right + GAP;
      bottom = vh - a.bottom;
    } else {
      left = cx > vw / 2 ? a.right - w : a.left;
      bottom = vh - a.top + GAP;
    }
    left = clamp(left, EDGE, Math.max(EDGE, vw - w - EDGE));
    bottom = clamp(bottom, EDGE, Math.max(EDGE, vh - h - EDGE));
    var top = vh - bottom - h;
    return { left: Math.round(left), bottom: Math.round(bottom), ox: Math.round(cx - left), oy: Math.round(cy - top) };
  }

  /* ---- build the popover once ---- */
  var pop, scrim, timerRow, runBox, chipBox, runTime, launchers = [], openBy = null, tick = 0, inited = false;

  function build() {
    scrim = el('div', 'dock-scrim'); scrim.setAttribute('aria-hidden', 'true');
    pop = el('div', 'dock-pop'); pop.id = 'dockPop';
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-modal', 'false'); pop.setAttribute('aria-label', 'ابزارهای کوچک');
    pop.setAttribute('data-open', '0'); pop.setAttribute('dir', 'rtl');
    pop.inert = true;

    var cap = el('div', 'dp-cap', CAPTION); cap.style.setProperty('--i', '0'); pop.appendChild(cap);

    /* timer: three one-tap durations, or the live status when one is already running */
    timerRow = el('div', 'dp-timer'); timerRow.setAttribute('data-tool', 'timer'); timerRow.style.setProperty('--i', '1');
    var head = el('div', 'dp-timer-head');
    var ic = el('span', 'dp-ic'); ic.appendChild(svg(TIMER_IC)); head.appendChild(ic);
    head.appendChild(el('b', 'dp-timer-title', 'تایمر تمرکز'));
    timerRow.appendChild(head);
    chipBox = el('div', 'dp-chips');
    TIMER_MIN.forEach(function (m) {
      var b = el('button', 'dp-chip'); b.type = 'button'; b.setAttribute('data-dock-timer', String(m));
      b.setAttribute('aria-label', 'شروع تایمر ' + fa(m) + ' دقیقه‌ای');
      b.appendChild(el('b', null, fa(m))); b.appendChild(el('span', null, 'دقیقه'));
      chipBox.appendChild(b);
    });
    timerRow.appendChild(chipBox);
    runBox = el('div', 'dp-run'); runBox.hidden = true;
    runTime = el('b', 'dp-run-time'); runTime.setAttribute('dir', 'ltr');
    var show = el('button', 'dp-chip dp-chip-go', 'نمایش در اکشن‌بار'); show.type = 'button'; show.setAttribute('data-dock-show', '1');
    runBox.appendChild(runTime); runBox.appendChild(show);
    timerRow.appendChild(runBox);
    pop.appendChild(timerRow);

    var grid = el('div', 'dp-grid');
    TOOLS.forEach(function (t, i) {
      var b = el('button', 'dp-tile'); b.type = 'button'; b.setAttribute('data-tool', t.k);
      b.setAttribute('data-open-deck', t.k);                      /* refined.js already listens for this on document */
      b.style.setProperty('--i', String(i + 2));
      var s = el('span', 'dp-ic'); s.appendChild(svg(t.ic)); b.appendChild(s);
      b.appendChild(el('span', 'dp-name', t.t));
      grid.appendChild(b);
    });
    pop.appendChild(grid);

    D.body.appendChild(scrim); D.body.appendChild(pop);

    /* a tile / chip chosen → the action happens in the Island; the popover gets out of the way */
    pop.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!t || !pop.contains(t)) return;
      var I = window.CaspierIsland;
      if (t.hasAttribute('data-dock-timer')) {
        var m = +t.getAttribute('data-dock-timer');
        if (I && I.startTimer && m > 0) { try { I.startTimer(m, 'تایمر تمرکز'); } catch (err) {} }
      } else if (t.hasAttribute('data-dock-show')) {
        var sh = D.querySelector('#island .isl-shell');
        if (sh && I && I.state && I.state().state !== 'expanded') sh.click();
      }
      close(true);
    });
    pop.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); close(true); } });
    scrim.addEventListener('pointerdown', function (e) { e.preventDefault(); close(false); });
  }

  /* timer row mirrors the real timer (CaspierIsland.timer()): idle → durations, running → live time + show */
  function paintTimer() {
    var I = window.CaspierIsland, t = null;
    try { t = I && I.timer ? I.timer() : null; } catch (e) {}
    var running = !!(t && (t.paused || t.leftMs > 0));
    chipBox.hidden = running; runBox.hidden = !running;
    timerRow.classList.toggle('is-run', running);
    if (running) runTime.textContent = (t.paused ? 'مکث · ' : '') + mmss(t.leftMs);
  }

  function setLaunchers(open) {
    launchers.forEach(function (b) { b.setAttribute('aria-expanded', open && b === openBy ? 'true' : 'false'); });
  }
  function haptic(p) { try { if (navigator.vibrate && !(window.Settings && window.Settings.get('haptics') === false)) navigator.vibrate(p); } catch (e) {} }

  function open(by) {
    if (!pop || !by) return;
    openBy = by;
    paintTimer();
    pop.style.maxHeight = Math.max(240, D.documentElement.clientHeight - 2 * EDGE) + 'px';
    var vw = html.clientWidth, vh = html.clientHeight;
    var mode = by.getAttribute('data-dock-plus') === 'rail' ? 'rail' : 'bottom';
    var wide = vh < 520;                                         /* landscape phone: one row of six tiles instead of a scrolling column */
    pop.classList.toggle('is-wide', wide);
    pop.style.width = Math.min(wide ? 560 : 336, vw - 2 * EDGE - (mode === 'rail' ? 100 : 0)) + 'px';
    var r = by.getBoundingClientRect(), hostEl = mode === 'rail' && by.closest ? by.closest('.sidenav') : null, hr = hostEl ? hostEl.getBoundingClientRect() : null;
    var p = placement({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }, pop.offsetWidth, pop.offsetHeight, vw, vh, mode,
      hr ? { left: hr.left, right: hr.right } : null);
    pop.style.left = p.left + 'px'; pop.style.bottom = p.bottom + 'px';
    pop.style.setProperty('--ox', p.ox + 'px'); pop.style.setProperty('--oy', p.oy + 'px');
    pop.inert = false;
    pop.setAttribute('data-open', '1'); scrim.setAttribute('data-open', '1');
    html.setAttribute('data-dock-open', '1');
    setLaunchers(true);
    haptic(8);
    clearInterval(tick); tick = setInterval(paintTimer, 1000);
    var first = pop.querySelector('.dp-chip:not([hidden]), .dp-tile');
    setTimeout(function () { try { if (pop.getAttribute('data-open') === '1' && first) first.focus({ preventScroll: true }); } catch (e) {} }, 60);
  }

  function close(refocus) {
    if (!pop || pop.getAttribute('data-open') !== '1') return;
    pop.setAttribute('data-open', '0'); scrim.setAttribute('data-open', '0');
    pop.inert = true;
    html.removeAttribute('data-dock-open');
    clearInterval(tick); tick = 0;
    var by = openBy; openBy = null;
    setLaunchers(false);
    if (refocus && by && D.contains(by)) { try { by.focus({ preventScroll: true }); } catch (e) {} }
  }

  function init() {
    if (inited || !D.body) return;
    launchers = [].slice.call(D.querySelectorAll('[data-dock-plus]'));
    if (!launchers.length) return;
    inited = true;
    build();
    launchers.forEach(function (b) {
      b.addEventListener('click', function () { if (openBy === b) close(true); else { if (openBy) close(false); open(b); } });
      b.removeAttribute('hidden');
    });
    html.setAttribute('data-dock13', '1');

    D.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(true); });
    /* a tab / any nav item pressed → the view changes, so the popover leaves */
    D.addEventListener('click', function (e) { if (e.target && e.target.closest && e.target.closest('.nav-item')) close(false); }, true);
    window.addEventListener('resize', function () { close(false); });
    window.addEventListener('orientationchange', function () { close(false); });
    window.addEventListener('blur', function () { close(false); });
    D.addEventListener('visibilitychange', function () { if (D.hidden) close(false); });
    pop.addEventListener('focusout', function (e) {
      var to = e.relatedTarget;
      if (to && !pop.contains(to) && !launchers.some(function (b) { return b === to; })) close(false);
    });
  }

  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', init); else init();

  /* test hook (pure helper only) — hangs off the existing CaspierMark global so no new window global is introduced */
  try { if (window.CaspierMark) window.CaspierMark.dock13 = { placement: placement, mmss: mmss }; } catch (e) {}
})();
