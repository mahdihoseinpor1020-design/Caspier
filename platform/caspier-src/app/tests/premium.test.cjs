'use strict';
// premium.js (online build): premium / medals card, Telegram Stars purchase, voice questions.
// What must hold: inert without the account module; nothing is granted client-side; the purchase asks the SERVER for an invoice and only ever
// opens a Telegram link; non-access users are not offered a purchase; no key, no innerHTML; the template's demo button is gone.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname, '../modules/premium.js'), 'utf8');
const tpl = fs.readFileSync(path.join(__dirname, '../index.template.html'), 'utf8');

function sandbox(acc, extra) {
  const posted = [], opened = [], toasts = [];
  const node = () => ({ children: [], attrs: {}, classList: { add() {}, remove() {}, toggle() {} }, style: {}, appendChild(c) { this.children.push(c); return c; }, removeChild(c) { this.children = this.children.filter((x) => x !== c); }, get firstChild() { return this.children[0] || null; }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, insertBefore(c) { this.children.push(c); }, isConnected: true });
  const document = { createElement: node, createTextNode: (t) => ({ text: t }), querySelector: () => null, getElementById: () => null, addEventListener() {}, body: node(), hidden: false };
  const win = { document, showToast: (t) => toasts.push(t), addEventListener() {}, TelegramWebviewProxy: { postEvent: (n, d) => posted.push([n, JSON.parse(d)]) }, open: (u) => { opened.push(u); return {}; }, location: { href: '' }, navigator: {}, ...extra };
  if (acc) win.CaspierAccount = acc;
  vm.runInNewContext(src, { window: win, Object, JSON, String, Array, Date, Promise, setTimeout, clearTimeout, Uint8Array });
  return { win, posted, opened, toasts };
}

test('P1 inert without the account module (artifact / standalone build): defines nothing', () => {
  const { win } = sandbox(null);
  assert.equal(win.CaspierPremium, undefined); assert.equal(win.CaspierVoice, undefined);
});

test('P2 purchase: refused locally for a non-access user, and the server is not even asked', async () => {
  const calls = [];
  const acc = { phase: 'user', status: 'pending', inMiniApp: true, request: (m, p) => { calls.push(p); return Promise.resolve({ ok: false, status: 403, body: {} }); }, onChange() {} };
  const { win, toasts } = sandbox(acc);
  win.CaspierPremium.buy(); await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls, []); assert.match(toasts.pop(), /دسترسی/);
});

test('P3 purchase inside Telegram: the SERVER makes the invoice; the Mini App opens it natively with the slug', async () => {
  const calls = [];
  const acc = { phase: 'user', status: 'approved', inMiniApp: true, onChange() {},
    request: (m, p) => { calls.push(m + ' ' + p); return Promise.resolve(p === '/api/premium/invoice' ? { ok: true, status: 200, body: { ok: true, link: 'https://t.me/$Slug_1', slug: 'Slug_1' } } : { ok: false, status: 0, body: {} }); } };
  const { win, posted, opened } = sandbox(acc);
  win.CaspierPremium.buy(); await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls, ['POST /api/premium/invoice']);
  assert.deepEqual(posted.find((x) => x[0] === 'web_app_open_invoice'), ['web_app_open_invoice', { slug: 'Slug_1' }]); assert.deepEqual(opened, []);
});

test('P4 a link that is not a Telegram link is never opened', async () => {
  const acc = { phase: 'user', status: 'approved', inMiniApp: false, onChange() {}, request: () => Promise.resolve({ ok: true, status: 200, body: { ok: true, link: 'https://evil.example/pay', slug: '' } }) };
  const { win, opened, toasts } = sandbox(acc);
  win.CaspierPremium.buy(); await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(opened, []); assert.ok(toasts.length);
});

test('P5 invoice_closed(paid) from Telegram re-reads premium from the server (nothing is granted client-side)', async () => {
  const calls = [];
  const acc = { phase: 'user', status: 'approved', inMiniApp: true, onChange() {}, request: (m, p) => { calls.push(p); return Promise.resolve({ ok: true, status: 200, body: { ok: true, premium: { active: true, paidCount: 1 }, medals: [], trial: {} } }); } };
  const { win } = sandbox(acc);
  win.Telegram.WebView.receiveEvent('invoice_closed', { slug: 'x', status: 'paid' }); await new Promise((r) => setTimeout(r, 5));
  assert.ok(calls.includes('/api/premium'));
  assert.ok(!/premium_until\s*=|premiumUntil\s*=/.test(src), 'the client never writes premium state');
});

test('P6 static: DOM API only, no key, voice goes to the same-origin API; the template wires the real buttons', () => {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(code));
  assert.ok(!/AIza[0-9A-Za-z_-]{10,}|sk-[A-Za-z0-9_-]{16,}|x-goog-api-key|generativelanguage/.test(src), 'no provider key or provider URL in the client');
  assert.match(src, /'\/api\/ai\/voice'/); assert.match(src, /'\/api\/premium\/invoice'/);
  assert.match(src, /voiceStatus\('Listening', '🎙'\)/); assert.match(src, /voiceStatus\('Thinking', '🤔'\)/); assert.match(src, /setVoiceStatus\('Speaking', '🔊'\)/);
  assert.match(src, /a\.addEventListener\('ended', finish\)/); assert.match(src, /a\.addEventListener\('error', finish\)/); assert.match(src, /clearVoiceStatus\(\)/);
  assert.match(tpl, /data-on-click="closeSheet\('premiumModal'\); premiumBuy\(\);"/); assert.ok(!/پرداخت واقعی بعداً وصل می‌شه/.test(tpl), 'the demo purchase toast is gone');
  assert.match(tpl, /aria-label="ورودی صوتی" data-on-click="voiceAsk\(\)"/);
  assert.match(tpl, /\/\*@inline premium\.js\*\//);
});
