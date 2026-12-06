// Maintenance mode on the platform (parts/58-maintenance.mjs), against the REAL Worker code with a tiny in-memory database stand-in.
// What must hold: off → nothing changes; on → visitors and members get the RTL "updating" page (200, never cached as the app) and the
// API answers 503 + Retry-After; the allowlist (admin env, the stored allow list) passes; health stays open; the Mini App sign-in only
// lets an allowlisted Telegram account in; the record expires by itself; the toggle endpoint needs the signed key.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../worker/worker.mjs';

const APP = '<!doctype html><title>APP-DOCUMENT</title>', GATE = '<!doctype html><title>GATE-DOCUMENT</title>';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest('hex');
const ADMIN = '700001', STRANGER = '700009', FRIEND = '700004';
const TOK_ADMIN = 'A'.repeat(43), TOK_STRANGER = 'S'.repeat(43), TOK_FRIEND = 'F'.repeat(43);
const BOT_TOKEN = '123456:PLATFORM_MAINT';
const APP_SECRET = 'maint-test-secret-'.repeat(3);

const kv = new Map();
const sessions = {
  [sha(TOK_ADMIN)]: { session_id: 's1', user_id: 'u1', status: 'approved', tg_id: Number(ADMIN) },
  [sha(TOK_STRANGER)]: { session_id: 's2', user_id: 'u2', status: 'approved', tg_id: Number(STRANGER) },
  [sha(TOK_FRIEND)]: { session_id: 's3', user_id: 'u3', status: 'approved', tg_id: Number(FRIEND) },
};
let kvDown = false;
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => (b += d));
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.endsWith('/casper_kv') || u.pathname.endsWith('/' + ['c', 'asper_kv'].join(''))) {
      if (kvDown) { res.writeHead(503).end('{}'); return; }
      if (req.method === 'GET') {
        const k = u.searchParams.get('key') || '';
        const keys = k.startsWith('in.(') ? k.slice(4, -1).split(',').map(decodeURIComponent) : [decodeURIComponent(k.replace(/^eq\./, ''))];
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(keys.filter((x) => kv.has(x)).map((x) => ({ key: x, value: kv.get(x) }))));
        return;
      }
      for (const it of [].concat(JSON.parse(b || '[]'))) kv.set(it.key, String(it.value));
      res.writeHead(201).end(''); return;
    }
    const fn = (u.pathname.match(/rpc\/([a-z_]+)/) || [])[1];
    const p = (JSON.parse(b || '{}').p) || {};
    let out = null;
    if (fn === 'settings_all') out = { access_mode: 'waitlist' };
    if (fn === 'session_get' || fn === 'caspier_session_get') out = sessions[p.token_hash] || null;
    if (fn === 'caspier_platform_link') out = { ok: false };
    if (fn === 'rate_hit') out = { allowed: true, count: 1 };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
test.after(() => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }));

const ASSETS = { async fetch(req) {
  const p = new URL(req.url).pathname;
  if (p === '/_private/app.dat') return new Response(APP);
  if (p === '/_private/gate.dat') return new Response(GATE);
  return new Response('not found', { status: 404 });
} };
const env = { SUPABASE_URL: 'http://127.0.0.1:' + srv.address().port, SUPABASE_SECRET_KEY: 'sb_secret_test', APP_SECRET, TELEGRAM_BOT_TOKEN: BOT_TOKEN, TELEGRAM_BOT_USERNAME: 'CaspierTestBot', ADMIN_TG_IDS: ADMIN, ASSETS };
let shift = 0;
const app = createApp({ log: () => {}, settingsTtl: 0, now: () => Date.now() + shift });
const later = (ms) => { shift += ms; };
async function call(method, path, { tok, body, headers = {}, e = env } = {}) {
  const h = { 'cf-connecting-ip': '203.0.113.' + (1 + Math.floor(Math.random() * 200)), ...headers };
  if (tok) h.cookie = '__Host-sid=' + tok;
  if (body !== undefined) { h['content-type'] = 'application/json'; h.origin = 'https://app.test'; }
  const r = await app.fetch(new Request('https://app.test' + path, { method, headers: h, redirect: 'manual', ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) }), e, { waitUntil() {} });
  return { status: r.status, headers: r.headers, text: await r.text() };
}
function initData(id) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: Number(id), first_name: 'T' }) });
  const dcs = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  p.set('hash', crypto.createHmac('sha256', crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest()).update(dcs).digest('hex'));
  return p.toString();
}
const opsKey = hmac(hmac(APP_SECRET, 'caspier-gemini-egress-v1'), 'caspier-maintenance-v1');
async function ops(obj, key = opsKey) {
  const raw = JSON.stringify(obj), ts = String(Math.floor((Date.now() + shift) / 1000));
  return call('POST', '/api/ops/maintenance', { body: raw, headers: { 'x-caspier-ops': ts + '.' + hmac(key, 'maint|' + ts + '|' + raw) } });
}
const isMaintPage = (r) => r.status === 200 && r.headers.get('x-caspier-maintenance') === '1' && /<html lang="fa" dir="rtl">/.test(r.text) && /کاسپیر داریم|داریم کاسپیر رو به‌روز می‌کنیم/.test(r.text);

