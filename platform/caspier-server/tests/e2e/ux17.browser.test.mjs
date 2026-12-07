// v17 in a REAL Chromium, phone-sized (390×844, touch, RTL), under the build's real CSP, against tests/e2e/fake-platform.mjs:
//   U1 minimal screens (one primary action, secondary parts behind «بیشتر», ≥ 44 px, no horizontal scroll)
//   U2 the first-run guide (spotlight + Persian tip, next/skip/Esc, once per section, kept on the server, «دیدن دوباره‌ی راهنما»)
//   U3 chats kept on the server (a fresh device gets them; delete reaches the server)
//   U4 two accounts on one phone never see each other's chats (local copy wiped on switch, each gets their own back)
//   U5 before the chats SQL is run the app keeps working with chats on the device
//   U6 the official Caspier logo is on the home screen: visible, non-zero size, inside the screen, no layout shift, still under reduced
//      motion, black tile/white eye on light and white tile/dark eye on dark, never filtered
// Imported by platform-ui.browser.test.mjs so the CI e2e job runs it; also runs alone: node --test tests/e2e/ux17.browser.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startFakePlatform } from './fake-platform.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let chromium = null;
for (const base of [import.meta.url, path.join(here, '../../'), (process.env.PLAYWRIGHT_DIR || '/tmp/pwq') + '/']) {
  try { ({ chromium } = createRequire(base.startsWith('file:') ? base : base + 'x.js')('playwright')); break; } catch (e) { /* next */ }
}
const DIST_OK = fs.existsSync(path.join(here, '../../dist/_private/app.dat'));
const skip = !chromium ? 'playwright not installed' : !DIST_OK ? 'dist/ not built (node tools/build-site.mjs)' : false;
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'fa-IR', serviceWorkers: 'block' };

let browser;
test.before(async () => { if (!skip) browser = await chromium.launch(); });
test.after(async () => { if (browser) await browser.close(); });

async function until(page, fn, ms = 10000, arg) {
  const end = Date.now() + ms;
  for (;;) {
    let ok = false;
    try { ok = await page.evaluate(fn, arg); } catch (e) { if (!/context was destroyed|navigation|Target closed/i.test(e.message)) throw e; }
    if (ok) return; if (Date.now() > end) throw new Error('timeout: ' + fn); await new Promise((r) => setTimeout(r, 60));
  }
}
async function waitCall(p, pred, ms = 8000) { const end = Date.now() + ms; while (!p.calls.some(pred)) { if (Date.now() > end) throw new Error('no such call'); await new Promise((r) => setTimeout(r, 60)); } }
async function open(p, { ctx = null, ctxOpts = {} } = {}) {
  ctx = ctx || await browser.newContext({ ...PHONE, ...ctxOpts });
  p.state.signedIn = true; await ctx.addCookies([{ name: p.SESSION, value: '1', url: p.url }]);
  const page = await ctx.newPage(), errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy|Trusted ?Type|violat/i.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(p.url + '/');
  await page.waitForSelector('#onboarding', { state: 'attached', timeout: 10000 });
  await page.evaluate(() => { if (document.querySelector('#onboarding.open')) window.finishOnboarding(); });
  await until(page, () => !document.querySelector('#onboarding.open'), 5000);
  return { ctx, page, errors };
}
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const shown = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e) return false; const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);

