/* ============================================================================================================================
   کاسپیر — real analytics + «تخمین تراز و بازهٔ رتبهٔ کنکور تجربی» (SHARED and PURE)
   • The platform worker includes it (worker.src.mjs → parts/66-rank.mjs) and the bot bundle appends the SAME file
     (cloudflare_workers/_work/build.py), so the Mini App, the platform and the bot show one set of numbers.
   • Inputs are only the student's own real data: the learner state (learn_state: mastery, ability, stats, misses), the
     student's own mock-Konkur results (exam_mocks via exam_mock_list) and an optional final-exam GPA the student typed.
     No I/O here, no globals from either worker except what the caller passes in; every top-level name starts with rk / RK_.
   • The estimate is a RANGE with a confidence note, never one exact number, and only after RK_MIN_MOCKS mock exams with
     RK_MIN_Q answered questions. The public tables it uses (RK_DATA) are the verbatim copy of
     data/konkur-rank/tajrobi.json, with the year and the source URL of every table (tests fail when the two drift).
   • Brand rule: only «کاسپیر» reaches students; nothing here names a model or a provider.
   ============================================================================================================================ */
const RK_DATA = Object.freeze({"v":1,"group":"tajrobi","fetched":"2026-12-06","note":"Public estimate tables published by Iranian konkur-advice sites, calibrated on real published karnamehs. Sanjesh publishes no official percent→taraz→rank table; every number here is an estimate and Caspier shows ranges only.","formula":{"total":"taraz_kol = 0.4 * taraz_konkur + 0.6 * taraz_sabeghe (school-final records)","konkurShare":0.4,"recordsShare":0.6,"source":"https://moshaver.org/taraz-to-rotbe-konkur"},"coef":{"year":1404,"values":{"biology":12,"chemistry":9,"math":7,"physics":7,"geology":1},"source":"https://duntelco.com/2870/coefficients-and-subgroups-tajrobi-exam/"},"pctToTaraz":[{"id":"zankoplus-1404","year":1404,"name":"zankoplus.com — جدول درصد به تراز (کارنامه‌های واقعی ۱۴۰۴)","url":"https://zankoplus.com/taraz-calculator","points":[[0,4240],[5,4960],[10,5670],[15,6330],[20,6910],[25,7390],[30,7820],[35,8230],[40,8640],[45,9050],[50,9460],[55,9880],[60,10310],[65,10760],[70,11220],[75,11660],[80,12110],[85,12560],[90,13010],[95,13460],[100,13910]]},{"id":"jayervand-1405","year":1405,"name":"drhoseinjayervand.ir — جدول درصد به تراز کنکور ۱۴۰۵ (برازش روی کارنامه‌های ۱۴۰۳ و ۱۴۰۴)","url":"https://drhoseinjayervand.ir/takhmin-rotbe/tabdil-darsad-be-taraz","points":[[5,5344],[10,5859],[15,6374],[20,6889],[25,7404],[30,7919],[35,8434],[40,8948],[50,9978],[60,11008],[70,12037]]}],"gpaToRecords":{"id":"zankoplus-1404-gpa","year":1404,"name":"zankoplus.com — جدول معدل کتبی نهایی به تراز سوابق (تجربی)","url":"https://zankoplus.com/taraz-calculator","points":[[16,7090],[17,7690],[18,8390],[18.5,8820],[18.7,9110],[19,9340],[19.1,9490],[19.2,9590],[19.3,9720],[19.4,9880],[19.5,10050],[19.6,10250],[19.7,10480],[19.8,10700],[19.9,10940],[20,11170]]},"tarazToRank":[{"id":"zankoplus-1404-rank","year":1404,"name":"zankoplus.com — جدول تراز کل به رتبهٔ کشوری تجربی (بازهٔ ۹۰٪ رتبه‌های واقعی ۱۴۰۴)","url":"https://zankoplus.com/taraz-calculator","cols":["taraz","rank","low","high"],"points":[[13500,1,1,1],[13000,2,2,2],[12500,7,7,8],[12000,23,20,25],[11500,69,65,70],[11000,257,250,270],[10500,832,790,870],[10000,2400,2300,2500],[9500,6360,6100,6700],[9000,13700,13100,14400],[8500,24900,24000,26000],[8000,39700,38000,41500],[7500,58700,56000,61500],[7000,83300,79500,87500],[6500,114000,108500,119500],[6000,150000,143500,157500],[5500,192000,183500,202000],[5000,241000,230000,253500],[4500,311000,297000,327000],[4000,402000,383500,419000]]},{"id":"moshaver-1403-rank","year":1403,"name":"moshaver.org — تبدیل تراز کل به رتبهٔ کشوری تجربی (بر اساس ترازهای ۱۴۰۳)","url":"https://moshaver.org/taraz-to-rotbe-konkur","cols":["taraz","rank"],"points":[[12300,1],[12200,6],[12000,70],[11800,90],[11200,125],[10700,500],[10200,1300],[9750,3300],[9200,7000],[8600,13000],[8200,22000],[7700,40000],[7200,53000],[6850,75000],[6300,100000],[5900,149000],[5300,200000],[4950,260000],[4300,330000],[3900,390000],[3500,420000],[3000,520000]]}],"structure":{"year":1405,"questions":{"biology":45,"physics":30,"chemistry":35,"math":30,"geology":15},"source":"https://ana.ir/fa/news/1076547/"}});
const RK_MIN_MOCKS = 2;                 /* mock exams needed before any تراز / rank range is shown */
const RK_MIN_Q = 60;                    /* … and questions in them */
const RK_MAX_AGE_DAYS = 150;            /* older mock results do not count toward the estimate */
const RK_SUBJ = Object.freeze({ biology: 'زیست‌شناسی', chemistry: 'شیمی', physics: 'فیزیک', math: 'ریاضی' });
const RK_SUBJECTS = Object.freeze(['biology', 'chemistry', 'physics', 'math']);
const rkObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const rkNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const rkR = (x, d = 1) => { const k = Math.pow(10, d); return Math.round(x * k) / k; };
const rkFa = (v) => (v === null || v === undefined || v !== v ? '—' : String(v).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]).replace(/\./g, '٫').replace(/^-/, '−'));
const rkFaN = (n) => rkFa(Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','));
/* 2 significant digits (12,345 → 12,000; 873 → 870; 7 → 7): a range is never printed more precisely than it is */
function rkRound(n, up) {
  if (!(n > 0)) return 1;
  if (n < 10) return Math.max(1, up ? Math.ceil(n) : Math.floor(n));
  const k = Math.pow(10, Math.floor(Math.log10(n)) - 1);
  return (up ? Math.ceil(n / k) : Math.floor(n / k)) * k;
}

