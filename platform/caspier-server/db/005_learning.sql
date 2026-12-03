-- ============================================================================
-- 005 — the REAL learning core (question bank, practice, exams, learner state). ADDITIVE ONLY.
--
--  * New tables learn_questions, learn_served, learn_attempts, learn_state, learn_exams and new functions learn_*.
--    Nothing of the live bot (casper_*) or of 000–004 is changed; this file never touches a Telegram id column, so the
--    live bigint casper_members.telegram_user_id does not matter here (every row is keyed by the platform account,
--    public.users.id, which the bridge already maps from the Telegram id with ::text casts).
--  * Same rules as 001–004: RLS on, no policies, SECURITY DEFINER, pinned search_path, executable by service_role ONLY.
--  * The correct answer of a question never leaves the database before the answer / exam is submitted: the "serve" and
--    "exam create" functions return the options WITHOUT correct_index.
--  * Idempotent: safe to run again (create … if not exists, create or replace, seed rows on conflict do nothing).
--
-- Supabase: SQL Editor -> New query -> paste cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql -> Run.
-- Needs the platform schema (RUN_THIS_PLATFORM_IN_SUPABASE.sql) first: it references public.users.
-- ============================================================================

do $$
declare
  chk text[][] := array[array['learn_questions','stem_hash'], array['learn_served','question_id'], array['learn_attempts','correct'],
                        array['learn_state','version'], array['learn_exams','question_ids']];
  i int;
begin
  if to_regclass('public.users') is null then
    raise exception 'Caspier learning: public.users was not found. Run RUN_THIS_PLATFORM_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  for i in 1 .. array_length(chk, 1) loop
    if to_regclass('public.' || chk[i][1]) is not null and not exists (
         select 1 from information_schema.columns where table_schema = 'public' and table_name = chk[i][1] and column_name = chk[i][2]) then
      raise exception 'Caspier learning preflight: a table public.% already exists and is not the learning table (no column %). Nothing was changed.', chk[i][1], chk[i][2];
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------ tables --
create table if not exists public.learn_questions (
  id             uuid primary key default gen_random_uuid(),
  legacy_id      text unique,                                             -- the demo bank id of a seed row (q-mem-1 …)
  subject        text not null check (subject in ('biology', 'chemistry', 'physics', 'math')),
  topic_id       text not null check (topic_id ~ '^[a-z0-9-]{2,20}$'),
  topic          text not null check (char_length(topic) between 1 and 80),
  concept        text not null check (char_length(concept) between 1 and 80),
  difficulty     text not null check (difficulty in ('easy', 'medium', 'hard')),
  stem           text not null check (char_length(stem) between 8 and 700),
  options        jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 4),
  correct_index  smallint not null check (correct_index between 0 and 3),
  explanation    text not null check (char_length(explanation) between 10 and 1600),
  why_tempting   text not null default '' check (char_length(why_tempting) <= 800),
  mistake_kind   text not null default 'conceptual' check (mistake_kind in ('conceptual', 'careless', 'calculation', 'trap')),
  source         text not null check (source in ('gemini', 'seed')),
  model          text,
  validated      boolean not null default false,
  stem_hash      text not null unique check (stem_hash ~ '^[0-9a-f]{64}$'),   -- sha256 of the normalised stem: no duplicates
  served_count   int not null default 0,
  answered_count int not null default 0,
  correct_count  int not null default 0,
  created_at     timestamptz not null default now()
);
create index if not exists learn_questions_topic_idx on public.learn_questions (topic_id, validated, difficulty);
create index if not exists learn_questions_subject_idx on public.learn_questions (subject, validated);

create table if not exists public.learn_served (                          -- a question handed to one user, waiting for (or holding) the answer
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users(id) on delete cascade,
  question_id uuid not null references public.learn_questions(id) on delete cascade,
  served_at   timestamptz not null default now(),
  answered_at timestamptz,
  result      jsonb
);
create index if not exists learn_served_user_idx on public.learn_served (user_id, question_id, served_at desc);
create index if not exists learn_served_age_idx on public.learn_served (served_at);

create table if not exists public.learn_attempts (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references public.users(id) on delete cascade,
  question_id uuid references public.learn_questions(id) on delete set null,
  subject     text,
  topic_id    text,
  topic       text,
  concept     text,
  mode        text not null check (mode in ('practice', 'exam')),
  exam_id     uuid,
  picked      smallint check (picked between 0 and 3),
  correct     boolean not null,
  confidence  text,
  elapsed_ms  int,
  created_at  timestamptz not null default now()
);
create index if not exists learn_attempts_user_idx on public.learn_attempts (user_id, created_at desc);

create table if not exists public.learn_state (                           -- the learner model the app shows (mastery, streak, study time, misses …)
  user_id    uuid primary key references public.users(id) on delete cascade,
  version    int not null default 0,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint learn_state_size check (pg_column_size(data) <= 262144)
);

create table if not exists public.learn_exams (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.users(id) on delete cascade,
  subject      text,
  question_ids uuid[] not null check (cardinality(question_ids) between 1 and 60),
  duration_sec int not null check (duration_sec between 60 and 10800),
  started_at   timestamptz not null default now(),
  submitted_at timestamptz,
  answers      jsonb,
  result       jsonb,
  score_pct    int
);
create index if not exists learn_exams_user_idx on public.learn_exams (user_id, started_at desc);

alter table public.learn_questions enable row level security;
alter table public.learn_served    enable row level security;
alter table public.learn_attempts  enable row level security;
alter table public.learn_state     enable row level security;
alter table public.learn_exams     enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.learn_questions, public.learn_served, public.learn_attempts, public.learn_state, public.learn_exams from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.learn_questions, public.learn_served, public.learn_attempts, public.learn_state, public.learn_exams from authenticated; end if;
end $$;

-- ------------------------------------------------------------------ helpers --
-- the public view of a question: everything EXCEPT the answer
create or replace function public.learn_q_public(q public.learn_questions) returns jsonb
language sql immutable set search_path = public, pg_temp
as $$ select jsonb_build_object('id', q.id, 'subject', q.subject, 'topic_id', q.topic_id, 'topic', q.topic, 'concept', q.concept,
  'difficulty', q.difficulty, 'stem', q.stem, 'options', q.options) $$;
create or replace function public.learn_q_full(q public.learn_questions) returns jsonb
language sql immutable set search_path = public, pg_temp
as $$ select public.learn_q_public(q) || jsonb_build_object('correct_index', q.correct_index, 'explanation', q.explanation,
  'why_tempting', q.why_tempting, 'mistake_kind', q.mistake_kind, 'source', q.source, 'legacy_id', q.legacy_id) $$;

-- ------------------------------------------------------------------ learner state --
-- p = {user_id}  ->  {version, data}   (version 0 + {} for a new learner)
create or replace function public.learn_state_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare r public.learn_state%rowtype;
begin
  select * into r from public.learn_state where user_id = (p->>'user_id')::uuid;
  if not found then return jsonb_build_object('version', 0, 'data', '{}'::jsonb); end if;
  return jsonb_build_object('version', r.version, 'data', r.data, 'updated_at', r.updated_at);
end $$;

-- internal: optimistic write of the learner state. Returns the new version, or null on a version conflict.
create or replace function public.learn_state_write(v_user uuid, v_state jsonb, v_expected int) returns int
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_ver int;
begin
  if jsonb_typeof(v_state) is distinct from 'object' then raise exception 'learn_state_write: state must be an object'; end if;
  insert into public.learn_state (user_id, version, data) values (v_user, 0, '{}'::jsonb) on conflict (user_id) do nothing;
  select version into v_ver from public.learn_state where user_id = v_user for update;
  if v_ver is distinct from v_expected then return null; end if;
  update public.learn_state set data = v_state, version = v_ver + 1, updated_at = now() where user_id = v_user;
  return v_ver + 1;
