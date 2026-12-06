#!/usr/bin/env bash
# RUN_THIS_PROFILE_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# live bot schema + platform + learning, then the profile file TWICE, then behaviour (onboarding write, memory cap and privacy,
# nightly claim → commit → resume after a lost lease, stale token ignored, account delete cascades) + permission checks.
# Usage: bash cloudflare_workers/_work/profile_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_profile
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_PROFILE_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_PROFILE_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "profile SQL check FAILED: $*"; exit 1; }

# two learners (users rows need only the columns without defaults)
U1=$(Q "insert into public.users (phone_hash, phone_mask) values ('h1','m1') returning id")
U2=$(Q "insert into public.users (phone_hash, phone_mask) values ('h2','m2') returning id")
U3=$(Q "insert into public.users (phone_hash, phone_mask) values ('h3','m3') returning id")
for U in $U1 $U2; do
  Q "insert into public.learn_state (user_id, version, data) values ('$U', 3, '{\"attempts\":5,\"history\":{}}')" >/dev/null
  Q "insert into public.learn_attempts (user_id, subject, topic_id, topic, concept, mode, correct, elapsed_ms) select '$U','biology','b10-2','گوارش و جذب مواد','پمپ','practice', (g % 2 = 0), 20000 from generate_series(1,12) g" >/dev/null
done

# onboarding write (optimistic)
R=$(Q "select public.student_profile_put('{\"user_id\":\"$U1\",\"expected_version\":0,\"profile\":{\"v\":1,\"grade\":11,\"stream\":\"tajrobi\"}}')->>'ok'")
[ "$R" = "true" ] || fail "profile put"
R=$(Q "select public.student_profile_put('{\"user_id\":\"$U1\",\"expected_version\":0,\"profile\":{\"v\":1,\"grade\":12}}')->>'reason'")
[ "$R" = "conflict" ] || fail "stale version must conflict ($R)"
R=$(Q "select (onboarded_at is not null) from public.student_profile where user_id='$U1'")
[ "$R" = "t" ] || fail "onboarded_at"
R=$(Q "select public.student_profile_get('{\"user_id\":\"$U1\"}')->'profile'->>'grade'")
[ "$R" = "11" ] || fail "profile get"

# memory: add, duplicate, update, cap 60 (student items survive), delete, clear
R=$(Q "select public.student_memory_add('{\"user_id\":\"$U1\",\"kind\":\"struggle\",\"text\":\"ژنتیک رو سخت می‌فهمم\",\"source\":\"student\"}')->>'ok'")
[ "$R" = "true" ] || fail "memory add"
R=$(Q "select public.student_memory_add('{\"user_id\":\"$U1\",\"text\":\"ژنتیک رو  سخت می‌فهمم.\"}')->>'duplicate'")
[ "$R" = "true" ] || fail "memory duplicate"
for i in $(seq 1 70); do Q "select public.student_memory_add('{\"user_id\":\"$U1\",\"text\":\"یادداشت خودکار $i\",\"source\":\"chat\"}')" >/dev/null; done
R=$(Q "select count(*) from public.student_memory where user_id='$U1'")
[ "$R" = "60" ] || fail "memory cap ($R)"
R=$(Q "select count(*) from public.student_memory where user_id='$U1' and source='student'")
[ "$R" = "1" ] || fail "the student's own item must survive the cap"
MID=$(Q "select id from public.student_memory where user_id='$U1' and source='chat' limit 1")
R=$(Q "select public.student_memory_update('{\"user_id\":\"$U1\",\"id\":\"$MID\",\"text\":\"اصلاح شده\"}')->>'ok'")
[ "$R" = "true" ] || fail "memory update"
R=$(Q "select public.student_memory_update('{\"user_id\":\"$U2\",\"id\":\"$MID\",\"text\":\"دزدکی\"}')->>'ok'")
[ "$R" = "false" ] || fail "another user's memory must not change"
R=$(Q "select public.student_memory_delete('{\"user_id\":\"$U2\",\"id\":\"$MID\"}')->>'deleted'")
[ "$R" = "0" ] || fail "another user's memory must not be deleted"
R=$(Q "select public.student_memory_delete('{\"user_id\":\"$U1\",\"id\":\"$MID\"}')->>'deleted'")
[ "$R" = "1" ] || fail "memory delete"
R=$(Q "select jsonb_array_length(public.student_profile_get('{\"user_id\":\"$U1\"}')->'memory')")
[ "$R" = "59" ] || fail "memory list ($R)"
R=$(Q "select public.student_memory_clear('{\"user_id\":\"$U1\"}')->>'deleted'")
[ "$R" = "59" ] || fail "memory clear ($R)"

