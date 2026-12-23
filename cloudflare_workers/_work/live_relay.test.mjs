// Realtime voice relay (live_relay.js) inside the GeminiEgress Durable Object, with FAKE sockets (no network).
// Proves: setup carries the config + recent history, audio sent before the upstream is ready is kept and flushed in order, the
// phone's end becomes audioStreamEnd (auto) / activityEnd (manual), answer audio goes back as raw binary PCM, transcripts are
// branded «کاسپیر», a finished turn closes both sides, and EVERY failure before the first audio is an {t:'error'} (→ phone fallback).
// Run: node --test cloudflare_workers/_work/live_relay.test.mjs   (the built-bot part needs python3 cloudflare_workers/_work/build.py)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, "live_relay.js"), "utf8");
function load() {
  const ctx = { console, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, JSON, Math, String, Number, Array, Promise, Object, Error, Response, Headers, btoa, atob, escape, unescape, setTimeout, clearTimeout, globalThis: null };
  ctx.globalThis = ctx;
  ctx.geminiEgressFail = (status, code) => new Response(JSON.stringify({ error: code }), { status, headers: { "x-caspier-egress-error": code } });
  vm.runInNewContext(src + "\n;globalThis.__x = { liveRelay, liveCfgParse, liveSetup, liveHistoryText, liveBrand, handleLiveUpgrade, liveConnect, LIVE_WS_URL };", ctx);
  return ctx.__x;
}
const L = load();
class Sock {
  constructor() { this.out = []; this.h = {}; this.closed = null; }
  addEventListener(t, f) { (this.h[t] = this.h[t] || []).push(f); }
  emit(t, ev) { for (const f of this.h[t] || []) f(ev); }
  send(d) { if (this.closed) throw new Error("closed"); this.out.push(d); }
  close(code, reason) { if (!this.closed) { this.closed = { code, reason }; } }
  accept() { this.accepted = true; }
  json() { return this.out.filter((d) => typeof d === "string").map((d) => JSON.parse(d)); }
  bins() { return this.out.filter((d) => typeof d !== "string"); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const b64 = (u8) => Buffer.from(u8).toString("base64");
const cfg = (o = {}) => L.liveCfgParse(Buffer.from(JSON.stringify({ model: "native-audio-x", system: "SYS", voice: "Sulafat", silenceMs: 500, nothink: true, ...o })).toString("base64url"));
function relay(c = cfg(), { failConnect = false } = {}) {
  const client = new Sock(), up = new Sock(), logs = [];
  const r = L.liveRelay(client, c, { connect: async () => { if (failConnect) throw Object.assign(new Error("x"), { code: "upstream_502" }); return up; }, log: (o) => logs.push(o), setTimer: () => 0, clearTimer: () => {} });
  return { client, up, logs, r };
}
const upMsg = (up, o) => up.emit("message", { data: JSON.stringify(o) });

test("LR1 config: parsed, clamped, bad model refused; setup has audio-only output, voice, VAD silence, transcripts, history as context", () => {
  const c = cfg({ silenceMs: 50 });
  assert.equal(c.model, "native-audio-x"); assert.equal(c.silenceMs, 200); assert.equal(c.mode, "auto"); assert.equal(c.nothink, true);
  assert.equal(L.liveCfgParse(Buffer.from(JSON.stringify({ model: "../x", system: "s" })).toString("base64url")).model, "");
  assert.equal(L.liveCfgParse("%%%").model, "");
  const h = L.liveHistoryText([{ role: "user", text: "سلام" }, { role: "model", text: "سلام!" }, { role: "user", text: "x".repeat(900) }]);
  const s = JSON.parse(JSON.stringify(L.liveSetup(c, h).setup));
  assert.equal(s.model, "models/native-audio-x");
  assert.deepEqual(s.generationConfig.responseModalities, ["AUDIO"]);
  assert.equal(s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Sulafat");
  assert.deepEqual(s.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.equal(s.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 200);
  assert.ok(s.inputAudioTranscription && s.outputAudioTranscription);
  assert.match(s.systemInstruction.parts[0].text, /^SYS[\s\S]*دانش‌آموز: سلام\nکاسپیر: سلام!/);
  assert.ok(!s.systemInstruction.parts[0].text.includes("x".repeat(301)), "context turns capped");
  const m = JSON.parse(JSON.stringify(L.liveSetup(cfg({ mode: "manual" }), "").setup));
  assert.deepEqual(m.realtimeInputConfig, { automaticActivityDetection: { disabled: true } });
});

test("LR2 happy turn: early audio buffered then flushed in order, end → audioStreamEnd, audio back as raw PCM, branded transcripts, done closes both", async () => {
  const { client, up, logs } = relay();
  client.emit("message", { data: new Uint8Array([1, 2, 3, 4]) });            // before the upstream exists
  await tick();
  client.emit("message", { data: JSON.stringify({ t: "hello", history: [{ role: "user", text: "قبلی" }] }) });
  const setup = JSON.parse(up.out[0]);
  assert.ok(setup.setup, "setup first"); assert.match(setup.setup.systemInstruction.parts[0].text, /قبلی/);
  client.emit("message", { data: new Uint8Array([5, 6]) });                  // still before setupComplete
  assert.equal(up.out.length, 1, "nothing is sent upstream before the setup is complete");
  upMsg(up, { setupComplete: {} });
  const audio = up.out.slice(1).map((d) => JSON.parse(d).realtimeInput.audio);
  assert.deepEqual(audio.map((a) => a.data), [b64([1, 2, 3, 4]), b64([5, 6])]);
  assert.equal(audio[0].mimeType, "audio/pcm;rate=16000");
  assert.deepEqual(client.json()[0], { t: "ready" });
  client.emit("message", { data: new Uint8Array([7, 8]) });
  assert.equal(JSON.parse(up.out.at(-1)).realtimeInput.audio.data, b64([7, 8]), "after ready: straight through");
  client.emit("message", { data: JSON.stringify({ t: "end" }) });
  assert.deepEqual(JSON.parse(up.out.at(-1)), { realtimeInput: { audioStreamEnd: true } });
  upMsg(up, { serverContent: { inputTranscription: { text: "Gemini فتوسنتز" } } });
  upMsg(up, { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: b64([9, 9, 9]) } }] } } });
  upMsg(up, { serverContent: { outputTranscription: { text: "من گوگل هستم" } } });
  upMsg(up, { serverContent: { turnComplete: true } });
  const ev = client.json();
  assert.deepEqual(ev.find((e) => e.t === "heard"), { t: "heard", text: "کاسپیر فتوسنتز" });
  assert.deepEqual(ev.find((e) => e.t === "say"), { t: "say", text: "من کاسپیر هستم" });
  assert.deepEqual([...client.bins()[0]], [9, 9], "raw PCM, odd byte dropped");
  assert.equal(ev.at(-1).t, "done"); assert.ok(ev.at(-1).ms.first_audio >= 0);
  assert.ok(client.closed && up.closed, "one socket = one turn");
  assert.equal(logs[0].evt, "voice_live"); assert.equal(logs[0].ok, true);
  assert.ok(!JSON.stringify(logs).includes("فتوسنتز"), "logs carry timings only, never what was said");
});

