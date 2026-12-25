// ============================================================================
// flow_exit.js — the student can always get out of a mode and talk to the assistant.
//  • tutor / counsellor mode: ends on any command, on «menu», on an exit sentence or an app-navigation sentence
//  • admission questionnaire: a question or «later» is not taken as an answer; it offers a pause (24 h)
// ============================================================================
const FLOW_SCREEN_PAUSE_MS = 24 * 3600e3;
const FLOW_EXIT_RE = /^(?:خروج|بیا بیرون|برو بیرون|برگرد|بسه|بسه دیگه|تمومش کن|تموم شد|بی ?خیال|لغو|کنسل|منو|دستیار|exit|cancel|stop)[\s!.،؟?]*$/i;
const FLOW_EXIT_ANY_RE = /(با (?:خود )?دستیار (?:حرف|صحبت)|از (?:این )?(?:حالت|بخش) ?(?:معلم|مشاور|سوال\S*)? ?(?:بیا |برو )?(?:خارج|بیرون)|(?:می ?خوام|میخوام) (?:خارج|بیرون) (?:بشم|برم|شم))/;
const FLOW_ASK_RE = /^(?:سلام|چطور|چجوری|چه ?طور|چرا|آیا|میشه|می ?شه|می ?تونی|میتونی|کمک|راهنمایی|دستیار|بعدا|فعلا نه|الان نه)(?:\s|$)/;

const flowNorm = (t) => tcNorm(t).replace(/\s+/g, " ").trim();
const flowWantsExit = (text) => { const t = flowNorm(text); return (t.length <= 40 && FLOW_EXIT_RE.test(t)) || FLOW_EXIT_ANY_RE.test(t); };
const flowLooksLikeQuestion = (text) => { const t = flowNorm(text); return t.length <= 160 && (/[؟?]\s*$/.test(String(text)) || FLOW_ASK_RE.test(t) || flowWantsExit(text)); }; // tcNorm drops «؟», so the raw text is checked for it

async function flowEndModes(env, uid) {
  const store = ustore(env, uid);
  if (!(await tutorBotMode(env, uid))) return false;
  await store.del("tmode").catch(() => {});
  await store.del("tchat").catch(() => {});
  return true;
}

async function flowScreenPaused(env, uid) {
  const p = await ustore(env, uid).get("screen_pause").catch(() => null);
  return !!(p && Date.now() - (p.at || 0) < FLOW_SCREEN_PAUSE_MS);
}
const flowScreenButtons = () => ({ inline_keyboard: [[{ text: "✍️ ادامهٔ پرسش‌نامه", callback_data: "scq:go" }], [{ text: "💬 فعلاً می‌خوام حرف بزنم", callback_data: "scq:pause" }]] });

async function flowScreenCallback(env, cb) {
  const uid = String(cb.from?.id || "");
  const chatId = cb.message?.chat?.id;
  const pause = String(cb.data) === "scq:pause";
  const store = ustore(env, uid);
  if (pause) await store.put("screen_pause", { at: Date.now() }).catch(() => {});
  else await store.del("screen_pause").catch(() => {});
  await answerCallback(env, cb.id, pause ? "باشه" : "ادامه می‌دیم", false);
  if (!chatId) return null;
  return sendMessage(env, chatId, pause
    ? "پرسش‌نامه تا فردا کنار رفت. هرچی می‌خوای بنویس. هر وقت خواستی ادامه‌اش بدی، /start رو بزن."
    : "ادامه می‌دیم. جواب سؤال آخر رو بنویس.");
}
