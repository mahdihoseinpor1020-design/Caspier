-- =====================================================================================================================
--  کاسپیر — exams & analytics (mock Konkur pool, school finals history, adaptive question ratings, weekly report)
--  Run ONCE in Supabase → SQL Editor, AFTER RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql.
--  Idempotent (safe to run again). Only ADDS tables and functions; changes nothing that exists.
--  Every table: row level security ON and no policy (anon / authenticated read and write nothing). Every function:
--  security definer, execute granted to service_role only (the Workers use the service key). Until this file is run the
--  Workers keep working: no تراز / rank band, difficulty buckets instead of calibrated ratings, no weekly report.
-- =====================================================================================================================

do $$ begin
  if to_regclass('public.learn_questions') is null or to_regclass('public.learn_state') is null or to_regclass('public.tg_links') is null then
    raise exception 'Run RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql first.';
  end if;
end $$;

-- ------------------------------------------------------------------ tables --
create table if not exists public.exam_item_stats (                    -- calibrated difficulty (Elo / 1PL-IRT) of each bank question
  question_id uuid primary key references public.learn_questions(id) on delete cascade,
  rating      real not null check (rating between 600 and 2400),
  n           int  not null default 0 check (n >= 0),
  updated_at  timestamptz not null default now()
);

create table if not exists public.exam_mocks (                         -- one finished mock Konkur (the pool behind «تراز تخمینی کاسپیر»)
  id         uuid primary key,
  user_id    uuid not null references public.users(id) on delete cascade,
  size       text not null check (size in ('full', 'mini')),
  weighted   real not null check (weighted between -34 and 100),
  subjects   jsonb not null default '{}'::jsonb check (jsonb_typeof(subjects) = 'object'),
  taraz      int,
  summary    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint exam_mocks_summary_small check (pg_column_size(summary) <= 16384)
);
create index if not exists exam_mocks_user_idx on public.exam_mocks (user_id, created_at desc);
create index if not exists exam_mocks_age_idx on public.exam_mocks (created_at desc);

create table if not exists public.exam_finals (                        -- one graded school-final mock (estimate)
  id         uuid primary key,
  user_id    uuid not null references public.users(id) on delete cascade,
  book       text not null check (book ~ '^[0-9]{6}$'),
  term       text not null check (term in ('first', 'final')),
  score20    real not null check (score20 between 0 and 20),
  result     jsonb not null,
  created_at timestamptz not null default now(),
  constraint exam_finals_result_small check (pg_column_size(result) <= 131072)
);
create index if not exists exam_finals_user_idx on public.exam_finals (user_id, created_at desc);

create table if not exists public.exam_weekly_prefs (                  -- the weekly Telegram report is on unless the student turned it off
  tg_id      bigint primary key references public.tg_links(tg_id) on delete cascade,
  off        boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.exam_weekly_log (                    -- one row per student per week: claimed → sent / skipped / failed
  tg_id       bigint not null references public.tg_links(tg_id) on delete cascade,
  week        text   not null check (week ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  status      text   not null default 'claimed' check (status in ('claimed', 'sent', 'skipped', 'failed')),
  claim_id    uuid,
  claim_until timestamptz,
  tries       int not null default 0,
  updated_at  timestamptz not null default now(),
  primary key (tg_id, week)
);
create index if not exists exam_weekly_log_week_idx on public.exam_weekly_log (week, status);

alter table public.exam_item_stats   enable row level security;
alter table public.exam_mocks        enable row level security;
alter table public.exam_finals       enable row level security;
alter table public.exam_weekly_prefs enable row level security;
alter table public.exam_weekly_log   enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.exam_item_stats, public.exam_mocks, public.exam_finals, public.exam_weekly_prefs, public.exam_weekly_log from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.exam_item_stats, public.exam_mocks, public.exam_finals, public.exam_weekly_prefs, public.exam_weekly_log from authenticated; end if;
end $$;

-- ------------------------------------------------------------------ readiness --
create or replace function public.exam_status(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select jsonb_build_object('ready', true, 'version', 1,
  'items', (select count(*) from public.exam_item_stats), 'mocks', (select count(*) from public.exam_mocks)) $$;

-- ------------------------------------------------------------------ adaptive: question ratings --
create or replace function public.exam_default_rating(d text) returns real
language sql immutable set search_path = public, pg_temp
as $$ select (case d when 'easy' then 1350 when 'hard' then 1650 else 1500 end)::real $$;

-- p = {ids:[uuid…]}  ->  [{id, rating, n}]  (uncalibrated questions get the rating of their difficulty)
create or replace function public.exam_item_ratings(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_ids uuid[];
begin
  begin select coalesce(array_agg(x::uuid), '{}') into v_ids from (select jsonb_array_elements_text(coalesce(p->'ids', '[]'::jsonb)) x limit 120) t;
  exception when others then return '[]'::jsonb; end;
  return coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'rating', round(coalesce(s.rating, public.exam_default_rating(q.difficulty))::numeric, 1), 'n', coalesce(s.n, 0)))
    from public.learn_questions q left join public.exam_item_stats s on s.question_id = q.id where q.id = any(v_ids)), '[]'::jsonb);
