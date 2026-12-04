-- ============================================================================
-- RUN_THIS_SECURITY_IN_SUPABASE.sql — Caspier database lock-down (deny-all for anon / authenticated).
--
-- Paste this WHOLE file into Supabase -> SQL Editor -> New query -> Run.
-- Run it LAST (after the other RUN_THIS_*.sql files). It is safe to run again at any time, and again after
-- any future SQL file adds a table or a function (it simply locks the new ones too).
--
-- What it does
--  * Every Caspier table in schema public (casper_*, caspier_*, learn_*, coach_* and the platform tables
--    users, sessions, otp_challenges, sync_blobs, panels, ai_cache, app_settings, audit_events, rate_counters,
--    bc_jobs, bc_targets, tg_challenges, tg_chats, tg_links, tg_updates):
--      - row level security ON,
--      - a RESTRICTIVE policy "caspier_deny_client_roles" for anon + authenticated (USING false / WITH CHECK false),
--        so even an older permissive policy can never open a row to the public key,
--      - every table privilege revoked from anon + authenticated.
--  * Every function in schema public that belongs to no extension: EXECUTE revoked from public, anon and
--    authenticated (the SECURITY DEFINER rpc functions are server-only).
--  * Future tables / functions created by the "postgres" role in schema public are not granted to anon /
--    authenticated any more (default privileges).
--  * casper_audit_log (the admin audit trail) is created if it is missing (same shape as RUN_THIS_IN_SUPABASE.sql).
--
-- What it does NOT do
--  * It never drops a table, a column, a row or a policy of yours, and never touches service_role:
--    the Workers use the secret / service-role key, which bypasses RLS, so the bot, the admin panel and
--    the platform keep working exactly as before — whether or not this file was run.
--  * Nothing here is needed by the code: it is defence in depth in case the public (anon) key ever leaks.
-- ============================================================================

-- ------------------------------------------------------------ audit table --
create table if not exists public.casper_audit_log (
  id bigserial primary key,
  admin_email text not null,
  action text not null,
  target_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_casper_audit_created_at on public.casper_audit_log (created_at desc);

-- ------------------------------------------------------------ tables --------
do $$
declare
  r record;
  v_roles text := '';
  v_platform text[] := array['users','sessions','otp_challenges','sync_blobs','panels','ai_cache','app_settings',
                             'audit_events','rate_counters','bc_jobs','bc_targets','tg_challenges','tg_chats',
                             'tg_links','tg_updates'];
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then v_roles := 'anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    v_roles := v_roles || case when v_roles = '' then '' else ', ' end || 'authenticated';
  end if;

  for r in
    select c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and (c.relname like 'casper\_%' or c.relname like 'caspier\_%' or c.relname like 'learn\_%'
            or c.relname like 'coach\_%' or c.relname = any (v_platform))
     order by c.relname
  loop
    execute format('alter table public.%I enable row level security', r.relname);
    if v_roles <> '' then
      execute format('revoke all on table public.%I from %s', r.relname, v_roles);
      execute format('drop policy if exists caspier_deny_client_roles on public.%I', r.relname);
      execute format('create policy caspier_deny_client_roles on public.%I as restrictive for all to %s using (false) with check (false)',
                     r.relname, v_roles);
    end if;
  end loop;

  -- sequences behind those tables (bigserial ids)
  if v_roles <> '' then
    for r in
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'S'
         and (c.relname like 'casper\_%' or c.relname like 'caspier\_%' or c.relname like 'learn\_%' or c.relname like 'coach\_%'
              or split_part(c.relname, '_id_seq', 1) = any (v_platform))
    loop
      execute format('revoke all on sequence public.%I from %s', r.relname, v_roles);
    end loop;
  end if;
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
      raise notice 'Caspier security: default privileges of role postgres could not be changed by this user (skipped).';
    end;
  end if;
end $$;

-- ------------------------------------------------------------ report --------
select c.relname as table_name, c.relrowsecurity as rls_on,
       exists (select 1 from pg_policy pol where pol.polrelid = c.oid and pol.polname = 'caspier_deny_client_roles') as deny_policy
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r', 'p')
   and (c.relname like 'casper\_%' or c.relname like 'caspier\_%' or c.relname like 'learn\_%' or c.relname like 'coach\_%'
        or c.relname in ('users','sessions','otp_challenges','sync_blobs','panels','ai_cache','app_settings','audit_events',
                         'rate_counters','bc_jobs','bc_targets','tg_challenges','tg_chats','tg_links','tg_updates'))
 order by 1;
