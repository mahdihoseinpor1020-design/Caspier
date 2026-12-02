/* contrast audit of the dock: dumps label colours + rects + a screenshot per tab; tools/p2c.py does the maths (PIL). */
const S = require('./shoot.cjs'); const fs = require('fs');
const OUT = process.argv[2] || '/tmp/p2c'; fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const meta = [];
  for (const theme of ['light', 'dark']) {
    const { page, close } = await S.open({ theme, w: 390, h: 844 });
    for (const v of ['home', 'practice', 'coach', 'progress', 'profile']) {
      await page.evaluate(n => goto(n), v); await page.waitForTimeout(1400);
      const items = await page.evaluate(() => [...document.querySelectorAll('.bottomnav .nav-item')].map(it => {
        const sp = it.querySelector('span'), b = sp.getBoundingClientRect();
        const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d', { willReadFrequently: true });
        g.fillStyle = '#000'; g.fillStyle = getComputedStyle(sp).color; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data;
        return { nav: it.dataset.nav, active: it.classList.contains('active'), color: 'rgb(' + d[0] + ',' + d[1] + ',' + d[2] + ')', x: b.left, y: b.top, w: b.width, h: b.height };
      }));
      const f = `${OUT}/${theme}_${v}.png`; await page.screenshot({ path: f });
      meta.push({ theme, view: v, file: f, items });
    }
    await close();
  }
  fs.writeFileSync(`${OUT}/meta.json`, JSON.stringify(meta));
})();
