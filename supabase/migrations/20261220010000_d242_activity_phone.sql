-- D242. Use the same latest login for channel and phone. Keep raw user agents private.
CREATE OR REPLACE FUNCTION public.get_active_visitors_by_range(p_start_date date, p_end_date date, p_governorate text DEFAULT 'karbala'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
    v_admin_role TEXT;
    v_gov TEXT;
    v_effective_gov TEXT;
    v_start_ts TIMESTAMPTZ;
    v_end_ts TIMESTAMPTZ;
    v_total_staff INT;
    v_total_active INT;
    v_inactive_count INT;
    v_pwa_count INT;
    v_browser_count INT;
    v_visitors JSONB;
    v_inactive JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT role, admin_role, governorate INTO v_role, v_admin_role, v_gov
    FROM public.profiles WHERE id = v_uid;

    IF COALESCE(v_role, '') <> 'admin' AND v_admin_role IS NULL THEN
        RAISE EXCEPTION 'غير مصرح لك بالوصول إلى إحصائيات الإدارة' USING ERRCODE = '42501';
    END IF;

    v_effective_gov := CASE
        WHEN v_admin_role IN ('developer', 'general') THEN p_governorate
        ELSE v_gov
    END;

    v_start_ts := (p_start_date::text || ' 00:00:00+03')::TIMESTAMPTZ;
    v_end_ts := ((p_end_date + 1)::text || ' 00:00:00+03')::TIMESTAMPTZ;

    WITH active_staff AS (
        SELECT
            p.id AS user_id,
            p.full_name,
            p.dept_text,
            p.section_text,
            p.unit_text,
            CASE
                WHEN p.dept_text = 'كربلاء' AND p.section_text IS NOT NULL AND TRIM(p.section_text) != '' THEN
                    'كربلاء / ' || TRIM(p.section_text) ||
                    CASE WHEN p.unit_text IS NOT NULL AND TRIM(p.unit_text) != '' THEN ' / ' || TRIM(p.unit_text) ELSE '' END
                WHEN p.dept_text IS NOT NULL AND TRIM(p.dept_text) != '' AND p.section_text IS NOT NULL AND TRIM(p.section_text) != '' THEN
                    TRIM(p.dept_text) || ' / ' || TRIM(p.section_text) ||
                    CASE WHEN p.unit_text IS NOT NULL AND TRIM(p.unit_text) != '' THEN ' / ' || TRIM(p.unit_text) ELSE '' END
                WHEN p.dept_text IS NOT NULL AND TRIM(p.dept_text) != '' THEN
                    TRIM(p.dept_text)
                WHEN p.section_text IS NOT NULL AND TRIM(p.section_text) != '' THEN
                    'كربلاء / ' || TRIM(p.section_text)
                ELSE 'مديرية اتصالات كربلاء'
            END AS workplace
        FROM public.profiles p
        WHERE (v_effective_gov IS NULL OR p.governorate = v_effective_gov)
          AND COALESCE(p.role, 'user') <> 'kiosk'
          AND (p.is_retired IS FALSE OR p.is_retired IS NULL)
    ),
    period_logs AS (
        SELECT
            l.user_id,
            MAX(l.login_at) AS last_login_at,
            COUNT(l.id) AS visit_count,
            (ARRAY_AGG(COALESCE(l.is_pwa, false) ORDER BY l.login_at DESC, l.id DESC))[1] AS is_pwa,
            (ARRAY_AGG(CASE
                WHEN l.is_pwa AND l.user_agent ILIKE '%iPhone%' THEN 'iphone'
                WHEN l.is_pwa AND l.user_agent ILIKE '%Android%' THEN 'android'
            END ORDER BY l.login_at DESC, l.id DESC))[1] AS phone_type
        FROM public.login_logs l
        WHERE l.login_at >= v_start_ts AND l.login_at < v_end_ts
        GROUP BY l.user_id
    ),
    historical_last_seen AS (
        SELECT l.user_id, MAX(l.login_at) AS last_seen_at
        FROM public.login_logs l
        GROUP BY l.user_id
    ),
    active_visitors AS (
        SELECT
            s.user_id, s.full_name, s.dept_text, s.section_text, s.unit_text, s.workplace,
            pl.last_login_at, pl.visit_count, pl.phone_type, COALESCE(pl.is_pwa, false) AS is_pwa
        FROM active_staff s
        INNER JOIN period_logs pl ON s.user_id = pl.user_id
    ),
    inactive_staff AS (
        SELECT
            s.user_id, s.full_name, s.dept_text, s.section_text, s.unit_text, s.workplace,
            hl.last_seen_at, 0 AS visit_count, false AS is_pwa
        FROM active_staff s
        LEFT JOIN period_logs pl ON s.user_id = pl.user_id
        LEFT JOIN historical_last_seen hl ON s.user_id = hl.user_id
        WHERE pl.user_id IS NULL
    )
    SELECT
        (SELECT COUNT(*) FROM active_staff),
        (SELECT COUNT(*) FROM active_visitors),
        (SELECT COUNT(*) FROM inactive_staff),
        (SELECT COUNT(*) FROM active_visitors WHERE is_pwa = true),
        (SELECT COUNT(*) FROM active_visitors WHERE is_pwa = false),
        COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'user_id', user_id, 'full_name', full_name, 'dept_text', dept_text,
                'section_text', section_text, 'unit_text', unit_text, 'workplace', workplace,
                'last_login_at', last_login_at, 'visit_count', visit_count, 'is_pwa', is_pwa, 'phone_type', phone_type
            ) ORDER BY last_login_at DESC)
            FROM active_visitors
        ), '[]'::jsonb),
        COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'user_id', user_id, 'full_name', full_name, 'dept_text', dept_text,
                'section_text', section_text, 'unit_text', unit_text, 'workplace', workplace,
                'last_seen_at', last_seen_at, 'visit_count', 0, 'is_pwa', false
            ) ORDER BY last_seen_at DESC NULLS LAST)
            FROM inactive_staff
        ), '[]'::jsonb)
    INTO v_total_staff, v_total_active, v_inactive_count, v_pwa_count, v_browser_count, v_visitors, v_inactive;

    RETURN jsonb_build_object(
        'total_staff', v_total_staff, 'total_visitors', v_total_active,
        'inactive_count', v_inactive_count, 'pwa_count', v_pwa_count,
        'browser_count', v_browser_count, 'visitors', v_visitors, 'inactive_users', v_inactive
    );
END;
$function$;
