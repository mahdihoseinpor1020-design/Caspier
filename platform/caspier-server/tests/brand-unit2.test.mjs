// Only «کاسپیر» / "Caspier" may reach users: no model vendor (Gemini, Google, ChatGPT, OpenAI …) and no old brand (کاسپی، کاسپر)
// in any user-facing string of the bot, the platform server or the app.
import test from 'node:test'; import assert from 'node:assert/strict';
import { scan, jsStrings, FORBIDDEN } from '../tools/brand-scan.mjs';

test('no forbidden name in any user-facing string', () => {
  const hits = scan();
  assert.deepEqual(hits, [], hits.map((h) => h.file + ':' + h.line + ' ' + h.text).join('\n'));
});
test('the scanner finds what it must and skips what is technical', () => {
  for (const w of ['Gemini', 'جمنای', 'Google', 'گوگل', 'ChatGPT', 'OpenAI', 'کاسپی', 'کاسپر']) assert.ok(FORBIDDEN.test('این ' + w + ' است'), w);
  assert.ok(!FORBIDDEN.test('سلام، من کاسپیر هستم'));
  const s = jsStrings("const a = 'پاسخ از گوگل'; // gemini in a comment\nconst re = /گوگل/g; const u = \"https://generativelanguage.googleapis.com/v1\"; const t = `سلام ${x} Gemini`;");
  const texts = s.map((x) => x.text);
  assert.ok(texts.includes('پاسخ از گوگل')); assert.ok(texts.some((t) => /Gemini/.test(t)));
  assert.ok(!texts.some((t) => t === 'گوگل'), 'regex literals are not strings'); assert.ok(!texts.some((t) => /in a comment/.test(t)));
  assert.equal(jsStrings("'\\u06af\\u0648\\u06af\\u0644'")[0].text, 'گوگل', 'unicode escapes are decoded');
});
