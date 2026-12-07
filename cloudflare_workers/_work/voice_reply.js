// ============================================================================
// Spoken answers in Telegram chat («ویس بده», «با صدا بگو», «صوتی جواب بده», «همیشه صوتی جواب بده»)
// ----------------------------------------------------------------------------
//  • intent: agrVoiceIntent (65-agent.mjs, cheap regex, no model call) — once / always on / always off
//  • actions in the ONE registry: chat.voice_reply and settings.voice_replies (agent_bot.js handlers → here), so the model can
//    ask for them too, with the agent's rate limit and audit
//  • the answer: the fastest model of the chain streams a SHORT spoken answer (parts/56-voice-fast.mjs, shared with the
//    platform), cut into ≤ 3 chunks; speech for each chunk starts as soon as it is written (≤ 2 at once); the chunks are joined
//    (each clip cleaned: no click/tail noise), encoded to OGG/Opus inside the Worker (opus_voice.js, libopus WASM) and sent
//    with sendVoice + a short caption: a real voice message (waveform bubble). If the voice cannot be made or sent → text.
//    VOICE_SEND_AS=audio (explicit opt-out only) sends the old WAV music file instead.
//  • «ویس بده» with no question speaks the last answer again (no model call, speech only)
//  • quota: the platform's shared VOICE allowance (aiQuota kind "voice": free AI_VOICE_DAILY 15, premium 60), plus the burst limiter
//  • length cap VF_MAX_SPEAK (≈ 40 s); any failure → the same answer as text (never a silent drop)
//  • «همیشه صوتی جواب بده»: per-student preference in the user's actor storage ("vr"); in that mode plain questions are spoken,
//    actions / navigation still run as usual, and when the voice allowance is used up the answer simply comes as text
// ============================================================================
const VR_CAPTION = 180;
const VR_SPOKEN =
  "این پاسخ به صورت پیام صوتی برای دانش‌آموز فرستاده می‌شود: فارسی محاوره‌ای، گرم و طبیعی، کوتاه (حداکثر چهار جملهٔ کوتاه؛ جملهٔ اول خودش جواب اصلی باشد)؛ " +
  "بدون فهرست، مارک‌داون، ایموجی یا فرمول طولانی؛ عددها و نمادها را طوری بنویس که راحت خوانده شوند.";
const VR_MSG = {
  on: "🎙 از این به بعد جواب پرسش‌هایت را صوتی می‌فرستم (با یک متن کوتاه).\nبرای برگشت به متن بنویس: «دیگه صوتی جواب نده».",
  off: "✍️ باشه، از این به بعد جواب‌ها متنی است. هر وقت خواستی بنویس «ویس بده».",
  what: "🎙 چی رو برات صوتی بگم؟ سؤالت را بنویس و آخرش بگو «ویس بده».",
  off_now: "پاسخ صوتی فعلاً فعال نیست؛ جوابت را متنی می‌فرستم.",
  rate: "⏳ کمی آهسته‌تر؛ چند ثانیه بعد دوباره بخواه.",
  text_fallback: "(پخش صوتی الان ممکن نشد؛ متنش این است.)",
  title: "پاسخ صوتی کاسپیر",
};

async function vrPref(env, uid) {
  const v = await ustore(env, uid).get("vr").catch(() => null);
  return !!(v && v.on);
}
async function vrSetPref(env, chatId, uid, on) {
  await ustore(env, uid).put("vr", { on: !!on, at: Date.now() }).catch(() => {});
  return sendMessage(env, chatId, on ? VR_MSG.on : VR_MSG.off);
}

// the conversation the spoken answer continues: the bot's conversation memory when present (memory_bot.js), else the short log
async function vrHistory(env, uid, message, q) {
  if (typeof mbContext === "function") {
    const m = await mbContext(env, uid, message, q).catch(() => null);
    if (m) return { history: (m.history || []).slice(-6), lines: m.lines || "" };
  }
  return { history: ((await ustore(env, uid).get("chat").catch(() => null)) || []).slice(-6), lines: "" };
}
async function vrRemember(env, uid, message, q, answer, sent) {
  if (typeof mbAppend === "function") {
    await mbAppend(env, uid, [
      { r: "u", t: q, id: message?.message_id },
      { r: "a", t: answer, id: sent?.message_id },
    ]).catch(() => null);
    return;
  }
  const st = ustore(env, uid);
  const h = ((await st.get("chat").catch(() => null)) || []).slice(-6);
  await st.put("chat", [...h, { role: "user", content: q }, { role: "assistant", content: answer.slice(0, 900) }].slice(-6)).catch(() => {});
}
const vrLastAnswer = (history) => [...(history || [])].reverse().find((h) => h && h.role === "assistant" && h.content)?.content || "";
const vrCaption = (t) => {
  const s = String(t || "").trim();
  return "🎙 " + (s.length > VR_CAPTION ? s.slice(0, s.lastIndexOf(" ", VR_CAPTION) > 60 ? s.lastIndexOf(" ", VR_CAPTION) : VR_CAPTION) + "…" : s);
};

