# Production trust boundary (what the demo does NOT guarantee)

Caspier ships a **client-side demo backend** (`app/modules/demo-backend.js`). Everything the browser computes or stores is
*untrusted presentation/cache data*. This document is the contract for replacing it with a real server.

| Concern | Demo (this repo) | Production requirement |
|---|---|---|
| Identity | random per-browser pseudonym (`X-Demo-Device-Hint`), **never authentication** | server-issued session (HttpOnly, Secure, SameSite cookie or bearer); account derived **only** from it |
| Resource selection | client calls `/api/<resource>/me`; the URL carries no user id | server resolves `me` from the session; any id in a URL/body/header is ignored for authorization |
| Object-level authorization | none (single local user) | every user-owned object checked against the session account on every request (no IDOR) |
| Answer grading | computed locally (`demo-backend.js`) | server holds the answer key; the client sends only the picked option; correctness is computed server-side |
| Attempts / mastery / streak | local `S` state, tamperable | written only by the server from graded attempts; client copies are cache |
| Rewards / certificates | n/a | issued and signed by the server |
| Anti-cheat | none claimed | server-side timing, duplicate, replay and rate checks; never trust `elapsedMs`/`hintsUsed` from the client |
| Model output | numeric facts must exist in the source (`LocalAI._numbers`) | server-side validation of any generated content before storage |

## Rules a server integration must follow
1. Never accept a user id from the client as an authority. `X-Demo-Device-Hint` must be ignored (or rejected) by a real server.
2. Return 404 (not 403) for objects owned by someone else to avoid existence oracles.
3. Re-grade on the server; treat `correct`, `mastery`, `streak`, `studyMinutes` coming from the client as untrusted.
4. Rate-limit and idempotency-key all mutating endpoints (`/api/session/answer`).
5. The sandboxed frame must keep `sandbox="allow-scripts"` (no `allow-same-origin`); the storage bridge stays allowlisted.

`DEMO.trust` exposes `{ authoritativeGrading:false, authoritativeAttempts:false, authoritativeIdentity:false }` so tests and
code can assert the demo never claims authority.
