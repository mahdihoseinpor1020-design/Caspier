/* Admin broadcasts — message a segment of the people, or all of them, from the Telegram admin console.

   Three layers, each testable on its own:
   1. pure functions: parse an audience / a message, render it for one person, classify what Telegram answered, draw the progress view;
   2. createBroadcaster: the SENDER. Works in small, resumable ticks (Cloudflare gives each request ~50 outgoing calls): claim a batch with a
      lease, send, write the results back in chunks of 5. Safe to run twice at once, safe to be killed at any moment;
   3. createBroadcastConsole: the admin's conversation in Telegram (pick audience → write → preview → test → confirm → live progress).

   Promises it keeps:  nobody is messaged twice by one broadcast (the audience is frozen when it starts) · people who muted or blocked the bot are
   never in it · a big send needs a second, explicit confirmation · it can be paused, resumed or cancelled at any moment · Telegram's rate limit
   (HTTP 429) slows it down instead of failing it · every message carries a one-tap "don't send me announcements" button. */

const BC_CFG = { MAX_BODY: 3000, MAX_RENDER: 4000, BATCH: 20, REPORT_EVERY: 5, MAX_ATTEMPTS: 4, GAP_MS: 40, BUDGET_MS: 20000, SUBREQ: 40, BIG: 20 };
const BC_STATUS_CODE = { approved: 'approved', a: 'approved', pending: 'pending', p: 'pending', rejected: 'rejected', r: 'rejected', suspended: 'suspended', s: 'suspended' };
const BC_STATUS_FA = { approved: 'تأییدشده‌ها', pending: 'منتظرِ تأیید', rejected: 'ردشده‌ها', suspended: 'معلق‌ها' };
const BC_PRESETS = {
  all: ['🌍 همهٔ تأییدشده‌ها', { status: ['approved'] }],
  new: ['🆕 تازه‌ثبت‌نام‌ها (۷ روز اخیر)', { status: ['approved'], joined_days: 7 }],
  hot: ['🔥 فعال‌های ۳ روز اخیر', { status: ['approved'], active_days: 3 }],
  idle: ['😴 غیرفعال‌ها (۱۴ روز)', { status: ['approved'], idle_days: 14 }],
  exam: ['📅 آزمون تا ۳۰ روز دیگر', { status: ['approved'], exam_days: 30 }],
  wait: ['⏳ منتظرِ تأیید (اعلام وضعیت)', { status: ['pending'] }],
};
const BC_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ---------------------------------------------------------------- 1. pure functions */
function bcDigits(t) {
  return String(t == null ? '' : t).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[،٬]/g, ',');
}
/* an audience rule from anywhere (a preset, a typed filter, a stored state) → one clean, bounded object, or null */
function bcCleanFilter(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  const out = {};
  const st = Array.isArray(f.status) ? f.status : ['approved'];
  const set = [...new Set(st.map((s) => BC_STATUS_CODE[String(s).toLowerCase()]).filter(Boolean))];
  if (!set.length || set.length !== st.length && st.some((s) => !BC_STATUS_CODE[String(s).toLowerCase()])) return null;
  out.status = set;
  for (const [key, max] of [['joined_days', 3650], ['idle_days', 3650], ['active_days', 3650], ['exam_days', 1095]]) {
    if (f[key] == null) continue;
    const n = Number(f[key]);
    if (!Number.isInteger(n) || n < 1 || n > max) return null;
    out[key] = n;
  }
  if (out.idle_days && out.active_days) return null;
  return out;
}
const BC_KEYS = { status: 'status', st: 'status', joined: 'joined_days', new: 'joined_days', idle: 'idle_days', inactive: 'idle_days', active: 'active_days', exam: 'exam_days' };
function bcParseFilterText(text) {
  const raw = bcDigits(text).trim().toLowerCase();
  if (!raw || raw.length > 200) return { ok: false, error: 'فیلتر خالی یا خیلی بلند است.' };
  const f = {};
  for (const tok of raw.split(/\s+/)) {
    const m = /^([a-z]+)=([a-z0-9,+]+)$/.exec(tok);
    if (!m || !BC_KEYS[m[1]]) return { ok: false, error: 'این بخش را نفهمیدم: «' + esc(tok.slice(0, 30)) + '»' };
    const key = BC_KEYS[m[1]];
    if (f[key] !== undefined) return { ok: false, error: 'کلید «' + esc(m[1]) + '» دوبار آمده.' };
    f[key] = key === 'status' ? m[2].split(/[,+]/).filter(Boolean) : Number(m[2]);
  }
  if (f.idle_days && f.active_days) return { ok: false, error: 'idle و active را با هم نمی‌شود (یکی را بنویس).' };
  const c = bcCleanFilter(f);
  if (!c) return { ok: false, error: 'مقدارها معتبر نیست. وضعیت: approved,pending,rejected,suspended — عددها ۱ تا ۳۶۵۰ (exam تا ۱۰۹۵).' };
  return { ok: true, filter: c };
}
function bcDescribe(f) {
  const c = bcCleanFilter(f); if (!c) return '—';
  const L = [c.status.map((s) => BC_STATUS_FA[s]).join(' + ')];
  if (c.joined_days) L.push('عضو شده در ' + fa(c.joined_days) + ' روز اخیر');
  if (c.active_days) L.push('فعال در ' + fa(c.active_days) + ' روز اخیر');
  if (c.idle_days) L.push('بدون فعالیت ' + fa(c.idle_days) + ' روز یا بیشتر');
  if (c.exam_days) L.push('آزمون تا ' + fa(c.exam_days) + ' روز دیگر');
  return L.join(' · ');
}
const BC_PH = /\{([^{}]{1,40})\}/g, BC_PH_OK = /^(name|streak|goal|days_to_exam)(\|[^{}|]{0,30})?$/;
const BC_BTN = /\n?\[\[([^\]|\n]{1,40})\|([^\]\n]{4,380})\]\]\s*$/;
/* the admin's text → { body (template), button } or a clear error. Plain text; **bold**; {name} {streak} {goal} {days_to_exam}; last line [[متن دکمه|https://…]] */
function bcParseMessage(raw) {
  let t = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  if (!t) return { ok: false, error: 'متن خالی است.' };
  let button_text = null, button_url = null;
  const bm = BC_BTN.exec(t);
  if (bm) {
    let u; try { u = new URL(bm[2].trim()); } catch (e) { return { ok: false, error: 'آدرس دکمه معتبر نیست.' }; }
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return { ok: false, error: 'آدرس دکمه باید https و کامل باشد.' };
    button_text = bm[1].trim(); button_url = u.toString(); t = t.slice(0, bm.index).trim();
    if (!t) return { ok: false, error: 'قبل از دکمه باید متنی باشد.' };
  } else if (/\[\[|\]\]/.test(t)) return { ok: false, error: 'قالب دکمه درست نیست. آخرین خط باید باشد: [[متن دکمه|https://آدرس]]' };
  if (t.length > BC_CFG.MAX_BODY) return { ok: false, error: 'متن خیلی بلند است (حداکثر ' + fa(BC_CFG.MAX_BODY) + ' حرف).' };
  if ((t.match(/\{/g) || []).length !== (t.match(/\}/g) || []).length) return { ok: false, error: 'آکولادها جفت نیستند.' };
  let n = 0;
  for (const m of t.matchAll(BC_PH)) { n++; if (!BC_PH_OK.test(m[1])) return { ok: false, error: 'متغیر ناشناخته: {' + esc(m[1].slice(0, 20)) + '} — مجازها: {name} {streak} {goal} {days_to_exam}' }; }
  if (n > 20) return { ok: false, error: 'بیش از ۲۰ متغیر در یک پیام نمی‌شود.' };
  const worst = bcRender(t, { name: 'ن'.repeat(40), streak: 9999, goal: 180, exam: '2099-12-31' }, Date.UTC(2026, 0, 1));
  if (worst.length > BC_CFG.MAX_RENDER) return { ok: false, error: 'با جایگذاری متغیرها پیام از حد تلگرام بلندتر می‌شود؛ کوتاه‌ترش کن.' };
  return { ok: true, body: t, button_text, button_url };
}
/* one person's copy. Everything the person controls (their name) is escaped; only <b> is ever produced. */
function bcRender(tpl, vars, nowMs) {
  const v = vars && typeof vars === 'object' ? vars : {};
  const name = typeof v.name === 'string' ? v.name.replace(/[<>&\u0000-\u001f]/g, '').trim().slice(0, 40) : '';
  const num = (x, lo, hi) => (x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x)) ? Math.max(lo, Math.min(hi, Math.floor(Number(x)))) : null);
  const streak = num(v.streak, 0, 9999), goal = num(v.goal, 1, 1440);
  let left = null; if (typeof v.exam === 'string' && validIso(v.exam)) { const d = daysUntil(v.exam, nowMs); if (d !== null && d >= 0) left = d; }
  const dflt = { name: 'دوست عزیز', streak: '۰', goal: '۴۵', days_to_exam: 'چند' };
  const out = esc(String(tpl == null ? '' : tpl)).replace(/\{(name|streak|goal|days_to_exam)(?:\|([^{}|]{0,30}))?\}/g, (m, k, fb) => {
    const val = k === 'name' ? (name ? esc(name) : null) : k === 'streak' ? (streak === null ? null : fa(streak)) : k === 'goal' ? (goal === null ? null : fa(goal)) : (left === null ? null : fa(left));
    return val !== null ? val : fb !== undefined ? fb : dflt[k];
  });
  return out.replace(/\*\*([^*\n]{1,200}?)\*\*/g, '<b>$1</b>');
}
/* what Telegram said → what we do about it */
function bcClassify(r) {
  if (r && r.ok) return { kind: 'sent' };
  const code = r ? r.code : 0, desc = String((r && r.desc) || 'error');
  if (desc === 'not_configured') return { kind: 'fatal', reason: desc };
  if (code === 403 || (code === 400 && /chat not found|user is deactivated|bot was blocked|PEER_ID_INVALID/i.test(desc))) return { kind: 'blocked', reason: desc.slice(0, 60) };
  if (code === 429) return { kind: 'rate', reason: 'rate_limited' };
  if (!code || code >= 500) return { kind: 'retry', reason: desc.slice(0, 60) };
  return { kind: 'failed', reason: (code + ' ' + desc).slice(0, 100) };
}
const BC_STATUS_LABEL = { draft: '📝 پیش‌نویس', sending: '📤 در حال ارسال', paused: '⏸ متوقف', done: '✅ تمام شد', cancelled: '✖️ لغو شد' };
const bcBar = (done, total) => { const n = total ? Math.min(10, Math.floor((done * 10) / total)) : 0; return '▓'.repeat(n) + '░'.repeat(10 - n); };
function bcView(job, left, errors) {
  const total = job.total | 0, done = (job.sent | 0) + (job.blocked | 0) + (job.failed | 0) + (job.skipped | 0);
  const rest = left == null ? Math.max(0, total - done) : left, id = job.id;
  const L = ['📣 <b>پیام همگانی</b> — ' + (BC_STATUS_LABEL[job.status] || esc(job.status)), '', bcBar(done, total) + '  ' + fa(total ? Math.floor((done * 100) / total) : 0) + '٪',
    '✅ رسیده: ' + fa(job.sent | 0) + '  ·  🚫 بلاک‌کرده: ' + fa(job.blocked | 0) + '  ·  ⚠️ ناموفق: ' + fa(job.failed | 0), '⏳ مانده: ' + fa(rest) + ' از ' + fa(total)];
  if (job.started_at && job.finished_at) { const s = Math.max(0, Math.round((Date.parse(job.finished_at) - Date.parse(job.started_at)) / 1000)); L.push('⏱ ' + (s >= 60 ? fa(Math.floor(s / 60)) + ' دقیقه و ' : '') + fa(s % 60) + ' ثانیه'); }
  if ((job.status === 'done' || job.status === 'cancelled') && Array.isArray(errors) && errors.length) { L.push('', 'دلیل‌های اصلیِ نرسیدن:'); for (const e of errors) L.push('• ' + esc(String(e.reason).slice(0, 60)) + ' — ' + fa(e.n)); }
  let rows;
  if (job.status === 'sending') rows = [[kbBtn('⏸ توقف', 'ad:bcp:' + id), kbBtn('❌ لغو', 'ad:bcx:' + id)], [kbBtn('🔄 به‌روزرسانی', 'ad:bcs:' + id)]];
  else if (job.status === 'paused') rows = [[kbBtn('▶️ ادامه', 'ad:bcr:' + id), kbBtn('❌ لغو', 'ad:bcx:' + id)], [kbBtn('🔄 به‌روزرسانی', 'ad:bcs:' + id)]];
  else rows = [[kbBtn('📣 پیام جدید', 'ad:bc'), kbBtn('↩️ پنل', 'ad:home')]];
  return { text: L.join('\n'), markup: kb(rows) };
}

