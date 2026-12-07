-- D178: ترقية نظام الواجب الرسمي (وسط الدوام / نهاية الدوام + إشعار المسؤول وبديله + إغلاق إشعار الآخر + سبب الرفض الاختياري + اقتراحات المواقع)
BEGIN;

-- 1. دالة آمنة لإرجاع قائمة مواقع الواجب السابقة لاقتراحها في الحقل (دون كشف أي بيانات شخصية للموظفين)
CREATE OR REPLACE FUNCTION public.get_duty_destination_suggestions()
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_gov text;
    v_res text[];
BEGIN
    IF v_uid IS NULL THEN
        RETURN ARRAY[]::text[];
    END IF;

    SELECT COALESCE(governorate, 'karbala') INTO v_gov
    FROM public.profiles
    WHERE id = v_uid;

    SELECT ARRAY_AGG(dest ORDER BY last_used DESC)
    INTO v_res
    FROM (
        SELECT TRIM(lr.destination) AS dest, MAX(lr.created_at) AS last_used
        FROM public.leave_requests lr
        INNER JOIN public.profiles p ON p.id = lr.user_id
        WHERE lr.leave_type = 'duty'
          AND lr.destination IS NOT NULL
          AND TRIM(lr.destination) <> ''
          AND COALESCE(p.governorate, 'karbala') = v_gov
        GROUP BY TRIM(lr.destination)
        ORDER BY last_used DESC
        LIMIT 60
    ) t;

    RETURN COALESCE(v_res, ARRAY[]::text[]);
END;
$$;

REVOKE ALL ON FUNCTION public.get_duty_destination_suggestions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_duty_destination_suggestions() TO authenticated;

