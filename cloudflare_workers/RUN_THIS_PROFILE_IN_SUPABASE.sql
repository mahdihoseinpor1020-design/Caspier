-- =====================================================================================================================
-- Caspier — per-student profile («پروندهٔ من»), student memory and the nightly learning job
-- ---------------------------------------------------------------------------------------------------------------------
-- Run ONCE in Supabase → SQL Editor, AFTER RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql.
-- Safe to run again (every statement is idempotent). Adds only NEW objects:
--   tables    student_profile, student_memory, student_nightly_runs
--   functions student_profile_get, student_profile_put, student_profile_erase,
--             student_memory_add, student_memory_update, student_memory_delete, student_memory_clear,
--             student_nightly_claim, student_nightly_commit, student_nightly_stats
-- It changes no existing table. The platform and the bot work WITHOUT this file: grade/stream then live inside
-- learn_state.data.personal and the nightly job simply does nothing; with it they get the full profile, the memory list
-- and the nightly learning.
-- Privacy: every row references public.users(id) ON DELETE CASCADE, so deleting the account (/deleteme in the bot, «حذف حساب»
-- in the platform) removes the profile, every memory item and the learned model. The student can view, correct and delete
-- each memory item, or wipe the whole file, from «پروندهٔ من».
-- Free plan: a profile is a few KB; memory is capped at 60 short items per student; one run row per night (kept 120 days).
-- Every function is SECURITY DEFINER, callable by service_role only (the Workers); anon / authenticated get nothing,
-- and row level security is on for every table (no policies = no direct access through the public API).
-- =====================================================================================================================

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'Caspier profile: public.users was not found. Run RUN_THIS_PLATFORM_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.learn_state') is null or to_regclass('public.learn_attempts') is null then
    raise exception 'Caspier profile: the learning tables were not found. Run RUN_THIS_LEARNING_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.student_profile') is not null and not exists (
       select 1 from information_schema.columns where table_schema = 'public' and table_name = 'student_profile' and column_name = 'learned_night') then
    raise exception 'Caspier profile preflight: a table public.student_profile already exists and is not this one. Nothing was changed.';
  end if;
end $$;

create table if not exists public.student_profile (
  user_id        uuid primary key references public.users(id) on delete cascade,
  version        int         not null default 0,
  profile        jsonb       not null default '{}'::jsonb,       -- grade, stream, target, exam date, preferences (lmProfile)
  model          jsonb       not null default '{}'::jsonb,       -- what the nightly job learned (lmNightly)
  onboarded_at   timestamptz,
  learned_night  date,                                           -- the last Tehran night the job finished for this student
  claim_token    uuid,
  claimed_until  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint student_profile_size check (pg_column_size(profile) <= 8192 and pg_column_size(model) <= 65536)
);
create index if not exists student_profile_night_idx on public.student_profile (learned_night);

create table if not exists public.student_memory (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users(id) on delete cascade,
  kind        text not null default 'note' check (kind in ('goal', 'struggle', 'strength', 'pref', 'habit', 'note', 'fact')),
  text        text not null check (char_length(text) between 2 and 200),
  source      text not null default 'student' check (source in ('student', 'chat', 'nightly', 'coach', 'onboarding')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists student_memory_user_idx on public.student_memory (user_id, created_at desc);

create table if not exists public.student_nightly_runs (
  night        date primary key,                                 -- Tehran date of the window (02:00–05:00)
  started_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  finished_at  timestamptz,
  ticks        int    not null default 0,
  claimed      int    not null default 0,
  done         int    not null default 0,
  failed       int    not null default 0,
  ai_used      int    not null default 0,
  ai_skipped   int    not null default 0,
  retuned      int    not null default 0,
  conflicts    int    not null default 0,
  duration_ms  bigint not null default 0
);

alter table public.student_profile      enable row level security;
alter table public.student_memory       enable row level security;
alter table public.student_nightly_runs enable row level security;
revoke all on public.student_profile, public.student_memory, public.student_nightly_runs from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.student_profile, public.student_memory, public.student_nightly_runs from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.student_profile, public.student_memory, public.student_nightly_runs from authenticated; end if;
end $$;

-- internal: the memory list of one user, newest last (what «پروندهٔ من» shows)
create or replace function public.student_memory_json(v_user uuid, v_limit int default 60) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'text', m.text, 'source', m.source, 'at', m.created_at) order by m.created_at, m.id)
    from (select * from public.student_memory where user_id = v_user order by created_at desc, id desc limit greatest(1, least(v_limit, 60))) m), '[]'::jsonb) $$;

