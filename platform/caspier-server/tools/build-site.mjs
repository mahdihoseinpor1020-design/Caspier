#!/usr/bin/env node
// Builds the folder you upload to Cloudflare Pages:  server/dist/
//   _private/app.dat (the app, served ONLY to approved sessions) · _private/gate.dat (the tiny gate page everyone else gets) · _worker.js (the the server API) · sw.js · manifest · icons · _headers · _routes.json
// and checks it against the platform's limits. No network, no dependencies.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { findOldBrand } from './old-brand.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const caspier = path.resolve(process.env.CASPIER_SRC || path.join(root, '../caspier-src'));
const dist = path.join(root, 'dist');
const run = (cmd, args, opts) => { const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts }); if (r.status !== 0) throw new Error(cmd + ' ' + args.join(' ') + ' failed'); };

fs.rmSync(dist, { recursive: true, force: true }); fs.mkdirSync(dist, { recursive: true });
run('node', [path.join(root, 'tools/build-worker.mjs')]);                                   // writes dist/_worker.js
run('node', [path.join(caspier, 'app/build.mjs')], { cwd: caspier, env: { ...process.env, CASPIER_TARGET: 'online', CASPIER_OUT: dist } });
fs.rmSync(path.join(dist, 'csp.txt'), { force: true });

const html = fs.readFileSync(path.join(dist, 'index.html'));
/* ---- the app leaves the public folder: the Worker decides per request which of the two documents a visitor receives ---- */
fs.mkdirSync(path.join(dist, '_private'), { recursive: true });
fs.renameSync(path.join(dist, 'index.html'), path.join(dist, '_private/app.dat'));
const brand = JSON.parse(fs.readFileSync(path.join(root, 'worker/brand.json'), 'utf8'));
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let gate = fs.readFileSync(path.join(root, 'site/gate.html'), 'utf8').replace('__BRAND__', () => esc(brand.name)).replace('__BRAND__', () => esc(brand.name)).replace('__TAGLINE__', () => esc(brand.tagline || ''));
const gateScripts = [...gate.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => crypto.createHash('sha256').update(m[1], 'utf8').digest('base64'));
if (gateScripts.length !== 1) throw new Error('gate.html must contain exactly one inline script');
const gateCsp = ["default-src 'none'", "script-src 'sha256-" + gateScripts[0] + "'", "style-src 'unsafe-inline'", "img-src 'self' data:", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'", "require-trusted-types-for 'script'"].join('; ');
gate = gate.replace('__CSP__', () => gateCsp);
fs.writeFileSync(path.join(dist, '_private/gate.dat'), gate);
const build = crypto.createHash('sha256').update(html).digest('hex').slice(0, 12);
fs.mkdirSync(path.join(dist, 'icons'), { recursive: true });
for (const f of fs.readdirSync(path.join(caspier, 'app/pwa/icons'))) fs.copyFileSync(path.join(caspier, 'app/pwa/icons', f), path.join(dist, 'icons', f));
for (const f of ['manifest.webmanifest', '_headers', '_routes.json', 'robots.txt']) fs.copyFileSync(path.join(root, 'site', f), path.join(dist, f));
fs.writeFileSync(path.join(dist, 'sw.js'), fs.readFileSync(path.join(root, 'site/sw.js'), 'utf8').replace('__BUILD__', build));

/* ---- checks against Cloudflare Pages limits (documented: 20 000 files, 25 MiB per file; _headers: 100 rules, 2 000 chars per line) ---- */
const problems = [];
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const files = walk(dist);
for (const f of files) { const n = fs.statSync(f).size; if (n > 25 * 1024 * 1024) problems.push('too big: ' + path.relative(dist, f)); }
for (const required of ['_private/app.dat', '_private/gate.dat', '_worker.js', 'sw.js', 'manifest.webmanifest', '_headers', '_routes.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png']) if (!fs.existsSync(path.join(dist, required))) problems.push('missing: ' + required);
if (fs.existsSync(path.join(dist, 'index.html'))) problems.push('index.html must not be a public file any more');
const gateText = fs.readFileSync(path.join(dist, '_private/gate.dat'), 'utf8');
if (/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(gateText)) problems.push('gate page uses a DOM/code-injection sink');
if (/__(CSP|BRAND|TAGLINE)__/.test(gateText)) problems.push('gate page still has an unfilled placeholder');
for (const f of ['_private/app.dat', '_private/gate.dat', '_worker.js', 'sw.js', 'manifest.webmanifest']) {      /* no trace of the old identities may ship (long base64 runs — fonts — are skipped: they can contain any letters) */
  const old = findOldBrand(fs.readFileSync(path.join(dist, f), 'utf8')); if (old) problems.push('old brand trace in ' + f + ': ' + old);
}
if (gateText.length > 40 * 1024) problems.push('gate page is not tiny any more (> 40 KB)');
if (/caspier-brain|local-ai|CaspierMark|cs-host/.test(gateText)) problems.push('gate page contains app code');
{ /* routing proof: every request that could reach the app must pass through the Worker. Public static files may bypass it; the private folder never. */
  const rt = JSON.parse(fs.readFileSync(path.join(dist, '_routes.json'), 'utf8'));
  const hit = (pat, p) => pat === p || (pat.endsWith('*') && p.startsWith(pat.slice(0, -1)));
  const viaWorker = (p) => rt.include.some((x) => hit(x, p)) && !rt.exclude.some((x) => hit(x, p));
  for (const p of ['/', '/index.html', '/app', '/app.html', '/_private/app.dat', '/_private/gate.dat', '/anything']) if (!viaWorker(p)) problems.push('_routes.json lets ' + p + ' bypass the Worker');
  for (const p of ['/icons/icon-192.png', '/manifest.webmanifest', '/sw.js']) if (viaWorker(p)) problems.push('_routes.json sends public static ' + p + ' through the Worker (wasteful)');
}
const hdr = fs.readFileSync(path.join(dist, '_headers'), 'utf8').split('\n');
if (hdr.some((l) => l.length > 2000)) problems.push('_headers line > 2000 chars');
if (hdr.filter((l) => l && !/^\s/.test(l)).length > 100) problems.push('_headers has more than 100 rules');
JSON.parse(fs.readFileSync(path.join(dist, '_routes.json'), 'utf8'));
JSON.parse(fs.readFileSync(path.join(dist, 'manifest.webmanifest'), 'utf8'));
const text = html.toString('utf8');
if (/api\.gapgpt\.app/.test(text)) problems.push('a third-party LLM origin is still in the online page');
if (/\b(sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})/.test(text)) problems.push('something that looks like an API key / JWT is in the online page');
if (!/<link rel="manifest" href="\/manifest\.webmanifest">/.test(text)) problems.push('manifest link missing');
if (!/trusted-types caspier-parse caspier-sw/.test(text)) problems.push('online CSP not applied');
if (problems.length) { console.error('SITE CHECK FAILED:\n - ' + problems.join('\n - ')); process.exit(1); }
console.log('site ok · build ' + build + ' · ' + files.length + ' files · index.html ' + (html.length / 1048576).toFixed(2) + ' MiB · _worker.js ' + (fs.statSync(path.join(dist, '_worker.js')).size / 1024).toFixed(0) + ' KiB');
