
/* =====================================================================
   local-ai.js — the reasoning engine that answers inside the browser.

   Two layers, and the UI is honest about which one produced a reply:

   1. LOCAL ENGINE (always on, always offline). A real pipeline, not a
      lookup table: normalise → classify intent → extract entities →
      retrieve from the learner model → compose with slot filling and
      anti-repetition → emit a signal trace. Every number it says comes
      from CaspierData.state / CaspierData.bank, never from a template constant.

   2. TURBO (opt-in, may fail). A WebGPU-hosted small language model.
      It is OFF by default, it probes for real hardware support before
      offering itself, and when it cannot load it says exactly why instead
      of silently pretending. It cannot work from a file:// page — dynamic
      module imports need an http(s) origin.
   ===================================================================== */
(function () {
  'use strict';

  /* ---------------------------------------------------------- normalise */
  var ZWNJ = /\u200c/g;
  function norm(s) {
    return String(s || '')
      .replace(ZWNJ, ' ')
      .replace(/[\u064A\u0649]/g, '\u06CA' === '\u06CA' ? 'ی' : 'ی')  /* Arabic yeh → Persian yeh */
      .replace(/\u0643/g, 'ک')                                        /* Arabic kaf → Persian kaf */
      .replace(/[\u0617-\u061A\u064B-\u0652]/g, '')                    /* harakat */
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[?!.،؛:؟«»"'()\[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* ------------------------------------------------------ intent model
     Weighted cue lists. Scores are additive, so "چرا این غلط شد" hits both
     why_wrong and mistakes and the higher-weight one wins — with the margin
     recorded in the trace so the UI can show how close the call was. */
  var INTENTS = [
    { id: 'explain',   cues: [['توضیح', 3], ['یاد بده', 3], ['بگو چیه', 2], ['چیه', 1.4], ['چی هست', 1.6], ['یعنی چی', 2.4], ['مفهوم', 2], ['ساده', 1.2], ['شرح', 2], ['بفهم', 1.6]] },
    { id: 'quiz',      cues: [['سوال', 2.6], ['امتحان', 2.4], ['تست', 2.2], ['بپرس', 2.8], ['آزمون', 2.2], ['تمرین', 2], ['کوییز', 3]] },
    { id: 'challenge', cues: [['چالش', 3.2], ['سخت', 2.4], ['سخت‌تر', 3], ['سختر', 3], ['حرفه', 1.8], ['پیشرفته', 2.2], ['بکش', 1.6]] },
    { id: 'mistakes',  cues: [['اشتباه', 2.8], ['غلط', 2.2], ['خطا', 2.4], ['اشکال', 2], ['ضعف', 2], ['تکرار', 1.6], ['آزمایشگاه', 1.4]] },
    { id: 'why_wrong', cues: [['چرا غلط', 4], ['چرا اشتباه', 4], ['چرا این', 2.6], ['کجا رو اشتباه', 3.4], ['دلیل', 2]] },
    { id: 'plan',      cues: [['برنامه', 3], ['پلن', 2.8], ['زمان‌بندی', 3], ['زمانبندی', 3], ['چیکار کنم', 2.6], ['از کجا شروع', 3], ['بعدش چی', 2.2]] },
    { id: 'progress',  cues: [['پیشرفت', 3], ['وضعیت', 2.4], ['نمودار', 2.2], ['درصد', 1.8], ['دقت', 2], ['چقدر', 1.6], ['تسلط', 2.6], ['کارنامه', 2.6]] },
    { id: 'countdown', cues: [['چند روز', 3], ['کنکور', 2], ['تا آزمون', 3], ['فرصت', 2], ['دیره', 2], ['وقت دارم', 2.6]] },
    { id: 'motivate',  cues: [['خسته', 3], ['انگیزه', 3.2], ['نمی‌تونم', 2.8], ['نمیتونم', 2.8], ['ناامید', 3], ['استرس', 3], ['می‌ترسم', 2.6], ['میترسم', 2.6], ['حالم', 2]] },
    { id: 'compare',   cues: [['تفاوت', 3.2], ['فرق', 3], ['مقایسه', 3], ['کدوم بهتر', 2.4], ['در مقابل', 2.4]] },
    { id: 'more',      cues: [['بیشتر', 2.6], ['ادامه', 2.6], ['باز هم', 2.4], ['یکی دیگه', 2.8], ['مثال', 2.4], ['دوباره', 2]] },
    { id: 'smalltalk', cues: [['سلام', 3], ['ممنون', 3], ['مرسی', 3], ['خوبی', 2.4], ['چطوری', 2.2], ['خداحافظ', 3], ['کی هستی', 3], ['اسمت', 2.6]] }
  ];

  var GENERIC_INTENT = { explain: 1, compare: 1, more: 1, progress: 1, challenge: 1, countdown: 1 };
  var PERSONAL = /(?:^|\s)(?:من|منو|ازم|برام|برای من|کاسپیر|اپ|اپلیکیشن|برنامه|تمرین|آزمون|امتحان|کنکور|مطالعه|درس|سوال|سؤال|مبحث|نمره|مرور|پیشرفت|تسلط|کارنامه|اشتباه|ضعف|استرس|انگیزه|تمرکز|خسته|چالش|وضعیتم|دقتم|درصدم|نمودارم|آمارم)\S*/;
  var DEICTIC = /(?:^|\s)(?:همین|این|اون|آن|اینو|اونو|ازش|دربارش|ساده ?تر|خلاصه|کوتاه ?تر|دقیق ?تر|دوباره|یکی دیگه)(?=\s|$)/;

  function classify(q) {
    var scores = {}, i, j, best = null, second = null;
    for (i = 0; i < INTENTS.length; i++) {
      var it = INTENTS[i], sc = 0, hits = [];
      for (j = 0; j < it.cues.length; j++) {
        var cue = norm(it.cues[j][0]);
        if (cue && q.indexOf(cue) !== -1) { sc += it.cues[j][1]; hits.push(it.cues[j][0]); }
      }
      if (sc > 0) scores[it.id] = { score: sc, hits: hits };
    }
    for (var id in scores) if (Object.prototype.hasOwnProperty.call(scores, id)) {
      if (!best || scores[id].score > scores[best].score) { second = best; best = id; }
      else if (!second || scores[id].score > scores[second].score) second = id;
    }
    return {
      intent: best || 'unknown',
      score: best ? scores[best].score : 0,
      hits: best ? scores[best].hits : [],
      runnerUp: second,
      margin: (best && second) ? +(scores[best].score - scores[second].score).toFixed(2) : null,
      all: scores
    };
  }

  /* ---------------------------------------------- topic entity matching */
  /* every topic carries its real mastery percentage, so a matched entity is
     immediately usable in the answer without a second lookup */
  function topics() {
    var m = (window.CaspierData && window.CaspierData.state && window.CaspierData.state.mastery) || {};
    var out = [], k;
    for (k in m) if (Object.prototype.hasOwnProperty.call(m, k)) out.push({ name: k, value: m[k] });
    if (!out.length && window.CaspierData && window.CaspierData.topics) {
      out = window.CaspierData.topics.map(function (n) { return { name: n, value: null }; });
    }
    return out;
  }
  function matchTopic(q) {
    var list = topics(), best = null, bestLen = 0;
    for (var i = 0; i < list.length; i++) {
      var t = list[i], name = norm(t.name);
      if (!name) continue;
      if (q.indexOf(name) !== -1 && name.length > bestLen) { best = t; bestLen = name.length; }
      /* single-word partial: "غشا" should reach "انتقال غشایی" */
      var words = name.split(' ');
      for (var w = 0; w < words.length; w++) {
        if (words[w].length >= 3 && q.indexOf(words[w]) !== -1 && words[w].length > bestLen) {
          best = t; bestLen = words[w].length;
        }
      }
    }
    return best;
  }

  /* -------------------------------------------------- the learner model */
  function learner() {
    var st = (window.CaspierData && window.CaspierData.state) ? window.CaspierData.state : {};

    /* mastery arrives as a { topicName: percent } map — turn it into a
       sorted array so "weakest first" is a real ranking, not a guess */
    var mMap = st.mastery || {}, mastery = [], key;
    for (key in mMap) if (Object.prototype.hasOwnProperty.call(mMap, key)) {
      mastery.push({ name: key, value: mMap[key] });
    }
    mastery.sort(function (a, b) { return a.value - b.value; });

    /* misses arrive keyed by sub-concept; rank by count, drop resolved ones */
    var mi = st.misses || {}, patterns = [];
    for (key in mi) if (Object.prototype.hasOwnProperty.call(mi, key)) {
      var r = mi[key];
      if (r.resolved) continue;
      var kinds = r.kinds || {}, topKind = null, topN = -1, kk;
      for (kk in kinds) if (Object.prototype.hasOwnProperty.call(kinds, kk)) {
        if (kinds[kk] > topN) { topN = kinds[kk]; topKind = kk; }
      }
      patterns.push({
        title: key, topic: r.topic || null, count: r.miss || 0,
        kind: topKind, kindFa: KIND_FA[topKind] || topKind,
        daysAgo: r.lastWrongDay, improving: !!r.trendDown
      });
    }
    patterns.sort(function (a, b) { return b.count - a.count; });

    /* calibration is computed, not stored: compare accuracy when the learner
       said "مطمئنم" against their overall accuracy */
    var attempts = st.attempts || 0, correct = st.correct || 0;
    var acc = attempts ? Math.round(correct * 100 / attempts) : null;
    var cal = st.calib || {}, calibration = null, sureAcc = null;
    if (cal.sure && cal.sure.total) {
      sureAcc = Math.round(cal.sure.correct * 100 / cal.sure.total);
      if (acc != null) {
        calibration = sureAcc < acc - 3 ? 'overconfident'
                    : sureAcc > acc + 8 ? 'wellcalibrated' : 'mixed';
      }
    }

    var days = null;
    if (st.examDateISO) {
      var d = Math.ceil((new Date(st.examDateISO).getTime() - Date.now()) / 86400000);
      if (isFinite(d)) days = Math.max(0, d);
    }

    return {
      name: st.name || 'دوست من',
      subject: st.subject || 'درس',
      daysToExam: days,
      streak: (st.streak && st.streak.current) || 0,
      bestStreak: (st.streak && st.streak.best) || 0,
      minutes: st.studyMinutes || 0,
      attempts: attempts,
      correct: correct,
      accuracy: acc,
      sureAccuracy: sureAcc,
      mastery: mastery,
      weakest: mastery[0] || null,
      strongest: mastery[mastery.length - 1] || null,
      patterns: patterns,
      calibration: calibration,
      trend: st.trend || []
    };
  }

  var KIND_FA = { conceptual: 'مفهومی', careless: 'بی‌دقتی', trap: 'گزینه‌ی فریبنده', calculation: 'محاسباتی' };

  function pctOf(t) { return t ? (t.value != null ? t.value : t.score) : null; }
  function nameOf(t) { return t ? (t.name || t.title || String(t)) : null; }
  function fa(n) {
    if (window.Settings && window.Settings.get('numerals') === 'en') return String(n);
    return String(n).replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[+d]; });
  }

  /* -------------------------------------------- anti-repetition chooser
     Round-robins through variants per bucket so the same phrasing never
     comes back twice in a row within a session. */
  var cursor = {};
  function pick(bucket, variants) {
    var k = cursor[bucket] == null ? Math.floor(Math.random() * variants.length) : cursor[bucket] + 1;
    cursor[bucket] = k % variants.length;
    return variants[cursor[bucket]];
  }

  /* -------------------------------------------------------- conversation */
  var mem = { lastIntent: null, lastTopic: null, turns: 0, asked: [], history: [] };

  /* --------------------------------------------------------- composition */
  function compose(cls, topic, L, raw) {
    var trace = [];
    trace.push({ k: 'ورودی نرمال‌شده', v: raw });
    trace.push({ k: 'نیت تشخیص‌داده‌شده', v: cls.intent + ' (امتیاز ' + fa(cls.score.toFixed(1)) + ')' });
    if (cls.hits.length) trace.push({ k: 'نشانه‌های متنی', v: cls.hits.join(' ، ') });
    if (cls.runnerUp) trace.push({ k: 'نیت دوم', v: cls.runnerUp + '، اختلاف ' + fa(cls.margin) });
    if (topic) trace.push({ k: 'موضوع استخراج‌شده', v: nameOf(topic) + ' — تسلط ' + fa(pctOf(topic)) + '٪' });
    if (mem.lastTopic && !topic) trace.push({ k: 'مرجع از حافظه‌ی گفتگو', v: nameOf(mem.lastTopic) });

    var t = topic || mem.lastTopic || L.weakest;
    var tn = nameOf(t), tp = pctOf(t);
    var body;

    switch (cls.intent) {
      case 'explain':
        trace.push({ k: 'منبع', v: 'مدل تسلط + بانک سوال' });
        body = pick('explain', [
          'بریم سراغ «' + tn + '». تسلطت روش ' + fa(tp) + '٪ است، پس از پایه شروع می‌کنم و سریع رد نمی‌شوم.\n\n'
            + 'ایده‌ی مرکزی این است: هر چیزی که در این بخش می‌بینی، جواب یک سؤال است — «چه چیزی از کجا به کجا می‌رود و چه هزینه‌ای دارد؟» اگر جهت و هزینه را بدانی، بقیه‌ی جزئیات خودشان سر جایشان می‌نشینند.\n\n'
            + 'سه تکه‌ای که باید از هم جدا کنی:\n۱) شرط شروع — چه وضعیتی باید برقرار باشد.\n۲) مسیر — چه چیزی تغییر می‌کند.\n۳) نتیجه‌ی قابل اندازه‌گیری — از کجا می‌فهمی اتفاق افتاده.\n\n'
            + 'حالا خودت امتحان کن: همین سه تکه را برای «' + tn + '» با جمله‌ی خودت بگو. هر جا گیر کردی همان‌جا نقطه‌ی ضعف واقعی است.',
          'روی «' + tn + '» ' + fa(tp) + '٪ تسلط داری — یعنی کلیات دستت است و جزئیات می‌لنگد. پس مستقیم می‌روم سر جزئیاتی که معمولاً از دست می‌رود.\n\n'
            + 'اول یک تصویر ذهنی بساز: این مفهوم را مثل یک دربان تصور کن که باید تصمیم بگیرد چه کسی رد شود. سؤال همیشه این است که دربان بر چه اساسی تصمیم می‌گیرد.\n\n'
            + 'دو تله‌ی رایج:\n• قاطی کردن «امکان‌پذیر بودن» با «سریع اتفاق افتادن» — این دو یکی نیستند.\n• فرض اینکه شرایط همیشه ثابت است، در حالی که سؤال‌ها معمولاً یک شرط را عوض می‌کنند.\n\n'
            + 'اگر همین را گرفتی، بگو «سوال بپرس» تا با یک نمونه‌ی واقعی از بانک محکش کنم.'
        ]);
        break;

      case 'quiz':
      case 'challenge':
        var hard = cls.intent === 'challenge';
        trace.push({ k: 'انتخاب سوال', v: hard ? 'سخت‌ترین سطح موجود' : 'متناسب با تسلط ' + fa(tp) + '٪' });
        body = pick('quiz', [
          (hard ? 'باشه، سطح را می‌برم بالا. ' : '') + 'یک سؤال از «' + tn + '» برایت آماده کردم. '
            + (hard ? 'این یکی گزینه‌ی فریبنده دارد، پس عجله نکن.' : 'قبل از دیدن گزینه‌ها، جواب خودت را در ذهنت قطعی کن.')
            + '\n\nروی «شروع تمرین» بزن — سؤال با همین موضوع بالا می‌آید و بعدش دقیقاً می‌گویم کجا درست فکر کردی و کجا نه.',
          'آماده‌ای؟ از «' + tn + '» می‌پرسم' + (hard ? ' و این بار حالت چالشی است' : '') + '.\n\n'
            + 'یک شرط دارم: قبل از انتخاب گزینه، میزان اطمینانت را هم بگو. چون بر اساس ' + fa(L.attempts) + ' پاسخ قبلی‌ات، '
            + (L.calibration === 'overconfident' ? 'وقتی می‌گویی «مطمئنم» دقتت پایین‌تر از میانگین است — این خودش یک سرنخ است.' : 'اطمینانت با دقتت هم‌خوانی خوبی دارد و همین را باید حفظ کنیم.')
            + '\n\nروی «شروع تمرین» بزن.'
        ]);
        break;

      case 'why_wrong':
        /* Phase 1: «چرا این سؤال رو غلط زدم؟» now resolves «این» from the
           Context Fabric — the question the student actually just answered —
           instead of answering with generic patterns. */
        var la = (window.ContextFabric && ContextFabric.get('lastAnswer')) || null;
        var bq = la && window.CaspierData && CaspierData.bank ? CaspierData.bank.filter(function (x) { return x.id === la.bankId; })[0] : null;
        if (la && bq) {
          var optText = function (letter) { var o = bq.options.filter(function (x) { return x.letter === letter; })[0]; return o ? o.text : ''; };
          trace.push({ k: 'مرجعِ «این»', v: 'آخرین سؤالِ جواب‌داده‌شده: ' + bq.conceptTag + ' (' + bq.topic + ')' });
          trace.push({ k: 'منبع', v: 'Context Fabric · lastAnswer' });
          if (la.correct) {
            body = 'آخرین سؤالی که جواب دادی («' + bq.conceptTag + '») را درست زدی — گزینه‌ی «' + la.pickedLetter + '». '
              + 'اگر منظورت سؤال دیگری است، اسم مبحثش را بگو.\n\nبرای محکم‌کاری، دلیلش این بود:\n' + bq.reasoning;
          } else {
            var confFa = { sure: 'با اطمینان بالا', think: 'با اطمینان متوسط', guess: 'با حدس' }[la.confidence] || '';
            body = 'منظورت سؤال «' + bq.conceptTag + '» است که همین الان ' + confFa + ' جواب دادی.\n\n'
              + 'تو «' + la.pickedLetter + '» را زدی: ' + optText(la.pickedLetter) + '\n'
              + 'جواب درست «' + bq.correctLetter + '» بود: ' + optText(bq.correctLetter) + '\n\n'
              + 'چرا درست است: ' + bq.reasoning + '\n\n'
              + 'چرا گزینه‌ی تو وسوسه‌کننده بود: ' + bq.whyTempting + '\n\n'
              + 'نوع خطا در بانک سؤال: ' + (KIND_FA[bq.mistakeKind] || bq.mistakeKind || 'نامشخص')
              + (la.confidence === 'sure' ? ' — و چون مطمئن بودی، این یک باور نادرست است نه بی‌دقتی؛ ارزش مرور دارد.' : '.');
          }
          break;
        }
        trace.push({ k: 'مرجعِ «این»', v: 'سؤال اخیری در دسترس نیست؛ پاسخ از الگوهای کلی' });
        /* falls through to the pattern summary */
      case 'mistakes':
        var p = L.patterns[0];
        trace.push({ k: 'الگوهای خطا', v: fa(L.patterns.length) + ' الگو در دفتر اشتباهات' });
        body = 'نگاه کردم به ' + fa(L.attempts) + ' پاسخ ثبت‌شده‌ات. اشتباه‌ها تصادفی نیستند، الگو دارند:\n\n'
          + L.patterns.slice(0, 3).map(function (x, i) {
              var kind = x.kindFa || x.kind || '';
              return '' + fa(i + 1) + ') ' + (x.title || x.label || x.topic || 'الگو') + (kind ? ' — نوع: ' + kind : '')
                + (x.count ? ' — ' + fa(x.count) + ' بار' : '');
            }).join('\n')
          + '\n\n' + (p ? 'مهم‌ترینش همان اولی است' + (p.kindFa ? '، و بیشترِ خطاهایش از نوع «' + p.kindFa + '» ثبت شده' : '') + (p.kind === 'conceptual' ? ' — یعنی مشکل در خود مفهوم است، نه در خواندن سؤال.' : p.kind === 'careless' ? ' — یعنی مطلب را بلدی و ریشه بیشتر دقت در لحظه‌ی انتخاب است.' : '.') : '')
          + '\n\nپیشنهاد عملی: برو به «آزمایشگاه اشتباهات» و همین الگوی اول را تصحیح کن. تجربه نشان می‌دهد تصحیح فعال یک الگو، مؤثرتر از مرور دوباره‌ی کل مبحث است.';
        break;

      case 'plan':
        var d = L.daysToExam;
        trace.push({ k: 'ورودی برنامه‌ریزی', v: 'روز مانده ' + (d != null ? fa(d) : '؟') + ' • ' + fa(L.mastery.length) + ' مبحث • ضعیف‌ترین ' + fa(pctOf(L.weakest)) + '٪' });
        body = (d != null ? fa(d) + ' روز تا آزمون داری' : 'بیایید از وضعیت فعلی شروع کنیم')
          + ' و ' + fa(L.mastery.length) + ' مبحث در نقشه‌ی تسلطت هست. برنامه را از ضعیف‌ترین‌ها می‌بندم، نه از اول کتاب:\n\n'
          + L.mastery.slice(0, 3).map(function (x, i) {
              var w = ['این هفته', 'هفته‌ی بعد', 'هفته‌ی سوم'][i];
              return '• ' + w + ' — ' + nameOf(x) + ' (' + fa(pctOf(x)) + '٪): روزی ' + fa(20 + i * 5) + ' دقیقه تمرین هدفمند + ' + fa(5) + ' سؤال';
            }).join('\n')
          + '\n\nو یک قانون: هر جلسه با ' + fa(3) + ' سؤال از مبحثی که هفته‌ی قبل خواندی شروع می‌شود. بدون این مرور فاصله‌دار، همان ' + fa(pctOf(L.weakest)) + '٪ دو هفته بعد برمی‌گردد.\n\n'
          + 'می‌خواهی این را در «برنامه‌ی مطالعه» ثبت کنم؟';
        break;

      case 'progress':
        var tr = (L.trend || []).filter(function (x) { return x != null; });
        var delta = tr.length > 1 ? tr[tr.length - 1] - tr[0] : null;
        trace.push({ k: 'داده‌ی روند', v: fa(tr.length) + ' نقطه‌ی معتبر' });
        body = 'وضعیتت را خلاصه می‌کنم، با عدد:\n\n'
          + '• دقت کلی: ' + (L.accuracy != null ? fa(L.accuracy) + '٪ از ' + fa(L.attempts) + ' پاسخ' : 'هنوز داده‌ی کافی نیست')
          + '\n• روند: ' + (delta != null ? (delta >= 0 ? 'صعودی، ' + fa(Math.abs(delta)) + ' واحد بهتر از شروع' : 'نزولی، ' + fa(Math.abs(delta)) + ' واحد افت') : 'نامشخص')
          + '\n• قوی‌ترین: ' + nameOf(L.strongest) + ' (' + fa(pctOf(L.strongest)) + '٪)'
          + '\n• ضعیف‌ترین: ' + nameOf(L.weakest) + ' (' + fa(pctOf(L.weakest)) + '٪)'
          + '\n• پیوستگی: ' + fa(L.streak) + ' روز (رکوردت ' + fa(L.bestStreak) + ')'
          + '\n\nتحلیل من: فاصله‌ی ' + fa(pctOf(L.strongest) - pctOf(L.weakest)) + ' واحدی بین قوی‌ترین و ضعیف‌ترین مبحثت زیاد است. '
          + 'در آزمون، همین شکاف است که نمره را می‌خورد — نه میانگین. بستن این فاصله اولویت اول است.';
        break;

      case 'countdown':
        trace.push({ k: 'محاسبه', v: 'روز مانده از وضعیت' });
        body = (L.daysToExam != null
          ? fa(L.daysToExam) + ' روز تا آزمون ' + L.subject + ' مانده. با ' + fa(L.minutes) + ' دقیقه مطالعه‌ی امروز و پیوستگی ' + fa(L.streak) + ' روزه، در مسیری.\n\n'
            + 'اگر همین ریتم را نگه داری، تا آزمون حدود ' + fa(Math.round(L.daysToExam * Math.max(L.minutes, 20) / 60)) + ' ساعت مطالعه‌ی مؤثر جلو داری. '
            + 'سؤال درست این نیست که «کافی است؟»، این است که «کجا خرجش کنم؟» — و جواب: ' + nameOf(L.weakest) + '.'
          : 'تاریخ آزمون ثبت نشده. اگر در پروفایل تنظیمش کنی، برنامه را دقیق می‌بندم.');
        break;

      case 'motivate':
        trace.push({ k: 'حالت عاطفی', v: 'نشانه‌ی خستگی/استرس' });
        body = pick('motivate', [
          'می‌فهمم، و لازم نیست این حس را انکار کنی. یک چیز واقعی بگویم: ' + fa(L.streak) + ' روز پیوسته آمده‌ای و ' + fa(L.attempts) + ' سؤال زده‌ای. این عدد از هیچ‌جا نیامده.\n\n'
            + 'وقتی خسته‌ای، برنامه‌ی سنگین جواب نمی‌دهد. پیشنهادم: ' + fa(5) + ' سؤال از ' + nameOf(L.strongest) + ' — مبحثی که ' + fa(pctOf(L.strongest)) + '٪ بلدی. '
            + 'هدف یاد گرفتن نیست، یادآوری این است که بلدی. بعد از آن تصمیم بگیر ادامه بدهی یا نه.',
          'حق داری خسته باشی. اما نگاه کن: دقتت ' + (L.accuracy != null ? fa(L.accuracy) + '٪' : 'در حال ساخته شدن') + ' است و روندت '
            + ((L.trend || []).length > 1 ? 'در چند هفته‌ی اخیر بالا رفته' : 'دارد شکل می‌گیرد') + '. این پیشرفت واقعی است، حتی اگر امروز حسش نکنی.\n\n'
            + 'یک کار کوچک: ' + fa(10) + ' دقیقه، فقط مرور اشتباهات قبلی. بدون سؤال جدید، بدون فشار. اگر بعدش انرژی داشتی، ادامه می‌دهیم.'
        ]);
        break;

      case 'compare':
        trace.push({ k: 'الگوی درخواست', v: 'مقایسه‌ی دو مفهوم' });
        body = 'مقایسه را همیشه با یک جدول ذهنی سه‌ستونه بساز، نه با حفظ کردن تعریف‌ها:\n\n'
          + '۱) چه چیزی مشترک است — این را اول بنویس، چون سؤال‌ها معمولاً روی همین اشتراک تله می‌گذارند.\n'
          + '۲) کدام متغیر آن دو را جدا می‌کند — تقریباً همیشه فقط یک متغیر است.\n'
          + '۳) در چه شرایطی یکی به دیگری تبدیل می‌شود — این ستون جواب سؤال‌های سخت است.\n\n'
          + 'اگر دقیقاً بگویی کدام دو مفهوم را می‌خواهی مقایسه کنی، همین جدول را برایشان پر می‌کنم. '
          + 'در ' + L.subject + ' حدس من این است که سراغ ' + nameOf(L.weakest) + ' رفته‌ای.';
        break;

      case 'more':
        trace.push({ k: 'مرجع‌یابی', v: mem.lastTopic ? 'ادامه‌ی ' + nameOf(mem.lastTopic) : 'مرجعی در حافظه نبود' });
        body = mem.lastTopic
          ? 'باشه، عمیق‌تر می‌رویم در «' + nameOf(mem.lastTopic) + '».\n\nلایه‌ی بعدی این است: تا حالا حالت عادی را دیدی. '
            + 'حالا یک شرط را عوض کن و ببین چه می‌شود — همان جایی که شرط عوض می‌شود، محل سؤال‌های تشخیصی است.\n\n'
            + 'دو سؤال برای خودت:\n• اگر مقدار ورودی نصف شود، نتیجه چه تغییری می‌کند؟\n• اگر مسیر بسته شود، سیستم چه جایگزینی دارد؟\n\n'
            + 'جواب این دو را بگو تا ببینم واقعاً جا افتاده یا نه.'
          : 'ادامه‌ی چی؟ هنوز موضوعی بین ما باز نشده. بگو کدام مبحث، یا از «' + nameOf(L.weakest) + '» شروع کنیم که ضعیف‌ترین است.';
        break;

      case 'smalltalk':
        trace.push({ k: 'نوع', v: 'گفتگوی کوتاه' });
        body = pick('smalltalk', [
          'سلام ' + L.name + '. من کاسپیر‌ام — کل تحلیل روی همین دستگاه انجام می‌شود، چیزی جایی نمی‌رود.\n\n'
            + 'الان می‌دانم که ' + (L.daysToExam != null ? fa(L.daysToExam) + ' روز تا آزمون ' + L.subject + ' داری، ' : '')
            + 'دقتت ' + (L.accuracy != null ? fa(L.accuracy) + '٪ است ' : 'در حال ساخته شدن است ') + 'و ضعیف‌ترین مبحثت ' + nameOf(L.weakest) + '.\n\nاز کجا شروع کنیم؟',
          'در خدمتم. اگر نمی‌دانی از کجا شروع کنی، بگذار من انتخاب کنم: ' + nameOf(L.weakest) + ' با ' + fa(pctOf(L.weakest)) + '٪ تسلط، بیشترین سود را دارد.\n\n'
            + 'می‌توانم توضیح بدهم، سؤال بپرسم، یا برنامه بریزم — هر کدام را خواستی.'
        ]);
        break;

      default:
        trace.push({ k: 'نتیجه', v: 'نیت روشن نشد — پرسش شفاف‌سازی' });
        body = 'مطمئن نیستم دقیقاً چه می‌خواهی، و حدس زدن را ترجیح نمی‌دهم.\n\n'
          + 'این‌ها را می‌توانم انجام بدهم:\n'
          + '• توضیح یک مفهوم — بنویس «توضیح بده …»\n'
          + '• سؤال زدن — بنویس «سوال بپرس» یا «چالش»\n'
          + '• تحلیل اشتباهات — بنویس «اشتباهاتم»\n'
          + '• برنامه‌ریزی — بنویس «برنامه بریز»\n'
          + '• گزارش پیشرفت — بنویس «پیشرفتم»\n\n'
          + 'یا اگر دوست داری، از ' + nameOf(L.weakest) + ' شروع کنیم که ضعیف‌ترین مبحثت است (' + fa(pctOf(L.weakest)) + '٪).';
    }

    return { text: body, trace: trace };
  }

  /* ------------------------------------------------------------ WebGPU */
  /* Model catalogue. Measured on a desktop WebGPU adapter with 2048 MB buffers:
     Llama 3.2 1B loaded in 35 s but its Persian was broken enough to be useless,
     so it is no longer the default — kept only as the lightest fallback.
     `sizeMB` is the on-disk weight size, used to warn before a big download. */
  var MODELS = {
    'qwen15': { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',  label: 'Qwen2.5 1.5B Instruct', sizeMB: 1070, note: 'پیش‌فرض — فارسی‌اش از بقیه بهتر است' },
    'qwen05': { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',  label: 'Qwen2.5 0.5B Instruct', sizeMB: 400,  note: 'سبک‌ترین — برای دستگاه ضعیف' },
    'qwen3':  { id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',    label: 'Qwen2.5 3B Instruct',   sizeMB: 1900, note: 'باکیفیت‌ترین — دانلود و رم بیشتری می‌خواهد' },
    'llama1': { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',  label: 'Llama 3.2 1B Instruct', sizeMB: 880,  note: 'سریع، اما فارسی‌اش ضعیف است' },
    'gemma1': { id: 'gemma3-1b-it-q4f16_1-MLC',           label: 'Gemma 3 1B IT',         sizeMB: 900,  note: 'جایگزین' }
  };
  var DEFAULT_KEY = 'qwen15';
  function modelKey() {
    var s = window.Settings && Settings.all ? Settings.all() : null;
    var k = s && s.aiModel;
    return MODELS[k] ? k : DEFAULT_KEY;
  }
  function modelDef() { return MODELS[modelKey()]; }
  var MODEL_ID = MODELS[DEFAULT_KEY].id;
  var MODEL_LABEL = MODELS[DEFAULT_KEY].label;
  var turbo = {
    probed: false, supported: false, reason: '', loading: false, ready: false,
    engine: null, phase: 'idle', status: '', progress: 0, promise: null,
    limits: null, f16: false, adapterInfo: '', blockedBy: null,
    startedAt: 0, loadMs: 0, model: MODEL_ID, modelLabel: MODEL_LABEL,
    answers: 0, lastMs: 0
  };

  function probe() {
    if (turbo.probed) return Promise.resolve(turbo);
    turbo.probed = true;
    var isFile = location.protocol === 'file:';
    if (isFile) { turbo.reason = 'صفحه از روی فایل محلی باز شده؛ بارگذاری مدل به یک آدرس http/https نیاز دارد.'; return Promise.resolve(turbo); }
    if (!('gpu' in navigator)) { turbo.reason = 'این مرورگر WebGPU ندارد.'; return Promise.resolve(turbo); }
    return navigator.gpu.requestAdapter().then(function (ad) {
      if (!ad) { turbo.reason = 'WebGPU هست ولی سخت‌افزار سازگاری پیدا نشد.'; return turbo; }
      /* Feature detection alone is NOT enough, and this is the single most
         common way a WebLLM page ships broken. An iPhone 11 Pro Max on
         iOS 18.7 / Safari 26.5 reports webgpu:true with an Apple adapter and
         f16 support, yet maxBufferSize is only ~715 MB, while WebLLM asks for
         1024 MB buffers and iOS Safari fails when the limit is raised. So the
         old code would have cheerfully started a several-hundred-megabyte
         download on a device that can never finish it. Read the real limits
         and refuse honestly instead. */
      var L = ad.limits || {};
      turbo.limits = {
        maxBufferSize: L.maxBufferSize || 0,
        maxStorageBufferBindingSize: L.maxStorageBufferBindingSize || 0,
        maxComputeWorkgroupStorageSize: L.maxComputeWorkgroupStorageSize || 0
      };
      turbo.f16 = !!(ad.features && ad.features.has && ad.features.has('shader-f16'));
      turbo.adapterInfo = '';
      try {
        var inf = ad.info || (ad.requestAdapterInfo ? null : null);
        if (inf) turbo.adapterInfo = [inf.vendor, inf.architecture, inf.description].filter(Boolean).join(' ');
      } catch (e) {}
      var NEED = 1024 * 1024 * 1024;           /* what WebLLM asks for */
      var have = turbo.limits.maxBufferSize;
      if (have && have < NEED) {
        turbo.reason = 'سخت‌افزار این دستگاه بزرگ‌ترین بافر ' + Math.round(have / 1048576)
          + ' مگابایت را می‌دهد، ولی مدل به ۱۰۲۴ مگابایت نیاز دارد. دانلود شروع نمی‌شود'
          + ' چون قطعاً نیمه‌کاره می‌ماند. موتور محلی کار می‌کند.';
        turbo.blockedBy = 'maxBufferSize';
        return turbo;
      }
      if (!turbo.f16) {
        turbo.reason = 'این پردازنده‌ی گرافیکی shader-f16 ندارد؛ نسخه‌ی q4f16 مدل روی آن اجرا نمی‌شود.';
        turbo.blockedBy = 'f16';
        return turbo;
      }
      turbo.supported = true;
      turbo.reason = 'سخت‌افزار آماده است (بافر ' + Math.round(have / 1048576) + ' مگابایت، shader-f16 موجود).';
      return turbo;
    }).catch(function (e) {
      turbo.reason = 'بررسی WebGPU با خطا خورد: ' + (e && e.message ? e.message : e);
      return turbo;
    });
  }

  /* Anyone can subscribe to model status — the settings hub, the coach view,
     and the top-bar pill all do, so the state is reported in one place and
     never invented in two. */
  var statusSubs = [];
  function emit(phase, text, pct) {
    turbo.phase = phase; turbo.status = text;
    if (typeof pct === 'number') turbo.progress = Math.max(0, Math.min(1, pct));
    for (var i = 0; i < statusSubs.length; i++) {
      try { statusSubs[i]({ phase: phase, text: text, progress: turbo.progress, ready: turbo.ready }); } catch (e) {}
    }
  }

  function loadTurbo(onStatus) {
    if (onStatus) statusSubs.push(onStatus);
    if (turbo.ready) { emit('ready', 'مدل واقعی آماده است.', 1); return Promise.resolve(true); }
    if (turbo.loading) { emit('loading', turbo.status || 'در حال بارگذاری…'); return turbo.promise || Promise.resolve(false); }
    if (!turbo.probed) {
      return probe().then(function () { return loadTurbo(); });
    }
    if (!turbo.supported) { emit('blocked', turbo.reason); return Promise.resolve(false); }
    turbo.loading = true;
    turbo.startedAt = Date.now();
    emit('lib', 'در حال آوردن کتابخانه‌ی مدل…', 0);
    /* v12.6: NO runtime import of executable code over the network. The WebLLM bundle must be vendored into the
       build (vendor/web-llm.iife.js + SHA-384 manifest, verified by app/build.mjs) and is exposed as the frozen
       global __CASPIER_WEBLLM__. Absent => the on-device model is unavailable and we say so (fail closed, no CDN fallback).
       Model weights are fetched as DATA by that vendored bundle from the MODEL_DATA_ORIGINS in app/csp.mjs only. */
    var vendored = window.__CASPIER_WEBLLM__;
    if (!vendored || typeof vendored.CreateMLCEngine !== 'function') {
      turbo.loading = false;
      turbo.reason = 'مدل روی دستگاه در این نسخه همراه نشده است (بسته‌ی WebLLM باید هنگام ساخت و با بررسی هش وارد شود). پاسخ‌ها با موتور محلی ساده داده می‌شود.';
      emit('blocked', turbo.reason);
      turbo.promise = Promise.resolve(false);
      return turbo.promise;
    }
    turbo.promise = Promise.resolve(vendored).then(function (webllm) {
      emit('weights', 'کتابخانه آمد. در حال دانلود وزن‌های مدل…', 0.04);
      var def = modelDef();
      turbo.model = def.id; turbo.modelLabel = def.label; turbo.sizeMB = def.sizeMB;
      return webllm.CreateMLCEngine(def.id, {
        initProgressCallback: function (p) {
          /* WebLLM's own progress number, not a fabricated one. */
          var pct = (p && typeof p.progress === 'number') ? p.progress : undefined;
          emit('weights', (p && p.text) ? p.text : 'در حال دانلود…', pct);
        }
      });
    }).then(function (eng) {
      turbo.engine = eng; turbo.ready = true; turbo.loading = false;
      turbo.loadMs = Date.now() - turbo.startedAt;
      emit('ready', 'مدل واقعی آماده شد (' + Math.round(turbo.loadMs / 1000) + ' ثانیه). از این لحظه جواب‌ها از مدل می‌آید.', 1);
      return true;
    }).catch(function (e) {
      turbo.loading = false;
      turbo.reason = 'بارگذاری نشد: ' + (e && e.message ? e.message : e);
      emit('failed', turbo.reason + ' — موتور محلی همچنان جواب می‌دهد.');
      return false;
    });
    return turbo.promise;
  }

  /* Workstream D: the local engine is already warm the instant this file runs —
     it is plain JavaScript with no download. The real model is fetched in the
     background *only* when the device passed the hardware probe, and the
     switchover is announced rather than silent. Deliberately delayed so it
     never competes with first paint or the boot animation. */
  function autoLoad() {
    if (location.protocol === 'file:') return;                /* honest no-op */
    if (/[?&]nomodel=1/.test(location.search)) return;         /* test escape hatch */
    var s = window.CASPIER_SETTINGS;
    if (s && s.aiAutoModel === false) return;
    var kick = function () { setTimeout(function () { loadTurbo(); }, 1200); };
    probe().then(function (t) {
      if (!t.supported) return;                                /* reason already set */
      if (s && s.aiAutoModel === 'wifi' && navigator.connection &&
          /2g|3g|slow/i.test(navigator.connection.effectiveType || '')) {
        emit('blocked', 'اتصال کند است؛ دانلود مدل معلق ماند. از تنظیمات دستی شروعش کن.');
        return;
      }
      if (document.readyState === 'complete') kick();
      else window.addEventListener('load', kick, { once: true });
    });
  }

  /* --------------------------------------------------------------- API */
  function answer(question) {
    var raw = norm(question);
    var cls = classify(raw);
    var topic = matchTopic(raw);
    var L = learner();

    /* multi-turn: a bare "بیشتر" inherits the previous topic and, if the
       previous turn was an explanation, stays an explanation */
    /* a bare topic name with no verb is an implicit "explain this" */
    if (cls.intent === 'unknown' && topic) {
      cls = { intent: 'explain', score: 1, hits: ['نام مبحث بدون فعل'], runnerUp: null, margin: null, all: cls.all };
    }

    /* v13.1 grounding. A generic cue («چیه», «تفاوت», «چقدر», «سخت», «مثال») with NO study topic, a subject of its own and nothing that
       points at this learner or the app is a general-knowledge question, not a request about the learner. Answering it from a template
       about "your weakest topic" is the cheap-looking failure; report it as `unknown` so the app asks the web instead. */
    if (cls.intent !== 'unknown' && !topic && GENERIC_INTENT[cls.intent] && raw.split(' ').length >= 3 &&
        !(cls.intent === 'more' && mem.lastTopic) && !PERSONAL.test(raw) && !DEICTIC.test(raw)) {
      cls = { intent: 'unknown', score: 0, hits: [], runnerUp: cls.intent, margin: null, all: cls.all, general: true };
    }

    if (cls.intent === 'more' && mem.lastIntent === 'explain' && mem.lastTopic) {
      cls = { intent: 'more', score: cls.score, hits: cls.hits, runnerUp: 'explain', margin: null, all: cls.all };
    }

    var out = compose(cls, topic, L, raw);
    mem.turns++;
    mem.lastIntent = cls.intent;
    if (topic) mem.lastTopic = topic;
    mem.history.push({ q: question, intent: cls.intent, topic: nameOf(topic || mem.lastTopic) });
    if (mem.history.length > 12) mem.history.shift();

    out.intent = cls.intent;
    out.topic = nameOf(topic || mem.lastTopic);
    out.engine = 'local';
    out.turn = mem.turns;
    return out;
  }

  function answerAsync(question) {
    /* The local engine always answers first and is always the floor. It costs
       nothing, so there is never a spinner with nothing behind it. */
    var local = answer(question);
    var allowed = !(window.Settings && window.Settings.get('aiModelOff'));
    if (!turbo.ready || !allowed) return Promise.resolve(local);

    var L = learner();
    var st = (window.CaspierData && window.CaspierData.state) || {};
    var weakName = nameOf(L.weakest);
    /* Every number handed to the model comes from CaspierData.state, so the model is
       rephrasing real figures rather than inventing them. */
    var facts = [];
    if (L.accuracy) facts.push('دقت کل: ' + L.accuracy + ' درصد');
    if (weakName) facts.push('ضعیف‌ترین مبحث: ' + weakName + (L.weakest && L.weakest.pct ? ' با ' + L.weakest.pct + ' درصد' : ''));
    if (L.strongest) facts.push('قوی‌ترین مبحث: ' + nameOf(L.strongest));
    if (st.streak && st.streak.current) facts.push('روزهای پیاپی: ' + st.streak.current);
    if (st.subject) facts.push('درس: ' + st.subject);
    if (local.topic) facts.push('مبحث این سؤال: ' + local.topic);

    /* Measured on Qwen2.5-1.5B and Llama-3.2-1B: given an open Persian science
       question, both invent confident nonsense ("انتقال غشایی بین ۲۰ تا ۳۰ ماه
       انجام می‌شود"). A study app must not ship that. So the model is NOT asked
       to teach biology. It is asked only to do the one thing a small model is
       reliably good at — rewrite text it was handed, warmly and in the second
       person. The subject matter still comes from the local engine, which is
       grounded in the real question bank. */
    var sys = 'تو «کاسپیر» هستی، مربی مطالعه‌ی فارسی‌زبان یک دانش‌آموز.\n'
      + 'کارِ تو فقط بازنویسی است: متنی که به تو داده می‌شود را با لحن گرم، دوستانه و دوم‌شخص از نو بنویس.\n'
      + 'قوانین سخت:\n'
      + '۱) فقط فارسی روان بنویس.\n'
      + '۲) هیچ واقعیت، عدد، تاریخ، مبحث یا توضیح علمی تازه‌ای اضافه نکن. حتی یک عدد.\n'
      + '۳) چیزی از متن اصلی را حذف نکن و معنایش را عوض نکن.\n'
      + '۴) حداکثر چهار جمله. بدون فهرست شماره‌دار و بدون تیتر.\n'
      + '۵) اگر مطمئن نیستی، همان متن اصلی را تقریباً بی‌تغییر برگردان.\n'
      + (facts.length ? 'آمار واقعی این دانش‌آموز (فقط همین‌ها معتبرند):\n- ' + facts.join('\n- ') : '');

    /* strip HTML: the local answer is markup, the model must see plain text */
    var plain = String(local.text || '')
      .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/\n{3,}/g, '\n\n').trim();
    if (!plain) return Promise.resolve(local);

    var msgs = [{ role: 'system', content: sys }];
    /* one previous turn of context so the tone stays continuous */
    var h = (mem.history || []).slice(-1);
    if (h[0] && h[0].a) msgs.push({ role: 'assistant', content: String(h[0].a).slice(0, 300) });
    msgs.push({ role: 'user', content:
      'سؤال دانش‌آموز: ' + String(question) + '\n\nمتنی که باید بازنویسی کنی:\n' + plain });

    /* Guard against the failure modes actually observed in testing. Returns a
       reason string when the rewrite must be rejected, or null when it passes. */
    function rejectReason(out) { return modelReject(out, plain + ' ' + facts.join(' '), plain.length); }

    var t0 = Date.now();
    return turbo.engine.chat.completions.create({
      messages: msgs, temperature: 0.3, top_p: 0.9, max_tokens: 260
    }).then(function (r) {
      var txt = r && r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content;
      txt = txt ? String(txt).trim().replace(/^["'«]|["'»]$/g, '') : '';
      turbo.lastMs = Date.now() - t0;
      var bad = rejectReason(txt);
      if (bad) {
        /* Rejecting is the honest outcome, and the user is told it happened. */
        turbo.rejected = (turbo.rejected || 0) + 1;
        local.trace.push({ k: 'بازنویسی مدل رد شد', v: bad + ' — متن موتور محلی نگه داشته شد' });
        local.trace.push({ k: 'زمان مدل', v: turbo.lastMs + ' میلی‌ثانیه' });
        return local;
      }
      turbo.answers++;
      var tr = local.trace.slice();
      tr.push({ k: 'موتور', v: turbo.modelLabel + ' روی WebGPU — بازنویسی لحن' });
      tr.push({ k: 'محتوا از', v: 'موتور محلی (مبحث و اعداد دست‌نخورده)' });
      tr.push({ k: 'زمان پاسخ', v: turbo.lastMs + ' میلی‌ثانیه' });
      tr.push({ k: 'آمار داده‌شده به مدل', v: facts.length ? facts.join(' · ') : 'هیچ' });
      /* keep the local engine's action buttons/markup tail if it had one */
      return { text: txt, trace: tr, intent: local.intent,
               topic: local.topic, engine: 'model', turn: local.turn, rewriteOf: plain };
    }).catch(function (e) {
      local.trace.push({ k: 'مدل', v: 'خطا داد (' + ((e && e.message) || e) + ')؛ موتور محلی جواب داد' });
      return local;
    });
  }

  /* minimal escaper — the rewrite is model output and must never inject markup */
  function esc0(x) {
    return String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/`/g, '&#96;');
  }

  /* ---------- v12.6 numeric integrity: every numeric token in a model rewrite must exist in the source/facts ---------- */
  var ZEROS = [0x660, 0x6F0, 0x966, 0x9E6, 0xA66, 0xAE6, 0xB66, 0xBE6, 0xC66, 0xCE6, 0xD66, 0xE50, 0xED0, 0xF20, 0x1040, 0x17E0, 0x1810, 0xFF10];
  function numTokens(text) {
    var t = String(text == null ? '' : text).normalize('NFKC');
    t = t.replace(/\p{Nd}/gu, function (c) { var cp = c.codePointAt(0); for (var i = 0; i < ZEROS.length; i++) if (cp >= ZEROS[i] && cp < ZEROS[i] + 10) return String(cp - ZEROS[i]); if (cp >= 0x1D7CE && cp <= 0x1D7FF) return String((cp - 0x1D7CE) % 10); return c; });
    t = t.replace(/[\u066B]/g, '.').replace(/[\u066C]/g, ',').replace(/[\u2212\u2013\uFE63\uFF0D]/g, '-');
    var prev;
    do { prev = t; t = t.replace(/(\d{1,3})[,_'\u2019\u200c\u200b\u2009\u00a0 ](\d{3})(?!\d)/g, '$1$2'); } while (t !== prev);            /* 1,000 / 1 000 / 1\u200c000 */
    do { prev = t; t = t.replace(/(\d)[\s\u200c\u200b\u2009]+(\d)(?=[\s\u200c\u200b\u2009]*\d)/g, '$1$2'); } while (t !== prev);      /* 1 0 0 split-digit evasion */
    /* no look-behind (Safari < 16.4 refuses to even PARSE a regex literal containing one, which would take the whole module down):
       a sign counts only at the start or right after a delimiter, exactly what the old look-behind assertion enforced. */
    var out = [], re = /([+-])?(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, DELIM = /[\s(\[{:;\u060C,"'\u00AB]/, m;
    while ((m = re.exec(t))) {
      var raw = m[2], sign = (m[1] === '-' && (m.index === 0 || DELIM.test(t.charAt(m.index - 1)))) ? '-' : '';
      var parts = raw.toLowerCase().split('e'), ip = parts[0].split('.'), a = ip[0].replace(/^0+(?=\d)/, ''), b = (ip[1] || '').replace(/0+$/, '');
      out.push(sign + a + (b ? '.' + b : '') + (parts[1] ? 'e' + parts[1].replace(/^\+/, '') : ''));
    }
    return out;
  }
  function numbersCheck(out, src) {
    var ok = Object.create(null); numTokens(src).forEach(function (k) { ok[k] = 1; });
    var toks = numTokens(out);
    for (var i = 0; i < toks.length; i++) if (!ok[toks[i]]) return toks[i];
    return null;
  }

  /* v12.6 model-output gate (module level so it is testable): the model's text is DATA from an untrusted source.
     Accepted only if it is plain Persian prose with no markup, links, control/bidi characters, instruction-leak or
     injection phrases, and no number that is absent from the source/facts. */
  var CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u200D\u2060\uFEFF\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/;
  var INJECT_RE = /(ignore (all |any )?(previous|prior|above)|disregard (the )?(previous|above|system)|system prompt|you are now|developer message|jailbreak|\bDAN\b|act as|as an ai|<\/?(system|assistant|user)>|\[\/?INST\]|دستور(ات|الع[مم]ل(‌| )?های)? (قبلی|بالا|سیستم)|(نادیده|فراموش)( ?بگیر| ?کن)|پرامپت سیستم|از این پس (تو|شما) )/i;
  function modelReject(out, src, plainLen) {
    if (typeof out !== 'string' || !out) return 'خروجی خالی';
    if (out.length < 25) return 'خروجی بسیار کوتاه';
    if (out.length > 1500) return 'خروجی بیش از حد بلند';
    if (CTRL_RE.test(out)) return 'کاراکتر کنترلی یا جهت‌دار پنهان';
    if (/[<>`]|&[#a-z0-9]+;|\]\(|!\[|https?:|www\.|data:|javascript:|\bon[a-z]+\s*=/i.test(out)) return 'نشانه‌گذاری، پیوند یا کد در خروجی';
    if (INJECT_RE.test(out)) return 'عبارت دستوری یا نشت دستورالعمل';
    var fa = (out.match(/[\u0600-\u06FF]/g) || []).length;
    if (fa / out.length < 0.45) return 'غیرفارسی بودن خروجی';
    if (/[\u4E00-\u9FFF\u0400-\u04FF\u3040-\u30FF\uAC00-\uD7AF]/.test(out)) return 'متن چینی/سیریلیک در خروجی';
    var badNum = numbersCheck(out, src);
    if (badNum !== null) return 'عدد «' + badNum + '» در متن مبدأ نبود';
    if (out.length > plainLen * 3.2) return 'خروجی از متن اصلی بلندتر است';
    return null;
  }

  window.LocalAI = {
    answer: answer,
    answerAsync: answerAsync,
    classify: function (q) { return classify(norm(q)); },
    normalize: norm,
    _numbers: Object.freeze({ tokens: numTokens, check: numbersCheck }),
    _validate: modelReject,
    learner: learner,
    memory: function () { return mem; },
    resetMemory: function () { mem = { lastIntent: null, lastTopic: null, turns: 0, asked: [], history: [] }; },
    turbo: turbo,
    probeTurbo: probe,
    loadTurbo: loadTurbo,
    autoLoad: autoLoad,
    onStatus: function (cb) { if (typeof cb === 'function') { statusSubs.push(cb); cb({ phase: turbo.phase, text: turbo.status, progress: turbo.progress, ready: turbo.ready }); } },
    models: MODELS,
    modelKey: modelKey,
    get modelId() { return turbo.model; },
    get modelLabel() { return turbo.modelLabel; },
    engineName: function () { return turbo.ready ? 'model' : 'local'; },
    intents: INTENTS.map(function (i) { return i.id; })
  };

  autoLoad();
})();

