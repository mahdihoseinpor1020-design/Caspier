-- ============================================================================
-- RUN_THIS_COACH_IN_SUPABASE.sql — the Caspier study coach (proactive coach inside the Telegram bot).
--
-- Paste this WHOLE file into Supabase -> SQL Editor -> New query -> Run.
-- Run it AFTER RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql (it reads tg_links,
-- learn_state and learn_attempts). NEVER re-run RUN_THIS_IN_SUPABASE.sql for this.
--
--  * ADDITIVE ONLY: two new tables (coach_profiles, coach_stats) and new functions coach_*. Nothing existing is changed.
--  * Idempotent: safe to run again (create … if not exists, create or replace).
--  * Works with the LIVE casper_members.telegram_user_id (BIGINT) and with the repo's text column: ids are compared as text.
--  * Same rules as the platform: RLS on with no policies, SECURITY DEFINER, pinned search_path, executable by service_role ONLY.
--  * "Day" for counters = the Tehran calendar day (Asia/Tehran).
-- ============================================================================

do $$
begin
  if to_regclass('public.tg_links') is null then
    raise exception 'Caspier coach: public.tg_links was not found. Run RUN_THIS_PLATFORM_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.learn_state') is null or to_regclass('public.learn_attempts') is null then
    raise exception 'Caspier coach: learn_state / learn_attempts were not found. Run RUN_THIS_LEARNING_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.casper_members') is null then
    raise exception 'Caspier coach: public.casper_members (the live bot table) was not found. Nothing was changed.';
  end if;
  if to_regclass('public.coach_profiles') is not null and not exists (
       select 1 from information_schema.columns where table_schema = 'public' and table_name = 'coach_profiles' and column_name = 'claim_id') then
    raise exception 'Caspier coach preflight: a table public.coach_profiles already exists and is not the coach table. Nothing was changed.';
  end if;
end $$;

-- ------------------------------------------------------------------ tables --
create table if not exists public.coach_profiles (
  tg_id           bigint primary key,                       -- Telegram user id
  enabled         boolean not null default false,           -- opted in to proactive messages
  onboarded       boolean not null default false,
  stopped         boolean not null default false,           -- the student turned the coach off (or blocked the bot)
  admin_blocked   boolean not null default false,           -- per-user kill switch (owner)
  paused_until    timestamptz,
  profile         jsonb not null default '{}'::jsonb,       -- goal, daily minutes, check-in hours, weak subjects, quiet hours, cap
  state           jsonb not null default '{}'::jsonb,       -- written ONLY by the scheduler (sent today, kinds sent, review cards …)
  ustate          jsonb not null default '{}'::jsonb,       -- written ONLY by the student's taps (done today, snooze, freeze)
  next_at         timestamptz not null default now(),       -- when the scheduler should look at this student again
  claim_id        uuid,
  claim_until     timestamptz,
  last_sent_at    timestamptz,
  last_engaged_at timestamptz,
  ignored         int not null default 0,                   -- proactive messages ignored in a row
  sends_total     int not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint coach_profiles_size check (pg_column_size(profile) + pg_column_size(state) + pg_column_size(ustate) <= 65536)
);
create index if not exists coach_profiles_due_idx on public.coach_profiles (next_at) where enabled and not stopped and not admin_blocked;

create table if not exists public.coach_stats (
  day  date not null,
  key  text not null check (length(key) <= 40),
  n    int  not null default 0,
  primary key (day, key)
);

alter table public.coach_profiles enable row level security;
alter table public.coach_stats    enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on public.coach_profiles, public.coach_stats from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on public.coach_profiles, public.coach_stats from authenticated; end if;
end $$;

-- ------------------------------------------------------------------ helpers --
create or replace function public.coach_today() returns date
language sql stable set search_path = public, pg_temp
as $$ select (now() at time zone 'Asia/Tehran')::date $$;

create or replace function public.coach_bump(v_key text, v_n int default 1) returns void
language sql security definer set search_path = public, pg_temp
as $$
  insert into public.coach_stats (day, key, n) values (public.coach_today(), left(v_key, 40), v_n)
  on conflict (day, key) do update set n = public.coach_stats.n + excluded.n
