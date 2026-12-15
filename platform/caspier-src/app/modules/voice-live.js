/* Caspier — live voice mode: a full-screen, hands-free conversation (online build only; needs CaspierAccount + CaspierVAD;
   the orb is CaspierOrb from voice-orb.js — a dark room, one light source: the orb is the only thing that moves).
   mic (echo-cancelled) → AnalyserNode level → CaspierVAD (vad.js, short tunable end-of-speech silence) → one recorded turn (16 kb/s
   webm/opus; WAV fallback) → FAST PATH /api/ai/voice-stream: raw audio up (no base64), streamed back as binary frames — what was heard,
   each sentence as soon as the model writes it, and raw PCM speech per sentence; the first sentence plays while the rest is still being
   made (gapless queue on the same AudioContext; output level drives the orb). CLASSIC PATH (older server / any failure of the fast one):
   /api/ai/voice with the last few turns as context → reply text → /api/ai/tts.
   REALTIME PATH (first choice when the server offers it): from the moment speech is confirmed, 16 kHz PCM streams up over a
   WebSocket (/api/ai/voice-live-ticket → /api/ai/voice-live) while the student is still talking; the end of the turn is whichever
   detector concludes first (the server's or this VAD); the answer streams back as audio while it is spoken. The turn is still
   recorded as before, so any failure before the first audio replays that same turn through the fast path (automatic fallback).
   Talking while Caspier talks stops the playback (barge-in) and starts the next turn. No third-party code, no innerHTML.
   The orb hears both voices for real: the mic AnalyserNode drives «listening», the reply's own AnalyserNode drives «speaking»,
   and the server's wait drives «thinking». The big button follows CaspierOrb.view(): talk (push-to-talk in a noisy room) →
   finish → cancel → interrupt; mute / unmute; retry after an error. */
