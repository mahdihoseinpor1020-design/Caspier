# Caspier v12.6 security remediation — ledger
STATUS: implementation complete for P0/P1/P2 items; see docs/SECURITY-REPORT.md (CONDITIONAL).
Re-verify any time: ./tools/verify-all.sh
Open follow-ups: (1) vendor WebLLM (vendor/web-llm.iife.js + vendor/web-llm.manifest.json with SHA-384) to re-enable the on-device model; (2) migrate the 67 class-C innerHTML sinks to DOM APIs; (3) rebuild the hosted artifact from src/App.jsx + src/csp.js; (4) test Firefox/Safari.