/* ------------------------------------------------------------------ table lookups (linear, no extrapolation) */
/* points [[x, y], …] ascending x → y at x, clamped at the ends; null when the table does not cover x and strict */
function rkInterp(points, x, strict = false) {
  if (!Array.isArray(points) || !points.length || !Number.isFinite(x)) return null;
  const p = points.slice().sort((a, b) => a[0] - b[0]);
  if (x <= p[0][0]) return strict && x < p[0][0] ? null : p[0][1];
  if (x >= p[p.length - 1][0]) return strict && x > p[p.length - 1][0] ? null : p[p.length - 1][1];
  for (let i = 1; i < p.length; i++) if (x <= p[i][0]) { const [x0, y0] = p[i - 1], [x1, y1] = p[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
  return null;
}
/* local slope of a percent→taraz table at x (taraz per 1 percent) */
function rkSlope(points, x) { const a = rkInterp(points, Math.max(0, x - 2.5)), b = rkInterp(points, Math.min(100, x + 2.5)); return a === null || b === null ? 0 : (b - a) / (Math.min(100, x + 2.5) - Math.max(0, x - 2.5)); }
/* rank at a total taraz from one rank table (rows by taraz). Between rows the rank moves geometrically (ranks are skewed).
   → {rank, low, high, below, above}: below = taraz under the table (rank is «more than» the last row) */
function rkRankAt(table, taraz) {
  const rows = table.points.slice().sort((a, b) => b[0] - a[0]), has = rows[0].length >= 4;
  const pick = (r, k) => (has ? r[k] : r[1]);
  if (taraz >= rows[0][0]) return { rank: pick(rows[0], 1), low: pick(rows[0], 2), high: pick(rows[0], 3), above: true };
  const last = rows[rows.length - 1];
  if (taraz <= last[0]) return { rank: pick(last, 1), low: pick(last, 2), high: pick(last, 3), below: taraz < last[0] };
  for (let i = 1; i < rows.length; i++) {
    if (taraz >= rows[i][0]) {
      const a = rows[i - 1], b = rows[i], t = (a[0] - taraz) / (a[0] - b[0]);
      const g = (k) => Math.exp(Math.log(Math.max(1, pick(a, k))) + (Math.log(Math.max(1, pick(b, k))) - Math.log(Math.max(1, pick(a, k)))) * t);
      return { rank: g(1), low: g(2), high: g(3) };
    }
  }
  return { rank: pick(last, 1), low: pick(last, 2), high: pick(last, 3) };
}

/* ------------------------------------------------------------------ the student's own mock results */
/* exam_mock_list rows → [{at, size, weighted, subjects:{s:{n, correct, wrong, blank, pct}}}], newest first */
function rkMockRows(mocks, now = Date.now()) {
  const out = [];
  for (const m of Array.isArray(mocks) ? mocks : []) {
    if (!rkObj(m)) continue;
    const at = Date.parse(m.created_at || m.submittedAt || '');
    if (!Number.isFinite(at) || now - at > RK_MAX_AGE_DAYS * 864e5 || at > now + 864e5) continue;
    const subjects = {}, sum = rkObj(m.summary) && Array.isArray(m.summary.subjects) ? m.summary.subjects : [];
    for (const s of sum) {
      if (!rkObj(s) || !RK_SUBJ[s.subject]) continue;
      const n = rkNum(s.n) | 0, c = rkNum(s.correct) | 0, b = rkNum(s.blank) | 0;
      if (n <= 0 || c < 0 || b < 0 || c + b > n) continue;
      const w = s.wrong !== undefined ? rkNum(s.wrong) | 0 : n - c - b;
      subjects[s.subject] = { n, correct: c, wrong: Math.max(0, w), blank: b, pct: rkR((3 * c - Math.max(0, w)) / (3 * n) * 100) };
    }
    if (!Object.keys(subjects).length && rkObj(m.subjects)) {      /* older rows: percent only, no counts */
      for (const [k, v] of Object.entries(m.subjects)) { const p = rkNum(v); if (RK_SUBJ[k] && p !== null && p >= -34 && p <= 100) subjects[k] = { n: 0, correct: 0, wrong: 0, blank: 0, pct: p }; }
    }
    if (!Object.keys(subjects).length) continue;
    const wv = rkNum(m.weighted);
    out.push({ at, size: m.size === 'mini' ? 'mini' : 'full', weighted: wv !== null ? wv : rkR(rkWeighted(Object.fromEntries(Object.entries(subjects).map(([k, v]) => [k, v.pct])))), subjects });
  }
  return out.sort((a, b) => b.at - a.at);
}
/* the official coefficient-weighted mean percent of the subjects present (geology has no bank: it is left out, see notes) */
function rkWeighted(pcts) {
  const c = RK_DATA.coef.values; let s = 0, w = 0;
  for (const k of RK_SUBJECTS) if (pcts[k] !== undefined && pcts[k] !== null) { s += c[k] * pcts[k]; w += c[k]; }
  return w ? s / w : null;
}
function rkSd(xs) { if (xs.length < 2) return null; const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1)); }
/* least-squares slope of y over the row order (oldest → newest), per exam */
function rkSlopeOf(ys) {
  const n = ys.length; if (n < 2) return null;
  const mx = (n - 1) / 2, my = ys.reduce((a, b) => a + b, 0) / n; let num = 0, den = 0;
  ys.forEach((y, i) => { num += (i - mx) * (y - my); den += (i - mx) * (i - mx); });
  return den ? num / den : null;
}

