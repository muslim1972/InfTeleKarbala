-- D175: رفع السماحيات نهائياً عن جداول الدوام الخاص (grace_period_minutes = 0) + حفظ القوالب السريعة المخصصة مركزياً
BEGIN;

-- 1. تصفير فترة السماح لجميع جداول الدوام الخاص الحالية (12 جدولاً حالياً كانت على 15 دقيقة)
UPDATE public.work_schedules
SET grace_period_minutes = 0,
    updated_at = now()
WHERE type = 'special'
   OR name LIKE '%دوام خاص%';

-- 2. تحديث دالة حفظ الدوام الخاص لفرض grace_period_minutes = 0 حتمياً عند الإنشاء والتحديث
CREATE OR REPLACE FUNCTION public.save_employee_special_schedule(p_employee_id uuid, p_days jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_name TEXT;
    v_schedule_id UUID;
    v_day JSONB;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    SELECT full_name INTO v_user_name FROM public.profiles WHERE id = p_employee_id;
    IF v_user_name IS NULL THEN
        RAISE EXCEPTION 'الموظف غير موجود';
    END IF;

    -- Find existing special schedule
    SELECT id INTO v_schedule_id
    FROM public.work_schedules
    WHERE employee_id = p_employee_id AND type = 'special'
    LIMIT 1;

    IF v_schedule_id IS NULL THEN
        INSERT INTO public.work_schedules (
            name,
            type,
            is_default,
            grace_period_minutes,
            employee_id,
            created_by
        ) VALUES (
            'دوام خاص - ' || v_user_name,
            'special',
            false,
            0,
            p_employee_id,
            auth.uid()
        ) RETURNING id INTO v_schedule_id;
    ELSE
        UPDATE public.work_schedules
        SET name = 'دوام خاص - ' || v_user_name,
            grace_period_minutes = 0,
            updated_at = now()
        WHERE id = v_schedule_id;

        DELETE FROM public.work_schedule_days WHERE schedule_id = v_schedule_id;
    END IF;

    -- Insert daily hours
    FOR v_day IN SELECT * FROM jsonb_array_elements(p_days)
    LOOP
        INSERT INTO public.work_schedule_days (
            schedule_id,
            day_of_week,
            is_rest_day,
            start_time,
            end_time
        ) VALUES (
            v_schedule_id,
            (v_day->>'day_of_week')::INTEGER,
            COALESCE((v_day->>'is_rest_day')::BOOLEAN, false),
            CASE WHEN COALESCE((v_day->>'is_rest_day')::BOOLEAN, false) THEN NULL ELSE (v_day->>'start_time')::TIME END,
            CASE WHEN COALESCE((v_day->>'is_rest_day')::BOOLEAN, false) THEN NULL ELSE (v_day->>'end_time')::TIME END
        );
    END LOOP;

    -- Link employee profile
    UPDATE public.profiles
    SET work_schedule_id = v_schedule_id
    WHERE id = p_employee_id;

    RETURN jsonb_build_object(
        'success', true,
        'schedule_id', v_schedule_id,
        'message', 'تم حفظ وتثبيت الدوام الخاص للموظف بنجاح (بدون سماحيات)'
    );
END;
$function$;

-- 3. دوال مركزية آمنة لقراءة وحفظ القوالب السريعة للدوام الخاص في app_settings
CREATE OR REPLACE FUNCTION public.get_special_work_presets()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT value FROM public.app_settings WHERE key = 'special_work_hours_presets' LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.save_special_work_presets(p_presets jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_is_allowed boolean := false;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    SELECT (role = 'admin') INTO v_is_allowed
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT COALESCE(v_is_allowed, false) THEN
        RAISE EXCEPTION 'غير مصرح لك بتعديل قوالب الدوام الخاص';
    END IF;

    IF p_presets IS NULL OR jsonb_typeof(p_presets) <> 'array' THEN
        RAISE EXCEPTION 'صيغة القوالب غير صالحة';
    END IF;

    INSERT INTO public.app_settings (key, value, updated_at)
    VALUES ('special_work_hours_presets', p_presets, now())
    ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        updated_at = now();

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.get_special_work_presets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_special_work_presets() TO authenticated;

REVOKE ALL ON FUNCTION public.save_special_work_presets(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_special_work_presets(jsonb) TO authenticated;

COMMIT;
