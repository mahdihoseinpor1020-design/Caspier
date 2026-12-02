# Caspier v12.6 — security remediation report
Release status: **CONDITIONAL** (see §E). All evidence below was produced by commands actually run (§F).

## A. Threat model (summary)
Attacker controls text fields, persisted JSON, files, model output, future server responses and may run in the same frame only
through an XSS bug. Defences are therefore layered: (1) no attacker-reachable code execution path (CSP hashes, no eval, no inline
handlers, Trusted Types, one sanitizing HTML boundary); (2) least-authority runtime (sealed agent with AbortSignal, allowlisted
storage bridge, sandbox without allow-same-origin); (3) untrusted-data gates (schemas, identifier schema, numeric/model-output gate,
image header limits); (4) explicit demo-vs-production trust boundary.

## B. Files
Changed: app/build.mjs, app/index.template.html, app/modules/{adaptive-engine,agent,app-main,brain-bridge,concept-graph,demo-backend,island,caspier-store,local-ai,cs-inline,refined,security,settings}.js, src/App.jsx, src/caspierHtml.js (generated), app/tests/{loop,regression,security}.test.cjs.
New: app/csp.mjs, src/csp.js (generated), app/modules/{action-bus,html-guard,avatar-crop}.js, app/tests/adversarial.test.cjs, tests/browser/adversarial_browser.py, tools/{sec-scan.mjs,verify-all.sh}, docs/{SECURITY-REPORT,SECURITY-PROGRESS,PRODUCTION-BOUNDARY,GLOBALS,SINK-INVENTORY}.md, docs/{sink,globals}-inventory.json.
Test edits disclosure: loop/regression tests were changed in the earlier "real data" feature (new accounts start empty instead of a fake 148-attempt history) and security.test.cjs only gained the new agent tool names. No security assertion was weakened; the 69 original tests still pass.

## C. Fixes
| # | Vulnerability / root cause (file:line) | Exploit scenario | Fix | Regression test | Result |
|---|---|---|---|---|---|
| 1 | Runtime remote JS: `import('https://esm.run/...')` (orig local-ai.js:480) | CDN/supply-chain compromise = code execution | removed; WebLLM only from a vendored, SHA-384-verified bundle (build.mjs), else fail-closed (local-ai.js:484) | S1,S3,S5,S6, scan rule remote-import | PASS |
| 2 | CSP `script-src 'unsafe-inline' esm.run jsdelivr` (orig template line 4) | any injected inline script runs | `script-src` = 34 SHA-256 hashes only; Trusted Types required; `connect-src` = 2 Wikipedia origins; single source app/csp.mjs → meta, src/csp.js (iframe), tests | S1,S3,S4, browser CSP probe | PASS |
| 3 | 101 inline `on*=` handlers | blocked by new CSP / XSS vector | renamed to `data-on-*`, executed by closed-grammar action-bus.js (build-time allowlist, no eval) | B1,B2, UI sweeps | PASS |
| 4 | Raw HTML sinks (97 `innerHTML=`, 1 `insertAdjacentHTML`) relied on caller escaping | one missed escape = XSS | html-guard.js: all sinks (innerHTML/outerHTML/insertAdjacentHTML/ShadowRoot) parse in an inert doc, allowlist tags/attrs, insert nodes; document.write disabled; docs/SINK-INVENTORY.md (A=29,C=67,D=0) | browser XSS: 22 payloads × 5 sinks; scan html-sink-new | PASS (centralized, not eliminated — §E) |
| 5 | `withTimeout` only rejected (orig agent.js) | timed-out tool still performed side effect | AbortSignal per call; abort on timeout/cancel/supersede/budget/error; tools must accept signal or declare `sync:true`; retries only for `idempotent:true` and never after abort (agent.js:104-111+) | A1–A6 | PASS |
| 6 | Shallow `Object.freeze(rec)`, `audit()` returned internals | history rewrite via nested mutation | deepClone at ingestion + deepFreeze, copies on read, seq + SHA-256 hash chain, `Agent.verifyAudit()` (agent.js:92,651) | A7,A8 | PASS |
| 7 | Device UUID in URLs / `X-Device-Id` read like an identity | IDOR once a real server is attached | URLs use `/me`; header renamed `X-Demo-Device-Hint`; `DEMO_IDENTITY.authoritative=false`; docs/PRODUCTION-BOUNDARY.md | I1,I2 | PASS (demo only) |
| 8 | Client-side grading looked authoritative | tampering | `DEMO.trust` flags + boundary doc; no claim of tamper-proofing | I3,I4 | PASS (doc/contract) |
| 9 | `localStorage.clear()` wiped only memory shim (security.js:164) | fake privacy wipe | now throws "not supported" | K1,K2 | PASS |
| 10 | Numeric check allowed single digits (`n.length>1`) (orig local-ai) | fabricated "۵ بار" accepted | `numTokens/numbersCheck` (NFKC, all digit scripts, decimals, signs, sci-notation, separators, split digits) + `modelReject` gate (markup, links, control/bidi, injection phrases, length, script mix) (local-ai.js:665,692) | L1–L4 | PASS |
| 11 | Plain-object maps for attacker-influenced keys | `__proto__`/`constructor` collisions | null-prototype maps, identifier schema + caps, detached records for invalid ids, ConceptGraph maps prototype-free (adaptive-engine.js:95-97) | P1–P3 | PASS |
| 12 | Image dimensions checked after decode | pixel bomb / zip-ratio DoS | header sniff (PNG/JPEG/WebP) before decode; side/pixel/ratio caps; constrained `createImageBitmap` resize; legacy decode path unreachable (fail closed); no object URLs (avatar-crop.js:11,33) | F1 + browser: bomb, ratio, garbage, truncated, MIME, 6 MB, 6 cycles | PASS |
| 13 | Generic `KSafe.clean` was the only gate | oversized/odd shapes persisted | per-key schemas for profile/tasks/quick-notes/settings on load AND save (caspier-store.js:60) | K3,K4 | PASS |
| 14 | Global mutable surface | — | inventory + CI guard for new globals; frozen read-only exports; doc docs/GLOBALS.md | scan global-new | PARTIAL (documented, not refactored) |

