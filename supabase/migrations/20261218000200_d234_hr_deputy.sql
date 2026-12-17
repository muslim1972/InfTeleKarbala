-- D234. Authorize from the current employee path and current step, never the message alone.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE OR REPLACE FUNCTION public.get_deputy_leave_requests(p_request_id uuid)
RETURNS SETOF public.leave_requests
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT l.* FROM public.leave_requests l
 WHERE l.id=p_request_id AND l.user_id<>auth.uid() AND l.supervisor_id<>auth.uid()
   AND NOT coalesce(l.is_archived,false)
   AND CASE WHEN l.modification_type='canceled' THEN l.cancellation_status='pending'
            WHEN l.modification_type='cut' THEN l.cut_status='pending'
            ELSE l.status='pending' AND l.substitute_status IS DISTINCT FROM 'pending' END
   AND auth.uid()=(SELECT r.alternate FROM public.reporting_path(l.user_id) r
                    WHERE r.lead_id=l.supervisor_id ORDER BY depth LIMIT 1)
$$;
REVOKE ALL ON FUNCTION public.get_deputy_leave_requests(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_deputy_leave_requests(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.notify_leave_deputy(l public.leave_requests)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE deputy uuid; caption text; requester text; kind text;
BEGIN
 IF l.supervisor_id IS NULL OR coalesce(l.is_archived,false) THEN RETURN; END IF;
 IF l.modification_type='canceled' THEN
   IF l.cancellation_status IS DISTINCT FROM 'pending' THEN RETURN; END IF;
   kind:='canceled'; caption:='طلب إلغاء إجازة';
 ELSIF l.modification_type='cut' THEN
   IF l.cut_status IS DISTINCT FROM 'pending' THEN RETURN; END IF;
   kind:='cut'; caption:='طلب قطع إجازة ومباشرة';
 ELSE
   IF l.status IS DISTINCT FROM 'pending' OR l.substitute_status='pending' THEN RETURN; END IF;
   kind:='approval';
   caption:=CASE l.leave_type WHEN 'duty' THEN 'طلب واجب' WHEN 'time_off' THEN 'طلب إجازة زمنية'
      WHEN 'dispatch' THEN 'طلب إيفاد' ELSE 'طلب إجازة' END;
 END IF;
 SELECT r.alternate INTO deputy FROM public.reporting_path(l.user_id) r
 WHERE r.lead_id=l.supervisor_id ORDER BY depth LIMIT 1;
 IF deputy IS NULL OR deputy=l.user_id OR deputy=l.supervisor_id THEN RETURN; END IF;
 IF EXISTS(SELECT FROM public.system_notifications n WHERE n.recipient_id=deputy
    AND n.type='leave_request' AND n.metadata->>'request_id'=l.id::text
    AND n.metadata->>'deputy_for'=l.supervisor_id::text AND n.metadata->>'decision_kind'=kind
    AND n.is_read IS FALSE) THEN RETURN; END IF;
 SELECT full_name INTO requester FROM public.profiles WHERE id=l.user_id;
 INSERT INTO public.system_notifications(recipient_id,sender_id,type,title,content,is_read,metadata,created_at)
 VALUES(deputy,l.user_id,'leave_request',caption||' (نسخة البديل)',
    format('%s • %s',requester,coalesce(l.start_date::text,'بانتظار القرار')),false,
    jsonb_build_object('request_id',l.id,'employee_id',l.user_id,'leave_type',l.leave_type,
      'modification_type',l.modification_type,'decision_kind',kind,'deputy_for',l.supervisor_id,
      'with_request',l.with_request,'time_off_subtype',l.time_off_subtype,'is_deputy_copy',true),now());
END $$;
REVOKE ALL ON FUNCTION public.notify_leave_deputy(public.leave_requests) FROM PUBLIC,anon,authenticated;

-- Move duty fan-out to the authoritative row so approvals without a notification and escalations work too.
DROP TRIGGER trg_fanout_duty_notif_to_deputy ON public.system_notifications;
CREATE OR REPLACE FUNCTION public.trg_fn_fanout_duty_notif_to_deputy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND (NEW.is_archived IS TRUE OR NEW.supervisor_id IS DISTINCT FROM OLD.supervisor_id
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.cancellation_status IS DISTINCT FROM OLD.cancellation_status
       OR NEW.cut_status IS DISTINCT FROM OLD.cut_status
       OR NEW.substitute_status IS DISTINCT FROM OLD.substitute_status
       OR NEW.modification_type IS DISTINCT FROM OLD.modification_type) THEN
   UPDATE public.system_notifications SET is_read=true
   WHERE type='leave_request' AND metadata->>'request_id'=NEW.id::text
     AND metadata->>'is_deputy_copy'='true' AND NOT is_read;
 END IF;
 PERFORM public.notify_leave_deputy(NEW);
 RETURN NEW;
END $$;
CREATE TRIGGER trg_fanout_duty_notif_to_deputy AFTER INSERT OR UPDATE OF
 supervisor_id,substitute_status,modification_type,cancellation_status,cut_status,status,is_archived
 ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION public.trg_fn_fanout_duty_notif_to_deputy();

-- Patch the three existing guards. Retain all balance, chain, AAL and audit logic.
DO $migration$
DECLARE f text; original text;
BEGIN
 original:=pg_get_functiondef('public.process_leave_approval(uuid,text,text)'::regprocedure);
 f:=replace(original,$old$SELECT EXISTS (
        SELECT 1
        FROM public.departments d
        WHERE d.manager_id = v_request.supervisor_id
          AND d.deputy_manager_id = v_uid
    ) INTO v_is_deputy;$old$,$new$
    IF v_request.is_archived IS TRUE OR v_request.modification_type IN ('canceled','cut') THEN
       RETURN jsonb_build_object('success',false,'message','استخدم قرار الإلغاء أو القطع');
    END IF;
    SELECT EXISTS(SELECT FROM public.get_deputy_leave_requests(p_request_id)) INTO v_is_deputy;$new$);
 IF f=original OR position('AND NOT public.is_privileged_user()' in f)=0 THEN RAISE EXCEPTION 'Unexpected approval guard'; END IF;
 f:=replace(f,'AND NOT public.is_privileged_user()',
    $new$AND NOT (public.is_privileged_user() AND coalesce(v_actor_admin_role,'') IN ('developer','general','it_supervisor','hr','hr_supervisor'))$new$);
 EXECUTE f;

 original:=pg_get_functiondef('public.process_leave_modification_approval(uuid,text)'::regprocedure);
 f:=replace(original,'IF NOT v_is_authorized THEN',$new$
    PERFORM public.core_require_aal2_if_enrolled();
    IF v_req.is_archived IS TRUE OR v_req.user_id=v_uid OR v_req.modification_type IS NULL OR
      (v_req.modification_type='canceled' AND v_req.cancellation_status IS DISTINCT FROM 'pending') OR
      (v_req.modification_type='cut' AND v_req.cut_status IS DISTINCT FROM 'pending') THEN
       RETURN jsonb_build_object('success',false,'message','تعذّر اتخاذ القرار في هذه المرحلة');
    END IF;
    IF NOT coalesce(v_is_authorized,false) AND NOT EXISTS (
         SELECT FROM public.get_deputy_leave_requests(p_request_id)) THEN$new$);
 IF f=original THEN RAISE EXCEPTION 'Unexpected modification guard'; END IF;
 EXECUTE f;

 original:=pg_get_functiondef('public.handle_leave_state_machine()'::regprocedure);
 f:=replace(original,'(auth.uid() != NEW.supervisor_id) AND (NOT public.is_privileged_user())',
   $new$(auth.uid() IS DISTINCT FROM NEW.supervisor_id) AND (NOT public.is_privileged_user())
      AND NOT (coalesce(current_setting('app.trusted_leave_rpc',true),'')='true'
               AND NEW.supervisor_id IS NOT NULL AND NEW.supervisor_id=OLD.supervisor_id
               AND EXISTS (SELECT FROM public.get_deputy_leave_requests(OLD.id)))$new$);
 IF f=original THEN RAISE EXCEPTION 'Unexpected state machine'; END IF;
 EXECUTE f;
END $migration$;

-- Retire legacy copies before replacing them, preserving the existing audit trail.
UPDATE public.system_notifications SET is_read=true WHERE type='leave_request' AND NOT is_read
 AND metadata->>'is_deputy_copy'='true' AND NOT (metadata ? 'deputy_for');
DO $backfill$
DECLARE l public.leave_requests;
BEGIN
 FOR l IN SELECT * FROM public.leave_requests WHERE status='pending'
    OR cancellation_status='pending' OR cut_status='pending'
 LOOP PERFORM public.notify_leave_deputy(l); END LOOP;
END $backfill$;
NOTIFY pgrst,'reload schema';
COMMIT;
