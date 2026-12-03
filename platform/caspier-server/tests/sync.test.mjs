// Bot ⇄ platform sync against a REAL local PostgreSQL that holds the live bot's schema next to the platform's.
// Run with tests/run.sh tests/sync.test.mjs
// What must hold: /api/pulse is a cheap, gated "did anything change?" read whose rev moves when the bot (or a payment) changes the user's
// state; /api/premium + chat use the admin's ai_user_daily; AI daily allowances reset at Tehran midnight (not UTC midnight).
import test from 'node:test';
import assert from 'node:assert/strict';
import { psql, rpcSql, startShim, makeHarness, setupRoles } from './helpers.mjs';
import { TG_ENV, initData, makeFakeTelegram } from './tg-helpers.mjs';
import { tehranDayWindow } from '../worker/worker.mjs';

const A = 730001, B = 730002;
let shim, h, clock = Date.UTC(2026, 11, 3, 12, 0, 0);
const now = () => clock;

async function seed() {
  await psql(`truncate public.casper_members cascade; delete from public.casper_kv where key = 'main_app_release_mode';
    truncate public.casper_premium, public.casper_star_payments;
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.sync_blobs, public.audit_events, public.app_settings, public.tg_links, public.panels restart identity cascade;
    insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage) values
      ('${A}', 'verified', now() - interval '30 days', now(), true,  'admitted'),
      ('${B}', 'verified', now() - interval '29 days', null,  false, 'under_review');`);
}
async function signIn(id) {
  const r = await h.call('POST', '/api/auth/tg/webapp', { body: { initData: initData({ id }) } });
  return { r, cookie: r.cookie, csrf: r.body && r.body.csrf };
}
const uidOf = async (tg) => psql(`select user_id from public.tg_links where tg_id = ${tg}`);

test.before(async () => {
  await setupRoles(); shim = await startShim(); await seed();
  const fake = makeFakeTelegram();
  h = makeHarness(shim, { ...TG_ENV, CASPIER_LEGACY_STANDALONE: '', ACCESS_MODE: 'open', AI_USER_DAILY: '2', AI_PREMIUM_DAILY: '5' }, { fetch: fake.fetch, settingsTtl: 0, now });
});
test.after(async () => { await shim.close(); });

test('Y1 /api/pulse: guests 401, members without access 403; access holders get premium, streak, medals, limits and a rev', async () => {
  assert.equal((await h.call('GET', '/api/pulse')).status, 401);
  const b = await signIn(B);
  const nb = await h.call('GET', '/api/pulse', { cookie: b.cookie });
  assert.equal(nb.status, 403); assert.equal(nb.body.error, 'not_approved');
  const a = await signIn(A);
  const p = await h.call('GET', '/api/pulse', { cookie: a.cookie });
  assert.equal(p.status, 200);
  assert.match(p.body.rev, /^[0-9a-f]{16}$/);
  assert.equal(p.body.premium.active, true, 'trial granted at sign-in');
  assert.equal(p.body.medalCount, 3);
  assert.deepEqual(p.body.streak, { current: 0, best: 0 });
  assert.equal(p.body.limits.ai, 5, 'premium (trial) limit');
  assert.equal(p.body.day, '2026-12-03');
  assert.equal(p.headers.get('cache-control'), 'no-store');
  const again = await h.call('GET', '/api/pulse', { cookie: a.cookie });
  assert.equal(again.body.rev, p.body.rev, 'nothing changed → same rev (the app does no work)');
});

