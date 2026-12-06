// ============================================================================
// Caspier Bot · weekly report («گزارش هفتگی») + richer /progress
// ----------------------------------------------------------------------------
//  • Weekly Telegram report, OPT-OUT (owner's decision): every access holder with a platform link and learning
//    activity in the last 14 days gets one short report on Friday (Tehran), unless they turned it off (button under
//    the report, or /weekly). Students of the study coach are skipped: the coach already sends its own Friday report.
//  • Rides the every-minute trigger (no new cron): only on Friday 10:00–21:59 Tehran, never on the watchdog minute,
//    at most EXW_BATCH students per run → claim (1) + sends (≤ 8) + commit (1) ≈ 10 subrequests (Workers Free: 50).
//  • Storage: exam_weekly_claim / exam_weekly_commit / exam_weekly_pref (RUN_THIS_EXAMS_IN_SUPABASE.sql). Without the
//    SQL every call is a safe no-op (one probe, then silence for 10 minutes per isolate).
//  • Every number comes from the learner state (learn_state.data.stats), the same counters the platform dashboard reads.
// ============================================================================

const EXW_BATCH = 8;
const EXW_ACTIONS = new Set(["wo", "wn"]); // weekly report: off / on
let exwMissingUntil = 0;

/* ---- verbatim copies of the platform's pure helpers (platform/caspier-server/worker/parts/64-exams.mjs);
        tests/exams-unit.test.mjs fails when they drift ---- */
function exCauses(S) {
  const e = S && S.stats && S.stats.e ? S.stats.e : { careless: 0, gap: 0, blank: 0 }, wrong = (e.careless | 0) + (e.gap | 0);
  return { careless: e.careless | 0, gap: e.gap | 0, blank: e.blank | 0, wrong, carelessPct: wrong ? Math.round((e.careless | 0) / wrong * 100) : 0 };
}
function exBestHour(S) {
  const h = S && S.stats && Array.isArray(S.stats.h) ? S.stats.h : [];
  let best = null;
  for (let i = 0; i < h.length; i++) { const r = h[i] || [0, 0]; if (r[0] >= 8) { const acc = Math.round(r[1] / r[0] * 100); if (!best || acc > best.acc) best = { h: i, acc, n: r[0] }; } }
  return best;
}
function exWeekCompare(S, now) {
  const d = S && S.stats && S.stats.d ? S.stats.d : {}, day = 864e5;
  const sum = (from, to) => {
    const x = { n: 0, ok: 0, sec: 0, secN: 0, days: 0 };
    for (let t = from; t < to; t += day) { const k = new Date(t + 210 * 60000).toISOString().slice(0, 10), r = d[k]; if (r && r[0]) { x.n += r[0]; x.ok += r[1]; x.sec += r[2]; x.secN += r[3]; x.days++; } }
    return { n: x.n, acc: x.n ? Math.round(x.ok / x.n * 100) : null, avgSec: x.secN ? Math.round(x.sec / x.secN) : null, days: x.days };
  };
  const end = now + day, a = sum(end - 7 * day, end), b = sum(end - 14 * day, end - 7 * day);
  return { this: a, last: b, deltaN: a.n - b.n, deltaAcc: a.acc !== null && b.acc !== null ? a.acc - b.acc : null };
}
function exAbilityLabel(r, n) {
  if (!n || n < 10) return 'هنوز داده کافی نیست';
  return r >= 1750 ? 'خیلی قوی' : r >= 1600 ? 'قوی' : r >= 1450 ? 'متوسط رو به بالا' : r >= 1300 ? 'در حال ساختن پایه' : 'نیاز به پایه‌سازی';
}

// ---------------------------------------------------------------------------- clock (Tehran, UTC+03:30, no DST)
function exwClock(ms) {
  const d = new Date(ms + 210 * 60000);
  return { dow: d.getUTCDay(), h: d.getUTCHours(), m: d.getUTCMinutes(), day: d.toISOString().slice(0, 10) };
}
// the Iranian week starts on Saturday: the key is that Saturday's date
function exwWeekKey(ms) {
  const c = exwClock(ms);
  const back = (c.dow + 1) % 7; // Sat=6 → 0, Sun=0 → 1, … Fri=5 → 6
  return new Date(Date.parse(c.day + "T00:00:00Z") - back * 864e5).toISOString().slice(0, 10);
}
function exwInWindow(ms) {
  const c = exwClock(ms);
  return c.dow === 5 && c.h >= 10 && c.h < 22; // Friday 10:00–21:59 Tehran
}
const exwSign = (d) => (d > 0 ? "▲ " : d < 0 ? "▼ " : "");

