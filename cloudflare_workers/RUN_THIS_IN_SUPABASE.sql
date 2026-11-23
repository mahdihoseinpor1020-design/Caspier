-- ============================================================================
-- Caspier Waitlist · Complete Supabase PostgreSQL Schema & Security Policies
-- Safe & idempotent: can be run multiple times in Supabase SQL Editor.
-- ============================================================================

-- 1) Primary waitlist users table
create table if not exists public.maz_waitlist (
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
  referred_by text references public.maz_waitlist(telegram_user_id) on delete set null,
  consent_at timestamptz,
  verified_at timestamptz,
  invite_at timestamptz,
  session_version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ensure columns exist if upgrading an older maz_waitlist table
alter table public.maz_waitlist add column if not exists invite_at timestamptz;
alter table public.maz_waitlist add column if not exists session_version integer not null default 1;
alter table public.maz_waitlist add column if not exists lang text;
alter table public.maz_waitlist add column if not exists consent_at timestamptz;
alter table public.maz_waitlist add column if not exists verified_at timestamptz;
alter table public.maz_waitlist add column if not exists created_at timestamptz not null default now();
alter table public.maz_waitlist add column if not exists updated_at timestamptz not null default now();

create index if not exists idx_maz_waitlist_status_verified_at
  on public.maz_waitlist (status, verified_at);

create index if not exists idx_maz_waitlist_phone
  on public.maz_waitlist (phone_number)
  where phone_number is not null;

create index if not exists idx_maz_waitlist_referred_by
  on public.maz_waitlist (referred_by)
  where referred_by is not null;

-- 2) Key-value runtime store (public_url, bot_mode, tg_offset, cron timestamps, rate limits, app_download_url)
create table if not exists public.maz_kv (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- 3) Broadcast campaigns table
create table if not exists public.maz_broadcasts (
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

create index if not exists idx_maz_broadcasts_status_sched
  on public.maz_broadcasts (status, scheduled_at);

-- 4) Per-recipient broadcast delivery queue
create table if not exists public.maz_broadcast_targets (
  id bigserial primary key,
  broadcast_id bigint not null references public.maz_broadcasts(id) on delete cascade,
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

create index if not exists idx_maz_bt_broadcast_status
  on public.maz_broadcast_targets (broadcast_id, status);

-- 5) Admin audit trail
create table if not exists public.maz_audit_log (
  id bigserial primary key,
  admin_email text not null,
  action text not null,
  target_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_maz_audit_created_at
  on public.maz_audit_log (created_at desc);

-- ============================================================================
-- Strict Row-Level Security (Zero public/anon access — Service Role / Workers only)
-- ============================================================================
alter table public.maz_waitlist enable row level security;
alter table public.maz_kv enable row level security;
alter table public.maz_broadcasts enable row level security;
alter table public.maz_broadcast_targets enable row level security;
alter table public.maz_audit_log enable row level security;

revoke all on public.maz_waitlist from anon, authenticated;
revoke all on public.maz_kv from anon, authenticated;
revoke all on public.maz_broadcasts from anon, authenticated;
revoke all on public.maz_broadcast_targets from anon, authenticated;
revoke all on public.maz_audit_log from anon, authenticated;
