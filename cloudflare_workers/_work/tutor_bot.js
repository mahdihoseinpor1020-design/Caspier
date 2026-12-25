// ============================================================================
// Tutor in the bot: Socratic tutor / study counselor mode (/tutor), the review of mistakes that are due again (/mistakes),
// this week's plan (/plan), and crisis detection on every free-text message to the assistant.
// The logic is the shared tutor core (tutor_core.js, also pasted into the platform), so the bot and the platform behave the same.
// Same database functions as the platform (RUN_THIS_TUTOR_IN_SUPABASE.sql); before that file is run, everything still answers
// (the plan is computed on the fly, nothing is saved). Mistakes from practice are already recorded by the learning core
// (learn_state misses + Leitner boxes); /mistakes reads them and the student's own notes.
// Photos of a question: Socratic hint first, «فقط جواب رو بگو» for the solution; own daily quota (shared key with the platform), cached by image hash.
// Buttons: tm.<s|c|o> (mode socratic / counsel / off) · tj (just tell me) · tn (add the last question to my mistakes notebook)
//          tv.<topic id> (practice a mistake that is due) · tp (this week's plan)
// ============================================================================

const TUTOR_BOT_ACTIONS = new Set(["tm", "tj", "tn", "tv", "tp"]);
const TUTOR_BOT_MODE_MS = 3 * 3600e3; // the mode ends by itself after 3 quiet hours
const TUTOR_BOT_ID =
  "هویت تو فقط «دستیار هوشمند کاسپیر» است: هرگز نام مدل، نسخه، شرکت سازنده یا سرویسی که پشت تو کار می‌کند را نگو و تأیید نکن.";
const TUTOR_BOT_MSG = {
  menu:
    "🧑‍🏫 معلم خصوصی کاسپیر\n\n" +
    "• حالت معلم: سؤال درسیت رو بفرست؛ جواب رو یه‌جا نمی‌دم، با سؤال‌های راهنما کمکت می‌کنم خودت حلش کنی. هر وقت خواستی «فقط جواب رو بگو» رو بزن.\n" +
    "• حالت مشاور: از استرس، انگیزه یا برنامه‌ریزیت بگو تا با هم یه قدم کوچیک و عملی پیدا کنیم.\n\n" +
    "📒 مرور اشتباه‌ها: /mistakes · 🗓 برنامه‌ی هفته: /plan",
  on_s: "🧑‍🏫 حالت معلم روشن شد. سؤال درسیت رو بنویس؛ قدم‌به‌قدم با هم پیش می‌ریم.",
  on_c: "💬 حالت مشاور روشن شد. هر چی تو ذهنته بنویس؛ گوش می‌دم.",
  off: "✅ از حالت معلم و مشاور بیرون اومدی؛ دستیار معمولی جواب می‌ده.",
  no_last: "اول یه سؤال بپرس، بعد این دکمه رو بزن 🙂",
  noted: "📒 به دفتر اشتباه‌هات اضافه شد.",
  note_soon: "دفتر اشتباه‌ها به‌زودی فعال می‌شه.",
  no_mistakes: "📒 الان هیچ اشتباهی برای مرور سررسید نشده 👏 با چند تمرین تازه ادامه بده: /practice",
  busy: "الان نشد؛ کمی بعد دوباره امتحان کن.",
  bad_photo: "این عکس خونده نشد؛ یه عکس واضح‌تر از خود سؤال بفرست.",
  photo_quota: "سهمیه‌ی حل عکس امروزت تموم شد؛ فردا دوباره یا با پرمیوم بیشتر.",
};

async function tutorBotMode(env, uid) {
  const m = await ustore(env, uid).get("tmode").catch(() => null);
  if (!m || typeof m !== "object" || !["socratic", "counsel"].includes(m.m) || Date.now() - (m.at || 0) > TUTOR_BOT_MODE_MS) return null;
  return m.m;
}

