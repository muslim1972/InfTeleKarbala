-- D266. Owner-managed enrollment policy only. No change to existing factors,
-- factor challenges, roles, session lifetimes, or recovery requirements.
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE SCHEMA IF NOT EXISTS enrollment_policy;
REVOKE ALL ON SCHEMA enrollment_policy FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE enrollment_policy.director_opt_in (
  employee uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  office uuid NOT NULL UNIQUE REFERENCES public.departments(id) ON DELETE CASCADE,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decision text NOT NULL CHECK (decision = 'D266'),
  revoked_at timestamptz
);
ALTER TABLE enrollment_policy.director_opt_in ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON enrollment_policy.director_opt_in FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION enrollment_policy.is_optional(emp uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM enrollment_policy.director_opt_in e
    JOIN public.profiles p ON p.id=e.employee
    JOIN public.departments d ON d.id=e.office AND d.manager_id=p.id
    WHERE e.employee=emp AND e.revoked_at IS NULL AND d.level=1
      AND p.governorate='karbala' AND d.governorate=p.governorate
      AND p.role='admin' AND p.admin_role='general' AND p.is_retired IS NOT TRUE
      AND NOT coalesce(p.is_training_supervisor,false) AND NOT coalesce(p.has_kiosk_access,false)
      AND NOT EXISTS (SELECT FROM public.recovery_enrollment_required WHERE employee=emp)
  )
$$;
REVOKE ALL ON FUNCTION enrollment_policy.is_optional(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Preserve restart after enrollment and the recovery gate, including for the office holder.
CREATE OR REPLACE FUNCTION public.supervisor_mfa_state(p_uid uuid,p_sid uuid,p_at timestamptz)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE
 WHEN public.supervision_reason(p_uid) IS NULL THEN 'ok'
 WHEN EXISTS(SELECT FROM auth.mfa_factors f JOIN auth.sessions s ON s.user_id=f.user_id
   WHERE s.id=p_sid AND f.user_id=p_uid AND f.status='verified' AND f.created_at>=s.created_at) THEN 'restart'
 WHEN EXISTS(SELECT FROM auth.mfa_factors WHERE user_id=p_uid AND status='verified') THEN 'ok'
 WHEN EXISTS(SELECT FROM public.recovery_enrollment_required WHERE employee=p_uid) THEN 'enroll'
 WHEN enrollment_policy.is_optional(p_uid) THEN 'ok'
 WHEN p_at>=TIMESTAMPTZ '2026-12-28 00:00:00 Asia/Baghdad' THEN 'enroll'
 ELSE 'warn' END
$$;
CREATE OR REPLACE FUNCTION public.my_enrollment_reason() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT public.supervision_reason(auth.uid()) WHERE EXISTS(
   SELECT FROM auth.sessions s WHERE s.id=(auth.jwt()->>'session_id')::uuid AND s.user_id=auth.uid())
 AND NOT enrollment_policy.is_optional(auth.uid())
$$;
COMMIT;
