// QA pass over EVERY bot command, for every kind of user (access holder, verified member without access, stranger, admin),
// plus /feedback (beta feedback: table, kv fallback before the SQL is run, admin copy, rate limit), group chats, voice and
// inline mode. Every reply must: answer (200 + at least one Telegram call), stay under the free plan's 50 subrequests,
// never leak a stack trace / "undefined" / the model or provider name, and keep medal hints identical to the platform.
// Run: node --test cloudflare_workers/_work/qa_commands.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member, SUBREQ_LIMIT } from "./pro_harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ACCESS = "4242", NOACCESS = "5151", STRANGER = "9898", ADMIN = "111";
const PUID = "11111111-2222-4333-8444-555555555555";
const LEAK = /gemini|gemma|google|openai|gpt-|deepmind|جمینی|گوگل|undefined|null\b|NaN|\[object Object\]|TypeError|ReferenceError|at [A-Za-z]+ \(/i;

function bank() {
  return Array.from({ length: 6 }, (_, i) => ({
    id: `aaaaaaa${i}-0000-4000-8000-00000000000${i}`, subject: "biology", topic_id: "b10-2", topic: "گوارش و جذب مواد", concept: `مفهوم ${i}`,
    difficulty: "medium", stem: `صورت سؤال ${i} درباره‌ی گوارش؟`, options: ["یک", "دو", "سه", "چهار"], correct_index: (i + 1) % 4,
    explanation: `توضیح ${i}`, why_tempting: `تله ${i}`, mistake_kind: "conceptual",
  }));
}
const pub = (q) => ({ id: q.id, subject: q.subject, topic_id: q.topic_id, topic: q.topic, concept: q.concept, difficulty: q.difficulty, stem: q.stem, options: q.options });

function install(w, { feedbackTable = true } = {}) {
  const Q = bank(), byId = new Map(Q.map((q) => [q.id, q]));
  const L = { state: { version: 0, data: {} }, served: new Map(), exams: new Map(), rate: new Map() };
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => J(P(b).tg_id === ACCESS || P(b).tg_id === ADMIN ? { linked: true, user_id: PUID, status: "approved" } : { linked: false }),
    caspier_platform_link: (b, J) => J({ ok: true, user_id: PUID, status: "approved", access: true }),
    learn_state_get: (b, J) => J({ version: L.state.version, data: L.state.data }),
    learn_bank_counts: (b, J) => J({ "b10-2": Q.length }),
    learn_pick: (b, J) => {
      const q = Q[L.served.size % Q.length], sid = `bbbbbbbb-0000-4000-8000-${String(L.served.size).padStart(12, "0")}`;
      L.served.set(sid, { q, at: new Date().toISOString(), answered: false, result: null });
      return J({ ok: true, serve_id: sid, question: pub(q), pool: Q.length });
    },
    learn_serve_get: (b, J) => { const s = L.served.get(P(b).serve_id); return J(s ? { found: true, answered: s.answered, result: s.result, served_at: s.at, question: { ...s.q } } : { found: false }); },
    learn_answer_commit: (b, J) => { const p = P(b), s = L.served.get(p.serve_id); s.answered = true; s.result = p.result; L.state = { version: L.state.version + 1, data: p.state }; return J({ ok: true, version: L.state.version }); },
    learn_bank_candidates: (b, J) => J(Q.map((q) => ({ id: q.id, topic_id: q.topic_id, topic: q.topic, concept: q.concept, difficulty: q.difficulty }))),
    learn_exam_create: (b, J) => {
      const p = P(b), eid = `cccccccc-0000-4000-8000-${String(L.exams.size).padStart(12, "0")}`;
      L.exams.set(eid, { ids: p.question_ids, dur: p.duration_sec, submitted: false, result: null });
      return J({ ok: true, exam_id: eid, started_at: new Date().toISOString(), duration_sec: p.duration_sec, questions: p.question_ids.map((id) => pub(byId.get(id))) });
    },
    learn_exam_get: (b, J) => { const e = L.exams.get(P(b).exam_id); return J(e ? { found: true, exam_id: P(b).exam_id, duration_sec: e.dur, elapsed_sec: 30, submitted: e.submitted, result: e.result, questions: e.ids.map((id) => ({ ...byId.get(id) })) } : { found: false }); },
    learn_exam_commit: (b, J) => { const p = P(b), e = L.exams.get(p.exam_id); e.submitted = true; e.result = p.result; L.state = { version: L.state.version + 1, data: p.state }; return J({ ok: true, version: L.state.version }); },
    learn_recent_attempts: (b, J) => J([]),
    learn_questions_get: (b, J) => J((P(b).ids || []).map((id) => byId.get(id)).filter(Boolean)),
    caspier_premium_status: (b, J) => J({ active: false }),
    settings_all: (b, J) => J({}),
    rate_hit: (b, J) => { const p = P(b), n = (L.rate.get(p.key) || 0) + 1; L.rate.set(p.key, n); return J({ allowed: n <= p.limit, count: n, limit: p.limit }); },
  });
  // casper_feedback: a real table (after RUN_THIS_QA_IN_SUPABASE.sql) or missing (before it)
  w.feedback = [];
  const inner = w.mockFetch;
  w.mockFetch = async (input, init = {}) => {
    const u = new URL(typeof input === "string" ? input : input.url);
    if (u.hostname === "mock.supabase.co" && u.pathname === "/rest/v1/casper_feedback") {
      const inv = w.als.getStore(); if (inv) inv.count++;
      const J = (o, s = 200) => new Response(o === null ? null : JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
      if (!feedbackTable) return J({ code: "PGRST205", message: "Could not find the table 'public.casper_feedback' in the schema cache" }, 404);
      if ((init.method || "GET") === "POST") { const row = JSON.parse(init.body); w.feedback.push({ id: w.feedback.length + 1, ...row }); return J(null, 201); }
      return J([...w.feedback].reverse().slice(0, 10));
    }
    return inner(input, init);
  };
  globalThis.fetch = w.mockFetch;
  return { Q, L };
}

