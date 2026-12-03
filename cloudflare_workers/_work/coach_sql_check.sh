#!/usr/bin/env bash
# RUN_THIS_COACH_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# live bot schema (with the LIVE bigint telegram_user_id) + platform + learning, then the coach file TWICE, then behaviour checks.
# Usage: bash cloudflare_workers/_work/coach_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_coach
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
# the live database has telegram_user_id BIGINT (the repo file says text)
P -d $DB -v ON_ERROR_STOP=1 -c "alter table public.casper_members alter column telegram_user_id type bigint using telegram_user_id::bigint, alter column referred_by type bigint using referred_by::bigint" >/dev/null 2>&1 \
  || echo "note: could not switch casper_members.telegram_user_id to bigint here (checks run on the repo type)"
T=$(P -d $DB -At -c "select data_type from information_schema.columns where table_schema='public' and table_name='casper_members' and column_name='telegram_user_id'")
[ "$T" = "bigint" ] || { echo "coach SQL check: could not reproduce the live bigint column (got $T)"; exit 1; }
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_COACH_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_COACH_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "coach SQL check FAILED: $*"; exit 1; }

# a member with a platform account and two practice attempts
Q "insert into public.casper_members (telegram_user_id, status, app_access_granted) values (4242, 'verified', true) on conflict do nothing" >/dev/null 2>&1 \
  || Q "insert into public.casper_members (telegram_user_id, status) values (4242, 'verified')" >/dev/null
U=$(Q "insert into public.users (phone_hash, phone_mask) values ('h-coach-test', '09••') returning id" 2>/dev/null || true)
if [ -z "$U" ]; then U=$(Q "select id from public.users limit 1"); fi
[ -n "$U" ] || fail "could not create a platform user"
Q "insert into public.tg_links (tg_id, user_id) values (4242, '$U') on conflict do nothing" >/dev/null
Q "insert into public.learn_state (user_id, version, data) values ('$U', 1, '{\"streak\":{\"current\":3,\"best\":5},\"attempts\":12,\"correct\":8,\"mastery\":{\"تنظیم عصبی\":41},\"history\":{\"big\":1}}') on conflict do nothing" >/dev/null
Q "insert into public.learn_attempts (user_id, topic, topic_id, concept, mode, correct) values ('$U','تنظیم عصبی','b11-1','پیام عصبی','practice',false), ('$U','تنظیم عصبی','b11-1','سیناپس','practice',true)" >/dev/null

