#!/usr/bin/env bash
# db/ALL.sql must (1) be up to date, (2) apply cleanly to an empty database, twice in a row, (3) end up with exactly the same functions as the numbered files.
set -euo pipefail
cd "$(dirname "$0")/.."
node tools/build-sql.mjs --check
tools/pg-local.sh start >/dev/null
P="tools/pg-local.sh psql"
$P -d postgres -c "drop database if exists ks_all" -c "create database ks_all" -c "drop database if exists ks_numbered" -c "create database ks_numbered" >/dev/null
$P -d ks_all -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" >/dev/null 2>&1 || true
$P -d ks_all -v ON_ERROR_STOP=1 -f "$PWD/db/ALL.sql" >/dev/null
$P -d ks_all -v ON_ERROR_STOP=1 -f "$PWD/db/ALL.sql" >/dev/null
for _ in 1 2; do for f in db/00[0-4]_*.sql; do $P -d ks_numbered -v ON_ERROR_STOP=1 -f "$PWD/$f" >/dev/null; done; done
Q="select p.oid::regprocedure::text || '|' || coalesce(array_to_string(p.proacl,','),'') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and p.proname !~ '^casper_' order by p.oid::regprocedure::text"
A=$($P -d ks_all -At -c "$Q"); B=$($P -d ks_numbered -At -c "$Q")
if [ "$A" != "$B" ]; then echo "ALL.sql and a fresh numbered-migration install produce different functions/grants"; diff <(echo "$A") <(echo "$B") | head; exit 1; fi
LEARN="$PWD/../../cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql"   # the learning core goes on top of the platform file, and must also apply twice
$P -d ks_all -v ON_ERROR_STOP=1 -f "$LEARN" >/dev/null
$P -d ks_all -v ON_ERROR_STOP=1 -f "$LEARN" >/dev/null
CUR="$PWD/../../cloudflare_workers/RUN_THIS_CURRICULUM_IN_SUPABASE.sql"   # the curriculum goes on top of both, and must also apply twice
$P -d ks_all -v ON_ERROR_STOP=1 -f "$CUR" >/dev/null
$P -d ks_all -v ON_ERROR_STOP=1 -f "$CUR" >/dev/null
CHATS="$PWD/../../cloudflare_workers/RUN_THIS_CHATS_IN_SUPABASE.sql"   # v17 chats on the server (tests/run.sh puts it in ks_test too): applies twice
if [ -f "$CHATS" ]; then $P -d ks_all -v ON_ERROR_STOP=1 -f "$CHATS" >/dev/null; $P -d ks_all -v ON_ERROR_STOP=1 -f "$CHATS" >/dev/null; fi
CB=$($P -d ks_all -At -c "select count(*) from public.cur_books")
[ "$CB" = "$(node -e "console.log(require('./data/curriculum/summary.json').books)")" ] || { echo "curriculum seed: wrong book count $CB"; exit 1; }
CL=$($P -d ks_all -At -c "select count(*) from public.cur_chapters where legacy")
[ "$CL" = "66" ] || { echo "curriculum seed: expected the 66 Tajrobi topics as legacy chapters, got $CL"; exit 1; }
S=$($P -d ks_all -At -c "select count(*) from public.learn_questions where source='seed' and validated")
[ "$S" = "33" ] || { echo "learning seed: expected 33 validated seed questions, got $S"; exit 1; }
BANK="$PWD/../../cloudflare_workers/RUN_THIS_BANK_IN_SUPABASE.sql"   # Bank Pro (learn_question_pro + learn_pro_*): on top of the learning core, applies twice
$P -d ks_all -v ON_ERROR_STOP=1 -f "$BANK" >/dev/null
$P -d ks_all -v ON_ERROR_STOP=1 -f "$BANK" >/dev/null
IMPORT="$PWD/../../cloudflare_workers/RUN_THIS_IMPORT_AND_QUALITY_IN_SUPABASE.sql"   # authorized imports + votes: service-role-only, idempotent
$P -d ks_all -v ON_ERROR_STOP=1 -f "$IMPORT" >/dev/null
$P -d ks_all -v ON_ERROR_STOP=1 -f "$IMPORT" >/dev/null
$P -d ks_all -v ON_ERROR_STOP=1 -f "$PWD/tests/import-quality-sql.sql" >/dev/null
BP=$($P -d ks_all -At -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('learn_pro_put','learn_pro_get','learn_pro_status') and has_function_privilege('service_role', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')")
[ "$BP" = "3" ] || { echo "Bank Pro: expected 3 service_role-only functions, got $BP"; exit 1; }
IP=$($P -d ks_all -At -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('learn_quality_vote_add','learn_import_batch_apply','learn_import_batch_revoke') and has_function_privilege('service_role', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')")
[ "$IP" = "3" ] || { echo "Import/quality: expected 3 service_role-only functions, got $IP"; exit 1; }
N=$($P -d ks_all -At -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and has_function_privilege('anon', p.oid, 'execute')")
[ "$N" = "0" ] || { echo "anon can execute $N public functions"; exit 1; }
T=$($P -d ks_all -At -c "select count(*) from pg_tables where schemaname='public' and not rowsecurity")
[ "$T" = "0" ] || { echo "$T public tables without row level security"; exit 1; }
echo "ALL.sql + LEARNING + CURRICULUM + BANK + IMPORT/QUALITY OK: apply twice; atomic import/vote/revoke tests pass; only service_role can call privileged RPCs; anon executes nothing; RLS on every table"
