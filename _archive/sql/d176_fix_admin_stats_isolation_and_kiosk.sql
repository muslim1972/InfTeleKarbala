-- D176: عزل المحافظات الصارم وتوقيت بغداد في نشاط اليوم + استبعاد حساب خدمة الكيوسك (role='kiosk') من إحصائيات الموظفين
BEGIN;

CREATE OR REPLACE FUNCTION public.get_admin_stats_v1(p_governorate text DEFAULT 'karbala'::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    result JSONB;
    v_today_baghdad TEXT := TO_CHAR(NOW() AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD');
BEGIN
    SELECT jsonb_build_object(
        'gender_dist', COALESCE((
            SELECT jsonb_object_agg(COALESCE(gender, 'unspecified'), count)
            FROM (
                SELECT gender, count(*) as count
                FROM public.profiles
                WHERE governorate = p_governorate
                  AND COALESCE(role, 'user') <> 'kiosk'
                  AND (is_retired IS FALSE OR is_retired IS NULL)
                GROUP BY gender
            ) g
        ), '{}'::jsonb),
        'birth_year_dist', COALESCE((
            SELECT jsonb_object_agg(birth_year, count)
            FROM (
                SELECT EXTRACT(YEAR FROM birth_date)::TEXT as birth_year, count(*) as count
                FROM public.profiles
                WHERE governorate = p_governorate
                  AND COALESCE(role, 'user') <> 'kiosk'
                  AND (is_retired IS FALSE OR is_retired IS NULL)
                  AND birth_date IS NOT NULL
                GROUP BY birth_year
                ORDER BY birth_year
            ) b
        ), '{}'::jsonb),
        'appointment_year_dist', COALESCE((
            SELECT jsonb_object_agg(app_year, count)
            FROM (
                SELECT EXTRACT(YEAR FROM (appointment_date::date))::TEXT as app_year, count(*) as count
                FROM public.profiles
                WHERE governorate = p_governorate
                  AND COALESCE(role, 'user') <> 'kiosk'
                  AND (is_retired IS FALSE OR is_retired IS NULL)
                  AND appointment_date IS NOT NULL
                  AND appointment_date ~ '^\d{4}-\d{2}-\d{2}$'
                GROUP BY app_year
                ORDER BY app_year
            ) a
        ), '{}'::jsonb),
        'login_activity', COALESCE((
            SELECT jsonb_agg(d)
            FROM (
                SELECT
                    TO_CHAR(COALESCE(l.login_at, l.created_at) AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD') as date,
                    count(*) as count,
                    count(DISTINCT l.user_id) as unique_users
                FROM public.login_logs l
                INNER JOIN public.profiles p ON p.id = l.user_id
                WHERE p.governorate = p_governorate
                  AND COALESCE(p.role, 'user') <> 'kiosk'
                  AND COALESCE(l.login_at, l.created_at) > NOW() - INTERVAL '30 days'
                GROUP BY 1
                ORDER BY 1
            ) d
        ), '[]'::jsonb),
        'today_logins', (
            SELECT count(*)
            FROM public.login_logs l
            INNER JOIN public.profiles p ON p.id = l.user_id
            WHERE p.governorate = p_governorate
              AND COALESCE(p.role, 'user') <> 'kiosk'
              AND TO_CHAR(COALESCE(l.login_at, l.created_at) AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD') = v_today_baghdad
        ),
        'today_unique_visitors', (
            SELECT count(DISTINCT l.user_id)
            FROM public.login_logs l
            INNER JOIN public.profiles p ON p.id = l.user_id
            WHERE p.governorate = p_governorate
              AND COALESCE(p.role, 'user') <> 'kiosk'
              AND TO_CHAR(COALESCE(l.login_at, l.created_at) AT TIME ZONE 'Asia/Baghdad', 'YYYY-MM-DD') = v_today_baghdad
        ),
        'retired_count', (
            SELECT count(*)
            FROM public.profiles
            WHERE governorate = p_governorate
              AND COALESCE(role, 'user') <> 'kiosk'
              AND is_retired IS TRUE
        )
    ) INTO result;

    RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_active_visitors_by_range(
    p_start_date date,
    p_end_date date,
    p_governorate text DEFAULT 'karbala'::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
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
        WHERE (p_governorate IS NULL OR p.governorate = p_governorate)
          AND COALESCE(p.role, 'user') <> 'kiosk'
          AND (p.is_retired IS FALSE OR p.is_retired IS NULL)
    ),
    period_logs AS (
        SELECT
            l.user_id,
            MAX(l.login_at) AS last_login_at,
            COUNT(l.id) AS visit_count,
            (ARRAY_AGG(COALESCE(l.is_pwa, false) ORDER BY l.login_at DESC))[1] AS is_pwa
        FROM public.login_logs l
        WHERE l.login_at >= v_start_ts AND l.login_at < v_end_ts
        GROUP BY l.user_id
    ),
    historical_last_seen AS (
        SELECT
            l.user_id,
            MAX(l.login_at) AS last_seen_at
        FROM public.login_logs l
        GROUP BY l.user_id
    ),
    active_visitors AS (
        SELECT
            s.user_id,
            s.full_name,
            s.dept_text,
            s.section_text,
            s.unit_text,
            s.workplace,
            pl.last_login_at,
            pl.visit_count,
            COALESCE(pl.is_pwa, false) AS is_pwa
        FROM active_staff s
        INNER JOIN period_logs pl ON s.user_id = pl.user_id
    ),
    inactive_staff AS (
        SELECT
            s.user_id,
            s.full_name,
            s.dept_text,
            s.section_text,
            s.unit_text,
            s.workplace,
            hl.last_seen_at,
            0 AS visit_count,
            false AS is_pwa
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
            SELECT jsonb_agg(
                jsonb_build_object(
                    'user_id', user_id,
                    'full_name', full_name,
                    'dept_text', dept_text,
                    'section_text', section_text,
                    'unit_text', unit_text,
                    'workplace', workplace,
                    'last_login_at', last_login_at,
                    'visit_count', visit_count,
                    'is_pwa', is_pwa
                )
                ORDER BY last_login_at DESC
            )
            FROM active_visitors
        ), '[]'::jsonb),
        COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'user_id', user_id,
                    'full_name', full_name,
                    'dept_text', dept_text,
                    'section_text', section_text,
                    'unit_text', unit_text,
                    'workplace', workplace,
                    'last_seen_at', last_seen_at,
                    'visit_count', 0,
                    'is_pwa', false
                )
                ORDER BY last_seen_at DESC NULLS LAST
            )
            FROM inactive_staff
        ), '[]'::jsonb)
    INTO
        v_total_staff,
        v_total_active,
        v_inactive_count,
        v_pwa_count,
        v_browser_count,
        v_visitors,
        v_inactive;

    RETURN jsonb_build_object(
        'total_staff', v_total_staff,
        'total_visitors', v_total_active,
        'inactive_count', v_inactive_count,
        'pwa_count', v_pwa_count,
        'browser_count', v_browser_count,
        'visitors', v_visitors,
        'inactive_users', v_inactive
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_unspecified_gender_profiles(p_governorate text DEFAULT 'karbala'::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_result JSONB;
BEGIN
    WITH raw_unspecified AS (
        SELECT
            p.id AS user_id,
            p.full_name,
            COALESCE(
                NULLIF(TRIM(
                    COALESCE(p.dept_text, '') ||
                    CASE
                        WHEN p.section_text IS NOT NULL AND TRIM(p.section_text) != ''
                        THEN ' / ' || TRIM(p.section_text)
                        ELSE ''
                    END
                ), ''),
                NULLIF(TRIM(p.dept_text), ''),
                NULLIF(TRIM(p.section_text), ''),
                'مقر المديرية'
            ) AS workplace,
            MAX(l.login_at) AS last_login_at
        FROM public.profiles p
        LEFT JOIN public.login_logs l ON p.id = l.user_id
        WHERE (p_governorate IS NULL OR p.governorate = p_governorate)
          AND COALESCE(p.role, 'user') <> 'kiosk'
          AND (p.is_retired IS FALSE OR p.is_retired IS NULL)
          AND (p.gender IS NULL OR p.gender = 'unspecified' OR TRIM(p.gender) = '')
        GROUP BY p.id, p.full_name, p.dept_text, p.section_text
        ORDER BY p.dept_text ASC NULLS LAST, p.full_name ASC
    )
    SELECT jsonb_build_object(
        'total_count', (SELECT COUNT(*) FROM raw_unspecified),
        'profiles', COALESCE((
            SELECT jsonb_agg(
                jsonb_build_object(
                    'user_id', user_id,
                    'full_name', full_name,
                    'workplace', workplace,
                    'last_login_at', last_login_at
                )
            )
            FROM raw_unspecified
        ), '[]'::jsonb)
    ) INTO v_result;

    RETURN v_result;
END;
$function$;

COMMIT;
