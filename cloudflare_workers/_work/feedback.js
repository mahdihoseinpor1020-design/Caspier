// ============================================================================
// /feedback — beta feedback from real users (stored in casper_feedback)
// ----------------------------------------------------------------------------
//  • «/feedback متن» stores the text at once; «/feedback» alone asks for it and the NEXT plain message (within 10 minutes)
//    is taken as the feedback (a one-shot mode kept in the per-user store, so no extra database call on normal messages).
//  • Stored in public.casper_feedback (cloudflare_workers/RUN_THIS_QA_IN_SUPABASE.sql). Before that SQL is run the bot
//    still works: the feedback is parked in casper_kv under «feedback:<tg id>:<ms>» (the SQL copies those rows into the
//    table when it is run) and every admin gets a copy in Telegram, so nothing is lost.
//  • At most 5 feedbacks per user per hour; 2000 characters max. Admins: «/feedbacks» shows the latest 10.
// ============================================================================
const FEEDBACK_MAX_LEN = 2000;
const FEEDBACK_PER_HOUR = 5;
const FEEDBACK_MODE_MS = 10 * 60_000;

const FEEDBACK_TEXT = {
  ask: "📝 نظرت برامون خیلی مهمه!\nهر چی تو ذهنته بنویس — مشکل، پیشنهاد، یا چیزی که دوست داشتی. پیام بعدی‌ات مستقیم برای تیم کاسپیر ثبت می‌شه.\n\n(می‌تونی همین الان هم بنویسی: «/feedback متن نظرت»)",
  thanks: "🙏 مرسی که وقت گذاشتی! نظرت ثبت شد و تیم کاسپیر حتماً می‌خونه‌ش.",
  tooLong: `✂️ پیامت یه کم طولانیه؛ لطفاً تا ${Number(FEEDBACK_MAX_LEN).toLocaleString("fa-IR")} حرف خلاصه‌ش کن و دوباره بفرست.`,
  empty: "🤔 متنی پیدا نکردم. نظرت رو بنویس و بفرست.",
  limited: "⏳ تو یه ساعت اخیر چند تا نظر فرستادی؛ یه کم بعد دوباره امتحان کن. مرسی که این‌قدر همراهی!",
  failed: "😕 الان نشد نظرت رو ثبت کنم. چند دقیقه بعد دوباره امتحان کن.",
  adminOnly: "⛔️ این دستور فقط برای مدیرهاست.",
  none: "📭 هنوز بازخوردی ثبت نشده.",
};

function feedbackClean(text) {
  return String(text || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();
}

async function feedbackRate(env, uid) {
  const store = ustore(env, uid);
  const now = Date.now();
  const r = (await store.get("fbrate").catch(() => null)) || {};
  const list = (Array.isArray(r.t) ? r.t : []).filter((t) => Number(t) > now - 3600_000);
  if (list.length >= FEEDBACK_PER_HOUR) return false;
  list.push(now);
  await store.put("fbrate", { t: list }).catch(() => {});
  return true;
}

async function feedbackAskMode(env, uid) {
  await ustore(env, uid).put("fbmode", { until: Date.now() + FEEDBACK_MODE_MS }).catch(() => {});
}

// true once (and clears the mode) when the user's next plain message is the feedback they were asked for
async function consumeFeedbackMode(env, uid) {
  const store = ustore(env, uid);
  const m = await store.get("fbmode").catch(() => null);
  if (!m) return false;
  await store.del("fbmode").catch(() => {});
  return Number(m.until) > Date.now();
}

async function feedbackStore(env, row) {
  try {
    await dbRequest(env, "casper_feedback", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(row),
    });
    return "table";
  } catch (e) {
    // the QA SQL has not been run yet (or the column set differs): park it in casper_kv, which always exists
    if (!(e && (e.missingTable || e.missingColumn || e.status === 404 || e.status === 400))) throw e;
    await kvSet(env, `feedback:${row.telegram_user_id}:${Date.now()}`, JSON.stringify(row));
    return "kv";
  }
}

async function feedbackNotifyAdmins(env, row) {
  const ids = (env.ADMIN_TELEGRAM_IDS || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 5);
  const who = [row.first_name || "کاربر", row.username ? `@${row.username}` : "", `#${row.telegram_user_id}`].filter(Boolean).join(" ");
  const body = `📝 بازخورد تازه از ${who}${row.has_access ? " (دسترسی پلتفرم دارد)" : ""}:\n\n${row.text}`;
  await Promise.all(ids.map((id) => sendMessage(env, id, body.slice(0, 4000), { disable_web_page_preview: true }).catch(() => null)));
}

async function handleFeedbackSubmit(env, message, rawText, ctx) {
  const chatId = message.chat.id;
  const uid = String(message.from.id);
  const text = feedbackClean(rawText);
  if (!text) return sendMessage(env, chatId, FEEDBACK_TEXT.empty);
  if (text.length > FEEDBACK_MAX_LEN) {
    await feedbackAskMode(env, uid);
    return sendMessage(env, chatId, FEEDBACK_TEXT.tooLong);
  }
  if (!(await feedbackRate(env, uid))) return sendMessage(env, chatId, FEEDBACK_TEXT.limited);
  let access = false;
  try {
    access = !!(await proAccess(env, uid)).ok;
  } catch {}
  const row = {
    telegram_user_id: Number(uid),
    first_name: String(message.from.first_name || "").slice(0, 64) || null,
    username: String(message.from.username || "").slice(0, 64) || null,
    text,
    source: "bot",
    has_access: access,
  };
  try {
    await feedbackStore(env, row);
  } catch (e) {
    console.error("feedback store failed", e && e.status);
    return sendMessage(env, chatId, FEEDBACK_TEXT.failed);
  }
  const notify = feedbackNotifyAdmins(env, row).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(notify);
  else await notify;
  return sendMessage(env, chatId, FEEDBACK_TEXT.thanks);
}

async function handleFeedbackCommand(env, message, text, ctx) {
  const rest = String(text || "").replace(/^\/feedback(?:@\w+)?\s*/i, "");
  if (feedbackClean(rest)) return handleFeedbackSubmit(env, message, rest, ctx);
  await feedbackAskMode(env, String(message.from.id));
  return sendMessage(env, message.chat.id, FEEDBACK_TEXT.ask);
}

async function handleFeedbackList(env, message) {
  const uid = String(message.from.id);
  if (!isAdminUser(env, uid)) return sendMessage(env, message.chat.id, FEEDBACK_TEXT.adminOnly);
  let rows = [];
  try {
    rows = (await dbRequest(env, "casper_feedback?select=id,telegram_user_id,first_name,text,has_access,created_at&order=id.desc&limit=10", { method: "GET" })) || [];
  } catch (e) {
    if (!(e && e.missingTable)) throw e;
    return sendMessage(env, message.chat.id, "ℹ️ جدول بازخوردها هنوز ساخته نشده؛ فایل RUN_THIS_QA_IN_SUPABASE.sql را در Supabase اجرا کنید. تا آن موقع هر بازخورد برای مدیرها فرستاده و در casper_kv نگه داشته می‌شود.");
  }
  if (!rows.length) return sendMessage(env, message.chat.id, FEEDBACK_TEXT.none);
  const lines = rows.map((r) => `• ${r.first_name || "کاربر"} (#${r.telegram_user_id})${r.has_access ? " ✅" : ""}: ${String(r.text || "").slice(0, 300)}`);
  return sendMessage(env, message.chat.id, `📝 آخرین بازخوردها:\n\n${lines.join("\n\n")}`.slice(0, 4000), { disable_web_page_preview: true });
}
