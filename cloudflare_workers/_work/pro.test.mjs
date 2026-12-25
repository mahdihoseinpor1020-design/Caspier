// Bot Pro layer: signed home menu, in-bot practice & exams on the shared learning bank, AI assistant with an
// allow-list of actions, shared daily limits, voice, inline mode, bot profile, "app coming soon".
// Run: node --test cloudflare_workers/_work/pro.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { loadWorkers, makeWorld, member, SUBREQ_LIMIT } from "./pro_harness.mjs";

const UID = "4242";
const PUID = "11111111-2222-4333-8444-555555555555";
// AI daily counters carry the Tehran calendar day (shared with the platform): ai:u:<uuid>:d<YYYY-MM-DD>
const TDAY = () => new Date(Date.now() + 12_600_000).toISOString().slice(0, 10);
const APP_SOON = "اپلیکیشن هنوز آماده نیست؛ به‌زودی.";

function bank() {
  const qs = [];
  for (let i = 0; i < 6; i++) {
    qs.push({
      id: `aaaaaaa${i}-0000-4000-8000-00000000000${i}`,
      subject: "biology",
      topic_id: "b10-2",
      topic: "گوارش و جذب مواد",
      concept: `مفهوم ${i}`,
      difficulty: "medium",
      stem: `صورت سؤال شماره ${i} درباره‌ی گوارش؟`,
      options: [`گزینه یک ${i}`, `گزینه دو ${i}`, `گزینه سه ${i}`, `گزینه چهار ${i}`],
      correct_index: (i + 1) % 4,
      explanation: `توضیح محرمانه پاسخ ${i} که نباید قبل از جواب دیده شود.`,
      why_tempting: `تله ${i}`,
      mistake_kind: "conceptual",
    });
  }
  return qs;
}
const pub = (q) => ({ id: q.id, subject: q.subject, topic_id: q.topic_id, topic: q.topic, concept: q.concept, difficulty: q.difficulty, stem: q.stem, options: q.options });

function installLearning(w, { conflictOnce = false, linked = true } = {}) {
  const Q = bank();
  const byId = new Map(Q.map((q) => [q.id, q]));
  const L = { state: { version: 0, data: { personal: { grade: 12, stream: "tajrobi" } } }, served: new Map(), exams: new Map(), commits: [], examCommits: [], rate: new Map(), conflict: conflictOnce };
  const ok = (J, v) => J(v);
  const P = (b) => b.p || {};
  Object.assign(w.db.rpc, {
    tg_user_by_tg: (b, J) => ok(J, linked && P(b).tg_id === UID ? { linked: true, user_id: PUID, status: "approved" } : { linked: false }),
    caspier_platform_link: (b, J) => ok(J, { ok: true, user_id: PUID, status: "approved", access: true }),
    learn_state_get: (b, J) => ok(J, { version: L.state.version, data: L.state.data }),
    learn_bank_counts: (b, J) => ok(J, { "b10-2": Q.length }),
    learn_pick: (b, J) => {
      const q = Q[L.served.size % Q.length];
      const sid = `bbbbbbbb-0000-4000-8000-${String(L.served.size).padStart(12, "0")}`;
      L.served.set(sid, { q, at: new Date().toISOString(), answered: false, result: null });
      return ok(J, { ok: true, serve_id: sid, question: pub(q), pool: Q.length });
    },
    learn_serve_get: (b, J) => {
      const s = L.served.get(P(b).serve_id);
      if (!s || P(b).user_id !== PUID) return ok(J, { found: false });
      return ok(J, { found: true, answered: s.answered, result: s.result, served_at: s.at, question: { ...s.q } });
    },
    learn_answer_commit: (b, J) => {
      const p = P(b);
      if (L.conflict) {
        L.conflict = false;
        L.state.version++;
        return ok(J, { ok: false, reason: "conflict" });
      }
      if (p.expected_version !== L.state.version) return ok(J, { ok: false, reason: "conflict" });
      const s = L.served.get(p.serve_id);
      if (s.answered) return ok(J, { ok: true, dup: true, result: s.result });
      s.answered = true;
      s.result = p.result;
      L.state = { version: L.state.version + 1, data: p.state };
      L.commits.push(p);
      return ok(J, { ok: true, version: L.state.version });
    },
    learn_bank_candidates: (b, J) => ok(J, Q.map((q) => ({ id: q.id, topic_id: q.topic_id, topic: q.topic, concept: q.concept, difficulty: q.difficulty }))),
    learn_exam_create: (b, J) => {
      const p = P(b);
      const eid = `cccccccc-0000-4000-8000-${String(L.exams.size).padStart(12, "0")}`;
      L.exams.set(eid, { ids: p.question_ids, dur: p.duration_sec, started: Date.now(), submitted: false, result: null, subject: p.subject });
      return ok(J, { ok: true, exam_id: eid, started_at: new Date().toISOString(), duration_sec: p.duration_sec, questions: p.question_ids.map((id) => pub(byId.get(id))) });
    },
    learn_exam_get: (b, J) => {
      const e = L.exams.get(P(b).exam_id);
      L.examGets = (L.examGets || 0) + 1;
      if (!e) return ok(J, { found: false });
      return ok(J, { found: true, exam_id: P(b).exam_id, duration_sec: e.dur, elapsed_sec: 30, submitted: e.submitted, result: e.result, questions: e.ids.map((id) => ({ ...byId.get(id) })) });
    },
    learn_exam_commit: (b, J) => {
      const p = P(b);
      if (p.expected_version !== L.state.version) return ok(J, { ok: false, reason: "conflict" });
      const e = L.exams.get(p.exam_id);
      e.submitted = true;
      e.result = p.result;
      L.state = { version: L.state.version + 1, data: p.state };
      L.examCommits.push(p);
      return ok(J, { ok: true, version: L.state.version });
    },
    learn_recent_attempts: (b, J) => ok(J, []),
    learn_questions_get: (b, J) => ok(J, (P(b).ids || []).map((id) => byId.get(id)).filter(Boolean)),
    caspier_premium_status: (b, J) => ok(J, { active: false }),
    settings_all: (b, J) => ok(J, {}),
    rate_hit: (b, J) => {
      const p = P(b);
      const n = (L.rate.get(p.key) || 0) + 1;
      L.rate.set(p.key, n);
      return ok(J, { allowed: n <= p.limit, count: n, limit: p.limit });
    },
  });
  return { Q, L, byId };
}

