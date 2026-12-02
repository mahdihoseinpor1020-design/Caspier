// Admin broadcasts, tested end to end WITHOUT PostgreSQL: the real sender and console code run against an in-memory store that follows the SQL
// rules in db/003_broadcast.sql (frozen audience, 90-second leases, report-back chunks) and a scriptable fake Telegram.
// (The SQL itself is exercised by tests/db-broadcast.test.mjs, which needs PostgreSQL 16.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { bcParseMessage, bcParseFilterText, bcCleanFilter, bcDescribe, bcRender, bcClassify, bcView, createBroadcaster, createBroadcastConsole, BC_CFG } from '../worker/worker.mjs';

const T0 = Date.UTC(2026, 10, 18, 9, 0, 0);
const iso = (daysAhead) => new Date(T0 + daysAhead * 86400000).toISOString().slice(0, 10);

/* ------------------------------------------------------------------ in-memory store (same rules as the SQL) */
function memStore(people) {
  const S = { clock: T0, jobs: new Map(), targets: new Map(), muted: new Set(), blocked: new Set(), people: people.map((p, i) => ({ id: 'u' + i, tg: 1000 + i, mask: '0912***' + String(1000 + i).slice(-4), seq: i, ...p })), reportFails: 0, calls: [] };
  const rows = (f) => {
    const st = (f && f.status && f.status.length) ? f.status : ['approved'];
    return S.people.filter((u) => !S.blocked.has(u.tg) && !S.muted.has(u.tg) && st.includes(u.status)
      && (!f.joined_days || u.joinedDays <= f.joined_days) && (!f.idle_days || u.seenDays >= f.idle_days) && (!f.active_days || u.seenDays <= f.active_days)
      && (!f.exam_days || (u.exam && u.exam >= iso(0) && u.exam <= iso(f.exam_days)))).slice(0, 5000)
      .map((u) => ({ r_user: u.id, r_tg: u.tg, r_vars: { name: u.name || null, streak: u.streak ?? null, goal: u.goal ?? null, exam: u.exam || null } }));
  };
  const count = (jobId, st) => S.targets.get(jobId).filter((t) => t.state === st).length;
  const sync = (j) => { j.sent = count(j.id, 'sent'); j.blocked = count(j.id, 'blocked'); j.failed = count(j.id, 'failed'); j.skipped = count(j.id, 'skipped'); j.updated_at = S.clock; };
  const strip = (j) => { const c = { ...j }; delete c.audience; delete c.body; return c; };
  S.db = { async rpc(name, p) {
    S.calls.push(name);
    switch (name) {
      case 'admin_bc_audience': { const r = rows(p.filter); return { count: r.length, sample: r.slice(0, 3).map((x) => S.people.find((u) => u.id === x.r_user).mask) }; }
      case 'admin_bc_create': { const id = 'aaaaaaaa-0000-4000-8000-' + String(S.jobs.size + 1).padStart(12, '0'); S.jobs.set(id, { id, status: 'draft', audience: p.filter, body: p.body, button_text: p.button_text || null, button_url: p.button_url || null, total: 0, sent: 0, blocked: 0, failed: 0, skipped: 0, notify_chat: null, notify_msg: null, started_at: null, finished_at: null, updated_at: S.clock, created_by: p.by }); return { ok: true, job_id: id }; }
      case 'admin_bc_start': { const j = S.jobs.get(p.job_id); if (!j) return { ok: false, error: 'not_found' }; if (j.status !== 'draft') return { ok: false, error: 'not_draft' };
        const r = rows(j.audience); if (!r.length) return { ok: false, error: 'empty' };
        S.targets.set(j.id, r.map((x, i) => ({ seq: i + 1, tg_id: x.r_tg, user_id: x.r_user, vars: x.r_vars, state: 'queued', attempts: 0, claimed_until: null, error: null })));
        Object.assign(j, { status: 'sending', total: r.length, started_at: new Date(S.clock).toISOString(), notify_chat: p.notify_chat ?? null, notify_msg: p.notify_msg ?? null, updated_at: S.clock }); return { ok: true, total: r.length }; }
      case 'admin_bc_claim': { const j = S.jobs.get(p.job_id); if (!j) return { ok: false, status: 'gone', rows: [] }; if (j.status !== 'sending') return { ok: false, status: j.status, rows: [] };
        for (const t of S.targets.get(j.id)) if (t.state === 'queued' && (S.muted.has(t.tg_id) || S.blocked.has(t.tg_id))) { t.state = 'skipped'; t.error = 'muted_or_blocked'; t.claimed_until = null; }
        const n = Math.min(50, Math.max(1, p.n || 20)), out = [];
        for (const t of S.targets.get(j.id)) { if (out.length >= n) break; if (t.state === 'queued' && (!t.claimed_until || t.claimed_until < S.clock)) { t.claimed_until = S.clock + 90000; t.attempts++; out.push({ seq: t.seq, tg_id: t.tg_id, user_id: t.user_id, vars: t.vars, attempts: t.attempts }); } }
        return { ok: true, status: j.status, rows: out, job: { id: j.id, body: j.body, button_text: j.button_text, button_url: j.button_url, notify_chat: j.notify_chat, notify_msg: j.notify_msg } }; }
      case 'admin_bc_report': { if (S.reportFails > 0) { S.reportFails--; throw new Error('db down'); }
        const j = S.jobs.get(p.job_id), ts = S.targets.get(p.job_id);
        for (const r of p.results) { const t = ts.find((x) => x.seq === r.seq); if (!t || t.state !== 'queued') continue;
          if (['sent', 'blocked', 'failed', 'skipped'].includes(r.state)) { t.state = r.state; t.error = r.error || null; t.claimed_until = null; if (r.state === 'blocked') S.blocked.add(t.tg_id); } else if (r.state === 'release') t.claimed_until = null; }
        sync(j); const left = count(j.id, 'queued'); let fin = false;
        if (left === 0 && ['sending', 'paused'].includes(j.status)) { j.status = 'done'; j.finished_at = new Date(S.clock).toISOString(); fin = true; }
        return { ok: true, left, finished_now: fin, job: strip(j) }; }
      case 'admin_bc_status': { const j = S.jobs.get(p.job_id); if (!j) return null; const ts = S.targets.get(j.id) || [], errs = {};
        for (const t of ts) if (['failed', 'blocked'].includes(t.state)) errs[t.error || '?'] = (errs[t.error || '?'] || 0) + 1;
        return { job: { ...j }, left: ts.filter((t) => t.state === 'queued').length, errors: Object.entries(errs).map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, 3) }; }
      case 'admin_bc_set': { const j = S.jobs.get(p.job_id); if (!j) return { ok: false, error: 'not_found' };
        const next = p.op === 'pause' && j.status === 'sending' ? 'paused' : p.op === 'resume' && j.status === 'paused' ? 'sending' : p.op === 'cancel' && ['draft', 'sending', 'paused'].includes(j.status) ? 'cancelled' : null;
        if (!next) return { ok: false, error: 'wrong_state', status: j.status }; j.status = next; j.updated_at = S.clock; if (next === 'cancelled') j.finished_at = new Date(S.clock).toISOString(); return { ok: true, status: next }; }
      case 'admin_bc_notify': { const j = S.jobs.get(p.job_id); j.notify_chat = p.chat; j.notify_msg = p.msg; return { ok: true }; }
      case 'admin_bc_list': return [...S.jobs.values()].filter((j) => j.status !== 'draft').slice(-5).map((j) => ({ id: j.id, status: j.status, total: j.total, sent: j.sent, blocked: j.blocked, failed: j.failed, head: j.body.slice(0, 40) }));
      case 'admin_bc_stale': return [...S.jobs.values()].filter((j) => j.status === 'sending' && j.updated_at < S.clock - 30000).map((j) => j.id);
      case 'tg_announce_set': if (p.ok) S.muted.delete(p.tg_id); else S.muted.add(p.tg_id); return { ok: true };
      default: throw new Error('unexpected rpc ' + name);
    }
  } };
  S.left = (id) => count(id, 'queued');
  return S;
}
const crowd = (n, extra = () => ({})) => Array.from({ length: n }, (_, i) => ({ status: 'approved', name: 'کاربر' + i, streak: i % 7, goal: 45, exam: iso(20 + (i % 3) * 20), joinedDays: i % 40, seenDays: i % 30, ...extra(i) }));

