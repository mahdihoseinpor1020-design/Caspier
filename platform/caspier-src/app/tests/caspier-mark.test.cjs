'use strict';
// The Caspier mark engine: exact logo geometry, the 15 moods, the beats, the public API, and a headless run of the real drawing code
// (a recording canvas stands in for the browser) over every mood × beat × quality — nothing may throw, everything must draw.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '../modules/caspier-mark.js'), 'utf8');

function fakeCanvas(log) {
  const ctx = new Proxy({ canvas: null }, {
    get(t, k) { if (k in t) return t[k]; if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop() {} }); if (k === 'createPattern') return () => ({}); if (k === 'createImageData') return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
      if (k === 'getImageData') return (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }); return (...a) => { log.push(String(k)); }; },
    set(t, k, v) { t[k] = v; return true; } });
  const c = { width: 0, height: 0, getContext: () => ctx, setAttribute() {}, toDataURL: () => 'data:image/png;base64,AAAA', style: {} };
  ctx.canvas = c; return c;
}
function boot(opts = {}) {
  const log = [], created = [];
  const doc = { hidden: false, documentElement: { getAttribute: (k) => (k === 'data-perf' ? opts.perf || null : k === 'data-theme' ? opts.theme || null : null) },
    createElement: (tag) => { const el = tag === 'canvas' ? fakeCanvas(log) : { textContent: '', setAttribute() {}, appendChild() {}, replaceChildren() {}, style: {} }; created.push(tag); return el; }, addEventListener() {} };
  const win = { document: doc, devicePixelRatio: 2, addEventListener() {}, matchMedia: () => ({ matches: false }) };
  class P2D { constructor(d) { this.d = d; } }
  const ctx = vm.createContext(Object.assign(win, { window: win, document: doc, performance: { now: () => 1000 }, Path2D: P2D, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, IntersectionObserver: undefined, ResizeObserver: undefined, Math, Date, Object, Array, Number, String, JSON, console }));
  vm.runInContext(SRC, ctx);
  return { M: win.CaspierMark, log, win };
}
const host = (w = 120, h = 120, attrs = {}) => { const root = { replaceChildren() {}, appendChild() {} }; return { attachShadow: () => root, getBoundingClientRect: () => ({ width: w, height: h, left: 0, top: 0 }), isConnected: true, getAttribute: (k) => attrs[k] || null, __csShadow: undefined }; };

