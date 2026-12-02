/* Phase-1 visual check: home (light/dark) + ask popup states + word reveal */
const S = require('./shoot.cjs'); const fs = require('fs');
(async () => {
  const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
  for (const theme of ['light', 'dark']) {
    const { page, close } = await S.open({ theme });
    await page.evaluate(() => goto('home')); await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/${theme}_home.png` });
    await page.screenshot({ path: `${out}/${theme}_home_full.png`, fullPage: true });
    // typing
    await page.click('#homeComposerInput'); await page.keyboard.type('فتوسنتز چیه؟', { delay: 60 });
    await page.waitForTimeout(250); await page.screenshot({ path: `${out}/${theme}_home_typing.png` });
    console.log(theme, 'presence=', await page.evaluate(() => document.documentElement.getAttribute('data-presence')), 'quality=', await page.evaluate(() => CaspierMark.quality()), 'live=', await page.evaluate(() => CaspierMark.live()));
    // ask popup
    await page.keyboard.press('Enter'); await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${theme}_ask_think.png` });
    await page.waitForTimeout(1400);
    await page.screenshot({ path: `${out}/${theme}_ask_speak.png` });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${out}/${theme}_ask_done.png` });
    await close();
  }
  console.log('errors:', S.errors.length ? S.errors.join('\n') : 'none');
})();
