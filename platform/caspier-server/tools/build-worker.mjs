// Builds worker/worker.mjs (for tests) and dist/_worker.js (what you upload). No dependencies.
//
// Cloudflare Pages "advanced mode" wants ONE file, so the source is split into small readable parts that are pasted into one scope:
//   worker/worker.src.mjs      the main file; a line  //#include parts/NN-name.mjs  is replaced by that file's text
//   worker/persona.json        the study-coach persona (shared with the app)        -> __PERSONA__
//   worker/brand.json          the product name and bot wording knobs               -> __BRAND__
// Because everything ends up in one scope, two parts must never declare the same top-level name: this script checks that.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { findOldBrand } from './old-brand.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const seen = new Map();                                              // top-level name -> file
const DECL = /^(?:export\s+)?(?:async\s+function\*?|function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/;
const problems = [];
function scan(file, text) {
  for (const line of text.split('\n')) {
    const m = DECL.exec(line);
    if (!m) continue;
    if (seen.has(m[1]) && seen.get(m[1]) !== file) problems.push(`"${m[1]}" is declared in both ${seen.get(m[1])} and ${file}`);
    else if (seen.get(m[1]) === file && /^(?:export\s+)?(?:const|let|class)/.test(line)) problems.push(`"${m[1]}" is declared twice in ${file}`);
    seen.set(m[1], file);
  }
}
function expand(file) {
  const text = rd(file);
  scan(file, text);
  return text.replace(/^\/\/#include (\S+)\s*$/gm, (_, inc) => {
    const f = path.posix.join(path.posix.dirname(file), inc);
    if (!fs.existsSync(path.join(root, f))) throw new Error('missing include ' + inc + ' in ' + file);
    return '/* ---------------------------------------------------------------- ' + inc + ' */\n' + expand(f).trimEnd() + '\n';
  });
}

let full = expand('worker/worker.src.mjs');
const persona = rd('worker/persona.json').trim(), brand = rd('worker/brand.json').trim();
JSON.parse(persona); JSON.parse(brand);
full = full.replace('__PERSONA__', persona).replace('__BRAND__', brand);
if (/__PERSONA__|__BRAND__/.test(full)) problems.push('a placeholder was not injected');
if (/^\/\/#include/m.test(full)) problems.push('an include was not expanded');
{ const old = findOldBrand(full); if (old) problems.push('an old product name is still in the worker: ' + old); }
if (problems.length) { console.error('WORKER BUILD FAILED:\n - ' + problems.join('\n - ')); process.exit(1); }

fs.writeFileSync(path.join(root, 'worker/worker.mjs'), full);
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const prod = full.replace(/^export \{[^}]*\};\s*$/gm, '');           // Pages only needs the default export
if (/^export \{/m.test(prod)) throw new Error('named export left in dist');
fs.writeFileSync(path.join(root, 'dist/_worker.js'), prod);
console.log('built worker.mjs', full.length, '| dist/_worker.js', prod.length, 'bytes |', seen.size, 'top-level names, no clashes');