/* ---------------------------------------------------------------- 2. the sender */
function createBroadcaster({ call, sleep, log, now = () => Date.now() }) {
  const lg = log || (() => {});
  async function sendOne(env, job, row) {
    const rows = []; if (job.button_url && job.button_text) rows.push([{ text: job.button_text, url: job.button_url }]);
    rows.push([{ text: '🔕 دیگه پیام همگانی نفرست', callback_data: 'x:mute' }]);
    return call(env, 'sendMessage', { chat_id: row.tg_id, text: bcRender(job.body, row.vars, now()), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } });
  }
  async function showProgress(env, job, view) {
    if (!job || !job.notify_chat || !job.notify_msg) return;
    await call(env, 'editMessageText', { chat_id: job.notify_chat, message_id: job.notify_msg, text: view.text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: view.markup }).catch(() => null);
  }
  /* One tick: send as much as the budget allows, then say whether another tick is needed (the caller chains them). Never throws. */
  async function tick(env, db, jobId, opt = {}) {
    const t0 = now(), budget = opt.budgetMs || BC_CFG.BUDGET_MS, maxCalls = Math.max(12, Number(opt.maxCalls) || BC_CFG.SUBREQ);
    const out = { ok: true, status: null, more: false, delayMs: 0, sent: 0, processed: 0, rateLimited: false, fatal: false, left: null, error: null };
    const pending = []; let calls = 0, job = null, lastRep = null, stop = false;
    const flush = async () => { if (!pending.length) return; const results = pending.splice(0); calls++; lastRep = await db.rpc('admin_bc_report', { job_id: jobId, results }); };
    try {
      while (!stop && now() - t0 < budget) {
        const room = maxCalls - calls - 6;                                   /* keep a few calls for the final report, the progress edit and the chain */
        if (room < 5) break;
        calls++; const c = await db.rpc('admin_bc_claim', { job_id: jobId, n: Math.min(BC_CFG.BATCH, Math.floor(room * 0.8)) });
        out.status = c && c.status;
        if (!c || !c.ok) break;                                              /* paused / cancelled / done / gone: nothing to do, and no chain */
        job = c.job || job;
        if (!c.rows.length) { out.idle = true; break; }
        let retried = false;
        for (const row of c.rows) {
          if (stop) { pending.push({ seq: row.seq, state: 'release' }); continue; }
          calls++; const k = bcClassify(await sendOne(env, job, row)); out.processed++;
          if (k.kind === 'sent') { pending.push({ seq: row.seq, state: 'sent' }); out.sent++; }
          else if (k.kind === 'blocked') pending.push({ seq: row.seq, state: 'blocked', error: k.reason });
          else if (k.kind === 'failed') pending.push({ seq: row.seq, state: 'failed', error: k.reason });
          else if (k.kind === 'fatal') { stop = true; out.fatal = true; pending.push({ seq: row.seq, state: 'release' }); }
          else if (k.kind === 'rate') { stop = true; out.rateLimited = true; out.delayMs = Math.max(out.delayMs, 5000); pending.push({ seq: row.seq, state: 'release' }); }
          else if ((row.attempts || 1) >= BC_CFG.MAX_ATTEMPTS) pending.push({ seq: row.seq, state: 'failed', error: k.reason });
          else { retried = true; pending.push({ seq: row.seq, state: 'release' }); }
          if (pending.length >= BC_CFG.REPORT_EVERY) await flush();
          if (!stop) await sleep(BC_CFG.GAP_MS);
        }
        await flush();
        if (retried) { stop = true; out.delayMs = Math.max(out.delayMs, 2000); }   /* a network/5xx hiccup: let it breathe before the next tick */
      }
      await flush();
      if (out.fatal) { await db.rpc('admin_bc_set', { job_id: jobId, op: 'pause' }).catch(() => null); out.status = 'paused'; }
      let st = null;
      if (lastRep && lastRep.ok) { out.status = lastRep.job.status; out.left = lastRep.left; job = Object.assign({}, job || {}, lastRep.job); }
      else if (out.status === null || out.idle) {
        calls++; st = await db.rpc('admin_bc_status', { job_id: jobId });
        if (st) {
          out.status = st.job.status; out.left = st.left; job = st.job;
          if (st.left === 0 && st.job.status === 'sending') {              /* the last rows were skipped (muted / blocked meanwhile): close the job the normal way */
            calls++; lastRep = await db.rpc('admin_bc_report', { job_id: jobId, results: [] });
            if (lastRep && lastRep.ok) { out.status = lastRep.job.status; out.left = lastRep.left; job = Object.assign({}, job, lastRep.job); }
          }
        }
      }
      out.more = out.status === 'sending' && (out.left == null || out.left > 0) && !out.fatal;
      if (out.idle && out.more) out.delayMs = Math.max(out.delayMs, 4000);       /* everything left is leased by another worker (or a crashed one): look again after the lease */
      if (job && (out.processed > 0 || (lastRep && lastRep.finished_now))) {
        if (lastRep && lastRep.finished_now) { calls++; st = await db.rpc('admin_bc_status', { job_id: jobId }); }
        const view = bcView(job, out.left, st ? st.errors : null);
        if (out.fatal) view.text += '\n\n⚠️ ارسال خودکار متوقف شد (توکن ربات تنظیم نیست). بعد از رفع، «ادامه» را بزن.';
        if (out.rateLimited) view.text += '\n\n🐢 تلگرام کندتر خواست؛ چند ثانیه صبر می‌کنم.';
        await showProgress(env, job, view);
        if (lastRep && lastRep.finished_now && job.notify_chat) await call(env, 'sendMessage', { chat_id: job.notify_chat, text: '✅ <b>پیام همگانی تمام شد</b>\n' + fa(job.sent | 0) + ' نفر پیام را گرفتند' + ((job.blocked | 0) ? '، ' + fa(job.blocked) + ' نفر ربات را بلاک کرده بودند' : '') + ((job.failed | 0) ? '، ' + fa(job.failed) + ' ارسال ناموفق' : '') + '.', parse_mode: 'HTML' }).catch(() => null);
      }
    } catch (e) {
      lg('bc_tick_error', { kind: (e && e.name) || 'Error' });
      out.ok = false; out.error = (e && e.message) || 'error'; out.more = true; out.delayMs = 8000;   /* leases expire by themselves; try again soon */
    }
    out.calls = calls;
    return out;
  }
  return { tick, sendOne };
}

