const test = require('node:test'), assert = require('node:assert/strict');
const path = require('path');
const { app, load } = require('./harness.cjs');
const fs = require('fs'), vm = require('vm');
const MOD = path.join(__dirname, '..', 'modules');
const extend = (w, names) => names.forEach(n => vm.runInContext(fs.readFileSync(path.join(MOD, n), 'utf8'), w, { filename: n }));

test('T1 clean() strips __proto__ pollution, keeps foo', () => {
  const w = app();
  const o = w.KSafe.clean(JSON.parse('{"__proto__":{"polluted":true},"foo":1}'));
  assert.equal({}.polluted, undefined);
  assert.equal(o.polluted, undefined);
  assert.equal(o.foo, 1);
  const o2 = w.KSafe.clean(JSON.parse('{"__pro\\"to__":{"x":1},"constructor":1,"ok":2}'));
  assert.equal(Object.keys(o2).join(), 'ok');
});

test('T2 FORBIDDEN is null-proto with OWN __proto__/constructor/prototype', () => {
  const F = app().KSafe.FORBIDDEN;
  assert.equal(Object.getPrototypeOf(F), null);
  for (const k of ['__proto__', 'constructor', 'prototype']) assert.ok(Object.prototype.hasOwnProperty.call(F, k), k);
});

test('T3 task renderer: poisoned id never reaches markup; uuid only', () => {
  const w = load(['security.js']);
  w.localStorage.setItem('caspier_tasks', JSON.stringify([{ id: "1);alert(1);//", t: 'hi', d: false }, { id: 1700000000000, t: 'num', d: false }]));
  extend(w, ['caspier-store.js']);                                   // migrate() runs over the poisoned legacy key
  assert.equal(w.CaspierStore.load('tasks').length, 1);              // string id dropped, numeric id re-keyed
  // direct poison in the NEW key (envelope) must be dropped too
  w.CaspierStore.save('tasks', [{ id: "1);alert(1);//", t: 'evil', d: false }, { id: w.KSafe.uuid(), t: 'ok', d: false, extra: 1 }]);
  w.document = { addEventListener() {}, getElementById() { return { addEventListener() {} }; } };
  w.CaspierBrain = { normalize: x => x.replace(/\u200c/g, ' '), categories: {}, respond() { return null; } };
  try { extend(w, ['brain-bridge.js']); } catch (e) { /* later DOM wiring may throw; Tasks is defined first */ }
  w.CaspierTasks.add('safe'); w.CaspierTasks.add('<img onerror=x>');
  const html = w.CaspierBrainUI.answer('تسک‌هام').html;
  assert.ok(!/onclick/i.test(html) && !html.includes('alert(1)') && !html.includes('<img'));
  const ids = [...html.matchAll(/data-id="([^"]*)"/g)].map(m => m[1]);
  assert.ok(ids.length >= 2 && ids.every(i => w.KSafe.isUuid(i)));
  assert.doesNotThrow(() => w.CaspierTasks.toggle("1);alert(1);//"));
});

