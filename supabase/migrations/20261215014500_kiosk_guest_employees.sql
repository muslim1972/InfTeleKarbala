-- D215: Temporary/Guest Employee Authorization on Kiosk Terminals (Zero-Trust Architecture)
-- Allows authorized Kiosk supervisors (AAL2-enforced) to assign same-governorate employees as guests
-- on a specific Kiosk device without altering their primary department or mobile geofence location,
-- while enforcing strict server-side location/guest binding on Kiosk punches.

BEGIN;

-- 1. Isolated Guest Mapping Table (No direct REST access; accessed strictly via sovereign RPCs)
CREATE TABLE IF NOT EXISTS public.kiosk_device_guests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id uuid NOT NULL REFERENCES public.kiosk_devices(id) ON DELETE CASCADE,
    employee_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    added_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT kiosk_device_guests_unique UNIQUE (device_id, employee_id)
);

CREATE INDEX IF NOT EXISTS idx_kiosk_device_guests_device ON public.kiosk_device_guests(device_id);
CREATE INDEX IF NOT EXISTS idx_kiosk_device_guests_employee ON public.kiosk_device_guests(employee_id);

ALTER TABLE public.kiosk_device_guests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kiosk_device_guests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kiosk_device_guests FROM PUBLIC, anon, authenticated;

-- 2. Search same-governorate employee candidates for Kiosk guest assignment (Minimal fields, no PII/face leak)
CREATE OR REPLACE FUNCTION public.admin_search_kiosk_guest_candidates(
    p_device_id uuid,
    p_query text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id uuid := auth.uid();
    v_caller_role text;
    v_caller_admin_role text;
    v_caller_gov text;
    v_has_kiosk boolean := false;
    v_device_gov text;
    v_clean_q text := trim(COALESCE(p_query, ''));
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), COALESCE(admin_role, ''), governorate, COALESCE(has_kiosk_access, false)
    INTO v_caller_role, v_caller_admin_role, v_caller_gov, v_has_kiosk
    FROM public.profiles
    WHERE id = v_caller_id;

    IF v_caller_role IN ('kiosk', 'visitor')
       OR NOT (v_caller_admin_role IN ('developer', 'general', 'biometric', 'it_supervisor') OR v_has_kiosk) THEN
        RAISE EXCEPTION 'غير مصرح لك بإدارة ضيوف طرفيات البصمة' USING ERRCODE = '42501';
    END IF;

    SELECT governorate INTO v_device_gov
    FROM public.kiosk_devices
    WHERE id = p_device_id;

    IF v_device_gov IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطرفية غير موجودة');
    END IF;

    IF v_caller_admin_role NOT IN ('developer', 'it_supervisor') AND v_device_gov IS DISTINCT FROM v_caller_gov THEN
        RAISE EXCEPTION 'غير مصرح لك بإدارة طرفية خارج محافظتك' USING ERRCODE = '42501';
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'candidates', COALESCE((
            SELECT jsonb_agg(row_obj)
            FROM (
                SELECT jsonb_build_object(
                    'id', p.id,
                    'full_name', p.full_name,
                    'job_number', COALESCE(p.job_number, ''),
                    'dept_text', COALESCE(NULLIF(p.dept_text, ''), d.name, 'غير محدد'),
                    'has_face', (p.face_descriptor IS NOT NULL)
                ) AS row_obj
                FROM public.profiles p
                LEFT JOIN public.departments d ON d.id = p.department_id
                WHERE p.governorate = v_device_gov
                  AND COALESCE(p.role, 'user') NOT IN ('kiosk', 'visitor')
                  AND COALESCE(p.is_retired, false) = false
                  AND NOT EXISTS (
                      SELECT 1 FROM public.kiosk_device_guests kg
                      WHERE kg.device_id = p_device_id AND kg.employee_id = p.id
                  )
                  AND (
                      v_clean_q = ''
                      OR p.full_name ILIKE '%' || v_clean_q || '%'
                      OR COALESCE(p.job_number, '') ILIKE '%' || v_clean_q || '%'
                  )
                ORDER BY p.full_name ASC
                LIMIT 15
            ) sub
        ), '[]'::jsonb)
    );
END;
$function$;

