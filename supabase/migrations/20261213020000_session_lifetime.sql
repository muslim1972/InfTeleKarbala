-- D201 | BE-CORE-02. Cookie restoration is bounded; only an already open view can finish its work.
BEGIN;
CREATE TABLE public.app_session_presence (
 session_id uuid PRIMARY KEY REFERENCES auth.sessions(id) ON DELETE CASCADE,
 view_id uuid NOT NULL,
 seen_at timestamptz NOT NULL,
 trusted boolean NOT NULL
);
ALTER TABLE public.app_session_presence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_session_presence FROM PUBLIC,anon,authenticated;
ALTER TABLE public.mfa_trusted_sessions ADD COLUMN auth_session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE;
CREATE INDEX mfa_trusted_auth_session_idx ON public.mfa_trusted_sessions(auth_session_id);

CREATE FUNCTION public.app_session_window(p_view uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
 u uuid := auth.uid();
 sid uuid := (auth.jwt()->>'session_id')::uuid;
 started timestamptz;
 t timestamptz := statement_timestamp();
 strong boolean;
 remaining int;
BEGIN
 SELECT created_at INTO started FROM auth.sessions WHERE id=sid AND user_id=u;
 IF started IS NULL OR p_view IS NULL THEN RAISE EXCEPTION 'Login required' USING ERRCODE='42501'; END IF;
 PERFORM public.core_require_aal2_if_enrolled();
 strong := COALESCE(auth.jwt()->>'aal'='aal2',false)
   AND EXISTS(SELECT FROM auth.mfa_factors WHERE user_id=u AND status='verified');
 remaining := floor(extract(epoch FROM (started + interval '48 hours' - t)))::int;
 IF strong AND remaining <= 0 THEN
   UPDATE public.app_session_presence SET seen_at=t WHERE session_id=sid AND trusted
     AND view_id=p_view AND seen_at>=t-interval '3 minutes';
   IF NOT FOUND THEN RAISE EXCEPTION 'Login required' USING ERRCODE='42501'; END IF;
 ELSE
   INSERT INTO public.app_session_presence VALUES(sid,p_view,t,strong)
   ON CONFLICT(session_id) DO UPDATE SET seen_at=t, view_id=p_view, trusted=strong;
 END IF;
 RETURN jsonb_build_object('trusted',strong,'seconds',CASE WHEN strong THEN greatest(remaining,0) ELSE 0 END);
END $$;
REVOKE ALL ON FUNCTION public.app_session_window(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.app_session_window(uuid) TO authenticated;

CREATE FUNCTION public.app_cookie_window(p_user uuid,p_hash text,p_view uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN c.revoked_at IS NOT NULL OR NOT EXISTS (
      SELECT FROM auth.mfa_factors WHERE user_id=p_user AND status='verified') THEN 0
   WHEN least(c.expires_at,s.created_at+interval '48 hours')>statement_timestamp()
      THEN greatest(1,floor(extract(epoch FROM least(c.expires_at,s.created_at+interval '48 hours')-statement_timestamp()))::int)
   WHEN a.trusted AND a.view_id=p_view AND a.seen_at>=statement_timestamp()-interval '3 minutes'
      AND c.expires_at>=s.created_at+interval '48 hours' THEN -1
   ELSE 0 END
 FROM public.mfa_trusted_sessions c JOIN auth.sessions s ON s.id=c.auth_session_id AND s.user_id=c.user_id
 LEFT JOIN public.app_session_presence a ON a.session_id=s.id
 WHERE c.user_id=p_user AND c.token_hash=p_hash;
$$;
REVOKE ALL ON FUNCTION public.app_cookie_window(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.app_cookie_window(uuid,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_expired_mfa_48h_sessions()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n integer;
BEGIN
 DELETE FROM auth.sessions s WHERE (
   (s.created_at<=now()-interval '48 hours' AND EXISTS (
     SELECT FROM auth.mfa_factors f WHERE f.user_id=s.user_id AND f.status='verified')
    AND NOT EXISTS (SELECT FROM public.app_session_presence a WHERE a.session_id=s.id AND a.trusted AND a.seen_at>=now()-interval '3 minutes'))
   OR EXISTS(SELECT FROM public.app_session_presence a WHERE a.session_id=s.id AND NOT a.trusted AND a.seen_at<now()-interval '5 minutes')
 );
 GET DIAGNOSTICS n=ROW_COUNT;
 DELETE FROM public.mfa_trusted_sessions c WHERE c.revoked_at<now()-interval '1 day'
   OR (c.expires_at<=now() AND NOT EXISTS (SELECT FROM public.app_session_presence a
     WHERE a.session_id=c.auth_session_id AND a.trusted AND a.seen_at>=now()-interval '3 minutes'));
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.cleanup_expired_mfa_48h_sessions() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_mfa_48h_sessions() TO service_role;

-- Preserve D194 AAL checks; expired sessions require recent foreground presence.

CREATE OR REPLACE FUNCTION public.core_require_aal2_if_enrolled()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_claims jsonb := NULL;
    v_uid uuid := auth.uid();
    v_aal text;
    v_jwt_role text;
    v_sid_raw text;
    v_sid uuid;
BEGIN
    BEGIN
        v_claims := auth.jwt();
    EXCEPTION WHEN OTHERS THEN
        v_claims := NULL;
    END;

    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        NULLIF(v_claims->>'role', ''),
        ''
    );

    IF v_jwt_role = 'service_role' THEN
        RETURN;
    END IF;
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    v_aal := COALESCE(
        NULLIF(current_setting('request.jwt.claim.aal', true), ''),
        NULLIF(v_claims->>'aal', ''),
        'aal1'
    );
    v_sid_raw := COALESCE(
        NULLIF(current_setting('request.jwt.claim.session_id', true), ''),
        NULLIF(v_claims->>'session_id', ''),
        ''
    );

    IF EXISTS (
        SELECT 1 FROM auth.mfa_factors
        WHERE user_id = v_uid AND status = 'verified'
    ) THEN
        IF v_aal <> 'aal2' THEN
            RAISE EXCEPTION 'MFA aal2 verification required' USING ERRCODE = '42501';
        END IF;

        IF v_sid_raw <> '' THEN
            BEGIN
                v_sid := v_sid_raw::uuid;
                IF EXISTS (
                    SELECT 1 FROM auth.sessions s
                    WHERE s.id = v_sid
                      AND s.user_id = v_uid
                      AND s.created_at <= (now() - interval '48 hours')
                      AND NOT EXISTS (SELECT FROM public.app_session_presence a
                        WHERE a.session_id=s.id AND a.trusted AND a.seen_at>=now()-interval '3 minutes')
                ) THEN
                    RAISE EXCEPTION 'MFA 48h session expired' USING ERRCODE = '42501';
                END IF;
            EXCEPTION WHEN invalid_text_representation THEN
                NULL;
            END;
        END IF;
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.core_require_aal2_if_enrolled() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_require_aal2_if_enrolled() TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
