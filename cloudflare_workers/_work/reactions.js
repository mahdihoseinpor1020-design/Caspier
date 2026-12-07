// ---------------------------------------------------------------------------
// Reactions & replies (Telegram Bot API) — decided by the AI, not by rules. The server only keeps safety rails.
//  1) The AI's own reaction on a student's message: the MAIN answer call (no extra model call) may end with a tail tag
//     ⟦rx={"react":"EMOJI"|null,"why":"..."}⟧ — the model picks freely from Telegram's full reaction list, knowing the
//     message, the history, the memory summary / mood and the last emojis it used (so it varies). Often none.
//  2) The student's reaction on one of OUR messages: one compact model call (rxOnUpdate → rxModel) sees that message, the
//     student's previous message, recent turns and the reaction, and returns {action: none|react|reply|both, emoji, text,
//     note}. Its words are its own (no templates); a reply is short Persian and replies to that bot message.
//  3) Rails only (rxGuard): emoji must be in Telegram's list, never the same emoji the student just used on their own
//     message, never on commands, one bot reaction per message, ≤1 unsolicited reply per 10 min per user, and on any model
//     error / timeout: nothing. Reactions are sent after the answer (ctx.waitUntil + RX_DELAY_MS); the 👀 is cleared.
//     EXCEPT an explicit request («ری‌اکشن بزن», «یه قلب بزن», «لایک کن»; rxAskIntent / the model's "ask":true / the registry
//     action reactions.react): it is always honoured — the named emoji (or the closest Telegram one + a short line) or a fitting
//     one, on the student's message or the message they replied to; only Telegram's list still applies.
//  4) ⟦re=N⟧: the model may answer as a reply to the student's recent message #N. Tags are stripped before anything is
//     shown, cached or stored. Maintenance mode drops reaction updates (mtGateUpdate).
// ---------------------------------------------------------------------------

// Telegram's standard reaction emoji (ReactionTypeEmoji). Compared without variation selectors (U+FE0F).
const RX_TELEGRAM = [
  "👍", "👎", "❤", "🔥", "🥰", "👏", "😁", "🤔", "🤯", "😱", "🤬", "😢", "🎉", "🤩", "🤮", "💩", "🙏", "👌", "🕊", "🤡", "🥱",
  "🥴", "😍", "🐳", "❤‍🔥", "🌚", "🌭", "💯", "🤣", "⚡", "🍌", "🏆", "💔", "🤨", "😐", "🍓", "🍾", "💋", "🖕", "😈", "😴",
  "😭", "🤓", "👻", "👨‍💻", "👀", "🎃", "🙈", "😇", "😨", "🤝", "✍", "🤗", "🫡", "🎅", "🎄", "☃", "💅", "🤪", "🗿", "🆒",
  "💘", "🙉", "🦄", "😘", "💊", "🙊", "😎", "👾", "🤷‍♂", "🤷", "🤷‍♀", "😡",
];
const RX_KEEP = 6; // recent student messages / AI answers / reactions kept per user
const RX_FRESH_MS = 24 * 3600_000; // a reaction older than this is no longer "about the last answer"
const RX_BURST_S = 120; // two student messages this close, the second written before our reply arrived = "several in a row"
const RX_REPLY_COOL_MS = 10 * 60_000; // rail: at most one unsolicited reply per user in this window
const RX_MODEL_MS = 6000; // rail: the feedback call's timeout (then: nothing)

const rxNorm = (e) => String(e || "").replace(/\uFE0F/g, "").trim();
const RX_TG_SET = new Set(RX_TELEGRAM.map(rxNorm));
function rxAllowed(e) {
  const n = rxNorm(e);
  return RX_TG_SET.has(n) ? n : "";
}
const rxIsCommand = (t) => /^\s*\//.test(String(t || ""));