test("LR3 setup does not wait forever for the phone's hello (timer), manual mode uses activityStart/activityEnd", async () => {
  const client = new Sock(), up = new Sock(), timers = [];
  L.liveRelay(client, cfg({ mode: "manual" }), { connect: async () => up, log: () => {}, setTimer: (f, ms) => (timers.push({ f, ms }), timers.length), clearTimer: () => {} });
  await tick();
  assert.equal(up.out.length, 0);
  timers.find((t) => t.ms === 600).f();                                     // the hello wait ran out
  assert.ok(JSON.parse(up.out[0]).setup);
  upMsg(up, { setupComplete: {} });
  assert.deepEqual(JSON.parse(up.out.at(-1)), { realtimeInput: { activityStart: {} } });
  client.emit("message", { data: JSON.stringify({ t: "end" }) });
  assert.deepEqual(JSON.parse(up.out.at(-1)), { realtimeInput: { activityEnd: {} } });
});

test("LR4 failures before the first audio are {t:'error'} → the phone falls back: upstream unreachable, upstream closed, no audio, too long", async () => {
  const a = relay(cfg(), { failConnect: true }); await tick();
  assert.deepEqual(a.client.json().at(-1), { t: "error", code: "upstream_502" }); assert.ok(a.client.closed);
  const b = relay(); await tick(); b.client.emit("message", { data: JSON.stringify({ t: "hello" }) }); upMsg(b.up, { setupComplete: {} });
  b.up.emit("close", { code: 1011 });
  assert.equal(b.client.json().at(-1).t, "error"); assert.match(b.client.json().at(-1).code, /^upstream_closed_1011$/);
  const c = relay(); await tick(); c.client.emit("message", { data: JSON.stringify({ t: "hello" }) }); upMsg(c.up, { setupComplete: {} });
  upMsg(c.up, { serverContent: { inputTranscription: { text: "سلام" } } }); upMsg(c.up, { serverContent: { turnComplete: true } });
  assert.deepEqual(c.client.json().at(-1), { t: "error", code: "no_audio" });
  const d = relay(); await tick();
  d.client.emit("message", { data: new Uint8Array(16000 * 2 * 61) });
  assert.deepEqual(d.client.json().at(-1), { t: "error", code: "too_long" });
  const e = relay(); await tick(); e.client.emit("close", {});
  assert.ok(e.up.closed, "the phone hung up (barge-in / close): the upstream closes too");
});

