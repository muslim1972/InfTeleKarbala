-- Migration: Close remaining security gaps C15, C20, C25
-- Date: 2026-12-10

-- ============================================================================
-- 1. C15: Fix gen_salt search_path in admin_set_kiosk_password & harden rpc_handle_forgot_password
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_set_kiosk_password(p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_kiosk_user uuid;
BEGIN
    IF NOT public.is_privileged_user() THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك');
    END IF;
    IF p_password IS NULL OR length(p_password) < 8 THEN
        RETURN jsonb_build_object('success', false, 'message', 'كلمة السر يجب أن تكون 8 أحرف على الأقل');
    END IF;
    SELECT id INTO v_kiosk_user FROM public.profiles WHERE role = 'kiosk' LIMIT 1;
    IF v_kiosk_user IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'حساب خدمة الكيوسك غير موجود');
    END IF;

    UPDATE auth.users
    SET encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE id = v_kiosk_user;

    DELETE FROM auth.sessions WHERE user_id = v_kiosk_user;

    RETURN jsonb_build_object('success', true, 'message', 'تم تعيين كلمة سر الكيوسك');
END;
$function$;

-- ============================================================================
-- 2. C20 (Part A): Allow secure_change_password / rpc_handle_forgot_password
--    to update only password_hash, password, auth_revoked_at via trusted GUC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_actor_base_role TEXT;
    v_actor_role TEXT;
    v_actor_gov TEXT;
    v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
    v_trusted_schedule_rpc BOOLEAN := (COALESCE(current_setting('app.trusted_schedule_rpc', true), '') = 'true');
    v_trusted_password_rpc BOOLEAN := (COALESCE(current_setting('app.trusted_password_rpc', true), '') = 'true');
