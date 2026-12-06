// Per-account isolation end-to-end against a REAL local PostgreSQL (live bot schema + platform + learning + RUN_THIS_CHATS_IN_SUPABASE.sql).
// Run with tests/run.sh tests/isolation.test.mjs   (tests/run.sh adds it to the CI database run on its own)
// What must hold: two admitted students signed in through the Mini App can never read, change or delete each other's chats, learner
// state, profile name, panel or guide progress — even when the request names the other account; deleting an account deletes its chats.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { psql, startShim, makeHarness, setupRoles } from './helpers.mjs';
import { TG_ENV, initData, makeFakeTelegram } from './tg-helpers.mjs';

const A = 740001, B = 740002;
let shim, h;
async function signIn(id) { const r = await h.call('POST', '/api/auth/tg/webapp', { body: { initData: initData({ id }) } }); return { cookie: r.cookie, csrf: r.body.csrf, owner: r.body.owner, r }; }
const get = (s, p) => h.call('GET', p, { cookie: s.cookie });
const send = (s, m, p, body) => h.call(m, p, { cookie: s.cookie, csrf: s.csrf, body });
const uidOf = async (tg) => psql(`select user_id from public.tg_links where tg_id = ${tg}`);
const T = () => crypto.randomUUID();

test.before(async () => {
  await setupRoles(); shim = await startShim();
  await psql(`truncate public.casper_members cascade; delete from public.casper_kv where key = 'main_app_release_mode';
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.tg_links, public.panels restart identity cascade;
    insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage) values
      ('${A}', 'verified', now() - interval '9 days', now(), true, 'admitted'),
      ('${B}', 'verified', now() - interval '8 days', now(), true, 'admitted');`);
  h = makeHarness(shim, { ...TG_ENV, CASPIER_LEGACY_STANDALONE: '' }, { fetch: makeFakeTelegram().fetch });
});
test.after(async () => { await shim.close(); });

test('ISO1 chats: A\'s conversations are invisible to B; B cannot overwrite or delete them even with A\'s thread id or user id', async () => {
  const a = await signIn(A), b = await signIn(B);
  assert.equal(a.r.status, 200, a.r.text); assert.equal(b.r.status, 200, b.r.text);
  assert.notEqual(a.owner, b.owner, 'two accounts, two owner tags');
  const id = T();
  const put = await send(a, 'PUT', '/api/chats/' + id, { kind: 'coach', title: 'میتوز', at: 1, up: 2, m: [{ r: 'u', t: 'میتوز چیه؟', at: 1 }, { r: 'a', t: 'تقسیم سلولی…', at: 2 }], user_id: await uidOf(B) });
  assert.equal(put.status, 200, put.text);
  assert.equal((await send(a, 'PUT', '/api/chats/' + T(), { m: [] })).status, 200);
  assert.equal((await h.call('PUT', '/api/chats/' + T(), { cookie: a.cookie, body: { m: [] } })).status, 403, 'a write without the CSRF token is refused');
  assert.equal((await h.call('GET', '/api/chats')).status, 401, 'no session, no chats');
  const bl = await get(b, '/api/chats?user_id=' + (await uidOf(A)));
  assert.equal(bl.status, 200, bl.text); assert.deepEqual(bl.body.threads, [], 'B lists nothing of A');
  assert.equal((await send(b, 'DELETE', '/api/chats/' + id)).body.deleted, 0, 'B cannot delete A\'s thread');
  assert.equal((await send(b, 'PUT', '/api/chats/' + id, { title: 'hijack', m: [{ r: 'u', t: 'x' }] })).status, 200);
  const al = await get(a, '/api/chats');
  const mine = al.body.threads.find((t) => t.id === id);
  assert.equal(mine.title, 'میتوز', 'B writing the same thread id made B\'s own thread, not A\'s');
  assert.equal(mine.m.length, 2);
  assert.equal(Number(await psql(`select count(*) from public.app_chats where user_id = '${await uidOf(A)}'`)), 2);
  assert.equal((await send(b, 'DELETE', '/api/chats')).body.deleted, 1, 'B «delete all» removes only B\'s');
  assert.equal((await get(a, '/api/chats')).body.threads.length, 2);
  assert.equal((await send(a, 'DELETE', '/api/chats/' + id)).body.deleted, 1, 'A deletes one');
  assert.equal((await get(a, '/api/chats')).body.threads.length, 1);
});

