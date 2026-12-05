#!/usr/bin/env bash
# RUN_THIS_TUTOR_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# live bot schema + platform + learning, then the tutor file TWICE, then behaviour + grant checks.
# Usage: bash cloudflare_workers/_work/tutor_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_tutor
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_TUTOR_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_TUTOR_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "tutor SQL check FAILED: $*"; exit 1; }

U=$(Q "insert into public.users (phone_hash, phone_mask) values ('h-tutor-test', '09••') returning id" 2>/dev/null | head -n1 || true)
[ -n "$U" ] || U=$(Q "select id from public.users limit 1")
[ -n "$U" ] || fail "could not create a platform user"
U2=$(Q "insert into public.users (phone_hash, phone_mask) values ('h-tutor-test-2', '09••') returning id" | head -n1)

R=$(Q "select public.tutor_status('{}')->>'ready'"); [ "$R" = "true" ] || fail "status"
R=$(Q "select public.tutor_profile_get('{\"user_id\":\"$U\"}')->>'found'"); [ "$R" = "false" ] || fail "empty profile"
R=$(Q "select public.tutor_profile_get('{\"user_id\":\"nope\"}')->>'found'"); [ "$R" = "false" ] || fail "bad uuid must not throw"
R=$(Q "select public.tutor_profile_put('{\"user_id\":\"$U\",\"data\":{\"dailyMin\":90,\"offDays\":[6]}}')->>'ok'"); [ "$R" = "true" ] || fail "profile put"
R=$(Q "select public.tutor_profile_put('{\"user_id\":\"$U\",\"data\":{\"dailyMin\":75}}')->>'ok'"); [ "$R" = "true" ] || fail "profile overwrite"
R=$(Q "select public.tutor_profile_get('{\"user_id\":\"$U\"}')->'data'->>'dailyMin'"); [ "$R" = "75" ] || fail "profile get $R"
R=$(Q "select public.tutor_profile_put('{\"user_id\":\"$U\"}')->>'ok'"); [ "$R" = "false" ] || fail "profile put without data"
R=$(Q "select public.tutor_profile_put('{\"user_id\":\"00000000-0000-4000-8000-000000000000\",\"data\":{}}')->>'reason'"); [ "$R" = "not_found" ] || fail "unknown user"

ID=$(Q "select public.tutor_mistake_add('{\"user_id\":\"$U\",\"topic\":\"تنظیم عصبی\",\"concept\":\"سیناپس\",\"note\":\"علامت رو جا انداختم\",\"source\":\"chat\"}')->>'id'")
[ -n "$ID" ] || fail "mistake add"
R=$(Q "select public.tutor_mistake_add('{\"user_id\":\"$U\",\"note\":\"  \"}')->>'ok'"); [ "$R" = "false" ] || fail "empty note"
R=$(Q "select public.tutor_mistake_add('{\"user_id\":\"$U\",\"note\":\"x\",\"source\":\"evil\"}')->>'ok'"); [ "$R" = "true" ] || fail "bad source falls back"
R=$(Q "select jsonb_array_length(public.tutor_mistake_list('{\"user_id\":\"$U\"}'))"); [ "$R" = "2" ] || fail "list $R"
R=$(Q "select public.tutor_mistake_resolve('{\"user_id\":\"$U2\",\"id\":\"$ID\"}')->>'ok'"); [ "$R" = "false" ] || fail "another student must not resolve it"
R=$(Q "select public.tutor_mistake_resolve('{\"user_id\":\"$U\",\"id\":\"$ID\"}')->>'ok'"); [ "$R" = "true" ] || fail "resolve"
R=$(Q "select public.tutor_mistake_list('{\"user_id\":\"$U\"}')->1->>'resolved'"); [ "$R" = "true" ] || fail "resolved notes go last"
Q "select public.tutor_mistake_add(jsonb_build_object('user_id','$U','note','n'||g)) from generate_series(1,205) g" >/dev/null
R=$(Q "select count(*) from public.tutor_mistakes where user_id='$U'"); [ "$R" = "200" ] || fail "cap 200, got $R"

R=$(Q "select public.tutor_lesson_put('{\"lesson_key\":\"k110101-1-1\",\"kind\":\"summary\",\"body\":{\"points\":[\"a\"]},\"cite\":\"کتاب زیست\"}')->>'ok'"); [ "$R" = "true" ] || fail "lesson put"
Q "select public.tutor_lesson_put('{\"lesson_key\":\"k110101-1-1\",\"kind\":\"summary\",\"body\":{\"points\":[\"b\"]}}')" >/dev/null
R=$(Q "select public.tutor_lesson_get('{\"lesson_key\":\"k110101-1-1\",\"kind\":\"summary\"}')->'body'->'points'->>0"); [ "$R" = "a" ] || fail "first writer wins"
R=$(Q "select public.tutor_lesson_put('{\"lesson_key\":\"k\",\"kind\":\"poem\",\"body\":{}}')->>'ok'"); [ "$R" = "false" ] || fail "bad kind"
R=$(Q "select public.tutor_lesson_put('{\"lesson_key\":\"k\",\"kind\":\"cards\"}')->>'ok'"); [ "$R" = "false" ] || fail "missing body"

Q "select public.tutor_flag_add('{}')" >/dev/null; Q "select public.tutor_flag_add('{}')" >/dev/null
R=$(Q "select public.tutor_flag_counts('{\"days\":7}')->0->>'n'"); [ "$R" = "2" ] || fail "flag count $R"
R=$(Q "select count(*) from information_schema.columns where table_schema='public' and table_name='tutor_flags'"); [ "$R" = "2" ] || fail "tutor_flags must hold only day + count"

# deleting the account deletes its tutor rows
Q "delete from public.users where id='$U'" >/dev/null
R=$(Q "select (select count(*) from public.tutor_profiles where user_id='$U') + (select count(*) from public.tutor_mistakes where user_id='$U')"); [ "$R" = "0" ] || fail "cascade on account delete"

# security: nothing executable by anon/authenticated, RLS on, no policies
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'tutor\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))")
[ "$N" = "0" ] || fail "anon/authenticated can execute $N tutor functions"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'tutor\_%' and not has_function_privilege('service_role', p.oid, 'execute')")
[ "$N" = "0" ] || fail "service_role cannot execute $N tutor functions"
T=$(Q "select count(*) from pg_tables where schemaname='public' and tablename like 'tutor\_%' and not rowsecurity")
[ "$T" = "0" ] || fail "tutor tables without RLS"
T=$(Q "select count(*) from pg_policies where schemaname='public' and tablename like 'tutor\_%'")
[ "$T" = "0" ] || fail "tutor tables must have no policies (deny all)"
T=$(Q "select count(*) from information_schema.table_privileges where table_schema='public' and table_name like 'tutor\_%' and grantee in ('anon','authenticated')")
[ "$T" = "0" ] || fail "anon/authenticated hold table privileges"
P -d postgres -c "drop database if exists $DB" >/dev/null
echo "RUN_THIS_TUTOR_IN_SUPABASE.sql OK: applies twice on top of live+platform+learning, profiles/mistakes/lessons/flags behave, service_role only, RLS on, no policies"
