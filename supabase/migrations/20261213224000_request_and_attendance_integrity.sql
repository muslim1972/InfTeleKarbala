BEGIN;
ALTER TABLE public.service_continuity_requests ADD COLUMN IF NOT EXISTS approved_at timestamptz;
DO $patch$
DECLARE body text:=pg_get_functiondef('public.lev_validate_time_off_policy(uuid,date,text,time,time,uuid)'::regprocedure);
BEGIN
 body:=replace(replace(body,'v_d_today record;', 'v_d_today public.work_schedule_days%ROWTYPE;'),'v_d_prev record;', 'v_d_prev public.work_schedule_days%ROWTYPE;');
 IF position('v_d_today public.work_schedule_days%ROWTYPE' in body)=0 THEN RAISE EXCEPTION 'Unexpected leave validator'; END IF;
 EXECUTE body;
END $patch$;

CREATE FUNCTION public.device_reviewers() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT string_agg(s.full_name,'، ' ORDER BY s.full_name)
 FROM public.profiles p JOIN public.profiles s ON s.governorate=p.governorate AND s.id<>p.id
 WHERE p.id=auth.uid() AND s.admin_role='biometric' AND s.is_retired IS NOT TRUE
 AND EXISTS(SELECT FROM public.device_change_requests r WHERE r.employee_id=p.id AND r.status='pending')
$$;

