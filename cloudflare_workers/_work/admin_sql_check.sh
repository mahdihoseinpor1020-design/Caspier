#!/usr/bin/env bash
# RUN_THIS_ADMIN_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# 1) next to the bare live bot schema only (optional tables missing), 2) next to bot + platform + learning, applied twice.
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
fail() { echo "admin SQL check FAILED: $*"; exit 1; }
for DB in ks_admin_bare ks_admin; do
  P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
  P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
  P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
done
DB=ks_admin_bare
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_ADMIN_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
[ "$(Q "select public.admin_pro_dashboard('{}')->>'users_total'")" = "0" ] || fail "bare dashboard"
[ "$(Q "select public.admin_pro_segment('{\"kind\":\"premium\"}')::text")" = "[]" ] || fail "bare premium segment"
[ "$(Q "select public.admin_overrides_get('{}')->>'flags'")" = "{}" ] || fail "bare overrides"
DB=ks_admin
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_ADMIN_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_ADMIN_IN_SUPABASE.sql" >/dev/null
Q "insert into public.casper_members(telegram_user_id, first_name, status, app_access_granted) values ('1001','A','verified',true),('1002','B','verified',true),('1003','C','invited',false)" >/dev/null
Q "insert into public.casper_premium(tg_id, premium_until) values ('1001', now() + interval '3 days')" >/dev/null
Q "insert into public.casper_star_payments(charge_id, tg_id, amount, currency, days) values ('ch_1','1001',50,'XTR',30)" >/dev/null
Q "insert into public.casper_kv(key, value) values ('ban_list','{\"1002\":{\"reason\":\"x\"}}'),('admin_overrides','{\"AI_USER_DAILY\":\"30\",\"SUPABASE_SECRET_KEY\":\"leak\"}'),('ulim_map','{\"1001\":{\"chat\":5}}')" >/dev/null
[ "$(Q "select public.admin_pro_dashboard('{}')->>'users_total'")" = "3" ] || fail "users_total"
[ "$(Q "select public.admin_pro_dashboard('{}')->>'premium_active'")" = "1" ] || fail "premium_active"
[ "$(Q "select public.admin_pro_dashboard('{}')->>'stars_total'")" = "50" ] || fail "stars_total"
[ "$(Q "select jsonb_array_length(public.admin_pro_segment('{\"kind\":\"all\"}'))")" = "2" ] || fail "all minus banned"
[ "$(Q "select public.admin_pro_segment('{\"kind\":\"premium\"}')->0->>'id'")" = "1001" ] || fail "premium segment"
[ "$(Q "select jsonb_array_length(public.admin_pro_segment('{\"kind\":\"grade\",\"grade\":\"11\"}'))")" = "0" ] || fail "grade segment"
[ "$(Q "select public.admin_overrides_get('{}')->'flags'->>'AI_USER_DAILY'")" = "30" ] || fail "overrides flags"
[ "$(Q "select public.admin_overrides_get('{}')->'flags' ? 'SUPABASE_SECRET_KEY'")" = "f" ] || fail "non-whitelisted key leaked"
[ "$(Q "select public.admin_overrides_get('{}')->'ulim'->'1001'->>'chat'")" = "5" ] || fail "ulim"
[ "$(Q "select public.admin_pro_user_learning('{\"user_id\":\"00000000-0000-0000-0000-000000000000\"}')->>'by_subject'")" = "{}" ] || fail "user learning"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'admin\_pro\_%' or p.proname='admin_overrides_get') and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))")
[ "$N" = "0" ] || fail "anon/authenticated can execute $N admin functions"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'admin\_pro\_%' or p.proname='admin_overrides_get') and has_function_privilege('service_role', p.oid, 'execute')")
[ "$N" = "4" ] || fail "service_role must execute the 4 admin functions (got $N)"
echo "RUN_THIS_ADMIN_IN_SUPABASE.sql OK: bare schema + full schema, applied twice, aggregates/segments/overrides work, service_role only"
