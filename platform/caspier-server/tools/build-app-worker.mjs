#!/usr/bin/env node
// Packs the SAME platform build (dist/, made by tools/build-site.mjs) as a Cloudflare WORKER with static assets, so the platform
// also lives on a *.workers.dev host (pages.dev is filtered in Iran; workers.dev is not). Free plan only: static assets are free,
// the script stays far below the 3 MB limit, no new bindings.
//
//   dist-worker/worker.js   = dist/_worker.js, unchanged (it already reads every document through env.ASSETS)
//   dist-worker/public/     = dist/ minus the Pages-only files (_worker.js, _routes.json): the Worker's static assets
//   wrangler.app.toml       = the Worker's config (committed). Its [assets].run_worker_first plays the role of Pages' _routes.json
//
// Workers' asset layer answers an existing file BEFORE the Worker runs unless run_worker_first says otherwise, so the routing
// proof below is the security check: /_private/* (the app itself) must never be served without the Worker's session check.
// No network, no dependencies.  Usage: node tools/build-app-worker.mjs   (after tools/build-site.mjs)
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const out = path.join(root, 'dist-worker');
const pub = path.join(out, 'public');
export const APP_WORKER_NAME = 'caspier-app';
export const APP_WORKER_URL = 'https://caspier-app.mahdi-hoseinpor1020.workers.dev';
const PAGES_ONLY = new Set(['_worker.js', '_routes.json']);

/* run_worker_first patterns from wrangler.app.toml (tiny TOML reader for the one array we need) */
export function readRunWorkerFirst(tomlText) {
  const m = /^\s*run_worker_first\s*=\s*\[([\s\S]*?)\]/m.exec(tomlText);
  if (!m) return null;
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
}
/* Workers semantics: a path runs the Worker first if it matches a positive pattern and no "!" pattern. */
export function viaWorker(patterns, p) {
  const hit = (pat, q) => pat === q || (pat.endsWith('*') && q.startsWith(pat.slice(0, -1)));
  return patterns.filter((x) => !x.startsWith('!')).some((x) => hit(x, p)) && !patterns.filter((x) => x.startsWith('!')).some((x) => hit(x.slice(1), p));
}

export function build() {
  if (!fs.existsSync(path.join(dist, '_worker.js'))) throw new Error('dist/ is missing: run node tools/build-site.mjs first');
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(pub, { recursive: true });
  fs.copyFileSync(path.join(dist, '_worker.js'), path.join(out, 'worker.js'));
  const walk = (d, rel = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const r = rel ? rel + '/' + e.name : e.name;
    return e.isDirectory() ? walk(path.join(d, e.name), r) : [r];
  });
  for (const rel of walk(dist)) {
    if (PAGES_ONLY.has(rel)) continue;
    fs.mkdirSync(path.dirname(path.join(pub, rel)), { recursive: true });
    fs.copyFileSync(path.join(dist, rel), path.join(pub, rel));
  }

  const problems = [];
  const toml = fs.readFileSync(path.join(root, 'wrangler.app.toml'), 'utf8');
  if (!new RegExp('^name\\s*=\\s*"' + APP_WORKER_NAME + '"', 'm').test(toml)) problems.push('wrangler.app.toml: name must be ' + APP_WORKER_NAME);
  if (!/^main\s*=\s*"dist-worker\/worker\.js"/m.test(toml)) problems.push('wrangler.app.toml: main must be dist-worker/worker.js');
  if (!/^directory\s*=\s*"dist-worker\/public"/m.test(toml)) problems.push('wrangler.app.toml: [assets] directory must be dist-worker/public');
  if (!/^binding\s*=\s*"ASSETS"/m.test(toml)) problems.push('wrangler.app.toml: [assets] binding must be ASSETS (the worker calls env.ASSETS.fetch)');
  const rwf = readRunWorkerFirst(toml);
  if (!rwf) problems.push('wrangler.app.toml: [assets] run_worker_first is missing');
  else {
    /* the same routing proof build-site.mjs runs on _routes.json, now on the Workers rules */
    for (const p of ['/', '/index.html', '/app', '/app.html', '/_private/app.dat', '/_private/gate.dat', '/api/health', '/anything']) if (!viaWorker(rwf, p)) problems.push('run_worker_first lets ' + p + ' bypass the Worker');
    for (const p of ['/icons/icon-192.png', '/manifest.webmanifest', '/sw.js', '/robots.txt']) if (viaWorker(rwf, p)) problems.push('run_worker_first sends public static ' + p + ' through the Worker (costs free-plan requests)');
    /* and it must say exactly what _routes.json says, so Pages and Workers never drift apart */
    const rt = JSON.parse(fs.readFileSync(path.join(dist, '_routes.json'), 'utf8'));
    const want = [...rt.include, ...rt.exclude.map((x) => '!' + x)];
    if (JSON.stringify([...rwf].sort()) !== JSON.stringify([...want].sort())) problems.push('run_worker_first ' + JSON.stringify(rwf) + ' differs from _routes.json ' + JSON.stringify(want));
  }
  for (const f of PAGES_ONLY) if (fs.existsSync(path.join(pub, f))) problems.push(f + ' must not be a public asset');
  for (const f of ['_private/app.dat', '_private/gate.dat', '_headers', 'sw.js', 'manifest.webmanifest', 'icons/icon-192.png']) if (!fs.existsSync(path.join(pub, f))) problems.push('missing asset ' + f);
  const files = walk(pub);
  if (files.length > 20000) problems.push('more than 20 000 assets (free plan)');
  for (const f of files) if (fs.statSync(path.join(pub, f)).size > 25 * 1024 * 1024) problems.push('asset > 25 MiB: ' + f);
  const js = fs.readFileSync(path.join(out, 'worker.js'));
  if (/\bCF_PAGES\b/.test(js.toString('utf8'))) problems.push('worker depends on the Pages-only CF_PAGES variable');
  if (/^\s*import\s/m.test(js.toString('utf8'))) problems.push('worker.js has an import: it must stay one self-contained module');
  if (js.length > 1024 * 1024) problems.push('worker.js > 1 MiB (free plan limit is 3 MB gzip; keep a wide margin)');
  if (problems.length) { console.error('APP WORKER CHECK FAILED:\n - ' + problems.join('\n - ')); process.exit(1); }
  console.log('app worker ok · ' + APP_WORKER_NAME + ' · ' + files.length + ' assets · worker.js ' + (js.length / 1024).toFixed(0) + ' KiB · ' + APP_WORKER_URL);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build();
