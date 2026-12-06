-- D173: إصلاح سياسة SELECT/DELETE على compensatory_days عبر دالة SECURITY DEFINER
--       حتى يتمكن المسؤول المباشر وبديله من رؤية التعويضيات المعتمدة لموظفيهم (ظهور علامة الصح في EmployeeRosterModal)
--       + منع الإشعار المكرر عند الموافقة المبدئية (الإشعار الوحيد للموظف يصدر بعد اعتماد المنح الفعلي في grant_compensatory_day)

BEGIN;

CREATE OR REPLACE FUNCTION public.can_access_employee_compensatory(
  p_employee_id uuid,
  p_allow_self boolean DEFAULT true
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR public.is_kiosk_user() THEN
    RETURN false;
  END IF;

  IF p_allow_self AND v_uid = p_employee_id THEN
    RETURN true;
  END IF;

  IF public.get_my_admin_role() IN ('developer', 'general', 'biometric', 'attendance_supervisor', 'hr') THEN
    RETURN true;
  END IF;

  IF public.get_direct_supervisor_id(p_employee_id) = v_uid THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.profiles emp
    JOIN public.departments d ON d.id = emp.department_id
    WHERE emp.id = p_employee_id
      AND (d.manager_id = v_uid OR d.deputy_manager_id = v_uid)
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.can_access_employee_compensatory(uuid, boolean) TO authenticated;

DROP POLICY IF EXISTS "comp_days_select_policy" ON public.compensatory_days;
CREATE POLICY "comp_days_select_policy"
  ON public.compensatory_days
  FOR SELECT
  TO authenticated
  USING (public.can_access_employee_compensatory(employee_id, true));

DROP POLICY IF EXISTS "comp_days_delete_policy" ON public.compensatory_days;
CREATE POLICY "comp_days_delete_policy"
  ON public.compensatory_days
  FOR DELETE
  TO authenticated
  USING (public.can_access_employee_compensatory(employee_id, false));

-- منع الإشعار المكرر في respond_compensatory_request عند قرار approved (الإشعار الرسمي الوحيد يصدر عند التثبيت الفعلي عبر grant_compensatory_day)
CREATE OR REPLACE FUNCTION public.respond_compensatory_request(
  p_request_id uuid,
  p_decision text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_req record;
  v_caller_name text;
BEGIN
  IF v_caller IS NULL OR public.is_kiosk_user() THEN
    RAISE EXCEPTION 'غير مصرح: جلسة غير معتمدة';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'قرار غير صالح';
  END IF;

  SELECT * INTO v_req FROM public.compensatory_days WHERE id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'طلب التعويضية غير موجود';
  END IF;

  IF NOT public.can_access_employee_compensatory(v_req.employee_id, false) THEN
    RAISE EXCEPTION 'غير مصرح: لا تملك صلاحية البت بهذا الطلب';
  END IF;

  SELECT full_name INTO v_caller_name FROM public.profiles WHERE id = v_caller;

  UPDATE public.compensatory_days
     SET status = p_decision,
         granted_by = v_caller,
         updated_at = now()
   WHERE id = p_request_id;

  IF p_decision = 'rejected' THEN
    INSERT INTO public.system_notifications (
      recipient_id, sender_id, type, title, content, is_read, metadata
    ) VALUES (
      v_req.employee_id,
      v_caller,
      'compensatory_rejected',
      '❌ تم رفض طلب التعويضية',
      'رفض المسؤول (' || COALESCE(v_caller_name, 'المسؤول المباشر') || ') طلب التعويضية المقدم ليوم ' ||
      to_char(v_req.compensatory_date, 'YYYY-MM-DD') || ' عن يوم ' ||
      to_char(v_req.compensated_work_date, 'YYYY-MM-DD') || '.',
      false,
      jsonb_build_object(
        'type', 'compensatory_rejected',
        'comp_id', v_req.id,
        'compensatory_date', to_char(v_req.compensatory_date, 'YYYY-MM-DD')
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'status', p_decision,
    'employee_id', v_req.employee_id,
    'compensatory_date', to_char(v_req.compensatory_date, 'YYYY-MM-DD'),
    'compensated_work_date', to_char(v_req.compensated_work_date, 'YYYY-MM-DD'),
    'reason', v_req.reason
  );
END;
$function$;

COMMIT;
