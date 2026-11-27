-- ============================================================================
-- Caspier Core & Selective Admission · Complete Supabase PostgreSQL Schema
-- Safe & idempotent: can be run multiple times in Supabase SQL Editor.
-- Includes Million-User Scaling: Priority Outbox Locks, Composite Indexes & SQL RPCs.
-- ============================================================================

-- 0) One-time seamless upgrade of any legacy table names to casper_*
do $$
begin
  if to_regclass('public.maz_waitlist') is not null and to_regclass('public.casper_members') is null then
    alter table public.maz_waitlist rename to casper_members;
  end if;
  if to_regclass('public.maz_kv') is not null and to_regclass('public.casper_kv') is null then
    alter table public.maz_kv rename to casper_kv;
  end if;
  if to_regclass('public.maz_outbox') is not null and to_regclass('public.casper_outbox') is null then
    alter table public.maz_outbox rename to casper_outbox;
  end if;
  if to_regclass('public.maz_broadcasts') is not null and to_regclass('public.casper_broadcasts') is null then
    alter table public.maz_broadcasts rename to casper_broadcasts;
  end if;
  if to_regclass('public.maz_broadcast_targets') is not null and to_regclass('public.casper_broadcast_targets') is null then
    alter table public.maz_broadcast_targets rename to casper_broadcast_targets;
  end if;
  if to_regclass('public.maz_audit_log') is not null and to_regclass('public.casper_audit_log') is null then
    alter table public.maz_audit_log rename to casper_audit_log;
  end if;

  -- Clean up any incompatible legacy FK constraints from earlier runs
  if to_regclass('public.casper_member_notes') is not null and exists (
    select 1 from pg_constraint where conname = 'casper_member_notes_telegram_user_id_fkey'
  ) then
    alter table public.casper_member_notes drop constraint casper_member_notes_telegram_user_id_fkey;
  end if;
  if to_regclass('public.casper_relay_messages') is not null and exists (
    select 1 from pg_constraint where conname = 'casper_relay_messages_telegram_user_id_fkey'
  ) then
    alter table public.casper_relay_messages drop constraint casper_relay_messages_telegram_user_id_fkey;
  end if;
end $$;

