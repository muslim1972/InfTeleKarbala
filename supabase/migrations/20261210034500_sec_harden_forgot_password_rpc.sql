-- Migration: Harden rpc_handle_forgot_password to notification-only request (no external password reset / no plaintext password)
-- Date: 2026-12-10

CREATE OR REPLACE FUNCTION public.rpc_handle_forgot_password(
    p_username text,
    p_confirm boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_profile RECORD;
    v_last_request_time TIMESTAMPTZ;
    v_current_dept_id UUID;
    v_dept_id UUID;
    v_supervisor_id UUID;
    v_uniform_msg TEXT := 'إذا كان اسم المستخدم مسجلاً، فسيتم إشعار مسؤولك المباشر لمتابعة طلب استعادة كلمة المرور.';
BEGIN
    IF p_username IS NULL OR length(trim(p_username)) < 2 THEN
        RETURN jsonb_build_object('success', true, 'message', v_uniform_msg);
    END IF;

    SELECT id, username, full_name, department_id, governorate
    INTO v_user_profile
    FROM public.profiles
    WHERE lower(trim(username)) = lower(trim(p_username))
    LIMIT 1;

    -- Uniform timing & response if user not found (prevents user enumeration)
    IF NOT FOUND THEN
        PERFORM pg_sleep(0.04);
        RETURN jsonb_build_object('success', true, 'message', v_uniform_msg);
    END IF;

    -- Anti-DoS: 5-minute cooldown per account
    SELECT created_at INTO v_last_request_time
    FROM public.system_notifications
    WHERE sender_id = v_user_profile.id
      AND type = 'forgot_password'
      AND created_at > (now() - interval '5 minutes')
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_last_request_time IS NOT NULL THEN
        PERFORM pg_sleep(0.03);
        RETURN jsonb_build_object('success', true, 'message', v_uniform_msg);
    END IF;

    -- Determine direct supervisor through departmental hierarchy
    v_current_dept_id := v_user_profile.department_id;
    v_supervisor_id := NULL;

    WHILE v_current_dept_id IS NOT NULL LOOP
        SELECT manager_id, parent_id INTO v_supervisor_id, v_dept_id
        FROM public.departments
        WHERE id = v_current_dept_id;

        IF v_supervisor_id IS NOT NULL AND v_supervisor_id <> v_user_profile.id THEN
            EXIT;
        END IF;

        v_current_dept_id := v_dept_id;
    END LOOP;

    -- Fallback to governorate general manager or developer
    IF v_supervisor_id IS NULL OR v_supervisor_id = v_user_profile.id THEN
        SELECT id INTO v_supervisor_id
        FROM public.profiles
        WHERE admin_role IN ('developer', 'general')
          AND (governorate = v_user_profile.governorate OR admin_role = 'developer')
        ORDER BY (admin_role = 'general') DESC, (admin_role = 'developer') DESC
        LIMIT 1;
    END IF;

    -- Notification-only request: DO NOT reset password from unauthenticated endpoint or store plaintext password
    IF v_supervisor_id IS NOT NULL THEN
        INSERT INTO public.system_notifications (
            recipient_id,
            sender_id,
            type,
            title,
            content,
            metadata
        ) VALUES (
            v_supervisor_id,
            v_user_profile.id,
            'forgot_password',
            'طلب استعادة كلمة المرور',
            'طلب الموظف ' || v_user_profile.full_name || ' (@' || v_user_profile.username || ') إعادة تعيين كلمة المرور — يرجى التحقق من هويته وتعيين كلمة مرور جديدة من لوحة الإدارة.',
            jsonb_build_object(
                'employee_name', v_user_profile.full_name,
                'employee_id', v_user_profile.id,
                'request_only', true
            )
        );
    END IF;

    RETURN jsonb_build_object('success', true, 'message', v_uniform_msg);

EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', true, 'message', v_uniform_msg);
END;
$function$;

-- Purge any legacy plaintext passwords stored in profiles.password
UPDATE public.profiles
SET password = NULL
WHERE password IS NOT NULL;

NOTIFY pgrst, 'reload schema';
