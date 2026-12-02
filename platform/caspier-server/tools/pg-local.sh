#!/usr/bin/env bash
# Local throw-away PostgreSQL for tests (never touches any real database). Usage: tools/pg-local.sh start|stop|psql
set -euo pipefail
PGBIN=${KS_PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | tail -1)}; DIR=${KS_PG_DIR:-/tmp/ks-pg}; PORT=${KS_PG_PORT:-54329}
run() { if [ "$(id -u)" = 0 ]; then su postgres -s /bin/bash -c "$*"; else bash -c "$*"; fi; }   # root: as postgres; otherwise as the current user (KS_PG_BIN for a non-system install)
case "${1:-}" in
  start)
    if [ ! -d "$DIR/data" ]; then mkdir -p "$DIR"; [ "$(id -u)" = 0 ] && chown postgres "$DIR"; run "$PGBIN/initdb -D $DIR/data -U postgres -A trust -E UTF8 --locale=C.UTF-8 >/dev/null"; fi
    run "$PGBIN/pg_ctl -D $DIR/data -o '-p $PORT -k $DIR -c listen_addresses=' -l $DIR/log -w start >/dev/null" || true
    run "$PGBIN/psql -h $DIR -p $PORT -U postgres -d postgres -Atc \"select 1\"" >/dev/null && echo "pg up on $DIR:$PORT";;
  stop)  run "$PGBIN/pg_ctl -D $DIR/data -m fast stop >/dev/null" || true;;
  psql)  shift; run "$PGBIN/psql -X -q -h $DIR -p $PORT -U postgres $(printf "%q " "$@")";;
  *) echo "usage: $0 start|stop|psql"; exit 2;;
esac
