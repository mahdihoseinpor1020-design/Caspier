// End-to-end: the REAL built site (dist/) in a REAL browser (Chromium), the REAL Worker, a REAL local PostgreSQL.
// Only the SMS provider and the AI provider are stand-ins (capture / fake). Run:  tests/run.sh tests/e2e.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { normalizePhone as serverNormalize } from '../worker/worker.mjs'; import { startSite } from './site-server.mjs'; import { setupRoles, resetDb, psql } from './helpers.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dist = path.join(root, 'dist');
const SHOTS = process.env.KS_SHOTS || '';                                  // set to a folder to keep screenshots for a visual check
if (!fs.existsSync(path.join(dist, '_private/app.dat'))) throw new Error('run `node tools/build-site.mjs` first');

let site, browser, ipN = 0;
test.before(async () => { await setupRoles(); await resetDb(); site = await startSite({ dist, env: { ACCESS_MODE: 'open', GATE_MODE: 'off' } })   /* legacy suite: exercises the app's own account UI as a guest. The approval gate is covered by gate.test.mjs + gate-browser.test.mjs */; browser = await chromium.launch(); });
test.after(async () => { await browser.close(); await site.close(); });

async function open({ w = 390, h = 844, theme = 'light', ua, offline = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: w < 700, hasTouch: w < 700, colorScheme: theme, locale: 'fa-IR', timezoneId: 'Asia/Tehran', userAgent: ua, serviceWorkers: 'allow' });
  await ctx.setExtraHTTPHeaders({ 'x-test-ip': '198.51.100.' + (1 + (ipN++ % 250)) });          // every browser context is a different visitor to the per-IP limits
  const page = await ctx.newPage(), errors = [], external = [];
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 }); Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
    window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('request', (r) => { const u = new URL(r.url()); if (!/^(127\.0\.0\.1|localhost)$/.test(u.hostname) && !/^(data|blob):$/.test(u.protocol)) external.push(r.url()); });
  await page.goto(site.url + '/');
  await page.waitForTimeout(1200);
  await page.evaluate(() => { try { finishOnboarding(); } catch (e) {} });
  await page.evaluate((t) => { try { Settings.set('performance', 'full'); Settings.set('theme', t); } catch (e) {} }, theme);
  await page.waitForTimeout(500);
  return { ctx, page, errors, external, close: () => ctx.close() };
}
const outboxFor = async (local) => { const all = await (await fetch(site.url + '/__test/outbox')).json(); return all.filter((x) => x.local === local).pop(); };
async function toProfile(page) { await page.evaluate(() => goto('profile')); await page.waitForSelector('#ph-account:not([hidden])', { timeout: 8000 }); }
async function signIn(page, local = '09123456789', typed = local.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d])) {
  await toProfile(page);
  await page.click('#ph-account button.cs-primary');
  await page.waitForSelector('#csSheet.open .cs-phone-i');
  await page.fill('.cs-phone-i', typed);
  await page.click('#csSheet .cs-btn.primary:not([disabled])');
  await page.waitForSelector('.cs-otp');
  let msg; for (let i = 0; i < 20 && !msg; i++) { msg = await outboxFor(local); if (!msg) await page.waitForTimeout(100); }
  assert.ok(msg, 'the sms provider received a code');
  await page.locator('.cs-otp-i').first().click();
  await page.keyboard.type(msg.code);                                     // auto-advance across boxes, then auto-submit when full
  await page.waitForFunction(() => !document.querySelector('#csSheet.open'), null, { timeout: 8000 });
  return msg;
}
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };

test('E1 the online page loads clean: proxy AI, strict CSP with no violations, no third-party origin, account card offered', async () => {
  const a = await open();
  const csp = await a.page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]').content);
  assert.match(csp, /connect-src 'self' https:\/\/fa\.wikipedia\.org/); assert.ok(!/gapgpt/.test(csp));
  assert.equal(await a.page.evaluate(() => document.documentElement.getAttribute('data-build')), 'online');
  await toProfile(a.page);
  assert.match(await a.page.textContent('#ph-account'), /ورود با شماره‌ی موبایل/);
  assert.deepEqual(await a.page.evaluate(() => window.__csp), [], 'no CSP violation while booting and opening the profile');
  assert.deepEqual(a.errors, []); assert.deepEqual(a.external, [], 'the page contacted nothing but its own server');
  await a.close();
});

