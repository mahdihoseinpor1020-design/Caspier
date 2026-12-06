#!/usr/bin/env bash
# RUN_THIS_EXAMS_IN_SUPABASE.sql against a throw-away local PostgreSQL (never a real database):
# live bot schema (LIVE bigint telegram_user_id) + platform + learning + coach, then the exams file TWICE, then behaviour + grants.
# Usage: bash cloudflare_workers/_work/exams_sql_check.sh
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="$ROOT/platform/caspier-server/tools/pg-local.sh"
"$PG" start >/dev/null
P() { "$PG" psql "$@"; }
DB=ks_exams
P -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
P -d $DB -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -c "alter table public.casper_members alter column telegram_user_id type bigint using telegram_user_id::bigint, alter column referred_by type bigint using referred_by::bigint" >/dev/null 2>&1 \
  || echo "note: could not switch casper_members.telegram_user_id to bigint here"
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/platform/caspier-server/db/ALL.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql" >/dev/null
# the exams file must also work WITHOUT the coach tables: first run before the coach file, second run after it
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_EXAMS_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_COACH_IN_SUPABASE.sql" >/dev/null
P -d $DB -v ON_ERROR_STOP=1 -f "$ROOT/cloudflare_workers/RUN_THIS_EXAMS_IN_SUPABASE.sql" >/dev/null
Q() { P -d $DB -v ON_ERROR_STOP=1 -At -c "$1"; }
fail() { echo "exams SQL check FAILED: $*"; exit 1; }

R=$(Q "select public.exam_status('{}')->>'ready'"); [ "$R" = "true" ] || fail "exam_status"

# two platform users with Telegram links and recent learning state
mk() { Q "insert into public.users (phone_hash, phone_mask) values ('h-exam-$1', '09••') returning id" | head -n1; }
U1=$(mk 1); U2=$(mk 2); U3=$(mk 3)
[ -n "$U1" ] && [ -n "$U2" ] && [ -n "$U3" ] || fail "could not create platform users"
Q "insert into public.casper_members (telegram_user_id, status) values (5001, 'verified'), (5002, 'verified'), (5003, 'verified')" >/dev/null
Q "insert into public.tg_links (tg_id, user_id) values (5001, '$U1'), (5002, '$U2'), (5003, '$U3')" >/dev/null
for U in $U1 $U2 $U3; do
  Q "insert into public.learn_state (user_id, version, data) values ('$U', 1, '{\"attempts\":20,\"correct\":14,\"stats\":{\"d\":{},\"e\":{\"careless\":2,\"gap\":4}},\"history\":{\"big\":1}}')" >/dev/null
done

# a small bank: two questions
Q "insert into public.learn_questions (subject, topic_id, topic, concept, difficulty, stem, options, correct_index, explanation, source, validated, stem_hash)
   values ('biology','zz-test','گوارش و جذب مواد','پمپ','easy','سؤال آزمایشی اول درباره‌ی گوارش؟','[\"a\",\"b\",\"c\",\"d\"]',1,'توضیح آزمایشی اول','seed',true, repeat('a',64)),
          ('biology','zz-test','گوارش و جذب مواد','آنزیم','hard','سؤال آزمایشی دوم درباره‌ی گوارش؟','[\"a\",\"b\",\"c\",\"d\"]',2,'توضیح آزمایشی دوم','seed',true, repeat('b',64))" >/dev/null
QE=$(Q "select id from public.learn_questions where stem_hash=repeat('a',64)"); QH=$(Q "select id from public.learn_questions where stem_hash=repeat('b',64)")

# ratings: default by difficulty, then an Elo step (a strong student answers the hard one wrong → it gets harder)
R=$(Q "select public.exam_item_ratings(jsonb_build_object('ids', jsonb_build_array('$QE','$QH')))")
echo "$R" | grep -q '"rating": 1350' || fail "default rating of an easy question: $R"
R=$(Q "select public.exam_item_update(jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id','$QH','correct',false,'theta',1700))))->>'updated'")
[ "$R" = "1" ] || fail "item update"
R=$(Q "select rating > 1650 and n = 1 from public.exam_item_stats where question_id = '$QH'"); [ "$R" = "t" ] || fail "a wrong answer by a strong student must raise the rating"
R=$(Q "select public.exam_item_update('{\"items\":[{\"id\":\"not-a-uuid\",\"correct\":true}]}')->>'updated'"); [ "$R" = "0" ] || fail "bad ids are skipped"

