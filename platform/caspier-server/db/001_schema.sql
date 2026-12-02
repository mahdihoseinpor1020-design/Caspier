-- ============================================================================
-- the server / Caspier online backend — PostgreSQL schema (PostgreSQL 15+, Supabase-compatible)
--
-- Design rules
--  * The browser NEVER talks to the database. Only the server (Cloudflare Worker) does, with the Supabase
--    *secret* key (role service_role). Row Level Security is ON for every table and there are NO policies,
--    so anon / authenticated roles can read nothing even if a key leaks.
--  * All logic that must be atomic (OTP issue / verify, rate counters, sessions) is in SECURITY DEFINER
--    functions with a pinned search_path. Every function takes ONE jsonb argument named p and returns jsonb,
--    which is the shape PostgREST (/rest/v1/rpc/<name>) expects: POST {"p": {...}}.
--  * Data minimisation: the phone number is NEVER stored in clear. Only HMAC-SHA256(phone, server secret)
--    (for lookup / uniqueness) and a masked form (0912***6789) for display. OTP codes are stored only as HMAC.
--  * Nothing here logs a phone number, an OTP or a token.
--
-- Run once in Supabase: Dashboard -> SQL Editor -> New query -> paste this whole file -> Run.
-- It is idempotent (safe to run again).
-- ============================================================================

-- ------------------------------------------------------------------ tables --
create table if not exists public.users (
  id            uuid primary key default gen_random_uuid(),
  phone_hash    text not null unique,
  phone_mask    text not null,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz
);

create table if not exists public.otp_challenges (
  id           uuid primary key default gen_random_uuid(),
  phone_hash   text not null,
  purpose      text not null check (purpose in ('login','change_phone')),
  user_id      uuid references public.users(id) on delete cascade,   -- only for change_phone (who asked)
  phone_mask   text not null,
  code_hash    text not null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  attempts     int  not null default 0,
  max_attempts int  not null default 5,
  consumed_at  timestamptz,
  ip_hash      text
);
create index if not exists otp_phone_idx   on public.otp_challenges (phone_hash, purpose, created_at desc);
create index if not exists otp_created_idx on public.otp_challenges (created_at);

create table if not exists public.sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.users(id) on delete cascade,
  token_hash   text not null unique,
  device       text not null default '',
  ip_hash      text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,                                  -- absolute lifetime
  revoked_at   timestamptz
);
create index if not exists sessions_user_idx on public.sessions (user_id);

create table if not exists public.rate_counters (
  key    text   not null,
  bucket bigint not null,
  n      int    not null default 0,
  updated_at timestamptz not null default now(),
  primary key (key, bucket)
);

