#!/usr/bin/env bash
# RUN_THIS_INFRA_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# live bot schema + platform + learning, then the infra file TWICE, then behaviour + permission checks.
# Usage: bash cloudflare_workers/_work/infra_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_infra
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_INFRA_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_INFRA_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "infra SQL check FAILED: $*"; exit 1; }
D=$(Q "select current_date")

Q "select public.infra_usage_add('{\"day\":\"$D\",\"add\":{\"bot.req\":500,\"bot.ai\":3}}')" >/dev/null
Q "select public.infra_usage_add('{\"day\":\"$D\",\"add\":{\"bot.req\":12,\"app.req\":7,\"BAD KEY\":5,\"bot.db\":\"-4\"}}')" >/dev/null
R=$(Q "select public.infra_usage_get('{\"day\":\"$D\"}')->'metrics'->>'bot.req'")
[ "$R" = "512" ] || fail "increments: bot.req=$R"
R=$(Q "select count(*) from public.infra_usage where day='$D'")
[ "$R" = "3" ] || fail "bad metric names / values must be ignored (rows=$R)"
R=$(Q "select (public.infra_usage_get('{\"day\":\"$D\"}')->>'db_bytes')::bigint > 0")
[ "$R" = "t" ] || fail "db_bytes"
R=$(Q "select public.infra_usage_add('{\"day\":\"1999-01-01\",\"add\":{\"bot.req\":1}}')->>'ok'")
[ "$R" = "false" ] || fail "a day far away must be refused"

FP=0123456789abcdef0123456789abcdef
Q "select public.infra_client_error_add('{\"fp\":\"$FP\",\"kind\":\"error\",\"message\":\"x is not a function\",\"source\":\"app\",\"line\":12}')" >/dev/null
Q "select public.infra_client_error_add('{\"fp\":\"$FP\",\"kind\":\"error\",\"message\":\"x is not a function\",\"source\":\"app\",\"line\":12}')" >/dev/null
R=$(Q "select public.infra_client_error_add('{\"fp\":\"not-hex\"}')->>'ok'")
[ "$R" = "false" ] || fail "bad fingerprint accepted"
R=$(Q "select total from public.infra_client_errors where fp='$FP'")
[ "$R" = "2" ] || fail "client error dedup total=$R"
R=$(Q "select public.infra_admin_stats('{}')->>'client_error_kinds'")
[ "$R" = "1" ] || fail "admin stats kinds=$R"
R=$(Q "select (public.infra_admin_stats('{}')->>'requests_today')::int >= 0")
[ "$R" = "t" ] || fail "admin stats requests"
Q "select public.infra_purge('{}')" >/dev/null

N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'infra\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))")
[ "$N" = "0" ] || fail "anon/authenticated can execute $N infra functions"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'infra\_%' and has_function_privilege('service_role', p.oid, 'execute')")
[ "$N" = "5" ] || fail "service_role must execute the 5 infra functions (got $N)"
T=$(Q "select count(*) from pg_tables where schemaname='public' and tablename like 'infra\_%' and not rowsecurity")
[ "$T" = "0" ] || fail "$T infra tables without row level security"
T=$(Q "select count(*) from information_schema.role_table_grants where table_schema='public' and table_name like 'infra\_%' and grantee in ('anon','authenticated')")
[ "$T" = "0" ] || fail "anon/authenticated have table grants on infra tables"
echo "RUN_THIS_INFRA_IN_SUPABASE.sql OK: applies twice next to the live + platform + learning schema, counters/dedup/stats work, service_role only, RLS on"