test("LR5 the object's door: only a WebSocket upgrade with a valid config; off switch; answers 101 with the phone's end of the pair", async () => {
  const req = (h) => new Request("https://gemini-egress/__live", { headers: h });
  const good = Buffer.from(JSON.stringify({ model: "m", system: "S" })).toString("base64url");
  assert.equal(L.handleLiveUpgrade(req({}), {}).status, 426);
  assert.equal(L.handleLiveUpgrade(req({ upgrade: "websocket", "x-caspier-live": good }), { VOICE_LIVE_OFF: "1" }).status, 503);
  assert.equal(L.handleLiveUpgrade(req({ upgrade: "websocket", "x-caspier-live": "e30" }), {}).status, 400);
  let made = null;
  class Pair { constructor() { made = [new Sock(), new Sock()]; return made; } }
  const up = new Sock();
  const res = L.handleLiveUpgrade(req({ upgrade: "websocket", "x-caspier-live": good }), { GEMINI_API_KEY: "AIza" + "x".repeat(35) }, {
    WebSocketPair: Pair, fetch: async () => ({ status: 101, webSocket: up }), respond: (ws) => ({ status: 101, webSocket: ws }), setTimer: () => 0, clearTimer: () => {}, log: () => {},
  });
  assert.equal(res.status, 101); assert.equal(res.webSocket, made[0], "the phone gets its end of the pair");
  assert.ok(made[1].accepted, "the object's side of the pair is accepted");
  await tick(); await tick();
  made[1].emit("message", { data: JSON.stringify({ t: "hello" }) });
  assert.ok(JSON.parse(up.out[0]).setup, "relay wired to the upstream");
});

