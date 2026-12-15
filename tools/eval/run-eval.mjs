#!/usr/bin/env node
// AI answer-quality eval for کاسپیر: asks the LIVE learning platform's AI ~200 grade 10-12 reference questions
// (tools/eval/questions.tsv) and scores how many of each question's key facts the answer covers.
//
// questions.tsv: one question per line, TAB-separated: subject, grade, question, facts.
//   facts:  key facts separated by " ; ".  A fact is covered when ALL its parts (" & ") appear in the answer;
//           a part is covered when ANY of its alternatives ("|") appears.
//   Matching ignores spaces, zero-width non-joiners, diacritics, Arabic «ي/ك/ة/أ», Persian/Arabic digits and case.
//   A purely Latin alternative (e.g. "went") must be a whole word; "*ing" matches any word ending in "ing".
//   The facts are written from well-established curriculum knowledge, never copied from a textbook.
//
// Usage:
//   node tools/eval/run-eval.mjs --self-test                 validate the question set + the scorer (no network)
//   CASPIER_EVAL_SESSION=<__Host-sid of an approved test account> \
//   node tools/eval/run-eval.mjs [--url https://…] [--subject math] [--grade 12] [--limit 40] [--offset 0]
//                                [--delay 21000] [--min-score 0.6] [--out tools/eval/out]
//   The session cookie is read only from the environment and never printed.
//   Pace: the platform allows ~30 AI calls per 10 minutes per address, so the default delay is 21 s between calls.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SUBJECTS = ['biology', 'chemistry', 'physics', 'math', 'persian_lit', 'arabic', 'religion', 'geology', 'english'];

/* ------------------------------------------------------------------ question set */
export function loadQuestions(file = path.join(HERE, 'questions.tsv')) {
  const out = [];
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (!line.trim() || line.startsWith('#')) return;
    const cols = line.split('\t');
    if (cols.length !== 4) throw new Error(`questions.tsv:${i + 1}: expected 4 tab-separated columns, got ${cols.length}`);
    const [subject, grade, q, facts] = cols.map((c) => c.trim());
    const n = out.filter((x) => x.subject === subject).length + 1;
    out.push({
      id: `${subject}-${String(n).padStart(2, '0')}`, line: i + 1, subject, grade: Number(grade), q,
      facts: facts.split(' ; ').map((f) => f.trim()).filter(Boolean)
        .map((f) => ({ label: f, parts: f.split(' & ').map((p) => p.split('|').map((a) => a.trim()).filter(Boolean)) })),
    });
  });
  return out;
}