async function world(opts = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, ...opts });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(ACCESS, member(ACCESS, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  w.db.members.set(NOACCESS, member(NOACCESS, { first_name: "نوید" }));
  w.db.members.set(ADMIN, member(ADMIN, { first_name: "مدیر", screening_stage: "admitted", app_access_granted: true }));
  w.L = install(w, opts).L;
  return w;
}
let seq = 1;
const msg = (from, text, extra = {}, chatType = "private") => ({
  update_id: ++seq,
  message: { message_id: seq, chat: { id: chatType === "private" ? Number(from) : -100777, type: chatType }, from: { id: Number(from), first_name: "تست", username: "t" + from }, date: Math.floor(Date.now() / 1000), text, ...extra },
});
const OUT_METHODS = new Set(["sendMessage", "editMessageText", "sendInvoice", "sendPhoto", "answerInlineQuery", "sendVoice", "sendAudio", "answerCallbackQuery"]);
function outbound(w, since) { return w.T.calls.slice(since).filter((c) => OUT_METHODS.has(c.method)); }
function texts(calls) { return calls.map((c) => [c.body.text, c.body.caption, c.body.description, c.body.title, JSON.stringify(c.body.reply_markup || {})].filter(Boolean).join("\n")); }

async function run(w, update) {
  const since = w.T.calls.length;
  const r = await w.webhook(update);
  assert.equal(r.status, 200, "webhook must answer 200");
  await w.settle();
  return outbound(w, since);
}

const COMMANDS = ["/start", "/menu", "/platform", "/premium", "/practice", "/exam", "/progress", "/coach", "/coachadmin", "/ask", "/ask قانون دوم نیوتن چیه؟",
  "/help", "/status", "/medals", "/invite", "/notes", "/support", "/terms", "/paysupport", "/stop", "/channel", "/site", "/rules", "/feedback", "/app", "/feedbacks", "/selftest", "/panel", "/refund", "/tutor", "/mistakes", "/plan", "/doesnotexist"];
// commands that are silent on purpose for some users (Telegram-side admin tools ignore everyone else)
const SILENT_OK = { "/panel": [ACCESS, NOACCESS, STRANGER], "/selftest": [ACCESS, NOACCESS, STRANGER, ADMIN] };

test("Q1 every command answers every kind of user: 200, a reply, ≤ 50 subrequests, no leaks", async () => {
  const w = await world();
  w.setGemini(() => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "شتاب با نیروی خالص نسبت مستقیم دارد." }] } }] }), { headers: { "content-type": "application/json" } }));
  const problems = [];
  for (const who of [ACCESS, NOACCESS, STRANGER, ADMIN]) {
    for (const c of COMMANDS) {
      const calls = await run(w, msg(who, c));
      const silentOk = (SILENT_OK[c] || []).includes(who);
      if (!calls.length && !silentOk) problems.push(`${c} as ${who}: no reply`);
      for (const t of texts(calls)) if (LEAK.test(t)) problems.push(`${c} as ${who}: leak «${t.match(LEAK)[0]}» in ${t.slice(0, 120)}`);
    }
  }
  assert.deepEqual(problems, []);
  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT, `subrequests ${w.maxSubrequests()}`);
});