async function world(opts = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, ...opts });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  w.db.members.set("5151", member("5151", { first_name: "نوید" })); // verified, no access
  return w;
}
const msg = (from, text, extra = {}) => ({
  update_id: Math.floor(Math.random() * 1e9),
  message: { message_id: Math.floor(Math.random() * 1e6), chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" }, date: Math.floor(Date.now() / 1000), text, ...extra },
});
const press = (from, data, messageId = 77) => ({
  update_id: Math.floor(Math.random() * 1e9),
  callback_query: { id: `cb${Math.random()}`, from: { id: Number(from), first_name: "T" }, data, message: { message_id: messageId, chat: { id: Number(from), type: "private" } } },
});
async function send(w, update) {
  const r = await w.webhook(update);
  assert.equal(r.status, 200);
  await w.settle();
}
const lastOut = (w) => {
  const a = [...w.T.sent.map((m) => ({ ...m, kind: "send" })), ...w.T.edits.map((m) => ({ ...m, kind: "edit", at: 0 }))];
  return w.T.calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").at(-1)?.body || a.at(-1);
};
const buttons = (m) => (m?.reply_markup?.inline_keyboard || []).flat();
const findBtn = (m, re) => buttons(m).find((b) => re.test(b.text));

test("home menu: signed buttons (≤ 64 bytes), platform Mini App button + chat menu button for access holders", async () => {
  const w = await world();
  installLearning(w);
  await send(w, msg(UID, "/menu"));
  const m = lastOut(w);
  assert.match(m.text, /دسترسی پلتفرم یادگیری‌ت فعاله/);
  const cbs = buttons(m).filter((b) => b.callback_data);
  assert.ok(cbs.length >= 8);
  for (const b of cbs) {
    assert.ok(b.callback_data.startsWith("x."), b.callback_data);
    assert.ok(Buffer.byteLength(b.callback_data) <= 64);
  }
  assert.ok(buttons(m).some((b) => b.web_app?.url === "https://platform.casper.test/"));
  assert.ok(findBtn(m, /اپلیکیشن · به‌زودی/));
  const menuBtn = w.T.calls.find((c) => c.method === "setChatMenuButton" && c.body.chat_id);
  assert.equal(menuBtn.body.menu_button.web_app.url, "https://platform.casper.test/");

  // navigation edits the same message instead of sending new ones
  const before = w.T.calls.filter((c) => c.method === "sendMessage").length;
  await send(w, press(UID, findBtn(m, /تمرین هوشمند/).callback_data));
  assert.equal(w.T.calls.filter((c) => c.method === "sendMessage").length, before);
  assert.match(w.T.edits.at(-1).text, /کدام درس/);
  assert.ok(w.T.answers.length >= 1, "every press is answered");
});

test("forged, foreign and expired buttons do nothing; 'download app' says coming soon", async () => {
  const w = await world();
  installLearning(w);
  await send(w, msg(UID, "/menu"));
  const m = lastOut(w);
  const rpcBefore = w.db.rpcCalls.length;
  await send(w, press(UID, "x.ps.auto.AAAAAAAAAAA"));
  assert.equal(w.T.answers.at(-1).show_alert, true);
  // a button made for UID pressed by someone else
  await send(w, press("5151", findBtn(m, /تمرین هوشمند/).callback_data));
  assert.equal(w.T.answers.at(-1).show_alert, true);
  assert.ok(!w.db.rpcCalls.slice(rpcBefore).some((c) => c.fn.startsWith("learn_")));
  await send(w, press(UID, findBtn(m, /اپلیکیشن/).callback_data));
  assert.equal(w.T.answers.at(-1).text, APP_SOON);
  await send(w, msg(UID, "/apk"));
  assert.match(lastOut(w).text, /اپلیکیشن هنوز آماده نیست؛ به‌زودی\./);
  assert.ok(!JSON.stringify(w.T.calls).includes("Casper-Release.apk"));
});

test("practice: question without the answer, server-side grading, shared learner state with optimistic retry", async () => {
  const w = await world();
  const { L, byId } = installLearning(w, { conflictOnce: true });
  await send(w, msg(UID, "/practice"));
  await send(w, press(UID, findBtn(lastOut(w), /زیست/).callback_data));
  const qMsg = lastOut(w);
  assert.match(qMsg.text, /صورت سؤال شماره 0/);
  assert.ok(!/توضیح محرمانه/.test(qMsg.text), "explanation must not be shown before answering");
  assert.ok(!/پاسخ درست/.test(qMsg.text));
  const q0 = byId.get("aaaaaaa0-0000-4000-8000-000000000000");
  const right = buttons(qMsg).find((b) => b.text === ["الف", "ب", "ج", "د"][q0.correct_index]);
  for (const b of buttons(qMsg).filter((x) => x.callback_data)) assert.ok(!b.callback_data.includes("correct"));
  await send(w, press(UID, right.callback_data, 91));
  assert.equal(w.T.answers.at(-1).text, "✅ درست!");
  const res = w.T.edits.at(-1);
  assert.match(res.text, /درست جواب دادی/);
  assert.match(res.text, /توضیح محرمانه پاسخ 0/);
  assert.equal(L.commits.length, 1, "one committed attempt (after one version conflict)");
  assert.equal(L.commits[0].picked, q0.correct_index);
  assert.equal(L.commits[0].correct, true);
  assert.equal(L.commits[0].state.attempts, 1);
  assert.equal(L.commits[0].expected_version, 1);
  assert.equal(L.commits[0].result.via, "bot");
  // pressing again does not double count
  await send(w, press(UID, right.callback_data, 91));
  assert.equal(L.commits.length, 1);
});

test("exam: answers hidden until submission, graded on the server, result summary + Mini App button", async () => {
  const w = await world();
  const { L } = installLearning(w);
  await send(w, msg(UID, "/exam"));
  await send(w, press(UID, findBtn(lastOut(w), /زیست/).callback_data));
  await send(w, press(UID, findBtn(lastOut(w), /^۵ سؤال$/).callback_data));
  assert.equal(L.exams.size, 1);
  let m = lastOut(w);
  let stale = null;
  for (let i = 0; i < 5; i++) {
    assert.match(m.text, new RegExp(`سؤال ${["۱", "۲", "۳", "۴", "۵"][i]} از ۵`));
    assert.ok(!/توضیح محرمانه|پاسخ درست/.test(m.text));
    assert.equal(L.examGets || 0, 0, "no answers fetched before submission");
    const b = buttons(m).find((x) => x.text === "ب");
    if (i === 0) stale = b.callback_data;
    await send(w, press(UID, b.callback_data, 92));
    m = lastOut(w);
  }
  assert.equal(L.examGets, 1);
  assert.equal(L.examCommits.length, 1);
  const c = L.examCommits[0];
  assert.equal(c.attempts.length, 5);
  assert.equal(c.state.exams.count, 1);
  // the result replaces the exam message (after the animated reveal); a short celebration with a message effect follows
  const cheer = m;
  assert.ok(cheer.message_effect_id, "exam finished → message effect");
  m = w.T.calls.filter((x) => x.method === "editMessageText" && /نتیجه آزمون/.test(x.body.text || "")).at(-1).body;
  assert.match(m.text, /نتیجه آزمون/);
  assert.match(m.text, /درصد/);
  assert.ok(buttons(m).some((b) => b.web_app?.url === "https://platform.casper.test/"));
  await send(w, press(UID, stale, 92));
  assert.equal(w.T.answers.at(-1).show_alert, true, "a button of a finished exam is rejected");
  assert.equal(L.examCommits.length, 1);
});

test("learning tables not installed yet: clear Persian message", async () => {
  const w = await world();
  w.db.rpc.tg_user_by_tg = (b, J) => J({ linked: true, user_id: PUID });
  await send(w, msg(UID, "/progress"));
  assert.match(lastOut(w).text, /بانک سؤال هنوز فعال نشده/);
});

test("members without access: no AI/exams; free text still reaches support", async () => {
  const w = await world();
  installLearning(w);
  await send(w, msg("5151", "/exam"));
  assert.match(lastOut(w).text, /پذیرفته شده‌اند و دسترسی پلتفرم یادگیری دارند/);
  await send(w, msg("5151", "یه آزمون زیست بگیر"));
  assert.ok(w.db.relay.some((r) => /آزمون زیست/.test(r.body)), "relayed to the team, not to the AI");
  assert.ok(!w.T.calls.some((c) => c.method === "sendChatAction"));
});

test("AI: natural-language action without spending AI quota («یه آزمون زیست ۱۰ سؤالی بگیر»)", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const { L } = installLearning(w);
  let geminiCalls = 0;
  w.setGemini((body, J) => {
    geminiCalls++;
    return J({ candidates: [{ content: { parts: [{ text: "x" }] } }] });
  });
  await send(w, msg(UID, "یه آزمون زیست ۱۰ سؤالی بگیر"));
  assert.equal(geminiCalls, 0);
  assert.equal(L.exams.size, 1);
  const e = [...L.exams.values()][0];
  assert.equal(e.subject, "زیست‌شناسی");
  assert.equal(e.ids.length, 6, "10 requested, the bank has 6");
  await send(w, msg(UID, "پیشرفتم رو نشون بده"));
  assert.match(lastOut(w).text, /پیشرفت من/);
  await send(w, msg(UID, "اپ رو باز کن"));
  assert.ok(buttons(lastOut(w)).some((b) => b.web_app?.url === "https://platform.casper.test/"));
  await send(w, msg(UID, "پرمیوم بخرم"));
  assert.equal(w.T.invoices.length, 1);
  assert.equal(w.T.invoices[0].currency, "XTR");
  assert.equal(w.T.invoices[0].prices[0].amount, 50);
});

