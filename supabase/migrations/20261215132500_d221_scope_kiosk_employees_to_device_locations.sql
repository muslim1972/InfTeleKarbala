-- D221: Enforce Server-Side Data Minimization on kiosk_get_employees(p_code)
-- Restricts biometric face_descriptor payload strictly to employees authorized on the requested Kiosk terminal:
--   1) Employees assigned to any of the Kiosk's linked work_locations (work_location_employees)
--   2) Structural managers / deputy managers of departments linked to the Kiosk's active work_locations
--   3) Explicit temporary/guest employees added to this Kiosk (kiosk_device_guests)
-- Exact 1:1 parity with submit_attendance_record_secure server-side Kiosk binding check (D215),
-- eliminating governorate-wide biometric descriptor over-fetching (C6 data minimization & OPS-05 bandwidth).

BEGIN;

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
              AND COALESCE(p.is_retired, false) = false
              AND COALESCE(p.role, 'employee') NOT IN ('visitor', 'kiosk')
              AND p.governorate = v_device.governorate
              AND (
                  EXISTS (
                      SELECT 1
                      FROM public.kiosk_device_locations kl
                      JOIN public.work_location_employees wle ON wle.location_id = kl.work_location_id
                      WHERE kl.device_id = v_device.id
                        AND wle.employee_id = p.id
                  )
                  OR EXISTS (
                      SELECT 1
                      FROM public.kiosk_device_guests kg
                      WHERE kg.device_id = v_device.id
                        AND kg.employee_id = p.id
                  )
                  OR EXISTS (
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
                      )
                      SELECT 1
                      FROM public.kiosk_device_locations kl
                      JOIN public.work_locations wl ON wl.id = kl.work_location_id
                      WHERE kl.device_id = v_device.id
                        AND wl.is_active = true
                        AND wl.department_id IN (SELECT id FROM all_authorized_depts)
                  )
              )
        ), '[]'::jsonb)
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kiosk_get_employees(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kiosk_get_employees(text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
