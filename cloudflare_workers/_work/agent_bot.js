// ============================================================================
// Caspier agent · bot side
// ----------------------------------------------------------------------------
//  The ONE action registry is platform/caspier-server/worker/parts/65-agent.mjs (pasted into this bundle by build.py).
//  Here: the bot handler of every registry action (each one calls the existing bot functions — no business logic is
//  copied), the safety rails and the confirm flow.
//   • the caller is ALWAYS the server-verified Telegram account of the update (message.from.id / callback from.id);
//     no action takes a user id, so neither the model nor question text can point an action at another account
//   • owner actions only for ADMIN_OWNER_ID (else the first ADMIN_TELEGRAM_IDS), re-checked at run and at confirm time
//   • confirm-required actions (money, destructive, settings, owner) → «✅ تأیید» / «❌ لغو» with a signed (cbData, bound
//     to the user), single-use, 5-minute callback; the pending request lives in the user's own actor storage
//   • per-user rate limit (in-memory burst + a 10-minute window in actor storage; owner: 12 per hour)
//   • audit: every run / denial / confirm / cancel → a log line + the user's own ring (actor storage) and, for owner,
//     money, destructive and denied ones, the shared ring casper_kv["agent_audit"] (no new SQL)
//   • maintenance: the update gate (mtGateUpdate) runs before any of this, so non-owners never reach an action
// ============================================================================
const AGB_CONFIRM_MS = 5 * 60_000;
const AGB_RATE = { student: { n: 30, win: 10 * 60_000 }, owner: { n: 12, win: 60 * 60_000 } };
const AGB_MSG = {
  denied: "⛔️ این کار فقط از حساب مالک کاسپیر انجام می‌شود.",
  rate: "⏳ کمی آهسته‌تر؛ چند دقیقه بعد دوباره بخواه.",
  expired: "این درخواست منقضی شده؛ دوباره بخواه.",
  cancelled: "❌ لغو شد. کاری انجام نشد.",
  confirmed: "✅ تأیید شد.",
  ask: "انجامش بدم؟",
  no_access: "این بخش بعد از فعال شدن دسترسی‌ات باز می‌شود. وضعیت پرونده: /status",
};
const AGB_KIND_ICON = { money: "⭐", destructive: "⚠️", settings: "⚙️", admin: "🛠", write: "✍️" };

function agbIsOwner(env, uid) {
  return agrIsOwner(env, uid);
}
// the tool declarations / product map the model sees for THIS caller (owner tools never reach a student's prompt)
function agbToolDecls(env, uid) {
  return agrToolDecls(agbIsOwner(env, uid));
}
function agbSystem(env, uid, text) {
  const owner = agbIsOwner(env, uid);
  return AGR_SYS + (agrNeedsMap(text) ? `\n\n${agrProductMap(owner)}` : "") + (owner ? "\nاین گفتگو با مالک کاسپیر است؛ ابزار admin فقط برای او فعال است و همیشه تأیید می‌خواهد." : "");
}

async function agbAudit(env, uid, id, outcome, extra = {}) {
  const action = AGR_BY_ID.get(id);
  const rec = { at: new Date().toISOString(), uid: String(uid), a: String(id).slice(0, 40), o: outcome, ...extra };
  try {
    console.log(JSON.stringify({ evt: "agent_action", ...rec }));
  } catch {}
  try {
    const st = ustore(env, uid);
    const l = await st.get("aud").catch(() => null);
    await st.put("aud", [...(Array.isArray(l) ? l : []), rec].slice(-40));
  } catch {}
  const shared = outcome === "denied" || (action && (action.perm === "owner" || action.kind === "money" || action.kind === "destructive"));
  if (!shared) return rec;
  try {
    const raw = await kvGet(env, "agent_audit");
    let l = [];
    try {
      l = JSON.parse(raw || "[]");
    } catch {}
    await kvSet(env, "agent_audit", JSON.stringify([...(Array.isArray(l) ? l : []), rec].slice(-200)));
  } catch {}
  return rec;
}

async function agbRateOk(env, uid, owner) {
  if (limited(`agent:${uid}`, 10)) return false;
  const cfg = owner ? AGB_RATE.owner : AGB_RATE.student;
  const st = ustore(env, uid);
  const now = Date.now();
  const r = (await st.get("arl").catch(() => null)) || {};
  const fresh = !r.t || now - r.t > cfg.win;
  const n = fresh ? 1 : (r.n | 0) + 1;
  await st.put("arl", { t: fresh ? now : r.t, n }).catch(() => {});
  return n <= cfg.n;
}

