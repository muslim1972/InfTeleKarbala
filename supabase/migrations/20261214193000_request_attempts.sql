-- D212. A device report is never proof that the business transaction committed.
BEGIN;
SET LOCAL lock_timeout='4s';
CREATE TABLE public.request_attempts (
 employee uuid NOT NULL, governorate text NOT NULL, attempt uuid NOT NULL,
 kind text NOT NULL, target_day date, happened_at timestamptz NOT NULL,
 received_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 outcome text NOT NULL, problem text, request_id uuid,
 PRIMARY KEY(employee,governorate,attempt),
 CHECK ((outcome='recorded')=(request_id IS NOT NULL))
);
CREATE INDEX request_attempts_period ON public.request_attempts(employee,governorate,happened_at DESC);
CREATE INDEX request_attempts_rate ON public.request_attempts(employee,governorate,received_at) WHERE request_id IS NULL;
CREATE INDEX request_attempts_retention ON public.request_attempts(received_at);
ALTER TABLE public.request_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.request_attempts FROM PUBLIC,anon,authenticated,service_role;

-- The after-insert receipt follows commit/rollback of the actual request.
CREATE FUNCTION public.capture_request_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 actor uuid:=auth.uid(); gov text; ref uuid; category text; target date;
 header text:=current_setting('request.headers',true);
BEGIN
 IF actor IS NULL OR nullif(header,'') IS NULL THEN RETURN NEW; END IF;
 ref:=substring(header::jsonb->>'x-client-info' FROM '^itpc-attempt/([0-9a-f-]{36})$')::uuid;
 IF ref IS NULL THEN RETURN NEW; END IF;
 SELECT governorate INTO STRICT gov FROM public.profiles WHERE id=actor;
 IF TG_TABLE_NAME='compensatory_days' THEN
   IF NEW.employee_id IS DISTINCT FROM actor OR NEW.governorate IS DISTINCT FROM gov THEN RETURN NEW; END IF;
   category:='compensation'; target:=NEW.compensatory_date;
 ELSE
   IF NEW.user_id IS DISTINCT FROM actor THEN RETURN NEW; END IF;
   IF TG_TABLE_NAME='leave_requests' THEN
     category:=CASE WHEN current_setting('request.path',true) LIKE '%/submit_time_leave_auto_converted' THEN 'time_off' ELSE NEW.leave_type::text END; target:=NEW.start_date;
   ELSIF TG_TABLE_NAME='hr_movement_requests' THEN
     IF NEW.governorate IS DISTINCT FROM gov THEN RETURN NEW; END IF;
     category:=NEW.movement_type; target:=NEW.effective_date;
   ELSE
     IF NEW.governorate IS DISTINCT FROM gov THEN RETURN NEW; END IF;
     category:='continuity';
   END IF;
 END IF;
 INSERT INTO public.request_attempts(employee,governorate,attempt,kind,target_day,happened_at,outcome,request_id)
 VALUES(actor,gov,ref,category,target,statement_timestamp(),'recorded',NEW.id)
 ON CONFLICT(employee,governorate,attempt) DO UPDATE SET
   kind=excluded.kind,target_day=excluded.target_day,happened_at=excluded.happened_at,
   received_at=excluded.received_at,outcome='recorded',problem=NULL,request_id=excluded.request_id
 WHERE request_attempts.request_id IS NULL;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN
 RAISE WARNING 'D212 receipt unavailable (%)',SQLSTATE;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.capture_request_receipt() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER capture_request_receipt AFTER INSERT ON public.leave_requests
 FOR EACH ROW EXECUTE FUNCTION public.capture_request_receipt();
CREATE TRIGGER capture_request_receipt AFTER INSERT ON public.compensatory_days
 FOR EACH ROW EXECUTE FUNCTION public.capture_request_receipt();
CREATE TRIGGER capture_request_receipt AFTER INSERT ON public.hr_movement_requests
 FOR EACH ROW EXECUTE FUNCTION public.capture_request_receipt();
CREATE TRIGGER capture_request_receipt AFTER INSERT ON public.service_continuity_requests
 FOR EACH ROW EXECUTE FUNCTION public.capture_request_receipt();

