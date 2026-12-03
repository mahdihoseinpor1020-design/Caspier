/* Caspier — live voice mode: a full-screen, hands-free conversation (online build only; needs CaspierAccount + CaspierVAD).
   mic (echo-cancelled) → AnalyserNode level → CaspierVAD (vad.js) → one recorded turn (webm/opus; WAV fallback) → /api/ai/voice
   with the last few turns as context → reply text → /api/ai/tts → played through the same AudioContext (output level drives the orb).
   Talking while Caspier talks stops the playback (barge-in) and starts the next turn. No third-party code, no innerHTML. */
(function (root) {
  'use strict';
  var D = root.document, VADm = root.CaspierVAD;
  if (!D || !VADm) return;
  var ACC = function () { return root.CaspierAccount; };

  var L = {
    boot: 'در حال آماده‌سازی میکروفون…', listening: 'گوش می‌دهم… حرفت را بزن', hearing: 'می‌شنوم…', thinking: 'دارم فکر می‌کنم…',
    speaking: 'کاسپیر صحبت می‌کند — برای قطع کردن، حرف بزن', muted: 'میکروفون بی‌صداست', you: 'تو', me: 'کاسپیر',
    mute: 'بی‌صدا', unmute: 'باصدا', end: 'پایان', retry: 'تلاش دوباره', browser: 'باز کردن در مرورگر', chat: 'ادامه با چت متنی',
    textOnly: 'پخش صدای پاسخ الان ممکن نیست؛ پاسخ‌ها را همین‌جا بخوان.', noAnswer: 'پاسخ نرسید؛ دوباره بگو.', tooLong: 'این بخش خیلی طولانی بود؛ کوتاه‌تر بگو.',
    limit: 'سهمیهٔ گفت‌وگوی صوتی امروزت تمام شد 🌙 فردا دوباره با هم حرف می‌زنیم — با پرمیوم سهمیه بیشتر است.',
    off: 'گفت‌وگوی صوتی فعلاً فعال نیست. کمی بعد دوباره امتحان کن.', access: 'گفت‌وگوی صوتی بعد از فعال‌شدن دسترسی‌ات در ربات کاسپیر باز می‌شود.',
    denied: 'کاسپیر اجازهٔ استفاده از میکروفون را ندارد.', nomic: 'میکروفونی پیدا نشد.', busy: 'میکروفون دست برنامهٔ دیگری است (مثلاً تماس یا ضبط صدا). آن را ببند و دوباره امتحان کن.',
    unsupported: 'این نسخهٔ تلگرام یا مرورگر اجازهٔ میکروفون نمی‌دهد. تلگرام را به‌روز کن یا کاسپیر را در مرورگر باز کن.',
    helpAndroid: 'تنظیمات گوشی ← برنامه‌ها ← Telegram ← مجوزها ← میکروفون را روشن کن، بعد «تلاش دوباره» را بزن.',
    helpIos: 'تنظیمات آیفون ← Telegram ← میکروفون را روشن کن، بعد «تلاش دوباره» را بزن.', helpWeb: 'از نماد قفل کنار نشانی، میکروفون را مجاز کن و «تلاش دوباره» را بزن.'
  };
  var FA = '۰۱۲۳۴۵۶۷۸۹'; function fa(v) { return String(v).replace(/\d/g, function (d) { return FA[d]; }); }
  function el(tag, cls, text) { var n = D.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
  function btn(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function toast(t, ms) { try { if (root.showToast) root.showToast(t, ms || 2600); } catch (e) {} }
  function now() { return root.performance && root.performance.now ? root.performance.now() : Date.now(); }
  var reduced = function () { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };
  function tgEvent(name, data) {
    try {
      if (root.TelegramWebviewProxy && root.TelegramWebviewProxy.postEvent) { root.TelegramWebviewProxy.postEvent(name, JSON.stringify(data || {})); return true; }
      if (root.parent && root.parent !== root) { root.parent.postMessage(JSON.stringify({ eventType: name, eventData: data || {} }), 'https://web.telegram.org'); return true; }
    } catch (e) {}
    return false;
  }
  function haptic(kind) {                                         // Telegram HapticFeedback (Mini App), vibration elsewhere
    try {
      var h = root.Telegram && root.Telegram.WebApp && root.Telegram.WebApp.HapticFeedback;
      if (kind === 'error' || kind === 'success') { if (h) return h.notificationOccurred(kind); if (ACC() && ACC().inMiniApp) return tgEvent('web_app_trigger_haptic_feedback', { type: 'notification', notification_type: kind }); }
      else { if (h) return h.impactOccurred(kind); if (ACC() && ACC().inMiniApp) return tgEvent('web_app_trigger_haptic_feedback', { type: 'impact', impact_style: kind }); }
      if (root.navigator.vibrate) root.navigator.vibrate(kind === 'error' ? [30, 40, 30] : 12);
    } catch (e) {}
  }

  /* ------------------------------------------------------------------ session state */
  var S = null;                // one live session at a time
  function fresh() {
    return { state: 'boot', ui: null, ctx: null, stream: null, src: null, anIn: null, anOut: null, buf: null, vad: null, tick: 0, raf: 0, last: 0,
      rec: null, chunks: [], recMime: '', recDiscard: false, pcm: null, proc: null, ring: [], wav: false, turn: 0, pending: 0, play: null,
      hist: [], muted: false, tts: true, level: 0, outLevel: 0, t0: Date.now(), clock: 0, hearing: false, focus: D.activeElement };
  }
  function setState(st, text) {
    if (!S) return;
    if (S.state === 'thinking' && st !== 'thinking' && S.vad) { S.vad.reset(); S.hearing = false; }   // what was heard while thinking is not a turn
    S.state = st;
    var u = S.ui; u.host.setAttribute('data-state', st);
    u.status.textContent = text || L[st] || '';
    u.mute.textContent = S.muted ? L.unmute : L.mute; u.mute.setAttribute('aria-pressed', S.muted ? 'true' : 'false');
    if (reduced()) drawOrb(0);
  }

  /* ------------------------------------------------------------------ view */
  function build() {
    var host = el('div', 'cvl'); host.setAttribute('role', 'dialog'); host.setAttribute('aria-modal', 'true'); host.setAttribute('aria-label', 'گفت‌وگوی صوتی با کاسپیر'); host.dir = 'rtl';
    var top = el('div', 'cvl-top'), brand = el('b', 'cvl-brand', 'کاسپیر'), clock = el('span', 'cvl-clock', '۰:۰۰'); clock.dir = 'ltr';
    top.appendChild(brand); top.appendChild(clock);
    var stage = el('div', 'cvl-stage'), cv = el('canvas', 'cvl-orb'); cv.setAttribute('aria-hidden', 'true'); stage.appendChild(cv);
    var status = el('p', 'cvl-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    var log = el('div', 'cvl-log'); log.setAttribute('aria-live', 'polite'); log.setAttribute('aria-label', 'متن گفت‌وگو');
    var err = el('div', 'cvl-err'); err.hidden = true; err.setAttribute('role', 'alert');
    var ctl = el('div', 'cvl-ctl');
    var mute = btn('cvl-btn cvl-mute', L.mute, function () { toggleMute(); });
    var end = btn('cvl-btn cvl-end', L.end, function () { close(); });
    ctl.appendChild(mute); ctl.appendChild(end);
    [top, stage, status, log, err, ctl].forEach(function (n) { host.appendChild(n); });
    host.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    D.body.appendChild(host);
    return { host: host, cv: cv, status: status, log: log, err: err, mute: mute, end: end, clock: clock };
  }
  function line(who, text) {
    var p = el('p', who === 'u' ? 'cvl-u' : 'cvl-a'), b = el('b', null, (who === 'u' ? L.you : L.me) + ': '), s = el('span', null, text);
    p.appendChild(b); p.appendChild(s); S.ui.log.appendChild(p);
    while (S.ui.log.children.length > 8) S.ui.log.removeChild(S.ui.log.firstChild);
    S.ui.log.scrollTop = S.ui.log.scrollHeight; return s;
  }
  function note(text) { var p = el('p', 'cvl-note', text); S.ui.log.appendChild(p); S.ui.log.scrollTop = S.ui.log.scrollHeight; }
  function fail(msg, help, extra) {                              // a stop that needs the user: message + what to do next
    if (!S) return; stopTurn(true); stopPlay(); haptic('error');
    var e = S.ui.err; while (e.firstChild) e.removeChild(e.firstChild);
    e.appendChild(el('p', 'cvl-err-m', msg)); if (help) e.appendChild(el('p', 'cvl-err-h', help));
    var row = el('div', 'cvl-ctl'); (extra || []).forEach(function (b) { row.appendChild(b); }); e.appendChild(row); e.hidden = false;
    setState('error', msg);
    var f = row.querySelector('button'); if (f) try { f.focus(); } catch (x) {}
  }

  /* ------------------------------------------------------------------ orb (canvas 2D; static under reduced motion) */
  var COL = { boot: [120, 130, 150], listening: [46, 196, 182], thinking: [140, 98, 235], speaking: [255, 170, 64], muted: [110, 116, 128], error: [232, 84, 84] };
  function drawOrb(t) {
    if (!S) return; var cv = S.ui.cv, dpr = Math.min(2, root.devicePixelRatio || 1), w = cv.clientWidth || 240, h = cv.clientHeight || 240;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    var g = cv.getContext && cv.getContext('2d'); if (!g) return;
    var still = reduced(), c = COL[S.state] || COL.listening, lv = still ? 0 : S.state === 'speaking' ? S.outLevel : S.state === 'listening' ? S.level : 0;
    var cx = cv.width / 2, cy = cv.height / 2, R = Math.min(cx, cy) * 0.62 * (1 + 0.16 * lv), k = t / 1000;
    g.clearRect(0, 0, cv.width, cv.height);
    var halo = g.createRadialGradient(cx, cy, R * 0.4, cx, cy, R * 1.6);
    halo.addColorStop(0, 'rgba(' + c + ',' + (0.35 + 0.3 * lv) + ')'); halo.addColorStop(1, 'rgba(' + c + ',0)');
    g.fillStyle = halo; g.fillRect(0, 0, cv.width, cv.height);
    g.beginPath();
    var amp = still ? 0 : S.state === 'thinking' ? 0.05 : S.state === 'muted' || S.state === 'error' ? 0.01 : 0.025 + 0.09 * lv;
    for (var i = 0; i <= 72; i++) {
      var a = i / 72 * Math.PI * 2, r = R * (1 + amp * Math.sin(a * 3 + k * 1.7) + amp * 0.6 * Math.sin(a * 5 - k * 2.3));
      if (i) g.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a)); else g.moveTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
    var body = g.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R * 1.05);
    body.addColorStop(0, 'rgba(255,255,255,0.92)'); body.addColorStop(0.35, 'rgb(' + c + ')'); body.addColorStop(1, 'rgba(' + c.map(function (x) { return x * 0.45 | 0; }) + ',1)');
    g.fillStyle = body; g.fill();
    if (S.state === 'thinking' && !still) for (var j = 0; j < 3; j++) {            // three dots orbiting while thinking
      var b = k * 2.4 + j * 2.094; g.beginPath(); g.arc(cx + R * 1.25 * Math.cos(b), cy + R * 1.25 * Math.sin(b), R * 0.06, 0, 7); g.fillStyle = 'rgba(' + c + ',0.9)'; g.fill();
    }
  }
  function frame(t) { if (!S) return; drawOrb(t || 0); S.raf = reduced() ? 0 : root.requestAnimationFrame(frame); }

  /* ------------------------------------------------------------------ audio in: level + VAD */
  function level(an) { if (!an) return 0; if (!S.buf || S.buf.length !== an.fftSize) S.buf = new Float32Array(an.fftSize); an.getFloatTimeDomainData(S.buf); return VADm.rms(S.buf); }
  function tick() {
    if (!S) return; var t = now(), dt = Math.min(200, t - S.last || 20); S.last = t;
    var secs = Math.floor((Date.now() - S.t0) / 1000); if (secs !== S.clock) { S.clock = secs; S.ui.clock.textContent = fa(Math.floor(secs / 60)) + ':' + fa(('0' + secs % 60).slice(-2)); }
    if (S.play && S.anOut) S.outLevel = S.outLevel * 0.6 + Math.min(1, level(S.anOut) * 6) * 0.4; else S.outLevel *= 0.8;
    if (S.muted || S.state === 'error' || S.state === 'boot') return;
    var r = level(S.anIn), ev = S.vad.push(r, dt);
    S.level = S.level * 0.5 + S.vad.norm(r) * 0.5;
    if (!ev || S.state === 'thinking') return;                  // what is said while Caspier thinks is not a new turn
    if (ev.type === 'onset') startTurn();
    else if (ev.type === 'cancel') stopTurn(true);
    else if (ev.type === 'start') { if (S.play) { stopPlay(); haptic('light'); } S.hearing = true; setState('listening', L.hearing); }
    else if (ev.type === 'end') { S.hearing = false; stopTurn(false); }
  }

  /* ------------------------------------------------------------------ one turn: record → upload */
  function pickMime() {
    if (!root.MediaRecorder) return '';
    var ts = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
    for (var i = 0; i < ts.length; i++) try { if (root.MediaRecorder.isTypeSupported(ts[i])) return ts[i]; } catch (e) {}
    return '';
  }
  function startTurn() {
    if (S.rec || S.pcm) return;
    S.turn++;
    if (S.wav) { S.pcm = S.ring.slice(); return; }                // WAV: keep ~0.4 s of pre-roll from the ring
    try {
      var rec = new root.MediaRecorder(S.stream, S.recMime ? { mimeType: S.recMime, audioBitsPerSecond: 32000 } : undefined), id = S.turn, chunks = [];
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = function () { if (!S || rec.discard) return; var type = rec.mimeType || S.recMime || 'audio/webm'; upload(new root.Blob(chunks, { type: type }), type, id); };
      rec.start(); S.rec = rec;
    } catch (e) { S.wav = true; S.pcm = S.ring.slice(); }
  }
  function stopTurn(discard) {
    if (!S) return; var had = !!(S.rec || S.pcm);
    if (!discard && had) setState('thinking');                   // from here until the reply, nothing heard opens a new turn
    if (S.rec) { var r = S.rec; S.rec = null; r.discard = !!discard; try { r.stop(); } catch (e) {} }
    if (S.pcm) { var p = S.pcm; S.pcm = null; if (!discard) upload(wavBlob(p, S.ctx.sampleRate), 'audio/wav', S.turn); }
    if (S.state === 'listening' && S.hearing && discard) { S.hearing = false; setState('listening'); }
  }
  function wavBlob(chunks, rate) {                               // Float32 chunks → 16 kHz 16-bit mono WAV
    var n = 0, i, j; for (i = 0; i < chunks.length; i++) n += chunks[i].length;
    var step = rate / 16000, out = Math.floor(n / step), dv = new DataView(new ArrayBuffer(44 + out * 2)), all = new Float32Array(n), o = 0;
    for (i = 0; i < chunks.length; i++) { all.set(chunks[i], o); o += chunks[i].length; }
    function w(off, s) { for (var k = 0; k < 4; k++) dv.setUint8(off + k, s.charCodeAt(k)); }
    w(0, 'RIFF'); dv.setUint32(4, 36 + out * 2, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, out * 2, true);
    for (j = 0; j < out; j++) { var v = Math.max(-1, Math.min(1, all[Math.floor(j * step)])); dv.setInt16(44 + j * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
    return new root.Blob([dv.buffer], { type: 'audio/wav' });
  }
  function msgOf(r, f) { return (r && r.body && typeof r.body.message === 'string' && r.body.message) || f; }
  function upload(blob, mime, id) {
    if (!S || blob.size < 600) { if (S) setState('listening'); return; }
    var mine = S; S.pending = id; setState('thinking'); haptic('light');
    var you = line('u', '…'), fr = new root.FileReader();
    fr.onload = function () {
      if (S !== mine || S.pending !== id) return;
      var b64 = String(fr.result || '').split(',')[1] || '';
      ACC().request('POST', '/api/ai/voice', { mime: mime, audio: b64, live: true, history: S.hist.slice(-8) }, 40000).then(function (r) {
        if (S !== mine || S.pending !== id) return; S.pending = 0;
        if (!r.ok) {
          var code = r.body && r.body.error;
          if (r.status === 429 && code === 'rate_limited') return fail(L.limit, '', [btn('cvl-btn', L.chat, function () { close(); toChat(); }), btn('cvl-btn cvl-end', L.end, close)]);
          if (r.status === 503 || r.status === 403 || r.status === 429) return fail(msgOf(r, L.off), '', [btn('cvl-btn cvl-end', L.end, close)]);
          you.textContent = '—'; note(r.status === 400 ? L.tooLong : msgOf(r, L.noAnswer)); haptic('error'); return setState('listening');
        }
        var heard = String(r.body.transcript || '').trim(), ans = String(r.body.text || '').trim();
        you.textContent = heard || '—';
        if (!ans) { note(L.noAnswer); return setState('listening'); }
        S.hist.push({ role: 'user', text: heard.slice(0, 400) }, { role: 'model', text: ans.slice(0, 400) }); S.hist = S.hist.slice(-8);
        line('a', ans); speak(ans, id);
      });
    };
    fr.readAsDataURL(blob);
  }

  /* ------------------------------------------------------------------ audio out: TTS through the same AudioContext */
  function speak(text, id) {
    if (!S.tts) return setState('listening');
    var mine = S; setState('thinking');
    ACC().request('POST', '/api/ai/tts', { text: text.slice(0, 900) }, 30000).then(function (r) {
      if (S !== mine || S.pending) return;                       // a newer turn already started
      if (!r.ok || !r.body.audio) {
        if (r.status === 503 || r.status === 429) { S.tts = false; note(L.textOnly); }
        return setState('listening');
      }
      var bin = root.atob(r.body.audio), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      S.ctx.decodeAudioData(u8.buffer, function (buf) {
        if (S !== mine || S.pending || S.hearing) return;
        var src = S.ctx.createBufferSource(); src.buffer = buf; src.connect(S.anOut);
        src.onended = function () { if (S && S.play === src) { S.play = null; S.vad.setPlayback(false); if (S.state === 'speaking') setState('listening'); } };
        S.play = src; S.vad.setPlayback(true); setState('speaking'); haptic('soft'); src.start();
      }, function () { if (S === mine) { note(L.textOnly); setState('listening'); } });
    });
  }
  function stopPlay() { if (S && S.play) { var p = S.play; S.play = null; try { p.onended = null; p.stop(); } catch (e) {} S.vad.setPlayback(false); } }

  /* ------------------------------------------------------------------ controls */
  function toggleMute() {
    if (!S || S.state === 'error' || S.state === 'boot') return;
    S.muted = !S.muted;
    try { S.stream.getAudioTracks().forEach(function (t) { t.enabled = !S.muted; }); } catch (e) {}
    if (S.muted) { stopTurn(true); S.vad.reset(); S.hearing = false; setState('muted'); } else setState(S.play ? 'speaking' : S.pending ? 'thinking' : 'listening');
    haptic('light');
  }
  function toChat() { try { if (typeof root.goto === 'function') root.goto('coach'); } catch (e) {} }
  function teardown() {
    if (!S) return;
    root.clearInterval(S.tick); if (S.raf) root.cancelAnimationFrame(S.raf);
    stopTurn(true); stopPlay();
    try { S.stream && S.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    try { if (S.proc) S.proc.disconnect(); if (S.src) S.src.disconnect(); } catch (e) {}
    S.stream = null;
    try { if (S.wake) S.wake.release(); } catch (e) {} S.wake = null;
  }
  function close() {
    if (!S) return; var s = S; teardown(); haptic('medium');
    try { s.ctx && s.ctx.close(); } catch (e) {}
    if (s.ui.host.parentNode) s.ui.host.parentNode.removeChild(s.ui.host);
    D.documentElement.classList.remove('cvl-open'); S = null;
    try { if (s.focus && s.focus.focus) s.focus.focus(); } catch (e) {}
  }
  function micHelp() { var ua = root.navigator.userAgent || ''; return /iPhone|iPad|iPod/.test(ua) ? L.helpIos : ACC() && ACC().inMiniApp ? L.helpAndroid : L.helpWeb; }
  function startMic() {
    var s = S; s.ui.err.hidden = true; setState('boot');
    var md = root.navigator.mediaDevices, AC = root.AudioContext || root.webkitAudioContext;
    if (!md || !md.getUserMedia || !AC) {
      var ex = [btn('cvl-btn cvl-end', L.end, close)];
      if (ACC() && ACC().inMiniApp) ex.unshift(btn('cvl-btn', L.browser, function () { tgEvent('web_app_open_link', { url: root.location.origin + '/' }); }));
      return fail(L.unsupported, '', ex);
    }
    try { if (!s.ctx) s.ctx = new AC(); if (s.ctx.resume) s.ctx.resume(); } catch (e) { return fail(L.unsupported, '', [btn('cvl-btn cvl-end', L.end, close)]); }
    md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }).then(function (stream) {
      if (S !== s) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      s.stream = stream; s.src = s.ctx.createMediaStreamSource(stream);
      s.anIn = s.ctx.createAnalyser(); s.anIn.fftSize = 1024; s.src.connect(s.anIn);
      if (!s.anOut) { s.anOut = s.ctx.createAnalyser(); s.anOut.fftSize = 1024; s.anOut.connect(s.ctx.destination); }
      s.recMime = pickMime(); s.wav = !root.MediaRecorder;
      if (s.wav && s.ctx.createScriptProcessor) {                // WAV fallback: raw PCM with a short pre-roll ring
        s.proc = s.ctx.createScriptProcessor(4096, 1, 1); var keep = Math.ceil(0.4 * s.ctx.sampleRate / 4096);
        s.proc.onaudioprocess = function (e) { var d = new Float32Array(e.inputBuffer.getChannelData(0)); s.ring.push(d); if (s.ring.length > keep) s.ring.shift(); if (s.pcm) s.pcm.push(d); };
        var sink = s.ctx.createGain(); sink.gain.value = 0; s.src.connect(s.proc); s.proc.connect(sink); sink.connect(s.ctx.destination);
      }
      s.vad = VADm.create(); s.last = now(); s.tick = root.setInterval(tick, 20);
      setState('listening'); haptic('light');
      try { if (root.navigator.wakeLock) root.navigator.wakeLock.request('screen').then(function (w) { if (S === s) s.wake = w; else w.release(); }, function () {}); } catch (e) {}   // the screen stays on while we talk
      if (!s.raf && !reduced()) s.raf = root.requestAnimationFrame(frame);
    }, function (e) {
      if (S !== s) return;
      var n = e && e.name, ex = [btn('cvl-btn', L.retry, startMic), btn('cvl-btn cvl-end', L.end, close)];
      if (n === 'NotFoundError' || n === 'OverconstrainedError') fail(L.nomic, '', ex);
      else if (n === 'NotReadableError' || n === 'AbortError') fail(L.busy, '', ex);
      else fail(L.denied, micHelp(), ex);
    });
  }
  function open() {
    var acc = ACC();
    if (!acc || typeof acc.request !== 'function' || !(acc.phase === 'user' && acc.status === 'approved')) { toast(L.access, 3600); return false; }
    var pd = root.CaspierPremium && root.CaspierPremium.data;
    if (pd && pd.ai && pd.ai.voice === false) { toast(L.off, 2800); return false; }
    if (S) return true;
    S = fresh(); S.ui = build(); D.documentElement.classList.add('cvl-open');
    try { S.ui.end.focus(); } catch (e) {}
    startMic(); drawOrb(0);
    return true;
  }
  D.addEventListener('visibilitychange', function () { if (D.hidden && S && !S.muted && S.state !== 'error') { stopPlay(); toggleMute(); } });
  root.CaspierVoiceLive = Object.freeze({ open: open, close: close, get state() { return S ? S.state : 'closed'; } });
})(window);
