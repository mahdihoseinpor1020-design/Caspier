/* Parent side of the storage bridge (pure, unit-tested: app/tests/security.test.cjs).
   The sandboxed frame has an opaque origin, so the ONLY controls are: source window
   (checked by the caller), bridgeId, exact key allowlist, typed values, size caps.
   KEYS must match KSafe.KEYS in app/modules/security.js (a test asserts it). */
export const KEYS = Object.freeze([
  "caspier:learner-state", "caspier:kv:coach_user_name", "caspier:kv:coach_device_id",
  "caspier:kv:coach_goal_minutes", "caspier:kv:coach_onboarded", "caspier:tasks", "caspier:island-timer",
  "caspier:settings", "caspier:profile", "caspier:quick-notes", "caspier:chat", "caspier:memory", "caspier:panel-meta", "caspier:owner", "caspier:tour", "caspier:sync-queue",
  "caspier:kv:rank_gpa",
]);
export const LEGACY = Object.freeze(["caspier_tasks", "caspier_name", "caspier_island_timer"]); // read for migration / remove only
export const MAX_VALUE = 1024 * 1024;
export const MAX_TOTAL = 2 * 1024 * 1024;
const OK = new Set(KEYS), OLD = new Set(LEGACY);
export const isAllowedKey = (k) => typeof k === "string" && OK.has(k);
export const isLegacyKey = (k) => typeof k === "string" && OLD.has(k);

export function newBridgeId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16); c.getRandomValues(b);   // throws if no CSPRNG: never Math.random
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/* Seed handed to the frame: exact keys only (legacy ones so the frame can migrate+delete them). */
export function readSeed(storage, bridgeId) {
  const out = {};
  let total = 0;
  try {
    for (const k of [...KEYS, ...LEGACY]) {
      const v = storage.getItem(k);
      if (typeof v !== "string" || v.length > MAX_VALUE || (total += v.length) > MAX_TOTAL) continue;
      out[k] = v;
    }
  } catch (e) { /* host blocks storage: frame falls back to memory */ }
  out.__bridgeId = bridgeId;
  return out;
}

/* d = event.data, ctx = { bridgeId, storage }. Caller has already checked e.source. */
export function handleBridgeMessage(d, ctx) {
  const no = (reason) => ({ ok: false, reason });
  if (!d || typeof d !== "object" || d.__caspier !== "store") return no("shape");
  if (!ctx || typeof ctx.bridgeId !== "string" || !ctx.bridgeId || d.bridgeId !== ctx.bridgeId) return no("bridgeId");
  if (typeof d.key !== "string") return no("key-type");
  try {
    if (d.op === "set") {
      if (!isAllowedKey(d.key)) return no("key");
      if (typeof d.value !== "string" || d.value.length > MAX_VALUE) return no("value");
      let total = d.value.length;
      for (const k of KEYS) if (k !== d.key) total += (ctx.storage.getItem(k) || "").length;
      if (total > MAX_TOTAL) return no("total");
      ctx.storage.setItem(d.key, d.value);
      return { ok: true };
    }
    if (d.op === "remove") {
      if (!isAllowedKey(d.key) && !isLegacyKey(d.key)) return no("key");
      ctx.storage.removeItem(d.key);
      return { ok: true };
    }
  } catch (err) { return no("storage"); }   // quota / blocked: frame keeps its in-memory copy
  return no("op");                          // 'clear' and anything unknown
}
