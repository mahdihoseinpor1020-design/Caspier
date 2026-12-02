// Database-level tests against a REAL PostgreSQL (schema 001_schema.sql applied by tests/run.sh).
import test from 'node:test'; import assert from 'node:assert/strict';
import { psql, rpcSql as rpc, resetDb, setupRoles } from './helpers.mjs';

const issue = (o = {}) => rpc('otp_issue', { phone_hash: 'ph1', phone_mask: '0912***6789', purpose: 'login', code_hash: 'good', ttl: 180, cooldown: 60, max_attempts: 5, per_window_max: 3, window_seconds: 900, daily_max: 10, ip_hash: 'ip', ...o });
const verify = (code, o = {}) => rpc('otp_verify', { phone_hash: 'ph1', purpose: 'login', code_hash: code, ...o });
const age = (secs) => psql(`update public.otp_challenges set created_at = created_at - make_interval(secs => ${secs}), expires_at = expires_at - make_interval(secs => ${secs});`);

test.before(async () => { await setupRoles(); });
test.beforeEach(async () => { await resetDb(); });

test('D1 anon / authenticated can neither read tables nor call any function (RLS + revoked grants)', async () => {
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(psql('select * from public.users', { user: role }), /permission denied/);
    await assert.rejects(psql('select * from public.otp_challenges', { user: role }), /permission denied/);
    await assert.rejects(psql(`select public.rate_hit('{"key":"x","window_seconds":60,"limit":1}')`, { user: role }), /permission denied/);
    await assert.rejects(psql(`select public.otp_verify('{}')`, { user: role }), /permission denied/);
  }
  assert.equal((await rpc('ping', {})).ok, true);                               // service_role works
  assert.equal(await psql(`select bool_and(relrowsecurity) from pg_class where oid in ('public.users'::regclass,'public.sessions'::regclass,'public.otp_challenges'::regclass,'public.sync_blobs'::regclass,'public.audit_events'::regclass)`), 't');
});