-- 3. Add a guest employee to a Kiosk terminal
CREATE OR REPLACE FUNCTION public.admin_add_kiosk_guest(
    p_device_id uuid,
    p_employee_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id uuid := auth.uid();
    v_caller_role text;
    v_caller_admin_role text;
    v_caller_gov text;
    v_has_kiosk boolean := false;
    v_device_gov text;
    v_emp_gov text;
    v_emp_role text;
    v_emp_retired boolean;
    v_emp_name text;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), COALESCE(admin_role, ''), governorate, COALESCE(has_kiosk_access, false)
    INTO v_caller_role, v_caller_admin_role, v_caller_gov, v_has_kiosk
    FROM public.profiles
    WHERE id = v_caller_id;

    IF v_caller_role IN ('kiosk', 'visitor')
       OR NOT (v_caller_admin_role IN ('developer', 'general', 'biometric', 'it_supervisor') OR v_has_kiosk) THEN
        RAISE EXCEPTION 'غير مصرح لك بإدارة ضيوف طرفيات البصمة' USING ERRCODE = '42501';
    END IF;

    IF p_device_id IS NULL OR p_employee_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'معرّف الطرفية والموظف مطلوبان');
    END IF;

    SELECT governorate INTO v_device_gov
    FROM public.kiosk_devices
    WHERE id = p_device_id;

    IF v_device_gov IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطرفية غير موجودة');
    END IF;

    IF v_caller_admin_role NOT IN ('developer', 'it_supervisor') AND v_device_gov IS DISTINCT FROM v_caller_gov THEN
        RAISE EXCEPTION 'غير مصرح لك بإدارة طرفية خارج محافظتك' USING ERRCODE = '42501';
    END IF;

    SELECT governorate, COALESCE(role, 'user'), COALESCE(is_retired, false), full_name
    INTO v_emp_gov, v_emp_role, v_emp_retired, v_emp_name
    FROM public.profiles
    WHERE id = p_employee_id;

    IF NOT FOUND OR v_emp_role IN ('kiosk', 'visitor') OR v_emp_retired THEN
        RETURN jsonb_build_object('success', false, 'message', 'الموظف غير موجود أو غير مؤهل للبصمة');
    END IF;

    IF v_emp_gov IS DISTINCT FROM v_device_gov THEN
        RAISE EXCEPTION 'لا يمكن إضافة موظف من محافظة أخرى كضيف على هذه الطرفية' USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.kiosk_device_guests (device_id, employee_id, added_by)
    VALUES (p_device_id, p_employee_id, v_caller_id)
    ON CONFLICT (device_id, employee_id) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'تمت إضافة «' || COALESCE(v_emp_name, '') || '» كضيف مصرح له بالبصمة على الطرفية'
    );
END;
$function$;

