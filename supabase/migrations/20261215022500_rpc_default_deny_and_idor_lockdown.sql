-- D216: Default-Deny RPC Catalog Lockdown, C8 Rate-Limit/Oracle Elimination, and Cross-Governorate IDOR Closure
-- Date: 2026-12-15

BEGIN;

-- ============================================================================
-- 1. Default-Deny Future Functions for PUBLIC & anon
-- ============================================================================
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA itpc REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;

-- ============================================================================
-- 2. Revoke Direct REST Execution on Internal, Scheduled, Dead, and Legacy Leak Functions
-- ============================================================================
REVOKE ALL ON FUNCTION public.get_available_profiles() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_due_long_leave_deductions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.authenticate_user(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_password(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_rate_limit(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.core_settle_request_approval(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.core_dispatch_request_notifications(uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.evaluate_morning_shift_daily_attendance(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.process_daily_attendance() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.convert_cumulative_time() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_user_sessions(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_employee_exists_global(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_user_exists(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_promotion_lecturers() FROM PUBLIC, anon, authenticated;

-- Revoke anon on trigger functions and RLS helper
REVOKE ALL ON FUNCTION public.can_access_attendance_settings(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_attendance_settings(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.block_detached_employee_requests() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.trg_fn_fanout_duty_notif_to_deputy() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION itpc.sync_capacities_user_on_profile_change() FROM PUBLIC, anon;

-- ============================================================================
-- 3. Close C8 Rate-Limit Reset Bypass & Login Enumeration Oracle
-- ============================================================================
-- 3.A: update_rate_limit may ONLY be called by an authenticated user to clear THEIR OWN lock after real login
CREATE OR REPLACE FUNCTION public.update_rate_limit(
    p_identifier text,
    p_endpoint text DEFAULT 'login'::text,
    p_success boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_my_username text;
    v_my_job text;
BEGIN
    IF v_uid IS NULL OR NOT COALESCE(p_success, false) THEN
        RETURN;
    END IF;

    SELECT lower(trim(COALESCE(username, ''))), lower(trim(COALESCE(job_number, '')))
    INTO v_my_username, v_my_job
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    DELETE FROM public.api_rate_limits
    WHERE ip_address IN (
        v_my_username,
        'login:' || v_my_username,
        v_my_job,
        'login:' || v_my_job
    )
    AND ip_address <> ''
    AND ip_address <> 'login:';
END;
$function$;

REVOKE ALL ON FUNCTION public.update_rate_limit(text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_rate_limit(text, text, boolean) TO authenticated;

-- 3.B: get_login_profile returns uniform shape (synthetic non-existent email when username is unknown)
CREATE OR REPLACE FUNCTION public.get_login_profile(
    p_username text,
    p_password text
)
RETURNS TABLE(id uuid, job_number text, email text, real_email text, role text, full_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_clean_user text := lower(trim(COALESCE(p_username, '')));
    v_rate_key text;
    v_rec public.api_rate_limits%ROWTYPE;
    v_found_job text;
    v_synth_num text;
BEGIN
    IF length(v_clean_user) < 2 THEN
        RETURN;
    END IF;

    v_rate_key := 'login:' || v_clean_user;
    SELECT * INTO v_rec FROM public.api_rate_limits WHERE ip_address = v_rate_key;

    IF FOUND THEN
        IF v_rec.blocked_until > now() THEN
            RAISE EXCEPTION 'Blocked: تم حظرك مؤقتاً بسبب كثرة المحاولات. حاول مجدداً بعد 15 دقيقة.';
        END IF;

        IF now() - v_rec.last_attempt > interval '15 minutes' THEN
            UPDATE public.api_rate_limits
            SET attempts = 1, last_attempt = now(), blocked_until = NULL
            WHERE ip_address = v_rate_key;
        ELSIF v_rec.attempts >= 8 THEN
            UPDATE public.api_rate_limits
            SET blocked_until = now() + interval '15 minutes', last_attempt = now()
            WHERE ip_address = v_rate_key;
            RAISE EXCEPTION 'Blocked: تم حظرك مؤقتاً بسبب كثرة المحاولات. حاول مجدداً بعد 15 دقيقة.';
        ELSE
            UPDATE public.api_rate_limits
            SET attempts = attempts + 1, last_attempt = now()
            WHERE ip_address = v_rate_key;
        END IF;
    ELSE
        INSERT INTO public.api_rate_limits (ip_address, attempts, last_attempt)
        VALUES (v_rate_key, 1, now())
        ON CONFLICT (ip_address) DO UPDATE
        SET attempts = public.api_rate_limits.attempts + 1, last_attempt = now();
    END IF;

    IF v_clean_user ~ '^[0-9]+$' THEN
        RETURN QUERY SELECT
            NULL::uuid,
            NULL::text,
            (v_clean_user || '@inftele.com')::text,
            NULL::text,
            NULL::text,
            NULL::text;
        RETURN;
    END IF;

    SELECT lower(trim(p.job_number)) INTO v_found_job
    FROM public.profiles p
    WHERE (lower(trim(p.username)) = v_clean_user OR lower(trim(p.job_number)) = v_clean_user)
      AND COALESCE(p.role, '') NOT IN ('kiosk', 'visitor')
    LIMIT 1;

    IF v_found_job IS NOT NULL AND v_found_job <> '' THEN
        RETURN QUERY SELECT
            NULL::uuid,
            NULL::text,
            (v_found_job || '@inftele.com')::text,
            NULL::text,
            NULL::text,
            NULL::text;
        RETURN;
    END IF;

    -- Anti-enumeration: deterministic synthetic email guaranteed not to disclose existence
    v_synth_num := '99' || lpad(abs(('x' || substr(md5('inftele-c8-blind:' || v_clean_user), 1, 8))::bit(32)::int % 10000000)::text, 7, '0');
    RETURN QUERY SELECT
        NULL::uuid,
        NULL::text,
        (v_synth_num || '@inftele.com')::text,
        NULL::text,
        NULL::text,
        NULL::text;
END;
$function$;

-- ============================================================================
-- 4. Harden Kiosk Activation & Admin Management RPCs (Rate-Limit + One-Time Window + Governorate Scope + AAL2)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.kiosk_get_authorized_supervisors(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_clean_code text := trim(upper(COALESCE(p_code, '')));
    v_rate_key text := 'kiosk_sup_lookup:global';
    v_rec public.api_rate_limits%ROWTYPE;
    v_device public.kiosk_devices%ROWTYPE;
BEGIN
    SELECT * INTO v_rec FROM public.api_rate_limits WHERE ip_address = v_rate_key;
    IF FOUND AND v_rec.blocked_until > now() THEN
        RETURN jsonb_build_object('success', false, 'message', 'تم تعليق محاولات التفعيل مؤقتاً بسبب كثرة الأكواد الخاطئة. حاول بعد 15 دقيقة.');
    END IF;

    SELECT * INTO v_device
    FROM public.kiosk_devices
    WHERE activation_code = v_clean_code AND is_active = true;

    IF v_device.id IS NULL THEN
        INSERT INTO public.api_rate_limits (ip_address, attempts, last_attempt)
        VALUES (v_rate_key, 1, now())
        ON CONFLICT (ip_address) DO UPDATE
        SET attempts = CASE
                WHEN now() - public.api_rate_limits.last_attempt > interval '15 minutes' THEN 1
                ELSE public.api_rate_limits.attempts + 1
            END,
            blocked_until = CASE
                WHEN public.api_rate_limits.attempts + 1 >= 10 THEN now() + interval '15 minutes'
                ELSE NULL
            END,
            last_attempt = now();
        RETURN jsonb_build_object('success', false, 'message', 'رمز التفعيل غير صالح أو الجهاز موقوف');
    END IF;

    -- Prevent biometric descriptor harvesting using old already-activated Kiosk codes
    IF v_device.activated_at IS NOT NULL AND v_device.activated_at < now() - interval '15 minutes' THEN
        RETURN jsonb_build_object('success', false, 'message', 'هذه الطرفية مفعّلة مسبقاً؛ لإعادة تفعيلها على جهاز جديد يرجى تجديد رمز التفعيل من لوحة الإدارة');
    END IF;

    RETURN jsonb_build_object('success', true, 'supervisors', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'id', p.id,
            'full_name', p.full_name,
            'role_label', CASE
                WHEN p.admin_role = 'developer' THEN 'مطور النظام'
                WHEN p.admin_role = 'general' THEN 'مشرف عام'
                WHEN p.admin_role = 'biometric' THEN 'مشرف بصمة'
                WHEN p.has_kiosk_access = true THEN 'مشرف أكشاك البصمة'
                ELSE 'مشرف إدارة'
            END,
            'face_descriptor', p.face_descriptor
        ))
        FROM public.profiles p
        WHERE p.face_descriptor IS NOT NULL
          AND COALESCE(p.role, '') NOT IN ('kiosk', 'visitor')
          AND (
              p.admin_role IN ('developer', 'general', 'biometric')
              OR p.role = 'admin'
              OR p.has_kiosk_access = true
          )
          AND (p.governorate = v_device.governorate OR p.admin_role = 'developer')
    ), '[]'::jsonb));
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_regenerate_kiosk_code(p_device_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id uuid := auth.uid();
    v_caller_admin_role text;
    v_caller_gov text;
    v_has_kiosk boolean := false;
    v_new_code text;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_caller_id IS NULL OR NOT public.is_privileged_user() THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك');
    END IF;

    SELECT COALESCE(admin_role, ''), governorate, COALESCE(has_kiosk_access, false)
    INTO v_caller_admin_role, v_caller_gov, v_has_kiosk
    FROM public.profiles
    WHERE id = v_caller_id;

    v_new_code := 'KSK-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 10));

    UPDATE public.kiosk_devices
    SET activation_code = v_new_code,
        activated_at = NULL,
        activated_by_supervisor_id = NULL
    WHERE id = p_device_id
      AND (governorate = v_caller_gov OR v_caller_admin_role IN ('developer', 'it_supervisor'));

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الجهاز غير موجود أو خارج محافظتك');
    END IF;

    RETURN jsonb_build_object('success', true, 'activation_code', v_new_code);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_delete_kiosk_device(p_device_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id uuid := auth.uid();
    v_caller_admin_role text;
    v_caller_gov text;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_caller_id IS NULL OR NOT public.is_privileged_user() THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بحذف الطرفيات');
    END IF;

    SELECT COALESCE(admin_role, ''), governorate
    INTO v_caller_admin_role, v_caller_gov
    FROM public.profiles
    WHERE id = v_caller_id;

    DELETE FROM public.kiosk_devices
    WHERE id = p_device_id
      AND (governorate = v_caller_gov OR v_caller_admin_role IN ('developer', 'it_supervisor'));

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطرفية غير موجودة أو خارج محافظتك');
    END IF;

    RETURN jsonb_build_object('success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_kiosk_active(p_device_id uuid, p_active boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id uuid := auth.uid();
    v_caller_admin_role text;
    v_caller_gov text;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_caller_id IS NULL OR NOT public.is_privileged_user() THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك');
    END IF;

    SELECT COALESCE(admin_role, ''), governorate
    INTO v_caller_admin_role, v_caller_gov
    FROM public.profiles
    WHERE id = v_caller_id;

    UPDATE public.kiosk_devices
    SET is_active = COALESCE(p_active, NOT is_active)
    WHERE id = p_device_id
      AND (governorate = v_caller_gov OR v_caller_admin_role IN ('developer', 'it_supervisor'));

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الجهاز غير موجود أو خارج محافظتك');
    END IF;

    RETURN jsonb_build_object('success', true);
END;
$function$;

-- ============================================================================
-- 5. Harden Device Change / Notification RPCs Against Impersonation & Spam
-- ============================================================================
CREATE OR REPLACE FUNCTION public.submit_device_change_request(
    p_employee_id uuid,
    p_old_device_id text,
    p_new_device_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id UUID := auth.uid();
    v_caller_role TEXT;
    v_employee_name TEXT;
    v_employee_gov TEXT;
    v_admin_id UUID;
    v_req_id UUID;
BEGIN
    IF v_caller_id IS NULL OR p_employee_id IS DISTINCT FROM v_caller_id THEN
        RAISE EXCEPTION 'Unauthorized: cannot submit device change request for another employee' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), full_name, governorate
    INTO v_caller_role, v_employee_name, v_employee_gov
    FROM public.profiles
    WHERE id = v_caller_id;

    IF NOT FOUND OR v_caller_role IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'Unauthorized service account' USING ERRCODE = '42501';
    END IF;

    SELECT id INTO v_req_id
    FROM public.device_change_requests
    WHERE employee_id = v_caller_id
      AND new_device_id = p_new_device_id
      AND status = 'pending'
    LIMIT 1;

    IF v_req_id IS NULL THEN
        INSERT INTO public.device_change_requests (employee_id, old_device_id, new_device_id, status)
        VALUES (v_caller_id, p_old_device_id, p_new_device_id, 'pending')
        RETURNING id INTO v_req_id;
    ELSE
        RETURN;
    END IF;

    FOR v_admin_id IN
        SELECT id FROM public.profiles
        WHERE admin_role IN ('general', 'biometric')
          AND admin_role IS DISTINCT FROM 'developer'
          AND (governorate IS NULL OR governorate = v_employee_gov OR v_employee_gov IS NULL)
          AND id <> v_caller_id
    LOOP
        INSERT INTO public.system_notifications (
            recipient_id, type, title, content, metadata
        ) VALUES (
            v_admin_id,
            'device_mismatch',
            'تنبيه: تسجيل من جهاز غير معتمد',
            'قام الموظف (' || COALESCE(v_employee_name, 'موظف') || ') بتسجيل البصمة من جهاز غير معتمد، يرجى مراجعة طلب اعتماد الجهاز.',
            jsonb_build_object('request_id', v_req_id, 'employee_id', v_caller_id, 'type', 'device_change_request')
        );
    END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notify_device_mismatch(p_employee_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id UUID := auth.uid();
    v_caller_role TEXT;
    v_employee_name TEXT;
    v_employee_gov TEXT;
    v_admin_id UUID;
    v_count INTEGER := 0;
    v_recent BOOLEAN;
BEGIN
    IF v_caller_id IS NULL OR p_employee_id IS DISTINCT FROM v_caller_id THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), full_name, governorate
    INTO v_caller_role, v_employee_name, v_employee_gov
    FROM public.profiles
    WHERE id = v_caller_id;

    IF NOT FOUND OR v_caller_role IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    -- Anti-spam: 10-minute cooldown per employee
    SELECT EXISTS (
        SELECT 1 FROM public.system_notifications
        WHERE type = 'device_mismatch'
          AND metadata->>'employee_id' = v_caller_id::text
          AND created_at > now() - interval '10 minutes'
    ) INTO v_recent;

    IF v_recent THEN
        RETURN 0;
    END IF;

    FOR v_admin_id IN
        SELECT id FROM public.profiles
        WHERE admin_role IN ('general', 'biometric')
          AND admin_role IS DISTINCT FROM 'developer'
          AND (governorate IS NULL OR governorate = v_employee_gov OR v_employee_gov IS NULL)
          AND id <> v_caller_id
    LOOP
        INSERT INTO public.system_notifications (
            recipient_id, type, title, content, metadata
        ) VALUES (
            v_admin_id,
            'device_mismatch',
            'تنبيه: تسجيل من جهاز غير معتمد',
            'قام الموظف (' || COALESCE(v_employee_name, 'موظف') || ') بتسجيل البصمة من جهاز غير معتمد، يرجى مراجعة طلب اعتماد الجهاز.',
            jsonb_build_object('employee_id', v_caller_id)
        );
        v_count := v_count + 1;
    END LOOP;

    RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notify_admins_new_device(p_employee_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id UUID := auth.uid();
    v_caller_role TEXT;
    v_real_name TEXT;
    v_emp_gov TEXT;
    v_admin_id UUID;
BEGIN
    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), full_name, governorate
    INTO v_caller_role, v_real_name, v_emp_gov
    FROM public.profiles
    WHERE id = v_caller_id;

    IF NOT FOUND OR v_caller_role IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    FOR v_admin_id IN
        SELECT id FROM public.profiles
        WHERE role = 'admin'
          AND admin_role IN ('developer', 'general', 'biometric')
          AND (governorate = v_emp_gov OR admin_role = 'developer')
    LOOP
        INSERT INTO public.system_notifications (recipient_id, title, content)
        VALUES (
            v_admin_id,
            'تسجيل جهاز جديد',
            'قام الموظف (' || COALESCE(v_real_name, 'موظف') || ') بتسجيل جهازه لأول مرة بنجاح.'
        );
    END LOOP;
END;
$function$;

-- ============================================================================
-- 6. Harden Remaining Data & Lookup RPCs With Strict Role + Governorate Isolation
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_basic_profiles(p_user_ids uuid[])
RETURNS TABLE(id uuid, full_name text, job_number text, avatar_url text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_admin_role text;
    v_gov text;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(p.role, ''), COALESCE(p.admin_role, ''), p.governorate
    INTO v_role, v_admin_role, v_gov
    FROM public.profiles p
    WHERE p.id = v_uid;

    IF NOT FOUND OR v_role IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    IF p_user_ids IS NULL OR cardinality(p_user_ids) = 0 THEN
        RETURN;
    END IF;

    IF cardinality(p_user_ids) > 100 THEN
        p_user_ids := p_user_ids[1:100];
    END IF;

    RETURN QUERY
    SELECT p.id, p.full_name, p.job_number, p.avatar_url
    FROM public.profiles p
    WHERE p.id = ANY(p_user_ids)
      AND (p.governorate = v_gov OR v_admin_role IN ('developer', 'it_supervisor'));
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_unspecified_gender_profiles(p_governorate text DEFAULT 'karbala'::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_admin_role text;
    v_gov text;
    v_target_gov text;
    v_result jsonb;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), COALESCE(admin_role, ''), governorate
    INTO v_role, v_admin_role, v_gov
    FROM public.profiles
    WHERE id = v_uid;

    IF v_role IN ('kiosk', 'visitor') OR (v_role <> 'admin' AND v_admin_role = '') THEN
        RAISE EXCEPTION 'غير مصرح لك بالوصول إلى تقارير التدقيق الإداري' USING ERRCODE = '42501';
    END IF;

    IF v_admin_role IN ('developer', 'it_supervisor') THEN
        v_target_gov := COALESCE(NULLIF(trim(p_governorate), ''), v_gov);
    ELSE
        IF p_governorate IS NOT NULL AND trim(p_governorate) <> '' AND trim(p_governorate) <> v_gov THEN
            RAISE EXCEPTION 'غير مصرح بالاستعلام خارج محافظتك' USING ERRCODE = '42501';
        END IF;
        v_target_gov := v_gov;
    END IF;

    WITH raw_unspecified AS (
        SELECT
            p.id AS user_id,
            p.full_name,
            COALESCE(
                NULLIF(TRIM(
                    COALESCE(p.dept_text, '') ||
                    CASE
                        WHEN p.section_text IS NOT NULL AND TRIM(p.section_text) <> ''
                        THEN ' / ' || TRIM(p.section_text)
                        ELSE ''
                    END
                ), ''),
                NULLIF(TRIM(p.dept_text), ''),
                NULLIF(TRIM(p.section_text), ''),
                'مقر المديرية'
            ) AS workplace,
            MAX(l.login_at) AS last_login_at
        FROM public.profiles p
        LEFT JOIN public.login_logs l ON p.id = l.user_id
        WHERE p.governorate = v_target_gov
          AND COALESCE(p.role, 'user') NOT IN ('kiosk', 'visitor')
          AND COALESCE(p.is_retired, false) = false
          AND (p.gender IS NULL OR p.gender = 'unspecified' OR TRIM(p.gender) = '')
        GROUP BY p.id, p.full_name, p.dept_text, p.section_text
        ORDER BY p.dept_text ASC NULLS LAST, p.full_name ASC
    )
    SELECT jsonb_build_object(
        'total_count', (SELECT COUNT(*) FROM raw_unspecified),
        'profiles', COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'user_id', user_id,
                    'full_name', full_name,
                    'workplace', workplace,
                    'last_login_at', last_login_at
                )
            )
            FROM raw_unspecified
        ), '[]'::jsonb)
    ) INTO v_result;

    RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_promotion_users(
    supervisor_mode boolean,
    p_course_type text DEFAULT NULL::text,
    p_subject_name text DEFAULT NULL::text,
    p_governorate text DEFAULT NULL::text
)
RETURNS TABLE(id uuid, full_name text, job_number text, is_promotion_lecturer boolean, can_access_promotion boolean, promotion_course_type text, promotion_subject_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_admin_role text;
    v_gov text;
    v_is_lecturer boolean;
    v_can_promo boolean;
    v_target_gov text;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(p.role, ''), COALESCE(p.admin_role, ''), p.governorate, COALESCE(p.is_promotion_lecturer, false), COALESCE(p.can_access_promotion, false)
    INTO v_role, v_admin_role, v_gov, v_is_lecturer, v_can_promo
    FROM public.profiles p
    WHERE p.id = v_uid;

    IF NOT FOUND OR v_role IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    IF NOT (v_role = 'admin' OR v_admin_role <> '' OR v_is_lecturer OR v_can_promo) THEN
        RAISE EXCEPTION 'غير مصرح لك بعرض قوائم دورات الترفيع' USING ERRCODE = '42501';
    END IF;

    IF v_admin_role IN ('developer', 'it_supervisor') THEN
        v_target_gov := CASE WHEN p_governorate = 'all' THEN NULL ELSE COALESCE(p_governorate, v_gov) END;
    ELSE
        v_target_gov := v_gov;
    END IF;

    IF supervisor_mode THEN
        RETURN QUERY
        SELECT p.id, p.full_name, p.job_number, p.is_promotion_lecturer, p.can_access_promotion, p.promotion_course_type, p.promotion_subject_name
        FROM public.profiles p
        WHERE p.is_promotion_lecturer = true
          AND (v_target_gov IS NULL OR p.governorate = v_target_gov);
    ELSE
        IF p_course_type IS NOT NULL AND p_subject_name IS NOT NULL THEN
            RETURN QUERY
            SELECT p.id, p.full_name, p.job_number, p.is_promotion_lecturer, p.can_access_promotion, p.promotion_course_type, p.promotion_subject_name
            FROM public.profiles p
            WHERE p.can_access_promotion = true
              AND p.promotion_course_type = p_course_type
              AND p.promotion_subject_name = p_subject_name
              AND (v_target_gov IS NULL OR p.governorate = v_target_gov);
        ELSE
            RETURN QUERY
            SELECT p.id, p.full_name, p.job_number, p.is_promotion_lecturer, p.can_access_promotion, p.promotion_course_type, p.promotion_subject_name
            FROM public.profiles p
            WHERE p.can_access_promotion = true
              AND (v_target_gov IS NULL OR p.governorate = v_target_gov);
        END IF;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_promotion_candidates(
    search_term text,
    p_governorate text DEFAULT NULL::text
)
RETURNS TABLE(id uuid, full_name text, job_number text, role text, is_promotion_lecturer boolean, can_access_promotion boolean, promotion_course_type text, promotion_subject_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_admin_role text;
    v_gov text;
    v_is_lecturer boolean;
    v_target_gov text;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(p.role, ''), COALESCE(p.admin_role, ''), p.governorate, COALESCE(p.is_promotion_lecturer, false)
    INTO v_role, v_admin_role, v_gov, v_is_lecturer
    FROM public.profiles p
    WHERE p.id = v_uid;

    IF v_role IN ('kiosk', 'visitor') OR NOT (v_role = 'admin' OR v_admin_role IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor') OR v_is_lecturer) THEN
        RAISE EXCEPTION 'غير مصرح لك بالبحث في مرشحي الترفيع' USING ERRCODE = '42501';
    END IF;

    IF v_admin_role IN ('developer', 'it_supervisor') THEN
        v_target_gov := CASE WHEN p_governorate = 'all' THEN NULL ELSE COALESCE(p_governorate, v_gov) END;
    ELSE
        v_target_gov := v_gov;
    END IF;

    RETURN QUERY
    SELECT
        p.id, p.full_name, p.job_number, p.role,
        p.is_promotion_lecturer, p.can_access_promotion,
        p.promotion_course_type, p.promotion_subject_name
    FROM public.profiles p
    WHERE COALESCE(p.role, 'user') NOT IN ('kiosk', 'visitor')
      AND (p.full_name ILIKE '%' || COALESCE(search_term, '') || '%' OR p.job_number ILIKE COALESCE(search_term, '') || '%')
      AND (v_target_gov IS NULL OR p.governorate = v_target_gov)
    ORDER BY p.full_name ASC
    LIMIT 20;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_training_supervisors()
RETURNS TABLE(id uuid, full_name text, job_number text, is_training_supervisor boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_admin_role text;
    v_gov text;
    v_is_trn boolean;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(p.role, ''), COALESCE(p.admin_role, ''), p.governorate, COALESCE(p.is_training_supervisor, false)
    INTO v_role, v_admin_role, v_gov, v_is_trn
    FROM public.profiles p
    WHERE p.id = v_uid;

    IF v_role IN ('kiosk', 'visitor') OR NOT (v_role = 'admin' OR v_admin_role IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor') OR v_is_trn) THEN
        RAISE EXCEPTION 'غير مصرح لك بعرض مشرفي التدريب' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT p.id, p.full_name, p.job_number, p.is_training_supervisor
    FROM public.profiles p
    WHERE p.is_training_supervisor = true
      AND (p.governorate = v_gov OR v_admin_role IN ('developer', 'it_supervisor'))
    ORDER BY p.full_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_requests_tab_all_status(p_governorate text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_admin_role text;
    v_gov text;
    v_target_gov text;
    v_setting_key text;
    v_val jsonb;
    v_total integer := 0;
    v_enabled integer := 0;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), COALESCE(admin_role, ''), governorate
    INTO v_role, v_admin_role, v_gov
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_role IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    IF v_admin_role IN ('developer', 'it_supervisor') THEN
        v_target_gov := COALESCE(NULLIF(trim(p_governorate), ''), v_gov);
    ELSE
        v_target_gov := v_gov;
    END IF;

    v_setting_key := 'requests_tab_all_enabled_' || v_target_gov;

    SELECT value INTO v_val
    FROM public.app_settings
    WHERE key = v_setting_key;

    IF v_role = 'admin' OR v_admin_role <> '' THEN
        SELECT count(*), count(*) FILTER (WHERE can_view_requests = true)
        INTO v_total, v_enabled
        FROM public.profiles
        WHERE governorate = v_target_gov
          AND COALESCE(role, 'user') NOT IN ('kiosk', 'visitor');
    END IF;

    RETURN jsonb_build_object(
        'setting_enabled', COALESCE((v_val->>'enabled')::boolean, false),
        'total_employees', v_total,
        'enabled_employees', v_enabled
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.core_resolve_approval_chain(p_user_id uuid)
RETURNS TABLE(manager_id uuid, manager_name text, dept_id uuid, dept_name text, dept_level integer, step_order integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
    v_admin_role text;
    v_gov text;
    v_target_gov text;
    r record;
    used uuid[] := '{}';
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, ''), COALESCE(admin_role, ''), governorate
    INTO v_role, v_admin_role, v_gov
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR v_role IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    IF p_user_id IS DISTINCT FROM v_uid THEN
        SELECT governorate INTO v_target_gov FROM public.profiles WHERE id = p_user_id;
        IF v_admin_role NOT IN ('developer', 'it_supervisor')
           AND (v_target_gov IS DISTINCT FROM v_gov) THEN
            RAISE EXCEPTION 'Cross-governorate approval chain lookup forbidden' USING ERRCODE = '42501';
        END IF;
    END IF;

    FOR r IN SELECT * FROM public.reporting_path(p_user_id) WHERE lead_id IS NOT NULL ORDER BY depth LOOP
        IF NOT r.lead_id = ANY(used) THEN
            used := array_append(used, r.lead_id);
            manager_id := r.lead_id;
            SELECT p.full_name INTO manager_name FROM public.profiles p WHERE p.id = r.lead_id;
            dept_id := r.node; dept_name := r.label; dept_level := r.lvl; step_order := cardinality(used);
            RETURN NEXT;
        END IF;
        EXIT WHEN r.lvl <= 3;
    END LOOP;

    IF cardinality(used) = 0 THEN
        RETURN QUERY
        SELECT p.id, p.full_name::text, d.id, 'الإدارة العليا'::text, 1, 1
        FROM public.profiles p
        JOIN public.departments d ON d.id = p.department_id AND d.governorate = p.governorate
        WHERE p.id = p_user_id AND d.manager_id = p.id AND d.parent_id IS NULL AND d.level = 1;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.hash_password(password text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
BEGIN
    RETURN extensions.crypt(password, extensions.gen_salt('bf', 10));
END;
$function$;

REVOKE ALL ON FUNCTION public.hash_password(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hash_password(text) TO authenticated;

-- ============================================================================
-- 7. Strict Pre-Auth Anon Allowlist Across Entire Catalog (Defense-in-Depth)
--    Revoke PUBLIC/anon EXECUTE from every SECURITY DEFINER function NOT needed pre-login,
--    while preserving authenticated EXECUTE for normal post-login operations & RLS helpers.
-- ============================================================================
DO $$
DECLARE
    fn record;
BEGIN
    FOR fn IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('public', 'itpc')
          AND p.prosecdef = true
          AND has_function_privilege('anon', p.oid, 'EXECUTE')
          AND p.proname NOT IN (
              'get_server_time',
              'get_login_profile',
              'request_local_recovery',
              'redeem_staff_code',
              'rpc_handle_forgot_password',
              'verify_continuity_letter',
              'kiosk_get_authorized_supervisors',
              'authenticate_training_student',
              'get_random_training_questions',
              'submit_training_exam',
              'get_active_training_poll'
          )
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon;', fn.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated;', fn.sig);
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