-- p = {user_id}  →  {found, version, profile, model, onboarded_at, learned_night, memory:[…]}
create or replace function public.student_profile_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare r public.student_profile%rowtype; v_user uuid := (p->>'user_id')::uuid;
begin
  select * into r from public.student_profile where user_id = v_user;
  return jsonb_build_object('found', found, 'version', coalesce(r.version, 0), 'profile', coalesce(r.profile, '{}'::jsonb), 'model', coalesce(r.model, '{}'::jsonb),
    'onboarded_at', r.onboarded_at, 'learned_night', r.learned_night, 'memory', public.student_memory_json(v_user, 60));
end $$;

-- p = {user_id, profile, expected_version}  →  {ok, version} | {ok:false, reason:'conflict'|'bad_profile'}  (optimistic, like learn_state_put)
create or replace function public.student_profile_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; v_ver int; v_prof jsonb := p->'profile';
begin
  if jsonb_typeof(v_prof) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad_profile'); end if;
  if not exists (select 1 from public.users where id = v_user) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  insert into public.student_profile (user_id) values (v_user) on conflict (user_id) do nothing;
  select version into v_ver from public.student_profile where user_id = v_user for update;
  if v_ver is distinct from coalesce((p->>'expected_version')::int, 0) then return jsonb_build_object('ok', false, 'reason', 'conflict', 'version', v_ver); end if;
  update public.student_profile set profile = v_prof, version = v_ver + 1, updated_at = now(),
         onboarded_at = case when onboarded_at is null and coalesce(v_prof->>'grade', '') <> '' and coalesce(v_prof->>'stream', '') <> '' then now() else onboarded_at end
   where user_id = v_user;
  return jsonb_build_object('ok', true, 'version', v_ver + 1);
end $$;

