// ---------------------------------------------------------------------------
// Reactions & replies (Telegram Bot API) — the AI chat's sense of how its answers land, and its own small gestures.
//  1) Users' reactions: `message_reaction` updates (private chats; groups need the bot to be an admin) on the AI's recent answers
//     are kept per user (actor storage, one small key, no SQL) and handed to the model once, as a short context line:
//     👎/💔/… → ask what was wrong and do better; ❤️/🔥/… → keep that style. `message_reaction_count` (anonymous counts in
//     groups/channels) is accepted and ignored.
//  2) The AI may react to the student's message, only when it truly fits: the model adds an optional tail tag ⟦r=EMOJI⟧,
//     the server checks it against Telegram's reaction list AND a small kind subset, requires an emotionally notable message
//     (thanks, good news, a correct answer, frustration → ❤️ only) and throttles (≥ 3 plain turns between two reactions:
//     at most ~1 in 4, never two in a row). Failures are silent.
//  3) Replies: the model may add ⟦re=N⟧ (N = the short number of one of the student's recent messages, listed in the prompt)
//     when replying to that message removes ambiguity. Default: reply to the current message only when the student sent
//     several messages in a row; otherwise a plain send. Always allow_sending_without_reply.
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
const RX_SUPPORT = ["❤", "🤗", "🙏"]; // the only answers to frustration / sadness
const RX_NEG = new Set(["👎", "💔", "🤬", "😡", "🤮", "💩", "😢", "😭", "🤨", "😐", "🥱", "😴", "🤡", "🖕", "🤦"]);
const RX_POS = new Set(["❤", "🔥", "👍", "👏", "😍", "🥰", "💯", "🤩", "🏆", "🎉", "❤‍🔥", "🙏", "👌", "🤗", "😁", "⚡", "🫡", "🤝", "😘", "💘"]);
const RX_DEFAULT = { thanks: "🙏", good: "🎉", frustrated: "❤" }; // what a notable message gets when the model proposed nothing
const RX_GAP = 3; // plain turns needed between two AI reactions (≈ at most 1 in 4)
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
  good:
    /(?:قبول\s*شدم|رتبه(?:‌|\s)?(?:م|ام)\s|تراز(?:‌|\s)?(?:م|ام)\s|نمره(?:‌|\s)?(?:م|ام)\s|بیست\s*شدم|۲۰\s*گرفتم|درست\s*(?:زدم|بود|گفتم|شد)|جواب(?:‌|\s)?(?:م|ام)?\s*درست|بالاخره|فهمیدم|یاد\s*گرفتم|موفق\s*شدم|تموم\s*کردم|خبر\s*خوب|خوشحالم|ایول|هورا|🎉|🔥|💪|\bpassed\b|\bgot it\b)/i,
};
function rxNotable(text) {
  const t = String(text || "").slice(0, 600);
  if (RX_RE.frustrated.test(t)) return "frustrated";
  if (RX_RE.good.test(t)) return "good";
  if (RX_RE.thanks.test(t)) return "thanks";
  return "";
}

