-- ============================================================================
-- 003 — admin broadcasts: message a segment of the people (or everybody) from the Telegram admin console.
-- Run AFTER 002 (db/ALL.sql is all of them, in order). Idempotent: safe to run twice.
--
-- Same rules as 001/002: RLS on, no policies, every function SECURITY DEFINER, executable by service_role ONLY.
-- Design in one paragraph: a job is a message + the audience rule (stored as 'audience') that chose its people. Pressing "send" FREEZES the audience into bc_targets
-- (one row per person, with the few numbers the text may mention), so every person is addressed at most once, the count the admin confirmed
-- is the count that is sent to, and a broadcast can be paused, resumed or cancelled. Workers take small batches with a 90-second lease
-- (FOR UPDATE SKIP LOCKED), so two workers never send the same row; results are written back in small chunks.
-- People who pressed "mute" (tg_links.announce_ok = false) and people who blocked the bot (tg_links.blocked) are never in an audience.
-- ============================================================================

alter table public.tg_links add column if not exists announce_ok boolean not null default true;

create table if not exists public.bc_jobs (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  created_by  text        not null,
  status      text        not null default 'draft',
  audience    jsonb       not null default '{}'::jsonb,
  body        text        not null,
  button_text text,
  button_url  text,
  total       int         not null default 0,
  sent        int         not null default 0,
  blocked     int         not null default 0,
  failed      int         not null default 0,
  skipped     int         not null default 0,
  notify_chat bigint,
  notify_msg  bigint,
  started_at  timestamptz,
  finished_at timestamptz,
  updated_at  timestamptz not null default now(),
  constraint bc_status_chk check (status in ('draft','sending','paused','done','cancelled')),
  constraint bc_body_len   check (char_length(body) between 1 and 3500),
  constraint bc_btn_len    check ((button_text is null or char_length(button_text) <= 40) and (button_url is null or char_length(button_url) <= 400))
);
create index if not exists bc_jobs_status_idx on public.bc_jobs (status, updated_at);

create table if not exists public.bc_targets (
  job_id        uuid        not null references public.bc_jobs(id) on delete cascade,
  seq           int         not null,
  tg_id         bigint      not null,
  user_id       uuid        not null,
  vars          jsonb       not null default '{}'::jsonb,
  state         text        not null default 'queued',
  attempts      smallint    not null default 0,
  claimed_until timestamptz,
  error         text,
  done_at       timestamptz,
  primary key (job_id, seq),
  constraint bc_target_state_chk check (state in ('queued','sent','blocked','failed','skipped'))
);
create index if not exists bc_targets_queue_idx on public.bc_targets (job_id, state, seq);

alter table public.bc_jobs    enable row level security;
alter table public.bc_targets enable row level security;

-- ---------------------------------------------------------------- who is in the audience (the ONLY place that decides)
-- filter keys (all optional): status [text...] (default ['approved']) · joined_days n · idle_days n · active_days n · exam_days n
create or replace function public.admin_bc_rows(f jsonb) returns table (r_user uuid, r_tg bigint, r_vars jsonb)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_status text[];
  v_joined int := nullif(f->>'joined_days', '')::int;
  v_idle   int := nullif(f->>'idle_days', '')::int;
  v_active int := nullif(f->>'active_days', '')::int;
  v_exam   int := nullif(f->>'exam_days', '')::int;
begin
  v_status := case when jsonb_typeof(f->'status') = 'array' then array(select jsonb_array_elements_text(f->'status')) else array[]::text[] end;
  if coalesce(array_length(v_status, 1), 0) = 0 then v_status := array['approved']; end if;
  return query
    select u.id, l.tg_id,
           jsonb_build_object(
             'name',   nullif(pn.doc->'stats'->>'name', ''),
             'streak', pn.doc->'stats'->'streak',
             'goal',   pn.doc->'goal'->'v',
             'exam',   case when pn.doc->'exam'->>'v' ~ '^\d{4}-\d{2}-\d{2}$' then pn.doc->'exam'->>'v' end)
      from public.users u
      join public.tg_links l on l.user_id = u.id
      left join public.panels pn on pn.user_id = u.id
     where l.blocked = false and l.announce_ok = true
       and u.status = any (v_status)
       and (v_joined is null or u.created_at >= now() - make_interval(days => v_joined))
       and (v_idle   is null or l.last_seen_at <  now() - make_interval(days => v_idle))
       and (v_active is null or l.last_seen_at >= now() - make_interval(days => v_active))
       and (v_exam   is null or (case when pn.doc->'exam'->>'v' ~ '^\d{4}-\d{2}-\d{2}$' then (pn.doc->'exam'->>'v')::date end)
                                 between current_date and current_date + v_exam)
     order by u.signup_seq
     limit 5000;
end $$;

