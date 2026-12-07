#!/usr/bin/env node
// Live voice latency bench for کاسپیر: time from END OF THE STUDENT'S SPEECH to the FIRST AUDIO of the answer.
//
//   node tools/eval/voice-latency.mjs [--runs 3] [--paths stream,live,direct-classic,direct-live] [--out dir]
//
// Paths
//   stream          the live platform's current turn path: POST /api/ai/voice-stream (needs CASPIER_EVAL_SESSION).
//                   The client VAD waits its hangover (VOICE_VAD_HANGOVER_MS, read from /api/ai/voice-warm) before it
//                   uploads, so end-of-speech → first audio = hangover + measured request time.
//   live            the live platform's realtime path: WebSocket /api/ai/voice-live (needs CASPIER_EVAL_SESSION); audio is
//                   streamed in real time while "speaking", then silence, exactly like the phone does.
//   direct-classic  the same model calls as `stream`, made straight from this machine (needs GEMINI_API_KEY): streamed
//                   text model → first sentence → speech model. Isolates model time from network/gates.
//   direct-live     the provider's realtime audio API straight from this machine (needs GEMINI_API_KEY).
// The test utterance is synthesized once with the speech model (a real Persian question), so every path hears the same audio.
// Secrets are read only from the environment and never printed. Each `stream` / `live` run spends one voice turn.
import fs from 'node:fs';
import path from 'node:path';

