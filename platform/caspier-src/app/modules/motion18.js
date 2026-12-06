/* ============================================================================
   کاسپیر — v18 motion: (1) text box → bubble send animation in every chat, (2) back to top / jump to latest

   1. Send (main chat with کاسپیر, tutor, counselor): when the student sends, the text lifts from the input and flies into
      the place of the new outgoing bubble (FLIP: the bubble is laid out first, then drawn from the input's rect and
      eased to its own with transform + opacity only, ~320 ms). The input fades back in, the send button gives a small
      press/turn, the list scrolls smoothly. Typing indicator and replies enter with the chat's own msgIn (CSS).
      Captured in the capture phase (before the app clears the input); the bubble is found by its text when it appears.
   2. Scroll button: one button for the scroll container the student is actually using (page, inner list, sheet, layer).
      Shown after ~1.5 screens down while scrolling up or after a pause; hidden near the top and while scrolling down fast
      (hysteresis). Tap → smooth scroll to the top of THAT container; in chats it means «jump to the latest message».
      Placed at the container's bottom-end corner (RTL: left), above the dock / composer, safe-area aware, stacked just
      above its layer and always below the guide (z 9500).
   prefers-reduced-motion / the app's still mode: no flight, instant scrolling. Classic script, ES5, no innerHTML, no globals.
   ========================================================================== */
