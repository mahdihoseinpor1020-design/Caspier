const S = require('./shoot.cjs'); const fs = require('fs');
const OUT = process.argv[2] || '/tmp/p2r'; fs.mkdirSync(OUT, { recursive: true });
(async () => {
  for (const [name, theme, w, h] of [['desk', 'light', 1440, 900], ['desk', 'dark', 1440, 900], ['lap', 'light', 1100, 800], ['tab', 'light', 768, 1024], ['land', 'dark', 844, 390]]) {
    const { page, close } = await S.open({ theme, w, h, dpr: 1 });
    await page.evaluate(() => goto('coach')); await page.waitForTimeout(1000);
    await page.screenshot({ path: `${OUT}/${name}_${theme}_${w}.png` });
    const vis = await page.evaluate(() => { const v = s => { const e = document.querySelector(s); return !!(e && e.offsetParent !== null && e.getBoundingClientRect().width > 0); }; return { dockRow: v('.dock-row'), bottomnav: v('.bottomnav'), sidenav: v('.sidenav'), dockPlus: v('.dock-plus'), railPlus: v('.rail-plus'), dn: document.documentElement.getAttribute('data-nav') }; });
    const btn = vis.railPlus ? '.rail-plus' : '.dock-plus';
    await page.click(btn); await page.waitForTimeout(1200);
    await page.screenshot({ path: `${OUT}/${name}_${theme}_${w}_pop.png` });
    const g = await page.evaluate(() => { const r = s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); }; return { pop: r('.dock-pop'), rail: r('.sidenav'), plus: r('.rail-plus'), dock: r('.bottomnav'), vw: innerWidth, vh: innerHeight, docW: document.documentElement.scrollWidth }; });
    console.log(name, theme, w, JSON.stringify(vis), JSON.stringify(g));
    await close();
  }
  console.log('errors:', S.errors.length ? S.errors.join('\n') : 'none');
})();