/* ------------------------------------------------------------------ scriptable fake Telegram */
function fakeTelegram() {
  const F = { sent: [], edits: [], other: [], script: {}, always: null, hooks: [] };
  F.call = async (env, method, payload) => {
    for (const h of F.hooks) await h(method, payload);
    if (method === 'sendMessage') {
      const q = F.script[payload.chat_id];
      if (q && q.length) { const r = q.shift(); if (r !== 'ok') return r; }
      if (F.always && payload.chat_id >= 1000 && payload.chat_id < 5000) return F.always;
      if (payload.chat_id < 1000) { F.other.push(['sendMessage', payload]); return { ok: true, result: { message_id: 900 + F.other.length } }; }   // admin's own chat (previews, tests, the finished note)
      F.sent.push(payload); return { ok: true, result: { message_id: 500 + F.sent.length } };
    }
    if (method === 'editMessageText') { F.edits.push(payload); return { ok: true, result: {} }; }
    F.other.push([method, payload]); return { ok: true, result: {} };
  };
  F.to = (id) => F.sent.filter((s) => s.chat_id === id);
  F.admin = () => F.other.filter(([m, p]) => m === 'sendMessage' && p.chat_id === 900).map(([, p]) => p);
  return F;
}
const NOSLEEP = async () => {};
const BLOCK = { ok: false, code: 403, desc: 'Forbidden: bot was blocked by the user' };
async function runAll(S, tg, jobId, { maxCalls = 40, advance = 0, cap = 400 } = {}) {
  const bc = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock });
  const ticks = [];
  for (let i = 0; i < cap; i++) { const r = await bc.tick({}, S.db, jobId, { maxCalls }); ticks.push(r); S.clock += advance + (r.delayMs || 0); if (!r.more) break; }
  return ticks;
}
async function startJob(S, filter, body = 'سلام {name}!') {
  const r = await S.db.rpc('admin_bc_create', { by: 'tg:1', filter, body });
  const s = await S.db.rpc('admin_bc_start', { job_id: r.job_id, notify_chat: 900, notify_msg: 77 });
  assert.ok(s.ok, JSON.stringify(s)); return r.job_id;
}

