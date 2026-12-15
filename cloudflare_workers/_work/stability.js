// ---------------------------------------------------------------------------
// Stability rails (stability.js): every Telegram update is answered exactly once, and never with silence.
//  • stabDispatch: the webhook hands the update to the user's actor; a Durable Object failure is retried once with jitter,
//    then the update is handled inline in this Worker (no 500 → no Telegram re-delivery storm, no lost message).
//  • stabSeen: per-user dedupe of update_id in the actor's storage (Telegram re-delivers after a slow/failed webhook).
//  • stabFallbackReply: when handling throws, the student gets one gentle Persian line instead of nothing.
// ---------------------------------------------------------------------------
const STAB_ACTOR_WAIT_MS = 8000;
const STAB_SEEN_KEEP = 64;
const STAB_FALLBACK_TEXT = "ببخشید، همین الان یه مشکل کوچیک پیش اومد و نتونستم جوابت رو کامل بدم 🙏 چند ثانیه دیگه همون پیام رو دوباره بفرست.";
const STAB_FALLBACK_CB = "یه لحظه مشکل پیش اومد؛ دوباره بزن 🙏";

async function stabDispatch(rawHook, update, env, ctx, waitMs = STAB_ACTOR_WAIT_MS) {
  const uid = updateUserId(update);
  if (!uid) return "inline";
  for (let attempt = 0; attempt < 2; attempt++) {
    const job = actorStub(env, uid)
      .fetch("https://actor.internal/actor/update", { method: "POST", headers: { "Content-Type": "application/json" }, body: rawHook })
      .then(async (r) => {
        await r.arrayBuffer().catch(() => null);
        if (!r.ok) throw new Error(`actor HTTP ${r.status}`);
        return "ok";
      });
    let res;
    try {
      res = await withTimeout(job, waitMs);
    } catch (e) {
      console.warn(JSON.stringify({ evt: "actor_dispatch_failed", attempt, err: String(e?.message || e).slice(0, 120) }));
      if (attempt === 0) {
        await sleep(120 + Math.floor(Math.random() * 280));
        continue;
      }
      return "inline";
    }
    if (res === "__timeout__") ctx?.waitUntil?.(job.catch(() => {}));
    return "actor";
  }
  return "inline";
}

async function stabSeen(actor, id) {
  const n = Number(id);
  if (!Number.isFinite(n) || n <= 0) return false;
  const st = actor?.state?.storage;
  if (!Array.isArray(actor.__stabSeen)) {
    let arr = null;
    try {
      arr = st && typeof st.get === "function" ? await st.get("stab_seen") : null;
    } catch {}
    actor.__stabSeen = Array.isArray(arr) ? arr : [];
  }
  if (actor.__stabSeen.includes(n)) {
    console.log(JSON.stringify({ evt: "update_duplicate_skipped" }));
    return true;
  }
  actor.__stabSeen.push(n);
  if (actor.__stabSeen.length > STAB_SEEN_KEEP) actor.__stabSeen.splice(0, actor.__stabSeen.length - STAB_SEEN_KEEP);
  try {
    if (st && typeof st.put === "function") await st.put("stab_seen", actor.__stabSeen);
  } catch {}
  return false;
}

async function stabFallbackReply(env, update) {
  try {
    const cq = update?.callback_query;
    if (cq?.id) {
      await tgRaw(env, "answerCallbackQuery", { callback_query_id: cq.id, text: STAB_FALLBACK_CB, show_alert: false }, 6000);
      return true;
    }
    const m = update?.message;
    if (m?.chat?.id && m.chat.type === "private" && !m.successful_payment) {
      await tgRaw(env, "sendMessage", { chat_id: m.chat.id, text: STAB_FALLBACK_TEXT, reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } }, 6000);
      return true;
    }
  } catch {}
  return false;
}