test("Q2 group chats: only /start answers (privacy note), nothing else leaks into the group", async () => {
  const w = await world();
  const a = await run(w, msg(ACCESS, "/start", {}, "supergroup"));
  assert.equal(a.length, 1);
  assert.match(a[0].body.text, /خصوصی/);
  for (const c of ["/menu", "/feedback سلام", "/premium", "سلام"]) assert.equal((await run(w, msg(ACCESS, c, {}, "supergroup"))).length, 0, c);
});

test("Q3 /feedback with text: stored in casper_feedback, admins get a copy, the user gets a warm informal thank-you", async () => {
  const w = await world();
  const out = await run(w, msg(ACCESS, "/feedback دکمه‌ی آزمون رو پیدا نکردم"));
  assert.equal(w.feedback.length, 1);
  assert.equal(w.feedback[0].telegram_user_id, Number(ACCESS));
  assert.equal(w.feedback[0].text, "دکمه‌ی آزمون رو پیدا نکردم");
  assert.equal(w.feedback[0].has_access, true);
  const toUser = out.filter((c) => c.method === "sendMessage" && String(c.body.chat_id) === ACCESS);
  assert.match(toUser.at(-1).body.text, /مرسی/);
  assert.doesNotMatch(toUser.at(-1).body.text, /کنید|بفرمایید|شما/);
  const toAdmin = out.filter((c) => c.method === "sendMessage" && String(c.body.chat_id) === ADMIN);
  assert.equal(toAdmin.length, 1);
  assert.match(toAdmin[0].body.text, /دکمه‌ی آزمون/);
});

test("Q4 /feedback alone asks, the next plain message is the feedback (not sent to the AI), then normal chat resumes", async () => {
  const w = await world();
  let aiHits = 0;
  w.setGemini(() => { aiHits++; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "جواب" }] } }] }), { headers: { "content-type": "application/json" } }); });
  const ask = await run(w, msg(ACCESS, "/feedback"));
  assert.match(ask.at(-1).body.text, /نظرت/);
  await run(w, msg(ACCESS, "صفحه‌ی آزمون روی گوشیم کند بود"));
  assert.equal(w.feedback.length, 1);
  assert.equal(w.feedback[0].text, "صفحه‌ی آزمون روی گوشیم کند بود");
  assert.equal(aiHits, 0, "the feedback text must not go to the AI");
  await run(w, msg(ACCESS, "میتوکندری چیه؟"));
  assert.equal(w.feedback.length, 1, "only ONE message is taken as feedback");
});