# save (opt in) -> claim -> commit
R=$(Q "select public.coach_save('{\"tg_id\":\"4242\",\"profile\":{\"morning\":8},\"enabled\":true,\"onboarded\":true}')->>'enabled'")
[ "$R" = "true" ] || fail "coach_save enabled=$R"
R=$(Q "select public.coach_save('{\"tg_id\":\"4242\",\"ustate_patch\":{\"doneDay\":\"2026-12-03\"}}')->'ustate'->>'doneDay'")
[ "$R" = "2026-12-03" ] || fail "ustate patch"
C=$(Q "select public.coach_claim('{\"limit\":5}')")
echo "$C" | grep -q '"tg_id": "4242"' || fail "claim did not return the due student: $C"
echo "$C" | grep -q '"pu": "'"$U"'"' || fail "claim did not join tg_links"
echo "$C" | grep -q '"app_access_granted": true' || echo "note: member access column not present in this schema"
echo "$C" | grep -q '"history"' && fail "claim must not return the big learn_state.history"
N=$(echo "$C" | grep -o '"concept": "' | wc -l); [ "$N" = "2" ] || fail "expected 2 recent attempts, got $N"
C2=$(Q "select public.coach_claim('{\"limit\":5}')->'rows'")
[ "$C2" = "[]" ] || fail "a claimed student must not be claimed twice: $C2"
CID=$(Q "select claim_id from public.coach_profiles where tg_id = 4242")
R=$(Q "select public.coach_commit('{\"items\":[{\"tg_id\":\"4242\",\"claim_id\":\"00000000-0000-4000-8000-000000000000\",\"sent\":true}]}')->>'updated'")
[ "$R" = "0" ] || fail "a wrong claim id must not write"
R=$(Q "select public.coach_commit(jsonb_build_object('items', jsonb_build_array(jsonb_build_object('tg_id','4242','claim_id','$CID','sent',true,'ignored',2,'state','{\"seenAt\":\"2030-01-01T00:00:00Z\"}'::jsonb,'next_at','2030-01-01T00:00:00Z','stats',jsonb_build_array('send:plan','ai')))))->>'updated'")
[ "$R" = "1" ] || fail "commit with the right claim must write"
R=$(Q "select sends_total||':'||ignored||':'||(claim_id is null)||':'||(last_sent_at is not null) from public.coach_profiles where tg_id=4242")
[ "$R" = "1:2:true:true" ] || fail "commit result $R"
R=$(Q "select (public.coach_save('{\"tg_id\":\"4242\",\"wake_at\":\"2030-01-02T05:00:00Z\"}')->>'next_at')::timestamptz = '2030-01-02T05:00:00Z'::timestamptz")
[ "$R" = "f" ] || fail "wake_at must be capped at 30 days"
R=$(Q "select (public.coach_save(jsonb_build_object('tg_id','4242','wake_at',(now() + interval '3 hours')::text))->>'next_at')::timestamptz > now() + interval '2 hours'")
[ "$R" = "t" ] || fail "wake_at sets next_at"
R=$(Q "select (public.coach_save(jsonb_build_object('tg_id','4242','wake_at',(now() - interval '3 hours')::text))->>'next_at')::timestamptz >= now() - interval '1 second'")
[ "$R" = "t" ] || fail "wake_at never in the past"
Q "update public.coach_profiles set ignored = 3, next_at = now() + interval '5 days' where tg_id=4242" >/dev/null
R=$(Q "select public.coach_touch('{\"tg_id\":\"4242\",\"kind\":\"x\"}')->>'ok'"); [ "$R" = "true" ] || fail "touch"
R=$(Q "select next_at < now() + interval '3 hours' from public.coach_profiles where tg_id=4242"); [ "$R" = "t" ] || fail "touch after backoff must bring next_at forward"
R=$(Q "select public.coach_touch('{\"tg_id\":\"4242\",\"kind\":\"cq\"}')->>'ok'"); [ "$R" = "true" ] || fail "touch"
R=$(Q "select ignored from public.coach_profiles where tg_id=4242"); [ "$R" = "0" ] || fail "touch must reset ignored"
R=$(Q "select (public.coach_save('{\"tg_id\":\"4242\",\"pause_days\":3}')->>'paused_until') is not null"); [ "$R" = "t" ] || fail "pause"
Q "update public.coach_profiles set next_at = now() - interval '1 minute' where tg_id=4242" >/dev/null
R=$(Q "select public.coach_claim('{\"limit\":5}')->'rows'"); [ "$R" = "[]" ] || fail "paused student claimed"
R=$(Q "select public.coach_save('{\"tg_id\":\"4242\",\"resume\":true}')->>'paused_until'"); [ -z "$R" ] || fail "resume"
R=$(Q "select public.coach_admin_block('{\"tg_id\":\"4242\",\"blocked\":true}')->>'ok'"); [ "$R" = "true" ] || fail "block"
R=$(Q "select public.coach_claim('{\"limit\":5}')->'rows'"); [ "$R" = "[]" ] || fail "blocked student claimed"
Q "select public.coach_admin_block('{\"tg_id\":\"4242\",\"blocked\":false}')" >/dev/null
R=$(Q "select public.coach_claim('{\"limit\":5,\"only\":[\"111\"]}')->'rows'"); [ "$R" = "[]" ] || fail "only= filter"
R=$(Q "select jsonb_array_length(public.coach_claim('{\"limit\":5}')->'rows')"); [ "$R" = "1" ] || fail "claim after unblock"
S=$(Q "select public.coach_admin_stats('{\"days\":7}')")
for k in '"opted_in": 1' '"send:plan": 1' '"optin": 1' '"tap": 2'; do echo "$S" | grep -q "$k" || fail "admin stats missing $k: $S"; done
R=$(Q "select public.coach_purge('{}')->>'ok'"); [ "$R" = "true" ] || fail "purge"

# security: nothing executable by anon/authenticated, RLS on
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'coach\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))")
[ "$N" = "0" ] || fail "anon/authenticated can execute $N coach functions"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'coach\_%' and not has_function_privilege('service_role', p.oid, 'execute')")
[ "$N" = "0" ] || fail "service_role cannot execute $N coach functions"
T=$(Q "select count(*) from pg_tables where schemaname='public' and tablename like 'coach\_%' and not rowsecurity")
[ "$T" = "0" ] || fail "coach tables without RLS"
P -d postgres -c "drop database if exists $DB" >/dev/null
echo "RUN_THIS_COACH_IN_SUPABASE.sql OK: applies twice on top of live+platform+learning, claim/commit/touch/pause/block/stats behave, service_role only, RLS on"