# adaptive pick: a low target takes the easy one, a high target the hard one; the pick is recorded for grading
R=$(Q "select public.exam_pick_adaptive(jsonb_build_object('user_id','$U1','topic_ids',jsonb_build_array('zz-test'),'target',1300))->'question'->>'concept'")
[ "$R" = "پمپ" ] || fail "low target must pick the easy question (got $R)"
R=$(Q "select public.exam_pick_adaptive(jsonb_build_object('user_id','$U2','topic_ids',jsonb_build_array('zz-test'),'target',1800))")
echo "$R" | grep -q '"concept": "آنزیم"' || fail "high target must pick the hard question: $R"
echo "$R" | grep -q 'correct_index' && fail "the pick must not carry the answer"
R=$(Q "select count(*) from public.learn_served where user_id in ('$U1','$U2')"); [ "$R" = "2" ] || fail "picks must be recorded ($R)"

# mock pool: save → pool of the OTHERS (latest per student) → idempotent save
Q "select public.exam_mock_save(jsonb_build_object('id','00000000-0000-4000-8000-000000000001','user_id','$U1','size','full','weighted',40,'subjects','{\"biology\":50,\"physics\":30}'::jsonb,'summary','{}'::jsonb))" >/dev/null
Q "select public.exam_mock_save(jsonb_build_object('id','00000000-0000-4000-8000-000000000002','user_id','$U2','size','mini','weighted',20,'subjects','{\"biology\":30,\"physics\":10}'::jsonb))" >/dev/null
R=$(Q "select public.exam_mock_save(jsonb_build_object('id','00000000-0000-4000-8000-000000000002','user_id','$U2','size','mini','weighted',99))->>'dup'"); [ "$R" = "true" ] || fail "mock save must be idempotent"
R=$(Q "select public.exam_mock_pool(jsonb_build_object('user_id','$U3','weighted',30))")
echo "$R" | grep -q '"n": 2' || fail "pool size: $R"; echo "$R" | grep -q '"below": 1' || fail "pool below: $R"
echo "$R" | grep -q '"mean": 40' || fail "pool biology mean: $R"
R=$(Q "select public.exam_mock_pool(jsonb_build_object('user_id','$U1','weighted',30))->>'n'"); [ "$R" = "1" ] || fail "the student's own mocks are not in the pool"
R=$(Q "select jsonb_array_length(public.exam_mock_list(jsonb_build_object('user_id','$U1')))"); [ "$R" = "1" ] || fail "mock list"

# finals
Q "select public.exam_final_save(jsonb_build_object('id','00000000-0000-4000-8000-0000000000f1','user_id','$U1','book','112211','term','first','score20',15.5,'result','{\"score\":15.5}'::jsonb))" >/dev/null
R=$(Q "select public.exam_final_get(jsonb_build_object('id','00000000-0000-4000-8000-0000000000f1','user_id','$U2'))->>'found'"); [ "$R" = "false" ] || fail "a final is only visible to its owner"
R=$(Q "select public.exam_final_get(jsonb_build_object('id','00000000-0000-4000-8000-0000000000f1','user_id','$U1'))->'result'->>'score'"); [ "$R" = "15.5" ] || fail "final get"
R=$(Q "select public.exam_final_list(jsonb_build_object('user_id','$U1'))->0->>'book'"); [ "$R" = "112211" ] || fail "final list"

