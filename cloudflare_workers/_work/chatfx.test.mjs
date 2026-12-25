// Telegram chat animations: capped chat-action loop cancelled on reply, reactions, message effects (with retry without effect),
// practice/exam progress bar, animated exam reveal. Run: node --test cloudflare_workers/_work/chatfx.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member, SUBREQ_LIMIT } from "./pro_harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UID = "4545";
const PUID = "11111111-2222-4333-8444-777777777777";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- pure helpers, run in isolation with a fake tgRaw
function pure() {
  const calls = [];
  const ctx = { setTimeout, clearTimeout, Promise, Math, Number, String, calls, fa: (n) => String(n) };
  ctx.tgRaw = async (env, method, body) => {
    calls.push({ method, body });
    return { ok: true };
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "chatfx.js"), "utf8") + "\n;this.api={chatAction,react,fxExtra,progressBar,revealFrames,examCheer,MESSAGE_EFFECTS,REACTIONS};", ctx);
  return { api: ctx.api, calls };
}

test("F1 chatAction: repeats every interval, capped at 6, stop() cancels at once; only the 3 supported actions", async () => {
  const { api, calls } = pure();
  const a = api.chatAction({ CHAT_ACTION_EVERY_MS: "10" }, 42, "record_voice");
  await sleep(200);
  assert.equal(a.sent, 6, "cap");
  assert.ok(calls.every((c) => c.method === "sendChatAction" && c.body.action === "record_voice"));
  const b = api.chatAction({ CHAT_ACTION_EVERY_MS: "40" }, 42, "upload_photo");
  await sleep(55);
  await b.stop();
  const n = b.sent;
  await sleep(120);
  assert.equal(b.sent, n, "nothing after stop()");
  assert.ok(n >= 1 && n <= 3);
  const c = api.chatAction({ CHAT_ACTION_EVERY_MS: "1000" }, 42, "dance");
  await c.stop();
  assert.equal(calls.at(-1).body.action, "typing", "unknown action → typing");
});

test("F2 effects only in private chats; reactions are standard emoji; bar and reveal frames", () => {
  const { api } = pure();
  assert.deepEqual(Object.keys(api.fxExtra(123, "party")), ["message_effect_id"]);
  assert.deepEqual({ ...api.fxExtra(-100123, "party") }, {}, "groups/channels: no effect");
  assert.deepEqual({ ...api.fxExtra("@chan", "party") }, {});
  for (const e of Object.values(api.REACTIONS)) assert.ok(["👀", "👌", "🙏", "🔥", "🎉", "💯", "✍"].includes(e));
  assert.equal(api.progressBar(3, 10), "▰▰▰▱▱▱▱▱▱▱");
  assert.equal(api.progressBar(12, 10), "▰▰▰▰▰▰▰▰▰▰");
  const f = api.revealFrames(90);
  assert.equal(f.length, 4);
  assert.match(f[0], /در حال تصحیح/);
  assert.match(f.at(-1), /▰{9}▱ 90٪/);
  assert.equal(api.examCheer(95).fx, "party");
  assert.equal(api.examCheer(30).fx, "like");
});

