// Load test for the learning platform Worker (caspier-app): N simulated students with their OWN Telegram accounts and sessions,
// against a REAL local PostgreSQL (tools/pg-local.sh, the same schema CI installs) behind a PostgREST-style shim that behaves like
// the free Supabase plan: a small pool of database connections and a network round trip per call. Nothing here talks to the
// real Supabase, the real Telegram or the real AI provider (the AI answers with a fixed delay).
//
//   KS_SETUP_ONLY=1 tests/run.sh                      # once: local PostgreSQL with live bot + platform schema
//   node tests/load/loadtest.mjs --users 20 --seconds 60 --ip shared
//
// Options: --users N  --seconds S  --ip shared|distinct (shared = everyone behind ONE address: carrier NAT / VPN exit, the common case
// in Iran)  --rtt MS (worker→database round trip, default 120: measured ~150 ms per call from a US colo on 2026-12-05)
// --pool N (database connections, default 10)  --ai-ms MS (AI answer time, default 2500)  --json FILE (write the raw summary)
import http from 'node:http'; import { spawn, execFileSync } from 'node:child_process'; import fs from 'node:fs';
import { createApp } from '../../worker/worker.mjs';
import { TOKEN, BOT, initData } from '../tg-helpers.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const USERS = +arg('users', 20), SECONDS = +arg('seconds', 60), IPMODE = arg('ip', 'shared'), RTT = +arg('rtt', 120), POOL = +arg('pool', 10), AI_MS = +arg('ai-ms', 2500);
const PG = process.env.KS_PG_BIN || execFileSync('bash', ['-c', 'ls -d /usr/lib/postgresql/*/bin | tail -1']).toString().trim();
const PGDIR = process.env.KS_PG_DIR || '/tmp/ks-pg', PGPORT = process.env.KS_PG_PORT || '54329';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (a, b) => a + Math.random() * (b - a);

/* ---------------------------------------------------------------- a pool of long-lived psql sessions (= database connections) */
function psqlConn() {
  const c = spawn(PG + '/psql', ['-X', '-q', '-At', '-h', PGDIR, '-p', PGPORT, '-U', 'service_role', '-d', 'ks_test', '-v', 'ON_ERROR_STOP=0'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '', waiter = null;
  const check = () => { if (waiter && out.includes('__END__\n') && err.includes('__END__\n')) { const o = out.split('__END__\n')[0], e = err.split('__END__\n')[0]; out = out.slice(out.indexOf('__END__\n') + 8); err = err.slice(err.indexOf('__END__\n') + 8); const w = waiter; waiter = null; w(o, e); } };
  c.stdout.on('data', (d) => { out += d; check(); }); c.stderr.on('data', (d) => { err += d; check(); });
  return {
    query(sql) { return new Promise((res) => { waiter = (o, e) => res({ out: o.trim(), err: e.trim() }); c.stdin.write(sql + '\n\\echo __END__\n\\warn __END__\n'); }); },
    close() { try { c.stdin.end(); } catch (e) { /* gone */ } },
  };
}
function makePool(n) {
  const free = [], all = [], queue = [];
  for (let i = 0; i < n; i++) { const c = psqlConn(); all.push(c); free.push(c); }
  const stats = { calls: 0, waitedMs: 0, maxQueue: 0, byFn: {} };
  async function run(sql, fn) {
    const t0 = Date.now(); stats.calls++; stats.byFn[fn] = (stats.byFn[fn] || 0) + 1;
    const c = free.pop() || await new Promise((r) => { queue.push(r); stats.maxQueue = Math.max(stats.maxQueue, queue.length); });
    stats.waitedMs += Date.now() - t0;
    try { return await c.query(sql); } finally { const next = queue.shift(); if (next) next(c); else free.push(c); }
  }
  return { run, stats, close: () => all.forEach((c) => c.close()) };
}

/* ---------------------------------------------------------------- Supabase-like shim: RPC + the key/value table read */
function startShim(pool) {
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d));
    req.on('end', async () => {
      await sleep(RTT / 2);                                                       // request leg
      const send = async (code, obj) => { await sleep(RTT / 2); res.writeHead(code, { 'content-type': 'application/json' }).end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
      if (req.headers.apikey !== 'sb_secret_test') return send(401, { message: 'nope' });
      const m = req.url.match(/^\/rest\/v1\/rpc\/([a-z_0-9]+)$/);
      if (m && req.method === 'POST') {
        const tag = '$p' + Math.random().toString(36).slice(2) + '$';
        let p; try { p = JSON.parse(body).p; } catch (e) { return send(400, { message: 'bad json' }); }
        const r = await pool.run(`select public.${m[1]}(${tag}${JSON.stringify(p || {})}${tag}::jsonb);`, m[1]);
        if (/ERROR/.test(r.err)) return send(/does not exist/.test(r.err) ? 404 : 400, { message: 'db error' });
        return send(200, r.out || 'null');
      }
      if (req.method === 'GET' && req.url.startsWith('/rest/v1/casper_kv?')) {   // maintenance record read
        const r = await pool.run(`select coalesce(json_agg(json_build_object('key', key, 'value', value)), '[]') from public.casper_kv where key in ('maintenance','maintenance_allow_ids');`, 'kv_get');
        return send(200, r.out || '[]');
      }
      return send(404, { message: 'no route' });
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: 'http://127.0.0.1:' + srv.address().port, close: () => new Promise((x) => srv.close(x)) })));
}

