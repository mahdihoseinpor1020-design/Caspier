/* v13.2 — panel sync (Caspier ⇄ Telegram bot). The real module runs in the isolated VM; the server is a small in-memory stand-in that follows
   the same rule as the real one (per task / per field, newest edit wins, incoming wins a tie, a deletion is a flagged entry).
   What must hold: only the student's OWN edits are sent, the bot's edits arrive, nothing ping-pongs, nothing is lost when a step fails,
   another account's data never goes into this account, and a waiting (unapproved) account makes no requests at all. */
const test = require('node:test'), assert = require('node:assert/strict');
const { load } = require('./harness.cjs');

const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const iso = (days) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

function fakeServer(owner) {
  const s = { doc: {}, owner: owner || 'abcdef012345', calls: [], down: false, forbid: false };
  const newer = (x, y) => (x && (!y || (x.at || 0) >= (y.at || 0)) ? x : y);
  s.request = async (method, path, body) => {
    s.calls.push(method + ' ' + path + (body ? ' ' + JSON.stringify(body) : ''));
    if (s.down) return { ok: false, status: 0, body: {} };
    if (s.forbid) return { ok: false, status: 403, body: { error: 'not_approved' } };
    if (path !== '/api/panel') return { ok: false, status: 404, body: {} };
    if (method === 'PUT') {
      const inc = body.doc, cur = s.doc, out = { v: 1 };
      for (const k of ['stats', 'goal', 'exam']) { const w = newer(inc[k], cur[k]); if (w) out[k] = w; }
      const tasks = {};
      for (const id of new Set([...Object.keys(cur.tasks || {}), ...Object.keys(inc.tasks || {})])) { const w = newer((inc.tasks || {})[id], (cur.tasks || {})[id]); if (w) tasks[id] = w; }
      if (Object.keys(tasks).length) out.tasks = tasks;
      for (const t of Object.values(inc.tasks || {})) assert.ok(t.at > 0 && (t.x ? true : t.t && t.t.length <= 140), 'the server would refuse this entry');
      if (inc.goal) assert.ok(inc.goal.v >= 10 && inc.goal.v <= 180);
      s.doc = out;
    }
    return { ok: true, status: 200, body: { ok: true, version: 1, doc: JSON.parse(JSON.stringify(s.doc)), owner: s.owner } };
  };
  s.puts = () => s.calls.filter((c) => c.startsWith('PUT'));
  s.gets = () => s.calls.filter((c) => c.startsWith('GET'));
  return s;
}

function mk(opts = {}) {
  const server = opts.server || fakeServer(), timers = [];
  const account = { phase: 'user', status: opts.status || 'approved', request: (...a) => server.request(...a), onChange: (fn) => { account.fire = fn; }, refresh: () => { account.refreshed = (account.refreshed || 0) + 1; return Promise.resolve(); } };
  const demo = { state: { name: 'x', subject: 'زیست‌شناسی', examDateISO: new Date(Date.now() + 63 * 864e5 + 12345).toISOString(), attempts: 0, correct: 0, streak: { current: 0, best: 0 }, studyMinutes: 0, mastery: {}, lastDay: null },
    examCalls: [], failExam: false };
  demo.call = async (path, body) => { demo.examCalls.push([path, body]); if (demo.failExam) throw new Error('x'); demo.state.subject = body.subject; demo.state.examDateISO = new Date(Date.parse(body.examDateISO)).toISOString(); return { ok: true }; };
  const settingsSet = [];
  let w;
  const tasks = { list: () => { const l = w.CaspierStore.load('tasks'); return Array.isArray(l) ? l : []; } };
  w = load(['security.js', 'caspier-store.js', 'panel-sync.js'], { globals: { CaspierAccount: account, CaspierTasks: tasks, CaspierData: demo, Settings: { set: (k, v) => settingsSet.push([k, v]) },
    setInterval: () => 0, setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length; }, clearTimeout: () => {}, showToast: (t) => { (w.__toasts = w.__toasts || []).push(t); } } });
  return { w, server, account, demo, settingsSet, timers };
}

