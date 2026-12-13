BEGIN;
-- D204: keep installed evaluator permissions, virtual-punch logic and regional rules.
DO $patch$
DECLARE body text:=pg_get_functiondef('public.evaluate_morning_shift_daily_attendance(date)'::regprocedure);
BEGIN
 IF position('wsd.start_time AS special_start' in body)=0 THEN
 IF position('wsd.is_morning,' in body)=0 OR position('v_early_leave_limit := v_m_end - interval ''30 minutes'';' in body)=0 THEN
   RAISE EXCEPTION 'Unexpected morning evaluator'; END IF;
 body:=replace(body,'wsd.is_morning,','wsd.start_time AS special_start, wsd.end_time AS special_end, wsd.is_morning,');
 body:=replace(body,'v_early_leave_limit := v_m_end - interval ''30 minutes'';', $rules$
      v_early_leave_limit := v_m_end - interval '30 minutes';
      IF v_emp.schedule_type='special' OR v_emp.schedule_name LIKE '%دوام خاص%' THEN
        IF v_emp.is_rest_day THEN CONTINUE; END IF;
        IF v_emp.special_start IS NOT NULL AND v_emp.special_end IS NOT NULL THEN
          v_m_start:=v_emp.special_start::time;
          v_m_end:=v_emp.special_end::time;
          v_on_time_limit:=v_m_start;
          v_early_leave_limit:=v_m_end;
        END IF;
      END IF;
      SELECT greatest(v_on_time_limit,max(coalesce(leave_end_time,v_on_time_limit+make_interval(mins=>time_duration_minutes::int))) FILTER(WHERE time_off_subtype='shift_start')),
             least(v_early_leave_limit,min(coalesce(leave_start_time,v_early_leave_limit-make_interval(mins=>time_duration_minutes::int))) FILTER(WHERE time_off_subtype='shift_end'))
      INTO v_on_time_limit,v_early_leave_limit
      FROM public.leave_requests
      WHERE user_id=v_emp.id AND status='approved' AND leave_type IN ('time_off','time_leave')
        AND p_date BETWEEN start_date AND coalesce(end_date,start_date)
        AND ((leave_start_time>=v_m_start AND leave_end_time<=v_m_end AND leave_start_time<leave_end_time)
          OR (leave_start_time IS NULL AND leave_end_time IS NULL AND time_duration_minutes>0
          AND make_interval(mins=>time_duration_minutes::int)<=v_early_leave_limit-v_on_time_limit));
$rules$);
 body:=replace(body,'IF v_first_time <= v_on_time_limit THEN','IF date_trunc(''minute'',p_date+v_first_time)::time <= v_on_time_limit THEN');
 EXECUTE body;
 END IF;
END $patch$;

-- Reconcile only a proven, covered morning violation. Never edit punches.
CREATE OR REPLACE FUNCTION public.reconcile_morning_leave(p_request uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 l public.leave_requests; rec record; fix_start boolean; fix_end boolean; cleaned text;
BEGIN
 SELECT * INTO l FROM public.leave_requests WHERE id=p_request AND status='approved';
 IF NOT FOUND OR l.leave_type NOT IN ('time_off','time_leave','dispatch') THEN RETURN; END IF;
 FOR rec IN
  SELECT a.*, (a.check_in AT TIME ZONE 'Asia/Baghdad')::date AS day,
    (a.check_in AT TIME ZONE 'Asia/Baghdad')::time AS tin,
    (a.check_out AT TIME ZONE 'Asia/Baghdad')::time AS tout
  FROM public.attendance_records a JOIN public.profiles p ON p.id=a.employee_id
  LEFT JOIN public.work_schedules s ON s.id=coalesce(a.work_schedule_id,p.work_schedule_id)
  WHERE a.employee_id=l.user_id AND (a.check_in AT TIME ZONE 'Asia/Baghdad')::date BETWEEN l.start_date AND coalesce(l.end_date,l.start_date)
    AND coalesce(s.type,'')<>'roster' AND coalesce(s.name,'') !~ 'مناوب|خفر'
  FOR UPDATE OF a
 LOOP
  fix_start:=l.leave_type='dispatch' OR (l.time_off_subtype='shift_start' AND rec.tin<l.leave_end_time+interval '1 minute');
  fix_end:=l.leave_type='dispatch' OR (l.time_off_subtype='shift_end' AND rec.tout>=l.leave_start_time
    AND (rec.check_out AT TIME ZONE 'Asia/Baghdad')::date=rec.day);
  cleaned:=rec.notes;
  IF fix_start THEN cleaned:=regexp_replace(cleaned,'تأخير صباحي [(][^)]*[)]','','g'); END IF;
  IF fix_end THEN cleaned:=regexp_replace(cleaned,'مغادرة مبكرة [(][^)]*[)]','','g'); END IF;
  IF cleaned IS DISTINCT FROM rec.notes THEN
    UPDATE public.attendance_records SET notes=nullif(btrim(replace(cleaned,'|  |','|'),' |'),''),
     status=CASE WHEN (fix_end AND rec.status='early_leave') OR (fix_start AND rec.status='late')
       THEN CASE WHEN cleaned LIKE '%مغادرة مبكرة (%' THEN 'early_leave' WHEN cleaned LIKE '%تأخير صباحي (%' THEN 'late' ELSE 'present' END
       ELSE rec.status END
    WHERE id=rec.id;
  END IF;
  UPDATE public.system_notifications SET
    title='تصحيح احتساب الدوام',content='اعتمد الطلب ليوم '||rec.day::text||' وأُلغي طلب الاستيضاح المرتبط به.',
    metadata=metadata||jsonb_build_object('requires_explanation',false,'resolved_by_leave',l.id,'original_title',title,'original_content',content)
  WHERE metadata->>'record_date'=rec.day::text AND metadata->>'employee_id'=l.user_id::text
    AND NOT (metadata ? 'resolved_by_leave')
    AND ((fix_end AND type='attendance_morning_early_leave') OR (fix_start AND type='attendance_morning_late'));
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.on_morning_leave_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status='approved' THEN RETURN NEW; END IF;
 PERFORM public.reconcile_morning_leave(NEW.id);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reconcile_morning_leave(uuid),public.on_morning_leave_approval() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER morning_leave_approved AFTER INSERT OR UPDATE OF status ON public.leave_requests
FOR EACH ROW WHEN (NEW.status='approved' AND NEW.leave_type IN ('time_off','time_leave','dispatch'))
EXECUTE FUNCTION public.on_morning_leave_approval();
COMMIT;
