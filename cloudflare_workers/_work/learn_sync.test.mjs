// The bot's learning core (learn_port.js) must stay a verbatim copy of the platform's pure functions
// (platform/caspier-server/worker/parts/57-learn.mjs), so both write the same learner state.
// Skips while the platform file is not in this checkout. Override the source with LEARN_SRC=/path/57-learn.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = process.env.LEARN_SRC || path.resolve(here, "../../platform/caspier-server/worker/parts/57-learn.mjs");

test("learn_port.js is in sync with the platform's 57-learn.mjs", { skip: !fs.existsSync(src) && "platform learning core not in this checkout" }, () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lp-")), "learn_port.js");
  execFileSync("python3", [path.join(here, "gen_learn_port.py"), src, out]);
  assert.equal(fs.readFileSync(out, "utf8"), fs.readFileSync(path.join(here, "learn_port.js"), "utf8"), "run: python3 cloudflare_workers/_work/gen_learn_port.py platform/caspier-server/worker/parts/57-learn.mjs cloudflare_workers/_work/learn_port.js");
});

test("learn_port.js: learner model behaves like the platform (attempt → mastery, streak, exam score)", () => {
  const code = fs.readFileSync(path.join(here, "learn_port.js"), "utf8");
  const m = new Function(`${code}; return { learnState, learnApply, learnScoreExam, learnBrief, LEARN_TOPICS };`)();
  const S = m.learnState({});
  const q = { id: "x", topic: "گوارش و جذب مواد", concept: "پمپ", mistake_kind: "careless", correct_index: 1, options: ["a", "b", "c", "d"], explanation: "e" };
  m.learnApply(S, q, { correct: false, conf: "think", picked: 0, mode: "practice", elapsedMs: 4000 });
  assert.equal(S.attempts, 1);
  assert.equal(S.mastery["گوارش و جذب مواد"], 46);
  assert.equal(S.misses["پمپ"].miss, 1);
  assert.equal(S.streak.current, 1);
  const sc = m.learnScoreExam([q, { ...q, id: "y" }, { ...q, id: "z" }], ["ب", "الف", null]);
  assert.equal(sc.correct, 1);
  assert.equal(sc.blank, 1);
  assert.equal(sc.pct, 33);
  assert.equal(sc.konkurPct, 22);
  assert.equal(m.LEARN_TOPICS.length, 66);
});