-- 1) Primary member & selective admission dossier table
create table if not exists public.casper_members (
  telegram_user_id text primary key,
  first_name text,
  username text,
  lang text,
  status text not null default 'invited'
    check (status in ('invited', 'awaiting_contact', 'awaiting_otp', 'verified', 'declined')),
  phone_number text,
  otp_hash text,
  otp_expires_at timestamptz,
  attempts integer not null default 0,
  referred_by text references public.casper_members(telegram_user_id) on delete set null,
  consent_at timestamptz,
  verified_at timestamptz,
  invite_at timestamptz,
  session_version integer not null default 1,
  screening_stage text not null default 'not_started',
  screening_goal text,
  screening_motivation text,
  screening_evidence text,
  screening_commitment text,
  signal_score integer not null default 0,
  ai_score integer,
  ai_verdict text,
  ai_summary text,
  total_score integer not null default 0,
  screening_submitted_at timestamptz,
  admitted_at timestamptz,
  admitted_day text,
  app_access_granted boolean not null default false,
  policy_version text,
  policy_accepted_at timestamptz,
  policy_signature text,
  screening_invited boolean not null default false,
  screening_invited_at timestamptz,
  admin_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ensure columns exist if upgrading an existing database
alter table public.casper_members add column if not exists invite_at timestamptz;
alter table public.casper_members add column if not exists session_version integer not null default 1;
alter table public.casper_members add column if not exists lang text;
alter table public.casper_members add column if not exists consent_at timestamptz;
alter table public.casper_members add column if not exists verified_at timestamptz;
alter table public.casper_members add column if not exists screening_stage text not null default 'not_started';
alter table public.casper_members add column if not exists screening_goal text;
alter table public.casper_members add column if not exists screening_motivation text;
alter table public.casper_members add column if not exists screening_evidence text;
alter table public.casper_members add column if not exists screening_commitment text;
alter table public.casper_members add column if not exists signal_score integer not null default 0;
alter table public.casper_members add column if not exists ai_score integer;
alter table public.casper_members add column if not exists ai_verdict text;
alter table public.casper_members add column if not exists ai_summary text;
alter table public.casper_members add column if not exists total_score integer not null default 0;
alter table public.casper_members add column if not exists screening_submitted_at timestamptz;
alter table public.casper_members add column if not exists admitted_at timestamptz;
alter table public.casper_members add column if not exists admitted_day text;
alter table public.casper_members add column if not exists app_access_granted boolean not null default false;
alter table public.casper_members add column if not exists policy_version text;
alter table public.casper_members add column if not exists policy_accepted_at timestamptz;
alter table public.casper_members add column if not exists policy_signature text;
alter table public.casper_members add column if not exists screening_invited boolean not null default false;
alter table public.casper_members add column if not exists screening_invited_at timestamptz;
alter table public.casper_members add column if not exists admin_note text;
alter table public.casper_members add column if not exists created_at timestamptz not null default now();
alter table public.casper_members add column if not exists updated_at timestamptz not null default now();

create index if not exists idx_casper_members_status_verified_at
  on public.casper_members (status, verified_at, created_at desc);

create index if not exists idx_casper_members_created_desc
  on public.casper_members (created_at desc);

create index if not exists idx_casper_members_phone
  on public.casper_members (phone_number)
  where phone_number is not null;

create index if not exists idx_casper_members_referred_by
  on public.casper_members (referred_by)
  where referred_by is not null;

create index if not exists idx_casper_members_screening_stage
  on public.casper_members (screening_stage, total_score desc, created_at desc);

create index if not exists idx_casper_members_admitted_day
  on public.casper_members (admitted_day)
  where admitted_day is not null;

create index if not exists idx_casper_members_screening_invited
  on public.casper_members (screening_invited, created_at desc)
  where screening_invited = true;

-- 2) Key-value runtime & configuration store
create table if not exists public.casper_kv (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- 3) Transactional Priority Outbox (Atomic SKIP LOCKED claiming for parallel workers)
create table if not exists public.casper_outbox (
  id bigserial primary key,
  target_chat_id text not null,
  kind text not null default 'telegram_message',
  payload jsonb not null,
  priority smallint not null default 2,
  status text not null default 'pending',
  attempts integer not null default 0,
  next_retry_at timestamptz not null default now(),
  locked_by text,
  locked_until timestamptz,
  sent_at timestamptz,
  last_error text,
  dedup_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.casper_outbox add column if not exists priority smallint not null default 2;
alter table public.casper_outbox add column if not exists locked_by text;
alter table public.casper_outbox add column if not exists locked_until timestamptz;

do $$
declare
  cname text;
begin
  for cname in
    select conname from pg_constraint
    where conrelid = 'public.casper_outbox'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.casper_outbox drop constraint %I', cname);
  end loop;
  alter table public.casper_outbox
    add constraint casper_outbox_status_check
    check (status in ('pending', 'processing', 'sent', 'blocked', 'failed'));
end $$;

create index if not exists idx_casper_outbox_pending
  on public.casper_outbox (status, next_retry_at, id);

create index if not exists idx_casper_outbox_priority_claim
  on public.casper_outbox (status, priority, next_retry_at, id);

create index if not exists idx_casper_outbox_locked_until
  on public.casper_outbox (status, locked_until)
  where status = 'processing';

-- 4) Member workspace notes & studio briefs (Main App)
create table if not exists public.casper_member_notes (
  id bigserial primary key,
  telegram_user_id text not null,
  title text not null,
  body text not null,
  ai_analysis text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_casper_member_notes_user
  on public.casper_member_notes (telegram_user_id, updated_at desc);

-- 5) Two-way direct relay thread between admitted/applicant members & Admin Desk
create table if not exists public.casper_relay_messages (
  id bigserial primary key,
  telegram_user_id text not null,
  sender_role text not null check (sender_role in ('member', 'admin', 'system')),
  body text not null,
  delivered_to_tg boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_casper_relay_user
  on public.casper_relay_messages (telegram_user_id, created_at desc);

-- 6) Broadcast campaigns table
create table if not exists public.casper_broadcasts (
  id bigserial primary key,
  body text not null,
  photo_file_id text,
  button_text text,
  button_url text,
  statuses text[] not null default array['verified']::text[],
  joined_after timestamptz,
  joined_before timestamptz,
  html boolean not null default false,
  translations jsonb not null default '{}'::jsonb,
  status text not null default 'draft'
    check (status in ('draft', 'scheduled', 'sending', 'paused', 'done', 'cancelled')),
  scheduled_at timestamptz,
  created_by text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_casper_broadcasts_status_sched
  on public.casper_broadcasts (status, scheduled_at);

-- 7) Per-recipient broadcast delivery queue
create table if not exists public.casper_broadcast_targets (
  id bigserial primary key,
  broadcast_id bigint not null references public.casper_broadcasts(id) on delete cascade,
  telegram_user_id text not null,
  first_name text,
  lang text,
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'blocked', 'failed')),
  error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (broadcast_id, telegram_user_id)
);

create index if not exists idx_casper_bt_broadcast_status
  on public.casper_broadcast_targets (broadcast_id, status, id);

-- 8) Admin audit trail
create table if not exists public.casper_audit_log (
  id bigserial primary key,
  admin_email text not null,
  action text not null,
  target_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_casper_audit_created_at
  on public.casper_audit_log (created_at desc);

-- ============================================================================
-- 9) Server-Side SQL RPCs for Million-Scale Aggregation, Pagination & Locking
-- ============================================================================