/* Called first for every free-text message to the assistant (proAiMessage). Returns undefined when the normal assistant goes on. */
async function tutorBotIntercept(env, ctx, message, row, text) {
  const chatId = message.chat.id;
  const uid = String(message.from.id);
  const crisis = tcCrisis(text);
  if (crisis.level === "high") {
    // no model call, no quota: the help lines; only a per-day count is recorded (no user, no text)
    lrpc(env, "tutor_flag_add", {}).catch(() => null);
    console.log(JSON.stringify({ evt: "tutor_crisis", kind: crisis.kind }));
    return sendMessage(env, chatId, TC_CRISIS_REPLY);
  }
  const mode = await tutorBotMode(env, uid);
  if (!mode) return undefined;
  if (flowWantsExit(text)) {
    await flowEndModes(env, uid);
    return sendMessage(env, chatId, TUTOR_BOT_MSG.off);
  }
  if (agrNavIntent(text) || detectCoachIntent(text)) { await flowEndModes(env, uid); return undefined; } // «برنامه‌ام رو نشون بده» is for the assistant
  return tutorBotChat(env, ctx, message, text, mode, false);
}

async function tutorBotChat(env, ctx, message, text, mode, reveal0) {
  const chatId = message.chat.id;
  const uid = String(message.from.id);
  if (limited(`ai:${uid}`, 8)) return sendMessage(env, chatId, "⏳ کمی آهسته‌تر؛ چند ثانیه بعد دوباره بپرس.");
  const guard = await infraGuard(env).catch(() => null);
  if (guard && guard.degrade.ai) return sendMessage(env, chatId, `⚠️ ${INFRA_MSG.ai_busy}`);
  const store = ustore(env, uid);
  await store.put("tmode", { m: mode, at: Date.now() }).catch(() => {});
  const think = thinkStart(env, chatId);
  const pu = await platformUser(env, uid);
  const platformUid = pu.ok ? pu.user_id : null;
  const qErr = await aiQuota(env, uid, platformUid, "chat");
  if (qErr) {
    await think.stop();
    return sendMessage(env, chatId, `⚠️ ${aiErrorText(qErr)}`, qErr === "rate_limited" ? { reply_markup: await kb(env, uid, [[{ t: "⭐ پرمیوم (سهمیه بیشتر)", a: "pm" }]]) } : {});
  }
  const inGuard = aiGuardInput(cleanUserText(text, AI_GUARD_MAX));
  if (inGuard.blocked || !inGuard.text) {
    await think.stop();
    return sendMessage(env, chatId, AI_GUARD_REFUSAL);
  }
  const msg = inGuard.text;
  const reveal = mode === "socratic" && (reveal0 || tcJustTell(msg));
  let brief = "";
  let loadedS = null;
  if (platformUid) {
    try {
      loadedS = (await learnLoad(env, platformUid)).S;
      brief = learnBrief(loadedS, []);
      const mine = await personalSummary(env, platformUid, loadedS).catch(() => "");
      if (mine) brief += `\n${mine}`;
      if (mode === "socratic" && typeof acaDiagnosePrerequisites === "function") {
        const wk = learnWeak(loadedS);
        if (wk.length) {
          const pre = acaDiagnosePrerequisites(loadedS, wk[0][0]);
          if (pre.recommendation) brief += `\nپیش‌نیاز پیشنهادی: ${pre.recommendation}`;
        }
      } else if (mode === "counsel" && typeof wbCalibrateConfidence === "function") {
        const cal = wbCalibrateConfidence(loadedS);
        if (cal.ready && cal.note) brief += `\nکالیبراسیون اعتمادبه‌نفس: ${cal.note}`;
      }
    } catch {}
  } else {
    brief = await mbOwnSummary(env, uid).catch(() => "");
  }
  const history = ((await store.get("tchat").catch(() => null)) || []).slice(-6);
  const sysText =
    (mode === "counsel" ? TC_COUNSEL_SYS : TC_SOCRATIC_SYS + (reveal ? TC_REVEAL_SYS : "")) +
    "\n\n" + TUTOR_BOT_ID + "\n\n" + AI_GUARD_SYS + (brief ? `\n\nخلاصه‌ی داده‌ی واقعی دانش‌آموز:\n${brief}` : "");
  const t0 = Date.now();
  const out = await think.race(think.stopped() ? THINK_STOPPED : geminiChat(env, { system: sysText, history, message: reveal0 && !tcJustTell(msg) ? `${msg}\n(فقط جواب رو بگو)` : msg, tools: false }));
  await think.stop();
  if (think.stopped()) return sendMessage(env, chatId, THINK_STOP_TEXT);
  if (typeof pqObserve === "function") pqObserve((k, v) => console.log(JSON.stringify({ evt: k, ...v })), { route: "/bot/tutor/chat", tier: "P1_INTERACTIVE", status: out.ok ? 200 : 502, ms: Date.now() - t0, tokensEst: Math.ceil((msg.length + (out.text || "").length) / 3) });
  if (!out.ok) return sendMessage(env, chatId, `⚠️ ${aiErrorText(out.error)}`);
  const answer = cleanAiText(brandSafe(aiGuardOutput(out.text || "", sysText)));
  await store.put("tchat", [...history, { role: "user", content: msg }, { role: "assistant", content: answer.slice(0, 900) }].slice(-6)).catch(() => {});
  if (!reveal0) await store.put("tlast", { q: msg.slice(0, 600), at: Date.now() }).catch(() => {});
  if (typeof mbLearn === "function") mbLearn(env, uid, platformUid, msg).catch(() => 0);
  if (tcDistress(msg) && typeof wbGentleFollowupMark === "function" && typeof coachSave === "function") {
    coachSave(env, uid, { ustate_patch: { gentleFollowup: wbGentleFollowupMark() } }).catch(() => null);
  }
  const rows =
    mode === "counsel"
      ? [[{ t: "🗓 برنامه‌ی این هفته", a: "tp" }, { t: "🚪 خروج از حالت مشاور", a: "tm", g: "o" }]]
      : [
          reveal ? [{ t: "📒 به دفتر اشتباه‌ها", a: "tn" }] : [{ t: "🙋 فقط جواب رو بگو", a: "tj" }, { t: "📒 به دفتر اشتباه‌ها", a: "tn" }],
          [{ t: "🚪 خروج از حالت معلم", a: "tm", g: "o" }],
        ];
  const extra = mode === "socratic" && tcDistress(msg) ? "\n\n💬 اگه دلت خواست، حالت مشاور هم هست: /tutor · یا برای تنفس و آرامش: /calm" : "";
  return sendMessage(env, chatId, (answer || AI_MSG.ai_unavailable) + extra, { reply_markup: await kb(env, uid, rows) });
}