end $$;

-- p = {user_id, state, expected_version}  ->  {ok, version} | {ok:false, reason:'conflict'}
create or replace function public.learn_state_put(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v int;
begin
  v := public.learn_state_write((p->>'user_id')::uuid, p->'state', coalesce((p->>'expected_version')::int, 0));
  if v is null then return jsonb_build_object('ok', false, 'reason', 'conflict'); end if;
  return jsonb_build_object('ok', true, 'version', v);
end $$;

-- ------------------------------------------------------------------ bank --
-- p = {}  ->  {"<topic_id>": validated question count, …}
create or replace function public.learn_bank_counts(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_object_agg(topic_id, n), '{}'::jsonb) from
  (select topic_id, count(*) as n from public.learn_questions where validated group by topic_id) t $$;

-- p = {}  ->  totals for health / admin
create or replace function public.learn_bank_stats(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select jsonb_build_object(
  'total', (select count(*) from public.learn_questions where validated),
  'by_subject', (select coalesce(jsonb_object_agg(subject, n), '{}'::jsonb) from (select subject, count(*) n from public.learn_questions where validated group by subject) a),
  'by_source', (select coalesce(jsonb_object_agg(source, n), '{}'::jsonb) from (select source, count(*) n from public.learn_questions where validated group by source) b)) $$;

-- p = {questions:[{subject, topic_id, topic, concept, difficulty, stem, options[4], correct_index, explanation, why_tempting,
--                  mistake_kind, source, model, stem_hash, legacy_id?}]}  ->  {inserted, duplicates, rejected}
-- The Worker validates first; the table CHECKs are the second wall. A duplicate stem (same normalised hash) is skipped.
create or replace function public.learn_bank_insert(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare q jsonb; v_ins int := 0; v_dup int := 0; v_bad int := 0; n int;
begin
  for q in select * from jsonb_array_elements(coalesce(p->'questions', '[]'::jsonb)) loop
    begin
      insert into public.learn_questions (legacy_id, subject, topic_id, topic, concept, difficulty, stem, options, correct_index, explanation,
                                          why_tempting, mistake_kind, source, model, validated, stem_hash)
      values (nullif(q->>'legacy_id', ''), q->>'subject', q->>'topic_id', q->>'topic', q->>'concept', q->>'difficulty', q->>'stem', q->'options',
              (q->>'correct_index')::smallint, q->>'explanation', coalesce(q->>'why_tempting', ''), coalesce(q->>'mistake_kind', 'conceptual'),
              coalesce(q->>'source', 'gemini'), left(q->>'model', 60), true, q->>'stem_hash')
      on conflict do nothing;
      get diagnostics n = row_count;
      if n = 1 then v_ins := v_ins + 1; else v_dup := v_dup + 1; end if;
    exception when others then v_bad := v_bad + 1;                        -- a CHECK failed: this one row is dropped, the rest go in
    end;
  end loop;
  return jsonb_build_object('inserted', v_ins, 'duplicates', v_dup, 'rejected', v_bad);
end $$;

-- p = {topic_ids:[…], limit}  ->  [{id, topic_id, topic, concept, difficulty}]  (validated only, random order; used to build exams)
create or replace function public.learn_bank_candidates(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_topics text[]; v_lim int := least(500, greatest(1, coalesce((p->>'limit')::int, 200)));
begin
  select coalesce(array_agg(x), '{}') into v_topics from jsonb_array_elements_text(coalesce(p->'topic_ids', '[]'::jsonb)) x;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'topic_id', topic_id, 'topic', topic, 'concept', concept, 'difficulty', difficulty))
    from (select id, topic_id, topic, concept, difficulty from public.learn_questions
           where validated and (cardinality(v_topics) = 0 or topic_id = any(v_topics)) order by random() limit v_lim) c), '[]'::jsonb);
end $$;

-- p = {ids:[uuid…]}  ->  [full question] (with the answer: only for server-side scoring / reviews)
create or replace function public.learn_questions_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_ids uuid[];
begin
  begin select coalesce(array_agg(x::uuid), '{}') into v_ids from jsonb_array_elements_text(coalesce(p->'ids', '[]'::jsonb)) x;
  exception when others then return '[]'::jsonb; end;
  return coalesce((select jsonb_agg(public.learn_q_full(q)) from public.learn_questions q where q.id = any(v_ids)), '[]'::jsonb);
end $$;

