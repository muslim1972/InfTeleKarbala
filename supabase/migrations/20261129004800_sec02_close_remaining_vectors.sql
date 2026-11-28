-- SEC-02 (التحصين التكميلي): إغلاق المسارات الجانبية في available_profiles ودالة toggle_requests_tab_all

REVOKE ALL ON public.available_profiles FROM anon;
REVOKE ALL ON public.available_profiles FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.available_profiles FROM authenticated;
GRANT SELECT ON public.available_profiles TO authenticated;
GRANT ALL ON public.available_profiles TO service_role;

-- تحصين دالة toggle_requests_tab_all التي كانت تعدّل profiles.can_view_requests دون تحقق من دور المستدعي
DO $patch$
DECLARE
    v_def text;
BEGIN
    SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'toggle_requests_tab_all'
    LIMIT 1;

    IF v_def IS NOT NULL AND v_def NOT ILIKE '%get_my_admin_role%' THEN
        v_def := regexp_replace(
            v_def,
            'BEGIN\s+',
            E'BEGIN\n    IF public.get_my_admin_role() IS NULL OR public.get_my_admin_role() NOT IN (''developer'', ''general'', ''hr'', ''hr_supervisor'') THEN\n        RAISE EXCEPTION ''Unauthorized: insufficient privileges'' USING ERRCODE = ''42501'';\n    END IF;\n\n    ',
            'i'
        );
        EXECUTE v_def;
    END IF;
END $patch$;

ALTER FUNCTION public.toggle_requests_tab_all(text, boolean) SET search_path = public, pg_temp;
