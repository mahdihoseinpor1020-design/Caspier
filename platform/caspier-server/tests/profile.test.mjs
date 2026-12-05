// «پروندهٔ من» on the platform against a local PostgreSQL (live bot schema + platform + learning). Run: tests/run.sh tests/profile.test.mjs
// Holds: the gate (401/403); onboarding works BEFORE the profile SQL (learn_state fallback) and after it (student_profile, migrated);
// grade/stream filter the practice scope and the chapter list; memory add/fix/delete/clear + privacy; the coach reads the profile.
// The profile SQL objects are dropped again at the end (check-all-sql compares this database with the numbered files).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { psql, startShim, makeHarness, setupRoles } from './helpers.mjs';
import { TG_ENV, initData, makeFakeTelegram } from './tg-helpers.mjs';

const A = 740001, B = 740002;
const SQL = new URL('../../../cloudflare_workers/RUN_THIS_PROFILE_IN_SUPABASE.sql', import.meta.url);
let shim, h, chats = [];
async function fakeFetch(url, init) {
  if (String(url).startsWith('https://generativelanguage.googleapis.com/')) {
    chats.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'پاسخ تستی کاسپیر.' }] } }] }), { status: 200 });
  }
  return makeFakeTelegram().fetch(url, init);
}
async function signIn(id) { const r = await h.call('POST', '/api/auth/tg/webapp', { body: { initData: initData({ id }) } }); return { cookie: r.cookie, csrf: r.body.csrf }; }
const get = (s, p) => h.call('GET', p, { cookie: s.cookie });
const post = (s, p, body) => h.call('POST', p, { cookie: s.cookie, csrf: s.csrf, body });
const dropProfileSql = () => psql(`drop function if exists public.student_memory_json(uuid, int), public.student_profile_get(jsonb), public.student_profile_put(jsonb), public.student_profile_erase(jsonb),
  public.student_memory_add(jsonb), public.student_memory_update(jsonb), public.student_memory_delete(jsonb), public.student_memory_clear(jsonb),
  public.student_nightly_claim(jsonb), public.student_nightly_commit(jsonb), public.student_nightly_stats(jsonb);
  drop table if exists public.student_memory, public.student_profile, public.student_nightly_runs;`);

