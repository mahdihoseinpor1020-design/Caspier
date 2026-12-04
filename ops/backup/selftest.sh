#!/usr/bin/env bash
# Backup → restore round trip, BOTH modes, on throw-away data only (local PostgreSQL + an in-memory REST stand-in).
#   pg mode:   live bot + platform + learning schema with sample rows → backup.sh (pg_dump, encrypted) → a fresh database with the
#              same schema (and its own seed rows) → restore.sh → every backed-up table must be identical (md5 of its rows),
#              sequences must continue after the restored ids, a wrong passphrase must fail, a tampered file must fail.
#   REST mode: export from a fake PostgREST (pagination, ordering, foreign-key order) → encrypted → import into an empty one → identical.
# Usage: bash ops/backup/selftest.sh     (CI runs it in deploy-workers.yml)
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/ops/backup"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
PGBIN=${KS_PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | tail -1)}
DIR=${KS_PG_DIR:-/tmp/ks-pg}; PORT=${KS_PG_PORT:-54329}
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
fail() { echo "backup selftest FAILED: $*"; exit 1; }
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"; kill ${FAKE1:-0} ${FAKE2:-0} 2>/dev/null || true' EXIT
export BACKUP_PASSPHRASE="selftest-passphrase-not-a-secret"
URL() { echo "postgresql://postgres@/$1?host=$DIR&port=$PORT"; }

schema() {
  P -d postgres -c "drop database if exists $1" -c "create database $1" >/dev/null
  P -d "$1" -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
  P -d "$1" -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
  P -d "$1" -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
  P -d "$1" -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
}
schema ks_bsrc
schema ks_btgt
# sample data in the source (members, kv, outbox, a platform user with learning state + attempts)
P -d ks_bsrc -v ON_ERROR_STOP=1 -q <<'SQL'
insert into public.casper_members (telegram_user_id, status, first_name) select (900000 + g)::text, 'verified', 'عضو ' || g from generate_series(1, 1500) g;
insert into public.casper_kv (key, value) values ('platform_url', 'https://x.test'), ('infra_watchdog', '{"problems":{}}');
insert into public.casper_outbox (target_chat_id, payload) select '42', jsonb_build_object('text', 'پیام ' || g) from generate_series(1, 30) g;
insert into public.users (phone_hash, phone_mask) values ('h-backup-1', '0912***0001');
insert into public.tg_links (tg_id, user_id) select 900001, id from public.users where phone_hash = 'h-backup-1';
insert into public.learn_state (user_id, version, data) select id, 3, '{"attempts":5,"correct":4}' from public.users where phone_hash = 'h-backup-1';
insert into public.learn_attempts (user_id, topic, topic_id, concept, mode, correct) select id, 'تنظیم عصبی', 'b11-1', 'سیناپس', 'practice', true from public.users where phone_hash = 'h-backup-1';
SQL
P -d ks_btgt -v ON_ERROR_STOP=1 -q -c "insert into public.casper_kv (key, value) values ('stale', 'should disappear')"

# ---------------------------------------------------------------- pg mode
OUT="$WORK/out"
SUPABASE_DB_URL="$(URL ks_bsrc)" PG_DUMP="$PGBIN/pg_dump" bash "$HERE/backup.sh" "$OUT" > "$WORK/log"
F="$(ls "$OUT"/*.dump.enc)"; [ -f "$F.sha256" ] || fail "no checksum file"
head -c 16 "$F" | grep -q "Salted__" || fail "the file is not encrypted"
! grep -a -q "عضو 15" "$F" || fail "plain text found inside the encrypted file"
DRY_RUN=1 PG_RESTORE="$PGBIN/pg_restore" bash "$HERE/restore.sh" "$F" "$(URL ks_btgt)" | grep -q "public.casper_members" || fail "dry run does not list casper_members"
PG_RESTORE="$PGBIN/pg_restore" PSQL="$PGBIN/psql" bash "$HERE/restore.sh" "$F" "$(URL ks_btgt)" >/dev/null
TABLES=$(DRY_RUN=1 PG_RESTORE="$PGBIN/pg_restore" bash "$HERE/restore.sh" "$F" x | grep '^public\.')
for t in casper_members casper_kv casper_outbox users tg_links learn_state learn_attempts learn_questions; do echo "$TABLES" | grep -qx "public.$t" || fail "table $t is not in the backup"; done
for t in sessions otp_challenges rate_counters ai_cache; do ! echo "$TABLES" | grep -qx "public.$t" || fail "ephemeral table $t must not be backed up"; done
for t in $TABLES; do
  Q="select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from $t x"
  A=$(P -d ks_bsrc -At -c "$Q"); B=$(P -d ks_btgt -At -c "$Q")
  [ "$A" = "$B" ] || fail "$t differs after restore"
