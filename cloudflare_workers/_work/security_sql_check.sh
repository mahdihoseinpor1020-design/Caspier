#!/usr/bin/env bash
# RUN_THIS_SECURITY_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# live bot schema + platform + learning + coach, then the security file TWICE (idempotent), then checks:
#   every Caspier table has RLS + the restrictive deny policy, anon / authenticated can neither read nor write,
#   anon cannot run an rpc function, service_role still reads/writes and runs rpc functions (the Workers keep working).
# Usage: bash cloudflare_workers/_work/security_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_security
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
# Supabase-like defaults: the client roles get table + function rights by default (the hole this file closes)
P -d $DB -v ON_ERROR_STOP=1 -c "grant usage on schema public to anon, authenticated, service_role" \
  -c "alter default privileges in schema public grant all on tables to anon, authenticated, service_role" \
  -c "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role" \
  -c "alter default privileges in schema public grant execute on functions to anon, authenticated, service_role" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_COACH_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "security SQL check FAILED: $*"; exit 1; }

# an old, too-open policy a project might still have: the restrictive policy must win over it
Q "create policy legacy_open on public.casper_kv for select to anon using (true)" >/dev/null 2>&1 || true
Q "grant select on public.casper_kv to anon" >/dev/null

P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_SECURITY_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_SECURITY_IN_SUPABASE.sql" >/dev/null   # rerun: idempotent

LIKE="(c.relname like 'casper\\_%' or c.relname like 'caspier\\_%' or c.relname like 'learn\\_%' or c.relname like 'coach\\_%' or c.relname in ('users','sessions','otp_challenges','sync_blobs','panels','ai_cache','app_settings','audit_events','rate_counters','bc_jobs','bc_targets','tg_challenges','tg_chats','tg_links','tg_updates'))"
N=$(Q "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and $LIKE")
[ "$N" -ge 20 ] || fail "expected the Caspier tables, found $N"
OFF=$(Q "select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and $LIKE and not c.relrowsecurity")
[ -z "$OFF" ] || fail "RLS is off on: $OFF"
NOPOL=$(Q "select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p') and $LIKE and not exists (select 1 from pg_policy p where p.polrelid=c.oid and p.polname='caspier_deny_client_roles' and not p.polpermissive)")
[ -z "$NOPOL" ] || fail "restrictive deny policy missing on: $NOPOL"
GRANTS=$(Q "select count(*) from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated') and (table_name like 'casper\\_%' or table_name like 'learn\\_%' or table_name like 'coach\\_%' or table_name in ('users','sessions','tg_links'))")
[ "$GRANTS" = "0" ] || fail "anon/authenticated still hold $GRANTS table grants"

# behaviour: the client roles are locked out, service_role is not
Q "insert into public.casper_kv (key, value) values ('sec_check', 'x') on conflict (key) do update set value = excluded.value" >/dev/null
for role in anon authenticated; do
  if P -d $DB -At -c "set role $role; select count(*) from public.casper_kv" >/dev/null 2>&1; then fail "$role can read casper_kv"; fi
  if P -d $DB -At -c "set role $role; select count(*) from public.casper_members" >/dev/null 2>&1; then fail "$role can read casper_members"; fi
  if P -d $DB -At -c "set role $role; select count(*) from public.learn_state" >/dev/null 2>&1; then fail "$role can read learn_state"; fi
  if P -d $DB -At -c "set role $role; insert into public.casper_kv (key, value) values ('x','y')" >/dev/null 2>&1; then fail "$role can write casper_kv"; fi
  if P -d $DB -At -c "set role $role; select public.caspier_payment_get('{\"charge_id\":\"x\"}')" >/dev/null 2>&1; then fail "$role can run an rpc function"; fi
done
# even with a table grant handed back by mistake, the restrictive policy still hides every row from anon
Q "grant select on public.casper_kv to anon" >/dev/null
R=$(P -d $DB -At -c "set role anon; select count(*) from public.casper_kv" 2>/dev/null || echo "denied")
[ "$R" = "0" ] || [ "$R" = "denied" ] || fail "anon sees $R rows of casper_kv through an old policy"
Q "revoke select on public.casper_kv from anon" >/dev/null
# service_role (what the Workers use) keeps full access
R=$(P -d $DB -At -v ON_ERROR_STOP=1 -c "set role service_role; select value from public.casper_kv where key='sec_check'") || fail "service_role cannot read"
[ "$R" = "x" ] || fail "service_role read returned '$R'"
P -d $DB -At -v ON_ERROR_STOP=1 -c "set role service_role; select public.caspier_payment_get('{\"charge_id\":\"x\"}')" >/dev/null || fail "service_role cannot run rpc functions"
P -d $DB -At -v ON_ERROR_STOP=1 -c "set role service_role; insert into public.casper_audit_log (admin_email, action) values ('t','sec_check')" >/dev/null || fail "service_role cannot write the audit log"
echo "security SQL check: ok ($N tables locked, rerun idempotent, service_role unaffected)"
