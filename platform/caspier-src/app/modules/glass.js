
/* =====================================================================
   glass.js — the p1 "liquid glass" motion language for کاسپیر.

   The material itself (translucent blur, chromatic edges, jelly presses,
   entrances) is pure CSS in index.html under html[data-glass="liquid"].
   This file adds the parts CSS cannot do:

     1. Hero cards   spring-driven 3D tilt toward the pointer, a specular
                     highlight that follows it, and a hue angle for the rim.
     2. Living dock  a liquid pill that slides (and stretches) to the active
                     nav item, plus macOS-style magnification of the icons.
     3. Particles    small liquid bursts on primary actions and right answers.
     4. Cursor lens  the little refracting glass bead (mouse only).
     5. View entrances  a staggered rise each time a view becomes active.

   Rules it keeps:
     - Off when Settings.glass !== 'liquid' (it removes its own inline styles).
     - No tilt/particles when motion is off (body.motion-still) or when the OS
       asks for reduced motion — the specular highlight stays, it is not motion.
     - One rAF loop, and it sleeps whenever nothing is moving.
     - No network, no storage, no module syntax: safe on file://.
   ===================================================================== */
(function () {
  'use strict';

  var root = document.documentElement;
  var HERO = '.panel-card,.continue-card,.side-card,.starter-card,.mode-card,.exam-intro-card,.plan-price-card,.trend-box';
  var mqReduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  var mqFine = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : null;

  function on() { return root.getAttribute('data-glass') === 'liquid' && root.getAttribute('data-perf') !== 'lite'; }
  function still() { return !!(document.body && document.body.classList.contains('motion-still')); }
  function lowMotion() { return still() || !!(mqReduce && mqReduce.matches); }
  function plain() { return !!(document.body && document.body.classList.contains('opt-no-transparency')); }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /* damped spring, same integrator as p1 */
  function Spring(x, k, c) { this.x = x; this.t = x; this.v = 0; this.k = k; this.c = c; }
  Spring.prototype.step = function (dt) {
    var n = Math.max(1, Math.ceil(dt / 0.006)), h = dt / n;
    for (var i = 0; i < n; i++) {
      var a = -this.k * (this.x - this.t) - this.c * this.v;
      this.v += a * h; this.x += this.v * h;
    }
    return this.x;
  };
  Spring.prototype.settled = function () { return Math.abs(this.x - this.t) < 0.004 && Math.abs(this.v) < 0.01; };

  /* ---------------------------------------------------------------- pointer */
  var ptr = { x: -999, y: -999, vx: 0, vy: 0, lx: 0, ly: 0, lt: 0, type: 'mouse', inside: false, down: false };
  addEventListener('pointermove', function (e) {
    var now = performance.now(), dt = Math.max(1, now - ptr.lt);
    ptr.vx = (e.clientX - ptr.x) / dt * 16; ptr.vy = (e.clientY - ptr.y) / dt * 16;
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.lt = now; ptr.type = e.pointerType || 'mouse'; ptr.inside = true;
    ptr.field = !!(e.target && e.target.closest && e.target.closest('input,textarea,select,[contenteditable]'));
    wake();
  }, { passive: true });
  addEventListener('pointerdown', function (e) {
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.type = e.pointerType || 'mouse'; ptr.down = true; ptr.inside = true;
    pressHero(e.target, e.clientX, e.clientY);
    wake();
  }, { passive: true });
  addEventListener('pointerup', function (e) {
    ptr.down = false; if (e.pointerType && e.pointerType !== 'mouse') ptr.inside = false; wake();
  }, { passive: true });
  document.addEventListener('mouseleave', function () { ptr.inside = false; wake(); });
  addEventListener('scroll', function () { dirty = true; wake(); }, { passive: true, capture: true });
  addEventListener('resize', function () { dirty = true; navDirty = true; wake(); });

  /* ----------------------------------------------------------- hero cards */
  var heroes = [];
  var dirty = true;
  var io = null;

  function tagHeroes() {
    if (!on()) return;
    var found = document.querySelectorAll(HERO), i, el, h, k;
    var alive = [];
    for (i = 0; i < found.length; i++) {
      el = found[i];
      if (el.parentElement && el.parentElement.closest(HERO)) continue;      /* no nested tilt */
      h = null;
      for (k = 0; k < heroes.length; k++) if (heroes[k].el === el) { h = heroes[k]; break; }
      if (!h) {
        h = { el: el, rx: new Spring(0, 150, 13), ry: new Spring(0, 150, 13), glow: new Spring(0, 90, 16),
              gx: new Spring(0, 34, 4.5), r: null, vis: true };
        el.classList.add('lg-hero');
        var pc = getComputedStyle(el, '::before').content, pa = getComputedStyle(el, '::after').content;
        var free = (pc === 'none' || pc === 'normal' || !pc) && (pa === 'none' || pa === 'normal' || !pa);
        if (free) el.classList.add('lg-rim');
        if (io) io.observe(el);
        heroes.push(h);
      }
      alive.push(h);
    }
    for (k = heroes.length - 1; k >= 0; k--) {
      if (alive.indexOf(heroes[k]) < 0) {
        if (io) io.unobserve(heroes[k].el);
        clearHero(heroes[k].el);
        heroes.splice(k, 1);
      }
    }
    dirty = true;
  }

  function clearHero(el) {
    el.style.transform = '';
    el.style.removeProperty('--mx'); el.style.removeProperty('--my');
    el.style.removeProperty('--glow'); el.style.removeProperty('--ang'); el.style.removeProperty('--lg-gx');
  }

  function untagAll() {
    for (var i = 0; i < heroes.length; i++) {
      clearHero(heroes[i].el);
      heroes[i].el.classList.remove('lg-hero', 'lg-rim', 'lg-paused');
      if (io) io.unobserve(heroes[i].el);
    }
    heroes = [];
    var items = document.querySelectorAll('.nav-item svg');
    for (var j = 0; j < items.length; j++) items[j].style.transform = '';
  }

  /* a finger or click squashes the card like putty, then it springs back */
  function pressHero(target, x, y) {
    if (!on() || lowMotion() || !target || !target.closest) return;
    var card = target.closest('.lg-hero');
    if (!card) return;
    for (var i = 0; i < heroes.length; i++) if (heroes[i].el === card) {
      var r = card.getBoundingClientRect();
      var nx = (x - (r.left + r.width / 2)) / (r.width / 2), ny = (y - (r.top + r.height / 2)) / (r.height / 2);
      heroes[i].ry.v += clamp(nx, -1, 1) * 38; heroes[i].rx.v -= clamp(ny, -1, 1) * 30;
      heroes[i].gx.v += 70;
      wake();
    }
  }

  function stepHeroes(dt) {
    var busy = false, i, h, r, near, inside, nx, ny, amp, ampX, calm = lowMotion(), fine = ptr.type === 'mouse';
    for (i = 0; i < heroes.length; i++) {
      h = heroes[i];
      if (dirty || !h.r) h.r = h.el.getBoundingClientRect();
      r = h.r;
      if (!h.vis || r.bottom < -80 || r.top > innerHeight + 80) continue;
      var m = 70;
      near = ptr.inside && fine && ptr.x > r.left - m && ptr.x < r.right + m && ptr.y > r.top - m && ptr.y < r.bottom + m;
      inside = near && ptr.x > r.left && ptr.x < r.right && ptr.y > r.top && ptr.y < r.bottom;
      nx = (ptr.x - (r.left + r.width / 2)) / (r.width / 2);
      ny = (ptr.y - (r.top + r.height / 2)) / (r.height / 2);
      amp = calm ? 0 : 5; ampX = amp * clamp(360 / r.height, 0.35, 1);
      h.ry.t = near ? clamp(nx, -1.2, 1.2) * amp : 0;
      h.rx.t = near ? -clamp(ny, -1.2, 1.2) * ampX : 0;
      h.glow.t = near ? 1 : 0;
      if (inside && !calm) h.gx.v += ptr.vx * 0.0009 * 60;
      h.gx.t = h.ry.x * 1.1;
      h.rx.step(dt); h.ry.step(dt); h.glow.step(dt); h.gx.step(dt);
      h.gx.x = clamp(h.gx.x, -16, 16);

      var settled = h.rx.settled() && h.ry.settled() && h.glow.settled() && h.gx.settled() && !near;
      if (settled) {
        if (h.el.style.transform) h.el.style.transform = '';
        if (h.el.style.getPropertyValue('--glow') !== '0') {
          h.el.style.setProperty('--glow', '0'); h.el.style.setProperty('--lg-gx', '0px');
        }
        continue;
      }
      busy = true;
      if (!calm) h.el.style.transform = 'perspective(1000px) rotateX(' + h.rx.x.toFixed(3) + 'deg) rotateY(' + h.ry.x.toFixed(3) + 'deg)';
      h.el.style.setProperty('--mx', ((ptr.x - r.left) / r.width * 100).toFixed(1) + '%');
      h.el.style.setProperty('--my', ((ptr.y - r.top) / r.height * 100).toFixed(1) + '%');
      h.el.style.setProperty('--glow', clamp(h.glow.x, 0, 1).toFixed(3));
      h.el.style.setProperty('--ang', (Math.atan2(ny, nx) * 57.3 + 90).toFixed(1) + 'deg');
      h.el.style.setProperty('--lg-gx', h.gx.x.toFixed(2) + 'px');
    }
    dirty = false;
    return busy;
  }

  /* ----------------------------------------------------------- living dock */
  var navs = [];
  var navDirty = true;

  function buildNav(nav) {
    var vertical = nav.classList.contains('sidenav');
    var ind = document.createElement('i');
    ind.className = 'lg-ind'; ind.setAttribute('aria-hidden', 'true');
    nav.appendChild(ind);
    var n = {
      el: nav, ind: ind, vertical: vertical, items: [],
      x: new Spring(0, 260, 19), y: new Spring(0, 260, 19), w: new Spring(0, 300, 22), h: new Spring(0, 300, 22),
      placed: false, mag: false
    };
    function collect() {
      var els = nav.querySelectorAll('.nav-item'), out = [];
      for (var i = 0; i < els.length; i++) out.push({ el: els[i], svg: els[i].querySelector('svg'), s: new Spring(1, 320, 17) });
      n.items = out;
    }
    collect();
    nav.addEventListener('pointermove', function (e) {
      if (!on() || lowMotion()) return;
      n.mag = true; n.px = e.clientX; n.py = e.clientY; wake();
    }, { passive: true });
    var leave = function () { n.mag = false; wake(); };
    nav.addEventListener('pointerleave', leave);
    nav.addEventListener('pointerup', leave);
    nav.addEventListener('pointercancel', leave);
    if (window.MutationObserver) {
      new MutationObserver(function () { navDirty = true; wake(); }).observe(nav, { attributes: true, subtree: true, attributeFilter: ['class'] });
    }
    if (window.ResizeObserver) new ResizeObserver(function () { navDirty = true; wake(); }).observe(nav);
    navs.push(n);
  }

  function placeIndicator(n, snap) {
    var active = n.el.querySelector('.nav-item.active');
    if (!active || !n.el.offsetWidth) { n.ind.classList.remove('on'); return; }
    var x = active.offsetLeft, y = active.offsetTop, w = active.offsetWidth, h = active.offsetHeight;
    n.x.t = x; n.y.t = y; n.w.t = w; n.h.t = h;
    if (snap || !n.placed) { n.x.x = x; n.y.x = y; n.w.x = w; n.h.x = h; n.x.v = n.y.v = n.w.v = n.h.v = 0; n.placed = true; }
    n.ind.classList.add('on');
  }

  function stepNav(n, dt) {
    if (!n.el.offsetWidth) return false;
    var busy = false, i, it;
    if (navDirty) { placeIndicator(n, false); }
    n.x.step(dt); n.y.step(dt); n.w.step(dt); n.h.step(dt);
    var moving = !(n.x.settled() && n.y.settled() && n.w.settled() && n.h.settled());
    if (moving || navDirty) {
      var vx = n.x.v, vy = n.y.v;
      var sx = 1 + Math.min(Math.abs(vx) * 0.00045, 0.35), sy = 1 + Math.min(Math.abs(vy) * 0.00045, 0.35);
      n.ind.style.width = Math.max(0, n.w.x).toFixed(1) + 'px';
      n.ind.style.height = Math.max(0, n.h.x).toFixed(1) + 'px';
      n.ind.style.transform = 'translate(' + n.x.x.toFixed(2) + 'px,' + n.y.x.toFixed(2) + 'px) scale(' +
        (n.vertical ? 1 : sx).toFixed(3) + ',' + (n.vertical ? sy : 1 / Math.sqrt(sx)).toFixed(3) + ')';
      busy = busy || moving;
    }
    /* magnification */
    for (i = 0; i < n.items.length; i++) {
      it = n.items[i];
      if (!it.svg) continue;
      var target = 1;
      if (n.mag && !lowMotion()) {
        var r = it.el.getBoundingClientRect();
        var d = n.vertical ? Math.abs(n.py - (r.top + r.height / 2)) : Math.abs(n.px - (r.left + r.width / 2));
        var size = n.vertical ? r.height : r.width;
        var q = d / (size * 0.95);
        target = 1 + 0.42 * Math.exp(-q * q);
      }
      it.s.t = target; it.s.step(dt);
      if (!it.s.settled() || target !== 1) {
        var s = it.s.x, lift = (s - 1) * 9;
        it.svg.style.transform = n.vertical ? 'translateX(' + (-(s - 1) * 6).toFixed(2) + 'px) scale(' + s.toFixed(3) + ')'
                                            : 'translateY(' + (-lift).toFixed(2) + 'px) scale(' + s.toFixed(3) + ')';
        busy = true;
      } else if (it.svg.style.transform) it.svg.style.transform = '';
    }
    return busy;
  }

  /* ------------------------------------------------------------ particles */
  var fx = null, fxc = null, parts = [], fxW = 0, fxH = 0, fxDirty = false;
  var PASTEL = ['rgba(240,150,120,.9)', 'rgba(130,215,200,.9)', 'rgba(150,160,250,.9)', 'rgba(240,120,150,.9)', 'rgba(246,214,120,.9)'];

  function ensureFx() {
    if (fx) return true;
    fx = document.createElement('canvas');
    fx.id = 'lgfx'; fx.setAttribute('aria-hidden', 'true');
    document.body.appendChild(fx);
    fxc = fx.getContext && fx.getContext('2d');
    if (!fxc) { fx = null; return false; }
    sizeFx();
    return true;
  }
  function sizeFx() {
    if (!fx) return;
    var d = Math.min(window.devicePixelRatio || 1, 2);
    if (fxW !== innerWidth || fxH !== innerHeight) {
      fxW = innerWidth; fxH = innerHeight; fx.width = fxW * d; fx.height = fxH * d;
      fxc.setTransform(d, 0, 0, d, 0, 0);
    }
  }
  function accentRgba(a) {
    try {
      var c = window.Settings && Settings.accentRGB();
      if (c) return 'rgba(' + Math.round(c[0] * 255) + ',' + Math.round(c[1] * 255) + ',' + Math.round(c[2] * 255) + ',' + a + ')';
    } catch (e) {}
    return 'rgba(22,87,245,' + a + ')';
  }
  function burst(x, y, n, power, cols) {
    return; /* v10: coloured touch particles removed */
    if (!on() || lowMotion() || !ensureFx()) return;
    sizeFx();
    var pal = cols || [accentRgba(0.9), accentRgba(0.9)].concat(PASTEL);
    n = n || 18; power = power || 1;
    for (var i = 0; i < n && parts.length < 160; i++) {
      var a = Math.random() * Math.PI * 2, sp = (120 + Math.random() * 380) * power;
      parts.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 150 * power, r: 2.5 + Math.random() * 5,
                   life: 1, dec: 0.75 + Math.random() * 0.9, col: pal[(Math.random() * pal.length) | 0] });
    }
    wake();
  }
  function stepFx(dt) {
    if (!fxc) return false;
    if (!parts.length) { if (fxDirty) { fxc.clearRect(0, 0, fxW, fxH); fxDirty = false; } return false; }
    fxc.clearRect(0, 0, fxW, fxH);
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.vy += 820 * dt; p.vx *= Math.pow(0.3, dt); p.x += p.vx * dt; p.y += p.vy * dt; p.life -= p.dec * dt;
      if (p.life <= 0 || p.y > fxH + 40) { parts.splice(i, 1); continue; }
      var r = p.r * (0.4 + 0.6 * p.life), st = 1 + Math.min(Math.hypot(p.vx, p.vy) / 900, 1.2);
      fxc.save(); fxc.translate(p.x, p.y); fxc.rotate(Math.atan2(p.vy, p.vx));
      fxc.globalAlpha = Math.min(1, p.life * 1.4); fxc.fillStyle = p.col;
      fxc.beginPath(); fxc.ellipse(0, 0, r * st, r / Math.sqrt(st), 0, 0, Math.PI * 2); fxc.fill();
      fxc.fillStyle = 'rgba(255,255,255,.75)';
      fxc.beginPath(); fxc.arc(-r * 0.2 * st, -r * 0.3, r * 0.3, 0, Math.PI * 2); fxc.fill();
      fxc.restore();
    }
    fxDirty = true;
    return true;
  }
  function burstAt(el, n, power, cols) {
    var r = el.getBoundingClientRect();
    burst(r.left + r.width / 2, r.top + r.height / 2, n, power, cols);
  }

  document.addEventListener('click', function (e) {
    if (!on() || lowMotion() || !e.target || !e.target.closest) return;
    var t = e.target.closest('.btn-primary,.composer-send,.home-suggest-chip,.nav-item');
    if (!t) return;
    var x = e.clientX, y = e.clientY;
    if (!x && !y) { var r = t.getBoundingClientRect(); x = r.left + r.width / 2; y = r.top + r.height / 2; }
    burst(x, y, t.classList.contains('nav-item') ? 8 : 14, t.classList.contains('nav-item') ? 0.55 : 0.8);
  }, true);

  /* ----------------------------------------------------------- cursor lens */
  var lens = null, lx = new Spring(0, 520, 34), ly = new Spring(0, 520, 34), lensOn = false;
  function ensureLens() {
    if (lens || !(mqFine && mqFine.matches)) return !!lens;
    lens = document.createElement('div');
    lens.className = 'lg-lens'; lens.setAttribute('aria-hidden', 'true');
    document.body.appendChild(lens);
    return true;
  }
  function stepLens(dt) {
    if (!on() || !ensureLens() || plain()) { if (lens) lens.classList.remove('on'); return false; }
    var want = ptr.inside && ptr.type === 'mouse';
    if (ptr.field) want = false;
    if (want !== lensOn) { lensOn = want; lens.classList.toggle('on', want); if (want) { lx.x = lx.t = ptr.x; ly.x = ly.t = ptr.y; } }
    if (!lensOn) return false;
    lx.t = ptr.x; ly.t = ptr.y; lx.step(dt); ly.step(dt);
    var sp = Math.hypot(lx.v, ly.v), sc = 1 + Math.min(sp / 3000, 0.25) + (ptr.down ? -0.15 : 0);
    lens.style.transform = 'translate3d(' + lx.x.toFixed(1) + 'px,' + ly.x.toFixed(1) + 'px,0) scale(' + sc.toFixed(3) + ')';
    return !(lx.settled() && ly.settled());
  }

  /* ------------------------------------------------------- view entrances */
  function watchViews() {
    if (!window.MutationObserver) return;
    var views = document.querySelectorAll('.view'), i;
    var prev = {};
    for (i = 0; i < views.length; i++) prev[views[i].getAttribute('data-view')] = views[i].classList.contains('active');
    var mo = new MutationObserver(function (list) {
      for (var j = 0; j < list.length; j++) {
        var v = list[j].target, name = v.getAttribute('data-view'), now = v.classList.contains('active');
        if (now && !prev[name] && on()) {
          v.classList.remove('lg-enter'); void v.offsetWidth; v.classList.add('lg-enter');
          (function (el) { setTimeout(function () { el.classList.remove('lg-enter'); }, 1100); })(v);
          scan();
        }
        prev[name] = now;
      }
    });
    for (i = 0; i < views.length; i++) mo.observe(views[i], { attributes: true, attributeFilter: ['class'] });
  }

  /* right answers pop a burst of the good colour */
  function watchAnswers() {
    if (!window.MutationObserver) return;
    new MutationObserver(function (list) {
      if (!on() || lowMotion()) return;
      for (var i = 0; i < list.length; i++) {
        var t = list[i].target;
        if (t.classList && t.classList.contains('opt') && t.classList.contains('correct') && !t.__lgDone) {
          t.__lgDone = true;
          burstAt(t, 26, 1.1, ['rgba(63,208,104,.95)', 'rgba(130,215,200,.95)', 'rgba(246,214,120,.95)', accentRgba(0.9)]);
          setTimeout(function () { t.__lgDone = false; }, 900);
        }
      }
    }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class'] });
  }

  /* ------------------------------------------------------------ main loop */
  var raf = 0, last = 0, scanT = 0;

  function wake() { if (!raf && on()) { last = performance.now(); raf = requestAnimationFrame(frame); } }

  function frame(now) {
    raf = 0;
    if (!on()) return;
    var dt = Math.min(0.033, Math.max(0.001, (now - last) / 1000)); last = now;
    var busy = false;
    if (stepHeroes(dt)) busy = true;
    for (var i = 0; i < navs.length; i++) if (stepNav(navs[i], dt)) busy = true;
    navDirty = false;
    if (stepFx(dt)) busy = true;
    if (stepLens(dt)) busy = true;
    if (busy) raf = requestAnimationFrame(frame);
  }

  function scan() {
    if (!on()) return;
    clearTimeout(scanT);
    scanT = setTimeout(function () { tagHeroes(); wake(); }, 60);
  }

  function apply() {
    if (on()) {
      tagHeroes(); navDirty = true;
      for (var i = 0; i < navs.length; i++) placeIndicator(navs[i], true);
      wake();
    } else {
      untagAll();
      for (var k = 0; k < navs.length; k++) navs[k].ind.classList.remove('on');
      if (lens) lens.classList.remove('on');
      parts.length = 0; if (fxc) fxc.clearRect(0, 0, fxW, fxH);
    }
  }

  /* ----------------------------------------------------- adaptive quality */
  var quality = 'full', sampled = false;
  function setQuality(q) {
    quality = q === 'lite' ? 'lite' : 'full';
    if (quality === 'lite') root.setAttribute('data-glass-quality', 'lite');
    else root.removeAttribute('data-glass-quality');
    dirty = true; wake();
  }
  /* count real frames for ~2.2s once the page has settled; a median of two
     samples keeps one hiccup (font load, GC) from demoting a good device */
  function sampleFps(done) {
    var n = 0, t0 = 0;
    function f(t) {
      if (!t0) t0 = t;
      n++;
      if (t - t0 < 2200) requestAnimationFrame(f);
      else done(n / ((t - t0) / 1000));
    }
    requestAnimationFrame(f);
  }
  function judge() {
    if (sampled || !on() || document.hidden) return;
    sampled = true;
    var res = [];
    sampleFps(function (a) {
      res.push(a);
      setTimeout(function () {
        sampleFps(function (b) {
          res.push(b);
          var med = Math.max(res[0], res[1]);   /* the better of two: only a consistently slow device is demoted */
          window.LiquidGlass.fps = Math.round(med);
          if (med < 28) setQuality('lite');
        });
      }, 400);
    });
  }

  function init() {
    if ('IntersectionObserver' in window) {
      io = new IntersectionObserver(function (list) {
        for (var i = 0; i < list.length; i++) {
          for (var k = 0; k < heroes.length; k++) if (heroes[k].el === list[i].target) {
            heroes[k].vis = list[i].isIntersecting;
            heroes[k].el.classList.toggle('lg-paused', !list[i].isIntersecting);
          }
        }
      }, { rootMargin: '80px' });
    }
    var ns = document.querySelectorAll('.mainnav');
    for (var i = 0; i < ns.length; i++) buildNav(ns[i]);
    watchViews(); watchAnswers();
    /* views re-render their cards with innerHTML, so re-tag when the DOM under main changes */
    var main = document.querySelector('.main') || document.body;
    if (window.MutationObserver) new MutationObserver(scan).observe(main, { childList: true, subtree: true });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { navDirty = true; wake(); });
    if (window.Settings && Settings.onChange) Settings.onChange(function (S, key) {
      if (key === 'glass' || key === '*' || key === 'reduceTransparency' || key === 'motion' || key === 'performance') apply();
    });
    apply();
    setTimeout(judge, 2500);
  }

  window.LiquidGlass = {
    version: 'p1',
    enabled: on,
    burst: burst,
    quality: function () { return quality; },
    setQuality: setQuality,
    fps: null,
    rescan: function () { tagHeroes(); wake(); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

