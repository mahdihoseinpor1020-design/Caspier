/* The student's "panel", as the server and the bot see it.
   The app pushes a small document; the bot reads it and may edit three things (daily goal, exam date, tasks). Edits from every place
   (app on any device, bot) are merged field by field, newest write wins, so nothing is ever silently overwritten wholesale.

   doc = {
     v: 1,
     stats: { at, name?, subject?, attempts, correct, streak, best, minutes, topics, last?, weak:[[topic,pct]], strong:[[topic,pct]] },   <- written only by the app
     goal:  { v: minutes, at },                                                                                                        <- app or bot
     exam:  { v: 'YYYY-MM-DD' | '', at },                                                                                              <- app or bot
     tasks: { <uuid>: { t: text, d: 0|1, at, x?: 1 } }                                                                                 <- app or bot (x = deleted marker)
   } */
const PANEL_MAX_TASKS = 100, PANEL_MAX_ENTRIES = 220, PANEL_TOMBSTONE_MS = 30 * 86400000, PANEL_CLOCK_SLACK = 300000;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const nInt = (v, min, max) => (Number.isFinite(v) && v >= min ? Math.min(max, Math.floor(v)) : null);
const topicList = (a) => (Array.isArray(a) ? a.slice(0, 5).map((x) => (Array.isArray(x) && typeof x[0] === 'string' ? [cleanText(x[0], 40), nInt(Number(x[1]), 0, 100) ?? 0] : null)).filter((x) => x && x[0]) : []);

/* Validates and normalises what a client sent. Unknown keys are dropped; wrong shapes are rejected, never "fixed" silently. */
function sanitizePanel(raw, nowMs = Date.now()) {
  if (!isObj(raw)) throw new HttpError(400, 'bad_panel');
  const at = (v) => { const n = Number(v); if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, 'bad_panel'); return Math.min(Math.floor(n), nowMs + PANEL_CLOCK_SLACK); };
  const out = { v: 1 };
  if (raw.stats !== undefined) {
    const s = raw.stats; if (!isObj(s)) throw new HttpError(400, 'bad_panel');
    const st = { at: at(s.at), attempts: nInt(s.attempts, 0, 1e7) ?? 0, correct: nInt(s.correct, 0, 1e7) ?? 0, streak: nInt(s.streak, 0, 5000) ?? 0, best: nInt(s.best, 0, 5000) ?? 0,
      minutes: nInt(s.minutes, 0, 1e7) ?? 0, topics: nInt(s.topics, 0, 5000) ?? 0, weak: topicList(s.weak), strong: topicList(s.strong) };
    if (typeof s.name === 'string' && cleanText(s.name, 30)) st.name = cleanText(s.name, 30);
    if (typeof s.subject === 'string' && cleanText(s.subject, 40)) st.subject = cleanText(s.subject, 40);
    if (typeof s.last === 'string' && validIso(s.last)) st.last = s.last;
    if (st.correct > st.attempts) st.correct = st.attempts;
    out.stats = st;
  }
  if (raw.goal !== undefined) {
    if (!isObj(raw.goal)) throw new HttpError(400, 'bad_panel');
    const m = nInt(Number(raw.goal.v), 10, 180); if (m === null) throw new HttpError(400, 'bad_panel');
    out.goal = { v: m, at: at(raw.goal.at) };
  }
  if (raw.exam !== undefined) {
    if (!isObj(raw.exam) || typeof raw.exam.v !== 'string' || (raw.exam.v !== '' && !validIso(raw.exam.v))) throw new HttpError(400, 'bad_panel');
    out.exam = { v: raw.exam.v, at: at(raw.exam.at) };
  }
  if (raw.tasks !== undefined) {
    if (!isObj(raw.tasks)) throw new HttpError(400, 'bad_panel');
    const keys = Object.keys(raw.tasks); if (keys.length > PANEL_MAX_ENTRIES) throw new HttpError(400, 'bad_panel');
    out.tasks = {};
    for (const id of keys) {
      const t = raw.tasks[id];
      if (!UUID.test(id) || !isObj(t)) throw new HttpError(400, 'bad_panel');
      const text = cleanText(t.t, 140);
      if (!t.x && !text) throw new HttpError(400, 'bad_panel');
      out.tasks[id.toLowerCase()] = t.x ? { t: '', d: 0, at: at(t.at), x: 1 } : { t: text, d: t.d ? 1 : 0, at: at(t.at) };
    }
  }
  return out;
}

