-- ============================================================================
-- 002 — approval (waitlist), Telegram identity + login, per-user panel, live settings.
-- Run AFTER 001_schema.sql (db/ALL.sql is both, in order, for a single paste). Idempotent: safe to run twice.
--
-- Same rules as 001: RLS on, no policies, every function SECURITY DEFINER, executable by service_role ONLY.
-- Telegram user ids are kept (the bot needs them to answer); names, phone numbers and message texts are NOT stored here.
-- ============================================================================

-- ---------------------------------------------------------------- users: approval state
alter table public.users add column if not exists status    text        not null default 'approved';   -- rows that already exist keep working
alter table public.users alter column status set default 'pending';                                       -- everybody new waits for approval
alter table public.users add column if not exists status_at timestamptz not null default now();
alter table public.users add column if not exists status_by text;
alter table public.users add column if not exists signup_seq bigint generated always as identity;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'users_status_chk') then
    alter table public.users add constraint users_status_chk check (status in ('pending','approved','rejected','suspended'));
  end if;
end $$;
create index if not exists users_status_idx on public.users (status, signup_seq);

-- ---------------------------------------------------------------- tables
create table if not exists public.app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.tg_links (
  tg_id        bigint primary key,
  user_id      uuid unique references public.users(id) on delete cascade,
  tg_username  text,
  language     text,
  blocked      boolean not null default false,          -- the person blocked the bot: do not try to message them
  state        jsonb   not null default '{}'::jsonb,    -- tiny conversation state ("waiting for the exam date")
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint tg_state_small check (octet_length(state::text) <= 2048)
);

