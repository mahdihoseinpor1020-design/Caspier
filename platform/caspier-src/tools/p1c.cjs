const S = require('./shoot.cjs'); const fs = require('fs');
(async () => {
  const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
  // lite
  let a = await S.open({ theme: 'dark', perf: 'lite' });
  await a.page.evaluate(() => { Settings.set('performance', 'lite'); goto('home'); }); await a.page.waitForTimeout(1200);
  console.log('lite attr', await a.page.evaluate(() => document.documentElement.getAttribute('data-perf')));
  await a.page.screenshot({ path: `${out}/lite_dark_home.png` });
  await a.page.evaluate(() => openAskPop('فتوسنتز چیه؟')); await a.page.waitForTimeout(600);
  await a.page.fill('#apInput', 'فتوسنتز چیه؟'); await a.page.keyboard.press('Enter'); await a.page.waitForTimeout(2200);
  console.log('lite spans left', await a.page.evaluate(() => document.querySelectorAll('.k-w').length));
  await a.page.screenshot({ path: `${out}/lite_dark_ask.png` });
  await a.close();
  // motion still
  a = await S.open({ theme: 'light' });
  await a.page.evaluate(() => { Settings.set('motion', 'still'); goto('home'); }); await a.page.waitForTimeout(900);
  await a.page.evaluate(() => openAskPop('x')); await a.page.fill('#apInput', 'فتوسنتز چیه؟'); await a.page.keyboard.press('Enter'); await a.page.waitForTimeout(300);
  console.log('still: spans during answer', await a.page.evaluate(() => document.querySelectorAll('.k-w').length), 'motion-still', await a.page.evaluate(() => document.body.classList.contains('motion-still')));
  await a.close();
  // small phone + after-reveal DOM restore
  a = await S.open({ theme: 'light', w: 320, h: 640 });
  await a.page.evaluate(() => goto('home')); await a.page.waitForTimeout(1200);
  await a.page.screenshot({ path: `${out}/small_home.png` });
  await a.page.evaluate(() => openAskPop('x')); await a.page.fill('#apInput', 'فتوسنتز چیه؟'); await a.page.keyboard.press('Enter');
  await a.page.waitForTimeout(300);
  const mid = await a.page.evaluate(() => ({ spans: document.querySelectorAll('#apCard .k-w').length, busy: document.getElementById('apCard').getAttribute('aria-busy') }));
  await a.page.waitForTimeout(3500);
  const end = await a.page.evaluate(() => ({ spans: document.querySelectorAll('.k-w').length, busy: document.getElementById('apCard').getAttribute('aria-busy'), after: document.querySelectorAll('.k-after').length, text: document.getElementById('apCard').textContent.length }));
  console.log('reveal mid', JSON.stringify(mid), 'end', JSON.stringify(end));
  await a.page.screenshot({ path: `${out}/small_ask.png` });
  await a.close();
  console.log('errors:', S.errors.length ? S.errors.join('\n') : 'none');
})();
