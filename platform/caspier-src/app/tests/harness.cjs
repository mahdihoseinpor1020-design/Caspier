// Loads the real browser modules into an isolated VM "window" (no DOM needed
// for the learning stack). Every test gets a fresh, independent app instance.
const fs = require('fs'), vm = require('vm'), path = require('path');
const MOD = path.join(__dirname, '..', 'modules');
function load(names, opts) {
  opts = opts || {};
  const store = new Map();
  const localStorage = opts.noStorage ? undefined : {
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => { if (opts.failWrites) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } store.set(k, String(v)); },
    removeItem: k => store.delete(k), key: i => Array.from(store.keys())[i], get length() { return store.size; }
  };
  const win = { crypto: require('node:crypto').webcrypto, console, setTimeout, clearTimeout, Date, Math, JSON, Promise, location: { search: '' }, navigator: { onLine: true }, localStorage };
  win.window = win; win.globalThis = win;
  win.__CASPIER_TEST_STRICT = true;                       // security.js: duplicate KSafe.on() throws (read once, then removed)
  Object.assign(win, opts.globals || {});               // e.g. __CASPIER_TEST_NOLOCK for tests that must register tools / planners
  const ctx = vm.createContext(win);
  /* the shipped ai-config.js has NO key (a key must never live in client code); the tests that exercise the online path inject a throw-away one */
  names.forEach(n => { let src = fs.readFileSync(path.join(MOD, n), 'utf8'); if (n === 'ai-config.js') src = src.replace(/key: '',/, "key: 'sk-test-0000000000000000',"); vm.runInContext(src, ctx, { filename: n }); });
  win.__store = store;
  return win;
}
const STACK = ['security.js', 'caspier-store.js', 'learning-engine.js', 'concept-graph.js', 'adaptive-engine.js', 'demo-backend.js'];
function app(opts) { return load(STACK, opts); }
function engineOnly() { return load(['concept-graph.js', 'adaptive-engine.js']); }
module.exports = { load, app, engineOnly, STACK };
