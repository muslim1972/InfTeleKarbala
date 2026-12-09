-- ============================================================================
-- Migration: Comprehensive Security Hardening (C5, C6, C7, C11, C12, C13, C15, C16, C18, C19, C20, C21, C22, C23, C24, C25, C26)
-- Date: 2026-12-10
-- Architecture Decision: D183
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. C5: Harden protect_profile_privileged_columns()
--    - Explicitly block 'kiosk' and 'visitor' service accounts from modifying any profile
--    - Prevent 'hr' from granting role='admin' or admin_role
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_actor_base_role TEXT;
    v_actor_role TEXT;
    v_actor_gov TEXT;
    v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
    v_trusted_schedule_rpc BOOLEAN := (COALESCE(current_setting('app.trusted_schedule_rpc', true), '') = 'true');
BEGIN
    IF v_actor_id IS NULL OR v_jwt_role = 'service_role' THEN
        RETURN NEW;
    END IF;

    SELECT
        role,
        CASE WHEN admin_role = 'it_supervisor' THEN 'developer' ELSE admin_role END,
        governorate
    INTO v_actor_base_role, v_actor_role, v_actor_gov
    FROM public.profiles
    WHERE id = v_actor_id;

    -- Block service/kiosk/visitor accounts from inserting or updating profiles
    IF COALESCE(v_actor_base_role, '') IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'Service accounts are not authorized to modify profiles' USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF v_actor_role NOT IN ('developer', 'general', 'hr') THEN
            RAISE EXCEPTION 'Unauthorized profile creation' USING ERRCODE = '42501';
        END IF;
        IF v_actor_role NOT IN ('developer', 'general') AND (NEW.role = 'admin' OR NEW.admin_role IS NOT NULL) THEN
            RAISE EXCEPTION 'Unauthorized assignment of administrative role' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    -- Update protections for non-admin users
    IF v_actor_role IS NULL OR v_actor_role NOT IN ('developer', 'general', 'hr', 'biometric', 'hr_supervisor', 'attendance_supervisor') THEN
        IF (
            NEW.role IS NOT DISTINCT FROM OLD.role
            AND NEW.admin_role IS NOT DISTINCT FROM OLD.admin_role
            AND NEW.governorate IS NOT DISTINCT FROM OLD.governorate
            AND NEW.has_attendance_access IS NOT DISTINCT FROM OLD.has_attendance_access
            AND NEW.has_kiosk_access IS NOT DISTINCT FROM OLD.has_kiosk_access
            AND NEW.has_printer_access IS NOT DISTINCT FROM OLD.has_printer_access
            AND NEW.is_printer_operator IS NOT DISTINCT FROM OLD.is_printer_operator
            AND NEW.has_capacities_access IS NOT DISTINCT FROM OLD.has_capacities_access
            AND NEW.can_access_promotion IS NOT DISTINCT FROM OLD.can_access_promotion
            AND NEW.can_view_requests IS NOT DISTINCT FROM OLD.can_view_requests
            AND NEW.is_promotion_lecturer IS NOT DISTINCT FROM OLD.is_promotion_lecturer
            AND NEW.is_training_supervisor IS NOT DISTINCT FROM OLD.is_training_supervisor
            AND NEW.job_number IS NOT DISTINCT FROM OLD.job_number
            AND NEW.username IS NOT DISTINCT FROM OLD.username
            AND NEW.email IS NOT DISTINCT FROM OLD.email
            AND NEW.password IS NOT DISTINCT FROM OLD.password
            AND NEW.password_hash IS NOT DISTINCT FROM OLD.password_hash
            AND NEW.department_id IS NOT DISTINCT FROM OLD.department_id
            AND NEW.is_retired IS NOT DISTINCT FROM OLD.is_retired
            AND NEW.auth_revoked_at IS NOT DISTINCT FROM OLD.auth_revoked_at
            AND NOT (NEW.primary_device_id IS DISTINCT FROM OLD.primary_device_id AND OLD.primary_device_id IS NOT NULL)
            AND NEW.work_schedule_id IS DISTINCT FROM OLD.work_schedule_id
            AND v_trusted_schedule_rpc
            AND OLD.department_id IS NOT NULL
            AND public.is_department_supervisor(OLD.department_id)
        ) THEN
            RETURN NEW;
        END IF;

        IF (
            NEW.role IS DISTINCT FROM OLD.role
            OR NEW.admin_role IS DISTINCT FROM OLD.admin_role
            OR NEW.governorate IS DISTINCT FROM OLD.governorate
            OR NEW.has_attendance_access IS DISTINCT FROM OLD.has_attendance_access
            OR NEW.has_kiosk_access IS DISTINCT FROM OLD.has_kiosk_access
            OR NEW.has_printer_access IS DISTINCT FROM OLD.has_printer_access
            OR NEW.is_printer_operator IS DISTINCT FROM OLD.is_printer_operator
            OR NEW.has_capacities_access IS DISTINCT FROM OLD.has_capacities_access
            OR NEW.can_access_promotion IS DISTINCT FROM OLD.can_access_promotion
            OR NEW.can_view_requests IS DISTINCT FROM OLD.can_view_requests
            OR NEW.is_promotion_lecturer IS DISTINCT FROM OLD.is_promotion_lecturer
            OR NEW.is_training_supervisor IS DISTINCT FROM OLD.is_training_supervisor
            OR NEW.job_number IS DISTINCT FROM OLD.job_number
            OR NEW.username IS DISTINCT FROM OLD.username
            OR NEW.email IS DISTINCT FROM OLD.email
            OR NEW.password IS DISTINCT FROM OLD.password
            OR NEW.password_hash IS DISTINCT FROM OLD.password_hash
            OR NEW.department_id IS DISTINCT FROM OLD.department_id
            OR NEW.work_schedule_id IS DISTINCT FROM OLD.work_schedule_id
            OR NEW.is_retired IS DISTINCT FROM OLD.is_retired
            OR NEW.auth_revoked_at IS DISTINCT FROM OLD.auth_revoked_at
            OR (NEW.primary_device_id IS DISTINCT FROM OLD.primary_device_id AND OLD.primary_device_id IS NOT NULL)
        ) THEN
            RAISE EXCEPTION 'Unauthorized modification of protected profile fields' USING ERRCODE = '42501';
        END IF;
    ELSIF v_actor_role NOT IN ('developer', 'general') THEN
        -- Non-top admins (including hr) cannot grant role='admin', set admin_role, switch governorate, or tamper auth_revoked_at
        IF (
            (NEW.admin_role IS DISTINCT FROM OLD.admin_role AND NEW.admin_role IS NOT NULL)
            OR (NEW.role IS DISTINCT FROM OLD.role AND NEW.role = 'admin')
            OR (NEW.governorate IS DISTINCT FROM OLD.governorate)
            OR (NEW.has_capacities_access IS DISTINCT FROM OLD.has_capacities_access AND v_actor_role <> 'hr')
            OR NEW.auth_revoked_at IS DISTINCT FROM OLD.auth_revoked_at
        ) THEN
            RAISE EXCEPTION 'Unauthorized privilege escalation' USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 2. C6: Restrict kiosk_get_employees & kiosk_activate to kiosk/authorized supervisors only
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_get_employees(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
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

REVOKE ALL ON FUNCTION public.kiosk_get_employees(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.kiosk_get_employees(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. C7: Restrict rpc_sync_user_auth to developer / it_supervisor / general only
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rpc_sync_user_auth(p_user_id uuid, p_email text, p_password text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE me public.profiles; t public.profiles;
BEGIN
  me := public.core_require_role(ARRAY['developer','it_supervisor','general']);
  SELECT * INTO t FROM public.profiles WHERE id = p_user_id;
  IF coalesce(me.admin_role,'') NOT IN ('developer','it_supervisor') THEN
    IF coalesce(t.admin_role,'') IN ('developer','it_supervisor') THEN RAISE EXCEPTION 'forbidden: cannot modify developer-level account' USING ERRCODE = '42501'; END IF;
    IF t.id IS NOT NULL AND t.governorate IS DISTINCT FROM me.governorate THEN RAISE EXCEPTION 'forbidden: cross-governorate' USING ERRCODE = '42501'; END IF;
  END IF;
  RETURN public.rpc_sync_user_auth__impl(p_user_id, p_email, p_password);
END $function$;

REVOKE ALL ON FUNCTION public.rpc_sync_user_auth(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_sync_user_auth(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. C11: Tighten storage.objects SELECT policy (block kiosk + isolate chat media)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS sec03_objects_select_authenticated ON storage.objects;
CREATE POLICY sec03_objects_select_authenticated ON storage.objects
FOR SELECT TO authenticated
USING (
    NOT public.is_kiosk_user()
    AND (
        bucket_id = ANY (ARRAY['avatar-images'::text, 'order-image'::text, 'Lectures'::text, 'knowledge'::text, 'quran'::text])
        OR (
            bucket_id = ANY (ARRAY['chat-files'::text, 'image-message'::text, 'voice-messages'::text])
            AND (
                (storage.foldername(name))[1] = (auth.uid())::text
                OR public.is_admin()
                OR EXISTS (
                    SELECT 1
                    FROM public.messages m
                    JOIN public.conversations c ON c.id = m.conversation_id
                    WHERE c.participants @> to_jsonb((auth.uid())::text)
                      AND (
                          m.file_url LIKE '%' || storage.objects.name || '%'
                          OR m.image_url LIKE '%' || storage.objects.name || '%'
                          OR m.audio_url LIKE '%' || storage.objects.name || '%'
                      )
                )
            )
        )
        OR (
            bucket_id = 'leave-order-attachments'::text
            AND (
                (storage.foldername(name))[1] = (auth.uid())::text
                OR public.is_privileged_user()
            )
        )
        OR (
            bucket_id = 'attendance-snapshots'::text
            AND public.can_access_attendance_settings()
        )
    )
);

-- ----------------------------------------------------------------------------
-- 5. C12 & C18: Enforce auth.uid() + governorate isolation in helper RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_departments_bypass_rls()
 RETURNS SETOF departments
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_gov text;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;
    SELECT admin_role, governorate INTO v_role, v_gov FROM public.profiles WHERE id = v_uid;
    IF v_role IN ('developer', 'general') THEN
        RETURN QUERY SELECT * FROM public.departments;
    ELSE
        RETURN QUERY SELECT * FROM public.departments WHERE governorate = v_gov;
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_departments_bypass_rls() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_departments_bypass_rls() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_managed_employees(p_manager_id uuid)
 RETURNS TABLE(id uuid, full_name text, job_number text, department_id uuid, appointment_date text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_allowed boolean := false;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT (
        v_uid = p_manager_id
        OR public.is_privileged_user()
        OR EXISTS (
            SELECT 1 FROM public.departments d
            WHERE d.manager_id = p_manager_id AND d.deputy_manager_id = v_uid
        )
    ) INTO v_allowed;

    IF NOT v_allowed THEN
        RAISE EXCEPTION 'غير مصرح لك باستعراض كادر مدير آخر' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    WITH RECURSIVE managed_depts AS (
        SELECT d.id
        FROM public.departments d
        WHERE d.manager_id = p_manager_id
        UNION ALL
        SELECT d.id
        FROM public.departments d
        INNER JOIN managed_depts md ON d.parent_id = md.id
    )
    SELECT
        p.id,
        p.full_name,
        p.job_number,
        p.department_id,
        p.appointment_date::TEXT
    FROM public.profiles p
    WHERE p.department_id IN (SELECT md.id FROM managed_depts md)
    ORDER BY p.full_name ASC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_managed_employees(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_managed_employees(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.search_available_profiles(search_term text, limit_count integer DEFAULT 20, p_governorate text DEFAULT NULL::text)
 RETURNS SETOF available_profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_gov text;
    v_effective_gov text;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    IF length(trim(search_term)) < 2 THEN
        RETURN;
    END IF;

    SELECT admin_role, governorate INTO v_role, v_gov FROM public.profiles WHERE id = v_uid;
    IF v_role IN ('developer', 'general') THEN
        v_effective_gov := NULLIF(p_governorate, 'all');
    ELSE
        v_effective_gov := v_gov;
    END IF;

    RETURN QUERY
    SELECT
        ap.id, ap.full_name, ap.avatar_url, ap.dept_text, ap.job_number,
        ap.username, ap.role, ap.admin_role, ap.department_id,
        ap.section_text, ap.unit_text, ap.governorate,
        ap.administrative_status, ap.admin_status_entity,
        ap.admin_status_order_number, ap.admin_status_order_date,
        ap.admin_status_detachment_date
    FROM public.available_profiles ap
    WHERE
        (v_effective_gov IS NULL OR ap.governorate = v_effective_gov)
        AND (
            ap.full_name ILIKE '%' || trim(search_term) || '%'
            OR ap.job_number ILIKE '%' || trim(search_term) || '%'
            OR ap.username ILIKE '%' || trim(search_term) || '%'
        )
    ORDER BY
        CASE
            WHEN ap.full_name ILIKE trim(search_term) || '%' THEN 0
            WHEN ap.job_number ILIKE trim(search_term) || '%' THEN 1
            WHEN ap.username ILIKE trim(search_term) || '%' THEN 2
            ELSE 3
        END,
        ap.full_name ASC
    LIMIT LEAST(GREATEST(COALESCE(limit_count, 20), 1), 100);
END;
$function$;

REVOKE ALL ON FUNCTION public.search_available_profiles(text, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_available_profiles(text, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_available_profiles_by_ids(profile_ids uuid[])
 RETURNS SETOF profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_gov text;
    v_row public.profiles;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT admin_role, governorate INTO v_role, v_gov FROM public.profiles WHERE id = v_uid;

    FOR v_row IN
        SELECT * FROM public.profiles
        WHERE id = ANY(profile_ids)
          AND (v_role IN ('developer', 'general') OR governorate = v_gov OR id = v_uid)
    LOOP
        v_row.password_hash := NULL;
        v_row.password := NULL;
        v_row.face_descriptor := NULL;
        RETURN NEXT v_row;
    END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_available_profiles_by_ids(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_available_profiles_by_ids(uuid[]) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. C13: Redact salary figures for anon in verify_continuity_letter & strip password_hash in authenticate_training_student
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_continuity_letter(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_req RECORD;
    v_emp RECORD;
    v_fin RECORD;
    v_clean_purpose TEXT := '';
    v_effective_gross NUMERIC(12, 2);
    v_effective_net NUMERIC(12, 2);
    v_effective_nominal NUMERIC(12, 2);
    v_is_authenticated BOOLEAN := (auth.uid() IS NOT NULL);
BEGIN
    IF p_request_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', FALSE,
            'message', 'معرّف الوثيقة غير صالح'
        );
    END IF;

    SELECT * INTO v_req
    FROM public.service_continuity_requests
    WHERE id = p_request_id;

    IF v_req.id IS NULL OR v_req.status != 'issued_and_dispatched' THEN
        RETURN jsonb_build_object(
            'success', FALSE,
            'message', 'الوثيقة غير صالحة أو لم تصدر أصولياً من مديرية اتصالات ومعلوماتية كربلاء'
        );
    END IF;

    SELECT full_name, job_number, dept_text, section_text, gender INTO v_emp
    FROM public.profiles
    WHERE id = v_req.user_id;

    IF v_is_authenticated THEN
        SELECT COALESCE(nominal_salary, 0) AS nominal_salary,
               COALESCE(gross_salary, 0) AS gross_salary,
               COALESCE(net_salary, 0) AS net_salary
        INTO v_fin
        FROM public.financial_records
        WHERE user_id = v_req.user_id
        LIMIT 1;

        v_effective_nominal := COALESCE(NULLIF(v_req.nominal_salary_snapshot, 0), v_fin.nominal_salary, 0);
        v_effective_gross := COALESCE(NULLIF(v_req.gross_salary_snapshot, 0), v_fin.gross_salary, v_req.total_salary_snapshot, 0);
        v_effective_net := CASE
            WHEN COALESCE(v_req.total_salary_snapshot, 0) > 0 AND COALESCE(v_req.total_salary_snapshot, 0) <> COALESCE(v_effective_gross, 0)
                THEN v_req.total_salary_snapshot
            WHEN COALESCE(v_fin.net_salary, 0) > 0
                THEN v_fin.net_salary
            ELSE COALESCE(v_req.total_salary_snapshot, 0)
        END;
    ELSE
        v_effective_nominal := NULL;
        v_effective_gross := NULL;
        v_effective_net := NULL;
    END IF;

    IF v_req.notes IS NOT NULL THEN
        v_clean_purpose := REGEXP_REPLACE(TRIM(v_req.notes), '^(لأغراض|لاغراض|لغرض|بغرض|غرض)\s+', '', 'i');
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'request_id', v_req.id,
        'official_letter_number', v_req.official_letter_number,
        'official_letter_date', v_req.official_letter_date,
        'destination_entity', v_req.destination_entity,
        'employee_name', COALESCE(v_emp.full_name, 'موظف'),
        'gender', v_emp.gender,
        'job_number', CASE WHEN v_is_authenticated THEN COALESCE(v_emp.job_number, '—') ELSE 'محمي' END,
        'job_title', COALESCE(v_emp.section_text, 'موظف'),
        'department', COALESCE(v_emp.dept_text, 'مديرية اتصالات ومعلوماتية كربلاء'),
        'include_nominal_salary', CASE WHEN v_is_authenticated THEN v_req.include_nominal_salary ELSE FALSE END,
        'nominal_salary_snapshot', v_effective_nominal,
        'include_total_salary', CASE WHEN v_is_authenticated THEN v_req.include_total_salary ELSE FALSE END,
        'total_salary_snapshot', v_effective_net,
        'net_salary_snapshot', v_effective_net,
        'gross_salary_snapshot', v_effective_gross,
        'notes', v_clean_purpose,
        'cc_recipients', COALESCE(v_req.cc_recipients, '{}'::TEXT[]),
        'created_at', v_req.created_at,
        'issued_at', v_req.hr_decision_at,
        'verified_at', NOW()
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.authenticate_training_student(p_username text, p_password text, p_governorate text)
 RETURNS SETOF summer_training_students
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_row public.summer_training_students;
BEGIN
    FOR v_row IN
        SELECT s.*
        FROM public.summer_training_students s
        JOIN public.profiles p ON p.id = s.supervisor_id
        WHERE s.username = p_username
          AND s.password_hash = extensions.crypt(p_password, s.password_hash)
          AND p.governorate = p_governorate
    LOOP
        v_row.password_hash := NULL;
        RETURN NEXT v_row;
    END LOOP;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 7. C15 & C21: Create missing referenced tables with strict RLS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.service_continuity_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL,
    actor_id UUID,
    action TEXT NOT NULL,
    action_details JSONB DEFAULT '{}'::jsonb,
    governorate TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.service_continuity_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sc_audit_select_privileged ON public.service_continuity_audit_log;
CREATE POLICY sc_audit_select_privileged ON public.service_continuity_audit_log
FOR SELECT TO authenticated
USING (
    public.get_my_admin_role() IN ('developer', 'general')
    OR (
        public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'finance', 'it_supervisor')
        AND governorate = public.get_my_governorate()
    )
);

CREATE TABLE IF NOT EXISTS public.holidays (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    holiday_date DATE NOT NULL,
    governorate TEXT DEFAULT 'karbala',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS holidays_select_auth ON public.holidays;
CREATE POLICY holidays_select_auth ON public.holidays
FOR SELECT TO authenticated
USING (governorate = public.get_my_governorate() OR public.get_my_admin_role() IN ('developer', 'general'));

DROP POLICY IF EXISTS holidays_admin_write ON public.holidays;
CREATE POLICY holidays_admin_write ON public.holidays
FOR ALL TO authenticated
USING (public.get_my_admin_role() IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor'))
WITH CHECK (public.get_my_admin_role() IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor'));

CREATE TABLE IF NOT EXISTS public.affected_organizations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    governorate TEXT DEFAULT 'karbala',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.affected_organizations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS affected_orgs_select_auth ON public.affected_organizations;
CREATE POLICY affected_orgs_select_auth ON public.affected_organizations
FOR SELECT TO authenticated
USING (governorate = public.get_my_governorate() OR public.get_my_admin_role() IN ('developer', 'general'));

DROP POLICY IF EXISTS affected_orgs_admin_write ON public.affected_organizations;
CREATE POLICY affected_orgs_admin_write ON public.affected_organizations
FOR ALL TO authenticated
USING (public.get_my_admin_role() IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor'))
WITH CHECK (public.get_my_admin_role() IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor'));

-- ----------------------------------------------------------------------------
-- 8. C16 & C22: Harden leave_requests RLS policies & protect state transitions via BEFORE UPDATE trigger
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "HR and Admins can update leave requests" ON public.leave_requests;
DROP POLICY IF EXISTS "HR and Admins can view all leave requests" ON public.leave_requests;
DROP POLICY IF EXISTS "HR can update hr_status" ON public.leave_requests;
DROP POLICY IF EXISTS "Supervisors can update assigned leave requests" ON public.leave_requests;
DROP POLICY IF EXISTS "Supervisors can update leave requests" ON public.leave_requests;
DROP POLICY IF EXISTS "Supervisors can view assigned leave requests" ON public.leave_requests;
DROP POLICY IF EXISTS "Users can insert own leave requests" ON public.leave_requests;
DROP POLICY IF EXISTS "Users can update their own leave requests" ON public.leave_requests;
DROP POLICY IF EXISTS "Users can view own leave requests" ON public.leave_requests;
DROP POLICY IF EXISTS "Leave requests update" ON public.leave_requests;
DROP POLICY IF EXISTS "Leave requests delete" ON public.leave_requests;
DROP POLICY IF EXISTS "Leave requests insert" ON public.leave_requests;
DROP POLICY IF EXISTS "Leave requests read" ON public.leave_requests;
DROP POLICY IF EXISTS "leave_requests_read" ON public.leave_requests;

CREATE POLICY "leave_requests_select_secure" ON public.leave_requests
FOR SELECT TO authenticated
USING (
    user_id = auth.uid()
    OR supervisor_id = auth.uid()
    OR auth.uid() = ANY(approval_chain)
    OR public.get_my_admin_role() IN ('developer', 'general')
    OR (
        public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'finance', 'it_supervisor')
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = leave_requests.user_id AND p.governorate = public.get_my_governorate()
        )
    )
);

CREATE POLICY "leave_requests_insert_secure" ON public.leave_requests
FOR INSERT TO authenticated
WITH CHECK (
    (
        user_id = auth.uid()
        AND COALESCE(status, 'pending') = 'pending'
        AND COALESCE(is_deducted, false) = false
    )
    OR public.get_my_admin_role() IN ('developer', 'general')
    OR (
        public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = leave_requests.user_id AND p.governorate = public.get_my_governorate()
        )
    )
);

CREATE POLICY "leave_requests_update_secure" ON public.leave_requests
FOR UPDATE TO authenticated
USING (
    user_id = auth.uid()
    OR supervisor_id = auth.uid()
    OR public.get_my_admin_role() IN ('developer', 'general')
    OR (
        public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = leave_requests.user_id AND p.governorate = public.get_my_governorate()
        )
    )
)
WITH CHECK (
    user_id = auth.uid()
    OR supervisor_id = auth.uid()
    OR public.get_my_admin_role() IN ('developer', 'general')
    OR (
        public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = leave_requests.user_id AND p.governorate = public.get_my_governorate()
        )
    )
);

CREATE POLICY "leave_requests_delete_secure" ON public.leave_requests
FOR DELETE TO authenticated
USING (
    (user_id = auth.uid() AND status = 'pending')
    OR public.get_my_admin_role() IN ('developer', 'general')
    OR (
        public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = leave_requests.user_id AND p.governorate = public.get_my_governorate()
        )
    )
);

CREATE OR REPLACE FUNCTION public.protect_leave_requests_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
    v_trusted BOOLEAN := (COALESCE(current_setting('app.trusted_leave_rpc', true), '') = 'true');
    v_admin_role TEXT;
BEGIN
    IF v_uid IS NULL OR v_jwt_role = 'service_role' OR v_trusted THEN
        RETURN NEW;
    END IF;

    v_admin_role := public.get_my_admin_role();
    IF v_admin_role IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor') THEN
        RETURN NEW;
    END IF;

    -- Regular users/supervisors cannot directly mutate protected workflow/financial columns via REST PATCH
    IF (
        NEW.user_id IS DISTINCT FROM OLD.user_id
        OR NEW.status IS DISTINCT FROM OLD.status
        OR NEW.leave_status IS DISTINCT FROM OLD.leave_status
        OR NEW.hr_status IS DISTINCT FROM OLD.hr_status
        OR NEW.finance_status IS DISTINCT FROM OLD.finance_status
        OR NEW.is_deducted IS DISTINCT FROM OLD.is_deducted
        OR NEW.days_count IS DISTINCT FROM OLD.days_count
        OR NEW.unpaid_days IS DISTINCT FROM OLD.unpaid_days
        OR NEW.approval_chain IS DISTINCT FROM OLD.approval_chain
        OR NEW.current_approval_step IS DISTINCT FROM OLD.current_approval_step
        OR NEW.supervisor_id IS DISTINCT FROM OLD.supervisor_id
        OR NEW.is_printed IS DISTINCT FROM OLD.is_printed
        OR NEW.printed_by_id IS DISTINCT FROM OLD.printed_by_id
    ) THEN
        RAISE EXCEPTION 'Unauthorized direct modification of protected leave request fields' USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_protect_leave_requests ON public.leave_requests;
CREATE TRIGGER trg_protect_leave_requests
BEFORE UPDATE ON public.leave_requests
FOR EACH ROW EXECUTE FUNCTION public.protect_leave_requests_columns();

-- Mark trusted leave RPCs so trigger allows their state transitions
CREATE OR REPLACE FUNCTION public.process_leave_approval(p_request_id uuid, p_action text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_request RECORD;
    v_step INTEGER;
    v_chain_len INTEGER;
    v_next_supervisor UUID;
    v_is_deputy BOOLEAN := FALSE;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    PERFORM set_config('app.trusted_leave_rpc', 'true', true);

    SELECT * INTO v_request FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود');
    END IF;

    IF v_request.status IN ('approved', 'rejected', 'canceled') THEN
        RETURN jsonb_build_object('success', false, 'message', 'تمت معالجة هذا الطلب مسبقاً');
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.departments d
        WHERE d.manager_id = v_request.supervisor_id
          AND d.deputy_manager_id = auth.uid()
    ) INTO v_is_deputy;

    IF v_request.supervisor_id IS DISTINCT FROM auth.uid()
       AND NOT v_is_deputy
       AND NOT public.is_privileged_user() THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بالموافقة على هذا الطلب');
    END IF;

    IF p_action = 'rejected' THEN
        UPDATE public.leave_requests
        SET status = 'rejected',
            leave_status = 'rejected',
            notes = COALESCE(NULLIF(TRIM(p_notes), ''), notes),
            is_read_by_employee = false
        WHERE id = p_request_id;

        BEGIN
            PERFORM public.core_settle_request_approval(p_request_id, auth.uid(), 'rejected', p_notes);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;

        RETURN jsonb_build_object('success', true, 'status', 'rejected');
    END IF;

    IF p_action = 'approved' THEN
        v_step := GREATEST(COALESCE(v_request.current_approval_step, 0), 0);
        IF v_step = 0 THEN v_step := 1; END IF;
        v_chain_len := COALESCE(array_length(v_request.approval_chain, 1), 0);

        IF v_chain_len > 1 AND v_step < v_chain_len THEN
            v_next_supervisor := v_request.approval_chain[v_step + 1];
            UPDATE public.leave_requests
            SET current_approval_step = v_step + 1,
                supervisor_id = v_next_supervisor
            WHERE id = p_request_id;

            RETURN jsonb_build_object('success', true, 'status', 'escalated', 'next_supervisor', v_next_supervisor);
        ELSE
            UPDATE public.leave_requests
            SET status = 'approved',
                leave_status = 'approved',
                is_read_by_employee = false
            WHERE id = p_request_id;

            BEGIN
                PERFORM public.core_settle_request_approval(p_request_id, auth.uid(), 'approved', p_notes);
            EXCEPTION WHEN OTHERS THEN NULL;
            END;

            RETURN jsonb_build_object('success', true, 'status', 'approved');
        END IF;
    END IF;

    RETURN jsonb_build_object('success', false, 'message', 'إجراء غير صالح');
END;
$function$;

-- ----------------------------------------------------------------------------
-- 9. C19: Authorize printer/HR role & governorate in mark_continuity_printed & mark_long_leave_printed
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_continuity_printed(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_req RECORD;
    v_is_authorized BOOLEAN := FALSE;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    SELECT * INTO v_req
    FROM public.service_continuity_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'طلب الاستمرارية غير موجود');
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_actor_id
          AND (
              p.admin_role IN ('developer', 'general')
              OR (
                  (p.role = 'admin' OR p.admin_role IN ('hr', 'hr_supervisor', 'finance', 'it_supervisor') OR p.is_printer_operator = TRUE OR p.has_printer_access = TRUE)
                  AND p.governorate = v_req.governorate
              )
          )
    ) INTO v_is_authorized;

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'غير مصرح لك بتوثيق طباعة كتب الاستمرارية' USING ERRCODE = '42501';
    END IF;

    IF COALESCE(v_req.is_printed, FALSE) THEN
        RETURN jsonb_build_object(
            'success', true,
            'already_printed', true,
            'message', 'تمت إعادة طباعة الكتاب (موثّق مسبقاً دون إشعار إضافي)'
        );
    END IF;

    UPDATE public.service_continuity_requests
    SET is_printed = TRUE,
        printed_by_id = v_actor_id,
        printed_at = NOW(),
        status = 'completed',
        updated_at = NOW()
    WHERE id = p_request_id;

    UPDATE public.system_notifications
    SET is_read = TRUE
    WHERE metadata->>'request_id' = p_request_id::text
      AND type = 'service_continuity_print';

    INSERT INTO public.system_notifications (
        recipient_id, sender_id, title, content, type, metadata, created_at
    ) VALUES (
        v_req.user_id,
        v_actor_id,
        'تمت الموافقة والطباعة',
        'طلبك قد اكتمل وسيصلك في البريد الداخلي بأقرب وقت',
        'success',
        jsonb_build_object(
            'request_id', p_request_id,
            'approved_by_name', v_req.approved_by_name,
            'approved_by_title', v_req.approved_by_title,
            'is_printed', true,
            'printed_at', NOW()
        ),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'already_printed', false,
        'message', 'تم توثيق طباعة الكتاب وإشعار صاحب الطلب بنجاح'
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_long_leave_printed(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_req RECORD;
    v_req_gov TEXT;
    v_is_authorized BOOLEAN := FALSE;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    PERFORM set_config('app.trusted_leave_rpc', 'true', true);

    SELECT * INTO v_req FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود');
    END IF;

    SELECT governorate INTO v_req_gov FROM public.profiles WHERE id = v_req.user_id;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_actor_id
          AND (
              p.admin_role IN ('developer', 'general')
              OR (
                  (p.role = 'admin' OR p.admin_role IN ('hr', 'hr_supervisor', 'finance', 'it_supervisor') OR p.is_printer_operator = TRUE OR p.has_printer_access = TRUE)
                  AND p.governorate = v_req_gov
              )
          )
    ) INTO v_is_authorized;

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'غير مصرح لك بتوثيق طباعة الإجازات الطويلة' USING ERRCODE = '42501';
    END IF;

    IF COALESCE(v_req.is_printed, FALSE) THEN
        RETURN jsonb_build_object(
            'success', true,
            'already_printed', true,
            'message', 'تمت إعادة طباعة الأمر (موثّق مسبقاً دون إشعار إضافي)'
        );
    END IF;

    UPDATE public.leave_requests
    SET is_printed = TRUE,
        printed_by_id = v_actor_id,
        printed_at = NOW(),
        finance_status = 'printed'
    WHERE id = p_request_id;

    UPDATE public.system_notifications
    SET is_read = TRUE
    WHERE metadata->>'request_id' = p_request_id::text
      AND type = 'long_leave_print';

    INSERT INTO public.system_notifications (
        recipient_id, sender_id, title, content, type, metadata, created_at
    ) VALUES (
        v_req.user_id,
        v_actor_id,
        'تمت طباعة كتاب الإجازة الطويلة',
        'تمت طباعة كتاب إجازتك الطويلة وأُرسل إلى الموارد البشرية، يرجى المتابعة لإتمام براءة الذمة وتوقيع المدير وإصدار الأمر.',
        'success',
        jsonb_build_object('request_id', p_request_id, 'leave_type', 'long_regular', 'is_printed', true, 'printed_at', NOW()),
        NOW()
    );

    RETURN jsonb_build_object('success', true, 'already_printed', false, 'message', 'تم توثيق طباعة كتاب الإجازة الطويلة وإشعار صاحب الطلب بنجاح');
END;
$function$;

-- ----------------------------------------------------------------------------
-- 10. C20: Block direct employee UPDATE on attendance_records
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS attendance_update_policy ON public.attendance_records;
CREATE POLICY attendance_update_policy ON public.attendance_records
FOR UPDATE TO authenticated
USING (
    public.get_my_admin_role() IN ('developer', 'general')
    OR (
        public.get_my_admin_role() IN ('it_supervisor', 'hr', 'hr_supervisor', 'biometric', 'attendance_supervisor')
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = attendance_records.employee_id AND p.governorate = public.get_my_governorate()
        )
    )
)
WITH CHECK (
    public.get_my_admin_role() IN ('developer', 'general')
    OR (
        public.get_my_admin_role() IN ('it_supervisor', 'hr', 'hr_supervisor', 'biometric', 'attendance_supervisor')
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = attendance_records.employee_id AND p.governorate = public.get_my_governorate()
        )
    )
);

-- ----------------------------------------------------------------------------
-- 11. C23: Enforce finance authorization in approve/update_and_approve/reject_continuity_by_finance
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approve_continuity_by_finance(p_request_id uuid, p_cadre_type text DEFAULT 'permanent'::text, p_cc_recipients text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_actor_name TEXT;
    v_actor_title TEXT;
    v_actor_admin_role TEXT;
    v_actor_gov TEXT;
    v_req RECORD;
    v_finance_dept RECORD;
    v_is_authorized BOOLEAN := FALSE;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    SELECT * INTO v_req
    FROM public.service_continuity_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'طلب الاستمرارية غير موجود';
    END IF;

    IF v_req.status <> 'pending_finance' THEN
        RAISE EXCEPTION 'عذراً، تم البت في هذا الطلب مسبقاً من قبل مسؤول آخر';
    END IF;

    SELECT full_name, admin_role, governorate INTO v_actor_name, v_actor_admin_role, v_actor_gov
    FROM public.profiles
    WHERE id = v_actor_id;

    SELECT manager_id, deputy_manager_id INTO v_finance_dept
    FROM public.departments
    WHERE governorate = v_req.governorate
      AND (manager_id = v_actor_id OR deputy_manager_id = v_actor_id)
    LIMIT 1;

    v_is_authorized := (
        v_finance_dept.manager_id = v_actor_id
        OR v_finance_dept.deputy_manager_id = v_actor_id
        OR v_actor_admin_role IN ('developer', 'general')
        OR (v_actor_admin_role IN ('finance', 'it_supervisor') AND v_actor_gov = v_req.governorate)
    );

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'غير مصرح لك بالبت في طلبات الاستمرارية من قبل القسم المالي' USING ERRCODE = '42501';
    END IF;

    IF v_finance_dept.manager_id = v_actor_id THEN
        v_actor_title := 'مسؤول القسم المالي والإداري';
    ELSIF v_finance_dept.deputy_manager_id = v_actor_id THEN
        v_actor_title := 'بديل مسؤول القسم المالي والإداري';
    ELSE
        v_actor_title := 'القسم المالي والإداري';
    END IF;

    UPDATE public.service_continuity_requests
    SET status = 'pending_print',
        cadre_type = COALESCE(p_cadre_type, cadre_type, 'permanent'),
        cc_recipients = COALESCE(p_cc_recipients, cc_recipients),
        approved_by_id = v_actor_id,
        approved_by_name = v_actor_name,
        approved_by_title = v_actor_title,
        approved_at = NOW(),
        updated_at = NOW()
    WHERE id = p_request_id;

    UPDATE public.system_notifications
    SET is_read = TRUE
    WHERE metadata->>'request_id' = p_request_id::text
      AND type = 'service_continuity_finance';

    RETURN jsonb_build_object('success', true, 'message', 'تمت موافقة المالية وتحويل الطلب للطباعة');
END;
$function$;

CREATE OR REPLACE FUNCTION public.reject_continuity_by_finance(p_request_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_actor_name TEXT;
    v_actor_title TEXT;
    v_actor_admin_role TEXT;
    v_actor_gov TEXT;
    v_req RECORD;
    v_finance_dept RECORD;
    v_clean_reason VARCHAR(256);
    v_msg_content TEXT;
    v_is_authorized BOOLEAN := FALSE;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    SELECT * INTO v_req
    FROM public.service_continuity_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'طلب الاستمرارية غير موجود';
    END IF;

    IF v_req.status <> 'pending_finance' THEN
        RAISE EXCEPTION 'عذراً، تم البت في هذا الطلب مسبقاً من قبل مسؤول آخر';
    END IF;

    SELECT full_name, admin_role, governorate INTO v_actor_name, v_actor_admin_role, v_actor_gov
    FROM public.profiles
    WHERE id = v_actor_id;

    SELECT manager_id, deputy_manager_id INTO v_finance_dept
    FROM public.departments
    WHERE governorate = v_req.governorate
      AND (manager_id = v_actor_id OR deputy_manager_id = v_actor_id)
    LIMIT 1;

    v_is_authorized := (
        v_finance_dept.manager_id = v_actor_id
        OR v_finance_dept.deputy_manager_id = v_actor_id
        OR v_actor_admin_role IN ('developer', 'general')
        OR (v_actor_admin_role IN ('finance', 'it_supervisor') AND v_actor_gov = v_req.governorate)
    );

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'غير مصرح لك برفض طلبات الاستمرارية من قبل القسم المالي' USING ERRCODE = '42501';
    END IF;

    IF v_finance_dept.manager_id = v_actor_id THEN
        v_actor_title := 'مسؤول القسم المالي والإداري';
    ELSIF v_finance_dept.deputy_manager_id = v_actor_id THEN
        v_actor_title := 'بديل مسؤول القسم المالي والإداري';
    ELSE
        v_actor_title := 'القسم المالي والإداري';
    END IF;

    v_clean_reason := SUBSTRING(TRIM(COALESCE(p_reason, '')) FROM 1 FOR 256);
    IF v_clean_reason = '' THEN
        v_clean_reason := NULL;
    END IF;

    UPDATE public.service_continuity_requests
    SET status = 'rejected_by_finance',
        approved_by_id = v_actor_id,
        approved_by_name = v_actor_name,
        approved_by_title = v_actor_title,
        rejection_reason = v_clean_reason,
        updated_at = NOW()
    WHERE id = p_request_id;

    UPDATE public.system_notifications
    SET is_read = TRUE
    WHERE metadata->>'request_id' = p_request_id::text
      AND type = 'service_continuity_finance';

    IF v_clean_reason IS NOT NULL THEN
        v_msg_content := format('تم رفض طلب تأييد الاستمرارية من قبل %s (%s) - سبب الرفض: %s', v_actor_name, v_actor_title, v_clean_reason);
    ELSE
        v_msg_content := format('تم رفض طلب تأييد الاستمرارية من قبل %s (%s)', v_actor_name, v_actor_title);
    END IF;

    INSERT INTO public.system_notifications (
        recipient_id, sender_id, title, content, type, metadata, created_at
    ) VALUES (
        v_req.user_id, v_actor_id, 'تم رفض طلب تأييد الاستمرارية', v_msg_content, 'error',
        jsonb_build_object('request_id', p_request_id, 'rejected_by_name', v_actor_name, 'rejected_by_title', v_actor_title, 'reason', v_clean_reason),
        NOW()
    );

    RETURN jsonb_build_object('success', true, 'message', 'تم رفض الطلب بنجاح وأُشعر الموظف بذلك');
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_and_approve_continuity_by_finance(p_request_id uuid, p_destination_entity text, p_notes text DEFAULT NULL::text, p_cadre_type text DEFAULT 'permanent'::text, p_cc_recipients text[] DEFAULT NULL::text[], p_include_salary boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_user_id UUID;
    v_req_gov TEXT;
    v_actor_admin_role TEXT;
    v_actor_gov TEXT;
    v_is_authorized BOOLEAN := FALSE;
    v_nominal NUMERIC(12, 2) := 0;
    v_gross NUMERIC(12, 2) := 0;
    v_net NUMERIC(12, 2) := 0;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    IF p_destination_entity IS NULL OR TRIM(p_destination_entity) = '' THEN
        RAISE EXCEPTION 'يرجى تحديد الجهة المعنون إليها الكتاب';
    END IF;

    SELECT user_id, governorate INTO v_user_id, v_req_gov
    FROM public.service_continuity_requests
    WHERE id = p_request_id AND status = 'pending_finance';

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'طلب الاستمرارية غير موجود أو تمت معالجته مسبقاً');
    END IF;

    SELECT admin_role, governorate INTO v_actor_admin_role, v_actor_gov
    FROM public.profiles WHERE id = v_actor_id;

    SELECT (
        v_actor_admin_role IN ('developer', 'general')
        OR (v_actor_admin_role IN ('finance', 'it_supervisor') AND v_actor_gov = v_req_gov)
        OR EXISTS (
            SELECT 1 FROM public.departments
            WHERE governorate = v_req_gov
              AND (manager_id = v_actor_id OR deputy_manager_id = v_actor_id)
        )
    ) INTO v_is_authorized;

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'غير مصرح لك بتعديل واعتماد طلبات الاستمرارية المالية' USING ERRCODE = '42501';
    END IF;

    IF p_include_salary IS TRUE THEN
        SELECT
            COALESCE(nominal_salary, 0),
            COALESCE(gross_salary, nominal_salary, 0),
            COALESCE(net_salary, gross_salary, nominal_salary, 0)
        INTO v_nominal, v_gross, v_net
        FROM public.financial_records
        WHERE user_id = v_user_id
        LIMIT 1;

        UPDATE public.service_continuity_requests
        SET destination_entity = TRIM(p_destination_entity),
            notes = NULLIF(TRIM(p_notes), ''),
            include_nominal_salary = TRUE,
            include_total_salary = TRUE,
            include_salary_details = TRUE,
            nominal_salary_snapshot = CASE WHEN COALESCE(nominal_salary_snapshot, 0) > 0 THEN nominal_salary_snapshot ELSE v_nominal END,
            total_salary_snapshot = CASE WHEN COALESCE(total_salary_snapshot, 0) > 0 AND total_salary_snapshot <> COALESCE(gross_salary_snapshot, 0) THEN total_salary_snapshot ELSE v_net END,
            gross_salary_snapshot = CASE WHEN COALESCE(gross_salary_snapshot, 0) > 0 THEN gross_salary_snapshot ELSE v_gross END,
            updated_at = NOW()
        WHERE id = p_request_id AND status = 'pending_finance';
    ELSIF p_include_salary IS FALSE THEN
        UPDATE public.service_continuity_requests
        SET destination_entity = TRIM(p_destination_entity),
            notes = NULLIF(TRIM(p_notes), ''),
            include_nominal_salary = FALSE,
            include_total_salary = FALSE,
            include_salary_details = FALSE,
            updated_at = NOW()
        WHERE id = p_request_id AND status = 'pending_finance';
    ELSE
        UPDATE public.service_continuity_requests
        SET destination_entity = TRIM(p_destination_entity),
            notes = NULLIF(TRIM(p_notes), ''),
            updated_at = NOW()
        WHERE id = p_request_id AND status = 'pending_finance';
    END IF;

    RETURN public.approve_continuity_by_finance(p_request_id, p_cadre_type, p_cc_recipients);
END;
$function$;

-- ----------------------------------------------------------------------------
-- 12. C24: Enforce has_capacities_access = true in itpc schema (band app)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION itpc.has_band_access()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = auth.uid()
          AND (has_capacities_access = true OR admin_role IN ('developer', 'general'))
    );
$function$;

REVOKE ALL ON FUNCTION itpc.has_band_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION itpc.has_band_access() TO authenticated;

DO $$
DECLARE
    tbl text;
    pol record;
BEGIN
    FOR tbl IN SELECT unnest(ARRAY[
        'contract_demand_letters','demand_letter_logs','official_book_records',
        'organization_services','organizations','payments','provider_companies',
        'provider_subscription_price_history','provider_subscriptions',
        'service_contract_periods','service_items','service_ranges','service_suspensions'
    ])
    LOOP
        FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'itpc' AND tablename = tbl LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON itpc.%I', pol.policyname, tbl);
        END LOOP;
        EXECUTE format(
            'CREATE POLICY band_authorized_select ON itpc.%I FOR SELECT TO authenticated USING (itpc.has_band_access() AND (governorate = public.get_my_governorate() OR public.get_my_admin_role() IN (''developer'',''general'')))',
            tbl
        );
        EXECUTE format(
            'CREATE POLICY band_authorized_write ON itpc.%I FOR ALL TO authenticated USING (itpc.has_band_access() AND (governorate = public.get_my_governorate() OR public.get_my_admin_role() IN (''developer'',''general''))) WITH CHECK (itpc.has_band_access() AND (governorate = public.get_my_governorate() OR public.get_my_admin_role() IN (''developer'',''general'')))',
            tbl
        );
    END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 13. C25: Drop permissive legacy policies on summer_training_results
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Enable delete for auth" ON public.summer_training_results;
DROP POLICY IF EXISTS "Enable insert for all" ON public.summer_training_results;
DROP POLICY IF EXISTS "Enable read access for authenticated users only" ON public.summer_training_results;
DROP POLICY IF EXISTS "Enable select for all" ON public.summer_training_results;
DROP POLICY IF EXISTS "isolate_results_by_gov" ON public.summer_training_results;

CREATE POLICY "summer_training_results_select_secure" ON public.summer_training_results
FOR SELECT TO authenticated
USING (
    public.get_my_admin_role() IN ('developer', 'general')
    OR (
        (
            public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
            OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_training_supervisor = true)
        )
        AND EXISTS (
            SELECT 1 FROM public.summer_training_students s
            JOIN public.profiles p ON p.id = s.supervisor_id
            WHERE s.id = summer_training_results.student_id AND p.governorate = public.get_my_governorate()
        )
    )
);

CREATE POLICY "summer_training_results_write_secure" ON public.summer_training_results
FOR ALL TO authenticated
USING (
    public.get_my_admin_role() IN ('developer', 'general')
    OR (
        (
            public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
            OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_training_supervisor = true)
        )
        AND EXISTS (
            SELECT 1 FROM public.summer_training_students s
            JOIN public.profiles p ON p.id = s.supervisor_id
            WHERE s.id = summer_training_results.student_id AND p.governorate = public.get_my_governorate()
        )
    )
)
WITH CHECK (
    public.get_my_admin_role() IN ('developer', 'general')
    OR (
        (
            public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
            OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_training_supervisor = true)
        )
        AND EXISTS (
            SELECT 1 FROM public.summer_training_students s
            JOIN public.profiles p ON p.id = s.supervisor_id
            WHERE s.id = summer_training_results.student_id AND p.governorate = public.get_my_governorate()
        )
    )
);

-- ----------------------------------------------------------------------------
-- 14. C26: Restrict get_active_visitors_by_range & get_admin_stats_v1 to admins + same governorate
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_active_visitors_by_range(p_start_date date, p_end_date date, p_governorate text DEFAULT 'karbala'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
    v_admin_role TEXT;
    v_gov TEXT;
    v_effective_gov TEXT;
    v_start_ts TIMESTAMPTZ;
    v_end_ts TIMESTAMPTZ;
    v_total_staff INT;
    v_total_active INT;
    v_inactive_count INT;
    v_pwa_count INT;
    v_browser_count INT;
    v_visitors JSONB;
    v_inactive JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT role, admin_role, governorate INTO v_role, v_admin_role, v_gov
    FROM public.profiles WHERE id = v_uid;

    IF COALESCE(v_role, '') <> 'admin' AND v_admin_role IS NULL THEN
        RAISE EXCEPTION 'غير مصرح لك بالوصول إلى إحصائيات الإدارة' USING ERRCODE = '42501';
    END IF;

    v_effective_gov := CASE
        WHEN v_admin_role IN ('developer', 'general') THEN p_governorate
        ELSE v_gov
    END;

    v_start_ts := (p_start_date::text || ' 00:00:00+03')::TIMESTAMPTZ;
    v_end_ts := ((p_end_date + 1)::text || ' 00:00:00+03')::TIMESTAMPTZ;

    WITH active_staff AS (
        SELECT
            p.id AS user_id,
            p.full_name,
            p.dept_text,
            p.section_text,
            p.unit_text,
            CASE
                WHEN p.dept_text = 'كربلاء' AND p.section_text IS NOT NULL AND TRIM(p.section_text) != '' THEN
                    'كربلاء / ' || TRIM(p.section_text) ||
                    CASE WHEN p.unit_text IS NOT NULL AND TRIM(p.unit_text) != '' THEN ' / ' || TRIM(p.unit_text) ELSE '' END
                WHEN p.dept_text IS NOT NULL AND TRIM(p.dept_text) != '' AND p.section_text IS NOT NULL AND TRIM(p.section_text) != '' THEN
                    TRIM(p.dept_text) || ' / ' || TRIM(p.section_text) ||
                    CASE WHEN p.unit_text IS NOT NULL AND TRIM(p.unit_text) != '' THEN ' / ' || TRIM(p.unit_text) ELSE '' END
                WHEN p.dept_text IS NOT NULL AND TRIM(p.dept_text) != '' THEN
                    TRIM(p.dept_text)
                WHEN p.section_text IS NOT NULL AND TRIM(p.section_text) != '' THEN
                    'كربلاء / ' || TRIM(p.section_text)
                ELSE 'مديرية اتصالات كربلاء'
            END AS workplace
        FROM public.profiles p
        WHERE (v_effective_gov IS NULL OR p.governorate = v_effective_gov)
          AND COALESCE(p.role, 'user') <> 'kiosk'
          AND (p.is_retired IS FALSE OR p.is_retired IS NULL)
    ),
    period_logs AS (
        SELECT
            l.user_id,
            MAX(l.login_at) AS last_login_at,
            COUNT(l.id) AS visit_count,
            (ARRAY_AGG(COALESCE(l.is_pwa, false) ORDER BY l.login_at DESC))[1] AS is_pwa
        FROM public.login_logs l
        WHERE l.login_at >= v_start_ts AND l.login_at < v_end_ts
        GROUP BY l.user_id
    ),
    historical_last_seen AS (
        SELECT l.user_id, MAX(l.login_at) AS last_seen_at
        FROM public.login_logs l
        GROUP BY l.user_id
    ),
    active_visitors AS (
        SELECT
            s.user_id, s.full_name, s.dept_text, s.section_text, s.unit_text, s.workplace,
            pl.last_login_at, pl.visit_count, COALESCE(pl.is_pwa, false) AS is_pwa
        FROM active_staff s
        INNER JOIN period_logs pl ON s.user_id = pl.user_id
    ),
    inactive_staff AS (
        SELECT
            s.user_id, s.full_name, s.dept_text, s.section_text, s.unit_text, s.workplace,
            hl.last_seen_at, 0 AS visit_count, false AS is_pwa
        FROM active_staff s
        LEFT JOIN period_logs pl ON s.user_id = pl.user_id
        LEFT JOIN historical_last_seen hl ON s.user_id = hl.user_id
        WHERE pl.user_id IS NULL
    )
    SELECT
        (SELECT COUNT(*) FROM active_staff),
        (SELECT COUNT(*) FROM active_visitors),
        (SELECT COUNT(*) FROM inactive_staff),
        (SELECT COUNT(*) FROM active_visitors WHERE is_pwa = true),
        (SELECT COUNT(*) FROM active_visitors WHERE is_pwa = false),
        COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'user_id', user_id, 'full_name', full_name, 'dept_text', dept_text,
                'section_text', section_text, 'unit_text', unit_text, 'workplace', workplace,
                'last_login_at', last_login_at, 'visit_count', visit_count, 'is_pwa', is_pwa
            ) ORDER BY last_login_at DESC)
            FROM active_visitors
        ), '[]'::jsonb),
        COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'user_id', user_id, 'full_name', full_name, 'dept_text', dept_text,
                'section_text', section_text, 'unit_text', unit_text, 'workplace', workplace,
                'last_seen_at', last_seen_at, 'visit_count', 0, 'is_pwa', false
            ) ORDER BY last_seen_at DESC NULLS LAST)
            FROM inactive_staff
        ), '[]'::jsonb)
    INTO v_total_staff, v_total_active, v_inactive_count, v_pwa_count, v_browser_count, v_visitors, v_inactive;

    RETURN jsonb_build_object(
        'total_staff', v_total_staff, 'total_visitors', v_total_active,
        'inactive_count', v_inactive_count, 'pwa_count', v_pwa_count,
        'browser_count', v_browser_count, 'visitors', v_visitors, 'inactive_users', v_inactive
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_active_visitors_by_range(date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_active_visitors_by_range(date, date, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_admin_stats_v1(p_governorate text DEFAULT 'karbala'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
    v_admin_role TEXT;
    v_gov TEXT;
    v_effective_gov TEXT;
    result JSONB;
    v_today_baghdad TEXT := TO_CHAR(NOW() AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD');
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT role, admin_role, governorate INTO v_role, v_admin_role, v_gov
    FROM public.profiles WHERE id = v_uid;

    IF COALESCE(v_role, '') <> 'admin' AND v_admin_role IS NULL THEN
        RAISE EXCEPTION 'غير مصرح لك بالوصول إلى إحصائيات الإدارة' USING ERRCODE = '42501';
    END IF;

    v_effective_gov := CASE
        WHEN v_admin_role IN ('developer', 'general') THEN p_governorate
        ELSE v_gov
    END;

    SELECT jsonb_build_object(
        'gender_dist', COALESCE((
            SELECT jsonb_object_agg(COALESCE(gender, 'unspecified'), count)
            FROM (
                SELECT gender, count(*) as count
                FROM public.profiles
                WHERE governorate = v_effective_gov
                  AND COALESCE(role, 'user') <> 'kiosk'
                  AND (is_retired IS FALSE OR is_retired IS NULL)
                GROUP BY gender
            ) g
        ), '{}'::jsonb),
        'birth_year_dist', COALESCE((
            SELECT jsonb_object_agg(birth_year, count)
            FROM (
                SELECT EXTRACT(YEAR FROM birth_date)::TEXT as birth_year, count(*) as count
                FROM public.profiles
                WHERE governorate = v_effective_gov
                  AND COALESCE(role, 'user') <> 'kiosk'
                  AND (is_retired IS FALSE OR is_retired IS NULL)
                  AND birth_date IS NOT NULL
                GROUP BY birth_year
                ORDER BY birth_year
            ) b
        ), '{}'::jsonb),
        'appointment_year_dist', COALESCE((
            SELECT jsonb_object_agg(app_year, count)
            FROM (
                SELECT EXTRACT(YEAR FROM (appointment_date::date))::TEXT as app_year, count(*) as count
                FROM public.profiles
                WHERE governorate = v_effective_gov
                  AND COALESCE(role, 'user') <> 'kiosk'
                  AND (is_retired IS FALSE OR is_retired IS NULL)
                  AND appointment_date IS NOT NULL
                  AND appointment_date ~ '^\d{4}-\d{2}-\d{2}$'
                GROUP BY app_year
                ORDER BY app_year
            ) a
        ), '{}'::jsonb),
        'login_activity', COALESCE((
            SELECT jsonb_agg(d)
            FROM (
                SELECT
                    TO_CHAR(COALESCE(l.login_at, l.created_at) AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD') as date,
                    count(*) as count,
                    count(DISTINCT l.user_id) as unique_users
                FROM public.login_logs l
                INNER JOIN public.profiles p ON p.id = l.user_id
                WHERE p.governorate = v_effective_gov
                  AND COALESCE(p.role, 'user') <> 'kiosk'
                  AND COALESCE(l.login_at, l.created_at) > NOW() - INTERVAL '30 days'
                GROUP BY 1
                ORDER BY 1
            ) d
        ), '[]'::jsonb),
        'today_logins', (
            SELECT count(*)
            FROM public.login_logs l
            INNER JOIN public.profiles p ON p.id = l.user_id
            WHERE p.governorate = v_effective_gov
              AND COALESCE(p.role, 'user') <> 'kiosk'
              AND TO_CHAR(COALESCE(l.login_at, l.created_at) AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD') = v_today_baghdad
        ),
        'today_unique_visitors', (
            SELECT count(DISTINCT l.user_id)
            FROM public.login_logs l
            INNER JOIN public.profiles p ON p.id = l.user_id
            WHERE p.governorate = v_effective_gov
              AND COALESCE(p.role, 'user') <> 'kiosk'
              AND TO_CHAR(COALESCE(l.login_at, l.created_at) AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD') = v_today_baghdad
        ),
        'retired_count', (
            SELECT count(*)
            FROM public.profiles
            WHERE governorate = v_effective_gov
              AND COALESCE(role, 'user') <> 'kiosk'
              AND is_retired IS TRUE
        )
    ) INTO result;

    RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_admin_stats_v1(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_stats_v1(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.modify_leave_request(p_request_id uuid, p_modification_type text, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_days_count integer DEFAULT NULL::integer, p_cut_date date DEFAULT NULL::date, p_cancellation_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID;
    v_request RECORD;
    v_first_supervisor UUID;
    v_emp_name TEXT;
    v_hr RECORD;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'غير مصرح: يجب تسجيل الدخول أولاً';
    END IF;

    PERFORM set_config('app.trusted_leave_rpc', 'true', true);

    SELECT * INTO v_request FROM public.leave_requests WHERE id = p_request_id;
    IF v_request IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود.');
    END IF;

    IF v_request.user_id::text != v_user_id::text THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعديل هذا الطلب.');
    END IF;

    SELECT full_name INTO v_emp_name FROM public.profiles WHERE id = v_user_id;

    IF p_modification_type = 'canceled' THEN
        UPDATE public.leave_requests
        SET cancellation_status = 'pending',
            modification_type = 'canceled',
            cancellation_reason = p_cancellation_reason
        WHERE id = p_request_id;

        IF v_request.approval_chain IS NOT NULL AND array_length(v_request.approval_chain, 1) > 0 THEN
            v_first_supervisor := (v_request.approval_chain)[1];
        ELSE
            v_first_supervisor := v_request.supervisor_id;
        END IF;

        UPDATE public.leave_requests
        SET current_approval_step = 1, supervisor_id = v_first_supervisor
        WHERE id = p_request_id;

        IF v_first_supervisor IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_first_supervisor, v_user_id, 'leave_request', 'طلب إلغاء إجازة',
                CASE WHEN v_first_supervisor = v_user_id
                    THEN 'السيد مدير المديرية . بما انه لا يوجد طبقة عليا في المديرية تستلم طلبك ... لذا يرجى الموافقة عليه بنفسك'
                    ELSE format('طلب الموظف (%s) إلغاء إجازته المعتمدة مسبقاً', COALESCE(v_emp_name, 'موظف'))
                END,
                jsonb_build_object('request_id', p_request_id, 'leave_type', v_request.leave_type, 'is_cancellation_request', true),
                NOW()
            );
        END IF;

        RETURN jsonb_build_object('success', true, 'message', 'تم تقديم طلب إلغاء الإجازة بنجاح.');

    ELSIF p_modification_type = 'cut' THEN
        IF p_cut_date IS NULL THEN
            RETURN jsonb_build_object('success', false, 'message', 'يرجى تحديد تاريخ المباشرة.');
        END IF;

        UPDATE public.leave_requests
        SET cut_status = 'pending',
            cut_date = p_cut_date,
            modification_type = 'cut'
        WHERE id = p_request_id;

        IF v_request.supervisor_id IS NOT NULL AND v_request.supervisor_id <> v_user_id THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_request.supervisor_id, v_user_id, 'leave_request', 'طلب قطع إجازة ومباشرة',
                format('قدم الموظف (%s) طلب قطع الإجازة والمباشرة بتاريخ %s.', COALESCE(v_emp_name, 'موظف'), p_cut_date),
                jsonb_build_object('request_id', p_request_id, 'leave_type', v_request.leave_type, 'is_cut_request', true, 'cut_date', p_cut_date),
                NOW()
            );
        END IF;

        FOR v_hr IN
            SELECT id FROM public.profiles
            WHERE (admin_role IN ('hr', 'hr_supervisor') OR role = 'hr_manager')
              AND id <> v_user_id
        LOOP
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_hr.id, v_user_id, 'leave_request', 'طلب قطع إجازة (للاعتماد)',
                format('قدم الموظف (%s) طلب قطع الإجازة والمباشرة بتاريخ %s (بانتظار اعتماد الموارد البشرية).', COALESCE(v_emp_name, 'موظف'), p_cut_date),
                jsonb_build_object('request_id', p_request_id, 'leave_type', v_request.leave_type, 'is_cut_request', true, 'cut_date', p_cut_date),
                NOW()
            );
        END LOOP;

        RETURN jsonb_build_object('success', true, 'message', 'تم تقديم طلب قطع الإجازة بنجاح.');

    ELSIF p_modification_type = 'edited' THEN
        IF v_request.approval_chain IS NOT NULL AND array_length(v_request.approval_chain, 1) > 0 THEN
            v_first_supervisor := (v_request.approval_chain)[1];
        ELSE
            v_first_supervisor := v_request.supervisor_id;
        END IF;

        UPDATE public.leave_requests
        SET start_date = COALESCE(p_start_date, start_date),
            end_date = COALESCE(p_end_date, end_date),
            days_count = GREATEST(COALESCE(p_days_count, days_count), 1),
            modification_type = 'edited',
            status = 'pending',
            leave_status = 'pending',
            current_approval_step = 1,
            supervisor_id = v_first_supervisor,
            is_read_by_employee = false
        WHERE id = p_request_id;

        IF v_first_supervisor IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_first_supervisor, v_user_id, 'leave_request', 'طلب إجازة معدل',
                'تم تعديل طلب إجازة وهو بانتظار موافقتك من جديد.',
                jsonb_build_object('request_id', p_request_id, 'leave_type', v_request.leave_type),
                NOW()
            );
        END IF;

        RETURN jsonb_build_object('success', true, 'message', 'تم التعديل وإرسال الطلب للموافقة من جديد.');
    ELSE
        RETURN jsonb_build_object('success', false, 'message', 'نوع التعديل غير صالح.');
    END IF;
END;
$function$;
