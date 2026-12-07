#!/usr/bin/env node
// Persian QA lint for every user-facing text the bot, the Mini App, the admin pages and the learning platform ship.
// It reads the string literals of the JS sources and the text of the HTML pages (no build needed, no dependencies) and checks:
//   arabic-letter  Arabic «ي» / «ك» inside Persian text (must be «ی» / «ک»)
//   zwnj-mi        «می »/«نمی » written as a separate word before a verb (must be «می‌…» with a zero-width non-joiner)
//   zwnj-ha        plural «ها»/«های»/«هایی» separated from its word by a space (must be «…‌ها»)
//   zwnj-broken    a zero-width non-joiner next to a space, at the start/end of a word, or doubled
//   latin-digit    a Latin number (0-9) inside Persian UI text (must be Persian digits, ۰-۹); identifiers, URLs, versions,
//                  chemical formulas, CSS and placeholders are skipped
//   ltr-start      a Persian bot message that starts with a Latin word (Telegram then lays the whole message out left-to-right)
//   html-rtl       a shipped HTML page without <html lang="fa" dir="rtl">
//   formal         formal register («شما», «…ید» verbs like «کنید / بزنید / بفرستید») — the owner wants informal, friendly Persian
// Findings are compared with tools/qa/persian-lint.baseline.json: CI fails when any (file, rule) count goes UP, so no new
// problem can land, and the baseline shrinks as old text is rewritten.  Usage:
//   node tools/qa/persian-lint.mjs            check against the baseline (exit 1 on a regression)
//   node tools/qa/persian-lint.mjs --list     print every finding (file:line rule «text»)
//   node tools/qa/persian-lint.mjs --update   rewrite the baseline from the current tree (only after fixing, never to hide a regression)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = path.join(ROOT, 'tools/qa/persian-lint.baseline.json');

/* the user-facing sources (generated bundles and the offline-only demo data layer are left out: they are built from these) */
export const FILES = [
  'cloudflare_workers/_work/bot.src.js', 'cloudflare_workers/_work/bot.pro.js', 'cloudflare_workers/_work/coach.js',
  'cloudflare_workers/_work/chatfx.js', 'cloudflare_workers/_work/feedback.js', 'cloudflare_workers/_work/maintenance.js', 'cloudflare_workers/_work/captcha.js', 'cloudflare_workers/_work/exams_bot.js', 'cloudflare_workers/_work/tutor_core.js', 'cloudflare_workers/_work/tutor_bot.js', 'cloudflare_workers/_work/planner_core.js', 'cloudflare_workers/_work/planner_bot.js', 'cloudflare_workers/_work/app2.html',
  'cloudflare_workers/_work/captcha.html',
  'cloudflare_workers/_work/admin_ui.html', 'cloudflare_workers/_work/admin_pro_ui.html', 'cloudflare_workers/_work/admin_pro.js',
  'cloudflare_workers/_work/admin_overrides.js',
  ...listDir('platform/caspier-server/worker/parts', /\.mjs$/),
  'platform/caspier-server/site/gate.html',
  'platform/caspier-src/app/index.template.html',
  ...listDir('platform/caspier-src/app/modules', /\.js$/).filter((f) => !/demo-backend\.js$/.test(f)),
];
const BOT_FILES = new Set(['cloudflare_workers/_work/bot.src.js', 'cloudflare_workers/_work/bot.pro.js', 'cloudflare_workers/_work/coach.js', 'cloudflare_workers/_work/chatfx.js', 'cloudflare_workers/_work/feedback.js', 'cloudflare_workers/_work/tutor_core.js', 'cloudflare_workers/_work/tutor_bot.js', 'cloudflare_workers/_work/planner_core.js', 'cloudflare_workers/_work/planner_bot.js', 'cloudflare_workers/_work/maintenance.js', 'cloudflare_workers/_work/captcha.js', 'cloudflare_workers/_work/exams_bot.js']);
const HTML_PAGES = ['cloudflare_workers/_work/app2.html', 'cloudflare_workers/_work/captcha.html', 'cloudflare_workers/_work/admin_ui.html', 'cloudflare_workers/_work/admin_pro_ui.html', 'platform/caspier-server/site/gate.html', 'platform/caspier-src/app/index.template.html'];

function listDir(rel, re) {
  const d = path.join(ROOT, rel);
  return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => re.test(f)).sort().map((f) => rel + '/' + f) : [];
}

const FA = '\u0600-\u06FF';
const HAS_FA = /[\u0600-\u06FF]/;
const ZW = '\u200c';