test('T4 esc covers backtick and double quote', () => {
  const w = app();
  const s = w.KSafe.esc('a`b"c\'d<e>&');
  assert.ok(s.includes('&#96;') && s.includes('&quot;') && !/[`"'<>]/.test(s));
});

test('T5 isAllowedKey exact; legacy keys migrate then disappear', () => {
  const w = load(['security.js']);
  assert.equal(w.KSafe.isAllowedKey('caspier:tasks'), true);
  assert.equal(w.KSafe.isAllowedKey('caspier_tasks'), false);
  assert.equal(w.KSafe.isAllowedKey(['caspier:tasks']), false);
  assert.equal(w.KSafe.isAllowedKey('caspier:__proto__'), false);
  assert.equal(w.KSafe.isAllowedKey('caspier:constructor'), false);
  w.localStorage.setItem('caspier_tasks', JSON.stringify([{ id: 5, t: 'x', d: false }]));
  w.localStorage.setItem('caspier_name', '"سارا"');
  w.localStorage.setItem('caspier_island_timer', '{"endAt":1}');
  extend(w, ['caspier-store.js']);
  for (const k of ['caspier_tasks', 'caspier_name', 'caspier_island_timer']) assert.equal(w.localStorage.getItem(k), null, k);
  assert.equal(w.CaspierStore.kv.getItem('coach_user_name'), 'سارا');
  assert.ok(w.KSafe.isUuid(w.CaspierStore.load('tasks')[0].id));
  assert.equal(w.CaspierStore.load('island-timer').endAt, 1);
  assert.equal(w.CaspierStore.save('not-allowed', { a: 1 }).rejected, true);
});

test('T6 parent handler rejects clear, unknown op, oversize, unknown key, bad types, missing bridgeId', async () => {
  const H = await import(path.join(__dirname, '..', '..', 'src', 'bridgeHost.js'));
  const mk = () => { const m = new Map(); return { m, getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
  const st = mk(), ctx = { bridgeId: 'b'.repeat(8) + '-0000-4000-8000-000000000000', storage: st };
  const msg = (o) => Object.assign({ __caspier: 'store', bridgeId: ctx.bridgeId }, o);
  const ok = (o) => H.handleBridgeMessage(msg(o), ctx).ok;
  assert.equal(ok({ op: 'set', key: 'caspier:tasks', value: '[]' }), true);
  assert.equal(ok({ op: 'clear' }), false);
  assert.equal(ok({ op: 'wat', key: 'caspier:tasks', value: 'x' }), false);
  assert.equal(ok({ op: 'set', key: 'caspier:tasks', value: 'x'.repeat(H.MAX_VALUE + 1) }), false);
  assert.equal(ok({ op: 'set', key: 'caspier_tasks', value: 'x' }), false);
  assert.equal(ok({ op: 'set', key: 'caspier:__proto__', value: 'x' }), false);
  assert.equal(ok({ op: 'set', key: ['caspier:tasks'], value: 'x' }), false);
  assert.equal(ok({ op: 'set', key: 'caspier:tasks', value: 5 }), false);
  assert.equal(H.handleBridgeMessage({ __caspier: 'store', op: 'set', key: 'caspier:tasks', value: 'x' }, ctx).ok, false);
  assert.equal(H.handleBridgeMessage(msg({ op: 'set', key: 'caspier:tasks', value: 'x' }), { bridgeId: '', storage: st }).ok, false);
  assert.equal(H.handleBridgeMessage(Object.assign(msg({ op: 'set', key: 'caspier:tasks', value: 'x' }), { bridgeId: 'nope' }), ctx).ok, false);
  // total cap
  st.setItem('caspier:learner-state', 'x'.repeat(H.MAX_VALUE));
  st.setItem('caspier:kv:coach_user_name', 'x'.repeat(H.MAX_VALUE));
  assert.equal(ok({ op: 'set', key: 'caspier:tasks', value: 'y'.repeat(10) }), false);
  // legacy: remove allowed, set never
  assert.equal(ok({ op: 'remove', key: 'caspier_tasks' }), true);
  assert.equal(ok({ op: 'set', key: 'caspier_name', value: 'x' }), false);
  // frame-side and host-side lists agree
  const w = load(['security.js']);
  assert.deepEqual([...w.KSafe.KEYS], [...H.KEYS]);
  assert.deepEqual([...w.KSafe.LEGACY], [...H.LEGACY]);
});

test('T7 offline answer queue is allowlisted, validated, persisted, and removed on account switch', async () => {
  const w = load(['security.js', 'caspier-store.js', 'sync-queue.js']);
  assert.equal(w.KSafe.isAllowedKey('caspier:sync-queue'), true);
  const queue = w.CaspierStore.syncQueue;
  const payload = { questionId: 'q-123', pickedLetter: 'A', confidence: 'think', elapsedMs: 500, hintsUsed: false, sessionId: 'session_1' };
  assert.equal(queue.enqueue('/api/auth/logout', payload).ok, false, 'arbitrary endpoints cannot be replayed');
  assert.equal(queue.enqueue('/api/session/answer', Object.assign({}, payload, { extra: 'not allowed' })).ok, false, 'extra fields are rejected');
  w.CaspierStore.save('owner', 'aaaaaaaaaaaa');
  const enq = queue.enqueue('/api/session/answer', payload);
  assert.equal(enq.ok, true); assert.equal(queue.size(), 1);
  const sent = [];
  const result = await queue.flush((path, body) => { sent.push({ path, body }); return Promise.resolve(true); });
  assert.equal(result.sent, 1); assert.equal(result.remaining, 0);
  assert.equal(sent[0].path, '/api/session/answer'); assert.equal(sent[0].body.questionId, 'q-123');
  queue.enqueue('/api/session/answer', payload);
  assert.equal(w.CaspierStore.switchOwner('bbbbbbbbbbbb'), true);
  assert.equal(queue.size(), 0, 'a different account cannot inherit the prior account\'s queued answers');
  const wRace = load(['security.js', 'caspier-store.js', 'sync-queue.js']);
  wRace.CaspierStore.save('owner', 'bbbbbbbbbbbb');
  const raceQueue = wRace.CaspierStore.syncQueue;
  const racePayload = Object.assign({}, payload, { questionId: 'q-race-1' });
  assert.equal(raceQueue.enqueue('/api/session/answer', racePayload).ok, true);
  let release, started = false;
  const inFlight = raceQueue.flush(() => { started = true; return new Promise(resolve => { release = resolve; }); });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started, true);
  assert.equal(raceQueue.enqueue('/api/session/answer', Object.assign({}, payload, { questionId: 'q-race-2' })).ok, true);
  release(true);
  await inFlight;
  assert.deepEqual(Array.from(raceQueue.read(), x => x.payload.questionId), ['q-race-2'], 'new answers added during a send must survive its completion');
  await raceQueue.flush(() => true);

  assert.equal(raceQueue.enqueue('/api/session/answer', Object.assign({}, payload, { questionId: 'q-clear-race' })).ok, true);
  let releaseClear;
  const clearing = raceQueue.flush(() => new Promise(resolve => { releaseClear = resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(raceQueue.clear(), true);
  releaseClear(false);
  await clearing;
  assert.equal(raceQueue.size(), 0, 'an explicit clear during a send must not be undone');

  assert.equal(raceQueue.enqueue('/api/session/answer', Object.assign({}, payload, { questionId: 'q-account-race' })).ok, true);
  let releaseAccount;
  const switching = raceQueue.flush(() => new Promise(resolve => { releaseAccount = resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(wRace.CaspierStore.switchOwner('cccccccccccc'), true);
  releaseAccount(false);
  await switching;
  assert.equal(raceQueue.size(), 0, 'an account switch during a send must never restore the prior account queue');
});


/* ---------------------------------------------------------------- part 2 (V5/V6/V7) */
function csFns() {
  const w = load(['security.js']);
  const src = fs.readFileSync(path.join(MOD, 'app-main.js'), 'utf8');
  const a = src.indexOf('const CS_BEATS'), b = src.indexOf('/* the home mark is the living Caspier mark');
  assert.ok(a > 0 && b > a, 'mark helpers not found in app-main.js');
  vm.runInContext(src.slice(a, b) + '\nthis.csHost = csHost; this.csLoaderHTML = csLoaderHTML;', w);
  return w;
}

test('T8 csHost / csLoaderHTML: beat, label, caption and size cannot inject attributes or tags', () => {
  const w = csFns();
  const h = w.csHost('think" onload="alert(1)', 'x');
  assert.ok(!/onload\s*=/i.test(h), h);
  assert.match(h, /data-beat="think"/);
  const h2 = w.csHost('work', '"><img src=x onerror=alert(1)>');
  assert.ok(!h2.includes('<img') && !/onerror\s*=/.test(h2.replace(/&quot;/g, '')) || !h2.includes('"><img'), h2);
  assert.ok(!h2.includes('<img'));
  const l = w.csLoaderHTML('is-md" onclick="alert(1)', '<script>alert(1)</script>');
  assert.ok(!/onclick\s*=/i.test(l) && !l.includes('<script'), l);
  assert.match(l, /cs-loader is-md"/);
  for (const ok of ['think', 'work', 'solve', 'orb', 'hero', 'still', 'mark']) assert.match(w.csHost(ok), new RegExp('data-beat="' + ok + '"'));
});

test('T9 KSafe.pct never returns a string and clamps to 0..100', () => {
  const { KSafe } = load(['security.js']);
  for (const v of ['10%;background:red', 'width:10%;position:fixed;inset:0', '<x>', {}, [], null, undefined, NaN, Infinity, -5, 1e9, '  ']) {
    const r = KSafe.pct(v);
    assert.equal(typeof r, 'number', String(v));
    assert.ok(r >= 0 && r <= 100 && Number.isFinite(r), String(v));
  }
  assert.equal(KSafe.pct('10%;background:red'), 0);
  assert.equal(KSafe.pct('42'), 42);
  assert.equal(KSafe.pct(250), 100);
  assert.equal(KSafe.num('10%;x', 0, 100, 0), 0);
  assert.ok(!String(KSafe.pct('10%;background:red')).includes('background'));
});

test('T10 sealed agent: tool() is metadata only, register throws LOCKED, planner/registry frozen', async () => {
  const w = load(['security.js', 'caspier-store.js', 'agent.js']);                   // NO opt-out: agent.js seals itself
  assert.equal(w.Agent.locked(), true);
  const t = w.Agent.tool('navigate_to');
  assert.equal(t.run, undefined); assert.equal(t.verify, undefined);
  assert.deepEqual(Object.keys(t).sort(), ['description', 'input', 'level', 'name']);
  assert.equal(Object.isFrozen(t), true);
  assert.equal(Object.isFrozen(t.input) && Object.isFrozen(t.input.props.view), true);
  assert.equal(w.Agent.tool('__proto__'), undefined); assert.equal(w.Agent.tool('constructor'), undefined);
  assert.throws(() => w.Agent.register({ name: 'x', level: 'L0', run() {} }), e => e.code === 'LOCKED' && /LOCKED/.test(e.message));
  assert.equal(w.Agent.setPlanner(() => null), false);
  assert.throws(() => { 'use strict'; w.Agent.register = () => {}; }, TypeError);               // frozen surface
  assert.deepEqual([...w.Agent.tools()].sort(), ['ask_online', 'capabilities', 'create_review_set', 'data_report', 'explain_decision', 'focus_widget', 'get_context', 'howto', 'island_status', 'island_timer', 'learning_snapshot', 'list_settings', 'navigate_to', 'open_surface', 'preview_next', 'read_widgets', 'resolve_topic', 'set_name', 'set_preference', 'set_setting', 'set_study_goal', 'start_practice', 'start_targeted_practice', 'web_compare', 'web_lookup']);
  // the run path is the ONLY way to a tool, and it still enforces schema + env
  w.AgentEnv = { ui: { navigate: v => ({ opened: v }) } };
  const ok = await w.Agent.run('برو به پروفایل');
  assert.equal(ok.status, 'completed');
  const denied = await w.Agent.run('برو به پروفایل', { maxLevel: 'L1' });
  assert.equal(denied.status, 'failed'); assert.ok(/permission denied/.test(denied.steps[0].error));
  // listener cap: at most 32 observers ever receive events
  let n = 0; for (let i = 0; i < 50; i++) w.Agent.on(() => n++);
  await w.Agent.run('برو به پروفایل');
  assert.ok(n > 0 && n <= 32 * 3, 'listeners capped, got ' + n);
});

test('V6 duplicate / invalid KSafe.on names throw under the harness (console.error in production)', () => {
  const { KSafe } = load(['security.js']);
  assert.equal(KSafe.on('t-once', () => {}), true);
  assert.throws(() => KSafe.on('t-once', () => {}), /duplicate/);
  assert.throws(() => KSafe.on('Bad Name', () => {}), /invalid/);
  assert.throws(() => KSafe.on('t-nofn', 5), /not a function/);
});

test('V6 brain navigation is allowlisted; auditBrain coerces every field', () => {
  const w = load(['security.js', 'caspier-store.js']);
  const nav = []; w.goto = v => nav.push(v); w.openMistakeLab = () => nav.push('lab'); w.tryExamSim = () => nav.push('exam'); w.startSmartSession = () => nav.push('sess');
  w.document = { addEventListener() {}, getElementById() { return { addEventListener() {} }; } };
  const evil = { kind: 'text', cat: '__proto__', title: '<b>t</b>', body: '<img src=x onerror=1> **b**', big: '<i>', sub: '"', follow: ['ok', 5, { x: 1 }, 'x'.repeat(500)],
    action: { type: 'nav', to: 'javascript:alert(1)', label: '<x>', name: '"><svg>', auto: true } };
  w.CaspierBrain = { normalize: x => x, categories: { app: 'برنامه' }, respond: () => evil };
  try { vm.runInContext(fs.readFileSync(path.join(MOD, 'brain-bridge.js'), 'utf8'), w, { filename: 'brain-bridge.js' }); } catch (e) { /* DOM wiring after answer() is defined may throw */ }
  const a = w.CaspierBrainUI.answer('hello');
  assert.ok(!a.html.includes('<img') && !a.html.includes('<svg') && !a.html.includes('<b>t'), a.html);
  assert.ok(!a.html.includes('object Object'));
  assert.deepEqual([...a.follow], ['ok']);
  assert.equal(a.run, null);                                          // javascript: / unknown view dropped, no button
  evil.action = { type: 'nav', to: 'mistakeLab', label: 'برو' };
  const b = w.CaspierBrainUI.answer('hello2'); b.run();
  evil.action = { type: 'nav', to: 'profile', label: 'برو' };
  w.CaspierBrainUI.answer('hello3').run();
  assert.deepEqual(nav.filter(x => x !== 'sess'), ['lab', 'profile']);
});

test('R8 source guard: no generated inline handler carries data, no local esc, no raw localStorage outside the storage layer', () => {
  const files = fs.readdirSync(MOD).filter(f => f.endsWith('.js') && !/^(mark-assets|caspier-brain)\.js$/.test(f));
  const bad = [];
  for (const f of files.concat(['../index.template.html'])) {
    const src = fs.readFileSync(path.join(MOD, f), 'utf8');
    src.split('\n').forEach((line, i) => {
      if (f === 'security.js') return;                        // the one escape lib itself (its comments quote the anti-pattern)
      for (const m of line.matchAll(/\bon(?:click|input|change|keydown|mouseover|load|error)=\\?"((?:[^"\\]|\\.)*)/g)) {
        if (/\$\{|'\s*\+|"\s*\+/.test(m[1])) bad.push(`${f}:${i + 1} generated handler: ${m[0].slice(0, 80)}`);
      }
      if (/^\s*function esc\s*\(/.test(line)) bad.push(`${f}:${i + 1} local esc()`);
      if (!/^(security|caspier-store)\.js$/.test(f) && /(?<![\w.])(?:window\.)?localStorage\.(getItem|setItem|removeItem|clear)/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)) bad.push(`${f}:${i + 1} raw localStorage`);
      if (/\b(?:eval|new Function)\s*\(|document\.write\s*\(|setTimeout\(\s*['"`]/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)) bad.push(`${f}:${i + 1} code-string sink`);
    });
  }
  assert.deepEqual(bad, []);
});
