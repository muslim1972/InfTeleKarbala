-- D156: تصحيح دور حساب خدمة الكيوسك + تحصين RLS ودالة submit_attendance_record_secure (Zero Free Permissions)

-- 1. ضبط دور حساب خدمة الكيوسك الفعلي إلى 'kiosk'
UPDATE public.profiles
SET role = 'kiosk'
WHERE id = '25971357-feec-4e7d-80c8-97f708072310'
  AND role <> 'kiosk';

-- 2. سحب الصلاحيات المجانية غير المستخدمة من الكيوسك على الجداول الحساسة
-- 2.1 إزالة is_kiosk_user() من sec02_profiles_select (الكيوسك يستخدم kiosk_get_employees المشروطة برمز KSK فقط)
DROP POLICY IF EXISTS "sec02_profiles_select" ON public.profiles;
CREATE POLICY "sec02_profiles_select" ON public.profiles
FOR SELECT TO authenticated
USING (
    (id = auth.uid())
    OR (public.get_my_admin_role() = ANY (ARRAY['developer'::text, 'general'::text]))
    OR (
        (public.get_my_admin_role() = ANY (ARRAY['it_supervisor'::text, 'hr'::text, 'finance'::text, 'media'::text, 'biometric'::text, 'hr_supervisor'::text, 'attendance_supervisor'::text]))
        AND (governorate = public.get_my_governorate())
    )
);

-- 2.2 حذف قراءة جدول الإجازات من الكيوسك (لا يستخدمها الكيوسك مطلقاً)
DROP POLICY IF EXISTS "kiosk_read_leave_requests" ON public.leave_requests;

-- 2.3 تقييد قراءة الكيوسك لسجلات الحضور بيوم اليوم فقط (توقيت بغداد) لمنع سحب السجلات التاريخية
DROP POLICY IF EXISTS "kiosk_read_attendance" ON public.attendance_records;
CREATE POLICY "kiosk_read_attendance" ON public.attendance_records
FOR SELECT TO authenticated
USING (
    public.is_kiosk_user()
    AND (created_at AT TIME ZONE 'Asia/Baghdad')::date = (clock_timestamp() AT TIME ZONE 'Asia/Baghdad')::date
);

-- 3. تحصين submit_attendance_record_secure: إسقاط التوقيع القديم وإنشاء التوقيع المحصّن بـ p_kiosk_code
DROP FUNCTION IF EXISTS public.submit_attendance_record_secure(uuid, uuid, jsonb);

