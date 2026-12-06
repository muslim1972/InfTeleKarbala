-- D172: نظام التعويضيات المستقل (للموظف الصباحي والمناوب) + سياسات RLS محصّنة + 3 دوال RPC رسمية
-- قاعدة العمل الحاكمة: الفرق بين تاريخ التعويضية وتاريخ اليوم المعوّض عنه لا يتجاوز 30 يوماً

BEGIN;

-- 1. جدول التعويضيات
CREATE TABLE IF NOT EXISTS public.compensatory_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  compensatory_date date NOT NULL,
  compensated_work_date date NOT NULL,
  reason text NOT NULL DEFAULT 'عن دوام إضافي',
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  granted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  governorate text DEFAULT 'karbala',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_compensatory_30_days CHECK (abs(compensatory_date - compensated_work_date) <= 30)
);

CREATE INDEX IF NOT EXISTS idx_compensatory_days_emp_date
  ON public.compensatory_days (employee_id, compensatory_date DESC);

CREATE INDEX IF NOT EXISTS idx_compensatory_days_status_date
  ON public.compensatory_days (status, compensatory_date DESC);

-- 2. تفعيل RLS الصارم (حظر تام للزوار المجهولين والكيوسك والموظفين الآخرين)
ALTER TABLE public.compensatory_days ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "comp_days_select_policy" ON public.compensatory_days;
CREATE POLICY "comp_days_select_policy"
  ON public.compensatory_days
  FOR SELECT
  TO authenticated
  USING (
    NOT public.is_kiosk_user()
    AND (
      employee_id = auth.uid()
      OR public.get_my_admin_role() IN ('developer', 'general', 'biometric', 'attendance_supervisor', 'hr')
      OR EXISTS (
        SELECT 1
        FROM public.profiles emp
        JOIN public.departments d ON d.id = emp.department_id
        WHERE emp.id = compensatory_days.employee_id
          AND (d.manager_id = auth.uid() OR d.deputy_manager_id = auth.uid())
      )
      OR public.get_direct_supervisor_id(employee_id) = auth.uid()
    )
  );

-- منع الكتابة المباشرة (كل عمليات الإضافة والتعديل تمر عبر الدوال المحصّنة SECURITY DEFINER أدناه)
DROP POLICY IF EXISTS "comp_days_delete_policy" ON public.compensatory_days;
CREATE POLICY "comp_days_delete_policy"
  ON public.compensatory_days
  FOR DELETE
  TO authenticated
  USING (
    NOT public.is_kiosk_user()
    AND (
      public.get_my_admin_role() IN ('developer', 'general', 'biometric', 'attendance_supervisor', 'hr')
      OR EXISTS (
        SELECT 1
        FROM public.profiles emp
        JOIN public.departments d ON d.id = emp.department_id
        WHERE emp.id = compensatory_days.employee_id
          AND (d.manager_id = auth.uid() OR d.deputy_manager_id = auth.uid())
      )
      OR public.get_direct_supervisor_id(employee_id) = auth.uid()
    )
  );

