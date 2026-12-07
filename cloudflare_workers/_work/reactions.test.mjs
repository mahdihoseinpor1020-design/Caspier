// Reactions & replies (reactions.js): allowed emoji, reaction throttle, reply id mapping, received reactions as AI context,
// webhook allowed_updates. Run: node --test cloudflare_workers/_work/reactions.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function pure() {
  const calls = [];
  const mem = new Map();
  const ctx = { Date, Math, Number, String, Array, Set, Promise, JSON, parseInt, calls };
  ctx.tgRaw = async (env, method, body) => (calls.push({ method, body }), { ok: true });
  ctx.ustore = () => ({ get: async (k) => mem.get(k) ?? null, put: async (k, v) => void mem.set(k, JSON.parse(JSON.stringify(v))) });
  ctx.aovBanned = () => false;
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "reactions.js"), "utf8") +
      "\n;this.api={rxAllowed,rxValidAi,rxNotable,rxDecide,rxParse,rxState,rxEmpty,rxNoteUser,rxPrompt,rxMarkUsed,rxReplyTarget,rxNoteBot,rxNoteReaction,rxOnUpdate,rxSetReaction,rxFeedbackPlan,rxIsCommand,RX_SYS,RX_GAP,RX_KIND,RX_TELEGRAM};",
    ctx
  );
  return { api: ctx.api, calls, mem };
}

test("RX1 allowed emoji: Telegram's list (variation selector ignored), AI subset is kind only; junk rejected", () => {
  const { api } = pure();
  assert.equal(api.rxAllowed("❤️"), "❤");
  assert.equal(api.rxAllowed("👎"), "👎");
  assert.equal(api.rxAllowed("🦖"), "", "not a Telegram reaction");
  assert.equal(api.rxAllowed("hello"), "");
  assert.equal(api.rxValidAi("🔥"), "🔥");
  for (const bad of ["👎", "💩", "🖕", "🤡", "🤮", "🦖", "", null, "❤❤"]) assert.equal(api.rxValidAi(bad), "", String(bad));
});

