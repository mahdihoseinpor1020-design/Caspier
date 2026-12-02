/* tools/shoot.cjs — visual QA harness for Caspier (Playwright/Chromium preinstalled in the sandbox).
   Usage (library):  const S = require('./shoot.cjs'); const {page, close} = await S.open({theme:'dark'});
   Usage (CLI):      node tools/shoot.cjs <outDir> [light|dark|auto] [standalone.html]
   - Opens the standalone build with a phone viewport, dismisses onboarding, waits for data.
   - Collects page errors / console errors in S.errors so a run can assert "zero errors". */
const { chromium } = require('playwright');
const path = require('path');
const FILE = path.resolve(__dirname, '../caspier-v12-standalone.html');
const errors = [];

async function open(o = {}) {
  const { theme = 'light', w = 390, h = 844, dpr = 2, file = FILE, onboard = true, reduceMotion = false, scheme, perf = 'full' } = o;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: w < 700, hasTouch: w < 700,
    colorScheme: scheme || (theme === 'dark' ? 'dark' : 'light'),
    reducedMotion: reduceMotion ? 'reduce' : 'no-preference', locale: 'fa-IR', timezoneId: 'Asia/Tehran',
  });
  const page = await ctx.newPage();
  /* the sandbox is a weak, GPU-less machine: pretend to be a capable phone so the governor does not drop to lite */
  if (perf === 'full') await page.addInitScript(() => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
    Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
  });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto('file://' + file);
  await page.waitForTimeout(1800);
  if (onboard) {
    await page.evaluate(() => { try { if (typeof finishOnboarding === 'function') finishOnboarding(); } catch (e) {} });
    await page.waitForTimeout(500);
  }
  if (perf === 'full') await page.evaluate(() => { try { Settings.set('performance', 'full'); } catch (e) {} });
  /* software rendering makes the logo's fps meter demote it to 'low' (no ring / voice ring) — re-pin 'high' every 0.9s (demotion needs 3s of slow frames) for QA */
  if (perf === 'full') await page.evaluate(() => { try { CaspierMark.setQuality('high'); setInterval(() => { try { CaspierMark.setQuality('high'); } catch (e) {} }, 900); } catch (e) {} });
  if (theme === 'dark' || theme === 'light') {
    await page.evaluate(t => { try { Settings.set('theme', t); } catch (e) {} }, theme);
  }
  await page.waitForTimeout(900);
  return { page, browser, ctx, close: () => browser.close() };
}
module.exports = { open, errors, FILE };

if (require.main === module) {
  (async () => {
    const out = process.argv[2] || '.', theme = process.argv[3] || 'light', file = process.argv[4] || FILE;
    const fs = require('fs'); fs.mkdirSync(out, { recursive: true });
    const { page, close } = await open({ theme, file });
    for (const v of ['home', 'practice', 'coach', 'progress', 'profile']) {
      await page.evaluate(n => goto(n), v);
      await page.waitForTimeout(900);
      await page.screenshot({ path: `${out}/${theme}_${v}.png` });
    }
    console.log('errors:', errors.length ? errors.join('\n') : 'none');
    await close();
  })();
}
