-- ============================================================================
-- Migration: Close remaining gaps C8, C16, C17, C21
-- Date: 2026-12-10
-- Architecture Decision: D188
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. C17: Server-side AAL2 enforcement for MFA-enrolled accounts
-- ----------------------------------------------------------------------------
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
BEGIN
    IF v_jwt_role = 'service_role' THEN
        RETURN;
    END IF;
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;
    IF v_aal <> 'aal2' AND EXISTS (
        SELECT 1 FROM auth.mfa_factors
        WHERE user_id = v_uid AND status = 'verified'
    ) THEN
        RAISE EXCEPTION 'MFA aal2 verification required' USING ERRCODE = '42501';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.core_require_aal2_if_enrolled() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_require_aal2_if_enrolled() TO authenticated;

CREATE OR REPLACE FUNCTION public.core_require_role(p_roles text[])
RETURNS profiles
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    me public.profiles;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
    END IF;
    PERFORM public.core_require_aal2_if_enrolled();
    SELECT * INTO me FROM public.profiles WHERE id = auth.uid();
    IF me.id IS NULL OR NOT (coalesce(me.admin_role, '') = ANY (p_roles) OR (me.role = 'admin' AND me.admin_role IS NULL)) THEN
        RAISE EXCEPTION 'forbidden: role not allowed' USING ERRCODE = '42501';
    END IF;
    RETURN me;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 2. C8: Eliminate PII/role enumeration in get_login_profile & bind rate-limit to username (not spoofable X-Forwarded-For)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_login_profile(p_username text, p_password text)