-- 2. تحديث process_leave_approval للسماح لبديل المسؤول (deputy_manager_id) بالموافقة/الرفض، وحفظ سبب الرفض، ومنع التكرار
CREATE OR REPLACE FUNCTION public.process_leave_approval(
    p_request_id uuid,
    p_action text,
    p_notes text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_request RECORD;
    v_step INTEGER;
    v_chain_len INTEGER;
    v_next_supervisor UUID;
    v_is_deputy BOOLEAN := FALSE;
BEGIN
    SELECT * INTO v_request FROM public.leave_requests WHERE id = p_request_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود');
    END IF;

    -- منع المعالجة المكررة إن كان المسؤول الآخر أو البديل قد حسم الطلب للتو
    IF v_request.status IN ('approved', 'rejected', 'canceled') THEN
        RETURN jsonb_build_object('success', false, 'message', 'تمت معالجة هذا الطلب مسبقاً');
    END IF;

    -- فحص إن كان المستخدم الحالي هو بديل المسؤول المباشر في جدول التشكيلات
    SELECT EXISTS (
        SELECT 1
        FROM public.departments d
        WHERE d.manager_id = v_request.supervisor_id
          AND d.deputy_manager_id = auth.uid()
    ) INTO v_is_deputy;

    -- حارس الصلاحية: المسؤول الحالي أو بديله المعتمد أو مستخدم متميز فقط
    IF v_request.supervisor_id IS DISTINCT FROM auth.uid()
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
            PERFORM public.core_settle_request_approval(p_request_id, auth.uid(), 'rejected', p_notes);
        EXCEPTION WHEN OTHERS THEN
            NULL;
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
                PERFORM public.core_settle_request_approval(p_request_id, auth.uid(), 'approved', p_notes);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;

            RETURN jsonb_build_object('success', true, 'status', 'approved');
        END IF;
    END IF;

    RETURN jsonb_build_object('success', false, 'message', 'إجراء غير صالح');
END;
$function$;

-- 3. تحديث core_settle_request_approval:
--    - للواجب الرسمي (duty): إخفاء وحفظ إشعار الطرف الآخر (is_read = TRUE + leave_fyi)
--    - تضمين اسم الرافض وسبب الرفض الاختياري في إشعار الموظف
CREATE OR REPLACE FUNCTION public.core_settle_request_approval(
    p_request_id uuid,
    p_approver_id uuid,
    p_action text,
    p_notes text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_approver_name TEXT;
    v_requester_id UUID;
    v_requester_name TEXT;
    v_leave_type TEXT;
    v_subtype TEXT;
    v_destination TEXT;
    v_start_date DATE;
    v_end_date DATE;
    v_days_count INT;
    v_with_pay BOOLEAN;
    v_reason TEXT;
    v_gov TEXT;
    v_action_ar TEXT;
    v_duty_sub_ar TEXT;
    v_emp_title TEXT;
    v_emp_content TEXT;
    v_clean_notes TEXT := NULLIF(TRIM(COALESCE(p_notes, '')), '');
    v_finance_manager_id UUID;
    v_finance_deputy_id UUID;
    v_fin_body TEXT;
    v_fin_meta JSONB;
BEGIN
    SELECT full_name INTO v_approver_name FROM public.profiles WHERE id = p_approver_id;

    SELECT user_id, leave_type, time_off_subtype, destination, start_date, end_date, days_count, COALESCE(with_pay, TRUE), reason
    INTO v_requester_id, v_leave_type, v_subtype, v_destination, v_start_date, v_end_date, v_days_count, v_with_pay, v_reason
    FROM public.leave_requests WHERE id = p_request_id;

    IF v_requester_id IS NULL THEN
        RETURN jsonb_build_object('success', FALSE, 'message', 'الطلب غير موجود');
    END IF;

    SELECT full_name, COALESCE(governorate, 'karbala') INTO v_requester_name, v_gov
    FROM public.profiles WHERE id = v_requester_id;

    v_action_ar := CASE WHEN p_action = 'approved' THEN 'الموافقة على' ELSE 'رفض' END;

    -- تسوية إشعارات الطرف الآخر (المسؤول أو بديله):
    -- للواجب الرسمي: يُحفظ كمقروء (is_read = TRUE) ليختفي فوراً من الجرس ويبقى محفوظاً في السجل
    UPDATE public.system_notifications
    SET
        type = 'leave_fyi',
        is_read = CASE WHEN v_leave_type = 'duty' THEN TRUE ELSE is_read END,
        title = format('للعلم فقط: تم %s الطلب', v_action_ar),
        content = format('قام المسؤول (%s) بـ %s طلب الموظف (%s)', COALESCE(v_approver_name, 'مسؤول'), v_action_ar, COALESCE(v_requester_name, 'موظف')),
        metadata = metadata || jsonb_build_object(
            'fyi_action_by', COALESCE(v_approver_name, 'مسؤول'),
            'fyi_action', p_action,
            'is_actionable', FALSE,
            'can_acknowledge', (v_leave_type <> 'duty')
        )
    WHERE metadata->>'request_id' = p_request_id::text
      AND recipient_id <> p_approver_id
      AND is_read = FALSE;

    UPDATE public.system_notifications
    SET is_read = TRUE
    WHERE metadata->>'request_id' = p_request_id::text
      AND recipient_id = p_approver_id;

    IF v_leave_type = 'duty' THEN
        v_duty_sub_ar := CASE v_subtype
            WHEN 'mid_shift' THEN ' (وسط الدوام)'
            WHEN 'shift_end' THEN ' (نهاية الدوام)'
            ELSE ''
        END;
        v_emp_title := format('تم %s طلب الواجب الرسمي%s', v_action_ar, v_duty_sub_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب خروجك لتنفيذ واجب رسمي%s إلى (%s) بتاريخ (%s).',
                                COALESCE(v_approver_name, 'المسؤول'), v_action_ar, v_duty_sub_ar, COALESCE(v_destination, 'الجهة المحددة'), v_start_date);
        IF p_action = 'rejected' AND v_clean_notes IS NOT NULL THEN
            v_emp_content := v_emp_content || E'\nالسبب: ' || v_clean_notes;
        END IF;
    ELSIF v_leave_type = 'time_off' THEN
        v_emp_title := format('تم %s طلب الإجازة الزمنية', v_action_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب إجازتك الزمنية بتاريخ (%s).',
                                COALESCE(v_approver_name, 'المسؤول'), v_action_ar, v_start_date);
    ELSIF v_leave_type = 'long_regular' AND p_action = 'approved' THEN
        v_emp_title := 'تمت الموافقة من المسؤول المباشر على الإجازة الطويلة';
        v_emp_content := format('تمت الموافقة على طلب الإجازة من قبل المسؤول المباشر (%s). لذا يجب عليك مراجعة الموارد البشرية لاستكمال براءة الذمة وإصدار الأمر.',
                                COALESCE(v_approver_name, 'المسؤول المباشر'));
    ELSIF v_leave_type = 'long_regular' THEN
        v_emp_title := format('تم %s طلب الإجازة الطويلة', v_action_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب إجازتك الطويلة البالغة %s يوم.',
                                COALESCE(v_approver_name, 'المسؤول'), v_action_ar, COALESCE(v_days_count, 10));
    ELSE
        v_emp_title := format('تم %s طلب الإجازة', v_action_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب إجازتك للفترة من (%s) إلى (%s).',
                                COALESCE(v_approver_name, 'المسؤول'), v_action_ar, v_start_date, v_end_date);
    END IF;

    INSERT INTO public.system_notifications (
        recipient_id, sender_id, type, title, content, is_read, metadata, created_at
    ) VALUES (
        v_requester_id,
        p_approver_id,
        'leave_response',
        v_emp_title,
        v_emp_content,
        FALSE,
        jsonb_build_object(
            'request_id', p_request_id,
            'leave_type', v_leave_type,
            'time_off_subtype', v_subtype,
            'action', p_action,
            'action_by', v_approver_name,
            'notes', v_clean_notes,
            'can_acknowledge', (v_leave_type = 'long_regular' AND p_action = 'approved')
        ),
        NOW()
    );

    -- عند موافقة المسؤول المباشر على الإجازة الطويلة: تحويل فوري في نفس الوقت لمسؤول المالي والإداري وبديله
    IF v_leave_type = 'long_regular' AND p_action = 'approved' THEN
        UPDATE public.leave_requests
        SET finance_status = 'pending_finance'
        WHERE id = p_request_id;

        SELECT manager_id, deputy_manager_id
        INTO v_finance_manager_id, v_finance_deputy_id
        FROM public.departments
        WHERE governorate = v_gov
          AND (name LIKE '%المالي والاداري%' OR name LIKE '%المالية والادارية%' OR name LIKE '%المالي والإداري%')
        ORDER BY CASE WHEN name LIKE '%المالي والاداري%' THEN 1 ELSE 2 END ASC
        LIMIT 1;

        v_fin_body := format(
            'قدم الموظف (%s) طلب إجازة اعتيادية طويلة لمدة (%s يوم) (%s) بعد موافقة المسؤول المباشر (%s).',
            COALESCE(v_requester_name, 'موظف'),
            COALESCE(v_days_count, 10),
            CASE WHEN v_with_pay THEN 'براتب تام' ELSE 'بدون راتب' END,
            COALESCE(v_approver_name, 'المسؤول')
        );

        v_fin_meta := jsonb_build_object(
            'request_id', p_request_id,
            'leave_type', 'long_regular',
            'requester_id', v_requester_id,
            'requester_name', COALESCE(v_requester_name, 'موظف'),
            'days_count', COALESCE(v_days_count, 10),
            'with_pay', v_with_pay,
            'notes', COALESCE(v_reason, ''),
            'supervisor_name', COALESCE(v_approver_name, '')
        );

        IF v_finance_manager_id IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, title, content, type, metadata, created_at
            ) VALUES (
                v_finance_manager_id, v_requester_id,
                'طلب إجازة اعتيادية طويلة للمراجعة والاعتماد',
                v_fin_body,
                'long_leave_finance',
                v_fin_meta,
                NOW()
            );
        END IF;

        IF v_finance_deputy_id IS NOT NULL AND v_finance_deputy_id IS DISTINCT FROM v_finance_manager_id THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, title, content, type, metadata, created_at
            ) VALUES (
                v_finance_deputy_id, v_requester_id,
                'طلب إجازة اعتيادية طويلة للمراجعة والاعتماد (نسخة البديل)',
                v_fin_body,
                'long_leave_finance',
                v_fin_meta,
                NOW()
            );
        END IF;
    END IF;

    RETURN jsonb_build_object('success', TRUE);