-- 4. Remove a guest employee from a Kiosk terminal
CREATE OR REPLACE FUNCTION public.admin_remove_kiosk_guest(
    p_device_id uuid,
    p_employee_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id uuid := auth.uid();
    v_caller_role text;
    v_caller_admin_role text;
    v_caller_gov text;
    v_has_kiosk boolean := false;
    v_device_gov text;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), COALESCE(admin_role, ''), governorate, COALESCE(has_kiosk_access, false)
    INTO v_caller_role, v_caller_admin_role, v_caller_gov, v_has_kiosk
    FROM public.profiles
    WHERE id = v_caller_id;

    IF v_caller_role IN ('kiosk', 'visitor')
       OR NOT (v_caller_admin_role IN ('developer', 'general', 'biometric', 'it_supervisor') OR v_has_kiosk) THEN
        RAISE EXCEPTION 'غير مصرح لك بإدارة ضيوف طرفيات البصمة' USING ERRCODE = '42501';
    END IF;

    SELECT governorate INTO v_device_gov
    FROM public.kiosk_devices
    WHERE id = p_device_id;

    IF v_device_gov IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطرفية غير موجودة');
    END IF;

    IF v_caller_admin_role NOT IN ('developer', 'it_supervisor') AND v_device_gov IS DISTINCT FROM v_caller_gov THEN
        RAISE EXCEPTION 'غير مصرح لك بإدارة طرفية خارج محافظتك' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.kiosk_device_guests
    WHERE device_id = p_device_id AND employee_id = p_employee_id;

    RETURN jsonb_build_object('success', true, 'message', 'تمت إزالة الضيف من الطرفية');
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_search_kiosk_guest_candidates(uuid, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_search_kiosk_guest_candidates(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_add_kiosk_guest(uuid, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_add_kiosk_guest(uuid, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_remove_kiosk_guest(uuid, uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_remove_kiosk_guest(uuid, uuid) TO authenticated;

-- 5. Update admin_list_kiosk_devices to include guests list and enforce AAL2 + strict governorate scope
CREATE OR REPLACE FUNCTION public.admin_list_kiosk_devices()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id uuid := auth.uid();
    v_caller_role text;
    v_caller_admin_role text;
    v_caller_gov text;
    v_has_kiosk boolean := false;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_caller_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك');
    END IF;

    SELECT COALESCE(role, ''), COALESCE(admin_role, ''), governorate, COALESCE(has_kiosk_access, false)
    INTO v_caller_role, v_caller_admin_role, v_caller_gov, v_has_kiosk
    FROM public.profiles
    WHERE id = v_caller_id;

    IF v_caller_role IN ('kiosk', 'visitor') OR NOT (
        public.is_privileged_user()
        OR v_has_kiosk
        OR v_caller_admin_role IN ('developer', 'general', 'biometric', 'it_supervisor')
    ) THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك');
    END IF;

    RETURN jsonb_build_object('success', true, 'devices', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'id', k.id,
            'name', k.name,
            'activation_code', k.activation_code,
            'governorate', k.governorate,
            'locations', COALESCE((
                SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'latitude', w.latitude, 'longitude', w.longitude) ORDER BY w.name)
                FROM public.kiosk_device_locations kl
                JOIN public.work_locations w ON w.id = kl.work_location_id
                WHERE kl.device_id = k.id
            ), '[]'::jsonb),
            'guests', COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id', kg.id,
                    'employee_id', p.id,
                    'full_name', p.full_name,
                    'job_number', COALESCE(p.job_number, ''),
                    'has_face', (p.face_descriptor IS NOT NULL)
                ) ORDER BY p.full_name)
                FROM public.kiosk_device_guests kg
                JOIN public.profiles p ON p.id = kg.employee_id
                WHERE kg.device_id = k.id
            ), '[]'::jsonb),
            'is_active', k.is_active,
            'last_seen_at', k.last_seen_at,
            'activated_at', k.activated_at,
            'activated_by_supervisor_name', (SELECT full_name FROM public.profiles WHERE id = k.activated_by_supervisor_id),
            'created_at', k.created_at
        ) ORDER BY k.created_at DESC)
        FROM public.kiosk_devices k
        WHERE k.governorate = v_caller_gov OR v_caller_admin_role IN ('developer', 'it_supervisor')
    ), '[]'::jsonb));
END;
$function$;

