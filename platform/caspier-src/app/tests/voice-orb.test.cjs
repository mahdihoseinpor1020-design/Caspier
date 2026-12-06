'use strict';
// voice-orb.js (CaspierOrb) + the live voice view: the state machine, the audio meter's voice-activity hysteresis, the orb's
// mode springs / events / reduced motion, and how voice-live.js wires the real pipeline into it. Run: node --test app/tests/voice-orb.test.cjs
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const orbSrc = fs.readFileSync(path.join(__dirname, '../modules/voice-orb.js'), 'utf8');
const live = fs.readFileSync(path.join(__dirname, '../modules/voice-live.js'), 'utf8');
const premium = fs.readFileSync(path.join(__dirname, '../modules/premium.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../voice.css'), 'utf8');
const tpl = fs.readFileSync(path.join(__dirname, '../index.template.html'), 'utf8');

function ctx2d() {
  const noop = () => {};
  return new Proxy({}, { get: (t, k) => (k === 'createRadialGradient' ? () => ({ addColorStop: noop }) : k in t ? t[k] : noop), set: (t, k, v) => ((t[k] = v), true) });
}
function load({ reduced = false } = {}) {
  const frames = [];
  const mk = (tag) => {
    const attrs = {};
    return { tag, style: {}, width: 0, height: 0, children: [], setAttribute: (k, v) => (attrs[k] = String(v)), getAttribute: (k) => attrs[k], attrs,
      getContext: () => ctx2d(), getBoundingClientRect: () => ({ width: 300, height: 300 }), append(...n) { this.children.push(...n); }, remove() {} };
  };
  const win = {
    document: { createElement: mk }, devicePixelRatio: 2, performance: { now: () => 0 },
    matchMedia: () => ({ matches: reduced }), requestAnimationFrame: (f) => (frames.push(f), frames.length), cancelAnimationFrame() {},
  };
  const sb = { window: win, Math, Object, Float32Array, Uint8Array, Date, Array, Number, String, document: win.document, requestAnimationFrame: win.requestAnimationFrame, cancelAnimationFrame: win.cancelAnimationFrame };
  vm.runInNewContext(orbSrc, sb);
  return { O: win.CaspierOrb, win, frames, mk };
}
function run(frames, from, to, step = 16.7) {             // drive the animation loop with fake timestamps (ms)
  let t = from;
  while (t <= to && frames.length) { const f = frames.shift(); f(t); t += step; }
  return t;
}

test('VO1 state machine: every pipeline state → orb mode, title, button icon/label and ONE action', () => {
  const { O } = load();
  const pick = (s, h) => { const v = O.view(s, h); return [v.key, v.orb, v.icon, v.btn, v.act]; };
  assert.deepEqual(pick('boot'), ['boot', 'off', 'mic', 'صحبت', 'none']);
  assert.deepEqual(pick('listening', false), ['ready', 'idle', 'mic', 'صحبت', 'talk']);
  assert.deepEqual(pick('listening', true), ['hearing', 'listening', 'stop', 'تمام', 'finish']);
  assert.deepEqual(pick('thinking'), ['thinking', 'thinking', 'stop', 'لغو', 'cancel']);
  assert.deepEqual(pick('speaking'), ['speaking', 'speaking', 'stop', 'قطع', 'interrupt']);
  assert.deepEqual(pick('muted'), ['muted', 'muted', 'mic', 'روشن', 'unmute']);
  assert.deepEqual(pick('error'), ['error', 'error', 'mic', 'تلاش دوباره', 'retry']);
  assert.equal(O.view('weird').key, 'ready', 'unknown → the safe default');
  for (const k of Object.keys(O.VIEW)) assert.ok(O.MODES.includes(O.VIEW[k].orb), k);
  // every action the view can ask for is handled by the big button in voice-live.js
  for (const a of new Set(Object.values(O.VIEW).map((v) => v.act).filter((a) => a !== 'none'))) assert.match(live, new RegExp("act === '" + a + "'"), a);
});

test('VO2 meter: voice activity needs ~70 ms of voice to start and ~380 ms of quiet to stop (no flicker between words)', () => {
  const { O } = load();
  const m = new O.Meter();
  let t = 0;
  const feed = (lvl, ms) => { for (let i = 0; i < ms / 10; i++) { t += 0.01; m.feedLevel(lvl, 0.01, t); } };
  feed(0, 200); assert.equal(m.active, false);
  feed(0.9, 40); assert.equal(m.active, false, 'a click is not speech');
  feed(0.9, 200); assert.equal(m.active, true);
  feed(0, 250); assert.equal(m.active, true, 'a short pause between words keeps it');
  feed(0, 600); assert.equal(m.active, false);
  assert.ok(m.lvl >= 0 && m.lvl <= 1 && m.bins.every((b) => b >= 0 && b <= 1));
});