test('D2 OTP: correct code works once, creates the user, and cannot be replayed', async () => {
  assert.equal((await issue()).ok, true);
  const bad = await verify('nope'); assert.equal(bad.ok, false); assert.equal(bad.reason, 'wrong'); assert.equal(bad.attempts_left, 4);
  const ok = await verify('good'); assert.equal(ok.ok, true); assert.equal(ok.is_new, true); assert.match(ok.user_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual([(await verify('good')).ok, (await verify('good')).reason], [false, 'none']);   // replay
  assert.equal(await psql(`select count(*) from public.users`), '1');
  await age(61); assert.equal((await issue()).ok, true);                                           // second login: same user
  const again = await verify('good'); assert.equal(again.ok, true); assert.equal(again.is_new, false); assert.equal(again.user_id, ok.user_id);
});

test('D3 OTP: 5 wrong attempts lock the challenge — even the right code is refused afterwards', async () => {
  await issue();
  for (let i = 0; i < 5; i++) assert.equal((await verify('x' + i)).ok, false);
  assert.equal((await verify('good')).ok, false);
  assert.equal(await psql(`select count(*) from public.users`), '0');
});

test('D4 OTP: expiry, resend cooldown, per-window and daily limits, and a new code kills the old one', async () => {
  await issue({ ttl: 1 }); await new Promise((r) => setTimeout(r, 1300));
  assert.equal((await verify('good')).ok, false);                                                  // expired
  await resetDb();
  assert.equal((await issue()).ok, true);
  const cool = await issue(); assert.equal(cool.ok, false); assert.equal(cool.reason, 'cooldown'); assert.ok(cool.retry_after > 0 && cool.retry_after <= 60);
  await age(61); assert.equal((await issue({ code_hash: 'second' })).ok, true);
  assert.equal((await verify('good')).ok, false, 'older code is invalidated by the newer one');
  assert.equal((await verify('second')).ok, true);
  await resetDb();
  for (let i = 0; i < 3; i++) { assert.equal((await issue()).ok, true); await age(61); }
  const rate = await issue(); assert.equal(rate.ok, false); assert.equal(rate.reason, 'rate');
  await resetDb();
  for (let i = 0; i < 4; i++) { assert.equal((await issue({ daily_max: 4, per_window_max: 99 })).ok, true); await age(61); }
  assert.equal((await issue({ daily_max: 4, per_window_max: 99 })).reason, 'daily');
});

test('D5 OTP: 12 parallel verifications of the right code → exactly ONE succeeds (atomic consume)', async () => {
  await issue();
  const rs = await Promise.all(Array.from({ length: 12 }, () => verify('good')));
  assert.equal(rs.filter((r) => r.ok).length, 1);
  assert.equal(await psql(`select count(*) from public.users`), '1');
});

test('D6 OTP: parallel wrong guesses cannot exceed max_attempts (no race on the counter)', async () => {
  await issue();
  await Promise.all(Array.from({ length: 20 }, (_, i) => verify('w' + i)));
  assert.equal(await psql(`select attempts from public.otp_challenges`), '5');
  assert.equal((await verify('good')).ok, false);
});

test('D7 two numbers are independent; the code of one cannot open the other', async () => {
  await issue({ phone_hash: 'A', code_hash: 'ca' }); await issue({ phone_hash: 'B', code_hash: 'cb' });
  assert.equal((await verify('cb', { phone_hash: 'A' })).ok, false);
  assert.equal((await verify('ca', { phone_hash: 'A' })).ok, true);
  assert.equal((await verify('cb', { phone_hash: 'B' })).ok, true);
});

test('D8 otp_cancel removes an unsent challenge so a provider failure does not trigger the cooldown', async () => {
  const r = await issue(); await rpc('otp_cancel', { id: r.id });
  assert.equal((await issue()).ok, true);
});

test('D9 sessions: create, get, idle expiry, absolute expiry, revoke, newest-N only', async () => {
  const u = await seedUser();
  const mk = (t, extra = {}) => rpc('session_create', { user_id: u, token_hash: t, device: 'Chrome · Android', ip_hash: 'ip', abs_seconds: 3600, max_sessions: 8, ...extra });
  const s1 = await mk('t1'); assert.ok(s1.id);
  const g = await rpc('session_get', { token_hash: 't1', idle_seconds: 600 }); assert.equal(g.user_id, u); assert.equal(g.phone_mask, '0912***6789');
  assert.equal(await rpc('session_get', { token_hash: 'unknown', idle_seconds: 600 }), null);
  await psql(`update public.sessions set last_seen_at = now() - interval '2 hours'`);
  assert.equal(await rpc('session_get', { token_hash: 't1', idle_seconds: 3600 }), null, 'idle expired');
  await psql(`update public.sessions set last_seen_at = now(), expires_at = now() - interval '1 second'`);
  assert.equal(await rpc('session_get', { token_hash: 't1', idle_seconds: 3600 }), null, 'absolute expired');
  await resetDb(); const u2 = await seedUser();
  for (let i = 0; i < 10; i++) await rpc('session_create', { user_id: u2, token_hash: 'n' + i, device: 'd', ip_hash: 'ip', abs_seconds: 3600, max_sessions: 3 });
  assert.equal(await psql(`select count(*) from public.sessions where revoked_at is null`), '3');
  assert.ok(await rpc('session_get', { token_hash: 'n9', idle_seconds: 600 })); assert.equal(await rpc('session_get', { token_hash: 'n0', idle_seconds: 600 }), null);
  await rpc('session_revoke', { user_id: u2, all: true, except_session_id: (await rpc('session_get', { token_hash: 'n9', idle_seconds: 600 })).session_id });
  assert.equal(await psql(`select count(*) from public.sessions where revoked_at is null`), '1');
  assert.equal(await rpc('session_revoke', { user_id: '00000000-0000-0000-0000-000000000000', all: true }).then((r) => r.revoked), 0, 'cannot revoke somebody else\'s sessions');
});

test('D10 account_delete erases the user, sessions, synced data and pending codes (and leaves no phone hash behind)', async () => {
  const u = await seedUser();
  await rpc('session_create', { user_id: u, token_hash: 'x', device: 'd', ip_hash: 'i', abs_seconds: 600 });
  await rpc('sync_put', { user_id: u, expected_version: 0, data: { a: 1 } });
  await issue({ phone_hash: 'phU' });
  await rpc('account_delete', { user_id: u });
  for (const t of ['users', 'sessions', 'sync_blobs']) assert.equal(await psql(`select count(*) from public.${t}`), '0', t);
  assert.equal(await psql(`select count(*) from public.otp_challenges where phone_hash='phU'`), '1', 'unrelated pending code untouched');
  assert.equal(await psql(`select count(*) from public.audit_events where event='account_deleted'`), '1');
});

test('D11 sync: optimistic concurrency and size cap', async () => {
  const u = await seedUser();
  assert.deepEqual(await rpc('sync_get', { user_id: u }), { version: 0, data: {} });
  assert.deepEqual(await rpc('sync_put', { user_id: u, expected_version: 0, data: { a: 1 } }), { ok: true, version: 1 });
  assert.deepEqual(await rpc('sync_put', { user_id: u, expected_version: 0, data: { a: 2 } }), { ok: false, reason: 'conflict', version: 1 });
  assert.deepEqual(await rpc('sync_put', { user_id: u, expected_version: 1, data: { a: 3 } }), { ok: true, version: 2 });
  assert.equal((await rpc('sync_get', { user_id: u })).data.a, 3);
  await assert.rejects(rpc('sync_put', { user_id: u, expected_version: 2, data: { big: 'x'.repeat(300000) } }), /sync_blob_size|violates check/);
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => rpc('sync_put', { user_id: u, expected_version: 2, data: { i } })));
  assert.equal(rs.filter((r) => r.ok).length, 1, 'parallel writers: exactly one wins');
});

