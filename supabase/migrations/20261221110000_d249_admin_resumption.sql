-- D249 • BE-HR-01. Run as supabase_admin (mixed existing function owners).
-- No historical row rewrites. Legacy undated secondments and leaves remain active.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';

ALTER TABLE public.profiles DROP CONSTRAINT profiles_administrative_status_check,
  ADD CONSTRAINT profiles_administrative_status_check CHECK (
    administrative_status IS NULL
    OR administrative_status IN ('secondment','five_year_leave','caregiver_leave')
    OR (administrative_status IN ('childbirth_leave','maternity_leave')
        AND admin_status_detachment_date IS NOT NULL AND gender='female')
    OR (administrative_status='deceased' AND admin_status_detachment_date IS NOT NULL)
    OR (administrative_status IN ('study_leave','special_exemption')
        AND admin_status_detachment_date IS NOT NULL AND admin_status_order_date IS NOT NULL
        AND nullif(btrim(admin_status_order_number),'') IS NOT NULL
        AND (administrative_status='study_leave' OR nullif(btrim(admin_status_entity),'') IS NOT NULL))
  );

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

-- Bind each new request to one administrative period. The reason text stays in profiles.
ALTER TABLE public.hr_movement_requests ADD COLUMN IF NOT EXISTS administrative_period jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS hr_one_pending_admin_resumption
  ON public.hr_movement_requests(user_id)
  WHERE reason_type='admin_resumption' AND status='pending_finance';
DROP POLICY IF EXISTS hr_resumption_read ON public.hr_movement_requests;
CREATE POLICY hr_resumption_read ON public.hr_movement_requests AS RESTRICTIVE FOR SELECT
  TO authenticated USING (reason_type <> 'admin_resumption' OR user_id=auth.uid());

CREATE OR REPLACE FUNCTION attendance_private.period_key(p public.profiles)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object(
    'status', p.administrative_status, 'start', p.admin_status_detachment_date,
    'order', p.admin_status_order_number, 'issued', p.admin_status_order_date,
    'ordinal', jsonb_array_length(p.admin_status_history))
$$;

-- Existing finance approval roles, restricted to this governorate and never oneself.
CREATE OR REPLACE FUNCTION attendance_private.can_review_return(employee uuid, gov text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS (
    SELECT FROM public.profiles a
    WHERE a.id=auth.uid() AND a.id<>employee AND a.role NOT IN ('kiosk','visitor')
      AND NOT public.is_attendance_exempt(a.administrative_status,a.admin_status_detachment_date,
                                          (now() AT TIME ZONE 'Asia/Baghdad')::date)
      AND ((a.role='admin' AND a.admin_role IN ('developer','general'))
       OR (a.governorate=gov AND (
          (a.role='admin' AND a.admin_role IN ('finance','hr','hr_supervisor'))
          OR EXISTS (SELECT FROM public.departments d
             WHERE d.governorate=gov AND a.id IN (d.manager_id,d.deputy_manager_id)
               AND (d.name LIKE '%المالي والاداري%' OR d.name LIKE '%المالية والادارية%' OR d.name LIKE '%المالي والإداري%'))
       )))
 )
$$;

-- Work queue survives suppression of individual employee and supervisor alerts.
CREATE OR REPLACE FUNCTION public.list_pending_admin_resumptions()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'id',r.id,'full_name',p.full_name,'job_number',p.job_number,
   'administrative_status',r.administrative_period->>'status',
   'admin_status_detachment_date',r.administrative_period->>'start',
   'effective_date',r.effective_date,'leave_order_number',r.leave_order_number,
   'leave_order_date',r.leave_order_date,'attachment_url',r.attachment_url
 ) ORDER BY r.created_at,r.id),'[]'::jsonb)
 FROM public.hr_movement_requests r JOIN public.profiles p ON p.id=r.user_id
 WHERE r.reason_type='admin_resumption' AND r.status='pending_finance'
   AND attendance_private.can_review_return(r.user_id,r.governorate)
$$;
REVOKE ALL ON FUNCTION public.list_pending_admin_resumptions() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_pending_admin_resumptions() TO authenticated,service_role;

