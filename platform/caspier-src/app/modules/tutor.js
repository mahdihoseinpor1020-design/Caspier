/* Caspier — the AI tutor & study counselor sheet (online build only): Socratic tutor, counselor, adaptive placement, weekly plan,
   review of mistakes that are due again. Opened from a home card and from the assistant's toolbar.
   • Inert everywhere except the online build: it needs CaspierAccount (account.js), which exists only there.
   • Everything comes from the server (/api/tutor/*, /api/learn/question|answer); nothing is graded or invented here.
   • A crisis reply shows the help lines as tap-to-call links. No innerHTML: DOM API only (CSP / Trusted Types stay intact). */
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
  function btn(label, cls, fn, extra) { var b = el('button', Object.assign({ type: 'button', class: 'btn ' + (cls || 'btn-ghost'), on: { click: fn } }, extra || {}), label); return b; }
  function dayLabel(iso) { try { return new Date(iso + 'T12:00:00Z').toLocaleDateString('fa-IR', { month: 'long', day: 'numeric' }); } catch (e) { return ''; } }
  var LETTERS = ['الف', 'ب', 'ج', 'د'];
  var SUBJECTS = [['biology', 'زیست‌شناسی'], ['chemistry', 'شیمی'], ['physics', 'فیزیک'], ['math', 'ریاضی']];
  var WEEK = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];
  var TABS = [['tutor', 'معلم'], ['counsel', 'مشاور'], ['place', 'تعیین سطح'], ['plan', 'برنامه'], ['mistakes', 'اشتباه‌ها'], ['notes', 'درس‌نامه'], ['voice', 'کلاس صوتی']];

  /* ------------------------------------------------------------------ the sheet */
  var S = { host: null, body: null, tabs: {}, tab: 'tutor', chat: { tutor: [], counsel: [] }, tid: { tutor: null, counsel: null }, restored: {}, busy: false, place: null, review: null };
  function sheet() {
    if (S.host && S.host.isConnected) return S;
    var close = el('div', { class: 'close-x', role: 'button', tabindex: '0', 'aria-label': 'بستن', text: '✕', on: { click: hide, keydown: function (e) { if (e.key === 'Enter' || e.key === ' ') hide(); } } });
    var bar = el('div', { class: 'tt-tabs', role: 'tablist', 'aria-label': 'بخش‌های معلم خصوصی' });
    TABS.forEach(function (t) {
      var b = el('button', { type: 'button', class: 'tt-tab', role: 'tab', 'aria-selected': 'false', 'data-tab': t[0], on: { click: function () { show(t[0]); } } }, t[1]);
      S.tabs[t[0]] = b; bar.appendChild(b);
    });
    S.body = el('div', { class: 'tt-body', role: 'tabpanel', 'aria-live': 'polite' });
    var panel = el('div', { class: 'modal-sheet tt-sheet' }, el('div', { class: 'modal-head' }, el('div', { class: 'sheet-title', id: 'ttTitle', text: 'معلم خصوصی کاسپیر' }), close), bar, S.body);
    S.host = el('div', { class: 'modal-overlay', id: 'tutorModal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ttTitle' }, panel);
    S.host.addEventListener('mousedown', function (e) { if (e.target === S.host) hide(); });
    D.body.appendChild(S.host);
    return S;
  }
  function open(tab) {
    if (!allowed()) { toast('معلم خصوصی بعد از فعال‌شدن دسترسی‌ات در ربات کاسپیر باز می‌شه.', 3600); return; }
    sheet(); S.host.classList.add('open'); show(tab || S.tab);
  }
  function hide() { vcStop(true); if (S.host) S.host.classList.remove('open'); }
  function show(tab) {
    S.tab = tab;
    Object.keys(S.tabs).forEach(function (k) { S.tabs[k].setAttribute('aria-selected', k === tab ? 'true' : 'false'); S.tabs[k].classList.toggle('on', k === tab); });
    clear(S.body);
    if (tab === 'tutor' || tab === 'counsel') renderChat(tab);
    else if (tab === 'place') renderPlace();
    else if (tab === 'plan') renderPlan();
    else if (tab === 'notes') renderNotes();
    else if (tab === 'voice') renderVoice();
    else renderMistakes();
  }
  function note(text, cls) { return el('p', { class: 'tt-note' + (cls ? ' ' + cls : ''), text: text }); }
  function err(r, fallback) { return el('p', { class: 'tt-err', role: 'alert', text: msgOf(r, fallback || 'الان نشد؛ کمی بعد دوباره امتحان کن.') }); }

  /* ------------------------------------------------------------------ chat: Socratic tutor / counselor */
  function crisisBox(lines) {
    var box = el('div', { class: 'tt-crisis', role: 'note' });
    (lines || []).forEach(function (l) { box.appendChild(el('a', { class: 'tt-call', href: 'tel:' + String(l.tel).replace(/[^0-9]/g, '') }, '📞 ' + l.name + ' ', el('b', { text: fa(l.number) }))); });
    return box;
  }
  /* chats are kept in the student's account (ChatSync, kinds tutor / counselor): newest thread restored on open, every change saved */
  var KIND = { tutor: 'tutor', counsel: 'counselor' };
  function CS() { var c = root.ChatSync; return c && typeof c.put === 'function' && typeof c.latest === 'function' ? c : null; }
  function newId() {
    try { if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID(); } catch (e) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  function restoreChat(mode) {
    var cs = CS(); if (!cs || S.restored[mode]) return;
    S.restored[mode] = true;
    var apply = function () {
      var t = cs.latest(KIND[mode]);
      if (!t || !t.m || !t.m.length || S.chat[mode].length || S.busy) return;
      S.tid[mode] = t.id;
      S.chat[mode] = t.m.map(function (x) { return { role: x.r === 'u' ? 'user' : 'assistant', content: String(x.t || ''), at: +x.at || 0 }; });
      if (S.tab === mode && S.host && S.host.classList.contains('open')) show(mode);
    };
    try { Promise.resolve(cs.ready ? cs.ready() : null).then(apply, function () {}); } catch (e) {}
  }
  function saveChat(mode) {
    var cs = CS(); if (!cs) return;
    var hist = S.chat[mode], msgs = [], title = '';
    hist.forEach(function (m) {
      if (!m || m.crisis || !m.content) return;           // crisis replies (helpline box) stay on this device only
      if (!m.at) m.at = Date.now();
      if (!title && m.role === 'user') title = m.content;
      msgs.push({ r: m.role === 'user' ? 'u' : 'a', t: m.content, at: m.at });
    });
    if (!msgs.length) return;
    if (!S.tid[mode]) S.tid[mode] = newId();
    try { cs.put(KIND[mode], S.tid[mode], title || (mode === 'tutor' ? 'معلم' : 'مشاور'), msgs); } catch (e) {}
  }
  function renderChat(mode) {
    restoreChat(mode);
    var log = el('div', { class: 'tt-log', id: 'ttLog' });
    var hist = S.chat[mode];
    if (!hist.length) log.appendChild(note(mode === 'tutor'
      ? 'سؤال درسیت رو بنویس. جواب رو یه‌جا نمی‌دم؛ با سؤال‌های راهنما کمکت می‌کنم خودت حلش کنی. هر وقت خواستی «فقط جواب رو بگو» رو بزن.'
      : 'از استرس، انگیزه، خواب یا برنامه‌ریزیت بگو تا با هم یه قدم کوچیک و عملی پیدا کنیم. من مشاور متخصص نیستم، ولی همراهتم.'));
    hist.forEach(function (m) { log.appendChild(bubble(m)); });
    var input = el('textarea', { class: 'tt-input', id: 'ttInput', rows: '2', maxlength: '1200', 'aria-label': mode === 'tutor' ? 'سؤال درسی' : 'پیام به مشاور', placeholder: mode === 'tutor' ? 'مثلاً: شتاب جسم ۲ کیلویی با نیروی ۱۰ نیوتن چنده؟' : 'هر چی تو ذهنته بنویس…' });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(mode, input.value, false); } });
    var acts = el('div', { class: 'tt-acts', id: 'ttActs' });
    var last = hist[hist.length - 1];
    if (last && last.role === 'assistant' && last.actions) last.actions.forEach(function (a) { acts.appendChild(chip(mode, a)); });
    S.body.appendChild(log);
    S.body.appendChild(acts);
    var compose = el('div', { class: 'tt-compose' }, input, btn('بفرست', 'btn-primary tt-send', function () { send(mode, input.value, false); }));
    if (mode === 'tutor') {
      var file = el('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'tt-file', id: 'ttPhoto', 'aria-label': 'عکس سؤال' });
      file.addEventListener('change', function () { if (file.files && file.files[0]) photoSend(file.files[0]); file.value = ''; });
      compose.insertBefore(el('label', { class: 'btn btn-ghost tt-cam', for: 'ttPhoto', role: 'button', 'aria-label': 'فرستادن عکس سؤال' }, '📷'), input);
      S.body.appendChild(file);
    }
    S.body.appendChild(compose);
    log.scrollTop = log.scrollHeight;
  }
  function bubble(m) {
    var p = el('div', { class: 'tt-msg ' + (m.role === 'user' ? 'tt-u' : 'tt-a') + (m.crisis ? ' tt-c' : '') }, el('p', { text: m.content }));
    if (m.crisis) p.appendChild(crisisBox(m.lines));
    if (m.sources && m.sources.length) p.appendChild(el('small', { class: 'tt-src', text: 'منبع: ' + m.sources[0] }));
    return p;
  }
  function chip(mode, label) {
    return el('button', { type: 'button', class: 'tt-chip', on: { click: function () {
      if (label === 'جواب عکس رو بگو') { photoSend(null, true); return; }
      if (label === 'فقط جواب رو بگو') { var q = lastUser(mode); if (q) send(mode, q, true); return; }
      if (label === 'به دفتر اشتباه‌ها اضافه کن') { saveNote(lastUser(mode)); return; }
      send(mode, label, false);
    } } }, label);
  }
  function lastUser(mode) { var h = S.chat[mode]; for (var i = h.length - 1; i >= 0; i--) if (h[i].role === 'user') return h[i].content; return ''; }
  function saveNote(text) {
    if (!text) return;
    ACC.request('POST', '/api/tutor/mistakes', { note: text.slice(0, 400), source: 'chat' }).then(function (r) {
      toast(r.ok && r.body.saved ? 'به دفتر اشتباه‌هات اضافه شد 📒' : msgOf(r, 'دفتر اشتباه‌ها به‌زودی فعال می‌شه.'), 2600);
    });
  }
  function send(mode, raw, reveal) {
    var text = String(raw || '').trim();
    if (!text || S.busy) return;
    S.busy = true;
    var hist = S.chat[mode];
    var history = hist.filter(function (m) { return !m.crisis; }).slice(-8).map(function (m) { return { role: m.role, content: m.content }; });
    if (!reveal) { hist.push({ role: 'user', content: text, at: Date.now() }); saveChat(mode); }
    show(mode);
    var log = D.getElementById('ttLog'); if (log) log.appendChild(note('در حال فکر کردن…', 'tt-wait'));
    ACC.request('POST', '/api/tutor/chat', { message: text, mode: mode === 'tutor' ? 'socratic' : 'counsel', history: history, reveal: !!reveal }, 40000).then(function (r) {
      S.busy = false;
      if (!r.ok) { show(mode); var lg = D.getElementById('ttLog'); if (lg) lg.appendChild(err(r, 'جواب نرسید؛ دوباره امتحان کن.')); return; }
      var b = r.body;
      hist.push({ role: 'assistant', content: String(b.reply || ''), crisis: !!b.crisis, lines: b.lines, sources: b.sources, actions: b.crisis ? [] : (b.actions || []) });
      if (hist.length > 30) hist.splice(0, hist.length - 30);
      saveChat(mode);
      show(mode);
      if (b.suggest === 'counsel') toast('اگه دلت خواست، بخش «مشاور» هم هست 💬', 3200);
    });
  }

  /* photo of a question: downsized to 1280 px JPEG on the device, then a Socratic hint; «فقط جواب رو بگو» sends the same image again */
  var PHOTO = { b64: null };
  function shrink(fileObj) {
    return new Promise(function (resolve, reject) {
      var url = root.URL.createObjectURL(fileObj), img = new root.Image();
      img.onload = function () {
        var k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight)), c = D.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); root.URL.revokeObjectURL(url);
        resolve(String(c.toDataURL('image/jpeg', 0.8)).split(',')[1] || '');
      };
      img.onerror = function () { root.URL.revokeObjectURL(url); reject(new Error('img')); };
      img.src = url;
    });
  }
  function photoSend(fileObj, reveal) {
    if (S.busy) return;
    var go = function (b64) {
      if (!b64 || b64.length > 1100 * 1024) { toast('این عکس خیلی بزرگه یا خونده نشد.', 2600); return; }
      PHOTO.b64 = b64; S.busy = true;
      var hist = S.chat.tutor;
      if (!reveal) { hist.push({ role: 'user', content: '📷 عکس سؤال', at: Date.now() }); saveChat('tutor'); }
      show('tutor');
      var log = D.getElementById('ttLog'); if (log) log.appendChild(note('دارم عکس رو می‌خونم…', 'tt-wait'));
      ACC.request('POST', '/api/tutor/photo', { mime: 'image/jpeg', image: b64, reveal: !!reveal }, 45000).then(function (r) {
        S.busy = false;
        if (!r.ok) { show('tutor'); var lg = D.getElementById('ttLog'); if (lg) lg.appendChild(err(r, 'عکس بررسی نشد؛ دوباره امتحان کن.')); return; }
        hist.push({ role: 'assistant', content: String(r.body.reply || ''), photo: true, actions: r.body.revealed ? ['به دفتر اشتباه‌ها اضافه کن'] : ['جواب عکس رو بگو', 'به دفتر اشتباه‌ها اضافه کن'] });
        saveChat('tutor'); show('tutor');
      });
    };
    if (fileObj) shrink(fileObj).then(go, function () { toast('این عکس خونده نشد.', 2600); }); else go(PHOTO.b64);
  }

  /* ------------------------------------------------------------------ lesson notes (summary / flashcards) */
  function topicPicker(id) {
    var sel = el('select', { class: 'tt-select', id: id, 'aria-label': 'مبحث' });
    var all = (root.CaspierData && root.CaspierData.allTopics) || [];
    SUBJECTS.forEach(function (sj) {
      var g = el('optgroup', { label: sj[1] });
      all.filter(function (t) { return t.subject === sj[0]; }).forEach(function (t) { g.appendChild(el('option', { value: t.id, text: t.title })); });
      if (g.firstChild) sel.appendChild(g);
    });
    return sel;
  }
  function renderNotes() {
    var sel = topicPicker('ttNoteTopic'), out = el('div', { class: 'tt-notes' });
    var go = function (kind, level) {
      clear(out); out.appendChild(note('در حال آماده کردن…', 'tt-wait'));
      ACC.request('POST', '/api/tutor/lesson', { topicId: sel.value, kind: kind, level: level || undefined }, 40000).then(function (r) {
        clear(out);
        if (!r.ok) { out.appendChild(err(r)); return; }
        var b = r.body.body || {};
        out.appendChild(el('h3', { class: 'tt-h', text: r.body.title + (kind === 'cards' ? ' • فلش‌کارت' : kind === 'example' ? ' • مثال حل‌شده' : level === 'simple' ? ' • خلاصه (ساده‌تر)' : level === 'deep' ? ' • خلاصه (عمیق‌تر)' : ' • خلاصه') }));
        if (kind === 'example') {
          out.appendChild(el('p', { class: 'tt-ex-q', text: b.problem || '' }));
          var ol = el('ol', { class: 'tt-list' }); (b.steps || []).forEach(function (st) { ol.appendChild(el('li', { text: st })); }); out.appendChild(ol);
          out.appendChild(el('p', { class: 'tt-ex-take', text: '✅ ' + (b.takeaway || '') }));
        } else if (kind === 'cards') (b.cards || []).forEach(function (c) {
          var card = el('button', { type: 'button', class: 'tt-flash', 'aria-pressed': 'false' }, el('span', { class: 'tt-fq', text: c.q }), el('span', { class: 'tt-fa', text: c.a }));
          card.addEventListener('click', function () { var on = card.classList.toggle('on'); card.setAttribute('aria-pressed', on ? 'true' : 'false'); });
          out.appendChild(card);
        });
        else { var ul = el('ul', { class: 'tt-list' }); (b.points || []).forEach(function (pt) { ul.appendChild(el('li', { text: pt })); }); out.appendChild(ul); }
        if (r.body.cite) out.appendChild(el('small', { class: 'tt-src', text: 'منبع: ' + r.body.cite }));
        out.appendChild(note('نوشته‌ی خود کاسپیر برای مرور است، نه متن کتاب.', 'quiet'));
      });
    };
    S.body.appendChild(el('label', { class: 'tt-lab', for: 'ttNoteTopic', text: 'کدوم مبحث؟' }));
    S.body.appendChild(sel);
    S.body.appendChild(el('div', { class: 'btn-row' }, btn('خلاصه‌ی درس', 'btn-primary', function () { go('summary'); }), btn('فلش‌کارت', 'btn-ghost', function () { go('cards'); })));
    S.body.appendChild(el('div', { class: 'btn-row' }, btn('ساده‌تر', 'btn-ghost', function () { go('summary', 'simple'); }), btn('عمیق‌تر', 'btn-ghost', function () { go('summary', 'deep'); }), btn('مثال حل‌شده', 'btn-ghost', function () { go('example'); })));
    S.body.appendChild(out);
  }

  /* ------------------------------------------------------------------ voice class: a spoken mini-lesson, then an oral question graded */
  var VC = { rec: null, stream: null, chunks: [], timer: 0, q: null };
  function speakText(text) {
    return ACC.request('POST', '/api/ai/tts', { text: text.slice(0, 900) }, 30000).then(function (r) {
      if (r.ok && r.body.audio) {
        try {
          var bin = root.atob(r.body.audio), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          var url = root.URL.createObjectURL(new root.Blob([u8], { type: 'audio/wav' })), a = new root.Audio(url);
          a.addEventListener('ended', function () { root.URL.revokeObjectURL(url); }); a.play().catch(function () {}); return;
        } catch (e) {}
      }
      try { var u = new root.SpeechSynthesisUtterance(text); u.lang = 'fa-IR'; root.speechSynthesis.cancel(); root.speechSynthesis.speak(u); } catch (e) {}
    });
  }
  function vcStop(discard) {
    clearTimeout(VC.timer);
    if (VC.rec && VC.rec.state !== 'inactive') { VC.discard = !!discard; try { VC.rec.stop(); } catch (e) {} }
    if (VC.stream) { try { VC.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} VC.stream = null; }
  }
  function renderVoice() {
    var sel = topicPicker('ttVoiceTopic'), out = el('div', { class: 'tt-voice', 'aria-live': 'polite' });
    S.body.appendChild(note('یه درس کوتاه صوتی می‌شنوی، بعد یه سؤال شفاهی؛ جوابت رو با صدا بگو تا بررسیش کنم.'));
    S.body.appendChild(el('label', { class: 'tt-lab', for: 'ttVoiceTopic', text: 'کدوم مبحث؟' }));
    S.body.appendChild(sel);
    S.body.appendChild(el('div', { class: 'btn-row' }, btn('شروع کلاس', 'btn-primary', function () {
      clear(out); out.appendChild(note('در حال آماده کردن درس…', 'tt-wait'));
      ACC.request('POST', '/api/tutor/voice-class', { topicId: sel.value }, 40000).then(function (r) {
        clear(out);
        if (!r.ok) { out.appendChild(err(r)); return; }
        VC.q = r.body.question;
        out.appendChild(el('p', { class: 'tt-note tt-lesson', text: r.body.lesson }));
        out.appendChild(el('p', { class: 'tt-h', text: '❓ ' + r.body.question }));
        out.appendChild(el('div', { class: 'btn-row' }, btn('🔊 پخش درس', 'btn-ghost', function () { speakText(r.body.lesson + ' ' + r.body.question); }), btn('🎙 جواب بده', 'btn-primary', function () { vcRecord(out); })));
      });
    })));
    S.body.appendChild(out);
  }
  function vcRecord(out) {
    var md = root.navigator.mediaDevices;
    if (!md || !md.getUserMedia || !root.MediaRecorder) { toast('این دستگاه ضبط صدا را پشتیبانی نمی‌کند.', 3000); return; }
    var types = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'], mime = '';
    for (var i = 0; i < types.length; i++) { try { if (root.MediaRecorder.isTypeSupported(types[i])) { mime = types[i]; break; } } catch (e) {} }
    md.getUserMedia({ audio: true }).then(function (stream) {
      VC.stream = stream; VC.chunks = []; VC.discard = false;
      var rec = new root.MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined); VC.rec = rec;
      rec.ondataavailable = function (e) { if (e.data && e.data.size) VC.chunks.push(e.data); };
      rec.onstop = function () {
        var type = rec.mimeType || mime || 'audio/webm', blob = new root.Blob(VC.chunks, { type: type }); VC.rec = null;
        if (VC.discard || blob.size < 300) return;
        var fr = new root.FileReader();
        fr.onload = function () {
          var b64 = String(fr.result || '').split(',')[1] || '';
          clear(out); out.appendChild(note('دارم جوابت رو بررسی می‌کنم…', 'tt-wait'));
          ACC.request('POST', '/api/tutor/voice-class', { step: 'grade', question: VC.q, mime: type, audio: b64 }, 40000).then(function (r) {
            clear(out);
            if (!r.ok) { out.appendChild(err(r)); return; }
            var v = r.body.verdict;
            out.appendChild(el('p', { class: 'tt-note quiet', text: 'تو گفتی: ' + (r.body.transcript || '—') }));
            out.appendChild(el('p', { class: 'tt-verdict ' + (v === 'correct' ? 'ok' : v === 'wrong' ? 'no' : ''), text: v === 'correct' ? 'درسته ✅' : v === 'wrong' ? 'هنوز نه' : 'نصفه‌نیمه درست' }));
            out.appendChild(el('p', { class: 'tt-note', text: r.body.feedback || '' }));
          });
        };
        fr.readAsDataURL(blob);
      };
      rec.start();
      clear(out);
      out.appendChild(note('🎙 در حال ضبط… جوابت رو بگو (حداکثر ۳۰ ثانیه).'));
      out.appendChild(el('div', { class: 'btn-row' }, btn('ارسال جواب', 'btn-primary', function () { vcStop(false); }), btn('لغو', 'btn-ghost', function () { vcStop(true); clear(out); })));
      VC.timer = setTimeout(function () { vcStop(false); }, 30000);
    }, function () { toast('اجازهٔ میکروفون داده نشد.', 3000); });
  }

  /* ------------------------------------------------------------------ adaptive placement */
  function renderPlace() {
    var P = S.place;
    if (P && P.q) return renderPlaceQ();
    if (P && P.result) return renderPlaceResult(P.result);
    var picks = {};
    var box = el('div', { class: 'tt-subjects', role: 'group', 'aria-label': 'درس‌ها' });
    SUBJECTS.forEach(function (s) {
      var id = 'ttSub_' + s[0];
      var cb = el('input', { type: 'checkbox', id: id, checked: s[0] !== 'math' ? true : null });
      picks[s[0]] = cb;
      box.appendChild(el('label', { class: 'tt-check', for: id }, cb, el('span', { text: s[1] })));
    });
    S.body.appendChild(note('یه آزمون کوتاه و تطبیقی: برای هر درس سه سؤال، که با جواب‌هات سخت‌تر یا ساده‌تر می‌شه. نتیجه، برنامه‌ی هفتگیت رو تنظیم می‌کنه و جواب‌ها جزو تمرین‌هات ثبت می‌شن.'));
    S.body.appendChild(box);
    S.body.appendChild(el('div', { class: 'btn-row' }, btn('شروع تعیین سطح', 'btn-primary', function () {
      var subs = SUBJECTS.map(function (s) { return s[0]; }).filter(function (k) { return picks[k].checked; });
      if (!subs.length) { toast('حداقل یه درس رو انتخاب کن.', 2400); return; }
      placeStep({ subjects: subs });
    })));
  }
  function placeStep(body) {
    if (S.busy) return; S.busy = true;
    clear(S.body); S.body.appendChild(note('یه لحظه…', 'tt-wait'));
    ACC.request('POST', '/api/tutor/placement', body, 30000).then(function (r) {
      S.busy = false;
      if (!r.ok) { S.place = null; clear(S.body); S.body.appendChild(err(r)); S.body.appendChild(btn('از اول', 'btn-ghost', function () { S.place = null; show('place'); })); return; }
      S.place = r.body.done ? { result: r.body.placement } : { q: r.body };
      show('place');
    });
  }
  function renderPlaceQ() {
    var q = S.place.q;
    var pct = Math.round(((q.n - 1) / Math.max(1, q.total)) * 100);
    S.body.appendChild(el('div', { class: 'qprogress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, el('div', { class: 'qprogress-fill', style: 'width:' + pct + '%' })));
    S.body.appendChild(el('p', { class: 'qmeta' }, 'سؤال ', el('b', { text: fa(q.n) }), ' از ' + fa(q.total) + ' · ' + q.subject + (q.question.topic ? ' · ' + q.question.topic : '')));
    S.body.appendChild(el('p', { class: 'qtext tt-stem', text: q.question.stem || '' }));
    (q.question.options || []).forEach(function (o, i) {
      S.body.appendChild(el('button', { type: 'button', class: 'opt tt-opt', on: { click: function () { placeStep({ token: q.token, questionId: q.questionId, letter: LETTERS[i] }); } } },
        el('span', { class: 'opt-letter', text: LETTERS[i] }), el('span', { text: o })));
    });
  }
  function renderPlaceResult(pl) {
    S.body.appendChild(el('h3', { class: 'tt-h', text: 'نتیجه‌ی تعیین سطح' }));
    var list = el('div', { class: 'tt-levels' });
    (pl && pl.subjects || []).forEach(function (s) {
      list.appendChild(el('div', { class: 'tt-level' }, el('span', { class: 'tt-level-t', text: s.title }),
        el('span', { class: 'tt-bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(4, s.score || 0) + '%' })),
        el('b', { text: s.score === null || s.score === undefined ? '—' : fa(s.score) + '٪' }), el('small', { text: (s.level || '') + ' · ' + fa(s.correct) + ' از ' + fa(s.n) })));
    });
    S.body.appendChild(list);
    S.body.appendChild(el('div', { class: 'btn-row' }, btn('ببین برنامه‌ی هفته', 'btn-primary', function () { S.place = null; show('plan'); }), btn('دوباره', 'btn-ghost', function () { S.place = null; show('place'); })));
  }

  /* ------------------------------------------------------------------ weekly plan */
  function renderPlan() {
    S.body.appendChild(note('در حال آماده کردن برنامه…', 'tt-wait'));
    ACC.request('GET', '/api/tutor/plan').then(function (r) {
      if (S.tab !== 'plan') return;
      clear(S.body);
      if (!r.ok) { S.body.appendChild(err(r)); return; }
      paintPlan(r.body);
    });
  }
  function paintPlan(d) {
    var st = d.settings || {}, off = {};
    (st.offDays || []).forEach(function (x) { off[x] = true; });
    var sel = el('select', { class: 'tt-select', id: 'ttMins', 'aria-label': 'زمان مطالعه‌ی روزانه' });
    [30, 45, 60, 90, 120, 150, 180, 240].forEach(function (m) { sel.appendChild(el('option', { value: String(m), selected: m === st.dailyMin ? true : null, text: fa(m) + ' دقیقه' })); });
    if (![30, 45, 60, 90, 120, 150, 180, 240].includes(st.dailyMin)) sel.appendChild(el('option', { value: String(st.dailyMin), selected: true, text: fa(st.dailyMin) + ' دقیقه' }));
    var days = el('div', { class: 'tt-days', role: 'group', 'aria-label': 'روزهای استراحت' });
    WEEK.forEach(function (w, i) {
      var b = el('button', { type: 'button', class: 'tt-day' + (off[i] ? ' on' : ''), 'aria-pressed': off[i] ? 'true' : 'false', on: { click: function () { off[i] = !off[i]; b.classList.toggle('on', !!off[i]); b.setAttribute('aria-pressed', off[i] ? 'true' : 'false'); } } }, w);
      days.appendChild(b);
    });
    var form = el('div', { class: 'tt-form' },
      el('label', { class: 'tt-lab', for: 'ttMins', text: 'هر روز چقدر وقت داری؟' }), sel,
      el('p', { class: 'tt-lab', text: 'روزهای استراحت:' }), days,
      el('div', { class: 'btn-row' }, btn('ذخیره و برنامه‌ریزی دوباره', 'btn-primary', function () {
        var od = Object.keys(off).filter(function (k) { return off[k]; }).map(Number);
        clear(S.body); S.body.appendChild(note('در حال برنامه‌ریزی…', 'tt-wait'));
        ACC.request('POST', '/api/tutor/plan', { dailyMin: Number(sel.value), offDays: od }).then(function (r) {
          clear(S.body);
          if (!r.ok) { S.body.appendChild(err(r)); return; }
          toast(r.body.coachSynced ? 'برنامه ذخیره شد؛ مربی هم با همین یادآوری می‌کنه ✅' : 'برنامه ذخیره شد ✅', 3000);
          paintPlan(r.body);
        });
      })));
    if (d.adjust && d.adjust.note) S.body.appendChild(note(d.adjust.note, 'tt-adjust'));
    if (!d.placement) S.body.appendChild(el('p', { class: 'tt-note' }, 'برای برنامه‌ی دقیق‌تر، اول ', el('button', { type: 'button', class: 'tt-link', on: { click: function () { show('place'); } } }, 'تعیین سطح'), ' رو انجام بده.'));
    var plan = d.plan || { days: [] };
    var today = new Date(Date.now() + 210 * 60000).toISOString().slice(0, 10);
    var list = el('div', { class: 'tt-week' });
    plan.days.forEach(function (day) {
      var card = el('div', { class: 'tt-dcard' + (day.iso === today ? ' today' : '') + (day.off ? ' off' : '') },
        el('div', { class: 'tt-dhead' }, el('b', { text: day.weekday }), el('small', { text: dayLabel(day.iso) + (day.iso === today ? ' · امروز' : '') }), el('span', { class: 'tt-dmin', text: day.off ? 'استراحت' : fa(day.total) + ' دقیقه' })));
      (day.blocks || []).forEach(function (b) {
        var t = b.kind === 'learn' ? 'یادگیری «' + b.title + '»' : b.kind === 'review' ? 'مرور ' + fa(b.n) + ' اشتباه قبلی' : 'تمرین ترکیبی «' + b.title + '»';
        card.appendChild(el('p', { class: 'tt-block tt-' + b.kind }, el('span', { text: fa(b.min) + ' دقیقه' }), ' ' + t));
      });
      list.appendChild(card);
    });
    S.body.appendChild(list);
    S.body.appendChild(form);
    if (!d.persisted) S.body.appendChild(note('این برنامه فعلاً فقط روی همین صفحه است و به‌زودی ذخیره هم می‌شه.', 'quiet'));
  }

  /* ------------------------------------------------------------------ mistakes: due review (interleaved) + notebook */
  function renderMistakes() {
    if (S.review && S.review.items) return renderReview();
    S.body.appendChild(note('در حال خوندن اشتباه‌ها…', 'tt-wait'));
    ACC.request('GET', '/api/tutor/mistakes').then(function (r) {
      if (S.tab !== 'mistakes') return;
      clear(S.body);
      if (!r.ok) { S.body.appendChild(err(r)); return; }
      var q = r.body.queue || [], notes = (r.body.notes || []).filter(function (n) { return !n.resolved; });
      if (!q.length && !notes.length) { S.body.appendChild(note('الان هیچ اشتباهی برای مرور سررسید نشده 👏 با تمرین تازه ادامه بده.')); return; }
      if (q.length) {
        S.body.appendChild(el('h3', { class: 'tt-h', text: 'سررسید شده برای مرور (' + fa(q.length) + ')' }));
        S.body.appendChild(note('چیدمان درهمه: دو سؤال پشت‌سرهم از یه فصل نیستن تا مغزت بین مبحث‌ها جابه‌جا شه و بهتر یاد بگیری.', 'quiet'));
        var ul = el('ul', { class: 'tt-list' });
        q.forEach(function (x) { ul.appendChild(el('li', null, el('b', { text: x.concept }), ' — ' + x.topic + (x.miss >= 2 ? ' (' + fa(x.miss) + ' بار)' : ''))); });
        S.body.appendChild(ul);
        S.body.appendChild(el('div', { class: 'btn-row' }, btn('شروع مرور', 'btn-primary', function () { S.review = { items: q.slice(0, 10), i: 0, right: 0, cur: null }; show('mistakes'); })));
      }
      if (notes.length) {
        S.body.appendChild(el('h3', { class: 'tt-h', text: 'دفتر اشتباه‌های من' }));
        var nl = el('ul', { class: 'tt-list' });
        notes.forEach(function (n) {
          var li = el('li', null, el('span', { text: n.note }), ' ', el('button', { type: 'button', class: 'tt-link', on: { click: function () {
            ACC.request('POST', '/api/tutor/mistakes/resolve', { id: n.id }).then(function (rr) { if (rr.ok && rr.body.resolved) li.remove(); });
          } } }, 'حل شد ✓'));
          nl.appendChild(li);
        });
        S.body.appendChild(nl);
      }
    });
  }
  function renderReview() {
    var R = S.review;
    if (R.i >= R.items.length) {
      S.body.appendChild(el('h3', { class: 'tt-h', text: 'مرور تموم شد 🎉' }));
      S.body.appendChild(note(fa(R.right) + ' از ' + fa(R.items.length) + ' درست. اشتباه‌هایی که درست زدی به جعبه‌ی بعدی رفتن و دیرتر دوباره میان.'));
      S.body.appendChild(el('div', { class: 'btn-row' }, btn('برگرد به اشتباه‌ها', 'btn-primary', function () { S.review = null; show('mistakes'); })));
      return;
    }
    var it = R.items[R.i];
    S.body.appendChild(el('p', { class: 'qmeta' }, 'مرور ', el('b', { text: fa(R.i + 1) }), ' از ' + fa(R.items.length) + ' · ' + it.topic));
    if (R.cur && R.cur.result) return paintReviewResult(R);
    if (R.cur && R.cur.q) return paintReviewQ(R);
    S.body.appendChild(note('یه لحظه…', 'tt-wait'));
    ACC.request('POST', '/api/learn/question', { topic: it.topic, concept: it.concept }, 30000).then(function (r) {
      if (S.tab !== 'mistakes' || S.review !== R) return;
      if (!r.ok) { clear(S.body); S.body.appendChild(err(r)); S.body.appendChild(btn('بعدی', 'btn-ghost', function () { R.i++; R.cur = null; show('mistakes'); })); return; }
      R.cur = { q: r.body.question, id: r.body.questionId };
      show('mistakes');
    });
  }
  function paintReviewQ(R) {
    var q = R.cur.q;
    S.body.appendChild(el('p', { class: 'qtext tt-stem', text: q.stem || '' }));
    (q.options || []).forEach(function (o, i) {
      S.body.appendChild(el('button', { type: 'button', class: 'opt tt-opt', on: { click: function () {
        if (S.busy) return; S.busy = true;
        ACC.request('POST', '/api/learn/answer', { questionId: R.cur.id, pickedLetter: LETTERS[i], confidence: 'نسبتاً مطمئن' }).then(function (r) {
          S.busy = false;
          if (!r.ok) { toast(msgOf(r, 'ثبت نشد؛ دوباره بزن.'), 2600); return; }
          R.cur.result = r.body; if (r.body.correct) R.right++;
          show('mistakes');
        });
      } } }, el('span', { class: 'opt-letter', text: LETTERS[i] }), el('span', { text: o })));
    });
  }
  function paintReviewResult(R) {
    var res = R.cur.result;
    S.body.appendChild(el('p', { class: 'tt-verdict ' + (res.correct ? 'ok' : 'no'), text: res.correct ? 'درسته ✅' : 'هنوز نه — جواب درست گزینه‌ی «' + res.correctLetter + '» بود.' }));
    if (res.reasoning) S.body.appendChild(el('p', { class: 'tt-note', text: res.reasoning }));
    if (res.source) S.body.appendChild(el('small', { class: 'tt-src', text: 'منبع: ' + res.source }));
    S.body.appendChild(el('div', { class: 'btn-row' }, btn(R.i + 1 < R.items.length ? 'بعدی' : 'پایان', 'btn-primary', function () { R.i++; R.cur = null; show('mistakes'); }),
      !res.correct ? btn('با معلم حلش کن', 'btn-ghost', function () { var stem = (R.cur.q && R.cur.q.stem) || ''; show('tutor'); send('tutor', stem, false); }) : null));
  }

  /* ------------------------------------------------------------------ entry points: a home card and a button in the assistant's toolbar */
  function mountEntries() {
    if (!allowed()) return;
    var grid = D.querySelector('.starter-grid');
    if (grid && !D.getElementById('tutorCard')) {
      var card = el('div', { class: 'starter-card span-all tt-card', id: 'tutorCard', role: 'button', tabindex: '0', 'aria-label': 'معلم خصوصی و مشاور',
        on: { click: function () { open('tutor'); }, keydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open('tutor'); } } } },
        el('div', { class: 'starter-icon tt-icon', 'aria-hidden': 'true', text: '🧑‍🏫' }),
        el('div', { class: 'starter-text' }, el('div', { class: 'starter-title', text: 'معلم خصوصی و مشاور' }), el('div', { class: 'starter-desc', text: 'قدم‌به‌قدم حل کن، تعیین سطح و برنامه‌ی هفتگی' })));
      grid.insertBefore(card, grid.firstChild);
    }
    var tools = D.querySelector('.coach-tools');
    if (tools && !D.getElementById('tutorTool')) {
      tools.appendChild(el('button', { type: 'button', class: 'coach-tool', id: 'tutorTool', 'aria-label': 'معلم خصوصی', on: { click: function () { open('tutor'); } } },
        el('span', { class: 'tt-tool-i', 'aria-hidden': 'true', text: '🧑‍🏫' }), el('span', { class: 'coach-tool-l', text: 'معلم خصوصی' })));
    }
  }
  ACC.onChange(mountEntries);
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', mountEntries); else mountEntries();
  root.CaspierTutor = Object.freeze({ open: open, close: hide });
})(window);
