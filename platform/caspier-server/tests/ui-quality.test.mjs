// The REAL built app (dist/) in a REAL phone-sized browser, signed in through the Telegram Mini App path, against the REAL Worker
// and a REAL local PostgreSQL (live bot schema + platform + learning). Needs Playwright + Chromium. Run:
//   tests/run.sh tests/ui-quality.test.mjs        (KS_SHOTS=/some/folder keeps a screenshot of every screen at every width)
// What must hold on every main screen at 360 / 390 / 412 px: no horizontal scroll, no console / CSP errors, no invented numbers
// for a learner who has not studied yet (honest empty states), and the same numbers the server holds once they have.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startSite } from './site-server.mjs';
import { setupRoles, psql } from './helpers.mjs';
import { TG_ENV, initData, makeFakeTelegram } from './tg-helpers.mjs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch (e) { try { ({ chromium } = createRequire('/tmp/pwq/')('playwright')); } catch (e2) { chromium = null; } }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dist = path.join(root, 'dist');
const SHOTS = process.env.KS_SHOTS || '';
const skip = !chromium || !fs.existsSync(path.join(dist, '_private/app.dat')) ? 'needs Playwright and a built dist/ (node tools/build-site.mjs)' : false;
const U = 760001;
let site, browser;

test.before(async () => {
  if (skip) return;
  await setupRoles();
  await psql(`truncate public.casper_members cascade; delete from public.casper_kv where key = 'main_app_release_mode';
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.tg_links, public.panels restart identity cascade;
    insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage)
      values ('${U}', 'verified', now() - interval '3 days', now(), true, 'admitted');`);
  const tg = makeFakeTelegram();
  site = await startSite({ dist, env: { ...TG_ENV }, deps: { fetch: tg.fetch } });
  browser = await chromium.launch();
});
test.after(async () => { if (browser) await browser.close(); if (site) await site.close(); });

export async function openApp(w, { tgWebApp = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'fa-IR', timezoneId: 'Asia/Tehran' });
  const r = await ctx.request.post(site.url + '/api/auth/tg/webapp', { data: { initData: initData({ id: U }) }, headers: { origin: site.url } });
  assert.equal(r.status(), 200, 'webapp sign-in');
  const page = await ctx.newPage(), errors = [];
  await page.addInitScript((tgw) => {
    window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
    window.__tgEv = [];
    if (tgw) window.TelegramWebviewProxy = { postEvent(name, data) { window.__tgEv.push(name + ' ' + (data || '')); } };
  }, tgWebApp);
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(site.url + '/' + (tgWebApp ? '#tgWebAppData=' + encodeURIComponent(initData({ id: U })) + '&tgWebAppPlatform=ios&tgWebAppVersion=8.0' : ''));
  await page.waitForTimeout(1500);
  await page.evaluate(() => { try { finishOnboarding(); } catch (e) {} });
  await page.waitForTimeout(400);
  return { ctx, page, errors };
}
const overflow = (page) => page.evaluate(() => {
  const se = document.scrollingElement, vw = document.documentElement.clientWidth, wide = [];
  window.scrollTo(-9999, 0); const sx0 = window.scrollX; window.scrollTo(9999, 0); const sx1 = window.scrollX; window.scrollTo(0, 0);
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
    const b = el.getBoundingClientRect(); if (b.width && (b.right > vw + 1 || b.left < -1) && !el.closest('[data-scroll-x], .hscroll, svg, .tools-tabs, .coach-chips')) wide.push((el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]) + ' ' + Math.round(b.left) + '..' + Math.round(b.right));
  }
  /* the views own their scroll: none of them may move sideways (the home glow once made .view-scroll pan 94 px) */
  const panes = [];
  for (const el of document.querySelectorAll('.view.active .view-scroll, .view.active #coachMessages')) {
    el.scrollLeft = -9999; const a = el.scrollLeft; el.scrollLeft = 9999; const b = el.scrollLeft; el.scrollLeft = 0;
    if (a !== b) panes.push((el.id || el.className) + ' pans ' + a + '..' + b);
  }
  return { scrollWidth: se.scrollWidth, clientWidth: se.clientWidth, bodySW: document.body.scrollWidth, moved: sx1 !== sx0 || panes.length > 0, wide: panes.concat(wide).slice(0, 8) };
});
const SCREENS = ['home', 'practice', 'coach', 'progress', 'profile'];

test('UQ1 no horizontal scroll on any main screen at 360/390/412 px (plain browser and Telegram Mini App)', { skip }, async () => {
  for (const tgWebApp of [false, true]) for (const w of [360, 390, 412]) {
    const { ctx, page, errors } = await openApp(w, { tgWebApp });
    for (const s of SCREENS) {
      await page.evaluate((v) => goto(v), s); await page.waitForTimeout(700);
      const o = await overflow(page);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${tgWebApp ? 'tg' : 'web'}-${w}-${s}.png`) }); }
      assert.ok(o.scrollWidth <= o.clientWidth && !o.moved, `${w}px ${s}${tgWebApp ? ' (tg)' : ''}: scrollWidth ${o.scrollWidth} > ${o.clientWidth}; wide: ${o.wide.join(', ')}`);
    }
    assert.deepEqual(await page.evaluate(() => window.__csp), [], 'CSP violations');
    assert.deepEqual(errors, [], `console errors at ${w}px`);
    if (tgWebApp) {
      const ev = await page.evaluate(() => window.__tgEv.join('\n'));
      assert.match(ev, /web_app_expand/); assert.match(ev, /web_app_setup_swipe_behavior \{"allow_vertical_swipe":false\}/); assert.match(ev, /web_app_request_safe_area/);
      /* Telegram reports its safe area: the top bar moves down by it */
      const before = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.topbar')).paddingTop));
      await page.evaluate(() => Telegram.WebView.receiveEvent('safe_area_changed', { top: 30, bottom: 20, left: 0, right: 0 })); await page.waitForTimeout(500);
      const after = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.topbar')).paddingTop));
      assert.ok(after >= before + 29, 'safe area applied: ' + before + ' -> ' + after);
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-tg')), '1');
    }
    await ctx.close();
  }
});
