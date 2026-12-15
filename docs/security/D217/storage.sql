-- Candidate for attendance-snapshots only. Provision approved readers separately.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE SCHEMA IF NOT EXISTS d217_private;
REVOKE ALL ON SCHEMA d217_private FROM PUBLIC,anon,authenticated;
GRANT USAGE ON SCHEMA d217_private TO authenticated;
CREATE TABLE d217_private.snapshot_readers(
 object_id uuid NOT NULL REFERENCES storage.objects(id) ON DELETE CASCADE,
 reader uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(object_id,reader)
);
REVOKE ALL ON d217_private.snapshot_readers FROM PUBLIC,anon,authenticated;
ALTER TABLE d217_private.snapshot_readers ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON d217_private.snapshot_readers TO authenticated;
CREATE POLICY own_grants ON d217_private.snapshot_readers FOR SELECT TO authenticated
 USING(reader=auth.uid() AND expires_at>statement_timestamp());
DO $$
BEGIN
 IF NOT EXISTS(SELECT FROM storage.buckets WHERE id='attendance-snapshots' AND public IS FALSE)
 OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='storage.objects'::regclass) THEN
 RAISE EXCEPTION 'Requires private bucket and active RLS'; END IF;
END $$;
CREATE POLICY d217_anon ON storage.objects AS RESTRICTIVE FOR ALL TO anon
 USING(bucket_id<>'attendance-snapshots') WITH CHECK(bucket_id<>'attendance-snapshots');
CREATE POLICY d217_read ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
 USING(bucket_id<>'attendance-snapshots' OR EXISTS(
 SELECT FROM d217_private.snapshot_readers r WHERE r.object_id=objects.id AND r.reader=auth.uid()
 AND r.expires_at>statement_timestamp()));
CREATE POLICY d217_replace ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(bucket_id<>'attendance-snapshots') WITH CHECK(bucket_id<>'attendance-snapshots');
CREATE POLICY d217_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING(bucket_id<>'attendance-snapshots');
COMMIT;
