'use strict';
// The app side of the approval gate: when a signed-in session stops being approved, the app asks the server for the gate (one reload, rate-limited).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../modules/account.js'), 'utf8');
test('G1 backToGate: reloads at most once per 5 minutes, and never throws when storage is blocked', () => {
  const m = src.match(/function backToGate\(\) \{[\s\S]*?\n  \}/); assert.ok(m, 'backToGate exists');
  assert.match(m[0], /300000/); assert.match(m[0], /sessionStorage/); assert.match(m[0], /catch \(e\) \{ return; \}/); assert.match(m[0], /location\.reload\(\)/);
});
test('G2 the hook is wired to every way a session can stop being approved', () => {
  assert.match(src, /S\.me\.status !== 'approved'\) backToGate\(\)/, 'waiting / rejected / suspended status after sign-in');
  assert.match(src, /if \(was\) backToGate\(\)/, 'a session that existed and is now gone');
  assert.match(src, /function sessionLost\(\) \{[^}]*backToGate\(\)/, '401 from any call');
});
test('G3 a guest who was never signed in is not reloaded (no loop on the gate-off legacy mode)', () => {
  assert.match(src, /var was = S\.phase === 'user';/);
});
test('G4 the shipped client files contain no API key of any kind', () => {
  const dir = path.join(__dirname, '../modules');
  for (const f of fs.readdirSync(dir)) { if (!f.endsWith('.js')) continue; const t = fs.readFileSync(path.join(dir, f), 'utf8'); assert.ok(!/sk-[A-Za-z0-9_-]{16,}/.test(t), f + ' has something that looks like an API key'); }
  assert.match(fs.readFileSync(path.join(dir, 'ai-config.js'), 'utf8'), /key: '',/);
});
