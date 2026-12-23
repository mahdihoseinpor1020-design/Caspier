// Undefined-identifier scan: finds names that are READ or WRITTEN but never declared anywhere in scope (the bug class
// behind «lmProfile is not defined» — it only blows up at runtime, on the one code path that touches it).
// Dependency-free: it uses the acorn parser that ships inside Node itself, so it needs  --expose-internals.
//   node --expose-internals tools/qa/undef-scan.mjs <file> [<file> ...] [--browser] [--also=<file>,<file>]
//   --browser  adds the browser globals (window, document …);  --also  adds the top-level names of other files
//   (the Mini App is many plain scripts sharing one global scope).
// Exit code 1 when something is undefined and not in tools/qa/undef-baseline.json (a reviewed allow-list).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
let acorn;
try { acorn = require('internal/deps/acorn/acorn/dist/acorn'); } catch { console.error('run with: node --expose-internals tools/qa/undef-scan.mjs <file>'); process.exit(2); }

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith('--'));
const files = args.filter((a) => !a.startsWith('--'));
const browser = flags.includes('--browser');
const also = (flags.find((f) => f.startsWith('--also=')) || '').slice(7).split(',').filter(Boolean);
const updateBaseline = flags.includes('--update-baseline');

const GLOBALS = new Set([...Object.getOwnPropertyNames(globalThis),
  'Response', 'Request', 'Headers', 'fetch', 'crypto', 'WebSocketPair', 'WebSocket', 'caches', 'btoa', 'atob', 'structuredClone',
  'ReadableStream', 'WritableStream', 'TransformStream', 'CompressionStream', 'DecompressionStream', 'TextEncoder', 'TextDecoder',
  'FormData', 'Blob', 'File', 'AbortController', 'AbortSignal', 'URL', 'URLSearchParams', 'setTimeout', 'clearTimeout', 'setInterval',
  'clearInterval', 'queueMicrotask', 'console', 'performance', 'Intl', 'globalThis', 'undefined', 'NaN', 'Infinity', 'arguments',
  'DurableObject', 'EventTarget', 'Event', 'MessageChannel', 'WebAssembly', 'scheduler', 'navigator', 'EdgeRuntime',
  ...(browser ? ['window', 'document', 'localStorage', 'sessionStorage', 'location', 'history', 'screen', 'matchMedia', 'requestAnimationFrame',
    'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'getComputedStyle', 'CustomEvent', 'MutationObserver', 'IntersectionObserver',
    'ResizeObserver', 'PerformanceObserver', 'Image', 'Audio', 'AudioContext', 'webkitAudioContext', 'AudioWorkletNode', 'MediaRecorder', 'indexedDB', 'IDBKeyRange',
    'HTMLElement', 'Element', 'Node', 'NodeList', 'SVGElement', 'DOMParser', 'XMLSerializer', 'FileReader', 'DOMException', 'Notification', 'screen',
    'alert', 'confirm', 'prompt', 'open', 'close', 'postMessage', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'innerWidth', 'innerHeight',
    'visualViewport', 'speechSynthesis', 'SpeechSynthesisUtterance', 'Telegram', 'OffscreenCanvas', 'createImageBitmap', 'ImageData', 'Path2D', 'DOMMatrix',
    'DOMRect', 'getSelection', 'scrollTo', 'scrollBy', 'self', 'top', 'parent', 'frames', 'name', 'event', 'onerror', 'BroadcastChannel', 'ServiceWorker',
    'WebGLRenderingContext', 'Worker', 'SharedWorker', 'XMLHttpRequest', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'TouchEvent', 'Touch', 'InputEvent',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'CSS', 'CSSStyleSheet', 'MediaQueryList', 'Selection', 'Range', 'Text', 'Comment',
    'DocumentFragment', 'AnimationEvent', 'TransitionEvent', 'StorageEvent', 'VisualViewport', 'AudioBuffer', 'MediaStream', 'ImageBitmap', 'SpeechRecognition',
    'webkitSpeechRecognition', 'Lottie', 'lottie', 'gtag', 'confetti', 'Option', 'DataTransfer', 'NodeFilter', 'WebGL2RenderingContext', 'module', 'exports', 'define', 'require'] : [])]);

const baselinePath = path.join(here, 'undef-baseline.json');
const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : {};

