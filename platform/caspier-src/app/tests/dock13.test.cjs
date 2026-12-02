// v13 Capsule Dock: placement maths + guards that the launcher never renames or re-wires the app's own tools.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'modules', 'dock13.js'), 'utf8');
const REFINED = fs.readFileSync(path.join(__dirname, '..', 'modules', 'refined.js'), 'utf8');
const TEMPLATE = fs.readFileSync(path.join(__dirname, '..', 'index.template.html'), 'utf8');

function boot() {
  const doc = { readyState: 'complete', body: {}, documentElement: { clientWidth: 390, clientHeight: 844, setAttribute() {}, removeAttribute() {} }, querySelectorAll: () => [], addEventListener() {} };
  const CaspierMark = {};
  const win = { CaspierMark, document: doc, addEventListener() {} };
  vm.runInNewContext(SRC, Object.assign(win, { window: win, setTimeout, clearTimeout, setInterval, clearInterval }));
  return CaspierMark.dock13;
}
const J = v => JSON.parse(JSON.stringify(v));   // the helpers live in another vm realm

test('D1 bottom launcher (left in RTL) → popover hugs its edge and sits above it', () => {
  const { placement } = boot();
  const a = { left: 10, top: 776, right: 66, bottom: 832 };
  const p = J(placement(a, 336, 391, 390, 844, 'bottom'));
  assert.equal(p.left, 12);                       // clamped to the safe gutter
  assert.equal(p.bottom, 844 - 776 + 10);         // 10px above the launcher
});

test('D2 popover is always fully inside the viewport (sweep of launcher positions and sizes)', () => {
  const { placement } = boot();
  for (const [vw, vh] of [[320, 640], [390, 844], [768, 1024], [1440, 900], [844, 390]]) {
    for (const mode of ['bottom', 'rail']) {
      for (let x = 0; x <= vw - 56; x += Math.max(1, Math.floor(vw / 9))) {
        for (let y = 60; y <= vh - 56; y += Math.max(1, Math.floor(vh / 9))) {
          const w = Math.min(336, vw - 24), h = Math.min(420, vh - 24);
          const a = { left: x, top: y, right: x + 56, bottom: y + 56 };
          const p = J(placement(a, w, h, vw, vh, mode));
          assert.ok(p.left >= 12 && p.left + w <= vw - 12 + 1e-9, `x ${vw}x${vh} ${mode} ${x},${y}`);
          assert.ok(p.bottom >= 12 && vh - p.bottom - h >= 12 - 1e-9, `y ${vw}x${vh} ${mode} ${x},${y}`);
        }
      }
    }
  }
});

test('D3 rail mode opens toward the page: left of a right-hand rail, right of a left-hand rail', () => {
  const { placement } = boot();
  // the launcher sits INSIDE the rail (11px in) — the popover must clear the rail's own edge
  const right = J(placement({ left: 1189, top: 585, right: 1415, bottom: 633 }, 336, 391, 1440, 900, 'rail', { left: 1176, right: 1428 }));
  assert.ok(right.left + 336 <= 1176 - 10 + 1e-9, 'popover must end before the rail');
  const left = J(placement({ left: 24, top: 585, right: 80, bottom: 633 }, 336, 391, 1440, 900, 'rail', { left: 12, right: 92 }));
  assert.ok(left.left >= 92 + 10 - 1e-9, 'popover must start after the rail');
});

test('D4 transform-origin points back at the launcher centre (the "grows out of the button" illusion)', () => {
  const { placement } = boot();
  const a = { left: 10, top: 776, right: 66, bottom: 832 }, h = 391;
  const p = J(placement(a, 336, h, 390, 844, 'bottom'));
  const top = 844 - p.bottom - h;
  assert.ok(Math.abs(p.left + p.ox - 38) <= 1);
  assert.ok(Math.abs(top + p.oy - 804) <= 1);
});

test('D5 mmss pads and uses Persian digits', () => {
  const { mmss } = boot();
  assert.equal(mmss(0), '۰۰:۰۰'); assert.equal(mmss(61000), '۰۱:۰۱'); assert.equal(mmss(25 * 60000), '۲۵:۰۰');
});

