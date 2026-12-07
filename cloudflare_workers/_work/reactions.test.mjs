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
function pure({ model = null, hist = [] } = {}) {
  const calls = [];
  const bodies = [];
  const mem = new Map();
  const notes = [];
  const ctx = { Date, Math, Number, String, Array, Set, Promise, JSON, parseInt, calls };
  ctx.tgRaw = async (env, method, body) => (calls.push({ method, body }), { ok: true });
  ctx.ustore = () => ({ get: async (k) => mem.get(k) ?? null, put: async (k, v) => void mem.set(k, JSON.parse(JSON.stringify(v))) });
  ctx.aovBanned = () => false;
  ctx.proGeminiKey = () => "k".repeat(30);
  ctx.proGeminiModel = () => "m";
  ctx.proGeminiUrl = () => "https://model";
  ctx.fetchTimeoutSignal = () => null;
  ctx.mbRecent = async () => hist;
  ctx.mbMemAdd = async (env, uid, puid, f) => (notes.push(...f), f.length);
  ctx.platformUser = async () => ({ ok: false });
  // the mocked model: model(body) → a decision object, a raw string, or throws (= error / timeout)
  ctx.geminiFetch = async (env, url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    const d = await model(body);
    const text = typeof d === "string" ? d : JSON.stringify(d);
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) };
  };
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "reactions.js"), "utf8") +
      "\n;this.api={rxAllowed,rxGuard,rxNoteOwn,rxParse,rxState,rxEmpty,rxNoteUser,rxPrompt,rxMarkUsed,rxReplyTarget,rxNoteBot,rxNoteReaction,rxOnUpdate,rxSetReaction,rxFeedbackRails,rxIsCommand,RX_SYS,RX_FB_SYS,RX_TELEGRAM};",
    ctx
  );
  return { api: ctx.api, calls, mem, bodies, notes };
}

test("RX1 allowed emoji: Telegram's full list (variation selector ignored); junk rejected", () => {
  const { api } = pure();
  assert.equal(api.rxAllowed("❤️"), "❤");
  assert.equal(api.rxAllowed("🗿"), "🗿");
  assert.equal(api.rxAllowed("🦖"), "", "not a Telegram reaction");
  assert.equal(api.rxAllowed("hello"), "");
  for (const e of api.RX_TELEGRAM) assert.ok(api.RX_SYS.includes(e) && api.RX_FB_SYS.includes(e), "model sees the full list: " + e);
});

test("RX2 own reaction = the model's choice through rails only: invalid dropped, no echo, no commands, one per message", () => {
  const { api } = pure();
  const st = api.rxEmpty();
  assert.equal(api.rxGuard(st, "🗿", "این سؤال رو ببین", 10), "🗿", "any Telegram emoji the model picks is honored");
  assert.equal(api.rxGuard(st, "🦖", "متن", 10), "", "not in Telegram's list");
  assert.equal(api.rxGuard(st, "", "متن", 10), "");
  assert.equal(api.rxGuard(st, "👀", "متن", 10), "", "our seen marker is not a reaction");
  assert.equal(api.rxGuard(st, "🔥", "قبول شدم 🔥🔥", 10), "", "never echo the student's own emoji");
  assert.equal(api.rxGuard(st, "❤", "مرسی ❤️", 10), "", "echo check ignores variation selectors");
  assert.equal(api.rxGuard(st, "🎉", "/start", 10), "", "never on commands");
  api.rxNoteOwn(st, 10, "🎉");
  assert.equal(api.rxGuard(st, "🔥", "متن", 10), "", "max one bot reaction per message");
  assert.equal(api.rxGuard(st, "🔥", "متن", 11), "🔥");
  for (const e of ["🤗", "🏆", "😎", "🤓", "🫡"]) api.rxNoteOwn(st, 12, e);
  assert.equal(JSON.stringify(st.ue), JSON.stringify(["🤗", "🏆", "😎", "🤓", "🫡"]), "last emojis kept for the prompt");
  assert.match(api.rxPrompt(st), /واکنش‌های اخیر خودت \(تکرارشان نکن\): 🤗 🏆 😎 🤓 🫡/);
});

