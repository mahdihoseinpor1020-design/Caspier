// v13 Obsidian Island: the wavy focus ring geometry + guards that the ring layer never takes over island.js.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'modules', 'island13.js'), 'utf8');
const TEMPLATE = fs.readFileSync(path.join(__dirname, '..', 'index.template.html'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'v13.css'), 'utf8');

function boot() {
  const doc = { readyState: 'complete', hidden: false, body: null, documentElement: { getAttribute: () => null }, getElementById: () => null, addEventListener() {} };
  const CaspierMark = {};
  const win = { CaspierMark, document: doc };
  vm.runInNewContext(SRC, Object.assign(win, { window: win, cancelAnimationFrame() {}, requestAnimationFrame() { return 1; } }));
  return CaspierMark.island13;
}
const H = boot();
const pts = d => d.match(/[ML]-?[\d.]+ -?[\d.]+/g).map(s => s.slice(1).split(' ').map(Number));
const dist = ([x, y]) => Math.hypot(x - 42, y - 42);

test('I1 the arc starts at 12 o\'clock (42, 6) whatever the amplitude/phase (ends are tapered flat)', () => {
  for (const amp of [0, 1.7, 3]) for (const ph of [0, 1.3, 5]) {
    const p = pts(H.wavePath(.6, amp, ph))[0];
    assert.ok(Math.abs(p[0] - 42) < .01 && Math.abs(p[1] - 6) < .01, `${amp}/${ph}`);
  }
});

test('I2 a full ring closes on itself and every point stays inside the 84×84 viewBox (stroke included)', () => {
  for (const amp of [0, 1.7, 2.0, 3]) for (const ph of [0, 2, 4.4]) {
    const P = pts(H.wavePath(1, amp, ph));
    assert.ok(Math.abs(P[0][0] - P[P.length - 1][0]) < .02 && Math.abs(P[0][1] - P[P.length - 1][1]) < .02);
    for (const [x, y] of P) assert.ok(x >= 3 && x <= 81 && y >= 3 && y <= 81, `${x},${y}`);
  }
});

test('I3 amplitude 0 is a perfect circle of radius 36 (the paused / finished look)', () => {
  for (const f of [.1, .5, 1]) for (const q of pts(H.wavePath(f, 0, 2))) assert.ok(Math.abs(dist(q) - 36) < .02);
});

test('I4 orientation matches island.js: remaining time runs counter-clockwise from 12 o\'clock', () => {
  const end25 = pts(H.wavePath(.25, 0, 0)).pop(), end50 = pts(H.wavePath(.5, 0, 0)).pop();
  assert.ok(Math.abs(end25[0] - 6) < .02 && Math.abs(end25[1] - 42) < .02);      // quarter → 9 o'clock
  assert.ok(Math.abs(end50[0] - 42) < .02 && Math.abs(end50[1] - 78) < .02);     // half    → 6 o'clock
});

test('I5 empty / clamped input: no path below 0.2 %, NaN → empty, >1 behaves like 1, point count grows with the fraction', () => {
  assert.equal(H.wavePath(0, 2, 0), ''); assert.equal(H.wavePath(.001, 2, 0), ''); assert.equal(H.wavePath(NaN, 2, 0), ''); assert.equal(H.wavePath(-4, 2, 0), '');
  assert.equal(H.wavePath(7, 2, 1), H.wavePath(1, 2, 1));
  let prev = 0;
  for (const f of [.01, .05, .2, .5, .8, 1]) { const n = pts(H.wavePath(f, 2, 0)).length; assert.ok(n >= prev, f); prev = n; }
});

test('I6 the wave is a function of the global angle: radius = 36 + amp·sin(10·angle + phase) away from the tapered ends', () => {
  for (const f of [.4, 1]) {
    const amp = 1.7, ph = .9, P = pts(H.wavePath(f, amp, ph)), n = P.length - 1;
    let checked = 0;
    for (let i = 0; i <= n; i++) {
      const t = i / n; if (t < 1 / 14 || t > 13 / 14) continue;
      const a = -Math.PI / 2 - t * f * Math.PI * 2;
      assert.ok(Math.abs((dist(P[i]) - 36) - amp * Math.sin(10 * a + ph)) < .03, `${f}@${i}`); checked++;
    }
    assert.ok(checked > 20);
  }
});

test('I7 amplitude follows the time left: full from 30 %, fading to flat, urgent livelier, paused calm', () => {
  const a = (f, u, p) => H.ampFor(f, u, p);
  assert.equal(a(1, false, false), a(.3, false, false));
  assert.ok(a(.15, false, false) < a(.3, false, false) && a(.15, false, false) > 0);
  assert.equal(a(0, false, false), 0);
  assert.ok(a(.8, true, false) > a(.8, false, false));
  assert.ok(a(.8, false, true) < a(.8, false, false));
  let prev = -1; for (let f = 0; f <= 1.0001; f += .05) { const v = a(f, false, false); assert.ok(v >= prev - 1e-12); prev = v; }
});

test('I8 source guard: DOM API only, no innerHTML/eval, no new window global, honours lite / motion-still / reduced-motion', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\s*\(|new Function/);
  assert.doesNotMatch(code, /\b(?:window|root)\s*\.\s*\w+\s*=[^=]/);
  assert.match(code, /data-perf/); assert.match(code, /motion-still/); assert.match(code, /prefers-reduced-motion/);
  assert.match(code, /CaspierIsland/);                 // reads the real timer; never owns it
  assert.doesNotMatch(code, /startTimer|\.cancel\(|setItem|localStorage/);   // never starts/stops a timer or persists anything
});

test('I9 registered after island.js in the template, and CSS keeps the original dial as the fallback', () => {
  const iIsland = TEMPLATE.indexOf('data-inlined-from="island.js"'), i13 = TEMPLATE.indexOf('data-inlined-from="island13.js"');
  assert.ok(iIsland > 0 && i13 > iIsland);
  assert.match(CSS, /\.isl-dial\.has-wave \.isl-dial-fg\{opacity:0/);          // the circle is hidden ONLY while the wave exists
  assert.doesNotMatch(CSS, /\.isl-dial-fg\{[^}]*display:none/);
});

test('I10 no `animation … both` on island states (fill-mode both froze the final keyframe over the state rules)', () => {
  const at = CSS.indexOf('12. OBSIDIAN ISLAND');
  assert.ok(at > 0, 'section 12 header not found');
  const block = CSS.slice(at);
  assert.match(block, /k13-isl-pop/);               // the guard really covers the island block
  const bad = [...block.matchAll(/animation:[^;}]*k13-isl-[a-z]+[^;}]*\bboth\b/g)].map(m => m[0]);
  assert.deepEqual(bad, []);
});

test('I11 shimmer keyframe always keeps the clipped gradient behind the whole text (background-position stays within 0–100 %)', () => {
  const m = CSS.match(/@keyframes k13-shimmer\{to\{background-position:(-?\d+)%/);
  assert.ok(m, 'keyframe missing');
  assert.ok(+m[1] >= 0 && +m[1] <= 100);
  const start = CSS.match(/linear-gradient\(100deg[^;]*?\) (-?\d+)% 0\/(\d+)% 100% no-repeat/);
  assert.ok(start && +start[1] >= 0 && +start[1] <= 100 && +start[2] > 100);
});
