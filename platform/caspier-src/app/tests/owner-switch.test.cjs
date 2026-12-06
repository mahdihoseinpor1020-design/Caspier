/* One device, two accounts: the records kept on the device belong to ONE account. When another account signs in, the previous
   account's chats, memory, notes, tasks and profile are removed and nothing is written again until the page reloads. */
const test = require('node:test'), assert = require('node:assert/strict');
const { load } = require('./harness.cjs');
const A = 'aaaaaaaaaaaa', B = 'bbbbbbbbbbbb';
const mk = () => load(['security.js', 'caspier-store.js']);
const UUID = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';

test('O1 the first sign-in on a device only records the owner; nothing is removed', () => {
  const w = mk(), St = w.CaspierStore;
  St.save('quick-notes', [{ text: 'یادداشت قبل از ورود', at: 1 }]);
  assert.equal(St.switchOwner(A), false);
  assert.equal(St.load('owner'), A);
  assert.equal(St.load('quick-notes')[0].text, 'یادداشت قبل از ورود');
});

test('O2 the same account again changes nothing', () => {
  const w = mk(), St = w.CaspierStore;
  St.switchOwner(A); St.save('tasks', [{ id: UUID, t: 'کار من', d: false }]);
  assert.equal(St.switchOwner(A), false);
  assert.equal(St.load('tasks').length, 1);
  assert.equal(St.save('tasks', [{ id: UUID, t: 'کار من', d: true }]).ok, true);
});

test('O3 another account: the previous account\'s local records are gone, settings stay, and no late write brings them back', () => {
  const w = mk(), St = w.CaspierStore;
  St.switchOwner(A);
  St.save('chat', [{ id: UUID, title: 'گفتگوی نفر اول', at: 1, up: 1, m: [{ r: 'u', t: 'راز نفر اول', at: 1 }] }]);
  St.save('memory', { v: 1, first: 1, last: 1, sessions: 3, turns: 9, pref: {}, topics: { 'ژنتیک': 4 }, struggles: {}, mood: [], goals: [] });
  St.save('tasks', [{ id: UUID, t: 'کار نفر اول', d: false }]);
  St.save('quick-notes', [{ text: 'یادداشت نفر اول', at: 1 }]);
  St.save('profile', { bio: 'نفر اول', avatar: null });
  St.kv.setItem('coach_user_name', 'نفر اول');
  St.save('settings', { dark: true });

  assert.equal(St.switchOwner(B), true);
  assert.equal(St.load('owner'), B);
  for (const k of ['chat', 'memory', 'tasks', 'quick-notes', 'profile']) assert.equal(St.load(k), null, k);
  assert.equal(St.kv.getItem('coach_user_name'), null);
  assert.equal(St.load('settings').dark, true);
  assert.ok(![...w.__store.values()].some(v => /نفر اول/.test(v)), 'nothing of the first account is left in storage');

  /* a module flushing its in-memory copy on the way out (before the reload) must not restore the old account's data */
  const late = St.save('chat', [{ id: UUID, title: 'گفتگوی نفر اول', at: 1, up: 1, m: [{ r: 'u', t: 'راز نفر اول', at: 1 }] }]);
  assert.equal(late.ok, false); assert.equal(late.frozen, true);
  assert.equal(St.load('chat'), null);
});

test('O4 a malformed owner tag is ignored', () => {
  const w = mk(), St = w.CaspierStore;
  St.switchOwner(A);
  for (const bad of ['', 'xyz', null, 12, 'AAAAAAAAAAAA', A + 'a']) assert.equal(St.switchOwner(bad), false);
  assert.equal(St.load('owner'), A);
});