test("RX3 tags: structured decision parsed and removed (json, null, legacy, Persian digits); text never keeps a tag", () => {
  const { api } = pure();
  const a = api.rxParse('آفرین! جوابت درسته.\n⟦rx={"react":"🏆","why":"بالاخره حلش کرد"}⟧ ⟦re=2⟧');
  assert.deepEqual({ ...a }, { text: "آفرین! جوابت درسته.", reaction: "🏆", why: "بالاخره حلش کرد", replyTo: 2, ask: false, on: "" });
  assert.equal(api.rxParse('متن ⟦rx={"react":null,"why":"سؤال عادی"}⟧').reaction, "");
  assert.equal(api.rxParse('متن ⟦rx={"react":"❤️","why":"x"⟧').reaction, "❤", "broken json: react still read");
  assert.deepEqual({ ...api.rxParse("جواب [[re=#۳]] اینه") }, { text: "جواب  اینه", reaction: "", why: "", replyTo: 3, ask: false, on: "" });
  assert.equal(api.rxParse("x ⟦r=❤️⟧").reaction, "❤");
  assert.equal(api.rxParse("فقط متن").text, "فقط متن");
  assert.ok(!/[⟦⟧]/.test(api.rxParse("a ⟦rx=🔥 b").text));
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
  assert.ok(api.RX_SYS.length < 900, "compact system addition");
  // only the last 6 are kept
  for (let i = 0; i < 10; i++) r = api.rxNoteUser(r.st, { message_id: 20 + i, date: t0 + 100 + i }, "x" + i);
  assert.equal(r.st.ri.length, 6);
});

const upd = (mid, emoji, extra = {}) => ({
  update_id: 1,
  message_reaction: { chat: { id: 7, type: "private" }, message_id: mid, user: { id: 7 }, date: 1, old_reaction: [], new_reaction: emoji ? [{ type: "emoji", emoji }] : [], ...extra },
});
const HIST = [
  { r: "u", t: "بالاخره مسئله‌ی میتوز رو خودم حل کردم", id: 40 },
  { r: "a", t: "میتوز دو مرحله دارد…", id: 500 },
];
function seeded(opts) {
  const p = pure({ hist: HIST, ...opts });
  const st = p.api.rxEmpty();
  p.api.rxNoteBot(st, { message_id: 500 }, "میتوز دو مرحله دارد…");
  p.mem.set("rx", st);
  return p;
}

test("RX5 student's reaction → the model decides (react / reply / both); its own words; reply_to that bot message; stored", async () => {
  let d = { action: "both", emoji: "🏆", text: "دیدی گفتم از پسش برمیای؟ 😄", note: "توضیح مرحله‌به‌مرحله را دوست دارد" };
  const { api, calls, mem, bodies, notes } = seeded({ model: () => d });
  await api.rxOnUpdate(upd(499, "❤"), {}); // not ours
  await api.rxOnUpdate(upd(500, "❤", { chat: { id: -100, type: "supergroup" } }), {}); // groups ignored
  assert.equal(bodies.length, 0, "no model call for those");
  await api.rxOnUpdate(upd(500, "❤️"), {});
  assert.equal(bodies.length, 1, "one compact call");
  const u = bodies[0].contents[0].parts[0].text;
  assert.match(u, /پیام تو: «میتوز دو مرحله دارد…»/);
  assert.match(u, /پیام قبلی دانش‌آموز: «بالاخره مسئله‌ی میتوز/);
  assert.match(u, /واکنش دانش‌آموز روی پیام تو: ❤/);
  assert.equal(bodies[0].generationConfig.responseMimeType, "application/json");
  assert.match(bodies[0].systemInstruction.parts[0].text, /کاسپیر/);
  const r = calls.find((c) => c.method === "setMessageReaction");
  assert.equal(r.body.message_id, 40, "reaction goes on the student's previous message");
  assert.equal(r.body.reaction[0].emoji, "🏆");
  const m = calls.find((c) => c.method === "sendMessage");
  assert.equal(m.body.text, d.text, "the model's own text, not a template");
  assert.equal(m.body.reply_parameters.message_id, 500);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /مرحله‌به‌مرحله/);
  const s = api.rxState(mem.get("rx"));
  assert.match(api.rxPrompt(s), /واکنش ❤ گذاشت/, "context line for the next answer");
  api.rxMarkUsed(s);
  assert.doesNotMatch(api.rxPrompt(s), /واکنش ❤/, "used once");
  // a second reaction on the same message: the model may be asked, but nothing more is sent
  const n = calls.length;
  await api.rxOnUpdate(upd(500, "🔥"), {});
  assert.equal(calls.length, n, "acted once per message");
  await api.rxOnUpdate({ update_id: 2, message_reaction_count: { chat: { id: -1 }, message_id: 1, reactions: [] } }, {}); // no throw
});

