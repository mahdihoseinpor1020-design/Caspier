-- ============================================================================
-- 006 — curriculum map, textbook-grounded retrieval, error reports, past-Konkur and final-exam structure. ADDITIVE ONLY.
--
--  * New tables cur_* (streams → books → chapters → lessons → concepts, passages with Postgres full-text search),
--    learn_reports (the students' "report an error" + the admin review queue), konkur_* and cur_blueprints (structure only).
--  * learn_questions gets NEW optional columns (lesson_key, book_no, cite, verify, status, report_count) and its subject
--    CHECK is widened from the four Tajrobi subjects to any short lowercase key. Nothing is dropped; every existing row stays
--    valid; the existing Tajrobi practice / exam functions keep working unchanged (they only read validated rows).
--  * Same rules as 001–005: RLS on, no policies, SECURITY DEFINER, pinned search_path, executable by service_role ONLY.
--  * Idempotent: safe to run again (create … if not exists, create or replace, seed rows upsert).
--  * Size: the map is a few hundred KB. Passages are capped per row (2 000 chars) and only exist when the owner has the
--    textbook publisher's permission (see docs/CURRICULUM-fa.md); without them the search still works on titles.
--
-- Supabase: SQL Editor -> New query -> paste cloudflare_workers/RUN_THIS_CURRICULUM_IN_SUPABASE.sql -> Run.
-- Needs RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql first.
-- ============================================================================

do $$
begin
  if to_regclass('public.users') is null or to_regclass('public.learn_questions') is null then
    raise exception 'Caspier curriculum: public.users / public.learn_questions were not found. Run RUN_THIS_PLATFORM_IN_SUPABASE.sql and RUN_THIS_LEARNING_IN_SUPABASE.sql first. Nothing was changed.';
  end if;
  if to_regclass('public.cur_books') is not null and not exists (
       select 1 from information_schema.columns where table_schema = 'public' and table_name = 'cur_books' and column_name = 'toc_status') then
    raise exception 'Caspier curriculum preflight: a table public.cur_books already exists and is not the curriculum table. Nothing was changed.';
  end if;
end $$;

-- ------------------------------------------------------------------ Persian text normalisation (search + dedupe) --
-- ي/ى→ی, ك→ک, ۀ/ة→ه, أ/إ/آ/ٱ→ا, ؤ→و, ئ→ی; Persian/Arabic digits → 0-9; harakat, tanwin, superscript alef and tatweel removed;
-- ZWNJ / ZWJ / bidi marks removed (so «می‌شود» = «میشود»); punctuation → space; lower-case; spaces collapsed.
create or replace function public.cur_norm(t text) returns text
language sql immutable parallel safe set search_path = public, pg_temp
as $$
  select btrim(regexp_replace(lower(
           translate(regexp_replace(coalesce(t, ''), '[\u064B-\u065F\u0670\u0640\u200C\u200D\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]', '', 'g'),
                     'يىكۀةأإآٱؤئ۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩',
                     'ییکههااااوی01234567890123456789')),
         '[^0-9a-z\u0620-\u064A\u066E-\u06D3\u06D5\u06FA-\u06FF]+', ' ', 'g'))
$$;

-- a free-text question → an OR tsquery over its words of 2+ letters (null when nothing usable)
create or replace function public.cur_query(t text) returns tsquery
language sql immutable parallel safe set search_path = public, pg_temp
as $$
  select case when w is null or w = '' then null else to_tsquery('simple', w) end
    from (select string_agg(x, ' | ') as w
            from (select distinct x from regexp_split_to_table(public.cur_norm(t), ' ') x
                   where char_length(x) >= 2 and x <> all (array['در', 'به', 'از', 'که', 'را', 'با', 'این', 'ان', 'یک', 'برای', 'چه', 'چی', 'چگونه',
                     'چطور', 'چرا', 'است', 'هست', 'هستند', 'میشود', 'شود', 'کن', 'بگو', 'توضیح', 'بده', 'سوال', 'لطفا', 'یعنی', 'کدام', 'چیست', 'هم', 'تا',
                     'یا', 'ای', 'های', 'ها', 'من', 'ما', 'تو', 'بر', 'اگر', 'هر', 'همه', 'نیز', 'باشد', 'بود', 'دارد', 'کرد', 'کند', 'میکند', 'درباره',
                     'مورد', 'رو', 'مثال', 'بزن', 'میخوام', 'بلد', 'نیستم', 'فصل', 'درس', 'کتاب', 'صفحه'])
                   limit 24) s) q
$$;

-- ------------------------------------------------------------------ the map --
create table if not exists public.cur_streams (
  key   text primary key check (key ~ '^[a-z_]{2,20}$'),
  title text not null check (char_length(title) between 1 and 60),
  ord   smallint not null default 0,
  active boolean not null default true                                     -- هنر / زبان are added later with active=false first
);

create table if not exists public.cur_books (
  book_no           text primary key check (book_no ~ '^[0-9]{6}$'),       -- the official book code (کد کتاب)
  title             text not null check (char_length(title) between 1 and 120),
  grade             smallint not null check (grade between 1 and 12),
  subject           text not null check (subject ~ '^[a-z][a-z0-9_]{1,23}$'),
  kind              text not null default 'core' check (kind in ('core', 'general', 'companion')),
  konkur_general    boolean not null default false,
  streams           text[] not null default '{}',
  academic_year     text check (academic_year ~ '^[0-9]{4}-[0-9]{4}$'),
  page_url          text check (page_url ~ '^https?://'),
  pdf_url           text check (pdf_url ~ '^https?://'),
  pdf_pages         int,
  last_printed_page int,
  toc_status        text not null default 'pending' check (toc_status in ('mapped', 'pending')),
  source            text not null default 'chap.sch.ir',
  updated_at        timestamptz not null default now()
);
create index if not exists cur_books_grade_idx on public.cur_books (grade, subject);

create table if not exists public.cur_chapters (
  key             text primary key check (key ~ '^k[0-9]{6}-[0-9]{1,2}$'),
  book_no       text not null references public.cur_books(book_no) on delete cascade,
  n               smallint not null,
  title           text not null check (char_length(title) between 1 and 160),
  page_from       int,
  page_to         int,
  topic_id        text not null unique check (topic_id ~ '^[a-z0-9-]{2,20}$'),  -- learn_questions.topic_id of this chapter
  topic_title     text not null unique check (char_length(topic_title) between 1 and 80),
  legacy          boolean not null default false                         -- one of the 66 Tajrobi topics the bank started with
);
create index if not exists cur_chapters_book_idx on public.cur_chapters (book_no, n);

create table if not exists public.cur_lessons (
  key         text primary key check (key ~ '^k[0-9]{6}-[0-9]{1,2}-[0-9]{1,2}$'),
  chapter_key text not null references public.cur_chapters(key) on delete cascade,
  n           smallint not null,
  title       text not null check (char_length(title) between 1 and 160),
  page_from   int,
  page_to     int,
  whole_chapter boolean not null default false,                          -- the official contents list no lessons: one lesson = the chapter
  search_norm text not null default '',
  tsv         tsvector generated always as (to_tsvector('simple', search_norm)) stored
);
create index if not exists cur_lessons_chapter_idx on public.cur_lessons (chapter_key, n);
create index if not exists cur_lessons_tsv_idx on public.cur_lessons using gin (tsv);

create table if not exists public.cur_concepts (                         -- filled from the concept tags of VERIFIED questions, never invented
  id         bigint generated always as identity primary key,
  lesson_key text not null references public.cur_lessons(key) on delete cascade,
  name       text not null check (char_length(name) between 2 and 80),
  questions  int not null default 1,
  unique (lesson_key, name)
);

-- textbook passages: ONLY from the official source and ONLY with the publisher's permission (license is required)
create table if not exists public.cur_passages (
  id         bigint generated always as identity primary key,
  lesson_key text not null references public.cur_lessons(key) on delete cascade,
  page       int not null check (page between 1 and 999),
  body       text not null check (char_length(body) between 20 and 2000),
  norm       text not null,
  tsv        tsvector generated always as (to_tsvector('simple', norm)) stored,
  source_url text not null check (source_url ~ '^https?://'),
  license    text not null check (char_length(license) between 3 and 300),  -- the permission this text is stored under
  created_at timestamptz not null default now(),
  unique (lesson_key, page, norm)
);
create index if not exists cur_passages_tsv_idx on public.cur_passages using gin (tsv);
create index if not exists cur_passages_lesson_idx on public.cur_passages (lesson_key, page);

-- ------------------------------------------------------------------ the question bank: wider subjects + grounding columns --
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.learn_questions'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%subject%' and pg_get_constraintdef(oid) ilike '%biology%' loop
    execute format('alter table public.learn_questions drop constraint %I', c);
  end loop;
  if not exists (select 1 from pg_constraint where conrelid = 'public.learn_questions'::regclass and conname = 'learn_questions_subject_key_chk') then
    alter table public.learn_questions add constraint learn_questions_subject_key_chk check (subject ~ '^[a-z][a-z0-9_]{1,23}$');
  end if;
end $$;
alter table public.learn_questions add column if not exists lesson_key   text;
alter table public.learn_questions add column if not exists book_no    text;
alter table public.learn_questions add column if not exists cite         text check (cite is null or char_length(cite) <= 240);
alter table public.learn_questions add column if not exists verify       jsonb;
alter table public.learn_questions add column if not exists status       text not null default 'active';
alter table public.learn_questions add column if not exists report_count int not null default 0;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.learn_questions'::regclass and conname = 'learn_questions_status_chk') then
    alter table public.learn_questions add constraint learn_questions_status_chk check (status in ('active', 'flagged', 'retired'));
  end if;
end $$;
create index if not exists learn_questions_lesson_idx on public.learn_questions (lesson_key) where lesson_key is not null;

-- the full question (answer included, server side only) now also carries its textbook citation
create or replace function public.learn_q_full(q public.learn_questions) returns jsonb
language sql immutable set search_path = public, pg_temp
as $$ select public.learn_q_public(q) || jsonb_build_object('correct_index', q.correct_index, 'explanation', q.explanation,
  'why_tempting', q.why_tempting, 'mistake_kind', q.mistake_kind, 'source', q.source, 'legacy_id', q.legacy_id,
  'cite', q.cite, 'lesson_key', q.lesson_key) $$;

-- ------------------------------------------------------------------ error reports + admin review queue --
create table if not exists public.learn_reports (
  id          uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.learn_questions(id) on delete cascade,
  user_id     uuid references public.users(id) on delete set null,
  tg_hash     text check (tg_hash is null or tg_hash ~ '^[0-9a-f]{16,64}$'), -- a bot reporter without a platform account (hashed, never the raw id)
  reason      text not null check (reason in ('wrong_key', 'ambiguous', 'out_of_book', 'typo', 'other')),
  note        text check (note is null or char_length(note) <= 500),
  via         text not null default 'platform' check (via in ('platform', 'bot')),
  status      text not null default 'open' check (status in ('open', 'accepted', 'rejected')),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text check (resolved_by is null or char_length(resolved_by) <= 40)
);
create index if not exists learn_reports_open_idx on public.learn_reports (status, created_at);
create unique index if not exists learn_reports_once_user on public.learn_reports (question_id, user_id) where user_id is not null and status = 'open';
create unique index if not exists learn_reports_once_tg on public.learn_reports (question_id, tg_hash) where tg_hash is not null and status = 'open';

-- ------------------------------------------------------------------ past Konkur (structure only: rows are added ONLY from a legally usable source) --
create table if not exists public.konkur_sources (
  id          text primary key check (id ~ '^[a-z0-9_-]{2,40}$'),
  title       text not null,
  publisher   text not null,
  url         text not null check (url ~ '^https?://'),
  license     text not null,                                             -- why we may use it (a permission letter, a public licence …)
  verified_at date not null
);
create table if not exists public.konkur_questions (
  id           uuid primary key default gen_random_uuid(),
  source_id    text not null references public.konkur_sources(id),
  exam_year    smallint not null check (exam_year between 1380 and 1450),   -- Iranian calendar year of the exam
  stream       text not null,
  booklet      text,                                                     -- دفترچهٔ عمومی / اختصاصی
  number       smallint not null,
  subject      text not null,
  stem         text not null,
  options      jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 4),
  correct_index smallint check (correct_index between 0 and 3),          -- from the official key only
  lesson_key   text references public.cur_lessons(key) on delete set null,
  page_ref     text,
  created_at   timestamptz not null default now(),
  unique (source_id, exam_year, stream, booklet, number)
);