function agbParamsFa(action, p) {
  const parts = [];
  for (const k of action.params) {
    if (p[k] === undefined) continue;
    let v = p[k];
    if (k === "subject") v = v === "auto" ? "خودکار" : LEARN_SUBJECTS[v] || v;
    else if (k === "screen") v = AGR_SCREENS[v]?.fa || v;
    else if (k === "hours") v = `${fa(v)} ساعت`;
    else if (k === "weekday") v = v === "none" ? "بدون روز استراحت" : KP_WEEK_FA[PLANNER_BOT_WD[v]];
    else if (k === "grade") v = LM_GRADES[v] || v;
    else if (k === "stream") v = LM_STREAMS[v] || v;
    else if (k === "goal") v = LM_TARGETS[v] || v;
    else if (k === "style") v = LM_STYLES[v] || v;
    else if (k === "pace") v = LM_PACES[v] || v;
    else if (k === "state") v = v === "on" ? "روشن" : "خاموش";
    else if (k === "mode") v = { auto: "خودکار", lite: "سبک", full: "کامل" }[v] || v;
    else if (typeof v === "number") v = fa(v);
    else v = `«${String(v).slice(0, 300)}»`;
    parts.push(`${AGR_PARAMS[k].d}: ${v}`);
  }
  return parts.length ? `\n${parts.join("\n")}` : "";
}

// Run one registry action for the caller. source: model | nav | button | confirm
async function agbRun(env, ctx, chatId, uid, row, id, params = {}, opts = {}) {
  uid = String(uid);
  const action = AGR_BY_ID.get(id);
  if (!action) return null;
  const owner = agbIsOwner(env, uid);
  if (opts.denied || !agrAllowed(action, owner)) {
    await agbAudit(env, uid, id, "denied", { src: opts.source || "" });
    return sendMessage(env, chatId, AGB_MSG.denied);
  }
  const p = agrValidate(action, params);
  if (!opts.confirmed && !(await agbRateOk(env, uid, action.perm === "owner"))) {
    await agbAudit(env, uid, id, "rate");
    return sendMessage(env, chatId, AGB_MSG.rate);
  }
  if (action.confirm && !opts.confirmed) {
    const n = b64u(crypto.getRandomValues(new Uint8Array(6)));
    await ustore(env, uid).put("agc", { n, a: id, p, exp: Date.now() + AGB_CONFIRM_MS });
    await agbAudit(env, uid, id, "ask", { src: opts.source || "" });
    const icon = AGB_KIND_ICON[action.kind] || "🔸";
    const note = action.kind === "money" && id === "premium.buy" ? "\n(پرداخت را خود تلگرام هم جداگانه از تو می‌پرسد.)" : "";
    return sendMessage(env, chatId, `${icon} ${action.fa}${agbParamsFa(action, p)}${note}\n\n${AGB_MSG.ask}`, {
      reply_markup: await kb(env, uid, [[{ t: "✅ تأیید", a: "ag", g: n }, { t: "❌ لغو", a: "an", g: n }]]),
    });
  }
  const h = AGB_H[id];
  if (!h) return null;
  const c = { env, ctx, chatId, uid, row, owner, message: opts.message || null };
  try {
    const out = await h(c, p);
    await agbAudit(env, uid, id, "ok", { src: opts.source || "" });
    return out;
  } catch (e) {
    await agbAudit(env, uid, id, "error", { err: String(e?.message || e).slice(0, 80) });
    return sendMessage(env, chatId, PRO_MSG.busy);
  }
}

// Batch mode permits only non-financial, non-destructive read/navigation/write/settings actions; the whole set is previewed and confirmed once.
async function agbRunBatch(env, ctx, chatId, uid, row, calls, opts = {}) {
  uid = String(uid);
  if (!Array.isArray(calls) || calls.length < 2 || calls.length > 4) return sendMessage(env, chatId, "این مجموعه قابل تأیید امن نیست؛ هیچ کاری انجام نشد.");
  const items = [], seen = new Set();
  for (const call of calls) {
    const id = call?.name === "agent" ? call.args?.id : null, action = AGR_BY_ID.get(id);
    if (!action || call.args?.denied || seen.has(id) || !["read", "nav", "write", "settings"].includes(action.kind) || !AGB_H[id]) {
      return sendMessage(env, chatId, "مجموعه شامل مورد نامعتبر، تکراری یا غیرقابل‌اجرای گروهی است؛ هیچ کاری انجام نشد.");
    }
    seen.add(id); items.push({ a: action, p: agrValidate(action, call.args?.params || {}) });
  }
  if (!items.every((x) => agrAllowed(x.a, agbIsOwner(env, uid)))) return sendMessage(env, chatId, AGB_MSG.denied);
  if (!(await agbRateOk(env, uid, agbIsOwner(env, uid)))) return sendMessage(env, chatId, AGB_MSG.rate);
  const n = b64u(crypto.getRandomValues(new Uint8Array(6)));
  await ustore(env, uid).put("agc", { n, b: items.map((x) => ({ a: x.a.id, p: x.p })), exp: Date.now() + AGB_CONFIRM_MS });
  const preview = items.map((x, i) => `${i + 1}. ${x.a.fa}${agbParamsFa(x.a, x.p)}`).join("\n");
  await Promise.all(items.map((x) => agbAudit(env, uid, x.a.id, "ask", { src: "batch" })));
  return sendMessage(env, chatId, `پیش‌نمایش مجموعه (به ترتیب):\n${preview}\n\n${AGB_MSG.ask}`, { reply_markup: await kb(env, uid, [[{ t: "✅ تأیید همه", a: "ag", g: n }, { t: "❌ لغو", a: "an", g: n }]]) });
}