test('U1 minimal screens: one primary action per screen, the rest behind «بیشتر» (48 px), nothing removed, no horizontal scroll', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await until(page, () => window.UxMore && window.UxMore.groups.length === 3, 8000);
  /* home: the composer leads; shortcuts and today's numbers wait behind «ابزارهای بیشتر» */
  assert.equal(await shown(page, '#homeComposerInput'), true);
  assert.equal(await shown(page, '.starter-grid'), false, 'shortcuts tucked');
  assert.equal(await shown(page, '.home-orb'), true, 'the Caspier mark stays on home (U6 checks it in detail)');
  const btn = page.locator('.mx-more-btn[data-mx="home"]');
  assert.equal(await btn.getAttribute('aria-expanded'), 'false');
  assert.ok((await btn.boundingBox()).height >= 44);
  await btn.click();
  assert.equal(await btn.getAttribute('aria-expanded'), 'true');
  assert.equal(await shown(page, '.starter-grid'), true, 'nothing removed: one tap away');
  assert.equal(await page.locator('.starter-grid > .starter-card:not(.tt-card):not(.kp-card)').count(), 5, 'the five shortcuts (the tutor and planner cards are added on their own)');
  assert.ok(await noHScroll(page) <= 1);
  /* practice: smart practice + the timed exam stay; the other modes are one tap away */
  await page.evaluate(() => window.goto('practice'));
  assert.equal(await shown(page, '[data-view="practice"] .mode-card.featured'), true);
  assert.equal(await shown(page, '#examSimCard'), true);
  assert.equal(await page.locator('[data-view="practice"] .mode-card').count(), 7, 'all seven modes still exist');
  assert.equal(await page.locator('#mx-practice .mode-card').count(), 5);
  assert.equal(await shown(page, '#mx-practice'), false);
  await page.locator('.mx-more-btn[data-mx="practice"]').click();
  assert.equal(await shown(page, '#mx-practice .mode-card'), true);
  assert.ok(await noHScroll(page) <= 1);
  /* progress: summary + next step; the charts behind «جزئیات بیشتر» — and the assistant can still point at them */
  await page.evaluate(() => window.goto('progress'));
  assert.equal(await shown(page, '.atlas-trend'), false);
  assert.equal(await page.evaluate(() => window.UxMore.reveal('.atlas-trend')), true);
  assert.equal(await shown(page, '.atlas-trend'), true);
  assert.ok(await noHScroll(page) <= 1);
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('U2 first-run guide: spotlight + «اینو بزن تا …», next / skip / Esc, once per section, saved on the server, replay from the profile', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved', tour: true });
  const { ctx, page, errors } = await open(p, { ctxOpts: { reducedMotion: 'reduce' } });
  await page.waitForSelector('.ctour', { timeout: 10000 });
  assert.equal(await page.locator('.ctour').getAttribute('role'), 'dialog');
  assert.equal(await page.evaluate(() => document.querySelector('.ctour').classList.contains('is-still')), true, 'reduced motion respected');
  assert.match(await page.locator('#ctourText').innerText(), /بنویس/);
  assert.match(await page.locator('#ctourCount').innerText(), /^۱ از [۰-۹]+$/);
  /* the lit box sits on the composer */
  const hole = await page.locator('.ctour-hole').boundingBox(), target = await page.locator('#homeComposerInput').boundingBox();
  assert.ok(hole.x <= target.x + 1 && hole.y <= target.y + 1 && hole.x + hole.width >= target.x + target.width - 1, 'spotlight covers the composer');
  for (const b of await page.locator('.ctour-btn').all()) assert.ok((await b.boundingBox()).height >= 44);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('ctour-next')), true, 'focus on «بعدی»');
  assert.match(await page.locator('#ctourText').innerText(), /[آ-ی]/);
  assert.ok(await noHScroll(page) <= 1);
  /* walk to the end */
  for (let i = 0; i < 8 && await page.locator('.ctour').count(); i++) await page.locator('.ctour-next').click();
  assert.equal(await page.locator('.ctour').count(), 0);
  await waitCall(p, (c) => c.path === '/api/learn/ui' && c.method === 'POST' && c.body && c.body.tourDone === 'home');
  assert.deepEqual(p.state.S.ui.tour.done, ['home']);
  /* another section: its own tour the first time; Esc skips it (and counts as seen) */
  await page.evaluate(() => window.goto('coach'));
  await page.waitForSelector('.ctour', { timeout: 6000 });
  assert.match(await page.locator('#ctourText').innerText(), /سؤالت|بنویس/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.ctour').count(), 0);
  await waitCall(p, (c) => c.body && c.body.tourDone === 'coach');
  /* seen sections stay quiet, also after a reload (the server remembers) */
  await page.evaluate(() => window.goto('home'));
  await page.waitForTimeout(1600);
  assert.equal(await page.locator('.ctour').count(), 0);
  /* «دیدن دوباره‌ی راهنما» in the profile clears it and starts again */
  await page.evaluate(() => window.goto('profile'));
  await page.waitForSelector('.ctour', { timeout: 6000 });                     /* profile's own first-time tour */
  await page.locator('.ctour-skip').click();
  const replay = page.locator('#ph-guide button');
  await replay.scrollIntoViewIfNeeded();
  assert.ok((await replay.boundingBox()).height >= 44);
  await replay.click();
  await waitCall(p, (c) => c.body && c.body.tourReset === true);
  await page.waitForSelector('.ctour', { timeout: 6000 });
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'home');
  assert.match(await page.locator('#ctourCount').innerText(), /^۱ از/);
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('U3 chats are kept on the server: a fresh device gets them, a deleted chat is deleted there too', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const a = await open(p);
  await a.page.evaluate(() => window.goto('coach'));
  await a.page.locator('#coachTextInput').fill('میتوکندری چیه؟');
  await a.page.locator('[data-on-click="sendCoachMessage()"]').click();
  await waitCall(p, (c) => c.method === 'PUT' && /^\/api\/chats\/[0-9a-f-]{36}$/.test(c.path), 12000);
  const saved = [...p.state.chats.A.values()];
  assert.equal(saved.length, 1); assert.equal(saved[0].m[0].t, 'میتوکندری چیه؟');
  assert.equal(p.state.chats.B.size, 0, 'nothing went to the other account');
  await a.ctx.close();
  /* another phone, same account: the conversation is there */
  const b = await open(p);
  await until(b.page, () => window.CaspierMemory.list().some((t) => /میتوکندری/.test(t.title)), 10000);
  await b.page.evaluate(() => window.goto('coach'));
  await b.page.locator('[data-act="coach-history"]').first().click();
  await b.page.waitForSelector('#histModal.open');
  assert.match(await b.page.locator('#histBody').innerText(), /میتوکندری/);
  assert.match(await b.page.locator('#histBody .hist-foot').innerText(), /حساب خودت/);
  await b.page.locator('.hist-del').first().click();
  await b.page.locator('.kdlg .btn-primary, .kdlg button:has-text("حذف کن")').first().click();
  await waitCall(p, (c) => c.method === 'DELETE' && /^\/api\/chats\/[0-9a-f-]{36}$/.test(c.path));
  assert.equal(p.state.chats.A.size, 0);
  assert.deepEqual(b.errors, []);
  await b.ctx.close(); await p.close();
});

