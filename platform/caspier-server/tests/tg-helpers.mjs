// A fake Telegram (Bot API) plus builders for webhook updates. Nothing here talks to the real Telegram.
import crypto from 'node:crypto';
import { tgWebhookSecret } from '../worker/worker.mjs';

export const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmn';
export const BOT = 'caspier_test_bot';
export const ADMIN = 900001, ADMIN2 = 900002;
export const TG_ENV = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: BOT, ADMIN_TG_IDS: ADMIN + ',' + ADMIN2, ACCESS_MODE: 'waitlist' };

/* Wraps the real fetch: calls to api.telegram.org are answered here and recorded, everything else (the database shim) goes through. */
export function makeFakeTelegram(realFetch = fetch) {
  const calls = []; let mid = 1000; const failures = []; let dbDown = false; let rate = null;
  /* rateWindow(true): the bot's fixed-window flood counter (rate_hit, keys 'tg:…') is answered here from ONE window that never rolls
     over, so a test can never straddle a minute boundary of the database clock (the T14 flake). rateWindow(false) → the real database. */
  const hooks = { dbDown: (v) => { dbDown = v; }, rateWindow: (on) => { rate = on ? new Map() : null; } };
  async function fetchImpl(url, init) {
    const u = String(url);
    const m = u.match(/^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/);
    if (!m) {
      if (dbDown && /\/rest\/v1\/rpc\/tg_update_seen/.test(u)) throw new TypeError('db down');
      if (rate && /\/rest\/v1\/rpc\/rate_hit$/.test(u)) {
        const p = (JSON.parse((init && init.body) || '{}').p) || {};
        if (String(p.key || '').startsWith('tg:')) {
          const n = (rate.get(p.key) || 0) + 1; rate.set(p.key, n);
          return new Response(JSON.stringify({ allowed: n <= p.limit, count: n, limit: p.limit, retry_after: p.window_seconds }), { headers: { 'content-type': 'application/json' } });
        }
      }
      return realFetch(url, init);
    }
    if (m[1] !== TOKEN) return new Response(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }), { status: 401 });
    const payload = init && init.body ? JSON.parse(init.body) : {};
    calls.push({ method: m[2], ...payload });
    const f = failures.findIndex((x) => x.method === m[2] && (!x.chat || x.chat === payload.chat_id));
    if (f >= 0) { const fl = failures[f]; if (!fl.keep) failures.splice(f, 1); return new Response(JSON.stringify({ ok: false, error_code: fl.code, description: fl.desc, ...(fl.retry ? { parameters: { retry_after: fl.retry } } : {}) }), { status: fl.code }); }
    if (m[2] === 'getMe') return new Response(JSON.stringify({ ok: true, result: { id: 123456789, is_bot: true, username: BOT } }));
    if (m[2] === 'getWebhookInfo') return new Response(JSON.stringify({ ok: true, result: { url: 'x', pending_update_count: 0 } }));
    return new Response(JSON.stringify({ ok: true, result: m[2].startsWith('send') || m[2].startsWith('edit') ? { message_id: ++mid } : true }));
  }
  return {
    fetch: fetchImpl, calls, hooks,
    fail: (method, code, desc, o = {}) => failures.push({ method, code, desc, ...o }),
    clear: () => { calls.length = 0; },
    to: (chat) => calls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && c.chat_id === chat),
    lastTo: (chat) => { const a = calls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && c.chat_id === chat); return a[a.length - 1]; },
    texts: (chat) => calls.filter((c) => c.method === 'sendMessage' && c.chat_id === chat).map((c) => c.text),
    of: (method) => calls.filter((c) => c.method === method),
  };
}
export const buttons = (c) => ((c && c.reply_markup && c.reply_markup.inline_keyboard) || []).flat();
export const button = (c, re) => buttons(c).find((b) => re.test(b.text) || re.test(b.callback_data || ''));
export const plain = (html) => String(html || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

let uid = 5000, mid = 1;
export const from = (id, extra = {}) => ({ id, is_bot: false, first_name: 'T' + id, language_code: 'fa', ...extra });
export const msg = (id, text, extra = {}) => ({ update_id: ++uid, message: { message_id: ++mid, from: from(id, extra.from), chat: { id, type: 'private' }, date: Math.floor(Date.now() / 1000), text } });
export const contactMsg = (id, phone, owner = id) => ({ update_id: ++uid, message: { message_id: ++mid, from: from(id), chat: { id, type: 'private' }, date: 1, contact: { phone_number: phone, first_name: 'x', user_id: owner } } });
export const cbq = (id, data, message = { text: '' }) => ({ update_id: ++uid, callback_query: { id: 'cb' + uid, from: from(id), message: { message_id: ++mid, chat: { id, type: 'private' }, text: '', ...message }, data } });

export async function hook(h, update, { secret, e } = {}) {
  const env = e || h.env;
  return h.call('POST', '/api/telegram/webhook', { body: update, origin: '', headers: { 'x-telegram-bot-api-secret-token': secret === undefined ? await tgWebhookSecret(env) : secret }, ip: '149.154.167.1', e: env });
}

/* a signed Mini App launch string, built with node:crypto (independent of the Worker's implementation) */
export function initData({ id = 700001, authDate = Math.floor(Date.now() / 1000), token = TOKEN, extra = {}, tamper = false } = {}) {
  const fields = { auth_date: String(authDate), query_id: 'AAH' + id, user: JSON.stringify({ id, first_name: 'T', language_code: 'fa', username: 'someone' }), signature: 'sigsigsig', ...extra };
  const dcs = Object.keys(fields).sort().map((k) => k + '=' + fields[k]).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dcs).digest('hex');
  const p = new URLSearchParams({ ...fields, hash });
  let s = p.toString();
  if (tamper) s = s.replace('someone', 'mallory');
  return s;
}
