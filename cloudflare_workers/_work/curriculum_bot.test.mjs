// Curriculum in the bot: «🚩 گزارش اشتباه» after a practice answer, the reasons, the saved report; the admins' /reports queue with
// keep / retire; and «به‌زودی» (nothing breaks) before RUN_THIS_CURRICULUM_IN_SUPABASE.sql is run.
// Run: node --test cloudflare_workers/_work/curriculum_bot.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const UID = "4343", ADMIN = "111";
const PUID = "11111111-2222-4333-8444-666666666666";
const QID = "aaaaaaa1-0000-4000-8000-000000000001";
const Q = { id: QID, subject: "physics", topic_id: "k112209-4", topic: "فیزیک (۳): برهم‌کنش‌های موج", concept: "شکست موج", difficulty: "medium",
  stem: "سؤال آزمایشی دربارهٔ شکست موج؟", options: ["یک", "دو", "سه", "چهار"], correct_index: 2, explanation: "توضیح آزمایشی پاسخ درست.", why_tempting: "",
  mistake_kind: "conceptual", cite: "کتاب فیزیک (۳)، فصل ۴ «برهم‌کنش‌های موج»، «شکست موج»، صفحهٔ ۹۴ تا ۱۰۰" };

async function world({ curriculum = true } = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  w.db.members.set(ADMIN, member(ADMIN, { first_name: "مدیر", screening_stage: "admitted", app_access_granted: true }));
  const reports = [];
  const J0 = (J, v) => J(v);
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J0(J, { linked: true, user_id: PUID, status: "approved" }),
    caspier_platform_link: (b, J) => J0(J, { ok: true, user_id: PUID, status: "approved", access: true }),
    learn_state_get: (b, J) => J0(J, { version: 0, data: {} }),
    learn_serve_get: (b, J) => J0(J, { found: true, answered: false, result: null, served_at: new Date().toISOString(), question: { ...Q } }),
    learn_answer_commit: (b, J) => J0(J, { ok: true, version: 1 }),
    rate_hit: (b, J) => J0(J, { allowed: true, count: 1, limit: P(b).limit }),
  });
  if (curriculum) Object.assign(w.db.rpc, {
    learn_report_add: (b, J) => { const p = P(b); const dup = reports.some((r) => r.question_id === p.question_id && r.user_id === p.user_id); if (!dup) reports.push(p); return J0(J, { ok: true, duplicate: dup }); },
    learn_report_queue: (b, J) => J0(J, reports.length ? [{ open: reports.length, question: { ...Q }, reports: reports.map((r) => ({ reason: r.reason, note: null })) }] : []),
    learn_report_resolve: (b, J) => { reports.length = 0; return J0(J, { ok: true, status: P(b).action === "keep" ? "active" : "retired" }); },
  });
  return { w, reports };
}
const msg = (from, text) => ({ update_id: Math.floor(Math.random() * 1e9), message: { message_id: Math.floor(Math.random() * 1e6), chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" }, date: Math.floor(Date.now() / 1000), text } });
const press = (from, data, messageId = 77) => ({ update_id: Math.floor(Math.random() * 1e9), callback_query: { id: `cb${Math.random()}`, from: { id: Number(from), first_name: "T" }, data, message: { message_id: messageId, chat: { id: Number(from), type: "private" } } } });
async function send(w, update) { const r = await w.webhook(update); assert.equal(r.status, 200); await w.settle(); }
const lastOut = (w) => w.T.calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").at(-1)?.body;
const buttons = (m) => (m?.reply_markup?.inline_keyboard || []).flat();
const findBtn = (m, re) => buttons(m).find((b) => re.test(b.text));

test("CB1 the review queue is for admins only", async () => {
  const { w, reports } = await world();
  await send(w, msg(UID, "/reports"));
  assert.match(lastOut(w).text, /فقط برای مدیران/);
  assert.ok(!w.db.rpcCalls.some((c) => c.fn === "learn_report_queue"));
  assert.equal(reports.length, 0);
});

test("CB2 the full button path: answer → 🚩 → reason → thanks; admin /reports → keep", async () => {
  const { w, reports } = await world();
  // practice answer view: the bot edits the question message after a 'pa' press; we build that press from a real question view
  w.db.rpc.learn_bank_counts = (b, J) => J({ "b10-2": 1 });
  w.db.rpc.learn_pick = (b, J) => J({ ok: true, serve_id: "bbbbbbbb-0000-4000-8000-000000000001", question: { id: QID, subject: Q.subject, topic_id: "b10-2", topic: Q.topic, concept: Q.concept, difficulty: Q.difficulty, stem: Q.stem, options: Q.options }, pool: 1 });
  await send(w, msg(UID, "/practice"));
  await send(w, press(UID, findBtn(lastOut(w), /زیست/).callback_data));
  const qMsg = lastOut(w);
  const pick = buttons(qMsg).find((b) => b.text === "ج");
  assert.ok(pick, "the four answer buttons are there");
  await send(w, press(UID, pick.callback_data, 91));
  const ans = w.T.edits.at(-1);
  assert.match(ans.text, /درست جواب دادی/);
  const rep = findBtn(ans, /گزارش اشتباه/);
  assert.ok(rep, "the answer view offers «گزارش اشتباه»");
  assert.ok(Buffer.byteLength(rep.callback_data) <= 64);
  await send(w, press(UID, rep.callback_data));
  const reasons = lastOut(w);
  assert.match(reasons.text, /چه مشکلی دیدی/);
  assert.equal(buttons(reasons).filter((b) => /^🚩/.test(b.text)).length, 5);
  for (const b of buttons(reasons)) if (b.callback_data) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
  await send(w, press(UID, findBtn(reasons, /پاسخ درست اشتباه/).callback_data));
  assert.match(lastOut(w).text, /گزارشت ثبت شد/);
  assert.deepEqual(reports, [{ question_id: QID, user_id: PUID, reason: "wrong_key", via: "bot" }]);
  await send(w, press(UID, findBtn(reasons, /پاسخ درست اشتباه/).callback_data));
  assert.match(lastOut(w).text, /قبلاً گزارش کرده بودی/);
  assert.equal(reports.length, 1);
  /* the admin queue */
  await send(w, msg(ADMIN, "/reports"));
  const q = lastOut(w);
  assert.match(q.text, /صف بررسی گزارش‌ها/); assert.match(q.text, /📚 کتاب فیزیک \(۳\)، فصل ۴/); assert.match(q.text, /✅ ج\) سه/); assert.match(q.text, /پاسخ درست اشتباه است/);
  await send(w, press(ADMIN, findBtn(q, /سؤال درست است/).callback_data));
  assert.equal(w.T.answers.at(-1).text, "برگشت به بانک ✅");
  assert.match(lastOut(w).text, /صف گزارش‌ها خالی است/);
  assert.ok(w.db.rpcCalls.some((c) => c.fn === "learn_report_resolve" && c.body.p.action === "keep" && c.body.p.by === "tg:111"));
});

test("CB3 before the curriculum SQL is run: «به‌زودی», nothing breaks", async () => {
  const { w } = await world({ curriculum: false });
  await send(w, msg(ADMIN, "/reports"));
  assert.match(lastOut(w).text, /به‌زودی فعال می‌شود/);
});
