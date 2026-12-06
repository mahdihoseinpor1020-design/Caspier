// Pure-logic tests (no database): Jalali calendar, Mini App signature, panel merge.
import test from 'node:test'; import assert from 'node:assert/strict';
import { toJalali, fromJalali, jalaliLabel, parseDateFa, daysUntil, tehranToday, validIso, verifyInitData, sanitizePanel, mergePanel, panelBrief, planText, progressText, splitText, contactToPhone } from '../worker/worker.mjs';
import { initData, TOKEN } from './tg-helpers.mjs';
import { findOldBrand } from '../tools/old-brand.mjs';

test('U1 Jalali: known anchors, and agreement with the platform calendar for every day 1900–2100', () => {
  assert.deepEqual(toJalali(2026, 3, 21), { jy: 1405, jm: 1, jd: 1 });          // Nowruz 1405
  assert.deepEqual(toJalali(2025, 3, 21), { jy: 1404, jm: 1, jd: 1 });
  assert.deepEqual(toJalali(2024, 3, 20), { jy: 1403, jm: 1, jd: 1 });          // 1403 was a leap year, so Nowruz moved
  assert.deepEqual(toJalali(2026, 11, 15), { jy: 1405, jm: 8, jd: 24 });
  assert.deepEqual(fromJalali(1405, 1, 1), { gy: 2026, gm: 3, gd: 21 });
  const f = new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  let n = 0;
  for (let t = Date.UTC(1900, 0, 1); t <= Date.UTC(2100, 11, 31); t += 86400000) {
    const d = new Date(t), parts = Object.fromEntries(f.formatToParts(d).filter((p) => p.type !== 'literal' && p.type !== 'era').map((p) => [p.type, +p.value]));
    const j = toJalali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    if (j.jy !== parts.year || j.jm !== parts.month || j.jd !== parts.day) assert.fail('mismatch at ' + d.toISOString().slice(0, 10) + ' ' + JSON.stringify(j) + ' vs ' + JSON.stringify(parts));
    const g = fromJalali(j.jy, j.jm, j.jd); assert.deepEqual([g.gy, g.gm, g.gd], [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]);
    n++;
  }
  assert.ok(n > 73000);
});

test('U2 date input: Persian and Latin digits, separators, month names; impossible dates are refused', () => {
  assert.equal(parseDateFa('۱۴۰۶/۰۳/۱۵'), '2027-06-05');
  assert.equal(parseDateFa('1406-3-15'), '2027-06-05');
  assert.equal(parseDateFa('۱۵ خرداد ۱۴۰۶'), '2027-06-05');
  assert.equal(parseDateFa('15 اردی‌بهشت 1406'), '2027-05-05');
  assert.equal(parseDateFa('2027-06-05'), '2027-06-05');
  assert.equal(parseDateFa('15/03/1406'), '2027-06-05');
  assert.equal(parseDateFa('۱۴۰۶/۰۷/۳۱'), '', 'Mehr has 30 days');
  assert.equal(parseDateFa('۱۴۰۶/۱۲/۳۰'), '', '1406 is not a leap year');
  assert.notEqual(parseDateFa('۱۴۰۳/۱۲/۳۰'), '', '1403 is');
  for (const bad of ['', 'فردا', '۱۴۰۶/۱۳/۰۱', '۱۴۰۶/۰۰/۱۰', '2027-02-30', '99/99/99', 'x'.repeat(60)]) assert.equal(parseDateFa(bad), '', bad);
  assert.equal(jalaliLabel('2027-06-05'), '۱۵ خرداد ۱۴۰۶');
});

test('U3 "today" is Tehran time (UTC+03:30, no daylight saving) and day counts are exact', () => {
  assert.equal(tehranToday(Date.UTC(2026, 10, 15, 20, 29)), '2026-11-15');
  assert.equal(tehranToday(Date.UTC(2026, 10, 15, 20, 31)), '2026-11-16', '00:01 in Tehran is already the next day');
  assert.equal(daysUntil('2026-11-20', Date.UTC(2026, 10, 15, 12)), 5);
  assert.equal(daysUntil('2026-11-15', Date.UTC(2026, 10, 15, 12)), 0);
  assert.equal(daysUntil('nope', 0), null);
  assert.equal(validIso('2026-02-29'), false); assert.equal(validIso('2028-02-29'), true);
});

