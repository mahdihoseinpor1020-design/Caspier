#!/usr/bin/env bash
# Turn کاسپیر's maintenance mode («داریم به‌روز می‌کنیم») on or off from a GitHub workflow (deploy-workers.yml, maintenance.yml).
#   ops/maintenance.sh on [minutes] [by] [hold]  default 30 minutes (cap 120; with "hold" up to 360 and deploys cannot switch it off)
#   ops/maintenance.sh off [by]
#   ops/maintenance.sh status
# Auth (secrets are read from the environment and never printed):
#   APP_SECRET     → ops key = HMAC(HMAC(APP_SECRET, "caspier-gemini-egress-v1"), "caspier-maintenance-v1"); the request carries
#                    x-caspier-ops: <unix ts>.<HMAC(ops key, "maint|<ts>|<body>")>  (the bot's GEMINI_EGRESS_SECRET is that inner HMAC)
#   ENGINEER_TOKEN → x-caspier-engineer header (alternative)
# Targets: the bot (BOT_URL)/ops/maintenance, then the platform (APP_URL)/api/ops/maintenance as a fallback. Both write the same
# database record, so one success is enough. An unreachable endpoint never fails the caller: exit 0 unless MAINT_STRICT=1.
set -uo pipefail
ACTION="${1:-status}"
BOT="${BOT_URL:-https://caspier.mahdi-hoseinpor1020.workers.dev}"; BOT="${BOT%/}"
APP="${APP_URL:-https://caspier-app.mahdi-hoseinpor1020.workers.dev}"; APP="${APP%/}"
STRICT="${MAINT_STRICT:-0}"

state() {
  local name="$1" url="$2"
  printf '%s: ' "$name"; curl -sS -m 15 -H 'cache-control: no-cache' "$url" 2>/dev/null | head -c 300 || printf 'unreachable'; echo
}

if [ "$ACTION" = "status" ]; then
  state "bot      /api/maintenance" "$BOT/api/maintenance"
  state "platform /api/maintenance" "$APP/api/maintenance"
  exit 0
fi

case "$ACTION" in
  on)  MIN="${2:-30}"; BY="${3:-github}"; case "$MIN" in ''|*[!0-9]*) MIN=30 ;; esac
       HOLDJ=""; [ "${4:-}" = hold ] && HOLDJ=",\"hold\":true"
       BODY="{\"on\":true,\"minutes\":$MIN,\"by\":\"$BY\"$HOLDJ}" ;;
  off) BY="${2:-github}"; BODY="{\"on\":false,\"by\":\"$BY\"}" ;;
  *)   echo "usage: $0 on [minutes] [by] | off [by] | status"; exit 2 ;;
esac
case "$BY" in *[!a-z0-9._:-]*) echo "bad 'by' value"; exit 2 ;; esac

