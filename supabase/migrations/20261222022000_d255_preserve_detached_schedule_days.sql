-- D255 / BE-ATT-01. Preserve two detached weeks without inventing schedules.
-- Run as owner. Archive rows use the original columns, IDs and values.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL DateStyle = 'ISO, YMD';

DO $repair$
DECLARE
  expected CONSTANT text := '306db31183432c63858488acca9a9ef5ef7f1c39b538c478bb4b5e2b532fff99';
  observed text;
  original text;
  total bigint;
  detached bigint;
  moved bigint;
BEGIN
  LOCK TABLE public.work_schedules, public.work_schedule_days IN SHARE ROW EXCLUSIVE MODE;
  IF row_security_active('public.work_schedules') OR row_security_active('public.work_schedule_days')
    OR row_security_active('public.profiles') OR row_security_active('public.attendance_records') THEN
    RAISE EXCEPTION 'D255: unfiltered owner view required';
  END IF;
  SELECT count(*), encode(sha256(convert_to(jsonb_agg(to_jsonb(d) ORDER BY d.id)::text,'UTF8')),'hex')
    INTO detached, observed
    FROM public.work_schedule_days d
    WHERE NOT EXISTS (SELECT FROM public.work_schedules s WHERE s.id=d.schedule_id);

  IF detached = 0 THEN
    IF to_regclass('attendance_private.schedule_day_recovery_d255') IS NOT NULL THEN
      SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(d) ORDER BY d.id)::text,'UTF8')),'hex') INTO observed
        FROM attendance_private.schedule_day_recovery_d255 d;
      IF observed IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'D255 archive differs from the approved snapshot';
      END IF;
    END IF;
    RAISE NOTICE 'D255: no detached days';
    RETURN;
  END IF;

  IF detached <> 14 OR observed IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'D255: unexpected detached rows, refusing to move any';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid='public.work_schedule_days'::regclass
    AND confrelid='public.work_schedules'::regclass AND contype='f' AND confdeltype='c'
    AND conname='work_schedule_days_schedule_id_fkey'
  ) OR EXISTS (SELECT FROM pg_constraint WHERE confrelid='public.work_schedule_days'::regclass)
    OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.work_schedule_days'::regclass AND NOT tgisinternal)
    OR EXISTS (SELECT FROM pg_rewrite WHERE ev_class='public.work_schedule_days'::regclass)
    OR EXISTS (SELECT FROM pg_publication_tables WHERE schemaname='public' AND tablename='work_schedule_days')
  THEN
    RAISE EXCEPTION 'D255: dependency drift';
  END IF;
  IF EXISTS (
    SELECT FROM public.work_schedule_days d
    WHERE NOT EXISTS (SELECT FROM public.work_schedules s WHERE s.id=d.schedule_id)
      AND (EXISTS (SELECT FROM public.profiles p WHERE p.work_schedule_id=d.schedule_id)
        OR EXISTS (SELECT FROM public.attendance_records a WHERE a.work_schedule_id=d.schedule_id))
  ) THEN
    RAISE EXCEPTION 'D255: detached week still referenced';
  END IF;

  SELECT count(*), encode(sha256(convert_to(jsonb_agg(to_jsonb(d) ORDER BY d.id)::text,'UTF8')),'hex')
    INTO total, original FROM public.work_schedule_days d;

  CREATE TABLE attendance_private.schedule_day_recovery_d255 (
    LIKE public.work_schedule_days INCLUDING CONSTRAINTS,
    PRIMARY KEY (id), UNIQUE (schedule_id, day_of_week)
  );
  ALTER TABLE attendance_private.schedule_day_recovery_d255 ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON attendance_private.schedule_day_recovery_d255
    FROM PUBLIC, anon, authenticated, service_role;
  COMMENT ON TABLE attendance_private.schedule_day_recovery_d255 IS
    'BE-ATT-01 D255. Two unassigned weeks, original values. Recover only with verified original parents.';

  -- Atomic transfer. No commit is possible if an insert or either equality check fails.
  WITH transferred AS (
    DELETE FROM public.work_schedule_days d
    WHERE NOT EXISTS (SELECT FROM public.work_schedules s WHERE s.id=d.schedule_id)
    RETURNING d.*
  )
  INSERT INTO attendance_private.schedule_day_recovery_d255 SELECT * FROM transferred;
  GET DIAGNOSTICS moved = ROW_COUNT;
  SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(d) ORDER BY d.id)::text,'UTF8')),'hex') INTO observed
    FROM attendance_private.schedule_day_recovery_d255 d;
  IF moved <> detached OR observed IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'D255: archive mismatch';
  END IF;

  SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(d) ORDER BY d.id)::text,'UTF8')),'hex') INTO observed FROM (
    SELECT * FROM public.work_schedule_days
    UNION ALL SELECT * FROM attendance_private.schedule_day_recovery_d255
  ) d;
  IF observed IS DISTINCT FROM original
    OR (SELECT count(*) FROM public.work_schedule_days) <> total - detached
    OR EXISTS (SELECT FROM public.work_schedule_days d WHERE NOT EXISTS (SELECT FROM public.work_schedules s WHERE s.id=d.schedule_id))
  THEN
    RAISE EXCEPTION 'D255: set mismatch';
  END IF;
  RAISE NOTICE 'D255: active=%, archived=%, exact union=%', total-detached, detached, total;
END
$repair$;
COMMIT;