/* Field-wise, newest-wins merge. Commutative and idempotent, so retrying or re-sending never changes the outcome. */
function mergePanel(cur, inc, nowMs = Date.now()) {
  const a = isObj(cur) ? cur : {}, b = isObj(inc) ? inc : {};
  const out = { v: 1 };
  const newer = (x, y) => (x && (!y || (x.at || 0) >= (y.at || 0)) ? x : y);
  const stats = newer(b.stats, a.stats); if (stats) out.stats = stats;
  const goal = newer(b.goal, a.goal); if (goal) out.goal = goal;
  const exam = newer(b.exam, a.exam); if (exam) out.exam = exam;
  const tasks = {};
  for (const id of new Set([...Object.keys(a.tasks || {}), ...Object.keys(b.tasks || {})])) {
    const w = newer((b.tasks || {})[id], (a.tasks || {})[id]);
    if (!w) continue;
    if (w.x && nowMs - (w.at || 0) > PANEL_TOMBSTONE_MS) continue;               /* deletions are remembered 30 days, long enough for any device to hear about them */
    tasks[id] = w;
  }
  const live = Object.entries(tasks).filter(([, t]) => !t.x);
  if (live.length > PANEL_MAX_TASKS) {                                           /* over the cap: the oldest live tasks are dropped, never the newest */
    live.sort((p, q) => p[1].at - q[1].at).slice(0, live.length - PANEL_MAX_TASKS).forEach(([id]) => { delete tasks[id]; });
  }
  const dead = Object.entries(tasks).filter(([, t]) => t.x);
  if (dead.length > PANEL_MAX_ENTRIES - PANEL_MAX_TASKS) dead.sort((p, q) => p[1].at - q[1].at).slice(0, dead.length - (PANEL_MAX_ENTRIES - PANEL_MAX_TASKS)).forEach(([id]) => { delete tasks[id]; });
  if (Object.keys(tasks).length) out.tasks = tasks;
  return out;
}

/* Read–merge–write with the database's optimistic version. Because the merge is idempotent, retrying after a conflict is always safe. */
async function panelUpdate(db, userId, mutate, tries = 4) {
  for (let i = 0; i < tries; i++) {
    const g = await db.rpc('panel_get', { user_id: userId });
    const doc = mutate(isObj(g.doc) ? g.doc : {});
    const r = await db.rpc('panel_put', { user_id: userId, expected_version: g.version, doc });
    if (r && r.ok) return { version: r.version, doc };
  }
  throw new HttpError(409, 'panel_conflict');
}

const taskList = (doc) => Object.entries((doc && doc.tasks) || {}).filter(([, t]) => !t.x).map(([id, t]) => ({ id, t: t.t, d: !!t.d, at: t.at || 0 }));
const openTasks = (doc) => taskList(doc).filter((t) => !t.d).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
const sortedTasks = (doc) => taskList(doc).sort((a, b) => (a.d - b.d) || (a.at - b.at) || (a.id < b.id ? -1 : 1));

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
const hm = (min) => (min >= 60 ? fa(Math.floor(min / 60)) + ' ساعت' + (min % 60 ? ' و ' + fa(min % 60) + ' دقیقه' : '') : fa(min) + ' دقیقه');

