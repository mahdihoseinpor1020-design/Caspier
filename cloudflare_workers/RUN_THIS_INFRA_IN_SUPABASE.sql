-- =====================================================================================================================
-- Caspier — infrastructure & stability (usage meter, quota guard, client error reports, admin stats)
-- ---------------------------------------------------------------------------------------------------------------------
-- Run ONCE in Supabase → SQL Editor (safe to run again: every statement is idempotent). Adds only NEW objects:
--   tables    infra_usage, infra_client_errors, infra_client_error_days
--   functions infra_usage_add, infra_usage_get, infra_client_error_add, infra_admin_stats, infra_purge
-- It touches no existing table or function. The bot, the admin panel and the platform work WITHOUT this file
-- (counters fall back to casper_kv / rate counters, the database size is simply unknown); with it they get atomic
-- counters, the real database size for the quota guard, and the client-error numbers in the admin stats card.
-- Free plan: the tables stay tiny (one row per metric per day; one row per distinct error) and are purged
-- (usage after 90 days, errors after 30 days).
-- Every function is SECURITY DEFINER, callable by service_role only (the Workers); anon / authenticated get nothing,
-- and row level security is on for every table (no policies = no direct access through the public API).
-- =====================================================================================================================

create table if not exists public.infra_usage (
  day        date        not null,
  metric     text        not null check (metric ~ '^[a-z]{2,8}\.[a-z_]{2,24}$'),
  n          bigint      not null default 0,
  updated_at timestamptz not null default now(),
  primary key (day, metric)
);

create table if not exists public.infra_client_errors (
  fp         text        primary key check (fp ~ '^[0-9a-f]{16,64}$'),
  kind       text        not null default 'error',
  message    text        not null default '',
  source     text        not null default '',
  line       integer     not null default 0,
  col        integer     not null default 0,
  build      text        not null default '',
  total      bigint      not null default 0,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);
create index if not exists infra_client_errors_last_seen on public.infra_client_errors (last_seen desc);

create table if not exists public.infra_client_error_days (
  day date   not null,
  fp  text   not null,
  n   bigint not null default 0,
  primary key (day, fp)
);

alter table public.infra_usage             enable row level security;
alter table public.infra_client_errors     enable row level security;
alter table public.infra_client_error_days enable row level security;
revoke all on public.infra_usage, public.infra_client_errors, public.infra_client_error_days from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.infra_usage, public.infra_client_errors, public.infra_client_error_days from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.infra_usage, public.infra_client_errors, public.infra_client_error_days from authenticated; end if;
end $$;

