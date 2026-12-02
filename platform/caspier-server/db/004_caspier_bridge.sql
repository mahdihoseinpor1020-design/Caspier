-- ============================================================================
-- 004 — bridge between the learning platform and the LIVE Caspier bot (same Supabase project).
-- ADDITIVE ONLY: two new tables (casper_premium, casper_star_payments) and new functions named caspier_*.
-- It never changes a column, a row or a function of the live bot's tables (casper_members, casper_kv, …); it only READS them.
--
--  * Access   = exactly the live bot's "main app unlocked" rule (bot.src.js resolveAccessContext):
--               status = 'verified' AND (app_access_granted OR (casper_kv.main_app_release_mode = 'open_to_admitted' AND screening_stage = 'admitted')).
--  * Medals   = exactly the bot's MEDALS list (member, pioneer, explorer, companion, bright, star), computed live from casper_members.
--  * Premium  = Telegram Stars (XTR). Every payment row is keyed by telegram_payment_charge_id, so a repeated
--               successful_payment can never extend premium twice. Days stack on top of an unexpired premium.
--  * Trial    = once per Telegram user: days = number of medals, at least 1, at most 5. Only for access holders.
--
-- Same rules as 001–003: RLS on, no policies, SECURITY DEFINER, pinned search_path, executable by service_role ONLY.
-- Functions are plpgsql, so this file also applies to an empty database (the bot tables are only looked up when called).
-- ============================================================================

