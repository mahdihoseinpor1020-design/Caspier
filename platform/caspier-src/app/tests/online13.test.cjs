/* v13.1 — "Caspier doesn't know → ask the web". Agent.askOnline(): Wikipedia (fa/en) and/or the configured LLM.
   Contract under test: order of sources, fallbacks, labels, privacy (question text only, PII masked), sanitisation of model
   text, offline / disabled / rate-limit / auth behaviour, the key never being readable from the page afterwards. */
const test = require('node:test'), assert = require('node:assert/strict');
const { load, STACK } = require('./harness.cjs');

const WIKI_PAGE = { query: { pages: { 1: { index: 1, title: 'پاریس', extract: 'پاریس پایتخت و پرجمعیت‌ترین شهر فرانسه است و در شمال این کشور و کنار رود سن قرار دارد. این شهر مرکز فرهنگی و اقتصادی اروپا است.' } } } };
const json = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });

function mk(opts = {}) {
  const calls = [];
  const globals = { __CASPIER_TEST_NOLOCK: true, AbortController, fetch: async (u, init) => { calls.push({ u: String(u), init }); return opts.fetch(String(u), init); } };
  const files = STACK.concat(opts.config === false ? [] : ['ai-config.js'], ['agent.js']);
  const w = load(files, { globals });
  if (opts.offline) w.navigator.onLine = false;
  if (opts.onlineAsk === false) w.Settings = { get: k => (k === 'onlineAsk' ? false : undefined) };
  const llm = () => calls.filter(c => /gapgpt/.test(c.u)), wiki = () => calls.filter(c => /wikipedia/.test(c.u));
  return { w, calls, llm, wiki };
}
const okLLM = txt => (u, init) => /gapgpt/.test(u) ? json({ choices: [{ message: { content: txt } }] }) : json(WIKI_PAGE);

test('O1 an open question goes to the LLM first and is labelled «از اینترنت · هوش مصنوعی»', async () => {
  const a = mk({ fetch: okLLM('آسمان آبی است چون نور آبی بیشتر از نور قرمز پراکنده می‌شود.') });
  const r = await a.w.Agent.askOnline('چرا آسمان آبی است؟');
  assert.equal(r.ok, true); assert.equal(r.source, 'llm'); assert.equal(r.label, 'از اینترنت · هوش مصنوعی');
  assert.ok(r.text.includes('پراکنده'));
  assert.equal(a.llm().length, 1); assert.equal(a.wiki().length, 0, 'Wikipedia is not asked when the LLM already answered');
  const c = a.llm()[0];
  assert.equal(c.u, 'https://api.gapgpt.app/v1/chat/completions');
  assert.equal(c.init.method, 'POST'); assert.equal(c.init.credentials, 'omit'); assert.equal(c.init.referrerPolicy, 'no-referrer');
  assert.match(c.init.headers.Authorization, /^Bearer \S{10,}$/);
  const body = JSON.parse(c.init.body);
  assert.equal(body.messages.length, 2); assert.equal(body.messages[0].role, 'system'); assert.equal(body.messages[1].content, 'چرا آسمان آبی است؟');
  assert.ok(body.max_tokens <= 500 && body.temperature <= 0.5);
});

test('O2 an entity question («X چیست؟») goes to Wikipedia first', async () => {
  const a = mk({ fetch: okLLM('x') });
  const r = await a.w.Agent.askOnline('پاریس چیست؟');
  assert.equal(r.ok, true); assert.equal(r.source, 'wikipedia'); assert.equal(r.label, 'از اینترنت · ویکی‌پدیا');
  assert.ok(r.text.includes('فرانسه')); assert.equal(a.llm().length, 0);
});

test('O3 each source hands over to the other; both failing gives an honest note, never an invented answer', async () => {
  const a = mk({ fetch: (u) => /gapgpt/.test(u) ? json({}, 500) : json(WIKI_PAGE) });
  const r = await a.w.Agent.askOnline('چرا پاریس پایتخت شد؟');
  assert.equal(r.ok, true); assert.equal(r.source, 'wikipedia');
  assert.equal(a.llm().length, 1); assert.ok(a.wiki().length >= 1);
  const b = mk({ fetch: () => json({}, 500) });
  const r2 = await b.w.Agent.askOnline('چرا آسمان آبی است؟');
  assert.equal(r2.ok, false); assert.ok(r2.note && r2.note.length > 10);
});

test('O4 rate limit and bad key are reported in plain words', async () => {
  const rl = await mk({ fetch: () => json({}, 429) }).w.Agent.askOnline('چرا آسمان آبی است؟');
  assert.equal(rl.ok, false); assert.ok(rl.note.includes('شلوغ'));
  const au = await mk({ fetch: (u) => /gapgpt/.test(u) ? json({}, 401) : json({ query: { pages: {} } }) }).w.Agent.askOnline('چرا آسمان آبی است؟');
  assert.equal(au.ok, false); assert.ok(au.note.includes('کلید'));
});

