/* The single Caspier status character for the whole conversation, plus honest local response feedback. */
(function () {
  'use strict';
  if (window.CaspierChat || !window.CaspierMark) return;
  var S = { stage: null, host: null, cap: null, big: null, sleepT: 0, speakT: 0, hold: '' };
  var CRISIS_RE = /۱۴۸۰/;
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function lite() { return document.documentElement.getAttribute('data-perf') === 'lite'; }
  function stateName(state) {
    var names = { idle: 'آمادهٔ گفت‌وگو', listening: 'در حال گوش‌دادن', thinking: 'در حال فکر کردن', searching: 'در حال جست‌وجو', speaking: 'در حال پاسخ‌گویی', error: 'خطا در پاسخ‌گویی', sleep: 'آماده‌به‌کار' };
    return names[state] || names.idle;
  }
  function wake() {
    window.clearTimeout(S.sleepT);
    if (S.big && S.big.state === 'sleep') setState('idle');
    S.sleepT = window.setTimeout(function () { if (S.big && !S.hold) setState('sleep'); }, 75000);
  }
  function setCap(state) { if (S.cap) S.cap.textContent = stateName(state); }
  function setState(state) { if (!S.big) return; S.big.setState(state); setCap(state); }
  function ensureStage() {
    if (S.stage && S.stage.isConnected) return S.big;
    var thread = document.querySelector('.coach-thread'); if (!thread) return null;
    S.stage = el('div', 'kc-stage'); S.stage.id = 'kcStage'; S.stage.setAttribute('role', 'status'); S.stage.setAttribute('aria-live', 'polite');
    S.host = el('div', 'kc-char cs-host'); S.host.setAttribute('data-beat', 'orb'); S.host.setAttribute('data-stage', '1'); S.host.setAttribute('aria-hidden', 'true'); S.cap = el('span', 'kc-cap');
    S.stage.appendChild(S.host); S.stage.appendChild(S.cap); thread.insertBefore(S.stage, thread.firstChild);
    var reduced = lite() || (window.CASPIER_SETTINGS && window.CASPIER_SETTINGS.motion === 'still') || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    S.big = window.CaspierMark.create(S.host, window.CaspierMark.beat('orb', reduced ? { reduced: true } : null));
    setCap('idle'); wake(); return S.big;
  }
  function addLocalFeedback(msg) {
    if (msg.__kcFeedback) return; msg.__kcFeedback = true;
    var row = el('div', 'kc-feedback'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'بازخورد محلی دربارهٔ این پاسخ');
    var note = el('span', 'kc-feedback-note', 'این پاسخ چطور بود؟');
    [['helpful', '👍', 'این پاسخ مفید بود'], ['not-helpful', '👎', 'این پاسخ مفید نبود']].forEach(function (choice) {
      var button = el('button', 'kc-feedback-button', choice[1]); button.type = 'button'; button.setAttribute('aria-label', choice[2]); button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', function () {
        var selected = button.getAttribute('aria-pressed') === 'true';
        Array.prototype.forEach.call(row.querySelectorAll('button'), function (b) { b.setAttribute('aria-pressed', 'false'); });
        if (selected) { note.textContent = 'بازخورد فقط در همین گفتگو نگه داشته می‌شود.'; return; }
        button.setAttribute('aria-pressed', 'true'); note.textContent = 'ممنون؛ این بازخورد فقط در همین گفتگو ثبت شد.';
      });
      row.appendChild(button);
    });
    row.appendChild(note); msg.appendChild(row);
  }
  function speak(text) {
    if (!S.big) return; window.clearTimeout(S.speakT);
    var words = String(text || '').split(/\s+/).filter(Boolean).length, ms = Math.max(900, Math.min(3200, words * 70 + 500));
    setState('speaking'); S.speakT = window.setTimeout(function () { setState('idle'); }, ms);
  }
  var api = {
    ready: function () { return !!S.big; },
    typing: function () { var b = ensureStage(); if (!b) return; S.hold = ''; wake(); setState('listening'); },
    think: function () { var b = ensureStage(); if (!b) return; S.hold = ''; wake(); window.clearTimeout(S.speakT); setState('thinking'); },
    search: function () { var b = ensureStage(); if (!b) return; wake(); setState('searching'); },
    error: function () { var b = ensureStage(); if (!b) return; wake(); window.clearTimeout(S.speakT); S.hold = 'error'; setState('error'); },
    react: function (kind) { var b = ensureStage(); if (!b) return; wake(); if (kind === 'correct') setState('success'); else if (kind === 'streak') { setState('love'); window.setTimeout(function () { setState('idle'); }, 2200); } else if (kind === 'wrong') { setState('curious'); window.setTimeout(function () { if (!S.hold) setState('idle'); }, 2200); } else if (kind === 'done') setState('idle'); },
    afterAppend: function (msg) {
      if (!msg || !msg.classList) return;
      var b = ensureStage(); if (!b) return; wake();
      if (msg.classList.contains('msg-user')) { setState('listening'); return; }
      if (!msg.classList.contains('msg-ai')) return;
      addLocalFeedback(msg);
      var text = msg.textContent || '';
      if (S.hold === 'error') { S.hold = ''; return; }
      if (CRISIS_RE.test(text) && /۱۲۳/.test(text)) { S.hold = 'crisis'; S.holdUntil = Date.now() + 20000; window.clearTimeout(S.speakT); setState('listening'); return; }
      speak(text);
    },
    remount: function () { if (S.big) { try { S.big.destroy(); } catch (e) {} S.big = null; } if (S.stage) { S.stage.remove(); S.stage = null; } ensureStage(); },
    destroy: function () { window.clearInterval(S.speakT); window.clearTimeout(S.sleepT); if (S.big) { try { S.big.destroy(); } catch (e) {} S.big = null; } if (S.stage) { S.stage.remove(); S.stage = null; } }
  };
  window.CaspierChat = api;
  function boot() {
    ensureStage(); var box = document.getElementById('coachMessages');
    if (box) Array.prototype.forEach.call(box.querySelectorAll('.msg-ai'), addLocalFeedback);
    document.addEventListener('input', function (e) { if (e.target && e.target.id === 'coachTextInput') api.typing(); }, true);
    document.addEventListener('pointerdown', function () { if (S.big && S.big.state === 'sleep') wake(); }, true);
    try { var mo = new MutationObserver(function (list) { for (var i = 0; i < list.length; i++) if (list[i].attributeName === 'data-theme') { window.clearTimeout(S.themeT); S.themeT = window.setTimeout(api.remount, 120); break; } }); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
