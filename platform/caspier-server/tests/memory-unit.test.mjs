// Long-term memory + server chats without SQL (pure): facts extracted from chat, deduplicated, a newer value replacing the older
// one; the chats route keeps working on the key/value fallback, per account, when RUN_THIS_CHATS_IN_SUPABASE.sql is not run.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as W from '../worker/worker.mjs';

test('memory: facts from chat — goal, grade/stream, weak/strong, preference, mood, decision, name', () => {
  const f = (t) => W.lmChatFacts(t).map((x) => x.kind + ':' + x.text);
  assert.deepEqual(f('می‌خوام پزشکی قبول بشم'), ['goal:هدفت: پزشکی.']);
  assert.deepEqual(f('من دوازدهم هستم و رشته‌ام تجربی است'), ['fact:پایه: دوازدهم.', 'fact:رشته: تجربی.']);
  assert.deepEqual(f('تو ژنتیک ضعیفم'), ['struggle:در «ژنتیک» احساس ضعف می‌کنی.']);
  assert.deepEqual(f('فیزیک رو خوب بلدم'), ['strength:«فیزیک» را خوب بلدی یا دوستش داری.']);
  assert.deepEqual(f('کوتاه‌تر بگو'), ['pref:جواب کوتاه و خلاصه را بیشتر دوست داری.']);
  assert.deepEqual(f('استرس دارم برای کنکور'), ['fact:حال و هوا: این روزها استرس امتحان داری.']);
  assert.match(f('تصمیم گرفتم هر روز دو ساعت زیست بخونم.')[0], /^note:تصمیمت:/);
  assert.deepEqual(f('اسمم علیه'), ['fact:اسمت علی است.']);
  assert.deepEqual(f('فتوسنتز چیه؟'), [], 'a plain question is not a fact');
  assert.deepEqual(f('شماره‌ام ۰۹۱۲۳۴۵۶۷۸۹ است'), [], 'no contact data');
});

test('memory: deduplicated; a newer goal / style replaces the older automatic one; student-written items stay', () => {
  let l = [];
  const add = (it) => { l = W.lmMemAdd(l, it, 20).list; };
  add({ kind: 'goal', text: 'هدفت: پزشکی.', source: 'chat' });
  add({ kind: 'goal', text: 'هدفت: پزشکی.', source: 'chat' });
  add({ kind: 'goal', text: 'هدفم مهندسی است', source: 'student' });
  add({ kind: 'goal', text: 'هدفت: داروسازی.', source: 'chat' });
  add({ kind: 'pref', text: 'توضیح ساده و قدم‌به‌قدم را بیشتر دوست داری.', source: 'chat' });
  add({ kind: 'pref', text: 'توضیح کامل و عمیق را بیشتر دوست داری.', source: 'chat' });
  assert.deepEqual(l.map((x) => x.text), ['هدفم مهندسی است', 'هدفت: داروسازی.', 'توضیح کامل و عمیق را بیشتر دوست داری.']);
  const s = W.lmPromptSummary(W.lmProfile(null), null, l);
  assert.match(s, /داروسازی/); assert.ok(s.length <= 560);
});

/* a database WITHOUT the chats SQL (every rpc 404) but with the key/value table */
function noSqlDb() {
  const kv = new Map(), calls = [];
  return { kv, calls,
    async rpc(fn) { calls.push(fn); if (fn === 'rate_hit') return { allowed: true }; throw new W.DbError(fn, 404); },
    async kvGet(k) { return kv.has(k) ? kv.get(k) : null; },
    async kvSet(k, v) { kv.set(k, String(v)); return true; } };
}
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const T1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const readJson = async (req) => JSON.parse(await req.text());
function ctx(db, uid, method, path, body) {
  const url = new URL('https://app.test' + path);
  const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { method, path: url.pathname, url, request, db, s: { user_id: uid }, readJson, limit: async () => {} };
}

test('chats without SQL: kept on the server per account (key/value fallback), isolated, deletable', async () => {
  const db = noSqlDb();
  const put = await W.chatsRoute(ctx(db, A, 'PUT', '/api/chats/' + T1, { kind: 'coach', title: 'میتوز', up: 10, m: [{ r: 'u', t: 'میتوز چیه', at: 1 }, { r: 'a', t: 'تقسیم سلولی', at: 2 }], user_id: B }));
  assert.equal(put.ok, true);
  assert.ok(db.kv.has('chats:' + A) && !db.kv.has('chats:' + B), 'stored under the SESSION account only');
  assert.ok(!db.kv.get('chats:' + A).includes(B), 'a user_id in the body is never stored');
  const a = await W.chatsRoute(ctx(db, A, 'GET', '/api/chats'));
  assert.equal(a.threads.length, 1); assert.equal(a.threads[0].m[1].t, 'تقسیم سلولی');
  const b = await W.chatsRoute(ctx(db, B, 'GET', '/api/chats?user_id=' + A));
  assert.deepEqual(b.threads, [], 'B sees nothing of A');
  assert.equal((await W.chatsRoute(ctx(db, B, 'DELETE', '/api/chats'))).deleted, 0);
  assert.equal((await W.chatsRoute(ctx(db, A, 'GET', '/api/chats'))).threads.length, 1, 'B «delete all» leaves A alone');
  assert.equal((await W.chatsRoute(ctx(db, A, 'DELETE', '/api/chats/' + T1))).deleted, 1);
  assert.equal((await W.chatsRoute(ctx(db, A, 'GET', '/api/chats'))).threads.length, 0);
});

test('chats without SQL and without the key/value table: 503 chats_unavailable (the app keeps its device copy)', async () => {
  const db = noSqlDb(); delete db.kvGet; delete db.kvSet;
  await assert.rejects(W.chatsRoute(ctx(db, A, 'GET', '/api/chats')), (e) => e.status === 503 && e.code === 'chats_unavailable');
});