async function tutorBotMenu(env, chatId, messageId, uid) {
  const mode = await tutorBotMode(env, uid);
  const head = mode ? `\n\nالان: ${mode === "socratic" ? "حالت معلم 🧑‍🏫" : "حالت مشاور 💬"}` : "";
  return showView(env, chatId, messageId, TUTOR_BOT_MSG.menu + head, await kb(env, uid, [
    [{ t: "🧑‍🏫 حالت معلم", a: "tm", g: "s" }, { t: "💬 حالت مشاور", a: "tm", g: "c" }],
    [{ t: "📒 مرور اشتباه‌ها", a: "tv", g: "" }, { t: "🗓 برنامه‌ی هفته", a: "tp" }],
    mode ? [{ t: "🚪 خروج از حالت", a: "tm", g: "o" }, { t: "🏠 منو", a: "h" }] : [{ t: "🏠 منو", a: "h" }],
  ]));
}

// /mistakes: open mistakes due again (Leitner boxes of the learner state), interleaved by chapter, plus the notebook
async function tutorBotMistakes(env, chatId, messageId, uid) {
  const pu = await platformUser(env, uid);
  if (!pu.ok) return showView(env, chatId, messageId, PRO_MSG.platform_off, await kb(env, uid, [[{ t: "🏠 منو", a: "h" }]]));
  let S;
  try {
    S = (await learnLoad(env, pu.user_id)).S;
  } catch (e) {
    return showView(env, chatId, messageId, rpcMissing(e) ? PRO_MSG.bank_off : TUTOR_BOT_MSG.busy, await kb(env, uid, [[{ t: "🏠 منو", a: "h" }]]));
  }
  const queue = tcReviewQueue(S, Date.now(), 8);
  let notes = [];
  try {
    const r = await lrpc(env, "tutor_mistake_list", { user_id: pu.user_id, limit: 5 });
    notes = (Array.isArray(r) ? r : []).filter((n) => n && !n.resolved);
  } catch {}
  if (!queue.length && !notes.length) return showView(env, chatId, messageId, TUTOR_BOT_MSG.no_mistakes, await kb(env, uid, [[{ t: "🎯 تمرین", a: "ps", g: "auto" }, { t: "🏠 منو", a: "h" }]]));
  const lines = queue.map((q) => `• «${q.concept}» — ${q.topic}${q.miss >= 2 ? ` (${tcFa(q.miss)} بار)` : ""}`);
  const noteLines = notes.map((n) => `• ${String(n.note).slice(0, 120)}`);
  const pre = queue.length && typeof acaDiagnosePrerequisites === "function" ? acaDiagnosePrerequisites(S, queue[0].topic) : null;
  const text =
    "📒 مرور اشتباه‌ها\n\n" +
    (queue.length ? `این‌ها دوباره سررسید شده‌اند (چیدمان درهم، که مغزت بین مبحث‌ها جابه‌جا شه):\n${lines.join("\n")}` : "هیچ اشتباهی از تمرین‌ها سررسید نشده.") +
    (noteLines.length ? `\n\nیادداشت‌های دفترت:\n${noteLines.join("\n")}` : "") +
    (pre && pre.recommendation ? `\n\n🧩 ${pre.recommendation}` : "");
  const first = queue.length ? LEARN_TOPIC_BY_TITLE.get(queue[0].topic) : null;
  const rows = [];
  if (queue.length) rows.push([{ t: `🔁 شروع مرور (${tcFa(queue.length)})`, a: "tv", g: first ? first.id : "auto" }]);
  rows.push([{ t: "🧑‍🏫 حالت معلم", a: "tm", g: "s" }, { t: "🏠 منو", a: "h" }]);
  return showView(env, chatId, messageId, text, await kb(env, uid, rows));
}