test("RX5b rails on the feedback decision: none, invalid emoji, echo, command, reply cap, model failure → nothing", async () => {
  // none
  let p = seeded({ model: () => ({ action: "none", emoji: null, text: null, note: null }) });
  await p.api.rxOnUpdate(upd(500, "👍"), {});
  assert.equal(p.calls.length, 0);
  // invalid emoji dropped (a reply alone still allowed)
  p = seeded({ model: () => ({ action: "react", emoji: "🦖" }) });
  await p.api.rxOnUpdate(upd(500, "👍"), {});
  assert.equal(p.calls.length, 0, "invalid emoji dropped");
  // echo of the student's own reaction dropped
  p = seeded({ model: () => ({ action: "react", emoji: "❤" }) });
  await p.api.rxOnUpdate(upd(500, "❤️"), {});
  assert.equal(p.calls.length, 0, "no echo");
  // the student's previous message was a command → no reaction on it
  p = pure({ hist: [{ r: "u", t: "/start", id: 40 }, { r: "a", t: "سلام!", id: 500 }], model: () => ({ action: "react", emoji: "🤗" }) });
  const st = p.api.rxEmpty();
  p.api.rxNoteBot(st, { message_id: 500 }, "سلام!");
  p.mem.set("rx", st);
  await p.api.rxOnUpdate(upd(500, "👍"), {});
  assert.equal(p.calls.length, 0, "never react to commands");
  // model error / timeout / junk → nothing
  for (const bad of [() => { throw new Error("timeout"); }, () => "not json", () => null]) {
    p = seeded({ model: bad });
    await p.api.rxOnUpdate(upd(500, "👎"), {});
    assert.equal(p.calls.length, 0, "fail-safe");
    assert.equal(p.api.rxState(p.mem.get("rx")).fb.length, 1, "signal still stored for the next answer");
  }
  // unsolicited reply cap: ≤1 per 10 min per user
  const T0 = 1_800_000_000_000;
  const s2 = pure().api.rxEmpty();
  const rails = pure().api.rxFeedbackRails;
  const d = { action: "reply", text: "  باشه،   دفعه بعد کوتاه‌تر  " };
  const a = rails(s2, d, { mid: 1, prev: null, used: [], now: T0 });
  assert.equal(a.reply, "باشه، دفعه بعد کوتاه‌تر");
  s2.ur = T0;
  assert.equal(rails(s2, d, { mid: 2, prev: null, used: [], now: T0 + 5 * 60_000 }).reply, "", "capped within 10 min");
  assert.equal(rails(s2, d, { mid: 3, prev: null, used: [], now: T0 + 11 * 60_000 }).reply, "باشه، دفعه بعد کوتاه‌تر");
  assert.equal(rails(s2, { action: "reply", text: "x" }, { mid: 1, prev: null, used: [], now: T0 + 11 * 60_000 }).reply, "x");
  s2.ack = [4];
  assert.deepEqual({ ...rails(s2, d, { mid: 4, prev: null, used: [], now: T0 + 99 * 60_000 }) }, { react: "", reply: "", note: "" }, "once per message");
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

test("RX8 e2e: model-chosen reaction after the answer (tags hidden); student's reaction → model decides; no echo; failure → nothing", async () => {
  const w = await world();
  const prompts = [];
  const fbCalls = [];
  let reply = 'وای چه خبر خوبی! ⟦rx={"react":"🏆","why":"قبولی"}⟧';
  let fb = () => ({ action: "none" });
  w.setGemini((body, J) => {
    if (body.generationConfig?.responseMimeType === "application/json") {
      fbCalls.push(body);
      let d;
      try {
        d = fb(body);
      } catch {
        return new Response("err", { status: 500 });
      }
      return J({ candidates: [{ content: { parts: [{ text: JSON.stringify(d) }] } }] });
    }
    prompts.push(body.systemInstruction.parts.map((p) => p.text).join("\n"));
    return J({ candidates: [{ content: { parts: [{ text: reply }] } }] });
  });
  const now = Math.floor(Date.now() / 1000);
  const u1 = msg("قبول شدم!! تو آزمون آزمایشی رتبه‌م خیلی خوب شد", now);
  await send(w, u1);
  const out1 = of(w, "sendMessage").at(-1).body;
  assert.equal(out1.text, "وای چه خبر خوبی!");
  assert.equal(fbCalls.length, 0, "own reaction rides on the main call: no extra model call");
  const r1 = of(w, "setMessageReaction").at(-1).body;
  assert.equal(r1.reaction[0].emoji, "🏆", "the model's free choice, replaces 👀");
  const iAns = w.T.calls.findIndex((c) => c.method === "sendMessage" && c.body.text === "وای چه خبر خوبی!");
  assert.ok(w.T.calls.findLastIndex((c) => c.method === "setMessageReaction") > iAns, "our reaction comes after the answer");
  assert.match(prompts[0], /⟦rx=/);
  const ours = w.T.sent.length + 1000;
  const react = (e) => ({ update_id: 800000 + seq++, message_reaction: { chat: { id: Number(UID), type: "private" }, message_id: ours, user: { id: Number(UID) }, date: now, old_reaction: [], new_reaction: e ? [{ type: "emoji", emoji: e }] : [] } });
  // ❤ on our answer: the model wants to echo ❤ → dropped by the rail; nothing visible
  fb = () => ({ action: "react", emoji: "❤" });
  const nR = of(w, "setMessageReaction").length;
  const nS = of(w, "sendMessage").length;
  await send(w, react("❤️"));
  assert.equal(fbCalls.length, 1);
  assert.equal(of(w, "setMessageReaction").length, nR, "no echo");
  // model failure → nothing
  fb = () => {
    throw new Error("boom");
  };
  await send(w, react("🤔"));
  assert.equal(of(w, "sendMessage").length, nS, "fail-safe");
  // 👎: the model writes its own short reply, replying to that answer
  fb = () => ({ action: "reply", text: "ای بابا، کجاش گنگ بود؟ بگو تا یه جور دیگه بگم." });
  await send(w, react("👎"));
  assert.equal(of(w, "sendMessage").length, nS + 1);
  assert.equal(of(w, "sendMessage").at(-1).body.text, "ای بابا، کجاش گنگ بود؟ بگو تا یه جور دیگه بگم.");
  assert.equal(of(w, "sendMessage").at(-1).body.reply_parameters.message_id, ours);
  await send(w, react("💩"));
  assert.equal(of(w, "sendMessage").length, nS + 1, "acted once per message");
  // next answer: feedback context line + our last emojis; a command never gets a reaction; no tag → 👀 cleared
  reply = "منظورم جواب سؤال اولت بود. ⟦re=1⟧";
  const u2 = msg("بیشتر توضیح بده لطفاً", now + 30);
  await send(w, u2);
  const out2 = of(w, "sendMessage").at(-1).body;
  assert.equal(out2.text, "منظورم جواب سؤال اولت بود.");
  assert.deepEqual(out2.reply_parameters, { message_id: u1.message.message_id, allow_sending_without_reply: true });
  const last = of(w, "setMessageReaction").filter((c) => c.body.message_id === u2.message.message_id);
  assert.deepEqual(last.at(-1).body.reaction, [], "no reaction chosen: the 👀 is cleared");
  assert.match(prompts[1], /#1 «قبول شدم/);
  assert.match(prompts[1], /واکنش 💩/, "the latest reaction on that answer");
  assert.match(prompts[1], /واکنش‌های اخیر خودت \(تکرارشان نکن\): 🏆/);
});

test("RX9 explicit request intent: named / unnamed / replied / disallowed; normal sentences are not requests", () => {
  const { api } = pureAsk();
  const f = api.rxAskIntent;
  assert.deepEqual({ ...f("یه قلب بزن") }, { named: "❤", target: "current", pure: true });
  assert.deepEqual({ ...f("لایکش کن", true) }, { named: "👍", target: "replied", pure: true });
  assert.deepEqual({ ...f("ری‌اکشن بزن") }, { named: "", target: "current", pure: true });
  assert.equal(f("یه 🔥 بذار روش").named, "🔥");
  assert.equal(f("میشه یه قلب بزنی؟").named, "❤");
  assert.equal(f("ری اکشن بزن و بگو میتوز چیه").pure, false);
  for (const s of ["یه سوال بزن", "آزمون بزن", "قلب چطور خون پمپ می‌کنه؟", "چطور ری‌اکشن بزنم؟", "ری‌اکشن نزن", "یه زنگ بزن", "/start"]) assert.equal(f(s), null, s);
  assert.deepEqual({ ...api.rxPickAsked("🌹", "", []) }, { e: "❤", sub: true, from: "🌹" }, "not a Telegram reaction → closest");
  assert.equal(api.rxPickAsked("👍🏻", "", []).e, "👍", "skin tone ignored");
  assert.equal(api.rxPickAsked("", "🤩", []).e, "🤩", "unnamed → the model's pick");
  const fb = api.rxPickAsked("", "", ["❤"]).e;
  assert.ok(api.rxAllowed(fb) && fb !== "❤", "unnamed, no pick → a varied allowed one");
});
function pureAsk() {
  const ctx = { Date, Math, Number, String, Array, Set, Promise, JSON, parseInt, RegExp };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "reactions.js"), "utf8") + "\n;this.api={rxAskIntent,rxPickAsked,rxAllowed};", ctx);
  return ctx;
}

