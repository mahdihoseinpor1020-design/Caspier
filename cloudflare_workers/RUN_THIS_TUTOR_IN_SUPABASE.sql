-- ============================================================================
-- RUN_THIS_TUTOR_IN_SUPABASE.sql — the Caspier AI tutor & study counselor (platform /api/tutor/* and the bot's tutor mode).
--
-- Paste this WHOLE file into Supabase -> SQL Editor -> New query -> Run.
-- Run it AFTER RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql (rows are keyed by public.users.id).
-- NEVER re-run RUN_THIS_IN_SUPABASE.sql for this.
--
--  * ADDITIVE ONLY: four new tables (tutor_profiles, tutor_mistakes, tutor_lessons, tutor_flags) and new functions tutor_*.
--    Nothing existing is changed. Before this file is run, every tutor feature still works (nothing is saved).
--  * Idempotent: safe to run again (create … if not exists, create or replace).
--  * Same rules as the platform: RLS on with NO policies (deny all), SECURITY DEFINER, pinned search_path,
--    executable by service_role ONLY.
--  * tutor_flags holds ONLY a day and a count of crisis replies (no user, no text). "Day" = the Tehran calendar day.
--  * tutor_lessons holds summaries / flashcards written in Caspier's own words (never textbook text), cached per lesson.
-- ============================================================================

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'Caspier tutor: public.users was not found. Run RUN_THIS_PLATFORM_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.learn_state') is null then
    raise exception 'Caspier tutor: public.learn_state was not found. Run RUN_THIS_LEARNING_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.tutor_profiles') is not null and not exists (
       select 1 from information_schema.columns where table_schema = 'public' and table_name = 'tutor_profiles' and column_name = 'data') then
    raise exception 'Caspier tutor preflight: a table public.tutor_profiles already exists and is not the tutor table. Nothing was changed.';
  end if;
end $$;

-- ------------------------------------------------------------------ tables --
create table if not exists public.tutor_profiles (
  user_id    uuid primary key references public.users(id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,              -- daily minutes, days off, subjects, placement, this week's plan
  updated_at timestamptz not null default now(),
  constraint tutor_profiles_size check (pg_column_size(data) <= 32768)
);

create table if not exists public.tutor_mistakes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.users(id) on delete cascade,
  topic      text not null default '' check (length(topic) <= 80),
  concept    text not null default '' check (length(concept) <= 80),
  note       text not null check (length(note) between 1 and 400),
  source     text not null default 'chat' check (source in ('chat', 'photo', 'practice', 'bot')),
  resolved   boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists tutor_mistakes_user_idx on public.tutor_mistakes (user_id, created_at desc);

create table if not exists public.tutor_lessons (
  lesson_key text not null check (length(lesson_key) between 1 and 40),
  kind       text not null check (kind in ('summary', 'cards')),
  body       jsonb not null,
  cite       text check (length(cite) <= 240),
  created_at timestamptz not null default now(),
  primary key (lesson_key, kind),
  constraint tutor_lessons_size check (pg_column_size(body) <= 16384)
);

create table if not exists public.tutor_flags (
  day date primary key,
  n   int not null default 0
);

alter table public.tutor_profiles enable row level security;
alter table public.tutor_mistakes enable row level security;
alter table public.tutor_lessons  enable row level security;
alter table public.tutor_flags    enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.tutor_profiles, public.tutor_mistakes, public.tutor_lessons, public.tutor_flags from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.tutor_profiles, public.tutor_mistakes, public.tutor_lessons, public.tutor_flags from authenticated; end if;
end $$;

-- ------------------------------------------------------------------ functions --
create or replace function public.tutor_today() returns date
language sql stable set search_path = public, pg_temp
as $$ select (now() at time zone 'Asia/Tehran')::date $$;

-- p = {} -> {ready:true}  (the platform asks this to know the file was run)
create or replace function public.tutor_status(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select jsonb_build_object('ready', true) $$;

-- p = {user_id} -> {found, data}
create or replace function public.tutor_profile_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_data jsonb;
begin
  select data into v_data from public.tutor_profiles where user_id = (p->>'user_id')::uuid;
  if not found then return jsonb_build_object('found', false, 'data', '{}'::jsonb); end if;
  return jsonb_build_object('found', true, 'data', v_data);
exception when invalid_text_representation then return jsonb_build_object('found', false, 'data', '{}'::jsonb);
end $$;

-- p = {user_id, data} -> {ok}
create or replace function public.tutor_profile_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid;
begin
  begin v_user := (p->>'user_id')::uuid; exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  if v_user is null or coalesce(jsonb_typeof(p->'data'), '') <> 'object' then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  if pg_column_size(p->'data') > 32768 then return jsonb_build_object('ok', false, 'reason', 'too_large'); end if;
  if not exists (select 1 from public.users where id = v_user) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  insert into public.tutor_profiles (user_id, data, updated_at) values (v_user, p->'data', now())
  on conflict (user_id) do update set data = excluded.data, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

-- p = {user_id, topic, concept, note, source} -> {ok, id}   (at most 200 notes per student: the oldest go)
create or replace function public.tutor_mistake_add(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid; v_id uuid; v_note text := left(btrim(coalesce(p->>'note', '')), 400); v_src text := coalesce(p->>'source', 'chat');
begin
  begin v_user := (p->>'user_id')::uuid; exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  if v_user is null or v_note = '' then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  if v_src not in ('chat', 'photo', 'practice', 'bot') then v_src := 'chat'; end if;
  if not exists (select 1 from public.users where id = v_user) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  insert into public.tutor_mistakes (user_id, topic, concept, note, source)
  values (v_user, left(coalesce(p->>'topic', ''), 80), left(coalesce(p->>'concept', ''), 80), v_note, v_src) returning id into v_id;
  delete from public.tutor_mistakes where id in (
    select id from public.tutor_mistakes where user_id = v_user order by created_at desc offset 200);
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- p = {user_id, limit} -> [{id, topic, concept, note, source, resolved, created_at}]  (open ones first, newest first)
create or replace function public.tutor_mistake_list(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_user uuid; v_lim int := least(200, greatest(1, coalesce((p->>'limit')::int, 50)));
begin
  begin v_user := (p->>'user_id')::uuid; exception when others then return '[]'::jsonb; end;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'topic', topic, 'concept', concept, 'note', note, 'source', source,
      'resolved', resolved, 'created_at', created_at) order by resolved, created_at desc)
    from (select * from public.tutor_mistakes where user_id = v_user order by resolved, created_at desc limit v_lim) m), '[]'::jsonb);
end $$;

-- p = {user_id, id} -> {ok}   (only the student's own note)
create or replace function public.tutor_mistake_resolve(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_n int;
begin
  update public.tutor_mistakes set resolved = true where id = (p->>'id')::uuid and user_id = (p->>'user_id')::uuid;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', v_n = 1);
exception when invalid_text_representation then return jsonb_build_object('ok', false);
end $$;

-- p = {lesson_key, kind} -> {found, body, cite}
create or replace function public.tutor_lesson_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare r public.tutor_lessons%rowtype;
begin
  select * into r from public.tutor_lessons where lesson_key = p->>'lesson_key' and kind = p->>'kind';
  if not found then return jsonb_build_object('found', false); end if;
  return jsonb_build_object('found', true, 'body', r.body, 'cite', r.cite, 'created_at', r.created_at);
end $$;

-- p = {lesson_key, kind, body, cite} -> {ok}   (first writer wins: a cached lesson is never overwritten by a racing request)
create or replace function public.tutor_lesson_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if coalesce(p->>'kind', '') not in ('summary', 'cards') or length(coalesce(p->>'lesson_key', '')) not between 1 and 40
     or coalesce(jsonb_typeof(p->'body'), '') not in ('object', 'array') or pg_column_size(p->'body') > 16384 then
    return jsonb_build_object('ok', false, 'reason', 'bad_request');
  end if;
  insert into public.tutor_lessons (lesson_key, kind, body, cite) values (p->>'lesson_key', p->>'kind', p->'body', left(p->>'cite', 240))
  on conflict (lesson_key, kind) do nothing;
  return jsonb_build_object('ok', true);
end $$;

-- p = {} -> {ok}   one more crisis reply today (day + count only)
create or replace function public.tutor_flag_add(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$
  insert into public.tutor_flags (day, n) values (public.tutor_today(), 1)
  on conflict (day) do update set n = public.tutor_flags.n + 1
  returning jsonb_build_object('ok', true)
$$;

-- p = {days} -> [{day, n}]  newest first (admins only, checked by the caller)
create or replace function public.tutor_flag_counts(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object('day', day, 'n', n) order by day desc), '[]'::jsonb)
    from public.tutor_flags where day > public.tutor_today() - least(180, greatest(1, coalesce((p->>'days')::int, 30)))
$$;

-- ------------------------------------------------------------------ grants (service_role only) --
do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'tutor\_%' loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