-- ------------------------------------------------------------------ final-exam blueprints (بارم‌بندی) with citations --
create table if not exists public.cur_blueprints (
  id           bigint generated always as identity primary key,
  book_no    text not null references public.cur_books(book_no) on delete cascade,
  part         text not null check (char_length(part) between 1 and 200),  -- a chapter / lesson / section as the official table names it
  chapter_key  text references public.cur_chapters(key) on delete set null,
  marks        numeric(5, 2) not null check (marks >= 0 and marks <= 100),
  term         text not null default 'final' check (term in ('first', 'final', 'continuous')),
  source_url   text not null check (source_url ~ '^https?://'),
  source_title text not null,
  year         text,
  unique (book_no, term, part, source_url)
);

alter table public.cur_streams    enable row level security;
alter table public.cur_books      enable row level security;
alter table public.cur_chapters   enable row level security;
alter table public.cur_lessons    enable row level security;
alter table public.cur_concepts   enable row level security;
alter table public.cur_passages   enable row level security;
alter table public.learn_reports  enable row level security;
alter table public.konkur_sources enable row level security;
alter table public.konkur_questions enable row level security;
alter table public.cur_blueprints enable row level security;
do $$
declare t text;
begin
  foreach t in array array['cur_streams', 'cur_books', 'cur_chapters', 'cur_lessons', 'cur_concepts', 'cur_passages', 'learn_reports',
                           'konkur_sources', 'konkur_questions', 'cur_blueprints'] loop
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on public.%I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on public.%I from authenticated', t); end if;
  end loop;
