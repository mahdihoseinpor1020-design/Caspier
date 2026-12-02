// A local stand-in for "Cloudflare Pages + the Worker + Supabase": serves dist/ the way Pages would (static files + _headers),
// routes /api/* to the REAL Worker code, and talks to the REAL local PostgreSQL through the PostgREST-style shim.
// Test-only extras live under /__test/ and exist ONLY here, never in the Worker.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { startShim } from './helpers.mjs';
import { createApp } from '../worker/worker.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };

function parseHeaders(file) {                                                   // Cloudflare _headers: "pattern" line, then indented "Name: value" lines
  const rules = []; let cur = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) { cur = { pattern: line.trim(), headers: {} }; rules.push(cur); }
    else { const i = line.indexOf(':'); cur.headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim(); }
  }
  return rules;
}
const matches = (pat, p) => pat === p || (pat.endsWith('*') && p.startsWith(pat.slice(0, -1)));

export async function startSite({ dist, env: extraEnv = {}, deps = {} } = {}) {
  const shim = await startShim();
  const outbox = [], aiCalls = [], tg = { sent: [] };
  const sms = { capture: { name: 'capture', missing: () => [], async send({ local, code }) { outbox.push({ local, code, at: Date.now() }); return { ok: true, id: 'x' }; } } };
  const ai = { fake: { missing: () => [], model: () => 'fake-1', async chat(a) { aiCalls.push(a); return { ok: true, text: 'این یک پاسخ آزمایشی از سرور است برای: ' + String(a.messages[a.messages.length - 1].content).slice(0, 40) }; } } };
  const app = createApp({ sms, ai, log: () => {}, ...deps });
  const ASSETS = { async fetch(req) {                                              // the static layer behind the Worker (what Pages' ASSETS binding is)
    const p = decodeURIComponent(new URL(req.url).pathname).replace(/\/{2,}/g, '/'), file = path.join(dist, p);
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response('not found', { status: 404 });
    return new Response(fs.readFileSync(file), { headers: { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' } });
  } };
  const routes = JSON.parse(fs.readFileSync(path.join(dist, '_routes.json'), 'utf8'));
  const viaWorker = (p) => routes.include.some((x) => matches(x, p)) && !routes.exclude.some((x) => matches(x, p));   // Cloudflare Pages: which requests invoke the Worker
  const env = { SUPABASE_URL: shim.url, SUPABASE_SECRET_KEY: 'sb_secret_test', APP_SECRET: 'e2e-secret-'.repeat(5), SMS_PROVIDER: 'capture', AI_PROVIDER: 'fake', AI_API_KEY: 'k', ASSETS, ...extraEnv };
  const rules = parseHeaders(path.join(dist, '_headers'));

  const server = http.createServer((req, res) => {
    const chunks = []; req.on('data', (d) => chunks.push(d));
    req.on('end', async () => {
      try {
        const base = 'http://' + req.headers.host, u = new URL(req.url, base), p = u.pathname;
        if (p === '/__test/outbox') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(outbox)); return; }
        if (p === '/__test/ai') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(aiCalls.map((c) => ({ n: c.messages.length, last: c.messages[c.messages.length - 1].content, system: c.system || '' })))); return; }
        if (p.startsWith('/api/') || viaWorker(p)) {
          const h = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && k !== 'host') h.set(k, v);
          h.set('cf-connecting-ip', req.headers['x-test-ip'] || req.socket.remoteAddress.replace('::ffff:', ''));       // test-only: lets one machine play many visitors
          const body = chunks.length && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined;
          const r = await app.fetch(new Request(u.href, { method: req.method, headers: h, body }), env, {});
          const out = {}; r.headers.forEach((v, k) => { out[k] = v; });
          const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : []; if (sc.length) out['set-cookie'] = sc;
          res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer())); return;
        }
        let rel = decodeURIComponent(p); if (rel.endsWith('/')) rel += 'index.html';
        const file = path.join(dist, rel);
        if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, { 'content-type': 'text/plain' }).end('not found'); return; }
        const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' };
        for (const r of rules) if (matches(r.pattern, p) || (rel === '/index.html' && matches(r.pattern, '/'))) Object.assign(headers, r.headers);
        res.writeHead(200, headers).end(fs.readFileSync(file));
      } catch (e) { res.writeHead(500).end('test server error: ' + e.message); }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + server.address().port;
  return { url, env, outbox, aiCalls, shim, close: async () => { await new Promise((r) => server.close(r)); await shim.close(); } };
}