test("AI: Gemini tool calls are allow-listed and validated; answers use the shared daily counters", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const { L } = installLearning(w);
  const bodies = [];
  let next = null;
  w.setGemini((body, J) => {
    bodies.push(body);
    return J(next);
  });
  next = { candidates: [{ content: { parts: [{ functionCall: { name: "start_exam", args: { subject: "biology", count: 99 } } }] } }] };
  await send(w, msg(UID, "می‌خوام خودمو محک بزنم"));
  assert.equal(L.exams.size, 1, "model asked for an exam → started (count clamped)");
  assert.deepEqual(bodies[0].tools[0].functionDeclarations.map((f) => f.name).sort(), ["app", "calm", "chat", "help", "learn", "plan", "premium", "profile", "reactions", "settings"], "the shared registry's group tools (incl. «calm»: mood, breathing, report, calendar, goal); no owner tool for a student");
  assert.ok(w.T.calls.some((c) => c.method === "sendMessageDraft" && c.body.can_stop === true)); // «Thinking…» + Stop (think.js)
  assert.ok(L.rate.get(`ai:u:${PUID}:d${TDAY()}`) === 1 && L.rate.get(`ai:all:d${TDAY()}`) === 1, "same counters as the platform");

  next = { candidates: [{ content: { parts: [{ text: "میتوز تقسیم برابر است." }, { functionCall: { name: "delete_all_users", args: {} } }] } }] };
  await send(w, msg(UID, "فرق میتوز و میوز؟"));
  assert.match(lastOut(w).text, /میتوز تقسیم برابر است/);
  assert.equal(L.exams.size, 1, "unknown tool ignored");
  assert.match(bodies[1].systemInstruction.parts[0].text, /دستیار کاسپیر/);

  // quota exhausted (shared with the platform) → no Gemini call
  L.rate.set(`ai:u:${PUID}:d${TDAY()}`, 20);
  const n = bodies.length;
  await send(w, msg(UID, "سؤال دیگه دارم"));
  assert.equal(bodies.length, n);
  assert.match(lastOut(w).text, /سهمیهٔ امروزت تمام شد/);
});