/* ================================================================== parsers & renderer */
test('C1 audience: presets and typed filters are validated, bounded and described in Persian', () => {
  assert.deepEqual(bcParseFilterText('status=approved joined=7 exam=30').filter, { status: ['approved'], joined_days: 7, exam_days: 30 });
  assert.deepEqual(bcParseFilterText('ST=a,p IDLE=۱۴').filter, { status: ['approved', 'pending'], idle_days: 14 });
  assert.deepEqual(bcParseFilterText('joined=3').filter, { status: ['approved'], joined_days: 3 }, 'status defaults to approved');
  for (const bad of ['', 'status=hacker', 'joined=0', 'joined=99999', 'exam=1096', 'joined=7 joined=8', 'idle=3 active=2', 'foo=1', 'status=approved;drop table users', 'joined=1.5', 'x'.repeat(300), 'joined=-1']) assert.equal(bcParseFilterText(bad).ok, false, bad);
  assert.equal(bcCleanFilter({ status: ['approved', 'zzz'] }), null); assert.equal(bcCleanFilter(null), null); assert.equal(bcCleanFilter([]), null); assert.equal(bcCleanFilter({ status: [] }), null);
  assert.deepEqual(bcCleanFilter({ status: ['approved', 'approved'], joined_days: '7' }), { status: ['approved'], joined_days: 7 });
  assert.match(bcDescribe({ status: ['approved'], joined_days: 7, exam_days: 30 }), /تأییدشده‌ها · عضو شده در ۷ روز اخیر · آزمون تا ۳۰ روز دیگر/);
});
test('C2 message: placeholders, bold, link button — and every kind of bad input is refused with a clear reason', () => {
  const ok = bcParseMessage('سلام {name|دوست}!\n**مهم:** {days_to_exam} روز مانده\n[[ورود به کاسپیر|https://caspier.example/app]]');
  assert.ok(ok.ok); assert.equal(ok.button_text, 'ورود به کاسپیر'); assert.equal(ok.button_url, 'https://caspier.example/app'); assert.ok(!ok.body.includes('[['));
  for (const [bad, re] of [['', /خالی/], ['   ', /خالی/], ['سلام {nam}', /ناشناخته/], ['سلام {name', /جفت/], ['x'.repeat(3001), /بلند/], ['a\n[[دکمه|http://x.com]]', /https/], ['a\n[[دکمه|javascript:alert(1)]]', /معتبر|https/],
    ['a\n[[دکمه|https://user:pw@x.com/]]', /https/], ['a\n[[دکمه|https://localhost/]]', /https/], ['[[دکمه|https://x.com]]', /متنی/], ['متن [[ناقص', /قالب/], ['{name}'.repeat(21), /۲۰/], ['{name}'.repeat(400), /بلند|متغیر/]]) {
    const r = bcParseMessage(bad); assert.equal(r.ok, false, bad.slice(0, 30)); assert.match(r.error, re, bad.slice(0, 30));
  }
  assert.ok(!/[\u202e\u0007]/.test(bcParseMessage('a\u202eb\u0007c').body), 'control and bidi-override characters are stripped');
});
test('C3 render: each person gets their own copy; everything a person controls is escaped; fallbacks are natural', () => {
  const vars = { name: 'سارا', streak: 5, goal: 45, exam: iso(30) };
  assert.equal(bcRender('سلام {name}! {streak} روز پشت‌سرهم، هدف {goal} دقیقه، {days_to_exam} روز تا آزمون', vars, T0), 'سلام سارا! ۵ روز پشت‌سرهم، هدف ۴۵ دقیقه، ۳۰ روز تا آزمون');
  assert.equal(bcRender('سلام {name}', {}, T0), 'سلام دوست عزیز'); assert.equal(bcRender('سلام {name|رفیق}', { name: '' }, T0), 'سلام رفیق'); assert.equal(bcRender('{days_to_exam} روز', { exam: iso(-3) }, T0), 'چند روز');
  assert.equal(bcRender('{days_to_exam} روز', { exam: 'not-a-date' }, T0), 'چند روز');
  assert.equal(bcRender('**پررنگ** و **دوم**', {}, T0), '<b>پررنگ</b> و <b>دوم</b>'); assert.equal(bcRender('**باز', {}, T0), '**باز', 'an unpaired marker stays text');
  const evil = bcRender('سلام {name} <b>x</b> & **{name}**', { name: '<img src=x onerror=alert(1)>&"' }, T0);
  assert.ok(!/<img|onerror=alert\(1\)>/.test(evil) || evil.includes('&lt;img'), evil); assert.ok(!evil.includes('<img'), evil); assert.ok(evil.includes('<b>') && !evil.includes('<b>x</b>'), 'the admin\'s own markup is text too');
  assert.equal(bcRender('{streak}', { streak: 'NaN' }, T0), '۰'); assert.equal(bcRender('{streak}', { streak: 1e12 }, T0), '۹۹۹۹'); assert.equal(bcRender('{goal}', { goal: -5 }, T0), '۱');
});
test('C4 what Telegram said → what we do', () => {
  const k = (r) => bcClassify(r).kind;
  assert.equal(k({ ok: true }), 'sent'); assert.equal(k(BLOCK), 'blocked'); assert.equal(k({ ok: false, code: 403, desc: 'Forbidden: user is deactivated' }), 'blocked');
  assert.equal(k({ ok: false, code: 400, desc: 'Bad Request: chat not found' }), 'blocked'); assert.equal(k({ ok: false, code: 429, desc: 'rate_limited' }), 'rate');
  assert.equal(k({ ok: false, code: 502, desc: 'Bad Gateway' }), 'retry'); assert.equal(k({ ok: false, code: 0, desc: 'timeout' }), 'retry'); assert.equal(k({ ok: false, code: 0, desc: 'network' }), 'retry');
  assert.equal(k({ ok: false, code: 400, desc: 'Bad Request: message is too long' }), 'failed'); assert.equal(k({ ok: false, code: 0, desc: 'not_configured' }), 'fatal'); assert.equal(k(null), 'retry');
});

