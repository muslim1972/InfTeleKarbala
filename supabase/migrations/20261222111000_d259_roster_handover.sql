-- D259. Keep the roster rest day on a handover. The server resolves both days.
BEGIN;
SET LOCAL lock_timeout='2s';
DO $migration$
DECLARE
  definition text := pg_get_functiondef('public.submit_attendance_record_secure(uuid,uuid,jsonb,text)'::regprocedure);
  anchor constant text := 'IF v_allowed_status NOT IN (''present'', ''late'') THEN';
  replacement constant text := $policy$-- D259 roster handover
        IF v_allowed_status IN ('rest_day','present','late')
           AND EXISTS (
             SELECT FROM public.work_schedules s
             JOIN public.work_schedule_days d ON d.schedule_id=s.id
             JOIN public.work_schedule_days prev ON prev.schedule_id=s.id
             WHERE s.id=v_emp_schedule_id AND s.type='roster'
               AND d.day_of_week=extract(dow FROM v_today_baghdad)::int AND d.is_rest_day
               AND prev.day_of_week=extract(dow FROM v_today_baghdad-1)::int
               AND prev.is_night AND prev.is_rest_day IS NOT TRUE
           ) THEN
            v_allowed_status := 'rest_day';
        ELSIF v_allowed_status NOT IN ('present', 'late') THEN$policy$;
BEGIN
  IF strpos(definition,'-- D259 roster handover')>0 THEN RETURN; END IF;
  IF array_length(string_to_array(definition,anchor),1)<>2 THEN
    RAISE EXCEPTION 'Unexpected attendance status contract';
  END IF;
  EXECUTE replace(definition,anchor,replacement);
END
$migration$;
COMMIT;