-- ------------------------------------------------------------------ practice --
-- p = {user_id, topic_ids:[preferred order], difficulty?, concept?, recent_days?}
--  -> {ok, serve_id, question (NO answer), pool}  |  {ok:false, reason:'empty'}
-- Picks a validated question of the first topic that has one, avoiding what this user saw recently, preferring the
-- wanted concept and difficulty. The pick is recorded so the answer can be graded on the server (and only once).
create or replace function public.learn_pick(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; v_topics text[]; v_diff text := p->>'difficulty'; v_concept text := nullif(p->>'concept', '');
        v_days int := least(60, greatest(0, coalesce((p->>'recent_days')::int, 14))); q public.learn_questions%rowtype; v_sid uuid; v_pool int;
begin
  select coalesce(array_agg(x), '{}') into v_topics from jsonb_array_elements_text(coalesce(p->'topic_ids', '[]'::jsonb)) x;
  if v_user is null or cardinality(v_topics) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  select c.* into q from public.learn_questions c
   left join lateral (select max(s.served_at) as last_at from public.learn_served s where s.user_id = v_user and s.question_id = c.id) ls on true
   where c.validated and c.topic_id = any(v_topics)
   order by (ls.last_at is not null and ls.last_at > now() - make_interval(days => v_days)),       -- not seen recently first
            array_position(v_topics, c.topic_id),                                                  -- then the preferred topic
            (v_concept is not null and c.concept = v_concept) desc,
            (v_diff is not null and c.difficulty = v_diff) desc,
            ls.last_at nulls first, random()
   limit 1;
  if not found then return jsonb_build_object('ok', false, 'reason', 'empty'); end if;
  insert into public.learn_served (user_id, question_id) values (v_user, q.id) returning id into v_sid;
  update public.learn_questions set served_count = served_count + 1 where id = q.id;
  select count(*) into v_pool from public.learn_questions where validated and topic_id = q.topic_id;
  return jsonb_build_object('ok', true, 'serve_id', v_sid, 'question', public.learn_q_public(q), 'pool', v_pool);
end $$;

-- p = {user_id, serve_id}  ->  {found, answered, result, question (full, server use only)}
create or replace function public.learn_serve_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare s public.learn_served%rowtype; q public.learn_questions%rowtype;
begin
  begin select * into s from public.learn_served where id = (p->>'serve_id')::uuid and user_id = (p->>'user_id')::uuid;
  exception when others then return jsonb_build_object('found', false); end;
  if not found then return jsonb_build_object('found', false); end if;
  select * into q from public.learn_questions where id = s.question_id;
  return jsonb_build_object('found', true, 'answered', s.answered_at is not null, 'result', s.result, 'served_at', s.served_at, 'question', public.learn_q_full(q));
end $$;

-- p = {user_id, serve_id, picked, correct, confidence, elapsed_ms, result, state, expected_version}
--  -> {ok, version} | {ok:true, dup:true, result} | {ok:false, reason:'not_found'|'conflict'}
-- One transaction: the attempt, the stored result (a repeated submit gets the same answer) and the new learner state.
create or replace function public.learn_answer_commit(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; s public.learn_served%rowtype; q public.learn_questions%rowtype; v_ver int; v_ok boolean := (p->>'correct')::boolean;
begin
  begin select * into s from public.learn_served where id = (p->>'serve_id')::uuid and user_id = v_user for update;
  exception when others then return jsonb_build_object('ok', false, 'reason', 'not_found'); end;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if s.answered_at is not null then return jsonb_build_object('ok', true, 'dup', true, 'result', s.result); end if;
  v_ver := public.learn_state_write(v_user, p->'state', coalesce((p->>'expected_version')::int, 0));
  if v_ver is null then return jsonb_build_object('ok', false, 'reason', 'conflict'); end if;
  select * into q from public.learn_questions where id = s.question_id;
  insert into public.learn_attempts (user_id, question_id, subject, topic_id, topic, concept, mode, picked, correct, confidence, elapsed_ms)
  values (v_user, q.id, q.subject, q.topic_id, q.topic, q.concept, 'practice', (p->>'picked')::smallint, v_ok, left(p->>'confidence', 20),
          least(3600000, greatest(0, coalesce((p->>'elapsed_ms')::int, 0))));
  update public.learn_served set answered_at = now(), result = p->'result' where id = s.id;
  update public.learn_questions set answered_count = answered_count + 1, correct_count = correct_count + (case when v_ok then 1 else 0 end) where id = q.id;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- p = {user_id, limit}  ->  recent attempts (newest first) for the coach summary
create or replace function public.learn_recent_attempts(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_agg(jsonb_build_object('topic', a.topic, 'concept', a.concept, 'subject', a.subject, 'mode', a.mode, 'correct', a.correct,
  'at', a.created_at) order by a.created_at desc), '[]'::jsonb)
  from (select * from public.learn_attempts where user_id = (p->>'user_id')::uuid order by created_at desc
        limit least(50, greatest(1, coalesce((p->>'limit')::int, 20)))) a $$;

-- ------------------------------------------------------------------ exams --
-- p = {user_id, question_ids:[…], duration_sec, subject}  ->  {ok, exam_id, started_at, duration_sec, questions (NO answers, in order)}
create or replace function public.learn_exam_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; v_ids uuid[]; v_eid uuid; v_start timestamptz; v_n int;
begin
  begin select coalesce(array_agg(x::uuid), '{}') into v_ids from jsonb_array_elements_text(coalesce(p->'question_ids', '[]'::jsonb)) x;
  exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  select count(*) into v_n from public.learn_questions where id = any(v_ids) and validated;
  if v_user is null or cardinality(v_ids) = 0 or v_n <> cardinality(v_ids) then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  insert into public.learn_exams (user_id, subject, question_ids, duration_sec)
  values (v_user, left(p->>'subject', 40), v_ids, least(10800, greatest(60, coalesce((p->>'duration_sec')::int, 1200))))
  returning id, started_at into v_eid, v_start;
  return jsonb_build_object('ok', true, 'exam_id', v_eid, 'started_at', v_start, 'duration_sec', (select duration_sec from public.learn_exams where id = v_eid),
    'questions', (select jsonb_agg(public.learn_q_public(q) order by array_position(v_ids, q.id)) from public.learn_questions q where q.id = any(v_ids)));
end $$;

-- p = {user_id, exam_id}  ->  {found, exam, questions (full, server use only), submitted, result}
create or replace function public.learn_exam_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare e public.learn_exams%rowtype;
begin
  begin select * into e from public.learn_exams where id = (p->>'exam_id')::uuid and user_id = (p->>'user_id')::uuid;
  exception when others then return jsonb_build_object('found', false); end;
  if not found then return jsonb_build_object('found', false); end if;
  return jsonb_build_object('found', true, 'exam_id', e.id, 'subject', e.subject, 'started_at', e.started_at, 'duration_sec', e.duration_sec,
    'elapsed_sec', extract(epoch from (coalesce(e.submitted_at, now()) - e.started_at))::int,
    'submitted', e.submitted_at is not null, 'submitted_at', e.submitted_at, 'answers', e.answers, 'result', e.result, 'score_pct', e.score_pct,
    'questions', (select jsonb_agg(public.learn_q_full(q) order by array_position(e.question_ids, q.id)) from public.learn_questions q where q.id = any(e.question_ids)));
end $$;

-- p = {user_id, exam_id, answers, result, score_pct, state, expected_version, attempts:[{question_id, picked, correct}]}
--  -> {ok, version} | {ok:true, dup:true, result} | {ok:false, reason}
create or replace function public.learn_exam_commit(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_user uuid := (p->>'user_id')::uuid; e public.learn_exams%rowtype; v_ver int;
begin
  begin select * into e from public.learn_exams where id = (p->>'exam_id')::uuid and user_id = v_user for update;
  exception when others then return jsonb_build_object('ok', false, 'reason', 'not_found'); end;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if e.submitted_at is not null then return jsonb_build_object('ok', true, 'dup', true, 'result', e.result); end if;
  v_ver := public.learn_state_write(v_user, p->'state', coalesce((p->>'expected_version')::int, 0));
  if v_ver is null then return jsonb_build_object('ok', false, 'reason', 'conflict'); end if;
  insert into public.learn_attempts (user_id, question_id, subject, topic_id, topic, concept, mode, exam_id, picked, correct)
  select v_user, q.id, q.subject, q.topic_id, q.topic, q.concept, 'exam', e.id, a.picked, a.correct
    from jsonb_to_recordset(coalesce(p->'attempts', '[]'::jsonb)) as a(question_id uuid, picked smallint, correct boolean)
    join public.learn_questions q on q.id = a.question_id and q.id = any(e.question_ids);
  update public.learn_questions q set answered_count = answered_count + 1, correct_count = correct_count + (case when a.correct then 1 else 0 end)
    from jsonb_to_recordset(coalesce(p->'attempts', '[]'::jsonb)) as a(question_id uuid, picked smallint, correct boolean)
   where q.id = a.question_id and q.id = any(e.question_ids);
  update public.learn_exams set submitted_at = now(), answers = p->'answers', result = p->'result',
         score_pct = least(100, greatest(0, coalesce((p->>'score_pct')::int, 0))) where id = e.id;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- p = {user_id, limit}  ->  [{exam_id, subject, started_at, submitted_at, score_pct, n}]
create or replace function public.learn_exam_list(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_agg(jsonb_build_object('exam_id', e.id, 'subject', e.subject, 'started_at', e.started_at, 'submitted_at', e.submitted_at,
  'score_pct', e.score_pct, 'n', cardinality(e.question_ids)) order by e.started_at desc), '[]'::jsonb)
  from (select * from public.learn_exams where user_id = (p->>'user_id')::uuid order by started_at desc
        limit least(50, greatest(1, coalesce((p->>'limit')::int, 10)))) e $$;

-- housekeeping: picks that were never answered, older than 30 days
create or replace function public.learn_purge(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare n int;
begin
  delete from public.learn_served where answered_at is null and served_at < now() - interval '30 days';
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'served_deleted', n);
end $$;

-- ------------------------------------------------------------------ seed: the app's 33 hand-written biology questions --
--@seed-begin (generated by tools/build-learn-seed.mjs — do not edit by hand)
insert into public.learn_questions (legacy_id, subject, topic_id, topic, concept, difficulty, stem, options, correct_index, explanation, why_tempting, mistake_kind, source, validated, stem_hash) values
  ('q-mem-1', 'biology', 'b10-2', 'گوارش و جذب مواد', 'انتقال فعال ثانویه', 'medium', 'کدام گزینه مکانیسم «انتقال فعال ثانویه» را به‌درستی توصیف می‌کند؟', '["حرکت مولکول در جهت شیب غلظت خودش، بدون مصرف انرژی","استفاده از شیب الکتروشیمیایی یک یون برای انتقال ماده‌ی دوم برخلاف شیب آن","عبور مستقیم مولکول‌های آب‌گریز از دولایه‌ی فسفولیپیدی","بلعیده‌شدن ماده همراه با بخشی از غشا و ساخت وزیکول"]'::jsonb, 1, 'در انتقال فعال ثانویه ATP مستقیماً مصرف نمی‌شود. انرژی از شیب الکتروشیمیایی یونی می‌آید که پیش‌تر با انتقال فعال اولیه (مثل پمپ سدیم-پتاسیم) ساخته شده؛ همین شیب، جابه‌جایی ماده‌ی دوم برخلاف شیب خودش را ممکن می‌کند.', 'گزینه‌ی «الف» انتشار ساده است و «د» اندوسیتوز — هیچ‌کدام انتقال فعال نیستند. تله‌ی اصلی این است که «فعال» را با «مصرف مستقیم ATP» یکی بگیریم.', 'conceptual', 'seed', true, '3f09ae02743c54b605c07d55f3e399d7ab1bf64b8993dda6def8f63dba5f7dd5'),
  ('q-resp-1', 'biology', 'b12-5', 'از ماده به انرژی', 'زنجیره‌ی انتقال الکترون', 'medium', 'در تنفس سلولی هوازی، بیشترین مقدار ATP در کدام مرحله ساخته می‌شود؟', '["گلیکولیز","تبدیل پیروات به استیل‌کوآ","چرخه‌ی کربس","فسفوریلاسیون اکسیداتیو در زنجیره‌ی انتقال الکترون"]'::jsonb, 3, 'گلیکولیز و چرخه‌ی کربس در مجموع تنها چند ATP مستقیم می‌سازند. سهم عمده‌ی ATP از فسفوریلاسیون اکسیداتیو می‌آید: NADH و FADH₂ الکترون‌هایشان را به زنجیره می‌دهند، شیب پروتونی ساخته می‌شود و ATP سینتاز را می‌گرداند.', 'چرخه‌ی کربس چون NADH زیادی تولید می‌کند جذاب به‌نظر می‌رسد، اما خودِ کربس ATP بسیار کمی می‌سازد؛ تولید انبوه یک مرحله بعد رخ می‌دهد.', 'conceptual', 'seed', true, '042b32d413b84ad38d2d0d6217e7362809b517db04229fa9f251de38ce713f51'),
  ('q-photo-1', 'biology', 'b12-6', 'از انرژی به ماده', 'واکنش‌های نوری', 'medium', 'در واکنش‌های وابسته به نور، منبع الکترون‌هایی که کمبود فتوسیستم II را جبران می‌کنند چیست؟', '["NADPH","تجزیه‌ی آب","کربن‌دی‌اکسید","ATP"]'::jsonb, 1, 'فتولیز آب در فتوسیستم II، آب را به الکترون، پروتون و اکسیژن مولکولی تجزیه می‌کند. همان الکترون‌ها جای الکترون‌های ازدست‌رفته‌ی فتوسیستم II را می‌گیرند و اکسیژن آزاد، محصول جانبی این واکنش است.', 'NADPH محصول انتهای زنجیره است، نه منبع ورودی آن؛ و CO₂ در چرخه‌ی کالوین مصرف می‌شود و در واکنش‌های نوری نقشی ندارد.', 'conceptual', 'seed', true, '83bf56ecaa6a74d7e4b55705cd10c412891cde11e44ba27672549fee8d44325d'),
  ('q-dna-1', 'biology', 'b12-1', 'مولکول‌های اطلاعاتی', 'جهت سنتز DNA', 'easy', 'آنزیم DNA پلیمراز رشته‌ی جدید را در چه جهتی می‌سازد؟', '["۳ به ۵","۵ به ۳","هم‌زمان در هر دو جهت","بسته به نوع سلول متفاوت است"]'::jsonb, 1, 'DNA پلیمراز نوکلئوتید تازه را فقط به انتهای ۳ آزاد اضافه می‌کند، پس رشته‌ی جدید همیشه ۵ به ۳ رشد می‌کند. همین محدودیت است که ساخت رشته‌ی پیرو را قطعه‌قطعه (قطعات اوکازاکی) می‌کند.', 'رشته‌ی الگو در جهت ۳ به ۵ خوانده می‌شود؛ به‌راحتی جهت خواندن الگو با جهت ساخت رشته‌ی جدید جابه‌جا می‌شود.', 'careless', 'seed', true, 'da1df006a511543e66cefe66f28e32dcc3022a1e5e0b06c65c6194109dcbe788'),
  ('q-div-1', 'biology', 'b11-6', 'تقسیم یاخته', 'میوز در برابر میتوز', 'hard', 'تفاوت کلیدی متافاز I میوز با متافاز میتوز چیست؟', '["در متافاز I، کروموزوم‌های همتا به‌صورت جفت در صفحه‌ی استوایی ردیف می‌شوند","در متافاز I، کروموزوم‌ها سنترومر ندارند","در متافاز میتوز، دوک تقسیم ساخته نمی‌شود","در متافاز I، پوشش هسته دوباره تشکیل می‌شود"]'::jsonb, 0, 'در متافاز I جفت‌های همتا (تتراد) در صفحه‌ی استوایی ردیف می‌شوند و در آنافاز I همتاها از هم جدا می‌شوند. در متافاز میتوز، کروموزوم‌های مضاعف تک‌تک ردیف می‌شوند و کروماتیدهای خواهری از هم جدا می‌شوند.', 'گزینه‌های «ب» و «ج» ویژگی‌های پایه‌ی هر تقسیمی را نفی می‌کنند؛ اگر تصویر ذهنیِ ردیف‌شدنِ همتاها را نداشته باشی، این نفی‌ها موجه به‌نظر می‌رسند.', 'conceptual', 'seed', true, 'dcaa8dd7dba1962dbb06b93111f2bdf3a7cce72a0dbe64cf8279717124093e79'),
  ('q-gen-1', 'biology', 'b12-3', 'انتقال اطلاعات در نسل‌ها', 'نسبت فنوتیپی', 'easy', 'در آمیزش Aa × Aa، نسبت فنوتیپی مورد انتظار در نسل بعد کدام است؟', '["۱ به ۱","۳ به ۱","۹ به ۳ به ۳ به ۱","۱ به ۲ به ۱"]'::jsonb, 1, 'مربع پانِت برای Aa × Aa نسبت ژنوتیپی ۱AA : ۲Aa : ۱aa می‌دهد. چون A بر a غالب است، AA و Aa فنوتیپ یکسانی نشان می‌دهند، پس نسبت فنوتیپی ۳ به ۱ می‌شود.', 'گزینه‌ی «۱ به ۲ به ۱» نسبت ژنوتیپی است، نه فنوتیپی — همین یک جابه‌جایی، شایع‌ترین اشتباه این سوال است.', 'careless', 'seed', true, '9e9c4f9fbab4783f9b49f922718cf6a3c6932fbeb0bd5f620af1b4ad4984c493'),
  ('q-expr-1', 'biology', 'b12-2', 'جریان اطلاعات در یاخته', 'رونویسی', 'easy', 'در فرایند رونویسی، آنزیم اصلی سازنده‌ی RNA کدام است؟', '["DNA پلیمراز","RNA پلیمراز","لیگاز","هلیکاز"]'::jsonb, 1, 'رونویسی را RNA پلیمراز انجام می‌دهد: به راه‌انداز متصل می‌شود، دو رشته را از هم باز می‌کند و از روی رشته‌ی الگو RNA می‌سازد. لیگاز و هلیکاز نقش‌هایی در همانندسازی دارند، نه در ساخت RNA.', 'شباهت نام «DNA پلیمراز» و «RNA پلیمراز» باعث می‌شود انتخاب اول، سریع و نادرست باشد.', 'careless', 'seed', true, 'cda3123d9d9c32574e1a89853ee22b724b3076ef00a18bf27fbae613d5ae99b8'),
  ('q-org-1', 'biology', 'b10-1', 'دنیای زنده', 'مسیر ترشح پروتئین', 'medium', 'محل اصلی ساخت پروتئین‌های ترشحی کدام اندامک است؟', '["شبکه‌ی آندوپلاسمی زبر","شبکه‌ی آندوپلاسمی صاف","لیزوزوم","پراکسی‌زوم"]'::jsonb, 0, 'ریبوزوم‌های چسبیده به شبکه‌ی آندوپلاسمی زبر پروتئین‌هایی می‌سازند که وارد لومن شبکه می‌شوند و مسیر ترشح را ادامه می‌دهند. شبکه‌ی صاف بیشتر با ساخت لیپید و سم‌زدایی درگیر است.', 'لیزوزوم پر از آنزیم پروتئینی است، پس به‌اشتباه «محل ساخت» به‌نظر می‌رسد؛ در واقع محل تجزیه است، نه ساخت.', 'conceptual', 'seed', true, '7b47e25c146a17080ac3ecdf57b2716ca0e505f4d620eb256ab398df872b174f'),
  ('q-mem-2', 'biology', 'b10-2', 'گوارش و جذب مواد', 'پمپ سدیم-پتاسیم', 'hard', 'پمپ سدیم-پتاسیم در هر چرخه چند یون و در چه جهتی جابه‌جا می‌کند؟', '["۲ سدیم به بیرون، ۳ پتاسیم به درون","۳ سدیم به بیرون، ۲ پتاسیم به درون","۱ سدیم به بیرون، ۱ پتاسیم به درون","۳ پتاسیم به بیرون، ۳ سدیم به درون"]'::jsonb, 1, 'هر چرخه با مصرف یک ATP، سه یون سدیم را به بیرون و دو یون پتاسیم را به درون می‌برد. همین عدم توازن بار، پمپ را الکتروژنیک می‌کند و به منفی‌تر ماندن پتانسیل غشا کمک می‌کند.', 'جابه‌جا کردن عددهای ۳ و ۲ رایج‌ترین خطاست. قاعده‌ی «سدیم بیشتر، و سدیم همیشه به بیرون» این تله را می‌بندد.', 'careless', 'seed', true, '69d4ce2b2e3df225dd03f8bc153817b229c5fe6ef94853a37296115635a8c9d7'),
  ('q-photo-2', 'biology', 'b12-6', 'از انرژی به ماده', 'چرخه‌ی کالوین', 'hard', 'آنزیم روبیسکو در چرخه‌ی کالوین کدام واکنش را کاتالیز می‌کند؟', '["تجزیه‌ی آب","اتصال CO₂ به ریبولوز-۱٫۵-بیس‌فسفات","ساخت ATP از ADP","احیای NADP⁺"]'::jsonb, 1, 'روبیسکو، CO₂ را به ریبولوز-۱٫۵-بیس‌فسفات (RuBP) متصل می‌کند و ترکیب ناپایدار شش‌کربنی می‌سازد که فوراً به دو مولکول ۳-فسفوگلیسرات می‌شکند. این نخستین گام تثبیت کربن است.', 'گزینه‌های «الف»، «ج» و «د» همه به واکنش‌های نوری مربوط‌اند؛ اگر مرز بین دو مرحله‌ی فتوسنتز روشن نباشد، هر سه ممکن به‌نظر می‌رسند.', 'conceptual', 'seed', true, '98563916112eeea90c5d8a550919fefd966e710d3494a341a5f085a30dbc0f70'),
  ('q-resp-2', 'biology', 'b12-5', 'از ماده به انرژی', 'تخمیر', 'easy', 'در نبود اکسیژن، سلول ماهیچه‌ای انسان پیروات را به چه چیزی تبدیل می‌کند؟', '["اتانول و CO₂","لاکتات","استیل‌کوآ","اوره"]'::jsonb, 1, 'تخمیر لاکتیکی با استفاده از NADH، پیروات را به لاکتات تبدیل و NAD⁺ را بازیافت می‌کند تا گلیکولیز بتواند ادامه دهد. تخمیر الکلی (اتانول و CO₂) در مخمر و برخی گیاهان رخ می‌دهد، نه در ماهیچه‌ی انسان.', 'تخمیر الکلی معروف‌ترین نمونه‌ی تخمیر است، پس ذهن سراغ آن می‌رود؛ اما مسیر بی‌هوازی ماهیچه‌ی انسان لاکتیکی است.', 'conceptual', 'seed', true, '402e7800c2a9cf87f8977eb99e96f22b3ea63a10d4500f8c75162346f1763f96'),
  ('q-gen-2', 'biology', 'b12-3', 'انتقال اطلاعات در نسل‌ها', 'وراثت وابسته به X', 'hard', 'چرا بیماری‌های وابسته به X مغلوب در پسران شایع‌تر است؟', '["کروموزوم Y نسخه‌ی همتای آن ژن را ندارد","پسران جهش بیشتری تجربه می‌کنند","کروموزوم X در پسران فعال‌تر است","این بیماری‌ها از پدر به پسر منتقل می‌شوند"]'::jsonb, 0, 'پسر تنها یک کروموزوم X دارد و Y نسخه‌ی همتای بیشتر ژن‌های X را ندارد، پس یک آلل مغلوب هم بروز می‌کند. دختر برای بروز همان بیماری باید هر دو X را مغلوب داشته باشد.', 'گزینه‌ی «د» نادرست است چون پدر X خود را به دختر می‌دهد و به پسر Y می‌دهد؛ انتقال X وابسته از پدر به پسر ممکن نیست.', 'conceptual', 'seed', true, 'cb07305b6dbaeabe4ed5a77f6e47fbbd6a3019bd4fe1b5ac043ec27e0dac93a7'),
  ('q-expr-2', 'biology', 'b12-2', 'جریان اطلاعات در یاخته', 'ترجمه', 'medium', 'نقش اصلی tRNA در ترجمه چیست؟', '["حمل اطلاعات ژنی از هسته به سیتوپلاسم","ساختن جایگاه کاتالیزی ریبوزوم","آوردن آمینواسید متناظر با هر کدون","بریدن اینترون‌ها"]'::jsonb, 2, 'هر tRNA آنتی‌کدونی دارد که با کدون mRNA جفت می‌شود و آمینواسید متناظر را به جایگاه A ریبوزوم می‌آورد. حمل اطلاعات کار mRNA است و فعالیت کاتالیزی بر عهده‌ی rRNA.', 'هر سه گزینه‌ی دیگر نقش واقعیِ مولکول‌های RNA هستند، فقط نه نقش tRNA — سوال، تفکیک نقش‌ها را می‌سنجد نه شناختن آن‌ها.', 'conceptual', 'seed', true, 'c2261cb95affa9ae5ce9e9067012b2c4426b881cefc91daef1c52f86d383adb4'),
  ('q-org-2', 'biology', 'b10-1', 'دنیای زنده', 'میتوکندری', 'medium', 'کدام گزینه درباره‌ی میتوکندری درست است؟', '["DNA حلقوی مستقل خود را دارد","فقط در سلول‌های گیاهی دیده می‌شود","تک‌غشایی است","محل اصلی گلیکولیز است"]'::jsonb, 0, 'میتوکندری DNA حلقوی و ریبوزوم‌های خود را دارد و بخشی از پروتئین‌هایش را خودش می‌سازد — شاهدی بر نظریه‌ی درون‌همزیستی. میتوکندری دوغشایی است و گلیکولیز در سیتوپلاسم رخ می‌دهد.', 'گزینه‌ی «د» جذاب است چون میتوکندری را «کارخانه‌ی انرژی» می‌دانیم؛ اما نخستین گام تولید انرژی بیرون از آن انجام می‌شود.', 'conceptual', 'seed', true, '224e19f97f0217069f83133a12c6cc30c8d6767bd2375f6b03542c77da9a4ef4'),
  ('q-diff-1', 'biology', 'b10-2', 'گوارش و جذب مواد', 'انتشار و شیب غلظت', 'easy', 'در انتشار ساده، جهت حرکت خالص مولکول‌ها چگونه است؟', '["از غلظت کم به زیاد، با مصرف ATP","از غلظت زیاد به کم، بدون مصرف انرژی","فقط از راه پروتئین ناقل","همیشه از بیرون به درون سلول"]'::jsonb, 1, 'انتشار ساده غیرفعال است: مولکول‌ها در جهت شیب غلظت خودشان (زیاد به کم) حرکت می‌کنند و انرژی مستقیم مصرف نمی‌شود. حرکت برخلاف شیب، ویژگی انتقال فعال است.', 'گزینه‌ی «الف» تعریف انتقال فعال است؛ اگر جهت شیب را با نیاز به انرژی قاطی کنی، موجه به‌نظر می‌رسد.', 'conceptual', 'seed', true, '046508d67fff028ed5755b53ca26ae36aaecd01c3a20cc7781656815cf67baba'),
  ('q-diff-2', 'biology', 'b10-2', 'گوارش و جذب مواد', 'انتشار و شیب غلظت', 'medium', 'گلوکز با انتشار تسهیل‌شده از راه ناقل GLUT جابه‌جا می‌شود. اگر غلظت گلوکز درون سلول از بیرون بیشتر شود، چه می‌شود؟', '["ناقل همچنان گلوکز را به درون می‌آورد","جهت حرکت خالص گلوکز به بیرون سلول برمی‌گردد","جابه‌جایی متوقف می‌شود چون ATP مصرف نمی‌شود","ورود گلوکز سریع‌تر می‌شود"]'::jsonb, 1, 'انتشار تسهیل‌شده هم غیرفعال است؛ ناقل فقط راه را باز می‌کند و جهت را شیب تعیین می‌کند. اگر شیب برعکس شود، حرکت خالص هم برعکس می‌شود.', 'وجود «ناقل» حس انتقال فعال و یک‌طرفه می‌دهد؛ اما ناقل GLUT انرژی مصرف نمی‌کند و جهت ثابتی ندارد.', 'conceptual', 'seed', true, 'b60f658bc3f5979dae069110657f2330876d495d85fc5d5f807676731518c0bf'),
  ('q-mem-4', 'biology', 'b10-2', 'گوارش و جذب مواد', 'پمپ سدیم-پتاسیم', 'medium', 'پمپ سدیم-پتاسیم انرژی‌اش را مستقیماً از کجا می‌گیرد و چه شیبی می‌سازد؟', '["از شیب سدیم؛ و شیب ATP می‌سازد","از ATP؛ و سدیم را بیرون سلول متراکم‌تر می‌کند","بدون انرژی؛ چون یون‌ها در جهت شیب می‌روند","از نور؛ و پتاسیم را بیرون متراکم می‌کند"]'::jsonb, 1, 'پمپ سدیم-پتاسیم انتقال فعال اولیه است: با هیدرولیز ATP سدیم را بیرون و پتاسیم را درون می‌برد. شیب سدیمی که می‌سازد، بعداً سوخت انتقال فعال ثانویه است.', 'گزینه‌ی «الف» نقش پمپ اولیه و ثانویه را جابه‌جا می‌کند؛ اگر رابطه‌ی این دو روشن نباشد، معقول به‌نظر می‌رسد.', 'conceptual', 'seed', true, 'fbe3f50e7d0e26247d1b6a2aef80588e08764b0abf8a8871e48a4649646d0bdd'),
  ('q-mem-3', 'biology', 'b10-2', 'گوارش و جذب مواد', 'انتقال فعال ثانویه', 'medium', 'در روده، هم‌انتقال‌دهنده‌ی سدیم-گلوکز (SGLT) گلوکز را برخلاف شیبش وارد سلول می‌کند. اگر پمپ سدیم-پتاسیم مهار شود، جذب گلوکز چه می‌شود؟', '["تغییری نمی‌کند، چون SGLT خودش ATP مصرف نمی‌کند","کم می‌شود، چون شیب سدیم که سوخت SGLT است از بین می‌رود","زیاد می‌شود، چون سدیم بیشتری درون سلول می‌ماند","SGLT شروع می‌کند به مصرف مستقیم ATP"]'::jsonb, 1, 'SGLT انرژی را از ورود سدیم در جهت شیبش می‌گیرد. آن شیب را پمپ سدیم-پتاسیم نگه می‌دارد؛ با مهار پمپ، سدیم درون سلول بالا می‌رود، شیب از بین می‌رود و جذب گلوکز افت می‌کند.', '«الف» درست می‌گوید SGLT مستقیماً ATP مصرف نمی‌کند، اما نتیجه‌ی غلطی می‌گیرد: وابستگی غیرمستقیم به پمپ را نمی‌بیند.', 'conceptual', 'seed', true, 'de9a22bb07a10a91b4b5205bf6a38e150c88eeb1f6e4ad9b336371e280400253'),
  ('q-mem-5', 'biology', 'b10-2', 'گوارش و جذب مواد', 'انتقال فعال ثانویه', 'hard', 'پادانتقال‌دهنده‌ی Na⁺/Ca²⁺ با ورود سدیم، کلسیم را از سلول بیرون می‌برد. اگر سدیم درون سلول زیاد شود، خروج کلسیم چه می‌شود؟', '["بیشتر می‌شود، چون سدیم بیشتری در دسترس است","تغییری نمی‌کند، چون خروج کلسیم مستقیماً ATP مصرف می‌کند","کم می‌شود، چون شیب ورود سدیم ضعیف شده","کلسیم با انتشار ساده بیرون می‌رود"]'::jsonb, 2, 'سوخت این پادانتقال، ورود سدیم در جهت شیبش است. با بالا رفتن سدیم درون سلول، اختلاف غلظت کم می‌شود، انرژی کمتری آزاد می‌شود و خروج کلسیم کند می‌شود. دو گام است: اول شیب، بعد انرژیِ جابه‌جایی.', '«سدیم بیشتر = انتقال بیشتر» شهودی است، اما مهم مقدار سدیم نیست؛ اختلافِ دو طرف غشاست.', 'conceptual', 'seed', true, 'b39ec0cedb20336627dad1e1427fbfcda8a1049bca13ef5aff074c6073debbe4'),
  ('q-gly-1', 'biology', 'b12-5', 'از ماده به انرژی', 'گلیکولیز', 'easy', 'گلیکولیز کجای سلول انجام می‌شود و آیا به اکسیژن نیاز دارد؟', '["در میتوکندری؛ به اکسیژن نیاز دارد","در سیتوپلاسم؛ به اکسیژن نیاز ندارد","در سیتوپلاسم؛ به اکسیژن نیاز دارد","در هسته؛ به اکسیژن نیاز ندارد"]'::jsonb, 1, 'گلیکولیز در سیتوپلاسم رخ می‌دهد و گلوکز را بدون نیاز به اکسیژن به دو پیروات می‌شکند؛ برای همین در تخمیر هم ادامه پیدا می‌کند.', 'چون گلیکولیز بخشی از «تنفس» است، به‌راحتی آن را به میتوکندری و اکسیژن نسبت می‌دهیم.', 'conceptual', 'seed', true, 'd502ada57bcf0c28d3566161293c94bf179a241f8029ab96909d140429c59d24'),
  ('q-resp-3', 'biology', 'b12-5', 'از ماده به انرژی', 'زنجیره‌ی انتقال الکترون', 'medium', 'ماده‌ای غشای داخلی میتوکندری را به پروتون نشت‌پذیر می‌کند. چه اتفاقی می‌افتد؟', '["انتقال الکترون و مصرف اکسیژن متوقف می‌شود","ATP بیشتری ساخته می‌شود چون پروتون‌ها سریع‌تر جابه‌جا می‌شوند","مصرف اکسیژن ادامه دارد اما ساخت ATP شدیداً کم می‌شود","گلیکولیز متوقف می‌شود"]'::jsonb, 2, 'زنجیره همچنان الکترون را به اکسیژن می‌رساند، اما پروتون‌ها بدون عبور از ATP سینتاز برمی‌گردند؛ شیب از دست می‌رود و انرژی به گرما تبدیل می‌شود. جریان الکترون و ساخت ATP دو چیز جفت‌شده‌اند، نه یکی.', 'اگر زنجیره و ATP سینتاز را یک دستگاه بدانی، فکر می‌کنی با آسیب یکی هر دو می‌ایستند.', 'conceptual', 'seed', true, '8881d9e84c7f4136c138826f87f86eace706c8e6cd0f16ece574d77daf745915'),
  ('q-resp-4', 'biology', 'b12-5', 'از ماده به انرژی', 'زنجیره‌ی انتقال الکترون', 'hard', 'در نبود اکسیژن، چرا چرخه‌ی کربس هم متوقف می‌شود؟', '["چون کربس مستقیماً اکسیژن مصرف می‌کند","چون زنجیره NAD⁺ را بازسازی نمی‌کند و کربس بدون NAD⁺ نمی‌چرخد","چون بدون اکسیژن پیروات ساخته نمی‌شود","چون ATP سینتاز برعکس کار می‌کند"]'::jsonb, 1, 'اکسیژن پذیرنده‌ی نهایی زنجیره است. بدون آن زنجیره می‌ایستد، NADH به NAD⁺ برنمی‌گردد و کربس که NAD⁺ لازم دارد متوقف می‌شود. پیوند از راه حامل‌هاست، نه مصرف مستقیم اکسیژن.', 'کربس «هوازی» نامیده می‌شود، پس طبیعی است فکر کنی خودش اکسیژن مصرف می‌کند.', 'conceptual', 'seed', true, '90c0f3a6c6ce47598502ac1f3c5df8b947f3268d85718fa33fa128fa4baa4f06'),
  ('q-photo-3', 'biology', 'b12-6', 'از انرژی به ماده', 'واکنش‌های نوری', 'medium', 'به گیاهی آبی می‌دهیم که اکسیژنش نشان‌دار (¹⁸O) است. اکسیژن نشان‌دار بیشتر کجا دیده می‌شود؟', '["در گلوکز ساخته‌شده","در O₂ آزادشده","در CO₂ جذب‌شده","در ATP"]'::jsonb, 1, 'O₂ فتوسنتز از تجزیه‌ی آب در فتوسیستم II می‌آید؛ پس اکسیژن نشان‌دارِ آب در O₂ آزادشده ظاهر می‌شود. اکسیژنِ CO₂ به قند و آب ساخته‌شده می‌رود.', 'اگر منبع O₂ را CO₂ بدانی، فکر می‌کنی اکسیژن آب باید جای دیگری مثل گلوکز برود.', 'conceptual', 'seed', true, 'b0f91231e9b8d5a6d10e3638a424c63636055d0dfc9d3242c0c3b265ecf09347'),
  ('q-photo-4', 'biology', 'b12-6', 'از انرژی به ماده', 'چرخه‌ی کالوین', 'medium', 'چرخه‌ی کالوین مستقیماً به نور نیاز ندارد؛ پس چرا در تاریکیِ طولانی متوقف می‌شود؟', '["چون CO₂ فقط در نور جذب می‌شود","چون ATP و NADPH واکنش‌های نوری تمام می‌شود","چون کالوین درون تیلاکوئید انجام می‌شود","چون تاریکی آب را تجزیه می‌کند"]'::jsonb, 1, 'کالوین در استروما با ATP و NADPH کار می‌کند و این دو را فقط واکنش‌های نوری می‌سازند. در تاریکی ذخیره‌شان تمام می‌شود و چرخه می‌ایستد.', 'مرز بین دو مرحله اگر روشن نباشد، ویژگی‌های واکنش نوری (تیلاکوئید، تجزیه‌ی آب) به کالوین نسبت داده می‌شود.', 'conceptual', 'seed', true, '08fa993aa47effde554314fb745a38ac532d16ee5fce65a56ac687c2ac041ff8'),
  ('q-dnas-1', 'biology', 'b12-1', 'مولکول‌های اطلاعاتی', 'ساختار DNA', 'easy', 'دو رشته‌ی مولکول DNA نسبت به هم چگونه‌اند؟', '["هم‌جهت‌اند و A با T جفت می‌شود","ناهمسو (موازی معکوس) هستند و A با T، G با C جفت می‌شود","ناهمسو هستند و A با G جفت می‌شود","دو رشته کاملاً یکسان‌اند"]'::jsonb, 1, 'یک رشته ۵ به ۳ و رشته‌ی مقابل ۳ به ۵ است (موازی معکوس) و بازها مکمل‌اند: A با T و G با C.', '«الف» جفت‌شدن را درست می‌گوید ولی جهت را نه؛ ناهمسویی همان جزئیاتی است که بعدها جهت سنتز DNA را توضیح می‌دهد.', 'careless', 'seed', true, 'b3476686ceceae9ee277a0da234fb01495ddd3a729e8de293f1eb2c3245a5a19'),
  ('q-dna-2', 'biology', 'b12-1', 'مولکول‌های اطلاعاتی', 'جهت سنتز DNA', 'medium', 'چرا رشته‌ی پیرو به‌صورت قطعه‌قطعه (قطعات اوکازاکی) ساخته می‌شود؟', '["چون DNA پلیمراز روی این رشته ۳ به ۵ می‌سازد","چون پلیمراز فقط ۵ به ۳ می‌سازد و این رشته خلاف جهت باز شدن چنگال ساخته می‌شود","چون هلیکاز این رشته را تکه‌تکه می‌کند","چون رشته‌ی پیرو از RNA است"]'::jsonb, 1, 'پلیمراز فقط به انتهای ۳ اضافه می‌کند. چون رشته‌ها ناهمسو هستند، روی یکی از الگوها ساخت ۵ به ۳ خلاف جهت باز شدن چنگال است و باید با تکه‌های کوتاه پشت‌سرهم انجام شود.', '«الف» همان جابه‌جایی همیشگی است: جهت خواندن الگو (۳ به ۵) با جهت ساخت رشته‌ی جدید یکی گرفته می‌شود.', 'conceptual', 'seed', true, '27e6f9db2a555cba0fde6d0a9d4ea4a979a8cbe29bd7c2ae1e63a7af217dc589'),
  ('q-expr-3', 'biology', 'b12-2', 'جریان اطلاعات در یاخته', 'رونویسی', 'medium', 'توالی RNA ساخته‌شده در رونویسی (با U به‌جای T) با توالی کدام رشته‌ی DNA یکی است؟', '["رشته‌ی الگو","رشته‌ی رمزگذار (غیرالگو)","هر دو رشته","هیچ‌کدام"]'::jsonb, 1, 'RNA پلیمراز از روی رشته‌ی الگو، RNA مکمل آن را می‌سازد؛ پس RNA همان توالی رشته‌ی مقابل یعنی رمزگذار را دارد، فقط U به‌جای T.', 'کلمه‌ی «الگو» حس «کپی» می‌دهد؛ اما الگو مکمل RNA است، نه هم‌توالی آن.', 'conceptual', 'seed', true, 'a8f963c469a77c407bc13bd6cc768b42d8270695188032810781c9d3d6d5d48a'),
  ('q-expr-4', 'biology', 'b12-2', 'جریان اطلاعات در یاخته', 'رونویسی', 'easy', 'RNA پلیمراز برای شروع رونویسی به کجا متصل می‌شود؟', '["کدون آغاز AUG","راه‌انداز (پروموتر)","مبدأ همانندسازی","زیرواحد کوچک ریبوزوم"]'::jsonb, 1, 'شروع رونویسی با اتصال RNA پلیمراز به راه‌انداز است. AUG نقطه‌ی شروع ترجمه روی mRNA است و مبدأ همانندسازی مال DNA پلیمراز.', 'AUG «شروع» را تداعی می‌کند، اما شروعِ ترجمه است نه رونویسی.', 'careless', 'seed', true, '62e1c01d2b18a6027678d7b4ebf37651b9b1971c31cadb4fb134790de952fd6f'),
  ('q-hom-1', 'biology', 'b11-6', 'تقسیم یاخته', 'کروموزوم همتا', 'easy', 'کروموزوم‌های همتا چه هستند؟', '["دو کروماتید خواهری یک کروموزوم مضاعف","دو کروموزوم، یکی از پدر و یکی از مادر، با ژن‌های یکسان و الل‌های احتمالاً متفاوت","دو کروموزوم با الل‌های کاملاً یکسان","کروموزوم‌هایی که فقط در گامت‌ها هستند"]'::jsonb, 1, 'همتاها دو کروموزوم جداگانه با منشأ پدری و مادری‌اند که جایگاه ژن‌هایشان یکی است اما الل‌ها می‌توانند فرق کنند. کروماتیدهای خواهری کپی‌های یکسانِ یک کروموزوم‌اند.', 'هر دو «جفت» هستند و در تصویرها کنار هم دیده می‌شوند؛ ولی منشأ و محتوای ژنتیکی‌شان فرق دارد.', 'conceptual', 'seed', true, '0d5579ea8a5b0566e04ff2b35c300e8f999d6de06b0245e31560683e1c4919d0'),
  ('q-div-2', 'biology', 'b11-6', 'تقسیم یاخته', 'میوز در برابر میتوز', 'medium', 'سلولی با ۲n = ۸ میوز I را تمام می‌کند. هر سلول حاصل چند کروموزوم دارد؟', '["۸ کروموزوم","۴ کروموزوم دوکروماتیدی","۲ کروموزوم","۱۶ کروموزوم"]'::jsonb, 1, 'در میوز I همتاها از هم جدا می‌شوند، پس عدد کروموزومی نصف می‌شود (۴)، اما هر کروموزوم هنوز دو کروماتید دارد؛ کروماتیدها در میوز II جدا می‌شوند.', 'اگر فکر کنی در میوز I کروماتیدهای خواهری جدا می‌شوند (مثل میتوز)، عدد ۸ می‌ماند.', 'conceptual', 'seed', true, '59be96c5193027dd0299ae0e3b047823f263980a6413a507f405500dd4e088b9'),
  ('q-gp-1', 'biology', 'b12-3', 'انتقال اطلاعات در نسل‌ها', 'ژنوتیپ و فنوتیپ', 'easy', 'کدام مورد «فنوتیپ» است؟', '["Aa","رنگ بنفش گل","الل غالب A","جفت AA و aa"]'::jsonb, 1, 'فنوتیپ ویژگی قابل مشاهده است (رنگ گل). Aa و AA ژنوتیپ‌اند، یعنی ترکیب الل‌ها.', 'نمادهای ژنی آشناتر از خود صفت به‌نظر می‌رسند، و همین ژنوتیپ را جای فنوتیپ می‌نشاند.', 'careless', 'seed', true, 'c575a50adc4b76aa57ca4f3936c7a71a8627f6cbf25e73871eb2540e4c488102'),
  ('q-gen-3', 'biology', 'b12-3', 'انتقال اطلاعات در نسل‌ها', 'نسبت فنوتیپی', 'medium', 'در آمیزش آزمون Aa × aa، نسبت فنوتیپی فرزندان چیست؟', '["۳ به ۱","۱ به ۱","۱ به ۲ به ۱","همه فنوتیپ غالب"]'::jsonb, 1, 'Aa دو نوع گامت (A و a) و aa فقط a می‌دهد؛ فرزندان نیمی Aa (غالب) و نیمی aa (مغلوب) هستند: ۱ به ۱.', '۳ به ۱ آن‌قدر آشناست که برای هر آمیزش تک‌صفتی به‌کار می‌رود؛ اما فقط مال Aa × Aa است.', 'conceptual', 'seed', true, '0b47aacabe6576dba61f34d7ce24627ea7f157a640e6be1c44e3072eab0c37c3'),
  ('q-gen-4', 'biology', 'b12-3', 'انتقال اطلاعات در نسل‌ها', 'نسبت فنوتیپی', 'hard', 'در آمیزش AaBb × AaBb (ژن‌های مستقل)، چه کسری از فرزندان در هر دو صفت فنوتیپ مغلوب دارند؟', '["۱/۴","۱/۱۶","۳/۱۶","۹/۱۶"]'::jsonb, 1, 'برای هر صفت احتمال مغلوب بودن ۱/۴ است و چون ژن‌ها مستقل‌اند احتمال‌ها ضرب می‌شوند: ۱/۴ × ۱/۴ = ۱/۱۶.', '«۱/۴» جواب یک صفت است؛ اگر گام دوم (ضرب احتمال دو صفت) جا بیفتد، همین انتخاب می‌شود.', 'conceptual', 'seed', true, '2414300a87779d63cb34e6c693e04506ca679031e65c355bdcea46f42b7323e2')
on conflict do nothing;
--@seed-end

-- ------------------------------------------------------------------ grants (service_role only) --
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.proname ~ '^learn_'
  loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;
