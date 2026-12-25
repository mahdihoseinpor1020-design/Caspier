/* ============================================================================
   کاسپیر — FIRST-RUN GUIDE  (v17)

   The first time a student opens each main section (home, practice, assistant, progress, profile) a short guided tour
   spotlights one element at a time: the page dims, the element stays lit, and a small card says what tapping it does
   («اینو بزن تا …»). «بعدی» moves on, «رد کردن» (or Esc) ends the tour of that section.

   • Progress is kept per ACCOUNT: locally (CaspierStore key `tour`, wiped on sign-out / account switch) and on the server
     (POST /api/learn/ui {tourDone} / {tourReset}); a new device learns it from GET /api/learn/ui before any tour starts.
   • «دیدن دوباره‌ی راهنما» in the profile clears it and starts the guide of the open section again.
   • Accessible: role=dialog with a live text, focus moves to «بعدی» and stays inside the card, Esc skips, everything has
     44 px tap targets. Respects prefers-reduced-motion / the app's still mode (no movement, instant scroll).
   • Never starts while another layer is open (welcome, a sheet, a question, voice); waits and tries again.
   Classic script, ES5, no libraries, no innerHTML.
   ========================================================================== */
(function (root) {
  'use strict';
  var doc = root.document; if (!doc) return;
  var SECTIONS = ['home', 'practice', 'coach', 'progress', 'profile'];
  var STEPS = {
    home: [
      { sel: '#homeComposerInput', text: 'هر سؤالی داری اینجا بنویس تا کاسپیر همون لحظه جوابت رو بده.' },
      { sel: '[data-view="home"] .composer-mic', text: 'اینو بزن تا سؤالت رو با صدا بپرسی.' },
      { sel: '.mx-more-btn[data-mx="home"]', text: 'اینو بزن تا ابزارهای بیشتر مثل برنامه‌ی مطالعه و مرور اشتباه‌ها باز بشه.' },
      { sel: '.nav-item[data-nav="practice"], [data-dock="practice"]', text: 'اینو بزن تا بری سراغ تمرین و آزمون.' },
      { sel: '.nav-item[data-nav="coach"], [data-dock="coach"]', text: 'اینو بزن تا با کاسپیر گفتگو کنی؛ گفتگوهات توی حساب خودت می‌مونه.' }
    ],
    practice: [
      { sel: '[data-view="practice"] .mode-card.featured', text: 'اینو بزن تا تمرین هوشمند شروع بشه؛ کاسپیر خودش بهترین سؤال‌ها رو برات می‌چینه.' },
      { sel: '#examSimCard', text: 'اینو بزن تا یه آزمون زمان‌دار مثل کنکور بدی.' },
      { sel: '.mx-more-btn[data-mx="practice"]', text: 'اینو بزن تا حالت‌های دیگه‌ی تمرین رو ببینی.' }
    ],
    coach: [
      { sel: '#coachTextInput', text: 'سؤالت رو اینجا بنویس و بفرست.' },
      { sel: '[data-view="coach"] .composer-mic', text: 'اینو بزن تا با صدا و زنده با کاسپیر حرف بزنی.' },
      { sel: '[data-view="coach"] [data-act="coach-history"]', text: 'اینو بزن تا گفتگوهای قبلیت رو ببینی و ادامه بدی.' },
      { sel: '[data-view="coach"] .coach-chips', text: 'یکی از این‌ها رو بزن تا کاسپیر توضیح بده، ازت سؤال بپرسه یا برات برنامه بچینه.' }
    ],
    progress: [
      { sel: '#atlasHero', text: 'خلاصه‌ی پیشرفتت اینجاست و با هر تمرین به‌روز می‌شه.' },
      { sel: '#atlasNext', text: 'اینجا کاسپیر می‌گه قدم بعدیت چیه.' },
      { sel: '.mx-more-btn[data-mx="progress"]', text: 'اینو بزن تا نمودار و نقشه‌ی تسلطت رو ببینی.' }
    ],
    profile: [
      { sel: '#ph-premium, [data-view="profile"] .profile-hero', text: 'اشتراک و نشان‌هات اینجاست.' },
      { sel: '#ph-settings', text: 'تنظیمات ساده‌ی برنامه اینجاست: ظاهر، اندازه‌ی نوشته و اعلان‌ها.' },
      { sel: '#ph-guide', text: 'هر وقت خواستی اینو بزن تا این راهنما دوباره نشون داده بشه.' }
    ]
  };
  /* bump TOUR_V to show the guide again to everyone (existing accounts too): progress of an older version is ignored */
  var TOUR_V = 1;
  var BLOCKERS = '.sp-onb, .exh.open, .onboarding-overlay.open, .modal-overlay.open, .ac-overlay, .cvl, .kdlg, #toolsScreen.open, .ks-sheet.open, .acc-sheet.open';

  function fa(n) { return String(n).replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[+d]; }); }
  function still() {
    try { if (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) return true; } catch (e) {}
    return !!(doc.body && doc.body.classList.contains('motion-still'));
  }
  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4) return false;
    var cs = root.getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity !== 0;
  }
  function pick(sel) { var all = doc.querySelectorAll(sel); for (var i = 0; i < all.length; i++) if (visible(all[i])) return all[i]; return null; }

  /* ------------------------------------------------------------------ progress (local + server) */
  var done = {}, serverKnown = false, serverAsked = false;
  function store() { return root.CaspierStore; }
  function loadLocal() { try { var t = store() && store().load('tour'); if (t && t.v === TOUR_V && Array.isArray(t.done)) t.done.forEach(function (s) { done[s] = 1; }); } catch (e) {} }
  function saveLocal() { try { if (store()) { var k = store(); k.save('tour', { v: TOUR_V, done: Object.keys(done), at: Date.now() }); } } catch (e) {} }
  function account() { var a = root.CaspierAccount; return a && a.phase === 'user' && a.request ? a : null; }
  function online() { return !!root.CaspierAccount; }
  function askServer() {
    if (serverAsked) return; var a = account(); if (!a) return;
    serverAsked = true;
    a.request('GET', '/api/learn/ui', undefined, 6000).then(function (r) {
      if (r.ok && r.body && r.body.ui && r.body.ui.tour && Array.isArray(r.body.ui.tour.done) && (r.body.ui.tour.v || 0) === TOUR_V) {
        r.body.ui.tour.done.forEach(function (s) { if (SECTIONS.indexOf(s) >= 0) done[s] = 1; });
        saveLocal();
      }
      serverKnown = true;
    }, function () { serverKnown = true; });
    setTimeout(function () { serverKnown = true; }, 4000);     // a slow network never blocks the guide for long
  }
  function markDone(sec) {
    if (done[sec]) return; done[sec] = 1; saveLocal();
    var a = account(); if (a) a.request('POST', '/api/learn/ui', { tourDone: sec, tourV: TOUR_V }, 8000);
  }

  /* ------------------------------------------------------------------ overlay */
  var ui = null, run = null, lastFocus = null;
  function el(tag, cls, attrs) { var e = doc.createElement(tag); if (cls) e.className = cls; if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); }); return e; }
  function build() {
    if (ui) return ui;
    var wrap = el('div', 'ctour', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ctourText', 'aria-describedby': 'ctourCount' });
    var hole = el('div', 'ctour-hole', { 'aria-hidden': 'true' });
    var tip = el('div', 'ctour-tip');
    var text = el('p', 'ctour-text', { id: 'ctourText', 'aria-live': 'polite' });
    var foot = el('div', 'ctour-foot');
    var count = el('span', 'ctour-count', { id: 'ctourCount' });
    var skip = el('button', 'ctour-btn ctour-skip', { type: 'button' }); skip.textContent = 'رد کردن';
    var next = el('button', 'ctour-btn ctour-next', { type: 'button' }); next.textContent = 'بعدی';
    foot.appendChild(count); foot.appendChild(skip); foot.appendChild(next);
    tip.appendChild(text); tip.appendChild(foot);
    wrap.appendChild(hole); wrap.appendChild(tip);
    skip.addEventListener('click', function () { finish(); });
    next.addEventListener('click', function () { step(1); });
    wrap.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); finish(); return; }
      if (e.key === 'Tab') { e.preventDefault(); (doc.activeElement === next ? skip : next).focus(); }
    });
    wrap.addEventListener('click', function (e) { if (e.target === wrap) e.stopPropagation(); });
    ui = { wrap: wrap, hole: hole, tip: tip, text: text, count: count, next: next, skip: skip };
    return ui;
  }
  function place() {
    if (!run || !ui) return;
    var t = run.target; if (!t || !doc.body.contains(t)) return;
    var r = t.getBoundingClientRect(), pad = 6, vw = root.innerWidth, vh = root.innerHeight;
    var x = Math.max(4, r.left - pad), y = Math.max(4, r.top - pad), w = Math.min(vw - 8, r.width + pad * 2), h = Math.min(vh - 8, r.height + pad * 2);
    var hs = ui.hole.style; hs.left = x + 'px'; hs.top = y + 'px'; hs.width = w + 'px'; hs.height = h + 'px';
    var tw = Math.min(320, vw - 24), ts = ui.tip.style; ts.width = tw + 'px';
    var th = ui.tip.offsetHeight || 120;
    var below = y + h + 12, above = y - 12 - th;
    var top = below + th < vh - 8 ? below : above > 8 ? above : Math.max(8, vh - th - 8);
    var cx = x + w / 2 - tw / 2; ts.left = Math.max(12, Math.min(vw - tw - 12, cx)) + 'px'; ts.top = top + 'px';
  }
  function show() {
    var s = run.steps[run.i];
    run.target = pick(s.sel);
    if (!run.target) { step(1); return; }
    try { run.target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: still() ? 'auto' : 'smooth' }); } catch (e) { try { run.target.scrollIntoView(); } catch (x) {} }
    ui.text.textContent = s.text;
    ui.count.textContent = fa(run.i + 1) + ' از ' + fa(run.steps.length);
    ui.next.textContent = run.i === run.steps.length - 1 ? 'فهمیدم' : 'بعدی';
    place(); setTimeout(place, still() ? 0 : 380);
    try { ui.next.focus({ preventScroll: true }); } catch (e) { ui.next.focus(); }
  }
  function step(d) {
    if (!run) return;
    run.i += d;
    if (run.i >= run.steps.length) { finish(); return; }
    show();
  }
  function start(sec) {
    if (run) return false;
    var steps = (STEPS[sec] || []).filter(function (s) { return !!pick(s.sel); });
    if (!steps.length) { markDone(sec); return false; }
    build(); run = { sec: sec, steps: steps, i: 0, target: null };
    lastFocus = doc.activeElement;
    ui.wrap.classList.toggle('is-still', still());
    doc.body.appendChild(ui.wrap); doc.body.classList.add('ctour-on');
    show();
    return true;
  }
  /* take the overlay away without marking the section seen (the student navigated somewhere else: show it next time) */
  function dismiss() {
    var sec = run && run.sec; run = null;
    if (ui && ui.wrap.parentNode) ui.wrap.parentNode.removeChild(ui.wrap);
    doc.body.classList.remove('ctour-on');
    return sec;
  }
  function finish() {
    if (!run) return;
    var sec = dismiss();
    markDone(sec);
    try { if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true }); } catch (e) {}
  }

  /* ------------------------------------------------------------------ when to start */
  var waitT = 0, tries = 0;
  function current() { var v = doc.body && doc.body.dataset.view; return SECTIONS.indexOf(v) >= 0 ? v : (doc.querySelector('.view.active[data-view="home"]') ? 'home' : ''); }
  function consider() {
    clearTimeout(waitT); tries = 0; waitT = setTimeout(attempt, 900);
  }
  function attempt() {
    var sec = current(); if (!sec || done[sec] || run) return;
    if (online() && !serverKnown) { askServer(); if (tries++ < 20) { waitT = setTimeout(attempt, 600); return; } serverKnown = true; }
    if (done[sec]) return;
    var prof = root.CaspierProfile && root.CaspierProfile.state ? root.CaspierProfile.state() : null;
    if (prof && prof.waiting && tries++ < 25) { waitT = setTimeout(attempt, 600); return; }      // the grade/stream step decides first
    if (doc.querySelector('.sp-onb')) { waitT = setTimeout(attempt, 1200); return; }               // onboarding open: wait as long as it takes
    if (doc.querySelector(BLOCKERS) || doc.hidden) { if (tries++ < 120) waitT = setTimeout(attempt, 1000); return; }
    start(sec);
  }
  function replay() {
    done = {}; saveLocal();
    var a = account(); if (a) a.request('POST', '/api/learn/ui', { tourReset: true, tourV: TOUR_V }, 8000);
    if (run) finish(); done = {}; saveLocal();
    setTimeout(function () { var sec = current(); if (sec) start(sec); }, 250);
  }

  /* «دیدن دوباره‌ی راهنما»: its own small card under the profile settings (never inside them: that card stays exactly five rows) */
  function addReplayEntry() {
    if (doc.getElementById('ph-guide')) return;
    var host = doc.querySelector('[data-view="profile"] .view-inner'); if (!host) return;
    var card = el('section', 'panel ctour-replay', { id: 'ph-guide', 'aria-label': 'راهنما' });
    var b = el('button', 'btn btn-ghost btn-block ctour-replay-btn', { type: 'button' });
    b.textContent = 'دیدن دوباره‌ی راهنما';
    b.addEventListener('click', function () { if (typeof root.goto === 'function') root.goto('home'); replay(); });
    card.appendChild(b); host.appendChild(card);
  }
  /* «راهنما» inside «بیشتر» on home (ux-minimal.js builds #mx-home); added once, re-checked when the view changes */
  function addMoreEntry() {
    var box = doc.getElementById('mx-home'); if (!box || doc.getElementById('mx-guide')) return;
    var b = el('button', 'btn btn-ghost btn-block ctour-replay-btn', { type: 'button', id: 'mx-guide' });
    b.textContent = 'راهنما';
    b.addEventListener('click', function () { replay(); });
    box.appendChild(b);
  }

  function boot() {
    loadLocal(); addReplayEntry(); addMoreEntry(); setTimeout(addMoreEntry, 1500);
    doc.addEventListener('caspier:onboarding-closed', function () { if (!run) consider(); });
    try { new root.MutationObserver(function () { addMoreEntry(); if (run && current() !== run.sec) dismiss(); if (!run) consider(); else place(); }).observe(doc.body, { attributes: true, attributeFilter: ['data-view'] }); } catch (e) {}
    root.addEventListener('resize', place); root.addEventListener('scroll', place, true);
    try { if (root.CaspierAccount && root.CaspierAccount.onChange) root.CaspierAccount.onChange(function () { if (!run) consider(); }); } catch (e) {}
    consider();
  }
  root.CaspierTour = {
    start: function (sec) { return start(sec || current()); },
    replay: replay,
    get active() { return run ? run.sec : null; },
    done: function () { return Object.keys(done); },
    sections: SECTIONS.slice()
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot); else setTimeout(boot, 0);
})(typeof window !== 'undefined' ? window : this);
