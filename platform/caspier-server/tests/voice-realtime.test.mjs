// Realtime live voice, platform side (parts/56-voice-live.mjs), no database: single-use tickets, the relay config, the switches.
// Run: node --test tests/voice-realtime.test.mjs   (after node tools/build-worker.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { vlTicket, vlVerify, vlConfig, vlOn, vlModel, vlSilence, VL_MODEL_DEFAULT } from '../worker/worker.mjs';

const ENV = { APP_SECRET: 's'.repeat(40), GEMINI_EGRESS: { get() {}, idFromName() {} } };

test('VR1 ticket: verifies once, carries only the account id, expires, any tampering refused, other secret refused', async () => {
  const t0 = 1_800_000_000_000;
  const t = await vlTicket(ENV, 'a1b2-c3', t0);
  assert.match(t, /^a1b2-c3\.\d+\.[A-Za-z0-9_-]+\.[0-9a-f]{64}$/);
  assert.deepEqual(await vlVerify(ENV, t, t0 + 1000), { ok: true, uid: 'a1b2-c3' });
  assert.equal((await vlVerify(ENV, t, t0 + 2000)).code, 'used', 'single use');
  const t2 = await vlTicket(ENV, 'u', t0);
  assert.equal((await vlVerify(ENV, t2, t0 + 46_000)).code, 'expired');
  const t3 = await vlTicket(ENV, 'u', t0);
  assert.equal((await vlVerify(ENV, t3.replace(/^u\./, 'v.'), t0)).code, 'bad_ticket');
  assert.equal((await vlVerify({ ...ENV, APP_SECRET: 'z'.repeat(40) }, t3, t0)).code, 'bad_ticket');
  for (const junk of ['', null, 'x', 'a.b.c.d', '<script>']) assert.equal((await vlVerify(ENV, junk, t0)).ok, false);
});

test('VR2 relay config: model / silence / mode switches, thinking off by default, no key, brand-only system prompt passed through', () => {
  const dec = (s) => JSON.parse(Buffer.from(s, 'base64url').toString());
  const c = dec(vlConfig(ENV, 'تو «کاسپیر» هستی', 'app'));
  assert.deepEqual(c, { model: VL_MODEL_DEFAULT, models: [VL_MODEL_DEFAULT, VL_MODEL_DEFAULT, 'gemini-4-live'], voice: 'Sulafat', system: 'تو «کاسپیر» هستی', silenceMs: 450, mode: 'auto', nothink: false, tag: 'app' });
  assert.equal(VL_MODEL_DEFAULT, 'gemini-3.1-flash-live-preview', 'the fastest realtime model measured');
  const d = dec(vlConfig({ ...ENV, AI_LIVE_MODEL: 'other-live', VOICE_LIVE_SILENCE_MS: '9000', VOICE_LIVE_MODE: 'manual', VOICE_LIVE_NOTHINK: '1', AI_TTS_VOICE: 'Kore', GEMINI_API_KEY: 'AIzaSECRET' }, 'S'));
  assert.equal(d.model, 'other-live'); assert.deepEqual(d.models, ['other-live', VL_MODEL_DEFAULT, 'gemini-4-live'], 'the shipped models stay as fallbacks');
  assert.equal(d.silenceMs, 1500); assert.equal(d.mode, 'manual'); assert.equal(d.nothink, true); assert.equal(d.voice, 'Kore');
  assert.ok(!JSON.stringify(d).includes('AIza'), 'the key never rides in the config');
  assert.equal(vlModel({ AI_LIVE_MODEL: '../../x' }), VL_MODEL_DEFAULT); assert.equal(vlSilence({ VOICE_LIVE_SILENCE_MS: '10' }), 200);
});

test('VR3 switches: needs the egress object binding + app secret; VOICE_LIVE_OFF=1 / GEMINI_EGRESS_OFF=1 turn it off (the phone keeps the turn paths)', () => {
  assert.equal(vlOn(ENV), true);
  assert.equal(vlOn({ ...ENV, VOICE_LIVE_OFF: '1' }), false);
  assert.equal(vlOn({ ...ENV, GEMINI_EGRESS_OFF: '1' }), false);
  assert.equal(vlOn({ APP_SECRET: ENV.APP_SECRET }), false);
  assert.equal(vlOn({ ...ENV, APP_SECRET: 'short' }), false);
  assert.equal(vlOn(null), false);
});
