// Speech clean-up (no «خش» crackle): every TTS clip — streamed sentences, the Telegram WAV and the old /api/ai/tts WAV —
// goes through vfCleanPcm. Run: node tools/build-worker.mjs && node --test tests/voice-audio.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { vfCleanPcm, vfWav, vfTts } from '../worker/worker.mjs';

const RATE = 24000;
function tone(ms, amp = 9000, hz = 220, dc = 0) {                 /* a "sentence" that ends hard on a non-zero sample */
  const n = Math.round(RATE * ms / 1000), b = new Uint8Array(n * 2), dv = new DataView(b.buffer);
  for (let i = 0; i < n; i++) dv.setInt16(i * 2, Math.round(dc + amp * Math.sin(2 * Math.PI * hz * i / RATE + 1.1)), true);
  return b;
}
function noise(ms, amp = 250) { const n = Math.round(RATE * ms / 1000), b = new Uint8Array(n * 2), dv = new DataView(b.buffer); let x = 7; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; dv.setInt16(i * 2, Math.round(((x / 0x7fffffff) * 2 - 1) * amp), true); } return b; }
const cat = (...a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let k = 0; for (const x of a) { o.set(x, k); k += x.length; } return o; };
const samples = (u8) => { const dv = new DataView(u8.buffer, u8.byteOffset, u8.length & ~1); return Array.from({ length: u8.length >> 1 }, (_, i) => dv.getInt16(i * 2, true)); };
function wavOf(pcm, rate = RATE) { const h = new DataView(new ArrayBuffer(44)); const w = (o, s) => { for (let i = 0; i < 4; i++) h.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); h.setUint32(4, 36 + pcm.length, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, pcm.length, true);
  return cat(new Uint8Array(h.buffer), pcm); }
/* the largest sample-to-sample jump: a click/crackle shows up as a jump far above what the waveform itself does */
const maxJump = (s) => s.reduce((m, v, i) => (i ? Math.max(m, Math.abs(v - s[i - 1])) : m), 0);

test('VA1 header: a WAV/RIFF header is stripped, never played as samples', () => {
  const pcm = tone(200), a = vfCleanPcm(pcm, RATE), b = vfCleanPcm(wavOf(pcm), RATE);
  assert.deepEqual(Array.from(b), Array.from(a));
  assert.notEqual(String.fromCharCode(...b.subarray(0, 4)), 'RIFF');
});

test('VA2 odd length: a trailing half sample is dropped (no misaligned Int16), output stays even', () => {
  const pcm = cat(tone(150), new Uint8Array([0x7f])), out = vfCleanPcm(pcm, RATE);
  assert.equal(out.length % 2, 0);
  assert.deepEqual(Array.from(out), Array.from(vfCleanPcm(tone(150), RATE)));
  const w = vfWav([pcm, tone(100)], RATE, 50);                                  /* vfWav keeps later chunks aligned too */
  assert.equal(w.length % 2, 0); assert.equal(new DataView(w.buffer).getUint32(40, true), w.length - 44);
});

test('VA3 fades: every clip starts and ends on zero, DC offset removed, tail noise trimmed', () => {
  const raw = cat(tone(300, 9000, 220, 600), noise(250));                       /* DC offset + a noise tail after the last word */
  const out = samples(vfCleanPcm(raw, RATE));
  assert.equal(out[0], 0); assert.equal(out[out.length - 1], 0);
  assert.ok(out.length < (raw.length >> 1) - RATE * 0.2, 'noise tail trimmed');
  const mean = out.reduce((a, v) => a + v, 0) / out.length; assert.ok(Math.abs(mean) < 200, 'dc ' + mean);
  const fo = Math.round(RATE * 0.02); assert.ok(Math.max(...out.slice(-5).map(Math.abs)) < 200, 'fade-out reaches zero');
  assert.ok(out.length > fo * 4);
});

test('VA4 joins: back-to-back sentences (gapless and in the Telegram WAV) have no discontinuity spike', () => {
  const a = tone(411, 9000, 220), b = tone(300, 9000, 330);
  const natural = Math.max(maxJump(samples(a)), maxJump(samples(b)));
  const rawJoin = samples(cat(a, b)), cleanJoin = samples(cat(vfCleanPcm(a, RATE), vfCleanPcm(b, RATE)));
  assert.ok(maxJump(rawJoin) > natural * 1.5, 'the raw join really clicks (control)');
  assert.ok(maxJump(cleanJoin) <= natural * 1.05, 'clean join jump ' + maxJump(cleanJoin) + ' vs ' + natural);
  const w = vfWav([vfCleanPcm(a, RATE), vfCleanPcm(b, RATE)], RATE, 140);
  const ws = samples(w.subarray(44)); assert.ok(maxJump(ws) <= natural * 1.05); assert.equal(ws[ws.length - 1], 0);
});

test('VA5 vfTts cleans fresh and cached clips; running twice is stable', async () => {
  const raw = cat(tone(250, 8000, 200, 400), noise(200));
  const b64 = Buffer.from(raw).toString('base64');
  const call = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: b64 } }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const a = await vfTts({ call, env: { GEMINI_API_KEY: 'k'.repeat(20) }, text: 'سلام کاسپیر ' + Math.random() });
  assert.equal(a.ok, true); const s = samples(a.pcm); assert.equal(s[0], 0); assert.equal(s[s.length - 1], 0);
  const twice = vfCleanPcm(a.pcm, RATE); assert.ok(Math.abs(twice.length - a.pcm.length) <= RATE * 0.02 * 2);
});