const KEY = process.env.GEMINI_API_KEY || '';
const COOKIE = process.env.CASPIER_EVAL_SESSION || '';
const BASE = (process.env.CASPIER_EVAL_URL || process.env.CASPIER_PLATFORM_URL || 'https://caspier-app.mahdi-hoseinpor1020.workers.dev').replace(/\/+$/, '');
const G = 'https://generativelanguage.googleapis.com/v1beta';
const QUESTION = 'سلام کاسپیر، فتوسنتز چیه؟ خیلی کوتاه بگو.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
function args(argv) { const o = {}; for (let i = 0; i < argv.length; i++) { const k = argv[i]; if (k.startsWith('--')) o[k.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; } return o; }
const A = args(process.argv.slice(2));
const RUNS = Math.max(1, Math.min(6, parseInt(A.runs || '3', 10)));
const PATHS = String(A.paths || 'direct-classic,direct-live,stream,live').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = A.out || '';
const redact = (s) => String(s || '').replace(/AIza[0-9A-Za-z_-]{8,}/g, '[key]').replace(/[A-Za-z0-9_-]{40,}/g, '[redacted]').slice(0, 200);

/* ------------------------------------------------------------------ audio helpers */
function b64(u8) { return Buffer.from(u8.buffer, u8.byteOffset, u8.length).toString('base64'); }
function resample16(pcm24) {                                             /* 24 kHz 16-bit → 16 kHz 16-bit (linear) */
  const s = new Int16Array(pcm24.buffer, pcm24.byteOffset, pcm24.length >> 1), n = Math.floor(s.length * 2 / 3), o = new Int16Array(n);
  for (let i = 0; i < n; i++) { const x = i * 1.5, k = Math.floor(x), f = x - k; o[i] = Math.round(s[k] * (1 - f) + (s[Math.min(k + 1, s.length - 1)] || 0) * f); }
  return new Uint8Array(o.buffer);
}
function wav(pcm, rate) {
  const out = new Uint8Array(44 + pcm.length), h = new DataView(out.buffer), w = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  w(0, 'RIFF'); h.setUint32(4, 36 + pcm.length, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, pcm.length, true); out.set(pcm, 44); return out;
}

async function utterance() {
  const models = ['gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts'];
  for (const m of models) {
    const r = await fetch(`${G}/models/${m}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
      body: JSON.stringify({ contents: [{ parts: [{ text: 'Say in Persian, as a curious teenage student, naturally: ' + QUESTION }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } } } }) }).catch(() => null);
    if (!r || !r.ok) { console.log('tts', m, r ? r.status : 'net'); continue; }
    const j = await r.json(); const p = (j.candidates?.[0]?.content?.parts || []).find((x) => x.inlineData);
    if (p) return resample16(new Uint8Array(Buffer.from(p.inlineData.data, 'base64')));
  }
  throw new Error('could not synthesize the test utterance');
}

/* ------------------------------------------------------------------ direct paths (model time only) */
async function liveModels() {
  const r = await fetch(`${G}/models?pageSize=200`, { headers: { 'x-goog-api-key': KEY } });
  const j = await r.json().catch(() => ({}));
  return (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent')).map((m) => m.name.replace(/^models\//, ''));
}

async function directClassic(pcm16) {
  const t0 = now();
  const body = { systemInstruction: { parts: [{ text: 'تو «کاسپیر» هستی، معلم مهربان. پاسخ کوتاه فارسی محاوره‌ای، دو جمله.' }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: b64(wav(pcm16, 16000)) } }, { text: 'این پیام صوتی است. اول متن حرف دانش‌آموز، بعد |||، بعد پاسخ.' }] }],
    generationConfig: { maxOutputTokens: 400, temperature: 0.5, thinkingConfig: { thinkingBudget: 0 } } };
  const go = () => fetch(`${G}/models/${process.env.CLASSIC_MODEL || 'gemini-3.5-flash-lite'}:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY }, body: JSON.stringify(body) });
  let r = await go();
  if (r.status === 400) { delete body.generationConfig.thinkingConfig; r = await go(); }
  if (!r.ok) return { ok: false, error: 'http_' + r.status + ' ' + redact(await r.text()) };
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', text = '', firstTok = 0, sentence = '';
  outer: for (;;) {
    const { value, done } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true }); let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      try { const j = JSON.parse(line.slice(5)); text += (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join(''); } catch (e) { continue; }
      if (!firstTok) firstTok = now() - t0;
      const k = text.indexOf('|||'); if (k < 0) continue;
      const ans = text.slice(k + 3), m = /^(.{4,}?[.!?؟…])(\s|$)/.exec(ans.trim());
      if (m) { sentence = m[1]; break outer; }
    }
  }
  try { await rd.cancel(); } catch (e) {}
  if (!sentence) { const k = text.indexOf('|||'); sentence = (k >= 0 ? text.slice(k + 3) : text).trim().slice(0, 160); }
  const firstSentence = now() - t0;
  const t = await fetch(`${G}/models/gemini-3.8-flash-lite-tts:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify({ contents: [{ parts: [{ text: 'Read aloud warmly:\n\n' + sentence }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Sulafat' } } } } }) });
  if (!t.ok) return { ok: false, error: 'tts_http_' + t.status };
  await t.json();
  return { ok: true, first_token: Math.round(firstTok), first_sentence: Math.round(firstSentence), first_audio: Math.round(now() - t0) };
}

/* stream `pcm16` in real time over an open realtime socket: 40 ms chunks; returns when the last voiced chunk is sent */
async function pump(send, pcm16, chunkMs = 40) {
  const step = 16000 * 2 * chunkMs / 1000; const t0 = now();
  for (let o = 0, k = 0; o < pcm16.length; o += step, k++) {
    send(pcm16.subarray(o, Math.min(pcm16.length, o + step)));
    const due = t0 + (k + 1) * chunkMs; const wait = due - now(); if (wait > 0) await sleep(wait);
  }
  return now();
}
function silence(ms) { return new Uint8Array(Math.round(16 * ms) * 2); }

function wsText(data) { return typeof data === 'string' ? data : Buffer.from(data).toString('utf8'); }
async function directLive(pcm16, model, mode = 'auto', think = false) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(KEY)}`);
    ws.binaryType = 'arraybuffer';
    const t0 = now(); let tOpen = 0, tSetup = 0, tEnd = 0, tFirst = 0, tHeard = 0, done = false, sil = null;
    const finish = (o) => { if (done) return; done = true; clearInterval(sil); try { ws.close(); } catch (e) {} resolve(o); };
    const to = setTimeout(() => finish({ ok: false, error: 'timeout' }), 30000);
    ws.onopen = () => {
      tOpen = now() - t0;
      ws.send(JSON.stringify({ setup: { model: 'models/' + model,
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Sulafat' } } }, ...(think ? { thinkingConfig: { thinkingBudget: 0 } } : {}) },
        systemInstruction: { parts: [{ text: 'تو «کاسپیر» هستی، معلم مهربان. پاسخ کوتاه فارسی محاوره‌ای، دو جمله.' }] },
        realtimeInputConfig: mode === 'manual' ? { automaticActivityDetection: { disabled: true } } : { automaticActivityDetection: { endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH', silenceDurationMs: 400, prefixPaddingMs: 100 } },
        inputAudioTranscription: {}, outputAudioTranscription: {} } }));
    };
    ws.onmessage = async (ev) => {
      let j; try { j = JSON.parse(wsText(ev.data)); } catch (e) { return; }
      if (j.setupComplete) {
        tSetup = now() - t0;
        const send = (u8) => { if (ws.readyState === 1) ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64(u8), mimeType: 'audio/pcm;rate=16000' } } })); };
        if (mode === 'manual') ws.send(JSON.stringify({ realtimeInput: { activityStart: {} } }));
        tEnd = await pump(send, pcm16);
        if (mode === 'manual') ws.send(JSON.stringify({ realtimeInput: { activityEnd: {} } }));
        else if (mode === 'streamend') ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
        if (mode !== 'manual') sil = setInterval(() => send(silence(40)), 40);   /* a real mic keeps sending (room noise / silence) */
        return;
      }
      const sc = j.serverContent; if (!sc) return;
      if (sc.inputTranscription && !tHeard && tEnd) tHeard = now() - tEnd;
      const parts = sc.modelTurn?.parts || [];
      if (!tFirst && tEnd && parts.some((p) => p.inlineData && p.inlineData.data)) tFirst = now() - tEnd;
      if (sc.turnComplete) { clearTimeout(to); finish({ ok: !!tFirst, model, mode, think, connect: Math.round(tOpen), setup: Math.round(tSetup), heard_after_end: Math.round(tHeard), first_audio: Math.round(tFirst), error: tFirst ? '' : 'no_audio' }); }
    };
    ws.onclose = (ev) => { clearTimeout(to); finish({ ok: !!tFirst, model, first_audio: Math.round(tFirst), error: tFirst ? '' : 'closed_' + ev.code + ' ' + redact(ev.reason) }); };
    ws.onerror = () => {};
  });
}

