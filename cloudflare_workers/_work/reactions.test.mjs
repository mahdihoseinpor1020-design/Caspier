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
      "\n;this.api={rxAllowed,rxValidAi,rxNotable,rxDecide,rxParse,rxState,rxEmpty,rxNoteUser,rxPrompt,rxMarkUsed,rxReplyTarget,rxNoteBot,rxNoteReaction,rxOnUpdate,rxSetReaction,RX_SYS,RX_GAP};",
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

test("RX2 throttle: only notable messages, at most 1 in 4, never two in a row; frustration → ❤ only", () => {
  const { api } = pure();
  let st = { since: 3, last: false };
  let d = api.rxDecide(st, "🔥", "فتوسنتز کجا انجام میشه؟");
  assert.equal(d.emoji, "", "a plain question never gets a reaction");
  st = d.state;
  d = api.rxDecide(st, "🎉", "قبول شدم!! رتبه‌م ۳۰۰ شد");
  assert.equal(d.emoji, "🎉");
  st = d.state;
  assert.deepEqual({ ...st }, { since: 0, last: true });
  // the next three notable messages: no reaction (gap); the fourth may
  const out = [];
  for (let i = 0; i < 4; i++) {
    d = api.rxDecide(st, "🙏", "خیلی ممنون");
    out.push(d.emoji);
    st = d.state;
  }
  assert.deepEqual(out, ["", "", "", "🙏"]);
  // frustration: a festive proposal becomes ❤
  d = api.rxDecide({ since: 5 }, "🔥", "خسته شدم، دیگه نمی‌کشم");
  assert.equal(d.emoji, "❤");
  // invalid proposal → nothing, counter still advances
  d = api.rxDecide({ since: 5 }, "💩", "ممنون");
  assert.equal(d.emoji, "");
  assert.equal(d.state.since, 6);
  // over many turns, never more than 1 in 4
  st = { since: 3 };
  let n = 0;
  for (let i = 0; i < 40; i++) {
    d = api.rxDecide(st, "❤", "مرسی عالی بود");
    if (d.emoji) n++;
    st = d.state;
  }
  assert.equal(n, 10);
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

test("RX5 received reactions: only on our recent answers, newest per message, used once as context (👎 → ask, ❤ → keep)", async () => {
  const { api, mem } = pure();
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
  await api.rxOnUpdate(up(500, "👎"), {});
  let s = api.rxState(mem.get("rx"));
  assert.match(api.rxPrompt(s), /واکنش 👎[\s\S]*بپرس/);
  await api.rxOnUpdate(up(500, "❤️"), {}); // changed their mind
  s = api.rxState(mem.get("rx"));
  assert.equal(s.fb.length, 1);
  assert.match(api.rxPrompt(s), /واکنش ❤[\s\S]*ادامه بده/);
  api.rxMarkUsed(s);
  assert.equal(api.rxPrompt(s), "", "used once");
  await api.rxOnUpdate(up(500, null), {}); // reaction removed
  assert.equal(mem.get("rx").fb.length, 0);
  await api.rxOnUpdate({ update_id: 2, message_reaction_count: { chat: { id: -1 }, message_id: 1, reactions: [] } }, {}); // ignored, no throw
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
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { GEMINI_API_KEY: "k".repeat(30), CHAT_ACTION_EVERY_MS: "1000" } });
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

test("RX8 e2e: tags never shown; kind reaction on good news; reaction on our answer reaches the next prompt; reply_to on #N", async () => {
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
  assert.deepEqual(out1.reply_parameters, { message_id: u1.message.message_id, allow_sending_without_reply: true }, "the answer quotes the student's message (BOT_REPLY_QUOTE default)");
  assert.equal(of(w, "setMessageReaction").at(-1).body.reaction[0].emoji, "🎉", "replaces 👀");
  assert.match(prompts[0], /⟦r=EMOJI⟧/);
  // the student dislikes our answer (the fake Telegram numbers sent messages T.sent.length + 1000)
  const ours = w.T.sent.length + 1000;
  await send(w, { update_id: 800000 + seq++, message_reaction: { chat: { id: Number(UID), type: "private" }, message_id: ours, user: { id: Number(UID) }, date: now, old_reaction: [], new_reaction: [{ type: "emoji", emoji: "👎" }] } });
  reply = "منظورم جواب سؤال اولت بود. ⟦re=1⟧ ⟦r=🔥⟧";
  await send(w, msg("بیشتر توضیح بده لطفاً", now + 30));
  const out2 = of(w, "sendMessage").at(-1).body;
  assert.equal(out2.text, "منظورم جواب سؤال اولت بود.");
  assert.deepEqual(out2.reply_parameters, { message_id: u1.message.message_id, allow_sending_without_reply: true });
  assert.equal(of(w, "setMessageReaction").at(-1).body.reaction[0].emoji, "👀", "no AI reaction: not notable + throttled");
  assert.match(prompts[1], /#1 «قبول شدم/);
  assert.match(prompts[1], /واکنش 👎[\s\S]*بپرس/);
});
