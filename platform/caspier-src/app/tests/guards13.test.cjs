/* Regression guards found by real-browser testing. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const MOD = path.join(__dirname, '..', 'modules');
const strip = c => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');

test('G1 no module builds markup with tags html-guard removes (a <form> string silently vanished and broke every KDialog)', () => {
  const guard = fs.readFileSync(path.join(MOD, 'html-guard.js'), 'utf8');
  const allowed = new Set(guard.match(/var HTML = '([^']+)'/)[1].split(' '));
  assert.ok(!allowed.has('form') && allowed.size > 40, 'sanity: whitelist parsed');
  const bad = [];
  for (const f of fs.readdirSync(MOD).filter(f => f.endsWith('.js') && f !== 'html-guard.js')) {
    const code = strip(fs.readFileSync(path.join(MOD, f), 'utf8'));
    for (const m of code.matchAll(/(innerHTML|insertAdjacentHTML)[^;]{0,400}?<(form|dialog|template|iframe|object|embed|script|style|link|meta)[\s>]/g)) bad.push(f + ': ' + m[2]);
  }
  assert.deepEqual(bad, []);
});
