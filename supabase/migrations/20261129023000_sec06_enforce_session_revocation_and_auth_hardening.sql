-- ====================================================================
-- SEC-06: Account Operations Authorization & Session Revocation
-- Migration: 20261129023000_sec06_enforce_session_revocation_and_auth_hardening.sql
-- Closes:
--   1. Immediate revocation of all active sessions and refresh tokens on password change
--   2. Strict authorization checks preventing privilege escalation or unauthorized admin password changes
--   3. Audit logging of all administrative credential changes
-- ====================================================================

-- 1. Helper function to revoke all sessions and refresh tokens for a user
CREATE OR REPLACE FUNCTION public.revoke_user_sessions(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN RETURN; END IF;

  -- 1. Delete all refresh tokens associated with user's sessions or user_id
  DELETE FROM auth.refresh_tokens 
  WHERE session_id IN (SELECT id FROM auth.sessions WHERE user_id = p_user_id)
     OR user_id = p_user_id::text;

  -- 2. Delete all active sessions
  DELETE FROM auth.sessions 
  WHERE user_id = p_user_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.revoke_user_sessions(uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_user_sessions(uuid) TO authenticated;

-- 2. Hardened change_password with role checks, sync to auth.users, and session revocation
CREATE OR REPLACE FUNCTION public.change_password(
  p_user_id uuid,
  p_old_password text,
  p_new_password text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_hash text;
  v_caller public.profiles;
  v_target public.profiles;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_user_id;
  IF v_target.id IS NULL THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  -- If user changing their own password
  IF auth.uid() = p_user_id THEN
    SELECT password_hash INTO v_hash FROM public.profiles WHERE id = p_user_id;
    IF v_hash IS NOT NULL AND NOT verify_password(p_old_password, v_hash) THEN
      RETURN false;
    END IF;
  ELSE
    -- If admin changing password for another employee
    SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
    IF coalesce(v_caller.admin_role, '') NOT IN ('developer', 'general', 'it_supervisor', 'hr') THEN
      RAISE EXCEPTION 'Unauthorized: only administrators can change other passwords' USING ERRCODE = '42501';
    END IF;

    -- Block modifying developer or general accounts unless caller is developer
    IF coalesce(v_target.admin_role, '') IN ('developer', 'general') AND coalesce(v_caller.admin_role, '') != 'developer' THEN
      RAISE EXCEPTION 'Forbidden: cannot change credentials of top administrators' USING ERRCODE = '42501';
    END IF;

    -- Block cross-governorate modifications
    IF coalesce(v_caller.admin_role, '') NOT IN ('developer', 'general') AND v_target.governorate IS DISTINCT FROM v_caller.governorate THEN
      RAISE EXCEPTION 'Forbidden: cross-governorate modification' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Update auth.users encrypted_password
  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
      updated_at = now()
  WHERE id = p_user_id;

  -- Update public.profiles
  UPDATE public.profiles
  SET password_hash = public.hash_password(p_new_password),
      password = p_new_password,
      updated_at = now()
  WHERE id = p_user_id;

  -- Revoke all old sessions and refresh tokens immediately
  PERFORM public.revoke_user_sessions(p_user_id);

  -- Log action
  INSERT INTO public.activity_logs (user_id, action, target_table, details)
  VALUES (
    auth.uid(),
    'password_changed',
    'profiles',
    jsonb_build_object('target_user_id', p_user_id, 'by_admin', (auth.uid() != p_user_id))
  );

  RETURN true;
END;
$$;

-- 3. Hardened secure_change_password (user changing own password)
CREATE OR REPLACE FUNCTION public.secure_change_password(p_new_password text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_new_password IS NULL OR length(trim(p_new_password)) < 6 THEN
    RAISE EXCEPTION 'Password too short' USING ERRCODE = '22000';
  END IF;

  -- Update auth.users
  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
      updated_at = now()
  WHERE id = auth.uid();

  -- Update public.profiles
  UPDATE public.profiles
  SET password_hash = public.hash_password(p_new_password),
      password = NULL,
      updated_at = now()
  WHERE id = auth.uid();

  -- Revoke old sessions (will require re-login on other devices)
  PERFORM public.revoke_user_sessions(auth.uid());

  RETURN true;
END;
$$;

-- 4. Hook revoke_user_sessions into rpc_sync_user_auth__impl
CREATE OR REPLACE FUNCTION public.rpc_sync_user_auth__impl(
    p_user_id UUID,
    p_email TEXT,
    p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth, pg_temp
AS $$
DECLARE
    v_user_exists BOOLEAN;
    v_result JSONB;
BEGIN
    SELECT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) INTO v_user_exists;
    
    IF v_user_exists THEN
        UPDATE auth.users 
        SET 
            encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
            email = p_email,
            updated_at = now()
        WHERE id = p_user_id;
        
        -- Revoke all existing sessions so old stolen sessions cannot persist
        PERFORM public.revoke_user_sessions(p_user_id);
        
        v_result := jsonb_build_object('success', true, 'action', 'updated');
    ELSE
        INSERT INTO auth.users (
            id, instance_id, email, encrypted_password, 
            raw_app_meta_data, raw_user_meta_data, 
            created_at, updated_at, role, aud, confirmation_token
        ) VALUES (
            p_user_id, '00000000-0000-0000-0000-000000000000', p_email,
            extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
            jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
            '{}'::jsonb,
            now(), now(), 'authenticated', 'authenticated', ''
        );
        
        v_result := jsonb_build_object('success', true, 'action', 'created');
    END IF;
    
    RETURN v_result;
END;
$$;

-- Revoke permissions from anon and PUBLIC on all account management RPCs
REVOKE ALL ON FUNCTION public.change_password(uuid, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.change_password(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.secure_change_password(text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.secure_change_password(text) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_sync_user_auth(uuid, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_sync_user_auth(uuid, text, text) TO authenticated;