test("RX2 own reactions: by meaning, most messages nothing, cooldowns, never the same emoji twice, never on commands", () => {
  const { api } = pure();
  const T0 = 1_800_000_000_000;
  const MIN = 60_000;
  const fresh = { since: 9, at: 0, le: "" };
  assert.equal(api.rxDecide(fresh, "🔥", "فتوسنتز کجا انجام میشه؟", T0, 2).emoji, "", "a question: nothing, even if the model proposes");
  assert.equal(api.rxDecide(fresh, "🔥", "/start", T0, 2).emoji, "", "a command: nothing");
  assert.equal(api.rxDecide(fresh, "🎉", "/stats قبول شدم", T0, 2).emoji, "", "a command with good words: nothing");
  assert.equal(api.rxIsCommand("  /help"), true);
  assert.equal(api.rxDecide(fresh, "", "باشه", T0, 2).emoji, "", "plain message, no proposal: nothing");
  let d = api.rxDecide(fresh, "🎉", "قبول شدم!! رتبه‌م ۳۰۰ شد", T0, 2);
  assert.equal(d.emoji, "🎉", "good news → the model's 🎉");
  assert.deepEqual({ ...d.state }, { since: 0, at: T0, le: "🎉" });
  // cooldown: turn gap AND time
  let st = d.state;
  const out = [];
  for (let i = 1; i <= 4; i++) {
    d = api.rxDecide(st, "🎉", "ایول درست زدم", T0 + i * 5 * MIN, 4);
    out.push(d.emoji);
    st = d.state;
  }
  assert.deepEqual(out, ["", "", "", "🔥"], "3-turn gap + 15 min; never 🎉 twice in a row → 🔥");
  assert.equal(api.rxDecide({ since: 9, at: T0, le: "" }, "🎉", "درست زدم", T0 + 5 * MIN, 2).emoji, "", "time cooldown alone holds");
  // thanks only sometimes (salt parity), from its own pool
  assert.equal(api.rxDecide(fresh, "", "خیلی ممنون", T0, 3).emoji, "");
  assert.ok(["❤", "🙏", "🤗"].includes(api.rxDecide(fresh, "", "خیلی ممنون", T0, 4).emoji));
  // frustration → support only (🤗/❤), even if the model proposed 🔥; shorter cooldown
  const f = api.rxDecide({ since: 1, at: T0 - 4 * MIN, le: "" }, "🔥", "خسته شدم، دیگه نمی‌کشم", T0, 1).emoji;
  assert.ok(["🤗", "❤"].includes(f), f);
  // funny → 😁 now and then
  assert.equal(api.rxDecide(fresh, "", "هههههه", T0, 3).emoji, "😁");
  assert.equal(api.rxDecide(fresh, "", "هههههه", T0, 4).emoji, "");
  // invalid proposal never passes; ambiguous message + valid proposal needs the double gap
  assert.equal(api.rxDecide(fresh, "💩", "باشه", T0, 2).emoji, "");
  assert.equal(api.rxDecide({ since: 4, at: 0 }, "👏", "امروز سه ساعت خوندم", T0, 2).emoji, "");
  assert.equal(api.rxDecide({ since: 6, at: 0 }, "👏", "امروز سه ساعت خوندم", T0, 2).emoji, "👏");
  // a long simulated chat: few reactions, all allowed, never two identical in a row, never two adjacent turns
  const tg = new Set(api.RX_TELEGRAM);
  const texts = ["مرسی", "قبول شدم", "چرا؟", "نمره‌م ۲۰ شد", "خسته شدم", "هههههه", "باشه", "ممنون عالی بود", "توضیح بده"];
  st = { since: 3 };
  const got = [];
  for (let i = 0; i < 90; i++) {
    d = api.rxDecide(st, "", texts[i % texts.length], T0 + i * 4 * MIN, 1000 + i);
    got.push(d.emoji);
    st = d.state;
  }
  const n = got.filter(Boolean);
  assert.ok(n.length > 0 && n.length <= 90 / 4, `most messages get nothing (${n.length}/90)`);
  for (const e of n) assert.ok(tg.has(e), e);
  for (let i = 1; i < got.length; i++) assert.ok(!(got[i] && got[i - 1]), "never two turns in a row");
  for (let i = 1; i < n.length; i++) assert.notEqual(n[i], n[i - 1], "varied emoji");
  for (const k of Object.values(api.RX_KIND)) for (const e of k) assert.ok(tg.has(e) && api.rxValidAi(e), e);
});

test("RX3 tags: parsed and removed (tail, middle, brackets, Persian digits); text never keeps a tag", () => {
  const { api } = pure();
  assert.deepEqual({ ...api.rxParse("آفرین! جوابت درسته.\n⟦r=🔥⟧ ⟦re=2⟧") }, { text: "آفرین! جوابت درسته.", reaction: "🔥", replyTo: 2 });
  assert.deepEqual({ ...api.rxParse("جواب [[re=#۳]] اینه") }, { text: "جواب  اینه", reaction: "", replyTo: 3 });
  assert.deepEqual({ ...api.rxParse("فقط متن") }, { text: "فقط متن", reaction: "", replyTo: 0 });
  assert.equal(api.rxParse("x ⟦r=❤️⟧").reaction, "❤");
  assert.ok(!/[⟦⟧]/.test(api.rxParse("a ⟦r=🔥 b").text));
});