/* What the AI is allowed to know: counts, topics and the student's own task wording — never a name, phone number or Telegram identity. */
function panelBrief(doc, nowMs = Date.now()) {
  const s = (doc && doc.stats) || null, lines = [];
  if (s) {
    if (s.subject) lines.push('درس/رشته: ' + s.subject);
    lines.push('تلاش‌ها: ' + s.attempts + '، درست: ' + s.correct + ' (' + pct(s.correct, s.attempts) + '٪)');
    lines.push('رشتهٔ روزانه: ' + s.streak + ' روز (بهترین: ' + s.best + ')، کل زمان مطالعه: ' + s.minutes + ' دقیقه');
    if (s.weak && s.weak.length) lines.push('مباحث ضعیف: ' + s.weak.map((x) => x[0] + ' ' + x[1] + '٪').join('، '));
    if (s.strong && s.strong.length) lines.push('مباحث قوی: ' + s.strong.map((x) => x[0] + ' ' + x[1] + '٪').join('، '));
  }
  if (doc && doc.goal) lines.push('هدف روزانه: ' + doc.goal.v + ' دقیقه');
  if (doc && doc.exam && doc.exam.v) { const d = daysUntil(doc.exam.v, nowMs); if (d !== null) lines.push('تا آزمون: ' + d + ' روز'); }
  const open = openTasks(doc);
  if (open.length) lines.push('تسک‌های باز (شماره‌دار): ' + open.slice(0, 12).map((t, i) => (i + 1) + ') ' + t.t.replace(/<<|>>/g, '')).join('؛ '));
  return lines.join('\n');
}

function progressText(doc, nowMs) {
  const s = doc && doc.stats; if (!s) return null;
  const L = ['<b>پیشرفت تو</b>' + (s.name ? ' — ' + esc(s.name) : ''), ''];
  L.push('تلاش‌ها: ' + fa(s.attempts) + ' · درست: ' + fa(s.correct) + ' (' + fa(pct(s.correct, s.attempts)) + '٪)');
  L.push('رشتهٔ روزانه: ' + fa(s.streak) + ' روز (بهترین: ' + fa(s.best) + ')');
  L.push('زمان مطالعه: ' + hm(s.minutes));
  if (s.weak && s.weak.length) L.push('', '🔻 نیاز به کار: ' + s.weak.map((x) => esc(x[0]) + ' ' + fa(x[1]) + '٪').join('، '));
  if (s.strong && s.strong.length) L.push('🔺 نقطه‌های قوت: ' + s.strong.map((x) => esc(x[0]) + ' ' + fa(x[1]) + '٪').join('، '));
  if (doc.exam && doc.exam.v) { const d = daysUntil(doc.exam.v, nowMs); if (d !== null) L.push('', '📅 تا آزمون: ' + (d > 0 ? fa(d) + ' روز' : d === 0 ? 'امروز' : 'گذشته')); }
  return L.join('\n');
}

/* A plan built only from the student's own numbers (no AI, no invention): weakest topic first, then a lighter strong-topic review, then open tasks. */
function planText(doc, nowMs) {
  const s = doc && doc.stats, goal = (doc && doc.goal && doc.goal.v) || 45;
  if (!s) return null;
  const weak = (s.weak || []).slice(0, 2), strong = (s.strong || [])[0], open = openTasks(doc).slice(0, 4);
  const blocks = [], first = Math.round(goal * 0.5 / 5) * 5, second = Math.round(goal * 0.3 / 5) * 5;
  if (weak[0]) blocks.push(fa(first) + ' دقیقه تمرین «' + esc(weak[0][0]) + '» (الان ' + fa(weak[0][1]) + '٪)');
  if (weak[1]) blocks.push(fa(second) + ' دقیقه تمرین «' + esc(weak[1][0]) + '» (الان ' + fa(weak[1][1]) + '٪)');
  if (strong) blocks.push(fa(Math.max(5, goal - first - (weak[1] ? second : 0))) + ' دقیقه مرور سبک «' + esc(strong[0]) + '» تا از یادت نره');
  if (!blocks.length) blocks.push(fa(goal) + ' دقیقه تمرین از هر مبحثی که امروز حس بهتری بهش داری');
  const L = ['<b>برنامهٔ امروز</b> — هدف: ' + fa(goal) + ' دقیقه', ''];
  blocks.forEach((b, i) => L.push(fa(i + 1) + ') ' + b));
  if (open.length) { L.push('', 'تسک‌های بازت:'); open.forEach((t) => L.push('• ' + esc(t.t))); }
  if (doc.exam && doc.exam.v) { const d = daysUntil(doc.exam.v, nowMs); if (d !== null && d >= 0) L.push('', '📅 ' + fa(d) + ' روز تا آزمون'); }
  return L.join('\n');
}
