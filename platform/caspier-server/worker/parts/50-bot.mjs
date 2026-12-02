/* The Telegram bot: sign-in by number matching, approval queue, admin console, and the consultant who works on the student's panel.
   Everything is reached by one webhook (POST /api/telegram/webhook). State lives in the database (tg_links.state), never in the isolate.

   Callback data (≤ 64 bytes each):  m:<menu>  t:tog|del:<id8>:<page> · t:pg:<n> · t:add  g:<min>|custom  e:set|clear  c:<0-3>  a:y|n  x:out|phone|forget|unlink|del|delyes
                                      l:<nonce>:<n>  (sign-in number)   ad:home|stats|set|find|q:<p|a|r|s>:<page>|i:<uuid>|d:<a|r|s>:<uuid>|sm:<mode>|ai:<0|1>
                                       ad:bc|bca:<preset>|bcf|bcl|bco|bcs|bcg|bcy|bct|bce|bcx|bcp|bcr:<job-uuid>  (broadcasts, see 47-broadcast.mjs) · x:mute|unmute */
const BOT_PAGE = 8, BOT_ADMIN_PAGE = 5, BOT_STATE_TTL = 15 * 60000;
const ADMIN_STATUS = { p: 'pending', a: 'approved', r: 'rejected', s: 'suspended' };
const ACTION_RE = /<<\s*ACTION\s+(\{[^<>]{0,400}\})\s*>>/;
const ACTION_STRIP = /<<\s*ACTION[^<>]*(?:>>|$)/g;               /* every marker-looking leftover (invalid, repeated, cut off) is removed from what the student reads */

