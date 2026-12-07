// Conversation memory + reactions + replies (memory_bot.js, reactions.js, proAiMessage), end to end through the webhook with a
// fake Telegram, a fake model and a fake database WITHOUT the chats / profile SQL (the fallbacks must carry everything).
// Run: node --test cloudflare_workers/_work/memory.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const A = "7101";
const B = "7202";
const PA = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const PB = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

async function world(env = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { GEMINI_API_KEY: "k".repeat(30), CHAT_ACTION_EVERY_MS: "1000", RX_DELAY_MS: "0", ...env } });
  globalThis.fetch = w.mockFetch;
  for (const [u, n] of [[A, "سارا"], [B, "نوید"]]) w.db.members.set(u, member(u, { first_name: n, screening_stage: "admitted", app_access_granted: true }));
  const states = { [PA]: { version: 0, data: {} }, [PB]: { version: 0, data: {} } };
  const rate = new Map();
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J({ linked: true, user_id: P(b).tg_id === A ? PA : PB, status: "approved" }),
    learn_state_get: (b, J) => J(states[P(b).user_id] || { version: 0, data: {} }),
    learn_state_put: (b, J) => {
      const p = P(b);
      const cur = states[p.user_id];
      if (!cur || p.expected_version !== cur.version) return J({ ok: false, reason: "conflict" });
      states[p.user_id] = { version: cur.version + 1, data: structuredClone(p.state) };
      return J({ ok: true, version: cur.version + 1 });
    },
    learn_recent_attempts: (b, J) => J([]),
    caspier_premium_status: (b, J) => J({ active: false }),
    settings_all: (b, J) => J({}),
    rate_hit: (b, J) => {
      const k = P(b).key;
      rate.set(k, (rate.get(k) || 0) + 1);
      return J({ allowed: true });
    },
  });
  const prompts = [];
  let reply = () => "باشه.";
  w.setGemini((body, J) => {
    prompts.push({ sys: body.systemInstruction.parts.map((p) => p.text).join("\n"), contents: body.contents });
    return J({ candidates: [{ content: { parts: [{ text: reply(body) }] } }] });
  });
  return { w, states, prompts, setReply: (f) => (reply = typeof f === "function" ? f : () => f) };
}
let seq = 1;
const msg = (from, text, extra = {}) => ({
  update_id: 900000 + seq++,
  message: { message_id: 50000 + seq, chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" }, date: Math.floor(Date.now() / 1000), text, ...extra },
});
const reaction = (from, mid, emoji) => ({
  update_id: 900000 + seq++,
  message_reaction: { chat: { id: Number(from), type: "private" }, message_id: mid, user: { id: Number(from) }, date: Math.floor(Date.now() / 1000), old_reaction: [], new_reaction: emoji ? [{ type: "emoji", emoji }] : [] },
});
// a student types about one message every 8 s (the per-minute AI burst guard is not what these tests are about)
const realNow = Date.now;
let skew = 0;
Date.now = () => realNow() + skew;
async function send(w, u) {
  skew += 8000;
  if (u.message) u.message.date = Math.floor(Date.now() / 1000);
  assert.equal((await w.webhook(u)).status, 200);
  await w.settle();
}
const calls = (w, m, chat) => w.T.calls.filter((c) => c.method === m && (!chat || String(c.body.chat_id) === String(chat)));
const lastSend = (w, chat) => calls(w, "sendMessage", chat).at(-1).body;
const turnsText = (p) => p.contents.map((c) => c.parts.map((x) => x.text || "").join("")).join("\n");

test("MEM1 history: the 2nd turn carries the 1st; an old message beyond the recent window is retrieved; summary line present", async () => {
  const { w, prompts, setReply } = await world();
  setReply("میتوز چهار مرحله دارد: پروفاز، متافاز، آنافاز، تلوفاز.");
  await send(w, msg(A, "مراحل تقسیم میتوز در سلول جانوری چیه"));
  setReply("بله.");
  await send(w, msg(A, "خب اولیش چی بود"));
  const p2 = prompts.at(-1);
  assert.match(turnsText(p2), /مراحل تقسیم میتوز/, "the earlier question is a real turn");
  assert.match(turnsText(p2), /پروفاز/, "and our earlier answer too");
  // push the first exchange out of the recent window (10 messages = 5 exchanges)
  for (let i = 0; i < 7; i++) await send(w, msg(A, `سؤال شماره ${i + 1} درباره‌ی اسید و باز در شیمی`));
  await send(w, msg(A, "اون مراحل میتوز که گفتی رو یادته؟"));
  const p3 = prompts.at(-1);
  assert.doesNotMatch(turnsText(p3), /مراحل تقسیم میتوز در سلول جانوری/, "not in the recent turns any more …");
  assert.match(p3.sys, /از گفت‌وگوهای قبلی مرتبط:[^\n]*میتوز/, "… but retrieved from the full history");
  assert.match(p3.sys, /حافظه‌ی گفت‌وگو: تا حالا \d+ پیام/, "rolling summary");
  assert.ok(p3.sys.length < 6000, "prompt stays compact");
});

test("MEM2 isolation: B never sees A's messages or memory; A's file stays A's", async () => {
  const { w, prompts, states, setReply } = await world();
  setReply("باشه، یادم می‌مونه.");
  await send(w, msg(A, "اسمم ساراست و می‌خوام پزشکی قبول بشم، تو ژنتیک ضعیفم"));
  await send(w, msg(B, "سلام، فتوسنتز در کدام اندامک انجام می‌شود"));
  const pb = prompts.at(-1);
  const all = pb.sys + "\n" + turnsText(pb);
  assert.doesNotMatch(all, /ساراست|پزشکی|ژنتیک/, "nothing of A in B's prompt");
  const memoA = states[PA].data.personal?.memo || [];
  assert.ok(memoA.some((m) => /پزشکی/.test(m.text)), "A's goal saved in A's file");
  assert.ok(memoA.some((m) => /ژنتیک/.test(m.text)), "A's weak topic saved");
  assert.ok(!(states[PB].data.personal?.memo || []).length, "B's file untouched");
  await send(w, msg(A, "یه سؤال دیگه: ساختار دی‌ان‌ای چطوریه"));
  assert.match(prompts.at(-1).sys, /پزشکی/, "A's long-term memory is in A's next prompt");
});

test("MEM3 long-term memory: deduplicated, a newer goal replaces the older one; /memory shows it; clear erases", async () => {
  const { w, states, setReply } = await world();
  setReply("عالیه.");
  await send(w, msg(A, "می‌خوام پزشکی قبول بشم"));
  await send(w, msg(A, "می‌خوام پزشکی قبول بشم"));
  await send(w, msg(A, "نظرم عوض شد، می‌خوام داروسازی بخونم"));
  const goals = (states[PA].data.personal.memo || []).filter((m) => m.kind === "goal");
  assert.deepEqual(goals.map((g) => g.text), ["هدفت: داروسازی."]);
  await send(w, msg(A, "/memory"));
  const view = lastSend(w, A);
  assert.match(view.text, /حافظه‌ی کاسپیر/);
  assert.match(view.text, /داروسازی/);
  const btns = view.reply_markup.inline_keyboard.flat();
  const clear = btns.find((b) => /پاک کردن حافظه/.test(b.text));
  await send(w, { update_id: 900000 + seq++, callback_query: { id: "c1", from: { id: Number(A) }, data: clear.callback_data, message: { message_id: 1, chat: { id: Number(A), type: "private" } } } });
  const sure = w.T.calls.filter((c) => (c.method === "editMessageText" || c.method === "sendMessage") && String(c.body.chat_id) === A).at(-1).body;
  const yes = sure.reply_markup.inline_keyboard.flat().find((b) => /بله/.test(b.text));
  await send(w, { update_id: 900000 + seq++, callback_query: { id: "c2", from: { id: Number(A) }, data: yes.callback_data, message: { message_id: 1, chat: { id: Number(A), type: "private" } } } });
  assert.equal((states[PA].data.personal.memo || []).length, 0, "erased");
  // B pressing A's button: signed for A only
  await send(w, { update_id: 900000 + seq++, callback_query: { id: "c3", from: { id: Number(B) }, data: yes.callback_data, message: { message_id: 1, chat: { id: Number(B), type: "private" } } } });
  assert.ok(w.T.calls.some((c) => c.method === "answerCallbackQuery" && c.body.callback_query_id === "c3"), "refused with an answer");
});

test("MEM4 replies: the answer quotes the student's message; a reply to an old bot message is understood", async () => {
  const { w, prompts, setReply } = await world();
  setReply("انرژی فعال‌سازی، حداقل انرژی لازم برای شروع واکنش است.");
  const m1 = msg(A, "انرژی فعال سازی در شیمی یعنی چی");
  await send(w, m1);
  const out1 = lastSend(w, A);
  assert.equal(out1.reply_parameters.message_id, m1.message.message_id, "reply to the student's message");
  const ours = w.T.sent.length + 1000;
  setReply("یعنی کاتالیزگر همین انرژی را کم می‌کند.");
  const m2 = msg(A, "این یعنی چی دقیقا؟", { reply_to_message: { message_id: ours, from: { id: 1, is_bot: true }, text: out1.text } });
  await send(w, m2);
  assert.match(prompts.at(-1).sys, /به این پیام قبلیِ تو جواب داده: «انرژی فعال‌سازی/);
  assert.equal(lastSend(w, A).reply_parameters.message_id, m2.message.message_id);
});

test("MEM5 reactions: the AI decides; 👎 on an OLD answer → the model sees it, its own reply + memory note; ❤ never mirrored", async () => {
  const { w, states, prompts, setReply } = await world();
  let fb = () => ({ action: "none" });
  const fbSeen = [];
  const main = { r: "خواهش می‌کنم!" };
  setReply((body) => {
    if (body.generationConfig?.responseMimeType === "application/json") {
      fbSeen.push(body.contents[0].parts[0].text);
      return JSON.stringify(fb());
    }
    return main.r;
  });
  const t1 = msg(A, "خیلی ممنون، عالی بود");
  await send(w, t1);
  const r1 = calls(w, "setMessageReaction", A).filter((c) => c.body.message_id === t1.message.message_id).at(-1).body.reaction;
  assert.deepEqual(r1, [], "the model chose no reaction → none (the 👀 is cleared)");
  // an answer that falls out of the last 6 kept for reactions, then a 👎 on it
  main.r = "گلیکولیز در سیتوپلاسم انجام می‌شود.";
  await send(w, msg(A, "گلیکولیز کجای سلول انجام میشه"));
  const oldAnswer = w.T.sent.length + 1000;
  main.r = "باشه.";
  for (let i = 0; i < 8; i++) await send(w, msg(A, `پرسش ${i + 1} درباره‌ی نیرو و حرکت`));
  fb = () => ({ action: "reply", text: "اوه، جواب گلیکولیز بد بود؟ بگو کجاش تا درستش کنم.", note: "جواب کوتاه گلیکولیز را نپسندید" });
  await send(w, reaction(A, oldAnswer, "👎"));
  assert.match(fbSeen.at(-1), /گلیکولیز در سیتوپلاسم/, "the model sees that old answer");
  const ask = lastSend(w, A);
  assert.equal(ask.text, "اوه، جواب گلیکولیز بد بود؟ بگو کجاش تا درستش کنم.");
  assert.equal(ask.reply_parameters.message_id, oldAnswer, "the reply goes to that answer");
  assert.ok((states[PA].data.personal.memo || []).some((m) => /^بازخورد:/.test(m.text) && /گلیکولیز/.test(m.text)), "feedback kept in memory");
  const nAsk = calls(w, "sendMessage", A).length;
  await send(w, reaction(A, oldAnswer, "👎"));
  assert.equal(calls(w, "sendMessage", A).length, nAsk, "one reply per message");
  await send(w, msg(A, "یه سؤال دیگه از فیزیک"));
  assert.match(prompts.at(-1).sys, /واکنش 👎/, "the next answer knows");
  // ❤ on our last answer; the model wants ❤ back → dropped by the no-echo rail
  const q = msg(A, "قانون دوم نیوتن رو توضیح بده");
  main.r = "F = m·a";
  await send(w, q);
  const liked = w.T.sent.length + 1000;
  const before = calls(w, "setMessageReaction", A).length;
  fb = () => ({ action: "react", emoji: "❤" });
  await send(w, reaction(A, liked, "❤️"));
  assert.equal(calls(w, "setMessageReaction", A).length, before, "no reaction echoed");
});

test("MEM6 cache: a live conversation never gets a shared cached answer; the platform copy is written (no SQL → key/value fallback)", async () => {
  const { w, prompts, setReply } = await world();
  setReply("پاسخ کامل درباره‌ی ساختار اتم.");
  await send(w, msg(B, "ساختار اتم در فیزیک دوازدهم چگونه است"));
  const n = prompts.length;
  await send(w, msg(A, "ساختار اتم در فیزیک دوازدهم چگونه است")); // cached answer for A (fresh conversation)
  assert.equal(prompts.length, n, "general question, no conversation yet: served from the shared cache");
  setReply("ادامه‌ی ساختار اتم برای تو.");
  await send(w, msg(A, "ساختار اتم در فیزیک دوازدهم چگونه است"));
  assert.equal(prompts.length, n + 1, "within the live window the model is asked, with the history");
  assert.match(turnsText(prompts.at(-1)), /ساختار اتم/);
  const copy = JSON.parse(w.db.kv.get(`chats:${PA}`) || "[]");
  assert.equal(copy.length, 1);
  assert.equal(copy[0].kind, "assistant");
  assert.ok(copy[0].m.some((m) => /ساختار اتم/.test(m.t)));
  assert.ok(!JSON.stringify(copy).includes(B), "only A's conversation in A's copy");
  const copyB = JSON.parse(w.db.kv.get(`chats:${PB}`) || "[]");
  assert.ok(!JSON.stringify(copyB).includes("ادامه‌ی ساختار اتم برای تو"));
});
