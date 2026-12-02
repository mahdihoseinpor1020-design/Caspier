// db/003_broadcast.sql against a REAL PostgreSQL 16 (tests/run.sh applies db/0*.sql first).  Run:  tests/run.sh tests/db-broadcast.test.mjs
// The sender/console logic is covered without a database in tests/broadcast.test.mjs; this file proves the SQL rules those tests assume.
import test from 'node:test';
import assert from 'node:assert/strict';
import { psql, rpcSql as rpc, resetDb, setupRoles } from './helpers.mjs';

test.before(async () => { await setupRoles(); });
test.beforeEach(async () => { await resetDb(); await psql('truncate public.bc_jobs cascade;'); });

const person = async (i, status = 'approved', o = {}) => {
  const r = await rpc('tg_link_contact', { tg_id: 5000 + i, phone_hash: 'bc' + String(i).padStart(4, '0'), phone_mask: '0912***' + String(1000 + i).slice(-4), new_status: status, ...o });
  return r;
};
const uid = (i) => psql(`select user_id from public.tg_links where tg_id = ${5000 + i}`);
const panel = async (i, doc) => psql(`insert into public.panels (user_id, doc, version) values ('${await uid(i)}', $j$${JSON.stringify(doc)}$j$::jsonb, 1) on conflict (user_id) do update set doc = excluded.doc`);
const aud = async (filter) => (await rpc('admin_bc_audience', { filter })).count;
const iso = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
async function draft(filter = { status: ['approved'] }, body = 'سلام {name}') { return (await rpc('admin_bc_create', { by: 'tg:1', filter, body })).job_id; }

test('E1 locked down like everything else: RLS on, anon/authenticated cannot read the tables or call any broadcast function', async () => {
  assert.equal(await psql(`select bool_and(relrowsecurity) from pg_class where oid in ('public.bc_jobs'::regclass, 'public.bc_targets'::regclass)`), 't');
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(psql('select * from public.bc_jobs', { user: role }), /permission denied/);
    await assert.rejects(psql('select * from public.bc_targets', { user: role }), /permission denied/);
    for (const fn of ['admin_bc_audience', 'admin_bc_create', 'admin_bc_start', 'admin_bc_claim', 'admin_bc_report', 'admin_bc_set', 'admin_bc_stale', 'tg_announce_set'])
      await assert.rejects(psql(`select public.${fn}('{}')`, { user: role }), /permission denied/, role + ' ' + fn);
  }
  assert.equal((await rpc('admin_bc_audience', { filter: {} })).count, 0);           // service_role works
});

test('E2 audience: status, joined, active/idle, exam — and muted / blocked people are never in it', async () => {
  for (let i = 1; i <= 8; i++) await person(i, i <= 6 ? 'approved' : 'pending');
  assert.equal(await aud({}), 6, 'default is approved only'); assert.equal(await aud({ status: ['pending'] }), 2); assert.equal(await aud({ status: ['approved', 'pending'] }), 8); assert.equal(await aud({ status: ['rejected'] }), 0);
  await psql(`update public.users u set created_at = now() - interval '40 days' from public.tg_links l where l.user_id = u.id and l.tg_id in (5001, 5002, 5003)`);
  assert.equal(await aud({ status: ['approved'], joined_days: 7 }), 3, 'three joined recently'); assert.equal(await aud({ status: ['approved'], joined_days: 60 }), 6);
  await psql(`update public.tg_links set last_seen_at = now() - interval '20 days' where tg_id in (5004, 5005)`);
  assert.equal(await aud({ status: ['approved'], idle_days: 14 }), 2); assert.equal(await aud({ status: ['approved'], active_days: 3 }), 4); assert.equal(await aud({ status: ['approved'], idle_days: 30 }), 0);
  await panel(1, { exam: { v: iso(10) } }); await panel(2, { exam: { v: iso(100) } }); await panel(3, { exam: { v: iso(-5) } }); await panel(4, { exam: { v: 'not-a-date' } }); await panel(5, { exam: { v: '2027-13-45x' } });
  assert.equal(await aud({ status: ['approved'], exam_days: 30 }), 1, 'only a valid exam within 30 days'); assert.equal(await aud({ status: ['approved'], exam_days: 365 }), 2, 'past and malformed dates never match and never break the query');
  await rpc('tg_announce_set', { tg_id: 5001, ok: false }); assert.equal(await aud({ status: ['approved'] }), 5, 'muted → out');
  await psql(`update public.tg_links set blocked = true where tg_id = 5002`); assert.equal(await aud({ status: ['approved'] }), 4, 'blocked the bot → out');
  await rpc('tg_announce_set', { tg_id: 5001, ok: true }); assert.equal(await aud({ status: ['approved'] }), 5, 'unmute → back in');
  const a = await rpc('admin_bc_audience', { filter: { status: ['approved'] } }); assert.equal(a.sample.length, 3); assert.match(a.sample[0], /^0912\*\*\*/);
});