/* per subject from the mocks (accuracy, negative-mark impact, blanks) + practice (speed, accuracy, mastery) */
function rkSubjects(rows, S, topics) {
  const st = rkObj(S && S.stats) && rkObj(S.stats.s) ? S.stats.s : {}, mastery = rkObj(S && S.mastery) ? S.mastery : {};
  const byTitle = new Map((topics || []).map((t) => [t.title, t]));
  const out = [];
  for (const k of RK_SUBJECTS) {
    const x = { subject: k, title: RK_SUBJ[k], mock: null, practice: null, chapters: [] };
    let n = 0, c = 0, w = 0, b = 0, pw = 0, ps = 0, cnt = 0;
    rows.forEach((r, i) => { const s = r.subjects[k]; if (!s) return; cnt++; const wt = Math.pow(0.8, i); pw += wt * s.pct; ps += wt; n += s.n; c += s.correct; w += s.wrong; b += s.blank; });
    if (cnt) {
      x.mock = { exams: cnt, n, correct: c, wrong: w, blank: b, pct: rkR(pw / ps),
        accAnswered: c + w ? Math.round(c / (c + w) * 100) : null,
        negLoss: n ? rkR(w / (3 * n) * 100) : null,              /* percent points lost to −1/3 marking */
        blankRate: n ? Math.round(b / n * 100) : null };
    }
    const p = Array.isArray(st[k]) ? st[k] : null;
    if (p && p[0] > 0) x.practice = { n: p[0] | 0, acc: Math.round(p[1] / p[0] * 100), avgSec: p[3] ? Math.round(p[2] / p[3]) : null };
    for (const [title, pct] of Object.entries(mastery)) { const t = byTitle.get(title); if (t && t.subject === k && typeof pct === 'number') x.chapters.push({ id: t.id, title, pct: Math.round(pct) }); }
    x.chapters.sort((a, b2) => a.pct - b2.pct);
    x.mastery = x.chapters.length ? Math.round(x.chapters.reduce((a, ch) => a + ch.pct, 0) / x.chapters.length) : null;
    out.push(x);
  }
  return out;
}
/* trend: mock weighted % over time + practice accuracy of the last 4 weeks (from learn_state.stats.d) */
function rkTrend(rows, S, now = Date.now()) {
  const ys = rows.slice().reverse().map((r) => r.weighted).filter((v) => v !== null);
  const slope = rkSlopeOf(ys);
  const d = rkObj(S && S.stats) && rkObj(S.stats.d) ? S.stats.d : {}, weeks = [];
  for (let wk = 3; wk >= 0; wk--) {
    let n = 0, ok = 0;
    for (let i = 0; i < 7; i++) { const k = new Date(now - (wk * 7 + i) * 864e5 + 210 * 60000).toISOString().slice(0, 10), r = d[k]; if (Array.isArray(r) && r[0]) { n += r[0]; ok += r[1]; } }
    weeks.push({ n, acc: n ? Math.round(ok / n * 100) : null });
  }
  const accs = weeks.filter((w) => w.n >= 10).map((w) => w.acc), pSlope = accs.length >= 2 ? rkSlopeOf(accs) : null;
  const label = (s, unit) => (s === null ? null : s >= unit ? 'رو به بالا' : s <= -unit ? 'رو به پایین' : 'ثابت');
  return { mocks: ys.map((y) => rkR(y)), mockSlope: slope === null ? null : rkR(slope), mockLabel: label(slope, 1.5), weeks, practiceSlope: pSlope === null ? null : rkR(pSlope), practiceLabel: label(pSlope, 2) };
}
/* consistency: spread of mock results + how many of the last 14 days had practice */
function rkConsistency(rows, S, now = Date.now()) {
  const ys = rows.map((r) => r.weighted).filter((v) => v !== null), sd = rkSd(ys);
  const d = rkObj(S && S.stats) && rkObj(S.stats.d) ? S.stats.d : {};
  let active = 0;
  for (let i = 0; i < 14; i++) { const r = d[new Date(now - i * 864e5 + 210 * 60000).toISOString().slice(0, 10)]; if (Array.isArray(r) && r[0] > 0) active++; }
  return { mockSd: sd === null ? null : rkR(sd), mockLabel: sd === null ? null : sd <= 5 ? 'پایدار' : sd <= 10 ? 'نسبتاً پایدار' : 'پرنوسان', activeDays14: active,
    habitLabel: active >= 10 ? 'منظم' : active >= 5 ? 'نیمه‌منظم' : active ? 'نامنظم' : null };
}
/* weakest concepts: unresolved repeated misses, then low-box concepts that are due */
function rkWeakConcepts(S, topics, max = 5) {
  const byTitle = new Map((topics || []).map((t) => [t.title, t])), out = [];
  for (const [c, m] of Object.entries(rkObj(S && S.misses) ? S.misses : {})) {
    if (!m || m.resolved || !(m.miss >= 2)) continue;
    const t = byTitle.get(m.topic);
    out.push({ concept: String(c).slice(0, 80), topic: m.topic || null, subject: t ? t.subject : null, miss: m.miss | 0 });
  }
  return out.sort((a, b) => b.miss - a.miss).slice(0, max);
}

