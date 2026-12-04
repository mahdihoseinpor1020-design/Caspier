/* ---- /privacy (and /terms): a short public page about the data Caspier keeps and how to delete it. Static, no script, no cookies. ---- */
const PRIVACY_SECTIONS = [
  ['چی نگه می‌داریم؟', [
    'شناسه و نام تلگرامت، و شماره‌ی موبایلی که خودت فرستادی (در پلتفرم فقط به شکل رمزشده و نیمه‌پنهان نگه داشته می‌شه).',
    'جواب‌هات به سؤال‌های گزینش، وضعیت پرونده و نشان‌هات.',
    'پیشرفت درسی: تمرین‌ها، آزمون‌ها، اشتباه‌ها و برنامه‌ی مطالعه‌ات.',
    'سابقه‌ی خریدهای پرمیوم با ستاره‌ی تلگرام (برای پشتیبانی و بازگشت وجه).',
  ]],
  ['برای چی؟', [
    'فقط برای این‌که کاسپیر بتونه برات کار کنه: گزینش، تمرین هوشمند، مربی درسی و پشتیبانی.',
    'هیچ‌وقت داده‌هات رو نمی‌فروشیم و برای تبلیغ به کسی نمی‌دیم.',
  ]],
  ['دستیار هوشمند', [
    'وقتی از دستیار هوشمند کاسپیر سؤال می‌پرسی، متن سؤالت (بدون شماره و اطلاعات شناسایی) فقط برای ساختن جواب پردازش می‌شه.',
    'لطفاً اطلاعات خیلی شخصی، رمز یا شماره‌ی کارت توی گفتگو ننویس.',
  ]],
  ['کی می‌بینه؟', [
    'فقط تیم کوچیک کاسپیر، اون هم وقتی برای گزینش یا پشتیبانی لازم باشه. همه‌ی کارهای مدیریتی ثبت می‌شن.',
    'دسترسی به پایگاه داده فقط از سمت سرور کاسپیره و از بیرون بسته است.',
  ]],
  ['پاک کردن همه‌چیز', [
    'توی ربات بنویس /deleteme و تأیید کن: پرونده، شماره، یادداشت‌ها، مربی درسی و حساب پلتفرمت پاک می‌شه.',
    'توی پلتفرم: «حساب» ← «حذف حساب». نشست‌ها، نسخه‌ی ابری و پیشرفت درسیت از سرور پاک می‌شه.',
    'فقط سابقه‌ی پرداخت‌ها (بدون اطلاعات دیگه) برای پیگیری بازگشت وجه نگه داشته می‌شه.',
  ]],
  ['قوانین استفاده و خرید', [
    'کاسپیر یه همراه درسیه؛ جواب‌های دستیار ممکنه گاهی اشتباه باشه، پس با کتاب درسی چک کن.',
    'پرمیوم با ستاره‌ی تلگرام خریده می‌شه، تمدید خودکار نداره و روی اشتراک قبلی اضافه می‌شه.',
    'اگه مشکلی تو پرداخت بود، توی ربات بزن /paysupport؛ اگه درخواستت تأیید شد، ستاره‌ها از خود تلگرام برمی‌گردن.',
    'سوءاستفاده، اسپم یا تلاش برای دور زدن محدودیت‌ها باعث بسته شدن دسترسی می‌شه.',
  ]],
];
function privacyHtml() {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const body = PRIVACY_SECTIONS.map(([h, items]) => '<section><h2>' + esc(h) + '</h2><ul>' + items.map((i) => '<li>' + esc(i) + '</li>').join('') + '</ul></section>').join('');
  return '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="color-scheme" content="dark light"><title>حریم خصوصی و قوانین کاسپیر</title><style>'
    + ':root{--bg:#0b1020;--ink:#f3f5ff;--mute:#a9b2d6;--line:rgba(255,255,255,.12);--card:rgba(255,255,255,.06);--acc:#7dd3fc}'
    + '@media (prefers-color-scheme:light){:root{--bg:#f4f6ff;--ink:#101633;--mute:#4b5578;--line:rgba(16,22,51,.14);--card:#fff;--acc:#0b6aa2}}'
    + '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.9 system-ui,-apple-system,"Segoe UI","Vazirmatn","Noto Sans Arabic",Tahoma,sans-serif;padding:24px 16px}'
    + 'main{max-width:680px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}p.lead{color:var(--mute);margin:0 0 18px}'
    + 'section{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:14px 18px;margin:0 0 12px}h2{font-size:17px;margin:0 0 6px;color:var(--acc)}'
    + 'ul{margin:0;padding:0 20px 0 0}li{margin:4px 0}footer{color:var(--mute);font-size:13px;margin-top:18px;text-align:center}</style></head><body><main>'
    + '<h1>حریم خصوصی و قوانین کاسپیر</h1><p class="lead">کوتاه و خودمونی: چی ازت نگه می‌داریم، چرا، و چطور هر وقت خواستی پاکش کنی.</p>'
    + body + '<footer>سؤالی داشتی؟ توی ربات کاسپیر از بخش پشتیبانی بپرس. · آخرین به‌روزرسانی: آذر ۱۴۰۵</footer></main></body></html>';
}
function privacyResponse(method) {
  return new Response(method === 'HEAD' ? null : privacyHtml(), { status: 200, headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", ...SEC } });
}