test('U4 two accounts on one phone: B never sees A\'s chats (the device copy is wiped on the switch); A gets them back from the server', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await page.evaluate(() => { window.CaspierMemory.add('u', 'راز نفر اول دربارهٔ ژنتیک'); window.CaspierMemory.add('a', 'جواب'); window.CaspierMemory.flush(); });
  await waitCall(p, (c) => c.method === 'PUT', 8000);
  /* let A's debounced push (~1.5 s) settle: the fake switches accounts globally, so a push still in flight would be filed under B */
  await page.waitForTimeout(2200);
  /* the same phone (same cookies jar / webview), now the other Telegram account */
  p.state.account = 'B';
  await page.reload();
  await until(page, () => window.CaspierStore && window.CaspierStore.load('owner') === 'bbbbbbbbbbbb', 15000);
  await until(page, () => window.CaspierMemory && window.CaspierMemory.ready, 5000);
  assert.equal(await page.evaluate(() => window.CaspierMemory.list().length), 0, 'B starts with no chats');
  const leak = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)).join('\n'));
  assert.ok(!/راز نفر اول/.test(leak), 'A\'s text is not on the device any more');
  assert.equal(p.state.chats.B.size, 0, 'nothing of A pushed into B on the server');
  /* back to A: the chats come from the server */
  p.state.account = 'A';
  await page.reload();
  await until(page, () => window.CaspierStore && window.CaspierStore.load('owner') === 'aaaaaaaaaaaa', 15000);
  await until(page, () => window.CaspierMemory && window.CaspierMemory.list().some((t) => /راز نفر اول/.test(t.title)), 10000);
  assert.deepEqual(errors.filter((e) => !/net::ERR_ABORTED/.test(e)), []);
  await ctx.close(); await p.close();
});

test('U5 before the chats SQL is run: chatting works, chats stay on the device, no errors', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved', noChats: true });
  const { ctx, page, errors } = await open(p);
  await until(page, () => window.ChatSync && window.ChatSync.state === 'off', 8000);
  await page.evaluate(() => window.goto('coach'));
  await page.locator('#coachTextInput').fill('فتوسنتز چیه؟');
  await page.locator('[data-on-click="sendCoachMessage()"]').click();
  await until(page, () => window.CaspierMemory.list().length === 1, 8000);
  await page.locator('[data-act="coach-history"]').first().click();
  await page.waitForSelector('#histModal.open');
  assert.match(await page.locator('#histBody .hist-foot').innerText(), /همین دستگاه/);
  assert.deepEqual(errors.filter((e) => !/503/.test(e)), []);
  await ctx.close(); await p.close();
});

