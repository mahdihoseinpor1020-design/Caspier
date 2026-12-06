// Weekly report («گزارش هفتگی», opt-out) and the richer /progress (exams_bot.js): Tehran week + Friday window, the report
// text from the learner state's counters, the every-minute cron batch under the Workers Free subrequest limit, the opt-out
// button and /weekly, and a safe no-op while RUN_THIS_EXAMS_IN_SUPABASE.sql is not run.
// Run: node --test cloudflare_workers/_work/exams_bot.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member, SUBREQ_LIMIT } from "./pro_harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UID = "4242";
const PUID = "11111111-2222-4333-8444-555555555555";
const FRI_1100 = Date.parse("2026-12-04T07:30:00Z"); // Friday 11:00 Tehran
const THU_1100 = FRI_1100 - 864e5;

function loadPure() {
  const learn = fs.readFileSync(path.join(__dirname, "learn_port.js"), "utf8");
  const ex = fs.readFileSync(path.join(__dirname, "exams_bot.js"), "utf8");
  // eslint-disable-next-line no-new-func
  return new Function(`${learn}\n${ex}\nreturn { exwWeekKey, exwInWindow, exwText, exwProgressLines, exWeekCompare, learnState, learnApply };`)();
}
const X = loadPure();

function activeState(now) {
  const S = X.learnState({ name: "سارا" });
  const q = (topic, concept) => ({ id: "q", topic, concept, subject: "biology", difficulty: "medium", mistake_kind: "careless", correct_index: 1, options: ["a", "b", "c", "d"], explanation: "e" });
  for (let i = 0; i < 12; i++) X.learnApply(S, q("گوارش و جذب مواد", "k" + (i % 3)), { correct: i % 3 !== 0, conf: "think", picked: i % 3 !== 0 ? 1 : 0, mode: "practice", elapsedMs: 35000, now: now - (i % 4) * 864e5 });
  for (let i = 0; i < 6; i++) X.learnApply(S, q("تبادلات گازی", "g" + i), { correct: true, conf: "think", picked: 1, mode: "practice", elapsedMs: 20000, now: now - 9 * 864e5 });
  return S;
}

test("Tehran week key (Saturday) and the Friday 10:00–21:59 window", () => {
  assert.equal(X.exwWeekKey(FRI_1100), "2026-11-28");
  assert.equal(X.exwWeekKey(Date.parse("2026-11-28T00:30:00Z")), "2026-11-28"); // Saturday 04:00 Tehran
  assert.equal(X.exwWeekKey(Date.parse("2026-11-27T19:00:00Z")), "2026-11-21"); // Friday 22:30 Tehran → still last week
  assert.equal(X.exwInWindow(FRI_1100), true);
  assert.equal(X.exwInWindow(THU_1100), false);
  assert.equal(X.exwInWindow(Date.parse("2026-12-04T06:00:00Z")), false); // Friday 09:30
  assert.equal(X.exwInWindow(Date.parse("2026-12-04T18:45:00Z")), false); // Friday 22:15
});

test("report text: real numbers only, Persian digits, week comparison, careless share, opt-out hint; nothing for an empty fortnight", () => {
  const S = activeState(FRI_1100);
  const t = X.exwText(S, "سارا", FRI_1100);
  assert.match(t, /گزارش هفتگی کاسپیر/);
  assert.match(t, /سلام سارا/);
  assert.match(t, /۱۲ سؤال جواب دادی \(هفتهٔ قبل ۶\)/);
  assert.match(t, /بی‌دقتی/);
  assert.match(t, /\/weekly/);
  assert.ok(!/[0-9]/.test(t.replace("/weekly", "")), "Persian digits only");
  assert.equal(X.exwText(X.learnState(null), "", FRI_1100), null);
  const lines = X.exwProgressLines(S, FRI_1100);
  assert.match(lines, /این هفته: ۱۲ سؤال/);
  assert.match(lines, /سطح تطبیقی/);
  assert.equal(X.exwProgressLines(X.learnState(null), FRI_1100), "");
});

