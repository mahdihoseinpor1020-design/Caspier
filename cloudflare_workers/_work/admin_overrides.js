// ============================================================================
// Admin overrides (bot side) — generated into 2_bot_worker/index.js by build.py
// ----------------------------------------------------------------------------
//  The admin panel («میز مدیریت») writes three small casper_kv records; the bot reads them here (one read per
//  isolate every AOV_TTL_MS, a database hiccup keeps the last answer, and with nothing stored nothing changes):
//    admin_overrides  {KEY: "value"}  white-listed, non-secret knobs (daily AI caps, coach switch, flood limits)
//    ulim_map         {"<tg id>": {chat, voice, tts}}  per-user daily AI limits (override the plan's limit)
//    ban_list         {"<tg id>": {reason, at, by}}     banned users (admins can never be banned)
// ============================================================================

const AOV_TTL_MS = 30_000;
const AOV_KEYS = new Set([
  "AI_USER_DAILY",
  "AI_PREMIUM_DAILY",
  "AI_VOICE_DAILY",
  "AI_VOICE_PREMIUM_DAILY",
  "AI_TTS_DAILY",
  "AI_TTS_PREMIUM_DAILY",
  "AI_GLOBAL_DAILY",
  "INFRA_AI_DAILY",
  "FLOOD_PER_MIN",
  "IP_RATE_PER_MIN",
  "COACH_ENABLED",
]);
const AOV_BAN_TEXT = "⛔️ دسترسیت به کاسپیر فعلاً بسته شده.\nاگه فکر می‌کنی اشتباه شده، از /paysupport به تیم کاسپیر خبر بده.";
let aovState = { at: 0, flags: {}, ulim: {}, ban: {} };
let aovInflight = null;
const aovNoticeAt = new Map();

function aovObj(raw) {
  if (!raw) return {};
  let o = raw;
  if (typeof raw === "string") {
    try {
      o = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return o && typeof o === "object" && !Array.isArray(o) ? o : {};
}

// Loads the three records at most once per AOV_TTL_MS per isolate. Never throws.
async function aovRefresh(env, force = false) {
  const now = Date.now();
  if (!force && now - aovState.at < AOV_TTL_MS) return aovState;
  if (aovInflight) return aovInflight;
  aovInflight = (async () => {
    try {
      if (!env || !env.SUPABASE_URL) {
        aovState = { ...aovState, at: Date.now() };
        return aovState;
      }
      const kv = (await kvGetMany(env, ["admin_overrides", "ulim_map", "ban_list"])) || {};
      const flags = {};
      for (const [k, v] of Object.entries(aovObj(kv.admin_overrides))) if (AOV_KEYS.has(k) && v != null && v !== "") flags[k] = String(v);
      aovState = { at: Date.now(), flags, ulim: aovObj(kv.ulim_map), ban: aovObj(kv.ban_list) };
    } catch {
      aovState = { ...aovState, at: Date.now() }; // keep the last answer, try again after the TTL
    }
    return aovState;
  })().finally(() => {
    aovInflight = null;
  });
  return aovInflight;
}

// The value the admin set in the panel, else the Worker variable.
function ovGet(env, key) {
  if (AOV_KEYS.has(key) && aovState.flags[key] != null) return aovState.flags[key];
  return env ? env[key] : undefined;
}

// kind: "chat" | "voice" | "tts" → the admin's per-user daily limit, or null (use the plan's limit)
function aovUserLimit(uid, kind) {
  const r = aovState.ulim[String(uid)];
  if (!r || typeof r !== "object") return null;
  const v = r[kind];
  return Number.isInteger(v) && v >= 0 && v <= 5000 ? v : null;
}

function aovBanned(env, uid) {
  const id = String(uid || "");
  if (!id || !aovState.ban[id]) return false;
  try {
    if (typeof isAdminUser === "function" && isAdminUser(env, id)) return false;
  } catch {}
  return true;
}

// one notice per banned user per 10 minutes (per isolate)
function aovBanNoticeDue(uid) {
  const id = String(uid);
  const now = Date.now();
  const last = aovNoticeAt.get(id) || 0;
  if (now - last < 600_000) return false;
  aovNoticeAt.set(id, now);
  if (aovNoticeAt.size > 5000) aovNoticeAt.clear();
  return true;
}