END;
$function$;

COMMIT;


-- 4. زناد توزيع إشعار الواجب الرسمي تلقائياً إلى بديل المسؤول المباشر (deputy_manager_id) في نفس اللحظة
BEGIN;

CREATE OR REPLACE FUNCTION public.trg_fn_fanout_duty_notif_to_deputy()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_deputy_id UUID;
BEGIN
    IF NEW.type = 'leave_request'
       AND COALESCE(NEW.metadata->>'leave_type', '') = 'duty'
       AND COALESCE(NEW.metadata->>'is_deputy_copy', 'false') <> 'true' THEN

        SELECT d.deputy_manager_id INTO v_deputy_id
        FROM public.departments d
        WHERE d.manager_id = NEW.recipient_id
          AND d.deputy_manager_id IS NOT NULL
          AND d.deputy_manager_id IS DISTINCT FROM NEW.recipient_id
        LIMIT 1;

        IF v_deputy_id IS NOT NULL THEN
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, is_read, metadata, created_at
            ) VALUES (
                v_deputy_id,
                NEW.sender_id,
                NEW.type,
                NEW.title || ' (نسخة البديل)',
                NEW.content,
                FALSE,
                COALESCE(NEW.metadata, '{}'::jsonb) || jsonb_build_object('is_deputy_copy', true),
                NEW.created_at
            );
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fanout_duty_notif_to_deputy ON public.system_notifications;
CREATE TRIGGER trg_fanout_duty_notif_to_deputy
AFTER INSERT ON public.system_notifications
FOR EACH ROW
EXECUTE FUNCTION public.trg_fn_fanout_duty_notif_to_deputy();

COMMIT;

-- 5) سياسة SELECT ضيقة على leave_requests لتمكين المعاون من فتح تفاصيل طلبات الواجب الرسمي الموجهة لمديره
DROP POLICY IF EXISTS "Deputies can view duty requests of their supervisor" ON public.leave_requests;
CREATE POLICY "Deputies can view duty requests of their supervisor"
ON public.leave_requests
FOR SELECT
TO authenticated
USING (
  leave_type = 'duty'
  AND EXISTS (
    SELECT 1
    FROM public.departments d
    WHERE d.manager_id = leave_requests.supervisor_id
      AND d.deputy_manager_id = auth.uid()
  )
);
