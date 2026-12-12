-- D199 / BE-CORE-06. Retire only the single-column legacy test artifact.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
DO $retire$
DECLARE target oid := to_regclass('public.v_dept1');
BEGIN
  IF target IS NULL THEN RETURN; END IF;
  LOCK TABLE public.v_dept1 IN ACCESS EXCLUSIVE MODE;
  IF target <> 'public.v_dept1'::regclass OR NOT EXISTS (
    SELECT FROM pg_class WHERE oid=target AND relkind='r' AND NOT relhastriggers
    AND NOT relhasindex AND NOT relhasrules AND NOT relispartition
  ) OR (SELECT count(*) FROM pg_attribute WHERE attrelid=target AND attnum>0 AND NOT attisdropped) <> 1
    OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=target AND attname='id' AND atttypid='uuid'::regtype AND NOT attisdropped)
    OR (SELECT count(*) FROM public.v_dept1) <> 1
    OR NOT EXISTS (SELECT FROM public.v_dept1 t JOIN public.departments d ON d.id=t.id)
    OR EXISTS (SELECT FROM pg_proc WHERE prosrc ~* '\mv_dept1\M')
    OR EXISTS (SELECT FROM pg_publication_tables WHERE schemaname='public' AND tablename='v_dept1')
    OR EXISTS (SELECT FROM pg_inherits WHERE inhparent=target OR inhrelid=target)
  THEN RAISE EXCEPTION 'D199 preconditions changed'; END IF;
  IF to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT FROM cron.job WHERE command ~* '\mv_dept1\M') THEN
      RAISE EXCEPTION 'D199 scheduled dependency';
    END IF;
  END IF;
  DROP TABLE public.v_dept1 RESTRICT;
END $retire$;
NOTIFY pgrst,'reload schema';
COMMIT;
