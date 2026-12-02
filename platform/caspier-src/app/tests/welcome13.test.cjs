// v13 Welcome stage: pure geometry/physics of the objects that rise out of the mark's crown + guards that the scene never takes over onboarding.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'modules', 'welcome13.js'), 'utf8');
const TEMPLATE = fs.readFileSync(path.join(__dirname, '..', 'index.template.html'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'v13.css'), 'utf8');
const MARK = fs.readFileSync(path.join(__dirname, '..', 'modules', 'caspier-mark.js'), 'utf8');

function boot() {
  const doc = { readyState: 'complete', hidden: false, body: null, documentElement: { getAttribute: () => null }, getElementById: () => null, addEventListener() {} };
  const CaspierMark = {}, win = { CaspierMark, document: doc };
  vm.runInNewContext(SRC, Object.assign(win, { window: win, cancelAnimationFrame() {}, requestAnimationFrame() { return 1; } }));
  return CaspierMark.welcome13;
}
const H = boot();
const G = { ox: 200, oy: 130, scale: .4, S: 260, Sx: 360, cx: 180, cy: 130 };
const SC = (sc, o) => Object.assign({}, G, { scale: sc }, o);
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

test('W1 the launch point is just above the slit of the eye, mapped through the engine\'s own transform', () => {
  const c = H.crownOf(G);
  assert.ok(near(c.x, 200 + (456 - 456) * .4) && near(c.y, 130 + (470 - 476.5) * .4));
  // the engine centres the tile's bbox on (ox,oy): the constants must match caspier-mark.js (LOGO.x/y/w/h, the slit line)
  assert.match(MARK, /x: 215, y: 243, w: 482, h: 467/);
  assert.equal(H.LOGO.cx, 215 + 482 / 2); assert.equal(H.LOGO.cy, 243 + 467 / 2);
  assert.match(MARK, /slit: \{ y: 492, a: \{ x: 277, y: 492 \}, b: \{ x: 635, y: 492 \} \}/);
  assert.deepEqual([H.LOGO.a.x, H.LOGO.a.y, H.LOGO.b.x, H.LOGO.b.y], [277, 492, 635, 492]);
});

test('W2 the launch clip: the launch point is OUTSIDE (above the slit line), the lower lens is INSIDE, at every scale', () => {
  for (const sc of [.2, .4, .9]) {
    const g = SC(sc), c = H.crownOf(g), lower = { x: g.ox, y: g.oy + (560 - 476.5) * sc };
    assert.ok(H.sideOf(g, c.x, c.y) > 0, 'launch point above the slit ' + sc);
    assert.ok(H.sideOf(g, lower.x, lower.y) < 0, 'the lower lens is below the slit ' + sc);
    const a = { x: g.ox + (277 - 456) * sc, y: g.oy + (492 - 476.5) * sc };
    assert.ok(near(H.sideOf(g, a.x, a.y), 0, 1e-6));
    const P = H.clipPolygon(g, 400, 300);
    assert.equal(P.length, 4); P.forEach(p => assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y)));
    // the polygon is the half-plane beyond the cut: its far corners are on the outside, and it is huge compared to the stage
    assert.ok(H.sideOf(g, P[2].x, P[2].y) > 0 && H.sideOf(g, P[3].x, P[3].y) > 0);
    assert.ok(Math.hypot(P[0].x - P[1].x, P[0].y - P[1].y) > 1600);
  }
});

test('W3 orbit slots: an ellipse about the head — depth z = sin(angle), ring 1 wider than ring 0, spin only rotates', () => {
  const front = H.slotOf(1, Math.PI / 2, 0, G), back = H.slotOf(1, -Math.PI / 2, 0, G);
  assert.ok(near(front.z, 1) && near(back.z, -1));
  assert.ok(front.y > back.y, 'nearer slots sit lower on screen');
  const wide = ring => Math.max(...[...Array(72)].map((_, i) => H.slotOf(ring, i / 72 * 6.2832, 0, G).x)) - Math.min(...[...Array(72)].map((_, i) => H.slotOf(ring, i / 72 * 6.2832, 0, G).x));
  assert.ok(wide(1) > wide(0) * 1.25);
  for (const ring of [0, 1]) for (let i = 0; i < 72; i++) {
    const s = H.slotOf(ring, i / 72 * 6.2832, 0, G);
    assert.ok(s.z >= -1.0001 && s.z <= 1.0001);
    assert.ok(s.x > 0 && s.x < 2 * G.cx + 60 && s.y > -10 && s.y < 2 * G.cy + 60, `inside the stage ${ring}:${i}`);
  }
  const s1 = H.slotOf(0, 1, 2, G), s2 = H.slotOf(0, 3, 0, G); assert.ok(near(s1.x, s2.x) && near(s1.y, s2.y) && near(s1.z, s2.z));   // spin adds to the angle
  const wideStage = H.slotOf(1, 0, 0, { S: 200, Sx: 300, cx: 150, cy: 100 }), narrow = H.slotOf(1, 0, 0, { S: 200, Sx: 200, cx: 150, cy: 100 });
  assert.ok(wideStage.x - 150 > narrow.x - 150, 'a wider stage gives a wider orbit');
});

