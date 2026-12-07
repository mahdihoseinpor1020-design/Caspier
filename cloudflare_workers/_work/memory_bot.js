// ---------------------------------------------------------------------------
// Conversation memory (bot) — every message of every student, kept per Telegram user and fed back compactly.
//  • Full history: every student message and every AI answer is appended to the student's own log in the user actor's storage
//    (Durable Object storage of CasperUserActor = one actor per Telegram id, so another student can never read it; casper_kv
//    via ustore() when there is no actor). Chunked (MB_CHUNK per key), nothing is ever trimmed except by the student (/memory).
//  • What the model sees (token budget, ≈ 1.2k characters on top of the recent turns):
//      1) the last MB_RECENT messages as real chat turns,
//      2) a rolling summary line: how long we have talked, the most frequent topics, and what the last session was about,
//      3) up to MB_HITS older exchanges that match the new message (keyword retrieval over the whole log, newest wins ties),
//      4) the text of the message the student replied to (Telegram reply), so «این یعنی چی؟» on an old answer is understood.
//  • Long-term memory («پروندهٔ من»): facts the student says (goals, grade/stream, weak/strong topics, preferences, mood, decisions)
//    are extracted with the SHARED learner model (lmChatFacts / lmMemAdd / lmMemSlot), deduplicated, a newer value replacing the
//    older one (goal, style, grade …), and stored in the student's platform file (student_memory, or learn_state.personal.memo
//    before the SQL) — the same list the platform's «پروندهٔ من» shows, edits and erases. A student with no platform account
//    keeps it in their own actor storage. /memory shows it in the bot, with delete / clear buttons.
//  • Server copy for the platform: the Telegram conversation is mirrored as one thread (kind 'assistant') of the student's
//    account — app_chats (RUN_THIS_CHATS_IN_SUPABASE.sql) when installed, otherwise casper_kv chats:<account> (the platform's
//    no-SQL fallback, parts/64-chats.mjs). Best effort, never blocks an answer.
// ---------------------------------------------------------------------------
const MB_CHUNK = 40; // messages per storage key
const MB_RECENT = 10; // messages sent as real turns
const MB_HITS = 3; // older exchanges retrieved per answer
const MB_SCAN_DO = 30; // chunks scanned for retrieval with actor storage (≈ 1200 messages; local reads, no subrequests)
const MB_SCAN_KV = 3; // … and without it (each read is a subrequest)
const MB_TOPICS = 60; // topic words kept in the rolling summary
const MB_MIRROR = 80; // messages mirrored to the platform thread
const MB_STOP = new Set(
  ("این اون آن که چی چیه چه چرا چطور چطوری کجا کی کدوم کدام برای از به با در تو رو را هم یه یک های ها ای می نمی است هست نیست بود شد شده کن کنم کنی کرد " +
    "میشه میشود دارم داری داره باید بده بگو بگی لطفا لطفاً ممنون مرسی سلام خوبی آره نه اگه اگر ولی یا و هر همه خیلی بیشتر کمتر چند چندتا منو من ما تو شما اینو اونو " +
    "سوال سؤال جواب توضیح بیشتر مثال درباره دربارهٔ مورد قبلی گفتی گفتم یادته یادت").split(/\s+/)
);
let mbMirrorMissingUntil = 0;
const MB_LIVE_MS = 30 * 60_000; // a conversation is "going on" this long after the last message: no shared-cache answers then
// the student points back at the conversation («یادته…», «قبلاً گفتم», «همون سؤال») → never a general cached answer
const MB_BACKREF = /(?:یادت|یادته|یادتون|قبلا|قبلاً|دفعه[‌ ]?ی?\s*قبل|گفتم|گفتی|گفته\s*بودم|پرسیدم|پرسیده\s*بودم|همون|همین\s*(?:سؤال|سوال|مبحث|موضوع)|اون\s*(?:سؤال|سوال|جواب)|بالاتر|جواب\s*قبلی|\bremember\b)/i;
// the system note in front of the memory lines (compact; the model must use it, never recite it)
const MB_SYS =
  "تو همه‌ی گفت‌وگوهای قبلی این دانش‌آموز را به خاطر داری. از خط‌های زیر برای پیوستگی استفاده کن (به پیام‌های قبلی و حرف‌هایش ارجاع بده وقتی کمک می‌کند)، ولی آن‌ها را عیناً تکرار نکن و چیزی که این‌جا نیست را از خودت نساز.";