/* ------------------------------------------------------------------ the estimate (range + confidence) */
function rkNeed(rows) {
  const q = rows.reduce((a, r) => a + Object.values(r.subjects).reduce((x, s) => x + s.n, 0), 0);
  return { mocks: rows.length, questions: q, needMocks: RK_MIN_MOCKS, needQuestions: RK_MIN_Q, ok: rows.length >= RK_MIN_MOCKS && q >= RK_MIN_Q };
}
function rkGpa(v) { const n = rkNum(typeof v === 'string' ? v.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace('٫', '.') : v); return n !== null && n >= 10 && n <= 20 ? rkR(n, 2) : null; }
function rkEstimate(rows, subjects, opts = {}) {
  const need = rkNeed(rows);
  if (!need.ok) return { ok: false, reason: 'need_data', need };
  const pcts = {}, missing = [];
  for (const s of subjects) { if (s.mock && s.mock.exams) pcts[s.subject] = s.mock.pct; else missing.push(s.subject); }
  const P = rkWeighted(pcts);
  if (P === null) return { ok: false, reason: 'need_data', need };
  /* uncertainty: spread between this student's mocks, sampling error of the questions answered, and a fixed 3-point
     allowance because Caspier's mock questions are not the real booklet (difficulty differs) */
  const ys = rows.map((r) => r.weighted).filter((v) => v !== null), sd = rkSd(ys) || 0;
  const f = Math.min(0.95, Math.max(0.05, (P + 33.4) / 133.4)), se = Math.sqrt(f * (1 - f) / Math.max(1, need.questions)) * 133.4;
  const margin = rkR(Math.min(15, Math.max(4, 1.3 * Math.sqrt(sd * sd + se * se + 9) + (missing.length ? 2 : 0))));
  const pLo = Math.max(0, P - margin), pHi = Math.min(100, P + margin), pMid = Math.max(0, Math.min(100, P));
  const tk = (p) => RK_DATA.pctToTaraz.map((t) => rkInterp(t.points, p, true)).filter((v) => v !== null);
  const at = (p, fn) => { const v = tk(p); return v.length ? fn(...v) : rkInterp(RK_DATA.pctToTaraz[0].points, p); };
  const kLo = at(pLo, Math.min), kHi = at(pHi, Math.max), kMid = at(pMid, (...v) => v.reduce((a, b) => a + b, 0) / v.length);
  const gpa = rkGpa(opts.gpa), G = RK_DATA.gpaToRecords;
  const recIn = gpa !== null && gpa >= G.points[0][0];
  const rec = recIn ? rkInterp(G.points, gpa) : null;
  const sh = RK_DATA.formula;
  const tot = (k) => sh.konkurShare * k + sh.recordsShare * (rec === null ? k : rec);
  const tLo = tot(kLo), tHi = tot(kHi), tMid = tot(kMid);
  let best = Infinity, worst = 0, below = false, top = false;
  for (const tb of RK_DATA.tarazToRank) {
    const a = rkRankAt(tb, tHi), b = rkRankAt(tb, tLo);
    best = Math.min(best, a.low || a.rank); worst = Math.max(worst, b.high || b.rank); below = below || !!b.below; top = top || !!a.above;
  }
  const mid = rkRankAt(RK_DATA.tarazToRank[0], tMid).rank;
  let score = 0;
  if (rows.length >= 4) score++;
  if (need.questions >= 200) score++;
  if (rows.some((r) => r.size === 'full')) score++;
  if (ys.length >= 2 && sd <= 6) score++;
  if (rec !== null) score++;
  if (missing.length) score -= 2;
  const confidence = score >= 4 ? 'نسبتاً خوب' : score >= 2 ? 'متوسط' : 'کم';
  const notes = [
    'این یک برآورده، نه پیش‌بینی قطعی: درصدهای آزمون‌های جامع خودت (با نمرهٔ منفی) با جدول‌های عمومی منتشرشده به تراز و رتبه تبدیل شده.',
    rec === null ? (gpa !== null ? 'معدلی که دادی بیرون از جدول تراز سوابقه؛ فرض کردیم تراز سوابقت هم‌سطح تراز آزمونت باشه.' : 'معدل نهایی‌ات رو ندادی؛ فرض کردیم تراز سوابقت (۶۰٪ نمرهٔ کل) هم‌سطح تراز آزمونت باشه.') : 'تراز سوابقت از معدل کتبی نهایی‌ای که دادی تخمین زده شد (۶۰٪ نمرهٔ کل).',
    'سؤال‌های آزمون جامع کاسپیر همون دفترچهٔ سنجش نیست و سختی‌شون فرق داره؛ برای همین بازه رو پهن‌تر گرفتیم.',
    'زمین‌شناسی (ضریب ۱) هنوز تو آزمون جامع کاسپیر نیست و حساب نشده.',
    'رتبهٔ کشوریه؛ رتبه در سهمیه (منطقه) معمولاً بهتره.',
  ];
  if (missing.length) notes.push('درس‌های ' + missing.map((k) => RK_SUBJ[k]).join('، ') + ' تو آزمون‌های جامعت نبود؛ تخمین ضعیف‌تره.');
  return { ok: true, estimate: true, label: 'تخمین کاسپیر', weightedPct: rkR(P), pctRange: [rkR(pLo), rkR(pHi)], margin,
    konkurTaraz: { low: Math.round(kLo / 10) * 10, high: Math.round(kHi / 10) * 10 }, records: rec === null ? { assumed: true } : { gpa, taraz: Math.round(rec / 10) * 10 },
    totalTaraz: { low: Math.round(tLo / 10) * 10, mid: Math.round(tMid / 10) * 10, high: Math.round(tHi / 10) * 10 },
    rank: { best: rkRound(best, false), worst: rkRound(worst, true), worstOpen: below, bestTop: top, mid: rkRound(mid, false) },
    confidence, notes, need, missing,
    sources: rkSources() };
}
function rkSources() {
  const out = [], seen = new Set();
  const add = (name, url, year) => { if (!seen.has(url + name)) { seen.add(url + name); out.push({ name, url, year }); } };
  for (const t of RK_DATA.pctToTaraz) add(t.name, t.url, t.year);
  add(RK_DATA.gpaToRecords.name, RK_DATA.gpaToRecords.url, RK_DATA.gpaToRecords.year);
  for (const t of RK_DATA.tarazToRank) add(t.name, t.url, t.year);
  add('ضرایب دروس کنکور تجربی ' + RK_DATA.coef.year + ' (زیست ۱۲، شیمی ۹، ریاضی ۷، فیزیک ۷، زمین ۱)', RK_DATA.coef.source, RK_DATA.coef.year);
  add('تراز کل = ۴۰٪ تراز آزمون + ۶۰٪ تراز سوابق', RK_DATA.formula.source, 1405);
  return out;
}

