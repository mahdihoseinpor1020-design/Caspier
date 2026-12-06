// Legal v2 in the LIVE bot: /terms /privacy /paysupport always answer, the one-time notice per legal version (after the reply,
// once, with an accept button that records the acceptance), never during maintenance, never to banned users, never on /deleteme;
// and the bot shows the SAME version/date as the platform's /terms and /privacy pages (one source: 62-legal-text.mjs).
// Run: node --test cloudflare_workers/_work/legal.test.mjs   (after python3 cloudflare_workers/_work/build.py)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadWorkers, makeWorld, member } from "./pro_harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UID = "4242", OTHER = "4343", ADMIN = "111";
const LEGAL_SRC = fs.readFileSync(path.join(__dirname, "..", "..", "platform", "caspier-server", "worker", "parts", "62-legal-text.mjs"), "utf8");
const VERSION = LEGAL_SRC.match(/const LEGAL_VERSION = '([^']+)'/)[1];

async function world(env = {}) {
  const mods = await loadWorkers();
  const w = makeWorld(mods, { legacyBroadcasts: false, env: { LEGAL_NOTICE: "1", ...env } });
  globalThis.fetch = w.mockFetch;
  w.db.members.set(UID, member(UID, { first_name: "سارا", screening_stage: "admitted", app_access_granted: true }));
  w.db.members.set(OTHER, member(OTHER, { first_name: "نوید", screening_stage: "admitted", app_access_granted: true }));
  return w;
}
const msg = (from, text) => ({
  update_id: Math.floor(Math.random() * 1e9),
  message: { message_id: Math.floor(Math.random() * 1e6), chat: { id: Number(from), type: "private" }, from: { id: Number(from), first_name: "T" }, date: Math.floor(Date.now() / 1000), text },
});
const press = (from, data) => ({
  update_id: Math.floor(Math.random() * 1e9),
  callback_query: { id: `cb${Math.random()}`, from: { id: Number(from), first_name: "T" }, data, message: { message_id: 77, chat: { id: Number(from), type: "private" } } },
});
async function send(w, u) { const r = await w.webhook(u); assert.equal(r.status, 200); await w.settle(); }
const sentTo = (w, id) => w.T.calls.filter((c) => c.method === "sendMessage" && String(c.body.chat_id) === String(id)).map((c) => c.body);
const notices = (w, id) => sentTo(w, id).filter((m) => /قوانین و حریم خصوصی کاسپیر به‌روز شد/.test(m.text));
const btns = (m) => (m?.reply_markup?.inline_keyboard || []).flat();

test("L1 /terms: versioned summary + premium terms (price, days, no auto-renew, 7-day refund) + link to the full page", async () => {
  const w = await world();
  await send(w, msg(UID, "/terms"));
  const m = sentTo(w, UID).find((x) => /قوانین و شرایط استفاده از کاسپیر/.test(x.text));
  assert.ok(m, "terms answered");
  assert.match(m.text, /نسخهٔ ۲٫۰/); assert.match(m.text, /۱۵ آذر ۱۴۰۵/);
  assert.match(m.text, /۵۰ ستارهٔ تلگرام برای ۳۰ روز/); assert.match(m.text, /تمدید خودکار/); assert.match(m.text, /۷ روز/); assert.match(m.text, /سازمان سنجش/);
  assert.match(m.text, /\/paysupport/); assert.match(m.text, /\/privacy/);
  assert.ok(btns(m).some((b) => b.url === "https://platform.casper.test/terms"), "full-text button to /terms");
  assert.doesNotMatch(m.text, /gemini|google|openai|جمینی|گوگل/i);
  assert.ok(m.text.length < 4096, "fits one Telegram message");
  assert.equal(notices(w, UID).length, 0, "/terms itself never triggers the notice");
});

test("L2 /privacy: summary, deletion path, minors note, no provider names", async () => {
  const w = await world();
  await send(w, msg(UID, "/privacy"));
  const m = sentTo(w, UID).find((x) => /سیاست حریم خصوصی کاسپیر/.test(x.text));
  assert.ok(m);
  assert.match(m.text, /\/deleteme/); assert.match(m.text, /زیر ۱۸ سال/); assert.match(m.text, /نمی‌فروشیم/); assert.match(m.text, /فایل صدا/);
  assert.ok(btns(m).some((b) => b.url === "https://platform.casper.test/privacy"));
  assert.doesNotMatch(m.text, /gemini|google|openai|جمینی|گوگل/i);
});

test("L3 /paysupport answers (reviewed by the team) and reaches only the owner", async () => {
  const w = await world();
  await send(w, msg(UID, "/paysupport"));
  assert.ok(sentTo(w, UID).some((m) => /توسط تیم کاسپیر بررسی/.test(m.text) && /۷ روز کاری/.test(m.text)));
  assert.ok(sentTo(w, ADMIN).some((m) => /درخواست بازپرداخت \/ مشکل پرداخت/.test(m.text)), "owner notified");
});

