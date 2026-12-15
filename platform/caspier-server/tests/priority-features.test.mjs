import test from 'node:test';
import assert from 'node:assert/strict';

const W = await import('../worker/worker.mjs');

test('Priority queue & cost budgeter protect safety and interactive tiers', () => {
  assert.equal(W.pqClassify('/api/learn/coach', ''), 'P1_INTERACTIVE');
  assert.equal(W.pqClassify('/api/learn/question', ''), 'P2_PRACTICE');
  assert.equal(W.pqClassify('/api/learn/topup', ''), 'P3_BACKGROUND');
  assert.equal(W.pqClassify('/api/learn/coach', 'crisis'), 'P0_SAFETY');

  assert.equal(W.pqBudgetCheck({ tier: 'P0_SAFETY', usedToday: 999999, dailyBudget: 100 }).allow, true);
  assert.equal(W.pqBudgetCheck({ tier: 'P3_BACKGROUND', usedToday: 100, dailyBudget: 1000, activeInteractive: 5 }).reason, 'yield_to_interactive');
  assert.equal(W.pqBudgetCheck({ tier: 'P3_BACKGROUND', usedToday: 860, dailyBudget: 1000, activeInteractive: 0 }).reason, 'background_budget_cap');
  assert.equal(W.pqBudgetCheck({ tier: 'P1_INTERACTIVE', usedToday: 860, dailyBudget: 1000 }).allow, true);
});

test('Diagram sanitizer & offline pack builder', () => {
  assert.equal(W.pqValidateDiagram({ kind: 'svg', caption: 'نمودار', data: '<svg><script>alert(1)</script></svg>' }).ok, false);
  assert.equal(W.pqValidateDiagram({ kind: 'svg', caption: 'نمودار', data: '<svg><circle r="5"/></svg>' }).ok, true);
  const pack = W.pqBuildOfflinePack({
    profile: { grade: 12, stream: 'tajrobi' },
    questions: [{ id: 'q1', topic: 'زیست', subject: 'biology', stem: 'سؤال نمونه؟', options: ['۱', '۲', '۳', '۴'], correct_index: 0, explanation: 'توضیح', secretInternalField: 'drop' }],
  });
  assert.equal(pack.count, 1);
  assert.equal(pack.items[0].secretInternalField, undefined);
});

test('Gentle tomorrow follow-up & segmented exam', () => {
  const t0 = 1_700_000_000_000;
  const flag = W.wbGentleFollowupMark(t0);
  assert.equal(W.wbGentleFollowupDue(flag, t0 + 2 * 3600e3).due, false);
  assert.equal(W.wbGentleFollowupDue(flag, t0 + 22 * 3600e3).due, true);
  assert.equal(W.wbGentleFollowupDue(flag, t0 + 50 * 3600e3).due, false);

  const segs = W.wbSegmentedExam([{ title: 'زیست', questions: 20, minutes: 25 }, { title: 'شیمی', questions: 20, minutes: 25 }]);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].breakAfterSec, 180);
  assert.equal(segs[1].breakAfterSec, 0);
});

test('Scorecard Report Model runs 3 verification checks before reporting', () => {
  const low = W.kqScorecardReport({ exams: [{ subject: 'biology', score_pct: 60 }] });
  assert.equal(low.ok, false);
  assert.equal(low.verified, false);

  const ok = W.kqScorecardReport({
    exams: [
      { subject: 'biology', score_pct: 72 },
      { subject: 'physics', score_pct: 48 },
      { subject: 'chemistry', score_pct: 65 },
    ],
    goal: { ok: true, weightedPct: { low: 68, high: 74 } },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.verified, true);
  assert.equal(ok.checksPassed, 3);
  assert.equal(ok.strongest.subject, 'biology');
  assert.equal(ok.weakest.subject, 'physics');
});

test('Academic depth: prerequisite graph & Konkur trap classifier', () => {
  const diag = W.acaDiagnosePrerequisites({ mastery: { 'حد و پیوستگی': 40 }, misses: {} }, 'مشتق');
  assert.equal(diag.weakPrereqs.length, 1);
  assert.equal(diag.weakPrereqs[0].topic, 'حد و پیوستگی');
  assert.ok(diag.recommendation.includes('حد و پیوستگی'));

  const trapBio = W.acaAnalyzeTrap({ stem: 'همهٔ یاخته‌های گیاهی کلروپلاست دارند.', subject: 'biology' });
  assert.equal(trapBio.id, 'biology_quantifier');

  const trapNeg = W.acaAnalyzeTrap({ stem: 'کدام عبارت نادرست است؟', subject: 'chemistry' });
  assert.equal(trapNeg.id, 'reading_negation');
});

test('Behavioral psychology: real-time tilt detector & confidence calibration', () => {
  const tilt = W.wbDetectTilt([
    { correct: false, elapsedMs: 2500 },
    { correct: false, elapsedMs: 3100 },
    { correct: false, elapsedMs: 4200 },
  ]);
  assert.equal(tilt.tilted, true);
  assert.equal(tilt.kind, 'impulsive');

  const calm = W.wbDetectTilt([{ correct: true, elapsedMs: 12000 }, { correct: false, elapsedMs: 18000 }]);
  assert.equal(calm.tilted, false);

  const over = W.wbCalibrateConfidence({ calib: { sure: { total: 10, correct: 4 }, guess: { total: 2, correct: 1 } } });
  assert.equal(over.status, 'overconfident');

  const under = W.wbCalibrateConfidence({ calib: { sure: { total: 2, correct: 2 }, guess: { total: 8, correct: 6 } } });
  assert.equal(under.status, 'underconfident');
});

test('Live exam pace & model router', () => {
  const pace = W.kqLivePace(10, 900, 30, 30);
  assert.equal(pace.ready, true);
  assert.equal(pace.finishPct, 67);

  assert.equal(W.pqRouteModel('lesson_summary', 'P2_PRACTICE').lane, 'fast');
  assert.equal(W.pqRouteModel('blind_judge', 'P3_BACKGROUND').lane, 'reasoning');
  assert.equal(W.pqCacheKey('lesson', ['Bio-10', 'Simple']), 'pq:lesson:bio-10|simple');
});
