#!/usr/bin/env bash
# Restore a Caspier backup made by ops/backup/backup.sh.
#
#   pg_dump backup:  BACKUP_PASSPHRASE=… ops/backup/restore.sh caspier-<stamp>.dump.enc "<postgres connection string>"
#   REST backup:     BACKUP_PASSPHRASE=… SUPABASE_URL=… SUPABASE_SECRET_KEY=… ops/backup/restore.sh caspier-<stamp>.rest.tar.gz.enc rest
#
# The TARGET must already have the schema: run the RUN_THIS_*.sql files there first (in the order of the README).
# Then this script: checks the .sha256 next to the file (when present), decrypts to a private temp dir, EMPTIES the
# tables contained in the backup (TRUNCATE … CASCADE — pg mode; REST mode upserts instead) and loads the rows in
# dependency order in ONE transaction (pg mode), so a failed restore leaves the target unchanged.
# Add DRY_RUN=1 to only decrypt and list what is inside.
set -euo pipefail
FILE="${1:?usage: restore.sh <backup.enc> <postgres-url|rest>}"
TARGET="${2:?usage: restore.sh <backup.enc> <postgres-url|rest>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "${#BACKUP_PASSPHRASE}" -ge 16 ] || { echo "restore: BACKUP_PASSPHRASE missing" >&2; exit 3; }
if [ -f "$FILE.sha256" ]; then (cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256" >/dev/null) || { echo "restore: checksum mismatch" >&2; exit 5; }; fi
umask 077
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
BASE="$(basename "$FILE" .enc)"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$FILE" -out "$TMP/$BASE"

case "$BASE" in
  *.dump)
    PGR="${PG_RESTORE:-pg_restore}"; PSQL="${PSQL:-psql}"
    TABLES=$("$PGR" -l "$TMP/$BASE" | awk '$4=="TABLE" && $5=="DATA" && $6=="public" {print "public." $7}' | sort -u)
    echo "restore: $(echo "$TABLES" | grep -c . || true) tables in the backup"
    if [ "${DRY_RUN:-}" = 1 ]; then echo "$TABLES"; exit 0; fi
    [ -n "$TABLES" ] || { echo "restore: no table data in the backup" >&2; exit 6; }
    # load order: parents before children, from the TARGET's foreign keys (pg_restore -L keeps the order of the list)
    "$PGR" -l "$TMP/$BASE" > "$TMP/all.list"
    "$PSQL" "$TARGET" -X -At -c "select c.conrelid::regclass::text || ' ' || c.confrelid::regclass::text from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace and c.conrelid <> c.confrelid" > "$TMP/fk.txt"
    python3 - "$TMP/all.list" "$TMP/fk.txt" > "$TMP/ordered.list" <<'PY'
import re, sys
lines = open(sys.argv[1], encoding="utf-8").read().splitlines()
deps = {}
for l in open(sys.argv[2], encoding="utf-8").read().split("\n"):
    if l.strip():
        a, b = (x.split(".")[-1].strip('"') for x in l.split())
        deps.setdefault(a, set()).add(b)
data = {}
other = []
for l in lines:
    m = re.match(r"^\d+; \d+ \d+ TABLE DATA public (\S+) ", l)
    if m: data[m.group(1)] = l
    else: other.append(l)
done, out = set(), []
def visit(t, stack=()):
    if t in done or t in stack: return
    for p in sorted(deps.get(t, ())):
        if p in data: visit(p, stack + (t,))
    done.add(t); out.append(data[t])
for t in sorted(data): visit(t)
print("\n".join(other + out))
PY
    # one transaction: empty the tables of the backup, then load them in that order
    "$PGR" --data-only --no-owner --no-privileges -L "$TMP/ordered.list" -f "$TMP/data.sql" "$TMP/$BASE"
    {
      echo "\\set ON_ERROR_STOP on"
      echo "begin;"
      echo "truncate $(echo "$TABLES" | paste -sd, -) cascade;"
      grep -v -E '^(SET transaction_timeout|\\restrict|\\unrestrict)' "$TMP/data.sql"
      echo "commit;"
    } > "$TMP/restore.sql"
    "$PSQL" "$TARGET" -X -q -v ON_ERROR_STOP=1 -f "$TMP/restore.sql"
    echo "restore ok (pg): $(echo "$TABLES" | paste -sd' ' -)"
    ;;
  *.rest.tar.gz)
    tar -C "$TMP" -xzf "$TMP/$BASE"
    DIR="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -n1)"
    if [ "${DRY_RUN:-}" = 1 ]; then python3 -c "import json,sys;m=json.load(open(sys.argv[1]));[print(t['name'],t['rows']) for t in m['tables']]" "$DIR/manifest.json"; exit 0; fi
    [ "$TARGET" = rest ] || { echo "restore: a REST backup is restored with target 'rest' (SUPABASE_URL + SUPABASE_SECRET_KEY)" >&2; exit 2; }
    python3 "$HERE/rest_backup.py" import --dir "$DIR"
    ;;
  *) echo "restore: unknown backup type $BASE" >&2; exit 2;;
esac