create or replace function public.casper_member_snapshot(p_uid text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select coalesce(verified_at, updated_at, now()) as ts
    from public.casper_members
    where telegram_user_id = p_uid
    limit 1
  ),
  agg as (
    select
      count(*) filter (where status = 'verified') as total_verified,
      count(*) filter (
        where status = 'verified'
          and coalesce(verified_at, updated_at) <= (select ts from mine)
      ) as pos,
      count(*) filter (where status = 'verified' and referred_by = p_uid) as refs
    from public.casper_members
  )
  select jsonb_build_object(
    'total_verified', coalesce((select total_verified from agg), 0),
    'position', greatest(1, coalesce((select pos from agg), 1)),
    'referrals', coalesce((select refs from agg), 0)
  );
$$;

create or replace function public.casper_admin_stats()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with m_agg as (
    select
      count(*) filter (where status = 'invited') as invited,
      count(*) filter (where status in ('awaiting_contact', 'awaiting_otp')) as awaiting_contact,
      count(*) filter (where status = 'verified') as verified,
      count(*) filter (where status = 'declined') as declined,
      count(*) filter (where screening_stage = 'ready_for_admin') as ready_for_admin,
      count(*) filter (where screening_stage = 'needs_evidence') as needs_evidence,
      count(*) filter (where screening_stage = 'admitted') as admitted,
      count(*) filter (where screening_stage = 'rejected') as rejected,
      count(*) filter (where status = 'verified' and referred_by is not null) as referred
    from public.casper_members
  ),
  days as (
    select generate_series(
      (date_trunc('day', now() at time zone 'UTC') - interval '13 days')::date,
      (date_trunc('day', now() at time zone 'UTC'))::date,
      interval '1 day'
    )::date as d
  ),
  daily_counts as (
    select (verified_at at time zone 'UTC')::date as d, count(*)::int as n
    from public.casper_members
    where status = 'verified'
      and verified_at >= (date_trunc('day', now() at time zone 'UTC') - interval '13 days')
    group by 1
  ),
  daily_json as (
    select jsonb_agg(
      jsonb_build_object('d', to_char(days.d, 'YYYY-MM-DD'), 'n', coalesce(dc.n, 0))
      order by days.d
    ) as arr
    from days
    left join daily_counts dc on dc.d = days.d
  ),
  ob_agg as (
    select
      count(*) filter (where status in ('pending', 'processing')) as pending,
      count(*) filter (where status = 'sent') as sent,
      count(*) filter (where status = 'failed') as failed,
      count(*) filter (where status = 'blocked') as blocked
    from public.casper_outbox
  )
  select jsonb_build_object(
    'by_status', jsonb_build_object(
      'invited', coalesce((select invited from m_agg), 0),
      'awaiting_contact', coalesce((select awaiting_contact from m_agg), 0),
      'verified', coalesce((select verified from m_agg), 0),
      'declined', coalesce((select declined from m_agg), 0)
    ),
    'by_stage', jsonb_build_object(
      'ready_for_admin', coalesce((select ready_for_admin from m_agg), 0),
      'needs_evidence', coalesce((select needs_evidence from m_agg), 0),
      'admitted', coalesce((select admitted from m_agg), 0),
      'rejected', coalesce((select rejected from m_agg), 0)
    ),
    'referred', coalesce((select referred from m_agg), 0),
    'daily', coalesce((select arr from daily_json), '[]'::jsonb),
    'outbox_counts', jsonb_build_object(
      'pending', coalesce((select pending from ob_agg), 0),
      'sent', coalesce((select sent from ob_agg), 0),
      'failed', coalesce((select failed from ob_agg), 0),
      'blocked', coalesce((select blocked from ob_agg), 0)
    )
  );
$$;

create or replace function public.casper_curation_summary(p_today_day text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'today_admitted', count(*) filter (where screening_stage = 'admitted' and admitted_day = p_today_day),
    'counts', jsonb_build_object(
      'verified_waiting', count(*) filter (where status = 'verified' and (screening_stage = 'not_started' or screening_stage is null)),
      'ready_for_admin', count(*) filter (where screening_stage = 'ready_for_admin'),
      'needs_evidence', count(*) filter (where screening_stage = 'needs_evidence'),
      'admitted', count(*) filter (where screening_stage = 'admitted'),
      'rejected', count(*) filter (where screening_stage = 'rejected'),
      'in_progress', count(*) filter (where screening_stage in ('q_goal', 'q_motivation', 'q_evidence', 'q_commitment', 'under_review'))
    )
  )
  from public.casper_members;
$$;