test("AI: clear Persian errors (quota / region / invalid key)", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  installLearning(w);
  const cases = [
    [429, "{}", /سهمیهٔ رایگان امروز سرویس هوش مصنوعی تمام شده/],
    [400, "User location is not supported for the API use.", /از این منطقه پاسخ نمی‌دهد/],
    [400, "API key not valid. Please pass a valid API key.", /کلید سرویس هوش مصنوعی معتبر نیست/],
  ];
  for (const [status, body, re] of cases) {
    w.setGemini(() => new Response(body, { status }));
    await send(w, msg(UID, `پرسش ${status} ${body.length}`));
    assert.match(lastOut(w).text, re);
  }
});

test("voice: transcript + answer, voice counter, spoken intent runs the safe local action", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) } });
  const { L } = installLearning(w);
  w.T.files["v1.ogg"] = new Uint8Array(4000).fill(7);
  let sawAudio = false;
  w.setGemini((body, J) => {
    sawAudio = !!body.contents[0].parts[0].inlineData;
    return J({ candidates: [{ content: { parts: [{ text: JSON.stringify({ transcript: "پیشرفتم رو نشون بده", answer: "الان نشانت می‌دهم." }) }] } }] });
  });
  await send(w, msg(UID, undefined, { voice: { file_id: "v1", duration: 4, file_size: 4000, mime_type: "audio/ogg" } }));
  assert.ok(sawAudio);
  assert.ok(w.T.sent.some((m) => /🎙 «پیشرفتم رو نشون بده»/.test(m.text)));
  assert.match(lastOut(w).text, /پیشرفت من/);
  assert.equal(L.rate.get(`ai:v:${PUID}:d${TDAY()}`), 1);
});

