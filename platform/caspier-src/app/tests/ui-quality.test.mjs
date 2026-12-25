import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(app, name), 'utf8');
const tpl = read('index.template.html'), chat = read('modules/chat-char.js'), css = read('caspier-chat.css'), main = read('modules/app-main.js');

test('one shared status mark is created in the thread, never one avatar per AI message', () => {
  assert.match(chat, /S\.stage\s*=\s*el\('div',\s*'kc-stage'\)/);
  assert.match(chat, /CaspierMark\.create\(S\.host/);
  assert.match(chat, /data-beat', 'orb'/);
  assert.match(chat, /thread\.insertBefore\(S\.stage,\s*thread\.firstChild\)/);
  assert.doesNotMatch(chat, /kc-av|decorate\(|\.msg-ai[\s\S]{0,100}insertBefore/);
  assert.equal((tpl.match(/id="kcStage"/g) || []).length, 0, 'stage is dynamically created exactly once by the guarded singleton');
  assert.match(css, /\.kc-stage\{[^}]*position:absolute/);
});

test('thread content is transparent beneath the status mark and fades at its top edge', () => {
  assert.match(css, /#coachMessages::before\{[^}]*position:sticky/);
  assert.match(css, /linear-gradient\(to bottom,[^}]*transparent/);
  assert.match(css, /\.msg-ai\{[^}]*background:transparent!important/);
});

test('welcome, home and coach transitions plus fresh-message motion respect reduced-motion', () => {
  assert.match(main, /welcome-home-enter/);
  assert.match(main, /route-coach-enter/);
  assert.match(main, /msg-enter-once/);
  assert.match(css, /body\.welcome-home-enter \.view\[data-view="home"\]\.active\{animation:homeRouteEnter/);
  assert.match(css, /body\.route-coach-enter \.view\[data-view="coach"\]\.active\{animation:coachRouteEnter/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)[\s\S]*msg-enter-once[\s\S]*animation:none!important/);
});

test('response reactions are accessible, actionable local feedback and do not claim server sync', () => {
  assert.match(chat, /aria-pressed/);
  assert.match(chat, /addEventListener\('click'/);
  assert.match(chat, /فقط در همین گفتگو/);
  assert.doesNotMatch(chat, /fetch\(|CaspierData|sync|server-AI/i);
  assert.match(chat, /button\.type\s*=\s*'button'/);
  assert.match(css, /min-width:40px;min-height:40px/);
});

test('Mini App layout respects safe-area variables, reduced motion, and a 390px viewport', () => {
  assert.match(css, /var\(--safe-[lr]/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /max-width:\s*420px/);
  assert.match(css, /flex-wrap:\s*wrap/);
  assert.match(tpl, /viewport-fit=cover/);
});

test('thinking indicator is visible, animated with three dots, and honors reduced motion', () => {
  assert.match(main, /ct-thinking-status[^]*Thinking/);
  assert.match(main, /ct-thinking-dots[^]*<i><\/i><i><\/i><i><\/i>/);
  assert.match(tpl, /@keyframes ct-dot-pulse/);
  assert.match(tpl, /\.ct-thinking-dots i:nth-child\(2\)\{animation-delay:/);
  assert.match(tpl, /\.ct-thinking-dots i:nth-child\(3\)\{animation-delay:/);
  assert.match(tpl, /@media\(prefers-reduced-motion:reduce\)\{\.ct-thinking-dots i\{animation:none/);
});
