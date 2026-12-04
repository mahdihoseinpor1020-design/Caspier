#!/usr/bin/env bash
# Smoke tests against the LIVE endpoints right after a deploy (deploy-workers.yml). Exit 0 = healthy, 1 = roll back.
# Read-only and free: no AI call, no database write, no Telegram message. Each check is retried (new versions need a few
# seconds to reach every Cloudflare location).
#   BOT_URL   default https://caspier.mahdi-hoseinpor1020.workers.dev
#   APP_URL   default https://caspier-app.mahdi-hoseinpor1020.workers.dev
#   ADMIN_URL default https://caspier-admin.mahdi-hoseinpor1020.workers.dev
#   SMOKE_TRIES (6) · SMOKE_WAIT seconds between tries (5)
set -uo pipefail
BOT="${BOT_URL:-https://caspier.mahdi-hoseinpor1020.workers.dev}"; BOT="${BOT%/}"
APP="${APP_URL:-https://caspier-app.mahdi-hoseinpor1020.workers.dev}"; APP="${APP%/}"
ADMIN="${ADMIN_URL:-https://caspier-admin.mahdi-hoseinpor1020.workers.dev}"; ADMIN="${ADMIN%/}"
TRIES="${SMOKE_TRIES:-6}"; WAIT="${SMOKE_WAIT:-5}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
FAILED=0

# check <name> <url> <python expression over: status (int), ctype (str), body (str), j (parsed JSON or None)>
check() {
  local name="$1" url="$2" expr="$3" i
  for i in $(seq 1 "$TRIES"); do
    local code ctype
    code=$(curl -sS -m 20 -o "$TMP/body" -D "$TMP/head" -w '%{http_code}' -H 'cache-control: no-cache' "$url" 2>/dev/null || echo 000)
    ctype=$(grep -i '^content-type:' "$TMP/head" 2>/dev/null | tail -1 | cut -d' ' -f2- | tr -d '\r')
    if python3 - "$code" "$ctype" "$TMP/body" "$expr" <<'PY'
import json, sys
status, ctype, path, expr = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
body = open(path, encoding="utf-8", errors="replace").read()
try: j = json.loads(body)
except Exception: j = None
sys.exit(0 if eval(expr, {}, {"status": status, "ctype": ctype, "body": body, "j": j}) else 1)
PY
    then echo "✔ $name"; return 0; fi
    [ "$i" -lt "$TRIES" ] && sleep "$WAIT"
  done
  echo "✘ $name — $url answered HTTP ${code:-?}: $(head -c 200 "$TMP/body" 2>/dev/null | tr '\n' ' ')"
  FAILED=1
  return 1
}

check "bot /health"            "$BOT/health"         'status == 200 and j and j.get("ok") is True and j.get("runtime") == "edge-v2"'
check "bot /health/egress"     "$BOT/health/egress"  'status == 200 and j is not None and "configured" in j'
check "bot Mini App"           "$BOT/app"            'status == 200 and "text/html" in ctype'
check "platform /api/health"   "$APP/api/health"     'status == 200 and j and j.get("ok") is True and j.get("config", {}).get("database") is True'
check "platform gate page"     "$APP/"               'status == 200 and "text/html" in ctype'
check "admin panel"            "$ADMIN/"             'status < 500'

if [ "$FAILED" = 1 ]; then echo "SMOKE TESTS FAILED"; exit 1; fi
echo "smoke tests passed"