test('K1 the logo is EXACTLY the supplied vector: tile, upper lens, lower lens, slit', () => {
  const { M } = boot();
  assert.deepEqual([M.LOGO.x, M.LOGO.y, M.LOGO.w, M.LOGO.h, M.LOGO.r], [215, 243, 482, 467, 92]);
  assert.equal(M.LOGO.upper, 'M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z');
  assert.equal(M.LOGO.lower, 'M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z');
  assert.deepEqual([M.LOGO.cx, M.LOGO.cy], [215 + 482 / 2, 243 + 467 / 2]);
  assert.deepEqual(JSON.parse(JSON.stringify(M.LOGO.slit)), { y: 492, a: { x: 277, y: 492 }, b: { x: 635, y: 492 } });
});
test('K2 fifteen moods, each with a colour and only known spring targets', () => {
  const { M } = boot(); const names = Object.keys(M.MOODS);
  assert.deepEqual(names.sort(), ['confused', 'curious', 'error', 'happy', 'idle', 'listening', 'love', 'sad', 'searching', 'skeptical', 'sleep', 'speaking', 'success', 'surprised', 'thinking'].sort());
  const known = /\b(sx|sy|oy|tilt|br|uS|lS|gap|slitY|pH|pW|cx0|pR|eW|eH|tiltU|tiltL|rot|lid|lidT|arch|eyeA|xeye|heart|check|dots|qm|glow|bx|lagY|gx|gy|fx|fy)\b/;
  for (const n of names) { const m = M.MOODS[n]; assert.equal(m.c.length, 3, n); assert.ok(m.c[0] >= 0 && m.c[0] < 360 && m.c[1] >= 0 && m.c[1] <= 1 && m.c[2] > 0 && m.c[2] <= 1, n); for (const k of Object.keys(m.t)) assert.match(k, known, n + '.' + k); assert.ok(typeof m.n === 'string' && m.n.length, n + ' has a Persian name'); }
});
test('K3 public API: the beats the app uses exist; options merge without mutating the table; no old names exist', () => {
  const { M } = boot();
  for (const k of ['create', 'mount', 'beat', 'BEATS', 'setState', 'pulse', 'nudge', 'setQuality', 'quality', 'fps', 'live', 'total', 'ready', 'toDataURL', 'paintLogo', 'LOGO', 'MOODS']) assert.ok(k in M, k);
  assert.deepEqual(Object.keys(M.BEATS).sort(), ['hero', 'listen', 'mark', 'orb', 'solve', 'speak', 'still', 'think', 'work']);
  const b = M.beat('orb', { reduced: true }); assert.equal(b.beatName, 'orb'); assert.equal(b.reduced, true); assert.ok(!('reduced' in M.BEATS.orb));
  assert.equal(M.beat('nope').beatName, 'think', 'unknown beat falls back to a loader');
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');          // comments may talk about sinks; the code may not use them
  const OLD = ['ma' + 'ze', 'ko' + 'och', 'ca' + 'sper', 'ka' + 'spir', 'sp' + 'rout', 'mark' + '-assets'];            // assembled from fragments: the guard must not spell the old names out
  assert.ok(!new RegExp(OLD.join('|'), 'i').test(code) && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(code), 'no old identifiers, no injection sinks');
});
test('K4 every mood × every beat × both qualities draws without throwing, and really paints', () => {
  for (const q of ['high', 'low']) for (const dark of [false, true]) {
    const { M, log } = boot({ theme: dark ? 'dark' : 'light' }); M.setQuality(q);
    for (const beat of Object.keys(M.BEATS)) for (const stage of [false, true]) {
      const h = host(beat === 'orb' || beat === 'hero' ? 260 : 64, beat === 'orb' || beat === 'hero' ? 260 : 64, stage ? { 'data-stage': '1' } : {});
      const inst = M.mount(h, beat); assert.ok(inst, beat); assert.equal(inst.beat, beat);
      for (const mood of Object.keys(M.MOODS)) {
        inst.setState(mood); assert.equal(inst.state, mood);
        for (let i = 0; i < 40; i++) { inst.t += .033; inst.update(.033, inst.t); inst.draw(inst.t); }
      }
      inst.pulse(1); inst.nudge(1); inst.resize(); inst.destroy(); assert.equal(inst.dead, true); assert.equal(M.total() >= 0, true);
    }
    assert.ok(log.includes('drawImage') && log.includes('fill') && log.includes('clearRect'), 'it painted (' + q + ')');
  }
});
test('K5 the app\'s own state words map to moods; unknown words change nothing', () => {
  const { M } = boot(); const inst = M.mount(host(260, 260, { 'data-stage': '1' }), 'orb');
  for (const [word, mood] of [['listen', 'listening'], ['think', 'thinking'], ['speak', 'speaking'], ['work', 'searching'], ['solve', 'success'], ['idle', 'idle'], ['error', 'error'], ['sleep', 'sleep'], ['happy', 'happy'], ['love', 'love']]) { inst.setState(word); assert.equal(inst.state, mood, word); }
  inst.setState('love'); inst.setState('does-not-exist'); assert.equal(inst.state, 'love');
  assert.equal(M.setState('think'), 1, 'the global setter reaches the orb'); assert.equal(inst.state, 'thinking');
});
test('K6 «solve» celebrates then returns to calm by itself; «hero» wakes up; «still» never animates', () => {
  const { M } = boot(); const solve = M.mount(host(64, 64), 'solve'), hero = M.mount(host(260, 260, { 'data-stage': '1' }), 'hero'), still = M.mount(host(64, 64), 'still');
  assert.equal(solve.state, 'success'); assert.equal(hero.state, 'sleep'); assert.equal(still.staticMode, true);
  for (let i = 0; i < 90; i++) { solve.t += .033; solve.update(.033, solve.t); hero.t += .033; hero.update(.033, hero.t); }
  assert.equal(solve.state, 'idle', 'success returns to idle'); assert.equal(hero.state, 'idle', 'the hero wakes up');
});
test('K7 quality ladder and geometry: static stops everything; lite devices get the cheap look; the engine reports stage geometry in logo units', () => {
  let { M } = boot({ perf: 'lite' }); assert.equal(M.quality(), 'low');
  ({ M } = boot()); assert.equal(M.quality(), 'high'); assert.equal(M.setQuality('static'), 'static'); assert.equal(M.quality(), 'static');
  const inst = M.mount(host(300, 400, { 'data-stage': '1' }), 'orb'); assert.equal(M.live(), 0, 'nothing is scheduled while static');
  M.setQuality('high'); const g = M.mount(host(300, 400, { 'data-stage': '1' }), 'hero');
  assert.equal(g.ox, 150); assert.equal(g.oy, 200); assert.ok(g.scale > 0 && Math.abs(g.scale - (300 / 600 * 1.06 * 300 / 482)) < 1e-9, 'scale = stage px per logo px: ' + g.scale);
  assert.ok(M.toDataURL(64, null, .02).startsWith('data:image/png'));
  assert.ok(inst);
});
