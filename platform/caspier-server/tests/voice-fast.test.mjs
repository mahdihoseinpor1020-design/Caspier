// Fast voice (parts/56-voice-fast.mjs, shared by the platform and the bot) with a FAKE upstream: no database, no network.
// Run: node --test tests/voice-fast.test.mjs
// What must hold: sentences are cut as the model streams (a short first sentence goes at once, «۲.۵» is not a sentence end, long runs are
// cut at a comma); speech for sentence 1 starts before the model has finished; audio is delivered in order; the fastest model of the
// chain streams; a repeated phrase is spoken from the cache; nothing user-facing names a model or provider; time to first audio is
// far below the old one-shot pipeline (whole answer → whole speech) on the same simulated latencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { vfSplitter, vfTurn, vfTts, vfTtsModels, vfModel, vfVadHangover, vfWav, vfJsonFrame, vfAudioFrame, VF_SEP, VF_SPOKEN_SYS, brandSafe } from '../worker/worker.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ENV = { GEMINI_API_KEY: 'k-test' };
const sseOf = (deltas, gapMs) => new Response(new ReadableStream({
  async start(c) {
    const enc = new TextEncoder();
    for (const d of deltas) { await sleep(gapMs); c.enqueue(enc.encode('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: d }] } }] }) + '\r\n\r\n')); }
    c.close();
  },
}), { headers: { 'content-type': 'text/event-stream' } });
const pcmReply = (n = 480) => Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: Buffer.alloc(n, 1).toString('base64') } }] } }] });
function fakeCall({ deltas, gapMs = 40, ttsMs = 60, llmFirstMs = 0, fail = null }) {
  const log = [];
  const t0 = Date.now();
  const call = async (url, init) => {
    const body = JSON.parse(init.body);
    if (/tts/.test(url)) { log.push({ kind: 'tts', at: Date.now() - t0, text: body.contents[0].parts[0].text, url }); await sleep(ttsMs); return pcmReply(); }
    log.push({ kind: 'llm', at: Date.now() - t0, url, body });
    if (fail) return new Response(JSON.stringify({ error: { code: fail } }), { status: fail });
    await sleep(llmFirstMs);
    return sseOf(deltas, gapMs);
  };
  return { call, log };
}