test('W4 ballistic flight: semi-implicit Euler follows y = y0 + v·t + g·t²/2; apex = v²/2g; symmetric rise & fall', () => {
  const p = { x: 0, y: 0, vx: 30, vy: -400 }, g = 900, dt = .001;
  let apex = 0, tApex = 0;
  for (let i = 1; i <= 800; i++) { H.stepBallistic(p, dt, g); if (-p.y > apex) { apex = -p.y; tApex = i * dt; } }
  assert.ok(Math.abs(apex - 400 * 400 / (2 * g)) < 1.5, apex);
  assert.ok(Math.abs(tApex - 400 / g) < .005, tApex);
  assert.ok(near(p.x, 30 * .8, 1e-6));
  assert.ok(Math.abs(p.y - (-400 * .8 + .5 * g * .64)) < 1.5, p.y);
});

test('W5 the orbit catch is an under-damped spring: one visible overshoot, then settles; stable at big frame steps', () => {
  const K = 44, C = 7.2, zeta = C / (2 * Math.sqrt(K));
  assert.ok(zeta > .4 && zeta < .7, zeta);
  const p = { x: 0, y: 0, vx: 0, vy: 0 }; let max = 0;
  for (let i = 0; i < 240; i++) { H.stepSpring(p, 100, 0, 1 / 60, K, C); max = Math.max(max, p.x); }
  assert.ok(max > 102 && max < 118, 'overshoot ' + max);      // ≈ 100·e^(-πζ/√(1-ζ²)) ≈ 12 %
  assert.ok(Math.abs(p.x - 100) < .5 && Math.abs(p.vx) < .5, 'settled');
  const q = { x: 0, y: 0, vx: 500, vy: -500 };
  for (let i = 0; i < 200; i++) H.stepSpring(q, 50, 20, .05, K, C);           // worst frame the loop allows (dt cap .05)
  assert.ok(Number.isFinite(q.x) && Math.abs(q.x - 50) < .5 && Math.abs(q.y - 20) < .5);
});

test('W6 depth look: nearer = bigger and brighter, clamped', () => {
  let prev = null;
  for (const z of [-3, -1, -.5, 0, .5, 1, 3]) { const d = H.depthLook(z); if (prev) { assert.ok(d.scale >= prev.scale && d.alpha >= prev.alpha); } prev = d; }
  assert.ok(near(H.depthLook(-1).scale, .8) && near(H.depthLook(1).scale, 1.1) && near(H.depthLook(-9).alpha, H.depthLook(-1).alpha));
});

test('W7 the cast: eight learning tools, each drawn, two rings, evenly spread so none overlap at rest', () => {
  const C = H.CAST;
  assert.equal(C.length, 8);
  assert.deepEqual([...new Set(C.map(c => c.kind))].sort(), ['book', 'bulb', 'cap', 'card', 'flask', 'pencil', 'square', 'star']);
  for (const k of C.map(c => c.kind)) assert.match(SRC, new RegExp('\\n    ' + k + ': function \\(d, s\\)'), 'art for ' + k);
  for (const ring of [0, 1]) {
    const a = C.filter(c => c.ring === ring).map(c => ((c.a0 % 6.2832) + 6.2832) % 6.2832).sort((x, y) => x - y);
    assert.equal(a.length, 4);
    for (let i = 0; i < a.length; i++) assert.ok(((a[(i + 1) % a.length] - a[i]) + 6.2832) % 6.2832 > .9, 'ring ' + ring + ' gap');
  }
  assert.ok(C.every(c => c.size > .12 && c.size < .24));
  assert.ok(C.filter(c => c.ring === 1).every(c => c.size >= .135) && Math.max(...C.map(c => c.size)) === C[0].size);   // the book (launch #1) is the biggest
  assert.match(SRC, /'۲۰'/);                                   // the score card shows the Persian 20
});