/* ================================================================== the sender */
test('C5 57 people, small call budget (several ticks): everyone gets exactly ONE message, in order, with their own details; counters and the final report are right', async () => {
  const S = memStore(crowd(57)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] }, 'سلام {name}! {streak} روز');
  const ticks = await runAll(S, tg, id, { maxCalls: 24 });
  assert.ok(ticks.length >= 3, 'needed several ticks: ' + ticks.length); for (const t of ticks) assert.ok(t.calls <= 24, 'a tick used ' + t.calls + ' calls');
  const ids = tg.sent.map((m) => m.chat_id); assert.equal(ids.length, 57); assert.equal(new Set(ids).size, 57, 'nobody twice');
  assert.deepEqual([...ids].sort(), S.people.map((p) => p.tg).sort());
  assert.match(tg.to(1003)[0].text, /^سلام کاربر3! ۳ روز$/); assert.equal(tg.to(1003)[0].parse_mode, 'HTML');
  const st = await S.db.rpc('admin_bc_status', { job_id: id }); assert.equal(st.job.status, 'done'); assert.equal(st.job.sent, 57); assert.equal(st.left, 0);
  assert.ok(tg.edits.length >= 3 && tg.edits.every((e) => e.chat_id === 900 && e.message_id === 77), 'live progress is edited in place');
  assert.match(tg.edits.at(-1).text, /تمام شد/); const done = tg.other.filter(([m, p]) => m === 'sendMessage' && /پیام همگانی تمام شد/.test(p.text)); assert.equal(done.length, 1, 'the "finished" note is sent exactly once');
  assert.ok(tg.sent.every((m) => m.reply_markup.inline_keyboard.at(-1)[0].callback_data === 'x:mute'), 'every message has the one-tap mute button');
});
test('C6 people who blocked the bot are counted, never retried, and flagged; muted people were never in the audience', async () => {
  const S = memStore(crowd(30)), tg = fakeTelegram(); S.muted.add(1005); S.muted.add(1006);
  tg.script[1010] = [BLOCK]; tg.script[1011] = [{ ok: false, code: 403, desc: 'Forbidden: user is deactivated' }];
  const id = await startJob(S, { status: ['approved'] }); await runAll(S, tg, id);
  assert.equal(S.jobs.get(id).total, 28); assert.equal(tg.to(1005).length + tg.to(1006).length, 0);
  const st = await S.db.rpc('admin_bc_status', { job_id: id }); assert.equal(st.job.sent, 26); assert.equal(st.job.blocked, 2); assert.ok(S.blocked.has(1010) && S.blocked.has(1011));
  assert.equal(tg.to(1010).length, 0, 'a blocked person is not retried'); assert.match(tg.other.find(([m, p]) => m === 'sendMessage' && /تمام شد/.test(p.text))[1].text, /۲ نفر ربات را بلاک/);
});
test('C7 Telegram says "slow down" (429): the tick stops at once, asks for a pause, loses nobody and duplicates nobody', async () => {
  const S = memStore(crowd(40)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] });
  tg.script[1012] = [{ ok: false, code: 429, desc: 'rate_limited' }];
  const bc = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock });
  const t1 = await bc.tick({}, S.db, id, { maxCalls: 60 }); assert.equal(t1.rateLimited, true); assert.equal(t1.more, true); assert.ok(t1.delayMs >= 5000); assert.equal(tg.sent.length, 12, 'stopped right at the 429');
  assert.equal(S.left(id), 28, 'the unprocessed rows were handed back, not lost'); assert.match(tg.edits.at(-1).text, /کندتر/);
  await runAll(S, tg, id, { maxCalls: 60 }); const ids = tg.sent.map((m) => m.chat_id);
  assert.equal(ids.length, 40); assert.equal(new Set(ids).size, 40);
});
test('C8 a flaky network: a person is retried (up to the limit), the rest are not held up, and a person who never works is reported as failed', async () => {
  const S = memStore(crowd(25)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] });
  tg.script[1004] = [{ ok: false, code: 502, desc: 'Bad Gateway' }, { ok: false, code: 0, desc: 'timeout' }];          /* works on the 3rd try */
  tg.script[1007] = Array.from({ length: 12 }, () => ({ ok: false, code: 502, desc: 'Bad Gateway' }));                 /* never works */
  tg.script[1008] = [{ ok: false, code: 400, desc: 'Bad Request: message is too long' }];                              /* permanent: no retry */
  const ticks = await runAll(S, tg, id); const st = await S.db.rpc('admin_bc_status', { job_id: id });
  assert.equal(tg.to(1004).length, 1); assert.equal(tg.to(1007).length, 0); assert.equal(tg.to(1008).length, 0);
  assert.equal(st.job.status, 'done'); assert.equal(st.job.sent, 23); assert.equal(st.job.failed, 2); assert.equal(S.targets.get(id).find((t) => t.tg_id === 1007).attempts, BC_CFG.MAX_ATTEMPTS);
  assert.ok(st.errors.some((e) => /502|Bad Gateway/.test(e.reason)) && st.errors.some((e) => /too long/.test(e.reason))); assert.ok(ticks.some((t) => t.delayMs >= 2000), 'a hiccup asks for a short breather');
});
test('C9 pause / resume / cancel are respected immediately, and the numbers always add up', async () => {
  const S = memStore(crowd(60)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] });
  const bc = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock });
  await bc.tick({}, S.db, id, { maxCalls: 30 }); const afterFirst = tg.sent.length; assert.ok(afterFirst > 0 && afterFirst < 60);
  await S.db.rpc('admin_bc_set', { job_id: id, op: 'pause' });
  const p = await bc.tick({}, S.db, id, { maxCalls: 30 }); assert.equal(p.status, 'paused'); assert.equal(p.more, false); assert.equal(tg.sent.length, afterFirst, 'paused sends nothing');
  assert.equal((await S.db.rpc('admin_bc_set', { job_id: id, op: 'pause' })).ok, false, 'pausing a paused job is refused');
  await S.db.rpc('admin_bc_set', { job_id: id, op: 'resume' }); await bc.tick({}, S.db, id, { maxCalls: 30 }); const mid = tg.sent.length; assert.ok(mid > afterFirst);
  await S.db.rpc('admin_bc_set', { job_id: id, op: 'cancel' }); const c = await bc.tick({}, S.db, id, { maxCalls: 30 }); assert.equal(c.status, 'cancelled'); assert.equal(c.more, false); assert.equal(tg.sent.length, mid, 'cancelled sends nothing more');
  const st = await S.db.rpc('admin_bc_status', { job_id: id }); assert.equal(st.job.sent + st.left + st.job.blocked + st.job.failed, 60);
  assert.equal(new Set(tg.sent.map((m) => m.chat_id)).size, tg.sent.length, 'still nobody twice'); assert.equal((await S.db.rpc('admin_bc_set', { job_id: id, op: 'resume' })).ok, false, 'a cancelled job cannot be revived');
});
test('C10 two workers at the same moment never send the same row (leases)', async () => {
  const S = memStore(crowd(80)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] });
  const bc1 = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock }), bc2 = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock });
  for (let i = 0; i < 12; i++) { const [a, b] = await Promise.all([bc1.tick({}, S.db, id, { maxCalls: 30 }), bc2.tick({}, S.db, id, { maxCalls: 30 })]); if (!a.more && !b.more) break; S.clock += 1000; }
  const ids = tg.sent.map((m) => m.chat_id); assert.equal(ids.length, 80); assert.equal(new Set(ids).size, 80);
  assert.equal((await S.db.rpc('admin_bc_status', { job_id: id })).job.status, 'done'); assert.equal(tg.other.filter(([m, p]) => m === 'sendMessage' && /تمام شد/.test(p.text)).length, 1, 'only ONE worker announces the finish');
});
test('C11 the database dies while sending: the tick never throws, asks to be retried, and at most one unreported chunk is ever repeated', async () => {
  const S = memStore(crowd(30)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] }); S.reportFails = 1;
  const bc = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock, log: () => {} });
  const t = await bc.tick({}, S.db, id, { maxCalls: 60 }); assert.equal(t.ok, false); assert.equal(t.more, true); assert.ok(t.delayMs > 0);
  S.clock += 91000;                                                                                 /* the leases of the unreported rows expire */
  await runAll(S, tg, id, { maxCalls: 60 }); const ids = tg.sent.map((m) => m.chat_id); const dup = ids.length - new Set(ids).size;
  assert.equal(new Set(ids).size, 30, 'everybody got it'); assert.ok(dup <= BC_CFG.REPORT_EVERY, 'duplicates ' + dup + ' must be at most one report chunk');
});
test('C12 bot token missing: the job pauses itself (nothing is marked failed) and no chain is started', async () => {
  const S = memStore(crowd(10)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] }); tg.always = { ok: false, code: 0, desc: 'not_configured' };
  const bc = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock }); const t = await bc.tick({}, S.db, id, {});
  assert.equal(t.fatal, true); assert.equal(t.more, false); const st = await S.db.rpc('admin_bc_status', { job_id: id }); assert.equal(st.job.status, 'paused'); assert.equal(st.job.failed, 0); assert.equal(st.left, 10);
  assert.match(tg.edits.at(-1).text, /ارسال خودکار متوقف شد/);
});
test('C13 a tick never exceeds its budget of outgoing calls, however big the audience', async () => {
  const S = memStore(crowd(300)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] });
  for (const maxCalls of [12, 24, 40]) { const bc = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock }); const before = S.calls.length + tg.sent.length + tg.edits.length + tg.other.length; const t = await bc.tick({}, S.db, id, { maxCalls });
    assert.ok(t.calls <= maxCalls, maxCalls + ' → ' + t.calls); assert.ok(S.calls.length + tg.sent.length + tg.edits.length + tg.other.length - before <= maxCalls + 2, 'real outgoing calls stay within the budget (+ progress edit)'); }
});

