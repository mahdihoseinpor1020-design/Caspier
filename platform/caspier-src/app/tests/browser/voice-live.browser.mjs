// Live voice mode in a REAL Chromium with a FAKE microphone (--use-file-for-fake-audio-capture: a synthesized WAV with two
// spoken-like phrases separated by silence and a mid-sentence pause), under the online build's real CSP (hash-only scripts,
// Trusted Types). The account / server are a scripted fake in the page. Proves: the view renders with Persian labels, the
// VAD turns real mic audio into turns (the mid-sentence pause does NOT split the first phrase), each turn is uploaded as
// recorded audio with the previous turns as context, the reply is shown + played (speaking state), the loop returns to
// listening, mute and end work, reduced motion, no CSP violations.  Run: node --test app/tests/browser/voice-live.browser.mjs
// Needs Playwright + its Chromium (PLAYWRIGHT_DIR=<folder with node_modules/playwright>); skipped when absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildCsp } from '../../csp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), app = path.join(here, '../..');
let chromium = null;
for (const base of [import.meta.url, (process.env.PLAYWRIGHT_DIR || '/tmp/pwq') + '/']) { try { ({ chromium } = createRequire(base)('playwright')); break; } catch (e) { /* next */ } }

/* fake mic: 16 kHz mono WAV. 1.5 s room noise, phrase A (1.2 s, a 600 ms pause, 1.0 s), 2.5 s silence, phrase B (1.4 s), then quiet. */
function micWav(file) {
  const R = 16000, seg = []; let seed = 3; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const quiet = (s) => { for (let i = 0; i < s * R; i++) seg.push(rnd() * 0.004); };
  const talk = (s) => { for (let i = 0; i < s * R; i++) { const t = i / R, env = 0.35 + 0.65 * Math.abs(Math.sin(Math.PI * 4.5 * t)); seg.push(env * 0.45 * (0.6 * Math.sin(2 * Math.PI * 170 * t) + 0.25 * Math.sin(2 * Math.PI * 510 * t) + 0.15 * rnd())); } };
  quiet(1.5); talk(1.2); quiet(0.6); talk(1.0); quiet(2.5); talk(1.4); quiet(30);
  const b = Buffer.alloc(44 + seg.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + seg.length * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(seg.length * 2, 40);
  seg.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2));
  fs.writeFileSync(file, b);
}
/* a short reply "voice": 0.6 s tone as base64 WAV (what /api/ai/tts returns) */
function replyWavB64(secs = 0.6) {
  const R = 24000, n = Math.round(R * secs), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 300 * i / R) * 6000), 44 + i * 2);
  return b.toString('base64');
}
/* the fast path's fake server: /api/ai/voice-stream answers binary frames — heard, two sentences, raw 24 kHz PCM per sentence, done */
const FAKE_RAW = (mode) => mode === 'fast404' ? `raw:function(p,b){window.__calls.push({p:p,raw:true});return Promise.resolve(new Response('{}',{status:404,headers:{'content-type':'application/json'}}));},` : `raw:function(p,b,type){
 var dv=new DataView(b.buffer,b.byteOffset),ml=dv.getUint32(0),meta=JSON.parse(new TextDecoder().decode(b.subarray(4,4+ml)));window.__calls.push({p:p,raw:true,type:type,meta:meta,audio:b.length-4-ml});fn++;
 function fr(t,pl){var f=new Uint8Array(5+pl.length),d=new DataView(f.buffer);d.setUint8(0,t);d.setUint32(1,pl.length);f.set(pl,5);return f;}
 function js(o){return fr(1,new TextEncoder().encode(JSON.stringify(o)));}
 function au(i,secs){var R=24000,n=Math.round(R*secs),p=new Uint8Array(6+n*2),d=new DataView(p.buffer);d.setUint16(0,i);d.setUint32(2,R);for(var k=0;k<n;k++)d.setInt16(6+k*2,Math.round(Math.sin(2*Math.PI*300*k/R)*6000),true);return fr(2,p);}
 var k=fn,seq=[[60,js({t:'heard',text:'گفتهٔ '+k})],[120,js({t:'say',i:0,text:'جملهٔ اول '+k+'.'})],[160,au(0,0.4)],[260,js({t:'say',i:1,text:'جملهٔ دوم.'})],[300,au(1,0.4)],[340,js({t:'done',transcript:'گفتهٔ '+k,chunks:2,ms:{first_text:120,first_audio:160,total:340}})]];
 var body=new ReadableStream({start:function(c){var t=0;seq.forEach(function(x){setTimeout(function(){try{c.enqueue(x[1]);}catch(e){}},x[0]);});setTimeout(function(){try{c.close();}catch(e){}},400);}});
 return Promise.resolve(new Response(body,{status:200,headers:{'content-type':'application/octet-stream'}}));},`;