// «✅ تأیید» / «❌ لغو» (x.ag.<nonce>.<sig> / x.an.<nonce>.<sig>) — the signature already binds the button to this user
async function agbConfirmCallback(env, ctx, cb, p, chatId, mid, uid) {
  const st = ustore(env, uid);
  const pend = await st.get("agc").catch(() => null);
  if (!pend || pend.n !== p.arg || !(pend.exp > Date.now())) {
    await answerCallback(env, cb.id, AGB_MSG.expired, true);
    if (mid) await showView(env, chatId, mid, AGB_MSG.expired, null).catch(() => null);
    return null;
  }
  await st.del("agc").catch(() => {}); // single use
  if (p.action === "an") {
    await answerCallback(env, cb.id, "لغو شد", false);
    if (Array.isArray(pend.b)) await Promise.all(pend.b.map((item) => agbAudit(env, uid, item.a, "cancel", { src: "batch" })));
    else if (pend.a) await agbAudit(env, uid, pend.a, "cancel");
    return showView(env, chatId, mid, AGB_MSG.cancelled, null);
  }
  if (Array.isArray(pend.b)) {
    await answerCallback(env, cb.id, "✅", false);
    const results = [];
    for (let i = 0; i < pend.b.length; i++) {
      const item = pend.b[i], action = AGR_BY_ID.get(item.a), ownerNow = agbIsOwner(env, uid);
      if (!action || !["read", "nav", "write", "settings"].includes(action.kind) || !agrAllowed(action, ownerNow)) {
        await agbAudit(env, uid, item.a, "denied", { src: "batch_confirm", index: i }); results.push(`⛔ مورد ${i + 1}: مجوز تغییر کرد؛ ادامه متوقف شد.`); break;
      }
      const access = await proAccess(env, uid);
      if (!access.ok && action.perm !== "owner") { results.push(`⛔ مورد ${i + 1}: دسترسی نیست؛ ادامه متوقف شد.`); break; }
      try {
        const out = await AGB_H[item.a]({ env, ctx, chatId, uid, row: access.row || null, owner: ownerNow, message: null }, agrValidate(action, item.p || {}));
        if (out === null || out === undefined) { results.push(`⚠️ مورد ${i + 1} پاسخ قابل‌تأیید نداد؛ ادامه متوقف شد.`); break; }
        results.push(`✅ ${i + 1}. ${action.fa}`); await agbAudit(env, uid, item.a, "ok", { src: "batch_confirm", index: i });
      } catch (e) {
        await agbAudit(env, uid, item.a, "error", { src: "batch_confirm", index: i, err: String(e?.message || e).slice(0, 80) });
        results.push(`⚠️ مورد ${i + 1} شکست خورد؛ ادامه متوقف شد.`); break;
      }
    }
    const completed = results.filter((x) => x.startsWith("✅")).length;
    return showView(env, chatId, mid, `${completed === pend.b.length ? "✅ مجموعه کامل شد." : `⚠️ اجرای ناقص: ${completed} از ${pend.b.length} مورد انجام شد.`}\n${results.join("\n")}`, null);
  }
  const action = AGR_BY_ID.get(pend.a);
  const owner = agbIsOwner(env, uid);
  if (!action || !agrAllowed(action, owner)) {
    await answerCallback(env, cb.id);
    return agbRun(env, ctx, chatId, uid, null, pend.a, {}, { denied: true, source: "confirm" });
  }
  // access is re-checked at confirm time (it may have been revoked in between); the owner keeps his admin tools
  const a = await proAccess(env, uid);
  if (!a.ok && action.perm !== "owner") {
    await answerCallback(env, cb.id, AGB_MSG.no_access, true);
    return null;
  }
  await answerCallback(env, cb.id, "✅", false);
  if (mid) await showView(env, chatId, mid, `${AGB_MSG.confirmed} ${action.fa}`, null).catch(() => null);
  return agbRun(env, ctx, chatId, uid, a.row || null, pend.a, pend.p || {}, { confirmed: true, source: "confirm" });
}

// x.ax.<registry index>.<sig>: a "next step" button for any parameterless registry action (still goes through agbRun)
async function agbButtonCallback(env, ctx, cb, p, chatId, mid, uid) {
  const action = AGR_ACTIONS[Number(p.arg)];
  await answerCallback(env, cb.id);
  if (!action || action.params.some((k) => k === "charge_id" || k === "text")) return null;
  const a = await proAccess(env, uid);
  if (!a.ok && action.perm !== "owner") return sendMessage(env, chatId, AGB_MSG.no_access);
  return agbRun(env, ctx, chatId, uid, a.row, action.id, {}, { source: "button" });
}
const agbBtn = (t, id) => ({ t, a: "ax", g: String(AGR_ACTIONS.findIndex((x) => x.id === id)) });

