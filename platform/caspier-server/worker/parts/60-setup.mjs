/* One-time setup page: GET /setup shows a form, POST /api/telegram/setup connects the bot to this site.
   It exists so nobody has to type API calls: open the page, paste the setup token, press the button.
   Guarded by SETUP_TOKEN (a Cloudflare variable you delete afterwards — without it, both routes answer 404). Prints no secret, ever. */
const SETUP_HEADERS = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'", 'x-frame-options': 'DENY' };
const PUBLIC_COMMANDS = [['start', 'شروع'], ['menu', 'منوی اصلی'], ['progress', 'پیشرفت من'], ['tasks', 'تسک‌ها'], ['plan', 'برنامهٔ امروز'], ['goal', 'هدف روزانه'],
  ['exam', 'تاریخ آزمون'], ['chat', 'مشاوره'], ['account', 'حساب من'], ['app', 'باز کردن ' + BRAND.name], ['help', 'راهنما']];

function setupPage(inner, status = 200) {
  const html = '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
    '<title>راه‌اندازی ربات ' + esc(BRAND.name) + '</title><style>:root{color-scheme:light dark}body{font:16px/1.9 system-ui,Tahoma,sans-serif;max-width:560px;margin:0 auto;padding:24px 16px;background:Canvas;color:CanvasText}' +
    'h1{font-size:22px}input,button{font:inherit;padding:12px 14px;border-radius:12px;border:1px solid GrayText;width:100%;box-sizing:border-box;margin-top:8px}button{background:#4f46e5;color:#fff;border:0;font-weight:700;cursor:pointer}' +
    'li{margin:8px 0}.ok{color:#15803d}.bad{color:#b91c1c}small{opacity:.75}code{direction:ltr;unicode-bidi:isolate}</style></head><body>' + inner + '</body></html>';
  return new Response(html, { status, headers: SETUP_HEADERS });
}
function setupForm(note) {
  return setupPage('<h1>راه‌اندازی ربات ' + esc(BRAND.name) + '</h1>' + (note ? '<p class="bad">' + esc(note) + '</p>' : '') +
    '<p>این صفحه ربات تلگرام را فقط یک بار به این سایت وصل می‌کند. «کد راه‌اندازی» همان مقداری است که در تنظیمات Cloudflare با نام <code>SETUP_TOKEN</code> ذخیره کرده‌ای.</p>' +
    '<form method="post" action="/api/telegram/setup" autocomplete="off"><label>کد راه‌اندازی<input name="token" type="password" required minlength="12" autocomplete="off"></label><button type="submit">وصل کن</button></form>' +
    '<p><small>بعد از موفقیت، متغیر SETUP_TOKEN را از Cloudflare پاک کن؛ با پاک‌شدنش این صفحه از کار می‌افتد.</small></p>');
}

async function runTelegramSetup(env, fetchImpl, sleep, origin) {
  const steps = []; const step = (ok, title, detail) => steps.push({ ok, title, detail: detail || '' });
  const call = (m, p) => tgCall(env, fetchImpl, sleep, m, p, 15000);
  const me = await call('getMe', {});
  if (!me.ok) { step(false, 'اتصال به تلگرام', 'تلگرام توکن را قبول نکرد (' + me.desc + '). توکن ربات را در BotFather بررسی کن و دوباره در متغیر TELEGRAM_BOT_TOKEN بگذار.'); return steps; }
  const same = String(me.result.username || '').toLowerCase() === botUsername(env).toLowerCase();
  step(same, 'شناسایی ربات', same ? '@' + me.result.username : 'نام کاربری ربات @' + me.result.username + ' است ولی در TELEGRAM_BOT_USERNAME چیز دیگری نوشته‌ای.');
  if (!/^https:\/\//.test(origin) && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(origin)) { step(false, 'وب‌هوک', 'تلگرام فقط آدرس https قبول می‌کند.'); return steps; }
  const wh = await call('setWebhook', { url: origin + '/api/telegram/webhook', secret_token: await tgWebhookSecret(env), allowed_updates: ['message', 'callback_query'], max_connections: 20, drop_pending_updates: true });
  step(wh.ok, 'وب‌هوک (دریافت پیام‌ها)', wh.ok ? origin + '/api/telegram/webhook' : wh.desc);
  const cmds = await call('setMyCommands', { commands: PUBLIC_COMMANDS.map(([command, description]) => ({ command, description })) });
  step(cmds.ok, 'فهرست دستورها', cmds.ok ? '' : cmds.desc);
  const ids = [...adminIds(env)]; let adminOk = 0;
  for (const id of ids) {
    const r = await call('setMyCommands', { commands: PUBLIC_COMMANDS.map(([command, description]) => ({ command, description })).concat([{ command: 'admin', description: 'پنل مدیریت' }]), scope: { type: 'chat', chat_id: id } });
    if (r.ok) adminOk++;
  }
  step(ids.length > 0 && adminOk === ids.length, 'دستور مدیریت', ids.length ? (adminOk === ids.length ? fa(adminOk) + ' مدیر' : 'برای بعضی مدیرها ثبت نشد؛ آن‌ها باید یک بار به ربات پیام داده باشند و سپس دوباره این صفحه را اجرا کنی.') : 'ADMIN_TG_IDS خالی است. شناسهٔ خودت را با فرستادن /whoami به ربات بگیر و در Cloudflare بگذار.');
  const menu = await call('setChatMenuButton', { menu_button: { type: 'web_app', text: BRAND.openButton, web_app: { url: origin + '/' } } });
  step(menu.ok, 'دکمهٔ منو (مینی‌اپ)', menu.ok ? '' : menu.desc);
  const d1 = await call('setMyDescription', { description: BRAND.botDescription }), d2 = await call('setMyShortDescription', { short_description: BRAND.botShortDescription });
  step(d1.ok && d2.ok, 'توضیح ربات', d1.ok && d2.ok ? '' : (d1.desc || d2.desc));
  const info = await call('getWebhookInfo', {});
  if (info.ok) step(!info.result.last_error_message, 'وضعیت وب‌هوک', info.result.last_error_message ? 'آخرین خطای تلگرام: ' + info.result.last_error_message : 'بدون خطا');
  return steps;
}
function setupResult(steps, origin) {
  const ok = steps.every((s) => s.ok);
  return setupPage('<h1>' + (ok ? '✅ ربات وصل شد' : '⚠️ چند مورد نیاز به بررسی دارد') + '</h1><ul>' +
    steps.map((s) => '<li class="' + (s.ok ? 'ok' : 'bad') + '">' + (s.ok ? '✅ ' : '❌ ') + esc(s.title) + (s.detail ? '<br><small>' + esc(s.detail) + '</small>' : '') + '</li>').join('') + '</ul>' +
    (ok ? '<p>حالا در تلگرام به ربات پیام <code>/start</code> بده. بعد از اطمینان، متغیر <code>SETUP_TOKEN</code> را از Cloudflare پاک کن.</p>' : '<p>مشکل را برطرف کن و همین صفحه را دوباره اجرا کن؛ اجرای دوباره بی‌خطر است.</p>') +
    '<p><small>' + esc(origin) + '</small></p>');
}