end $$;

-- ------------------------------------------------------------------ functions --
-- p = {} -> {ready, books, mapped_books, chapters, lessons, passages, questions_by_subject}
create or replace function public.cur_status(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select jsonb_build_object('ready', true,
  'books', (select count(*) from public.cur_books), 'mapped_books', (select count(*) from public.cur_books where toc_status = 'mapped'),
  'chapters', (select count(*) from public.cur_chapters), 'lessons', (select count(*) from public.cur_lessons),
  'passages', (select count(*) from public.cur_passages), 'open_reports', (select count(*) from public.learn_reports where status = 'open'),
  'questions_by_subject', (select coalesce(jsonb_object_agg(subject, n), '{}'::jsonb) from
     (select subject, count(*) n from public.learn_questions where validated group by subject) s)) $$;

-- p = {stream?, grade?} -> [{code, title, grade, subject, kind, streams, page_url, toc_status, chapters:[{key, n, title, pages, topic_id, topic_title,
--                         questions, lessons:[{key, n, title, page_from, page_to}]}]}]
create or replace function public.cur_tree(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_stream text := nullif(p->>'stream', ''); v_grade int := nullif(p->>'grade', '')::int;
begin
  return coalesce((select jsonb_agg(jsonb_build_object('code', b.book_no, 'title', b.title, 'grade', b.grade, 'subject', b.subject, 'kind', b.kind,
      'konkur_general', b.konkur_general, 'streams', to_jsonb(b.streams), 'page_url', b.page_url, 'toc_status', b.toc_status,
      'chapters', coalesce((select jsonb_agg(jsonb_build_object('key', c.key, 'n', c.n, 'title', c.title, 'page_from', c.page_from, 'page_to', c.page_to,
            'topic_id', c.topic_id, 'topic_title', c.topic_title,
            'questions', (select count(*) from public.learn_questions q where q.validated and q.topic_id = c.topic_id),
            'lessons', coalesce((select jsonb_agg(jsonb_build_object('key', l.key, 'n', l.n, 'title', l.title, 'page_from', l.page_from, 'page_to', l.page_to,
                  'whole_chapter', l.whole_chapter) order by l.n) from public.cur_lessons l where l.chapter_key = c.key), '[]'::jsonb))
          order by c.n) from public.cur_chapters c where c.book_no = b.book_no), '[]'::jsonb))
    order by b.grade, b.kind, b.subject, b.book_no)
    from public.cur_books b
   where (v_stream is null or v_stream = any(b.streams)) and (v_grade is null or b.grade = v_grade)), '[]'::jsonb);
end $$;

-- one lesson with its chapter, book and (licensed) passages: the context a grounded answer / question is built on
-- p = {key, passages?} -> {found, lesson, chapter, book, passages:[{page, body}]}
create or replace function public.cur_lesson_get(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare l public.cur_lessons%rowtype; c public.cur_chapters%rowtype; b public.cur_books%rowtype;
        v_lim int := least(8, greatest(0, coalesce((p->>'passages')::int, 4)));
begin
  select * into l from public.cur_lessons where key = p->>'key';
  if not found then return jsonb_build_object('found', false); end if;
  select * into c from public.cur_chapters where key = l.chapter_key;
  select * into b from public.cur_books where book_no = c.book_no;
  return jsonb_build_object('found', true,
    'lesson', jsonb_build_object('key', l.key, 'n', l.n, 'title', l.title, 'page_from', l.page_from, 'page_to', l.page_to, 'whole_chapter', l.whole_chapter),
    'chapter', jsonb_build_object('key', c.key, 'n', c.n, 'title', c.title, 'topic_id', c.topic_id, 'topic_title', c.topic_title, 'page_from', c.page_from, 'page_to', c.page_to),
    'book', jsonb_build_object('code', b.book_no, 'title', b.title, 'grade', b.grade, 'subject', b.subject, 'page_url', b.page_url),
    'concepts', coalesce((select jsonb_agg(name order by questions desc) from (select name, questions from public.cur_concepts where lesson_key = l.key order by questions desc limit 20) x), '[]'::jsonb),
    'passages', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'page', page, 'body', body) order by page)
                            from (select id, page, body from public.cur_passages where lesson_key = l.key order by page limit v_lim) x), '[]'::jsonb));