test('P1 off: nothing changes (gate for guests, app for approved, API works) and the status says off', async () => {
  assert.match((await call('GET', '/')).text, /GATE-DOCUMENT/);
  assert.match((await call('GET', '/', { tok: TOK_STRANGER })).text, /APP-DOCUMENT/);
  const st = JSON.parse((await call('GET', '/api/maintenance')).text); assert.equal(st.on, false);
});

test('P2 the toggle endpoint needs the signed key (derived from APP_SECRET), never a guess', async () => {
  assert.equal((await call('POST', '/api/ops/maintenance', { body: { on: true } })).status, 404);
  assert.equal((await ops({ on: true }, 'f'.repeat(64))).status, 404);
  const r = await ops({ on: true, minutes: 999, by: 'deploy' });
  assert.equal(r.status, 200);
  const rec = JSON.parse(kv.get('maintenance'));
  assert.equal(rec.on, true); assert.ok(rec.until - rec.at <= 120 * 60000, 'capped'); assert.deepEqual(rec.allow, [ADMIN]);
});

test('P3 on: guests and non-allowlisted members get the RTL updating page (200, not cached as the app); API → 503 + Retry-After', async () => {
  for (const tok of [undefined, TOK_STRANGER]) {
    const r = await call('GET', '/', { tok });
    assert.ok(isMaintPage(r), String(tok)); assert.equal(r.headers.get('x-caspier-doc'), 'maintenance'); assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(r.headers.get('content-security-policy'), /script-src 'nonce-[0-9a-f]{32}'/);
    assert.match(r.text, /setInterval\(check, 30000\)/); assert.ok(!/APP-DOCUMENT/.test(r.text));
  }
  const api = await call('GET', '/api/panel', { tok: TOK_STRANGER });
  assert.equal(api.status, 503); assert.equal(api.headers.get('retry-after'), '30'); assert.equal(JSON.parse(api.text).error, 'maintenance');
  const learn = await call('POST', '/api/learn/answer', { tok: TOK_STRANGER, body: {} });
  assert.equal(learn.status, 503);
});

test('P4 health, config and the status stay open; the owner (ADMIN_TG_IDS) passes with the session cookie', async () => {
  assert.equal((await call('GET', '/api/health')).status, 200);
  assert.equal((await call('GET', '/api/config')).status, 200);
  assert.match((await call('GET', '/', { tok: TOK_ADMIN })).text, /APP-DOCUMENT/);
  assert.equal(JSON.parse((await call('GET', '/api/maintenance', { tok: TOK_ADMIN })).text).allowed, true);
  assert.equal(JSON.parse((await call('GET', '/api/maintenance', { tok: TOK_STRANGER })).text).allowed, undefined);
  assert.notEqual((await call('GET', '/api/panel', { tok: TOK_ADMIN })).status, 503);
});

