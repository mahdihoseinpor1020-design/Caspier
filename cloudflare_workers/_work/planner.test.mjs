// Konkur study planner («برنامه‌ریز کنکور کاسپیر»): the shared engine (planner_core.js), back-planned phases, Jalali dates,
// catch-up after missed days, the coach's morning plan, the agent's `plan` actions in the bot (caller's account only,
// confirm before writes), the platform route (/api/planner, per-user), and the brand rule.
// Run: node --test cloudflare_workers/_work/planner.test.mjs   (after python3 cloudflare_workers/_work/build.py)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");
const rd = (p) => fs.readFileSync(path.join(repo, p), "utf8");
const CORE = rd("cloudflare_workers/_work/planner_core.js");
const LEARN = rd("cloudflare_workers/_work/learn_port.js");
const LM = rd("platform/caspier-server/worker/parts/58-learner-model.mjs");
const COACH = rd("cloudflare_workers/_work/coach.js");
const ROUTE = rd("platform/caspier-server/worker/parts/66-planner.mjs");
const BOTP = rd("cloudflare_workers/_work/planner_bot.js");
const UI = rd("platform/caspier-src/app/modules/planner.js");

// eslint-disable-next-line no-new-func
const K = new Function(`${LEARN}\n${CORE}\nreturn { kpBuild, kpPatch, kpSettings, kpPhases, kpParseDate, kpJalali, kpJ2G, kpG2J, kpDayIso, kpParseDurationSeconds, kpCoachPlan, kpCoachCopy, kpDayText, learnState, LEARN_TOPICS };`)();
const T = (iso) => Date.parse(iso);
const NOW = T("2026-12-07T08:00:00+03:30"); // Monday in Tehran
const S0 = (extra = {}) => K.learnState({ attempts: 0, ...extra });

test("Jalali ⇄ Gregorian and date parsing (Persian digits, slashes, bad dates)", () => {
  assert.deepEqual(K.kpJ2G(1406, 4, 10), [2027, 7, 1]);
  assert.deepEqual(K.kpG2J(2027, 7, 1), [1406, 4, 10]);
  assert.deepEqual(K.kpJ2G(1405, 1, 1), [2026, 3, 21]);
  assert.equal(K.kpParseDate("۱۴۰۶/۰۴/۱۰"), "2027-07-01");
  assert.equal(K.kpParseDate("2027-06-15"), "2027-06-15");
  assert.equal(K.kpParseDate("1406-07-31"), null, "second-half months have 30 days");
  assert.equal(K.kpParseDate("2027-02-30"), null);
  assert.equal(K.kpParseDate("hello"), null);
  assert.equal(K.kpJalali("2027-07-01"), "۱۰ تیر ۱۴۰۶");
  assert.equal(K.kpDayIso(T("2026-12-06T21:00:00Z")), "2026-12-07", "Tehran day rolls over at 20:30 UTC");
});

test("canonical duration parser normalizes Persian, Arabic and Latin digits", () => {
  assert.equal(K.kpParseDurationSeconds("۱۵ دقیقه و نیم"),930); assert.equal(K.kpParseDurationSeconds("15 دقیقه و نیم"),930);
  assert.equal(K.kpParseDurationSeconds("۱۵ دقیقه و ۳۰ ثانیه"),930); assert.equal(K.kpParseDurationSeconds("٢ ساعت و ١٠ دقیقه"),7800);
  assert.equal(K.kpParseDurationSeconds("2 hours 10 minutes"),7800);
  for(const x of ["نیم ساعت","15 minutes and maybe","0 دقیقه","۱۵ دقیقه ۲۰ دقیقه","999999 ساعت"]) assert.equal(K.kpParseDurationSeconds(x),null,x);
});

