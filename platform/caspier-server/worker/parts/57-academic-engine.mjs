/* Academic Depth Engine: Prerequisite Knowledge Graph + Konkur Trap Classifier (57-academic-engine.mjs).
   Pure, zero-I/O, brand-safe Persian coaching. */

const ACA_PREREQS = Object.freeze({
  'استوکیومتری': ['مول و جرم مولی', 'موازنهٔ واکنش‌ها'],
  'تعادل شیمیایی': ['سینتیک شیمیایی', 'استوکیومتری'],
  'اسید و باز': ['غلظت مولی و pH', 'تعادل شیمیایی'],
  'مشتق': ['حد و پیوستگی', 'تابع و دامنه'],
  'انتگرال': ['مشتق', 'مثلثات'],
  'الکتریسیته جاری': ['الکتریسیته ساکن', 'کار و انرژی'],
  'مغناطیس و القا': ['الکتریسیته جاری', 'بردارها و نیرو'],
  'ژنتیک': ['میتوز و میوز', 'مولکول‌های اطلاعاتی'],
  'تنظیم عصبی': ['یاخته و غشا', 'تنظیم هورمونی'],
  'تنفس یاخته‌ای': ['ساختار یاخته', 'آنزیم‌ها و ATP'],
  'فتوسنتز': ['ساختار کلروپلاست', 'تنفس یاخته‌ای'],
});

function acaDiagnosePrerequisites(S, targetTopic) {
  const target = String(targetTopic || '').trim();
  if (!target) return { topic: '', weakPrereqs: [], recommendation: null };
  const direct = ACA_PREREQS[target] || [];
  if (!direct.length) {
    // fuzzy match by substring
    for (const [k, deps] of Object.entries(ACA_PREREQS)) {
      if (target.includes(k) || k.includes(target)) { direct.push(...deps); break; }
    }
  }
  const mastery = (S && typeof S.mastery === 'object' && S.mastery) || {};
  const misses = (S && typeof S.misses === 'object' && S.misses) || {};
  const weakPrereqs = [];
  for (const dep of direct) {
    const m = typeof mastery[dep] === 'number' ? mastery[dep] : null;
    let openMiss = 0;
    for (const mk of Object.values(misses)) {
      if (mk && !mk.resolved && mk.topic && String(mk.topic).includes(dep)) openMiss += mk.miss | 0;
    }
    if ((m !== null && m < 65) || openMiss >= 2) {
      weakPrereqs.push({ topic: dep, mastery: m, openMiss });
    }
  }
  return {
    topic: target,
    weakPrereqs,
    recommendation: weakPrereqs.length
      ? `قبل از ادامهٔ «${target}»، بهتره ۵ دقیقه پیش‌نیاز «${weakPrereqs[0].topic}» رو مرور کنی تا گره اصلی باز شه.`
      : null,
  };
}

const ACA_TRAPS = Object.freeze({
  biology_quantifier: {
    id: 'biology_quantifier',
    fa: 'دام قیدها (همه / بعضی / فقط / همیشه)',
    tip: 'در زیست، زیر قیدهایی مثل «همه»، «فقط»، «هیچ» و «همیشه» خط بکش و با یک مثال نقض از کتاب بررسی‌شون کن.',
  },
  reading_negation: {
    id: 'reading_negation',
    fa: 'دام فعل منفی (نیست / نادرست / به جز)',
    tip: 'دوباره آخر صورت سؤال رو چک کن؛ خیلی وقت‌ها «کدام نادرست است» رو با «درست است» اشتباه می‌خونیم.',
  },
  physics_unit_sign: {
    id: 'physics_unit_sign',
    fa: 'دام واحد و علامت منفی',
    tip: 'قبل از انتخاب گزینه، یکای نهایی (سانتی‌متر/متر، میلی‌آمپر/آمپر) و جهت بردار/علامت رو یه بار چک کن.',
  },
  math_domain: {
    id: 'math_domain',
    fa: 'دام دامنه و ریشهٔ اضافی',
    tip: 'هر ریشه‌ای که به دست آوردی رو توی مخرج، رادیکال یا شرط اولیه بذار تا ریشهٔ غیرقابل قبول حذف شه.',
  },
  chemistry_exception: {
    id: 'chemistry_exception',
    fa: 'دام استثنا و حالت فیزیکی',
    tip: 'توی شیمی به حالت فیزیکی (گاز/مایع/محلول) و استثناهای کتاب درسی دقت ویژه کن.',
  },
});

function acaAnalyzeTrap({ stem = '', pickedText = '', subject = '' } = {}) {
  const s = String(stem || '');
  const p = String(pickedText || '');
  if (/(نادرست|غلط|نیست|به جز|کدام‌یک .* نمی‌)/.test(s)) return ACA_TRAPS.reading_negation;
  if (subject === 'biology' || /(همهٔ|تمامی|فقط|تنها|همیشه|هرگز|برخی|بعضی)/.test(s + ' ' + p)) return ACA_TRAPS.biology_quantifier;
  if (subject === 'physics' || /(میلی|سانتی|کیلو|میکرو|منفی|خلاف جهت)/.test(s + ' ' + p)) return ACA_TRAPS.physics_unit_sign;
  if (subject === 'math' || /(دامنه|ریشه|مخرج|نامساوی|لگاریتم)/.test(s)) return ACA_TRAPS.math_domain;
  if (subject === 'chemistry' || /(گاز|مایع|محلول|جامد|استثنا|الکترونگاتیوی)/.test(s + ' ' + p)) return ACA_TRAPS.chemistry_exception;
  return null;
}