-- p = {day: 'YYYY-MM-DD' (Tehran day), add: {"bot.req": 512, "app.ai": 3, ...}}  → atomic increments
create or replace function public.infra_usage_add(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare d date; k text; v text; n int := 0;
begin
  begin d := (p->>'day')::date; exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_day'); end;
  if d is null or d < current_date - 2 or d > current_date + 2 then return jsonb_build_object('ok', false, 'reason', 'bad_day'); end if;
  if jsonb_typeof(p->'add') <> 'object' then return jsonb_build_object('ok', false, 'reason', 'bad_add'); end if;
  for k, v in select key, value from jsonb_each_text(p->'add') loop
    continue when k !~ '^[a-z]{2,8}\.[a-z_]{2,24}$' or v !~ '^[0-9]{1,8}$';
    n := n + 1; exit when n > 40;
    insert into public.infra_usage as u (day, metric, n) values (d, k, v::bigint)
      on conflict (day, metric) do update set n = u.n + excluded.n, updated_at = now();
  end loop;
  if random() < 0.01 then perform public.infra_purge('{}'::jsonb); end if;
  return jsonb_build_object('ok', true, 'metrics', n);
end $$;

-- p = {day} → {metrics: {...}, db_bytes, tables: [{name, bytes}] (the biggest casper_* / learn_* tables), client_errors_today}
create or replace function public.infra_usage_get(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare d date;
begin
  begin d := coalesce((p->>'day')::date, current_date); exception when others then d := current_date; end;
  return jsonb_build_object(
    'day', d,
    'metrics', coalesce((select jsonb_object_agg(metric, n) from public.infra_usage where day = d), '{}'::jsonb),
    'db_bytes', pg_database_size(current_database()),
    'tables', coalesce((select jsonb_agg(jsonb_build_object('name', t.relname, 'bytes', t.bytes, 'rows', t.rows) order by t.bytes desc)
                          from (select c.relname, pg_total_relation_size(c.oid) as bytes, greatest(c.reltuples, 0)::bigint as rows
                                  from pg_class c join pg_namespace s on s.oid = c.relnamespace
                                 where s.nspname = 'public' and c.relkind = 'r' and (c.relname like 'casper\_%' or c.relname like 'learn\_%')
                                 order by pg_total_relation_size(c.oid) desc limit 10) t), '[]'::jsonb),
    'client_errors_today', coalesce((select sum(n) from public.infra_client_error_days where day = d), 0));
end $$;

-- p = {fp, kind, message, source, line, col, build, day} — already scrubbed of personal data by the platform Worker
create or replace function public.infra_client_error_add(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare d date; f text := lower(coalesce(p->>'fp', ''));
begin
  if f !~ '^[0-9a-f]{16,64}$' then return jsonb_build_object('ok', false, 'reason', 'bad_fp'); end if;
  begin d := coalesce((p->>'day')::date, current_date); exception when others then d := current_date; end;
  if d < current_date - 2 or d > current_date + 2 then d := current_date; end if;
  insert into public.infra_client_errors as e (fp, kind, message, source, line, col, build, total)
  values (f, left(coalesce(p->>'kind', 'error'), 20), left(coalesce(p->>'message', ''), 200), left(coalesce(p->>'source', ''), 80),
          least(greatest(coalesce((p->>'line')::int, 0), 0), 10000000), least(greatest(coalesce((p->>'col')::int, 0), 0), 100000),
          left(coalesce(p->>'build', ''), 24), 1)
  on conflict (fp) do update set total = e.total + 1, last_seen = now(), build = excluded.build;
  insert into public.infra_client_error_days as x (day, fp, n) values (d, f, 1)
  on conflict (day, fp) do update set n = x.n + 1;
  return jsonb_build_object('ok', true);
exception when invalid_text_representation or numeric_value_out_of_range then
  return jsonb_build_object('ok', false, 'reason', 'bad_input');
end $$;

-- p = {} → the numbers the admin stats card shows
create or replace function public.infra_admin_stats(p jsonb default '{}'::jsonb) returns jsonb
language sql security definer set search_path = public, pg_temp
as $$
  with today as (select ((now() at time zone 'Asia/Tehran')::date) as d)
  select jsonb_build_object(
    'client_errors_today', coalesce((select sum(n) from public.infra_client_error_days, today where day = today.d), 0),
    'client_errors_7d',    coalesce((select sum(n) from public.infra_client_error_days, today where day > today.d - 7), 0),
    'client_error_kinds',  (select count(distinct fp) from public.infra_client_error_days, today where day > today.d - 7),
    'top_client_errors',   coalesce((select jsonb_agg(jsonb_build_object('message', e.message, 'source', e.source, 'line', e.line, 'n', s.n) order by s.n desc)
                                       from (select fp, sum(n) as n from public.infra_client_error_days, today where day > today.d - 7 group by fp order by 2 desc limit 5) s
                                       join public.infra_client_errors e on e.fp = s.fp), '[]'::jsonb),
    'db_mb',               round(pg_database_size(current_database()) / 1048576.0, 1),
    'requests_today',      coalesce((select sum(n) from public.infra_usage, today where day = today.d and metric like '%.req'), 0),
    'ai_today',            coalesce((select sum(n) from public.infra_usage, today where day = today.d and metric like '%.ai'), 0));
$$;

-- housekeeping (also called now and then by infra_usage_add)
create or replace function public.infra_purge(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare a int; b int; c int;
begin
  delete from public.infra_usage where day < current_date - 90;                         get diagnostics a = row_count;
  delete from public.infra_client_error_days where day < current_date - 30;             get diagnostics b = row_count;
  delete from public.infra_client_errors where last_seen < now() - interval '30 days';   get diagnostics c = row_count;
  return jsonb_build_object('usage', a, 'error_days', b, 'errors', c);
end $$;

-- only the Workers (service_role) may call these
do $$
declare r record;
begin
  for r in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('infra_usage_add', 'infra_usage_get', 'infra_client_error_add', 'infra_admin_stats', 'infra_purge') loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;

-- PostgREST picks the new functions up at once
notify pgrst, 'reload schema';
