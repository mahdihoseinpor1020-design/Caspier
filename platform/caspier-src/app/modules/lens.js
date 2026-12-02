/* Liquid Glass lens — edge refraction for glass surfaces (Chromium only; elsewhere the CSS blur + rim light remain).
   Builds one displacement map per element size (rounded-rect distance field → bezel normal × falloff), feeds it to an
   SVG feDisplacementMap used through backdrop-filter. No globals, no innerHTML, no network. */
(function () {
  'use strict';
  var d = document, de = d.documentElement, ua = navigator.userAgent;
  if (!/Chrome\//.test(ua) || /Edg\/|OPR\/|CriOS|FxiOS/.test(ua)) return;
  try { if (!(window.CSS && CSS.supports('backdrop-filter', 'url(#a) blur(1px)'))) return; } catch (e) { return; }
  var SEL = '.dock,.composer,.home-suggest-chip,.quick-tools .chip,.onboarding-card';
  var NS = 'http://www.w3.org/2000/svg', svg = d.createElementNS(NS, 'svg'), defs = d.createElementNS(NS, 'defs');
  svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:absolute;pointer-events:none'; svg.appendChild(defs);
  var cache = Object.create(null), seq = 0, seen = new WeakMap();

  function build(w, h, r, bez) {
    var c = d.createElement('canvas'); c.width = w; c.height = h;
    var g = c.getContext('2d'), im = g.createImageData(w, h), a = im.data, hw = w / 2, hh = h / 2, x, y, i = 0;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++, i += 4) {
      var px = x + .5 - hw, py = y + .5 - hh;
      var qx = Math.abs(px) - (hw - r), qy = Math.abs(py) - (hh - r), ox = Math.max(qx, 0), oy = Math.max(qy, 0);
      var len = Math.hypot(ox, oy), depth = -(len + Math.min(Math.max(qx, qy), 0) - r), nx = 0, ny = 0, m = 0;
      if (depth >= 0 && depth < bez) {
        if (len > 0) { nx = Math.sign(px) * ox / len; ny = Math.sign(py) * oy / len; }
        else if (qx > qy) nx = Math.sign(px); else ny = Math.sign(py);
        m = Math.pow(1 - depth / bez, 3);
      }
      a[i] = 128 - nx * m * 127; a[i + 1] = 128 - ny * m * 127; a[i + 2] = 128; a[i + 3] = 255;
    }
    g.putImageData(im, 0, 0); return c.toDataURL('image/png');
  }
  function filterFor(w, h, r) {
    var bez = Math.max(6, Math.min(w > 300 && h > 200 ? 26 : 16, Math.min(w, h) / 2 - 1)), key = w + 'x' + h + 'r' + r + 'b' + bez;
    if (cache[key]) return cache[key];
    var id = 'lgf' + (++seq), f = d.createElementNS(NS, 'filter'), im = d.createElementNS(NS, 'feImage'), dm = d.createElementNS(NS, 'feDisplacementMap');
    f.setAttribute('id', id); f.setAttribute('filterUnits', 'userSpaceOnUse'); f.setAttribute('primitiveUnits', 'userSpaceOnUse');
    f.setAttribute('x', '0'); f.setAttribute('y', '0'); f.setAttribute('width', w); f.setAttribute('height', h);
    f.setAttribute('color-interpolation-filters', 'sRGB');
    im.setAttribute('href', build(w, h, r, bez)); im.setAttribute('x', '0'); im.setAttribute('y', '0');
    im.setAttribute('width', w); im.setAttribute('height', h); im.setAttribute('preserveAspectRatio', 'none'); im.setAttribute('result', 'map');
    dm.setAttribute('in', 'SourceGraphic'); dm.setAttribute('in2', 'map'); dm.setAttribute('scale', String(Math.round(bez * 1.3)));
    dm.setAttribute('xChannelSelector', 'R'); dm.setAttribute('yChannelSelector', 'G');
    f.appendChild(im); f.appendChild(dm); defs.appendChild(f);
    return (cache[key] = 'url(#' + id + ')');
  }
  function apply(el) {
    var b = el.getBoundingClientRect(), w = Math.round(b.width / 4) * 4, h = Math.round(b.height / 4) * 4;
    if (w < 24 || h < 24 || w > 640 || h > 640) return;
    var r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, h / 2); r = Math.round(r / 2) * 2;
    var k = w + 'x' + h + 'r' + r; if (seen.get(el) === k) return; seen.set(el, k);
    el.style.setProperty('--gl-lens', filterFor(w, h, r));
  }
  function scan() { var n = d.querySelectorAll(SEL), i; for (i = 0; i < n.length; i++) { ro.observe(n[i]); apply(n[i]); } }
  var ro = new ResizeObserver(function (es) { es.forEach(function (e) { apply(e.target); }); }), t = 0;
  function later() { clearTimeout(t); t = setTimeout(scan, 200); }
  function start() { d.body.appendChild(svg); de.classList.add('gl-on'); scan(); new MutationObserver(later).observe(d.body, { childList: true, subtree: true }); }
  if (d.body) start(); else d.addEventListener('DOMContentLoaded', start);
})();
