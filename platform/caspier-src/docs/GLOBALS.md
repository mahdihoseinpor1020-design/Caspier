# Remaining window globals (public compatibility surface — NOT a security boundary)
Legacy inline code and the inlined modules communicate through these names. Treat every one as readable/callable by any
code already running in the frame. Security rests on CSP (script hashes, no eval), Trusted Types, the html-guard sanitizer,
the sealed agent and the allowlisted storage bridge — not on hiding these objects. Adding a global requires updating
`docs/globals-inventory.json` (checked by `tools/sec-scan.mjs`). Read-only/frozen exports: `CaspierActions`, `KGuard`,
`CaspierAlarm`, `LocalAI._numbers/_validate`, `DEMO.trust`, `Agent` (sealed; `audit()` returns deep copies).
