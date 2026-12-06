-- ============================================================================
-- RUN_THIS_SECURITY2_IN_SUPABASE.sql — Caspier database lock-down, round 2.
--
-- Paste this WHOLE file into Supabase -> SQL Editor -> New query -> Run. Run it LAST, after every other RUN_THIS_*.sql
-- file (and again after any future one). It is idempotent: running it twice changes nothing more.
--
-- Why: RUN_THIS_SECURITY_IN_SUPABASE.sql locked casper_* / caspier_* / learn_* / coach_* and the platform tables.
-- Later features added tables under OTHER names (tutor_*, exam_*, cur_*, student_*, infra_*, konkur_*, app_* such as
-- app_chats) — those still had RLS off and Supabase's default grants, so the public (anon) key could read them.
--
-- What it does (only for the roles anon + authenticated; service_role — what the Workers use — is never touched):
--  * every table in schema public whose name starts with one of the Caspier prefixes below, plus the platform tables:
--      row level security ON, a RESTRICTIVE deny-all policy "caspier_deny_client_roles", all table grants revoked;
--  * views / materialized views with those names: grants revoked (a view runs as its owner, so a grant would bypass RLS);
--  * their sequences: grants revoked;
--  * every non-extension function in schema public: EXECUTE revoked from public / anon / authenticated, granted to
--    service_role (the rpc functions are server-only);
--  * default privileges of role postgres: new tables / sequences / functions are no longer granted to the client roles.
-- It never drops a table, a column, a row or one of your policies. Nothing in the code depends on it.
-- At the end it lists any OTHER table in schema public that anon can still read (review those by hand).
-- ============================================================================

create or replace function pg_temp.caspier_is_ours(n text) returns boolean language sql immutable as $f$
  select n ~ '^(casper|caspier|learn|coach|tutor|exam|cur|student|infra|konkur|app|admin|tg|bc|ai)_'
      or n = any (array['users','sessions','otp_challenges','sync_blobs','panels','ai_cache','app_settings','audit_events',
                        'rate_counters','bc_jobs','bc_targets','tg_challenges','tg_chats','tg_links','tg_updates'])
$f$;

-- ------------------------------------------------------------ tables, views, sequences --
do $$
declare
  r record;
  v_roles text := '';
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then v_roles := 'anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    v_roles := v_roles || case when v_roles = '' then '' else ', ' end || 'authenticated';
  end if;

  for r in
    select c.relname, c.relkind
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
       and pg_temp.caspier_is_ours(c.relname)
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
     order by c.relname
  loop
    if r.relkind in ('r', 'p') then
      execute format('alter table public.%I enable row level security', r.relname);
      if v_roles <> '' then
        execute format('drop policy if exists caspier_deny_client_roles on public.%I', r.relname);
        execute format('create policy caspier_deny_client_roles on public.%I as restrictive for all to %s using (false) with check (false)',
                       r.relname, v_roles);
      end if;
    end if;
    if v_roles <> '' then
      if r.relkind = 'S' then
        execute format('revoke all on sequence public.%I from %s', r.relname, v_roles);
      else
        execute format('revoke all on table public.%I from %s', r.relname, v_roles);
      end if;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------ functions -----
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure::text as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;

-- ------------------------------------------------------------ defaults ------
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'postgres') and exists (select 1 from pg_roles where rolname = 'anon')
     and exists (select 1 from pg_roles where rolname = 'authenticated') then
    begin
      execute 'alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated';
      execute 'alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated';
      execute 'alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, public';
    exception when insufficient_privilege then
      raise notice 'Caspier security2: default privileges of role postgres could not be changed by this user (skipped).';
    end;
  end if;
end $$;

-- ------------------------------------------------------------ report --------
-- 1) every Caspier table: rls_on and deny_policy must both be true
-- 2) anything else in schema public that anon can still SELECT (expected: no rows; review any row by hand)
select 'caspier' as kind, c.relname as name, c.relrowsecurity as rls_on,
       exists (select 1 from pg_policy pol where pol.polrelid = c.oid and pol.polname = 'caspier_deny_client_roles') as deny_policy
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r', 'p') and pg_temp.caspier_is_ours(c.relname)
union all
select 'other_readable_by_anon', c.relname, c.relrowsecurity, null
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm') and not pg_temp.caspier_is_ours(c.relname)
   and exists (select 1 from pg_roles where rolname = 'anon')
   and has_table_privilege('anon', c.oid, 'select')
 order by 1, 2;
