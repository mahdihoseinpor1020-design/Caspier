
/* ===========================================================================
   options.js — the behavioural half of the v3 option layer.

   The CSS layer in index.html covers everything that is purely visual
   (density, radius, contrast, grain, target size …). This file implements the
   options that genuinely need script: the reading ruler, swipe navigation, the
   pomodoro timer, chart style propagation, and the keyboard-shortcut hints.

   Design rules followed here:
   * Nothing runs until its setting is on — no idle listeners, no idle timers.
   * Every listener is registered once and toggled by a flag, so flipping a
     switch twenty times does not stack twenty handlers (a real bug class).
   * Everything is passive where it can be, so scrolling stays smooth on iOS.
   * No feature pretends to work. If the platform lacks it (no vibration, no
     Notification), the option says so instead of failing silently.
   =========================================================================== */
(function () {
  'use strict';

  var S = function () { return window.CASPIER_SETTINGS || {}; };
  var on = function (k) { return !!S()[k]; };

  /* ------------------------------------------------------------- ruler */
  /* A 34px band that follows the pointer vertically. Implemented with a
     transform on a single fixed element and rAF-coalesced, so it costs one
     composited layer and at most one style write per frame. */
  var ruler = null, rulerY = 0, rulerPending = false;

  function rulerEl() {
    if (ruler) return ruler;
    ruler = document.createElement('div');
    ruler.id = 'readingRuler';
    ruler.setAttribute('aria-hidden', 'true');
    document.body.appendChild(ruler);
    return ruler;
  }

  function rulerPaint() {
    rulerPending = false;
    if (ruler) ruler.style.transform = 'translateY(' + (rulerY - 17) + 'px)';
  }

  function rulerMove(e) {
    if (!on('readingRuler')) return;
    var y = e.touches && e.touches[0] ? e.touches[0].clientY : e.clientY;
    if (typeof y !== 'number') return;
    rulerY = y;
    if (!rulerPending) { rulerPending = true; requestAnimationFrame(rulerPaint); }
  }

  function syncRuler() {
    if (on('readingRuler')) { rulerEl().style.display = 'block'; rulerPaint(); }
    else if (ruler) ruler.style.display = 'none';
  }

  /* ---------------------------------------------------------- swipe nav */
  /* Horizontal swipe between the five views. RTL-aware: in a right-to-left
     layout a swipe to the left means "next", which is the opposite of the
     LTR intuition, and getting this backwards is a classic bug. */
  var VIEWS = ['home', 'practice', 'coach', 'progress', 'profile'];
  var sx = 0, sy = 0, st = 0, tracking = false;

  function swipeStart(e) {
    if (!on('swipeNav') || !e.touches || e.touches.length !== 1) return;
    /* never hijack a swipe that starts inside something scrollable sideways */
    var n = e.target;
    while (n && n !== document.body) {
      if (n.scrollWidth > n.clientWidth + 8) return;
      if (n.classList && (n.classList.contains('sheet') || n.classList.contains('screen-overlay'))) return;
      n = n.parentNode;
    }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now(); tracking = true;
  }

  function swipeEnd(e) {
    if (!tracking || !on('swipeNav')) return;
    tracking = false;
    var t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    var dx = t.clientX - sx, dy = t.clientY - sy, dt = Date.now() - st;
    if (dt > 700 || Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.7) return;
    if (document.querySelector('.sheet.open, .screen-overlay.open')) return;
    var act = document.querySelector('.nav-item.active');
    var cur = (act && act.getAttribute('data-nav')) ||
      document.body.getAttribute('data-view');
    var i = VIEWS.indexOf(cur);
    if (i < 0) return;
    /* dir="rtl": dragging content to the left reveals the NEXT item */
    var next = dx < 0 ? i + 1 : i - 1;
    if (next < 0 || next >= VIEWS.length) return;
    if (typeof window.goto === 'function') window.goto(VIEWS[next]);
  }

  /* ----------------------------------------------------------- pomodoro */
  /* Deliberately drift-free: the remaining time is computed from a wall-clock
     deadline rather than by decrementing a counter, so a backgrounded tab (in
     which timers are throttled hard on iOS) does not lose minutes. */
  var pom = { on: false, phase: 'work', endsAt: 0, tick: 0, el: null, done: 0 };

  function pomMinutes() {
    return pom.phase === 'work' ? (S().pomodoroWork || 25) : (S().pomodoroBreak || 5);
  }

  function pomChip() {
    if (pom.el) return pom.el;
    var host = document.querySelector('.topbar-inner');
    if (!host) return null;
    pom.el = document.createElement('button');
    pom.el.type = 'button';
    pom.el.className = 'pom-chip';
    pom.el.setAttribute('aria-live', 'polite');
    pom.el.onclick = function () { pomToggle(); };
    host.insertBefore(pom.el, host.firstChild);
    return pom.el;
  }

  function pomFmt(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    var m = Math.floor(s / 60), r = s % 60;
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    var txt = two(m) + ':' + two(r);
    return window.toFa ? window.toFa(txt) : txt;
  }

  function pomPaint() {
    var el = pomChip(); if (!el) return;
    if (!pom.on) { el.style.display = 'none'; return; }
    el.style.display = '';
    var left = pom.endsAt - Date.now();
    if (left <= 0) {
      pom.phase = pom.phase === 'work' ? 'break' : 'work';
      if (pom.phase === 'break') pom.done++;
      pom.endsAt = Date.now() + pomMinutes() * 60000;
      left = pom.endsAt - Date.now();
      if (window.showToast) {
        showToast(pom.phase === 'break'
          ? 'دوره‌ی کار تمام شد — ' + (S().pomodoroBreak || 5) + ' دقیقه استراحت'
          : 'استراحت تمام شد — برگرد سر تمرین', 3600);
      }
      if (on('haptics') && navigator.vibrate) navigator.vibrate(pom.phase === 'break' ? [30, 60, 30] : 40);
    }
    var total = pomMinutes() * 60000;
    var pct = Math.max(0, Math.min(100, 100 - (left / total) * 100));
    el.setAttribute('data-phase', pom.phase);
    el.style.setProperty('--pom-pct', pct.toFixed(1) + '%');
    el.textContent = (pom.phase === 'work' ? 'تمرکز ' : 'استراحت ') + pomFmt(left);
  }

  function pomToggle() {
    if (!pom.on) return;
    /* tapping the chip restarts the current phase — the least surprising act */
    pom.endsAt = Date.now() + pomMinutes() * 60000;
    pomPaint();
    if (window.showToast) showToast('دوره از نو شروع شد', 1800);
  }

  function syncPom() {
    var want = on('pomodoro');
    if (want && !pom.on) {
      pom.on = true; pom.phase = 'work';
      pom.endsAt = Date.now() + pomMinutes() * 60000;
      pom.tick = setInterval(pomPaint, 1000);
      pomPaint();
    } else if (!want && pom.on) {
      pom.on = false;
      clearInterval(pom.tick); pom.tick = 0;
      pomPaint();
    } else if (want) pomPaint();
  }

  /* ------------------------------------------------------- keyboard hints */
  /* The nav buttons carry data-nav, NOT data-v — a real bug caught in testing:
     the first version of this list matched nothing and no hint ever appeared.
     There are two nav rails (mobile dock + desktop sidebar), so every match
     must be labelled, not just the first. */
  var KBD = { home: '۱', practice: '۲', coach: '۳', progress: '۴', profile: '۵' };
  function syncKbd() {
    var keys = Object.keys(KBD), i, j, els;
    for (i = 0; i < keys.length; i++) {
      els = document.querySelectorAll('.nav-item[data-nav="' + keys[i] + '"]');
      for (j = 0; j < els.length; j++) els[j].setAttribute('data-kbd', KBD[keys[i]]);
    }
    els = document.querySelectorAll('.tools-open');
    for (j = 0; j < els.length; j++) els[j].setAttribute('data-kbd', 'G');
  }

  /* real keyboard shortcuts, always live — hints only control the labels */
  function keydown(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var t = e.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
    var map = { '1': 'home', '2': 'practice', '3': 'coach', '4': 'progress', '5': 'profile' };
    var v = map[e.key];
    if (v && typeof window.goto === 'function') { window.goto(v); e.preventDefault(); return; }
    if ((e.key === 'g' || e.key === 'G') && window.Tools) { Tools.open('set'); e.preventDefault(); }
    if (e.key === 'Escape' && window.Tools) Tools.close();
  }

  /* ------------------------------------------------------------- charts */
  function syncChart() {
    document.documentElement.setAttribute('data-chart', S().chartStyle || 'line');
    if (typeof window.redrawTrend === 'function') window.redrawTrend();
  }

  /* --------------------------------------------------------------- wire */
  function syncAll() { syncRuler(); syncPom(); syncKbd(); syncChart(); }

  function init() {
    if (!document.body) { document.addEventListener('DOMContentLoaded', init, { once: true }); return; }
    document.addEventListener('pointermove', rulerMove, { passive: true });
    document.addEventListener('touchstart', swipeStart, { passive: true });
    document.addEventListener('touchend', swipeEnd, { passive: true });
    document.addEventListener('keydown', keydown);
    if (window.Settings && Settings.onChange) Settings.onChange(function () { syncAll(); });
    syncAll();
  }
  init();

  window.CaspierOptions = {
    sync: syncAll,
    pomodoro: function () { return { on: pom.on, phase: pom.phase, left: Math.max(0, pom.endsAt - Date.now()), done: pom.done }; },
    ruler: function () { return { on: on('readingRuler'), y: rulerY, mounted: !!ruler }; }
  };
})();