## D. Attacks that existing controls already stopped
Bridge: forged bridge id / wrong key / non-string / oversize / clear op / total overflow (K2). `KSafe.clean` depth/size limits (K4 deep nesting, 20 000-deep arrays). Sealed agent `register()` after lock (A10). Idempotent replay and stale question id (I4). Concurrent-tab write conflict in CaspierStore (browser suite). Sandbox without allow-same-origin (S4).

## E. Remaining risks (not solvable purely client-side or not done)
1. **On-device model is unavailable until a vendored, hash-verified WebLLM bundle is supplied** (no network here, so I could not vendor it). Standalone falls back to the local rule engine. This is a deliberate fail-closed functional reduction.
2. HTML sinks are *centralized and sanitized*, not replaced by DOM APIs: 67 dynamic sinks remain (class C). Migrating them is a larger refactor.
3. Global state is documented and guarded, not reduced.
4. Server-side authN/Z, grading, anti-cheat, rate limits are a contract (docs/PRODUCTION-BOUNDARY.md); the demo cannot enforce them.
5. Number words ("پنج") and non-numeric fabrications in model text are not detectable by token checks; mixed-script concept ids are allowed (needed for "ATP سنتاز").
6. Verified only in Chromium. Trusted Types enforcement is Chromium-class; other browsers rely on html-guard + CSP. The hosted artifact `caspier-refined.html` was NOT rebuilt (src/App.jsx now imports src/csp.js; rebuild the host to pick it up).
7. A same-frame attacker who already executes JS is out of scope for any client-only control.

## F. Commands run (real results)
`./tools/verify-all.sh` → node tests **103 pass / 0 fail** (69 original + 34 new); `sec-scan: PASS` (A=29, C=67, 34 script hashes); rebuild: `standalone == src/caspierHtml.js`; browser adversarial suite **23/23**.
Also run: scanner negative control (injected eval/new Function/remote import/inline handler/new origin/new sink/new global → all rules fired, S2); UI regression: strict-CSP boot with 0 console errors, 5 views × 2 themes × 4 viewports, learning flow (3 answered questions, streak/trend persisted), avatar crop + reload, timer alarm, agent settings via composer, local-AI answer.

## G. Final release status: **CONDITIONAL**
All P0/P1 items are implemented and covered by passing tests except where §E states otherwise (vendored model, sink migration).