const J = (x) => JSON.parse(JSON.stringify(x));
const T = (w) => w.CaspierStore.load('tasks') || [];
const setTasks = (w, list) => { w.CaspierStore.load('tasks'); assert.equal(w.CaspierStore.save('tasks', list).ok, true); };
const sync = (m) => m.w.CaspierPanelSync.syncNow();
const botEdit = (m, mut) => { m.server.doc = JSON.parse(JSON.stringify(m.server.doc)); mut(m.server.doc); };

test('P1 first link: the student\'s own tasks, goal and a summary go up — the seeded exam date does not', async () => {
  const m = mk();
  setTasks(m.w, [{ id: uuid(1), t: 'مرور فصل ۱', d: false }, { id: uuid(2), t: 'حل تمرین', d: true }]);
  m.w.CaspierStore.kv.setItem('coach_goal_minutes', '45');
  m.demo.state.attempts = 12; m.demo.state.correct = 9; m.demo.state.streak = { current: 3, best: 5 }; m.demo.state.mastery = { احتمال: 30, حد: 90, مشتق: 70 };
  await sync(m);
  const d = m.server.doc;
  assert.deepEqual(J(Object.keys(d.tasks).sort()), [uuid(1), uuid(2)]); assert.equal(d.tasks[uuid(2)].d, 1); assert.equal(d.goal.v, 45);
  assert.equal(d.exam, undefined, 'a date nobody chose is not sent');
  assert.deepEqual(J([d.stats.attempts, d.stats.correct, d.stats.streak, d.stats.best, d.stats.topics]), [12, 9, 3, 5, 3]);
  assert.deepEqual(J(d.stats.weak), [['احتمال', 30]]); assert.deepEqual(J(d.stats.strong), [['حد', 90]]);
  assert.equal(d.stats.subject, undefined, 'the subject only travels once an exam was chosen');
  assert.equal(m.w.CaspierStore.load('panel-meta').owner, 'abcdef012345');
  assert.equal(m.demo.examCalls.length, 0);
});

test('P2 the bot adds, ticks and deletes: Caspier follows; nothing is sent back', async () => {
  const m = mk(); setTasks(m.w, [{ id: uuid(1), t: 'قدیمی', d: false }, { id: uuid(2), t: 'حذف‌شدنی', d: false }]); await sync(m);
  const at = Date.now() + 5000;
  botEdit(m, (d) => { d.tasks[uuid(3)] = { t: 'از ربات', d: 0, at }; d.tasks[uuid(1)] = { t: 'قدیمی', d: 1, at }; d.tasks[uuid(2)] = { t: '', d: 0, at, x: 1 }; });
  m.server.calls.length = 0; await sync(m);
  assert.deepEqual(J(T(m.w).map((x) => [x.id, x.t, x.d])), [[uuid(1), 'قدیمی', true], [uuid(3), 'از ربات', false]]);
  assert.equal(m.server.puts().length, 0, 'the bot\'s edits are not echoed back');
  assert.match(m.w.__toasts[0], /ربات تلگرام/);
  m.server.calls.length = 0; await sync(m); assert.equal(m.server.puts().length, 0, 'and a second round has nothing to say either');
});

test('P3 the student ticks and deletes: the bot hears it once; ids stay UUIDs; text is never longer than the server accepts', async () => {
  const m = mk(); setTasks(m.w, [{ id: uuid(1), t: 'الف', d: false }, { id: uuid(2), t: 'ب', d: false }, { id: uuid(3), t: 'پ'.repeat(200), d: false }]); await sync(m);
  assert.equal(m.server.doc.tasks[uuid(3)].t.length, 140);
  setTasks(m.w, [{ id: uuid(1), t: 'الف', d: true }, { id: uuid(3), t: 'پ'.repeat(200), d: false }]);       // tick 1, delete 2
  m.server.calls.length = 0; await sync(m);
  assert.equal(m.server.doc.tasks[uuid(1)].d, 1); assert.equal(m.server.doc.tasks[uuid(2)].x, 1);
  assert.equal(m.server.puts().length, 1); assert.ok(!JSON.parse(m.server.puts()[0].replace('PUT /api/panel ', '')).doc.tasks[uuid(3)], 'only what changed is sent');
  m.server.calls.length = 0; await sync(m); assert.equal(m.server.puts().length, 0);
  assert.equal(T(m.w).length, 2, 'the deleted task does not come back');
});

