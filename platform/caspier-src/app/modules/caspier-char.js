/* caspier-char.js — CaspierChar 2.0: the Caspier (کاسپیر) character for chat, exactly as designed (the user's own file the chat-character design file, engine part only).
   Vanilla JS, no dependencies, ONE <canvas> per instance, DOM API only (no innerHTML → Trusted Types), no network, no assets. 15 states, a chat lifecycle
   (event: typing / waiting / streaming / done / success / error / idle), a mouth that follows the text (feed), eyes that follow the pointer, a hop on tap.
   It is wired into the chat by chat-char.js. Public API: CaspierChar.mount(el, opts) → { set, event, feed, on, look, poke, tint, freeze, resume, info, destroy, state, states }. */
(function (root) {
'use strict';
const TAU = Math.PI * 2, BW = 150, BH = 145, CX = 300, CY = 300;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const sstep = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };

/* colour of the lit eye: springs run in HSL so hues travel the wheel */
function hsl2rgb(h, s, l) {
  h = ((h % 360) + 360) % 360; const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  const v = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(v[0] + m) * 255, (v[1] + m) * 255, (v[2] + m) * 255];
}
const rgba = (r, g, b, a) => `rgba(${r | 0},${g | 0},${b | 0},${clamp(a)})`;

const BASE = { glow: .7, sx: 1, sy: 1, oy: 0, tilt: 0, br: .012, lagY: 0, bx: 0,
  uS: 1, lS: 1, gap: 12.69, slitY: 9.53, pH: 32.77, pW: 170, cx0: 48.6, pR: 32.4, eW: 1, eH: 1, tiltU: 0, tiltL: 0, rot: 0, lid: 0, lidT: 0, arch: 0,
  eyeA: 1, xeye: 0, heart: 0, check: 0, dots: 0, qm: 0, gx: 0, gy: 0, fx: 0, fy: 0 };
const SPEC = { sx: [240, 12], sy: [240, 12], oy: [190, 13], tilt: [140, 10], lagY: [60, 7], bx: [300, 14],
  uS: [200, 19], lS: [200, 19], gap: [160, 18], slitY: [160, 18], pH: [160, 18], pW: [130, 16], cx0: [140, 16], pR: [160, 18], eW: [170, 17], eH: [170, 17], tiltU: [150, 15], tiltL: [150, 15], rot: [150, 15], lid: [260, 24], lidT: [150, 15], arch: [170, 17],
  eyeA: [110, 15], xeye: [140, 16], heart: [120, 15], check: [100, 11], dots: [60, 11], qm: [60, 11], glow: [50, 11],
  gx: [130, 16], gy: [130, 16], fx: [40, 9], fy: [40, 9], ch: [34, 12], cs: [34, 12], cl: [34, 12] };
const KEYS = Object.keys(BASE).concat(['ch', 'cs', 'cl']), KS = KEYS.map(k => SPEC[k] || [140, 15]);

