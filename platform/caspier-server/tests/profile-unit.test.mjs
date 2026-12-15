// The shared learner model (worker/parts/58-learner-model.mjs): scope by grade/stream, default exam date, memory hygiene,
// the nightly algorithms (ability, forgetting, habits, plan), the night window and the batched consolidation parser. No I/O.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as W from '../worker/worker.mjs';

test('scope: grade + stream + goal filter the chapters', () => {
  const T = W.LEARN_TOPICS;
  const g10r = W.lmScopeTopics(T, W.lmProfile({ grade: 10, stream: 'riazi', target: 'konkur' }));
  assert.ok(g10r.length && g10r.every((t) => t.grade === 10 && ['physics', 'chemistry', 'math'].includes(t.subject)));
  const g12t = W.lmScopeTopics(T, W.lmProfile({ grade: 12, stream: 'tajrobi', target: 'final' }));
  assert.ok(g12t.every((t) => t.grade === 12));
  assert.equal(W.lmScopeTopics(T, W.lmProfile({ grade: 13, stream: 'tajrobi' })).length, 66);
  assert.equal(W.lmScopeTopics(T, W.lmProfile({ grade: 11, stream: 'ensani' })).length, 0);
  assert.equal(W.lmScopeTopics(T, W.lmProfile(null)).length, 66, 'nothing chosen: unchanged');
  const books = [{ grade: 11, kind: 'core', subject: 'biology', streams: ['tajrobi'] }, { grade: 11, kind: 'core', subject: 'calculus', streams: ['riazi'] }, { grade: 12, kind: 'core', subject: 'biology', streams: ['tajrobi'] }];
  assert.deepEqual(W.lmScopeBooks(books, W.lmProfile({ grade: 11, stream: 'tajrobi' })).map((b) => b.grade), [11]);
});

test('profile patch + default exam date (Tehran, future, Konkur after grade 12)', () => {
  assert.equal(W.lmProfilePatch({ grade: 9 }).error, 'grade');
  assert.equal(W.lmProfilePatch({ stream: 'x' }).error, 'stream');
  assert.equal(W.lmProfilePatch({ grade: '۱۱' }).patch.grade, 11);
  const now = Date.parse('2026-12-05T12:00:00Z');
  const p12 = W.lmApplyPatch(W.lmProfile(null), { grade: 12, stream: 'tajrobi' }, now);
  assert.equal(p12.target, 'konkur');
  const d12 = Date.parse(p12.examDateISO), d10 = Date.parse(W.lmDefaultExamDate({ grade: 10, target: 'konkur' }, now));
  assert.ok(d12 > now && d12 < now + 200 * 864e5);
  assert.ok(d10 > d12 + 700 * 864e5, 'grade 10 → Konkur two years later');
  assert.equal(new Date(W.lmJalaliToGregorian(1405, 1, 1)).toISOString().slice(0, 10), '2026-03-21');
});

test('memory items: nothing identifying survives, duplicates are ignored, the student\'s own items are kept when full', () => {
  assert.equal(W.lmMemText('شماره‌ام 09121234567 و ایمیل a@b.com و t.me/xyz'), 'شماره‌ام و ایمیل و');
  let list = [];
  for (let i = 0; i < 25; i++) list = W.lmMemAdd(list, { text: 'یادداشت شماره ' + 'الف'.repeat(i + 1), source: i === 0 ? 'student' : 'chat' }, 20).list;
  assert.equal(list.length, 20);
  assert.ok(list.some((m) => m.source === 'student'));
  assert.equal(W.lmMemAdd(list, { text: list[0].text + '.' }, 20).duplicate, true);
  assert.equal(W.lmChatFacts('من تو ژنتیک مشکل دارم')[0].kind, 'struggle');
  assert.equal(W.lmChatFacts('سلام خوبی').length, 0);
});