const mbNow = () => Date.now();
function mbNorm(t) {
  return String(t || "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[\u200c\u200d]/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function mbTokens(t) {
  const out = new Set();
  for (const w of mbNorm(t).split(" ")) {
    if (w.length < 3 || MB_STOP.has(w) || /^\d+$/.test(w)) continue;
    out.add(w.replace(/(?:ها|های|هایی|ی|ای)$/u, "") || w);
  }
  return out;
}
const mbSnip = (t, n) => String(t || "").replace(/\s+/g, " ").trim().slice(0, n);

function mbIndex(v) {
  const s = v && typeof v === "object" ? v : {};
  return {
    n: Number(s.n) > 0 ? Number(s.n) : 0, // chunks used (the last one may be partial)
    c: Number(s.c) >= 0 ? Number(s.c) : 0, // messages in the last chunk
    total: Number(s.total) || 0,
    first: Number(s.first) || 0,
    last: Number(s.last) || 0,
    topics: s.topics && typeof s.topics === "object" ? s.topics : {},
  };
}
const mbStore = (env, uid) => ustore(env, uid);
async function mbLoadIndex(env, uid) {
  const st = mbStore(env, uid);
  let ix = mbIndex(await st.get("mh").catch(() => null));
  if (!ix.total) {
    // first use: the earlier 6-message window ("chat") seeds the log, so nothing said before this version is lost
    const old = (await st.get("chat").catch(() => null)) || [];
    if (Array.isArray(old) && old.length) {
      const at = mbNow() - 60_000;
      const seed = old.filter((h) => h && typeof h.content === "string" && h.content).map((h) => ({ r: h.role === "assistant" ? "a" : "u", t: mbSnip(h.content, 1500), at }));
      if (seed.length) {
        await st.put("mh:0", seed).catch(() => {});
        ix = { n: 1, c: seed.length, total: seed.length, first: at, last: at, topics: {} };
        for (const m of seed) if (m.r === "u") mbCountTopics(ix, m.t);
        await st.put("mh", ix).catch(() => {});
      }
    }
  }
  return ix;
}
function mbCountTopics(ix, text) {
  for (const w of mbTokens(text)) ix.topics[w] = (ix.topics[w] || 0) + 1;
  const keys = Object.keys(ix.topics);
  if (keys.length > MB_TOPICS * 2) {
    const keep = keys.sort((a, b) => ix.topics[b] - ix.topics[a]).slice(0, MB_TOPICS);
    ix.topics = Object.fromEntries(keep.map((k) => [k, ix.topics[k]]));
  }
}
async function mbChunk(env, uid, i) {
  const v = await mbStore(env, uid).get(`mh:${i}`).catch(() => null);
  return Array.isArray(v) ? v : [];
}

// append messages [{r:'u'|'a', t, id?, re?}] to the student's log (ordered by the actor's serial queue)
async function mbAppend(env, uid, items) {
  const add = (items || []).filter((m) => m && (m.r === "u" || m.r === "a") && String(m.t || "").trim());
  if (!add.length) return null;
  const st = mbStore(env, uid);
  const ix = await mbLoadIndex(env, uid);
  let i = ix.n ? ix.n - 1 : 0;
  let chunk = ix.n ? await mbChunk(env, uid, i) : [];
  if (!ix.n) ix.n = 1;
  for (const m of add) {
    if (chunk.length >= MB_CHUNK) {
      await st.put(`mh:${i}`, chunk);
      i++;
      ix.n = i + 1;
      chunk = [];
    }
    const at = Number(m.at) || mbNow();
    const e = { r: m.r, t: mbSnip(m.t, 1500), at };
    if (Number(m.id) > 0) e.id = Number(m.id);
    if (Number(m.re) > 0) e.re = Number(m.re);
    chunk.push(e);
    ix.total++;
    if (!ix.first) ix.first = at;
    ix.last = at;
    if (m.r === "u") mbCountTopics(ix, m.t);
  }
  ix.c = chunk.length;
  await st.put(`mh:${i}`, chunk);
  await st.put("mh", ix);
  return ix;
}

// the last n messages (newest last)
async function mbRecent(env, uid, n = MB_RECENT, ix0 = null) {
  const ix = ix0 || (await mbLoadIndex(env, uid));
  if (!ix.n) return [];
  let out = await mbChunk(env, uid, ix.n - 1);
  if (out.length < n && ix.n > 1) out = (await mbChunk(env, uid, ix.n - 2)).concat(out);
  return out.slice(-n);
}

// find one of our messages (or the student's) by Telegram message id — reply / reaction context
async function mbFindById(env, uid, id, ix0 = null) {
  const mid = Number(id) || 0;
  if (!mid) return null;
  const ix = ix0 || (await mbLoadIndex(env, uid));
  const scan = env && env.__ACTOR_STORAGE__ ? MB_SCAN_DO : MB_SCAN_KV;
  for (let i = ix.n - 1; i >= 0 && i >= ix.n - scan; i--) {
    const hit = (await mbChunk(env, uid, i)).find((m) => m.id === mid);
    if (hit) return hit;
  }
  return null;
}

// keyword retrieval over older messages: [{q, a, at, score}] (student message + our answer right after it)
async function mbRetrieve(env, uid, query, ix0 = null, skipRecent = MB_RECENT) {
  const q = mbTokens(query);
  if (!q.size) return [];
  const ix = ix0 || (await mbLoadIndex(env, uid));
  const scan = env && env.__ACTOR_STORAGE__ ? MB_SCAN_DO : MB_SCAN_KV;
  const from = Math.max(0, ix.n - scan);
  let all = [];
  for (let i = from; i < ix.n; i++) all = all.concat(await mbChunk(env, uid, i));
  const older = all.slice(0, Math.max(0, all.length - skipRecent));
  const hits = [];
  for (let k = 0; k < older.length; k++) {
    const m = older[k];
    if (m.r !== "u") continue;
    const a = older[k + 1] && older[k + 1].r === "a" ? older[k + 1] : null;
    const words = mbTokens(m.t + " " + (a ? a.t.slice(0, 300) : ""));
    let score = 0;
    for (const w of q) if (words.has(w)) score++;
    if (score) hits.push({ q: m.t, a: a ? a.t : "", at: m.at, score: score + k / 1e6 });
  }
  return hits.sort((x, y) => y.score - x.score).slice(0, MB_HITS);
}

function mbAgo(at, now = mbNow()) {
  const d = Math.max(0, now - (Number(at) || now));
  if (d < 3600_000) return "کمی پیش";
  if (d < 86400_000) return `${Math.round(d / 3600_000)} ساعت پیش`;
  return `${Math.round(d / 86400_000)} روز پیش`;
}
// the rolling summary: compact, no raw personal data beyond the student's own topics
function mbSummary(ix, recent, now = mbNow()) {
  if (!ix.total) return "";
  const top = Object.keys(ix.topics)
    .sort((a, b) => ix.topics[b] - ix.topics[a])
    .slice(0, 8);
  const parts = [`تا حالا ${ix.total} پیام با هم داشته‌ایم (از ${mbAgo(ix.first, now)})`];
  if (top.length) parts.push(`موضوع‌های پرتکرار: ${top.join("، ")}`);
  const lastU = [...(recent || [])].reverse().find((m) => m.r === "u");
  if (lastU && now - lastU.at > 6 * 3600_000) parts.push(`آخرین گفت‌وگو (${mbAgo(lastU.at, now)}) درباره‌ی «${mbSnip(lastU.t, 80)}» بود`);
  return parts.join("؛ ");
}

// Everything the AI needs from the conversation memory → { history (turns), lines (system text), ix }
async function mbContext(env, uid, message, text) {
  const ix = await mbLoadIndex(env, uid);
  const recent = await mbRecent(env, uid, MB_RECENT, ix);
  const history = recent.map((m) => ({ role: m.r === "a" ? "assistant" : "user", content: m.r === "a" ? mbSnip(m.t, 700) : mbSnip(m.t, 600) }));
  const lines = [];
  const sum = mbSummary(ix, recent);
  if (sum) lines.push(`حافظه‌ی گفت‌وگو: ${sum}.`);
  const hits = await mbRetrieve(env, uid, text, ix);
  if (hits.length) lines.push("از گفت‌وگوهای قبلی مرتبط: " + hits.map((h) => `«${mbSnip(h.q, 100)}»${h.a ? ` ← «${mbSnip(h.a, 160)}»` : ""} (${mbAgo(h.at)})`).join(" · "));
  const rt = message && message.reply_to_message;
  if (rt) {
    const own = rt.from && rt.from.is_bot;
    const rtText = mbSnip(rt.text || rt.caption || (await mbFindById(env, uid, rt.message_id, ix))?.t || "", 300);
    if (rtText) lines.push(`دانش‌آموز به این پیام ${own ? "قبلیِ تو" : "قبلیِ خودش"} جواب داده: «${rtText}»`);
  }
  return { history, lines: lines.join("\n"), ix, lastAt: recent.length ? recent[recent.length - 1].at : 0 };
}

// ---- long-term memory («پروندهٔ من») — per student; platform file when linked, actor storage otherwise
async function mbMemList(env, uid, puid) {
  if (puid) {
    const f = await personalRead(env, puid).catch(() => null);
    if (f) return { where: f.sql ? "sql" : "state", items: f.memory || [], f };
  }
  const own = (await mbStore(env, uid).get("ltm").catch(() => null)) || [];
  return { where: "own", items: (Array.isArray(own) ? own : []).map(lmMemItem).filter(Boolean) };
}
async function mbMemAdd(env, uid, puid, facts) {
  const list = (facts || []).filter(Boolean);
  if (!list.length) return 0;
  const cur = await mbMemList(env, uid, puid);
  if (cur.where === "sql") {
    const slots = new Set(list.map(lmMemSlot).filter(Boolean));
    for (const m of cur.items)
      if (m.id && UUID_RE.test(m.id) && m.source !== "student" && slots.has(lmMemSlot(m)) && !list.some((x) => lmMemText(x.text) === m.text))
        await personalRpc(env, "student_memory_delete", { user_id: puid, id: m.id });
    let n = 0;
    for (const it of list) {
      const r = await personalRpc(env, "student_memory_add", { user_id: puid, kind: it.kind, text: it.text, source: it.source || "chat" });
      if (r.ok) n++;
    }
    return n;
  }
  if (cur.where === "state") {
    for (let i = 0; i < 4; i++) {
      const { version, S } = await learnLoad(env, puid);
      S.personal = S.personal || {};
      let memo = S.personal.memo;
      let added = 0;
      for (const it of list) {
        const r = lmMemAdd(memo, { ...it, id: "m" + Math.random().toString(36).slice(2, 8), at: new Date().toISOString() }, 20);
        memo = r.list;
        if (r.added) added++;
      }
      if (!added) return 0;
      S.personal.memo = memo;
      const w = await lrpc(env, "learn_state_put", { user_id: puid, state: S, expected_version: version }).catch(() => null);
      if (w && w.ok) return added;
    }
    return 0;
  }
  let memo = cur.items;
  let added = 0;
  for (const it of list) {
    const r = lmMemAdd(memo, { ...it, id: "m" + Math.random().toString(36).slice(2, 8), at: new Date().toISOString() }, 40);
    memo = r.list;
    if (r.added) added++;
  }
  if (added) await mbStore(env, uid).put("ltm", memo);
  return added;
}
// facts said in this message → memory (best effort, never throws)
async function mbLearn(env, uid, puid, text) {
  try {
    return await mbMemAdd(env, uid, puid, lmChatFacts(text));
  } catch {
    return 0;
  }
}
// the compact long-term summary for the prompt (a linked student's file is read by personalSummary in proAiMessage)
async function mbOwnSummary(env, uid) {
  const own = (await mbStore(env, uid).get("ltm").catch(() => null)) || [];
  return Array.isArray(own) && own.length ? lmPromptSummary(lmProfile(null), null, own) : "";
}
async function mbMemDelete(env, uid, puid, idx) {
  const cur = await mbMemList(env, uid, puid);
  const it = cur.items[idx];
  if (!it) return false;
  if (cur.where === "sql" && it.id && UUID_RE.test(it.id)) return !!(await personalRpc(env, "student_memory_delete", { user_id: puid, id: it.id })).ok;
  if (cur.where === "state") {
    for (let i = 0; i < 4; i++) {
      const { version, S } = await learnLoad(env, puid);
      const memo = S.personal && Array.isArray(S.personal.memo) ? S.personal.memo : [];
      const j = memo.findIndex((m) => m && (it.id ? m.id === it.id : lmMemText(m.text) === it.text));
      if (j < 0) return false;
      memo.splice(j, 1);
      const w = await lrpc(env, "learn_state_put", { user_id: puid, state: S, expected_version: version }).catch(() => null);
      if (w && w.ok) return true;
    }
    return false;
  }
  const list = cur.items.filter((_, i) => i !== idx);
  await mbStore(env, uid).put("ltm", list);
  return true;
}
async function mbMemClear(env, uid, puid) {
  if (puid) {
    await personalRpc(env, "student_memory_clear", { user_id: puid });
    for (let i = 0; i < 4; i++) {
      const { version, S } = await learnLoad(env, puid).catch(() => ({ version: 0, S: null }));
      if (!S || !S.personal || !Array.isArray(S.personal.memo) || !S.personal.memo.length) break;
      S.personal.memo = [];
      const w = await lrpc(env, "learn_state_put", { user_id: puid, state: S, expected_version: version }).catch(() => null);
      if (w && w.ok) break;
    }
  }
  await mbStore(env, uid).del("ltm").catch(() => {});
}
// forget the whole conversation log of this student (their own button)
async function mbForgetHistory(env, uid) {
  const st = mbStore(env, uid);
  const ix = await mbLoadIndex(env, uid);
  for (let i = 0; i < ix.n; i++) await st.del(`mh:${i}`).catch(() => {});
  await st.del("mh").catch(() => {});
  await st.del("chat").catch(() => {});
  await st.del("rx").catch(() => {});
}

// ---- the platform copy of the Telegram conversation (one thread per student)
async function mbThreadId(uid) {
  const h = await sha256Hex(`caspier-bot-thread|${uid}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${"89ab"[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
async function mbMirror(env, uid, puid) {
  if (!puid) return false;
  try {
    const recent = await mbRecent(env, uid, MB_MIRROR);
    if (!recent.length) return false;
    const id = await mbThreadId(uid);
    const t = { kind: "assistant", title: "گفت‌وگو در تلگرام", at: recent[0].at || mbNow(), up: recent[recent.length - 1].at || mbNow(), m: recent.map((m) => ({ r: m.r, t: mbSnip(m.t, 1600), at: m.at || 0 })) };
    if (mbMirrorMissingUntil < mbNow()) {
      try {
        await lrpc(env, "chats_put", { id, ...t, user_id: puid });
        return true;
      } catch (e) {
        if (!rpcMissing(e)) return false;
        mbMirrorMissingUntil = mbNow() + 10 * 60_000;
      }
    }
    // no app_chats: the platform's fallback store (same shape as parts/64-chats.mjs chatsFb)
    const key = `chats:${puid}`;
    let list = [];
    try {
      const v = JSON.parse((await kvGet(env, key)) || "[]");
      if (Array.isArray(v)) list = v.filter((x) => x && typeof x.id === "string" && Array.isArray(x.m));
    } catch {}
    list = list.filter((x) => x.id !== id);
    list.push({ id, ...t, m: t.m.slice(-60).map((x) => ({ ...x, t: x.t.slice(0, 900) })) });
    list = list.sort((a, b) => (b.up || 0) - (a.up || 0)).slice(0, 12);
    await kvSet(env, key, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

// ---- /memory in the bot: what کاسپیر remembers, with delete / clear
const MB_KIND_FA = { goal: "🎯", struggle: "🧩", strength: "💪", pref: "🎨", habit: "⏰", note: "📝", fact: "🙂" };
async function mbMemoryView(env, chatId, messageId, uid, note = "") {
  const pu = await platformUser(env, uid);
  const puid = pu.ok ? pu.user_id : null;
  const cur = await mbMemList(env, uid, puid);
  const ix = await mbLoadIndex(env, uid);
  const items = cur.items.slice(-15);
  const off = cur.items.length - items.length;
  const lines = items.map((m, i) => `${i + 1}. ${MB_KIND_FA[m.kind] || "📝"} ${m.text}`);
  const text =
    (note ? `${note}\n\n` : "") +
    "🧠 حافظه‌ی کاسپیر درباره‌ی تو\n\n" +
    (lines.length ? lines.join("\n") : "هنوز چیزی یادداشت نکرده‌ام. وقتی درباره‌ی هدف، پایه، درس‌های سخت یا سلیقه‌ات بگویی، این‌جا می‌آید.") +
    `\n\n💬 تاریخچه‌ی گفت‌وگو: ${ix.total} پیام` +
    "\n\nهمین فهرست در «پروندهٔ من» داخل برنامه هم هست و آن‌جا می‌توانی ویرایشش کنی.";
  const del = items.slice(0, 8).map((_, i) => ({ t: `🗑 ${i + 1}`, a: "mmd", g: String(off + i) }));
  const rows = [];
  for (let i = 0; i < del.length; i += 4) rows.push(del.slice(i, i + 4));
  rows.push([{ t: "🧹 پاک کردن حافظه", a: "mmc", g: "m" }, { t: "🧹 پاک کردن گفت‌وگوها", a: "mmc", g: "h" }]);
  rows.push([{ t: "🏠 منو", a: "h" }]);
  return showView(env, chatId, messageId, text, await kb(env, uid, rows));
}
const MB_ACTIONS = new Set(["mmv", "mmd", "mmc", "mmx"]);
async function mbCallback(env, ctx, cb, p, chatId, mid, uid) {
  await answerCallback(env, cb.id);
  const pu = await platformUser(env, uid);
  const puid = pu.ok ? pu.user_id : null;
  if (p.action === "mmv") return mbMemoryView(env, chatId, mid, uid);
  if (p.action === "mmd") {
    const ok = await mbMemDelete(env, uid, puid, parseInt(p.arg, 10) || 0);
    return mbMemoryView(env, chatId, mid, uid, ok ? "✅ پاک شد." : "این مورد پیدا نشد.");
  }
  if (p.action === "mmc") {
    const what = p.arg === "h" ? "همه‌ی گفت‌وگوهایمان" : "همه‌ی چیزهایی که درباره‌ات یادداشت کرده‌ام";
    return showView(env, chatId, mid, `مطمئنی ${what} پاک شود؟ این کار برنمی‌گردد.`, await kb(env, uid, [[{ t: "✅ بله، پاک کن", a: "mmx", g: p.arg === "h" ? "h" : "m" }, { t: "↩️ نه", a: "mmv" }]]));
  }
  if (p.action === "mmx") {
    if (p.arg === "h") await mbForgetHistory(env, uid);
    else await mbMemClear(env, uid, puid);
    return mbMemoryView(env, chatId, mid, uid, "✅ پاک شد.");
  }
  return null;
}