/* ---------------------------------------------------------------- the Worker, in process */
const aiProvider = { fake: { missing: () => [], model: () => 'fake', async chat({ messages }) { await sleep(jitter(AI_MS * 0.6, AI_MS * 1.4)); return { ok: true, text: 'پاسخ آزمایشی کاسپیر درباره‌ی ' + String(messages[messages.length - 1].content).slice(0, 30) }; } } };
const HOST = 'https://caspier-app.test';
const bgJobs = new Set();
const ctx = { waitUntil(p) { const q = Promise.resolve(p).catch(() => null); bgJobs.add(q); q.finally(() => bgJobs.delete(q)); } };
const APP_HTML = '<!doctype html><title>app</title>' + 'x'.repeat(2000);

const lat = {}, codes = {};
function record(route, ms, status) { (lat[route] = lat[route] || []).push(ms); const k = route + ' ' + status; codes[k] = (codes[k] || 0) + 1; }

async function main() {
  const pool = makePool(POOL);
  const admin = (sql) => execFileSync(PG + '/psql', ['-X', '-q', '-At', '-h', PGDIR, '-p', PGPORT, '-U', 'postgres', '-d', 'ks_test', '-v', 'ON_ERROR_STOP=1', '-c', 'set client_min_messages=warning; ' + sql]).toString();
  admin(`truncate public.casper_members cascade; truncate public.casper_premium, public.casper_star_payments;
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.sync_blobs, public.audit_events, public.app_settings, public.tg_links, public.panels restart identity cascade;
    delete from public.learn_state; delete from public.casper_kv where key in ('maintenance','maintenance_allow_ids');`);
  const ids = Array.from({ length: USERS }, (_, i) => 810000 + i);
  admin(`insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage) values ${ids.map((id) => `('${id}', 'verified', now() - interval '30 days', now(), true, 'admitted')`).join(',')};`);
  const shim = await startShim(pool);
  const app = createApp({ ai: aiProvider, log: () => {} });
  const env = { SUPABASE_URL: shim.url, SUPABASE_SECRET_KEY: 'sb_secret_test', APP_SECRET: 'load-test-secret-'.repeat(3), TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: BOT,
    AI_PROVIDER: 'fake', AI_USER_DAILY: '200', AI_GLOBAL_DAILY: '100000', ASSETS: { fetch: async () => new Response(APP_HTML, { headers: { 'content-type': 'text/html' } }) } };

  async function call(u, method, path, body, route) {
    const h = { 'cf-connecting-ip': IPMODE === 'shared' ? '5.200.1.1' : '5.200.' + (u.n >> 8) + '.' + (u.n & 255), 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Telegram-Android/11.0', origin: HOST };
    if (u.cookie) h.cookie = u.cookie; if (u.csrf && method !== 'GET') h['x-csrf-token'] = u.csrf;
    if (u.etag && path === '/') h['if-none-match'] = u.etag;
    if (body !== undefined) h['content-type'] = 'application/json';
    const t0 = performance.now();
    let r, text = '';
    try { r = await app.fetch(new Request(HOST + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), env, ctx); text = await r.text(); }
    catch (e) { record(route || path, performance.now() - t0, 'EXC'); return { status: 0, body: null }; }
    record(route || path, performance.now() - t0, r.status);
    let j = null; try { j = JSON.parse(text); } catch (e) { /* html */ }
    if (path === '/' && r.headers.get('etag')) u.etag = r.headers.get('etag');
    return { status: r.status, body: j, headers: r.headers };
  }

  const deadline = Date.now() + SECONDS * 1000;
  async function student(n) {
    const u = { n, id: ids[n] };
    await sleep(jitter(0, 3000));                                                // they do not all open the Mini App in the same millisecond
    // 1. open: document, config, me (soft) → Mini App sign-in → the start-up reads the app makes in parallel
    await call(u, 'GET', '/', undefined, 'GET / (doc)');
    await call(u, 'GET', '/api/config');
    await call(u, 'GET', '/api/me?soft=1', undefined, '/api/me');
    const s = await call(u, 'POST', '/api/auth/tg/webapp', { initData: initData({ id: u.id }) });
    if (s.status !== 200 || !s.body || !s.body.linked) return;
    u.cookie = null;
    // cookie from the response
    u.cookie = (s.headers.get('set-cookie') || '').split(';')[0]; u.csrf = s.body.csrf;
    await call(u, 'GET', '/', undefined, 'GET / (doc)');
    await Promise.all([call(u, 'GET', '/api/learn/state'), call(u, 'GET', '/api/learn/home'), call(u, 'GET', '/api/premium'), call(u, 'GET', '/api/pulse'), call(u, 'GET', '/api/panel')]);
    // 2. practice: question → think → answer; now and then the coach (AI) or the chat (AI); the pulse every ~60 s
    let lastPulse = Date.now();
    while (Date.now() < deadline) {
      const q = await call(u, 'POST', '/api/learn/question', {});
      await sleep(jitter(1500, 4000));
      if (q.status === 200 && q.body && q.body.questionId) await call(u, 'POST', '/api/learn/answer', { questionId: q.body.questionId, pickedLetter: 'الف', confidence: 'think', elapsedMs: 4000 });
      const r = Math.random();
      if (r < 0.15) await call(u, 'POST', '/api/learn/coach', { mode: 'ask', message: 'این مبحث رو ساده‌تر توضیح بده لطفاً ' + n, history: [] });
      else if (r < 0.25) await call(u, 'POST', '/api/ai/chat', { messages: [{ role: 'user', content: 'سوال درسی شماره ' + n + ' درباره‌ی میتوز و میوز چیه؟ ' + Math.random() }] });
      if (Date.now() - lastPulse > 60000) { lastPulse = Date.now(); await Promise.all([call(u, 'GET', '/api/pulse'), call(u, 'GET', '/api/panel')]); }
      await sleep(jitter(500, 1500));
    }
  }
  const t0 = Date.now();
  await Promise.all(ids.map((_, n) => student(n)));
  await Promise.race([Promise.all([...bgJobs]), sleep(5000)]);
  const wall = (Date.now() - t0) / 1000;

  const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };
  const rows = Object.keys(lat).sort().map((k) => {
    const a = lat[k], errs = Object.entries(codes).filter(([c]) => c.startsWith(k + ' ') && !/ (200|202|304)$/.test(c)).reduce((x, [, v]) => x + v, 0);
    return { route: k, n: a.length, p50: Math.round(pct(a, 50)), p95: Math.round(pct(a, 95)), max: Math.round(Math.max(...a)), errors: errs, errPct: +(100 * errs / a.length).toFixed(1) };
  });
  const all = Object.values(lat).flat(), allErr = rows.reduce((x, r) => x + r.errors, 0);
  const summary = { users: USERS, seconds: SECONDS, ip: IPMODE, rttMs: RTT, dbPool: POOL, aiMs: AI_MS, wallSeconds: +wall.toFixed(1), requests: all.length, rps: +(all.length / wall).toFixed(1),
    p50: Math.round(pct(all, 50)), p95: Math.round(pct(all, 95)), errors: allErr, errPct: +(100 * allErr / all.length).toFixed(2),
    db: { calls: pool.stats.calls, perRequest: +(pool.stats.calls / all.length).toFixed(2), avgPoolWaitMs: +(pool.stats.waitedMs / Math.max(1, pool.stats.calls)).toFixed(1), maxQueue: pool.stats.maxQueue, byFn: pool.stats.byFn },
    statusCodes: codes, routes: rows };
  console.log(`\n${USERS} users · ${SECONDS}s · ip=${IPMODE} · rtt=${RTT}ms · db pool=${POOL} · ai=${AI_MS}ms`);
  console.log(`requests=${summary.requests} rps=${summary.rps} p50=${summary.p50}ms p95=${summary.p95}ms errors=${allErr} (${summary.errPct}%) db calls/request=${summary.db.perRequest} avg pool wait=${summary.db.avgPoolWaitMs}ms`);
  console.log('route'.padEnd(26) + 'n'.padStart(6) + 'p50'.padStart(8) + 'p95'.padStart(8) + 'max'.padStart(8) + ' err%');
  for (const r of rows) console.log(r.route.padEnd(26) + String(r.n).padStart(6) + String(r.p50).padStart(8) + String(r.p95).padStart(8) + String(r.max).padStart(8) + ' ' + r.errPct);
  const bad = Object.entries(codes).filter(([c]) => !/ (200|202|304)$/.test(c));
  if (bad.length) console.log('non-2xx:', JSON.stringify(Object.fromEntries(bad)));
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(summary, null, 2));
  pool.close(); await shim.close();
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
