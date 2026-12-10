-- ============================================================================
-- Migration: 48-Hour Trusted MFA Sessions + Server-Side Lock & pg_cron Cleanup
-- Date: 2026-12-10
-- Architecture Decision: D189
-- ============================================================================

-- 1. Table for tracking 48-hour HttpOnly-cookie-backed MFA sessions
CREATE TABLE IF NOT EXISTS public.mfa_trusted_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '48 hours'),
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_refreshed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mfa_trusted_sessions_user_expires
    ON public.mfa_trusted_sessions (user_id, expires_at);

ALTER TABLE public.mfa_trusted_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.mfa_trusted_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.mfa_trusted_sessions TO service_role;

-- 2. Enforce 48h session lifetime & AAL2 for MFA-enrolled accounts in PostgreSQL
CREATE OR REPLACE FUNCTION public.core_require_aal2_if_enrolled()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_aal text := COALESCE(current_setting('request.jwt.claim.aal', true), 'aal1');
    v_jwt_role text := COALESCE(current_setting('request.jwt.claim.role', true), '');
    v_sid_raw text := COALESCE(current_setting('request.jwt.claim.session_id', true), '');
    v_sid uuid;
BEGIN
    IF v_jwt_role = 'service_role' THEN
        RETURN;
    END IF;
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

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
                      AND s.created_at < (now() - interval '48 hours')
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

-- 3. Service-role helper to validate & touch a trusted 48h MFA session
CREATE OR REPLACE FUNCTION public.mfa_trusted_session_verify(p_user_id uuid, p_token_hash text)
RETURNS TABLE(valid boolean, remaining_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_rec public.mfa_trusted_sessions%ROWTYPE;
    v_has_mfa boolean := false;
    v_rem integer := 0;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM auth.mfa_factors
        WHERE user_id = p_user_id AND status = 'verified'
    ) INTO v_has_mfa;

    IF NOT v_has_mfa THEN
        RETURN QUERY SELECT false, 0;
        RETURN;
    END IF;

    SELECT * INTO v_rec
    FROM public.mfa_trusted_sessions
    WHERE user_id = p_user_id
      AND token_hash = p_token_hash
      AND revoked_at IS NULL
      AND expires_at > now()
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 0;
        RETURN;
    END IF;

    UPDATE public.mfa_trusted_sessions
    SET last_refreshed_at = now()
    WHERE id = v_rec.id;

    v_rem := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_rec.expires_at - now())))::integer);
    RETURN QUERY SELECT (v_rem > 0), v_rem;
END;
$function$;

REVOKE ALL ON FUNCTION public.mfa_trusted_session_verify(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mfa_trusted_session_verify(uuid, text) TO service_role;

-- 4. Cleanup function + pg_cron job (every 15 minutes) to kill expired 48h MFA sessions
CREATE OR REPLACE FUNCTION public.cleanup_expired_mfa_48h_sessions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_deleted integer := 0;
BEGIN
    DELETE FROM public.mfa_trusted_sessions
    WHERE expires_at <= now()
       OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '1 day');

    DELETE FROM auth.sessions s
    WHERE s.created_at < (now() - interval '48 hours')
      AND EXISTS (
          SELECT 1 FROM auth.mfa_factors mf
          WHERE mf.user_id = s.user_id AND mf.status = 'verified'
      );

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.cleanup_expired_mfa_48h_sessions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_mfa_48h_sessions() TO service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule(jobid)
        FROM cron.job
        WHERE jobname = 'mfa_48h_session_cleanup';

        PERFORM cron.schedule(
            'mfa_48h_session_cleanup',
            '*/15 * * * *',
            'SELECT public.cleanup_expired_mfa_48h_sessions();'
        );
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