test('E2 sign in with Persian digits: code boxes auto-advance, the session survives a reload, cookie is HttpOnly + __Host-', async () => {
  const a = await open();
  const msg = await signIn(a.page);
  assert.equal(msg.local, '09123456789');
  await a.page.waitForFunction(() => /۰۹۱۲•••۶۷۸۹/.test(document.getElementById('ph-account').textContent), null, { timeout: 5000 });
  const ck = (await a.ctx.cookies()).find((c) => c.name === '__Host-sid');
  assert.ok(ck && ck.httpOnly && ck.secure && ck.sameSite === 'Lax' && ck.path === '/', JSON.stringify(ck));
  assert.ok(!(await a.page.evaluate(() => document.cookie)).includes('server'), 'script cannot see the session cookie');
  await a.page.reload(); await a.page.waitForTimeout(900); await toProfile(a.page);
  await a.page.waitForFunction(() => /•••/.test(document.getElementById('ph-account').textContent), null, { timeout: 5000 });
  assert.deepEqual(await a.page.evaluate(() => window.__csp), []); assert.deepEqual(a.errors, []);
  await a.close();
});

test('E3 a wrong code is refused kindly and the boxes reset; the right code then works; resend is on a countdown', async () => {
  const a = await open();
  await toProfile(a.page); await a.page.click('#ph-account button.cs-primary');
  await a.page.fill('.cs-phone-i', '9124445566'); await a.page.click('#csSheet .cs-btn.primary:not([disabled])'); await a.page.waitForSelector('.cs-otp');
  assert.match(await a.page.textContent('.cs-link'), /ارسال دوباره‌ی کد تا/);
  const msg = await outboxFor('09124445566'); const bad = msg.code === '000000' ? '111111' : '000000';
  await a.page.locator('.cs-otp-i').first().click(); await a.page.keyboard.type(bad);
  await a.page.waitForSelector('.cs-err.on'); assert.match(await a.page.textContent('.cs-err'), /کد درست نیست/);
  assert.equal(await a.page.locator('.cs-otp-i.has').count(), 0, 'boxes were cleared');
  await a.page.locator('.cs-otp-i').first().click(); await a.page.keyboard.type(msg.code);
  await a.page.waitForFunction(() => !document.querySelector('#csSheet.open'), null, { timeout: 8000 });
  await a.close();
});

