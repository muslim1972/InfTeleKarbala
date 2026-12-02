ALTER TABLE public.hr_movement_requests
    ALTER COLUMN leave_order_number DROP NOT NULL,
    ALTER COLUMN leave_order_date DROP NOT NULL,
    ALTER COLUMN attachment_url DROP NOT NULL;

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
NOTIFY pgrst, 'reload schema';
