/* =====================================================================
   caspier-mark.js — the Caspier mark, alive.

   The brand mark is a black tile with a white eye cut into it: an upper lens and a lower lens separated by one thin slit. Here the mark is a
   character — the tile is the body, the eye is its face. Everything is drawn from the exact vector shapes of the logo (see LOGO below), so the
   rest pose IS the logo. 15 moods (idle, listening, thinking, searching, speaking, happy, success, surprised, confused, sad, error, sleep,
   curious, love, skeptical) are springs, not keyframes, so moods melt into each other.

   One engine serves every place the mark appears:
     beat «mark»   the small brand mark (flat, no shadow)         beat «orb» / «hero»  the big presence (hero = wakes up on arrival)
     beat «think» «work» «solve» «listen» «speak»  loaders        beat «still»        one calm frame, never animates
   Quality ladder: high → low (no grain / glow / ripples, 30 fps, 1× pixels) → static. It drops to low by itself when frames get slow, when
   html[data-perf="lite"] is set, and while the tab is hidden nothing runs at all. Off-screen instances sleep (IntersectionObserver).
   Public API (global CaspierMark): create / mount / beat / BEATS / setState / pulse / nudge / setQuality / quality / fps / live / total / ready /
   toDataURL / LOGO / MOODS.  DOM API only (no innerHTML → Trusted Types), no network, no assets: the whole mark is ~20 KB of code.
   ===================================================================== */
