// The platform as a Cloudflare WORKER with static assets (caspier-app.<sub>.workers.dev), next to the Pages site.
// Builds dist/ + dist-worker/ exactly like CI, then drives the PRODUCTION bundle (dist-worker/worker.js) in-process with an ASSETS
// stub that serves dist-worker/public the way Workers' asset layer does (run_worker_first decides who answers first).
// No database, no network.  Run: node --test tests/app-worker.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawnSync } from 'node:child_process'; import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(root, '../..');
const HOST = 'https://caspier-app.mahdi-hoseinpor1020.workers.dev';
const OLD = 'https://caspier-platform.pages.dev';
let worker, tool, rwf, pub;

const TYPES = { '.png': 'image/png', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain', '.dat': 'application/octet-stream' };
/* Workers' asset binding: exact file or 404 (html_handling = "none", not_found_handling = "none"); _headers is config, not a file */
const ASSETS = { fetch: async (req) => {
  const p = decodeURIComponent(new URL(typeof req === 'string' ? req : req.url).pathname);
  const f = path.join(pub, p);
  if (!f.startsWith(pub + path.sep) || p === '/_headers' || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return new Response(null, { status: 404 });
  return new Response(fs.readFileSync(f), { status: 200, headers: { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' } });
} };
/* the edge: run_worker_first rules pick the Worker or the asset layer, like Cloudflare does */
async function edge(method, p, { headers = {}, env = {}, body } = {}) {
  const req = new Request(HOST + p, { method, headers, body });
  if (!tool.viaWorker(rwf, new URL(req.url).pathname)) return { by: 'assets', res: await ASSETS.fetch(req) };
  return { by: 'worker', res: await worker.fetch(req, { ASSETS, ...env }, { waitUntil() {} }) };
}

test.before(async () => {
  for (const t of ['tools/build-site.mjs', 'tools/build-app-worker.mjs']) {
    const r = spawnSync('node', [path.join(root, t)], { encoding: 'utf8' });
    assert.equal(r.status, 0, t + ' failed:\n' + r.stdout + r.stderr);
  }
  tool = await import(pathToFileURL(path.join(root, 'tools/build-app-worker.mjs')).href);
  rwf = tool.readRunWorkerFirst(fs.readFileSync(path.join(root, 'wrangler.app.toml'), 'utf8'));
  pub = path.join(root, 'dist-worker/public');
  worker = (await import(pathToFileURL(path.join(root, 'dist-worker/worker.js')).href + '?t=' + Date.now())).default;
});

test('W1 the Worker bundle is the Pages _worker.js byte for byte, and the Pages-only files are not public assets', () => {
  assert.deepEqual(fs.readFileSync(path.join(root, 'dist-worker/worker.js')), fs.readFileSync(path.join(root, 'dist/_worker.js')));
  for (const f of ['_worker.js', '_routes.json']) assert.equal(fs.existsSync(path.join(pub, f)), false, f);
  for (const f of ['_private/app.dat', '_private/gate.dat', 'sw.js', 'manifest.webmanifest', '_headers']) assert.ok(fs.existsSync(path.join(pub, f)), f);
  assert.equal(typeof worker.fetch, 'function');
  assert.ok(fs.statSync(path.join(root, 'dist-worker/worker.js')).size < 1024 * 1024, 'far below the free 3 MB script limit');
});

test('W2 wrangler.app.toml: the name, entry, ASSETS binding and run_worker_first say what _routes.json says', () => {
  const toml = fs.readFileSync(path.join(root, 'wrangler.app.toml'), 'utf8');
  assert.match(toml, /^name = "caspier-app"$/m); assert.match(toml, /^main = "dist-worker\/worker\.js"$/m);
  assert.match(toml, /^binding = "ASSETS"$/m); assert.match(toml, /^directory = "dist-worker\/public"$/m);
  assert.match(toml, /global_fetch_strictly_public/);
  assert.doesNotMatch(toml, /^\s*\[\[?(durable_objects|kv_namespaces|d1_databases|r2_buckets|queues)/m, 'no paid or extra bindings');
  const rt = JSON.parse(fs.readFileSync(path.join(root, 'site/_routes.json'), 'utf8'));
  assert.deepEqual([...rwf].sort(), [...rt.include, ...rt.exclude.map((x) => '!' + x)].sort());
  for (const p of ['/', '/_private/app.dat', '/_private/gate.dat', '/api/health', '/api/learn/topup', '/index.html', '/x']) assert.equal(tool.viaWorker(rwf, p), true, p);
  for (const p of ['/icons/icon-512.png', '/sw.js', '/manifest.webmanifest', '/robots.txt']) assert.equal(tool.viaWorker(rwf, p), false, p);
});

test('W3 / answers the gate page (no session), never the app, with no-store and the security headers', async () => {
  const { by, res } = await edge('GET', '/');
  assert.equal(by, 'worker'); assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-caspier-doc'), 'gate'); assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const html = await res.text();
  assert.equal(html, fs.readFileSync(path.join(pub, '_private/gate.dat'), 'utf8'));
  assert.ok(!html.includes('caspier-brain'));
  const head = await edge('HEAD', '/'); assert.equal(head.res.status, 200);
});

test('W4 /api/health and /api/config answer JSON from the Worker on the workers.dev host', async () => {
  const { by, res } = await edge('GET', '/api/health');
  assert.equal(by, 'worker'); assert.equal(res.status, 200);
  const j = await res.json(); assert.equal(j.ok, true); assert.equal(j.config.learn, undefined, 'public health: no product internals');
  const c = await (await edge('GET', '/api/config')).res.json(); assert.equal(c.ok, true); assert.equal(c.bridge, true);
});

test('W5 the app is never reachable as a file: /_private/* in every spelling is answered by the Worker with 404', async () => {
  for (const p of ['/_private/app.dat', '/_private/gate.dat', '/%5Fprivate/app.dat', '/_PRIVATE/app.dat', '//_private//app.dat', '/x/../_private/app.dat']) {
    const { by, res } = await edge('GET', p);
    assert.equal(by, 'worker', p); assert.ok(res.status === 404 || res.status === 400, p + ' -> ' + res.status);
  }
  for (const p of ['/index.html', '/app', '/app.html']) { const { res } = await edge('GET', p); assert.equal(res.status, 308, p); assert.equal(res.headers.get('location'), '/'); }
  assert.equal((await edge('GET', '/_worker.js')).res.status, 404);
  assert.equal((await edge('GET', '/_routes.json')).res.status, 404);
});

test('W6 public static files come straight from the asset layer (no Worker request spent); the service worker keeps scope /', async () => {
  for (const p of ['/sw.js', '/manifest.webmanifest', '/icons/icon-192.png', '/robots.txt']) { const { by, res } = await edge('GET', p); assert.equal(by, 'assets', p); assert.equal(res.status, 200, p); }
  const hdr = fs.readFileSync(path.join(pub, '_headers'), 'utf8');
  assert.match(hdr, /\/sw\.js\n\s+Cache-Control: no-cache\n\s+Service-Worker-Allowed: \//);
  const sw = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8');
  assert.match(sw, /self\.location\.origin/); assert.doesNotMatch(sw, /pages\.dev|workers\.dev/, 'the service worker is host-agnostic');
});

test('W7 same-origin rule: writes from the workers.dev origin pass the origin check, foreign origins (incl. the old pages.dev) are refused', async () => {
  const own = await edge('POST', '/api/auth/logout', { headers: { origin: HOST, 'content-type': 'application/json' }, body: '{}' });
  assert.notEqual((await own.res.json()).error, 'bad_origin');
  for (const o of [OLD, 'https://evil.example', 'null']) {
    const r = await edge('POST', '/api/auth/logout', { headers: { origin: o, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.res.status, 403, o); assert.equal((await r.res.json()).error, 'bad_origin');
  }
});

test('W8 Telegram sign-in is host-independent: a valid initData passes the signature check on workers.dev, a forged one does not', async () => {
  const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmn';
  const mk = (token) => {
    const f = { auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAH1', user: JSON.stringify({ id: 701, first_name: 'T' }) };
    const dcs = Object.keys(f).sort().map((k) => k + '=' + f[k]).join('\n');
    const key = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
    return new URLSearchParams({ ...f, hash: crypto.createHmac('sha256', key).update(dcs).digest('hex') }).toString();
  };
  /* a database that refuses every call except the rate limit and audit, so we see how far the request got */
  const seen = [];
  const env = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: 'YourCaspierbot', APP_SECRET: 'x'.repeat(40), SUPABASE_URL: 'https://db.example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    const name = String(u).split('/rpc/')[1] || String(u); seen.push(name);
    if (/rate_hit/.test(name)) return new Response('{"allowed":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{"message":"stop"}', { status: 400, headers: { 'content-type': 'application/json' } });
  };
  try {
    const call = (initData) => edge('POST', '/api/auth/tg/webapp', { env, headers: { origin: HOST, 'content-type': 'application/json' }, body: JSON.stringify({ initData }) });
    const bad = await call(mk('1:other-bot-token'));
    const badBody = await bad.res.json(); assert.equal(bad.res.status, 401, JSON.stringify(badBody) + ' ' + seen.join(',')); assert.equal(badBody.error, 'bad_init_data');
    seen.length = 0;
    const good = await call(mk(TOKEN));
    assert.notEqual(good.res.status, 401, 'signature accepted'); assert.ok(seen.includes('caspier_platform_link'), 'went on to link the Telegram id: ' + seen.join(','));
  } finally { globalThis.fetch = realFetch; }
});

test('W9 every link to the platform points at the workers.dev host; pages.dev is only the kept Pages deploy', () => {
  const wf = fs.readFileSync(path.join(repo, '.github/workflows/deploy-workers.yml'), 'utf8');
  const lt = fs.readFileSync(path.join(repo, '.github/workflows/learn-topup.yml'), 'utf8');
  assert.ok(wf.includes(HOST), 'deploy workflow knows the new host'); assert.ok(lt.includes(HOST), 'top-up uses the new host');
  assert.ok(!wf.includes(OLD) && !lt.includes(OLD), 'no workflow defaults to the filtered pages.dev host');
  assert.match(wf, /wrangler\.app\.toml/); assert.match(wf, /build-app-worker\.mjs/);
  assert.match(wf, /pages deploy platform\/caspier-server\/dist/, 'the Pages deploy is kept for now');
  /* a PLATFORM_URL secret that still names pages.dev must not win */
  assert.match(wf, /\*\.pages\.dev\*\)/); assert.match(lt, /\*\.pages\.dev\*\)/);
  const scan = ['cloudflare_workers/_work/bot.src.js', 'cloudflare_workers/_work/bot.pro.js', 'cloudflare_workers/_work/learn_port.js', 'cloudflare_workers/_work/app2.html',
    'cloudflare_workers/_work/admin_ui.html', 'cloudflare_workers/2_bot_worker/index.js', 'cloudflare_workers/3_admin_worker/admin.js', 'cloudflare_workers/2_bot_worker/wrangler.toml',
    'platform/caspier-server/worker/worker.mjs', 'platform/caspier-server/site/gate.html', 'platform/caspier-server/site/sw.js'];
  for (const f of scan) assert.ok(!/caspier-platform\.pages\.dev/.test(fs.readFileSync(path.join(repo, f), 'utf8')), f + ' still names the pages.dev host');
  assert.ok(fs.readFileSync(path.join(repo, 'cloudflare_workers/2_bot_worker/wrangler.toml'), 'utf8').includes(HOST));
  assert.ok(!/pages\.dev/.test(fs.readFileSync(path.join(pub, '_private/app.dat'), 'utf8')), 'the app names no pages.dev host');
});

test('W10 first paint loads nothing from third-party hosts (fonts are embedded; Google Fonts / gstatic / CDNs are absent)', () => {
  for (const f of ['_private/app.dat', '_private/gate.dat']) {
    const html = fs.readFileSync(path.join(pub, f), 'utf8');
    const csp = (/http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html) || [])[1];
    assert.ok(csp, f + ' has a CSP');
    const dir = (n) => ((new RegExp('(?:^|; )' + n + ' ([^;]*)').exec(csp) || [])[1] || '');
    assert.doesNotMatch(dir('font-src'), /https?:/, f + ' fonts are local');
    assert.doesNotMatch(dir('style-src'), /https?:/, f); assert.doesNotMatch(dir('script-src'), /https?:/, f); assert.doesNotMatch(dir('img-src'), /https?:/, f);
    assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic|gstatic\.com|cdn\.jsdelivr|unpkg\.com|cdnjs|telegram\.org\/js/i, f);
    assert.doesNotMatch(html, /<(script|link)[^>]+(src|href)="https?:/i, f + ' has an external script/stylesheet');
    /* connect-src may only name same-origin and the on-demand Wikipedia lookup (never called on first paint) */
    for (const src of dir('connect-src').split(/\s+/).filter(Boolean)) assert.ok(["'self'", 'https://fa.wikipedia.org', 'https://en.wikipedia.org'].includes(src), f + ' connect-src ' + src);
  }
});

test('W11 native Android bridge exchange verifies ticket signature, blocks waitlist/replay, and supports Bearer+CSRF without Cookie', async () => {
  const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmn';
  const bridgeKey = crypto.createHash('sha256').update('caspier_native_bridge_v1|' + TOKEN).digest('base64url');
  const signTicket = (payload, k = bridgeKey) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', k).update(body).digest('base64url');
    return body + '.' + sig;
  };
  const now = Math.floor(Date.now() / 1000);
  const usedJti = new Set();
  const sessions = new Map();
  let memberStatus = 'approved';
  const env = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: 'YourCaspierbot', APP_SECRET: 'x'.repeat(40), SUPABASE_URL: 'https://db.example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    const name = String(u).split('/rpc/')[1] || '';
    const args = init && init.body ? JSON.parse(init.body).p || {} : {};
    if (name === 'rate_hit') {
      if (String(args.key || '').startsWith('nbridge:jti:')) {
        if (usedJti.has(args.key)) return new Response('{"allowed":false,"retry_after":60}', { status: 200, headers: { 'content-type': 'application/json' } });
        usedJti.add(args.key);
      }
      return new Response('{"allowed":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (name === 'caspier_platform_link') return new Response(JSON.stringify({ ok: true, user_id: '00000000-0000-4000-8000-000000000701', status: memberStatus }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (name === 'session_create') { sessions.set(args.token_hash, { user_id: args.user_id, tg_id: '701' }); return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }); }
    if (name === 'caspier_session_get') {
      const s = sessions.get(args.token_hash);
      return new Response(JSON.stringify(s ? { user_id: s.user_id, session_id: '00000000-0000-4000-8000-000000000001', tg_id: s.tg_id, status: memberStatus, phone_mask: 'TG ••701', premium_active: true } : null), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (name === 'caspier_premium_grant_trial' || name === 'audit') return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    // 1. Cookie present without Origin -> still refused (403 bad_origin)
    const ckNoOrig = await edge('POST', '/api/auth/native/exchange', { env, headers: { cookie: '__Host-sid=aaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'content-type': 'application/json' }, body: JSON.stringify({ ticket: 'a.b' }) });
    assert.equal(ckNoOrig.res.status, 403);

    // 2. Forged ticket -> 401
    const badSig = await edge('POST', '/api/auth/native/exchange', { env, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: signTicket({ k: 'caspier_native_bridge_v1', sub: '701', iat: now, exp: now + 90, jti: '00112233445566778899aabb' }, 'wrong-key') }) });
    assert.equal(badSig.res.status, 401);

    // 3. Valid ticket -> 200 + Bearer token + CSRF; replay rejected with 401
    const validTicket = signTicket({ k: 'caspier_native_bridge_v1', sub: '701', iat: now, exp: now + 90, jti: '00112233445566778899aabb' });
    const ex1 = await edge('POST', '/api/auth/native/exchange', { env, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: validTicket }) });
    assert.equal(ex1.res.status, 200);
    const j1 = await ex1.res.json();
    assert.equal(j1.ok, true);
    assert.ok(typeof j1.token === 'string' && j1.token.length >= 20);
    assert.ok(typeof j1.csrf === 'string' && j1.csrf.length >= 20);
    assert.equal(j1.user.status, 'approved');

    const replay = await edge('POST', '/api/auth/native/exchange', { env, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: validTicket }) });
    assert.equal(replay.res.status, 401);

    // 4. Native Bearer session works on GET and requires x-csrf-token on mutating POST
    const meOk = await edge('GET', '/api/me', { env, headers: { authorization: 'Bearer ' + j1.token } });
    assert.equal(meOk.res.status, 200);
    const noCsrf = await edge('POST', '/api/profile/update', { env, headers: { authorization: 'Bearer ' + j1.token, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(noCsrf.res.status, 403);

    // 5. Waitlist status never receives a native session
    memberStatus = 'pending';
    const pendingTicket = signTicket({ k: 'caspier_native_bridge_v1', sub: '701', iat: now, exp: now + 90, jti: '11112233445566778899aabb' });
    const waitEx = await edge('POST', '/api/auth/native/exchange', { env, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: pendingTicket }) });
    assert.equal(waitEx.res.status, 403);
  } finally { globalThis.fetch = realFetch; }
});

