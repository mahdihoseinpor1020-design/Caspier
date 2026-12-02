/* motion13.js — the "alive" layer of the v13 redesign. Pure presentation: it never changes what the app says or does.
   1. Two-tone greeting  : «سلام» dim + the name bright (wraps the existing #homeGreeting text, loop-guarded).
   2. Word blur-in       : replies (coach bubble, ask-popup card) are revealed word-by-word with a Siri-style
                           blur → sharp, then the DOM is restored byte-for-byte (spans unwrapped, normalize()).
   3. Typing presence    : focus → the mark "listens", typing → it leans in (type) and every keystroke nudges it.
   4. data-presence      : mirrors the mark's state on <html> so CSS can react (Thinking dots, bottom glow bar).
   Safety: DOM API only (no innerHTML → Trusted Types / CSP safe), every feature is gated by
   html[data-perf=lite], body.motion-still and hidden tabs, and every observer is loop-guarded. */
(function () {
  'use strict';
  var D = document, html = D.documentElement;

  function $(id) { return D.getElementById(id); }
  function el(tag, cls, text) { var e = D.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function motionOK() {
    if (D.hidden) return false;
    if (html.getAttribute('data-perf') === 'lite') return false;
    return !(D.body && D.body.classList.contains('motion-still'));
  }
  function mark() { return window.CaspierMark || null; }

  /* ------------------------------------------------ 4. presence mirror + wrapper */
  (function wrapPresence() {
    var K = mark();
    if (!K || K.__k13) return;
    try {
      var orig = K.setState;
      K.setState = function (name) {
        try { html.setAttribute('data-presence', String(name)); } catch (e) {}
        return orig.apply(this, arguments);
      };
      K.__k13 = 1;
    } catch (e) {}
  })();
  function presence() { return html.getAttribute('data-presence') || 'idle'; }

  /* ------------------------------------------------ 1. two-tone greeting */
  function toneGreeting() {
    var g = $('homeGreeting');
    if (!g) return;
    var txt = g.textContent || '';
    if (g.__k13txt === txt && g.firstElementChild) return;      /* already split, text unchanged */
    var m = /^(\S+)\s+([\s\S]+)$/.exec(txt.trim());
    if (!m) { g.__k13txt = txt; return; }
    g.__k13txt = txt;
    g.textContent = '';
    g.appendChild(el('span', 'k-g-dim', m[1] + ' '));
    g.appendChild(el('span', 'k-g-name', m[2]));
  }
  (function watchGreeting() {
    var g = $('homeGreeting');
    if (!g || typeof MutationObserver !== 'function') return;
    toneGreeting();
    new MutationObserver(function () { toneGreeting(); }).observe(g, { childList: true, characterData: true, subtree: true });
  })();

  /* ------------------------------------------------ 2. word-by-word blur-in */
  var SKIP = 'button,svg,pre,code,input,textarea,script,style,.msg-actions,.msg-trace,[data-k-skip]';
  function textNodes(root) {
    var out = [], w = D.createTreeWalker(root, NodeFilter.SHOW_TEXT, null), n;
    while ((n = w.nextNode())) {
      if (!/\S/.test(n.nodeValue)) continue;
      var p = n.parentNode;
      if (p && p.closest && p.closest(SKIP)) continue;
      out.push(n);
    }
    return out;
  }
  /* pure helper (unit-tested): split text into word groups, whitespace kept verbatim */
  function planWords(text, group) {
    var parts = String(text).split(/(\s+)/), out = [], cur = null, curN = 0;
    function flush() { if (cur !== null) { out.push({ w: cur }); cur = null; curN = 0; } }
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i];
      if (!t) continue;
      if (/^\s+$/.test(t)) {
        if (cur !== null && curN < group) cur += t; else out.push({ s: t });
        continue;
      }
      if (cur === null) { cur = t; curN = 1; } else { cur += t; curN++; }
      if (curN >= group) flush();
    }
    flush();
    return out;
  }

  /* our own DOM edits must never re-trigger our observers (that would restart the reveal forever) */
  var OBS = [];
  function watch(node, opts, fn) {
    if (!node || typeof MutationObserver !== 'function') return null;
    var o = new MutationObserver(fn); o.observe(node, opts); OBS.push(o); return o;
  }
  function discardOwn() { for (var i = 0; i < OBS.length; i++) { try { OBS[i].takeRecords(); } catch (e) {} } }

  function reveal(host) {
    if (!host || !motionOK()) return 0;
    if (host.__k13cancel) host.__k13cancel();                      /* a newer answer replaces an unfinished reveal */
    var nodes = textNodes(host);
    if (!nodes.length) return 0;
    var words = 0;
    nodes.forEach(function (n) { words += (n.nodeValue.match(/\S+/g) || []).length; });
    if (words < 2) return 0;
    var group = words > 150 ? 3 : words > 75 ? 2 : 1;
    var units = Math.ceil(words / group);
    var step = Math.max(16, Math.min(36, Math.round(1500 / units)));
    var spans = [], idx = 0;
    nodes.forEach(function (n) {
      var frag = D.createDocumentFragment();
      planWords(n.nodeValue, group).forEach(function (p) {
        if (p.s != null) { frag.appendChild(D.createTextNode(p.s)); return; }
        var s = el('span', 'k-w', p.w);
        s.style.setProperty('--i', String(idx++));
        spans.push(s); frag.appendChild(s);
      });
      if (n.parentNode) n.parentNode.replaceChild(frag, n);
    });
    host.style.setProperty('--k-step', step + 'ms');
    var total = idx * step + 480;
    var afters = host.querySelectorAll('.msg-actions,.brain-act,.brain-tasks,.msg-trace');
    for (var a = 0; a < afters.length; a++) {
      afters[a].classList.add('k-after');
      afters[a].style.setProperty('--k-after', Math.round(total * .72) + 'ms');
    }
    host.setAttribute('aria-busy', 'true');
    discardOwn();
    /* the mark "speaks" along: a soft nudge every few words */
    var K = mark(), tick = null, t0 = Date.now(), done = null;
    if (K && K.nudge) tick = setInterval(function () { if (Date.now() - t0 > total || D.hidden) { clearInterval(tick); tick = null; return; } try { K.nudge(.45); } catch (e) {} }, Math.max(90, step * 4));
    function finish() {
      if (tick) { clearInterval(tick); tick = null; }
      clearTimeout(done);
      /* restore the DOM exactly as the app wrote it */
      spans.forEach(function (s) { if (s.parentNode) s.parentNode.replaceChild(D.createTextNode(s.textContent), s); });
      for (var b = 0; b < afters.length; b++) { afters[b].classList.remove('k-after'); afters[b].style.removeProperty('--k-after'); }
      try { host.normalize(); } catch (e) {}
      host.style.removeProperty('--k-step');
      host.removeAttribute('aria-busy');
      host.__k13cancel = null;
      discardOwn();
    }
    host.__k13cancel = finish;
    done = setTimeout(finish, total + 140);
    return idx;
  }

  /* coach: only LIVE replies (a visible chat, the previous bubble is the learner's) — never restored history */
  (function watchCoach() {
    var box = $('coachMessages');
    if (!box) return;
    watch(box, { childList: true }, function (list) {
      list.forEach(function (r) {
        for (var i = 0; i < r.addedNodes.length; i++) {
          var n = r.addedNodes[i];
          if (n.nodeType !== 1 || !n.classList.contains('msg-ai')) continue;
          if (!n.offsetParent) continue;                                   /* chat hidden → history restore */
          var prev = n.previousElementSibling;
          if (prev && (prev.classList.contains('msg-user') || prev.classList.contains('coach-thinking'))) reveal(n);
        }
      });
    });
  })();

  /* ask popup: the answer card is re-written for every question */
  (function watchAsk() {
    var card = $('apCard');
    if (!card) return;
    watch(card, { childList: true }, function () {
      if (!card.firstElementChild && !card.textContent) return;
      reveal(card);
    });
  })();

  /* ------------------------------------------------ 3. typing presence */
  function bindTyping(input) {
    if (!input || input.__k13) return;
    input.__k13 = true;
    var idleT = 0, last = 0;
    function set(st) { var K = mark(); if (K) { try { K.setState(st); } catch (e) {} } }
    input.addEventListener('focus', function () { if (presence() === 'idle') set('listen'); });
    input.addEventListener('blur', function () {
      clearTimeout(idleT);
      var p = presence();
      if (p === 'listen' || p === 'type') set('idle');                      /* never override think / speak */
    });
    input.addEventListener('input', function () {
      if (!motionOK()) return;
      var p = presence();
      if (p === 'idle' || p === 'listen') set('type');
      var now = Date.now(), K = mark();
      if (K && K.nudge && now - last > 70) { last = now; K.nudge(.6); }
      clearTimeout(idleT);
      idleT = setTimeout(function () { if (presence() === 'type') set(D.activeElement === input ? 'listen' : 'idle'); }, 1600);
    });
  }
  bindTyping($('homeComposerInput'));
  bindTyping($('apInput'));

  /* test hook (pure helpers only) — hangs off the existing CaspierMark global so no new window global is introduced */
  try { if (mark()) mark().motion13 = { planWords: planWords, reveal: reveal, toneGreeting: toneGreeting }; } catch (e) {}
})();
