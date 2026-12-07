// The OFFICIAL Caspier logo is one geometry everywhere (feat/official-logo). Run: node --test app/tests/logo.test.cjs
//   L1 logo.js builds the mark with the DOM API: viewBox, rounded tile in currentColor, the two lens paths, decorative or labelled
//   L2 every copy of the geometry (living mark, splash, bot Mini App, admin, maintenance, gate, Android, icon tool) is identical
//   L3 the retired marks are gone (accent dot, the metallic WebGL emblem on the bot page, the creature on the home orb)
//   L4 the generated icons exist at their sizes (PNG headers), light + dark favicons, the share image is 1200×630
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');
const APP = path.join(__dirname, '..'), REPO = path.join(APP, '../../..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
const VIEWBOX = '215 243 482 467';
const UPPER = 'M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z';
const LOWER = 'M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z';

function fakeDom() {
  const mk = (tag) => ({ tag, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; }, appendChild(c) { this.children.push(c); return c; } });
  return { createElementNS: (ns, tag) => Object.assign(mk(tag), { ns }), createElement: mk, readyState: 'complete', querySelector: () => null, querySelectorAll: () => [], head: mk('head') };
}
function loadLogo() {
  const document = fakeDom(), window = { document };
  vm.runInNewContext(fs.readFileSync(path.join(APP, 'modules/logo.js'), 'utf8'), { window, document });
  return window.CaspierLogo;
}

test('L1 logo.js: the mark is built from the one geometry, tile = currentColor, decorative unless labelled', () => {
  const L = loadLogo();
  assert.equal(L.GEOMETRY.viewBox, VIEWBOX); assert.equal(L.GEOMETRY.upper, UPPER); assert.equal(L.GEOMETRY.lower, LOWER);
  const s = L.node();
  assert.equal(s.tag, 'svg'); assert.equal(s.ns, 'http://www.w3.org/2000/svg'); assert.equal(s.attrs.viewBox, VIEWBOX);
  assert.match(s.attrs.class, /\bcs-logo\b/); assert.equal(s.attrs['aria-hidden'], 'true'); assert.equal(s.attrs.role, undefined);
  const [tile, up, low] = s.children;
  assert.equal(tile.tag, 'rect'); assert.equal(tile.attrs.fill, 'currentColor'); assert.equal(tile.attrs.rx, '92');
  assert.deepEqual([tile.attrs.x, tile.attrs.y, tile.attrs.width, tile.attrs.height], ['215', '243', '482', '467']);
  assert.equal(up.attrs.d, UPPER); assert.equal(low.attrs.d, LOWER); assert.equal(up.attrs.class, 'cs-logo-eye');
  const lab = L.node({ label: 'نشان کاسپیر', className: 'home-logo' });
  assert.equal(lab.attrs.role, 'img'); assert.equal(lab.attrs['aria-label'], 'نشان کاسپیر'); assert.match(lab.attrs.class, /home-logo/);
  assert.equal(L.live(), false, 'the brand mark never animates: idle IS the logo');
});

test('L2 every copy of the geometry is identical', () => {
  const mark = read('platform/caspier-src/app/modules/caspier-mark.js');
  assert.ok(mark.includes("upper: '" + UPPER + "'") && mark.includes("lower: '" + LOWER + "'") && /x: 215, y: 243, w: 482, h: 467, r: 92/.test(mark), 'caspier-mark.js LOGO');
  const files = ['platform/caspier-src/app/index.template.html', 'cloudflare_workers/_work/app2.html', 'cloudflare_workers/_work/admin_ui.html',
    'cloudflare_workers/_work/admin_pro_ui.html', 'cloudflare_workers/_work/maintenance.js', 'platform/caspier-server/worker/parts/58-maintenance.mjs',
    'platform/caspier-server/site/gate.html', 'android/app/src/main/res/drawable/ic_launcher_foreground.xml', 'platform/caspier-src/tools/make-icons.cjs'];
  for (const f of files) {
    const s = read(f);
    assert.ok(s.includes(UPPER) && s.includes(LOWER), f + ': the official lens paths');
    if (!/\.xml$|make-icons/.test(f)) assert.ok(s.includes(VIEWBOX) && /rx="?'?92/.test(s), f + ': the official tile');
    for (const m of s.matchAll(/<svg[^>]*viewBox="215 243 482 467"[^>]*>[\s\S]*?<\/svg>/g)) {
      assert.match(m[0], /fill="currentColor"/, f + ': the tile follows currentColor (light/dark)');
      assert.match(m[0], /class="cs-logo-eye"/, f + ': the eye follows the logo paper token');
    }
  }
  /* the built bot page carries the same mark */
  const built = read('cloudflare_workers/2_bot_worker/app.html');
  assert.ok(built.includes(UPPER) && built.includes(LOWER), 'built app.html is rebuilt from app2.html');
});

test('L3 the retired marks are gone', () => {
  const app = read('cloudflare_workers/_work/app2.html');
  assert.ok(!/class="brand-dot"/.test(app), 'bot Mini App: no accent dot in place of the logo');
  assert.ok(!/<canvas id="gl"/.test(app), 'bot Mini App: the metallic WebGL emblem is replaced by the official mark');
  assert.ok(!/<span class="wm"><i><\/i>/.test(read('cloudflare_workers/_work/admin_ui.html')), 'admin: no accent dot');
  const main = read('platform/caspier-src/app/modules/app-main.js');
  assert.ok(!/csHost\('orb', 'نشان کاسپیر'\)/.test(main), 'home: the official logo, not the creature');
  assert.ok(!/id="bootFrame" data-beat="hero"/.test(read('platform/caspier-src/app/index.template.html')), 'splash: the official logo');
});

test('L4 generated icons: sizes, light + dark favicons, share image', () => {
  const dim = (p) => { const b = fs.readFileSync(path.join(APP, 'pwa/icons', p)); assert.equal(b.toString('latin1', 1, 4), 'PNG', p); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  assert.deepEqual(dim('icon-192.png'), [192, 192]); assert.deepEqual(dim('icon-512.png'), [512, 512]); assert.deepEqual(dim('maskable-512.png'), [512, 512]);
  assert.deepEqual(dim('apple-touch-icon.png'), [180, 180]); assert.deepEqual(dim('favicon-64.png'), [64, 64]); assert.deepEqual(dim('favicon-64-dark.png'), [64, 64]);
  assert.deepEqual(dim('og-image.png'), [1200, 630]);
  const man = JSON.parse(read('platform/caspier-server/site/manifest.webmanifest'));
  for (const i of man.icons) assert.ok(fs.existsSync(path.join(APP, 'pwa', i.src)), 'manifest icon ' + i.src);
  assert.match(read('platform/caspier-src/app/build.mjs'), /favicon-64-dark\.png" media="\(prefers-color-scheme: dark\)"/);
});