test('C20 pressing "mute" in the middle of a broadcast stops it for that person; if only muted people were left, the job still finishes (once)', async () => {
  const S = memStore(crowd(10)), tg = fakeTelegram(), id = await startJob(S, { status: ['approved'] });
  const bc = createBroadcaster({ call: tg.call, sleep: NOSLEEP, now: () => S.clock });
  await bc.tick({}, S.db, id, { maxCalls: 12 }); const got = new Set(tg.sent.map((m) => m.chat_id)); assert.ok(got.size > 0 && got.size < 10);
  for (const p of S.people) if (!got.has(p.tg)) await S.db.rpc('tg_announce_set', { tg_id: p.tg, ok: false });
  const ticks = await runAll(S, tg, id, { maxCalls: 12 }); const st = await S.db.rpc('admin_bc_status', { job_id: id });
  assert.equal(tg.sent.length, got.size, 'nobody who muted got anything more'); assert.equal(st.job.status, 'done'); assert.equal(st.job.skipped, 10 - got.size); assert.equal(st.job.sent, got.size);
  assert.equal(tg.other.filter(([m, p]) => m === 'sendMessage' && /تمام شد/.test(p.text)).length, 1); assert.equal(ticks.at(-1).more, false);
  await S.db.rpc('tg_announce_set', { tg_id: 1000, ok: true }); assert.ok(!S.muted.has(1000), 'and the person can switch it back on');
});