/* ---------------------------------------------------------------- extraction */
/* JS string literals (', ", `) with their line numbers; comments and regex literals are skipped */
export function jsStrings(src) {
  const out = []; let i = 0, line = 1; const n = src.length;
  let prevSig = '';                                     // last significant char, to tell a regex literal from a division
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '\n') { line++; i++; continue; }
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; } i += 2; continue; }
    if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$|return|typeof/.test(prevSig)) {   // a regex literal
      i++; let cls = false;
      while (i < n && src[i] !== '\n') { if (src[i] === '\\') { i += 2; continue; } if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; else if (src[i] === '/' && !cls) break; i++; }
      i++; while (/[a-z]/i.test(src[i] || '')) i++; prevSig = 'x'; continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c, startLine = line; let s = ''; i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') { const e = src[i + 1]; s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'u' && /^[0-9a-f]{4}$/i.test(src.substr(i + 2, 4)) ? String.fromCharCode(parseInt(src.substr(i + 2, 4), 16)) : e; i += e === 'u' && /^[0-9a-f]{4}$/i.test(src.substr(i + 2, 4)) ? 6 : 2; continue; }
        if (q === '`' && src[i] === '$' && src[i + 1] === '{') {   // template expression: keep a placeholder, skip the code
          let depth = 1; i += 2; s += '\u0001';
          while (i < n && depth) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; else if (src[i] === '\n') line++; i++; }
          continue;
        }
        if (src[i] === '\n') { if (q !== '`') break; line++; }
        s += src[i]; i++;
      }
      i++; out.push({ line: startLine, text: s }); prevSig = 'x'; continue;
    }
    if (!/\s/.test(c)) {
      if (/[A-Za-z0-9_$)\]]/.test(c)) { let w = ''; while (i < n && /[A-Za-z0-9_$]/.test(src[i])) w += src[i++]; prevSig = /^(return|typeof|case|in|of|void|delete)$/.test(w) ? w : 'x'; if (!w) { prevSig = 'x'; i++; } continue; }
      prevSig = c;
    }
    i++;
  }
  return out;
}
/* HTML: text between tags + attribute values; inline <script> bodies are read as JS, <style> is skipped */
export function htmlStrings(src) {
  const out = [];
  const lineAt = (idx) => src.slice(0, idx).split('\n').length;
  const scripts = [];
  src.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (m, body, off) => { scripts.push([off, off + m.length]); const base = lineAt(off) - 1; for (const s of jsStrings(body)) out.push({ line: base + s.line, text: s.text }); return m; });
  const styles = [];
  src.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m, off) => { styles.push([off, off + m.length]); return m; });
  const inside = (idx) => scripts.some(([a, b]) => idx >= a && idx < b) || styles.some(([a, b]) => idx >= a && idx < b);
  const re = />([^<>]+)</g; let m;
  while ((m = re.exec(src))) if (!inside(m.index) && HAS_FA.test(m[1])) out.push({ line: lineAt(m.index), text: m[1].replace(/&nbsp;/g, ' ') });
  const ra = /\s(?:title|aria-label|placeholder|alt|content|data-tip|label)="([^"]*)"/g;
  while ((m = ra.exec(src))) if (!inside(m.index) && HAS_FA.test(m[1])) out.push({ line: lineAt(m.index), text: m[1] });
  return out;
}

/* ---------------------------------------------------------------- rules */
const NOT_FA_WORD = `(?:^|[^${FA}${ZW}])`;
const END_FA_WORD = `(?=$|[^${FA}${ZW}])`;
const FORMAL_STEMS = ['کن', 'زن', 'نویس', 'فرست', 'شو', 'باش', 'دار', 'هست', 'توان', 'گشا', 'آور', 'بین', 'مان', 'رو', 'ده', 'خوان', 'کرد', 'گشود', 'گیر', 'ساز', 'خواه', 'دان', 'گذار', 'یاب', 'پذیر', 'شنو', 'بخش'];
const RE = {
  arabic: /[يك]/,
  mi: new RegExp(`${NOT_FA_WORD}(ن?می) (?=[${FA}]{2,})`),
  ha: new RegExp(`[${FA}]{2,} (ها|های|هایی|هایم|هایت|هایش|هامون|هاتون|هاشون)${END_FA_WORD}`),
  zwBroken: new RegExp(`${ZW}${ZW}|${ZW}[\\s.،؛:!؟?»)]|[\\s«(]${ZW}|^${ZW}|${ZW}$`),
  formal: new RegExp(`${NOT_FA_WORD}(شما|بفرمایید|فرمایید|نمایید|(?:ب|ن|می${ZW}|نمی${ZW})?(?:${FORMAL_STEMS.join('|')})ید)${END_FA_WORD}`),
};
/* a Latin number inside Persian text that a person reads (not a code, unit, URL, version, formula or placeholder) */
function latinDigitHit(t) {
  if (!HAS_FA.test(t)) return null;
  const clean = t
    .replace(/<code>[\s\S]*?<\/code>|[\w-]+="[^"]*"|https?:\/\/\S+|t\.me\/\S+|@\w+|#\w+|\{[\w.]+\}|\$\{[^}]*\}|&#?\w+;|<[^>]*>/g, ' ')
    .replace(/\/[a-z]\w*(?:[ \t]+[\w<>=-]+)*/g, ' ')        // a bot command with its arguments («/coachadmin stats 30»)
    .replace(/[\w)]\s*[=+*^\/-]\s*\d+|\d+\s*[=+*^\/]/g, ' ')   // math in an example («x+y=5», «x^2»)
    .replace(/\b[A-Za-z_][\w.-]*\d[\w.-]*\b/g, ' ')        // identifiers, formulas (CO2, H2O), versions (v14), codes (b10-2)
    .replace(/\d+(?:\.\d+)?\s*(?:px|em|rem|ms|s|vh|vw|%|kb|KB|MB|GB|MiB|x)\b/g, ' ')
    .replace(/\d+[-:/.]\d+(?:[-:/.]\d+)*/g, ' ');           // dates, times, ratios, ids (2026-11, 12:30, 1/2)
  const m = clean.match(/(?:^|[^\w\u0001])(\d+)(?![\w\u0001])/);
  return m ? m[1] : null;
}