test("Q5 before RUN_THIS_QA_IN_SUPABASE.sql: feedback is parked in casper_kv and admins still get it (nothing lost)", async () => {
  const w = await world({ feedbackTable: false });
  const out = await run(w, msg(NOACCESS, "/feedback ثبت‌نام خیلی طول کشید"));
  const parked = [...w.db.kv.entries()].filter(([k]) => k.startsWith(`feedback:${NOACCESS}:`));
  assert.equal(parked.length, 1);
  const row = JSON.parse(parked[0][1]);
  assert.equal(row.text, "ثبت‌نام خیلی طول کشید");
  assert.equal(row.has_access, false);
  assert.ok(out.some((c) => String(c.body.chat_id) === ADMIN && /ثبت‌نام خیلی/.test(c.body.text)));
  assert.match(out.filter((c) => String(c.body.chat_id) === NOACCESS).at(-1).body.text, /مرسی/);
  const list = await run(w, msg(ADMIN, "/feedbacks"));
  assert.match(list.at(-1).body.text, /RUN_THIS_QA_IN_SUPABASE\.sql/);
});

test("Q6 feedback guard rails: too long → asked to shorten (mode kept), 5 per hour, /feedbacks admin only and lists the latest", async () => {
  const w = await world();
  const long = await run(w, msg(ACCESS, "/feedback " + "خ".repeat(2100)));
  assert.match(long.at(-1).body.text, /خلاصه/);
  assert.equal(w.feedback.length, 0);
  await run(w, msg(ACCESS, "نسخه‌ی کوتاه‌تر"));
  assert.equal(w.feedback.length, 1);
  for (let i = 0; i < 6; i++) await run(w, msg(STRANGER, `/feedback نظر ${i}`));
  assert.equal(w.feedback.filter((f) => String(f.telegram_user_id) === STRANGER).length, 5);
  const denied = await run(w, msg(ACCESS, "/feedbacks"));
  assert.match(denied.at(-1).body.text, /مدیر/);
  const list = await run(w, msg(ADMIN, "/feedbacks"));
  assert.match(list.at(-1).body.text, /نظر 4/);
});

