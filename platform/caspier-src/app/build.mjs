// Assembles app/index.template.html + app/modules/*.js into src/caspierHtml.js
// (the single-file document the artifact renders in an iframe).
import fs from 'node:fs';
/* CASPIER_TARGET=online → the site that the the server Worker serves (proxy AI, account module, PWA). Default = the single-file artifact/standalone. */
const TARGET = process.env.CASPIER_TARGET === 'online' ? 'online' : 'artifact';
const dir = new URL('.', import.meta.url).pathname;
let html = fs.readFileSync(dir + 'index.template.html', 'utf8');
const fonts = [['Vazirmatn','NotoSansArabic-Regular.woff2',400],['Vazirmatn','NotoSansArabic-Bold.woff2',700],['CaspierReading','NotoNaskhArabic-Regular.woff2',400]];
html = html.replace('/*@inline-fonts*/', fonts.map(([family,name,weight]) =>
  `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${fs.readFileSync(dir+'fonts/'+name).toString('base64')}) format("woff2");}`
).join('\n'));
html = html.replace(/\/\*@inline-css ([\w.-]+)\*\//g, (_, n) => fs.readFileSync(dir + n, 'utf8'));
html = html.replace(/\/\*@inline ([\w.-]+)\*\//g, (_, name) => {
  if (name === 'ai-config.js' && TARGET === 'online') name = 'ai-config.online.js';        // proxy config: no key, no third-party LLM origin
  if (name === 'demo-backend.js' && TARGET === 'online') name = 'learn-backend.js';        // real data: the server's learning core (never the demo) online
  const code = fs.readFileSync(dir + 'modules/' + name, 'utf8');
  if (code.includes('</script')) throw new Error(name + ' contains a literal </script');
  return code;
});
/* ---- optional vendored on-device model runtime: integrity-verified, never fetched at runtime ---- */
import cryptoV from 'node:crypto';
let modelData = false, vendorCode = '';
const vp = dir + '../vendor/web-llm.iife.js', mp = dir + '../vendor/web-llm.manifest.json';
if (fs.existsSync(vp)) {
  if (!fs.existsSync(mp)) throw new Error('vendor/web-llm.iife.js present without vendor/web-llm.manifest.json');
  const man = JSON.parse(fs.readFileSync(mp, 'utf8')), buf = fs.readFileSync(vp);
  const sri = 'sha384-' + cryptoV.createHash('sha384').update(buf).digest('base64');
  if (!man.integrity || sri !== man.integrity) throw new Error('vendored WebLLM integrity mismatch: ' + sri);
  if (/\bimport\s*\(\s*['"`]https?:/.test(buf.toString())) throw new Error('vendored bundle contains a remote import');
  vendorCode = buf.toString(); if (vendorCode.includes('</script')) throw new Error('vendor bundle contains </script'); modelData = true;
}
html = html.replace('/*@vendor-webllm*/', () => vendorCode);
/* build-specific markup: <!--@offline-only-->…<!--@end-offline-only--> stays only in the offline preview (demo wording, the
   «فقط نمایش دمو» button); <!--@online-only TEXT--> becomes TEXT only online. Runs before the handler allowlist and CSP hashes. */
html = html.replace(/<!--@offline-only-->([\s\S]*?)<!--@end-offline-only-->/g, (_, inner) => TARGET === 'online' ? '' : inner);
html = html.replace(/<!--@online-only ([\s\S]*?)-->/g, (_, inner) => TARGET === 'online' ? inner : '');
if (TARGET === 'online') {
  /* the data layer online is learn-backend.js: name it so, so nothing in the online page points at the demo */
  html = html.replace(/data-inlined-from="demo-backend\.js"/g, 'data-inlined-from="learn-backend.js"').replace(/\['demo-backend\.js',(\s*)'CaspierData'\]/g, "['learn-backend.js',$1'CaspierData']");
}
if (TARGET === 'online') html = html.replace('data-build="standalone"', 'data-build="online"');
/* the online page must never carry the demo backend (fake bank, client-side grading) */
if (TARGET === 'online' && (/window\.DEMO\b|DEMO BACKEND|demo-backend|demoLatency|data-on-click="premiumGhost|فقط نمایش دمو|@offline-only|@online-only/.test(html) || !/LEARN BACKEND/.test(html))) throw new Error('online build: demo code/markup leaked into the page (or the learn backend is missing)');
/* the online page never shows demo wording or fixed placeholder numbers (they would read as the student's own data) */
const DEMO_WORDING = /دمو|داده‌ی این دستگاه|تشخیص دستگاه|درباره‌ی دمو|۱۰ سوال · ۲۰ دقیقه|زیست‌شناسی · ۱۰ سوال/;
if (TARGET === 'online' && DEMO_WORDING.test(html)) throw new Error('online build: demo wording leaked into the page: ' + html.match(DEMO_WORDING)[0]);
/* ---- online-only head: manifest + icons (CSP: manifest-src/img-src 'self' in the online policy) ---- */
html = html.replace('<!--@online-head-->', () => TARGET !== 'online' ? '' : [
  '<link rel="manifest" href="/manifest.webmanifest">',
  '<link rel="icon" type="image/png" sizes="64x64" href="/icons/favicon-64.png">',
  '<link rel="icon" type="image/png" sizes="64x64" href="/icons/favicon-64-dark.png" media="(prefers-color-scheme: dark)">',
  '<meta property="og:title" content="کاسپیر"><meta property="og:image" content="/icons/og-image.png"><meta name="twitter:card" content="summary_large_image">',
  '<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png">',
  '<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-title" content="کاسپیر">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
].join('\n'));
/* ---- security build steps: handler allowlist, CSP hashes, single-source CSP ---- */
import crypto from 'node:crypto';
import { buildCsp } from './csp.mjs';
/* the handler ends at the SAME quote that opened it: a quoted argument inside («closeSheet('x'); premiumBuy()») must not cut it short,
   or every call after it is missing from the allow list and the button silently does nothing */
const handlerBodies = [...html.matchAll(/data-on-[a-z]+=(\\?["'])((?:(?!\1)[^\n])*)\1/g)].map(m => m[2].replace(/\\./g, ''));
const actionNames = new Set();
for (const body of handlerBodies) for (const m of body.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""').matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) if (!['if', 'event', 'this'].includes(m[1])) actionNames.add(m[1]);
html = html.replace(/\/\*@actions\*\/\[\]\/\*@end\*\//, JSON.stringify([...actionNames].sort()));
const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => crypto.createHash('sha256').update(m[1], 'utf8').digest('base64'));
const csp = buildCsp([...new Set(hashes)], { modelData, target: TARGET });
if (!html.includes('__CSP__')) throw new Error('template lost the __CSP__ placeholder');
html = html.replace('__CSP__', csp);
if (TARGET === 'online') {
  const out = process.env.CASPIER_OUT;
  if (!out) throw new Error('CASPIER_TARGET=online needs CASPIER_OUT=<folder> (the site folder to write index.html into)');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(out + '/index.html', html);
  fs.writeFileSync(out + '/csp.txt', csp);                  // the build script of the site reads this for its own checks
  console.log('built ONLINE index.html', html.length, 'chars →', out);
} else {
  fs.writeFileSync(dir + '../src/csp.js', '// GENERATED by app/build.mjs from app/csp.mjs — do not edit.\nexport const FRAME_CSP = ' + JSON.stringify(csp) + ';\n');
  fs.writeFileSync(dir + '../src/caspierHtml.js', 'export default ' + JSON.stringify(html) + ';\n');
  fs.writeFileSync(dir + '../caspier-v12-standalone.html', html);
  console.log('built caspierHtml.js', html.length, 'chars');
}
