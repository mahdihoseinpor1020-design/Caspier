// Infrastructure on the platform: client error reports (scrubbed, deduplicated, counted), engineer-only health,
// usage meter against the REAL infra SQL, AI cache key parity with the bot, default text model.
// Run with the database: tests/run.sh tests/infra.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { aiqNormP, aiqEligibleP, aiqKeyP, infraScrubP, infraClientErrorP, infraQuotaP, infraLimitsP, infraFlushP, infraCountP, DEFAULT_TEXT_MODEL, textModel, INFRA_FA } from '../worker/worker.mjs';
import { startShim, makeHarness, resetDb, setupRoles, psql } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../../..');
let shim, h;
test.before(async () => {
  await setupRoles(); shim = await startShim();
  await psql(fs.readFileSync(path.join(ROOT, 'cloudflare_workers/RUN_THIS_INFRA_IN_SUPABASE.sql'), 'utf8'));
});
test.after(async () => {
  await shim.close();
  /* leave ks_test exactly as tests/run.sh built it (check-all-sql.sh compares its functions with db/ALL.sql) */
  await psql(`drop function if exists public.infra_usage_add(jsonb), public.infra_usage_get(jsonb), public.infra_client_error_add(jsonb), public.infra_admin_stats(jsonb), public.infra_purge(jsonb);
    drop table if exists public.infra_usage, public.infra_client_errors, public.infra_client_error_days;`);
});
test.beforeEach(async () => { await resetDb(); await psql('truncate public.infra_usage, public.infra_client_errors, public.infra_client_error_days;'); h = makeHarness(shim, { ENGINEER_TOKEN: 'e'.repeat(32) }); });

/* the bot's infra.js, loaded on its own: the cache key MUST be the same on both sides (one shared ai_cache) */
function botInfra() {
  const src = fs.readFileSync(path.join(ROOT, 'cloudflare_workers/_work/infra.js'), 'utf8');
  // eslint-disable-next-line no-new-func
  return new Function('constantTimeEqual', 'fetchTimeoutSignal', src + '\nreturn { aiqNorm, aiqEligible, aiqKey };')(() => false, () => undefined);
}

test('X1 the bot and the platform build the SAME cache key (normalisation, eligibility, subject/grade scope)', async () => {
  const B = botInfra();
  for (const q of ['فرق میتوز و میوز در زیست یازدهم چیه؟', 'چرا آسمان آبی است؟', 'قانون دوم نیوتن فیزیک دهم را توضیح بده', 'انرژي فعال‌سازی در شيمی دوازدهم', 'برنامه‌ام برای فردا چیه؟', 'سلام', '۱۲ تا سوال بده از زیست']) {
    assert.equal(aiqNormP(q), B.aiqNorm(q), q);
    assert.equal(aiqEligibleP(q), B.aiqEligible(q), q);
    const n = aiqEligibleP(q);
    if (n) assert.equal(await aiqKeyP(n), await B.aiqKey(n), q);
  }
});

test('X2 default text model is the stable one; AI_MODEL still overrides', () => {
  assert.equal(DEFAULT_TEXT_MODEL, 'gemini-3.6-flash');
  assert.equal(textModel({}), 'gemini-3.6-flash');
  assert.equal(textModel({ AI_MODEL: ' gemini-x ' }), 'gemini-x');
});

test('X3 client errors are scrubbed of anything personal', () => {
  const s = infraScrubP('TypeError at https://caspier-app.x.workers.dev/app?token=abc#frag for ali@example.com phone 0912 345 6789 id ۰۰۱۲۳۴۵۶۷۸ key AIzaSyAAAAAAAAAAAAAAAAAAAAAAAAAAA', 200);
  assert.ok(!/token=|#frag|example\.com|0912|۰۰۱۲|AIza|workers\.dev/.test(s), s);
  assert.match(s, /TypeError/);
  const e = infraClientErrorP({ kind: 'weird', message: 'x'.repeat(500), source: 'https://h.test/a/b/app.js?v=1', line: '42', col: -3, build: 'abc<script>' });
  assert.deepEqual([e.kind, e.message.length <= 200, e.source, e.line, e.col, e.build], ['error', true, 'app.js', 42, 0, 'abcscript']);
});

test('X4 POST /api/client-error: same-origin only, deduplicated per kind, counted for the admin stats', async () => {
  const err = { kind: 'error', message: 'Cannot read properties of undefined (reading "x") user 09121234567', source: 'https://app.test/?s=1', line: 7, col: 3, build: 'b1' };
  const bad = await h.call('POST', '/api/client-error', { body: err, origin: 'https://evil.test' });
  assert.equal(bad.status, 403);
  for (let i = 0; i < 3; i++) assert.equal((await h.call('POST', '/api/client-error', { body: err })).status, 202);
  const rows = JSON.parse(await psql("select coalesce(json_agg(e), '[]') from public.infra_client_errors e"));
  assert.equal(rows.length, 1); assert.equal(rows[0].total, 3);
  assert.ok(!/0912/.test(rows[0].message), rows[0].message);
  assert.equal(h.logs.filter((l) => l.includes('"client_error"')).length, 1, 'one log line per kind per 10 minutes');
  const st = JSON.parse(await psql("select public.infra_admin_stats('{}')"));
  assert.equal(st.client_errors_today, 3); assert.equal(st.client_error_kinds, 1);
  assert.equal(st.top_client_errors[0].n, 3);
});

test('X5 /api/health: infra details only with the engineer token', async () => {
  const plain = await h.call('GET', '/api/health');
  assert.equal(plain.status, 200); assert.equal(plain.body.infra, undefined);
  const wrong = await h.call('GET', '/api/health', { headers: { 'x-caspier-engineer': 'nope' } });
  assert.equal(wrong.body.infra, undefined);
  const eng = await h.call('GET', '/api/health', { headers: { 'x-caspier-engineer': 'e'.repeat(32) } });
  assert.equal(eng.body.infra.defaultTextModel, 'gemini-3.6-flash');
  assert.equal(eng.body.infra.usageSource, 'rpc');
  assert.ok(eng.body.infra.quota.used.db_bytes > 0, 'real database size from the infra SQL');
});

test('X6 usage meter flushes into infra_usage; the quota guard pauses AI with a friendly message', async () => {
  infraCountP('app.req', 7); infraCountP('app.ai', 2);
  const io = { rpc: async (fn, p) => { const r = await fetch(shim.url + '/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: 'sb_secret_test', 'content-type': 'application/json' }, body: JSON.stringify({ p }) }); if (!r.ok) throw new Error('db_' + fn + '_' + r.status); return r.json(); } };
  const r = await infraFlushP(io, true);
  assert.equal(r.via, 'rpc');
  const n = await psql("select n from public.infra_usage where metric='app.req'");
  assert.ok(Number(n) >= 7);
  const q = infraQuotaP({ metrics: { 'app.ai': 1500 } }, infraLimitsP({}));
  assert.equal(q.degrade.ai, true);
  const busy = makeHarness(shim, { INFRA_AI_DAILY: '10' });
  infraCountP('app.ai', 50);   /* counts not flushed yet count too */
  const a = await busy.call('POST', '/api/ai/chat', { body: { messages: [{ role: 'user', content: 'سؤال درباره فتوسنتز چیست ' + Date.now() }] } });
  assert.deepEqual([a.status, a.body.error], [503, 'ai_busy']);
  assert.equal(a.body.message, INFRA_FA.ai_busy);
  assert.equal(busy.aiCalls.length, 0);
});
