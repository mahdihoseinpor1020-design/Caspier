// «پروندهٔ من» in the bot: grade/stream onboarding on /menu (skippable), practice filtered by the scope, and the nightly
// learning tick (Tehran 02:00–05:00 on the every-minute trigger): claim → algorithms → commit, unchanged students skipped,
// ONE batched AI call, quota guard skip, silent no-op outside the window and before the SQL is run.
// Run: node --test cloudflare_workers/_work/personal.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const UID = "4242";
const PUID = "11111111-2222-4333-8444-555555555555";
const NIGHT_AT = Date.parse("2026-12-05T22:40:00Z"); // 02:10 Tehran, 6 Dec
const DAY_AT = Date.parse("2026-12-05T10:00:00Z");

async function world(opts = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, ...opts });
  globalThis.fetch = w.mockFetch;
  w.mods = mods;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  return w;
}
function installLearning(w, data = {}) {
  const L = { state: { version: 1, data }, puts: [], profilePuts: [], picks: [] };
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J({ linked: true, user_id: PUID, status: "approved" }),
    learn_state_get: (b, J) => J({ version: L.state.version, data: L.state.data }),
    learn_state_put: (b, J) => {
      const p = P(b);
      if (p.expected_version !== L.state.version) return J({ ok: false, reason: "conflict" });
      L.state = { version: L.state.version + 1, data: p.state };
      L.puts.push(p);
      return J({ ok: true, version: L.state.version });
    },
    student_profile_get: (b, J) => J({ found: !!L.profile, version: L.pv | 0, profile: L.profile || {}, model: {}, memory: [] }),
    student_profile_put: (b, J) => {
      L.profilePuts.push(P(b).profile);
      L.profile = P(b).profile;
      L.pv = (L.pv | 0) + 1;
      return J({ ok: true, version: L.pv });
    },
    learn_bank_counts: (b, J) => J({ "b10-2": 5, "p10-1": 5, "c10-1": 5, "m11-1": 5, "p12-2": 5 }),
    learn_pick: (b, J) => {
      L.picks.push(P(b).topic_ids);
      return J({ ok: true, serve_id: "bbbbbbbb-0000-4000-8000-000000000001", question: { id: "q1", subject: "physics", topic_id: "p10-1", topic: "فیزیک و اندازه‌گیری", concept: "یکا", difficulty: "easy", stem: "سؤال یکا؟", options: ["a", "b", "c", "d"] }, pool: 5 });
    },
    learn_recent_attempts: (b, J) => J([]),
    caspier_premium_status: (b, J) => J({ active: false }),
    settings_all: (b, J) => J({}),
    rate_hit: (b, J) => J({ allowed: true }),
  });
  return L;
}
const msg = (text) => ({ update_id: Math.floor(Math.random() * 1e9), message: { message_id: Math.floor(Math.random() * 1e6), chat: { id: Number(UID), type: "private" }, from: { id: Number(UID), first_name: "سارا" }, date: Math.floor(Date.now() / 1000), text } });
const press = (data) => ({ update_id: Math.floor(Math.random() * 1e9), callback_query: { id: `cb${Math.random()}`, from: { id: Number(UID), first_name: "سارا" }, data, message: { message_id: 77, chat: { id: Number(UID), type: "private" } } } });
async function send(w, u) {
  const r = await w.webhook(u);
  assert.equal(r.status, 200);
  await w.settle();
}
const lastOut = (w) => w.T.calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").at(-1).body;
const btn = (out, re) => (out.reply_markup?.inline_keyboard || []).flat().find((b) => re.test(b.text));

test("onboarding: the first /menu after admission asks grade → stream → goal, saves profile + learn_state mirror; practice follows the scope", async () => {
  const w = await world();
  const L = installLearning(w, {});
  await send(w, msg("/menu"));
  let out = lastOut(w);
  assert.match(out.text, /پایه‌ت چنده/);
  assert.ok(btn(out, /بعداً/), "skippable");
  await send(w, press(btn(out, /^دهم$/).callback_data));
  out = lastOut(w);
  assert.match(out.text, /رشته‌ت/);
  await send(w, press(btn(out, /ریاضی/).callback_data));
  out = lastOut(w);
  assert.match(out.text, /هدف اصلیت/);
  assert.equal(L.profilePuts.at(-1).grade, 10);
  assert.equal(L.profilePuts.at(-1).stream, "riazi");
  assert.equal(L.state.data.personal.stream, "riazi", "mirrored into learn_state");
  assert.equal(L.state.data.subject, "کنکور ریاضی");
  await send(w, press(btn(out, /کنکور/).callback_data));
  out = lastOut(w);
  assert.match(out.text, /پایهٔ دهم · ریاضی · کنکور/);
  assert.ok(L.state.data.examDateISO, "an editable default exam date");
  // the practice picker shows only the stream's subjects; auto practice picks only grade-10 riazi chapters
  await send(w, press(btn(out, /تمرین هوشمند/).callback_data));
  out = lastOut(w);
  assert.ok(!btn(out, /زیست/), "no biology for riazi");
  assert.ok(btn(out, /فیزیک/));
  await send(w, press(btn(out, /انتخاب خودکار/).callback_data));
  const ids = L.picks.at(-1);
  assert.ok(ids.length && ids.every((id) => /^(p10|c10|m10)-/.test(id)), `scope: ${ids}`);
  // already onboarded: /menu shows the menu directly
  await send(w, msg("/menu"));
  assert.doesNotMatch(lastOut(w).text, /پایه‌ت چنده/);
});