end $$;

-- full-text retrieval: passages first (when the owner loaded licensed ones), then lessons whose titles match
-- p = {q, book_codes?:[…], subjects?:[…], limit?} -> {passages:[{lesson_key, page, body, book_title, chapter_title, lesson_title, rank}],
--                                                  lessons:[{key, book_no, book_title, chapter_n, chapter_title, lesson_n, lesson_title, page_from, page_to, rank}]}
create or replace function public.cur_search(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_q tsquery := public.cur_query(p->>'q'); v_lim int := least(10, greatest(1, coalesce((p->>'limit')::int, 4)));
        v_books text[]; v_subjects text[];
begin
  if v_q is null then return jsonb_build_object('passages', '[]'::jsonb, 'lessons', '[]'::jsonb); end if;
  select coalesce(array_agg(x), '{}') into v_books from jsonb_array_elements_text(coalesce(p->'book_codes', '[]'::jsonb)) x;
  select coalesce(array_agg(x), '{}') into v_subjects from jsonb_array_elements_text(coalesce(p->'subjects', '[]'::jsonb)) x;
  return jsonb_build_object(
    'passages', coalesce((select jsonb_agg(r order by (r->>'rank')::float desc) from (
        select jsonb_build_object('lesson_key', ps.lesson_key, 'page', ps.page, 'body', left(ps.body, 700), 'book_code', b.book_no, 'book_title', b.title,
               'chapter_n', c.n, 'chapter_title', c.title, 'lesson_n', l.n, 'lesson_title', l.title, 'rank', ts_rank(ps.tsv, v_q)) r
          from public.cur_passages ps join public.cur_lessons l on l.key = ps.lesson_key join public.cur_chapters c on c.key = l.chapter_key
          join public.cur_books b on b.book_no = c.book_no
         where ps.tsv @@ v_q and (cardinality(v_books) = 0 or b.book_no = any(v_books)) and (cardinality(v_subjects) = 0 or b.subject = any(v_subjects))
         order by ts_rank(ps.tsv, v_q) desc limit v_lim) z), '[]'::jsonb),
    'lessons', coalesce((select jsonb_agg(r order by (r->>'rank')::float desc) from (
        select jsonb_build_object('key', l.key, 'book_code', b.book_no, 'book_title', b.title, 'chapter_n', c.n, 'chapter_title', c.title,
               'lesson_n', l.n, 'lesson_title', l.title, 'whole_chapter', l.whole_chapter, 'page_from', l.page_from, 'page_to', l.page_to,
               'topic_id', c.topic_id, 'rank', ts_rank(l.tsv, v_q)) r
          from public.cur_lessons l join public.cur_chapters c on c.key = l.chapter_key join public.cur_books b on b.book_no = c.book_no
         where l.tsv @@ v_q and (cardinality(v_books) = 0 or b.book_no = any(v_books)) and (cardinality(v_subjects) = 0 or b.subject = any(v_subjects))
         order by ts_rank(l.tsv, v_q) desc, b.grade, c.n, l.n limit v_lim) z), '[]'::jsonb));
end $$;

-- what to generate next: the chapters with the fewest validated questions (core books with a mapped table of contents),
-- each with its emptiest lesson. p = {limit?, subjects?:[…], exclude_legacy?, topic_id?, chapter_key?, lesson_key?} -> [{chapter…, lesson…, book…, questions}]
-- (topic_id / chapter_key / lesson_key pick one chapter — any book, mapped or not — e.g. to practise it or to cite it)
create or replace function public.cur_gen_targets(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_lim int := least(20, greatest(1, coalesce((p->>'limit')::int, 3))); v_subjects text[]; v_nolegacy boolean := coalesce((p->>'exclude_legacy')::boolean, false);
        v_topic text := nullif(p->>'topic_id', ''); v_ck text := nullif(p->>'chapter_key', ''); v_lk text := nullif(p->>'lesson_key', '');
begin
  select coalesce(array_agg(x), '{}') into v_subjects from jsonb_array_elements_text(coalesce(p->'subjects', '[]'::jsonb)) x;
  return coalesce((select jsonb_agg(t) from (
    select jsonb_build_object('chapter_key', c.key, 'chapter_n', c.n, 'chapter_title', c.title, 'topic_id', c.topic_id, 'topic_title', c.topic_title,
           'book_code', b.book_no, 'book_title', b.title, 'grade', b.grade, 'subject', b.subject, 'streams', to_jsonb(b.streams),
           'questions', cq.n, 'page_from', c.page_from, 'page_to', c.page_to, 'lesson', (select jsonb_build_object('key', l.key, 'n', l.n, 'title', l.title, 'page_from', l.page_from, 'page_to', l.page_to, 'whole_chapter', l.whole_chapter)
              from public.cur_lessons l
              left join lateral (select count(*) n from public.learn_questions q where q.validated and q.lesson_key = l.key) lq on true
             where l.chapter_key = c.key and (v_lk is null or l.key = v_lk) order by lq.n, random() limit 1)) t
      from public.cur_chapters c join public.cur_books b on b.book_no = c.book_no
      left join lateral (select count(*) n from public.learn_questions q where q.validated and q.topic_id = c.topic_id) cq on true
     where (case when v_topic is not null then c.topic_id = v_topic
                 when v_ck is not null then c.key = v_ck
                 when v_lk is not null then c.key = regexp_replace(v_lk, '-[0-9]+$', '')
                 else b.kind = 'core' and b.toc_status = 'mapped' and (cardinality(v_subjects) = 0 or b.subject = any(v_subjects)) and not (v_nolegacy and c.legacy) end)
     order by cq.n, random() limit v_lim) s), '[]'::jsonb);
end $$;

-- p = {questions:[{… as learn_bank_insert …, lesson_key, book_no, cite, verify}]} -> {inserted, duplicates, rejected}
create or replace function public.cur_bank_insert(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare q jsonb; v_ins int := 0; v_dup int := 0; v_bad int := 0; n int; v_c text;
begin
  for q in select * from jsonb_array_elements(coalesce(p->'questions', '[]'::jsonb)) loop
    begin
      if not exists (select 1 from public.cur_lessons where key = q->>'lesson_key') then v_bad := v_bad + 1; continue; end if;
      insert into public.learn_questions (subject, topic_id, topic, concept, difficulty, stem, options, correct_index, explanation, why_tempting, mistake_kind,
                                          source, model, validated, stem_hash, lesson_key, book_no, cite, verify, status)
      values (q->>'subject', q->>'topic_id', q->>'topic', q->>'concept', q->>'difficulty', q->>'stem', q->'options', (q->>'correct_index')::smallint,
              q->>'explanation', coalesce(q->>'why_tempting', ''), coalesce(q->>'mistake_kind', 'conceptual'), 'gemini', left(q->>'model', 60), true,
              q->>'stem_hash', q->>'lesson_key', q->>'book_code', left(q->>'cite', 240), q->'verify', 'active')
      on conflict do nothing;
      get diagnostics n = row_count;
      if n = 1 then
        v_ins := v_ins + 1;
        v_c := left(btrim(q->>'concept'), 80);
        if char_length(v_c) >= 2 then
          insert into public.cur_concepts (lesson_key, name) values (q->>'lesson_key', v_c)
          on conflict (lesson_key, name) do update set questions = public.cur_concepts.questions + 1;
        end if;
      else v_dup := v_dup + 1; end if;
    exception when others then v_bad := v_bad + 1;
    end;
  end loop;
  return jsonb_build_object('inserted', v_ins, 'duplicates', v_dup, 'rejected', v_bad);
end $$;

-- a student reports an error in a question. Three open reports from different people hide the question until an admin decides.
-- p = {question_id, user_id? | tg_hash?, reason, note?, via?} -> {ok, report_id, hidden} | {ok:false, reason}
create or replace function public.learn_report_add(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_q uuid; v_user uuid; v_id uuid; v_open int; v_hidden boolean := false;
begin
  begin v_q := (p->>'question_id')::uuid; v_user := nullif(p->>'user_id', '')::uuid;
  exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  if v_q is null or (v_user is null and coalesce(p->>'tg_hash', '') = '') then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  if not exists (select 1 from public.learn_questions where id = v_q) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  begin
    insert into public.learn_reports (question_id, user_id, tg_hash, reason, note, via)
    values (v_q, v_user, nullif(p->>'tg_hash', ''), coalesce(nullif(p->>'reason', ''), 'other'), nullif(left(p->>'note', 500), ''), coalesce(nullif(p->>'via', ''), 'platform'))
    returning id into v_id;
  exception
    when unique_violation then return jsonb_build_object('ok', true, 'duplicate', true);
    when check_violation then return jsonb_build_object('ok', false, 'reason', 'bad_request');
  end;
  update public.learn_questions set report_count = report_count + 1 where id = v_q;
  select count(*) into v_open from public.learn_reports where question_id = v_q and status = 'open';
  if v_open >= 3 then
    update public.learn_questions set validated = false, status = 'flagged' where id = v_q and status = 'active';
    v_hidden := true;
  end if;
  return jsonb_build_object('ok', true, 'report_id', v_id, 'hidden', v_hidden);
end $$;

-- the admin review queue: open reports grouped by question, with the full question (answer included) and its citation
-- p = {limit?} -> [{question, reports:[{id, reason, note, via, created_at}], open}]
create or replace function public.learn_report_queue(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_lim int := least(50, greatest(1, coalesce((p->>'limit')::int, 10)));
begin
  return coalesce((select jsonb_agg(x order by (x->>'first_at')) from (
    select jsonb_build_object('question', public.learn_q_full(q) || jsonb_build_object('status', q.status, 'report_count', q.report_count),
           'open', count(r.id), 'first_at', min(r.created_at),
           'reports', jsonb_agg(jsonb_build_object('id', r.id, 'reason', r.reason, 'note', r.note, 'via', r.via, 'created_at', r.created_at) order by r.created_at)) x
      from public.learn_reports r join public.learn_questions q on q.id = r.question_id
     where r.status = 'open'
     group by q.id
     order by min(r.created_at) limit v_lim) s), '[]'::jsonb);
end $$;

-- p = {question_id, action: 'retire' | 'keep' | 'fix', by, fix?:{correct_index?, explanation?}} -> {ok, status}
--   retire: the question leaves the bank for good (reports accepted)   keep: the reports are rejected and the question is served again
--   fix: the admin corrects the key / explanation (reports accepted) and the question is served again
create or replace function public.learn_report_resolve(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_q uuid; v_act text := p->>'action'; v_by text := left(coalesce(p->>'by', ''), 40); v_ci smallint; v_ex text;
begin
  begin v_q := (p->>'question_id')::uuid; exception when others then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
  if not exists (select 1 from public.learn_questions where id = v_q) then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_act = 'retire' then
    update public.learn_questions set validated = false, status = 'retired' where id = v_q;
    update public.learn_reports set status = 'accepted', resolved_at = now(), resolved_by = v_by where question_id = v_q and status = 'open';
  elsif v_act = 'keep' then
    update public.learn_questions set validated = true, status = 'active' where id = v_q;
    update public.learn_reports set status = 'rejected', resolved_at = now(), resolved_by = v_by where question_id = v_q and status = 'open';
  elsif v_act = 'fix' then
    v_ci := nullif(p->'fix'->>'correct_index', '')::smallint; v_ex := nullif(p->'fix'->>'explanation', '');
    if v_ci is not null and (v_ci < 0 or v_ci > 3) then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
    begin
      update public.learn_questions set correct_index = coalesce(v_ci, correct_index), explanation = coalesce(v_ex, explanation),
             validated = true, status = 'active', verify = coalesce(verify, '{}'::jsonb) || jsonb_build_object('admin_fix', now()) where id = v_q;
    exception when check_violation then return jsonb_build_object('ok', false, 'reason', 'bad_request'); end;
    update public.learn_reports set status = 'accepted', resolved_at = now(), resolved_by = v_by where question_id = v_q and status = 'open';
  else return jsonb_build_object('ok', false, 'reason', 'bad_request'); end if;
  return jsonb_build_object('ok', true, 'status', (select status from public.learn_questions where id = v_q));
end $$;

-- p = {book_no} -> [{part, chapter_key, marks, term, source_url, source_title, year}]
create or replace function public.cur_blueprint_get(p jsonb) returns jsonb
language sql stable security definer set search_path = public, pg_temp
as $$ select coalesce(jsonb_agg(jsonb_build_object('part', part, 'chapter_key', chapter_key, 'marks', marks, 'term', term, 'source_url', source_url,
  'source_title', source_title, 'year', year) order by term, id), '[]'::jsonb) from public.cur_blueprints where book_no = p->>'book_code' $$;

-- ------------------------------------------------------------------ grants: service_role only --
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('cur_norm', 'cur_query', 'cur_status', 'cur_tree', 'cur_lesson_get', 'cur_search', 'cur_gen_targets',
              'cur_bank_insert', 'learn_report_add', 'learn_report_queue', 'learn_report_resolve', 'cur_blueprint_get', 'learn_q_full') loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon')          then execute format('revoke all on function %s from anon', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on function %s from authenticated', r.sig); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role')  then execute format('grant execute on function %s to service_role', r.sig); end if;
  end loop;
end $$;