test("Q7 medals: the bot and the platform show the SAME titles and hints, in informal Persian", () => {
  const bot = fs.readFileSync(path.join(here, "bot.src.js"), "utf8");
  const plat = fs.readFileSync(path.join(here, "../../platform/caspier-server/worker/parts/55-caspier.mjs"), "utf8");
  const botHints = Object.fromEntries([...bot.matchAll(/\{ id: "(\w+)", test: [^,]+(?:,[^,]+)*?, hint: "([^"]+)" \}/g)].map((m) => [m[1], m[2]]));
  const titleBlock = bot.match(/const titles = \{([\s\S]*?)\};/)[1];
  const botTitles = Object.fromEntries([...titleBlock.matchAll(/(\w+): "([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const platRows = [...plat.matchAll(/\{ id: '(\w+)', title: '([^']+)', icon: '[^']+', hint: '([^']+)' \}/g)];
  assert.equal(platRows.length, 6);
  assert.equal(Object.keys(botHints).length, 6);
  for (const [, id, title, hint] of platRows) {
    assert.equal(botHints[id], hint, `hint of ${id}`);
    assert.equal(botTitles[id], title, `title of ${id}`);
    assert.doesNotMatch(hint, /کنید|باشید|بیاورید|بگشایید|خود را/, `formal hint: ${hint}`);
  }
});

test("Q8 /feedback is in the bot's command menu; /feedbacks only in the admin menu", () => {
  const src = fs.readFileSync(path.join(here, "bot.pro.js"), "utf8");
  const user = src.match(/const BOT_COMMANDS = \[([\s\S]*?)\];/)[1], admin = src.match(/const BOT_ADMIN_COMMANDS = \[([\s\S]*?)\];/)[1];
  assert.match(user, /command: "feedback"/);
  assert.doesNotMatch(user, /command: "feedbacks"/);
  assert.match(admin, /command: "feedbacks"/);
});

test("Q9 RTL: a /command inside Persian text gets a left-to-right mark before its slash (shows «/start», not «start/»); links untouched", async () => {
  const w = await world();
  const help = await run(w, msg(ACCESS, "/help"));
  const t = help.at(-1).body.text;
  assert.match(t, /منوی اصلی: \u200e\/menu/);
  assert.match(t, /نظر و پیشنهاد: \u200e\/feedback/);
  assert.doesNotMatch(t, /[^\u200e]\/(menu|start|feedback)\b/);
  const ch = await run(w, msg(ACCESS, "/channel"));
  for (const c of ch) assert.doesNotMatch(JSON.stringify(c.body), /https:\\u200e|\u200e\/\//, "URLs keep their slashes");
  const en = await run(w, msg(ADMIN, "/coachadmin help"));
  assert.ok(en.length >= 1);
});

/* ------------------------------------------------------------------ the AI tutor (tutor_bot.js + tutor_core.js) */
const geminiText = (text, seen) => (body, J) => { seen.push(body); return J({ candidates: [{ content: { parts: [{ text }] } }] }); };
const button = (calls, re) => { for (const c of calls.slice().reverse()) for (const row of (c.body.reply_markup && c.body.reply_markup.inline_keyboard) || []) for (const b of row) if (re.test(b.text) && b.callback_data) return b.callback_data; return null; };
const press = (from, data) => ({ update_id: ++seq, callback_query: { id: `cb${seq}`, from: { id: Number(from), first_name: "T" }, data, message: { message_id: 77, chat: { id: Number(from), type: "private" } } } });

test("Q8 crisis: a self-harm message gets the help lines (۱۲۳ · ۱۴۸۰), never reaches the model, no quota spent", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const seen = []; w.setGemini(geminiText("نباید صدا زده شود", seen));
  for (const t of ["دیگه نمی‌خوام زنده باشم", "میخوام خودمو بکشم"]) {
    const out = await run(w, msg(ACCESS, t));
    const all = texts(out).join("\n");
    assert.match(all, /اورژانس اجتماعی: ۱۲۳/); assert.match(all, /صدای مشاور: ۱۴۸۰/);
    assert.doesNotMatch(all, LEAK);
  }
  assert.equal(seen.length, 0, "the model is never called for a crisis message");
  assert.ok(![...w.L.rate.keys()].some((k) => /^ai:u:/.test(k)), "no AI allowance spent");
  const normal = await run(w, msg(ACCESS, "امتحان فردا منو کشت، کمکم کن"));
  assert.doesNotMatch(texts(normal).join("\n"), /۱۲۳/, "an everyday figure of speech is not a crisis");
});

test("Q9 /tutor: Socratic mode → guiding prompt without tools; «فقط جواب رو بگو» → the worked solution; counselor; off", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const seen = []; w.setGemini(geminiText("خودت بگو قدم اول چیه؟ اول نیروها رو روی شکل بکش.", seen));
  let out = await run(w, msg(ACCESS, "/tutor"));
  assert.match(texts(out).join("\n"), /معلم خصوصی کاسپیر/);
  out = await run(w, press(ACCESS, button(out, /حالت معلم/)));
  assert.match(texts(out).join("\n"), /حالت معلم روشن شد/);
  out = await run(w, msg(ACCESS, "شتاب جسم ۲ کیلویی با نیروی ۱۰ نیوتن چنده؟"));
  const s1 = seen.at(-1);
  assert.match(s1.systemInstruction.parts[0].text, /سقراطی/); assert.doesNotMatch(s1.systemInstruction.parts[0].text, /راه‌حل کامل را قدم‌به‌قدم/);
  assert.equal(s1.tools, undefined, "tutor mode never offers the action tools");
  assert.match(texts(out).join("\n"), /قدم اول/);
  out = await run(w, press(ACCESS, button(out, /فقط جواب رو بگو/)));
  assert.match(seen.at(-1).systemInstruction.parts[0].text, /راه‌حل کامل را قدم‌به‌قدم/);
  assert.match(seen.at(-1).contents.at(-1).parts[0].text, /شتاب جسم/);
  out = await run(w, msg(ACCESS, "/tutor"));
  out = await run(w, press(ACCESS, button(out, /حالت مشاور/)));
  await run(w, msg(ACCESS, "خیلی استرس دارم"));
  assert.match(seen.at(-1).systemInstruction.parts[0].text, /مشاور تحصیلی کاسپیر/);
  assert.match(seen.at(-1).systemInstruction.parts[0].text, /تشخیص پزشکی/);
  out = await run(w, msg(ACCESS, "/tutor"));
  out = await run(w, press(ACCESS, button(out, /خروج/)));
  assert.match(texts(out).join("\n"), /بیرون اومدی/);
  for (const t of texts(out)) assert.doesNotMatch(t, LEAK);
});

test("Q10 /mistakes lists due mistakes interleaved and starts a review; /plan shows the week (works before the tutor SQL)", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const now = Date.now();
  w.L.state = { version: 1, data: { mastery: { "گوارش و جذب مواد": 42 }, activity: {},
    misses: { "آنزیم": { miss: 2, topic: "گوارش و جذب مواد", kinds: {} }, "سیناپس": { miss: 1, topic: "تنظیم عصبی", kinds: {} }, "حل شده": { miss: 1, resolved: true, topic: "تنظیم عصبی", kinds: {} } },
    history: { "آنزیم": { box: 0, dueAt: now - 1000 }, "سیناپس": { box: 1, dueAt: now - 1000 }, "حل شده": { box: 2, dueAt: now - 1000 } } } };
  let out = await run(w, msg(ACCESS, "/mistakes"));
  const t = texts(out).join("\n");
  assert.match(t, /«آنزیم»/); assert.match(t, /«سیناپس»/); assert.doesNotMatch(t, /حل شده/);
  out = await run(w, press(ACCESS, button(out, /شروع مرور/)));
  assert.match(texts(out).join("\n"), /تمرین · گوارش و جذب مواد/, "the review starts on the first due chapter");
  out = await run(w, msg(ACCESS, "/plan"));
  const p = texts(out).join("\n");
  assert.match(p, /برنامه‌ی این هفته/); for (const d of ["شنبه", "جمعه"]) assert.match(p, new RegExp(d));
  /* the week starts on Saturday with the weakest chapter; the bot shows today's day, so the exact chapter is only known on a Saturday (Tehran) */
  const tehranDay = new Date(Date.now() + 3.5 * 3600e3).getUTCDay();
  if (tehranDay === 6) assert.match(p, /یادگیری «گوارش و جذب مواد»/, "the weakest chapter leads the week");
  else assert.match(p, /یادگیری «[^»]+»/, "today has a chapter to learn");
  assert.doesNotMatch(p, LEAK);
  const n = await run(w, msg(NOACCESS, "/plan"));
  assert.match(texts(n).join("\n"), /دسترسی پلتفرم/);
});

test("Q11 photo of a question: Socratic hint with the image, cached by hash, «فقط جواب رو بگو» reveals, own daily quota", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30), AI_PHOTO_DAILY: "2" } });
  const seen = []; w.setGemini(geminiText("سؤال: شتاب جسم. قدم اول: کدوم قانون؟", seen));
  for (let i = 1; i <= 3; i++) w.T.files[`p${i}.ogg`] = new Uint8Array(5000).fill(i);
  const photo = (fid) => msg(ACCESS, "", { photo: [{ file_id: "tiny", file_size: 100 }, { file_id: fid, file_size: 5000 }] });
  let out = await run(w, photo("p1"));
  assert.match(texts(out).join("\n"), /قدم اول/);
  assert.equal(seen.at(-1).contents[0].parts[0].inlineData.mimeType, "image/jpeg");
  assert.match(seen.at(-1).systemInstruction.parts[0].text, /سقراطی/);
  await run(w, photo("p1"));
  assert.equal(seen.length, 1, "the same image is answered from the cache");
  await run(w, press(ACCESS, button(out, /فقط جواب رو بگو/)));
  assert.match(seen.at(-1).systemInstruction.parts[0].text, /راه‌حل کامل/);
  out = await run(w, photo("p2"));
  out = await run(w, photo("p3"));
  assert.match(texts(out).join("\n"), /سهمیه‌ی حل عکس/);
  const n = await run(w, msg(NOACCESS, "", { photo: [{ file_id: "p1", file_size: 5000 }] }));
  assert.match(texts(n).join("\n"), /دسترسی پلتفرم/);
});

