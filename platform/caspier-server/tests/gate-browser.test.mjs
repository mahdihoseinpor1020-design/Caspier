// The gate page in a REAL browser (Chromium), under its REAL Content-Security-Policy, against a scripted fake API.
// Needs dist/ (node tools/build-site.mjs) and Playwright. Proves: what a waiting / unknown / rejected visitor sees, that nothing but the
// gate's own few requests happens, no pop-ups, Telegram Mini App behaviour, redirect-loop guard, hostile server data, reduced motion.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = fs.readFileSync(path.join(here, '../dist/_private/gate.dat'), 'utf8');
const APP = '<!doctype html><title>APP-DOCUMENT</title><p>the app</p>';
let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch (e) { ({ chromium } = createRequire('/home/claude/w/caspier-src/')('playwright')); }

const J = (status, body) => ({ status, body });
function makeState() {
  return {
    appOpen: false, reqs: [], webappBodies: [], logouts: [], pollN: 0,
    me: () => J(200, { ok: true, user: null }),
    config: () => J(200, { ok: true, channels: { telegram: true, sms: false }, bot: 'caspier_test_bot', access: 'waitlist' }),
    start: () => J(200, { ok: true, nonce: 'n'.repeat(20), secret: 's'.repeat(30), number: 37, link: 'https://t.me/caspier_test_bot?start=Lnnnn', expiresIn: 300 }),
    poll: () => J(200, { ok: true, status: 'waiting' }),
    webapp: () => J(200, { ok: true, linked: false, bot: 'caspier_test_bot' }),
  };
}
async function site(state) {
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'), key = req.method + ' ' + u.pathname + u.search; state.reqs.push(key);
      const send = (o) => { res.writeHead(o.status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(o.body)); };
      if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(state.appOpen ? APP : GATE); return; }
      if (u.pathname === '/api/me') return send(state.me());
      if (u.pathname === '/api/config') return send(state.config());
      if (u.pathname === '/api/auth/tg/start') return send(state.start());
      if (u.pathname === '/api/auth/tg/poll') { state.pollN++; return send(state.poll(state.pollN)); }
      if (u.pathname === '/api/auth/tg/webapp') { state.webappBodies.push(JSON.parse(b || '{}')); return send(state.webapp()); }
      if (u.pathname === '/api/auth/logout') { state.logouts.push({ csrf: req.headers['x-csrf-token'], origin: req.headers.origin }); return send(J(200, { ok: true })); }
      res.writeHead(404).end('no');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: 'http://127.0.0.1:' + srv.address().port, close: () => new Promise((r) => srv.close(r)) };
}

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser.close(); });

async function open(state, { hash = '', reduced = false, bridge = false, device = null } = {}) {
  const s = await site(state);
  const ctx = await browser.newContext({ reducedMotion: reduced ? 'reduce' : 'no-preference', viewport: { width: 390, height: 780 } });
  const page = await ctx.newPage(); const errors = [], dialogs = [];
  page.on('console', (m) => { if (/Content Security Policy|Trusted ?Type|violat/i.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss(); });
  if (device) await page.addInitScript((d) => { Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => d.cores }); Object.defineProperty(navigator, 'deviceMemory', { get: () => d.mem }); }, device);
  if (bridge) await page.addInitScript(() => { window.__ev = []; window.TelegramWebviewProxy = { postEvent: (n, d) => window.__ev.push([n, d]) }; });
  await page.goto(s.url + '/' + hash);
  return { page, s, errors, dialogs, close: async () => { await ctx.close(); await s.close(); } };
}
const text = (page) => page.locator('#card').innerText();
const waitText = (page, re, ms = 6000) => page.waitForFunction((src) => new RegExp(src).test(document.getElementById('card').innerText), re.source, { timeout: ms });

