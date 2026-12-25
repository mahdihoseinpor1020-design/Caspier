/* Caspier — the Konkur study planner sheet («برنامه‌ریز کنکور کاسپیر», online build only). Opened from a home card and from
   the agent / deep link (?go=plan → CaspierPlanner.open()).
   • Inert everywhere except the online build: it needs CaspierAccount (account.js), which exists only there.
   • Everything comes from the server (/api/planner*): the countdown, phases, today, the week, priorities, catch-up and pace are
     built there by the shared planner engine from the student's own data. Nothing is invented here.
   • The next Konkur date is shown as an estimate until the student sets it. No innerHTML: DOM API only (CSP stays intact). */
(function (root) {
  'use strict';
  var D = root.document, ACC = root.CaspierAccount;
  if (!D || !ACC || typeof ACC.request !== 'function') return;

  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function fa(v) { return String(v == null ? '' : v).replace(/\d/g, function (d) { return FA[d]; }); }
  function el(tag, props) {
    var n = D.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k === 'on') Object.keys(v).forEach(function (ev) { n.addEventListener(ev, v[ev]); });
      else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : String(v));
    });
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null || c === false) continue; n.appendChild(typeof c === 'string' ? D.createTextNode(c) : c); }
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function toast(t, ms) { try { if (root.showToast) root.showToast(t, ms || 2600); } catch (e) {} }
  function msgOf(r, fallback) { return (r && r.body && typeof r.body.message === 'string' && r.body.message) || fallback; }
  function allowed() { return ACC.phase === 'user' && ACC.status === 'approved'; }
  function btn(label, cls, fn) { return el('button', { type: 'button', class: 'btn ' + (cls || 'btn-ghost'), on: { click: fn } }, label); }
  var WEEK = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];
  var KIND = { learn: '📖', test: '✏️', review: '🔁', mock: '🧪', analysis: '🔍', catchup: '⏩' };
  var KIND_FA = { learn: 'یادگیری', test: 'تست', review: 'مرور', mock: 'آزمون شبیه‌ساز', analysis: 'تحلیل آزمون', catchup: 'جبران' };
  var SUBJ_FA = { biology: 'زیست‌شناسی', chemistry: 'شیمی', physics: 'فیزیک', math: 'ریاضی' };
  function label(b) {
    if (b.kind === 'learn' && b.topic) return KIND_FA.learn + ' «' + b.topic.title + '»';
    if (b.kind === 'test') return KIND_FA.test + ' ' + (SUBJ_FA[b.subject] || '') + (b.q ? ' (' + fa(b.q) + ' سؤال)' : '');
    if ((b.kind === 'mock' || b.kind === 'catchup') && b.q) return KIND_FA[b.kind] + ' (' + fa(b.q) + ' سؤال)';
    return KIND_FA[b.kind] || '';
  }
  var TABS = [['today', 'امروز'], ['week', 'هفته'], ['road', 'مسیر تا کنکور'], ['calm', 'آرامش'], ['set', 'تنظیم']];
  var MOOD = { 1: ['😣', 'خیلی بد'], 2: ['😟', 'بد'], 3: ['😐', 'معمولی'], 4: ['🙂', 'خوب'], 5: ['😄', 'عالی'] };
  var ENERGY = { 1: 'بی‌جون', 2: 'کم‌انرژی', 3: 'معمولی', 4: 'سرحال', 5: 'پرانرژی' };

  var S = { host: null, body: null, head: null, tabs: {}, tab: 'today', plan: null, busy: false, kit: null, pm: 0, pe: 0, pulseEdit: false, timers: [] };
  function sheet() {
    if (S.host && S.host.isConnected) return S;
    var close = el('div', { class: 'close-x', role: 'button', tabindex: '0', 'aria-label': 'بستن', text: '✕', on: { click: hide, keydown: function (e) { if (e.key === 'Enter' || e.key === ' ') hide(); } } });
    var bar = el('div', { class: 'kp-tabs', role: 'tablist', 'aria-label': 'بخش‌های برنامه‌ریز' });
    TABS.forEach(function (t) {
      var b = el('button', { type: 'button', class: 'kp-tab', role: 'tab', 'aria-selected': 'false', on: { click: function () { show(t[0]); } } }, t[1]);
      S.tabs[t[0]] = b; bar.appendChild(b);
    });
    S.head = el('div', { class: 'kp-head', 'aria-live': 'polite' });
    S.body = el('div', { class: 'kp-body', role: 'tabpanel' });
    var panel = el('div', { class: 'modal-sheet kp-sheet' }, el('div', { class: 'modal-head' }, el('div', { class: 'sheet-title', id: 'kpTitle', text: 'برنامه‌ریز کنکور کاسپیر' }), close), S.head, bar, S.body);
    S.host = el('div', { class: 'modal-overlay', id: 'plannerModal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'kpTitle' }, panel);
    S.host.addEventListener('mousedown', function (e) { if (e.target === S.host) hide(); });
    D.addEventListener('keydown', function (e) { if (e.key === 'Escape' && S.host && S.host.classList.contains('open')) hide(); });
    D.body.appendChild(S.host);
    return S;
  }
  function open(tab) {
    if (!allowed()) { toast('برنامه‌ریز بعد از فعال‌شدن دسترسی‌ات در ربات کاسپیر باز می‌شه.', 3600); return; }
    sheet(); S.host.classList.add('open'); S.tab = tab || S.tab; load();
  }
  function stopTimers() { (S.timers || []).forEach(function (t) { root.clearTimeout(t); root.clearInterval(t); }); S.timers = []; }
  function hide() { stopTimers(); if (S.host) S.host.classList.remove('open'); }
  function note(text, cls) { return el('p', { class: 'kp-note' + (cls ? ' ' + cls : ''), text: text }); }
  function err(r, fallback) { return el('p', { class: 'kp-err', role: 'alert', text: msgOf(r, fallback || 'الان نشد؛ کمی بعد دوباره امتحان کن.') }); }

  function load() {
    clear(S.head); clear(S.body); S.body.appendChild(note('در حال ساختن برنامه از تمرین‌ها و آزمون‌های خودت…', 'quiet'));
    ACC.request('GET', '/api/planner').then(function (r) {
      if (!r.ok || !r.body || !r.body.ok) { clear(S.body); S.body.appendChild(err(r)); return; }
      S.plan = r.body; renderHead(); show(S.tab);
    });
  }
  function post(path, body, okText) {
    if (S.busy) return; S.busy = true;
    ACC.request('POST', path, body || {}).then(function (r) {
      S.busy = false;
      if (!r.ok || !r.body || !r.body.ok) { toast(msgOf(r, 'الان ذخیره نشد؛ چند لحظه بعد دوباره امتحان کن.'), 3200); return; }
      S.plan = r.body; renderHead(); show(S.tab); if (okText) toast(okText, 2400);
    });
  }

  function renderHead() {
    var p = S.plan; clear(S.head); if (!p) return;
    var ex = p.exam || {};
    S.head.appendChild(el('div', { class: 'kp-count' },
      el('b', { class: 'kp-days', text: fa(ex.days) }), el('span', { text: ' روز تا کنکور' }),
      el('span', { class: 'kp-date', text: ' • ' + (ex.jalali || '') + (ex.source === 'estimate' ? ' (تخمینی)' : '') })));
    if (p.phase) S.head.appendChild(el('p', { class: 'kp-phase' }, el('span', { class: 'kp-pill', text: 'فاز «' + p.phase.fa + '»' }), ' ' + (p.phase.why || '')));
  }
  function show(tab) {
    stopTimers();
    S.tab = tab;
    Object.keys(S.tabs).forEach(function (k) { S.tabs[k].setAttribute('aria-selected', k === tab ? 'true' : 'false'); S.tabs[k].classList.toggle('on', k === tab); });
    clear(S.body);
    if (!S.plan) return;
    if (S.plan.settings && S.plan.settings.on === false && tab !== 'set') {
      S.body.appendChild(note('برنامهٔ کنکور خاموش است.'));
      S.body.appendChild(btn('روشن کردن برنامه', 'btn-primary', function () { post('/api/planner/settings', { on: true, restart: true }, 'برنامه روشن شد ✅'); }));
      return;
    }
    if (tab === 'week') renderWeek(); else if (tab === 'road') renderRoad(); else if (tab === 'calm') renderCalm(); else if (tab === 'set') renderSet(); else renderToday();
  }

  function blockRow(day, b, tick) {
    var done = (S.plan.settings && S.plan.settings.done && S.plan.settings.done[day.iso]) || [];
    var on = done.indexOf(b.id) >= 0;
    var row = el('div', { class: 'kp-block kp-' + b.kind + (on ? ' done' : '') },
      el('span', { class: 'kp-bi', 'aria-hidden': 'true', text: KIND[b.kind] || '•' }),
      el('div', { class: 'kp-bt' },
        el('div', { class: 'kp-bl' }, el('b', { text: fa(b.min) + ' دقیقه' }), ' — ' + label(b)),
        b.why ? el('small', { class: 'kp-why', text: b.why }) : null,
        b.how && !on ? el('small', { class: 'kp-how', text: 'روش: ' + b.how }) : null));
    if (tick && b.id) row.appendChild(el('button', { type: 'button', class: 'kp-tick', 'aria-pressed': on ? 'true' : 'false', 'aria-label': on ? 'برگرداندن' : 'انجام شد',
      on: { click: function () { post('/api/planner/done', { day: day.iso, id: b.id, undo: on }, on ? '' : 'آفرین 👏'); } } }, on ? '✓' : '○'));
    return row;
  }
  /* «نبض روحی»: two taps (mood, energy) → only the two numbers are stored; today's minutes follow them */
  function scale5(name, labels, cur, pick) {
    var row = el('div', { class: 'kp-scale', role: 'group', 'aria-label': name });
    for (var i = 1; i <= 5; i++) (function (v) {
      var lab = typeof labels[v] === 'string' ? labels[v] : labels[v][0] + ' ' + labels[v][1];
      var b = el('button', { type: 'button', class: 'kp-sc' + (cur === v ? ' on' : ''), 'aria-pressed': cur === v ? 'true' : 'false', 'aria-label': lab, on: { click: function () { pick(v); } } }, typeof labels[v] === 'string' ? fa(v) : labels[v][0]);
      row.appendChild(b);
    })(i);
    return row;
  }
  function pulseCard() {
    var w = S.plan.wellbeing || {}, t = w.today, card = el('div', { class: 'kp-pulse' });
    if (t && !S.pulseEdit) {
      card.appendChild(el('div', { class: 'kp-pulse-done' }, el('span', { 'aria-hidden': 'true', text: MOOD[t.m][0] + ' ' }), 'حال امروزت: ' + MOOD[t.m][1] + ' • انرژی ' + ENERGY[t.e] + ' '));
      card.appendChild(btn('تغییر', 'btn-ghost', function () { S.pulseEdit = true; S.pm = 0; S.pe = 0; show('today'); }));
      return card;
    }
    card.appendChild(el('b', { class: 'kp-pulse-q', text: 'الان حالت چطوره؟' }));
    card.appendChild(scale5('حال', MOOD, S.pm, function (v) { S.pm = v; trySend(); show('today'); }));
    card.appendChild(el('b', { class: 'kp-pulse-q', text: 'انرژیت؟' }));
    card.appendChild(scale5('انرژی', { 1: '۱', 2: '۲', 3: '۳', 4: '۴', 5: '۵' }, S.pe, function (v) { S.pe = v; trySend(); show('today'); }));
    card.appendChild(el('small', { class: 'kp-why', text: '۱ = خیلی بد / بی‌جون … ۵ = عالی / پرانرژی. فقط همین دو عدد ذخیره می‌شه؛ برنامهٔ امروزت باهاش هماهنگ می‌شه.' }));
    return card;
  }
  function trySend() {
    if (!(S.pm && S.pe)) return;
    var m = S.pm, e = S.pe; S.pm = 0; S.pe = 0; S.pulseEdit = false;
    post('/api/planner/pulse', { m: m, e: e }, 'ثبت شد ✅');
  }
  function renderToday() {
    var p = S.plan, d = p.todayPlan, w = p.wellbeing || {};
    S.body.appendChild(pulseCard());
    (w.advice || []).forEach(function (a) { S.body.appendChild(note('🌿 ' + a, 'kp-adjust')); });
    if (p.catchup && p.catchup.note) S.body.appendChild(note('⏩ ' + p.catchup.note, 'kp-adjust'));
    if (!d || d.off) { S.body.appendChild(note('🌿 ' + ((d && d.why) || 'امروز استراحت است.'))); return; }
    var list = el('div', { class: 'kp-list' });
    d.blocks.forEach(function (b) { list.appendChild(blockRow(d, b, true)); });
    S.body.appendChild(list);
    S.body.appendChild(note('جمع ' + fa(d.total) + ' دقیقه' + (d.q ? ' • هدف تست امروز ' + fa(d.q) + ' سؤال' : '') + ' • پومودورو ' + fa(d.pomo || p.settings.pomo), 'quiet'));
    if (p.review && p.review.due) S.body.appendChild(note('🔁 ' + fa(p.review.due) + ' کارت مرور (لایتنر) امروز سررسید شده.', 'quiet'));
    var row = el('div', { class: 'btn-row' }, btn('😕 امروز نشد', 'btn-ghost', function () {
      post('/api/planner/missed', {}, 'اشکالی ندارد؛ برنامه آرام جبرانی چیده شد.');
    }));
    if (!(w && w.micro)) row.appendChild(btn(d.micro ? 'برگردم به برنامهٔ عادی' : '🌿 امروز فقط ۱۰ دقیقه', 'btn-ghost', function () { post('/api/planner/micro', { on: !d.micro }, d.micro ? 'برنامهٔ عادی برگشت' : 'روز سبک ✅ همین هم حسابه'); }));
    S.body.appendChild(row);
    S.body.appendChild(el('div', { class: 'btn-row' }, btn('🫧 تنفس ۶۰ ثانیه', 'btn-ghost', function () { startBreath('box'); })));
  }
  function renderWeek() {
    var p = S.plan, list = el('div', { class: 'kp-week' });
    (p.week || []).forEach(function (d) {
      var card = el('div', { class: 'kp-day' + (d.iso === p.today ? ' today' : '') + (d.off ? ' off' : '') },
        el('div', { class: 'kp-dh' }, el('b', { text: d.weekday }), el('span', { text: ' ' + (d.jalali || '') }),
          el('span', { class: 'kp-dm', text: d.off ? 'استراحت' : fa(d.total) + ' دقیقه' + (d.q ? ' • ' + fa(d.q) + ' تست' : '') })));
      if (!d.off) d.blocks.forEach(function (b) { card.appendChild(blockRow(d, b, false)); });
      list.appendChild(card);
    });
    S.body.appendChild(list);
    (p.balance || []).forEach(function (b) { S.body.appendChild(note('⚖️ ' + b.text, 'kp-adjust')); });
    S.body.appendChild(el('a', { class: 'btn btn-ghost kp-ics', href: '/api/planner/ics?hour=17', download: 'caspier-plan.ics', rel: 'noopener' }, '📅 دانلود فایل تقویم این هفته'));
    S.body.appendChild(note('اگه دانلود نشد، تو ربات بزن /calendar تا فایل رو برات بفرسته.', 'quiet'));
    var q = p.weekQ || {}, subs = p.subjects || [];
    if (subs.length) S.body.appendChild(note('تست این هفته: ' + subs.map(function (s) { return s.fa + ' ' + fa(q[s.key] || 0); }).join(' • '), 'quiet'));
  }
  function renderRoad() {
    var p = S.plan;
    var ol = el('ol', { class: 'kp-phases' });
    (p.phases || []).forEach(function (ph) {
      ol.appendChild(el('li', { class: 'kp-ph' + (p.phase && ph.key === p.phase.key ? ' now' : '') },
        el('b', { text: ph.fa }), el('span', { class: 'kp-dm', text: ' ' + ph.fromFa + ' تا ' + ph.toFa + ' • ' + fa(ph.days) + ' روز' }),
        ph.why ? el('small', { class: 'kp-why', text: ph.why }) : null));
    });
    S.body.appendChild(ol);
    if (p.priorities && p.priorities.length) {
      S.body.appendChild(el('h3', { class: 'kp-h', text: 'اولویت فصل‌ها' }));
      var ul = el('ul', { class: 'kp-prio' });
      p.priorities.forEach(function (x) { ul.appendChild(el('li', null, fa(x.n) + '. ' + x.title + ' ', el('small', { text: x.measured ? '(تسلط ' + fa(x.m) + '٪)' : '(هنوز سنجیده نشده)' }))); });
      S.body.appendChild(ul);
    }
    if (p.pace && p.pace.note) S.body.appendChild(note(p.pace.note, p.pace.ok ? '' : 'kp-adjust'));
    goalCard();
    speedCard();
    (p.notes || []).forEach(function (n) { S.body.appendChild(note('ℹ️ ' + n, 'quiet')); });
  }
  var SPEED_FA = { slow_accurate: 'دقیق ولی کند', slow_weak: 'کند و کم‌دقت', fast_careless: 'سریع ولی بی‌دقت', on_track: 'سرِ وقت و دقیق', steady: 'سرعت مناسب' };
  function speedCard() {
    var rows = (S.plan.speed || []).filter(function (x) { return x.enough; });
    S.body.appendChild(el('h3', { class: 'kp-h', text: '⏱ سرعت و دقت' }));
    if (!rows.length) { S.body.appendChild(note('هنوز برای تحلیل سرعت، سؤال زمان‌دار کافی حل نکردی؛ هر درس حدود ۱۵ سؤال لازم داره.', 'quiet')); return; }
    var ul = el('ul', { class: 'kp-prio' });
    rows.forEach(function (x) {
      ul.appendChild(el('li', null, el('b', { text: x.fa + ': ' }), SPEED_FA[x.quadrant] + ' • ' + fa(x.avgSec) + ' ثانیه برای هر سؤال (هدف کنکور ' + fa(x.targetSec) + ') • دقت ' + fa(x.accuracy) + '٪',
        x.finishPct < 100 ? el('small', { class: 'kp-why', text: 'با این سرعت حدود ' + fa(x.finishPct) + '٪ سؤال‌های این درس تو وقت کنکور جواب داده می‌شه. ' + x.tip }) : el('small', { class: 'kp-why', text: x.tip })));
    });
    S.body.appendChild(ul);
  }
  function goalCard() {
    var p = S.plan, g = p.goal, st = p.settings || {};
    S.body.appendChild(el('h3', { class: 'kp-h', text: '🎯 هدف رتبه' }));
    var rank = el('input', { class: 'kp-in', id: 'kpRank', inputmode: 'numeric', dir: 'ltr', maxlength: '6', placeholder: 'مثلاً ۵۰۰۰', value: st.goal ? String(st.goal.rank) : '' });
    var gpa = el('input', { class: 'kp-in', id: 'kpGpa', inputmode: 'decimal', dir: 'ltr', maxlength: '5', placeholder: 'معدل نهایی (اختیاری) مثل ۱۸٫۵', value: st.goal && st.goal.gpa ? String(st.goal.gpa) : '' });
    S.body.appendChild(el('div', { class: 'kp-form' }, el('label', { for: 'kpRank' }, 'رتبهٔ کشوری که می‌خوای'), rank, el('label', { for: 'kpGpa' }, 'معدل نهایی'), gpa));
    S.body.appendChild(el('div', { class: 'btn-row' },
      btn('تعیین هدف', 'btn-primary', function () {
        var r = Number(String(rank.value).replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x6f0); }));
        var gv = String(gpa.value || '').replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x6f0); }).replace('٫', '.');
        post('/api/planner/goal', { rank: r, gpa: gv === '' ? null : Number(gv) }, 'هدفت ذخیره شد 🎯');
      }),
      st.goal ? btn('پاک کردن هدف', 'btn-ghost', function () { post('/api/planner/goal', { clear: true }, 'هدف پاک شد'); }) : null));
    if (!g) return;
    if (!g.ok) { S.body.appendChild(note(g.note || '', 'kp-adjust')); return; }
    var ul = el('ul', { class: 'kp-prio' });
    g.perSubject.forEach(function (x) { ul.appendChild(el('li', null, x.fa + ': حدود ' + fa(x.correctNeeded) + ' درست از ' + fa(x.n) + '، حداکثر ' + fa(x.wrongAllowed) + ' غلط')); });
    S.body.appendChild(el('div', { class: 'kp-goal' },
      el('b', { text: 'درصد لازم: ' + fa(g.weightedPct.low) + ' تا ' + fa(g.weightedPct.high) + '٪' }),
      el('small', { class: 'kp-why', text: 'اگه همهٔ سؤال‌ها رو جواب بدی، دقت لازم حدود ' + fa(g.accuracyIfAnswerAll.low) + ' تا ' + fa(g.accuracyIfAnswerAll.high) + '٪ (با نمرهٔ منفی)' }), ul,
      g.current ? note(g.current.reached ? '✅ آزمون‌های اخیرت همین الان به این سطح رسیده.' : '📍 آزمون‌های اخیرت حدود ' + fa(g.current.weightedPct) + '٪؛ فاصله حدود ' + fa(g.current.gap) + ' درصد.', 'kp-adjust') : null));
    (g.notes || []).slice(0, 3).forEach(function (n) { S.body.appendChild(note('ℹ️ ' + n, 'quiet')); });
  }

  /* ------------------------------------------------------------------ «آرامش»: breathing, exam routines, worry time, report, the card for a parent / counselor */
  function kit() {
    if (S.kit) return Promise.resolve(S.kit);
    return ACC.request('GET', '/api/planner/toolkit').then(function (r) { if (r.ok && r.body && r.body.ok) S.kit = r.body; return S.kit; });
  }
  function showText(title, text, back) {
    stopTimers(); clear(S.body);
    S.body.appendChild(el('h3', { class: 'kp-h', text: title }));
    S.body.appendChild(el('pre', { class: 'kp-share', dir: 'rtl', tabindex: '0', text: text }));
    var row = el('div', { class: 'btn-row' }, btn('برگشت', 'btn-ghost', function () { show(back || 'calm'); }));
    row.appendChild(btn('کپی', 'btn-ghost', function () {
      try { root.navigator.clipboard.writeText(text).then(function () { toast('کپی شد ✅'); }, function () { toast('کپی نشد؛ متن رو انتخاب و کپی کن.'); }); } catch (e) { toast('کپی نشد؛ متن رو انتخاب و کپی کن.'); }
    }));
    S.body.appendChild(row);
  }
  function startBreath(key) {
    kit().then(function (k) {
      if (!k) { toast('الان نشد؛ کمی بعد دوباره امتحان کن.'); return; }
      var plan = (k.breathing || []).filter(function (b) { return b.key === key; })[0] || k.breathing[0];
      runBreath(plan);
    });
  }
  function runBreath(plan) {
    stopTimers(); clear(S.body);
    var orb = el('div', { class: 'kp-orb', 'aria-hidden': 'true' });
    var lab = el('div', { class: 'kp-orb-label', role: 'status', 'aria-live': 'polite', text: 'آماده شو…' });
    var left = el('div', { class: 'kp-orb-left', text: fa(plan.total) + ' ثانیه' });
    S.body.appendChild(el('div', { class: 'kp-breath' }, el('h3', { class: 'kp-h', text: plan.fa }), note(plan.why, 'quiet'), el('div', { class: 'kp-orb-wrap' }, orb, lab), left,
      el('div', { class: 'btn-row' }, btn('پایان', 'btn-ghost', function () { show('calm'); }))));
    var i = 0, started = Date.now();
    function finish() { stopTimers(); toast('آفرین 🌿 حالا یه ذره سبک‌تری', 3000); show('calm'); }
    function step() {
      if (i >= plan.timeline.length) { finish(); return; }
      var st = plan.timeline[i++], isOut = /بازدم/.test(st.label), isIn = !isOut && /^دم|دمِ|دم /.test(st.label);
      lab.textContent = st.label;
      orb.style.transition = 'transform ' + st.secs + 's ease-in-out';
      orb.style.transform = isIn ? 'scale(1.55)' : isOut ? 'scale(1)' : orb.style.transform || 'scale(1)';
      S.timers.push(root.setTimeout(step, st.secs * 1000));
    }
    S.timers.push(root.setInterval(function () { left.textContent = fa(Math.max(0, plan.total - Math.round((Date.now() - started) / 1000))) + ' ثانیه'; }, 1000));
    S.timers.push(root.setTimeout(step, 600));
  }
  function renderCalm() {
    var p = S.plan, w = p.wellbeing || {}, b = w.burnout || { level: 'none', reasons: [] };
    if (b.level !== 'none') {
      var ul = el('ul', { class: 'kp-prio' });
      b.reasons.forEach(function (r) { ul.appendChild(el('li', { text: r })); });
      S.body.appendChild(el('div', { class: 'kp-goal' }, el('b', { text: b.level === 'high' ? 'فشارت زیاده؛ این هفته رو سبک‌تر چیدم' : 'یه کم فشار می‌بینم' }), ul));
    } else S.body.appendChild(note('🌿 الان نشونهٔ فشار خاصی نمی‌بینم؛ همین‌طور ادامه بده و استراحتت رو فراموش نکن.', 'kp-adjust'));
    if (w.support) S.body.appendChild(note('💛 اگه چند روزه حالت خوب نیست، با یه آدم مورد اعتمادت یا مشاور مدرسه حرف بزن؛ صدای مشاور ۱۴۸۰ هم رایگانه.', 'kp-adjust'));
    S.body.appendChild(el('h3', { class: 'kp-h', text: '🫧 تنفس هدایت‌شده' }));
    S.body.appendChild(el('div', { class: 'btn-row' },
      btn('مربعی', 'btn-ghost', function () { startBreath('box'); }), btn('۴-۷-۸ (شب)', 'btn-ghost', function () { startBreath('p478'); }), btn('آه عمیق', 'btn-ghost', function () { startBreath('sigh'); })));
    S.body.appendChild(el('h3', { class: 'kp-h', text: '📝 کنکور' }));
    function routine(title, which) { return btn(title, 'btn-ghost', function () { kit().then(function (k) { if (!k) return; showText(title, (k.exam[which] || []).map(function (x) { return '• ' + x; }).join('\n'), 'calm'); }); }); }
    S.body.appendChild(el('div', { class: 'btn-row' }, routine('🌙 شب قبل', 'night'), routine('☀️ صبح کنکور', 'morning'), routine('📝 سر جلسه', 'during')));
    S.body.appendChild(el('div', { class: 'btn-row' }, btn('🗒 وقت نگرانی (۱۰ دقیقه)', 'btn-ghost', function () {
      kit().then(function (k) { if (!k) return; showText('وقت نگرانی', k.worry.steps.map(function (x, i) { return fa(i + 1) + '. (' + fa(x[0]) + ' دقیقه) ' + x[1]; }).join('\n') + '\n\n' + k.worry.rule, 'calm'); });
    })));
    S.body.appendChild(el('h3', { class: 'kp-h', text: '📊 گزارش و اشتراک' }));
    S.body.appendChild(el('div', { class: 'btn-row' },
      btn('گزارش هفته', 'btn-ghost', function () { ACC.request('GET', '/api/planner/report').then(function (r) { if (r.ok && r.body && r.body.ok) showText('گزارش هفتهٔ تو', r.body.text, 'calm'); else toast(msgOf(r, 'الان نشد.')); }); }),
      btn('کارت برای والد/مشاور', 'btn-ghost', function () { ACC.request('GET', '/api/planner/share').then(function (r) { if (r.ok && r.body && r.body.ok) showText('کارت خلاصه (فقط برای خودت)', r.body.text + '\n\nاین متن به هیچ‌کس فرستاده نمی‌شه؛ خودت تصمیم می‌گیری.', 'calm'); else toast(msgOf(r, 'الان نشد.')); }); })));
  }
  function renderSet() {
    var st = S.plan.settings || {}, ex = S.plan.exam || {};
    var exam = el('input', { class: 'kp-in', id: 'kpExam', inputmode: 'numeric', dir: 'ltr', maxlength: '10', placeholder: '1406/04/10' });
    var hours = el('input', { class: 'kp-in', id: 'kpHours', type: 'number', min: '1', max: '12', step: '0.5', dir: 'ltr', value: String(Math.round((st.mins || 180) / 30) / 2) });
    var off = el('select', { class: 'kp-in', id: 'kpOff' }, el('option', { value: '' }, 'بدون روز استراحت'));
    WEEK.forEach(function (w, i) { var o = el('option', { value: String(i) }, w); if ((st.off || []).indexOf(i) >= 0) o.selected = true; off.appendChild(o); });
    var pomo = el('select', { class: 'kp-in', id: 'kpPomo' }, el('option', { value: '50' }, '۵۰ دقیقه + ۱۰ استراحت'), el('option', { value: '25' }, '۲۵ دقیقه + ۵ استراحت'));
    pomo.value = String(st.pomo === 25 ? 25 : 50);
    var form = el('div', { class: 'kp-form' },
      el('label', { for: 'kpExam' }, 'تاریخ کنکور (شمسی) — الان: ' + (ex.jalali || '') + (ex.source === 'estimate' ? ' (تخمینی؛ هنوز رسمی اعلام نشده)' : '')), exam,
      el('label', { for: 'kpHours' }, 'ساعت مطالعه در روز'), hours,
      el('label', { for: 'kpOff' }, 'روز استراحت هفته'), off,
      el('label', { for: 'kpPomo' }, 'پومودورو'), pomo);
    S.body.appendChild(form);
    S.body.appendChild(el('div', { class: 'btn-row' },
      btn('ذخیره', 'btn-primary', function () {
        var body = { mins: Math.round(Number(hours.value || 3) * 60), off: off.value === '' ? [] : [Number(off.value)], pomo: Number(pomo.value), on: true };
        if (exam.value.trim()) body.exam = exam.value.trim();
        post('/api/planner/settings', body, 'برنامه به‌روز شد ✅');
      }),
      st.on === false ? null : btn('خاموش کردن برنامه', 'btn-ghost', function () { post('/api/planner/settings', { on: false }, 'برنامه خاموش شد'); })));
    S.body.appendChild(note('برنامه هر روز از تمرین‌ها، اشتباه‌ها و آزمون‌های خودت دوباره ساخته می‌شود و مربی کاسپیر هر صبح برنامهٔ امروز را در ربات می‌فرستد.', 'quiet'));
  }

  /* ------------------------------------------------------------------ entry point: a home card */
  function mountEntries() {
    if (!allowed()) return;
    var grid = D.querySelector('.starter-grid');
    if (grid && !D.getElementById('plannerCard')) {
      var card = el('div', { class: 'starter-card span-all kp-card', id: 'plannerCard', role: 'button', tabindex: '0', 'aria-label': 'برنامه‌ریز کنکور',
        on: { click: function () { open('today'); }, keydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open('today'); } } } },
        el('div', { class: 'starter-icon kp-icon', 'aria-hidden': 'true', text: '🗓' }),
        el('div', { class: 'starter-text' }, el('div', { class: 'starter-title', text: 'برنامه‌ریز کنکور' }), el('div', { class: 'starter-desc', text: 'برنامهٔ امروز، هفته و مسیر تا کنکور از نقاط ضعف خودت' })));
      var tutor = D.getElementById('tutorCard');
      if (tutor && tutor.parentNode === grid) grid.insertBefore(card, tutor.nextSibling); else grid.insertBefore(card, grid.firstChild);
    }
  }
  ACC.onChange(mountEntries);
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', mountEntries); else mountEntries();
  root.CaspierPlanner = Object.freeze({ open: open, close: hide });
})(window);
