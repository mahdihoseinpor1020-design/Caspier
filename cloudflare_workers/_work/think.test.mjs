// «Thinking…» + Stop, and the ways out of a mode: run against the real built worker.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, f), "utf8");

function world() {
  const calls = [], intervals = [];
  const ctx = { console: { log() {} }, crypto: globalThis.crypto,
    setInterval: (fn, ms) => { const id = intervals.length + 1; intervals.push({ id, fn, ms }); return id; },
    clearInterval: (id) => { const timer = intervals.find((t) => t.id === id); if (timer) timer.cleared = true; }, Promise, Map,
    tgRaw: async (_e, method, body) => { calls.push({ method, body }); return { ok: true }; },
    chatAction: () => ({ stop: async () => {} }) };
  vm.createContext(ctx);
  vm.runInContext(read("think.js") + "\n;globalThis.K = { thinkStart, thinkCancel, thinkRuns, THINK_STOPPED };", ctx);
  return { K: ctx.K, calls, intervals };
}
const never = () => new Promise(() => {});

test("TH1 Stop ends the wait at once; the run is forgotten; a late model answer is ignored", async () => {
  const { K, calls, intervals } = world();
  const think = K.thinkStart({}, 42);
  const id = calls[0].body.draft_id;
  assert.equal(calls[0].method, "sendMessageDraft");
  assert.deepEqual([calls[0].body.text, calls[0].body.can_stop, calls[0].body.draft_id > 0], ["🤔 Thinking.", true, true]);
  assert.equal(intervals[0].ms, 1500, "refreshes the visible dots without chat-message spam");
  await Promise.resolve(); intervals[0].fn(); await Promise.resolve(); intervals[0].fn();
  assert.deepEqual(calls.slice(1).map((c) => c.body.text), ["🤔 Thinking..", "🤔 Thinking..."]);
  const waiting = think.race(never());
  assert.equal(K.thinkCancel({ chat: { id: 42 }, draft_id: String(id) }), true, "draft_id may arrive as a string");
  assert.equal(await waiting, K.THINK_STOPPED);
  assert.equal(think.stopped(), true);
  await think.stop();
  assert.equal(K.thinkRuns.size, 0);
});

test("TH2 another chat's Stop does nothing; groups get «typing», never a draft", async () => {
  const { K, calls } = world();
  const think = K.thinkStart({}, 42);
  assert.equal(K.thinkCancel({ chat: { id: 7 }, draft_id: 1 }), false);
  assert.equal(think.stopped(), false);
  assert.equal(await think.race(Promise.resolve("answer")), "answer");
  await think.stop();
  const before = calls.length;
  await K.thinkStart({}, -100123).stop();
  assert.equal(calls.length, before);
});

test("TH3 wiring: the webhook asks for stop updates and the user's actor handles them outside its queue", () => {
  const src = read("bot.src.js");
  assert.match(src, /BOT_ALLOWED_UPDATES = \[[^\]]*"stopped_message_generation"/);
  const actor = src.slice(src.indexOf('url.pathname === "/actor/update"'));
  assert.ok(actor.indexOf("thinkCancel(update.stopped_message_generation)") < actor.indexOf("this.serial("), "before the serial queue");
  assert.match(src, /update\?\.stopped_message_generation\?\.chat\?\.id/);
});

test("EX1 ways out: exit sentences and questions are recognised, study answers are not", () => {
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(read("tutor_core.js") + "\n" + read("flow_exit.js") + "\n;globalThis.K = { flowWantsExit, flowLooksLikeQuestion };", ctx);
  for (const t of ["خروج", "برگرد", "بسه دیگه!", "می‌خوام با دستیار حرف بزنم", "از حالت معلم بیا بیرون", "منو"]) assert.equal(ctx.K.flowWantsExit(t), true, t);
  for (const t of ["شتاب جسم ۲ کیلویی چنده؟", "جواب من ۵ متر بر مجذور ثانیه است", "فکر کنم گزینهٔ دوم درسته چون نیرو ثابته"]) assert.equal(ctx.K.flowWantsExit(t), false, t);
  for (const t of ["چرا باید جواب بدم؟", "هدف رو از کجا بدونم ?", "سلام", "بعدا", "میشه یه سؤال بپرسم"]) assert.equal(ctx.K.flowLooksLikeQuestion(t), true, t);
  assert.equal(ctx.K.flowLooksLikeQuestion("هدف من قبولی در پزشکی دانشگاه تهرانه چون از بچگی به درمان علاقه داشتم"), false);
});

test("WF1 bot and admin may fetch their sibling workers.dev workers (else the watchdog sees HTTP 404 / error 1042 every day)", () => {
  for (const w of ["2_bot_worker", "3_admin_worker"]) {
    const toml = read(path.join("..", w, "wrangler.toml"));
    assert.match(toml.split(/^\[/m)[0], /^compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"/m, w);
  }
});