-- Traverse active managers only, never the biometric fallback of the attendance resolver.
CREATE FUNCTION public.recovery_manager(emp uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE chain AS (
 SELECT d.id,d.parent_id,d.manager_id,p.governorate,ARRAY[d.id] AS path FROM public.profiles p
 JOIN public.departments d ON d.id=p.department_id WHERE p.id=emp
 UNION ALL
 SELECT d.id,d.parent_id,d.manager_id,c.governorate,c.path||d.id FROM chain c
 JOIN public.departments d ON d.id=c.parent_id WHERE NOT d.id=ANY(c.path)
 )
 SELECT p.id FROM chain c JOIN public.profiles p ON p.id=c.manager_id
 WHERE p.id<>emp AND p.governorate=c.governorate AND p.is_retired IS NOT TRUE AND p.role NOT IN ('visitor','kiosk')
 ORDER BY cardinality(c.path) LIMIT 1
$$;
CREATE FUNCTION public.recovery_officer(emp uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT s.id FROM public.profiles p JOIN public.profiles s ON s.governorate=p.governorate
 WHERE p.id=emp AND s.id<>emp AND s.is_retired IS NOT TRUE AND
 (s.admin_role IN ('general','developer') OR (s.position_title LIKE '%معاون مدير المديرية%' AND (s.role='admin' OR s.admin_role='hr')))
 ORDER BY (s.position_title LIKE '%معاون مدير المديرية%') DESC NULLS LAST,(s.admin_role='general') DESC NULLS LAST,s.id LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.rpc_handle_forgot_password(p_username text,p_confirm boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE emp public.profiles; mgr uuid; dest uuid;
 reply jsonb:=jsonb_build_object('success',true,'message','إذا كانت البيانات مطابقة فسيحال طلبك للتحقق من الهوية. لا ترسل كلمة المرور أو رمز المصادقة لأي شخص.');
BEGIN
 IF p_confirm IS NOT TRUE OR length(trim(p_username))<2 THEN RETURN reply; END IF;
 SELECT * INTO emp FROM public.profiles WHERE lower(trim(username))=lower(trim(p_username)) AND is_retired IS NOT TRUE AND role NOT IN ('visitor','kiosk') LIMIT 1;
 IF NOT FOUND THEN PERFORM pg_sleep(0.04); RETURN reply; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('recovery:'||emp.id));
 IF EXISTS(SELECT FROM public.system_notifications WHERE sender_id=emp.id AND type='forgot_password' AND created_at>now()-interval '5 minutes') THEN PERFORM pg_sleep(0.04); RETURN reply; END IF;
 mgr:=public.recovery_manager(emp.id);
 dest:=coalesce(mgr,public.recovery_officer(emp.id));
 IF dest IS NULL THEN RAISE WARNING 'No recovery recipient configured'; RETURN reply; END IF;
 INSERT INTO public.system_notifications(recipient_id,sender_id,type,title,content,metadata)
 VALUES(dest,emp.id,'forgot_password','طلب استعادة كلمة المرور','ورد طلب باسم '||emp.full_name||'، تحقّق من الهوية عبر وسيلة موثوقة قبل أي إجراء.',
 jsonb_build_object('employee_id',emp.id,'employee_name',emp.full_name,'request_only',true,'review_manager',mgr IS NOT NULL));
 PERFORM pg_sleep(0.04);
 RETURN reply;
END $$;
ALTER FUNCTION public.rpc_handle_forgot_password(text,boolean) OWNER TO supabase_admin;
CREATE FUNCTION public.forward_recovery(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n public.system_notifications; dest uuid;
BEGIN
 PERFORM public.core_require_aal2_if_enrolled();
 SELECT * INTO n FROM public.system_notifications WHERE id=p_id AND recipient_id=auth.uid() AND type='forgot_password'
 AND metadata->>'review_manager'='true' AND NOT(metadata ? 'forwarded') AND created_at>now()-interval '24 hours' FOR UPDATE;
 IF NOT FOUND OR public.recovery_manager(n.sender_id) IS DISTINCT FROM auth.uid() THEN RAISE insufficient_privilege; END IF;
 dest:=public.recovery_officer(n.sender_id);
 IF dest IS NULL THEN RAISE EXCEPTION 'تعذر العثور على مخوّل للاسترداد في المحافظة. راجع الإدارة.'; END IF;
 INSERT INTO public.system_notifications(recipient_id,sender_id,type,title,content,metadata)
 SELECT dest,auth.uid(),'forgot_password','إحالة بعد التحقق من الهوية','أحال المسؤول المباشر طلب استعادة حساب '||p.full_name||' بعد التحقق من الهوية. راجع الطلب في إدارة الموظفين.',
 jsonb_build_object('employee_id',p.id,'employee_name',p.full_name,'request_only',true,'verified_by',auth.uid())
 FROM public.profiles p WHERE p.id=n.sender_id AND p.is_retired IS NOT TRUE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 INSERT INTO public.account_events(employee,actor,kind) VALUES(n.sender_id,auth.uid(),'request');
 UPDATE public.system_notifications SET is_read=true,metadata=metadata||jsonb_build_object('forwarded',true) WHERE id=n.id;
END $$;
REVOKE ALL ON FUNCTION public.forward_recovery(uuid),public.recovery_manager(uuid),public.recovery_officer(uuid),public.device_reviewers() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.device_reviewers(),public.forward_recovery(uuid) TO authenticated;

CREATE FUNCTION public.guard_morning_departure() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE emp uuid; day date; punch time; boundary time; start_at time; actual time; leave_at time; is_rest boolean;
BEGIN
 IF NEW.metadata->>'employee_id' IS NULL OR NEW.metadata->>'record_date' IS NULL THEN RETURN NEW; END IF;
 emp:=(NEW.metadata->>'employee_id')::uuid; day:=(NEW.metadata->>'record_date')::date;
 SELECT d.start_time,d.end_time,d.is_rest_day,(a.check_out AT TIME ZONE 'Asia/Baghdad')::time
 INTO start_at,boundary,is_rest,actual FROM public.attendance_records a
 JOIN public.profiles p ON p.id=a.employee_id JOIN public.work_schedules w ON w.id=coalesce(a.work_schedule_id,p.work_schedule_id)
 JOIN public.work_schedule_days d ON d.schedule_id=w.id AND d.day_of_week=extract(dow from day)
 WHERE p.id=emp AND (w.type='special' OR w.name LIKE '%دوام خاص%') AND (a.check_out AT TIME ZONE 'Asia/Baghdad')::date=day
 ORDER BY a.check_out DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF is_rest OR actual>=boundary THEN RETURN NULL; END IF;
 IF EXISTS(SELECT FROM public.leave_requests WHERE user_id=emp AND status IN ('approved','pending') AND leave_type='dispatch' AND day BETWEEN start_date AND coalesce(end_date,start_date)) THEN RETURN NULL; END IF;
 SELECT min(coalesce(leave_start_time,boundary-make_interval(mins=>time_duration_minutes::int))) INTO leave_at FROM public.leave_requests
 WHERE user_id=emp AND status IN ('approved','pending') AND leave_type IN ('time_off','time_leave') AND time_off_subtype='shift_end' AND start_date=day;
 IF leave_at>=start_at AND actual>=leave_at THEN RETURN NULL; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_morning_departure() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER check_special_departure BEFORE INSERT ON public.system_notifications FOR EACH ROW
WHEN (NEW.type IN ('attendance_morning_early_leave','attendance_time_off_early')) EXECUTE FUNCTION public.guard_morning_departure();
COMMIT;
