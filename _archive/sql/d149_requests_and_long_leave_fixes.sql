-- 1. جعل رقم كتاب الإجازة وتاريخه وصورته اختيارية في جدول حركات الموارد البشرية
ALTER TABLE public.hr_movement_requests
    ALTER COLUMN leave_order_number DROP NOT NULL,
    ALTER COLUMN leave_order_date DROP NOT NULL,
    ALTER COLUMN attachment_url DROP NOT NULL;

-- 2. تحديث دالة تقديم طلب الانفكاك/المباشرة لجعل رقم الكتاب وتاريخه وصورته اختيارية فعلياً
CREATE OR REPLACE FUNCTION public.submit_hr_movement_request(
    p_movement_type text,
    p_effective_date date,
    p_leave_order_number text DEFAULT NULL::text,
    p_leave_order_date date DEFAULT NULL::date,
    p_attachment_url text DEFAULT NULL::text,
    p_with_pay boolean DEFAULT true,
    p_linked_leave_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID := auth.uid();
    v_user_name TEXT;
    v_gov TEXT;
    v_finance_dept_id UUID;
    v_finance_manager_id UUID;
    v_finance_deputy_id UUID;
    v_req_id UUID;
    v_type_label TEXT;
    v_date_label TEXT;
    v_order_num TEXT;
    v_attach TEXT;
    v_order_part TEXT := '';
    v_notif_body TEXT;
    v_meta JSONB;
BEGIN
    IF v_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'المستخدم غير مسجل الدخول');
    END IF;

    IF p_movement_type NOT IN ('disengagement', 'resumption') THEN
        RETURN jsonb_build_object('success', false, 'message', 'نوع الطلب غير صالح');
    END IF;

    IF p_effective_date IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'يرجى تحديد التاريخ المطلوب');
    END IF;

    v_order_num := NULLIF(TRIM(COALESCE(p_leave_order_number, '')), '');
    v_attach := NULLIF(TRIM(COALESCE(p_attachment_url, '')), '');

    SELECT full_name, COALESCE(governorate, 'karbala')
    INTO v_user_name, v_gov
    FROM public.profiles WHERE id = v_user_id;

    SELECT id, manager_id, deputy_manager_id
    INTO v_finance_dept_id, v_finance_manager_id, v_finance_deputy_id
    FROM public.departments
    WHERE governorate = v_gov
      AND (name LIKE '%المالي والاداري%' OR name LIKE '%المالية والادارية%' OR name LIKE '%المالي والإداري%')
    ORDER BY CASE WHEN name LIKE '%المالي والاداري%' THEN 1 ELSE 2 END ASC
    LIMIT 1;

    INSERT INTO public.hr_movement_requests (
        user_id, movement_type, reason_type, effective_date,
        leave_order_number, leave_order_date, attachment_url,
        with_pay, linked_leave_id, status, governorate
    ) VALUES (
        v_user_id, p_movement_type, 'long_leave', p_effective_date,
        v_order_num, p_leave_order_date, v_attach,
        COALESCE(p_with_pay, TRUE), p_linked_leave_id, 'pending_finance', v_gov
    ) RETURNING id INTO v_req_id;

    v_type_label := CASE WHEN p_movement_type = 'disengagement' THEN 'انفكاك' ELSE 'مباشرة' END;
    v_date_label := CASE WHEN p_movement_type = 'disengagement' THEN 'تاريخ الانفكاك' ELSE 'تاريخ المباشرة' END;

    IF v_order_num IS NOT NULL OR p_leave_order_date IS NOT NULL THEN
        v_order_part := format(
            ' | كتاب الإجازة: %s%s',
            COALESCE(v_order_num, '—'),
            CASE WHEN p_leave_order_date IS NOT NULL THEN ' بتاريخ (' || p_leave_order_date::text || ')' ELSE '' END
        );
    END IF;

    v_notif_body := format(
        'قدم الموظف (%s) طلب (%s) لإجازة طويلة — %s: %s%s.',
        COALESCE(v_user_name, 'موظف'),
        v_type_label,
        v_date_label,
        p_effective_date::text,
        v_order_part
    );

    v_meta := jsonb_build_object(
        'request_id', v_req_id,
        'movement_type', p_movement_type,
        'movement_label', v_type_label,
        'requester_id', v_user_id,
        'requester_name', COALESCE(v_user_name, 'موظف'),
        'effective_date', p_effective_date,
        'leave_order_number', v_order_num,
        'leave_order_date', p_leave_order_date,
        'attachment_url', v_attach,
        'with_pay', COALESCE(p_with_pay, TRUE)
    );

    IF v_finance_manager_id IS NOT NULL THEN
        INSERT INTO public.system_notifications (
            recipient_id, sender_id, title, content, type, metadata, created_at
        ) VALUES (
            v_finance_manager_id, v_user_id,
            format('طلب %s جديد (إجازة طويلة)', v_type_label),
            v_notif_body,
            'hr_movement_finance',
            v_meta,
            NOW()
        );
    END IF;

    IF v_finance_deputy_id IS NOT NULL AND v_finance_deputy_id IS DISTINCT FROM v_finance_manager_id THEN
        INSERT INTO public.system_notifications (
            recipient_id, sender_id, title, content, type, metadata, created_at
        ) VALUES (
            v_finance_deputy_id, v_user_id,
            format('طلب %s جديد (نسخة البديل)', v_type_label),
            v_notif_body,
            'hr_movement_finance',
            v_meta,
            NOW()
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'request_id', v_req_id,
        'message', format('تم إرسال طلب الـ%s بنجاح إلى مسؤول القسم المالي والإداري وبديله.', v_type_label)
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'message', SQLERRM);
END;
$function$;

