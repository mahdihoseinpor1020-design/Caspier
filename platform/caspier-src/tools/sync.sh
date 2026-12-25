#!/usr/bin/env bash
# build + write caspier-v12-standalone.html from src/caspierHtml.js (single source of truth = app/ sources)
set -e
cd "$(dirname "$0")/.."
node tools/gen-study-core.mjs   # the bot's counseling + crisis code, for the study tools in the app
node app/build.mjs
node -e "import('./src/caspierHtml.js').then(m=>{require('fs').writeFileSync('caspier-v12-standalone.html',m.default);console.log('standalone synced',m.default.length,'chars')})"