RETURNS TABLE(id uuid, job_number text, email text, real_email text, role text, full_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_clean_user text := lower(trim(COALESCE(p_username, '')));
    v_rate_key text;
    v_rec public.api_rate_limits%ROWTYPE;
    v_found_job text;
BEGIN
    IF length(v_clean_user) < 2 THEN
        RETURN;
    END IF;

    v_rate_key := 'login:' || v_clean_user;
    SELECT * INTO v_rec FROM public.api_rate_limits WHERE ip_address = v_rate_key;

    IF FOUND THEN
        IF v_rec.blocked_until > now() THEN
            RAISE EXCEPTION 'Blocked: تم حظرك مؤقتاً بسبب كثرة المحاولات. حاول مجدداً بعد 15 دقيقة.';
        END IF;

        IF now() - v_rec.last_attempt > interval '15 minutes' THEN
            UPDATE public.api_rate_limits
            SET attempts = 1, last_attempt = now(), blocked_until = NULL
            WHERE ip_address = v_rate_key;
        ELSIF v_rec.attempts >= 8 THEN
            UPDATE public.api_rate_limits
            SET blocked_until = now() + interval '15 minutes', last_attempt = now()
            WHERE ip_address = v_rate_key;
            RAISE EXCEPTION 'Blocked: تم حظرك مؤقتاً بسبب كثرة المحاولات. حاول مجدداً بعد 15 دقيقة.';
        ELSE
            UPDATE public.api_rate_limits
            SET attempts = attempts + 1, last_attempt = now()
            WHERE ip_address = v_rate_key;
        END IF;
    ELSE
        INSERT INTO public.api_rate_limits (ip_address, attempts, last_attempt)
        VALUES (v_rate_key, 1, now())
        ON CONFLICT (ip_address) DO UPDATE
        SET attempts = public.api_rate_limits.attempts + 1, last_attempt = now();
    END IF;

    -- Do not leak id, job_number, role, or full_name to anon callers
    IF v_clean_user ~ '^[0-9]+$' THEN
        RETURN QUERY SELECT
            NULL::uuid,
            NULL::text,
            (v_clean_user || '@inftele.com')::text,
            NULL::text,
            NULL::text,
            NULL::text;
        RETURN;
    END IF;

    SELECT lower(trim(p.job_number)) INTO v_found_job
    FROM public.profiles p
    WHERE (lower(trim(p.username)) = v_clean_user OR lower(trim(p.job_number)) = v_clean_user)
      AND COALESCE(p.role, '') NOT IN ('kiosk', 'visitor')
    LIMIT 1;

    IF v_found_job IS NOT NULL AND v_found_job <> '' THEN
        RETURN QUERY SELECT
            NULL::uuid,
            NULL::text,
            (v_found_job || '@inftele.com')::text,
            NULL::text,
            NULL::text,
            NULL::text;
    END IF;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 3. C16: Block self-approval in submit_typed_leave_request, enforce substitute check in process_leave_approval,
--         and block post-approval days_count tampering in modify_leave_request
-- ----------------------------------------------------------------------------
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

    -- Block self-approval chain injection (C16)
    IF NOT v_is_top_director THEN
        IF p_supervisor_id IS NULL OR p_supervisor_id = v_uid OR (p_approval_chain IS NOT NULL AND v_uid = ANY(p_approval_chain)) THEN
            RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعيين نفسك كمشرف أو ضمن سلسلة الاعتماد');
        END IF;
    END IF;

    IF p_supervisor_id IS NOT NULL THEN
        SELECT role INTO v_sup_role FROM public.profiles WHERE id = p_supervisor_id;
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

    -- Enforce duration and date boundaries for regular leaves on server (C16)
    IF p_leave_type = 'regular' AND NOT v_is_privileged THEN
        IF COALESCE(p_days_count, 0) < 1 OR p_days_count > 9 THEN
            RETURN jsonb_build_object('success', false, 'message', 'مدة الإجازة الاعتيادية المسموحة من 1 إلى 9 أيام فقط');
        END IF;
        IF p_start_date IS NOT NULL AND p_start_date < v_today_baghdad THEN
            RETURN jsonb_build_object('success', false, 'message', 'لا يمكن تقديم إجازة اعتيادية بتاريخ ماضٍ');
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
        WHERE user_id = v_uid
          AND status IN ('pending', 'approved')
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
        WHERE user_id = v_uid
          AND status IN ('pending', 'approved')
          AND leave_type = 'duty'
          AND start_date = p_start_date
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
        WHERE user_id = v_uid
          AND status IN ('pending', 'approved')
          AND leave_type = 'time_off'
          AND start_date = p_start_date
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
        p_supervisor_id, p_approval_chain, p_time_duration_minutes, p_destination,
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
                'request_id', v_new_request_id,
                'leave_type', p_leave_type,
                'time_off_subtype', p_time_off_subtype,
                'start_date', p_start_date,
                'end_date', p_end_date,
                'requester_id', v_uid,
                'requester_name', COALESCE(v_user_name, 'موظف'),
                'is_substitute_action', true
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

        IF p_supervisor_id IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                p_supervisor_id, v_uid, 'leave_request',
                v_notif_title, v_notif_content,
                jsonb_build_object(
                    'request_id', v_new_request_id,
                    'leave_type', p_leave_type,
                    'employee_name', COALESCE(v_user_name, 'موظف'),
                    'destination', p_destination,
                    'time_off_subtype', p_time_off_subtype,
                    'with_request', p_with_request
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

CREATE OR REPLACE FUNCTION public.process_leave_approval(p_request_id uuid, p_action text, p_notes text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_request RECORD;
    v_step INTEGER;
    v_chain_len INTEGER;
    v_next_supervisor UUID;
    v_is_deputy BOOLEAN := FALSE;
    v_actor_admin_role TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    PERFORM public.core_require_aal2_if_enrolled();
    PERFORM set_config('app.trusted_leave_rpc', 'true', true);

    SELECT admin_role INTO v_actor_admin_role FROM public.profiles WHERE id = v_uid;

    SELECT * INTO v_request FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود');
    END IF;

    IF v_request.status IN ('approved', 'rejected', 'canceled') THEN
        RETURN jsonb_build_object('success', false, 'message', 'تمت معالجة هذا الطلب مسبقاً');
    END IF;

    IF v_request.user_id = v_uid AND COALESCE(v_actor_admin_role, '') <> 'general' THEN
        RETURN jsonb_build_object('success', false, 'message', 'لا يمكنك اعتماد طلب إجازتك بنفسك');
    END IF;

    IF p_action = 'approved' AND COALESCE(v_request.substitute_status, 'none') = 'pending' THEN
        RETURN jsonb_build_object('success', false, 'message', 'لا يمكن اعتماد الطلب قبل موافقة الموظف البديل');
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.departments d
        WHERE d.manager_id = v_request.supervisor_id
          AND d.deputy_manager_id = v_uid
    ) INTO v_is_deputy;

    IF v_request.supervisor_id IS DISTINCT FROM v_uid
       AND NOT v_is_deputy
       AND NOT public.is_privileged_user() THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بالموافقة على هذا الطلب');
    END IF;

    IF p_action = 'rejected' THEN
        UPDATE public.leave_requests
        SET status = 'rejected',
            leave_status = 'rejected',
            notes = COALESCE(NULLIF(TRIM(p_notes), ''), notes),
            is_read_by_employee = false
        WHERE id = p_request_id;

        BEGIN
            PERFORM public.core_settle_request_approval(p_request_id, v_uid, 'rejected', p_notes);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;

        RETURN jsonb_build_object('success', true, 'status', 'rejected');
    END IF;

    IF p_action = 'approved' THEN
        v_step := GREATEST(COALESCE(v_request.current_approval_step, 0), 0);
        IF v_step = 0 THEN v_step := 1; END IF;
        v_chain_len := COALESCE(array_length(v_request.approval_chain, 1), 0);

        IF v_chain_len > 1 AND v_step < v_chain_len THEN
            v_next_supervisor := v_request.approval_chain[v_step + 1];
            UPDATE public.leave_requests
            SET current_approval_step = v_step + 1,
                supervisor_id = v_next_supervisor
            WHERE id = p_request_id;

            RETURN jsonb_build_object('success', true, 'status', 'escalated', 'next_supervisor', v_next_supervisor);
        ELSE
            UPDATE public.leave_requests
            SET status = 'approved',
                leave_status = 'approved',
                is_read_by_employee = false
            WHERE id = p_request_id;

            BEGIN
                PERFORM public.core_settle_request_approval(p_request_id, v_uid, 'approved', p_notes);
            EXCEPTION WHEN OTHERS THEN NULL;
            END;

            RETURN jsonb_build_object('success', true, 'status', 'approved');
        END IF;
    END IF;

    RETURN jsonb_build_object('success', false, 'message', 'إجراء غير صالح');
END;
$function$;

CREATE OR REPLACE FUNCTION public.modify_leave_request(
    p_request_id uuid,
    p_modification_type text,
    p_start_date date DEFAULT NULL::date,
    p_end_date date DEFAULT NULL::date,
    p_days_count integer DEFAULT NULL::integer,
    p_cut_date date DEFAULT NULL::date,
    p_cancellation_reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID := auth.uid();
    v_request RECORD;
    v_first_supervisor UUID;
    v_emp_name TEXT;
    v_emp_admin_role TEXT;
    v_hr RECORD;
    v_new_days INTEGER;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'غير مصرح: يجب تسجيل الدخول أولاً';
    END IF;

    PERFORM set_config('app.trusted_leave_rpc', 'true', true);

    SELECT * INTO v_request FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
    IF v_request IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود.');
    END IF;

    IF v_request.user_id::text != v_user_id::text THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعديل هذا الطلب.');
    END IF;

    SELECT full_name, admin_role INTO v_emp_name, v_emp_admin_role FROM public.profiles WHERE id = v_user_id;

    IF p_modification_type = 'canceled' THEN
        UPDATE public.leave_requests
        SET cancellation_status = 'pending',
            modification_type = 'canceled',
            cancellation_reason = p_cancellation_reason
        WHERE id = p_request_id;

        IF v_request.approval_chain IS NOT NULL AND array_length(v_request.approval_chain, 1) > 0 THEN
            v_first_supervisor := (v_request.approval_chain)[1];
        ELSE
            v_first_supervisor := v_request.supervisor_id;
        END IF;

        UPDATE public.leave_requests
        SET current_approval_step = 1, supervisor_id = v_first_supervisor
        WHERE id = p_request_id;

        IF v_first_supervisor IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_first_supervisor, v_user_id, 'leave_request', 'طلب إلغاء إجازة',
                CASE WHEN v_first_supervisor = v_user_id
                    THEN 'السيد مدير المديرية . بما انه لا يوجد طبقة عليا في المديرية تستلم طلبك ... لذا يرجى الموافقة عليه بنفسك'
                    ELSE format('طلب الموظف (%s) إلغاء إجازته المعتمدة مسبقاً', COALESCE(v_emp_name, 'موظف'))
                END,
                jsonb_build_object('request_id', p_request_id, 'leave_type', v_request.leave_type, 'is_cancellation_request', true),
                NOW()
            );
        END IF;

        RETURN jsonb_build_object('success', true, 'message', 'تم تقديم طلب إلغاء الإجازة بنجاح.');

    ELSIF p_modification_type = 'cut' THEN
        IF p_cut_date IS NULL THEN
            RETURN jsonb_build_object('success', false, 'message', 'يرجى تحديد تاريخ المباشرة.');
        END IF;

        UPDATE public.leave_requests
        SET cut_status = 'pending',
            cut_date = p_cut_date,
            modification_type = 'cut'
        WHERE id = p_request_id;

        IF v_request.supervisor_id IS NOT NULL AND v_request.supervisor_id <> v_user_id THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_request.supervisor_id, v_user_id, 'leave_request', 'طلب قطع إجازة ومباشرة',
                format('قدم الموظف (%s) طلب قطع الإجازة والمباشرة بتاريخ %s.', COALESCE(v_emp_name, 'موظف'), p_cut_date),
                jsonb_build_object('request_id', p_request_id, 'leave_type', v_request.leave_type, 'is_cut_request', true, 'cut_date', p_cut_date),
                NOW()
            );
        END IF;

        FOR v_hr IN
            SELECT id FROM public.profiles
            WHERE (admin_role IN ('hr', 'hr_supervisor') OR role = 'hr_manager')
              AND id <> v_user_id
        LOOP
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_hr.id, v_user_id, 'leave_request', 'طلب قطع إجازة (للاعتماد)',
                format('قدم الموظف (%s) طلب قطع الإجازة والمباشرة بتاريخ %s (بانتظار اعتماد الموارد البشرية).', COALESCE(v_emp_name, 'موظف'), p_cut_date),
                jsonb_build_object('request_id', p_request_id, 'leave_type', v_request.leave_type, 'is_cut_request', true, 'cut_date', p_cut_date),
                NOW()
            );
        END LOOP;

        RETURN jsonb_build_object('success', true, 'message', 'تم تقديم طلب قطع الإجازة بنجاح.');

    ELSIF p_modification_type = 'edited' THEN
        IF v_request.status <> 'pending' THEN
            RETURN jsonb_build_object('success', false, 'message', 'لا يمكن تعديل مدة طلب معتمد أو منتهي؛ استخدم خيار القطع أو الإلغاء.');
        END IF;

        v_new_days := COALESCE(p_days_count, v_request.days_count);
        IF COALESCE(v_new_days, 0) < 1 THEN
            RETURN jsonb_build_object('success', false, 'message', 'عدد الأيام غير صالح.');
        END IF;

        IF v_request.leave_type = 'regular'
           AND v_new_days > 9
           AND COALESCE(v_emp_admin_role, '') NOT IN ('developer', 'general', 'hr', 'hr_supervisor') THEN
            RETURN jsonb_build_object('success', false, 'message', 'مدة الإجازة الاعتيادية المسموحة من 1 إلى 9 أيام فقط.');
        END IF;

        IF v_request.approval_chain IS NOT NULL AND array_length(v_request.approval_chain, 1) > 0 THEN
            v_first_supervisor := (v_request.approval_chain)[1];
        ELSE
            v_first_supervisor := v_request.supervisor_id;
        END IF;

        UPDATE public.leave_requests
        SET start_date = COALESCE(p_start_date, start_date),
            end_date = COALESCE(p_end_date, end_date),
            days_count = v_new_days,
            modification_type = 'edited',
            status = 'pending',
            leave_status = 'pending',
            current_approval_step = 1,
            supervisor_id = v_first_supervisor,
            is_read_by_employee = false
        WHERE id = p_request_id;

        IF v_first_supervisor IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_first_supervisor, v_user_id, 'leave_request', 'طلب إجازة معدل',
                'تم تعديل طلب إجازة وهو بانتظار موافقتك من جديد.',
                jsonb_build_object('request_id', p_request_id, 'leave_type', v_request.leave_type),
                NOW()
            );
        END IF;

        RETURN jsonb_build_object('success', true, 'message', 'تم التعديل وإرسال الطلب للموافقة من جديد.');
    ELSE
        RETURN jsonb_build_object('success', false, 'message', 'نوع التعديل غير صالح.');
    END IF;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 4. C21 + C17: Enforce governorate isolation & AAL2 in process_service_continuity_hr_issue
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_service_continuity_hr_issue(
    p_request_id uuid,
    p_action text,
    p_official_letter_number text DEFAULT NULL::text,
    p_official_letter_date date DEFAULT NULL::date,
    p_dispatch_notes text DEFAULT NULL::text,
    p_notes text DEFAULT NULL::text,
    p_cc_recipients text[] DEFAULT '{}'::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_req RECORD;
    v_actor_id UUID := auth.uid();
    v_actor_gov TEXT;
    v_actor_admin_role TEXT;
    v_is_authorized BOOLEAN := FALSE;
    v_location_name TEXT := 'موقع العمل';
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    PERFORM public.core_require_aal2_if_enrolled();

    SELECT governorate, admin_role
    INTO v_actor_gov, v_actor_admin_role
    FROM public.profiles
    WHERE id = v_actor_id;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_actor_id
          AND COALESCE(role, '') NOT IN ('kiosk', 'visitor')
          AND (
              role = 'admin'
              OR admin_role IN ('hr', 'hr_supervisor', 'general', 'developer', 'it_supervisor')
              OR is_printer_operator = TRUE
              OR has_printer_access = TRUE
          )
    ) INTO v_is_authorized;

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'غير مصرح لك بإصدار أو معالجة كتب الاستمرارية';
    END IF;

    SELECT * INTO v_req
    FROM public.service_continuity_requests
    WHERE id = p_request_id;

    IF v_req.id IS NULL THEN
        RAISE EXCEPTION 'الطلب غير موجود';
    END IF;

    IF COALESCE(v_actor_admin_role, '') NOT IN ('developer', 'general', 'it_supervisor')
       AND v_req.governorate IS DISTINCT FROM v_actor_gov THEN
        RAISE EXCEPTION 'غير مصرح لك بمعالجة طلبات محافظة أخرى';
    END IF;

    IF v_req.status NOT IN ('pending_hr', 'pending_print') THEN
        RAISE EXCEPTION 'الطلب ليس في مرحلة الطباعة أو الإصدار الحالية (%)', v_req.status;
    END IF;

    IF v_req.work_location_id IS NOT NULL THEN
        SELECT name INTO v_location_name
        FROM public.work_locations
        WHERE id = v_req.work_location_id;
    END IF;

    IF p_action = 'issue' THEN
        IF p_official_letter_number IS NULL OR TRIM(p_official_letter_number) = '' THEN
            RAISE EXCEPTION 'يرجى إدخال رقم الكتاب الرسمي الصادر';
        END IF;

        IF p_official_letter_date IS NULL THEN
            p_official_letter_date := CURRENT_DATE;
        END IF;

        UPDATE public.service_continuity_requests
        SET
            status = 'issued_and_dispatched',
            official_letter_number = TRIM(p_official_letter_number),
            official_letter_date = p_official_letter_date,
            dispatch_notes = p_dispatch_notes,
            hr_processor_id = v_actor_id,
            hr_decision_at = NOW(),
            hr_notes = p_notes,
            cc_recipients = COALESCE(p_cc_recipients, '{}'::TEXT[]),
            is_printed = TRUE,
            printed_by_id = v_actor_id,
            printed_at = NOW(),
            updated_at = NOW()
        WHERE id = p_request_id;

        UPDATE public.system_notifications
        SET is_read = TRUE
        WHERE metadata->>'request_id' = p_request_id::TEXT
          AND type = 'service_continuity_print';

        INSERT INTO public.system_notifications (
            recipient_id, sender_id, title, content, type, metadata
        ) VALUES (
            v_req.user_id, v_actor_id,
            'تم إصدار كتاب تأييد الاستمرارية وإرساله بالبريد الداخلي',
            'تم إصدار كتاب تأييد الاستمرارية بالعدد (' || TRIM(p_official_letter_number) || ') بتاريخ (' || p_official_letter_date::TEXT || ')، وهو في طريقه إليك عبر البريد الداخلي إلى (' || COALESCE(v_location_name, 'موقع عملك') || ').',
            'success',
            jsonb_build_object(
                'request_id', p_request_id,
                'official_letter_number', TRIM(p_official_letter_number),
                'official_letter_date', p_official_letter_date,
                'location', v_location_name
            )
        );
    ELSIF p_action = 'reject' THEN
        IF p_notes IS NULL OR TRIM(p_notes) = '' THEN
            RAISE EXCEPTION 'يرجى بيان سبب عدم الإصدار أو الرفض';
        END IF;

        UPDATE public.service_continuity_requests
        SET
            status = 'rejected_by_hr',
            hr_processor_id = v_actor_id,
            hr_decision_at = NOW(),
            hr_notes = p_notes,
            rejection_reason = SUBSTRING(TRIM(p_notes) FROM 1 FOR 256),
            updated_at = NOW()
        WHERE id = p_request_id;

        UPDATE public.system_notifications
        SET is_read = TRUE
        WHERE metadata->>'request_id' = p_request_id::TEXT
          AND type = 'service_continuity_print';

        INSERT INTO public.system_notifications (
            recipient_id, sender_id, title, content, type, metadata
        ) VALUES (
            v_req.user_id, v_actor_id,
            'تم الاعتذار عن إصدار كتاب تأييد الاستمرارية',
            'نعتذر، لم يتم إصدار كتاب تأييد الاستمرارية بالسبب: (' || p_notes || '). يرجى مراجعة شعبة الموارد البشرية أو تقديم طلب جديد بعد تصحيح النواقص.',
            'error',
            jsonb_build_object('request_id', p_request_id, 'reason', p_notes)
        );
    ELSE
        RAISE EXCEPTION 'الإجراء غير صالح (%)', p_action;
    END IF;

    INSERT INTO public.service_continuity_audit_log (
        request_id, actor_id, action, action_details, governorate
    ) VALUES (
        p_request_id, v_actor_id, 'hr_decision_' || p_action,
        jsonb_build_object('notes', p_notes, 'dispatch_notes', p_dispatch_notes, 'letter_number', p_official_letter_number, 'cc_recipients', p_cc_recipients),
        v_req.governorate
    );

    RETURN jsonb_build_object('success', TRUE, 'action', p_action);
END;
$function$;

NOTIFY pgrst, 'reload schema';
