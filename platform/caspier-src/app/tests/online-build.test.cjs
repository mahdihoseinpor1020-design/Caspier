'use strict';
// The online build (CASPIER_TARGET=online, served by the platform behind the access gate) must carry the real learning core only:
// no demo data layer (window.DEMO, the fake bank, client-side grading), no «نمایشی» beta wording for the exam, and no
// «فقط نمایش دمو» button in the premium sheet (the only purchase path is CaspierPremium.buy via Telegram Stars).
// The offline preview build keeps the demo, so both builds are checked.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const appDir = path.join(__dirname, '..');

function buildOnline() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'caspier-online-'));
  execFileSync(process.execPath, [path.join(appDir, 'build.mjs')], { env: { ...process.env, CASPIER_TARGET: 'online', CASPIER_OUT: out }, stdio: 'pipe' });
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  fs.rmSync(out, { recursive: true, force: true });
  return html;
}
let online;
test.before(() => { online = buildOnline(); });

test('OB1 online build: no window.DEMO, no demo-backend code or file name, the learn backend is in', () => {
  assert.ok(!/window\.DEMO\b/.test(online), 'window.DEMO in the online page');
  assert.ok(!/demo-backend/.test(online), 'demo-backend named in the online page');
  assert.ok(!/DEMO BACKEND|demoLatency|demo-client-side/.test(online), 'demo backend code in the online page');
  assert.match(online, /LEARN BACKEND/);
  assert.match(online, /data-inlined-from="learn-backend\.js"/);
  assert.match(online, /\['learn-backend\.js',\s*'CaspierData'\]/, 'the missing-module check looks for the real data layer');
  assert.match(online, /data-build="online"/);
});

test('OB2 online build: the premium sheet has no demo button and still offers the real purchase', () => {
  assert.ok(!/فقط نمایش دمو/.test(online));
  assert.ok(!/data-on-click="premiumGhost\(\)"/.test(online));
  assert.match(online, /data-on-click="closeSheet\('premiumModal'\); premiumBuy\(\);"/);
  assert.ok(!online.includes('"premiumGhost"'), 'premiumGhost is not in the online action allowlist');
});

test('OB3 online build: the beta note no longer calls the exam a demo; no build markers remain', () => {
  const note = (online.match(/class="beta-note">([^<]*)</) || [])[1] || '';
  assert.ok(note.length > 20, 'beta note present');
  assert.ok(!/نمایشی/.test(note), 'beta note still says «نمایشی»');
  assert.match(note, /آزمون/);
  assert.ok(!/@offline-only|@online-only|@end-offline-only/.test(online));
});

test('OB4 offline preview (template / artifact) keeps the demo path, markers resolved only at build time', () => {
  const tpl = fs.readFileSync(path.join(appDir, 'index.template.html'), 'utf8');
  assert.match(tpl, /<!--@offline-only--><button class="btn btn-ghost" data-on-click="premiumGhost\(\)">فقط نمایش دمو<\/button><!--@end-offline-only-->/);
  const art = require('node:fs').readFileSync(path.join(appDir, '../src/caspierHtml.js'), 'utf8');
  assert.ok(!/@offline-only|@online-only/.test(art), 'artifact carries unresolved build markers');
  assert.match(art, /فقط نمایش دمو/);
});