/* states: c = [hue, saturation, lightness] of the lit eye. Idle is the logo, exactly. */
const ST = {
  idle: { n: 'آرام', d: 'همان چشم لوگو. نفس می‌کشد، پلک می‌زند و گاهی خودش به اطراف نگاه می‌کند.', c: [220, 0, .97], t: {} },
  listening: { n: 'گوش می‌دهد', d: 'چشم بازتر می‌شود و پلک پایین مثل سطح صدا بالا و پایین می‌رود.', c: [172, .7, .9], t: { eW: 1.04, glow: .9 } },
  thinking: { n: 'فکر می‌کند', d: 'نگاه بین چند نقطه می‌پرد و سه نقطه پشت سر هم روشن می‌شوند.', c: [36, .9, .88], t: { lid: .1, lS: .55, tiltU: -.06, dots: 1 } },
  searching: { n: 'جستجو می‌کند', d: 'چشم کمی تنگ می‌شود و مردمک از این سو به آن سو می‌رود.', c: [200, .85, .9], t: { eH: .94, uS: .92, eW: 1.06, lS: .7 } },
  speaking: { n: 'جواب می‌دهد', d: 'پلک پایین مثل لب با هجاها باز و بسته می‌شود و بین کلمه‌ها مکث دارد.', c: [100, .55, .9], t: { uS: .92, lS: .5, glow: .9 } },
  happy: { n: 'خوشحال', d: 'چشم به یک کمان خندان تبدیل می‌شود و بدنه می‌پرد.', c: [342, .85, .92], t: { uS: 1, lS: 0, slitY: 48, pH: 0, arch: 28, gap: 8, glow: .9 } },
  success: { n: 'کار تمام شد', d: 'چشم محو می‌شود و یک تیک کشیده می‌شود.', c: [150, .6, .9], t: { eyeA: 0, check: 1, glow: .9 } },
  surprised: { n: 'متعجب', d: 'چشم کاملاً باز می‌شود، مردمک کوچک می‌شود و بدنه یک‌باره منقبض می‌شود.', c: [48, .95, .9], t: { uS: 1.22, lS: 1.15, eW: 1.1, pW: 36, pH: 42, cx0: 0, pR: 18, gap: 14, sy: 1.06, sx: .96 } },
  confused: { n: 'گیج', d: 'پلک بالا کج می‌شود، نگاه این سو و آن سو می‌رود و بدنه کمی کج می‌شود.', c: [270, .6, .92], t: { lid: .1, lS: .6, tiltU: .1, qm: 1 } },
  sad: { n: 'ناراحت', d: 'پلک بالا سنگین و کج می‌شود، نگاه پایین می‌آید و یک اشک می‌افتد.', c: [212, .55, .88], t: { lid: .32, lidT: -.22, lS: .85, gap: 14, oy: 8, sy: .97, sx: 1.02, glow: .4 } },
  error: { n: 'خطا', d: 'چشم به یک ضربدر تبدیل می‌شود و بدنه می‌لرزد.', c: [4, .8, .9], t: { eyeA: 0, xeye: 1 } },
  sleep: { n: 'خواب', d: 'چشم به یک خط بسته می‌شود، نفس عمیق و کند است و یک z بالا می‌رود.', c: [226, .15, .8], t: { lid: 1, lS: .12, gap: 6, br: .035, oy: 8, glow: .25 } },
  curious: { n: 'کنجکاو', d: 'سر کج می‌شه، پلک بالا کمی بالا می‌ره و چشم دنبال تو می‌آد.', c: [16, .85, .9], t: { uS: 1.1, lS: .9, tiltU: -.14, eH: 1.06, tilt: .1 } },
  love: { n: 'عاشق', d: 'چشم به یک قلب تبدیل می‌شود و مثل قلب می‌تپد.', c: [348, .7, .9], t: { eyeA: 0, heart: 1, glow: 1 } },
  skeptical: { n: 'مشکوک', d: 'پلک نیمه‌بسته، نگاه از گوشه چشم و سر کمی کج.', c: [230, .2, .93], t: { lid: .46, lidT: .05, lS: .85, tilt: -.04 } }
};
const RESET = ['sx', 'sy', 'tilt', 'tiltU', 'tiltL', 'lS', 'uS', 'eW', 'eH', 'pH', 'pW', 'cx0', 'gap', 'br', 'slitY', 'rot', 'bx', 'lid', 'lidT', 'arch'];
const SQ = []; for (let i = 0; i < 120; i++) { const a = i / 120 * TAU, c = Math.cos(a), s = Math.sin(a); SQ.push([Math.sign(c) * Math.pow(Math.abs(c), .4), Math.sign(s) * Math.pow(Math.abs(s), .4)]); }
function sq(c, hw, hh, oy = 0) { c.beginPath(); SQ.forEach(([x, y], i) => i ? c.lineTo(x * hw, y * hh + oy) : c.moveTo(x * hw, y * hh + oy)); c.closePath(); }
function heartPath(c, s) { c.beginPath(); c.moveTo(0, s * .9); c.bezierCurveTo(-s * 1.25, s * .05, -s * .85, -s * .95, 0, -s * .35); c.bezierCurveTo(s * .85, -s * .95, s * 1.25, s * .05, 0, s * .9); c.closePath(); }
/* the logo's eye, fitted to the artwork (IoU 0.979) */
const G = { xl: -111.18, ax: 6.73, xr: 111.12, f1: .288, f2: .597, f3: .474, f4: .871, g1: .502, g4: .452, xl2: -109.26, xr2: 111.67, bx: 9.46, e1: .622, e2: .296, g: .669, h1: .482, h2: .613, j: .603, hu: 79.25, hl: 62.27 };
const PTS = [[.8, -.7], [-.75, -.55], [.25, -.95], [-.4, .15]];

