#!/usr/bin/env bash
# RUN_THIS_SECURITY2_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# every RUN_THIS_* schema, then the round-1 file, then round 2 TWICE (idempotent). Checks: the tables round 1 missed
# (tutor_*, exam_*, cur_*, student_*, infra_*, app_*) are locked for anon / authenticated, an old open policy cannot win,
# anon cannot run rpc functions, service_role still reads / writes / runs them (the Workers keep working).
# Usage: bash cloudflare_workers/_work/security2_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_security2
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
P -d $DB -v ON_ERROR_STOP=1 -c "grant usage on schema public to anon, authenticated, service_role" \
  -c "alter default privileges in schema public grant all on tables to anon, authenticated, service_role" \
  -c "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role" \
  -c "alter default privileges in schema public grant execute on functions to anon, authenticated, service_role" >/dev/null
F() { P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/$1" >/dev/null; }
F cloudflare_workers/RUN_THIS_IN_SUPABASE.sql
F platform/caspier-server/db/ALL.sql
F cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_COACH_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_SECURITY_IN_SUPABASE.sql      # round 1 first, as on the live project
# features that came after round 1 (their tables get Supabase's default grants again)
F cloudflare_workers/RUN_THIS_EXAMS_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_INFRA_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_TUTOR_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_PROFILE_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_CAPTCHA_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_ADMIN_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_PLANNER_IN_SUPABASE.sql
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "security2 SQL check FAILED: $*"; exit 1; }
# the live project's chat table (created outside these files) and an old too-open policy
Q "create table if not exists public.app_chats (id bigserial primary key, user_id text, body text)" >/dev/null
Q "grant all on public.app_chats to anon, authenticated" >/dev/null
Q "create policy legacy_open on public.app_chats for select to anon using (true)" >/dev/null

PRE=$(Q "select string_agg(c.relname, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and has_table_privilege('anon', c.oid, 'select')")
echo "readable by anon before round 2: ${PRE:-none}"

F cloudflare_workers/RUN_THIS_SECURITY2_IN_SUPABASE.sql
F cloudflare_workers/RUN_THIS_SECURITY2_IN_SUPABASE.sql   # rerun: idempotent

LEFT=$(Q "select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p','v','m') and has_table_privilege('anon', c.oid, 'select')")
[ -z "$LEFT" ] || fail "anon can still select: $LEFT"
LEFT=$(Q "select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')")
[ -z "$LEFT" ] || fail "authenticated still holds table rights on: $LEFT"
OFF=$(Q "select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity")
[ -z "$OFF" ] || fail "RLS is off on: $OFF"
FN=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and has_function_privilege('anon', p.oid, 'execute') and not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')")
[ "$FN" = "0" ] || fail "anon can still execute $FN functions"
for t in tutor_flags exam_mocks student_profile infra_usage app_chats; do
  Q "select 1 from pg_class where relname='$t'" | grep -q 1 || continue
  for role in anon authenticated; do
    if P -d $DB -At -c "set role $role; select count(*) from public.$t" >/dev/null 2>&1; then fail "$role can read $t"; fi
  done
done
# an accidental grant later still shows anon no rows (restrictive policy beats the old open one)
Q "insert into public.app_chats (user_id, body) values ('1','secret')" >/dev/null
Q "grant select on public.app_chats to anon" >/dev/null
R=$(P -d $DB -At -c "set role anon; select count(*) from public.app_chats" 2>/dev/null || echo denied)
[ "$R" = "0" ] || [ "$R" = "denied" ] || fail "anon sees $R rows of app_chats through an old policy"
Q "revoke select on public.app_chats from anon" >/dev/null
# service_role keeps full access
R=$(P -d $DB -At -v ON_ERROR_STOP=1 -c "set role service_role; select count(*) from public.app_chats") || fail "service_role cannot read"
[ "$R" = "1" ] || fail "service_role read returned '$R'"
P -d $DB -At -v ON_ERROR_STOP=1 -c "set role service_role; select public.caspier_payment_get('{\"charge_id\":\"x\"}')" >/dev/null || fail "service_role cannot run rpc functions"
N=$(Q "select count(*) from pg_policy where polname='caspier_deny_client_roles'")
echo "security2 SQL check: ok ($N tables locked, rerun idempotent, service_role unaffected)"
