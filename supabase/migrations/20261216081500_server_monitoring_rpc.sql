-- دالة مراقبة الخادم والأمان اللحظية للمشرفين المخولين فقط
CREATE OR REPLACE FUNCTION public.get_server_monitoring_stats(
    p_governorate text,
    p_target_hour timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog, public'
AS $function$
DECLARE
    me public.profiles;
    v_window_start timestamptz;
    v_window_end timestamptz;
    v_is_live boolean;
    v_requests_count bigint := 0;
    v_active_accounts bigint := 0;
    v_failed_count bigint := 0;
    v_db_connections bigint := 0;
    v_failed_rows jsonb := '[]'::jsonb;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();
    SELECT * INTO me FROM public.profiles WHERE id = auth.uid();
    IF NOT FOUND OR me.admin_role IS NULL OR me.admin_role NOT IN ('developer','it_supervisor','general')
       OR (me.admin_role = 'general' AND me.governorate IS DISTINCT FROM p_governorate) THEN
        RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
    END IF;

    IF p_target_hour IS NULL OR p_target_hour > now() THEN
        v_is_live := true;
        v_window_end := now();
        v_window_start := date_trunc('hour', now());
    ELSE
        v_is_live := false;
        v_window_start := date_trunc('hour', p_target_hour);
        v_window_end := v_window_start + interval '1 hour';
    END IF;

    -- 1. عدد الطلبات/الدخولات المسجلة في النافذة الزمنية
    SELECT count(*) INTO v_requests_count
    FROM public.login_logs l
    JOIN public.profiles p ON p.id = l.user_id
    WHERE l.created_at >= v_window_start
      AND l.created_at < v_window_end
      AND (me.admin_role <> 'general' OR p.governorate = p_governorate);

    -- 2. عدد الحسابات الفعالة على السيرفر
    IF v_is_live THEN
        SELECT count(DISTINCT s.user_id) INTO v_active_accounts
        FROM auth.sessions s
        JOIN public.profiles p ON p.id = s.user_id
        WHERE (s.not_after IS NULL OR s.not_after > now())
          AND (me.admin_role <> 'general' OR p.governorate = p_governorate);
    ELSE
        SELECT count(DISTINCT s.user_id) INTO v_active_accounts
        FROM auth.sessions s
        JOIN public.profiles p ON p.id = s.user_id
        WHERE s.created_at <= v_window_end
          AND (s.not_after IS NULL OR s.not_after >= v_window_start)
          AND (me.admin_role <> 'general' OR p.governorate = p_governorate);
    END IF;

    -- 3. مؤشر الأمان: المحاولات الفاشلة / المحظورة في rate_limits
    SELECT COALESCE(sum(r.attempts), 0) INTO v_failed_count
    FROM public.rate_limits r
    WHERE r.last_attempt >= v_window_start
      AND r.last_attempt < v_window_end
      AND r.attempts > 0;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'endpoint', r.endpoint,
                'identifier', left(r.identifier, 32),
                'attempts', r.attempts,
                'last_attempt_at', r.last_attempt,
                'blocked_until', r.blocked_until
            )
            ORDER BY r.last_attempt DESC
        ),
        '[]'::jsonb
    ) INTO v_failed_rows
    FROM (
        SELECT endpoint, identifier, attempts, last_attempt, blocked_until
        FROM public.rate_limits
        WHERE last_attempt >= v_window_start
          AND last_attempt < v_window_end
          AND attempts > 0
        ORDER BY last_attempt DESC
        LIMIT 25
    ) r;

    -- 4. اتصالات قاعدة البيانات النشطة
    SELECT count(*) INTO v_db_connections
    FROM pg_stat_activity
    WHERE datname = current_database();

    RETURN jsonb_build_object(
        'is_live', v_is_live,
        'window_start', v_window_start,
        'window_end', v_window_end,
        'requests_count', v_requests_count,
        'active_accounts', v_active_accounts,
        'failed_count', v_failed_count,
        'db_connections', v_db_connections,
        'failed_rows', v_failed_rows
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_server_monitoring_stats(text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_server_monitoring_stats(text, timestamptz) TO authenticated;

-- دالة تصفير عداد المحاولات الفاشلة لموظف معين من قِبل المشرف
CREATE OR REPLACE FUNCTION public.admin_reset_user_rate_limit(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog, public'
AS $function$
DECLARE
    me public.profiles;
    target public.profiles;
    v_deleted int := 0;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();
    SELECT * INTO me FROM public.profiles WHERE id = auth.uid();
    IF NOT FOUND OR me.admin_role IS NULL OR me.admin_role NOT IN ('developer','it_supervisor','general') THEN
        RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO target FROM public.profiles WHERE id = p_user_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الموظف غير موجود.');
    END IF;
    IF me.admin_role = 'general' AND me.governorate IS DISTINCT FROM target.governorate THEN
        RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.rate_limits
    WHERE identifier IN (target.username, target.job_number, target.full_name, target.id::text);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;

    RETURN jsonb_build_object('success', true, 'cleared', v_deleted);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_reset_user_rate_limit(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_user_rate_limit(uuid) TO authenticated;
