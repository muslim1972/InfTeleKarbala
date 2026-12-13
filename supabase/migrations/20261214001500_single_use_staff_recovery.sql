BEGIN;
CREATE TABLE public.staff_recovery_requests(
 employee uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
 reviewer uuid NOT NULL, request_id uuid NOT NULL UNIQUE, requested timestamptz NOT NULL DEFAULT clock_timestamp(),
 issued timestamptz, digest bytea UNIQUE, CHECK(employee<>reviewer)
);
ALTER TABLE public.staff_recovery_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_recovery_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.issue_staff_code(p_employee uuid,p_request uuid,p_identity_confirmed boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r public.staff_recovery_requests; code text;
BEGIN
 PERFORM public.core_require_aal2_if_enrolled();
 IF auth.uid() IS NULL OR p_identity_confirmed IS NOT TRUE OR NOT EXISTS
 (SELECT FROM auth.sessions WHERE id=(auth.jwt()->>'session_id')::uuid AND user_id=auth.uid()) THEN RETURN NULL; END IF;
 SELECT * INTO r FROM public.staff_recovery_requests WHERE employee=p_employee AND reviewer=auth.uid()
 AND (p_request IS NULL OR request_id=p_request) FOR UPDATE;
 IF NOT FOUND OR r.requested<=clock_timestamp()-interval '24 hours' OR r.issued IS NOT NULL
 OR auth.uid() IS DISTINCT FROM coalesce(public.recovery_manager(p_employee),public.recovery_officer(p_employee))
 OR NOT EXISTS(SELECT FROM public.profiles p WHERE p.id=p_employee AND p.role='user' AND p.admin_role IS NULL AND p.is_retired IS NOT TRUE)
 OR EXISTS(SELECT FROM public.account_events WHERE employee=p_employee AND kind='change' AND happened>=r.requested)
 THEN RETURN NULL; END IF;
 code:='R@7-'||upper(encode(extensions.gen_random_bytes(12),'hex'));
 UPDATE public.staff_recovery_requests SET digest=extensions.digest(code,'sha256'),issued=clock_timestamp() WHERE employee=p_employee;
 INSERT INTO public.account_events(employee,actor,kind) VALUES(p_employee,auth.uid(),'request');
 RETURN code;
END $$;

CREATE FUNCTION public.redeem_staff_code(p_username text,p_governorate text,p_code text,p_new text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r public.staff_recovery_requests; pw text:=trim(p_new);
BEGIN
 IF p_code IS NULL OR p_code !~ '^R@7-[A-F0-9]{24}$' THEN RETURN false; END IF;
 SELECT * INTO r FROM public.staff_recovery_requests WHERE digest=extensions.digest(p_code,'sha256') FOR UPDATE;
 IF NOT FOUND OR r.issued IS NULL OR r.issued<=clock_timestamp()-interval '15 minutes' THEN RETURN false; END IF;
 IF p_new IS NOT NULL THEN
   PERFORM FROM auth.users WHERE id=r.employee AND deleted_at IS NULL AND (banned_until IS NULL OR banned_until<now()) FOR UPDATE;
   IF NOT FOUND THEN RETURN false; END IF;
 END IF;
 IF NOT EXISTS(SELECT FROM public.profiles p WHERE p.id=r.employee AND lower(trim(p.username))=lower(trim(p_username))
 AND p.governorate=p_governorate AND p.role='user' AND p.admin_role IS NULL AND p.is_retired IS NOT TRUE)
 OR r.reviewer IS DISTINCT FROM coalesce(public.recovery_manager(r.employee),public.recovery_officer(r.employee))
 OR EXISTS(SELECT FROM public.account_events WHERE employee=r.employee AND kind='change' AND happened>=r.requested)
 OR r.issued<=clock_timestamp()-interval '15 minutes' THEN RETURN false; END IF;
 IF p_new IS NULL THEN RETURN true; END IF;
 IF pw ~* '^R@7-[A-F0-9]{24}$' OR octet_length(pw)>72 THEN RETURN false; END IF;
 PERFORM public.core_validate_strong_password(pw);
 PERFORM set_config('app.trusted_password_rpc','true',true);
 UPDATE auth.users SET encrypted_password=extensions.crypt(pw,extensions.gen_salt('bf',10)),updated_at=now() WHERE id=r.employee;
 UPDATE public.profiles SET password_hash=public.hash_password(pw),password=NULL,updated_at=now() WHERE id=r.employee;
 INSERT INTO public.password_assessments VALUES(r.employee,true) ON CONFLICT(user_id) DO UPDATE SET compliant=true;
 PERFORM public.revoke_user_sessions(r.employee);
 DELETE FROM public.staff_recovery_requests WHERE employee=r.employee;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.issue_staff_code(uuid,uuid,boolean),public.redeem_staff_code(text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_staff_code(uuid,uuid,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_staff_code(text,text,text,text) TO anon;

CREATE OR REPLACE FUNCTION public.request_local_recovery(p_username text,p_confirm boolean,p_governorate text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE emp public.profiles; mgr uuid; dest uuid; rid uuid:=gen_random_uuid(); eligible boolean;
 reply jsonb:=jsonb_build_object('success',true,'message','إذا كانت البيانات مطابقة فسيحال طلبك للتحقق من الهوية. لا ترسل كلمة المرور أو رمز المصادقة لأي شخص.');
BEGIN
 IF p_confirm IS NOT TRUE OR length(trim(p_username))<2 THEN RETURN reply; END IF;
 SELECT * INTO emp FROM public.profiles WHERE (p_governorate IS NULL OR governorate=p_governorate) AND lower(trim(username))=lower(trim(p_username)) AND is_retired IS NOT TRUE AND role NOT IN ('visitor','kiosk') LIMIT 1;
 IF NOT FOUND THEN PERFORM pg_sleep(0.04); RETURN reply; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('recovery:'||emp.id));
 IF EXISTS(SELECT FROM public.system_notifications WHERE sender_id=emp.id AND type='forgot_password' AND created_at>now()-interval '5 minutes') THEN PERFORM pg_sleep(0.04); RETURN reply; END IF;
 mgr:=public.recovery_manager(emp.id);
 dest:=coalesce(mgr,public.recovery_officer(emp.id));
 IF dest IS NULL THEN RAISE WARNING 'No recovery recipient configured'; RETURN reply; END IF;
 eligible:=emp.role='user' AND emp.admin_role IS NULL;
 IF eligible THEN
  INSERT INTO public.staff_recovery_requests(employee,reviewer,request_id) VALUES(emp.id,dest,rid)
  ON CONFLICT(employee) DO UPDATE SET reviewer=dest,request_id=rid,requested=clock_timestamp(),issued=NULL,digest=NULL
  WHERE staff_recovery_requests.issued IS NULL OR staff_recovery_requests.issued<=clock_timestamp()-interval '15 minutes';
  IF NOT FOUND THEN PERFORM pg_sleep(0.04); RETURN reply; END IF;
 END IF;
 INSERT INTO public.system_notifications(recipient_id,sender_id,type,title,content,metadata)
 VALUES(dest,emp.id,'forgot_password','طلب استعادة كلمة المرور',CASE WHEN mgr IS NULL THEN 'بسبب عدم توفر مسؤول مباشر ولا بديل مسؤول للموظف '||emp.full_name||' تم توجيه الإشعار لكم. ' ELSE '' END ||
 'أرسل إليك الموظف '||emp.full_name||' طلباً لتغيير كلمة المرور بسبب فقدان الحالية. يرجى التحقق من هويته شخصياً أو باتصال مستقل موثوق ثم '||
 CASE WHEN eligible THEN 'توليد رمز مؤقت من الطلب أو خيار كلمة المرور في إدارة دوام الكادر وإبلاغه به مباشرة. الرمز صالح لمدة 15 دقيقة لتعيين كلمة جديدة فقط.' WHEN mgr IS NULL THEN 'متابعة الاسترداد مع المخوّل في المحافظة.' ELSE 'إحالة الطلب إلى المخوّل من هنا عبر زر الإحالة.' END,
 jsonb_build_object('employee_id',emp.id,'employee_name',emp.full_name,'request_only',true,'review_manager',mgr IS NOT NULL AND NOT eligible,'staff_request',CASE WHEN eligible THEN rid END));
 PERFORM pg_sleep(0.04);
 RETURN reply;
END $$;

NOTIFY pgrst,'reload schema';
COMMIT;
