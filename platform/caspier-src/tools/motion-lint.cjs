#!/usr/bin/env node
/* Caspier motion-lint — static audit of every transition / animation in the stylesheets.
   It exists because "sharp corners, then round" (island open) came from a class of bug that is invisible in a code review:
   an OVERSHOOTING spring driving a property whose valid range has a floor (border-radius 999→36 with a 3.8 % overshoot dips
   below 0 and clamps to a square). The lint finds that class, plus the usual cheap-looking / slow-on-weak-GPU suspects.

   usage: node tools/motion-lint.cjs [--json] [--strict]
   --strict exits 1 on any ERROR (used by verify-all.sh). WARN lines are advisory. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', 'app');
const FILES = ['v10.css', 'refined.css', 'v12.css', 'v13.css', 'profile.css', 'exams.css', 'tutor.css', 'planner.css', 'ux17.css', 'unify18.css'];
const json = process.argv.includes('--json'), strict = process.argv.includes('--strict');

/* tokens whose curve overshoots (y outside 0..1) */
const OVERSHOOT_TOKENS = ['--k-spring', '--k-spring-snappy', '--ease-spring'];           // --k-spring-soft is ≤0.3 %, treated as safe
function overshootingCurve(v) {
  if (OVERSHOOT_TOKENS.some(t => new RegExp('var\\(\\s*' + t + '\\s*[,)]').test(v))) return true;
  const m = [...v.matchAll(/cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/g)];
  return m.some(x => +x[2] > 1.0001 || +x[2] < -0.0001 || +x[4] > 1.0001 || +x[4] < -0.0001);
}
/* properties that are CLAMPED / invalid outside a range → overshoot visibly breaks them */
const FLOORED = /^(border-radius|border-(top|bottom)-(left|right)-radius|width|height|max-height|max-width|padding(-\w+)?|margin-\w+|gap|blur|filter|backdrop-filter|box-shadow|clip-path|inset|font-size|stroke-width|opacity)$/;
const LAYOUT = /^(width|height|min-height|max-height|min-width|max-width|top|left|right|bottom|margin(-\w+)?|padding(-\w+)?|gap|font-size|line-height|flex(-\w+)?|grid-template-\w+|inset)$/;