/* ------------------------------------------------------------------ normalization + scoring */
const DIGITS = { '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };
export function base(s) {
  return String(s || '')
    .replace(/[۰-۹٠-٩]/g, (d) => DIGITS[d])
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/ة/g, 'ه').replace(/[أإٱ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ئ/g, 'ی')
    .replace(/٫/g, '.').replace(/[−–—]/g, '-').replace(/×/g, '*')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')          // diacritics, superscript alef, tatweel
    .toLowerCase();
}
export const compact = (s) => base(s).replace(/[\s\u200c\u200d\u200e\u200f]+/g, '');
const spaced = (s) => ' ' + base(s).replace(/[\u200c\u200d\u200e\u200f]/g, ' ') + ' ';
const LATIN_WORD = /^[a-z' ]+$/i;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function altHit(alt, ans) {
  const a = base(alt).trim();
  if (/^\*[a-z]+$/.test(a)) return new RegExp('[a-z]+' + esc(a.slice(1)) + '\\b').test(ans.sp);
  if (LATIN_WORD.test(a)) return new RegExp('(^|[^a-z])' + esc(a).replace(/ /g, '\\s+') + '([^a-z]|$)').test(ans.sp);
  return ans.cp.includes(compact(alt));
}
export function scoreAnswer(q, answer) {
  const ans = { cp: compact(answer), sp: spaced(answer) };
  const facts = q.facts.map((f) => ({ fact: f.label, hit: f.parts.every((alts) => alts.some((a) => altHit(a, ans))) }));
  const covered = facts.filter((f) => f.hit).length;
  return { score: facts.length ? covered / facts.length : 0, covered, total: facts.length, facts };
}

/* ------------------------------------------------------------------ self-test (no network) */
function selfTest() {
  const qs = loadQuestions();
  const fail = (m) => { console.error('self-test FAIL: ' + m); process.exitCode = 1; };
  if (qs.length < 190) fail(`only ${qs.length} questions`);
  for (const s of SUBJECTS) { const n = qs.filter((q) => q.subject === s).length; if (n < 20) fail(`${s}: only ${n} questions`); }
  for (const q of qs) {
    if (!SUBJECTS.includes(q.subject)) fail(`line ${q.line}: unknown subject ${q.subject}`);
    if (![10, 11, 12].includes(q.grade)) fail(`line ${q.line}: grade ${q.grade}`);
    if (q.facts.length < 2) fail(`line ${q.line}: needs at least 2 key facts`);
    const perfect = q.facts.map((f) => f.parts.map((alts) => alts[0].replace(/^\*/, 'x')).join(' ')).join(' . ');
    const r = scoreAnswer(q, perfect);
    if (r.score !== 1) fail(`line ${q.line}: an answer with every first alternative scores ${r.score} (${r.facts.filter((f) => !f.hit).map((f) => f.fact).join(', ')})`);
    if (scoreAnswer(q, 'نمی‌دونم').score > 0.34) fail(`line ${q.line}: an empty answer scores too high`);
  }
  const ids = new Set(qs.map((q) => q.id)); if (ids.size !== qs.length) fail('duplicate ids');
  // normalization: Arabic letters, ZWNJ / spaces, Persian digits, whole Latin words
  const t = { facts: [{ label: 'x', parts: [['نیمه‌عمر']] }, { label: 'y', parts: [['5050']] }, { label: 'z', parts: [['an']] }, { label: 'w', parts: [['*ing']] }] };
  const r1 = scoreAnswer(t, 'نيمه عمر يعني ... مجموع ۵۰۵۰ است. use an apple, playing');
  if (r1.covered !== 4) fail('normalization: ' + JSON.stringify(r1.facts));
  const r2 = scoreAnswer(t, 'and thing');
  if (r2.facts[2].hit) fail('"an" must be a whole word');
  if (!process.exitCode) console.log(`eval self-test ok · ${qs.length} questions · ${SUBJECTS.map((s) => s + '=' + qs.filter((q) => q.subject === s).length).join(' ')}`);
}

/* ------------------------------------------------------------------ live run */
function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]; if (!k.startsWith('--')) continue;
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; o[k.slice(2)] = v;
  }
  return o;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(url, cookie, q) {
  const origin = new URL(url).origin;
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = Date.now();
    let res, body;
    try {
      res = await fetch(origin + '/api/ai/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, cookie: '__Host-sid=' + cookie, 'user-agent': 'caspier-eval/1' },
        body: JSON.stringify({ messages: [{ role: 'user', content: q }] }),
        signal: AbortSignal.timeout(40000),
      });
      body = await res.json().catch(() => ({}));
    } catch (e) { body = { error: e && e.name === 'TimeoutError' ? 'timeout' : 'network' }; res = { status: 0 }; }
    const ms = Date.now() - t0;
    if (res.status === 200 && body.ok && body.text) return { ok: true, text: body.text, cached: !!body.cached, ms };
    if (res.status === 401 || res.status === 403) return { ok: false, fatal: true, status: res.status, error: body.error || 'unauthorized', ms };
    if (res.status === 429) {
      const wait = Number(body.retryAfter || body.retry_after || 60);
      if (wait > 900) return { ok: false, fatal: true, status: 429, error: 'daily_limit', ms };   // the day's allowance is used up
      await sleep(Math.min(wait, 300) * 1000 + 1000); continue;
    }
    if (attempt < 2) { await sleep(5000); continue; }
    return { ok: false, status: res.status, error: body.error || 'failed', ms };
  }
  return { ok: false, error: 'rate_limited' };
}

