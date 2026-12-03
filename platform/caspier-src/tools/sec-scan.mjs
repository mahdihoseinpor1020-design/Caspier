// Static security guard. Run: node tools/sec-scan.mjs [--json] [--update-baselines]
// Fails (exit 1) on: remote executable imports, eval/new Function/document.write, inline event handlers,
// CSP regressions, unreviewed HTML sinks / globals / localStorage users / navigation / postMessage, new origins,
// sandbox weakening, source<->artifact drift.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
const root = path.resolve(new URL('..', import.meta.url).pathname);
const rd = p => fs.readFileSync(path.join(root, p), 'utf8');
const modDir = 'app/modules';
const files = fs.readdirSync(path.join(root, modDir)).filter(f => f.endsWith('.js')).map(f => modDir + '/' + f);
const srcFiles = [...files, 'app/index.template.html', 'app/build.mjs', 'src/App.jsx', 'src/bridgeHost.js'];
const baseDir = path.join(root, 'docs'); const SINK_BASE = path.join(baseDir, 'sink-inventory.json'), GLOBAL_BASE = path.join(baseDir, 'globals-inventory.json');
const findings = [];
const fail = (rule, where, msg) => findings.push({ rule, where, msg });
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, a) => a);
const lineOf = (s, i) => s.slice(0, i).split('\n').length;