end $$;

-- p = {items:[{id, correct, theta}]}  ->  {ok, updated}
-- Elo step for the QUESTION: answered right by a weaker student → it is easier than its rating (rating goes down), and so on.
create or replace function public.exam_item_update(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare it jsonb; v_id uuid; v_theta real; v_y real; v_b real; v_n int; v_p real; v_k real; v_c int := 0;
begin
  for it in select * from jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) limit 80 loop
    begin
      v_id := (it->>'id')::uuid; v_theta := least(2400, greatest(600, coalesce((it->>'theta')::real, 1500)));
      v_y := case when coalesce((it->>'correct')::boolean, false) then 1 else 0 end;
    exception when others then continue; end;
    select coalesce(s.rating, public.exam_default_rating(q.difficulty)), coalesce(s.n, 0) into v_b, v_n
      from public.learn_questions q left join public.exam_item_stats s on s.question_id = q.id where q.id = v_id;
    if not found then continue; end if;
    v_p := 1 / (1 + power(10, (v_b - v_theta) / 400.0));
    v_k := greatest(8, 48 / sqrt(1 + v_n / 5.0));
    insert into public.exam_item_stats (question_id, rating, n, updated_at)
    values (v_id, least(2400, greatest(600, v_b - v_k * (v_y - v_p))), v_n + 1, now())
    on conflict (question_id) do update set rating = excluded.rating, n = excluded.n, updated_at = now();
    v_c := v_c + 1;
  end loop;
  return jsonb_build_object('ok', true, 'updated', v_c);
end $$;

-- p = {user_id, topic_ids:[preferred order], target, concept?, recent_days?}
--  -> {ok, serve_id, question (NO answer), pool, calibrated} | {ok:false, reason}
-- Like learn_pick, but among the not-recently-seen questions of the best topic it takes the one whose calibrated rating is
-- closest to the target (the student's ability − 150 ≈ a 70% chance), preferring a concept that is due for review.
create or replace function public.exam_pick_adaptive(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid; v_topics text[]; v_target real; v_concept text := nullif(p->>'concept', '');
        v_days int := least(60, greatest(0, coalesce((p->>'recent_days')::int, 14))); q public.learn_questions%rowtype; v_sid uuid; v_pool int;
begin
  begin v_user := (p->>'user_id')::uuid; v_target := coalesce((p->>'target')::real, 1500);
  exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  select coalesce(array_agg(x), '{}') into v_topics from jsonb_array_elements_text(coalesce(p->'topic_ids', '[]'::jsonb)) x;
  if v_user is null or cardinality(v_topics) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  select c.* into q from public.learn_questions c
   left join public.exam_item_stats st on st.question_id = c.id
   left join lateral (select max(s.served_at) as last_at from public.learn_served s where s.user_id = v_user and s.question_id = c.id) ls on true
   where c.validated and c.topic_id = any(v_topics)
   order by (ls.last_at is not null and ls.last_at > now() - make_interval(days => v_days)),
            array_position(v_topics, c.topic_id),
            (v_concept is not null and c.concept = v_concept) desc,
            abs(coalesce(st.rating, public.exam_default_rating(c.difficulty)) - v_target),
            ls.last_at nulls first, random()
   limit 1;
  if not found then return jsonb_build_object('ok', false, 'reason', 'empty'); end if;
  insert into public.learn_served (user_id, question_id) values (v_user, q.id) returning id into v_sid;
  update public.learn_questions set served_count = served_count + 1 where id = q.id;
  select count(*) into v_pool from public.learn_questions where validated and topic_id = q.topic_id;
  return jsonb_build_object('ok', true, 'serve_id', v_sid, 'question', public.learn_q_public(q), 'pool', v_pool, 'calibrated', true);
end $$;

-- ------------------------------------------------------------------ mock Konkur pool --
-- p = {user_id, weighted}  ->  {n, subjects:{subject:{n, mean, sd}}, below}
-- The pool: every OTHER student's latest mock in the last 180 days (one per student, so nobody weighs more than once).
create or replace function public.exam_mock_pool(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_user uuid; v_w real; v_out jsonb;
begin
  begin v_user := (p->>'user_id')::uuid; v_w := coalesce((p->>'weighted')::real, 0);
  exception when others then return jsonb_build_object('n', 0); end;
  with latest as (
    select distinct on (m.user_id) m.user_id, m.weighted, m.subjects from public.exam_mocks m
     where m.created_at > now() - interval '180 days' and m.user_id is distinct from v_user
     order by m.user_id, m.created_at desc),
  subj as (
    select e.key as subject, count(*) as n, avg((e.value)::text::real) as mean, coalesce(stddev_pop((e.value)::text::real), 0) as sd
      from latest l, jsonb_each(l.subjects) e where jsonb_typeof(e.value) = 'number' group by e.key)
  select jsonb_build_object('n', (select count(*) from latest), 'below', (select count(*) from latest where weighted < v_w),
    'subjects', coalesce((select jsonb_object_agg(subject, jsonb_build_object('n', n, 'mean', round(mean::numeric, 2), 'sd', round(sd::numeric, 2))) from subj), '{}'::jsonb))
    into v_out;
  return v_out;
end $$;

-- p = {id, user_id, size, weighted, subjects, taraz, summary}  ->  {ok, dup}
create or replace function public.exam_mock_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_n int;
begin
  insert into public.exam_mocks (id, user_id, size, weighted, subjects, taraz, summary)
  values ((p->>'id')::uuid, (p->>'user_id')::uuid, case when p->>'size' = 'mini' then 'mini' else 'full' end,
          least(100, greatest(-34, coalesce((p->>'weighted')::real, 0))),
          case when jsonb_typeof(p->'subjects') = 'object' then p->'subjects' else '{}'::jsonb end,
          nullif(p->>'taraz', '')::int, case when jsonb_typeof(p->'summary') = 'object' then p->'summary' else '{}'::jsonb end)
  on conflict (id) do nothing;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'dup', v_n = 0);
exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request');
end $$;

-- p = {user_id, limit}  ->  [{id, size, weighted, taraz, summary, created_at}] newest first
create or replace function public.exam_mock_list(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'size', m.size, 'weighted', m.weighted, 'taraz', m.taraz, 'subjects', m.subjects,
  'summary', m.summary, 'created_at', m.created_at) order by m.created_at desc), '[]'::jsonb)
  from (select * from public.exam_mocks where user_id = (p->>'user_id')::uuid order by created_at desc
        limit least(50, greatest(1, coalesce((p->>'limit')::int, 10)))) m $$;

