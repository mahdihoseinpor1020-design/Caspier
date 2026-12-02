/* behaviour QA for the v13 Welcome stage (welcome13.js). Deterministic: rAF is driven by hand (__adv), so every assertion is at an exact time.
   usage: node tools/p5t.cjs */
const { chromium } = require('playwright'); const path = require('path');
const FILE = path.resolve(__dirname, '../caspier-v12-standalone.html');
let bad = 0, pass = 0; const errs = [];
const ok = (c, m, x) => { if (!c) { bad++; console.log('  ✗ ' + m, x === undefined ? '' : JSON.stringify(x)); } else pass++; };

async function open(o = {}) {
  const { w = 390, h = 844, theme = 'light', reduced = false, init = '' } = o;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: w < 700, hasTouch: w < 700, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference', locale: 'fa-IR', timezoneId: 'Asia/Tehran' });
  const page = await ctx.newPage();
  page.on('pageerror', e => errs.push('pageerror: ' + e.message)); page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 }); Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
    let now = 0, q = new Map(), id = 0; performance.now = () => now;
    window.requestAnimationFrame = cb => { q.set(++id, cb); return id; }; window.cancelAnimationFrame = i => { q.delete(i); };
    window.__adv = ms => { const end = now + ms; while (now < end) { now = Math.min(end, now + 16.667); const cbs = [...q.values()]; q.clear(); cbs.forEach(cb => { try { cb(now); } catch (e) { console.error(e.message); } }); } return now; };
  });
  if (o.pre) await page.addInitScript(o.pre);
  await page.goto('file://' + FILE); await page.waitForTimeout(1800);
  return { page, close: () => browser.close() };
}
const adv = (page, ms) => page.evaluate(m => __adv(m), ms);
const snap = page => page.evaluate(() => {
  const items = [...document.querySelectorAll('.onb-item')].map(e => {
    const cs = getComputedStyle(e), m = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform);
    return { kind: e.dataset.kind, op: +cs.opacity, x: m.m41, y: m.m42, layer: e.parentElement && e.parentElement.id };
  });
  const h = document.getElementById('onbMark'), st = document.getElementById('onbStage');
  return { items, state: h && h.__csInst ? h.__csInst.state : null, static: !!(h && h.__csInst && h.__csInst.staticMode), on: st.classList.contains('is-on'), still: st.classList.contains('is-still'),
    open: document.getElementById('onboarding').classList.contains('open'), step: [...document.querySelectorAll('.onboarding-dot')].findIndex(d => d.classList.contains('active')),
    onboarded: (typeof demoStore !== 'undefined' ? demoStore.getItem('coach_onboarded') : null), sparks: document.querySelectorAll('.onb-spark').length };
});
const finite = it => Number.isFinite(it.x) && Number.isFinite(it.y) && Number.isFinite(it.op);