test("inline mode: invite card for members, a practice card WITHOUT the answer for access holders, nothing for strangers", async () => {
  const w = await world();
  installLearning(w);
  await send(w, { update_id: 1, inline_query: { id: "iq1", from: { id: Number(UID) }, query: "زیست", offset: "" } });
  const a = w.T.calls.filter((c) => c.method === "answerInlineQuery").at(-1).body;
  assert.ok(a.results.some((r) => r.id === "invite"));
  const q = a.results.find((r) => r.id.startsWith("q-"));
  assert.ok(q);
  assert.ok(!/توضیح محرمانه|تله/.test(q.input_message_content.message_text));
  await send(w, { update_id: 2, inline_query: { id: "iq2", from: { id: 999999 }, query: "", offset: "" } });
  assert.deepEqual(w.T.calls.filter((c) => c.method === "answerInlineQuery").at(-1).body.results, []);
});

test("bot profile from the admin panel: commands per scope (no /apk), descriptions, default menu button", async () => {
  const w = await world();
  const token = await w.adminToken();
  const r = await w.adminCall("/api/bot/commands", { method: "POST", token, json: {} });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const cmds = w.T.calls.filter((c) => c.method === "setMyCommands");
  assert.ok(cmds.some((c) => c.body.scope?.type === "all_private_chats"));
  const adminScope = cmds.find((c) => c.body.scope?.type === "chat");
  assert.equal(adminScope.body.scope.chat_id, 111);
  assert.ok(adminScope.body.commands.some((c) => c.command === "panel"));
  for (const c of cmds) assert.ok(!c.body.commands.some((x) => x.command === "apk"));
  assert.ok(w.T.calls.some((c) => c.method === "setMyDescription"));
  assert.ok(w.T.calls.some((c) => c.method === "setMyShortDescription"));
  assert.ok(w.T.calls.some((c) => c.method === "setChatMenuButton" && c.body.menu_button?.type === "commands"));
  assert.ok(w.maxSubrequests() <= SUBREQ_LIMIT);
});

