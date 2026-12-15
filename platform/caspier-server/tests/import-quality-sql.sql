-- Runs only against the disposable ks_all database created by check-all-sql.sh.
DO $$
DECLARE
  payload JSONB := jsonb_build_object(
    'meta', jsonb_build_object(
      'batch_id','ci_import_quality_001', 'source_name','Caspier CI original content',
      'license_type','original_authored', 'legal_confirmed',true, 'version','ci1',
      'imported_by','ci', 'notes','ephemeral integration test'
    ),
    'topic', jsonb_build_object('id','bio-10-1','subject','biology','title','زیست شناسی'),
    'questions', jsonb_build_array(jsonb_build_object(
      'subject','biology','topic_id','bio-10-1','topic','زیست شناسی','concept','ساختار یاخته',
      'difficulty','medium','stem','کدام گزینه درباره یاخته گیاهی درست است؟',
      'options',jsonb_build_array('یاخته گیاهی دیواره دارد','یاخته گیاهی هسته ندارد','یاخته گیاهی ریبوزوم ندارد','یاخته گیاهی غشا ندارد'),
      'correct_index',0,'explanation','یاخته گیاهی دیواره سلولی دارد و این ویژگی آن را از یاخته جانوری متمایز می‌کند.',
      'why_tempting','','mistake_kind','conceptual','source','seed','model',null,
      'stem_hash',repeat('a',64)
    ))
  );
  r JSONB;
  qid TEXT;
  q_validated BOOLEAN;
  q_retired BOOLEAN;
BEGIN
  r := public.learn_import_batch_apply(payload);
  IF r->>'ok' <> 'true' OR (r->>'inserted')::int <> 1 OR r->>'batch_id' <> 'ci_import_quality_001' THEN
    RAISE EXCEPTION 'valid import failed: %', r;
  END IF;
  SELECT id::text INTO qid FROM public.learn_questions WHERE stem_hash=repeat('a',64);
  IF qid IS NULL THEN RAISE EXCEPTION 'import did not persist the question'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.learn_questions WHERE id::text=qid AND import_batch_id='ci_import_quality_001' AND cite='Caspier CI original content (ci1)' AND validated AND NOT retired) THEN
    RAISE EXCEPTION 'import provenance or active state was not linked atomically';
  END IF;

  r := public.learn_quality_vote_add(jsonb_build_object(
    'p_user_id','00000000-0000-4000-8000-000000000001','p_question_id',qid,'p_vote','down','p_reason','CI test'
  ));
  IF r->>'ok' <> 'true' OR NOT EXISTS (SELECT 1 FROM public.learn_quality_votes WHERE user_id='00000000-0000-4000-8000-000000000001' AND question_id=qid AND vote='down') THEN
    RAISE EXCEPTION 'quality vote did not persist';
  END IF;

  r := public.learn_import_batch_apply(jsonb_set(payload,'{meta,batch_id}',to_jsonb('ci_import_quality_duplicate'::text),true));
  IF r->>'ok' <> 'false' OR r->>'reason' <> 'duplicate_question' OR EXISTS (SELECT 1 FROM public.learn_import_batches WHERE batch_id='ci_import_quality_duplicate') THEN
    RAISE EXCEPTION 'duplicate import was not rejected before writing: %', r;
  END IF;

  r := public.learn_import_batch_revoke(jsonb_build_object('batch_id','ci_import_quality_001'));
  IF r->>'ok' <> 'true' OR (r->>'retired')::int <> 1 THEN RAISE EXCEPTION 'batch revoke failed: %', r; END IF;
  SELECT validated, retired INTO q_validated, q_retired FROM public.learn_questions WHERE id::text=qid;
  IF q_validated OR NOT q_retired OR NOT EXISTS (SELECT 1 FROM public.learn_import_batches WHERE batch_id='ci_import_quality_001' AND revoked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'revoked questions remain active or batch is not marked revoked';
  END IF;

  r := public.learn_import_batch_revoke(jsonb_build_object('batch_id','ci_import_quality_missing'));
  IF r->>'ok' <> 'false' OR r->>'reason' <> 'batch_not_found' THEN RAISE EXCEPTION 'missing batch revoke should fail closed: %', r; END IF;
END $$;