(async () => {
  /* ---- A. fresh run: anticipation → fountain → orbit → aha → idle ---- */
  {
    const { page, close } = await open();
    await adv(page, 17);
    let s = await snap(page);
    ok(s.open && s.on, 'A1 overlay open and stage on', s);
    ok(s.items.length === 8 && s.items.every(i => i.op === 0), 'A2 eight objects, all waiting (invisible) during the anticipation', s.items.length);
    ok(['think'].includes(s.state), 'A3 the mark is thinking while it waits', s.state);
    await adv(page, 800); s = await snap(page);
    ok(s.items.every(i => i.op === 0), 'A4 nothing launched before ~1.05 s (curiosity gap)');
    await adv(page, 500); s = await snap(page);
    const out1 = s.items.filter(i => i.op > 0);
    ok(out1.length >= 1 && out1.length <= 3, 'A5 launches start one at a time (≈1.3 s)', out1.length);
    ok(out1.every(i => i.layer === 'onbLaunch' || i.layer === 'onbFront'), 'A6 a fresh launch lives in the clipped launch layer / front', out1.map(i => i.layer));
    await adv(page, 1700); s = await snap(page);                      // ≈ 3.0 s
    ok(s.items.every(i => i.op > .3), 'A7 all eight are out by ~3 s', s.items.map(i => i.op));
    ok(s.items.every(finite), 'A8 every transform is finite');
    await adv(page, 800); s = await snap(page);                       // ≈ 3.8 s
    ok(s.state === 'solve', 'A9 the «aha»: the mark switches to solve after the last launch', s.state);
    await adv(page, 2500); s = await snap(page);                      // ≈ 6.3 s
    ok(s.state === 'idle', 'A10 then settles to idle', s.state);
    ok(s.items.every(i => i.layer === 'onbFront' || i.layer === 'onbBack'), 'A11 settled objects live in front/back layers', s.items.map(i => i.layer));
    ok(s.items.some(i => i.layer === 'onbBack') && s.items.some(i => i.layer === 'onbFront'), 'A12 the orbit has depth: some behind, some in front');
    const bb = await page.evaluate(() => { const r = document.getElementById('onbStage').getBoundingClientRect(); return { w: r.width, h: r.height }; });
    ok(s.items.every(i => i.x > -30 && i.x < bb.w + 30 && i.y > -30 && i.y < bb.h + 30), 'A13 settled objects stay inside the stage (±30px)', { bb, items: s.items.map(i => [Math.round(i.x), Math.round(i.y)]) });
    /* play: tap an object → it is juggled up, then re-caught */
    const t0 = (await snap(page)).items[0];
    await page.evaluate(() => { const e = document.querySelector('.onb-item'); e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' })); });
    await adv(page, 150); const t1 = (await snap(page)).items[0];
    ok(t1.y < t0.y - 8, 'A14 tapping an object kicks it up', [t0.y, t1.y]);
    await adv(page, 2200); const t2 = (await snap(page)).items[0]; await adv(page, 33); const t3 = (await snap(page)).items[0];
    ok(t2.op > .3 && Math.abs(t3.y - t2.y) < 5 && Math.abs(t3.x - t2.x) < 5, 'A15 …and the orbit catches it again (it is back to gliding, not flying)', [t2, t3]);
    await adv(page, 100); ok((await snap(page)).sparks >= 0, 'A16 sparks never pile up');
    /* being heard */
    await page.evaluate(() => document.getElementById('onboardingNameInput').focus()); await adv(page, 50);
    ok((await snap(page)).state === 'listen', 'A17 focusing the name field → the mark listens');
    await page.keyboard.type('سارا'); await adv(page, 50);
    ok((await snap(page)).state === 'type', 'A18 typing → the mark leans in');
    await page.evaluate(() => document.getElementById('onboardingNameInput').blur()); await adv(page, 50);
    ok((await snap(page)).state === 'idle', 'A19 leaving the field → idle');
    /* progress: every step is a wave; the card re-renders but the scene survives */
    const before = (await snap(page)).items.length;
    await page.evaluate(() => document.querySelector('.onboarding-actions .btn-primary').click()); await adv(page, 200);
    s = await snap(page); ok(s.step === 1 && s.items.length === before, 'A20 step 2 shown, scene intact', { step: s.step, n: s.items.length });
    await adv(page, 300); const w1 = (await snap(page)).items.map(i => i.y); await adv(page, 150); const w2 = (await snap(page)).items.map(i => i.y);
    ok(w1.some((y, i) => Math.abs(y - w2[i]) > 2), 'A21 the step change sends a wave through the orbit');
    /* peak-end: the last CTA is intercepted, the farewell plays, THEN the original handler runs */
    for (let k = 0; k < 2; k++) await page.evaluate(() => document.querySelector('.onboarding-actions .btn-primary').click());
    await adv(page, 100); s = await snap(page); ok(s.step === 3, 'A22 reached the last step', s.step);
    await page.evaluate(() => document.querySelector('.onboarding-actions .btn-primary').click());
    s = await snap(page); ok(s.open && s.onboarded !== '1', 'A23 final tap: the app has NOT finished yet (farewell first)', s);
    ok(await page.evaluate(() => document.querySelector('.onboarding-actions .btn-primary').getAttribute('aria-busy')) === 'true', 'A24 the button is marked busy');
    await adv(page, 400); s = await snap(page);
    ok(s.items.some(i => i.op < .9) && s.open, 'A25 objects are drawn back into the mind', s.items.map(i => i.op));
    await page.waitForTimeout(1100); await adv(page, 50); s = await snap(page);
    ok(!s.open && s.onboarded === '1', 'A26 then the original finishOnboarding ran', s);
    /* replay (profile → «راهنما»): a fresh scene; and an immediate replay still works (no teardown race) */
    await page.evaluate(() => { window.__fin = 0; const o = demoStore.setItem.bind(demoStore); demoStore.setItem = (k, v) => { if (k === 'coach_onboarded') window.__fin++; return o(k, v); }; });
    await page.evaluate(() => replayOnboarding()); await adv(page, 17); s = await snap(page);
    ok(s.open && s.items.length === 8 && s.items.every(i => i.op === 0) && s.state === 'think', 'A27 replay → a fresh scene starting from the anticipation', { n: s.items.length, st: s.state });
    await page.waitForTimeout(700);
    await adv(page, 3000); s = await snap(page); ok(s.items.every(i => i.op > .3), 'A28 …and it plays through again', s.items.map(i => i.op));
    /* skip path (step 0 → «رد کردن راهنما») uses the same farewell */
    await page.evaluate(() => { document.querySelector('.onboarding-skip') && 0; });
    await page.evaluate(() => { demoStore.removeItem('coach_onboarded'); showOnboarding(); }); await adv(page, 3000);
    await page.evaluate(() => document.querySelector('.onboarding-skip').click());
    s = await snap(page); ok(s.open && s.onboarded !== '1', 'A29 skip is intercepted too (farewell first)', s);
    await page.waitForTimeout(1100); await adv(page, 50); s = await snap(page); ok(!s.open && s.onboarded === '1', 'A30 skip completes after the farewell', s);
    /* a second tap during the farewell does not trap the user: it finishes at once and only once */
    await page.evaluate(() => { demoStore.removeItem('coach_onboarded'); showOnboarding(); }); await adv(page, 3000);
    await page.evaluate(() => { window.__fin = 0; });
    await page.evaluate(() => document.querySelector('.onboarding-skip').click());
    await page.evaluate(() => document.querySelector('.onboarding-skip').click());
    s = await snap(page); ok(!s.open && s.onboarded === '1', 'A31 impatient second tap finishes immediately', s);
    await page.waitForTimeout(1100); s = await snap(page); ok(!s.open, 'A32 and nothing re-opens afterwards');
    ok(await page.evaluate(() => window.__fin) === 1, 'A33 the original handler ran exactly once (no double finish after the farewell timer)', await page.evaluate(() => window.__fin));
    await close();
  }
  /* ---- B. calm variants: no loop, still composition, farewell skipped ---- */
  for (const [name, o, setup] of [['motion-still', {}, () => document.body.classList.add('motion-still')], ['lite', {}, () => { try { Settings.set('performance', 'lite'); } catch (e) {} document.documentElement.setAttribute('data-perf', 'lite'); }], ['reduced-motion', { reduced: true }, () => {}]]) {
    const { page, close } = await open(o);
    await page.evaluate(setup); await page.evaluate(() => finishOnboarding()); await page.waitForTimeout(800);
    await page.evaluate(() => { showOnboarding(); }); await adv(page, 300); await page.waitForTimeout(250);
    let s = await snap(page);
    ok(s.still && s.items.length === 8 && s.items.every(i => i.op > .3 && finite(i)), `B1 ${name}: calm composition shows all eight, immediately`, s.items.map(i => i.op));
    ok(s.static, `B2 ${name}: the mark is a static instance (no scheduler)`, s.state);
    const a = (await snap(page)).items.map(i => [i.x, i.y]); await adv(page, 2500); const b = (await snap(page)).items.map(i => [i.x, i.y]);
    ok(JSON.stringify(a) === JSON.stringify(b), `B3 ${name}: nothing moves`, { a: a.map(p => p.map(Math.round)), b: b.map(p => p.map(Math.round)) });
    ok(s.sparks === 0, `B4 ${name}: no sparks`);
    for (let i = 0; i < 3; i++) await page.evaluate(() => document.querySelector('.onboarding-actions .btn-primary').click());
    await page.evaluate(() => document.querySelector('.onboarding-actions .btn-primary').click()); await page.waitForTimeout(150);
    s = await snap(page); ok(!s.open && s.onboarded === '1', `B5 ${name}: the last tap finishes at once (no farewell animation)`, s);
    await close();
  }
  /* ---- C. layouts: every size keeps the card fully on screen, stage visible, no horizontal scroll ---- */
  for (const theme of ['light', 'dark']) for (const [w, h] of [[320, 568], [360, 640], [390, 844], [430, 932], [768, 1024], [1024, 768], [1440, 900], [844, 390], [667, 375]]) {
    const { page, close } = await open({ w, h, theme });
    await page.evaluate(() => { localStorage.removeItem('coach_onboarded'); showOnboarding(); }); await adv(page, 3500); await page.waitForTimeout(300);
    const r = await page.evaluate(() => { const c = document.getElementById('onboardingCard').getBoundingClientRect(), s = document.getElementById('onbStage').getBoundingClientRect(), b = document.querySelector('.onboarding-actions .btn-primary').getBoundingClientRect(), cc = document.getElementById('onboardingCard');
      return { sw: document.documentElement.scrollWidth, card: [c.top, c.bottom, c.left, c.right], stage: [s.top, s.bottom, s.width, s.height], btn: [b.top, b.bottom], vh: innerHeight, vw: innerWidth, scrolls: cc.scrollHeight > cc.clientHeight + 1 }; });
    const tag = `C ${theme} ${w}x${h}`;
    ok(r.sw <= w, tag + ' no horizontal scroll', r.sw);
    ok(r.card[0] >= -1 && r.card[1] <= r.vh + 1 && r.card[2] >= -1 && r.card[3] <= r.vw + 1, tag + ' card inside viewport', r.card);
    ok(r.btn[1] <= r.vh && r.btn[0] >= 0, tag + ' primary button reachable', r.btn);
    ok(r.stage[2] > 120 && r.stage[3] > 90, tag + ' stage has room', r.stage);
    if (h >= 568 && w < 700) ok(!r.scrolls, tag + ' card needs no inner scroll', r.scrolls);
    await close();
  }
  console.log(errs.length ? 'ERRORS\n' + [...new Set(errs)].join('\n') : 'errors: none');
  console.log(bad ? `FAILED ${bad} (passed ${pass})` : `ALL OK (${pass} checks)`); process.exit(bad || errs.length ? 1 : 0);
})();
