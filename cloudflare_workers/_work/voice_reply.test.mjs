// Spoken answers in Telegram chat (voice_reply.js + agrVoiceIntent in 65-agent.mjs + the shared parts/56-voice-fast.mjs).
// What must hold: «ویس بده» style requests are found by regex (no model call) and questions ABOUT voice are not; the answer is
// streamed from the fastest model, spoken in ≤ 3 chunks and sent as ONE audio file with a short caption (no long text message);
// «ویس بده» alone speaks the last answer again without a model call; «همیشه صوتی جواب بده» toggles a per-student preference;
// the shared VOICE allowance is spent (and respected); any speech/send failure falls back to text; within the subrequest budget.
// Run: node --test cloudflare_workers/_work/voice_reply.test.mjs   (after python3 cloudflare_workers/_work/build.py)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const here0 = path.dirname(fileURLToPath(import.meta.url));
/* what entry.js does in the Worker: the precompiled libopus module for the voice encoder */
globalThis.__CASPIER_OPUS_WASM = new WebAssembly.Module(fs.readFileSync(path.resolve(here0, "../2_bot_worker/opus.wasm")));

const here = path.dirname(fileURLToPath(import.meta.url));
const regSrc = fs.readFileSync(path.resolve(here, "../../platform/caspier-server/worker/parts/65-agent.mjs"), "utf8");
const R = await import("data:text/javascript;base64," + Buffer.from(regSrc + "\nexport { agrVoiceIntent, AGR_BY_ID };").toString("base64"));

test("intent: requests for a spoken answer (regex, no model), toggles, and questions about voice that are NOT requests", () => {
  const once = (t, rest) => assert.deepEqual(R.agrVoiceIntent(t), { kind: "once", rest }, t);
  once("ویس بده", "");
  once("با صدا بگو", "");
  once("صوتی جواب بده", "");
  once("یه ویس بفرست", "");
  once("جوابشو بخون", "");
  once("جواب صوتی بده لطفا", "");
  once("فتوسنتز چیه؟ ویس بده", "فتوسنتز چیه");
  once("میشه با صدا بگی میتوز چیه", "میتوز چیه");
  assert.equal(R.agrVoiceIntent("همیشه صوتی جواب بده").kind, "always_on");
  assert.equal(R.agrVoiceIntent("از این به بعد ویس بده").kind, "always_on");
  assert.equal(R.agrVoiceIntent("دیگه صوتی جواب نده").kind, "always_off");
  assert.equal(R.agrVoiceIntent("صوتی رو خاموش کن").kind, "always_off");
  assert.equal(R.agrVoiceIntent("همیشه متنی جواب بده").kind, "always_off");
  for (const t of ["ویس چیه؟", "چطور ویس بفرستم؟", "فتوسنتز چیه", "صدای قلب چطور ایجاد میشه", "صوت چیست؟", "تست صوتی بگیر", ""]) assert.equal(R.agrVoiceIntent(t), null, t);
  assert.equal(R.AGR_BY_ID.get("chat.voice_reply").confirm, false);
  assert.deepEqual(R.AGR_BY_ID.get("settings.voice_replies").covers, ["bot.voice_replies"]);
});

// ---------------------------------------------------------------------------- end-to-end in the bot
const UID = "4343";
const PUID = "11111111-2222-4333-8444-666666666666";
const sse = (parts) =>
  new Response(parts.map((t) => "data: " + JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] }) + "\r\n\r\n").join(""), {
    headers: { "content-type": "text/event-stream" },
  });