test("phases are back-planned from the exam and cover every day exactly once", () => {
  const ph = K.kpPhases("2026-12-07", "2027-07-01");
  assert.deepEqual(ph.map((p) => p.key), ["core", "review", "final"]);
  assert.deepEqual(K.kpPhases("2026-12-07", "2027-12-01").map((p) => p.key), ["foundation", "core", "review", "final"], "a long horizon starts with foundation");
  assert.equal(ph[0].from, "2026-12-07");
  assert.equal(ph.at(-1).to, "2027-06-30");
  assert.equal(ph.at(-1).days, 14);
  assert.equal(ph.reduce((s, p) => s + p.days, 0), 206);
  for (let i = 1; i < ph.length; i++) assert.equal(Date.parse(ph[i].from) - Date.parse(ph[i - 1].to), 864e5);
  const short = K.kpPhases("2027-06-01", "2027-07-01");
  assert.ok(!short.some((p) => p.key === "foundation"), "no foundation phase a month out");
});

test("engine: default exam is an estimate, plan follows settings, real data only", () => {
  const v = K.kpBuild({ S: S0(), settings: {}, topics: K.LEARN_TOPICS, now: NOW });
  assert.equal(v.exam.source, "estimate");
  assert.equal(v.exam.official, false);
  assert.ok(v.notes.some((n) => /تخمینی/.test(n)), "the UI/bot is told the date is an estimate");
  assert.equal(v.week.length, 7);
  assert.equal(v.data.measured, 0, "nothing measured → nothing claimed");
  assert.ok(v.priorities.every((p) => p.measured === false && p.m === null));
  const own = K.kpBuild({ S: S0(), settings: { exam: "1406/04/10", mins: 240, off: [6], pomo: 25 }, topics: K.LEARN_TOPICS, now: NOW });
  assert.equal(own.exam.source, "plan");
  assert.equal(own.exam.iso, "2027-07-01");
  const fri = own.week.find((d) => d.weekday === "جمعه");
  assert.equal(fri.off, true, "the student's day off");
  const work = own.week.find((d) => !d.off);
  assert.ok(work.total >= 200 && work.total <= 270, `day total ${work.total}`);
  assert.ok(work.blocks.every((b) => b.why && b.id && b.min > 0), "every block has a reason and an id");
});

test("engine: measured weakness × Konkur weight drives the priorities", () => {
  const bio = K.LEARN_TOPICS.find((t) => t.subject === "biology");
  const math = K.LEARN_TOPICS.find((t) => t.subject === "math");
  const S = S0({
    attempts: 40,
    mastery: { [bio.title]: 20, [math.title]: 95 },
    history: { a: { topic: bio.title, attempts: 12, box: 1, dueAt: NOW - 1000, lastAt: NOW - 864e5 }, b: { topic: math.title, attempts: 12, box: 4, lastAt: NOW - 864e5 } },
  });
  const v = K.kpBuild({ S, settings: {}, topics: K.LEARN_TOPICS, now: NOW });
  const bioRows = v.priorities.filter((p) => p.subject === "biology");
  assert.ok(bioRows.length && bioRows[0].title === bio.title && bioRows[0].measured && bioRows[0].m === 20, "the measured weak chapter leads its subject");
  assert.ok(!v.priorities.slice(0, 3).some((p) => p.title === math.title));
  assert.equal(v.review.due, 1, "the Leitner card that is due");
});

test("catch-up: a missed day spreads the backlog over the next days (≤ +20% a day)", () => {
  const start = "2026-12-03";
  const base = K.kpBuild({ S: S0(), settings: { start, mins: 180 }, topics: K.LEARN_TOPICS, now: NOW });
  assert.ok(base.catchup.missedDays >= 1, "days with no answers count as missed");
  const p = K.kpPatch({ start, mins: 180 }, { skip: true }, NOW);
  assert.ok(p.settings.skips.includes("2026-12-07"));
  const v = K.kpBuild({ S: S0(), settings: p.settings, topics: K.LEARN_TOPICS, now: NOW });
  assert.ok(v.catchup.note && /عقب/.test(v.catchup.note));
  const extra = v.week.slice(1).filter((d) => d.blocks.some((b) => b.kind === "catchup"));
  assert.ok(extra.length >= 1 && extra.length <= 5);
  for (const d of extra) assert.ok(d.total <= 180 + 36 + 5, `day ${d.iso} total ${d.total}`);
});

