/* ------------------------------------------------------------ fair AI scheduling (per isolate, memory only)
   Interactive AI (chat, coach, voice, speech) waits in a FAIR queue instead of failing: at most SCHED_PER_USER calls of one student run
   at once, at most SCHED_GLOBAL in the whole isolate, and a free slot goes round-robin to the next STUDENT (not the next request), so
   one busy student never starves the class. Background work (question-bank top-up) runs only while a reserve of slots is free and
   never waits: it yields to students. A student who waited too long gets a friendly «صف» answer with retryAfter (the app retries). */
const SCHED_GLOBAL = 8, SCHED_PER_USER = 2, SCHED_BG_RESERVE = 3, SCHED_WAIT_MS = 20000;
const SCHED_FA = { queue: 'الان چند نفر هم‌زمان دارن از کاسپیر می‌پرسن 🙂 سؤالت تو صف بود و نوبتش نرسید؛ چند ثانیه دیگه دوباره بفرست.' };
function createAiSched({ global = SCHED_GLOBAL, perUser = SCHED_PER_USER, bgReserve = SCHED_BG_RESERVE, waitMs = SCHED_WAIT_MS, now = () => Date.now() } = {}) {
  let active = 0;
  const perActive = new Map();              /* user → running calls */
  const waiting = new Map();                /* user → [{ grant, timer }] (insertion order = round-robin order) */
  const stats = { granted: 0, queued: 0, timedOut: 0, bgSkipped: 0, maxWait: 0 };
  const userActive = (u) => perActive.get(u) || 0;
  function release(u) {
    active--; const n = userActive(u) - 1; if (n > 0) perActive.set(u, n); else perActive.delete(u);
    pump();
  }
  function start(u) { active++; perActive.set(u, userActive(u) + 1); stats.granted++; let done = false; return () => { if (!done) { done = true; release(u); } }; }
  function pump() {
    while (active < global) {
      let picked = null;
      for (const [u, q] of waiting) { if (q.length && userActive(u) < perUser) { picked = u; break; } }
      if (picked === null) return;
      const q = waiting.get(picked), item = q.shift();
      waiting.delete(picked); if (q.length) waiting.set(picked, q);            /* to the back of the line: the next student goes first */
      clearTimeout(item.timer); item.grant(start(picked));
    }
  }
  /* interactive: resolves with release() once a slot is free; rejects with HttpError 429 ai_queue after waitMs */
  function acquire(user) {
    const u = String(user || 'anon');
    if (active < global && userActive(u) < perUser && !waiting.size) return Promise.resolve(start(u));
    stats.queued++;
    const t0 = now();
    return new Promise((resolve, reject) => {
      const item = { grant: (rel) => { stats.maxWait = Math.max(stats.maxWait, now() - t0); resolve(rel); }, timer: null };
      item.timer = setTimeout(() => {
        const q = waiting.get(u); if (q) { const i = q.indexOf(item); if (i >= 0) q.splice(i, 1); if (!q.length) waiting.delete(u); }
        stats.timedOut++;
        reject(new HttpError(429, 'ai_queue', { retryAfter: 5, queue: true, message: SCHED_FA.queue }));
      }, waitMs);
      if (!waiting.has(u)) waiting.set(u, []);
      waiting.get(u).push(item);
      pump();
    });
  }
  /* background: a slot only when students leave a reserve free; null = skip now (the next top-up tries again) */
  function tryBackground() {
    if (waiting.size || active >= global - bgReserve) { stats.bgSkipped++; return null; }
    return start('~bg');
  }
  async function run(user, fn) { const rel = await acquire(user); try { return await fn(); } finally { rel(); } }
  return { acquire, tryBackground, run, stats, get active() { return active; }, get waiting() { let n = 0; for (const q of waiting.values()) n += q.length; return n; } };
}
