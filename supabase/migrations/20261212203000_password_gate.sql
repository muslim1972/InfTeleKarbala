-- D196 | BE-CORE-02. Apply as one transaction. No credentials are persisted here.
BEGIN;
CREATE TABLE public.password_assessments (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  compliant boolean NOT NULL
);
ALTER TABLE public.password_assessments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.password_assessments FROM PUBLIC, anon, authenticated;

-- Existing sessions remain usable until the next sign-in. No new grants after rollout.
CREATE TABLE public.password_rollout_sessions (
  session_id uuid PRIMARY KEY REFERENCES auth.sessions(id) ON DELETE CASCADE
);
ALTER TABLE public.password_rollout_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.password_rollout_sessions FROM PUBLIC, anon, authenticated;
INSERT INTO public.password_rollout_sessions SELECT id FROM auth.sessions;

CREATE OR REPLACE FUNCTION public.core_validate_strong_password(p_password text)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE
  v text := regexp_replace(coalesce(p_password,''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
BEGIN
  IF octet_length(v)>72 THEN
    RAISE EXCEPTION 'الحد الأعلى لكلمة المرور 72 بايت' USING ERRCODE='22000';
  END IF;
  IF char_length(v) < 8 OR v COLLATE "C" !~ '[A-Za-z]' OR v COLLATE "C" !~ '[0-9]'
     OR v !~ '[~!@#$%^&*]' THEN
    RAISE EXCEPTION 'المطلوب 8 مراتب على الأقل وحرف إنكليزي ورقم ورمز من ~ ! @ # $ %% ^ & *' USING ERRCODE='22000';
  END IF;
END $$;

CREATE FUNCTION public.invalidate_password_assessment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM public.password_rollout_sessions r USING auth.sessions s
    WHERE r.session_id=s.id AND s.user_id=NEW.id;
  DELETE FROM public.password_assessments WHERE user_id = NEW.id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.invalidate_password_assessment() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER invalidate_password_assessment AFTER UPDATE OF encrypted_password ON auth.users
FOR EACH ROW WHEN (OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password)
EXECUTE FUNCTION public.invalidate_password_assessment();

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

    PERFORM public.core_require_aal2_if_enrolled();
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

    INSERT INTO public.password_assessments VALUES(v_uid,true)
    ON CONFLICT(user_id) DO UPDATE SET compliant=true;
    PERFORM public.revoke_user_sessions(v_uid);

    RETURN true;
END;
$function$;

-- D200. The caller cannot supply the clock or profile through a public RPC.
CREATE FUNCTION public.supervisor_mfa_state(p_uid uuid, p_sid uuid, p_at timestamptz)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN NOT EXISTS (
      SELECT FROM public.profiles p WHERE p.id=p_uid
      AND coalesce(p.role,'user') NOT IN ('visitor','kiosk')
      AND (p.role='admin' OR nullif(btrim(p.admin_role),'') IS NOT NULL
           OR p.is_training_supervisor OR p.has_attendance_access OR p.has_kiosk_access)
    ) THEN 'ok'
    WHEN EXISTS (
      SELECT FROM auth.mfa_factors f JOIN auth.sessions s ON s.user_id=f.user_id
      WHERE s.id=p_sid AND f.user_id=p_uid AND f.status='verified' AND f.created_at >= s.created_at
    ) THEN 'restart'
    WHEN EXISTS (SELECT FROM auth.mfa_factors f WHERE f.user_id=p_uid AND f.status='verified') THEN 'ok'
    WHEN p_at >= TIMESTAMPTZ '2026-12-28 00:00:00 Asia/Baghdad' THEN 'enroll'
    ELSE 'warn'
  END;
$$;
REVOKE ALL ON FUNCTION public.supervisor_mfa_state(uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.finish_supervisor_enrollment()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  uid uuid := auth.uid();
  sid uuid := (auth.jwt()->>'session_id')::uuid;
BEGIN
  IF uid IS NULL OR sid IS NULL OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2'
     OR public.supervisor_mfa_state(uid,sid,statement_timestamp()) <> 'restart' THEN
    RAISE EXCEPTION 'Enrollment verification required' USING ERRCODE='42501';
  END IF;
  DELETE FROM auth.refresh_tokens r WHERE r.session_id=sid AND r.user_id=uid::text;
  DELETE FROM auth.sessions s WHERE s.id=sid AND s.user_id=uid;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.finish_supervisor_enrollment() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.finish_supervisor_enrollment() TO authenticated;

ALTER FUNCTION public.secure_change_password(text) OWNER TO supabase_admin;
REVOKE ALL ON FUNCTION public.secure_change_password(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.secure_change_password(text) TO authenticated;

CREATE FUNCTION public.password_gate(p_current text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  uid uuid := auth.uid();
  stored text;
  ok boolean;
  stage text;
BEGIN
  PERFORM public.core_require_aal2_if_enrolled();
  IF NOT EXISTS (SELECT FROM auth.sessions s WHERE s.user_id=uid AND s.id=(auth.jwt()->>'session_id')::uuid)
    THEN RAISE EXCEPTION 'Login required' USING ERRCODE='42501'; END IF;
  stage := public.supervisor_mfa_state(uid,(auth.jwt()->>'session_id')::uuid,statement_timestamp());
  IF stage IN ('enroll','restart') THEN RETURN stage; END IF;
  IF p_current IS NULL THEN
    SELECT compliant INTO ok FROM public.password_assessments WHERE user_id=uid;
    IF NOT FOUND THEN
      IF EXISTS (SELECT FROM public.password_rollout_sessions WHERE session_id=(auth.jwt()->>'session_id')::uuid)
        THEN RETURN 'ok'; END IF;
      RETURN 'login';
    END IF;
  ELSE
    SELECT encrypted_password INTO stored FROM auth.users WHERE id=uid FOR UPDATE;
    IF nullif(stored,'') IS NULL OR extensions.crypt(p_current,stored) IS DISTINCT FROM stored THEN
      RAISE EXCEPTION 'Login required' USING ERRCODE='42501';
    END IF;
    BEGIN
      PERFORM public.core_validate_strong_password(p_current);
      ok := true;
    EXCEPTION WHEN SQLSTATE '22000' THEN ok := false;
    END;
    INSERT INTO public.password_assessments VALUES(uid,ok)
    ON CONFLICT(user_id) DO UPDATE SET compliant=excluded.compliant
    WHERE password_assessments.compliant IS DISTINCT FROM excluded.compliant;
  END IF;
  RETURN CASE WHEN NOT ok THEN 'change' WHEN p_current IS NOT NULL THEN stage ELSE 'ok' END;
END $$;

-- Guard PostgREST independently of React, including sessions restored from cache.
CREATE FUNCTION public.password_request_guard() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  uid uuid := auth.uid();
  route text := current_setting('request.path',true);
BEGIN
  IF auth.jwt()->>'role' IS DISTINCT FROM 'authenticated' THEN RETURN; END IF;
  IF NOT EXISTS (SELECT FROM auth.sessions s WHERE s.user_id=uid AND s.id=(auth.jwt()->>'session_id')::uuid)
    THEN RAISE EXCEPTION 'Login required' USING ERRCODE='42501'; END IF;
  IF route IN ('/rpc/password_gate','/rpc/finish_supervisor_enrollment','/rpc/get_login_profile','/rpc/update_rate_limit','/rpc/check_rate_limit') THEN RETURN; END IF;
  PERFORM public.core_require_aal2_if_enrolled();
  IF public.supervisor_mfa_state(uid,(auth.jwt()->>'session_id')::uuid,statement_timestamp()) IN ('enroll','restart') THEN
    RAISE EXCEPTION 'Supervisor enrollment required' USING ERRCODE='42501';
  END IF;
  IF route='/rpc/secure_change_password' THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT FROM public.password_rollout_sessions WHERE session_id=(auth.jwt()->>'session_id')::uuid)
     AND NOT EXISTS (SELECT FROM public.password_assessments WHERE user_id=uid) THEN RETURN; END IF;
  IF EXISTS (SELECT FROM public.profiles p WHERE p.id=uid AND coalesce(p.role,'user') NOT IN ('visitor','kiosk'))
     AND NOT EXISTS (SELECT FROM public.password_assessments a WHERE a.user_id=uid AND a.compliant) THEN
    RAISE EXCEPTION 'Password check required' USING ERRCODE='42501';
  END IF;
END $$;

CREATE FUNCTION public.security_stats(p_governorate text, p_report text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  me public.profiles;
  result jsonb;
BEGIN
  PERFORM public.core_require_aal2_if_enrolled();
  me := public.core_require_role(ARRAY['developer','it_supervisor','general']);
  IF me.admin_role IS NULL OR me.admin_role NOT IN ('developer','it_supervisor','general')
     OR (me.admin_role='general' AND me.governorate IS DISTINCT FROM p_governorate) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
  WITH population AS (
    SELECT p.full_name, p.job_number, a.compliant,
      EXISTS(SELECT FROM auth.mfa_factors f WHERE f.user_id=p.id AND f.status='verified') AS mfa
    FROM public.profiles p LEFT JOIN public.password_assessments a ON a.user_id=p.id
    WHERE p.governorate=p_governorate AND p.is_retired IS NOT TRUE
      AND coalesce(p.role,'user') NOT IN ('visitor','kiosk')
  )
  SELECT jsonb_build_object(
    'weak',count(*) FILTER(WHERE compliant IS FALSE),
    'unknown',count(*) FILTER(WHERE compliant IS NULL),
    'mfa',count(*) FILTER(WHERE mfa),
    'rows',coalesce(jsonb_agg(jsonb_build_object('name',full_name,'job',job_number) ORDER BY full_name,job_number)
      FILTER(WHERE (p_report='weak' AND compliant IS FALSE) OR (p_report='mfa' AND mfa)), '[]'::jsonb)
  ) INTO result FROM population;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.password_gate(text),public.security_stats(text,text),public.password_request_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.password_gate(text),public.security_stats(text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.password_request_guard() TO anon,authenticated,service_role;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_db_role_setting, unnest(setconfig) c WHERE c LIKE 'pgrst.db_pre_request=%')
     OR nullif(current_setting('pgrst.db_pre_request',true),'') IS NOT NULL THEN
    RAISE EXCEPTION 'Review existing PostgREST hook before installing';
  END IF;
END $$;
ALTER ROLE authenticator SET pgrst.db_pre_request='public.password_request_guard';
NOTIFY pgrst,'reload config';
NOTIFY pgrst,'reload schema';
COMMIT;
