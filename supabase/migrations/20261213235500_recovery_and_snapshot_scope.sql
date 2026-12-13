BEGIN;
CREATE FUNCTION public.snapshot_recovery_state(p_at timestamptz) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN picked.url IS NULL THEN 'missing' ELSE 'complete' END
 FROM public.attendance_records a CROSS JOIN LATERAL
 (VALUES (a.check_in,a.check_in_snapshot_url),
 (CASE WHEN NOT coalesce(a.check_out_is_virtual,false) THEN a.check_out END,a.check_out_snapshot_url)) picked(t,url)
 WHERE a.employee_id=auth.uid() AND picked.t BETWEEN p_at-interval '3 minutes' AND p_at+interval '3 minutes'
 ORDER BY abs(extract(epoch FROM picked.t-p_at)) LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.link_recovered_snapshot(p_user_id uuid,p_snapshot_url text,p_timestamp text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t timestamptz:=p_timestamp::timestamptz; rec record; key_name text;
BEGIN
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id OR t IS NULL THEN RETURN false; END IF;
 key_name:=split_part(p_snapshot_url,'/storage/v1/object/public/attendance-snapshots/',2);
 p_snapshot_url:='https://khr-itpc.egov.iq/storage/v1/object/public/attendance-snapshots/'||key_name;
 IF key_name !~ ('^recovery_'||p_user_id::text||'_[0-9]+_[a-z0-9]+[.](jpg|png|webp)$')
 OR NOT EXISTS(SELECT FROM storage.objects WHERE bucket_id='attendance-snapshots' AND name=key_name AND owner_id=p_user_id::text)
 THEN RETURN false; END IF;
 SELECT a.id,picked.is_in INTO rec FROM public.attendance_records a CROSS JOIN LATERAL
 (VALUES (a.check_in,true),(CASE WHEN NOT coalesce(a.check_out_is_virtual,false) THEN a.check_out END,false)) picked(at_time,is_in)
 WHERE a.employee_id=p_user_id AND picked.at_time BETWEEN t-interval '3 minutes' AND t+interval '3 minutes'
 ORDER BY abs(extract(epoch FROM picked.at_time-t)) LIMIT 1 FOR UPDATE OF a;
 IF NOT FOUND THEN RETURN false; END IF;
 IF rec.is_in THEN UPDATE public.attendance_records SET check_in_snapshot_url=p_snapshot_url WHERE id=rec.id AND check_in_snapshot_url IS NULL;
 ELSE UPDATE public.attendance_records SET check_out_snapshot_url=p_snapshot_url WHERE id=rec.id AND check_out_snapshot_url IS NULL; END IF;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.snapshot_recovery_state(timestamptz),public.link_recovered_snapshot(uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.snapshot_recovery_state(timestamptz),public.link_recovered_snapshot(uuid,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.recovery_manager(emp uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE scope AS (
 SELECT d.id,d.parent_id,d.governorate,d.manager_id,d.deputy_manager_id,ARRAY[d.id] path
 FROM public.profiles p JOIN public.departments d ON d.id=p.department_id AND d.governorate=p.governorate WHERE p.id=emp
 UNION ALL
 SELECT d.id,d.parent_id,d.governorate,d.manager_id,d.deputy_manager_id,t.path||d.id
 FROM scope t JOIN public.departments d ON d.id=t.parent_id AND d.governorate=t.governorate
 WHERE t.manager_id=emp AND NOT d.id=ANY(t.path)
 )
 SELECT s.id FROM scope d JOIN public.profiles s ON s.id IN(d.manager_id,d.deputy_manager_id) AND s.governorate=d.governorate
 WHERE d.manager_id IS DISTINCT FROM emp AND s.id<>emp AND s.is_retired IS NOT TRUE AND coalesce(s.administrative_status,'')='' AND s.role NOT IN ('visitor','kiosk')
 ORDER BY cardinality(d.path),(s.id=d.manager_id) DESC NULLS LAST LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.recovery_officer(emp uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT s.id FROM public.profiles p JOIN public.departments d ON d.governorate=p.governorate AND trim(d.name)='معاون مدير المديرية'
 JOIN public.profiles s ON s.id IN(d.deputy_manager_id,d.manager_id) AND s.governorate=p.governorate
 WHERE p.id=emp AND s.id<>p.id AND s.is_retired IS NOT TRUE AND coalesce(s.administrative_status,'')='' AND s.role NOT IN ('visitor','kiosk')
 ORDER BY (s.id=d.deputy_manager_id) DESC NULLS LAST LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.request_local_recovery(p_username text,p_confirm boolean,p_governorate text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE emp public.profiles; mgr uuid; dest uuid;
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
 INSERT INTO public.system_notifications(recipient_id,sender_id,type,title,content,metadata)
 VALUES(dest,emp.id,'forgot_password','طلب استعادة كلمة المرور',CASE WHEN mgr IS NULL THEN 'بسبب عدم توفر مسؤول مباشر ولا بديل مسؤول للموظف '||emp.full_name||' تم توجيه الإشعار لكم. ' ELSE '' END ||
 'أرسل إليك الموظف '||emp.full_name||' طلباً لتغيير كلمة المرور بسبب فقدان الحالية. يرجى التحقق من هويته حضورياً ثم '||
 CASE WHEN mgr IS NULL THEN 'متابعة الاسترداد مع المخوّل في المحافظة.' ELSE 'إحالة الطلب إلى المخوّل من هنا أو من إدارة دوام الكادر عبر خيار كلمة المرور.' END,
 jsonb_build_object('employee_id',emp.id,'employee_name',emp.full_name,'request_only',true,'review_manager',mgr IS NOT NULL));
 PERFORM pg_sleep(0.04);
 RETURN reply;
END $$;

CREATE OR REPLACE FUNCTION public.rpc_handle_forgot_password(p_username text,p_confirm boolean DEFAULT true)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT public.request_local_recovery(p_username,p_confirm,NULL)
$$;
CREATE FUNCTION public.pending_staff_referral(p_employee uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM public.core_require_aal2_if_enrolled();
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM public.recovery_manager(p_employee) THEN RETURN NULL; END IF;
 RETURN (SELECT n.id FROM public.system_notifications n WHERE n.recipient_id=auth.uid() AND n.sender_id=p_employee AND n.type='forgot_password'
 AND n.metadata->>'review_manager'='true' AND NOT(n.metadata ? 'forwarded') AND n.created_at>now()-interval '24 hours'
 ORDER BY n.created_at DESC LIMIT 1);
END $$;
REVOKE ALL ON FUNCTION public.pending_staff_referral(uuid),public.request_local_recovery(text,boolean,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pending_staff_referral(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_local_recovery(text,boolean,text) TO anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
