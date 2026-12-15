// Brand scan: no user-facing string may name the model vendor or an old brand. Only «کاسپیر» / "Caspier" reach users.
// Reads every string literal (and template text) in the user-facing sources with a small JS tokenizer (comments and regex
// literals are skipped), and HTML text in the templates. Technical literals are skipped: URLs / identifiers without spaces,
// and log / diagnostics lines (console.*, evt:, env names). Run: node platform/caspier-server/tools/brand-scan.mjs [--json]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const FORBIDDEN = /gemini|google|chatgpt|openai|جمنای|جمینی|جِمینای|گوگل|کاسپی(?!ر)|کاسپر/i;
export const SOURCES = [
  'cloudflare_workers/_work/bot.src.js', 'cloudflare_workers/_work/bot.pro.js', 'cloudflare_workers/_work/coach.js', 'cloudflare_workers/_work/security_guard.js', 'cloudflare_workers/_work/captcha.js', 'cloudflare_workers/_work/wellbeing_core.js', 'cloudflare_workers/_work/planner_plus.js', 'cloudflare_workers/_work/wellbeing_bot.js', 'cloudflare_workers/_work/planner_core.js', 'cloudflare_workers/_work/tutor_core.js', 'cloudflare_workers/_work/tutor_core.js', 'cloudflare_workers/_work/tutor_bot.js', 'cloudflare_workers/_work/planner_core.js', 'cloudflare_workers/_work/planner_bot.js', 'cloudflare_workers/_work/captcha.html', 'cloudflare_workers/_work/admin_pro.js', 'cloudflare_workers/_work/admin_overrides.js', 'cloudflare_workers/_work/admin_pro_ui.html',
  'platform/caspier-server/worker/worker.src.mjs', 'platform/caspier-server/worker/persona.json',
  ...fs.readdirSync(path.join(ROOT, 'platform/caspier-server/worker/parts')).filter((f) => /\.mjs$/.test(f)).map((f) => 'platform/caspier-server/worker/parts/' + f),
  ...fs.readdirSync(path.join(ROOT, 'platform/caspier-src/app/modules')).filter((f) => /\.js$/.test(f) && f !== 'demo-backend.js').map((f) => 'platform/caspier-src/app/modules/' + f),
  'platform/caspier-src/app/index.template.html', 'platform/caspier-server/site/gate.html',
].filter((f) => fs.existsSync(path.join(ROOT, f)));

/* string literals of a JS source: [{text, line}] */
export function jsStrings(src) {
  const out = []; let i = 0, line = 1, prev = '';
  const isRegexStart = () => /^$|[(,=:[!&|?{};+\-*%<>~^]$|\b(?:return|typeof|case|in|of|void|throw|else)$/.test(prev);
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; line += (src.slice(i, end).match(/\n/g) || []).length; i = end; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c, start = line; let j = i + 1, buf = '';
      while (j < src.length && src[j] !== q) {
        if (src[j] === '\\') {
          const u = /^u([0-9a-fA-F]{4})/.exec(src.slice(j + 1, j + 6));
          if (u) { buf += String.fromCharCode(parseInt(u[1], 16)); j += 6; continue; }
          buf += src[j + 1] === 'n' ? '\n' : (src[j + 1] || ''); j += 2; continue;
        }
        if (q === '`' && src[j] === '$' && src[j + 1] === '{') { let d = 1; j += 2; while (j < src.length && d) { if (src[j] === '{') d++; else if (src[j] === '}') d--; if (src[j] === '\n') line++; j++; } buf += ' … '; continue; }
        if (src[j] === '\n') line++;
        buf += src[j]; j++;
      }
      out.push({ text: buf, line: start }); i = j + 1; prev = 'x'; continue;
    }
    if (c === '/' && isRegexStart()) {                    /* regex literal: skipped */
      let j = i + 1, cls = false;
      while (j < src.length && src[j] !== '\n') { if (src[j] === '\\') { j += 2; continue; } if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; else if (src[j] === '/' && !cls) break; j++; }
      i = j + 1; while (/[a-z]/i.test(src[i] || '')) i++; prev = 'x'; continue;
    }
    if (/[\w$]/.test(c)) { let j = i; while (j < src.length && /[\w$]/.test(src[j])) j++; prev = src.slice(i, j); i = j; continue; }
    prev = c; i++;
  }
  return out;
}
const technical = (s) => !/\s/.test(s.trim()) || /^https?:\/\//.test(s.trim()) || /\b(?:default|script|style|img|font|connect)-src\b/.test(s);
/* a dialogue corpus (caspier-brain.js) lists what a STUDENT may type after «?» and intent names after «##»: only its answers count */
const userSays = (seg) => /^\s*(?:\?|##)/.test(seg);
export function scan() {
  const hits = [];
  for (const f of SOURCES) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8'), lines = src.split('\n');
    let strs;
    if (/\.json$/.test(f)) strs = [...src.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => ({ text: m[1], line: src.slice(0, m.index).split('\n').length }));
    else if (/\.html$/.test(f)) {
      const noScript = src.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, (m) => m.replace(/[^\n]/g, ' ')).replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
      strs = [...noScript.matchAll(/>([^<]+)</g), ...noScript.matchAll(/\b(?:title|alt|placeholder|aria-label|content)="([^"]*)"/g)].map((m) => ({ text: m[1], line: noScript.slice(0, m.index).split('\n').length }))
        .concat([...src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].flatMap((m) => { const base = src.slice(0, m.index).split('\n').length - 1; return jsStrings(m[1]).map((x) => ({ text: x.text, line: x.line + base })); }));
    } else strs = jsStrings(src);
    for (const s of strs) {
      if (!FORBIDDEN.test(s.text) || technical(s.text)) continue;
      const ln = lines[s.line - 1] || '';
      if (/console\.(log|warn|error)|\bevt\b|\blog\(/.test(ln)) continue;          /* diagnostics only, never shown to a user */
      s.text.split('\n').forEach((seg, k) => {
        if (!FORBIDDEN.test(seg) || userSays(seg) || technical(seg)) return;
        hits.push({ file: f, line: s.line + k, text: seg.replace(/\s+/g, ' ').trim().slice(0, 140) });
      });
    }
  }
  return hits;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const hits = scan();
  if (process.argv.includes('--json')) console.log(JSON.stringify(hits, null, 1));
  else for (const h of hits) console.log(h.file + ':' + h.line + '  ' + h.text);
  console.log('brand-scan: ' + (hits.length ? 'FAIL ' + hits.length : 'PASS') + ' (' + SOURCES.length + ' files)');
  process.exitCode = hits.length ? 1 : 0;
}
