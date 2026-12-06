// Fair AI scheduling + shared-address rate limits (parts/63-sched.mjs, parts/61-guard.mjs).  node --test tests/sched-unit.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict';
import { createApp } from '../worker/worker.mjs';
import * as W from '../worker/worker.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('SCH1 per-student cap and round-robin: a busy student never starves the next one', async () => {
  const S = W.createAiSched({ global: 2, perUser: 2, waitMs: 2000 });
  const a1 = await S.acquire('a'), a2 = await S.acquire('a');
  const order = [];
  const p3 = S.acquire('a').then((r) => { order.push('a'); return r; });
  const pb = S.acquire('b').then((r) => { order.push('b'); return r; });
  a1(); await sleep(5);
  assert.deepEqual(order, ['a'], 'first in line (a) gets the freed slot');
  a2(); await sleep(5);
  assert.deepEqual(order, ['a', 'b']);
  (await p3)(); (await pb)();
  assert.equal(S.active, 0);
});

test('SCH2 waiting too long → friendly 429 ai_queue with retryAfter; background yields to students', async () => {
  const S = W.createAiSched({ global: 1, perUser: 1, waitMs: 30, bgReserve: 0 });
  const r = await S.acquire('a');
  await assert.rejects(S.acquire('b'), (e) => e.status === 429 && e.code === 'ai_queue' && /صف/.test(e.extra.message) && e.extra.retryAfter > 0);
  assert.equal(S.tryBackground(), null, 'no free slot: background skips');
  r(); const bg = S.tryBackground(); assert.ok(bg); bg();
  const S2 = W.createAiSched({ global: 8, bgReserve: 3 });
  const held = []; for (let i = 0; i < 5; i++) held.push(await S2.acquire('u' + i));
  assert.equal(S2.tryBackground(), null, 'reserve kept for students');
  held.forEach((x) => x());
});

test('SCH3 many signed-in students behind ONE address are not rate limited together; a guest flood still is', async () => {
  const app = createApp({ log: () => {} });
  const env = {};
  let limited = 0;
  for (let u = 0; u < 40; u++) for (let i = 0; i < 25; i++) {
    const r = await app.fetch(new Request('https://app.test/api/config', { headers: { 'cf-connecting-ip': '5.200.1.1', cookie: '__Host-sid=' + ('student' + u).padEnd(43, 'x') } }), env);
    if (r.status === 429) limited++;
  }
  assert.equal(limited, 0, '1000 requests/min from 40 students on one address');
  let last;
  for (let i = 0; i < 620; i++) last = await app.fetch(new Request('https://app.test/api/config', { headers: { 'cf-connecting-ip': '5.200.9.9' } }), env);
  assert.equal(last.status, 429, 'no session: the per-address limit stays');
  let one;
  for (let i = 0; i < 260; i++) one = await app.fetch(new Request('https://app.test/api/config', { headers: { 'cf-connecting-ip': '5.200.7.7', cookie: '__Host-sid=' + 'onebusy'.padEnd(43, 'y') } }), env);
  assert.equal(one.status, 429, 'one session hammering is still limited');
});