function createBot(deps) {
  const { fetchImpl, log, sleep, aiRun, settings, setSetting } = deps;
  const call = (env, method, payload) => tgCall(env, fetchImpl, sleep, method, payload);

  /* ------------------------------------------------------------------ sending */
  async function send(x, chatId, text, markup) {
    const parts = splitText(text); let last = { ok: true };
    for (let i = 0; i < parts.length; i++) {
      const body = { chat_id: chatId, text: parts[i], parse_mode: 'HTML', disable_web_page_preview: true };
      if (i === parts.length - 1 && markup) body.reply_markup = markup;
      last = await call(x.env, 'sendMessage', body);
      if (!last.ok) { if (last.code === 403) await x.db.rpc('tg_mark_blocked', { tg_id: chatId }).catch(() => null); break; }
    }
    return last;
  }
  /* answer in place when the person pressed a button, otherwise send a new message */
  async function reply(x, text, markup) {
    if (x.cb && x.cb.message && text.length <= TG_MAX_TEXT) {
      const r = await call(x.env, 'editMessageText', { chat_id: x.cb.message.chat.id, message_id: x.cb.message.message_id, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
      if (r.ok || /not modified/i.test(r.desc || '')) return r;
    }
    return send(x, x.chat, text, markup);
  }
  const typing = (x) => call(x.env, 'sendChatAction', { chat_id: x.chat, action: 'typing' });
  const toast = (x, text) => (x.cb ? call(x.env, 'answerCallbackQuery', { callback_query_id: x.cb.id, ...(text ? { text, show_alert: false } : {}) }) : null);
  const contactKb = () => ({ keyboard: [[{ text: T.shareBtn, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true });
  const hideKb = () => ({ remove_keyboard: true });

  /* ------------------------------------------------------------------ context helpers */
  const setState = (x, st) => x.db.rpc('tg_state_set', { tg_id: x.tg, state: st ? { ...st, t: x.now } : {} });
  const freshState = (x) => { const s = x.me && x.me.state; return s && s.k && x.now - (s.t || 0) < BOT_STATE_TTL ? s : null; };
  async function allow(x) {                                                    /* per-person flood guard: silent beyond the limit (one polite note) */
    const r = await x.db.rpc('rate_hit', { key: 'tg:' + x.tg, window_seconds: 60, limit: 30 });
    if (!r.allowed) { if (r.count === 31) await send(x, x.chat, T.slowDown); return false; }
    return true;
  }
  const loadPanel = async (x) => { const g = await x.db.rpc('panel_get', { user_id: x.me.user_id }); return { version: g.version, doc: isObj(g.doc) ? g.doc : {} }; };
  const broadcaster = createBroadcaster({ call, sleep, log });
  const BCON = createBroadcastConsole({ call, send, reply, toast, setState, log, loadPanelOf: async (x) => (await loadPanel(x)).doc });
  async function canUse(x) {
    const me = x.me;
    if (!me.user_id) { await welcome(x); return false; }
    const s = await settings(x.env, x.db);
    if (me.status === 'approved' || (me.status === 'pending' && s.mode === 'open')) return true;
    if (me.status === 'pending') await send(x, x.chat, T.stillPending(me.position));
    else if (me.status === 'rejected') await send(x, x.chat, T.rejected);
    else await send(x, x.chat, T.suspended);
    return false;
  }
  async function welcome(x) {
    const s = await settings(x.env, x.db);
    if (s.mode === 'closed') return send(x, x.chat, T.closed);
    return send(x, x.chat, T.welcomeNew(), contactKb());
  }

  /* ------------------------------------------------------------------ updates */
  async function handleUpdate(env, db, update, ex = {}) {
    const x = { env, db, origin: ex.origin || '', country: ex.country || '', now: Date.now(), sec: env.APP_SECRET, kick: ex.kick || null };
    try {
      if (update.callback_query) return await onCallback(x, update.callback_query);
      if (update.message) return await onMessage(x, update.message);
    } catch (e) {
      log('bot_error', { kind: e instanceof HttpError ? e.code : e instanceof DbError ? e.message : (e && e.name) || 'Error' });
      if (x.cb) await toast(x, T.oops); else if (x.chat) await send(x, x.chat, T.oops);
    }
  }

  async function touch(x, from) {
    return x.db.rpc('tg_touch', { tg_id: from.id, username: from.username || null, language: from.language_code || null });
  }

  async function onMessage(x, m) {
    if (!m.from || m.from.is_bot || !m.chat || m.chat.type !== 'private' || !Number.isSafeInteger(m.from.id)) return;
    x.tg = m.from.id; x.chat = m.chat.id;
    if (!(await allow(x))) return;
    x.me = await touch(x, m.from);
    if (m.contact) return onContact(x, m);
    const text = typeof m.text === 'string' ? m.text.slice(0, 2000) : '';
    if (!text) return send(x, x.chat, T.menuHint);
    const cmd = /^\/([A-Za-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    if (cmd) return onCommand(x, cmd[1].toLowerCase(), (cmd[2] || '').trim());
    return onText(x, text.trim());
  }

  async function onCallback(x, cb) {
    x.cb = cb;
    if (!cb.from || cb.from.is_bot || !cb.message || !cb.message.chat || cb.message.chat.type !== 'private' || typeof cb.data !== 'string' || cb.data.length > 64) { await toast(x); return; }
    x.tg = cb.from.id; x.chat = cb.message.chat.id;
    if (!(await allow(x))) { await toast(x); return; }
    x.me = await touch(x, cb.from);
    const d = cb.data, p = d.split(':');
    if (p[0] === 'l') return onLoginNumber(x, p[1], p[2]);
    if (p[0] === 'ad') { if (!(await adminGuard(x))) { await toast(x); return; } return onAdmin(x, p); }
    if (!(await canUse(x))) { await toast(x); return; }
    switch (p[0]) {
      case 'm': await toast(x); return onMenu(x, p[1]);
      case 't': return onTask(x, p);
      case 'g': return onGoal(x, p[1]);
      case 'e': return onExam(x, p[1]);
      case 'c': await toast(x); { const n = Number(p[1]); if (Number.isInteger(n) && T.chatStarters[n]) return consult(x, T.chatStarters[n]); } return;
      case 'a': return onAction(x, p[1]);
      case 'x': return onAccount(x, p[1]);
      default: await toast(x);
    }
  }

  /* ------------------------------------------------------------------ commands & free text */
  async function onCommand(x, name, arg) {
    if (freshState(x)) { await setState(x, null); x.me.state = {}; }
    if (name === 'start') return cmdStart(x, arg);
    if (name === 'whoami') return send(x, x.chat, T.whoami(x.tg));
    if (name === 'help') return send(x, x.chat, T.help);
    if (name === 'admin') { if (!(await adminGuard(x, true))) return; return adminHome(x); }
    if (!['menu', 'progress', 'tasks', 'plan', 'goal', 'exam', 'chat', 'account', 'app', 'forget', 'add', 'mute', 'unmute'].includes(name)) return send(x, x.chat, T.unknownCmd);
    if (!(await canUse(x))) return;
    switch (name) {
      case 'mute': case 'unmute': return onAccount(x, name);
      case 'menu': return showMenu(x);
      case 'progress': return showProgress(x);
      case 'tasks': return showTasks(x, 0);
      case 'plan': return showPlan(x);
      case 'goal': return showGoal(x);
      case 'exam': return showExam(x);
      case 'chat': return send(x, x.chat, T.chatIntro, kb(T.chatStarters.map((s, i) => [kbBtn(s, 'c:' + i)])));
      case 'account': return showAccount(x);
      case 'app': return send(x, x.chat, T.menuHint, kb([[kbWeb(T.openBtn, x.origin + '/')]]));
      case 'forget': await x.db.rpc('tg_chat_clear', { user_id: x.me.user_id }); return send(x, x.chat, T.forgotten);
      case 'add': return arg ? addTask(x, arg) : askTask(x);
    }
  }

  async function onText(x, text) {
    const st = freshState(x);
    if (st && st.k === 'find') { if (!(await adminGuard(x))) return; return adminFind(x, text); }
    if (st && (st.k === 'bc_text' || st.k === 'bc_filter')) { if (!(await adminGuard(x))) return; return BCON.onText(x, st, text); }
    if (!(await canUse(x))) return;
    if (st) {
      if (st.k === 'task_add') return addTask(x, text);
      if (st.k === 'goal') return setGoalFromText(x, text);
      if (st.k === 'exam') return setExamFromText(x, text);
    }
    return consult(x, text);
  }

  async function cmdStart(x, payload) {
    if (/^L[A-Za-z0-9_-]{16,40}$/.test(payload)) return loginStart(x, payload.slice(1));
    if (!x.me.user_id) return welcome(x);
    if (!(await canUse(x))) return;
    return showMenu(x);
  }

  /* ------------------------------------------------------------------ sign-in with number matching */
  async function loginStart(x, nonce) {
    const nh = await hmacHex(x.sec, 'tgnonce|' + nonce);
    const s = await settings(x.env, x.db);
    const r = await x.db.rpc('tg_challenge_attach', { nonce_hash: nh, tg_id: x.tg });
    if (!r.ok) return send(x, x.chat, r.reason === 'taken' ? T.loginTaken : T.loginGone);
    const cancel = () => x.db.rpc('tg_challenge_match', { nonce_hash: nh, tg_id: x.tg, number: 0 }).catch(() => null);
    if (!x.me.user_id && s.mode === 'closed') { await cancel(); return send(x, x.chat, T.closed); }
    if (x.me.user_id && x.me.status === 'suspended') { await cancel(); return send(x, x.chat, T.suspended); }
    const opts = new Set([r.number]);
    while (opts.size < 4) opts.add(10 + randomInt(90));
    const row = shuffle([...opts]).map((n) => kbBtn(fa(n), 'l:' + nonce + ':' + n));
    return send(x, x.chat, T.loginAsk(r.device, r.country || x.country, ago(x.now - Date.parse(r.created_at))), kb([row, [kbBtn(T.loginNo, 'l:' + nonce + ':0')]]));
  }
  async function onLoginNumber(x, nonce, numText) {
    const n = parseInt(numText, 10);
    if (!/^[A-Za-z0-9_-]{16,40}$/.test(nonce || '') || !Number.isInteger(n) || n < 0 || n > 99) { await toast(x); return; }
    const nh = await hmacHex(x.sec, 'tgnonce|' + nonce);
    const r = await x.db.rpc('tg_challenge_match', { nonce_hash: nh, tg_id: x.tg, number: n });
    await toast(x);
    if (r.ok && r.next === 'done') return reply(x, x.me.status === 'pending' ? T.loginDonePending : T.loginDone);
    if (r.ok) { await reply(x, T.loginAskContact); return send(x, x.chat, T.welcomeNew(), contactKb()); }
    if (n === 0 && r.reason === 'failed') return reply(x, T.cancelled);
    if (r.reason === 'failed') return reply(x, T.loginWrong);
    if (r.reason === 'suspended') return reply(x, T.suspended);
    if (r.reason === 'taken') return reply(x, T.loginTaken);
    return reply(x, T.loginGone);
  }

  /* ------------------------------------------------------------------ the shared number */
  async function onContact(x, m) {
    const c = m.contact;
    if (!c || c.user_id !== x.tg) return send(x, x.chat, T.contactWrong, hideKb());
    const ph = contactToPhone(c);
    if (!ph.ok) return send(x, x.chat, T.contactNotIran, hideKb());
    const s = await settings(x.env, x.db);
    const r = await x.db.rpc('tg_link_contact', { tg_id: x.tg, phone_hash: await hmacHex(x.sec, 'phone|' + ph.e164), phone_mask: ph.mask,
      new_status: s.mode === 'open' ? 'approved' : 'pending', allow_new: s.mode !== 'closed' });
    if (!r.ok) return send(x, x.chat, r.reason === 'closed' ? T.closed : T.oops, hideKb());
    await x.db.rpc('audit', { event: r.is_new ? 'tg_signup' : 'tg_linked', uid8: String(r.user_id).slice(0, 8), meta: { status: r.status, relinked: !!r.relinked } }).catch(() => null);
    x.me = { ...x.me, user_id: r.user_id, status: r.status, phone_mask: ph.mask, position: r.position };
    if (r.status === 'approved' || (r.status === 'pending' && s.mode === 'open')) {
      await send(x, x.chat, T.linkedApproved, hideKb());
      return showMenu(x);
    }
    if (r.status === 'pending') {
      await send(x, x.chat, T.linkedPending(r.position), hideKb());
      if (r.is_new) await notifyAdmins(x, { mask: ph.mask, username: x.me.username || '', position: r.position, id: r.user_id });
      return;
    }
    return send(x, x.chat, r.status === 'rejected' ? T.rejected : T.suspended, hideKb());
  }
  async function notifyAdmins(x, info) {
    let uname = ''; try { const u = await x.db.rpc('admin_user', { user_id: info.id }); uname = (u && u.username) || ''; } catch (e) { /* optional */ }
    const markup = kb([[kbBtn('✅ تأیید', 'ad:d:a:' + info.id), kbBtn('⛔ رد', 'ad:d:r:' + info.id)], [kbBtn('👤 جزئیات', 'ad:i:' + info.id)]]);
    for (const id of adminIds(x.env)) await send(x, id, T.adminNewUser({ mask: info.mask, username: uname }, info.position), markup);
  }

  /* ------------------------------------------------------------------ menu, progress, plan */
  async function showMenu(x) {
    const { doc } = await loadPanel(x);
    const name = doc.stats && doc.stats.name;
    const rows = [
      [kbBtn('📊 پیشرفت', 'm:progress'), kbBtn('✅ تسک‌ها', 'm:tasks')],
      [kbBtn('🎯 هدف روزانه', 'm:goal'), kbBtn('📅 تاریخ آزمون', 'm:exam')],
      [kbBtn('🧠 برنامهٔ امروز', 'm:plan'), kbBtn('💬 مشاوره', 'm:chat')],
      [kbWeb('🌐 ' + T.openBtn, x.origin + '/')],
      [kbBtn('👤 حساب', 'm:account')],
    ];
    return reply(x, T.menu(name) + '\n\n' + T.menuHint, kb(rows));
  }
  async function onMenu(x, which) {
    switch (which) {
      case 'home': return showMenu(x);
      case 'progress': return showProgress(x);
      case 'tasks': return showTasks(x, 0);
      case 'goal': return showGoal(x);
      case 'exam': return showExam(x);
      case 'plan': return showPlan(x);
      case 'account': return showAccount(x);
      case 'chat': return reply(x, T.chatIntro, kb(T.chatStarters.map((s, i) => [kbBtn(s, 'c:' + i)]).concat([[kbBtn('↩️ منو', 'm:home')]])));
    }
  }
  const backRow = [kbBtn('↩️ منو', 'm:home')];
  async function showProgress(x) {
    const { doc } = await loadPanel(x); const t = progressText(doc, x.now);
    return reply(x, t || T.noPanel, kb([[kbWeb('🌐 ' + T.openBtn, x.origin + '/')], backRow]));
  }
  async function showPlan(x) {
    const { doc } = await loadPanel(x); const t = planText(doc, x.now);
    return reply(x, t || T.noPanel, kb([[kbBtn('💬 با مشاور تنظیمش کن', 'c:3')], backRow]));
  }

  /* ------------------------------------------------------------------ tasks (the panel, by chat) */
  const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  async function showTasks(x, page) {
    const { doc } = await loadPanel(x); const list = sortedTasks(doc);
    if (!list.length) return reply(x, T.tasksEmpty, kb([[kbBtn('➕ تسک جدید', 't:add')], backRow]));
    const pages = Math.ceil(list.length / BOT_PAGE); page = Math.min(Math.max(0, page | 0), pages - 1);
    const rows = list.slice(page * BOT_PAGE, (page + 1) * BOT_PAGE).map((t) => [kbBtn((t.d ? '✅ ' : '⬜️ ') + short(t.t, 34), 't:tog:' + t.id.slice(0, 8) + ':' + page), kbBtn('🗑', 't:del:' + t.id.slice(0, 8) + ':' + page)]);
    if (pages > 1) rows.push([...(page > 0 ? [kbBtn('◀️', 't:pg:' + (page - 1))] : []), ...(page < pages - 1 ? [kbBtn('▶️', 't:pg:' + (page + 1))] : [])]);
    rows.push([kbBtn('➕ تسک جدید', 't:add')], backRow);
    return reply(x, T.tasksHead(list.filter((t) => !t.d).length, list.filter((t) => t.d).length), kb(rows));
  }
  const findTask = (doc, id8) => taskList(doc).find((t) => t.id.startsWith(id8));
  async function onTask(x, p) {
    const op = p[1];
    if (op === 'add') { await toast(x); return askTask(x); }
    if (op === 'pg') { await toast(x); return showTasks(x, parseInt(p[2], 10) || 0); }
    const id8 = String(p[2] || ''), page = parseInt(p[3], 10) || 0;
    if (!/^[0-9a-f]{8}$/.test(id8) || (op !== 'tog' && op !== 'del')) { await toast(x); return; }
    let gone = false;
    await panelUpdate(x.db, x.me.user_id, (doc) => {
      const t = findTask(doc, id8); if (!t) { gone = true; return doc; }
      const at = Math.max(x.now, t.at + 1);
      return mergePanel(doc, { tasks: { [t.id]: op === 'del' ? { t: '', d: 0, at, x: 1 } : { t: t.t, d: t.d ? 0 : 1, at } } }, x.now);
    });
    await toast(x, gone ? T.taskGone : undefined);
    return showTasks(x, page);
  }
  async function askTask(x) { await setState(x, { k: 'task_add' }); return send(x, x.chat, T.taskAsk); }
  async function addTask(x, raw) {
    const text = cleanText(raw, 600);
    if (!text) return send(x, x.chat, T.taskAsk);
    if (text.length > 140) return send(x, x.chat, T.taskTooLong);
    let full = false;
    await panelUpdate(x.db, x.me.user_id, (doc) => {
      if (taskList(doc).length >= PANEL_MAX_TASKS) { full = true; return doc; }
      return mergePanel(doc, { tasks: { [crypto.randomUUID()]: { t: text, d: 0, at: x.now } } }, x.now);
    });
    await setState(x, null);
    if (full) return send(x, x.chat, T.taskFull);
    await send(x, x.chat, T.taskAdded(text));
    return showTasks(x, 0);
  }

  /* ------------------------------------------------------------------ goal & exam date */
  async function showGoal(x) {
    const { doc } = await loadPanel(x); const m = doc.goal && doc.goal.v;
    return reply(x, T.goalShow(m), kb([[30, 45, 60].map((n) => kbBtn(fa(n), 'g:' + n)), [90, 120, 180].map((n) => kbBtn(fa(n), 'g:' + n)), [kbBtn('✏️ عدد دلخواه', 'g:custom')], backRow]));
  }
  async function onGoal(x, v) {
    if (v === 'custom') { await toast(x); await setState(x, { k: 'goal' }); return send(x, x.chat, T.goalAsk); }
    const m = parseInt(v, 10); if (!Number.isInteger(m) || m < 10 || m > 180) { await toast(x); return; }
    return saveGoal(x, m);
  }
  async function saveGoal(x, m) {
    await panelUpdate(x.db, x.me.user_id, (doc) => mergePanel(doc, { goal: { v: m, at: Math.max(x.now, ((doc.goal || {}).at || 0) + 1) } }, x.now));
    await setState(x, null); await toast(x, T.toastDone);
    return reply(x, T.goalSet(m), kb([backRow]));
  }
  async function setGoalFromText(x, text) {
    const m = parseInt(String(text).replace(/[۰-۹]/g, (c) => FA_DIGITS.indexOf(c)).replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, ''), 10);
    if (!Number.isInteger(m) || m < 10 || m > 180) return send(x, x.chat, T.goalBad);
    return saveGoal(x, m);
  }
  async function showExam(x) {
    const { doc } = await loadPanel(x); const v = doc.exam && doc.exam.v;
    return reply(x, T.examShow(v ? jalaliLabel(v) : '', v ? daysUntil(v, x.now) : null), kb([[kbBtn('✏️ ثبت / تغییر تاریخ', 'e:set')], backRow]));
  }
  async function onExam(x, v) {
    await toast(x);
    if (v === 'set') { await setState(x, { k: 'exam' }); return send(x, x.chat, T.examAsk); }
  }
  async function saveExam(x, iso) {
    await panelUpdate(x.db, x.me.user_id, (doc) => mergePanel(doc, { exam: { v: iso, at: Math.max(x.now, ((doc.exam || {}).at || 0) + 1) } }, x.now));
    await setState(x, null);
  }
  const examOk = (iso, now) => { const d = daysUntil(iso, now); return d !== null && d >= 0 && d <= 1095; };
  async function setExamFromText(x, text) {
    const iso = parseDateFa(text);
    if (!iso || !examOk(iso, x.now)) return send(x, x.chat, T.examBad);
    await saveExam(x, iso);
    return send(x, x.chat, T.examSet(jalaliLabel(iso), daysUntil(iso, x.now)), kb([backRow]));
  }

  /* ------------------------------------------------------------------ the consultant */
  function parseAction(raw, doc, now) {
    const m = ACTION_RE.exec(raw), text = raw.replace(ACTION_STRIP, '').trim(); let a = null;
    if (!m) return { text, action: null };
    try {
      const j = JSON.parse(m[1]);
      if (j.a === 'task_add' && typeof j.t === 'string' && cleanText(j.t, 140)) a = { a: 'task_add', t: cleanText(j.t, 140) };
      else if (j.a === 'task_done') { const t = openTasks(doc)[Number(j.n) - 1]; if (t) a = { a: 'task_done', id: t.id.slice(0, 8), label: short(t.t, 60) }; }
      else if (j.a === 'goal_set' && Number.isInteger(j.m) && j.m >= 10 && j.m <= 180) a = { a: 'goal_set', m: j.m };
      else if (j.a === 'exam_set' && typeof j.d === 'string' && validIso(j.d) && examOk(j.d, now)) a = { a: 'exam_set', d: j.d, j: jalaliLabel(j.d) };
    } catch (e) { a = null; }
    return { text, action: a };
  }
  async function consult(x, text) {
    const s = await settings(x.env, x.db);
    const uid = x.me.user_id;
    const userText = deid(cleanText(text, 1200));
    if (!userText) return send(x, x.chat, T.menuHint);
    await typing(x);
    const [g, hist] = await Promise.all([x.db.rpc('panel_get', { user_id: uid }), x.db.rpc('tg_chat_get', { user_id: uid })]);
    const doc = isObj(g.doc) ? g.doc : {}, turns = Array.isArray(hist) ? hist.slice(-6) : [];
    /* tier 1 — the server's own brain: plain everyday requests are answered here, instantly, without any AI provider, and even when the AI is off.
       It returns hit:false whenever it is not sure, and then the message goes on to the AI below (tier 2). Changes are still confirmed with Yes/No. */
    const b = brainRoute(userText, doc, x.now);
    if (b.hit) {
      const said = (b.kind === 'answer' ? b.html : T.actionAsk[b.action.a](b.action)).replace(/<[^>]*>/g, '');
      await x.db.rpc('tg_chat_put', { user_id: uid, turns: turns.concat([{ r: 'u', c: userText.slice(0, 600) }, { r: 'a', c: said.slice(0, 600) }]).slice(-8) }).catch(() => null);
      if (b.kind === 'answer') return send(x, x.chat, b.html);
      await setState(x, { k: 'act', a: b.action });
      return send(x, x.chat, T.actionAsk[b.action.a](b.action), kb([[kbBtn(T.yes, 'a:y'), kbBtn(T.no, 'a:n')]]));
    }
    if (!s.ai) return send(x, x.chat, T.aiOff);
    const msgs = turns.filter((t) => t && typeof t.c === 'string').map((t) => ({ role: t.r === 'a' ? 'assistant' : 'user', content: t.c }));
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    msgs.push({ role: 'user', content: userText });
    let out;
    try { out = await aiRun(x.env, x.db, { userId: uid, ih: await hmacHex(x.sec, 'tg|' + x.tg), system: PERSONA.LLM_SYS + '\n\n' + T.consultSys, msgs, brief: panelBrief(doc, x.now) }); }
    catch (e) {
      if (e instanceof HttpError && (e.code === 'ai_quota' || e.code === 'rate_limited')) return send(x, x.chat, T.aiQuota);
      if (e instanceof HttpError && e.code === 'ai_disabled') return send(x, x.chat, T.aiOff);
      if (e instanceof HttpError) return send(x, x.chat, T.aiDown);
      throw e;
    }
    const { text: body, action } = parseAction(String(out.text || ''), doc, x.now);
    const answer = cleanText(body, 1800) || T.aiDown;
    await x.db.rpc('tg_chat_put', { user_id: uid, turns: turns.concat([{ r: 'u', c: userText.slice(0, 600) }, { r: 'a', c: answer.slice(0, 600) }]).slice(-8) }).catch(() => null);
    if (!action) return send(x, x.chat, esc(answer));
    await setState(x, { k: 'act', a: action });
    return send(x, x.chat, esc(answer) + '\n\n' + T.actionAsk[action.a](action), kb([[kbBtn(T.yes, 'a:y'), kbBtn(T.no, 'a:n')]]));
  }
  async function onAction(x, v) {
    const st = freshState(x);
    if (!st || st.k !== 'act' || !st.a) { await toast(x, T.actionExpired); return; }
    await setState(x, null);
    if (v !== 'y') { await toast(x); return reply(x, T.actionCancelled); }
    const a = st.a;
    if (a.a === 'task_add') await panelUpdate(x.db, x.me.user_id, (doc) => (taskList(doc).length >= PANEL_MAX_TASKS ? doc : mergePanel(doc, { tasks: { [crypto.randomUUID()]: { t: a.t, d: 0, at: x.now } } }, x.now)));
    else if (a.a === 'task_done') await panelUpdate(x.db, x.me.user_id, (doc) => { const t = findTask(doc, a.id); return t ? mergePanel(doc, { tasks: { [t.id]: { t: t.t, d: 1, at: Math.max(x.now, t.at + 1) } } }, x.now) : doc; });
    else if (a.a === 'goal_set') await panelUpdate(x.db, x.me.user_id, (doc) => mergePanel(doc, { goal: { v: a.m, at: Math.max(x.now, ((doc.goal || {}).at || 0) + 1) } }, x.now));
    else if (a.a === 'exam_set') await panelUpdate(x.db, x.me.user_id, (doc) => mergePanel(doc, { exam: { v: a.d, at: Math.max(x.now, ((doc.exam || {}).at || 0) + 1) } }, x.now));
    await toast(x, T.toastDone);
    return reply(x, T.actionDone);
  }

  /* ------------------------------------------------------------------ account */
  async function showAccount(x) {
    return reply(x, T.account(x.me), kb([[kbBtn(T.phoneBtn, 'x:phone')], [kbBtn(T.logoutAll, 'x:out')], [kbBtn(T.forgetBtn, 'x:forget')], [kbBtn(T.unlinkBtn, 'x:unlink')], [kbBtn(T.deleteBtn, 'x:del')], backRow]));
  }
  async function onAccount(x, v) {
    const uid = x.me.user_id;
    if (v === 'out') { await x.db.rpc('session_revoke', { user_id: uid, all: true }); await toast(x, T.toastDone); return reply(x, T.loggedOutAll, kb([backRow])); }
    if (v === 'phone') { await toast(x); return send(x, x.chat, T.phoneAsk, contactKb()); }
    if (v === 'forget') { await x.db.rpc('tg_chat_clear', { user_id: uid }); await toast(x, T.toastDone); return reply(x, T.forgotten, kb([backRow])); }
    if (v === 'unlink') { await x.db.rpc('tg_unlink', { tg_id: x.tg }); await toast(x, T.toastDone); return reply(x, T.unlinked); }
    if (v === 'mute' || v === 'unmute') {
      await x.db.rpc('tg_announce_set', { tg_id: x.tg, ok: v === 'unmute' });
      await toast(x, T.toastDone);
      return send(x, x.chat, v === 'mute' ? '🔕 باشه، دیگر پیام همگانی نمی‌فرستم. (یادآوری‌های تمرینت و پاسخ‌ها مثل قبل کار می‌کنند.) هر وقت خواستی /unmute را بزن.' : '🔔 دوباره پیام‌های همگانی برایت می‌آید. هر وقت نخواستی /mute را بزن.');
    }
    if (v === 'del') { await toast(x); return reply(x, T.deleteAsk, kb([[kbBtn(T.deleteYes, 'x:delyes')], [kbBtn(T.no, 'm:account')]])); }
    if (v === 'delyes') { await x.db.rpc('account_delete', { user_id: uid }); await toast(x, T.toastDone); return reply(x, T.deleteDone); }
    await toast(x);
  }

  /* ------------------------------------------------------------------ admin console */
  async function adminGuard(x, speak) {
    if (isAdminId(x.env, x.tg)) return true;
    if (speak) await send(x, x.chat, T.adminOnly);
    return false;
  }
  const adminBack = [kbBtn('↩️ پنل', 'ad:home')];
  async function adminHome(x) {
    const st = await x.db.rpc('admin_stats', {});
    return reply(x, T.adminHome(st), kb([
      [kbBtn('⏳ صف انتظار (' + fa(st.pending) + ')', 'ad:q:p:0')], [kbBtn('✅ تأییدشده‌ها', 'ad:q:a:0'), kbBtn('⛔ ردشده‌ها', 'ad:q:r:0')], [kbBtn('🚫 معلق‌ها', 'ad:q:s:0')],
      [kbBtn('🔎 جستجو با ۴ رقم آخر', 'ad:find'), kbBtn('📊 آمار', 'ad:stats')], [kbBtn('📣 پیام همگانی', 'ad:bc'), kbBtn('⚙️ تنظیمات', 'ad:set')],
    ]));
  }
  const decisionRow = (status, id, mask) => {
    const m = fa(mask.slice(-4));
    if (status === 'pending') return [kbBtn('✅ ' + m, 'ad:d:a:' + id), kbBtn('⛔ ' + m, 'ad:d:r:' + id), kbBtn('👤', 'ad:i:' + id)];
    if (status === 'approved') return [kbBtn('🚫 تعلیق ' + m, 'ad:d:s:' + id), kbBtn('👤', 'ad:i:' + id)];
    return [kbBtn('✅ تأیید ' + m, 'ad:d:a:' + id), kbBtn('👤', 'ad:i:' + id)];
  };
  async function adminList(x, status, page) {
    const r = await x.db.rpc('admin_list', { status, limit: BOT_ADMIN_PAGE, offset: page * BOT_ADMIN_PAGE });
    const pages = Math.max(1, Math.ceil(r.total / BOT_ADMIN_PAGE)), code = Object.keys(ADMIN_STATUS).find((k) => ADMIN_STATUS[k] === status);
    const lines = [T.adminListHead(status, r.total, page, pages), ''];
    if (!r.rows.length) lines.push(T.adminListEmpty); else r.rows.forEach((u, i) => lines.push(T.adminRow(u, page * BOT_ADMIN_PAGE + i + 1)));
    const rows = r.rows.map((u) => decisionRow(status, u.id, u.mask));
    const nav = []; if (page > 0) nav.push(kbBtn('◀️', 'ad:q:' + code + ':' + (page - 1))); if (page < pages - 1) nav.push(kbBtn('▶️', 'ad:q:' + code + ':' + (page + 1)));
    if (nav.length) rows.push(nav);
    rows.push(adminBack);
    return reply(x, lines.join('\n'), kb(rows));
  }
  async function adminUser(x, id) {
    const u = await x.db.rpc('admin_user', { user_id: id });
    if (!u) return reply(x, T.adminListEmpty, kb([adminBack]));
    const act = u.status === 'approved' ? [kbBtn('🚫 تعلیق', 'ad:d:s:' + id)] : u.status === 'pending' ? [kbBtn('✅ تأیید', 'ad:d:a:' + id), kbBtn('⛔ رد', 'ad:d:r:' + id)] : [kbBtn('✅ تأیید', 'ad:d:a:' + id)];
    return reply(x, T.adminUser(u), kb([act, adminBack]));
  }
  async function adminFind(x, text) {
    const suffix = String(text).replace(/[۰-۹]/g, (c) => FA_DIGITS.indexOf(c)).replace(/\D/g, '');
    await setState(x, null);
    if (suffix.length !== 4) return send(x, x.chat, T.adminFindAsk);
    const rows = await x.db.rpc('admin_find', { suffix });
    if (!rows.length) return send(x, x.chat, T.adminFindNone, kb([adminBack]));
    return send(x, x.chat, rows.map((u, i) => fa(i + 1) + '. <code>' + esc(fa(u.mask)) + '</code> · ' + esc(STATUS_FA[u.status] || u.status) + (u.username ? ' · @' + esc(u.username) : '')).join('\n'),
      kb(rows.map((u) => [kbBtn('👤 ' + fa(u.mask.slice(-4)) + ' · ' + (STATUS_FA[u.status] || u.status), 'ad:i:' + u.id)]).concat([adminBack])));
  }
  async function onAdmin(x, p) {
    const op = p[1];
    if (typeof op === 'string' && op.startsWith('bc')) return BCON.onCallback(x, p);
    if (op === 'home') { await toast(x); return adminHome(x); }
    if (op === 'stats') { await toast(x); return reply(x, T.adminStats(await x.db.rpc('admin_stats', {})), kb([adminBack])); }
    if (op === 'find') { await toast(x); await setState(x, { k: 'find' }); return send(x, x.chat, T.adminFindAsk); }
    if (op === 'q') { await toast(x); const st = ADMIN_STATUS[p[2]]; if (st) return adminList(x, st, Math.max(0, parseInt(p[3], 10) || 0)); return; }
    if (op === 'i') { await toast(x); return UUID.test(p[2] || '') ? adminUser(x, p[2]) : undefined; }
    if (op === 'd') return adminDecide(x, p[2], p[3]);
    if (op === 'set') { await toast(x); return adminSettings(x); }
    if (op === 'sm' && ['open', 'waitlist', 'closed'].includes(p[2])) { await setSetting(x.env, x.db, 'access_mode', p[2], 'tg:' + x.tg); await toast(x, T.toastDone); return adminSettings(x); }
    if (op === 'ai' && (p[2] === '0' || p[2] === '1')) { await setSetting(x.env, x.db, 'ai_enabled', p[2] === '1', 'tg:' + x.tg); await toast(x, T.toastDone); return adminSettings(x); }
    await toast(x);
  }
  async function adminSettings(x) {
    const s = await settings(x.env, x.db);
    const mark = (m, label) => kbBtn((s.mode === m ? '● ' : '○ ') + label, 'ad:sm:' + m);
    return reply(x, T.adminSettings(s), kb([[mark('open', 'باز')], [mark('waitlist', 'لیست انتظار')], [mark('closed', 'بسته')],
      [kbBtn(s.ai ? '🤖 خاموش کردن مشاور' : '🤖 روشن کردن مشاور', 'ad:ai:' + (s.ai ? '0' : '1'))], adminBack]));
  }
  async function adminDecide(x, code, id) {
    const status = ADMIN_STATUS[code];
    if (!status || status === 'pending' || !UUID.test(id || '')) { await toast(x); return; }
    const r = await x.db.rpc('admin_set_status', { user_id: id, status, by: 'tg:' + x.tg });
    if (!r.ok) { await toast(x, T.toastWrongState); return; }
    if (!r.changed) { await toast(x, T.toastAlready); }
    else {
      await toast(x, T.toastDone);
      if (r.tg_id) {
        const note = status === 'approved' ? T.approvedNote : status === 'rejected' ? T.rejectedNote : T.suspendedNote;
        await send(x, r.tg_id, note, status === 'approved' ? kb([[kbBtn('🏠 منو', 'm:home'), kbWeb('🌐 ' + T.openBtn, x.origin + '/')]]) : undefined);
      }
    }
    const fromNotice = x.cb && x.cb.message && typeof x.cb.message.text === 'string' && x.cb.message.text.startsWith('🆕');
    if (fromNotice) return reply(x, T.adminDecided({ approved: '✅ تأیید شد', rejected: '⛔ رد شد', suspended: '🚫 معلق شد' }[status], r.phone_mask), kb([[kbBtn('👤 جزئیات', 'ad:i:' + id)]]));
    if (r.prev === 'pending' || (!r.changed && status !== 'suspended')) return adminList(x, 'pending', 0);
    return adminUser(x, id);
  }

  /* a new account created through the SMS door also lands in the same queue the admins watch */
  async function announceSignup(env, db, info) {
    try { await notifyAdmins({ env, db, sec: env.APP_SECRET }, info); } catch (e) { log('announce_failed', { kind: (e && e.name) || 'Error' }); }
  }

  return { handleUpdate, announceSignup, broadcastTick: (env, db, jobId, opt) => broadcaster.tick(env, db, jobId, opt) };
}
