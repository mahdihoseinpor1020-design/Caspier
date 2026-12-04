// ============================================================================
// Broadcast delivery engine (shared by the bot worker and the admin worker).
// GENERATED INTO BOTH BUNDLES by _work/build.py from _work/bc_engine.js — edit it there.
// ----------------------------------------------------------------------------
//  • Built for the Workers FREE plan: one batch never makes more than
//    BCX_BATCH + 9 subrequests (Telegram sends + a fixed handful of Supabase
//    calls), far under the 50-subrequest cap of a single invocation.
//  • Claims are atomic without any new SQL: a pending target is "leased" by a
//    conditional PATCH (status=pending AND lease free/expired), so the bot's
//    dispatcher and the admin fallback can never send the same row twice.
//    The lease lives in the existing `error` column ("lease:<until-ms>:<who>:a<n>").
//  • Telegram rules: ≤ BCX_BATCH messages per slice (≈20/s when slices are
//    chained every second, below the ~30/s bot limit), 429 retry_after honoured
//    (the rest of the slice is re-leased until then), 403 / blocked / deactivated
//    → status "blocked", other permanent errors → "failed", transient errors
//    (5xx, timeouts) retried up to BCX_MAX_ATTEMPTS times.
//  • Works on the LIVE schema too: casper_broadcasts may be the legacy table
//    (no html / started_at / updated_at columns, parse_mode instead of html);
//    writes drop unknown columns and retry.
// ============================================================================

const BCX_BATCH = 20;
const BCX_LEASE_MS = 90_000;
const BCX_MAX_ATTEMPTS = 6; // transient errors: 15 s, 30 s, 1, 2, 4 min (+ jitter) ≈ 8 min of outage survived
// Exponential backoff for a transient failure (attempt a = 1, 2, …), capped at 10 minutes, ±20 % jitter so a recovered
// Telegram is not hit by every leased row in the same second.
function bcxBackoffMs(a, rnd = Math.random()) {
  const base = Math.min(600_000, 15_000 * Math.pow(2, Math.max(0, a - 1)));
  return Math.round(base * (0.8 + 0.4 * rnd));
}
const BCX_WAVE = 6;
const BCX_FIELDS = "id,telegram_user_id,first_name,lang,error";

function bcxEscape(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function bcxLease(untilMs, who, attempts = 0) {
  return `lease:${String(Math.max(0, Math.floor(untilMs))).padStart(13, "0")}:${String(who || "w").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24)}:a${attempts}`;
}
function bcxLeaseAttempts(err) {
  const m = /^lease:\d{13}:[A-Za-z0-9_-]*:a(\d{1,2})$/.exec(String(err || ""));
  return m ? Number(m[1]) : 0;
}
// PostgREST filter: lease free (NULL) or expired (lexically smaller than "lease:<now>").
function bcxFreeFilter(nowMs) {
  return `or=(error.is.null,error.lt.${encodeURIComponent(`"lease:${String(Math.floor(nowMs)).padStart(13, "0")}"`)})`;
}

function bcxIsHtml(bc) {
  return !!(bc && (bc.html === true || String(bc.parse_mode || "").toUpperCase() === "HTML"));
}

function bcxSafeUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return null;
    return u.href;
  } catch {
    return null;
  }
}

// One Telegram payload for one recipient (personalised {name}, translation by language, button, photo).
function bcxPayload(bc, recipient) {
  const lang = String(recipient?.lang || "").toLowerCase();
  const tr = bc?.translations && typeof bc.translations === "object" ? bc.translations[lang]?.body : null;
  const html = bcxIsHtml(bc);
  const name = recipient?.first_name || "عضو گرامی";
  const text = String(tr || bc?.body || "").replace(/\{name\}/g, html ? bcxEscape(name) : name);
  const extra = {};
  if (html) extra.parse_mode = "HTML";
  const url = bc?.button_text && bc?.button_url ? bcxSafeUrl(bc.button_url) : null;
  if (url) extra.reply_markup = { inline_keyboard: [[{ text: String(bc.button_text).slice(0, 64), url }]] };
  const chat_id = String(recipient?.telegram_user_id ?? "");
  if (bc?.photo_file_id) {
    return { method: "sendPhoto", payload: { chat_id, photo: bc.photo_file_id, caption: text.slice(0, 1024), ...extra } };
  }
  return { method: "sendMessage", payload: { chat_id, text: text.slice(0, 4096), disable_web_page_preview: true, ...extra } };
}

