/* ---- v17 conversations on the server: every chat with کاسپیر (coach / tutor / counselor / assistant) is kept per ACCOUNT in Supabase,
   so it follows the student to every device and survives a cleared Telegram webview. Table + functions: cloudflare_workers/RUN_THIS_CHATS_IN_SUPABASE.sql
   (service_role only, RLS deny-all). Routes (session + live access; CSRF on writes):
     GET    /api/chats?limit=1..20&before=<ms>   newest first, with messages; { threads, next }  (next = the `before` of the next page, or null)
     PUT    /api/chats/<uuid>                    upsert one whole thread { kind, title, at, up, m:[{r:'u'|'a', t, at, s?}] }
     DELETE /api/chats/<uuid>                    one thread          DELETE /api/chats   every thread of this account
   The user id ALWAYS comes from the session (ctx.s.user_id); nothing in the request can name another account.
   Before the SQL is run the functions do not exist: every route answers 503 chats_unavailable and the app keeps its chats on the device. */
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
    catch (e) { if (e instanceof DbError) throw new HttpError(503, 'chats_unavailable'); throw e; }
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
