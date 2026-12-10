-- ============================================================================
-- Migration: Reset 'login:<username>' rate limit on successful login
-- Date: 2026-12-10
-- Architecture Decision: D190
-- ============================================================================

CREATE OR REPLACE FUNCTION public.update_rate_limit(p_identifier text, p_endpoint text DEFAULT 'login'::text, p_success boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_clean text := lower(trim(COALESCE(p_identifier, '')));
BEGIN
    IF v_clean = '' THEN
        RETURN;
    END IF;

    IF p_success THEN
        DELETE FROM public.api_rate_limits
        WHERE ip_address IN (v_clean, 'login:' || v_clean);
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.update_rate_limit(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_rate_limit(text, text, boolean) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