test('VF1 splitter: short first sentence goes at once, decimals stay, long runs cut at a comma, caps hold', () => {
  const s = vfSplitter();
  assert.deepEqual(s.push('سلام! '), ['سلام!']);
  assert.deepEqual(s.push('عدد ۲.'), [], '«۲.» may be «۲.۵»: wait');
  assert.deepEqual(s.push('۵ است و این جمله ادامه دارد. بعدی'), ['عدد ۲.۵ است و این جمله ادامه دارد.']);
  assert.deepEqual(s.flush(), ['بعدی']);
  const long = vfSplitter({ maxChars: 60 });
  const parts = long.push('این یک جملهٔ خیلی طولانی بدون نقطه است، که ادامه پیدا می‌کند و باز هم ادامه پیدا می‌کند تا از سقف بگذرد ');
  assert.ok(parts.length >= 1 && parts[0].endsWith('،'), JSON.stringify(parts));
  const cap = vfSplitter({ maxChunks: 2 });
  const got = [...cap.push('یک جمله اینجاست. دومی هم اینجاست. سومی دیگر نیست. '), ...cap.flush()];
  assert.equal(got.length, 2); assert.equal(cap.done, true);
  const tot = vfSplitter({ maxTotal: 40 });
  const all = [...tot.push('الف '.repeat(30) + '. ب.'), ...tot.flush()].join(' ');
  assert.ok(all.length <= 40, all);
  const md = vfSplitter().push('**مهم:** این `کد` است 😀. ');
  assert.equal(md.length, 1); assert.ok(!/[*`]|\u{1F600}/u.test(md[0]), md[0]);
});

test('VF2 one live turn: transcript first, sentences streamed, speech starts before the model finishes, audio in order', async () => {
  const deltas = ['سلام، فتوسنتز', ' چیه؟ ' + VF_SEP + ' فتوسنتز یعنی', ' ساختن غذا با نور. ', 'گیاه از نور خورشید', ' انرژی می‌گیرد. ', 'سؤال دیگه‌ای داری؟'];
  const { call, log } = fakeCall({ deltas, gapMs: 80, ttsMs: 50 });
  const ev = [];
  const t0 = Date.now();
  const out = await vfTurn({ call, env: ENV, system: VF_SPOKEN_SYS, audio: { mime: 'audio/webm;codecs=opus', b64: 'AAAA' }, emit: (e) => ev.push({ ...e, at: Date.now() - t0 }) });
  assert.equal(out.ok, true);
  assert.equal(ev[0].t, 'heard'); assert.equal(ev[0].text, 'سلام، فتوسنتز چیه؟');
  const says = ev.filter((e) => e.t === 'say'), auds = ev.filter((e) => e.t === 'audio');
  assert.deepEqual(says.map((e) => e.i), [0, 1, 2]); assert.deepEqual(auds.map((e) => e.i), [0, 1, 2]);
  assert.equal(says[0].text, 'فتوسنتز یعنی ساختن غذا با نور.');
  const llmEnd = 80 * deltas.length;
  assert.ok(auds[0].at < llmEnd, `first audio at ${auds[0].at} ms, model still streaming until ~${llmEnd} ms`);
  assert.ok(auds[0].pcm instanceof Uint8Array && auds[0].rate === 24000);
  assert.match(log[0].url, /\/models\/gemini-3\.5-flash-lite:streamGenerateContent\?alt=sse$/, 'the fastest model, streaming');
  assert.equal(log[0].body.generationConfig.thinkingConfig.thinkingBudget, 0);
  assert.ok(log[0].body.generationConfig.maxOutputTokens <= 400, 'short spoken answers');
  assert.equal(log[0].body.contents.at(-1).parts[0].inlineData.mimeType, 'audio/webm');
  assert.ok(log.filter((l) => l.kind === 'tts').every((l) => /flash-lite-tts/.test(l.url)), 'the fast speech model');
  assert.ok(out.ms.first_audio > 0 && out.ms.first_audio < out.ms.total);
  assert.equal(out.answer.split(' ').length > 5, true);
});

test('VF3 latency: time to first audio vs the old pipeline (whole answer → whole speech) on the same simulated upstream', async () => {
  /* simulated: model streams 6 pieces 250 ms apart (1.5 s for the whole answer); speech takes 300 ms + 100 ms per sentence of text */
  const deltas = ['شنیدم چی گفتی ' + VF_SEP + ' جواب کوتاهش این است. ', 'دلیلش هم ساده است', ' و به نور مربوط است. ', 'یک نکتهٔ دیگر', ' هم هست. ', 'خب؟'];
  const { call } = fakeCall({ deltas, gapMs: 250, ttsMs: 400 });
  const out = await vfTurn({ call, env: ENV, system: 'S', audio: { mime: 'audio/ogg', b64: 'AAAA' } });
  const oldFirstAudio = 250 * deltas.length + (300 + 100 * 4);   /* old: wait for the full JSON answer, then speech of all of it */
  assert.ok(out.ms.first_audio < oldFirstAudio * 0.55, `new first audio ${out.ms.first_audio} ms vs old ≈ ${oldFirstAudio} ms`);
  console.log(JSON.stringify({ evt: 'vf_latency_sim', new_first_text: out.ms.first_text, new_first_audio: out.ms.first_audio, old_first_audio: oldFirstAudio }));
});

test('VF4 upstream refusal before anything was said → {ok:false, res} (the route answers JSON, the app falls back)', async () => {
  const { call } = fakeCall({ deltas: [], fail: 503 });
  const ev = [];
  const out = await vfTurn({ call, env: ENV, system: 'S', audio: { mime: 'audio/ogg', b64: 'AAAA' }, emit: (e) => ev.push(e) });
  assert.equal(out.ok, false); assert.equal(out.res.status, 503); assert.equal(ev.length, 0);
});

test('VF5 no separator from the model: the whole reply is the answer; text mode has no transcript; guard runs on every piece', async () => {
  const { call } = fakeCall({ deltas: ['جواب بدون جداکننده است. ', 'و تمام.'] });
  const ev = [];
  const out = await vfTurn({ call, env: ENV, system: 'S', audio: { mime: 'audio/ogg', b64: 'AAAA' }, tts: false, emit: (e) => ev.push(e) });
  assert.equal(out.ok, true); assert.equal(out.transcript, ''); assert.ok(ev.some((e) => e.t === 'heard'));
  assert.ok(!ev.some((e) => e.t === 'audio'), 'tts:false → text only');
  const g = fakeCall({ deltas: ['Gemini می‌گوید سلام. '] });
  const ev2 = [];
  await vfTurn({ call: g.call, env: ENV, system: 'S', text: 'سلام', tts: false, guard: brandSafe, emit: (e) => ev2.push(e) });
  assert.ok(!ev2.some((e) => e.t === 'heard'), 'text mode: no transcript event');
  assert.ok(!/gemini/i.test(ev2.find((e) => e.t === 'say').text));
});

test('VF6 speech cache: a repeated short phrase is spoken from the cache (no second upstream call)', async () => {
  const { call, log } = fakeCall({ deltas: [] });
  const a = await vfTts({ call, env: ENV, text: 'سلام! چطور کمکت کنم؟' });
  const b = await vfTts({ call, env: ENV, text: 'سلام! چطور کمکت کنم؟' });
  assert.equal(a.ok, true); assert.equal(b.cached, true); assert.equal(log.filter((l) => l.kind === 'tts').length, 1);
});

test('VF7 config: fastest models by default, env overrides, speech off everywhere with AI_TTS_MODEL=off, tunable hangover', () => {
  assert.equal(vfModel({}), 'gemini-3.5-flash-lite'); assert.equal(vfModel({ AI_VOICE_MODEL: 'x' }), 'x');
  assert.deepEqual(vfTtsModels({}), ['gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts']);
  assert.deepEqual(vfTtsModels({ AI_TTS_MODEL: 'off' }), []);
  assert.equal(vfVadHangover({}), 700); assert.equal(vfVadHangover({ VOICE_VAD_HANGOVER_MS: '50' }), 400); assert.equal(vfVadHangover({ VOICE_VAD_HANGOVER_MS: '900' }), 900);
  assert.ok(!/gemini|google|گوگل|جمینی/i.test(VF_SPOKEN_SYS)); assert.equal(brandSafe(VF_SPOKEN_SYS), VF_SPOKEN_SYS);
});

test('VF8 frames + WAV: binary frames carry JSON and raw PCM (no base64); WAV joins chunks with a short pause', () => {
  const j = vfJsonFrame({ t: 'say', i: 0, text: 'سلام' });
  assert.equal(j[0], 1); assert.equal(new DataView(j.buffer).getUint32(1), j.length - 5);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(j.subarray(5))), { t: 'say', i: 0, text: 'سلام' });
  const a = vfAudioFrame(3, 24000, new Uint8Array([1, 2, 3, 4]));
  const dv = new DataView(a.buffer);
  assert.equal(a[0], 2); assert.equal(dv.getUint16(5), 3); assert.equal(dv.getUint32(7), 24000); assert.deepEqual([...a.subarray(11)], [1, 2, 3, 4]);
  const w = vfWav([new Uint8Array(100), new Uint8Array(100)], 24000, 100);
  assert.equal(Buffer.from(w.subarray(0, 4)).toString(), 'RIFF'); assert.equal(w.length, 44 + 200 + 4800);
});