// ---------------------------------------------------------------------------- the report text (pure)
function exwText(S, name, now) {
  const w = exWeekCompare(S, now), c = exCauses(S), best = exBestHour(S);
  if (!w.this.n && !w.last.n) return null;
  const lines = [`📊 گزارش هفتگی کاسپیر`, ``, `سلام${name ? ` ${name}` : ""}! این هفته‌ات این‌طوری گذشت:`, ``];
  lines.push(`✍️ ${learnFa(w.this.n)} سؤال جواب دادی${w.last.n ? ` (هفتهٔ قبل ${learnFa(w.last.n)})` : ""}`);
  if (w.this.acc !== null) lines.push(`🎯 دقت: ${learnFa(w.this.acc)}٪${w.deltaAcc !== null && w.deltaAcc !== 0 ? ` · ${exwSign(w.deltaAcc)}${learnFa(Math.abs(w.deltaAcc))} واحد نسبت به هفتهٔ قبل` : ""}`);
  if (w.this.avgSec !== null) lines.push(`⏱ میانگین زمان هر سؤال: ${learnFa(w.this.avgSec)} ثانیه`);
  lines.push(`📅 ${learnFa(w.this.days)} روز از ۷ روز تمرین کردی · پیوستگی ${learnFa((S.streak && S.streak.current) | 0)} روز`);
  if (c.wrong >= 3) lines.push(`🧠 اشتباه‌هات: ${learnFa(c.carelessPct)}٪ بی‌دقتی، ${learnFa(100 - c.carelessPct)}٪ شکاف دانشی`);
  if (best) lines.push(`🕘 بهترین دقتت حدود ساعت ${learnFa(best.h)} بوده (${learnFa(best.acc)}٪)`);
  const weak = learnWeak(S)[0];
  if (weak) lines.push(`🔻 ضعیف‌ترین مبحث: ${weak[0]} — ${learnFa(weak[1])}٪`);
  let tip;
  if (!w.this.n) tip = "این هفته تمرینی ثبت نشد؛ با روزی ده سؤال کوتاه دوباره راه بیفت، از همون ضعیف‌ترین مبحث.";
  else if (c.wrong >= 3 && c.carelessPct >= 40) tip = "بیشتر اشتباه‌هات بی‌دقتیه: قبل از ثبت جواب، صورت سؤال رو یه بار دیگه بخون.";
  else if (w.deltaAcc !== null && w.deltaAcc < -5) tip = "دقتت کمی پایین اومده؛ هفتهٔ بعد آهسته‌تر و با دقت بیشتر جواب بده.";
  else if (weak) tip = `هفتهٔ بعد دو جلسهٔ کوتاه روی «${weak[0]}» بذار؛ بیشترین جهش همون‌جاست.`;
  else tip = "همین ریتم رو نگه دار؛ یه آزمون جامع کوتاه هم تو پلتفرم امتحان کن.";
  lines.push(``, `💡 ${tip}`, ``, `اگه این گزارش رو نمی‌خوای، دکمهٔ پایین یا /weekly رو بزن.`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------- richer /progress (pure; appended to proProgress)
function exwProgressLines(S, now) {
  if (!S || !S.attempts) return "";
  const w = exWeekCompare(S, now), c = exCauses(S), best = exBestHour(S), ab = S.ability && S.ability.all ? S.ability.all : [1500, 0];
  const out = [];
  out.push(`📆 این هفته: ${learnFa(w.this.n)} سؤال${w.this.acc !== null ? ` · دقت ${learnFa(w.this.acc)}٪` : ""}${w.last.n ? ` (هفتهٔ قبل ${learnFa(w.last.n)} سؤال${w.last.acc !== null ? `، ${learnFa(w.last.acc)}٪` : ""})` : ""}`);
  if (w.this.avgSec !== null) out.push(`⚡️ سرعت: میانگین ${learnFa(w.this.avgSec)} ثانیه برای هر سؤال`);
  if (c.wrong >= 3) out.push(`🧠 اشتباه‌ها: ${learnFa(c.carelessPct)}٪ بی‌دقتی · ${learnFa(100 - c.carelessPct)}٪ شکاف دانشی`);
  if (best) out.push(`🕘 بهترین ساعت تمرینت: حدود ${learnFa(best.h)} (${learnFa(best.acc)}٪)`);
  out.push(`📈 سطح تطبیقی: ${exAbilityLabel(ab[0], ab[1])}`);
  return out.join("\n");
}

// ---------------------------------------------------------------------------- storage
async function exwRpc(env, fn, p) {
  if (exwMissingUntil > Date.now()) return { missing: true };
  try {
    return { ok: true, r: await lrpc(env, fn, p) };
  } catch (e) {
    if (rpcMissing(e)) {
      exwMissingUntil = Date.now() + 10 * 60e3;
      return { missing: true };
    }
    return { error: true };
  }
}

// ---------------------------------------------------------------------------- the cron run (every-minute trigger, Friday only)
async function exwTick(env, ctx, now = Date.now(), scheduledTime = now) {
  if (String(env.WEEKLY_REPORT ?? "1") === "0") return { ok: true, off: true };
  if (!env.SUPABASE_URL || !exwInWindow(now)) return { ok: true, skipped: true };
  if (typeof infraIsWatchdogMinute === "function" && infraIsWatchdogMinute(scheduledTime)) return { ok: true, skipped: "watchdog" };
  const week = exwWeekKey(now);
  const c = await exwRpc(env, "exam_weekly_claim", { week, limit: EXW_BATCH, lease_sec: 300 });
  if (c.missing) return { ok: true, missing: true };
  if (!c.ok) return { ok: false };
  const rows = Array.isArray(c.r?.rows) ? c.r.rows : [];
  if (!rows.length) return { ok: true, claimed: 0 };
  await getKvConfig(env).catch(() => ({}));
  const items = [];
  let sent = 0;
  for (const row of rows) {
    const base = { tg_id: String(row.tg_id), week, claim_id: String(c.r.claim_id) };
    try {
      const m = row.member;
      const access = m ? await resolveAccessContext(env, { ...m, telegram_user_id: String(row.tg_id) }) : null;
      if (!access || !access.mainAppUnlocked) {
        items.push({ ...base, status: "skipped" });
        continue;
      }
      const S = learnState(row.learn);
      const text = exwText(S, String(m.first_name || "").trim().slice(0, 30), now);
      if (!text) {
        items.push({ ...base, status: "skipped" });
        continue;
      }
      const uid = String(row.tg_id);
      const plat = await platformUrl(env).catch(() => "");
      const r = await tgRaw(env, "sendMessage", {
        chat_id: uid,
        text,
        disable_web_page_preview: true,
        reply_markup: await kb(env, uid, [
          [{ t: "🎯 تمرین ضعیف‌ترین مبحث", a: "ps", g: "auto" }, { t: "📈 پیشرفت من", a: "pg" }],
          plat ? [{ t: "📊 داشبورد کامل در پلتفرم", web: `${plat}/` }] : [],
          [{ t: "🔕 گزارش هفتگی نمی‌خوام", a: "wo" }],
        ]),
      });
      if (r.ok) {
        sent++;
        items.push({ ...base, status: "sent" });
      } else if (r.code === 403 || /blocked|deactivated|chat not found/i.test(r.desc || "")) items.push({ ...base, status: "skipped" });
      else items.push({ ...base, status: "failed" });
    } catch (e) {
      console.log(JSON.stringify({ evt: "weekly_error", msg: String(e?.message || e).slice(0, 120) }));
      items.push({ ...base, status: "failed" });
    }
  }
  await exwRpc(env, "exam_weekly_commit", { items });
  const clk = exwClock(now);
  if (clk.h === 21 && clk.m === 58) await exwRpc(env, "exam_purge", {});
  return { ok: true, claimed: rows.length, sent };
}

// ---------------------------------------------------------------------------- chat side: /weekly and the on/off buttons
async function exwSet(env, uid, off) {
  const x = await exwRpc(env, "exam_weekly_pref", { tg_id: String(uid), ...(off === null ? {} : { off }) });
  if (!x.ok) return { missing: true };
  return { off: !!x.r?.off, linked: x.r?.linked !== false };
}
function exwStateText(st) {
  if (st.missing) return "📊 گزارش هفتگی به‌زودی فعال می‌شه.";
  if (!st.linked) return "📊 گزارش هفتگی برای کسایی فرستاده می‌شه که یه بار پلتفرم یادگیری رو باز کرده باشن و تمرین کنن.";
  return st.off
    ? "🔕 گزارش هفتگی خاموشه. هر وقت خواستی دوباره روشنش کن."
    : "📊 گزارش هفتگی روشنه: جمعه‌ها یه خلاصهٔ کوتاه از تمرین‌های هفته‌ات برات می‌فرستم.";
}
async function exwCommand(env, chatId, uid) {
  const st = await exwSet(env, uid, null);
  const rows = st.missing || !st.linked ? [[{ t: "🏠 منوی اصلی", a: "h" }]] : [[st.off ? { t: "🔔 روشن کن", a: "wn" } : { t: "🔕 خاموش کن", a: "wo" }], [{ t: "🏠 منوی اصلی", a: "h" }]];
  return sendMessage(env, chatId, exwStateText(st), { reply_markup: await kb(env, uid, rows) });
}
async function exwCallback(env, cb, p, chatId, mid, uid) {
  const st = await exwSet(env, uid, p.action === "wo");
  await answerCallback(env, cb.id, st.missing ? "به‌زودی" : p.action === "wo" ? "خاموش شد" : "روشن شد", false);
  const rows = st.missing || !st.linked ? [[{ t: "🏠 منوی اصلی", a: "h" }]] : [[st.off ? { t: "🔔 روشن کن", a: "wn" } : { t: "🔕 خاموش کن", a: "wo" }], [{ t: "🏠 منوی اصلی", a: "h" }]];
  return sendMessage(env, chatId, exwStateText(st), { reply_markup: await kb(env, uid, rows) });
}
