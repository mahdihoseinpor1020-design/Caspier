const { chromium } = require('/opt/npm-tools/node_modules/playwright'); const fs = require('fs');
const html = fs.readFileSync('/home/claude/build/admin.built.html', 'utf8');
const users = [1,2,3].map(i => ({ telegram_user_id: 100000000 + i, first_name: ['سارا','Ali','مریم'][i-1], username: i%2 ? 'user'+i : null, phone: '+9891••••56'+i, status: ['verified','verified','awaiting_contact'][i-1], created_at: '2026-11-1'+i+'T10:00:00Z' }));
const api = {
  '/api/health': { checks: [{name:'اتصال به Supabase و جدول کاربران',ok:true},{name:'جدول‌های پیام همگانی',ok:false,hint:'فایل RUN_THIS_IN_SUPABASE.sql را در Supabase اجرا کن'},{name:'بات پیام‌های کاربران را دریافت می‌کند',ok:true},{name:'Cron این Worker کار می‌کند',ok:false,hint:'یک Cron Trigger با * * * * * برای همین Worker بساز'}] },
  '/api/stats': { email: 'ادمین', by_status: { invited: 40, awaiting_contact: 25, verified: 310, declined: 12 }, daily: [3,5,2,8,13,9,15,11,7,12,18,20,16,22].map((n,i)=>({d:'2026-11-'+(i+1),n})), referred: 64 },
  '/api/users': { total: 3, page_size: 25, rows: users }, '/api/audience': { total: 310 },
  '/api/broadcasts': { rows: [{ id: 3, body: 'نسخه جدید آماده شد 🎉', status: 'sending', photo: true, counts: { sent: 120, blocked: 4, failed: 1, pending: 185 } }] },
  '/api/settings': { admin_chat: '123456789', bot_mode: 'poll', public_url: 'https://bot.example.workers.dev', cron_alive: false, bot_alive: true },
  '/api/audit': { rows: [{ created_at: '2026-11-18T09:00:00Z', admin_email: 'ادمین', action: 'broadcast_start' }] },
};
(async () => {
  const b = await chromium.launch();
  for (const [name, vp] of [['p', { width: 390, height: 844 }], ['l', { width: 1280, height: 800 }]]) {
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 2, isMobile: vp.width < 600, hasTouch: vp.width < 600 }); const p = await ctx.newPage();
    p.on('pageerror', e => console.log(name, 'PAGEERROR', e.message)); p.on('console', m => { if (m.type() === 'error') console.log(name, 'console.error', m.text()); });
    await p.route('https://admin.test/**', r => { const u = new URL(r.request().url()); if (u.pathname === '/') return r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }); const k = api[u.pathname]; return k ? r.fulfill({ json: k }) : r.fulfill({ status: 404, body: '{}' }); });
    for (const tab of ['home', 'users', 'msg', 'set']) {
      if (tab === 'home') await p.goto('https://admin.test/'); else await p.click('.tabs button[data-t=' + tab + ']'); await p.waitForTimeout(900);
      const ov = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1); if (ov) console.log(name, tab, 'HORIZONTAL OVERFLOW');
      await p.screenshot({ path: `/home/claude/build/ad_${name}_${tab}.png`, fullPage: name === 'p' });
    }
    await ctx.close();
  }
  await b.close(); console.log('done');
})();