test('E3b pasting the whole code (what an SMS autofill does) fills all boxes and signs in', async () => {
  const a = await open();
  await toProfile(a.page); await a.page.click('#ph-account button.cs-primary');
  await a.page.fill('.cs-phone-i', '+98 912 777 8899'); await a.page.click('#csSheet .cs-btn.primary:not([disabled])'); await a.page.waitForSelector('.cs-otp');
  const msg = await outboxFor('09127778899');
  await a.page.evaluate((code) => { const i = document.querySelector('.cs-otp-i'); i.focus(); const dt = new DataTransfer(); dt.setData('text', code); i.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, msg.code);
  await a.page.waitForFunction(() => !document.querySelector('#csSheet.open'), null, { timeout: 8000 });
  await a.close();
});

test('E4 the coach asks the server (no key in the browser); the persona is the server\'s; the page never contacts a third party', async () => {
  const a = await open(); await signIn(a.page, '09121000004');
  const before = (await (await fetch(site.url + '/__test/ai')).json()).length;
  const out = await a.page.evaluate(async () => { const r = await Agent.askOnline('چرا آسمان آبی است؟', CaspierMemory.forModel()); return r; });
  assert.equal(out.ok, true); assert.match(out.text || out.answer || JSON.stringify(out), /پاسخ آزمایشی از سرور/);
  const calls = await (await fetch(site.url + '/__test/ai')).json();
  assert.equal(calls.length, before + 1); assert.match(calls[calls.length - 1].last, /آسمان/);
  assert.deepEqual(a.external, []); assert.deepEqual(a.errors, []);
  await a.close();
});

test('E5 backup then restore on a "new device": progress and settings come back, and the page reloads onto them', async () => {
  const a = await open(); await signIn(a.page, '09121000005');
  await a.page.evaluate(() => { CaspierStore.kv.setItem('coach_user_name', 'سارا'); CaspierStore.save('tasks', [{ id: crypto.randomUUID(), t: 'مرور فصل ژنتیک', d: false }]); });
  await a.page.click('#ph-account button:has-text("پشتیبان‌گیری")'); await a.page.waitForSelector('.cs-stat');
  await a.page.click('#csSheet .cs-btn.primary'); await a.page.waitForSelector('#csSheet .cs-stat:nth-child(2) small:not(:has-text("هنوز"))', { timeout: 8000 });
  await a.close();
  const b = await open();                                                   // fresh storage = another device; log in to the same account
  await psql(`update public.otp_challenges set created_at = created_at - interval '120 seconds', expires_at = expires_at - interval '120 seconds';`);
  await signIn(b.page, '09121000005');
  assert.notEqual(await b.page.evaluate(() => CaspierStore.kv.getItem('coach_user_name')), 'سارا', 'a fresh device does not have the name yet');
  await b.page.click('#ph-account button:has-text("پشتیبان‌گیری")'); await b.page.waitForSelector('.cs-stat');
  await b.page.click('#csSheet .cs-btn.ghost'); await b.page.click('#csSheet .cs-btn.danger');
  await b.page.waitForNavigation({ timeout: 8000 }).catch(() => {}); await b.page.waitForTimeout(1200);
  assert.equal(await b.page.evaluate(() => CaspierStore.kv.getItem('coach_user_name')), 'سارا');
  assert.match(JSON.stringify(await b.page.evaluate(() => CaspierStore.load('tasks'))), /مرور فصل ژنتیک/);
  assert.deepEqual(b.errors, []); await b.close();
});

test('E6 devices: a second device appears, can be signed out remotely, then logging out here returns to guest', async () => {
  const a = await open(); await signIn(a.page, '09125550001');
  const b = await open({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' });
  await psql(`update public.otp_challenges set created_at = created_at - interval '120 seconds', expires_at = expires_at - interval '120 seconds';`);
  await signIn(b.page, '09125550001');
  await a.page.click('#ph-account button:has-text("دستگاه‌های من")'); await a.page.waitForSelector('.cs-dev');
  assert.equal(await a.page.locator('.cs-dev').count(), 2); assert.equal(await a.page.locator('.cs-badge').count(), 1);
  await a.page.locator('.cs-dev:not(.cur) .cs-mini').click(); await a.page.waitForFunction(() => document.querySelectorAll('.cs-dev').length === 1, null, { timeout: 6000 });
  assert.equal((await b.page.evaluate(() => fetch('/api/me').then((r) => r.status))), 401, 'the other device lost its session');
  await a.page.click('.cs-close'); await a.page.click('#ph-account button:has-text("خروج از این دستگاه")'); await a.page.waitForSelector('.kdlg.open'); await a.page.click('.kdlg.open .btn-primary, .kdlg.open button:has-text("خروج")');
  await a.page.waitForFunction(() => /ورود با شماره/.test(document.getElementById('ph-account').textContent), null, { timeout: 6000 });
  await a.close(); await b.close();
});

test('E7 phone and layout on a small touch screen, light and dark: no sideways scroll, inputs ≥16px, sheet scrolls inside the screen', async () => {
  for (const theme of ['light', 'dark']) {
    const a = await open({ w: 360, h: 640, theme });
    await toProfile(a.page); await shot(a.page, theme + '-card');
    await a.page.click('#ph-account button.cs-primary'); await a.page.waitForSelector('.cs-phone-i');
    /* measure only once the sheet has stopped sliding in (its bottom edge is the same for 6 frames in a row): a fixed 500 ms made this test depend on how busy the machine was */
    await a.page.waitForFunction(() => new Promise((done) => { const sh = document.querySelector('.cs-sheet'); let last = -1, still = 0; const tick = () => { const b = sh.getBoundingClientRect().bottom; still = b === last ? still + 1 : 0; last = b; if (still >= 6) done(true); else requestAnimationFrame(tick); }; tick(); }), null, { timeout: 8000 });
    await shot(a.page, theme + '-login');
    const m = await a.page.evaluate(() => {
      const d = document.documentElement, sh = document.querySelector('.cs-sheet'), i = document.querySelector('.cs-phone-i'), b = document.querySelector('.cs-btn'), r = sh.getBoundingClientRect();
      return { sideways: d.scrollWidth > d.clientWidth, font: parseFloat(getComputedStyle(i).fontSize), btnH: b.getBoundingClientRect().height, fits: r.bottom <= innerHeight + 1 && r.left >= -1 && r.right <= innerWidth + 1, ov: getComputedStyle(sh).overflowY };
    });
    assert.equal(m.sideways, false); assert.ok(m.font >= 16, 'iOS would zoom below 16px: ' + m.font); assert.ok(m.btnH >= 44); assert.equal(m.fits, true); assert.match(m.ov, /auto|scroll/);
    await a.page.fill('.cs-phone-i', theme === 'light' ? '09121234567' : '09121234568'); await a.page.click('#csSheet .cs-btn.primary:not([disabled])'); await a.page.waitForSelector('.cs-otp'); await a.page.waitForTimeout(400); await shot(a.page, theme + '-code');
    const w = await a.page.evaluate(() => [...document.querySelectorAll('.cs-otp-i')].map((x) => x.getBoundingClientRect().width));
    assert.ok(w.length >= 4 && w.every((x) => x >= 36), 'boxes are tappable: ' + w); assert.deepEqual(a.errors, []);
    await a.close();
  }
});

test('E8 the service worker installs, and the app opens offline; /api is never cached', async () => {
  const a = await open();
  await a.page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller || navigator.serviceWorker.ready.then(() => true), null, { timeout: 10000 });
  await a.page.evaluate(() => navigator.serviceWorker.ready); await a.page.reload(); await a.page.waitForTimeout(800);
  assert.ok(await a.page.evaluate(() => !!navigator.serviceWorker.controller), 'page is controlled after a reload');
  const keys = await a.page.evaluate(async () => { const out = []; for (const k of await caches.keys()) { const c = await caches.open(k); for (const r of await c.keys()) out.push(new URL(r.url).pathname); } return out; });
  assert.ok(keys.includes('/') && !keys.some((p) => p.startsWith('/api')), JSON.stringify(keys));
  await a.ctx.setOffline(true); await a.page.reload(); await a.page.waitForTimeout(1500);
  assert.ok(await a.page.evaluate(() => !!document.querySelector('[data-view="home"]')), 'the app shell renders with no network');
  await a.ctx.setOffline(false); await a.close();
});

test('E9 install help: the iPhone path explains Add to Home Screen; the card is hidden once installed (standalone)', async () => {
  const a = await open({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1' });
  await toProfile(a.page); await a.page.click('#ph-account button:has-text("نصب کاسپیر")'); await a.page.waitForSelector('.cs-steps');
  assert.match(await a.page.textContent('.cs-steps'), /Add to Home Screen/); await shot(a.page, 'install');
  await a.close();
});

test('E10 delete account: the account and its cloud copy are gone on the server, the app keeps working as a guest', async () => {
  const a = await open(); await signIn(a.page, '09126660002');
  assert.equal(await psql(`select count(*) from public.users;`) >= '1', true);
  await a.page.click('#ph-account button:has-text("حذف حساب")'); await a.page.waitForSelector('.cs-confirm-i');
  assert.equal(await a.page.locator('#csSheet .cs-btn.danger').isDisabled(), true);
  await a.page.fill('.cs-confirm-i', 'حذف'); await a.page.click('#csSheet .cs-btn.danger');
  await a.page.waitForFunction(() => /ورود با شماره/.test(document.getElementById('ph-account').textContent), null, { timeout: 8000 });
  assert.equal(await psql(`select count(*) from public.users where phone_mask like '0912***0002';`), '0');
  assert.equal(await a.page.evaluate(() => fetch('/api/me?soft=1').then((r) => r.json()).then((j) => j.user)), null); assert.deepEqual(a.errors, []);
  await a.close();
});

test('E11 the phone grammar in the browser and on the server agree on every spelling (so the button never lies)', async () => {
  const corpus = ['09123456789', '9123456789', '+989123456789', '989123456789', '00989123456789', '+98 0912 345 6789', '۰۹۱۲۳۴۵۶۷۸۹', '٠٩١٢٣٤٥٦٧٨٩', '0912-345-6789', '(0912) 345 6789', '0912 345 678', '091234567890', '09523456789', '09993456789', '09903456789', '0912345678a', '', '   ', '021 5555 5555', '+1 415 555 0100', '09123456789\u200f', '0912\u200c3456789', '09912345678', '9912345678', '99123456789', '0098 912 345 6789', '+98(912)3456789'];
  const a = await open();
  const mine = await a.page.evaluate((list) => list.map((s) => { const r = CaspierAccount.normalizePhone(s); return r ? r.local : null; }), corpus);
  const theirs = corpus.map((s) => { const r = serverNormalize(s); return r.ok ? '0' + r.e164.slice(3) : null; });
  assert.deepEqual(mine, theirs, 'client and server disagree: ' + JSON.stringify(corpus.map((s, i) => mine[i] === theirs[i] ? null : [s, mine[i], theirs[i]]).filter(Boolean)));
  await a.close();
});