/* the realtime path's fake server: a WebSocket class in the page. It records every frame the phone sends (binary audio while the
   student speaks, then {t:'end'}); on the end it answers like the relay: heard, raw 24 kHz PCM in small pieces, the spoken text, done.
   'rtfail': the relay reports an upstream error before any audio → the phone must replay the recorded turn through the fast path. */
const FAKE_WS = (mode) => `(function(){var turns=0;window.__ws=[];
function W(url){var me=this;me.url=url;me.readyState=0;me.sent=[];me.firstBin=0;me.endAt=0;me.bin=0;window.__ws.push(me);turns++;me.k=turns;
 setTimeout(function(){me.readyState=1;if(me.onopen)me.onopen({});setTimeout(function(){me._in(JSON.stringify({t:'ready'}));},40);},60);}
W.prototype._in=function(d){if(this.readyState===1&&this.onmessage)this.onmessage({data:d});};
W.prototype.send=function(d){var me=this;if(typeof d==='string'){var j=JSON.parse(d);me.sent.push(j);if(j.t==='end'&&!me.endAt){me.endAt=performance.now();me._reply();}return;}
 me.bin+=d.byteLength;if(!me.firstBin)me.firstBin=performance.now();};
W.prototype._reply=function(){var me=this,k=me.k;
 if(${JSON.stringify(mode)}==='rtfail'){setTimeout(function(){me._in(JSON.stringify({t:'error',code:'upstream_closed_1011'}));me.close();},80);return;}
 function pcm(secs){var R=24000,n=Math.round(R*secs),b=new ArrayBuffer(n*2),d=new DataView(b);for(var i=0;i<n;i++)d.setInt16(i*2,Math.round(Math.sin(2*Math.PI*300*i/R)*6000),true);return b;}
 setTimeout(function(){me._in(JSON.stringify({t:'heard',text:'گفتهٔ زنده '+k}));},30);
 [0,1,2,3].forEach(function(i){setTimeout(function(){me._in(pcm(0.1));},60+i*20);});
 setTimeout(function(){me._in(JSON.stringify({t:'say',text:'پاسخ '}));me._in(JSON.stringify({t:'say',text:'زنده '+k}));},90);
 setTimeout(function(){me._in(JSON.stringify({t:'done',ms:{first_audio:60}}));me.close();},200);};
W.prototype.close=function(){if(this.readyState===3)return;this.readyState=3;if(this.onclose)this.onclose({code:1000});};
window.WebSocket=W;})();`;
const FAKE_ACC = (tts, secs, mode) => `(function(){window.__calls=[];var n=0,fn=0;window.showToast=function(t){(window.__toasts=window.__toasts||[]).push(t);};
window.CaspierAccount={phase:'user',status:'approved',inMiniApp:true,onChange:function(){},${mode ? FAKE_RAW(/^rt/.test(mode) ? 'fast' : mode) : ''}request:function(m,p,b){window.__calls.push({p:p,b:b});
 if(p==='/api/ai/voice-live-ticket'&&${JSON.stringify(!!(mode && /^rt/.test(mode)))}){return Promise.resolve({ok:true,status:200,body:{ok:true,live:true,url:'/api/ai/voice-live?t=fake'}});}
 if(p==='/api/ai/voice-warm'){return Promise.resolve({ok:true,status:200,body:{ok:true,vad:{hangoverMs:700},tts:true}});}
 if(p==='/api/ai/voice'){n++;return new Promise(function(r){setTimeout(function(){r({ok:true,status:200,body:{ok:true,transcript:'جملهٔ '+n,text:'پاسخ '+n}})},150)});}
 if(p==='/api/ai/tts'){return Promise.resolve(${tts ? `{ok:true,status:200,body:{ok:true,mime:'audio/wav',audio:'${replyWavB64(secs)}'}}` : `{ok:false,status:503,body:{error:'tts_off'}}`});}
 return Promise.resolve({ok:false,status:404,body:{}});}};
window.__ev=[];window.TelegramWebviewProxy={postEvent:function(n,d){window.__ev.push([n,JSON.parse(d)]);}};})();`;
function page(tts, secs, mode) {
  const css = fs.readFileSync(path.join(app, 'voice.css'), 'utf8');
  const scripts = [FAKE_ACC(tts, secs, mode), ...(mode && /^rt/.test(mode) ? [FAKE_WS(mode)] : []), fs.readFileSync(path.join(app, 'modules/voice-orb.js'), 'utf8'), fs.readFileSync(path.join(app, 'modules/vad.js'), 'utf8'), fs.readFileSync(path.join(app, 'modules/voice-live.js'), 'utf8'),
    "document.getElementById('go').addEventListener('click',function(){window.CaspierVoiceLive.open();});"];
  const hashes = scripts.map((s) => crypto.createHash('sha256').update(s, 'utf8').digest('base64'));
  const csp = buildCsp(hashes, { target: 'online' });
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>${css}</style></head>
<body><button id="go" type="button">گفت‌وگوی صوتی</button>${scripts.map((s) => `<script>${s}</script>`).join('')}</body></html>`;
}

const skip = !chromium && 'playwright not installed';
let browser, wavFile, srv, base;
test.before(async () => {
  if (skip) return;
  wavFile = path.join(os.tmpdir(), 'caspier-fake-mic.wav'); micWav(wavFile);
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + wavFile + '%noloop', '--autoplay-policy=no-user-gesture-required'] });
  srv = http.createServer((req, res) => { const tts = !req.url.includes('notts'); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(tts, req.url.includes('long') ? 6 : 0.6, req.url.includes('rtfail') ? 'rtfail' : req.url.includes('rt') ? 'rt' : req.url.includes('fast404') ? 'fast404' : req.url.includes('fast') ? 'fast' : '')); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + srv.address().port;
});
test.after(async () => { if (browser) await browser.close(); if (srv) srv.close(); });

async function openView(q = '', reduced = false) {
  const ctx = await browser.newContext({ reducedMotion: reduced ? 'reduce' : 'no-preference', viewport: { width: 390, height: 800 }, permissions: ['microphone'] });
  const p = await ctx.newPage(), errors = [];
  p.on('console', (m) => { if (/Content Security Policy|Trusted ?Type|violat/i.test(m.text()) || m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await p.goto(base + '/' + q); await p.click('#go');
  return { p, errors, ctx };
}
/* waitForFunction compiles its predicate with eval, which the page's CSP (rightly) refuses: poll with evaluate instead */
async function until(p, fn, ms = 8000) { const end = Date.now() + ms; for (;;) { if (await p.evaluate(fn)) return; if (Date.now() > end) throw new Error('timeout: ' + fn); await new Promise((r) => setTimeout(r, 50)); } }
const state = (p) => p.evaluate(() => window.CaspierVoiceLive.state);

test('LV1 full loop with the fake mic: render → listening → one turn per phrase (pause kept inside) → thinking → reply shown + spoken → listening', { skip, timeout: 40000 }, async () => {
  const { p, errors, ctx } = await openView();
  await p.waitForSelector('.cvl[data-state="listening"]', { timeout: 5000 });
  await until(p, () => /آماده‌ام|می‌شنوم/.test(document.querySelector('.cvl-title').textContent), 3000);
  assert.equal(await p.locator('.cvl-end').getAttribute('aria-label'), 'پایان'); assert.equal(await p.locator('.cvl-mute').getAttribute('aria-label'), 'بی‌صدا');
  assert.equal(await p.locator('.cvl-stage canvas').count(), 2, 'the orb (body + eye) is mounted');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.querySelector('.cvl').scrollWidth <= window.innerWidth), true, 'no horizontal scroll');
  const modes = new Set(); const pollM = setInterval(async () => { try { modes.add(await p.evaluate(() => document.querySelector('.cvl-stage').getAttribute('aria-label'))); } catch (e) { /* closed */ } }, 40);
  assert.equal(await p.locator('.cvl').getAttribute('role'), 'dialog');
  const seen = new Set(); const poll = setInterval(async () => { try { seen.add(await state(p)); } catch (e) { /* closed */ } }, 40);
  await until(p, () => window.__calls.filter((c) => c.p === '/api/ai/voice').length >= 2, 20000);
  await until(p, () => document.querySelectorAll('.cvl-a').length >= 2, 8000);
  await until(p, () => window.CaspierVoiceLive.state === 'listening', 8000);
  clearInterval(poll); clearInterval(pollM);
  assert.ok(modes.has('کاسپیر گوش می‌دهد') && modes.has('کاسپیر دارد فکر می‌کند') && modes.has('کاسپیر صحبت می‌کند'), 'orb modes followed the pipeline: ' + [...modes].join(' | '));
  const calls = await p.evaluate(() => window.__calls.filter((c) => c.p === '/api/ai/voice').map((c) => ({ mime: c.b.mime, len: c.b.audio.length, live: c.b.live, hist: c.b.history })));
  assert.equal(calls.length, 2, 'two phrases → exactly two turns (the 600 ms pause did not split phrase A)');
  assert.match(calls[0].mime, /^audio\/(webm|ogg|mp4|wav)/); assert.ok(calls[0].len > 2000, 'audio uploaded'); assert.equal(calls[0].live, true);
  assert.deepEqual(calls[0].hist, []); assert.deepEqual(calls[1].hist, [{ role: 'user', text: 'جملهٔ 1' }, { role: 'model', text: 'پاسخ 1' }], 'previous turn sent as context');
  assert.ok(seen.has('thinking') && seen.has('speaking'), 'states seen: ' + [...seen].join(','));
  assert.deepEqual(await p.locator('.cvl-u span').allInnerTexts(), ['جملهٔ 1', 'جملهٔ 2']);
  assert.deepEqual(await p.locator('.cvl-a span').allInnerTexts(), ['پاسخ 1', 'پاسخ 2']);
  assert.ok((await p.evaluate(() => window.__ev.map((e) => e[0]))).includes('web_app_trigger_haptic_feedback'), 'Telegram haptics');
  await p.screenshot({ path: path.join(os.tmpdir(), 'caspier-voice-live.png') });
  // mute → muted; unmute → listening; end → closed, mic released
  await p.click('.cvl-mute'); assert.equal(await state(p), 'muted'); assert.equal(await p.locator('.cvl-mute').getAttribute('aria-pressed'), 'true');
  await p.click('.cvl-mute'); assert.equal(await state(p), 'listening');
  await p.click('.cvl-end'); assert.equal(await state(p), 'closed'); assert.equal(await p.locator('.cvl').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LV2 speech off on the server: text-only fallback, the loop keeps listening', { skip, timeout: 30000 }, async () => {
  const { p, errors, ctx } = await openView('?notts');
  await until(p, () => document.querySelectorAll('.cvl-a').length >= 1, 15000);
  await until(p, () => window.CaspierVoiceLive.state === 'listening', 5000);
  assert.match(await p.locator('.cvl-note').first().innerText(), /پخش صدای پاسخ/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LV3 microphone refused: clear Persian help + retry, never a crash; reduced motion', { skip, timeout: 20000 }, async () => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', permissions: [] });
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })); });
  await p.goto(base + '/'); await p.click('#go');
  await p.waitForSelector('.cvl[data-state="error"]');
  assert.match(await p.locator('.cvl-err').innerText(), /اجازهٔ استفاده از میکروفون/);
  assert.match(await p.locator('.cvl-err').innerText(), /Telegram/);
  assert.equal(await p.locator('.cvl-err button').first().innerText(), 'تلاش دوباره');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LV4 barge-in: the user talks over a long reply → playback stops at once and the new turn is recorded and sent', { skip, timeout: 40000 }, async () => {
  const { p, errors, ctx } = await openView('?long');
  await until(p, () => window.CaspierVoiceLive.state === 'speaking', 15000);
  const t0 = Date.now();
  await until(p, () => window.CaspierVoiceLive.state !== 'speaking', 9000);
  assert.ok(Date.now() - t0 < 5000, 'stopped well before the 6 s reply ended (' + (Date.now() - t0) + ' ms)');
  await until(p, () => window.__calls.filter((c) => c.p === '/api/ai/voice').length >= 2, 10000);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LV5 fast path: raw audio up (binary, no base64), sentences + raw PCM streamed down, first sentence plays at once, then back to listening', { skip, timeout: 40000 }, async () => {
  const { p, errors, ctx } = await openView('?fast');
  const seen = new Set(); const poll = setInterval(async () => { try { seen.add(await state(p)); } catch (e) { /* closed */ } }, 30);
  await until(p, () => window.__calls.filter((c) => c.p === '/api/ai/voice-stream').length >= 2, 20000);
  await until(p, () => document.querySelectorAll('.cvl-a').length >= 2, 8000);
  await until(p, () => window.CaspierVoiceLive.state === 'listening', 8000);
  clearInterval(poll);
  const calls = await p.evaluate(() => window.__calls.filter((c) => c.p === '/api/ai/voice-stream'));
  assert.equal(calls.length, 2, 'one streamed request per phrase');
  assert.equal(calls[0].type, 'application/octet-stream'); assert.ok(calls[0].audio > 1000, 'raw audio uploaded');
  assert.match(calls[0].meta.mime, /^audio\/(webm|ogg|mp4|wav)/); assert.equal(calls[0].meta.tts, true);
  assert.deepEqual(calls[1].meta.history, [{ role: 'user', text: 'گفتهٔ 1' }, { role: 'model', text: 'جملهٔ اول 1. جملهٔ دوم.' }], 'previous turn sent as context');
  assert.equal(await p.evaluate(() => window.__calls.filter((c) => c.p === '/api/ai/voice' || c.p === '/api/ai/tts').length), 0, 'the classic path was not used');
  assert.ok(await p.evaluate(() => window.__calls.some((c) => c.p === '/api/ai/voice-warm')), 'warmed on open');
  assert.ok(seen.has('thinking') && seen.has('speaking'), 'states: ' + [...seen].join(','));
  assert.deepEqual(await p.locator('.cvl-u span').allInnerTexts(), ['گفتهٔ 1', 'گفتهٔ 2']);
  assert.deepEqual(await p.locator('.cvl-a span').allInnerTexts(), ['جملهٔ اول 1. جملهٔ دوم.', 'جملهٔ اول 2. جملهٔ دوم.']);
  const tm = await p.evaluate(() => window.CaspierVoiceLive.timing);
  assert.ok(tm && tm.client_first_audio > 0 && tm.server.first_audio === 160, JSON.stringify(tm));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LV6 fast path missing on the server (404) → the classic path answers the same turn', { skip, timeout: 40000 }, async () => {
  const { p, errors, ctx } = await openView('?fast404');
  await until(p, () => window.__calls.filter((c) => c.p === '/api/ai/voice').length >= 1, 20000);
  await until(p, () => document.querySelectorAll('.cvl-a').length >= 1, 8000);
  assert.equal(await p.locator('.cvl-a span').first().innerText(), 'پاسخ 1');
  assert.ok(await p.evaluate(() => window.__calls.some((c) => c.p === '/api/ai/voice-stream')));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LV7 realtime path: audio streams up WHILE the student speaks (before the end), the answer streams back as audio; no upload path used', { skip, timeout: 40000 }, async () => {
  const { p, errors, ctx } = await openView('?rt');
  const seen = new Set(); const poll = setInterval(async () => { try { seen.add(await state(p)); } catch (e) { /* closed */ } }, 30);
  await until(p, () => window.__ws.filter((w) => w.endAt).length >= 2, 20000);
  await until(p, () => document.querySelectorAll('.cvl-a').length >= 2, 8000);
  await until(p, () => window.CaspierVoiceLive.state === 'listening', 8000);
  clearInterval(poll);
  const ws = await p.evaluate(() => window.__ws.filter((w) => w.endAt).map((w) => ({ url: w.url, bin: w.bin, early: w.firstBin > 0 && w.firstBin < w.endAt, hello: w.sent.find((j) => j.t === 'hello') })));
  assert.equal(ws.length, 2, 'one realtime socket per phrase');
  for (const w of ws) {
    assert.match(w.url, /^ws:\/\/127\.0\.0\.1:\d+\/api\/ai\/voice-live\?t=fake$/);
    assert.ok(w.bin > 16000, 'more than 0.5 s of 16 kHz PCM streamed: ' + w.bin);
    assert.ok(w.early, 'audio went up before the end of the turn');
  }
  assert.deepEqual(ws[0].hello.history, []);
  assert.deepEqual(ws[1].hello.history, [{ role: 'user', text: 'گفتهٔ زنده 1' }, { role: 'model', text: 'پاسخ زنده 1' }], 'previous turn sent as context');
  assert.equal(await p.evaluate(() => window.__calls.filter((c) => c.p === '/api/ai/voice-stream' || c.p === '/api/ai/voice' || c.p === '/api/ai/tts').length), 0, 'no upload after the speech');
  assert.ok(seen.has('speaking'), 'states: ' + [...seen].join(','));
  assert.deepEqual(await p.locator('.cvl-u span').allInnerTexts(), ['گفتهٔ زنده 1', 'گفتهٔ زنده 2']);
  assert.deepEqual(await p.locator('.cvl-a span').allInnerTexts(), ['پاسخ زنده 1', 'پاسخ زنده 2']);
  const tm = await p.evaluate(() => window.CaspierVoiceLive.timing);
  assert.equal(tm.path, 'live'); assert.ok(tm.client_first_audio > 0 && tm.client_first_audio < 2000, JSON.stringify(tm));
  const prev = await p.evaluate(() => window.__calls.filter((c) => c.p === '/api/ai/voice-live-ticket').map((c) => c.b.prev || null));
  assert.equal(prev[0], null); assert.equal(prev[1].path, 'live', 'the last turn\'s latency rides on the next ticket');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('LV8 realtime fails before any audio → the SAME recorded turn is answered by the fast path (automatic fallback)', { skip, timeout: 40000 }, async () => {
  const { p, errors, ctx } = await openView('?rtfail');
  await until(p, () => window.__calls.filter((c) => c.p === '/api/ai/voice-stream').length >= 1, 20000);
  await until(p, () => document.querySelectorAll('.cvl-a').length >= 1 && /دوم/.test(document.querySelector('.cvl-a span').textContent), 8000);
  assert.equal(await p.locator('.cvl-a span').first().innerText(), 'جملهٔ اول 1. جملهٔ دوم.');
  assert.equal(await p.locator('.cvl-u span').first().innerText(), 'گفتهٔ 1', 'one user line for the turn (the realtime one was removed)');
  const up = await p.evaluate(() => window.__calls.find((c) => c.p === '/api/ai/voice-stream'));
  assert.ok(up.audio > 1000, 'the recorded audio was uploaded');
  assert.deepEqual(errors, []);
  await ctx.close();
});