/* ------------------------------------------------------------------ what would move the rank most (top 3 chapters) */
/* each chapter's share of its subject's real Konkur questions is assumed equal (Sanjesh publishes no per-chapter count);
   gain = bringing the chapter's mastery up to max(80, mastery + 25) capped at 95, counted only on the Konkur part (40%) */
function rkMoves(subjects, est, topics, max = 3) {
  const Q = RK_DATA.structure.questions, coef = RK_DATA.coef.values, sumC = RK_SUBJECTS.reduce((a, k) => a + coef[k], 0);
  const P = est && est.ok ? est.weightedPct : null, slope = rkSlope(RK_DATA.pctToTaraz[0].points, P === null ? 30 : Math.max(0, P));
  const out = [];
  for (const s of subjects) {
    const chs = (topics || []).filter((t) => t.subject === s.subject);
    if (!chs.length) continue;
    const known = new Map(s.chapters.map((c) => [c.title, c.pct]));
    const prior = s.mock && s.mock.accAnswered !== null ? s.mock.accAnswered : s.practice ? s.practice.acc : null;
    for (const t of chs) {
      const m = known.has(t.title) ? known.get(t.title) : prior;
      if (m === null || m === undefined) continue;
      const target = Math.min(95, Math.max(80, m + 25));
      if (target <= m) continue;
      const dSubj = (target - m) / chs.length;                         /* subject percent points */
      const dW = coef[s.subject] / sumC * dSubj;                        /* weighted percent points */
      const dK = dW * slope, dT = RK_DATA.formula.konkurShare * dK;
      const mv = { id: t.id, title: t.title, subject: s.subject, subjectTitle: s.title, mastery: Math.round(m), target: Math.round(target), noData: !known.has(t.title),
        questions: rkR(Q[s.subject] / chs.length), weightedGain: rkR(dW, 2), tarazGain: Math.round(dK), totalGain: Math.round(dT) };
      if (est && est.ok) {
        const tb = RK_DATA.tarazToRank[0], from = rkRankAt(tb, est.totalTaraz.mid).rank, to = rkRankAt(tb, est.totalTaraz.mid + dT).rank;
        mv.rankFrom = rkRound(from, false); mv.rankTo = rkRound(to, false); mv.rankGain = Math.max(0, rkRound(from - to, false));
      }
      out.push(mv);
    }
  }
  return out.sort((a, b) => b.weightedGain - a.weightedGain || a.mastery - b.mastery).slice(0, max);
}