-- 3. تضمين اسم الموظف مقدم الطلب في إشعار المسؤول المباشر بعد موافقة البديل
CREATE OR REPLACE FUNCTION public.respond_to_substitute_request(p_request_id uuid, p_action text, p_rejection_reason text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_req RECORD;
    v_sub_name TEXT;
    v_emp_name TEXT;
    v_notif_title TEXT;
    v_notif_content TEXT;
    v_subtype_label TEXT;
BEGIN
    SELECT * INTO v_req FROM public.leave_requests WHERE id = p_request_id;
    IF v_req.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود');
    END IF;

    IF v_req.substitute_id IS NULL OR v_req.substitute_id <> auth.uid() THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بالرد على هذا الطلب كبديل');
    END IF;

    IF v_req.substitute_status <> 'pending' THEN
        RETURN jsonb_build_object('success', false, 'message', 'تم الرد على هذا الطلب مسبقاً');
    END IF;

    SELECT full_name INTO v_sub_name FROM public.profiles WHERE id = auth.uid();
    SELECT full_name INTO v_emp_name FROM public.profiles WHERE id = v_req.user_id;

    IF p_action = 'approve' THEN
        UPDATE public.leave_requests
        SET substitute_status = 'approved',
            substitute_action_at = NOW()
        WHERE id = p_request_id;

        INSERT INTO public.system_notifications (
            recipient_id, sender_id, type, title, content, metadata, created_at
        ) VALUES (
            v_req.user_id, auth.uid(), 'substitute_response',
            '✅ موافقة الموظف البديل',
            CASE WHEN v_req.leave_type = 'long_regular' THEN 'وافق الزميل (' || COALESCE(v_sub_name, 'البديل') || ') على التكليف كبديل عنك في إجازتك الطويلة (' || COALESCE(v_req.days_count, 10) || ' يوم)، وأنت الآن بانتظار موافقة المسؤول المباشر.' ELSE 'وافق الزميل (' || COALESCE(v_sub_name, 'البديل') || ') على التكليف كبديل عنك لتاريخ ' || COALESCE(v_req.start_date::text, 'يُحدد لاحقاً') || '. تم الآن إرسال طلبك تلقائياً إلى مسؤولك المباشر للاعتماد.' END,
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
            ELSE
                IF v_req.leave_type = 'long_regular' THEN
                    v_notif_title := 'طلب إجازة اعتيادية طويلة (معتمد من البديل)';
                    v_notif_content := 'قدّم الموظف (' || COALESCE(v_emp_name, 'الموظف') || ') طلب إجازة اعتيادية طويلة لمدة (' || COALESCE(v_req.days_count, 10) || ' يوم)، ووافق البديل (' || COALESCE(v_sub_name, 'البديل') || ') على طلبه.' || CASE WHEN COALESCE(TRIM(v_req.reason), '') <> '' THEN ' (' || TRIM(v_req.reason) || ')' ELSE '' END;
                ELSE
                    v_notif_title := 'طلب إجازة جديد (معتمد من البديل)';
                    v_notif_content := 'قدّم الموظف (' || COALESCE(v_emp_name, 'الموظف') || ') طلب إجازة جديد بانتظار موافقتك بعد موافقة البديل (' || COALESCE(v_sub_name, 'البديل') || ').' || CASE WHEN COALESCE(TRIM(v_req.reason), '') <> '' THEN ' (' || TRIM(v_req.reason) || ')' ELSE '' END;
                END IF;
            END IF;

            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_req.supervisor_id, v_req.user_id, 'leave_request',
                v_notif_title, v_notif_content,
                jsonb_build_object(
                    'request_id', p_request_id,
                    'leave_type', v_req.leave_type,
                    'time_off_subtype', v_req.time_off_subtype,
                    'with_request', v_req.with_request,
                    'employee_name', v_emp_name,
                    'substitute_id', auth.uid(),
                    'substitute_name', v_sub_name
                ),
                NOW()
            );
        END IF;

        RETURN jsonb_build_object('success', true, 'message', 'تمت الموافقة على التكليف كبديل وتوجيه الطلب للمسؤول بنجاح.');

    ELSIF p_action = 'reject' THEN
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
            v_req.user_id, auth.uid(), 'substitute_response',
            '❌ اعتذار الموظف البديل',
            'اعتذر الزميل (' || COALESCE(v_sub_name, 'البديل') || ') عن التكليف كبديل' || CASE WHEN p_rejection_reason IS NOT NULL AND p_rejection_reason <> '' THEN ' لسبب: ' || p_rejection_reason ELSE '' END || '. يرجى اختيار بديل آخر أو مراجعة الطلب.',
            jsonb_build_object('request_id', p_request_id, 'status', 'rejected', 'reason', p_rejection_reason),
            NOW()
        );

        RETURN jsonb_build_object('success', true, 'message', 'تم تسجيل اعتذارك وإشعار صاحب الطلب بنجاح.');
    ELSE
        RETURN jsonb_build_object('success', false, 'message', 'إجراء غير معروف');
    END IF;
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'message', SQLERRM);
END;
$function$;

