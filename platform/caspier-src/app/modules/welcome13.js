/* welcome13.js — the v13 Welcome stage: the Caspier mark "thinks", its mind opens, and the tools of learning
   (book, pencil, idea-bulb, flask, star, set-square, a «۲۰» score card, a graduation cap) fountain out of the slit of its eye,
   arc over, and settle into a slow depth-sorted orbit around the mark.

   The logo is NEVER redrawn here: the mark is the Caspier engine (caspier-mark.js, beat «hero» + data-stage), this file only
   adds a layer of small illustrated objects around it and talks to the engine through its public instance API
   (setState / pulse / nudge / destroy). It does not touch onboarding's copy, steps, handlers or storage.

   Choreography (Disney principles, tuned for calm — arousal stays low so it feels welcoming, not noisy):
     anticipation  the mark spins ("think") ≈1s before anything happens — a curiosity gap
     staging       one object at a time, big → small, every launch kicks the lid/sprout (engine pulse) + a soft flash + 6 sparks
     arcs          ballistic launch (gravity), then an UNDER-damped spring toward its orbit slot → overshoot & settle (follow-through)
     squash/stretch scale follows speed along the flight
     depth         the orbit is an ellipse: nearer items are bigger, brighter, in front of the head; farther ones sit BEHIND it
     play          tap an object → it is juggled (kicked up, then re-caught by its orbit); tap the head → it pulses and lobs one
     being heard   focusing/typing the name → the mark «listens»/«leans in» and the orbit quickens a little
     progress      every step change = a gentle Mexican wave through the orbit
     peak-end      the last «شروع کنیم» (or skip) → everything is drawn back INTO the mind, a final pulse, then the app opens
   Safety: DOM/SVG API only (no innerHTML → Trusted Types), no new window global (test hook on CaspierMark), one rAF loop that only
   exists while the overlay is open & visible, nothing animates under data-perf=lite / body.motion-still / reduced-motion (a calm
   still composition is shown instead), every listener is on the overlay itself. */