-- ------------------------------------------------------------------ school finals --
create or replace function public.exam_final_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_n int;
begin
  insert into public.exam_finals (id, user_id, book, term, score20, result)
  values ((p->>'id')::uuid, (p->>'user_id')::uuid, p->>'book', case when p->>'term' = 'final' then 'final' else 'first' end,
          least(20, greatest(0, coalesce((p->>'score20')::real, 0))), coalesce(p->'result', '{}'::jsonb))
  on conflict (id) do nothing;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'dup', v_n = 0);
exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request');
end $$;

create or replace function public.exam_final_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare f public.exam_finals%rowtype;
begin
  begin select * into f from public.exam_finals where id = (p->>'id')::uuid and user_id = (p->>'user_id')::uuid;
  exception when others then return jsonb_build_object('found', false); end;
  if not found then return jsonb_build_object('found', false); end if;
  return jsonb_build_object('found', true, 'result', f.result);
end $$;

create or replace function public.exam_final_list(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'book', f.book, 'term', f.term, 'score20', f.score20, 'created_at', f.created_at)
  order by f.created_at desc), '[]'::jsonb)
  from (select * from public.exam_finals where user_id = (p->>'user_id')::uuid order by created_at desc
        limit least(50, greatest(1, coalesce((p->>'limit')::int, 10)))) f $$;

