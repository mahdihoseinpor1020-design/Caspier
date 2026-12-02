/* v12.6 html-guard — ONE sanitizing boundary for every HTML sink.
   innerHTML / outerHTML / insertAdjacentHTML setters are replaced by versions that parse the markup
   in an inert document, keep only allowlisted tags/attributes, then insert DOM nodes (never a string).
   document.write is disabled. With Trusted Types enforced by CSP, the native sinks are unreachable
   except through the single 'caspier-parse' policy used here for inert parsing. */
(function (root) {
  'use strict';
  var D = root.document;
  var HTML = 'a abbr article aside b blockquote br button canvas caption code col colgroup dd details div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input kbd label legend li main mark meter nav ol optgroup option output p pre progress q s section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr';
  var SVG = 'svg g path circle ellipse line polyline polygon rect text tspan defs lineargradient radialgradient stop clippath mask pattern symbol title desc filter fegaussianblur feoffset feblend fecolormatrix femerge femergenode feflood fecomposite animate animatetransform set';
  var TAGS = Object.create(null); (HTML + ' ' + SVG).split(' ').forEach(function (t) { TAGS[t] = 1; });
  var ATTR = Object.create(null);
  ('class id style role title lang dir tabindex hidden alt for name type value placeholder checked disabled readonly required selected min max step maxlength minlength rows cols rowspan colspan multiple autocomplete autofocus inputmode enterkeyhint spellcheck draggable width height viewbox preserveaspectratio xmlns fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity stroke-miterlimit fill-opacity opacity d cx cy r rx ry x y x1 y1 x2 y2 dx dy points transform offset stop-color stop-opacity gradientunits gradienttransform fx fy clip-path mask filter font-size font-family font-weight text-anchor dominant-baseline letter-spacing fill-rule clip-rule vector-effect pathlength href src attributename values keytimes keysplines calcmode dur begin end repeatcount from to by additive accumulate result in in2 stddeviation flood-color flood-opacity mode operator k1 k2 k3 k4 patternunits maskunits clippathunits color open for colspan scope headers label selected cite datetime low high optimum').split(' ').forEach(function (a) { ATTR[a] = 1; });
  var stats = { dropped: 0, examples: [] };
  function drop(what) { stats.dropped++; if (stats.examples.length < 25 && stats.examples.indexOf(what) < 0) stats.examples.push(what); }
  function okStyle(v) { return !/url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding|javascript:/i.test(v); }
  function okAttr(el, name, v) {
    if (name.indexOf('data-') === 0) return /^data-[a-z0-9_-]+$/.test(name);
    if (name.indexOf('aria-') === 0) return /^aria-[a-z]+$/.test(name);
    if (!ATTR[name]) return false;
    if (name === 'style') return okStyle(v);
    if (name === 'href') return /^#[\w:-]{0,80}$/.test(v);
    if (name === 'src') return /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+\/=]+$/.test(v) && v.length < 400000 || /^blob:/.test(v);
    if (name === 'attributename') return !/^(?:href|xlink:href|on)/i.test(v);
    if (/(?:^|[^a-z])(?:javascript|vbscript)\s*:/i.test(v)) return false;
    return true;
  }
  function clean(root0) {
    var w = D.createTreeWalker(root0, 1 | 128 /* elements+comments */), bad = [], n;
    while ((n = w.nextNode())) {
      if (n.nodeType === 8) { bad.push(n); continue; }
      var tag = n.localName.toLowerCase();
      if (!TAGS[tag]) { bad.push(n); drop('<' + tag + '>'); continue; }
      var at = n.attributes;
      for (var i = at.length - 1; i >= 0; i--) {
        var a = at[i], nm = a.name.toLowerCase();
        if (!okAttr(n, nm, a.value)) { n.removeAttribute(a.name); drop(tag + '@' + nm); }
      }
    }
    bad.forEach(function (b) { if (b.parentNode) b.parentNode.removeChild(b); });
  }
  var policy = null;
  try { if (root.trustedTypes && root.trustedTypes.createPolicy) policy = root.trustedTypes.createPolicy('caspier-parse', { createHTML: function (s) { return s; } }); } catch (e) { policy = null; }
  var nativeParse = root.DOMParser && root.DOMParser.prototype.parseFromString;
  function toFragment(html, ctxEl) {
    var s = String(html == null ? '' : html), svg = ctxEl && ctxEl.namespaceURI === 'http://www.w3.org/2000/svg';
    var wrapped = '<!doctype html><template>' + (svg ? '<svg>' : '') + s + (svg ? '</svg>' : '') + '</template>';
    var doc = nativeParse.call(new root.DOMParser(), policy ? policy.createHTML(wrapped) : wrapped, 'text/html');
    var tpl = doc.querySelector('template'), src = tpl.content;
    if (svg) src = src.firstChild || src;
    clean(src);
    var frag = D.createDocumentFragment(), c = src.firstChild;
    while (c) { var nx = c.nextSibling; frag.appendChild(D.importNode(c, true)); c = nx; }
    return frag;
  }
  var proto = root.Element && root.Element.prototype;
  if (proto && nativeParse) {
    [proto, root.ShadowRoot && root.ShadowRoot.prototype].forEach(function (pr) {
      var d = pr && Object.getOwnPropertyDescriptor(pr, 'innerHTML');
      if (d && d.set) Object.defineProperty(pr, 'innerHTML', { configurable: false, enumerable: d.enumerable, get: d.get, set: function (v) { var f = toFragment(v, pr === proto ? this : null); this.replaceChildren(f); } });
    });
    var od = Object.getOwnPropertyDescriptor(proto, 'outerHTML');
    if (od && od.set) Object.defineProperty(proto, 'outerHTML', { configurable: false, enumerable: od.enumerable, get: od.get, set: function (v) { if (!this.parentNode) return; this.replaceWith(toFragment(v, this.parentElement)); } });
    Object.defineProperty(proto, 'insertAdjacentHTML', { configurable: false, writable: false, value: function (pos, v) {
      var p = String(pos).toLowerCase(), f = toFragment(v, p === 'beforebegin' || p === 'afterend' ? this.parentElement : this);
      if (p === 'beforebegin') this.before(f); else if (p === 'afterbegin') this.prepend(f); else if (p === 'beforeend') this.append(f); else if (p === 'afterend') this.after(f); else throw new root.DOMException('bad position', 'SyntaxError');
    } });
  }
  if (D) { try { D.write = D.writeln = function () { throw new Error('document.write is disabled'); }; } catch (e) {} }
  var api = Object.freeze({ sanitize: function (html) { var box = D.createElement('div'); box.appendChild(toFragment(html, null)); return box.innerHTML; }, stats: stats, allowedTags: Object.freeze(Object.keys(TAGS)) });
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.KGuard = api;
})(typeof window !== 'undefined' ? window : globalThis);