# Back-to-back deploys: when a NEWER run of the same workflow is queued or running, "off" is skipped, so users stay on the update
# page until the last deploy finishes (that run's "on" step extends the expiry). Needs GITHUB_TOKEN with actions: read.
newer_run() {
  [ -n "${GITHUB_TOKEN:-}" ] && [ -n "${GITHUB_RUN_ID:-}" ] && [ -n "${GITHUB_REPOSITORY:-}" ] || return 1
  local api="${GITHUB_API_URL:-https://api.github.com}/repos/$GITHUB_REPOSITORY" me wid num st n
  me=$(curl -sS -m 15 -H "authorization: Bearer $GITHUB_TOKEN" "$api/actions/runs/$GITHUB_RUN_ID" 2>/dev/null) || return 1
  wid=$(printf '%s' "$me" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("workflow_id",""))' 2>/dev/null)
  num=$(printf '%s' "$me" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("run_number",0))' 2>/dev/null)
  [ -n "$wid" ] || return 1
  for st in queued in_progress waiting pending requested; do
    n=$(curl -sS -m 15 -H "authorization: Bearer $GITHUB_TOKEN" "$api/actions/workflows/$wid/runs?branch=${MAINT_BRANCH:-main}&status=$st&per_page=20" 2>/dev/null \
      | python3 -c "import json,sys;d=json.load(sys.stdin);print(sum(1 for r in d.get('workflow_runs',[]) if r.get('run_number',0)>$num))" 2>/dev/null || echo 0)
    [ "${n:-0}" -gt 0 ] && return 0
  done
  return 1
}
# A held session (the integrator / the owner pinned it on across several deploys) is never ended by a deploy. The workers
# refuse it too; this check also covers the commit marker "[maintenance-hold]" for workers that do not know "hold" yet.
if [ "$ACTION" = "off" ] && [ "$BY" = "deploy" ]; then
  case "${MAINT_COMMIT_MSG:-}" in *"[maintenance-hold]"*)
    echo "maintenance stays ON: this commit asks to keep it held ([maintenance-hold])."
    { echo "### Maintenance mode: kept on (held)"; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; exit 0 ;;
  esac
  if curl -sS -m 15 -H 'cache-control: no-cache' "$BOT/api/maintenance" 2>/dev/null | grep -q '"hold":true'; then
    echo "maintenance stays ON: it is held (pinned by the integrator / owner); only a manual 'off' ends it."
    { echo "### Maintenance mode: kept on (held)"; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; exit 0
  fi
fi
if [ "$ACTION" = "off" ] && [ "${MAINT_SKIP_IF_NEWER:-0}" = 1 ] && newer_run; then
  echo "maintenance stays ON: a newer deploy is queued/running and will switch it off when it finishes."
  { echo "### Maintenance mode: kept on (a newer deploy follows)"; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
fi

APP_SECRET="${APP_SECRET:-}"; ENGINEER_TOKEN="${ENGINEER_TOKEN:-}"
if [ -z "$APP_SECRET" ] && [ ${#ENGINEER_TOKEN} -lt 24 ]; then
  echo "::warning::maintenance $ACTION skipped: neither APP_SECRET nor ENGINEER_TOKEN is available."
  [ "$STRICT" = 1 ] && exit 1; exit 0
fi

hmac() { printf '%s' "$2" | openssl dgst -sha256 -hmac "$1" -r | cut -d' ' -f1; }
OPS_KEY=""
if [ -n "$APP_SECRET" ]; then OPS_KEY="$(hmac "$(hmac "$APP_SECRET" caspier-gemini-egress-v1)" caspier-maintenance-v1)"; fi

post() {
  local url="$1" ts sig code
  local -a H=(-H 'content-type: application/json')
  if [ -n "$OPS_KEY" ]; then
    ts="$(date +%s)"; sig="$(hmac "$OPS_KEY" "maint|$ts|$BODY")"
    H+=(-H "x-caspier-ops: $ts.$sig")
  fi
  if [ ${#ENGINEER_TOKEN} -ge 24 ]; then H+=(-H "x-caspier-engineer: $ENGINEER_TOKEN"); fi
  # the platform refuses cross-site POSTs; a server-to-server call names the platform's own origin
  case "$url" in "$APP"/*) H+=(-H "origin: $APP") ;; esac
  code=$(curl -sS -m 25 -o /tmp/maint-resp.json -w '%{http_code}' -X POST "${H[@]}" --data-binary "$BODY" "$url" 2>/dev/null || echo 000)
  echo "POST $url → HTTP $code $(head -c 200 /tmp/maint-resp.json 2>/dev/null)"
  [ "$code" = 200 ]
}

ok=0
for attempt in 1 2 3; do
  if post "$BOT/ops/maintenance" || post "$APP/api/ops/maintenance"; then ok=1; break; fi
  sleep 3
done
if [ "$ok" = 1 ]; then
  echo "maintenance $ACTION: done"
  { echo "### Maintenance mode: $ACTION"; echo "\`$(head -c 200 /tmp/maint-resp.json)\`"; } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
fi
echo "::warning::maintenance $ACTION: no endpoint accepted it (not deployed yet, or unreachable). Continuing."
[ "$STRICT" = 1 ] && exit 1
exit 0
