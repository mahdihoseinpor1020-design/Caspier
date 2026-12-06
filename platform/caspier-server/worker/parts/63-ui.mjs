/* ---- v16 graphics memory: the student's «خودکار/سبک» pick and the graphics tier each of their devices settled on --------------
   Kept inside the learner state (learn_state.data.ui) — no new table, no new SQL. The platform reads/writes it through
   GET/POST /api/learn/ui (session + live access, CSRF on POST, rate limited); the bot's Mini App reads it (POST /api/gfx there).
   Shape:  ui = { gfx: { pick: 'auto'|'lite'|'full', pickAt: ms, dev: [{ fp, t: 'full'|'mid'|'lite', at: ms, up: ms, src }] } }
     fp   a 6–16 char [a-z0-9] device hash made by the app (user agent without versions, screen, pixel ratio, cores, memory)
     up   the earliest time the app may try a higher tier on that device again (0 = any time); never more than 60 days ahead
   Newest device first, at most UI_MAX_DEV devices. Pure functions: the route below and the e2e fake use the same code. */
const UI_TIERS = new Set(['full', 'mid', 'lite']);
const UI_PICKS = new Set(['auto', 'lite', 'full']);
const UI_MAX_DEV = 6;
const UI_UP_MAX = 60 * 86400000;
const UI_FP = /^[a-z0-9]{6,16}$/;
/* v17 first-run guide: which sections' guided tours this account has finished (or skipped). { tourDone: 'home' } adds one, { tourReset: true } clears all. */
const UI_TOURS = new Set(['home', 'practice', 'coach', 'progress', 'profile']);
const uiNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
const uiSrc = (v) => (typeof v === 'string' ? v.replace(/[^a-z]/g, '').slice(0, 8) : '');
function uiView(raw) {
  const g = raw && typeof raw === 'object' && raw.gfx && typeof raw.gfx === 'object' && !Array.isArray(raw.gfx) ? raw.gfx : {};
  const seen = new Set();
  const dev = (Array.isArray(g.dev) ? g.dev : [])
    .filter((d) => d && typeof d === 'object' && typeof d.fp === 'string' && UI_FP.test(d.fp) && UI_TIERS.has(d.t) && !seen.has(d.fp) && seen.add(d.fp))
    .slice(0, UI_MAX_DEV)
    .map((d) => ({ fp: d.fp, t: d.t, at: uiNum(d.at), up: uiNum(d.up), src: uiSrc(d.src) }));
  const t = raw && typeof raw === 'object' && raw.tour && typeof raw.tour === 'object' && !Array.isArray(raw.tour) ? raw.tour : {};
  const done = (Array.isArray(t.done) ? t.done : []).filter((x, i, a) => UI_TOURS.has(x) && a.indexOf(x) === i);
  const tv = Number.isInteger(t.v) && t.v > 0 && t.v < 100 ? t.v : 0;
  return { gfx: { pick: UI_PICKS.has(g.pick) ? g.pick : 'auto', pickAt: uiNum(g.pickAt), dev }, tour: { done, at: uiNum(t.at), v: tv } };
}
/* body = { pick? } and/or { fp, t, up?, src? }; anything else is a 400. Returns the new ui object. */
function uiMerge(raw, body, now) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const hasPick = b.pick !== undefined, hasDev = b.fp !== undefined || b.t !== undefined, hasTour = b.tourDone !== undefined || b.tourReset !== undefined;
  if (!hasPick && !hasDev && !hasTour) throw new HttpError(400, 'validation');
  if (b.tourDone !== undefined && !UI_TOURS.has(b.tourDone)) throw new HttpError(400, 'validation');
  if (b.tourReset !== undefined && b.tourReset !== true) throw new HttpError(400, 'validation');
  if (b.tourV !== undefined && !(Number.isInteger(b.tourV) && b.tourV > 0 && b.tourV < 100)) throw new HttpError(400, 'validation');
  if (hasPick && !UI_PICKS.has(b.pick)) throw new HttpError(400, 'validation');
  if (hasDev && (typeof b.fp !== 'string' || !UI_FP.test(b.fp) || !UI_TIERS.has(b.t))) throw new HttpError(400, 'validation');
  const v = uiView(raw), g = v.gfx;
  if (hasPick) { g.pick = b.pick; g.pickAt = now; }
  if (hasDev) {
    const up = Math.min(uiNum(b.up), now + UI_UP_MAX);
    g.dev = [{ fp: b.fp, t: b.t, at: now, up: up > now ? up : 0, src: uiSrc(b.src) }, ...g.dev.filter((d) => d.fp !== b.fp)].slice(0, UI_MAX_DEV);
  }
  /* a newer guide version starts the account's progress over (so existing students see the new guide once) */
  if (b.tourV !== undefined && v.tour.v !== b.tourV) v.tour = { done: [], at: now, v: b.tourV };
  if (b.tourReset === true) v.tour = { done: [], at: now, v: b.tourV !== undefined ? b.tourV : v.tour.v };
  if (b.tourDone !== undefined && v.tour.done.indexOf(b.tourDone) < 0) { v.tour.done.push(b.tourDone); v.tour.at = now; }
  return v;
}