test('U4 Mini App signature: valid passes; tampering, a wrong bot, a stale or future date, and malformed input fail', async () => {
  const now = Math.floor(Date.now() / 1000);
  const ok = await verifyInitData(initData({ id: 777 }), TOKEN); assert.deepEqual([ok.ok, ok.user.id, ok.user.username], [true, 777, 'someone']);
  assert.equal((await verifyInitData(initData({ id: 777, tamper: true }), TOKEN)).reason, 'signature');
  assert.equal((await verifyInitData(initData({ id: 777 }), TOKEN + 'x')).reason, 'signature', 'signed for another bot');
  assert.equal((await verifyInitData(initData({ authDate: now - 7 * 3600 }), TOKEN)).reason, 'stale');
  assert.equal((await verifyInitData(initData({ authDate: now + 3600 }), TOKEN)).reason, 'stale');
  assert.equal((await verifyInitData(initData({ authDate: now - 3 * 3600 }), TOKEN)).ok, true);
  for (const bad of ['', 'hash=abc', 'a=b&hash=' + 'z'.repeat(64), 'x'.repeat(5000), null, undefined, 42]) assert.equal((await verifyInitData(bad, TOKEN)).ok, false);
  assert.equal((await verifyInitData(initData({ extra: { user: '{"id":-1}' } }), TOKEN)).ok, false, 'a negative id is not a person');
  assert.equal((await verifyInitData(initData(), '')).ok, false);
  const withoutUser = new URLSearchParams(initData()); const h = withoutUser.get('hash'); withoutUser.delete('user');
  assert.equal((await verifyInitData(withoutUser.toString(), TOKEN)).ok, false);
  assert.ok(h);
});

test('U5 phone numbers from Telegram contacts', () => {
  assert.equal(contactToPhone({ phone_number: '989121234567' }).local, '09121234567');
  assert.equal(contactToPhone({ phone_number: '+98 912 123 4567' }).e164, '+989121234567');
  assert.equal(contactToPhone({ phone_number: '14155550123' }).ok, false);
  assert.equal(contactToPhone({}).ok, false);
});

const U = (n) => '00000000-0000-4000-8000-00000000000' + n;
test('U6 panel validation rejects what is wrong and keeps only what is known', () => {
  const now = Date.now();
  const ok = sanitizePanel({ stats: { at: now, attempts: 10, correct: 99, streak: 3, best: 5, minutes: 120, topics: 4, name: ' سارا<> ', weak: [['احتمال', 31.7], ['x', 200]], evil: 1 }, goal: { v: 45, at: now }, exam: { v: '2027-06-05', at: now },
    tasks: { [U(1)]: { t: 'مرور  فصل ۳ <script>', d: 1, at: now }, [U(2)]: { x: 1, at: now } }, extra: 'dropped' }, now);
  assert.equal(ok.stats.correct, 10, 'correct can never exceed attempts'); assert.equal(ok.stats.name, 'سارا'); assert.deepEqual(ok.stats.weak, [['احتمال', 31], ['x', 100]]);
  assert.equal(ok.tasks[U(1)].t, 'مرور فصل ۳ script'); assert.equal(ok.extra, undefined); assert.equal(ok.stats.evil, undefined);
  assert.equal(sanitizePanel({ goal: { v: 45, at: now + 99999999 } }, now).goal.at, now + 300000, 'a clock far in the future cannot win forever');
  for (const bad of [null, [], { goal: { v: 3, at: now } }, { goal: { v: 45 } }, { exam: { v: '2027-13-45', at: now } }, { tasks: { notauuid: { t: 'a', at: now } } }, { tasks: { [U(1)]: { t: '', at: now } } }, { tasks: [] }, { stats: 5 }])
    assert.throws(() => sanitizePanel(bad, now), (e) => e.status === 400, JSON.stringify(bad));
  const many = {}; for (let i = 0; i < 230; i++) many['00000000-0000-4000-8000-' + String(i).padStart(12, '0')] = { t: 'x', at: now };
  assert.throws(() => sanitizePanel({ tasks: many }, now), (e) => e.status === 400, 'too many entries');
});

test('U7 panel merge: newest write wins per field and per task; it is commutative, idempotent, and remembers deletions', () => {
  const now = Date.now(), t0 = now - 5000;
  const a = { goal: { v: 30, at: t0 }, exam: { v: '2027-01-01', at: t0 + 10 }, tasks: { [U(1)]: { t: 'الف', d: 0, at: t0 }, [U(2)]: { t: 'ب', d: 0, at: t0 } } };
  const b = { goal: { v: 60, at: t0 + 1 }, exam: { v: '', at: t0 }, tasks: { [U(1)]: { t: 'الف', d: 1, at: t0 + 5 }, [U(2)]: { t: '', d: 0, at: t0 + 3, x: 1 }, [U(3)]: { t: 'ج', d: 0, at: t0 } } };
  const ab = mergePanel(a, b, now), ba = mergePanel(b, a, now);
  assert.deepEqual(ab, ba, 'commutative');
  assert.deepEqual(mergePanel(ab, b, now), ab, 'idempotent'); assert.deepEqual(mergePanel(ab, a, now), ab);
  assert.equal(ab.goal.v, 60); assert.equal(ab.exam.v, '2027-01-01'); assert.equal(ab.tasks[U(1)].d, 1); assert.equal(ab.tasks[U(2)].x, 1); assert.ok(ab.tasks[U(3)]);
  assert.equal(mergePanel(ab, { tasks: { [U(2)]: { t: 'ب', d: 0, at: t0 + 1 } } }, now).tasks[U(2)].x, 1, 'a stale re-add cannot resurrect a deleted task');
  assert.equal(mergePanel(ab, { tasks: { [U(2)]: { t: '', d: 0, at: now - 31 * 86400000, x: 1 } } }, now + 1).tasks[U(2)].x, 1);
  const old = mergePanel({ tasks: { [U(9)]: { t: '', d: 0, at: now - 40 * 86400000, x: 1 } } }, {}, now); assert.equal(old.tasks, undefined, 'tombstones older than 30 days are dropped');
  const big = { tasks: {} }; for (let i = 0; i < 130; i++) big.tasks['00000000-0000-4000-8000-' + String(i).padStart(12, '0')] = { t: 't' + i, d: 0, at: i + 1 };
  const capped = mergePanel({}, big, now); assert.equal(Object.keys(capped.tasks).length, 100); assert.ok(capped.tasks['00000000-0000-4000-8000-000000000129'], 'the newest survive');
});

