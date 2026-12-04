-- D158: إسقاط النسخة المكررة من public.modify_leave_request وتحصين النسخة الوحيدة بـ search_path وإشعار القطع

DROP FUNCTION IF EXISTS public.modify_leave_request(uuid, text, date, date, integer, date);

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
    v_user_id UUID;
    v_request RECORD;
    v_first_supervisor UUID;
    v_emp_name TEXT;
    v_hr RECORD;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'غير مصرح: يجب تسجيل الدخول أولاً';
    END IF;

    SELECT * INTO v_request FROM public.leave_requests WHERE id = p_request_id;
    IF v_request IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطلب غير موجود.');
    END IF;

    IF v_request.user_id::text != v_user_id::text THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعديل هذا الطلب.');
    END IF;

    SELECT full_name INTO v_emp_name FROM public.profiles WHERE id = v_user_id;

    -- معالجة الإلغاء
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

    -- معالجة قطع الإجازة والمباشرة
    ELSIF p_modification_type = 'cut' THEN
        IF p_cut_date IS NULL THEN
            RETURN jsonb_build_object('success', false, 'message', 'يرجى تحديد تاريخ المباشرة.');
        END IF;

        UPDATE public.leave_requests
        SET cut_status = 'pending',
            cut_date = p_cut_date,
            modification_type = 'cut'
        WHERE id = p_request_id;

        -- إشعار المسؤول المباشر ومشرفي الموارد البشرية بطلب القطع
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

    -- تعديل بيانات الطلب
    ELSIF p_modification_type = 'edited' THEN
        IF v_request.approval_chain IS NOT NULL AND array_length(v_request.approval_chain, 1) > 0 THEN
            v_first_supervisor := (v_request.approval_chain)[1];
        ELSE
            v_first_supervisor := v_request.supervisor_id;
        END IF;

        UPDATE public.leave_requests
        SET start_date = COALESCE(p_start_date, start_date),
            end_date = COALESCE(p_end_date, end_date),
            days_count = COALESCE(p_days_count, days_count),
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

GRANT EXECUTE ON FUNCTION public.modify_leave_request(uuid, text, date, date, integer, date, text) TO authenticated;
REVOKE ALL ON FUNCTION public.modify_leave_request(uuid, text, date, date, integer, date, text) FROM anon;

-- التحقق من بقاء نسخة واحدة فقط
SELECT count(*) AS modify_leave_request_count
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'modify_leave_request';
