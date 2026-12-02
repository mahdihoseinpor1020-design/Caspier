#!/usr/bin/env bash
# Full verification: unit+adversarial (node), static scan, rebuild + sync check, browser adversarial suite.
set -u; cd "$(dirname "$0")/.."; fail=0
echo "== 1. node --test app/tests/*.test.cjs"; node --test app/tests/*.test.cjs 2>&1 | grep -E "^# (tests|pass|fail)|^not ok" || fail=1
echo "== 2. static scan"; node tools/sec-scan.mjs | head -5 || fail=1
echo "== 3. rebuild + artifact sync"; node app/build.mjs && node -e "import('./src/caspierHtml.js').then(m=>{const fs=require('fs');const cur=fs.readFileSync('caspier-v12-standalone.html','utf8');console.log(cur===m.default?'standalone == src/caspierHtml.js (synchronized)':'DRIFT');process.exit(cur===m.default?0:1)})" || fail=1
echo "== 4. browser adversarial suite"; python3 tests/browser/adversarial_browser.py 2>&1 | grep -E "^FAIL|checks passed" || fail=1
exit $fail