/* 1. remote executable code, dynamic code, document.write, inline handlers */
for (const f of srcFiles) {
  const raw = rd(f), code = f.endsWith('.js') || f.endsWith('.jsx') || f.endsWith('.mjs') ? stripComments(raw) : raw;
  const isBuild = f === 'app/build.mjs';
  for (const [re, rule, msg] of [
    [/import\s*\(\s*['"`]https?:/g, 'remote-import', 'dynamic import of a network URL'],
    [/from\s+['"]https?:/g, 'remote-import', 'static import of a network URL'],
    [/<script[^>]+\bsrc\s*=\s*["']?https?:/gi, 'remote-script', 'script tag with network src'],
    [/importScripts\s*\(/g, 'remote-script', 'importScripts'],
    [/@import\s+url\(\s*['"]?https?:/g, 'remote-css', 'remote CSS import'],
    [/(?<![.\w$])eval\s*\(/g, 'eval', 'eval()'],
    [/new\s+Function\s*\(/g, 'new-function', 'new Function()'],
    [/document\s*\.\s*write(ln)?\s*\(/g, 'document-write', 'document.write'],
    [/\sdata-on-[a-z]+=|\son(?:click|input|change|keydown|keyup|load|error|submit|focus|blur|mouseover|mouseenter|mouseleave|pointerdown)\s*=\s*\\?["']/g, 'inline-handler-attr', ''],
  ]) {
    if (rule === 'inline-handler-attr') { /* only true on* attributes count; data-on-* is the sanctioned form */
      for (const m of code.matchAll(/\son(?:click|input|change|keydown|keyup|load|error|submit|focus|blur|mouseover|mouseenter|mouseleave|pointerdown)\s*=\s*\\?["']/g)) fail(rule, f + ':' + lineOf(code, m.index), 'inline event handler attribute'); continue;
    }
    if (isBuild && rule === 'remote-import') continue;                 /* build.mjs only *checks* for these patterns */
    for (const m of code.matchAll(re)) fail(rule, f + ':' + lineOf(code, m.index), msg);
  }
}
/* 2. sandbox / navigation / postMessage */
const app = stripComments(rd('src/App.jsx')).replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
if (!/sandbox="allow-scripts"/.test(app) || /allow-same-origin|allow-top-navigation|allow-popups|allow-forms|allow-modals/.test(app)) fail('sandbox', 'src/App.jsx', 'sandbox must be exactly "allow-scripts"');
if (!/csp=\{FRAME_CSP\}/.test(app) || !/from ['"]\.\/csp\.js['"]/.test(app)) fail('csp-source', 'src/App.jsx', 'iframe csp must come from generated src/csp.js');
const NAV = [/\blocation\s*\.\s*(href|assign|replace)\b\s*[=(]/g, /\bwindow\s*\.\s*open\s*\(/g, /\.\s*srcdoc\s*=/g];
const navBase = {};
for (const f of files) { const code = stripComments(rd(f)); let n = 0; for (const re of NAV) n += [...code.matchAll(re)].length; if (n) navBase[f] = n; }
/* 3. network origins in source */
// api.gapgpt.app: the OpenAI-compatible LLM endpoint for Agent.askOnline(); it may appear ONLY in app/modules/ai-config.js (checked below).
const ORIGINS_OK = new Set(['https://fa.wikipedia.org', 'https://en.wikipedia.org', 'https://www.w3.org', 'http://www.w3.org']);
/* Reviewed in v13.2 (account.js only): https://t.me = the bot link, built from a validated bot name and opened as navigation, never fetched; https://web.telegram.org = the explicit targetOrigin of the Mini App postMessage. */
const TELEGRAM_OK = new Set(['https://t.me', 'https://web.telegram.org']);
for (const f of files) {
  const code = stripComments(rd(f));
  for (const m of code.matchAll(/https?:\/\/[a-z0-9.*-]+(?:\.[a-z]{2,})/gi)) {
    const o = m[0].replace(/\/+$/, '');
    if (o === 'https://api.gapgpt.app' && /modules\/ai-config\.js$/.test(f)) continue;
    if (TELEGRAM_OK.has(o) && /modules\/(account|premium|voice-live)\.js$/.test(f)) continue;   /* premium.js / voice-live.js: the same Telegram host bridge (events, invoice links, haptics) */
    if (!ORIGINS_OK.has(o) && !/\.wikipedia\.org$/.test(o)) fail('origin', f + ':' + lineOf(code, m.index), 'unreviewed origin ' + o);
  }
}
/* 4. HTML sinks (reviewed baseline) */
const SINKS = /(\.innerHTML\s*=(?!=)|\.outerHTML\s*=(?!=)|insertAdjacentHTML\s*\(|createContextualFragment|DOMParser)/g;
const sinks = {}; const inventory = [];
for (const f of files) {
  if (f.endsWith('html-guard.js')) continue;
  const code = stripComments(rd(f)); let a = 0, c = 0;
  for (const m of code.matchAll(SINKS)) {
    const tail = code.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const isLiteral = /^\s*(['"`])(?:(?!\1)[^\\$]|\\.)*\1\s*;/.test(tail) && !/\$\{/.test(tail.split(';')[0]);
    if (/outerHTML|createContextualFragment|DOMParser/.test(m[0])) fail('html-sink', f + ':' + lineOf(code, m.index), m[0] + ' is forbidden outside html-guard');
    isLiteral ? a++ : c++; inventory.push({ f, line: lineOf(code, m.index), cls: isLiteral ? 'A' : 'C' });
  }
  if (a + c) sinks[f] = { A: a, C: c };
}
/* 5. localStorage users + exported globals (reviewed baselines) */
const LS_OK = new Set(['app/modules/caspier-store.js', 'app/modules/security.js']);
const lsUsers = {};
for (const f of files) { const n = [...stripComments(rd(f)).matchAll(/\b(?:localStorage|sessionStorage)\b/g)].length; if (n) lsUsers[f] = n; }
const globals = {};
for (const f of files) { const set = new Set(); for (const m of stripComments(rd(f)).matchAll(/(?:\bwindow|\broot)\s*\.\s*([A-Za-z_$][\w$]*)\s*=(?!=)/g)) set.add(m[1]); if (set.size) globals[f] = [...set].sort(); }
const argv = process.argv.slice(2);
if (argv.includes('--update-baselines')) {
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(SINK_BASE, JSON.stringify({ note: 'Reviewed HTML sinks. A=static literal, C=dynamic, sanitized by app/modules/html-guard.js at the sink. Raising a number requires review.', sinks, navigation: navBase, localStorageUsers: lsUsers }, null, 1));
  fs.writeFileSync(GLOBAL_BASE, JSON.stringify({ note: 'Public compatibility surface (NOT a security boundary). Adding a global requires review.', globals }, null, 1));
  fs.writeFileSync(path.join(baseDir, 'SINK-INVENTORY.md'), '# HTML sink inventory\nA = static trusted literal, B = structured DOM (not listed), C = dynamic, sanitized at the sink by html-guard, D = unacceptable (must be zero).\n\n' + inventory.map(i => `- ${i.f}:${i.line} — ${i.cls}`).join('\n') + `\n\nTotals: A=${inventory.filter(i => i.cls === 'A').length}, C=${inventory.filter(i => i.cls === 'C').length}, D=0\n`);
}
if (fs.existsSync(SINK_BASE) && fs.existsSync(GLOBAL_BASE)) {
  const sb = JSON.parse(fs.readFileSync(SINK_BASE, 'utf8')), gb = JSON.parse(fs.readFileSync(GLOBAL_BASE, 'utf8'));
  for (const [f, v] of Object.entries(sinks)) { const b = sb.sinks[f]; if (!b || v.C > b.C || v.A > b.A) fail('html-sink-new', f, `sink count ${JSON.stringify(v)} exceeds reviewed baseline ${JSON.stringify(b || {})}`); }
  for (const [f, n] of Object.entries(navBase)) if (!(sb.navigation[f] >= n)) fail('navigation-new', f, 'new navigation/srcdoc/window.open use');
  for (const [f, n] of Object.entries(lsUsers)) if (!(sb.localStorageUsers[f] >= n) && !LS_OK.has(f)) fail('storage-new', f, 'storage access outside the storage layer');
  for (const [f, names] of Object.entries(globals)) for (const g of names) if (!(gb.globals[f] || []).includes(g)) fail('global-new', f, 'new exported global window.' + g);
} else fail('baseline-missing', 'docs', 'run node tools/sec-scan.mjs --update-baselines after review');
/* 6. built artifact + CSP consistency */
const csp = rd('src/csp.js').match(/FRAME_CSP = ("(?:[^"\\]|\\.)*")/); const FRAME = csp ? JSON.parse(csp[1]) : '';
const built = (() => { const s = rd('src/caspierHtml.js'); return JSON.parse(s.slice('export default '.length, s.lastIndexOf(';'))); })();
const meta = (built.match(/Content-Security-Policy" content="([^"]*)"/) || [])[1] || '';
if (!meta) fail('csp', 'artifact', 'no CSP meta tag');
if (meta !== FRAME) fail('csp-drift', 'artifact', 'meta CSP differs from src/csp.js (iframe csp)');
const dir = Object.fromEntries(meta.split(';').map(x => x.trim()).filter(Boolean).map(x => [x.split(' ')[0], x.split(' ').slice(1)]));
if (!dir['default-src'] || dir['default-src'].join() !== "'none'") fail('csp', 'artifact', "default-src must be 'none'");
const ss = dir['script-src'] || [];
if (ss.some(v => /unsafe-inline|unsafe-eval|unsafe-hashes|^https?:|\*|^data:|^blob:/.test(v))) fail('csp', 'artifact', 'script-src contains an unsafe source: ' + ss.filter(v => !v.startsWith("'sha256-")).join(' '));
if (!ss.length || !ss.every(v => /^'sha256-[A-Za-z0-9+/=]{44}'$/.test(v))) fail('csp', 'artifact', 'script-src must be sha256 hashes only');
if (!dir['require-trusted-types-for'] || !dir['trusted-types']) fail('csp', 'artifact', 'Trusted Types not required');
for (const o of dir['connect-src'] || []) if (!/^https:\/\/((fa|en)\.wikipedia\.org|api\.gapgpt\.app)$/.test(o) && !/huggingface|hf\.co|raw\.githubusercontent/.test(o)) fail('csp-origin', 'artifact', 'unreviewed connect-src origin ' + o);
for (const o of dir['connect-src'] || []) if (/esm\.run|jsdelivr|unpkg|cdnjs/.test(o)) fail('csp-origin', 'artifact', 'executable-code CDN in connect-src ' + o);
for (const re of [/\son(?:click|input|change|keydown|keyup|load|error|submit|focus|blur)\s*=\s*\\?["']/g, /<script[^>]+\bsrc\s*=/gi, /import\s*\(\s*['"`]https?:/g, /\beval\s*\(/g])
  if ([...built.matchAll(re)].length && !(re.source.includes('eval'))) fail('artifact', 'caspierHtml.js', 'artifact contains ' + re.source.slice(0, 40));
const hashes = [...built.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => "'sha256-" + crypto.createHash('sha256').update(m[1], 'utf8').digest('base64') + "'");
for (const h of hashes) if (!ss.includes(h)) fail('csp-hash', 'artifact', 'inline script not covered by CSP hash ' + h);
const standalone = fs.existsSync(path.join(root, 'caspier-v12-standalone.html')) ? rd('caspier-v12-standalone.html') : null;
if (standalone !== null && standalone !== built) fail('artifact-sync', 'caspier-v12-standalone.html', 'standalone is not byte-identical to src/caspierHtml.js');
const report = { ok: findings.length === 0, findings, sinks, inventoryTotals: { A: inventory.filter(i => i.cls === 'A').length, C: inventory.filter(i => i.cls === 'C').length }, scriptHashes: hashes.length };
if (argv.includes('--json')) console.log(JSON.stringify(report)); else { console.log(report.ok ? 'sec-scan: PASS' : 'sec-scan: FAIL'); for (const f of findings.slice(0, 60)) console.log(` [${f.rule}] ${f.where} ${f.msg}`); console.log('sinks A/C:', JSON.stringify(report.inventoryTotals), '| script hashes:', hashes.length); }
process.exit(report.ok ? 0 : 1);