// Rail for any reaction WE put on a student's message. → the emoji to send or "".
// text = that student message, used = the emoji(s) the student just used (their reaction), mid = its message id.
function rxGuard(st, proposed, text, mid, used = []) {
  const e = rxAllowed(proposed);
  if (!e || e === "👀") return ""; // not a Telegram reaction / our own "seen" marker
  if (rxIsCommand(text)) return "";
  if (rxNorm(text).includes(e) || (used || []).map(rxNorm).includes(e)) return ""; // never echo the student's own emoji
  if (mid && (st.rd || []).includes(Number(mid))) return ""; // one bot reaction per message
  return e;
}
// a reaction of ours went out: remember it (cap + the "recently used" list the model sees to stay varied)
function rxNoteOwn(st, mid, e) {
  st.rd = [...(st.rd || []), Number(mid) || 0].slice(-30);
  st.ue = [...(st.ue || []), e].slice(-5);
  return st;
}

// The model's tail tags → { text (tags removed), reaction, why, replyTo (the short number N or 0), ask (the student asked for it),
//   on ("replied" = put it on the message the student replied to) }
const RX_TAG_RE = /[⟦\[]{1,2}\s*(rx|r|re)\s*[=:]\s*(\{[^⟧\n]{0,300}?\}|[^\]⟧\n]{0,24})\s*[\]⟧]{1,2}/gi;
function rxParse(raw) {
  let reaction = "";
  let why = "";
  let replyTo = 0;
  let seen = false;
  let ask = false;
  let on = "";
  const text = String(raw || "")
    .replace(RX_TAG_RE, (_, k, v) => {
      const key = k.toLowerCase();
      const val = String(v || "").trim();
      if ((key === "rx" || key === "r") && !seen) {
        seen = true;
        if (val.startsWith("{")) {
          let j = null;
          try {
            j = JSON.parse(val);
          } catch {
            const m = val.match(/"react"\s*:\s*"([^"]{1,12})"/);
            j = m ? { react: m[1] } : null;
          }
          reaction = j && typeof j.react === "string" ? rxNorm(j.react) : "";
          why = j && typeof j.why === "string" ? j.why.slice(0, 120) : "";
          ask = !!(j && j.ask === true);
          on = j && j.on === "replied" ? "replied" : j && j.on === "current" ? "current" : "";
        } else if (!/^null$/i.test(val)) reaction = rxNorm(val);
      }
      if (key === "re" && !replyTo) replyTo = parseInt(val.replace(/[#\s]/g, "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)), 10) || 0;
      return "";
    })
    .replace(/[⟦⟧]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return { text, reaction, why, replyTo, ask, on };
}

// ---- per-user state: { ri: [{n, id, d, x}] student messages, bm: [{id, x}] AI answers, fb: [{m, e, x, t, used}] reactions,
//      rd: [message ids we reacted on], ue: [our last emojis], ack: [bot message ids already acted on], ur: ms of our last
//      unsolicited reply, bot: ms of our last AI answer, seq: next short number }
function rxEmpty() {
  return { ri: [], bm: [], fb: [], rd: [], ue: [], ack: [], ur: 0, bot: 0, seq: 1 };
}
function rxState(v) {
  const s = v && typeof v === "object" ? v : {};
  const arr = (x, n) => (Array.isArray(x) ? x.slice(-n) : []);
  return {
    ri: arr(s.ri, RX_KEEP),
    bm: arr(s.bm, RX_KEEP),
    fb: arr(s.fb, RX_KEEP),
    rd: arr(s.rd, 30),
    ue: arr(s.ue, 5),
    ack: arr(Array.isArray(s.ack) ? s.ack : s.ack?.m, 20),
    ur: Number(s.ur) || 0,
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
// the prompt lines: recent student messages (numbered, when more than one), our last emojis, unused reaction feedback.
// The feedback line states the fact only; the model reads its meaning itself.
function rxPrompt(st, now = Date.now()) {
  const lines = [];
  const recent = st.ri.filter((r) => now - r.d * 1000 < 30 * 60_000);
  if (recent.length > 1) lines.push("پیام‌های اخیر دانش‌آموز (شماره برای ⟦re=N⟧): " + recent.map((r) => `#${r.n} «${r.x}»`).join(" · "));
  if (st.ue?.length) lines.push("واکنش‌های اخیر خودت (تکرارشان نکن): " + st.ue.join(" "));
  const fb = st.fb.filter((f) => !f.used && now - f.t < RX_FRESH_MS).at(-1);
  if (fb) lines.push(`دانش‌آموز روی جواب قبلی‌ات («${fb.x}») واکنش ${(fb.e || []).join("")} گذاشت؛ معنایش را از متن بفهم و این جواب را با آن هماهنگ کن.`);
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

// the main system prompt addition (compact): how the model signals its own reaction / reply target
const RX_SYS =
  "تو مثل یک دوست و معلم گرم و بامزهٔ واقعی هستی. اگر یک آدم واقعی واقعاً روی پیام دانش‌آموز واکنش می‌گذاشت، در انتهای جواب بنویس " +
  '⟦rx={"react":"EMOJI","why":"دلیل کوتاه"}⟧ و EMOJI را آزادانه و خلاقانه از این فهرست تلگرام انتخاب کن: ' + RX_TELEGRAM.join("") +
  '. با توجه به پیام، گفتگو، حافظه و حال‌وهوای دانش‌آموز تصمیم بگیر؛ متنوع باش و تکراری نه؛ وقتی خودت تصمیم می‌گیری، اغلب واکنشی لازم نیست ({"react":null}). ' +
  'اما اگر صریحاً واکنش خواست («ری‌اکشن بزن»، «یه قلب بزن»، «لایک کن») حتماً بگذار با "ask":true: همان ایموجی که گفت ' +
  '(نبود: نزدیک‌ترینش و کوتاه بگو) یا یکی مناسب؛ اگر منظورش پیامی است که ریپلای کرده "on":"replied". ' +
  "اگر جوابت به یکی از پیام‌های شماره‌دار اخیر است و ابهام را رفع می‌کند، ⟦re=N⟧ هم بگذار.";

// the compact call for a student's reaction on OUR message
const RX_FB_SYS =
  "تو «کاسپیر» هستی، دوست و معلم گرم، باهوش و شوخ‌طبع دانش‌آموز در تلگرام. دانش‌آموز روی یکی از پیام‌های تو واکنش گذاشت. " +
  "مثل یک آدم واقعی تصمیم بگیر چه کنی؛ اغلب هیچ کاری لازم نیست. می‌توانی روی پیام قبلی دانش‌آموز واکنش بگذاری (react)، " +
  "یک جواب خیلی کوتاه، طبیعی و فارسی بنویسی (reply)، یا هر دو (both). خلاق و متنوع باش، کلیشه و تکرار نه؛ همان ایموجی دانش‌آموز را پس نده. " +
  "ایموجی فقط از این فهرست: " + RX_TELEGRAM.join("") + ". " +
  'note: فقط اگر این واکنش چیز ماندگاری دربارهٔ سلیقهٔ دانش‌آموز می‌گوید، یک جملهٔ کوتاه برای حافظه؛ وگرنه null. ' +
  'فقط JSON: {"action":"none|react|reply|both","emoji":null,"text":null,"note":null}';

// one compact model call → the parsed decision, or null on any error / timeout / junk (fail-safe: do nothing)
async function rxModel(env, system, user) {
  try {
    const key = proGeminiKey(env);
    if (key.length < 10) return null;
    const sig = fetchTimeoutSignal(RX_MODEL_MS);
    const r = await geminiFetch(env, proGeminiUrl(env, proGeminiModel(env)), {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: { maxOutputTokens: 160, temperature: 0.9, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } },
      }),
      ...(sig ? { signal: sig } : {}),
    });
    if (!r || !r.ok) return null;
    const j = await r.json().catch(() => null);
    const t = (j?.candidates?.[0]?.content?.parts || []).map((p) => (p && typeof p.text === "string" ? p.text : "")).join("").trim();
    const m = t.match(/\{[\s\S]*\}/);
    const o = m ? JSON.parse(m[0]) : null;
    return o && typeof o === "object" ? o : null;
  } catch {
    return null;
  }
}
// the model's feedback decision → what the rails let through: { react: emoji|"", reply: text|"", note: text|"" }
function rxFeedbackRails(st, d, { mid, prev, used, now = Date.now() }) {
  const out = { react: "", reply: "", note: "" };
  if (!d || typeof d !== "object") return out;
  const a = String(d.action || "none").toLowerCase();
  if (st.ack.includes(mid)) return out; // we already acted on this message
  if ((a === "react" || a === "both") && prev?.id) out.react = rxGuard(st, d.emoji, prev.t, prev.id, used);
  if (a === "reply" || a === "both") {
    let t = typeof d.text === "string" ? d.text.replace(/\s+/g, " ").trim().slice(0, 220) : "";
    if (t && typeof brandSafe === "function") t = brandSafe(t);
    if (t && typeof aiGuardOutput === "function") t = aiGuardOutput(t, RX_FB_SYS);
    if (t && now - (st.ur || 0) >= RX_REPLY_COOL_MS) out.reply = t;
  }
  if (typeof d.note === "string" && d.note.trim()) out.note = d.note.trim().slice(0, 140);
  return out;
}

async function rxLoad(env, uid) {
  return rxState(await ustore(env, uid).get("rx").catch(() => null));
}
async function rxSave(env, uid, st) {
  await ustore(env, uid).put("rx", st).catch(() => {});
}

// webhook: message_reaction / message_reaction_count (allowed_updates). Never throws. The student's reaction on one of our
// messages is stored (context for the next answer) and handed to the model, which decides whether to do anything.
async function rxOnUpdate(update, env, ctx = null) {
  const job = (async () => {
    const mr = update.message_reaction;
    if (!mr || !mr.user || mr.user.is_bot || mr.chat?.type !== "private") return null; // counts, anonymous, groups: ignored
    const uid = String(mr.user.id);
    const mid = Number(mr.message_id);
    const st = await rxLoad(env, uid);
    const inBm = st.bm.some((x) => x.id === mid);
    const known = !inBm && typeof mbFindById === "function" ? await mbFindById(env, uid, mid).catch(() => null) : null;
    if (!rxNoteReaction(st, mr, Date.now(), known)) return null;
    const fb = st.fb.find((f) => f.m === mid);
    await rxSave(env, uid, st);
    if (!fb || st.ack.includes(mid)) return null; // removed reaction, or we already acted on this message
    // context: recent turns, the bot message and the student's message right before it
    const hist = typeof mbRecent === "function" ? await mbRecent(env, uid, 8).catch(() => []) : [];
    const at = hist.findIndex((h) => h && h.id === mid);
    const botMsg = at >= 0 ? hist[at].t : fb.x;
    const prev = (at >= 0 ? hist.slice(0, at) : hist).filter((h) => h && h.r === "u").at(-1) || null;
    const lines = (at >= 0 ? hist.slice(0, at + 1) : hist).slice(-6).map((h) => `${h.r === "a" ? "تو" : "دانش‌آموز"}: ${rxSnip(h.t, 150)}`);
    const user =
      `پیام تو: «${rxSnip(botMsg, 300)}»\n` +
      (prev ? `پیام قبلی دانش‌آموز: «${rxSnip(prev.t, 200)}»\n` : "") +
      (lines.length ? `گفتگوی اخیر:\n${lines.join("\n")}\n` : "") +
      `واکنش دانش‌آموز روی پیام تو: ${fb.e.join("")}` +
      (st.ue.length ? `\nواکنش‌های اخیر خودت: ${st.ue.join(" ")}` : "");
    const d = await rxModel(env, RX_FB_SYS, user);
    const st2 = await rxLoad(env, uid); // re-read: an answer may have landed meanwhile
    const plan = rxFeedbackRails(st2, d, { mid, prev, used: fb.e });
    if (plan.react || plan.reply) st2.ack = [...st2.ack, mid].slice(-20);
    if (plan.react) rxNoteOwn(st2, prev.id, plan.react);
    if (plan.reply) st2.ur = Date.now();
    await rxSave(env, uid, st2);
    const chatId = mr.chat.id;
    if (plan.react) await rxSetReaction(env, chatId, prev.id, plan.react);
    if (plan.reply)
      await tgRaw(env, "sendMessage", { chat_id: chatId, text: plan.reply, reply_parameters: { message_id: mid, allow_sending_without_reply: true } }, 6000).catch(() => null);
    if (plan.note && typeof mbMemAdd === "function" && typeof platformUser === "function") {
      const pu = await platformUser(env, uid).catch(() => ({ ok: false }));
      await mbMemAdd(env, uid, pu.ok ? pu.user_id : null, [{ kind: "note", text: `بازخورد: ${plan.note}`, source: "chat" }]).catch(() => 0);
    }
    return null;
  })().catch(() => null);
  if (ctx?.waitUntil) {
    ctx.waitUntil(job);
    return null;
  }
  await job;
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

// ---------------------------------------------------------------------------
// Explicit requests («ری‌اکشن بزن», «یه قلب بزن», «لایک کن», «یه 🔥 بذار روش»): the student ASKED, so a reaction is owed.
// This is the one place a cheap pattern is used; it only recognises the request — normal reactions stay the model's choice.
// An asked reaction skips the "often none" / no-echo / one-per-message rails, but stays inside Telegram's list: a named emoji
// that is not a Telegram reaction becomes the closest one, and the student is told in one short line.
// Target: the student's own message, or the message they replied to when they replied to one.
// ---------------------------------------------------------------------------
// names the student may use instead of the emoji (checked in order: «دل شکسته» before «قلب», «دیسلایک» before «لایک»)
const RX_NAMES = [
  [/(دل\s*شکسته|قلب\s*شکسته|broken\s*heart)/i, "💔"],
  [/(قلب\s*آتی?ش|قلب\s*آتش|قلب\s*سوزان)/, "❤‍🔥"],
  [/(قلب|لاو|love|heart)/i, "❤"],
  [/(دیس\s*لایک|دیسلایک|dislike)/i, "👎"],
  [/(لایک|like)/i, "👍"],
  [/(آتی?ش|آتش|فایر|fire)/i, "🔥"],
  [/(خنده|خندون|خندان|قهقهه)/, "🤣"],
  [/(گریه)/, "😭"],
  [/(تشویق|دست\s*زدن|کف\s*زدن|دست|کف)/, "👏"],
  [/(صد|۱۰۰|100)/, "💯"],
  [/(جام|کاپ|قهرمان)/, "🏆"],
  [/(جشن|تبریک)/, "🎉"],
  [/(دعا|ممنون|مرسی|تشکر)/, "🙏"],
  [/(اوکی|ok)/i, "👌"],
  [/(بوس|ماچ)/, "😘"],
  [/(فکر)/, "🤔"],
  [/(تعجب|شوکه)/, "😱"],
  [/(بغل)/, "🤗"],
  [/(خواب)/, "😴"],
  [/(عینکی|خفن|باحال|cool)/i, "😎"],
  [/(ستاره|star)/i, "⭐"],
  [/(گل|رز)/, "🌹"],
];
// a common emoji that is not a Telegram reaction → the closest one that is
const RX_CLOSE = {
  "😂": "🤣", "😆": "😁", "😄": "😁", "😃": "😁", "😀": "😁", "😋": "😁", "🙂": "🥰", "😊": "🥰", "☺": "🥰", "♥": "❤", "💖": "❤",
  "💗": "❤", "💓": "❤", "💕": "❤", "💞": "❤", "💙": "❤", "💚": "❤", "💛": "❤", "💜": "❤", "🧡": "❤", "🖤": "❤", "🤍": "❤",
  "🤎": "❤", "🩷": "❤", "🩵": "❤", "❣": "❤", "🫶": "❤", "💝": "💘", "😻": "😍", "⭐": "🤩", "🌟": "🤩", "✨": "🤩", "💪": "🔥",
  "✅": "👌", "✔": "👌", "🆗": "👌", "✌": "👌", "🥳": "🎉", "🎊": "🎉", "🌹": "❤", "🌸": "🥰", "💐": "🥰", "🌷": "🥰",
  "😮": "😱", "😲": "😱", "😯": "😱", "😔": "😢", "☹": "😢", "🙁": "😢", "😞": "😢", "😥": "😢", "😓": "😢", "😜": "🤪",
  "😝": "🤪", "🤭": "🙊", "🤫": "🙊", "😏": "😎", "🥇": "🏆", "🏅": "🏆", "👊": "🤝", "🙌": "👏", "👋": "🫡", "😠": "😡",
  "🤦": "🤷", "🙄": "🥱", "😪": "😴", "😶": "😐", "😑": "😐", "😙": "😘", "😚": "😘", "😗": "😘", "🥲": "😢", "🤑": "🤩",
};
const RX_FALLBACK = ["❤", "👍", "🔥", "🥰", "👏", "🤩"];
const RX_EMOJI_RE = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}\uFE0F?|[\u{1F3FB}-\u{1F3FF}])*/u;
// a named / proposed emoji → { e: a Telegram reaction or "", sub: true when it had to change }
function rxClosest(raw) {
  const n = rxNorm(raw);
  if (!n) return { e: "", sub: false };
  const ok = rxAllowed(n);
  if (ok) return { e: ok, sub: false };
  const bare = n.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "").replace(/\u200D[♀♂]$/u, "");
  if (rxAllowed(bare)) return { e: rxAllowed(bare), sub: false }; // a skin tone / gender variant of a reaction
  const c = RX_CLOSE[bare] || RX_CLOSE[bare.replace(/\u200D.*$/u, "")] || "";
  return c ? { e: c, sub: true } : { e: "", sub: true };
}
// the asked emoji → what is actually put: the named one (or its closest), else the model's pick, else a varied friendly one
function rxPickAsked(named, proposed, recent = []) {
  if (named) {
    const c = rxClosest(named);
    if (c.e) return { e: c.e, sub: c.sub, from: rxNorm(named) };
  }
  const p = rxClosest(proposed);
  if (p.e) return { e: p.e, sub: !!named, from: named ? rxNorm(named) : "" };
  const used = (recent || []).map(rxNorm);
  return { e: RX_FALLBACK.find((x) => !used.includes(x)) || RX_FALLBACK[0], sub: !!named, from: named ? rxNorm(named) : "" };
}
const RX_FA = (t) => String(t || "").replace(/\u200c/g, " ").replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/\s+/g, " ").trim();
const RX_V = "(?:بزن|بزنی|بزنید|بزنین|بذار|بذاری|بذارید|بگذار|بگذاری|بگذارید|بده|بدی|بکن|بکنی|کن|کنی|کنید)(?![\\u0621-\\u064A\\u067E\\u0686\\u0698\\u06A9\\u06AF\\u06CC])";
const RX_ASK_WORD = new RegExp("(?:ری ?اکشن|ریاکشن|ری ?اکت|ریکت|reaction|react|واکنش)(?:\\s*(?:\\S+\\s*){0,4}?)" + RX_V, "i");
const RX_ASK_LIKE = new RegExp("(?:دیس ?لایک|لایک)(?:ش|شو|ش رو)?\\s*(?:\\S+\\s*){0,2}?" + RX_V, "i");
const RX_ASK_PUT = new RegExp("(?:^|\\s)(?:یه|یک|یدونه|یه دونه)?\\s*(\\S{1,14})\\s*(?:(?:روش|روی ?ش|رو پیامم|روی پیامم|رو پیام من|روی پیام من|روی (?:این|اون|آن) پیام|رو (?:این|اون) پیام|روی اون|رو اون|روی این|رو این|براش|برام|واسش|واسم)\\s*)?(?:بزن|بزنی|بزنید|بذار|بذاری|بگذار|بگذاری)(?![\\u0621-\\u064A\\u067E\\u0686\\u0698\\u06A9\\u06AF\\u06CC])");
const RX_ASK_NEG = /(نزن|نذار|نگذار|نکن|برش ?دار|بردار|پاکش کن|پاک کن|حذف)/;
const RX_FILL = new Set(["لطفا", "لطفاً", "لطفن", "میشه", "می شه", "میشد", "بی زحمت", "یه", "یک", "یدونه", "دونه", "روش", "رو", "روی", "این", "اون", "آن",
  "پیام", "پیامم", "پیاممو", "پیامم رو", "من", "به", "هم", "و", "برام", "براش", "واسش", "واسم", "عزیزم", "عزیز", "کاسپیر", "داداش", "رفیق",
  "خواهشا", "خواهشاً", "مرسی", "ممنون", "دیگه", "بیا", "اینجا", "ببینم", "ش", "شو", "باشه", "خب", "پس", "یکی"]);