done
S=$(P -d ks_btgt -At -c "select count(*) from public.casper_kv where key='stale'"); [ "$S" = "0" ] || fail "restore must replace the tables, not merge"
P -d ks_btgt -v ON_ERROR_STOP=1 -q -c "insert into public.casper_outbox (target_chat_id, payload) values ('1', '{}')" || fail "sequence did not continue after the restored ids"
# a wrong passphrase and a tampered file are refused, and the target stays as it was
N0=$(P -d ks_btgt -At -c "select count(*) from public.casper_members")
if BACKUP_PASSPHRASE="wrong-passphrase-xxxxxxxx" PG_RESTORE="$PGBIN/pg_restore" PSQL="$PGBIN/psql" bash "$HERE/restore.sh" "$F" "$(URL ks_btgt)" >/dev/null 2>&1; then fail "a wrong passphrase was accepted"; fi
cp "$F" "$WORK/t.dump.enc"; cp "$F.sha256" "$WORK/t.dump.enc.sha256"; sed -i "s#$(basename "$F")#t.dump.enc#" "$WORK/t.dump.enc.sha256"; printf 'x' >> "$WORK/t.dump.enc"
if PG_RESTORE="$PGBIN/pg_restore" PSQL="$PGBIN/psql" bash "$HERE/restore.sh" "$WORK/t.dump.enc" "$(URL ks_btgt)" >/dev/null 2>&1; then fail "a tampered file was accepted"; fi
[ "$(P -d ks_btgt -At -c "select count(*) from public.casper_members")" = "$N0" ] || fail "a refused restore changed the target"
# no passphrase → nothing written
if BACKUP_PASSPHRASE="" SUPABASE_DB_URL="$(URL ks_bsrc)" bash "$HERE/backup.sh" "$WORK/none" >/dev/null 2>&1; then fail "backup without a passphrase succeeded"; fi
[ ! -d "$WORK/none" ] || [ -z "$(ls -A "$WORK/none")" ] || fail "an unencrypted backup was written"
echo "pg mode OK ($(echo "$TABLES" | wc -l) tables, $(wc -c < "$F") bytes encrypted)"

# ---------------------------------------------------------------- REST mode
python3 - "$WORK/seed.json" <<'PY'
import json, sys
users = [{"id": f"u{i}", "phone_mask": f"09***{i:04d}"} for i in range(3)]
members = [{"telegram_user_id": str(900000 + i), "first_name": f"عضو {i}", "status": "verified"} for i in range(2350)]
state = [{"user_id": "u1", "users_id": "u1", "version": 2, "data": {"attempts": 3}}]
json.dump({"tables": {
  "casper_members": {"pk": ["telegram_user_id"], "rows": members},
  "users": {"pk": ["id"], "rows": users},
  "learn_state": {"pk": ["user_id"], "fks": ["users"], "rows": state},
  "sessions": {"pk": ["id"], "rows": [{"id": "s1"}]},
}}, open(sys.argv[1], "w"), ensure_ascii=False)
json.dump({"tables": {"casper_members": {"pk": ["telegram_user_id"], "rows": []}, "users": {"pk": ["id"], "rows": []},
  "learn_state": {"pk": ["user_id"], "fks": ["users"], "rows": []}, "sessions": {"pk": ["id"], "rows": []}}},
  open(sys.argv[1].replace("seed", "empty"), "w"))
PY
P1=$((20000 + RANDOM % 20000)); P2=$((P1 + 1))
python3 "$HERE/fake_postgrest.py" $P1 "$WORK/seed.json" & FAKE1=$!
python3 "$HERE/fake_postgrest.py" $P2 "$WORK/empty.json" & FAKE2=$!
for i in $(seq 1 50); do curl --noproxy "*" -s "http://127.0.0.1:$P2/__dump" >/dev/null 2>&1 && curl --noproxy "*" -s "http://127.0.0.1:$P1/__dump" >/dev/null 2>&1 && break; sleep 0.1; done
export SUPABASE_SECRET_KEY=sb_secret_selftest NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,$NO_PROXY}" no_proxy="127.0.0.1,localhost${no_proxy:+,$no_proxy}"
SUPABASE_URL="http://127.0.0.1:$P1" BACKUP_TABLES="casper_* learn_* users" bash "$HERE/backup.sh" "$WORK/rest" > "$WORK/rlog"
RF="$(ls "$WORK"/rest/*.rest.tar.gz.enc)"
SUPABASE_URL="http://127.0.0.1:$P2" bash "$HERE/restore.sh" "$RF" rest > "$WORK/rlog2"
LU=$(grep -n "imported users" "$WORK/rlog2" | cut -d: -f1); LS=$(grep -n "imported learn_state" "$WORK/rlog2" | cut -d: -f1)
[ -n "$LU" ] && [ -n "$LS" ] && [ "$LU" -lt "$LS" ] || fail "REST import must load parents (users) before children (learn_state)"
python3 - "$P1" "$P2" <<'PY' || fail "REST round trip differs"
import json, sys, urllib.request
a = json.load(urllib.request.urlopen(f"http://127.0.0.1:{sys.argv[1]}/__dump"))
b = json.load(urllib.request.urlopen(f"http://127.0.0.1:{sys.argv[2]}/__dump"))
for t in ("casper_members", "users", "learn_state"):
    ka = sorted(json.dumps(r, sort_keys=True) for r in a[t]["rows"]); kb = sorted(json.dumps(r, sort_keys=True) for r in b[t]["rows"])
    assert ka == kb, t
assert not b["sessions"]["rows"], "sessions must not be copied"
assert len(b["casper_members"]["rows"]) == 2350
PY
echo "REST mode OK (2350 members over 3 pages, foreign-key order, sessions skipped)"
echo "backup selftest OK"
