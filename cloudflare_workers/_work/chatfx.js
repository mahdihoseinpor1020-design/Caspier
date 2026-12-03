// ---------------------------------------------------------------------------
// Chat animations (Telegram-native, standard emoji only):
//  • chatAction(): a capped, repeating sendChatAction (typing / record_voice / upload_photo) — every ~4.5 s, at most 6 sends,
//    cancelled the moment the reply goes out (stop()). Telegram shows an action for ~5 s, so a long Gemini call keeps "typing…" alive.
//  • react(): setMessageReaction on the student's own message as an acknowledgement (👀 question seen, 👌 action understood, 🙏 support).
//  • fxExtra(): message_effect_id for celebrations (premium purchase, exam finished, new medal) — private chats only; tgRaw retries
//    the same message WITHOUT the effect when Telegram rejects it, so a celebration never costs the message itself.
//  • progressBar() / revealFrames(): the in-chat practice / exam progress bar (n/N, timer) and the animated exam result reveal.
// Every helper is best-effort: an animation never blocks or breaks the real answer. Free plan: ≤ 6 chat actions + ≤ 4 reveal edits.
// ---------------------------------------------------------------------------
const CHAT_ACTIONS = new Set(["typing", "record_voice", "upload_photo"]);
const CHAT_ACTION_EVERY_MS = 4500;
const CHAT_ACTION_MAX = 6;
// Telegram's free message effects (each is a standard emoji): 🎉 🔥 👍 ❤️
const MESSAGE_EFFECTS = { party: "5046509860389126442", fire: "5104841245755180586", like: "5107584321108051014", heart: "5159385139981059251" };
// Standard reaction emoji (Telegram's allowed list): no custom emoji, no paid stars.
const REACTIONS = { seen: "👀", ok: "👌", thanks: "🙏", fire: "🔥", party: "🎉", hundred: "💯", writing: "✍" };

const fxInt = (v, d, lo, hi) => {
  const x = parseInt(v, 10);
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
};
function isPrivateChatId(chatId) {
  return /^\d{1,20}$/.test(String(chatId ?? "")); // users have positive ids; groups/channels are negative or @names
}

function chatAction(env, chatId, action = "typing") {
  const act = CHAT_ACTIONS.has(action) ? action : "typing";
  const every = fxInt(env?.CHAT_ACTION_EVERY_MS, CHAT_ACTION_EVERY_MS, 0, 60_000);
  const max = fxInt(env?.CHAT_ACTION_MAX, CHAT_ACTION_MAX, 0, CHAT_ACTION_MAX);
  let sent = 0;
  let stopped = false;
  let timer = null;
  const inflight = [];
  const fire = () => {
    timer = null;
    if (stopped || sent >= max) return;
    sent++;
    inflight.push(tgRaw(env, "sendChatAction", { chat_id: chatId, action: act }, 4000).catch(() => null));
    if (sent < max) timer = setTimeout(fire, every);
  };
  fire();
  return {
    get sent() {
      return sent;
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await Promise.all(inflight);
    },
  };
}

function react(env, chatId, messageId, kind) {
  const emoji = REACTIONS[kind] || "";
  if (!emoji || !messageId || !chatId) return Promise.resolve(null);
  return tgRaw(env, "setMessageReaction", { chat_id: chatId, message_id: messageId, reaction: [{ type: "emoji", emoji }] }, 4000).catch(() => null);
}

function fxExtra(chatId, kind) {
  const id = MESSAGE_EFFECTS[kind];
  return id && isPrivateChatId(chatId) ? { message_effect_id: id } : {};
}

// 10-cell bar: ▰▰▰▱▱▱▱▱▱▱
function progressBar(done, total, cells = 10) {
  const t = Math.max(1, total | 0);
  const d = Math.max(0, Math.min(t, done | 0));
  const on = Math.round((d / t) * cells);
  return "▰".repeat(on) + "▱".repeat(cells - on);
}
// The practice session goal shown as n/N (a fresh round starts after N).
const PRACTICE_ROUND = 10;

// Frames of the animated exam reveal: the score bar fills up in steps, then the full result replaces it.
function revealFrames(pct) {
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const steps = p <= 0 ? [0] : [Math.round(p / 3), Math.round((2 * p) / 3), p];
  return [
    "🏁 آزمون تحویل شد\n\n🔍 در حال تصحیح پاسخ‌ها…",
    ...steps.map((x) => `🏁 آزمون تحویل شد\n\n📊 ${progressBar(x, 100)} ${fa(x)}٪`),
  ];
}
function examCheer(pct) {
  const p = Number(pct) || 0;
  if (p >= 85) return { text: "🎉 فوق‌العاده بود! آزمون با درخشش تمام شد.", fx: "party" };
  if (p >= 60) return { text: "🔥 عالی! آزمون تمام شد و پیشرفتت ثبت شد.", fx: "fire" };
  return { text: "👍 آزمون تمام شد. نتیجه ثبت شد؛ با تمرین نقاط ضعف، دفعه‌ی بعد بهتر می‌شود.", fx: "like" };
}
async function playReveal(env, chatId, messageId, pct) {
  if (!messageId) return 0;
  const gap = fxInt(env?.CHATFX_FRAME_MS, 350, 0, 2000);
  let n = 0;
  for (const frame of revealFrames(pct)) {
    const r = await tgRaw(env, "editMessageText", { chat_id: chatId, message_id: messageId, text: frame }, 5000).catch(() => null);
    n++;
    if (!r || (!r.ok && !/not modified/i.test(r.desc || ""))) break; // message gone / too old: just show the result
    if (gap) await new Promise((res) => setTimeout(res, gap));
  }
  return n;
}
