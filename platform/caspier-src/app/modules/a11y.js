
/* ============================================================================
   کاسپیر — KEYBOARD / SCREEN-READER BRIDGE  (phase 2)
   Audit finding: index.html had ~94 clickable <div>/<span>/<b> elements with
   inline onclick and no role, no tabindex, no key handling — unusable without
   a mouse and announced as plain text by screen readers.
   Rewriting every template is a large risky diff, so this bridge upgrades
   them in place (including ones rendered later):
     role="button", tabindex="0", Enter/Space activation, and an aria-label
     for icon-only close glyphs. Native controls are left untouched.
   PROPOSED follow-up: convert the templates to real <button>s and delete this.
   ========================================================================== */
(function (root) {
  'use strict';
  var NATIVE = /^(BUTTON|A|INPUT|SELECT|TEXTAREA|SUMMARY|LABEL)$/;
  var GLYPH = { '✕': 'بستن', '×': 'بستن', '‹': 'بازگشت', '›': 'بازگشت' };

  function upgrade(el) {
    if (!el || !el.getAttribute || NATIVE.test(el.tagName)) return false;
    if (!el.getAttribute('onclick') && !el.hasAttribute('data-act')) return false;
    if (el.getAttribute('data-a11y') === '1') return false;
    if (!el.getAttribute('role')) el.setAttribute('role', 'button');
    if (el.getAttribute('tabindex') === null) el.setAttribute('tabindex', '0');
    var txt = (el.textContent || '').trim();
    if (!el.getAttribute('aria-label') && GLYPH[txt]) el.setAttribute('aria-label', GLYPH[txt]);
    el.setAttribute('data-a11y', '1');
    return true;
  }
  function scan(rootEl) {
    var n = 0, list = rootEl.querySelectorAll ? rootEl.querySelectorAll('[onclick],[data-act]') : [];
    for (var i = 0; i < list.length; i++) if (upgrade(list[i])) n++;
    if (rootEl.getAttribute && upgrade(rootEl)) n++;
    return n;
  }
  function onKey(e) {
    var t = e.target;
    if (!t || !t.getAttribute || t.getAttribute('data-a11y') !== '1') return;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); t.click(); }
  }
  function boot() {
    var d = root.document; if (!d || !d.body) return;
    var count = scan(d.body);
    d.addEventListener('keydown', onKey);
    if (root.MutationObserver) {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) for (var j = 0; j < muts[i].addedNodes.length; j++) {
          var nd = muts[i].addedNodes[j]; if (nd.nodeType === 1) count += scan(nd);
        }
      }).observe(d.body, { childList: true, subtree: true });
    }
    root.CaspierA11y.upgraded = function () { return count; };
  }
  root.CaspierA11y = { upgrade: upgrade, scan: scan, onKey: onKey, upgraded: function () { return 0; } };
  try {
    if (root.document && root.document.readyState !== 'loading') boot();
    else if (root.document) root.document.addEventListener('DOMContentLoaded', boot);
  } catch (e) { /* never block boot */ }
})(typeof window !== 'undefined' ? window : this);

