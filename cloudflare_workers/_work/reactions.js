// ---------------------------------------------------------------------------
// Reactions & replies (Telegram Bot API) — the AI chat's sense of how its answers land, and its own small gestures.
//  1) Users' reactions (`message_reaction`, private chats) on our answers are FEEDBACK, read in context — never echoed back:
//     👎/💩/😢… → one short question replying to THAT answer (once per message) + a memory note; 🤔/🤨 → one offer of a
//     clearer version (once per message); ❤/🔥/👍… → a stored preference signal, usually nothing visible (at most one brief
//     warm line a day, only on the latest fresh answer); 🤣/😁 → nothing. The next answer gets one context line either way.
//  2) The AI's own reaction on a student's message: cheap heuristics read the message (good news, thanks, frustration,
//     a joke, a question, a command); the main model call's optional tail tag ⟦r=EMOJI⟧ is its reading of the context and
//     only settles the ambiguous cases. Human rhythm: most messages get nothing, questions and commands never, thanks only
//     sometimes, never the same emoji twice in a row, a turn gap + time cooldown per user. Sent after the answer via
//     ctx.waitUntil with a small delay; the transient 👀 is cleared when there is no reaction.
//  3) Replies: the model may add ⟦re=N⟧ (N = the short number of one of the student's recent messages, listed in the prompt)
//     when replying to that message removes ambiguity. Always allow_sending_without_reply.
// Tags are stripped before anything is shown, cached or stored. Maintenance mode drops reaction updates (mtGateUpdate).
// ---------------------------------------------------------------------------

// Telegram's standard reaction emoji (ReactionTypeEmoji). Compared without variation selectors (U+FE0F).
const RX_TELEGRAM = [
  "👍", "👎", "❤", "🔥", "🥰", "👏", "😁", "🤔", "🤯", "😱", "🤬", "😢", "🎉", "🤩", "🤮", "💩", "🙏", "👌", "🕊", "🤡", "🥱",
  "🥴", "😍", "🐳", "❤‍🔥", "🌚", "🌭", "💯", "🤣", "⚡", "🍌", "🏆", "💔", "🤨", "😐", "🍓", "🍾", "💋", "🖕", "😈", "😴",
  "😭", "🤓", "👻", "👨‍💻", "👀", "🎃", "🙈", "😇", "😨", "🤝", "✍", "🤗", "🫡", "🎅", "🎄", "☃", "💅", "🤪", "🗿", "🆒",
  "💘", "🙉", "🦄", "😘", "💊", "🙊", "😎", "👾", "🤷‍♂", "🤷", "🤷‍♀", "😡",
];
// what the AI itself may put on a student's message: warm, never mocking or crude
const RX_AI_OK = ["❤", "🔥", "👏", "🎉", "💯", "🙏", "🤗", "🏆", "😍", "🤩", "👍", "👌", "✍", "🫡", "🥰", "⚡", "🤝", "😁", "❤‍🔥"];
const RX_NEG = new Set(["👎", "💔", "🤬", "😡", "🤮", "💩", "😢", "😭", "🥱", "😴", "🤡", "🖕", "🤦"]);
const RX_CONFUSED = new Set(["🤔", "🤨", "😐", "🤷", "🤷‍♂", "🤷‍♀"]); // "not clear" → offer a clearer version
const RX_POS = new Set(["❤", "🔥", "👍", "👏", "😍", "🥰", "💯", "🤩", "🏆", "🎉", "❤‍🔥", "🙏", "👌", "🤗", "😁", "⚡", "🫡", "🤝", "😘", "💘"]);
// what each kind of message may get (all in Telegram's list); the model's proposal wins when it is in the pool
const RX_KIND = { good: ["🎉", "🔥", "👏", "🏆", "💯"], thanks: ["❤", "🙏", "🤗"], frustrated: ["🤗", "❤"], funny: ["😁"] };
const RX_GAP = 3; // plain turns needed between two AI reactions (≈ at most 1 in 4)
const RX_COOL_MS = 15 * 60_000; // and at least this long (frustration: RX_COOL_SUPPORT_MS, one turn)
const RX_COOL_SUPPORT_MS = 3 * 60_000;
const RX_WARM_MS = 24 * 3600_000; // at most one warm line a day for a liked answer
const RX_WARM = ["خوشحالم که به کارت اومد 🌱", "مرسی که گفتی؛ با همین روش ادامه می‌دیم 💪", "دمت گرم! هر جا گیر کردی، من هستم."];
const RX_LOVE = new Set(["❤", "🥰", "😍", "❤‍🔥", "🙏", "🤗", "💘"]);
const RX_KEEP = 6; // recent student messages / AI answers / reactions kept per user
const RX_FRESH_MS = 24 * 3600_000; // a reaction older than this is no longer "about the last answer"
const RX_BURST_S = 120; // two student messages this close, the second written before our reply arrived = "several in a row"

