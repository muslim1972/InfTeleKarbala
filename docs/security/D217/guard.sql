-- D217. Review candidate only. Run as the actual application routine creator.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
-- Global for this creator in THIS database. Review non-API schema consumers first.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public, itpc REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
REVOKE CREATE ON SCHEMA public, itpc FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.profiles, public.leave_requests FROM PUBLIC, anon;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leave_requests ENABLE ROW LEVEL SECURITY;
-- Direct API writes only. Retain existing business checks inside trusted RPCs.
CREATE OR REPLACE FUNCTION public.d217_direct_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
 IF current_user IN ('anon','authenticated') THEN
   IF current_user = 'anon' OR auth.uid() IS NULL THEN
     RAISE insufficient_privilege USING MESSAGE='identity required';
   END IF;
   IF TG_RELID = 'public.profiles'::regclass THEN
     IF TG_OP='INSERT' OR NEW.id IS DISTINCT FROM OLD.id
       OR NEW.role IS DISTINCT FROM OLD.role OR NEW.admin_role IS DISTINCT FROM OLD.admin_role
       OR NEW.governorate IS DISTINCT FROM OLD.governorate
       OR NEW.has_capacities_access IS DISTINCT FROM OLD.has_capacities_access THEN
       RAISE insufficient_privilege USING MESSAGE='managed profile fields';
     END IF;
   ELSIF TG_RELID = 'public.leave_requests'::regclass THEN
     IF TG_OP='INSERT' THEN
       IF NEW.user_id IS DISTINCT FROM auth.uid() OR NEW.status IS DISTINCT FROM 'pending'
          OR NEW.is_deducted IS DISTINCT FROM false THEN
         RAISE insufficient_privilege USING MESSAGE='invalid initial state';
       END IF;
     ELSIF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.status IS DISTINCT FROM OLD.status
        OR NEW.is_deducted IS DISTINCT FROM OLD.is_deducted
        OR NEW.days_count IS DISTINCT FROM OLD.days_count THEN
       RAISE insufficient_privilege USING MESSAGE='managed leave fields';
     END IF;
   END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.d217_direct_guard() FROM PUBLIC, anon, authenticated;
-- AFTER sees the final row after other BEFORE triggers. Exceptions roll back the statement.
DROP TRIGGER IF EXISTS d217_direct_guard ON public.profiles;
CREATE TRIGGER d217_direct_guard AFTER INSERT OR UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.d217_direct_guard();
DROP TRIGGER IF EXISTS d217_direct_guard ON public.leave_requests;
CREATE TRIGGER d217_direct_guard AFTER INSERT OR UPDATE ON public.leave_requests
FOR EACH ROW EXECUTE FUNCTION public.d217_direct_guard();
DROP POLICY IF EXISTS d217_profile_update ON public.profiles;
CREATE POLICY d217_profile_update ON public.profiles AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (id=auth.uid()) WITH CHECK (id=auth.uid());
DROP POLICY IF EXISTS d217_leave_create ON public.leave_requests;
CREATE POLICY d217_leave_create ON public.leave_requests AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK (user_id=auth.uid() AND status='pending' AND is_deducted IS FALSE);
DROP POLICY IF EXISTS d217_leave_update ON public.leave_requests;
CREATE POLICY d217_leave_update ON public.leave_requests AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (user_id=auth.uid() AND status='pending' AND is_deducted IS FALSE)
 WITH CHECK (user_id=auth.uid() AND status='pending' AND is_deducted IS FALSE);
REVOKE DELETE, TRUNCATE ON public.profiles,public.leave_requests FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_available_profiles(),public.revoke_user_sessions(uuid)
 FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.can_access_attendance_settings(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_access_attendance_settings(uuid) TO authenticated;
COMMIT;
