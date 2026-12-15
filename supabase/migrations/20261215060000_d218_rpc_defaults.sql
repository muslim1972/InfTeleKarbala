-- D218. Run as supabase_admin. No changes to existing routines or schema grants.
-- Global PUBLIC defaults affect future routines in every schema for these creators.
-- Grant EXECUTE by signature within each future migration as needed.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
SET LOCAL search_path=pg_catalog,pg_temp;
CREATE TEMP TABLE d218_before ON COMMIT DROP AS
 SELECT oid, md5(p::text) AS digest FROM pg_proc p;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres, supabase_admin
 REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres, supabase_admin IN SCHEMA public, itpc
 REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
DO $d218$
BEGIN
 IF (SELECT count(*) FROM (
  SELECT c.creator, a.grantee
  FROM (VALUES ('postgres'::regrole::oid), ('supabase_admin'::regrole::oid)) c(creator)
  CROSS JOIN (VALUES (0::oid), ('public'::regnamespace::oid), ('itpc'::regnamespace::oid)) s(ns)
  LEFT JOIN pg_default_acl d ON d.defaclrole=c.creator AND d.defaclobjtype='f' AND d.defaclnamespace=s.ns
  CROSS JOIN LATERAL aclexplode(coalesce(d.defaclacl,
    CASE WHEN s.ns=0 THEN acldefault('f',c.creator) END)) a
  WHERE a.privilege_type='EXECUTE' AND CASE WHEN a.grantee=0 THEN true
    ELSE pg_has_role('anon',a.grantee,'USAGE') OR pg_has_role('authenticated',a.grantee,'USAGE') END
) grants_to_clients) <> 0 THEN
   RAISE EXCEPTION 'D218 unexpected client default';
 END IF;
 IF EXISTS (SELECT FROM pg_proc p FULL JOIN pg_temp.d218_before b ON p.oid=b.oid
            WHERE b.digest IS DISTINCT FROM md5(p::text) OR p.oid IS NULL) THEN
   RAISE EXCEPTION 'D218 concurrent routine change, aborting';
 END IF;
END $d218$;
COMMIT;
