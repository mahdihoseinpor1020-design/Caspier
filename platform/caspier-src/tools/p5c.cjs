/* contrast audit for the Welcome card: element screenshots → tools/p4c.py. usage: node tools/p5c.cjs <outDir> && python3 tools/p4c.py <outDir> */
const S = require('./shoot.cjs'); const fs = require('fs');
const OUT = process.argv[2] || '/tmp/p5c'; fs.mkdirSync(OUT, { recursive: true }); for (const f of fs.readdirSync(OUT)) fs.unlinkSync(OUT + '/' + f);
const T = { title: '.onboarding-title', text: '.onboarding-text', skip: '.onboarding-skip', cta: '.onboarding-actions .btn-primary', input: '.onboarding-name-input' };
(async () => {
  for (const theme of ['light', 'dark']) for (const [w, h] of [[390, 844], [1024, 768]]) {
    const { page, close } = await S.open({ theme, w, h, dpr: 2, onboard: false });
    await page.evaluate(() => { showOnboarding(); }); await page.waitForTimeout(2600);
    for (const [k, sel] of Object.entries(T)) { const el = await page.$(sel); if (!el) { console.log('missing', k); continue; } await el.screenshot({ path: `${OUT}/${theme}_${w}__${k}.png` }); }
    await close();
  }
  console.log('shots done', S.errors.length ? S.errors.join('\n') : 'no errors');
})();