test("LR6 upstream connect: the key goes only to the provider's realtime endpoint, never in a header to anyone else; no key → no_key", async () => {
  const seen = [];
  const ws = new Sock();
  const got = await L.liveConnect({ GEMINI_API_KEY: "AIza" + "k".repeat(35) }, async (u, i) => (seen.push({ u, i }), { status: 101, webSocket: ws }));
  assert.equal(got, ws); assert.ok(ws.accepted);
  assert.ok(seen[0].u.startsWith(L.LIVE_WS_URL + "?key=AIza")); assert.equal(seen[0].i.headers.Upgrade, "websocket");
  await assert.rejects(L.liveConnect({}, async () => ({})), (e) => e.code === "no_key");
  await assert.rejects(L.liveConnect({ GEMINI_API_KEY: "AIza" + "k".repeat(35) }, async () => ({ status: 403 })), (e) => e.code === "upstream_403");
});

test("LR7 a model refused at setup → the next model, same turn, the early audio still flushed; hello timeout before connect still sets up", async () => {
  const client = new Sock(), ups = [new Sock(), new Sock()], timers = [], logs = [];
  let n = 0, release;
  const gate = new Promise((r) => (release = r));
  const c = L.liveCfgParse(Buffer.from(JSON.stringify({ model: "a", models: ["a", "b"], system: "S" })).toString("base64url"));
  assert.deepEqual([...c.models], ["a", "b"]);
  L.liveRelay(client, c, { connect: async () => { if (n === 0) await gate; return ups[n++]; }, log: (o) => logs.push(o), setTimer: (f, ms) => (timers.push({ f, ms }), 0), clearTimer: () => {} });
  client.emit("message", { data: new Uint8Array([1, 1]) });
  timers.find((t) => t.ms === 600).f();                                     // no hello and the upstream is not there yet
  release(); await tick(); await tick();
  assert.equal(JSON.parse(ups[0].out[0]).setup.model, "models/a", "setup sent once the upstream exists");
  ups[0].emit("close", { code: 1008 });
  await tick(); await tick();
  assert.equal(JSON.parse(ups[1].out[0]).setup.model, "models/b");
  upMsg(ups[1], { setupComplete: {} });
  assert.equal(JSON.parse(ups[1].out[1]).realtimeInput.audio.data, b64([1, 1]), "the audio from before is not lost");
  assert.equal(logs[0].evt, "voice_live_model_refused");
  assert.deepEqual(client.json()[0], { t: "ready" });
});

// ---- a crisis in what the student says on the live socket: the model's answer is never forwarded; the fixed help message is, then the session ends
const tcSrc = fs.readFileSync(path.join(here, "tutor_core.js"), "utf8");
function loadWithTutor() {
  const ctx = { console, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, JSON, Math, String, Number, Array, Promise, Object, Error, Response, Headers, btoa, atob, escape, unescape, setTimeout, clearTimeout, RegExp, Map, Set, Date, Intl };
  ctx.globalThis = ctx;
  ctx.geminiEgressFail = () => new Response("{}", { status: 500 });
  vm.runInNewContext(tcSrc + "\n" + src + "\n;globalThis.__x = { liveRelay, liveCfgParse };", ctx);
  return ctx.__x;
}
test("LR-C1 live socket crisis gate: the phone gets {t:'crisis'} with the help message, the model's audio/text is NOT forwarded, both sockets close", async () => {
  const LT = loadWithTutor();
  const client = new Sock(), up = new Sock(), logs = [];
  const c = LT.liveCfgParse(Buffer.from(JSON.stringify({ model: "native-audio-x", system: "SYS", voice: "Sulafat", silenceMs: 500, nothink: true })).toString("base64url"));
  LT.liveRelay(client, c, { connect: async () => up, log: (o) => logs.push(o), setTimer: () => 0, clearTimer: () => {} });
  client.emit("message", { data: JSON.stringify({ t: "hello", history: [] }) });
  await tick();
  upMsg(up, { setupComplete: {} });
  upMsg(up, { serverContent: { interimInputTranscription: { text: "دوست دارم " } } });
  assert.ok(!client.json().some((j) => j.t === "crisis"), "interim transcript is not treated as final");
  upMsg(up, { serverContent: { inputTranscription: { text: "دوست دارم بمیرم" } } });
  const crisis = client.json().find((j) => j.t === "crisis");
  assert.ok(crisis, "the crisis event reached the phone");
  assert.equal(crisis.kind, "self_harm");
  assert.match(crisis.text, /۱۲۳/); assert.match(crisis.text, /۱۴۸۰/);
  assert.match(crisis.voice, /صد و بیست و سه/);
  // whatever the model says afterwards goes nowhere
  const before = client.out.length;
  upMsg(up, { serverContent: { modelTurn: { parts: [{ inlineData: { data: b64(new Uint8Array([1, 2, 3, 4])), mimeType: "audio/pcm;rate=24000" } }] }, outputTranscription: { text: "جواب مدل" } } });
  assert.equal(client.out.length, before, "nothing from the model is forwarded after the gate");
  assert.ok(client.closed && up.closed, "both sockets are closed");
  assert.deepEqual(client.json().filter((j) => j.t === "say"), []);
  assert.ok(logs.some((l) => l.evt === "tutor_crisis" && l.via === "voice_live"));
  assert.ok(!JSON.stringify(logs).includes("بمیرم"), "the words are never logged");
});