test("onboarding «بعداً»: the menu opens and the question is not repeated right away", async () => {
  const w = await world();
  const L = installLearning(w, {});
  await send(w, msg("/menu"));
  await send(w, press(btn(lastOut(w), /بعداً/).callback_data));
  assert.match(lastOut(w).text, /هر وقت خواستی/);
  assert.ok(L.state.data.personal.skippedAt);
  await send(w, msg("/menu"));
  assert.doesNotMatch(lastOut(w).text, /پایه‌ت چنده/);
});

// ------------------------------------------------------------------ nightly learning
function rowsFor(n, endSec) {
  const out = [];
  for (let i = 0; i < n; i++) out.push([endSec - (n - i) * 1800, i % 3 ? 1 : 0, i % 3, `مفهوم ${i % 4}`, i % 2 ? "دینامیک" : "حواس", 40, 0]);
  return out;
}
function installNight(w, students, opts = {}) {
  const N = { claims: [], commits: [], released: false };
  let handed = false;
  Object.assign(w.db.rpc, {
    student_nightly_claim: (b, J) => {
      N.claims.push(b.p);
      if (opts.missing) return J({ code: "PGRST202", message: "not found" }, 404);
      const rows = handed ? [] : students;
      handed = true;
      return J({ ok: true, token: "aaaaaaaa-0000-4000-8000-00000000000a", rows, run: { ai_used: opts.aiUsed | 0 } });
    },
    student_nightly_commit: (b, J) => {
      N.commits.push(b.p);
      return J({ ok: true, done: b.p.items.filter((x) => !x.error).length });
    },
    infra_usage_get: (b, J) => J({ metrics: opts.aiToday ? { "bot.ai": opts.aiToday } : {}, db_bytes: 1000 }),
  });
  return N;
}
const student = (id, n, extra = {}) => ({
  user_id: id, version: 1, profile: { grade: 12, stream: "tajrobi", target: "konkur" }, model: {}, memory: [],
  state: { version: 2, data: { attempts: n, history: { "مفهوم 1": { box: 2, lastAt: NIGHT_AT - 864e5, dueAt: NIGHT_AT + 2 * 864e5, topic: "حواس" } } } },
  rows: rowsFor(n, Math.floor(NIGHT_AT / 1000) - 3600), ...extra,
});
async function tick(w, at) {
  await w.run("bot:minute", async () => {
    await w.mods.bot.default.scheduled({ cron: "* * * * *", scheduledTime: at }, w.env, w.ctx);
    await w.settle();
  });
}

test("nightly: outside the window nothing is called; inside, claim → model → ONE batched AI call → commit (unchanged student skipped)", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const unchangedRows = rowsFor(12, Math.floor(NIGHT_AT / 1000) - 7200);
  const lastIso = new Date(unchangedRows.at(-1)[0] * 1000).toISOString();
  const stale = student("u3", 12, { rows: unchangedRows, model: { v: 1, stats: { attempts: 12, lastAt: lastIso }, profileKey: "12|tajrobi|konkur|||" } });
  const N = installNight(w, [student("u1", 30), student("u2", 25), stale]);
  let calls = 0, prompt = "";
  w.setGemini((b, J) => {
    calls++;
    prompt = b.contents.at(-1).parts[0].text;
    return J({ candidates: [{ content: { parts: [{ text: "1| تو عصرها تمرکز بهتری داری و این عالیه. | مرور کوتاه حواس رو جدی بگیر.\n2| تو منظم پیش میری. | سراغ دینامیک برو." }] } }] });
  });
  await tick(w, DAY_AT);
  assert.equal(N.claims.length, 0, "daytime: no claim");
  await tick(w, NIGHT_AT + 60e3); // 02:11 → not a tick minute (every 2)
  assert.equal(N.claims.length, 0);
  await tick(w, NIGHT_AT);
  assert.equal(N.claims.length, 1);
  assert.equal(N.claims[0].night, "2026-12-06");
  const c = N.commits[0];
  assert.equal(c.items.length, 3);
  const [i1, i2, i3] = c.items;
  assert.ok(i1.model && i1.model.weak && i1.model.plan.days.length === 7, "model with weak topics and a 7-day plan");
  assert.ok(i1.model.habits && i1.model.srs, "habits + forgetting");
  assert.deepEqual(Object.keys(i3), ["user_id"], "unchanged student: nothing recomputed, no AI");
  assert.equal(calls, 1, "one AI call for the whole batch");
  assert.ok(prompt.length < 600, `compact prompt (${prompt.length})`);
  assert.doesNotMatch(prompt, /سارا|4242/);
  assert.equal(i1.notes.length, 2);
  assert.ok(i1.ai && i2.ai);
  assert.ok(w.maxSubrequests() < 50);
});

test("nightly: the AI is skipped near the daily quota; the deterministic part still runs", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const N = installNight(w, [student("u1", 30)], { aiToday: 1400 });
  let calls = 0;
  w.setGemini((b, J) => {
    calls++;
    return J({ candidates: [{ content: { parts: [{ text: "x" }] } }] });
  });
  await tick(w, NIGHT_AT);
  assert.equal(calls, 0);
  assert.ok(N.commits[0].items[0].model);
  assert.equal(N.commits[0].stats.ai_skipped, 1);
});

test("nightly: before the profile SQL is run the tick is a silent no-op", async () => {
  const w = await world();
  const N = installNight(w, [], { missing: true });
  await tick(w, NIGHT_AT);
  assert.equal(N.commits.length, 0);
});
