
/* =====================================================================
   logo.js — the brand mark is the ORIGINAL uploaded logo, never redrawn.
     live  — the animated mark (caspier-mark.js), blinking and breathing
     mono / duo — the same exact pixels, still (kept for old saved settings)
   Favicon + apple-touch-icon are rendered from the same pixels.
   ===================================================================== */
(function () {
  'use strict';
  var liveInst = null;
  /* V7h/V7i: variant is an allowlist; image URLs must be a PNG data: URI before they reach markup or <link href>. */
  var VARIANTS = ['live', 'mono', 'duo'];
  var PNG_URI = /^data:image\/png;base64,[A-Za-z0-9+\/=]+$/;
  function safeUri(u) { return typeof u === 'string' && u.length < 600000 && PNG_URI.test(u) ? u : ''; }

  function destroyLive() {
    if (liveInst && liveInst.destroy) { try { liveInst.destroy(); } catch (e) {} }
    liveInst = null;
  }
  function link(rel, href, extra) {
    var el = document.querySelector('link[rel="' + rel + '"]');
    if (!el) { el = document.createElement('link'); el.setAttribute('rel', rel); document.head.appendChild(el); }
    el.setAttribute('href', href);
    if (extra) for (var k in extra) el.setAttribute(k, extra[k]);
    return el;
  }
  function icons() {
    if (!window.CaspierMark) return;
    window.CaspierMark.ready(function () {
      var fav = safeUri(window.CaspierMark.toDataURL(64, null, .02));
      if (fav) link('icon', fav, { type: 'image/png' });
      var touch = safeUri(window.CaspierMark.toDataURL(180, '#FFFFFF', .1));
      if (touch) link('apple-touch-icon', touch);
    });
  }
  function staticImg() {
    var url = safeUri(window.CaspierMark && window.CaspierMark.toDataURL(96, null, .02));
    return url ? '<img src="' + url + '" alt="کاسپیر" width="34" height="34" style="width:34px;height:34px;display:block;object-fit:contain">' : '';
  }
  function render() {
    var host = document.querySelector('.brand-mark');
    if (!host) return null;
    var S = window.CASPIER_SETTINGS || {};
    var variant = VARIANTS.indexOf(S.logo) >= 0 ? S.logo : 'live';
    destroyLive();
    host.classList.remove('lg-mono', 'lg-duo', 'lg-live');
    host.classList.add('lg-' + variant);
    host.setAttribute('role', 'img');
    host.setAttribute('aria-label', 'کاسپیر');
    var reduced = (S.motion === 'still') || (S.motion !== 'full' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (variant === 'live' && !reduced && window.CaspierMark) {
      host.innerHTML = '';
      var box = document.createElement('span');
      box.className = 'lg-live-box';
      host.appendChild(box);
      try { liveInst = window.CaspierMark.create(box, window.CaspierMark.beat('mark')); }
      catch (e) { liveInst = null; }
      if (liveInst) return 'live';
    }
    if (!window.CaspierMark) return null;
    window.CaspierMark.ready(function () { if (!liveInst) host.innerHTML = staticImg(); });
    return 'still';
  }
  function apply() { icons(); return render(); }

  window.CaspierLogo = {
    variants: ['live', 'mono', 'duo'],
    apply: apply, render: render, icons: icons,
    markup: function () { return staticImg(); },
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

