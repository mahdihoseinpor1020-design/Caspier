-- =====================================================================================================================
--  کاسپیر — Bank Pro: the teaching layer of each bank question (step-by-step solution, traps of the wrong options,
--  skills, related concepts, time target, textbook chapter, quality-gate record).
--  Run ONCE in Supabase → SQL Editor, AFTER RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql.
--  Idempotent (safe to run again). Only ADDS one table and three functions; changes nothing that exists.
--  Row level security ON with no policy (anon / authenticated read and write nothing); every function is security definer,
--  pinned search_path, execute granted to service_role ONLY (the Workers use the service key).
--  Until this file is run the Workers keep working: the steps also ride inside learn_questions.explanation («گام ۱: …»).
-- =====================================================================================================================

do $$ begin
  if to_regclass('public.learn_questions') is null then
    raise exception 'Run RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql first.';
  end if;
end $$;

-- ------------------------------------------------------------------ table --
create table if not exists public.learn_question_pro (                 -- keyed by the question's stem_hash (stable across re-inserts)
  stem_hash     text primary key check (stem_hash ~ '^[0-9a-f]{64}$'),
  steps         jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) <= 8),
  traps         jsonb not null default '[]'::jsonb check (jsonb_typeof(traps) = 'array' and jsonb_array_length(traps) <= 3),
  skills        text[] not null default '{}' check (cardinality(skills) <= 3),
  concepts      text[] not null default '{}' check (cardinality(concepts) <= 3),
  time_target_s int check (time_target_s is null or time_target_s between 20 and 240),
  chapter_ref   text check (chapter_ref is null or length(chapter_ref) <= 240),
  quality       jsonb not null default '{}'::jsonb check (jsonb_typeof(quality) = 'object'),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint learn_question_pro_small check (pg_column_size(steps) + pg_column_size(traps) + pg_column_size(quality) <= 16384)
);

alter table public.learn_question_pro enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on public.learn_question_pro from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on public.learn_question_pro from authenticated'; end if;
end $$;

-- ------------------------------------------------------------------ functions --
-- learn_pro_put({items:[{stem_hash, steps, traps, skills, concepts, time_target_s, chapter_ref, quality}]}) -> {ok, stored}
-- Only rows whose stem_hash is already a bank question are stored (no orphans). At most 20 per call.
create or replace function public.learn_pro_put(items jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare it jsonb; n int := 0;
begin
  if jsonb_typeof(items) <> 'array' then return jsonb_build_object('ok', false, 'error', 'bad_items'); end if;
  for it in select value from jsonb_array_elements(items) limit 20 loop
    continue when coalesce(it->>'stem_hash', '') !~ '^[0-9a-f]{64}$';
    continue when not exists (select 1 from public.learn_questions q where q.stem_hash = it->>'stem_hash');
    insert into public.learn_question_pro as p (stem_hash, steps, traps, skills, concepts, time_target_s, chapter_ref, quality)
    values (it->>'stem_hash',
            case when jsonb_typeof(it->'steps') = 'array' and jsonb_array_length(it->'steps') <= 8 then it->'steps' else '[]'::jsonb end,
            case when jsonb_typeof(it->'traps') = 'array' and jsonb_array_length(it->'traps') <= 3 then it->'traps' else '[]'::jsonb end,
            coalesce((select array_agg(left(x, 40)) from (select jsonb_array_elements_text(case when jsonb_typeof(it->'skills') = 'array' then it->'skills' else '[]'::jsonb end) x limit 3) s), '{}'),
            coalesce((select array_agg(left(x, 40)) from (select jsonb_array_elements_text(case when jsonb_typeof(it->'concepts') = 'array' then it->'concepts' else '[]'::jsonb end) x limit 3) s), '{}'),
            case when (it->>'time_target_s') ~ '^\d{1,3}$' and (it->>'time_target_s')::int between 20 and 240 then (it->>'time_target_s')::int end,
            left(it->>'chapter_ref', 240),
            case when jsonb_typeof(it->'quality') = 'object' then it->'quality' else '{}'::jsonb end)
    on conflict (stem_hash) do update set steps = excluded.steps, traps = excluded.traps, skills = excluded.skills, concepts = excluded.concepts,
      time_target_s = excluded.time_target_s, chapter_ref = excluded.chapter_ref, quality = excluded.quality, updated_at = now();
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'stored', n);
end $$;

-- learn_pro_get(ids uuid[]) -> one row per bank question (by id) that has a pro row. At most 60 ids.
create or replace function public.learn_pro_get(ids uuid[])
returns table (id uuid, steps jsonb, traps jsonb, skills text[], concepts text[], time_target_s int, chapter_ref text)
language sql stable security definer set search_path = public, pg_temp
as $$
  select q.id, p.steps, p.traps, p.skills, p.concepts, p.time_target_s, p.chapter_ref
  from public.learn_questions q join public.learn_question_pro p on p.stem_hash = q.stem_hash
  where q.id = any (ids[1:60]);
$$;

-- learn_pro_status() -> {ready, rows}
create or replace function public.learn_pro_status()
returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select jsonb_build_object('ready', true, 'rows', (select count(*) from public.learn_question_pro)); $$;

-- ------------------------------------------------------------------ grants: service_role only --
revoke all on function public.learn_pro_put(jsonb) from public;
revoke all on function public.learn_pro_get(uuid[]) from public;
revoke all on function public.learn_pro_status() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.learn_pro_put(jsonb), public.learn_pro_get(uuid[]), public.learn_pro_status() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.learn_pro_put(jsonb), public.learn_pro_get(uuid[]), public.learn_pro_status() from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.learn_pro_put(jsonb), public.learn_pro_get(uuid[]), public.learn_pro_status() to service_role';
  end if;
end $$;
