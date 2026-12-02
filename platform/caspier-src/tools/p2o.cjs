const S = require('./shoot.cjs'); let bad = 0;
(async () => {
  for (const [w, h] of [[320, 568], [360, 740], [390, 844], [430, 932], [600, 900], [768, 1024], [1024, 768], [1280, 800], [1440, 900]]) {
    const { page, close } = await S.open({ theme: 'light', w, h, dpr: 1 });
    for (const v of ['home', 'practice', 'coach', 'progress', 'profile']) {
      await page.evaluate(n => goto(n), v); await page.waitForTimeout(350);
      const r = await page.evaluate(() => {
        const out = { sw: document.documentElement.scrollWidth, iw: innerWidth, items: [] };
        const nav = [...document.querySelectorAll('.bottomnav,.sidenav')].find(n => n.getBoundingClientRect().width > 0);
        const nb = nav.getBoundingClientRect(); out.nav = nav.className.split(' ').pop(); out.inside = nb.left >= -.5 && nb.right <= innerWidth + .5 && nb.bottom <= innerHeight + .5;
        nav.querySelectorAll('.nav-item').forEach(it => { const sp = it.querySelector('span'); out.items.push(sp.scrollWidth <= it.clientWidth + .5); });
        const pl = document.querySelector('.dock-plus'); if (nav.className.includes('bottomnav') && pl) { const p = pl.getBoundingClientRect(); out.plusInside = p.left >= 0 && p.right <= innerWidth && Math.abs((p.top + p.bottom) / 2 - (nb.top + nb.bottom) / 2) < 1.5; out.gap = Math.round(Math.min(Math.abs(p.right - nb.left), Math.abs(nb.right - p.left))); }
        return out;
      });
      const okk = r.sw <= r.iw && r.inside && r.items.every(Boolean) && (r.plusInside === undefined || r.plusInside);
      if (!okk) { bad++; console.log('✗', w, v, JSON.stringify(r)); }
    }
    console.log('✓ width', w, 'x', h);
    await close();
  }
  console.log(bad ? 'FAILED ' + bad : 'ALL OK', S.errors.length ? S.errors.join('\n') : 'no errors'); process.exit(bad ? 1 : 0);
})();