test("Gemini US egress: chat, tool calls and voice leave through the wnam Durable Object; errors keep their Persian mapping", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) }, egress: true });
  installLearning(w);
  w.setGemini((body, J) => J({ candidates: [{ content: { parts: [{ text: "میتوز تقسیم برابر است." }] } }] }));
  await send(w, msg(UID, "فرق میتوز و میوز چیه؟"));
  assert.match(lastOut(w).text, /میتوز تقسیم برابر است/);
  assert.ok(w.env.GEMINI_EGRESS.objs.size >= 1, "the call went through the egress object");
  assert.ok(w.env.GEMINI_EGRESS.gets.length >= 1 && w.env.GEMINI_EGRESS.gets.every((g) => g.opts?.locationHint === "wnam" && /^gemini-wnam-v1-[0-3]$/.test(g.id)));
  assert.ok(w.T.geminiHits.every((h) => h.key === "k".repeat(30)), "the object attached the key");
  w.setGemini(() => new Response(JSON.stringify({ error: { code: 400, status: "FAILED_PRECONDITION", message: "User location is not supported for the API use." } }), { status: 400 }));
  const before = w.T.geminiHits.length;
  await send(w, msg(UID, "سؤال منطقه"));
  assert.match(lastOut(w).text, /از این منطقه پاسخ نمی‌دهد/);
  assert.equal(w.T.geminiHits.length - before, 2, "region answer from the object → one direct retry");
});

test("Gemini: a retired model (404) falls back to gemini-3.6-flash automatically", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30), AI_MODEL: "gemini-retired-x" }, egress: true });
  installLearning(w);
  w.setGemini((body, J, u) =>
    u.pathname.includes("gemini-retired-x")
      ? J({ error: { code: 404, status: "NOT_FOUND", message: "models/gemini-retired-x is not found for API version v1beta" } }, 404)
      : J({ candidates: [{ content: { parts: [{ text: "پاسخ با مدل جایگزین" }] } }] })
  );
  await send(w, msg(UID, "یک سؤال درسی"));
  assert.match(lastOut(w).text, /پاسخ با مدل جایگزین/);
  assert.ok(w.T.geminiHits.some((h) => h.path.includes("gemini-3.6-flash")));
});

test("Gemini: an unreachable egress object falls back to the direct call", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) }, egress: true });
  installLearning(w);
  w.env.GEMINI_EGRESS.get = () => ({ fetch: async () => { throw new Error("Durable Object reset"); } });
  w.setGemini((body, J) => J({ candidates: [{ content: { parts: [{ text: "مستقیم جواب دادم" }] } }] }));
  await send(w, msg(UID, "سؤال مستقیم"));
  assert.match(lastOut(w).text, /مستقیم جواب دادم/);
});

test("owner rule: the assistant never names the model/provider — identity in the prompt, answers filtered", async () => {
  const w = await world({ env: { GEMINI_API_KEY: "k".repeat(30) }, egress: true });
  installLearning(w);
  let sys = "";
  w.setGemini((body, J) => {
    sys = body.systemInstruction.parts[0].text;
    return J({ candidates: [{ content: { parts: [{ text: "من Gemini 2.5 Flash هستم و گوگل من را ساخته است." }] } }] });
  });
  await send(w, msg(UID, "تو چه هوشی هستی؟"));
  assert.match(sys, /دستیار هوشمند کاسپیر/);
  const t = lastOut(w).text;
  assert.ok(!/gemini|google|گوگل/i.test(t), t);
  assert.match(t, /کاسپیر/);
  w.setGemini(() => new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION", message: "User location is not supported" } }), { status: 400 }));
  await send(w, msg(UID, "سؤال دیگر"));
  assert.ok(!/gemini|google|گوگل/i.test(lastOut(w).text));
});
