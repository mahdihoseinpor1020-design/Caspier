/* race + loop-safety check for the word reveal */
const S = require('./shoot.cjs');
(async () => {
  const a = await S.open({ theme: 'light' });
  const p = a.page;
  await p.evaluate(() => openAskPop('x'));
  await p.waitForTimeout(500);
  const sample = async (label) => console.log(label, JSON.stringify(await p.evaluate(() => ({ spans: document.querySelectorAll('.k-w').length, busy: document.getElementById('apCard').getAttribute('aria-busy'), len: document.getElementById('apCard').textContent.length }))));
  await p.fill('#apInput', 'فتوسنتز چیه؟'); await p.keyboard.press('Enter'); await p.waitForTimeout(250); await sample('q1 mid');
  await p.fill('#apInput', 'میتوکندری چیه؟'); await p.keyboard.press('Enter'); await p.waitForTimeout(250); await sample('q2 mid (during q1 reveal)');
  for (const t of [1500, 2000, 2500]) { await p.waitForTimeout(t); await sample('t+' + t); }
  console.log('errors:', S.errors.length ? S.errors.join('\n') : 'none');
  await a.close();
})();