-- p = {user_id}: «همهٔ پرونده‌ام را پاک کن» — the profile, the learned model and every memory item (the account itself stays)
create or replace function public.student_profile_erase(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; a int; b int;
begin
  delete from public.student_memory where user_id = v_user;  get diagnostics a = row_count;
  delete from public.student_profile where user_id = v_user; get diagnostics b = row_count;
  return jsonb_build_object('ok', true, 'memory', a, 'profile', b);
end $$;

-- p = {user_id, kind, text, source}  →  {ok, id} | {ok, duplicate:true} | {ok:false, reason}
-- Keeps at most 60 items: when full, the oldest automatic item goes first, then the oldest of the student's own.
create or replace function public.student_memory_add(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; v_text text := btrim(regexp_replace(coalesce(p->>'text', ''), '\s+', ' ', 'g'));
        v_kind text := coalesce(nullif(p->>'kind', ''), 'note'); v_src text := coalesce(nullif(p->>'source', ''), 'student'); v_id uuid; v_n int;
begin
  if char_length(v_text) < 2 or char_length(v_text) > 200 then return jsonb_build_object('ok', false, 'reason', 'text'); end if;
  if v_kind not in ('goal', 'struggle', 'strength', 'pref', 'habit', 'note', 'fact') then v_kind := 'note'; end if;
  if v_src not in ('student', 'chat', 'nightly', 'coach', 'onboarding') then v_src := 'student'; end if;
  if not exists (select 1 from public.users where id = v_user) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if exists (select 1 from public.student_memory where user_id = v_user
              and regexp_replace(lower(text), '[\s‌.،,!?؟]+', '', 'g') = regexp_replace(lower(v_text), '[\s‌.،,!?؟]+', '', 'g')) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  insert into public.student_memory (user_id, kind, text, source) values (v_user, v_kind, v_text, v_src) returning id into v_id;
  select count(*) into v_n from public.student_memory where user_id = v_user;
  if v_n > 60 then
    delete from public.student_memory where id in (
      select id from public.student_memory where user_id = v_user and id <> v_id
       order by (source = 'student'), created_at limit v_n - 60);
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- p = {user_id, id, text, kind?}: the student corrects an item (it becomes the student's own)
create or replace function public.student_memory_update(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_text text := btrim(regexp_replace(coalesce(p->>'text', ''), '\s+', ' ', 'g')); n int;
begin
  if char_length(v_text) < 2 or char_length(v_text) > 200 then return jsonb_build_object('ok', false, 'reason', 'text'); end if;
  update public.student_memory set text = v_text, source = 'student', updated_at = now(),
         kind = case when p->>'kind' in ('goal', 'struggle', 'strength', 'pref', 'habit', 'note', 'fact') then p->>'kind' else kind end
   where id = (p->>'id')::uuid and user_id = (p->>'user_id')::uuid;
  get diagnostics n = row_count;
  return case when n = 1 then jsonb_build_object('ok', true) else jsonb_build_object('ok', false, 'reason', 'not_found') end;
end $$;

-- p = {user_id, id}
create or replace function public.student_memory_delete(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare n int;
begin
  delete from public.student_memory where id = (p->>'id')::uuid and user_id = (p->>'user_id')::uuid;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n = 1, 'deleted', n);
end $$;

-- p = {user_id}
create or replace function public.student_memory_clear(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare n int;
begin
  delete from public.student_memory where user_id = (p->>'user_id')::uuid;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'deleted', n);
end $$;

-- ------------------------------------------------------------------------------------------------ the nightly job
-- p = {night:'YYYY-MM-DD' (Tehran), limit (1–20), lease_sec (60–1800), active_days (1–90)}
--   → {ok, token, rows:[{user_id, version, profile, model, memory, state:{version,data}, rows:[[t,ok,diff,concept,topic,sec,mode]…], last_at}], run:{…}}
-- Picks students who studied in the last `active_days` (or finished onboarding) and were not learned this night, most recent
-- first; a claim is a lease: a tick that dies leaves rows that are claimed again after the lease (resumable, never twice at once).
create or replace function public.student_nightly_claim(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_night date := (p->>'night')::date; v_lim int := least(20, greatest(1, coalesce((p->>'limit')::int, 4)));
        v_lease int := least(1800, greatest(60, coalesce((p->>'lease_sec')::int, 300))); v_days int := least(90, greatest(1, coalesce((p->>'active_days')::int, 30)));
        v_token uuid := gen_random_uuid(); v_ids uuid[]; v_rows jsonb; v_run public.student_nightly_runs%rowtype;
begin
  if v_night is null or v_night < current_date - 2 or v_night > current_date + 2 then return jsonb_build_object('ok', false, 'reason', 'night'); end if;
  -- every recently active learner gets a profile row (nothing in it yet: the job fills the model)
  insert into public.student_profile (user_id)
  select ls.user_id from public.learn_state ls
   where ls.updated_at > now() - make_interval(days => v_days)
     and not exists (select 1 from public.student_profile sp where sp.user_id = ls.user_id)
   order by ls.updated_at desc limit 200
  on conflict (user_id) do nothing;
  select array_agg(user_id) into v_ids from (
    select sp.user_id from public.student_profile sp
      left join public.learn_state ls on ls.user_id = sp.user_id
     where (sp.learned_night is null or sp.learned_night < v_night)
       and (sp.claimed_until is null or sp.claimed_until < now())
       and (ls.updated_at > now() - make_interval(days => v_days) or (sp.onboarded_at is not null and sp.learned_night is null))
     order by ls.updated_at desc nulls last, sp.user_id
     limit v_lim for update of sp skip locked) c;
  insert into public.student_nightly_runs (night) values (v_night) on conflict (night) do nothing;
  if v_ids is null then
    update public.student_nightly_runs set ticks = ticks + 1, updated_at = now(), finished_at = coalesce(finished_at, now()) where night = v_night returning * into v_run;
    delete from public.student_nightly_runs where night < current_date - 120;
    return jsonb_build_object('ok', true, 'token', v_token, 'rows', '[]'::jsonb, 'run', to_jsonb(v_run));
  end if;
  update public.student_profile set claim_token = v_token, claimed_until = now() + make_interval(secs => v_lease) where user_id = any(v_ids);
  update public.student_nightly_runs set ticks = ticks + 1, claimed = claimed + cardinality(v_ids), updated_at = now(), finished_at = null where night = v_night returning * into v_run;
  select coalesce(jsonb_agg(jsonb_build_object(
      'user_id', sp.user_id, 'version', sp.version, 'profile', sp.profile, 'model', sp.model,
      'memory', public.student_memory_json(sp.user_id, 12),
      'state', jsonb_build_object('version', coalesce(ls.version, 0), 'data', coalesce(ls.data, '{}'::jsonb)),
      'last_at', ls.updated_at,
      'rows', coalesce((select jsonb_agg(jsonb_build_array(floor(extract(epoch from a.created_at))::bigint, case when a.correct then 1 else 0 end,
                  case q.difficulty when 'easy' then 0 when 'hard' then 2 else 1 end, coalesce(a.concept, ''), coalesce(a.topic, ''),
                  coalesce(a.elapsed_ms, 0) / 1000, case when a.mode = 'exam' then 1 else 0 end) order by a.created_at)
          from (select * from public.learn_attempts where user_id = sp.user_id and created_at > now() - interval '60 days' order by created_at desc limit 300) a
          left join public.learn_questions q on q.id = a.question_id), '[]'::jsonb))), '[]'::jsonb)
    into v_rows
    from public.student_profile sp left join public.learn_state ls on ls.user_id = sp.user_id
   where sp.user_id = any(v_ids);
  return jsonb_build_object('ok', true, 'token', v_token, 'rows', v_rows, 'run', to_jsonb(v_run));
end $$;

-- p = {night, token, items:[{user_id, model?, state?, expected_version?, notes?:[text…], ai?, error?}], stats:{duration_ms, ai_skipped, retuned}}
--   → {ok, done, failed, conflicts, ignored}
-- Only rows still claimed with this token are written (a stale tick cannot overwrite a newer one). A failed student is marked
-- as done for this night (no endless retries) and counted. state = the learner state with re-timed reviews, written only when
-- its version did not move (a student studying at 3 a.m. wins).
create or replace function public.student_nightly_commit(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_night date := (p->>'night')::date; v_token uuid := (p->>'token')::uuid; it jsonb; v_user uuid; v_ok int := 0; v_fail int := 0; v_conf int := 0; v_ign int := 0;
        v_ai int := 0; v_note text; v_model jsonb; n int;
begin
  if v_night is null or v_token is null then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  for it in select * from jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) loop
    v_user := (it->>'user_id')::uuid;
    perform 1 from public.student_profile where user_id = v_user and claim_token = v_token for update;
    if not found then v_ign := v_ign + 1; continue; end if;
    if coalesce((it->>'error')::boolean, false) then
      update public.student_profile set claim_token = null, claimed_until = null, learned_night = v_night where user_id = v_user;
      v_fail := v_fail + 1; continue;
    end if;
    v_model := case when jsonb_typeof(it->'model') = 'object' and pg_column_size(it->'model') <= 65536 then it->'model' else null end;
    if coalesce((it->>'ai')::boolean, false) and v_model is not null then v_model := v_model || jsonb_build_object('aiAt', now()); v_ai := v_ai + 1; end if;
    if v_model is not null and not (v_model ? 'aiAt') then
      v_model := v_model || coalesce((select jsonb_build_object('aiAt', model->'aiAt') from public.student_profile where user_id = v_user and model ? 'aiAt'), '{}'::jsonb);
    end if;
    update public.student_profile set model = coalesce(v_model, model), learned_night = v_night, claim_token = null, claimed_until = null, updated_at = now()
     where user_id = v_user;
    if jsonb_typeof(it->'state') = 'object' and it ? 'expected_version' then
      if public.learn_state_write(v_user, it->'state', (it->>'expected_version')::int) is null then v_conf := v_conf + 1; end if;
    end if;
    if jsonb_typeof(it->'notes') = 'array' and jsonb_array_length(it->'notes') > 0 then
      delete from public.student_memory where user_id = v_user and source = 'nightly';
      for v_note in select left(btrim(x), 200) from jsonb_array_elements_text(it->'notes') x limit 3 loop
        if char_length(v_note) >= 2 then insert into public.student_memory (user_id, kind, text, source) values (v_user, 'note', v_note, 'nightly'); end if;
      end loop;
      select count(*) into n from public.student_memory where user_id = v_user;
      if n > 60 then delete from public.student_memory where id in (select id from public.student_memory where user_id = v_user order by (source = 'student'), created_at limit n - 60); end if;
    end if;
    v_ok := v_ok + 1;
  end loop;
  insert into public.student_nightly_runs (night) values (v_night) on conflict (night) do nothing;
  update public.student_nightly_runs set done = done + v_ok, failed = failed + v_fail, conflicts = conflicts + v_conf, ai_used = ai_used + v_ai,
         ai_skipped = ai_skipped + greatest(0, coalesce((p->'stats'->>'ai_skipped')::int, 0)),
         retuned = retuned + greatest(0, coalesce((p->'stats'->>'retuned')::int, 0)),
         duration_ms = duration_ms + least(600000, greatest(0, coalesce((p->'stats'->>'duration_ms')::bigint, 0))), updated_at = now()
   where night = v_night;
  return jsonb_build_object('ok', true, 'done', v_ok, 'failed', v_fail, 'conflicts', v_conf, 'ignored', v_ign);
end $$;

-- p = {days}  →  {runs:[…newest first], profiles, onboarded, by_grade, by_stream, memory_items}   (admin card)
create or replace function public.student_nightly_stats(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'runs', coalesce((select jsonb_agg(to_jsonb(r) order by r.night desc) from (select * from public.student_nightly_runs order by night desc
              limit least(60, greatest(1, coalesce((p->>'days')::int, 14)))) r), '[]'::jsonb),
    'profiles', (select count(*) from public.student_profile),
    'onboarded', (select count(*) from public.student_profile where onboarded_at is not null),
    'by_grade', coalesce((select jsonb_object_agg(g, n) from (select profile->>'grade' g, count(*) n from public.student_profile where profile ? 'grade' and profile->>'grade' is not null group by 1) x), '{}'::jsonb),
    'by_stream', coalesce((select jsonb_object_agg(s, n) from (select profile->>'stream' s, count(*) n from public.student_profile where profile ? 'stream' and profile->>'stream' is not null group by 1) x), '{}'::jsonb),
    'memory_items', (select count(*) from public.student_memory));
$$;

-- only the Workers (service_role) may call these
do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('student_memory_json', 'student_profile_get', 'student_profile_put', 'student_profile_erase',
              'student_memory_add', 'student_memory_update', 'student_memory_delete', 'student_memory_clear',
              'student_nightly_claim', 'student_nightly_commit', 'student_nightly_stats') loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;

-- PostgREST picks the new functions up at once
notify pgrst, 'reload schema';
