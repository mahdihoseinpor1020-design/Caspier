/* contrast audit for the v13 views: element screenshots → p4c.py measures bg-vs-text contrast from real pixels. usage: node tools/p4c.cjs <outDir> */
const S = require('./shoot.cjs'); const fs = require('fs');
const OUT = process.argv[2] || '/tmp/p4c'; fs.mkdirSync(OUT, { recursive: true });
const T = {
  practice: { sectionLabel: '.view.active .section-label', modeTitle: '.mode-card .mode-title', modeDesc: '.mode-card .mode-desc', lockBadge: '.lock-badge' },
  coach: { chipActive: '.coach-chips .chip.active', chipIdle: '.coach-chips .chip:not(.active)', msgAi: '.msg-ai', msgUser: '.msg-user' },
  progress: { eyebrow: '.atlas-eyebrow', h1: '.atlas-lead h1', lead: '.atlas-lead p', statLabel: '.atlas-stats > div:first-child span', nextBtn: '.atlas-next .atlas-button', nextP: '.atlas-next p' },
  profile: { h2: '.ph-card h2', desc: '.ph-desc', segOn: '.ph-seg button[aria-checked="true"]', segOff: '.ph-seg button[aria-checked="false"]', btn: '.ph-btn:not(.ghost):not(.danger)', ghost: '.ph-btn.ghost', sub: '.profile-sub' },
};
(async () => {
  for (const theme of ['light', 'dark']) {
    const { page, close } = await S.open({ theme, w: 390, h: 844 });
    for (const [v, m] of Object.entries(T)) {
      await page.evaluate(n => goto(n), v); await page.waitForTimeout(1300);
      if (v === 'coach') await page.evaluate(() => { const c = document.getElementById('coachMessages'); const d = document.createElement('div'); d.className = 'msg msg-user'; d.textContent = 'یک پیام نمونه از کاربر'; c.appendChild(d); });
      for (const [k, sel] of Object.entries(m)) {
        const el = await page.$(sel); if (!el) { console.log('missing', v, k); continue; }
        await el.scrollIntoViewIfNeeded(); await page.waitForTimeout(250);
        await el.screenshot({ path: `${OUT}/${theme}__${v}__${k}.png` });
      }
    }
    await close();
  }
  console.log('shots done', S.errors.length ? S.errors.join('\n') : 'no errors');
})();