$$;

create or replace function public.coach_row_json(c public.coach_profiles) returns jsonb
language sql stable set search_path = public, pg_temp
as $$ select jsonb_build_object('found', true, 'tg_id', c.tg_id::text, 'enabled', c.enabled, 'onboarded', c.onboarded, 'stopped', c.stopped,
  'admin_blocked', c.admin_blocked, 'paused_until', c.paused_until, 'profile', c.profile, 'state', c.state, 'ustate', c.ustate,
  'next_at', c.next_at, 'ignored', c.ignored, 'last_sent_at', c.last_sent_at, 'last_engaged_at', c.last_engaged_at) $$;

-- ------------------------------------------------------------------ student side --
-- p = {tg_id}  ->  the row, or {found:false}
create or replace function public.coach_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare c public.coach_profiles%rowtype;
begin
  select * into c from public.coach_profiles where tg_id = (p->>'tg_id')::bigint;
  if not found then return jsonb_build_object('found', false); end if;
  return public.coach_row_json(c);
end $$;

-- p = {tg_id, profile?, ustate_patch?, enabled?, onboarded?, stopped?, pause_days?, resume?, wake_at?}  ->  the row
-- profile replaces the stored profile; ustate_patch is merged. Any change to the schedule makes the scheduler look again now.
-- wake_at (snooze / done for today) sets when the scheduler looks next; it wins over the other changes, never in the past.
create or replace function public.coach_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id bigint := (p->>'tg_id')::bigint; c public.coach_profiles%rowtype; v_was boolean; v_days int;
begin
  if v_id is null then return jsonb_build_object('found', false, 'reason', 'bad_request'); end if;
  insert into public.coach_profiles (tg_id) values (v_id) on conflict (tg_id) do nothing;
  select * into c from public.coach_profiles where tg_id = v_id for update;
  v_was := c.enabled and not c.stopped;
  if jsonb_typeof(p->'profile') = 'object' then c.profile := p->'profile'; c.next_at := now(); end if;
  if jsonb_typeof(p->'ustate_patch') = 'object' then c.ustate := c.ustate || (p->'ustate_patch'); end if;
  if p ? 'onboarded' then c.onboarded := coalesce((p->>'onboarded')::boolean, c.onboarded); end if;
  if p ? 'enabled' then c.enabled := coalesce((p->>'enabled')::boolean, c.enabled); c.next_at := now();
    if c.enabled then c.stopped := false; end if; end if;
  if p ? 'stopped' then c.stopped := coalesce((p->>'stopped')::boolean, c.stopped); end if;
  if p ? 'pause_days' then
    v_days := least(30, greatest(1, coalesce((p->>'pause_days')::int, 1)));
    c.paused_until := now() + make_interval(days => v_days); c.next_at := c.paused_until;
    perform public.coach_bump('pause');
  end if;
  if coalesce((p->>'resume')::boolean, false) then c.paused_until := null; c.stopped := false; c.enabled := true; c.next_at := now(); c.ignored := 0; end if;
  if p ? 'wake_at' and coalesce(p->>'wake_at', '') <> '' then
    c.next_at := least(now() + interval '30 days', greatest(now(), (p->>'wake_at')::timestamptz));
  end if;
  if c.enabled and not c.stopped and not v_was then perform public.coach_bump('optin'); end if;
  if v_was and not (c.enabled and not c.stopped) then perform public.coach_bump('optout'); end if;
  update public.coach_profiles set profile = c.profile, ustate = c.ustate, onboarded = c.onboarded, enabled = c.enabled, stopped = c.stopped,
         paused_until = c.paused_until, next_at = c.next_at, ignored = c.ignored, updated_at = now()
   where tg_id = v_id returning * into c;
  return public.coach_row_json(c);
end $$;

