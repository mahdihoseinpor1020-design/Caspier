-- Caspier: authorized learning-bank imports, quality votes, and targeted indexes.
-- Run after RUN_THIS_LEARNING_IN_SUPABASE.sql and RUN_THIS_CURRICULUM_IN_SUPABASE.sql.
-- Idempotent. Never run against production automatically; the owner applies this SQL manually.

DO $$
BEGIN
  IF to_regclass('public.learn_questions') IS NULL OR to_regclass('public.learn_exams') IS NULL THEN
    RAISE EXCEPTION 'Caspier import migration: run the learning schema first. Nothing was changed.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.learn_import_batches (
  batch_id        TEXT PRIMARY KEY,
  source_name     TEXT NOT NULL,
  license_type    TEXT NOT NULL CHECK (license_type IN ('open_textbook','official_released_konkur','publisher_licensed','original_authored')),
  legal_confirmed BOOLEAN NOT NULL CHECK (legal_confirmed = true),
  version         TEXT NOT NULL,
  imported_by     TEXT NOT NULL DEFAULT 'admin',
  notes           TEXT NOT NULL DEFAULT '',
  question_count  INT NOT NULL DEFAULT 0 CHECK (question_count >= 0),
  revoked_at      TIMESTAMPTZ NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.learn_quality_votes (
  id          BIGSERIAL PRIMARY KEY,
  user_id     TEXT NOT NULL,
  question_id TEXT NOT NULL,
  vote        TEXT NOT NULL CHECK (vote IN ('up','down')),
  reason      TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, question_id)
);

ALTER TABLE public.learn_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learn_quality_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learn_questions ADD COLUMN IF NOT EXISTS retired BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.learn_questions ADD COLUMN IF NOT EXISTS import_batch_id TEXT;
ALTER TABLE public.learn_questions ADD COLUMN IF NOT EXISTS cite TEXT;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='learn_questions' AND column_name='status') THEN
    EXECUTE $q$UPDATE public.learn_questions SET retired = true WHERE status = 'retired' AND retired = false$q$;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.learn_questions'::regclass AND conname='learn_questions_import_batch_fk') THEN
    ALTER TABLE public.learn_questions ADD CONSTRAINT learn_questions_import_batch_fk
      FOREIGN KEY (import_batch_id) REFERENCES public.learn_import_batches(batch_id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='learn_import_batches' AND policyname='deny_all_import_batches') THEN
    CREATE POLICY deny_all_import_batches ON public.learn_import_batches FOR ALL USING (false) WITH CHECK (false);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='learn_quality_votes' AND policyname='deny_all_quality_votes') THEN
    CREATE POLICY deny_all_quality_votes ON public.learn_quality_votes FOR ALL USING (false) WITH CHECK (false);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON public.learn_import_batches, public.learn_quality_votes FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON public.learn_import_batches, public.learn_quality_votes FROM authenticated;
  END IF;
  REVOKE ALL ON public.learn_import_batches, public.learn_quality_votes FROM PUBLIC;
END $$;

CREATE INDEX IF NOT EXISTS idx_learn_quality_votes_qid ON public.learn_quality_votes (question_id, vote);
CREATE INDEX IF NOT EXISTS idx_learn_import_batches_active ON public.learn_import_batches (created_at DESC) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_learn_questions_topic_active ON public.learn_questions (topic_id, difficulty) WHERE retired = false AND validated = true;
CREATE INDEX IF NOT EXISTS idx_learn_exams_user_recent ON public.learn_exams (user_id, started_at DESC);
DO $$
BEGIN
  IF to_regclass('public.student_memory') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='student_memory' AND column_name='created_at') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_student_memory_user_kind ON public.student_memory (user_id, kind, created_at DESC)';
  END IF;
END $$;