test('P4 both sides edit the same task: the newer edit wins, whichever side it is on', async () => {
  const m = mk(); setTasks(m.w, [{ id: uuid(1), t: 'الف', d: false }]); await sync(m);
  setTasks(m.w, [{ id: uuid(1), t: 'الف', d: true }]);                                                   // the student ticks it now…
  botEdit(m, (d) => { d.tasks[uuid(1)] = { t: 'الف', d: 0, at: Date.now() - 60000 }; });                  // …the bot edited a minute ago
  await sync(m); assert.equal(m.server.doc.tasks[uuid(1)].d, 1); assert.equal(T(m.w)[0].d, true);
  const future = Date.now() + 20000;
  setTasks(m.w, [{ id: uuid(1), t: 'الف', d: false }]);                                                  // the student unticks…
  botEdit(m, (d) => { d.tasks[uuid(1)] = { t: 'الف', d: 1, at: future }; });                              // …but the bot ticked it AFTER the last sync, with a later time
  await sync(m);
  assert.equal(T(m.w)[0].d, false, 'an edit made now is newer than any edit the server already knew, so the student\'s edit stands');
  assert.equal(m.server.doc.tasks[uuid(1)].d, 0); assert.ok(m.server.doc.tasks[uuid(1)].at > future);
});

test('P5 daily goal both ways; the exam date: the bot\'s date is taken, a date the student types is sent', async () => {
  const m = mk(); await sync(m); assert.equal(m.server.doc.goal, undefined, 'a goal nobody set is not invented');
  botEdit(m, (d) => { d.goal = { v: 90, at: Date.now() + 1000 }; d.exam = { v: iso(40), at: Date.now() + 1000 }; });
  await sync(m);
  assert.equal(m.w.CaspierStore.kv.getItem('coach_goal_minutes'), '90'); assert.deepEqual(J(m.settingsSet.at(-1)), ['dailyGoal', 90]);
  assert.equal(m.demo.examCalls.length, 1); assert.equal(m.demo.examCalls[0][0], '/api/profile/exam-goal'); assert.equal(m.demo.examCalls[0][1].examDateISO, iso(40) + 'T00:00:00.000Z');
  m.server.calls.length = 0; await sync(m); assert.equal(m.server.puts().length, 0, 'no echo');
  m.w.CaspierStore.kv.setItem('coach_goal_minutes', '120');                                                // the student changes the goal
  m.demo.state.examDateISO = new Date(iso(70) + 'T00:00:00.000Z').toISOString();                         // and picks a new date in the dialog
  await sync(m); assert.equal(m.server.doc.goal.v, 120); assert.equal(m.server.doc.exam.v, iso(70));
});

test('P6 a different account on the same device: its panel comes in, the previous owner\'s local tasks do not go up', async () => {
  const m = mk(); setTasks(m.w, [{ id: uuid(1), t: 'مال حساب اول', d: false }]); m.w.CaspierStore.kv.setItem('coach_goal_minutes', '40'); await sync(m);
  const second = fakeServer('999999999999'); m.account.request = (...a) => second.request(...a);
  botEdit({ server: second }, (d) => { d.tasks = { [uuid(9)]: { t: 'مال حساب دوم', d: 0, at: Date.now() - 1000 } }; });
  await sync(m);
  assert.ok(!second.doc.tasks[uuid(1)], 'nothing of the first account enters the second'); assert.equal(second.doc.goal, undefined);
  assert.deepEqual(J(T(m.w).map((x) => x.id).sort()), [uuid(1), uuid(9)], 'the second account\'s tasks arrive');
  assert.equal(m.w.CaspierStore.load('panel-meta').owner, '999999999999');
  await sync(m); assert.ok(!second.doc.tasks[uuid(1)], 'and it stays that way');
  setTasks(m.w, [{ id: uuid(1), t: 'مال حساب اول', d: true }, { id: uuid(9), t: 'مال حساب دوم', d: false }]);
  await sync(m); assert.ok(second.doc.tasks[uuid(1)], 'only a deliberate edit of that task sends it');
});

