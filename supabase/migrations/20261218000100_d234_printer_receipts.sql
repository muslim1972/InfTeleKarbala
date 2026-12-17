BEGIN;
SET LOCAL lock_timeout='4s';
DO $migration$
DECLARE body text;
BEGIN
 SELECT pg_get_functiondef('public.mark_continuity_printed(uuid)'::regprocedure) INTO body;
 IF body NOT LIKE '%SET is_read = TRUE%AND type = ''service_continuity_print'';%' THEN
   RAISE EXCEPTION 'Unexpected print receipt implementation';
 END IF;
 -- Preserve the original row lock, authorization, and one-time employee notice.
 body := replace(body,'SET is_read = TRUE',
   $receipt$SET is_read = CASE WHEN recipient_id=v_actor_id THEN TRUE ELSE is_read END,
     metadata = metadata || jsonb_build_object('printed_by_operator',true)$receipt$);
 EXECUTE body;
END $migration$;
-- Retain the existing supervisor fallback and per-recipient daily duplicate check.
DO $absence$
DECLARE body text; old_block text; start_at int; end_at int;
BEGIN
 body := pg_get_functiondef('public.evaluate_morning_shift_daily_attendance(date)'::regprocedure);
 start_at := position('IF v_sup_id IS NOT NULL AND v_sup_id <> v_emp.id AND NOT EXISTS (' in body);
 end_at := position('END IF;' in substr(body,start_at));
 old_block := substr(body,start_at,end_at+6);
 IF start_at=0 OR end_at=0 OR position('attendance_morning_absence_supervisor' in old_block)=0 THEN
   RAISE EXCEPTION 'Unexpected absence supervisor guard';
 END IF;
 body := replace(body,old_block,$loop$
   FOR v_sup_id IN
     SELECT v_sup_id
     UNION SELECT backup_id FROM public.attendance_recipients(v_emp.id) WHERE primary_id=v_sup_id
   LOOP
 $loop$ || old_block || ' END LOOP;');
 EXECUTE body;
END $absence$;
COMMIT;
