// v13 views layer (practice · coach · progress · profile) — CSS-only guards: scoping, no injected text, tints, fallbacks.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'v13.css'), 'utf8');
const TEMPLATE = fs.readFileSync(path.join(__dirname, '..', 'index.template.html'), 'utf8');
const at = CSS.indexOf('13. VIEWS');
const V = CSS.slice(at);

test('V1 data-ui lives on <html>: no selector in v13.css may require it on <body> (such rules never match)', () => {
  assert.match(TEMPLATE, /<html[^>]*\sdata-ui="13"/);
  const bad = [...CSS.matchAll(/(?:^|[\s,{}])body[^{,\s]*\[data-ui="13"\]/gm)].map(m => m[0].trim());
  assert.deepEqual(bad, []);
});

test('V2 section 13 exists and adds no visible text (pseudo-element content is always empty)', () => {
  assert.ok(at > 0);
  const texts = [...V.matchAll(/content:\s*(["'])(.*?)\1/g)].map(m => m[2]).filter(t => t !== '');
  assert.deepEqual(texts, []);
});

test('V3 every view has a tint in light and dark, and the hidden desktop-only coach title is never force-shown', () => {
  for (const v of ['practice', 'coach', 'progress', 'profile']) assert.match(V, new RegExp('body\\[data-view="' + v + '"\\]\\s*\\{--k-vt:'));
  for (const v of ['practice', 'progress', 'profile']) assert.match(V, new RegExp('\\[data-theme="dark"\\] body\\[data-view="' + v + '"\\]\\s*\\{--k-vt:'));
  assert.doesNotMatch(V, /coach-side-title\s*\{[^}]*display\s*:/);
});

test('V4 fallbacks: lite → solid cards + no mesh; motion-still / reduced-motion → no entrance, no mesh drift; reduced-transparency → solid', () => {
  assert.match(V, /html\[data-perf="lite"\]\[data-ui="13"\] body :is\([^)]*\.mode-card[^)]*\)\{\s*background:var\(--surface\) !important/);
  assert.match(V, /html\[data-perf="lite"\]\[data-ui="13"\] \.view\.active:not\(\[data-view="home"\]\)::before\{display:none/);
  assert.match(V, /html\[data-ui="13"\] body\.motion-still \.view\.lg-enter/);
  assert.match(V, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(V, /@media \(prefers-reduced-transparency: reduce\)/);
});

test('V5 entrance uses fill-mode backwards (never both) and re-uses glass.js\' .lg-enter trigger', () => {
  assert.match(V, /\.view\.lg-enter/);
  const bad = [...V.matchAll(/animation:[^;}]*k13-rise[^;}]*\bboth\b/g)];
  assert.equal(bad.length, 0);
});

test('V6 the app\'s own tools/handlers are untouched: no module of v13 touches the five views\' markup', () => {
  const tpl = TEMPLATE.match(/<section class="view" data-view="(practice|coach|progress|profile)"/g);
  assert.equal(tpl.length, 4);
  for (const f of ['dock13.js', 'island13.js', 'motion13.js']) {
    const code = fs.readFileSync(path.join(__dirname, '..', 'modules', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, /mode-card|ph-card|atlas-|coach-chips/);
  }
});
