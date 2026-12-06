// ============================================================================
// Legal: /terms /privacy (bot side), and the ONE-TIME notice when the legal version changes.
// The documents themselves live in platform/caspier-server/worker/parts/62-legal-text.mjs (pasted into this bundle by build.py
// just before this file), so the bot and the public pages /terms and /privacy never disagree.
//   • every private user gets the notice once per LEGAL_VERSION, after the reply to their message (never during maintenance,
//     never to banned users, never on /stop /deleteme /terms /privacy /paysupport), with «✅ خوندم و می‌پذیرم» + links
//   • casper_kv  legal_seen:<tg id> = version the notice was sent for · legal_ack:<tg id> = {"v","at"} when accepted
//   • LEGAL_NOTICE = "0" (Dashboard var) turns the notice off; the commands always answer
// ============================================================================

const LEGAL_SKIP_RE = /^\/(?:stop|deleteme|terms|privacy|paysupport|refund)(?:@\w+)?(?:\s|$)/i;
const legalSeenCache = new Map(); // tg id -> version already handled (per isolate)

function legalLines(lines, env) {
  const c = premiumCfg(env);
  const ch = legalChannelUrl(env), dm = ch ? `${LEGAL_DM_TEXT} (${ch})` : LEGAL_DM_TEXT;
  return lines.map((l) => `• ${legalFill(l, c.price, c.days, dm)}`).join("\n");
}
function legalHead(title) {
  return `${title}\nنسخهٔ ${LEGAL_VERSION_FA} · از ${LEGAL_DATE_FA}`;
}
async function legalButtons(env, withAccept) {
  const base = await platformUrl(env).catch(() => "");
  const rows = [];
  if (withAccept) rows.push([{ text: "✅ خوندم و می‌پذیرم", callback_data: `lg:ok:${LEGAL_VERSION}` }]);
  if (base && base.startsWith("https://")) {
    rows.push([
      { text: "📜 متن کامل قوانین", url: `${base}/terms` },
      { text: "🔒 حریم خصوصی", url: `${base}/privacy` },
    ]);
  }
  return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
}

function legalTermsText(env) {
  return (
    `📜 ${legalHead(LEGAL_TERMS.title)}\n\n` +
    `خلاصه:\n${legalLines(LEGAL_TERMS.summary, env)}\n\n` +
    PREMIUM_TERMS_TEXT.replace("{days}", fa(premiumCfg(env).days)) +
    "\n\nحریم خصوصی: /privacy · پشتیبانی پرداخت: /paysupport"
  );
}
function legalPrivacyText(env) {
  return (
    `🔒 ${legalHead(LEGAL_PRIVACY.title)}\n\n` +
    `خلاصه:\n${legalLines(LEGAL_PRIVACY.summary, env)}\n\n` +
    "زیر ۱۸ سال داری؟ استفاده از کاسپیر و هر خرید باید با اطلاع و رضایت پدر، مادر یا سرپرست قانونی‌ات باشد.\n" +
    "حذف همهٔ داده‌ها: /deleteme · سؤال یا درخواست: /support\nقوانین استفاده: /terms"
  );
}
function legalNoticeText(env) {
  return (
    `📜 قوانین و حریم خصوصی کاسپیر به‌روز شد\nنسخهٔ ${LEGAL_VERSION_FA} · از ${LEGAL_DATE_FA}\n\n` +
    `${legalLines(LEGAL_TERMS.summary, env)}\n• ${LEGAL_PRIVACY.summary[1]}\n\n` +
    "متن کامل: /terms و /privacy\nادامهٔ استفاده از کاسپیر یعنی این نسخه را پذیرفته‌ای."
  );
}

async function handleTermsCommand(message, env) {
  return sendMessage(env, message.chat.id, legalTermsText(env), { disable_web_page_preview: true, ...(await legalButtons(env, false)) });
}
async function handlePrivacyCommand(message, env) {
  return sendMessage(env, message.chat.id, legalPrivacyText(env), { disable_web_page_preview: true, ...(await legalButtons(env, false)) });
}

function legalNoticeOn(env) {
  return String(env.LEGAL_NOTICE ?? "1") !== "0";
}
// called by handleUpdate AFTER the user's message was answered; only for updates that passed maintenance/ban/flood gates
async function legalNoticeMaybe(env, message) {
  if (!legalNoticeOn(env) || message?.chat?.type !== "private" || !message.from || message.from.is_bot) return false;
  if (LEGAL_SKIP_RE.test(String(message.text || "").trim())) return false;
  const uid = String(message.from.id);
  if (legalSeenCache.get(uid) === LEGAL_VERSION) return false;
  let seen;
  try {
    seen = await kvGet(env, `legal_seen:${uid}`);
  } catch {
    return false; // database down: try again on a later message, never spam
  }
  if (seen === LEGAL_VERSION) {
    legalCacheSet(uid);
    return false;
  }
  legalCacheSet(uid); // set first: two quick messages never get two notices
  await kvSet(env, `legal_seen:${uid}`, LEGAL_VERSION).catch(() => null);
  await sendMessage(env, message.chat.id, legalNoticeText(env), { disable_web_page_preview: true, ...(await legalButtons(env, true)) }).catch(() => null);
  return true;
}
function legalCacheSet(uid) {
  if (legalSeenCache.size > 20000) legalSeenCache.clear();
  legalSeenCache.set(uid, LEGAL_VERSION);
}

async function legalCallback(cb, env) {
  const uid = String(cb.from.id);
  const v = String(cb.data || "").split(":")[2] || "";
  if (v !== LEGAL_VERSION) return answerCallback(env, cb.id, "این نسخه قدیمیه؛ نسخهٔ تازه رو با /terms ببین.", true);
  await kvSetMany(env, { [`legal_ack:${uid}`]: JSON.stringify({ v: LEGAL_VERSION, at: new Date().toISOString() }), [`legal_seen:${uid}`]: LEGAL_VERSION }).catch(() => null);
  legalCacheSet(uid);
  await answerCallback(env, cb.id, "✅ ثبت شد. ممنون که همراه کاسپیری!");
  const chatId = cb.message?.chat?.id, mid = cb.message?.message_id;
  if (chatId && mid) {
    const keep = await legalButtons(env, false);
    await tgRaw(env, "editMessageReplyMarkup", { chat_id: chatId, message_id: mid, reply_markup: keep.reply_markup || { inline_keyboard: [] } }).catch(() => null);
  }
  return true;
}
