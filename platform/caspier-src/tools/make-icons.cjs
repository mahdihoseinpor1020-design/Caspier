// Renders the PWA / home-screen icons and the share image from the OFFICIAL vector logo (CaspierMark.paintLogo — the same
// geometry as logo.js, viewBox 215 243 482 467). Output: app/pwa/icons/*.png.   Needs Playwright + Chromium.
// Run:  node tools/make-icons.cjs            (optional: CASPIER_AVATAR_OUT=/path/bot-avatar.png also writes the 640×640 bot avatar)
const fs = require('fs'), path = require('path');
let chromium; for (const b of [__filename, (process.env.PLAYWRIGHT_DIR || '/tmp/pwq') + '/x.js']) { try { ({ chromium } = require(require.resolve('playwright', { paths: [path.dirname(b)] }))); break; } catch (e) { /* next */ } }
if (!chromium) throw new Error('playwright not found');
const root = path.resolve(__dirname, '..'), out = path.join(root, 'app/pwa/icons');
const INK = '#0b0b0c', PAPER = '#f6f6f6';
/* [size, background, pad, tile ink, eye paper] — a background equal to the ink makes the icon full-bleed (iOS / Android mask it) */
const JOBS = {
  'icon-192.png': [192, null, .03, INK, PAPER],            // the app icon: black tile, white eye, transparent corners
  'icon-512.png': [512, null, .03, INK, PAPER],
  'maskable-512.png': [512, INK, .18, INK, PAPER],         // full-bleed; the eye stays inside the 80% safe circle
  'apple-touch-icon.png': [180, INK, 0, INK, PAPER],       // opaque, iOS rounds it
  'favicon-64.png': [64, null, .02, INK, PAPER],           // light tabs
  'favicon-64-dark.png': [64, null, .02, PAPER, INK],      // dark tabs: the brand sheet's light tile
};
const U = 'M277 482H380C392 455 410 430 440 430H603C560 380 510 353 462 353C400 353 330 400 277 482Z';
const L = 'M285 502H635C590 560 530 602 462 602C390 602 330 560 285 502Z';
/* the wordmark: CASPIER, wide tracking, the A drawn as a caret (Λ, no crossbar) */
const caret = '<svg class="caret" viewBox="0 0 70 100" aria-hidden="true"><path d="M4 100 L35 4 L66 100" fill="none" stroke="#fff" stroke-width="11" stroke-linejoin="miter"/></svg>';
const OG = `<!doctype html><meta charset=utf8><style>
html,body{margin:0;width:1200px;height:630px;background:${INK};overflow:hidden}
.w{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px;font-family:"Montserrat","Poppins","DejaVu Sans","Liberation Sans",Arial,sans-serif;color:#fff}
.row{display:flex;align-items:center;gap:56px}
.mark{width:250px;height:174px}
.wm{display:flex;align-items:center;font-size:104px;font-weight:500;letter-spacing:.22em;line-height:1}
.caret{width:.66em;height:.72em;margin:0 .22em 0 0;display:block}
.tag{font-size:34px;letter-spacing:.24em;color:#9a9a9e}
</style><div class=w><div class=row><svg class=mark viewBox="277 353 358 249"><path fill="#fff" d="${U}"/><path fill="#fff" d="${L}"/></svg>
<div class=wm><span>C</span>${caret}<span>SPIER</span></div></div><div class=tag>Beyond what you know.</div></div>`;
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch(), p = await b.newPage();
  await p.setContent('<!doctype html><meta charset=utf8><body></body>');
  await p.addScriptTag({ content: fs.readFileSync(path.join(root, 'app/modules/caspier-mark.js'), 'utf8') });
  const jobs = Object.entries(JOBS);
  if (process.env.CASPIER_AVATAR_OUT) jobs.push([process.env.CASPIER_AVATAR_OUT, [640, INK, .15, INK, PAPER]]);   // Telegram crops to a circle
  for (const [name, [size, bg, pad, ink, paper]] of jobs) {
    const url = await p.evaluate((a) => CaspierMark.toDataURL.apply(null, a), [size, bg, pad, ink, paper]);
    if (!/^data:image\/png;base64,/.test(url)) throw new Error('no png for ' + name);
    fs.writeFileSync(path.isAbsolute(name) ? name : path.join(out, name), Buffer.from(url.split(',')[1], 'base64')); console.log(name, size);
  }
  const og = await b.newPage({ viewport: { width: 1200, height: 630 } });
  await og.setContent(OG); await og.screenshot({ path: path.join(out, 'og-image.png') }); console.log('og-image.png 1200x630');
  await b.close();
})();