create table if not exists public.tg_challenges (
  id          uuid primary key default gen_random_uuid(),
  nonce_hash  text not null unique,                     -- the public part (inside the t.me link), stored hashed
  secret_hash text not null,                            -- the private part, only the browser that started it holds it
  number      smallint not null,                        -- the 2-digit "number match" shown on the web page
  status      text not null default 'waiting' check (status in ('waiting','matched','confirmed','consumed','failed')),
  tg_id       bigint,
  user_id     uuid references public.users(id) on delete cascade,
  wrong       int  not null default 0,
  ip_hash     text,
  device      text,
  country     text,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists tg_chal_tg_idx on public.tg_challenges (tg_id, status);
create index if not exists tg_chal_created_idx on public.tg_challenges (created_at);

create table if not exists public.tg_updates (           -- Telegram retries; every update is processed once
  update_id bigint primary key,
  at        timestamptz not null default now()
);

create table if not exists public.tg_chats (             -- the consultant's short memory, per account, no names
  user_id    uuid primary key references public.users(id) on delete cascade,
  turns      jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  constraint tg_chats_small check (octet_length(turns::text) <= 12288)
);

create table if not exists public.panels (               -- what the student's panel looks like to the bot and to other devices
  user_id    uuid primary key references public.users(id) on delete cascade,
  doc        jsonb not null default '{}'::jsonb,
  version    int   not null default 0,
  updated_at timestamptz not null default now(),
  constraint panels_small check (octet_length(doc::text) <= 65536)
);

alter table public.app_settings  enable row level security;
alter table public.tg_links      enable row level security;
alter table public.tg_challenges enable row level security;
alter table public.tg_updates    enable row level security;
alter table public.tg_chats      enable row level security;
alter table public.panels        enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.app_settings, public.tg_links, public.tg_challenges, public.tg_updates, public.tg_chats, public.panels from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.app_settings, public.tg_links, public.tg_challenges, public.tg_updates, public.tg_chats, public.panels from authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------- 001 functions that change
-- p = {phone_hash, purpose, code_hash, user_id?, new_status?}. New accounts start as new_status (default 'pending').
create or replace function public.otp_verify(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_phone text := p->>'phone_hash';
  v_purpose text := p->>'purpose';
  c public.otp_challenges%rowtype;
  v_user uuid; v_new boolean; v_status text;
  v_new_status text := case when p->>'new_status' in ('pending','approved') then p->>'new_status' else 'pending' end;
  v_allow_new boolean := coalesce((p->>'allow_new')::boolean, true);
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
    if not v_allow_new and not exists (select 1 from public.users where phone_hash = v_phone) then
      return jsonb_build_object('ok', false, 'reason', 'closed');               -- registration is closed: known numbers still sign in
    end if;
    insert into public.users(phone_hash, phone_mask, last_login_at, status, status_by)
    values (v_phone, c.phone_mask, now(), v_new_status, case when v_new_status = 'approved' then 'auto' end)
    on conflict (phone_hash) do update set last_login_at = now()
    returning id, (xmax = 0), status into v_user, v_new, v_status;
    return jsonb_build_object('ok', true, 'user_id', v_user, 'is_new', v_new, 'status', v_status);
  else
    begin
      update public.users set phone_hash = v_phone, phone_mask = c.phone_mask where id = c.user_id;
    exception when unique_violation then
      return jsonb_build_object('ok', false, 'reason', 'unavailable');
    end;
    update public.sessions set revoked_at = now() where user_id = c.user_id and revoked_at is null;   -- new number => everyone signs in again
    return jsonb_build_object('ok', true, 'user_id', c.user_id, 'is_new', false, 'sessions_revoked', true,
                              'status', (select status from public.users where id = c.user_id));
  end if;
end $$;

create or replace function public.session_get(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s public.sessions%rowtype; u public.users%rowtype;
begin
  select * into s from public.sessions
   where token_hash = p->>'token_hash' and revoked_at is null and expires_at > now()
     and last_seen_at > now() - make_interval(secs => (p->>'idle_seconds')::int);
  if not found then return null; end if;
  select * into u from public.users where id = s.user_id;
  if u.status = 'suspended' then return null; end if;                    -- a suspended account has no valid session, whatever the cookie says
  if s.last_seen_at < now() - interval '60 seconds' then
    update public.sessions set last_seen_at = now() where id = s.id;
  end if;
  return jsonb_build_object('session_id', s.id, 'user_id', u.id, 'phone_mask', u.phone_mask, 'created_at', u.created_at,
    'status', u.status, 'tg_linked', exists (select 1 from public.tg_links where user_id = u.id),
    'position', case when u.status = 'pending' then (select count(*) from public.users x where x.status = 'pending' and x.signup_seq <= u.signup_seq) end);
end $$;

-- ---------------------------------------------------------------- live settings
create or replace function public.settings_all(p jsonb default '{}'::jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from public.app_settings; $$;

-- p = {key, value, by}. Only known keys: a typo in the bot can never create a setting nobody reads.
create or replace function public.setting_set(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if p->>'key' not in ('access_mode','ai_enabled','ai_user_daily') then
    return jsonb_build_object('ok', false, 'reason', 'unknown_key');
  end if;
  insert into public.app_settings(key, value, updated_by) values (p->>'key', p->'value', left(p->>'by', 40))
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  insert into public.audit_events(event, meta) values ('setting_changed', jsonb_build_object('key', p->>'key', 'by', left(p->>'by', 40)));
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------- Telegram: identity, updates, state
-- p = {update_id}. Returns {dup:true} for an update already handled.
create or replace function public.tg_update_seen(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare n int;
begin
  insert into public.tg_updates(update_id) values ((p->>'update_id')::bigint) on conflict do nothing;
  get diagnostics n = row_count;
  return jsonb_build_object('dup', n = 0);
end $$;

-- p = {tg_id, username?, language?}. Registers/refreshes the Telegram identity and returns what the bot needs to answer.
create or replace function public.tg_touch(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare l public.tg_links%rowtype; u public.users%rowtype;
begin
  insert into public.tg_links(tg_id, tg_username, language)
  values ((p->>'tg_id')::bigint, left(p->>'username', 64), left(p->>'language', 8))
  on conflict (tg_id) do update
     set last_seen_at = now(), blocked = false,
         tg_username = coalesce(left(p->>'username', 64), public.tg_links.tg_username),
         language = coalesce(left(p->>'language', 8), public.tg_links.language)
  returning * into l;
  if l.user_id is not null then select * into u from public.users where id = l.user_id; end if;
  return jsonb_build_object('tg_id', l.tg_id, 'user_id', l.user_id, 'state', l.state, 'status', u.status, 'phone_mask', u.phone_mask,
    'created_at', u.created_at,
    'position', case when u.status = 'pending' then (select count(*) from public.users x where x.status = 'pending' and x.signup_seq <= u.signup_seq) end);
end $$;

create or replace function public.tg_state_set(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.tg_links set state = coalesce(p->'state', '{}'::jsonb) where tg_id = (p->>'tg_id')::bigint;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.tg_mark_blocked(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.tg_links set blocked = coalesce((p->>'blocked')::boolean, true) where tg_id = (p->>'tg_id')::bigint;
  return jsonb_build_object('ok', true);
end $$;

-- p = {tg_id}. Detaches this Telegram account from its student account (the account itself stays).
create or replace function public.tg_unlink(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.tg_links set user_id = null, state = '{}'::jsonb where tg_id = (p->>'tg_id')::bigint;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------- Telegram login (device-style flow with number matching)
-- p = {nonce_hash, secret_hash, number, ttl, ip_hash?, device?, country?}
create or replace function public.tg_challenge_new(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into public.tg_challenges(nonce_hash, secret_hash, number, ip_hash, device, country, expires_at)
  values (p->>'nonce_hash', p->>'secret_hash', (p->>'number')::smallint, p->>'ip_hash', left(coalesce(p->>'device', ''), 60),
          left(coalesce(p->>'country', ''), 2), now() + make_interval(secs => (p->>'ttl')::int));
  return jsonb_build_object('ok', true);
end $$;

-- p = {nonce_hash}. What the bot may show about a pending login (never the number: the person must read it from the other screen).
create or replace function public.tg_challenge_peek(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare c public.tg_challenges%rowtype;
begin
  select * into c from public.tg_challenges where nonce_hash = p->>'nonce_hash';
  if not found then return jsonb_build_object('found', false); end if;
  return jsonb_build_object('found', true, 'status', c.status, 'expired', c.expires_at <= now(), 'device', c.device, 'country', c.country,
    'created_at', c.created_at, 'tg_id', c.tg_id);
end $$;

-- p = {nonce_hash, tg_id}. The first Telegram account that opens the link owns the attempt; nobody else can join it later.
create or replace function public.tg_challenge_attach(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare c public.tg_challenges%rowtype;
begin
  select * into c from public.tg_challenges where nonce_hash = p->>'nonce_hash' for update;
  if not found or c.expires_at <= now() or c.status not in ('waiting') then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
  if c.tg_id is not null and c.tg_id <> (p->>'tg_id')::bigint then return jsonb_build_object('ok', false, 'reason', 'taken'); end if;
  update public.tg_challenges set tg_id = (p->>'tg_id')::bigint where id = c.id;
  return jsonb_build_object('ok', true, 'number', c.number, 'device', c.device, 'country', c.country, 'created_at', c.created_at);
end $$;

-- p = {nonce_hash, tg_id, number}. One wrong number ends the attempt (otherwise three buttons could simply be tried one by one).
create or replace function public.tg_challenge_match(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare c public.tg_challenges%rowtype; v_user uuid; v_status text;
begin
  select * into c from public.tg_challenges where nonce_hash = p->>'nonce_hash' for update;
  if not found or c.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
  if c.tg_id is distinct from (p->>'tg_id')::bigint then return jsonb_build_object('ok', false, 'reason', 'taken'); end if;
  if c.status <> 'waiting' then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
  if c.number <> (p->>'number')::int then
    update public.tg_challenges set wrong = wrong + 1, status = 'failed' where id = c.id;
    insert into public.audit_events(event) values ('tg_number_wrong');
    return jsonb_build_object('ok', false, 'reason', 'failed');
  end if;
  select l.user_id, u.status into v_user, v_status from public.tg_links l left join public.users u on u.id = l.user_id where l.tg_id = c.tg_id;
  if v_user is not null and v_status <> 'suspended' then
    update public.tg_challenges set status = 'confirmed', user_id = v_user where id = c.id;
    return jsonb_build_object('ok', true, 'next', 'done');
  end if;
  if v_user is not null then                                           -- suspended: nothing to share, nothing to open
    update public.tg_challenges set status = 'failed' where id = c.id;
    return jsonb_build_object('ok', false, 'reason', 'suspended');
  end if;
  update public.tg_challenges set status = 'matched' where id = c.id;
  return jsonb_build_object('ok', true, 'next', 'contact');
end $$;

-- p = {tg_id, phone_hash, phone_mask, new_status}. The phone was shared with the "share my number" button and checked by the bot
-- (contact.user_id == sender, Iranian mobile). Links Telegram <-> account (creating the account if the number is new).
create or replace function public.tg_link_contact(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_tg bigint := (p->>'tg_id')::bigint; v_hash text := p->>'phone_hash';
  v_new_status text := case when p->>'new_status' in ('pending','approved') then p->>'new_status' else 'pending' end;
  v_allow_new boolean := coalesce((p->>'allow_new')::boolean, true);
  l public.tg_links%rowtype; u public.users%rowtype; o public.tg_links%rowtype;
  v_uid uuid; v_new boolean := false; v_relinked boolean := false; v_status text;
begin
  perform pg_advisory_xact_lock(hashtextextended('tg|' || v_tg::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('tgphone|' || v_hash, 0));
  insert into public.tg_links(tg_id) values (v_tg) on conflict (tg_id) do nothing;
  select * into l from public.tg_links where tg_id = v_tg for update;
  select * into u from public.users where phone_hash = v_hash for update;

  if found then
    v_uid := u.id;
    select * into o from public.tg_links where user_id = v_uid and tg_id <> v_tg for update;
    if found then                                                        -- the number now belongs to a different Telegram account: the latest verified one wins
      update public.tg_links set user_id = null, state = '{}'::jsonb where tg_id = o.tg_id;
      update public.sessions set revoked_at = now() where user_id = v_uid and revoked_at is null;
      insert into public.audit_events(event, uid8) values ('tg_relinked', left(v_uid::text, 8));
      v_relinked := true;
    end if;
    if l.user_id is not null and l.user_id <> v_uid then update public.tg_links set user_id = null where tg_id = v_tg; end if;
  elsif l.user_id is not null then                                       -- same Telegram account, new phone number: it is a phone change for that account
    v_uid := l.user_id;
    update public.users set phone_hash = v_hash, phone_mask = p->>'phone_mask' where id = v_uid;
    update public.sessions set revoked_at = now() where user_id = v_uid and revoked_at is null;
  else
    if not v_allow_new then return jsonb_build_object('ok', false, 'reason', 'closed'); end if;
    insert into public.users(phone_hash, phone_mask, last_login_at, status, status_by)
    values (v_hash, p->>'phone_mask', now(), v_new_status, case when v_new_status = 'approved' then 'auto' end)
    returning id into v_uid;
    v_new := true;
  end if;

  update public.tg_links set user_id = v_uid, last_seen_at = now(), blocked = false where tg_id = v_tg;
  update public.tg_challenges set status = 'confirmed', user_id = v_uid where tg_id = v_tg and status = 'matched' and expires_at > now();
  select status into v_status from public.users where id = v_uid;
  return jsonb_build_object('ok', true, 'user_id', v_uid, 'is_new', v_new, 'status', v_status, 'relinked', v_relinked,
    'position', case when v_status = 'pending' then (select count(*) from public.users x where x.status = 'pending' and x.signup_seq <= (select signup_seq from public.users where id = v_uid)) end);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'reason', 'unavailable');
end $$;

-- p = {nonce_hash, secret_hash}. Called by the browser that started the login. A confirmed attempt is consumed exactly once.
create or replace function public.tg_challenge_poll(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare c public.tg_challenges%rowtype; u public.users%rowtype;
begin
  select * into c from public.tg_challenges where nonce_hash = p->>'nonce_hash' for update;
  if not found or c.secret_hash is distinct from p->>'secret_hash' then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
  if c.status = 'failed' then return jsonb_build_object('ok', true, 'status', 'failed'); end if;
  if c.status = 'consumed' then return jsonb_build_object('ok', true, 'status', 'gone'); end if;
  if c.expires_at <= now() then return jsonb_build_object('ok', true, 'status', 'expired'); end if;
  if c.status = 'confirmed' then
    select * into u from public.users where id = c.user_id;
    if u.status = 'suspended' then
      update public.tg_challenges set status = 'failed' where id = c.id;
      return jsonb_build_object('ok', true, 'status', 'failed');
    end if;
    update public.tg_challenges set status = 'consumed' where id = c.id;
    update public.users set last_login_at = now() where id = c.user_id;
    return jsonb_build_object('ok', true, 'status', 'done', 'user_id', c.user_id, 'phone_mask', u.phone_mask, 'user_status', u.status);
  end if;
  return jsonb_build_object('ok', true, 'status', c.status);               -- waiting | matched
end $$;

-- p = {tg_id}. The Mini App proves the Telegram account (initData signature, checked by the Worker); this maps it to an account.
create or replace function public.tg_user_by_tg(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare l public.tg_links%rowtype; u public.users%rowtype;
begin
  select * into l from public.tg_links where tg_id = (p->>'tg_id')::bigint;
  if not found or l.user_id is null then return jsonb_build_object('linked', false); end if;
  select * into u from public.users where id = l.user_id;
  update public.users set last_login_at = now() where id = u.id;
  return jsonb_build_object('linked', true, 'user_id', u.id, 'status', u.status);
end $$;

-- ---------------------------------------------------------------- admin
-- p = {user_id, status, by}. Idempotent: pressing "approve" twice changes nothing the second time.
create or replace function public.admin_set_status(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare u public.users%rowtype; v_prev text; v_tg bigint;
begin
  if p->>'status' not in ('pending','approved','rejected','suspended') then return jsonb_build_object('ok', false, 'reason', 'bad_status'); end if;
  select * into u from public.users where id = (p->>'user_id')::uuid for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
  v_prev := u.status;
  select tg_id into v_tg from public.tg_links where user_id = u.id;
  if v_prev = p->>'status' then
    return jsonb_build_object('ok', true, 'changed', false, 'status', v_prev, 'tg_id', v_tg, 'phone_mask', u.phone_mask);
  end if;
  update public.users set status = p->>'status', status_at = now(), status_by = left(p->>'by', 40) where id = u.id;
  if p->>'status' = 'suspended' then update public.sessions set revoked_at = now() where user_id = u.id and revoked_at is null; end if;
  insert into public.audit_events(event, uid8, meta) values ('status_' || (p->>'status'), left(u.id::text, 8), jsonb_build_object('from', v_prev, 'by', left(p->>'by', 40)));
  return jsonb_build_object('ok', true, 'changed', true, 'status', p->>'status', 'prev', v_prev, 'tg_id', v_tg, 'phone_mask', u.phone_mask);
end $$;

-- p = {status, limit, offset}. Pending: oldest first (the queue). Others: most recently changed first.
create or replace function public.admin_list(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_status text := p->>'status'; v_lim int := least(20, greatest(1, coalesce((p->>'limit')::int, 5))); v_off int := greatest(0, coalesce((p->>'offset')::int, 0));
begin
  return jsonb_build_object(
    'total', (select count(*) from public.users where status = v_status),
    'rows', coalesce((select jsonb_agg(r) from (
       select u.id, u.phone_mask as mask, u.created_at, u.status_at, u.signup_seq as seq, l.tg_username as username, (l.tg_id is not null) as tg
         from public.users u left join public.tg_links l on l.user_id = u.id
        where u.status = v_status
        order by case when v_status = 'pending' then u.signup_seq end asc, u.status_at desc
        limit v_lim offset v_off) r), '[]'::jsonb));
end $$;

-- p = {suffix}: the last four digits of the phone mask.
create or replace function public.admin_find(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_agg(r), '[]'::jsonb) from (
     select u.id, u.phone_mask as mask, u.status, u.created_at, l.tg_username as username
       from public.users u left join public.tg_links l on l.user_id = u.id
      where right(u.phone_mask, 4) = p->>'suffix' order by u.created_at desc limit 8) r; $$;

create or replace function public.admin_user(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare u public.users%rowtype; l public.tg_links%rowtype;
begin
  select * into u from public.users where id = (p->>'user_id')::uuid;
  if not found then return null; end if;
  select * into l from public.tg_links where user_id = u.id;
  return jsonb_build_object('id', u.id, 'mask', u.phone_mask, 'status', u.status, 'status_at', u.status_at, 'status_by', u.status_by,
    'created_at', u.created_at, 'last_login_at', u.last_login_at, 'tg_id', l.tg_id, 'username', l.tg_username,
    'sessions', (select count(*) from public.sessions s where s.user_id = u.id and s.revoked_at is null and s.expires_at > now()),
    'seq', u.signup_seq);
end $$;

create or replace function public.admin_stats(p jsonb default '{}'::jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select jsonb_build_object(
     'pending',   (select count(*) from public.users where status = 'pending'),
     'approved',  (select count(*) from public.users where status = 'approved'),
     'rejected',  (select count(*) from public.users where status = 'rejected'),
     'suspended', (select count(*) from public.users where status = 'suspended'),
     'new_24h',   (select count(*) from public.users where created_at > now() - interval '24 hours'),
     'new_7d',    (select count(*) from public.users where created_at > now() - interval '7 days'),
     'active_24h',(select count(distinct user_id) from public.sessions where last_seen_at > now() - interval '24 hours'),
     'tg_linked', (select count(*) from public.tg_links where user_id is not null),
     'tg_blocked',(select count(*) from public.tg_links where blocked)); $$;

-- ---------------------------------------------------------------- panel (what the bot and other devices see)
create or replace function public.panel_get(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select coalesce((select jsonb_build_object('version', version, 'doc', doc, 'updated_at', updated_at) from public.panels where user_id = (p->>'user_id')::uuid),
                      jsonb_build_object('version', 0, 'doc', '{}'::jsonb, 'updated_at', null)); $$;

-- p = {user_id, expected_version, doc}. Optimistic: refuses when somebody else wrote in between.
create or replace function public.panel_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_cur int; v_uid uuid := (p->>'user_id')::uuid;
begin
  insert into public.panels(user_id) values (v_uid) on conflict (user_id) do nothing;
  select version into v_cur from public.panels where user_id = v_uid for update;
  if v_cur <> (p->>'expected_version')::int then return jsonb_build_object('ok', false, 'version', v_cur); end if;
  update public.panels set doc = p->'doc', version = v_cur + 1, updated_at = now() where user_id = v_uid;
  return jsonb_build_object('ok', true, 'version', v_cur + 1);
end $$;

create or replace function public.tg_chat_get(p jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$ select coalesce((select turns from public.tg_chats where user_id = (p->>'user_id')::uuid), '[]'::jsonb); $$;

create or replace function public.tg_chat_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into public.tg_chats(user_id, turns) values ((p->>'user_id')::uuid, coalesce(p->'turns', '[]'::jsonb))
  on conflict (user_id) do update set turns = excluded.turns, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.tg_chat_clear(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  delete from public.tg_chats where user_id = (p->>'user_id')::uuid;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------- housekeeping (extends 001)
create or replace function public.purge_expired(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare a int; b int; c int; d int; e int; f int; g int;
begin
  delete from public.otp_challenges where created_at < now() - interval '1 day';                           get diagnostics a = row_count;
  delete from public.sessions where expires_at < now() - interval '7 days' or revoked_at < now() - interval '7 days'; get diagnostics b = row_count;
  delete from public.rate_counters where updated_at < now() - interval '2 days';                           get diagnostics c = row_count;
  delete from public.ai_cache where created_at < now() - interval '2 days';                                get diagnostics d = row_count;
  delete from public.audit_events where at < now() - interval '90 days';                                   get diagnostics e = row_count;
  delete from public.tg_challenges where created_at < now() - interval '1 day';                            get diagnostics f = row_count;
  delete from public.tg_updates where at < now() - interval '3 days';                                      get diagnostics g = row_count;
  return jsonb_build_object('otp', a, 'sessions', b, 'counters', c, 'ai_cache', d, 'audit', e, 'tg_challenges', f, 'tg_updates', g);
end $$;

-- ---------------------------------------------------------------- grants (all functions, old and new)
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f'
              and p.proname ~ '^(ping|rate_hit|otp_|session_|sessions_|account_|sync_|ai_cache_|audit|purge_expired|settings_|setting_|tg_|admin_|panel_)'
  loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;