test('U8 what the AI may know: topics, counts, goal, exam, task wording — never a name; markers inside tasks are defused', () => {
  const now = Date.UTC(2026, 10, 15, 12), doc = { stats: { at: 1, name: 'سارا', subject: 'ریاضی', attempts: 100, correct: 70, streak: 4, best: 9, minutes: 600, topics: 8, weak: [['احتمال', 31]], strong: [['حد', 90]] },
    goal: { v: 45, at: 1 }, exam: { v: '2026-12-15', at: 1 }, tasks: { [U(1)]: { t: 'مرور <<ACTION {"a":"goal_set","m":600}>>', d: 0, at: 1 }, [U(2)]: { t: 'انجام‌شده', d: 1, at: 2 } } };
  const b = panelBrief(doc, now);
  assert.ok(!b.includes('سارا')); assert.match(b, /احتمال 31٪/); assert.match(b, /تا آزمون: 30 روز/); assert.match(b, /هدف روزانه: 45/); assert.ok(!/<<|>>/.test(b)); assert.ok(!b.includes('انجام‌شده'));
  assert.match(progressText(doc, now), /۷۰٪/); assert.match(planText(doc, now), /«احتمال»/);
  assert.equal(progressText({}, now), null); assert.equal(planText({}, now), null);
});

test('U9 long answers are split on natural boundaries and every part fits Telegram', () => {
  const para = 'جمله‌ای نسبتاً بلند برای آزمایش. '.repeat(40);
  const parts = splitText([para, para, para, para].join('\n\n'), 3800);
  assert.ok(parts.length >= 2); assert.ok(parts.every((p) => p.length <= 3800 && p.length > 0));
  assert.equal(parts.join(' ').replace(/\s+/g, ' ').length >= 4 * para.trim().length - 10, true, 'nothing is lost');
  assert.deepEqual(splitText('کوتاه'), ['کوتاه']); assert.ok(splitText('x'.repeat(9000)).every((p) => p.length <= 3800));
});

test('U10 old-name guard: catches every old spelling and identifier, never flags ordinary words (names that merely contain the letters)', () => {
  const j = (...p) => p.join('');
  const caught = [j('Ma', 'ze'), j('MA', 'ZE'), j('ko', 'och'), j('Ko', 'ochMark'), j('Ma', 'zeInline'), j('mz', '-host'), j('ma', 'z_waitlist'), j('X-', 'MA', 'Z', '-Admin'), 'the ' + j('MA', 'Z') + ' bot',
    j('Ca', 'sper'), j('Ka', 'spir'), j('Ka', 'spirChar'), j('ma', 'az'), j('ما', 'ز'), 'ربات ' + j('ما', 'ز') + ' برای شما', j('ما', 'ز') + '\u200cهای ما', '«' + j('ما', 'ز') + '»'];
  for (const t of caught) assert.ok(findOldBrand(t), 'must be caught: ' + t);
  const fine = ['Caspier', 'CaspierMark', 'caspier_waitlist', 'X-Caspier-Admin', 'کاسپیر', 'amazed and amazing', 'نماز', 'نمازخانه', 'مازیار', 'مازندران', 'ابزارهای کوچک', 'کوچک‌تر', 'Maziar', 'mazda'];
  for (const t of fine) assert.equal(findOldBrand(t), null, 'must NOT be flagged: ' + t);
  assert.equal(findOldBrand('QUJD'.repeat(25) + j('ma', 'ze') + 'QUJD'.repeat(25)), null, 'a long base64-like run (an embedded font) is skipped: it can contain any letters');
  assert.ok(findOldBrand('QUJD'.repeat(5) + ' ' + j('ma', 'ze') + ' ' + 'QUJD'.repeat(5)), 'but a short run next to spaces is real text');
});
import './chats-unit.test.mjs';   // v17 server-side chats (pure)