function strip(css) { return css.replace(/\/\*[\s\S]*?\*\//g, ''); }
/* minimal CSS walker: yields {sel, body, at[], line} for every style rule */
function* rules(css, offsetLines) {
  const stack = []; let i = 0, start = 0; const L = css.length;
  const lineAt = idx => css.slice(0, idx).split('\n').length;
  while (i < L) {
    const c = css[i];
    if (c === '{') {
      const head = css.slice(start, i).trim();
      stack.push({ head, bodyStart: i + 1, headIdx: start });
      start = i + 1;
    } else if (c === '}') {
      const top = stack.pop();
      if (top) {
        const body = css.slice(top.bodyStart, i);
        if (!/\{/.test(body) && !top.head.startsWith('@')) {
          yield { sel: top.head.replace(/\s+/g, ' '), body, at: stack.map(s => s.head).filter(h => h.startsWith('@')), line: lineAt(top.headIdx + (css.slice(top.headIdx).search(/\S/) || 0)) };
        } else if (top.head.startsWith('@keyframes') || top.head.startsWith('@-webkit-keyframes')) {
          yield { keyframes: top.head.replace(/@(-webkit-)?keyframes\s+/, ''), body, line: lineAt(top.headIdx) };
        }
      }
      start = i + 1;
    }
    i++;
  }
}
function decls(body) {
  const out = []; let depth = 0, cur = '';
  for (const ch of body) {
    if (ch === '(') depth++; if (ch === ')') depth--;
    if (ch === ';' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map(d => { const k = d.indexOf(':'); return k < 0 ? null : { p: d.slice(0, k).trim().toLowerCase(), v: d.slice(k + 1).trim() }; }).filter(Boolean);
}
function splitTop(v) { const o = []; let d = 0, cur = ''; for (const ch of v) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && d === 0) { o.push(cur.trim()); cur = ''; } else cur += ch; } if (cur.trim()) o.push(cur.trim()); return o; }

const findings = [];
const add = (level, file, line, sel, msg) => findings.push({ level, file, line, sel: sel.slice(0, 110), msg });
const stats = { transitions: 0, animations: 0, layoutAnim: 0, willChange: 0, backdrop: 0, filterBlurAnim: 0 };
const keyframeProps = {};
let hasLinearFallback = false, hasLinear = false;

for (const f of FILES) {
  const src = strip(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  if (/@supports\s+not\s*\(\s*transition-timing-function\s*:\s*linear\(/.test(src)) hasLinearFallback = true;
  for (const r of rules(src)) {
    if (r.keyframes) {
      const props = new Set(); const frames = r.body.split('}');
      for (const fr of frames) for (const d of decls(fr.slice(fr.indexOf('{') + 1))) props.add(d.p);
      keyframeProps[r.keyframes] = props;
      for (const p of props) {
        if (/^border(-\w+)?-radius$/.test(p)) add('WARN', f, r.line, '@keyframes ' + r.keyframes, 'animates ' + p + ' (repaint each frame; prefer a constant radius that the browser clamps)');
        if (LAYOUT.test(p)) add('WARN', f, r.line, '@keyframes ' + r.keyframes, 'animates layout property ' + p + ' (main-thread layout every frame)');
      }
      if (/filter\s*:\s*blur/.test(r.body)) stats.filterBlurAnim++;
      continue;
    }
    const ds = decls(r.body);
    for (const d of ds) {
      if (d.p === 'will-change') stats.willChange++;
      if (d.p === 'backdrop-filter' || d.p === '-webkit-backdrop-filter') stats.backdrop++;
      if (d.p === 'transition') {
        stats.transitions++;
        for (const t of splitTop(d.v)) {
          const prop = t.split(/\s+/)[0].toLowerCase();
          const over = overshootingCurve(t);
          if (prop === 'all') add('WARN', f, r.line, r.sel, '`transition: all` — animates every property that changes (including layout); name the properties');
          if (over && FLOORED.test(prop) && prop !== 'opacity')
            add(/radius/.test(prop) ? 'ERROR' : 'WARN', f, r.line, r.sel, 'overshooting spring on `' + prop + '` (value can leave its valid range: radius→0 = sharp corner, size < start = jelly bounce, blur/shadow < 0 = clamp flash)');
          if (LAYOUT.test(prop) && !/^(--|var)/.test(prop)) { stats.layoutAnim++; }
        }
      }
      if (d.p === 'animation' || d.p === 'animation-name') {
        stats.animations++;
        const m = d.v.match(/-?[a-zA-Z_][\w-]*/g) || [];
        if (/\b(both|forwards)\b/.test(d.v) && d.p === 'animation' && !/infinite/.test(d.v))
          add('WARN', f, r.line, r.sel, '`' + d.v.slice(0, 60) + '` freezes the last keyframe (fill forwards/both) — it keeps overriding later inline/individual transforms; use `backwards` unless the end state is meant to stick');
        if (/forwards|both/.test(d.v) && /infinite/.test(d.v)) add('WARN', f, r.line, r.sel, 'infinite + fill-mode is meaningless');
        for (const name of m) if (keyframeProps[name] && overshootingCurve(d.v)) {
          for (const p of keyframeProps[name]) if (/^border(-\w+)?-radius$/.test(p)) add('ERROR', f, r.line, r.sel, 'overshooting spring drives ' + name + ' which animates ' + p);
        }
      }
      if (/^(100vh|[\d.]+vh)$/.test(d.v.trim()) && /^(height|min-height|max-height)$/.test(d.p) && !/dvh|svh|-webkit-fill-available/.test(r.body))
        add('WARN', f, r.line, r.sel, d.p + ': ' + d.v + ' without a dvh/svh pair (iOS Safari: tall by the URL-bar height → content hidden / jumps)');
    }
    /* backdrop-filter without the -webkit- twin (Safari < 18 needs the prefix) */
    const hasBd = ds.some(d => d.p === 'backdrop-filter' && !/^none\b/.test(d.v)), hasWebkitBd = ds.some(d => d.p === '-webkit-backdrop-filter');
    if (hasBd && !hasWebkitBd) add('WARN', f, r.line, r.sel, 'backdrop-filter without -webkit-backdrop-filter (Safari ≤ 17 shows NO glass)');
    /* color-mix() is Safari ≥ 16.2: a declaration that uses it must have an earlier plain value for the same property in the same rule,
       or (for custom properties) be guarded — otherwise older Safari drops the whole declaration (no border / no shadow / no tint). */
    ds.forEach((d, idx) => {
      if (/color-mix\(/.test(d.v) && !d.p.startsWith('--') && !/!important/.test(d.v) === false) { /* important ones are handled the same */ }
      if (/color-mix\(/.test(d.v) && !d.p.startsWith('--')) {
        const earlier = ds.slice(0, idx).some(e => e.p === d.p && !/color-mix\(/.test(e.v));
        const prop = d.p; stats.colorMix = (stats.colorMix || 0) + 1;
        if (!earlier && !r.at.some(a => /@supports/.test(a))) stats.colorMixNoFallback = (stats.colorMixNoFallback || 0) + 1;   /* baseline is Safari/iOS >= 16.4 (documented in v13.css section 20) — counted, not listed */
      }
    });
    const hasMask = ds.some(d => d.p === 'mask-image' || d.p === 'mask'), hasWMask = ds.some(d => d.p === '-webkit-mask-image' || d.p === '-webkit-mask');
    if (hasMask && !hasWMask) add('WARN', f, r.line, r.sel, 'mask without -webkit-mask (Safari ≤ 15.3)');
    if (ds.some(d => /\blinear\(/.test(d.v)) && !ds.some(d => d.p.startsWith('--'))) { hasLinear = true; }
  }
}
if (hasLinear === false) { /* tokens live in custom properties; check them directly */ }
const tokensUseLinear = FILES.some(f => /--k-spring[\w-]*\s*:\s*linear\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
if (tokensUseLinear && !hasLinearFallback) add('ERROR', 'v13.css', 0, ':root tokens', '--k-spring* use linear() (Safari ≥ 17.2) with no `@supports not (transition-timing-function: linear(0,1))` fallback → on older Safari every `transition: … var(--k-spring)` is INVALID and the element jumps instead of animating');

/* dedupe */
const seen = new Set(), uniq = findings.filter(x => { const k = x.level + x.file + x.sel + x.msg; if (seen.has(k)) return false; seen.add(k); return true; });
const errors = uniq.filter(x => x.level === 'ERROR');
if (json) console.log(JSON.stringify({ stats, findings: uniq }, null, 1));
else {
  const by = {}; for (const x of uniq) (by[x.level] = by[x.level] || []).push(x);
  for (const lv of ['ERROR', 'WARN']) for (const x of by[lv] || []) console.log(`${lv} ${x.file}:${x.line}  ${x.sel}\n      ${x.msg}`);
  console.log(`\ninfo: ${stats.colorMixNoFallback || 0} color-mix() declarations rely on Safari/iOS >= 16.2 (accepted baseline)`);
  console.log(`${errors.length} error(s), ${(by.WARN || []).length} warning(s)  ·  transitions ${stats.transitions}, animations ${stats.animations}, will-change ${stats.willChange}, backdrop-filter ${stats.backdrop}`);
}
if (strict && errors.length) process.exit(1);
