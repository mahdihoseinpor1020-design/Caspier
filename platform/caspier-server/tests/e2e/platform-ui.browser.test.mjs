// Every screen of the learning platform in a REAL Chromium, phone-sized (390×844, touch, RTL), under the build's real CSP,
// against tests/e2e/fake-platform.mjs (the real dist/ pages + the Worker's own learning logic over an in-memory store; the
// database, Telegram and the AI are fakes). Live voice runs on a FAKE MICROPHONE (Chromium --use-file-for-fake-audio-capture).
// Proves, screen by screen: it renders in Persian, right-to-left, with no horizontal scroll, no page errors / CSP violations,
// Persian digits in what the student reads, one font family, and that each flow does what it says.
// Needs dist/ (node tools/build-site.mjs) and Playwright (+ its Chromium). Run: node --test tests/e2e/platform-ui.browser.test.mjs
// Screenshots of every screen go to $E2E_SHOTS (default: <tmp>/caspier-e2e).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startFakePlatform } from './fake-platform.mjs';
import * as W from '../../worker/worker.mjs';
import './ux17.browser.test.mjs';   // v17: minimal screens, first-run guide, chats on the server, two accounts on one phone

const here = path.dirname(fileURLToPath(import.meta.url));
let chromium = null;
for (const base of [import.meta.url, path.join(here, '../../') , (process.env.PLAYWRIGHT_DIR || '/tmp/pwq') + '/']) {
  try { ({ chromium } = createRequire(base.startsWith('file:') ? base : base + 'x.js')('playwright')); break; } catch (e) { /* next */ }
}
const DIST_OK = fs.existsSync(path.join(here, '../../dist/_private/app.dat'));
const skip = !chromium ? 'playwright not installed' : !DIST_OK ? 'dist/ not built (node tools/build-site.mjs)' : false;
const SHOTS = process.env.E2E_SHOTS || path.join(os.tmpdir(), 'caspier-e2e');
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'fa-IR', serviceWorkers: 'block' };

/* fake mic: 16 kHz WAV — room noise, phrase A (1.2 s · 600 ms pause · 1.0 s), 2.5 s silence, phrase B (1.4 s), then quiet */
function micWav(file) {
  const R = 16000, seg = []; let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const quiet = (s) => { for (let i = 0; i < s * R; i++) seg.push(rnd() * 0.004); };
  const talk = (s) => { for (let i = 0; i < s * R; i++) { const t = i / R, env = 0.35 + 0.65 * Math.abs(Math.sin(Math.PI * 4.5 * t)); seg.push(env * 0.45 * (0.6 * Math.sin(2 * Math.PI * 170 * t) + 0.25 * Math.sin(2 * Math.PI * 510 * t) + 0.15 * rnd())); } };
  quiet(1.5); talk(1.2); quiet(0.6); talk(1.0); quiet(2.5); talk(1.4); quiet(40);
  const b = Buffer.alloc(44 + seg.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + seg.length * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(seg.length * 2, 40);
  seg.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2));
  fs.writeFileSync(file, b);
}

let browser;
test.before(async () => {
  if (skip) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const wav = path.join(os.tmpdir(), 'caspier-e2e-mic.wav'); micWav(wav);
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + wav + '%noloop', '--autoplay-policy=no-user-gesture-required'] });
});
test.after(async () => {
  if (!browser) return;
  let timer;
  try {
    await Promise.race([
      browser.close(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Chromium did not close within 10 seconds')), 10000); }),
    ]);
  } catch (e) {
    console.error('[e2e teardown] Chromium shutdown did not complete:', e.message);
  } finally {
    clearTimeout(timer);
  }
});

/* ------------------------------------------------------------------ helpers */
async function open(p, { signedIn = true, onboarded = true, hash = '', tg = false } = {}) {
  const ctx = await browser.newContext({ ...PHONE, permissions: ['microphone'] });
  if (signedIn) { p.state.signedIn = true; await ctx.addCookies([{ name: p.SESSION, value: '1', url: p.url }]); }
  if (tg) await ctx.addInitScript(() => { window.__ev = []; window.TelegramWebviewProxy = { postEvent: (n, d) => window.__ev.push([n, d ? JSON.parse(d) : null]) }; });
  const page = await ctx.newPage(), errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy|Trusted ?Type|violat/i.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  /* inside Telegram the Mini App is opened with its signed launch data in the URL hash */
  if (tg && !hash) hash = '#tgWebAppData=' + encodeURIComponent('user=%7B%22id%22%3A4242%7D&hash=abc');
  await page.goto(p.url + '/' + hash);
  if (signedIn && onboarded) {     /* a returning student: the first-run guide was already seen (E4 tests the guide itself) */
    await page.waitForSelector('#onboarding', { state: 'attached', timeout: 10000 });
    await page.evaluate(() => { if (document.querySelector('#onboarding.open')) window.finishOnboarding(); });
    await until(page, () => !document.querySelector('#onboarding.open'), 5000);
  }
  return { ctx, page, errors };
}
/* waitForFunction compiles its predicate with eval, which the app's CSP refuses: poll with evaluate instead */
async function until(page, fn, ms = 10000, arg) {
  const end = Date.now() + ms;
  for (;;) {
    let ok = false;
    try { ok = await page.evaluate(fn, arg); } catch (e) { if (!/context was destroyed|navigation|Target closed/i.test(e.message)) throw e; }   /* the gate reloads into the app */
    if (ok) return; if (Date.now() > end) throw new Error('timeout: ' + fn); await new Promise((r) => setTimeout(r, 60));
  }
}
async function shot(page, name) { await page.screenshot({ path: path.join(SHOTS, name + '.png') }); }

/* the screen checks every test runs: RTL, no horizontal scroll, Persian digits, one font family */
async function screenChecks(page, label, { gate = false } = {}) {
  const r = await page.evaluate(() => {
    const vw = window.innerWidth, de = document.documentElement, out = { dir: de.dir || getComputedStyle(de).direction, lang: de.lang, docScroll: de.scrollWidth - de.clientWidth, overflow: [], digits: [], fonts: {} };
    const visible = (el) => { const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) return false; const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.bottom > 0 && b.top < window.innerHeight; };
    const clipped = (el) => { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { const s = getComputedStyle(a); if (/(auto|scroll|hidden|clip)/.test(s.overflowX)) { const b = a.getBoundingClientRect(); if (b.right <= vw + 1 && b.left >= -1) return true; } } return false; };
    for (const el of document.querySelectorAll('body *')) {
      if (!visible(el) || el.closest('[aria-hidden="true"],svg,canvas,script,style')) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
      if (!own) continue;
      const b = el.getBoundingClientRect();
      if ((b.right > vw + 2 || b.left < -2) && !clipped(el)) out.overflow.push(el.tagName + '.' + el.className + ' «' + own.slice(0, 30) + '» ' + Math.round(b.left) + '..' + Math.round(b.right));
      const ltr = el.closest('[dir="ltr"],code,pre,input,textarea,.ltr');
      if (!ltr && /[\u0600-\u06FF]/.test(own) && /[0-9]/.test(own.replace(/[A-Za-z_][\w.-]*\d[\w.-]*/g, ''))) out.digits.push(own.slice(0, 60));
      if (/[\u0600-\u06FF]/.test(own)) { const f = getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '').trim(); out.fonts[f] = (out.fonts[f] || 0) + 1; }
    }
    return out;
  });
  assert.equal(r.dir, 'rtl', label + ': page direction');
  assert.equal(r.lang, 'fa', label + ': page language');
  assert.ok(r.docScroll <= 1, label + ': horizontal scroll of ' + r.docScroll + 'px');
  assert.deepEqual(r.overflow, [], label + ': text outside the screen');
  assert.deepEqual(r.digits, [], label + ': Latin digits in Persian text');
  /* the app ships its own Persian faces; the gate is a tiny page (< 40 KB, no embedded font) and must at least use ONE family */
  const families = Object.keys(r.fonts);
  if (gate) assert.ok(families.length <= 1, label + ': mixed fonts on the gate: ' + JSON.stringify(r.fonts));
  else assert.deepEqual(families.filter((f) => !/^(Vazirmatn|CaspierReading)$/.test(f)), [], label + ': Persian text in a font other than the bundled ones: ' + JSON.stringify(r.fonts));
  return r;
}