/* ------------------------------------------------------------------ the whole report (what the API / bot return) */
function rkReport({ S, mocks, topics, gpa, now = Date.now(), stream = null } = {}) {
  const st = rkObj(S) ? S : {}, rows = rkMockRows(mocks, now), tp = (topics || []).filter((t) => RK_SUBJ[t.subject]);
  const subjects = rkSubjects(rows, st, tp);
  const attempts = rkNum(st.attempts) | 0, correct = rkNum(st.correct) | 0;
  const tajrobi = !stream || stream === 'tajrobi';
  const est = tajrobi ? rkEstimate(rows, subjects, { gpa }) : { ok: false, reason: 'stream', need: rkNeed(rows) };
  const negative = subjects.filter((s) => s.mock && s.mock.n).map((s) => ({ subject: s.subject, title: s.title, lost: s.mock.negLoss, wrong: s.mock.wrong, blankRate: s.mock.blankRate }))
    .sort((a, b) => b.lost - a.lost);
  return {
    ok: true, v: 1, empty: !attempts && !rows.length,
    overall: { attempts, accuracy: attempts ? Math.round(correct / attempts * 100) : null, mocks: rows.length },
    subjects, negative, trend: rkTrend(rows, st, now), consistency: rkConsistency(rows, st, now), weakConcepts: rkWeakConcepts(st, tp),
    estimate: est, moves: rkMoves(subjects, est, tp), minimum: { mocks: RK_MIN_MOCKS, questions: RK_MIN_Q },
  };
}