CREATE OR REPLACE FUNCTION attendance_private.submit_return(
  effective date, order_no text, issued date, attachment text, linked uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  emp public.profiles%ROWTYPE;
  req uuid;
  today date := (now() AT TIME ZONE 'Asia/Baghdad')::date;
BEGIN
  SELECT * INTO STRICT emp FROM public.profiles WHERE id=auth.uid() FOR UPDATE;
  IF linked IS NOT NULL OR emp.role IN ('kiosk','visitor') OR emp.administrative_status='deceased'
      OR NOT public.is_attendance_exempt(emp.administrative_status,emp.admin_status_detachment_date,today)
  THEN RAISE EXCEPTION 'لا توجد حالة إدارية سارية تقبل المباشرة'; END IF;
  IF effective IS NULL OR effective>today OR effective<=emp.admin_status_detachment_date
  THEN RAISE EXCEPTION 'تاريخ المباشرة مطلوب بعد الانفكاك وبما لا يتجاوز اليوم'; END IF;
  INSERT INTO public.hr_movement_requests(
    user_id,movement_type,reason_type,effective_date,leave_order_number,leave_order_date,
    attachment_url,with_pay,status,governorate,administrative_period)
  VALUES(emp.id,'resumption','admin_resumption',effective,nullif(btrim(order_no),''),issued,
         nullif(btrim(attachment),''),true,'pending_finance',emp.governorate,attendance_private.period_key(emp))
  ON CONFLICT(user_id) WHERE reason_type='admin_resumption' AND status='pending_finance' DO NOTHING
  RETURNING id INTO req;
  IF req IS NULL THEN RAISE EXCEPTION 'لديك طلب مباشرة قيد المراجعة'; END IF;
  RETURN jsonb_build_object('success',true,'request_id',req,'message','تم إدراج طلب المباشرة في معاملات القسم المالي والإداري.');
END;
$$;

-- The existing RPC holds a row lock. Skip the long-leave cut/refund code entirely.
CREATE OR REPLACE FUNCTION attendance_private.review_return(
  req public.hr_movement_requests, decision text, notes text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  emp public.profiles%ROWTYPE;
  today date := (now() AT TIME ZONE 'Asia/Baghdad')::date;
BEGIN
  IF NOT attendance_private.can_review_return(req.user_id,req.governorate)
  THEN RAISE EXCEPTION 'غير مصرح بمعالجة هذه المباشرة'; END IF;
  IF decision='rejected' THEN
    UPDATE public.hr_movement_requests SET status='rejected',finance_reviewer_id=auth.uid(),
      finance_reviewed_at=now(),rejection_reason=nullif(btrim(notes),''),updated_at=now()
      WHERE id=req.id;
    RETURN jsonb_build_object('success',true,'status','rejected');
  END IF;
  IF decision IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'إجراء غير معروف'; END IF;
  SELECT * INTO STRICT emp FROM public.profiles WHERE id=req.user_id FOR UPDATE;
  IF req.movement_type<>'resumption' OR req.linked_leave_id IS NOT NULL
     OR emp.governorate IS DISTINCT FROM req.governorate
     OR attendance_private.period_key(emp) IS DISTINCT FROM req.administrative_period
     OR emp.administrative_status='deceased'
     OR NOT public.is_attendance_exempt(emp.administrative_status,emp.admin_status_detachment_date,today)
     OR req.effective_date>today OR req.effective_date<=emp.admin_status_detachment_date
  THEN RAISE EXCEPTION 'تغيّرت الحالة الإدارية أو تاريخها. ارفض الطلب واطلب تقديمه مجدداً.'; END IF;

  UPDATE public.hr_movement_requests SET status='approved_for_print',finance_reviewer_id=auth.uid(),
    finance_reviewed_at=statement_timestamp(),updated_at=now() WHERE id=req.id;
  UPDATE public.profiles SET administrative_status=NULL,admin_status_detachment_date=NULL,
    admin_status_entity=NULL,admin_status_order_number=NULL,admin_status_order_date=NULL,
    admin_status_return_date=req.effective_date WHERE id=emp.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'لم يتم اعتماد المباشرة'; END IF;

  INSERT INTO public.system_notifications(recipient_id,sender_id,title,content,type,metadata,created_at)
  SELECT p.id,auth.uid(),'أمر مباشرة جاهز للطباعة',
    format('مباشرة الموظف (%s) بتاريخ %s بعد انتهاء الإعفاء.',emp.full_name,to_char(req.effective_date,'DD/MM/YYYY')),
    'hr_movement_print',jsonb_build_object('request_id',req.id,'movement_type','resumption',
      'reason_type',req.reason_type,'movement_label','مباشرة','employee_name',emp.full_name,
      'employee_id',emp.id,'effective_date',req.effective_date,'leave_order_number',req.leave_order_number,
      'leave_order_date',req.leave_order_date),now()
  FROM public.profiles p WHERE p.governorate=req.governorate AND (p.is_printer_operator OR p.has_printer_access);
  RETURN jsonb_build_object('success',true,'status','approved_for_print');
END;
$$;
REVOKE ALL ON FUNCTION attendance_private.period_key(public.profiles),
  attendance_private.can_review_return(uuid,text),attendance_private.submit_return(date,text,date,text,uuid),
  attendance_private.review_return(public.hr_movement_requests,text,text)
FROM PUBLIC,anon,authenticated,service_role;

-- Resolve by identifiers only. Never match full names or search Arabic message text.
CREATE OR REPLACE FUNCTION attendance_private.silent_employee(ids uuid[], record_day date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS (
   SELECT FROM public.profiles p WHERE p.id=ANY(ids) AND (
     public.is_attendance_exempt(p.administrative_status,p.admin_status_detachment_date,
                                  (now() AT TIME ZONE 'Asia/Baghdad')::date)
     OR (record_day IS NOT NULL AND (
         public.is_attendance_exempt(p.administrative_status,p.admin_status_detachment_date,record_day)
         OR public.was_administratively_detached(p.admin_status_history,record_day)))
   )
 )
$$;

CREATE OR REPLACE FUNCTION public.can_deliver_employee_notice(p_recipient uuid,p_subject uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM public.profiles p WHERE p.id=p_recipient)
    AND NOT attendance_private.silent_employee(ARRAY[p_recipient,p_subject],NULL)
$$;
REVOKE ALL ON FUNCTION public.can_deliver_employee_notice(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.can_deliver_employee_notice(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION attendance_private.screen_employee_notice()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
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
$$;
REVOKE ALL ON FUNCTION attendance_private.silent_employee(uuid[],date),
  attendance_private.screen_employee_notice() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS d249_employee_notice ON public.system_notifications;
CREATE TRIGGER d249_employee_notice BEFORE INSERT ON public.system_notifications
FOR EACH ROW EXECUTE FUNCTION attendance_private.screen_employee_notice();

-- Keep existing overloads, ACLs, long-leave operations and triggers intact.
-- Abort the transaction on any unknown definition rather than patching the wrong branch.
CREATE OR REPLACE FUNCTION pg_temp.d249_patch(fn regprocedure,anchor text,replacement text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  ddl text:=pg_get_functiondef(fn);
BEGIN
  IF strpos(ddl,replacement)>0 THEN RETURN; END IF;
  IF ddl IS NULL OR array_length(string_to_array(ddl,anchor),1) IS DISTINCT FROM 2
    THEN RAISE EXCEPTION 'D249: unexpected function definition %',fn; END IF;
  EXECUTE replace(ddl,anchor,replacement);
END;
$$;

SELECT pg_temp.d249_patch('public.submit_hr_movement_request(text,date,text,date,text,boolean,uuid)',
$old$IF p_movement_type NOT IN ('disengagement', 'resumption') THEN$old$,
$new$IF p_movement_type='admin_resumption' THEN
        RETURN attendance_private.submit_return(p_effective_date,p_leave_order_number,
          p_leave_order_date,p_attachment_url,p_linked_leave_id);
    END IF;
    IF EXISTS (SELECT FROM public.profiles p WHERE p.id=v_user_id AND
        public.is_employee_detached(p.administrative_status,p.admin_status_detachment_date))
    THEN RAISE EXCEPTION 'الحالة الإدارية تسمح بتقديم طلب مباشرة إدارية فقط'; END IF;
    IF p_movement_type NOT IN ('disengagement', 'resumption') THEN$new$);

SELECT pg_temp.d249_patch('public.process_hr_movement_finance(uuid,text,text)',
$old$SELECT full_name INTO v_emp_name FROM public.profiles WHERE id = v_req.user_id;$old$,
$new$IF v_req.reason_type='admin_resumption' THEN
        RETURN attendance_private.review_return(
          (SELECT r FROM public.hr_movement_requests r WHERE r.id=p_request_id),p_action,p_notes);
    END IF;
    SELECT full_name INTO v_emp_name FROM public.profiles WHERE id = v_req.user_id;$new$);

-- Only a matching finance approval in this same statement can clear a live period.
-- This narrow exception does not skip any of the other profile-column checks.
SELECT pg_temp.d249_patch('public.protect_profile_privileged_columns()',
$old$IF v_actor_id IS NOT NULL AND v_jwt_role <> 'service_role' AND$old$,
$new$IF TG_OP='UPDATE' AND public.is_attendance_exempt(OLD.administrative_status,
         OLD.admin_status_detachment_date,(now() AT TIME ZONE 'Asia/Baghdad')::date)
     AND (NEW.administrative_status IS DISTINCT FROM OLD.administrative_status OR
          NEW.admin_status_detachment_date IS DISTINCT FROM OLD.admin_status_detachment_date)
     AND NOT (NEW.administrative_status IS NOT DISTINCT FROM 'deceased'
       AND OLD.administrative_status<>'deceased' AND NEW.admin_status_detachment_date IS NOT NULL
       AND NEW.admin_status_detachment_date<=(now() AT TIME ZONE 'Asia/Baghdad')::date)
     AND NOT (NEW.administrative_status=OLD.administrative_status IS TRUE
       AND OLD.admin_status_detachment_date IS NULL AND NEW.admin_status_detachment_date IS NOT NULL
       AND NEW.admin_status_detachment_date<=(now() AT TIME ZONE 'Asia/Baghdad')::date)
   THEN
     IF OLD.administrative_status='deceased' OR NEW.administrative_status IS NOT NULL
        OR NEW.admin_status_detachment_date IS NOT NULL OR NEW.admin_status_entity IS NOT NULL
        OR NEW.admin_status_order_number IS NOT NULL OR NEW.admin_status_order_date IS NOT NULL
        OR NOT EXISTS (
           SELECT FROM public.hr_movement_requests r WHERE r.user_id=OLD.id
             AND r.reason_type='admin_resumption' AND r.status='approved_for_print'
             AND r.finance_reviewer_id=v_actor_id AND r.finance_reviewed_at=statement_timestamp()
             AND r.effective_date=NEW.admin_status_return_date AND r.governorate=OLD.governorate
        )
     THEN RAISE EXCEPTION 'لا يمكن إنهاء الإعفاء أو تعديل بدايته إلا بمباشرة معتمدة' USING ERRCODE='42501'; END IF;
   ELSIF v_actor_id IS NOT NULL AND v_jwt_role <> 'service_role' AND$new$);

SELECT pg_temp.d249_patch('public.notify_admins_new_device(text)',
$old$INSERT INTO public.system_notifications (recipient_id, title, content)
        VALUES (
            v_admin_id,$old$,
$new$INSERT INTO public.system_notifications (recipient_id, metadata, title, content)
        VALUES (
            v_admin_id, jsonb_build_object('employee_id',v_caller_id),$new$);

SELECT pg_temp.d249_patch('public.get_hr_movement_request_for_print(uuid)',
$old$SELECT full_name, gender, dept_text, section_text, unit_text, job_number$old$,
$new$IF v_req.reason_type='admin_resumption' AND (v_req.status NOT IN ('approved_for_print','completed')
       OR NOT EXISTS (SELECT FROM public.profiles WHERE id=v_actor_id AND governorate=v_req.governorate
                      AND (is_printer_operator OR has_printer_access)))
    THEN RAISE EXCEPTION 'لم تعتمد المباشرة أو لا تملك صلاحية الطباعة'; END IF;
    SELECT full_name, gender, dept_text, section_text, unit_text, job_number$new$);

SELECT pg_temp.d249_patch('public.get_hr_movement_request_for_print(uuid)',
$old$'movement_type', v_req.movement_type,$old$,
$new$'reason_type', v_req.reason_type,
            'movement_type', v_req.movement_type,$new$);

SELECT pg_temp.d249_patch('public.mark_hr_movement_printed(uuid)',
$old$IF COALESCE(v_req.is_printed, FALSE) THEN$old$,
$new$IF v_req.reason_type='admin_resumption' AND (v_req.status NOT IN ('approved_for_print','completed')
       OR NOT EXISTS (SELECT FROM public.profiles WHERE id=v_actor_id AND governorate=v_req.governorate
                      AND (is_printer_operator OR has_printer_access)))
    THEN RAISE EXCEPTION 'لم تعتمد المباشرة أو لا تملك صلاحية الطباعة'; END IF;
    IF COALESCE(v_req.is_printed, FALSE) THEN$new$);

DROP FUNCTION pg_temp.d249_patch(regprocedure,text,text);
NOTIFY pgrst,'reload schema';
COMMIT;
