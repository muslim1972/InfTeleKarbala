-- ==============================================================================
-- Migration: 20261217120000_hr01_restore_continuity_printer_notifications.sql
-- Architecture Decision: D230
-- Purpose:
--   1. Restore missing service_continuity_print notification dispatch to printer
--      operators inside public.approve_continuity_by_finance (which was
--      accidentally dropped during C23 hardening on 2026-12-10), while strictly
--      preserving all C23 authorization checks and security invariants.
--   2. Idempotently backfill missing service_continuity_print notifications for
--      existing pending_print requests so printer operators immediately receive
--      stuck requests without re-submission.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.approve_continuity_by_finance(
    p_request_id uuid,
    p_cadre_type text DEFAULT 'permanent'::text,
    p_cc_recipients text[] DEFAULT NULL::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_actor_name TEXT;
    v_actor_title TEXT;
    v_actor_admin_role TEXT;
    v_actor_gov TEXT;
    v_req RECORD;
    v_finance_dept RECORD;
    v_requester_name TEXT;
    v_printer_user RECORD;
    v_printers_count INT := 0;
    v_clean_cadre TEXT;
    v_print_content TEXT;
    v_is_authorized BOOLEAN := FALSE;
BEGIN
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    SELECT * INTO v_req
    FROM public.service_continuity_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'طلب الاستمرارية غير موجود';
    END IF;

    IF v_req.status <> 'pending_finance' THEN
        RAISE EXCEPTION 'عذراً، تم البت في هذا الطلب مسبقاً من قبل مسؤول آخر';
    END IF;

    SELECT full_name, admin_role, governorate INTO v_actor_name, v_actor_admin_role, v_actor_gov
    FROM public.profiles
    WHERE id = v_actor_id;

    SELECT full_name INTO v_requester_name
    FROM public.profiles
    WHERE id = v_req.user_id;

    SELECT manager_id, deputy_manager_id INTO v_finance_dept
    FROM public.departments
    WHERE governorate = v_req.governorate
      AND (manager_id = v_actor_id OR deputy_manager_id = v_actor_id)
    LIMIT 1;

    -- الحفاظ الصارم على فحص الصلاحية الأمني C23
    v_is_authorized := (
        v_finance_dept.manager_id = v_actor_id
        OR v_finance_dept.deputy_manager_id = v_actor_id
        OR v_actor_admin_role IN ('developer', 'general')
        OR (v_actor_admin_role IN ('finance', 'it_supervisor') AND v_actor_gov = v_req.governorate)
    );

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'غير مصرح لك بالبت في طلبات الاستمرارية من قبل القسم المالي' USING ERRCODE = '42501';
    END IF;

    IF v_finance_dept.manager_id = v_actor_id THEN
        v_actor_title := 'مسؤول القسم المالي والإداري';
    ELSIF v_finance_dept.deputy_manager_id = v_actor_id THEN
        v_actor_title := 'بديل مسؤول القسم المالي والإداري';
    ELSE
        v_actor_title := 'القسم المالي والإداري';
    END IF;

    v_clean_cadre := CASE
        WHEN LOWER(TRIM(COALESCE(p_cadre_type, ''))) = 'contract' THEN 'contract'
        ELSE 'permanent'
    END;

    UPDATE public.service_continuity_requests
    SET status = 'pending_print',
        cadre_type = v_clean_cadre,
        cc_recipients = COALESCE(p_cc_recipients, cc_recipients),
        approved_by_id = v_actor_id,
        approved_by_name = v_actor_name,
        approved_by_title = v_actor_title,
        approved_at = NOW(),
        updated_at = NOW()
    WHERE id = p_request_id;

    -- أرشفة إشعارات المالية السابقة الخاصة بهذا الطلب
    UPDATE public.system_notifications
    SET is_read = TRUE
    WHERE metadata->>'request_id' = p_request_id::text
      AND type = 'service_continuity_finance';

    -- صياغة محتوى إشعار موظف الطابعة متضمناً الغرض إن وُجد
    IF v_req.notes IS NOT NULL AND TRIM(v_req.notes) <> '' THEN
        v_print_content := format(
            'يرجى طباعة كتاب تأييد الاستمرارية للموظف (%s) المعنون إلى (%s) - الغرض: (%s)',
            COALESCE(v_requester_name, 'موظف'),
            v_req.destination_entity,
            TRIM(v_req.notes)
        );
    ELSE
        v_print_content := format(
            'يرجى طباعة كتاب تأييد الاستمرارية للموظف (%s) المعنون إلى (%s)',
            COALESCE(v_requester_name, 'موظف'),
            v_req.destination_entity
        );
    END IF;

    -- إرسال الإشعار لموظفي الطابعة المعتمدين في نفس المحافظة
    FOR v_printer_user IN
        SELECT id FROM public.profiles
        WHERE (has_printer_access = TRUE OR is_printer_operator = TRUE)
          AND governorate = v_req.governorate
    LOOP
        v_printers_count := v_printers_count + 1;
        INSERT INTO public.system_notifications (
            recipient_id,
            sender_id,
            title,
            content,
            type,
            metadata,
            created_at
        ) VALUES (
            v_printer_user.id,
            v_actor_id,
            'طلب تأييد استمرارية جاهز للطباعة',
            v_print_content,
            'service_continuity_print',
            jsonb_build_object(
                'request_id', p_request_id,
                'requester_name', v_requester_name,
                'destination_entity', v_req.destination_entity,
                'notes', v_req.notes,
                'approved_by_name', v_actor_name,
                'approved_by_title', v_actor_title,
                'governorate', v_req.governorate,
                'cadre_type', v_clean_cadre
            ),
            NOW()
        );
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'تمت الموافقة بنجاح وأحيل الطلب إلى موظف الطابعة للطباعة',
        'approved_by_name', v_actor_name,
        'approved_by_title', v_actor_title,
        'printers_notified', v_printers_count
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_continuity_by_finance(uuid, text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_continuity_by_finance(uuid, text, text[]) TO authenticated, service_role;

-- Backfill: إرسال إشعارات الطباعة المفقودة للطلبات العالقة حالياً في pending_print (Idempotent)
DO $$
DECLARE
    v_req RECORD;
    v_printer RECORD;
    v_requester_name TEXT;
    v_print_content TEXT;
    v_inserted INT := 0;
BEGIN
    FOR v_req IN
        SELECT r.*
        FROM public.service_continuity_requests r
        WHERE r.status = 'pending_print'
          AND NOT EXISTS (
              SELECT 1 FROM public.system_notifications sn
              WHERE sn.type = 'service_continuity_print'
                AND sn.metadata->>'request_id' = r.id::text
          )
        ORDER BY r.created_at ASC
    LOOP
        SELECT full_name INTO v_requester_name
        FROM public.profiles
        WHERE id = v_req.user_id;

        IF v_req.notes IS NOT NULL AND TRIM(v_req.notes) <> '' THEN
            v_print_content := format(
                'يرجى طباعة كتاب تأييد الاستمرارية للموظف (%s) المعنون إلى (%s) - الغرض: (%s)',
                COALESCE(v_requester_name, 'موظف'),
                v_req.destination_entity,
                TRIM(v_req.notes)
            );
        ELSE
            v_print_content := format(
                'يرجى طباعة كتاب تأييد الاستمرارية للموظف (%s) المعنون إلى (%s)',
                COALESCE(v_requester_name, 'موظف'),
                v_req.destination_entity
            );
        END IF;

        FOR v_printer IN
            SELECT id FROM public.profiles
            WHERE (has_printer_access = TRUE OR is_printer_operator = TRUE)
              AND governorate = v_req.governorate
        LOOP
            INSERT INTO public.system_notifications (
                recipient_id,
                sender_id,
                title,
                content,
                type,
                metadata,
                created_at
            ) VALUES (
                v_printer.id,
                COALESCE(v_req.approved_by_id, v_req.user_id),
                'طلب تأييد استمرارية جاهز للطباعة',
                v_print_content,
                'service_continuity_print',
                jsonb_build_object(
                    'request_id', v_req.id,
                    'requester_name', v_requester_name,
                    'destination_entity', v_req.destination_entity,
                    'notes', v_req.notes,
                    'approved_by_name', v_req.approved_by_name,
                    'approved_by_title', v_req.approved_by_title,
                    'governorate', v_req.governorate,
                    'cadre_type', COALESCE(v_req.cadre_type, 'permanent')
                ),
                NOW()
            );
            v_inserted := v_inserted + 1;
        END LOOP;
    END LOOP;

    RAISE NOTICE 'Backfilled % service_continuity_print notifications', v_inserted;
END $$;

NOTIFY pgrst, 'reload schema';
