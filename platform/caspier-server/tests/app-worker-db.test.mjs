// End to end on the NEW host: the production Worker bundle (dist-worker/worker.js, the one wrangler.app.toml deploys as "caspier-app")
// on https://caspier-app.<sub>.workers.dev, with its static assets, against a REAL local PostgreSQL holding the live bot schema.
// A Telegram Mini App sign-in (initData signed with the bot token) must work exactly as on pages.dev: a member with access gets the
// app, a member without gets the gate.  Run with: tests/run.sh tests/app-worker-db.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process'; import { fileURLToPath, pathToFileURL } from 'node:url';
import { psql, startShim, setupRoles } from './helpers.mjs';
import { TOKEN, BOT, initData } from './tg-helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = 'https://caspier-app.mahdi-hoseinpor1020.workers.dev';
const A = 730001, B = 730002;
let shim, worker, env, pub;

const ASSETS = { fetch: async (req) => {
  const p = decodeURIComponent(new URL(typeof req === 'string' ? req : req.url).pathname), f = path.join(pub, p);
  if (!f.startsWith(pub + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return new Response(null, { status: 404 });
  const buf = fs.readFileSync(f);
  return new Response(buf, { status: 200, headers: { etag: '"' + buf.length.toString(16) + '"' } });   /* like Workers static assets */
} };
async function call(method, p, { body, cookie, csrf, origin = HOST, inm } = {}) {
  const h = { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Telegram-Android/11.0' };
  if (inm) h['if-none-match'] = inm;
  if (origin) h.origin = origin; if (cookie) h.cookie = cookie; if (csrf) h['x-csrf-token'] = csrf;
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await worker.fetch(new Request(HOST + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) { /* html */ }
  const sc = r.headers.get('set-cookie');
  return { status: r.status, headers: r.headers, text, body: json, setCookie: sc, cookie: sc ? sc.split(';')[0] : null };
}

test.before(async () => {
  for (const t of ['tools/build-site.mjs', 'tools/build-app-worker.mjs']) {
    const r = spawnSync('node', [path.join(root, t)], { encoding: 'utf8' }); assert.equal(r.status, 0, t + ':\n' + r.stdout + r.stderr);
  }
  pub = path.join(root, 'dist-worker/public');
  worker = (await import(pathToFileURL(path.join(root, 'dist-worker/worker.js')).href + '?db=' + Date.now())).default;
  await setupRoles(); shim = await startShim();
  await psql(`truncate public.casper_members cascade; delete from public.casper_kv where key = 'main_app_release_mode';
    truncate public.casper_premium, public.casper_star_payments;
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.sync_blobs, public.audit_events, public.app_settings, public.tg_links, public.panels restart identity cascade;
    insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage) values
      ('${A}', 'verified', now() - interval '30 days', now(), true,  'admitted'),
      ('${B}', 'verified', now() - interval '29 days', null,  false, 'under_review');`);
  env = { SUPABASE_URL: shim.url, SUPABASE_SECRET_KEY: 'sb_secret_test', APP_SECRET: 'workers-dev-test-secret-'.repeat(3), TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: BOT, ASSETS };
});
test.after(async () => { if (shim) await shim.close(); });

test('WD1 a member WITH access signs in from the Mini App on workers.dev and receives the app', async () => {
  const s = await call('POST', '/api/auth/tg/webapp', { body: { initData: initData({ id: A }) } });
  assert.equal(s.status, 200, s.text); assert.equal(s.body.linked, true);
  assert.match(s.setCookie, /^__Host-sid=/); assert.match(s.setCookie, /;\s*Secure/i); assert.match(s.setCookie, /;\s*Path=\//i);
  assert.doesNotMatch(s.setCookie, /Domain=/i, 'host-only cookie: it belongs to the workers.dev host alone');
  const doc = await call('GET', '/', { cookie: s.cookie, origin: null });
  assert.equal(doc.status, 200); assert.equal(doc.headers.get('x-caspier-doc'), 'app');
  assert.equal(doc.text, fs.readFileSync(path.join(pub, '_private/app.dat'), 'utf8'));
  /* the 1.6 MB app is confirmed with 304 when the phone already has it — only AFTER the live access check, never cached by anyone else */
  assert.equal(doc.headers.get('cache-control'), 'private, no-cache'); assert.ok(doc.headers.get('etag'));
  const again = await call('GET', '/', { cookie: s.cookie, origin: null, inm: doc.headers.get('etag') });
  assert.equal(again.status, 304); assert.equal(again.text, '');
  const anon = await call('GET', '/', { origin: null, inm: doc.headers.get('etag') });
  assert.equal(anon.status, 200); assert.equal(anon.headers.get('x-caspier-doc'), 'gate', 'no session: the gate, never a 304 for the app');
  const me = await call('GET', '/api/me', { cookie: s.cookie, origin: null });
  assert.equal(me.status, 200); assert.equal(me.body.user.status, 'approved');
  /* a write with the session's CSRF token from the same origin works; the same write from the old pages.dev origin does not */
  const out = await call('POST', '/api/auth/logout', { cookie: s.cookie, csrf: s.body.csrf, body: {}, origin: 'https://caspier-platform.pages.dev' });
  assert.equal(out.status, 403);
  const ok = await call('POST', '/api/auth/logout', { cookie: s.cookie, csrf: s.body.csrf, body: {} });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await call('GET', '/', { cookie: s.cookie, origin: null })).headers.get('x-caspier-doc'), 'gate', 'signed out -> gate');
});

test('WD2 a member WITHOUT access gets a session that only ever sees the gate; a forged initData gets nothing', async () => {
  const s = await call('POST', '/api/auth/tg/webapp', { body: { initData: initData({ id: B }) } });
  assert.equal(s.status, 200, s.text);
  const doc = await call('GET', '/', { cookie: s.cookie, origin: null });
  assert.equal(doc.headers.get('x-caspier-doc'), 'gate');
  assert.ok(!doc.text.includes('caspier-brain'));
  const forged = await call('POST', '/api/auth/tg/webapp', { body: { initData: initData({ id: A, token: '1:other-bot-token' }) } });
  assert.equal(forged.status, 401); assert.equal(forged.setCookie, null);
});