// speech for ready text (the last answer again): ≤ 3 chunks, ≤ 2 at once
async function vrSpeakText(env, text) {
  const sp = vfSplitter({ minChars: 120, maxChunks: 3 });
  const chunks = [...sp.push(text), ...sp.flush()];
  const call = (u, init) => geminiFetchChain(env, u, init);
  const out = new Array(chunks.length);
  for (let i = 0; i < chunks.length; i += 2) {
    const part = await Promise.all(chunks.slice(i, i + 2).map((c) => vfTts({ call, env, text: c, signal: fetchTimeoutSignal(20000) || undefined }).catch(() => ({ ok: false }))));
    part.forEach((a, k) => (out[i + k] = a));
  }
  return { text: chunks.join(" "), audio: out };
}

// one Telegram upload (multipart, same token as tgRaw) → the sent message or null
async function vrUpload(env, method, chatId, field, blob, filename, caption, seconds, replyTo, extra = {}) {
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("caption", caption);
  if (seconds) fd.append("duration", String(Math.max(1, Math.round(seconds))));
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  if (replyTo) fd.append("reply_parameters", JSON.stringify({ message_id: replyTo, allow_sending_without_reply: true }));
  fd.append(field, blob, filename);
  infraCount("bot.tg");
  try {
    const sig = fetchTimeoutSignal(20000);
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST", body: fd, ...(sig ? { signal: sig } : {}) });
    const d = await r.json().catch(() => ({}));
    if (d && d.ok) return d.result || { ok: true };
    console.log(JSON.stringify({ evt: "voice_reply_send_failed", method, code: d?.error_code || r.status }));
  } catch {
    console.log(JSON.stringify({ evt: "voice_reply_send_failed", method, code: "network" }));
  }
  return null;
}
// the spoken answer → Telegram: a real VOICE message (OGG/Opus, sendVoice). Fallback is the caller's text answer, not a music file.
async function vrSendSpeech(env, chatId, parts, rate, caption, replyTo) {
  const wav = vfWav(parts, rate);                                     // cleaned clips joined with a short natural pause
  const seconds = (wav.length - 44) / (rate * 2);
  if (String(env.VOICE_SEND_AS || "").toLowerCase() === "audio") {
    return vrUpload(env, "sendAudio", chatId, "audio", new Blob([wav], { type: "audio/wav" }), "caspier.wav", caption, seconds, replyTo, { title: VR_MSG.title, performer: "کاسپیر" });
  }
  let ogg = null;
  try { ogg = opusEncodeOgg(wav.subarray(44), rate).ogg; } catch (e) { console.log(JSON.stringify({ evt: "voice_reply_opus_failed", error: String((e && e.message) || e).slice(0, 60) })); return null; }
  return vrUpload(env, "sendVoice", chatId, "voice", new Blob([ogg], { type: "audio/ogg" }), "caspier.ogg", caption, seconds, replyTo);
}

