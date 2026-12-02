const S = require('./shoot.cjs');
const OUT = process.argv[2] || '/tmp/p2';
const fs = require('fs'); fs.mkdirSync(OUT, { recursive: true });
(async () => {
  for (const [theme, w, h] of [['light', 390, 844], ['dark', 390, 844], ['light', 320, 640]]) {
    const { page, close } = await S.open({ theme, w, h });
    for (const v of ['home', 'practice', 'coach', 'progress', 'profile']) {
      await page.evaluate(n => goto(n), v);
      await page.waitForTimeout(1100);
      const row = await page.$('.dock-row');
      if (row) await row.screenshot({ path: `${OUT}/${theme}_${w}_${v}_dock.png` });
      if (v === 'home' || v === 'coach') await page.screenshot({ path: `${OUT}/${theme}_${w}_${v}.png` });
    }
    // popover
    await page.evaluate(n => goto(n), 'home'); await page.waitForTimeout(500);
    await page.click('.dock-plus'); await page.waitForTimeout(1300);
    await page.screenshot({ path: `${OUT}/${theme}_${w}_pop.png` });
    const info = await page.evaluate(() => {
      const r = e => { const b = document.querySelector(e); if (!b) return null; const x = b.getBoundingClientRect(); return [x.left, x.top, x.right, x.bottom].map(n => Math.round(n)); };
      return { pop: r('.dock-pop'), plus: r('.dock-plus'), dock: r('.bottomnav'), vw: innerWidth, vh: innerHeight, open: document.querySelector('.dock-pop').dataset.open, exp: document.querySelector('.dock-plus').getAttribute('aria-expanded') };
    });
    console.log(theme, w, JSON.stringify(info));
    await close();
  }
  console.log('errors:', S.errors.length ? S.errors.join('\n') : 'none');
})();