// → null, or { named: the emoji / name's emoji or "", target: "replied"|"current", pure: nothing else was asked }
function rxAskIntent(raw, hasReply = false) {
  const t = RX_FA(raw);
  if (!t || t.length > 200 || /^\//.test(t) || RX_ASK_NEG.test(t)) return null;
  let m = t.match(RX_ASK_WORD) || t.match(RX_ASK_LIKE);
  let named = "";
  if (!m) {
    const p = t.match(RX_ASK_PUT);
    if (!p) return null;
    const w = p[1];
    const em = w.match(RX_EMOJI_RE);
    if (em) named = em[0];
    else {
      const hit = RX_NAMES.find(([re]) => new RegExp("^(?:" + re.source + ")$", re.flags).test(w));
      if (!hit) return null; // «یه سوال بزن», «یه تست بذار»: not a reaction
      named = hit[1];
    }
    m = p;
  } else {
    const em = t.match(RX_EMOJI_RE);
    if (em) named = em[0];
    else if (/دیس ?لایک/.test(m[0])) named = "👎";
    else if (/لایک/.test(m[0])) named = "👍";
    else {
      const near = t.replace(m[0], " ");
      const hit = RX_NAMES.slice(0, 3).find(([re]) => re.test(near)) || (/(قلب)/.test(m[0]) ? RX_NAMES[2] : null);
      if (hit) named = hit[1];
    }
  }
  const rest = t
    .replace(m[0], " ")
    .replace(new RegExp(RX_EMOJI_RE.source, "gu"), " ")
    .replace(/[؟?!.،,:؛]+/g, " ")
    .split(/\s+/)
    .filter((x) => x && !RX_FILL.has(x) && !RX_NAMES.some(([re]) => re.test(x) && x.length <= 8));
  return { named, target: hasReply ? "replied" : "current", pure: rest.length === 0 };
}
// the prompt line for an explicit request (the model writes a short natural line or nothing, and MUST put the tag)
function rxAskPrompt(ask) {
  return (
    "⚠️ دانش‌آموز صریحاً خواسته روی " + (ask.target === "replied" ? "پیامی که به آن ریپلای کرده" : "پیامش") + " واکنش (ری‌اکشن) بگذاری؛ این بار حتماً " +
    '⟦rx={"react":"EMOJI","ask":true}⟧ بگذار' +
    (ask.named ? ` و EMOJI همان ${ask.named} باشد (اگر در فهرست تلگرام نیست، نزدیک‌ترینش و کوتاه بگو).` : " و خودت یک ایموجی مناسب از فهرست انتخاب کن.") +
    " متن جوابت یک جملهٔ خیلی کوتاه و طبیعی باشد یا اگر چیز دیگری نپرسیده، خالی."
  );
}
// the short line when the asked emoji is not a Telegram reaction
function rxSubLine(from, e) {
  return `«${from}» جزو واکنش‌های تلگرام نیست؛ به‌جاش ${e} گذاشتم.`;
}
// put an asked-for reaction (registry action reactions.react, the local intent, tutor mode). message = the student's update message.
// p = { target: "current"|"replied", emoji }. Returns { e, target, sub } (or null when there is nothing to react on).
async function rxDoRequest(env, chatId, uid, message, p = {}, opts = {}) {
  const cur = Number(message?.message_id) || 0;
  const rep = Number(message?.reply_to_message?.message_id) || 0;
  const target = p.target === "current" || !rep ? cur : rep;
  if (!target || !chatId) return null;
  const st = await rxLoad(env, uid);
  const pick = rxPickAsked(p.emoji || "", opts.proposed || "", st.ue);
  rxNoteOwn(st, target, pick.e);
  await rxSave(env, uid, st);
  await rxSetReaction(env, chatId, target, pick.e);
  if (target !== cur && cur && opts.clearCurrent) await rxClearReaction(env, chatId, cur); // our 👀 on the request itself goes
  if (pick.sub && pick.from && !opts.quiet)
    await tgRaw(env, "sendMessage", { chat_id: chatId, text: rxSubLine(pick.from, pick.e), reply_parameters: { message_id: cur || target, allow_sending_without_reply: true } }, 6000).catch(() => null);
  return { e: pick.e, target, sub: pick.sub, from: pick.from };
}
