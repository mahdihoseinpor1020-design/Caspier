/* Caspier — premium (Telegram Stars), medals and voice questions (online build only).
   • Inert everywhere except the online build: it needs CaspierAccount (account.js), which exists only there.
   • Everything the server decides (access, premium, trial, medals, limits) is READ from the server (/api/premium); nothing here grants anything.
   • Payment: the server makes a Stars invoice link; inside Telegram it opens natively (web_app_open_invoice); the live bot records the payment.
   • Voice: MediaRecorder → /api/ai/voice (the server holds the Gemini key). No innerHTML, DOM API only (CSP / Trusted Types stay intact). */
(function (root) {
  'use strict';
  var D = root.document, ACC = root.CaspierAccount;
  if (!D || !ACC || typeof ACC.request !== 'function') return;

  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function fa(v) { return String(v).replace(/\d/g, function (d) { return FA[d]; }); }
  function el(tag, props) {
    var n = D.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k === 'on') Object.keys(v).forEach(function (ev) { n.addEventListener(ev, v[ev]); });
      else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, v === true ? '' : String(v));
    });
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null) continue; n.appendChild(typeof c === 'string' ? D.createTextNode(c) : c); }
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function toast(t, ms) { try { if (root.showToast) root.showToast(t, ms || 2600); } catch (e) {} }
  function day(iso) { try { return new Date(iso).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' }); } catch (e) { return ''; } }
  function tgEvent(name, data) {
    try {
      if (root.TelegramWebviewProxy && root.TelegramWebviewProxy.postEvent) { root.TelegramWebviewProxy.postEvent(name, JSON.stringify(data || {})); return true; }
      if (root.parent && root.parent !== root) { root.parent.postMessage(JSON.stringify({ eventType: name, eventData: data || {} }), 'https://web.telegram.org'); return true; }
    } catch (e) {}
    return false;
  }
  function msgOf(r, fallback) { return (r && r.body && typeof r.body.message === 'string' && r.body.message) || fallback; }

  /* ------------------------------------------------------------------ state from the server */
  var P = { data: null, at: 0, busy: false };
  function allowed() { return ACC.phase === 'user' && ACC.status === 'approved'; }
  function load(force) {
    if (!allowed()) { P.data = null; paint(); return Promise.resolve(null); }
    if (!force && Date.now() - P.at < 60000) return Promise.resolve(P.data);
    P.at = Date.now();
    return ACC.request('GET', '/api/premium').then(function (r) {
      if (r.ok) { var was = P.data; P.data = r.body; if (r.body.trial && r.body.trial.justGranted && !was) toast('هدیهٔ پرمیوم: ' + fa(r.body.trial.days) + ' روز رایگان به‌خاطر نشان‌هایت 🎁', 4200); }
      paint(); return P.data;
    });
  }

  /* ------------------------------------------------------------------ profile card: premium + EVERY medal */
  var CARD = null;
  function ensureCard() {
    if (CARD && CARD.isConnected) return CARD;
    var grid = D.querySelector('.profile-grid'); if (!grid) return null;
    var acc = D.getElementById('ph-account');
    CARD = el('section', { class: 'ph-card cs-card cs-premium', id: 'ph-premium', 'aria-labelledby': 'csPremH', hidden: true });
    if (acc && acc.parentNode === grid) grid.insertBefore(CARD, acc.nextSibling); else grid.appendChild(CARD);
    return CARD;
  }
  function paint() {
    var c = ensureCard(); if (!c) return;
    var d = P.data;
    if (!allowed() || !d) { c.hidden = true; return; }
    c.hidden = false; clear(c);
    var head = el('header', null, el('h2', { id: 'csPremH', text: 'پرمیوم و نشان‌ها' }));
    var prem = d.premium || {}, trial = d.trial || {};
    head.appendChild(el('div', { class: 'cs-status ' + (prem.active ? 'ok' : 'wait'), role: 'status' },
      el('b', { text: prem.active ? 'پرمیوم فعال است' : 'پرمیوم فعال نیست' }),
      el('small', { text: prem.active && prem.until ? 'تا ' + day(prem.until) : 'با ' + fa(d.price ? d.price.stars : 50) + ' ستارهٔ تلگرام، ' + fa(d.price ? d.price.days : 30) + ' روز پرمیوم بگیر.' })));
    if (trial.granted) head.appendChild(el('p', { class: 'cs-note', text: 'هدیهٔ آزمایشی: ' + fa(trial.days || 1) + ' روز (به تعداد نشان‌هایت، حداقل ۱ و حداکثر ۵ روز)' + (trial.until ? ' — تا ' + day(trial.until) : '') }));
    c.appendChild(head);
    var medals = Array.isArray(d.medals) ? d.medals : [];
    var got = medals.filter(function (m) { return m.unlocked; });
    var box = el('div', { class: 'cs-medals', role: 'list', 'aria-label': 'نشان‌ها' });
    box.appendChild(el('p', { class: 'cs-note', text: 'نشان‌های تو: ' + fa(got.length) + ' از ' + fa(medals.length) }));
    medals.forEach(function (m) {
      box.appendChild(el('div', { class: 'cs-medal' + (m.unlocked ? ' on' : ' off'), role: 'listitem', title: m.hint || '' },
        el('span', { class: 'cs-medal-i', 'aria-hidden': 'true', text: m.unlocked ? (m.icon || '🏅') : '🔒' }),
        el('span', null, el('b', { text: m.title || m.id }), el('small', { text: m.unlocked ? 'کسب شده' : (m.hint || '') }))));
    });
    c.appendChild(box);
    var list = el('div', { class: 'ph-list' });
    var buy = el('button', { type: 'button', class: 'cs-primary', on: { click: function () { buyPremium(); } } },
      el('span', null, el('span', { text: (prem.active ? 'تمدید پرمیوم' : 'خرید پرمیوم') + ' — ' + fa(d.price ? d.price.stars : 50) + ' ⭐' }), el('small', { text: fa(d.price ? d.price.days : 30) + ' روز، روی اشتراک فعلیت اضافه می‌شه · پشتیبانی پرداخت در ربات: \u2066/paysupport\u2069' })),
      el('i', { text: '‹', 'aria-hidden': 'true' }));
    list.appendChild(buy);
    c.appendChild(list);
  }

  /* ------------------------------------------------------------------ buy with Telegram Stars */
  function afterPaid() {                                         // the live bot records the payment; read it back a few times
    var n = 0; (function again() { n++; load(true).then(function (d) { if (n < 6 && !(d && d.premium && d.premium.active && d.premium.paidCount)) setTimeout(again, 2500); }); })();
  }
  function buyPremium() {
    if (P.busy) return;
    if (!allowed()) { toast('خرید پرمیوم فقط برای اعضایی است که در ربات کاسپیر دسترسی گرفته‌اند.', 3600); return; }
    P.busy = true;
    ACC.request('POST', '/api/premium/invoice', {}).then(function (r) {
      P.busy = false;
      if (r.ok && !/^https:\/\/t\.me\/[A-Za-z0-9_$\/-]{2,220}$/.test(String(r.body.link || ''))) r = { ok: false, status: 502, body: {} };   // only ever navigate to a Telegram invoice link
      if (!r.ok || !r.body.link) { toast(msgOf(r, r.status === 403 ? 'خرید پرمیوم فقط برای اعضای دارای دسترسی است.' : 'ساخت صورتحساب انجام نشد. کمی بعد دوباره امتحان کن.'), 3600); return; }
      if (ACC.inMiniApp && r.body.slug && tgEvent('web_app_open_invoice', { slug: r.body.slug })) return;
      try { var w = root.open(r.body.link, '_blank', 'noopener,noreferrer'); if (!w) root.location.href = r.body.link; } catch (e) { root.location.href = r.body.link; }
      toast('پرداخت در تلگرام انجام می‌شود؛ بعد از پرداخت به اینجا برگرد.', 4200); setTimeout(afterPaid, 8000);
    });
  }
  /* Telegram tells the Mini App how the invoice ended: paid | cancelled | failed | pending */
  (function hookInvoiceEvents() {
    function onInvoice(d) {
      var st = d && d.status;
      if (st === 'paid') { toast('پرداخت انجام شد ✨ پرمیوم در حال فعال‌شدن است…', 3600); afterPaid(); }
      else if (st === 'failed') toast('پرداخت انجام نشد.', 3000);
      else if (st === 'pending') { toast('پرداخت در حال بررسی است…', 3000); afterPaid(); }
    }
    var tgRoot = root.Telegram = root.Telegram || {}, wv = tgRoot.WebView = tgRoot.WebView || {};
    var prev = typeof wv.receiveEvent === 'function' ? wv.receiveEvent : null;
    wv.receiveEvent = function (type, data) { if (type === 'invoice_closed') onInvoice(data || {}); if (prev) try { prev(type, data); } catch (e) {} };
    root.addEventListener('message', function (e) {
      if (e.origin !== 'https://web.telegram.org') return;
      try { var m = JSON.parse(e.data); if (m && m.eventType === 'invoice_closed') onInvoice(m.eventData || {}); } catch (x) {}
    });
  })();

  /* ------------------------------------------------------------------ voice question */
  var V = { rec: null, chunks: [], timer: 0, stream: null, sheet: null, orb: null, orbHost: null, audio: null };
  /* the small voice orb (voice-orb.js): listens to the mic while recording, thinks while waiting, speaks with the reply */
  function orbOn(mode) {
    var O = root.CaspierOrb; if (!O || !O.mount) return null;
    try {
      if (!V.orb) { V.orbHost = el('div', { class: 'cs-vorb', 'aria-hidden': 'true' }); }
      if (V.orb) { V.orb.setMode(mode); return V.orbHost; }
      V.pendingMode = mode; return V.orbHost;
    } catch (e) { return null; }
  }
  function orbMount() {                                          // mounted once the host is in the page (it measures itself)
    var O = root.CaspierOrb; if (!O || V.orb || !V.orbHost || !V.orbHost.isConnected) return;
    try { V.orb = O.mount(V.orbHost, { mode: V.pendingMode || 'idle', layers: 3, maxRes: 300, aria: false }); } catch (e) { V.orb = null; }
  }
  function orbOff() { try { if (V.orb) V.orb.destroy(); } catch (e) {} V.orb = null; V.orbHost = null; }
  function sheet() {
    if (V.sheet && V.sheet.host.isConnected) return V.sheet;
    var body = el('div', { class: 'cs-voice-body', 'aria-live': 'polite' });
    var title = el('div', { class: 'sheet-title', id: 'csVoiceT', text: 'سؤال صوتی' });
    var close = el('div', { class: 'close-x', role: 'button', tabindex: '0', 'aria-label': 'بستن', text: '✕', on: { click: function () { hide(); } } });
    var panel = el('div', { class: 'modal-sheet' }, el('div', { class: 'modal-head' }, title, close), body);
    var host = el('div', { class: 'modal-overlay', id: 'voiceModal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'csVoiceT' }, panel);
    host.addEventListener('mousedown', function (e) { if (e.target === host) hide(); });
    D.body.appendChild(host);
    V.sheet = { host: host, body: body };
    return V.sheet;
  }
  function show(parts) { var s = sheet(); clear(s.body); parts.forEach(function (p) { if (p) s.body.appendChild(p); }); s.host.classList.add('open'); orbMount(); }
  function hide() { stopRec(true); try { if (V.audio) V.audio.pause(); } catch (e) {} V.audio = null; orbOff(); if (V.sheet) V.sheet.host.classList.remove('open'); }
  function btn(label, cls, fn) { return el('button', { type: 'button', class: 'btn ' + (cls || 'btn-ghost'), on: { click: fn } }, label); }
  function voiceStatus(label, emoji) {
    var s = el('div', { class: 'ct-thinking-status cs-voice-status', role: 'status', 'aria-label': label });
    s.appendChild(el('span', { class: 'ct-thinking-emoji', 'aria-hidden': 'true', text: emoji }));
    s.appendChild(el('span', { class: 'ct-thinking-label', dir: 'ltr', text: label }));
    s.appendChild(el('span', { class: 'ct-thinking-dots', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')));
    return s;
  }
  function setVoiceStatus(label, emoji) {
    if (!V.sheet || !V.sheet.body) return;
    var s = V.sheet.body.querySelector('.cs-voice-status');
    if (!s) { V.sheet.body.insertBefore(voiceStatus(label, emoji), V.sheet.body.firstChild); return; }
    s.setAttribute('aria-label', label);
    var icon = s.querySelector('.ct-thinking-emoji'), word = s.querySelector('.ct-thinking-label');
    if (icon) icon.textContent = emoji;
    if (word) word.textContent = label;
  }
  function clearVoiceStatus() { var s = V.sheet && V.sheet.body && V.sheet.body.querySelector('.cs-voice-status'); if (s) s.remove(); }
  function stopRec(discard) {
    clearTimeout(V.timer);
    if (V.rec && V.rec.state !== 'inactive') { V.discard = !!discard; try { V.rec.stop(); } catch (e) {} }
    if (V.stream) { try { V.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} V.stream = null; }
  }
  function speak(text) {
    var d = P.data;
    if (d && d.ai && d.ai.tts) {
      setVoiceStatus('Thinking', '🤔');
      return ACC.request('POST', '/api/ai/tts', { text: text.slice(0, 900) }, 30000).then(function (r) {
        if (!r.ok || !r.body.audio) { clearVoiceStatus(); toast(msgOf(r, 'پخش صوتی انجام نشد.'), 3000); return; }
        try {
          var bin = root.atob(r.body.audio), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          var url = root.URL.createObjectURL(new root.Blob([u8], { type: 'audio/wav' })), a = new root.Audio(url); V.audio = a;
          if (V.orb) { try { V.orb.attachElement(a, 'ai'); V.orb.setMode('speaking'); } catch (e) {} }   // the reply's real amplitude drives the orb
          setVoiceStatus('Speaking', '🔊');
          var finish = function () { root.URL.revokeObjectURL(url); if (V.orb) V.orb.setMode('idle'); clearVoiceStatus(); };
          a.addEventListener('ended', finish); a.addEventListener('error', finish);
          a.play().catch(function () { finish(); toast('پخش صوتی انجام نشد.', 2600); });
        } catch (e) { clearVoiceStatus(); toast('پخش صوتی انجام نشد.', 2600); }
      }).catch(function () { clearVoiceStatus(); toast('پخش صوتی انجام نشد.', 2600); });
    }
    try {
      var u = new root.SpeechSynthesisUtterance(text); u.lang = 'fa-IR';
      if (V.orb) V.orb.setMode('speaking');
      setVoiceStatus('Speaking', '🔊');
      u.onend = u.onerror = function () { if (V.orb) V.orb.setMode('idle'); clearVoiceStatus(); };
      root.speechSynthesis.cancel(); root.speechSynthesis.speak(u);
    } catch (e) { clearVoiceStatus(); toast('این دستگاه پخش صوتی ندارد.', 2600); }
  }
  function send(blob, mime) {
    if (V.orb) { V.orb.detach('user'); V.orb.setMode('thinking'); }
    show([orbOn('thinking'), voiceStatus('Thinking', '🤔')]);
    var fr = new root.FileReader();
    fr.onload = function () {
      var b64 = String(fr.result || '').split(',')[1] || '';
      ACC.request('POST', '/api/ai/voice', { mime: mime, audio: b64 }, 40000).then(function (r) {
        if (!r.ok) { show([el('p', { class: 'cs-err on', role: 'alert', text: msgOf(r, r.status === 403 ? 'سؤال صوتی فقط برای اعضای دارای دسترسی است.' : 'پاسخ دریافت نشد. دوباره امتحان کن.') }), btn('بستن', 'btn-ghost', hide)]); return; }
        var ans = String(r.body.text || '');
        if (V.orb) V.orb.setMode('idle');
        show([orbOn('idle'), el('p', { class: 'cs-note quiet', text: 'تو گفتی: ' + (r.body.transcript || '—') }), el('p', { class: 'cs-voice-answer', text: ans }),
          el('div', { class: 'btn-row' }, btn('پخش صوتی', 'btn-primary', function () { speak(ans); }), btn('سؤال دیگر', 'btn-ghost', startVoice), btn('بستن', 'btn-ghost', hide))]);
      });
    };
    fr.readAsDataURL(blob);
  }
  function startVoice() {
    if (!allowed()) { toast('سؤال صوتی بعد از فعال‌شدن دسترسی‌ات در ربات کاسپیر باز می‌شود.', 3600); return; }
    if (P.data && P.data.ai && !P.data.ai.voice) { toast('سؤال صوتی فعلاً فعال نیست.', 2600); return; }
    var md = root.navigator.mediaDevices;
    if (!md || !md.getUserMedia || !root.MediaRecorder) { toast('این دستگاه ضبط صدا را پشتیبانی نمی‌کند.', 3000); return; }
    var types = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'], mime = '';
    for (var i = 0; i < types.length; i++) { try { if (root.MediaRecorder.isTypeSupported(types[i])) { mime = types[i]; break; } } catch (e) {} }
    md.getUserMedia({ audio: true }).then(function (stream) {
      V.stream = stream; V.chunks = []; V.discard = false;
      var rec = new root.MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined); V.rec = rec;
      rec.ondataavailable = function (e) { if (e.data && e.data.size) V.chunks.push(e.data); };
      rec.onstop = function () {
        var type = (rec.mimeType || mime || 'audio/webm'), blob = new root.Blob(V.chunks, { type: type }); V.rec = null;
        if (V.discard) return;
        if (blob.size < 300) { show([el('p', { class: 'cs-note', text: 'صدایی ضبط نشد.' }), btn('بستن', 'btn-ghost', hide)]); return; }
        send(blob, type);
      };
      rec.start();
      var host = orbOn('listening');
      show([host, voiceStatus('Listening', '🎙'), el('p', { class: 'cs-note', text: 'سؤالت را بپرس (حداکثر ۵۵ ثانیه).' }), el('div', { class: 'btn-row' }, btn('ارسال', 'btn-primary', function () { stopRec(false); }), btn('لغو', 'btn-ghost', hide))]);
      if (V.orb) { try { V.orb.attachStream(stream, 'user'); V.orb.setMode('listening'); } catch (e) {} }   // the student's real voice drives the orb
      V.timer = setTimeout(function () { stopRec(false); }, 55000);
    }, function () { toast('اجازهٔ میکروفون داده نشد.', 3000); });
  }

  ACC.onChange(function () { load(false); });
  D.addEventListener('visibilitychange', function () { if (!D.hidden && allowed()) load(false); });
  root.CaspierPremium = Object.freeze({ buy: buyPremium, refresh: function () { return load(true); }, get data() { return P.data; } });
  root.CaspierVoice = Object.freeze({ start: startVoice });
})(window);