test('Y2 the rev moves when the BOT changes the shared state (learn state written by the bot, Stars payment, premium expiry)', async () => {
  const a = await signIn(A);
  const r0 = (await h.call('GET', '/api/pulse', { cookie: a.cookie })).body;
  // the bot answers a practice question: it writes the same learn_state row through learn_state_put
  const uid = await uidOf(A);
  const put = await rpcSql('learn_state_put', { user_id: uid, expected_version: 0, state: { attempts: 1, correct: 1, streak: { current: 1, best: 1 }, lastDay: '2026-12-03' } });
  assert.equal(put.ok, true);
  const r1 = (await h.call('GET', '/api/pulse', { cookie: a.cookie })).body;
  assert.notEqual(r1.rev, r0.rev); assert.equal(r1.attempts, 1); assert.deepEqual(r1.streak, { current: 1, best: 1 }); assert.equal(r1.learnVersion, 1);
  // a Stars payment recorded by the bot
  await rpcSql('caspier_premium_apply_payment', { tg_id: String(A), charge_id: 'sync_ch_1', amount: 50, currency: 'XTR', days: 30 });
  const r2 = (await h.call('GET', '/api/pulse', { cookie: a.cookie })).body;
  assert.notEqual(r2.rev, r1.rev, 'premium_until moved');
  // premium runs out → limits drop to the free allowance, rev moves
  await psql(`update public.casper_premium set premium_until = now() - interval '1 minute' where tg_id = '${A}'`);
  const r3 = (await h.call('GET', '/api/pulse', { cookie: a.cookie })).body;
  assert.equal(r3.premium.active, false); assert.equal(r3.limits.ai, 2); assert.notEqual(r3.rev, r2.rev);
});

test("Y3 the admin's ai_user_daily drives /api/premium, /api/pulse and the chat limit (env AI_USER_DAILY is only the fallback)", async () => {
  await psql(`delete from public.rate_counters`);
  await rpcSql('setting_set', { key: 'ai_user_daily', value: 3, by: 'test' });
  const a = await signIn(A);
  const prem = await h.call('GET', '/api/premium', { cookie: a.cookie });
  assert.equal(prem.status, 200); assert.equal(prem.body.limits.ai, 3);
  assert.equal((await h.call('GET', '/api/pulse', { cookie: a.cookie })).body.limits.ai, 3);
  const ask = (i) => h.call('POST', '/api/ai/chat', { cookie: a.cookie, body: { messages: [{ role: 'user', content: 'سؤال ' + i + ' ' + Math.random() }] } });
  for (const i of [1, 2, 3]) assert.equal((await ask(i)).status, 200, 'call ' + i);
  assert.equal((await ask(4)).status, 429);
  await rpcSql('setting_set', { key: 'ai_user_daily', value: 0, by: 'test' });
  await psql(`delete from public.rate_counters`);
  assert.equal((await ask(5)).status, 429, '0 = no AI today, exactly as the bot reads it');
  await psql(`delete from public.app_settings where key = 'ai_user_daily'`);
  assert.equal((await h.call('GET', '/api/premium', { cookie: a.cookie })).body.limits.ai, 2, 'setting removed → env fallback');
});

test('Y4 AI daily allowance resets at Tehran midnight, NOT at UTC midnight; keys are the ones the bot uses', async () => {
  await psql(`delete from public.rate_counters`);
  await rpcSql('setting_set', { key: 'ai_user_daily', value: 1, by: 'test' });
  const a = await signIn(A), uid = await uidOf(A);
  const ask = () => h.call('POST', '/api/ai/chat', { cookie: a.cookie, body: { messages: [{ role: 'user', content: 'پرسش ' + Math.random() }] } });
  clock = Date.UTC(2026, 11, 3, 20, 20);                     // 23:50 Tehran, Dec 3
  assert.equal((await ask()).status, 200);
  const blocked = await ask();
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.retryAfter, 600, '10 minutes to Tehran midnight');
  clock = Date.UTC(2026, 11, 3, 20, 40);                     // 00:10 Tehran, Dec 4 — still Dec 3 in UTC
  assert.equal((await ask()).status, 200, 'new Tehran day → fresh allowance');
  clock = Date.UTC(2026, 11, 4, 0, 10);                      // 03:40 Tehran, Dec 4 — UTC midnight passed, same Tehran day
  assert.equal((await ask()).status, 429, 'UTC midnight does not reset it');
  const keys = (await psql(`select string_agg(key, ',' order by key) from public.rate_counters where key like 'ai:u:%'`)).split(',');
  assert.deepEqual(keys, [`ai:u:${uid}:d2026-12-03`, `ai:u:${uid}:d2026-12-04`]);
  assert.ok((await psql(`select count(*) from public.rate_counters where key like 'ai:all:d2026-12-04'`)) === '1', 'the global counter is per Tehran day too');
  assert.equal(tehranDayWindow('ai:u:x', 86400, clock).key, 'ai:u:x:d2026-12-04');
  await psql(`delete from public.app_settings where key = 'ai_user_daily'`);
  clock = Date.UTC(2026, 11, 3, 12, 0, 0);
});