-- ------------------------------------------------------------------ weekly Telegram report (opt-out) --
-- p = {tg_id, off?}  ->  {off, linked}   (off given: saves it; a Telegram id without a platform link cannot get reports anyway)
create or replace function public.exam_weekly_pref(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_tg bigint; v_off boolean;
begin
  begin v_tg := (p->>'tg_id')::bigint; exception when others then return jsonb_build_object('off', false, 'linked', false); end;
  if not exists (select 1 from public.tg_links where tg_id = v_tg) then return jsonb_build_object('off', false, 'linked', false); end if;
  if p ? 'off' and jsonb_typeof(p->'off') = 'boolean' then
    insert into public.exam_weekly_prefs (tg_id, off, updated_at) values (v_tg, (p->>'off')::boolean, now())
    on conflict (tg_id) do update set off = excluded.off, updated_at = now();
  end if;
  select off into v_off from public.exam_weekly_prefs where tg_id = v_tg;
  return jsonb_build_object('off', coalesce(v_off, false), 'linked', true);
end $$;

-- p = {week, limit, lease_sec}  ->  {claim_id, rows:[{tg_id, member, learn}]}
-- Students with a platform link, learning activity in the last 14 days, the report not turned off, not blocked, not already
-- handled this week, and not getting the study coach's own Friday report (coach_profiles enabled). A failed send is retried
-- (at most 3 tries); an unfinished claim is taken again after its lease.
create or replace function public.exam_weekly_claim(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_claim uuid := gen_random_uuid(); v_week text := p->>'week'; v_lim int := least(30, greatest(1, coalesce((p->>'limit')::int, 8)));
        v_lease int := least(1800, greatest(60, coalesce((p->>'lease_sec')::int, 300))); v_coach bigint[] := '{}'; v_rows jsonb;
begin
  if v_week is null or v_week !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return jsonb_build_object('claim_id', null, 'rows', '[]'::jsonb); end if;
  if to_regclass('public.coach_profiles') is not null then
    execute 'select coalesce(array_agg(tg_id::bigint), ''{}'') from public.coach_profiles where enabled and not stopped' into v_coach;
  end if;
  insert into public.exam_weekly_log (tg_id, week, status, claim_id, claim_until, tries, updated_at)
  select l.tg_id, v_week, 'claimed', v_claim, now() + make_interval(secs => v_lease), 0, now()
    from public.tg_links l join public.learn_state s on s.user_id = l.user_id
   where not l.blocked and s.updated_at > now() - interval '14 days'
     and not exists (select 1 from public.exam_weekly_prefs w where w.tg_id = l.tg_id and w.off)
     and not exists (select 1 from public.exam_weekly_log g where g.tg_id = l.tg_id and g.week = v_week)
     and not (l.tg_id = any(v_coach))
   order by s.updated_at desc
   limit v_lim
  on conflict do nothing;
  update public.exam_weekly_log g set claim_id = v_claim, claim_until = now() + make_interval(secs => v_lease), status = 'claimed', updated_at = now()
   where (g.tg_id, g.week) in (select g2.tg_id, g2.week from public.exam_weekly_log g2
                                where g2.week = v_week and g2.claim_id is distinct from v_claim and g2.tries < 3
                                  and ((g2.status = 'claimed' and g2.claim_until < now()) or (g2.status = 'failed' and g2.claim_until < now()))
                                limit greatest(0, v_lim - (select count(*) from public.exam_weekly_log where claim_id = v_claim))
                                for update skip locked);
  select coalesce(jsonb_agg(jsonb_build_object(
      'tg_id', g.tg_id::text, 'week', g.week, 'claim_id', v_claim,
      'member', (select jsonb_build_object('status', m.status, 'app_access_granted', to_jsonb(m)->'app_access_granted', 'screening_stage', to_jsonb(m)->'screening_stage',
                        'first_name', m.first_name) from public.casper_members m where m.telegram_user_id::text = g.tg_id::text limit 1),
      'learn', (select jsonb_build_object('subject', s.data->'subject', 'examDateISO', s.data->'examDateISO', 'streak', s.data->'streak',
                        'attempts', s.data->'attempts', 'correct', s.data->'correct', 'studyMinutes', s.data->'studyMinutes', 'studySec', s.data->'studySec',
                        'mastery', s.data->'mastery', 'exams', s.data->'exams', 'stats', s.data->'stats', 'ability', jsonb_build_object('all', s.data->'ability'->'all'),
                        'lastDay', s.data->'lastDay')
                  from public.tg_links l join public.learn_state s on s.user_id = l.user_id where l.tg_id = g.tg_id)
    )), '[]'::jsonb) into v_rows
    from public.exam_weekly_log g where g.claim_id = v_claim;
  return jsonb_build_object('claim_id', v_claim, 'rows', v_rows);
end $$;

-- p = {items:[{tg_id, week, claim_id, status:'sent'|'skipped'|'failed'}]}  ->  {ok, updated}   (only the holder of the claim writes)
create or replace function public.exam_weekly_commit(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare it jsonb; v_n int := 0; v_c int; v_st text;
begin
  for it in select * from jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) limit 60 loop
    v_st := case it->>'status' when 'sent' then 'sent' when 'skipped' then 'skipped' else 'failed' end;
    begin
      update public.exam_weekly_log set status = v_st, tries = tries + 1, updated_at = now(), claim_id = null,
             claim_until = case when v_st = 'failed' then now() + interval '30 minutes' else null end
       where tg_id = (it->>'tg_id')::bigint and week = it->>'week' and claim_id = (it->>'claim_id')::uuid;
      get diagnostics v_c = row_count; v_n := v_n + v_c;
    exception when others then null; end;
  end loop;
  return jsonb_build_object('ok', true, 'updated', v_n);
end $$;

create or replace function public.exam_purge(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare n int;
begin
  delete from public.exam_weekly_log where updated_at < now() - interval '60 days';
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'weekly_log', n);
end $$;

-- ------------------------------------------------------------------ grants (service_role only) --
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'exam\_%' loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;
