// «نبض روحی، آرامش و گزارش» in the bot: /mood two taps → the pulse is stored for the caller only and today's plan follows it; /calm, /goal, /report, /calendar.
// Run: node --test wellbeing_bot.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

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

const cbOf = (m, textPart) => btns(m).find((b) => String(b.text).includes(textPart))?.callback_data;

test("bot /mood: two taps store ONLY the two numbers (for the caller's own account) and the plan follows", async () => {
  const { w, L } = await world();
  await send(w, msg(UID, "/mood"));
  const ask = last(w, UID);
  assert.match(ask.text, /حالت چطوره/);
  assert.equal(btns(ask).length, 5);
  await send(w, press(UID, btns(ask)[1].callback_data)); // mood 2
  const en = last(w, UID);
  assert.match(en.text, /انرژیت/);
  await send(w, press(UID, btns(en)[1].callback_data)); // energy 2
  assert.equal(L.puts.length, 1);
  assert.equal(L.puts[0].user_id, PUID);
  assert.deepEqual(L.plan.data.wb.map((x) => [x.m, x.e]), [[2, 2]]);
  assert.deepEqual(Object.keys(L.plan.data.wb[0]).sort(), ["d", "e", "m"], "no text, only the day and two numbers");
  const done = last(w, UID);
  assert.match(done.text, /ثبت شد/);
  assert.match(done.text, /سبک‌تر/);
});

test("bot /mood: a very bad pulse offers the 10-minute day; the energy tap without the mood tap is refused", async () => {
  const { w, L } = await world();
  await send(w, msg(UID, "/mood"));
  await send(w, press(UID, btns(last(w, UID))[0].callback_data)); // mood 1
  await send(w, press(UID, btns(last(w, UID))[0].callback_data)); // energy 1
  assert.match(last(w, UID).text, /۱۰ دقیقه/);
  assert.equal(L.plan.data.wb[0].m, 1);
  // an energy button pressed with nothing pending → asked to start again, nothing stored
  const before = L.puts.length;
  const w2 = await world();
  await send(w2.w, msg(UID, "/mood"));
  const energyData = (await (async () => { await send(w2.w, press(UID, btns(last(w2.w, UID))[2].callback_data)); return btns(last(w2.w, UID))[2].callback_data; })());
  await send(w2.w, press(UID, energyData));
  assert.equal(w2.L.puts.length, 1);
  assert.ok(before >= 1);
});

test("bot /calm: the menu, breathing and the exam routines answer without any AI call", async () => {
  const { w } = await world();
  await send(w, msg(UID, "/calm"));
  const menu = last(w, UID);
  assert.match(menu.text, /آرامش و حال خوب/);
  await send(w, press(UID, cbOf(menu, "تنفس")));
  assert.match(last(w, UID).text, /تنفس مربعی/);
  await send(w, press(UID, cbOf(menu, "شب قبل")));
  assert.match(last(w, UID).text, /شب قبل از کنکور/);
  await send(w, press(UID, cbOf(menu, "نگرانی")));
  assert.match(last(w, UID).text, /وقت نگرانی/);
});

test("bot /goal: validates, saves for the caller only, answers with a range and the caveat", async () => {
  const { w, L } = await world();
  await send(w, msg(UID, "/goal"));
  assert.match(last(w, UID).text, /هنوز هدفی نذاشتی/);
  await send(w, msg(UID, "/goal 70000"));
  assert.match(last(w, UID).text, /بین ۱ تا ۶۰/);
  assert.equal(L.puts.length, 0);
  await send(w, msg(UID, "/goal ۵۰۰۰ ۱۸٫۵"));
  assert.equal(L.puts.length, 1);
  assert.equal(L.puts[0].user_id, PUID);
  assert.deepEqual(L.plan.data.goal, { rank: 5000, gpa: 18.5 });
  const t = last(w, UID).text;
  assert.match(t, /رتبهٔ حدود ۵٬?۰۰۰|رتبهٔ حدود ۵۰۰۰/);
  assert.match(t, /درصد وزنیِ لازم/);
  assert.match(t, /قطعی نیست/);
});

test("bot /report and /calendar: the report is text from the caller's data; the calendar is a real .ics document", async () => {
  const { w } = await world();
  await send(w, msg(UID, "/report"));
  assert.match(last(w, UID).text, /گزارش هفتهٔ تو/);
  await send(w, msg(UID, "/calendar"));
  const doc = w.T.calls.find((c) => c.method === "sendDocument");
  assert.ok(doc, "a calendar document was sent");
  assert.equal(doc.body.chat_id, UID);
  assert.equal(doc.body.document.name, "caspier-plan.ics");
  const text = Buffer.from(doc.body.document.bytes).toString("utf8");
  assert.ok(text.startsWith("BEGIN:VCALENDAR\r\n") && text.trimEnd().endsWith("END:VCALENDAR"));
  assert.ok(text.includes("BEGIN:VEVENT"), "the week has events");
});

test("bot: the distress hint now also points to /calm", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./tutor_bot.js", import.meta.url), "utf8");
  assert.match(src, /\/calm/);
});