test('E3 start FREEZES the audience with each person\'s own numbers; only a draft can start, once; an empty audience does not start', async () => {
  for (let i = 1; i <= 5; i++) await person(i, 'approved');
  await panel(2, { stats: { name: 'سارا', streak: 6 }, goal: { v: 60 }, exam: { v: iso(12) } });
  const id = await draft(); const s = await rpc('admin_bc_start', { job_id: id, notify_chat: 77, notify_msg: 88 });
  assert.deepEqual([s.ok, s.total], [true, 5]); assert.equal(await psql(`select count(*) from public.bc_targets where job_id = '${id}'`), '5');
  const v = JSON.parse(await psql(`select vars from public.bc_targets t join public.tg_links l on l.tg_id = t.tg_id and l.user_id = '${await uid(2)}' where t.job_id = '${id}'`));
  assert.deepEqual([v.name, v.streak, v.goal, v.exam], ['سارا', 6, 60, iso(12)]);
  assert.deepEqual(await psql(`select seq from public.bc_targets where job_id = '${id}' order by seq`), '1\n2\n3\n4\n5');
  await person(6, 'approved'); assert.equal(await psql(`select count(*) from public.bc_targets where job_id = '${id}'`), '5', 'a later joiner is NOT added to a running broadcast');
  assert.equal((await rpc('admin_bc_start', { job_id: id })).error, 'not_draft'); assert.equal((await rpc('admin_bc_start', { job_id: '00000000-0000-4000-8000-000000000000' })).error, 'not_found');
  assert.equal(await psql(`select status || ',' || notify_chat || ',' || notify_msg from public.bc_jobs where id = '${id}'`), 'sending,77,88');
  const e = await draft({ status: ['rejected'] }); assert.equal((await rpc('admin_bc_start', { job_id: e })).error, 'empty'); assert.equal(await psql(`select status from public.bc_jobs where id = '${e}'`), 'draft');
});

test('E4 claim: batches never overlap, leases expire, a paused/cancelled job hands out nothing, people who muted after the freeze are skipped', async () => {
  for (let i = 1; i <= 12; i++) await person(i, 'approved');
  const id = await draft(); await rpc('admin_bc_start', { job_id: id });
  const a = await rpc('admin_bc_claim', { job_id: id, n: 5 }), b = await rpc('admin_bc_claim', { job_id: id, n: 5 });
  assert.deepEqual([a.ok, a.rows.length, b.rows.length], [true, 5, 5]); assert.equal(new Set([...a.rows, ...b.rows].map((r) => r.seq)).size, 10, 'no row handed out twice');
  assert.equal(a.rows[0].attempts, 1); assert.ok(a.job.body && a.job.id === id);
  const c = await rpc('admin_bc_claim', { job_id: id, n: 50 }); assert.equal(c.rows.length, 2, 'only the unleased rest');
  assert.equal((await rpc('admin_bc_claim', { job_id: id, n: 5 })).rows.length, 0);
  await psql(`update public.bc_targets set claimed_until = now() - interval '1 second' where job_id = '${id}' and seq <= 3`);
  const d = await rpc('admin_bc_claim', { job_id: id, n: 50 }); assert.deepEqual(d.rows.map((r) => r.seq), [1, 2, 3]); assert.equal(d.rows[0].attempts, 2, 'a re-claimed row counts the attempt');
  await rpc('tg_announce_set', { tg_id: 5012, ok: false }); await psql(`update public.bc_targets set claimed_until = null where job_id = '${id}'`);
  const e = await rpc('admin_bc_claim', { job_id: id, n: 50 }); assert.ok(!e.rows.some((r) => r.tg_id === 5012), 'muted after the freeze → not handed out');
  assert.equal(await psql(`select state || ',' || error from public.bc_targets where job_id = '${id}' and tg_id = 5012`), 'skipped,muted_or_blocked');
  await rpc('admin_bc_set', { job_id: id, op: 'pause' }); const p = await rpc('admin_bc_claim', { job_id: id, n: 5 }); assert.deepEqual([p.ok, p.status, p.rows.length], [false, 'paused', 0]);
  assert.deepEqual([(await rpc('admin_bc_claim', { job_id: '00000000-0000-4000-8000-000000000000' })).status], ['gone']);
});

