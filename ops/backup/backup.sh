#!/usr/bin/env bash
# Caspier database backup → ONE encrypted file (AES-256-CBC, PBKDF2 200k iterations, salted) + its sha256.
#
#   ops/backup/backup.sh <out_dir>
#
# Environment (names only; values are GitHub secrets in the daily workflow):
#   BACKUP_PASSPHRASE   required, ≥ 16 characters — without it nothing is written (an unencrypted backup is never kept)
#   SUPABASE_DB_URL     pg_dump mode (preferred): the Postgres connection string (Supabase → Connect → Session pooler, IPv4)
#   SUPABASE_URL + SUPABASE_SECRET_KEY   REST mode (fallback when SUPABASE_DB_URL is not set): JSON export through PostgREST
#   BACKUP_TABLES       optional table patterns (default below): the bot (casper_*), the learning core (learn_*), the coach
#                       (coach_*) and the platform rows they point at. Ephemeral tables (sessions, codes, rate counters,
#                       caches, logs) are left out on purpose.
# Output: <out_dir>/caspier-<UTC stamp>.<dump|rest.tar.gz>.enc  and  .sha256
set -euo pipefail
OUT="${1:-backup-out}"
HERE="$(cd "$(dirname "$0")" && pwd)"
TABLES="${BACKUP_TABLES:-casper_* learn_* coach_* users tg_links panels sync_blobs app_settings}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -p "$OUT"

if [ "${#BACKUP_PASSPHRASE}" -lt 16 ]; then
  echo "backup: BACKUP_PASSPHRASE is missing or shorter than 16 characters — nothing written." >&2
  exit 3
fi

if [ -n "${SUPABASE_DB_URL:-}" ]; then
  MODE=pg
  RAW="$OUT/caspier-$STAMP.dump"
  args=()
  for t in $TABLES; do args+=(-t "public.$t"); done
  "${PG_DUMP:-pg_dump}" "$SUPABASE_DB_URL" --format=custom --no-owner --no-privileges "${args[@]}" -f "$RAW"
elif [ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_SECRET_KEY:-}" ]; then
  MODE=rest
  DIR="$OUT/caspier-$STAMP"
  python3 "$HERE/rest_backup.py" export --out "$DIR" --tables "$TABLES"
  RAW="$OUT/caspier-$STAMP.rest.tar.gz"
  tar -C "$OUT" -czf "$RAW" "caspier-$STAMP"
  rm -rf "$DIR"
else
  echo "backup: neither SUPABASE_DB_URL nor SUPABASE_URL + SUPABASE_SECRET_KEY is set — nothing to back up." >&2
  exit 4
fi

openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -in "$RAW" -out "$RAW.enc"
rm -f "$RAW"
(cd "$OUT" && sha256sum "$(basename "$RAW").enc" > "$(basename "$RAW").enc.sha256")
SIZE=$(wc -c < "$RAW.enc")
echo "backup ok: mode=$MODE file=$(basename "$RAW").enc bytes=$SIZE"
echo "BACKUP_FILE=$RAW.enc" >> "${GITHUB_ENV:-/dev/null}"
