-- ============================================================================
-- RUN_THIS_CHATS_IN_SUPABASE.sql — every student's conversations with کاسپیر, kept on the server.
--
-- Paste this WHOLE file into Supabase -> SQL Editor -> New query -> Run.
-- Run it AFTER RUN_THIS_PLATFORM_IN_SUPABASE.sql (it needs public.users). NEVER re-run RUN_THIS_IN_SUPABASE.sql for this.
--
--  * ADDITIVE ONLY: one new table (app_chats) and new functions chats_*. Nothing existing is changed.
--  * Idempotent: safe to run again (create … if not exists, create or replace).
--  * Same rules as the platform: RLS on with NO policies (anon/authenticated can read nothing), SECURITY DEFINER,
--    pinned search_path, executable by service_role ONLY. The Worker passes the user id from the signed-in session,
--    never from the browser, and every function filters by it: one account can never see another account's chats.
--  * The primary key is (user_id, id): a thread id is only meaningful inside its own account.
--  * Deleting the account (account_delete deletes public.users) deletes its chats too (on delete cascade).
--  * Compact: plain text only, at most 80 messages × 1600 characters per thread, 200 threads per account. No audio.
--  * Until this file is run the app keeps working exactly as before (chats stay on the device only).
-- ============================================================================

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'Caspier chats: public.users was not found. Run RUN_THIS_PLATFORM_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.app_chats') is not null and not exists (
       select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_chats' and column_name = 'msgs') then
    raise exception 'Caspier chats preflight: a table public.app_chats already exists and is not the chats table. Nothing was changed.';
  end if;
end $$;

create table if not exists public.app_chats (
  user_id     uuid not null references public.users(id) on delete cascade,
  id          uuid not null,
  kind        text not null default 'coach' check (kind in ('coach', 'tutor', 'counselor', 'assistant')),
  title       text not null default '' check (char_length(title) <= 60),
  created_ms  bigint not null default 0,
  updated_ms  bigint not null default 0,
  n           int not null default 0 check (n between 0 and 80),
  msgs        jsonb not null default '[]'::jsonb check (jsonb_typeof(msgs) = 'array' and pg_column_size(msgs) <= 200000),
  saved_at    timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists app_chats_user_updated on public.app_chats (user_id, updated_ms desc);

alter table public.app_chats enable row level security;
revoke all on public.app_chats from public, anon, authenticated;

-- ------------------------------------------------------------- functions --
-- p = {user_id, before?: ms (exclusive), limit?: 1..20}  ->  {threads:[{id,kind,title,at,up,m}], next: ms|null}
create or replace function public.chats_list(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid;
        v_before bigint := nullif(p->>'before', '')::bigint;
        v_limit int := least(greatest(coalesce(nullif(p->>'limit', '')::int, 10), 1), 20);
        v_rows jsonb; v_next bigint; v_more int;
begin
  if v_user is null then return jsonb_build_object('threads', '[]'::jsonb, 'next', null); end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'title', x.title, 'at', x.created_ms, 'up', x.updated_ms, 'm', x.msgs)
                            order by x.updated_ms desc, x.id), '[]'::jsonb), min(x.updated_ms)
    into v_rows, v_next
    from (select c.id, c.kind, c.title, c.created_ms, c.updated_ms, c.msgs from public.app_chats c
           where c.user_id = v_user and (v_before is null or c.updated_ms < v_before)
           order by c.updated_ms desc, c.id limit v_limit) x;
  select count(*) into v_more from (select 1 from public.app_chats c
     where c.user_id = v_user and (v_before is null or c.updated_ms < v_before) limit v_limit + 1) y;
  if v_more <= v_limit then v_next := null; end if;
  return jsonb_build_object('threads', v_rows, 'next', v_next);
end $$;

-- p = {user_id, id, kind, title, at, up, m:[{r:'u'|'a', t, at, s?}]}  ->  {ok, n}
create or replace function public.chats_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; v_id uuid := (p->>'id')::uuid;
        v_kind text := coalesce(nullif(p->>'kind', ''), 'coach'); v_m jsonb; v_n int;
begin
  if v_user is null or v_id is null then return jsonb_build_object('ok', false, 'reason', 'bad_id'); end if;
  if v_kind not in ('coach', 'tutor', 'counselor', 'assistant') then v_kind := 'coach'; end if;
  select coalesce(jsonb_agg(e order by o), '[]'::jsonb) into v_m from (
    select o, jsonb_strip_nulls(jsonb_build_object('r', case when e->>'r' = 'u' then 'u' else 'a' end,
             't', left(e->>'t', 1600), 'at', coalesce(nullif(e->>'at', '')::bigint, 0), 's', left(e->>'s', 40))) e
      from jsonb_array_elements(case when jsonb_typeof(p->'m') = 'array' then p->'m' else '[]'::jsonb end) with ordinality a(e, o)
     where jsonb_typeof(e) = 'object' and coalesce(e->>'t', '') <> ''
     order by o desc limit 80) s;
  v_n := jsonb_array_length(v_m);
  insert into public.app_chats as c (user_id, id, kind, title, created_ms, updated_ms, n, msgs, saved_at)
  values (v_user, v_id, v_kind, left(coalesce(p->>'title', ''), 60), coalesce(nullif(p->>'at', '')::bigint, 0),
          coalesce(nullif(p->>'up', '')::bigint, 0), v_n, v_m, now())
  on conflict (user_id, id) do update set kind = excluded.kind, title = excluded.title, updated_ms = greatest(c.updated_ms, excluded.updated_ms),
          n = excluded.n, msgs = excluded.msgs, saved_at = now()
   where c.user_id = v_user;
  -- at most 200 threads per account: the oldest go first
  delete from public.app_chats d where d.user_id = v_user and d.id in (
    select id from public.app_chats where user_id = v_user order by updated_ms desc offset 200);
  return jsonb_build_object('ok', true, 'n', v_n);
end $$;

-- p = {user_id, id?}  ->  {ok, deleted}. Without id: every chat of that account.
create or replace function public.chats_delete(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; v_id uuid := nullif(p->>'id', '')::uuid; v_d int;
begin
  if v_user is null then return jsonb_build_object('ok', false, 'deleted', 0); end if;
  if v_id is null then delete from public.app_chats where user_id = v_user;
  else delete from public.app_chats where user_id = v_user and id = v_id; end if;
  get diagnostics v_d = row_count;
  return jsonb_build_object('ok', true, 'deleted', v_d);
end $$;

revoke all on function public.chats_list(jsonb), public.chats_put(jsonb), public.chats_delete(jsonb) from public, anon, authenticated;
grant execute on function public.chats_list(jsonb), public.chats_put(jsonb), public.chats_delete(jsonb) to service_role;
grant select, insert, update, delete on public.app_chats to service_role;
