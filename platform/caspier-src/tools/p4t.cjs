/* layout QA for the v13 views: no element pokes out of the viewport, no clipped titles, mesh/cards present, 4 modes. usage: node tools/p4t.cjs */
const S = require('./shoot.cjs'); let bad = 0;
const ok = (c, m, x) => { if (!c) { bad++; console.log('  ✗ ' + m, x === undefined ? '' : JSON.stringify(x)); } };
(async () => {
  for (const mode of ['full', 'lite', 'still']) {
    for (const theme of ['light', 'dark']) {
      for (const [w, h] of (mode === 'full' ? [[320, 568], [360, 740], [390, 844], [768, 1024], [1024, 768], [1440, 900], [844, 390]] : [[390, 844]])) {
        const { page, close } = await S.open({ theme, w, h, dpr: 1, perf: mode === 'lite' ? 'lite' : 'full' });
        if (mode === 'lite') await page.evaluate(() => { try { Settings.set('performance', 'lite'); } catch (e) {} });
        if (mode === 'still') await page.evaluate(() => document.body.classList.add('motion-still'));
        for (const v of ['practice', 'coach', 'progress', 'profile']) {
          await page.evaluate(n => goto(n), v); await page.waitForTimeout(1250);
          const r = await page.evaluate(() => {
            const view = document.querySelector('.view.active'), vw = innerWidth, out = { sw: document.documentElement.scrollWidth, poke: [], clip: [], mesh: null, cards: 0, glassBlur: 0 };
            const skip = e => e.closest('.coach-chips') || e.closest('svg') || e.closest('[hidden]') || e.closest('.sr-only');
            view.querySelectorAll('*').forEach(e => { if (skip(e)) return; const b = e.getBoundingClientRect(); if (!b.width || !b.height) return; const cs = getComputedStyle(e); if (cs.position === 'fixed' || cs.visibility === 'hidden' || cs.display === 'none') return;
              if (b.right > vw + 1 || b.left < -1) out.poke.push((e.className && e.className.toString().split(' ')[0] || e.tagName) + ':' + Math.round(b.left) + '..' + Math.round(b.right)); });
            view.querySelectorAll('.mode-title,.mode-desc,.ph-label,.ph-desc,.atlas-lead h1,.atlas-next h2,.section-label,.chip,.ph-btn,.atlas-button').forEach(e => { if (e.closest('.coach-chips')) return; if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible') out.clip.push((e.className || e.tagName).toString().slice(0, 30)); });
            const m = getComputedStyle(view, '::before'); out.mesh = [m.display === 'none' ? 'none' : m.content, m.animationName, m.opacity];
            out.cards = view.querySelectorAll('.mode-card,.ph-card,.ph-hero,.atlas-hero,.atlas-next,.coach-thread,.progress-grid>.panel').length;
            const c = view.querySelector('.mode-card,.ph-card,.atlas-hero,.coach-thread'); if (c) { const cs = getComputedStyle(c); out.bg = cs.backgroundColor; out.blur = cs.backdropFilter; }
            return out;
          });
          const tag = `${mode}/${theme}/${w}x${h}/${v}`;
          ok(r.sw <= w, tag + ' horizontal scroll', r.sw);
          ok(r.poke.length === 0, tag + ' pokes out', r.poke.slice(0, 5));
          ok(r.clip.length === 0, tag + ' clipped text', r.clip.slice(0, 5));
          ok(r.cards >= 1, tag + ' glass cards found', r.cards);
          if (mode === 'full') { ok(r.mesh[0] !== 'none' && r.mesh[1].includes('k13-mesh'), tag + ' mesh present', r.mesh); ok(r.blur && r.blur !== 'none', tag + ' card blur', r.blur); }
          if (mode === 'lite') { ok(r.mesh[0] === 'none', tag + ' no mesh in lite', r.mesh); ok(/^rgb\(/.test(r.bg), tag + ' solid card in lite', r.bg); }
          if (mode === 'still') ok(r.mesh[1] === 'none', tag + ' mesh not animating when still', r.mesh);
        }
        await close();
      }
    }
    console.log('mode', mode, 'done');
  }
  console.log(S.errors.length ? 'ERRORS\n' + S.errors.join('\n') : 'errors: none'); console.log(bad ? 'FAILED ' + bad : 'ALL OK'); process.exit(bad ? 1 : 0);
})();