async function live(o) {
  const cookie = process.env.CASPIER_EVAL_SESSION || '';
  const url = o.url || process.env.CASPIER_EVAL_URL || 'https://caspier-app.mahdi-hoseinpor1020.workers.dev';
  if (!cookie) { console.error('CASPIER_EVAL_SESSION is not set (the session cookie of an approved test account).'); process.exit(2); }
  let qs = loadQuestions();
  if (o.subject) qs = qs.filter((q) => String(o.subject).split(',').includes(q.subject));
  if (o.grade) qs = qs.filter((q) => String(o.grade).split(',').map(Number).includes(q.grade));
  qs = qs.slice(Number(o.offset || 0), Number(o.offset || 0) + Number(o.limit || qs.length));
  const delay = Number(o.delay ?? 21000), minScore = Number(o['min-score'] ?? 0);
  const outDir = path.resolve(o.out || path.join(HERE, 'out'));
  fs.mkdirSync(outDir, { recursive: true });
  console.log(`eval: ${qs.length} questions against ${new URL(url).host}, ${Math.round(delay / 1000)} s apart`);

  const results = []; let stopped = '';
  for (const [i, q] of qs.entries()) {
    if (i) await sleep(delay);
    const r = await ask(url, cookie, q.q);
    if (!r.ok) {
      results.push({ id: q.id, subject: q.subject, grade: q.grade, q: q.q, ok: false, error: r.error, status: r.status, score: 0, facts: [] });
      console.log(`${q.id}  ERROR ${r.status || ''} ${r.error}`);
      if (r.fatal) { stopped = r.error; break; }
      continue;
    }
    const s = scoreAnswer(q, r.text);
    results.push({ id: q.id, subject: q.subject, grade: q.grade, q: q.q, ok: true, cached: r.cached, ms: r.ms, score: s.score, covered: s.covered, total: s.total, missing: s.facts.filter((f) => !f.hit).map((f) => f.fact), answer: r.text });
    console.log(`${q.id}  ${(s.score * 100).toFixed(0).padStart(3)}%  ${s.covered}/${s.total}  ${r.ms} ms${r.cached ? ' (cached)' : ''}`);
  }

  const answered = results.filter((r) => r.ok);
  const avg = (rs) => (rs.length ? rs.reduce((a, r) => a + r.score, 0) / rs.length : 0);
  const pct = (x) => (x * 100).toFixed(1) + '%';
  const bySubject = SUBJECTS.map((s) => { const rs = answered.filter((r) => r.subject === s); return { subject: s, n: rs.length, score: avg(rs), pass: rs.filter((r) => r.score >= 0.6).length }; }).filter((x) => x.n);
  const summary = { when: new Date().toISOString(), host: new URL(url).host, asked: results.length, answered: answered.length, errors: results.length - answered.length,
    score: avg(answered), passRate: answered.length ? answered.filter((r) => r.score >= 0.6).length / answered.length : 0, stopped: stopped || null, bySubject };
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ summary, results }, null, 2));

  const md = [
    `## کاسپیر AI eval — ${pct(summary.score)} key-fact coverage`,
    '', `Answered ${summary.answered}/${summary.asked} (errors: ${summary.errors}${stopped ? ', stopped: ' + stopped : ''}). Pass = at least 60% of a question's key facts.`, '',
    '| subject | questions | coverage | pass |', '|---|---:|---:|---:|',
    ...bySubject.map((b) => `| ${b.subject} | ${b.n} | ${pct(b.score)} | ${b.pass}/${b.n} |`), '',
    '### Weakest answers', '', '| id | score | missing key facts |', '|---|---:|---|',
    ...answered.slice().sort((a, b) => a.score - b.score).slice(0, 15).map((r) => `| ${r.id} | ${pct(r.score)} | ${r.missing.join(' · ').replace(/\|/g, '/')} |`),
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'report.md'), md + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
  console.log('\n' + md);

  if (!answered.length) { console.error('no question was answered'); process.exit(1); }
  if (minScore && summary.score < minScore) { console.error(`coverage ${pct(summary.score)} is below the minimum ${pct(minScore)}`); process.exit(1); }
}

const o = args(process.argv.slice(2));
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (o['self-test']) selfTest(); else await live(o);
}