# nightly: claim 1 → lease lost (tick died) → claimed again after the lease; commit with a stale token is ignored
N=$(Q "select ((now() at time zone 'Asia/Tehran')::date)")
C1=$(Q "select public.student_nightly_claim('{\"night\":\"$N\",\"limit\":1,\"lease_sec\":60}')")
T1=$(echo "$C1" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.token)')
R1=$(echo "$C1" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.rows.length+" "+j.rows[0].rows.length+" "+j.rows[0].state.version)')
[ "$R1" = "1 12 3" ] || fail "claim rows ($R1)"
FIRST=$(echo "$C1" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.rows[0].user_id)')
C2=$(Q "select public.student_nightly_claim('{\"night\":\"$N\",\"limit\":5}')")
R=$(echo "$C2" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.rows.map(r=>r.user_id).join(","))')
[ -n "$R" ] && [[ "$R" != *"$FIRST"* ]] || fail "a claimed student must not be handed out twice ($R)"
T2=$(echo "$C2" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.token)')
OTHER=$(echo "$C2" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.rows[0].user_id)')
Q "update public.student_profile set claimed_until = now() - interval '1 second' where user_id='$FIRST'" >/dev/null   # the first tick died: lease runs out
C3=$(Q "select public.student_nightly_claim('{\"night\":\"$N\",\"limit\":5}')")
R=$(echo "$C3" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.rows.map(r=>r.user_id).join(","))')
[ "$R" = "$FIRST" ] || fail "resume: the expired claim must be handed out again ($R)"
T3=$(echo "$C3" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.token)')
R=$(Q "select public.student_nightly_commit('{\"night\":\"$N\",\"token\":\"$T1\",\"items\":[{\"user_id\":\"$FIRST\",\"model\":{\"v\":1}}]}')->>'ignored'")
[ "$R" = "1" ] || fail "a stale token must be ignored"
R=$(Q "select public.student_nightly_commit('{\"night\":\"$N\",\"token\":\"$T3\",\"items\":[{\"user_id\":\"$FIRST\",\"model\":{\"v\":1,\"weak\":[]},\"ai\":true,\"notes\":[\"عصرها بهتر تمرکز داری.\"],\"state\":{\"attempts\":5,\"history\":{\"x\":1}},\"expected_version\":3}],\"stats\":{\"duration_ms\":120,\"ai_skipped\":0,\"retuned\":2}}')->>'done'")
[ "$R" = "1" ] || fail "commit"
R=$(Q "select version from public.learn_state where user_id='$FIRST'")
[ "$R" = "4" ] || fail "re-timed state written with the version check ($R)"
R=$(Q "select (model ? 'aiAt') from public.student_profile where user_id='$FIRST'")
[ "$R" = "t" ] || fail "aiAt stamp"
R=$(Q "select count(*) from public.student_memory where user_id='$FIRST' and source='nightly'")
[ "$R" = "1" ] || fail "nightly note"
R=$(Q "select public.student_nightly_commit('{\"night\":\"$N\",\"token\":\"$T2\",\"items\":[{\"user_id\":\"$OTHER\",\"model\":{\"v\":1},\"state\":{\"a\":1},\"expected_version\":0}]}')->>'conflicts'")
[ "$R" = "1" ] || fail "a moved learner state must not be overwritten"
C4=$(Q "select public.student_nightly_claim('{\"night\":\"$N\",\"limit\":5}')")
R=$(echo "$C4" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.rows.length, !!j.run.finished_at)')
[ "$R" = "0 true" ] || fail "everyone learned tonight: nothing left, run finished ($R)"
R=$(Q "select done||'/'||ai_used||'/'||retuned||'/'||conflicts from public.student_nightly_runs where night='$N'")
[ "$R" = "2/1/2/1" ] || fail "run stats ($R)"
R=$(Q "select public.student_nightly_stats('{\"days\":7}')->>'onboarded'")
[ "$R" = "1" ] || fail "stats"
R=$(Q "select public.student_nightly_claim('{\"night\":\"1999-01-01\"}')->>'ok'")
[ "$R" = "false" ] || fail "a far night must be refused"

# privacy: deleting the account removes everything; the in-app wipe removes the file but keeps the account
Q "select public.student_memory_add('{\"user_id\":\"$U2\",\"text\":\"یک یادداشت\"}')" >/dev/null
Q "select public.student_profile_erase('{\"user_id\":\"$U2\"}')" >/dev/null
R=$(Q "select (select count(*) from public.student_profile where user_id='$U2') + (select count(*) from public.student_memory where user_id='$U2') + (select count(*) from public.users where id='$U2')")
[ "$R" = "1" ] || fail "erase must wipe the file and keep the account ($R)"
Q "select public.student_memory_add('{\"user_id\":\"$U1\",\"text\":\"قبل از حذف\"}')" >/dev/null
Q "delete from public.users where id='$U1'" >/dev/null
R=$(Q "select (select count(*) from public.student_profile where user_id='$U1') + (select count(*) from public.student_memory where user_id='$U1')")
[ "$R" = "0" ] || fail "account delete must cascade ($R)"
R=$(Q "select public.student_memory_add('{\"user_id\":\"$U1\",\"text\":\"بعد از حذف\"}')->>'reason'")
[ "$R" = "not_found" ] || fail "no memory for a deleted account"
: "$U3"

N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'student\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))")
[ "$N" = "0" ] || fail "anon/authenticated can execute $N student functions"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'student\_%' and has_function_privilege('service_role', p.oid, 'execute')")
[ "$N" = "11" ] || fail "service_role must execute the 11 student functions (got $N)"
T=$(Q "select count(*) from pg_tables where schemaname='public' and tablename like 'student\_%' and not rowsecurity")
[ "$T" = "0" ] || fail "$T student tables without row level security"
T=$(Q "select count(*) from information_schema.role_table_grants where table_schema='public' and table_name like 'student\_%' and grantee in ('anon','authenticated')")
[ "$T" = "0" ] || fail "anon/authenticated have table grants on student tables"
echo "RUN_THIS_PROFILE_IN_SUPABASE.sql OK: applies twice next to the live + platform + learning schema; onboarding, memory (cap, privacy), nightly claim/commit/resume, cascade delete; service_role only, RLS on"
