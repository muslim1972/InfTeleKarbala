-- D248 / BE-ATT-02. D246 already verified the owner, key, freshness and enrollment.
-- Never call the detector or external services from the database transaction.
BEGIN;
SET LOCAL lock_timeout='2s';
CREATE FUNCTION attendance_private.require_detected_face() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    n integer;
    deadline timestamptz := clock_timestamp() + interval '750 milliseconds';
BEGIN
    LOOP
        SELECT j.faces INTO n
        FROM attendance_private.face_jobs j
        JOIN storage.objects o ON o.id=j.object_id AND o.version=j.version AND o.name=j.object_key
        WHERE j.object_id=NEW.object_id AND o.owner_id=NEW.employee_id::text
          AND o.bucket_id='attendance-snapshots' AND o.created_at=NEW.uploaded_at;
        IF NOT FOUND OR n IS NOT NULL OR clock_timestamp() >= deadline THEN EXIT; END IF;
        -- Normally resolved before submit. Only wait for an already queued upload.
        PERFORM pg_sleep(0.015);
    END LOOP;
    IF n IS NULL OR n < 0 THEN
        RAISE EXCEPTION 'لم تُسجّل البصمة. تعذّر فحص الصورة. يرجى التوجه إلى الطرفية لإثبات حضورك.';
    ELSIF n = 0 THEN
        RAISE EXCEPTION 'لم تُسجّل البصمة. لم يظهر وجه واضح في الصورة. أعد المحاولة أو توجّه إلى الطرفية لإثبات حضورك.';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION attendance_private.require_detected_face() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER d248_require_face BEFORE INSERT ON attendance_private.snapshot_claims
FOR EACH ROW EXECUTE FUNCTION attendance_private.require_detected_face();
COMMIT;