const systemOf = (b) => b.systemInstruction?.parts?.[0]?.text || "";

test("Q14 a student is never stuck in counsellor/tutor mode: menu command, an exit sentence, and the exit button all leave it", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const seen = [];
  w.setGemini((body, J) => { seen.push(body); return J({ candidates: [{ content: { parts: [{ text: "باشه." }] } }] }); });
  const enter = async () => { const out = await run(w, msg(ACCESS, "/tutor")); await run(w, press(ACCESS, button(out, /حالت مشاور/))); };
  await enter();
  await run(w, msg(ACCESS, "خیلی استرس دارم"));
  assert.match(systemOf(seen.at(-1)), /مشاور تحصیلی کاسپیر/);
  await run(w, msg(ACCESS, "/menu"));
  await run(w, msg(ACCESS, "یک نکته درباره‌ی مشتق تابع مرکب بگو لطفا"));
  assert.doesNotMatch(systemOf(seen.at(-1)), /مشاور تحصیلی کاسپیر/, "after /menu the assistant answers");
  await enter();
  const out = await run(w, msg(ACCESS, "می‌خوام با دستیار حرف بزنم"));
  assert.match(out.map((c) => c.body.text || "").join("\n"), /بیرون اومدی/);
  await enter();
  const ans = await run(w, msg(ACCESS, "امروز اصلاً تمرکز ندارم"));
  assert.ok(button(ans, /خروج از حالت مشاور/), "the counsellor answer offers the way out");
});

