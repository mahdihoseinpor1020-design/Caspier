// ============================================================================
// think.js — Telegram's native visible «🤔 Thinking…» draft with its Stop button (Bot API 10.3).
//  • draft text is updated with one/two/three dots so the state is visible in Telegram without posting temporary chat messages
//  • can_stop: Telegram shows the Stop control; the press arrives as update.stopped_message_generation
//  • the stop update must NOT wait in the user's serial queue behind the very answer it wants to stop (CasperUserActor)
//  • a stopped answer is never sent and its tool calls are never run; the model request itself is left to finish
//    (aborting it would look like a model failure to the health counters)
//  • groups, or a server that refuses the draft: the old «typing…» action
// ============================================================================
const THINK_BEAT_MS = 1500;
const THINK_MAX_BEATS = 180;                      // ≈ 4.5 minutes, far beyond any model timeout
const THINK_STOPPED = Object.freeze({ stopped: true });
const THINK_STOP_TEXT = "⏹ متوقف کردم. هر وقت خواستی دوباره بپرس.";
const thinkRuns = new Map();                      // "chat:draft" → abort()

function thinkStart(env, chatId) {
  if (!(Number(chatId) > 0)) {
    const typing = chatAction(env, chatId, "typing");
    return { stopped: () => false, race: (p) => p, stop: () => typing.stop() };
  }
  const draftId = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 2147483646);
  const key = `${chatId}:${draftId}`;
  let done = false, stopped = false, beats = 0, timer = 0, typing = null, sending = false, wake;
  const halted = new Promise((resolve) => { wake = resolve; });
  const inflight = [];
  const beat = () => {
    if (done || sending) return;
    if (beats >= THINK_MAX_BEATS) { clearInterval(timer); return; }
    const text = `🤔 Thinking${".".repeat((beats++ % 3) + 1)}`;
    sending = true;
    inflight.push(tgRaw(env, "sendMessageDraft", { chat_id: chatId, draft_id: draftId, text, can_stop: true }, 4000)
      .then((r) => {
        sending = false;
        if (r && r.ok) return;
        clearInterval(timer);
        if (!done && !typing) typing = chatAction(env, chatId, "typing");
      })
      .catch(() => { sending = false; }));
  };
  const end = async () => {
    if (done) return;
    done = true;
    clearInterval(timer);
    thinkRuns.delete(key);
    await Promise.allSettled(inflight);
    if (typing) await typing.stop();
  };
  thinkRuns.set(key, () => { stopped = true; clearInterval(timer); wake(THINK_STOPPED); });
  beat();
  timer = setInterval(beat, THINK_BEAT_MS);
  return {
    stopped: () => stopped,
    race: (p) => { const q = Promise.resolve(p); q.catch(() => null); return stopped ? Promise.resolve(THINK_STOPPED) : Promise.race([q, halted]); },
    stop: end,
  };
}

// update.stopped_message_generation → stop that run. Some server builds send draft_id as a string; a private chat has
// one run at a time, so an unknown id still stops whatever is running for that chat.
function thinkCancel(info) {
  const chat = String(info?.chat?.id ?? "");
  if (!chat) return false;
  const exact = thinkRuns.get(`${chat}:${String(info.draft_id)}`);
  if (exact) { exact(); return true; }
  let hit = false;
  for (const [k, stop] of thinkRuns) if (k.startsWith(`${chat}:`)) { stop(); hit = true; }
  return hit;
}
