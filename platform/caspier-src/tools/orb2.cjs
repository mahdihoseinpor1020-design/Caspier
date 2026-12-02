/* logo states strip: node tools/orb2.cjs <outDir> <light|dark> */
const S = require('./shoot.cjs'); const fs = require('fs');
(async () => {
  const out = process.argv[2], theme = process.argv[3] || 'dark'; fs.mkdirSync(out, { recursive: true });
  const { page, close } = await S.open({ theme });
  await page.evaluate(() => goto('home')); await page.waitForTimeout(1200);
  const b = await page.evaluate(() => { const r = document.querySelector('.home-orb').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const clip = { x: Math.max(0, b.x - 10), y: Math.max(0, b.y - 10), width: Math.min(390, b.w + 20), height: b.h + 20 };
  for (const st of ['idle', 'type', 'think', 'speak', 'solve']) {
    await page.evaluate(s => CaspierMark.setState(s), st);
    await page.waitForTimeout(700);
    for (let i = 0; i < 3; i++) { await page.screenshot({ path: `${out}/o_${theme}_${st}_${i}.png`, clip }); await page.waitForTimeout(330); }
  }
  console.log('quality', await page.evaluate(() => CaspierMark.quality()), 'fps', await page.evaluate(() => CaspierMark.fps()), 'errors', S.errors.length ? S.errors.join(';') : 'none');
  await close();
})();
