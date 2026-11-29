-- Migration: 20261129030000_sec06_instant_session_revocation.sql
-- Enforce immediate cross-device session termination on password change and revocation

-- 1. Ensure auth_revoked_at column exists in profiles
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS auth_revoked_at timestamptz DEFAULT now();

-- 2. Update protect_profile_privileged_columns to protect auth_revoked_at
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
    v_actor_id UUID := auth.uid();
    v_actor_role TEXT;
    v_actor_gov TEXT;
    v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
BEGIN
    IF v_actor_id IS NULL OR v_jwt_role = 'service_role' THEN
        RETURN NEW;
    END IF;

    SELECT
        CASE WHEN admin_role = 'it_supervisor' THEN 'developer' ELSE admin_role END,
        governorate
    INTO v_actor_role, v_actor_gov
    FROM public.profiles
    WHERE id = v_actor_id;

    IF TG_OP = 'INSERT' THEN
        IF v_actor_role NOT IN ('developer', 'general', 'hr') THEN
            RAISE EXCEPTION 'Unauthorized profile creation' USING ERRCODE = '42501';
        END IF;
        IF v_actor_role NOT IN ('developer', 'general') AND (NEW.role = 'admin' OR NEW.admin_role IN ('developer', 'general')) THEN
            RAISE EXCEPTION 'Unauthorized assignment of top administrative role' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    -- Update protections
    IF v_actor_role IS NULL OR v_actor_role NOT IN ('developer', 'general', 'hr', 'biometric', 'hr_supervisor', 'attendance_supervisor') THEN
        IF (
            NEW.role IS DISTINCT FROM OLD.role
            OR NEW.admin_role IS DISTINCT FROM OLD.admin_role
            OR NEW.supervisor_level IS DISTINCT FROM OLD.supervisor_level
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
            (NEW.admin_role IS DISTINCT FROM OLD.admin_role AND NEW.admin_role IN ('developer', 'general'))
            OR (NEW.role IS DISTINCT FROM OLD.role AND NEW.role = 'admin' AND v_actor_role <> 'hr')
            OR (NEW.governorate IS DISTINCT FROM OLD.governorate)
            OR NEW.auth_revoked_at IS DISTINCT FROM OLD.auth_revoked_at
        ) THEN
            RAISE EXCEPTION 'Unauthorized privilege escalation' USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- 3. Hardened revoke_user_sessions
CREATE OR REPLACE FUNCTION public.revoke_user_sessions(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN RETURN; END IF;

  -- A. Stamp auth_revoked_at on profile
  UPDATE public.profiles
  SET auth_revoked_at = clock_timestamp()
  WHERE id = p_user_id;

  -- B. Delete all refresh tokens
  DELETE FROM auth.refresh_tokens 
  WHERE session_id IN (SELECT id FROM auth.sessions WHERE user_id = p_user_id)
     OR user_id = p_user_id::text;

  -- C. Delete all sessions
  DELETE FROM auth.sessions 
  WHERE user_id = p_user_id;
END;
$$;

-- 4. Hardened secure_change_password
CREATE OR REPLACE FUNCTION public.secure_change_password(p_new_password text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_new_password IS NULL OR length(trim(p_new_password)) < 6 THEN
    RAISE EXCEPTION 'Password too short' USING ERRCODE = '22000';
  END IF;

  -- 1. Update auth.users
  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
      updated_at = now()
  WHERE id = v_uid;

  -- 2. Update public.profiles
  UPDATE public.profiles
  SET password_hash = public.hash_password(p_new_password),
      password = NULL,
      updated_at = now(),
      auth_revoked_at = clock_timestamp()
  WHERE id = v_uid;

  -- 3. Revoke all old sessions
  PERFORM public.revoke_user_sessions(v_uid);

  RETURN true;
END;
$$;

-- 5. Hardened get_own_profile with iat check and session check
CREATE OR REPLACE FUNCTION public.get_own_profile()
RETURNS SETOF public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
    v_row public.profiles;
    v_iat bigint;
    v_revoked_at timestamptz;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
    END IF;

    SELECT auth_revoked_at INTO v_revoked_at FROM public.profiles WHERE id = auth.uid();

    -- Check JWT iat against auth_revoked_at
    BEGIN
        v_iat := (auth.jwt() ->> 'iat')::bigint;
    EXCEPTION WHEN OTHERS THEN
        v_iat := NULL;
    END;

    IF v_iat IS NOT NULL AND v_revoked_at IS NOT NULL THEN
        IF to_timestamp(v_iat) < (v_revoked_at - interval '2 seconds') THEN
            RAISE EXCEPTION 'Session revoked. Please log in again.' USING ERRCODE = '42501';
        END IF;
    END IF;

    -- Verify active session exists in auth.sessions
    IF NOT EXISTS (SELECT 1 FROM auth.sessions WHERE user_id = auth.uid()) THEN
        RAISE EXCEPTION 'No active session. Please log in again.' USING ERRCODE = '42501';
    END IF;

    FOR v_row IN 
        SELECT * FROM public.profiles WHERE id = auth.uid()
    LOOP
        v_row.password_hash := NULL;
        v_row.password := NULL;
        RETURN NEXT v_row;
    END LOOP;
END;
$$;
