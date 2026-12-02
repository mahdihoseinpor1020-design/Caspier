/* island13.js — the living ring of the v13 Activity Island (the Dynamic-Island-style action bar).
   island.js keeps owning EVERYTHING that matters (state machine, timer, persistence, agent runs, API).
   This file only draws one thing on top of it: the «wavy» focus ring of the expanded timer, learned from the
   N1 reference (Material-Expressive wavy progress):
     · the remaining time is a wavy arc whose amplitude follows the time left and flattens to a calm line at the end,
     · it flows slowly while running, speeds up when the timer turns urgent, and rests (flat, still) when paused.
   The fraction is read from what island.js already paints (the dash offset of its own dial) and the real remaining
   milliseconds from CaspierIsland.timer(), so the ring can never disagree with the digits.
   Safety: DOM API only (no innerHTML), no new window global (test hook hangs off CaspierMark), one rAF loop that
   exists only while the timer panel is open and visible, and nothing is injected under data-perf=lite,
   body.motion-still or prefers-reduced-motion (the original circle is used there). */
(function () {
  'use strict';
  var D = document, html = D.documentElement, NS = 'http://www.w3.org/2000/svg';
  var CX = 42, CY = 42, R = 36, WAVES = 10, SEG = 200, C0 = 2 * Math.PI * 36;
  var AMP = 1.7, AMP_URGENT = 2.0, AMP_REST = 0;

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

  /* ---- pure geometry (unit-tested) ----------------------------------------------------------------
     The remaining arc starts at 12 o'clock and runs counter-clockwise by frac·360° — exactly the orientation of
     island.js' own dial — so the two can be swapped without the eye noticing. The wave is a function of the
     GLOBAL angle (integer wave count) so crests keep their place while the arc shortens; both ends are tapered
     to amplitude 0 so the stroke never jumps at its caps. */
  function wavePath(frac, amp, phase) {
    frac = clamp(+frac || 0, 0, 1);
    if (frac < .002) return '';
    var sweep = frac * Math.PI * 2, n = Math.max(3, Math.ceil(SEG * frac)), d = '';
    for (var i = 0; i <= n; i++) {
      var t = i / n, a = -Math.PI / 2 - t * sweep;
      var taper = Math.min(1, t * 14, (1 - t) * 14);
      taper = taper * taper * (3 - 2 * taper);                         /* smoothstep */
      var r = R + amp * taper * Math.sin(WAVES * a + phase);
      d += (i ? 'L' : 'M') + (CX + r * Math.cos(a)).toFixed(2) + ' ' + (CY + r * Math.sin(a)).toFixed(2);
    }
    return d;
  }
  /* amplitude follows the time left: full from 30 % upward, then fading to a flat line */
  function ampFor(frac, urgent, paused) {
    if (paused) return AMP_REST * clamp(frac / .3, 0, 1);
    return (urgent ? AMP_URGENT : AMP) * clamp(frac / .3, 0, 1);
  }

  /* ---- the loop ---- */
  var isl = null, st = { raf: 0, last: 0, phase: 0, amp: 0, shown: null, off: '', total: 0 };

  function motionOK() {
    if (D.hidden) return false;
    if (html.getAttribute('data-perf') === 'lite') return false;
    if (D.body && D.body.classList.contains('motion-still')) return false;
    try { if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false; } catch (e) {}
    return true;
  }
  function dialOf() { return isl ? isl.querySelector('.isl-dial') : null; }

  function inject(dial) {
    var svg = D.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'isl-wave'); svg.setAttribute('viewBox', '0 0 84 84'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    var p = D.createElementNS(NS, 'path'); p.setAttribute('class', 'isl-wave-fg'); p.setAttribute('d', '');
    svg.appendChild(p); dial.appendChild(svg); dial.classList.add('has-wave');
    st.shown = null; st.off = ''; st.total = 0;
  }
  function cleanup() {
    if (st.raf) { cancelAnimationFrame(st.raf); st.raf = 0; }
    var dial = dialOf();
    if (dial) { dial.classList.remove('has-wave'); var w = dial.querySelector('.isl-wave'); if (w && w.parentNode) w.parentNode.removeChild(w); }
  }
  function wanted() {
    return !!(isl && isl.getAttribute('data-state') === 'expanded' && isl.getAttribute('data-kind') === 'timer' && dialOf() && motionOK());
  }

  function frame(ts) {
    st.raf = 0;
    if (!wanted()) { cleanup(); return; }
    var dial = dialOf(), path = dial.querySelector('.isl-wave-fg');
    if (!path) { inject(dial); path = dial.querySelector('.isl-wave-fg'); }
    var dt = st.last ? Math.min(.1, (ts - st.last) / 1000) : .016;
    if (st.last && ts - st.last < 30) { st.raf = requestAnimationFrame(frame); return; }      /* 30 fps is plenty for a slow wave */
    st.last = ts;

    var I = window.CaspierIsland, T = null;
    try { T = I && I.timer ? I.timer() : null; } catch (e) {}
    var fg = dial.querySelector('.isl-dial-fg'), offS = fg ? fg.style.strokeDashoffset : '';
    var fTarget = offS !== '' && isFinite(parseFloat(offS)) ? clamp(1 - parseFloat(offS) / C0, 0, 1) : 1;
    if (T && offS !== st.off) { st.off = offS; if (fTarget > .004 && T.leftMs > 0) st.total = T.leftMs / fTarget; }   /* calibrate: total = left / fraction painted at the same instant */
    var f = T && st.total > 0 ? clamp(T.leftMs / st.total, 0, 1) : fTarget;
    st.shown = st.shown == null ? f : st.shown + (f - st.shown) * (1 - Math.exp(-dt * 9));

    var paused = isl.getAttribute('data-paused') === '1', urgent = isl.getAttribute('data-urgent') === '1';
    st.amp += (ampFor(st.shown, urgent, paused) - st.amp) * (1 - Math.exp(-dt * 5));
    if (!paused) st.phase += dt * (urgent ? 3.6 : 1.7);
    path.setAttribute('d', wavePath(st.shown, st.amp, st.phase));
    st.raf = requestAnimationFrame(frame);
  }
  function ensure() {
    if (!wanted()) { cleanup(); return; }
    var dial = dialOf();
    if (!dial.querySelector('.isl-wave')) inject(dial);
    if (!st.raf) { st.last = 0; st.raf = requestAnimationFrame(frame); }
  }

  function start() {
    isl = D.getElementById('island');
    if (!isl) {
      if (typeof MutationObserver !== 'function' || !D.body) return;
      var bo = new MutationObserver(function () { if (D.getElementById('island')) { bo.disconnect(); start(); } });
      bo.observe(D.body, { childList: true }); return;
    }
    if (typeof MutationObserver === 'function') {
      /* the panel is rebuilt with innerHTML on every render → childList; state/kind/paused/urgent are attributes */
      new MutationObserver(ensure).observe(isl, { attributes: true, attributeFilter: ['data-state', 'data-kind', 'data-paused', 'data-urgent'], childList: true, subtree: true });
    }
    D.addEventListener('visibilitychange', ensure);
    ensure();
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', start); else start();

  /* test hook (pure helpers only) — hangs off the existing CaspierMark global so no new window global is introduced */
  try { if (window.CaspierMark) window.CaspierMark.island13 = { wavePath: wavePath, ampFor: ampFor }; } catch (e) {}
})();