/* one line of a bot message whose first strong character is Latin (an RLM «\u200f» at its start fixes it) */
function ltrLine(line) {
  if (!/[\u0600-\u06FF]{3}/.test(line) || /^\s*\u200f/.test(line)) return false;
  const first = line.replace(/<[^>]*>/g, '').replace(/^[\s\u0001\p{Extended_Pictographic}\uFE0F\u200d•\-–—*#:()[\]\/"'«»0-9۰-۹.,]+/u, '');
  return /^[A-Za-z]{2,}/.test(first) && !/^(?:https?|www)\b/i.test(first);
}
const FORMAL_OK_FILES = new Set(['cloudflare_workers/_work/admin_ui.html']);   // the admin desk is for the owner, not for students

export function lintText(file, s) {
  const t = s.text, hits = [];
  if (!HAS_FA.test(t)) return hits;
  if (/^[\s\S]*\\[dswb]|^\^|\$$/.test(t) && /[\\^$|?*+()[\]]/.test(t) && /\(\?|\[\^|\\s|\\d|\|/.test(t)) return hits;   // a regex source in a string
  if (RE.arabic.test(t)) hits.push('arabic-letter');
  if (RE.mi.test(t)) hits.push('zwnj-mi');
  if (RE.ha.test(t)) hits.push('zwnj-ha');
  if (RE.zwBroken.test(t)) hits.push('zwnj-broken');
  if (latinDigitHit(t)) hits.push('latin-digit');
  if (!FORMAL_OK_FILES.has(file) && RE.formal.test(t)) hits.push('formal');
  if (BOT_FILES.has(file) && t.split('\n').some(ltrLine)) hits.push('ltr-start');
  return hits;
}

export function scan(files = FILES) {
  const findings = [];
  for (const f of files) {
    const abs = path.join(ROOT, f);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    const strs = /\.html$/.test(f) ? htmlStrings(src) : jsStrings(src);
    for (const s of strs) for (const rule of lintText(f, s)) findings.push({ file: f, line: s.line, rule, text: s.text.replace(/\u0001/g, '…').replace(/\s+/g, ' ').trim().slice(0, 140) });
    if (HTML_PAGES.includes(f) && !/<html[^>]*\blang="fa"[^>]*\bdir="rtl"|<html[^>]*\bdir="rtl"[^>]*\blang="fa"/.test(src)) findings.push({ file: f, line: 1, rule: 'html-rtl', text: '<html> must carry lang="fa" dir="rtl"' });
  }
  return findings;
}

export function counts(findings) {
  const c = {};
  for (const x of findings) { c[x.file] = c[x.file] || {}; c[x.file][x.rule] = (c[x.file][x.rule] || 0) + 1; }
  return c;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const findings = scan();
  const now = counts(findings);
  if (args.has('--list')) for (const x of findings) console.log(`${x.file}:${x.line} ${x.rule} «${x.text}»`);
  if (args.has('--update')) {
    fs.writeFileSync(BASELINE, JSON.stringify({ note: 'Known Persian QA findings per file and rule. CI fails when a count goes UP. Lower these by rewriting the text, then run: node tools/qa/persian-lint.mjs --update', counts: now }, null, 2) + '\n');
    console.log('baseline written: ' + findings.length + ' findings');
    return;
  }
  const base = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')).counts : {};
  const worse = [];
  for (const [f, rules] of Object.entries(now)) for (const [r, n] of Object.entries(rules)) { const b = (base[f] && base[f][r]) || 0; if (n > b) worse.push({ f, r, n, b }); }
  const total = findings.length, baseTotal = Object.values(base).reduce((s, r) => s + Object.values(r).reduce((a, b) => a + b, 0), 0);
  if (worse.length) {
    console.error('Persian QA lint: NEW problems (file · rule · now > baseline):');
    for (const w of worse) {
      console.error(`  ${w.f} · ${w.r} · ${w.n} > ${w.b}`);
      for (const x of findings.filter((y) => y.file === w.f && y.rule === w.r)) console.error(`      ${x.file}:${x.line} «${x.text}»`);
    }
    process.exit(1);
  }
  const zero = ['arabic-letter', 'zwnj-broken', 'html-rtl'].filter((r) => findings.some((x) => x.rule === r));
  if (zero.length) { console.error('Persian QA lint: these rules must have no findings at all: ' + zero.join(', ')); for (const x of findings.filter((y) => zero.includes(y.rule))) console.error(`  ${x.file}:${x.line} ${x.rule} «${x.text}»`); process.exit(1); }
  console.log(`Persian QA lint ok · ${total} known findings (baseline ${baseTotal}) · ${FILES.length} files`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