test('P7 a waiting account makes no request; a 403 pauses it; offline changes nothing and is retried', async () => {
  const m = mk({ status: 'pending' }); setTasks(m.w, [{ id: uuid(1), t: 'الف', d: false }]); await sync(m); assert.equal(m.server.calls.length, 0, 'pending → silent');
  m.account.status = 'approved'; m.server.forbid = true; await sync(m); assert.equal(m.server.calls.length, 1); assert.equal(m.account.refreshed, 1, 'the account status is re-checked');
  await sync(m); assert.equal(m.server.calls.length, 2, 'an explicit sync-now overrides the pause');
  m.server.forbid = false; m.server.down = true; await sync(m); assert.equal(m.w.CaspierStore.load('panel-meta'), null, 'nothing is remembered about a round that did not happen');
  m.server.down = false; await sync(m); assert.ok(m.server.doc.tasks[uuid(1)], 'and the next round delivers it');
});

test('P8 if applying the bot\'s exam date fails, the note is not updated — so it is retried and the student\'s old date is never sent as if it were new', async () => {
  const m = mk(); await sync(m);
  botEdit(m, (d) => { d.exam = { v: iso(50), at: Date.now() + 1000 }; });
  m.demo.failExam = true; await sync(m);
  const meta = m.w.CaspierStore.load('panel-meta'); assert.ok(!meta.exam || meta.exam.at === 0, 'the bot\'s date was not recorded as applied');
  m.server.calls.length = 0; m.demo.failExam = false; await sync(m);
  assert.equal(m.demo.state.examDateISO.slice(0, 10), iso(50)); assert.equal(m.server.doc.exam.v, iso(50)); assert.equal(m.server.puts().length, 0);
});

test('P9 no room locally (100 tasks): extra bot tasks wait without being lost; a damaged note cannot break the next round', async () => {
  const m = mk(); setTasks(m.w, Array.from({ length: 100 }, (_, i) => ({ id: uuid(100 + i), t: 'تسک ' + i, d: false }))); await sync(m);
  botEdit(m, (d) => { d.tasks[uuid(500)] = { t: 'تسک ۱۰۱', d: 0, at: Date.now() + 1000 }; });
  await sync(m); assert.equal(T(m.w).length, 100); assert.ok(!T(m.w).some((x) => x.id === uuid(500)));
  assert.ok(m.server.doc.tasks[uuid(500)] && !m.server.doc.tasks[uuid(500)].x, 'the bot\'s task is still on the server');
  m.w.localStorage.setItem('caspier:panel-meta', '{"v":1,"rev":99,"data":{"tasks":"oops","goal":{"v":"x"}}}');
  await sync(m); assert.equal(m.w.CaspierPanelSync.lastError, '', 'a note that cannot be read is replaced by a fresh one, not an error');
  assert.equal(T(m.w).length, 100);
});

test('P10 the summary is throttled, never overwrites a device that is further along, and never leaks markup or the default name', async () => {
  const m = mk(); m.demo.state.attempts = 5; m.demo.state.mastery = { '<b>x</b>': 20 }; m.w.CaspierStore.kv.setItem('coach_user_name', 'دانش‌آموز');
  await sync(m); assert.equal(m.server.doc.stats.name, undefined, 'the placeholder name is not a name'); assert.ok(!JSON.stringify(m.server.doc.stats).includes('<'));
  m.demo.state.attempts = 6; m.server.calls.length = 0; await sync(m); assert.equal(m.server.puts().length, 0, 'at most one summary a minute');
  const m2 = mk(); m2.server.doc = { v: 1, stats: { at: Date.now() - 1e6, attempts: 500, correct: 400, streak: 1, best: 1, minutes: 1, topics: 1, weak: [], strong: [] } };
  m2.demo.state.attempts = 3; await sync(m2); assert.equal(m2.server.doc.stats.attempts, 500, 'a fresh device with little progress does not wipe a fuller summary');
});
