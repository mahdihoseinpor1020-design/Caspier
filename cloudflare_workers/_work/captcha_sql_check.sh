#!/usr/bin/env bash
# RUN_THIS_CAPTCHA_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# live bot schema, then the captcha file TWICE, then behaviour + permission checks.
# Usage: bash cloudflare_workers/_work/captcha_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_captcha
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
# the file refuses to run without the live bot table
if P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_CAPTCHA_IN_SUPABASE.sql" >/dev/null 2>&1; then echo "captcha SQL check FAILED: ran without casper_kv"; exit 1; fi
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_CAPTCHA_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_CAPTCHA_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "captcha SQL check FAILED: $*"; exit 1; }
Q "insert into public.casper_captcha_events(chat_id, telegram_user_id, outcome, detail) values (-1001234567890, 777001, 'passed', null), (-1001234567890, 777002, 'failed', 'wrong')" >/dev/null
Q "insert into public.casper_captcha_events(outcome, created_at) values ('expired', now() - interval '120 days')" >/dev/null
if Q "insert into public.casper_captcha_events(outcome) values ('DROP TABLE')" >/dev/null 2>&1; then fail "bad outcome accepted"; fi
R=$(Q "select public.casper_captcha_purge()"); [ "$R" = "1" ] || fail "purge removed $R rows"
R=$(Q "select count(*) from public.casper_captcha_events"); [ "$R" = "2" ] || fail "rows=$R"
R=$(Q "select relrowsecurity from pg_class where oid='public.casper_captcha_events'::regclass"); [ "$R" = "t" ] || fail "RLS off"
R=$(Q "select count(*) from pg_policies where tablename='casper_captcha_events'"); [ "$R" = "0" ] || fail "policies present"
for role in anon authenticated; do
  R=$(Q "select has_table_privilege('$role','public.casper_captcha_events','select') or has_table_privilege('$role','public.casper_captcha_events','insert')"); [ "$R" = "f" ] || fail "$role can touch the table"
  R=$(Q "select has_function_privilege('$role','public.casper_captcha_purge()','execute')"); [ "$R" = "f" ] || fail "$role can purge"
done
R=$(Q "select has_table_privilege('service_role','public.casper_captcha_events','insert')"); [ "$R" = "t" ] || fail "service_role cannot insert"
echo "captcha SQL OK: refuses without casper_kv, applies twice, constraint + purge work, RLS on with no policies, anon/authenticated locked out"
