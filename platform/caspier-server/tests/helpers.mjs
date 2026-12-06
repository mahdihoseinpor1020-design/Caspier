// Test helpers: a REAL local PostgreSQL (tools/pg-local.sh) behind a tiny PostgREST-style shim, plus the Worker driven in-process.
import http from 'node:http'; import { execFile, execFileSync } from 'node:child_process'; import { createApp } from '../worker/worker.mjs';

const PG = process.env.KS_PG_BIN || execFileSync('bash', ['-c', 'ls -d /usr/lib/postgresql/*/bin | tail -1']).toString().trim();
export const PGDIR = process.env.KS_PG_DIR || '/tmp/ks-pg', PGPORT = process.env.KS_PG_PORT || '54329', DB = 'ks_test';

export function psql(sql, { user = 'postgres', vars = {} } = {}) {            // returns stdout (trimmed); rejects with stderr on error
  const args = ['-X', '-q', '-At', '-h', PGDIR, '-p', PGPORT, '-U', user, '-d', DB, '-v', 'ON_ERROR_STOP=1'];
  Object.entries(vars).forEach(([k, v]) => args.push('-v', k + '=' + v));
  return new Promise((res, rej) => {
    const c = execFile(PG + '/psql', args.concat(['-f', '-']), { maxBuffer: 1 << 24 }, (e, out, err) => (e ? rej(new Error((err || e.message).trim())) : res(out.trim())));
    c.stdin.end(sql);
  });
}
export const sqlSync = (sql, user = 'postgres') => execFileSync(PG + '/psql', ['-X', '-q', '-At', '-h', PGDIR, '-p', PGPORT, '-U', user, '-d', DB, '-c', sql]).toString().trim();

export async function resetDb() {
  await psql(`truncate public.users, public.otp_challenges, public.sessions, public.rate_counters, public.ai_cache, public.sync_blobs, public.audit_events, public.app_settings, public.tg_links, public.tg_challenges, public.tg_updates, public.tg_chats, public.panels restart identity cascade;`);
}
export async function setupRoles() {                                          // mimic Supabase roles; service_role may log in for the shim
  await psql(`do $$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role login bypassrls; end if; end $$;
    alter role service_role login; alter role anon login; alter role authenticated login; grant usage on schema public to anon, authenticated, service_role;`);
}
export const rpcSql = (fn, p, user = 'service_role') => {                     // JSON goes through stdin inside a random dollar-quote tag: no argv limit, no injection
  const tag = '$p' + Math.random().toString(36).slice(2) + '$';
  return psql(`select public.${fn}(${tag}${JSON.stringify(p)}${tag}::jsonb);`, { user }).then((t) => (t ? JSON.parse(t) : null));
};

/* PostgREST-compatible endpoint: POST /rest/v1/rpc/<fn> {"p":{...}} -> JSON. Runs as service_role (so grants are really exercised). */
export function startShim(secretKey = 'sb_secret_test') {
  const stats = { calls: 0, rejected: 0 };
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d));
    req.on('end', async () => {
      const m = req.url.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
      if (req.headers.apikey !== secretKey || !m || req.method !== 'POST') { stats.rejected++; res.writeHead(401).end('{"message":"nope"}'); return; }
      stats.calls++;
      try {
        const p = JSON.parse(body).p;
        const out = await rpcSql(m[1], p);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
      } catch (e) { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'db error' })); }
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: 'http://127.0.0.1:' + srv.address().port, close: () => new Promise((x) => srv.close(x)), stats })));
}

export function makeHarness(shim, extraEnv = {}, depsExtra = {}) {
  const outbox = [], logs = [], aiCalls = [];
  const sms = { capture: { name: 'capture', missing: () => [], async send({ local, code }) { outbox.push({ local, code }); return { ok: true, id: 'x' }; } } };
  const ai = { fake: { missing: () => [], model: () => 'fake-1', async chat(a) { aiCalls.push(a); return { ok: true, text: 'پاسخ تست برای: ' + a.messages[a.messages.length - 1].content.slice(0, 40) }; } } };
  const app = createApp({ sms: { ...sms, ...(depsExtra.sms || {}) }, ai: { ...ai, ...(depsExtra.ai || {}) }, log: (e, f) => logs.push(JSON.stringify({ e, ...f })), fetch: depsExtra.fetch, settingsTtl: depsExtra.settingsTtl, sleep: depsExtra.sleep, now: depsExtra.now });
  const env = {
    SUPABASE_URL: shim.url, SUPABASE_SECRET_KEY: 'sb_secret_test', ENGINEER_TOKEN: 'e'.repeat(32), APP_SECRET: 'unit-test-secret-'.repeat(4), SMS_PROVIDER: 'capture', AI_PROVIDER: 'fake', AI_API_KEY: 'k', ACCESS_MODE: 'open', CASPIER_LEGACY_STANDALONE: '1',   // the standalone (v14) test-suite; honoured only with a local http database
    ASSETS: { fetch: async () => new Response('<!doctype html><title>x</title>', { headers: { 'content-type': 'text/html' } }) }, ...extraEnv,
  };
  let ipN = 0;
  async function call(method, path, { body, cookie, csrf, ip, origin = 'https://app.test', ua = 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36', raw, headers = {}, e = env } = {}) {
    const h = { 'cf-connecting-ip': ip || '203.0.113.' + (1 + (ipN++ % 250)), 'user-agent': ua, ...headers };
    if (origin) h.origin = origin;
    if (cookie) h.cookie = cookie;
    if (csrf) h['x-csrf-token'] = csrf;
    if ((body !== undefined || raw !== undefined) && !h['content-type']) h['content-type'] = 'application/json';
    const r = await app.fetch(new Request('https://app.test' + path, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined }), e, {});
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (x) { /* html */ }
    const sc = r.headers.get('set-cookie');
    return { status: r.status, body: json, text, headers: r.headers, setCookie: sc, cookie: sc ? sc.split(';')[0] : null };
  }
  async function login(phone = '09121110001', opts = {}) {
    const rq = await call('POST', '/api/auth/otp/request', { body: { phone }, ip: opts.ip });
    if (rq.status !== 200) throw new Error('otp request failed ' + rq.status + ' ' + rq.text);
    const code = outbox[outbox.length - 1].code;
    const v = await call('POST', '/api/auth/otp/verify', { body: { phone, code }, ip: opts.ip, cookie: opts.cookie, ua: opts.ua });
    if (v.status !== 200) throw new Error('verify failed ' + v.status + ' ' + v.text);
    return { cookie: v.cookie, csrf: v.body.csrf, res: v };
  }
  const age = (secs) => psql(`update public.otp_challenges set created_at = created_at - make_interval(secs => ${secs | 0}), expires_at = expires_at - make_interval(secs => ${secs | 0});`);
  return { app, env, call, login, outbox, logs, aiCalls, age };
}
