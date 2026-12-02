
/* ============================================================================
   کاسپیر — LEARNING ENGINE  (phase 2)
   Deterministic, explainable selection and diagnosis. No model is involved:
   choosing the next question and classifying a mistake are scoring problems
   with known inputs, so plain code is faster, cheaper and cannot hallucinate.

   selectNext()  WHAT to ask, HOW hard, WHY — every score term is returned.
   diagnose()    what kind of mistake this was and WHAT TO DO NEXT.
   schedule()    spaced-review interval per concept (Leitner-style boxes).
   ========================================================================== */
(function (root) {
  'use strict';
  var DIFF = { easy: 1, medium: 2, hard: 3 };
  var BOX_MS = [10 * 60e3, 24 * 3600e3, 3 * 24 * 3600e3, 7 * 24 * 3600e3, 14 * 24 * 3600e3, 30 * 24 * 3600e3];

  /* target difficulty from mastery + recent form on that topic */
  function targetDifficulty(mastery, recent) {
    var t = mastery == null ? 2 : mastery < 60 ? 1.4 : mastery < 80 ? 2 : 2.6;
    if (recent && recent.n >= 2) t += (recent.ok / recent.n - 0.6) * 1.5;   // hot streak -> harder, cold -> easier
    return Math.max(1, Math.min(3, t));
  }

  /* history: concept -> { seen, attempts, correct, box, lastAt, dueAt, recent:[bool] } */
  function selectNext(ctx) {
    var bank = ctx.bank, S = ctx.state, now = ctx.now || Date.now();
    var hist = S.history || {}, served = ctx.served || [], topic = ctx.topic || null;
    var avoid = ctx.avoidIds || [];
    var cands = bank.filter(function (q) { return avoid.indexOf(q.id) < 0; });
    if (topic) { var on = cands.filter(function (q) { return q.topic === topic; }); if (on.length) cands = on; }
    if (ctx.concept) { var oc = cands.filter(function (q) { return q.conceptTag === ctx.concept; }); if (oc.length) cands = oc; }
    if (!cands.length) cands = bank.slice();

    var scored = cands.map(function (q) {
      var m = S.mastery[q.topic];
      var h = hist[q.conceptTag] || null;
      var miss = (S.misses[q.conceptTag] && !S.misses[q.conceptTag].resolved) ? S.misses[q.conceptTag].miss : 0;
      var recentTopic = topicRecent(hist, bank, q.topic);
      var tgt = targetDifficulty(m, recentTopic);
      var terms = {
        weakness: (100 - (typeof m === 'number' ? m : 50)) / 100 * 3,          // 0..3
        openMistakes: Math.min(miss, 6) / 6 * 2,                               // 0..2
        reviewDue: h && h.dueAt && h.dueAt <= now ? 2.5 + Math.min(3, (now - h.dueAt) / 864e5) : 0,  // due; grows with overdue days (cap +3)
        novelty: h ? 0 : 0.6,                                                  // never seen this concept
        difficultyFit: 1.2 - Math.abs((DIFF[q.difficulty] || 2) - tgt) * 0.8,  // closeness to target
        recentlyServed: served.indexOf(q.id) >= 0 ? -4 : 0                     // do not repeat in session
      };
      var score = 0; for (var k in terms) score += terms[k];
      return { q: q, score: score, terms: terms, target: tgt };
    });
    scored.sort(function (a, b) { return b.score - a.score || (a.q.id < b.q.id ? -1 : 1); });
    var best = scored[0];
    return { question: best.q, score: best.score, terms: best.terms, targetDifficulty: best.target, reasons: reasonsFa(best), ranked: scored.length };
  }

  function topicRecent(hist, bank, topic) {
    var ok = 0, n = 0;
    for (var c in hist) {
      if (hist[c].topic !== topic) continue;
      (hist[c].recent || []).forEach(function (r) { n++; if (r) ok++; });
    }
    return { ok: ok, n: n };
  }

  function reasonsFa(s) {
    var r = [], t = s.terms;
    if (t.reviewDue) r.push('زمان مرور فاصله‌دار این مفهوم رسیده');
    if (t.openMistakes >= 0.6) r.push('روی همین مفهوم اشتباه حل‌نشده داری');
    if (t.weakness >= 1.2) r.push('تسلط این مبحث پایین است');
    if (t.novelty) r.push('این مفهوم را هنوز ندیده‌ای');
    if (t.difficultyFit >= 0.8) r.push('سختی سؤال با سطح فعلی‌ات جور است');
    if (!r.length) r.push('بهترین گزینه‌ی باقی‌مانده در بانک');
    return r;
  }

  /* -------------------------------------------------------- diagnosis
     Evidence: correctness, self-reported confidence, the bank's authored
     mistake kind for that distractor set, and this concept's history. */
  function diagnose(input) {
    var q = input.question, correct = input.correct, conf = input.confidence || 'think';
    var h = input.history || null, missCount = input.missCount || 0;
    var priorAcc = h && h.attempts ? h.correct / h.attempts : null;
    var ev = [], cat;

    if (correct) {
      cat = conf === 'guess' ? 'lucky_or_fragile' : 'solid';
      ev.push(conf === 'guess' ? 'درست ولی با حدس' : 'درست با اطمینان ' + (conf === 'sure' ? 'بالا' : 'متوسط'));
    } else if (q.mistakeKind === 'careless' && priorAcc !== null && priorAcc >= 0.7) {
      cat = 'careless'; ev.push('سابقه‌ی خوب روی همین مفهوم (' + Math.round(priorAcc * 100) + '٪)'); ev.push('بانک سؤال این خطا را بی‌دقتی دسته‌بندی کرده');
    } else if (conf === 'sure') {
      cat = 'misconception'; ev.push('اشتباه با اطمینان بالا = باور نادرست');
    } else if (conf === 'guess') {
      cat = 'knowledge_gap'; ev.push('حدس زدی و غلط شد = هنوز مطلب را نداری');
    } else {
      cat = q.mistakeKind === 'careless' ? 'careless' : 'partial_understanding';
      ev.push('اطمینان متوسط؛ نوع خطای بانک: ' + (q.mistakeKind || 'نامشخص'));
    }
    if (!correct && missCount >= 2) ev.push('این مفهوم ' + missCount + ' بار غلط شده — الگوی تکراری');

    var next;
    if (correct && cat === 'solid') next = { kind: 'advance', concept: q.conceptTag, topic: q.topic };
    else if (correct) next = { kind: 'reassess', concept: q.conceptTag, topic: q.topic };
    else if (cat === 'careless') next = { kind: 'reassess', concept: q.conceptTag, topic: q.topic };
    else next = { kind: 'micro_practice', concept: q.conceptTag, topic: q.topic, count: missCount >= 2 ? 3 : 2 };

    return { category: cat, recurring: !correct && missCount >= 2, evidence: ev, next: next, labelFa: LABEL[cat], nextFa: nextFa(next) };
  }
  var LABEL = {
    solid: 'تسلط پایدار', lucky_or_fragile: 'درست ولی شکننده', careless: 'بی‌دقتی',
    misconception: 'بدفهمی مفهومی', knowledge_gap: 'شکاف دانشی', partial_understanding: 'فهم نیمه‌کاره'
  };
  function nextFa(n) {
    if (n.kind === 'advance') return 'برو سراغ مفهوم بعدی؛ این یکی برای مرور فاصله‌دار زمان‌بندی شد.';
    if (n.kind === 'reassess') return 'یک سؤال دیگر از «' + n.concept + '» تا مطمئن شویم تصادفی نبود.';
    return n.count + ' سؤال کوتاه هدفمند روی «' + n.concept + '»، بعد دوباره سنجش.';
  }

  /* -------------------------------------------------------- scheduling */
  function schedule(h, correct, conf, now) {
    now = now == null ? Date.now() : now;
    h = h || { attempts: 0, correct: 0, box: 0, recent: [] };
    h.attempts++; if (correct) h.correct++;
    if (correct && conf !== 'guess') h.box = Math.min(BOX_MS.length - 1, (h.box || 0) + 1);
    else if (!correct) h.box = 0;
    h.lastAt = now; h.dueAt = now + BOX_MS[h.box || 0];
    h.recent = (h.recent || []).concat([!!correct]).slice(-5);
    return h;
  }

  /* -------------------------------------------------------- study plan
     Replaces a hard-coded screen (fake ✓ marks, «۱۲ روز» while the account
     said 63, a topic «سینتیک آنزیم» that is not in the bank). Every line
     here is derived from state; a ✓ only appears if activity was logged. */
  var DAY_FA = ['یک‌شنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه', 'شنبه'];
  function dayKey(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function buildPlan(S, now, sessionLen) {
    now = now == null ? Date.now() : now; sessionLen = sessionLen || 3;
    var today = new Date(now), act = S.activity || {}, doneToday = act[dayKey(today)] || 0;
    var topics = Object.keys(S.mastery).sort(function (a, b) { return S.mastery[a] - S.mastery[b]; });
    var hist = S.history || {}, due = [];
    for (var c in hist) if (hist[c].dueAt && hist[c].dueAt <= now) due.push({ concept: c, topic: hist[c].topic });
    var open = Object.keys(S.misses || {}).filter(function (k) { return !S.misses[k].resolved; })
      .sort(function (a, b) { return S.misses[b].miss - S.misses[a].miss; });

    var todayItems = [{ kind: 'session', topic: topics[0], title: 'جلسه‌ی تطبیقی «' + topics[0] + '»',
      meta: sessionLen + ' سؤال · ضعیف‌ترین مبحث (' + S.mastery[topics[0]] + '٪)', done: doneToday >= sessionLen }];
    if (due.length) todayItems.push({ kind: 'review', topic: due[0].topic, title: 'مرور فاصله‌دار: ' + due.length + ' مفهوم سررسید', meta: due.slice(0, 3).map(function (d) { return d.concept; }).join('، '), done: false });
    if (open.length) todayItems.push({ kind: 'mistake', topic: S.misses[open[0]].topic, concept: open[0], title: 'تصحیح الگوی «' + open[0] + '»', meta: S.misses[open[0]].miss + ' اشتباه حل‌نشده', done: false });

    var daysLeft = S.examDateISO ? Math.max(0, Math.ceil((Date.parse(S.examDateISO) - now) / 864e5)) : null;
    var week = [];
    for (var i = 0; i < 7; i++) {
      var d = new Date(now + i * 864e5);
      var mid = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      if (S.examDateISO && mid > Date.parse(S.examDateISO)) break;     // no study days after the exam
      var tp = topics[i % Math.max(1, Math.min(4, topics.length))];   // rotate the 4 weakest, weakest first
      week.push({ day: DAY_FA[d.getDay()], isToday: i === 0, topic: tp, done: i === 0 && doneToday >= sessionLen });
    }
    var vals = topics.map(function (t) { return S.mastery[t]; });
    var avg = vals.length ? Math.round(vals.reduce(function (a, b) { return a + b; }, 0) / vals.length) : null;
    return { today: todayItems, week: week, daysLeft: daysLeft, subject: S.subject, avgMastery: avg,
      priorities: topics.slice(0, 3).map(function (t) { return { topic: t, pct: S.mastery[t] }; }), doneToday: doneToday };
  }

  root.LearningEngine = { buildPlan: buildPlan, dayKey: dayKey, selectNext: selectNext, diagnose: diagnose, schedule: schedule, targetDifficulty: targetDifficulty, BOX_MS: BOX_MS };
})(typeof window !== 'undefined' ? window : this);

