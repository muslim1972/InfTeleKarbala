BEGIN;
SET LOCAL lock_timeout = '4s';
CREATE OR REPLACE FUNCTION public.is_attendance_exempt(s text, detached date, day_to_check date)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
 SELECT CASE WHEN s IN ('childbirth_leave','maternity_leave')
   THEN detached IS NOT NULL AND day_to_check >= detached
   ELSE public.is_employee_detached(s, detached, day_to_check) END
$$;
REVOKE ALL ON FUNCTION public.is_attendance_exempt(text,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_attendance_exempt(text,date,date) TO authenticated, service_role;

-- Keep the deployed approvals, payroll, kiosk and shift rules intact.
DO $migration$
DECLARE r record; body text; seen int := 0;
BEGIN
 FOR r IN SELECT proname,pg_get_functiondef(oid) AS def FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname IN
 ('roster_evaluate_all','evaluate_morning_shift_daily_attendance','submit_attendance_record_secure',
  'get_supervised_employee_monthly_report','submit_service_continuity_request',
  'approve_continuity_by_finance','update_and_approve_continuity_by_finance','protect_profile_privileged_columns')
 LOOP
   body := r.def;
   CASE r.proname
   WHEN 'protect_profile_privileged_columns' THEN
     body := replace(body,'IF v_actor_id IS NULL OR v_jwt_role', $guard$
     IF v_actor_id IS NOT NULL AND v_jwt_role <> 'service_role' AND
       ((TG_OP='INSERT' AND NEW.administrative_status IS NOT NULL) OR
        (TG_OP='UPDATE' AND ROW(NEW.administrative_status,NEW.admin_status_detachment_date,NEW.admin_status_entity,NEW.admin_status_order_number,NEW.admin_status_order_date)
        IS DISTINCT FROM ROW(OLD.administrative_status,OLD.admin_status_detachment_date,OLD.admin_status_entity,OLD.admin_status_order_number,OLD.admin_status_order_date)))
       AND NOT EXISTS (SELECT FROM public.profiles a WHERE a.id=v_actor_id AND a.role='admin'
         AND (a.admin_role IN ('developer','general','it_supervisor') OR (a.admin_role='hr' AND a.governorate=NEW.governorate)))
     THEN RAISE EXCEPTION 'غير مصرح بتعديل الحالة الإدارية' USING ERRCODE='42501'; END IF;
     IF v_actor_id IS NULL OR v_jwt_role$guard$);
   WHEN 'get_supervised_employee_monthly_report' THEN
     body := replace(body,'SELECT id, full_name, job_number, department_id, work_schedule_id, governorate',
       'SELECT id, full_name, job_number, department_id, work_schedule_id, governorate, administrative_status, admin_status_detachment_date');
     body := replace(body,'''full_name'', v_emp.full_name,',
       '''full_name'', v_emp.full_name, ''administrative_status'', v_emp.administrative_status, ''admin_status_detachment_date'', v_emp.admin_status_detachment_date,');
   WHEN 'submit_service_continuity_request' THEN
     body := replace(body,'''notes'', v_clean_notes,','''notes'', v_clean_notes, ''employee_gender'', (SELECT gender FROM public.profiles WHERE id=v_user_id),');
     body := replace(body,'IF v_finance_manager_id IS NOT NULL THEN',$msg$
     IF starts_with(v_clean_notes,'[marriage]') THEN
       v_notif_body := format('طلب تأييد مخصصات الزوجية للموظف (%s) معنون إلى (%s)', v_user_name, TRIM(p_destination_entity));
     END IF;
     IF v_finance_manager_id IS NOT NULL THEN$msg$);
     IF position('employee_gender' in body)=0 OR position('مخصصات الزوجية' in body)=0 THEN RAISE EXCEPTION 'Unexpected submit definition'; END IF;
   WHEN 'approve_continuity_by_finance' THEN
     body := replace(body,'IF v_req.notes IS NOT NULL AND TRIM(v_req.notes)', $msg$
     IF starts_with(v_req.notes,'[marriage]') THEN
       v_print_content := format('يرجى طباعة تأييد مخصصات الزوجية للموظف (%s) المعنون إلى (%s)', v_requester_name, v_req.destination_entity);
     ELSIF v_req.notes IS NOT NULL AND TRIM(v_req.notes)$msg$);
   WHEN 'update_and_approve_continuity_by_finance' THEN
     body := replace(body,'SELECT user_id, governorate INTO v_user_id, v_req_gov', $check$
     IF EXISTS(SELECT FROM public.service_continuity_requests WHERE id=p_request_id
       AND status='pending_finance' AND starts_with(coalesce(notes,''),'[marriage]') <>
         starts_with(trim(coalesce(p_notes,'')),'[marriage]')) THEN
       RAISE EXCEPTION 'لا يمكن تغيير نوع التأييد عند التصحيح';
     END IF;
     SELECT user_id, governorate INTO v_user_id, v_req_gov$check$);
   ELSE
     body := replace(body,'public.is_employee_detached(','public.is_attendance_exempt(');
     body := replace(body,'(منسب / مجاز 5 سنوات / إجازة معيل)','إعفاء إداري من البصمة');
   END CASE;
   IF body=r.def THEN RAISE EXCEPTION 'Unexpected definition %', r.proname; END IF;
   EXECUTE body;
   seen := seen+1;
 END LOOP;
 IF seen<>8 THEN RAISE EXCEPTION 'Unexpected function count %',seen; END IF;
END $migration$;
ALTER TABLE public.service_continuity_requests ADD CONSTRAINT continuity_spouse_required
 CHECK (NOT starts_with(trim(notes),'[marriage]') OR substring(trim(notes) from 11) ~ '[^[:space:]]');
ALTER TABLE public.profiles DROP CONSTRAINT profiles_administrative_status_check,
 ADD CONSTRAINT profiles_administrative_status_check CHECK (
   administrative_status IS NULL OR administrative_status IN ('secondment','five_year_leave','caregiver_leave')
   OR (administrative_status IN ('childbirth_leave','maternity_leave') AND admin_status_detachment_date IS NOT NULL));
NOTIFY pgrst, 'reload schema';
COMMIT;