-- 6. Update kiosk_get_employees to grant device guest binding without altering employee home location
CREATE OR REPLACE FUNCTION public.kiosk_get_employees(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_clean_code text := trim(upper(p_code));
    v_device public.kiosk_devices%ROWTYPE;
    v_eff record;
    v_caller_id uuid := auth.uid();
    v_caller_allowed boolean := false;
BEGIN
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id
          AND (
              role = 'kiosk'
              OR admin_role IN ('developer', 'general', 'biometric')
              OR has_kiosk_access = true
          )
    ) INTO v_caller_allowed;

    IF NOT v_caller_allowed THEN
        RAISE EXCEPTION 'غير مصرح لك بالوصول إلى بيانات البصمة البيومترية للكيوسك' USING ERRCODE = '42501';
    END IF;

    IF NOT public.kiosk_device_check(v_clean_code) THEN
        RETURN jsonb_build_object('success', false, 'message', 'رمز التفعيل غير صالح أو الجهاز موقوف');
    END IF;

    SELECT * INTO v_device FROM public.kiosk_devices WHERE activation_code = v_clean_code;
    IF v_device.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'الجهاز غير موجود');
    END IF;

    UPDATE public.kiosk_devices SET last_seen_at = now() WHERE id = v_device.id;

    SELECT * INTO v_eff
    FROM public.get_effective_work_hours((clock_timestamp() AT TIME ZONE 'Asia/Baghdad')::date, v_device.governorate);

    RETURN jsonb_build_object(
        'success', true,
        'device_governorate', v_device.governorate,
        'device_name', v_device.name,
        'employees', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', p.id,
                'full_name', p.full_name,
                'job_number', p.job_number,
                'governorate', p.governorate,
                'department_id', p.department_id,
                'department_name', COALESCE(d.name, 'غير محدد'),
                'dept_text', COALESCE(NULLIF(p.dept_text, ''), d.name, 'غير محدد'),
                'section_text', COALESCE(NULLIF(p.section_text, ''), (
                    CASE WHEN d.level = 4 THEN d.name ELSE '' END
                )),
                'unit_text', COALESCE(p.unit_text, ''),
                'schedule_name', ws.name,
                'today_start', CASE
                    WHEN v_eff.id IS NOT NULL AND COALESCE(ws.type, '') <> 'special' THEN
                        CASE
                            WHEN COALESCE(wsd.is_morning, false) AND COALESCE(wsd.is_night, false) THEN v_eff.morning_start
                            WHEN COALESCE(wsd.is_night, false) THEN v_eff.night_start
                            WHEN COALESCE(wsd.is_evening, false) THEN v_eff.evening_start
                            ELSE v_eff.morning_start
                        END
                    ELSE wsd.start_time
                END,
                'today_end', CASE
                    WHEN v_eff.id IS NOT NULL AND COALESCE(ws.type, '') <> 'special' THEN
                        CASE
                            WHEN COALESCE(wsd.is_night, false) THEN v_eff.night_end
                            WHEN COALESCE(wsd.is_evening, false) THEN v_eff.evening_end
                            ELSE v_eff.morning_end
                        END
                    ELSE wsd.end_time
                END,
                'today_rest', COALESCE(wsd.is_rest_day, true),
                'today_is_evening', COALESCE(wsd.is_evening, false),
                'today_is_night', COALESCE(wsd.is_night, false),
                'face_descriptor', p.face_descriptor,
                'is_device_guest', EXISTS (
                    SELECT 1 FROM public.kiosk_device_guests kg
                    WHERE kg.device_id = v_device.id AND kg.employee_id = p.id
                ),
                'assigned_location_ids', COALESCE((
                    WITH RECURSIVE managed_depts AS (
                        SELECT dept.id, dept.parent_id
                        FROM public.departments dept
                        WHERE dept.manager_id = p.id OR dept.deputy_manager_id = p.id
                        UNION ALL
                        SELECT c.id, c.parent_id
                        FROM public.departments c
                        JOIN managed_depts md ON c.parent_id = md.id
                    ),
                    all_authorized_depts AS (
                        SELECT id FROM managed_depts
                        UNION
                        SELECT parent_id AS id FROM managed_depts WHERE parent_id IS NOT NULL
                    ),
                    all_locs AS (
                        SELECT wle.location_id
                        FROM public.work_location_employees wle
                        WHERE wle.employee_id = p.id
                        UNION
                        SELECT wl.id AS location_id
                        FROM public.work_locations wl
                        WHERE wl.department_id IN (SELECT id FROM all_authorized_depts)
                          AND wl.is_active = true
                        UNION
                        SELECT kl.work_location_id AS location_id
                        FROM public.kiosk_device_locations kl
                        WHERE kl.device_id = v_device.id
                          AND EXISTS (
                              SELECT 1 FROM public.kiosk_device_guests kg
                              WHERE kg.device_id = v_device.id AND kg.employee_id = p.id
                          )
                    )
                    SELECT jsonb_agg(DISTINCT location_id)
                    FROM all_locs
                    WHERE location_id IS NOT NULL
                ), '[]'::jsonb)
            ))
            FROM public.profiles p
            LEFT JOIN public.departments d ON d.id = p.department_id
            LEFT JOIN public.work_schedules ws ON ws.id = p.work_schedule_id
            LEFT JOIN public.work_schedule_days wsd
                   ON wsd.schedule_id = p.work_schedule_id
                  AND wsd.day_of_week = (EXTRACT(DOW FROM (clock_timestamp() AT TIME ZONE 'Asia/Baghdad'))::int)
            WHERE p.face_descriptor IS NOT NULL
              AND COALESCE(p.role, 'employee') NOT IN ('visitor', 'kiosk')
              AND p.governorate = v_device.governorate
        ), '[]'::jsonb)
    );
END;
$function$;

-- 7. Enforce server-side Kiosk location OR guest binding in submit_attendance_record_secure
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
    v_caller_role TEXT;
    v_is_privileged BOOLEAN := false;
    v_is_kiosk BOOLEAN := false;
    v_is_self_employee BOOLEAN := false;
    v_device_id UUID;
    v_device_gov TEXT;
    v_kiosk_bound BOOLEAN := false;
    v_emp_gov TEXT;
    v_emp_role TEXT;
    v_emp_dept_id UUID;
    v_emp_schedule_id UUID;
    v_emp_admin_status TEXT;
    v_emp_detach_date DATE;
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
    v_sanitized_updates JSONB := COALESCE(p_updates, '{}'::jsonb);
    v_now_utc_str TEXT := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    v_allowed_status TEXT;