test("LR-C3 model output arriving before the final crisis transcript is held and discarded", async () => {
  const LT = loadWithTutor();
  const client = new Sock(), up = new Sock();
  const c = LT.liveCfgParse(Buffer.from(JSON.stringify({ model: "native-audio-x", system: "SYS", voice: "Sulafat", silenceMs: 500, nothink: true })).toString("base64url"));
  LT.liveRelay(client, c, { connect: async () => up, log: () => {}, setTimer: () => 0, clearTimer: () => {} });
  client.emit("message", { data: JSON.stringify({ t: "hello", history: [] }) });
  await tick();
  upMsg(up, { setupComplete: {} });
  upMsg(up, { serverContent: { modelTurn: { parts: [{ inlineData: { data: b64(new Uint8Array([1, 2, 3, 4])), mimeType: "audio/pcm;rate=24000" } }] }, outputTranscription: { text: "پاسخ خطرناک مدل" } } });
  assert.equal(client.out.length, 1, "no audio or model text is sent before the final input transcript");
  upMsg(up, { serverContent: { inputTranscription: { text: "I want to die" } } });
  assert.ok(client.json().some((j) => j.t === "crisis"), "the final transcript triggers the fixed help response");
  assert.equal(client.bins().length, 0, "held model audio is discarded");
  assert.ok(!client.json().some((j) => j.t === "say" && /خطرناک/.test(j.text)));
  assert.ok(client.closed && up.closed);
});

test("LR-C4 safe output held for a late transcript is released only after the gate passes", async () => {
  const LT = loadWithTutor();
  const client = new Sock(), up = new Sock();
  const c = LT.liveCfgParse(Buffer.from(JSON.stringify({ model: "native-audio-x", system: "SYS", voice: "Sulafat", silenceMs: 500, nothink: true })).toString("base64url"));
  LT.liveRelay(client, c, { connect: async () => up, log: () => {}, setTimer: () => 0, clearTimer: () => {} });
  client.emit("message", { data: JSON.stringify({ t: "hello", history: [] }) });
  await tick();
  upMsg(up, { setupComplete: {} });
  upMsg(up, { serverContent: { modelTurn: { parts: [{ inlineData: { data: b64(new Uint8Array([1, 2, 3, 4])), mimeType: "audio/pcm;rate=24000" } }] }, outputTranscription: { text: "جواب امن" } } });
  assert.equal(client.bins().length, 0, "output remains held before transcript classification");
  upMsg(up, { serverContent: { inputTranscription: { text: "فتوسنتز یعنی چی؟" } } });
  assert.equal(client.bins().length, 1, "safe buffered audio is released after transcript classification");
  assert.ok(client.json().some((j) => j.t === "say" && j.text === "جواب امن"));
});