-- p = {tg_id, kind}  ->  {ok}. The student reacted (tap, coach chat): not ignored. A student who was being backed off
-- (ignored > 0) is looked at again within 2 hours so the normal rhythm comes back.
create or replace function public.coach_touch(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_n int;
begin
  update public.coach_profiles set last_engaged_at = now(), ignored = 0,
         next_at = case when ignored > 0 then least(next_at, now() + interval '2 hours') else next_at end
   where tg_id = (p->>'tg_id')::bigint;
  get diagnostics v_n = row_count;
  if v_n > 0 then perform public.coach_bump('tap'); perform public.coach_bump('tap:' || left(coalesce(p->>'kind', 'x'), 20)); end if;
  return jsonb_build_object('ok', v_n > 0);
end $$;

-- ------------------------------------------------------------------ scheduler side --
-- p = {limit, lease_sec, only:[tg_id…]?}  ->  {claim_id, ai_today, rows:[…]}
-- Claims up to `limit` students who are due now (skip locked: two runs never take the same student) and returns, in ONE
-- round trip, everything the scheduler needs: profile, state, the live member row (access), the platform account,
-- a trimmed learner state and the attempts since the last look.
create or replace function public.coach_claim(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_claim uuid := gen_random_uuid(); v_lim int := least(30, greatest(1, coalesce((p->>'limit')::int, 10)));
        v_lease int := least(1800, greatest(60, coalesce((p->>'lease_sec')::int, 600))); v_only bigint[]; v_rows jsonb;
begin
  if jsonb_typeof(p->'only') = 'array' then
    select coalesce(array_agg(x::bigint), '{}') into v_only from jsonb_array_elements_text(p->'only') x where x ~ '^[0-9]{1,20}$';
  end if;
  update public.coach_profiles set claim_id = v_claim, claim_until = now() + make_interval(secs => v_lease)
   where tg_id in (select c.tg_id from public.coach_profiles c
                    where c.enabled and not c.stopped and not c.admin_blocked and c.next_at <= now()
                      and (c.paused_until is null or c.paused_until <= now())
                      and (c.claim_until is null or c.claim_until < now())
                      and (v_only is null or c.tg_id = any(v_only))
                    order by c.next_at limit v_lim for update skip locked);
  select coalesce(jsonb_agg(jsonb_build_object(
      'tg_id', c.tg_id::text, 'claim_id', v_claim, 'profile', c.profile, 'state', c.state, 'ustate', c.ustate, 'ignored', c.ignored,
      'created_at', c.created_at, 'last_sent_at', c.last_sent_at, 'last_engaged_at', c.last_engaged_at,
      'member', (select jsonb_build_object('status', m.status, 'app_access_granted', m.app_access_granted, 'screening_stage', m.screening_stage,
                        'first_name', m.first_name)
                   from public.casper_members m where m.telegram_user_id::text = c.tg_id::text limit 1),
      'tg_blocked', coalesce(l.blocked, false),
      'pu', l.user_id,
      'learn', (select jsonb_build_object('subject', s.data->'subject', 'examDateISO', s.data->'examDateISO', 'streak', s.data->'streak',
                        'attempts', s.data->'attempts', 'correct', s.data->'correct', 'studyMinutes', s.data->'studyMinutes', 'mastery', s.data->'mastery',
                        'exams', s.data->'exams', 'lastDay', s.data->'lastDay', 'activity', s.data->'activity')
                  from public.learn_state s where s.user_id = l.user_id),
      'last_attempt_at', (select max(a.created_at) from public.learn_attempts a where a.user_id = l.user_id),
      'recent', (select coalesce(jsonb_agg(jsonb_build_object('topic', x.topic, 'concept', x.concept, 'topic_id', x.topic_id, 'correct', x.correct, 'at', x.created_at)
                                 order by x.created_at), '[]'::jsonb)
                   from (select * from public.learn_attempts a where a.user_id = l.user_id
                           and a.created_at > coalesce((c.state->>'seenAt')::timestamptz, now() - interval '14 days')
                         order by a.created_at desc limit 40) x)
    ) order by c.next_at), '[]'::jsonb) into v_rows
    from public.coach_profiles c left join public.tg_links l on l.tg_id = c.tg_id
   where c.claim_id = v_claim;
  return jsonb_build_object('claim_id', v_claim, 'ai_today', coalesce((select n from public.coach_stats where day = public.coach_today() and key = 'ai'), 0),
                            'rows', v_rows);
end $$;

-- p = {items:[{tg_id, claim_id, state?, next_at?, sent?, ignored?, stop?, release?, stats:[key…]}]}  ->  {ok, updated}
-- Only the run that holds the claim can write; every claim is released.
create or replace function public.coach_commit(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare it jsonb; k text; v_n int := 0; v_c int;
begin
  for it in select * from jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) loop
    update public.coach_profiles c set
        state        = case when jsonb_typeof(it->'state') = 'object' then it->'state' else c.state end,
        next_at      = coalesce((it->>'next_at')::timestamptz, case when coalesce((it->>'release')::boolean, false) then c.next_at else now() + interval '1 hour' end),
        last_sent_at = case when coalesce((it->>'sent')::boolean, false) then now() else c.last_sent_at end,
        sends_total  = c.sends_total + case when coalesce((it->>'sent')::boolean, false) then 1 else 0 end,
        ignored      = case when it ? 'ignored' then least(1000, greatest(0, (it->>'ignored')::int)) else c.ignored end,
        stopped      = c.stopped or coalesce((it->>'stop')::boolean, false),
        claim_id = null, claim_until = null, updated_at = now()
      where c.tg_id = (it->>'tg_id')::bigint and c.claim_id = (it->>'claim_id')::uuid;
    get diagnostics v_c = row_count;
    v_n := v_n + v_c;
    if v_c > 0 and jsonb_typeof(it->'stats') = 'array' then
      for k in select * from jsonb_array_elements_text(it->'stats') loop perform public.coach_bump(k); end loop;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'updated', v_n);
end $$;

-- ------------------------------------------------------------------ owner side --
-- p = {days}  ->  totals + per-day counters (Tehran days)
create or replace function public.coach_admin_stats(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_days int := least(60, greatest(1, coalesce((p->>'days')::int, 7)));
begin
  return jsonb_build_object(
    'profiles', (select count(*) from public.coach_profiles),
    'onboarded', (select count(*) from public.coach_profiles where onboarded),
    'opted_in', (select count(*) from public.coach_profiles where enabled and not stopped and not admin_blocked),
    'paused', (select count(*) from public.coach_profiles where enabled and not stopped and paused_until > now()),
    'stopped', (select count(*) from public.coach_profiles where stopped),
    'blocked', (select count(*) from public.coach_profiles where admin_blocked),
    'backing_off', (select count(*) from public.coach_profiles where enabled and not stopped and ignored >= 3),
    'sends_total', (select coalesce(sum(sends_total), 0) from public.coach_profiles),
    'by_key', (select coalesce(jsonb_object_agg(key, n), '{}'::jsonb) from (select key, sum(n) as n from public.coach_stats
                where day > public.coach_today() - v_days group by key) s),
    'today', (select coalesce(jsonb_object_agg(key, n), '{}'::jsonb) from public.coach_stats where day = public.coach_today()));
end $$;

-- p = {tg_id, blocked}  ->  {ok}. Per-user kill switch.
create or replace function public.coach_admin_block(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id bigint := (p->>'tg_id')::bigint; v_b boolean := coalesce((p->>'blocked')::boolean, true);
begin
  if v_id is null then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  insert into public.coach_profiles (tg_id, admin_blocked) values (v_id, v_b)
  on conflict (tg_id) do update set admin_blocked = v_b, updated_at = now();
  return jsonb_build_object('ok', true, 'tg_id', v_id::text, 'blocked', v_b);
end $$;

-- keep the counters small (called by the scheduler at most once a day)
create or replace function public.coach_purge(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ with d as (delete from public.coach_stats where day < public.coach_today() - 180 returning 1) select jsonb_build_object('ok', true, 'deleted', (select count(*) from d)) $$;

-- ------------------------------------------------------------------ grants (service_role only) --
do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'coach\_%' loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
