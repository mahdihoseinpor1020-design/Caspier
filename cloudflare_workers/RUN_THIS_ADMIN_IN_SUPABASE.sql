-- =====================================================================================================================
-- کاسپیر — Admin Pro («میز مدیریت») — optional, additive, idempotent (safe to run again and again)
-- ---------------------------------------------------------------------------------------------------------------------
-- What it adds:
--   functions  admin_overrides_get   the panel's global knobs + per-user AI limits for the platform worker
--              admin_pro_dashboard   every dashboard number in ONE round trip (instead of ~15 small queries)
--              admin_pro_segment     broadcast audiences: all / access / premium / inactive N days / grade + stream
--              admin_pro_user_learning   one student's attempts per subject and per day
--   indexes    for the panel's searches and lists (tg_links.last_seen_at, members.created_at, audit target, …)
-- It creates NO table and changes NO existing table, row or function. The admin panel, the bot and the platform all
-- work WITHOUT this file (the panel then uses small direct queries; the platform ignores the panel's knobs).
-- Every function is SECURITY DEFINER and callable by service_role only (the Workers); anon / authenticated get
-- nothing. Optional tables (learn_*, coach_profiles, tg_links …) are detected at run time, so the order you ran the
-- other RUN_THIS_*.sql files in does not matter.
-- Run in Supabase → SQL Editor → New query → paste everything → Run.
-- =====================================================================================================================

-- ------------------------------------------------------------------ the panel's knobs, for the platform worker
-- p = {}  ->  {flags: {AI_USER_DAILY: "30", …}, ulim: {"<tg id>": {chat, voice, tts}}}
create or replace function public.admin_overrides_get(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_flags jsonb := '{}'::jsonb; v_ulim jsonb := '{}'::jsonb; v_raw text;
begin
  if to_regclass('public.casper_kv') is null then
    return jsonb_build_object('flags', v_flags, 'ulim', v_ulim);
  end if;
  select value into v_raw from public.casper_kv where key = 'admin_overrides';
  begin v_flags := coalesce(nullif(v_raw, '')::jsonb, '{}'::jsonb); exception when others then v_flags := '{}'::jsonb; end;
  select value into v_raw from public.casper_kv where key = 'ulim_map';
  begin v_ulim := coalesce(nullif(v_raw, '')::jsonb, '{}'::jsonb); exception when others then v_ulim := '{}'::jsonb; end;
  if jsonb_typeof(v_flags) <> 'object' then v_flags := '{}'::jsonb; end if;
  if jsonb_typeof(v_ulim) <> 'object' then v_ulim := '{}'::jsonb; end if;
  -- only the white-listed, non-secret knobs ever leave this function
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_flags
    from jsonb_each(v_flags)
   where key in ('AI_USER_DAILY', 'AI_PREMIUM_DAILY', 'AI_VOICE_DAILY', 'AI_VOICE_PREMIUM_DAILY', 'AI_TTS_DAILY',
                 'AI_TTS_PREMIUM_DAILY', 'AI_GLOBAL_DAILY', 'INFRA_AI_DAILY', 'FLOOD_PER_MIN', 'IP_RATE_PER_MIN', 'COACH_ENABLED');
  return jsonb_build_object('flags', v_flags, 'ulim', v_ulim);
end $$;

-- ------------------------------------------------------------------ dashboard
-- p = {day?: 'YYYY-MM-DD' (Tehran)}  ->  {users_total, new_today, new_7d, active_today, active_7d, active_30d,
--   premium_active, trial_active, stars_total, stars_30d, dead_letters_outbox, bank: {total, by_subject},
--   series: {signups: {day: n}, stars: {day: n}, active: {day: n}}}
create or replace function public.admin_pro_dashboard(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  v_day   date;
  v_start timestamptz;
  v_from  timestamptz;
  r       jsonb := '{}'::jsonb;
  a bigint; b bigint; c bigint;
  v_series_signups jsonb := '{}'::jsonb; v_series_stars jsonb := '{}'::jsonb; v_series_active jsonb;
begin
  begin v_day := nullif(p->>'day', '')::date; exception when others then v_day := null; end;
  v_day   := coalesce(v_day, (now() at time zone 'Asia/Tehran')::date);
  v_start := v_day::timestamp at time zone 'Asia/Tehran';
  v_from  := (v_day - 13)::timestamp at time zone 'Asia/Tehran';

  select count(*), count(*) filter (where created_at >= v_start), count(*) filter (where created_at >= now() - interval '7 days')
    into a, b, c from public.casper_members;
  r := r || jsonb_build_object('users_total', a, 'new_today', b, 'new_7d', c);
  select coalesce(jsonb_object_agg(d, n), '{}'::jsonb) into v_series_signups from (
    select to_char((created_at at time zone 'Asia/Tehran')::date, 'YYYY-MM-DD') d, count(*) n
      from public.casper_members where created_at >= v_from group by 1) s;

  if to_regclass('public.tg_links') is not null then
    select count(*) filter (where last_seen_at >= v_start), count(*) filter (where last_seen_at >= now() - interval '7 days'),
           count(*) filter (where last_seen_at >= now() - interval '30 days')
      into a, b, c from public.tg_links;
    r := r || jsonb_build_object('active_today', a, 'active_7d', b, 'active_30d', c);
  end if;

  if to_regclass('public.casper_premium') is not null then
    select count(*) filter (where premium_until > now()), count(*) filter (where trial_until > now() and (premium_until is null or premium_until <= now()))
      into a, b from public.casper_premium;
    r := r || jsonb_build_object('premium_active', a, 'trial_active', b);
  end if;

  if to_regclass('public.casper_star_payments') is not null then
    select coalesce(sum(amount) filter (where refunded_at is null), 0),
           coalesce(sum(amount) filter (where refunded_at is null and created_at >= now() - interval '30 days'), 0)
      into a, b from public.casper_star_payments;
    r := r || jsonb_build_object('stars_total', a, 'stars_30d', b);
    select coalesce(jsonb_object_agg(d, n), '{}'::jsonb) into v_series_stars from (
      select to_char((created_at at time zone 'Asia/Tehran')::date, 'YYYY-MM-DD') d, sum(amount) n
        from public.casper_star_payments where refunded_at is null and created_at >= v_from group by 1) s;
  end if;

  if to_regclass('public.casper_outbox') is not null then
    select count(*) into a from public.casper_outbox where status = 'failed';
    r := r || jsonb_build_object('dead_letters_outbox', a);
  end if;

  if to_regclass('public.learn_questions') is not null then
    r := r || jsonb_build_object('bank', jsonb_build_object(
      'total', (select count(*) from public.learn_questions where validated),
      'by_subject', (select coalesce(jsonb_object_agg(subject, n), '{}'::jsonb) from
                      (select subject, count(*) n from public.learn_questions where validated group by subject) s)));
  end if;

  if to_regclass('public.learn_attempts') is not null then
    select coalesce(jsonb_object_agg(d, n), '{}'::jsonb) into v_series_active from (
      select to_char((created_at at time zone 'Asia/Tehran')::date, 'YYYY-MM-DD') d, count(distinct user_id) n
        from public.learn_attempts where created_at >= v_from group by 1) s;
  end if;

  return r || jsonb_build_object('series', jsonb_build_object('signups', v_series_signups, 'stars', v_series_stars, 'active', v_series_active));
end $$;

-- ------------------------------------------------------------------ broadcast audiences
-- p = {kind: all|access|premium|inactive|grade, days?, grade?, stream?}  ->  [{id, first_name, lang}]
-- Leaves out banned members (casper_kv ban_list) and people who blocked the bot (tg_links.blocked). At most 20 000.
create or replace function public.admin_pro_segment(p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp
as $$
declare
  v_kind   text := coalesce(p->>'kind', 'all');
  v_days   int;
  v_grade  text := nullif(p->>'grade', '');
  v_stream text := nullif(p->>'stream', '');
  v_ban    jsonb := '{}'::jsonb;
  v_raw    text;
  v_has_links boolean := to_regclass('public.tg_links') is not null;
  v_out    jsonb;
begin
  if v_kind not in ('all', 'access', 'premium', 'inactive', 'grade') then
    raise exception 'bad segment kind' using errcode = '22023';
  end if;
  begin v_days := greatest(1, least(365, coalesce((p->>'days')::int, 30))); exception when others then v_days := 30; end;
  if to_regclass('public.casper_kv') is not null then
    select value into v_raw from public.casper_kv where key = 'ban_list';
    begin v_ban := coalesce(nullif(v_raw, '')::jsonb, '{}'::jsonb); exception when others then v_ban := '{}'::jsonb; end;
    if jsonb_typeof(v_ban) <> 'object' then v_ban := '{}'::jsonb; end if;
  end if;

  create temp table if not exists admin_pro_seg_tmp (id text primary key, first_name text, lang text) on commit drop;
  truncate admin_pro_seg_tmp;

  if v_kind = 'all' then
    insert into admin_pro_seg_tmp select telegram_user_id::text, first_name, lang from public.casper_members
     where status in ('invited', 'awaiting_contact', 'awaiting_otp', 'verified') on conflict do nothing;
  else
    insert into admin_pro_seg_tmp select telegram_user_id::text, first_name, lang from public.casper_members
     where status = 'verified' and app_access_granted is true on conflict do nothing;
  end if;

  if v_kind = 'premium' then
    if to_regclass('public.casper_premium') is null then
      truncate admin_pro_seg_tmp;
    else
      delete from admin_pro_seg_tmp t where not exists (
        select 1 from public.casper_premium pr where pr.tg_id::text = t.id and (pr.premium_until > now() or pr.trial_until > now()));
    end if;
  elsif v_kind = 'inactive' then
    if not v_has_links then
      truncate admin_pro_seg_tmp;
    else
      delete from admin_pro_seg_tmp t where not exists (
        select 1 from public.tg_links l where l.tg_id::text = t.id and l.last_seen_at < now() - make_interval(days => v_days));
    end if;
  elsif v_kind = 'grade' then
    -- the grade / stream a student chose (study coach profile, then the learner model); both sources are optional
    create temp table if not exists admin_pro_seg_keep (id text primary key) on commit drop;
    truncate admin_pro_seg_keep;
    if to_regclass('public.coach_profiles') is not null then
      insert into admin_pro_seg_keep select cp.tg_id::text from public.coach_profiles cp
       where (v_grade is null or cp.profile->>'grade' = v_grade) and (v_stream is null or cp.profile->>'stream' = v_stream)
      on conflict do nothing;
    end if;
    if to_regclass('public.learn_state') is not null and v_has_links then
      insert into admin_pro_seg_keep select l.tg_id::text from public.learn_state ls join public.tg_links l on l.user_id = ls.user_id
       where (v_grade is null or coalesce(ls.data->>'grade', ls.data->'profile'->>'grade') = v_grade)
         and (v_stream is null or coalesce(ls.data->>'stream', ls.data->'profile'->>'stream') = v_stream)
      on conflict do nothing;
    end if;
    delete from admin_pro_seg_tmp t where not exists (select 1 from admin_pro_seg_keep k where k.id = t.id);
  end if;

  if v_has_links then
    delete from admin_pro_seg_tmp t using public.tg_links l where l.tg_id::text = t.id and l.blocked is true;
  end if;
  delete from admin_pro_seg_tmp t where v_ban ? t.id;

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'first_name', first_name, 'lang', lang)), '[]'::jsonb) into v_out
    from (select * from admin_pro_seg_tmp order by id limit 20000) s;
  return v_out;
end $$;

-- ------------------------------------------------------------------ one student's learning
-- p = {user_id: uuid, since?: 'YYYY-MM-DD'}  ->  {by_subject: {subject: {n, correct}}, daily: {day: {n, correct}}}
create or replace function public.admin_pro_user_learning(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_user uuid; v_since date; v_sub jsonb; v_day jsonb;
begin
  begin v_user := (p->>'user_id')::uuid; exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  begin v_since := coalesce(nullif(p->>'since', '')::date, ((now() at time zone 'Asia/Tehran')::date - 13)); exception when others then v_since := (now() at time zone 'Asia/Tehran')::date - 13; end;
  if to_regclass('public.learn_attempts') is null then
    return jsonb_build_object('by_subject', null, 'daily', null);
  end if;
  select coalesce(jsonb_object_agg(coalesce(subject, '?'), jsonb_build_object('n', n, 'correct', k)), '{}'::jsonb) into v_sub from (
    select subject, count(*) n, count(*) filter (where correct) k from public.learn_attempts where user_id = v_user group by subject) s;
  select coalesce(jsonb_object_agg(d, jsonb_build_object('n', n, 'correct', k)), '{}'::jsonb) into v_day from (
    select to_char((created_at at time zone 'Asia/Tehran')::date, 'YYYY-MM-DD') d, count(*) n, count(*) filter (where correct) k
      from public.learn_attempts where user_id = v_user and created_at >= (v_since::timestamp at time zone 'Asia/Tehran') group by 1) s;
  return jsonb_build_object('by_subject', v_sub, 'daily', v_day);
end $$;

-- ------------------------------------------------------------------ permissions: service_role only
do $$
declare f text;
begin
  foreach f in array array['public.admin_overrides_get(jsonb)', 'public.admin_pro_dashboard(jsonb)', 'public.admin_pro_segment(jsonb)', 'public.admin_pro_user_learning(jsonb)'] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f); end if;
  end loop;
end $$;

-- ------------------------------------------------------------------ indexes for the panel (only where the table exists)
do $$
begin
  if to_regclass('public.casper_members') is not null then
    execute 'create index if not exists casper_members_created_at_idx on public.casper_members (created_at desc)';
  end if;
  if to_regclass('public.tg_links') is not null then
    execute 'create index if not exists tg_links_last_seen_idx on public.tg_links (last_seen_at)';
  end if;
  if to_regclass('public.casper_audit_log') is not null then
    execute 'create index if not exists casper_audit_log_target_idx on public.casper_audit_log (target_id, id desc)';
    execute 'create index if not exists casper_audit_log_created_idx on public.casper_audit_log (created_at desc)';
  end if;
  if to_regclass('public.casper_star_payments') is not null then
    execute 'create index if not exists casper_star_payments_created_idx on public.casper_star_payments (created_at desc)';
    execute 'create index if not exists casper_star_payments_tg_idx on public.casper_star_payments (tg_id)';
  end if;
  if to_regclass('public.rate_counters') is not null then
    execute 'create index if not exists rate_counters_key_pattern_idx on public.rate_counters (key text_pattern_ops)';
    execute 'create index if not exists rate_counters_updated_idx on public.rate_counters (updated_at desc)';
  end if;
  if to_regclass('public.casper_feedback') is not null then
    execute 'create index if not exists casper_feedback_user_idx on public.casper_feedback (telegram_user_id, id desc)';
  end if;
  if to_regclass('public.learn_attempts') is not null then
    execute 'create index if not exists learn_attempts_created_idx on public.learn_attempts (created_at desc)';
  end if;
end $$;

-- Done. The admin panel uses these functions automatically within a minute; nothing else needs to change.