/* ------------------------------------------------------------------ platform paths (end to end) */
const H = () => ({ origin: BASE, cookie: '__Host-sid=' + COOKIE, 'user-agent': 'caspier-voice-bench/1' });
async function warm() {
  const r = await fetch(BASE + '/api/ai/voice-warm', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => ({})) : {};
  return { status: r ? r.status : 0, hangover: (j.vad && j.vad.hangoverMs) || 700, live: j.live || null };
}
async function platformStream(pcm16, hangover) {
  const meta = new TextEncoder().encode(JSON.stringify({ mime: 'audio/wav', history: [], tts: true }));
  const audio = wav(pcm16, 16000), body = new Uint8Array(4 + meta.length + audio.length);
  new DataView(body.buffer).setUint32(0, meta.length); body.set(meta, 4); body.set(audio, 4 + meta.length);
  const t0 = now();
  const r = await fetch(BASE + '/api/ai/voice-stream', { method: 'POST', headers: { ...H(), 'content-type': 'application/octet-stream' }, body });
  const ttfb = now() - t0;
  if (r.status !== 200 || !/octet-stream/.test(r.headers.get('content-type') || '')) return { ok: false, error: 'http_' + r.status + ' ' + redact(await r.text()) };
  const rd = r.body.getReader(); let buf = new Uint8Array(0), heard = 0, say = 0, first = 0, server = null;
  for (;;) {
    const { value, done } = await rd.read(); if (done) break;
    const nb = new Uint8Array(buf.length + value.length); nb.set(buf); nb.set(value, buf.length); buf = nb;
    while (buf.length >= 5) {
      const dv = new DataView(buf.buffer, buf.byteOffset), type = dv.getUint8(0), len = dv.getUint32(1);
      if (buf.length < 5 + len) break;
      const p = buf.subarray(5, 5 + len); buf = buf.subarray(5 + len);
      if (type === 2 && !first) first = now() - t0;
      if (type === 1) { try { const ev = JSON.parse(new TextDecoder().decode(p)); if (ev.t === 'heard' && !heard) heard = now() - t0; if (ev.t === 'say' && !say) say = now() - t0; if (ev.t === 'done') server = ev.ms; } catch (e) {} }
    }
  }
  return { ok: !!first, upload_bytes: body.length, ttfb: Math.round(ttfb), heard: Math.round(heard), first_text: Math.round(say), request_first_audio: Math.round(first), hangover, first_audio: Math.round(first + hangover), server };
}
async function platformLive(pcm16) {
  return new Promise((resolve) => {
    const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/api/ai/voice-live', { headers: H() });
    ws.binaryType = 'arraybuffer';
    const t0 = now(); let tReady = 0, tEnd = 0, tFirst = 0, tHeard = 0, done = false, sil = null;
    const finish = (o) => { if (done) return; done = true; clearInterval(sil); try { ws.close(); } catch (e) {} resolve(o); };
    const to = setTimeout(() => finish({ ok: false, error: 'timeout' }), 30000);
    ws.onmessage = async (ev) => {
      if (typeof ev.data !== 'string') { if (!tFirst && tEnd) tFirst = now() - tEnd; return; }
      let j; try { j = JSON.parse(ev.data); } catch (e) { return; }
      if (j.t === 'ready') {
        tReady = now() - t0;
        const send = (u8) => { if (ws.readyState === 1) ws.send(u8); };
        tEnd = await pump(send, pcm16);
        sil = setInterval(() => send(silence(40)), 40);
      } else if (j.t === 'heard' && !tHeard && tEnd) tHeard = now() - tEnd;
      else if (j.t === 'done') { clearTimeout(to); finish({ ok: !!tFirst, ready: Math.round(tReady), heard_after_end: Math.round(tHeard), first_audio: Math.round(tFirst), error: tFirst ? '' : 'no_audio' }); }
      else if (j.t === 'error') { clearTimeout(to); finish({ ok: false, error: String(j.code || j.message || 'error').slice(0, 80) }); }
    };
    ws.onclose = (ev) => { clearTimeout(to); finish({ ok: !!tFirst, first_audio: Math.round(tFirst), error: tFirst ? '' : 'closed_' + ev.code + ' ' + redact(ev.reason) }); };
    ws.onerror = () => {};
  });
}