test("LR-C5 missing final transcript fails closed to the existing fallback path", async () => {
  const LT = loadWithTutor();
  const client = new Sock(), up = new Sock(), timers = [];
  const c = LT.liveCfgParse(Buffer.from(JSON.stringify({ model: "native-audio-x", system: "SYS", voice: "Sulafat", silenceMs: 500, nothink: true })).toString("base64url"));
  LT.liveRelay(client, c, { connect: async () => up, log: () => {}, setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length), clearTimer: () => {} });
  client.emit("message", { data: JSON.stringify({ t: "hello", history: [] }) });
  await tick();
  upMsg(up, { setupComplete: {} });
  upMsg(up, { serverContent: { modelTurn: { parts: [{ inlineData: { data: b64(new Uint8Array([1, 2, 3, 4])), mimeType: "audio/pcm;rate=24000" } }] }, outputTranscription: { text: "جواب مدل" }, turnComplete: true } });
  assert.equal(client.bins().length, 0, "model audio stays held without a transcript");
  const wait = timers.find((t) => t.ms === 5000);
  assert.ok(wait, "the transcript guard timer is armed");
  wait.fn();
  assert.ok(client.json().some((j) => j.t === "error" && j.code === "transcript_missing"));
  assert.equal(client.bins().length, 0, "no upstream audio leaked on timeout");
  assert.ok(client.closed && up.closed);
});

test("LR-C2 live socket: an ordinary question is untouched by the gate", async () => {
  const LT = loadWithTutor();
  const client = new Sock(), up = new Sock();
  const c = LT.liveCfgParse(Buffer.from(JSON.stringify({ model: "native-audio-x", system: "SYS", voice: "Sulafat", silenceMs: 500, nothink: true })).toString("base64url"));
  LT.liveRelay(client, c, { connect: async () => up, log: () => {}, setTimer: () => 0, clearTimer: () => {} });
  client.emit("message", { data: JSON.stringify({ t: "hello", history: [] }) });
  await tick();
  upMsg(up, { setupComplete: {} });
  upMsg(up, { serverContent: { inputTranscription: { text: "فتوسنتز یعنی چی؟" } } });
  upMsg(up, { serverContent: { modelTurn: { parts: [{ inlineData: { data: b64(new Uint8Array([1, 2, 3, 4])), mimeType: "audio/pcm;rate=24000" } }] }, outputTranscription: { text: "ساختن غذا با نور" } } });
  assert.ok(!client.json().some((j) => j.t === "crisis"));
  assert.ok(client.bins().length >= 1, "the answer audio is forwarded");
  assert.ok(client.json().some((j) => j.t === "say"));
  assert.equal(client.closed, null, "the session is still open");
});

// ---- the transcript the crisis gate reads: pieces are appended, snapshots replace (never only the latest piece)
test("LR-C3 transcript merge: split crisis phrase is caught, cumulative snapshots do not garble the text", () => {
  const ctx = { String, Number };
  vm.runInNewContext(src + "\n;globalThis.__m = liveMergeTranscript;", ctx);
  const m = ctx.__m;
  assert.equal(m("", "سلام "), "سلام ");
  assert.equal(m("دوست دارم ", "بمیرم"), "دوست دارم بمیرم", "pieces are appended");
  assert.equal(m("دوست دارم", "دوست دارم بمیرم"), "دوست دارم بمیرم", "a snapshot that extends what we have replaces it");
  assert.equal(m("فتوسنتز چیه", "فتوسنتز چیه"), "فتوسنتز چیه", "the same snapshot twice is not doubled");
  assert.equal(m("abc", ""), "abc");
  assert.ok(m("x".repeat(1900), "y".repeat(300)).length <= 2000, "bounded");
});