BEGIN
    IF v_actor_id IS NULL OR v_jwt_role = 'service_role' THEN
        RETURN NEW;
    END IF;

    -- Allow trusted password RPC to update only password fields for the caller's own row
    IF TG_OP = 'UPDATE' AND v_trusted_password_rpc AND OLD.id = v_actor_id THEN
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
            AND NEW.department_id IS NOT DISTINCT FROM OLD.department_id
            AND NEW.work_schedule_id IS NOT DISTINCT FROM OLD.work_schedule_id
            AND NEW.is_retired IS NOT DISTINCT FROM OLD.is_retired
            AND NEW.primary_device_id IS NOT DISTINCT FROM OLD.primary_device_id
        ) THEN
            RETURN NEW;
        END IF;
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
        IF (
            (NEW.admin_role IS DISTINCT FROM OLD.admin_role AND NEW.admin_role IS NOT NULL)
            OR (NEW.role = 'admin' AND OLD.role IS DISTINCT FROM 'admin')
            OR (NEW.governorate IS DISTINCT FROM OLD.governorate)
            OR (NEW.auth_revoked_at IS DISTINCT FROM OLD.auth_revoked_at)
        ) THEN
            RAISE EXCEPTION 'Unauthorized elevation of administrative privileges or governorate' USING ERRCODE = '42501';
        END IF;
        IF v_actor_gov IS NOT NULL AND OLD.governorate IS DISTINCT FROM v_actor_gov THEN
            RAISE EXCEPTION 'Cross-governorate profile modification is forbidden' USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.secure_change_password(p_new_password text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_new_password IS NULL OR length(trim(p_new_password)) < 8 THEN
    RAISE EXCEPTION 'Password too short (minimum 8 characters)' USING ERRCODE = '22000';
  END IF;

  PERFORM set_config('app.trusted_password_rpc', 'true', true);

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
      updated_at = now()
  WHERE id = v_uid;

  UPDATE public.profiles
  SET password_hash = public.hash_password(p_new_password),
      password = NULL,
      updated_at = now(),
      auth_revoked_at = clock_timestamp()
  WHERE id = v_uid;

  PERFORM public.revoke_user_sessions(v_uid);

  RETURN true;
END;
$function$;

-- ============================================================================
-- 3. C20 (Part B): Harden submit_attendance_record_secure against fake codes & mass-assignment
-- ============================================================================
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

    -- Regular employees cannot invoke submit_attendance_record_secure directly; must go through Kiosk or privileged admin
    IF NOT v_is_privileged AND NOT v_is_kiosk THEN
        RAISE EXCEPTION 'غير مصرح: تسجيل البصمة متاح عبر جهاز الكيوسك المعتمد أو المشرف المخوّل فقط' USING ERRCODE = '42501';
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

    -- Strict Kiosk validation
    IF v_is_kiosk AND NOT v_is_privileged THEN
        IF p_kiosk_code IS NULL OR NOT public.kiosk_device_check(p_kiosk_code) THEN
            RAISE EXCEPTION 'غير مصرح: رمز طرفية البصمة غير صالح أو موقوف' USING ERRCODE = '42501';
        END IF;

        SELECT governorate INTO v_device_gov
        FROM public.kiosk_devices
        WHERE activation_code = trim(upper(p_kiosk_code)) AND is_active = true
        LIMIT 1;

        IF v_device_gov IS NOT NULL AND v_emp_gov IS NOT NULL AND v_device_gov <> v_emp_gov THEN
            RAISE EXCEPTION 'غير مصرح: الموظف لا ينتمي إلى محافظة هذه الطرفية' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF NOT v_is_privileged THEN
        -- Strip mass-assignable privileged fields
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
            -- Preserve existing check_in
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
            check_out_is_virtual = CASE WHEN v_is_privileged AND v_sanitized_updates ? 'check_out_is_virtual' THEN (v_sanitized_updates->>'check_out_is_virtual')::boolean ELSE check_out_is_virtual END,
            check_out_virtual_reason = CASE WHEN v_is_privileged AND v_sanitized_updates ? 'check_out_virtual_reason' THEN v_sanitized_updates->>'check_out_virtual_reason' ELSE check_out_virtual_reason END,
            notes = CASE WHEN v_sanitized_updates ? 'notes' THEN v_sanitized_updates->>'notes' ELSE notes END,
            admin_notes = CASE WHEN v_is_privileged AND v_sanitized_updates ? 'admin_notes' THEN v_sanitized_updates->>'admin_notes' ELSE admin_notes END,
            status = CASE WHEN v_sanitized_updates ? 'status' THEN v_sanitized_updates->>'status' ELSE status END,
            is_device_pending = CASE WHEN v_sanitized_updates ? 'is_device_pending' THEN (v_sanitized_updates->>'is_device_pending')::boolean ELSE is_device_pending END,
            raw_punches = CASE WHEN v_sanitized_updates ? 'raw_punches' THEN v_sanitized_updates->'raw_punches' ELSE raw_punches END,
            overtime_minutes = CASE WHEN v_is_privileged AND v_sanitized_updates ? 'overtime_minutes' THEN (v_sanitized_updates->>'overtime_minutes')::integer ELSE overtime_minutes END,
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
            CASE WHEN v_is_privileged AND v_sanitized_updates ? 'department_id' THEN NULLIF(v_sanitized_updates->>'department_id', '')::uuid ELSE v_emp_dept_id END,
            CASE WHEN v_is_privileged AND v_sanitized_updates ? 'work_schedule_id' THEN NULLIF(v_sanitized_updates->>'work_schedule_id', '')::uuid ELSE v_emp_schedule_id END,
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
            CASE WHEN v_is_privileged THEN COALESCE((v_sanitized_updates->>'overtime_minutes')::integer, 0) ELSE 0 END,
            v_now,
            v_now
        )
        RETURNING to_jsonb(attendance_records.*) INTO v_result;
    END IF;
    RETURN v_result;
END;
$function$;

-- ============================================================================
-- 4. C25: Harden summer_training_students, summer_training_questions,
--    create_training_student, get_random_training_questions, and add submit_training_exam
-- ============================================================================
DROP POLICY IF EXISTS "Enable all for auth" ON public.summer_training_students;
DROP POLICY IF EXISTS "Enable read access for auth and anon" ON public.summer_training_students;
DROP POLICY IF EXISTS "Enable read access for authenticated users only" ON public.summer_training_students;
DROP POLICY IF EXISTS "isolate_students_by_gov" ON public.summer_training_students;
DROP POLICY IF EXISTS "summer_training_students_select_secure" ON public.summer_training_students;
DROP POLICY IF EXISTS "summer_training_students_write_secure" ON public.summer_training_students;