(function (root) {
  'use strict';
  var D = root.document, VADm = root.CaspierVAD, ORB = function () { return root.CaspierOrb; };
  if (!D || !VADm) return;
  var ACC = function () { return root.CaspierAccount; };

  var L = {
    boot: 'در حال آماده‌سازی میکروفون…', listening: 'گوش می‌دهم… حرفت را بزن', hearing: 'می‌شنوم…', thinking: 'دارم فکر می‌کنم…',
    speaking: 'کاسپیر صحبت می‌کند — برای قطع کردن، حرف بزن', muted: 'میکروفون بی‌صداست', you: 'تو', me: 'کاسپیر',
    mute: 'بی‌صدا', unmute: 'باصدا', end: 'پایان', tag: 'حالت صوتی', slow: 'کمی بیشتر طول کشید…', transcript: 'متن گفت‌وگو', retry: 'تلاش دوباره', browser: 'باز کردن در مرورگر', chat: 'ادامه با چت متنی',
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
  var rtPrev = null;           // the last realtime turn's own timing (sent with the next ticket, for the server's latency log)
  var lastMs = null;           // timings of the last streamed turn (ms): client time to first audio + the server's own
  function fresh() {
    return { state: 'boot', ui: null, ctx: null, stream: null, src: null, anIn: null, anOut: null, buf: null, vad: null, tick: 0, raf: 0, last: 0,
      rec: null, chunks: [], recMime: '', recDiscard: false, pcm: null, proc: null, ring: [], wav: false, turn: 0, pending: 0, play: null,
      hist: [], muted: false, tts: true, level: 0, outLevel: 0, t0: Date.now(), clock: 0, hearing: false, manual: false, thinkAt: 0,
      heard: '', said: '', orb: null, focus: D.activeElement, fast: true, abort: null, hang: 0,
      rt: !!root.WebSocket, live: null, ring16: [], ds: {}, rtFails: 0, liveHang: 0 };
  }
  function setState(st, text) {
    if (!S) return;
    if (S.state === 'thinking' && st !== 'thinking' && S.vad) { S.vad.reset(); S.hearing = false; }   // what was heard while thinking is not a turn
    if (st !== 'listening') S.manual = false;
    if (st === 'thinking' && S.state !== 'thinking') S.thinkAt = now();
    S.state = st;
    var u = S.ui, v = viewOf(st);
    u.host.setAttribute('data-state', st); u.host.setAttribute('data-view', v.key);
    if (S.orb) S.orb.setMode(v.orb);
    swap(u.title, v.title);
    var hint = text || (st === 'thinking' ? S.heard : st === 'speaking' ? S.said : '') || v.hint || (st === 'listening' ? L.listening : '');
    swap(u.status, hint);
    u.big.setAttribute('data-ic', v.icon); u.bigL.textContent = v.btn; u.big.setAttribute('aria-label', v.btn); u.big.disabled = v.act === 'none';
    u.mute.setAttribute('aria-pressed', S.muted ? 'true' : 'false'); u.mute.setAttribute('aria-label', S.muted ? L.unmute : L.mute); u.muteL.textContent = S.muted ? L.unmute : L.mute;
  }
  function viewOf(st) {
    var O = ORB();
    if (O && O.view) return O.view(st, S.hearing || S.manual);
    return { key: st, orb: st, title: 'کاسپیر', hint: L[st] || '', icon: 'mic', btn: L.end, act: st === 'boot' ? 'none' : 'retry' };
  }
  function swap(node, text) {                                    // a soft cross-fade (opacity + transform only)
    text = text || '';
    if (node.getAttribute('data-v') === text) return;
    node.setAttribute('data-v', text);
    if (reduced()) { node.textContent = text; return; }
    node.classList.add('out'); root.clearTimeout(node._t);
    node._t = root.setTimeout(function () { node.textContent = text; node.classList.remove('out'); }, 180);
  }

  /* ------------------------------------------------------------------ view */
  var SVGI = {                                                   // the two big-button glyphs, drawn on canvas (no SVG namespace)
    mic: function (c, w) { c.beginPath(); if (c.roundRect) c.roundRect(w * .375, w * .125, w * .25, w * .46, w * .125); else c.rect(w * .375, w * .125, w * .25, w * .46); c.fill();
      c.lineWidth = w * .083; c.lineCap = 'round'; c.beginPath(); c.arc(w / 2, w * .48, w * .27, 0.15, Math.PI - 0.15); c.stroke(); c.beginPath(); c.moveTo(w / 2, w * .75); c.lineTo(w / 2, w * .875); c.stroke(); },
    stop: function (c, w) { c.beginPath(); if (c.roundRect) c.roundRect(w * .27, w * .27, w * .46, w * .46, w * .12); else c.rect(w * .27, w * .27, w * .46, w * .46); c.fill(); }
  };
  function glyph(name, cls) {
    var cv = el('canvas', cls), dpr = Math.min(2, root.devicePixelRatio || 1), w = Math.round(28 * dpr); cv.width = w; cv.height = w; cv.setAttribute('aria-hidden', 'true');
    var c = cv.getContext && cv.getContext('2d'); if (c) { c.fillStyle = c.strokeStyle = '#0a0a0c'; SVGI[name](c, w); }
    return cv;
  }
  function build() {
    var host = el('div', 'cvl'); host.setAttribute('role', 'dialog'); host.setAttribute('aria-modal', 'true'); host.setAttribute('aria-label', 'گفت‌وگوی صوتی با کاسپیر'); host.dir = 'rtl'; host.lang = 'fa';
    var top = el('header', 'cvl-top'), brand = el('div', 'cvl-brand'), mk = el('canvas', 'cvl-mark'), name = el('b', null, 'کاسپیر'), tag = el('span', 'cvl-tag', L.tag), clock = el('span', 'cvl-clock', '۰:۰۰');
    mk.width = mk.height = 52; mk.setAttribute('aria-hidden', 'true'); if (ORB() && ORB().mark) ORB().mark(mk);
    clock.dir = 'ltr'; brand.appendChild(mk); brand.appendChild(name); top.appendChild(brand); var side = el('div', 'cvl-side'); side.appendChild(clock); side.appendChild(tag); top.appendChild(side);
    var mid = el('section', 'cvl-mid'), stage = el('div', 'cvl-stage'), grain = el('i', 'cvl-grain'); grain.setAttribute('aria-hidden', 'true'); stage.appendChild(grain);
    var st = el('div', 'cvl-st'), title = el('h2', 'cvl-title cvl-fade', 'کاسپیر'), status = el('p', 'cvl-status cvl-fade');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); st.appendChild(title); st.appendChild(status);
    mid.appendChild(stage); mid.appendChild(st);
    var log = el('div', 'cvl-log'); log.setAttribute('aria-live', 'polite'); log.setAttribute('aria-label', L.transcript); log.hidden = true;
    var err = el('div', 'cvl-err'); err.hidden = true; err.setAttribute('role', 'alert');
    var ctl = el('div', 'cvl-ctl');
    function cell(b, lab) { var c = el('div', 'cvl-cell'); c.appendChild(b); c.appendChild(lab); return c; }
    var end = btn('cvl-sm cvl-end', '', function () { close(); }), endL = el('span', null, L.end); end.setAttribute('aria-label', L.end); end.appendChild(el('span', 'cvl-x'));
    var big = btn('cvl-big', '', function () { press(); }), bigL = el('span', 'cvl-bigl', 'صحبت');
    big.appendChild(glyph('mic', 'cvl-i cvl-i-mic')); big.appendChild(glyph('stop', 'cvl-i cvl-i-stop')); big.setAttribute('data-ic', 'mic');
    var mute = btn('cvl-sm cvl-mute', '', function () { toggleMute(); }), muteL = el('span', null, L.mute); mute.setAttribute('aria-pressed', 'false'); mute.appendChild(el('span', 'cvl-mic-off'));
    ctl.appendChild(cell(end, endL)); ctl.appendChild(cell(big, bigL)); ctl.appendChild(cell(mute, muteL));
    var tog = btn('cvl-txt', L.transcript, function () { log.hidden = !log.hidden; tog.setAttribute('aria-pressed', log.hidden ? 'false' : 'true'); if (!log.hidden) log.scrollTop = log.scrollHeight; });
    tog.setAttribute('aria-pressed', 'false');
    [top, mid, log, err, ctl, tog].forEach(function (n) { host.appendChild(n); });
    host.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    D.body.appendChild(host);
    grainFill(grain);
    return { host: host, stage: stage, title: title, status: status, log: log, err: err, mute: mute, muteL: muteL, end: end, big: big, bigL: bigL, clock: clock };
  }
  function grainFill(gr) {                                       // breaks up the banding soft gradients show on dark screens (made once)
    try {
      var n = D.createElement('canvas'); n.width = n.height = 128; var c = n.getContext('2d'), d = c.createImageData(128, 128);
      for (var i = 0; i < d.data.length; i += 4) { d.data[i] = d.data[i + 1] = d.data[i + 2] = 255; d.data[i + 3] = Math.random() * 14; }
      c.putImageData(d, 0, 0); gr.style.backgroundImage = 'url(' + n.toDataURL() + ')';
    } catch (e) {}
  }
  /* the big button: one action per view (CaspierOrb.view) */
  function press() {
    if (!S) return; var act = viewOf(S.state).act; haptic('light');
    if (act === 'talk') { if (S.play) stopPlay(); S.manual = true; S.vad.reset(); startTurn(); S.hearing = true; setState('listening'); rtStart(S.turn); }
    else if (act === 'finish') { S.manual = false; S.hearing = false; S.vad.reset(); if (S.rec || S.pcm) stopTurn(false); else setState('listening'); }
    else if (act === 'cancel') { S.turn++; S.pending = 0; abortStream(); stopTurn(true); setState('listening'); }
    else if (act === 'interrupt') { stopPlay(); if (S.orb) S.orb.flinch(); setState('listening'); }
    else if (act === 'unmute') toggleMute();
    else if (act === 'retry') startMic();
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

  /* ------------------------------------------------------------------ audio in: level + VAD */
  function level(an) { if (!an) return 0; if (!S.buf || S.buf.length !== an.fftSize) S.buf = new Float32Array(an.fftSize); an.getFloatTimeDomainData(S.buf); return VADm.rms(S.buf); }
  function tick() {
    if (!S) return; var t = now(), dt = Math.min(200, t - S.last || 20); S.last = t;
    var secs = Math.floor((Date.now() - S.t0) / 1000); if (secs !== S.clock) { S.clock = secs; S.ui.clock.textContent = fa(Math.floor(secs / 60)) + ':' + fa(('0' + secs % 60).slice(-2)); }
    if (S.play && S.anOut) S.outLevel = S.outLevel * 0.6 + Math.min(1, level(S.anOut) * 6) * 0.4; else S.outLevel *= 0.8;
    var lv = S.state === 'speaking' ? S.outLevel : S.state === 'listening' && (S.hearing || S.manual) ? S.level : 0;
    S.ui.big.style.setProperty('--lv', reduced() ? '0' : lv.toFixed(2));          // the button's ring breathes with the voice (transform only)
    if (S.state === 'thinking') {                                // the server's wait: comets speed up, a calm word after a while
      var w = (t - S.thinkAt) / 1000; if (S.orb) S.orb.thinking(w);
      if (w > 6 && !S.slow) { S.slow = true; swap(S.ui.status, L.slow); }
    } else S.slow = false;
    if (S.muted || S.state === 'error' || S.state === 'boot') return;
    var r = level(S.anIn), ev = S.vad.push(r, dt);
    S.level = S.level * 0.5 + S.vad.norm(r) * 0.5;
    if (!ev || S.state === 'thinking') return;                  // what is said while Caspier thinks is not a new turn
    if (S.manual) { if (ev.type === 'end') { S.manual = false; S.hearing = false; stopTurn(false); } return; }   // push-to-talk: only the button (or a real end) closes it
    if (ev.type === 'onset') startTurn();
    else if (ev.type === 'cancel') stopTurn(true);
    else if (ev.type === 'start') { if (S.play) { stopPlay(); haptic('light'); if (S.orb) S.orb.flinch(); } S.hearing = true; setState('listening'); rtStart(S.turn); }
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
      var rec = new root.MediaRecorder(S.stream, S.recMime ? { mimeType: S.recMime, audioBitsPerSecond: 16000 } : undefined), id = S.turn, chunks = [];
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = function () { if (!S || rec.discard) return; var type = rec.mimeType || S.recMime || 'audio/webm'; upload(new root.Blob(chunks, { type: type }), type, id); };
      rec.start(); S.rec = rec;
    } catch (e) { S.wav = true; S.pcm = S.ring.slice(); }
  }
  function stopTurn(discard) {
    if (!S) return; var had = !!(S.rec || S.pcm);
    if (!discard && had) setState('thinking');                   // from here until the reply, nothing heard opens a new turn
    if (S.live) { if (discard) rtClose(S.live, true); else rtEnd(S.live); }
    if (S.rec) { var r = S.rec; S.rec = null; r.discard = !!discard; try { r.stop(); } catch (e) {} }
    if (S.pcm) { var p = S.pcm; S.pcm = null; if (!discard) upload(wavBlob(p, S.ctx.sampleRate), 'audio/wav', S.turn); }
    if (S.state === 'listening' && (S.hearing || S.manual) && discard) { S.hearing = false; S.manual = false; setState('listening'); }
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
    var lv = S && S.live;
    if (lv && lv.id === id && !lv.done) { lv.blob = { blob: blob, mime: mime }; return; }   // the realtime turn answers; kept only as its fallback
    if (!S || blob.size < 600) { if (S) setState('listening'); return; }
    S.pending = id; setState('thinking'); haptic('light');
    var you = line('u', '…');
    if (S.fast && ACC() && typeof ACC().raw === 'function' && blob.arrayBuffer) fastTurn(blob, mime, id, you); else classic(blob, mime, id, you);
  }
  function denied(r) {                                            // the answers that stop the session (same for both paths)
    var code = r.body && r.body.error;
    if (r.status === 429 && code === 'rate_limited') { fail(L.limit, '', [btn('cvl-btn', L.chat, function () { close(); toChat(); }), btn('cvl-btn cvl-end', L.end, close)]); return true; }
    if (r.status === 503 || r.status === 403 || r.status === 429) { fail(msgOf(r, L.off), '', [btn('cvl-btn cvl-end', L.end, close)]); return true; }
    return false;
  }

  /* ------------------------------------------------------------------ fast path: one streamed turn */
  function abortStream() { if (S && S.abort) { try { S.abort.abort(); } catch (e) {} S.abort = null; } if (S && S.live) rtClose(S.live, true); }
  function fastTurn(blob, mime, id, you) {
    var mine = S, ac = root.AbortController ? new root.AbortController() : null, t0 = now();
    abortStream(); S.abort = ac;
    /* a stream ends only by barge-in, cancel, a new turn or close (abortStream): a false onset while Caspier speaks keeps the answer */
    var stale = function () { return S !== mine || (ac ? S.abort !== ac : S.turn !== id); };
    blob.arrayBuffer().then(function (ab) {
      if (stale()) return null;
      var meta = new root.TextEncoder().encode(JSON.stringify({ mime: mime, history: S.hist.slice(-8), tts: S.tts, prev: lastMs ? { client_first_audio: lastMs.client_first_audio, server_first_audio: lastMs.server && lastMs.server.first_audio } : undefined })), audio = new Uint8Array(ab);
      var body = new Uint8Array(4 + meta.length + audio.length); new DataView(body.buffer).setUint32(0, meta.length); body.set(meta, 4); body.set(audio, 4 + meta.length);
      return ACC().raw('/api/ai/voice-stream', body, 'application/octet-stream', ac && ac.signal).then(function (r) { return { r: r, ab: ab }; });
    }).then(function (x) {
      if (!x || stale()) return;
      var r = x.r, ct = r ? String(r.headers.get('content-type') || '') : '';
      if (r && r.ok && /octet-stream/.test(ct) && r.body && r.body.getReader) return readStream(r.body.getReader(), mine, id, you, t0, stale, ac);
      if (!r || r.status === 404 || r.status === 405 || r.status === 415 || (r.status >= 500 && r.status !== 503)) {   // an older server or a hiccup: the classic path
        S.fast = !(r && (r.status === 404 || r.status === 405 || r.status === 415)); return classic(blob, mime, id, you);   // a hiccup keeps the fast path for the next turn
      }
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (stale()) return; S.pending = 0; var res = { status: r.status, body: j || {} };
        if (denied(res)) return;
        you.textContent = '—'; note(r.status === 400 ? L.tooLong : msgOf(res, L.noAnswer)); haptic('error'); setState('listening');
      });
    }).catch(function () { if (!stale()) { S.pending = 0; setState('listening'); } });
  }
  function readStream(rd, mine, id, you, t0, stale, ac) {
    var pend = new Uint8Array(0), ans = '', heard = '', aLine = null, got = 0, dec = new root.TextDecoder();
    function frame(type, p) {
      if (type === 1) {
        var ev = null; try { ev = JSON.parse(dec.decode(p)); } catch (e) { return; }
        if (!ev) return;
        if (ev.t === 'heard') { S.pending = 0; heard = String(ev.text || '').trim(); you.textContent = heard || '—'; S.heard = heard ? '«' + heard + '»' : ''; if (S.state === 'thinking' && S.heard) swap(S.ui.status, S.heard); }
        else if (ev.t === 'say') {
          S.pending = 0; ans = (ans ? ans + ' ' : '') + String(ev.text || '');
          if (!aLine) aLine = line('a', ans); else aLine.textContent = ans;
          S.said = ans; if (S.state === 'speaking') swap(S.ui.status, ans);
        } else if (ev.t === 'error' && !ans) note(L.noAnswer);
        else if (ev.t === 'done' && ev.ms) lastMs = { client_first_audio: got ? Math.round(got - t0) : 0, server: ev.ms };
      } else if (type === 2 && p.length > 6) {
        var dv = new DataView(p.buffer, p.byteOffset, 6), rate = dv.getUint32(2);
        if (!got) got = now();
        if (S.tts && !S.hearing && !S.manual) enqueue(pcmBuffer(p.subarray(6), rate), id);
      }
    }
    function pump() {
      return rd.read().then(function (x) {
        if (stale()) { try { rd.cancel(); } catch (e) {} return; }
        if (x.done) return finish();
        var v = x.value, n = new Uint8Array(pend.length + v.length); n.set(pend, 0); n.set(v, pend.length); pend = n;
        while (pend.length >= 5) {
          var len = new DataView(pend.buffer, pend.byteOffset, 5).getUint32(1);
          if (pend.length < 5 + len) break;
          frame(pend[0], pend.subarray(5, 5 + len)); if (stale()) return;
          pend = pend.slice(5 + len);
        }
        return pump();
      });
    }
    function finish() {
      S.pending = 0; if (S.abort === ac) S.abort = null;
      if (!ans) { if (!heard) you.textContent = '—'; note(L.noAnswer); return setState('listening'); }
      S.hist.push({ role: 'user', text: heard.slice(0, 400) }, { role: 'model', text: ans.slice(0, 400) }); S.hist = S.hist.slice(-8);
      closeQueue(id);
    }
    return pump().catch(function () { if (!stale()) { S.pending = 0; if (ans) closeQueue(id); else setState('listening'); } });
  }

  /* ------------------------------------------------------------------ realtime path: stream up while speaking, audio straight back */
  var RT_FRAME = 1280;                                            // 40 ms of 16 kHz 16-bit audio per WebSocket frame
  var RT_PREROLL = 16000;                                         // ≤ 1 s of 16 kHz samples kept from before speech was confirmed
  function rtDown(f32, rate, st) {                                // Float32 @ the context rate → Int16 @ 16 kHz (box filter, fraction carried)
    var step = (rate || 48000) / 16000, out = new Int16Array(Math.ceil(f32.length / step) + 1), n = 0, acc = st.acc || 0, cnt = st.cnt || 0, need = st.need || step;
    for (var i = 0; i < f32.length; i++) {
      acc += f32[i]; cnt++;
      if (cnt >= need) { var v = Math.max(-1, Math.min(1, acc / cnt)); out[n++] = v < 0 ? v * 0x8000 : v * 0x7fff; acc = 0; need = need - cnt + step; cnt = 0; }
    }
    st.acc = acc; st.cnt = cnt; st.need = need;
    return out.subarray(0, n);
  }
  function rtCapture(i16) {                                       // every mic block: the pre-roll ring + the open realtime turn
    S.ring16.push(i16); var tot = 0, k;
    for (k = S.ring16.length - 1; k >= 0; k--) { tot += S.ring16[k].length; if (tot > RT_PREROLL) { S.ring16 = S.ring16.slice(k + 1); break; } }
    if (S.live && !S.live.ended && !S.live.done) rtPush(S.live, i16);
  }
  function rtPush(lv, i16) {
    lv.q.push(i16); lv.qn += i16.length * 2;
    if (lv.qn >= RT_FRAME) rtFlush(lv);
  }
  function rtFlush(lv) {
    if (!lv.ws || lv.ws.readyState !== 1 || !lv.qn) return;
    var buf = new Uint8Array(lv.qn), o = 0;
    lv.q.forEach(function (c) { buf.set(new Uint8Array(c.buffer, c.byteOffset, c.length * 2), o); o += c.length * 2; });
    lv.q = []; lv.qn = 0;
    try { lv.ws.send(buf); } catch (e) {}
  }
  function rtStart(id) {
    if (!S || !S.rt || S.live || S.muted || !S.proc || !root.WebSocket || !ACC() || typeof ACC().request !== 'function') return;
    var mine = S, lv = { id: id, ws: null, q: [], qn: 0, ready: false, ended: false, done: false, got: 0, t0: now(), endAt: 0, blob: null, you: null, aLine: null, heard: '', ans: '', timer: 0 };
    S.live = lv;
    S.ring16.forEach(function (c) { rtPush(lv, c); });                 // the start of the sentence, from before speech was confirmed
    lv.timer = root.setTimeout(function () { if (!lv.ready) rtFail(lv, 'slow'); }, 4500);
    ACC().request('POST', '/api/ai/voice-live-ticket', { prev: rtPrev || undefined }, 8000).then(function (r) {
      rtPrev = null;
      if (S !== mine || lv.done) return;
      if (!r.ok || !r.body.url) { if (r.ok && r.body.live === false) S.rt = false; return rtFail(lv, 'ticket'); }
      var ws; try { ws = new root.WebSocket(root.location.origin.replace(/^http/, 'ws') + r.body.url); } catch (e) { return rtFail(lv, 'ws'); }
      ws.binaryType = 'arraybuffer'; lv.ws = ws;
      ws.onopen = function () { if (lv.done) return; try { ws.send(JSON.stringify({ t: 'hello', history: S.hist.slice(-8) })); } catch (e) {} rtFlush(lv); if (lv.ended) rtSendEnd(lv); };
      ws.onmessage = function (ev) { if (S === mine && !lv.done) rtMsg(lv, ev.data); };
      ws.onerror = ws.onclose = function () { if (!lv.done) rtFail(lv, 'closed'); };
    }, function () { rtFail(lv, 'ticket'); });
  }
  function rtSendEnd(lv) { rtFlush(lv); if (lv.ws && lv.ws.readyState === 1 && !lv.endSent) { lv.endSent = true; try { lv.ws.send('{"t":"end"}'); } catch (e) {} } }
  function rtEnd(lv) {                                            // this VAD (or the button) says the student finished
    if (lv.ended || lv.done) return;
    lv.ended = true; lv.endAt = now(); rtSendEnd(lv);
    S.pending = lv.id; if (!lv.you) lv.you = line('u', lv.heard || '…');
    root.clearTimeout(lv.timer); lv.timer = root.setTimeout(function () { if (!lv.got) rtFail(lv, lv.ready ? 'timeout' : 'slow'); }, lv.ready ? 9000 : 2500);
  }
  function rtMsg(lv, data) {
    if (typeof data !== 'string') {                               // the answer's audio, raw 24 kHz 16-bit mono PCM
      var u8 = new Uint8Array(data); if (u8.length < 2) return;
      if (!lv.got) {
        lv.got = now(); S.pending = 0; root.clearTimeout(lv.timer);
        if (!lv.ended) { S.hearing = false; S.manual = false; if (S.vad) S.vad.reset(); stopTurn(false); }   // the server heard the end first
      }
      if (S.tts) enqueueStream(u8, lv.id);
      return;
    }
    var ev = null; try { ev = JSON.parse(data); } catch (e) { return; }
    if (!ev) return;
    if (ev.t === 'ready') { lv.ready = true; if (!lv.ended) root.clearTimeout(lv.timer); }
    else if (ev.t === 'heard') { lv.heard = String(ev.text || '').trim(); if (lv.you) lv.you.textContent = lv.heard || '—'; S.heard = lv.heard ? '«' + lv.heard + '»' : ''; if (S.state === 'thinking' && S.heard) swap(S.ui.status, S.heard); }
    else if (ev.t === 'say') {
      lv.ans += String(ev.text || ''); var a = lv.ans.replace(/\s+/g, ' ').trim();
      if (!lv.you) lv.you = line('u', lv.heard || '…');
      if (!lv.aLine) lv.aLine = line('a', a); else lv.aLine.textContent = a;
      S.said = a; if (S.state === 'speaking') swap(S.ui.status, a);
    }
    else if (ev.t === 'crisis') {
      /* a crisis in what was said: the server dropped the model's answer and sent the fixed, warm help message (text) */
      lv.crisis = true; lv.ans = String(ev.text || ev.voice || '');
      if (!lv.you) lv.you = line('u', lv.heard || '…');
      var ca = lv.ans.replace(/[ \t]+/g, ' ').trim(); if (!lv.aLine) lv.aLine = line('a', ca); else lv.aLine.textContent = ca;
      S.said = ca; S.rtFails = 0;
    }
    else if (ev.t === 'done') rtDone(lv, true);
    else if (ev.t === 'error') { if (lv.got || lv.crisis) rtDone(lv, false); else rtFail(lv, ev.code || 'error'); }
  }
  function rtDone(lv, ok) {
    lv.done = true; root.clearTimeout(lv.timer); if (S.live === lv) S.live = null; S.rtFails = 0;
    try { lv.ws && lv.ws.close(1000); } catch (e) {}
    var a = lv.ans.replace(/\s+/g, ' ').trim();
    rtPrev = { ok: !!ok, path: 'live', first_audio: lv.got && lv.endAt ? Math.round(lv.got - lv.endAt) : 0, ready: 0 };
    lastMs = { client_first_audio: rtPrev.first_audio, server: null, path: 'live' };
    if ((lv.heard || a) && !lv.crisis) { S.hist.push({ role: 'user', text: lv.heard.slice(0, 400) }, { role: 'model', text: a.slice(0, 400) }); S.hist = S.hist.slice(-8); }   /* the crisis exchange never becomes model context */
    if (lv.you && !lv.heard) lv.you.textContent = '—';
    S.pending = 0; closeQueue(lv.id);
  }
  function rtClose(lv, bye) {                                     // barge-in / cancel / close: this turn is over, no fallback
    if (lv.done) return; lv.done = true; root.clearTimeout(lv.timer); if (S && S.live === lv) S.live = null;
    try { if (bye && lv.ws && lv.ws.readyState === 1) lv.ws.send('{"t":"bye"}'); lv.ws && lv.ws.close(1000); } catch (e) {}
  }
  function rtFail(lv, why) {                                      // nothing played yet: the same recorded turn goes the fast path
    if (lv.done) return;
    rtClose(lv, true);
    if (lv.got) { closeQueue(lv.id); return; }
    S.rtFails++; if (S.rtFails >= 2) S.rt = false;               // twice in a row: this connection keeps the turn paths
    rtPrev = { ok: false, path: 'stream', first_audio: 0, ready: 0 };
    if (lv.you && lv.you.parentNode) lv.you.parentNode.removeChild(lv.you);
    if (lv.aLine && lv.aLine.parentNode) lv.aLine.parentNode.removeChild(lv.aLine);
    if (lv.blob) upload(lv.blob.blob, lv.blob.mime, lv.id);        // already recorded: send it now; otherwise the recorder's stop sends it
  }

  /* ------------------------------------------------------------------ classic path: JSON turn, then speech of the whole answer */
  function classic(blob, mime, id, you) {
    var mine = S, fr = new root.FileReader();
    fr.onload = function () {
      if (S !== mine || S.pending !== id) return;
      var b64 = String(fr.result || '').split(',')[1] || '';
      ACC().request('POST', '/api/ai/voice', { mime: mime, audio: b64, live: true, history: S.hist.slice(-8) }, 40000).then(function (r) {
        if (S !== mine || S.pending !== id) return; S.pending = 0;
        if (!r.ok) {
          if (denied(r)) return;
          you.textContent = '—'; note(r.status === 400 ? L.tooLong : msgOf(r, L.noAnswer)); haptic('error'); return setState('listening');
        }
        var heard = String(r.body.transcript || '').trim(), ans = String(r.body.text || '').trim();
        you.textContent = heard || '—'; S.heard = heard ? '«' + heard + '»' : ''; if (S.state === 'thinking' && S.heard) swap(S.ui.status, S.heard);
        if (!ans) { note(L.noAnswer); return setState('listening'); }
        S.hist.push({ role: 'user', text: heard.slice(0, 400) }, { role: 'model', text: ans.slice(0, 400) }); S.hist = S.hist.slice(-8);
        S.said = ans; line('a', ans); speak(ans, id);
      });
    };
    fr.readAsDataURL(blob);
  }

  /* ------------------------------------------------------------------ audio out: TTS through the same AudioContext */
  function speak(text, id) {
    if (!S.tts) return setState('listening');
    var mine = S; setState('thinking');
    ACC().request('POST', '/api/ai/tts', { text: text.slice(0, 900) }, 30000).then(function (r) {
      if (S !== mine || S.pending || id !== S.turn) return;      // a newer turn already started, or the student cancelled
      if (!r.ok || !r.body.audio) {
        if (r.status === 503 || r.status === 429) { S.tts = false; note(L.textOnly); }
        return setState('listening');
      }
      var bin = root.atob(r.body.audio), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      S.ctx.decodeAudioData(u8.buffer, function (buf) {
        if (S !== mine || S.pending || S.hearing || S.manual || id !== S.turn) return;
        enqueue(fadeEdges(buf), id); closeQueue(id);
      }, function () { if (S === mine) { note(L.textOnly); setState('listening'); } });
    });
  }
  /* playback queue: sentences play back to back (gapless, scheduled on the AudioContext clock); barge-in stops all of them */
  function pcmBuffer(u8, rate) {                                 // 16-bit mono little-endian PCM → AudioBuffer (no decodeAudioData round trip)
    var n = u8.length >> 1, b = S.ctx.createBuffer(1, Math.max(1, n), rate || 24000), d = b.getChannelData(0), dv = new DataView(u8.buffer, u8.byteOffset, n * 2);
    for (var i = 0; i < n; i++) d[i] = dv.getInt16(i * 2, true) / 32768;   // an odd trailing byte is never read as a sample
    return fadeEdges(b);
  }
  /* every clip starts and ends on exact zero (8 ms in, 20 ms out): no click between sentences or at the end of the reply */
  function fadeEdges(b) {
    var sr = b.sampleRate || 24000, fi = Math.min(Math.round(sr * 0.008), b.length >> 2), fo = Math.min(Math.round(sr * 0.02), b.length >> 2), c, d, k;
    for (c = 0; c < b.numberOfChannels; c++) {
      d = b.getChannelData(c);
      for (k = 0; k < fi; k++) d[k] *= 0.5 - 0.5 * Math.cos(Math.PI * k / fi);
      for (k = 0; k < fo; k++) d[d.length - 1 - k] *= 0.5 - 0.5 * Math.cos(Math.PI * k / fo);
    }
    return b;
  }
  function enqueue(buf, id, lead) {
    if (!S.play || S.play.id !== id) {
      stopPlay(true); S.play = { id: id, srcs: [], end: 0, open: true, g: null };
      try { S.play.g = S.ctx.createGain(); S.play.g.connect(S.anOut); } catch (e) { S.play.g = null; }   // one gain per turn: barge-in fades it out
    }
    var q = S.play, src = S.ctx.createBufferSource(); src.buffer = buf; src.connect(q.g || S.anOut);
    var at = Math.max(S.ctx.currentTime + (lead || 0.02), q.end); q.end = at + buf.duration; q.srcs.push(src);
    src.onended = function () { var k = q.srcs.indexOf(src); if (k >= 0) q.srcs.splice(k, 1); if (!q.srcs.length && !q.open) endPlay(q); };
    src.start(at);
    if (S.state !== 'speaking') { S.vad.setPlayback(true); setState('speaking'); haptic('soft'); }
  }
  /* realtime audio arrives in small pieces: they are played back to back with NO per-piece fades (that would flutter); the turn
     fades in once at its first sample and out once at its last (closeQueue), and starts 60 ms late so a late piece never leaves a gap */
  function enqueueStream(u8, id) {
    var n = u8.length >> 1; if (!n) return;
    var b = S.ctx.createBuffer(1, n, 24000), d = b.getChannelData(0), dv = new DataView(u8.buffer, u8.byteOffset, n * 2);
    for (var i = 0; i < n; i++) d[i] = dv.getInt16(i * 2, true) / 32768;
    var first = !S.play || S.play.id !== id;
    if (first) { var fi = Math.min(Math.round(24000 * 0.008), n >> 1); for (var k = 0; k < fi; k++) d[k] *= 0.5 - 0.5 * Math.cos(Math.PI * k / fi); }
    enqueue(b, id, first ? 0.06 : 0);
  }
  function closeQueue(id) {                                      // nothing more comes for this turn
    var q = S && S.play;
    if (q && q.id === id && q.g && q.end > S.ctx.currentTime + 0.03) {   // one soft fade-out at the very end (streamed audio has no per-piece fades)
      try { q.g.gain.setValueAtTime(1, q.end - 0.025); q.g.gain.linearRampToValueAtTime(0, q.end); } catch (e) {}
    }
    if (q && q.id === id) { q.open = false; if (!q.srcs.length) endPlay(q); }
    else if (S && (S.state === 'thinking' || S.state === 'speaking')) setState('listening');
  }
  function endPlay(q) { if (!S || S.play !== q) return; S.play = null; S.vad.setPlayback(false); if (S.state === 'speaking' || S.state === 'thinking') setState('listening'); }
  function stopPlay(keepStream) {
    if (!S) return;
    if (S.play) {
      var q = S.play, t = S.ctx.currentTime; S.play = null;
      if (q.g) { try { q.g.gain.cancelScheduledValues(t); q.g.gain.setValueAtTime(q.g.gain.value, t); q.g.gain.linearRampToValueAtTime(0, t + 0.025); } catch (e) {} }
      q.srcs.forEach(function (x) { try { x.onended = null; x.stop(q.g ? t + 0.03 : 0); } catch (e) {} }); q.srcs = []; S.vad.setPlayback(false);   // a cut mid-sample pops: ramp to zero first
    }
    if (!keepStream) abortStream();
  }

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
    root.clearInterval(S.tick);
    stopTurn(true); stopPlay();
    try { S.stream && S.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    try { if (S.proc) S.proc.disconnect(); if (S.src) S.src.disconnect(); } catch (e) {}
    S.stream = null;
    try { if (S.wake) S.wake.release(); } catch (e) {} S.wake = null;
  }
  function close() {
    if (!S) return; var s = S; teardown(); haptic('medium');
    try { if (s.orb) s.orb.destroy(); } catch (e) {} s.orb = null;
    try { s.ctx && s.ctx.close(); } catch (e) {}
    if (s.ui.host.parentNode) s.ui.host.parentNode.removeChild(s.ui.host);
    D.documentElement.classList.remove('cvl-open'); S = null;
    try { if (s.focus && s.focus.focus) s.focus.focus(); } catch (e) {}
  }
  /* end-of-speech silence: the server's VOICE_VAD_HANGOVER_MS (via /api/ai/voice-warm), else 700 ms (was a fixed 1000) */
  function vadTune(s) {
    var h = Math.max(400, Math.min(1400, (s.rt && s.liveHang) || s.hang || 700));
    return { hangoverMs: h, maxHangoverMs: Math.min(1400, h + 400) };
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
      if ((s.wav || s.rt) && s.ctx.createScriptProcessor) {     // raw PCM: the WAV fallback's pre-roll ring + the realtime stream (16 kHz)
        s.proc = s.ctx.createScriptProcessor(s.rt ? 2048 : 4096, 1, 1); var keep = Math.ceil(0.4 * s.ctx.sampleRate / (s.rt ? 2048 : 4096));
        s.proc.onaudioprocess = function (e) {
          if (S !== s) return;
          var d = new Float32Array(e.inputBuffer.getChannelData(0));
          if (s.wav) { s.ring.push(d); if (s.ring.length > keep) s.ring.shift(); if (s.pcm) s.pcm.push(d); }
          if (s.rt && !s.muted) rtCapture(rtDown(d, s.ctx.sampleRate, s.ds));
        };
        var sink = s.ctx.createGain(); sink.gain.value = 0; s.src.connect(s.proc); s.proc.connect(sink); sink.connect(s.ctx.destination);
      }
      s.vad = VADm.create(vadTune(s)); s.last = now(); s.tick = root.setInterval(tick, 20);
      if (s.orb) { try { s.orb.attachAnalyser(s.anIn, 'user'); s.orb.attachAnalyser(s.anOut, 'ai'); } catch (e) {} }
      setState('listening'); haptic('light');
      try { if (root.navigator.wakeLock) root.navigator.wakeLock.request('screen').then(function (w) { if (S === s) s.wake = w; else w.release(); }, function () {}); } catch (e) {}   // the screen stays on while we talk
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
    var mine = S;                                                // warm the server, its gates and the egress while the mic opens
    try {
      acc.request('POST', '/api/ai/voice-warm', {}, 8000).then(function (r) {
        if (S !== mine || !r || !r.ok) return;
        if (r.body.live && r.body.live.on === false) S.rt = false;
        if (r.body.live && r.body.live.hangoverMs) S.liveHang = +r.body.live.hangoverMs;
        if (r.body.vad && r.body.vad.hangoverMs) S.hang = +r.body.vad.hangoverMs;
        if (S.vad) S.vad = VADm.create(vadTune(S));
      });
    } catch (e) {}
    try { if (ORB()) S.orb = ORB().mount(S.ui.stage, { mode: 'off', layers: 4, aria: true }); } catch (e) { S.orb = null; }
    try { S.ui.big.focus(); } catch (e) {}
    startMic();
    return true;
  }
  D.addEventListener('visibilitychange', function () { if (D.hidden && S && !S.muted && S.state !== 'error') { stopPlay(); toggleMute(); } });
  root.CaspierVoiceLive = Object.freeze({ open: open, close: close, get state() { return S ? S.state : 'closed'; }, get timing() { return lastMs; } });
})(window);
