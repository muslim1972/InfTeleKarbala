-- ============================================================================
-- Migration: Enforce Strong Password Policy Server-Side (8+ chars, letter, digit, symbol)
-- Date: 2026-12-11
-- Architecture Decision: D195
-- Kernel: BE-CORE-02
-- ============================================================================

CREATE OR REPLACE FUNCTION public.core_validate_strong_password(p_password text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_pw text := btrim(COALESCE(p_password, ''));
BEGIN
    IF char_length(v_pw) < 8 THEN
        RAISE EXCEPTION 'كلمة المرور يجب أن تتكون من 8 مراتب على الأقل.' USING ERRCODE = '22000';
    END IF;
    IF v_pw !~ '[A-Za-zابتثجحخدذرزسشصضطظعغفقكلمنهويأإآؤئىةءگچپژڤ]' THEN
        RAISE EXCEPTION 'كلمة المرور يجب أن تحتوي على حرف واحد على الأقل.' USING ERRCODE = '22000';
    END IF;
    IF v_pw !~ '[0-9]' THEN
        RAISE EXCEPTION 'كلمة المرور يجب أن تحتوي على رقم واحد على الأقل.' USING ERRCODE = '22000';
    END IF;
    IF v_pw !~ '[^A-Za-z0-9[:space:]ابتثجحخدذرزسشصضطظعغفقكلمنهويأإآؤئىةءگچپژڤ]' THEN
        RAISE EXCEPTION 'كلمة المرور يجب أن تحتوي على رمز خاص واحد على الأقل (مثل @ أو # أو !).' USING ERRCODE = '22000';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.core_validate_strong_password(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.core_validate_strong_password(text) TO service_role;

CREATE OR REPLACE FUNCTION public.secure_change_password(p_new_password text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_clean_pw text := btrim(COALESCE(p_new_password, ''));
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    PERFORM public.core_validate_strong_password(v_clean_pw);

    PERFORM set_config('app.trusted_password_rpc', 'true', true);

    UPDATE auth.users
    SET encrypted_password = extensions.crypt(v_clean_pw, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE id = v_uid;

    UPDATE public.profiles
    SET password_hash = public.hash_password(v_clean_pw),
        password = NULL,
        updated_at = now(),
        auth_revoked_at = clock_timestamp()
    WHERE id = v_uid;

    PERFORM public.revoke_user_sessions(v_uid);

    RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_sync_user_auth__impl(p_user_id uuid, p_email text, p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_user_exists BOOLEAN;
    v_result JSONB;
    v_clean_pw text := btrim(COALESCE(p_password, ''));
BEGIN
    PERFORM public.core_validate_strong_password(v_clean_pw);

    SELECT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) INTO v_user_exists;

    IF v_user_exists THEN
        UPDATE auth.users
        SET
            encrypted_password = extensions.crypt(v_clean_pw, extensions.gen_salt('bf', 10)),
            email = p_email,
            updated_at = now()
        WHERE id = p_user_id;

        PERFORM public.revoke_user_sessions(p_user_id);

        v_result := jsonb_build_object('success', true, 'action', 'updated');
    ELSE
        INSERT INTO auth.users (
            id, instance_id, email, encrypted_password,
            raw_app_meta_data, raw_user_meta_data,
            created_at, updated_at, role, aud, confirmation_token
        ) VALUES (
            p_user_id, '00000000-0000-0000-0000-000000000000', p_email,
            extensions.crypt(v_clean_pw, extensions.gen_salt('bf', 10)),
            jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
            '{}'::jsonb,
            now(), now(), 'authenticated', 'authenticated', ''
        );

        v_result := jsonb_build_object('success', true, 'action', 'created');
    END IF;

    RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.change_password(p_user_id uuid, p_old_password text, p_new_password text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_hash text;
    v_caller public.profiles;
    v_target public.profiles;
    v_clean_pw text := btrim(COALESCE(p_new_password, ''));
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    PERFORM public.core_validate_strong_password(v_clean_pw);

    SELECT * INTO v_target FROM public.profiles WHERE id = p_user_id;
    IF v_target.id IS NULL THEN
        RAISE EXCEPTION 'User not found';
    END IF;

    IF auth.uid() = p_user_id THEN
        SELECT password_hash INTO v_hash FROM public.profiles WHERE id = p_user_id;
        IF v_hash IS NOT NULL AND NOT verify_password(p_old_password, v_hash) THEN
            RETURN false;
        END IF;
    ELSE
        SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
        IF coalesce(v_caller.admin_role, '') NOT IN ('developer', 'general', 'it_supervisor', 'hr') THEN
            RAISE EXCEPTION 'Unauthorized: only administrators can change other passwords' USING ERRCODE = '42501';
        END IF;

        IF coalesce(v_target.admin_role, '') IN ('developer', 'general') AND coalesce(v_caller.admin_role, '') != 'developer' THEN
            RAISE EXCEPTION 'Forbidden: cannot change credentials of top administrators' USING ERRCODE = '42501';
        END IF;

        IF coalesce(v_caller.admin_role, '') NOT IN ('developer', 'general') AND v_target.governorate IS DISTINCT FROM v_caller.governorate THEN
            RAISE EXCEPTION 'Forbidden: cross-governorate modification' USING ERRCODE = '42501';
        END IF;
    END IF;

    UPDATE auth.users
    SET encrypted_password = extensions.crypt(v_clean_pw, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE id = p_user_id;

    UPDATE public.profiles
    SET password_hash = public.hash_password(v_clean_pw),
        password = NULL,
        updated_at = now()
    WHERE id = p_user_id;

    PERFORM public.revoke_user_sessions(p_user_id);

    INSERT INTO public.activity_logs (user_id, action, target_table, details)
    VALUES (
        auth.uid(),
        'password_changed',
        'profiles',
        jsonb_build_object('target_user_id', p_user_id, 'by_admin', (auth.uid() != p_user_id))
    );

    RETURN true;
END;
$function$;

NOTIFY pgrst, 'reload schema';
