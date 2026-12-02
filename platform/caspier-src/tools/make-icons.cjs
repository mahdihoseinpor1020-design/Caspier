// Renders the PWA / home-screen icons from the EXACT vector logo (CaspierMark.paintLogo — the same path data the live mark is drawn from).
// Output: app/pwa/icons/*.png.   Needs Playwright + Chromium.   Run:  node tools/make-icons.cjs
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..'), out = path.join(root, 'app/pwa/icons');
const PAPER = '#f6f6f6';
const JOBS = { 'icon-192.png': [192, PAPER, .1], 'icon-512.png': [512, PAPER, .1], 'maskable-512.png': [512, PAPER, .27],   // Android masks to a circle: keep the tile inside the 80% safe zone
  'apple-touch-icon.png': [180, PAPER, .1], 'favicon-64.png': [64, null, .02] };
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch(), p = await b.newPage();
  await p.setContent('<!doctype html><meta charset=utf8><body></body>');
  await p.addScriptTag({ content: fs.readFileSync(path.join(root, 'app/modules/caspier-mark.js'), 'utf8') });
  for (const [name, [size, bg, pad]] of Object.entries(JOBS)) {
    const url = await p.evaluate(([s, g, d]) => CaspierMark.toDataURL(s, g, d), [size, bg, pad]);
    if (!/^data:image\/png;base64,/.test(url)) throw new Error('no png for ' + name);
    fs.writeFileSync(path.join(out, name), Buffer.from(url.split(',')[1], 'base64')); console.log(name, size);
  }
  await b.close();
})();