// ------------------------------------------------------------------ with the bot (fake Telegram + fake Supabase)
let clockOffset = 0;
const realNow = Date.now.bind(Date);
function setClock(ms) {
  clockOffset = ms - realNow();
  Date.now = () => realNow() + clockOffset;
}
test.after(() => {
  Date.now = realNow;
});
async function world() {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false });
  globalThis.fetch = w.mockFetch;
  w.mods = mods;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  return w;
}
function installWeekly(w, S) {
  const st = { claims: 0, commits: [], prefs: new Map(), done: new Set() };
  const P = (b) => (b && b.p) || b || {};
  Object.assign(w.db.rpc, {
    exam_weekly_claim: (b, J) => {
      st.claims++;
      const p = P(b);
      if (st.done.has(UID + p.week)) return J({ claim_id: "c" + st.claims, rows: [] });
      st.done.add(UID + p.week);
      const m = w.db.members.get(UID);
      return J({ claim_id: "c" + st.claims, rows: [{ tg_id: UID, week: p.week, claim_id: "c" + st.claims, member: { status: m.status, app_access_granted: m.app_access_granted, screening_stage: m.screening_stage, first_name: m.first_name }, learn: S }] });
    },
    exam_weekly_commit: (b, J) => {
      st.commits.push(...(P(b).items || []));
      return J({ ok: true, updated: (P(b).items || []).length });
    },
    exam_weekly_pref: (b, J) => {
      const p = P(b);
      if ("off" in p) st.prefs.set(String(p.tg_id), !!p.off);
      return J({ off: !!st.prefs.get(String(p.tg_id)), linked: true });
    },
    exam_purge: (b, J) => J({ ok: true }),
    caspier_platform_link: (b, J) => J({ ok: true, user_id: PUID }),
  });
  return st;
}
async function minute(w) {
  const before = w.invocations.length;
  await w.run("bot:minute-cron", async () => {
    // a minute that is not the watchdog's
    let t = Date.now();
    while (Math.floor(t / 60000) % 15 === 0 || Math.floor(t / 60000) % 15 === 7) t += 60000;
    await w.mods.bot.default.scheduled({ cron: "* * * * *", scheduledTime: t }, w.env, w.ctx);
    await w.settle();
  });
  return w.invocations[before];
}
const outs = (w) => w.T.calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").map((c) => c.body);
const weeklyOut = (w) => outs(w).find((m) => /گزارش هفتگی کاسپیر/.test(m.text || ""));
const buttons = (m) => (m?.reply_markup?.inline_keyboard || []).flat();

test("Friday: one batch per minute sends the report under the subrequest limit; commit 'sent'; nothing outside the window", async () => {
  setClock(THU_1100);
  const w = await world();
  const st = installWeekly(w, activeState(FRI_1100));
  await minute(w);
  assert.equal(st.claims, 0, "Thursday: the weekly report does not even ask the database");
  setClock(FRI_1100);
  const inv = await minute(w);
  assert.equal(st.claims, 1);
  const m = weeklyOut(w);
  assert.ok(m, "the report was sent");
  assert.equal(String(m.chat_id), UID);
  assert.ok(buttons(m).some((b) => /نمی‌خوام/.test(b.text)), "opt-out button");
  assert.deepEqual(st.commits.map((x) => x.status), ["sent"]);
  assert.ok(inv.count < SUBREQ_LIMIT, `subrequests ${inv.count} < ${SUBREQ_LIMIT}`);
  await minute(w);
  assert.equal(outs(w).filter((x) => /گزارش هفتگی کاسپیر/.test(x.text || "")).length, 1, "once per week");
});

test("opt-out button and /weekly toggle the preference; without the SQL the cron is a one-call no-op", async () => {
  setClock(FRI_1100);
  const w = await world();
  const st = installWeekly(w, activeState(FRI_1100));
  await minute(w);
  const off = buttons(weeklyOut(w)).find((b) => /نمی‌خوام/.test(b.text));
  await w.webhook({ update_id: 9, callback_query: { id: "cb1", from: { id: Number(UID), first_name: "سارا" }, data: off.callback_data, message: { message_id: 7, chat: { id: Number(UID), type: "private" } } } });
  await w.settle();
  assert.equal(st.prefs.get(UID), true);
  assert.match(outs(w).at(-1).text, /خاموشه/);
  await w.webhook({ update_id: 10, message: { message_id: 8, chat: { id: Number(UID), type: "private" }, from: { id: Number(UID), first_name: "سارا" }, date: Math.floor(Date.now() / 1000), text: "/weekly" } });
  await w.settle();
  const on = buttons(outs(w).at(-1)).find((b) => /روشن کن/.test(b.text));
  assert.ok(on, "/weekly offers to turn it back on");

  const w2 = await world();
  let probes = 0;
  w2.db.rpc.exam_weekly_claim = (b, J) => { probes++; return new Response(JSON.stringify({ code: "PGRST202", message: "not found" }), { status: 404, headers: { "content-type": "application/json" } }); };
  await minute(w2);
  await minute(w2);
  assert.equal(probes <= 1, true, "the missing function is remembered for a while");
  assert.equal(weeklyOut(w2), undefined);
});
