const { chromium } = require('/opt/npm-tools/node_modules/playwright'); const fs = require('fs');
const html = fs.readFileSync('/home/claude/build/app.built.html', 'utf8');
const med = (u) => ['member','pioneer','explorer','companion','bright','star'].map(id => ({ id, unlocked: u.includes(id), hint: 'یه دوست دیگه بیار' }));
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await b.newContext({ viewport: { width: 390, height: 1250 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'fa-IR' }); const p = await ctx.newPage();
  p.on('pageerror', e => console.log('PAGEERROR:', e.message)); p.on('console', m => { if (m.type() === 'error') console.log('console.error:', m.text()); });
  await p.route('https://casper.test/app*', r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
  await p.route('https://casper.test/api/me', r => r.fulfill({ json: { name: 'سارا', status: 'verified', position: 12, total: 350, referrals: 1, joined: '2026-11-18T10:00:00Z', next: 5, medals: med(['member','pioneer','explorer']), invite: { revealed: false } } }));
  await p.goto('https://casper.test/app#tgWebAppData=x'); await p.waitForTimeout(6000);
  await p.screenshot({ path: '/home/claude/build/s_full.png' });
  await p.locator('.mt').nth(3).tap(); await p.waitForTimeout(2500);
  await p.screenshot({ path: '/home/claude/build/s_sheet.png' });
  await b.close();
})();
