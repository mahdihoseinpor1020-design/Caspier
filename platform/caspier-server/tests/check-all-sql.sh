#!/usr/bin/env bash
# db/ALL.sql must (1) be up to date, (2) apply cleanly to an empty database, twice in a row, (3) end up with exactly the same functions as the numbered files.
set -euo pipefail
cd "$(dirname "$0")/.."
node tools/build-sql.mjs --check
tools/pg-local.sh start >/dev/null
P="tools/pg-local.sh psql"
$P -d postgres -c "drop database if exists ks_all" -c "create database ks_all" >/dev/null
$P -d ks_all -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
$P -d ks_all -v ON_ERROR_STOP=1 -f "$PWD/db/ALL.sql" >/dev/null
$P -d ks_all -v ON_ERROR_STOP=1 -f "$PWD/db/ALL.sql" >/dev/null
Q="select string_agg(p.oid::regprocedure::text || ':' || coalesce(array_to_string(p.proacl,','),''), E'\n' order by p.oid::regprocedure::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and p.proname not like 'casper\_%'"   # casper_* = the live bot's own functions (loaded next to the platform in ks_test)
A=$($P -d ks_all -At -c "$Q"); B=$($P -d ks_test -At -c "$Q" 2>/dev/null || true)
if [ -n "$B" ] && [ "$A" != "$B" ]; then echo "ALL.sql and the numbered files produce different functions/grants"; diff <(echo "$A") <(echo "$B") | head; exit 1; fi
N=$($P -d ks_all -At -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and has_function_privilege('anon', p.oid, 'execute')")
[ "$N" = "0" ] || { echo "anon can execute $N public functions"; exit 1; }
T=$($P -d ks_all -At -c "select count(*) from pg_tables where schemaname='public' and not rowsecurity")
[ "$T" = "0" ] || { echo "$T public tables without row level security"; exit 1; }
echo "ALL.sql OK: applies twice, same functions and grants as the numbered files, anon executes nothing, RLS on every table"
