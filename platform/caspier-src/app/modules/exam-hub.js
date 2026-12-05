/* Caspier — exams & analytics hub (online build only): mock Konkur, school-final mocks, analytics dashboard, strategy coach.
   • Inert outside the online build (needs CaspierAccount). Every number comes from the server; grading happens there too:
     the page never receives a correct answer or a rubric before it submits.
   • DOM API only (no innerHTML): the CSP / Trusted Types stay intact. Charts are hand-made SVG, RTL, Persian digits. */
(function (root) {
  'use strict';
  var D = root.document, ACC = root.CaspierAccount;
  if (!D || !ACC || typeof ACC.request !== 'function') return;
  var NS = 'http://www.w3.org/2000/svg', LET = ['الف', 'ب', 'ج', 'د'];
  function fa(v) { return v === null || v === undefined || v !== v ? '—' : String(v).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[d]; }).replace(/\./g, '٫').replace(/^-/, '−'); }
  function el(tag, props) {
    var n = D.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k === 'on') Object.keys(v).forEach(function (e) { n.addEventListener(e, v[e]); });
      else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : String(v));
    });
    (function add(list) { for (var i = 0; i < list.length; i++) { var c = list[i]; if (c == null || c === false) continue; if (Array.isArray(c)) add(c); else n.appendChild(typeof c === 'string' ? D.createTextNode(c) : c); } })([].slice.call(arguments, 2));
    return n;
  }
  function svg(tag, attrs) { var n = D.createElementNS(NS, tag); Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function toast(t) { try { if (root.showToast) root.showToast(t, 2800); } catch (e) {} }
  function api(m, p, b, ms) {
    return ACC.request(m, p, b, ms || 30000).then(function (r) {
      if (r && r.ok) return r.body;
      var e = new Error('x'); e.msg = (r && r.body && r.body.message) || 'الان انجام نشد؛ کمی بعد دوباره امتحان کن.'; throw e;
    });
  }
  function allowed() { return ACC.phase === 'user' && ACC.status === 'approved'; }
  function mmss(s) { s = Math.max(0, s | 0); return fa(Math.floor(s / 60)) + ':' + fa(('0' + (s % 60)).slice(-2)); }

  /* ------------------------------------------------------------ the sheet */
  var SH = null, BODY = null, TIMER = null;
  function sheet(title) {
    if (!SH) {
      BODY = el('div', { class: 'exh-body' });
      SH = el('div', { class: 'exh', id: 'exh', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'exhT' },
        el('div', { class: 'exh-top' }, el('button', { class: 'exh-x', type: 'button', 'aria-label': 'بستن', on: { click: close } }, '✕'), el('h2', { id: 'exhT', class: 'exh-t' }, '')),
        BODY);
      D.body.appendChild(SH);
    }
    SH.querySelector('.exh-t').textContent = title; clear(BODY); SH.classList.add('open'); BODY.scrollTop = 0;
    return BODY;
  }
  function close() { stopTimer(); if (SH) SH.classList.remove('open'); }
  function stopTimer() { if (TIMER) { clearInterval(TIMER); TIMER = null; } }
  function busy(b, t) { clear(b); b.appendChild(el('p', { class: 'exh-muted', role: 'status' }, t || 'یه لحظه…')); }
  function fail(b, e, retry) { clear(b); b.appendChild(el('p', { class: 'exh-err', role: 'alert' }, (e && e.msg) || 'الان انجام نشد.')); if (retry) b.appendChild(el('button', { class: 'exh-btn', type: 'button', on: { click: retry } }, 'دوباره امتحان کن')); }
  function card(title) { var c = el('section', { class: 'exh-card' }); if (title) c.appendChild(el('h3', null, title)); for (var i = 1; i < arguments.length; i++) if (arguments[i]) c.appendChild(arguments[i]); return c; }
  function tile(label, value, sub) { return el('div', { class: 'exh-tile' }, el('b', null, value), el('span', null, label), sub ? el('small', null, sub) : null); }

  /* ------------------------------------------------------------ charts (SVG, RTL: the newest point on the left) */
  function lineChart(points, opts) {
    var W = 320, H = 120, pad = 8, s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'exh-chart', role: 'img', 'aria-label': opts.label });
    var xs = points.length > 1 ? (W - 2 * pad) / (points.length - 1) : 0, path = '', any = false;
    [25, 50, 75].forEach(function (g) { var y = H - pad - (H - 2 * pad) * g / 100; s.appendChild(svg('line', { x1: pad, x2: W - pad, y1: y, y2: y, class: 'exh-grid' })); });
    points.forEach(function (v, i) {
      if (v === null) return; var x = W - pad - i * xs, y = H - pad - (H - 2 * pad) * v / 100;
      path += (any ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1) + ' '; any = true;
      s.appendChild(svg('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 2.6, class: 'exh-dot' }));
    });
    if (any) s.insertBefore(svg('path', { d: path, class: 'exh-line' }), s.firstChild.nextSibling);
    return s;
  }
  function bars(rows) {   /* rows: [{label, value 0..100, text}] */
    var box = el('div', { class: 'exh-bars' });
    rows.forEach(function (r) {
      var fill = el('i'); fill.style.width = Math.max(2, Math.min(100, r.value || 0)) + '%';
      if (r.value < 45) fill.className = 'low'; else if (r.value >= 75) fill.className = 'high';
      box.appendChild(el('div', { class: 'exh-bar' }, el('span', { class: 'l' }, r.label), el('span', { class: 'track' }, fill), el('span', { class: 'v' }, r.text)));
    });
    return box;
  }
  function hourChart(hours) {
    var W = 320, H = 70, s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'exh-chart', role: 'img', 'aria-label': 'دقت بر اساس ساعت روز' });
    var max = Math.max.apply(null, hours.map(function (h) { return h.n; }).concat([1])), bw = W / 24;
    hours.forEach(function (h) {
      if (!h.n) return; var bh = Math.max(3, (H - 14) * h.n / max), x = W - (h.h + 1) * bw;
      s.appendChild(svg('rect', { x: (x + 1).toFixed(1), y: (H - 12 - bh).toFixed(1), width: (bw - 2).toFixed(1), height: bh.toFixed(1), rx: 2, class: h.acc >= 70 ? 'exh-hb high' : h.acc < 45 ? 'exh-hb low' : 'exh-hb' }));
    });
    [0, 6, 12, 18].forEach(function (h) { var t = svg('text', { x: (W - h * bw - bw / 2).toFixed(1), y: H - 1, class: 'exh-ax', 'text-anchor': 'middle' }); t.textContent = fa(h); s.appendChild(t); });
    return s;
  }

  /* ------------------------------------------------------------ dashboard */
  function dashboard() {
    var b = sheet('داشبورد تحلیلی'); busy(b);
    Promise.all([api('GET', '/api/learn/analytics'), api('GET', '/api/learn/strategy').catch(function () { return { tips: [] }; }), api('GET', '/api/learn/weekly').catch(function () { return { available: false }; })]).then(function (r) {
      var a = r[0], st = r[1], wk = r[2]; clear(b);
      if (!a.attempts) b.appendChild(card(null, el('p', { class: 'exh-muted' }, 'هنوز جوابی ثبت نکردی؛ چندتا سؤال تمرین کن یا یه آزمون جامع کوتاه بده تا داشبوردت از داده‌ی خودت ساخته بشه.')));
      b.appendChild(el('div', { class: 'exh-tiles' }, tile('دقت کلی', a.accuracy === null ? '—' : fa(a.accuracy) + '٪'), tile('پاسخ ثبت‌شده', fa(a.attempts)), tile('سطح تطبیقی', a.ability.label), tile('بهترین ساعت', a.bestHour ? fa(a.bestHour.h) : '—', a.bestHour ? fa(a.bestHour.acc) + '٪' : null)));
      var w = a.week, delta = w.deltaAcc;
      b.appendChild(card('این هفته در برابر هفتهٔ قبل', el('div', { class: 'exh-tiles two' },
        tile('این هفته', fa(w.this.n) + ' سؤال', w.this.acc === null ? null : 'دقت ' + fa(w.this.acc) + '٪' + (w.this.avgSec ? ' · ' + fa(w.this.avgSec) + ' ثانیه' : '')),
        tile('هفتهٔ قبل', fa(w.last.n) + ' سؤال', w.last.acc === null ? null : 'دقت ' + fa(w.last.acc) + '٪')),
        delta !== null ? el('p', { class: delta >= 0 ? 'exh-up' : 'exh-down' }, (delta >= 0 ? '▲ ' : '▼ ') + fa(Math.abs(delta)) + ' واحد تغییر دقت') : null));
      b.appendChild(card('دقت در طول زمان', lineChart(a.timeline.map(function (d) { return d.acc; }), { label: 'نمودار دقت روزانه' }), el('p', { class: 'exh-muted' }, fa(a.timeline.length) + ' روز اخیر؛ راست قدیمی‌تر، چپ امروز')));
      if (a.mastery.length) b.appendChild(card('تسلط هر درس', bars(a.mastery.map(function (m) { return { label: m.title, value: m.pct, text: fa(m.pct) + '٪' }; })),
        el('details', { class: 'exh-det' }, el('summary', null, 'فصل‌ها'), bars([].concat.apply([], a.mastery.map(function (m) { return m.chapters.slice(0, 6).map(function (c) { return { label: c.title, value: c.pct, text: fa(c.pct) + '٪' }; }); }))))));
      if (a.speed.length) b.appendChild(card('سرعت و دقت هر درس', bars(a.speed.map(function (s) { return { label: s.title, value: s.acc || 0, text: (s.avgSec ? fa(s.avgSec) + ' ث · ' : '') + fa(s.acc) + '٪' }; }))));
      var c = a.causes;
      if (c.wrong) b.appendChild(card('بی‌دقتی یا شکاف دانشی؟', bars([{ label: 'بی‌دقتی', value: c.carelessPct, text: fa(c.careless) }, { label: 'شکاف دانشی', value: 100 - c.carelessPct, text: fa(c.gap) }]),
        el('p', { class: 'exh-muted' }, 'سفید گذاشته: ' + fa(c.blank))));
      if (a.hours.some(function (h) { return h.n; })) b.appendChild(card('ساعت‌های تمرین', hourChart(a.hours), el('p', { class: 'exh-muted' }, 'ستون بلندتر یعنی سؤال بیشتر؛ رنگ سبز یعنی دقت بالا')));
      if (st.tips && st.tips.length) b.appendChild(card('مربی راهبرد', el('ul', { class: 'exh-tips' }, st.tips.map(function (t) { return el('li', null, t.text); }))));
      if (a.mocks && a.mocks.length) b.appendChild(card('آزمون‌های جامع', bars(a.mocks.map(function (m) { return { label: new Date(m.created_at).toLocaleDateString('fa-IR'), value: Math.max(0, m.weighted), text: fa(m.weighted) + '٪' + (m.taraz ? ' · تراز ' + fa(m.taraz) : '') }; }))));
      if (wk.available) {
        var tg = el('button', { class: 'exh-btn ghost', type: 'button', 'aria-pressed': wk.on ? 'true' : 'false' }, wk.on ? 'گزارش هفتگی تلگرام: روشن' : 'گزارش هفتگی تلگرام: خاموش');
        tg.addEventListener('click', function () { tg.disabled = true; api('POST', '/api/learn/weekly', { on: !wk.on }).then(function (x) { wk.on = x.on; tg.textContent = x.on ? 'گزارش هفتگی تلگرام: روشن' : 'گزارش هفتگی تلگرام: خاموش'; tg.setAttribute('aria-pressed', String(x.on)); }).catch(function (e) { toast(e.msg); }).then(function () { tg.disabled = false; }); });
        b.appendChild(card(null, tg));
      }
    }).catch(function (e) { fail(b, e, dashboard); });
  }

  /* ------------------------------------------------------------ mock Konkur */
  function mockHome() {
    var b = sheet('آزمون جامع کنکور تجربی'); busy(b);
    api('GET', '/api/learn/mock/plan').then(function (p) {
      clear(b);
      var src = p.structure.source;
      b.appendChild(card('ساختار آزمون', el('p', null, 'طبق اطلاعیهٔ سنجش برای کنکور ' + fa(p.structure.year) + ': ' + fa(p.structure.official.questions) + ' سؤال در ' + fa(p.structure.official.minutes) + ' دقیقه، با نمرهٔ منفی (هر غلط یک‌سوم یک درست کم می‌کنه).'),
        el('p', { class: 'exh-muted' }, p.structure.dropped.note), el('a', { href: src.url, target: '_blank', rel: 'noopener', class: 'exh-src' }, 'منبع: ' + src.name)));
      [['full', 'آزمون کامل', p.full], ['mini', 'آزمون کوتاه (یک‌سوم)', p.mini]].forEach(function (x) {
        var plan = x[2], lim = p.limits[x[0]];
        var go = el('button', { class: 'exh-btn', type: 'button', disabled: !plan.ok, 'data-size': x[0] }, 'شروع ' + x[1]);
        go.addEventListener('click', function () { mockStart(x[0]); });
        b.appendChild(card(x[1], plan.ok ? el('p', null, fa(plan.totalQ) + ' سؤال · ' + fa(plan.totalMin) + ' دقیقه' + (plan.full ? '' : ' (به‌اندازهٔ بانک فعلی کاسپیر کوچیک شده)')) : el('p', { class: 'exh-muted' }, 'هنوز سؤال کافی توی بانک نیست.'),
          el('p', { class: 'exh-muted' }, 'سهمیه: ' + fa(lim.n) + ' بار در ' + (lim.per === 'week' ? 'هفته' : 'روز')), go));
      });
    }).catch(function (e) { fail(b, e, mockHome); });
  }
  var M = null;
  function mockStart(size) {
    var b = sheet('آزمون جامع'); busy(b, 'دارم دفترچه‌ها رو آماده می‌کنم…');
    api('POST', '/api/learn/mock/start', { size: size }, 90000).then(function (r) {
      M = { r: r, bi: 0, answers: {}, times: {}, elapsed: {}, qi: 0 };
      r.booklets.forEach(function (bk) { bk.parts.forEach(function (p) { M.answers[p.examId] = p.questions.map(function () { return null; }); M.times[p.examId] = p.questions.map(function () { return 0; }); }); });
      booklet();
    }).catch(function (e) { fail(b, e, mockHome); });
  }
  function booklet() {
    stopTimer();
    var bk = M.r.booklets[M.bi], qs = [];
    bk.parts.forEach(function (p) { p.questions.forEach(function (q, i) { qs.push({ p: p, i: i, q: q }); }); });
    var b = sheet(bk.title), left = bk.minutes * 60, t0 = Date.now(), qAt = Date.now(), cur = 0;
    var clock = el('div', { class: 'exh-clock', role: 'timer', 'aria-live': 'off' }, mmss(left));
    var nav = el('div', { class: 'exh-nav' }), host = el('div');
    b.appendChild(clock); b.appendChild(nav); b.appendChild(host);
    function spend() { var x = qs[cur]; M.times[x.p.examId][x.i] += Math.round((Date.now() - qAt) / 1000); qAt = Date.now(); }
    function navPaint() {
      clear(nav);
      qs.forEach(function (x, k) {
        var a = M.answers[x.p.examId][x.i];
        nav.appendChild(el('button', { type: 'button', class: 'exh-nb' + (a ? ' done' : '') + (k === cur ? ' cur' : ''), 'aria-label': 'سؤال ' + fa(k + 1), on: { click: function () { spend(); cur = k; show(); } } }, fa(k + 1)));
      });
    }
    function show() {
      clear(host); navPaint();
      var x = qs[cur], picked = M.answers[x.p.examId][x.i];
      host.appendChild(el('p', { class: 'exh-muted' }, x.p.title + ' · سؤال ' + fa(cur + 1) + ' از ' + fa(qs.length)));
      host.appendChild(el('p', { class: 'exh-q' }, x.q.questionText));
      var opts = el('div', { class: 'exh-opts', role: 'radiogroup' });
      x.q.options.forEach(function (o) {
        var btn = el('button', { type: 'button', role: 'radio', 'aria-checked': picked === o.letter ? 'true' : 'false', class: 'exh-opt' + (picked === o.letter ? ' on' : '') }, el('b', null, o.letter), ' ', o.text);
        btn.addEventListener('click', function () { M.answers[x.p.examId][x.i] = picked === o.letter ? null : o.letter; show(); });
        opts.appendChild(btn);
      });
      host.appendChild(opts);
      host.appendChild(el('div', { class: 'exh-row' },
        el('button', { type: 'button', class: 'exh-btn ghost', disabled: cur === 0, on: { click: function () { spend(); cur--; show(); } } }, 'قبلی'),
        cur < qs.length - 1 ? el('button', { type: 'button', class: 'exh-btn', on: { click: function () { spend(); cur++; show(); } } }, picked ? 'بعدی' : 'رد کن، بعدی')
          : el('button', { type: 'button', class: 'exh-btn', id: 'exhDone', on: { click: finish } }, M.bi < M.r.booklets.length - 1 ? 'تحویل دفترچه و بعدی' : 'تحویل آزمون')));
    }
    function finish() { spend(); stopTimer(); M.elapsed[bk.key] = Math.round((Date.now() - t0) / 1000); if (M.bi < M.r.booklets.length - 1) { M.bi++; booklet(); } else mockSubmit(); }
    TIMER = setInterval(function () { var l = left - Math.round((Date.now() - t0) / 1000); clock.textContent = mmss(l); clock.classList.toggle('warn', l < 60); if (l <= 0) { toast('وقت این دفترچه تموم شد'); finish(); } }, 1000);
    show();
  }
  function mockSubmit() {
    var b = sheet('نتیجهٔ آزمون جامع'); busy(b, 'دارم تصحیح می‌کنم…');
    var go = function () { api('POST', '/api/learn/mock/submit', { token: M.r.token, answers: M.answers, times: M.times, elapsed: M.elapsed }, 60000).then(mockResult).catch(function (e) { fail(b, e, go); }); };
    go();
  }
  function mockResult(r) {
    var b = sheet('نتیجهٔ آزمون جامع');
    b.appendChild(el('div', { class: 'exh-tiles' }, tile('درصد وزنی', fa(r.weightedPct) + '٪'), tile('درست', fa(r.total.correct)), tile('سفید', fa(r.total.blank)),
      tile(r.taraz.ok ? r.taraz.label : 'تراز تخمینی', r.taraz.ok ? fa(r.taraz.taraz) : '—', r.rank.ok ? r.rank.band : null)));
    b.appendChild(card('درصد هر درس (با نمرهٔ منفی)', bars(r.subjects.map(function (s) { return { label: s.title, value: Math.max(0, s.konkurPct), text: fa(s.konkurPct) + '٪' }; })),
      el('p', { class: 'exh-muted' }, r.negativeMarking)));
    b.appendChild(card(null, el('p', { class: 'exh-muted' }, r.taraz.ok ? r.taraz.note : 'تراز تخمینی وقتی نشون داده می‌شه که به‌اندازهٔ کافی نتیجهٔ آزمون جامع از کاربرای کاسپیر جمع شده باشه.'),
      r.rank.ok ? el('p', { class: 'exh-muted' }, r.rank.note) : null));
    b.appendChild(card('راهبرد آزمون بعدی', el('ul', { class: 'exh-tips' }, r.strategy.tips.map(function (t) { return el('li', null, t.text); }))));
    r.parts.forEach(function (p) {
      var list = el('ol', { class: 'exh-review' });
      p.items.forEach(function (it) { list.appendChild(el('li', { class: it.correct ? 'ok' : it.picked ? 'bad' : 'blank' }, el('p', null, it.questionText), el('p', { class: 'exh-muted' }, (it.picked ? 'جوابت: ' + it.picked + ' · ' : 'سفید · ') + 'درست: ' + it.correctLetter), it.reasoning ? el('p', null, it.reasoning) : null)); });
      b.appendChild(el('details', { class: 'exh-det' }, el('summary', null, 'مرور پاسخ‌های ' + (({ biology: 'زیست‌شناسی', physics: 'فیزیک', chemistry: 'شیمی', math: 'ریاضی' })[p.subject] || '')), list));
    });
    try { if (root.CaspierData && root.CaspierData.reload) root.CaspierData.reload(); } catch (e) {}
  }

  /* ------------------------------------------------------------ school finals */
  function finalsHome() {
    var b = sheet('امتحان نهایی (تشریحی)'); busy(b);
    api('GET', '/api/learn/final/books').then(function (r) {
      clear(b);
      b.appendChild(card(null, el('p', null, 'برگه طبق بارم‌بندی رسمی ساخته می‌شه و جواب‌هات با ریزبارم تصحیح می‌شه؛ نمره تخمینیه.'), el('a', { href: r.source.url, target: '_blank', rel: 'noopener', class: 'exh-src' }, 'منبع بارم‌بندی'),
        el('p', { class: 'exh-muted' }, r.note)));
      r.books.forEach(function (bk) {
        var row = el('div', { class: 'exh-row wrap' });
        bk.terms.forEach(function (t) { ['short', 'full'].forEach(function (sz) {
          row.appendChild(el('button', { type: 'button', class: 'exh-btn' + (sz === 'short' ? ' ghost' : ''), 'data-book': bk.code, on: { click: function () { finalStart(bk.code, t, sz); } } },
            (t === 'first' ? 'نوبت اول' : 'پایان سال') + (sz === 'short' ? ' · کوتاه' : ' · کامل')));
        }); });
        b.appendChild(card(bk.title + (bk.streams.indexOf('tajrobi') >= 0 ? ' · تجربی' : ' · ریاضی'), row));
      });
    }).catch(function (e) { fail(b, e, finalsHome); });
  }
  function finalStart(book, term, size) {
    var b = sheet('امتحان نهایی'); busy(b, 'دارم برگه رو طراحی می‌کنم…');
    api('POST', '/api/learn/final/start', { book: book, term: term, size: size }, 90000).then(function (r) {
      clear(b);
      b.appendChild(el('p', { class: 'exh-muted' }, r.book.title + ' · ' + fa(r.total) + ' نمره · ' + fa(r.minutes) + ' دقیقه'));
      var boxes = r.questions.map(function (q) {
        var ta = el('textarea', { class: 'exh-ta', rows: 4, 'aria-label': 'جواب سؤال ' + fa(q.i + 1), maxlength: 1500 });
        b.appendChild(card(fa(q.i + 1) + ') ' + q.chapterTitle + ' · ' + fa(q.marks) + ' نمره', el('p', { class: 'exh-q' }, q.text), ta));
        return ta;
      });
      var send = el('button', { type: 'button', class: 'exh-btn', id: 'exhFinalSend' }, 'تحویل برگه');
      send.addEventListener('click', function () {
        send.disabled = true; send.textContent = 'دارم تصحیح می‌کنم…';
        api('POST', '/api/learn/final/submit', { token: r.token, answers: boxes.map(function (t) { return t.value; }) }, 90000).then(finalResult)
          .catch(function (e) { toast(e.msg); send.disabled = false; send.textContent = 'تحویل برگه'; });
      });
      b.appendChild(send);
    }).catch(function (e) { fail(b, e, finalsHome); });
  }
  function finalResult(r) {
    var b = sheet('کارنامهٔ امتحان نهایی');
    b.appendChild(el('div', { class: 'exh-tiles two' }, tile(r.label + ' از ۲۰', fa(r.outOf20)), tile('نمرهٔ برگه', fa(r.score) + ' از ' + fa(r.total))));
    b.appendChild(card(null, el('p', { class: 'exh-muted' }, r.note)));
    b.appendChild(card('هر فصل', bars(r.byChapter.map(function (c) { return { label: c.title, value: c.marks ? c.score / c.marks * 100 : 0, text: fa(c.score) + ' از ' + fa(c.marks) }; }))));
    r.items.forEach(function (it) {
      b.appendChild(card(fa(it.i + 1) + ') ' + fa(it.score) + ' از ' + fa(it.marks), el('p', { class: 'exh-q' }, it.text), el('p', null, it.feedback), it.missing ? el('p', { class: 'exh-muted' }, 'جا افتاده: ' + it.missing) : null,
        el('details', { class: 'exh-det' }, el('summary', null, 'پاسخ و ریزبارم'), el('p', null, it.answer), el('ul', null, it.rubric.map(function (x) { return el('li', null, x.point + ' (' + fa(x.marks) + ')'); })))));
    });
  }

  /* ------------------------------------------------------------ entry card (home + progress) */
  function entry(where) {
    return el('section', { class: 'exh-entry', 'data-exh': where, 'aria-label': 'آزمون و تحلیل' },
      el('h3', null, 'آزمون و تحلیل'),
      el('div', { class: 'exh-row wrap' },
        el('button', { type: 'button', class: 'exh-btn', 'data-exh-open': 'mock', on: { click: mockHome } }, 'آزمون جامع کنکور'),
        el('button', { type: 'button', class: 'exh-btn ghost', 'data-exh-open': 'final', on: { click: finalsHome } }, 'امتحان نهایی'),
        el('button', { type: 'button', class: 'exh-btn ghost', 'data-exh-open': 'dash', on: { click: dashboard } }, 'داشبورد تحلیلی')));
  }
  function mount() {
    if (!allowed()) return false;
    ['home', 'progress'].forEach(function (v) {
      var inner = D.querySelector('section[data-view="' + v + '"] .view-inner');
      if (inner && !inner.querySelector('[data-exh]')) inner.appendChild(entry(v));
    });
    return true;
  }
  var tries = 0; (function poll() { if (mount() || ++tries > 120) { setInterval(mount, 5000); return; } setTimeout(poll, 500); })();
  D.addEventListener('keydown', function (e) { if (e.key === 'Escape' && SH && SH.classList.contains('open')) close(); });
})(typeof window !== 'undefined' ? window : this);