-- All RPCs take one JSONB argument because the Worker wraps every PostgREST call as {"p": payload}.
-- A database caller must not be able to impersonate a user or insert arbitrary content.
DROP FUNCTION IF EXISTS public.learn_quality_vote_add(TEXT,TEXT,TEXT,TEXT);
CREATE OR REPLACE FUNCTION public.learn_quality_vote_add(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user TEXT := p->>'p_user_id';
  v_question TEXT := p->>'p_question_id';
  v_vote TEXT := p->>'p_vote';
  v_reason TEXT := left(coalesce(p->>'p_reason',''), 200);
BEGIN
  IF coalesce(v_user,'') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
     OR coalesce(v_question,'') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
     OR coalesce(v_vote,'') NOT IN ('up','down') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.learn_questions q WHERE q.id::text=v_question AND q.validated AND NOT q.retired) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'question_not_found');
  END IF;
  INSERT INTO public.learn_quality_votes (user_id, question_id, vote, reason)
  VALUES (v_user, v_question, v_vote, v_reason)
  ON CONFLICT (user_id, question_id) DO UPDATE
    SET vote=EXCLUDED.vote, reason=EXCLUDED.reason, created_at=now();
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.learn_import_batch_apply(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  m JSONB := coalesce(p->'meta','{}'::jsonb);
  t JSONB := coalesce(p->'topic','{}'::jsonb);
  items JSONB := coalesce(p->'questions','[]'::jsonb);
  v_batch TEXT := m->>'batch_id';
  v_source TEXT := m->>'source_name';
  v_license TEXT := m->>'license_type';
  v_version TEXT := m->>'version';
  v_imported_by TEXT := coalesce(m->>'imported_by','admin');
  v_topic_id TEXT := t->>'id';
  v_subject TEXT := t->>'subject';
  v_topic_title TEXT := t->>'title';
  v_n INT;
  v_unique INT;
  v_result JSONB;
  v_inserted INT;
  v_duplicates INT;
  v_rejected INT;
  v_linked INT;
BEGIN
  IF coalesce(jsonb_typeof(items),'') <> 'array' OR jsonb_array_length(items) NOT BETWEEN 1 AND 200 THEN
    RETURN jsonb_build_object('ok',false,'reason','invalid_batch_size');
  END IF;
  v_n := jsonb_array_length(items);
  SELECT count(DISTINCT x->>'stem_hash') INTO v_unique FROM jsonb_array_elements(items) x;
  IF v_unique <> v_n THEN RETURN jsonb_build_object('ok',false,'reason','duplicate_questions'); END IF;
  IF coalesce(v_batch,'') !~ '^[A-Za-z0-9_-]{4,48}$'
     OR length(coalesce(v_source,'')) NOT BETWEEN 2 AND 120
     OR coalesce(v_license,'') NOT IN ('open_textbook','official_released_konkur','publisher_licensed','original_authored')
     OR m->'legal_confirmed' IS DISTINCT FROM 'true'::jsonb
     OR length(coalesce(v_version,'')) NOT BETWEEN 1 AND 32
     OR length(v_imported_by) > 64
     OR length(coalesce(m->>'notes','')) > 240
     OR coalesce(v_topic_id,'') !~ '^[a-z0-9-]{2,20}$'
     OR coalesce(v_subject,'') NOT IN ('biology','chemistry','physics','math')
     OR length(coalesce(v_topic_title,'')) NOT BETWEEN 1 AND 80 THEN
    RETURN jsonb_build_object('ok',false,'reason','invalid_provenance_or_topic');
  END IF;
  IF EXISTS (SELECT 1 FROM public.learn_import_batches b WHERE b.batch_id=v_batch) THEN
    RETURN jsonb_build_object('ok',false,'reason','duplicate_batch');
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(items) x
    WHERE coalesce(jsonb_typeof(x),'') <> 'object'
       OR x->>'subject' IS DISTINCT FROM v_subject
       OR x->>'topic_id' IS DISTINCT FROM v_topic_id
       OR x->>'topic' IS DISTINCT FROM v_topic_title
       OR x->>'source' IS DISTINCT FROM 'seed'
       OR coalesce(x->>'difficulty','') NOT IN ('easy','medium','hard')
       OR coalesce(x->>'mistake_kind','') NOT IN ('conceptual','careless','calculation','trap')
       OR coalesce(x->>'stem_hash','') !~ '^[0-9a-f]{64}$'
       OR length(coalesce(x->>'stem','')) NOT BETWEEN 12 AND 600
       OR length(coalesce(x->>'concept','')) NOT BETWEEN 2 AND 80
       OR length(coalesce(x->>'explanation','')) NOT BETWEEN 20 AND 1600
       OR length(coalesce(x->>'why_tempting','')) > 800
       OR coalesce(x->>'correct_index','') !~ '^[0-3]$'
       OR CASE WHEN jsonb_typeof(x->'options')='array' THEN jsonb_array_length(x->'options') <> 4 ELSE true END
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(x->'options')='array' THEN x->'options' ELSE '[]'::jsonb END) o WHERE length(o) NOT BETWEEN 1 AND 220)
  ) THEN
    RETURN jsonb_build_object('ok',false,'reason','invalid_question');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(items) x JOIN public.learn_questions q ON q.stem_hash=x->>'stem_hash') THEN
    RETURN jsonb_build_object('ok',false,'reason','duplicate_question');
  END IF;

  INSERT INTO public.learn_import_batches(batch_id,source_name,license_type,legal_confirmed,version,imported_by,notes,question_count)
  VALUES (v_batch,v_source,v_license,true,v_version,v_imported_by,left(coalesce(m->>'notes',''),240),v_n);
  v_result := public.learn_bank_insert(jsonb_build_object('questions',items));
  v_inserted := coalesce((v_result->>'inserted')::INT,0);
  v_duplicates := coalesce((v_result->>'duplicates')::INT,0);
  v_rejected := coalesce((v_result->>'rejected')::INT,0);
  IF v_inserted <> v_n OR v_duplicates <> 0 OR v_rejected <> 0 THEN
    RAISE EXCEPTION 'learn_import_batch_apply: insert count mismatch; transaction rolled back';
  END IF;
  UPDATE public.learn_questions q
     SET import_batch_id=v_batch, cite=left(v_source || ' (' || v_version || ')',240)
   WHERE q.stem_hash IN (SELECT x->>'stem_hash' FROM jsonb_array_elements(items) x);
  GET DIAGNOSTICS v_linked = ROW_COUNT;
  IF v_linked <> v_n THEN RAISE EXCEPTION 'learn_import_batch_apply: provenance link mismatch; transaction rolled back'; END IF;
  RETURN jsonb_build_object('ok',true,'batch_id',v_batch,'inserted',v_inserted);
