BEGIN;
SET LOCAL lock_timeout = '4s';
ALTER TABLE public.profiles
  ADD COLUMN admin_status_history jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN admin_status_return_date date;

-- The existing privileged-column guard authorizes status changes. History is
-- server-owned and appended on the same row, under the same update lock.
CREATE FUNCTION public.archive_administrative_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Baghdad')::date;
  resumed date;
BEGIN
  IF (TG_OP='UPDATE' AND NEW.admin_status_history IS DISTINCT FROM OLD.admin_status_history)
     OR (TG_OP='INSERT' AND NEW.admin_status_history <> '[]'::jsonb) THEN
    RAISE EXCEPTION 'لا يمكن تحرير سجل الحالات السابقة مباشرة' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND OLD.administrative_status IS NOT NULL
     AND OLD.administrative_status IS DISTINCT FROM NEW.administrative_status
     AND (OLD.admin_status_detachment_date IS NULL OR OLD.admin_status_detachment_date <= today) THEN
    resumed := CASE WHEN NEW.administrative_status IS NULL THEN NEW.admin_status_return_date
                    ELSE NEW.admin_status_detachment_date END;
    IF resumed IS NULL OR resumed > today OR resumed <= OLD.admin_status_detachment_date THEN
      RAISE EXCEPTION 'تاريخ المباشرة مطلوب بعد الانفكاك وبما لا يتجاوز اليوم';
    END IF;
    NEW.admin_status_history := OLD.admin_status_history || jsonb_build_array(jsonb_build_object(
      'administrative_status',OLD.administrative_status,
      'admin_status_detachment_date',OLD.admin_status_detachment_date,
      'admin_status_entity',OLD.admin_status_entity,
      'admin_status_order_number',OLD.admin_status_order_number,
      'admin_status_order_date',OLD.admin_status_order_date,
      'return_date',resumed));
  END IF;
  IF NEW.administrative_status IS NOT NULL AND
    (TG_OP='INSERT' OR OLD.administrative_status IS DISTINCT FROM NEW.administrative_status
      OR OLD.admin_status_detachment_date IS DISTINCT FROM NEW.admin_status_detachment_date) THEN
    IF NEW.admin_status_detachment_date IS NULL OR
       NEW.admin_status_detachment_date < (NEW.admin_status_history->-1->>'return_date')::date THEN
      RAISE EXCEPTION 'تاريخ الانفكاك مطلوب ولا يجوز تداخله مع إعفاء سابق';
    END IF;
  END IF;
  NEW.admin_status_return_date := NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.archive_administrative_status() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_status_archive BEFORE INSERT OR UPDATE OF administrative_status,
  admin_status_detachment_date,admin_status_return_date,admin_status_history ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.archive_administrative_status();

CREATE FUNCTION public.was_administratively_detached(periods jsonb, d date)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT FROM jsonb_array_elements(periods) p
    WHERE (p->>'admin_status_detachment_date' IS NULL OR (p->>'admin_status_detachment_date')::date <= d)
      AND d < (p->>'return_date')::date)
$$;
REVOKE ALL ON FUNCTION public.was_administratively_detached(jsonb,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.was_administratively_detached(jsonb,date) TO authenticated, service_role;

-- Preserve deployed approval, attendance and access checks. Abort on schema drift.
DO $migration$
DECLARE r record; body text; seen int := 0;
BEGIN
 FOR r IN SELECT proname,pg_get_functiondef(oid) AS def FROM pg_proc
 WHERE pronamespace='public'::regnamespace AND proname IN
 ('roster_evaluate_all','evaluate_morning_shift_daily_attendance',
  'get_supervised_employee_monthly_report','submit_service_continuity_request')
 LOOP
   body := r.def;
   CASE r.proname
   WHEN 'roster_evaluate_all' THEN
     body := replace(body,'SELECT p.id, p.administrative_status, p.admin_status_detachment_date',
       'SELECT p.id, p.administrative_status, p.admin_status_detachment_date, p.admin_status_history');
     body := replace(body,'e.admin_status_detachment_date, td - 1) THEN',
       'e.admin_status_detachment_date, td - 1) AND NOT public.was_administratively_detached(e.admin_status_history,td - 1) THEN');
     body := replace(body,'e.admin_status_detachment_date, td) THEN',
       'e.admin_status_detachment_date, td) AND NOT public.was_administratively_detached(e.admin_status_history,td) THEN');
     IF body NOT LIKE '%p.admin_status_history%was_administratively_detached%was_administratively_detached%' THEN RAISE EXCEPTION 'Roster mismatch'; END IF;
   WHEN 'evaluate_morning_shift_daily_attendance' THEN
     body := replace(body,'p.admin_status_detachment_date, p_date)',
       'p.admin_status_detachment_date, p_date) AND NOT public.was_administratively_detached(p.admin_status_history,p_date)');
   WHEN 'get_supervised_employee_monthly_report' THEN
     body := replace(body,'governorate, administrative_status, admin_status_detachment_date',
       'governorate, administrative_status, admin_status_detachment_date, admin_status_history');
     body := replace(body,'''admin_status_detachment_date'', v_emp.admin_status_detachment_date,',
       '''admin_status_detachment_date'', v_emp.admin_status_detachment_date, ''admin_status_history'', v_emp.admin_status_history,');
     IF body NOT LIKE '%admin_status_history%v_emp.admin_status_history%' THEN RAISE EXCEPTION 'Report mismatch'; END IF;
   WHEN 'submit_service_continuity_request' THEN
     body := replace(body,'طلب تأييد استمرار بالخدمة جديد (نسخة البديل)','طلب تأييد');
     body := replace(body,'طلب تأييد استمرار بالخدمة جديد','طلب تأييد');
     body := replace(body,'قدم الموظف (%s) طلب تأييد استمرار بالخدمة معنون إلى (%s) - الغرض: (%s)',
       'طلب تأييد استمرارية بالخدمة للموظف (%s) معنون إلى (%s) - الغرض: (%s)');
     IF body NOT LIKE '%''طلب تأييد''%''طلب تأييد''%' THEN RAISE EXCEPTION 'Title mismatch'; END IF;
   END CASE;
   IF body=r.def THEN RAISE EXCEPTION 'Unexpected definition %',r.proname; END IF;
   EXECUTE body;
   seen := seen+1;
 END LOOP;
 IF seen<>4 THEN RAISE EXCEPTION 'Unexpected function count %',seen; END IF;
END $migration$;
UPDATE public.system_notifications SET title='طلب تأييد'
 WHERE type='service_continuity_finance' AND title IS DISTINCT FROM 'طلب تأييد';
NOTIFY pgrst,'reload schema';
COMMIT;