test('D12 rate_hit counts per key and window, and tells when to retry', async () => {
  const hit = (k) => rpc('rate_hit', { key: k, window_seconds: 3600, limit: 2 });
  assert.equal((await hit('a')).allowed, true); assert.equal((await hit('a')).allowed, true);
  const third = await hit('a'); assert.equal(third.allowed, false); assert.ok(third.retry_after > 0 && third.retry_after <= 3600);
  assert.equal((await hit('b')).allowed, true, 'keys are independent');
  const rs = await Promise.all(Array.from({ length: 10 }, () => hit('c'))); assert.equal(rs.filter((r) => r.allowed).length, 2);
});

test('D13 change_phone: needs the asking user, refuses a number that already has an account, and signs every session out', async () => {
  const a = await seedUser('hashA'), b = await seedUser('hashB');
  await rpc('session_create', { user_id: a, token_hash: 'sa', device: 'd', ip_hash: 'i', abs_seconds: 600 });
  await issue({ phone_hash: 'hashNew', purpose: 'change_phone', user_id: a, code_hash: 'c1' });
  assert.equal((await verify('c1', { phone_hash: 'hashNew', purpose: 'change_phone', user_id: b })).ok, false, 'another user cannot complete it');
  await age(61); await issue({ phone_hash: 'hashNew', purpose: 'change_phone', user_id: a, code_hash: 'c2' });
  assert.equal((await verify('c2', { phone_hash: 'hashNew', purpose: 'change_phone', user_id: a })).ok, true);
  assert.equal(await psql(`select phone_hash from public.users where id='${a}'`), 'hashNew');
  assert.equal(await rpc('session_get', { token_hash: 'sa', idle_seconds: 600 }), null);
  await issue({ phone_hash: 'hashB', purpose: 'change_phone', user_id: a, code_hash: 'c3' });
  const clash = await verify('c3', { phone_hash: 'hashB', purpose: 'change_phone', user_id: a });
  assert.deepEqual([clash.ok, clash.reason], [false, 'unavailable']);
  assert.equal(await psql(`select phone_hash from public.users where id='${a}'`), 'hashNew', 'unchanged after the clash');
});

test('D14 purge_expired removes only old data', async () => {
  await issue(); await psql(`update public.otp_challenges set created_at = now() - interval '3 days'`);
  await issue({ phone_hash: 'fresh' });
  await rpc('audit', { event: 'old' }); await psql(`update public.audit_events set at = now() - interval '200 days'`);
  const r = await rpc('purge_expired', {});
  assert.equal(r.otp, 1); assert.equal(r.audit, 1);
  assert.equal(await psql(`select count(*) from public.otp_challenges`), '1');
});

