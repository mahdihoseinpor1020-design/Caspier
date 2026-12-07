// Konkur analytics + تراز / rank RANGES (worker/parts/66-rank.mjs): pure logic, no network, no database.
// Run: node --test tests/rank-unit.test.mjs   (needs worker/worker.mjs: node tools/build-worker.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as W from '../worker/worker.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-12-07T10:00:00Z');
const day = (d) => new Date(NOW - d * 864e5).toISOString();
const sub = (subject, n, correct, blank) => ({ subject, n, correct, blank });
/* one mock exam row as exam_mock_list returns it (summary.subjects with counts) */
const mock = (d, b, c, p, m, size = 'mini') => ({ created_at: day(d), size, summary: { subjects: [sub('biology', 22, b, 3), sub('chemistry', 17, c, 3), sub('physics', 15, p, 3), sub('math', 15, m, 3)] } });
const report = (mocks, extra = {}) => W.rkReport({ S: {}, mocks, topics: W.LEARN_TOPICS, now: NOW, stream: 'tajrobi', ...extra });

test('RK_DATA is exactly data/konkur-rank/tajrobi.json (one source, every number cited)', () => {
  const file = JSON.parse(fs.readFileSync(path.join(root, 'data/konkur-rank/tajrobi.json'), 'utf8'));
  assert.deepEqual(JSON.parse(JSON.stringify(W.RK_DATA)), file);
  for (const t of [...W.RK_DATA.pctToTaraz, W.RK_DATA.gpaToRecords, ...W.RK_DATA.tarazToRank]) assert.match(t.url, /^https:\/\//, t.id + ' has a source url');
  assert.equal(W.RK_DATA.formula.konkurShare + W.RK_DATA.formula.recordsShare, 1);
});

test('tables are ordered: percent→taraz rises, taraz→rank falls (a better taraz is never a worse rank)', () => {
  for (const t of W.RK_DATA.pctToTaraz) for (let i = 1; i < t.points.length; i++) { assert.ok(t.points[i][0] > t.points[i - 1][0]); assert.ok(t.points[i][1] > t.points[i - 1][1], t.id); }
  for (const tb of W.RK_DATA.tarazToRank) {
    let prev = 0;
    for (let k = 13500; k >= 3000; k -= 250) { const r = W.rkRankAt(tb, k).rank; assert.ok(r >= prev, tb.id + ' at ' + k); prev = r; }
  }
});

test('min-data gate: no range before ' + W.RK_MIN_MOCKS + ' mocks and ' + W.RK_MIN_Q + ' questions; it says what is missing', () => {
  const none = report([]);
  assert.equal(none.empty, true); assert.equal(none.estimate.ok, false); assert.equal(none.estimate.reason, 'need_data');
  assert.deepEqual([none.estimate.need.mocks, none.estimate.need.questions], [0, 0]);
  const one = report([mock(1, 14, 9, 7, 7)]);
  assert.equal(one.estimate.ok, false); assert.equal(one.estimate.need.mocks, 1); assert.equal(one.estimate.need.questions, 69);
  assert.match(W.rkText(one), /دست‌کم/);
  const old = report([mock(200, 14, 9, 7, 7), mock(190, 14, 9, 7, 7)]);    /* older than the window: do not count */
  assert.equal(old.estimate.ok, false);
  assert.equal(W.rkReport({ S: {}, mocks: [mock(1, 14, 9, 7, 7), mock(3, 14, 9, 7, 7)], topics: W.LEARN_TOPICS, now: NOW, stream: 'riazi' }).estimate.reason, 'stream');
});

test('estimate: an ordered RANGE (best ≤ mid ≤ worst, taraz low ≤ high), rounded to 2 significant digits, with confidence + notes', () => {
  const r = report([mock(2, 15, 10, 8, 8), mock(9, 13, 9, 7, 7)]);
  const e = r.estimate;
  assert.equal(e.ok, true);
  assert.ok(e.rank.best <= e.rank.mid && e.rank.mid <= e.rank.worst, JSON.stringify(e.rank));
  assert.ok(e.rank.best < e.rank.worst, 'a range, never one number');
  assert.ok(e.totalTaraz.low <= e.totalTaraz.mid && e.totalTaraz.mid <= e.totalTaraz.high);
  assert.ok(e.pctRange[0] <= e.weightedPct && e.weightedPct <= e.pctRange[1]);
  for (const n of [e.rank.best, e.rank.worst]) assert.ok(n < 10 || String(n).replace(/0+$/, '').length <= 2, 'rounded: ' + n);
  assert.ok(['کم', 'متوسط', 'نسبتاً خوب'].includes(e.confidence));
  assert.ok(e.notes.length >= 4 && e.sources.length >= 4);
  assert.match(W.rkText(r), /بازهٔ رتبهٔ کشوری/);
  /* better mocks → a better (smaller) rank range */
  const better = report([mock(2, 20, 15, 12, 12), mock(9, 19, 14, 11, 11)]).estimate;
  assert.ok(better.rank.worst <= e.rank.best || better.rank.mid < e.rank.mid);
});

test('GPA: optional, Persian digits accepted, out-of-range ignored; a high GPA lifts the total taraz', () => {
  assert.equal(W.rkGpa('۱۸٫۵'), 18.5); assert.equal(W.rkGpa('19.25'), 19.25);
  assert.equal(W.rkGpa('9'), null); assert.equal(W.rkGpa('21'), null); assert.equal(W.rkGpa('abc'), null); assert.equal(W.rkGpa(null), null);
  const m = [mock(2, 12, 8, 6, 6), mock(9, 12, 8, 6, 6)];
  const base = report(m).estimate, hi = report(m, { gpa: '19.8' }).estimate, bad = report(m, { gpa: '25' }).estimate;
  assert.equal(base.records.assumed, true); assert.equal(bad.records.assumed, true);
  assert.equal(hi.records.gpa, 19.8);
  assert.ok(hi.totalTaraz.mid > base.totalTaraz.mid);
  assert.ok(hi.rank.mid <= base.rank.mid);
});

test('top moves: at most 3 real chapters, sorted by gain, target above mastery, rank gain only with an estimate', () => {
  const S = { mastery: {} };
  const r = W.rkReport({ S, mocks: [mock(2, 12, 8, 6, 6), mock(9, 12, 8, 6, 6)], topics: W.LEARN_TOPICS, now: NOW, stream: 'tajrobi' });
  assert.ok(r.moves.length >= 1 && r.moves.length <= 3);
  const ids = new Set(W.LEARN_TOPICS.map((t) => t.id));
  for (let i = 0; i < r.moves.length; i++) {
    const m = r.moves[i];
    assert.ok(ids.has(m.id)); assert.ok(m.target > m.mastery); assert.ok(m.rankGain >= 0);
    if (i) assert.ok(r.moves[i - 1].weightedGain >= m.weightedGain);
  }
  const noEst = report([mock(2, 12, 8, 6, 6)]);
  for (const m of noEst.moves) assert.equal(m.rankGain, undefined);
});

test('the bot text never names a provider or model; analysis text from the student\'s own numbers', () => {
  const r = report([mock(2, 15, 10, 8, 8), mock(9, 13, 9, 7, 7)]);
  for (const k of ['rank', 'analysis']) assert.doesNotMatch(W.rkText(r, k), /Gemini|Google|GPT|OpenAI|Claude|model/i);
  assert.match(W.rkText(r, 'analysis'), /تحلیل واقعی تو/);
  assert.match(W.rkText({ ok: false }), /کمی بعد/);
});