(function () {
  'use strict';
  var D = document, html = D.documentElement, NS = 'http://www.w3.org/2000/svg';

  /* ------------------------------------------------------------------------------------------------ geometry
     Logo units (the same numbers caspier-mark.js uses, LOGO.x/y/w/h): the tile's centre and the two ends of the slit between the
     upper and the lower lens of the eye — the opening the objects come out of. */
  var LOGO = { cx: 456, cy: 476.5, crown: { x: 456, y: 470 }, a: { x: 277, y: 492 }, b: { x: 635, y: 492 } };
  var RINGS = [{ rx: .30, ry: .19, dy: .06 }, { rx: .425, ry: .26, dy: .07 }];      /* rx × Sx (stage width, capped at 1.5·height), ry/dy × S (stage height) */
  var TILT = -.12;                                                                      /* radians: the orbit plane is slightly banked */
  var G = 3.5, FALL_MAX = .62;                                                          /* gravity (× S per s²), max ballistic time */
  var T0 = 1.05, GAP = .17;                                                              /* first launch (after the anticipation), gap between launches */
  var SPRING_K = 44, SPRING_C = 7.2;                                                    /* ζ ≈ .54 → one visible overshoot */

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function toStage(g, lx, ly) { return { x: g.ox + (lx - LOGO.cx) * g.scale, y: g.oy + (ly - LOGO.cy) * g.scale }; }
  function crownOf(g) { return toStage(g, LOGO.crown.x, LOGO.crown.y); }

  /* half-plane "outside the head" above the cut line, as a polygon in stage px (used only for the first instants of a launch,
     so an object really appears to rise OUT of the opening instead of popping on top of the skull) */
  function clipPolygon(g, W, H) {
    var a = toStage(g, LOGO.a.x, LOGO.a.y), b = toStage(g, LOGO.b.x, LOGO.b.y);
    var dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
    var nx = uy, ny = -ux, e = Math.max(W, H) * 2;
    var p0 = { x: a.x - ux * e, y: a.y - uy * e }, p1 = { x: b.x + ux * e, y: b.y + uy * e };
    return [p0, p1, { x: p1.x + nx * e, y: p1.y + ny * e }, { x: p0.x + nx * e, y: p0.y + ny * e }];
  }
  /* signed distance (px) from the cut line, positive = outside the head */
  function sideOf(g, x, y) {
    var a = toStage(g, LOGO.a.x, LOGO.a.y), b = toStage(g, LOGO.b.x, LOGO.b.y);
    var dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    return ((x - a.x) * dy / len) + ((y - a.y) * (-dx) / len);
  }
  /* the orbit slot of an item at a given spin: x,y in stage px, z in [-1,1] (+ = nearer the viewer) */
  function slotOf(ring, a0, spin, g) {
    var R = RINGS[ring], a = a0 + spin, rx = R.rx * (g.Sx || g.S), ry = R.ry * g.S, c = Math.cos(a), s = Math.sin(a);
    var x0 = rx * c, y0 = ry * s;
    return { x: g.cx + x0 * Math.cos(TILT) - y0 * Math.sin(TILT), y: g.cy + R.dy * g.S + x0 * Math.sin(TILT) + y0 * Math.cos(TILT), z: s };
  }
  /* pure integrators (unit-tested) */
  function stepBallistic(p, dt, g) { p.vy += g * dt; p.x += p.vx * dt; p.y += p.vy * dt; return p; }
  function stepSpring(p, tx, ty, dt, k, c) {
    var n = Math.max(1, Math.ceil(dt / .008)), h = dt / n;
    for (var i = 0; i < n; i++) {
      p.vx += (-k * (p.x - tx) - c * p.vx) * h; p.vy += (-k * (p.y - ty) - c * p.vy) * h;
      p.x += p.vx * h; p.y += p.vy * h;
    }
    return p;
  }
  /* depth look: nearer = bigger/brighter */
  function depthLook(z) { var u = (clamp(z, -1, 1) + 1) / 2; return { scale: .8 + .3 * u, alpha: .66 + .34 * u }; }

  /* ---------------------------------------------------------------------------------------------- the objects
     Hand-built SVG (64×64), lit from the top-left, one soft gradient per body — flat enough to sit with the logo's line style,
     rich enough to feel like objects. Colours are fixed (brand-neutral) except the book cover, which follows the accent. */
  function el(tag, attrs, kids) {
    var e = D.createElementNS(NS, tag), k;
    if (attrs) for (k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    if (kids) for (var i = 0; i < kids.length; i++) e.appendChild(kids[i]);
    return e;
  }
  var uid = 0;
  function grad(defs, stops, x1, y1, x2, y2) {
    var id = 'w13g' + (++uid);
    var g = el('linearGradient', { id: id, x1: x1 || 0, y1: y1 || 0, x2: x2 == null ? 0 : x2, y2: y2 == null ? 1 : y2 });
    stops.forEach(function (s) { g.appendChild(el('stop', { offset: s[0], 'stop-color': s[1] })); });
    defs.appendChild(g); return 'url(#' + id + ')';
  }
  function radial(defs, stops, cx, cy, r) {
    var id = 'w13g' + (++uid);
    var g = el('radialGradient', { id: id, cx: cx, cy: cy, r: r });
    stops.forEach(function (s) { g.appendChild(el('stop', { offset: s[0], 'stop-color': s[1] })); });
    defs.appendChild(g); return 'url(#' + id + ')';
  }
  /* One shared glass body + one ink glyph per object: same material as the app, nothing clip-art. Ink follows the theme, the accent detail follows the brand colour. */
  function tile(d, s) {
    var hi = radial(d, [[0, 'rgba(255,255,255,.62)'], [1, 'rgba(255,255,255,0)']], .26, .2, .8);
    var rim = grad(d, [[0, '#fff'], [.42, 'rgba(255,255,255,0)'], [.68, 'rgba(255,255,255,0)'], [1, '#fff']], 0, 0, 1, 1);
    s.appendChild(el('rect', { x: 2, y: 2, width: 60, height: 60, rx: 19, style: 'fill:var(--k-glass-strong)' }));
    s.appendChild(el('rect', { x: 2, y: 2, width: 60, height: 60, rx: 19, fill: hi }));
    s.appendChild(el('rect', { x: 2.6, y: 2.6, width: 58.8, height: 58.8, rx: 18.4, fill: 'none', stroke: rim, 'stroke-width': 1.2, style: 'opacity:var(--w13-rim,.9)' }));
  }
  var STROKE = ';stroke-width:2.1;stroke-linecap:round;stroke-linejoin:round';
  function ink(s, dd) { s.appendChild(el('path', { d: dd, style: 'fill:none;stroke:var(--text)' + STROKE })); }
  function acc(s, dd, fill) { s.appendChild(el('path', { d: dd, style: 'fill:' + (fill || 'none') + ';stroke:var(--accent)' + STROKE })); }
  var ART = {
    book: function (d, s) {
      tile(d, s);
      ink(s, 'M32 23 C27 20 21 19.5 15.5 21 V43 C21 41.5 27 42 32 45 C37 42 43 41.5 48.5 43 V21 C43 19.5 37 20 32 23');
      acc(s, 'M32 23 V45');
    },
    pencil: function (d, s) {
      tile(d, s);
      ink(s, 'M19 45.5 L22 37 L40 19 L46 25 L28 43 Z M36 23 L42 29');
      acc(s, 'M22 37 L28 43');
    },
    bulb: function (d, s) {
      tile(d, s);
      ink(s, 'M32 16 C24.5 16 20 21.5 20 27.5 C20 32 22.5 34.5 24.5 37 C25.5 38.3 26 39.5 26 41 H38 C38 39.5 38.5 38.3 39.5 37 C41.5 34.5 44 32 44 27.5 C44 21.5 39.5 16 32 16 Z M27.5 45 H36.5 M29.5 48.5 H34.5');
      acc(s, 'M29 31 L32 27 L35 31');
    },
    flask: function (d, s) {
      tile(d, s);
      ink(s, 'M27 16 H37 M28.5 16 V26 L19.5 42.5 C18 45.5 20 49 23.5 49 H40.5 C44 49 46 45.5 44.5 42.5 L35.5 26 V16');
      acc(s, 'M22.5 41.5 C27 39 33 44 41.5 40.5');
    },
    star: function (d, s) {
      tile(d, s);
      acc(s, 'M32 17.5 L35.82 27.24 L46.26 27.86 L38.18 34.51 L40.81 44.64 L32 39 L23.19 44.64 L25.82 34.51 L17.74 27.86 L28.18 27.24 Z', 'color-mix(in srgb,var(--accent) 20%,transparent)');
    },
    square: function (d, s) {
      tile(d, s);
      ink(s, 'M20 46 V18 L46 46 Z');
      acc(s, 'M26 40 V30 L36 40 Z');
    },
    card: function (d, s) {
      tile(d, s);
      ink(s, 'M20 19 H44 A5 5 0 0 1 49 24 V40 A5 5 0 0 1 44 45 H20 A5 5 0 0 1 15 40 V24 A5 5 0 0 1 20 19 Z');
      var t = el('text', { x: 32, y: 37.6, 'text-anchor': 'middle', 'font-size': 14.5, 'font-weight': 700, style: 'fill:var(--accent);font-family:Vazirmatn,system-ui,sans-serif' });
      t.textContent = '۲۰'; s.appendChild(t);
    },
    cap: function (d, s) {
      tile(d, s);
      ink(s, 'M32 20 L50 28 L32 36 L14 28 Z M22 32.5 V39.5 C26 42.5 38 42.5 42 39.5 V32.5');
      acc(s, 'M50 28 V37');
      s.appendChild(el('circle', { cx: 50, cy: 38.6, r: 1.7, style: 'fill:var(--accent)' }));
    }
  };
  function sprite(kind) {
    var svg = el('svg', { viewBox: '0 0 64 64', 'aria-hidden': 'true', focusable: 'false' }), defs = el('defs');
    svg.appendChild(defs); ART[kind](defs, svg); return svg;
  }

  /* launch order = a little story: the big, familiar things first. ring 0 = inner/small, 1 = outer/big. */
  var CAST = [
    { kind: 'book',   ring: 1, a0: .30, size: .215 }, { kind: 'pencil', ring: 0, a0: 1.15, size: .20 },
    { kind: 'bulb',   ring: 1, a0: 1.95, size: .175 }, { kind: 'flask',  ring: 0, a0: 2.85, size: .165 },
    { kind: 'star',   ring: 1, a0: 3.55, size: .135 }, { kind: 'square', ring: 0, a0: 4.35, size: .16 },
    { kind: 'card',   ring: 1, a0: 5.10, size: .17 },  { kind: 'cap',    ring: 0, a0: 5.85, size: .17 }
  ];

  /* ---------------------------------------------------------------------------------------------- runtime */
  var ov = null, stage = null, host = null, back = null, front = null, launch = null, flash = null;
  var inst = null, items = [], raf = 0, last = 0, T = 0, started = false, leaving = false, pass = false, shown = false;
  var spin = 0, spinSpeed = 1, spinTarget = 1, typing = false, steps = 0, stepNow = -1;
  var geo = { S: 300, Sx: 300, cx: 150, cy: 150, ox: 150, oy: 150, scale: .4 };
  var ro = null, timers = [], ptr = { x: 0, y: 0, tx: 0, ty: 0 }, flags = { think: false, solve: false, idle: false };

  function motionOK() { return !D.hidden && motionPref(); }
  function motionPref() {                                          /* the learner's / device's choice (lite, still, reduced) — not tab visibility */
    if (html.getAttribute('data-perf') === 'lite') return false;
    if (D.body && D.body.classList.contains('motion-still')) return false;
    try { if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false; } catch (e) {}
    return true;
  }
  function later(fn, ms) { var id = setTimeout(function () { var i = timers.indexOf(id); if (i >= 0) timers.splice(i, 1); fn(); }, ms); timers.push(id); return id; }
  function clearTimers() { timers.splice(0).forEach(clearTimeout); }

  function measure() {
    if (!stage) return;
    var r = stage.getBoundingClientRect(), S = Math.max(1, Math.min(r.width, r.height));
    var ratio = geo.S ? S / geo.S : 1;
    geo.S = S; geo.Sx = Math.min(r.width, S * 1.5); geo.cx = r.width / 2; geo.cy = r.height / 2;
    /* mirror the engine's own mapping (instance.scale / ox / oy) so the crown is exact; fall back to the same formula */
    if (inst && inst.scale) { geo.scale = inst.scale; geo.ox = inst.ox; geo.oy = inst.oy; }
    else { geo.scale = Math.min(r.width * .5 / 482, r.height * .5 / 467); geo.ox = r.width / 2; geo.oy = r.height / 2; }
    items.forEach(function (it) {
      if (Math.abs(ratio - 1) > .002) { it.x *= ratio; it.y *= ratio; it.vx *= ratio; it.vy *= ratio; }
      it.px = it.size * S; it.el.style.width = it.el.style.height = it.px.toFixed(1) + 'px'; it.el.style.margin = (-it.px / 2).toFixed(1) + 'px 0 0 ' + (-it.px / 2).toFixed(1) + 'px';
    });
    if (launch) {
      var P = clipPolygon(geo, r.width, r.height).map(function (p) { return p.x.toFixed(1) + 'px ' + p.y.toFixed(1) + 'px'; }).join(',');
      launch.style.clipPath = 'polygon(' + P + ')';
    }
  }

  function build() {
    items = CAST.map(function (c, i) {
      var w = D.createElement('div'); w.className = 'onb-item'; w.setAttribute('data-kind', c.kind);
      var inner = D.createElement('div'); inner.className = 'onb-item-in'; inner.appendChild(sprite(c.kind)); w.appendChild(inner);
      return { i: i, kind: c.kind, ring: c.ring, a0: c.a0, size: c.size, el: w, inner: inner, phase: 'wait', fresh: true, layer: null,
        x: 0, y: 0, vx: 0, vy: 0, rot: 0, vr: 0, sx: 1, sy: 1, k: 0, ph: Math.random() * 6.28, t: 0, hop: -1, at: 0, show: 0 };
    });
  }
  function put(it, layer) {
    if (it.layer === layer) return;
    it.layer = layer; layer.appendChild(it.el);
  }
  function layerFor(it, z) { return z < -.12 ? back : (z > .12 ? front : (it.layer === back ? back : front)); }

  /* ---- sparks & flash (Web Animations: no keyframes in CSS to keep alive, nothing left behind) ---- */
  function spark(x, y, n, spread, hue) {
    if (!launch || !launch.animate) return;
    for (var i = 0; i < n; i++) {
      var s = D.createElement('i'); s.className = 'onb-spark'; if (hue) s.setAttribute('data-h', hue);
      var a = -Math.PI / 2 + (Math.random() - .5) * spread, d = geo.S * (.08 + Math.random() * .17), sz = 2.5 + Math.random() * 3.2;
      s.style.cssText = 'left:' + x.toFixed(1) + 'px;top:' + y.toFixed(1) + 'px;width:' + sz.toFixed(1) + 'px;height:' + sz.toFixed(1) + 'px';
      front.appendChild(s);
      var an = s.animate([{ transform: 'translate(-50%,-50%) scale(.2)', opacity: 0 }, { transform: 'translate(-50%,-50%) scale(1)', opacity: 1, offset: .18 },
        { transform: 'translate(calc(-50% + ' + (Math.cos(a) * d).toFixed(1) + 'px), calc(-50% + ' + (Math.sin(a) * d + geo.S * .03).toFixed(1) + 'px)) scale(.1)', opacity: 0 }],
        { duration: 700 + Math.random() * 380, easing: 'cubic-bezier(.2,.7,.2,1)' });
      an.onfinish = (function (n2) { return function () { if (n2.parentNode) n2.parentNode.removeChild(n2); }; })(s);
    }
  }
  function flare(p, big) {
    if (!flash || !flash.animate) return;
    flash.style.left = p.x.toFixed(1) + 'px'; flash.style.top = p.y.toFixed(1) + 'px';
    flash.animate([{ transform: 'translate(-50%,-50%) scale(.2)', opacity: .95 }, { transform: 'translate(-50%,-50%) scale(' + (big ? 2.6 : 1.7) + ')', opacity: 0 }],
      { duration: big ? 900 : 620, easing: 'cubic-bezier(.2,.7,.2,1)' });
  }

  /* ---- launching ---- */
  function fire(it) {
    var o = crownOf(geo), S = geo.S;
    it.phase = 'launch'; it.t = 0; it.fresh = true;
    it.x = o.x; it.y = o.y + S * .012;
    var dir = it.i % 2 ? 1 : -1, spread = (.12 + Math.random() * .2) * S;
    it.vx = dir * spread * (it.ring ? 1.25 : .8) + (slotOf(it.ring, it.a0, spin, geo).x - o.x) * .55;
    it.vy = -S * Math.sqrt(2 * G * (.25 + Math.random() * .06 + (it.ring ? .05 : 0)));      /* apex ≈ .25–.36 S above the crown */
    it.vr = dir * (3.2 + Math.random() * 2.6);
    it.rot = dir * -.5; it.show = 0;
    put(it, launch);
    spark(o.x, o.y, 6, 2.1, it.ring ? 'a' : 'b');
    flare(o, false);
    /* the first launch pops the lid (one soft ripple); the rest only kick the lid & sprout — no ripple storm */
    if (inst) { try { if (it.i === 0 && inst.pulse) inst.pulse(.6); else if (inst.nudge) inst.nudge(1.3); } catch (e) {} }
  }
  function kick(it, power) {
    if (it.phase === 'wait' || leaving) return;
    var S = geo.S;
    it.phase = 'launch'; it.t = 0; it.fresh = false;
    it.vy = -S * Math.sqrt(2 * G * (.11 + .09 * power)); it.vx = (Math.random() - .5) * S * .22; it.vr = (Math.random() < .5 ? -1 : 1) * (2.2 + Math.random() * 2);
    spark(it.x, it.y, 5, 6.28, 'b');
    if (navigator.vibrate) { try { navigator.vibrate(6); } catch (e) {} }
  }
  function wave() {
    items.forEach(function (it) { if (it.phase === 'orbit') { it.hop = -it.i * .07; } });
    if (inst && inst.pulse) { try { inst.pulse(.35); } catch (e) {} }
  }

  /* ---- the frame loop ---- */
  function openNow() { return !!(ov && ov.classList.contains('open')); }
  function splashGone() { var s = D.getElementById('bootSplash'); return !s || s.classList.contains('done'); }

  function frame(ts) {
    raf = 0;
    if (!openNow() || D.hidden) { last = 0; return; }
    if (!motionPref()) { last = 0; if (shown && stage) { stage.classList.add('is-still'); placeStill(); } return; }      /* motion was switched off while open → calm composition */
    var dt = last ? Math.min(.05, (ts - last) / 1000) : .016; last = ts;
    if (!started) { if (splashGone()) { started = true; T = 0; } }
    else T += dt;

    if (started && !leaving) {
      if (!flags.think) { flags.think = true; if (inst && inst.setState) inst.setState('think'); }
      var endT = T0 + (items.length - 1) * GAP + .55;
      if (!flags.solve && T > endT) { flags.solve = true; if (inst && inst.setState) inst.setState('solve'); }              /* the "aha": one big ripple after the last launch */
      if (!flags.idle && T > endT + 1.5) { flags.idle = true; if (inst && inst.setState) inst.setState(typing ? 'type' : 'idle'); }
      for (var q = 0; q < items.length; q++) if (items[q].phase === 'wait' && T > T0 + q * GAP) fire(items[q]);
    }

    spinSpeed += (spinTarget - spinSpeed) * (1 - Math.exp(-dt * 3));
    spin += dt * .42 * spinSpeed;
    ptr.x += (ptr.tx - ptr.x) * (1 - Math.exp(-dt * 5)); ptr.y += (ptr.ty - ptr.y) * (1 - Math.exp(-dt * 5));
    stage.style.setProperty('--px', ptr.x.toFixed(3)); stage.style.setProperty('--py', ptr.y.toFixed(3));

    var S = geo.S, o = crownOf(geo);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.phase === 'wait') { it.el.style.opacity = 0; continue; }
      it.t += dt;
      var sl = slotOf(it.ring, it.a0 + (it.ring ? 0 : .6) * 0, spin * (it.ring ? 1 : 1.22), geo);
      if (it.phase === 'launch') {
        stepBallistic(it, dt, G * S);
        it.rot += it.vr * dt;
        var stretch = clamp(Math.abs(it.vy) / (S * 5.5), 0, .22);
        it.sy = 1 + stretch; it.sx = 1 - stretch * .6;
        it.show = Math.min(1, it.show + dt * 12);
        if (it.fresh && sideOf(geo, it.x, it.y) > it.px * .7) { it.fresh = false; put(it, layerFor(it, sl.z)); }
        if ((it.vy > 0 && it.t > .18) || it.t > FALL_MAX) { it.phase = 'orbit'; if (it.fresh) { it.fresh = false; put(it, layerFor(it, sl.z)); } }
      } else if (it.phase === 'orbit') {
        stepSpring(it, sl.x, sl.y + Math.sin(T * 1.3 + it.ph) * S * .008, dt, SPRING_K, SPRING_C);
        var tgt = Math.sin(T * .9 + it.ph) * .12 + (sl.z < 0 ? -.05 : .05) + (it.kind === 'pencil' ? 0 : 0);
        it.rot += ((tgt - it.rot) - 0) * (1 - Math.exp(-dt * 4)); it.vr *= .9;
        var speed = Math.hypot(it.vx, it.vy), st2 = clamp(speed / (S * 6), 0, .12);
        it.sy += ((1 + st2) - it.sy) * .3; it.sx += ((1 - st2 * .6) - it.sx) * .3;
        /* an object still travelling to its slot stays IN FRONT of the head; it only slips behind once it has settled on a back slot */
        put(it, Math.hypot(it.x - sl.x, it.y - sl.y) < S * .09 ? layerFor(it, sl.z) : front);
      } else if (it.phase === 'absorb') {
        it.at += dt;
        if (it.at > 0) {
          stepSpring(it, o.x, o.y, dt, 120, 15);
          it.rot += dt * 5; it.show = Math.max(0, it.show - dt * 1.5);
        }
      }
      var look = depthLook(it.phase === 'orbit' ? sl.z : .6), yoff = 0;
      if (it.hop > -1) {
        it.hop += dt; if (it.hop > 0) { var u = Math.min(1, it.hop / .6); yoff = -S * .07 * Math.sin(Math.PI * u) * (1 - u * .35); if (u >= 1) it.hop = -1; }
      }
      var sc = look.scale * (it.phase === 'absorb' ? clamp(1 - it.at * .9, .2, 1) : 1) * Math.min(1, it.show * 1.2 + .001);
      var op = it.phase === 'absorb' ? clamp(it.show, 0, 1) : look.alpha * Math.min(1, it.show);
      it.el.style.opacity = op.toFixed(3);
      it.el.style.transform = 'translate3d(' + it.x.toFixed(2) + 'px,' + (it.y + yoff).toFixed(2) + 'px,0) rotate(' + it.rot.toFixed(3) + 'rad) scale(' + (sc * it.sx).toFixed(3) + ',' + (sc * it.sy).toFixed(3) + ')';
    }
    raf = requestAnimationFrame(frame);
  }
  function kickLoop() { if (!raf && openNow() && motionOK()) { last = 0; raf = requestAnimationFrame(frame); } }

  /* a calm still composition (lite / motion-still / reduced-motion): objects sit on their orbit, no launch, no loop */
  function placeStill() {
    measure();
    items.forEach(function (it) {
      var sl = slotOf(it.ring, it.a0, 0, geo), look = depthLook(sl.z);
      it.phase = 'orbit'; it.x = sl.x; it.y = sl.y; it.rot = (sl.z < 0 ? -.05 : .05);
      put(it, layerFor(it, sl.z));
      it.el.style.opacity = look.alpha.toFixed(3);
      it.el.style.transform = 'translate3d(' + it.x.toFixed(1) + 'px,' + it.y.toFixed(1) + 'px,0) rotate(' + it.rot + 'rad) scale(' + look.scale.toFixed(3) + ')';
    });
  }

  /* ---------------------------------------------------------------------------------------------- lifecycle */
  function mountMark(still) {
    var K = window.CaspierMark;
    if (!K || !K.mount || !host) return;
    /* still = lite / motion-still / reduced-motion: a static instance (rest pose, never joins the engine's scheduler) */
    try { host.setAttribute('data-stage', '1'); inst = K.mount(host, 'hero', still ? { reduced: true } : null); } catch (e) { inst = null; }
    if (!still && inst && inst.setState) { try { inst.setState('think'); } catch (e) {} }
  }
  function setup() {
    if (shown) return; shown = true;
    leaving = false; pass = false; started = false; T = 0; spin = 0; spinSpeed = spinTarget = 1; typing = false;
    flags.think = flags.solve = flags.idle = false; stepNow = -1;
    back.replaceChildren(); front.replaceChildren(); launch.replaceChildren();
    build();
    items.forEach(function (it) { it.el.style.opacity = 0; put(it, front); });
    stage.classList.remove('is-out'); stage.classList.add('is-on');
    var live = motionOK();
    mountMark(!live);
    measure();
    if (live) { kickLoop(); }
    else { stage.classList.add('is-still'); later(placeStill, 60); }
  }
  function teardown() {
    if (!shown) return; shown = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    clearTimers();
    if (inst && inst.destroy) { try { inst.destroy(); } catch (e) {} }
    inst = null; items = [];
    if (stage) { stage.classList.remove('is-on', 'is-out', 'is-still'); }
    if (back) back.replaceChildren(); if (front) front.replaceChildren(); if (launch) launch.replaceChildren();
  }

  /* leaving: everything is drawn back into the mind, one last pulse, then the app's own handler runs */
  function leave(done) {
    if (leaving) return; leaving = true;
    if (!shown || !items.length || !started || !motionOK()) { done(); return; }
    items.forEach(function (it, i) { if (it.phase === 'wait') { it.phase = 'orbit'; it.x = crownOf(geo).x; it.y = crownOf(geo).y; it.show = 0; } it.phase = 'absorb'; it.at = -i * .055; it.show = Math.max(it.show, .001) || 1; if (it.show < 1) it.show = 1; put(it, front); });
    if (inst && inst.setState) { try { inst.setState('think'); } catch (e) {} }
    later(function () { if (inst && inst.setState) { try { inst.setState('solve'); } catch (e) {} } flare(crownOf(geo), true); spark(crownOf(geo).x, crownOf(geo).y, 12, 3.6, 'a'); stage.classList.add('is-out'); }, 640);
    later(function () { done(); }, 880);
  }
  function isLastStep() {
    var dots = ov ? ov.querySelectorAll('.onboarding-dot') : [];
    for (var i = 0; i < dots.length; i++) if (dots[i].classList.contains('active')) return i === dots.length - 1;
    return false;
  }
  function currentStep() {
    var dots = ov ? ov.querySelectorAll('.onboarding-dot') : [];
    for (var i = 0; i < dots.length; i++) if (dots[i].classList.contains('active')) return i;
    return -1;
  }

  function init() {
    ov = D.getElementById('onboarding'); stage = D.getElementById('onbStage');
    if (!ov || !stage) return;
    host = D.getElementById('onbMark'); back = D.getElementById('onbBack'); front = D.getElementById('onbFront'); launch = D.getElementById('onbLaunch'); flash = D.getElementById('onbFlash');
    if (!host || !back || !front || !launch) return;

    if (typeof MutationObserver === 'function') {
      new MutationObserver(function () {
        if (openNow()) { if (shown && (leaving || !items.length)) teardown(); if (!shown) setup(); }      /* re-opened (replay) → a fresh scene */
        else if (shown) later(function () { if (!openNow()) teardown(); }, 480);                         /* let the overlay finish fading first */
      }).observe(ov, { attributes: true, attributeFilter: ['class'] });
      /* every step re-renders the card: a step change = a wave through the orbit */
      var card = D.getElementById('onboardingCard');
      if (card) new MutationObserver(function () {
        var s = currentStep(); if (s < 0 || s === stepNow) return;
        var first = stepNow < 0; stepNow = s;
        if (first) return;
        wave();
        /* the name field (and its focus) is gone after a re-render: the mark stops «listening» */
        if (typing) { typing = false; spinTarget = 1; if (inst && inst.setState && flags.idle) { try { inst.setState('idle'); } catch (er) {} } }
      }).observe(card, { childList: true });
    }
    if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(function () { if (shown) { measure(); if (!motionOK()) placeStill(); } }); ro.observe(stage); }
    else window.addEventListener('resize', function () { if (shown) measure(); });

    /* play: tap an object → juggle it; tap the head / stage → pulse + lob one */
    stage.addEventListener('pointerdown', function (e) {
      if (!shown || leaving) return;
      var t = e.target && e.target.closest ? e.target.closest('.onb-item') : null, i;
      if (t) { for (i = 0; i < items.length; i++) if (items[i].el === t) { kick(items[i], 1); break; } return; }
      if (inst && inst.pulse) { try { inst.pulse(.8); } catch (er) {} }
      var cand = items.filter(function (it) { return it.phase === 'orbit'; });
      if (cand.length) kick(cand[Math.floor(Math.random() * cand.length)], .7);
    });
    stage.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch') return;
      var r = stage.getBoundingClientRect(); ptr.tx = clamp((e.clientX - r.left) / r.width * 2 - 1, -1, 1); ptr.ty = clamp((e.clientY - r.top) / r.height * 2 - 1, -1, 1);
    });
    stage.addEventListener('pointerleave', function () { ptr.tx = ptr.ty = 0; });

    /* being heard: the mark listens when the name field is focused and leans in as it is typed into */
    ov.addEventListener('focusin', function (e) { if (e.target && e.target.id === 'onboardingNameInput' && inst && inst.setState && started) { typing = true; spinTarget = 1.45; try { inst.setState('listen'); } catch (er) {} } });
    ov.addEventListener('focusout', function (e) { if (e.target && e.target.id === 'onboardingNameInput') { typing = false; spinTarget = 1; if (inst && inst.setState && flags.idle) { try { inst.setState('idle'); } catch (er) {} } } });
    ov.addEventListener('input', function (e) { if (e.target && e.target.id === 'onboardingNameInput' && inst) { try { inst.setState('type'); inst.nudge(.9); } catch (er) {} } });

    /* peak-end: intercept ONLY the final «شروع کنیم» and «رد کردن راهنما»; the original handler runs after the farewell (re-click, once) */
    ov.addEventListener('click', function (e) {
      if (pass || leaving || !shown || !started || !motionOK()) return;
      var b = e.target && e.target.closest ? e.target.closest('[data-on-click]') : null; if (!b) return;
      var act = b.getAttribute('data-on-click') || '';
      var finishing = /^\s*finishOnboarding\s*\(/.test(act) || (/^\s*onboardingNext\s*\(/.test(act) && isLastStep());
      if (!finishing) return;
      e.stopPropagation(); e.preventDefault();
      b.setAttribute('aria-busy', 'true');
      leave(function () { if (!openNow() || !b.isConnected) return; pass = true; try { b.click(); } finally { pass = false; } });
    }, true);

    D.addEventListener('visibilitychange', function () { if (!D.hidden) kickLoop(); });
    if (openNow()) setup();
  }

  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', init); else init();

  /* test hook (pure helpers only) — hangs off the existing CaspierMark global so no new window global is introduced */
  try { if (window.CaspierMark) window.CaspierMark.welcome13 = { LOGO: LOGO, RINGS: RINGS, CAST: CAST, crownOf: crownOf, clipPolygon: clipPolygon, sideOf: sideOf, slotOf: slotOf, stepBallistic: stepBallistic, stepSpring: stepSpring, depthLook: depthLook }; } catch (e) {}
})();
