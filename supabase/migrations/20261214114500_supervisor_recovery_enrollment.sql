BEGIN;
CREATE TABLE public.recovery_enrollment_required(
 employee uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
 required_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.recovery_enrollment_required ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.recovery_enrollment_required FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.supervision_reason(emp uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(
  CASE p.admin_role WHEN 'developer' THEN 'مطوّر النظام' WHEN 'hr' THEN 'إشراف إدارة الموظفين'
  WHEN 'general' THEN 'الإشراف العام' WHEN 'finance' THEN 'إشراف المالية'
  WHEN 'biometric' THEN 'إشراف البصمة' WHEN 'media' THEN 'إشراف الإعلام'
  WHEN 'it_supervisor' THEN 'إشراف تقنية المعلومات' END,
  CASE WHEN p.role='admin' OR nullif(trim(p.admin_role),'') IS NOT NULL THEN 'صلاحيات إدارية' END,
  (SELECT CASE WHEN d.manager_id=emp THEN 'مسؤول ' ELSE 'بديل مسؤول ' END||d.name
   FROM public.departments d WHERE d.governorate=p.governorate AND emp IN(d.manager_id,d.deputy_manager_id)
   ORDER BY (d.manager_id=emp) DESC NULLS LAST,d.level,d.id LIMIT 1),
  CASE WHEN p.is_training_supervisor THEN 'إشراف التدريب' WHEN p.has_attendance_access THEN 'إدارة الحضور'
   WHEN p.has_kiosk_access THEN 'إدارة الكيوسك' END)
 FROM public.profiles p WHERE p.id=emp AND p.role IN ('admin','user')
$$;
REVOKE ALL ON FUNCTION public.supervision_reason(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.my_enrollment_reason() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT public.supervision_reason(auth.uid()) WHERE EXISTS(
   SELECT FROM auth.sessions s WHERE s.id=(auth.jwt()->>'session_id')::uuid AND s.user_id=auth.uid())
$$;
REVOKE ALL ON FUNCTION public.my_enrollment_reason() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_enrollment_reason() TO authenticated;

CREATE OR REPLACE FUNCTION public.supervisor_mfa_state(p_uid uuid,p_sid uuid,p_at timestamptz)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE
 WHEN public.supervision_reason(p_uid) IS NULL THEN 'ok'
 WHEN EXISTS(SELECT FROM auth.mfa_factors f JOIN auth.sessions s ON s.user_id=f.user_id
   WHERE s.id=p_sid AND f.user_id=p_uid AND f.status='verified' AND f.created_at>=s.created_at) THEN 'restart'
 WHEN EXISTS(SELECT FROM auth.mfa_factors WHERE user_id=p_uid AND status='verified') THEN 'ok'
 WHEN EXISTS(SELECT FROM public.recovery_enrollment_required WHERE employee=p_uid) THEN 'enroll'
 WHEN p_at>=TIMESTAMPTZ '2026-12-28 00:00:00 Asia/Baghdad' THEN 'enroll'
 ELSE 'warn' END
$$;

-- Keep session validation and existing password policies intact.
DO $$
DECLARE original text; revised text;
BEGIN
 original:=pg_get_functiondef('public.password_request_guard()'::regprocedure);
 revised:=replace(original,'''/rpc/password_gate''','''/rpc/my_enrollment_reason'',''/rpc/password_gate''');
 IF original=revised THEN RAISE EXCEPTION 'Review request guard'; END IF;
 EXECUTE revised;
 original:=pg_get_functiondef('public.redeem_staff_code(text,text,text,text)'::regprocedure);
 revised:=replace(original,'PERFORM public.revoke_user_sessions(r.employee);',
 'PERFORM public.revoke_user_sessions(r.employee);
 IF public.supervision_reason(r.employee) IS NOT NULL AND NOT EXISTS(
  SELECT FROM auth.mfa_factors WHERE user_id=r.employee AND status=''verified'') THEN
  INSERT INTO public.recovery_enrollment_required(employee) VALUES(r.employee)
  ON CONFLICT(employee) DO UPDATE SET required_at=clock_timestamp();
 END IF;');
 IF original=revised THEN RAISE EXCEPTION 'Review recovery redemption'; END IF;
 EXECUTE revised;
END $$;

CREATE OR REPLACE FUNCTION public.recovery_eligible(emp uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM public.profiles p JOIN auth.users u ON u.id=p.id
 WHERE p.id=emp AND p.is_retired IS NOT TRUE AND p.role IN ('admin','user')
 AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now()))
$$;
-- No second approval or exception for privileged employees. Retire the marker only
-- after the verified session has been ended; the normal deadline is independent.
CREATE OR REPLACE FUNCTION public.finish_supervisor_enrollment() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid uuid:=auth.uid(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
BEGIN
 IF uid IS NULL OR sid IS NULL OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2'
   OR public.supervisor_mfa_state(uid,sid,statement_timestamp()) <> 'restart' THEN
   RAISE EXCEPTION 'Enrollment verification required' USING ERRCODE='42501';
 END IF;
 DELETE FROM auth.refresh_tokens r WHERE r.session_id=sid AND r.user_id=uid::text;
 DELETE FROM auth.sessions s WHERE s.id=sid AND s.user_id=uid;
 IF NOT FOUND THEN RETURN false; END IF;
 DELETE FROM public.recovery_enrollment_required WHERE employee=uid;
 RETURN true;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