function parse(src, file) {
  const opts = { ecmaVersion: 'latest', allowHashBang: true, locations: true, allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true };
  try { return acorn.parse(src, { ...opts, sourceType: 'module' }); } catch (e1) {
    try { return acorn.parse(src, { ...opts, sourceType: 'script' }); } catch (e2) { throw new Error(file + ': ' + e1.message); }
  }
}
function patternNames(p, out = []) {
  if (!p) return out;
  switch (p.type) {
    case 'Identifier': out.push(p.name); break;
    case 'ObjectPattern': for (const q of p.properties) patternNames(q.type === 'RestElement' ? q.argument : q.value, out); break;
    case 'ArrayPattern': for (const q of p.elements) patternNames(q, out); break;
    case 'RestElement': patternNames(p.argument, out); break;
    case 'AssignmentPattern': patternNames(p.left, out); break;
    default: break;
  }
  return out;
}
const isFn = (n) => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
/* every `var` declared anywhere below `n` without crossing a function boundary (var hoists to the function) */
function hoistVars(n, out) {
  if (!n || typeof n.type !== 'string') return;
  if (n.type === 'VariableDeclaration' && n.kind === 'var') for (const d of n.declarations) patternNames(d.id, out);
  if (isFn(n)) { if (n.type === 'FunctionDeclaration' && n.id) { /* name belongs to the enclosing scope: handled by blockDecls */ } return; }
  for (const k of Object.keys(n)) {
    const v = n[k];
    if (Array.isArray(v)) for (const c of v) hoistVars(c, out); else if (v && typeof v.type === 'string') hoistVars(v, out);
  }
}
function blockDecls(body, out) {
  for (const st of body) {
    if (!st) continue;
    if (st.type === 'VariableDeclaration' && st.kind !== 'var') for (const d of st.declarations) patternNames(d.id, out);
    else if (st.type === 'FunctionDeclaration' && st.id) out.push(st.id.name);
    else if (st.type === 'ClassDeclaration' && st.id) out.push(st.id.name);
    else if (st.type === 'ImportDeclaration') for (const s of st.specifiers) out.push(s.local.name);
    else if ((st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration) blockDecls([st.declaration], out);
  }
}
export function topLevelNames(src, file = 'x.js') {
  const ast = parse(src, file), out = [];
  hoistVars(ast, out); blockDecls(ast.body, out);
  return out;
}

export function scan(src, file = 'x.js', extra = []) {
  const ast = parse(src, file);
  const problems = new Map();
  const mkScope = (parent, names = []) => ({ parent, names: new Set(names) });
  const has = (sc, name) => { for (let s = sc; s; s = s.parent) if (s.names.has(name)) return true; return false; };
  const ref = (name, node, sc) => {
    if (has(sc, name) || GLOBALS.has(name)) return;
    const key = name; const arr = problems.get(key) || []; if (arr.length < 3) arr.push(node.loc.start.line); problems.set(key, arr);
  };
  const root = mkScope(null, extra);
  { const v = []; hoistVars(ast, v); blockDecls(ast.body, v); for (const n of v) root.names.add(n); }

  function pattern(p, sc) { /* defaults + computed keys of a binding pattern (the bound names themselves are declarations) */
    if (!p) return;
    switch (p.type) {
      case 'ObjectPattern': for (const q of p.properties) { if (q.type === 'RestElement') pattern(q.argument, sc); else { if (q.computed) visit(q.key, sc); pattern(q.value, sc); } } break;
      case 'ArrayPattern': for (const q of p.elements) pattern(q, sc); break;
      case 'RestElement': pattern(p.argument, sc); break;
      case 'AssignmentPattern': pattern(p.left, sc); visit(p.right, sc); break;
      default: break;
    }
  }
  function fnScope(n, sc) {
    const s = mkScope(sc);
    if (n.type === 'FunctionExpression' && n.id) s.names.add(n.id.name);
    s.names.add('arguments');
    for (const p of n.params) for (const nm of patternNames(p)) s.names.add(nm);
    const v = []; hoistVars(n.body, v); for (const nm of v) s.names.add(nm);
    if (n.body.type === 'BlockStatement') { const b = []; blockDecls(n.body.body, b); for (const nm of b) s.names.add(nm); }
    for (const p of n.params) pattern(p, s);
    if (n.body.type === 'BlockStatement') for (const st of n.body.body) visit(st, s); else visit(n.body, s);
  }
  function visitList(list, sc) { for (const c of list) if (c) visit(c, sc); }
  function visit(n, sc) {
    if (!n || typeof n.type !== 'string') return;
    switch (n.type) {
      case 'Identifier': ref(n.name, n, sc); return;
      case 'MemberExpression': visit(n.object, sc); if (n.computed) visit(n.property, sc); return;
      case 'Property': if (n.computed) visit(n.key, sc); visit(n.value, sc); return;
      case 'PropertyDefinition': case 'MethodDefinition': if (n.computed) visit(n.key, sc); visit(n.value, sc); return;
      case 'LabeledStatement': visit(n.body, sc); return;
      case 'BreakStatement': case 'ContinueStatement': return;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': fnScope(n, sc); return;
      case 'ClassDeclaration': case 'ClassExpression': { const s = mkScope(sc, n.id ? [n.id.name] : []); if (n.superClass) visit(n.superClass, s); visit(n.body, s); return; }
      case 'StaticBlock': { const s = mkScope(sc); const v = []; hoistVars({ type: 'Program', body: n.body }, v); blockDecls(n.body, v); for (const nm of v) s.names.add(nm); visitList(n.body, s); return; }
      case 'CatchClause': { const s = mkScope(sc, n.param ? patternNames(n.param) : []); if (n.param) pattern(n.param, s); visit(n.body, s); return; }
      case 'BlockStatement': { const s = mkScope(sc); const b = []; blockDecls(n.body, b); for (const nm of b) s.names.add(nm); visitList(n.body, s); return; }
      case 'SwitchStatement': { visit(n.discriminant, sc); const s = mkScope(sc); const b = []; for (const c of n.cases) blockDecls(c.consequent, b); for (const nm of b) s.names.add(nm); for (const c of n.cases) { if (c.test) visit(c.test, s); visitList(c.consequent, s); } return; }
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': {
        const s = mkScope(sc); const head = n.type === 'ForStatement' ? n.init : n.left;
        if (head && head.type === 'VariableDeclaration' && head.kind !== 'var') for (const d of head.declarations) for (const nm of patternNames(d.id)) s.names.add(nm);
        if (n.type === 'ForStatement') { visit(n.init, s); visit(n.test, s); visit(n.update, s); } else { visit(n.left, s); visit(n.right, s); }
        visit(n.body, s); return;
      }
      case 'VariableDeclaration': for (const d of n.declarations) { pattern(d.id, sc); if (d.init) visit(d.init, sc); } return;
      case 'ImportDeclaration': case 'ExportAllDeclaration': return;
      case 'ExportNamedDeclaration': if (n.declaration) visit(n.declaration, sc); else for (const sp of n.specifiers || []) if (!n.source) visit(sp.local, sc); return;
      case 'MetaProperty': return;
      default: break;
    }
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'loc' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) visitList(v, sc); else if (v && typeof v.type === 'string') visit(v, sc);
    }
  }
  for (const st of ast.body) visit(st, root);
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!files.length) { console.error('usage: node --expose-internals tools/qa/undef-scan.mjs <file> ...'); process.exit(2); }
  let extra = [];
  for (const f of also) { try { extra = extra.concat(topLevelNames(fs.readFileSync(f, 'utf8'), f)); } catch (e) { console.error('skip --also', f, e.message); } }
  let bad = 0; const next = { ...baseline };
  for (const f of files) {
    let src = fs.readFileSync(f, 'utf8');
    if (/\.html?$/i.test(f)) src = [...src.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n;\n');
    /* browser pages share ONE global scope: a name is "declared" when some script assigns it on the window object (window.X = …, root.X = …) */
    const winNames = browser ? [...src.matchAll(/\b(?:window|self|globalThis|root|global|g|w|G|W)\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)].map((m) => m[1]).concat([...src.matchAll(/defineProperty\(\s*(?:window|self|globalThis)\s*,\s*['"]([\w$]+)['"]/g)].map((m) => m[1])) : [];
    let probs; try { probs = scan(src, f, extra.concat(winNames)); } catch (e) { console.error('PARSE ERROR', e.message); bad++; continue; }
    const allow = new Set(baseline[f] || []);
    const fresh = [...probs.entries()].filter(([n]) => !allow.has(n));
    next[f] = [...probs.keys()].sort();
    console.log((fresh.length ? 'UNDEFINED ' : 'ok        ') + f + '  (' + probs.size + ' flagged, ' + allow.size + ' allowed)');
    for (const [n, lines] of fresh) { console.log('   ' + n + '  line ' + lines.join(', ')); bad++; }
  }
  if (updateBaseline) { fs.writeFileSync(baselinePath, JSON.stringify(next, null, 2) + '\n'); console.log('baseline updated'); process.exit(0); }
  process.exit(bad ? 1 : 0);
}
