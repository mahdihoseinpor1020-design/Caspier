'use strict';
// state-sync.js (online build): the platform follows what the bot changed.
// What must hold: inert without the account module; one cheap GET /api/pulse on visibility/focus and every 60 s ONLY while visible;
// the heavy reloads (learner state, premium card, open screen) run only when the server's rev moved; nothing under an open exam;
// hidden tab or waiting account → no requests; a 401/403 asks the account module to re-check; no DOM writes, no innerHTML.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname, '../modules/state-sync.js'), 'utf8');
const tpl = fs.readFileSync(path.join(__dirname, '../index.template.html'), 'utf8');

function world(opts = {}) {
  const docL = {}, winL = {}, intervals = [], calls = [], reloads = { data: 0, premium: 0, home: 0, progress: 0, profile: 0 };
  let rev = opts.rev || 'r1', status = 200, now = 1_000_000;
  const document = { hidden: !!opts.hidden, visibilityState: opts.hidden ? 'hidden' : 'visible', body: { dataset: { view: opts.view || 'home' } },
    addEventListener: (e, fn) => { (docL[e] = docL[e] || []).push(fn); }, querySelector: (s) => (opts.examOpen && /#examScreen\.open/.test(s) ? {} : null) };
  const acc = { phase: 'user', status: opts.accStatus || 'approved', refreshed: 0,
    request: (m, p) => { calls.push(m + ' ' + p); return Promise.resolve(status === 200 ? { ok: true, status: 200, body: { ok: true, rev, premium: { active: true } } } : { ok: false, status, body: { error: 'not_approved' } }); },
    onChange: (fn) => { acc.fire = fn; }, refresh: () => { acc.refreshed++; return Promise.resolve(); } };
  const win = { document, addEventListener: (e, fn) => { (winL[e] = winL[e] || []).push(fn); }, dispatchEvent: () => true, CustomEvent: function (n, o) { this.type = n; this.detail = o.detail; },
    CaspierData: { reload: () => { reloads.data++; return Promise.resolve(); } }, CaspierPremium: { refresh: () => { reloads.premium++; return Promise.resolve(); } },
    loadHome: () => { reloads.home++; return Promise.resolve(); }, loadProgress: () => { reloads.progress++; }, renderProfile: () => { reloads.profile++; } };
  if (!opts.noAccount) win.CaspierAccount = acc;
  const clock = { now: () => now };
  vm.runInNewContext(src, { window: win, Object, JSON, String, Promise, Date: { now: () => clock.now() },
    setInterval: (fn, ms) => { intervals.push({ fn, ms, live: true }); return intervals.length; }, clearInterval: (id) => { if (id && intervals[id - 1]) intervals[id - 1].live = false; } });
  const tick = async () => { for (const t of intervals.filter((x) => x.live)) t.fn(); await new Promise((r) => setTimeout(r, 2)); };
  const fire = async (target, e) => { for (const fn of (target === 'doc' ? docL : winL)[e] || []) fn(); await new Promise((r) => setTimeout(r, 2)); };
  return { win, acc, document, calls, reloads, intervals, tick, fire,
    setRev: (r) => { rev = r; }, setStatus: (s) => { status = s; }, advance: (ms) => { now += ms; },
    live: () => intervals.filter((x) => x.live) };
}

test('Y1 inert without the account module (artifact / standalone build)', () => {
  const w = world({ noAccount: true });
  assert.equal(w.win.CaspierSync, undefined); assert.equal(w.intervals.length, 0);
});

test('Y2 visible: armed every 60 s; first pulse only records the rev; a moved rev reloads data, premium and the open screen', async () => {
  const w = world({ view: 'home' });
  assert.equal(w.live().length, 1); assert.equal(w.live()[0].ms, 60000);
  await w.win.CaspierSync.pull();
  assert.deepEqual(w.calls, ['GET /api/pulse']); assert.equal(w.reloads.data, 0, 'first answer is the baseline');
  w.advance(60000); await w.tick();
  assert.equal(w.calls.length, 2); assert.equal(w.reloads.data, 0, 'same rev → no heavy work');
  w.setRev('r2'); w.advance(60000); await w.tick();
  assert.equal(w.reloads.data, 1); assert.equal(w.reloads.premium, 1); assert.equal(w.reloads.home, 1);
  assert.equal(w.win.CaspierSync.stats.changes, 1);
});

test('Y3 hidden: the timer stops and nothing is requested; coming back (visibilitychange / focus) pulls at once', async () => {
  const w = world();
  w.document.hidden = true; w.document.visibilityState = 'hidden'; await w.fire('doc', 'visibilitychange');
  assert.equal(w.live().length, 0);
  w.advance(600000); await w.tick(); assert.equal(w.calls.length, 0);
  w.document.hidden = false; w.document.visibilityState = 'visible'; w.setRev('r9');
  await w.fire('doc', 'visibilitychange');
  assert.equal(w.calls.length, 1); assert.equal(w.live().length, 1);
  w.advance(1000); await w.fire('win', 'focus');
  assert.equal(w.calls.length, 1, 'a focus right after a pull is throttled (5 s)');
  w.advance(6000); w.setRev('r10'); await w.fire('win', 'focus');
  assert.equal(w.calls.length, 2); assert.equal(w.reloads.data, 1, 'rev moved between the two pulls');
});

test('Y4 a hidden page at start, or an account without access, makes no requests at all', async () => {
  const h = world({ hidden: true }); assert.equal(h.live().length, 0); await h.win.CaspierSync.pull(); assert.equal(h.calls.length, 0);
  const p = world({ accStatus: 'pending' }); await p.win.CaspierSync.pull(); p.advance(60000); await p.tick(); assert.equal(p.calls.length, 0);
});

test('Y5 never repaints under an open exam / practice; the data still reloads so the next screen is fresh', async () => {
  const w = world({ view: 'home', examOpen: true });
  await w.win.CaspierSync.pull(); w.setRev('r2'); w.advance(60000); await w.tick();
  assert.equal(w.reloads.data, 1); assert.equal(w.reloads.home, 0);
  const pr = world({ view: 'practice' });
  await pr.win.CaspierSync.pull(); pr.setRev('r2'); pr.advance(60000); await pr.tick();
  assert.equal(pr.reloads.home + pr.reloads.progress, 0);
  const pg = world({ view: 'progress' });
  await pg.win.CaspierSync.pull(); pg.setRev('r2'); pg.advance(60000); await pg.tick();
  assert.equal(pg.reloads.progress, 1);
});

test('Y6 access lost in the bot (403) → the account module re-checks (and shows the gate); no reloads', async () => {
  const w = world(); await w.win.CaspierSync.pull(); w.setStatus(403); w.advance(60000); await w.tick();
  assert.equal(w.acc.refreshed, 1); assert.equal(w.reloads.data, 0);
});

test('Y7 static: read-only, DOM-free, inlined into the page after the account + premium modules', () => {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|'(POST|PUT|DELETE)'/.test(code));
  assert.match(src, /'\/api\/pulse'/);
  const i = (n) => tpl.indexOf('/*@inline ' + n + '*/');
  assert.ok(i('state-sync.js') > i('premium.js') && i('premium.js') > i('account.js') && i('account.js') > 0);
});