test("RX10 e2e: explicit requests are always honoured (named, replied-to, unnamed, disallowed, echo, mixed, model's tool call)", async () => {
  const w = await world();
  let modelCalls = 0;
  let reply = () => ({ text: "باشه 🙂" });
  const prompts = [];
  w.setGemini((body, J) => {
    if (body.generationConfig?.responseMimeType === "application/json") return J({ candidates: [{ content: { parts: [{ text: '{"action":"none"}' }] } }] });
    modelCalls++;
    prompts.push(body.systemInstruction.parts.map((p) => p.text).join("\n"));
    const r = reply();
    const parts = r.call ? [{ functionCall: r.call }] : [{ text: r.text }];
    return J({ candidates: [{ content: { parts } }] });
  });
  const now = Math.floor(Date.now() / 1000);
  const rx = (mid) => of(w, "setMessageReaction").filter((c) => c.body.message_id === mid).at(-1)?.body.reaction || null;
  const withReply = (u, id, text = "پیام قبلی") => ((u.message.reply_to_message = { message_id: id, chat: u.message.chat, from: u.message.from, date: now - 50, text }), u);

  // 1) named emoji, nothing else asked → reaction at once, no model call, no extra message
  const u1 = msg("یه قلب بزن", now);
  let nS = of(w, "sendMessage").length;
  await send(w, u1);
  assert.deepEqual(rx(u1.message.message_id), [{ type: "emoji", emoji: "❤" }]);
  assert.equal(modelCalls, 0, "no AI quota for a plain request");
  assert.equal(of(w, "sendMessage").length, nS);

  // 2) replied to a message → the reaction goes on THAT message (even one we already reacted on)
  const u2 = withReply(msg("لایکش کن", now + 5), u1.message.message_id);
  await send(w, u2);
  assert.deepEqual(rx(u1.message.message_id), [{ type: "emoji", emoji: "👍" }], "replied-to message, replaces our earlier one");

  // 3) the named emoji is in the student's text → no "echo" rail for an asked reaction
  const u3 = msg("یه ❤️ بزن", now + 10);
  await send(w, u3);
  assert.deepEqual(rx(u3.message.message_id), [{ type: "emoji", emoji: "❤" }]);

  // 4) not a Telegram reaction → the closest one + one short line
  const u4 = msg("یه 🌹 بزن", now + 15);
  nS = of(w, "sendMessage").length;
  await send(w, u4);
  assert.deepEqual(rx(u4.message.message_id), [{ type: "emoji", emoji: "❤" }]);
  assert.equal(of(w, "sendMessage").length, nS + 1);
  assert.match(of(w, "sendMessage").at(-1).body.text, /«🌹».*❤/);

  // 5) unnamed → the model is told it MUST react; its pick is used
  reply = () => ({ text: 'چشم! ⟦rx={"react":"🤩","ask":true}⟧' });
  const u5 = msg("ری‌اکشن بزن", now + 20);
  await send(w, u5);
  assert.equal(modelCalls, 1);
  assert.match(prompts.at(-1), /صریحاً خواسته/);
  assert.deepEqual(rx(u5.message.message_id), [{ type: "emoji", emoji: "🤩" }]);
  assert.equal(of(w, "sendMessage").at(-1).body.text, "چشم!");

  // 6) unnamed and the model forgets the tag ("often none") → still a reaction (an allowed one)
  reply = () => ({ text: "باشه" });
  const u6 = msg("واکنش بذار روی پیامم", now + 25);
  await send(w, u6);
  const e6 = rx(u6.message.message_id);
  assert.ok(e6 && e6.length === 1 && RX_OK.has(e6[0].emoji.replace(/\uFE0F/g, "")), JSON.stringify(e6));

  // 7) a request inside a real question → the model answers AND the named reaction is put, whatever the model chose
  reply = () => ({ text: 'میتوز تقسیم سلولیه که ... ⟦rx={"react":null}⟧' });
  const u7 = msg("یه قلب بزن و بگو میتوز چیه", now + 30);
  await send(w, u7);
  assert.match(of(w, "sendMessage").at(-1).body.text, /^میتوز/);
  assert.deepEqual(rx(u7.message.message_id), [{ type: "emoji", emoji: "❤" }]);

  // 8) the model routes it through the registry action reactions.react (reply → the replied-to message)
  reply = () => ({ call: { name: "reactions", args: { op: "react", target: "replied", emoji: "🔥" } } });
  const u8 = withReply(msg("روی اون پیامم یه چیزی بزن ببینم", now + 35), u5.message.message_id);
  await send(w, u8);
  assert.deepEqual(rx(u5.message.message_id), [{ type: "emoji", emoji: "🔥" }], "the replied-to message");
  assert.deepEqual(rx(u8.message.message_id), [], "the 👀 on the request itself is cleared");

  // 9) normal messages keep the AI-decided behaviour: no tag → no reaction (👀 cleared)
  reply = () => ({ text: "سلام! چطوری؟" });
  const u9 = msg("سلام خوبی", now + 40);
  await send(w, u9);
  assert.deepEqual(rx(u9.message.message_id), []);
});
const RX_OK = new Set(fs.readFileSync(path.join(__dirname, "reactions.js"), "utf8").match(/const RX_TELEGRAM = \[([\s\S]*?)\];/)[1].match(/"([^"]+)"/g).map((x) => x.slice(1, -1).replace(/\uFE0F/g, "")));