// ---- through the real bot
function bank() {
  return Array.from({ length: 6 }, (_, i) => ({
    id: `aaaaaaa${i}-0000-4000-8000-00000000000${i}`,
    subject: "biology", topic_id: "b10-2", topic: "گوارش و جذب مواد", concept: `مفهوم ${i}`, difficulty: "medium",
    stem: `سؤال ${i}؟`, options: ["یک", "دو", "سه", "چهار"], correct_index: 1, explanation: `توضیح ${i}`, why_tempting: "", mistake_kind: "conceptual",
  }));
}
async function world(env = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { GEMINI_API_KEY: "k".repeat(30), CHATFX_FRAME_MS: "0", ...env } });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  const Q = bank();
  const byId = new Map(Q.map((q) => [q.id, q]));
  const L = { state: { version: 0, data: {} }, served: new Map(), exams: new Map(), rate: new Map() };
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J({ linked: true, user_id: PUID, status: "approved" }),
    learn_state_get: (b, J) => J({ version: L.state.version, data: L.state.data }),
    learn_recent_attempts: (b, J) => J([]),
    learn_bank_counts: (b, J) => J({ "b10-2": Q.length }),
    learn_pick: (b, J) => {
      const q = Q[L.served.size % Q.length];
      const sid = `bbbbbbbb-0000-4000-8000-${String(L.served.size).padStart(12, "0")}`;
      L.served.set(sid, { q, at: new Date(Date.now() - 42_000).toISOString(), answered: false, result: null });
      const { correct_index, explanation, why_tempting, mistake_kind, ...pub } = q;
      return J({ ok: true, serve_id: sid, question: pub });
    },
    learn_serve_get: (b, J) => {
      const s = L.served.get(P(b).serve_id);
      return J(s ? { found: true, answered: s.answered, result: s.result, served_at: s.at, question: { ...s.q } } : { found: false });
    },
    learn_answer_commit: (b, J) => {
      const p = P(b);
      const s = L.served.get(p.serve_id);
      if (s.answered) return J({ ok: true, dup: true, result: s.result });
      s.answered = true;
      s.result = p.result;
      L.state = { version: L.state.version + 1, data: p.state };
      return J({ ok: true, version: L.state.version });
    },
    learn_bank_candidates: (b, J) => J(Q.map((q) => ({ id: q.id, topic_id: q.topic_id, topic: q.topic, concept: q.concept, difficulty: q.difficulty }))),
    learn_exam_create: (b, J) => {
      const p = P(b);
      const eid = `cccccccc-0000-4000-8000-${String(L.exams.size).padStart(12, "0")}`;
      L.exams.set(eid, { ids: p.question_ids, dur: p.duration_sec, submitted: false, result: null });
      return J({ ok: true, exam_id: eid, duration_sec: p.duration_sec, questions: p.question_ids.map((id) => ({ stem: byId.get(id).stem, options: byId.get(id).options, topic: byId.get(id).topic })) });
    },
    learn_exam_get: (b, J) => {
      const e = L.exams.get(P(b).exam_id);
      return J(e ? { found: true, exam_id: P(b).exam_id, duration_sec: e.dur, elapsed_sec: 30, submitted: e.submitted, result: e.result, questions: e.ids.map((id) => ({ ...byId.get(id) })) } : { found: false });
    },
    learn_exam_commit: (b, J) => {
      const p = P(b);
      const e = L.exams.get(p.exam_id);
      e.submitted = true;
      e.result = p.result;
      L.state = { version: L.state.version + 1, data: p.state };
      return J({ ok: true, version: L.state.version });
    },
    caspier_premium_status: (b, J) => J({ active: false }),
    caspier_premium_apply_payment: (b, J) => J({ ok: true, duplicate: false, premium_until: new Date(Date.now() + 30 * 864e5).toISOString() }),
    settings_all: (b, J) => J({}),
    rate_hit: (b, J) => {
      const n = (L.rate.get(P(b).key) || 0) + 1;
      L.rate.set(P(b).key, n);
      return J({ allowed: n <= P(b).limit });
    },
  });
  return { w, L };
}
let seq = 1;
const msg = (text, extra = {}) => ({
  update_id: 700000 + seq++,
  message: { message_id: 5000 + seq, chat: { id: Number(UID), type: "private" }, from: { id: Number(UID), first_name: "T" }, date: 1, ...(text !== undefined ? { text } : {}), ...extra },
});
const press = (data, messageId = 91) => ({
  update_id: 700000 + seq++,
  callback_query: { id: `cb${seq}`, from: { id: Number(UID), first_name: "T" }, data, message: { message_id: messageId, chat: { id: Number(UID), type: "private" } } },
});
async function send(w, u) {
  assert.equal((await w.webhook(u)).status, 200);
  await w.settle();
}
const of = (w, m) => w.T.calls.filter((c) => c.method === m);
const lastOut = (w) => w.T.calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").at(-1)?.body;
const btns = (m) => (m?.reply_markup?.inline_keyboard || []).flat();

test("F3 AI answer: 👀 reaction on the question, «Thinking…» draft with a Stop button, gone after the reply", async () => {
  const { w } = await world({ CHAT_ACTION_EVERY_MS: "30" });
  w.setGemini(async (body, J) => {
    await sleep(110);
    return J({ candidates: [{ content: { parts: [{ text: "فتوسنتز در کلروپلاست انجام می‌شود." }] } }] });
  });
  const u = msg("فتوسنتز کجا انجام میشه؟ توضیح بده لطفا");
  await send(w, u);
  const rs = of(w, "setMessageReaction");
  assert.deepEqual(rs[0].body, { chat_id: Number(UID), message_id: u.message.message_id, reaction: [{ type: "emoji", emoji: "👀" }] });
  assert.deepEqual(rs.at(-1).body.reaction, [], "a plain question: the 👀 is cleared after the answer");
  const drafts = of(w, "sendMessageDraft"); // Telegram's «Thinking…» with its Stop button (think.js)
  assert.equal(drafts.length, 1);
  assert.deepEqual([drafts[0].body.text, drafts[0].body.can_stop, drafts[0].body.draft_id > 0], ["🤔 Thinking.", true, true]);
  const reply = w.T.calls.findIndex((c) => c.method === "sendMessage" && /کلروپلاست/.test(c.body.text));
  assert.ok(reply > w.T.calls.findIndex((c) => c.method === "sendMessageDraft"));
  await sleep(150);
  assert.ok(w.T.calls.slice(reply).every((c) => c.method !== "sendMessageDraft"), "no draft after the reply");
});