/* ------------------------------------------------------------------ the bot's text (Telegram, plain) */
function rkText(r, kind = 'rank') {
  const L = [];
  if (!r || !r.ok) return 'الان نتونستم تحلیلت رو بسازم؛ کمی بعد دوباره امتحان کن.';
  if (kind === 'analysis') {
    L.push('📊 تحلیل واقعی تو (از جواب‌ها و آزمون‌های خودت)');
    if (r.empty) { L.push('', 'هنوز جوابی ثبت نکردی؛ چندتا سؤال تمرین کن یا یه آزمون جامع کوتاه بده.'); return L.join('\n'); }
    L.push('', 'دقت کلی: ' + (r.overall.accuracy === null ? '—' : rkFa(r.overall.accuracy) + '٪') + ' از ' + rkFa(r.overall.attempts) + ' جواب');
    for (const s of r.subjects) {
      const bits = [];
      if (s.mock) bits.push('آزمون جامع ' + rkFa(s.mock.pct) + '٪');
      if (s.practice) bits.push('تمرین ' + rkFa(s.practice.acc) + '٪' + (s.practice.avgSec ? ' · ' + rkFa(s.practice.avgSec) + ' ثانیه' : ''));
      if (s.mastery !== null) bits.push('تسلط ' + rkFa(s.mastery) + '٪');
      if (bits.length) L.push('• ' + s.title + ': ' + bits.join(' · '));
    }
    if (r.negative.length && r.negative[0].lost > 0) L.push('', '➖ بیشترین نمرهٔ منفی: ' + r.negative[0].title + ' (' + rkFa(r.negative[0].lost) + ' درصد از دست رفت)');
    if (r.trend.mockLabel) L.push('📈 روند آزمون‌های جامع: ' + r.trend.mockLabel);
    else if (r.trend.practiceLabel) L.push('📈 روند دقت تمرین (۴ هفته): ' + r.trend.practiceLabel);
    if (r.consistency.habitLabel) L.push('🗓 پیوستگی: ' + rkFa(r.consistency.activeDays14) + ' روز از ۱۴ روز اخیر (' + r.consistency.habitLabel + ')');
    if (r.weakConcepts.length) L.push('', '🧩 ضعیف‌ترین مفهوم‌ها:', ...r.weakConcepts.slice(0, 3).map((w) => '• ' + w.concept + ' (' + rkFa(w.miss) + ' بار غلط)'));
    return L.join('\n');
  }
  const e = r.estimate;
  L.push('🎯 تخمین تراز و رتبهٔ کنکور تجربی');
  if (!e.ok) {
    if (e.reason === 'stream') L.push('', 'این تخمین فعلاً فقط برای رشتهٔ تجربیه.');
    else L.push('', 'برای یه تخمین منصفانه دست‌کم ' + rkFa(RK_MIN_MOCKS) + ' آزمون جامع (روی هم ' + rkFa(RK_MIN_Q) + ' سؤال) لازمه. تا الان: ' + rkFa(e.need.mocks) + ' آزمون، ' + rkFa(e.need.questions) + ' سؤال.',
      'یه آزمون جامع کوتاه بده تا بازه‌ی رتبه‌ات رو از عملکرد خودت حساب کنم.');
  } else {
    L.push('', 'درصد وزنی آزمون‌های جامعت: ' + rkFa(e.weightedPct) + '٪ (بازه ' + rkFa(e.pctRange[0]) + ' تا ' + rkFa(e.pctRange[1]) + ')',
      'تراز کل تخمینی: ' + rkFaN(e.totalTaraz.low) + ' تا ' + rkFaN(e.totalTaraz.high),
      'بازهٔ رتبهٔ کشوری: ' + rkFaN(e.rank.best) + ' تا ' + (e.rank.worstOpen ? 'بیشتر از ' : '') + rkFaN(e.rank.worst),
      'اطمینان: ' + e.confidence, '', 'ℹ️ ' + e.notes[0]);
  }
  if (r.moves.length) {
    L.push('', '🚀 بیشترین اثر روی رتبه‌ات:');
    r.moves.forEach((m, i) => L.push(rkFa(i + 1) + ') ' + m.title + ' — تسلط ' + rkFa(m.mastery) + '٪' + (m.noData ? ' (تخمینی)' : '') + ' → ' + rkFa(m.target) + '٪' + (m.rankGain ? ' ≈ ' + rkFaN(m.rankGain) + ' پله بهتر' : ' · +' + rkFa(m.tarazGain) + ' تراز آزمون')));
  }
  return L.join('\n');
}