create or replace function public.casper_claim_outbox(
  p_limit int default 25,
  p_worker_id text default 'worker',
  p_lease_sec int default 45,
  p_max_priority int default 3
)
returns setof public.casper_outbox
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with picked as (
    select id
    from public.casper_outbox
    where (
      (status = 'pending' and next_retry_at <= now() + interval '5 seconds')
      or (status = 'processing' and (locked_until is null or locked_until < now()))
    )
      and coalesce(priority, 2) <= p_max_priority
    order by coalesce(priority, 2) asc, id asc
    limit greatest(1, least(p_limit, 100))
    for update skip locked
  )
  update public.casper_outbox o
  set
    status = 'processing',
    locked_by = left(coalesce(p_worker_id, 'worker'), 64),
    locked_until = now() + make_interval(secs => greatest(10, least(p_lease_sec, 300))),
    updated_at = now()
  from picked
  where o.id = picked.id
  returning o.*;
end;
$$;

create or replace function public.casper_enqueue_broadcast_targets(
  p_broadcast_id bigint,
  p_statuses text[],
  p_after timestamptz default null,
  p_before timestamptz default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted_count integer := 0;
begin
  insert into public.casper_broadcast_targets (broadcast_id, telegram_user_id, first_name, lang, status)
  select
    p_broadcast_id,
    m.telegram_user_id,
    m.first_name,
    m.lang,
    'pending'
  from public.casper_members m
  where m.status = any(p_statuses)
    and (p_after is null or m.created_at >= p_after)
    and (p_before is null or m.created_at <= p_before)
  on conflict (broadcast_id, telegram_user_id) do nothing;

  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;

create or replace function public.casper_broadcasts_summary(p_limit int default 25)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with recent as (
    select id, body, status, (photo_file_id is not null) as photo, created_at
    from public.casper_broadcasts
    order by id desc
    limit greatest(1, least(p_limit, 100))
  ),
  counts as (
    select
      t.broadcast_id,
      count(*) filter (where t.status = 'pending') as pending,
      count(*) filter (where t.status = 'sent') as sent,
      count(*) filter (where t.status = 'blocked') as blocked,
      count(*) filter (where t.status = 'failed') as failed
    from public.casper_broadcast_targets t
    join recent r on r.id = t.broadcast_id
    group by t.broadcast_id
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'body', r.body,
        'status', r.status,
        'photo', r.photo,
        'created_at', r.created_at,
        'counts', jsonb_build_object(
          'pending', coalesce(c.pending, 0),
          'sent', coalesce(c.sent, 0),
          'blocked', coalesce(c.blocked, 0),
          'failed', coalesce(c.failed, 0)
        )
      )
      order by r.id desc
    ),
    '[]'::jsonb
  )
  from recent r
  left join counts c on c.broadcast_id = r.id;
$$;

-- ============================================================================
-- Strict Row-Level Security (Zero public/anon access — Service Role / Workers only)
-- ============================================================================
alter table public.casper_members enable row level security;
alter table public.casper_kv enable row level security;
alter table public.casper_outbox enable row level security;
alter table public.casper_member_notes enable row level security;
alter table public.casper_relay_messages enable row level security;
alter table public.casper_broadcasts enable row level security;
alter table public.casper_broadcast_targets enable row level security;
alter table public.casper_audit_log enable row level security;

revoke all on public.casper_members from anon, authenticated;
revoke all on public.casper_kv from anon, authenticated;
revoke all on public.casper_outbox from anon, authenticated;
revoke all on public.casper_member_notes from anon, authenticated;
revoke all on public.casper_relay_messages from anon, authenticated;
revoke all on public.casper_broadcasts from anon, authenticated;
revoke all on public.casper_broadcast_targets from anon, authenticated;
revoke all on public.casper_audit_log from anon, authenticated;

revoke all on function public.casper_member_snapshot(text) from anon, authenticated, public;
revoke all on function public.casper_admin_stats() from anon, authenticated, public;
revoke all on function public.casper_curation_summary(text) from anon, authenticated, public;
revoke all on function public.casper_claim_outbox(int, text, int, int) from anon, authenticated, public;
revoke all on function public.casper_enqueue_broadcast_targets(bigint, text[], timestamptz, timestamptz) from anon, authenticated, public;
revoke all on function public.casper_broadcasts_summary(int) from anon, authenticated, public;

grant execute on function public.casper_member_snapshot(text) to service_role;
grant execute on function public.casper_admin_stats() to service_role;
grant execute on function public.casper_curation_summary(text) to service_role;
grant execute on function public.casper_claim_outbox(int, text, int, int) to service_role;
grant execute on function public.casper_enqueue_broadcast_targets(bigint, text[], timestamptz, timestamptz) to service_role;
grant execute on function public.casper_broadcasts_summary(int) to service_role;
