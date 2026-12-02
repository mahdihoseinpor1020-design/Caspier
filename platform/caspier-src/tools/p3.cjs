/* screenshots of every Island state. usage: node tools/p3.cjs <outDir> [light|dark] [w] [h] */
const S = require('./shoot.cjs'); const fs = require('fs');
const OUT = process.argv[2] || '/tmp/p3', theme = process.argv[3] || 'light', w = +process.argv[4] || 390, h = +process.argv[5] || 844;
fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const { page, close } = await S.open({ theme, w, h });
  const shot = async n => { await page.waitForTimeout(950); await page.screenshot({ path: `${OUT}/${theme}_${w}_${n}.png`, clip: { x: 0, y: 0, width: w, height: Math.min(h, 520) } }); };
  await page.evaluate(() => goto('home')); await page.waitForTimeout(500);
  // action: running, success, error
  await page.evaluate(() => { window.__a = CaspierIsland.activity('در حال ساخت مسیر', 'کمی صبر کن…'); }); await shot('action');
  await page.evaluate(() => window.__a.done('مسیر ساخته شد', 'سه قدم برای امروز')); await shot('success');
  await page.waitForTimeout(2800);
  await page.evaluate(() => CaspierIsland.flash && 0);
  await page.evaluate(() => { const a = CaspierIsland.activity('اتصال', 'تلاش…'); setTimeout(() => a.fail('انجام نشد', 'دوباره امتحان کن'), 50); }); await shot('error');
  await page.waitForTimeout(3000);
  // timer compact + expanded
  await page.evaluate(() => CaspierIsland.startTimer(25, 'تایمر تمرکز')); await page.waitForTimeout(3300); await shot('timer_compact');
  await page.click('.isl-shell'); await shot('timer_expanded');
  await page.click('[data-isl="pause"]'); await shot('timer_paused');
  await page.click('[data-isl="pause"]');
  // split: tool deck while the timer runs
  await page.mouse.click(5, 600); await page.waitForTimeout(500);
  await page.evaluate(() => CaspierDeck.open('counter')); await shot('split_counter');
  await page.click('.deck-close'); await page.waitForTimeout(600);
  for (const k of ['breathing', 'note', 'checklist', 'recap', 'route']) { await page.evaluate(kk => CaspierDeck.open(kk), k); await shot('deck_' + k); await page.click('.deck-close'); await page.waitForTimeout(500); }
  await page.evaluate(() => CaspierIsland.cancel());
  await page.waitForTimeout(500);
  await page.evaluate(() => CaspierIsland.startTimer(1, 'تایمر تمرکز')); await page.waitForTimeout(500);
  await page.evaluate(() => { const t = CaspierIsland.timer(); });
  console.log('errors:', S.errors.length ? S.errors.join('\n') : 'none');
  await close();
})();
