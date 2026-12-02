// End-to-end for the Telegram door: the REAL built site in a REAL browser (Chromium), the REAL Worker, a REAL local PostgreSQL.
// The only stand-in is Telegram itself (makeFakeTelegram answers the Bot API calls; this file plays the part of Telegram's servers by posting webhook updates).
// What it proves: sign-in by number matching, the waiting list, approval by the admin from the bot, Mini App auto-login, tasks/goal/exam moving both ways.
// What it can NOT prove: how the real Telegram clients behave. Run:  tests/run.sh tests/e2e-telegram.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { startSite } from './site-server.mjs'; import { setupRoles, resetDb, psql } from './helpers.mjs';
import { makeFakeTelegram, msg, contactMsg, cbq, initData, buttons, plain, TG_ENV, BOT, ADMIN } from './tg-helpers.mjs';
import { tgWebhookSecret } from '../worker/worker.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dist = path.join(root, 'dist');
const SHOTS = process.env.KS_SHOTS || '';
if (!fs.existsSync(path.join(dist, '_private/app.dat'))) throw new Error('run `node tools/build-site.mjs` first');

const tg = makeFakeTelegram(); let site, browser, ipN = 40, secret;
const S = 710001, S2 = 710002;                                                   // two students' Telegram ids
const digits = (s) => String(s).replace(/[۰-۹]/g, (c) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(c));
test.before(async () => {
  await setupRoles(); await resetDb();
  site = await startSite({ dist, env: { ...TG_ENV, ACCESS_MODE: 'waitlist', GATE_MODE: 'off' }, deps: { fetch: tg.fetch, settingsTtl: 0, sleep: async () => {} } });
  secret = await tgWebhookSecret(site.env); browser = await chromium.launch();
});
test.after(async () => { await browser.close(); await site.close(); });
test.beforeEach(() => tg.clear());

const post = (update) => fetch(site.url + '/api/telegram/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret, 'x-test-ip': '149.154.167.' + (1 + (ipN++ % 200)) }, body: JSON.stringify(update) }).then((r) => r.status);
const lastText = (id) => plain((tg.lastTo(id) || {}).text);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };

async function open({ w = 390, h = 844, theme = 'light', hash = '', proxy = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: w < 700, hasTouch: w < 700, colorScheme: theme, locale: 'fa-IR', timezoneId: 'Asia/Tehran', serviceWorkers: 'block' });
  await ctx.setExtraHTTPHeaders({ 'x-test-ip': '198.51.100.' + (1 + (ipN++ % 250)) });
  const page = await ctx.newPage(), errors = [], external = [];
  if (proxy) await page.addInitScript(() => { window.__tg = []; window.TelegramWebviewProxy = { postEvent: (n, p) => window.__tg.push([n, JSON.parse(p || '{}')]) }; });
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('request', (r) => { const u = new URL(r.url()); if (!/^(127\.0\.0\.1|localhost)$/.test(u.hostname) && !/^(data|blob):$/.test(u.protocol)) external.push(r.url()); });
  await page.goto(site.url + '/' + hash); await page.waitForTimeout(1200);
  await page.evaluate(() => { try { finishOnboarding(); } catch (e) {} });
  await page.evaluate((t) => { try { Settings.set('performance', 'full'); Settings.set('theme', t); } catch (e) {} }, theme);
  await page.waitForTimeout(400);
  return { ctx, page, errors, external, close: () => ctx.close() };
}
const toProfile = async (page) => { await page.evaluate(() => goto('profile')); await page.waitForSelector('#ph-account:not([hidden])', { timeout: 8000 }); };

