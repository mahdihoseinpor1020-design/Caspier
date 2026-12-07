// Live voice mode, server side, with a FAKE upstream (no database, no network). Run: node --test tests/voice-live.test.mjs
// What must hold: the live request adds the spoken-style line and the last turns as context without touching anything else in the
// request; client history is sanitized (roles, count, length, control chars); speech is on by default with a Persian-capable default
// model, can be switched off, and its PCM comes back as a WAV; nothing user-facing names the model or provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { geminiVoice, geminiTts, voiceHistory, ttsModel, VOICE_LIVE_STYLE, VOICE_MAX_B64, VOICE_MAX_B64_WAV, brandSafe } from '../worker/worker.mjs';

function fakeUpstream(reply) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers }); return Response.json(reply()); };
  f.calls = calls; return f;
}
const ENV = { GEMINI_API_KEY: 'k-test', GEMINI_EGRESS_OFF: '1' };
const voiceReply = () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ transcript: 'سلام', answer: 'سلام! چطور کمکت کنم؟' }) }] } }] });

test('VL1 live turn: style line appended to the system prompt, history before the audio, generationConfig untouched', async () => {
  const f = fakeUpstream(voiceReply);
  const history = voiceHistory([{ role: 'user', text: 'اول' }, { role: 'model', text: 'دوم' }]);
  const out = await geminiVoice({ env: ENV, fetchImpl: f, system: 'SYS', mime: 'audio/webm;codecs=opus', b64: 'AAAA', history, live: true });
  assert.equal(out.ok, true); assert.equal(out.transcript, 'سلام');
  const b = f.calls[0].body;
  assert.deepEqual(b.systemInstruction.parts.map((p) => p.text.slice(0, 3)), ['SYS', VOICE_LIVE_STYLE.slice(0, 3)]);
  assert.deepEqual(b.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.equal(b.contents[2].parts[0].inlineData.mimeType, 'audio/webm');
  assert.deepEqual(Object.keys(b.generationConfig).sort(), ['maxOutputTokens', 'responseMimeType', 'temperature', 'thinkingConfig']);
  assert.deepEqual(b.generationConfig.thinkingConfig, { thinkingBudget: 0 }, 'no thinking tokens eating the spoken answer');
});

test('VL2 one-shot (not live): the request is exactly as before', async () => {
  const f = fakeUpstream(voiceReply);
  await geminiVoice({ env: ENV, fetchImpl: f, system: 'SYS', mime: 'audio/ogg', b64: 'AAAA' });
  const b = f.calls[0].body; assert.equal(b.contents.length, 1); assert.equal(b.systemInstruction.parts.length, 1);
});

test('VL3 history sanitizer: only user/model, last 8, ≤400 chars, control chars removed, empties dropped, junk → []', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'model' : 'user', text: 'پیام ' + i }));
  assert.equal(voiceHistory(many).length, 8); assert.equal(voiceHistory(many)[0].parts[0].text, 'پیام 4');
  const h = voiceHistory([{ role: 'system', text: 'x' }, { role: 'user', text: 'a\u0000b\u001fc' }, { role: 'model', text: '   ' }, { role: 'user', text: 'y'.repeat(1000) }, null, 5, { role: 'user', text: 7 }]);
  assert.deepEqual(h.map((m) => m.role), ['user', 'user']); assert.equal(h[0].parts[0].text, 'a b c'); assert.equal(h[1].parts[0].text.length, 400);
  for (const junk of [null, 'x', {}, 5]) assert.deepEqual(voiceHistory(junk), []);
});

test('VL4 speech model: default on, custom, off', () => {
  assert.equal(ttsModel({}), 'gemini-2.5-flash-preview-tts');
  assert.equal(ttsModel({ AI_TTS_MODEL: ' my-tts ' }), 'my-tts');
  for (const off of ['off', 'OFF', 'none', '0', 'false']) assert.equal(ttsModel({ AI_TTS_MODEL: off }), '');
});

test('VL5 speech: default model + voice, PCM → WAV (rate from the mime), errors mapped', async () => {
  const pcm = Buffer.alloc(3200).toString('base64');
  const f = fakeUpstream(() => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=16000', data: pcm } }] } }] }));
  const out = await geminiTts({ env: ENV, fetchImpl: f, text: 'سلام' });
  assert.equal(out.ok, true);
  const wav = Buffer.from(out.wav, 'base64');
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF'); assert.equal(wav.readUInt32LE(24), 16000); assert.equal(wav.readUInt32LE(40), wav.length - 44); assert.ok(wav.length - 44 <= 3200 && (wav.length - 44) % 2 === 0);   /* silent tail trimmed (vfCleanPcm) */
  assert.match(f.calls[0].url, /\/models\/gemini-2\.5-flash-preview-tts:generateContent$/);
  assert.ok(f.calls[0].body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName);
  const empty = await geminiTts({ env: ENV, fetchImpl: fakeUpstream(() => ({ candidates: [] })), text: 'x' }); assert.deepEqual(empty, { ok: false, error: 'empty' });
  const q = async () => new Response(JSON.stringify({ error: { code: 429 } }), { status: 429 });
  assert.deepEqual(await geminiTts({ env: ENV, fetchImpl: q, text: 'x' }), { ok: false, error: 'quota' });
});

test('VL6 brand: the live style line names no model/provider; caps are sane (WAV 60 s of 16 kHz PCM fits)', () => {
  assert.equal(brandSafe(VOICE_LIVE_STYLE), VOICE_LIVE_STYLE);
  assert.ok(!/gemini|google|گوگل|جمینی/i.test(VOICE_LIVE_STYLE));
  assert.ok(VOICE_MAX_B64_WAV >= Math.ceil(60 * 32000 * 4 / 3) + 100 && VOICE_MAX_B64_WAV > VOICE_MAX_B64);
});

test('VL7 the spoken voice: a calm, slightly slower delivery note before the text; AI_TTS_STYLE overrides, "off" sends the bare text; no brand', async () => {
  const { ttsStyle, ttsPrompt, TTS_STYLE_DEFAULT } = await import('../worker/worker.mjs');
  assert.match(TTS_STYLE_DEFAULT, /slightly slower/); assert.ok(!/gemini|google/i.test(TTS_STYLE_DEFAULT));
  assert.equal(ttsPrompt({}, 'سلام'), TTS_STYLE_DEFAULT + '\n\nسلام');
  assert.equal(ttsPrompt({ AI_TTS_STYLE: 'Say cheerfully:' }, 'سلام'), 'Say cheerfully:\n\nسلام');
  for (const off of ['off', 'none', '0']) { assert.equal(ttsStyle({ AI_TTS_STYLE: off }), ''); assert.equal(ttsPrompt({ AI_TTS_STYLE: off }, 'سلام'), 'سلام'); }
  const pcm = Buffer.alloc(320).toString('base64');
  const f = fakeUpstream(() => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: pcm } }] } }] }));
  await geminiTts({ env: ENV, fetchImpl: f, text: 'سلام' });
  assert.ok(f.calls[0].body.contents[0].parts[0].text.endsWith('\n\nسلام'));
  assert.match(VOICE_LIVE_STYLE, /دو جملهٔ کوتاه/);
});