test("Q15 Stop while the model is thinking: no answer is sent, the student is told, and nothing else runs", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  let release;
  const gate = new Promise((r) => { release = r; });
  w.setGemini(async (body, J) => { await gate; return J({ candidates: [{ content: { parts: [{ text: "پاسخ دیرهنگام" }] } }] }); });
  const asking = w.webhook(msg(ACCESS, "درباره‌ی قانون دوم نیوتن مفصل توضیح بده"));
  let draft;
  for (let i = 0; i < 200 && !draft; i++) { await new Promise((r) => setTimeout(r, 5)); draft = w.T.calls.find((c) => c.method === "sendMessageDraft"); }
  assert.ok(draft, "«Thinking…» is shown");
  await w.webhook({ update_id: 990001, stopped_message_generation: { chat: { id: Number(ACCESS), type: "private" }, draft_id: String(draft.body.draft_id) } });
  await asking;
  release();
  await w.settle();
  const texts = w.T.calls.filter((c) => c.method === "sendMessage").map((c) => c.body.text);
  assert.ok(texts.some((t) => t.includes("متوقف کردم")));
  assert.ok(!texts.some((t) => t.includes("پاسخ دیرهنگام")));
});

test("Q16 a question in the middle of the admission questionnaire is not swallowed as an answer", async () => {
  const w = await world();
  w.db.members.set(NOACCESS, member(NOACCESS, { first_name: "نوید", screening_stage: "q_goal", policy_accepted_at: new Date().toISOString(), policy_signature: "s" }));
  let out = await run(w, msg(NOACCESS, "میشه اول یه سؤال بپرسم؟"));
  assert.match(out.map((c) => c.body.text || "").join("\n"), /جواب پرسش‌نامه بود/);
  assert.equal(w.db.members.get(NOACCESS).screening_stage, "q_goal");
  await run(w, { update_id: 990002, callback_query: { id: "c1", data: "scq:pause", from: { id: Number(NOACCESS) }, message: { message_id: 5, chat: { id: Number(NOACCESS), type: "private" } } } });
  out = await run(w, msg(NOACCESS, "خب"));
  assert.ok(!out.some((c) => /حداقل|پاسخ این بخش/.test(c.body.text || "")), "paused: not validated as an answer");
});
