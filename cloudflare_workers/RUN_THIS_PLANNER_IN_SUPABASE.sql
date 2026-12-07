-- ============================================================================
-- RUN_THIS_PLANNER_IN_SUPABASE.sql — the Caspier Konkur study planner («برنامه‌ریز کنکور»): platform /api/planner/* and the bot.
--
-- OPTIONAL. Paste this WHOLE file into Supabase -> SQL Editor -> New query -> Run.
-- Run it AFTER RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql (rows are keyed by public.users.id),
-- then run RUN_THIS_SECURITY2_IN_SUPABASE.sql again (it is idempotent; the student_ prefix is already covered there).
-- NEVER re-run RUN_THIS_IN_SUPABASE.sql for this.
--
--  * ADDITIVE ONLY: one new table (student_study_plans) and new functions student_plan_*. Nothing existing is changed.
--  * Before this file is run the planner still works: the plan is built from the student's real learning data with the
--    settings the study coach keeps (or defaults); only the student's own settings, ticks and «missed day» marks are not saved.
--  * Idempotent: safe to run again (create … if not exists, create or replace).
--  * Deny by default: RLS on, a RESTRICTIVE deny-all policy for anon / authenticated, all grants revoked; SECURITY DEFINER
--    functions with a pinned search_path, executable by service_role ONLY (what the Workers use).
--  * The row holds only plan settings (exam date, daily minutes, days off, Pomodoro length), the last 21 days of ticked
--    blocks and «missed day» marks. No question text, no chat, no personal data.
-- ============================================================================

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'Caspier planner: public.users was not found. Run RUN_THIS_PLATFORM_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.student_study_plans') is not null and not exists (
       select 1 from information_schema.columns where table_schema = 'public' and table_name = 'student_study_plans' and column_name = 'data') then
    raise exception 'Caspier planner preflight: a table public.student_study_plans already exists and is not the planner table. Nothing was changed.';
  end if;
end $$;

-- ------------------------------------------------------------------ table --
create table if not exists public.student_study_plans (
  user_id    uuid primary key references public.users(id) on delete cascade,
  version    int not null default 0,
  data       jsonb not null default '{}'::jsonb,             -- {on, exam, mins, off, pomo, start, skips, done}
  updated_at timestamptz not null default now(),
  constraint student_study_plans_size check (pg_column_size(data) <= 16384)
);

alter table public.student_study_plans enable row level security;
do $$
declare v_roles text := '';
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then v_roles := 'anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    v_roles := v_roles || case when v_roles = '' then '' else ', ' end || 'authenticated';
  end if;
  if v_roles <> '' then
    execute 'drop policy if exists caspier_deny_client_roles on public.student_study_plans';
    execute format('create policy caspier_deny_client_roles on public.student_study_plans as restrictive for all to %s using (false) with check (false)', v_roles);
    execute format('revoke all on table public.student_study_plans from %s', v_roles);
  end if;
end $$;

-- ------------------------------------------------------------------ functions --
-- p = {user_id} -> {found, version, data}
create or replace function public.student_plan_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_user uuid; r public.student_study_plans%rowtype;
begin
  begin v_user := (p->>'user_id')::uuid; exception when others then return jsonb_build_object('found', false, 'version', 0, 'data', '{}'::jsonb); end;
  select * into r from public.student_study_plans where user_id = v_user;
  if not found then return jsonb_build_object('found', false, 'version', 0, 'data', '{}'::jsonb); end if;
  return jsonb_build_object('found', true, 'version', r.version, 'data', r.data);
end $$;

-- p = {user_id, data, expected_version} -> {ok, version} | {ok:false, reason: bad_request|too_large|not_found|conflict}
-- optimistic concurrency: the write wins only when the stored version is still expected_version (0 = no row yet)
create or replace function public.student_plan_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid; v_exp int; v_ver int;
begin
  begin v_user := (p->>'user_id')::uuid; v_exp := coalesce((p->>'expected_version')::int, 0);
  exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  if v_user is null or coalesce(jsonb_typeof(p->'data'), '') <> 'object' then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  if pg_column_size(p->'data') > 16384 then return jsonb_build_object('ok', false, 'reason', 'too_large'); end if;
  if not exists (select 1 from public.users where id = v_user) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_exp = 0 then
    insert into public.student_study_plans (user_id, version, data, updated_at) values (v_user, 1, p->'data', now())
    on conflict (user_id) do nothing returning version into v_ver;
  else
    update public.student_study_plans set data = p->'data', version = version + 1, updated_at = now()
     where user_id = v_user and version = v_exp returning version into v_ver;
  end if;
  if v_ver is null then return jsonb_build_object('ok', false, 'reason', 'conflict'); end if;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- ------------------------------------------------------------------ grants (service_role only) --
do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'student\_plan\_%' loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