-- 3. دالة تقديم طلب تعويضية من قبل الموظف (تُرسل إشعاراً للمسؤول المباشر بزرَي موافق / رفض)
CREATE OR REPLACE FUNCTION public.request_compensatory_day(
  p_compensatory_date date,
  p_compensated_work_date date,
  p_reason text DEFAULT 'عن دوام إضافي'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_emp record;
  v_today date := (now() AT TIME ZONE 'Asia/Baghdad')::date;
  v_diff int;
  v_comp_id uuid;
  v_mgr uuid;
  v_dep_mgr uuid;
  v_reason text := COALESCE(NULLIF(trim(p_reason), ''), 'عن دوام إضافي');
  r record;
BEGIN
  IF v_uid IS NULL OR public.is_kiosk_user() THEN
    RAISE EXCEPTION 'غير مصرح: يجب تسجيل الدخول بحساب موظف معتمد';
  END IF;

  SELECT id, full_name, department_id, governorate, administrative_status, admin_status_detachment_date
    INTO v_emp
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'تعذر العثور على بيانات الموظف';
  END IF;

  IF public.is_employee_detached(v_emp.administrative_status, v_emp.admin_status_detachment_date, v_today) THEN
    RAISE EXCEPTION 'تقديم الطلبات غير متاح لهذا الحساب بعد تاريخ الانفكاك';
  END IF;

  IF p_compensatory_date IS NULL OR p_compensated_work_date IS NULL THEN
    RAISE EXCEPTION 'يرجى تحديد تاريخ يوم التعويضية وتاريخ اليوم المعوّض عنه';
  END IF;

  v_diff := abs(p_compensatory_date - p_compensated_work_date);
  IF v_diff > 30 THEN
    RAISE EXCEPTION 'عذراً، يجب ألا يتجاوز الفرق بين يوم التعويضية واليوم المعوّض عنه 30 يوماً (الفرق الحالي: % يوماً)', v_diff;
  END IF;

  -- منع تكرار طلب نشط لنفس التاريخ
  IF EXISTS (
    SELECT 1 FROM public.compensatory_days
    WHERE employee_id = v_uid
      AND compensatory_date = p_compensatory_date
      AND status IN ('pending', 'approved')
  ) THEN
    RAISE EXCEPTION 'يوجد بالفعل طلب أو تعويضية معتمدة مسجلة لهذا التاريخ (%)', p_compensatory_date;
  END IF;

  INSERT INTO public.compensatory_days (
    employee_id, compensatory_date, compensated_work_date, reason,
    status, requested_by, governorate
  ) VALUES (
    v_uid, p_compensatory_date, p_compensated_work_date, v_reason,
    'pending', v_uid, COALESCE(v_emp.governorate, 'karbala')
  )
  RETURNING id INTO v_comp_id;

  -- إشعار المسؤول المباشر وبديله
  v_mgr := public.get_direct_supervisor_id(v_uid);
  IF v_emp.department_id IS NOT NULL THEN
    SELECT deputy_manager_id INTO v_dep_mgr FROM public.departments WHERE id = v_emp.department_id;
    IF v_dep_mgr = v_uid THEN v_dep_mgr := NULL; END IF;
  END IF;

  FOR r IN
    SELECT DISTINCT uid FROM (
      SELECT v_mgr AS uid WHERE v_mgr IS NOT NULL
      UNION
      SELECT v_dep_mgr AS uid WHERE v_dep_mgr IS NOT NULL
    ) sub WHERE uid IS NOT NULL AND uid <> v_uid
  LOOP
    INSERT INTO public.system_notifications (
      recipient_id, sender_id, type, title, content, is_read, metadata
    ) VALUES (
      r.uid,
      v_uid,
      'compensatory_request',
      '📅 طلب يوم تعويضية — ' || COALESCE(v_emp.full_name, 'موظف'),
      'تقدم الموظف (' || COALESCE(v_emp.full_name, 'موظف') || ') بطلب يوم تعويضية بتاريخ ' ||
      to_char(p_compensatory_date, 'YYYY-MM-DD') || ' عن دوامه في يوم ' ||
      to_char(p_compensated_work_date, 'YYYY-MM-DD') || ' (السبب: ' || v_reason || '). ' ||
      'يرجى الموافقة وتثبيتها من خلال واجهة إدارة دوام الكادر أو الرفض.',
      false,
      jsonb_build_object(
        'type', 'compensatory_request',
        'comp_id', v_comp_id,
        'employee_id', v_uid,
        'employee_name', COALESCE(v_emp.full_name, 'موظف'),
        'compensatory_date', to_char(p_compensatory_date, 'YYYY-MM-DD'),
        'compensated_work_date', to_char(p_compensated_work_date, 'YYYY-MM-DD'),
        'reason', v_reason
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_comp_id,
    'message', 'تم إرسال طلب التعويضية إلى المسؤول المباشر بنجاح'
  );
END;
$function$;

-- 4. دالة منح تعويضية مباشرة من المسؤول المباشر أو المشرف (بطلب مسبق أو بدون طلب)
CREATE OR REPLACE FUNCTION public.grant_compensatory_day(
  p_employee_id uuid,
  p_compensatory_date date,
  p_compensated_work_date date,
  p_reason text DEFAULT 'عن دوام إضافي',
  p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_is_allowed boolean := false;
  v_diff int;
  v_emp record;
  v_caller_name text;
  v_comp_id uuid;
  v_reason text := COALESCE(NULLIF(trim(p_reason), ''), 'عن دوام إضافي');
BEGIN
  IF v_caller IS NULL OR public.is_kiosk_user() THEN
    RAISE EXCEPTION 'غير مصرح: جلسة غير معتمدة';
  END IF;

  SELECT full_name INTO v_caller_name FROM public.profiles WHERE id = v_caller;

  SELECT EXISTS (
    SELECT 1 WHERE public.get_my_admin_role() IN ('developer', 'general', 'biometric', 'attendance_supervisor', 'hr')
    UNION ALL
    SELECT 1 FROM public.profiles emp
      JOIN public.departments d ON d.id = emp.department_id
     WHERE emp.id = p_employee_id
       AND (d.manager_id = v_caller OR d.deputy_manager_id = v_caller)
    UNION ALL
    SELECT 1 WHERE public.get_direct_supervisor_id(p_employee_id) = v_caller
  ) INTO v_is_allowed;

  IF NOT v_is_allowed THEN
    RAISE EXCEPTION 'غير مصرح: منح التعويضية مقتصر على المسؤول المباشر أو مشرف البصمة والإدارة';
  END IF;

  IF p_compensatory_date IS NULL OR p_compensated_work_date IS NULL THEN
    RAISE EXCEPTION 'يرجى تحديد تاريخ التعويضية وتاريخ اليوم المعوّض عنه';
  END IF;

  v_diff := abs(p_compensatory_date - p_compensated_work_date);
  IF v_diff > 30 THEN
    RAISE EXCEPTION 'عذراً، يجب ألا يتجاوز الفرق بين يوم التعويضية واليوم المعوّض عنه 30 يوماً (الفرق الحالي: % يوماً)', v_diff;
  END IF;

  SELECT id, full_name, governorate INTO v_emp FROM public.profiles WHERE id = p_employee_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الموظف غير موجود';
  END IF;

  IF p_request_id IS NOT NULL THEN
    UPDATE public.compensatory_days
       SET compensatory_date = p_compensatory_date,
           compensated_work_date = p_compensated_work_date,
           reason = v_reason,
           status = 'approved',
           granted_by = v_caller,
           updated_at = now()
     WHERE id = p_request_id
       AND employee_id = p_employee_id
    RETURNING id INTO v_comp_id;
  END IF;

  IF v_comp_id IS NULL THEN
    -- إذا وُجد سجل سابق لنفس الموظف ونفس التاريخ نُحدّثه ليكون معتمداً بدلاً من التكرار
    SELECT id INTO v_comp_id
    FROM public.compensatory_days
    WHERE employee_id = p_employee_id
      AND compensatory_date = p_compensatory_date
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_comp_id IS NOT NULL THEN
      UPDATE public.compensatory_days
         SET compensated_work_date = p_compensated_work_date,
             reason = v_reason,
             status = 'approved',
             granted_by = v_caller,
             updated_at = now()
       WHERE id = v_comp_id;
    ELSE
      INSERT INTO public.compensatory_days (
        employee_id, compensatory_date, compensated_work_date, reason,
        status, granted_by, governorate
      ) VALUES (
        p_employee_id, p_compensatory_date, p_compensated_work_date, v_reason,
        'approved', v_caller, COALESCE(v_emp.governorate, 'karbala')
      )
      RETURNING id INTO v_comp_id;
    END IF;
  END IF;

  -- إشعار فوري للموظف بمنح التعويضية
  INSERT INTO public.system_notifications (
    recipient_id, sender_id, type, title, content, is_read, metadata
  ) VALUES (
    p_employee_id,
    v_caller,
    'compensatory_approved',
    '✅ تم منحك يوم تعويضية',
    'قام المسؤول (' || COALESCE(v_caller_name, 'الإدارة') || ') بمنحك يوم تعويضية بتاريخ ' ||
    to_char(p_compensatory_date, 'YYYY-MM-DD') || ' عن دوامك في يوم ' ||
    to_char(p_compensated_work_date, 'YYYY-MM-DD') || ' (' || v_reason || ').',
    false,
    jsonb_build_object(
      'type', 'compensatory_approved',
      'comp_id', v_comp_id,
      'compensatory_date', to_char(p_compensatory_date, 'YYYY-MM-DD'),
      'compensated_work_date', to_char(p_compensated_work_date, 'YYYY-MM-DD'),
      'reason', v_reason
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'id', v_comp_id,
    'message', 'تم اعتماد يوم التعويضية وإشعار الموظف بنجاح'
  );
END;
$function$;

-- 5. دالة الرد على طلب تعويضية (موافق / رفض) من نافذة إشعارات المسؤول المباشر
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
  v_is_allowed boolean := false;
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

  SELECT EXISTS (
    SELECT 1 WHERE public.get_my_admin_role() IN ('developer', 'general', 'biometric', 'attendance_supervisor', 'hr')
    UNION ALL
    SELECT 1 FROM public.profiles emp
      JOIN public.departments d ON d.id = emp.department_id
     WHERE emp.id = v_req.employee_id
       AND (d.manager_id = v_caller OR d.deputy_manager_id = v_caller)
    UNION ALL
    SELECT 1 WHERE public.get_direct_supervisor_id(v_req.employee_id) = v_caller
  ) INTO v_is_allowed;

  IF NOT v_is_allowed THEN
    RAISE EXCEPTION 'غير مصرح: لا تملك صلاحية البت بهذا الطلب';
  END IF;

  SELECT full_name INTO v_caller_name FROM public.profiles WHERE id = v_caller;

  UPDATE public.compensatory_days
     SET status = p_decision,
         granted_by = v_caller,
         updated_at = now()
   WHERE id = p_request_id;

  IF p_decision = 'approved' THEN
    INSERT INTO public.system_notifications (
      recipient_id, sender_id, type, title, content, is_read, metadata
    ) VALUES (
      v_req.employee_id,
      v_caller,
      'compensatory_approved',
      '✅ تمت الموافقة على طلب التعويضية',
      'وافق المسؤول (' || COALESCE(v_caller_name, 'المسؤول المباشر') || ') على طلب التعويضية ليوم ' ||
      to_char(v_req.compensatory_date, 'YYYY-MM-DD') || ' عن يوم ' ||
      to_char(v_req.compensated_work_date, 'YYYY-MM-DD') || '.',
      false,
      jsonb_build_object(
        'type', 'compensatory_approved',
        'comp_id', v_req.id,
        'compensatory_date', to_char(v_req.compensatory_date, 'YYYY-MM-DD'),
        'compensated_work_date', to_char(v_req.compensated_work_date, 'YYYY-MM-DD')
      )
    );
  ELSE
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

GRANT EXECUTE ON FUNCTION public.request_compensatory_day(date, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.grant_compensatory_day(uuid, date, date, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.respond_compensatory_request(uuid, text) TO authenticated;

COMMIT;