// The server's final word on the model's proposed reaction. state.since = plain AI turns since the last AI reaction.
// → { emoji: "" | "❤", state: next state }
function rxDecide(state, proposed, text) {
  const st = { since: Number.isFinite(state?.since) ? state.since : RX_GAP, last: !!state?.last };
  const kind = rxNotable(text);
  let e = rxValidAi(proposed);
  if (!e && !rxNorm(proposed) && kind) e = RX_DEFAULT[kind] || ""; // the model said nothing on a notable message: the kind default
  if (e && kind === "frustrated" && !RX_SUPPORT.map(rxNorm).includes(e)) e = "❤"; // frustration gets support, never 🔥/🎉
  const ok = !!e && !!kind && st.since >= RX_GAP && !st.last;
  if (ok) return { emoji: e, state: { since: 0, last: true } };
  return { emoji: "", state: { since: Math.min(99, st.since + 1), last: false } };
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
//      th: {since, last} throttle, bot: ms of our last AI answer, seq: next short number }
function rxEmpty() {
  return { ri: [], bm: [], fb: [], th: { since: RX_GAP, last: false }, bot: 0, seq: 1 };
}
function rxState(v) {
  const s = v && typeof v === "object" ? v : {};
  const e = rxEmpty();
  return {
    ack: s.ack && typeof s.ack === "object" ? s.ack : {},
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
    const neg = (fb.e || []).some((x) => RX_NEG.has(x));
    const pos = !neg && (fb.e || []).some((x) => RX_POS.has(x));
    const how = neg
      ? "یعنی راضی نبوده: کوتاه بپرس کجای جوابت مشکل داشت و این بار بهتر و دقیق‌تر جواب بده."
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
// Whether to answer the reaction visibly now: 👎-like → a short question replying to that answer (once per RX_ACK_NEG_MS);
// ❤-like → a small ❤ on the student's own question that answer was for (once per RX_ACK_POS_MS). Returns {neg, pos}.
const RX_ACK_NEG_MS = 20 * 60_000;
const RX_ACK_POS_MS = 10 * 60_000;
function rxAckPlan(st, emojis, now = Date.now()) {
  const ack = st.ack && typeof st.ack === "object" ? st.ack : {};
  const neg = rxIsNeg(emojis) && now - (ack.n || 0) > RX_ACK_NEG_MS;
  const pos = rxIsPos(emojis) && now - (ack.p || 0) > RX_ACK_POS_MS;
  st.ack = { n: neg ? now : ack.n || 0, p: pos ? now : ack.p || 0 };
  return { neg, pos };
}
const RX_NEG_ASK = "😕 دیدم این جوابم به دلت ننشست. بگو کجاش مشکل داشت (یا بنویس «ساده‌تر»، «کوتاه‌تر» یا «کامل‌تر») تا همین حالا درستش کنم.";

// the system prompt addition (compact) — the tags the model may add at the very end of its answer
const RX_SYS =
  "در صورت تناسب واقعی، در انتهای جواب (بعد از متن) می‌توانی این برچسب‌ها را بگذاری: " +
  "⟦r=EMOJI⟧ یعنی واکنش روی پیام دانش‌آموز، فقط برای خبر خوب، تشکر، جواب درست یا دلگرمی وقتی ناامید است (❤ 🔥 👏 🎉 💯 🙏 🤗 🏆)؛ بیشتر وقت‌ها نگذار. " +
  "⟦re=N⟧ یعنی جوابت به پیام شماره‌ی N از فهرست پیام‌های اخیر است؛ فقط وقتی ابهام را رفع می‌کند.";

async function rxLoad(env, uid) {
  return rxState(await ustore(env, uid).get("rx").catch(() => null));
}
async function rxSave(env, uid, st) {
  await ustore(env, uid).put("rx", st).catch(() => {});
}

// webhook: message_reaction / message_reaction_count (allowed_updates). Never throws.
//  The student's reaction on any of our messages is SEEN: kept as context for the next answer, a 👎 also becomes a visible
//  question (reply to that answer) and a feedback line in their long-term memory, a ❤ gets a small ❤ back on their question.
async function rxOnUpdate(update, env) {
  try {
    const mr = update.message_reaction;
    if (!mr || !mr.user || mr.user.is_bot || mr.chat?.type !== "private") return null; // counts, anonymous, groups: ignored
    const uid = String(mr.user.id);
    const st = await rxLoad(env, uid);
    const inBm = st.bm.some((x) => x.id === Number(mr.message_id));
    const known = !inBm && typeof mbFindById === "function" ? await mbFindById(env, uid, mr.message_id).catch(() => null) : null;
    if (!rxNoteReaction(st, mr, Date.now(), known)) return null;
    const fb = st.fb.find((f) => f.m === Number(mr.message_id));
    const plan = fb ? rxAckPlan(st, fb.e) : { neg: false, pos: false };
    await rxSave(env, uid, st);
    const chatId = mr.chat.id;
    if (plan.neg) {
      await tgRaw(env, "sendMessage", { chat_id: chatId, text: RX_NEG_ASK, reply_parameters: { message_id: Number(mr.message_id), allow_sending_without_reply: true } }, 6000).catch(() => null);
      if (typeof mbMemAdd === "function" && typeof platformUser === "function") {
        const pu = await platformUser(env, uid).catch(() => ({ ok: false }));
        await mbMemAdd(env, uid, pu.ok ? pu.user_id : null, [{ kind: "note", text: `بازخورد: جواب دربارهٔ «${rxSnip(fb.x, 50)}» را نپسندیدی.`, source: "chat" }]).catch(() => 0);
      }
    } else if (plan.pos && typeof mbRecent === "function") {
      // the student's question our liked answer was for: the message right before it in the log
      const recent = await mbRecent(env, uid, 40).catch(() => []);
      const k = recent.findIndex((m) => m.id === Number(mr.message_id));
      const q = k > 0 ? recent.slice(0, k).reverse().find((m) => m.r === "u" && m.id) : null;
      if (q) await rxSetReaction(env, chatId, q.id, "❤");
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
