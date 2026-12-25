/* «وقتی گیر کردی»: the four study-counseling tools inside the app. The content and the crisis check come from the bot's
   own sources (study-core.js). Everything runs on the phone: nothing the student types is sent or stored. */
(function (root) {
  'use strict';
  var doc = root.document, K = root.CaspierSkillsCore;
  if (!doc || !K) return;
  var timer = 0, lastFocus = null;
  var TITLES = { thought: 'یه فکر اذیتم می‌کنه', focus: 'شروع ۵ دقیقه‌ای', comeback: 'عقب افتادم', howto: 'چطور بخونمش؟' };
  var SUBJECTS = ['ریاضی', 'فیزیک', 'شیمی', 'زیست', 'ادبیات', 'عربی', 'زبان'];

  function fa(n) { return String(n).replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[+d]; }); }
  function el(tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function list(items) { var ol = el('ol', 'sk-steps'); items.forEach(function (t) { ol.appendChild(el('li', null, t)); }); return ol; }
  function stopTimer() { if (timer) { root.clearInterval(timer); timer = 0; } }
  function go(view) { close(); if (typeof root.goto === 'function') root.goto(view); }

  /* a crisis sentence never gets a study tip: it gets the help lines, with numbers that can be tapped */
  function crisis(body, text) {
    if (K.tcCrisis(text).level !== 'high') return false;
    body.textContent = '';
    var box = el('div', 'sk-crisis');
    box.setAttribute('role', 'alert');
    K.TC_CRISIS_REPLY.split('\n').forEach(function (line) { if (line.trim()) box.appendChild(el('p', null, line)); });
    var calls = el('div', 'sk-calls');
    [['۱۲۳', '123', 'اورژانس اجتماعی'], ['۱۴۸۰', '1480', 'صدای مشاور'], ['۱۱۵', '115', 'اورژانس']].forEach(function (n) {
      var a = el('a', 'sk-call', n[2] + ' ' + n[0]); a.href = 'tel:' + n[1]; calls.appendChild(a);
    });
    box.appendChild(calls); body.appendChild(box);
    return true;
  }

  function thought(body) {
    body.appendChild(el('p', 'sk-lead', 'همون‌طور که تو سرت می‌چرخه بنویسش. روی همین گوشی می‌مونه و ذخیره نمی‌شه.'));
    var input = el('textarea', 'sk-input'); input.rows = 3; input.maxLength = 300;
    input.placeholder = 'مثلاً: من هیچ‌وقت ریاضی یاد نمی‌گیرم';
    input.setAttribute('aria-label', 'فکری که اذیتت می‌کنه');
    var out = el('div', 'sk-out'); out.setAttribute('aria-live', 'polite');
    body.appendChild(input);
    body.appendChild(btn('sk-go', 'بررسیش کنیم', function () {
      var t = input.value.trim();
      if (t.length < 4) { input.focus(); return; }
      if (crisis(body, t)) return;
      var x = K.csTrapOf(t);
      out.textContent = '';
      out.appendChild(el('h4', null, 'شبیه «' + x.fa + '» است'));
      out.appendChild(el('p', null, x.why));
      out.appendChild(list(x.ask));
      out.appendChild(el('p', 'sk-fair', x.fair));
      out.appendChild(btn('sk-next', 'حالا یک قدم کوچیک', function () { open('focus'); }));
      try { out.scrollIntoView({ block: 'nearest' }); } catch (e) { /* older webviews */ }
    }));
    body.appendChild(out);
    input.focus({ preventScroll: true });
  }

  /* the ring is the one moving thing here: it fills while the student works; time comes from the clock, so it stays right in the background */
  function focusTool(body) {
    body.appendChild(el('p', 'sk-lead', 'گوشی رو کنار بذار و فقط یک کار مشخص انتخاب کن: یک تست، یک تعریف، یا یک مثال.'));
    var NS = 'http://www.w3.org/2000/svg', R = 54, C = 2 * Math.PI * R;
    var ring = el('div', 'sk-ring');
    var svg = doc.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 128 128'); svg.setAttribute('aria-hidden', 'true');
    var circle = function (cls) { var c = doc.createElementNS(NS, 'circle'); c.setAttribute('class', cls); c.setAttribute('cx', '64'); c.setAttribute('cy', '64'); c.setAttribute('r', String(R)); svg.appendChild(c); return c; };
    circle('sk-track'); var arc = circle('sk-arc');
    arc.style.strokeDasharray = String(C); arc.style.strokeDashoffset = String(C);
    var time = el('div', 'sk-time'); time.setAttribute('role', 'timer');
    ring.appendChild(svg); ring.appendChild(time); body.appendChild(ring);
    var note = el('p', 'sk-note'); note.setAttribute('aria-live', 'polite');
    var total = 5 * 60, end = 0;
    function paint(left) {
      time.textContent = fa(Math.floor(left / 60)) + ':' + fa(('0' + (left % 60)).slice(-2));
      arc.style.strokeDashoffset = String(C * (left / total));
    }
    function tick() {
      var left = Math.max(0, Math.round((end - Date.now()) / 1000));
      paint(left);
      if (left) return;
      stopTimer();
      note.textContent = total === 300 ? '۵ دقیقه تموم شد. می‌تونی بس کنی، یا همین‌طور ادامه بدی.' : 'یک جلسه‌ی کامل. ۵ دقیقه استراحت کن.';
      start.textContent = total === 300 ? '۲۵ دقیقه ادامه می‌دم' : 'یک جلسه‌ی دیگه';
      total = 25 * 60;
      try { if (root.navigator.vibrate) root.navigator.vibrate(180); } catch (e) { /* not supported */ }
    }
    var start = btn('sk-go', 'شروع می‌کنم', function () {
      if (timer) { stopTimer(); start.textContent = 'ادامه'; return; }
      var left = end && end > Date.now() ? Math.round((end - Date.now()) / 1000) : total;
      if (start.textContent === 'ادامه' && start.dataset.left) left = +start.dataset.left;
      end = Date.now() + left * 1000; note.textContent = ''; start.textContent = 'مکث';
      timer = root.setInterval(function () { start.dataset.left = String(Math.max(0, Math.round((end - Date.now()) / 1000))); tick(); }, 500);
      start.dataset.left = String(left); paint(left);
    });
    body.appendChild(start); body.appendChild(note); paint(total);
  }

  function comeback(body) {
    body.appendChild(el('p', 'sk-lead', 'همه گاهی عقب می‌افتن. همه‌ی عقب‌مونده‌ها رو روی فردا نریز.'));
    body.appendChild(el('h4', null, 'امروز فقط همین‌ها'));
    body.appendChild(list(['۲۵ دقیقه روی درسی که امتحانش نزدیک‌تره', '۲۵ دقیقه روی غلط‌های آخرت', '۵ دقیقه از حفظ بنویس چی یادت موند']));
    body.appendChild(el('p', 'sk-note', 'فردا برنامه‌ی عادی.'));
    body.appendChild(btn('sk-go', 'با غلط‌هام شروع می‌کنم', function () { go('practice'); }));
  }

  function howto(body) {
    var row = el('div', 'sk-chips'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'درس');
    var out = el('div', 'sk-out'); out.setAttribute('aria-live', 'polite');
    function show(name, chip) {
      var t = K.csNorm(name || '');
      var f = (t && K.CS_FAMILIES.filter(function (x) { return x.re.test(t); })[0]) || K.CS_GENERAL;
      Array.prototype.forEach.call(row.children, function (c) { c.setAttribute('aria-pressed', c === chip ? 'true' : 'false'); });
      out.textContent = ''; out.appendChild(el('h4', null, f.title)); out.appendChild(list(f.steps));
    }
    SUBJECTS.forEach(function (s) { var c = btn('sk-chip', s, function () { show(s, c); }); c.setAttribute('aria-pressed', 'false'); row.appendChild(c); });
    body.appendChild(row); body.appendChild(out); show('', null);
  }

  var TOOLS = { thought: thought, focus: focusTool, comeback: comeback, howto: howto };
  function open(k) {
    var sheet = doc.getElementById('skillModal'), body = doc.getElementById('skillBody'), title = doc.getElementById('skillTitle');
    if (!sheet || !body || !TOOLS[k]) return;
    stopTimer();
    if (!sheet.classList.contains('open')) lastFocus = doc.activeElement;
    title.textContent = TITLES[k]; body.textContent = '';
    sheet.classList.add('open'); sheet.dataset.tool = k;
    TOOLS[k](body);
  }
  function close() {
    var sheet = doc.getElementById('skillModal'); if (!sheet) return;
    stopTimer(); sheet.classList.remove('open');
    try { if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true }); } catch (e) { /* element gone */ }
  }
  doc.addEventListener('keydown', function (e) { var s = doc.getElementById('skillModal'); if (e.key === 'Escape' && s && s.classList.contains('open')) close(); });
  root.openSkill = open;
  root.closeSkill = close;
})(typeof window !== 'undefined' ? window : globalThis);