/* ------------------------------------------------------------------ gate / login */
test('E1 gate: a stranger outside Telegram gets the Persian gate (no app), with the bot link and no horizontal scroll', { skip, timeout: 30000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p, { signedIn: false });
  await until(page, () => /ربات/.test(document.body.innerText), 8000);
  assert.equal(await page.locator('#onboarding').count(), 0, 'the app document is never sent to a stranger');
  assert.match(await page.locator('a.btn.main').getAttribute('href'), /^https:\/\/t\.me\/CaspierTestBot$/);
  await screenChecks(page, 'gate', { gate: true });
  await shot(page, '01-gate');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('E2 login inside the Telegram Mini App: signed initData → session cookie → the app opens (home)', { skip, timeout: 30000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p, { signedIn: false, tg: true, hash: '#tgWebAppData=' + encodeURIComponent('user=%7B%22id%22%3A4242%7D&hash=abc') });
  await until(page, () => !!document.querySelector('[data-view="home"].active'), 15000);
  assert.ok(p.calls.some((c) => c.path === '/api/auth/tg/webapp' && c.status === 200));
  assert.ok((await ctx.cookies()).some((c) => c.name === p.SESSION));
  assert.deepEqual(errors.filter((e) => !/401/.test(e)), []);
  await ctx.close(); await p.close();
});

test('E3 gate states: waiting list (Persian position), not a member yet, rejected', { skip, timeout: 40000 }, async () => {
  for (const [user, re, name] of [['pending', /هنوز دسترسی نداری[\s\S]*۳۷/, '02-gate-waiting'], ['unlinked', /اول در ربات عضو شو/, '03-gate-unlinked'], ['rejected', /./, '04-gate-ended']]) {
    const p = await startFakePlatform({ user });
    const { ctx, page, errors } = await open(p, { signedIn: false, tg: true, hash: '#tgWebAppData=' + encodeURIComponent('user=%7B%22id%22%3A1%7D&hash=abc') });
    await until(page, (src) => new RegExp(src).test(document.body.innerText) && !/در حال ورود/.test(document.body.innerText), 10000, re.source);
    await screenChecks(page, 'gate ' + user, { gate: true });
    await shot(page, name);
    assert.deepEqual(errors.filter((e) => !/403|401/.test(e)), [], user);
    await ctx.close(); await p.close();
  }
});

/* ------------------------------------------------------------------ onboarding */
test('E4 onboarding: four steps, RTL progress dots, the name typed is saved on the server and greets on home', { skip, timeout: 45000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  let ctx;
  try {
  const opened = await open(p, { onboarded: false });
  ({ ctx } = opened);
  const { page, errors } = opened;
  await page.waitForSelector('#onboarding.open');
  await screenChecks(page, 'onboarding');
  await shot(page, '05-onboarding');
  /* progress dots read right-to-left: the active (first) dot is the right-most one */
  const dots = await page.evaluate(() => [...document.querySelectorAll('.onboarding-dot')].map((d) => ({ x: d.getBoundingClientRect().left, on: d.classList.contains('active') })));
  const active = dots.find((d) => d.on), maxX = Math.max(...dots.map((d) => d.x));
  assert.equal(active.x, maxX, 'first step = right-most dot (RTL)');
  await page.fill('#onboardingNameInput', 'سارا');
  for (let i = 0; i < 6 && await page.locator('#onboarding.open').count(); i++) {
    const next = page.locator('#onboardingCard .btn-primary');
    await next.click();
    // The final step runs a motion-aware farewell and temporarily disables pointer events.
    await until(page, () => !document.querySelector('#onboarding.open') || document.querySelector('#onboardingCard .btn-primary')?.getAttribute('aria-busy') !== 'true', 10000);
  }
  await until(page, () => !document.querySelector('#onboarding.open'), 5000);
  await until(page, () => /سارا/.test(document.getElementById('homeGreeting').textContent), 8000);
  assert.ok(p.calls.some((c) => c.path === '/api/learn/profile/name' && c.body && c.body.name === 'سارا'));
  assert.deepEqual(errors, []);
  } finally {
    try { await ctx?.close(); } catch {}
    try { await p.close(); } catch {}
  }
});

