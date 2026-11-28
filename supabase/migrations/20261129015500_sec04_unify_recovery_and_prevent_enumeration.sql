-- ====================================================================
-- SEC-04: Prevent User Enumeration and Protect Account Recovery
-- Migration: 20261129015500_sec04_unify_recovery_and_prevent_enumeration.sql
-- Closes:
--   1. User Enumeration via rpc_handle_forgot_password and check_user_exists
--   2. Organizational hierarchy & supervisor name disclosure (v_supervisor_name)
--   3. Timing attacks and repeated reset DoS via cooldown rate limiting
--   4. Resolves extensions.gen_salt path resolution (SEC-05)
-- ====================================================================

-- 1. Revoke public/anon execution of check_user_exists
REVOKE EXECUTE ON FUNCTION public.check_user_exists(text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_user_exists(text, text) TO authenticated;

-- 2. Ensure pgcrypto extension is active in extensions schema
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 3. Hardened rpc_handle_forgot_password with uniform response and anti-timing
CREATE OR REPLACE FUNCTION public.rpc_handle_forgot_password(
    p_username text,
    p_confirm boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_user_profile RECORD;
    v_supervisor_id UUID;
    v_supervisor_name TEXT;
    v_temp_password TEXT;
    v_dept_id UUID;
    v_current_dept_id UUID;
    v_last_request_time TIMESTAMPTZ;
BEGIN
    IF p_username IS NULL OR length(trim(p_username)) < 2 THEN
        RETURN jsonb_build_object(
            'success', true, 
            'message', 'إذا كان اسم المستخدم مسجلاً، فسيتم إشعار مسؤولك المباشر برمز مؤقت.'
        );
    END IF;

    -- 1. Find user by username
    SELECT * INTO v_user_profile 
    FROM public.profiles 
    WHERE lower(trim(username)) = lower(trim(p_username));
    
    -- If user not found, equalize response time and return UNIFORM message
    IF NOT FOUND THEN
        PERFORM pg_sleep(0.04);
        RETURN jsonb_build_object(
            'success', true, 
            'message', 'إذا كان اسم المستخدم مسجلاً، فسيتم إشعار مسؤولك المباشر برمز مؤقت.'
        );
    END IF;

    -- 2. Anti-DoS: Cooldown of 5 minutes between requests for the same employee
    SELECT created_at INTO v_last_request_time
    FROM public.system_notifications
    WHERE sender_id = v_user_profile.id
      AND type = 'forgot_password'
      AND created_at > (now() - interval '5 minutes')
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_last_request_time IS NOT NULL THEN
        PERFORM pg_sleep(0.03);
        RETURN jsonb_build_object(
            'success', true, 
            'message', 'إذا كان اسم المستخدم مسجلاً، فسيتم إشعار مسؤولك المباشر برمز مؤقت.'
        );
    END IF;

    -- 3. Determine supervisor through departmental hierarchy
    v_current_dept_id := v_user_profile.department_id;
    v_supervisor_id := NULL;

    WHILE v_current_dept_id IS NOT NULL LOOP
        SELECT manager_id, parent_id INTO v_supervisor_id, v_dept_id 
        FROM public.departments 
        WHERE id = v_current_dept_id;

        IF v_supervisor_id IS NOT NULL AND v_supervisor_id != v_user_profile.id THEN
            EXIT;
        END IF;

        v_current_dept_id := v_dept_id;
    END LOOP;

    -- Fallback to top developer/general manager if no direct supervisor
    IF v_supervisor_id IS NULL OR v_supervisor_id = v_user_profile.id THEN
        SELECT id, full_name INTO v_supervisor_id, v_supervisor_name 
        FROM public.profiles 
        WHERE admin_role IN ('developer', 'general')
        ORDER BY (admin_role = 'developer') DESC
        LIMIT 1;
    ELSE
        SELECT full_name INTO v_supervisor_name FROM public.profiles WHERE id = v_supervisor_id;
    END IF;

    -- 4. Generate 6-digit random code
    v_temp_password := lpad(floor(random() * 1000000)::text, 6, '0');

    -- 5. Update Auth password using pgcrypto from extensions schema
    UPDATE auth.users 
    SET encrypted_password = extensions.crypt(v_temp_password, extensions.gen_salt('bf'))
    WHERE id = v_user_profile.id;

    -- 6. Update profiles password
    UPDATE public.profiles 
    SET password = v_temp_password
    WHERE id = v_user_profile.id;

    -- 7. Insert notification for supervisor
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
            'طلب كلمة مرور مؤقتة',
            'كلمة المرور المؤقتة للموظف ' || v_user_profile.full_name || ' هي: ' || v_temp_password,
            jsonb_build_object(
                'employee_name', v_user_profile.full_name,
                'temp_password', v_temp_password,
                'employee_id', v_user_profile.id
            )
        );
    END IF;

    -- 8. UNIFORM RESPONSE: Never return supervisor_name or employee_name to caller!
    RETURN jsonb_build_object(
        'success', true, 
        'message', 'إذا كان اسم المستخدم مسجلاً، فسيتم إشعار مسؤولك المباشر برمز مؤقت.'
    );

EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object(
        'success', true, 
        'message', 'إذا كان اسم المستخدم مسجلاً، فسيتم إشعار مسؤولك المباشر برمز مؤقت.'
    );
END;
$$;

-- Allow anon and authenticated to execute the hardened uniform forgot_password
GRANT EXECUTE ON FUNCTION public.rpc_handle_forgot_password(text, boolean) TO anon, authenticated;
