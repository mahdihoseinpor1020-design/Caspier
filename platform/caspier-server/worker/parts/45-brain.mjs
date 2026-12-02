/* The server's own brain (tier 1). It answers the plain, everyday requests deterministically — no LLM, no third party, no cost, instant, and it
   keeps working when the AI is switched off. Anything it is not SURE about returns { hit: false } and the message goes on to the AI (tier 2).
   Rules that never bend:
   · it only ever touches the student's own panel numbers; it never invents a fact;
   · every change (add task, tick task, goal, exam date) is returned as an ACTION that the bot confirms with Yes/No buttons — the brain never writes;
   · questions ("…؟", "آیا …") are never turned into actions; text with markup (< >) is never turned into a task;
   · input is cut to 400 characters and every pattern is anchored and bounded, so it cannot be used to burn CPU. */
const BRAIN_MAX_IN = 400;
const BRAIN_MONTHS_RE = J_MONTHS.join('|');
function brainNorm(t) {
  return String(t == null ? '' : t).slice(0, BRAIN_MAX_IN)
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/ي|ى/g, 'ی').replace(/ك/g, 'ک').replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[\u200b\u200d\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
const BRAIN_STOP = new Set(['اون', 'اونو', 'اینو', 'این', 'همین', 'همینو', 'اونم', 'چیزی', 'یه', 'یک', 'ی', 'تسک', 'کار']);
function brainTaskText(raw) {
  let s = String(raw || '').replace(/^[\s:\-–"«»'`]+/, '').replace(/[\s:\-–"«»'`.!]+$/, '').replace(/\s+(?:رو|را)$/, '').trim();
  if (s.length < 2 || BRAIN_STOP.has(s) || /[<>]/.test(s)) return '';
  s = cleanText(fa(s), 140);
  return s && s.length >= 2 ? s : '';
}
const BRAIN_NUM_WORD = { یک: 1, یه: 1, دو: 2, سه: 3, چهار: 4, پنج: 5, شش: 6 };
function brainMinutes(num, unit, half) {
  let v = /^\d+(?:\.\d+)?$/.test(num) ? parseFloat(num) : (BRAIN_NUM_WORD[num] || (num === 'نیم' ? 0.5 : NaN));
  if (!(v > 0)) return NaN;
  const m = unit === 'ساعت' ? v * 60 + (half ? 30 : 0) : v + (half ? 30 : 0);
  return Number.isInteger(m) ? m : Math.round(m);
}
const BRAIN_FEATURES = [
  ['برنامه', 'برنامهٔ امروزت'], ['پیشرفت', 'پیشرفتت'], ['تسک', 'لیست تسک‌هات'], ['هدف', 'هدف روزانه‌ات'], ['آزمون', 'چند روز تا آزمون'],
];
function brainRoute(rawText, doc, nowMs) {
  const NO = { hit: false };
  const n = brainNorm(rawText);
  if (n.length < 3 || n.length > 300) return NO;
  const d = doc && typeof doc === 'object' ? doc : {};
  let m;

  /* ---- information: answers from the student's own numbers (questions are fine here) ---- */
  const asks = (re) => re.test(n);
  if (!/(?:بچین|بریز|بساز|طراحی|پیشنهاد|کمکم|چیکار|چی\s?کار|چه\s?کار|راهنمایی)/.test(n)) {
    if (asks(/^(?:برنامه(?:\s?ی)?\s?(?:امروز|الان|من)?(?:م|ام)?\s?(?:چیه|چیست|چی هست|رو نشون(?:م)? بده|رو بگو)|(?:برنامه(?:\s?ی)? امروز(?:م)?|برنامه ام)(?: رو)?(?: نشون(?:م)? بده| بده)?)\s?[؟?!.]*$/)) {
      const t = planText(d, nowMs); return { hit: true, kind: 'answer', html: t || 'هنوز آماری از تمرین‌هات ندارم. اپ رو باز کن و چند سؤال حل کن تا برات برنامه بچینم.' };
    }
    if (asks(/^(?:پیشرفت|وضعیت|آمار)(?:\s?م|\s?ام| من)?(?: چطوره| چیه| چطور پیش میره| رو نشون(?:م)? بده| رو بگو)?\s?[؟?!.]*$/)) {
      const t = progressText(d, nowMs); return { hit: true, kind: 'answer', html: t || 'هنوز آماری از تمرین‌هات ندارم. اپ رو باز کن و چند سؤال حل کن.' };
    }
    if (asks(/^(?:تسک|کار|وظیفه)(?:\s?ها)?(?:\s?م|\s?ام|\s?هام|\s?ام)?(?: چیه| چیا| چیا هستن| کدوما| کدومه| رو نشون(?:م)? بده)?\s?[؟?!.]*$|^لیست (?:تسک|کار|وظیفه)(?:\s?ها)?(?:\s?م|\s?ام|\s?هام)?\s?[؟?!.]*$/)) {
      const open = openTasks(d);
      if (!open.length) return { hit: true, kind: 'answer', html: 'الان تسک بازی نداری. هر وقت خواستی بنویس: «تسک اضافه کن: …»' };
      const L = ['<b>تسک‌های بازت</b>', ''].concat(open.slice(0, 12).map((t, i) => fa(i + 1) + ') ' + esc(t.t)));
      if (open.length > 12) L.push('… و ' + fa(open.length - 12) + ' تای دیگه');
      L.push('', 'برای تیک‌زدن بنویس: «تسک ۲ انجام شد»');
      return { hit: true, kind: 'answer', html: L.join('\n') };
    }
    if (asks(/^(?:چند روز|چقدر) (?:تا|به|مونده تا|مونده به|باقی مونده تا|باقی مونده به)(?: ?ی)? (?:آزمون|امتحان|کنکور)(?:م|ام)?(?: مونده| باقی مونده| مونده؟| هست)?\s?[؟?!.]*$|^(?:آزمون|امتحان|کنکور)(?:م|ام)? (?:کی|چه روزی|چه تاریخیه|چند روز دیگه) ?(?:هست|است|ه|بود)?\s?[؟?!.]*$/)) {
      const iso = d.exam && d.exam.v, left = iso ? daysUntil(iso, nowMs) : null;
      if (left === null || left < 0) return { hit: true, kind: 'answer', html: 'تاریخ آزمونت هنوز ثبت نشده. مثلاً بنویس: «آزمونم ۱۴۰۵/۱۰/۱۵ است»' };
      return { hit: true, kind: 'answer', html: '📅 ' + (left === 0 ? 'آزمونت <b>امروز</b> است' : '<b>' + fa(left) + ' روز</b> تا آزمون مونده') + ' (' + esc(jalaliLabel(iso)) + ')' };
    }
    if (asks(/^هدف(?: روزانه)?(?:\s?م|\s?ام| من)? (?:چنده|چقدره|چیه|چند دقیقه است|چند دقیقه ست)\s?[؟?!.]*$/)) {
      const g = (d.goal && d.goal.v) || 45; return { hit: true, kind: 'answer', html: 'هدف روزانه‌ات <b>' + fa(g) + ' دقیقه</b> است. برای عوض‌کردن بنویس: «هدف روزانه رو ۶۰ دقیقه کن»' };
    }
  }

  /* ---- changes: never from a question; always confirmed by the student before anything is written ---- */
  if (/[؟?]\s*$/.test(n) || /^(?:آیا|چرا|چطور|چطوری|چیه|کی |کجا|چند |چقدر)/.test(n)) return NO;
  const body = n.replace(/^(?:لطفا|ببین|خب|باشه|مرسی|راستی|یه چیزی)\s+/, '');

  /* add a task:  «تسک اضافه کن: …» · «تسک جدید: …» · «… رو به تسک‌هام اضافه کن» */
  if ((m = /^(?:یه |یک )?(?:تسک|کار|وظیفه)(?: جدید)? ?(?:اضافه کن|بساز|ثبت کن|بذار|بزار)? ?[:\-–]\s*(.{2,200})$/.exec(body))
    || (m = /^(?:یه |یک )?(?:تسک|کار|وظیفه)(?: جدید)? (?:اضافه کن|بساز|ثبت کن) ?[:\-–]? ?(.{2,200})$/.exec(body))
    || (m = /^(.{2,200}?) (?:رو |را )?(?:به )?(?:لیست|تسک ?ها|تسک ?هام|تسکام|کارام|کار ?هام|کار ?ها)(?: ?م| ?ام)?(?: رو)? (?:اضافه کن|اضافه کنید|اضافه کنی)$/.exec(body))) {
    const t = brainTaskText(m[1]);
    if (t) return { hit: true, kind: 'action', html: '', action: { a: 'task_add', t } };
    return NO;
  }

  /* tick a task:  «تسک ۲ انجام شد» · «کار شماره ۳ رو تیک بزن» */
  if ((m = /^(?:تسک|کار|وظیفه)(?: شماره)? (\d{1,3})(?: رو| را)? (?:انجام شد|انجام دادم|تموم شد|تمام شد|تیک بزن|انجام شده)$/.exec(body))
    || (m = /^(?:تیک بزن|انجام شد|تموم شد) (?:تسک|کار|وظیفه)(?: شماره)? (\d{1,3})$/.exec(body))) {
    const k = Number(m[1]), t = openTasks(d)[k - 1];
    if (!t) return { hit: true, kind: 'answer', html: 'تسک باز شمارهٔ ' + fa(k) + ' نداری. بنویس «تسک‌هام» تا لیست رو ببینی.' };
    return { hit: true, kind: 'action', html: '', action: { a: 'task_done', id: t.id.slice(0, 8), label: t.t.length > 60 ? t.t.slice(0, 59) + '…' : t.t } };
  }

  /* daily goal:  «هدف روزانه رو ۶۰ دقیقه کن» · «هدفم رو ۲ ساعت بذار» · «هدف امروزم یک ساعت و نیم» */
  if ((m = /^هدف(?: روزانه| امروز)?(?:م|ام| من)?(?: رو| را)? (?:رو )?(\d+(?:\.\d+)?|یک|یه|دو|سه|چهار|پنج|شش|نیم) (ساعت|دقیقه)( و نیم)? ?(?:بذار|بزار|کن|بشه|تنظیم کن|ثبت کن|بذارش|عوض کن|بذاری)?$/.exec(body))
    || (m = /^(?:هدف(?: روزانه| امروز)?(?:م|ام| من)?(?: رو| را)?) (?:بذار|بزار|کن|تنظیم کن|ثبت کن|عوض کن) (\d+(?:\.\d+)?|یک|یه|دو|سه|چهار|پنج|شش|نیم) (ساعت|دقیقه)( و نیم)?$/.exec(body))) {
    const mins = brainMinutes(m[1], m[2], !!m[3]);
    if (!Number.isInteger(mins) || mins < 10 || mins > 180) return { hit: true, kind: 'answer', html: 'هدف روزانه باید بین ۱۰ تا ۱۸۰ دقیقه باشه. یه عدد توی این بازه بگو.' };
    return { hit: true, kind: 'action', html: '', action: { a: 'goal_set', m: mins } };
  }

  /* exam date:  «آزمونم ۱۴۰۵/۱۰/۱۵ است» · «تاریخ آزمون رو بذار ۱۵ دی ۱۴۰۵» — only a COMPLETE date counts */
  if (/(?:آزمون|امتحان|کنکور)/.test(body)) {
    const dm = /(\d{4}\s?[\/\-.]\s?\d{1,2}\s?[\/\-.]\s?\d{1,2}|\d{1,2}\s?[\/\-.]\s?\d{1,2}\s?[\/\-.]\s?\d{4}|\d{1,2} [\u0600-\u06ff]+ \d{2,4})/.exec(body);
    if (dm) {
      const iso = parseDateFa(dm[1]);
      if (!iso) return { hit: true, kind: 'answer', html: 'این تاریخ رو متوجه نشدم. به این شکل بنویس: «آزمونم ۱۴۰۵/۱۰/۱۵ است»' };
      const left = daysUntil(iso, nowMs);
      if (left === null || left < 0 || left > 1095) return { hit: true, kind: 'answer', html: 'تاریخ آزمون باید از امروز تا سه سال آینده باشه.' };
      return { hit: true, kind: 'action', html: '', action: { a: 'exam_set', d: iso, j: jalaliLabel(iso) } };
    }
  }
  return NO;
}