test('a visitor nobody knows: login screen, ONLY the gate\'s own requests, no pop-up, no CSP violation, tiny document', async () => {
  const st = makeState(), t = await open(st);
  await waitText(t.page, /ورود با تلگرام/);
  assert.match(await text(t.page), /باز کردن ربات/);
  assert.equal(await t.page.locator('a:has-text("باز کردن ربات")').getAttribute('href'), 'https://t.me/caspier_test_bot');
  assert.deepEqual([...new Set(st.reqs)].sort(), ['GET /', 'GET /api/config', 'GET /api/me?soft=1'].sort(), 'nothing else is requested before approval');
  assert.deepEqual(t.errors, []); assert.deepEqual(t.dialogs, []); assert.ok(GATE.length < 40 * 1024);
  assert.equal(await t.page.locator('script[src], link[rel=stylesheet], img, iframe').count(), 0);
  await t.close();
});
test('a waiting (pending) user: calm waiting screen with the queue position, no pop-ups; approval opens the app by itself', async () => {
  const st = makeState(); st.me = () => J(200, { ok: true, csrf: 'csrf-1', user: { status: 'pending', position: 7 } });
  const t = await open(st);
  await waitText(t.page, /در انتظار تأیید/); assert.match(await text(t.page), /۷/);
  assert.deepEqual(t.dialogs, []); assert.deepEqual(t.errors, []);
  assert.ok(!st.reqs.includes('GET /api/config'), 'a signed-in waiting user never sees the login branch');
  st.appOpen = true; st.me = () => J(200, { ok: true, csrf: 'csrf-1', user: { status: 'approved' } });
  await t.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));      // what happens when the user comes back to the tab
  await t.page.waitForFunction(() => document.title === 'APP-DOCUMENT', null, { timeout: 6000 });
  await t.close();
});
test('rejected and suspended users get a clear end screen and a way to sign out (with the CSRF token)', async () => {
  for (const [status, re] of [['rejected', /درخواست تأیید نشد/], ['suspended', /غیرفعال/]]) {
    const st = makeState(); st.me = () => J(200, { ok: true, csrf: 'csrf-xyz', user: { status } });
    const t = await open(st); await waitText(t.page, re);
    st.me = () => J(200, { ok: true, user: null });
    await t.page.locator('button:has-text("خروج از حساب")').click();
    await waitText(t.page, /ورود با تلگرام/);
    assert.equal(st.logouts.length, 1); assert.equal(st.logouts[0].csrf, 'csrf-xyz'); assert.ok(st.logouts[0].origin, 'browser sends Origin on the POST');
    await t.close();
  }
});
test('Telegram Mini App — not registered yet: sends the signed launch data once, points to the bot, tells Telegram it is ready', async () => {
  const st = makeState(); const init = 'query_id=AAH&user=%7B%22id%22%3A1%7D&auth_date=1&hash=abc';
  const t = await open(st, { hash: '#tgWebAppData=' + encodeURIComponent(init) + '&tgWebAppVersion=8.0&tgWebAppPlatform=ios', bridge: true });
  await waitText(t.page, /اول ثبت‌نام کن/);
  assert.equal(st.webappBodies.length, 1); assert.equal(st.webappBodies[0].initData, init);
  assert.equal(await t.page.locator('a:has-text("رفتن به ربات")').getAttribute('href'), 'https://t.me/caspier_test_bot');
  const ev = (await t.page.evaluate(() => window.__ev)).map((e) => e[0]);
  for (const need of ['web_app_ready', 'web_app_expand', 'web_app_set_header_color']) assert.ok(ev.includes(need), need);
  assert.ok(!st.reqs.includes('GET /api/me?soft=1'), 'inside the Mini App the launch data decides, not an old cookie');
  assert.deepEqual(t.errors, []); await t.close();
});
test('Telegram Mini App — every server answer maps to the right screen (waiting, suspended, bad launch data, rate limit, down)', async () => {
  const cases = [
    [() => J(200, { ok: true, linked: true, csrf: 'c', user: { status: 'pending', position: 2 } }), /در انتظار تأیید/],
    [() => J(403, { ok: false, error: 'not_approved', status: 'suspended' }), /غیرفعال/],
    [() => J(403, { ok: false, error: 'not_approved', status: 'rejected' }), /درخواست تأیید نشد/],
    [() => J(401, { ok: false, error: 'bad_init_data' }), /نشست تلگرام معتبر نیست/],
    [() => J(429, { ok: false, error: 'rate_limited' }), /تلاش‌ها زیاد/],
    [() => J(500, { ok: false }), /ارتباط برقرار نشد/],
    [() => J(200, 'garbage-not-an-object'), /ارتباط برقرار نشد/],
  ];
  for (const [fn, re] of cases) { const st = makeState(); st.webapp = fn; const t = await open(st, { hash: '#tgWebAppData=x%3D1' }); await waitText(t.page, re); assert.deepEqual(t.dialogs, []); await t.close(); }
});
test('Telegram Mini App — approved: opens the app AND keeps the launch data in the URL hash for the app', async () => {
  const st = makeState(); st.webapp = () => { st.appOpen = true; return J(200, { ok: true, linked: true, csrf: 'c', user: { status: 'approved' } }); };   // the real server sets the cookie in this very answer
  const t = await open(st, { hash: '#tgWebAppData=a%3D1%26b%3D2&tgWebAppPlatform=android' });
  await t.page.waitForFunction(() => document.title === 'APP-DOCUMENT', null, { timeout: 8000 });
  assert.match(t.page.url(), /#tgWebAppData=a%3D1%26b%3D2&tgWebAppPlatform=android$/); await t.close();
});
test('number sign-in: shows the number, ignores a hostile link, finishes into the waiting screen', async () => {
  const st = makeState(); st.poll = (n) => (n < 2 ? J(200, { ok: true, status: 'waiting' }) : J(200, { ok: true, status: 'done', csrf: 'cc', user: { status: 'pending', position: 4 } }));
  const t = await open(st); await waitText(t.page, /ورود با تلگرام/);
  await t.page.locator('button:has-text("ورود با تلگرام")').click();
  await waitText(t.page, /۳۷/); assert.match(await text(t.page), /باز کردن تلگرام/);
  await waitText(t.page, /در انتظار تأیید/, 9000); assert.match(await text(t.page), /۴/); assert.deepEqual(t.errors, []); await t.close();
  const bad = makeState(); bad.start = () => J(200, { ok: true, nonce: 'n'.repeat(20), secret: 's'.repeat(30), number: 11, link: 'javascript:alert(1)', expiresIn: 300 });
  const t2 = await open(bad); await waitText(t2.page, /ورود با تلگرام/); await t2.page.locator('button:has-text("ورود با تلگرام")').click(); await waitText(t2.page, /۱۱/);
  assert.equal(await t2.page.locator('a[href^="javascript"]').count(), 0); assert.equal(await t2.page.locator('a:has-text("باز کردن تلگرام")').count(), 0); assert.deepEqual(t2.dialogs, []); await t2.close();
});
test('hostile data from the server is only ever text: bot name / number / position with markup do nothing', async () => {
  const st = makeState(); st.config = () => J(200, { ok: true, channels: { telegram: true }, bot: '"><img src=x onerror=alert(1)>', access: 'waitlist' });
  const t = await open(st); await waitText(t.page, /باز کردن ربات/);
  assert.equal(await t.page.locator('#card img').count(), 0); assert.deepEqual(t.dialogs, []);
  assert.match(await t.page.locator('a:has-text("باز کردن ربات")').getAttribute('href'), /^https:\/\/t\.me\/%22%3E%3Cimg/); await t.close();
  const s2 = makeState(); s2.me = () => J(200, { ok: true, user: { status: 'pending', position: '<b onmouseover=alert(1)>9</b>' } });
  const t2 = await open(s2); await waitText(t2.page, /در انتظار تأیید/); assert.equal(await t2.page.locator('#card b[onmouseover]').count(), 0); assert.deepEqual(t2.dialogs, []); await t2.close();
});
test('redirect-loop guard: approved but the browser drops cookies → clear message, not an endless reload', async () => {
  const st = makeState(); st.me = () => J(200, { ok: true, user: { status: 'approved' } });   // the server keeps answering "approved" but also keeps serving the gate
  const t = await open(st); await waitText(t.page, /کوکی‌های مرورگر بسته است/, 12000); await t.close();
});
test('server down → friendly error with retry; retry works once the server is back', async () => {
  const st = makeState(); st.me = () => J(500, { ok: false });
  const t = await open(st); await waitText(t.page, /ارتباط برقرار نشد/);
  st.me = () => J(200, { ok: true, user: null });
  await t.page.locator('button:has-text("تلاش دوباره")').click(); await waitText(t.page, /ورود با تلگرام/); await t.close();
});
test('Telegram login not configured on the server → honest message, no dead button', async () => {
  const st = makeState(); st.config = () => J(200, { ok: true, channels: { telegram: false }, bot: null, access: 'waitlist' });
  const t = await open(st); await waitText(t.page, /ورود فعلاً در دسترس نیست/); assert.equal(await t.page.locator('button:has-text("ورود با تلگرام")').count(), 0); await t.close();
});
test('motion follows the device: reduced-motion and weak devices get still rings, a strong device gets the animation', async () => {
  const strong = { cores: 8, mem: 8 }, weak = { cores: 2, mem: 2 };
  const anim = (t) => t.page.evaluate(() => getComputedStyle(document.querySelector('.orb i')).animationName);
  let t = await open(makeState(), { reduced: true, device: strong }); await waitText(t.page, /ورود با تلگرام/); assert.equal(await anim(t), 'none', 'reduced motion'); await t.close();
  t = await open(makeState(), { device: weak }); await waitText(t.page, /ورود با تلگرام/); assert.equal(await anim(t), 'none', 'weak device'); await t.close();
  t = await open(makeState(), { device: strong }); await waitText(t.page, /ورود با تلگرام/); assert.notEqual(await anim(t), 'none', 'strong device'); await t.close();
});