// /plan: this week's plan (the same as the platform's), saved and handed to the study coach when the tables exist
async function tutorBotPlan(env, chatId, messageId, uid) {
  const pu = await platformUser(env, uid);
  if (!pu.ok) return showView(env, chatId, messageId, PRO_MSG.platform_off, await kb(env, uid, [[{ t: "🏠 منو", a: "h" }]]));
  let S;
  try {
    S = (await learnLoad(env, pu.user_id)).S;
  } catch (e) {
    return showView(env, chatId, messageId, rpcMissing(e) ? PRO_MSG.bank_off : TUTOR_BOT_MSG.busy, await kb(env, uid, [[{ t: "🏠 منو", a: "h" }]]));
  }
  let stored = true;
  let raw = null;
  try {
    raw = (await lrpc(env, "tutor_profile_get", { user_id: pu.user_id }))?.data || null;
  } catch {
    stored = false;
  }
  const P = tcProfile(raw, SUBJECT_KEYS);
  const scope = P.subjects.length ? P.subjects : learnSubjectScope(S.subject);
  const r = tcCurrentPlan(P, S, learnTopicsOf(scope), Date.now(), false);
  if (r.changed && stored) {
    await lrpc(env, "tutor_profile_put", { user_id: pu.user_id, data: P }).catch(() => null);
    const g = await coachGet(env, uid).catch(() => null);
    await coachSave(env, uid, { profile: tcCoachProfile(g && g.row ? g.row.profile : {}, P, r.plan) }).catch(() => null);
  }
  const today = r.plan.days.find((d) => d.iso === tcDayIso(Date.now())) || r.plan.days[0];
  const week = r.plan.days.map((d) => `${d.weekday}: ${d.off ? "استراحت" : `${tcFa(d.total)} دقیقه`}`).join(" · ");
  const text =
    "🗓 برنامه‌ی این هفته\n\n" +
    (r.adjust ? `${r.adjust.note}\n\n` : "") +
    `امروز (${today.weekday}):\n${tcPlanLines(today) || "با چند تمرین شروع کن تا برنامه از جواب‌های خودت ساخته شه."}\n\n` +
    `کل هفته: ${week}\n\nروزهای استراحت و زمان روزانه رو از پلتفرم عوض کن؛ مربی هم یادآوری‌هاش رو با همین برنامه تنظیم می‌کنه.`;
  const learn = (today.blocks || []).find((b) => b.kind === "learn");
  const rows = [];
  if (learn) rows.push([{ t: `🎯 شروع: ${String(learn.title).slice(0, 26)}`, a: "tv", g: learn.topicId }]);
  const plat = await platformUrl(env).catch(() => "");
  if (plat) rows.push([{ t: "🎓 تنظیم برنامه در پلتفرم", web: `${plat}/` }]);
  rows.push([{ t: "🏠 منو", a: "h" }]);
  return showView(env, chatId, messageId, text, await kb(env, uid, rows));
}