function mount(host, opts) {
  const o = Object.assign({ state: 'idle', theme: 'auto', color: true, floor: true, zoom: 1, pointer: 'window', poke: true, maxRes: 540, label: 'کاسپیر', static: false }, opts || {});
  const reduce = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const cv = document.createElement('canvas');
  cv.style.cssText = 'display:block;width:100%;aspect-ratio:1;touch-action:manipulation' + (o.poke ? ';cursor:pointer' : '');
  cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', o.label);
  host.append(cv);
  const ctx = cv.getContext('2d'), ec = document.createElement('canvas'), ecx = ec.getContext('2d');
  let S = 1, Z = clamp(o.zoom, .5, 3), SH = .3, RING = '11,11,12', grain = null, TINT = 'rgb(255,255,255)', colorOn = o.color !== false, destroyed = false;
  const X = {}, V = {}, T = {};
  for (const k of KEYS) { X[k] = T[k] = BASE[k] !== undefined ? BASE[k] : 0; V[k] = 0; }
  const tintA = a => { const [r, g, b] = hsl2rgb(X.ch, clamp(X.cs), clamp(X.cl)); return rgba(r, g, b, a); };
  const deep = a => { const [r, g, b] = hsl2rgb(X.ch, clamp(X.cs) * .85, .55); return rgba(r, g, b, a); };
  let cur = 'idle', TS = { ...BASE }, baseHSL = ST.idle.c, stT = 0, vt = 0, beat = 0, ev = null, nextEv = 5, fcount = 0, blinkP = -1, nextBlink = 2, eacc = 0, kick = 0, lastFeed = -9;
  const parts = [], sac = { x: 0, y: 0, n: 0 }, thk = { i: 0, n: 0 }, ptr = { x: 0, y: 0, on: false, t: 0 }, handlers = {};
  const emit = (e, a) => (handlers[e] || []).forEach(f => { try { f(a); } catch (er) {} });

  function step(dt) { const n = Math.ceil(dt / .008), h = dt / n; for (let i = 0; i < n; i++) for (let j = 0; j < KEYS.length; j++) { const k = KEYS[j], p = KS[j]; V[k] += (p[0] * (T[k] - X[k]) - p[1] * V[k]) * h; X[k] += V[k] * h; } }
  function ripple(vs = .45, life = 1.3, a = 1) { parts.push({ k: 'sq', s: 1.04, vs, life, max: life, a }); }
  function applyColor() { const c = baseHSL; T.ch = X.ch + (((c[0] - X.ch + 540) % 360) - 180); T.cs = colorOn ? c[1] : 0; T.cl = colorOn ? c[2] : (c[2] > .85 ? .96 : c[2]); }
  function set(s) {
    if (!ST[s] || destroyed) return api;
    const c = ST[s], prev = cur; cur = s; TS = { ...BASE, ...c.t }; stT = vt; ev = null;
    for (const k in BASE) T[k] = TS[k];
    baseHSL = c.c; applyColor(); eacc = 0;
    if (prev !== s) { if (Math.random() < .8 && blinkP < 0) blinkP = 0; if (o.floor) ripple(.4, 1.3, .6); }
    if (s === 'success' && o.floor) ripple(.6, 1.2, 1);
    if (s === 'surprised') { V.oy -= 340; V.sy += 2.4; if (o.floor) ripple(.9, 1, 1); }
    if (s === 'happy') V.oy -= 240;
    if (prev !== s) emit('state', { state: s, name: c.n, desc: c.d });
    return api;
  }

  /* behaviour per frame */
  function idleEv(t) {
    if (!ev && t > nextEv) ev = { ty: ['away', 'tilt', 'smirk', 'curious', 'sigh'][Math.random() * 5 | 0], end: t + 1.4 + Math.random() * 1.2, s: Math.random() < .5 ? -1 : 1 };
    if (ev && t > ev.end) { ev = null; nextEv = t + 6 + Math.random() * 7; }
  }
  function beh(s, t) {
    const age = t - stT, env = sstep(0, .5, age), amp = reduce ? .3 : 1;
    const fresh = ptr.on && performance.now() - ptr.t < 4000;
    if (t > sac.n) { sac.x = (Math.random() - .5) * .14; sac.y = (Math.random() - .5) * .1; sac.n = t + .35 + Math.random() * 1.3; }
    let lx = (fresh ? ptr.x : Math.sin(t * .5) * .5 + Math.sin(t * .21) * .3) + sac.x, ly = (fresh ? ptr.y : Math.sin(t * .37) * .22) + sac.y;
    for (const k of RESET) T[k] = TS[k];
    T.oy = TS.oy + Math.sin(t * 1.3) * 4 * amp * (s === 'sleep' ? .3 : 1);
    T.tilt += Math.sin(t * .45) * .012 * amp;
    beat = 0;
    switch (s) {
      case 'idle': { idleEv(t); if (ev) {
        if (ev.ty === 'away') { lx = ev.s * .9; ly = -.1; }
        else if (ev.ty === 'tilt') { T.tilt += ev.s * .08; T.tiltU = ev.s * .06; }
        else if (ev.ty === 'smirk') { T.tiltL = ev.s * .1; T.lS = .8; }
        else if (ev.ty === 'curious') { T.tiltU = -.12; T.eH = 1.05; }
        else { T.br = .03; T.lid = .3; } } break; }
      case 'listening': { const n = Math.pow(Math.max(0, Math.sin(t * 1.9)), 8); T.oy += n * 5 * amp; T.sy -= n * .025; T.lS = .38 + .5 * Math.abs(Math.sin(t * 6.3) * Math.sin(t * 2.7 + 1)); T.tilt += .05; break; }
      case 'speaking': {
        const syl = Math.abs(Math.sin(t * 9.1 + Math.sin(t * 2.3) * 2) * Math.sin(t * 4.3 + 1)), gate = sstep(.1, .35, Math.sin(t * 1.7 + Math.sin(t * .6) * 2) * .5 + .5);
        const fed = vt - lastFeed < .45;
        const open = fed ? clamp(.16 + kick * .62 + .22 * syl) : .12 + .85 * syl * gate;      // fed by streamed text: the mouth follows it
        T.lS = TS.lS * (1 - env) + open * env; T.oy += Math.sin(t * 7) * 1.6 * amp * env; T.tilt += Math.sin(t * 1.9) * .02; break; }
      case 'thinking': {
        if (t > thk.n) { thk.i = (thk.i + 1 + (Math.random() * 3 | 0)) % 4; thk.n = t + 1.1 + Math.random() * .9; }
        lx = PTS[thk.i][0]; ly = PTS[thk.i][1]; T.tilt += Math.sin(t * .8) * .04; break; }
      case 'searching': lx = Math.sin(t * 2.2); ly = .05; break;
      case 'happy': { const u = Math.abs(Math.sin(t * 3.1)) * env; T.oy = -22 * u * amp; T.sy = TS.sy - .09 + .17 * u; break; }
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
  function update(dt, vd, t) {
    beh(cur, t); step(dt);
    const [r, g, b] = hsl2rgb(X.ch, clamp(X.cs), clamp(X.cl)); TINT = rgba(r, g, b, 1);
    kick *= Math.exp(-dt * 9);
    const can = !['happy', 'success', 'sleep', 'error', 'love'].includes(cur);
    if (blinkP >= 0) { blinkP += vd / .17; if (blinkP >= 1) blinkP = -1; }
    else if (can && t > nextBlink) { blinkP = 0; nextBlink = t + (Math.random() < .2 ? .3 : 2 + Math.random() * 3.5); }
    eacc += vd;
    if (cur === 'love' && eacc > .6) { eacc = 0; parts.push({ k: 'heart', x: CX + (Math.random() - .5) * BW * 1.3, y: CY + X.oy - BH - 10, vx: (Math.random() - .5) * 14, vy: -34, life: 2.2, max: 2.2, s: 6 + Math.random() * 5, ph: Math.random() * TAU }); }
    if (cur === 'sleep' && eacc > 1.6) { eacc = 0; parts.push({ k: 'z', x: CX + BW * .75, y: CY + X.oy - BH * .7, vx: 12, vy: -18, life: 3.2, max: 3.2, s: 22 }); }
    if (cur === 'sad' && eacc > 2.6) { eacc = 0; parts.push({ k: 'tear', x: CX + X.fx * 10 - 62, y: CY + X.oy + X.gy * 5 + 34, vx: 0, vy: 10, life: 1.4, max: 1.4, s: 6 }); }
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]; p.life -= vd; if (p.life <= 0) { parts.splice(i, 1); continue; }
      if (p.k === 'sq') p.s += p.vs * vd;
      else { p.x += p.vx * vd; p.y += p.vy * vd; if (p.k === 'tear') p.vy += 520 * vd; if (p.k === 'z') p.x += Math.sin(t * 3 + p.max) * .3; if (p.k === 'heart') p.x += Math.sin(t * 3 + p.ph) * .4; }
    }
    if (++fcount % 60 === 1) readTheme();
  }

  /* the eye: two cut-outs, as in the logo. The pupil is a bar of body drawn over the upper shape. */
  function upperPath(yub, h) {
    const a = yub - h; ecx.beginPath(); ecx.moveTo(G.xl, yub);
    ecx.bezierCurveTo(G.xl + G.f1 * (G.ax - G.xl), yub - G.g1 * h, G.xl + G.f2 * (G.ax - G.xl), a, G.ax, a);
    ecx.bezierCurveTo(G.ax + G.f3 * (G.xr - G.ax), a, G.ax + G.f4 * (G.xr - G.ax), yub - G.g4 * h, G.xr, yub); ecx.closePath();
  }
  function eyeSprite(bk) {
    const k = S * Z; ecx.setTransform(1, 0, 0, 1, 0, 0); ecx.clearRect(0, 0, ec.width, ec.height); ecx.setTransform(k, 0, 0, k, 170 * k, 120 * k);
    const lidE = clamp(Math.max(X.lid, bk)), lSe = Math.max(0, X.lS) * (1 - .8 * bk);
    const yub = X.slitY - X.gap / 2, ylt = X.slitY + X.gap / 2, h = G.hu * Math.max(0, X.uS) * X.eH, hl = G.hl * lSe * X.eH;
    ecx.globalCompositeOperation = 'source-over'; ecx.fillStyle = TINT;
    ecx.save(); ecx.scale(X.eW, 1);
    if (h > .5) { ecx.save(); ecx.translate(0, yub); ecx.rotate(X.tiltU); ecx.translate(0, -yub); upperPath(yub, h); ecx.fill(); ecx.restore(); }
    ecx.restore();
    ecx.globalCompositeOperation = 'destination-out'; ecx.fillStyle = '#000';
    const ph = (X.pH - X.gy * 6) * Math.min(1, Math.max(0, X.uS)) * X.eH, pw = X.pW, cx = X.cx0 + X.gx * 40;
    if (ph > .5 && pw > 2) {
      const x0 = cx - pw / 2, x1 = cx + pw / 2, y0 = yub - ph, y1 = yub + X.gap * .4, r = Math.max(0, Math.min(X.pR, pw / 2, y1 - y0));
      ecx.beginPath(); ecx.moveTo(x0 + r, y0); ecx.lineTo(x1 - r, y0); ecx.arcTo(x1, y0, x1, y0 + r, r); ecx.lineTo(x1, y1); ecx.lineTo(x0, y1); ecx.lineTo(x0, y0 + r); ecx.arcTo(x0, y0, x0 + r, y0, r); ecx.closePath(); ecx.fill();
    }
    if (X.arch > .5 && h > .5) { ecx.save(); ecx.scale(X.eW, 1); ecx.translate(0, X.arch); upperPath(yub, h); ecx.fill(); ecx.restore(); }
    if (lidE > .01 && h > .5) { const yl = (yub - h) + lidE * (h + 2); ecx.save(); ecx.translate(0, yl); ecx.rotate(X.lidT * (1 - lidE)); ecx.fillRect(-260, -260, 520, 260); ecx.restore(); }
    ecx.globalCompositeOperation = 'source-over'; ecx.fillStyle = TINT;
    if (hl > .5) { ecx.save(); ecx.scale(X.eW, 1); ecx.translate(0, ylt); ecx.rotate(X.tiltL); ecx.translate(0, -ylt);
      ecx.beginPath(); ecx.moveTo(G.xl2, ylt); ecx.lineTo(G.xr2, ylt);
      ecx.bezierCurveTo(G.bx + G.e1 * (G.xr2 - G.bx), ylt + G.g * hl, G.bx + G.e2 * (G.xr2 - G.bx), ylt + hl, G.bx, ylt + hl);
      ecx.bezierCurveTo(G.bx + G.h1 * (G.xl2 - G.bx), ylt + hl, G.bx + G.h2 * (G.xl2 - G.bx), ylt + G.j * hl, G.xl2, ylt); ecx.closePath(); ecx.fill(); ecx.restore(); }
  }
  /* body: a black tile with real thickness */
  function body() {
    sq(ctx, BW, BH, 9); ctx.fillStyle = '#000'; ctx.fill();
    sq(ctx, BW, BH, 0);
    let g = ctx.createLinearGradient(-BW, -BH, BW, BH); g.addColorStop(0, '#27282c'); g.addColorStop(.5, '#111214'); g.addColorStop(1, '#08080a');
    ctx.fillStyle = g; ctx.fill();
    ctx.save(); ctx.clip();
    g = ctx.createRadialGradient(X.fx * 10, 0, 0, X.fx * 10, 0, 210); g.addColorStop(0, tintA(.1 * clamp(X.glow, .2, 1.2))); g.addColorStop(1, tintA(0));
    ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = g; ctx.fillRect(-BW, -BH, BW * 2, BH * 2); ctx.globalCompositeOperation = 'source-over';
    g = ctx.createRadialGradient(-BW * .55, -BH * .75, 0, -BW * .55, -BH * .75, BW * 1.15); g.addColorStop(0, 'rgba(255,255,255,.11)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(-BW, -BH, BW * 2, BH * 2);
    if (grain && S * Z > .35) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = 'soft-light'; ctx.globalAlpha = .05; ctx.fillStyle = grain; ctx.fillRect(0, 0, cv.width, cv.height); ctx.restore(); }
    ctx.restore();
    sq(ctx, BW - .8, BH - .8, 0); g = ctx.createLinearGradient(-BW, -BH, BW, BH); g.addColorStop(0, 'rgba(255,255,255,.3)'); g.addColorStop(.5, 'rgba(255,255,255,.04)'); g.addColorStop(1, 'rgba(255,255,255,.1)');
    ctx.lineWidth = 1.4; ctx.strokeStyle = g; ctx.stroke();
  }
  function draw(t) {
    const W = cv.width;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, W);
    ctx.setTransform(S * Z, 0, 0, S * Z, S * CX * (1 - Z), S * CY * (1 - Z));
    const oy = X.oy, lift = clamp(-oy / 46), sink = clamp(oy / 30, 0, 1), fy = CY + BH + 20;
    if (o.floor) {
      ctx.save(); ctx.translate(CX, fy); ctx.scale(1, .13);
      let g = ctx.createRadialGradient(0, 0, 0, 0, 0, BW * 1.3 * (1 - lift * .3)); g.addColorStop(0, `rgba(0,0,0,${.45 * SH * (1 - lift * .5) * (1 + sink * .4)})`); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, BW * 1.35, 0, TAU); ctx.fill(); ctx.restore();
      ctx.save(); ctx.translate(CX, fy - 4); ctx.scale(1, .07);
      g = ctx.createRadialGradient(0, 0, 0, 0, 0, BW * .8 * (1 - lift * .35)); g.addColorStop(0, `rgba(0,0,0,${.75 * SH * (1 - lift * .7) * (1 + sink * .5)})`); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, BW * .85, 0, TAU); ctx.fill(); ctx.restore();
      parts.forEach(p => { if (p.k !== 'sq') return; const f = clamp(p.life / p.max);
        ctx.save(); ctx.translate(CX, CY + oy * .5); sq(ctx, BW * p.s, BH * p.s); ctx.lineWidth = 1.3; ctx.strokeStyle = `rgba(${RING},${f * .4 * p.a})`; ctx.stroke(); ctx.restore(); });
    }
    ctx.save(); ctx.translate(CX + X.bx + X.fx * 3, CY + oy); ctx.rotate(X.tilt);
    const b = Math.sin(t * 1.6) * X.br, syv = clamp(X.sy, .5, 1.5), sxv = X.sx * Math.pow(syv, -.5);
    ctx.scale(sxv * (1 + b), syv * (1 - b * 1.2));
    body();
    const bk = blinkP >= 0 ? Math.sin(Math.PI * blinkP) : 0, ea = clamp(X.eyeA);
    ctx.save(); ctx.translate(X.fx * 10, X.fy * 7 + (X.lagY - X.oy) * .6 + X.gy * 5); ctx.rotate(X.rot);
    const br = 1 + Math.sin(t * 1.6) * .012; ctx.scale(br, br);
    if (ea > .01) { eyeSprite(bk); ctx.globalAlpha = ea; ctx.drawImage(ec, -170, -120, 340, 240); ctx.globalAlpha = 1; }
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = TINT;
    if (X.check > .01) { const p = clamp(X.check) * 101, A = [-52, 4], B = [-18, 38], C = [56, -38]; ctx.lineWidth = 22; ctx.beginPath(); ctx.moveTo(A[0], A[1]);
      if (p < 34) { const f = p / 34; ctx.lineTo(A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f); }
      else { const f = clamp((p - 34) / 67); ctx.lineTo(B[0], B[1]); ctx.lineTo(B[0] + (C[0] - B[0]) * f, B[1] + (C[1] - B[1]) * f); }
      ctx.stroke(); }
    if (X.xeye > .01) { ctx.globalAlpha = clamp(X.xeye); ctx.lineWidth = 20; ctx.beginPath(); ctx.moveTo(-40, -40); ctx.lineTo(40, 40); ctx.moveTo(40, -40); ctx.lineTo(-40, 40); ctx.stroke(); ctx.globalAlpha = 1; }
    if (X.heart > .01) { ctx.globalAlpha = clamp(X.heart); const s = 58 * (1 + .14 * beat); heartPath(ctx, s); ctx.fillStyle = TINT; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.restore();
    if (X.dots > .02) for (let i = 0; i < 3; i++) { ctx.fillStyle = tintA(X.dots * (.2 + .8 * Math.max(0, Math.sin(t * 5 - i * .9)))); ctx.beginPath(); ctx.arc((i - 1) * 20, BH - 34, 4.6, 0, TAU); ctx.fill(); }
    ctx.restore();
    if (X.qm > .02) { ctx.save(); ctx.translate(CX + BW * .9, CY + oy - BH * .95 + Math.sin(t * 2.2) * 5); ctx.rotate(.2); ctx.font = '700 54px Vazirmatn,system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = `rgba(${RING},${X.qm * .5})`; ctx.fillText('؟', 0, 0); ctx.restore(); }
    parts.forEach(p => { const f = clamp(p.life / p.max);
      if (p.k === 'heart') { ctx.save(); ctx.translate(p.x, p.y); ctx.fillStyle = deep(Math.sin(Math.PI * (1 - f)) * .85); heartPath(ctx, p.s * (.6 + .4 * Math.sin(Math.PI * (1 - f)))); ctx.fill(); ctx.restore(); }
      else if (p.k === 'tear') { const a = clamp(f * 3), r = p.s * (1 - f * .2); ctx.save(); ctx.translate(p.x, p.y); ctx.fillStyle = deep(.85 * a);
        ctx.beginPath(); ctx.moveTo(0, -r * 1.6); ctx.bezierCurveTo(r, -r * .2, r, r, 0, r); ctx.bezierCurveTo(-r, r, -r, -r * .2, 0, -r * 1.6); ctx.fill(); ctx.restore(); }
      else if (p.k === 'z') { ctx.save(); ctx.font = `500 ${p.s * (1.7 - f * .7)}px Vazirmatn,system-ui,sans-serif`; ctx.textAlign = 'center'; ctx.fillStyle = `rgba(${RING},${Math.sin(Math.PI * (1 - f)) * .45})`; ctx.fillText('z', p.x, p.y); ctx.restore(); } });
  }

  /* canvas, theme, input */
  function readTheme() {
    let dark = o.theme === 'dark';
    if (o.theme === 'auto') { const dt = document.documentElement.getAttribute('data-theme'); dark = dt === 'dark' || (dt !== 'light' && !!(root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)').matches)); }
    SH = dark ? .8 : .3; RING = dark ? '236,238,242' : '11,11,12';
  }
  function makeGrain() {
    const n = document.createElement('canvas'); n.width = n.height = 128; const c = n.getContext('2d'), im = c.createImageData(128, 128);
    for (let i = 0; i < im.data.length; i += 4) { const v = 128 + (Math.random() - .5) * 150; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
    c.putImageData(im, 0, 0); grain = ctx.createPattern(n, 'repeat');
  }
  function resize() {
    const size = Math.min(cv.clientWidth || 200, o.maxRes), d = Math.min(root.devicePixelRatio || 1, 2.5);
    cv.width = cv.height = Math.max(64, Math.round(size * d)); S = cv.width / 600;
    ec.width = Math.ceil(340 * S * Z); ec.height = Math.ceil(240 * S * Z); makeGrain();
    draw(vt);                                   // resizing clears the canvas: repaint at once, even while paused offscreen
  }
  function aim(e) {
    const r = cv.getBoundingClientRect();
    ptr.x = clamp((e.clientX - (r.left + r.width / 2)) / (Math.max(r.width, 120) * .55 + 80), -1, 1);
    ptr.y = clamp((e.clientY - (r.top + r.height / 2)) / (Math.max(r.height, 120) * .55 + 80), -1, 1);
    ptr.on = true; ptr.t = performance.now();
  }
  function poke() { V.sy -= 2.8; V.oy -= 220; blinkP = 0; if (o.floor) ripple(.5, .9, .8); return api; }
  const onMove = e => aim(e);
  const onDown = e => {
    aim(e); if (!o.poke) return;
    const r = cv.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * 600, py = (e.clientY - r.top) / r.height * 600;
    const dx = (px - CX) / Z, dy = (py - CY) / Z - X.oy;
    if (Math.abs(dx) < BW * 1.05 && Math.abs(dy) < BH * 1.05) poke();
  };
  if (o.pointer !== 'none') root.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerdown', onDown);

  /* loop: pauses when scrolled out of view or the tab is hidden */
  let last = performance.now(), rafId = 0, running = false, visible = true;
  function frame(now) {
    if (destroyed || !running) return;
    const rd = Math.min(.033, (now - last) / 1000); last = now;
    if (visible) { const vd = rd * (reduce ? .5 : 1); vt += vd; update(rd, vd, vt); draw(vt); }
    rafId = requestAnimationFrame(frame);
  }
  function resume() { if (destroyed || running) return api; running = true; last = performance.now(); rafId = requestAnimationFrame(frame); return api; }
  function freeze() { running = false; cancelAnimationFrame(rafId); draw(vt); return api; }
  let io = null; if (root.IntersectionObserver) { io = new IntersectionObserver(es => { visible = es[es.length - 1].isIntersecting; if (visible && !destroyed) draw(vt); }); io.observe(cv); }
  let ro = null; if (root.ResizeObserver) { ro = new ResizeObserver(resize); ro.observe(cv); }

  /* chat lifecycle → state */
  let evT = 0;
  const MAP = { typing: 'listening', waiting: 'thinking', searching: 'searching', streaming: 'speaking', idle: 'idle', done: 'happy', success: 'success', error: 'error', sleep: 'sleep' };
  const BACK = { done: 1900, success: 1900, error: 2600 };
  function event(name) {
    const s = MAP[name]; if (!s) return api; clearTimeout(evT); set(s);
    if (BACK[name]) evT = setTimeout(() => set('idle'), BACK[name]);
    return api;
  }

  const api = {
    el: cv, states: Object.keys(ST), set, event, poke, freeze, resume,
    get state() { return cur; },
    info: s => ST[s] ? { name: ST[s].n, desc: ST[s].d } : null,
    on(e, f) { (handlers[e] = handlers[e] || []).push(f); return api; },
    tint(b) { colorOn = b === undefined ? !colorOn : !!b; applyColor(); return api; },
    look(x, y) { ptr.x = clamp(x, -1, 1); ptr.y = clamp(y, -1, 1); ptr.on = true; ptr.t = performance.now(); return api; },
    feed(n) { kick = Math.min(1, kick + .55 * Math.min(1, n === undefined ? 1 : n)); lastFeed = vt; return api; },
    destroy() { destroyed = true; running = false; cancelAnimationFrame(rafId); clearTimeout(evT); root.removeEventListener('pointermove', onMove); if (io) io.disconnect(); if (ro) ro.disconnect(); try { cv.remove(); } catch (e) {} }
  };

  /* init */
  { const c = ST.idle.c; X.ch = T.ch = c[0]; X.cs = T.cs = c[1]; X.cl = T.cl = c[2]; }
  readTheme(); resize();
  if (o.state !== 'idle' && ST[o.state]) { cur = 'idle'; set(o.state); for (const k in X) { X[k] = T[k]; V[k] = 0; } }
  else set('idle');
  if (o.static) { beh(cur, 0); step(.3); draw(0); } else resume();
  return api;
}

root.CaspierChar = { mount, states: Object.keys(ST), info: s => ST[s] ? { name: ST[s].n, desc: ST[s].d } : null };
})(typeof window !== 'undefined' ? window : this);