test('D15 schema holds no clear phone number or code anywhere', async () => {
  await issue(); await verify('good');
  const dump = await psql(`select string_agg(t::text, ' ') from (select * from public.users union all select null::uuid, null, null, null, null where false) t`).catch(() => '');
  const cols = await psql(`select string_agg(column_name, ',') from information_schema.columns where table_schema='public' and table_name not like 'casper\\_%' and (column_name ilike '%phone%' or column_name ilike '%code%' or column_name ilike '%token%')`);
  assert.equal(cols.split(',').sort().join(','), 'code_hash,phone_hash,phone_hash,phone_mask,phone_mask,token_hash');
});


/* ------------------------------------------------------------------ 002: approval, Telegram, panel */
const NEWFN = ['settings_all', 'setting_set', 'tg_update_seen', 'tg_touch', 'tg_state_set', 'tg_mark_blocked', 'tg_unlink', 'tg_challenge_new', 'tg_challenge_peek', 'tg_challenge_attach',
  'tg_challenge_match', 'tg_link_contact', 'tg_challenge_poll', 'tg_user_by_tg', 'admin_set_status', 'admin_list', 'admin_find', 'admin_user', 'admin_stats', 'panel_get', 'panel_put',
  'tg_chat_get', 'tg_chat_put', 'tg_chat_clear'];
const chal = (o = {}) => rpc('tg_challenge_new', { nonce_hash: 'n1', secret_hash: 's1', number: 42, ttl: 300, ip_hash: 'ip', device: 'Chrome · Android', country: 'IR', ...o });
const contact = (tg, hash, o = {}) => rpc('tg_link_contact', { tg_id: tg, phone_hash: hash, phone_mask: '0912***' + String(hash).slice(-4).padStart(4, '0'), new_status: 'pending', ...o });
const stOf = (id) => psql(`select status from public.users where id='${id}'`);

test('D16 the new tables and every new function are closed to anon / authenticated, open to service_role', async () => {
  const tables = ['app_settings', 'tg_links', 'tg_challenges', 'tg_updates', 'tg_chats', 'panels'];
  for (const role of ['anon', 'authenticated']) {
    for (const t of tables) await assert.rejects(psql(`select * from public.${t}`, { user: role }), /permission denied/, t + ' as ' + role);
    for (const f of NEWFN) await assert.rejects(psql(`select public.${f}('{}'::jsonb)`, { user: role }), /permission denied/, f + ' as ' + role);
  }
  assert.equal(await psql(`select bool_and(relrowsecurity) from pg_class where oid in (${tables.map((t) => `'public.${t}'::regclass`).join(',')})`), 't');
  for (const f of NEWFN) assert.equal(await psql(`select has_function_privilege('service_role', 'public.${f}(jsonb)', 'execute')`), 't', f);
});

test('D17 accounts start pending (or approved when the server says so); a closed door keeps known numbers working', async () => {
  await issue({ phone_hash: 'phA', code_hash: 'a' });
  const a = await verify('a', { phone_hash: 'phA' }); assert.equal(a.is_new, true); assert.equal(a.status, 'pending');
  await issue({ phone_hash: 'phB', code_hash: 'b' });
  const b = await verify('b', { phone_hash: 'phB', new_status: 'approved' }); assert.equal(b.status, 'approved');
  await issue({ phone_hash: 'phC', code_hash: 'c' });
  const c = await verify('c', { phone_hash: 'phC', new_status: 'bogus' }); assert.equal(c.status, 'pending', 'unknown status text can never grant access');
  await issue({ phone_hash: 'phD', code_hash: 'd' });
  const d = await verify('d', { phone_hash: 'phD', allow_new: false }); assert.deepEqual([d.ok, d.reason], [false, 'closed']);
  assert.equal(await psql(`select count(*) from public.users where phone_hash='phD'`), '0');
  await age(61); await issue({ phone_hash: 'phA', code_hash: 'a2' });
  const again = await verify('a2', { phone_hash: 'phA', allow_new: false, new_status: 'approved' });
  assert.equal(again.ok, true); assert.equal(again.status, 'pending', 'a later login never upgrades an existing account');
});

