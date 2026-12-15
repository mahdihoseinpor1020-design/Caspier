#!/usr/bin/env bash
# Runs every test against a throw-away local PostgreSQL 16 (never a real database).  Usage: tests/run.sh [node --test args]
set -euo pipefail
cd "$(dirname "$0")/.."
tools/pg-local.sh start >/dev/null
tools/pg-local.sh psql -d postgres -c "drop database if exists ks_test" -c "create database ks_test" >/dev/null
tools/pg-local.sh psql -d ks_test -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
LIVE="$PWD/../../cloudflare_workers/RUN_THIS_IN_SUPABASE.sql"   # the live bot schema first: the platform must install NEXT TO it
if [ -f "$LIVE" ]; then tools/pg-local.sh psql -d ks_test -v ON_ERROR_STOP=1 -f "$LIVE" >/dev/null; fi
for f in db/0*.sql; do tools/pg-local.sh psql -d ks_test -v ON_ERROR_STOP=1 -f "$PWD/$f" >/dev/null; done
CHATS="$PWD/../../cloudflare_workers/RUN_THIS_CHATS_IN_SUPABASE.sql"   # v17 server-side chats: applied twice (idempotent)
if [ -f "$CHATS" ]; then for _ in 1 2; do tools/pg-local.sh psql -d ks_test -v ON_ERROR_STOP=1 -f "$CHATS" >/dev/null; done; fi
IMPORT="$PWD/../../cloudflare_workers/RUN_THIS_IMPORT_AND_QUALITY_IN_SUPABASE.sql"   # batch import + quality voting: service-role-only, applied twice
if [ -f "$IMPORT" ]; then for _ in 1 2; do tools/pg-local.sh psql -d ks_test -v ON_ERROR_STOP=1 -f "$IMPORT" >/dev/null; done; fi
node tools/build-worker.mjs >/dev/null
if [ "${KS_SETUP_ONLY:-}" = 1 ]; then exit 0; fi   # prepare the database only (test files can then be run one by one)
if [ "$#" -eq 0 ]; then set -- tests/db.test.mjs tests/worker.test.mjs; fi
case " $* " in *" tests/bridge.test.mjs "*) case " $* " in *isolation.test.mjs*) ;; *) set -- "$@" tests/isolation.test.mjs;; esac;; esac   # the CI database run always proves per-account isolation
exec node --test --test-concurrency=1 "$@"