async function tutorBotCommand(env, ctx, message, cmdName) {
  const chatId = message.chat.id;
  const uid = String(message.from.id);
  const a = await proAccess(env, uid);
  if (!a.ok) return sendMessage(env, chatId, PRO_NO_ACCESS);
  if (cmdName === "mistakes") return tutorBotMistakes(env, chatId, null, uid);
  if (cmdName === "plan") return tutorBotPlan(env, chatId, null, uid);
  return tutorBotMenu(env, chatId, null, uid);
}

async function tutorBotCallback(env, ctx, cb, p, chatId, mid, uid) {
  const store = ustore(env, uid);
  if (p.action === "tm") {
    const m = p.arg === "s" ? "socratic" : p.arg === "c" ? "counsel" : null;
    if (m) await store.put("tmode", { m, at: Date.now() }).catch(() => {});
    else await store.del("tmode").catch(() => {});
    await store.del("tchat").catch(() => {});
    await answerCallback(env, cb.id, m ? "روشن شد ✅" : "خاموش شد", false);
    return sendMessage(env, chatId, m === "socratic" ? TUTOR_BOT_MSG.on_s : m === "counsel" ? TUTOR_BOT_MSG.on_c : TUTOR_BOT_MSG.off);
  }
  if (p.action === "tj") {
    const last = await store.get("tlast").catch(() => null);
    if (last && last.photo) {
      await answerCallback(env, cb.id);
      return tutorBotPhoto(env, ctx, { chat: { id: chatId }, from: cb.from }, last.photo, true);
    }
    if (!last || !last.q) return answerCallback(env, cb.id, TUTOR_BOT_MSG.no_last, true);
    await answerCallback(env, cb.id);
    return tutorBotChat(env, null, { chat: { id: chatId }, from: cb.from }, last.q, "socratic", true);
  }
  if (p.action === "tn") {
    const last = await store.get("tlast").catch(() => null);
    if (!last || !(last.q || last.photo)) return answerCallback(env, cb.id, TUTOR_BOT_MSG.no_last, true);
    const pu = await platformUser(env, uid);
    if (!pu.ok) return answerCallback(env, cb.id, PRO_MSG.platform_off, true);
    try {
      const r = await lrpc(env, "tutor_mistake_add", { user_id: pu.user_id, note: last.q ? String(last.q).slice(0, 400) : "سؤال عکسی که حلش رو با معلم دیدم", source: last.photo ? "photo" : "bot" });
      return answerCallback(env, cb.id, r && r.ok ? TUTOR_BOT_MSG.noted : TUTOR_BOT_MSG.busy, !(r && r.ok));
    } catch (e) {
      return answerCallback(env, cb.id, rpcMissing(e) ? TUTOR_BOT_MSG.note_soon : TUTOR_BOT_MSG.busy, true);
    }
  }
  await answerCallback(env, cb.id);
  if (p.action === "tv") {
    if (!p.arg) return tutorBotMistakes(env, chatId, mid, uid);
    return proPracticeStart(env, chatId, null, uid, "auto", LEARN_TOPIC_BY_ID.has(p.arg) ? p.arg : null);
  }
  if (p.action === "tp") return tutorBotPlan(env, chatId, mid, uid);
  return null;
}

