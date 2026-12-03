'use strict';
// voice-live.js (online build): the entry points and the gate. The audio loop itself is proven in a real browser
// (tests/browser/voice-live.browser.mjs) and the turn logic in vad.test.cjs.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname, '../modules/voice-live.js'), 'utf8');
const vad = fs.readFileSync(path.join(__dirname, '../modules/vad.js'), 'utf8');
const tpl = fs.readFileSync(path.join(__dirname, '../index.template.html'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, '../modules/app-main.js'), 'utf8');
function sandbox(acc, withVad = true) {
  const toasts = [], added = [];
  const document = { addEventListener() {}, createElement: () => { throw new Error('no view may be built'); }, body: { appendChild: (n) => added.push(n) }, documentElement: { classList: { add() {}, remove() {} } } };
  const win = { document, showToast: (t) => toasts.push(t), navigator: {}, Math, Object };
  if (acc) win.CaspierAccount = acc;
  const ctx = { window: win, Math, Object, JSON, String, Array, Date, Promise, setTimeout, clearTimeout, Float32Array, Uint8Array, DataView, ArrayBuffer };
  if (withVad) vm.runInNewContext(vad, ctx);
  vm.runInNewContext(src, ctx);
  return { win, toasts, added };
}
test('VLX1 inert without the VAD module; defined (but refusing) without an account', () => {
  assert.equal(sandbox(null, false).win.CaspierVoiceLive, undefined);
  const { win, toasts } = sandbox(null);
  assert.equal(win.CaspierVoiceLive.open(), false); assert.match(toasts[0], /دسترسی/); assert.equal(win.CaspierVoiceLive.state, 'closed');
});
test('VLX2 only approved members get the view; voice switched off on the server → a calm toast, no view', () => {
  const pending = sandbox({ phase: 'user', status: 'pending', request() {} });
  assert.equal(pending.win.CaspierVoiceLive.open(), false); assert.match(pending.toasts[0], /دسترسی/);
  const off = sandbox({ phase: 'user', status: 'approved', request() {} });
  off.win.CaspierPremium = { data: { ai: { voice: false } } };
  assert.equal(off.win.CaspierVoiceLive.open(), false); assert.match(off.toasts[0], /فعال نیست/);
});
test('VLX3 entries: chat composer → voiceLive(), home mic → voiceAsk() which prefers live mode; one-shot stays the fallback', () => {
  assert.match(tpl, /coachTextInput[\s\S]{0,400}data-on-click="voiceLive\(\)"/);
  assert.match(tpl, /data-inlined-from="vad\.js"[\s\S]{0,80}data-inlined-from="voice-live\.js"/);
  assert.match(main, /function voiceAsk\(noLive\)\{\s*if\(!noLive && window\.CaspierVoiceLive/);
  assert.match(main, /function voiceLive\(\)/);
});
test('VLX4 no brand leaks, no third-party origins, no innerHTML, getUserMedia with echo cancellation + noise suppression', () => {
  assert.ok(!/gemini|google|openai|gpt/i.test(src + vad));
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.match(src, /echoCancellation: true, noiseSuppression: true/);
  for (const m of src.matchAll(/https?:\/\/[^'"\s)]+/g)) assert.equal(m[0], 'https://web.telegram.org');
});
