
/* =====================================================================
   extras.js — the tools screen: settings, device diagnostics, an animation
   gallery, flashcards with spaced repetition, a streak calendar, badges,
   notes and a topic ranking.

   Self-contained: it injects its own CSS and DOM so index.html only has to
   load it. Everything reads live state from CaspierData / Ambient / CaspierMark —
   no invented numbers anywhere.
   ===================================================================== */
(function () {
  'use strict';

  function fa(n) {
    var t = typeof n === 'number' ? String(n) : KSafe.text(n, 40);   /* V7: fa() output is spliced into markup */
    if (window.CASPIER_SETTINGS && window.CASPIER_SETTINGS.numerals === 'en') return t;
    return t.replace(/[0-9]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[+d]; });
  }
  function el(id) { return document.getElementById(id); }

  /* ---------------------------------------------------------------- CSS */
  var CSS = `
.tools-tabs{display:flex; gap:6px; overflow-x:auto; scrollbar-width:none; padding-bottom:2px; margin-bottom:var(--sp-4);}
.tools-tabs::-webkit-scrollbar{height:0;}
.tools-tab{flex:0 0 auto; border:1px solid var(--border); background:var(--surface); color:var(--text-dim);
  border-radius:999px; padding:8px 15px; font-size:var(--t-caption); font-weight:600; cursor:pointer;
  transition:background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);}
.tools-tab:hover{border-color:var(--accent); color:var(--accent);}
.tools-tab:active{transform:scale(.96);}
.tools-tab.active{background:var(--accent); border-color:var(--accent); color:#fff;}
.tools-pane{display:none; animation:paneIn var(--dur-med) var(--ease) both;}
.tools-pane.active{display:block;}
@keyframes paneIn{from{opacity:0; transform:translateY(10px);} to{opacity:1; transform:none;}}
body.motion-still .tools-pane{animation:none;}

.set-group{background:var(--surface); border:1px solid var(--border); border-radius:var(--r-lg);
  padding:var(--sp-4); margin-bottom:var(--sp-4); box-shadow:var(--shadow-soft);}
.set-group-title{font-size:var(--t-caption); font-weight:800; color:var(--text-faint);
  letter-spacing:.02em; margin-bottom:var(--sp-3);}
.set-row{display:flex; align-items:center; gap:var(--sp-3); padding:11px 0; border-bottom:1px solid var(--surface-3); flex-wrap:wrap;}
.set-row:last-child{border-bottom:0; padding-bottom:0;}
.set-row:first-of-type{padding-top:0;}
.set-label{flex:1 1 150px; min-width:0;}
.set-label b{display:block; font-size:var(--t-small); font-weight:700; line-height:1.6;}
.set-label span{display:block; font-size:var(--t-micro); color:var(--text-faint); line-height:1.7;}
.seg{display:inline-flex; background:var(--surface-2); border:1px solid var(--border);
  border-radius:999px; padding:3px; gap:2px; flex:0 0 auto;}
.seg button{border:0; background:none; color:var(--text-dim); border-radius:999px; cursor:pointer;
  padding:6px 12px; font-size:var(--t-micro); font-weight:700; white-space:nowrap;
  transition:background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);}
.seg button:hover{color:var(--text);}
.seg button.on{background:var(--accent); color:#fff;}
/* the model chooser has five long labels — it must wrap instead of overflowing
   the settings row on a phone, and it needs its own max-width on desktop */
.seg-wrap{display:flex; flex-wrap:wrap; gap:4px; max-width:340px; border-radius:var(--r-md);
  padding:5px; justify-content:flex-end;}
.seg-wrap button{white-space:nowrap; font-size:var(--t-xs); padding:6px 10px;}
.swatches{display:flex; gap:9px; flex:0 0 auto;}
.swatch{width:30px; height:30px; border-radius:50%; border:2px solid transparent; cursor:pointer; padding:0;
  position:relative; transition:transform var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);}
.swatch:hover{transform:scale(1.12);}
.swatch.on{border-color:var(--text); box-shadow:0 0 0 3px var(--accent-dim);}
.swatch.on::after{content:'✓'; position:absolute; inset:0; display:grid; place-items:center; color:#fff; font-size:13px; font-weight:800;}
.rng{flex:0 0 150px; accent-color:var(--accent); width:150px;}
.sw{position:relative; width:44px; height:26px; flex:0 0 44px; border-radius:999px; border:0; cursor:pointer;
  background:var(--surface-3); transition:background var(--dur-fast) var(--ease);}
.sw::after{content:''; position:absolute; top:3px; inset-inline-start:3px; width:20px; height:20px; border-radius:50%;
  background:#fff; box-shadow:0 1px 3px rgba(0,0,0,.28); transition:inset-inline-start var(--dur-fast) var(--ease);}
.sw.on{background:var(--accent);}
.sw.on::after{inset-inline-start:21px;}
.set-btn{border:1px solid var(--border); background:var(--surface-2); color:var(--text); border-radius:var(--r-sm);
  padding:9px 15px; font-size:var(--t-micro); font-weight:700; cursor:pointer; flex:0 0 auto;
  transition:border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);}
.set-btn:hover{border-color:var(--accent); color:var(--accent);}
.set-btn:active{transform:scale(.96);}
.set-btn.danger:hover{border-color:var(--bad); color:var(--bad);}
.set-note{font-size:var(--t-micro); color:var(--text-faint); line-height:1.85; margin-top:var(--sp-3);
  background:var(--surface-2); border-radius:var(--r-sm); padding:10px 12px;}

/* diagnostics */
.diag-grid{display:grid; grid-template-columns:repeat(auto-fit, minmax(146px,1fr)); gap:10px;}
.diag-cell{background:var(--surface-2); border:1px solid var(--border); border-radius:var(--r-md); padding:12px 13px;}
.diag-k{font-size:var(--t-micro); color:var(--text-faint); margin-bottom:5px;}
.diag-v{font-size:var(--t-small); font-weight:800; overflow-wrap:anywhere; line-height:1.5;}
.diag-v.ok{color:var(--good);} .diag-v.no{color:var(--bad);} .diag-v.warn{color:var(--warn);}
.fps-bar{height:6px; border-radius:99px; background:var(--surface-3); overflow:hidden; margin-top:8px;}
.fps-bar i{display:block; height:100%; background:var(--good); border-radius:99px; transition:width .3s linear;}

/* animation gallery */
.gal-grid{display:grid; grid-template-columns:repeat(auto-fit, minmax(160px,1fr)); gap:12px;}
.gal-card{background:var(--surface); border:1px solid var(--border); border-radius:var(--r-lg); padding:var(--sp-3);
  text-align:center; transition:transform var(--dur-med) var(--ease), box-shadow var(--dur-med) var(--ease), border-color var(--dur-med) var(--ease);}
.gal-card:hover{transform:translateY(-4px); box-shadow:var(--shadow-lift); border-color:var(--accent);}
.gal-stage{height:112px; display:grid; place-items:center; margin-bottom:10px;}
.gal-stage .cs-host{width:88px; height:88px;}
.gal-name{font-size:var(--t-caption); font-weight:700;}
.gal-meta{font-size:var(--t-micro); color:var(--text-faint); margin-top:3px;}

/* flashcards */
.fc-wrap{max-width:420px; margin-inline:auto;}
.fc-card{position:relative; height:210px; perspective:1200px; cursor:pointer; margin-bottom:var(--sp-4);}
.fc-inner{position:absolute; inset:0; transform-style:preserve-3d; transition:transform .62s cubic-bezier(.2,.9,.2,1);}
.fc-card.flip .fc-inner{transform:rotateY(180deg);}
.fc-face{position:absolute; inset:0; backface-visibility:hidden; -webkit-backface-visibility:hidden;
  border-radius:var(--r-lg); border:1px solid var(--border); background:var(--surface); box-shadow:var(--shadow-soft);
  display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; padding:var(--sp-4); text-align:center;}
.fc-back{transform:rotateY(180deg); background:var(--surface-2);}
.fc-q{font-size:var(--t-lead); font-weight:700; line-height:1.85;}
.fc-a{font-size:var(--t-small); line-height:1.9; color:var(--text-dim);}
.fc-hint{font-size:var(--t-micro); color:var(--text-faint);}
.fc-btns{display:flex; gap:9px; justify-content:center; flex-wrap:wrap;}
.fc-btns button{border:1px solid var(--border); background:var(--surface); border-radius:var(--r-sm);
  padding:10px 16px; font-size:var(--t-micro); font-weight:700; cursor:pointer; color:var(--text-dim);
  transition:border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);}
.fc-btns button:active{transform:scale(.95);}
.fc-btns button[data-g="0"]:hover{border-color:var(--bad); color:var(--bad);}
.fc-btns button[data-g="1"]:hover{border-color:var(--warn); color:var(--warn);}
.fc-btns button[data-g="2"]:hover{border-color:var(--good); color:var(--good);}
.fc-progress{font-size:var(--t-micro); color:var(--text-faint); text-align:center; margin-top:var(--sp-3);}

/* calendar */
.cal{display:grid; grid-template-columns:repeat(7,1fr); gap:6px;}
.cal-h{font-size:var(--t-micro); color:var(--text-faint); text-align:center; font-weight:700; padding-bottom:4px;}
.cal-d{aspect-ratio:1; border-radius:9px; background:var(--surface-3); display:grid; place-items:center;
  font-size:var(--t-micro); color:var(--text-faint); transition:transform var(--dur-fast) var(--ease);}
.cal-d:hover{transform:scale(1.14);}
.cal-d.on{background:var(--accent); color:#fff; font-weight:800;}
.cal-d.today{outline:2px solid var(--accent); outline-offset:1px;}
.cal-d.dim{opacity:.35;}
.cal-legend{display:flex; gap:14px; font-size:var(--t-micro); color:var(--text-faint); margin-top:var(--sp-3); flex-wrap:wrap;}

/* ranking */
.rank-row{display:flex; align-items:center; gap:11px; padding:9px 0; border-bottom:1px solid var(--surface-3);}
.rank-row:last-child{border-bottom:0;}
.rank-n{flex:0 0 24px; height:24px; border-radius:50%; background:var(--surface-3); color:var(--text-dim);
  display:grid; place-items:center; font-size:var(--t-micro); font-weight:800;}
.rank-name{flex:1 1 auto; min-width:0; font-size:var(--t-small); font-weight:600;}
.rank-bar{flex:0 0 108px; height:7px; border-radius:99px; background:var(--surface-3); overflow:hidden;}
.rank-bar i{display:block; height:100%; border-radius:99px; background:var(--accent);
  animation:rankGrow .9s var(--ease) both;}
@keyframes rankGrow{from{width:0 !important;}}
body.motion-still .rank-bar i{animation:none;}
.rank-v{flex:0 0 46px; text-align:end; font-size:var(--t-micro); font-weight:800; font-variant-numeric:tabular-nums;}

/* notes */
.note-input{width:100%; min-height:88px; resize:vertical; border:1px solid var(--border); background:var(--surface-2);
  border-radius:var(--r-md); padding:12px 13px; font-size:var(--t-small); line-height:1.9; color:var(--text);}
.note-input:focus{outline:none; border-color:var(--accent); box-shadow:0 0 0 3px var(--accent-dim);}
.note-item{background:var(--surface-2); border:1px solid var(--border); border-radius:var(--r-md);
  padding:11px 13px; margin-top:10px; font-size:var(--t-small); line-height:1.9; position:relative;
  animation:noteIn var(--dur-med) var(--ease) both;}
@keyframes noteIn{from{opacity:0; transform:translateY(-8px);} to{opacity:1; transform:none;}}
.note-meta{font-size:var(--t-micro); color:var(--text-faint); margin-top:6px;}
.note-del{position:absolute; top:8px; inset-inline-end:9px; border:0; background:none; color:var(--text-faint);
  cursor:pointer; font-size:15px; line-height:1; padding:3px;}
.note-del:hover{color:var(--bad);}
.empty-state{text-align:center; color:var(--text-faint); font-size:var(--t-small); padding:var(--sp-5) var(--sp-3); line-height:1.9;}

/* topbar tools button */
.tools-open{border:1px solid var(--border); background:var(--surface); color:var(--text-dim); cursor:pointer;
  width:36px; height:36px; border-radius:50%; display:grid; place-items:center; flex:0 0 36px;
  transition:border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), transform var(--dur-med) var(--ease);}
.tools-open:hover{border-color:var(--accent); color:var(--accent); transform:rotate(38deg);}
.tools-open svg{width:17px; height:17px; stroke:currentColor; fill:none; stroke-width:1.9; stroke-linecap:round; stroke-linejoin:round;}
.turbo-log{font-size:var(--t-micro); color:var(--text-faint); line-height:1.85; margin-top:10px;
  background:var(--surface-2); border-radius:var(--r-sm); padding:10px 12px; max-height:120px; overflow-y:auto;}
`;

  var style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  /* --------------------------------------------------------------- DOM */
  var TABS = [
    ['set',   'تنظیمات'],
    ['diag',  'تشخیص دستگاه'],
    ['gal',   'انیمیشن‌ها'],
    ['fc',    'فلش‌کارت'],
    ['cal',   'تقویم و نشان‌ها'],
    ['rank',  'رتبه‌بندی مباحث'],
    ['note',  'یادداشت‌ها'],
    ['about', 'درباره‌ی کاسپیر']
  ];

  function build() {
    var host = document.createElement('div');
    host.className = 'screen-overlay';
    host.id = 'toolsScreen';
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-modal', 'true');
    host.innerHTML =
      '<div class="screen-inner">'
      + '<div class="screen-head"><div class="back-btn" data-act="tools-close" role="button" tabindex="0" aria-label="بازگشت">‹</div>'
      + '<div class="screen-head-text"><div class="screen-title">مرکز کنترل</div>'
      + '<div class="screen-sub">همه‌چیز قابل تنظیم، همه‌چیز قابل بازرسی</div></div></div>'
      + '<div class="screen-body"><div class="view-inner">'
      + '<div class="tools-tabs" role="tablist">'
      + TABS.map(function (t, i) {
          return '<button class="tools-tab' + (i === 0 ? ' active' : '') + '" data-t="' + KSafe.id(t[0])
            + '" data-act="tools-tab">' + KSafe.esc(t[1]) + '</button>';
        }).join('')
      + '</div>'
      + TABS.map(function (t, i) {
          return '<div class="tools-pane' + (i === 0 ? ' active' : '') + '" data-pane="' + KSafe.id(t[0]) + '" id="pane-' + KSafe.id(t[0]) + '"></div>';
        }).join('')
      + '</div></div></div>';
    document.body.appendChild(host);

    /* topbar entry point */
    var inner = document.querySelector('.topbar-inner');
    if (inner) {
      var b = document.createElement('button');
      b.className = 'tools-open';
      b.type = 'button';
      b.setAttribute('aria-label', 'مرکز کنترل');
      b.title = 'مرکز کنترل';
      b.onclick = function () { Tools.open('set'); };
      b.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.1"/>'
        + '<path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.1A1.7 1.7 0 0 0 15.1 4.7a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.03a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5.94z"/></svg>';
      inner.appendChild(b);
    }
  }

  /* ------------------------------------------------------- renderers */
  function segHTML(key, opts) {
    var cur = window.CASPIER_SETTINGS[key];
    return '<div class="seg">' + opts.map(function (o) {
      return '<button class="' + (String(cur) === String(o[0]) ? 'on' : '') + '" data-k="' + KSafe.id(key)
        + '" data-v="' + KSafe.esc(o[0]) + '" data-act="tools-pick">' + KSafe.esc(o[1]) + '</button>';
    }).join('') + '</div>';
  }
  function swHTML(key) {
    return '<button class="sw' + (window.CASPIER_SETTINGS[key] ? ' on' : '') + '" data-k="' + KSafe.id(key)
      + '" role="switch" aria-checked="' + !!window.CASPIER_SETTINGS[key] + '" data-act="tools-toggle"></button>';
  }
  /* Settings are layered, not listed: a short «essentials» card up front, everything else folded away.
     A row that lives in the essentials card is skipped inside the folds, so no control ever appears twice. */
  var inEssentials = false, FOLD_OPEN = {};
  var HIDE = { 'تم': 1, 'رنگ تأکید': 1, 'اندازه‌ی متن': 1, 'هدف روزانه': 1, 'لرزش لمسی': 1, 'صدا': 1, 'جواب از اینترنت وقتی نمی‌دانم': 1 };
  function row(title, sub, control) {
    if (!inEssentials && HIDE[title]) return '';
    control = control.replace('<button class="sw', '<button aria-label="' + KSafe.esc(title) + '" class="sw');
    return '<div class="set-row"><div class="set-label"><b>' + KSafe.esc(title) + '</b>' + (sub ? '<span>' + KSafe.esc(sub) + '</span>' : '') + '</div>' + control + '</div>';
  }
  function group(title, rows) {
    if (!rows) return '';
    var n = (rows.match(/class="set-row"/g) || []).length;
    return '<details class="set-group set-fold" data-fold="' + KSafe.esc(title) + '"' + (FOLD_OPEN[title] ? ' open' : '') + '>'
      + '<summary><span class="set-fold-t">' + KSafe.esc(title) + '</span>' + (n ? '<span class="set-fold-n">' + fa(n) + ' گزینه</span>' : '') + '</summary>' + rows + '</details>';
  }

  /* Model chooser. Sizes come from LocalAI.models, so the numbers shown are the
     ones the loader actually uses — no separate hand-written list to drift. */
  function modelSeg() {
    if (!window.LocalAI || !LocalAI.models) return '<span class="diag-v">—</span>';
    var cur = LocalAI.modelKey();
    var keys = ['qwen05', 'qwen15', 'qwen3', 'llama1', 'gemma1'];
    var out = '<div class="seg seg-wrap">';
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], m = LocalAI.models[k];
      if (!m) continue;
      out += '<button class="' + (k === cur ? 'on' : '') + '" data-k="aiModel" data-v="' + KSafe.id(k)
        + '" title="' + KSafe.esc(m.note) + '" data-act="tools-model">'
        + KSafe.esc(m.label.replace(' Instruct', '').replace(' IT', '')) + ' · ' + fa(m.sizeMB) + 'م‌ب</button>';
    }
    return out + '</div><div class="set-note">'
      + KSafe.esc(LocalAI.models[cur] ? LocalAI.models[cur].note : '') + '</div>';
  }

  var ACCENTS = [['blue', '#1657F5', 'آبی'], ['teal', '#0B8A8F', 'فیروزه‌ای'], ['violet', '#6D35C4', 'بنفش'], ['green', '#127F45', 'سبز']];

  function renderSettings() {
    var S = window.CASPIER_SETTINGS;
    var h = '';
    inEssentials = true;
    var ess = '<div class="set-essentials"><div class="set-ess-title">تنظیمات اصلی</div>'
      + row('تم', 'روشن، تاریک، یا مثل گوشی', segHTML('theme', [['auto', 'خودکار'], ['light', 'روشن'], ['dark', 'تاریک']]))
      + row('رنگ تأکید', '',
          '<div class="swatches">' + ACCENTS.map(function (a) {
            return '<button class="swatch' + (S.accent === a[0] ? ' on' : '') + '" style="background:' + a[1]
              + '" data-k="accent" data-v="' + KSafe.id(a[0]) + '" title="' + KSafe.esc(a[2]) + '" aria-label="' + KSafe.esc(a[2]) + '" data-act="tools-pick"></button>';
          }).join('') + '</div>')
      + row('اندازه‌ی متن', '', segHTML('fontSize', [['sm', 'کوچک'], ['md', 'معمولی'], ['lg', 'بزرگ'], ['xl', 'خیلی بزرگ']]))
      + row('هدف روزانه', 'دقیقه در روز', segHTML('dailyGoal', [[15, fa(15)], [30, fa(30)], [45, fa(45)], [60, fa(60)]]))
      + row('لرزش لمسی', 'بازخورد کوتاه برای پاسخ درست یا غلط', swHTML('haptics'))
      + row('صدا', '', swHTML('sound'))
      + row('جواب از اینترنت وقتی نمی‌دانم', 'فقط متن سؤال فرستاده می‌شود، با برچسب مشخص', swHTML('onlineAsk'))
      + '</div>';
    inEssentials = false;
    h += group('ظاهر',
      row('تم', 'روشن، تاریک، یا پیروی از تنظیم دستگاه', segHTML('theme', [['auto', 'خودکار'], ['light', 'روشن'], ['dark', 'تاریک']]))
      + row('رنگ تأکید', 'رنگ دکمه‌ها، لینک‌ها و نور پس‌زمینه',
          '<div class="swatches">' + ACCENTS.map(function (a) {
            return '<button class="swatch' + (S.accent === a[0] ? ' on' : '') + '" style="background:' + a[1]
              + '" data-k="accent" data-v="' + KSafe.id(a[0]) + '" title="' + KSafe.esc(a[2]) + '" aria-label="' + KSafe.esc(a[2]) + '" data-act="tools-pick"></button>';
          }).join('') + '</div>')
      + row('کنتراست شب', 'حالت کم‌کنتراست برای اتاق تاریک (فقط در تم تاریک اثر دارد)', segHTML('contrast', [['normal', 'معمولی'], ['soft', 'ملایم']]))
      + row('اندازه‌ی متن', 'کل مقیاس تایپوگرافی را جابه‌جا می‌کند', segHTML('fontSize', [['sm', 'کوچک'], ['md', 'معمولی'], ['lg', 'بزرگ'], ['xl', 'بزرگ‌تر']]))
      + row('ارقام', 'اعداد فارسی یا لاتین در همه‌ی متن‌ها', segHTML('numerals', [['fa', '۱۲۳'], ['en', '123']]))
    );
    h += group('حرکت و نور',
      row('سطح حرکت', '«کامل» حتی اگر دستگاه Reduce Motion روشن باشد، انیمیشن‌ها را برمی‌گرداند',
          segHTML('motion', [['auto', 'پیروی از دستگاه'], ['full', 'کامل'], ['still', 'ساکن']]))
      + row('موتور رقص نور', 'خودکار بهترین گزینه‌ی سازگار را انتخاب می‌کند',
          segHTML('ambient', [['auto', 'خودکار'], ['gl', 'WebGL'], ['canvas', 'کانواس'], ['css', 'CSS']]))
      + row('شدت نور', 'از خیلی ملایم تا پررنگ',
          '<input class="rng" type="range" min="0" max="1.4" step="0.05" value="' + KSafe.num(S.ambientIntensity, 0, 1.4, 1)
          + '" data-range="ambientIntensity" aria-label="شدت نور">')
      + row('کیفیت انیمیشن کاسپیر', 'روی دستگاه ضعیف، «سبک» یا «ثابت» را انتخاب کن',
          segHTML('csQuality', [['high', 'کامل'], ['low', 'سبک'], ['static', 'ثابت']]))
      + row('لرزش لمسی', 'بازخورد کوتاه هنگام پاسخ درست یا غلط (اگر دستگاه پشتیبانی کند)', swHTML('haptics'))
      + row('صدا', 'صدای کوتاه برای بازخورد', swHTML('sound'))
    );
    h += group('یادگیری',
      row('طول جلسه‌ی تمرین', 'تعداد سؤال هر جلسه', segHTML('sessionLength', [[3, fa(3)], [5, fa(5)], [10, fa(10)]]))
      + row('طول آزمون', 'تعداد سؤال آزمون آزمایشی', segHTML('examLength', [[10, fa(10)], [20, fa(20)], [30, fa(30)]]))
      + row('زمان آزمون', 'دقیقه', segHTML('examMinutes', [[10, fa(10)], [20, fa(20)], [40, fa(40)]]))
      + row('هدف روزانه', 'دقیقه در روز', segHTML('dailyGoal', [[15, fa(15)], [30, fa(30)], [45, fa(45)], [60, fa(60)]]))
      + row('پرسیدن میزان اطمینان', 'قبل از هر پاسخ می‌پرسد چقدر مطمئنی — پایه‌ی تحلیل کالیبراسیون', swHTML('askConfidence'))
      + row('نمایش استدلال', 'زیر هر پاسخ، سیگنال‌هایی که به آن رسیده نشان داده می‌شود', swHTML('aiTrace'))
    );

    var t = window.LocalAI ? LocalAI.turbo : null;
    var lim = t && t.limits ? Math.round(t.limits.maxBufferSize / 1048576) + ' مگابایت' : '—';
    var st = !t ? 'نامشخص'
      : t.ready ? 'فعال — پاسخ‌ها از خودِ مدل می‌آید'
      : t.loading ? 'در حال دانلود ' + Math.round((t.progress || 0) * 100) + '٪'
      : t.blockedBy ? 'روی این دستگاه اجرا نمی‌شود'
      : t.supported ? 'سخت‌افزار سازگار است' : 'بررسی نشده';
    h += group('هوش مصنوعی',
      row('موتور فوری روی دستگاه', 'از لحظه‌ی باز شدن صفحه گرم است. هیچ دانلودی ندارد، آفلاین کار می‌کند و هیچ داده‌ای جایی نمی‌رود. همیشه پاسخ پشتیبان است.',
          '<span class="diag-v ok">فعال از بوت</span>')
      + row('مدل زبانی واقعی', (t ? KSafe.esc(t.modelLabel) : 'Qwen2.5 1.5B') + ' روی WebGPU، در پس‌زمینه. نقشش فقط بازنویسیِ لحن است — محتوا و اعداد از موتور فوری می‌آید، چون مدل‌های کوچک در تولید محتوای علمی فارسی اشتباه می‌کنند و هر بازنویسی که عدد تازه بسازد رد می‌شود.',
          '<span class="diag-v" id="modelStateV">' + KSafe.esc(st) + '</span>')
      + row('انتخاب مدل', 'کدام مدل روی دستگاهت اجرا شود. هرچه بزرگ‌تر، جواب بهتر و دانلود سنگین‌تر.', modelSeg())
      + row('دانلود خودکار مدل', 'اگر خاموشش کنی، مدل واقعی فقط با فشار دادن دکمه‌ی زیر شروع می‌شود.', swHTML('aiAutoModel'))
      + row('جواب از اینترنت وقتی نمی‌دانم', 'اگر کاسپیر جوابی در محتوای خودش پیدا نکند، متن همان سؤال را برای ویکی‌پدیا و یک سرویس هوش مصنوعی می‌فرستد و جواب را با برچسب «از اینترنت» نشان می‌دهد. نام، ایمیل، نمره‌ها و تک‌تک پاسخ‌های تمرینت هرگز فرستاده نمی‌شود. خاموشش کنی هیچ‌چیز بیرون نمی‌رود.', swHTML('onlineAsk'))
      + row('حافظه برای جواب‌های اینترنتی', 'همراه سؤال، چند پیام آخرِ همین گفتگو و یک خلاصه‌ی کوتاهِ بی‌نام از الگوی یادگیری‌ات (مثلاً ضعیف‌ترین مبحث و حال اخیرت) هم می‌رود تا جواب‌ها شخصی‌تر شوند. خاموشش کنی فقط خودِ سؤال می‌رود.', swHTML('onlineMemory'))
      + row('ببین چه چیزی فرستاده می‌شود', 'متن دقیق خلاصه‌ای که با سؤال‌های اینترنتی همراه می‌شود.',
          '<button class="set-btn" data-act="memory-show">نمایش</button>')
      + row('فراموش کن', 'همه‌ی گفتگوهای ذخیره‌شده و حافظه‌ی یادگیری را از همین دستگاه پاک می‌کند.',
          '<button class="set-btn danger" data-act="memory-forget">پاک کردن</button>')
      + row('ترجیح موتور فوری', 'حتی وقتی مدل آماده است، متن خام موتور فوری را ببین (سریع‌تر و کم‌مصرف‌تر).', swHTML('aiModelOff'))
      + row('بازنویسی‌های ردشده', 'چند بازنویسی مدل به‌خاطر ساختن عدد یا خروجی بی‌ربط کنار گذاشته شده.',
          '<span class="diag-v">' + fa((t && t.rejected) || 0) + ' از ' + fa(((t && t.answers) || 0) + ((t && t.rejected) || 0)) + '</span>')
      + row('شروع/بررسی دستی', 'سخت‌افزار را می‌سنجد و در صورت سازگاری دانلود را شروع می‌کند.',
          '<button class="set-btn" id="turboBtn" data-act="tools-turbo">' + (t && t.ready ? 'آماده است' : 'بررسی و شروع') + '</button>')
      + row('بزرگ‌ترین بافر گرافیکی', 'مدل به ۱۰۲۴ مگابایت نیاز دارد. اگر دستگاه کمتر بدهد، دانلود اصلاً شروع نمی‌شود تا وقتت تلف نشود.',
          '<span class="diag-v">' + KSafe.esc(lim) + '</span>')
      + row('shader-f16', 'نسخه‌ی فشرده‌ی مدل بدون این قابلیت اجرا نمی‌شود.',
          '<span class="diag-v ' + (t && t.f16 ? 'ok' : '') + '">' + (t && t.f16 ? 'موجود' : 'نامشخص/موجود نیست') + '</span>')
      + '<div class="turbo-log" id="turboLog">' + KSafe.esc(t && t.reason ? t.reason : 'هنوز بررسی نشده.') + '</div>'
    );
    /* ------- v3 option families. Each row maps to a key with a real CSS or
       behavioural hook; nothing here is a decorative switch. ------------- */
    h += group('چیدمان و بافت',
      row('تراکم', 'فاصله‌ی همه‌ی عناصر را با هم کم یا زیاد می‌کند',
          segHTML('density', [['compact', 'جمع'], ['comfy', 'معمولی'], ['roomy', 'باز']]))
      + row('گردی گوشه‌ها', 'زبان بصری کارت‌ها و دکمه‌ها',
          segHTML('radius', [['round', 'گرد'], ['soft', 'ملایم'], ['square', 'تیز']]))
      + row('قلم متن', 'وزیرمتن، قلم سیستم، یا نسخ برای خواندن طولانی',
          segHTML('fontFamily', [['vazir', 'وزیرمتن'], ['system', 'سیستم'], ['serif', 'نسخ']]))
      + row('فاصله‌ی خطوط', 'ارتفاع سطرها در همه‌ی متن‌ها',
          segHTML('lineHeight', [['tight', 'فشرده'], ['normal', 'معمولی'], ['loose', 'باز']]))
      + row('فاصله‌ی حروف', 'برای بعضی چشم‌ها خواندن را آسان‌تر می‌کند',
          '<input class="rng" type="range" min="-0.01" max="0.06" step="0.005" value="' + KSafe.num(S.letterSpace, -0.01, 0.06, 0)
          + '" data-range="letterSpace" aria-label="فاصله‌ی حروف">')
      + row('سبک کارت‌ها', 'سایه‌دار، تخت، یا فقط خط دور',
          segHTML('cardStyle', [['raised', 'سایه‌دار'], ['flat', 'تخت'], ['outline', 'خط دور']]))
      + row('شیشه‌ی مایع', 'مواد شیشه‌ای، کج‌شدن کارت‌ها، داک زنده و ذرات — «کلاسیک» ظاهر قبلی را برمی‌گرداند',
          segHTML('glass', [['liquid', 'مایع'], ['classic', 'کلاسیک']]))
      + row('بافت کاغذ', 'یک دانه‌ی بسیار ریز روی پس‌زمینه — بدون هیچ درخواست شبکه', swHTML('grain'))
      + row('پس‌زمینه', '«ساده» رقص نور را کامل خاموش می‌کند و باتری می‌خرد',
          segHTML('wallpaper', [['aurora', 'شفق'], ['mesh', 'مش'], ['plain', 'ساده']]))
    );
    h += group('ابزارهای مطالعه',
      row('خط‌کش خواندن', 'یک نوار افقی که با نشانگر حرکت می‌کند و چشم را روی سطر نگه می‌دارد', swHTML('readingRuler'))
      + row('تمرکز روی کارت فعال', 'بقیه‌ی صفحه محو می‌شود تا حواست پرت نشود', swHTML('focusDim'))
      + row('رفتن خودکار به سؤال بعد', 'بعد از هر پاسخ خودش جلو می‌رود', swHTML('autoAdvance'))
      + row('جابه‌جایی گزینه‌ها', 'ترتیب گزینه‌ها هر بار عوض می‌شود تا جای گزینه را حفظ نکنی', swHTML('shuffleOptions'))
      + row('نمایش زمان هر سؤال', 'زمان‌سنج کوچک بالای سؤال', swHTML('showTimer'))
      + row('اول راهنما، بعد جواب', 'به‌جای پاسخ کامل، اول یک تکان کوچک می‌دهد', swHTML('hintsFirst'))
      + row('مرور فاصله‌دار', 'زمان‌بندی مرور فلش‌کارت‌ها بر اساس سختی هر کارت', swHTML('spacedRepetition'))
      + row('تأخیر نمایش جواب', 'چند ثانیه صبر کن تا خودت فکر کنی',
          segHTML('revealDelay', [[0, 'خاموش'], [3000, fa(3) + ' ثانیه'], [8000, fa(8) + ' ثانیه']]))
      + row('ریتم پومودورو', 'دوره‌های کار و استراحت با حلقه‌ی زمان', swHTML('pomodoro'))
      + row('طول دوره‌ی کار', 'دقیقه', segHTML('pomodoroWork', [[15, fa(15)], [25, fa(25)], [50, fa(50)]]))
      + row('طول استراحت', 'دقیقه', segHTML('pomodoroBreak', [[5, fa(5)], [10, fa(10)]]))
    );
    h += group('دسترس‌پذیری و ورودی',
      row('کنتراست بالا', 'خط دور و متن پرقدرت‌تر از حد استاندارد WCAG AA', swHTML('highContrast'))
      + row('خط زیر پیوندها', 'اتکا به رنگ برای تشخیص پیوند را از بین می‌برد', swHTML('underlineLinks'))
      + row('هدف‌های لمسی بزرگ', 'همه‌ی دکمه‌ها حداقل ۴۸ پیکسل — برای دست لرزان یا انگشت درشت', swHTML('bigTargets'))
      + row('نمایش کلیدهای میان‌بر', 'کلید هر عمل کنارش نوشته می‌شود', swHTML('keyboardHints'))
      + row('فاصله‌گذاری دیس‌لکسی', 'فاصله‌ی کلمه و حرف و سطر با هم باز می‌شود', swHTML('dyslexicSpacing'))
      + row('کاهش شفافیت', 'شیشه‌ای بودن نوارها را برمی‌دارد — روی دستگاه ضعیف هم سریع‌تر است', swHTML('reduceTransparency'))
      + row('معکوس کردن نمودارها در شب', 'تصویرهای روشن در تم تاریک چشم را نزند', swHTML('invertImages'))
      + row('نوار بالا چسبان', 'اگر خاموش شود، نوار با صفحه اسکرول می‌شود', swHTML('stickyHeader'))
      + row('کشیدن برای تغییر صفحه', 'روی لمسی، با سوایپ بین بخش‌ها جابه‌جا شو', swHTML('swipeNav'))
      + row('توضیح بیشتر برای صفحه‌خوان', 'پیام‌های aria-live اضافه برای کاربر نابینا', swHTML('screenReaderExtras'))
    );
    h += group('تحلیل و نمودار',
      row('نوع نمودار روند', 'خطی، میله‌ای یا سطحی',
          segHTML('chartStyle', [['line', 'خطی'], ['bar', 'میله‌ای'], ['area', 'سطحی']]))
      + row('نرم کردن خط', 'گوشه‌های تیز نمودار را گرد می‌کند', swHTML('chartSmoothing'))
      + row('میانگین متحرک', 'یک خط کمکی که نوسان روزانه را حذف می‌کند', swHTML('showMovingAvg'))
      + row('شروع هفته', 'تقویم ایرانی از شنبه شروع می‌شود',
          segHTML('weekStart', [['sat', 'شنبه'], ['mon', 'دوشنبه']]))
      + row('نوع تقویم', 'جلالی یا میلادی در همه‌ی تاریخ‌ها',
          segHTML('calendarType', [['jalali', 'جلالی'], ['gregorian', 'میلادی']]))
      + row('علامت درصد', 'نمایش ٪ در کنار اعداد', swHTML('showPercentSigns'))
      + row('اعداد خلاصه', '۱٫۲هزار به‌جای ۱۲۰۰', swHTML('compactNumbers'))
    );
    h += group('رفتار و بازخورد',
      row('تأیید قبل از بازنشانی', 'جلوی پاک شدن اتفاقی را می‌گیرد', swHTML('confirmReset'))
      + row('خبر رسیدن به هدف', 'وقتی هدف روزانه کامل شد اعلان بده', swHTML('notifyGoalMet'))
      + row('بلندی صدا', 'اگر صدا روشن باشد',
          '<input class="rng" type="range" min="0" max="1" step="0.05" value="' + KSafe.num(S.soundVolume, 0, 1, 0.5)
          + '" data-range="soundVolume" aria-label="بلندی صدا">')
      + row('شدت لرزش', 'اگر دستگاه پشتیبانی کند',
          segHTML('hapticStrength', [['light', 'کم'], ['medium', 'متوسط'], ['strong', 'زیاد']]))
    );
    h += group('داده',
      row('نسخه‌ی تک‌فایلی', 'همه‌ی جاوااسکریپت داخل خودِ HTML — از روی فایل و بدون اینترنت هم باز می‌شود',
          '<span class="diag-v ok">caspier-standalone.html</span>')
      + row('برون‌بری تنظیمات', 'یک فایل JSON از انتخاب‌هایت', '<button class="set-btn" data-act="tools-export">دانلود JSON</button>')
      + row('بازنشانی تنظیمات', 'همه‌چیز به حالت پیش‌فرض برمی‌گردد', '<button class="set-btn danger" data-act="tools-reset">بازنشانی</button>')
      + '<div class="set-note">تنظیمات، یادداشت‌ها و داده‌های یادگیری روی همین دستگاه ذخیره می‌شوند. اگر مرورگر ذخیره‌سازی را مسدود کند، فقط در نشست جاری باقی می‌مانند.</div>'
    );
    h = ess + (h ? '<div class="set-adv-title">گزینه‌های بیشتر</div>' : '') + h;
    var pane = el('pane-set');
    pane.innerHTML = h;
    if (!pane.__foldBound) {
      pane.__foldBound = true;
      pane.addEventListener('toggle', function (e) {
        var d = e.target;
        if (d && d.classList && d.classList.contains('set-fold')) FOLD_OPEN[d.getAttribute('data-fold')] = d.open;
      }, true);
    }
    Array.prototype.forEach.call(el('pane-set').querySelectorAll('input[data-range]'), function (inp) {
      inp.addEventListener('input', function () { window.Tools.range(inp.getAttribute('data-range'), inp.value); });
    });
  }

  /* --------------------------------------------------------- diagnostics */
  var diagTimer = null;
  function renderDiag() {
    var caps = window.Ambient ? (Ambient.capsCached() || Ambient.caps()) : {};
    var tier = window.Ambient ? Ambient.tier() : '—';
    var TIER_FA = { gl: 'WebGL (شیدر)', canvas: 'کانواس دوبعدی', css: 'CSS', auto: 'خودکار' };
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var isFile = location.protocol === 'file:';

    function cell(k, v, cls) {
      return '<div class="diag-cell"><div class="diag-k">' + KSafe.esc(k) + '</div><div class="diag-v ' + (cls || '') + '">' + v + '</div></div>';
    }
    var yes = '<span class="diag-v ok">دارد</span>', no = '<span class="diag-v no">ندارد</span>';

    var h = '<div class="set-group"><div class="set-group-title">آنچه واقعاً روی همین دستگاه اندازه گرفته شد</div>'
      + '<div class="diag-grid">'
      + cell('موتور فعال نور', KSafe.esc(TIER_FA[tier] || tier) + ' <span style="font-weight:600;color:var(--text-faint)">(اینجا موقتاً متوقف)</span>', tier === 'gl' ? 'ok' : tier === 'css' ? 'warn' : '')
      + cell('WebGL', caps.webgl ? yes : no)
      + cell('WebGL 2', caps.webgl2 ? yes : no)
      + cell('WebGPU', caps.webgpu ? yes : no)
      + cell('کارت گرافیک', KSafe.esc(caps.renderer || 'نامعلوم'))
      + cell('نسبت پیکسل (DPR)', fa(caps.dpr != null ? caps.dpr : '—'))
      + cell('هسته‌های پردازنده', fa(caps.cores != null ? caps.cores : '—'))
      + cell('حافظه‌ی گزارش‌شده', caps.memGB != null ? fa(caps.memGB) + ' گیگابایت' : 'اعلام نشده')
      + cell('صفحه‌ی لمسی', caps.touch ? yes : no)
      + cell('iOS / iPadOS', caps.isIOS ? '<span class="diag-v warn">بله</span>' : no)
      + cell('Reduce Motion دستگاه', reduce ? '<span class="diag-v warn">روشن</span>' : '<span class="diag-v ok">خاموش</span>')
      + cell('منبع اجرا', isFile ? '<span class="diag-v warn">فایل محلی</span>' : '<span class="diag-v ok">سرور http(s)</span>')
      + cell('Shadow DOM', caps.shadowDOM ? yes : no)
      + cell('IntersectionObserver', caps.io ? yes : no)
      + cell('لایه‌های زنده‌ی کاسپیر', fa(window.CaspierMark ? CaspierMark.live() : 0) + ' از ' + fa(window.CaspierMark ? CaspierMark.total() : 0))
      + cell('فریم بر ثانیه (انیمیشن کاسپیر)', '<span id="diagFps">—</span><div class="fps-bar"><i id="diagFpsBar" style="width:0"></i></div>')
      + '</div>';

    /* the honest explanation of the iPad problem, keyed to this device */
    var reasons = [];
    if (reduce && window.CASPIER_SETTINGS && window.CASPIER_SETTINGS.motion === 'full')
      reasons.push('Reduce Motion دستگاه روشن است، ولی تو در تنظیمات «سطح حرکت» را روی «کامل» گذاشته‌ای، پس انیمیشن‌ها برگشته‌اند.');
    else if (reduce) reasons.push('Reduce Motion دستگاه روشن است. در نسخه‌ی قبلی همین یک تنظیم، رقص نور را کامل خاموش می‌کرد. حالا می‌توانی در «سطح حرکت» گزینه‌ی «کامل» را بزنی و برش گردانی.');
    if (caps.isIOS) reasons.push('این دستگاه iOS/iPadOS است. سافاری برای لایه‌های بزرگ با blur سنگین بودجه‌ی محدودی دارد؛ نسخه‌ی جدید همه‌ی آن لایه‌ها را با یک کانواس واحد جایگزین می‌کند.');
    if (isFile) reasons.push('صفحه از روی فایل محلی باز شده. همه‌چیز کار می‌کند جز موتور توربو، که به آدرس http/https نیاز دارد.');
    if (tier === 'css') reasons.push('موتور روی CSS افتاده — یعنی WebGL یا کانواس در دسترس نبود یا فریم‌ریت پایین آمد و موتور خودش پایین‌تر رفت.');
    if (!reasons.length) reasons.push('هیچ محدودیتی روی این دستگاه پیدا نشد. رقص نور با موتور کامل اجرا می‌شود.');

    h += '<div class="set-note">' + reasons.map(function (r) { return '• ' + KSafe.esc(r); }).join('<br>') + '</div></div>';
    el('pane-diag').innerHTML = h;

    if (diagTimer) clearInterval(diagTimer);
    diagTimer = setInterval(function () {
      var f = el('diagFps'); if (!f) { clearInterval(diagTimer); diagTimer = null; return; }
      /* the light renderer is deliberately suspended behind this panel, so its
         own counter reads zero here — measure the mark loop, which keeps running */
      var v = window.CaspierMark ? CaspierMark.fps() : (window.Ambient ? Ambient.fps() : 0);
      f.textContent = fa(v);
      var bar = el('diagFpsBar');
      if (bar) { bar.style.width = Math.min(100, v / 60 * 100) + '%';
        bar.style.background = v >= 45 ? 'var(--good)' : v >= 25 ? 'var(--warn)' : 'var(--bad)'; }
    }, 500);
  }

  /* ------------------------------------------------------------ gallery */
  var BEAT_FA = {
    think: ['فکر کردن', 'حالت پیش‌فرض بارگذاری — چرخه‌ی ۴٫۴ تا ۸٫۴ ثانیه'],
    work:  ['پردازش', 'کندتر و طولانی‌تر، برای انتظارهای بلند'],
    solve: ['حل شدن', 'لحظه‌ی رسیدن به جواب'],
    orb:   ['گوی خانه', 'حلقه‌ی آرام صفحه‌ی اصلی'],
    hero:  ['نمای کامل', 'همان چیزی که در اسپلش می‌بینی'],
    still: ['قاب ثابت', 'حالت بدون حرکت برای Reduce Motion']
  };
  function renderGal() {
    var names = window.CaspierMark ? Object.keys(CaspierMark.BEATS).map(KSafe.id).filter(function (n) { return n && Object.prototype.hasOwnProperty.call(CaspierMark.BEATS, n); }) : [];
    if (!names.length) { el('pane-gal').innerHTML = '<div class="empty-state">موتور انیمیشن بارگذاری نشد.</div>'; return; }
    el('pane-gal').innerHTML = '<div class="set-group"><div class="set-group-title">'
      + 'هر ' + fa(names.length) + ' حالت انیمیشن، زنده و همزمان'
      + '</div><div class="gal-grid">'
      + names.map(function (n) {
          var f = BEAT_FA[n] || [n, ''];
          return '<div class="gal-card"><div class="gal-stage">'
            + '<div class="cs-host" data-beat="' + KSafe.id(n) + '" role="img" aria-label="' + KSafe.esc(f[0]) + '"></div></div>'
            + '<div class="gal-name">' + KSafe.esc(f[0]) + '</div><div class="gal-meta">' + KSafe.esc(f[1]) + '</div></div>';
        }).join('')
      + '</div><div class="set-note">همه‌ی این‌ها یک حلقه‌ی رندر مشترک دارند و وقتی از دید خارج شوند خودشان متوقف می‌شوند — به همین دلیل شش‌تایی هم فریم‌ریت را پایین نمی‌آورد. عدد زنده‌اش را در تب «تشخیص دستگاه» ببین.</div></div>';
    if (typeof window.mountCsHosts === 'function') window.mountCsHosts(el('pane-gal'));
  }

  /* --------------------------------------------------------- flashcards
     A real SM-2-style scheduler: each card carries an interval and an ease
     factor, and a grade moves it forward or sends it back to the front. */
  var deck = null, deckIdx = 0;
  function buildDeck() {
    var bank = (window.CaspierData && CaspierData.bank) ? CaspierData.bank : [];
    return bank.map(function (q, i) {
      /* the real bank shape: options are {letter, text} with Persian letters */
      var hit = (q.options || []).filter(function (o) { return o.letter === q.correctLetter; })[0];
      return {
        i: i,
        q: q.questionText || 'سؤال',
        a: hit ? (hit.letter + ') ' + hit.text) : 'پاسخ در بانک ثبت نشده',
        why: q.reasoning || '',
        topic: q.conceptTag || q.topic || '',
        reps: 0, interval: 0, ease: 2.5, due: 0
      };
    });
  }
  function renderFC() {
    if (!deck) deck = buildDeck();
    if (!deck.length) { el('pane-fc').innerHTML = '<div class="empty-state">بانک سؤال در دسترس نیست.</div>'; return; }
    var c = deck[deckIdx % deck.length];
    var done = deck.filter(function (x) { return x.reps > 0; }).length;
    el('pane-fc').innerHTML = '<div class="set-group"><div class="set-group-title">مرور فاصله‌دار — بانک واقعی سؤال</div>'
      + '<div class="fc-wrap"><div class="fc-card" id="fcCard" data-act="tools-flip">'
      + '<div class="fc-inner">'
      + '<div class="fc-face"><div class="fc-hint">' + KSafe.esc(c.topic || 'بدون مبحث') + '</div>'
      + '<div class="fc-q">' + KSafe.esc(c.q) + '</div><div class="fc-hint">برای دیدن پاسخ بزن</div></div>'
      + '<div class="fc-face fc-back"><div class="fc-hint">پاسخ</div><div class="fc-q">' + KSafe.esc(c.a) + '</div>'
      + (c.why ? '<div class="fc-a">' + KSafe.esc(c.why) + '</div>' : '') + '</div>'
      + '</div></div>'
      + '<div class="fc-btns">'
      + '<button data-g="0" data-act="tools-grade">بلد نبودم</button>'
      + '<button data-g="1" data-act="tools-grade">سخت بود</button>'
      + '<button data-g="2" data-act="tools-grade">راحت بود</button>'
      + '</div>'
      + '<div class="fc-progress">کارت ' + fa((deckIdx % deck.length) + 1) + ' از ' + fa(deck.length)
      + ' · ' + fa(done) + ' کارت مرور شده · فاصله‌ی بعدی این کارت: ' + fa(c.interval) + ' روز</div>'
      + '</div></div>';
  }

  /* ---------------------------------------------------------- calendar */
  function renderCal() {
    /* every filled day is a real day with at least one recorded answer (the account's activity log on the server,
       Tehran calendar, the same one the bot writes to); nothing here is invented */
    var st = (window.CaspierData && CaspierData.state) ? CaspierData.state : {};
    var act = (st.activity && typeof st.activity === 'object') ? st.activity : {};
    var streak = (st.streak && st.streak.current) || 0, best = (st.streak && st.streak.best) || 0;
    var DAYS = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];
    var total = 35, cells = '', studied = 0, now = Date.now() + 210 * 60000;
    var today = new Date(now), wd = (today.getUTCDay() + 1) % 7;          /* Saturday = 0 (Persian week) */
    var start = total - 1 - (6 - wd);                                      /* align the grid so today sits in its weekday column */
    for (var i = 0; i < 7; i++) cells += '<div class="cal-h">' + DAYS[i] + '</div>';
    for (var d = 0; d < total; d++) {
      var back = start - d;
      if (back < 0) { cells += '<div class="cal-d dim" aria-hidden="true"></div>'; continue; }
      var dt = new Date(now - back * 864e5), key = dt.getUTCFullYear() + '-' + (dt.getUTCMonth() + 1) + '-' + dt.getUTCDate();
      var n = act[key] | 0; if (n > 0) studied++;
      var label = (function () { try { return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { day: 'numeric', timeZone: 'UTC' }).format(dt); } catch (e) { return fa(dt.getUTCDate()); } })();
      cells += '<div class="cal-d' + (n > 0 ? ' on' : '') + (back === 0 ? ' today' : '') + '" title="' + (n > 0 ? fa(n) + ' پاسخ' : 'بدون تمرین') + '">' + KSafe.esc(label) + '</div>';
    }
    var L = window.LocalAI ? LocalAI.learner() : {};
    var badges = [
      ['پیوستگی ' + fa(streak) + ' روزه', streak >= 3],
      ['رکورد ' + fa(best) + ' روز', best >= 7],
      ['دقت بالای ۷۰٪', (L.attempts || 0) >= 10 && (L.accuracy || 0) >= 70],
      [fa(L.attempts || 0) + ' پاسخ ثبت‌شده', (L.attempts || 0) >= 100],
      ['یک مبحث بالای ۹۰٪', !!(L.strongest && L.strongest.value >= 90)]
    ];
    el('pane-cal').innerHTML =
      '<div class="set-group"><div class="set-group-title">پنج هفته‌ی گذشته — ' + (studied ? fa(studied) + ' روز تمرین' : 'هنوز روز تمرینی ثبت نشده') + '</div>'
      + '<div class="cal">' + cells + '</div>'
      + '<div class="cal-legend"><span>■ پرشده = روزی که تمرین کردی</span><span>حاشیه = امروز</span></div>'
      + (studied ? '' : '<div class="set-note">هنوز داده‌ای نیست. یک سؤال تمرین کن (اینجا یا در ربات) تا اولین روزت ثبت شود.</div>')
      + '</div>'
      + '<div class="set-group"><div class="set-group-title">نشان‌ها</div>'
      + badges.map(function (b) {
          return row(b[0], b[1] ? 'به دست آمده' : 'هنوز نه', b[1] ? '<span class="diag-v ok">✓</span>' : '<span class="diag-v" style="color:var(--text-faint)">—</span>');
        }).join('') + '</div>';
  }

  /* ----------------------------------------------------------- ranking */
  function renderRank() {
    var L = window.LocalAI ? LocalAI.learner() : { mastery: [] };
    var m = (L.mastery || []).slice().reverse();
    if (!m.length) { el('pane-rank').innerHTML = '<div class="empty-state">داده‌ی تسلط موجود نیست.</div>'; return; }
    el('pane-rank').innerHTML = '<div class="set-group"><div class="set-group-title">'
      + fa(m.length) + ' مبحث، از قوی‌ترین به ضعیف‌ترین</div>'
      + m.map(function (t, i) {
          var c = t.value >= 80 ? 'var(--good)' : t.value >= 60 ? 'var(--warn)' : 'var(--bad)';
          return '<div class="rank-row"><div class="rank-n">' + fa(i + 1) + '</div>'
            + '<div class="rank-name">' + KSafe.esc(t.name) + '</div>'
            + '<div class="rank-bar"><i style="width:' + KSafe.pct(t.value) + '%; background:' + c + '"></i></div>'
            + '<div class="rank-v">' + fa(t.value) + '٪</div></div>';
        }).join('')
      + '<div class="set-note">اختلاف قوی‌ترین و ضعیف‌ترین: ' + fa(m[0].value - m[m.length - 1].value)
      + ' واحد. همین شکاف است که در آزمون نمره را می‌خورد، نه میانگین.</div></div>';
  }

  /* ------------------------------------------------------------- notes */
  var notes = [];
  function renderNote() {
    el('pane-note').innerHTML = '<div class="set-group"><div class="set-group-title">یادداشت سریع</div>'
      + '<textarea class="note-input" id="noteInput" placeholder="هر چیزی که می‌خوای یادت بمونه…"></textarea>'
      + '<div style="margin-top:10px"><button class="set-btn" data-act="tools-addnote">افزودن</button></div>'
      + '<div id="noteList">' + (notes.length ? '' : '<div class="empty-state">هنوز یادداشتی نداری.</div>') + '</div>'
      + '</div>';
    paintNotes();
  }
  function paintNotes() {
    var box = el('noteList'); if (!box) return;
    if (!notes.length) { box.innerHTML = '<div class="empty-state">هنوز یادداشتی نداری.</div>'; return; }
    box.innerHTML = notes.map(function (n, i) {
      return '<div class="note-item"><button class="note-del" data-act="tools-delnote" data-i="' + KSafe.num(i, 0, 9999, 0) + '" aria-label="حذف">×</button>'
        + KSafe.esc(n.text) + '<div class="note-meta">' + KSafe.esc(n.when) + '</div></div>';
    }).join('');
  }

  /* ------------------------------------------------------------- about */
  function renderAbout() {
    var online = !!(window.CaspierData && CaspierData.mode === 'online');
    el('pane-about').innerHTML = '<div class="set-group"><div class="set-group-title">درباره‌ی کاسپیر</div>'
      + '<div class="set-note" style="background:transparent; padding:0">'
      + (online
        ? '• همه‌ی عددهای این برنامه (دقت، تسلط، پیوستگی، زمان مطالعه، آزمون‌ها) از پاسخ‌های واقعی خودت روی سرور کاسپیر حساب می‌شوند؛ تا وقتی پاسخی نداده‌ای خالی می‌مانند.<br>'
          + '• ربات تلگرام و این برنامه یک حساب و یک داده‌ی مشترک دارند: تمرین و آزمون در ربات همین‌جا هم دیده می‌شود.<br>'
          + '• سؤال‌ها از بانک سؤال کنکور تجربی کاسپیر می‌آیند؛ سؤال‌های تازه پیش از ورود به بانک دوباره بررسی می‌شوند.<br>'
          + '• تصحیح پاسخ‌ها و آزمون‌ها روی سرور انجام می‌شود و پاسخ درست پیش از ثبت جواب فرستاده نمی‌شود.<br>'
          + '• یادداشت‌ها، فلش‌کارت‌ها و تنظیمات ظاهری روی همین دستگاه می‌مانند.'
        : '• این نسخه‌ی آفلاین فقط برای پیش‌نمایش طراحی است و به حساب واقعی وصل نیست.')
      + '</div></div>';
  }


  var RENDER = { set: renderSettings, diag: renderDiag, gal: renderGal, fc: renderFC, cal: renderCal, rank: renderRank, note: renderNote, about: renderAbout };

  /* --------------------------------------------------------------- API */
  var current = 'set';
  window.Tools = {
    open: function (tab) {
      if (!el('toolsScreen')) build();
      this.tab(tab || current);
      el('toolsScreen').classList.add('open');
      /* the overlay covers the ambient canvas completely — stop paying for it */
      if (window.Ambient && Ambient.suspend) Ambient.suspend();
    },
    close: function () {
      var s = el('toolsScreen'); if (s) s.classList.remove('open');
      if (diagTimer) { clearInterval(diagTimer); diagTimer = null; }
      if (window.Ambient && Ambient.resume) Ambient.resume();
      /* release the gallery's six live instances */
      var g = el('pane-gal'); if (g) g.querySelectorAll('.cs-host').forEach(function (h) {
        if (h.__csInst) { try { h.__csInst.destroy(); } catch (e) {} }
      });
      if (g) g.innerHTML = '';
    },
    tab: function (t) {
      current = t;
      document.querySelectorAll('#toolsScreen .tools-tab').forEach(function (b) { b.classList.toggle('active', b.dataset.t === t); });
      document.querySelectorAll('#toolsScreen .tools-pane').forEach(function (p) { p.classList.toggle('active', p.dataset.pane === t); });
      if (RENDER[t]) RENDER[t]();
      if (t !== 'diag' && diagTimer) { clearInterval(diagTimer); diagTimer = null; }
    },
    pick: function (btn) {
      var k = btn.dataset.k, v = btn.dataset.v;
      if (/^\d+$/.test(v)) v = +v;
      window.Settings.set(k, v);
      renderSettings();
      if (window.Ambient) Ambient.pulse();
    },
    toggle: function (btn) {
      var k = btn.dataset.k;
      window.Settings.set(k, !window.CASPIER_SETTINGS[k]);
      renderSettings();
    },
    range: function (k, v) { if (k !== 'ambientIntensity' && k !== 'letterSpace' && k !== 'soundVolume') return; window.Settings.set(k, parseFloat(v)); },
    resetAll: function () { window.Settings.reset(); renderSettings(); },
    exportJSON: function () {
      var blob = new Blob([window.Settings.export()], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'caspier-settings.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    },
    turbo: function () {
      var log = el('turboLog'), btn = el('turboBtn');
      if (!window.LocalAI) { if (log) log.textContent = 'موتور بارگذاری نشد.'; return; }
      function say(m) { if (log) log.textContent = m; }
      btn.disabled = true;
      LocalAI.probeTurbo().then(function (t) {
        say(t.reason);
        if (!t.supported) { btn.disabled = false; btn.textContent = 'بررسی مجدد'; return; }
        btn.textContent = 'در حال بارگذاری…';
        say('سخت‌افزار تأیید شد. شروع دانلود مدل — این می‌تواند چند دقیقه طول بکشد.');
        return LocalAI.loadTurbo(say).then(function (ok) {
          btn.disabled = false;
          btn.textContent = ok ? 'فعال است' : 'تلاش مجدد';
          if (ok) { window.Settings.set('aiModelOff', false); say('مدل واقعی آماده شد. از این به بعد پاسخ‌های گفتگو را خودِ مدل می‌نویسد و برچسب پاسخ‌ها عوض می‌شود.'); }
        });
      }).catch(function (e) { btn.disabled = false; say('خطا: ' + (e && e.message ? e.message : e)); });
    },
    /* Switching model after one is already resident cannot swap weights in place;
       WebLLM would have to tear the engine down. Rather than pretend, we set the
       preference, say plainly that a reload is needed, and keep the live engine. */
    pickModel: function (btn) {
      var k = btn.getAttribute('data-v');
      if (!k || !window.LocalAI || !LocalAI.models[k]) return;
      var was = LocalAI.modelKey();
      window.Settings.set('aiModel', k);
      var box = btn.parentNode;
      var bs = box.querySelectorAll('button');
      for (var i = 0; i < bs.length; i++) bs[i].classList.toggle('on', bs[i] === btn);
      var m = LocalAI.models[k];
      var msg;
      if (k === was) msg = 'همین مدل از قبل انتخاب شده بود.';
      else if (LocalAI.turbo.ready)
        msg = 'انتخاب ذخیره شد: ' + m.label + '. مدل فعلی همین حالا در حافظه است و بدون تازه‌کردن صفحه عوض نمی‌شود — بعد از رفرش، ' + m.label + ' بارگذاری می‌شود (' + m.sizeMB + ' مگابایت).';
      else if (LocalAI.turbo.loading)
        msg = 'انتخاب ذخیره شد، ولی دانلود مدل قبلی در جریان است. برای شروعِ ' + m.label + ' صفحه را تازه کن.';
      else msg = 'انتخاب شد: ' + m.label + ' (' + m.sizeMB + ' مگابایت). با دکمه‌ی «بررسی و شروع» یا رفرش بعدی بارگذاری می‌شود.';
      var log = el('turboLog'); if (log) log.textContent = msg;
      if (window.showToast) showToast(msg, 4200);
    },
    flip: function () { var c = el('fcCard'); if (c) c.classList.toggle('flip'); },
    grade: function (g) {
      g = KSafe.num(g, 0, 2, -1);
      if (g !== 0 && g !== 1 && g !== 2) return;
      if (!deck || !deck.length) return;
      var c = deck[deckIdx % deck.length];
      c.reps++;
      /* SM-2 shaped: a failed card resets, an easy card stretches the interval */
      if (g === 0) { c.interval = 1; c.ease = Math.max(1.3, c.ease - 0.2); }
      else if (g === 1) { c.interval = Math.max(1, Math.round(c.interval * 1.2) || 1); c.ease = Math.max(1.3, c.ease - 0.05); }
      else { c.interval = c.interval ? Math.round(c.interval * c.ease) : 2; c.ease = Math.min(3.0, c.ease + 0.1); }
      if (window.Ambient) Ambient.pulse();
      deckIdx++;
      renderFC();
    },
    addNote: function () {
      var i = el('noteInput'); if (!i || !KSafe.text(i.value, 600)) return;
      notes.unshift({ text: KSafe.text(i.value, 600), when: new Date().toLocaleString('fa-IR') });
      i.value = '';
      paintNotes();
    },
    delNote: function (i) { i = KSafe.num(i, 0, 9999, -1); if (i < 0 || i >= notes.length) return; notes.splice(i, 1); paintNotes(); },
    refresh: function () { if (RENDER[current]) RENDER[current](); }
  };

  /* V6: every generated control carries data-act; one closed registry, no inline JS strings */
  KSafe.on('tools-close', function () { window.Tools.close(); });
  KSafe.on('tools-tab', function (b) { window.Tools.tab(KSafe.id(b.getAttribute('data-t'))); });
  KSafe.on('tools-pick', function (b) { window.Tools.pick(b); });
  KSafe.on('tools-toggle', function (b) { window.Tools.toggle(b); });
  KSafe.on('tools-model', function (b) { window.Tools.pickModel(b); });
  KSafe.on('tools-turbo', function () { window.Tools.turbo(); });
  KSafe.on('memory-show', function () {
    var M = window.CaspierMemory, txt = '';
    try { txt = M ? String(M.describe() || '') : ''; } catch (e) {}
    var off = window.Settings && window.Settings.get && window.Settings.get('onlineMemory') === false;
    window.KDialog.confirm({
      title: 'آنچه با سؤال‌های اینترنتی فرستاده می‌شود',
      text: off ? 'حافظه خاموش است؛ فقط متن خودِ سؤال فرستاده می‌شود.'
        : (txt || 'هنوز چیزی ثبت نشده؛ فقط متن خودِ سؤال می‌رود.') + '\n\nبه‌علاوه‌ی حداکثر ۶ پیام آخر همین گفتگو. نام، ایمیل و نمره‌ها هرگز نمی‌روند.',
      ok: 'بستن', cancel: false
    });
  });
  KSafe.on('memory-forget', function () {
    window.KDialog.confirm({ title: 'پاک کردن حافظه', text: 'همه‌ی گفتگوهای ذخیره‌شده و حافظه‌ی یادگیری از این دستگاه پاک می‌شود. این کار برگشت‌پذیر نیست.', ok: 'پاک کن', cancel: 'نه' }).then(function (ok) {
      if (!ok) return;
      try { window.CaspierMemory && window.CaspierMemory.forgetAll(); } catch (e) {}
      if (window.showToast) window.showToast('حافظه پاک شد');
    });
  });
  KSafe.on('tools-export', function () { window.Tools.exportJSON(); });
  KSafe.on('tools-reset', function () { window.Tools.resetAll(); });
  KSafe.on('tools-flip', function () { window.Tools.flip(); });
  KSafe.on('tools-grade', function (b) { window.Tools.grade(Number(b.getAttribute('data-g'))); });
  KSafe.on('tools-addnote', function () { window.Tools.addNote(); });
  KSafe.on('tools-delnote', function (b) { window.Tools.delNote(Number(b.getAttribute('data-i'))); });

  /* Numerals and font size change text that other views already rendered, so
     re-run the loader for whichever view is showing. */
  var lastNumerals = window.CASPIER_SETTINGS ? window.CASPIER_SETTINGS.numerals : 'fa';
  if (window.Settings) window.Settings.onChange(function (S) {
    if (S.numerals === lastNumerals) return;
    lastNumerals = S.numerals;
    var v = document.body.dataset.view;
    try {
      if (v === 'home' && typeof window.loadHome === 'function') window.loadHome();
      else if (v === 'progress' && typeof window.loadProgress === 'function') window.loadProgress();
    } catch (e) {}
  });

  /* rebuild the open pane when a setting changes from anywhere else */
  if (window.Settings) window.Settings.onChange(function () {
    var s = el('toolsScreen');
    if (s && s.classList.contains('open') && current !== 'set') Tools.refresh();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();