(function (root) {
  'use strict';
  var doc = root.document; if (!doc || !doc.addEventListener) return;
  function still() {
    try { if (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) return true; } catch (e) {}
    return !!(doc.body && doc.body.classList.contains('motion-still'));
  }
  var EASE = 'cubic-bezier(.16,1,.3,1)';

  /* ------------------------------------------------------------------ 1. text box → bubble */
  var CHATS = [
    { input: '#coachTextInput', send: '[data-view="coach"] .composer-send', list: '#coachMessages', bubble: '.msg-user' },
    { input: '#ttInput', send: '.tt-send', list: '#ttLog', bubble: '.tt-msg.tt-u' }
  ];
  var pend = null;
  function cfgFor(node, key) {
    for (var i = 0; i < CHATS.length; i++) { try { if (node.closest && node.closest(CHATS[i][key])) return CHATS[i]; } catch (e) {} }
    return null;
  }
  function capture(cfg, btn) {
    var input = doc.querySelector(cfg.input); if (!input) return;
    var text = String(input.value || '').trim(); if (!text) return;
    var r = input.getBoundingClientRect(); if (r.width < 8) return;
    pend = { cfg: cfg, text: text, key: text.replace(/\s+/g, ' ').slice(0, 40), rect: r, at: Date.now(), input: input };
    if (!still() && btn && btn.animate) { try { btn.animate([{ transform: 'scale(.84) rotate(-16deg)' }, { transform: 'none' }], { duration: 320, easing: EASE }); } catch (e) {} }
    var tries = 0;
    (function look() {
      if (!pend) return;
      var b = findBubble(pend); if (b) { fly(pend, b); pend = null; return; }
      if (++tries < 45 && Date.now() - pend.at < 1500) root.requestAnimationFrame(look); else pend = null;
    })();
  }
  function findBubble(p) {
    var list = doc.querySelector(p.cfg.list); if (!list) return null;
    var all = list.querySelectorAll(p.cfg.bubble);
    for (var i = all.length - 1; i >= 0 && i >= all.length - 3; i--) {
      var b = all[i]; if (b.getAttribute('data-fx') === '1') continue;
      if (String(b.textContent || '').replace(/\s+/g, ' ').indexOf(p.key) >= 0) return b;
    }
    return null;
  }
  function fly(p, bubble) {
    bubble.setAttribute('data-fx', '1');
    var list = doc.querySelector(p.cfg.list);
    if (list) { try { list.scrollTo({ top: list.scrollHeight, behavior: still() ? 'auto' : 'smooth' }); } catch (e) { list.scrollTop = list.scrollHeight; } }
    if (still() || !bubble.animate) return;
    var input = p.input;
    if (input && input.animate) { try { input.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' }); } catch (e) {} }
    root.requestAnimationFrame(function () {
      var b = bubble.getBoundingClientRect(), a = p.rect;
      if (b.width < 4 || b.height < 4 || b.bottom < 0 || b.top > root.innerHeight) return;   // off screen: nothing to fly to
      var ghost = bubble.cloneNode(true);
      ghost.removeAttribute('id'); ghost.setAttribute('aria-hidden', 'true'); ghost.classList.add('fx-ghost');
      ghost.style.left = b.left + 'px'; ghost.style.top = b.top + 'px'; ghost.style.width = b.width + 'px'; ghost.style.height = b.height + 'px';
      ghost.style.animation = 'none';
      var rtl = (root.getComputedStyle(bubble).direction || doc.documentElement.dir) === 'rtl';
      // start: the text sits where it was typed — its start edge on the input's start edge, vertically centred on the input
      var s = Math.max(0.6, Math.min(1, a.height / b.height));
      var dx = rtl ? (a.right - 12) - b.right : (a.left + 12) - b.left;
      var dy = (a.top + a.height / 2) - (b.top + b.height / 2);
      ghost.style.transformOrigin = rtl ? '100% 50%' : '0% 50%';
      bubble.classList.add('fx-hide');
      doc.body.appendChild(ghost);
      var done = function () { bubble.classList.remove('fx-hide'); if (ghost.parentNode) ghost.parentNode.removeChild(ghost); };
      try {
        var an = ghost.animate([
          { transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + s + ')', opacity: 0.55 },
          { transform: 'translate3d(0,0,0) scale(1)', opacity: 1 }
        ], { duration: 320, easing: EASE });
        an.onfinish = done; an.oncancel = done;
        setTimeout(done, 700);               // never leave the real bubble hidden
      } catch (e) { done(); }
    });
  }
  doc.addEventListener('click', function (e) {
    var t = e.target; if (!t || !t.closest) return;
    var cfg = cfgFor(t, 'send'); if (!cfg) return;
    capture(cfg, t.closest(cfg.send));
  }, true);
  doc.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    var t = e.target; if (!t || !t.matches) return;
    for (var i = 0; i < CHATS.length; i++) if (t.matches(CHATS[i].input)) { capture(CHATS[i], doc.querySelector(CHATS[i].send)); return; }
  }, true);

  /* ------------------------------------------------------------------ 2. back to top / jump to latest */
  var CHAT_LISTS = '#coachMessages, #ttLog, .tt-log';
  var btn = null, cur = null, hideT = 0, pauseT = 0;
  var S = typeof root.WeakMap === 'function' ? new root.WeakMap() : null;
  function svg(down) {
    var ns = 'http://www.w3.org/2000/svg', s = doc.createElementNS(ns, 'svg'), p = doc.createElementNS(ns, 'path');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    p.setAttribute('d', down ? 'M12 5v14M6 13l6 6 6-6' : 'M12 19V5M6 11l6-6 6 6'); s.appendChild(p); return s;
  }
  function button() {
    if (btn) return btn;
    btn = doc.createElement('button'); btn.type = 'button'; btn.className = 'fx-top';
    btn.addEventListener('click', function () {
      if (!cur) return;
      var chat = isChat(cur), top = chat ? cur.scrollHeight : 0;
      try { cur.scrollTo({ top: top, behavior: still() ? 'auto' : 'smooth' }); } catch (e) { cur.scrollTop = top; }
      hide();
    });
    doc.body.appendChild(btn); return btn;
  }
  function isChat(el) { try { return el !== doc.scrollingElement && el.matches && el.matches(CHAT_LISTS); } catch (e) { return false; } }
  function isPage(el) { return el === doc.scrollingElement || el === doc.documentElement || el === doc.body; }
  function shownAndOnTop(el) {
    if (isPage(el)) return !doc.querySelector('.modal-overlay.open, .sp-onb, .exh.open, .ctour');
    if (!el.isConnected || !el.getClientRects().length) return false;
    var r = el.getBoundingClientRect(); if (r.height < 120) return false;
    var x = Math.min(Math.max(r.left + r.width / 2, 1), root.innerWidth - 1), y = Math.min(Math.max(r.top + r.height / 2, 1), root.innerHeight - 1);
    var hit = doc.elementFromPoint(x, y); return !!(hit && (hit === el || el.contains(hit) || (btn && hit === btn)));
  }
  function layerZ(el) {
    var z = 0;
    for (var n = el; n && n !== doc.body && n.nodeType === 1; n = n.parentElement) { var v = parseInt(root.getComputedStyle(n).zIndex, 10); if (v > z) z = v; }
    return Math.min(9400, Math.max(80, z + 1));     // above its layer, below the guide
  }
  function place(el) {
    var b = button(), vh = root.innerHeight, vw = root.innerWidth;
    var rtl = (doc.documentElement.dir || root.getComputedStyle(doc.documentElement).direction) === 'rtl';
    var navH = parseFloat(root.getComputedStyle(doc.documentElement).getPropertyValue('--nav-h')) || 0;
    var r = isPage(el) ? { left: 0, right: vw, bottom: vh } : el.getBoundingClientRect();
    var gapB = Math.max(vh - r.bottom, 0);
    var underNav = r.bottom > vh - navH - 4;
    b.style.bottom = 'calc(' + Math.round((underNav ? Math.max(gapB, navH) : gapB) + 14) + 'px + ' + (r.bottom > vh - 24 ? 'env(safe-area-inset-bottom, 0px)' : '0px') + ')';
    if (rtl) { b.style.left = Math.round(Math.max(r.left, 0) + 14) + 'px'; b.style.right = 'auto'; }
    else { b.style.right = Math.round(Math.max(vw - r.right, 0) + 14) + 'px'; b.style.left = 'auto'; }
    b.style.zIndex = String(isPage(el) ? 80 : layerZ(el));
  }
  function show(el) {
    var b = button(), chat = isChat(el);
    if (cur !== el || b.getAttribute('data-chat') !== String(chat)) {
      while (b.firstChild) b.removeChild(b.firstChild);
      b.appendChild(svg(chat)); b.setAttribute('data-chat', String(chat));
      b.setAttribute('aria-label', chat ? 'رفتن به آخرین پیام' : 'برگشت به بالا');
    }
    cur = el; place(el); b.classList.add('on');
  }
  function hide() { if (btn) btn.classList.remove('on'); }
  function metrics(el) {
    if (isPage(el)) { var se = doc.scrollingElement || doc.documentElement; return { top: se.scrollTop, h: root.innerHeight, max: se.scrollHeight - root.innerHeight }; }
    return { top: el.scrollTop, h: el.clientHeight, max: el.scrollHeight - el.clientHeight };
  }
  function update(el, paused) {
    var m = metrics(el); if (m.max < m.h * 1.5) { if (cur === el) hide(); return; }
    var now = Date.now(), s = (S && S.get(el)) || { top: m.top, t: now, on: false };
    var dy = m.top - s.top, dt = Math.max(1, now - s.t), v = dy / dt;   // px per ms; + = going down
    var chat = isChat(el);
    var depth = chat ? m.max - m.top : m.top;                              // how far from where the button takes you
    var away = chat ? -dy : dy;                                            // moving away from that place
    var on = s.on;
    if (depth < m.h * 0.6) on = false;                                     // close to it: hide (hysteresis 0.6 / 1.5)
    else if (depth > m.h * 1.5 && (paused || away < 0)) on = true;         // deep, and coming back or resting: show
    else if (away > 0 && Math.abs(v) > 1.2) on = false;                    // still diving fast: out of the way
    s.top = m.top; s.t = now; s.on = on; if (S) S.set(el, s);
    if (on && shownAndOnTop(el)) show(el); else if (cur === el) hide();
  }
  var raf = 0, pendingEl = null;
  doc.addEventListener('scroll', function (e) {
    var el = e.target; if (el === doc) el = doc.scrollingElement || doc.documentElement;
    if (!el || el.nodeType !== 1 || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return;
    if (cur && cur !== el && btn && btn.classList.contains('on') && !shownAndOnTop(cur)) hide();
    pendingEl = el;
    if (!raf) raf = root.requestAnimationFrame(function () { raf = 0; if (pendingEl) update(pendingEl, false); });
    clearTimeout(pauseT); var target = el; pauseT = setTimeout(function () { update(target, true); }, 450);
  }, { capture: true, passive: true });
  // a layer opened / closed or the section changed: the button follows only a container that is still on top
  function recheck() { if (cur && btn && btn.classList.contains('on') && !shownAndOnTop(cur)) hide(); }
  try { new root.MutationObserver(function () { clearTimeout(hideT); hideT = setTimeout(recheck, 60); }).observe(doc.body, { attributes: true, attributeFilter: ['data-view', 'class'], childList: true }); } catch (e) {}
  root.addEventListener('resize', function () { if (cur && btn && btn.classList.contains('on')) place(cur); }, { passive: true });
})(typeof window !== 'undefined' ? window : this);
