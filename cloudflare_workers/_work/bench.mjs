// Before/after latency benchmark for the Caspier bot.
// Run: node cloudflare_workers/_work/bench.mjs [tgMs] [sbMs]
// Models production: Telegram API and Supabase round trips with the given latency.
import { loadBot, makeWorld } from "./edge_harness.mjs";

const TG = Number(process.argv[2] || 60);
const SB = Number(process.argv[3] || 90);
const USERS = 20;
const ROUNDS = 8;
const CMDS = ["/rules", "/help", "/channel", "/rules"];

function pct(arr, p) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

async function measure(edge) {
  const botMod = await loadBot(edge ? "bench-edge" : "bench-legacy");
  const w = makeWorld({ tgMs: TG, sbMs: SB, jitter: 15, users: USERS, edge, botMod });
  globalThis.fetch = w.mockFetch;
  const lat = [];
  const ids = [...w.members.keys()];
  for (let r = 0; r < ROUNDS; r++) {
    await Promise.all(
      ids.map(async (uid, i) => {
        const before = w.stats.sent.length;
        const t0 = performance.now();
        await w.webhook(w.msg(uid, CMDS[(r + i) % CMDS.length]));
        // first reply to this user after t0
        for (let k = 0; k < 400; k++) {
          const hit = w.stats.sent.slice(before).find((m) => m.chat_id === uid && m.at >= t0);
          if (hit) {
            if (r > 0) lat.push(hit.at - t0); // round 0 = cold start
            return;
          }
          await new Promise((res) => setTimeout(res, 5));
        }
      })
    );
    await w.settle();
  }
  return { p50: pct(lat, 50), p95: pct(lat, 95), sbCalls: w.stats.sb, tgCalls: w.stats.tg, n: lat.length };
}

// Legacy transport: updates are only read while a poll window is open.
// Bot cron listens 0–18.5s of every minute, admin relay ~24–42s (if configured).
function pollWait(t) {
  const windows = [
    [0, 18.5],
    [24, 42],
  ];
  for (const [a, b] of windows) if (t >= a && t < b) return 0;
  if (t < 24) return 24 - t;
  return 60 - t;
}
function pollWaitSamples(n = 20000) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(pollWait(Math.random() * 60) * 1000);
  return out;
}

const legacy = await measure(false);
const edge = await measure(true);
const waits = pollWaitSamples();
const legacyE2E50 = pct(waits, 50) + legacy.p50;
const legacyE2EAvg = waits.reduce((a, b) => a + b, 0) / waits.length + legacy.p50;
const legacyE2E95 = pct(waits, 95) + legacy.p95;

const fmt = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
console.log(`Latency model: Telegram ${TG}ms, Supabase ${SB}ms per call, ${USERS} concurrent users\n`);
console.log("Processing only (update in hand -> reply sent):");
console.log(`  legacy  p50 ${fmt(legacy.p50)}  p95 ${fmt(legacy.p95)}  (${legacy.sbCalls} Supabase calls)`);
console.log(`  edge v2 p50 ${fmt(edge.p50)}  p95 ${fmt(edge.p95)}  (${edge.sbCalls} Supabase calls)`);
console.log(`  speed-up ${(legacy.p50 / edge.p50).toFixed(1)}x\n`);
console.log("End to end (user sends -> reply), legacy poll mode vs webhook:");
console.log(`  legacy  p50 ${fmt(legacyE2E50)}  avg ${fmt(legacyE2EAvg)}  p95 ${fmt(legacyE2E95)}`);
console.log(`  edge v2 p50 ${fmt(edge.p50)}  p95 ${fmt(edge.p95)}`);
console.log(`  speed-up p50 ${(legacyE2E50 / edge.p50).toFixed(0)}x, avg ${(legacyE2EAvg / edge.p50).toFixed(0)}x, p95 ${(legacyE2E95 / edge.p95).toFixed(0)}x`);
