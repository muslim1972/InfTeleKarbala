BEGIN;
CREATE FUNCTION public.my_request_push_targets(p_request uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT DISTINCT n.recipient_id
 FROM public.leave_requests l
 JOIN public.profiles sender ON sender.id=l.user_id
 JOIN public.system_notifications n ON n.sender_id=l.user_id AND n.metadata->>'request_id'=l.id::text
 JOIN public.profiles dest ON dest.id=n.recipient_id AND dest.governorate=sender.governorate
 WHERE l.id=p_request AND l.user_id=auth.uid() AND n.recipient_id<>l.user_id
   AND n.type IN ('leave_request','substitute_request','leave_auto_converted')
   AND l.created_at>=now()-interval '5 minutes' AND n.created_at>=now()-interval '5 minutes'
   AND dest.is_retired IS NOT TRUE AND dest.role IN ('admin','user')
$$;
REVOKE ALL ON FUNCTION public.my_request_push_targets(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.my_request_push_targets(uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.account_followup(p_gov text,p_employee uuid DEFAULT NULL,p_request boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET timezone='UTC' AS $$
DECLARE
 me public.profiles;
 target public.profiles;
 recipient_name text; previous_id uuid;
 result jsonb;
BEGIN
 me:=public.core_require_role(ARRAY['developer','it_supervisor','general']);
 IF coalesce(me.admin_role,'') NOT IN ('developer','it_supervisor','general')
 OR (me.admin_role='general' AND me.governorate IS DISTINCT FROM p_gov) THEN
  RAISE insufficient_privilege;
 END IF;
 IF p_request THEN
  SELECT * INTO target FROM public.profiles WHERE id=p_employee AND governorate=p_gov
   AND is_retired IS NOT TRUE AND coalesce(role,'user') NOT IN ('visitor','kiosk') FOR UPDATE;
  IF NOT FOUND OR target.id=me.id THEN RAISE insufficient_privilege; END IF;
  IF EXISTS(SELECT FROM public.account_events WHERE employee=p_employee AND actor IS NOT NULL AND kind='request' AND happened>now()-interval '30 minutes') THEN
   RAISE EXCEPTION 'recent_request';
  END IF;
  PERFORM public.core_require_aal2_if_enrolled();
  IF NOT public.recovery_eligible(target.id) OR (SELECT count(*) FROM public.profiles p WHERE lower(trim(p.username))=lower(trim(target.username)) AND p.governorate=p_gov)<>1 THEN
    RAISE EXCEPTION 'unavailable_account';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('recovery:'||target.id));
  SELECT request_id INTO previous_id FROM public.staff_recovery_requests WHERE employee=target.id;
  PERFORM public.request_local_recovery(target.username,true,p_gov);
  SELECT p.full_name INTO recipient_name FROM public.staff_recovery_requests r
    JOIN public.profiles p ON p.id=r.reviewer AND p.governorate=p_gov
    JOIN public.system_notifications n ON n.recipient_id=r.reviewer AND n.sender_id=r.employee
      AND n.type='forgot_password' AND n.metadata->>'staff_request'=r.request_id::text
    WHERE r.employee=target.id AND r.issued IS NULL AND r.request_id IS DISTINCT FROM previous_id
    ORDER BY n.created_at DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'no_new_request'; END IF;
  INSERT INTO public.account_events(employee,actor,kind) VALUES(target.id,me.id,'request');
 END IF;
 WITH population AS (
 SELECT p.id,p.full_name AS name,p.dept_text AS dept,u.last_sign_in_at AS login,
 EXISTS(SELECT FROM auth.mfa_factors f WHERE f.user_id=p.id AND f.status='verified') AS mfa,
 CASE WHEN r.last_attempt>now()-interval '15 minutes' AND r.last_attempt>coalesce(u.last_sign_in_at,'-infinity') THEN r.attempts END AS attempts,
 (SELECT max(happened) FROM public.account_events WHERE employee=p.id AND kind='change') AS changed,
 (SELECT max(happened) FROM public.account_events WHERE employee=p.id AND kind='request') AS requested,
 p.auth_revoked_at='2026-12-10 00:29:26.777135+03' AND u.updated_at=p.auth_revoked_at AND coalesce(u.last_sign_in_at,'-infinity')<p.auth_revoked_at AS rotated
 FROM public.profiles p JOIN auth.users u ON u.id=p.id
 LEFT JOIN public.api_rate_limits r ON r.ip_address='login:'||lower(trim(p.username))
 WHERE p.governorate=p_gov AND p.is_retired IS NOT TRUE AND coalesce(p.role,'user') NOT IN ('visitor','kiosk')
 AND (p_employee IS NULL OR p.id=p_employee)
 ), details AS (
 SELECT x.*,recipient_name AS routed_to,CASE WHEN requested>coalesce(greatest(login,changed),'-infinity') THEN 'طلب محال'
 WHEN rotated THEN 'تغيير أمني سابق' WHEN attempts>0 THEN 'محاولات بلا دخول لاحق' ELSE 'لا مؤشر حالياً' END AS state,
 (SELECT jsonb_agg(jsonb_build_object('at',e.happened,'kind',e.kind,'by',coalesce(t.full_name,'النظام أو جهة غير مسجلة')) ORDER BY e.happened DESC)
 FROM public.account_events e LEFT JOIN public.profiles t ON t.id=e.actor WHERE e.employee=x.id) AS history
 FROM population x)
 SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY (state='لا مؤشر حالياً'),name),'[]') INTO result FROM details d;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.account_followup(text,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.account_followup(text,uuid,boolean) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
