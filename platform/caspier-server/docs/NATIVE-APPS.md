# Native apps — status: NOT BUILT

Supported today: the website, the installable PWA, and the Telegram Mini App.

A Capacitor (Android/iOS) or Tauri (desktop) shell around the same web build is feasible, but was **not** created or tested here: it needs a machine with the Android SDK / Xcode, signing keys and store accounts, none of which exist in this environment. Nothing in this repository claims otherwise. When you decide to do it, the web build in `dist/` is the content to wrap; the session cookie and CSP assume the page is served from one HTTPS origin, so a native shell should load the hosted site (or a custom scheme with its own cookie handling) rather than embed `file://` pages.
