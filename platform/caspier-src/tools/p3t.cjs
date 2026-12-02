/* behaviour QA for the v13 Obsidian Island ring + states. usage: node tools/p3t.cjs */
const S = require('./shoot.cjs');
let bad = 0; const ok = (c, m, x) => { console.log((c ? '  ✓ ' : '  ✗ ') + m + (x !== undefined ? ' ' + JSON.stringify(x) : '')); if (!c) bad++; };
const info = p => p.evaluate(() => { const i = document.getElementById('island'); const d = i.querySelector('.isl-dial'); const w = i.querySelector('.isl-wave-fg');
  return { state: i.dataset.state, kind: i.dataset.kind, hasWave: !!(d && d.classList.contains('has-wave')), d: w ? (w.getAttribute('d') || '').length : -1, fgOp: d ? getComputedStyle(d.querySelector('.isl-dial-fg')).opacity : null }; });
(async () => {
  for (const mode of ['full', 'lite', 'still', 'reduced']) {
    console.log('— mode ' + mode);
    const { page, close } = await S.open({ theme: 'dark', perf: mode === 'lite' ? 'lite' : 'full', reduceMotion: mode === 'reduced' });
    if (mode === 'lite') await page.evaluate(() => { try { Settings.set('performance', 'lite'); } catch (e) {} });
    if (mode === 'still') await page.evaluate(() => document.body.classList.add('motion-still'));
    await page.waitForTimeout(500);
    await page.evaluate(() => CaspierIsland.startTimer(25, 'تایمر تمرکز'));
    await page.waitForTimeout(700); let r0 = await info(page); ok(r0.state === 'expanded', 'a freshly started timer announces itself expanded', r0);
    await page.waitForTimeout(3600);
    let r = await info(page); ok(r.state === 'compact' && r.kind === 'timer', 'timer compact', r);
    ok(!r.hasWave, 'no wave while compact');
    await page.click('.isl-shell'); await page.waitForTimeout(1400);
    r = await info(page); ok(r.state === 'expanded', 'expanded', r);
    if (mode === 'full') {
      ok(r.hasWave && r.d > 200, 'wave drawn while expanded', r); ok(+r.fgOp === 0, 'original circle hidden under the wave');
      const d1 = (await info(page)).d; await page.waitForTimeout(900);
      const a = await page.evaluate(() => document.querySelector('.isl-wave-fg').getAttribute('d')); await page.waitForTimeout(500);
      const b = await page.evaluate(() => document.querySelector('.isl-wave-fg').getAttribute('d')); ok(a !== b, 'wave flows while running');
      // pause → flattens + stops
      await page.click('[data-isl="pause"]'); await page.waitForTimeout(1800);
      const num = d => d.match(/-?[\d.]+/g).map(Number);
      const p1 = await page.evaluate(() => document.querySelector('.isl-wave-fg').getAttribute('d')); await page.waitForTimeout(600);
      const p2 = await page.evaluate(() => document.querySelector('.isl-wave-fg').getAttribute('d'));
      const n1 = num(p1), n2 = num(p2); ok(n1.length === n2.length && Math.max(...n1.map((v, i) => Math.abs(v - n2[i]))) < .03, 'paused ring is still');
      const dev = await page.evaluate(() => { const P = document.querySelector('.isl-wave-fg').getAttribute('d').match(/-?[\d.]+ -?[\d.]+/g).map(s => s.split(' ').map(Number)); return Math.max(...P.map(([x, y]) => Math.abs(Math.hypot(x - 42, y - 42) - 36))); });
      ok(dev < .05, 'paused ring is a calm circle', dev);
      await page.click('[data-isl="pause"]'); await page.waitForTimeout(900);
      const q1 = await page.evaluate(() => document.querySelector('.isl-wave-fg').getAttribute('d')); await page.waitForTimeout(500);
      const q2 = await page.evaluate(() => document.querySelector('.isl-wave-fg').getAttribute('d')); ok(q1 !== q2, 'resume → flows again');
      // add 5 minutes must not break the fraction
      await page.click('[data-isl="add5"]'); await page.waitForTimeout(1200);
      r = await info(page); ok(r.hasWave && r.d > 200, 'still drawn after +5', r);
      // collapse → loop stops, wave removed
      await page.mouse.click(10, 700); await page.waitForTimeout(1200);
      r = await info(page); ok(r.state !== 'expanded', 'collapsed on outside click', r);
      ok(await page.evaluate(() => !document.querySelector('.isl-wave')), 'wave node removed when not expanded');
      // cancel → hidden
      await page.click('.isl-shell').catch(() => {}); await page.waitForTimeout(900);
      await page.click('[data-isl="cancel"]').catch(() => {}); await page.waitForTimeout(1200);
      r = await info(page); ok(r.state === 'hidden', 'cancel hides the island', r);
    } else {
      ok(!r.hasWave && r.d === -1, 'no wave in ' + mode + ' (original circle is used)', r); ok(+r.fgOp === 1, 'original ring visible');
      const vis = await page.evaluate(() => { const e = document.querySelector('.isl-exp'); const cs = getComputedStyle(e); return [cs.opacity, cs.filter, cs.visibility]; });
      ok(vis[0] === '1' && (vis[1] === 'none' || vis[1] === 'blur(0px)') && vis[2] === 'visible', 'panel fully visible, no blur', vis);
    }
    ok(await page.evaluate(() => { const i = document.getElementById('island'); return getComputedStyle(i.querySelector('.isl-shell')).visibility; }) !== undefined, 'shell queryable');
    await close();
  }
  console.log(S.errors.length ? 'ERRORS\n' + S.errors.join('\n') : 'errors: none'); console.log(bad ? 'FAILED ' + bad : 'ALL OK'); process.exit(bad ? 1 : 0);
})();