test("L4 one-time notice: after the reply, once per version, accept records it and keeps only the link buttons", async () => {
  const w = await world();
  await send(w, msg(UID, "/help"));
  const out = sentTo(w, UID);
  assert.equal(notices(w, UID).length, 1, "notice sent once");
  assert.ok(out.length >= 2 && out.at(-1) === notices(w, UID)[0], "notice comes after the reply");
  const n = notices(w, UID)[0];
  assert.match(n.text, /نسخهٔ ۲٫۰/); assert.match(n.text, /\/terms/); assert.match(n.text, /\/privacy/);
  const accept = btns(n).find((b) => /می‌پذیرم/.test(b.text));
  assert.equal(accept.callback_data, `lg:ok:${VERSION}`);
  assert.equal(w.db.kv.get(`legal_seen:${UID}`), VERSION);

  await send(w, msg(UID, "/help")); await send(w, msg(UID, "سلام"));
  assert.equal(notices(w, UID).length, 1, "never twice for the same version");

  await send(w, press(UID, `lg:ok:${VERSION}`));
  const ack = JSON.parse(w.db.kv.get(`legal_ack:${UID}`));
  assert.equal(ack.v, VERSION); assert.ok(Date.parse(ack.at));
  const answered = w.T.calls.filter((c) => c.method === "answerCallbackQuery").at(-1);
  assert.match(answered.body.text, /ثبت شد/);
  const edit = w.T.calls.filter((c) => c.method === "editMessageReplyMarkup").at(-1);
  assert.ok(edit, "accept button removed");
  assert.ok(!btns({ reply_markup: edit.body.reply_markup }).some((b) => b.callback_data), "only link buttons stay");

  await send(w, press(UID, "lg:ok:0.9"));
  assert.match(w.T.calls.filter((c) => c.method === "answerCallbackQuery").at(-1).body.text, /قدیمی/);
});

test("L5 a user who already saw this version (fresh isolate) gets nothing; a new version is announced again", async () => {
  const w = await world();
  w.db.kv.set(`legal_seen:${UID}`, VERSION);
  w.db.kv.set(`legal_seen:${OTHER}`, "1.0");
  await send(w, msg(UID, "/help")); await send(w, msg(OTHER, "/help"));
  assert.equal(notices(w, UID).length, 0);
  assert.equal(notices(w, OTHER).length, 1);
});

test("L6 no notice on /deleteme, /stop, /paysupport, in groups, or when LEGAL_NOTICE=0", async () => {
  const w = await world();
  for (const t of ["/deleteme", "/stop", "/paysupport", "/terms", "/privacy"]) await send(w, msg(UID, t));
  assert.equal(notices(w, UID).length, 0);
  await send(w, { update_id: 9, message: { message_id: 5, chat: { id: -100123, type: "supergroup" }, from: { id: Number(OTHER), first_name: "T" }, date: 1, text: "/help" } });
  assert.equal(notices(w, OTHER).length, 0);
  const off = await world({ LEGAL_NOTICE: "0" });
  await send(off, msg(UID, "/help"));
  assert.equal(notices(off, UID).length, 0);
});

test("L7 banned users and maintenance mode: no notice (the gates run first); /terms and /privacy still answer a banned user", async () => {
  const w = await world();
  w.db.kv.set("ban_list", JSON.stringify({ [UID]: { reason: "x", at: 1, by: "t" } }));
  await send(w, msg(UID, "/help"));
  assert.equal(notices(w, UID).length, 0);
  await send(w, msg(UID, "/privacy"));
  assert.ok(sentTo(w, UID).some((m) => /سیاست حریم خصوصی کاسپیر/.test(m.text)));

  const mt = await world();
  const now = Date.now();
  mt.db.kv.set("maintenance", JSON.stringify({ on: true, at: now, since: now, until: now + 20 * 60000, by: "t" }));
  await send(mt, msg(OTHER, "/help"));
  assert.equal(notices(mt, OTHER).length, 0);
  assert.equal(mt.db.kv.get(`legal_seen:${OTHER}`), undefined);
});

test("L8 one source: the bot bundle carries the platform's legal text verbatim; commands are registered", async () => {
  const bundle = fs.readFileSync(path.join(__dirname, "..", "2_bot_worker", "index.js"), "utf8");
  assert.ok(bundle.includes(LEGAL_SRC.trim()), "62-legal-text.mjs pasted unchanged into the bot");
  const cmds = fs.readFileSync(path.join(__dirname, "bot.pro.js"), "utf8").match(/const BOT_COMMANDS = \[([\s\S]*?)\];/)[1];
  for (const c of ["terms", "privacy", "paysupport"]) assert.match(cmds, new RegExp(`command: "${c}"`));
  assert.doesNotMatch(LEGAL_SRC.replace(/\/\*[\s\S]*?\*\//g, ""), /gemini|google|openai|جمینی|گوگل/i);
  assert.match(LEGAL_SRC, /تیم کاسپیر/);
});