test("settings patch: validation, ticks, restart", () => {
  assert.equal(K.kpPatch({}, { exam: "2026-12-09" }, NOW).error, "bad_exam", "less than a week away");
  assert.equal(K.kpPatch({}, { exam: "1410/01/01" }, NOW).error, "bad_exam", "more than two years away");
  assert.equal(K.kpPatch({}, { hours: 5 }, NOW).settings.mins, 300);
  assert.equal(K.kpPatch({}, { mins: 5000 }, NOW).settings.mins, 720);
  assert.deepEqual(K.kpPatch({}, { off: [6, 6, 9, 0] }, NOW).settings.off, [6, 0]);
  const d = K.kpPatch({}, { done: { day: "2026-12-07", id: "261207-0" } }, NOW).settings;
  assert.deepEqual(d.done["2026-12-07"], ["261207-0"]);
  assert.deepEqual(K.kpSettings(K.kpPatch(d, { done: { day: "2026-12-07", id: "261207-0", undo: true } }, NOW).settings).done, {});
  assert.equal(K.kpPatch({ start: "2026-11-01" }, { restart: true }, NOW).settings.start, "2026-12-07");
  const copy = K.kpCoachCopy(K.kpSettings({ exam: "2027-07-01", mins: 200, done: { "2026-12-07": ["x"] } }));
  assert.equal(copy.done, undefined, "the coach's copy stays compact");
});

test("coach: the morning plan uses the Konkur plan when the student has one", () => {
  const prelude = `const fa = (n) => Number(n).toLocaleString("fa-IR");
const SUBJECT_KEYS = ["biology", "chemistry", "physics", "math"];
function isAdminUser() { return false; }
const proInt = (v, d, lo, hi) => { const x = parseInt(v, 10); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
const BRAND_SAFE_RULES = ""; function brandSafe(t) { return t; }`;
  // eslint-disable-next-line no-new-func
  const C = new Function(`${prelude}\n${LEARN}\n${CORE}\n${COACH}\nreturn { coachPlan, coachPlanLines, learnState };`)();
  const S = C.learnState({});
  const kp = C.coachPlan({ kp: { on: true, exam: "2027-07-01", mins: 180 } }, S, [], NOW);
  assert.equal(kp.kp, true);
  assert.match(C.coachPlanLines(kp), /روز تا کنکور/);
  const plain = C.coachPlan({ kp: { on: false } }, S, [], NOW);
  assert.equal(plain.kp, undefined, "a stopped plan falls back to the usual coach plan");
});

test("registry: plan group, date params validated, never an account id", async () => {
  const reg = rd("platform/caspier-server/worker/parts/65-agent.mjs");
  const R = await import("data:text/javascript;base64," + Buffer.from(reg + "\nexport { AGR_BY_ID, agrValidate, agrNavIntent, AGR_SCREENS };").toString("base64"));
  const mk = R.AGR_BY_ID.get("plan.make");
  assert.ok(mk && mk.confirm);
  assert.deepEqual(R.agrValidate(mk, { hours: "۵", exam_date: "۱۴۰۶/۴/۱۰", weekday: "fri", user_id: "x" }), { hours: 5, exam_date: "1406-04-10", weekday: "fri" });
  assert.deepEqual(R.agrValidate(mk, { exam_date: "tomorrow", weekday: "funday", hours: 99 }), { hours: 12 });
  for (const id of ["plan.adjust", "plan.catchup", "plan.stop"]) assert.equal(R.AGR_BY_ID.get(id).confirm, true, `${id} confirms`);
  assert.equal(R.AGR_BY_ID.get("plan.today").screen, "plan");
  assert.deepEqual(R.agrNavIntent("برنامه‌ریز رو باز کن"), { screen: "plan", action: "plan.week" });
});

