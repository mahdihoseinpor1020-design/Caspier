/* کاسپیر — «پروندهٔ من» + grade/stream onboarding (online build only).
   • Inert unless CaspierAccount (account.js, online only) says the account is approved.
   • First open after admission: two big-button screens (پایه + رشته, then هدف). «بعداً» always works; a small home card nudges later.
   • «پروندهٔ من» card on the profile page: what Caspier knows and learned (grade/stream/goal, strengths/weak topics, mastery, study
     habits, mistakes, next week's plan, preferences) and the memory list the student can add to, correct, delete or wipe.
   • Everything is read from / written to the server (/api/profile*). DOM API only (no innerHTML): CSP / Trusted Types stay intact. */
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
  function msgOf(r, f) { return (r && r.body && typeof r.body.message === 'string' && r.body.message) || f; }
  function day(iso) { try { return new Date(iso).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Tehran' }); } catch (e) { return ''; } }
  function wday(iso) { try { return new Date(iso + 'T08:00:00Z').toLocaleDateString('fa-IR', { weekday: 'long', timeZone: 'Asia/Tehran' }); } catch (e) { return ''; } }
  function allowed() { return ACC.phase === 'user' && ACC.status === 'approved'; }

  var P = { data: null, at: 0, busy: false, shown: false };
  function load(force) {
    if (!allowed()) return Promise.resolve(null);
    if (!force && P.data && Date.now() - P.at < 30000) return Promise.resolve(P.data);
    P.at = Date.now();
    return ACC.request('GET', '/api/profile').then(function (r) {
      if (!r.ok) return null;
      P.data = r.body; paintCard(); paintHome();
      if (r.body.needsOnboarding && !P.shown) { P.shown = true; openOnboarding(); }
      return P.data;
    });
  }
  function afterChange() { load(true); try { if (root.CaspierData && root.CaspierData.reload) root.CaspierData.reload(); } catch (e) {} }

  /* ------------------------------------------------------------------ onboarding (1–2 screens, big buttons) */
  var OV = null;
  function closeOnboarding() { if (OV) { OV.remove(); OV = null; try { D.dispatchEvent(new root.CustomEvent('caspier:onboarding-closed')); } catch (e) {} } }
  function choice(label, on, active, just) { return el('button', { type: 'button', class: 'sp-choice' + (active ? ' on' : '') + (active && just ? ' sp-just' : ''), 'aria-pressed': active ? 'true' : 'false', on: { click: on } }, label); }
  function openOnboarding() {
    var d = P.data || {}, o = d.options || {}, cur = d.profile || {};
    var pick = { grade: cur.grade || null, stream: cur.stream || null, target: cur.target || null };
    closeOnboarding();
    OV = el('div', { class: 'sp-onb', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'spOnbH' });
    var box = el('div', { class: 'sp-onb-box' });
    OV.appendChild(box); D.body.appendChild(OV);
    var lastStep = 0;
    function fresh(n) { box.classList.toggle('sp-fresh', lastStep !== n); lastStep = n; }   /* stagger only when a step first appears */
    function step1() {
      clear(box); fresh(1);
      box.appendChild(el('h2', { id: 'spOnbH', text: 'بیا کاسپیر رو مال خودت کنیم ✨' }));
      box.appendChild(el('p', { class: 'sp-note', text: 'پایه و رشته‌ت رو بگو تا تمرین، آزمون و مربی فقط سراغ درس‌های خودت برن.' }));
      box.appendChild(el('div', { class: 'sp-label', text: 'پایه' }));
      var g = el('div', { class: 'sp-grid' });
      Object.keys(o.grades || {}).forEach(function (k) { g.appendChild(choice(o.grades[k], function () { pick.grade = +k; pick.last = 'g' + k; step1(); }, pick.grade === +k, pick.last === 'g' + k)); });
      box.appendChild(g);
      box.appendChild(el('div', { class: 'sp-label', text: 'رشته' }));
      var s = el('div', { class: 'sp-grid sp-grid3' });
      Object.keys(o.streams || {}).forEach(function (k) { s.appendChild(choice(o.streams[k], function () { pick.stream = k; pick.last = 's' + k; step1(); }, pick.stream === k, pick.last === 's' + k)); });
      box.appendChild(s);
      box.appendChild(el('button', { type: 'button', class: 'sp-primary', disabled: !(pick.grade && pick.stream), on: { click: function () { save({ grade: pick.grade, stream: pick.stream }, step2); } } }, 'ادامه'));
      box.appendChild(el('button', { type: 'button', class: 'sp-link', on: { click: skip } }, 'بعداً'));
    }
    function step2() {
      clear(box); fresh(2);
      var p = (P.data && P.data.profile) || {};
      box.appendChild(el('h2', { id: 'spOnbH', text: 'هدف اصلیت چیه؟' }));
      var t = el('div', { class: 'sp-grid sp-grid3' });
      Object.keys(o.targets || {}).forEach(function (k) { t.appendChild(choice(o.targets[k], function () { pick.target = k; pick.last = 't' + k; save({ target: k }, step2); }, (pick.target || p.target) === k, pick.last === 't' + k)); });
      box.appendChild(t);
      if (p.examDateISO) box.appendChild(el('p', { class: 'sp-note', text: '📅 تاریخ تقریبی آزمونت: ' + day(p.examDateISO) + ' — از «پروندهٔ من» یا هدف‌ها عوضش می‌کنی.' }));
      box.appendChild(el('button', { type: 'button', class: 'sp-primary', on: { click: function () { closeOnboarding(); toast('عالیه! از این به بعد همه‌چیز برای ' + ((P.data && P.data.label) || 'تو') + ' تنظیم شده 🎯', 3600); } } }, 'تمام'));
    }
    function save(body, next) {
      if (P.busy) return; P.busy = true;
      ACC.request('POST', '/api/profile/' + (cur.grade && cur.stream ? 'update' : 'onboarding'), body).then(function (r) {
        P.busy = false;
        if (!r.ok) { toast(msgOf(r, 'ذخیره نشد؛ دوباره امتحان کن.'), 3200); return; }
        cur = r.body.profile || cur; P.data = Object.assign({}, P.data, { profile: r.body.profile, label: r.body.label, onboarded: true, needsOnboarding: false });
        afterChange(); next();
      });
    }
    function skip() {
      ACC.request('POST', '/api/profile/onboarding', { skip: true }).then(function () { closeOnboarding(); load(true); });
    }
    step1();
  }
  root.openStudentOnboarding = function () { load(true).then(function () { openOnboarding(); }); };

  /* ------------------------------------------------------------------ home nudge */
  var HOME = null;
  function paintHome() {
    var d = P.data, host = D.querySelector('[data-view="home"] .view-inner');
    if (!host) return;
    if (!HOME || !HOME.isConnected) { HOME = el('section', { class: 'sp-home', hidden: true }); host.insertBefore(HOME, host.firstChild); }
    clear(HOME);
    if (!d || d.onboarded || !d.nudge) { HOME.hidden = true; return; }
    HOME.hidden = false;
    HOME.appendChild(el('div', null, el('b', { text: 'کاسپیر رو مال خودت کن' }), el('small', { text: 'پایه و رشته‌ت رو بگو تا فقط درس‌های خودت رو ببینی.' })));
    HOME.appendChild(el('button', { type: 'button', class: 'sp-primary sp-small', on: { click: openOnboarding } }, 'شروع'));
  }

  /* ------------------------------------------------------------------ «پروندهٔ من» card */
  var CARD = null;
  function ensureCard() {
    if (CARD && CARD.isConnected) return CARD;
    var grid = D.querySelector('.profile-grid'); if (!grid) return null;
    CARD = el('section', { class: 'ph-card cs-card sp-card', id: 'sp-file', 'aria-labelledby': 'spFileH', hidden: true });
    grid.insertBefore(CARD, grid.children[1] || null);
    return CARD;
  }
  function section(title) { return [el('h3', { class: 'sp-h', text: title }), el('div', { class: 'sp-sec' })]; }
  function chipRow(map, cur, on) {
    var r = el('div', { class: 'sp-chips' });
    Object.keys(map || {}).forEach(function (k) { r.appendChild(el('button', { type: 'button', class: 'sp-chip' + (cur === k ? ' on' : ''), 'aria-pressed': cur === k ? 'true' : 'false', on: { click: function () { on(k); } } }, map[k])); });
    return r;
  }
  function update(body, ok) {
    ACC.request('POST', '/api/profile/update', body).then(function (r) { if (!r.ok) { toast(msgOf(r, 'ذخیره نشد.'), 3000); return; } if (ok) toast(ok); afterChange(); });
  }
  function paintCard() {
    var c = ensureCard(); if (!c) return;
    var d = P.data; if (!d || !allowed()) { c.hidden = true; return; }
    c.hidden = false; clear(c);
    var o = d.options || {}, p = d.profile || {};
    c.appendChild(el('header', null, el('h2', { id: 'spFileH', text: 'پروندهٔ من' }),
      el('p', { class: 'sp-note', text: 'هر چیزی که کاسپیر درباره‌ی درس خوندنت می‌دونه و یاد گرفته، همین‌جاست؛ هر کدوم رو خواستی درست کن یا پاک کن.' })));
    /* who I am */
    var me = el('div', { class: 'sp-row' }, el('div', null, el('b', { text: d.label || 'پایه و رشته هنوز انتخاب نشده' }),
      p.examDateISO ? el('small', { text: 'آزمون: ' + day(p.examDateISO) + (p.examDateAuto ? ' (تقریبی)' : '') }) : null),
      el('button', { type: 'button', class: 'sp-chip', on: { click: openOnboarding } }, d.onboarded ? 'ویرایش' : 'انتخاب'));
    c.appendChild(me);
    var st = d.stats || {};
    c.appendChild(el('div', { class: 'sp-stats' },
      el('span', null, el('b', { text: fa(st.attempts || 0) }), el('small', { text: 'پاسخ' })),
      el('span', null, el('b', { text: st.accuracy == null ? '—' : fa(st.accuracy) + '٪' }), el('small', { text: 'دقت' })),
      el('span', null, el('b', { text: fa(st.streak || 0) }), el('small', { text: 'روز پیاپی' })),
      el('span', null, el('b', { text: fa(st.studyMinutes || 0) }), el('small', { text: 'دقیقه' }))));
    /* strengths / weak topics */
    var sw = section('قوت‌ها و جاهایی که کار می‌خواد');
    (d.weak || []).slice(0, 4).forEach(function (w) { sw[1].appendChild(el('div', { class: 'sp-item weak' }, el('span', { text: w.topic }), el('small', { text: fa(w.m) + '٪' + (w.open ? ' · ' + fa(w.open) + ' اشتباه باز' : '') }))); });
    (d.strong || []).slice(0, 3).forEach(function (w) { sw[1].appendChild(el('div', { class: 'sp-item strong' }, el('span', { text: w.topic }), el('small', { text: fa(w.m) + '٪' }))); });
    if (!(d.weak || []).length && !(d.strong || []).length) sw[1].appendChild(el('p', { class: 'sp-note', text: 'چند تا سؤال حل کن تا نقطه‌های قوت و ضعفت از جواب‌های خودت معلوم بشه.' }));
    c.appendChild(sw[0]); c.appendChild(sw[1]);
    /* mastery map */
    if ((d.mastery || []).length) {
      var mm = section('نقشهٔ تسلط');
      d.mastery.slice(0, 12).forEach(function (m) { mm[1].appendChild(el('div', { class: 'sp-bar', title: m.topic }, el('span', { text: m.topic }), el('i', { style: 'inline-size:' + Math.max(4, Math.min(100, m.m)) + '%' }), el('small', { text: fa(m.m) + '٪' }))); });
      c.appendChild(mm[0]); c.appendChild(mm[1]);
    }
    /* habits + plan (from the nightly learning) */
    var hb = section('عادت‌های درس خوندنت');
    var h = d.habits;
    if (h) {
      if (h.bestHours) hb[1].appendChild(el('div', { class: 'sp-item' }, el('span', { text: 'بهترین ساعت تمرکز' }), el('small', { text: 'از ' + fa(h.bestHours[0]) + ' تا ' + fa(h.bestHours[1]) })));
      if (h.sessionMin) hb[1].appendChild(el('div', { class: 'sp-item' }, el('span', { text: 'طول معمول هر جلسه' }), el('small', { text: fa(h.sessionMin) + ' دقیقه' })));
      hb[1].appendChild(el('div', { class: 'sp-item' }, el('span', { text: 'نظم دو هفتهٔ اخیر' }), el('small', { text: fa(h.active14 || 0) + ' روز از ۱۴ روز' })));
      if (d.srs && d.srs.fitted) hb[1].appendChild(el('div', { class: 'sp-item' }, el('span', { text: 'مرورها' }), el('small', { text: d.srs.factor < 0.95 ? 'کمی زودتر برات زمان‌بندی می‌شن' : d.srs.factor > 1.05 ? 'با فاصلهٔ بیشتری زمان‌بندی می‌شن' : 'با فاصلهٔ معمول' })));
    } else hb[1].appendChild(el('p', { class: 'sp-note', text: 'کاسپیر شب‌ها، وقتی سرورها خلوت‌ان، از تمرین‌هات یاد می‌گیره؛ اولین جمع‌بندی بعد از چند جلسه تمرین اینجا می‌آد.' }));
    c.appendChild(hb[0]); c.appendChild(hb[1]);
    if (d.plan && (d.plan.days || []).length) {
      var pl = section('برنامهٔ هفتهٔ بعد');
      var KIND = { learn: 'یادگیری', review: 'مرور', test: 'آزمونک', practice: 'تمرین', rest: 'استراحت' };
      d.plan.days.forEach(function (x) { pl[1].appendChild(el('div', { class: 'sp-item' }, el('span', { text: wday(x.day) }), el('small', { text: (KIND[x.kind] || '') + (x.topic ? ' · ' + x.topic : '') + ' · ' + fa(x.minutes) + ' دقیقه' }))); });
      c.appendChild(pl[0]); c.appendChild(pl[1]);
    }
    var mk = d.mistakes || {};
    if ((mk.recurring || []).length) {
      var ms = section('اشتباه‌های تکراری');
      mk.recurring.slice(0, 4).forEach(function (r) { ms[1].appendChild(el('div', { class: 'sp-item' }, el('span', { text: r.concept }), el('small', { text: fa(r.miss) + ' بار' }))); });
      c.appendChild(ms[0]); c.appendChild(ms[1]);
    }
    /* preferences */
    var pf = section('سلیقه‌ات');
    pf[1].appendChild(el('small', { class: 'sp-note', text: 'سبک توضیح' }));
    pf[1].appendChild(chipRow(o.styles, p.prefs && p.prefs.style, function (k) { update({ prefs: { style: k } }, 'ذخیره شد'); }));
    pf[1].appendChild(el('small', { class: 'sp-note', text: 'سرعت پیش رفتن' }));
    pf[1].appendChild(chipRow(o.paces, p.prefs && p.prefs.pace, function (k) { update({ prefs: { pace: k } }, 'ذخیره شد'); }));
    c.appendChild(pf[0]); c.appendChild(pf[1]);
    /* memory list */
    var mem = section('چیزهایی که کاسپیر یادش می‌مونه');
    var list = el('ul', { class: 'sp-mem', 'aria-label': 'یادداشت‌های حافظه' });
    (d.memory || []).slice().reverse().forEach(function (m) {
      var li = el('li', null, el('span', { class: 'sp-mem-t', text: m.text }), el('small', { text: ((o.memSources || {})[m.source] || '') }));
      li.appendChild(el('button', { type: 'button', class: 'sp-icon', 'aria-label': 'ویرایش', on: { click: function () {
        var t = root.prompt ? root.prompt('درستش کن:', m.text) : null; if (!t || t === m.text) return;
        ACC.request('POST', '/api/profile/memory/update', { id: m.id, text: t }).then(function (r) { if (!r.ok) toast(msgOf(r, 'ذخیره نشد.')); load(true); });
      } } }, '✎'));
      li.appendChild(el('button', { type: 'button', class: 'sp-icon', 'aria-label': 'پاک کردن', on: { click: function () {
        ACC.request('POST', '/api/profile/memory/delete', { id: m.id }).then(function () { load(true); });
      } } }, '✕'));
      list.appendChild(li);
    });
    if (!(d.memory || []).length) list.appendChild(el('li', { class: 'sp-note', text: 'هنوز چیزی ثبت نشده. هر چیزی که دوست داری کاسپیر بدونه بنویس.' }));
    mem[1].appendChild(list);
    var inp = el('input', { type: 'text', class: 'sp-input', maxlength: '200', placeholder: 'مثلاً: شب‌ها بهتر درس می‌خونم', 'aria-label': 'یادداشت تازه' });
    mem[1].appendChild(el('div', { class: 'sp-add' }, inp, el('button', { type: 'button', class: 'sp-chip', on: { click: function () {
      var t = String(inp.value || '').trim(); if (t.length < 2) return;
      ACC.request('POST', '/api/profile/memory', { text: t }).then(function (r) { if (!r.ok) { toast(msgOf(r, 'ذخیره نشد.')); return; } inp.value = ''; load(true); });
    } } }, 'اضافه کن')));
    mem[1].appendChild(el('button', { type: 'button', class: 'sp-link sp-danger', on: { click: function () {
      if (root.confirm && !root.confirm('همهٔ پرونده‌ات (پایه و رشته، چیزهایی که کاسپیر یاد گرفته و یادداشت‌ها) پاک بشه؟ پیشرفت درسی‌ات می‌مونه.')) return;
      ACC.request('POST', '/api/profile/erase', {}).then(function () { toast('پرونده‌ات پاک شد.'); P.shown = true; afterChange(); });
    } } }, 'پاک کردن کل پرونده'));
    c.appendChild(mem[0]); c.appendChild(mem[1]);
  }

  /* ------------------------------------------------------------------ wiring: when the account is ready, and when the profile page opens */
  (function wait(n) {
    if (allowed()) { load(false); return; }
    if (ACC.phase === 'loading' || n < 300) setTimeout(function () { wait(n + 1); }, 200);
  })(0);
  D.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-nav="profile"],[data-nav="home"]') : null;
    if (t) setTimeout(function () { load(false); }, 50);
  }, true);
  /* state() lets the first-run guide wait for this step: waiting = an approved account whose profile has not answered yet */
  var bootAt = Date.now();
  root.CaspierProfile = Object.freeze({ load: load, open: openOnboarding, state: function () {
    return { waiting: allowed() && !P.data && Date.now() - bootAt < 15000, open: !!OV };
  } });
})(typeof window !== 'undefined' ? window : this);