BEGIN
    v_caller_id := auth.uid();

    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول (Authentication required)' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, '') INTO v_caller_role
    FROM public.profiles
    WHERE id = v_caller_id;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id
        AND COALESCE(role, '') NOT IN ('kiosk', 'visitor')
        AND (
            role IN ('admin', 'hr_manager')
            OR admin_role IN ('general', 'developer', 'attendance_supervisor', 'biometric')
        )
    ) INTO v_is_privileged;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id AND role = 'kiosk'
    ) INTO v_is_kiosk;

    v_is_self_employee := (v_caller_id = p_employee_id AND COALESCE(v_caller_role, '') NOT IN ('kiosk', 'visitor'));

    -- Allow privileged admin, validated Kiosk, or authenticated employee punching for THEMSELVES only
    IF NOT v_is_privileged AND NOT v_is_kiosk AND NOT v_is_self_employee THEN
        RAISE EXCEPTION 'غير مصرح: لا يمكنك تسجيل بصمة لموظف آخر' USING ERRCODE = '42501';
    END IF;

    SELECT governorate, COALESCE(role, 'employee'), department_id, work_schedule_id, administrative_status, admin_status_detachment_date
    INTO v_emp_gov, v_emp_role, v_emp_dept_id, v_emp_schedule_id, v_emp_admin_status, v_emp_detach_date
    FROM public.profiles
    WHERE id = p_employee_id;

    IF NOT FOUND OR v_emp_role IN ('visitor', 'kiosk') THEN
        RAISE EXCEPTION 'غير مصرح: الموظف غير موجود أو غير مخول للبصمة' USING ERRCODE = '42501';
    END IF;

    IF public.is_employee_detached(v_emp_admin_status, v_emp_detach_date, v_today_baghdad) THEN
        RAISE EXCEPTION 'غير مصرح: هذا الحساب في حالة (منسب / مجاز 5 سنوات / إجازة معيل) ولا يُطالب بتسجيل البصمة اعتباراً من تاريخ الانفكاك';
    END IF;

    -- Strict Kiosk validation (device active + same governorate + location OR guest binding)
    IF v_is_kiosk AND NOT v_is_privileged THEN
        IF p_kiosk_code IS NULL OR NOT public.kiosk_device_check(p_kiosk_code) THEN
            RAISE EXCEPTION 'غير مصرح: رمز طرفية البصمة غير صالح أو موقوف' USING ERRCODE = '42501';
        END IF;

        SELECT id, governorate INTO v_device_id, v_device_gov
        FROM public.kiosk_devices
        WHERE activation_code = trim(upper(p_kiosk_code)) AND is_active = true
        LIMIT 1;

        IF v_device_gov IS NOT NULL AND v_emp_gov IS NOT NULL AND v_device_gov <> v_emp_gov THEN
            RAISE EXCEPTION 'غير مصرح: الموظف لا ينتمي إلى محافظة هذه الطرفية' USING ERRCODE = '42501';
        END IF;

        -- Server-side check: employee must either belong to one of this Kiosk's work_locations OR be an explicit guest on this Kiosk
        WITH RECURSIVE managed_depts AS (
            SELECT dept.id, dept.parent_id
            FROM public.departments dept
            WHERE dept.manager_id = p_employee_id OR dept.deputy_manager_id = p_employee_id
            UNION ALL
            SELECT c.id, c.parent_id
            FROM public.departments c
            JOIN managed_depts md ON c.parent_id = md.id
        ),
        all_authorized_depts AS (
            SELECT id FROM managed_depts
            UNION
            SELECT parent_id AS id FROM managed_depts WHERE parent_id IS NOT NULL
        ),
        emp_locs AS (
            SELECT wle.location_id
            FROM public.work_location_employees wle
            WHERE wle.employee_id = p_employee_id
            UNION
            SELECT wl.id AS location_id
            FROM public.work_locations wl
            WHERE wl.department_id IN (SELECT id FROM all_authorized_depts)
              AND wl.is_active = true
        )
        SELECT (
            EXISTS (
                SELECT 1 FROM public.kiosk_device_guests kg
                WHERE kg.device_id = v_device_id AND kg.employee_id = p_employee_id
            )
            OR EXISTS (
                SELECT 1 FROM public.kiosk_device_locations kl
                JOIN emp_locs el ON el.location_id = kl.work_location_id
                WHERE kl.device_id = v_device_id
            )
        ) INTO v_kiosk_bound;

        IF NOT COALESCE(v_kiosk_bound, false) THEN
            RAISE EXCEPTION 'غير مصرح: أنت خارج مقر عملك الرسمي المصرح به وغير مضاف كضيف على هذه الطرفية' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF NOT v_is_privileged THEN
        -- Strip mass-assignable privileged fields (C20)
        v_sanitized_updates := v_sanitized_updates
            - 'department_id'
            - 'work_schedule_id'
            - 'admin_notes'
            - 'overtime_minutes'
            - 'check_out_is_virtual'
            - 'check_out_virtual_reason';

        -- Restrict status values for non-privileged calls
        v_allowed_status := COALESCE(v_sanitized_updates->>'status', 'present');
        IF v_allowed_status NOT IN ('present', 'late') THEN
            v_allowed_status := 'present';
        END IF;
        v_sanitized_updates := jsonb_set(v_sanitized_updates, '{status}', to_jsonb(v_allowed_status));

        IF p_record_id IS NOT NULL THEN
            SELECT * INTO v_existing_record
            FROM public.attendance_records
            WHERE id = p_record_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'سجل الحضور غير موجود';
            END IF;
            IF v_existing_record.employee_id <> p_employee_id THEN
                RAISE EXCEPTION 'غير مصرح: تضارب في معرّف الموظف' USING ERRCODE = '42501';
            END IF;
            IF (v_existing_record.created_at AT TIME ZONE 'Asia/Baghdad')::date <> v_today_baghdad THEN
                RAISE EXCEPTION 'غير مصرح: لا يمكن تعديل أو إضافة بصمات ليوم سابق أو لاحق' USING ERRCODE = '42501';
            END IF;
            v_sanitized_updates := v_sanitized_updates - 'check_in';
        END IF;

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
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{notes}', to_jsonb((v_sanitized_updates->>'notes') || v_security_note));
            ELSE
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{notes}', to_jsonb(v_security_note));
            END IF;
        END IF;
    END IF;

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
            raw_punches = CASE WHEN v_sanitized_updates ? 'raw_punches' THEN v_sanitized_updates->'raw_punches' ELSE raw_punches END,
            status = CASE WHEN v_sanitized_updates ? 'status' THEN v_sanitized_updates->>'status' ELSE status END,
            notes = CASE WHEN v_sanitized_updates ? 'notes' THEN v_sanitized_updates->>'notes' ELSE notes END,
            admin_notes = CASE WHEN v_sanitized_updates ? 'admin_notes' THEN v_sanitized_updates->>'admin_notes' ELSE admin_notes END,
            overtime_minutes = CASE WHEN v_sanitized_updates ? 'overtime_minutes' THEN (v_sanitized_updates->>'overtime_minutes')::integer ELSE overtime_minutes END,
            is_device_pending = CASE WHEN v_sanitized_updates ? 'is_device_pending' THEN (v_sanitized_updates->>'is_device_pending')::boolean ELSE is_device_pending END,
            check_out_is_virtual = CASE WHEN v_sanitized_updates ? 'check_out_is_virtual' THEN (v_sanitized_updates->>'check_out_is_virtual')::boolean ELSE check_out_is_virtual END,
            check_out_virtual_reason = CASE WHEN v_sanitized_updates ? 'check_out_virtual_reason' THEN v_sanitized_updates->>'check_out_virtual_reason' ELSE check_out_virtual_reason END,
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
            raw_punches, status, notes, admin_notes, overtime_minutes, is_device_pending
        ) VALUES (
            p_employee_id,
            COALESCE(NULLIF(v_sanitized_updates->>'department_id', '')::uuid, v_emp_dept_id),
            COALESCE(NULLIF(v_sanitized_updates->>'work_schedule_id', '')::uuid, v_emp_schedule_id),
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
            COALESCE(v_sanitized_updates->'raw_punches', '[]'::jsonb),
            COALESCE(v_sanitized_updates->>'status', 'present'),
            v_sanitized_updates->>'notes',
            v_sanitized_updates->>'admin_notes',
            COALESCE((v_sanitized_updates->>'overtime_minutes')::integer, 0),
            COALESCE((v_sanitized_updates->>'is_device_pending')::boolean, false)
        )
        RETURNING to_jsonb(attendance_records.*) INTO v_result;
    END IF;

    RETURN v_result;
END;
$function$;

NOTIFY pgrst, 'reload schema';
COMMIT;