test("platform route: session's own account, CSRF-free GET, validated writes, coach copy", async () => {
  class HttpError extends Error { constructor(status, code, extra) { super(code); this.status = status; this.code = code; Object.assign(this, extra || {}); } }
  // eslint-disable-next-line no-new-func
  const mk = new Function("HttpError", `${LEARN}\n${LM}\n${CORE}\n${ROUTE}\nreturn createPlanner;`)(HttpError);
  const calls = [];
  const store = new Map();
  const coach = new Map();
  const db = {
    rpc: async (fn, p) => {
      calls.push([fn, p]);
      if (fn === "student_plan_get") return store.get(p.user_id) || { found: false, version: 0, data: {} };
      if (fn === "student_plan_put") { const cur = store.get(p.user_id); const v = cur ? cur.version : 0; if (p.expected_version !== v) return { ok: false, reason: "conflict" }; store.set(p.user_id, { found: true, version: v + 1, data: p.data }); return { ok: true, version: v + 1 }; }
      if (fn === "learn_state_get") return { version: 1, data: {} };
      if (fn === "coach_get") return coach.has(p.tg_id) ? { found: true, enabled: true, profile: coach.get(p.tg_id) } : { found: false };
      if (fn === "coach_save") { coach.set(p.tg_id, p.profile); return { found: true }; }
      return [];
    },
  };
  const P = mk({ log: () => {}, limit: async () => {} });
  const A = { user_id: "aaaaaaaa-0000-4000-8000-000000000001", tg_id: "4242" };
  const B = { user_id: "bbbbbbbb-0000-4000-8000-000000000002", tg_id: "5151" };
  const call = (s, method, p, body) => P.route({ method, path: p, request: {}, env: {}, db, s, readJson: async () => body || {} });
  const g = await call(A, "GET", "/api/planner");
  assert.equal(g.ok, true);
  assert.equal(g.exam.source, "estimate");
  await assert.rejects(call(A, "POST", "/api/planner/settings", { exam: "2026-12-08" }), (e) => e.status === 400 && e.code === "bad_exam");
  const w = await call(A, "POST", "/api/planner/settings", { exam: "1406/04/10", mins: 240, off: [6] });
  assert.equal(w.persisted, true);
  assert.equal(w.exam.iso, "2027-07-01");
  assert.equal(coach.get("4242").kp.mins, 240, "copied to the student's own coach row");
  assert.ok(!coach.has("5151"));
  const other = await call(B, "GET", "/api/planner");
  assert.equal(other.exam.source, "estimate", "B never sees A's plan");
  assert.ok(calls.filter(([fn]) => fn.startsWith("student_plan")).every(([, p]) => p.user_id === A.user_id || p.user_id === B.user_id));
  const m = await call(A, "POST", "/api/planner/missed", {});
  assert.ok(m.settings.skips.length === 1);
  assert.equal(await call(A, "POST", "/api/planner/nope", {}), undefined);
});

test("platform planner uses profile service date and account scope", async () => {
  class HttpError extends Error { constructor(status, code, extra) { super(code); this.status = status; this.code = code; Object.assign(this, extra || {}); } }
  // eslint-disable-next-line no-new-func
  const make = new Function("HttpError", `${LEARN}\n${LM}\n${CORE}\n${ROUTE}\nreturn createPlanner;`)(HttpError);
  const userId = "22222222-3333-4444-8555-666666666666";
  let reads = 0;
  const profile = { grade: 12, stream: "riazi", target: "konkur", examDateISO: "2027-04-10", prefs: { style: "normal", pace: "normal" } };
  const planner = make({
    log: () => {}, limit: async () => {},
    prof: { read: async (_db, uid, state) => { reads++; assert.equal(uid, userId); assert.ok(state && typeof state === "object"); return { profile, model: { habits: { bestHour: 19 } } }; } },
  });
  const db = { rpc: async (fn) => {
    if (fn === "student_plan_get" || fn === "learn_state_get") return { found: false, version: 0, data: {} };
    if (fn === "coach_get") return { found: false };
    if (fn === "learn_exam_list" || fn === "exam_mock_list") return [];
    if (fn === "tutor_profile_get") return { data: null };
    return [];
  } };
  const view = await planner.route({ method: "GET", path: "/api/planner", request: {}, env: {}, db, s: { user_id: userId, tg_id: "4242" }, readJson: async () => ({}) });
  assert.equal(reads, 1);
  assert.equal(view.exam.iso, "2027-04-10");
  assert.equal(view.exam.source, "profile", "a profile date must not be mislabeled as an estimate");
  const unavailable = make({ log: () => {}, limit: async () => {}, prof: { read: async () => { throw new Error("profile_backend_unavailable"); } } });
  await assert.rejects(unavailable.route({ method: "GET", path: "/api/planner", request: {}, env: {}, db, s: { user_id: userId, tg_id: "4242" }, readJson: async () => ({}) }), /profile_backend_unavailable/);
});