test("RX4 reply mapping: the model's #N → that message id; default = current only for several messages in a row", () => {
  const { api } = pure();
  let st = api.rxEmpty();
  const t0 = 1_700_000_000;
  let r = api.rxNoteUser(st, { message_id: 10, date: t0 }, "سؤال اول درباره میتوز");
  assert.equal(r.n, 1);
  assert.equal(r.burst, false);
  assert.equal(api.rxReplyTarget(r.st, 0, 10, r.burst), 0, "single message → plain send");
  // second message written before our answer to the first arrived → burst
  r = api.rxNoteUser(r.st, { message_id: 11, date: t0 + 5 }, "و سؤال دوم درباره میوز");
  assert.equal(r.burst, true);
  assert.equal(api.rxReplyTarget(r.st, 0, 11, r.burst), 11);
  assert.equal(api.rxReplyTarget(r.st, 1, 11, r.burst), 10, "#1 → message 10");
  assert.equal(api.rxReplyTarget(r.st, 42, 11, false), 0, "unknown number → plain");
  // we answer, then a later message: no burst
  api.rxNoteBot(r.st, { message_id: 900 }, "جواب", (t0 + 8) * 1000);
  r = api.rxNoteUser(r.st, { message_id: 12, date: t0 + 60 }, "ممنون");
  assert.equal(r.burst, false);
  // the prompt lists the recent numbered messages (more than one) and stays compact
  const p = api.rxPrompt(r.st, (t0 + 61) * 1000);
  assert.match(p, /#1 «سؤال اول درباره میتوز» · #2 «و سؤال دوم درباره میوز» · #3 «ممنون»/);
  assert.ok(api.RX_SYS.length < 420, "compact system addition");
  // only the last 6 are kept
  for (let i = 0; i < 10; i++) r = api.rxNoteUser(r.st, { message_id: 20 + i, date: t0 + 100 + i }, "x" + i);
  assert.equal(r.st.ri.length, 6);
});

test("RX5 received reactions: feedback, never mirrored; 👎 → one reply-to question per message; ❤ → stored signal", async () => {
  const { api, mem, calls } = pure();
  const st = api.rxEmpty();
  api.rxNoteBot(st, { message_id: 500 }, "میتوز دو مرحله دارد…");
  mem.set("rx", st);
  const up = (mid, emoji, extra = {}) => ({
    update_id: 1,
    message_reaction: { chat: { id: 7, type: "private" }, message_id: mid, user: { id: 7 }, date: 1, old_reaction: [], new_reaction: emoji ? [{ type: "emoji", emoji }] : [], ...extra },
  });
  await api.rxOnUpdate(up(499, "👎"), {}); // not ours
  assert.equal(mem.get("rx").fb.length, 0);
  await api.rxOnUpdate(up(500, "👎", { chat: { id: -100, type: "supergroup" } }), {}); // groups ignored
  assert.equal(mem.get("rx").fb.length, 0);
  assert.equal(calls.length, 0);
  await api.rxOnUpdate(up(500, "👎"), {});
  let asks = calls.filter((c) => c.method === "sendMessage");
  assert.equal(asks.length, 1);
  assert.equal(asks[0].body.reply_parameters.message_id, 500, "replies to THAT answer");
  assert.match(asks[0].body.text, /کجاش مشکل داشت/);
  let s = api.rxState(mem.get("rx"));
  assert.match(api.rxPrompt(s), /واکنش 👎[\s\S]*ساده‌تر/);
  await api.rxOnUpdate(up(500, null), {}); // removed …
  await api.rxOnUpdate(up(500, "💩"), {}); // … and negative again: no second question on the same message
  assert.equal(calls.filter((c) => c.method === "sendMessage").length, 1, "once per message");
  await api.rxOnUpdate(up(500, "❤️"), {}); // changed their mind: stored, nothing visible, no echo
  s = api.rxState(mem.get("rx"));
  assert.equal(s.fb.length, 1);
  assert.ok(s.pf.p >= 1, "positive signal counted");
  assert.match(api.rxPrompt(s), /واکنش ❤[\s\S]*ادامه بده/);
  assert.equal(calls.filter((c) => c.method === "setMessageReaction").length, 0, "never mirrors the reaction");
  api.rxMarkUsed(s);
  assert.equal(api.rxPrompt(s), "", "used once");
  await api.rxOnUpdate(up(500, null), {}); // reaction removed
  assert.equal(mem.get("rx").fb.length, 0);
  await api.rxOnUpdate({ update_id: 2, message_reaction_count: { chat: { id: -1 }, message_id: 1, reactions: [] } }, {}); // ignored, no throw
});

test("RX5b feedback plan: 🤔 → one clarify offer; 🤣 → nothing; warm line rare (latest fresh answer, once a day)", () => {
  const { api } = pure();
  const T0 = 1_800_000_000_000;
  const st = api.rxState(api.rxEmpty());
  api.rxNoteBot(st, { message_id: 600 }, "جواب", T0);
  assert.equal(api.rxFeedbackPlan(st, 600, ["🤔"], T0), "clarify");
  assert.equal(api.rxFeedbackPlan(st, 600, ["🤔"], T0), "", "once per message");
  assert.equal(api.rxFeedbackPlan(st, 600, ["🤣"], T0), "");
  assert.equal(api.rxFeedbackPlan(st, 600, ["👍"], T0), "", "a plain 👍: stored only");
  assert.equal(api.rxFeedbackPlan(st, 600, ["❤"], T0 + 60_000), "warm", "600 % 3 == 0, latest, fresh");
  assert.equal(api.rxFeedbackPlan(st, 600, ["❤"], T0 + 120_000), "", "at most once a day");
  api.rxNoteBot(st, { message_id: 603 }, "جواب ۲", T0 + 3 * 3600_000);
  assert.equal(api.rxFeedbackPlan(st, 603, ["❤"], T0 + 3 * 3600_000 + 1000), "", "still within the day");
  api.rxNoteBot(st, { message_id: 606 }, "جواب ۳", T0 + 30 * 3600_000);
  assert.equal(api.rxFeedbackPlan(st, 600, ["❤"], T0 + 30 * 3600_000 + 1000), "", "not our latest answer");
  assert.equal(api.rxFeedbackPlan(st, 606, ["❤"], T0 + 30 * 3600_000 + 1000), "warm");
  assert.equal(api.rxFeedbackPlan(st, 606, [], T0), "");
});

test("RX6 setReaction: validated, silent on failure", async () => {
  const { api, calls } = pure();
  await api.rxSetReaction({}, 7, 10, "🦖");
  assert.equal(calls.length, 0);
  await api.rxSetReaction({}, 7, 10, "❤️");
  assert.equal(JSON.stringify(calls[0].body.reaction), JSON.stringify([{ type: "emoji", emoji: "❤" }]));
});

test("RX7 allowed_updates: reactions requested; webhook re-set when Telegram's default (empty) list is active", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "2_bot_worker", "index.js"), "utf8");
  const m = src.match(/const BOT_ALLOWED_UPDATES = (\[[^\]]+\])/);
  const list = JSON.parse(m[1]);
  for (const u of ["message", "callback_query", "pre_checkout_query", "inline_query", "chat_join_request", "message_reaction", "message_reaction_count"]) assert.ok(list.includes(u), u);
  const ctx = { BOT_ALLOWED_UPDATES: list, Array };
  vm.createContext(ctx);
  vm.runInContext(src.match(/const TG_OPT_IN_UPDATES[\s\S]*?\n}\n/)[0] + "\n;this.ok=webhookUpdatesOk;", ctx);
  assert.equal(ctx.ok([]), false, "default set lacks reactions → setWebhook");
  assert.equal(ctx.ok(["message", "callback_query"]), false);
  assert.equal(ctx.ok(list), true);
  assert.match(src, /update\?\.message_reaction\?\.user\?\.id/, "reactions routed to the user's actor");
  const admin = fs.readFileSync(path.join(__dirname, "..", "3_admin_worker", "admin.js"), "utf8");
  assert.match(admin, /allowed_updates: \["message", "callback_query", "pre_checkout_query", "inline_query", "chat_join_request", "message_reaction", "message_reaction_count"\]/);
});

