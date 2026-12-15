/* chat-char.js — the Caspier character, alive in the chat (engine: caspier-char.js = CaspierChar 2.0, the user's own design).
   • a small stage at the top of the thread: the character reacts to the whole conversation (listening → thinking / searching → speaking → happy → idle → sleep)
   • one small avatar beside the NEWEST answer (animated, its mouth follows the words); older answers keep ONE still frame (no loop, no cost)
   • a crisis answer never gets a smile: the character just listens, calm
   Hooks (all optional, called by app-main.js): CaspierChat.think() · search() · afterAppend(el) · error() · react('correct'|'wrong'|'streak'|'done')
   DOM API only (no innerHTML → Trusted Types). Respects reduced motion (the engine does) and html[data-perf="lite"] (still frames only). */
(function () {
  'use strict';
  if (window.CaspierChat || !window.CaspierChar) return;
  var MAX_AV = 10, SLEEP_MS = 75000;
  var S = { stage: null, host: null, cap: null, big: null, live: null, liveHost: null, avs: [], sleepT: 0, speakT: 0, calmT: 0, hold: '' };
  var CRISIS_RE = /۱۴۸۰/;

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function lite() { return document.documentElement.getAttribute('data-perf') === 'lite'; }
  function wake() {
    window.clearTimeout(S.sleepT);
    if (S.big && S.big.state === 'sleep') S.big.set('idle');
    S.sleepT = window.setTimeout(function () { if (S.big && !S.hold) S.big.set('sleep'); }, SLEEP_MS);
  }
  function setCap(name) { if (S.cap) S.cap.textContent = name || ''; }

  function ensureStage() {
    if (S.stage && S.stage.isConnected) return S.big;
    var thread = document.querySelector('.coach-thread');
    if (!thread) return null;
    S.stage = el('div', 'kc-stage'); S.stage.id = 'kcStage'; S.stage.setAttribute('aria-hidden', 'true');
    S.host = el('div', 'kc-char'); S.cap = el('span', 'kc-cap');
    S.stage.appendChild(S.host); S.stage.appendChild(S.cap);
    thread.insertBefore(S.stage, thread.firstChild);
    S.big = window.CaspierChar.mount(S.host, { floor: false, zoom: 1.45, label: 'کاسپیر', static: lite() });
    S.big.on('state', function (e) {
      setCap(e.name);
      /* a crisis answer keeps the calm listening face even when an earlier timed reaction (a smile, an error face) runs out and returns to idle */
      if (S.hold === 'crisis' && Date.now() < S.holdUntil && e.state !== 'listening') window.setTimeout(function () { if (S.big && S.hold === 'crisis') S.big.set('listening'); }, 0);
    });
    setCap(window.CaspierChar.info('idle').name);
    wake();
    return S.big;
  }

  /* ---- avatars beside answers ---- */
  function stillify(av) { if (!av || !av.char) return; try { av.char.destroy(); } catch (e) {} av.host.textContent = ''; av.char = window.CaspierChar.mount(av.host, { floor: false, zoom: 1.75, poke: false, static: true, label: 'کاسپیر' }); av.live = false; }
  function decorate(msg, live) {
    if (!msg || msg.__kc || !msg.classList || !msg.classList.contains('msg-ai')) return null;
    var host = el('span', 'kc-av'); host.setAttribute('aria-hidden', 'true');
    msg.insertBefore(host, msg.firstChild); msg.__kc = true;
    var av = { host: host, msg: msg, live: !!live && !lite() };
    av.char = window.CaspierChar.mount(host, { floor: false, zoom: 1.75, poke: false, static: !av.live, label: 'کاسپیر' });
    S.avs.push(av);
    while (S.avs.length > MAX_AV) { var old = S.avs.shift(); try { old.char.destroy(); } catch (e) {} if (old.host.parentNode) old.host.remove(); }
    return av;
  }
  function settleOthers(except) { S.avs.forEach(function (a) { if (a !== except && a.live) stillify(a); }); }

  /* ---- the speaking moment: the mouth follows the words for as long as a person would take to say them (bounded) ---- */
  function speak(text, av) {
    var big = S.big; if (!big) return;
    window.clearInterval(S.speakT); window.clearTimeout(S.calmT);
    var words = String(text || '').split(/\s+/).filter(Boolean).length;
    var ms = Math.max(900, Math.min(3200, words * 70 + 500)), t0 = Date.now();
    big.set('speaking'); if (av && av.live) av.char.set('speaking');
    S.speakT = window.setInterval(function () {
      big.feed(1); if (av && av.live) av.char.feed(1);
      if (Date.now() - t0 >= ms) {
        window.clearInterval(S.speakT);
        big.event('done'); if (av && av.live) av.char.event('done');
      }
    }, 150);
  }

  var api = {
    ready: function () { return !!S.big; },
    typing: function () { var b = ensureStage(); if (!b) return; S.hold = ''; wake(); b.event('typing'); },
    think: function () { var b = ensureStage(); if (!b) return; S.hold = ''; wake(); window.clearInterval(S.speakT); b.event('waiting'); },
    search: function () { var b = ensureStage(); if (!b) return; wake(); b.set('searching'); },
    error: function () { var b = ensureStage(); if (!b) return; wake(); window.clearInterval(S.speakT); S.hold = 'error'; b.event('error'); },
    react: function (kind) {
      var b = ensureStage(); if (!b) return; wake();
      if (kind === 'correct') b.event('success');
      else if (kind === 'streak') { b.set('love'); window.setTimeout(function () { b.set('idle'); }, 2200); }
      else if (kind === 'wrong') { b.set('curious'); window.setTimeout(function () { if (!S.hold) b.set('idle'); }, 2200); }
      else if (kind === 'done') b.event('done');
    },
    /* every message that lands in the thread */
    afterAppend: function (msg) {
      if (!msg || !msg.classList) return;
      var b = ensureStage(); if (!b) return;
      wake();
      if (msg.classList.contains('msg-user')) { b.event('waiting'); return; }
      if (!msg.classList.contains('msg-ai')) return;
      var text = msg.textContent || '';
      var av = decorate(msg, true);
      if (av) settleOthers(av);
      if (S.hold === 'error') { S.hold = ''; return; }                          /* the error face stays until it fades by itself */
      if (CRISIS_RE.test(text) && /۱۲۳/.test(text)) {                           /* a crisis answer: no smile, just listening */
        S.hold = 'crisis'; S.holdUntil = Date.now() + 20000;
        window.clearInterval(S.speakT); b.set('listening'); if (av && av.live) av.char.set('listening'); return;
      }
      speak(text, av);
    },
    /* the theme changed: the engine reads it at mount, so remount what is on screen */
    remount: function () {
      if (S.big) { try { S.big.destroy(); } catch (e) {} S.big = null; }
      if (S.stage) { S.stage.remove(); S.stage = null; }
      var keep = S.avs.slice(); S.avs = [];
      keep.forEach(function (a) { try { a.char.destroy(); } catch (e) {} a.host.textContent = ''; a.msg.__kc = false; if (a.host.parentNode) a.host.remove(); });
      keep.forEach(function (a, i) { decorate(a.msg, false); });
      ensureStage();
    },
    destroy: function () { window.clearInterval(S.speakT); window.clearTimeout(S.sleepT); S.avs.forEach(function (a) { try { a.char.destroy(); } catch (e) {} }); S.avs = []; if (S.big) { try { S.big.destroy(); } catch (e) {} S.big = null; } if (S.stage) { S.stage.remove(); S.stage = null; } }
  };
  window.CaspierChat = api;

  /* ---- wiring that needs no change elsewhere ---- */
  function boot() {
    ensureStage();
    var box = document.getElementById('coachMessages');
    if (box) Array.prototype.forEach.call(box.querySelectorAll('.msg-ai'), function (m) { decorate(m, false); });
    document.addEventListener('input', function (e) { if (e.target && e.target.id === 'coachTextInput') api.typing(); }, true);
    document.addEventListener('pointerdown', function () { if (S.big && S.big.state === 'sleep') wake(); }, true);
    try {
      var mo = new MutationObserver(function (list) { for (var i = 0; i < list.length; i++) if (list[i].attributeName === 'data-theme') { window.clearTimeout(S.themeT); S.themeT = window.setTimeout(api.remount, 120); break; } });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