// ---------------------------------------------------------------------------- the bot: agent `plan` actions end to end
const UID = "4242";
const PUID = "11111111-2222-4333-8444-555555555555";
async function world() {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { GEMINI_API_KEY: "k".repeat(30) } });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  w.db.members.set("5151", member("5151", { first_name: "نوید", screening_stage: "admitted", app_access_granted: true }));
  const L = { plan: null, puts: [], rate: new Map() };
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J(P(b).tg_id === UID ? { linked: true, user_id: PUID, status: "approved" } : { linked: false }),
    caspier_platform_link: (b, J) => J({ ok: false, reason: "not_member" }),
    learn_state_get: (b, J) => J({ version: 1, data: {} }),
    student_plan_get: (b, J) => J(L.plan ? { found: true, version: L.plan.version, data: L.plan.data } : { found: false, version: 0, data: {} }),
    student_plan_put: (b, J) => {
      const p = P(b);
      L.puts.push(p);
      const v = L.plan ? L.plan.version : 0;
      if (p.expected_version !== v) return J({ ok: false, reason: "conflict" });
      L.plan = { version: v + 1, data: p.data };
      return J({ ok: true, version: v + 1 });
    },
    learn_recent_attempts: (b, J) => J([]),
    caspier_premium_status: (b, J) => J({ active: false }),
    settings_all: (b, J) => J({}),
    rate_hit: (b, J) => {
      const p = P(b);
      const n = (L.rate.get(p.key) || 0) + 1;
      L.rate.set(p.key, n);
      return J({ allowed: n <= p.limit, count: n, limit: p.limit });
    },
  });
  let next = null;
  w.setGemini((body, J) => J(next));
  return { w, L, model: (call) => (next = { candidates: [{ content: { parts: [{ functionCall: call }] } }] }) };
}
const msg = (from, text) => ({ update_id: Math.floor(Math.random() * 1e9), message: { message_id: Math.floor(Math.random() * 1e6), chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" }, date: Math.floor(Date.now() / 1000), text } });
const press = (from, data) => ({ update_id: Math.floor(Math.random() * 1e9), callback_query: { id: `cb${Math.random()}`, from: { id: Number(from), first_name: "T" }, data, message: { message_id: 77, chat: { id: Number(from), type: "private" } } } });
async function send(w, u) { const r = await w.webhook(u); assert.equal(r.status, 200); await w.settle(); }
const outs = (w, chat) => w.T.calls.filter((c) => (c.method === "sendMessage" || c.method === "editMessageText") && String(c.body.chat_id) === String(chat)).map((c) => c.body);
const last = (w, chat) => outs(w, chat).at(-1);
const btns = (m) => (m?.reply_markup?.inline_keyboard || []).flat();

test("bot: «برنامهٔ هفته» reads the caller's plan; «بساز» asks first, then saves for the caller only", async () => {
  const { w, L, model } = await world();
  model({ name: "plan", args: { op: "week" } });
  await send(w, msg(UID, "برنامه کنکور این هفته‌م چیه"));
  assert.match(last(w, UID).text, /برنامهٔ کنکور این هفته/);
  assert.match(last(w, UID).text, /تخمینی/);
  assert.equal(L.puts.length, 0);
  model({ name: "plan", args: { op: "make", hours: 5, exam_date: "1406/04/10", weekday: "fri", user_id: "5151" } });
  await send(w, msg(UID, "یه برنامه کنکور بساز روزی ۵ ساعت جمعه‌ها استراحت"));
  const ask = last(w, UID);
  assert.match(ask.text, /انجامش بدم؟/);
  assert.match(ask.text, /۵ ساعت/);
  assert.equal(L.puts.length, 0, "nothing saved before the confirm");
  await send(w, press(UID, btns(ask)[0].callback_data));
  assert.equal(L.puts.length, 1);
  assert.equal(L.puts[0].user_id, PUID, "always the caller's own account");
  assert.equal(L.plan.data.mins, 300);
  assert.equal(L.plan.data.exam, "2027-07-01");
  assert.deepEqual(L.plan.data.off, [6]);
  assert.match(last(w, UID).text, /برنامهٔ کنکورت ساخته شد/);
  assert.equal(outs(w, "5151").length, 0, "nothing reached the other account");
});

test("brand rule: only «کاسپیر» reaches students from the planner", () => {
  const bad = /gemini|google|openai|gpt|claude|anthropic|جمینی|گوگل/i;
  const strs = (src) => [...src.matchAll(/(["'`])((?:\\.|(?!\1).)*?[\u0600-\u06ff](?:\\.|(?!\1).)*?)\1/g)].map((m) => m[2]).join("\n");
  for (const [f, src] of [["planner_core.js", CORE], ["planner_bot.js", BOTP], ["66-planner.mjs", ROUTE], ["planner.js", UI]]) assert.ok(!bad.test(strs(src)), `${f} user-facing text`);
  const v = K.kpBuild({ S: S0(), settings: {}, topics: K.LEARN_TOPICS, now: NOW });
  assert.ok(!bad.test(JSON.stringify(v)));
  assert.ok(/کاسپیر/.test(UI));
});

test("a day that does not exist is rejected, not slid forward (۳۰ اسفند in a non-leap year)", () => {
  assert.equal(K.kpParseDate("1405-12-30"), null, "1405 is not a leap year: Esfand has 29 days");
  assert.equal(K.kpParseDate("1405-12-29"), "2027-03-20");
  assert.equal(K.kpParseDate("1403-12-30"), "2025-03-20", "1403 IS a leap year");
});

test("a planned day never exceeds the student's minutes (pomodoro never inflates a short day); catch-up is not double counted", () => {
  const topics = K.LEARN_TOPICS;
  const S = S0();
  S.history = { h1: { topic: topics[0].title, attempts: 3, lastAt: NOW - 864e5, dueAt: NOW - 3600e3, box: 1 } }; // something is due → a review block is planned
  S.mastery = { [topics[0].title]: 40 };
  for (const mins of [30, 45, 60, 75, 90, 120, 180]) {
    for (const pomo of [25, 50]) {
      const plan = K.kpBuild({ now: NOW, S, topics, settings: { exam: "2027-07-01", mins, pomo, off: [6], start: "2026-12-07" }, exams: [], placement: null, days: 7 });
      for (const d of plan.week) {
        if (d.off) continue;
        const regular = d.blocks.filter((b) => b.kind !== "catchup" && b.kind !== "mock" && b.kind !== "analysis").reduce((s, b) => s + b.min, 0);
        if (d.blocks.some((b) => b.kind === "mock")) continue; // a mock exam day is its own shape
        assert.ok(regular <= mins, `${d.iso}: ${regular} min planned for a ${mins}-min day (pomo ${pomo})`);
        if (mins >= 60) assert.ok(regular >= mins * 0.6, `${d.iso}: only ${regular} of ${mins} min used`);
      }
    }
  }
});

// every block says HOW to work it (retrieval, worked examples, error analysis); the long day text shows it, the short one does not
test("KM1 plan blocks carry a study method and the detailed text prints it", () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "planner_core.js"), "utf8");
  const a = src.indexOf("const KP_METHOD"), b = src.indexOf("function kpBuild(input)");
  const m = new Function(src.slice(a, b) + "; return { kpMethod, KP_METHOD };")();
  assert.match(m.kpMethod({ kind: "learn", topic: { subject: "math" } }), /مثال حل‌شده/);
  assert.match(m.kpMethod({ kind: "learn", subject: "biology" }), /از حفظ/);
  for (const k of ["test", "review", "mock", "analysis", "catchup"]) assert.ok(m.kpMethod({ kind: k }).length > 20, k);
  assert.equal(m.kpMethod({ kind: "unknown" }), "");
  assert.ok(src.includes("b.how = how"), "attached to every day of the week view");
});
