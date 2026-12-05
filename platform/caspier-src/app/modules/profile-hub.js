/* v12.4 profile hub (v16: one simple settings card). Reuses the existing nodes (avatar, name, bio,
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
  var GFX_DESC = '«خودکار» یعنی کاسپیر خودش با گوشیت جور می‌شه. «سبک» یعنی افکت کمتر و باتری بیشتر.';
  function build() {
    var grid = D.querySelector('.profile-grid');
    if (!grid || grid.getAttribute('data-hub')) return;
    var hero = D.querySelector('.profile-hero'), heroWrap = hero && hero.parentNode;
    var bio = D.getElementById('profileBio'), notes = D.getElementById('savedNotes');
    if (!hero || !bio || !notes) return;
    grid.setAttribute('data-hub', '1');

    /* hero: avatar + name + bio + photo buttons in one card */
    var heroBody = el('div', 'ph-hero-body');
    var bioWrap = el('label', 'ph-bio'); bioWrap.setAttribute('for', 'profileBio');
    bioWrap.appendChild(el('span', '', 'یک جمله درباره‌ی هدفت')); bioWrap.appendChild(bio);
    var photoRow = el('div', 'ph-photo', '<button type="button" class="ph-btn" data-ph-photo>تغییر عکس</button><button type="button" class="ph-btn ghost" data-refined="remove-avatar">حذف عکس</button>');
    heroBody.appendChild(bioWrap); heroBody.appendChild(photoRow);
    hero.classList.add('ph-hero'); hero.appendChild(heroBody);

    /* v16 «simple settings»: ONE card with the essentials, big tap targets, no nested menus. Everything that used to sit here
       (answer style, practice switches, colours, density, numerals, contrast, motion, sound, vibration, data export, reset…) now keeps
       its sensible default (settings.js DEFAULTS); the account card (account.js) holds sign-out, privacy and account deletion. */
    var settingsCard = card('settings', 'تنظیمات', 'فقط چیزهای لازم؛ بقیه رو کاسپیر خودش درست تنظیم کرده.',
      row('هدف آزمون', 'درس و تاریخ آزمونت', '<button type="button" class="ph-link" data-on-click="openExamGoalPrompt()"><span id="profileGoalSubject">آزمون</span><b id="profileGoalDays">تنظیم نشده</b></button>') +
      row('ظاهر', null, seg('theme', [['auto', 'خودکار'], ['light', 'روشن'], ['dark', 'تاریک']])) +
      row('اندازه‌ی نوشته', null, seg('fontSize', [['sm', 'کوچک'], ['md', 'معمولی'], ['lg', 'بزرگ'], ['xl', 'خیلی بزرگ']])) +
      row('گرافیک', GFX_DESC, seg('performance', [['auto', 'خودکار'], ['lite', 'سبک']]), 'ph-gfx') +
      row('اعلان‌ها', 'وقتی به هدف روزانه‌ات رسیدی خبرت می‌کنیم', sw('notifyGoalMet')) +
      '<div class="ph-list"><button type="button" data-on-click="openMemory(\'stable\')"><span>چیزهایی که کاسپیر ازت یادشه <small>خلاصه‌ی چیزهایی که از درس‌خوندنت فهمیده</small></span><i>›</i></button>' +
      '<button type="button" data-act="memory-forget"><span>پاک کردن گفتگوها و حافظه <small>فقط از روی همین گوشی</small></span><i>›</i></button>' +
      '<button type="button" data-on-click="replayOnboarding()"><span>دیدن دوباره‌ی راهنما <small>معرفی کوتاه کاسپیر</small></span><i>›</i></button></div>');

    var book = el('section', 'ph-card'); book.id = 'ph-book';
    book.innerHTML = '<header><h2>دفترچه</h2><p>یادداشت‌های کوتاهت</p></header><div class="ph-actions"><button type="button" class="ph-btn" data-refined="note">یادداشت تازه</button></div>';
    book.appendChild(notes);

    var cols = el('div', 'ph-cols'), left = el('div', 'ph-col'), right = el('div', 'ph-col');
    left.innerHTML = settingsCard;
    right.appendChild(book);
    cols.appendChild(left); cols.appendChild(right);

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
    var gd = D.querySelector('#ph-settings .ph-gfx .ph-desc');
    if (gd) {
      var now = S.get('performance') === 'lite' ? '' : ({ full: 'کامل', mid: 'متوسط', lite: 'سبک' })[D.documentElement.getAttribute('data-perf')] || '';
      gd.textContent = GFX_DESC + (now ? ' الان: «' + now + '».' : '');
    }
  }
  function wire(grid) {
    grid.addEventListener('click', function (e) {
      var t = e.target, b;
      if ((b = t.closest('[data-seg] button'))) { S.set(b.parentNode.getAttribute('data-seg'), b.getAttribute('data-v')); sync(); return; }
      if ((b = t.closest('.ph-switch'))) { var k = b.getAttribute('data-sw'); S.set(k, !S.get(k)); sync(); return; }
      if (t.closest('[data-ph-photo]')) { var f = D.getElementById('avatarFile'); if (f) f.click(); return; }
    });
    S.onChange(sync);
  }

  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', build); else build();
})(window);
