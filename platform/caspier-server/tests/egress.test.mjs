// Gemini US egress client of the platform (no database): Durable Object binding, signed endpoint, fallbacks,
// model 404 fallback, error mapping and the /api/health?ai=1 probe. Run: node --test tests/egress.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import crypto from 'node:crypto';
import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { brandSafe, AI_IDENTITY, geminiFetch, egressMode, egressErrorInfo, egressIsRegion, geminiError, createApp, geminiVoice } from '../worker/worker.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const bot = await import(pathToFileURL(path.resolve(here, '../../../cloudflare_workers/2_bot_worker/index.js')).href + '?platform-egress');
const KEY = 'AIza' + 'p'.repeat(35), BOT_KEY = 'AIza' + 'b'.repeat(35), APP_SECRET = 'a'.repeat(48);
const URL_OK = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent';
const okJson = (text = 'pong') => Response.json({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] });

function sqlState() {
  const db = new DatabaseSync(':memory:');
  return { storage: { sql: { exec(q, ...p) { if (/^\s*create/i.test(q)) { db.exec(q); return []; } const st = db.prepare(q); if (/^\s*select/i.test(q)) return st.all(...p); st.run(...p); return []; } } } };
}
/* fake DO namespace hosting the real GeminiEgress class of the bot (env = the bot's env) */
function fakeNs(botEnv, { fail = false } = {}) {
  const objs = new Map(), gets = [];
  return { gets, idFromName: (n) => 'id:' + n,
    get(id, opts) { gets.push({ id, opts }); if (!objs.has(id)) objs.set(id, new bot.GeminiEgress(sqlState(), botEnv));
      const o = objs.get(id); return { fetch: async (i, init) => { if (fail) throw new Error('unreachable'); return o.fetch(i instanceof Request ? i : new Request(i, init)); } }; } };
}
/* global fetch = what the Durable Object (bot side) sees; the platform's own direct calls go through `direct` */
let googleSeen = [];
let google = () => okJson('from-egress');
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === 'string' ? input : input.url);
  if (u.hostname === 'www.cloudflare.com') return new Response('colo=LAX\nloc=US\n');
  googleSeen.push({ url: u.href, key: new Headers(init.headers).get('x-goog-api-key') });
  return google(u);
};
function directMock(fn = () => okJson('from-direct')) {
  const calls = [];
  const f = async (url, init = {}) => { calls.push({ url: String(url), init }); return fn(new URL(String(url)), init); };
  f.calls = calls; return f;
}
const init = (body = '{"contents":[]}') => ({ method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY }, body });

test('E1 mode selection: binding > signed endpoint > direct; GEMINI_EGRESS_OFF wins', () => {
  assert.equal(egressMode({}), 'direct');
  assert.equal(egressMode({ GEMINI_EGRESS: fakeNs({}) }), 'durable_object');
  assert.equal(egressMode({ GEMINI_EGRESS_URL: 'https://caspier.example.workers.dev', APP_SECRET }), 'signed_endpoint');
  assert.equal(egressMode({ GEMINI_EGRESS_URL: 'http://insecure.example', APP_SECRET }), 'direct');
  assert.equal(egressMode({ GEMINI_EGRESS_URL: 'https://x.example', APP_SECRET: 'short' }), 'direct');
  assert.equal(egressMode({ GEMINI_EGRESS: fakeNs({}), GEMINI_EGRESS_OFF: '1' }), 'direct');
});

test('E2 binding: the call goes through the wnam object, which attaches the BOT key; the platform key never leaves', async () => {
  googleSeen = []; google = () => okJson('from-egress');
  const ns = fakeNs({ GEMINI_API_KEY: BOT_KEY });
  const direct = directMock();
  const r = await geminiFetch({ GEMINI_EGRESS: ns }, direct, URL_OK, init());
  assert.equal(r.status, 200); assert.match(await r.text(), /from-egress/);
  assert.equal(direct.calls.length, 0);
  assert.equal(googleSeen.length, 1); assert.equal(googleSeen[0].key, BOT_KEY);
  assert.ok(ns.gets.every((g) => g.opts && g.opts.locationHint === 'wnam' && /^id:gemini-wnam-v1-[0-3]$/.test(g.id)));
});