const rxNorm = (e) => String(e || "").replace(/\uFE0F/g, "").trim();
const RX_TG_SET = new Set(RX_TELEGRAM.map(rxNorm));
const RX_AI_SET = new Set(RX_AI_OK.map(rxNorm));
function rxAllowed(e) {
  const n = rxNorm(e);
  return RX_TG_SET.has(n) ? n : "";
}
// the model's choice → a valid, kind emoji or ""
function rxValidAi(e) {
  const n = rxAllowed(e);
  return n && RX_AI_SET.has(n) ? n : "";
}

// Is this message emotionally notable? → "thanks" | "good" | "frustrated" | "" (lightweight, Persian + a little English)
const RX_RE = {
  frustrated:
    /(?:خسته\s*شدم|ناامید|نا\s*امید|دیگه\s*نمی\s*‌?(?:کشم|تونم)|بریدم|اعصابم|استرس|می\s*‌?ترسم|گریه|حالم\s*بده|افتضاح|داغونم|حوصله\s*ندارم|قبول\s*نمی\s*‌?شم|نمی\s*‌?فهمم\s*اصلا|😢|😭|😞|😔|💔|\bfrustrat|\bgive up\b)/i,
  thanks: /(?:ممنون|مرسی|متشکر|سپاس|دمت\s*گرم|دستت\s*درد\s*نکنه|قربونت|عالی\s*بود|خیلی\s*خوب\s*بود|\bthanks?\b|\bthx\b|🙏|❤|😍|🥰)/i,
  funny: /(?:😂|🤣|😆|😹|خخخ+|ه{4,}|\blol\b|\bhaha)/i,
  good:
    /(?:قبول\s*شدم|رتبه(?:‌|\s)?(?:م|ام)\s|تراز(?:‌|\s)?(?:م|ام)\s|نمره(?:‌|\s)?(?:م|ام)\s|بیست\s*شدم|۲۰\s*گرفتم|درست\s*(?:زدم|بود|گفتم|شد)|جواب(?:‌|\s)?(?:م|ام)?\s*درست|بالاخره|فهمیدم|یاد\s*گرفتم|موفق\s*شدم|تموم\s*کردم|خبر\s*خوب|خوشحالم|ایول|هورا|🎉|🔥|💪|\bpassed\b|\bgot it\b)/i,
};
function rxNotable(text) {
  const t = String(text || "").slice(0, 600);
  if (RX_RE.frustrated.test(t)) return "frustrated";
  if (RX_RE.good.test(t)) return "good";
  if (RX_RE.thanks.test(t)) return "thanks";
  if (RX_RE.funny.test(t)) return "funny";
  return "";
}

const RX_QUESTION = /[؟?]|^\s*(?:چرا|چطور|چگونه|کجا|کی|چی|چه|آیا|میشه|می‌شه|توضیح|حل\s*کن)/;
const rxIsCommand = (t) => /^\s*\//.test(String(t || ""));
// The server's final word on the AI's own reaction. state = { since: plain turns since the last reaction, at: its ms,
// le: the last emoji }, salt = the message id (deterministic variety). → { emoji: "" | one emoji, state }
function rxDecide(state, proposed, text, now = Date.now(), salt = 0) {
  const st = { since: Number.isFinite(state?.since) ? state.since : RX_GAP, at: Number(state?.at) || 0, le: rxNorm(state?.le) };
  const skip = { emoji: "", state: { since: Math.min(99, st.since + 1), at: st.at, le: st.le } };
  const t = String(text || "").trim();
  if (!t || rxIsCommand(t)) return skip;
  const kind = rxNotable(t);
  const prop = rxValidAi(proposed);
  let pool = RX_KIND[kind];
  if (!pool) {
    if (!prop || RX_QUESTION.test(t)) return skip; // a plain question / message: nothing
    pool = [prop]; // ambiguous: the model read the context and proposed one; allowed rarely (double gap)
  }
  const support = kind === "frustrated";
  const gap = support ? 1 : kind ? RX_GAP : RX_GAP * 2;
  if (st.since < gap || now - st.at < (support ? RX_COOL_SUPPORT_MS : RX_COOL_MS)) return skip;
  const h = Math.abs(Math.floor(Number(salt) || 0));
  if (kind === "thanks" && h % 2) return skip; // thanks: only sometimes
  if (kind === "funny" && h % 3) return skip; // a joke: now and then
  let e = pool.includes(prop) ? prop : pool[h % pool.length];
  if (e === st.le) e = pool.find((x) => x !== st.le) || "";
  if (!e) return skip;
  return { emoji: e, state: { since: 0, at: now, le: e } };
}