END $$;

CREATE OR REPLACE FUNCTION public.learn_import_batch_revoke(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_batch TEXT := p->>'batch_id';
  v_retired INT := 0;
BEGIN
  IF coalesce(v_batch,'') !~ '^[A-Za-z0-9_-]{4,48}$' THEN
    RETURN jsonb_build_object('ok',false,'reason','invalid_batch_id');
  END IF;
  UPDATE public.learn_import_batches SET revoked_at=coalesce(revoked_at,now()) WHERE batch_id=v_batch;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','batch_not_found'); END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='learn_questions' AND column_name='status') THEN
    EXECUTE 'UPDATE public.learn_questions SET retired=true, validated=false, status=''retired'' WHERE import_batch_id=$1 AND (retired=false OR validated=true OR status<>''retired'')' USING v_batch;
  ELSE
    UPDATE public.learn_questions SET retired=true, validated=false WHERE import_batch_id=v_batch AND (retired=false OR validated=true);
  END IF;
  GET DIAGNOSTICS v_retired = ROW_COUNT;
  RETURN jsonb_build_object('ok',true,'batch_id',v_batch,'retired',v_retired);
END $$;

REVOKE ALL ON FUNCTION public.learn_quality_vote_add(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.learn_import_batch_apply(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.learn_import_batch_revoke(JSONB) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON FUNCTION public.learn_quality_vote_add(JSONB) FROM anon;
    REVOKE ALL ON FUNCTION public.learn_import_batch_apply(JSONB) FROM anon;
    REVOKE ALL ON FUNCTION public.learn_import_batch_revoke(JSONB) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON FUNCTION public.learn_quality_vote_add(JSONB) FROM authenticated;
    REVOKE ALL ON FUNCTION public.learn_import_batch_apply(JSONB) FROM authenticated;
    REVOKE ALL ON FUNCTION public.learn_import_batch_revoke(JSONB) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.learn_quality_vote_add(JSONB) TO service_role;
    GRANT EXECUTE ON FUNCTION public.learn_import_batch_apply(JSONB) TO service_role;
    GRANT EXECUTE ON FUNCTION public.learn_import_batch_revoke(JSONB) TO service_role;
  END IF;
END $$;