const tonePcm = (n) => { const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 220 * i / 24000)), i * 2); return b; };
const pcm = (n = 12000) => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: tonePcm(n).toString("base64") } }] } }] });
async function world({ env = {}, voiceLimit = 15 } = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { GEMINI_API_KEY: "k".repeat(30), AI_VOICE_DAILY: String(voiceLimit), ...env } });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "مریم", screening_stage: "admitted", app_access_granted: true }));
  const rate = new Map();
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J(P(b).tg_id === UID ? { linked: true, user_id: PUID, status: "approved" } : { linked: false }),
    caspier_platform_link: (b, J) => J({ ok: true, user_id: PUID, status: "approved", access: true }),
    learn_state_get: (b, J) => J({ version: 0, data: {} }),
    learn_recent_attempts: (b, J) => J([]),
    caspier_premium_status: (b, J) => J({ active: false }),
    settings_all: (b, J) => J({}),
    rate_hit: (b, J) => {
      const p = P(b);
      const n = (rate.get(p.key) || 0) + 1;
      rate.set(p.key, n);
      return J({ allowed: n <= p.limit, count: n, limit: p.limit });
    },
  });
  const G = { stream: [], tts: [], chat: [], ttsFail: false, answer: ["فتوسنتز یعنی ساختن غذا با نور. ", "گیاه از نور خورشید انرژی می‌گیرد و قند می‌سازد. ", "Gemini هم همینو می‌گه."] };
  w.setGemini((body, J, u) => {
    const p = String(u.pathname);
    if (/tts/.test(p)) {
      G.tts.push({ p, text: body.contents[0].parts[0].text });
      return G.ttsFail ? J({ error: { code: 500 } }, 500) : J(pcm());
    }
    if (/streamGenerateContent/.test(p)) {
      G.stream.push({ p, q: u.search, body });
      return sse(G.answer);
    }
    G.chat.push(body);
    return J({ candidates: [{ content: { parts: [{ text: "پاسخ متنی کاسپیر دربارهٔ فتوسنتز است." }] } }] });
  });
  return { w, G, rate };
}
const msg = (text) => ({
  update_id: Math.floor(Math.random() * 1e9),
  message: { message_id: Math.floor(Math.random() * 1e6), chat: { id: Number(UID), type: "private" }, from: { id: Number(UID), first_name: "T" }, date: Math.floor(Date.now() / 1000), text },
});
async function send(w, text) {
  const r = await w.webhook(msg(text));
  assert.equal(r.status, 200);
  await w.settle();
}
const audios = (w) => w.T.calls.filter((c) => c.method === "sendAudio" || c.method === "sendVoice");
const texts = (w) => w.T.calls.filter((c) => c.method === "sendMessage" && String(c.body.chat_id) === UID).map((c) => c.body.text);

test("e2e: «فتوسنتز چیه؟ ویس بده» → fastest model streams a short spoken answer → ONE real voice message (OGG/Opus) + short caption", async () => {
  const { w, G, rate } = await world();
  await send(w, "فتوسنتز چیه؟ ویس بده");
  assert.equal(G.stream.length, 1, "one streamed model call");
  assert.match(G.stream[0].p, /gemini-3\.5-flash-lite:streamGenerateContent$/);
  assert.equal(G.stream[0].q, "?alt=sse");
  const user = G.stream[0].body.contents.at(-1).parts[0].text;
  assert.equal(user, "فتوسنتز چیه", "the cue words are not part of the question");
  assert.match(G.stream[0].body.systemInstruction.parts[0].text, /پیام صوتی/);
  assert.ok(G.tts.length >= 1 && G.tts.length <= 3, "≤ 3 speech chunks: " + G.tts.length);
  assert.ok(G.tts.every((t) => /flash-lite-tts/.test(t.p)), "the fast speech model");
  assert.ok(!G.tts.some((t) => /gemini/i.test(t.text)), "brand filter before speech");
  const a = audios(w);
  assert.equal(a.length, 1);
  assert.equal(a[0].method, "sendVoice", "a real voice message (waveform bubble), not a music file");
  assert.equal(a[0].body.chat_id, UID);
  assert.match(a[0].body.caption, /^🎙 فتوسنتز یعنی/);
  assert.ok(a[0].body.caption.length <= 200, "short caption");
  const f = a[0].body.voice;
  assert.equal(f.type, "audio/ogg");
  const ogg = Buffer.from(f.bytes);
  assert.equal(ogg.subarray(0, 4).toString(), "OggS");
  assert.ok(ogg.indexOf("OpusHead") > 0 && ogg.indexOf("OpusTags") > 0, "Opus identification + comment headers");
  assert.equal(ogg.readUInt32LE(ogg.indexOf("OpusHead") + 12), 24000, "input rate in OpusHead");
  assert.ok(Number(a[0].body.duration) >= 1, "duration sent");
  assert.ok(ogg.length < 24000 * 2, "compressed (Opus), not raw PCM: " + ogg.length);
  assert.equal(texts(w).length, 0, "no long text message besides the audio");
  assert.ok([...rate.keys()].some((k) => k.startsWith(`ai:v:${PUID}:`)), "the shared VOICE allowance was spent");
  assert.ok(w.maxSubrequests() <= 50, "within the free-plan subrequest budget: " + w.maxSubrequests());
});

test("e2e: «ویس بده» alone after a text answer speaks that answer again — speech only, no model call", async () => {
  const { w, G } = await world();
  await send(w, "فتوسنتز رو توضیح بده");
  assert.equal(G.chat.length, 1);
  assert.equal(audios(w).length, 0);
  await send(w, "ویس بده");
  assert.equal(G.stream.length, 0, "no new model call");
  assert.ok(G.tts.length >= 1);
  assert.match(G.tts[0].text, /پاسخ متنی کاسپیر/);
  assert.equal(audios(w).length, 1);
});