test('D18 Telegram login: number matching, one wrong tap ends it, the secret holder consumes it exactly once', async () => {
  await chal();
  assert.deepEqual(await rpc('tg_challenge_poll', { nonce_hash: 'n1', secret_hash: 'WRONG' }), { ok: false, reason: 'none' });
  assert.equal((await rpc('tg_challenge_poll', { nonce_hash: 'n1', secret_hash: 's1' })).status, 'waiting');
  const at = await rpc('tg_challenge_attach', { nonce_hash: 'n1', tg_id: 111 }); assert.equal(at.ok, true); assert.equal(at.number, 42); assert.equal(at.device, 'Chrome · Android');
  assert.deepEqual([(await rpc('tg_challenge_attach', { nonce_hash: 'n1', tg_id: 222 })).reason], ['taken'], 'a second Telegram account cannot join');
  assert.equal((await rpc('tg_challenge_attach', { nonce_hash: 'n1', tg_id: 111 })).ok, true, 'the owner may re-open its own link');
  assert.deepEqual([(await rpc('tg_challenge_match', { nonce_hash: 'n1', tg_id: 222, number: 42 })).reason], ['taken']);
  const wrong = await rpc('tg_challenge_match', { nonce_hash: 'n1', tg_id: 111, number: 17 }); assert.deepEqual([wrong.ok, wrong.reason], [false, 'failed']);
  assert.equal((await rpc('tg_challenge_poll', { nonce_hash: 'n1', secret_hash: 's1' })).status, 'failed');
  assert.equal((await rpc('tg_challenge_match', { nonce_hash: 'n1', tg_id: 111, number: 42 })).ok, false, 'a failed attempt never comes back');

  // unknown Telegram account: number ok -> the bot must ask for the contact; sharing it finishes the login
  await chal({ nonce_hash: 'n2', secret_hash: 's2', number: 7 });
  await rpc('tg_challenge_attach', { nonce_hash: 'n2', tg_id: 333 });
  assert.equal((await rpc('tg_challenge_match', { nonce_hash: 'n2', tg_id: 333, number: 7 })).next, 'contact');
  assert.equal((await rpc('tg_challenge_poll', { nonce_hash: 'n2', secret_hash: 's2' })).status, 'matched');
  const lc = await contact(333, 'phE1234'); assert.equal(lc.ok, true); assert.equal(lc.is_new, true); assert.equal(lc.status, 'pending'); assert.equal(lc.position, 1);
  const done = await rpc('tg_challenge_poll', { nonce_hash: 'n2', secret_hash: 's2' });
  assert.equal(done.status, 'done'); assert.equal(done.user_id, lc.user_id); assert.equal(done.user_status, 'pending'); assert.match(done.phone_mask, /\*\*\*/);
  assert.equal((await rpc('tg_challenge_poll', { nonce_hash: 'n2', secret_hash: 's2' })).status, 'gone', 'consumed once');

  // known Telegram account: the matched number is enough
  await chal({ nonce_hash: 'n3', secret_hash: 's3', number: 55 });
  await rpc('tg_challenge_attach', { nonce_hash: 'n3', tg_id: 333 });
  assert.equal((await rpc('tg_challenge_match', { nonce_hash: 'n3', tg_id: 333, number: 55 })).next, 'done');
  assert.equal((await rpc('tg_challenge_poll', { nonce_hash: 'n3', secret_hash: 's3' })).status, 'done');

  // expiry
  await chal({ nonce_hash: 'n4', secret_hash: 's4', ttl: 1 }); await new Promise((r) => setTimeout(r, 1300));
  assert.equal((await rpc('tg_challenge_poll', { nonce_hash: 'n4', secret_hash: 's4' })).status, 'expired');
  assert.equal((await rpc('tg_challenge_attach', { nonce_hash: 'n4', tg_id: 9 })).ok, false);
});