test('O5 offline: nothing is sent, the user is told', async () => {
  const a = mk({ offline: true, fetch: okLLM('x') });
  const r = await a.w.Agent.askOnline('چرا آسمان آبی است؟');
  assert.equal(r.ok, false); assert.equal(r.offline, true); assert.equal(a.calls.length, 0);
});

test('O6 the settings switch turns everything off — no request leaves, askOnline resolves null', async () => {
  const a = mk({ onlineAsk: false, fetch: okLLM('x') });
  assert.equal(await a.w.Agent.askOnline('چرا آسمان آبی است؟'), null); assert.equal(a.calls.length, 0);
});

test('O7 without a configured LLM key only Wikipedia is used (even for open questions)', async () => {
  const a = mk({ config: false, fetch: okLLM('x') });
  const r = await a.w.Agent.askOnline('چرا پاریس مهم است؟');
  assert.equal(r.source, 'wikipedia'); assert.equal(a.llm().length, 0);
});

test('O8 privacy: only the question text is sent; e-mails and long digit runs are masked; no learner data', async () => {
  const a = mk({ fetch: okLLM('پاسخ آزمایشی است و فقط برای تست نوشته شد.') });
  await a.w.DEMO.call('/api/session/question', { topic: 'وراثت' });                    // there IS learner state in memory
  await a.w.Agent.askOnline('چرا آسمان آبی است؟ ایمیل من ali.reza@example.com و شماره ۰۹۱۲۳۴۵۶۷۸۹ یا 09123456789');
  const sent = a.llm()[0].init.body;
  assert.ok(!/example\.com/.test(sent) && !/09123456789/.test(sent) && !/۰۹۱۲۳۴۵۶۷۸۹/.test(sent));
  assert.ok(sent.includes('[ایمیل]'));
  const body = JSON.parse(sent);
  assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'temperature']);
  assert.ok(!/وراثت|accuracy|mastery|streak|دقت|تسلط/.test(body.messages[1].content), 'no learner state in the user message');
  assert.ok(body.messages[1].content.length <= 300);
});

test('O9 model text is DATA: markup, links, code, control and bidi-override characters are stripped', async () => {
  const evil = '**نکته:** <img src=x onerror=alert(1)> [کلیک](https://evil.example/x) https://evil.example/y ‮معکوس‬ ```rm -rf``` پاسخ درست این است.\u0000​';
  const a = mk({ fetch: okLLM(evil) });
  const r = await a.w.Agent.askOnline('چرا آسمان آبی است؟');
  assert.equal(r.ok, true);
  assert.ok(!/[<>`*]/.test(r.text) && !/https?:/.test(r.text) && !/[‪-‮\u0000​]/.test(r.text) && !/rm -rf/.test(r.text), r.text);
  assert.ok(r.text.includes('کلیک') && r.text.includes('پاسخ درست'));
  const long = await mk({ fetch: okLLM('الف '.repeat(900)) }).w.Agent.askOnline('چرا آسمان آبی است؟');
  assert.ok(long.text.length <= 1200);
});

test('O10 the key cannot be read from the page after load (config global is removed by the agent)', () => {
  const a = mk({ fetch: okLLM('x') });
  assert.equal(a.w.CaspierOnlineConfig, undefined);
  assert.ok(!/sk-/.test(JSON.stringify(Object.keys(a.w).map(k => { try { return typeof a.w[k] === 'string' ? a.w[k] : ''; } catch (e) { return ''; } }))));
});

test('O11 ask_online is internal: free text can never plan it, and the setting cannot be flipped by the agent', async () => {
  const a = mk({ fetch: okLLM('x') });
  assert.equal(await a.w.Agent.run('چرا آسمان آبی است؟'), null, 'ordinary questions are not agent tasks');
  const t = a.w.Agent.tool && a.w.Agent.tool('ask_online');
  if (t) { assert.equal(t.level, 'L1'); assert.equal(t.run, undefined, 'metadata only'); }
  assert.equal(a.calls.length, 0);
});

test('O12 a caller-supplied abort / network failure resolves to a note, never throws into the UI', async () => {
  const a = mk({ fetch: () => { const e = new Error('Failed to fetch'); e.name = 'TypeError'; return Promise.reject(e); } });
  const r = await a.w.Agent.askOnline('چرا آسمان آبی است؟');
  assert.equal(r.ok, false); assert.ok(typeof r.note === 'string');
});