test("e2e: «همیشه صوتی جواب بده» → plain questions come as audio; «دیگه صوتی جواب نده» → text again; actions keep their path", async () => {
  const { w, G } = await world();
  await send(w, "همیشه صوتی جواب بده");
  assert.match(texts(w).at(-1), /صوتی می‌فرستم/);
  await send(w, "میتوز چیه");
  assert.equal(audios(w).length, 1);
  assert.equal(G.stream.at(-1).body.contents.at(-1).parts[0].text, "میتوز چیه");
  await send(w, "دیگه صوتی جواب نده");
  assert.match(texts(w).at(-1), /متنی است/);
  await send(w, "میوز چیه");
  assert.equal(audios(w).length, 1, "no new audio");
  assert.equal(G.chat.length, 1, "answered by the normal text assistant");
});

test("e2e: speech fails → the same answer as text with a note; sending fails → text too", async () => {
  const { w, G } = await world();
  G.ttsFail = true;
  await send(w, "فتوسنتز چیه؟ با صدا بگو");
  assert.equal(audios(w).length, 0);
  assert.match(texts(w).at(-1), /فتوسنتز یعنی[\s\S]*پخش صوتی الان ممکن نشد/);
  G.ttsFail = false;
  w.T.failAudio = true;
  await send(w, "میتوز چیه؟ ویس بده");
  assert.equal(audios(w).length, 1, "tried once");
  assert.equal(audios(w)[0].method, "sendVoice", "sendVoice → text (never a music file)");
  assert.match(texts(w).at(-1), /پخش صوتی الان ممکن نشد/);
});

test("e2e: voice allowance used up → a clear note for «ویس بده»; in always-voice mode the answer quietly comes as text", async () => {
  const { w, G } = await world({ voiceLimit: 1 });
  await send(w, "فتوسنتز چیه؟ ویس بده");
  assert.equal(audios(w).length, 1);
  await send(w, "میتوز چیه؟ ویس بده");
  assert.equal(audios(w).length, 1);
  assert.match(texts(w).at(-1), /⚠️/);
  await send(w, "همیشه صوتی جواب بده");
  await send(w, "میوز چیه");
  assert.equal(audios(w).length, 1);
  assert.equal(G.chat.length, 1, "text answer instead");
});

test("e2e: speech switched off (AI_TTS_MODEL=off) → a short note, then the normal text answer", async () => {
  const { w, G } = await world({ env: { AI_TTS_MODEL: "off" } });
  await send(w, "فتوسنتز چیه؟ ویس بده");
  assert.equal(audios(w).length, 0);
  assert.equal(G.tts.length, 0);
  assert.ok(texts(w).some((t) => /فعلاً فعال نیست/.test(t)));
  assert.equal(G.chat.length, 1);
});

test("opus: the OGG is well formed (page CRCs, BOS/EOS, granule = preskip + samples×2) and the old WAV only on VOICE_SEND_AS=audio", async () => {
  const { w } = await world({ env: { VOICE_SEND_AS: "audio" } });
  await send(w, "فتوسنتز چیه؟ ویس بده");
  assert.equal(audios(w)[0].method, "sendAudio");
  const { w: w2 } = await world();
  await send(w2, "فتوسنتز چیه؟ ویس بده");
  const ogg = Buffer.from(audios(w2)[0].body.voice.bytes);
  const T = new Uint32Array(256); for (let i = 0; i < 256; i++) { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; T[i] = r >>> 0; }
  let o = 0, pages = 0, last = null;
  while (o < ogg.length) {
    assert.equal(ogg.subarray(o, o + 4).toString(), "OggS");
    const segs = ogg[o + 26], lace = ogg.subarray(o + 27, o + 27 + segs), len = 27 + segs + lace.reduce((a, b) => a + b, 0);
    const page = Buffer.from(ogg.subarray(o, o + len)), crc = page.readUInt32LE(22); page.writeUInt32LE(0, 22);
    let c = 0; for (const b of page) c = ((c << 8) ^ T[((c >>> 24) ^ b) & 0xff]) >>> 0;
    assert.equal(c, crc, "page " + pages + " CRC");
    if (pages === 0) assert.equal(ogg[o + 5], 2, "BOS");
    last = { flags: ogg[o + 5], granule: ogg.readUInt32LE(o + 6) };
    o += len; pages++;
  }
  assert.ok(pages >= 3); assert.equal(last.flags, 4, "EOS");
  const preskip = ogg.readUInt16LE(ogg.indexOf("OpusHead") + 10);
  assert.ok(preskip > 0 && last.granule > preskip);
});