CREATE FUNCTION public.report_request_attempt(p_employee uuid,p_governorate text,p_ref uuid,p_kind text,
 p_target date,p_time timestamptz,p_outcome text,p_problem text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=auth.uid();
BEGIN
 PERFORM public.core_require_aal2_if_enrolled();
 IF actor IS NULL OR actor IS DISTINCT FROM p_employee OR NOT EXISTS (
   SELECT FROM public.profiles WHERE id=actor AND governorate=p_governorate AND role IN ('admin','user') AND is_retired IS NOT TRUE
 ) THEN RAISE insufficient_privilege; END IF;
 IF p_ref IS NULL OR p_time IS NULL OR p_time NOT BETWEEN now()-interval '7 days' AND now()+interval '10 minutes'
    OR (p_target IS NOT NULL AND p_target NOT BETWEEN date '2000-01-01' AND date '2100-12-31')
    OR coalesce(p_kind,'') NOT IN ('time_off','regular','long_regular','sick','long_sick','dispatch','duty','disengagement','resumption','continuity','compensation')
    OR coalesce(p_outcome,'') NOT IN ('blocked','failed','uncertain','acknowledged')
    OR coalesce(p_problem,'') NOT IN ('required','timing','schedule','manager','substitute','duration','conflict','restricted','balance','offline','network','timeout','session','permission','duplicate','limit','server','rule','incomplete','reply')
 THEN RAISE invalid_parameter_value; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,212));
 IF (SELECT count(*) FROM public.request_attempts WHERE employee=actor AND governorate=p_governorate
     AND received_at>=now()-interval '1 minute' AND request_id IS NULL)>=30
 THEN RETURN false; END IF;
 INSERT INTO public.request_attempts(employee,governorate,attempt,kind,target_day,happened_at,outcome,problem)
 VALUES(actor,p_governorate,p_ref,p_kind,p_target,p_time,p_outcome,p_problem)
 ON CONFLICT(employee,governorate,attempt) DO UPDATE SET outcome=excluded.outcome,problem=excluded.problem,received_at=statement_timestamp()
 WHERE request_attempts.request_id IS NULL AND request_attempts.problem='incomplete';
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.report_request_attempt(uuid,text,uuid,text,date,timestamptz,text,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.report_request_attempt(uuid,text,uuid,text,date,timestamptz,text,text) TO authenticated;
SELECT cron.schedule('d212-attempt-retention','23 1 * * *', $$DELETE FROM public.request_attempts WHERE received_at<now()-interval '90 days'$$);

CREATE OR REPLACE FUNCTION public.developer_employee_audit(p_employee uuid, p_governorate text, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET timezone='Asia/Baghdad' AS $$
DECLARE
  actor_id uuid:=auth.uid();
  schedule_id_now uuid;
  schedule_label text;
  events jsonb;
BEGIN
  PERFORM public.core_require_aal2_if_enrolled();
  IF actor_id IS NULL OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2'
    OR NOT EXISTS (
      SELECT FROM public.profiles p JOIN auth.sessions s ON s.user_id=p.id
      JOIN auth.mfa_factors f ON f.user_id=p.id AND f.status='verified' AND f.factor_type='totp'
      WHERE p.id=actor_id AND p.role='admin' AND p.admin_role='developer'
      AND s.id=(auth.jwt()->>'session_id')::uuid AND (s.not_after IS NULL OR s.not_after>now())
      AND public.recovery_eligible(actor_id)
    ) THEN RAISE insufficient_privilege; END IF;
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
    OR p_to<p_from OR p_to-p_from>30 THEN RAISE invalid_parameter_value; END IF;
  SELECT p.work_schedule_id,w.name INTO schedule_id_now,schedule_label
    FROM public.profiles p LEFT JOIN public.work_schedules w ON w.id=p.work_schedule_id
    WHERE p.id=p_employee AND p.governorate=p_governorate;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  INSERT INTO public.employee_audit_access(actor,employee,governorate,from_day,to_day)
    VALUES(actor_id,p_employee,p_governorate,p_from,p_to);

  WITH punches AS (
    SELECT coalesce(a.check_in,a.created_at)::date AS day, a.check_in,a.check_out,a.check_out_is_virtual,
      a.time_leave_out,a.time_leave_return,a.time_leave_out_2,a.time_leave_return_2,a.status,a.is_device_pending
    FROM public.attendance_records a WHERE a.employee_id=p_employee
      AND coalesce(a.check_in,a.created_at)::date BETWEEN p_from AND p_to
  ), alerts AS (
    SELECT n.metadata->>'record_date' AS stamp,
      max((n.metadata->>'minutes')::int) FILTER (WHERE n.type='attendance_morning_late') AS late,
      max((n.metadata->>'minutes')::int) FILTER (WHERE n.type='attendance_morning_early_leave') AS early
    FROM public.system_notifications n
    WHERE n.recipient_id=p_employee AND n.metadata->>'employee_id'=p_employee::text
      AND n.type IN ('attendance_morning_late','attendance_morning_early_leave')
      AND n.metadata->>'minutes' ~ '^[0-9]{1,5}$'
      AND n.metadata->>'record_date' BETWEEN p_from::text AND p_to::text
    GROUP BY 1
  ), days AS (SELECT p_from+i AS day FROM generate_series(0,p_to-p_from) i),
  entries(day,item) AS (
    SELECT t.happened_at::date,jsonb_build_object('kind','attempt','subtype',t.kind,'status',t.outcome,
      'day',t.happened_at::date,'target',t.target_day,'attempted',t.happened_at,'received',t.received_at,
      'problem',t.problem,'reference',left(t.attempt::text,8))
    FROM public.request_attempts t WHERE t.employee=p_employee AND t.governorate=p_governorate
      AND t.happened_at>=p_from::timestamptz AND t.happened_at<(p_to+1)::timestamptz
    UNION ALL
    SELECT d.day, jsonb_build_object('kind',CASE WHEN a.day IS NULL THEN 'missing' ELSE 'attendance' END,
      'day',d.day,'status',a.status,'arrival',a.check_in,'departure',a.check_out,'virtual',a.check_out_is_virtual,
      'out',a.time_leave_out,'back',a.time_leave_return,'out2',a.time_leave_out_2,'back2',a.time_leave_return_2,'device',a.is_device_pending,
      'early',alerts.early,'late',alerts.late,'holiday',EXISTS(SELECT FROM public.official_holidays h WHERE d.day BETWEEN h.start_date AND h.end_date),
      'rest',w.is_rest_day,'start',w.start_time,'finish',w.end_time) AS item
    FROM days d LEFT JOIN punches a USING(day) LEFT JOIN alerts ON alerts.stamp=d.day::text
    LEFT JOIN public.work_schedule_days w ON w.schedule_id=schedule_id_now AND w.day_of_week=extract(dow FROM d.day)
    UNION ALL
    SELECT coalesce(l.start_date,l.created_at::date),jsonb_build_object(
      'kind',l.leave_type,'status',l.status,'day',l.start_date,'end',l.end_date,'created',l.created_at,
      'subtype',l.time_off_subtype,'start',l.leave_start_time,'finish',l.leave_end_time,
      'requested',l.with_request,'mandatory',l.is_mandatory,'approved',(SELECT max(h.created_at) FROM public.leave_history h
        WHERE h.leave_request_id=l.id AND h.action_type='leave_approved'),
      'minutes',l.time_duration_minutes,'cancellation',l.cancellation_status,'cut',l.hr_cut_status)
    FROM public.leave_requests l WHERE l.user_id=p_employee AND
      ((l.start_date<=p_to AND coalesce(l.end_date,l.start_date)>=p_from) OR l.created_at::date BETWEEN p_from AND p_to)
    UNION ALL
    SELECT m.effective_date,jsonb_build_object('kind',m.movement_type,'day',m.effective_date,'created',m.created_at,'status',m.status)
    FROM public.hr_movement_requests m WHERE m.user_id=p_employee AND m.governorate=p_governorate AND
      (m.effective_date BETWEEN p_from AND p_to OR m.created_at::date BETWEEN p_from AND p_to)
    UNION ALL
    SELECT r.created_at::date,jsonb_build_object('kind','continuity','approved',r.approved_at,'day',r.created_at::date,'created',r.created_at,'status',r.status)
    FROM public.service_continuity_requests r WHERE r.user_id=p_employee AND r.governorate=p_governorate AND r.created_at::date BETWEEN p_from AND p_to
    UNION ALL
    SELECT c.compensatory_date,jsonb_build_object('kind','compensation','created',c.created_at,'day',c.compensatory_date,'status',c.status,'worked',c.compensated_work_date)
    FROM public.compensatory_days c WHERE c.employee_id=p_employee AND c.governorate=p_governorate
      AND (c.compensatory_date BETWEEN p_from AND p_to OR c.created_at::date BETWEEN p_from AND p_to)
    UNION ALL
    SELECT x.exception_date,jsonb_build_object('kind','exception','subtype',x.exception_type,'day',x.exception_date,
      'status',x.status,'start',x.start_time,'finish',x.end_time,'created',x.created_at,'approved',x.approved_at)
    FROM public.attendance_exceptions x WHERE x.employee_id=p_employee AND
      (x.exception_date BETWEEN p_from AND p_to OR x.created_at::date BETWEEN p_from AND p_to)
  )
  SELECT jsonb_agg(jsonb_strip_nulls(item) ORDER BY day DESC,item->>'kind',coalesce(item->>'attempted',item->>'created') DESC) INTO events FROM entries;
  RETURN jsonb_build_object('schedule',schedule_label,'events',events);
END $$;
REVOKE ALL ON FUNCTION public.developer_employee_audit(uuid,text,date,date) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.developer_employee_audit(uuid,text,date,date) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;