ALTER TABLE public.summer_training_students ENABLE ROW LEVEL SECURITY;

CREATE POLICY "summer_training_students_select_secure"
ON public.summer_training_students
FOR SELECT TO authenticated
USING (
    (public.get_my_admin_role() IN ('developer', 'general'))
    OR (
        (
            public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
            OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_training_supervisor = true)
        )
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = summer_training_students.supervisor_id
              AND p.governorate = public.get_my_governorate()
        )
    )
);

CREATE POLICY "summer_training_students_write_secure"
ON public.summer_training_students
FOR ALL TO authenticated
USING (
    (public.get_my_admin_role() IN ('developer', 'general'))
    OR (
        (
            public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
            OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_training_supervisor = true)
        )
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = summer_training_students.supervisor_id
              AND p.governorate = public.get_my_governorate()
        )
    )
)
WITH CHECK (
    (public.get_my_admin_role() IN ('developer', 'general'))
    OR (
        (
            public.get_my_admin_role() IN ('hr', 'hr_supervisor', 'it_supervisor')
            OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_training_supervisor = true)
        )
        AND EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = summer_training_students.supervisor_id
              AND p.governorate = public.get_my_governorate()
        )
    )
);

ALTER TABLE public.summer_training_questions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "summer_training_questions_admin_all" ON public.summer_training_questions;
CREATE POLICY "summer_training_questions_admin_all"
ON public.summer_training_questions
FOR ALL TO authenticated
USING (
    public.get_my_admin_role() IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor')
    OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_training_supervisor = true)
)
WITH CHECK (
    public.get_my_admin_role() IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor')
    OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_training_supervisor = true)
);

