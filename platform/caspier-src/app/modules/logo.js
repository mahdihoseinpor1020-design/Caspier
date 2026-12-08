
/* =====================================================================
   logo.js — the OFFICIAL Caspier mark: a rounded tile with an eye cut into it (upper lens with its step, lower lens, one slit).
   One geometry (GEOMETRY below, viewBox 215 243 482 467) is the single source of truth for every place the mark appears;
   caspier-mark.js (favicons, the living loaders) carries the same numbers and app/tests/logo.test.cjs keeps every copy equal.
   The tile is currentColor (token --cs-logo-ink) and the eye is the page behind it (token --cs-logo-paper), so the mark is
   black-tile/white-eye on light and white-tile/dark-eye on dark, exactly as the brand sheet. Built with the DOM API only
   (no innerHTML → Trusted Types). Variants: live (default) = the living mark (caspier-mark.js: the same tile + eye, blinking and
   breathing); mono / duo (old saved settings) and reduced motion = the official mark, still.
   ===================================================================== */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var liveInst = null;
  var GEOMETRY = {
    viewBox: '215 243 482 467', x: 215, y: 243, w: 482, h: 467, r: 92,
    upper: 'M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z',
    lower: 'M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z'
  };
  var VARIANTS = ['live', 'mono', 'duo'];
  /* V7i: favicon URLs must be a PNG data: URI before they reach <link href>. */
  var PNG_URI = /^data:image\/png;base64,[A-Za-z0-9+\/=]+$/;
  function safeUri(u) { return typeof u === 'string' && u.length < 600000 && PNG_URI.test(u) ? u : ''; }

  /* the mark as an <svg> element. opts.label → role=img + aria-label; otherwise decorative (aria-hidden). */
  function node(opts) {
    opts = opts || {};
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', GEOMETRY.viewBox);
    s.setAttribute('class', 'cs-logo' + (opts.className ? ' ' + opts.className : ''));
    s.setAttribute('focusable', 'false');
    if (opts.label) { s.setAttribute('role', 'img'); s.setAttribute('aria-label', String(opts.label)); }
    else s.setAttribute('aria-hidden', 'true');
    var r = document.createElementNS(NS, 'rect');
    r.setAttribute('class', 'cs-logo-tile');
    r.setAttribute('x', GEOMETRY.x); r.setAttribute('y', GEOMETRY.y); r.setAttribute('width', GEOMETRY.w); r.setAttribute('height', GEOMETRY.h);
    r.setAttribute('rx', GEOMETRY.r); r.setAttribute('fill', 'currentColor');
    s.appendChild(r);
    [GEOMETRY.upper, GEOMETRY.lower].forEach(function (d) {
      var p = document.createElementNS(NS, 'path');
      p.setAttribute('class', 'cs-logo-eye'); p.setAttribute('d', d); p.setAttribute('fill', '#f6f6f6');
      s.appendChild(p);
    });
    return s;
  }
  function destroyLive() {
    if (liveInst && liveInst.destroy) { try { liveInst.destroy(); } catch (e) {} }
    liveInst = null;
  }
  function link(rel, href, extra) {
    var el = document.querySelector('link[rel="' + rel + '"]:not([media])');
    if (!el) { el = document.createElement('link'); el.setAttribute('rel', rel); document.head.appendChild(el); }
    el.setAttribute('href', href);
    if (extra) for (var k in extra) el.setAttribute(k, extra[k]);
    return el;
  }
  /* the offline single file has no /icons/: paint them from the same geometry (the online page links the PNGs built by tools/make-icons.cjs) */
  function icons() {
    if (!window.CaspierMark || document.querySelector('link[rel="icon"][href^="/icons/"]')) return;
    var fav = safeUri(window.CaspierMark.toDataURL(64, null, .02));
    if (fav) link('icon', fav, { type: 'image/png' });
    var touch = safeUri(window.CaspierMark.toDataURL(180, '#0b0b0c', 0));
    if (touch) link('apple-touch-icon', touch);
  }
  function render() {
    var hosts = document.querySelectorAll('.brand-mark');
    if (!hosts.length) return null;
    var S = window.CASPIER_SETTINGS || {};
    var variant = VARIANTS.indexOf(S.logo) >= 0 ? S.logo : 'live';
    var reduced = (S.motion === 'still') || (S.motion !== 'full' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    destroyLive();
    var mode = 'still';
    for (var i = 0; i < hosts.length; i++) {
      var host = hosts[i];
      host.classList.remove('lg-mono', 'lg-duo', 'lg-live');
      host.classList.add('lg-' + variant);
      host.setAttribute('role', 'img');
      host.setAttribute('aria-label', 'کاسپیر');
      while (host.firstChild) host.removeChild(host.firstChild);
      /* the first rail mark is alive (one instance, like before); every other copy and every still case is the official SVG */
      if (i === 0 && variant === 'live' && !reduced && window.CaspierMark) {
        var box = document.createElement('span');
        box.className = 'lg-live-box';
        host.appendChild(box);
        try { liveInst = window.CaspierMark.create(box, window.CaspierMark.beat('mark')); } catch (e) { liveInst = null; }
        if (liveInst) { mode = 'live'; continue; }
        host.removeChild(box);
      }
      host.appendChild(node());
    }
    return mode;
  }
  function apply() { icons(); return render(); }

  window.CaspierLogo = {
    variants: VARIANTS.slice(),
    GEOMETRY: GEOMETRY,
    node: node,
    apply: apply, render: render, icons: icons,
    faviconURI: function () { return window.CaspierMark ? safeUri(window.CaspierMark.toDataURL(64, null, .02)) : ''; },
    live: function () { return !!liveInst; },
    instance: function () { return liveInst; }
  };
  if (window.Settings && window.Settings.onChange) {
    window.Settings.onChange(function (key) { if (key === 'logo' || key === 'motion') render(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();
})();
