/* Caspier — the voice orb (CaspierOrb). Vanilla JS, no dependencies, canvas 2D only (no layout work per frame).
   Two audio channels go in — the student's microphone ('user') and Caspier's spoken reply ('ai') — each as an AnalyserNode
   (attachAnalyser), a MediaStream (attachStream), a media element (attachElement) or a scalar level (setLevel). Every frame each
   channel becomes stable 0..1 features (level, low/mid/high energy, a 7-band spectrum, pitch centre, syllable onsets, voice
   activity) with automatic gain, and the orb is drawn from them: a living membrane core, cascading glass layers, rings on
   syllable onsets, orbiting comets while thinking, a slashed eye when muted.
   States: off · idle · listening · thinking · speaking · muted · error — springs between presets, nothing snaps.
   The live voice view drives the state from the real pipeline (setMode); auto mode (derive it from the two voices) also exists.
   prefers-reduced-motion: motion is scaled down, no rings, and the loop draws only for a short settle after each change.
   Also: CaspierOrb.view(state, hearing) — the view's state machine (title, hint, button icon/label/action per state). */
(function (root) {
'use strict';
const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const sm = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };
const damp = (cur, x, dt, ka, kr) => cur + (x - cur) * (1 - Math.exp(-dt * (x > cur ? ka : kr)));
const NB = 7, EDGES = [90, 170, 300, 540, 1000, 1900, 3600, 7000];

/* ══════════ Meter: turns one audio channel into stable 0–1 features ══════════ */
class Meter {
  constructor() {
    this.lvl = 0; this.low = 0; this.mid = 0; this.high = 0; this.cent = .4; this.onset = 0;
    this.bins = new Float32Array(NB);
    this.active = false; this.activeFor = 0; this.activeSince = -99; this.silentSince = -99;
    this._fl = new Float32Array(4 + NB); this._pk = new Float32Array(4 + NB).fill(.3);
    this._raw = new Float32Array(NB); this._prev = new Float32Array(NB);
    this._fm = .02; this._cool = 0; this._on = 0; this._off = 0; this._age = 0;
    this._len = 0; this._sr = 48000; this._r = null; this._ns = Math.random() * 10;
    this.an = null; this.fn = null; this.ext = null; this.fbuf = null; this.tbuf = null;
  }
  setAnalyser(an) {
    an.fftSize = 1024; an.smoothingTimeConstant = .3; an.minDecibels = -92; an.maxDecibels = -18;
    this.an = an; this.fn = null; this.ext = null; this._sr = an.context.sampleRate;
    this.fbuf = new Uint8Array(an.frequencyBinCount); this.tbuf = new Uint8Array(an.fftSize);
  }
  configure(len, sr) {
    if (len === this._len && sr === this._sr && this._r) return;
    this._len = len; this._sr = sr;
    const bw = sr / 2 / len, ix = f => clamp(Math.round(f / bw), 0, len - 1);
    const rg = (a, b) => { const x = ix(a), y = ix(b); return [x, Math.max(x + 1, y)]; };
    this._r = { low: rg(90, 400), mid: rg(400, 2500), high: rg(2500, 7000), b: [] };
    for (let k = 0; k < NB; k++) this._r.b.push(rg(EDGES[k], EDGES[k + 1]));
  }
  _avg(f, r) { let s = 0; for (let i = r[0]; i < r[1]; i++) s += f[i]; return s / (r[1] - r[0]) / 255; }
  /* automatic gain: the floor follows the quietest recent level, the ceiling the loudest */
  _norm(i, x, dt) {
    let fl = this._fl[i], pk = this._pk[i];
    const up = this._age < 1.2 ? 3 : .02;
    fl += (x - fl) * Math.min(1, dt * (x < fl ? 8 : up));
    pk = x > pk ? x : pk + (x - pk) * Math.min(1, dt * .25);
    pk = Math.max(pk, fl + .10);
    this._fl[i] = fl; this._pk[i] = pk;
    return clamp((x - fl) / (pk - fl));
  }
  feed(freq, rms, dt, sr, t) {
    dt = clamp(dt, .001, .1); this._age += dt; this.configure(freq.length, sr || this._sr);
    const R = this._r;
    const lowR = this._avg(freq, R.low), midR = this._avg(freq, R.mid), highR = this._avg(freq, R.high);
    if (rms < 0) rms = midR * .22;
    const nR = this._norm(0, rms, dt), nL = this._norm(1, lowR, dt), nM = this._norm(2, midR, dt), nH = this._norm(3, highR, dt);
    let fx = 0, sw = 0, sk = 0;
    for (let k = 0; k < NB; k++) {
      const v = this._avg(freq, R.b[k]);
      fx += Math.max(0, v - this._prev[k]); this._prev[k] = v;
      const n = Math.pow(this._norm(4 + k, v, dt), 1.15);
      this.bins[k] = damp(this.bins[k], n, dt, 50, 9); sw += this.bins[k]; sk += k * this.bins[k];
    }
    fx /= NB;
    this.lvl = damp(this.lvl, clamp(.62 * nR + .38 * nM), dt, 55, 8);
    this.low = damp(this.low, nL, dt, 45, 7); this.mid = damp(this.mid, nM, dt, 50, 8); this.high = damp(this.high, nH, dt, 60, 12);
    if (sw > .25) this.cent = damp(this.cent, sk / sw / (NB - 1), dt, 8, 4);
    this._onsets(fx, dt); this._vad(dt, t);
  }
  feedLevel(level, dt, t) {                    // fallback: only a scalar level exists, so the shape is derived from it
    const n = k => .5 + .5 * Math.sin(t * (2.1 + k * .9) + k * 1.7 + this._ns);
    const pl = this.lvl; level = clamp(level);
    this.lvl = damp(this.lvl, level, dt, 55, 8);
    this.low = damp(this.low, level * (.75 + .25 * n(0)), dt, 45, 7);
    this.mid = damp(this.mid, level * (.9 + .1 * n(1)), dt, 50, 8);
    this.high = damp(this.high, level * (.35 + .5 * n(2)), dt, 60, 12);
    for (let k = 0; k < NB; k++) this.bins[k] = damp(this.bins[k], level * (.45 + .55 * n(k + 3)) * (1 - .07 * k), dt, 50, 9);
    this.cent = damp(this.cent, .3 + .4 * n(9), dt, 3, 3);
    this._cool -= dt;
    if ((this.lvl - pl) / dt > 2.2 && level > .2 && this._cool <= 0) { this.onset = 1; this._cool = .12; }
    this.onset *= Math.exp(-dt * 10); this._vad(dt, t);
  }
  decay(dt, t) {
    this.lvl = damp(this.lvl, 0, dt, 20, 6); this.low = damp(this.low, 0, dt, 20, 6); this.mid = damp(this.mid, 0, dt, 20, 6); this.high = damp(this.high, 0, dt, 20, 8);
    for (let k = 0; k < NB; k++) this.bins[k] = damp(this.bins[k], 0, dt, 20, 7);
    this.onset *= Math.exp(-dt * 10); this._vad(dt, t);
  }
  _onsets(fx, dt) {
    this._fm += (fx - this._fm) * Math.min(1, dt * 1.5); this._cool -= dt;
    if (fx > this._fm * 2.4 + .012 && this.lvl > .14 && this._cool <= 0) { this.onset = 1; this._cool = .11; }
    this.onset *= Math.exp(-dt * 10);
  }
  _vad(dt, t) {                                // hysteresis + hang time: no flicker between words
    if (!this.active) {
      if (this.lvl > .26) { this._on += dt; if (this._on > .07) { this.active = true; this.activeSince = t; this._on = 0; } } else this._on = 0;
    } else {
      if (this.lvl < .14) { this._off += dt; if (this._off > .38) { this.active = false; this.silentSince = t; this._off = 0; } } else this._off = 0;
    }
    this.activeFor = this.active ? t - this.activeSince : 0;
  }
  update(dt, t) {
    if (this.an) {
      this.an.getByteFrequencyData(this.fbuf); this.an.getByteTimeDomainData(this.tbuf);
      const tb = this.tbuf; let s = 0;
      for (let i = 0; i < tb.length; i++) { const v = (tb[i] - 128) / 128; s += v * v; }
      this.feed(this.fbuf, Math.sqrt(s / tb.length), dt, this._sr, t);
    } else if (this.fn) { const o = this.fn(dt); this.feed(o.freq, o.rms, dt, o.sr, t); }
    else if (this.ext !== null) this.feedLevel(this.ext, dt, t);
    else this.decay(dt, t);
  }
}

/* ══════════ presets: every state is a set of spring targets, nothing snaps ══════════ */
const DEF = { cs: .8, cA: 0, cflat: .88, crot: 0, egg: .5, lobe: 0, lobeD: 1, swirl: .2, lay: 0, spread: .12, rad: .9, rg: 0, halo: .05, bite: 0, logoA: 1, logoS: 1, logoY: 1, memb: 0, orbit: 0, wU: 0, wA: 0, react: 0, slash: 0 };
const PRE = {
  off:       { cs: .62, cA: 0,   cflat: .88, crot: -.5, egg: 0,  swirl: .12, lay: 0,   spread: .10, rad: .90, rg: 0,    halo: .05, bite: 0,   logoA: 1, logoS: 1, logoY: 1,   memb: 0,   orbit: 0, wU: 0,  wA: 0,  react: 0 },
  idle:      { cs: .86, cA: .74, cflat: 0,   crot: 0,   egg: .6, swirl: .26, lay: .38, spread: .12, rad: .88, rg: .05,  halo: .10, bite: .10, logoA: 0, logoS: 1, logoY: .08, memb: .14, orbit: 0, wU: .5, wA: .5, react: .55 },
  listening: { cs: .94, cA: .80, cflat: 0,   crot: -.2, egg: 1,  swirl: -.62, lay: .62, spread: .17, rad: .86, rg: -.12, halo: .14, bite: .55, logoA: 0, logoS: 1, logoY: .08, memb: .5,  orbit: 0, wU: 1,  wA: 0,  react: 1 },
  thinking:  { cs: .74, cA: .70, cflat: 0,   crot: .3,  egg: .2, lobe: 1, lobeD: 1.1, swirl: 3.4, lay: .95, spread: .32, rad: .98, rg: 0, halo: .06, bite: 0, logoA: 0, logoS: 1, logoY: .08, memb: .08, orbit: 1, wU: .1, wA: .1, react: .35 },
  muted:     { cs: .62, cA: 0,   cflat: .88, crot: -.5, egg: 0,  swirl: .10, lay: 0,   spread: .10, rad: .90, rg: 0,    halo: .03, bite: 0,   logoA: .62, logoS: 1, logoY: .55, memb: 0,  orbit: 0, wU: 0,  wA: 0,  react: 0, slash: 1 },
  error:     { cs: .66, cA: .5,  cflat: 0,   crot: 0,   egg: .2, swirl: .06, lay: .22, spread: .06, rad: .80, rg: 0,    halo: .02, bite: .9,  logoA: 0, logoS: 1, logoY: .08, memb: 0,  orbit: 0, wU: 0,  wA: 0,  react: 0 },
  speaking:  { cs: 1.02, cA: .82, cflat: 0,  crot: .1,  egg: 1,  swirl: 1.1, lay: .80, spread: .26, rad: 1.04, rg: .16, halo: .20, bite: .20, logoA: 0, logoS: 1, logoY: .08, memb: 1,   orbit: 0, wU: 0,  wA: 1,  react: 1 }
};
const KD = { slash: [26, 10.2], swirl: [13, 7.2], logoA: [30, 11], logoS: [24, 10], logoY: [26, 10.2], cA: [30, 10], wU: [22, 9.4], wA: [22, 9.4], react: [22, 9.4], orbit: [18, 8.5], memb: [26, 9.5] };
const MODES = ['off', 'idle', 'listening', 'thinking', 'speaking', 'muted', 'error'];
const LABELS = { off: 'کاسپیر', idle: 'کاسپیر آماده است', listening: 'کاسپیر گوش می‌دهد', thinking: 'کاسپیر دارد فکر می‌کند', speaking: 'کاسپیر صحبت می‌کند', muted: 'میکروفون بی‌صداست', error: 'خطا' };
const EYE = typeof Path2D === 'undefined' ? [] : [new Path2D('M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z'), new Path2D('M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z')];

/* ══════════ the orb ══════════ */
function mount(host, opts) {
  const o = Object.assign({ auto: false, res: 0, maxRes: 440, layers: 4, mode: 'off', aria: true, labels: {} }, opts || {});
  const RM = !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const hw = host.getBoundingClientRect().width || 0, dp0 = Math.min(root.devicePixelRatio || 1, 2);
  const S = (o.res || (hw ? Math.max(240, Math.min(o.maxRes || 440, Math.round(hw * dp0 * .9 / 2) * 2)) : 360)), C = S / 2, R0 = S * .315, u = S / 360;
  const L10 = Object.assign({}, LABELS, o.labels);
  if (o.aria !== false) host.setAttribute('role', 'img');
  const mkc = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const orb = mkc(S, S), lg = mkc(2, 2), tc = mkc(S, S), cv = mkc(S, S);
  for (const c of [orb, lg]) c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:manipulation';
  orb.setAttribute('aria-hidden', 'true'); lg.setAttribute('aria-hidden', 'true');
  host.append(orb, lg);
  const ctx = orb.getContext('2d'), lx = lg.getContext('2d'), tx = tc.getContext('2d'), cx = cv.getContext('2d');

  function soft(c, x, y, r, a, h, rgb) {
    rgb = rgb || '255,255,255';
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${rgb},${a.toFixed(3)})`);
    g.addColorStop(h, `rgba(${rgb},${(a * .9).toFixed(3)})`);
    g.addColorStop(Math.min(.985, h + (1 - h) * .55), `rgba(${rgb},${(a * .3).toFixed(3)})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  }
  const COOL = '238,242,250', WARM = '255,252,248';
  function rim(c, x, y, r, a) {                 // glassy disc: dim body, bright feathered edge
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${COOL},${(a * .12).toFixed(3)})`);
    g.addColorStop(.58, `rgba(${COOL},${(a * .24).toFixed(3)})`);
    g.addColorStop(.87, `rgba(${COOL},${a.toFixed(3)})`);
    g.addColorStop(1, `rgba(${COOL},0)`);
    c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  }

  /* springs */
  const sp = {}; for (const k in DEF) sp[k] = { v: DEF[k], x: 0, t: DEF[k] };
  const g = k => sp[k].v;
  function stepSprings(dt) {
    const n = Math.max(1, Math.ceil(dt / .008)), h = dt / n;
    for (const k in sp) { const s = sp[k], [K, D] = KD[k] || [34, 9.5]; for (let i = 0; i < n; i++) { s.x += (K * (s.t - s.v) - D * s.x) * h; s.v += s.x * h; } }
  }
  const NL = 5, lay = [...Array(NL)].map(() => ({ v: 0, x: 0, t: 0 }));
  let nLayers = 4;
  function layers(n) { nLayers = clamp(Math.round(n), 1, NL); lay.forEach((s, i) => { s.t = i < nLayers ? 1 : 0; }); }
  layers(o.layers);

  /* audio channels */
  const U = new Meter(), A = new Meter(), meters = { user: U, ai: A };
  let actx = null;
  const getCtx = () => { if (!actx) { const AC = root.AudioContext || root.webkitAudioContext; actx = new AC(); } if (actx.state === 'suspended') actx.resume().catch(() => {}); return actx; };
  const M = r => { const m = meters[r === 'ai' ? 'ai' : 'user']; m.fn = null; m.ext = null; return m; };
  const api = {
    meters, modes: MODES,
    attachAnalyser(an, role) { M(role).setAnalyser(an); return api; },
    attachStream(stream, role) {
      const c = getCtx(), an = c.createAnalyser(); c.createMediaStreamSource(stream).connect(an);
      if (role === 'ai') { try { const a = new Audio(); a.muted = true; a.srcObject = stream; a.play().catch(() => {}); } catch (e) {} }
      return api.attachAnalyser(an, role);
    },
    attachElement(el, role) {
      const c = getCtx(), an = c.createAnalyser(), src = c.createMediaElementSource(el); src.connect(an); src.connect(c.destination);
      return api.attachAnalyser(an, role);
    },
    attachMic(stream) { return api.attachStream(stream, 'user'); },
    detach(role) { const m = meters[role === 'ai' ? 'ai' : 'user']; m.an = null; m.fn = null; m.ext = null; return api; },
    attachSource(role, fn) { const m = M(role); m.an = null; m.fn = fn; return api; },
    setLevel(role, v) { const m = meters[role === 'ai' ? 'ai' : 'user']; m.an = null; m.fn = null; m.ext = clamp(v); return api; },
    layers
  };

  /* state */
  let mode = 'off', auto = !!o.auto, userSpoke = false, modeSince = 0, thinkT = 0, destroyed = false, rafId = 0;
  const handlers = {};
  const emit = (e, a) => (handlers[e] || []).forEach(f => { try { f(a); } catch (er) {} });
  api.on = (e, f) => { (handlers[e] = handlers[e] || []).push(f); return api; };
  const ph = [.4, 2.1, 3.9, 5.2, 1.3], oph = [0, 2.1, 4.2], rings = [];
  let nowT = 0, flinch = 0, flash = 0, spinV = 0, rot = 0, memAng = 0, shk = 0, thinkLag = 0, settleUntil = 0;
  /* reduced motion: draw only for a short settle after each change, then hold the still frame */
  function wake() { settleUntil = (root.performance ? root.performance.now() : Date.now()) / 1000 + 1.4; if (RM && running && !destroyed && !rafId) rafId = requestAnimationFrame(frame); }
  function applyMode(m, from) {
    if (!PRE[m]) return;
    const prev = mode; mode = m; modeSince = nowT;
    const p = PRE[m]; for (const k in DEF) sp[k].t = p[k] !== undefined ? p[k] : DEF[k];
    if (m === 'listening' && prev === 'speaking' && from === 'auto') flinch = 1;
    if (m === 'error') { flinch = 1; shk = 1; }
    if (o.aria !== false) host.setAttribute('aria-label', L10[m] || '');
    if (m !== 'listening') userSpoke = false;
    if (m === 'thinking') thinkT = nowT;
    if (m === 'thinking') thinkLag = 0;
    if (charInst && charInst.set) { try { charInst.set(ORB_TO_CHAR[m] || 'idle'); } catch (e) {} }
    if (prev !== m) emit('mode', m);
    wake();
  }
  let charInst = o.char || null;
  api.attachChar = c => { charInst = c || null; if (charInst && charInst.set) { try { charInst.set(ORB_TO_CHAR[mode] || 'idle'); } catch (e) {} } return api; };
  api.setMode = (m, op) => { if (!(op && op.keepAuto)) auto = false; if (m !== mode || (op && op.force)) applyMode(m, 'manual'); return api; };
  api.flinch = () => { flinch = 1; wake(); return api; };                 // barge-in: the user cut the reply short
  api.thinking = sec => { thinkLag = clamp((+sec || 0) / 12, 0, 1); return api; };   // server latency: the comets speed up as the wait grows
  api.auto = on => { if (on === undefined) return auto; auto = !!on; return api; };
  Object.defineProperty(api, 'mode', { get: () => mode });

  function autoStep(t) {
    if (mode === 'muted' || mode === 'error') return;
    const ua = U.active, aa = A.active;
    let next = mode;
    const userDom = ua && (!aa || (U.activeFor > .22 && U.lvl > A.lvl * .7));
    if (userDom) { next = 'listening'; if (U.activeFor > .35) userSpoke = true; }
    else if (aa) next = 'speaking';
    else if (mode === 'listening') {
      if (userSpoke && t - U.silentSince > .6) next = 'thinking';
      else if (!userSpoke && t - modeSince > 14) next = 'idle';
    } else if (mode === 'speaking') { if (t - A.silentSince > .8) next = 'idle'; }
    else if (mode === 'thinking') { if (t - thinkT > 30) next = 'idle'; }
    if (next !== mode) applyMode(next, 'auto');
  }

  /* level history (cascade between layers) */
  const H = new Float32Array(256); let hh = 0, acc = 0, lvl = 0, prevOns = 0, ringCool = 0;
  const lv = ms => { const n = ms / 16.667, i = Math.floor(n), f = n - i; return H[(hh - i) & 255] * (1 - f) + H[(hh - i - 1) & 255] * f; };

  /* ─── drawing ─── */
  function drawScene(t, d, L) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, S, S); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 1;
    if (shk > .01) ctx.translate(Math.sin(t * 52) * shk * 5 * u, 0);
    const rad = g('rad'), ly = g('lay'), rg = g('rg'), spread = g('spread'), react = g('react');
    soft(ctx, C, C, R0 * rad * (1.26 + .16 * d.high), clamp(g('halo') * (1 + .9 * L + .6 * d.low) + .06 * flash, 0, .45), .08, COOL);

    for (let i = 0; i < NL; i++) {
      const vis = lay[i].v; if (vis < .01) continue;
      const Li = lv(i * 70), band = i % 3 === 0 ? d.low : i % 3 === 1 ? d.mid : d.high;
      const rA = R0 * rad * (1 - .05 * i) * (1 + rg * Li + .03 * band * react) * (1 + .014 * Math.sin(t * 1.1 + i * 1.7)) * (1 + .03 * flash) * (1 - .07 * flinch);
      const shimmer = 1 + .35 * d.high * Math.sin(t * 31 + i * 2.3);
      const a = clamp(ly * (.36 - .04 * i) + .12 * Li * Math.min(1, ly) + .05 * band * react, 0, .62) * clamp(vis) * shimmer;
      if (a < .004) continue;
      const off = spread * R0 * (1 - .09 * i) * (1 + .35 * Li), an = ph[i];
      const ox = Math.cos(an) * off, oy = Math.sin(an) * off;
      const dd = rA * (.11 + .06 * ly + .03 * i + .04 * d.mid * react), bn = an + .35 + .5 * (d.cent - .4) * react;
      tx.setTransform(1, 0, 0, 1, 0, 0); tx.clearRect(0, 0, S, S);
      tx.globalCompositeOperation = 'source-over'; rim(tx, C + ox, C + oy, rA, a);
      tx.globalCompositeOperation = 'destination-out'; soft(tx, C + ox + Math.cos(bn) * dd, C + oy + Math.sin(bn) * dd, rA * .97, 1, .45);
      ctx.drawImage(tc, 0, 0);
    }

    /* core: a membrane of soft discs, shaped by the spectrum */
    const cA = g('cA');
    let cox = 0, coy = 0, rc = 0;
    if (cA > .01) {
      const egg = g('egg'), flat = g('cflat'), memb = g('memb');
      rc = R0 * .46 * g('cs') * (1 + .045 * Math.sin(t * 1.3) + .24 * L * (.55 + .45 * egg) + .12 * d.low * react) * (1 - .18 * flinch);
      const ex = egg * (.08 + .12 * L);
      const sx = (1 - ex * .7) * (1 + flat * 1.05), sy = (1 + ex) * (1 - flat * .84);
      const k = spread * R0 * .3, lift = -(d.cent - .4) * R0 * .07 * react;
      cox = -Math.cos(ph[0]) * k + Math.sin(t * .43) * 2.4 * u; coy = -Math.sin(ph[0]) * k + Math.cos(t * .37) * 2.4 * u + lift;
      cx.setTransform(1, 0, 0, 1, 0, 0); cx.clearRect(0, 0, S, S); cx.globalCompositeOperation = 'source-over';
      cx.save(); cx.translate(C + cox, C + coy); cx.rotate(g('crot') + .16 * Math.sin(t * .6) + (d.cent - .4) * .5 * react); cx.scale(sx, sy);
      soft(cx, 0, 0, rc * 1.3, 1, .64);
      if (memb > .02) {
        for (let b = 0; b < NB; b++) {
          const a0 = (b + .5) / NB * Math.PI, dist = rc * (.3 + .66 * d.bins[b] * memb), rr = rc * .56;
          for (const sg of [1, -1]) { const aa = memAng + sg * a0; soft(cx, Math.cos(aa) * dist, Math.sin(aa) * dist, rr, .85, .38); }
        }
      }
      const lb = g('lobe');
      if (lb > .02) { const la = ph[1] * 1.35, ld = rc * g('lobeD') * .8; soft(cx, Math.cos(la) * ld, Math.sin(la) * ld, rc * .78 * lb + 1, .85 * lb, .5); }
      cx.restore();
      cx.globalCompositeOperation = 'source-atop'; cx.fillStyle = `rgb(${WARM})`; cx.fillRect(0, 0, S, S);
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = cA; ctx.drawImage(cv, 0, 0); ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'lighter';
      soft(ctx, C + cox - rc * .26, C + coy - rc * .34, rc * .6, .11 * cA, .2, WARM);      // soft top-left light: a little volume
      const b = g('bite');
      if (b > .02) {
        ctx.globalCompositeOperation = 'destination-out'; const ba = -ph[0] * .6 + 2.1;
        soft(ctx, C + cox + Math.cos(ba) * rc * .98, C + coy + Math.sin(ba) * rc * .98, rc * .6, Math.min(1, b * .9), .35);
        ctx.globalCompositeOperation = 'lighter';
      }
    }

    /* thinking: three comets with trails */
    const ob = g('orbit');
    if (ob > .02) {
      const dirs = [1, -1, 1];
      for (let i = 0; i < 3; i++) {
        const ro = R0 * rad * (.66 + .11 * i) * (1 + .05 * L), dir = dirs[i];
        for (let j = 0; j < 11; j++) {
          const an = oph[i] - dir * j * .085, f = j === 0 ? 1 : Math.pow(1 - j / 11, 1.6) * .55, r = (j === 0 ? 6.5 : 5.4 - .38 * j) * u;
          soft(ctx, C + Math.cos(an) * ro, C + Math.sin(an) * ro, Math.max(1.2, r), clamp(.9 * ob * f), .25, i === 1 ? COOL : WARM);
        }
      }
    }

    /* rings: out on speaking, in on listening */
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i], p = (t - r.t0) / r.dur; if (p >= 1) { rings.splice(i, 1); continue; }
      const e = r.dir > 0 ? 1 - Math.pow(1 - p, 2.4) : 1 - Math.pow(p, 1.8);
      const rr = R0 * (r.dir > 0 ? .62 + .84 * e : .64 + .82 * e), al = .2 * r.amp * Math.pow(Math.sin(Math.PI * p), 1.3);
      ctx.lineWidth = 16 * u; ctx.strokeStyle = `rgba(${COOL},${(al * .2).toFixed(3)})`; ctx.beginPath(); ctx.arc(C, C, rr, 0, TAU); ctx.stroke();
      ctx.lineWidth = 5 * u; ctx.strokeStyle = `rgba(${COOL},${(al * .22).toFixed(3)})`; ctx.beginPath(); ctx.arc(C, C, rr, 0, TAU); ctx.stroke();
    }
  }

  let dpr = 1;
  function fit() { dpr = Math.min(root.devicePixelRatio || 1, 2); const r = lg.getBoundingClientRect(), w = Math.max(2, Math.round(r.width * dpr)); if (lg.width !== w) { lg.width = w; lg.height = w; drawLogo(nowT); } }
  let blinkAt = 2.5, blinkT = -1;
  function drawLogo(t) {
    const a = g('logoA'); lx.setTransform(1, 0, 0, 1, 0, 0); lx.clearRect(0, 0, lg.width, lg.height);
    if (a < .004) return;
    if (blinkT < 0 && t > blinkAt && mode === 'off') blinkT = t;
    let b = 0; if (blinkT >= 0) { const p = (t - blinkT) / .2; if (p >= 1) { blinkT = -1; blinkAt = t + 3.2 + Math.random() * 3.8; } else b = Math.pow(Math.sin(Math.PI * p), 2); }
    const W = lg.width, s = (W * .56 / 358) * g('logoS') * (1 + .012 * Math.sin(t * 1.2));
    lx.save(); lx.globalAlpha = clamp(a);
    lx.translate(W / 2, W / 2); lx.scale(s, s * clamp(g('logoY'), .02, 1.2) * (1 - .9 * b)); lx.translate(-456, -478);
    lx.shadowColor = 'rgba(255,255,255,.32)'; lx.shadowBlur = 30 * dpr / Math.max(s, .1) * .5;
    lx.fillStyle = '#f4f4f5'; for (const p of EYE) lx.fill(p);
    lx.restore();
    const sl = g('slash');
    if (sl > .01) {                                 // muted: a slash cut through the eye, with a clear gap on both sides
      const k = clamp(sl), x0 = W / 2 + W * .245, y0 = W / 2 - W * .17, x1 = x0 + (W / 2 - W * .245 - x0) * k, y1 = y0 + (W / 2 + W * .17 - y0) * k;
      lx.lineCap = 'round'; lx.beginPath(); lx.moveTo(x0, y0); lx.lineTo(x1, y1);
      lx.globalCompositeOperation = 'destination-out'; lx.globalAlpha = 1; lx.lineWidth = W * .07; lx.stroke();
      lx.globalCompositeOperation = 'source-over'; lx.globalAlpha = clamp(a * 1.4); lx.strokeStyle = '#f4f4f5'; lx.lineWidth = W * .02; lx.stroke();
    }
  }

  /* ─── frame ─── */
  let last = 0, nextIdle = 3, autoAcc = 0, visible = true, running = true;
  const d = { lvl: 0, low: 0, mid: 0, high: 0, cent: .4, onset: 0, bins: new Float32Array(NB) };
  function frame(ts) {
    rafId = 0;
    if (destroyed || !running) return;
    const t = ts / 1000, dt = clamp(last ? t - last : .016, .001, .05); last = t; nowT = t;
    U.update(dt, t); A.update(dt, t);
    autoAcc += dt; if (auto && autoAcc > .033) { autoAcc = 0; autoStep(t); }
    if (!visible) { rafId = requestAnimationFrame(frame); return; }      // scrolled away: keep listening (events still fire), skip the drawing
    stepSprings(dt);
    for (const s of lay) { s.x += (30 * (s.t - s.v) - 10 * s.x) * dt; s.v += s.x * dt; }

    /* blend the two channels by how much each one matters in this state */
    const wu = clamp(g('wU'), 0, 1.2), wa = clamp(g('wA'), 0, 1.2), react = clamp(g('react'), 0, 1.2) * (RM ? .6 : 1);
    d.lvl = clamp((wu * U.lvl + wa * A.lvl) * react); d.low = clamp((wu * U.low + wa * A.low) * react); d.mid = clamp((wu * U.mid + wa * A.mid) * react); d.high = clamp((wu * U.high + wa * A.high) * react);
    const wl = wu * U.lvl + wa * A.lvl; d.cent = wl > .05 ? (wu * U.cent * U.lvl + wa * A.cent * A.lvl) / wl : d.cent;
    const ons = Math.max(wu * U.onset, wa * A.onset) * react; d.onset = ons;
    for (let k = 0; k < NB; k++) d.bins[k] = clamp((wu * U.bins[k] + wa * A.bins[k]) * react);
    let amb = .02 + .02 * Math.sin(t * .9);
    if (mode === 'thinking') amb = .05 + .04 * Math.sin(t * 2.6);
    if (mode === 'idle' && t > nextIdle) { flash = Math.max(flash, .3); amb = .2; nextIdle = t + 3.2 + Math.random() * 3.5; }
    const v = Math.max(d.lvl, amb);
    lvl += (v - lvl) * (1 - Math.exp(-dt * (v > lvl ? 28 : 7)));
    acc += dt; while (acc >= 1 / 60) { acc -= 1 / 60; hh = (hh + 1) & 255; H[hh] = lvl; }

    /* onsets: a ring, a flash and a small push on the layers' rotation */
    ringCool -= dt;
    if (ons > .8 && prevOns <= .8) {
      flash = 1; spinV += .9 * (g('swirl') >= 0 ? 1 : -1) * (mode === 'speaking' || mode === 'listening' ? 1 : .3);
      if (!RM && (mode === 'speaking' || mode === 'listening') && ringCool <= 0 && rings.length < 4) { rings.push({ t0: t, dur: mode === 'speaking' ? 1.5 : 1.25, dir: mode === 'speaking' ? 1 : -1, amp: .6 + .6 * lvl }); ringCool = .22; }
    }
    prevOns = ons;
    if (flinch > .5 && rings.length < 4 && ringCool <= 0) { rings.push({ t0: t, dur: .9, dir: -1, amp: 1 }); ringCool = .5; }
    flash *= Math.exp(-dt * 5); flinch *= Math.exp(-dt * 4.5); spinV *= Math.exp(-dt * 3); shk *= Math.exp(-dt * 3.2);
    const sw = g('swirl') * (RM ? .25 : 1);
    for (let i = 0; i < NL; i++) ph[i] += dt * (sw * (1 + .3 * i) * (.75 + .5 * lvl) + spinV * (1 + .25 * i));
    for (let i = 0; i < 3; i++) oph[i] += dt * [2.3, -1.7, 3.0][i] * g('orbit') * (RM ? .3 : 1) * (1 + .5 * lvl + .8 * thinkLag);
    memAng += dt * (.35 + .5 * d.lvl) + spinV * dt * .6;
    if (charInst && charInst.feed && (mode === 'listening' || mode === 'speaking')) { try { charInst.feed(d.lvl); } catch (e) {} }
    drawScene(t, d, lvl); drawLogo(t);
    rafId = RM && t > settleUntil ? 0 : requestAnimationFrame(frame);
  }

  /* init */
  for (const k in sp) sp[k].v = sp[k].t = DEF[k];
  wake(); applyMode(o.mode, 'manual'); for (const k in sp) { sp[k].v = sp[k].t; sp[k].x = 0; } lay.forEach(s => { s.v = s.t; });
  let ro = null; if (root.ResizeObserver) { ro = new ResizeObserver(fit); ro.observe(lg); } fit();
  rafId = requestAnimationFrame(frame);
  api.resize = fit;
  let io = null; if (root.IntersectionObserver) { io = new IntersectionObserver(es => { visible = es[es.length - 1].isIntersecting; if (visible && !destroyed) { drawLogo(nowT); } }); io.observe(host); }
  api.freeze = () => { running = false; cancelAnimationFrame(rafId); return api; };
  api.resume = () => { if (!running && !destroyed) { running = true; last = 0; wake(); if (!rafId) rafId = requestAnimationFrame(frame); } return api; };
  api.snapshot = () => ({ mode, lvl, d: { lvl: d.lvl, low: d.low, mid: d.mid, high: d.high, cent: d.cent }, user: { lvl: U.lvl, active: U.active, onset: U.onset }, ai: { lvl: A.lvl, active: A.active, onset: A.onset } });
  api.destroy = () => { destroyed = true; cancelAnimationFrame(rafId); if (ro) ro.disconnect(); if (io) io.disconnect(); try { orb.remove(); lg.remove(); } catch (e) {} if (actx) { try { actx.close(); } catch (e) {} } };
  return api;
}

/* ══════════ the view's state machine (pure: tested in voice-orb.test.cjs) ══════════
   pipeline state (voice-live.js) + whether the student is talking right now → orb mode, title, hint, main button */
const VIEW = {
  boot:      { orb: 'off',       title: 'کاسپیر',          hint: 'در حال آماده‌سازی میکروفون…',                 icon: 'mic',  btn: 'صحبت',        act: 'none' },
  ready:     { orb: 'idle',      title: 'آماده‌ام',         hint: 'هر وقت خواستی حرف بزن',                      icon: 'mic',  btn: 'صحبت',        act: 'talk' },
  hearing:   { orb: 'listening', title: 'می‌شنوم',          hint: '',                                           icon: 'stop', btn: 'تمام',        act: 'finish' },
  thinking:  { orb: 'thinking',  title: 'دارم فکر می‌کنم',  hint: '',                                           icon: 'stop', btn: 'لغو',         act: 'cancel' },
  speaking:  { orb: 'speaking',  title: 'در حال صحبت',      hint: 'برای قطع کردن، حرف بزن',                    icon: 'stop', btn: 'قطع',         act: 'interrupt' },
  muted:     { orb: 'muted',     title: 'بی‌صدا',           hint: 'میکروفون خاموش است؛ برای ادامه دکمه را بزن', icon: 'mic',  btn: 'روشن',        act: 'unmute' },
  error:     { orb: 'error',     title: 'خطا',              hint: '',                                           icon: 'mic',  btn: 'تلاش دوباره', act: 'retry' }
};
function view(state, hearing) {
  const k = state === 'listening' ? (hearing ? 'hearing' : 'ready') : state;
  return Object.assign({ key: VIEW[k] ? k : 'ready' }, VIEW[k] || VIEW.ready);
}
/* the Caspier eye on its own small canvas (header mark) */
function mark(cv, color, bg) {
  const c = cv.getContext && cv.getContext('2d'); if (!c) return;
  const W = cv.width, s = W / 482;
  c.clearRect(0, 0, W, cv.height); c.save(); c.scale(s, s); c.translate(-215, -243);
  c.fillStyle = color || '#f3f3f4'; c.beginPath();
  if (c.roundRect) c.roundRect(215, 243, 482, 467, 92); else c.rect(215, 243, 482, 467);
  c.fill(); c.fillStyle = bg || '#0a0a0c'; for (const p of EYE) c.fill(p); c.restore();
}

const ORB_TO_CHAR = Object.freeze({ off: 'sleep', idle: 'idle', listening: 'listening', thinking: 'thinking', speaking: 'speaking', muted: 'idle', error: 'error' });
root.CaspierOrb = Object.freeze({ mount, Meter, MODES, ORB_TO_CHAR, view, VIEW, mark });
})(typeof window !== 'undefined' ? window : this);