/* ---------------------------------------------------------------- 3. the admin's conversation */
function createBroadcastConsole({ call, send, reply, toast, setState, loadPanelOf, log }) {
  const lg = log || (() => {});
  const back = [kbBtn('↩️ پنل', 'ad:home')];
  const sampleVars = (x) => ({ name: 'سارا', streak: 5, goal: 45, exam: new Date(x.now + 30 * 86400000).toISOString().slice(0, 10) });
  async function myVars(x) {
    try {
      if (x.me && x.me.user_id && loadPanelOf) { const d = await loadPanelOf(x); const s = (d && d.stats) || {}; const v = { name: s.name, streak: s.streak, goal: d && d.goal && d.goal.v, exam: d && d.exam && d.exam.v }; if (v.name || v.streak != null || v.goal || v.exam) return Object.assign(sampleVars(x), Object.fromEntries(Object.entries(v).filter(([, val]) => val != null && val !== ''))); }
    } catch (e) { lg('bc_vars', { kind: (e && e.name) || 'Error' }); }
    return sampleVars(x);
  }
  const plain = (x, html, markup) => call(x.env, 'sendMessage', { chat_id: x.chat, text: html, parse_mode: 'HTML', disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
  const audience = (x, filter) => x.db.rpc('admin_bc_audience', { filter });
  const help = '<b>راهنمای نوشتن</b>\n• متن ساده بنویس؛ <code>**این‌طوری**</code> می‌شود <b>پررنگ</b>\n• متغیرها (برای هر نفر جدا پر می‌شود): <code>{name}</code> <code>{streak}</code> <code>{goal}</code> <code>{days_to_exam}</code>\n  مثلاً <code>{name|دوست عزیز}</code> یعنی اگر اسم نبود این را بگذار\n• دکمهٔ لینک: آخرین خط را این‌طور بنویس\n<code>[[متن دکمه|https://آدرس]]</code>';

  async function home(x) {
    const rows = Object.entries(BC_PRESETS).map(([k, v]) => [kbBtn(v[0], 'ad:bca:' + k)]);
    rows.push([kbBtn('⚙️ فیلتر دلخواه', 'ad:bcf'), kbBtn('🗂 ارسال‌های قبلی', 'ad:bcl')], back);
    return reply(x, '📣 <b>پیام همگانی</b>\nبه چه کسانی پیام بدهم؟\n<i>فقط کسانی که ربات را بلاک یا «پیام همگانی» را بی‌صدا نکرده‌اند.</i>', kb(rows));
  }
  async function askText(x, filter) {
    const a = await audience(x, filter);
    if (!a || !a.count) { await setState(x, null); return reply(x, 'در این بخش الان کسی نیست.\n<i>' + esc(bcDescribe(filter)) + '</i>', kb([[kbBtn('📣 بخش دیگر', 'ad:bc')], back])); }
    await setState(x, { k: 'bc_text', f: filter });
    const sample = (a.sample || []).map((m) => '<code>' + esc(String(m).slice(0, 14)) + '</code>').join(' ');
    return reply(x, '📣 مخاطب: <b>' + esc(bcDescribe(filter)) + '</b>\n👥 <b>' + fa(a.count) + ' نفر</b>' + (sample ? '  (مثلاً ' + sample + ')' : '') + '\n\nحالا <b>متن پیام</b> را بفرست.\n\n' + help, kb([[kbBtn('✖️ انصراف', 'ad:bc')]]));
  }
  async function preview(x, jobId) {
    const s = await x.db.rpc('admin_bc_status', { job_id: jobId });
    if (!s) return plain(x, 'این پیام پیدا نشد.', kb([back]));
    const job = s.job;
    if (job.status !== 'draft') { const v = bcView(job, s.left, s.errors); return plain(x, v.text, v.markup); }
    const a = await audience(x, job.audience), vars = await myVars(x);
    const rows = job.button_url ? [[{ text: job.button_text, url: job.button_url }]] : [];
    await plain(x, '👁 <b>پیش‌نمایش</b> — دقیقاً همین را مخاطب می‌بیند:');
    await call(x.env, 'sendMessage', { chat_id: x.chat, text: bcRender(job.body, vars, x.now), parse_mode: 'HTML', disable_web_page_preview: true, ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}) });
    const n = (a && a.count) | 0;
    return plain(x, '📣 مخاطب: <b>' + esc(bcDescribe(job.audience)) + '</b>\n👥 <b>' + fa(n) + ' نفر</b>' + (n > BC_CFG.BIG ? '\n⚠️ ارسال برای بیش از ' + fa(BC_CFG.BIG) + ' نفر یک تأیید دوم می‌خواهد.' : '') + '\n<i>پیش‌نمایش با اطلاعات خودت یا نمونه پر شده؛ برای هر مخاطب با اطلاعات خودش پر می‌شود.</i>',
      kb([n ? [kbBtn('✅ ارسال برای ' + fa(n) + ' نفر', 'ad:bcg:' + jobId)] : [], [kbBtn('🧪 تست برای خودم', 'ad:bct:' + jobId), kbBtn('✏️ ویرایش متن', 'ad:bce:' + jobId)], [kbBtn('✖️ لغو', 'ad:bcx:' + jobId)]]));
  }
  async function onText(x, st, text) {
    if (st.k === 'bc_filter') {
      const r = bcParseFilterText(text);
      if (!r.ok) return send(x, x.chat, '⚠️ ' + r.error + '\nمثال: <code>status=approved joined=7 exam=30</code>');
      return askText(x, r.filter);
    }
    const f = bcCleanFilter(st.f);
    if (!f) { await setState(x, null); return send(x, x.chat, 'این گفتگو منقضی شد. از «پیام همگانی» دوباره شروع کن.', kb([[kbBtn('📣 پیام همگانی', 'ad:bc')]])); }
    const m = bcParseMessage(text);
    if (!m.ok) return send(x, x.chat, '⚠️ ' + m.error + '\nمتن اصلاح‌شده را دوباره بفرست.');
    const r = await x.db.rpc('admin_bc_create', { by: 'tg:' + x.tg, filter: f, body: m.body, button_text: m.button_text, button_url: m.button_url });
    await setState(x, null);
    return preview(x, r.job_id);
  }
  async function start(x, jobId) {
    const first = await plain(x, '⏳ در حال آماده‌سازی ارسال…');
    const msgId = first.ok && first.result ? first.result.message_id : null;
    const r = await x.db.rpc('admin_bc_start', { job_id: jobId, notify_chat: x.chat, notify_msg: msgId });
    if (!r.ok) {
      const why = { not_draft: 'این پیام قبلاً شروع شده یا لغو شده است.', empty: 'الان هیچ مخاطبی نمانده (همه بی‌صدا یا بلاک‌اند).', not_found: 'این پیام پیدا نشد.' }[r.error] || 'شروع نشد.';
      if (msgId) await call(x.env, 'editMessageText', { chat_id: x.chat, message_id: msgId, text: '⚠️ ' + why, parse_mode: 'HTML', reply_markup: kb([back]) });
      return toast(x, 'شروع نشد');
    }
    const s = await x.db.rpc('admin_bc_status', { job_id: jobId }), v = bcView(s.job, s.left, s.errors);
    if (msgId) await call(x.env, 'editMessageText', { chat_id: x.chat, message_id: msgId, text: v.text, parse_mode: 'HTML', reply_markup: v.markup });
    if (x.kick) x.kick(jobId);
    return toast(x, 'ارسال شروع شد');
  }
  async function setOp(x, jobId, op) {
    const r = await x.db.rpc('admin_bc_set', { job_id: jobId, op });
    if (!r.ok) return toast(x, r.error === 'wrong_state' ? 'در این وضعیت ممکن نیست' : 'پیدا نشد');
    await toast(x, { pause: 'متوقف شد', resume: 'ادامه پیدا کرد', cancel: 'لغو شد' }[op]);
    if (op === 'resume' && x.kick) x.kick(jobId);
    const s = await x.db.rpc('admin_bc_status', { job_id: jobId });
    if (op === 'cancel' && s && s.job.total === 0) return reply(x, '✖️ پیش‌نویس لغو شد.', kb([[kbBtn('📣 پیام جدید', 'ad:bc')], back]));
    const v = bcView(s.job, s.left, s.errors); return reply(x, v.text, v.markup);
  }
  async function list(x) {
    const rows = await x.db.rpc('admin_bc_list', { limit: 5 });
    if (!rows.length) return reply(x, 'هنوز پیام همگانی نفرستاده‌ای.', kb([[kbBtn('📣 پیام جدید', 'ad:bc')], back]));
    const L = ['🗂 <b>ارسال‌های اخیر</b>', ''];
    rows.forEach((r, i) => L.push(fa(i + 1) + ') ' + (BC_STATUS_LABEL[r.status] || '') + ' · ' + fa(r.sent | 0) + '/' + fa(r.total | 0) + ' · ' + esc(String(r.head).replace(/\s+/g, ' '))));
    return reply(x, L.join('\n'), kb(rows.map((r, i) => [kbBtn(fa(i + 1) + ') باز کردن', 'ad:bco:' + r.id)]).concat([[kbBtn('📣 پیام جدید', 'ad:bc')], back])));
  }
  async function onCallback(x, p) {
    const op = p[1], id = p[2];
    const needId = /^bc[gytexprso]$/.test(op);
    if (needId && !BC_UUID.test(id || '')) return toast(x);
    if (op === 'bc') { await toast(x); await setState(x, null); return home(x); }
    if (op === 'bca') { await toast(x); const pr = BC_PRESETS[id]; return pr ? askText(x, bcCleanFilter(pr[1])) : undefined; }
    if (op === 'bcf') { await toast(x); await setState(x, { k: 'bc_filter' }); return reply(x, '⚙️ <b>فیلتر دلخواه</b>\nبا کلیدهای زیر بنویس (هر کدام اختیاری):\n<code>status=</code> approved,pending,rejected,suspended\n<code>joined=</code> عضو شده در N روز اخیر\n<code>active=</code> فعال در N روز اخیر · <code>idle=</code> بی‌فعالیت N روز یا بیشتر\n<code>exam=</code> آزمون تا N روز دیگر\n\nمثال: <code>status=approved joined=30 exam=60</code>', kb([[kbBtn('✖️ انصراف', 'ad:bc')]])); }
    if (op === 'bcl') { await toast(x); return list(x); }
    if (op === 'bco') {
      await toast(x); const s = await x.db.rpc('admin_bc_status', { job_id: id });
      if (!s) return;
      if (s.job.status === 'draft') return preview(x, id);
      const v = bcView(s.job, s.left, s.errors), r = await plain(x, v.text, v.markup);
      if (r.ok && r.result && (s.job.status === 'sending' || s.job.status === 'paused')) await x.db.rpc('admin_bc_notify', { job_id: id, chat: x.chat, msg: r.result.message_id });
      return;
    }
    if (op === 'bcs') { await toast(x, 'به‌روز شد'); const s = await x.db.rpc('admin_bc_status', { job_id: id }); if (!s) return; const v = bcView(s.job, s.left, s.errors); return reply(x, v.text, v.markup); }
    if (op === 'bct') {
      const s = await x.db.rpc('admin_bc_status', { job_id: id }); if (!s) return toast(x);
      await toast(x, 'تست فرستاده شد'); const j = s.job, vars = await myVars(x);
      return call(x.env, 'sendMessage', { chat_id: x.chat, text: '🧪 <b>تست</b> (فقط برای تو)\n\n' + bcRender(j.body, vars, x.now), parse_mode: 'HTML', disable_web_page_preview: true, ...(j.button_url ? { reply_markup: { inline_keyboard: [[{ text: j.button_text, url: j.button_url }]] } } : {}) });
    }
    if (op === 'bce') {
      const s = await x.db.rpc('admin_bc_status', { job_id: id }); if (!s || s.job.status !== 'draft') return toast(x, 'دیگر قابل ویرایش نیست');
      await toast(x); await x.db.rpc('admin_bc_set', { job_id: id, op: 'cancel' }); const f = bcCleanFilter(s.job.audience);
      if (!f) return home(x);
      await setState(x, { k: 'bc_text', f }); return reply(x, '✏️ متن جدید را بفرست.\n\n' + help, kb([[kbBtn('✖️ انصراف', 'ad:bc')]]));
    }
    if (op === 'bcg') {
      const s = await x.db.rpc('admin_bc_status', { job_id: id }); if (!s) return toast(x);
      if (s.job.status !== 'draft') return toast(x, 'قبلاً شروع شده');
      const a = await audience(x, s.job.audience), n = (a && a.count) | 0;
      if (!n) { await toast(x); return reply(x, 'الان مخاطبی نمانده.', kb([back])); }
      if (n > BC_CFG.BIG) { await toast(x); return reply(x, '⚠️ <b>تأیید نهایی</b>\nاین پیام برای <b>' + fa(n) + ' نفر</b> فرستاده می‌شود (' + esc(bcDescribe(s.job.audience)) + ').\nبعد از شروع پس‌گرفتنِ پیام‌های رسیده ممکن نیست؛ فقط می‌توانی ارسال باقی‌مانده را متوقف یا لغو کنی.', kb([[kbBtn('✅ بله، برای ' + fa(n) + ' نفر بفرست', 'ad:bcy:' + id)], [kbBtn('✖️ نه', 'ad:bcx:' + id)]])); }
      return start(x, id);
    }
    if (op === 'bcy') return start(x, id);
    if (op === 'bcp') return setOp(x, id, 'pause');
    if (op === 'bcr') return setOp(x, id, 'resume');
    if (op === 'bcx') return setOp(x, id, 'cancel');
    return toast(x);
  }
  return { home, onCallback, onText, preview };
}