test('E3 fallbacks: unreachable object, object without key, region-blocked object → direct; other hosts never proxied', async () => {
  let direct = directMock();
  let r = await geminiFetch({ GEMINI_EGRESS: fakeNs({ GEMINI_API_KEY: BOT_KEY }, { fail: true }) }, direct, URL_OK, init());
  assert.match(await r.text(), /from-direct/); assert.equal(direct.calls[0].init.headers['x-goog-api-key'], KEY);
  direct = directMock();
  r = await geminiFetch({ GEMINI_EGRESS: fakeNs({}) }, direct, URL_OK, init());
  assert.match(await r.text(), /from-direct/, 'object has no key → direct with the platform key');
  google = () => Response.json({ error: { code: 400, status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' } }, { status: 400 });
  direct = directMock();
  r = await geminiFetch({ GEMINI_EGRESS: fakeNs({ GEMINI_API_KEY: BOT_KEY }) }, direct, URL_OK, init());
  assert.match(await r.text(), /from-direct/, 'region answer from the object → one direct try');
  direct = directMock(() => Response.json({ error: { status: 'FAILED_PRECONDITION', message: 'User location is not supported' } }, { status: 400 }));
  r = await geminiFetch({ GEMINI_EGRESS: fakeNs({ GEMINI_API_KEY: BOT_KEY }) }, direct, URL_OK, init());
  assert.equal(await geminiError(r), 'region', 'still mapped to the Persian region message');
  google = () => okJson('from-egress');
  direct = directMock(); const ns = fakeNs({ GEMINI_API_KEY: BOT_KEY });
  await geminiFetch({ GEMINI_EGRESS: ns }, direct, 'https://api.telegram.org/botX/sendMessage', init());
  await geminiFetch({ GEMINI_EGRESS: ns }, direct, 'https://generativelanguage.googleapis.com/v1beta/files', init());
  assert.equal(direct.calls.length, 2); assert.equal(ns.gets.length, 0);
});

test('E4 signed endpoint: the platform signature is accepted by the bot; a replay of it is refused', async () => {
  googleSeen = []; google = () => okJson('via-endpoint');
  const derived = crypto.createHmac('sha256', APP_SECRET).update('caspier-gemini-egress-v1').digest('hex');
  const botEnv = { GEMINI_API_KEY: BOT_KEY, GEMINI_EGRESS_SECRET: derived };
  botEnv.GEMINI_EGRESS = fakeNs(botEnv);
  const sent = [];
  const direct = async (url, i = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'caspier.example.workers.dev') { sent.push({ url: String(url), i }); return bot.default.fetch(new Request(String(url), i), botEnv, { waitUntil() {} }); }
    return okJson('from-direct');
  };
  const env = { GEMINI_EGRESS_URL: 'https://caspier.example.workers.dev/', APP_SECRET };
  const r = await geminiFetch(env, direct, URL_OK, init());
  assert.match(await r.text(), /via-endpoint/);
  assert.equal(sent.length, 1); assert.equal(sent[0].i.headers['x-goog-api-key'], undefined, 'no key sent to the endpoint');
  assert.match(sent[0].url, /\/internal\/upstream\/v1beta\/models\/gemini-flash-latest:generateContent$/);
  const replay = await bot.default.fetch(new Request(sent[0].url, sent[0].i), botEnv, { waitUntil() {} });
  assert.equal(replay.status, 401);
  /* wrong shared secret → refused by the bot → the platform goes direct */
  const r2 = await geminiFetch({ ...env, APP_SECRET: 'z'.repeat(48) }, direct, URL_OK, init());
  assert.match(await r2.text(), /from-direct/);
});

test('E5 model 404 → gemini-2.5-flash, then gemini-2.0-flash; TTS models are never swapped', async () => {
  google = (u) => (/gemini-(old-alias|3\.6-flash|3\.5-flash-lite|4-hydrogen)/.test(u.pathname) ? Response.json({ error: { code: 404, status: 'NOT_FOUND', message: 'not found' } }, { status: 404 }) : okJson('2.0'));
  const ns = fakeNs({ GEMINI_API_KEY: BOT_KEY }); googleSeen = [];
  const r = await geminiFetch({ GEMINI_EGRESS: ns }, directMock(), URL_OK.replace('gemini-flash-latest', 'gemini-old-alias'), init());
  assert.equal(r.status, 200); assert.match(await r.text(), /2\.0/);
  assert.deepEqual(googleSeen.map((g) => g.url.split('/models/')[1].split(':')[0]), ['gemini-old-alias', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
  googleSeen = [];
  await geminiFetch({ GEMINI_EGRESS: ns }, directMock(), URL_OK.replace('gemini-flash-latest', 'gemini-old-alias'), init());
  assert.equal(googleSeen.length, 1, 'the working fallback is remembered');
  google = () => Response.json({ error: { code: 404, status: 'NOT_FOUND', message: 'nf' } }, { status: 404 }); googleSeen = [];
  const t = await geminiFetch({ GEMINI_EGRESS: ns }, directMock(), URL_OK.replace('gemini-flash-latest', 'gemini-2.5-flash-preview-tts'), init());
  assert.equal(t.status, 404); assert.equal(googleSeen.length, 2, 'TTS falls back only to the current TTS model');
  google = () => okJson('from-egress');
});

test('E5b overloaded model (503/429) moves on to the next model and is not remembered', async () => {
  google = (u) => (u.pathname.includes('gemini-flash-latest') ? Response.json({ error: { code: 503, status: 'UNAVAILABLE', message: 'high demand' } }, { status: 503 }) : okJson('ok-fallback'));
  const ns = fakeNs({ GEMINI_API_KEY: BOT_KEY }); googleSeen = [];
  const r = await geminiFetch({ GEMINI_EGRESS: ns }, directMock(), URL_OK, init());
  assert.equal(r.status, 200); assert.match(await r.text(), /ok-fallback/);
  assert.deepEqual(googleSeen.map((g) => g.url.split('/models/')[1].split(':')[0]), ['gemini-flash-latest', 'gemini-3.6-flash']);
  google = () => okJson('back'); googleSeen = [];
  await geminiFetch({ GEMINI_EGRESS: ns }, directMock(), URL_OK, init());
  assert.equal(googleSeen[0].url.split('/models/')[1].split(':')[0], 'gemini-flash-latest', 'busy is temporary: the configured model is tried first again');
  google = () => okJson('from-egress');
});

test('E6 error details: Google status word + redacted reason; broadened region detection', () => {
  const i = egressErrorInfo(400, JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid: ' + KEY + ' see https://x?key=' + KEY } }));
  assert.equal(i.status, 'INVALID_ARGUMENT'); assert.ok(!i.message.includes(KEY)); assert.ok(i.message.length <= 120);
  assert.ok(egressIsRegion('{"error":{"status":"FAILED_PRECONDITION","message":"This region is unavailable"}}'));
  assert.ok(egressIsRegion('User location is not supported for the API use.'));
  assert.ok(!egressIsRegion('{"error":{"status":"FAILED_PRECONDITION","message":"Billing must be enabled"}}'));
});

test('E7 /api/health?ai=1 probes Gemini through the object and returns only diagnostics', async () => {
  google = (u) => (u.pathname.includes('gemini-flash-latest') ? Response.json({ error: { code: 404, status: 'NOT_FOUND', message: 'models/gemini-flash-latest is not found' } }, { status: 404 }) : okJson('pong'));
  const app = createApp({ fetch: directMock(), log: () => {} });
  const env = { GEMINI_API_KEY: KEY, ENGINEER_TOKEN: 'e'.repeat(32), GEMINI_EGRESS: fakeNs({ GEMINI_API_KEY: BOT_KEY }) };
  const pub = await (await app.fetch(new Request('https://platform.test/api/health?ai=1'), env, { waitUntil() {} })).json();
  assert.equal(pub.ai, undefined, 'the paid probe needs the engineer header'); assert.equal(pub.config.upstreamEgress, undefined, 'no provider/egress details in public');
  const res = await app.fetch(new Request('https://platform.test/api/health?ai=1', { headers: { 'x-caspier-engineer': 'e'.repeat(32) } }), env, { waitUntil() {} });
  const j = await res.json();
  assert.equal(j.config.upstreamEgress, 'durable_object');
  assert.equal(j.ai.ok, true); assert.equal(j.ai.via, 'egress'); assert.equal(j.ai.proxy_colo, 'LAX');
  assert.equal(j.ai.model_used, 'gemini-3.6-flash'); assert.equal(j.ai.upstream_http_status, 200); assert.equal(j.ai.has_text, true);
  assert.ok(!JSON.stringify(j).includes(KEY) && !JSON.stringify(j).includes(BOT_KEY));
  const plain = await (await app.fetch(new Request('https://platform.test/api/health'), env, { waitUntil() {} })).json();
  assert.equal(plain.ai, undefined, 'no Gemini call without ?ai=1');
  google = () => okJson('from-egress');
});

test('E8 voice goes through the object too (any Gemini call site uses geminiFetch)', async () => {
  googleSeen = []; google = () => okJson(JSON.stringify({ transcript: 't', answer: 'a' }));
  const ns = fakeNs({ GEMINI_API_KEY: BOT_KEY }); const direct = directMock();
  const out = await geminiVoice({ env: { GEMINI_API_KEY: KEY, GEMINI_EGRESS: ns }, fetchImpl: direct, system: 's', mime: 'audio/ogg', b64: 'AAAA' });
  assert.equal(out.ok, true); assert.equal(out.answer, 'a'); assert.equal(direct.calls.length, 0); assert.equal(googleSeen[0].key, BOT_KEY);
});

test('E9 Pages config: the downloaded settings are kept and the GEMINI_EGRESS binding (script caspier) is added', async () => {
  const { spawnSync } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcfg-'));
  const tool = path.resolve(here, '../tools/pages-egress-config.py');
  const run = (toml) => { fs.writeFileSync(path.join(dir, 'w.toml'), toml); return spawnSync('python3', [tool, path.join(dir, 'w.toml'), 'caspier-platform'], { encoding: 'utf8' }); };
  let r = run('name = "x"\ncompatibility_date = "2026-12-02"\ncompatibility_flags = ["nodejs_compat"]\n[vars]\nAI_MODEL = "gemini-2.5-flash"\n[env.preview.vars]\nAI_MODEL = "p"\n');
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.name, 'caspier-platform'); assert.equal(j.pages_build_output_dir, './dist'); assert.equal(j.compatibility_date, '2026-12-02');
  assert.deepEqual(j.compatibility_flags, ['nodejs_compat']); assert.equal(j.vars.AI_MODEL, 'gemini-2.5-flash');
  assert.deepEqual(j.durable_objects.bindings, [{ name: 'GEMINI_EGRESS', class_name: 'GeminiEgress', script_name: 'caspier' }]);
  assert.deepEqual(j.env.preview.durable_objects.bindings[0].class_name, 'GeminiEgress');
  r = run('name = "x"\n');
  assert.equal(r.status, 2, 'no compatibility date → refuse (deploy as before)');
  r = run('not = [valid');
  assert.equal(r.status, 2);
});

test('E10 owner rule: users only see «کاسپیر» — identity prompt, answer filter, no provider name in Persian error texts', async () => {
  assert.match(AI_IDENTITY, /کاسپیر/); assert.ok(!/gemini|google|گوگل/i.test(AI_IDENTITY));
  const out = brandSafe('من Gemini 2.5 Flash هستم، یک مدل از Google DeepMind. جمنای ساخت گوگل است. gemini-flash-latest');
  assert.ok(!/gemini|google|deepmind|گوگل|جمنای/i.test(out), out); assert.match(out, /کاسپیر/);
  assert.equal(brandSafe('میتوز تقسیم برابر است.'), 'میتوز تقسیم برابر است.');
  const src = (await import('node:fs')).readFileSync(path.resolve(here, '../worker/worker.mjs'), 'utf8');
  const msgs = /const AI_MSG = \{([\s\S]*?)\};/.exec(src)[1];
  assert.ok(!/gemini|google|گوگل|جمنای/i.test(msgs), 'AI_MSG names no provider');
});

test('E11 caspier-app Worker config: the generated egress config is wrangler.app.toml + the GeminiEgress binding (script caspier)', async () => {
  const { spawnSync } = await import('node:child_process'); const fs = await import('node:fs');
  const r = spawnSync('node', [path.resolve(here, '../tools/app-egress-config.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const base = fs.readFileSync(path.resolve(here, '../wrangler.app.toml'), 'utf8');
  const out = fs.readFileSync(path.resolve(here, '../wrangler.app.egress.toml'), 'utf8');
  assert.ok(out.startsWith(base.trimEnd()), 'everything of wrangler.app.toml is kept');
  assert.match(out, /\[\[durable_objects\.bindings\]\]\nname = "GEMINI_EGRESS"\nclass_name = "GeminiEgress"\nscript_name = "caspier"\n$/);
  assert.ok(!/GEMINI_EGRESS/.test(base), 'the committed config has no binding (valid before the bot exports the class)');
  fs.rmSync(path.resolve(here, '../wrangler.app.egress.toml'));
});