-- 4. تأجيل خصم رصيد الإجازة الطويلة حتى حلول تاريخ الانفكاك الفعلي
CREATE OR REPLACE FUNCTION public.handle_leave_state_machine()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_previous_balance INTEGER;
    v_new_balance INTEGER;
    v_leave_year INTEGER;
    v_action_type TEXT;
    v_paid_days INTEGER;
    v_unpaid_days INTEGER;
    v_today DATE := (NOW() AT TIME ZONE 'Asia/Baghdad')::date;
BEGIN
    IF TG_OP = 'UPDATE' AND (
       (NEW.leave_status = 'approved' AND OLD.leave_status IS DISTINCT FROM 'approved')
       OR (NEW.cancellation_status = 'approved' AND OLD.cancellation_status IS DISTINCT FROM 'approved')
    ) THEN
        IF (auth.uid() != NEW.supervisor_id) AND (NOT public.is_privileged_user()) AND (COALESCE(NEW.is_mandatory, false) = false) THEN
            RAISE EXCEPTION 'Unauthorized';
        END IF;
    END IF;

    IF TG_OP = 'UPDATE'
       AND NEW.status = OLD.status
       AND NEW.leave_status = OLD.leave_status
       AND NEW.cancellation_status = OLD.cancellation_status
       AND NEW.cut_status = OLD.cut_status
       AND NEW.start_date IS NOT DISTINCT FROM OLD.start_date
    THEN
        RETURN NEW;
    END IF;

    IF NEW.leave_type IN ('dispatch', 'duty', 'time_off') THEN
        RETURN NEW;
    END IF;

    -- الإجازة الطويلة قبل تقديم وموافقة طلب الانفكاك (start_date IS NULL) لا تُخصم
    IF NEW.leave_type = 'long_regular' AND NEW.start_date IS NULL THEN
        RETURN NEW;
    END IF;

    IF NEW.leave_type IN ('sick', 'long_sick') THEN
        SELECT sick_leaves_balance INTO v_previous_balance
        FROM public.financial_records WHERE user_id = NEW.user_id;
    ELSE
        SELECT remaining_leaves_balance INTO v_previous_balance
        FROM public.financial_records WHERE user_id = NEW.user_id;
    END IF;

    IF v_previous_balance IS NULL THEN
        RAISE EXCEPTION 'لم يتم العثور على سجل مالي للموظف صاحب الطلب.';
    END IF;

    IF NEW.leave_type = 'unpaid' THEN
        v_paid_days := 0;
        v_unpaid_days := NEW.days_count;
    ELSIF NEW.leave_type = 'long_regular' AND COALESCE(NEW.with_pay, TRUE) = FALSE THEN
        v_paid_days := 0;
        v_unpaid_days := NEW.days_count;
    ELSE
        v_unpaid_days := COALESCE(NEW.unpaid_days, 0);
        v_paid_days := NEW.days_count - v_unpaid_days;
    END IF;

    -- القاعدة 1: الموافقة والخصم (للطويلة لا يُخصم إلا إذا حلّ يوم الانفكاك start_date <= v_today)
    IF (
        (TG_OP = 'INSERT' AND NEW.leave_status = 'approved') OR
        (TG_OP = 'UPDATE' AND NEW.leave_status = 'approved' AND (OLD.leave_status IS DISTINCT FROM 'approved' OR OLD.start_date IS NULL))
       )
       AND NEW.is_deducted = FALSE
       AND NEW.start_date IS NOT NULL
       AND (NEW.leave_type <> 'long_regular' OR NEW.start_date <= v_today)
    THEN
        IF NEW.leave_type IN ('sick', 'long_sick') THEN
            UPDATE public.financial_records SET sick_leaves_balance = sick_leaves_balance - v_paid_days WHERE user_id = NEW.user_id;
        ELSIF NEW.leave_type IN ('regular', 'long_regular') THEN
            UPDATE public.financial_records SET remaining_leaves_balance = remaining_leaves_balance - v_paid_days WHERE user_id = NEW.user_id;
        END IF;

        IF v_unpaid_days > 0 THEN
            UPDATE public.financial_records SET unpaid_leaves_total = COALESCE(unpaid_leaves_total, 0) + v_unpaid_days WHERE user_id = NEW.user_id;
        END IF;

        NEW.is_deducted := TRUE;
        v_leave_year := CAST(EXTRACT(YEAR FROM NEW.start_date) AS INTEGER);

        INSERT INTO public.leaves_details (user_id, year, leave_type, start_date, end_date, duration, created_at)
        VALUES (NEW.user_id, v_leave_year, 'normal', NEW.start_date, COALESCE(NEW.end_date, NEW.start_date), NEW.days_count, NOW());

        v_action_type := 'leave_approved';
        v_new_balance := v_previous_balance - v_paid_days;

    -- القاعدة 2: الموافقة على الإلغاء (فقط إذا كان قد خُصم فعلياً)
    ELSIF TG_OP = 'UPDATE' AND (NEW.cancellation_status = 'approved' AND OLD.cancellation_status IS DISTINCT FROM 'approved') AND NEW.is_deducted = TRUE THEN
        IF NEW.leave_type IN ('sick', 'long_sick') THEN
            UPDATE public.financial_records SET sick_leaves_balance = sick_leaves_balance + v_paid_days WHERE user_id = NEW.user_id;
        ELSIF NEW.leave_type IN ('regular', 'long_regular') THEN
            UPDATE public.financial_records SET remaining_leaves_balance = remaining_leaves_balance + v_paid_days WHERE user_id = NEW.user_id;
        END IF;

        IF v_unpaid_days > 0 THEN
            UPDATE public.financial_records SET unpaid_leaves_total = GREATEST(0, COALESCE(unpaid_leaves_total, 0) - v_unpaid_days) WHERE user_id = NEW.user_id;
        END IF;

        NEW.is_deducted := FALSE;
        DELETE FROM public.leaves_details WHERE user_id = NEW.user_id AND start_date = NEW.start_date AND duration = NEW.days_count;
        v_action_type := 'cancellation_approved';
        v_new_balance := v_previous_balance + v_paid_days;

    -- القاعدة 3: الرفض المتأخر بعد الخصم
    ELSIF TG_OP = 'UPDATE' AND (NEW.leave_status = 'rejected' AND OLD.leave_status IS DISTINCT FROM 'rejected') AND NEW.is_deducted = TRUE THEN
        IF NEW.leave_type IN ('sick', 'long_sick') THEN
            UPDATE public.financial_records SET sick_leaves_balance = sick_leaves_balance + v_paid_days WHERE user_id = NEW.user_id;
        ELSIF NEW.leave_type IN ('regular', 'long_regular') THEN
            UPDATE public.financial_records SET remaining_leaves_balance = remaining_leaves_balance + v_paid_days WHERE user_id = NEW.user_id;
        END IF;

        IF v_unpaid_days > 0 THEN
            UPDATE public.financial_records SET unpaid_leaves_total = GREATEST(0, COALESCE(unpaid_leaves_total, 0) - v_unpaid_days) WHERE user_id = NEW.user_id;
        END IF;

        NEW.is_deducted := FALSE;
        DELETE FROM public.leaves_details WHERE user_id = NEW.user_id AND start_date = NEW.start_date AND duration = NEW.days_count;
        v_action_type := 'leave_rejected_after_deduction';
        v_new_balance := v_previous_balance + v_paid_days;
    END IF;

    IF v_action_type IS NOT NULL AND TG_OP = 'UPDATE' THEN
        INSERT INTO public.leave_history (leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at)
        VALUES (NEW.id, v_action_type, v_previous_balance, v_new_balance, COALESCE(auth.uid(), NEW.user_id), NOW());
    END IF;

    RETURN NEW;