create table if not exists public.casper_premium (
  tg_id            text primary key,                     -- Telegram user id, same text form as casper_members.telegram_user_id
  premium_until    timestamptz,
  trial_days       int,
  trial_granted_at timestamptz,
  trial_until      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table if not exists public.casper_star_payments (
  charge_id          text primary key,                   -- telegram_payment_charge_id (needed for refundStarPayment)
  tg_id              text not null,
  amount             int  not null check (amount > 0),
  currency           text not null check (currency = 'XTR'),
  days               int  not null check (days between 1 and 366),
  payload            text,
  provider_charge_id text,
  created_at         timestamptz not null default now(),
  refunded_at        timestamptz,
  refunded_by        text
);
create index if not exists casper_star_payments_tg_idx on public.casper_star_payments (tg_id, created_at desc);

alter table public.casper_premium       enable row level security;
alter table public.casper_star_payments enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon')          then revoke all on public.casper_premium, public.casper_star_payments from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on public.casper_premium, public.casper_star_payments from authenticated; end if;
end $$;

-- ---------------------------------------------------------------- live access (read-only on the bot's tables)
-- p = {tg_id}. -> {member, verified, access, admitted, app_access_granted, release_mode}
create or replace function public.caspier_member_access(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_id text := nullif(trim(p->>'tg_id'), ''); v_status text; v_stage text; v_granted boolean; v_mode text;
begin
  if v_id is not null and to_regclass('public.casper_members') is not null then
    execute 'select status, screening_stage, app_access_granted from public.casper_members where telegram_user_id::text = $1'
      into v_status, v_stage, v_granted using v_id;
  end if;
  if to_regclass('public.casper_kv') is not null then
    execute 'select trim(both chr(34) from value::text) from public.casper_kv where key::text = $1' into v_mode using 'main_app_release_mode';
  end if;
  v_mode := case when v_mode = 'open_to_admitted' then 'open_to_admitted' else 'pre_launch_curated' end;
  if v_status is null then
    return jsonb_build_object('member', false, 'verified', false, 'access', false, 'admitted', false, 'app_access_granted', false, 'release_mode', v_mode);
  end if;
  return jsonb_build_object(
    'member', true,
    'verified', v_status = 'verified',
    'admitted', coalesce(v_stage, '') = 'admitted',
    'app_access_granted', coalesce(v_granted, false),
    'release_mode', v_mode,
    'access', v_status = 'verified' and (coalesce(v_granted, false) or (v_mode = 'open_to_admitted' and coalesce(v_stage, '') = 'admitted')));
end $$;

-- ---------------------------------------------------------------- medals (mirror of MEDALS in cloudflare_workers/_work/bot.src.js)
-- p = {tg_id}. -> {medals:[{id, unlocked}], count, position, referrals}
create or replace function public.caspier_member_medals(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_id text := nullif(trim(p->>'tg_id'), ''); v_status text; v_invite timestamptz; v_ver timestamptz; v_upd timestamptz;
        v_found boolean := false; v_pos bigint := 1; v_refs bigint := 0; v_list jsonb; v_count int;
begin
  if v_id is not null and to_regclass('public.casper_members') is not null then
    execute 'select status, invite_at, verified_at, updated_at from public.casper_members where telegram_user_id::text = $1'
      into v_status, v_invite, v_ver, v_upd using v_id;
    v_found := v_status is not null;
    if v_found then
      -- same numbers as casper_member_snapshot (position among verified members, verified referrals)
      execute 'select greatest(1, count(*)) from public.casper_members where status = $2 and coalesce(verified_at, updated_at) <= $1'
        into v_pos using coalesce(v_ver, v_upd, now()), 'verified';
      execute 'select count(*) from public.casper_members where status = $2 and referred_by::text = $1' into v_refs using v_id, 'verified';
    end if;
  end if;
  v_list := jsonb_build_array(
    jsonb_build_object('id', 'member',    'unlocked', v_found and v_status = 'verified'),
    jsonb_build_object('id', 'pioneer',   'unlocked', v_found and v_pos > 0 and v_pos <= 100),
    jsonb_build_object('id', 'explorer',  'unlocked', v_found and v_invite is not null),
    jsonb_build_object('id', 'companion', 'unlocked', v_refs >= 1),
    jsonb_build_object('id', 'bright',    'unlocked', v_refs >= 5),
    jsonb_build_object('id', 'star',      'unlocked', v_refs >= 10));
  select count(*) into v_count from jsonb_array_elements(v_list) e where (e->>'unlocked')::boolean;
  return jsonb_build_object('medals', v_list, 'count', v_count, 'position', v_pos, 'referrals', v_refs);
end $$;

-- ---------------------------------------------------------------- premium
-- p = {tg_id}
create or replace function public.caspier_premium_status(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare r public.casper_premium%rowtype;
begin
  select * into r from public.casper_premium where tg_id = p->>'tg_id';
  return jsonb_build_object(
    'premium_until', r.premium_until,
    'active', coalesce(r.premium_until > now(), false),
    'trial_granted', r.trial_granted_at is not null,
    'trial_days', r.trial_days, 'trial_granted_at', r.trial_granted_at, 'trial_until', r.trial_until,
    'paid_count', (select count(*) from public.casper_star_payments s where s.tg_id = p->>'tg_id' and s.refunded_at is null));
end $$;

-- p = {tg_id}. Once per Telegram user, access holders only. days = medals, clamped to 1..5. Stacks on an unexpired premium.
create or replace function public.caspier_premium_grant_trial(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id text := nullif(trim(p->>'tg_id'), ''); v_days int; v_until timestamptz; r public.casper_premium%rowtype;
begin
  if v_id is null then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  if not coalesce((public.caspier_member_access(jsonb_build_object('tg_id', v_id))->>'access')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'no_access');
  end if;
  insert into public.casper_premium (tg_id) values (v_id) on conflict (tg_id) do nothing;
  select * into r from public.casper_premium where tg_id = v_id for update;          -- serialises two parallel first sign-ins
  if r.trial_granted_at is not null then
    return jsonb_build_object('ok', true, 'granted', false, 'days', r.trial_days, 'trial_until', r.trial_until, 'premium_until', r.premium_until);
  end if;
  v_days := least(5, greatest(1, coalesce((public.caspier_member_medals(jsonb_build_object('tg_id', v_id))->>'count')::int, 0)));
  v_until := greatest(now(), coalesce(r.premium_until, now())) + make_interval(days => v_days);
  update public.casper_premium set premium_until = v_until, trial_days = v_days, trial_granted_at = now(), trial_until = v_until, updated_at = now()
   where tg_id = v_id;
  return jsonb_build_object('ok', true, 'granted', true, 'days', v_days, 'trial_until', v_until, 'premium_until', v_until);
end $$;

-- p = {tg_id, charge_id, provider_charge_id?, amount, currency, payload?, days}. Idempotent on charge_id.
-- Called after Telegram reported successful_payment: the money has moved, so it is recorded even if access changed in between.
create or replace function public.caspier_premium_apply_payment(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id text := nullif(trim(p->>'tg_id'), ''); v_charge text := nullif(trim(p->>'charge_id'), '');
        v_days int := coalesce((p->>'days')::int, 30); v_amount int := (p->>'amount')::int; v_until timestamptz; v_ins int;
begin
  if v_id is null or v_charge is null or v_amount is null or v_amount <= 0 or p->>'currency' is distinct from 'XTR' or v_days < 1 or v_days > 366 then
    return jsonb_build_object('ok', false, 'reason', 'bad_request');
  end if;
  insert into public.casper_star_payments (charge_id, tg_id, amount, currency, days, payload, provider_charge_id)
  values (v_charge, v_id, v_amount, 'XTR', v_days, left(p->>'payload', 128), left(p->>'provider_charge_id', 256))
  on conflict (charge_id) do nothing;
  get diagnostics v_ins = row_count;
  insert into public.casper_premium (tg_id) values (v_id) on conflict (tg_id) do nothing;
  if v_ins = 0 then
    select premium_until into v_until from public.casper_premium where tg_id = v_id;
    return jsonb_build_object('ok', true, 'duplicate', true, 'premium_until', v_until);
  end if;
  update public.casper_premium set premium_until = greatest(now(), coalesce(premium_until, now())) + make_interval(days => v_days), updated_at = now()
   where tg_id = v_id returning premium_until into v_until;
  return jsonb_build_object('ok', true, 'duplicate', false, 'premium_until', v_until, 'days', v_days);
end $$;

-- p = {charge_id}. What the admin refund needs (the Telegram user id); never the payload of other users.
create or replace function public.caspier_payment_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare r public.casper_star_payments%rowtype;
begin
  select * into r from public.casper_star_payments where charge_id = p->>'charge_id';
  if not found then return jsonb_build_object('found', false); end if;
  return jsonb_build_object('found', true, 'tg_id', r.tg_id, 'amount', r.amount, 'days', r.days, 'created_at', r.created_at, 'refunded_at', r.refunded_at);
end $$;

-- p = {charge_id, by}. Marks the payment refunded once and takes its days back (never below "now").
create or replace function public.caspier_premium_refund(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare r public.casper_star_payments%rowtype; v_until timestamptz;
begin
  select * into r from public.casper_star_payments where charge_id = p->>'charge_id' for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if r.refunded_at is not null then return jsonb_build_object('ok', true, 'already', true, 'tg_id', r.tg_id); end if;
  update public.casper_star_payments set refunded_at = now(), refunded_by = left(p->>'by', 40) where charge_id = r.charge_id;
  update public.casper_premium set premium_until = greatest(now(), premium_until - make_interval(days => r.days)), updated_at = now()
   where tg_id = r.tg_id and premium_until is not null returning premium_until into v_until;
  return jsonb_build_object('ok', true, 'already', false, 'tg_id', r.tg_id, 'premium_until', v_until);
end $$;

-- ---------------------------------------------------------------- platform sign-in from the live bot's members
-- p = {tg_id, phone_hash, phone_mask}. Only a Telegram account that exists in casper_members gets a platform account.
-- The platform account's own status stays 'approved' (an admin can still suspend it); whether it may ENTER is decided
-- on every request by caspier_session_get from the live bot's data.
create or replace function public.caspier_platform_link(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_tg bigint; v_user uuid; v_status text; acc jsonb;
begin
  begin v_tg := (p->>'tg_id')::bigint; exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  if v_tg is null or v_tg <= 0 or coalesce(p->>'phone_hash', '') = '' then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  acc := public.caspier_member_access(jsonb_build_object('tg_id', v_tg::text));
  if not coalesce((acc->>'member')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'not_member'); end if;
  perform pg_advisory_xact_lock(hashtextextended('caspier-link|' || v_tg::text, 0));
  select l.user_id into v_user from public.tg_links l where l.tg_id = v_tg;
  if v_user is null then
    insert into public.users (phone_hash, phone_mask, status, status_by)
    values (p->>'phone_hash', left(coalesce(nullif(p->>'phone_mask', ''), 'تلگرام'), 32), 'approved', 'caspier-bot')
    on conflict (phone_hash) do update set last_login_at = now()
    returning id into v_user;
    insert into public.tg_links (tg_id, user_id) values (v_tg, v_user)
    on conflict (tg_id) do update set user_id = excluded.user_id, last_seen_at = now();
  end if;
  update public.users set last_login_at = now() where id = v_user returning status into v_status;
  return jsonb_build_object('ok', true, 'user_id', v_user, 'status', v_status, 'access', coalesce((acc->>'access')::boolean, false));
end $$;

-- p = {token_hash, idle_seconds}. session_get + the LIVE decision: approved only while the bot says "access".
-- A platform account without a Telegram link never gets in (there is no other door in the bridged platform).
create or replace function public.caspier_session_get(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare s jsonb; v_tg bigint; acc jsonb; prem jsonb; v_status text;
begin
  s := public.session_get(p);
  if s is null then return null; end if;
  select tg_id into v_tg from public.tg_links where user_id = (s->>'user_id')::uuid;
  if v_tg is null then
    return s || jsonb_build_object('status', 'rejected', 'position', null, 'tg_id', null, 'live', jsonb_build_object('member', false, 'access', false));
  end if;
  acc := public.caspier_member_access(jsonb_build_object('tg_id', v_tg::text));
  prem := public.caspier_premium_status(jsonb_build_object('tg_id', v_tg::text));
  v_status := case when s->>'status' in ('suspended', 'rejected') then s->>'status'
                   when coalesce((acc->>'access')::boolean, false) then 'approved'
                   when coalesce((acc->>'member')::boolean, false) then 'pending'
                   else 'rejected' end;
  return s || jsonb_build_object('status', v_status, 'position', null, 'tg_id', v_tg::text, 'live', acc,
    'premium_until', prem->'premium_until', 'premium_active', coalesce((prem->>'active')::boolean, false));
end $$;

-- ---------------------------------------------------------------- grants (the new functions)
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.proname ~ '^caspier_'
  loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;