// ---------------------------------------------------------------------------- reuse helpers
// Run an existing bot command for the caller (the same router, gates and checks as if they typed it).
function agbCmd(c, text) {
  return handleUpdate(
    {
      update_id: 0,
      message: { message_id: 0, chat: { id: Number(c.chatId), type: "private" }, from: { id: Number(c.uid), first_name: String(c.row?.first_name || "") }, date: Math.floor(Date.now() / 1000), text },
    },
    c.env,
    c.ctx
  );
}
// a callback the existing handlers can take (no Telegram callback id → answerCallback does nothing)
const agbCb = (c) => ({ id: "", from: { id: Number(c.uid) }, message: { chat: { id: c.chatId } } });
async function agbOpenApp(c, screen, lead = "") {
  const plat = await platformUrl(c.env).catch(() => "");
  const s = AGR_SCREENS[screen] ? screen : "home";
  if (!plat) return sendMessage(c.env, c.chatId, "🎓 مینی‌اپ کاسپیر به‌زودی از همین‌جا باز می‌شود.");
  return sendMessage(c.env, c.chatId, lead || `📱 «${AGR_SCREENS[s].fa}» در مینی‌اپ کاسپیر:`, {
    reply_markup: { inline_keyboard: [[{ text: `📱 باز کردن «${AGR_SCREENS[s].fa}»`, web_app: { url: `${plat}/?go=${s}` } }]] },
  });
}
// real analytics + تراز / rank RANGE from this account's own learner state and mock results only (parts/66-rank.mjs, shared)
async function agbRankReport(env, userId) {
  const S = (await learnLoad(env, userId)).S;
  let mocks = [];
  try {
    const m = await lrpc(env, "exam_mock_list", { user_id: userId, limit: 20 });
    mocks = Array.isArray(m) ? m : [];
  } catch (e) {
    if (!rpcMissing(e)) throw e; // exams SQL not installed yet → analytics from the learner state only
  }
  return rkReport({ S, mocks, topics: LEARN_TOPICS, gpa: null, stream: lmProfile(S.personal).stream });
}
async function agbRank(c, kind) {
  const pu = await agbPu(c);
  if (!pu) return null;
  let r;
  try {
    r = await agbRankReport(c.env, pu.user_id);
  } catch (e) {
    if (rpcMissing(e)) return sendMessage(c.env, c.chatId, PRO_MSG.bank_off);
    throw e;
  }
  const plat = await platformUrl(c.env).catch(() => "");
  const btn = plat ? { reply_markup: { inline_keyboard: [[{ text: kind === "rank" ? "📱 جزئیات تخمین در مینی‌اپ" : "📱 تحلیل کامل در مینی‌اپ", web_app: { url: `${plat}/?go=rank` } }]] } } : {};
  return sendMessage(c.env, c.chatId, rkText(r, kind), btn);
}
async function agbPu(c) {
  const pu = await platformUser(c.env, c.uid);
  if (!pu.ok) {
    await sendMessage(c.env, c.chatId, pu.reason === "not_installed" ? PRO_MSG.bank_off : PRO_MSG.platform_off);
    return null;
  }
  return pu;
}
async function agbProfilePatch(c, patch, doneText) {
  const pu = await agbPu(c);
  if (!pu) return null;
  const p = await personalWrite(c.env, pu.user_id, (cur) => lmApplyPatch(cur, patch));
  if (!p) return sendMessage(c.env, c.chatId, PRO_MSG.busy);
  return sendMessage(c.env, c.chatId, doneText(p), { reply_markup: await kb(c.env, c.uid, [[agbBtn("⚙️ بقیهٔ تنظیمات", "settings.show")]]) });
}
async function agbLiteMode(c, mode) {
  const pu = await agbPu(c);
  if (!pu) return null;
  for (let i = 0; i < 4; i++) {
    const { version, S } = await learnLoad(c.env, pu.user_id);
    S.ui = S.ui && typeof S.ui === "object" ? S.ui : {};
    S.ui.gfx = { ...(S.ui.gfx && typeof S.ui.gfx === "object" ? S.ui.gfx : {}), pick: mode, pickAt: Date.now() };
    const r = await lrpc(c.env, "learn_state_put", { user_id: pu.user_id, state: S, expected_version: version });
    if (r && r.ok) {
      const fa0 = { auto: "خودکار", lite: "سبک (کم‌مصرف)", full: "کامل" }[mode];
      return sendMessage(c.env, c.chatId, `✅ حالت گرافیک مینی‌اپ: ${fa0}\nدفعهٔ بعد که مینی‌اپ را باز کنی اعمال می‌شود.`, {
        reply_markup: await kb(c.env, c.uid, [[agbBtn("⚙️ بقیهٔ تنظیمات", "settings.show")]]),
      });
    }
  }
  return sendMessage(c.env, c.chatId, PRO_MSG.busy);
}
async function agbKvList(env, key) {
  try {
    const l = JSON.parse((await kvGet(env, key)) || "[]");
    return Array.isArray(l) ? l : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------- one handler per registry action
const AGB_H = {
  // learn
  "learn.practice": (c, p) => proPracticeStart(c.env, c.chatId, null, c.uid, p.subject || "auto", p.topic_id && LEARN_TOPIC_BY_ID.has(p.topic_id) ? p.topic_id : null),
  "learn.exam_start": (c, p) =>
    proExamStart(c.env, c.chatId, null, c.uid, !p.subject || p.subject === "auto" ? "all" : p.subject, p.count || 10, p.topic_id && LEARN_TOPIC_BY_ID.has(p.topic_id) ? p.topic_id : null),
  "learn.exam_continue": async (c) => {
    const s = await ustore(c.env, c.uid).get("ex").catch(() => null);
    return s && s.id ? proExamRender(c.env, c.chatId, null, c.uid, s) : proExamMenu(c.env, c.chatId, null, c.uid);
  },
  "learn.exam_submit": (c) => proExamSubmit(c.env, c.chatId, null, c.uid),
  "learn.exam_results": async (c) => {
    const s = await ustore(c.env, c.uid).get("ex").catch(() => null);
    const pu = s && s.id ? await platformUser(c.env, c.uid) : null;
    const ex = pu && pu.ok ? await lrpc(c.env, "learn_exam_get", { user_id: pu.user_id, exam_id: s.id }).catch(() => null) : null;
    if (ex && ex.found && ex.submitted) return proExamSubmit(c.env, c.chatId, null, c.uid); // already graded → shows the result, grades nothing
    if (ex && ex.found) return sendMessage(c.env, c.chatId, "📝 آزمونت هنوز تحویل نشده.", { reply_markup: await kb(c.env, c.uid, [[{ t: "▶️ ادامهٔ آزمون", a: "er" }]]) });
    return agbOpenApp(c, "exam", "📊 کارنامهٔ همهٔ آزمون‌هایت در مینی‌اپ است:");
  },
  "learn.analytics": (c) => agbRank(c, "analysis"),
  "learn.rank": (c) => agbRank(c, "rank"),
  "learn.progress": (c) => proProgress(c.env, c.chatId, null, c.uid),
  "learn.mistakes": (c) => tutorBotMistakes(c.env, c.chatId, null, c.uid),
  "learn.solution": async (c) => {
    // the newest open mistake → its worked solution («گام ۱: …» lines inside explanation, see agrSolutionSteps)
    const pu = await agbPu(c);
    if (!pu) return null;
    const S = await learnLoad(c.env, pu.user_id).then((r) => r.S).catch(() => null);
    const last = Object.entries((S && S.misses) || {}).filter(([, m]) => m && !m.resolved && m.sampleId).sort((a, b) => (b[1].lastAt || 0) - (a[1].lastAt || 0))[0];
    const rows = last ? await lrpc(c.env, "learn_questions_get", { ids: [last[1].sampleId] }).catch(() => null) : null;
    const q = Array.isArray(rows) ? rows[0] : null;
    if (!q) return sendMessage(c.env, c.chatId, "📒 اشتباه بازی برای نمایش راه‌حل نداری. یک تمرین بزن تا دفترت پر شود.", { reply_markup: await kb(c.env, c.uid, [[{ t: "🎯 تمرین", a: "ps", g: "auto" }]]) });
    const sol = agrSolutionSteps(q.explanation);
    const steps = sol.steps.map((x, i) => `${tcFa(i + 1)}) ${x}`).join("\n");
    const text = `🧩 راه‌حل گام‌به‌گام · «${last[0]}»\n\n${String(q.stem).slice(0, 600)}\n\n✅ جواب: ${LEARN_LETTERS[q.correct_index] || ""}\n${sol.summary}` +
      (steps ? `\n\n${steps}` : "") + (q.why_tempting ? `\n\n⚠️ تله‌ها: ${String(q.why_tempting).slice(0, 500)}` : "");
    return sendMessage(c.env, c.chatId, text.slice(0, 3900), { reply_markup: await kb(c.env, c.uid, [[agbBtn("📒 مرور اشتباه‌ها", "learn.mistakes")]]) });
  },
  "learn.week_plan": (c) => tutorBotPlan(c.env, c.chatId, null, c.uid),
  "learn.today_plan": (c) => coachTodayPlan(c.env, c.ctx, c.chatId, null, c.uid),
  "learn.medals": (c) => agbCmd(c, "/medals"),
  // Konkur study planner (planner_bot.js + the shared planner_core.js)
  "calm.mood": (c) => wbbMoodAsk(c.env, c.chatId, null, c.uid),
  "calm.breathe": (c) => wbbMenu(c.env, c.chatId, null, c.uid),
  "calm.skills": (c) => wbbMenu(c.env, c.chatId, null, c.uid),
  "calm.report": (c) => wbbReport(c.env, c.chatId, null, c.uid),
  "calm.calendar": (c) => wbbCalendar(c.env, c.chatId, c.uid, null),
  "calm.goal": (c) => wbbGoal(c.env, c.chatId, c.uid, ""),
  "plan.today": (c) => plannerBotShow(c.env, c.chatId, c.uid, "today"),
  "plan.week": (c) => plannerBotShow(c.env, c.chatId, c.uid, "week"),
  "plan.make": (c, p) => plannerBotApply(c.env, c.chatId, c.uid, plannerBotPatch(p, { on: true, restart: true }), "✅ برنامهٔ کنکورت ساخته شد."),
  "plan.adjust": async (c, p) =>
    p.hours || p.exam_date || p.weekday
      ? plannerBotApply(c.env, c.chatId, c.uid, plannerBotPatch(p), "✅ برنامه به‌روز شد.")
      : sendMessage(c.env, c.chatId, "⚙️ بگو چه چیزی عوض شود؛ مثلاً «روزی ۵ ساعت»، «کنکور ۱۴۰۶/۰۴/۱۰» یا «جمعه‌ها استراحت».", { reply_markup: await kb(c.env, c.uid, [[agbBtn("📱 برنامه‌ریز در مینی‌اپ", "plan.today")]]) }),
  "plan.catchup": (c) => plannerBotApply(c.env, c.chatId, c.uid, { skip: true }, "😌 اشکالی ندارد؛ امروز را جبرانی چیدم و باقی برنامه آرام تنظیم شد."),
  "plan.stop": (c) => plannerBotApply(c.env, c.chatId, c.uid, { on: false }, ""),
  // profile («پروندهٔ من»)
  "profile.show": async (c) => {
    const pu = await agbPu(c);
    if (!pu) return null;
    const sum = await personalSummary(c.env, pu.user_id, null).catch(() => "");
    return sendMessage(c.env, c.chatId, `🗂 پروندهٔ من\n\n${sum || "هنوز پایه و رشته‌ات را نگفته‌ای."}`, {
      reply_markup: await kb(c.env, c.uid, [[sum ? agbBtn("⚙️ تنظیمات", "settings.show") : { t: "🗂 پایه و رشته", a: "ob" }]]),
    });
  },
  "profile.onboarding": (c) => personalOnboardStart(c.env, c.chatId, null, c.uid),
  "profile.set_class": (c, p) =>
    p.grade && p.stream ? agbProfilePatch(c, { grade: p.grade, stream: p.stream }, (x) => `✅ ${lmLabel({ ...x, target: null })}`) : personalOnboardStart(c.env, c.chatId, null, c.uid),
  "profile.set_goal": (c, p) => (p.goal ? personalOnboardTarget(c.env, c.chatId, null, c.uid, p.goal, c.ctx) : personalOnboardStart(c.env, c.chatId, null, c.uid)),
  "profile.status": (c) => agbCmd(c, "/status"),
  "profile.invite": (c) => agbCmd(c, "/invite"),
  "profile.notes": (c) => agbCmd(c, "/notes"),
  "profile.memory": (c) => agbCmd(c, "/memory"),
  // settings
  "settings.show": async (c) => {
    const pu = await platformUser(c.env, c.uid);
    const cur = pu.ok ? await personalRead(c.env, pu.user_id).catch(() => null) : null;
    const pr = (cur && cur.profile && cur.profile.prefs) || {};
    const text =
      "⚙️ تنظیمات کاسپیر\n\n" +
      `• سبک توضیح: ${LM_STYLES[pr.style] || "خودکار"}\n• سرعت: ${LM_PACES[pr.pace] || "خودکار"}\n` +
      "• مربی و یادآوری‌ها، گزارش هفتگی، حالت سبک مینی‌اپ\n\n" +
      "هر کدام را با یک جمله عوض کن؛ مثلاً «توضیح‌ها ساده‌تر باشه» یا «یادآوری‌ها رو ۳ روز قطع کن». تم، فونت، صدا و لرزش در تنظیمات مینی‌اپ است.";
    const plat = await platformUrl(c.env).catch(() => "");
    return sendMessage(c.env, c.chatId, text, {
      reply_markup: await kb(c.env, c.uid, [[{ t: "🧭 مربی و یادآوری‌ها", a: "cs" }], plat ? [{ t: "📱 تنظیمات مینی‌اپ", web: `${plat}/?go=settings` }] : []]),
    });
  },
  "settings.coach": (c) => coachOpen(c.env, c.ctx, c.chatId, null, c.uid),
  "settings.coach_pause": async (c, p) => {
    if (!coachAllowed(c.env, c.uid)) return sendMessage(c.env, c.chatId, COACH_SOON);
    const days = p.days || 3;
    const row = await coachSave(c.env, c.uid, { pause_days: days });
    return row ? coachSettings(c.env, c.chatId, null, c.uid, row, `⏸ ${fa(days)} روز پیامی از مربی نمی‌گیری.\n\n`) : sendMessage(c.env, c.chatId, COACH_SOON);
  },
  "settings.coach_resume": async (c) => {
    if (!coachAllowed(c.env, c.uid)) return sendMessage(c.env, c.chatId, COACH_SOON);
    const g = await coachGet(c.env, c.uid);
    if (!g.row) return coachOpen(c.env, c.ctx, c.chatId, null, c.uid);
    const row = await coachSave(c.env, c.uid, g.row.onboarded ? { resume: true } : { resume: true, onboarded: true });
    return row ? coachSettings(c.env, c.chatId, null, c.uid, row, "🔔 مربی دوباره فعال شد.\n\n") : sendMessage(c.env, c.chatId, COACH_SOON);
  },
  "settings.coach_stop": (c) => coachStopFromText(c.env, c.ctx, c.chatId, c.uid),
  "settings.weekly_report": async (c, p) => {
    if (p.state) await exwSet(c.env, c.uid, p.state === "off");
    return exwCommand(c.env, c.chatId, c.uid);
  },
  "settings.explain_style": (c, p) =>
    p.style ? agbProfilePatch(c, { prefs: { style: p.style } }, () => `✅ سبک توضیح: ${LM_STYLES[p.style]}`) : AGB_H["settings.show"](c),
  "settings.pace": (c, p) => (p.pace ? agbProfilePatch(c, { prefs: { pace: p.pace } }, () => `✅ سرعت درس: ${LM_PACES[p.pace]}`) : AGB_H["settings.show"](c)),
  "settings.lite_mode": (c, p) => agbLiteMode(c, p.mode || "lite"),
  "settings.appearance": (c) => agbOpenApp(c, "settings", "🎨 تم، رنگ، فونت، اندازهٔ متن، صدا و لرزش در تنظیمات مینی‌اپ است:"),
  "settings.voice_replies": (c, p) => vrSetPref(c.env, c.chatId, c.uid, p.state !== "off"),
  "settings.tour_reset": (c) => agbOpenApp(c, "tour", "🧭 راهنمای صفحه‌ها از اول نشانت داده می‌شود:"),
  "settings.delete_account": (c) => agbCmd(c, "/deleteme"), // the existing flow asks once more («🗑 بله…») before anything is erased
  // chat modes (the tutor's own switch; counselor crisis behaviour is untouched)
  "chat.tutor": (c) => tutorBotCallback(c.env, c.ctx, agbCb(c), { action: "tm", arg: "s" }, c.chatId, null, c.uid),
  "chat.counselor": (c) => tutorBotCallback(c.env, c.ctx, agbCb(c), { action: "tm", arg: "c" }, c.chatId, null, c.uid),
  "chat.assistant": (c) => tutorBotCallback(c.env, c.ctx, agbCb(c), { action: "tm", arg: "" }, c.chatId, null, c.uid),
  "chat.voice_reply": (c, p) => vrReply(c.env, c.ctx, c.chatId, c.uid, c.row, p.text || "", { message: c.message }),
  // reactions (reactions.js): the student asked for a reaction — on their message, or the one they replied to; named emoji or a fitting one
  "reactions.react": async (c, p) => {
    if (!c.message) return null;
    const r = await rxDoRequest(c.env, c.chatId, c.uid, c.message, p, { clearCurrent: true });
    return r ? { ok: true, reaction: r.e, message_id: r.target } : null;
  },
  "chat.ask": (c) => sendMessage(c.env, c.chatId, "🤖 سؤالت را همین‌جا بنویس (یا پیام صوتی بفرست)؛ دستیار هوشمند کاسپیر جواب می‌دهد."),
  // premium (never pushed: buy runs only on the student's request and after confirm; Telegram confirms the payment itself)
  "premium.status": async (c) => {
    const st = await lrpc(c.env, "caspier_premium_status", { tg_id: String(c.uid) }).catch(() => null);
    const on = !!(st && st.active);
    const until = on && st.until ? new Date(st.until).toLocaleDateString("fa-IR-u-ca-persian", { month: "long", day: "numeric", timeZone: "Asia/Tehran" }) : "";
    const text = on ? `⭐ پرمیومت فعاله${until ? ` (تا ${until})` : ""}.` : `⭐ پرمیوم فعال نیست.${st && st.trial_granted ? "" : "\n🎁 دورهٔ آزمایشی رایگانت هنوز استفاده نشده."}`;
    return sendMessage(c.env, c.chatId, text, on ? { reply_markup: await kb(c.env, c.uid, [[agbBtn("📈 پیشرفت من", "learn.progress")]]) } : {});
  },
  "premium.buy": (c) => sendPremiumInvoice(c.env, c.chatId, c.uid),
  "premium.trial": async (c) => {
    const acc = await premiumAccess(c.env, c.uid);
    if (!acc.ok) return sendMessage(c.env, c.chatId, PREMIUM_DENY_TEXT);
    const r = await lrpc(c.env, "caspier_premium_grant_trial", { tg_id: String(c.uid) }).catch(() => null);
    await clearPremiumCache(c.env, c.uid);
    if (r && r.granted) return sendMessage(c.env, c.chatId, `🎁 دورهٔ آزمایشی پرمیوم${r.days ? ` ${fa(r.days)} روزه` : ""} فعال شد.`, { reply_markup: await kb(c.env, c.uid, [[{ t: "🎯 یک سؤال تمرینی", a: "ps", g: "auto" }]]) });
    return sendMessage(c.env, c.chatId, r ? "دورهٔ آزمایشی رایگان یک‌بار است و قبلاً برای حسابت فعال شده." : PRO_MSG.busy);
  },
  // help, legal, support
  "help.guide": (c) => agbCmd(c, "/help"),
  "help.tour": (c) => agbOpenApp(c, "tour", "🧭 تور راهنمای مینی‌اپ:"),
  "help.support": (c, p) => (p.text ? handleBotSupportRelay(c.env, c.chatId, c.row || {}, p.text, c.ctx) : agbCmd(c, "/support")),
  "help.paysupport": (c) => agbCmd(c, "/paysupport"),
  "help.refund_request": async (c, p) => {
    const l = await agbKvList(c.env, "agent_refunds");
    await kvSet(c.env, "agent_refunds", JSON.stringify([...l, { at: new Date().toISOString(), uid: c.uid, text: p.text || "" }].slice(-100))).catch(() => null);
    return agbCmd(c, "/paysupport"); // notifies the team (the same path as /paysupport)
  },
  "help.terms": (c) => agbCmd(c, "/terms"),
  "help.privacy": (c) => agbCmd(c, "/privacy"),
  "help.rules": (c) => agbCmd(c, "/rules"),
  "help.feedback": (c) => agbCmd(c, "/feedback"),
  "help.channel": (c) => agbCmd(c, "/channel"),
  "help.site": (c) => agbCmd(c, "/site"),
  // app / navigation
  "app.open": (c, p) => agbOpenApp(c, p.screen || "home"),
  "app.menu": (c) => proHome(c.env, c.chatId, null, c.uid, String(c.row?.first_name || ""), c.ctx),
  "app.voice_start": (c) => agbOpenApp(c, "voice", "🎙 گفتگوی صوتی زنده با کاسپیر (میکروفون را مینی‌اپ می‌پرسد):"),
  "app.download": (c) => agbCmd(c, "/app"),
  // owner only (every one of these was confirmed first)
  "admin.stats": async (c) => {
    const [all, ver, acc, mt] = await Promise.all([
      dbCount(c.env, "telegram_user_id=not.is.null").catch(() => null),
      dbCount(c.env, "status=eq.verified").catch(() => null),
      dbCount(c.env, "app_access_granted=eq.true").catch(() => null),
      mtState(c.env).catch(() => null),
    ]);
    const n = (x) => (x === null ? "—" : fa(x));
    return sendMessage(c.env, c.chatId, `📊 خلاصهٔ کاسپیر\n\n👥 اعضا: ${n(all)}\n✅ تأییدشده: ${n(ver)}\n🎓 دسترسی پلتفرم: ${n(acc)}\n🛠 حالت به‌روزرسانی: ${mt && mt.on ? "روشن" : "خاموش"}\n\nجزئیات بیشتر: /panel`);
  },
  "admin.maintenance_on": async (c, p) => {
    const rec = await mtToggle(c.env, true, p.minutes || MT_DEFAULT_MIN, c.uid, Date.now());
    return sendMessage(c.env, c.chatId, rec ? `🛠 حالت به‌روزرسانی روشن شد (${fa(p.minutes || MT_DEFAULT_MIN)} دقیقه).` : "⚠️ ذخیره نشد؛ دوباره بزن.", rec ? { reply_markup: mtKeyboard() } : {});
  },
  "admin.maintenance_off": async (c) => {
    const rec = await mtToggle(c.env, false, 0, c.uid, Date.now());
    return sendMessage(c.env, c.chatId, rec ? "✅ حالت به‌روزرسانی خاموش شد." : "⚠️ ذخیره نشد؛ دوباره بزن.");
  },
  "admin.broadcast_draft": async (c, p) => {
    if (!p.text) return sendMessage(c.env, c.chatId, "متن پیام همگانی را بنویس تا پیش‌نویسش را بسازم.");
    await kvSet(c.env, "agent_bc_draft", JSON.stringify({ text: p.text, by: c.uid, at: new Date().toISOString() }));
    return sendMessage(c.env, c.chatId, `📝 پیش‌نویس پیام همگانی ذخیره شد (هنوز برای کسی فرستاده نشده):\n\n${p.text}\n\nارسال فقط از میز مدیریت و با تأیید خودت: /panel`);
  },
  "admin.refund_queue": async (c) => {
    const l = (await agbKvList(c.env, "agent_refunds")).slice(-10).reverse();
    if (!l.length) return sendMessage(c.env, c.chatId, "↩️ درخواست بازگشت وجهی در صف نیست.");
    return sendMessage(c.env, c.chatId, `↩️ آخرین درخواست‌های بازگشت وجه:\n\n${l.map((r) => `• ${r.uid} — ${String(r.at).slice(0, 10)}${r.text ? `: ${String(r.text).slice(0, 80)}` : ""}`).join("\n")}\n\nتأیید: «بازگشت وجه <charge_id> رو تأیید کن» یا /refund <charge_id>`);
  },
  "admin.refund_approve": (c, p) => (p.charge_id ? agbCmd(c, `/refund ${p.charge_id}`) : sendMessage(c.env, c.chatId, "شناسهٔ پرداخت (charge_id) را بگو.")),
  "admin.panel": (c) => agbCmd(c, "/panel"),
  "admin.tools": (c) => sendMessage(c.env, c.chatId, "🛠 ابزارهای مدیر:\n/selftest · /coachadmin · /feedbacks · /reports · /captcha · /maintenance"),
};
const AGB_ACTION_CODES = new Set(["ag", "an", "ax"]);