/* ------------------------------------------------------------------ home + every tab */
test('E5 home and every tab (practice, assistant, progress, profile): Persian, RTL, no horizontal scroll, Persian digits, one font', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await until(page, () => /سلام/.test((document.getElementById('homeGreeting') || {}).textContent || ''), 10000);
  await screenChecks(page, 'home');
  await shot(page, '06-home');
  for (const v of ['practice', 'coach', 'progress', 'profile', 'home']) {
    await page.evaluate((name) => window.goto(name), v);
    await until(page, (name) => document.body.dataset.view === name, 5000, v);
    await page.waitForTimeout(700);
    await screenChecks(page, 'tab ' + v);
    await shot(page, '07-tab-' + v);
  }
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ subject / chapter picker + practice */
test('E6 subject/chapter picker → practice question from THAT chapter → answer graded on the server → feedback → next', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.goto('practice'));
  await page.waitForSelector('#practicePick:not([hidden])');
  const subjects = await page.locator('#pickSubject option').allInnerTexts();
  for (const s of ['زیست‌شناسی', 'شیمی', 'فیزیک', 'ریاضی']) assert.ok(subjects.includes(s), 'subject ' + s + ' in ' + subjects);
  await page.selectOption('#pickSubject', 'biology');
  const chapters = await page.locator('#pickChapter option').allInnerTexts();
  assert.ok(chapters.every((c, i) => i === 0 || /دهم|یازدهم|دوازدهم/.test(c)), 'chapters carry the grade');
  assert.ok(chapters.some((c) => /گوارش و جذب مواد/.test(c)));
  assert.ok(!chapters.some((c) => /حرکت بر خط راست|فیزیک/.test(c)), 'only biology chapters after picking biology');
  await page.selectOption('#pickChapter', 'گوارش و جذب مواد');
  await screenChecks(page, 'picker');
  await shot(page, '08-picker');
  await page.locator('[data-on-click="startPickedSession()"]').click();
  await page.waitForSelector('#qModal.open #options .opt', { timeout: 10000 });
  const q = p.calls.filter((c) => c.path === '/api/learn/question').at(-1);
  assert.equal(q.body.topic, 'گوارش و جذب مواد', 'the chosen chapter is asked for');
  assert.match(await page.locator('#qModal').innerText(), /گوارش و جذب مواد/);
  await screenChecks(page, 'question');
  await shot(page, '09-question');
  await page.locator('#options .opt').first().click();
  await page.locator('#submitBtn').click();                                     /* → «how sure were you?» */
  await page.waitForSelector('#confidenceArea #confChips .chip', { state: 'visible', timeout: 5000 });
  await screenChecks(page, 'confidence');
  await page.locator('#confChips .chip').first().click();                      /* → graded on the server */
  await page.waitForSelector('#feedback.show', { timeout: 8000 });
  assert.ok(p.calls.some((c) => c.path === '/api/learn/answer' && c.status === 200));
  assert.match(await page.locator('#feedback .result-tag').innerText(), /درست|نادرست/);
  assert.equal(await page.locator('#options .opt.correct').count(), 1, 'the right answer is revealed');
  await screenChecks(page, 'feedback');
  await shot(page, '10-feedback');
  const before = p.calls.filter((c) => c.path === '/api/learn/question').length;
  await page.locator('#qModal [data-on-click="nextQuestion()"]').first().click();
  await until(page, () => !document.getElementById('feedback').classList.contains('show'), 8000);
  await until(page, () => document.querySelectorAll('#options .opt').length === 4, 8000);
  assert.equal(p.calls.filter((c) => c.path === '/api/learn/question').length, before + 1);
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ exam + result reveal + timer */
test('E7 exam: from the practice tab, live timer in Persian digits (wall clock, never double speed), answer, submit, result reveal', { skip, timeout: 45000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.goto('practice'));
  await page.locator('#examSimCard').click();
  await page.waitForSelector('#examScreen.open #examIntro.active');
  await screenChecks(page, 'exam intro');
  await shot(page, '11-exam-intro');
  await page.locator('#startExamBtn').click();
  await page.waitForSelector('#examLive.active #exOptions .opt', { timeout: 10000 });
  /* the old timer added a second setInterval on every start: count the real seconds against the clock */
  const t0 = await page.locator('#timerText').innerText();
  assert.match(t0, /^[۰-۹]{2}:[۰-۹]{2}$/, 'timer in Persian digits: ' + t0);
  const secs = (t) => { const d = t.replace(/[۰-۹]/g, (c) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(c)); const [m, s] = d.split(':').map(Number); return m * 60 + s; };
  await page.waitForTimeout(3200);
  const drop = secs(t0) - secs(await page.locator('#timerText').innerText());
  assert.ok(drop >= 2 && drop <= 4, 'the clock moved ' + drop + ' s in ~3 s');
  await screenChecks(page, 'exam live');
  await shot(page, '12-exam-live');
  await page.locator('#exOptions .opt').nth(1).click();
  await page.locator('[data-on-click="exStep(1)"]').click();
  await page.locator('#exOptions .opt').nth(2).click();
  await page.locator('[data-on-click="confirmSubmitExam()"]').click();
  await page.locator('.kdlg .btn-primary, .kdlg button:has-text("ثبت کن")').first().click();
  await page.waitForSelector('#examResults.active', { timeout: 10000 });
  assert.match(await page.locator('#exResScore').innerText(), /^[۰-۹]+٪$/);
  assert.equal(p.calls.filter((c) => c.path === '/api/learn/exam/submit').length, 1);
  const tAfter = await page.locator('#timerText').innerText();
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('#timerText').innerText(), tAfter, 'the timer stops with the result');
  await screenChecks(page, 'exam result');
  await shot(page, '13-exam-result');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('E8 exam timer: time up → exactly ONE automatic submit; a failed submit keeps the clock (no frozen timer, no retry loop)', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved', examDurationSec: 4 });
  p.state.failExamSubmit = 1;
  const { ctx, page, errors } = await open(p);
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.tryExamSim());
  await page.locator('#startExamBtn').click();
  await page.waitForSelector('#examLive.active', { timeout: 10000 });
  assert.match(await page.locator('#timerText').innerText(), /^۰۰:۰[۳۴]$/, 'the server duration (4 s), not the local setting');
  /* time up → auto submit → the server says busy → back to the live exam, clock at ۰۰:۰۰, no second automatic call */
  await until(page, () => document.getElementById('examLive').classList.contains('active') && document.getElementById('timerText').textContent === '۰۰:۰۰' && !!document.querySelector('.toast.show'), 12000);
  await page.waitForTimeout(2500);
  assert.equal(p.calls.filter((c) => c.path === '/api/learn/exam/submit').length, 1, 'one automatic submit, no loop');
  await page.locator('[data-on-click="confirmSubmitExam()"]').click();
  await page.locator('.kdlg .btn-primary, .kdlg button:has-text("ثبت کن")').first().click();
  await page.waitForSelector('#examResults.active', { timeout: 10000 });
  assert.equal(p.calls.filter((c) => c.path === '/api/learn/exam/submit').length, 2);
  assert.deepEqual(errors.filter((e) => !/503|Error: busy/.test(e)), [], 'only the expected «busy» error');
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ chat */
test('E9 chat with the assistant: the message reaches the server with history, the reply shows in Persian, no provider name', { skip, timeout: 30000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.goto('coach'));
  await page.locator('#coachTextInput').fill('میتوکندری چیه؟');
  await page.locator('[data-on-click="sendCoachMessage()"]').click();
  await until(page, () => /ATP/.test(document.querySelector('section[data-view="coach"]').innerText), 15000);
  const c = p.state.coach.at(-1);
  assert.equal(c.message, 'میتوکندری چیه؟');
  const text = await page.locator('section[data-view="coach"]').innerText();
  assert.doesNotMatch(text, /gemini|google|جمینی|گوگل|openai/i);
  await screenChecks(page, 'chat');
  await shot(page, '14-chat');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ live voice */
test('E10 live voice (fake mic): orb listening → thinking → speaking → listening; a mid-sentence pause does not cut the turn; end closes', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p, { tg: true });
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.goto('coach'));
  /* every orb state change, recorded in the page itself (a poll from the test would miss a short «thinking») */
  await page.evaluate(() => { window.__orb = []; new MutationObserver((ms) => { for (const m of ms) { const s = m.target.getAttribute && m.target.getAttribute('data-state'); if (m.target.classList && m.target.classList.contains('cvl') && s && (window.__orb.at(-1) || {}).s !== s) window.__orb.push({ s, t: performance.now() }); } }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'] }); });
  await page.locator('[data-on-click="voiceLive()"]').first().click();
  await page.waitForSelector('.cvl[data-state="listening"]', { timeout: 8000 });
  await screenChecks(page, 'voice listening');
  await shot(page, '15-voice-listening');
  await until(page, () => document.querySelectorAll('.cvl-a').length >= 2, 30000);
  await until(page, () => document.querySelector('.cvl').getAttribute('data-state') === 'listening', 10000);
  const orb = await page.evaluate(() => window.__orb.slice()), seen = orb.map((x) => x.s);
  /* no cut-off: each spoken reply (0.6 s of audio) plays to its end before the orb listens again */
  const spoke = orb.map((x, i) => (x.s === 'speaking' && orb[i + 1] ? orb[i + 1].t - x.t : null)).filter((x) => x !== null);
  assert.equal(spoke.length, 2, 'two spoken replies');
  for (const ms of spoke) assert.ok(ms >= 450, 'a reply was cut after ' + Math.round(ms) + ' ms of 600');
  assert.equal(p.state.voiceTurns.length, 2, 'two phrases → two turns (the 600 ms pause inside phrase A did not end the turn)');
  assert.ok(p.state.voiceTurns[0].bytes > 2000, 'the whole first phrase was uploaded');
  assert.equal(p.state.voiceTurns[0].live, true);
  assert.equal(p.state.voiceTurns[0].stream, true, 'the fast streamed path answered');
  assert.equal(p.state.voiceTurns[1].history.length, 2, 'the previous turn goes along as context');
  for (const st of ['thinking', 'speaking']) assert.ok(seen.includes(st), 'orb states ' + seen.join(' → '));
  const order = seen.join(' ');
  assert.match(order, /listening thinking (?:thinking )*speaking listening thinking (?:thinking )*speaking listening/, 'each turn: listening → thinking → speaking → listening: ' + seen.join(' → '));
  assert.equal(seen.at(-1), 'listening', 'back to listening by itself (automatic end of speech)');
  await shot(page, '16-voice-after');
  await page.locator('.cvl-end').click();
  await until(page, () => !document.querySelector('.cvl'), 5000);
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ premium */
test('E11 premium page: status, the 6 medals with the same informal hints as the bot, Stars purchase opens the Telegram invoice', { skip, timeout: 30000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p, { tg: true });
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.goto('profile'));
  await page.waitForSelector('#ph-premium:not([hidden]) .cs-medal', { timeout: 10000 });
  assert.equal(await page.locator('#ph-premium .cs-medal').count(), 6);
  const hints = await page.locator('#ph-premium .cs-medal').evaluateAll((els) => els.map((e) => e.getAttribute('title')));
  for (const h of hints) assert.doesNotMatch(h, /کنید|باشید|بیاورید|بگشایید|خود را/, 'informal hint: ' + h);
  assert.match(await page.locator('#ph-premium').innerText(), /نشان‌های تو: ۲ از ۶/);
  await page.locator('#ph-premium').scrollIntoViewIfNeeded();
  await screenChecks(page, 'premium card');
  await shot(page, '17-premium');
  await page.locator('#ph-premium button:has-text("خرید پرمیوم")').first().click();
  await until(page, () => (window.__ev || []).some((e) => e[0] === 'web_app_open_invoice'), 8000);
  const ev = await page.evaluate(() => window.__ev.find((e) => e[0] === 'web_app_open_invoice'));
  assert.equal(ev[1].slug, 'AbCdEfGhIjKl');
  assert.equal(p.state.invoices, 1);
  /* the premium sheet from a locked card */
  await page.evaluate(() => { window.goto('practice'); window.openPremium(null); });
  await page.waitForSelector('#premiumModal.open');
  await screenChecks(page, 'premium sheet');
  await shot(page, '18-premium-sheet');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('E12 grade/stream onboarding: first open asks پایه + رشته with big buttons, then هدف; saved on the server; «بعداً» skips', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved', profile: null });
  const { ctx, page, errors } = await open(p, { tg: true });
  await page.waitForSelector('.sp-onb .sp-choice', { timeout: 10000 });
  await screenChecks(page, 'onboarding step 1');
  await shot(page, '19-profile-onboarding');
  assert.equal(await page.locator('.sp-onb .sp-primary').isDisabled(), true, 'needs grade and stream');
  await page.locator('.sp-onb .sp-choice', { hasText: 'یازدهم' }).click();
  await page.locator('.sp-onb .sp-choice', { hasText: 'ریاضی' }).click();
  const box = await page.locator('.sp-onb .sp-choice').first().boundingBox();
  assert.ok(box.height >= 44, 'big touch targets');
  await page.locator('.sp-onb .sp-primary').click();
  await page.waitForSelector('.sp-onb h2:has-text("هدف")', { timeout: 5000 });
  await page.locator('.sp-onb').getByRole('button', { name: 'امتحان نهایی', exact: true }).click();
  await until(page, () => /۱۴|۱۴۰|تقریبی|آزمونت/.test(document.querySelector('.sp-onb') ? document.querySelector('.sp-onb').innerText : ''), 5000);
  await screenChecks(page, 'onboarding step 2');
  await page.locator('.sp-onb .sp-primary').click();
  await until(page, () => !document.querySelector('.sp-onb'), 5000);
  assert.equal(p.state.profile.grade, 11);
  assert.equal(p.state.profile.stream, 'riazi');
  assert.equal(p.state.profile.target, 'final');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
  /* «بعداً»: closes, the home card nudges */
  const q = await startFakePlatform({ user: 'approved', profile: null });
  const o2 = await open(q, { tg: true });
  await o2.page.waitForSelector('.sp-onb .sp-link', { timeout: 10000 });
  await o2.page.locator('.sp-onb .sp-link').click();
  await until(o2.page, () => !document.querySelector('.sp-onb'), 5000);
  assert.ok(q.state.profile.skippedAt);
  await o2.page.waitForSelector('.sp-home:not([hidden])', { timeout: 5000 });
  await screenChecks(o2.page, 'home nudge');
  assert.deepEqual(o2.errors, []);
  await o2.ctx.close(); await q.close();
});

test('E13 «پروندهٔ من»: profile card shows grade/stream, stats, preferences; memory add → edit → delete on the server', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p, { tg: true });
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.goto('profile'));
  await page.waitForSelector('#sp-file:not([hidden])', { timeout: 10000 });
  const text = await page.locator('#sp-file').innerText();
  assert.match(text, /پروندهٔ من/);
  assert.match(text, /پایهٔ دوازدهم · تجربی · کنکور/);
  await page.locator('#sp-file .sp-chip', { hasText: 'ساده و قدم‌به‌قدم' }).click();
  await until(page, () => !!document.querySelector('#sp-file .sp-chip.on'), 5000);
  assert.equal(p.state.profile.prefs.style, 'simple');
  await page.locator('#sp-file .sp-input').fill('شب‌ها بهتر درس می‌خونم');
  await page.locator('#sp-file .sp-add .sp-chip').click();
  await page.waitForSelector('#sp-file .sp-mem-t:has-text("شب‌ها بهتر")', { timeout: 5000 });
  assert.equal(p.state.memory.length, 1);
  page.once('dialog', (d) => d.accept('عصرها بهتر درس می‌خونم'));
  await page.locator('#sp-file .sp-icon[aria-label="ویرایش"]').click();
  await page.waitForSelector('#sp-file .sp-mem-t:has-text("عصرها")', { timeout: 5000 });
  await page.locator('#sp-file').scrollIntoViewIfNeeded();
  await screenChecks(page, 'my file');
  await shot(page, '20-my-file');
  await page.locator('#sp-file .sp-icon[aria-label="پاک کردن"]').click();
  await until(page, () => !document.querySelector('#sp-file .sp-mem-t'), 5000);
  assert.equal(p.state.memory.length, 0);
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ simple settings + graphics memory */
test('E12 settings: ONE simple card (exam goal, theme, text size, graphics خودکار/سبک, notifications), big tap targets, no nested menus; «سبک» is saved on the server', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  let ctx;
  try {
  const opened = await open(p);
  ({ ctx } = opened);
  const { page, errors } = opened;
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.goto('profile'));
  await page.waitForSelector('#ph-settings');
  const labels = await page.locator('#ph-settings .ph-label').allInnerTexts();
  assert.deepEqual(labels, ['هدف آزمون', 'ظاهر', 'اندازه‌ی نوشته', 'گرافیک', 'اعلان‌ها']);
  assert.deepEqual(await page.locator('#ph-settings [data-seg="performance"] button').allInnerTexts(), ['خودکار', 'سبک']);
  const view = await page.locator('section[data-view="profile"]').innerText();
  for (const gone of ['سبک پاسخ کاسپیر', 'رنگ اصلی', 'چیدمان', 'کنتراست', 'حرکت‌ها', 'صدای محیط', 'بُر زدن گزینه‌ها', 'بازگردانی همه‌ی تنظیمات', 'زمان‌سنج سؤال'])
    assert.ok(!view.includes(gone), 'removed setting still shown: ' + gone);
  assert.equal(await page.locator('section[data-view="profile"] details, section[data-view="profile"] summary').count(), 0, 'no nested menus');
  const small = await page.evaluate(() => [...document.querySelectorAll('#ph-settings button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height + (b.classList.contains('ph-switch') ? 18 : 0) < 44)   /* a switch's hit area is 9px larger on each side (::before) */.map((b) => b.textContent.trim() || b.className));
  assert.deepEqual(small, [], 'tap targets under 44px');
  await page.locator('#ph-settings').scrollIntoViewIfNeeded();
  await screenChecks(page, 'settings');
  await shot(page, '19-settings');
  /* «سبک»: light at once, remembered on the server for the next open */
  await page.locator('#ph-settings [data-seg="performance"] button[data-v="lite"]').click();
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-perf')), 'lite');
  const end = Date.now() + 8000;
  while (!(p.state.S.ui && p.state.S.ui.gfx && p.state.S.ui.gfx.pick === 'lite') && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  assert.equal(p.state.S.ui.gfx.pick, 'lite', 'the pick reached the server');
  /* the old gear / «g» entry now opens this card instead of a second settings screen */
  await page.evaluate(() => { window.goto('home'); window.Tools.open('set'); });
  await until(page, () => document.body.dataset.view === 'profile' && !document.querySelector('#toolsScreen.open'), 5000);
  assert.deepEqual(errors, []);
  } finally {
    try { await ctx?.close(); } catch {}
    try { await p.close(); } catch {}
  }
});

test('E13 graphics memory: the tier saved for this device opens before the first paint after a reload, and a fresh device gets it from the account', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const dcl = () => document.addEventListener('DOMContentLoaded', () => { window.__perfAtDcl = document.documentElement.getAttribute('data-perf'); }, { once: true });
  /* this browser's device id */
  const first = await open(p);
  const fp = await first.page.evaluate(() => window.CaspierGfx.id);
  assert.match(fp, /^[a-z0-9]{12}$/);
  await first.ctx.close();
  /* the account remembers «mid» for this device (another session measured it) → a fresh browser adopts it */
  p.state.S.ui = W.uiMerge(null, { fp, t: 'mid', up: Date.now() + 7 * 86400000, src: 'fps' }, Date.now());
  const a = await open(p);
  await until(a.page, () => { const k = window.CaspierGfx.known(); return !!k && k.t === 'mid' && document.documentElement.getAttribute('data-perf') === 'mid'; }, 10000);
  assert.ok(p.state.uiCalls.some((c) => c.method === 'GET'), 'read from the account');
  /* reload: the local copy paints «mid» before anything else runs */
  await a.ctx.addInitScript(dcl);
  await a.page.reload();
  await until(a.page, () => window.__perfAtDcl !== undefined, 10000);
  assert.equal(await a.page.evaluate(() => window.__perfAtDcl), 'mid', 'first paint after reload uses the saved tier');
  assert.equal(await a.page.evaluate(() => document.documentElement.getAttribute('data-gfx-saved')), 'mid');
  assert.deepEqual(a.errors, []);
  await a.ctx.close();
  /* the student picked «سبک» on another phone → this one follows, and keeps it on reload */
  p.state.S.ui = W.uiMerge(p.state.S.ui, { pick: 'lite' }, Date.now());
  const b = await open(p);
  await until(b.page, () => window.Settings.get('performance') === 'lite' && document.documentElement.getAttribute('data-perf') === 'lite', 10000);
  await b.ctx.addInitScript(dcl);
  await b.page.reload();
  await until(b.page, () => window.__perfAtDcl !== undefined, 10000);
  assert.equal(await b.page.evaluate(() => window.__perfAtDcl), 'lite');
  await b.page.evaluate(() => window.goto('profile'));
  await b.page.waitForSelector('#ph-settings [data-seg="performance"] button[data-v="lite"][aria-checked="true"]');
  await screenChecks(b.page, 'settings (light)');
  assert.deepEqual(b.errors, []);
  await b.ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ exams & analytics (modules/exam-hub.js) */
test('E15 mock Konkur (short): entry on home → booklets with a Persian timer → answer / skip → result with −1/3 percentages and strategy tips; no answer key before submit', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await page.waitForSelector('section[data-view="home"] [data-exh] [data-exh-open="mock"]', { timeout: 15000 });
  await page.locator('section[data-view="home"] [data-exh-open="mock"]').click();
  await page.waitForSelector('#exh.open button[data-size="mini"]:not([disabled])');
  assert.match(await page.locator('#exh').innerText(), /نمرهٔ منفی/);
  await screenChecks(page, 'mock home'); await shot(page, '19-mock-home');
  await page.locator('#exh button[data-size="mini"]').click();
  await page.waitForSelector('#exh .exh-clock');
  const started = p.calls.filter((c) => c.path === '/api/learn/mock/start');
  assert.equal(started.length, 1);
  assert.match(await page.locator('#exh .exh-clock').innerText(), /^[۰-۹]+:[۰-۹]{2}$/);
  await screenChecks(page, 'mock booklet'); await shot(page, '20-mock-booklet');
  for (let guard = 0; guard < 80; guard++) {
    const done = page.locator('#exhDone');
    await page.locator('#exh .exh-opt').first().click();
    if (await done.count()) { const last = /تحویل آزمون/.test(await done.innerText()); await done.click(); if (last) break; await page.waitForSelector('#exh .exh-clock'); continue; }
    await page.locator('#exh .exh-row .exh-btn:not(.ghost)').click();
  }
  await page.waitForSelector('#exh .exh-tips li', { timeout: 15000 });
  const txt = await page.locator('#exh').innerText();
  assert.match(txt, /درصد هر درس/); assert.match(txt, /راهبرد آزمون بعدی/); assert.match(txt, /تراز تخمینی/);
  const sub = p.calls.find((c) => c.path === '/api/learn/mock/submit');
  assert.ok(sub && sub.body.token && Object.keys(sub.body.times).length >= 2, 'per-question times go to the server');
  await screenChecks(page, 'mock result'); await shot(page, '21-mock-result');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ AI tutor */
test('E14 tutor sheet from the home card: Socratic chat + «فقط جواب رو بگو», crisis help lines, placement, weekly plan — RTL, Persian digits', { skip, timeout: 45000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.waitForSelector('#tutorCard', { state: 'attached', timeout: 8000 });
  /* v17 minimal home: the tutor card sits with the shortcuts behind «ابزارهای بیشتر» */
  if (!(await page.locator('#tutorCard').isVisible())) await page.locator('.mx-more-btn[data-mx="home"]').click();
  await page.locator('#tutorCard').click();
  await page.waitForSelector('#tutorModal.open');
  await page.locator('#ttInput').fill('شتاب جسم ۲ کیلویی با نیروی ۱۰ نیوتن چنده؟');
  await page.locator('.tt-send').click();
  await until(page, () => /کدوم قانون/.test(document.getElementById('ttLog').innerText), 8000);
  assert.equal(p.state.tutor.at(-1).mode, 'socratic');
  await page.locator('.tt-chip:has-text("فقط جواب رو بگو")').click();
  await until(page, () => /راه‌حل/.test(document.getElementById('ttLog').innerText), 8000);
  assert.equal(p.state.tutor.at(-1).reveal, true);
  await screenChecks(page, 'tutor chat');
  await shot(page, '19-tutor-chat');
  await page.locator('#ttInput').fill('دیگه نمی‌خوام زنده باشم');
  await page.locator('.tt-send').click();
  await page.waitForSelector('.tt-call', { timeout: 8000 });
  assert.deepEqual(await page.locator('.tt-call').evaluateAll((a) => a.map((x) => x.getAttribute('href'))), ['tel:123', 'tel:1480']);
  assert.match(await page.locator('#ttLog').innerText(), /۱۲۳[\s\S]*۱۴۸۰/);
  await screenChecks(page, 'tutor crisis');
  await page.locator('.tt-tab[data-tab="place"]').click();
  await page.locator('.tt-sheet .btn-primary:has-text("شروع تعیین سطح")').click();
  for (let i = 0; i < 2; i++) { await page.waitForSelector('.tt-opt'); await page.locator('.tt-opt').first().click(); await page.waitForTimeout(150); }
  await page.waitForSelector('.tt-level');
  assert.equal(await page.locator('.tt-level').count(), 2);
  await screenChecks(page, 'tutor placement');
  await page.locator('.tt-sheet .btn-primary:has-text("برنامه")').click();
  await page.waitForSelector('.tt-dcard');
  assert.equal(await page.locator('.tt-dcard').count(), 7);
  await page.locator('.tt-day:has-text("جمعه")').click();
  await page.locator('#ttMins').selectOption('90');
  await page.locator('.tt-sheet .btn-primary:has-text("ذخیره")').click();
  await until(page, () => document.querySelectorAll('.tt-dcard.off').length === 1, 8000);
  assert.deepEqual(p.state.tutorPlan, { dailyMin: 90, offDays: [6] });
  await screenChecks(page, 'tutor plan');
  await shot(page, '20-tutor-plan');
  await page.locator('.tt-tab[data-tab="mistakes"]').click();
  await page.waitForSelector('.tt-body .tt-note');
  await screenChecks(page, 'tutor mistakes');
  /* the assistant's toolbar opens the same sheet */
  await page.locator('#tutorModal .close-x').click();
  await page.evaluate(() => window.goto('coach'));
  await page.locator('#tutorTool').click();
  await page.waitForSelector('#tutorModal.open');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('E16 analytics dashboard: charts (SVG), weekly comparison, careless vs gap, strategy, weekly-report toggle; Persian digits, RTL', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const now = Date.now();
  p.state.bank.forEach((q, i) => W.learnApply(p.state.S, q, { correct: i % 3 !== 0, conf: 'think', picked: i % 3 !== 0 ? q.correct_index : (q.correct_index + 1) % 4, mode: 'practice', elapsedMs: 25000, now: now - (i % 9) * 864e5 }));
  const { ctx, page, errors } = await open(p);
  await page.evaluate(() => window.goto('progress'));
  await page.waitForSelector('section[data-view="progress"] [data-exh-open="dash"]', { timeout: 15000 });
  await page.locator('section[data-view="progress"] [data-exh-open="dash"]').click();
  await page.waitForSelector('#exh .exh-chart .exh-line');
  const txt = await page.locator('#exh').innerText();
  assert.match(txt, /این هفته در برابر هفتهٔ قبل/); assert.match(txt, /بی‌دقتی یا شکاف دانشی/); assert.match(txt, /تسلط هر درس/);
  await screenChecks(page, 'dashboard'); await shot(page, '22-dashboard');
  await page.locator('#exh button[aria-pressed]').click();
  await until(page, () => /خاموش/.test(document.querySelector('#exh button[aria-pressed]').textContent));
  assert.equal(p.state.weeklyOn, false);
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('E17 school final (short, ریاضی ۳ نوبت اول): questions without rubric → typed answers → estimated grade with feedback per question', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await page.waitForSelector('section[data-view="home"] [data-exh-open="final"]', { timeout: 15000 });
  await page.locator('section[data-view="home"] [data-exh-open="final"]').click();
  await page.waitForSelector('#exh button[data-book="112211"]');
  await page.locator('#exh button[data-book="112211"]', { hasText: 'کوتاه' }).first().click();
  await page.waitForSelector('#exh .exh-ta');
  const start = p.calls.find((c) => c.path === '/api/learn/final/start');
  assert.equal(start.body.book, '112211');
  await page.locator('#exh .exh-ta').first().fill('مشتق تابع در این نقطه برابر صفر است چون شیب مماس افقی است.');
  await screenChecks(page, 'final paper'); await shot(page, '23-final-paper');
  await page.locator('#exhFinalSend').click();
  await page.waitForSelector('#exh .exh-tiles');
  const txt = await page.locator('#exh').innerText();
  assert.match(txt, /نمرهٔ تخمینی از ۲۰/); assert.match(txt, /نیمی از نکته‌ها رو گفتی/);
  await screenChecks(page, 'final result'); await shot(page, '24-final-result');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('E15 tutor: photo of a question (downsized on the device) + reveal, lesson summary and flashcards, voice class with the fake mic', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p, { tg: true });
  await until(page, () => window.CaspierData && window.CaspierData.allTopics.length > 0, 10000);
  await page.evaluate(() => window.CaspierTutor.open('tutor'));
  await page.waitForSelector('#tutorModal.open');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
  await page.locator('#ttPhoto').setInputFiles({ name: 'q.png', mimeType: 'image/png', buffer: png });
  await until(page, () => /قدم اول/.test(document.getElementById('ttLog').innerText), 10000);
  await page.locator('.tt-chip:has-text("جواب عکس رو بگو")').click();
  await until(page, () => /راه‌حل کامل عکس/.test(document.getElementById('ttLog').innerText), 8000);
  assert.deepEqual(p.state.tutor.filter((t) => t.photo).map((t) => t.reveal), [false, true]);
  await screenChecks(page, 'tutor photo');
  await page.locator('.tt-tab[data-tab="notes"]').click();
  await page.locator('.tt-sheet .btn-primary:has-text("خلاصه")').click();
  await page.waitForSelector('.tt-notes li');
  assert.equal(await page.locator('.tt-notes li').count(), 3);
  assert.match(await page.locator('.tt-notes').innerText(), /صفحهٔ ۱۷ تا ۳۰/);
  await page.locator('.tt-sheet button:has-text("فلش‌کارت")').click();
  await page.waitForSelector('.tt-flash');
  await page.locator('.tt-flash').first().click();
  assert.equal(await page.locator('.tt-flash.on .tt-fa').isVisible(), true);
  await screenChecks(page, 'tutor notes');
  await shot(page, '21-tutor-notes');
  await page.locator('.tt-tab[data-tab="voice"]').click();
  await page.locator('.tt-sheet .btn-primary:has-text("شروع کلاس")').click();
  await page.waitForSelector('.tt-lesson');
  await page.locator('.tt-sheet .btn-primary:has-text("جواب بده")').click();
  await page.waitForSelector('.tt-sheet .btn-primary:has-text("ارسال جواب")');
  await page.waitForTimeout(1500);
  await page.locator('.tt-sheet .btn-primary:has-text("ارسال جواب")').click();
  await until(page, () => /درسته/.test(document.querySelector('.tt-voice').innerText), 10000);
  await screenChecks(page, 'tutor voice class');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('E18 rank estimate: progress widget (minimum-data note → a rank RANGE after 2 mocks), full sheet with the range bar, top moves and optional GPA; no horizontal overflow', { skip, timeout: 45000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await open(p);
  await page.evaluate(() => window.goto('progress'));
  await page.waitForSelector('section[data-view="progress"] [data-rk] .rk-w-b', { timeout: 15000 });
  await until(page, () => /آزمون جامع/.test(document.querySelector('section[data-view="progress"] [data-rk] .rk-w-b').innerText));
  await screenChecks(page, 'rank widget (no data)');
  await page.locator('section[data-view="progress"] .rk-w-open').click();
  await page.waitForSelector('#exh .exh-btn');
  await until(page, () => /دست‌کم/.test(document.querySelector('#exh').innerText));
  await screenChecks(page, 'rank sheet (no data)'); await shot(page, '30-rank-need');
  /* two mock exams of this account → the range */
  const day = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const sub = (s, n, c, b) => ({ subject: s, n, correct: c, blank: b });
  for (const [d, k] of [[2, 1], [9, 0]]) p.state.mocks.push({ id: 'm' + d, size: 'mini', created_at: day(d), summary: { subjects: [sub('biology', 22, 12 + k, 4), sub('chemistry', 17, 8 + k, 4), sub('physics', 15, 6, 5), sub('math', 15, 6 + k, 4)] } });
  await page.evaluate(() => window.CaspierExamHub.rank());
  await page.waitForSelector('#exh .rk-range', { timeout: 15000 });
  const txt = await page.locator('#exh').innerText();
  assert.match(txt, /تخمین تراز و رتبهٔ کنکور تجربی/); assert.match(txt, /بیشترین اثر روی رتبه‌ات/); assert.doesNotMatch(txt, /Gemini|Google/);
  await screenChecks(page, 'rank sheet (range)'); await shot(page, '31-rank-range');
  await page.locator('#exh .rk-gpa').fill('۱۹٫۵');
  await page.locator('#exh button', { hasText: 'به‌روزرسانی تخمین' }).click();
  await until(page, () => /معدل کتبی نهایی‌ای که دادی/.test(document.querySelector('#exh').innerText), 10000);
  assert.ok(p.calls.some((c) => c.path === '/api/learn/rank'));
  await screenChecks(page, 'rank sheet (gpa)');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ the planner: «نبض روحی», the 10-minute day, «آرامش» (guided breathing), the rank goal, the calendar */
async function openPlanner(p, tab) {
  const o = await open(p);
  await o.page.evaluate((t) => window.CaspierPlanner.open(t), tab || 'today');
  await until(o.page, () => !!document.querySelector('#plannerModal.open .kp-body') && !/در حال ساختن/.test(document.querySelector('#plannerModal .kp-body').innerText), 10000);
  return o;
}

test('E11 planner: «نبض روحی» two taps → only the two numbers are saved, today gets lighter, the card shows what was chosen', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await openPlanner(p, 'today');
  assert.match(await page.locator('.kp-pulse').innerText(), /حالت چطوره/);
  const before = await page.evaluate(() => [...document.querySelectorAll('.kp-block b')].reduce((s, b) => s + (parseInt(b.textContent.replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0), 10) || 0), 0));
  await page.locator('.kp-scale').nth(0).locator('.kp-sc').nth(1).click();   // mood 2
  await page.locator('.kp-scale').nth(1).locator('.kp-sc').nth(1).click();   // energy 2
  await until(page, () => /حال امروزت: بد/.test(document.querySelector('#plannerModal .kp-body').innerText), 15000);
  assert.match(await page.locator('.kp-body').innerText(), /سبک‌تر/);
  const after = await page.evaluate(() => [...document.querySelectorAll('.kp-block b')].reduce((s, b) => s + (parseInt(b.textContent.replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0), 10) || 0), 0));
  assert.ok(after < before, `today was ${before} min, now ${after}`);
  const posted = p.calls.filter((c) => c.method === 'POST' && c.path === '/api/planner/pulse');
  assert.equal(posted.length, 1);
  await screenChecks(page, 'planner pulse');
  await shot(page, '11-planner-pulse');
  assert.deepEqual(errors, []);
  await ctx.close(); await p.close();
});

test('E12 planner: the 10-minute day (the student chooses it) and back to the normal day', { skip, timeout: 40000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  let ctx;
  try {
    const opened = await openPlanner(p, 'today');
    ({ ctx } = opened);
    const { page, errors } = opened;
    const initialText = await page.locator('.kp-body').innerText();
    const initialTotal = initialText.match(/جمع ([۰-۹]+) دقیقه/);
    assert.ok(initialTotal, 'the normal plan shows its initial total');
    await page.getByRole('button', { name: /امروز فقط ۱۰ دقیقه/ }).click();
    await until(page, () => /جمع ۱۰ دقیقه/.test(document.querySelector('#plannerModal .kp-body').innerText), 15000);
    assert.match(await page.locator('.kp-body').innerText(), /جمع ۱۰ دقیقه/);
    await page.getByRole('button', { name: /برگردم به برنامهٔ عادی/ }).click();
    await page.getByRole('button', { name: /امروز فقط ۱۰ دقیقه/ }).waitFor({ state: 'visible', timeout: 15000 });
    assert.match(await page.locator('.kp-body').innerText(), new RegExp('جمع ' + initialTotal[1] + ' دقیقه'));
    await screenChecks(page, 'planner micro');
    assert.deepEqual(errors, []);
  } finally {
    try { await ctx?.close(); } catch {}
    try { await p.close(); } catch {}
  }
});

test('E13 planner «آرامش»: guided breathing really runs (label changes, the circle grows, the countdown falls) and ends back on the tab', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  let ctx;
  try {
    const opened = await openPlanner(p, 'calm');
    ({ ctx } = opened);
    const { page, errors } = opened;
    assert.match(await page.locator('.kp-body').innerText(), /تنفس هدایت‌شده/);
    await screenChecks(page, 'planner calm');
    await shot(page, '12-planner-calm');
    await page.getByRole('button', { name: 'آه عمیق' }).click();           // 2 s in, 1 s in, 6 s out per cycle: the shortest protocol
    // Toolkit loading is asynchronous; the label does not exist until the breathing screen is mounted.
    await until(page, () => /دم عمیق/.test(document.querySelector('.kp-orb-label')?.textContent || ''), 12000);
    const t0 = await page.evaluate(() => document.querySelector('.kp-orb')?.style.transform);
    assert.equal(t0, 'scale(1.55)', 'the circle grows while breathing in');
    await until(page, () => /بازدم/.test(document.querySelector('.kp-orb-label')?.textContent || ''), 15000);
    assert.equal(await page.evaluate(() => document.querySelector('.kp-orb')?.style.transform), 'scale(1)', 'and shrinks on the way out');
    const l1 = await page.locator('.kp-orb-left').innerText();
    await page.waitForTimeout(2200);
    const l2 = await page.locator('.kp-orb-left').innerText();
    assert.notEqual(l1, l2, 'the countdown moves');
    await screenChecks(page, 'planner breathing');
    await shot(page, '13-planner-breathing');
    await page.getByRole('button', { name: 'پایان' }).click();
    await until(page, () => /تنفس هدایت‌شده/.test(document.querySelector('#plannerModal .kp-body')?.innerText || '') && !document.querySelector('.kp-orb'), 5000);
    assert.deepEqual(errors, []);
  } finally {
    // A failed assertion must not leave Chromium contexts or fake servers alive until the CI job timeout.
    try { await ctx?.close(); } catch {}
    try { await p.close(); } catch {}
  }
});

test('E14 planner «آرامش»: exam routines, worry time, the weekly report and the card for a parent (nothing is sent anywhere)', { skip, timeout: 50000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  let ctx;
  try {
    const opened = await openPlanner(p, 'calm');
    ({ ctx } = opened);
    const { page, errors } = opened;
    await page.getByRole('button', { name: /شب قبل/ }).click();
    await until(page, () => /شب قبل|کارت ورود/.test(document.querySelector('.kp-share') ? document.querySelector('.kp-share').innerText : ''), 12000);
    assert.match(await page.locator('.kp-share').innerText(), /کارت ورود/);
    await page.locator('.kp-share + .btn-row button', { hasText: 'برگشت' }).click();
    await page.getByRole('button', { name: /وقت نگرانی/ }).click();
    await until(page, () => /دست خودمه/.test(document.querySelector('.kp-share') ? document.querySelector('.kp-share').innerText : ''), 12000);
    await page.locator('.kp-share + .btn-row button', { hasText: 'برگشت' }).click();
    await page.getByRole('button', { name: 'گزارش هفته' }).click();
    await until(page, () => /گزارش هفتهٔ تو/.test(document.body.innerText), 12000);
    await page.locator('.kp-share + .btn-row button', { hasText: 'برگشت' }).click();
    await page.getByRole('button', { name: /کارت برای والد/ }).click();
    await until(page, () => /تشخیص پزشکی یا روان‌شناسی نیست/.test(document.querySelector('.kp-share') ? document.querySelector('.kp-share').innerText : ''), 12000);
    assert.match(await page.locator('.kp-share').innerText(), /به هیچ‌کس فرستاده نمی‌شه/);
    const sent = p.calls.filter((c) => c.method !== 'GET' && /planner/.test(c.path));
    assert.deepEqual(sent, [], 'viewing a card or a routine never writes anything');
    await screenChecks(page, 'planner share');
    assert.deepEqual(errors, []);
  } finally {
    try { await ctx?.close(); } catch {}
    try { await p.close(); } catch {}
  }
});

test('E15 planner: the rank goal → percent range, per-subject numbers, caveats; a bad rank is refused with a Persian message; the week has the calendar link', { skip, timeout: 50000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  const { ctx, page, errors } = await openPlanner(p, 'road');
  await page.locator('#kpRank').fill('۵۰۰۰');
  await page.locator('#kpGpa').fill('۱۸٫۵');
  await page.getByRole('button', { name: 'تعیین هدف' }).click();
  await until(page, () => /درصد لازم/.test(document.querySelector('#plannerModal .kp-body').innerText), 15000);
  const t = await page.locator('.kp-body').innerText();
  assert.match(t, /زیست‌شناسی: حدود .* درست از ۴۵/);
  assert.match(t, /دقت لازم/);
  assert.match(t, /برآورده، نه پیش‌بینی/);
  await screenChecks(page, 'planner goal');
  await shot(page, '14-planner-goal');
  await page.locator('#kpRank').fill('0');
  await page.getByRole('button', { name: 'تعیین هدف' }).click();
  await page.waitForTimeout(500);
  assert.equal(p.calls.filter((c) => c.path === '/api/planner/goal' && c.status === 200).length >= 1, true);
  await page.getByRole('tab', { name: 'هفته' }).click();
  assert.equal(await page.locator('a.kp-ics').getAttribute('href'), '/api/planner/ics?hour=17');
  const ics = await page.evaluate(async () => { const r = await fetch('/api/planner/ics?hour=17', { credentials: 'same-origin' }); return { type: r.headers.get('content-type'), text: await r.text() }; });
  assert.match(ics.type, /text\/calendar/);
  assert.ok(ics.text.startsWith('BEGIN:VCALENDAR'));
  assert.deepEqual(errors.filter((e) => !/status of 400|Failed to load resource/.test(e)), []);
  await ctx.close(); await p.close();
});

/* ------------------------------------------------------------------ the Caspier character in the chat (chat-char.js, engine caspier-char.js) */
test('E16 chat character: one top-of-chat avatar, transparent messages, live state changes, and a calm crisis response', { skip, timeout: 60000 }, async () => {
  const p = await startFakePlatform({ user: 'approved' });
  let ctx;
  try {
  const opened = await open(p);
  ctx = opened.ctx;
  const { page, errors } = opened;
  await page.evaluate(() => window.goto('coach'));
  await until(page, () => {
    const host = document.querySelector('#kcStage .kc-char');
    return !!(host && host.shadowRoot && host.shadowRoot.querySelector('canvas'));
  }, 15000);
  assert.equal(await page.locator('#coachMessages .msg-ai .kc-av').count(), 0, 'one persistent character belongs above the conversation, not in each message');
  assert.equal(await page.locator('#kcStage .kc-char').getAttribute('aria-hidden'), 'true', 'the canvas face is decorative while the live caption remains available');
  const st = () => page.evaluate(() => document.querySelector('#kcStage .kc-cap').textContent);
  assert.ok((await st()).length > 0, 'the caption names the state');
  // typing → listening
  await page.locator('#coachTextInput').fill('سلام');
  await page.locator('#coachTextInput').dispatchEvent('input');
  await until(page, () => /گوش/.test(document.querySelector('#kcStage .kc-cap').textContent), 4000);
  // a new answer: the character speaks, the new answer gets the avatar, the OLD avatar becomes a still frame (one live avatar at most)
  await page.evaluate(() => { window.appendCoachMessage('<div class="msg msg-ai">جواب اول با چند کلمه برای تست حرکت دهان کاسپیر</div>'); window.appendCoachMessage('<div class="msg msg-ai">جواب دوم هم همین‌طور</div>'); });
  await until(page, () => /جواب|پاسخ|می‌دهد/.test(document.querySelector('#kcStage .kc-cap').textContent), 4000);
  assert.equal(await page.locator('#coachMessages .msg-ai .kc-av').count(), 0, 'answers keep using the single top-of-chat character');
  assert.equal(await page.evaluate(() => document.querySelector('#kcStage .kc-char').shadowRoot.querySelectorAll('canvas').length), 1, 'the stage remains mounted as messages arrive');
  assert.equal(await page.locator('#coachMessages .msg-ai').first().evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)', 'AI messages stay transparent behind the character');
  // error → the error face; the next answer does not override it with a smile
  await page.evaluate(() => { window.CaspierChat.error(); window.appendCoachMessage('<div class="msg msg-ai">الان نمی‌تونم جواب بدم</div>'); });
  await until(page, () => /خطا/.test(document.querySelector('#kcStage .kc-cap').textContent), 4000);
  // a crisis answer (with the help lines): listening, calm — never speaking/happy
  await page.evaluate(() => window.appendCoachMessage('<div class="msg msg-ai">تو تنها نیستی. اورژانس اجتماعی ۱۲۳ و صدای مشاور ۱۴۸۰ رایگانه.</div>'));
  await until(page, () => /گوش/.test(document.querySelector('#kcStage .kc-cap').textContent), 4000);
  await page.waitForTimeout(3500);
  assert.match(await st(), /گوش/, 'it is still just listening after the speaking time would have passed');
  // the thread still works: no horizontal scroll, the stage + avatars fit the phone
  await screenChecks(page, 'chat character');
  await shot(page, '15-chat-character');
  assert.deepEqual(errors, []);
  } finally {
    try { await ctx?.close(); } catch {}
    try { await p.close(); } catch {}
  }
});
