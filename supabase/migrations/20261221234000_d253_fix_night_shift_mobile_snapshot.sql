-- D253 / BE-ATT-02: Allow legitimate night-shift handover/midnight-bridge/rest INSERT punches
-- where check_in_snapshot_url is NULL while enforcing strict 1-punch and slot-URL parity
-- with the fresh verified snapshot_url in raw_punches -> -1 (D246 + D248 preserved).
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE OR REPLACE FUNCTION attendance_private.require_mobile_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $guard$
DECLARE
  caller uuid := auth.uid();
  latest jsonb;
  ref text;
  object_key text;
  prefix CONSTANT text := 'https://khr-itpc.egov.iq/storage/v1/object/public/attendance-snapshots/';
  failure CONSTANT text := 'لم تُسجّل البصمة. تعذّر إثبات حضورك باستخدام هذا الجهاز. يرجى التوجه إلى الطرفية لإثبات حضورك.';
  cutoff timestamptz := clock_timestamp() - interval '3 minutes';
BEGIN
  -- Existing permissions and kiosk binding checks still apply upstream.
  IF caller IS DISTINCT FROM NEW.employee_id OR caller IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    -- Notes, admin annotations and late linking of an existing image are not punches.
    IF ROW(NEW.check_in,NEW.check_out,NEW.time_leave_out,NEW.time_leave_return,
           NEW.time_leave_out_2,NEW.time_leave_return_2,NEW.raw_punches,NEW.status)
       IS NOT DISTINCT FROM
       ROW(OLD.check_in,OLD.check_out,OLD.time_leave_out,OLD.time_leave_return,
           OLD.time_leave_out_2,OLD.time_leave_return_2,OLD.raw_punches,OLD.status)
    THEN RETURN NEW; END IF;
  END IF;

  IF jsonb_typeof(NEW.raw_punches) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING MESSAGE = failure;
  END IF;
  latest := NEW.raw_punches -> -1;
  ref := latest ->> 'snapshot_url';
  object_key := substr(ref, length(prefix)+1);
  IF ref IS NULL OR NOT starts_with(ref,prefix)
     OR object_key !~ '^snapshot_[0-9]+_[a-z0-9]+[.](jpg|webp|png)$'
     OR coalesce(latest->>'is_virtual','false') <> 'false'
     OR (TG_OP = 'INSERT' AND (
           jsonb_array_length(NEW.raw_punches) <> 1
        OR (NEW.check_in IS NOT NULL AND NEW.check_in_snapshot_url IS DISTINCT FROM ref)
        OR (NEW.check_out IS NOT NULL AND NEW.check_out_snapshot_url IS DISTINCT FROM ref)
        OR (NEW.check_in_snapshot_url IS NOT NULL AND NEW.check_in_snapshot_url IS DISTINCT FROM ref)
        OR (NEW.check_out_snapshot_url IS NOT NULL AND NEW.check_out_snapshot_url IS DISTINCT FROM ref)
     ))
     OR NOT EXISTS (SELECT FROM public.profiles p WHERE p.id=caller
                    AND jsonb_typeof(p.face_descriptor)='array' AND p.face_descriptor->0 IS NOT NULL)
  THEN RAISE EXCEPTION USING MESSAGE = failure; END IF;

  DELETE FROM attendance_private.snapshot_claims
    WHERE employee_id=caller AND uploaded_at < cutoff;
  INSERT INTO attendance_private.snapshot_claims(object_id,employee_id,uploaded_at)
    SELECT o.id,caller,o.created_at FROM storage.objects o
    WHERE o.bucket_id='attendance-snapshots' AND o.name=object_key
      AND o.owner_id=caller::text AND o.created_at BETWEEN cutoff AND clock_timestamp()
      AND o.metadata->>'mimetype' IN ('image/jpeg','image/webp','image/png')
      AND (o.metadata->>'size')::bigint > 0
    ON CONFLICT (object_id) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION USING MESSAGE = failure; END IF;
  RETURN NEW;
END
$guard$;

REVOKE ALL ON FUNCTION attendance_private.require_mobile_snapshot() FROM PUBLIC, anon, authenticated;
COMMIT;