test('VO3 orb: modes emit once, unknown modes ignored, flinch/thinking/attach APIs, destroy stops the loop', () => {
  const { O, frames, mk } = load();
  const host = mk('div');
  const orb = O.mount(host, { mode: 'off' });
  assert.equal(host.children.length, 2, 'orb + eye canvases');
  const seen = [];
  orb.on('mode', (m) => seen.push(m));
  let t = run(frames, 0, 200);
  orb.setMode('listening'); orb.setMode('listening'); orb.setMode('nope');
  orb.setMode('thinking'); orb.thinking(9); t = run(frames, t, t + 300);
  orb.setMode('speaking'); orb.setLevel('ai', 0.8); t = run(frames, t, t + 300);
  orb.flinch(); orb.setMode('listening'); t = run(frames, t, t + 300);
  assert.deepEqual(seen, ['listening', 'thinking', 'speaking', 'listening']);
  assert.equal(orb.mode, 'listening');
  assert.equal(host.attrs['aria-label'], 'کاسپیر گوش می‌دهد');
  const snap = orb.snapshot();
  assert.ok(snap.ai.lvl > 0, 'the reply level reached the meter');
  assert.equal(typeof orb.attachAnalyser, 'function'); assert.equal(typeof orb.attachStream, 'function'); assert.equal(typeof orb.attachElement, 'function');
  orb.destroy();
  const n = frames.length; run(frames, t, t + 100); assert.ok(frames.length <= n, 'no new frames after destroy');
});

test('VO4 reduced motion: the loop draws only a short settle after each change, then holds still; a change wakes it', () => {
  const { O, frames, mk } = load({ reduced: true });
  const orb = O.mount(mk('div'), { mode: 'idle' });
  run(frames, 0, 5000);
  assert.equal(frames.length, 0, 'still after the settle');
  orb.setMode('speaking');
  assert.equal(frames.length, 1, 'woken by the change');
  run(frames, 5000, 9000);
  assert.equal(frames.length, 0);
});

test('VO5 live view wiring: real mic + real reply analysers feed the orb, latency drives «thinking», barge-in flinches', () => {
  assert.match(live, /s\.orb\.attachAnalyser\(s\.anIn, 'user'\); s\.orb\.attachAnalyser\(s\.anOut, 'ai'\)/);
  assert.match(live, /S\.orb\.thinking\(w\)/);
  assert.match(live, /stopPlay\(\); haptic\('light'\); if \(S\.orb\) S\.orb\.flinch\(\)/);
  assert.match(live, /ORB\(\)\.mount\(S\.ui\.stage/);
  assert.match(live, /s\.orb\.destroy\(\)/);
  assert.ok(!/drawOrb|requestAnimationFrame/.test(live), 'the old orb loop is gone');
  assert.match(premium, /V\.orb\.attachStream\(stream, 'user'\)/);
  assert.match(premium, /V\.orb\.attachElement\(a, 'ai'\)/);
  assert.match(tpl, /data-inlined-from="voice-orb\.js"[\s\S]{0,80}data-inlined-from="vad\.js"[\s\S]{0,80}data-inlined-from="voice-live\.js"/);
});

test('VO6 brand, safety and motion rules: only «کاسپیر», no third-party names/origins, no innerHTML; CSS animates opacity/transform only, no sideways scroll', () => {
  const code = orbSrc.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/kaspir|claude|anthropic|gemini|google|openai|gpt/i.test(orbSrc + live));
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|new Function/.test(code));
  assert.ok(!/https?:\/\//.test(code));
  const trans = [...css.matchAll(/transition:([^;}]+)/g)].map((m) => m[1].replace(/\([^)]*\)/g, ''));
  for (const t of trans) for (const part of t.split(',')) {
    const prop = part.trim().split(/\s+/)[0];
    assert.ok(['opacity', 'transform', 'none', 'color', 'background-color', 'border-color'].includes(prop), 'transition on ' + prop);
  }
  assert.ok(!/@keyframes/.test(css));
  assert.match(css, /\.cvl\{[^}]*overflow-x:hidden/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /safe-area-inset-bottom/);
});