# weekly report: opt-out, coach exclusion, claim once, commit with the claim only, failed → retried later
R=$(Q "select public.exam_weekly_pref('{\"tg_id\":\"5002\",\"off\":true}')->>'off'"); [ "$R" = "true" ] || fail "opt-out"
R=$(Q "select public.exam_weekly_pref('{\"tg_id\":\"999\",\"off\":true}')->>'linked'"); [ "$R" = "false" ] || fail "an unlinked id is refused"
Q "select public.coach_save('{\"tg_id\":\"5003\",\"profile\":{\"morning\":8},\"enabled\":true,\"onboarded\":true}')" >/dev/null
C=$(Q "select public.exam_weekly_claim('{\"week\":\"2030-01-05\",\"limit\":10}')")
echo "$C" | grep -q '"tg_id": "5001"' || fail "claim must return the active student: $C"
echo "$C" | grep -q '"tg_id": "5002"' && fail "an opted-out student must not be claimed"
echo "$C" | grep -q '"tg_id": "5003"' && fail "a student of the study coach gets the coach's report instead"
echo "$C" | grep -q '"history"' && fail "claim must not return the big learn_state.history"
echo "$C" | grep -q '"careless": 2' || fail "claim returns the analytics counters"
C2=$(Q "select public.exam_weekly_claim('{\"week\":\"2030-01-05\",\"limit\":10}')->'rows'"); [ "$C2" = "[]" ] || fail "no double claim: $C2"
CID=$(Q "select claim_id from public.exam_weekly_log where tg_id=5001 and week='2030-01-05'")
R=$(Q "select public.exam_weekly_commit('{\"items\":[{\"tg_id\":\"5001\",\"week\":\"2030-01-05\",\"claim_id\":\"00000000-0000-4000-8000-000000000000\",\"status\":\"sent\"}]}')->>'updated'"); [ "$R" = "0" ] || fail "a wrong claim must not write"
R=$(Q "select public.exam_weekly_commit(jsonb_build_object('items', jsonb_build_array(jsonb_build_object('tg_id','5001','week','2030-01-05','claim_id','$CID','status','failed'))))->>'updated'"); [ "$R" = "1" ] || fail "commit"
Q "update public.exam_weekly_log set claim_until = now() - interval '1 minute' where tg_id=5001" >/dev/null
C3=$(Q "select public.exam_weekly_claim('{\"week\":\"2030-01-05\",\"limit\":10}')"); echo "$C3" | grep -q '"tg_id": "5001"' || fail "a failed send is retried: $C3"
CID=$(Q "select claim_id from public.exam_weekly_log where tg_id=5001 and week='2030-01-05'")
Q "select public.exam_weekly_commit(jsonb_build_object('items', jsonb_build_array(jsonb_build_object('tg_id','5001','week','2030-01-05','claim_id','$CID','status','sent'))))" >/dev/null
R=$(Q "select status||':'||tries from public.exam_weekly_log where tg_id=5001"); [ "$R" = "sent:2" ] || fail "sent after retry ($R)"
R=$(Q "select public.exam_weekly_claim('{\"week\":\"bad\"}')->'rows'"); [ "$R" = "[]" ] || fail "bad week"
Q "select public.exam_purge('{}')" >/dev/null

# an account deletion takes everything with it
Q "delete from public.users where id = '$U1'" >/dev/null
R=$(Q "select (select count(*) from public.exam_mocks where user_id='$U1') + (select count(*) from public.exam_finals where user_id='$U1') + (select count(*) from public.exam_weekly_log where tg_id=5001)")
[ "$R" = "0" ] || fail "rows left after the account was deleted ($R)"

# security: RLS on every table, nothing for anon / authenticated, everything for service_role
N=$(Q "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname like 'exam\_%' and c.relkind='r' and not c.relrowsecurity")
[ "$N" = "0" ] || fail "$N exam tables without RLS"
N=$(Q "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname like 'exam\_%' and c.relkind='r' and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert'))")
[ "$N" = "0" ] || fail "anon/authenticated can touch $N exam tables"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'exam\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))")
[ "$N" = "0" ] || fail "anon/authenticated can execute $N exam functions"
N=$(Q "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'exam\_%' and not has_function_privilege('service_role', p.oid, 'execute')")
[ "$N" = "0" ] || fail "service_role cannot execute $N exam functions"
echo "exams SQL check: ok"