test('D19 sharing a contact: creates or finds the account; the newest verified Telegram wins; a new number is a phone change; parallel is safe', async () => {
  const first = await contact(1, 'phX0001'); assert.equal(first.is_new, true);
  assert.equal((await contact(1, 'phX0001')).is_new, false, 'same Telegram, same number: idempotent');
  assert.equal(await psql(`select count(*) from public.users`), '1');

  // the same number appears on another Telegram account => it replaces the old link and signs the old devices out
  await rpc('session_create', { user_id: first.user_id, token_hash: 'tk1', device: 'd', ip_hash: 'i', abs_seconds: 600 });
  const moved = await contact(2, 'phX0001'); assert.equal(moved.user_id, first.user_id); assert.equal(moved.relinked, true);
  assert.equal(await psql(`select tg_id from public.tg_links where user_id='${first.user_id}'`), '2');
  assert.equal(await psql(`select count(*) from public.tg_links where tg_id=1 and user_id is null`), '1', 'the old Telegram account stays known, but unlinked');
  assert.equal(await rpc('session_get', { token_hash: 'tk1', idle_seconds: 600 }), null);

  // the same Telegram account shares a different number => it is a phone change for that account
  const chg = await contact(2, 'phY0002'); assert.equal(chg.user_id, first.user_id);
  assert.equal(await psql(`select phone_hash from public.users where id='${first.user_id}'`), 'phY0002');
  assert.equal(await psql(`select count(*) from public.users`), '1');

  // 10 parallel shares of one fresh number from one Telegram account => exactly one account
  const rs = await Promise.all(Array.from({ length: 10 }, () => contact(50, 'phZ0003')));
  assert.equal(new Set(rs.map((r) => r.user_id)).size, 1); assert.equal(await psql(`select count(*) from public.users where phone_hash='phZ0003'`), '1');
  // closed door: a brand-new number is refused, an existing one still links
  assert.equal((await contact(60, 'phNEW004', { allow_new: false })).reason, 'closed');
  assert.equal((await contact(61, 'phZ0003', { allow_new: false })).ok, true);
  // unlink
  await rpc('tg_unlink', { tg_id: 61 }); assert.equal((await rpc('tg_user_by_tg', { tg_id: 61 })).linked, false);
});

test('D20 approval: idempotent decisions, suspension signs everyone out, queue order, search by last four digits, stats', async () => {
  const ids = []; for (let i = 1; i <= 3; i++) ids.push((await contact(100 + i, 'phQ000' + i)).user_id);
  const q = await rpc('admin_list', { status: 'pending', limit: 2 }); assert.equal(q.total, 3); assert.equal(q.rows.length, 2); assert.equal(q.rows[0].id, ids[0], 'oldest first');
  const ok = await rpc('admin_set_status', { user_id: ids[0], status: 'approved', by: 'tg:1' });
  assert.deepEqual([ok.ok, ok.changed, ok.prev, ok.tg_id], [true, true, 'pending', 101]);
  const again = await rpc('admin_set_status', { user_id: ids[0], status: 'approved', by: 'tg:2' }); assert.deepEqual([again.ok, again.changed], [true, false]);
  assert.equal(await psql(`select status_by from public.users where id='${ids[0]}'`), 'tg:1', 'the first decision stays on record');
  assert.equal((await rpc('admin_set_status', { user_id: ids[0], status: 'root', by: 'x' })).ok, false);
  assert.equal((await rpc('admin_set_status', { user_id: '00000000-0000-0000-0000-000000000000', status: 'approved', by: 'x' })).reason, 'none');

  await rpc('session_create', { user_id: ids[0], token_hash: 'tkA', device: 'd', ip_hash: 'i', abs_seconds: 600 });
  assert.equal((await rpc('session_get', { token_hash: 'tkA', idle_seconds: 600 })).status, 'approved');
  await rpc('admin_set_status', { user_id: ids[0], status: 'suspended', by: 'tg:1' });
  assert.equal(await rpc('session_get', { token_hash: 'tkA', idle_seconds: 600 }), null, 'suspended = signed out everywhere');
  await chal({ nonce_hash: 'ns', secret_hash: 'ss', number: 9 }); await rpc('tg_challenge_attach', { nonce_hash: 'ns', tg_id: 101 });
  assert.equal((await rpc('tg_challenge_match', { nonce_hash: 'ns', tg_id: 101, number: 9 })).reason, 'suspended');

  const pos = await rpc('session_create', { user_id: ids[2], token_hash: 'tkP', device: 'd', ip_hash: 'i', abs_seconds: 600 }).then(() => rpc('session_get', { token_hash: 'tkP', idle_seconds: 600 }));
  assert.equal(pos.status, 'pending'); assert.equal(pos.position, 2, 'ids[1] and ids[2] wait; ids[2] is second');
  assert.equal((await rpc('admin_find', { suffix: '0002' }))[0].id, ids[1]);
  assert.deepEqual(await rpc('admin_find', { suffix: '9999' }), []);
  const info = await rpc('admin_user', { user_id: ids[2] }); assert.equal(info.status, 'pending'); assert.equal(info.tg_id, 103); assert.equal(info.sessions, 1);
  const st = await rpc('admin_stats', {}); assert.deepEqual([st.pending, st.approved, st.suspended, st.tg_linked], [2, 0, 1, 3]);
});

