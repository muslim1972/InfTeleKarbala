-- ============================================================================
-- Migration: 20261211120000_lev01_roster_timeoff_rules_and_security.sql
-- Kernels: BE-LEV-01 / BE-ATT-04
-- ============================================================================

CREATE OR REPLACE FUNCTION public.lev_validate_time_off_policy(
    p_uid uuid,
    p_leave_date date,
    p_subtype text,
    p_leave_start_time time without time zone,
    p_leave_end_time time without time zone,
    p_substitute_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_today_baghdad date := (clock_timestamp() AT TIME ZONE 'Asia/Baghdad')::date;
    v_prof record;
    v_sub record;
    v_ws record;
    v_d_today record;
    v_d_prev record;
    v_is_roster boolean := false;
    v_has_morning boolean := false;
    v_has_evening boolean := false;
    v_has_night boolean := false;
    v_prev_night boolean := false;
    v_connected_from_prev_night boolean := false;
    v_weekend_days text[];
    v_dow int;
    v_day_eng text;
    v_holiday_name text;
    v_eff record;
    v_night_end time := '08:00:00'::time;
    v_day_names text[] := ARRAY['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
BEGIN
    IF p_leave_date IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'message', 'تاريخ الإجازة مطلوب');
    END IF;

    IF p_leave_date < v_today_baghdad THEN
        RETURN jsonb_build_object('ok', false, 'message', 'لا يمكن تقديم إجازة زمنية لتاريخ ماضٍ');
    END IF;

    SELECT id, governorate, work_schedule_id, is_retired, retirement_date, role
    INTO v_prof FROM public.profiles WHERE id = p_uid;

    IF NOT FOUND OR COALESCE(v_prof.role, '') IN ('kiosk', 'visitor') THEN
        RETURN jsonb_build_object('ok', false, 'message', 'حساب الخدمة غير مخوّل لتقديم طلبات إجازة');
    END IF;

    IF COALESCE(v_prof.is_retired, false) AND (v_prof.retirement_date IS NULL OR p_leave_date >= v_prof.retirement_date) THEN
        RETURN jsonb_build_object('ok', false, 'message', 'الحساب محال للتقاعد ولا يمكن تقديم طلبات إجازة زمنية');
    END IF;

    IF p_substitute_id IS NOT NULL THEN
        IF p_substitute_id = p_uid THEN
            RETURN jsonb_build_object('ok', false, 'message', 'لا يمكنك اختيار نفسك كموظف بديل');
        END IF;

        SELECT id, governorate, role, is_retired INTO v_sub FROM public.profiles WHERE id = p_substitute_id;

        IF NOT FOUND OR COALESCE(v_sub.role, '') IN ('kiosk', 'visitor') OR COALESCE(v_sub.is_retired, false) THEN
            RETURN jsonb_build_object('ok', false, 'message', 'الموظف البديل المحدد غير صالح');
        END IF;

        IF COALESCE(NULLIF(trim(v_sub.governorate), ''), 'karbala')
           IS DISTINCT FROM COALESCE(NULLIF(trim(v_prof.governorate), ''), 'karbala') THEN
            RETURN jsonb_build_object('ok', false, 'message', 'يجب اختيار موظف بديل من نفس المحافظة حصراً');
        END IF;
    END IF;

    IF v_prof.work_schedule_id IS NOT NULL THEN
        SELECT id, type, name INTO v_ws FROM public.work_schedules WHERE id = v_prof.work_schedule_id;
        IF FOUND AND (v_ws.type = 'roster' OR COALESCE(v_ws.name, '') ILIKE '%مناوب%' OR COALESCE(v_ws.name, '') ILIKE '%خفر%') THEN
            v_is_roster := true;
        END IF;

        v_dow := EXTRACT(DOW FROM p_leave_date)::int;
        SELECT * INTO v_d_today FROM public.work_schedule_days WHERE schedule_id = v_prof.work_schedule_id AND day_of_week = v_dow LIMIT 1;
        SELECT * INTO v_d_prev FROM public.work_schedule_days WHERE schedule_id = v_prof.work_schedule_id AND day_of_week = ((v_dow + 6) % 7) LIMIT 1;
    END IF;

    IF NOT v_is_roster THEN
        SELECT name INTO v_holiday_name
        FROM public.official_holidays
        WHERE p_leave_date >= start_date AND p_leave_date <= end_date
        LIMIT 1;

        IF v_holiday_name IS NOT NULL THEN
            RETURN jsonb_build_object('ok', false, 'message', 'تاريخ الإجازة يصادف عطلة رسمية (' || v_holiday_name || ')');
        END IF;

        SELECT COALESCE(weekend_days, ARRAY['Friday', 'Saturday']) INTO v_weekend_days
        FROM public.attendance_settings
        LIMIT 1;

        v_dow := EXTRACT(DOW FROM p_leave_date)::int;
        v_day_eng := v_day_names[v_dow + 1];
        IF v_day_eng = ANY(COALESCE(v_weekend_days, ARRAY['Friday', 'Saturday'])) THEN
            RETURN jsonb_build_object('ok', false, 'message', 'تاريخ الإجازة المحدد يقع في أيام العطلة الرسمية (الجمعة والسبت)');
        END IF;

        IF v_d_today.is_rest_day IS TRUE THEN
            RETURN jsonb_build_object('ok', false, 'message', 'اليوم المحدد هو يوم استراحة في جدول دوامك');
        END IF;

        RETURN jsonb_build_object('ok', true, 'is_roster', false);
    END IF;

    IF p_substitute_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'message', 'يلزم تحديد موظف بديل للمناوب أثناء الإجازة الزمنية');
    END IF;

    IF p_subtype = 'mid_shift' THEN
        RETURN jsonb_build_object('ok', false, 'message', 'لا يُسمح بالإجازة الزمنية في وسط الدوام للمناوبين');
    END IF;

    v_has_morning := COALESCE(v_d_today.is_morning, false) AND NOT COALESCE(v_d_today.is_rest_day, false);
    v_has_evening := COALESCE(v_d_today.is_evening, false) AND NOT COALESCE(v_d_today.is_rest_day, false);
    v_has_night := COALESCE(v_d_today.is_night, false) AND NOT COALESCE(v_d_today.is_rest_day, false);
    v_prev_night := COALESCE(v_d_prev.is_night, false) AND NOT COALESCE(v_d_prev.is_rest_day, false);

    IF NOT (v_has_morning OR v_has_evening OR v_has_night) THEN
        RETURN jsonb_build_object('ok', false, 'message', 'اليوم المحدد هو يوم استراحة في جدول مناوبتك ولا يتطلب إجازة زمنية');
    END IF;

    v_connected_from_prev_night := v_prev_night AND v_has_morning;

    IF p_subtype = 'shift_start' THEN
        IF v_connected_from_prev_night THEN
            IF NOT (NOT v_has_evening AND v_has_night AND p_leave_start_time IS NOT NULL AND p_leave_start_time >= '19:00:00'::time) THEN
                RETURN jsonb_build_object('ok', false, 'message', 'بداية الشفت الصباحي متصلة بنهاية خفر الأمس — تتاح إجازة نهاية الدوام فقط');
            END IF;
        END IF;

        IF v_has_morning AND v_has_evening AND p_leave_start_time IS NOT NULL AND p_leave_start_time >= '13:00:00'::time THEN
            RETURN jsonb_build_object('ok', false, 'message', 'الشفت المسائي متصل بالصباحي — لا تُمنح زمنية عند نقطة الاتصال بينهما');
        END IF;

        IF v_has_evening AND v_has_night AND NOT v_has_morning AND p_leave_start_time IS NOT NULL AND p_leave_start_time >= '19:00:00'::time THEN
            RETURN jsonb_build_object('ok', false, 'message', 'شفت الخفر متصل بالمسائي — لا تُمنح زمنية عند نقطة الاتصال بينهما');
        END IF;
    END IF;

    IF p_subtype = 'shift_end' THEN
        IF v_has_night THEN
            IF NOT (v_has_morning AND NOT v_has_evening AND p_leave_end_time IS NOT NULL AND p_leave_end_time <= '15:30:00'::time) THEN
                RETURN jsonb_build_object('ok', false, 'message', 'تنتهي هذه المناوبة بشفت الخفر الليلي المحظور أخذ نهاية الدوام فيه');
            END IF;
        END IF;
    END IF;

    SELECT * INTO v_eff
    FROM public.get_effective_work_hours(p_leave_date, COALESCE(NULLIF(trim(v_prof.governorate), ''), 'karbala'));
    v_night_end := COALESCE(v_eff.night_end, '08:00:00'::time);

    IF v_has_night THEN
        IF (p_leave_start_time IS NOT NULL AND p_leave_start_time >= '00:00:00'::time AND p_leave_start_time < v_night_end)
           OR (p_leave_end_time IS NOT NULL AND p_leave_end_time >= '00:00:00'::time AND p_leave_end_time < v_night_end) THEN
            RETURN jsonb_build_object('ok', false, 'message', 'يُمنع طلب إجازة زمنية ضمن النصف الثاني المحظور لشفت الخفر (00:00 إلى ' || to_char(v_night_end, 'HH24:MI') || ')');
        END IF;
    END IF;

    RETURN jsonb_build_object('ok', true, 'is_roster', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.lev_validate_time_off_policy(uuid, date, text, time without time zone, time without time zone, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lev_validate_time_off_policy(uuid, date, text, time without time zone, time without time zone, uuid) TO service_role;

-- 2. تحصين submit_typed_leave_request بسياسات الزمنية والسلسلة الهرمية الموثوقة
CREATE OR REPLACE FUNCTION public.submit_typed_leave_request(
    p_leave_type text,
    p_start_date date,
    p_end_date date,
    p_days_count integer,
    p_reason text,
    p_supervisor_id uuid,
    p_approval_chain uuid[],
    p_time_duration_minutes integer DEFAULT NULL::integer,
    p_destination text DEFAULT NULL::text,
    p_with_pay boolean DEFAULT true,
    p_supporting_image_urls text[] DEFAULT '{}'::text[],
    p_time_off_subtype text DEFAULT NULL::text,
    p_with_request boolean DEFAULT true,
    p_leave_start_time time without time zone DEFAULT NULL::time without time zone,
    p_leave_end_time time without time zone DEFAULT NULL::time without time zone,
    p_substitute_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_new_request_id uuid;
    v_subtype_label TEXT;
    v_notif_title TEXT;
    v_notif_content TEXT;
    v_user_name TEXT;
    v_user_role TEXT;
    v_user_admin_role TEXT;
    v_is_privileged BOOLEAN := FALSE;
    v_is_top_director BOOLEAN := FALSE;
    v_sup_role TEXT;
    v_today_baghdad DATE := (clock_timestamp() AT TIME ZONE 'Asia/Baghdad')::date;
    v_conflict_rec RECORD;
    v_sub_status TEXT := 'none';
    v_resolved_chain uuid[];
    v_eff_supervisor uuid;
    v_eff_chain uuid[];
    v_policy jsonb;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT full_name, role, admin_role
    INTO v_user_name, v_user_role, v_user_admin_role
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR COALESCE(v_user_role, '') IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'حساب الخدمة غير مخوّل لتقديم طلبات إجازة' USING ERRCODE = '42501';
    END IF;

    v_is_top_director := (COALESCE(v_user_admin_role, '') = 'general');
    v_is_privileged := (COALESCE(v_user_admin_role, '') IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor'));

    -- حظر محاولات الاعتماد الذاتي الصريحة من العميل (C16) قبل الاستنتاج الهرمي
    IF NOT v_is_top_director THEN
        IF p_supervisor_id IS NULL OR p_supervisor_id = v_uid OR (p_approval_chain IS NOT NULL AND v_uid = ANY(p_approval_chain)) THEN
            RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعيين نفسك كمشرف أو ضمن سلسلة الاعتماد');
        END IF;
    END IF;

    -- استنتاج سلسلة الاعتماد الهرمية موثوقاً من السيرفر لمنع حقن مشرف متواطئ
    SELECT array_agg(c.manager_id ORDER BY c.step_order)
    INTO v_resolved_chain
    FROM public.core_resolve_approval_chain(v_uid) c;

    IF v_resolved_chain IS NOT NULL AND array_length(v_resolved_chain, 1) > 0 THEN
        v_eff_supervisor := v_resolved_chain[1];
        v_eff_chain := v_resolved_chain;
    ELSE
        v_eff_supervisor := p_supervisor_id;
        v_eff_chain := p_approval_chain;
    END IF;

    IF NOT v_is_top_director THEN
        IF v_eff_supervisor IS NULL OR v_eff_supervisor = v_uid OR (v_eff_chain IS NOT NULL AND v_uid = ANY(v_eff_chain)) THEN
            RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعيين نفسك كمشرف أو ضمن سلسلة الاعتماد');
        END IF;
    END IF;

    IF v_eff_supervisor IS NOT NULL THEN
        SELECT role INTO v_sup_role FROM public.profiles WHERE id = v_eff_supervisor;
        IF NOT FOUND OR COALESCE(v_sup_role, '') IN ('kiosk', 'visitor') THEN
            RETURN jsonb_build_object('success', false, 'message', 'المشرف المحدد غير صالح');
        END IF;
    END IF;

    IF p_leave_type NOT IN ('regular', 'long_regular', 'sick', 'long_sick', 'time_off', 'dispatch', 'duty', 'cumulative_time') THEN
        RETURN jsonb_build_object('success', false, 'message', 'نوع طلب غير صالح');
    END IF;

    IF p_time_off_subtype IS NOT NULL AND p_time_off_subtype NOT IN ('mid_shift', 'shift_start', 'shift_end') THEN
        RETURN jsonb_build_object('success', false, 'message', 'نوع زمنية فرعي غير صالح');
    END IF;

    IF p_start_date IS NOT NULL AND p_end_date IS NOT NULL AND p_end_date < p_start_date THEN
        RETURN jsonb_build_object('success', false, 'message', 'تاريخ الانتهاء يجب أن يكون بعد أو مساوياً لتاريخ البدء');
    END IF;

    IF p_leave_type = 'regular' AND NOT v_is_privileged THEN
        IF COALESCE(p_days_count, 0) < 1 OR p_days_count > 9 THEN
            RETURN jsonb_build_object('success', false, 'message', 'مدة الإجازة الاعتيادية المسموحة من 1 إلى 9 أيام فقط');
        END IF;
        IF p_start_date IS NOT NULL AND p_start_date < v_today_baghdad THEN
            RETURN jsonb_build_object('success', false, 'message', 'لا يمكن تقديم إجازة اعتيادية بتاريخ ماضٍ');
        END IF;
    END IF;

    IF p_leave_type = 'time_off' THEN
        IF COALESCE(p_time_duration_minutes, 0) < 1 OR p_time_duration_minutes > 120 THEN
            RETURN jsonb_build_object('success', false, 'message', 'مدة الإجازة الزمنية يجب أن تكون بين 1 و 120 دقيقة');
        END IF;
        v_policy := public.lev_validate_time_off_policy(
            v_uid, p_start_date, p_time_off_subtype, p_leave_start_time, p_leave_end_time, p_substitute_id
        );
        IF COALESCE((v_policy->>'ok')::boolean, false) = false THEN
            RETURN jsonb_build_object('success', false, 'message', COALESCE(v_policy->>'message', 'طلب الإجازة الزمنية غير مطابق للضوابط'));
        END IF;
    END IF;

    IF p_substitute_id IS NOT NULL THEN
        IF p_substitute_id = v_uid THEN
            RETURN jsonb_build_object('success', false, 'message', 'لا يمكنك اختيار نفسك كموظف بديل');
        END IF;
        v_sub_status := 'pending';
    END IF;

    IF p_leave_type = 'duty' THEN
        SELECT id, leave_type, status INTO v_conflict_rec
        FROM public.leave_requests
        WHERE user_id = v_uid AND status IN ('pending', 'approved')
          AND leave_type NOT IN ('duty', 'time_off')
          AND p_start_date >= start_date AND p_start_date <= end_date
        LIMIT 1;

        IF v_conflict_rec.id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'success', false,
                'message', 'لا يمكن تقديم واجب رسمي في هذا اليوم، لأن لديك طلب إجازة (' ||
                           CASE v_conflict_rec.leave_type
                               WHEN 'regular' THEN 'اعتيادية'
                               WHEN 'sick' THEN 'مرضية'
                               WHEN 'long_regular' THEN 'اعتيادية طويلة'
                               ELSE v_conflict_rec.leave_type
                           END || ') ' ||
                           CASE WHEN v_conflict_rec.status = 'approved' THEN 'معتمد' ELSE 'قيد المراجعة' END ||
                           ' في نفس التاريخ.'
            );
        END IF;

        SELECT id, destination, status INTO v_conflict_rec
        FROM public.leave_requests
        WHERE user_id = v_uid AND status IN ('pending', 'approved')
          AND leave_type = 'duty' AND start_date = p_start_date
        LIMIT 1;

        IF v_conflict_rec.id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'success', false,
                'message', 'لديك بالفعل واجب رسمي إلى (' || COALESCE(v_conflict_rec.destination, 'جهة رسمية') || ') ' ||
                           CASE WHEN v_conflict_rec.status = 'approved' THEN 'معتمد' ELSE 'قيد المراجعة' END ||
                           ' في تاريخ ' || p_start_date || '. لا يمكن تكرار الواجب في نفس اليوم.'
            );
        END IF;

        SELECT id, time_off_subtype, time_duration_minutes, status INTO v_conflict_rec
        FROM public.leave_requests
        WHERE user_id = v_uid AND status IN ('pending', 'approved')
          AND leave_type = 'time_off' AND start_date = p_start_date
        LIMIT 1;

        IF v_conflict_rec.id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'success', false,
                'message', 'لديك إجازة زمنية (' || COALESCE(v_conflict_rec.time_duration_minutes, 0) || ' دقيقة) ' ||
                           CASE WHEN v_conflict_rec.status = 'approved' THEN 'معتمدة' ELSE 'قيد المراجعة' END ||
                           ' في تاريخ ' || p_start_date || '. يرجى مراجعة وتصفية طلباتك السابقة أولاً.'
            );
        END IF;
    END IF;

    INSERT INTO public.leave_requests (
        user_id, leave_type, start_date, end_date, days_count, reason,
        supervisor_id, approval_chain, time_duration_minutes, destination,
        with_pay, supporting_image_urls, status, leave_status,
        time_off_subtype, with_request, leave_start_time, leave_end_time,
        substitute_id, substitute_status, created_at
    ) VALUES (
        v_uid, p_leave_type, p_start_date, p_end_date, p_days_count, p_reason,
        v_eff_supervisor, v_eff_chain, p_time_duration_minutes, p_destination,
        p_with_pay, p_supporting_image_urls, 'pending', 'pending',
        p_time_off_subtype, p_with_request, p_leave_start_time, p_leave_end_time,
        p_substitute_id, v_sub_status, NOW()
    ) RETURNING id INTO v_new_request_id;
    IF p_leave_type = 'time_off' THEN
        v_subtype_label := CASE p_time_off_subtype
            WHEN 'mid_shift' THEN 'وسط الدوام'
            WHEN 'shift_start' THEN 'بداية الدوام'
            WHEN 'shift_end' THEN 'نهاية الدوام'
            ELSE 'زمنية'
        END;
    ELSE
        v_subtype_label := CASE p_leave_type
            WHEN 'regular' THEN 'اعتيادية'
            WHEN 'sick' THEN 'مرضية'
            WHEN 'duty' THEN 'واجب رسمي'
            WHEN 'dispatch' THEN 'إيفاد'
            WHEN 'long_regular' THEN 'اعتيادية طويلة'
            ELSE p_leave_type
        END;
    END IF;

    IF p_substitute_id IS NOT NULL THEN
        INSERT INTO public.system_notifications (
            recipient_id, sender_id, type, title, content, metadata, created_at
        ) VALUES (
            p_substitute_id, v_uid, 'substitute_request',
            '📋 طلب تكليف كبديل لموظف مجاز',
            'طلب منك الزميل (' || COALESCE(v_user_name, 'موظف') || ') أن تكون بديلاً عنه أثناء إجازته (' || v_subtype_label || ') لتاريخ ' || COALESCE(p_start_date::text, 'يُحدد بالانفكاك') || '. يرجى الموافقة أو الاعتذار.',
            jsonb_build_object(
                'request_id', v_new_request_id, 'leave_type', p_leave_type,
                'time_off_subtype', p_time_off_subtype, 'start_date', p_start_date,
                'end_date', p_end_date, 'requester_id', v_uid,
                'requester_name', COALESCE(v_user_name, 'موظف'), 'is_substitute_action', true
            ),
            NOW()
        );
    ELSE
        IF p_leave_type = 'duty' THEN
            v_notif_title := 'طلب تنفيذ واجب رسمي';
            v_notif_content := 'الموظف: (' || COALESCE(v_user_name, 'موظف') || ') يطلب الموافقة على الخروج لتنفيذ واجب رسمي إلى (' || COALESCE(p_destination, 'جهة غير محددة') || ').' || E'\n' || COALESCE(p_reason, '');
        ELSIF p_leave_type = 'time_off' THEN
            v_notif_title := 'طلب إجازة زمنية — ' || v_subtype_label;
            v_notif_content := 'الموظف: (' || COALESCE(v_user_name, 'موظف') || ') يطلب إجازة زمنية (' || v_subtype_label || ') بمدة ' || COALESCE(p_time_duration_minutes, 0) || ' دقيقة.' || E'\n' || COALESCE(p_reason, '');
        ELSE
            v_notif_title := 'طلب إجازة جديد';
            v_notif_content := 'الموظف: (' || COALESCE(v_user_name, 'موظف') || ') يطلب إجازة بانتظار موافقتك للفترة (' || COALESCE(p_start_date::text, 'بدون تاريخ مسبق') || ' إلى ' || COALESCE(p_end_date::text, 'يُحدد لاحقاً') || ').' || E'\n' || COALESCE(p_reason, '');
        END IF;

        IF v_eff_supervisor IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_eff_supervisor, v_uid, 'leave_request', v_notif_title, v_notif_content,
                jsonb_build_object(
                    'request_id', v_new_request_id, 'leave_type', p_leave_type,
                    'employee_name', COALESCE(v_user_name, 'موظف'), 'destination', p_destination,
                    'time_off_subtype', p_time_off_subtype, 'with_request', p_with_request
                ),
                NOW()
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'message', CASE
            WHEN p_substitute_id IS NOT NULL THEN 'تم إرسال طلب التكليف للموظف البديل بانتظار موافقته.'
            WHEN p_leave_type = 'duty' THEN 'تم تقديم طلب الواجب بنجاح وإرساله للمسؤول.'
            ELSE 'تم تقديم طلب الإجازة بنجاح.'
        END,
        'request_id', v_new_request_id,
        'waiting_for_substitute', (p_substitute_id IS NOT NULL)
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'message', SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_typed_leave_request(text, date, date, integer, text, uuid, uuid[], integer, text, boolean, text[], text, boolean, time without time zone, time without time zone, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_typed_leave_request(text, date, date, integer, text, uuid, uuid[], integer, text, boolean, text[], text, boolean, time without time zone, time without time zone, uuid) TO authenticated, service_role;

-- 3. تحصين submit_time_leave_auto_converted (إغلاق C16 وسحب anon وإعادة حساب التراكم من DB)
CREATE OR REPLACE FUNCTION public.submit_time_leave_auto_converted(
    p_leave_date date,
    p_reason text,
    p_supervisor_id uuid,
    p_approval_chain uuid[],
    p_total_minutes integer,
    p_existing_minutes integer DEFAULT 0,
    p_time_off_subtype text DEFAULT NULL::text,
    p_substitute_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_request_id uuid;
    v_user_name TEXT;
    v_user_role TEXT;
    v_user_admin_role TEXT;
    v_user_gov TEXT;
    v_is_top_director BOOLEAN := FALSE;
    v_db_existing INTEGER := 0;
    v_cumulative INTEGER;
    v_subtype_label TEXT;
    v_details TEXT;
    v_why TEXT;
    v_hr RECORD;
    v_sub_status TEXT := 'none';
    v_resolved_chain uuid[];
    v_eff_supervisor uuid;
    v_eff_chain uuid[];
    v_policy jsonb;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT full_name, role, admin_role, governorate
    INTO v_user_name, v_user_role, v_user_admin_role, v_user_gov
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR COALESCE(v_user_role, '') IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'حساب الخدمة غير مخوّل لتقديم طلبات إجازة' USING ERRCODE = '42501';
    END IF;

    v_is_top_director := (COALESCE(v_user_admin_role, '') = 'general');

    IF p_leave_date IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'تاريخ الإجازة مطلوب');
    END IF;
    IF p_total_minutes IS NULL OR p_total_minutes <= 0 OR p_total_minutes > 720 THEN
        RETURN jsonb_build_object('success', false, 'message', 'مدة الإجازة غير صالحة');
    END IF;

    IF p_time_off_subtype IS NOT NULL AND p_time_off_subtype NOT IN ('mid_shift', 'shift_start', 'shift_end') THEN
        RETURN jsonb_build_object('success', false, 'message', 'نوع زمنية فرعي غير صالح');
    END IF;

    -- التحقق من سياسات الزمنية والمناوبة والبديل على السيرفر
    v_policy := public.lev_validate_time_off_policy(
        v_uid, p_leave_date, p_time_off_subtype, NULL, NULL, p_substitute_id
    );
    IF COALESCE((v_policy->>'ok')::boolean, false) = false THEN
        RETURN jsonb_build_object('success', false, 'message', COALESCE(v_policy->>'message', 'الطلب غير مطابق لضوابط الإجازة الزمنية'));
    END IF;

    -- إعادة حساب الدقائق المسجلة فعلياً من قاعدة البيانات (عدم الثقة برقم العميل لتزوير التحويل)
    SELECT COALESCE(SUM(time_duration_minutes), 0)
    INTO v_db_existing
    FROM public.leave_requests
    WHERE user_id = v_uid
      AND leave_type = 'time_off'
      AND status IN ('pending', 'approved')
      AND start_date = p_leave_date
      AND COALESCE(cancellation_status, '') <> 'approved';

    v_cumulative := v_db_existing + p_total_minutes;
    IF v_cumulative <= 120 THEN
        RETURN jsonb_build_object('success', false, 'message', 'لا يتم التحويل التلقائي لإجازة اعتيادية إلا عند تجاوز مجموع المدد ساعتين (120 دقيقة)');
    END IF;

    -- حظر محاولات الاعتماد الذاتي الصريحة من العميل (C16) قبل الاستنتاج الهرمي
    IF NOT v_is_top_director THEN
        IF p_supervisor_id IS NULL OR p_supervisor_id = v_uid OR (p_approval_chain IS NOT NULL AND v_uid = ANY(p_approval_chain)) THEN
            RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعيين نفسك كمشرف أو ضمن سلسلة الاعتماد');
        END IF;
    END IF;

    -- استنتاج سلسلة الاعتماد الهرمية موثوقاً من السيرفر
    SELECT array_agg(c.manager_id ORDER BY c.step_order)
    INTO v_resolved_chain
    FROM public.core_resolve_approval_chain(v_uid) c;

    IF v_resolved_chain IS NOT NULL AND array_length(v_resolved_chain, 1) > 0 THEN
        v_eff_supervisor := v_resolved_chain[1];
        v_eff_chain := v_resolved_chain;
    ELSE
        v_eff_supervisor := p_supervisor_id;
        v_eff_chain := p_approval_chain;
    END IF;

    IF NOT v_is_top_director THEN
        IF v_eff_supervisor IS NULL OR v_eff_supervisor = v_uid OR (v_eff_chain IS NOT NULL AND v_uid = ANY(v_eff_chain)) THEN
            RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعيين نفسك كمشرف أو ضمن سلسلة الاعتماد');
        END IF;
    END IF;

    IF p_substitute_id IS NOT NULL THEN
        v_sub_status := 'pending';
    END IF;

    v_subtype_label := CASE p_time_off_subtype
        WHEN 'mid_shift' THEN 'وسط الدوام'
        WHEN 'shift_start' THEN 'بداية الدوام'
        WHEN 'shift_end' THEN 'نهاية الدوام'
        ELSE 'زمنية'
    END;

    INSERT INTO public.leave_requests (
        user_id, leave_type, start_date, end_date, days_count, reason,
        supervisor_id, approval_chain, time_duration_minutes, destination,
        with_pay, supporting_image_urls, status, leave_status,
        time_off_subtype, with_request, created_at, is_read_by_employee,
        substitute_id, substitute_status
    ) VALUES (
        v_uid, 'regular', p_leave_date, p_leave_date, 1, p_reason,
        v_eff_supervisor, v_eff_chain, NULL, NULL,
        true, '{}', 'approved', 'approved',
        NULL, true, NOW(), false,
        p_substitute_id, v_sub_status
    ) RETURNING id INTO v_request_id;

    v_details := 'التاريخ: ' || to_char(p_leave_date, 'YYYY-MM-DD')
        || ' | النوع الزمني: ' || v_subtype_label
        || ' | مدة الطلب: ' || p_total_minutes || ' دقيقة'
        || CASE WHEN v_db_existing > 0
                THEN ' | مدد زمنية سابقة بنفس اليوم: ' || v_db_existing || ' دقيقة'
                ELSE '' END
        || ' | المجموع: ' || v_cumulative || ' دقيقة';

    v_why := 'السبب: تجاوز مجموع مدد الإجازات الزمنية لهذا اليوم حدي ساعتين (120 دقيقة)، فتم تحويل الطلب إلزامياً إلى إجازة اعتيادية معتمدة ليوم واحد.';

    IF p_substitute_id IS NOT NULL THEN
        INSERT INTO public.system_notifications (
            recipient_id, sender_id, type, title, content, metadata, created_at
        ) VALUES (
            p_substitute_id, v_uid, 'substitute_request',
            '📋 طلب تكليف كبديل لموظف مجاز',
            'طلب منك الزميل (' || COALESCE(v_user_name, 'موظف') || ') أن تكون بديلاً عنه أثناء إجازته (' || v_subtype_label || ') المحوّلة لاعتيادية لتاريخ ' || to_char(p_leave_date, 'YYYY-MM-DD') || '. يرجى الموافقة أو الاعتذار.',
            jsonb_build_object(
                'request_id', v_request_id, 'leave_type', 'regular',
                'converted_from', 'time_off', 'start_date', p_leave_date,
                'end_date', p_leave_date, 'requester_id', v_uid,
                'requester_name', COALESCE(v_user_name, 'موظف'), 'is_substitute_action', true
            ),
            NOW()
        );
    ELSE
        IF v_eff_supervisor IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_eff_supervisor, v_uid, 'leave_auto_converted',
                'تحويل تلقائي إلى إجازة اعتيادية',
                COALESCE(v_user_name, 'موظف') || ' — ' || v_details || '. ' || v_why,
                jsonb_build_object(
                    'request_id', v_request_id, 'leave_type', 'regular',
                    'converted_from', 'time_off', 'leave_date', p_leave_date,
                    'total_minutes', v_cumulative
                ),
                NOW()
            );
        END IF;

        FOR v_hr IN
            SELECT id FROM public.profiles
            WHERE (role = 'admin' OR admin_role = 'hr_supervisor')
              AND governorate IS NOT DISTINCT FROM v_user_gov
              AND id <> v_uid
              AND id IS DISTINCT FROM v_eff_supervisor
        LOOP
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_hr.id, v_uid, 'leave_auto_converted',
                'تحويل تلقائي إلى إجازة اعتيادية',
                COALESCE(v_user_name, 'موظف') || ' — ' || v_details || '. ' || v_why,
                jsonb_build_object(
                    'request_id', v_request_id, 'leave_type', 'regular',
                    'converted_from', 'time_off', 'leave_date', p_leave_date,
                    'total_minutes', v_cumulative
                ),
                NOW()
            );
        END LOOP;
    END IF;

    INSERT INTO public.system_notifications (
        recipient_id, sender_id, type, title, content, metadata, created_at
    ) VALUES (
        v_uid, v_uid, 'leave_auto_converted',
        'تم تحويل طلبك إلى إجازة اعتيادية معتمدة',
        'طلبك الزمني حُوِّل تلقائياً إلى إجازة اعتيادية معتمدة ليوم واحد. ' || v_details || '. ' || v_why,
        jsonb_build_object(
            'request_id', v_request_id, 'leave_type', 'regular',
            'converted_from', 'time_off', 'leave_date', p_leave_date,
            'total_minutes', v_cumulative
        ),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'message', 'تم تحويل الإجازة الزمنية تلقائياً إلى إجازة اعتيادية معتمدة ليوم واحد لتجاوز الساعتين.',
        'request_id', v_request_id,
        'converted', true
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'message', SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_time_leave_auto_converted(date, text, uuid, uuid[], integer, integer, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_time_leave_auto_converted(date, text, uuid, uuid[], integer, integer, text, uuid) TO authenticated, service_role;

-- 4. تحصين respond_to_substitute_request (auth.uid()، IS DISTINCT FROM، trg_protect_leave_requests، وحظر kiosk/visitor)
CREATE OR REPLACE FUNCTION public.respond_to_substitute_request(
    p_request_id uuid,
    p_action text,
    p_rejection_reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_req RECORD;
    v_sub_name TEXT;
    v_sub_role TEXT;
    v_emp_name TEXT;
    v_notif_title TEXT;
    v_notif_content TEXT;
    v_subtype_label TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    SELECT full_name, role INTO v_sub_name, v_sub_role
    FROM public.profiles
    WHERE id = v_uid;

    IF NOT FOUND OR COALESCE(v_sub_role, '') IN ('kiosk', 'visitor') THEN
        RAISE EXCEPTION 'حساب الخدمة غير مخوّل للرد على طلبات التكليف' USING ERRCODE = '42501';
    END IF;

    IF p_action NOT IN ('approve', 'reject') THEN
        RETURN jsonb_build_object('success', false, 'message', 'إجراء غير معروف');
    END IF;

    PERFORM set_config('app.trusted_leave_rpc', 'true', true);

    SELECT * INTO v_req FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود');
    END IF;

    IF v_req.substitute_id IS DISTINCT FROM v_uid THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بالرد على هذا الطلب كبديل');
    END IF;

    IF COALESCE(v_req.substitute_status, '') <> 'pending' OR COALESCE(v_req.status, '') <> 'pending' THEN
        RETURN jsonb_build_object('success', false, 'message', 'تم الرد على هذا الطلب مسبقاً');
    END IF;

    SELECT full_name INTO v_emp_name FROM public.profiles WHERE id = v_req.user_id;

    IF p_action = 'approve' THEN
        UPDATE public.leave_requests
        SET substitute_status = 'approved',
            substitute_action_at = NOW()
        WHERE id = p_request_id;

        INSERT INTO public.system_notifications (
            recipient_id, sender_id, type, title, content, metadata, created_at
        ) VALUES (
            v_req.user_id, v_uid, 'substitute_response',
            '✅ موافقة الموظف البديل',
            CASE WHEN v_req.leave_type = 'long_regular'
                THEN 'وافق الزميل (' || COALESCE(v_sub_name, 'البديل') || ') على التكليف كبديل عنك في إجازتك الطويلة (' || COALESCE(v_req.days_count, 10) || ' يوم)، وأنت الآن بانتظار موافقة المسؤول المباشر.'
                ELSE 'وافق الزميل (' || COALESCE(v_sub_name, 'البديل') || ') على التكليف كبديل عنك لتاريخ ' || COALESCE(v_req.start_date::text, 'يُحدد لاحقاً') || '. تم الآن إرسال طلبك تلقائياً إلى مسؤولك المباشر للاعتماد.'
            END,
            jsonb_build_object('request_id', p_request_id, 'status', 'approved'),
            NOW()
        );

        IF v_req.supervisor_id IS NOT NULL THEN
            IF v_req.leave_type = 'time_off' THEN
                v_subtype_label := CASE v_req.time_off_subtype
                    WHEN 'mid_shift' THEN 'وسط الدوام'
                    WHEN 'shift_start' THEN 'بداية الدوام'
                    WHEN 'shift_end' THEN 'نهاية الدوام'
                    ELSE 'زمنية'
                END;
                v_notif_title := 'طلب إجازة زمنية معتمد من البديل — ' || v_subtype_label;
                v_notif_content := 'قدّم الموظف (' || COALESCE(v_emp_name, 'الموظف') || ') طلب إجازة زمنية بانتظار موافقتك بعد موافقة البديل (' || COALESCE(v_sub_name, 'البديل') || ').';
            ELSIF v_req.leave_type = 'long_regular' THEN
                v_notif_title := 'طلب إجازة اعتيادية طويلة (معتمد من البديل)';
                v_notif_content := 'قدّم الموظف (' || COALESCE(v_emp_name, 'الموظف') || ') طلب إجازة اعتيادية طويلة لمدة (' || COALESCE(v_req.days_count, 10) || ' يوم) ووافق البديل (' || COALESCE(v_sub_name, 'البديل') || ') على طلبه.' || CASE WHEN COALESCE(TRIM(v_req.reason), '') <> '' THEN ' (' || TRIM(v_req.reason) || ')' ELSE '' END;
            ELSE
                v_notif_title := 'طلب إجازة جديد (معتمد من البديل)';
                v_notif_content := 'قدّم الموظف (' || COALESCE(v_emp_name, 'الموظف') || ') طلب إجازة بانتظار موافقتك بعد موافقة البديل (' || COALESCE(v_sub_name, 'البديل') || ').' || CASE WHEN COALESCE(TRIM(v_req.reason), '') <> '' THEN ' (' || TRIM(v_req.reason) || ')' ELSE '' END;
            END IF;

            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_req.supervisor_id, v_req.user_id, 'leave_request',
                v_notif_title, v_notif_content,
                jsonb_build_object(
                    'request_id', p_request_id, 'leave_type', v_req.leave_type,
                    'time_off_subtype', v_req.time_off_subtype, 'with_request', v_req.with_request,
                    'employee_name', v_emp_name, 'substitute_id', v_uid, 'substitute_name', v_sub_name
                ),
                NOW()
            );
        END IF;

        RETURN jsonb_build_object('success', true, 'message', 'تمت الموافقة على التكليف كبديل وتوجيه الطلب للمسؤول بنجاح.');
    ELSE
        UPDATE public.leave_requests
        SET substitute_status = 'rejected',
            substitute_rejection_reason = p_rejection_reason,
            substitute_action_at = NOW(),
            status = 'rejected',
            leave_status = 'rejected',
            is_read_by_employee = false
        WHERE id = p_request_id;

        INSERT INTO public.system_notifications (
            recipient_id, sender_id, type, title, content, metadata, created_at
        ) VALUES (
            v_req.user_id, v_uid, 'substitute_response',
            '❌ اعتذار الموظف البديل',
            'اعتذر الزميل (' || COALESCE(v_sub_name, 'البديل') || ') عن التكليف كبديل' || CASE WHEN p_rejection_reason IS NOT NULL AND p_rejection_reason <> '' THEN ' لسبب: ' || p_rejection_reason ELSE '' END || '. يرجى اختيار بديل آخر أو مراجعة الطلب.',
            jsonb_build_object('request_id', p_request_id, 'status', 'rejected', 'reason', p_rejection_reason),
            NOW()
        );

        RETURN jsonb_build_object('success', true, 'message', 'تم تسجيل اعتذارك وإشعار صاحب الطلب بنجاح.');
    END IF;
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'message', SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.respond_to_substitute_request(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_substitute_request(uuid, text, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';