test("F4 natural-language action: 👌 reaction; voice: 👀 + record_voice", async () => {
  const { w } = await world({ CHAT_ACTION_EVERY_MS: "1000" });
  await send(w, msg("پیشرفتم رو نشون بده"));
  assert.equal(of(w, "setMessageReaction").at(-1).body.reaction[0].emoji, "👌");
  w.T.files["v9.ogg"] = new Uint8Array(4000).fill(7);
  w.setGemini((body, J) => J({ candidates: [{ content: { parts: [{ text: JSON.stringify({ transcript: "سلام", answer: "سلام!" }) }] } }] }));
  await send(w, msg(undefined, { voice: { file_id: "v9", duration: 3, file_size: 4000, mime_type: "audio/ogg" } }));
  assert.equal(of(w, "setMessageReaction").at(-1).body.reaction[0].emoji, "👀");
  assert.ok(of(w, "sendChatAction").some((c) => c.body.action === "record_voice"));
});

test("F5 premium purchase: 🎉 effect; Telegram rejects the effect → the same message is sent again without it", async () => {
  const { w } = await world();
  const paid = (charge) =>
    msg(undefined, { successful_payment: { currency: "XTR", total_amount: 50, invoice_payload: `cpm1:${UID}:30:50:abcDEF123`, telegram_payment_charge_id: charge, provider_payment_charge_id: "" } });
  await send(w, paid("fx_1"));
  const s1 = w.T.sent.filter((m) => /پرمیوم کاسپیر فعال شد/.test(m.text));
  assert.equal(s1.length, 1);
  assert.equal(s1[0].message_effect_id, "5046509860389126442");
  w.T.rejectEffects = 1;
  const before = of(w, "sendMessage").length;
  await send(w, paid("fx_2"));
  const tries = of(w, "sendMessage").slice(before).filter((c) => /پرمیوم کاسپیر فعال شد/.test(c.body.text));
  assert.equal(tries.length, 2, "one retry");
  assert.ok(tries[0].body.message_effect_id && !("message_effect_id" in tries[1].body));
  assert.equal(w.T.sent.filter((m) => /پرمیوم کاسپیر فعال شد/.test(m.text)).length, 2, "the user got the message both times");
});

test("F6 practice: progress bar n/N in the question and after the answer, with the answer time", async () => {
  const { w } = await world();
  await send(w, msg("/practice"));
  let m = lastOut(w);
  if (!/گزینه‌ات را بزن/.test(m.text)) {
    await send(w, press(btns(m).find((b) => /خودکار|هوشمند|همه|ترکیبی/.test(b.text))?.callback_data || btns(m)[0].callback_data));
    m = lastOut(w);
  }
  assert.match(m.text, /▱{10} ۱\/۱۰/);
  await send(w, press(btns(m).find((b) => b.text === "ب").callback_data));
  m = lastOut(w);
  assert.match(m.text, /▰▱{9} ۱\/۱۰ · ✅ ۱ · ⏱ ۰:۴[۰-۹]/);
  await send(w, press(btns(m).find((b) => /سؤال بعدی/.test(b.text)).callback_data));
  assert.match(lastOut(w).text, /▰▱{9} ۲\/۱۰/);
});

test("F7 exam: live bar in every question, animated reveal, result, then a celebration with an effect; ≤ 50 subrequests", async () => {
  const { w, L } = await world();
  await send(w, msg("/exam"));
  await send(w, press(btns(lastOut(w)).find((b) => /زیست/.test(b.text)).callback_data));
  await send(w, press(btns(lastOut(w)).find((b) => /^۵ سؤال$/.test(b.text)).callback_data));
  for (let i = 0; i < 5; i++) {
    const m = lastOut(w);
    assert.match(m.text, new RegExp(`${"▰".repeat(i * 2)}${"▱".repeat(10 - i * 2)} ${["۰", "۱", "۲", "۳", "۴"][i]}/۵`));
    await send(w, press(btns(m).find((b) => b.text === "ب").callback_data));
  }
  const edits = of(w, "editMessageText").map((c) => c.body.text);
  const reveal = edits.findIndex((t) => /در حال تصحیح/.test(t));
  const result = edits.findIndex((t) => /نتیجه آزمون/.test(t));
  assert.ok(reveal >= 0 && result > reveal, "reveal frames come before the result");
  assert.ok(edits.slice(reveal, result).some((t) => /▰{10} ۱۰۰٪/.test(t)), "the bar fills to the score");
  const cheer = w.T.sent.at(-1);
  assert.match(cheer.text, /آزمون تمام شد|درخشش/);
  assert.equal(cheer.message_effect_id, "5046509860389126442", "100% → 🎉");
  assert.ok(of(w, "sendChatAction").some((c) => c.body.action === "typing"), "typing while grading");
  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT);
  assert.equal([...L.exams.values()][0].submitted, true);
});

test("F8 new medal «کاشف» (invite code opened the first time): celebration effect, not on the second time", async () => {
  const { w } = await world();
  w.db.members.get(UID).invite_at = null;
  await send(w, press("casper_invite"));
  const first = w.T.sent.filter((m) => /رمز دعوت اختصاصی/.test(m.text)).at(-1);
  assert.match(first.text, /نشان «کاشف»/);
  assert.ok(first.message_effect_id);
  await send(w, press("casper_invite"));
  const second = w.T.sent.filter((m) => /رمز دعوت اختصاصی/.test(m.text)).at(-1);
  assert.ok(!second.message_effect_id);
});
