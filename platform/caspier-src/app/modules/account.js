/* Caspier — account module (online build only).
   Sign-in against the edge Worker — through the Telegram bot (number matching), automatically inside the Telegram Mini App,
   or with an SMS code — plus the account card in the profile, the waiting-list status, devices, cloud backup/restore,
   phone change, account deletion, PWA install help and service-worker registration.

   • Inert everywhere except the online build: it needs CaspierAccountConfig (written by ai-config.online.js) and removes it.
   • No innerHTML, no <form>, no inline handlers — every node is built with the DOM API (html-guard / CSP / Trusted Types stay intact).
   • The session cookie is HttpOnly and never visible here; this module only holds the CSRF token (in memory) the server hands out.
   • Caspier keeps working fully without an account: nothing here is a gate. */
(function (root) {
  'use strict';
  var D = root.document;
  var BOOT = root.CaspierAccountConfig;
  try { delete root.CaspierAccountConfig; } catch (e) { root.CaspierAccountConfig = undefined; }
  if (!D || !BOOT || BOOT.enabled !== true) return;

  /* Inside the Telegram Mini App the launch parameters travel in the URL hash (#tgWebAppData=…). They are read once, here, and kept for the tab
     (sessionStorage) so a reload still works. They are only ever sent to our own server, which verifies Telegram's signature. */
  var TGINIT = '';
  try {
    var hp = new root.URLSearchParams((root.location.hash || '').replace(/^#/, ''));
    TGINIT = hp.get('tgWebAppData') || '';
    if (TGINIT) { try { root.sessionStorage.setItem('caspier:tg-init', TGINIT); } catch (e) {} }
    else { try { TGINIT = root.sessionStorage.getItem('caspier:tg-init') || ''; } catch (e) {} }
    if (TGINIT.length > 4096 || TGINIT.indexOf('hash=') < 0) TGINIT = '';
  } catch (e) { TGINIT = ''; }
  var IN_TG = !!TGINIT;
  /* Telegram's own Mini App events, without its SDK (so the strict script CSP stays as it is). Unknown events are ignored by older clients. */
  function tgEvent(name, data) {
    if (!IN_TG) return;
    try {
      var payload = JSON.stringify(data || {});
      if (root.TelegramWebviewProxy && root.TelegramWebviewProxy.postEvent) root.TelegramWebviewProxy.postEvent(name, payload);
      else if (root.parent && root.parent !== root) root.parent.postMessage(JSON.stringify({ eventType: name, eventData: data || {} }), 'https://web.telegram.org');
    } catch (e) {}
  }
  if (IN_TG) {
    tgEvent('web_app_ready'); tgEvent('web_app_expand');
    tgEvent('web_app_setup_swipe_behavior', { allow_vertical_swipe: false });   // scrolling a long page must never fold the Mini App away
    D.documentElement.setAttribute('data-tg', '1');
    /* Telegram's safe areas (device notch / its own header in full screen) arrive as events; they become CSS variables the layout adds to env(). */
    var setInsets = function (prefix, d) {
      if (!d || typeof d !== 'object') return;
      ['top', 'bottom', 'left', 'right'].forEach(function (k) {
        var v = Number(d[k]); if (!(v >= 0 && v < 400)) v = 0;
        D.documentElement.style.setProperty('--tg-' + prefix + '-' + k.charAt(0), v + 'px');
      });
    };
    tgEvent('web_app_request_safe_area'); tgEvent('web_app_request_content_safe_area');
    /* Telegram paints its own header / bottom strip; give them Caspier's background so the app looks like one piece, in both themes (Caspier follows the system, not Telegram). */
    var chromeT = 0;
    var paintChrome = function () {
      try {
        var c = (root.getComputedStyle(D.documentElement).getPropertyValue('--bg') || '').trim();
        if (!/^#[0-9a-fA-F]{6}$/.test(c)) return;
        tgEvent('web_app_set_header_color', { color: c }); tgEvent('web_app_set_background_color', { color: c }); tgEvent('web_app_set_bottom_bar_color', { color: c });
      } catch (e) {}
    };
    var again = function () { clearTimeout(chromeT); chromeT = setTimeout(paintChrome, 120); };
    again();
    try { new root.MutationObserver(again).observe(D.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-contrast', 'data-glass', 'class'] }); } catch (e) {}
    try { var mq = root.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', again); } catch (e) {}

    /* ---- host layer: what makes it feel native rather than embedded ---- */
    /* 0. Telegram's own day/night: «auto» follows it (settings.js reads html[data-tg-scheme]). */
    var schemeOf = function (bg) {
      var m = /^#([0-9a-f]{6})$/i.exec(String(bg || '')); if (!m) return '';
      var n = parseInt(m[1], 16);
      return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255 < 0.5 ? 'dark' : 'light';
    };
    var setScheme = function (sc) {
      if (!sc) return;
      D.documentElement.setAttribute('data-tg-scheme', sc);
      if (root.Settings && root.Settings.apply) root.Settings.apply('theme'); else D.documentElement.setAttribute('data-theme', sc);
    };
    try {
      var rawTP = hp.get('tgWebAppThemeParams');
      if (rawTP) { try { root.sessionStorage.setItem('caspier:tg-theme', rawTP); } catch (e) {} }
      else { try { rawTP = root.sessionStorage.getItem('caspier:tg-theme') || ''; } catch (e) { rawTP = ''; } }
      if (rawTP && rawTP.length <= 2048) setScheme(schemeOf(JSON.parse(rawTP).bg_color));
    } catch (e) {}
    /* 1. Haptics — the Telegram engine instead of navigator.vibrate (absent on iOS, one coarse motor on Android). Call sites stay untouched;
          the pattern tells what it means: a short tick = selection, ~18 = correct, [14,40,14] = wrong, longer = warning. */
    if (root.TelegramWebviewProxy) {
      try {
        Object.defineProperty(root.navigator, 'vibrate', { configurable: true, value: function (p) {
          var a = Array.isArray(p) ? p : [p], sum = 0, i;
          for (i = 0; i < a.length; i++) sum += +a[i] || 0;
          if (sum <= 0) return true;
          var h;
          if (a.length === 1) h = sum <= 10 ? { type: 'selection_change' } : sum < 35 ? { type: 'notification', notification_type: 'success' } : { type: 'impact', impact_style: 'heavy' };
          else h = (a.length === 3 && sum < 100) ? { type: 'notification', notification_type: 'error' } : { type: 'notification', notification_type: 'warning' };
          tgEvent('web_app_trigger_haptic_feedback', h);
          return true;
        } });
      } catch (e) {}
    }
    /* 2. Telegram's own back button follows the Tools screen; 3. live theme changes. Telegram calls Telegram.WebView.receiveEvent
          (the SDK defines it; we do without the SDK, so we define it). */
    var backShown = false;
    var syncBack = function () {
      var s = D.getElementById('toolsScreen'), want = !!(s && s.classList.contains('open'));
      if (want === backShown) return;
      backShown = want; tgEvent('web_app_setup_back_button', { is_visible: want });
    };
    var attachBack = function () {
      try { var ts = D.getElementById('toolsScreen'); if (ts) new root.MutationObserver(syncBack).observe(ts, { attributes: true, attributeFilter: ['class'] }); } catch (e) {}
    };
    if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', attachBack); else attachBack();
    /* 4. Closing the Mini App in the middle of an exam asks first (an unfinished exam is not saved until «ثبت کن»). */
    var closeGuard = false, guardT = 0;
    var syncGuard = function () {
      var live = !!D.querySelector('#examScreen.open #examLive.active');
      if (live === closeGuard) return;
      closeGuard = live; tgEvent('web_app_setup_closing_confirmation', { need_confirmation: live });
    };
    var attachGuard = function () {
      try {
        var es = D.getElementById('examScreen');
        if (es) new root.MutationObserver(function () { clearTimeout(guardT); guardT = setTimeout(syncGuard, 120); }).observe(es, { attributes: true, attributeFilter: ['class'], subtree: true });
      } catch (e) {}
    };
    if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', attachGuard); else attachGuard();
    var onHostEvent = function (type, data) {
      try {
        if (type === 'back_button_pressed') { if (root.Tools && root.Tools.close) root.Tools.close(); }
        else if (type === 'theme_changed') setScheme(schemeOf(data && data.theme_params && data.theme_params.bg_color));
        else if (type === 'safe_area_changed') setInsets('safe', data);
        else if (type === 'content_safe_area_changed') setInsets('content', data);
      } catch (e) {}
    };
    var tgRoot = root.Telegram = root.Telegram || {};
    (tgRoot.WebView = tgRoot.WebView || {}).receiveEvent = onHostEvent;
    root.addEventListener('message', function (e) {                       // Telegram Web (iframe) delivers the same events by postMessage
      if (e.origin !== 'https://web.telegram.org') return;
      try { var m = JSON.parse(e.data); if (m && typeof m.eventType === 'string') onHostEvent(m.eventType, m.eventData || {}); } catch (x) {}
    });
  }
  function openTgLink(url) {                                                    // inside Telegram, open bot links in Telegram itself
    var m = /^https:\/\/t\.me\/([A-Za-z0-9_]{4,64})(\?[A-Za-z0-9_=&-]*)?$/.exec(url);
    if (IN_TG && m) { tgEvent('web_app_open_tg_link', { path_full: '/' + m[1] + (m[2] || '') }); return true; }
    return false;
  }

  /* ------------------------------------------------------------------ small helpers */
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function fa(v) { return String(v).replace(/\d/g, function (d) { return FA[d]; }); }
  function ascii(s) { return String(s == null ? '' : s).replace(/[۰-۹]/g, function (c) { return c.charCodeAt(0) - 1776; }).replace(/[٠-٩]/g, function (c) { return c.charCodeAt(0) - 1632; }); }
  function reduced() { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches || D.documentElement.getAttribute('data-motion') === 'still'; } catch (e) { return false; } }

  /* el('div', {class:'x', text:'…', on:{click:fn}, 'aria-label':'…'}, child, child…) */
  function el(tag, props) {
    var n = D.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k]; if (v === undefined || v === null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'on') Object.keys(v).forEach(function (ev) { n.addEventListener(ev, v[ev]); });
      else n.setAttribute(k, v === true ? '' : String(v));
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i]; if (c === null || c === undefined || c === false) continue;
      n.appendChild(typeof c === 'string' ? D.createTextNode(c) : c);
    }
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function toast(t, ms) { try { if (root.showToast) root.showToast(t, ms || 2400); } catch (e) {} }

  /* Iranian mobile numbers: same grammar as the server (which re-validates everything). */
  function normalizePhone(raw) {
    var s = ascii(raw).replace(/[\s\-().‌‎‏‪-‮]/g, '');
    if (s.charAt(0) === '+') s = s.slice(1);
    if (s.indexOf('0098') === 0) s = s.slice(4); else if (s.indexOf('98') === 0 && s.length > 10) s = s.slice(2);
    if (s.charAt(0) === '0') s = s.slice(1);
    if (!/^(9[0-4]\d{8}|99\d{8})$/.test(s)) return null;
    return { national: s, local: '0' + s, mask: '0' + s.slice(0, 3) + '***' + s.slice(-4), pretty: '۰' + fa(s.slice(0, 3)) + ' ' + fa(s.slice(3, 6)) + ' ' + fa(s.slice(6)) };
  }
  function span(secs) {
    secs = Math.max(1, Math.round(secs));
    if (secs < 90) return fa(secs) + ' ثانیه';
    if (secs < 5400) return fa(Math.ceil(secs / 60)) + ' دقیقه';
    if (secs < 129600) return fa(Math.ceil(secs / 3600)) + ' ساعت';
    return fa(Math.ceil(secs / 86400)) + ' روز';
  }
  function ago(iso) {
    var t = Date.parse(iso); if (!isFinite(t)) return '';
    var d = (Date.now() - t) / 1000;
    if (d < 90) return 'همین الان';
    if (d < 3600) return fa(Math.round(d / 60)) + ' دقیقه پیش';
    if (d < 86400) return fa(Math.round(d / 3600)) + ' ساعت پیش';
    if (d < 86400 * 30) return fa(Math.round(d / 86400)) + ' روز پیش';
    try { return new Date(t).toLocaleDateString('fa-IR'); } catch (e) { return ''; }
  }
  function clock(secs) { secs = Math.max(0, Math.ceil(secs)); var m = Math.floor(secs / 60), s = secs % 60; return fa((m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s); }

  /* ------------------------------------------------------------------ server talk */
  var csrf = '', maintReload = false;
  /* maintenance mode: the server answers "updating" (503 + x-caspier-maintenance: 1); one reload shows its updating page, which comes back by itself */
  function maintenanceCheck(r) {
    try { if (!maintReload && r && r.status === 503 && r.headers && r.headers.get('x-caspier-maintenance') === '1') { maintReload = true; setTimeout(function () { root.location.reload(); }, 400); } } catch (e) { /* never break a request */ }
  }
  /* a passing hiccup (no network, «busy», a queue) is retried quietly with growing, randomised pauses so a whole class reconnecting at
     once does not knock again in the same second. Only reads and requests the server marks as safe to repeat (busy / AI queue) are retried. */
  function api(method, path, body, timeoutMs) {
    var tries = 0;
    function go() {
      return api1(method, path, body, timeoutMs).then(function (r) {
        var e = r.body && r.body.error, again = (method === 'GET' && (r.status === 0 || r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504) && e !== 'maintenance')
          || ((e === 'busy' || e === 'ai_queue') && r.body && +r.body.retryAfter > 0);   /* only when the server marked it safe to repeat (retryAfter) */
        if (!again || tries >= 2 || r.status === 401 || r.status === 403) return r;
        tries++;
        var ra = r.body && +r.body.retryAfter > 0 ? Math.min(8, +r.body.retryAfter) * 1000 : 0;
        var wait = Math.max(ra, 700 * Math.pow(2, tries - 1)) * (0.7 + Math.random() * 0.6);
        return new Promise(function (res) { setTimeout(res, wait); }).then(go);
      });
    }
    return go();
  }
  function api1(method, path, body, timeoutMs) {
    var ac = new root.AbortController(), to = setTimeout(function () { ac.abort(); }, timeoutMs || 15000);
    var init = { method: method, credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ac.signal, headers: {} };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    if (method !== 'GET' && csrf) init.headers['x-csrf-token'] = csrf;
    return root.fetch(path, init).then(function (r) {
      maintenanceCheck(r);
      return r.json().catch(function () { return null; }).then(function (j) { return { status: r.status, ok: !!(r.ok && j && j.ok !== false), body: j || {} }; });
    }).catch(function () { return { status: 0, ok: false, body: {} }; }).then(function (x) { clearTimeout(to); return x; });
  }
  function why(res, ctx) {                                    // one place that turns server answers into human sentences
    var e = res.body && res.body.error, ra = res.body && res.body.retryAfter;
    if (res.status === 0) return 'به سرور وصل نشدیم. اینترنتت را بررسی کن و دوباره امتحان کن.';
    if (e === 'invalid_phone') return 'این شماره‌ی موبایل معتبر نیست. مثل ۰۹۱۲۳۴۵۶۷۸۹ بنویس.';
    if (e === 'invalid_code') return 'کد درست نیست یا منقضی شده است.';
    if (e === 'too_soon') return 'کد قبلی هنوز معتبر است. کمی صبر کن تا بتوانی دوباره بخواهی.';
    if (e === 'rate_limited') return 'چند بار پشت‌سر هم تلاش کردی. ' + (ra ? span(ra) + ' دیگر' : 'کمی بعد') + ' دوباره امتحان کن.';
    if (e === 'sms_unavailable' || e === 'sms_not_configured') return 'الان نمی‌توانیم پیامک بفرستیم. چند دقیقه دیگر دوباره امتحان کن.';
    if (e === 'phone_unavailable') return 'این شماره قابل استفاده نیست. شماره‌ی دیگری را امتحان کن.';
    if (e === 'unauthenticated') return 'نشستت تمام شده؛ دوباره وارد شو.';
    if (e === 'not_approved') return res.body.status === 'rejected' ? 'درخواست دسترسی این حساب تأیید نشده است.' : 'حسابت هنوز منتظر تأیید است؛ بعد از تأیید این بخش باز می‌شود.';
    if (e === 'registration_closed') return 'ثبت‌نام جدید فعلاً بسته است. اگر قبلاً حساب داشتی با همان شماره وارد شو.';
    if (e === 'telegram_not_configured') return 'ورود با تلگرام هنوز فعال نشده است.';
    if (e === 'bad_init_data') return 'تلگرام اطلاعات ورود را تأیید نکرد. مینی‌اپ را ببند و دوباره باز کن.';
    if (e === 'conflict') return 'نسخه‌ی ابری از جای دیگری تغییر کرده است.';
    if (e === 'bad_sync') return 'حجم داده بیشتر از حدِ پشتیبان‌گیری است.';
    if (res.status === 403) return 'درخواست پذیرفته نشد. صفحه را دوباره باز کن.';
    if (res.status >= 500) return 'مشکلی از سمت سرور پیش آمد. کمی بعد دوباره امتحان کن.';
    return ctx === 'code' ? 'تأیید انجام نشد. دوباره امتحان کن.' : 'انجام نشد. دوباره امتحان کن.';
  }

  /* ------------------------------------------------------------------ state */
  var S = { cfg: null, me: null, phase: 'loading', checkedAt: 0, installEvt: null, tgError: '' };   // phase: loading | guest | user | tgunlinked | offline | off
  function botLink(start) { var b = S.cfg && S.cfg.bot; return b && /^[A-Za-z0-9_]{4,64}$/.test(b) ? 'https://t.me/' + b + (start ? '?start=' + start : '') : ''; }
  function openBot(start) {
    var u = botLink(start); if (!u) return;
    if (openTgLink(u)) return;
    openPage(u);
  }
  function openPage(u) { try { var w = root.open(u, '_blank', 'noopener,noreferrer'); if (!w) root.location.href = u; } catch (e) { root.location.href = u; } }
  function channels() { return (S.cfg && S.cfg.channels) || { telegram: false, sms: true }; }
  var lastStatus = '';
  var listeners = [];
  function emit() { listeners.forEach(function (f) { try { f(); } catch (e) {} }); paintCard(); }

  /* The server hands the app only to approved sessions. When this session stops being approved (admin suspended / rejected it, the door was
     closed on waiting accounts, or the session ended elsewhere) the next page load is the gate — so ask for it, at most once every 5 minutes. */
  function backToGate() {
    try { var t = +root.sessionStorage.getItem('kg_back') || 0; if (Date.now() - t < 300000) return; root.sessionStorage.setItem('kg_back', String(Date.now())); } catch (e) { return; }
    root.location.reload();
  }
  /* The data kept on this device belongs to ONE account. When the server says a different account is signed in now (another Telegram
     account on the same phone, or a sign-out / sign-in), the previous account's local records are removed and the page starts again,
     so nobody ever sees or inherits someone else's chats, notes, tasks or profile. */
  var restarted = false;
  function restartOnce() {
    if (restarted) return; restarted = true;                  // once per page load: after the reload the cookie and the stored owner agree, so it cannot loop
    try { root.location.reload(); } catch (e) {}
  }
  function noteOwner(tag, switched) {
    var changed = false;
    try { changed = !!(root.CaspierStore && root.CaspierStore.switchOwner && root.CaspierStore.switchOwner(tag)); } catch (e) { changed = false; }
    if (changed || switched) restartOnce();
    return changed || !!switched;
  }
  function loadMe() {
    return api('GET', '/api/me?soft=1').then(function (r) {
      S.checkedAt = Date.now();
      if (r.ok && r.body.user && r.body.owner) noteOwner(r.body.owner, false);
      var was = S.phase === 'user';
      if (r.ok && r.body.user) { S.me = r.body.user; csrf = r.body.csrf || csrf; S.phase = 'user'; noteStatus(); if (S.me.status && S.me.status !== 'approved') backToGate(); }
      else if (r.ok || r.status === 401) { S.me = null; csrf = ''; S.phase = 'guest'; if (was) backToGate(); }
      else if (r.status === 0) { S.phase = S.me ? 'user' : 'offline'; }
      else { S.phase = S.me ? 'user' : 'guest'; }
    });
  }
  function noteStatus() {                                     // the moment the admin approves, the person hears about it
    var st = S.me && S.me.status;
    if (lastStatus === 'pending' && st === 'approved') toast('دسترسی‌ات تأیید شد 🎉 حالا پشتیبان‌گیری، پنل و مشاور آنلاین فعال است.', 4200);
    lastStatus = st || '';
  }
  function miniLogin(quiet) {                                      // inside the Mini App Telegram has already told us who this is (signed, verified by the server)
    return api('POST', '/api/auth/tg/webapp', { initData: TGINIT }, 20000).then(function (r) {
      if (r.ok && r.body.linked) {
        csrf = r.body.csrf || ''; S.me = { phoneMask: r.body.user.phoneMask, status: r.body.user.status, position: r.body.user.position || null, tgLinked: true };
        S.phase = 'user'; S.checkedAt = Date.now(); lastStatus = S.me.status;
        if (!noteOwner(r.body.owner, r.body.switched === true) && !quiet) toast('با تلگرام وارد شدی', 2200);
      } else if (r.ok) { S.me = null; csrf = ''; S.phase = 'tgunlinked'; if (r.body.switched === true) restartOnce(); }
      else {
        if (r.body && r.body.error === 'bad_init_data') { try { root.sessionStorage.removeItem('caspier:tg-init'); } catch (e) {} }
        S.tgError = r.status === 0 ? '' : why(r); S.phase = 'guest';
      }
    });
  }
  function boot() {
    return api('GET', '/api/config').then(function (r) {
      if (!r.ok) { S.phase = r.status === 0 ? 'offline' : 'off'; return; }
      S.cfg = r.body;
      if (!r.body.login) { S.phase = 'off'; return; }
      /* Inside Telegram the signed initData — not an old cookie — decides whose account this is: two Telegram accounts on one phone
         share the webview's cookies, so the sign-in is confirmed on every open (the server re-uses a live session of the same account). */
      if (IN_TG && channels().telegram) {
        return miniLogin(true).then(function () { if (S.phase === 'guest') return loadMe().then(function () { if (S.phase === 'user') S.tgError = ''; }); });
      }
      return loadMe();
    }).then(emit);
  }
  function refreshSoon() { if (S.phase === 'off') return; if (Date.now() - S.checkedAt < 45000) return; (S.cfg ? loadMe() : boot()).then(emit); }

  /* ------------------------------------------------------------------ sheet shell (DOM API only) */
  var SH = null;                                              // {host, panel, title, back, body, opener, trail, timers, token}
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

  function ensureSheet() {
    if (SH) return SH;
    var title = el('h2', { class: 'sheet-title cs-title', id: 'csTitle' });
    var back = el('button', { type: 'button', class: 'cs-back', 'aria-label': 'بازگشت', hidden: true, text: '›' });
    var close = el('button', { type: 'button', class: 'close-x cs-close', 'aria-label': 'بستن', text: '✕' });
    var body = el('div', { class: 'cs-body' });
    var panel = el('div', { class: 'modal-sheet cs-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'csTitle' },
      el('div', { class: 'modal-head cs-head' }, back, title, close), body);
    var host = el('div', { class: 'modal-overlay kdlg cs-overlay', id: 'csSheet' }, panel);
    D.body.appendChild(host);
    SH = { host: host, panel: panel, title: title, back: back, body: body, opener: null, trail: [], timers: [], token: 0 };
    close.addEventListener('click', function () { closeSheet(); });
    back.addEventListener('click', function () { if (SH.trail.length > 1) { SH.trail.pop(); var p = SH.trail.pop(); go(p.name, p.params); } });
    host.addEventListener('mousedown', function (e) { if (e.target === host && !SH.busy) closeSheet(); });
    host.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); if (!SH.busy) closeSheet(); return; }
      if (e.key !== 'Tab') return;
      var f = [].slice.call(panel.querySelectorAll(FOCUSABLE)).filter(function (x) { return !x.hidden && x.offsetParent !== null; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && D.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && D.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    return SH;
  }
  function stopTimers() { if (!SH) return; SH.timers.forEach(function (t) { clearInterval(t); clearTimeout(t); }); SH.timers = []; }
  function openSheet(name, params) {
    var s = ensureSheet();
    if (!s.host.classList.contains('open')) { s.opener = D.activeElement; s.trail = []; }
    s.host.classList.add('open'); s.host.removeAttribute('aria-hidden');
    go(name, params);
  }
  function closeSheet() {
    if (!SH) return; stopTimers(); SH.token++; SH.busy = false;
    SH.host.classList.remove('open'); SH.host.setAttribute('aria-hidden', 'true'); SH.trail = [];
    var o = SH.opener; SH.opener = null; if (o && o.focus) try { o.focus(); } catch (e) {}
    paintCard();
  }
  function go(name, params) {
    var s = ensureSheet(); stopTimers(); s.token++; s.busy = false;
    var screen = SCREENS[name]; if (!screen) return;
    s.trail.push({ name: name, params: params });
    clear(s.body);
    s.back.hidden = !(screen.back && s.trail.length > 1);
    s.title.textContent = screen.title(params || {});
    s.body.className = 'cs-body cs-in';
    var focusEl = screen.render(s.body, params || {}, s.token);
    s.panel.scrollTop = 0;
    if (focusEl && focusEl.focus) setTimeout(function () { try { focusEl.focus({ preventScroll: true }); } catch (e) {} }, reduced() ? 0 : 160);
  }
  function stale(token) { return !SH || SH.token !== token; }
  function setBusy(btn, on, label) {
    if (!btn) return; btn.disabled = !!on; btn.classList.toggle('is-busy', !!on);
    btn.setAttribute('aria-busy', on ? 'true' : 'false');
    if (label !== undefined) { var t = btn.querySelector('.cs-btn-t'); if (t) t.textContent = label; }
    if (SH) SH.busy = !!on;
  }
  function button(label, kind, onClick, extra) {
    var b = el('button', { type: 'button', class: 'cs-btn' + (kind ? ' ' + kind : ''), on: { click: onClick } },
      el('span', { class: 'cs-spin', 'aria-hidden': 'true' }), el('span', { class: 'cs-btn-t', text: label }));
    if (extra) Object.keys(extra).forEach(function (k) { b.setAttribute(k, extra[k]); });
    return b;
  }
  function note(text, cls) { return el('p', { class: 'cs-note' + (cls ? ' ' + cls : ''), text: text }); }
  function errBox() { return el('p', { class: 'cs-err', role: 'alert', 'aria-live': 'assertive' }); }
  function showErr(box, text) { box.textContent = text || ''; box.classList.toggle('on', !!text); }
  function shake(node) { if (reduced()) return; node.classList.remove('cs-shake'); void node.offsetWidth; node.classList.add('cs-shake'); }

  /* ------------------------------------------------------------------ OTP boxes */
  function otpBoxes(len, onChange, onFull) {
    var wrap = el('div', { class: 'cs-otp', dir: 'ltr', role: 'group', 'aria-label': 'کد تأیید' });
    var boxes = [];
    function value() { return boxes.map(function (b) { return b.value; }).join(''); }
    function fill(from, digits) {
      var i = from; for (var k = 0; k < digits.length && i < len; k++, i++) boxes[i].value = digits.charAt(k);
      var next = Math.min(i, len - 1); boxes[next].focus();
      changed();
    }
    function changed() { var v = value(); boxes.forEach(function (b) { b.classList.toggle('has', !!b.value); }); onChange(v); if (v.length === len && /^\d+$/.test(v)) onFull(v); }
    for (var i = 0; i < len; i++) (function (idx) {
      var inp = el('input', { class: 'cs-otp-i', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: len, autocomplete: idx === 0 ? 'one-time-code' : 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': 'رقم ' + fa(idx + 1) + ' از ' + fa(len), enterkeyhint: 'done' });
      inp.addEventListener('input', function () {
        var d = ascii(inp.value).replace(/\D/g, '');
        if (!d) { inp.value = ''; changed(); return; }
        inp.value = ''; fill(idx, d);
      });
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Backspace' && !inp.value && idx > 0) { e.preventDefault(); boxes[idx - 1].value = ''; boxes[idx - 1].focus(); changed(); }
        else if (e.key === 'ArrowLeft' && idx > 0) { e.preventDefault(); boxes[idx - 1].focus(); }
        else if (e.key === 'ArrowRight' && idx < len - 1) { e.preventDefault(); boxes[idx + 1].focus(); }
      });
      inp.addEventListener('paste', function (e) {
        var t = (e.clipboardData && e.clipboardData.getData('text')) || ''; var d = ascii(t).replace(/\D/g, '');
        if (!d) return; e.preventDefault(); boxes.forEach(function (b) { b.value = ''; }); fill(0, d);
      });
      inp.addEventListener('focus', function () { try { inp.select(); } catch (e) {} });
      boxes.push(inp); wrap.appendChild(inp);
    })(i);
    return { el: wrap, boxes: boxes, value: value, reset: function () { boxes.forEach(function (b) { b.value = ''; b.classList.remove('has'); }); boxes[0].focus(); onChange(''); }, focus: function () { boxes[0].focus(); } };
  }

  /* ------------------------------------------------------------------ screens */
  var SCREENS = {};

  /* — sign in: phone — */
  SCREENS.login = {
    title: function (p) { return p.change ? 'تغییر شماره‌ی موبایل' : 'ورود به کاسپیر'; },
    back: false,
    render: function (body, p, token) {
      var ch = channels(), tb = null;
      if (p.change && !ch.sms) {                                              // without SMS the number is changed where it was proven: in the bot
        body.appendChild(el('p', { class: 'cs-lead', text: 'شماره‌ات را همان‌جا که تأیید کردی عوض می‌کنی: در ربات تلگرام، از بخش «حساب»، گزینه‌ی «تغییر شماره» را بزن و شماره‌ی تازه‌ات را بفرست.' }));
        var ob = button('باز کردن ربات', 'primary', function () { openBot(); }); body.appendChild(ob); return ob;
      }
      if (!p.change && ch.telegram) {
        body.appendChild(el('p', { class: 'cs-lead', text: 'با ربات تلگرام وارد شو؛ بدون رمز عبور و بدون پیامک. یک عدد را در ربات انتخاب می‌کنی و تمام.' }));
        tb = button('ورود با تلگرام', 'primary', function () { go('tg'); }); body.appendChild(tb);
        if (S.cfg && S.cfg.access === 'waitlist') body.appendChild(note('حساب‌های تازه اول در لیست انتظار می‌روند و بعد از تأیید مدیر فعال می‌شوند.', 'quiet'));
        if (S.cfg && S.cfg.access === 'closed') body.appendChild(note('ثبت‌نام جدید فعلاً بسته است؛ اگر قبلاً حساب داشتی می‌توانی وارد شوی.', 'quiet'));
        if (!ch.sms) return tb;
        body.appendChild(el('div', { class: 'cs-or', 'aria-hidden': 'true' }, el('span', { text: 'یا با پیامک' })));
      }
      var err = errBox(), btn;
      var input = el('input', { class: 'cs-phone-i', type: 'tel', inputmode: 'numeric', autocomplete: 'tel-national', dir: 'ltr', placeholder: '۹۱۲ ۳۴۵ ۶۷۸۹', maxlength: 24, 'aria-label': 'شماره‌ی موبایل', 'aria-describedby': 'csPhoneHint', enterkeyhint: 'send', value: p.prefill || '' });
      var field = el('div', { class: 'cs-phone', dir: 'ltr' }, el('span', { class: 'cs-cc', text: '+۹۸', 'aria-hidden': 'true' }), input);
      function valid() { return !!normalizePhone(input.value); }
      function sync() { btn.disabled = !valid(); showErr(err, ''); }
      function submit() {
        var ph = normalizePhone(input.value);
        if (!ph) { showErr(err, why({ status: 400, body: { error: 'invalid_phone' } })); shake(field); input.focus(); return; }
        setBusy(btn, true, 'در حال ارسال…'); showErr(err, '');
        api('POST', p.change ? '/api/account/phone/request' : '/api/auth/otp/request', { phone: ph.local }).then(function (r) {
          if (stale(token)) return; setBusy(btn, false, 'ارسال کد');
          if (r.ok) { go('code', { phone: ph, change: !!p.change, length: r.body.length || 6, resendIn: r.body.resendIn || 60, expiresIn: r.body.expiresIn || 180 }); return; }
          if (r.body.error === 'too_soon') { go('code', { phone: ph, change: !!p.change, length: (S.cfg && S.cfg.otpLength) || 6, resendIn: r.body.retryAfter || 30, expiresIn: 180, reused: true }); return; }
          if (r.status === 401 && p.change) { sessionLost(); return; }
          showErr(err, why(r, 'phone')); shake(field);
        });
      }
      btn = button('ارسال کد', 'primary', submit, { disabled: '' });
      input.addEventListener('input', sync);
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !btn.disabled) { e.preventDefault(); submit(); } });
      body.appendChild(el('p', { class: 'cs-lead', text: p.change ? 'شماره‌ی تازه‌ات را بنویس تا کد تأیید را به همان بفرستیم. با تغییر شماره، بقیه‌ی دستگاه‌ها از حسابت خارج می‌شوند.' : 'شماره‌ی موبایلت را بنویس تا یک کد تأیید برایت پیامک کنیم. رمز عبور لازم نیست.' }));
      body.appendChild(el('label', { class: 'cs-label', for: input.id = 'csPhone', text: 'شماره‌ی موبایل' }));
      body.appendChild(field);
      body.appendChild(el('p', { class: 'cs-hint', id: 'csPhoneHint', text: 'با ۰۹ یا ۹ شروع کن؛ هر دو درست است.' }));
      body.appendChild(err); body.appendChild(btn);
      body.appendChild(note('شماره‌ات فقط برای فرستادن کد استفاده می‌شود و در سرور به‌شکل رمزنگاری‌شده می‌ماند.', 'quiet'));
      if (p.prefill) sync();
      return tb || input;
    }
  };

  /* — sign in with Telegram: the page shows a number, the bot offers four, only the right one signs you in — */
  var TGLINK_RE = /^https:\/\/t\.me\/[A-Za-z0-9_]{4,64}\?start=L[A-Za-z0-9_-]{16,40}$/;
  SCREENS.tg = {
    title: function () { return 'ورود با تلگرام'; }, back: true,
    render: function (body, p, token) {
      var err = errBox(), nonce = '', secret = '', pollT = null, endAt = 0, startedAt = Date.now(), done = false;
      var numEl = el('div', { class: 'cs-match-n', dir: 'ltr', 'aria-live': 'polite', text: '…' });
      var statusEl = el('p', { class: 'cs-note', role: 'status', text: 'در حال آماده‌سازی…' });
      var clockEl = el('p', { class: 'cs-note quiet', text: '' });
      var open = el('a', { class: 'cs-btn primary cs-disabled', href: '#', target: '_blank', rel: 'noopener noreferrer', 'aria-disabled': 'true' },
        el('span', { class: 'cs-btn-t', text: 'باز کردن تلگرام' }));
      var retry = button('دوباره امتحان کن', 'ghost', function () { if (SH && SH.trail.length) SH.trail.pop(); go('tg'); }); retry.hidden = true;
      var box = el('div', { class: 'cs-match', role: 'group', 'aria-label': 'عدد تطبیق' }, el('span', { class: 'cs-match-l', text: 'عدد تو' }), numEl);
      var steps = el('ol', { class: 'cs-steps' },
        el('li', { text: 'روی «باز کردن تلگرام» بزن و در ربات «Start» را بزن.' }),
        el('li', { text: 'ربات چند عدد نشان می‌دهد؛ همین عددی را که اینجا می‌بینی انتخاب کن.' }),
        el('li', { text: 'بعدش این صفحه خودش وارد می‌شود. اگر اولین بار است، ربات شماره‌ات را هم می‌خواهد.' }));
      body.appendChild(steps); body.appendChild(open); body.appendChild(box); body.appendChild(statusEl); body.appendChild(clockEl); body.appendChild(err); body.appendChild(retry);
      body.appendChild(note('این عدد را فقط وقتی در ربات بزن که خودت همین الان از همین صفحه ورود را شروع کرده‌ای. اگر کسی از تو خواست عددی را تأیید کنی، تأیید نکن.', 'quiet'));
      function fail(text) {
        done = true; clearTimeout(pollT); open.classList.add('cs-disabled'); open.setAttribute('aria-disabled', 'true'); numEl.textContent = '—'; box.classList.add('dim');
        statusEl.textContent = ''; clockEl.textContent = ''; showErr(err, text); retry.hidden = false; try { retry.focus(); } catch (e) {}
      }
      function paintClock() {
        if (done) return;
        var left = Math.max(0, Math.round((endAt - Date.now()) / 1000));
        clockEl.textContent = 'اعتبار این ورود: ' + clock(left);
        if (left <= 0) fail('زمان این ورود تمام شد. دوباره امتحان کن.');
      }
      function schedule(ms) { clearTimeout(pollT); pollT = setTimeout(poll, ms); SH.timers.push(pollT); }
      function poll() {
        if (done || stale(token)) return;
        api('POST', '/api/auth/tg/poll', { nonce: nonce, secret: secret }, 12000).then(function (r) {
          if (done || stale(token)) return;
          if (!r.ok) { if (r.status === 0 || r.status >= 500) { schedule(4000); return; } if (r.body.error === 'rate_limited') { schedule(8000); return; } fail(why(r)); return; }
          var st = r.body.status;
          if (st === 'done') {
            done = true; csrf = r.body.csrf || ''; S.me = { phoneMask: r.body.user.phoneMask, status: r.body.user.status, position: null, tgLinked: true }; S.phase = 'user'; S.checkedAt = Date.now(); lastStatus = S.me.status;
            closeSheet(); toast(S.me.status === 'pending' ? 'وارد شدی. حسابت در لیست انتظار است.' : 'خوش آمدی!', 3000); emit(); loadMe().then(emit); return;
          }
          if (st === 'failed') { fail('عدد اشتباه انتخاب شد یا ورود در ربات لغو شد. برای امنیت، باید از اول شروع کنی.'); return; }
          if (st === 'expired' || st === 'gone') { fail('زمان این ورود تمام شد. دوباره امتحان کن.'); return; }
          statusEl.textContent = st === 'matched' ? 'عدد درست بود ✓ حالا در ربات شماره‌ات را بفرست (فقط بار اول لازم است).' : 'منتظر انتخاب عدد در ربات تلگرام…';
          schedule(D.hidden ? 5000 : (Date.now() - startedAt > 60000 ? 3000 : 2000));
        });
      }
      function onVis() { if (stale(token) || done) { D.removeEventListener('visibilitychange', onVis); return; } if (!D.hidden) schedule(150); }
      D.addEventListener('visibilitychange', onVis);
      api('POST', '/api/auth/tg/start', {}, 15000).then(function (r) {
        if (stale(token)) return;
        if (!r.ok || !TGLINK_RE.test(r.body.link || '')) { fail(r.ok ? 'ورود با تلگرام الان در دسترس نیست.' : why(r)); return; }
        nonce = r.body.nonce; secret = r.body.secret; numEl.textContent = fa(r.body.number); endAt = Date.now() + (r.body.expiresIn || 300) * 1000;
        open.href = r.body.link; open.classList.remove('cs-disabled'); open.removeAttribute('aria-disabled');
        open.addEventListener('click', function (ev) { if (openTgLink(r.body.link)) ev.preventDefault(); });
        statusEl.textContent = 'منتظر انتخاب عدد در ربات تلگرام…'; paintClock();
        var ck = setInterval(paintClock, 1000); SH.timers.push(ck);
        schedule(2500);
      });
      return open;
    }
  };

  /* — sign in: code — */
  SCREENS.code = {
    title: function () { return 'کد تأیید'; },
    back: false,
    render: function (body, p, token) {
      var len = Math.min(8, Math.max(4, p.length || 6)), fails = 0, err = errBox(), btn, otp, resendBtn, left = p.resendIn || 60, until = Date.now() + left * 1000, tick;
      var lead = el('p', { class: 'cs-lead' });
      lead.appendChild(D.createTextNode(p.reused ? 'کدی که قبلاً فرستادیم هنوز معتبر است؛ آن را برای ' : 'کد ' + fa(len) + ' رقمی را برای '));
      lead.appendChild(el('bdi', { class: 'cs-num', dir: 'ltr', text: p.phone.pretty }));
      lead.appendChild(D.createTextNode(p.reused ? ' وارد کن.' : ' فرستادیم. معمولاً کمتر از یک دقیقه می‌رسد.'));
      function submit(code) {
        if (SH.busy) return;
        setBusy(btn, true, 'در حال بررسی…'); showErr(err, ''); otp.boxes.forEach(function (b) { b.readOnly = true; });
        api('POST', p.change ? '/api/account/phone/verify' : '/api/auth/otp/verify', { phone: p.phone.local, code: code }).then(function (r) {
          if (stale(token)) return;
          otp.boxes.forEach(function (b) { b.readOnly = false; });
          setBusy(btn, false, 'تأیید و ورود');
          if (r.ok) {
            csrf = r.body.csrf || ''; S.me = { phoneMask: (r.body.user && r.body.user.phoneMask) || p.phone.mask, status: (r.body.user && r.body.user.status) || 'approved' }; S.phase = 'user'; S.checkedAt = Date.now(); lastStatus = S.me.status;
            closeSheet(); toast(p.change ? 'شماره‌ات عوض شد' : (S.me.status === 'pending' ? 'حسابت ساخته شد و در لیست انتظار است' : r.body.isNew ? 'حسابت ساخته شد. خوش آمدی!' : 'خوش برگشتی'), 2800); emit(); return;
          }
          if (r.status === 401 && p.change) { sessionLost(); return; }
          fails += r.body.error === 'invalid_code' ? 1 : 0;
          showErr(err, why(r, 'code') + (fails >= 3 ? ' اگر چند بار اشتباه زدی، یک کد تازه بگیر.' : '')); shake(otp.el); otp.reset();
          if (fails >= 3) { resendBtn.classList.add('hot'); }
        });
      }
      otp = otpBoxes(len, function (v) { btn.disabled = v.length !== len; if (v.length) showErr(err, ''); }, function (v) { submit(v); });
      btn = button('تأیید و ورود', 'primary', function () { if (otp.value().length === len) submit(otp.value()); }, { disabled: '' });
      resendBtn = el('button', { type: 'button', class: 'cs-link', disabled: '' }, el('span', { class: 'cs-btn-t', text: '' }));
      function paintResend() {
        var s = (until - Date.now()) / 1000, t = resendBtn.querySelector('.cs-btn-t');
        if (s > 0) { t.textContent = 'ارسال دوباره‌ی کد تا ' + clock(s); resendBtn.disabled = true; }
        else { t.textContent = 'ارسال دوباره‌ی کد'; resendBtn.disabled = false; if (tick) { clearInterval(tick); tick = null; } }
      }
      resendBtn.addEventListener('click', function () {
        if (resendBtn.disabled || SH.busy) return; resendBtn.disabled = true; showErr(err, '');
        api('POST', p.change ? '/api/account/phone/request' : '/api/auth/otp/request', { phone: p.phone.local }).then(function (r) {
          if (stale(token)) return;
          if (r.ok || r.body.error === 'too_soon') {
            until = Date.now() + ((r.ok ? r.body.resendIn : r.body.retryAfter) || 60) * 1000; fails = 0; resendBtn.classList.remove('hot');
            if (!tick) tick = setInterval(paintResend, 500), SH.timers.push(tick);
            paintResend(); otp.reset(); if (r.ok) toast('کد تازه فرستاده شد', 2000);
          } else { showErr(err, why(r, 'phone')); paintResend(); }
        });
      });
      var edit = el('button', { type: 'button', class: 'cs-link', text: 'ویرایش شماره', on: { click: function () { go('login', { change: p.change, prefill: p.phone.local }); } } });
      body.appendChild(lead); body.appendChild(otp.el); body.appendChild(err); body.appendChild(btn);
      body.appendChild(el('div', { class: 'cs-row' }, resendBtn, edit));
      tick = setInterval(paintResend, 500); SH.timers.push(tick); paintResend();
      return otp.boxes[0];
    }
  };

  /* — backup / restore — */
  function pickState() {
    var St = root.CaspierStore, Se = root.Settings; if (!St) return null;
    function kv(k) { try { return St.kv.getItem(k); } catch (e) { return null; } }
    var prof = null; try { prof = St.load('profile'); } catch (e) {}
    var o = { v: 1, savedAt: new Date().toISOString() };
    try { o.learner = St.load('learner-state'); } catch (e) {}
    try { o.settings = St.load('settings'); } catch (e) {}
    try { o.tasks = St.load('tasks'); } catch (e) {}
    try { o.notes = St.load('quick-notes'); } catch (e) {}
    o.name = kv('coach_user_name'); o.goal = kv('coach_goal_minutes'); o.bio = prof && prof.bio ? prof.bio : '';
    Object.keys(o).forEach(function (k) { if (o[k] === null || o[k] === undefined) delete o[k]; });
    return o;
  }
  function compact(o) {                                       // keep a heavy history under the server's size limit, and say so
    var trimmed = false;
    if (JSON.stringify(o).length > 190000 && o.learner && o.learner.adaptive) {
      ['decisions', 'pathways', 'events', 'attempts'].forEach(function (k) { var a = o.learner.adaptive[k]; if (Array.isArray(a) && a.length > 150) { o.learner.adaptive[k] = a.slice(-150); trimmed = true; } });
    }
    return { data: o, trimmed: trimmed, ok: JSON.stringify(o).length <= 195000 };
  }
  function glance(o) {
    var L = (o && o.learner) || {}, st = L.streak || {};
    return { attempts: typeof L.attempts === 'number' ? L.attempts : 0, streak: st.current || 0, minutes: typeof L.studyMinutes === 'number' ? L.studyMinutes : 0 };
  }
  function statBlock(title, g, sub) {
    return el('div', { class: 'cs-stat' }, el('b', { text: title }),
      el('span', { text: fa(g.attempts) + ' پاسخ' }), el('span', { text: fa(g.minutes) + ' دقیقه مطالعه' }), el('span', { text: fa(g.streak) + ' روز پشت‌سرهم' }),
      sub ? el('small', { text: sub }) : null);
  }
  function applyRestore(cloud) {                              // write through CaspierStore (schema-checked), then reload so every module boots from it
    var St = root.CaspierStore; if (!St) return false;
    function put(key, val) { if (val === undefined || val === null) return; St.load(key); St.save(key, val); }
    put('learner-state', cloud.learner); put('settings', cloud.settings); put('tasks', cloud.tasks); put('quick-notes', cloud.notes);
    if (typeof cloud.name === 'string' && cloud.name) { St.kv.setItem('coach_user_name', cloud.name); }
    if (cloud.goal !== undefined && cloud.goal !== null) { St.kv.setItem('coach_goal_minutes', String(cloud.goal)); }
    if (typeof cloud.bio === 'string') { var pr = St.load('profile') || {}; pr.bio = cloud.bio; St.save('profile', pr); }
    return true;
  }
  SCREENS.backup = {
    title: function () { return 'پشتیبان‌گیری و بازیابی'; }, back: true,
    render: function (body, p, token) {
      var holder = el('div', { class: 'cs-load', text: 'در حال خواندن نسخه‌ی ابری…' });
      body.appendChild(el('p', { class: 'cs-lead', text: 'پیشرفت، تنظیمات، کارها و یادداشت‌هایت را می‌توانی در حسابت نگه داری و روی دستگاه دیگری برگردانی. گفتگوهای هوش مصنوعی و حافظه‌ی آن‌ها هیچ‌وقت بالا نمی‌روند و فقط روی همین دستگاه می‌مانند.' }));
      body.appendChild(holder);
      api('GET', '/api/sync').then(function (r) {
        if (stale(token)) return; clear(holder); holder.className = 'cs-sync';
        if (!r.ok) { holder.appendChild(note(why(r, 'sync'), 'bad')); if (r.status === 401) sessionLost(); return; }
        var version = r.body.version || 0, cloud = r.body.data && r.body.data.v ? r.body.data : null, mine = pickState(), gl = glance(mine), gc = glance(cloud);
        var cols = el('div', { class: 'cs-cols' }, statBlock('این دستگاه', gl, 'همین حالا'), statBlock('نسخه‌ی ابری', gc, cloud ? ago(cloud.savedAt || r.body.updatedAt) : 'هنوز نسخه‌ای نیست'));
        var err = errBox(), msg = el('p', { class: 'cs-ok', role: 'status' });
        var save = button(cloud ? 'ذخیره‌ی نسخه‌ی تازه' : 'ساخت اولین نسخه', 'primary', function () {
          var c = compact(pickState() || {});
          if (!c.ok) { showErr(err, why({ status: 400, body: { error: 'bad_sync' } })); return; }
          setBusy(save, true, 'در حال ذخیره…'); showErr(err, '');
          api('PUT', '/api/sync', { expectedVersion: version, data: c.data }, 25000).then(function (x) {
            if (stale(token)) return; setBusy(save, false, 'ذخیره‌ی نسخه‌ی تازه');
            if (x.ok) { go('backup', p); toast(c.trimmed ? 'ذخیره شد؛ تاریخچه‌ی قدیمی‌تر کوتاه شد' : 'نسخه‌ی ابری ذخیره شد', 2800); return; }
            if (x.status === 409) { version = x.body.version || version; showErr(err, 'نسخه‌ی ابری از جای دیگری تغییر کرده بود. اگر می‌خواهی نسخه‌ی این دستگاه جایگزین شود، دوباره بزن.'); return; }
            if (x.status === 401) { sessionLost(); return; }
            showErr(err, why(x, 'sync'));
          });
        });
        holder.appendChild(cols);
        if (cloud && gl.attempts > gc.attempts) holder.appendChild(note('روی این دستگاه پاسخ‌های بیشتری داری. قبل از بازیابی مطمئن شو که همین را می‌خواهی.', 'warn'));
        holder.appendChild(err); holder.appendChild(msg); holder.appendChild(save);
        if (cloud) {
          var confirmBox = el('div', { class: 'cs-confirm', hidden: true },
            el('p', { class: 'cs-note warn', text: 'با بازیابی، پیشرفت و تنظیمات فعلیِ این دستگاه با نسخه‌ی ابری جایگزین می‌شود و صفحه دوباره باز می‌شود.' }),
            el('div', { class: 'cs-row' },
              button('بله، بازیابی کن', 'danger', function () {
                if (!applyRestore(cloud)) { showErr(err, 'بازیابی انجام نشد.'); return; }
                msg.textContent = 'بازیابی شد. در حال بازکردن دوباره…'; setTimeout(function () { try { root.location.reload(); } catch (e) {} }, 350);
              }),
              el('button', { type: 'button', class: 'cs-link', text: 'نه، انصراف', on: { click: function () { confirmBox.hidden = true; restore.hidden = false; } } })));
          var restore = button('بازیابی از نسخه‌ی ابری', 'ghost', function () { confirmBox.hidden = false; restore.hidden = true; });
          holder.appendChild(restore); holder.appendChild(confirmBox);
        }
      });
      return null;
    }
  };

  /* — devices — */
  SCREENS.devices = {
    title: function () { return 'دستگاه‌های من'; }, back: true,
    render: function (body, p, token) {
      var holder = el('div', { class: 'cs-load', text: 'در حال خواندن…' });
      body.appendChild(el('p', { class: 'cs-lead', text: 'جاهایی که با حسابت وارد شده‌اند. اگر دستگاهی را نمی‌شناسی، همان‌جا از حساب خارجش کن.' }));
      body.appendChild(holder);
      api('GET', '/api/sessions').then(function (r) {
        if (stale(token)) return; clear(holder); holder.className = 'cs-devs';
        if (!r.ok) { holder.appendChild(note(why(r, 'devices'), 'bad')); if (r.status === 401) sessionLost(); return; }
        var err = errBox();
        (r.body.sessions || []).forEach(function (s) {
          var row = el('div', { class: 'cs-dev' + (s.current ? ' cur' : '') },
            el('div', { class: 'cs-dev-t' }, el('b', { text: s.device || 'دستگاه ناشناس' }), s.current ? el('i', { class: 'cs-badge', text: 'این دستگاه' }) : null,
              el('small', { text: 'آخرین فعالیت: ' + (ago(s.lastSeenAt) || '—') + ' · ورود: ' + (ago(s.createdAt) || '—') })));
          var out = el('button', { type: 'button', class: 'cs-mini', text: s.current ? 'خروج' : 'خارج کن', 'aria-label': (s.current ? 'خروج از این دستگاه' : 'خارج کردن ' + (s.device || 'دستگاه')) });
          out.addEventListener('click', function () {
            out.disabled = true;
            api('DELETE', '/api/sessions/' + encodeURIComponent(s.id)).then(function (x) {
              if (stale(token)) return;
              if (x.ok) { if (s.current) { signedOut('از این دستگاه خارج شدی'); } else { toast('آن دستگاه خارج شد', 2000); go('devices', p); } }
              else { out.disabled = false; showErr(err, why(x, 'devices')); if (x.status === 401) sessionLost(); }
            });
          });
          row.appendChild(out); holder.appendChild(row);
        });
        holder.appendChild(err);
        var all = button('خروج از همه‌ی دستگاه‌ها', 'ghost', function () {
          setBusy(all, true, 'در حال خروج…');
          api('POST', '/api/auth/logout-all', {}).then(function (x) { if (stale(token)) return; setBusy(all, false, 'خروج از همه‌ی دستگاه‌ها'); if (x.ok) signedOut('از همه‌ی دستگاه‌ها خارج شدی'); else showErr(err, why(x, 'devices')); });
        });
        holder.appendChild(all);
      });
      return null;
    }
  };

  /* — delete account — */
  SCREENS.remove = {
    title: function () { return 'حذف حساب'; }, back: true,
    render: function (body, p, token) {
      var err = errBox(), btn, word = 'حذف';
      var input = el('input', { class: 'onboarding-name-input cs-confirm-i', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'برای تأیید «حذف» را بنویس', placeholder: 'حذف' });
      body.appendChild(el('p', { class: 'cs-lead', text: 'با حذف حساب، شماره‌ی ذخیره‌شده، نشست‌ها، نسخه‌ی ابری و پیشرفت درسیت از سرور پاک می‌شود. این کار برگشت ندارد. برای پاک کردن پرونده‌ات در ربات هم، آنجا /deleteme را بزن.' }));
      body.appendChild(note('اطلاعاتی که روی همین دستگاه داری دست‌نخورده می‌ماند و کاسپیر مثل قبل کار می‌کند.', 'quiet'));
      body.appendChild(el('label', { class: 'cs-label', for: input.id = 'csDel', text: 'برای تأیید، کلمه‌ی «حذف» را بنویس' }));
      body.appendChild(input); body.appendChild(err);
      btn = button('حذف همیشگی حساب', 'danger', function () {
        setBusy(btn, true, 'در حال حذف…');
        api('POST', '/api/account/delete', { confirm: 'DELETE' }).then(function (r) {
          if (stale(token)) return; setBusy(btn, false, 'حذف همیشگی حساب');
          if (r.ok) { signedOut('حسابت حذف شد'); return; }
          if (r.status === 401) { sessionLost(); return; }
          showErr(err, why(r, 'delete'));
        });
      }, { disabled: '' });
      input.addEventListener('input', function () { btn.disabled = input.value.trim() !== word; });
      body.appendChild(btn);
      return input;
    }
  };

  /* — install on the phone — */
  function standalone() { try { return root.matchMedia('(display-mode: standalone)').matches || root.navigator.standalone === true; } catch (e) { return false; } }
  function isIOS() { var u = root.navigator.userAgent || ''; return /iphone|ipad|ipod/i.test(u) || (/Macintosh/.test(u) && (root.navigator.maxTouchPoints || 0) > 1); }
  function canInstall() { return !standalone() && !IN_TG; }
  SCREENS.install = {
    title: function () { return 'نصب کاسپیر روی گوشی'; }, back: false,
    render: function (body) {
      var steps = isIOS()
        ? ['در Safari، دکمه‌ی اشتراک‌گذاری (مربعی که فلش رو به بالا دارد) را بزن.', 'پایین بیا و «افزودن به صفحه‌ی اصلی» (Add to Home Screen) را انتخاب کن.', 'در بالای صفحه «افزودن» (Add) را بزن. آیکون کاسپیر کنار اپ‌های دیگرت می‌آید.']
        : ['از منوی مرورگر (سه نقطه‌ی بالای صفحه) بزن.', '«نصب برنامه» (Install app) یا «افزودن به صفحه‌ی اصلی» را انتخاب کن.', 'تأیید کن؛ کاسپیر مثل یک اپ از صفحه‌ی اصلی باز می‌شود.'];
      body.appendChild(el('p', { class: 'cs-lead', text: 'کاسپیر را می‌توانی بدون فروشگاه نصب کنی. تمام‌صفحه باز می‌شود و بی‌اینترنت هم بخش‌های اصلی‌اش کار می‌کند.' }));
      var ol = el('ol', { class: 'cs-steps' }); steps.forEach(function (t) { ol.appendChild(el('li', { text: t })); }); body.appendChild(ol);
      if (isIOS()) body.appendChild(note('اگر کاسپیر را از داخل تلگرام یا اینستاگرام باز کرده‌ای، لینک را اول در Safari باز کن؛ نصب فقط از Safari ممکن است.', 'quiet'));
      var ok = button('متوجه شدم', 'primary', function () { closeSheet(); }); body.appendChild(ok); return ok;
    }
  };

  /* ------------------------------------------------------------------ session ends */
  function signedOut(msg) {
    csrf = ''; S.me = null; S.phase = 'guest'; S.checkedAt = Date.now(); closeSheet(); toast(msg, 2600); emit();
    /* this account's chats, notes, tasks, profile and guide progress leave the device (they come back from the server on the next sign-in) */
    try { if (root.CaspierStore && root.CaspierStore.wipeAccount) root.CaspierStore.wipeAccount(); } catch (e) {}
    setTimeout(restartOnce, 1200);
  }
  function sessionLost() { csrf = ''; S.me = null; S.phase = 'guest'; backToGate(); closeSheet(); toast('نشستت تمام شد؛ دوباره وارد شو.', 3200); emit(); }
  function logout(btn) {
    var go1 = function () { return api('POST', '/api/auth/logout', {}).then(function (r) { if (r.ok || r.status === 401) signedOut('از حساب خارج شدی'); else toast(why(r, 'logout'), 3000); }); };
    if (root.KDialog && root.KDialog.confirm) { root.KDialog.confirm({ title: 'خروج از حساب؟', text: 'از همین دستگاه خارج می‌شوی و اطلاعات حسابت از روی این دستگاه پاک می‌شود. با ورود دوباره، گفتگوها و پیشرفتت برمی‌گردد.', ok: 'خروج', cancel: 'ماندن' }).then(function (yes) { if (yes) go1(); }); }
    else go1();
  }

  /* ------------------------------------------------------------------ profile card */
  var CARD = null;
  function row(title, sub, onClick, kind) {
    var b = el('button', { type: 'button', class: kind || '', on: { click: onClick } },
      el('span', null, el('span', { text: title }), sub ? el('small', { text: sub }) : null), el('i', { text: '‹', 'aria-hidden': 'true' }));
    return b;
  }
  function ensureCard() {
    if (CARD && CARD.isConnected) return CARD;
    var grid = D.querySelector('.profile-grid'), wrap = grid && grid.querySelector('.profile-hero-wrap'), hub = grid && grid.querySelector('.ph-cols');
    if (!grid) return null;
    CARD = el('section', { class: 'ph-card cs-card', id: 'ph-account', 'aria-labelledby': 'csCardH', hidden: true });
    if (wrap && wrap.nextSibling) grid.insertBefore(CARD, wrap.nextSibling); else if (hub) grid.insertBefore(CARD, hub); else grid.appendChild(CARD);
    return CARD;
  }
  function paintCard() {
    var c = ensureCard(); if (!c) return;
    var phase = S.phase, showInstall = canInstall();
    if (phase === 'off' && !showInstall) { c.hidden = true; return; }
    if (phase === 'loading' && !showInstall) { c.hidden = true; return; }
    c.hidden = false; clear(c);
    var head = el('header', null);
    head.appendChild(el('h2', { id: 'csCardH', text: 'حساب کاسپیر' }));
    var list = el('div', { class: 'ph-list' });
    var ch = channels(), botOk = ch.telegram && !!botLink();
    if (phase === 'user') {
      var st = (S.me && S.me.status) || 'approved', mask = el('bdi', { class: 'cs-num', dir: 'ltr', text: fa(S.me && S.me.phoneMask || '').replace(/\*/g, '•') });
      if (st === 'pending') {
        head.appendChild(el('p', null, 'وارد شده‌ای با ', mask, '.'));
        c.setAttribute('data-state', 'pending');
        var pos = S.me && S.me.position;
        head.appendChild(el('div', { class: 'cs-status wait', role: 'status' },
          el('b', { text: 'حسابت در لیست انتظار است' }),
          el('small', { text: (pos ? 'نوبت تو: ' + fa(pos) + ' · ' : '') + 'بعد از تأیید مدیر، پشتیبان‌گیری، پنل و مشاور آنلاین فعال می‌شود. بقیه‌ی کاسپیر همین حالا کامل کار می‌کند.' })));
        list.appendChild(row('بررسی دوباره‌ی وضعیت', 'همین‌که تأیید شود خودت هم متوجه می‌شوی', function () { S.checkedAt = 0; loadMe().then(emit); toast('وضعیت بررسی شد', 1600); }, 'cs-primary'));
      } else if (st === 'rejected') {
        head.appendChild(el('p', null, 'وارد شده‌ای با ', mask, '.'));
        c.setAttribute('data-state', 'rejected');
        head.appendChild(el('div', { class: 'cs-status no', role: 'status' }, el('b', { text: 'دسترسی این حساب تأیید نشد' }), el('small', { text: 'کاسپیر روی همین دستگاه مثل قبل کار می‌کند؛ فقط پشتیبان‌گیری و پاسخ‌های اینترنتی برای این حساب فعال نیست.' })));
      } else {
        c.removeAttribute('data-state');
        head.appendChild(el('p', null, 'وارد شده‌ای با ', mask, '. پیشرفتت را می‌توانی در حسابت نگه داری.'));
        list.appendChild(row('پشتیبان‌گیری و بازیابی', 'نسخه‌ی ابریِ پیشرفت، تنظیمات و کارها', function () { openSheet('backup'); }));
        list.appendChild(row('دستگاه‌های من', 'جاهایی که با حسابت وارد شده‌اند', function () { openSheet('devices'); }));
        if (botOk) {
          var linked = !S.me || S.me.tgLinked !== false;
          list.appendChild(row(linked ? 'ربات تلگرام' : 'اتصال تلگرام', linked ? 'مشاور، تسک‌ها و برنامه‌ات را در تلگرام هم داشته باش' : 'ربات را باز کن و شماره‌ات را یک بار بفرست', function () { openBot(linked ? '' : 'reg'); }));
        }
        if (!(S.cfg && S.cfg.bridge) && (ch.sms || ch.telegram)) list.appendChild(row('تغییر شماره‌ی موبایل', ch.sms ? 'کد تأیید به شماره‌ی تازه می‌آید' : 'در ربات تلگرام انجام می‌شود', function () { openSheet('login', { change: true }); }));
      }
      list.appendChild(row('خروج از این دستگاه', '', function () { logout(); }));
      list.appendChild(row('حریم خصوصی و قوانین', 'چه چیزی نگه می‌داریم و چطور پاکش کنی', function () { openPage('/privacy'); }));
      list.appendChild(row('حذف حساب', 'حساب، نسخه‌ی ابری و پیشرفت درسی پاک می‌شود', function () { openSheet('remove'); }, 'cs-danger'));
    } else if (phase === 'tgunlinked') {
      c.setAttribute('data-state', 'tgunlinked');
      head.appendChild(el('p', { text: 'تلگرامت هنوز به حساب کاسپیر وصل نیست. یک بار ربات را باز کن و شماره‌ی موبایلت را بفرست؛ بعدش همه‌چیز خودکار است.' }));
      if (botOk) list.appendChild(row('ادامه در ربات', 'فقط یک بار لازم است', function () { openBot('reg'); }, 'cs-primary'));
      if (ch.sms) list.appendChild(row('ورود با شماره‌ی موبایل', 'یک کد پیامکی کافی است', function () { openSheet('login'); }));
    } else if (phase === 'guest') {
      c.removeAttribute('data-state');
      var lead = ch.telegram
        ? 'با ربات تلگرام وارد شو؛ بدون رمز عبور. پیشرفتت پشتیبان‌گیری می‌شود و مشاور آنلاین برایت فعال می‌شود. بدون حساب هم همه‌ی کاسپیر کار می‌کند.'
        : 'با شماره‌ی موبایلت وارد شو؛ بدون رمز عبور. پیشرفتت پشتیبان‌گیری می‌شود و سهمیه‌ی پاسخ‌های هوشمندت بیشتر می‌شود. بدون حساب هم همه‌ی کاسپیر کار می‌کند.';
      head.appendChild(el('p', { text: lead }));
      if (S.tgError) head.appendChild(el('p', { class: 'cs-note bad', text: S.tgError }));
      if (S.cfg && S.cfg.access === 'waitlist' && (ch.telegram || ch.sms)) head.appendChild(el('p', { class: 'cs-note quiet', text: 'حساب‌های تازه اول در لیست انتظار می‌روند و بعد از تأیید مدیر کامل فعال می‌شوند.' }));
      if (S.cfg && S.cfg.access === 'closed') head.appendChild(el('p', { class: 'cs-note quiet', text: 'ثبت‌نام جدید فعلاً بسته است؛ اگر قبلاً حساب داشتی می‌توانی وارد شوی.' }));
      if (S.cfg && S.cfg.bridge) { if (botOk) list.appendChild(row('ورود از ربات کاسپیر', 'پلتفرم از داخل ربات باز می‌شود', function () { openBot(''); }, 'cs-primary')); }   // bridged platform: the bot is the only door
      else list.appendChild(row(ch.telegram ? 'ورود با تلگرام' : 'ورود با شماره‌ی موبایل', ch.telegram ? 'بدون پیامک، با انتخاب یک عدد در ربات' : 'یک کد پیامکی کافی است', function () { openSheet('login'); }, 'cs-primary'));
    } else if (phase === 'offline') {
      head.appendChild(el('p', { text: 'الان اینترنت نداری، برای همین حسابت بررسی نشد. وقتی وصل شدی خودش دوباره امتحان می‌کند.' }));
    } else if (phase === 'loading') {
      head.appendChild(el('p', { text: 'در حال بررسی…' }));
    }
    c.appendChild(head);
    if (list.childNodes.length) c.appendChild(list);
    if (showInstall) {
      var inst = el('div', { class: 'ph-list' });
      inst.appendChild(row('نصب کاسپیر روی گوشی', 'مثل یک اپ، بدون فروشگاه', function () {
        if (S.installEvt) { var e = S.installEvt; S.installEvt = null; try { e.prompt(); e.userChoice.then(function () { paintCard(); }); } catch (x) { openSheet('install'); } }
        else openSheet('install');
      }));
      c.appendChild(inst);
    }
  }

  /* ------------------------------------------------------------------ PWA */
  function registerWorker() {
    if (!BOOT.sw || !root.navigator.serviceWorker) return;
    var secure = root.isSecureContext === true; if (!secure) return;
    var url = '/sw.js';
    try { if (root.trustedTypes && root.trustedTypes.createPolicy) { url = root.trustedTypes.createPolicy('caspier-sw', { createScriptURL: function (u) { if (u !== '/sw.js') throw new Error('blocked'); return u; } }).createScriptURL('/sw.js'); } } catch (e) { return; }
    root.navigator.serviceWorker.register(url, { scope: '/', updateViaCache: 'none' }).catch(function () {});
  }
  root.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); S.installEvt = e; paintCard(); });
  root.addEventListener('appinstalled', function () { S.installEvt = null; paintCard(); toast('کاسپیر نصب شد', 2400); });

  /* ------------------------------------------------------------------ start */
  function start() {
    paintCard();
    boot();
    root.addEventListener('online', function () { S.checkedAt = 0; refreshSoon(); });
    D.addEventListener('visibilitychange', function () { if (!D.hidden) refreshSoon(); });
    setInterval(function () {                                 // waiting for approval: look every half minute while the page is on screen
      if (D.hidden || S.phase !== 'user' || !S.me || S.me.status !== 'pending' || (SH && SH.host.classList.contains('open'))) return;
      loadMe().then(emit);
    }, 30000);
    if (D.readyState === 'complete') registerWorker(); else root.addEventListener('load', registerWorker, { once: true });
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', start); else start();

  root.CaspierAccount = Object.freeze({
    maintenanceCheck: maintenanceCheck,                    // agent.js: its own /api/ai/chat call gets the same "updating" reload
    open: function (name, params) { if (SCREENS[name]) openSheet(name, params); },
    get phase() { return S.phase; },
    get phoneMask() { return S.me ? S.me.phoneMask : null; },
    get status() { return S.me ? (S.me.status || 'approved') : null; },
    get position() { return S.me ? (S.me.position || null) : null; },
    get inMiniApp() { return IN_TG; },
    get bot() { return (S.cfg && S.cfg.bot) || ''; },
    request: function (method, path, body, ms) { return api(method, path, body, ms); },     // same-origin API with the CSRF token attached (used by the panel sync)
    /* raw same-origin POST (binary body, streamed answer) with the CSRF token: the live voice stream. Resolves with the fetch Response
       (or null on a network error); `signal` aborts it (barge-in / the student closed the screen). */
    raw: function (path, body, type, signal) {
      var init = { method: 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer', headers: { 'Content-Type': type || 'application/octet-stream' }, body: body };
      if (csrf) init.headers['x-csrf-token'] = csrf; if (signal) init.signal = signal;
      return root.fetch(path, init).then(function (r) { maintenanceCheck(r); return r; }, function () { return null; });
    },
    refresh: function () { S.checkedAt = 0; return (S.cfg ? loadMe() : boot()).then(emit); },
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    normalizePhone: normalizePhone
  });
})(window);
