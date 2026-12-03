-- ============================================================================
-- OPTIONAL · Broadcast table columns (additive only, safe to run any number of times)
--
-- Why: the live casper_broadcasts table is the legacy maz_broadcasts table renamed by RUN_THIS_IN_SUPABASE.sql.
-- Because that script uses "create table if not exists", the newer columns (html, started_at, updated_at) were never
-- added, and every "create broadcast" in the admin panel failed with "Supabase HTTP 400". The admin/bot workers now
-- work WITHOUT this script (they drop unknown columns automatically), so running it is optional. It only ADDS
-- columns; it never drops, renames or rewrites anything, and it does not touch casper_members.
--
-- Supabase -> SQL Editor -> New query -> paste this file -> Run.
-- ============================================================================

alter table public.casper_broadcasts add column if not exists html boolean not null default false;
alter table public.casper_broadcasts add column if not exists started_at timestamptz;
alter table public.casper_broadcasts add column if not exists updated_at timestamptz not null default now();
alter table public.casper_broadcasts add column if not exists translations jsonb not null default '{}'::jsonb;
alter table public.casper_broadcasts add column if not exists created_by text;

-- legacy rows that used parse_mode = 'HTML' keep rendering as HTML
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'casper_broadcasts' and column_name = 'parse_mode') then
    execute 'update public.casper_broadcasts set html = true where parse_mode = ''HTML'' and html = false';
  end if;
end $$;

create index if not exists idx_casper_bt_pending_lease
  on public.casper_broadcast_targets (broadcast_id, status, id);

notify pgrst, 'reload schema';