/* regression (fix/home-logo): #31's minimal home hid .home-orb, which on a phone is the ONLY Caspier mark (the rail brand is desktop-only) */
async function homeMark(page) {
  return page.evaluate(() => {
    const o = document.querySelector('#view-home .home-orb') || document.querySelector('.home-orb');
    if (!o) return null;
    const b = o.getBoundingClientRect(), cs = getComputedStyle(o), c = o.querySelector('svg.cs-logo');   /* the official logo (logo.js), drawn as an inline SVG */
    const cb = c ? c.getBoundingClientRect() : { width: 0, height: 0 };
    return { w: b.width, h: b.height, left: b.left, right: b.right, top: b.top, display: cs.display, vis: cs.visibility, op: +cs.opacity,
      mounted: !!c, cw: cb.width, ch: cb.height, vw: document.documentElement.clientWidth };
  });
}
test('U6 home logo: the Caspier mark renders on the first/home screen (visible, non-zero, inside 390 px, no layout shift; still under reduced motion)', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const { ctx, page, errors } = await open(p, { ctxOpts: { reducedMotion } });
    await until(page, () => !!document.querySelector('.home-orb svg.cs-logo') && !!window.CaspierLogo, 8000);
    const greetTop0 = await page.evaluate(() => { let e = document.querySelector('#homeGreeting'), y = 0; while (e) { y += e.offsetTop; e = e.offsetParent; } return y; })   /* layout position (transforms of the entrance excluded) */;
    await page.waitForTimeout(900);   /* entrance done */
    const m = await homeMark(page);
    assert.ok(m, 'home has the mark container');
    assert.notEqual(m.display, 'none', reducedMotion + ': not display:none');
    assert.notEqual(m.vis, 'hidden');
    assert.ok(m.op > 0.9, reducedMotion + ': fully opaque after entrance, got ' + m.op);
    assert.ok(m.w >= 40 && m.h >= 40, reducedMotion + ': non-zero size ' + m.w + 'x' + m.h);
    assert.ok(Math.abs(m.w - m.h) < 1, 'the box is square and reserved before the mark paints (aspect-ratio)');
    assert.ok(m.mounted && m.cw > 0 && m.ch > 0, reducedMotion + ': the logo host is mounted with size ' + m.cw + 'x' + m.ch);
    assert.ok(m.left >= 0 && m.right <= m.vw + 0.5, 'inside the screen');
    assert.ok(await noHScroll(page) <= 1, 'no horizontal scroll');
    const greetTop1 = await page.evaluate(() => { let e = document.querySelector('#homeGreeting'), y = 0; while (e) { y += e.offsetTop; e = e.offsetParent; } return y; })   /* layout position (transforms of the entrance excluded) */;
    assert.ok(Math.abs(greetTop1 - greetTop0) < 1, 'no layout shift under the mark: ' + greetTop0 + ' → ' + greetTop1);
    /* the official mark in light AND dark: black tile / light eye, then light tile / dark eye; the rail mark is the same logo */
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(500);   /* the app's colour transition */
      const c = await page.evaluate((t) => {
        const sv = document.querySelector('.home-orb svg.cs-logo'), tile = sv && sv.querySelector('rect'), eye = sv && sv.querySelector('.cs-logo-eye');
        const lum = (col) => { const m = String(col).match(/\d+(\.\d+)?/g) || [0, 0, 0]; return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255; };
        return { tile: tile ? lum(getComputedStyle(tile).fill) : -1, eye: eye ? lum(getComputedStyle(eye).fill) : -1, filter: sv ? getComputedStyle(sv).filter : '',
          vb: sv && sv.getAttribute('viewBox'), paths: sv ? [...sv.querySelectorAll('path')].map((x) => x.getAttribute('d')) : [],
          rail: [...document.querySelectorAll('.brand-mark svg.cs-logo')].length };
      }, theme);
      assert.equal(c.vb, '215 243 482 467', 'the official geometry');
      assert.equal(c.paths.length, 2, 'upper + lower lens');
      assert.equal(c.filter, 'none', theme + ': the logo is never filtered/tinted');
      if (theme === 'light') assert.ok(c.tile < 0.1 && c.eye > 0.9, 'light: black tile, white eye ' + JSON.stringify(c));
      else assert.ok(c.tile > 0.9 && c.eye < 0.1, 'dark: white tile, dark eye ' + JSON.stringify(c));
      assert.ok(c.rail >= 1, 'the rail brand mark is the same official logo');
      assert.ok(await noHScroll(page) <= 1, theme + ': no horizontal scroll at 390 px');
    }
    if (reducedMotion === 'reduce') {
      const anim = await page.evaluate(() => { const l = document.querySelector('.home-orb > .cs-loader'); return l ? getComputedStyle(l).animationName : 'none'; });
      assert.equal(anim, 'none', 'no entrance animation under reduced motion');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  await p.close();
});