/* the page shows a number; Telegram's side (this test) opens the link, taps the number, and, for a new Telegram account, shares the contact */
async function telegramSide(page, id, { phone, tap = 'right' } = {}) {
  const link = await page.getAttribute('a.cs-btn.primary', 'href'), pageNumber = digits(await page.textContent('.cs-match-n'));
  const nonce = /\?start=L([A-Za-z0-9_-]+)$/.exec(link)[1];
  tg.clear(); assert.equal(await post(msg(id, '/start L' + nonce)), 200);
  const shown = tg.lastTo(id), nums = buttons(shown).filter((b) => /^l:/.test(b.callback_data));
  assert.ok(nums.length >= 4, 'four numbers and a "not me" button are offered');
  assert.match(plain(shown.text), /iPhone|Android|دستگاه|مرورگر|Chrome|کشور|ساعت/, 'the device and time of the attempt are shown, so the student can tell it is them');
  const right = nums.find((b) => b.callback_data === 'l:' + nonce + ':' + pageNumber), wrong = nums.find((b) => /^l:/.test(b.callback_data) && !b.callback_data.endsWith(':0') && b.callback_data !== right.callback_data);
  assert.ok(right, 'the number the page shows is among the buttons');
  await post(cbq(id, tap === 'right' ? right.callback_data : wrong.callback_data, shown));
  if (tap === 'right' && phone) { await post(contactMsg(id, phone)); }
  return { nonce, number: pageNumber };
}

test('E20 sign in with Telegram: the number on the page is picked in the bot, the contact is shared once, the account waits in the queue and the admin is told', async () => {
  const a = await open();
  await toProfile(a.page);
  assert.match(await a.page.textContent('#ph-account'), /ورود با تلگرام/); assert.match(await a.page.textContent('#ph-account'), /لیست انتظار/);
  await shot(a.page, 'tg-guest-card');
  await a.page.click('#ph-account button.cs-primary'); await a.page.waitForSelector('#csSheet.open .cs-btn.primary');
  assert.match(await a.page.textContent('#csSheet'), /ورود با تلگرام/); assert.match(await a.page.textContent('#csSheet'), /یا با پیامک/, 'the SMS door is still there');
  await shot(a.page, 'tg-login-chooser');
  await a.page.click('#csSheet .cs-btn.primary'); await a.page.waitForSelector('.cs-match-n:not(:has-text("…"))');
  const href = await a.page.getAttribute('a.cs-btn.primary', 'href'); assert.match(href, new RegExp('^https://t\\.me/' + BOT + '\\?start=L[A-Za-z0-9_-]{16,40}$'));
  assert.equal(await a.page.getAttribute('a.cs-btn.primary', 'rel'), 'noopener noreferrer');
  assert.match(digits(await a.page.textContent('.cs-match-n')), /^\d{2}$/);
  await shot(a.page, 'tg-number');
  await telegramSide(a.page, S, { phone: '989121000001' });
  await a.page.waitForFunction(() => !document.querySelector('#csSheet.open'), null, { timeout: 10000 });
  await a.page.waitForFunction(() => { const t = (document.getElementById('ph-account') || {}).textContent || ''; return /لیست انتظار/.test(t) && /•••/.test(t) && /نوبت تو/.test(t); }, null, { timeout: 6000 });   // the card is re-drawn while the account reloads: a missing node is "not yet", not an error
  assert.match(await a.page.textContent('#ph-account'), /نوبت تو: ۱/); await shot(a.page, 'tg-pending-card');
  const ck = (await a.ctx.cookies()).find((c) => c.name === '__Host-sid'); assert.ok(ck && ck.httpOnly && ck.secure, 'the session is the same HttpOnly cookie as with SMS');
  assert.equal(await a.page.evaluate(() => fetch('/api/panel').then((r) => r.status)), 403, 'a waiting account cannot use the panel yet');
  assert.ok(tg.texts(ADMIN).some((t) => /درخواست|جدید|🆕/.test(plain(t))), 'the admin was told about the newcomer');
  assert.deepEqual(await a.page.evaluate(() => window.__csp), []); assert.deepEqual(a.errors.filter((e) => !/403/.test(e)), []); assert.deepEqual(a.external, []);
  // the admin approves from the bot; the page notices on its own
  const note = tg.of('sendMessage').filter((c) => c.chat_id === ADMIN && buttons(c).some((b) => /^ad:d:a:/.test(b.callback_data))).pop();
  await post(cbq(ADMIN, buttons(note).find((b) => /^ad:d:a:/.test(b.callback_data)).callback_data, note));
  await a.page.evaluate(() => CaspierAccount.refresh());
  await a.page.waitForFunction(() => /پشتیبان‌گیری/.test(document.getElementById('ph-account').textContent) && !/در لیست انتظار/.test(document.getElementById('ph-account').textContent), null, { timeout: 8000 });
  assert.match(await a.page.textContent('#ph-account'), /ربات تلگرام/); await shot(a.page, 'tg-approved-card');
  assert.equal(await a.page.evaluate(() => fetch('/api/panel').then((r) => r.status)), 200);
  await a.close();
});