(function () {
  'use strict';
  if (window.CaspierMark) return;
  var TAU = Math.PI * 2, CX = 300, CY = 300, BW = 150, BH = 145;     /* character space: 600 × 600, tile 300 × 290 centred */

  /* ------------------------------------------------------------ the logo, exactly (viewBox 215 243 482 467) */
  var LOGO = {
    x: 215, y: 243, w: 482, h: 467, r: 92, cx: 456, cy: 476.5,
    upper: 'M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z',
    lower: 'M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z',
    slit: { y: 492, a: { x: 277, y: 492 }, b: { x: 635, y: 492 } }
  };
  var INK = '#0b0b0c', PAPER = '#f6f6f6';

  function clamp(v, a, b) { a = a === undefined ? 0 : a; b = b === undefined ? 1 : b; return Math.max(a, Math.min(b, v)); }
  function sstep(a, b, x) { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function hsl2rgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    var v = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [(v[0] + m) * 255, (v[1] + m) * 255, (v[2] + m) * 255];
  }
  function rgba(r, g, b, a) { return 'rgba(' + (r | 0) + ',' + (g | 0) + ',' + (b | 0) + ',' + clamp(a) + ')'; }

  /* ------------------------------------------------------------ moods: c = [hue, saturation, lightness] of the lit eye */
  var BASE = { glow: .7, sx: 1, sy: 1, oy: 0, tilt: 0, br: .012, lagY: 0, bx: 0,
    uS: 1, lS: 1, gap: 12.69, slitY: 9.53, pH: 32.77, pW: 170, cx0: 48.6, pR: 32.4, eW: 1, eH: 1, tiltU: 0, tiltL: 0, rot: 0, lid: 0, lidT: 0, arch: 0,
    eyeA: 1, xeye: 0, heart: 0, check: 0, dots: 0, qm: 0, gx: 0, gy: 0, fx: 0, fy: 0 };
  var SPEC = { sx: [240, 12], sy: [240, 12], oy: [190, 13], tilt: [140, 10], lagY: [60, 7], bx: [300, 14],
    uS: [200, 19], lS: [200, 19], gap: [160, 18], slitY: [160, 18], pH: [160, 18], pW: [130, 16], cx0: [140, 16], pR: [160, 18], eW: [170, 17], eH: [170, 17], tiltU: [150, 15], tiltL: [150, 15], rot: [150, 15], lid: [260, 24], lidT: [150, 15], arch: [170, 17],
    eyeA: [110, 15], xeye: [140, 16], heart: [120, 15], check: [100, 11], dots: [60, 11], qm: [60, 11], glow: [50, 11],
    gx: [130, 16], gy: [130, 16], fx: [40, 9], fy: [40, 9], ch: [34, 12], cs: [34, 12], cl: [34, 12] };
  var KEYS = Object.keys(BASE).concat(['ch', 'cs', 'cl']), KS = KEYS.map(function (k) { return SPEC[k] || [140, 15]; });
  var MOODS = {
    idle: { n: 'آرام', c: [220, 0, .97], t: {} },
    listening: { n: 'گوش می‌دهد', c: [172, .7, .9], t: { eW: 1.04, glow: .9 } },
    thinking: { n: 'فکر می‌کند', c: [36, .9, .88], t: { lid: .1, lS: .55, tiltU: -.06, dots: 1 } },
    searching: { n: 'جستجو می‌کند', c: [200, .85, .9], t: { eH: .94, uS: .92, eW: 1.06, lS: .7 } },
    speaking: { n: 'جواب می‌دهد', c: [100, .55, .9], t: { uS: .92, lS: .5, glow: .9 } },
    happy: { n: 'خوشحال', c: [342, .85, .92], t: { uS: 1, lS: 0, slitY: 48, pH: 0, arch: 28, gap: 8, glow: .9 } },
    success: { n: 'کار تمام شد', c: [150, .6, .9], t: { eyeA: 0, check: 1, glow: .9 } },
    surprised: { n: 'متعجب', c: [48, .95, .9], t: { uS: 1.22, lS: 1.15, eW: 1.1, pW: 36, pH: 42, cx0: 0, pR: 18, gap: 14, sy: 1.06, sx: .96 } },
    confused: { n: 'گیج', c: [270, .6, .92], t: { lid: .1, lS: .6, tiltU: .1, qm: 1 } },
    sad: { n: 'ناراحت', c: [212, .55, .88], t: { lid: .32, lidT: -.22, lS: .85, gap: 14, oy: 8, sy: .97, sx: 1.02, glow: .4 } },
    error: { n: 'خطا', c: [4, .8, .9], t: { eyeA: 0, xeye: 1 } },
    sleep: { n: 'خواب', c: [226, .15, .8], t: { lid: 1, lS: .12, gap: 6, br: .035, oy: 8, glow: .25 } },
    curious: { n: 'کنجکاو', c: [16, .85, .9], t: { uS: 1.1, lS: .9, tiltU: -.14, eH: 1.06, tilt: .1 } },
    love: { n: 'عاشق', c: [348, .7, .9], t: { eyeA: 0, heart: 1, glow: 1 } },
    skeptical: { n: 'مشکوک', c: [230, .2, .93], t: { lid: .46, lidT: .05, lS: .85, tilt: -.04 } }
  };
  var RESET = ['sx', 'sy', 'tilt', 'tiltU', 'tiltL', 'lS', 'uS', 'eW', 'eH', 'pH', 'pW', 'cx0', 'gap', 'br', 'slitY', 'rot', 'bx', 'lid', 'lidT', 'arch'];
  /* the app's own vocabulary (brain-bridge, welcome, loaders) → moods */
  var ALIAS = { idle: 'idle', listen: 'listening', type: 'listening', think: 'thinking', work: 'searching', speak: 'speaking', solve: 'success', error: 'error', sleep: 'sleep', happy: 'happy' };
  /* beats: where the mark lives. flat = no body thickness / glow / shadow (small sizes); look = follows the pointer; zoom = how much of the box the tile fills */
  var BEAT = {
    think: { mood: 'thinking', flat: true, zoom: 1.78 }, work: { mood: 'searching', flat: true, zoom: 1.78 },
    solve: { mood: 'success', flat: true, zoom: 1.78, solve: true }, listen: { mood: 'listening', flat: true, zoom: 1.78 }, speak: { mood: 'speaking', flat: true, zoom: 1.78 },
    mark: { mood: 'idle', flat: true, zoom: 1.86 }, orb: { mood: 'idle', flat: false, zoom: 1.06, look: true },
    hero: { mood: 'idle', flat: false, zoom: 1.06, look: true, wake: true }, still: { mood: 'idle', flat: true, zoom: 1.86, still: true }
  };

  /* ------------------------------------------------------------ shared state: quality, pointer, scheduler */
  var QUALITY = 'high', AUTO_LOW = false, LIVE = [], rafId = 0, lastNow = 0, slowSince = 0, meter = { fps: 60, acc: 0, n: 0, at: 0 };
  var PTR = { x: 0, y: 0, on: false, t: 0 }, ptrBound = false, GRAIN = null;
  var SQ = []; for (var i = 0; i < 96; i++) { var a = i / 96 * TAU, c = Math.cos(a), s = Math.sin(a); SQ.push([(c < 0 ? -1 : 1) * Math.pow(Math.abs(c), .4), (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), .4)]); }
  var G = { xl: -111.18, ax: 6.73, xr: 111.12, f1: .288, f2: .597, f3: .474, f4: .871, g1: .502, g4: .452, xl2: -109.26, xr2: 111.67, bx: 9.46, e1: .622, e2: .296, g: .669, h1: .482, h2: .613, j: .603, hu: 79.25, hl: 62.27 };
  var PTS = [[.8, -.7], [-.75, -.55], [.25, -.95], [-.4, .15]];

  function effQuality() { return QUALITY === 'static' ? 'static' : (QUALITY === 'low' || AUTO_LOW || document.documentElement.getAttribute('data-perf') === 'lite') ? 'low' : 'high'; }
  function dark() { var h = document.documentElement, t = h.getAttribute('data-theme'); return t === 'dark' || (t !== 'light' && !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)); }
  function bindPointer() {
    if (ptrBound) return; ptrBound = true;
    window.addEventListener('pointermove', function (e) { PTR.x = e.clientX; PTR.y = e.clientY; PTR.on = true; PTR.t = performance.now(); }, { passive: true });
  }
  function makeGrain() {
    if (GRAIN) return GRAIN;
    try {
      var n = document.createElement('canvas'); n.width = n.height = 96; var c = n.getContext('2d'), im = c.createImageData(96, 96);
      for (var i = 0; i < im.data.length; i += 4) { var v = 128 + (Math.random() - .5) * 150; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
      c.putImageData(im, 0, 0); GRAIN = n;
    } catch (e) { GRAIN = null; }
    return GRAIN;
  }

  /* ------------------------------------------------------------ shapes */
  function sq(c, hw, hh, oy) { c.beginPath(); for (var i = 0; i < SQ.length; i++) { var p = SQ[i]; if (i) c.lineTo(p[0] * hw, p[1] * hh + (oy || 0)); else c.moveTo(p[0] * hw, p[1] * hh + (oy || 0)); } c.closePath(); }
  function heartPath(c, s) { c.beginPath(); c.moveTo(0, s * .9); c.bezierCurveTo(-s * 1.25, s * .05, -s * .85, -s * .95, 0, -s * .35); c.bezierCurveTo(s * .85, -s * .95, s * 1.25, s * .05, 0, s * .9); c.closePath(); }
  function rrect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.arcTo(x + w, y, x + w, y + r, r); c.lineTo(x + w, y + h - r); c.arcTo(x + w, y + h, x + w - r, y + h, r); c.lineTo(x + r, y + h); c.arcTo(x, y + h, x, y + h - r, r); c.lineTo(x, y + r); c.arcTo(x, y, x + r, y, r); c.closePath(); }

  /* a still picture of the exact logo (favicons, apple-touch, share images) — plain Path2D from the logo's own path data */
  function paintLogo(g, size, bg, pad, ink, paper) {
    pad = pad == null ? .06 : pad;
    if (bg) { g.fillStyle = bg; g.fillRect(0, 0, size, size); }
    var sc = size * (1 - pad * 2) / Math.max(LOGO.w, LOGO.h);
    g.save(); g.translate(size / 2, size / 2); g.scale(sc, sc); g.translate(-LOGO.cx, -LOGO.cy);
    rrect(g, LOGO.x, LOGO.y, LOGO.w, LOGO.h, LOGO.r); g.fillStyle = ink || INK; g.fill();
    g.fillStyle = paper || PAPER;
    try { g.fill(new Path2D(LOGO.upper)); g.fill(new Path2D(LOGO.lower)); } catch (e) { /* no Path2D: the tile alone */ }
    g.restore();
  }

  /* ------------------------------------------------------------ one living mark */
  function create(host, opts) {
    opts = opts || {};
    if (!host) return null;
    if (host.__csInst && !host.__csInst.dead) return host.__csInst;
    var shadow = host.__csShadow;
    if (!shadow) { try { shadow = host.attachShadow({ mode: 'open' }); } catch (e) { shadow = null; } host.__csShadow = shadow; }
    var root = shadow || host; root.replaceChildren();
    var st = document.createElement('style');
    st.textContent = ':host{display:block;position:relative;line-height:0;contain:layout paint;}canvas{width:100%;height:100%;display:block;}';
    root.appendChild(st);
    var canvas = document.createElement('canvas'); canvas.setAttribute('aria-hidden', 'true'); root.appendChild(canvas);
    var ctx = canvas.getContext('2d'); if (!ctx) return null;
    var ec = document.createElement('canvas'), ecx = ec.getContext('2d');

    var beatName = opts.beatName || opts.beat || 'think', cfg = BEAT[beatName] || BEAT.think;
    var stage = !!(host.getAttribute && host.getAttribute('data-stage') === '1') && beatName !== 'mark';
    var inst = { host: host, canvas: canvas, dead: false, visible: true, staticMode: !!opts.reduced || !!cfg.still, beat: beatName, state: cfg.mood, t: 0, speed: opts.speed || 1,
      W: 0, H: 0, dpr: 1, scale: 1, ox: 0, oy: 0, stage: stage };
    host.__csInst = inst;

    var X = {}, V = {}, T = {}, TS = {}, k;
    for (k in BASE) { X[k] = T[k] = BASE[k]; V[k] = 0; }
    ['ch', 'cs', 'cl'].forEach(function (n) { X[n] = T[n] = 0; V[n] = 0; });
    var cur = 'idle', baseHSL = MOODS.idle.c, stT = 0, vt = 0, TINT = 'rgb(255,255,255)', blinkP = -1, nextBlink = rnd(1.2, 3.2), eacc = 0, beat = 0;
    var ev = null, nextEv = rnd(4, 8), sac = { x: 0, y: 0, n: 0 }, thk = { i: 0, n: 0 }, parts = [], fcount = 0, rect = null, rectAge = 99, S = 1, RING = '11,11,12', SH = .3, isDark = false, accFrame = 0, autoBack = 0, intro = 0;
    var flat = (cfg.flat && !stage) || beatName === 'mark', zoomNow = flat ? (cfg.flat ? cfg.zoom : 1.8) : (cfg.zoom || 1);
    var reduced = !!opts.reduced;

    function applyColor() { var o = baseHSL; T.ch = X.ch + (((o[0] - X.ch + 540) % 360) - 180); T.cs = o[1]; T.cl = o[2]; }
    function tintA(a) { var c = hsl2rgb(X.ch, clamp(X.cs), clamp(X.cl)); return rgba(c[0], c[1], c[2], a); }
    function deep(a) { var c = hsl2rgb(X.ch, clamp(X.cs) * .85, .55); return rgba(c[0], c[1], c[2], a); }
    function ripple(vs, life, a) { if (effQuality() === 'low' || flat) return; parts.push({ k: 'sq', s: 1.04, vs: vs, life: life, max: life, a: a }); }
    function setMood(s) {
      if (!MOODS[s]) return;
      var o = MOODS[s], prev = cur; cur = s; TS = {}; for (k in BASE) TS[k] = o.t[k] !== undefined ? o.t[k] : BASE[k];
      stT = vt; ev = null; for (k in BASE) T[k] = TS[k]; baseHSL = o.c; applyColor(); eacc = 0; inst.state = s;
      if (prev !== s) { if (Math.random() < .8 && blinkP < 0) blinkP = 0; ripple(.4, 1.3, .6); }
      if (s === 'success') { ripple(.6, 1.2, 1); autoBack = vt + 2.2; } else autoBack = 0;
      if (s === 'surprised') { V.oy -= 340; V.sy += 2.4; ripple(.9, 1, 1); }
      if (s === 'happy') V.oy -= 240;
    }
    for (k in BASE) TS[k] = BASE[k];
    X.ch = T.ch = MOODS.idle.c[0]; X.cs = T.cs = MOODS.idle.c[1]; X.cl = T.cl = MOODS.idle.c[2];
    setMood(cfg.mood); X.eyeA = T.eyeA; for (k in BASE) { X[k] = T[k]; V[k] = 0; } X.ch = T.ch; X.cs = T.cs; X.cl = T.cl;
    /* the wake-up needs motion: a still instance (lite / reduced motion / static quality) starts awake, never as a closed eye on a black tile */
    if (cfg.wake && !reduced && !inst.staticMode && effQuality() !== 'static') { setMood('sleep'); for (k in BASE) { X[k] = T[k]; V[k] = 0; } intro = 1; }

    /* ---- behaviour per frame (what each mood does with its body) ---- */
    function idleEv(t) {
      if (!ev && t > nextEv) ev = { ty: ['away', 'tilt', 'smirk', 'curious', 'sigh'][Math.random() * 5 | 0], end: t + 1.4 + Math.random() * 1.2, s: Math.random() < .5 ? -1 : 1 };
      if (ev && t > ev.end) { ev = null; nextEv = t + 6 + Math.random() * 7; }
    }
    function behave(s, t) {
      var age = t - stT, env = sstep(0, .5, age), amp = reduced ? .3 : 1;
      var fresh = cfg.look && PTR.on && performance.now() - PTR.t < 4000 && rect;
      if (t > sac.n) { sac.x = (Math.random() - .5) * .14; sac.y = (Math.random() - .5) * .1; sac.n = t + .35 + Math.random() * 1.3; }
      var px = 0, py = 0;
      if (fresh) { px = clamp((PTR.x - (rect.left + rect.width / 2)) / (rect.width * .55), -1, 1); py = clamp((PTR.y - (rect.top + rect.height / 2)) / (rect.height * .55), -1, 1); }
      var lx = (fresh ? px : Math.sin(t * .5) * .5 + Math.sin(t * .21) * .3) + sac.x, ly = (fresh ? py : Math.sin(t * .37) * .22) + sac.y;
      for (var i = 0; i < RESET.length; i++) T[RESET[i]] = TS[RESET[i]];
      T.oy = TS.oy + Math.sin(t * 1.3) * 4 * amp * (s === 'sleep' ? .3 : 1);
      T.tilt += Math.sin(t * .45) * .012 * amp;
      beat = 0;
      switch (s) {
        case 'idle': idleEv(t); if (ev) {
          if (ev.ty === 'away') { lx = ev.s * .9; ly = -.1; } else if (ev.ty === 'tilt') { T.tilt += ev.s * .08; T.tiltU = ev.s * .06; }
          else if (ev.ty === 'smirk') { T.tiltL = ev.s * .1; T.lS = .8; } else if (ev.ty === 'curious') { T.tiltU = -.12; T.eH = 1.05; } else { T.br = .03; T.lid = .3; } } break;
        case 'listening': { var n = Math.pow(Math.max(0, Math.sin(t * 1.9)), 8); T.oy += n * 5 * amp; T.sy -= n * .025; T.lS = .38 + .5 * Math.abs(Math.sin(t * 6.3) * Math.sin(t * 2.7 + 1)); T.tilt += .05; break; }
        case 'speaking': { var syl = Math.abs(Math.sin(t * 9.1 + Math.sin(t * 2.3) * 2) * Math.sin(t * 4.3 + 1)), gate = sstep(.1, .35, Math.sin(t * 1.7 + Math.sin(t * .6) * 2) * .5 + .5);
          T.lS = TS.lS * (1 - env) + (.12 + .85 * syl * gate) * env; T.oy += Math.sin(t * 7) * 1.6 * amp * env; T.tilt += Math.sin(t * 1.9) * .02; break; }
        case 'thinking': if (t > thk.n) { thk.i = (thk.i + 1 + (Math.random() * 3 | 0)) % 4; thk.n = t + 1.1 + Math.random() * .9; } lx = PTS[thk.i][0]; ly = PTS[thk.i][1]; T.tilt += Math.sin(t * .8) * .04; break;
        case 'searching': lx = Math.sin(t * 2.2); ly = .05; break;
        case 'happy': { var u = Math.abs(Math.sin(t * 3.1)) * env; T.oy = -22 * u * amp; T.sy = TS.sy - .09 + .17 * u; break; }
        case 'success': lx = 0; ly = 0; break;
        case 'surprised': lx *= .3; ly *= .3; T.tilt += Math.sin(t * 30) * .008 * amp * env; break;
        case 'confused': lx = Math.sin(t * .9) * .7; ly = -.1; T.tilt = -.1 + Math.sin(t * 1.4) * .05; break;
        case 'sad': lx = Math.sin(t * .4) * .2; ly = .7; T.br = .02 + .012 * Math.sin(t * .7); break;
        case 'error': T.bx = Math.sin(t * 45) * 3 * amp * env; T.tilt += Math.sin(t * 38) * .01 * amp * env; break;
        case 'sleep': lx = 0; ly = .2; break;
        case 'curious': lx *= 1.2; T.tilt += Math.sin(t * 1.1) * .03; break;
        case 'love': beat = Math.pow(Math.max(0, Math.sin(t * 5.5)), 8) * env; T.sy = TS.sy + .035 * beat; break;
        case 'skeptical': lx = .65 + Math.sin(t * .5) * .1; ly = .1; break;
      }
      lx = clamp(lx, -1, 1); ly = clamp(ly, -1, 1);
      T.gx = lx; T.gy = ly; T.fx = lx; T.fy = ly; T.tilt += lx * .03; T.lagY = X.oy;
    }
    function integrate(dt) {
      var n = Math.ceil(dt / .008), h = dt / n, j, key, p;
      for (var i = 0; i < n; i++) for (j = 0; j < KEYS.length; j++) { key = KEYS[j]; p = KS[j]; V[key] += (p[0] * (T[key] - X[key]) - p[1] * V[key]) * h; X[key] += V[key] * h; }
    }
    function update(dt, t) {
      vt = t; behave(cur, t); integrate(dt);
      var c = hsl2rgb(X.ch, clamp(X.cs), clamp(X.cl)); TINT = rgba(c[0], c[1], c[2], 1);
      if (intro && t > .45) { intro = 0; setMood('idle'); V.oy -= 170; V.sy += 1.4; ripple(.7, 1.4, .8); }
      if (autoBack && t > autoBack && cur === 'success') setMood('idle');
      var can = ['happy', 'success', 'sleep', 'error', 'love'].indexOf(cur) < 0;
      if (blinkP >= 0) { blinkP += dt / .17; if (blinkP >= 1) blinkP = -1; } else if (can && t > nextBlink) { blinkP = 0; nextBlink = t + (Math.random() < .2 ? .3 : 2 + Math.random() * 3.5); }
      eacc += dt;
      if (!flat) {
        if (cur === 'love' && eacc > .6) { eacc = 0; parts.push({ k: 'heart', x: CX + (Math.random() - .5) * BW * 1.3, y: CY + X.oy - BH - 10, vx: (Math.random() - .5) * 14, vy: -34, life: 2.2, max: 2.2, s: 6 + Math.random() * 5, ph: Math.random() * TAU }); }
        if (cur === 'sleep' && eacc > 1.6) { eacc = 0; parts.push({ k: 'z', x: CX + BW * .75, y: CY + X.oy - BH * .7, vx: 12, vy: -18, life: 3.2, max: 3.2, s: 22 }); }
        if (cur === 'sad' && eacc > 2.6) { eacc = 0; parts.push({ k: 'tear', x: CX + X.fx * 10 - 62, y: CY + X.oy + X.gy * 5 + 34, vx: 0, vy: 10, life: 1.4, max: 1.4, s: 6 }); }
      }
      for (var i = parts.length - 1; i >= 0; i--) {
        var p = parts[i]; p.life -= dt; if (p.life <= 0) { parts.splice(i, 1); continue; }
        if (p.k === 'sq') p.s += p.vs * dt; else { p.x += p.vx * dt; p.y += p.vy * dt; if (p.k === 'tear') p.vy += 520 * dt; if (p.k === 'z') p.x += Math.sin(t * 3 + p.max) * .3; if (p.k === 'heart') p.x += Math.sin(t * 3 + p.ph) * .4; }
      }
      if (++fcount % 90 === 1) { isDark = dark(); SH = isDark ? .8 : .3; RING = isDark ? '236,238,242' : '11,11,12'; rectAge = 99; }
      if (cfg.look && ++rectAge > 12) { rect = host.getBoundingClientRect(); rectAge = 0; }
    }

    /* ---- drawing ---- */
    function upperPath(yub, h) {
      var a = yub - h; ecx.beginPath(); ecx.moveTo(G.xl, yub);
      ecx.bezierCurveTo(G.xl + G.f1 * (G.ax - G.xl), yub - G.g1 * h, G.xl + G.f2 * (G.ax - G.xl), a, G.ax, a);
      ecx.bezierCurveTo(G.ax + G.f3 * (G.xr - G.ax), a, G.ax + G.f4 * (G.xr - G.ax), yub - G.g4 * h, G.xr, yub); ecx.closePath();
    }
    function eyeSprite(bk) {
      var kk = S; ecx.setTransform(1, 0, 0, 1, 0, 0); ecx.clearRect(0, 0, ec.width, ec.height); ecx.setTransform(kk, 0, 0, kk, 170 * kk, 120 * kk);
      var lidE = clamp(Math.max(X.lid, bk)), lSe = Math.max(0, X.lS) * (1 - .8 * bk);
      var yub = X.slitY - X.gap / 2, ylt = X.slitY + X.gap / 2, h = G.hu * Math.max(0, X.uS) * X.eH, hl = G.hl * lSe * X.eH;
      ecx.globalCompositeOperation = 'source-over'; ecx.fillStyle = TINT;
      ecx.save(); ecx.scale(X.eW, 1);
      if (h > .5) { ecx.save(); ecx.translate(0, yub); ecx.rotate(X.tiltU); ecx.translate(0, -yub); upperPath(yub, h); ecx.fill(); ecx.restore(); }
      ecx.restore();
      ecx.globalCompositeOperation = 'destination-out'; ecx.fillStyle = '#000';
      var ph = (X.pH - X.gy * 6) * Math.min(1, Math.max(0, X.uS)) * X.eH, pw = X.pW, cx = X.cx0 + X.gx * 40;
      if (ph > .5 && pw > 2) {
        var x0 = cx - pw / 2, x1 = cx + pw / 2, y0 = yub - ph, y1 = yub + X.gap * .4, r = Math.max(0, Math.min(X.pR, pw / 2, y1 - y0));
        ecx.beginPath(); ecx.moveTo(x0 + r, y0); ecx.lineTo(x1 - r, y0); ecx.arcTo(x1, y0, x1, y0 + r, r); ecx.lineTo(x1, y1); ecx.lineTo(x0, y1); ecx.lineTo(x0, y0 + r); ecx.arcTo(x0, y0, x0 + r, y0, r); ecx.closePath(); ecx.fill();
      }
      if (X.arch > .5 && h > .5) { ecx.save(); ecx.scale(X.eW, 1); ecx.translate(0, X.arch); upperPath(yub, h); ecx.fill(); ecx.restore(); }
      if (lidE > .01 && h > .5) { var yl = (yub - h) + lidE * (h + 2); ecx.save(); ecx.translate(0, yl); ecx.rotate(X.lidT * (1 - lidE)); ecx.fillRect(-260, -260, 520, 260); ecx.restore(); }
      ecx.globalCompositeOperation = 'source-over'; ecx.fillStyle = TINT;
      if (hl > .5) {
        ecx.save(); ecx.scale(X.eW, 1); ecx.translate(0, ylt); ecx.rotate(X.tiltL); ecx.translate(0, -ylt);
        ecx.beginPath(); ecx.moveTo(G.xl2, ylt); ecx.lineTo(G.xr2, ylt);
        ecx.bezierCurveTo(G.bx + G.e1 * (G.xr2 - G.bx), ylt + G.g * hl, G.bx + G.e2 * (G.xr2 - G.bx), ylt + hl, G.bx, ylt + hl);
        ecx.bezierCurveTo(G.bx + G.h1 * (G.xl2 - G.bx), ylt + hl, G.bx + G.h2 * (G.xl2 - G.bx), ylt + G.j * hl, G.xl2, ylt); ecx.closePath(); ecx.fill(); ecx.restore();
      }
    }
    function body(low) {
      if (flat) {
        sq(ctx, BW, BH, 0); ctx.fillStyle = INK; ctx.fill();
        if (isDark) { sq(ctx, BW - 1, BH - 1, 0); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.stroke(); }
        return;
      }
      sq(ctx, BW, BH, 9); ctx.fillStyle = '#000'; ctx.fill();
      sq(ctx, BW, BH, 0);
      var g = ctx.createLinearGradient(-BW, -BH, BW, BH); g.addColorStop(0, '#27282c'); g.addColorStop(.5, '#111214'); g.addColorStop(1, '#08080a');
      ctx.fillStyle = g; ctx.fill();
      if (!low) {
        ctx.save(); ctx.clip();
        g = ctx.createRadialGradient(X.fx * 10, 0, 0, X.fx * 10, 0, 210); g.addColorStop(0, tintA(.1 * clamp(X.glow, .2, 1.2))); g.addColorStop(1, tintA(0));
        ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = g; ctx.fillRect(-BW, -BH, BW * 2, BH * 2); ctx.globalCompositeOperation = 'source-over';
        g = ctx.createRadialGradient(-BW * .55, -BH * .75, 0, -BW * .55, -BH * .75, BW * 1.15); g.addColorStop(0, 'rgba(255,255,255,.11)'); g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g; ctx.fillRect(-BW, -BH, BW * 2, BH * 2);
        var gr = makeGrain();
        if (gr) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = 'soft-light'; ctx.globalAlpha = .05; ctx.fillStyle = ctx.createPattern(gr, 'repeat'); ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.restore(); }
        ctx.restore();
      }
      sq(ctx, BW - .8, BH - .8, 0); g = ctx.createLinearGradient(-BW, -BH, BW, BH); g.addColorStop(0, 'rgba(255,255,255,.3)'); g.addColorStop(.5, 'rgba(255,255,255,.04)'); g.addColorStop(1, 'rgba(255,255,255,.1)');
      ctx.lineWidth = 1.4; ctx.strokeStyle = g; ctx.stroke();
    }
    function draw(t) {
      var low = effQuality() === 'low', Wc = canvas.width, Hc = canvas.height, z = zoomNow;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, Wc, Hc);
      var s = Math.min(Wc, Hc) / 600 * z; S = s;
      ctx.setTransform(s, 0, 0, s, (Wc - 600 * s) / 2, (Hc - 600 * s) / 2);
      var oy = X.oy, lift = clamp(-oy / 46), sink = clamp(oy / 30, 0, 1), fy = CY + BH + 20, g;
      if (!flat && !low) {
        ctx.save(); ctx.translate(CX, fy); ctx.scale(1, .13);
        g = ctx.createRadialGradient(0, 0, 0, 0, 0, BW * 1.3 * (1 - lift * .3)); g.addColorStop(0, 'rgba(0,0,0,' + (.45 * SH * (1 - lift * .5) * (1 + sink * .4)) + ')'); g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, BW * 1.35, 0, TAU); ctx.fill(); ctx.restore();
        ctx.save(); ctx.translate(CX, fy - 4); ctx.scale(1, .07);
        g = ctx.createRadialGradient(0, 0, 0, 0, 0, BW * .8 * (1 - lift * .35)); g.addColorStop(0, 'rgba(0,0,0,' + (.75 * SH * (1 - lift * .7) * (1 + sink * .5)) + ')'); g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, BW * .85, 0, TAU); ctx.fill(); ctx.restore();
        parts.forEach(function (p) { if (p.k !== 'sq') return; var f = clamp(p.life / p.max); ctx.save(); ctx.translate(CX, CY + oy * .5); sq(ctx, BW * p.s, BH * p.s, 0); ctx.lineWidth = 1.3; ctx.strokeStyle = 'rgba(' + RING + ',' + (f * .4 * p.a) + ')'; ctx.stroke(); ctx.restore(); });
      }
      ctx.save(); ctx.translate(CX + X.bx + X.fx * 3, CY + oy); ctx.rotate(X.tilt);
      var b = Math.sin(t * 1.6) * X.br, syv = clamp(X.sy, .5, 1.5), sxv = X.sx * Math.pow(syv, -.5);
      ctx.scale(sxv * (1 + b), syv * (1 - b * 1.2));
      body(low);
      var bk = blinkP >= 0 ? Math.sin(Math.PI * blinkP) : 0, ea = clamp(X.eyeA);
      ctx.save(); ctx.translate(X.fx * 10, X.fy * 7 + (X.lagY - X.oy) * .6 + X.gy * 5); ctx.rotate(X.rot);
      var br = 1 + Math.sin(t * 1.6) * .012; ctx.scale(br, br);
      if (ea > .01) { eyeSprite(bk); ctx.globalAlpha = ea; ctx.drawImage(ec, -170, -120, 340, 240); ctx.globalAlpha = 1; }
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = TINT;
      if (X.check > .01) { var p = clamp(X.check) * 101, A = [-52, 4], B = [-18, 38], C = [56, -38]; ctx.lineWidth = 22; ctx.beginPath(); ctx.moveTo(A[0], A[1]);
        if (p < 34) { var f = p / 34; ctx.lineTo(A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f); } else { var f2 = clamp((p - 34) / 67); ctx.lineTo(B[0], B[1]); ctx.lineTo(B[0] + (C[0] - B[0]) * f2, B[1] + (C[1] - B[1]) * f2); }
        ctx.stroke(); }
      if (X.xeye > .01) { ctx.globalAlpha = clamp(X.xeye); ctx.lineWidth = 20; ctx.beginPath(); ctx.moveTo(-40, -40); ctx.lineTo(40, 40); ctx.moveTo(40, -40); ctx.lineTo(-40, 40); ctx.stroke(); ctx.globalAlpha = 1; }
      if (X.heart > .01) { ctx.globalAlpha = clamp(X.heart); var hs = 58 * (1 + .14 * beat); heartPath(ctx, hs); ctx.fillStyle = TINT; ctx.fill(); ctx.globalAlpha = 1; }
      ctx.restore();
      if (X.dots > .02) for (var i = 0; i < 3; i++) { ctx.fillStyle = tintA(X.dots * (.2 + .8 * Math.max(0, Math.sin(t * 5 - i * .9)))); ctx.beginPath(); ctx.arc((i - 1) * 20, BH - 34, 4.6, 0, TAU); ctx.fill(); }
      ctx.restore();
      if (!flat) {
        if (X.qm > .02) { ctx.save(); ctx.translate(CX + BW * .9, CY + oy - BH * .95 + Math.sin(t * 2.2) * 5); ctx.rotate(.2); ctx.font = '700 54px Vazirmatn,system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(' + RING + ',' + (X.qm * .5) + ')'; ctx.fillText('؟', 0, 0); ctx.restore(); }
        parts.forEach(function (p) {
          var f = clamp(p.life / p.max);
          if (p.k === 'heart') { ctx.save(); ctx.translate(p.x, p.y); ctx.fillStyle = deep(Math.sin(Math.PI * (1 - f)) * .85); heartPath(ctx, p.s * (.6 + .4 * Math.sin(Math.PI * (1 - f)))); ctx.fill(); ctx.restore(); }
          else if (p.k === 'tear') { var a = clamp(f * 3), r = p.s * (1 - f * .2); ctx.save(); ctx.translate(p.x, p.y); ctx.fillStyle = deep(.85 * a); ctx.beginPath(); ctx.moveTo(0, -r * 1.6); ctx.bezierCurveTo(r, -r * .2, r, r, 0, r); ctx.bezierCurveTo(-r, r, -r, -r * .2, 0, -r * 1.6); ctx.fill(); ctx.restore(); }
          else if (p.k === 'z') { ctx.save(); ctx.font = '500 ' + (p.s * (1.7 - f * .7)) + 'px Vazirmatn,system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(' + RING + ',' + (Math.sin(Math.PI * (1 - f)) * .45) + ')'; ctx.fillText('z', p.x, p.y); ctx.restore(); }
        });
      }
    }

    /* ---- sizing: CSS px for the engine's public geometry (welcome13 maps logo px → stage px with scale/ox/oy) ---- */
    function resize() {
      var r = host.getBoundingClientRect(), w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
      var dprMax = effQuality() === 'low' ? 1.25 : 2.25, d = Math.min(window.devicePixelRatio || 1, dprMax);
      inst.W = w; inst.H = h; inst.dpr = d;
      flat = (cfg.flat && !stage) || beatName === 'mark' || Math.min(w, h) < 96;                  /* tiny sizes: no body thickness, glow or shadow */
      zoomNow = flat ? (cfg.flat ? cfg.zoom : 1.8) : (cfg.zoom || 1);
      canvas.width = Math.max(8, Math.round(w * d)); canvas.height = Math.max(8, Math.round(h * d));
      var z = zoomNow, css = Math.min(w, h) / 600 * z;
      inst.scale = css * (BW * 2 / LOGO.w);                       /* stage px per logo px: the tile is 300 character units wide ↔ 482 logo px */
      inst.ox = w / 2; inst.oy = h / 2;
      S = Math.min(canvas.width, canvas.height) / 600 * z; if (flat) parts.length = 0;
      ec.width = Math.ceil(340 * S); ec.height = Math.ceil(240 * S);
      rect = r;
      if (inst.staticMode || !runnable(inst)) { vt = Math.max(vt, .6); behave(cur, vt); for (var i = 0; i < 30; i++) integrate(.03); applyColorNow(); }
      draw(vt);                                                                                  /* resizing clears the canvas: paint at once so nothing flickers */
    }
    function applyColorNow() { X.ch = T.ch; X.cs = T.cs; X.cl = T.cl; var c = hsl2rgb(X.ch, clamp(X.cs), clamp(X.cl)); TINT = rgba(c[0], c[1], c[2], 1); }

    inst.resize = resize; inst.update = update; inst.draw = draw;
    inst.setState = function (name) {
      var m = MOODS[name] ? name : ALIAS[name]; if (!m) return inst.state;
      setMood(m);
      if (name === 'solve') { autoBack = vt + 2.2; }
      if (inst.staticMode || !runnable(inst)) { applyColorNow(); }
      kick(); return inst.state;
    };
    inst.pulse = function (power) { power = power == null ? 1 : power; V.sy -= 2.8 * power; V.oy -= 220 * power; blinkP = 0; ripple(.5, .9, .8 * Math.min(1, power)); kick(); };
    inst.nudge = function (power) { power = power == null ? 1 : power; V.oy -= 46 * power; V.sy -= .5 * power; ripple(.3, .7, .35); kick(); };
    inst.destroy = function () {
      inst.dead = true; var i = LIVE.indexOf(inst); if (i >= 0) LIVE.splice(i, 1);
      if (io) { try { io.disconnect(); } catch (e) { /* gone */ } } if (ro) { try { ro.disconnect(); } catch (e) { /* gone */ } }
      try { root.replaceChildren(); } catch (e) { /* gone */ } if (host.__csInst === inst) host.__csInst = null;
    };

    var io = null, ro = null;
    if (typeof IntersectionObserver === 'function') { try { io = new IntersectionObserver(function (es) { inst.visible = es[es.length - 1].isIntersecting; if (inst.visible) kick(); }); io.observe(host); } catch (e) { io = null; } }
    if (typeof ResizeObserver === 'function') { try { ro = new ResizeObserver(function () { if (!inst.dead) resize(); }); ro.observe(host); } catch (e) { ro = null; } }
    if (cfg.look) bindPointer();
    isDark = dark(); SH = isDark ? .8 : .3; RING = isDark ? '236,238,242' : '11,11,12';
    LIVE.push(inst); resize(); kick();
    return inst;
  }

  /* ------------------------------------------------------------ shared scheduler */
  function runnable(it) { return !it.dead && it.visible && !it.staticMode && effQuality() !== 'static' && it.host.isConnected && !document.hidden; }
  function loop(now) {
    rafId = 0;
    var dt = lastNow ? Math.min(.033, (now - lastNow) / 1000) : .016; var raw = lastNow ? (now - lastNow) / 1000 : .016; lastNow = now;
    var any = false, low = effQuality() === 'low';
    LIVE = LIVE.filter(function (it) { if (it.dead) return false; if (!it.host.isConnected) { it.destroy(); return false; } return true; });
    for (var i = 0; i < LIVE.length; i++) {
      var it = LIVE[i]; if (!runnable(it)) continue; any = true;
      it.t += dt * it.speed;
      if (low) { it._a = (it._a || 0) + 1; if (it._a & 1) continue; it.update(dt * 2, it.t); } else it.update(dt, it.t);
      it.draw(it.t);
    }
    if (any) {
      meter.acc += raw; meter.n++; if (now - meter.at > 1000) { meter.fps = Math.round(meter.n / meter.acc); meter.acc = 0; meter.n = 0; meter.at = now; }
      /* sustained slow frames → the cheap look, for good (setQuality('high') re-arms it) */
      if (raw > .045 && !AUTO_LOW) { if (!slowSince) slowSince = now; else if (now - slowSince > 1400) { AUTO_LOW = true; LIVE.forEach(function (it) { if (!it.dead) it.resize(); }); } } else slowSince = 0;
      rafId = requestAnimationFrame(loop);
    } else lastNow = 0;
  }
  function kick() { if (!rafId && !document.hidden && LIVE.some(runnable)) { rafId = requestAnimationFrame(loop); } }
  document.addEventListener('visibilitychange', function () { lastNow = 0; if (!document.hidden) kick(); });
  document.addEventListener('DOMContentLoaded', kick);

  /* ------------------------------------------------------------ public API */
  function setStateAll(name, scope) {
    var n = 0;
    LIVE.forEach(function (it) { if (it.dead) return; if (scope && !scope.contains(it.host)) return; if (/^(orb|hero|mark|listen|speak)$/.test(it.beat)) { it.setState(name); n++; } });
    return n;
  }
  var BEATS = {}; Object.keys(BEAT).forEach(function (n) { BEATS[n] = n === 'still' ? { beatName: n, t: 0 } : { beatName: n, speed: 1 }; });
  window.CaspierMark = {
    create: create, BEATS: BEATS, LOGO: LOGO, MOODS: MOODS,
    beat: function (name, extra) { var b = BEATS[name] || BEATS.think, o = {}, k; for (k in b) if (Object.prototype.hasOwnProperty.call(b, k)) o[k] = b[k]; if (extra) for (k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k]; return o; },
    mount: function (host, beatName, extra) { return create(host, window.CaspierMark.beat(beatName, extra)); },
    setQuality: function (q) { QUALITY = (q === 'low' || q === 'static') ? q : 'high'; AUTO_LOW = false; slowSince = 0; LIVE.forEach(function (it) { if (!it.dead) it.resize(); }); if (QUALITY !== 'static') { lastNow = 0; kick(); } return QUALITY; },
    quality: effQuality,
    fps: function () { return meter.fps; },
    live: function () { var n = 0; for (var i = 0; i < LIVE.length; i++) if (runnable(LIVE[i])) n++; return n; },
    total: function () { return LIVE.length; },
    setState: setStateAll,
    pulse: function (p) { LIVE.forEach(function (it) { if (!it.dead && (it.beat === 'orb' || it.beat === 'mark')) it.pulse(p); }); },
    nudge: function (p) { LIVE.forEach(function (it) { if (!it.dead && it.visible && it.nudge && it.beat !== 'mark' && it.beat !== 'think') it.nudge(p); }); },
    ready: function (f) { try { f(); } catch (e) { /* caller's problem */ } },
    toDataURL: function (size, bg, pad) {
      var c = document.createElement('canvas'); size = size || 64; c.width = c.height = size;
      var g = c.getContext('2d'); if (!g) return null; paintLogo(g, size, bg, pad); try { return c.toDataURL('image/png'); } catch (e) { return null; }
    },
    paintLogo: paintLogo
  };
})();