function bcxClassify(res) {
  if (res && res.ok) return "sent";
  const code = Number(res?.code || 0);
  const desc = String(res?.desc || "");
  if (code === 429) return "retry_after";
  if (code === 403 || /blocked|deactivated|chat not found|user not found|PEER_ID_INVALID|kicked/i.test(desc)) return "blocked";
  if (code >= 500 || code === 0 || /timeout|timed out|network|fetch/i.test(desc)) return "transient";
  return "failed";
}

// PATCH a broadcast row; columns missing on the live (legacy) table are dropped and the write retried.
async function bcxPatchBroadcast(env, io, bid, body) {
  let b = { ...body };
  for (let i = 0; i < 4; i++) {
    try {
      await io.db(env, `casper_broadcasts?id=eq.${Number(bid)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify(b),
      });
      return true;
    } catch (e) {
      const col = e?.missingColumn;
      if (col && col in b) {
        delete b[col];
        if (!Object.keys(b).length) return false;
        continue;
      }
      throw e;
    }
  }
  return false;
}

async function bcxCounts(env, io, bid) {
  const q = (s) => io.count(env, "casper_broadcast_targets", `broadcast_id=eq.${Number(bid)}&status=eq.${s}`).catch(() => 0);
  const [pending, sent, blocked, failed] = await Promise.all([q("pending"), q("sent"), q("blocked"), q("failed")]);
  return { pending, sent, blocked, failed };
}

// Deliver one slice of the oldest active broadcast (or of `opts.bid`).
// io = { db(env, path, options), count(env, table, query), tg(env, method, payload) }
async function bcxRunBatch(env, io, opts = {}) {
  const who = opts.worker || "w";
  const max = Math.max(1, Math.min(BCX_BATCH, Number(opts.maxSends) || BCX_BATCH));
  const now = Date.now();
  const out = { idle: false, bid: null, status: null, claimed: 0, sent: 0, blocked: 0, failed: 0, retried: 0, retryAfter: 0, remaining: null, done: false };

  const bcRows = opts.bid
    ? await io.db(env, `casper_broadcasts?id=eq.${Number(opts.bid)}&select=*`)
    : await io.db(env, "casper_broadcasts?status=eq.sending&select=*&order=id.asc&limit=1");
  const bc = Array.isArray(bcRows) ? bcRows[0] : null;
  if (!bc) return { ...out, idle: true };
  out.bid = bc.id;
  out.status = bc.status;
  if (bc.status !== "sending") return { ...out, idle: true };

  // 1) pick candidates, 2) lease them atomically (only rows still pending + free come back)
  const cand =
    (await io.db(
      env,
      `casper_broadcast_targets?broadcast_id=eq.${Number(bc.id)}&status=eq.pending&${bcxFreeFilter(now)}&select=id,error&order=id.asc&limit=${max}`
    )) || [];
  let claimed = [];
  if (cand.length) {
    const ids = cand.map((r) => Number(r.id)).filter(Number.isFinite);
    claimed =
      (await io.db(
        env,
        `casper_broadcast_targets?id=in.(${ids.join(",")})&status=eq.pending&${bcxFreeFilter(now)}&select=${BCX_FIELDS}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ error: bcxLease(now + BCX_LEASE_MS, who, 0) }),
        }
      )) || [];
    // carry the previous attempt count (transient failures) on each row
    const prevById = new Map(cand.map((r) => [Number(r.id), r]));
    claimed = claimed.map((r) => ({ ...r, attempts: bcxLeaseAttempts(prevById.get(Number(r.id))?.error) }));
  }
  out.claimed = claimed.length;

  const res = { sent: [], blocked: new Map(), failed: new Map(), later: [], retry: [] };
  let pauseUntil = 0;
  for (let i = 0; i < claimed.length; i += BCX_WAVE) {
    const wave = claimed.slice(i, i + BCX_WAVE);
    if (pauseUntil) {
      res.later.push(...wave);
      continue;
    }
    await Promise.all(
      wave.map(async (t) => {
        if (pauseUntil) {
          res.later.push(t);
          return;
        }
        const { method, payload } = bcxPayload(bc, t);
        let r;
        try {
          r = await io.tg(env, method, payload);
        } catch (e) {
          r = { ok: false, code: 0, desc: String(e?.message || "network") };
        }
        const kind = bcxClassify(r);
        if (kind === "sent") res.sent.push(t.id);
        else if (kind === "retry_after") {
          const wait = Math.max(1, Math.min(120, Number(r.retry_after || 3)));
          pauseUntil = Math.max(pauseUntil, Date.now() + wait * 1000);
          out.retryAfter = Math.max(out.retryAfter, wait);
          res.later.push(t);
        } else if (kind === "blocked") {
          const k = String(r.desc || "blocked").slice(0, 180);
          if (!res.blocked.has(k)) res.blocked.set(k, []);
          res.blocked.get(k).push(t.id);
        } else if (kind === "transient" && (t.attempts || 0) + 1 < BCX_MAX_ATTEMPTS) {
          res.retry.push(t);
        } else {
          const k = String(r.desc || `error ${r.code || ""}`).slice(0, 180);
          if (!res.failed.has(k)) res.failed.set(k, []);
          res.failed.get(k).push(t.id);
        }
      })
    );
  }

  const tasks = []; // thunks: each write can be run again
  const nowIso = new Date().toISOString();
  if (res.sent.length) {
    tasks.push(() =>
      io.db(env, `casper_broadcast_targets?id=in.(${res.sent.join(",")})`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "sent", sent_at: nowIso, error: null }),
      })
    );
  }
  for (const [desc, ids] of res.blocked) {
    tasks.push(() =>
      io.db(env, `casper_broadcast_targets?id=in.(${ids.join(",")})`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "blocked", error: desc }),
      })
    );
  }
  for (const [desc, ids] of res.failed) {
    tasks.push(() =>
      io.db(env, `casper_broadcast_targets?id=in.(${ids.join(",")})`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "failed", error: desc }),
      })
    );
  }
  if (res.later.length) {
    // 429: keep them pending, leased until Telegram allows sending again.
    const until = Math.max(pauseUntil, Date.now() + 1000);
    tasks.push(() =>
      io.db(env, `casper_broadcast_targets?id=in.(${res.later.map((t) => t.id).join(",")})&status=eq.pending`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ error: bcxLease(until, who, 0) }),
      })
    );
  }
  if (res.retry.length) {
    const byAttempt = new Map();
    for (const t of res.retry) {
      const a = (t.attempts || 0) + 1;
      if (!byAttempt.has(a)) byAttempt.set(a, []);
      byAttempt.get(a).push(t.id);
    }
    for (const [a, ids] of byAttempt) {
      tasks.push(() =>
        io.db(env, `casper_broadcast_targets?id=in.(${ids.join(",")})&status=eq.pending`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ error: bcxLease(Date.now() + bcxBackoffMs(a), who, a) }),
        })
      );
    }
  }
  // Every result write is tried twice: a "sent" mark that never lands would let the lease expire and the row be sent again,
  // a lost "pending" lease would let it be retried too early. Writes are idempotent (same PATCH), so a retry is safe.
  const settled = await Promise.allSettled(
    tasks.map((run) =>
      run().catch(async () => {
        await new Promise((r) => setTimeout(r, 300));
        return run();
      })
    )
  );
  if (settled.some((s) => s.status === "rejected")) out.writeError = true;

  out.sent = res.sent.length;
  out.blocked = [...res.blocked.values()].reduce((n, a) => n + a.length, 0);
  out.failed = [...res.failed.values()].reduce((n, a) => n + a.length, 0);
  out.retried = res.later.length + res.retry.length;

  const remaining = await io
    .count(env, "casper_broadcast_targets", `broadcast_id=eq.${Number(bc.id)}&status=eq.pending`)
    .catch(() => null);
  out.remaining = remaining;
  if (remaining === 0) {
    await bcxPatchBroadcast(env, io, bc.id, { status: "done", finished_at: nowIso, updated_at: nowIso }).catch(() => false);
    out.done = true;
    out.status = "done";
  }
  // When to run the next slice: after a 429 wait, soon when work is flowing, later when every row is leased elsewhere.
  out.waitMs = out.done ? 0 : out.retryAfter ? out.retryAfter * 1000 : out.claimed ? 1000 : 5000;
  return out;
}