// ---- end to end through the webhook with a fake Telegram + model
const UID = "4646";
const PUID = "11111111-2222-4333-8444-888888888888";
async function world() {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { GEMINI_API_KEY: "k".repeat(30), CHAT_ACTION_EVERY_MS: "1000", RX_DELAY_MS: "0" } });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  const rate = new Map();
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J({ linked: true, user_id: PUID, status: "approved" }),
    learn_state_get: (b, J) => J({ version: 0, data: {} }),
    learn_recent_attempts: (b, J) => J([]),
    caspier_premium_status: (b, J) => J({ active: false }),
    settings_all: (b, J) => J({}),
    rate_hit: (b, J) => {
      const k = (b.p || {}).key;
      rate.set(k, (rate.get(k) || 0) + 1);
      return J({ allowed: true });
    },
  });
  return w;
}
let seq = 1;
const msg = (text, date) => ({
  update_id: 800000 + seq++,
  message: { message_id: 6000 + seq, chat: { id: Number(UID), type: "private" }, from: { id: Number(UID), first_name: "T" }, date, text },
});
async function send(w, u) {
  assert.equal((await w.webhook(u)).status, 200);
  await w.settle();
}
const of = (w, m) => w.T.calls.filter((c) => c.method === m);

test("RX8 e2e: tags never shown; kind reaction on good news after the answer; 👎 → question; ❤ never mirrored; 👀 cleared", async () => {
  const w = await world();
  const prompts = [];
  let reply = "تبریک! خیلی عالیه. ⟦r=🎉⟧";
  w.setGemini((body, J) => {
    prompts.push(body.systemInstruction.parts.map((p) => p.text).join("\n"));
    return J({ candidates: [{ content: { parts: [{ text: reply }] } }] });
  });
  const now = Math.floor(Date.now() / 1000);
  const u1 = msg("قبول شدم!! تو آزمون آزمایشی رتبه‌م خیلی خوب شد", now);
  await send(w, u1);
  const out1 = of(w, "sendMessage").at(-1).body;
  assert.equal(out1.text, "تبریک! خیلی عالیه.");
  assert.deepEqual(out1.reply_parameters, { message_id: u1.message.message_id, allow_sending_without_reply: true });
  const r1 = of(w, "setMessageReaction").at(-1).body;
  assert.equal(r1.reaction[0].emoji, "🎉", "replaces 👀");
  const iAns = w.T.calls.findIndex((c) => c.method === "sendMessage" && c.body.text === "تبریک! خیلی عالیه.");
  assert.ok(w.T.calls.findLastIndex((c) => c.method === "setMessageReaction") > iAns, "our reaction comes after the answer");
  assert.match(prompts[0], /⟦r=EMOJI⟧/);
  const ours = w.T.sent.length + 1000;
  const react = (e) => ({ update_id: 800000 + seq++, message_reaction: { chat: { id: Number(UID), type: "private" }, message_id: ours, user: { id: Number(UID) }, date: now, old_reaction: [], new_reaction: e ? [{ type: "emoji", emoji: e }] : [] } });
  // ❤ on our answer: no ❤ (or any reaction) put back on the student's message
  const nR = of(w, "setMessageReaction").length;
  const nS = of(w, "sendMessage").length;
  await send(w, react("❤️"));
  assert.equal(of(w, "setMessageReaction").length, nR, "no echo");
  // 👎: one question replying to that answer; a second 👎 on it: nothing more
  await send(w, react("👎"));
  assert.equal(of(w, "sendMessage").length, nS + 1);
  assert.equal(of(w, "sendMessage").at(-1).body.reply_parameters.message_id, ours);
  await send(w, react("👎"));
  assert.equal(of(w, "sendMessage").length, nS + 1, "once per message");
  assert.equal(of(w, "setMessageReaction").length, nR, "still no reaction from us");
  reply = "منظورم جواب سؤال اولت بود. ⟦re=1⟧ ⟦r=🔥⟧";
  const u2 = msg("بیشتر توضیح بده لطفاً", now + 30);
  await send(w, u2);
  const out2 = of(w, "sendMessage").at(-1).body;
  assert.equal(out2.text, "منظورم جواب سؤال اولت بود.");
  assert.deepEqual(out2.reply_parameters, { message_id: u1.message.message_id, allow_sending_without_reply: true });
  const last = of(w, "setMessageReaction").filter((c) => c.body.message_id === u2.message.message_id);
  assert.equal(last[0].body.reaction[0].emoji, "👀");
  assert.deepEqual(last.at(-1).body.reaction, [], "no reaction of ours: the 👀 is cleared");
  assert.match(prompts[1], /#1 «قبول شدم/);
  assert.match(prompts[1], /واکنش 👎/);
  for (const c of of(w, "setMessageReaction")) for (const r of c.body.reaction) assert.ok(new Set(["👀", "🎉"]).has(r.emoji), r.emoji);
});
