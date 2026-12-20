-- D248 / BE-ATT-02. Only the dedicated worker may report detection.
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE ROLE itpc_yunet LOGIN NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE itpc_yunet SET statement_timeout = '3s';
ALTER ROLE itpc_yunet SET search_path = pg_catalog;
GRANT CONNECT ON DATABASE postgres TO itpc_yunet;
GRANT USAGE ON SCHEMA attendance_private TO itpc_yunet;
CREATE TABLE attendance_private.face_jobs (
    object_id uuid PRIMARY KEY,
    object_key text NOT NULL,
    version text NOT NULL,
    queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    faces integer CHECK (faces >= -1),
    finished_at timestamptz
);
CREATE INDEX face_jobs_time ON attendance_private.face_jobs(queued_at);
REVOKE ALL ON attendance_private.face_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT (object_id, object_key, version, queued_at, faces),
      UPDATE (faces) ON attendance_private.face_jobs TO itpc_yunet;

CREATE FUNCTION attendance_private.finish_face_job() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF OLD.faces IS NOT NULL OR NEW.faces IS NULL THEN
        RAISE EXCEPTION 'Detection already completed or empty';
    END IF;
    NEW.finished_at := clock_timestamp();
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION attendance_private.finish_face_job() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER d248_finished BEFORE UPDATE OF faces ON attendance_private.face_jobs
FOR EACH ROW EXECUTE FUNCTION attendance_private.finish_face_job();

CREATE FUNCTION attendance_private.enqueue_face() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF NEW.bucket_id = 'attendance-snapshots'
        AND NEW.name ~ '^snapshot_[0-9]+_[a-z0-9]+[.](jpg|webp|png)$'
        AND NEW.version ~ '^[0-9a-f-]{36}$' THEN
        DELETE FROM attendance_private.face_jobs WHERE queued_at < now() - interval '10 minutes'
            OR (object_id=NEW.id AND version IS DISTINCT FROM NEW.version);
        INSERT INTO attendance_private.face_jobs(object_id,object_key,version)
          VALUES(NEW.id,NEW.name,NEW.version)
          ON CONFLICT (object_id) DO NOTHING;
        PERFORM pg_notify('d248_upload','');
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION attendance_private.enqueue_face() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER d248_upload AFTER INSERT OR UPDATE OF version ON storage.objects
FOR EACH ROW WHEN (NEW.bucket_id='attendance-snapshots')
EXECUTE FUNCTION attendance_private.enqueue_face();
COMMIT;