test('D6 tool names are exactly the ones the app already uses (nothing renamed)', () => {
  const titles = /var titles=\{([^}]*)\}/.exec(REFINED)[1];
  const app = {}; titles.replace(/(\w+):'([^']*)'/g, (_, k, v) => { app[k] = v; });
  const mine = {}; SRC.replace(/k: '(\w+)',\s*t: '([^']*)'/g, (_, k, v) => { mine[k] = v; });
  assert.deepEqual(Object.keys(mine).sort(), Object.keys(app).sort());
  for (const k of Object.keys(app)) assert.equal(mine[k], app[k], k);
  assert.match(SRC, /'تایمر تمرکز'/);              // the label the Island timer already carries
});

test('D7 the launcher reuses [data-open-deck] and adds no second handler for decks', () => {
  assert.match(SRC, /setAttribute\('data-open-deck', t\.k\)/);
  assert.doesNotMatch(SRC, /CaspierDeck\.open/);
});

test('D8 template: the five tabs are unchanged and the launchers ship hidden until the module wires them', () => {
  const navs = TEMPLATE.match(/<nav class="mainnav (?:bottomnav|sidenav)"[\s\S]*?<\/nav>/g);
  assert.equal(navs.length, 2);
  for (const n of navs) assert.deepEqual([...n.matchAll(/data-on-click="goto\('(\w+)'\)"/g)].map(m => m[1]), ['home', 'practice', 'coach', 'progress', 'profile']);
  const plus = TEMPLATE.match(/<button[^>]*data-dock-plus[^>]*>/g);
  assert.equal(plus.length, 2);
  for (const b of plus) { assert.match(b, /\bhidden\b/); assert.match(b, /aria-controls="dockPop"/); assert.match(b, /aria-expanded="false"/); }
});

test('D9 source guard: DOM API only, no innerHTML/eval, no new window global', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\s*\(|new Function/);
  assert.doesNotMatch(code, /\b(?:window|root)\s*\.\s*\w+\s*=[^=]/);   // a bare `window.X =` would be a new global (CaspierMark.dock13 hangs off an existing one)
});

test('D10 §17 dock polish: pop/glint use individual transform props (compose with glass.js inline transforms), backwards fill, soft-edged glint, calm fallbacks', () => {
  const CSS17 = require('fs').readFileSync(require('path').join(__dirname, '..', 'v13.css'), 'utf8');
  const at = CSS17.indexOf('17. DOCK POLISH'); assert.ok(at > 0);
  const b = CSS17.slice(CSS17.indexOf('*/', at) + 2).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(b, /@keyframes k13-tab-pop\{from\{scale:[^;}]+;\s*rotate:[^;}]+;\}\}/);          // scale/rotate, never `transform` (glass.js writes transform inline on the icon)
  assert.doesNotMatch(b.match(/@keyframes k13-tab-pop\{[^]*?\}\}/)[0], /transform/);
  assert.deepEqual([...b.matchAll(/animation:[^;}]*\bboth\b/g)].map(m => m[0]), []);
  assert.match(b, /k13-tab-pop \.85s var\(--k-spring\) backwards/); assert.match(b, /k13-tab-glint \.8s var\(--k-ease-out\) \.22s backwards/);
  assert.match(b, /mask-image:radial-gradient\(ellipse closest-side/);                          // no hard crescent while the lens is still settling
  assert.match(b, /\.nav-item\.active:active\) \.lg-ind\{scale:1\.1 1\.2;/);                    // the lens swells under a pressed chosen tab
  assert.match(b, /html\[data-perf="lite"\]\[data-ui="13"\] body :is\(\.bottomnav, \.sidenav\) \.nav-item\.active::after\{display:none;\}/);
  assert.match(b, /body\.motion-still :is\(\.bottomnav, \.sidenav\) \.nav-item\.active svg\{animation:none !important;\}/);
  assert.match(b, /@media \(prefers-reduced-motion: reduce\)/);
});
