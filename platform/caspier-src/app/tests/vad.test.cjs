'use strict';
// vad.js — the live-voice turn detector, driven by synthetic level signals (20 ms frames).
// What must hold: mid-sentence pauses never end a turn; ~1 s of silence does; steady noise, a rising noise floor and short
// clicks never start one; slow talkers get a longer hangover (max 1.4 s); a 60 s turn ends at a pause, not mid-word.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname, '../modules/vad.js'), 'utf8');
function VAD() { const win = { Math, Object }; win.window = win; vm.runInNewContext(src, { window: win, Math, Object }); return win.CaspierVAD; }

const DT = 20;
let seed = 7; function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
/* signal builders: arrays of RMS values, one per frame */
const noise = (ms, lvl = 0.006) => Array.from({ length: Math.round(ms / DT) }, () => lvl * (0.7 + 0.6 * rnd()));
const speech = (ms, lvl = 0.09) => Array.from({ length: Math.round(ms / DT) }, (_, i) => lvl * (0.55 + 0.45 * Math.abs(Math.sin(i * 0.7))) * (0.8 + 0.4 * rnd()));
function run(v, frames) { const evs = []; let t = 0; for (const r of frames) { t += DT; const e = v.push(r, DT); if (e) evs.push({ ...e, t }); } return evs; }
const types = (evs) => evs.map((e) => e.type);

test('V1 a plain sentence: onset → start → end after ~1 s of silence', () => {
  const v = VAD().create();
  const evs = run(v, [...noise(1500), ...speech(2000), ...noise(1500)]);
  assert.deepEqual(types(evs), ['onset', 'start', 'end']);
  const end = evs[2];
  assert.equal(end.reason, 'silence');
  assert.ok(end.t >= 1500 + 2000 + 1000 && end.t <= 1500 + 2000 + 1100, 'ends ~1000 ms after the last voiced frame, got ' + end.t);
  assert.ok(Math.abs(end.durationMs - 2000) <= 60, 'turn length ≈ speech length');
});

test('V2 mid-sentence pauses (300–900 ms) never end the turn', () => {
  const v = VAD().create();
  const frames = [...noise(1000), ...speech(1200), ...noise(600), ...speech(800), ...noise(900), ...speech(700), ...noise(450), ...speech(500), ...noise(1300)];
  const evs = run(v, frames);
  assert.deepEqual(types(evs), ['onset', 'start', 'end'], 'exactly one turn');
  assert.equal(evs[2].pauses, 3);
});

test('V3 steady background noise (even loud, e.g. a fan) never starts a turn', () => {
  const v = VAD().create();
  assert.deepEqual(run(v, noise(8000, 0.004)), []);
  const w = VAD().create();
  assert.deepEqual(types(run(w, noise(10000, 0.03))).filter((t) => t !== 'onset' && t !== 'cancel'), [], 'loud fan: no start/end');
  assert.ok(w.floor > 0.02, 'floor adapted up to the fan, got ' + w.floor);
});

test('V3b a fan switched on mid-session: dropped as noise (cancel), never sent as a turn', () => {
  const v = VAD().create();
  const hum = Array.from({ length: 300 }, () => 0.05 * (0.95 + 0.1 * rnd()));   // 6 s of steady hum
  const t = types(run(v, [...noise(1500), ...hum, ...noise(500, 0.05)]));
  assert.ok(!t.includes('end'), t.join(','));
  assert.ok(t.includes('cancel'));
  const after = run(v, [...speech(1500, 0.25), ...Array.from({ length: 100 }, () => 0.05)]);
  assert.deepEqual(types(after).filter((x) => x !== 'cancel'), ['onset', 'start', 'end'], 'speech over the hum still works');
});

test('V4 slowly rising noise is learned as the floor, not taken for speech', () => {
  const v = VAD().create();
  const frames = Array.from({ length: 600 }, (_, i) => 0.004 + i * 0.00004);   // 12 s ramp 0.004 → 0.028
  assert.ok(!types(run(v, frames)).includes('start'));
});

test('V5 clicks, taps and coughs shorter than 300 ms are cancelled, never sent', () => {
  const v = VAD().create();
  const frames = [...noise(1000), ...speech(80, 0.3), ...noise(700), ...speech(200, 0.15), ...noise(700), ...speech(40, 0.5), ...noise(1000)];
  const t = types(run(v, frames));
  assert.ok(!t.includes('start') && !t.includes('end'), t.join(','));
  assert.equal(t.filter((x) => x === 'cancel').length, 3);
});