CREATE OR REPLACE FUNCTION public.create_training_student(
    p_full_name text,
    p_username text,
    p_password text,
    p_institution_name text,
    p_training_location text,
    p_trainer_name text,
    p_supervisor_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_is_allowed boolean := false;
    v_my_role text;
    v_my_gov text;
    v_sup_gov text;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT
        CASE WHEN admin_role = 'it_supervisor' THEN 'developer' ELSE admin_role END,
        governorate,
        (admin_role IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor') OR COALESCE(is_training_supervisor, false))
    INTO v_my_role, v_my_gov, v_is_allowed
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT COALESCE(v_is_allowed, false) THEN
        RAISE EXCEPTION 'غير مصرح لك بإنشاء حسابات متدربين' USING ERRCODE = '42501';
    END IF;

    IF v_my_role NOT IN ('developer', 'general') THEN
        SELECT governorate INTO v_sup_gov FROM public.profiles WHERE id = p_supervisor_id;
        IF v_sup_gov IS DISTINCT FROM v_my_gov THEN
            RAISE EXCEPTION 'غير مصرح بإنشاء متدرب لمحافظة أخرى' USING ERRCODE = '42501';
        END IF;
    END IF;

    INSERT INTO public.summer_training_students (
        full_name,
        username,
        password_hash,
        institution_name,
        training_location,
        trainer_name,
        supervisor_id
    ) VALUES (
        p_full_name,
        p_username,
        extensions.crypt(p_password, extensions.gen_salt('bf')),
        p_institution_name,
        p_training_location,
        p_trainer_name,
        p_supervisor_id
    );
END;
$function$;

-- Shuffle options server-side so option_1 is NOT always the correct answer
CREATE OR REPLACE FUNCTION public.get_random_training_questions()
RETURNS TABLE(
    id uuid,
    question_text text,
    option_1 text,
    option_2 text,
    option_3 text,
    option_4 text,
    level character varying
)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
WITH picked AS (
    (SELECT q.id, q.question_text, q.option_1, q.option_2, q.option_3, q.option_4, q.level FROM public.summer_training_questions q WHERE q.level = 'E' ORDER BY random() LIMIT 15)
    UNION ALL
    (SELECT q.id, q.question_text, q.option_1, q.option_2, q.option_3, q.option_4, q.level FROM public.summer_training_questions q WHERE q.level = 'M' ORDER BY random() LIMIT 15)
    UNION ALL
    (SELECT q.id, q.question_text, q.option_1, q.option_2, q.option_3, q.option_4, q.level FROM public.summer_training_questions q WHERE q.level = 'A' ORDER BY random() LIMIT 20)
),
shuffled AS (
    SELECT
        p.id,
        p.question_text,
        p.level,
        ARRAY(
            SELECT opt
            FROM unnest(ARRAY[p.option_1, p.option_2, p.option_3, p.option_4]) AS opt
            ORDER BY random()
        ) AS opts
    FROM picked p
)
SELECT
    s.id,
    s.question_text,
    s.opts[1] AS option_1,
    s.opts[2] AS option_2,
    s.opts[3] AS option_3,
    s.opts[4] AS option_4,
    s.level
FROM shuffled s;
$function$;

-- Server-side exam grading & submission RPC
CREATE OR REPLACE FUNCTION public.submit_training_exam(
    p_student_id uuid,
    p_attempt_number integer,
    p_started_at timestamptz,
    p_duration_seconds numeric,
    p_answers jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_student_exists boolean;
    v_existing_attempts integer;
    v_item jsonb;
    v_q_id uuid;
    v_selected text;
    v_correct_text text;
    v_correct_count integer := 0;
    v_total_questions integer := 0;
    v_score integer := 0;
    v_grade text;
    v_review jsonb := '[]'::jsonb;
BEGIN
    IF p_student_id IS NULL OR p_answers IS NULL OR jsonb_typeof(p_answers) <> 'array' THEN
        RAISE EXCEPTION 'بيانات الاختبار غير صالحة';
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.summer_training_students WHERE id = p_student_id)
    INTO v_student_exists;

    IF NOT v_student_exists THEN
        RAISE EXCEPTION 'المتدرب غير موجود';
    END IF;

    SELECT COUNT(*) INTO v_existing_attempts
    FROM public.summer_training_results
    WHERE student_id = p_student_id;

    IF v_existing_attempts >= 5 THEN
        RAISE EXCEPTION 'تم استنفاد الحد الأقصى لمحاولات الاختبار';
    END IF;

    v_total_questions := jsonb_array_length(p_answers);

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_answers)
    LOOP
        v_q_id := NULLIF(v_item->>'question_id', '')::uuid;
        v_selected := v_item->>'selected_answer';
        v_correct_text := NULL;
        IF v_q_id IS NOT NULL THEN
            SELECT option_1 INTO v_correct_text
            FROM public.summer_training_questions
            WHERE id = v_q_id;
            IF FOUND AND v_selected IS NOT NULL AND v_correct_text = v_selected THEN
                v_correct_count := v_correct_count + 1;
            END IF;
        END IF;
        v_review := v_review || jsonb_build_array(
            jsonb_build_object(
                'question_id', v_q_id,
                'correct_answer', v_correct_text,
                'is_correct', (v_correct_text IS NOT NULL AND v_selected IS NOT NULL AND v_correct_text = v_selected)
            )
        );
    END LOOP;

    v_score := v_correct_count * 2;
    v_grade := CASE WHEN v_score >= 70 THEN 'good' ELSE 'acceptable' END;

    INSERT INTO public.summer_training_results (
        student_id,
        score,
        total_questions,
        attempt_number,
        started_at,
        completed_at,
        duration_seconds,
        exam_details
    ) VALUES (
        p_student_id,
        v_score,
        v_total_questions,
        COALESCE(p_attempt_number, v_existing_attempts + 1),
        COALESCE(p_started_at, now()),
        now(),
        p_duration_seconds,
        jsonb_build_object('answers', p_answers, 'server_graded', true, 'correct_count', v_correct_count)
    );

    UPDATE public.summer_training_students
    SET exam_grade = v_grade
    WHERE id = p_student_id;

    RETURN jsonb_build_object(
        'success', true,
        'score', v_score,
        'correct_count', v_correct_count,
        'total_questions', v_total_questions,
        'grade', v_grade,
        'review', v_review
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_training_student(text, text, text, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_training_student(text, text, text, text, text, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_random_training_questions() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_training_exam(uuid, integer, timestamptz, numeric, jsonb) TO anon, authenticated;

-- Ensure service accounts (kiosk/visitor) NEVER carry an admin_role
UPDATE public.profiles
SET admin_role = NULL
WHERE role IN ('kiosk', 'visitor')
  AND admin_role IS NOT NULL;

NOTIFY pgrst, 'reload schema';
