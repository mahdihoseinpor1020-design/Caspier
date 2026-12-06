/* ---- /privacy and /terms: the public legal pages (text in parts/62-legal-text.mjs, shared with the bot). Static HTML, no script,
   no cookies, strict CSP. Mobile first: every long word / URL wraps, nothing is wider than the screen. ---- */
function legalDoc(kind) { return kind === 'terms' ? LEGAL_TERMS : LEGAL_PRIVACY; }
function legalHtml(kind, env) {
  const st = STARS(env || {});
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ch = legalChannelUrl(env), DM = '\u0001dm\u0001';
  const dmHtml = ch ? '<a href="' + esc(ch) + '" rel="noopener">' + esc(LEGAL_DM_TEXT) + '</a>' : esc(LEGAL_DM_TEXT);
  const t = (s) => esc(legalFill(s, st.price, st.days, DM)).split(DM).join(dmHtml);
  const doc = legalDoc(kind);
  const other = kind === 'terms' ? ['/privacy', 'سیاست حریم خصوصی'] : ['/terms', 'قوانین و شرایط استفاده'];
  const summary = '<section class="sum" aria-label="خلاصه"><h2>خلاصه در پنج خط</h2><ol>' + doc.summary.map((i) => '<li>' + t(i) + '</li>').join('') + '</ol></section>';
  const body = doc.sections.map(([h, items]) => '<section><h2>' + t(h) + '</h2><ul>' + items.map((i) => '<li>' + t(i) + '</li>').join('') + '</ul></section>').join('');
  return '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="color-scheme" content="dark light"><meta name="legal-version" content="' + esc(LEGAL_VERSION) + '"><title>' + t(doc.title) + '</title><style>'
    + ':root{--bg:#0b1020;--ink:#f3f5ff;--mute:#a9b2d6;--line:rgba(255,255,255,.12);--card:rgba(255,255,255,.06);--acc:#7dd3fc}'
    + '@media (prefers-color-scheme:light){:root{--bg:#f4f6ff;--ink:#101633;--mute:#4b5578;--line:rgba(16,22,51,.14);--card:#fff;--acc:#0b6aa2}}'
    + '*{box-sizing:border-box}html,body{max-width:100%;overflow-x:hidden}'
    + 'body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.95 system-ui,-apple-system,"Segoe UI","Vazirmatn","Noto Sans Arabic",Tahoma,sans-serif;padding:20px 14px;overflow-wrap:anywhere;word-break:break-word}'
    + 'main{width:100%;max-width:720px;margin:0 auto}h1{font-size:22px;line-height:1.5;margin:0 0 6px}p.meta{color:var(--mute);font-size:14px;margin:0 0 6px}p.lead{color:var(--mute);margin:0 0 16px}'
    + 'section{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:14px 16px;margin:0 0 12px}section.sum{border-color:var(--acc)}h2{font-size:17px;line-height:1.6;margin:0 0 6px;color:var(--acc)}'
    + 'ul,ol{margin:0;padding:0 20px 0 0}li{margin:5px 0}nav{margin:0 0 16px;font-size:14px}a{color:var(--acc)}footer{color:var(--mute);font-size:13px;margin-top:18px;text-align:center}</style></head><body><main>'
    + '<h1>' + t(doc.title) + '</h1>'
    + '<p class="meta">نسخهٔ ' + esc(LEGAL_VERSION_FA) + ' · تاریخ اجرا: ' + esc(LEGAL_DATE_FA) + ' · ' + esc(LEGAL_OWNER) + '</p>'
    + '<p class="lead">' + t(doc.lead) + '</p><nav><a href="' + other[0] + '">' + esc(other[1]) + '</a></nav>'
    + summary + body
    + '<footer>سؤالی داشتی؟ از بخش «پشتیبانی» ربات کاسپیر (/support) یا ' + dmHtml + ' بپرس. پشتیبانی پرداخت: /paysupport</footer></main></body></html>';
}
function legalResponse(kind, method, env) {
  return new Response(method === 'HEAD' ? null : legalHtml(kind, env), { status: 200, headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", ...SEC } });
}
