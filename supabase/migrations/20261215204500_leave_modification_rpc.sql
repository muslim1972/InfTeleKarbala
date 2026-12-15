-- RPC آمن لمعالجة موافقة/رفض طلبات إلغاء وقطع الإجازة من قِبل المسؤولين في السلسلة
-- يمر عبر app.trusted_leave_rpc = 'true' دون إضعاف protect_leave_requests_columns

CREATE OR REPLACE FUNCTION public.process_leave_modification_approval(
    p_request_id uuid,
    p_action text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_req public.leave_requests%ROWTYPE;
    v_admin_role text;
    v_is_authorized boolean := false;
    v_current_step int;
    v_chain_len int;
    v_next_manager uuid;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'يجب تسجيل الدخول أولاً.');
    END IF;

    IF p_action NOT IN ('approved', 'rejected') THEN
        RETURN jsonb_build_object('success', false, 'message', 'إجراء غير صالح.');
    END IF;

    SELECT * INTO v_req FROM public.leave_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'لم يتم العثور على طلب الإجازة.');
    END IF;

    IF v_req.modification_type NOT IN ('canceled', 'cut') THEN
        RETURN jsonb_build_object('success', false, 'message', 'هذا الطلب ليس طلب إلغاء أو قطع إجازة.');
    END IF;

    v_admin_role := public.get_my_admin_role();
    v_is_authorized := (v_req.supervisor_id = v_uid) OR (v_admin_role IN ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor'));

    IF NOT v_is_authorized THEN
        RETURN jsonb_build_object('success', false, 'message', 'ليس لديك صلاحية معالجة هذا الطلب.');
    END IF;

    PERFORM set_config('app.trusted_leave_rpc', 'true', true);

    IF v_req.modification_type = 'canceled' THEN
        IF p_action = 'approved' THEN
            v_current_step := COALESCE(v_req.current_approval_step, 1);
            v_chain_len := COALESCE(array_length(v_req.approval_chain, 1), 0);

            IF v_chain_len > 0 AND v_current_step < v_chain_len THEN
                v_next_manager := v_req.approval_chain[v_current_step + 1];
                UPDATE public.leave_requests
                SET current_approval_step = v_current_step + 1,
                    supervisor_id = v_next_manager
                WHERE id = p_request_id;

                RETURN jsonb_build_object(
                    'success', true,
                    'status', 'escalated',
                    'next_supervisor', v_next_manager
                );
            ELSE
                UPDATE public.leave_requests
                SET cancellation_status = 'approved',
                    is_read_by_employee = false,
                    is_read_by_hr = false,
                    status = 'canceled'
                WHERE id = p_request_id;

                RETURN jsonb_build_object('success', true, 'status', 'approved');
            END IF;
        ELSE
            UPDATE public.leave_requests
            SET cancellation_status = 'rejected',
                modification_type = NULL,
                is_read_by_employee = false
            WHERE id = p_request_id;

            RETURN jsonb_build_object('success', true, 'status', 'rejected');
        END IF;
    ELSIF v_req.modification_type = 'cut' THEN
        IF p_action = 'approved' THEN
            UPDATE public.leave_requests
            SET cut_status = 'approved',
                hr_cut_status = 'pending'
            WHERE id = p_request_id;

            RETURN jsonb_build_object('success', true, 'status', 'approved');
        ELSE
            UPDATE public.leave_requests
            SET cut_status = 'rejected',
                modification_type = NULL,
                is_read_by_employee = false
            WHERE id = p_request_id;

            RETURN jsonb_build_object('success', true, 'status', 'rejected');
        END IF;
    END IF;

    RETURN jsonb_build_object('success', false, 'message', 'حالة غير متوقعة.');
END;
$function$;

REVOKE ALL ON FUNCTION public.process_leave_modification_approval(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_leave_modification_approval(uuid, text) TO authenticated;