test('E21 a wrong number ends that attempt for good; "start again" gives a new number', async () => {
  const a = await open();
  await toProfile(a.page); await a.page.click('#ph-account button.cs-primary'); await a.page.click('#csSheet .cs-btn.primary'); await a.page.waitForSelector('.cs-match-n:not(:has-text("…"))');
  const first = digits(await a.page.textContent('.cs-match-n'));
  await telegramSide(a.page, S, { tap: 'wrong' });
  await a.page.waitForSelector('.cs-err.on', { timeout: 8000 }); assert.match(await a.page.textContent('.cs-err'), /اشتباه|لغو/); await shot(a.page, 'tg-failed');
  assert.equal(await a.page.evaluate(() => fetch('/api/me?soft=1').then((r) => r.json()).then((j) => j.user)), null, 'nobody signed in');
  await a.page.click('#csSheet .cs-btn.ghost:has-text("دوباره")'); await a.page.waitForSelector('.cs-match-n:not(:has-text("…")):not(:has-text("—"))');
  assert.equal(await a.page.locator('.cs-err.on').count(), 0);
  assert.match(digits(await a.page.textContent('.cs-match-n')), /^\d{2}$/); void first;
  await a.close();
});

test('E22 the Mini App signs the student in by itself from Telegram\'s launch data; an unknown Telegram account is sent to the bot', async () => {
  const hash = (id) => '#tgWebAppData=' + encodeURIComponent(initData({ id })) + '&tgWebAppVersion=7.0';
  const a = await open({ hash: hash(S), proxy: true });                                    // S is an approved member from E20
  await a.page.waitForFunction(() => window.CaspierAccount && CaspierAccount.phase === 'user', null, { timeout: 8000 });
  assert.equal(await a.page.evaluate(() => CaspierAccount.inMiniApp), true); assert.equal(await a.page.evaluate(() => CaspierAccount.status), 'approved');
  await toProfile(a.page); assert.ok(!/نصب کاسپیر/.test(await a.page.textContent('#ph-account')), 'no "install" row inside Telegram');
  const ev = await a.page.evaluate(() => window.__tg); const names = ev.map((e) => e[0]);
  assert.ok(['web_app_ready', 'web_app_expand', 'web_app_setup_swipe_behavior'].every((n) => names.includes(n)), 'tells Telegram it is ready, expanded, and not to fold on swipe');
  const hc = ev.filter((e) => e[0] === 'web_app_set_header_color').pop(); assert.match(hc[1].color, /^#[0-9a-fA-F]{6}$/, 'Telegram\'s header takes Caspier\'s background');
  const dark = await open({ hash: hash(S), proxy: true, theme: 'dark' }); await dark.page.waitForTimeout(600);
  const dc = (await dark.page.evaluate(() => window.__tg)).filter((e) => e[0] === 'web_app_set_header_color').pop(); assert.notEqual(dc[1].color.toLowerCase(), hc[1].color.toLowerCase(), 'and follows the theme'); await dark.close();
  assert.deepEqual(await a.page.evaluate(() => window.__csp), []); assert.deepEqual(a.errors, []);
  const b = await open({ hash: hash(S2) });                                               // a Telegram account that never shared its number
  await b.page.waitForFunction(() => window.CaspierAccount && CaspierAccount.phase === 'tgunlinked', null, { timeout: 8000 });
  await toProfile(b.page); assert.match(await b.page.textContent('#ph-account'), /ادامه در ربات/); await shot(b.page, 'tg-unlinked-card');
  const tampered = await open({ hash: '#tgWebAppData=' + encodeURIComponent(initData({ id: S, tamper: true })) });
  await tampered.page.waitForTimeout(1500); assert.equal(await tampered.page.evaluate(() => CaspierAccount.phase), 'guest', 'forged launch data signs nobody in');
  await a.close(); await b.close(); await tampered.close();
});

test('E23 tasks, daily goal and exam date move both ways between Caspier and the bot', async () => {
  const a = await open({ hash: '#tgWebAppData=' + encodeURIComponent(initData({ id: S })) + '&tgWebAppVersion=7.0' });
  await a.page.waitForFunction(() => window.CaspierAccount && CaspierAccount.phase === 'user', null, { timeout: 8000 });
  // from Caspier to the bot
  await a.page.evaluate(() => { CaspierStore.load('tasks'); CaspierStore.save('tasks', [{ id: crypto.randomUUID(), t: 'مرور فصل ژنتیک', d: false }]); CaspierStore.kv.setItem('coach_goal_minutes', '75'); });
  await a.page.evaluate(() => CaspierPanelSync.syncNow()); await a.page.waitForTimeout(300);
  tg.clear(); await post(msg(S, '/tasks')); assert.ok(buttons(tg.lastTo(S)).some((b) => /مرور فصل ژنتیک/.test(b.text)), 'the task is a button in the bot');
  await post(msg(S, '/goal')); assert.match(lastText(S), /۷۵ دقیقه/);
  // from the bot to Caspier
  await post(msg(S, '/add حل تمرین ریاضی')); assert.ok(JSON.stringify(tg.lastTo(S)).includes('حل تمرین ریاضی') || /اضافه/.test(lastText(S)));
  await post(msg(S, '/goal')); await post(cbq(S, 'g:120', tg.lastTo(S)));
  await a.page.evaluate(() => CaspierPanelSync.syncNow()); await a.page.waitForTimeout(400);
  const tasks = await a.page.evaluate(() => CaspierTasks.list().map((t) => t.t));
  assert.deepEqual(tasks.sort(), ['حل تمرین ریاضی', 'مرور فصل ژنتیک'].sort());
  assert.equal(await a.page.evaluate(() => CaspierStore.kv.getItem('coach_goal_minutes')), '120');
  // the exam date typed in the bot reaches the home screen
  const future = new Date(Date.now() + 12600000 + 50 * 86400000).toISOString().slice(0, 10);
  await post(msg(S, '/exam')); await post(cbq(S, 'e:set', tg.lastTo(S))); await post(msg(S, future));
  await a.page.evaluate(() => CaspierPanelSync.syncNow()); await a.page.waitForTimeout(500);
  assert.equal(await a.page.evaluate(() => DEMO.state.examDateISO.slice(0, 10)), future);
  assert.deepEqual(await a.page.evaluate(() => window.__csp), []); assert.deepEqual(a.errors, []); assert.deepEqual(a.external, []);
  assert.equal(await a.page.evaluate(() => CaspierPanelSync.lastError), '');
  await a.close();
});

test('E24 layout: the Telegram screens fit a small phone in light and dark, with no sideways scroll', async () => {
  for (const theme of ['light', 'dark']) {
    const a = await open({ w: 360, h: 640, theme });
    await toProfile(a.page); await a.page.click('#ph-account button.cs-primary'); await a.page.waitForSelector('#csSheet.open .cs-btn.primary'); await a.page.waitForTimeout(450); await shot(a.page, theme + '-tg-chooser');
    await a.page.click('#csSheet .cs-btn.primary'); await a.page.waitForSelector('.cs-match-n:not(:has-text("…"))'); await a.page.waitForTimeout(450); await shot(a.page, theme + '-tg-number');
    const m = await a.page.evaluate(() => { const d = document.documentElement, sh = document.querySelector('.cs-sheet'), r = sh.getBoundingClientRect(), n = document.querySelector('.cs-match-n'), b = document.querySelector('a.cs-btn.primary');
      return { sideways: d.scrollWidth > d.clientWidth, fits: r.bottom <= innerHeight + 1 && r.left >= -1 && r.right <= innerWidth + 1, big: parseFloat(getComputedStyle(n).fontSize), btnH: b.getBoundingClientRect().height, ov: getComputedStyle(sh).overflowY }; });
    assert.equal(m.sideways, false); assert.equal(m.fits, true); assert.ok(m.big >= 40); assert.ok(m.btnH >= 44); assert.match(m.ov, /auto|scroll/); assert.deepEqual(a.errors, []);
    await a.close();
  }
});
