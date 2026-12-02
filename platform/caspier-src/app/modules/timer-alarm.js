/* v12.4 timer alarm: chime + vibration + system notification + title flash.
   Audio is unlocked by the first user gesture (browser autoplay rule); stops on any interaction. */
(function (root) {
  'use strict';
  var D = root.document, ctx = null, unlocked = false, loop = 0, stopT = 0, titleT = 0, oldTitle = '', note = null, vib = 0;
  function AC() { return root.AudioContext || root.webkitAudioContext; }
  function unlock() {
    if (unlocked) return;
    try { var C = AC(); if (!C) return; ctx = ctx || new C(); if (ctx.state === 'suspended') ctx.resume(); unlocked = true; } catch (e) {}
  }
  ['pointerdown', 'keydown', 'touchend'].forEach(function (ev) { D.addEventListener(ev, unlock, { capture: true, passive: true }); });
  function chime() {
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') ctx.resume();
      var t0 = ctx.currentTime + 0.02;
      [880, 1108.7, 1318.5, 1760].forEach(function (f, i) {
        var o = ctx.createOscillator(), g = ctx.createGain(), t = t0 + i * 0.16;
        o.type = 'sine'; o.frequency.setValueAtTime(f, t);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.32, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
        o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.5);
      });
    } catch (e) {}
  }
  function soundOn() { try { return !(root.Settings && root.Settings.get('timerAlarm') === false); } catch (e) { return true; } }
  function stop() {
    clearInterval(loop); clearTimeout(stopT); clearInterval(titleT); clearInterval(vib); loop = stopT = titleT = vib = 0;
    if (oldTitle) { D.title = oldTitle; oldTitle = ''; }
    try { if (note) note.close(); } catch (e) {} note = null;
  }
  function ring(label, sub, missed) {
    stop();
    var text = (label || 'تایمر') + ' تمام شد';
    try { if (root.showToast) root.showToast('⏰ ' + text, 4200); } catch (e) {}
    if (missed) return;                                   /* finished while the app was closed: message only */
    if (soundOn()) { chime(); loop = setInterval(chime, 1900); }
    try { if (navigator.vibrate) { navigator.vibrate([300, 150, 300, 150, 500]); vib = setInterval(function () { navigator.vibrate([300, 150, 300]); }, 3000); } } catch (e) {}
    oldTitle = D.title; var on = false;
    titleT = setInterval(function () { on = !on; D.title = on ? '⏰ ' + text : oldTitle; }, 900);
    try {
      if (root.Notification && Notification.permission === 'granted' && D.hidden)
        note = new Notification(text, { body: sub || 'وقت یک استراحت کوتاهه.', tag: 'caspier-timer', requireInteraction: true });
      if (note) note.onclick = function () { try { root.focus(); } catch (e) {} stop(); };
    } catch (e) {}
    stopT = setTimeout(stop, 30000);                      /* never ring forever */
  }
  function prime() {
    unlock();
    try { if (root.Notification && Notification.permission === 'default') Notification.requestPermission().catch(function () {}); } catch (e) {}
  }
  D.addEventListener('pointerdown', function (e) { if (loop && e.target.closest && e.target.closest('.island')) stop(); }, true);
  D.addEventListener('keydown', function (e) { if (loop && (e.key === 'Escape' || e.key === 'Enter')) stop(); }, true);
  D.addEventListener('visibilitychange', function () { if (!D.hidden && titleT && oldTitle) { D.title = oldTitle; } });
  root.CaspierAlarm = Object.freeze({ ring: ring, stop: stop, prime: prime, test: function () { unlock(); ring('تایمر آزمایشی', 'کار می‌کند!'); } });
})(window);
