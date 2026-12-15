import test from 'node:test';
import assert from 'node:assert/strict';

const W = await import('../worker/worker.mjs');

test('impNormalizeProvenance rejects missing legal confirmation or invalid license', () => {
  const r1 = W.impNormalizeProvenance({ source_name: 'تست', license_type: 'publisher_licensed', legal_confirmed: false });
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.includes('legal_confirmation_required'));

  const r2 = W.impNormalizeProvenance({ source_name: 'تست', license_type: 'scraped_unknown', legal_confirmed: true });
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.includes('invalid_license_type'));

  const r3 = W.impNormalizeProvenance({ source_name: 'دفترچه کنکور سراسری ۱۴۰۳', license_type: 'official_released_konkur', legal_confirmed: true, version: '1403.1' });
  assert.equal(r3.ok, true);
  assert.ok(r3.provenance.batch_id.startsWith('imp_'));
});

test('impValidateBatch filters invalid questions and attaches provenance', () => {
  const topic = { id: 'bio-10-1', subject: 'biology', grade: 10, title: 'دنیای زنده' };
  const res = W.impValidateBatch({
    meta: { source_name: 'تألیف اختصاصی زیست', license_type: 'original_authored', legal_confirmed: true, version: '1405.1' },
    topic,
    items: [
      {
        stem: 'کدام بخش در یاخته‌ی گیاهی وظیفه‌ی فتوسنتز و ساخت قند را بر عهده دارد؟',
        options: ['کلروپلاست در بافت سبز گیاه', 'ریبوزوم آزاد در سیتوپلاسم', 'لیزوزوم در واکوئل مرکزی', 'دستگاه گلژی در غشای هسته'],
        correct_index: 0,
        explanation: 'کلروپلاست یا سبزدیسه محل انجام فتوسنتز در یاخته‌های گیاهی است.',
        difficulty: 'easy',
        concept: 'کلروپلاست',
      },
      { stem: 'بد', options: ['۱', '۲'], correct_index: 0, explanation: 'کوتاه' }
    ]
  });
  assert.equal(res.ok, true);
  assert.equal(res.valid.length, 1);
  assert.equal(res.rejected.length, 1);
  assert.equal(res.valid[0].provenance.license_type, 'original_authored');
  assert.ok(res.valid[0].cite.includes('تألیف اختصاصی زیست'));
});

test('impAllocateByBlueprint distributes questions proportionally to marks and difficulty mix', () => {
  const out = W.impAllocateByBlueprint({
    total: 20,
    chapters: [
      { topic_id: 'bio-12-1', chapter: 1, title: 'مولکول‌های اطلاعاتی', marks: 3 },
      { topic_id: 'bio-12-4', chapter: 4, title: 'تغییر در اطلاعات وراثتی', marks: 5 },
      { topic_id: 'bio-12-5', chapter: 5, title: 'از ماده به انرژی', marks: 2 },
    ]
  });
  assert.equal(out.total, 20);
  const sum = out.allocations.reduce((s, a) => s + a.count, 0);
  assert.equal(sum, 20);
  const ch4 = out.allocations.find((a) => a.chapter === 4);
  assert.equal(ch4.count, 10);
  assert.equal(ch4.difficulties.easy + ch4.difficulties.medium + ch4.difficulties.hard, 10);
});
