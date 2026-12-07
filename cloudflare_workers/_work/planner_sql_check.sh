#!/usr/bin/env bash
# RUN_THIS_PLANNER_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# live bot schema + platform + learning, then the planner file TWICE, then behaviour + isolation + grant checks.
# Usage: bash cloudflare_workers/_work/planner_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_planner
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_PLANNER_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_PLANNER_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "planner SQL check FAILED: $*"; exit 1; }

U=$(Q "insert into public.users (phone_hash, phone_mask) values ('h-plan-1', '09••') returning id" | head -n1)
U2=$(Q "insert into public.users (phone_hash, phone_mask) values ('h-plan-2', '09••') returning id" | head -n1)
[ -n "$U" ] && [ -n "$U2" ] || fail "could not create platform users"

R=$(Q "select public.student_plan_get('{\"user_id\":\"$U\"}')->>'found'"); [ "$R" = "false" ] || fail "empty plan"
R=$(Q "select public.student_plan_get('{\"user_id\":\"nope\"}')->>'found'"); [ "$R" = "false" ] || fail "bad uuid must not throw"
R=$(Q "select public.student_plan_put('{\"user_id\":\"$U\",\"data\":{\"mins\":240},\"expected_version\":0}')->>'version'"); [ "$R" = "1" ] || fail "first put $R"
R=$(Q "select public.student_plan_put('{\"user_id\":\"$U\",\"data\":{\"mins\":300},\"expected_version\":0}')->>'reason'"); [ "$R" = "conflict" ] || fail "second insert must conflict"
R=$(Q "select public.student_plan_put('{\"user_id\":\"$U\",\"data\":{\"mins\":300},\"expected_version\":1}')->>'version'"); [ "$R" = "2" ] || fail "update $R"
R=$(Q "select public.student_plan_put('{\"user_id\":\"$U\",\"data\":{\"mins\":360},\"expected_version\":1}')->>'reason'"); [ "$R" = "conflict" ] || fail "stale version must conflict"
R=$(Q "select public.student_plan_get('{\"user_id\":\"$U\"}')->'data'->>'mins'"); [ "$R" = "300" ] || fail "get $R"
R=$(Q "select public.student_plan_get('{\"user_id\":\"$U2\"}')->>'found'"); [ "$R" = "false" ] || fail "per-user isolation"
R=$(Q "select public.student_plan_put('{\"user_id\":\"$U\",\"data\":[1]}')->>'reason'"); [ "$R" = "bad_request" ] || fail "array data"
R=$(Q "select public.student_plan_put('{\"user_id\":\"00000000-0000-4000-8000-000000000000\",\"data\":{}}')->>'reason'"); [ "$R" = "not_found" ] || fail "unknown user"
R=$(Q "select public.student_plan_put(jsonb_build_object('user_id','$U','expected_version',2,'data',jsonb_build_object('x',repeat('a',20000))))->>'reason'"); [ "$R" = "too_large" ] || fail "size cap $R"
Q "delete from public.users where id='$U'" >/dev/null
R=$(Q "select count(*) from public.student_study_plans where user_id='$U'"); [ "$R" = "0" ] || fail "cascade on account delete"

N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'student\_plan\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))")
[ "$N" = "0" ] || fail "anon/authenticated can execute $N planner functions"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'student\_plan\_%' and not has_function_privilege('service_role', p.oid, 'execute')")
[ "$N" = "0" ] || fail "service_role cannot execute $N planner functions"
T=$(Q "select count(*) from pg_tables where schemaname='public' and tablename='student_study_plans' and not rowsecurity")
[ "$T" = "0" ] || fail "planner table without RLS"
T=$(Q "select count(*) from information_schema.table_privileges where table_schema='public' and table_name='student_study_plans' and grantee in ('anon','authenticated')")
[ "$T" = "0" ] || fail "anon/authenticated hold table privileges"
P -d postgres -c "drop database if exists $DB" >/dev/null
echo "RUN_THIS_PLANNER_IN_SUPABASE.sql OK: applies twice, versioned get/put, per-user isolation, size cap, cascade, service_role only, RLS on"