test('nightly algorithms: ability, personal forgetting, habits, weak ranking, a 7-day plan', () => {
  const now = Date.parse('2026-12-05T22:40:00Z'), rows = [];
  for (let d = 0; d < 20; d++) for (let k = 0; k < 4; k++) {
    const t = Date.UTC(2026, 10, 16 + d, 14, 30) / 1000 + k * 600;    // 18:00 Tehran
    rows.push([t, k % 2 === 0 ? 1 : (d % 2), 1, k < 2 ? 'سیناپس' : 'ماهیچه', k < 2 ? 'تنظیم عصبی' : 'دستگاه حرکتی', 30, 0]);
  }
  const S = W.learnState({ mastery: { 'تنظیم عصبی': 40, 'دستگاه حرکتی': 80 }, misses: { 'سیناپس': { miss: 3, topic: 'تنظیم عصبی', kinds: { conceptual: 3 } } } });
  const { model } = W.lmNightly({ profile: { grade: 11, stream: 'tajrobi' }, S, rows, now });
  assert.ok(model.ability['تنظیم عصبی'].m > 0);
  assert.equal(model.habits.bestHour, 18);
  assert.ok(model.habits.active14 >= 13);
  assert.equal(model.weak[0].topic, 'تنظیم عصبی');
  assert.equal(model.plan.days.length, 7);
  assert.ok(model.plan.days.every((d) => d.hour === 18));
  assert.ok(model.srs.pairs > 6 && model.srs.factor >= 0.6 && model.srs.factor <= 1.8);
  assert.ok(JSON.stringify(model).length < 12000, 'compact');
  const H = { a: { box: 2, lastAt: now - 864e5, dueAt: now + 2 * 864e5 } };
  assert.equal(W.lmRetune(H, 1.5, now), 1);
  assert.equal(H.a.dueAt, now - 864e5 + 4.5 * 864e5);
  assert.ok(W.lmAiEligible(model, null, now));
  assert.ok(!W.lmAiEligible(model, { aiAt: new Date(now - 2 * 864e5).toISOString() }, now), 'at most weekly');
});

test('night window (02:00–05:00 Tehran) and the batched consolidation parser', () => {
  assert.deepEqual([W.lmNightWindow(Date.parse('2026-12-05T22:30:00Z')).in, W.lmNightWindow(Date.parse('2026-12-05T22:29:00Z')).in, W.lmNightWindow(Date.parse('2026-12-06T01:30:00Z')).in], [true, false, false]);
  assert.equal(W.lmNightWindow(Date.parse('2026-12-05T23:00:00Z')).night, '2026-12-06');
  const out = W.lmParseConsolidation('1| تو عصرها بهتر تمرکز داری. | مرور شب قبل امتحان کمکت می‌کنه.\n2| ۳ ساعت بخون | کاسپیر می‌گه آفرین بهت\n9| خارج از محدوده است اینجا', 2);
  assert.equal(out[1].length, 2);
  assert.equal(out[2], undefined, 'digits and brand words are rejected');
  assert.ok(W.lmConsolidateLine(W.lmProfile(null), { weak: [{ topic: 'حواس' }], habits: { bestHours: [18, 21], consistency: 70 } }).length < 200);
});

test('Memory Vault: session summary, mistake pattern in prompt summary, PII strip, and full controls', () => {
  const sess = W.lmSummarizeSession({ kind: 'practice', topic: 'ژنتیک + a@b.com', attempts: 10, correct: 7, durationMin: 25, mistakeTop: 'calculation_error' });
  assert.ok(sess && sess.kind === 'session');
  assert.ok(!sess.text.includes('a@b.com'), 'PII stripped');
  assert.ok(sess.text.includes('خطای محاسباتی'));
  const p = W.lmProfile({ grade: 12, stream: 'tajrobi', target: 'konkur', prefs: { style: 'simple', pace: 'normal' } });
  const model = { habits: { bestHours: [18, 20], sessionMin: 30 }, weak: [{ topic: 'ژنتیک', m: 42 }], strong: [{ topic: 'سلول', m: 88 }], mistakes: { total: 4, top: ['calculation_error'], recurring: [] } };
  const prompt = W.lmPromptSummary(p, model, [sess, { kind: 'goal', text: 'هدفت: پزشکی.', source: 'student' }]);
  assert.ok(prompt.includes('الگوی خطای رایج: خطای محاسباتی'));
  assert.ok(prompt.includes('جلسهٔ تمرین'));
  const v = W.lmVaultView({ profile: p, model, memory: [sess], S: { attempts: 10, correct: 7 } });
  assert.equal(v.vault.sessions.length, 1);
  assert.equal(v.vault.mistakePattern.top[0].fa, 'خطای محاسباتی');
  assert.deepEqual(v.vault.controls, { canView: true, canEdit: true, canDelete: true, canClear: true });
});
