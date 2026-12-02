/* v12.4 profile hub: one tidy, grouped settings page. Reuses the existing nodes (avatar, name, bio,
   goal rows, notes, export) so every existing handler keeps working; only the layout is rebuilt. */
(function (root) {
  'use strict';
  var D = root.document, S = root.Settings;
  if (!D || !S) return;
  var E = function (v) { return root.KSafe.esc(v); };
  function el(tag, cls, html) { var n = D.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; }

  function seg(key, opts) {
    return '<div class="ph-seg" role="radiogroup" data-seg="' + key + '">' + opts.map(function (o) {
      return '<button type="button" role="radio" data-v="' + o[0] + '" aria-checked="false">' + E(o[1]) + '</button>';
    }).join('') + '</div>';
  }
  function row(label, desc, control, extra) {
control = control.replace('class="ph-switch"', 'aria-label="' + E(label) + '" class="ph-switch"');
    return '<div class="ph-row' + (extra ? ' ' + extra : '') + '"><div class="ph-txt"><div class="ph-label">' + E(label) + '</div>' +
      (desc ? '<div class="ph-desc">' + E(desc) + '</div>' : '') + '</div><div class="ph-ctl">' + control + '</div></div>';
  }
  function sw(key) { return '<button type="button" class="ph-switch" role="switch" aria-checked="false" data-sw="' + key + '"><i></i></button>'; }
  function card(id, title, sub, body) {
    return '<section class="ph-card" id="ph-' + id + '"><header><h2>' + E(title) + '</h2>' + (sub ? '<p>' + E(sub) + '</p>' : '') + '</header>' + body + '</section>';
  }
  function swatches() {
    return '<div class="ph-swatches" role="radiogroup" data-seg="accent">' + [['blue', '#1657F5', 'آبی'], ['green', '#16A34A', 'سبز'], ['violet', '#7C3AED', 'بنفش'], ['teal', '#0D9488', 'فیروزه‌ای']].map(function (c) {
      return '<button type="button" role="radio" data-v="' + c[0] + '" aria-label="' + c[2] + '" aria-checked="false" style="--sw:' + c[1] + '"></button>';
    }).join('') + '</div>';
  }

  function build() {
    var grid = D.querySelector('.profile-grid');
    if (!grid || grid.getAttribute('data-hub')) return;
    var hero = D.querySelector('.profile-hero'), heroWrap = hero && hero.parentNode;
    var bio = D.getElementById('profileBio'), notes = D.getElementById('savedNotes'), exportArea = D.getElementById('exportArea');
    if (!hero || !bio || !notes) return;
    grid.setAttribute('data-hub', '1');

    /* hero: avatar + name + bio + photo buttons in one card */
    var heroBody = el('div', 'ph-hero-body');
    var bioWrap = el('label', 'ph-bio'); bioWrap.setAttribute('for', 'profileBio');
    bioWrap.appendChild(el('span', '', 'یک جمله درباره‌ی هدفت')); bioWrap.appendChild(bio);
    var photoRow = el('div', 'ph-photo', '<button type="button" class="ph-btn" data-ph-photo>تغییر عکس</button><button type="button" class="ph-btn ghost" data-refined="remove-avatar">حذف عکس</button>');
    heroBody.appendChild(bioWrap); heroBody.appendChild(photoRow);
    hero.classList.add('ph-hero'); hero.appendChild(heroBody);

    var study = card('study', 'مطالعه و هدف', 'برنامهٔ روزانه و رفتار تمرین‌ها',
      row('هدف آزمون', 'درس و تاریخ آزمون', '<button type="button" class="ph-link" data-on-click="openExamGoalPrompt()"><span id="profileGoalSubject">آزمون</span><b id="profileGoalDays">تنظیم نشده</b></button>') +
      row('هدف روزانه', 'دقیقه‌ی مطالعه در روز', '<div class="ph-step"><button type="button" data-step="-5" aria-label="کمتر">−</button><output id="phGoal">۳۰</output><button type="button" data-step="5" aria-label="بیشتر">+</button></div>') +
      row('سبک پاسخ کاسپیر', null, seg('answerStyle', [['short', 'کوتاه'], ['balanced', 'متعادل'], ['deep', 'مفصل']])) +
      row('بُر زدن گزینه‌ها', 'ترتیب گزینه‌ها هر بار عوض می‌شود', sw('shuffleOptions')) +
      row('پرسیدن میزان اطمینان', 'بعد از هر پاسخ', sw('askConfidence')) +
      row('نمایش استدلال', 'توضیح پاسخ درست بعد از ثبت', sw('showReasoning')) +
      row('رفتن خودکار به سؤال بعد', null, sw('autoAdvance')) +
      row('مرور فاصله‌دار', 'سؤال‌های ضعیف‌تر زودتر برمی‌گردند', sw('spacedRepetition')) +
      row('زمان‌سنج سؤال', null, sw('showTimer')));

    var look = card('look', 'ظاهر', 'تم، رنگ و خوانایی',
      row('تم', null, seg('theme', [['light', 'روشن'], ['dark', 'تاریک'], ['auto', 'خودکار']])) +
      row('رنگ اصلی', null, swatches()) +
      row('اندازه‌ی نوشته', null, seg('fontSize', [['sm', 'کوچک'], ['md', 'معمولی'], ['lg', 'بزرگ'], ['xl', 'خیلی بزرگ']])) +
      row('چیدمان', null, seg('density', [['compact', 'فشرده'], ['comfy', 'معمولی'], ['roomy', 'باز']])) +
      row('اعداد', null, seg('numerals', [['fa', '۱۲۳'], ['en', '123']])) +
      row('کنتراست', null, seg('contrast', [['normal', 'عادی'], ['soft', 'نرم']])));

    var motion = card('motion', 'حرکت و کارایی', 'برای دستگاه کند «سبک» را انتخاب کن؛ در حالت خودکار دستگاه ضعیف به‌طور خودکار سبک می‌شود',
      row('حرکت‌ها', null, seg('motion', [['full', 'کامل'], ['auto', 'خودکار'], ['still', 'بدون حرکت']])) +
      row('کیفیت اجرا', 'سبک: بدون محو شدگی و انیمیشن سنگین', seg('performance', [['full', 'کامل'], ['auto', 'خودکار'], ['lite', 'سبک']])) +
      row('صدای آلارم تایمر', 'وقتی تایمر تمام شد زنگ می‌زند', sw('timerAlarm')) + row('صدای محیط', null, sw('sound')) + row('لرزش', null, sw('haptics')));

    var memory = card('memory', 'حافظه‌ی یادگیری', 'همه‌چیز فقط روی همین دستگاه می‌ماند',
      '<div class="ph-list"><button type="button" data-on-click="openMemory(\'stable\')"><span>پروفایل ثابت</span><i>›</i></button>' +
      '<button type="button" data-on-click="openMemory(\'state\')"><span>وضعیت یادگیری فعلی</span><i>›</i></button>' +
      '<button type="button" data-on-click="openMemory(\'recent\')"><span>تاریخچه‌ی اخیر</span><i>›</i></button></div>');

    var book = el('section', 'ph-card'); book.id = 'ph-book';
    book.innerHTML = '<header><h2>دفترچه و داده‌ها</h2><p>یادداشت‌ها و نسخهٔ پشتیبان</p></header><div class="ph-actions"><button type="button" class="ph-btn" data-refined="note">یادداشت تازه</button><button type="button" class="ph-btn ghost" data-refined="export">نسخه‌ی قابل‌کپی از داده‌ها</button></div>';
    if (exportArea) book.appendChild(exportArea); book.appendChild(notes);

    var acct = card('acct', 'حساب و راهنما', null,
      '<div class="ph-list"><button type="button" data-on-click="openPremium(null)"><span>پلن رایگان <small>دسترسی پایه به تمرین و کاسپیر</small></span><b>ارتقا</b></button>' +
      '<button type="button" data-on-click="replayOnboarding()"><span>دیدن دوباره‌ی راهنما <small>معرفی کوتاه امکانات</small></span><i>›</i></button></div>' +
      row('زبان', null, '<span class="ph-val">فارسی</span>') +
      '<div class="ph-actions"><button type="button" class="ph-btn danger" data-ph-reset>بازگردانی همه‌ی تنظیمات</button></div>');

    var cols = el('div', 'ph-cols'), left = el('div', 'ph-col'), right = el('div', 'ph-col');
    left.innerHTML = look + motion + acct;
    /* study/memory use markup strings, the notebook keeps the live nodes */
    right.innerHTML = study + memory; right.appendChild(book);
    cols.appendChild(right); cols.appendChild(left);

    /* clear everything but the hero, then add the new layout */
    Array.prototype.slice.call(grid.children).forEach(function (c) { if (c !== heroWrap) grid.removeChild(c); });
    grid.appendChild(cols);
    var beta = el('p', 'ph-beta', 'نسخه‌ی بتا — خانه، تمرین، کاسپیر، آزمایشگاه اشتباهات و پیشرفت روی داده‌ی واقعی‌ات کار می‌کنند. برنامه‌ی مطالعه، شبیه‌سازی آزمون و حالت المپیاد هنوز نمایشی‌اند.');
    grid.appendChild(beta);
    wire(grid); sync();
    try { if (root.loadHome && root.renderProfile) root.loadHome().then(root.renderProfile); } catch (e) {}
  }

  function sync() {
    D.querySelectorAll('.ph-seg,.ph-swatches').forEach(function (g) {
      var cur = S.get(g.getAttribute('data-seg'));
      g.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-checked', b.getAttribute('data-v') === cur ? 'true' : 'false'); });
    });
    D.querySelectorAll('.ph-switch').forEach(function (b) { b.setAttribute('aria-checked', S.get(b.getAttribute('data-sw')) ? 'true' : 'false'); });
    var g = D.getElementById('phGoal'); if (g) g.textContent = String(S.get('dailyGoal')).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[d]; });
  }
  function wire(grid) {
    grid.addEventListener('click', function (e) {
      var t = e.target, b;
      if ((b = t.closest('[data-seg] button'))) { S.set(b.parentNode.getAttribute('data-seg'), b.getAttribute('data-v')); sync(); return; }
      if ((b = t.closest('.ph-switch'))) { var k = b.getAttribute('data-sw'); S.set(k, !S.get(k)); sync(); return; }
      if ((b = t.closest('[data-step]'))) { var v = Math.min(180, Math.max(10, (+S.get('dailyGoal') || 30) + (+b.getAttribute('data-step')))); S.set('dailyGoal', v); if (root.adjustGoal) try { root.adjustGoal(v - root.goalTarget()); } catch (x) {} sync(); return; }
      if (t.closest('[data-ph-photo]')) { var f = D.getElementById('avatarFile'); if (f) f.click(); return; }
      if ((b = t.closest('[data-ph-reset]'))) {
        if (b.getAttribute('data-armed') !== '1') { b.setAttribute('data-armed', '1'); b.textContent = 'برای تأیید دوباره بزن'; root.setTimeout(function () { b.removeAttribute('data-armed'); b.textContent = 'بازگردانی همه‌ی تنظیمات'; }, 3500); return; }
        b.removeAttribute('data-armed'); b.textContent = 'بازگردانی همه‌ی تنظیمات'; S.reset(); sync();
        if (root.showToast) root.showToast('تنظیمات به حالت اول برگشت. داده‌های یادگیری دست‌نخورده ماند.', 2600);
      }
    });
    S.onChange(sync);
  }

  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', build); else build();
})(window);
