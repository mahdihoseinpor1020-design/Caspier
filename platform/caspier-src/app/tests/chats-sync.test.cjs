/* v17: chats kept on the server (chat-sync.js), sign-out wipes this account's data from a shared phone (CaspierStore.wipeAccount),
   and the first-run guide's local progress record (`tour`). */
const test = require('node:test'), assert = require('node:assert/strict');
const { load } = require('./harness.cjs');
const UUID = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e', UUID2 = '4f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function fakeAccount(answer) {
  const calls = [];
  return { calls, acc: { phase: 'user', status: 'approved', onChange() {},
    request(method, path, body) { calls.push({ method, path, body }); return Promise.resolve(answer(method, path, body)); } } };
}
const mk = (answer) => { const f = fakeAccount(answer); const w = load(['security.js', 'caspier-store.js', 'student-memory.js', 'chat-sync.js'], { globals: { CaspierAccount: f.acc } }); return { w, calls: f.calls }; };

test('CS1 on open the server\'s chats are merged into this device (the newer copy wins), with pagination', async () => {
  const { w, calls } = mk((m, p) => p.startsWith('/api/chats?') && !/before=/.test(p)
    ? { status: 200, ok: true, body: { ok: true, next: 50, threads: [{ id: UUID, title: 'از گوشی دیگه', at: 1, up: 100, m: [{ r: 'u', t: 'سلام', at: 1 }, { r: 'a', t: 'سلام! <b>', at: 2 }] }] } }
    : { status: 200, ok: true, body: { ok: true, next: null, threads: [{ id: UUID2, title: 'قدیمی', at: 1, up: 40, m: [{ r: 'u', t: 'قدیمی', at: 1 }] }] } });
  await tick(20);
  assert.equal(w.ChatSync.state, 'ready');
  assert.equal(w.CaspierMemory.list()[0].title, 'از گوشی دیگه');
  assert.equal(w.CaspierMemory.get(UUID).m[1].t, 'سلام! b', 'markup never comes in');
  assert.equal(w.ChatSync.hasMore, true);
  await w.ChatSync.more();
  assert.ok(calls.some((c) => /before=50/.test(c.path)));
  assert.equal(w.CaspierMemory.list().length, 2);
  assert.equal(w.ChatSync.hasMore, false);
});

test('CS2 a new message is pushed as one compact PUT of its thread; deleting one / all reaches the server', async () => {
  const { w, calls } = mk(() => ({ status: 200, ok: true, body: { ok: true, threads: [], next: null } }));
  await tick(20);
  w.CaspierMemory.add('u', 'میتوز چیه؟'); w.CaspierMemory.add('a', 'تقسیم سلولی');
  const id = w.CaspierMemory.currentId;
  w.ChatSync._test.push(); await tick(10);
  const put = calls.find((c) => c.method === 'PUT');
  assert.equal(put.path, '/api/chats/' + id);
  assert.deepEqual(JSON.parse(JSON.stringify(put.body.m.map((m) => [m.r, m.t]))), [['u', 'میتوز چیه؟'], ['a', 'تقسیم سلولی']]);
  assert.ok(!('audio' in put.body.m[0]));
  w.CaspierMemory.remove(id); await tick(5);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === '/api/chats/' + id));
  w.CaspierMemory.add('u', 'دوباره'); w.CaspierMemory.add('u', 'و دوباره');
  const n = calls.length;
  w.ChatSync.clearAll(() => w.CaspierMemory.list().forEach((t) => w.CaspierMemory.remove(t.id))); await tick(5);
  const after = calls.slice(n).filter((c) => c.method === 'DELETE');
  assert.deepEqual(after.map((c) => c.path), ['/api/chats'], '«پاک کردن همه» = one request');
});

test('CS3 before the SQL is run (503 chats_unavailable) the app keeps chats on the device and stops asking', async () => {
  const { w, calls } = mk(() => ({ status: 503, ok: false, body: { ok: false, error: 'chats_unavailable' } }));
  await tick(20);
  assert.equal(w.ChatSync.state, 'off');
  const n = calls.length;
  w.CaspierMemory.add('u', 'سلام'); w.ChatSync._test.push(); await tick(10);
  assert.equal(calls.length, n, 'nothing more is sent');
  assert.equal(w.CaspierMemory.list().length, 1, 'the chat is still kept on this device');
});

test('CS4 sign-out on a shared phone: this account\'s chats, memory, tasks, notes, profile and guide progress leave the device; settings stay', () => {
  const w = load(['security.js', 'caspier-store.js']), St = w.CaspierStore;
  St.switchOwner('aaaaaaaaaaaa');
  St.save('chat', [{ id: UUID, title: 'راز', at: 1, up: 1, m: [{ r: 'u', t: 'راز', at: 1 }] }]);
  St.save('tasks', [{ id: UUID, t: 'کار', d: false }]);
  St.save('quick-notes', [{ text: 'یادداشت', at: 1 }]);
  St.save('tour', { done: ['home'], at: 1 });
  St.save('settings', { dark: true });
  St.kv.setItem('coach_user_name', 'سارا');
  assert.equal(St.wipeAccount(), true);
  for (const k of ['chat', 'tasks', 'quick-notes', 'tour', 'owner']) assert.equal(St.load(k), null, k);
  assert.equal(St.kv.getItem('coach_user_name'), null);
  assert.equal(St.load('settings').dark, true);
  assert.equal(St.save('chat', []).frozen, true, 'nothing is written again until the page reloads');
  for (const k of w.__store.keys()) assert.ok(!/chat|tasks|notes|tour|owner/.test(k), 'left on the device: ' + k);
});

test('CS5 the guide\'s local record keeps only real section names, once each', () => {
  const w = load(['security.js', 'caspier-store.js']), St = w.CaspierStore;
  assert.equal(St.save('tour', { done: ['home', 'home', 'admin', 'coach'], at: 5 }).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(St.load('tour'))), { done: ['home', 'coach'], at: 5 });
  assert.equal(St.save('tour', 'x').invalid, true);
});

test('CS6 tutor / counselor chats: the newest of each kind comes back from the server and is kept there with its kind', async () => {
  const { w, calls } = mk(() => ({ status: 200, ok: true, body: { ok: true, next: null, threads: [
    { id: UUID, kind: 'tutor', title: 'معلم', at: 1, up: 9, m: [{ r: 'u', t: 'سؤال', at: 1 }] },
    { id: UUID2, kind: 'coach', title: 'گفتگو', at: 1, up: 5, m: [{ r: 'u', t: 'سلام', at: 1 }] }] } }));
  await w.ChatSync.ready();
  assert.equal(w.ChatSync.latest('tutor').title, 'معلم');
  assert.equal(w.ChatSync.latest('counselor'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(w.CaspierMemory.list().map((t) => t.title))), ['گفتگو'], 'only coach chats join the coach history');
  assert.equal(w.ChatSync.put('tutor', UUID, 'معلم', [{ r: 'u', t: 'سؤال' }, { r: 'a', t: 'راهنمایی' }]), true);
  assert.equal(w.ChatSync.put('evil', UUID, 'x', []), false);
  w.ChatSync._test.push(); await tick(10);
  const put = calls.find((c) => c.method === 'PUT' && c.path === '/api/chats/' + UUID);
  assert.equal(put.body.kind, 'tutor'); assert.equal(put.body.m.length, 2);
});