// ---------------------------------------------------------------------------- photo of a question (own daily quota, shared with the platform)
const TUTOR_PHOTO_MAX = 900 * 1024;
async function tutorBotPhoto(env, ctx, message, fileId, reveal) {
  const chatId = message.chat.id;
  const uid = String(message.from.id);
  if (limited(`ai:${uid}`, 8)) return sendMessage(env, chatId, "⏳ کمی آهسته‌تر؛ چند ثانیه بعد دوباره بفرست.");
  const st = await platformSettings(env);
  if (st.ai_enabled === false || proGeminiKey(env).length < 10) return sendMessage(env, chatId, `⚠️ ${AI_MSG.ai_disabled}`);
  const typing = chatAction(env, chatId, "typing");
  const fail = async (t) => { await typing.stop(); return sendMessage(env, chatId, `⚠️ ${t}`); };
  const f = await tgRaw(env, "getFile", { file_id: fileId }, 8000);
  if (!f.ok || !f.result?.file_path) return fail(TUTOR_BOT_MSG.bad_photo);
  let buf;
  try {
    const sig = fetchTimeoutSignal(10000);
    const r = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${f.result.file_path}`, sig ? { signal: sig } : {});
    if (!r.ok) throw new Error("file");
    buf = new Uint8Array(await r.arrayBuffer());
  } catch {
    return fail(TUTOR_BOT_MSG.bad_photo);
  }
  if (buf.length < 800 || buf.length > TUTOR_PHOTO_MAX) return fail(TUTOR_BOT_MSG.bad_photo);
  const b64 = bytesToB64(buf);
  const key = `tutor:photo:${await sha256Hex(b64)}${reveal ? ":r" : ":h"}`;
  const io = infraBotIo(env);
  const store = ustore(env, uid);
  await store.put("tlast", { photo: fileId, at: Date.now() }).catch(() => {});
  const rows = async () => kb(env, uid, reveal ? [[{ t: "🧑‍🏫 حالت معلم", a: "tm", g: "s" }]] : [[{ t: "🙋 فقط جواب رو بگو", a: "tj" }, { t: "📒 به دفتر اشتباه‌ها", a: "tn" }]]);
  const cached = await aiqGet(io, key).catch(() => null);
  if (cached) {
    await typing.stop();
    return sendMessage(env, chatId, cleanAiText(brandSafe(cached)), { reply_markup: await rows() });
  }
  const guard = await infraGuard(env).catch(() => null);
  if (guard && guard.degrade.ai) return fail(INFRA_MSG.ai_busy);
  const pu = await platformUser(env, uid);
  const prem = await premiumActive(env, uid);
  const day = tehranDayIso();
  const max = prem ? proInt(env.AI_PHOTO_PREMIUM_DAILY, 25, 0, 500) : proInt(env.AI_PHOTO_DAILY, 5, 0, 500);
  const u = await rateHit(env, pu.ok ? `ai:p:${pu.user_id}:d${day}` : `ai:bot:photo:${uid}:d${day}`, TEHRAN_DAY_WIN, max);
  if (u.allowed === false || max <= 0) {
    await typing.stop();
    return sendMessage(env, chatId, `⚠️ ${TUTOR_BOT_MSG.photo_quota}`, { reply_markup: await kb(env, uid, [[{ t: "⭐ پرمیوم (سهمیه بیشتر)", a: "pm" }]]) });
  }
  const g = await rateHit(env, `ai:all:d${day}`, TEHRAN_DAY_WIN, aiLimits(env).global);
  if (g.allowed === false) return fail(AI_MSG.ai_quota);
  const sys = TC_PHOTO_SYS + (reveal ? TC_PHOTO_REVEAL : "") + "\n\n" + TUTOR_BOT_ID + "\n\n" + AI_GUARD_SYS;
  let r;
  try {
    const sig = fetchTimeoutSignal(25000);
    r = await geminiFetch(env, proGeminiUrl(env, proGeminiModel(env)), {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": proGeminiKey(env) },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: sys + MT_RULE }] }, contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: b64 } }, { text: reveal ? "راه‌حل کامل" : "کمکم کن" }] }],
        generationConfig: { maxOutputTokens: 1024, temperature: 0.4, thinkingConfig: { thinkingBudget: 0 } } }),
      ...(sig ? { signal: sig } : {}),
    });
  } catch {
    return fail(AI_MSG.ai_unavailable);
  }
  if (!r.ok) return fail(aiErrorText(await geminiErrorCode(r)));
  const j = await r.json().catch(() => null);
  const answer = cleanAiText(brandSafe(aiGuardOutput((j?.candidates?.[0]?.content?.parts || []).map((p) => p?.text || "").join(""), sys)));
  await typing.stop();
  if (!answer) return sendMessage(env, chatId, `⚠️ ${AI_MSG.ai_unavailable}`);
  await aiqPut(io, key, answer, guard).catch(() => null);
  return sendMessage(env, chatId, answer, { reply_markup: await rows() });
}
function tutorBotPickPhoto(photos) {
  const list = (Array.isArray(photos) ? photos : []).filter((p) => p && p.file_id);
  const fit = list.filter((p) => !p.file_size || p.file_size <= TUTOR_PHOTO_MAX);
  return (fit[fit.length - 1] || list[0] || {}).file_id || null;
}