test('E5 report: results are applied once, counters add up, the blocked are flagged, "release" gives a row back, and ONE call finishes the job', async () => {
  for (let i = 1; i <= 6; i++) await person(i, 'approved');
  const id = await draft(); await rpc('admin_bc_start', { job_id: id }); await rpc('admin_bc_claim', { job_id: id, n: 6 });
  const r1 = await rpc('admin_bc_report', { job_id: id, results: [{ seq: 1, state: 'sent' }, { seq: 2, state: 'sent' }, { seq: 3, state: 'blocked', error: 'Forbidden: bot was blocked' }, { seq: 4, state: 'failed', error: '400 too long' }, { seq: 5, state: 'release' }] });
  assert.deepEqual([r1.ok, r1.left, r1.finished_now, r1.job.sent, r1.job.blocked, r1.job.failed, r1.job.status], [true, 2, false, 2, 1, 1, 'sending']);
  assert.ok(!('body' in r1.job) && !('audience' in r1.job), 'the report is small');
  assert.equal(await psql(`select blocked from public.tg_links where tg_id = 5003`), 't'); assert.equal(await psql(`select blocked from public.tg_links where tg_id = 5001`), 'f');
  assert.equal(await psql(`select claimed_until is null from public.bc_targets where job_id = '${id}' and seq = 5`), 't', 'released');
  const again = await rpc('admin_bc_report', { job_id: id, results: [{ seq: 1, state: 'failed', error: 'late duplicate' }, { seq: 9999, state: 'sent' }, { seq: 5, state: 'weird' }] });
  assert.deepEqual([again.job.sent, again.job.failed, again.left], [2, 1, 2], 'a final row cannot be rewritten; unknown rows and states are ignored');
  const r2 = await rpc('admin_bc_report', { job_id: id, results: [{ seq: 5, state: 'sent' }, { seq: 6, state: 'sent' }] });
  assert.deepEqual([r2.left, r2.finished_now, r2.job.status, r2.job.sent], [0, true, 'done', 4]); assert.ok(await psql(`select finished_at is not null from public.bc_jobs where id = '${id}'`) === 't');
  const r3 = await rpc('admin_bc_report', { job_id: id, results: [] }); assert.deepEqual([r3.finished_now, r3.job.status], [false, 'done'], 'the finish is announced by exactly one call');
  const st = await rpc('admin_bc_status', { job_id: id }); assert.equal(st.errors.length, 2); assert.equal(st.left, 0);
  const other = await draft(); assert.equal((await rpc('admin_bc_report', { job_id: other, results: [{ seq: 1, state: 'sent' }] })).job.status, 'draft', 'a draft is never finished by a report');
});

test('E6 pause / resume / cancel only from the right states; cancel records the time; list, notify and stale work', async () => {
  for (let i = 1; i <= 4; i++) await person(i, 'approved');
  const id = await draft(); assert.equal((await rpc('admin_bc_set', { job_id: id, op: 'pause' })).error, 'wrong_state', 'a draft cannot be paused');
  await rpc('admin_bc_start', { job_id: id });
  assert.equal((await rpc('admin_bc_set', { job_id: id, op: 'resume' })).error, 'wrong_state'); assert.equal((await rpc('admin_bc_set', { job_id: id, op: 'pause' })).status, 'paused');
  assert.equal((await rpc('admin_bc_set', { job_id: id, op: 'pause' })).error, 'wrong_state'); assert.equal((await rpc('admin_bc_set', { job_id: id, op: 'resume' })).status, 'sending'); assert.equal((await rpc('admin_bc_set', { job_id: id, op: 'explode' })).error, 'wrong_state');
  assert.deepEqual(await rpc('admin_bc_stale', { older_than: 30 }), [], 'a job touched just now is not stale');
  await psql(`update public.bc_jobs set updated_at = now() - interval '2 minutes' where id = '${id}'`); assert.deepEqual(await rpc('admin_bc_stale', { older_than: 30 }), [id]);
  await rpc('admin_bc_notify', { job_id: id, chat: 123, msg: 456 }); assert.equal(await psql(`select notify_chat || ',' || notify_msg from public.bc_jobs where id = '${id}'`), '123,456');
  assert.equal((await rpc('admin_bc_set', { job_id: id, op: 'cancel' })).status, 'cancelled'); assert.equal(await psql(`select finished_at is not null from public.bc_jobs where id = '${id}'`), 't');
  assert.equal((await rpc('admin_bc_set', { job_id: id, op: 'resume' })).error, 'wrong_state'); assert.deepEqual(await rpc('admin_bc_stale', { older_than: 30 }), [], 'a cancelled job is never stale');
  const d = await draft(); const l = await rpc('admin_bc_list', { limit: 5 }); assert.equal(l.length, 1, 'drafts are not listed'); assert.equal(l[0].status, 'cancelled'); assert.ok(d);
});

test('E7 purge removes only old finished jobs (and their rows); constraints reject junk', async () => {
  for (let i = 1; i <= 3; i++) await person(i, 'approved');
  const old = await draft(), fresh = await draft(), run = await draft(); await rpc('admin_bc_start', { job_id: old }); await rpc('admin_bc_set', { job_id: old, op: 'cancel' }); await rpc('admin_bc_start', { job_id: run });
  await psql(`update public.bc_jobs set finished_at = now() - interval '100 days' where id = '${old}'`);
  assert.equal((await rpc('admin_bc_purge', {})).deleted, 1); assert.equal(await psql(`select count(*) from public.bc_targets where job_id = '${old}'`), '0', 'targets go with the job');
  assert.equal(await psql(`select count(*) from public.bc_jobs where id in ('${fresh}', '${run}')`), '2');
  await assert.rejects(psql(`insert into public.bc_jobs (created_by, body) values ('x', '')`), /bc_body_len/); await assert.rejects(psql(`insert into public.bc_jobs (created_by, body, status) values ('x', 'y', 'weird')`), /bc_status_chk/);
  await assert.rejects(psql(`insert into public.bc_jobs (created_by, body) values ('x', repeat('ا', 3600))`), /bc_body_len/);
});
