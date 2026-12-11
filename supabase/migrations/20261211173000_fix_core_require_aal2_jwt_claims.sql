-- ============================================================================
-- Migration: Fix core_require_aal2_if_enrolled() to read PostgREST request.jwt.claims JSON
-- Date: 2026-12-11
-- Architecture Decision: D194
-- Root Cause:
--   PostgREST populates `request.jwt.claims` (JSON) via `auth.jwt()`, NOT legacy
--   `request.jwt.claim.aal` / `request.jwt.claim.session_id` / `request.jwt.claim.role`.
--   Reading only `request.jwt.claim.aal` caused v_aal to default to 'aal1' on every
--   live PostgREST RPC call, rejecting even genuinely verified AAL2 admins.
-- ============================================================================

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

REVOKE ALL ON FUNCTION public.core_require_aal2_if_enrolled() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_require_aal2_if_enrolled() TO authenticated;

NOTIFY pgrst, 'reload schema';