// The spoken answer. opts.auto = «همیشه صوتی» mode: on any limit the caller answers as text instead (returns undefined).
async function vrReply(env, ctx, chatId, uid, row, question, opts = {}) {
  uid = String(uid);
  const message = opts.message || null;
  const auto = !!opts.auto;
  const t0 = Date.now();
  if (!vfTtsModels(env).length) return auto ? undefined : sendMessage(env, chatId, VR_MSG.off_now).then(() => undefined);
  if (limited(`aiv:${uid}`, 4)) return auto ? undefined : sendMessage(env, chatId, VR_MSG.rate);
  const guard = await infraGuard(env).catch(() => null);
  if (guard && guard.degrade.ai) return auto ? undefined : sendMessage(env, chatId, `⚠️ ${INFRA_MSG.ai_busy}`);
  const mem = await vrHistory(env, uid, message, String(question || ""));
  const again = !String(question || "").trim();
  const last = again ? vrLastAnswer(mem.history) : "";
  if (again && !last) return sendMessage(env, chatId, VR_MSG.what);
  const pu = await platformUser(env, uid);
  const qErr = await aiQuota(env, uid, pu.ok ? pu.user_id : null, "voice");
  if (qErr) {
    if (auto) return undefined;
    return sendMessage(env, chatId, `⚠️ ${aiErrorText(qErr)}`, qErr === "rate_limited" ? { reply_markup: await kb(env, uid, [[{ t: "⭐ پرمیوم (سهمیه بیشتر)", a: "pm" }]]) } : {});
  }
  const seen = message ? react(env, chatId, message.message_id, "seen") : Promise.resolve(null);
  const rec = chatAction(env, chatId, "record_voice");
  const done = () => Promise.all([rec.stop(), seen]);
  let answer = "";
  let q = "";
  const pcm = [];
  let rate = 24000;
  if (again) {
    const s = await vrSpeakText(env, vfSpeakable(last));
    answer = s.text;
    s.audio.forEach((a, i) => {
      if (a && a.ok) {
        pcm[i] = a.pcm;
        rate = a.rate;
      }
    });
  } else {
    const g = aiGuardInput(cleanUserText(question, AI_GUARD_MAX));
    if (g.blocked || !g.text) {
      await done();
      return sendMessage(env, chatId, AI_GUARD_REFUSAL);
    }
    q = g.text;
    const sys = PRO_AI_SYS + "\n\n" + AI_GUARD_SYS + "\n\n" + VR_SPOKEN + (mem.lines && typeof MB_SYS === "string" ? `\n\n${MB_SYS}\n${mem.lines}` : "");
    const history = mem.history.map((h) => ({ role: h.role === "assistant" ? "model" : "user", parts: [{ text: String(h.content || "").slice(0, 700) }] })).filter((h) => h.parts[0].text);
    const sig = fetchTimeoutSignal(25000);
    const out = await vfTurn({
      call: (u, init) => geminiFetchChain(env, u, init),
      env,
      system: sys,
      history,
      text: q,
      tts: true,
      split: { minChars: 120, maxChunks: 3 },
      maxTokens: 500,
      signal: sig || undefined,
      guard: (x) => aiGuardOutput(brandSafe(String(x || "")), sys),
      emit: (ev) => {
        if (ev.t === "audio" && ev.pcm) {
          pcm[ev.i] = ev.pcm;
          rate = ev.rate;
        }
      },
    }).catch(() => ({ ok: false, error: "network" }));
    if (!out.ok) {
      await done();
      if (auto) return undefined;
      const code = out.res ? await geminiErrorCode(out.res) : out.error;
      return sendMessage(env, chatId, `⚠️ ${aiErrorText(code)}`);
    }
    answer = cleanAiText(out.answer);
  }
  const parts = pcm.filter(Boolean);
  let sent = null;
  if (parts.length) {
    sent = await vrSendSpeech(env, chatId, parts, rate, vrCaption(answer), message?.message_id);
  }
  await done();
  if (!sent) sent = await sendMessage(env, chatId, `${answer || AI_MSG.ai_unavailable}\n\n${VR_MSG.text_fallback}`).catch(() => null);
  if (q && answer) await vrRemember(env, uid, message, q, answer, sent);
  console.log(JSON.stringify({ evt: "voice_reply", ok: !!parts.length, chunks: parts.length, again, ms: Date.now() - t0 }));
  return sent;
}

// The hook at the top of proAiMessage: undefined = not ours, the normal text path continues.
async function vrIntercept(env, ctx, message, row, text) {
  const uid = String(message.from.id);
  const chatId = message.chat.id;
  const vi = agrVoiceIntent(text);
  if (vi && (vi.kind === "always_on" || vi.kind === "always_off")) {
    const on = vi.kind === "always_on";
    const out = await agbRun(env, ctx, chatId, uid, row, "settings.voice_replies", { state: on ? "on" : "off" }, { source: "intent" });
    if (on && vi.rest) return vrReply(env, ctx, chatId, uid, row, vi.rest, { message });
    return out;
  }
  if (vi && vi.kind === "once") {
    const out = await agbRun(env, ctx, chatId, uid, row, "chat.voice_reply", { text: vi.rest }, { source: "intent", message });
    return out === undefined ? undefined : out;
  }
  // «همیشه صوتی»: a plain question is spoken; actions and navigation keep their own path
  if (!(await vrPref(env, uid))) return undefined;
  if (String(text || "").trim().length < 2 || detectCoachIntent(text) || detectIntent(text) || agrNavIntent(text)) return undefined;
  return vrReply(env, ctx, chatId, uid, row, text, { auto: true, message });
}
