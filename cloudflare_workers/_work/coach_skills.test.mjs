// Study-counseling skills (coach_skills.js): pure text tools + the crisis-first rule.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, f), "utf8");
const ctx = { console: { log() {} }, sent: [] };
vm.createContext(ctx);
vm.runInContext([read("tutor_core.js"), read("wellbeing_core.js"), read("coach_skills.js")].join("\n") +
  "\n;globalThis.K = { csTrapOf, csThoughtText, csFocusText, csComebackText, csHowToText, tcCrisis, CS_HELP_THOUGHT };", ctx);
const K = ctx.K;

test("CS1 thinking traps are recognised in natural Persian, with or without half-spaces", () => {
  assert.equal(K.csTrapOf("من هیچ‌وقت ریاضی یاد نمی‌گیرم").key, "all_or_nothing");
  assert.equal(K.csTrapOf("من خیلی خنگم").key, "label");
  assert.equal(K.csTrapOf("اگه رتبه نیارم بدبخت می‌شم").key, "catastrophe");
  assert.equal(K.csTrapOf("مطمئنم قبول نمیشم").key, "fortune");
  assert.equal(K.csTrapOf("دوستام همه ازم جلوترن").key, "compare");
  assert.equal(K.csTrapOf("باید هر روز دوازده ساعت بخونم").key, "should");
  assert.equal(K.csTrapOf("امروز دلم گرفته از درس").key, "other");
});

test("CS2 the reply never echoes the student's words and gives two questions and one next step", () => {
  const out = K.csThoughtText("من <b>خنگم</b> رمز۱۲۳");
  assert.ok(!out.includes("<b>") && !out.includes("رمز۱۲۳"));
  assert.ok(out.includes("۱)") && out.includes("۲)") && out.includes("/focus"));
  assert.ok(out.includes("۱۴۸۰"), "labelling yourself also shows the free counselling line");
  assert.equal(K.csThoughtText(""), K.CS_HELP_THOUGHT);
});

test("CS3 focus: the topic is cleaned and bounded; recovery day holds at most two priorities", () => {
  const f = K.csFocusText("<script>\u0000مشتق" + "x".repeat(200));
  assert.ok(!/[<>\u0000]/.test(f) && f.includes("مشتق") && f.length < 700);
  const c = K.csComebackText([{ title: "مشتق" }, { title: "وراثت" }, { title: "سومی" }]);
  assert.ok(c.includes("مشتق") && c.includes("وراثت") && !c.includes("سومی"));
  assert.ok(K.csComebackText(undefined).includes("/plan"));
});

test("CS4 how-to matches the subject family and falls back to general evidence-based methods", () => {
  assert.match(K.csHowToText("حسابان"), /مسئله‌محور/);
  assert.match(K.csHowToText("زیست‌شناسی"), /حفظی/);
  assert.match(K.csHowToText("شیمی دوازدهم"), /شیمی/);
  assert.match(K.csHowToText("زبان انگلیسی"), /^📚 زبان/);
  assert.match(K.csHowToText(""), /\/howto زیست/);
});

test("CS5 crisis first: the bot answers a crisis sentence with the help lines before any access check or tool", async () => {
  const sent = [];
  const c = { console: { log() {} }, lrpc: async () => null, proAccess: async () => { throw new Error("access must not be checked first"); },
    sendMessage: async (_e, _c, text) => { sent.push(text); return { ok: true }; } };
  vm.createContext(c);
  vm.runInContext([read("tutor_core.js"), read("wellbeing_core.js"), read("coach_skills.js"), read("wellbeing_bot.js")].join("\n") +
    "\n;globalThis.K = { wbbCommand, TC_CRISIS_REPLY };", c);
  await c.K.wbbCommand({}, {}, { chat: { id: 1 }, from: { id: 2 } }, "thought", "دیگه نمی‌خوام زنده بمونم");
  assert.deepEqual(sent, [c.K.TC_CRISIS_REPLY]);
});
