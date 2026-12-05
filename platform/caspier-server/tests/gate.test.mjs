// The approval gate, tested against the REAL Worker code with a tiny in-memory stand-in for the database (no PostgreSQL needed).
// What must hold: only an approved session ever receives the app; everybody else gets the gate; any doubt (database down,
// garbage cookie, odd paths) means the gate; the private folder is never reachable by URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../worker/worker.mjs';

const APP = '<!doctype html><title>APP-DOCUMENT</title>', GATE = '<!doctype html><title>GATE-DOCUMENT</title>';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const TOKEN = 'T'.repeat(43);                                   // a plausible session token (20..100 chars)

async function world({ settings = { access_mode: 'waitlist' }, sessions = {}, dbDown = false } = {}) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d));
    req.on('end', () => {
      const fn = (req.url.match(/rpc\/([a-z_]+)/) || [])[1]; calls.push(fn);
      if (dbDown) { res.writeHead(500).end('{}'); return; }
      const p = (JSON.parse(b || '{}').p) || {};
      let out = null;
      if (fn === 'settings_all') out = settings;
      if (fn === 'session_get' || fn === 'caspier_session_get') out = sessions[p.token_hash] || null;   /* caspier_session_get = session + the live bot's decision (status) */
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const assetCalls = [];
  const ASSETS = { async fetch(req) {
    const p = decodeURIComponent(new URL(req.url).pathname).replace(/\/{2,}/g, '/'); assetCalls.push(p);   // deliberately generous, like a static host that decodes and collapses slashes
    if (p === '/_private/app.dat') return new Response(APP, { headers: { 'content-type': 'application/octet-stream' } });
    if (p === '/_private/gate.dat') return new Response(GATE, { headers: { 'content-type': 'application/octet-stream' } });
    if (p === '/icons/icon-192.png') return new Response('png', { headers: { 'content-type': 'image/png' } });
    return new Response('not found', { status: 404 });
  } };
  const env = { SUPABASE_URL: 'http://127.0.0.1:' + srv.address().port, SUPABASE_SECRET_KEY: 'sb_secret_test', APP_SECRET: 'gate-test-secret-'.repeat(3), ASSETS };
  const app = createApp({ log: () => {}, settingsTtl: 0 });
  const get = async (path, { cookie, method = 'GET' } = {}) => {
    const h = { 'cf-connecting-ip': '203.0.113.9' }; if (cookie) h.cookie = cookie;
    const r = await app.fetch(new Request('https://app.test' + path, { method, headers: h, redirect: 'manual' }), env);
    return { status: r.status, headers: r.headers, text: await r.text() };
  };
  return { get, calls, assetCalls, close: () => new Promise((r) => srv.close(r)) };
}
const sess = (status, extra) => ({ [sha(TOKEN)]: { session_id: 's1', user_id: 'u1', phone_mask: '0912***1234', created_at: '2026-11-01T00:00:00Z', status, position: 3, tg_linked: true, ...extra } });
const ck = '__Host-sid=' + TOKEN;
const isApp = (r) => r.status === 200 && r.text.includes('APP-DOCUMENT') && r.headers.get('x-caspier-doc') === 'app';
const isGate = (r) => r.status === 200 && r.text.includes('GATE-DOCUMENT') && r.headers.get('x-caspier-doc') === 'gate';

test('a visitor without a session gets the gate — and the database is not even asked', async () => {
  const w = await world(); const r = await w.get('/');
  assert.ok(isGate(r)); assert.equal(w.calls.filter(Boolean).length, 0, 'no cookie → no database call (only the cached maintenance-flag read, which is not an RPC)');
  assert.ok(!w.assetCalls.includes('/_private/app.dat'), 'the app file is never even read');
  await w.close();
});
test('approved → the app; and the response is never cacheable by browsers or proxies', async () => {
  const w = await world({ sessions: sess('approved') }); const r = await w.get('/', { cookie: ck });
  assert.ok(isApp(r)); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.match(r.headers.get('vary') || '', /cookie/i);
  assert.match(r.headers.get('content-type'), /^text\/html/); assert.equal(r.headers.get('x-frame-options'), 'DENY');
  await w.close();
});
test('pending / rejected / suspended → gate (waitlist mode)', async () => {
  for (const st of ['pending', 'rejected', 'suspended']) {
    const w = await world({ sessions: sess(st) }); const r = await w.get('/', { cookie: ck });
    assert.ok(isGate(r), st); assert.ok(!r.text.includes('APP-DOCUMENT'), st); await w.close();
  }
});
test('bridged platform: pending is NEVER approved, not even in OPEN mode (only the live bot decides); rejected/suspended never', async () => {
  let w = await world({ settings: { access_mode: 'open' }, sessions: sess('pending') }); assert.ok(isGate(await w.get('/', { cookie: ck }))); assert.ok(w.calls.includes('caspier_session_get')); assert.ok(!w.calls.includes('session_get')); await w.close();
  for (const st of ['rejected', 'suspended']) { w = await world({ settings: { access_mode: 'open' }, sessions: sess(st) }); assert.ok(isGate(await w.get('/', { cookie: ck })), st); await w.close(); }
});
test('closed mode does not lock out an approved account', async () => {
  const w = await world({ settings: { access_mode: 'closed' }, sessions: sess('approved') }); assert.ok(isApp(await w.get('/', { cookie: ck }))); await w.close();
});
test('FAIL CLOSED: database down, unknown token, garbage cookies → gate', async () => {
  let w = await world({ dbDown: true, sessions: sess('approved') }); assert.ok(isGate(await w.get('/', { cookie: ck }))); await w.close();
  w = await world({ sessions: sess('approved') });
  for (const c of ['__Host-sid=' + 'X'.repeat(43), '__Host-sid=short', '__Host-sid=' + 'A'.repeat(300), 'sid=' + TOKEN, '__Host-sid=', '__Host-sid=%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00%00']) assert.ok(isGate(await w.get('/', { cookie: c })), c.slice(0, 30));
  await w.close();
});
test('FAIL CLOSED: missing configuration (no APP_SECRET / no database settings) → gate, not a crash and never the app', async () => {
  const w = await world({ sessions: sess('approved') }); const app = createApp({ log: () => {} });
  const env = { ASSETS: { fetch: async (rq) => new Response(new URL(rq.url).pathname.includes('app') ? APP : GATE) } };
  const r = await app.fetch(new Request('https://app.test/', { headers: { cookie: ck } }), env); const t = await r.text();
  assert.ok(t.includes('GATE-DOCUMENT')); await w.close();
});
test('the private folder can never be fetched by URL — any spelling', async () => {
  const w = await world({ sessions: sess('approved') });
  for (const p of ['/_private/app.dat', '/_private/gate.dat', '/_private/', '/_private', '/_PRIVATE/app.dat', '/%5Fprivate/app.dat', '/%5fPrivate/app.dat', '//_private/app.dat', '/%2F_private/app.dat', '/x/../_private/app.dat', '/icons/..%2F_private/app.dat', '/a//_private//gate.dat']) {
    const r = await w.get(p, { cookie: ck }); assert.notEqual(r.status, 200, p); assert.ok(!r.text.includes('APP-DOCUMENT') && !r.text.includes('GATE-DOCUMENT'), p);
  }
  await w.close();
});
test('/index.html, /app, /app.html redirect to / (no document is served under a second name)', async () => {
  const w = await world({ sessions: sess('approved') });
  for (const p of ['/index.html', '/app', '/app.html', '/index.html/']) { const r = await w.get(p + '?x=1', { cookie: ck }); assert.equal(r.status, 308, p); assert.equal(r.headers.get('location'), '/?x=1', p); }
  await w.close();
});
test('query strings and a trailing slash do not change the decision; a bad %-escape is a clean 400', async () => {
  const w = await world({ sessions: sess('pending') });
  assert.ok(isGate(await w.get('/?tgWebAppStartParam=abc', { cookie: ck }))); assert.ok(isGate(await w.get('//', { cookie: ck })));
  assert.equal((await w.get('/%E0%A4%A')).status, 400);
  await w.close();
});
test('only GET and HEAD are documents; HEAD carries the same decision without a body', async () => {
  const w = await world({ sessions: sess('approved') });
  assert.equal((await w.get('/', { method: 'POST', cookie: ck })).status, 405); assert.equal((await w.get('/', { method: 'PUT', cookie: ck })).status, 405);
  const h = await w.get('/', { method: 'HEAD', cookie: ck }); assert.equal(h.status, 200); assert.equal(h.headers.get('x-caspier-doc'), 'app'); assert.equal(h.text, '');
  await w.close();
});
test('a user who is approved NOW gets the app on the very next request (and loses it the moment they are suspended)', async () => {
  const sessions = sess('pending'); const w = await world({ sessions });
  assert.ok(isGate(await w.get('/', { cookie: ck })));
  sessions[sha(TOKEN)].status = 'approved'; assert.ok(isApp(await w.get('/', { cookie: ck })));
  sessions[sha(TOKEN)].status = 'suspended'; assert.ok(isGate(await w.get('/', { cookie: ck })));
  await w.close();
});
test('public static files still pass straight through the Worker unchanged', async () => {
  const w = await world(); const r = await w.get('/icons/icon-192.png'); assert.equal(r.status, 200); assert.equal(r.text, 'png');
  await w.close();
});
test('missing document asset → clean 503 JSON, never a half page', async () => {
  const w = await world(); const app = createApp({ log: () => {} });
  const env = { ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const r = await app.fetch(new Request('https://app.test/'), env); assert.equal(r.status, 503); assert.match(r.headers.get('content-type'), /json/);
  await w.close();
});

test('GATE_MODE is gone: no value of it opens the app to guests (no bypass in production)', async () => {
  const w = await world();
  const run = async (mode) => { const app = createApp({ log: () => {}, settingsTtl: 0 }); const env = { SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SECRET_KEY: 'k', APP_SECRET: 'x'.repeat(40), GATE_MODE: mode, ASSETS: { fetch: async (rq) => new Response(new URL(rq.url).pathname.includes('app') ? APP : GATE) } }; return (await (await app.fetch(new Request('https://app.test/'), env)).text()); };
  for (const m of ['off', ' OFF ', '', 'false', '0', 'OFFF', 'no', undefined, 'on']) assert.ok((await run(m)).includes('GATE-DOCUMENT'), String(m));
  await w.close();
});
