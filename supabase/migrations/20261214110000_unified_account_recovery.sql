BEGIN;
-- A notification is never an authorization. Only the private request can authorize issuance.
CREATE FUNCTION public.recovery_eligible(emp uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM public.profiles p JOIN auth.users u ON u.id=p.id
 WHERE p.id=emp AND p.is_retired IS NOT TRUE AND p.role IN ('admin','user')
 AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now())
 AND ((p.role='user' AND p.admin_role IS NULL) OR EXISTS(
   SELECT FROM auth.mfa_factors f WHERE f.user_id=emp AND f.factor_type='totp' AND f.status='verified')))
$$;
REVOKE ALL ON FUNCTION public.recovery_eligible(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.staff_recovery_status(p_employee uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r public.staff_recovery_requests; state text; actor uuid:=auth.uid();
BEGIN
 PERFORM public.core_require_aal2_if_enrolled();
 IF actor IS NULL OR actor=p_employee OR NOT EXISTS(
   SELECT FROM auth.sessions WHERE user_id=actor AND id=(auth.jwt()->>'session_id')::uuid
 ) THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM public.staff_recovery_requests WHERE employee=p_employee AND reviewer=actor;
 IF actor IS DISTINCT FROM coalesce(public.recovery_manager(p_employee),public.recovery_officer(p_employee)) THEN state:='routed';
 ELSIF r.employee IS NULL THEN state:='missing';
 ELSIF p_request IS NOT NULL AND p_request<>r.request_id THEN state:='replaced';
 ELSIF r.issued IS NOT NULL THEN state:=CASE WHEN r.issued+interval '15 minutes'>clock_timestamp() THEN 'issued' ELSE 'expired' END;
 ELSIF r.requested+interval '24 hours'<=clock_timestamp() THEN state:='expired';
 ELSIF NOT public.recovery_eligible(p_employee) THEN state:='protected';
 ELSIF EXISTS(SELECT FROM public.account_events WHERE employee=p_employee AND kind='change' AND happened>=r.requested) THEN state:='changed';
 ELSE state:='ready'; END IF;
 RETURN jsonb_build_object('state',state,'request',r.request_id,'name',(SELECT full_name FROM public.profiles WHERE id=r.employee),
  'expires',r.issued+interval '15 minutes');
END $$;

CREATE OR REPLACE FUNCTION public.issue_staff_code(p_employee uuid,p_request uuid,p_identity_confirmed boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE code text;
BEGIN
 IF p_identity_confirmed IS NOT TRUE OR p_request IS NULL THEN RETURN NULL; END IF;
 PERFORM FROM public.staff_recovery_requests WHERE employee=p_employee AND reviewer=auth.uid() AND request_id=p_request FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM FROM auth.users WHERE id=p_employee FOR UPDATE;
 IF public.staff_recovery_status(p_employee,p_request)->>'state' IS DISTINCT FROM 'ready' THEN RETURN NULL; END IF;
 code:='R@7-'||upper(encode(extensions.gen_random_bytes(12),'hex'));
 -- Retire the old login secret. The temporary value never authenticates with GoTrue.
 UPDATE auth.users SET encrypted_password=extensions.crypt(encode(extensions.gen_random_bytes(32),'hex'),extensions.gen_salt('bf',10)),
    updated_at=clock_timestamp() WHERE id=p_employee;
 -- The profile guard forbids supervisors writing another employee's revocation stamp.
 DELETE FROM auth.refresh_tokens WHERE user_id=p_employee::text OR session_id IN (SELECT id FROM auth.sessions WHERE user_id=p_employee);
 DELETE FROM auth.sessions WHERE user_id=p_employee;
 UPDATE public.staff_recovery_requests SET digest=extensions.digest(code,'sha256'),issued=clock_timestamp() WHERE employee=p_employee;
 INSERT INTO public.account_events(employee,actor,kind) VALUES(p_employee,auth.uid(),'request');
 RETURN code;
END $$;

CREATE FUNCTION public.finish_staff_delivery(p_request uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM public.core_require_aal2_if_enrolled();
 UPDATE public.system_notifications n SET is_read=true
 WHERE n.recipient_id=auth.uid() AND n.type='forgot_password' AND n.metadata->>'staff_request'=p_request::text
 AND EXISTS(SELECT FROM public.staff_recovery_requests r WHERE r.request_id=p_request AND r.employee=n.sender_id AND r.reviewer=auth.uid() AND r.issued IS NOT NULL);
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.finish_staff_delivery(uuid),public.staff_recovery_status(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.finish_staff_delivery(uuid),public.staff_recovery_status(uuid,uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.pending_staff_referral(uuid),public.forward_recovery(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.redeem_staff_code(p_username text,p_governorate text,p_code text,p_new text) RETURNS boolean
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
 AND p.governorate=p_governorate AND public.recovery_eligible(p.id))
 OR r.reviewer IS DISTINCT FROM coalesce(public.recovery_manager(r.employee),public.recovery_officer(r.employee))
 OR EXISTS(SELECT FROM public.account_events WHERE employee=r.employee AND kind='change' AND happened>=r.issued)
 OR r.issued<=clock_timestamp()-interval '15 minutes' THEN RETURN false; END IF;
 IF p_new IS NULL THEN RETURN true; END IF;
 IF pw ~* '^R@7-[A-F0-9]{24}$' OR octet_length(pw)>72 THEN RETURN false; END IF;
 PERFORM public.core_validate_strong_password(pw);
 PERFORM set_config('app.trusted_password_rpc','true',true);
 UPDATE auth.users SET encrypted_password=extensions.crypt(pw,extensions.gen_salt('bf',10)),updated_at=now() WHERE id=r.employee;
 UPDATE public.profiles SET password_hash=public.hash_password(pw),password=NULL,updated_at=now() WHERE id=r.employee;
 INSERT INTO public.password_assessments VALUES(r.employee,true) ON CONFLICT(user_id) DO UPDATE SET compliant=true;
 PERFORM public.revoke_user_sessions(r.employee);
 UPDATE public.system_notifications SET is_read=true WHERE recipient_id=r.reviewer AND type='forgot_password' AND metadata->>'staff_request'=r.request_id::text;
 DELETE FROM public.staff_recovery_requests WHERE employee=r.employee;
 RETURN true;
END $$;
CREATE OR REPLACE FUNCTION public.request_local_recovery(p_username text,p_confirm boolean,p_governorate text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE emp public.profiles; mgr uuid; dest uuid; rid uuid:=gen_random_uuid(); eligible boolean;
 reply jsonb:=jsonb_build_object('success',true,'message','إذا كانت البيانات مطابقة فسيحال طلبك للتحقق من الهوية. لا ترسل كلمة المرور أو رمز المصادقة لأي شخص.');
BEGIN
 IF p_confirm IS NOT TRUE OR length(trim(p_username))<2 THEN RETURN reply; END IF;
 SELECT * INTO emp FROM public.profiles WHERE (p_governorate IS NULL OR governorate=p_governorate) AND lower(trim(username))=lower(trim(p_username)) AND is_retired IS NOT TRUE AND role NOT IN ('visitor','kiosk') LIMIT 1;
 IF NOT FOUND THEN PERFORM pg_sleep(0.04); RETURN reply; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('recovery:'||emp.id));

 mgr:=public.recovery_manager(emp.id);
 dest:=coalesce(mgr,public.recovery_officer(emp.id));
 IF dest IS NULL THEN RAISE WARNING 'No recovery recipient configured'; RETURN reply; END IF;
 IF EXISTS(SELECT FROM public.system_notifications n WHERE n.sender_id=emp.id AND n.recipient_id=dest
  AND n.type='forgot_password' AND n.metadata->>'flow'='D209' AND n.created_at>now()-interval '5 minutes') THEN
  PERFORM pg_sleep(0.04); RETURN reply;
 END IF;
 eligible:=public.recovery_eligible(emp.id);
 IF eligible THEN
  INSERT INTO public.staff_recovery_requests(employee,reviewer,request_id) VALUES(emp.id,dest,rid)
  ON CONFLICT(employee) DO UPDATE SET reviewer=dest,request_id=rid,requested=clock_timestamp(),issued=NULL,digest=NULL
  WHERE staff_recovery_requests.issued IS NULL OR staff_recovery_requests.issued<=clock_timestamp()-interval '15 minutes';
  IF NOT FOUND THEN PERFORM pg_sleep(0.04); RETURN reply; END IF;
 END IF;
 UPDATE public.system_notifications SET is_read=true WHERE sender_id=emp.id AND type='forgot_password' AND metadata->>'request_only'='true' AND NOT is_read;
 INSERT INTO public.system_notifications(recipient_id,sender_id,type,title,content,metadata)
 VALUES(dest,emp.id,'forgot_password','طلب استعادة كلمة المرور',CASE WHEN mgr IS NULL THEN 'بسبب عدم توفر مسؤول مباشر ولا بديل مسؤول للموظف '||emp.full_name||' تم توجيه الإشعار لكم. ' ELSE '' END ||
 'طلب الموظف '||array_to_string((regexp_split_to_array(trim(emp.full_name),'[[:space:]]+'))[1:3],' ')||
 ' كلمة مرور مؤقتة بسبب فقدان كلمة المرور الحالية. '||
 CASE WHEN eligible THEN 'يرجى التحقق من هويته بطريقة موثوقة ثم توليد كلمة مرور مؤقتة وإبلاغه بها مباشرة. صلاحيتها 15 دقيقة.'
 ELSE 'يتطلب هذا الحساب مراجعة إدارة النظام للتحقق الآمن من الهوية قبل الاسترداد.' END,
 jsonb_build_object('employee_id',emp.id,'employee_name',emp.full_name,'request_only',true,'flow','D209','staff_request',CASE WHEN eligible THEN rid END));
 PERFORM pg_sleep(0.04);
 RETURN reply;
END $$;

NOTIFY pgrst,'reload schema';
COMMIT;