test('P5 only the owner passes: the stored owner is enough without admin env; a hand-added allow entry, a second admin and ADMIN_OWNER_ID rules', async () => {
  const rec = JSON.parse(kv.get('maintenance')); assert.equal(rec.owner, ADMIN); assert.deepEqual(rec.allow, [ADMIN]);
  rec.allow.push(FRIEND); kv.set('maintenance', JSON.stringify(rec)); later(6000);
  const noAdminEnv = { ...env, ADMIN_TG_IDS: '', ADMIN_TELEGRAM_IDS: '' };
  assert.match((await call('GET', '/', { tok: TOK_ADMIN, e: noAdminEnv })).text, /APP-DOCUMENT/, 'the stored owner passes');
  assert.ok(isMaintPage(await call('GET', '/', { tok: TOK_FRIEND, e: noAdminEnv })), 'a hand-added allow entry is not exempt');
  assert.ok(isMaintPage(await call('GET', '/', { tok: TOK_STRANGER, e: noAdminEnv })));
  const twoAdmins = { ...env, ADMIN_TG_IDS: ADMIN + ',' + FRIEND };
  assert.ok(isMaintPage(await call('GET', '/', { tok: TOK_FRIEND, e: twoAdmins })), 'a second admin / support sees the update page');
  assert.equal((await call('GET', '/api/panel', { tok: TOK_FRIEND, e: twoAdmins })).status, 503);
  const ownerSet = { ...twoAdmins, ADMIN_OWNER_ID: FRIEND };
  assert.match((await call('GET', '/', { tok: TOK_FRIEND, e: ownerSet })).text, /APP-DOCUMENT/, 'ADMIN_OWNER_ID passes');
  assert.ok(isMaintPage(await call('GET', '/', { tok: TOK_ADMIN, e: ownerSet })), 'the first listed admin is then not the owner');
});

test('P6 Mini App sign-in during maintenance: only an allowlisted Telegram account (signed initData) gets through', async () => {
  const s = await call('POST', '/api/auth/tg/webapp', { body: { initData: initData(STRANGER) } });
  assert.equal(s.status, 503); assert.equal(s.headers.get('x-caspier-maintenance'), '1');
  const a = await call('POST', '/api/auth/tg/webapp', { body: { initData: initData(ADMIN) } });
  assert.equal(a.status, 200, a.text); assert.equal(a.headers.get('x-caspier-maintenance'), null);
  const forged = initData(STRANGER).replace(/hash=[0-9a-f]+/, 'hash=' + '0'.repeat(64));
  assert.equal((await call('POST', '/api/auth/tg/webapp', { body: { initData: forged } })).status, 503);
});

test('P7 auto-expiry: after the window everything is open again without anyone switching it off', async () => {
  later(121 * 60000);
  assert.match((await call('GET', '/', { tok: TOK_STRANGER })).text, /APP-DOCUMENT/);
  assert.equal(JSON.parse((await call('GET', '/api/maintenance')).text).on, false);
});

test('P8 switched off by the endpoint → open at once; database down → open (fail open)', async () => {
  assert.equal((await ops({ on: true })).status, 200);
  assert.ok(isMaintPage(await call('GET', '/', { tok: TOK_STRANGER })));
  assert.equal((await ops({ on: false })).status, 200);
  assert.match((await call('GET', '/', { tok: TOK_STRANGER })).text, /APP-DOCUMENT/);
  assert.equal((await ops({ on: true })).status, 200);
  kvDown = true; later(61000);
  assert.match((await call('GET', '/', { tok: TOK_STRANGER })).text, /APP-DOCUMENT/);
  kvDown = false; assert.equal((await ops({ on: false })).status, 200);
});

test('P9 hold: deploys cannot switch a held session off or shorten it; it may run past 2 h (≤ 6 h); a real off ends it', async () => {
  assert.equal((await ops({ on: true, minutes: 300, by: 'integrator', hold: true })).status, 200);
  let rec = JSON.parse(kv.get('maintenance')); assert.equal(rec.hold, true); const u0 = rec.until;
  await ops({ on: true, minutes: 30, by: 'deploy' });
  rec = JSON.parse(kv.get('maintenance')); assert.equal(rec.until, u0); assert.equal(rec.hold, true);
  const off = await ops({ on: false, by: 'deploy' }); assert.equal(off.status, 200);
  assert.equal(JSON.parse(kv.get('maintenance')).on, true, 'deploy off ignored');
  later(150 * 60000);
  assert.ok(isMaintPage(await call('GET', '/', { tok: TOK_STRANGER })), 'still on after 2.5 h');
  assert.equal(JSON.parse((await call('GET', '/api/maintenance')).text).hold, true);
  await ops({ on: false, by: 'github' });
  rec = JSON.parse(kv.get('maintenance')); assert.equal(rec.on, false); assert.equal(rec.hold, false);
  later(6000);
  assert.match((await call('GET', '/', { tok: TOK_STRANGER })).text, /GATE-DOCUMENT|APP-DOCUMENT/);
});
