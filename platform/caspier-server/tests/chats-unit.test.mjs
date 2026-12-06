// Conversations on the server (parts/64-chats.mjs), pure: the route always uses the SESSION's user id, never one from the request,
// cleans what it stores, paginates, and degrades to 503 chats_unavailable before RUN_THIS_CHATS_IN_SUPABASE.sql is run.
// Runs inside tests/unit.test.mjs (imported there) so CI picks it up with the other pure tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as W from '../worker/worker.mjs';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const T1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
/* a fake database that behaves like the SQL: rows keyed by (user_id, id) */
function fakeDb() {
  const rows = new Map(), calls = [];
  const k = (u, id) => u + '|' + id;
  return {
    rows, calls,
    async rpc(fn, p) {
      calls.push([fn, p]);
      if (fn === 'rate_hit') return { allowed: true };
      if (fn === 'chats_put') { rows.set(k(p.user_id, p.id), { ...p }); return { ok: true, n: p.m.length }; }
      if (fn === 'chats_list') {
        const all = [...rows.values()].filter((r) => r.user_id === p.user_id && (!p.before || r.up < p.before)).sort((a, b) => b.up - a.up);
        const page = all.slice(0, p.limit);
        return { threads: page, next: all.length > p.limit ? page[page.length - 1].up : null };
      }
      if (fn === 'chats_delete') {
        let d = 0; for (const [key, r] of rows) if (r.user_id === p.user_id && (!p.id || r.id === p.id)) { rows.delete(key); d++; }
        return { ok: true, deleted: d };
      }
      throw new Error('unexpected ' + fn);
    },
  };
}
const limit = async () => {};
const readJson = async (req) => JSON.parse(await req.text());
function ctx(db, uid, method, path, body) {
  const url = new URL('https://app.test' + path);
  const request = new Request(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { method, path: url.pathname, url, request, db, s: { user_id: uid }, readJson, limit };
}

test('chats: user A cannot list, overwrite or delete user B\'s chats, whatever the request says', async () => {
  const db = fakeDb();
  await W.chatsRoute(ctx(db, A, 'PUT', '/api/chats/' + T1, { title: 'فتوسنتز', at: 5, up: 10, m: [{ r: 'u', t: 'سلام', at: 1 }], user_id: B }));
  assert.equal(db.calls.at(-1)[1].user_id, A, 'a user_id in the body is ignored: the session decides');
  const bList = await W.chatsRoute(ctx(db, B, 'GET', '/api/chats?user_id=' + A));
  assert.deepEqual(bList.threads, [], 'B sees nothing of A');
  const bDel = await W.chatsRoute(ctx(db, B, 'DELETE', '/api/chats/' + T1));
  assert.equal(bDel.deleted, 0, 'B deleting A\'s thread id deletes nothing');
  await W.chatsRoute(ctx(db, B, 'PUT', '/api/chats/' + T1, { title: 'B', m: [{ r: 'u', t: 'mine' }] }));
  const aList = await W.chatsRoute(ctx(db, A, 'GET', '/api/chats'));
  assert.equal(aList.threads.length, 1); assert.equal(aList.threads[0].title, 'فتوسنتز', 'the same thread id in B\'s account is a different thread');
  await W.chatsRoute(ctx(db, B, 'DELETE', '/api/chats'));
  assert.equal((await W.chatsRoute(ctx(db, A, 'GET', '/api/chats'))).threads.length, 1, 'B «delete all» leaves A alone');
  for (const [fn, p] of db.calls) if (fn.startsWith('chats_')) assert.ok(p.user_id === A || p.user_id === B, fn + ' always carries a session user id');
});

test('chats: stored compact (plain text, ≤ 80 messages × 1600 chars, title ≤ 60), bad ids refused, pagination', async () => {
  const db = fakeDb();
  const m = Array.from({ length: 120 }, (_, i) => ({ r: i % 2 ? 'a' : 'u', t: 'x'.repeat(3000), at: i, audio: 'AAAA', extra: 1 }));
  await W.chatsRoute(ctx(db, A, 'PUT', '/api/chats/' + T1, { title: 't'.repeat(200), m, kind: 'evil' }));
  const row = [...db.rows.values()][0];
  assert.equal(row.m.length, 80); assert.equal(row.m[0].t.length, 1600); assert.equal(row.title.length, 60); assert.equal(row.kind, 'coach');
  assert.ok(!('audio' in row.m[0]) && !('extra' in row.m[0]), 'only r/t/at/s are kept (never audio)');
  await assert.rejects(W.chatsRoute(ctx(db, A, 'PUT', '/api/chats/not-a-uuid', { m: [] })), (e) => e.status === 400);
  await assert.rejects(W.chatsRoute(ctx(db, A, 'PUT', '/api/chats/' + T1, { m: 'nope' })), (e) => e.status === 400);
  for (let i = 0; i < 25; i++) await W.chatsRoute(ctx(db, A, 'PUT', '/api/chats/' + `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, { up: 100 + i, m: [{ r: 'u', t: 'q' + i }] }));
  const p1 = await W.chatsRoute(ctx(db, A, 'GET', '/api/chats?limit=10'));
  assert.equal(p1.threads.length, 10); assert.ok(p1.next);
  const p2 = await W.chatsRoute(ctx(db, A, 'GET', '/api/chats?limit=10&before=' + p1.next));
  assert.equal(p2.threads.length, 10); assert.ok(p2.threads[0].up < p1.threads[9].up);
  const big = await W.chatsRoute(ctx(db, A, 'GET', '/api/chats?limit=999'));
  assert.equal(big.threads.length, W.CHAT_LIM.page, 'page size is capped');
});

test('chats: before the SQL is run every route answers 503 chats_unavailable (the app keeps chats on the device)', async () => {
  const db = { async rpc(fn) { if (fn === 'rate_hit') return { allowed: true }; throw new W.DbError(fn, 404); } };   /* what makeDb throws for a missing function */
  for (const [m, p, b] of [['GET', '/api/chats'], ['PUT', '/api/chats/' + T1, { m: [{ r: 'u', t: 'x' }] }], ['DELETE', '/api/chats/' + T1], ['DELETE', '/api/chats']])
    await assert.rejects(W.chatsRoute(ctx(db, A, m, p, b)), (e) => e.status === 503 && e.code === 'chats_unavailable', m + ' ' + p);
  await assert.rejects(W.chatsRoute(ctx(db, '', 'GET', '/api/chats')), (e) => e.status === 401);
  assert.equal(await W.chatsRoute(ctx(db, A, 'GET', '/api/learn/home')), undefined, 'not a chats route');
});

test('chats: the tutor and counselor chats in the app are kept in the account through ChatSync (restore latest, save every turn)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../caspier-src/app/modules/tutor.js', import.meta.url), 'utf8');
  assert.match(src, /KIND = \{ tutor: 'tutor', counsel: 'counselor' \}/);
  assert.match(src, /cs\.latest\(KIND\[mode\]\)/);
  assert.match(src, /cs\.put\(KIND\[mode\], S\.tid\[mode\]/);
  assert.ok((src.match(/saveChat\(/g) || []).length >= 5, 'user turns, answers and photo turns are all saved');
  assert.match(src, /m\.crisis/, 'crisis replies are not sent to the server copy');
  const built = readFileSync(new URL('../../caspier-src/src/caspierHtml.js', import.meta.url), 'utf8');
  assert.ok(built.includes('cs.put(KIND[mode]'), 'the built app carries the wiring');
});