CREATE OR REPLACE FUNCTION public.submit_attendance_record_secure(
    p_employee_id uuid,
    p_record_id uuid DEFAULT NULL::uuid,
    p_updates jsonb DEFAULT '{}'::jsonb,
    p_kiosk_code text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id UUID;
    v_is_privileged BOOLEAN := false;
    v_is_kiosk BOOLEAN := false;
    v_device_gov TEXT;
    v_emp_gov TEXT;
    v_emp_role TEXT;
    v_result JSONB;
    v_existing_record RECORD;
    v_now TIMESTAMPTZ := clock_timestamp();
    v_today_baghdad DATE := (clock_timestamp() AT TIME ZONE 'Asia/Baghdad')::date;
    v_raw_punches JSONB;
    v_last_punch JSONB;
    v_punch_count INT;
    v_client_time TIMESTAMPTZ;
    v_time_drift_seconds NUMERIC;
    v_security_note TEXT := '';
    v_sanitized_updates JSONB := p_updates;
    v_now_utc_str TEXT := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
    v_caller_id := auth.uid();

    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول (Authentication required)';
    END IF;

    -- التحقق من صلاحيات المشرف أو المدير
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id
        AND (
            role IN ('admin', 'hr_manager')
            OR admin_role IN ('general', 'developer')
        )
    ) INTO v_is_privileged;

    -- التحقق من حساب خدمة الكيوسك
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id AND role = 'kiosk'
    ) INTO v_is_kiosk;

    -- الموظف العادي يعدل ويسجل لنفسه فقط
    IF NOT v_is_privileged AND NOT v_is_kiosk AND v_caller_id <> p_employee_id THEN
        RAISE EXCEPTION 'غير مصرح: لا يمكنك تعديل أو تسجيل حضور لموظف آخر';
    END IF;

    -- تحصين إضافي صارم لجلسة الكيوسك: يشترط رمز طرفية فعّال وتطابق المحافظة/الموظف
    IF v_is_kiosk AND NOT v_is_privileged THEN
        IF p_kiosk_code IS NULL OR NOT public.kiosk_device_check(p_kiosk_code) THEN
            RAISE EXCEPTION 'غير مصرح: رمز طرفية البصمة غير صالح أو موقوف';
        END IF;

        SELECT governorate INTO v_device_gov
        FROM public.kiosk_devices
        WHERE activation_code = trim(upper(p_kiosk_code)) AND is_active = true
        LIMIT 1;

        SELECT governorate, COALESCE(role, 'employee')
        INTO v_emp_gov, v_emp_role
        FROM public.profiles
        WHERE id = p_employee_id;

        IF NOT FOUND OR v_emp_role IN ('visitor', 'kiosk') THEN
            RAISE EXCEPTION 'غير مصرح: الموظف غير موجود أو غير مخول للبصمة';
        END IF;

        IF v_device_gov IS NOT NULL AND v_emp_gov IS NOT NULL AND v_device_gov <> v_emp_gov THEN
            RAISE EXCEPTION 'غير مصرح: الموظف لا ينتمي إلى محافظة هذه الطرفية';
        END IF;
    END IF;

    -- ====================================================================
    -- فرض قيود توقيت السيرفر للموظفين العاديين وجلسات الكيوسك
    -- ====================================================================
    IF NOT v_is_privileged OR v_is_kiosk THEN
        -- التأكد من أن السجل القائم يخص تاريخ اليوم ويخص نفس الموظف
        IF p_record_id IS NOT NULL THEN
            SELECT * INTO v_existing_record
            FROM public.attendance_records
            WHERE id = p_record_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'سجل الحضور غير موجود';
            END IF;
            IF v_existing_record.employee_id <> p_employee_id THEN
                RAISE EXCEPTION 'غير مصرح: تضارب في معرّف الموظف';
            END IF;
            IF NOT v_is_kiosk AND v_existing_record.employee_id <> v_caller_id THEN
                RAISE EXCEPTION 'غير مصرح: هذا السجل لا يخصك';
            END IF;
            IF (v_existing_record.created_at AT TIME ZONE 'Asia/Baghdad')::date <> v_today_baghdad THEN
                RAISE EXCEPTION 'غير مصرح: لا يمكن تعديل أو إضافة بصمات ليوم سابق أو لاحق';
            END IF;
        END IF;

        -- فحص مصفوفة البصمات وضبط وقت البصمة الأخيرة تلقائياً لوقت السيرفر
        IF v_sanitized_updates ? 'raw_punches' AND jsonb_typeof(v_sanitized_updates->'raw_punches') = 'array' THEN
            v_raw_punches := v_sanitized_updates->'raw_punches';
            v_punch_count := jsonb_array_length(v_raw_punches);
            IF v_punch_count > 0 THEN
                v_last_punch := v_raw_punches->(v_punch_count - 1);
                IF v_last_punch ? 'time' THEN
                    BEGIN
                        v_client_time := (v_last_punch->>'time')::timestamptz;
                        v_time_drift_seconds := abs(EXTRACT(EPOCH FROM (v_client_time - v_now)));
                        IF v_time_drift_seconds >= 90 THEN
                            v_security_note := ' [رصد اختلاف ساعة الجهاز بمقدار ' || round(v_time_drift_seconds) || ' ثانية - اعتُمد توقيت السيرفر الرسمي]';
                        END IF;
                    EXCEPTION WHEN OTHERS THEN
                        v_security_note := ' [صيغة توقيت غير صالحة - اعتُمد توقيت السيرفر الرسمي]';
                    END;
                END IF;
                v_last_punch := jsonb_set(v_last_punch, '{time}', to_jsonb(v_now_utc_str));
                v_raw_punches := jsonb_set(v_raw_punches, ARRAY[(v_punch_count - 1)::text], v_last_punch);
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{raw_punches}', v_raw_punches);
            END IF;
        END IF;

        -- للسجل الجديد (تسجيل حضور)، فرض وقت السيرفر كـ check_in
        IF p_record_id IS NULL THEN
            IF v_sanitized_updates ? 'check_in' AND v_sanitized_updates->>'check_in' IS NOT NULL THEN
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{check_in}', to_jsonb(v_now_utc_str));
            END IF;
        ELSE
            IF v_sanitized_updates ? 'check_out' AND v_sanitized_updates->>'check_out' IS NOT NULL THEN
                IF v_existing_record.check_out IS NULL OR (v_sanitized_updates->>'check_out')::timestamptz <> v_existing_record.check_out THEN
                    v_sanitized_updates := jsonb_set(v_sanitized_updates, '{check_out}', to_jsonb(v_now_utc_str));
                END IF;
            END IF;
            IF v_sanitized_updates ? 'time_leave_out' AND v_sanitized_updates->>'time_leave_out' IS NOT NULL THEN
                IF v_existing_record.time_leave_out IS NULL THEN
                    v_sanitized_updates := jsonb_set(v_sanitized_updates, '{time_leave_out}', to_jsonb(v_now_utc_str));
                END IF;
            END IF;
            IF v_sanitized_updates ? 'time_leave_return' AND v_sanitized_updates->>'time_leave_return' IS NOT NULL THEN
                IF v_existing_record.time_leave_return IS NULL THEN
                    v_sanitized_updates := jsonb_set(v_sanitized_updates, '{time_leave_return}', to_jsonb(v_now_utc_str));
                END IF;
            END IF;
        END IF;

        IF v_security_note <> '' THEN
            IF v_sanitized_updates ? 'notes' AND v_sanitized_updates->>'notes' IS NOT NULL THEN
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{notes}', to_jsonb(v_sanitized_updates->>'notes' || v_security_note));
            ELSE
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{notes}', to_jsonb(v_security_note));
            END IF;
        END IF;
    END IF;

    -- ====================================================================
    -- تنفيذ التحديث أو الإدراج في جدول الحضور
    -- ====================================================================
    IF p_record_id IS NOT NULL THEN
        UPDATE public.attendance_records
        SET
            check_in = CASE WHEN v_sanitized_updates ? 'check_in' THEN (v_sanitized_updates->>'check_in')::timestamptz ELSE check_in END,
            check_out = CASE WHEN v_sanitized_updates ? 'check_out' THEN (v_sanitized_updates->>'check_out')::timestamptz ELSE check_out END,
            check_in_location = CASE WHEN v_sanitized_updates ? 'check_in_location' THEN v_sanitized_updates->>'check_in_location' ELSE check_in_location END,
            check_out_location = CASE WHEN v_sanitized_updates ? 'check_out_location' THEN v_sanitized_updates->>'check_out_location' ELSE check_out_location END,
            check_in_verified_by_biometric = CASE WHEN v_sanitized_updates ? 'check_in_verified_by_biometric' THEN (v_sanitized_updates->>'check_in_verified_by_biometric')::boolean ELSE check_in_verified_by_biometric END,
            check_out_verified_by_biometric = CASE WHEN v_sanitized_updates ? 'check_out_verified_by_biometric' THEN (v_sanitized_updates->>'check_out_verified_by_biometric')::boolean ELSE check_out_verified_by_biometric END,
            check_in_device_id = CASE WHEN v_sanitized_updates ? 'check_in_device_id' THEN v_sanitized_updates->>'check_in_device_id' ELSE check_in_device_id END,
            check_out_device_id = CASE WHEN v_sanitized_updates ? 'check_out_device_id' THEN v_sanitized_updates->>'check_out_device_id' ELSE check_out_device_id END,
            check_in_snapshot_url = CASE WHEN v_sanitized_updates ? 'check_in_snapshot_url' THEN v_sanitized_updates->>'check_in_snapshot_url' ELSE check_in_snapshot_url END,
            check_out_snapshot_url = CASE WHEN v_sanitized_updates ? 'check_out_snapshot_url' THEN v_sanitized_updates->>'check_out_snapshot_url' ELSE check_out_snapshot_url END,
            time_leave_out = CASE WHEN v_sanitized_updates ? 'time_leave_out' THEN (v_sanitized_updates->>'time_leave_out')::timestamptz ELSE time_leave_out END,
            time_leave_return = CASE WHEN v_sanitized_updates ? 'time_leave_return' THEN (v_sanitized_updates->>'time_leave_return')::timestamptz ELSE time_leave_return END,
            time_leave_out_2 = CASE WHEN v_sanitized_updates ? 'time_leave_out_2' THEN (v_sanitized_updates->>'time_leave_out_2')::timestamptz ELSE time_leave_out_2 END,
            time_leave_return_2 = CASE WHEN v_sanitized_updates ? 'time_leave_return_2' THEN (v_sanitized_updates->>'time_leave_return_2')::timestamptz ELSE time_leave_return_2 END,
            check_out_is_virtual = CASE WHEN v_sanitized_updates ? 'check_out_is_virtual' THEN (v_sanitized_updates->>'check_out_is_virtual')::boolean ELSE check_out_is_virtual END,
            check_out_virtual_reason = CASE WHEN v_sanitized_updates ? 'check_out_virtual_reason' THEN v_sanitized_updates->>'check_out_virtual_reason' ELSE check_out_virtual_reason END,
            notes = CASE WHEN v_sanitized_updates ? 'notes' THEN v_sanitized_updates->>'notes' ELSE notes END,
            admin_notes = CASE WHEN v_sanitized_updates ? 'admin_notes' THEN v_sanitized_updates->>'admin_notes' ELSE admin_notes END,
            status = CASE WHEN v_sanitized_updates ? 'status' THEN v_sanitized_updates->>'status' ELSE status END,
            is_device_pending = CASE WHEN v_sanitized_updates ? 'is_device_pending' THEN (v_sanitized_updates->>'is_device_pending')::boolean ELSE is_device_pending END,
            raw_punches = CASE WHEN v_sanitized_updates ? 'raw_punches' THEN v_sanitized_updates->'raw_punches' ELSE raw_punches END,
            overtime_minutes = CASE WHEN v_sanitized_updates ? 'overtime_minutes' THEN (v_sanitized_updates->>'overtime_minutes')::integer ELSE overtime_minutes END,
            updated_at = v_now
        WHERE id = p_record_id
        RETURNING to_jsonb(attendance_records.*) INTO v_result;
    ELSE
        INSERT INTO public.attendance_records (
            employee_id, department_id, work_schedule_id,
            check_in, check_out, check_in_location, check_out_location,
            check_in_verified_by_biometric, check_out_verified_by_biometric,
            check_in_device_id, check_out_device_id,
            check_in_snapshot_url, check_out_snapshot_url,
            time_leave_out, time_leave_return, time_leave_out_2, time_leave_return_2,
            notes, status, is_device_pending, raw_punches, overtime_minutes,
            created_at, updated_at
        ) VALUES (
            p_employee_id,
            NULLIF(v_sanitized_updates->>'department_id', '')::uuid,
            NULLIF(v_sanitized_updates->>'work_schedule_id', '')::uuid,
            (v_sanitized_updates->>'check_in')::timestamptz,
            (v_sanitized_updates->>'check_out')::timestamptz,
            v_sanitized_updates->>'check_in_location',
            v_sanitized_updates->>'check_out_location',
            COALESCE((v_sanitized_updates->>'check_in_verified_by_biometric')::boolean, false),
            COALESCE((v_sanitized_updates->>'check_out_verified_by_biometric')::boolean, false),
            v_sanitized_updates->>'check_in_device_id',
            v_sanitized_updates->>'check_out_device_id',
            v_sanitized_updates->>'check_in_snapshot_url',
            v_sanitized_updates->>'check_out_snapshot_url',
            (v_sanitized_updates->>'time_leave_out')::timestamptz,
            (v_sanitized_updates->>'time_leave_return')::timestamptz,
            (v_sanitized_updates->>'time_leave_out_2')::timestamptz,
            (v_sanitized_updates->>'time_leave_return_2')::timestamptz,
            v_sanitized_updates->>'notes',
            COALESCE(v_sanitized_updates->>'status', 'present'),
            COALESCE((v_sanitized_updates->>'is_device_pending')::boolean, false),
            COALESCE(v_sanitized_updates->'raw_punches', '[]'::jsonb),
            COALESCE((v_sanitized_updates->>'overtime_minutes')::integer, 0),
            v_now,
            v_now
        )
        RETURNING to_jsonb(attendance_records.*) INTO v_result;
    END IF;
    RETURN v_result;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.submit_attendance_record_secure(uuid, uuid, jsonb, text) TO authenticated;
REVOKE ALL ON FUNCTION public.submit_attendance_record_secure(uuid, uuid, jsonb, text) FROM anon;