/* ------------------------------------------------------------------ main */
function stats(xs) { const v = xs.filter((x) => x > 0).sort((a, b) => a - b); if (!v.length) return null; return { n: v.length, min: v[0], median: v[Math.floor((v.length - 1) / 2)], max: v[v.length - 1] }; }
async function main() {
  if (!KEY) { console.error('GEMINI_API_KEY is not set'); process.exit(2); }
  const report = { at: new Date().toISOString(), base: BASE, runs: RUNS, paths: {} };
  const pcm16 = await utterance();
  report.utterance_ms = Math.round(pcm16.length / 32);
  console.log('utterance', report.utterance_ms, 'ms');
  let models = [];
  try { models = await liveModels(); } catch (e) { models = []; }
  report.realtime_models = models;
  console.log('realtime models:', models.join(', ') || '(none listed)');
  const pref = [...new Set([process.env.LIVE_MODEL, 'gemini-3.1-flash-live-preview', 'gemini-4-live', ...models.filter((m) => /live|native-audio/.test(m) && !/translate|transcribe|robotics/.test(m))].filter(Boolean))];
  for (const p of PATHS) {
    const rows = [];
    let w = null;
    if ((p === 'stream' || p === 'live') && !COOKIE) { report.paths[p] = { skipped: 'no CASPIER_EVAL_SESSION' }; continue; }
    if (p === 'stream' || p === 'live') { w = await warm(); report.paths[p + '_warm'] = w; }
    let liveModel = pref[0] || '';
    for (let i = 0; i < RUNS; i++) {
      let r;
      try {
        if (p === 'direct-classic') r = await directClassic(pcm16);
        else if (p === 'direct-live') {
          r = liveModel ? await directLive(pcm16, liveModel) : { ok: false, error: 'no realtime model' };
          if (!r.ok && i === 0 && pref.length > 1) { const k = pref.indexOf(liveModel); if (pref[k + 1]) { liveModel = pref[k + 1]; r = await directLive(pcm16, liveModel); } }
        } else if (p === 'matrix') {
          r = [];
          const models = (process.env.LIVE_MODELS || 'gemini-2.5-flash-native-audio-latest,gemini-3.1-flash-live-preview,gemini-3.8-live,gemini-4-live').split(',');
          for (const m of models) for (const [mode, think] of [['auto', false], ['auto', true], ['manual', true], ['streamend', true]]) {
            const x = await directLive(pcm16, m, mode, think).catch((e) => ({ ok: false, error: redact(e && e.message) }));
            console.log('matrix', m, mode, think, JSON.stringify(x)); r.push({ model: m, mode, think, ...x }); await sleep(800);
          }
          r = { ok: false, matrix: r };
        } else if (p === 'stream') r = await platformStream(pcm16, w.hangover);
        else if (p === 'live') r = await platformLive(pcm16);
        else r = { ok: false, error: 'unknown path' };
      } catch (e) { r = { ok: false, error: redact(e && e.message) }; }
      console.log(p, i + 1, JSON.stringify(r));
      rows.push(r);
      await sleep(p === 'stream' || p === 'live' ? 4000 : 1500);
    }
    report.paths[p] = { runs: rows, first_audio_after_speech_end: stats(rows.filter((r) => r.ok).map((r) => r.first_audio)) };
  }
  console.log('\nSUMMARY (ms from end of speech to first audio):');
  for (const [k, v] of Object.entries(report.paths)) if (v && v.first_audio_after_speech_end !== undefined) console.log(' ', k.padEnd(15), JSON.stringify(v.first_audio_after_speech_end));
  if (OUT) { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, 'voice-latency.json'), JSON.stringify(report, null, 2)); }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = ['### Live voice latency (end of speech → first audio, ms)', '', '| path | n | min | median | max |', '|---|---|---|---|---|'];
    for (const [k, v] of Object.entries(report.paths)) { const s = v && v.first_audio_after_speech_end; if (s) lines.push(`| ${k} | ${s.n} | ${s.min} | ${s.median} | ${s.max} |`); else if (v && (v.skipped || v.runs)) lines.push(`| ${k} | 0 | – | – | ${v.skipped || 'failed'} |`); }
    lines.push('', 'realtime models: ' + (models.join(', ') || 'none'));
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  }
}
main().catch((e) => { console.error(redact(e && e.stack)); process.exit(1); });
