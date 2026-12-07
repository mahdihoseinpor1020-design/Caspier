/* ---- v17 conversations on the server: every chat with کاسپیر (coach / tutor / counselor / assistant) is kept per ACCOUNT in Supabase,
   so it follows the student to every device and survives a cleared Telegram webview. Table + functions: cloudflare_workers/RUN_THIS_CHATS_IN_SUPABASE.sql
   (service_role only, RLS deny-all). Routes (session + live access; CSRF on writes):
     GET    /api/chats?limit=1..20&before=<ms>   newest first, with messages; { threads, next }  (next = the `before` of the next page, or null)
     PUT    /api/chats/<uuid>                    upsert one whole thread { kind, title, at, up, m:[{r:'u'|'a', t, at, s?}] }
     DELETE /api/chats/<uuid>                    one thread          DELETE /api/chats   every thread of this account
   The user id ALWAYS comes from the session (ctx.s.user_id); nothing in the request can name another account.
   Before the SQL is run the functions do not exist: the threads are then kept in the bot's key/value table (the bot's key/value table, one key per
   ACCOUNT: chats:<user_id>, newest CHAT_FB.threads threads, compact) — still per account, still on the server, so memory survives a
   cleared webview without the SQL. Only when neither store answers does a route say 503 chats_unavailable (the app keeps its device copy).
   The bot writes its own Telegram conversation into the same place (thread kind 'assistant', id from chatsBotThreadId). */
const CHAT_KINDS = new Set(['coach', 'tutor', 'counselor', 'assistant']);
const CHAT_LIM = { msgs: 80, text: 1600, title: 60, page: 20 };
const chatNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), 8.64e15) : 0);
/* a thread as the app sends it -> the compact record we store (plain text only, bounded). Returns null when it is not a thread. */
function chatClean(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.m)) return null;
  const m = body.m.filter((x) => x && typeof x === 'object' && typeof x.t === 'string' && x.t.trim()).slice(-CHAT_LIM.msgs).map((x) => {
    const o = { r: x.r === 'u' ? 'u' : 'a', t: x.t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, CHAT_LIM.text), at: chatNum(x.at) };
    if (typeof x.s === 'string' && x.s) o.s = x.s.slice(0, 40);
    return o;
  });
  return { kind: CHAT_KINDS.has(body.kind) ? body.kind : 'coach', title: typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim().slice(0, CHAT_LIM.title) : '',
    at: chatNum(body.at), up: chatNum(body.up), m };
}
function chatView(t) {
  if (!t || typeof t !== 'object' || typeof t.id !== 'string') return null;
  const c = chatClean({ ...t, m: Array.isArray(t.m) ? t.m : [] });
  return c && { id: t.id, ...c };
}
/* ctx = { method, path, url, request, db, s, readJson, limit } — s is the verified session. Returns the JSON body, or undefined (not a chats route). */
async function chatsRoute(ctx) {
  const { method, path, url, db, s } = ctx;
  if (path !== '/api/chats' && !path.startsWith('/api/chats/')) return undefined;
  const uid = s && s.user_id;
  if (!uid) throw new HttpError(401, 'unauthenticated');
  const id = path === '/api/chats' ? '' : decodeURIComponent(path.slice('/api/chats/'.length));
  if (id && !UUID.test(id)) throw new HttpError(400, 'bad_id');
  const call = async (fn, p) => {
    try { return await db.rpc(fn, { ...p, user_id: uid }); }              /* user_id last: it always wins over anything in p */
    catch (e) {
      if (!(e instanceof DbError)) throw e;
      if (typeof db.kvGet !== 'function') throw new HttpError(503, 'chats_unavailable');
      try { return await chatsFb(db, uid, fn, p); } catch (e2) { throw new HttpError(503, 'chats_unavailable'); }
    }
  };
  if (method === 'GET' && !id) {
    const lim = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '10', 10) || 10, 1), CHAT_LIM.page);
    const before = parseInt(url.searchParams.get('before') || '', 10);
    const r = await call('chats_list', { limit: lim, before: Number.isFinite(before) && before > 0 ? before : null });
    const threads = (r && Array.isArray(r.threads) ? r.threads : []).map(chatView).filter(Boolean);
    return { ok: true, threads, next: r && Number.isFinite(+r.next) && r.next !== null ? +r.next : null };
  }
  if (method === 'PUT' && id) {
    const body = await ctx.readJson(ctx.request, 160 * 1024);
    const t = chatClean(body);
    if (!t) throw new HttpError(400, 'validation');
    await ctx.limit(db, 'chats:' + uid, 60, 60);
    const r = await call('chats_put', { id, ...t });
    return { ok: !!(r && r.ok), n: (r && r.n) | 0 };
  }
  if (method === 'DELETE') {
    await ctx.limit(db, 'chats:del:' + uid, 60, 30);
    const r = await call('chats_delete', id ? { id } : {});
    return { ok: true, deleted: (r && r.deleted) | 0 };
  }
  throw new HttpError(405, 'method_not_allowed');
}

/* ---- the no-SQL fallback: every thread of ONE account in one the bot's key/value table value (chats:<user_id>), bounded ---- */
const CHAT_FB = { threads: 12, msgs: 60, text: 900, bytes: 150000 };
const chatsFbKey = (uid) => 'chats:' + String(uid);
async function chatsFbRead(db, uid) {
  const raw = await db.kvGet(chatsFbKey(uid));
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v.filter((t) => t && typeof t.id === 'string' && Array.isArray(t.m)) : []; } catch (e) { return []; }
}
async function chatsFbWrite(db, uid, list) {
  let arr = list.slice().sort((a, b) => (b.up || 0) - (a.up || 0)).slice(0, CHAT_FB.threads)
    .map((t) => ({ ...t, m: t.m.slice(-CHAT_FB.msgs).map((x) => ({ ...x, t: String(x.t || '').slice(0, CHAT_FB.text) })) }));
  let s = JSON.stringify(arr);
  while (s.length > CHAT_FB.bytes && arr.length > 1) { arr = arr.slice(0, -1); s = JSON.stringify(arr); }
  await db.kvSet(chatsFbKey(uid), s);
}
async function chatsFb(db, uid, fn, p) {
  const list = await chatsFbRead(db, uid);
  if (fn === 'chats_list') {
    const all = list.filter((t) => !p.before || (t.up || 0) < p.before).sort((a, b) => (b.up || 0) - (a.up || 0));
    const page = all.slice(0, p.limit || 10);
    return { threads: page, next: all.length > page.length && page.length ? page[page.length - 1].up || null : null };
  }
  if (fn === 'chats_put') {
    const { user_id, ...t } = p;                                          /* never stored inside the value: the key is the account */
    const rest = list.filter((x) => x.id !== t.id);
    rest.push({ ...t, up: t.up || Date.now() });
    await chatsFbWrite(db, uid, rest);
    return { ok: true, n: t.m.length, fallback: true };
  }
  if (fn === 'chats_delete') {
    const keep = p.id ? list.filter((x) => x.id !== p.id) : [];
    await chatsFbWrite(db, uid, keep);
    return { ok: true, deleted: list.length - keep.length };
  }
  throw new HttpError(405, 'method_not_allowed');
}
