// E2E smoke of the admin panel («میز مدیریت») on a phone-sized screen (390×844, RTL): every main screen renders,
// no JavaScript error, no horizontal page scroll. The admin Worker runs in-process behind a tiny HTTP server; Supabase
// and Telegram are the in-memory fake. Needs Playwright (PLAYWRIGHT_DIR, default /tmp/pwq); skipped without it.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DB, reset, installFake, OWNER, ADMIN, USER } from "./admin_pro_fake.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let chromium = null;
for (const base of [import.meta.url, (process.env.PLAYWRIGHT_DIR || "/tmp/pwq") + "/"]) {
  try {
    ({ chromium } = createRequire(base.startsWith("file:") ? base : base + "x.js")("playwright"));
    break;
  } catch {}
}
installFake();
const admin = (await import(pathToFileURL(path.join(here, "..", "3_admin_worker", "admin.js")).href)).default;
const SECRET = "s".repeat(40);
const env = { SUPABASE_URL: "https://mock.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_mock", ADMIN_SESSION_SECRET: SECRET, ADMIN_TELEGRAM_IDS: `${OWNER},${ADMIN}`, TELEGRAM_BOT_TOKEN: "1:x" };
const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const body = b64u(JSON.stringify({ k: "admin_sess", u: OWNER, e: Math.floor(Date.now() / 1000) + 3600 }));
const SESSION = body + "." + b64u(crypto.createHmac("sha256", SECRET).update(body).digest());

test("E1 every main screen renders at 390×844 without errors or horizontal scroll", { skip: !chromium && "playwright not installed" }, async () => {
  reset();
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && k !== "origin") headers.set(k, v);
    headers.set("authorization", "Bearer " + SESSION); // the test signs in as the owner
    const r = await admin.fetch(new Request("http://127.0.0.1" + req.url, { method: req.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), env, { waitUntil() {} });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.route(/^https:\/\/telegram\.org\//, (r) => r.abort());
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message || e)));
    await page.goto(base + "/#dash");
    const shots = process.env.E2E_SHOTS;
    for (const v of ["dash", "users", `user/${USER}`, "usage", "content", "more", "pay", "bc", "sys", "audit", "roles", "fb"]) {
      await page.evaluate((h) => { location.hash = h; }, v);
      const id = "#v-" + v.split("/")[0];
      await page.waitForFunction((sel) => { const s = document.querySelector(sel); return s && !s.hidden && s.textContent.trim().length > 20 && !s.querySelector(".skel:only-child"); }, id, { timeout: 8000 });
      await page.waitForTimeout(150);
      const m = await page.evaluate((sel) => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth, bad: (document.querySelector("#toast.bad:not([hidden])") || {}).textContent || "", txt: document.querySelector(sel).textContent.length }), id);
      assert.ok(m.sw <= m.w + 1, `${v}: horizontal scroll (${m.sw} > ${m.w})`);
      assert.equal(m.bad, "", `${v}: error toast «${m.bad}»`);
      if (shots) await page.screenshot({ path: path.join(shots, `admin-${v.replace("/", "-")}.png`), fullPage: true });
    }
    // a write through the UI: the owner extends premium from the user page (confirm modal), and it is audited
    await page.evaluate((h) => { location.hash = h; }, `user/${USER}`);
    await page.waitForSelector("#v-user button");
    await page.getByRole("button", { name: "پرمیوم" }).click();
    await page.locator("#m-f input").fill("10");
    await page.click("#m-ok");
    await page.waitForFunction(() => /پرمیوم به‌روز شد/.test(document.querySelector("#toast").textContent));
    assert.ok(DB.casper_premium.length === 1 && DB.casper_audit_log.some((a) => a.action === "user_premium"));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
