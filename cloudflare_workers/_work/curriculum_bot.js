// ============================================================================
// Curriculum in the bot: «🚩 گزارش اشتباه» on an answered practice question, and the admins' review queue (/reports).
// Same database functions as the platform (RUN_THIS_CURRICULUM_IN_SUPABASE.sql): learn_report_add, learn_report_queue,
// learn_report_resolve. Before that file is run, every entry point answers «به‌زودی» and nothing else changes.
// Buttons: rq.<question uuid> (choose a reason) → rr.<uuid>~<reason index> (save); admins: rk / rt / rf.<uuid> (keep / retire / back to list).
// ============================================================================

const CURB_REASONS = [
  ["wrong_key", "پاسخ درست اشتباه است"],
  ["ambiguous", "سؤال مبهم است / دو جواب دارد"],
  ["out_of_book", "خارج از کتاب درسی است"],
  ["typo", "غلط تایپی یا نگارشی"],
  ["other", "مورد دیگر"],
];
const CURB_MSG = {
  soon: "🧩 گزارش خطای سؤال به‌زودی فعال می‌شود.",
  thanks: "🙏 ممنون! گزارشت ثبت شد و تیم کاسپیر بررسی‌اش می‌کند. سؤال‌هایی که چند نفر گزارش کنند تا بررسی از بانک کنار می‌روند.",
  dup: "این سؤال را قبلاً گزارش کرده بودی؛ در صف بررسی است.",
  busy: "ثبت گزارش انجام نشد؛ کمی بعد دوباره امتحان کن.",
  admins_only: "⛔️ این دستور فقط برای مدیران است.",
  empty: "✅ صف گزارش‌ها خالی است.",
};
const CURB_LETTERS = ["الف", "ب", "ج", "د"];

async function curbReportStart(env, chatId, messageId, uid, qid) {
  if (!UUID_RE.test(String(qid || ""))) return null;
  const rows = CURB_REASONS.map(([, fa], i) => [{ t: `🚩 ${fa}`, a: "rr", g: `${qid}~${i}` }]);
  rows.push([{ t: "🏠 منوی اصلی", a: "h" }]);
  return showView(env, chatId, null, "🚩 گزارش اشتباه در سؤال\n\nچه مشکلی دیدی؟ یکی را انتخاب کن تا برای بررسی ثبت شود.", await kb(env, uid, rows));
}

async function curbReportSave(env, chatId, messageId, uid, arg, cbId) {
  const [qid, iRaw] = String(arg || "").split("~");
  const reason = CURB_REASONS[Number(iRaw)];
  if (!UUID_RE.test(qid || "") || !reason) return answerCallback(env, cbId, PRO_MSG.expired_btn, true);
  const pu = await platformUser(env, uid);
  if (!pu.ok) return answerCallback(env, cbId, PRO_MSG.platform_off, true);
  let r;
  try {
    r = await lrpc(env, "learn_report_add", { question_id: qid, user_id: pu.user_id, reason: reason[0], via: "bot" });
  } catch (e) {
    return answerCallback(env, cbId, rpcMissing(e) ? CURB_MSG.soon : CURB_MSG.busy, true);
  }
  if (!r || !r.ok) return answerCallback(env, cbId, CURB_MSG.busy, true);
  await answerCallback(env, cbId, r.duplicate ? "در صف بررسی است" : "ثبت شد ✅", false);
  return showView(env, chatId, messageId, r.duplicate ? CURB_MSG.dup : CURB_MSG.thanks,
    await kb(env, uid, [[{ t: "➡️ سؤال بعدی", a: "ps", g: "auto" }, { t: "🏠 منوی اصلی", a: "h" }]]));
}

// /reports (admins): the oldest open report with its question, the key, the citation and the reasons
async function curbReviewShow(env, chatId, messageId, uid) {
  if (!isAdminUser(env, uid)) return sendMessage(env, chatId, CURB_MSG.admins_only);
  let queue;
  try {
    queue = await lrpc(env, "learn_report_queue", { limit: 1 });
  } catch (e) {
    return sendMessage(env, chatId, rpcMissing(e) ? CURB_MSG.soon : CURB_MSG.busy);
  }
  const it = Array.isArray(queue) && queue[0];
  if (!it) return showView(env, chatId, messageId, CURB_MSG.empty, await kb(env, uid, [[{ t: "🏠 منوی اصلی", a: "h" }]]));
  const q = it.question || {};
  const reasons = (it.reports || []).map((x) => `• ${(CURB_REASONS.find((r) => r[0] === x.reason) || [, x.reason])[1]}${x.note ? ` — ${String(x.note).slice(0, 120)}` : ""}`).join("\n");
  const opts = (q.options || []).map((o, i) => `${i === q.correct_index ? "✅" : "▫️"} ${CURB_LETTERS[i]}) ${o}`).join("\n");
  const text =
    `🧾 صف بررسی گزارش‌ها (${fa(it.open || 0)} گزارش باز)\n\n🎯 ${q.topic || ""}\n${q.cite ? `📚 ${q.cite}\n` : ""}\n${q.stem || ""}\n\n${opts}\n\n📖 ${String(q.explanation || "").slice(0, 600)}\n\nگزارش‌ها:\n${reasons}`;
  return showView(env, chatId, messageId, text, await kb(env, uid, [
    [{ t: "✅ سؤال درست است (برگردان)", a: "rk", g: q.id }, { t: "🗑 حذف از بانک", a: "rt", g: q.id }],
    [{ t: "🔄 بعدی", a: "rf", g: "" }, { t: "🏠 منوی اصلی", a: "h" }],
  ]));
}

async function curbReviewAct(env, chatId, messageId, uid, action, qid, cbId) {
  if (!isAdminUser(env, uid)) return answerCallback(env, cbId, CURB_MSG.admins_only, true);
  if (!UUID_RE.test(String(qid || ""))) return answerCallback(env, cbId, PRO_MSG.expired_btn, true);
  let r;
  try {
    r = await lrpc(env, "learn_report_resolve", { question_id: qid, action, by: `tg:${uid}` });
  } catch (e) {
    return answerCallback(env, cbId, rpcMissing(e) ? CURB_MSG.soon : CURB_MSG.busy, true);
  }
  await answerCallback(env, cbId, r && r.ok ? (action === "keep" ? "برگشت به بانک ✅" : "حذف شد 🗑") : CURB_MSG.busy, !(r && r.ok));
  return curbReviewShow(env, chatId, messageId, uid);
}

const CURB_ACTIONS = new Set(["rq", "rr", "rk", "rt", "rf"]);
async function curbCallback(env, cb, p, chatId, mid, uid) {
  if (p.action === "rr") return curbReportSave(env, chatId, mid, uid, p.arg, cb.id);
  if (p.action === "rk") return curbReviewAct(env, chatId, mid, uid, "keep", p.arg, cb.id);
  if (p.action === "rt") return curbReviewAct(env, chatId, mid, uid, "retire", p.arg, cb.id);
  await answerCallback(env, cb.id);
  if (p.action === "rq") return curbReportStart(env, chatId, mid, uid, p.arg);
  if (p.action === "rf") return curbReviewShow(env, chatId, mid, uid);
  return null;
}
