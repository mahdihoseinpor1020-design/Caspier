const S = require('./shoot.cjs'); const fs = require('fs');
(async () => {
  const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
  for (const theme of ['light', 'dark']) {
    const { page, close } = await S.open({ theme });
    await page.evaluate(() => goto('home')); await page.waitForTimeout(1200);
    // scroll the home view to show the lower half
    await page.evaluate(() => { const v = document.querySelector('.view.active .view-scroll, .view.active') ; const sc = [...document.querySelectorAll('*')].find(e => e.scrollHeight > e.clientHeight + 200 && getComputedStyle(e).overflowY !== 'visible' && e.clientHeight > 400); if (sc) sc.scrollTop = 520; });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${theme}_home_low.png` });
    // coach
    await page.evaluate(() => goto('coach')); await page.waitForTimeout(700);
    await page.fill('#coachTextInput', 'فتوسنتز رو ساده توضیح بده');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(450); await page.screenshot({ path: `${out}/${theme}_coach_a.png` });
    await page.waitForTimeout(1200); await page.screenshot({ path: `${out}/${theme}_coach_b.png` });
    await page.waitForTimeout(2600); await page.screenshot({ path: `${out}/${theme}_coach_c.png` });
    await close();
  }
  // desktop
  const d = await S.open({ theme: 'light', w: 1440, h: 900, dpr: 1 });
  await d.page.evaluate(() => goto('home')); await d.page.waitForTimeout(1500);
  await d.page.screenshot({ path: `${out}/desk_light_home.png` });
  await d.close();
  console.log('errors:', S.errors.length ? S.errors.join('\n') : 'none');
})();
