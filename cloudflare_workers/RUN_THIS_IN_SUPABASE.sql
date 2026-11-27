-- ============================================================================
-- Caspier Core & Selective Admission · Complete Supabase PostgreSQL Schema
-- Safe & idempotent: can be run multiple times in Supabase SQL Editor.
-- Automatically upgrades legacy tables to casper_* without losing existing rows.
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
  on public.casper_members (status, verified_at);

create index if not exists idx_casper_members_phone
  on public.casper_members (phone_number)
  where phone_number is not null;

create index if not exists idx_casper_members_referred_by
  on public.casper_members (referred_by)
  where referred_by is not null;

create index if not exists idx_casper_members_screening_stage
  on public.casper_members (screening_stage, total_score desc);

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

-- 3) Transactional Outbox for reliable webhook-free message delivery & retries
create table if not exists public.casper_outbox (
  id bigserial primary key,
  target_chat_id text not null,
  kind text not null default 'telegram_message',
  payload jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'blocked', 'failed')),
  attempts integer not null default 0,
  next_retry_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text,
  dedup_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_casper_outbox_pending
  on public.casper_outbox (status, next_retry_at, id);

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
  on public.casper_broadcast_targets (broadcast_id, status);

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