test('W8 source guard: DOM/SVG API only, no innerHTML/eval, no new window global, no storage, never calls the app\'s handlers directly', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\s*\(|new Function/);
  assert.doesNotMatch(code, /\b(?:window|root)\s*\.\s*\w+\s*=[^=]/);
  assert.doesNotMatch(code, /localStorage|sessionStorage|setItem|demoStore|USER_NAME|onboardingStep/);
  assert.doesNotMatch(code, /\bfinishOnboarding\s*\(\s*\)\s*;|\bonboardingNext\s*\(\s*\)\s*;/);       // it only inspects data-on-click text and re-clicks the real button
  assert.match(code, /data-perf/); assert.match(code, /motion-still/); assert.match(code, /prefers-reduced-motion/);
  assert.match(code, /CaspierMark\.welcome13/);
  assert.match(code, /addEventListener\('click',[\s\S]*?\}, true\)/);                                // the farewell interception is a capture-phase listener on the overlay
  assert.match(code, /pass = true; try \{ b\.click\(\); \} finally \{ pass = false; \}/);          // …and re-dispatches exactly once
  assert.match(code, /new MutationObserver/); assert.doesNotMatch(code, /setInterval/);              // no polling
});

test('W9 template: stage markup lives inside #onboarding BEFORE the untouched card; the script comes after island13.js', () => {
  const ov = TEMPLATE.slice(TEMPLATE.indexOf('id="onboarding"'), TEMPLATE.indexOf('PRIMARY NAV'));
  for (const id of ['onbStage', 'onbBack', 'onbMark', 'onbFront', 'onbLaunch', 'onbFlash', 'onboardingCard']) assert.match(ov, new RegExp('id="' + id + '"'), id);
  assert.ok(ov.indexOf('id="onbStage"') < ov.indexOf('id="onboardingCard"'));
  assert.match(ov, /id="onbStage"[^>]*aria-hidden="true"/);                                        // decorative: hidden from assistive tech
  assert.doesNotMatch(ov, /class="cs-host"/);                                                       // the global auto-mounter must not grab it (welcome13 mounts it only while open)
  const i13 = TEMPLATE.indexOf('data-inlined-from="island13.js"'), iw = TEMPLATE.indexOf('data-inlined-from="welcome13.js"');
  assert.ok(i13 > 0 && iw > i13);
  assert.match(TEMPLATE, /ONBOARDING_STEPS|id="onboardingCard"/);
});

test('W10 CSS §15: every rule is scoped to html[data-ui="13"]; calm fallbacks for lite / motion-still / reduced-motion / reduced-transparency; no fill-mode `both`', () => {
  const at = CSS.indexOf('15. WELCOME'), end = CSS.indexOf('16. PRIMARY BUTTON');
  assert.ok(at > 0 && end > at);
  const block = CSS.slice(CSS.indexOf('*/', at) + 2, CSS.lastIndexOf('/*', end)).replace(/\/\*[\s\S]*?\*\//g, '');
  const sels = [...block.matchAll(/(^|\})\s*([^{}@]+)\{/g)].map(m => m[2].trim()).filter(s => /onb|onboarding/.test(s));
  assert.ok(sels.length > 25);
  const top = str => { const out = []; let d = 0, cur = ''; for (const ch of str) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && !d) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
  for (const s of sels) for (const part of top(s)) if (/onb|onboarding/.test(part)) assert.match(part.trim(), /^(html\[data-perf="lite"\]\[data-ui="13"\]|html\[data-ui="13"\])/, part);
  assert.match(block, /html\[data-perf="lite"\]\[data-ui="13"\] body \.onboarding-overlay/);
  assert.match(block, /html\[data-ui="13"\] body\.motion-still/);
  assert.doesNotMatch(block, /body\.motion-still\[data-ui/);                                       // data-ui is on <html>, this form never matches (V1)
  assert.match(block, /@media \(prefers-reduced-motion: reduce\)/); assert.match(block, /@media \(prefers-reduced-transparency: reduce\)/);
  assert.deepEqual([...block.matchAll(/animation:[^;}]*\bboth\b/g)].map(m => m[0]), []);
  assert.match(block, /backwards/);
  assert.match(block, /@media \(orientation:landscape\) and \(max-height:520px\)/);
});

test('W11 §16 primary button: v12 pins the background with !important, so the v13 gradient must too (and keeps disabled untouched)', () => {
  assert.match(TEMPLATE, /html body \.btn-primary\{ background:var\(--accent\) !important/);
  const m = CSS.match(/html\[data-ui="13"\] body \.btn-primary:not\(:disabled\)\{\s*background:linear-gradient[^;]*!important;/);
  assert.ok(m, 'light/base gradient');
  assert.match(CSS, /html\[data-ui="13"\]\[data-theme="dark"\] body \.btn-primary:not\(:disabled\)\{\s*background:linear-gradient\(145deg, color-mix\(in srgb, var\(--accent\) 60%, #1C2A8F\)[^;]*!important;/);
});