test('ISO2 learner state, profile name, panel and guide progress stay per account', async () => {
  const a = await signIn(A), b = await signIn(B);
  assert.equal((await send(a, 'POST', '/api/learn/profile/name', { name: 'آرش' })).status, 200);
  assert.equal((await send(a, 'POST', '/api/learn/ui', { tourDone: 'home' })).status, 200);
  const as = await get(a, '/api/learn/state'), bs = await get(b, '/api/learn/state');
  assert.equal(as.body.state.name, 'آرش'); assert.notEqual(bs.body.state.name, 'آرش', 'B never sees A\'s name');
  assert.deepEqual((await get(a, '/api/learn/ui')).body.ui.tour.done, ['home']);
  assert.deepEqual((await get(b, '/api/learn/ui')).body.ui.tour.done, [], 'A\'s guide progress is not B\'s');
  assert.equal((await send(a, 'POST', '/api/learn/ui', { tourReset: true })).status, 200);
  assert.deepEqual((await get(a, '/api/learn/ui')).body.ui.tour.done, [], '«replay guide» clears it');
  const pa = await send(a, 'PUT', '/api/panel', { doc: { goal: { v: 90, at: Date.now() } } });
  assert.equal(pa.status, 200, pa.text);
  const pb = await get(b, '/api/panel');
  assert.equal(pb.status, 200); assert.notEqual(pb.body.owner, pa.body.owner);
  assert.ok(!pb.body.doc || !pb.body.doc.goal || pb.body.doc.goal.v !== 90, 'B\'s panel is not A\'s');
  const am = await get(a, '/api/me'), bm = await get(b, '/api/me');
  assert.notEqual(am.body.owner, bm.body.owner);
  /* A's cookie with B's id anywhere in the request still answers about A */
  const cross = await h.call('GET', '/api/learn/state?user_id=' + (await uidOf(B)), { cookie: a.cookie });
  assert.equal(cross.body.state.name, 'آرش');
});

test('ISO3 deleting an account deletes its chats; the other account keeps everything', async () => {
  const a = await signIn(A), b = await signIn(B);
  await send(a, 'PUT', '/api/chats/' + T(), { m: [{ r: 'u', t: 'a' }] });
  await send(b, 'PUT', '/api/chats/' + T(), { m: [{ r: 'u', t: 'b' }] });
  const ua = await uidOf(A), ub = await uidOf(B);
  const del = await send(a, 'POST', '/api/account/delete', { confirm: 'DELETE' });
  assert.equal(del.status, 200, del.text);
  assert.equal(Number(await psql(`select count(*) from public.app_chats where user_id = '${ua}'`)), 0);
  assert.equal(Number(await psql(`select count(*) from public.app_chats where user_id = '${ub}'`)), 1);
});

test('ISO4 the chats table is locked: RLS on, nothing for anon/authenticated, functions for service_role only', async () => {
  const r = await psql(`select c.relrowsecurity, has_table_privilege('anon','public.app_chats','select'), has_table_privilege('authenticated','public.app_chats','select'),
    has_function_privilege('anon','public.chats_list(jsonb)','execute'), has_function_privilege('authenticated','public.chats_put(jsonb)','execute'),
    has_function_privilege('service_role','public.chats_delete(jsonb)','execute') from pg_class c where c.oid = 'public.app_chats'::regclass`);
  assert.equal(r, 't|f|f|f|f|t');
});