test.before(async () => {
  await setupRoles(); shim = await startShim(); await dropProfileSql();
  await psql(`truncate public.casper_members cascade; delete from public.casper_kv where key = 'main_app_release_mode';
    truncate public.users, public.sessions, public.rate_counters, public.ai_cache, public.tg_links, public.panels restart identity cascade;
    insert into public.casper_members (telegram_user_id, status, verified_at, invite_at, app_access_granted, screening_stage) values
      ('${A}', 'verified', now() - interval '3 days', now(), true, 'admitted'),
      ('${B}', 'verified', now() - interval '3 days', null, false, 'under_review');`);
  h = makeHarness(shim, { ...TG_ENV, CASPIER_LEGACY_STANDALONE: '', AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key', AI_API_KEY: '' }, { fetch: fakeFetch });
});
test.after(async () => { await dropProfileSql(); await shim.close(); });

test('PF1 gate: guests 401, members without live access 403', async () => {
  assert.equal((await h.call('GET', '/api/profile')).status, 401);
  const b = await signIn(B);
  assert.equal((await get(b, '/api/profile')).status, 403);
  assert.equal((await post(b, '/api/profile/onboarding', { grade: 10, stream: 'riazi' })).status, 403);
});

test('PF2 before the SQL: onboarding asked, saved in learn_state, scope filters practice topics and the chapter list', async () => {
  const a = await signIn(A);
  let r = await get(a, '/api/profile');
  assert.equal(r.status, 200);
  assert.equal(r.body.sql, false);
  assert.equal(r.body.needsOnboarding, true);
  assert.equal((await post(a, '/api/profile/onboarding', { grade: 14, stream: 'riazi' })).status, 400);
  assert.equal((await post(a, '/api/profile/onboarding', { grade: 10 })).status, 400, 'grade AND stream');
  r = await post(a, '/api/profile/onboarding', { grade: 11, stream: 'riazi', target: 'konkur' });
  assert.equal(r.status, 200);
  assert.equal(r.body.label, 'پایهٔ یازدهم · ریاضی · کنکور');
  r = await get(a, '/api/profile');
  assert.equal(r.body.needsOnboarding, false);
  assert.ok(Date.parse(r.body.profile.examDateISO) > Date.now(), 'default exam date in the future');
  const st = await get(a, '/api/learn/state');
  assert.equal(st.body.state.subject, 'کنکور ریاضی');
  assert.ok(st.body.allTopics.length > 0);
  assert.ok(st.body.allTopics.every((t) => ['physics', 'chemistry', 'math'].includes(t.subject) && t.grade <= 11), 'riazi, grades 10–11');
  assert.ok(!st.body.allTopics.some((t) => t.subject === 'math' && t.grade === 11), 'tajrobi math 2 is not riazi');
  assert.deepEqual(Object.keys(st.body.subjects).sort(), ['chemistry', 'math', 'physics']);
  // memory (fallback store) — add, duplicate, fix, delete
  r = await post(a, '/api/profile/memory', { text: 'شب‌ها بهتر درس می‌خونم', kind: 'habit' });
  assert.equal(r.status, 200);
  assert.equal((await post(a, '/api/profile/memory', { text: 'شب‌ها  بهتر درس می‌خونم.' })).body.duplicate, true);
  assert.equal((await post(a, '/api/profile/memory', { text: 'x' })).status, 400);
  let mem = (await get(a, '/api/profile')).body.memory;
  assert.equal(mem.length, 1);
  assert.equal((await post(a, '/api/profile/memory/update', { id: mem[0].id, text: 'عصرها بهتر درس می‌خونم' })).status, 200);
  assert.equal((await get(a, '/api/profile')).body.memory[0].text, 'عصرها بهتر درس می‌خونم');
  assert.equal((await post(a, '/api/profile/memory/delete', { id: mem[0].id })).status, 200);
  assert.equal((await get(a, '/api/profile')).body.memory.length, 0);
});

test('PF3 with the SQL: the choice made before is kept, updates + memory go to student_profile/student_memory, the coach reads them, erase wipes', async () => {
  await psql(fs.readFileSync(SQL, 'utf8'));
  h = makeHarness(shim, { ...TG_ENV, CASPIER_LEGACY_STANDALONE: '', AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key', AI_API_KEY: '' }, { fetch: fakeFetch });   /* a fresh isolate (the "SQL missing" memo lasts a minute) */
  const a = await signIn(A);
  let r = await get(a, '/api/profile');
  assert.equal(r.body.sql, true);
  assert.equal(r.body.profile.stream, 'riazi', 'migrated from the learn_state copy');
  r = await post(a, '/api/profile/update', { grade: 12, stream: 'tajrobi', prefs: { style: 'simple' } });
  assert.equal(r.status, 200);
  assert.equal(await psql(`select profile->>'stream' from public.student_profile`), 'tajrobi');
  assert.equal((await post(a, '/api/profile/update', { prefs: { style: 'loud' } })).status, 400);
  await post(a, '/api/profile/memory', { text: 'ژنتیک رو سخت می‌فهمم', kind: 'struggle' });
  assert.equal(await psql(`select count(*) from public.student_memory where source='student'`), '1');
  chats = [];
  r = await post(a, '/api/learn/coach', { mode: 'ask', message: 'من تو ژنتیک مشکل دارم، یه نکته بگو' });
  assert.equal(r.status, 200);
  const sys = JSON.stringify(chats.at(-1));
  assert.match(sys, /پایهٔ دوازدهم · تجربی/);
  assert.match(sys, /ساده و قدم‌به‌قدم/);
  assert.match(sys, /ژنتیک رو سخت می‌فهمم/);
  assert.doesNotMatch(sys, /740001/);
  assert.equal(await psql(`select count(*) from public.student_memory where source='chat'`), '1', 'a fact said in chat becomes a visible note');
  assert.equal((await get(a, '/api/profile/admin/nightly')).status, 403);
  assert.equal((await post(a, '/api/profile/memory/clear', {})).status, 200);
  assert.equal(await psql(`select count(*) from public.student_memory`), '0');
  assert.equal((await post(a, '/api/profile/erase', {})).status, 200);
  assert.equal(await psql(`select count(*) from public.student_profile`), '0');
  assert.equal((await get(a, '/api/profile')).body.needsOnboarding, true);
});
