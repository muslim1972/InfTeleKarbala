set check_function_bodies=off; create schema if not exists attendance_private;
CREATE OR REPLACE FUNCTION public.attendance_recipients(emp uuid)
 RETURNS TABLE(primary_id uuid, backup_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
 WITH first_node AS (SELECT * FROM public.reporting_path(emp) WHERE lead_id IS NOT NULL ORDER BY depth LIMIT 1)
 SELECT CASE WHEN lvl=1 AND NOT EXISTS(SELECT FROM public.departments d JOIN public.profiles p ON p.governorate=d.governorate
   WHERE p.id=emp AND d.manager_id=emp AND trim(d.name)='معاون مدير المديرية')
   THEN public.recovery_officer(emp) ELSE lead_id END,
   CASE WHEN lvl>1 THEN alternate END FROM first_node
$function$
;
CREATE OR REPLACE FUNCTION public.cleanup_request_notifications_on_process()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    -- يُفعَّل فقط عند انتقال حالة فعلية إلى (معتمد/مرفوض/ملغى)
    -- مسارات التعديل (approved → pending) لا تنظّف شيئاً
    IF (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved','rejected','canceled'))
       OR (NEW.leave_status IS DISTINCT FROM OLD.leave_status AND NEW.leave_status IN ('approved','rejected'))
       OR (NEW.cancellation_status IS DISTINCT FROM OLD.cancellation_status AND NEW.cancellation_status IN ('approved','rejected'))
       OR (NEW.cut_status IS DISTINCT FROM OLD.cut_status AND NEW.cut_status IN ('approved','rejected'))
       OR (NEW.hr_cut_status IS DISTINCT FROM OLD.hr_cut_status AND NEW.hr_cut_status IN ('approved','rejected'))
    THEN
        UPDATE public.system_notifications
        SET is_read = true
        WHERE is_read = false
          AND metadata ->> 'request_id' = NEW.id::text;
    END IF;
    RETURN NEW;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.core_enforce_governorate_notification_isolation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_recip_gov TEXT;
  v_emp_id UUID;
  v_emp_gov TEXT;
BEGIN
  -- جلب محافظة المستلم
  SELECT governorate INTO v_recip_gov
  FROM public.profiles
  WHERE id = NEW.recipient_id;

  -- إذا لم يكن للمستلم محافظة مسجلة، يسمح به (مثل حسابات النظام المركزية)
  IF v_recip_gov IS NULL THEN
    RETURN NEW;
  END IF;

  -- استخراج معرف الموظف صاحب الإشعار إن وجد في الـ metadata
  IF NEW.metadata IS NOT NULL AND (NEW.metadata ? 'employee_id') THEN
    BEGIN
      v_emp_id := (NEW.metadata->>'employee_id')::uuid;
    EXCEPTION WHEN OTHERS THEN
      v_emp_id := NULL;
    END;

    IF v_emp_id IS NOT NULL THEN
      SELECT governorate INTO v_emp_gov
      FROM public.profiles
      WHERE id = v_emp_id;

      -- إذا عُرفت محافظة الموظف واختلفت عن محافظة المستلم، يُلغى الإدراج فوراً وبصمت
      IF v_emp_gov IS NOT NULL AND v_emp_gov <> v_recip_gov THEN
        RETURN NULL; -- Drop the row at PostgreSQL engine level
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.get_my_admin_role()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case
    when admin_role = 'it_supervisor' then 'developer'
    when admin_role = 'director' then 'general'
    else admin_role
  end
  from public.profiles where id = auth.uid();
$function$
;
CREATE OR REPLACE FUNCTION public.get_my_governorate()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT governorate FROM public.profiles WHERE id = auth.uid();
$function$
;
CREATE OR REPLACE FUNCTION public.guard_morning_departure()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
END $function$
;
CREATE OR REPLACE FUNCTION public.is_attendance_exempt(s text, detached date, day_to_check date)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN s IN ('childbirth_leave', 'maternity_leave', 'special_exemption', 'deceased') THEN
      detached IS NOT NULL AND day_to_check >= detached
    ELSE public.is_employee_detached(s, detached, day_to_check)
  END
$function$
;
CREATE OR REPLACE FUNCTION public.is_department_supervisor(check_dept_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    cur_uid uuid := auth.uid();
BEGIN
    IF cur_uid IS NULL THEN
        RETURN false;
    END IF;

    -- التحقق إن كان المستخدم مسؤولاً أو بديلاً للقسم نفسه
    IF EXISTS (
        SELECT 1 FROM departments
        WHERE id = check_dept_id
          AND (manager_id = cur_uid OR deputy_manager_id = cur_uid)
    ) THEN
        RETURN true;
    END IF;

    -- التحقق إن كان مسؤولاً أو بديلاً لقسم أعلى (أب)
    IF EXISTS (
        WITH RECURSIVE dept_tree AS (
            SELECT id, parent_id, manager_id, deputy_manager_id
            FROM departments
            WHERE id = check_dept_id
            UNION ALL
            SELECT d.id, d.parent_id, d.manager_id, d.deputy_manager_id
            FROM departments d
            INNER JOIN dept_tree dt ON d.id = dt.parent_id
        )
        SELECT 1 FROM dept_tree
        WHERE manager_id = cur_uid OR deputy_manager_id = cur_uid
    ) THEN
        RETURN true;
    END IF;

    -- التحقق من المشرفين ذوي الصلاحيات الإدارية
    RETURN is_privileged_user();
END;
$function$
;
CREATE OR REPLACE FUNCTION public.is_employee_detached(p_status text, p_detachment_date date, p_check_date date DEFAULT ((now() AT TIME ZONE 'Asia/Baghdad'::text))::date)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_status IN ('secondment', 'five_year_leave', 'caregiver_leave', 'study_leave') THEN
      p_detachment_date IS NULL OR p_check_date >= p_detachment_date
    WHEN p_status = 'deceased' THEN
      p_detachment_date IS NOT NULL AND p_check_date >= p_detachment_date
    ELSE false
  END
$function$
;
CREATE OR REPLACE FUNCTION public.is_privileged_user()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() 
    AND (role = 'admin' OR admin_role IS NOT NULL)
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.recovery_officer(emp uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT s.id FROM public.profiles p JOIN public.departments d ON d.governorate=p.governorate AND trim(d.name)='معاون مدير المديرية'
 JOIN public.profiles s ON s.id IN(d.deputy_manager_id,d.manager_id) AND s.governorate=p.governorate
 WHERE p.id=emp AND s.id<>p.id AND s.is_retired IS NOT TRUE AND coalesce(s.administrative_status,'')='' AND s.role NOT IN ('visitor','kiosk')
 ORDER BY (s.id=d.deputy_manager_id) DESC NULLS LAST LIMIT 1
$function$
;
CREATE OR REPLACE FUNCTION attendance_private.screen_employee_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  ids uuid[] := ARRAY[NEW.recipient_id,NEW.sender_id];
  key text;
  ref uuid;
  subject uuid;
  record_day date;
  uuid_pattern constant text := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
BEGIN
  FOREACH key IN ARRAY ARRAY['employee_id','requester_id','user_id','requested_by','subject_id'] LOOP
    IF (NEW.metadata->>key) ~ uuid_pattern THEN
      ids:=array_append(ids,(NEW.metadata->>key)::uuid);
    END IF;
  END LOOP;
  IF (NEW.metadata->>'request_id') ~ uuid_pattern THEN
    ref:=(NEW.metadata->>'request_id')::uuid;
    SELECT coalesce(
      (SELECT user_id FROM public.leave_requests WHERE id=ref),
      (SELECT user_id FROM public.service_continuity_requests WHERE id=ref),
      (SELECT user_id FROM public.hr_movement_requests WHERE id=ref),
      (SELECT employee_id FROM public.device_change_requests WHERE id=ref)
    ) INTO subject;
    ids:=array_append(ids,subject);
  END IF;
  IF (NEW.metadata->>'comp_id') ~ uuid_pattern THEN
    SELECT employee_id INTO subject FROM public.compensatory_days WHERE id=(NEW.metadata->>'comp_id')::uuid;
    ids:=array_append(ids,subject);
  END IF;
  IF (NEW.metadata->>'record_date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    BEGIN
      record_day := (NEW.metadata->>'record_date')::date;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      record_day := NULL;
    END;
  END IF;
  IF attendance_private.silent_employee(ids,NULL)
    OR (record_day IS NOT NULL AND attendance_private.silent_employee(
      CASE WHEN (NEW.metadata->>'employee_id') ~ uuid_pattern
           THEN ARRAY[(NEW.metadata->>'employee_id')::uuid] ELSE ARRAY[NEW.recipient_id] END,record_day))
  THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$function$
;
CREATE OR REPLACE FUNCTION attendance_private.silent_employee(ids uuid[], record_day date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT EXISTS (
   SELECT FROM public.profiles p WHERE p.id=ANY(ids) AND (
     public.is_attendance_exempt(p.administrative_status,p.admin_status_detachment_date,
                                  (now() AT TIME ZONE 'Asia/Baghdad')::date)
     OR (record_day IS NOT NULL AND (
         public.is_attendance_exempt(p.administrative_status,p.admin_status_detachment_date,record_day)
         OR public.was_administratively_detached(p.admin_status_history,record_day)))
   )
 )
$function$
;
CREATE OR REPLACE FUNCTION public.was_administratively_detached(periods jsonb, d date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT FROM jsonb_array_elements(periods) p
    WHERE (p->>'admin_status_detachment_date' IS NULL OR (p->>'admin_status_detachment_date')::date <= d)
      AND d < (p->>'return_date')::date)
$function$
;