create table if not exists public.ai_cache (
  key        text primary key,
  answer     text not null,
  provider   text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.sync_blobs (
  user_id    uuid primary key references public.users(id) on delete cascade,
  version    int  not null default 1,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  constraint sync_blob_size check (pg_column_size(data) <= 262144)
);

create table if not exists public.audit_events (
  id      bigserial primary key,
  at      timestamptz not null default now(),
  event   text not null,
  uid8    text,                       -- first 8 chars of the user id (no phone, no code, no token, ever)
  ip_hash text,
  meta    jsonb not null default '{}'::jsonb
);
create index if not exists audit_at_idx on public.audit_events (at);

-- Row Level Security: ON, and deliberately no policies => nobody but service_role (which bypasses RLS) can touch rows.
alter table public.users          enable row level security;
alter table public.otp_challenges enable row level security;
alter table public.sessions       enable row level security;
alter table public.rate_counters  enable row level security;
alter table public.ai_cache       enable row level security;
alter table public.sync_blobs     enable row level security;
alter table public.audit_events   enable row level security;

do $$ begin
  -- Supabase grants table privileges to anon/authenticated by default; take them away explicitly.
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.users, public.otp_challenges, public.sessions, public.rate_counters,
                  public.ai_cache, public.sync_blobs, public.audit_events from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.users, public.otp_challenges, public.sessions, public.rate_counters,
                  public.ai_cache, public.sync_blobs, public.audit_events from authenticated;
  end if;
end $$;

-- --------------------------------------------------------------- functions --

create or replace function public.ping(p jsonb default '{}'::jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select jsonb_build_object('ok', true, 'now', now()); $$;

-- Fixed-window counter. p = {key, window_seconds, limit}. Atomic (single upsert).
create or replace function public.rate_hit(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_key text := p->>'key';
  v_win int  := greatest(1, (p->>'window_seconds')::int);
  v_lim int  := (p->>'limit')::int;
  v_now bigint := floor(extract(epoch from now()))::bigint;
  v_bucket bigint := v_now / v_win;
  v_n int;
begin
  if v_key is null or length(v_key) > 200 then raise exception 'bad key'; end if;
  insert into public.rate_counters(key, bucket, n) values (v_key, v_bucket, 1)
  on conflict (key, bucket) do update set n = public.rate_counters.n + 1, updated_at = now()
  returning n into v_n;
  return jsonb_build_object('allowed', v_n <= v_lim, 'count', v_n, 'limit', v_lim,
                            'retry_after', ((v_bucket + 1) * v_win) - v_now);
end $$;

-- Issue an OTP challenge. The server generated the code and sends only its HMAC.
-- p = {phone_hash, phone_mask, purpose, user_id?, code_hash, ttl, cooldown, max_attempts,
--      per_window_max, window_seconds, daily_max, ip_hash?}
-- Atomic per (phone, purpose): advisory lock => two parallel requests cannot both pass the cooldown.
create or replace function public.otp_issue(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_phone text := p->>'phone_hash';
  v_purpose text := p->>'purpose';
  v_last timestamptz;
  v_cnt int;
  v_oldest timestamptz;
  v_id uuid;
  v_cool int := (p->>'cooldown')::int;
  v_win int := (p->>'window_seconds')::int;
begin
  if v_purpose not in ('login','change_phone') then raise exception 'bad purpose'; end if;
  perform pg_advisory_xact_lock(hashtextextended('otp|' || v_phone || '|' || v_purpose, 0));

  select max(created_at) into v_last from public.otp_challenges where phone_hash = v_phone and purpose = v_purpose;
  if v_last is not null and v_last > now() - make_interval(secs => v_cool) then
    return jsonb_build_object('ok', false, 'reason', 'cooldown',
      'retry_after', ceil(extract(epoch from (v_last + make_interval(secs => v_cool) - now())))::int);
  end if;

  select count(*), min(created_at) into v_cnt, v_oldest from public.otp_challenges
   where phone_hash = v_phone and purpose = v_purpose and created_at > now() - make_interval(secs => v_win);
  if v_cnt >= (p->>'per_window_max')::int then
    return jsonb_build_object('ok', false, 'reason', 'rate',
      'retry_after', greatest(1, ceil(extract(epoch from (v_oldest + make_interval(secs => v_win) - now())))::int));
  end if;

  select count(*) into v_cnt from public.otp_challenges
   where phone_hash = v_phone and purpose = v_purpose and created_at > now() - interval '24 hours';
  if v_cnt >= (p->>'daily_max')::int then
    return jsonb_build_object('ok', false, 'reason', 'daily', 'retry_after', 3600);
  end if;

  -- a new code invalidates every older unused one
  update public.otp_challenges set consumed_at = now()
   where phone_hash = v_phone and purpose = v_purpose and consumed_at is null;

  insert into public.otp_challenges(phone_hash, phone_mask, purpose, user_id, code_hash, expires_at, max_attempts, ip_hash)
  values (v_phone, p->>'phone_mask', v_purpose, nullif(p->>'user_id','')::uuid, p->>'code_hash',
          now() + make_interval(secs => (p->>'ttl')::int), coalesce((p->>'max_attempts')::int, 5), p->>'ip_hash')
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- The SMS could not be sent: forget the challenge so the student is not locked out by our failure.
create or replace function public.otp_cancel(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ with d as (delete from public.otp_challenges where id = (p->>'id')::uuid and consumed_at is null returning 1)
      select jsonb_build_object('ok', true, 'deleted', (select count(*) from d)); $$;

-- Verify and consume. Atomic: row lock + advisory lock => concurrent verifies cannot both succeed and attempts cannot be raced.
-- p = {phone_hash, purpose, code_hash, user_id?}. Failure reasons are for the SERVER only; the API always answers generically.
create or replace function public.otp_verify(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_phone text := p->>'phone_hash';
  v_purpose text := p->>'purpose';
  c public.otp_challenges%rowtype;
  v_user uuid; v_new boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('otp|' || v_phone || '|' || v_purpose, 0));
  select * into c from public.otp_challenges
   where phone_hash = v_phone and purpose = v_purpose and consumed_at is null and expires_at > now()
   order by created_at desc limit 1 for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
  if v_purpose = 'change_phone' and c.user_id is distinct from nullif(p->>'user_id','')::uuid then
    return jsonb_build_object('ok', false, 'reason', 'none');
  end if;
  if c.attempts >= c.max_attempts then
    update public.otp_challenges set consumed_at = now() where id = c.id;
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;
  update public.otp_challenges set attempts = attempts + 1 where id = c.id;
  if c.code_hash is distinct from (p->>'code_hash') then
    if c.attempts + 1 >= c.max_attempts then update public.otp_challenges set consumed_at = now() where id = c.id; end if;
    return jsonb_build_object('ok', false, 'reason', 'wrong', 'attempts_left', greatest(0, c.max_attempts - c.attempts - 1));
  end if;

  update public.otp_challenges set consumed_at = now() where id = c.id;   -- single use

  if v_purpose = 'login' then
    insert into public.users(phone_hash, phone_mask, last_login_at) values (v_phone, c.phone_mask, now())
    on conflict (phone_hash) do update set last_login_at = now()
    returning id, (xmax = 0) into v_user, v_new;
    return jsonb_build_object('ok', true, 'user_id', v_user, 'is_new', v_new);
  else
    begin
      update public.users set phone_hash = v_phone, phone_mask = c.phone_mask where id = c.user_id;
    exception when unique_violation then
      return jsonb_build_object('ok', false, 'reason', 'unavailable');
    end;
    update public.sessions set revoked_at = now() where user_id = c.user_id and revoked_at is null;   -- new number => everyone signs in again
    return jsonb_build_object('ok', true, 'user_id', c.user_id, 'is_new', false, 'sessions_revoked', true);
  end if;
end $$;

-- p = {user_id, token_hash, device, ip_hash, abs_seconds, max_sessions}
create or replace function public.session_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id uuid; v_user uuid := (p->>'user_id')::uuid; v_max int := coalesce((p->>'max_sessions')::int, 8);
begin
  insert into public.sessions(user_id, token_hash, device, ip_hash, expires_at)
  values (v_user, p->>'token_hash', left(coalesce(p->>'device',''), 60), p->>'ip_hash', now() + make_interval(secs => (p->>'abs_seconds')::int))
  returning id into v_id;
  update public.sessions set revoked_at = now()                       -- keep only the newest N devices
   where id in (select id from public.sessions where user_id = v_user and revoked_at is null
                order by created_at desc offset v_max);
  return jsonb_build_object('id', v_id);
end $$;

-- p = {token_hash, idle_seconds}. Returns null when the session is unknown, revoked, idle-expired or absolutely expired.
create or replace function public.session_get(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s public.sessions%rowtype; u public.users%rowtype;
begin
  select * into s from public.sessions
   where token_hash = p->>'token_hash' and revoked_at is null and expires_at > now()
     and last_seen_at > now() - make_interval(secs => (p->>'idle_seconds')::int);
  if not found then return null; end if;
  if s.last_seen_at < now() - interval '60 seconds' then
    update public.sessions set last_seen_at = now() where id = s.id;
  end if;
  select * into u from public.users where id = s.user_id;
  return jsonb_build_object('session_id', s.id, 'user_id', u.id, 'phone_mask', u.phone_mask, 'created_at', u.created_at);
end $$;

-- p = {user_id, session_id?, all?, except_session_id?, token_hash?}
create or replace function public.session_revoke(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_n int;
begin
  with r as (
    update public.sessions set revoked_at = now()
     where user_id = (p->>'user_id')::uuid and revoked_at is null
       and (
            (p ? 'session_id' and id = (p->>'session_id')::uuid)
         or (p ? 'token_hash' and token_hash = p->>'token_hash')
         or (coalesce((p->>'all')::boolean, false) and (not (p ? 'except_session_id') or id <> (p->>'except_session_id')::uuid))
       )
    returning 1)
  select count(*) into v_n from r;
  return jsonb_build_object('ok', true, 'revoked', v_n);
end $$;

create or replace function public.sessions_list(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_agg(jsonb_build_object('id', id, 'device', device, 'created_at', created_at, 'last_seen_at', last_seen_at)
                                order by last_seen_at desc), '[]'::jsonb)
        from public.sessions where user_id = (p->>'user_id')::uuid and revoked_at is null and expires_at > now(); $$;

-- Right to erasure: removes the account, its sessions, its synced data and its pending codes.
create or replace function public.account_delete(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; v_hash text;
begin
  select phone_hash into v_hash from public.users where id = v_user;
  delete from public.otp_challenges where phone_hash = v_hash or user_id = v_user;
  delete from public.users where id = v_user;                       -- cascades sessions + sync_blobs
  insert into public.audit_events(event, uid8) values ('account_deleted', left(v_user::text, 8));
  return jsonb_build_object('ok', true);
end $$;

-- p = {user_id}
create or replace function public.sync_get(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select coalesce((select jsonb_build_object('version', version, 'data', data, 'updated_at', updated_at)
                         from public.sync_blobs where user_id = (p->>'user_id')::uuid),
                      jsonb_build_object('version', 0, 'data', '{}'::jsonb)); $$;

-- Optimistic concurrency. p = {user_id, expected_version, data}
create or replace function public.sync_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; v_exp int := (p->>'expected_version')::int; v_cur int;
begin
  perform pg_advisory_xact_lock(hashtextextended('sync|' || v_user::text, 0));
  select version into v_cur from public.sync_blobs where user_id = v_user;
  if v_cur is null then
    if v_exp <> 0 then return jsonb_build_object('ok', false, 'reason', 'conflict', 'version', 0); end if;
    insert into public.sync_blobs(user_id, version, data) values (v_user, 1, p->'data');
    return jsonb_build_object('ok', true, 'version', 1);
  end if;
  if v_cur <> v_exp then return jsonb_build_object('ok', false, 'reason', 'conflict', 'version', v_cur); end if;
  update public.sync_blobs set version = v_cur + 1, data = p->'data', updated_at = now() where user_id = v_user;
  return jsonb_build_object('ok', true, 'version', v_cur + 1);
end $$;

-- p = {key, ttl_seconds}
create or replace function public.ai_cache_get(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select (select jsonb_build_object('answer', answer, 'provider', provider) from public.ai_cache
               where key = p->>'key' and created_at > now() - make_interval(secs => (p->>'ttl_seconds')::int)); $$;

create or replace function public.ai_cache_put(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ with i as (insert into public.ai_cache(key, answer, provider) values (p->>'key', left(p->>'answer', 4000), left(coalesce(p->>'provider',''), 40))
                 on conflict (key) do update set answer = excluded.answer, provider = excluded.provider, created_at = now() returning 1)
      select jsonb_build_object('ok', true); $$;

-- p = {event, uid8?, ip_hash?, meta?}. The server never puts phone numbers, codes or tokens in meta.
create or replace function public.audit(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ with i as (insert into public.audit_events(event, uid8, ip_hash, meta)
                 values (left(p->>'event', 60), left(p->>'uid8', 8), p->>'ip_hash', coalesce(p->'meta', '{}'::jsonb)) returning 1)
      select jsonb_build_object('ok', true); $$;

-- Housekeeping (schedule daily, see 002_schedule.sql).
create or replace function public.purge_expired(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare a int; b int; c int; d int; e int;
begin
  delete from public.otp_challenges where created_at < now() - interval '1 day';                           get diagnostics a = row_count;
  delete from public.sessions where expires_at < now() - interval '7 days' or revoked_at < now() - interval '7 days'; get diagnostics b = row_count;
  delete from public.rate_counters where updated_at < now() - interval '2 days';                           get diagnostics c = row_count;
  delete from public.ai_cache where created_at < now() - interval '2 days';                                get diagnostics d = row_count;
  delete from public.audit_events where at < now() - interval '90 days';                                   get diagnostics e = row_count;
  return jsonb_build_object('otp', a, 'sessions', b, 'counters', c, 'ai_cache', d, 'audit', e);
end $$;

-- ------------------------------------------------------------------ grants --
-- Functions are executable by PUBLIC by default in PostgreSQL, which on Supabase means anon over the REST API. Lock them down.
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in
              ('ping','rate_hit','otp_issue','otp_cancel','otp_verify','session_create','session_get','session_revoke',
               'sessions_list','account_delete','sync_get','sync_put','ai_cache_get','ai_cache_put','audit','purge_expired')
  loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;
