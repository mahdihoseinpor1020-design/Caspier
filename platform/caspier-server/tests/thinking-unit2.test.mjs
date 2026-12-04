// Thinking models eat maxOutputTokens: every platform Gemini call sends thinkingConfig, rejected configs are retried
// without it, and an empty MAX_TOKENS answer is retried once with thinkingBudget 0 and a larger cap.
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { geminiFetch } from '../worker/worker.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const URL_OK = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent';
const env = { GEMINI_EGRESS_OFF: '1' };
const ok = (text = 'سلام') => Response.json({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] });
const mock = (fn) => { const bodies = []; const f = async (u, init) => { const b = JSON.parse(init.body); bodies.push(b); return fn(b, bodies.length); }; f.bodies = bodies; return f; };
const init = (gc) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contents: [], generationConfig: gc }) });

test('MAX_TOKENS with no text → retried once with thinkingBudget 0 and twice the cap', async () => {
  const f = mock((b, n) => (n === 1 ? Response.json({ candidates: [{ content: { role: 'model' }, finishReason: 'MAX_TOKENS' }] }) : ok()));
  const r = await geminiFetch(env, f, URL_OK, init({ maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 512 } }));
  assert.equal(r.status, 200); assert.equal((await r.json()).candidates[0].content.parts[0].text, 'سلام');
  assert.equal(f.bodies.length, 2);
  assert.deepEqual(f.bodies[1].generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.equal(f.bodies[1].generationConfig.maxOutputTokens, 2048);
});
test('the MAX_TOKENS retry happens only once', async () => {
  const f = mock(() => Response.json({ candidates: [{ content: {}, finishReason: 'MAX_TOKENS' }] }));
  const r = await geminiFetch(env, f, URL_OK, init({ maxOutputTokens: 500 }));
  assert.equal(r.status, 200); assert.equal(f.bodies.length, 2);
});
test('a function call is a real answer (no retry)', async () => {
  const f = mock(() => Response.json({ candidates: [{ content: { parts: [{ functionCall: { name: 'x', args: {} } }] }, finishReason: 'MAX_TOKENS' }] }));
  await geminiFetch(env, f, URL_OK, init({ maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } }));
  assert.equal(f.bodies.length, 1);
});
test('400 INVALID_ARGUMENT with thinkingConfig → once more without it; key / region errors are not retried', async () => {
  const f = mock((b) => (b.generationConfig.thinkingConfig ? Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Budget 0 is invalid. This model only works in thinking mode.' } }, { status: 400 }) : ok()));
  const r = await geminiFetch(env, f, URL_OK, init({ maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } }));
  assert.equal(r.status, 200); assert.equal(f.bodies.length, 2); assert.equal(f.bodies[1].generationConfig.thinkingConfig, undefined);
  const k = mock(() => Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } }, { status: 400 }));
  assert.equal((await geminiFetch(env, k, URL_OK, init({ thinkingConfig: { thinkingBudget: 0 } }))).status, 400); assert.equal(k.bodies.length, 1);
});
test('every platform Gemini text call sends thinkingConfig; chat cap ≥ 1024', () => {
  const src = ['worker/worker.src.mjs', 'worker/parts/55-caspier.mjs', 'worker/parts/56-egress.mjs', 'worker/parts/57-learn.mjs'].map((p) => fs.readFileSync(path.join(here, '..', p), 'utf8')).join('\n');
  const chat = /generationConfig: \{ maxOutputTokens: (\d+), temperature: 0\.4, thinkingConfig: \{ thinkingBudget: 0 \} \}/.exec(src);
  assert.ok(chat && +chat[1] >= 1024, 'chat sends thinkingBudget 0 with ≥1024 tokens');
  assert.match(src, /maxOutputTokens: 1536, temperature: 0\.4, responseMimeType: 'application\/json', thinkingConfig: \{ thinkingBudget: 0 \}/, 'voice');
  assert.match(src, /LEARN_GEN_SCHEMA, maxTokens: \d+, temperature: 0\.7, thinkingBudget: 512/, 'question generation: small budget');
  assert.equal((src.match(/LEARN_VERIFY_SCHEMA, maxTokens: \d+, temperature: 0, thinkingBudget: 0/g) || []).length, 2, 'verify: no thinking');
});

test('live voice defaults: voice 15/day (premium 60), speech 15/day (premium 60); the admin env still overrides', async () => {
  const { cfg } = await import('../worker/worker.mjs');
  const c = cfg({});
  assert.equal(c.voiceUser, 15); assert.equal(c.voicePremium, 60); assert.equal(c.ttsDaily, 15); assert.equal(c.ttsPremium, 60);
  const o = cfg({ AI_VOICE_DAILY: '3', AI_VOICE_PREMIUM_DAILY: '9', AI_TTS_DAILY: '4', AI_TTS_PREMIUM_DAILY: '8' });
  assert.deepEqual([o.voiceUser, o.voicePremium, o.ttsDaily, o.ttsPremium], [3, 9, 4, 8]);
});