test('V6 speech over noise is still detected after the floor adapted to the noise', () => {
  const v = VAD().create();
  const evs = run(v, [...noise(4000, 0.02), ...speech(1500, 0.12), ...noise(1500, 0.02)]);
  assert.deepEqual(types(evs).filter((t) => t !== 'cancel'), ['onset', 'start', 'end']);
});

test('V7 a user who pauses long mid-sentence gets a longer hangover (adapts up to 1400 ms, never beyond)', () => {
  const v = VAD().create();
  assert.equal(v.hangover, 1000);
  // pauses of 750–950 ms followed by more speech: near-misses
  const turn = [...speech(900), ...noise(800), ...speech(700), ...noise(900), ...speech(600), ...noise(950), ...speech(600), ...noise(1600)];
  run(v, [...noise(1000), ...turn, ...turn, ...turn, ...turn]);
  assert.ok(v.hangover > 1000, 'adapted: ' + v.hangover);
  assert.ok(v.hangover <= 1400);
  // now a 1100 ms pause no longer ends the turn
  const evs = run(v, [...noise(1000), ...speech(800), ...noise(1100), ...speech(800), ...noise(1800)]);
  assert.deepEqual(types(evs), ['onset', 'start', 'end'], 'the 1.1 s pause stayed inside the turn');
});

test('V8 resuming right after an end (we cut the user) makes the next turns more patient', () => {
  const v = VAD().create();
  run(v, [...noise(1000), ...speech(1000), ...noise(1050), ...speech(800), ...noise(1500)]);
  assert.ok(v.hangover >= 1200, 'bumped: ' + v.hangover);
});

test('V9 a 60 s monologue is closed at the next short pause after 60 s — not mid-word', () => {
  const v = VAD().create();
  const long = []; for (let i = 0; i < 40; i++) long.push(...speech(1500), ...noise(240));   // ≈ 69 s, a 240 ms breath every 1.5 s
  const evs = run(v, [...noise(500), ...long]);
  const end = evs.find((e) => e.type === 'end');
  assert.ok(end && end.reason === 'max', 'ended by length');
  assert.ok(end.durationMs >= 60000 && end.durationMs <= 62600, 'at ' + end.durationMs);
  // the frame that ended it was quiet (a pause), i.e. no word was cut
  const at = Math.round(end.t / DT) - 1, frames = [...noise(500), ...long];
  assert.ok(frames[at] < 0.03, 'ended on a quiet frame');
});

test('V10 no pause at all: hard stop at 60 s + grace', () => {
  const v = VAD().create();
  const evs = run(v, [...noise(500), ...speech(70000)]);
  const end = evs.find((e) => e.type === 'end');
  assert.equal(end.reason, 'max'); assert.ok(end.durationMs <= 62600);
});

test('V11 barge-in: during playback Caspier\'s own echo does not start a turn, the user\'s real voice does', () => {
  const v = VAD().create();
  run(v, noise(1500));
  v.setPlayback(true);
  const echo = run(v, noise(3000, 0.022));               // residual echo of the reply
  assert.ok(!types(echo).includes('start'), 'echo ignored');
  const user = run(v, speech(600, 0.2));
  assert.ok(types(user).includes('start'), 'user barges in');
});

test('V12 the floor never adapts while Caspier talks, and norm() stays in 0..1', () => {
  const v = VAD().create();
  run(v, noise(2000)); const f = v.floor;
  v.setPlayback(true); run(v, noise(3000, 0.05)); assert.equal(v.floor, f);
  v.setPlayback(false);
  for (const r of [0, 0.001, 0.05, 0.5, 2]) { const n = v.norm(r); assert.ok(n >= 0 && n <= 1); }
});

test('V13 options are validated: unknown keys ignored, rms() of a frame', () => {
  const VADm = VAD(); const v = VADm.create({ hangoverMs: 1200, bogus: 1 });
  assert.equal(v.hangover, 1200); assert.equal(v.opts.bogus, undefined);
  assert.ok(Math.abs(VADm.rms(new Float32Array([0.5, -0.5, 0.5, -0.5])) - 0.5) < 1e-6);
});