test('D21 panel: optimistic version, size cap; consultant memory; deleting the account erases all of it', async () => {
  const u = (await contact(7, 'phP0007')).user_id;
  assert.equal((await rpc('panel_get', { user_id: u })).version, 0);
  assert.deepEqual(await rpc('panel_put', { user_id: u, expected_version: 0, doc: { a: 1 } }), { ok: true, version: 1 });
  assert.deepEqual(await rpc('panel_put', { user_id: u, expected_version: 0, doc: { a: 2 } }), { ok: false, version: 1 });
  assert.deepEqual((await rpc('panel_get', { user_id: u })).doc, { a: 1 });
  await assert.rejects(rpc('panel_put', { user_id: u, expected_version: 1, doc: { big: 'x'.repeat(70000) } }), /panels_small|violates check/);
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => rpc('panel_put', { user_id: u, expected_version: 1, doc: { i } })));
  assert.equal(rs.filter((r) => r.ok).length, 1);
  await rpc('tg_chat_put', { user_id: u, turns: [{ r: 'u', c: 'سلام' }] }); assert.equal((await rpc('tg_chat_get', { user_id: u })).length, 1);
  await rpc('tg_chat_clear', { user_id: u }); assert.deepEqual(await rpc('tg_chat_get', { user_id: u }), []);
  await rpc('tg_chat_put', { user_id: u, turns: [{ r: 'u', c: 'x' }] });
  await rpc('account_delete', { user_id: u });
  for (const t of ['panels', 'tg_chats', 'tg_links']) assert.equal(await psql(`select count(*) from public.${t}`), '0', t);
});

test('D22 update de-duplication, live settings (known keys only), and purge of the new tables', async () => {
  assert.equal((await rpc('tg_update_seen', { update_id: 5 })).dup, false); assert.equal((await rpc('tg_update_seen', { update_id: 5 })).dup, true);
  const rs = await Promise.all(Array.from({ length: 8 }, () => rpc('tg_update_seen', { update_id: 6 }))); assert.equal(rs.filter((r) => !r.dup).length, 1);
  assert.deepEqual(await rpc('settings_all', {}), {});
  assert.equal((await rpc('setting_set', { key: 'access_mode', value: 'open', by: 'tg:1' })).ok, true);
  assert.equal((await rpc('setting_set', { key: 'rm_rf', value: 1, by: 'tg:1' })).reason, 'unknown_key');
  assert.deepEqual(await rpc('settings_all', {}), { access_mode: 'open' });
  await chal(); await psql(`update public.tg_challenges set created_at = now() - interval '3 days'; update public.tg_updates set at = now() - interval '5 days' where update_id = 5`);
  const r = await rpc('purge_expired', {}); assert.equal(r.tg_challenges, 1); assert.equal(r.tg_updates, 1);
  assert.equal(await psql(`select count(*) from public.tg_updates`), '1');
});

async function seedUser(hash = 'ph-' + Math.random().toString(36).slice(2)) {
  return psql(`insert into public.users(phone_hash, phone_mask) values ('${hash}', '0912***6789') returning id`).then((t) => t.split('\n')[0]);
}