END;
$function$;

-- 5. دالة الجدولة اليومية لخصم الإجازات الطويلة عند حلول تاريخ الانفكاك المحدد
CREATE OR REPLACE FUNCTION public.apply_due_long_leave_deductions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_today DATE := (NOW() AT TIME ZONE 'Asia/Baghdad')::date;
    v_rec RECORD;
    v_prev_bal INTEGER;
    v_paid_days INTEGER;
    v_unpaid_days INTEGER;
    v_count INTEGER := 0;
BEGIN
    FOR v_rec IN
        SELECT *
        FROM public.leave_requests
        WHERE leave_type = 'long_regular'
          AND leave_status = 'approved'
          AND status = 'approved'
          AND COALESCE(is_deducted, FALSE) = FALSE
          AND COALESCE(cancellation_status, '') <> 'approved'
          AND start_date IS NOT NULL
          AND start_date <= v_today
        FOR UPDATE
    LOOP
        SELECT remaining_leaves_balance INTO v_prev_bal
        FROM public.financial_records
        WHERE user_id = v_rec.user_id;

        IF v_prev_bal IS NULL THEN
            CONTINUE;
        END IF;

        IF COALESCE(v_rec.with_pay, TRUE) = FALSE THEN
            v_paid_days := 0;
            v_unpaid_days := COALESCE(v_rec.days_count, 0);
        ELSE
            v_unpaid_days := COALESCE(v_rec.unpaid_days, 0);
            v_paid_days := GREATEST(0, COALESCE(v_rec.days_count, 0) - v_unpaid_days);
        END IF;

        UPDATE public.financial_records
        SET remaining_leaves_balance = remaining_leaves_balance - v_paid_days,
            unpaid_leaves_total = COALESCE(unpaid_leaves_total, 0) + v_unpaid_days,
            updated_at = NOW()
        WHERE user_id = v_rec.user_id;

        UPDATE public.leave_requests
        SET is_deducted = TRUE
        WHERE id = v_rec.id;

        INSERT INTO public.leaves_details (user_id, year, leave_type, start_date, end_date, duration, created_at)
        VALUES (
            v_rec.user_id,
            EXTRACT(YEAR FROM v_rec.start_date)::integer,
            'normal',
            v_rec.start_date,
            COALESCE(v_rec.end_date, v_rec.start_date),
            v_rec.days_count,
            NOW()
        );

        INSERT INTO public.leave_history (leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at)
        VALUES (v_rec.id, 'leave_approved', v_prev_bal, v_prev_bal - v_paid_days, v_rec.user_id, NOW());

        v_count := v_count + 1;
    END LOOP;

    RETURN v_count;
END;
$function$;

-- 6. جدولة pg_cron يومياً الساعة 00:05 بتوقيت بغداد (21:05 UTC)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'apply_due_long_leave_deductions_daily') THEN
        PERFORM cron.unschedule('apply_due_long_leave_deductions_daily');
    END IF;
    PERFORM cron.schedule(
        'apply_due_long_leave_deductions_daily',
        '5 21 * * *',
        'SELECT public.apply_due_long_leave_deductions();'
    );
END $$;