// The model's tail tags → { text (tags removed), reaction, replyTo (the short number N or 0) }
const RX_TAG_RE = /[⟦\[]{1,2}\s*(r|re)\s*[=:]\s*([^\]⟧\n]{0,24})[\]⟧]{1,2}/gi;
function rxParse(raw) {
  let reaction = "";
  let replyTo = 0;
  const text = String(raw || "")
    .replace(RX_TAG_RE, (_, k, v) => {
      const key = k.toLowerCase();
      const val = String(v || "").trim();
      if (key === "r" && !reaction) reaction = rxNorm(val);
      if (key === "re" && !replyTo) replyTo = parseInt(val.replace(/[#\s]/g, "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)), 10) || 0;
      return "";
    })
    .replace(/[⟦⟧]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return { text, reaction, replyTo };
}

// ---- per-user state: { ri: [{n, id, d, x}] student messages, bm: [{id, x}] AI answers, fb: [{e, x, t, used}] reactions,
//      th: {since, at, le} throttle, ack: {m: [ids answered], w: ms of the last warm line}, pf: {p, n} feedback counts, bot: ms of our last AI answer, seq: next short number }
function rxEmpty() {
  return { ri: [], bm: [], fb: [], th: { since: RX_GAP, at: 0, le: "" }, ack: { m: [], w: 0 }, pf: { p: 0, n: 0 }, bot: 0, seq: 1 };
}
function rxState(v) {
  const s = v && typeof v === "object" ? v : {};
  const e = rxEmpty();
  return {
    ack: { m: Array.isArray(s.ack?.m) ? s.ack.m.slice(-20) : [], w: Number(s.ack?.w) || 0 },
    pf: { p: Number(s.pf?.p) || 0, n: Number(s.pf?.n) || 0 },
    ri: Array.isArray(s.ri) ? s.ri.slice(-RX_KEEP) : e.ri,
    bm: Array.isArray(s.bm) ? s.bm.slice(-RX_KEEP) : e.bm,
    fb: Array.isArray(s.fb) ? s.fb.slice(-RX_KEEP) : e.fb,
    th: s.th && typeof s.th === "object" ? s.th : e.th,
    bot: Number(s.bot) || 0,
    seq: Number(s.seq) > 0 ? Number(s.seq) : 1,
  };
}
const rxSnip = (t, n = 70) => String(t || "").replace(/\s+/g, " ").trim().slice(0, n);

// a student's message enters the short index; returns { st, n (its number), burst }
function rxNoteUser(st, message, text) {
  const id = Number(message?.message_id) || 0;
  const d = Number(message?.date) || Math.floor(Date.now() / 1000);
  const prev = st.ri.at(-1);
  const burst = !!(prev && d - prev.d <= RX_BURST_S && (st.bot < prev.d * 1000 || d * 1000 < st.bot));
  const n = st.seq > 99 ? 1 : st.seq;
  st.seq = n + 1;
  st.ri = [...st.ri.filter((r) => r.n !== n), { n, id, d, x: rxSnip(text, 60) }].slice(-RX_KEEP);
  return { st, n, burst };
}
// the prompt lines: recent student messages with their numbers (only when there is more than one), unused reaction feedback
function rxPrompt(st, now = Date.now()) {
  const lines = [];
  const recent = st.ri.filter((r) => now - r.d * 1000 < 30 * 60_000);
  if (recent.length > 1) lines.push("پیام‌های اخیر دانش‌آموز (شماره برای ⟦re=N⟧): " + recent.map((r) => `#${r.n} «${r.x}»`).join(" · "));
  const fb = st.fb.filter((f) => !f.used && now - f.t < RX_FRESH_MS).at(-1);
  if (fb) {
    const e = (fb.e || []).join("");
    const neg = rxIsNeg(fb.e);
    const conf = !neg && (fb.e || []).some((x) => RX_CONFUSED.has(x));
    const pos = !neg && !conf && rxIsPos(fb.e);
    const how = neg
      ? "یعنی راضی نبوده: این بار ساده‌تر، دقیق‌تر و کوتاه‌تر جواب بده."
      : conf
        ? "یعنی برایش گنگ بوده: ساده‌تر و با یک مثال توضیح بده."
        : pos
        ? "یعنی پسندیده: همین سبک و لحن را ادامه بده."
        : "";
    if (how) lines.push(`دانش‌آموز به جواب قبلی‌ات («${fb.x}») واکنش ${e} داد؛ ${how}`);
  }
  return lines.join("\n");
}
function rxMarkUsed(st) {
  st.fb = st.fb.map((f) => ({ ...f, used: true }));
  return st;
}
// which message_id our answer replies to (or 0 = plain send)
function rxReplyTarget(st, chosen, currentId, burst) {
  if (chosen) {
    const r = st.ri.find((x) => x.n === chosen);
    if (r && r.id) return r.id;
  }
  return burst && currentId ? currentId : 0;
}
// our answer was sent: remember its id (to recognise reactions on it) and when
function rxNoteBot(st, sent, text, now = Date.now()) {
  const id = Number(sent?.message_id) || 0;
  if (id) st.bm = [...st.bm, { id, x: rxSnip(text) }].slice(-RX_KEEP);
  st.bot = now;
  return st;
}
// a message_reaction on one of our messages → kept (newest wins per message); x = a snippet of that message. `known` = a message
// found in the full conversation log (memory_bot.js) when it is older than the last RX_KEEP answers. Anything else is ignored.
function rxNoteReaction(st, mr, now = Date.now(), known = null) {
  const id = Number(mr?.message_id) || 0;
  const b = st.bm.find((x) => x.id === id) || (known && known.r === "a" ? { id, x: rxSnip(known.t) } : null);
  if (!b) return false;
  const e = (Array.isArray(mr.new_reaction) ? mr.new_reaction : [])
    .filter((r) => r && r.type === "emoji")
    .map((r) => rxAllowed(r.emoji))
    .filter(Boolean)
    .slice(0, 3);
  st.fb = st.fb.filter((f) => f.m !== id);
  if (e.length) st.fb = [...st.fb, { m: id, e, x: b.x, t: now, used: false }].slice(-RX_KEEP);
  return true;
}
const rxIsNeg = (list) => (list || []).some((x) => RX_NEG.has(x));
const rxIsPos = (list) => !rxIsNeg(list) && (list || []).some((x) => RX_POS.has(x));
// What a reaction on our answer `mid` leads to: "ask" (👎-like: one question replying to that answer), "clarify" (🤔-like:
// one offer of a clearer version) — each once per message; "warm" (rare: a strong ❤-like on our latest answer, sent < 10 min
// ago, at most once a day, every third message id); otherwise "" (stored only). Never an echo of the emoji.
function rxFeedbackPlan(st, mid, emojis, now = Date.now()) {
  const e = emojis || [];
  if (!e.length) return "";
  const neg = rxIsNeg(e);
  const conf = !neg && e.some((x) => RX_CONFUSED.has(x));
  const pos = !neg && !conf && rxIsPos(e);
  st.pf = { p: (st.pf?.p || 0) + (pos ? 1 : 0), n: (st.pf?.n || 0) + (neg || conf ? 1 : 0) };
  if (neg || conf) {
    if (st.ack.m.includes(mid)) return "";
    st.ack.m = [...st.ack.m, mid].slice(-20);
    return neg ? "ask" : "clarify";
  }
  const latest = st.bm.at(-1)?.id === mid && now - (st.bot || 0) < 10 * 60_000;
  if (pos && latest && e.some((x) => RX_LOVE.has(x)) && now - (st.ack.w || 0) > RX_WARM_MS && mid % 3 === 0) {
    st.ack.w = now;
    return "warm";
  }
  return "";
}
const RX_NEG_ASK = "😕 به نظر می‌رسه این جوابم به دلت ننشست. بگو کجاش مشکل داشت (یا بنویس «ساده‌تر»، «کوتاه‌تر» یا «کامل‌تر») تا درستش کنم.";
const RX_CLARIFY = "🙂 اگه جایی از این جواب گنگ بود، بگو کدوم قسمت؛ یا بنویس «ساده‌تر» تا با یک مثال دوباره توضیح بدم.";

// the system prompt addition (compact) — the tags the model may add at the very end of its answer
const RX_SYS =
  "در صورت تناسب واقعی، در انتهای جواب (بعد از متن) می‌توانی این برچسب‌ها را بگذاری: " +
  "⟦r=EMOJI⟧ یعنی واکنش روی پیام دانش‌آموز، فقط وقتی یک آدم واقعی واکنش می‌داد: خبر خوب 🎉🔥، تشکر ❤🙏، ناراحتی 🤗، شوخی 😁؛ برای سؤال و بیشتر پیام‌ها نگذار. " +
  "⟦re=N⟧ یعنی جوابت به پیام شماره‌ی N از فهرست پیام‌های اخیر است؛ فقط وقتی ابهام را رفع می‌کند.";

async function rxLoad(env, uid) {
  return rxState(await ustore(env, uid).get("rx").catch(() => null));
}
async function rxSave(env, uid, st) {
  await ustore(env, uid).put("rx", st).catch(() => {});
}

// webhook: message_reaction / message_reaction_count (allowed_updates). Never throws. The student's reaction on one of our
// messages is feedback (rxFeedbackPlan); it is never mirrored back as a reaction.
async function rxOnUpdate(update, env) {
  try {
    const mr = update.message_reaction;
    if (!mr || !mr.user || mr.user.is_bot || mr.chat?.type !== "private") return null; // counts, anonymous, groups: ignored
    const uid = String(mr.user.id);
    const mid = Number(mr.message_id);
    const st = await rxLoad(env, uid);
    const inBm = st.bm.some((x) => x.id === mid);
    const known = !inBm && typeof mbFindById === "function" ? await mbFindById(env, uid, mid).catch(() => null) : null;
    if (!rxNoteReaction(st, mr, Date.now(), known)) return null;
    const fb = st.fb.find((f) => f.m === mid);
    const plan = fb ? rxFeedbackPlan(st, mid, fb.e) : "";
    await rxSave(env, uid, st);
    const chatId = mr.chat.id;
    const reply = { reply_parameters: { message_id: mid, allow_sending_without_reply: true } };
    if (plan === "ask" || plan === "clarify") {
      await tgRaw(env, "sendMessage", { chat_id: chatId, text: plan === "ask" ? RX_NEG_ASK : RX_CLARIFY, ...reply }, 6000).catch(() => null);
      if (plan === "ask" && typeof mbMemAdd === "function" && typeof platformUser === "function") {
        const pu = await platformUser(env, uid).catch(() => ({ ok: false }));
        await mbMemAdd(env, uid, pu.ok ? pu.user_id : null, [{ kind: "note", text: `بازخورد: جواب دربارهٔ «${rxSnip(fb.x, 50)}» را نپسندیدی.`, source: "chat" }]).catch(() => 0);
      }
    } else if (plan === "warm") {
      await tgRaw(env, "sendMessage", { chat_id: chatId, text: RX_WARM[mid % RX_WARM.length] }, 6000).catch(() => null);
    }
  } catch {}
  return null;
}
// BOT_REPLY_QUOTE: unset / "always" = every AI answer is a reply to the student's message (Telegram quote), "smart" = only when
// it removes ambiguity (several messages in a row, the student replied to something, or the model chose ⟦re=N⟧)
function rxQuoteAlways(env) {
  return String(env?.BOT_REPLY_QUOTE || "always").toLowerCase() !== "smart";
}
// the AI's own reaction (replaces the 👀 acknowledgement); silent on any failure
function rxSetReaction(env, chatId, messageId, emoji) {
  const e = rxAllowed(emoji);
  if (!e || !chatId || !messageId) return Promise.resolve(null);
  return tgRaw(env, "setMessageReaction", { chat_id: chatId, message_id: messageId, reaction: [{ type: "emoji", emoji: e }] }, 4000).catch(() => null);
}
// remove our transient 👀 when the answer gets no reaction of its own
function rxClearReaction(env, chatId, messageId) {
  if (!chatId || !messageId) return Promise.resolve(null);
  return tgRaw(env, "setMessageReaction", { chat_id: chatId, message_id: messageId, reaction: [] }, 4000).catch(() => null);
}
// after the answer is out: a small natural pause, then our reaction (or clear the 👀) — never delays the answer itself
function rxReactLater(env, ctx, chatId, messageId, emoji) {
  const v = parseInt(env?.RX_DELAY_MS ?? "800", 10);
  const ms = Number.isFinite(v) ? Math.min(3000, Math.max(0, v)) : 800;
  const job = (async () => {
    if (ms) await new Promise((r) => setTimeout(r, ms));
    return emoji ? rxSetReaction(env, chatId, messageId, emoji) : rxClearReaction(env, chatId, messageId);
  })().catch(() => null);
  if (ctx?.waitUntil) {
    ctx.waitUntil(job);
    return Promise.resolve(null);
  }
  return job;
}