create or replace function public.admin_bc_audience(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_n int; v_s jsonb;
begin
  select count(*) into v_n from public.admin_bc_rows(p->'filter');
  select coalesce(jsonb_agg(q.m), '[]'::jsonb) into v_s
    from (select u.phone_mask as m from public.admin_bc_rows(p->'filter') r join public.users u on u.id = r.r_user limit 3) q;
  return jsonb_build_object('count', v_n, 'sample', v_s);
end $$;

-- ---------------------------------------------------------------- jobs
create or replace function public.admin_bc_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  insert into public.bc_jobs (created_by, audience, body, button_text, button_url)
  values (coalesce(p->>'by', 'admin'), coalesce(p->'filter', '{}'::jsonb), p->>'body', nullif(p->>'button_text', ''), nullif(p->>'button_url', ''))
  returning id into v_id;
  return jsonb_build_object('ok', true, 'job_id', v_id);
end $$;

-- freeze the audience and start: only a draft can start, exactly once
create or replace function public.admin_bc_start(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare j public.bc_jobs; v_n int;
begin
  select * into j from public.bc_jobs where id = (p->>'job_id')::uuid for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if j.status <> 'draft' then return jsonb_build_object('ok', false, 'error', 'not_draft'); end if;
  insert into public.bc_targets (job_id, seq, tg_id, user_id, vars)
    select j.id, (row_number() over ())::int, r.r_tg, r.r_user, r.r_vars from public.admin_bc_rows(j.audience) r;
  get diagnostics v_n = row_count;
  if v_n = 0 then return jsonb_build_object('ok', false, 'error', 'empty'); end if;
  update public.bc_jobs
     set status = 'sending', total = v_n, started_at = now(), updated_at = now(),
         notify_chat = nullif(p->>'notify_chat', '')::bigint, notify_msg = nullif(p->>'notify_msg', '')::bigint
   where id = j.id;
  return jsonb_build_object('ok', true, 'total', v_n);
end $$;

-- take the next batch (lease 90 s). Only a job that is "sending" hands out work.
create or replace function public.admin_bc_claim(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare j public.bc_jobs; v_rows jsonb; v_n int := least(50, greatest(1, coalesce((p->>'n')::int, 20)));
begin
  select * into j from public.bc_jobs where id = (p->>'job_id')::uuid;
  if not found then return jsonb_build_object('ok', false, 'status', 'gone', 'rows', '[]'::jsonb); end if;
  if j.status <> 'sending' then return jsonb_build_object('ok', false, 'status', j.status, 'rows', '[]'::jsonb); end if;
  -- somebody who muted announcements (or blocked the bot) AFTER the audience was frozen is skipped, never messaged
  update public.bc_targets t set state = 'skipped', error = 'muted_or_blocked', done_at = now(), claimed_until = null
   where t.job_id = j.id and t.state = 'queued'
     and exists (select 1 from public.tg_links l where l.tg_id = t.tg_id and (l.announce_ok = false or l.blocked = true));
  with c as (
    select t.seq from public.bc_targets t
     where t.job_id = j.id and t.state = 'queued' and (t.claimed_until is null or t.claimed_until < now())
     order by t.seq limit v_n for update skip locked
  ), u as (
    update public.bc_targets t set claimed_until = now() + interval '90 seconds', attempts = t.attempts + 1
      from c where t.job_id = j.id and t.seq = c.seq
    returning t.seq, t.tg_id, t.user_id, t.vars, t.attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object('seq', u.seq, 'tg_id', u.tg_id, 'user_id', u.user_id, 'vars', u.vars, 'attempts', u.attempts) order by u.seq), '[]'::jsonb)
    into v_rows from u;
  return jsonb_build_object('ok', true, 'status', j.status, 'rows', v_rows,
    'job', jsonb_build_object('id', j.id, 'body', j.body, 'button_text', j.button_text, 'button_url', j.button_url,
                              'notify_chat', j.notify_chat, 'notify_msg', j.notify_msg));
end $$;

-- write results back. state: sent | blocked | failed | skipped (final) · release (give the row back now, unchanged)
create or replace function public.admin_bc_report(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_job uuid := (p->>'job_id')::uuid; v_left int; v_flip int := 0; j public.bc_jobs;
begin
  update public.bc_targets t
     set state = r.state, error = left(r.error, 120), done_at = now(), claimed_until = null
    from jsonb_to_recordset(coalesce(p->'results', '[]'::jsonb)) as r(seq int, state text, error text)
   where t.job_id = v_job and t.seq = r.seq and t.state = 'queued' and r.state in ('sent', 'blocked', 'failed', 'skipped');
  update public.bc_targets t
     set claimed_until = null
    from jsonb_to_recordset(coalesce(p->'results', '[]'::jsonb)) as r(seq int, state text, error text)
   where t.job_id = v_job and t.seq = r.seq and t.state = 'queued' and r.state = 'release';
  update public.tg_links l set blocked = true
    from public.bc_targets t
   where t.job_id = v_job and t.state = 'blocked' and t.tg_id = l.tg_id and t.done_at >= now() - interval '1 minute';
  update public.bc_jobs b
     set sent    = (select count(*) from public.bc_targets where job_id = b.id and state = 'sent'),
         blocked = (select count(*) from public.bc_targets where job_id = b.id and state = 'blocked'),
         failed  = (select count(*) from public.bc_targets where job_id = b.id and state = 'failed'),
         skipped = (select count(*) from public.bc_targets where job_id = b.id and state = 'skipped'),
         updated_at = now()
   where b.id = v_job;
  select count(*) into v_left from public.bc_targets where job_id = v_job and state = 'queued';
  if v_left = 0 then
    update public.bc_jobs set status = 'done', finished_at = coalesce(finished_at, now()), updated_at = now()
     where id = v_job and status in ('sending', 'paused');
    get diagnostics v_flip = row_count;        -- 1 only for the single call that really finished the job (so the "done" message is sent once)
  end if;
  select * into j from public.bc_jobs where id = v_job;
  if not found then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'left', v_left, 'finished_now', v_flip > 0, 'job', to_jsonb(j) - 'audience' - 'body');
end $$;

create or replace function public.admin_bc_status(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare j public.bc_jobs; v_left int; v_err jsonb;
begin
  select * into j from public.bc_jobs where id = (p->>'job_id')::uuid;
  if not found then return null; end if;
  select count(*) into v_left from public.bc_targets where job_id = j.id and state = 'queued';
  select coalesce(jsonb_agg(e), '[]'::jsonb) into v_err
    from (select coalesce(error, '?') as reason, count(*) as n from public.bc_targets
           where job_id = j.id and state in ('failed', 'blocked') group by 1 order by 2 desc limit 3) e;
  return jsonb_build_object('job', to_jsonb(j), 'left', v_left, 'errors', v_err);
end $$;

-- op: pause (sending -> paused) · resume (paused -> sending) · cancel (draft | sending | paused -> cancelled)
create or replace function public.admin_bc_set(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare j public.bc_jobs; v_op text := p->>'op'; v_new text;
begin
  select * into j from public.bc_jobs where id = (p->>'job_id')::uuid for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  v_new := case
    when v_op = 'pause'  and j.status = 'sending' then 'paused'
    when v_op = 'resume' and j.status = 'paused'  then 'sending'
    when v_op = 'cancel' and j.status in ('draft', 'sending', 'paused') then 'cancelled'
    else null end;
  if v_new is null then return jsonb_build_object('ok', false, 'error', 'wrong_state', 'status', j.status); end if;
  update public.bc_jobs set status = v_new, updated_at = now(), finished_at = case when v_new = 'cancelled' then now() else finished_at end where id = j.id;
  return jsonb_build_object('ok', true, 'status', v_new);
end $$;

-- also remember where the live progress message is (re-posted when an admin opens a job again)
create or replace function public.admin_bc_notify(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.bc_jobs set notify_chat = nullif(p->>'chat', '')::bigint, notify_msg = nullif(p->>'msg', '')::bigint where id = (p->>'job_id')::uuid;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.admin_bc_list(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  return coalesce((select jsonb_agg(r) from (
    select id, created_at, status, total, sent, blocked, failed, left(body, 40) as head
      from public.bc_jobs where status <> 'draft' order by created_at desc limit least(10, greatest(1, coalesce((p->>'limit')::int, 5)))) r), '[]'::jsonb);
end $$;

-- jobs that say "sending" but nobody has touched for a while (a worker chain that broke): the bot restarts them from ordinary traffic
create or replace function public.admin_bc_stale(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  return coalesce((select jsonb_agg(id) from (
    select id from public.bc_jobs
     where status = 'sending' and updated_at < now() - make_interval(secs => least(600, greatest(10, coalesce((p->>'older_than')::int, 30))))
     order by updated_at limit 3) s), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- the person's own switch ("don't send me announcements")
create or replace function public.tg_announce_set(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.tg_links set announce_ok = coalesce((p->>'ok')::boolean, true) where tg_id = (p->>'tg_id')::bigint;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------- housekeeping: old finished jobs go away after 90 days
create or replace function public.admin_bc_purge(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v int;
begin
  delete from public.bc_jobs where status in ('done', 'cancelled') and coalesce(finished_at, updated_at) < now() - interval '90 days';
  get diagnostics v = row_count;
  return jsonb_build_object('ok', true, 'deleted', v);
end $$;

-- ---------------------------------------------------------------- grants (the new functions)
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.proname ~ '^(admin_bc_|tg_announce_)'
  loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;
