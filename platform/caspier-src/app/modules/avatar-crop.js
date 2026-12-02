/* v12.4 avatar cropper: intercepts the photo picker, lets the user pan/zoom inside a circle,
   then hands a square JPEG back to the existing (validated) avatar pipeline. DOM APIs only. */
(function (root) {
  'use strict';
  var D = root.document, V = 280, OUT = 384, busy = false;
  function h(tag, cls, txt) { var n = D.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; }
  function toast(t) { try { root.showToast && root.showToast(t, 2600); } catch (e) {} }

  /* ---- header sniffing: dimensions are read from the first bytes BEFORE any pixel decoding ---- */
  var MAX_SIDE = 12000, MAX_PIXELS = 36e6, MAX_RATIO = 4000, DECODE_MAX = 2048;
  function sniff(u8) {
    var n = u8.length, i, w, h;
    if (n > 24 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47) return { t: 'png', w: ((u8[16] << 24) | (u8[17] << 16) | (u8[18] << 8) | u8[19]) >>> 0, h: ((u8[20] << 24) | (u8[21] << 16) | (u8[22] << 8) | u8[23]) >>> 0 };
    if (n > 4 && u8[0] === 0xFF && u8[1] === 0xD8) {
      i = 2;
      while (i + 9 < n) {
        if (u8[i] !== 0xFF) { i++; continue; }
        var m = u8[i + 1]; if (m === 0xFF) { i++; continue; }
        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return { t: 'jpeg', h: (u8[i + 5] << 8) | u8[i + 6], w: (u8[i + 7] << 8) | u8[i + 8] };
        if (m === 0xD8 || (m >= 0xD0 && m <= 0xD7) || m === 0x01) { i += 2; continue; }
        i += 2 + ((u8[i + 2] << 8) | u8[i + 3]);
      }
      return null;
    }
    if (n > 30 && u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) {
      var k = String.fromCharCode(u8[12], u8[13], u8[14], u8[15]);
      if (k === 'VP8 ') return { t: 'webp', w: (u8[26] | (u8[27] << 8)) & 0x3fff, h: (u8[28] | (u8[29] << 8)) & 0x3fff };
      if (k === 'VP8L') { var b = u8[21] | (u8[22] << 8) | (u8[23] << 16) | (u8[24] << 24); return { t: 'webp', w: (b & 0x3fff) + 1, h: ((b >>> 14) & 0x3fff) + 1 }; }
      if (k === 'VP8X') return { t: 'webp', w: 1 + (u8[24] | (u8[25] << 8) | (u8[26] << 16)), h: 1 + (u8[27] | (u8[28] << 8) | (u8[29] << 16)) };
    }
    return null;
  }
  function check(info, size) {
    if (!info || !(info.w > 0 && info.h > 0)) return 'سرآیند عکس معتبر نیست.';
    if (info.w < 16 || info.h < 16) return 'عکس خیلی کوچک است.';
    if (info.w > MAX_SIDE || info.h > MAX_SIDE || info.w * info.h > MAX_PIXELS) return 'ابعاد عکس بیش از حد بزرگ است.';
    if (info.w * info.h / Math.max(1, size) > MAX_RATIO) return 'نسبت فشرده‌سازی عکس غیرعادی است.';
    return null;
  }

  D.addEventListener('change', function (e) {
    var input = e.target;
    if (!input || input.id !== 'avatarFile' || input.__caspierCropped) return;
    var file = input.files && input.files[0];
    if (!file) return;
    e.stopImmediatePropagation(); e.preventDefault();                       /* the unbounded legacy decode path is never reached */
    if (!root.createImageBitmap || !root.DataTransfer) { input.value = ''; toast('این مرورگر برای برش امن عکس پشتیبانی کامل ندارد.'); return; }
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 6 * 1024 * 1024 || file.size < 100) { toast('عکس JPG، PNG یا WebP تا ۶ مگابایت انتخاب کن.'); input.value = ''; return; }
    if (busy) return; busy = true;
    file.slice(0, 524288).arrayBuffer().then(function (buf) {
      var info = sniff(new Uint8Array(buf)), why = check(info, file.size);
      if (why) throw Object.assign(new Error(why), { user: why });
      var sc = Math.min(1, DECODE_MAX / Math.max(info.w, info.h)), opt = { imageOrientation: 'from-image' };
      if (sc < 1) { opt.resizeWidth = Math.max(16, Math.round(info.w * sc)); opt.resizeHeight = Math.max(16, Math.round(info.h * sc)); opt.resizeQuality = 'medium'; }
      return root.createImageBitmap(file, opt);
    }).then(function (bmp) {
      if (bmp.width * bmp.height > 5e6) { bmp.close && bmp.close(); throw new Error('size'); }
      open(bmp, input);
    }).catch(function (err) { busy = false; input.value = ''; toast((err && err.user) || 'این عکس خوانده نشد؛ عکس دیگری امتحان کن.'); });
  }, true);
  if (typeof module !== 'undefined' && module.exports) module.exports = { sniff: sniff, check: check };

  function open(bmp, input) {
    var prev = D.activeElement;
    var ov = h('div', 'ac-overlay'); ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'برش عکس پروفایل');
    var box = h('div', 'ac-box'); box.appendChild(h('h3', 'ac-title', 'برش عکس پروفایل'));
    var stage = h('div', 'ac-stage'), cv = h('canvas', 'ac-canvas'); cv.width = cv.height = V; cv.tabIndex = 0; cv.setAttribute('aria-label', 'جابه‌جایی عکس با کشیدن یا کلیدهای جهت‌دار');
    stage.appendChild(cv); stage.appendChild(h('div', 'ac-ring')); box.appendChild(stage);
    var zl = h('label', 'ac-zoom'); zl.appendChild(h('span', '', 'بزرگ‌نمایی'));
    var z = h('input'); z.type = 'range'; z.min = '1'; z.max = '4'; z.step = '0.01'; z.value = '1'; zl.appendChild(z); box.appendChild(zl);
    var row = h('div', 'ac-actions'), ok = h('button', 'ph-btn', 'تأیید'), no = h('button', 'ph-btn ghost', 'انصراف'); ok.type = no.type = 'button';
    row.appendChild(ok); row.appendChild(no); box.appendChild(row); ov.appendChild(box); D.body.appendChild(ov);

    var base = Math.max(V / bmp.width, V / bmp.height), zoom = 1, ox = 0, oy = 0, c = cv.getContext('2d');
    function clamp() { var w = bmp.width * base * zoom, hh = bmp.height * base * zoom; ox = Math.min((w - V) / 2, Math.max(-(w - V) / 2, ox)); oy = Math.min((hh - V) / 2, Math.max(-(hh - V) / 2, oy)); }
    function draw(ctx, size) {
      var k = size / V, w = bmp.width * base * zoom * k, hh = bmp.height * base * zoom * k;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
      ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bmp, size / 2 - w / 2 + ox * k, size / 2 - hh / 2 + oy * k, w, hh);
    }
    function paint() { clamp(); draw(c, V); }
    paint();
    var drag = null;
    cv.addEventListener('pointerdown', function (e) { drag = { x: e.clientX, y: e.clientY, ox: ox, oy: oy }; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', function (e) { if (!drag) return; ox = drag.ox + (e.clientX - drag.x); oy = drag.oy + (e.clientY - drag.y); paint(); });
    ['pointerup', 'pointercancel'].forEach(function (n) { cv.addEventListener(n, function () { drag = null; }); });
    z.addEventListener('input', function () { zoom = +z.value || 1; paint(); });
    cv.addEventListener('wheel', function (e) { e.preventDefault(); zoom = Math.min(4, Math.max(1, zoom - e.deltaY * 0.0015)); z.value = String(zoom); paint(); }, { passive: false });
    cv.addEventListener('keydown', function (e) {
      var st = 12, m = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
      if (m) { e.preventDefault(); ox += m[0]; oy += m[1]; paint(); }
    });
    function close() { ov.remove(); try { bmp.close && bmp.close(); } catch (e) {} busy = false; D.removeEventListener('keydown', onKey, true); try { prev && prev.focus && prev.focus(); } catch (e) {} }
    function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); input.value = ''; close(); } else if (e.key === 'Tab') { var f = [cv, z, ok, no], i = f.indexOf(D.activeElement); e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus(); } }
    D.addEventListener('keydown', onKey, true);
    no.addEventListener('click', function () { input.value = ''; close(); });
    ov.addEventListener('pointerdown', function (e) { if (e.target === ov) { input.value = ''; close(); } });
    ok.addEventListener('click', function () {
      ok.disabled = true;
      var out = D.createElement('canvas'); out.width = out.height = OUT; draw(out.getContext('2d'), OUT);
      out.toBlob(function (b) {
        if (!b) { ok.disabled = false; toast('ذخیره‌ی عکس انجام نشد.'); return; }
        try {
          var dt = new DataTransfer(); dt.items.add(new File([b], 'avatar.jpg', { type: 'image/jpeg' }));
          input.files = dt.files; input.__caspierCropped = true; input.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (e) { toast('ذخیره‌ی عکس انجام نشد.'); }
        input.__caspierCropped = false; close();
      }, 'image/jpeg', 0.9);
    });
    ok.focus();
  }
})(window);