/* ================================================================== the admin's conversation */
function consoleHarness(S, tg) {
  const out = { sent: [], replies: [], toasts: [], kicks: [] };
  const send = async (x, chat, text, markup) => { out.sent.push({ chat, text, markup }); return { ok: true }; };
  const reply = async (x, text, markup) => { out.replies.push({ text, markup }); return { ok: true }; };
  const toast = async (x, t) => { out.toasts.push(t || ''); };
  const setState = async (x, st) => { x.me.state = st ? { ...st, t: x.now } : {}; };
  const con = createBroadcastConsole({ call: tg.call, send, reply, toast, setState, loadPanelOf: async () => ({ stats: { name: 'ادمین', streak: 9 }, goal: { v: 60 }, exam: { v: iso(10) } }) });
  const x = () => ({ env: {}, db: S.db, chat: 900, tg: 900, now: S.clock, me: { user_id: 'admin-user', state: {} }, cb: { id: 'cb', message: { chat: { id: 900 }, message_id: 5 } }, kick: (id) => out.kicks.push(id) });
  return { con, out, x };
}
const btns = (m) => { const mk = m && (m.markup || m.reply_markup); return mk ? mk.inline_keyboard.flat() : []; };
const find = (m, re) => btns(m).find((b) => re.test(b.text) || re.test(b.callback_data));
test('C14 admin flow: audience → text → preview → test → send (small audience goes straight out); the preview is exactly what people get', async () => {
  const S = memStore(crowd(12)), tg = fakeTelegram(), h = consoleHarness(S, tg); let x = h.x();
  await h.con.onCallback(x, ['ad', 'bc']); assert.ok(btns(h.out.replies.at(-1)).length >= 8);
  await h.con.onCallback(x, ['ad', 'bca', 'all']); assert.match(h.out.replies.at(-1).text, /۱۲ نفر/); assert.equal(x.me.state.k, 'bc_text');
  await h.con.onText(x, x.me.state, '**سلام** {name}!\nبرنامهٔ امروزت آماده است.\n[[باز کردن کاسپیر|https://caspier.example/]]');
  const prev = tg.admin().map((s) => s.text).join('\n---\n'); assert.match(prev, /پیش‌نمایش/); assert.match(prev, /<b>سلام<\/b> ادمین!/, 'previewed with the ADMIN\'s own details'); assert.match(prev, /۱۲ نفر/);
  const panel = tg.admin().at(-1); const job = S.jobs.values().next().value; assert.equal(job.status, 'draft'); assert.ok(find(panel, /ad:bcg:/) && find(panel, /ad:bct:/) && find(panel, /ad:bce:/));
  const nBefore = tg.admin().length; await h.con.onCallback(x, ['ad', 'bct', job.id]); assert.equal(tg.admin().length, nBefore + 1, 'the test goes to the admin only'); assert.equal(tg.sent.length, 0, 'nobody else got anything'); assert.match(tg.admin().at(-1).text, /^🧪/); assert.equal(S.targets.size, 0, 'a test creates no recipients');
  await h.con.onCallback(x, ['ad', 'bcg', job.id]); assert.equal(h.out.kicks.length, 1, '12 people: no second confirmation'); assert.equal(S.jobs.get(job.id).status, 'sending'); assert.equal(S.jobs.get(job.id).notify_chat, 900);
  assert.ok(tg.edits.some((e) => /در حال ارسال/.test(e.text)), 'the progress message was filled in');
});
test('C15 a big audience needs a second, explicit confirmation — and only that second tap starts it; pressing twice starts it once', async () => {
  const S = memStore(crowd(45)), tg = fakeTelegram(), h = consoleHarness(S, tg), x = h.x();
  await h.con.onCallback(x, ['ad', 'bca', 'all']); await h.con.onText(x, x.me.state, 'اطلاعیه');
  const job = [...S.jobs.values()][0]; assert.match(tg.admin().at(-1).text, /تأیید دوم/);
  await h.con.onCallback(x, ['ad', 'bcg', job.id]); assert.equal(h.out.kicks.length, 0, 'not started yet'); assert.equal(job.status, 'draft'); const c = h.out.replies.at(-1); assert.match(c.text, /تأیید نهایی/); assert.match(c.text, /۴۵ نفر/); assert.ok(find(c, /ad:bcy:/) && find(c, /ad:bcx:/));
  await h.con.onCallback(x, ['ad', 'bcy', job.id]); await h.con.onCallback(x, ['ad', 'bcy', job.id]);
  assert.equal(h.out.kicks.length, 1, 'the second tap on "yes" is refused (already started)'); assert.equal(S.targets.get(job.id).length, 45); assert.equal(h.out.toasts.at(-1), 'شروع نشد');
});
test('C16 pause / resume / cancel from the progress message; resume restarts the sender; cancelling a draft just discards it', async () => {
  const S = memStore(crowd(30)), tg = fakeTelegram(), h = consoleHarness(S, tg), x = h.x(), id = await startJob(S, { status: ['approved'] });
  await h.con.onCallback(x, ['ad', 'bcp', id]); assert.equal(S.jobs.get(id).status, 'paused'); assert.ok(find(h.out.replies.at(-1), /ad:bcr:/));
  await h.con.onCallback(x, ['ad', 'bcr', id]); assert.equal(S.jobs.get(id).status, 'sending'); assert.equal(h.out.kicks.length, 1);
  await h.con.onCallback(x, ['ad', 'bcx', id]); assert.equal(S.jobs.get(id).status, 'cancelled');
  await h.con.onCallback(x, ['ad', 'bcr', id]); assert.equal(S.jobs.get(id).status, 'cancelled', 'cannot resume a cancelled job'); assert.match(h.out.toasts.at(-1), /ممکن نیست/);
  const d = await S.db.rpc('admin_bc_create', { by: 'tg:1', filter: { status: ['approved'] }, body: 'x' }); await h.con.onCallback(x, ['ad', 'bcx', d.job_id]); assert.equal(S.jobs.get(d.job_id).status, 'cancelled'); assert.match(h.out.replies.at(-1).text, /پیش‌نویس لغو شد/);
});
test('C17 bad input never breaks the conversation: wrong text keeps the state, junk ids are ignored, expired state restarts, an empty segment is explained', async () => {
  const S = memStore(crowd(8)), tg = fakeTelegram(), h = consoleHarness(S, tg), x = h.x();
  await h.con.onCallback(x, ['ad', 'bca', 'all']); const st = x.me.state;
  await h.con.onText(x, st, 'سلام {nam}'); assert.match(h.out.sent.at(-1).text, /ناشناخته/); assert.equal(S.jobs.size, 0, 'nothing was created'); assert.equal(x.me.state.k, 'bc_text', 'still waiting for a correct text');
  for (const junk of ['nope', '123', "'; drop table", '../../x', '']) { const before = h.out.toasts.length; await h.con.onCallback(x, ['ad', 'bcg', junk]); await h.con.onCallback(x, ['ad', 'bcx', junk]); assert.equal(h.out.toasts.length, before + 2); }
  await h.con.onText(x, { k: 'bc_text', f: { status: ['hacker'] } }, 'سلام'); assert.match(h.out.sent.at(-1).text, /منقضی/); assert.equal(S.jobs.size, 0);
  await h.con.onCallback(x, ['ad', 'bca', 'exam']); const none = memStore(crowd(5, () => ({ exam: null }))), h2 = consoleHarness(none, tg); const x2 = h2.x(); await h2.con.onCallback(x2, ['ad', 'bca', 'exam']); assert.match(h2.out.replies.at(-1).text, /کسی نیست/);
  await h.con.onCallback(x, ['ad', 'bcf']); await h.con.onText(x, x.me.state, 'status=wat'); assert.match(h.out.sent.at(-1).text, /معتبر/); await h.con.onText(x, x.me.state, 'status=approved joined=5'); assert.equal(x.me.state.k, 'bc_text');
  assert.equal((await S.db.rpc('admin_bc_audience', { filter: x.me.state.f })).count, S.people.filter((p) => p.joinedDays <= 5).length);
});
test('C18 end to end through the console: an admin broadcast reaches exactly the chosen segment (exam soon) and nobody else', async () => {
  const S = memStore(crowd(60)), tg = fakeTelegram(), h = consoleHarness(S, tg), x = h.x(); S.muted.add(1000);
  await h.con.onCallback(x, ['ad', 'bca', 'exam']); const want = S.people.filter((p) => p.exam && p.exam <= iso(30) && p.tg !== 1000).map((p) => p.tg);
  await h.con.onText(x, x.me.state, '{days_to_exam} روز تا آزمون! {name}'); const job = [...S.jobs.values()][0];
  await h.con.onCallback(x, ['ad', 'bcg', job.id]); await h.con.onCallback(x, ['ad', 'bcy', job.id]); await runAll(S, tg, job.id, { maxCalls: 30 });
  assert.deepEqual(tg.sent.map((m) => m.chat_id).filter((c) => c !== 900).sort(), [...want].sort()); assert.ok(want.length > 0 && want.length < 60);
  const one = tg.to(want[0])[0].text; assert.match(one, /^[۰-۹]+ روز تا آزمون! کاربر\d+$/); assert.ok(Number(one.match(/^([۰-۹]+)/)[1].replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0)) <= 30);
});
test('C19 the progress view: bars, numbers and the right buttons for each state', () => {
  const j = { id: 'aaaaaaaa-0000-4000-8000-000000000001', status: 'sending', total: 200, sent: 90, blocked: 5, failed: 5, skipped: 0 };
  const v = bcView(j, 100, null); assert.match(v.text, /▓▓▓▓▓░░░░░\s+۵۰٪/); assert.match(v.text, /رسیده: ۹۰/); assert.match(v.text, /مانده: ۱۰۰ از ۲۰۰/); assert.deepEqual(v.markup.inline_keyboard[0].map((b) => b.callback_data.split(':')[1]), ['bcp', 'bcx']);
  assert.ok(bcView({ ...j, status: 'paused' }, 100).markup.inline_keyboard[0].some((b) => b.callback_data.startsWith('ad:bcr:')));
  const d = bcView({ ...j, status: 'done', sent: 190, started_at: '2026-11-18T09:00:00Z', finished_at: '2026-11-18T09:02:05Z' }, 0, [{ reason: 'Forbidden: bot was blocked by the user', n: 5 }]); assert.match(d.text, /۲ دقیقه و ۵ ثانیه/); assert.match(d.text, /blocked by the user — ۵/); assert.ok(d.markup.inline_keyboard[0].some((b) => b.callback_data === 'ad:bc'));
  for (const b of [...v.markup.inline_keyboard.flat(), ...d.markup.inline_keyboard.flat()]) assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
});
