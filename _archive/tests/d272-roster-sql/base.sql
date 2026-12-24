CREATE OR REPLACE FUNCTION public.core_require_aal2_if_enrolled()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_claims jsonb := NULL;
    v_uid uuid := auth.uid();
    v_aal text;
    v_jwt_role text;
    v_sid_raw text;
    v_sid uuid;
BEGIN
    BEGIN
        v_claims := auth.jwt();
    EXCEPTION WHEN OTHERS THEN
        v_claims := NULL;
    END;

    v_jwt_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        NULLIF(v_claims->>'role', ''),
        ''
    );

    IF v_jwt_role = 'service_role' THEN
        RETURN;
    END IF;
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
    END IF;

    v_aal := COALESCE(
        NULLIF(current_setting('request.jwt.claim.aal', true), ''),
        NULLIF(v_claims->>'aal', ''),
        'aal1'
    );
    v_sid_raw := COALESCE(
        NULLIF(current_setting('request.jwt.claim.session_id', true), ''),
        NULLIF(v_claims->>'session_id', ''),
        ''
    );

    IF EXISTS (
        SELECT 1 FROM auth.mfa_factors
        WHERE user_id = v_uid AND status = 'verified'
    ) THEN
        IF v_aal <> 'aal2' THEN
            RAISE EXCEPTION 'MFA aal2 verification required' USING ERRCODE = '42501';
        END IF;

        IF v_sid_raw <> '' THEN
            BEGIN
                v_sid := v_sid_raw::uuid;
                IF EXISTS (
                    SELECT 1 FROM auth.sessions s
                    WHERE s.id = v_sid
                      AND s.user_id = v_uid
                      AND s.created_at < (now() - interval '48 hours')
                ) THEN
                    RAISE EXCEPTION 'MFA 48h session expired' USING ERRCODE = '42501';
                END IF;
            EXCEPTION WHEN invalid_text_representation THEN
                NULL;
            END;
        END IF;
    END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_effective_work_hours(p_date DATE, p_governorate TEXT DEFAULT 'karbala')
RETURNS TABLE (
    id UUID,
    governorate TEXT,
    start_date DATE,
    end_date DATE,
    morning_start TIME,
    morning_end TIME,
    evening_start TIME,
    evening_end TIME,
    night_start TIME,
    night_end TIME,
    book_number TEXT,
    book_date DATE,
    issuing_entity TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT
        t.id,
        t.governorate,
        t.start_date,
        t.end_date,
        t.morning_start,
        t.morning_end,
        t.evening_start,
        t.evening_end,
        t.night_start,
        t.night_end,
        t.book_number,
        t.book_date,
        t.issuing_entity
    FROM public.temporary_work_hour_overrides t
    WHERE t.governorate = COALESCE(NULLIF(trim(p_governorate), ''), 'karbala')
      AND t.status = 'approved'
      AND p_date >= t.start_date
      AND p_date <= t.end_date
    ORDER BY t.updated_at DESC, t.created_at DESC
    LIMIT 1;
$$;
CREATE FUNCTION public.reporting_path(emp uuid)
RETURNS TABLE(node uuid,label text,lvl int,depth int,lead_id uuid,alternate uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE path AS (
  SELECT d.*,ARRAY[d.id] seen FROM public.profiles p JOIN public.departments d
    ON d.id=p.department_id AND d.governorate=p.governorate WHERE p.id=emp
  UNION ALL
  SELECT d.*,t.seen||d.id FROM path t JOIN public.departments d
    ON d.id=t.parent_id AND d.governorate=t.governorate WHERE NOT d.id=ANY(t.seen)
 ), candidates AS (
  SELECT d.id,d.name::text,d.level,cardinality(d.seen) pos,
    CASE WHEN trim(d.name)='معاون مدير المديرية' THEN coalesce(b.id,m.id) ELSE coalesce(m.id,b.id) END selected,
    CASE WHEN trim(d.name)<>'معاون مدير المديرية' AND m.id IS NOT NULL AND b.id<>m.id THEN b.id END deputy
  FROM path d LEFT JOIN public.profiles m ON m.id=d.manager_id AND m.governorate=d.governorate
    AND m.is_retired IS NOT TRUE AND coalesce(m.administrative_status,'')='' AND m.role NOT IN ('visitor','kiosk')
  LEFT JOIN public.profiles b ON b.id=d.deputy_manager_id AND b.governorate=d.governorate AND b.id<>emp
    AND b.is_retired IS NOT TRUE AND coalesce(b.administrative_status,'')='' AND b.role NOT IN ('visitor','kiosk')
  WHERE d.manager_id IS DISTINCT FROM emp
 )
 SELECT * FROM candidates ORDER BY pos
$$;
CREATE OR REPLACE FUNCTION public.core_resolve_approval_chain(p_user_id uuid)
RETURNS TABLE(manager_id uuid,manager_name text,dept_id uuid,dept_name text,dept_level integer,step_order integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r record; used uuid[]:='{}';
BEGIN
 FOR r IN SELECT * FROM public.reporting_path(p_user_id) WHERE lead_id IS NOT NULL ORDER BY depth LOOP
   IF NOT r.lead_id=ANY(used) THEN
     used:=array_append(used,r.lead_id);
     manager_id:=r.lead_id;
     SELECT p.full_name INTO manager_name FROM public.profiles p WHERE p.id=r.lead_id;
     dept_id:=r.node; dept_name:=r.label; dept_level:=r.lvl; step_order:=cardinality(used);
     RETURN NEXT;
   END IF;
   EXIT WHEN r.lvl<=3;
 END LOOP;
 -- Preserve the existing explicit top-director approval exception only.
 IF cardinality(used)=0 THEN
   RETURN QUERY SELECT p.id,p.full_name::text,d.id,'الإدارة العليا'::text,1,1
    FROM public.profiles p JOIN public.departments d ON d.id=p.department_id AND d.governorate=p.governorate
    WHERE p.id=p_user_id AND d.manager_id=p.id AND d.parent_id IS NULL AND d.level=1;
 END IF;
END $$;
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

    /* الإجازة الطويلة قبل تقديم وموافقة طلب الانفكاك (start_date IS NULL) لا تُخصم ولا تُدرج بعد */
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
    ELSE
        v_unpaid_days := COALESCE(NEW.unpaid_days, 0);
        v_paid_days := NEW.days_count - v_unpaid_days;
    END IF;

    -- القاعدة 1: الموافقة على الإجازة (أو تفعيل تاريخ الانفكاك للإجازة الطويلة)
    IF (
        (TG_OP = 'INSERT' AND NEW.leave_status = 'approved') OR
        (TG_OP = 'UPDATE' AND NEW.leave_status = 'approved' AND (OLD.leave_status IS DISTINCT FROM 'approved' OR OLD.start_date IS NULL))
       ) AND NEW.is_deducted = FALSE AND NEW.start_date IS NOT NULL THEN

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

    -- القاعدة 2: الموافقة على الإلغاء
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
create trigger leave_state_machine_trigger before insert or update on leave_requests for each row execute function handle_leave_state_machine();
-- ============================================================
-- BE-LEV-01: تأشير وإغلاق طلبات الإجازات الزمنية لمنع تكرار دخولها في الحساب
-- 1. منع دخول أي طلب تم تجميعه مسبقاً (is_deducted = true)
-- 2. وسم الطلبات المجمعة بـ converted_to_cumulative = true عند تحويلها
-- ============================================================

CREATE OR REPLACE FUNCTION public.trg_fn_accumulate_time_off()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_mins INTEGER;
BEGIN
    -- تنطبق فقط على الإجازات الزمنية المعتمدة التي لم يتم تجميعها مسبقاً
    IF NEW.leave_type = 'time_off' 
       AND (NEW.status = 'approved' OR NEW.leave_status = 'approved')
       AND COALESCE(NEW.is_deducted, false) = false
       AND COALESCE(NEW.converted_to_cumulative, false) = false
    THEN
        v_mins := COALESCE(NEW.time_duration_minutes, 0);
        
        IF v_mins <= 0 AND NEW.leave_start_time IS NOT NULL AND NEW.leave_end_time IS NOT NULL THEN
            v_mins := EXTRACT(HOUR FROM (NEW.leave_end_time::time - NEW.leave_start_time::time)) * 60 +
                      EXTRACT(MINUTE FROM (NEW.leave_end_time::time - NEW.leave_start_time::time));
        END IF;

        IF v_mins > 0 THEN
            -- تأشير الطلب فوراً كـ تم الخصم/التجميع
            NEW.is_deducted := true;

            -- زيادة دقائق الزمنيات التراكمية في financial_records
            UPDATE public.financial_records
            SET cumulative_minutes_remaining = COALESCE(cumulative_minutes_remaining, 0) + v_mins,
                last_modified_at = NOW()
            WHERE user_id = NEW.user_id;

            -- تحويل فوري إذا بلغت أو تجاوزت 420 دقيقة (7 ساعات)
            PERFORM public.convert_cumulative_time();
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- إعادة إنشاء التريغر كـ BEFORE INSERT OR UPDATE حتى يستطيع تعديل NEW.is_deducted
DROP TRIGGER IF EXISTS trg_accumulate_time_off ON public.leave_requests;
CREATE TRIGGER trg_accumulate_time_off
BEFORE INSERT OR UPDATE OF status, leave_status ON public.leave_requests
FOR EACH ROW
EXECUTE FUNCTION public.trg_fn_accumulate_time_off();

-- تحديث دالة convert_cumulative_time لتوسيم الطلبات التي تم تحويلها
CREATE OR REPLACE FUNCTION public.convert_cumulative_time()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_user RECORD;
    v_days INTEGER;
    v_minutes_remaining INTEGER;
    v_new_request_id UUID;
    v_hr RECORD;
BEGIN
    FOR v_user IN
        SELECT user_id, cumulative_minutes_remaining
        FROM public.financial_records
        WHERE cumulative_minutes_remaining >= 420
    LOOP
        v_days := FLOOR(v_user.cumulative_minutes_remaining / 420);
        v_minutes_remaining := v_user.cumulative_minutes_remaining % 420;
        
        -- أ) إضافة الطلب معتمد مباشرة (cumulative_time)
        INSERT INTO public.leave_requests (
            user_id, leave_type, start_date, end_date, days_count, status, leave_status, reason, is_deducted, converted_to_cumulative, created_at
        ) VALUES (
            v_user.user_id, 'cumulative_time', CURRENT_DATE, CURRENT_DATE, v_days, 'approved', 'approved', 'تحويل تلقائي للزمنيات المتراكمة (كل 7 ساعات = يوم)', TRUE, TRUE, NOW()
        ) RETURNING id INTO v_new_request_id;
        
        -- ب) تأشير الطلبات الزمنية السابقة التي ساهمت في هذا التحويل بـ converted_to_cumulative = true
        UPDATE public.leave_requests
        SET converted_to_cumulative = true
        WHERE user_id = v_user.user_id
          AND leave_type = 'time_off'
          AND is_deducted = true
          AND converted_to_cumulative = false;

        -- ج) إضافة سجل الأرشفة في leaves_details
        INSERT INTO public.leaves_details (
            user_id, year, leave_type, start_date, end_date, duration, created_at
        ) VALUES (
            v_user.user_id, EXTRACT(YEAR FROM CURRENT_DATE)::integer, 'cumulative_time', CURRENT_DATE, CURRENT_DATE, v_days, NOW()
        );
        
        -- د) خصم الزمنيات وخصم الأيام من رصيد الإجازات الاعتيادية
        UPDATE public.financial_records
        SET 
            cumulative_minutes_remaining = v_minutes_remaining,
            remaining_leaves_balance = remaining_leaves_balance - v_days,
            last_modified_at = NOW()
        WHERE user_id = v_user.user_id;

        -- هـ) توثيق في سجل التاريخ leave_history
        INSERT INTO public.leave_history (
            leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at
        ) VALUES (
            v_new_request_id, 'cumulative_time_converted', 
            (SELECT remaining_leaves_balance + v_days FROM public.financial_records WHERE user_id = v_user.user_id),
            (SELECT remaining_leaves_balance FROM public.financial_records WHERE user_id = v_user.user_id),
            v_user.user_id, NOW()
        );

        -- و) إرسال إشعار للموارد البشرية
        FOR v_hr IN (
            SELECT id FROM public.profiles WHERE role = 'admin' OR admin_role = 'hr_supervisor'
        ) LOOP
            INSERT INTO public.system_notifications (
                recipient_id, sender_id, type, title, content, metadata, created_at
            ) VALUES (
                v_hr.id, v_user.user_id, 'system_alert',
                'تحويل زمنيات تراكمية',
                'تم تحويل ' || v_days || ' يوم إجازة اعتيادية للموظف لاكتمال ' || (v_days * 7) || ' ساعات زمنية.',
                jsonb_build_object('request_id', v_new_request_id, 'leave_type', 'cumulative_time', 'days', v_days),
                NOW()
            );
        END LOOP;

        -- ز) إشعار الموظف نفسه
        INSERT INTO public.system_notifications (
            recipient_id, sender_id, type, title, content, metadata, created_at
        ) VALUES (
            v_user.user_id, v_user.user_id, 'system_alert',
            'تحويل زمنياتك التراكمية إلى إجازة',
            'تم اكتمال ' || (v_days * 7) || ' ساعات من رصيد زمنياتك، وحُوِّلت تلقائياً إلى ' || v_days || ' يوم إجازة اعتيادية وخُصمت من رصيدك.',
            jsonb_build_object('request_id', v_new_request_id, 'leave_type', 'cumulative_time', 'days', v_days),
            NOW()
        );

    END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';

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





DO $patch$
DECLARE body text:=pg_get_functiondef('public.lev_validate_time_off_policy(uuid,date,text,time,time,uuid)'::regprocedure);
BEGIN
 body:=replace(replace(body,'v_d_today record;', 'v_d_today public.work_schedule_days%ROWTYPE;'),'v_d_prev record;', 'v_d_prev public.work_schedule_days%ROWTYPE;');
 IF position('v_d_today public.work_schedule_days%ROWTYPE' in body)=0 THEN RAISE EXCEPTION 'Unexpected leave validator'; END IF;
 EXECUTE body;
END $patch$;
CREATE OR REPLACE FUNCTION public.reconcile_morning_leave(p_request uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 l public.leave_requests; rec record; fix_start boolean; fix_end boolean; cleaned text;
BEGIN
 SELECT * INTO l FROM public.leave_requests WHERE id=p_request AND status='approved';
 IF NOT FOUND OR l.leave_type NOT IN ('time_off','time_leave','dispatch') THEN RETURN; END IF;
 FOR rec IN
  SELECT a.*, (a.check_in AT TIME ZONE 'Asia/Baghdad')::date AS day,
    (a.check_in AT TIME ZONE 'Asia/Baghdad')::time AS tin,
    (a.check_out AT TIME ZONE 'Asia/Baghdad')::time AS tout
  FROM public.attendance_records a JOIN public.profiles p ON p.id=a.employee_id
  LEFT JOIN public.work_schedules s ON s.id=coalesce(a.work_schedule_id,p.work_schedule_id)
  WHERE a.employee_id=l.user_id AND (a.check_in AT TIME ZONE 'Asia/Baghdad')::date BETWEEN l.start_date AND coalesce(l.end_date,l.start_date)
    AND coalesce(s.type,'')<>'roster' AND coalesce(s.name,'') !~ 'مناوب|خفر'
  FOR UPDATE OF a
 LOOP
  fix_start:=l.leave_type='dispatch' OR (l.time_off_subtype='shift_start' AND rec.tin<l.leave_end_time+interval '1 minute');
  fix_end:=l.leave_type='dispatch' OR (l.time_off_subtype='shift_end' AND rec.tout>=l.leave_start_time
    AND (rec.check_out AT TIME ZONE 'Asia/Baghdad')::date=rec.day);
  cleaned:=rec.notes;
  IF fix_start THEN cleaned:=regexp_replace(cleaned,'تأخير صباحي [(][^)]*[)]','','g'); END IF;
  IF fix_end THEN cleaned:=regexp_replace(cleaned,'مغادرة مبكرة [(][^)]*[)]','','g'); END IF;
  IF cleaned IS DISTINCT FROM rec.notes THEN
    UPDATE public.attendance_records SET notes=nullif(btrim(replace(cleaned,'|  |','|'),' |'),''),
     status=CASE WHEN (fix_end AND rec.status='early_leave') OR (fix_start AND rec.status='late')
       THEN CASE WHEN cleaned LIKE '%مغادرة مبكرة (%' THEN 'early_leave' WHEN cleaned LIKE '%تأخير صباحي (%' THEN 'late' ELSE 'present' END
       ELSE rec.status END
    WHERE id=rec.id;
  END IF;
  UPDATE public.system_notifications SET
    title='تصحيح احتساب الدوام',content='اعتمد الطلب ليوم '||rec.day::text||' وأُلغي طلب الاستيضاح المرتبط به.',
    metadata=metadata||jsonb_build_object('requires_explanation',false,'resolved_by_leave',l.id,'original_title',title,'original_content',content)
  WHERE metadata->>'record_date'=rec.day::text AND metadata->>'employee_id'=l.user_id::text
    AND NOT (metadata ? 'resolved_by_leave')
    AND ((fix_end AND type='attendance_morning_early_leave') OR (fix_start AND type='attendance_morning_late'));
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.on_morning_leave_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status='approved' THEN RETURN NEW; END IF;
 PERFORM public.reconcile_morning_leave(NEW.id);
 RETURN NEW;
END $$;
CREATE TRIGGER morning_leave_approved AFTER INSERT OR UPDATE OF status ON public.leave_requests FOR EACH ROW WHEN (NEW.status='approved' AND NEW.leave_type IN ('time_off','time_leave','dispatch')) EXECUTE FUNCTION public.on_morning_leave_approval();
-- D234. Authorize from the current employee path and current step, never the message alone.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE OR REPLACE FUNCTION public.get_deputy_leave_requests(p_request_id uuid)
RETURNS SETOF public.leave_requests
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT l.* FROM public.leave_requests l
 WHERE l.id=p_request_id AND l.user_id<>auth.uid() AND l.supervisor_id<>auth.uid()
   AND NOT coalesce(l.is_archived,false)
   AND CASE WHEN l.modification_type='canceled' THEN l.cancellation_status='pending'
            WHEN l.modification_type='cut' THEN l.cut_status='pending'
            ELSE l.status='pending' AND l.substitute_status IS DISTINCT FROM 'pending' END
   AND auth.uid()=(SELECT r.alternate FROM public.reporting_path(l.user_id) r
                    WHERE r.lead_id=l.supervisor_id ORDER BY depth LIMIT 1)
$$;
REVOKE ALL ON FUNCTION public.get_deputy_leave_requests(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_deputy_leave_requests(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.notify_leave_deputy(l public.leave_requests)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE deputy uuid; caption text; requester text; kind text;
BEGIN
 IF l.supervisor_id IS NULL OR coalesce(l.is_archived,false) THEN RETURN; END IF;
 IF l.modification_type='canceled' THEN
   IF l.cancellation_status IS DISTINCT FROM 'pending' THEN RETURN; END IF;
   kind:='canceled'; caption:='طلب إلغاء إجازة';
 ELSIF l.modification_type='cut' THEN
   IF l.cut_status IS DISTINCT FROM 'pending' THEN RETURN; END IF;
   kind:='cut'; caption:='طلب قطع إجازة ومباشرة';
 ELSE
   IF l.status IS DISTINCT FROM 'pending' OR l.substitute_status='pending' THEN RETURN; END IF;
   kind:='approval';
   caption:=CASE l.leave_type WHEN 'duty' THEN 'طلب واجب' WHEN 'time_off' THEN 'طلب إجازة زمنية'
      WHEN 'dispatch' THEN 'طلب إيفاد' ELSE 'طلب إجازة' END;
 END IF;
 SELECT r.alternate INTO deputy FROM public.reporting_path(l.user_id) r
 WHERE r.lead_id=l.supervisor_id ORDER BY depth LIMIT 1;
 IF deputy IS NULL OR deputy=l.user_id OR deputy=l.supervisor_id THEN RETURN; END IF;
 IF EXISTS(SELECT FROM public.system_notifications n WHERE n.recipient_id=deputy
    AND n.type='leave_request' AND n.metadata->>'request_id'=l.id::text
    AND n.metadata->>'deputy_for'=l.supervisor_id::text AND n.metadata->>'decision_kind'=kind
    AND n.is_read IS FALSE) THEN RETURN; END IF;
 SELECT full_name INTO requester FROM public.profiles WHERE id=l.user_id;
 INSERT INTO public.system_notifications(recipient_id,sender_id,type,title,content,is_read,metadata,created_at)
 VALUES(deputy,l.user_id,'leave_request',caption||' (نسخة البديل)',
    format('%s • %s',requester,coalesce(l.start_date::text,'بانتظار القرار')),false,
    jsonb_build_object('request_id',l.id,'employee_id',l.user_id,'leave_type',l.leave_type,
      'modification_type',l.modification_type,'decision_kind',kind,'deputy_for',l.supervisor_id,
      'with_request',l.with_request,'time_off_subtype',l.time_off_subtype,'is_deputy_copy',true),now());
END $$;
REVOKE ALL ON FUNCTION public.notify_leave_deputy(public.leave_requests) FROM PUBLIC,anon,authenticated;

-- Move duty fan-out to the authoritative row so approvals without a notification and escalations work too.
DROP TRIGGER trg_fanout_duty_notif_to_deputy ON public.system_notifications;
CREATE OR REPLACE FUNCTION public.trg_fn_fanout_duty_notif_to_deputy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND (NEW.is_archived IS TRUE OR NEW.supervisor_id IS DISTINCT FROM OLD.supervisor_id
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.cancellation_status IS DISTINCT FROM OLD.cancellation_status
       OR NEW.cut_status IS DISTINCT FROM OLD.cut_status
       OR NEW.substitute_status IS DISTINCT FROM OLD.substitute_status
       OR NEW.modification_type IS DISTINCT FROM OLD.modification_type) THEN
   UPDATE public.system_notifications SET is_read=true
   WHERE type='leave_request' AND metadata->>'request_id'=NEW.id::text
     AND metadata->>'is_deputy_copy'='true' AND NOT is_read;
 END IF;
 PERFORM public.notify_leave_deputy(NEW);
 RETURN NEW;
END $$;
CREATE TRIGGER trg_fanout_duty_notif_to_deputy AFTER INSERT OR UPDATE OF
 supervisor_id,substitute_status,modification_type,cancellation_status,cut_status,status,is_archived
 ON public.leave_requests FOR EACH ROW EXECUTE FUNCTION public.trg_fn_fanout_duty_notif_to_deputy();

-- Patch the three existing guards. Retain all balance, chain, AAL and audit logic.
DO $migration$
DECLARE f text; original text;
BEGIN
 original:=pg_get_functiondef('public.process_leave_approval(uuid,text,text)'::regprocedure);
 f:=replace(original,$old$SELECT EXISTS (
        SELECT 1
        FROM public.departments d
        WHERE d.manager_id = v_request.supervisor_id
          AND d.deputy_manager_id = v_uid
    ) INTO v_is_deputy;$old$,$new$
    IF v_request.is_archived IS TRUE OR v_request.modification_type IN ('canceled','cut') THEN
       RETURN jsonb_build_object('success',false,'message','استخدم قرار الإلغاء أو القطع');
    END IF;
    SELECT EXISTS(SELECT FROM public.get_deputy_leave_requests(p_request_id)) INTO v_is_deputy;$new$);
 IF f=original OR position('AND NOT public.is_privileged_user()' in f)=0 THEN RAISE EXCEPTION 'Unexpected approval guard'; END IF;
 f:=replace(f,'AND NOT public.is_privileged_user()',
    $new$AND NOT (public.is_privileged_user() AND coalesce(v_actor_admin_role,'') IN ('developer','general','it_supervisor','hr','hr_supervisor'))$new$);
 EXECUTE f;

 original:=pg_get_functiondef('public.process_leave_modification_approval(uuid,text)'::regprocedure);
 f:=replace(original,'IF NOT v_is_authorized THEN',$new$
    PERFORM public.core_require_aal2_if_enrolled();
    IF v_req.is_archived IS TRUE OR v_req.user_id=v_uid OR v_req.modification_type IS NULL OR
      (v_req.modification_type='canceled' AND v_req.cancellation_status IS DISTINCT FROM 'pending') OR
      (v_req.modification_type='cut' AND v_req.cut_status IS DISTINCT FROM 'pending') THEN
       RETURN jsonb_build_object('success',false,'message','تعذّر اتخاذ القرار في هذه المرحلة');
    END IF;
    IF NOT coalesce(v_is_authorized,false) AND NOT EXISTS (
         SELECT FROM public.get_deputy_leave_requests(p_request_id)) THEN$new$);
 IF f=original THEN RAISE EXCEPTION 'Unexpected modification guard'; END IF;
 EXECUTE f;

 original:=pg_get_functiondef('public.handle_leave_state_machine()'::regprocedure);
 f:=replace(original,'(auth.uid() != NEW.supervisor_id) AND (NOT public.is_privileged_user())',
   $new$(auth.uid() IS DISTINCT FROM NEW.supervisor_id) AND (NOT public.is_privileged_user())
      AND NOT (coalesce(current_setting('app.trusted_leave_rpc',true),'')='true'
               AND NEW.supervisor_id IS NOT NULL AND NEW.supervisor_id=OLD.supervisor_id
               AND EXISTS (SELECT FROM public.get_deputy_leave_requests(OLD.id)))$new$);
 IF f=original THEN RAISE EXCEPTION 'Unexpected state machine'; END IF;
 EXECUTE f;
END $migration$;

-- Retire legacy copies before replacing them, preserving the existing audit trail.
UPDATE public.system_notifications SET is_read=true WHERE type='leave_request' AND NOT is_read
 AND metadata->>'is_deputy_copy'='true' AND NOT (metadata ? 'deputy_for');
DO $backfill$
DECLARE l public.leave_requests;
BEGIN
 FOR l IN SELECT * FROM public.leave_requests WHERE status='pending'
    OR cancellation_status='pending' OR cut_status='pending'
 LOOP PERFORM public.notify_leave_deputy(l); END LOOP;
END $backfill$;
NOTIFY pgrst,'reload schema';
COMMIT;

-- D271 / BE-LEV-02 — الطبقة L1: الإجازة الزمنية للصباحي والخاص (معزولة ببادئة tof_)
-- 1) أعمدة decided_by و tof_deputy_id وحمايتها في protect_leave_requests_columns
-- 2) توجيه الطلب إلى العقدة المرجعية (القسم أو الشعبة الرئيسية/المجمع المرتبط بالمعاون) وبديلها (A1)
-- 3) قانون إعفاء مدير المديرية (D271-DIR)
-- 4) تقديم خادمي مستقل tof_submit_morning (رفض >120د بلا تحويل تلقائي + دعم الأثر الرجعي A3-ب)
-- 5) تحديث get_deputy_leave_requests و notify_leave_deputy و core_settle_request_approval (نصوص R4/R5)
-- 6) سجل الزمنيات tof_get_my_history وتسميات أصحاب القرار tof_get_decider_labels
begin;
set local lock_timeout = '3s';

-- ── 1. الأعمدة الجديدة وحمايتها ─────────────────────────────────────────────
alter table public.leave_requests
  add column if not exists decided_by uuid references public.profiles(id) on delete set null,
  add column if not exists tof_deputy_id uuid references public.profiles(id) on delete set null;

create or replace function public.protect_leave_requests_columns()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_uid uuid := auth.uid();
    v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
    v_trusted boolean := (coalesce(current_setting('app.trusted_leave_rpc', true), '') = 'true');
    v_admin_role text;
begin
    if v_uid is null or v_jwt_role = 'service_role' or v_trusted then
        return new;
    end if;

    v_admin_role := public.get_my_admin_role();
    if v_admin_role in ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor') then
        return new;
    end if;

    if (
        new.user_id is distinct from old.user_id
        or new.status is distinct from old.status
        or new.leave_status is distinct from old.leave_status
        or new.hr_status is distinct from old.hr_status
        or new.finance_status is distinct from old.finance_status
        or new.is_deducted is distinct from old.is_deducted
        or new.days_count is distinct from old.days_count
        or new.unpaid_days is distinct from old.unpaid_days
        or new.approval_chain is distinct from old.approval_chain
        or new.current_approval_step is distinct from old.current_approval_step
        or new.supervisor_id is distinct from old.supervisor_id
        or new.is_printed is distinct from old.is_printed
        or new.printed_by_id is distinct from old.printed_by_id
        or new.decided_by is distinct from old.decided_by
        or new.tof_deputy_id is distinct from old.tof_deputy_id
    ) then
        raise exception 'Unauthorized direct modification of protected leave request fields' using errcode = '42501';
    end if;

    return new;
end;
$function$;

-- ── 2. قانون إعفاء مدير المديرية (D271-DIR) ─────────────────────────────────
create or replace function public.tof_is_director(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select case when p_uid is null then false else (
    exists (
      select 1 from public.profiles p
      where p.id = p_uid and coalesce(p.admin_role, '') = 'general'
    )
    or exists (
      select 1 from public.departments d
      join public.profiles p on p.id = p_uid
      where d.manager_id = p_uid
        and btrim(d.name::text) = 'مدير المديرية'
        and coalesce(nullif(btrim(d.governorate), ''), 'karbala')
          = coalesce(nullif(btrim(p.governorate), ''), 'karbala')
    )
  ) end;
$$;
revoke all on function public.tof_is_director(uuid) from public, anon, authenticated;

-- ── 3. العقدة المرجعية والمستلمون (A1) ──────────────────────────────────────
drop function if exists public.tof_resolve_approvers(uuid);
create or replace function public.tof_resolve_approvers(p_uid uuid)
returns table(lead_id uuid, alternate_id uuid, anchor_label text, anchor_dept_id uuid, is_director boolean)
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $$
declare
  v_gov text;
  v_dept_id uuid;
  v_is_assistant boolean := false;
  v_assistant_dep uuid;
  v_dir_mgr uuid;
  v_anchor_depth int;
  v_chosen record;
  v_lead uuid;
  v_alt uuid;
begin
  if p_uid is null then
    return;
  end if;

  if public.tof_is_director(p_uid) then
    lead_id := null;
    alternate_id := null;
    anchor_label := 'مدير المديرية';
    anchor_dept_id := null;
    is_director := true;
    return next;
    return;
  end if;

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), department_id
    into v_gov, v_dept_id
  from public.profiles
  where id = p_uid;

  if not found or v_dept_id is null then
    return;
  end if;

  -- حالة 1: هل مقدم الطلب هو معاون مدير المديرية؟
  select true,
         case when b.id is not null and b.id <> p_uid then b.id end
    into v_is_assistant, v_assistant_dep
  from public.departments d
  left join public.profiles b
    on b.id = d.deputy_manager_id
   and coalesce(nullif(btrim(b.governorate), ''), 'karbala') = v_gov
   and b.is_retired is not true
   and coalesce(b.administrative_status, '') = ''
   and b.role not in ('visitor', 'kiosk')
  where d.id = v_dept_id
    and btrim(d.name::text) = 'معاون مدير المديرية'
    and d.manager_id = p_uid
    and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
  limit 1;

  if coalesce(v_is_assistant, false) then
    select m.id into v_dir_mgr
    from public.departments d
    join public.profiles m
      on m.id = d.manager_id
     and coalesce(nullif(btrim(m.governorate), ''), 'karbala') = v_gov
     and m.is_retired is not true
     and coalesce(m.administrative_status, '') = ''
     and m.role not in ('visitor', 'kiosk')
    where btrim(d.name::text) = 'مدير المديرية'
      and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
    limit 1;

    lead_id := coalesce(v_dir_mgr, v_assistant_dep);
    alternate_id := case when v_dir_mgr is not null and v_assistant_dep is not null and v_assistant_dep <> v_dir_mgr then v_assistant_dep end;
    anchor_label := 'مدير المديرية';
    anchor_dept_id := v_dept_id;
    is_director := false;
    if lead_id is not null then
      return next;
    end if;
    return;
  end if;

  -- حالة 2: وحدة / شعبة / شعبة رئيسية / مجمع / قسم
  with recursive path as (
    select d.id, d.name::text as dname, d.parent_id, d.manager_id, d.deputy_manager_id, d.governorate,
           1 as depth, array[d.id] as seen
    from public.departments d
    where d.id = v_dept_id
      and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
    union all
    select pd.id, pd.name::text, pd.parent_id, pd.manager_id, pd.deputy_manager_id, pd.governorate,
           t.depth + 1, t.seen || pd.id
    from path t
    join public.departments pd on pd.id = t.parent_id
     and coalesce(nullif(btrim(pd.governorate), ''), 'karbala') = v_gov
    where not pd.id = any(t.seen)
  ),
  enriched as (
    select p.id, p.dname, p.parent_id, btrim(par.name::text) as pname, p.manager_id as raw_mgr, p.depth,
           case when m.id is not null and m.id <> p_uid then m.id end as act_mgr,
           case when b.id is not null and b.id <> p_uid then b.id end as act_dep
    from path p
    left join public.departments par on par.id = p.parent_id
    left join public.profiles m
      on m.id = p.manager_id
     and coalesce(nullif(btrim(m.governorate), ''), 'karbala') = v_gov
     and m.is_retired is not true
     and coalesce(m.administrative_status, '') = ''
     and m.role not in ('visitor', 'kiosk')
    left join public.profiles b
      on b.id = p.deputy_manager_id
     and coalesce(nullif(btrim(b.governorate), ''), 'karbala') = v_gov
     and b.is_retired is not true
     and coalesce(b.administrative_status, '') = ''
     and b.role not in ('visitor', 'kiosk')
  ),
  anchor as (
    select min(depth) as d0
    from enriched
    where btrim(dname) like 'قسم%'
       or parent_id is null
       or pname in ('معاون مدير المديرية', 'مدير المديرية')
  )
  select e.*
    into v_chosen
  from enriched e, anchor a
  where e.depth >= coalesce(a.d0, 1)
    and not (e.depth = coalesce(a.d0, 1) and e.raw_mgr = p_uid)
    and (e.act_mgr is not null or e.act_dep is not null)
  order by e.depth asc
  limit 1;

  if not found then
    return;
  end if;

  v_lead := coalesce(v_chosen.act_mgr, v_chosen.act_dep);
  v_alt  := case when v_chosen.act_mgr is not null and v_chosen.act_dep is not null and v_chosen.act_dep <> v_chosen.act_mgr
                 then v_chosen.act_dep else null end;

  lead_id := v_lead;
  alternate_id := v_alt;
  anchor_label := btrim(v_chosen.dname);
  anchor_dept_id := v_chosen.id;
  is_director := false;
  return next;
end;
$$;
revoke all on function public.tof_resolve_approvers(uuid) from public, anon, authenticated;

drop function if exists public.tof_my_approvers();
create or replace function public.tof_my_approvers()
returns table(lead_id uuid, lead_name text, alternate_id uuid, alternate_name text, anchor_label text, is_director boolean)
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select r.lead_id, l.full_name::text, r.alternate_id, b.full_name::text, r.anchor_label, r.is_director
  from public.tof_resolve_approvers(auth.uid()) r
  left join public.profiles l on l.id = r.lead_id
  left join public.profiles b on b.id = r.alternate_id
  where auth.uid() is not null;
$$;
revoke all on function public.tof_my_approvers() from public, anon;
grant execute on function public.tof_my_approvers() to authenticated;

-- ── 4. دعم tof_deputy_id في دوال البديل القائمة (دون مساس بمسار المناوبين) ────
create or replace function public.get_deputy_leave_requests(p_request_id uuid)
returns setof leave_requests
language sql
stable
security definer
set search_path to 'pg_catalog'
as $function$
  select l.* from public.leave_requests l
  where l.id = p_request_id and l.user_id <> auth.uid() and l.supervisor_id <> auth.uid()
    and not coalesce(l.is_archived, false)
    and case when l.modification_type = 'canceled' then l.cancellation_status = 'pending'
             when l.modification_type = 'cut' then l.cut_status = 'pending'
             else l.status = 'pending' and l.substitute_status is distinct from 'pending' end
    and (
      (l.tof_deputy_id is not null and l.tof_deputy_id = auth.uid())
      or (l.tof_deputy_id is null and auth.uid() = (
        select r.alternate from public.reporting_path(l.user_id) r
        where r.lead_id = l.supervisor_id order by depth limit 1
      ))
    )
$function$;

create or replace function public.notify_leave_deputy(l leave_requests)
returns void
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
declare deputy uuid; caption text; requester text; kind text;
begin
  if l.supervisor_id is null or coalesce(l.is_archived, false) then return; end if;
  if l.modification_type = 'canceled' then
    if l.cancellation_status is distinct from 'pending' then return; end if;
    kind := 'canceled'; caption := 'طلب إلغاء إجازة';
  elsif l.modification_type = 'cut' then
    if l.cut_status is distinct from 'pending' then return; end if;
    kind := 'cut'; caption := 'طلب قطع إجازة ومباشرة';
  else
    if l.status is distinct from 'pending' or l.substitute_status = 'pending' then return; end if;
    kind := 'approval';
    caption := case l.leave_type when 'duty' then 'طلب واجب' when 'time_off' then 'طلب إجازة زمنية'
       when 'dispatch' then 'طلب إيفاد' else 'طلب إجازة' end;
  end if;

  if l.tof_deputy_id is not null then
    deputy := l.tof_deputy_id;
  else
    select r.alternate into deputy from public.reporting_path(l.user_id) r
    where r.lead_id = l.supervisor_id order by depth limit 1;
  end if;

  if deputy is null or deputy = l.user_id or deputy = l.supervisor_id then return; end if;
  if exists(select from public.system_notifications n where n.recipient_id = deputy
     and n.type = 'leave_request' and n.metadata->>'request_id' = l.id::text
     and n.metadata->>'deputy_for' = l.supervisor_id::text and n.metadata->>'decision_kind' = kind
     and n.is_read is false) then return; end if;

  select full_name into requester from public.profiles where id = l.user_id;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  values(deputy, l.user_id, 'leave_request', caption || ' (نسخة البديل)',
     format('%s • %s', requester, coalesce(l.start_date::text, 'بانتظار القرار')), false,
     jsonb_build_object('request_id', l.id, 'employee_id', l.user_id, 'leave_type', l.leave_type,
       'modification_type', l.modification_type, 'decision_kind', kind, 'deputy_for', l.supervisor_id,
       'with_request', l.with_request, 'time_off_subtype', l.time_off_subtype, 'is_deputy_copy', true), now());
end $function$;

-- ── 5. تحديث core_settle_request_approval لنصوص الزمنية (R4/R5) وإسكات البديل ──
create or replace function public.core_settle_request_approval(p_request_id uuid, p_approver_id uuid, p_action text, p_notes text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_approver_name text;
    v_approver_pos text;
    v_approver_job text;
    v_requester_id uuid;
    v_requester_name text;
    v_leave_type text;
    v_subtype text;
    v_destination text;
    v_start_date date;
    v_end_date date;
    v_days_count int;
    v_with_pay boolean;
    v_reason text;
    v_gov text;
    v_action_ar text;
    v_duty_sub_ar text;
    v_emp_title text;
    v_emp_content text;
    v_clean_notes text := nullif(trim(coalesce(p_notes, '')), '');
    v_finance_manager_id uuid;
    v_finance_deputy_id uuid;
    v_fin_body text;
    v_fin_meta jsonb;
begin
    select full_name, position_title into v_approver_name, v_approver_job from public.profiles where id = p_approver_id;

    select user_id, leave_type, time_off_subtype, destination, start_date, end_date, days_count, coalesce(with_pay, true), reason
    into v_requester_id, v_leave_type, v_subtype, v_destination, v_start_date, v_end_date, v_days_count, v_with_pay, v_reason
    from public.leave_requests where id = p_request_id;

    if v_requester_id is null then
        return jsonb_build_object('success', false, 'message', 'الطلب غير موجود');
    end if;

    select full_name, coalesce(governorate, 'karbala') into v_requester_name, v_gov
    from public.profiles where id = v_requester_id;

    -- حساب منصب صاحب القرار للزمنية
    select case
      when manager_id = p_approver_id then 'مدير ' || btrim(name::text)
      when deputy_manager_id = p_approver_id then 'بديل مدير ' || btrim(name::text)
    end into v_approver_pos
    from public.departments
    where (manager_id = p_approver_id or deputy_manager_id = p_approver_id)
      and coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim(v_gov), ''), 'karbala')
    order by level asc
    limit 1;
    v_approver_pos := coalesce(nullif(btrim(v_approver_pos), ''), nullif(btrim(v_approver_job), ''), 'المسؤول');

    v_action_ar := case when p_action = 'approved' then 'الموافقة على' else 'رفض' end;

    -- تسوية إشعارات الطرف الآخر (المسؤول أو بديله):
    update public.system_notifications
    set
        type = 'leave_fyi',
        is_read = case when v_leave_type in ('duty', 'time_off') then true else is_read end,
        title = format('للعلم فقط: تم %s الطلب', v_action_ar),
        content = format('قام المسؤول (%s) بـ %s طلب الموظف (%s)', coalesce(v_approver_name, 'مسؤول'), v_action_ar, coalesce(v_requester_name, 'موظف')),
        metadata = metadata || jsonb_build_object(
            'fyi_action_by', coalesce(v_approver_name, 'مسؤول'),
            'fyi_action', p_action,
            'is_actionable', false,
            'can_acknowledge', (v_leave_type not in ('duty', 'time_off'))
        )
    where metadata->>'request_id' = p_request_id::text
      and recipient_id <> p_approver_id
      and is_read = false;

    update public.system_notifications
    set is_read = true
    where metadata->>'request_id' = p_request_id::text
      and recipient_id = p_approver_id;

    if v_leave_type = 'duty' then
        v_duty_sub_ar := case v_subtype
            when 'mid_shift' then ' (وسط الدوام)'
            when 'shift_end' then ' (نهاية الدوام)'
            else ''
        end;
        v_emp_title := format('تم %s طلب الواجب الرسمي%s', v_action_ar, v_duty_sub_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب خروجك لتنفيذ واجب رسمي%s إلى (%s) بتاريخ (%s).',
                                coalesce(v_approver_name, 'المسؤول'), v_action_ar, v_duty_sub_ar, coalesce(v_destination, 'الجهة المحددة'), v_start_date);
        if p_action = 'rejected' and v_clean_notes is not null then
            v_emp_content := v_emp_content || E'\nالسبب: ' || v_clean_notes;
        end if;
    elsif v_leave_type = 'time_off' then
        if p_action = 'approved' then
            v_emp_title := 'تمت الموافقة على طلب الإجازة الزمنية';
            v_emp_content := format('تمت الموافقة، يمكنك التمتع بالإجازة الزمنية ليوم (%s).', v_start_date);
        else
            v_emp_title := 'تم رفض طلب الإجازة الزمنية';
            v_emp_content := format('تم رفض الطلب من قبل %s (%s) وتستطيع مراجعته أو الاتصال به.',
                                    coalesce(v_approver_name, 'المسؤول'), v_approver_pos);
            if v_clean_notes is not null then
                v_emp_content := v_emp_content || E'\nالسبب: ' || v_clean_notes;
            end if;
        end if;
    elsif v_leave_type = 'long_regular' and p_action = 'approved' then
        v_emp_title := 'تمت الموافقة من المسؤول المباشر على الإجازة الطويلة';
        v_emp_content := format('تمت الموافقة على طلب الإجازة من قبل المسؤول المباشر (%s). لذا يجب عليك مراجعة الموارد البشرية لاستكمال براءة الذمة وإصدار الأمر.',
                                coalesce(v_approver_name, 'المسؤول المباشر'));
    elsif v_leave_type = 'long_regular' then
        v_emp_title := format('تم %s طلب الإجازة الطويلة', v_action_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب إجازتك الطويلة البالغة %s يوم.',
                                coalesce(v_approver_name, 'المسؤول'), v_action_ar, coalesce(v_days_count, 10));
    else
        v_emp_title := format('تم %s طلب الإجازة', v_action_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب إجازتك للفترة من (%s) إلى (%s).',
                                coalesce(v_approver_name, 'المسؤول'), v_action_ar, v_start_date, v_end_date);
    end if;

    insert into public.system_notifications (
        recipient_id, sender_id, type, title, content, is_read, metadata, created_at
    ) values (
        v_requester_id,
        p_approver_id,
        'leave_response',
        v_emp_title,
        v_emp_content,
        false,
        jsonb_build_object(
            'request_id', p_request_id,
            'leave_type', v_leave_type,
            'time_off_subtype', v_subtype,
            'action', p_action,
            'action_by', v_approver_name,
            'action_position', v_approver_pos,
            'notes', v_clean_notes,
            'can_acknowledge', (v_leave_type = 'long_regular' and p_action = 'approved')
        ),
        now()
    );

    if v_leave_type = 'long_regular' and p_action = 'approved' then
        update public.leave_requests
        set finance_status = 'pending_finance'
        where id = p_request_id;

        select manager_id, deputy_manager_id
        into v_finance_manager_id, v_finance_deputy_id
        from public.departments
        where governorate = v_gov
          and (name like '%المالي والاداري%' or name like '%المالية والادارية%' or name like '%المالي والإداري%')
        order by case when name like '%المالي والاداري%' then 1 else 2 end asc
        limit 1;

        v_fin_body := format(
            'قدم الموظف (%s) طلب إجازة اعتيادية طويلة لمدة (%s يوم) (%s) بعد موافقة المسؤول المباشر (%s).',
            coalesce(v_requester_name, 'موظف'),
            coalesce(v_days_count, 10),
            case when v_with_pay then 'براتب تام' else 'بدون راتب' end,
            coalesce(v_approver_name, 'المسؤول')
        );

        v_fin_meta := jsonb_build_object(
            'request_id', p_request_id,
            'leave_type', 'long_regular',
            'requester_id', v_requester_id,
            'requester_name', coalesce(v_requester_name, 'موظف'),
            'days_count', coalesce(v_days_count, 10),
            'with_pay', v_with_pay,
            'notes', coalesce(v_reason, ''),
            'supervisor_name', coalesce(v_approver_name, '')
        );

        if v_finance_manager_id is not null then
            insert into public.system_notifications (
                recipient_id, sender_id, title, content, type, metadata, created_at
            ) values (
                v_finance_manager_id, v_requester_id,
                'طلب إجازة اعتيادية طويلة للمراجعة والاعتماد',
                v_fin_body,
                'long_leave_finance',
                v_fin_meta,
                now()
            );
        end if;

        if v_finance_deputy_id is not null and v_finance_deputy_id is distinct from v_finance_manager_id then
            insert into public.system_notifications (
                recipient_id, sender_id, title, content, type, metadata, created_at
            ) values (
                v_finance_deputy_id, v_requester_id,
                'طلب إجازة اعتيادية طويلة للمراجعة والاعتماد (نسخة البديل)',
                v_fin_body,
                'long_leave_finance',
                v_fin_meta,
                now()
            );
        end if;
    end if;

    return jsonb_build_object('success', true);
end;
$function$;

-- ── 6. التقديم الخادمي المستقل للصباحي والخاص ───────────────────────────────
create or replace function public.tof_submit_morning(
  p_date date, p_subtype text, p_start time, p_end time, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_prof record;
  v_ws record;
  v_day public.work_schedule_days%ROWTYPE;
  v_eff record;
  v_is_special boolean := false;
  v_m_start time := '08:00:00'::time;
  v_m_end time := '15:00:00'::time;
  v_grace_start time;
  v_grace_end time;
  v_eff_start time;
  v_eff_end time;
  v_minutes int;
  v_existing int;
  v_app record;
  v_id uuid;
  v_label text;
  v_reason text;
  v_weekend text[];
  v_holiday text;
  v_gov text;
  v_day_names text[] := array['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform set_config('app.trusted_leave_rpc', 'true', true);

  select id, full_name, role, admin_role, governorate, work_schedule_id, is_retired, retirement_date
    into v_prof from public.profiles where id = v_uid;
  if not found or coalesce(v_prof.role, '') in ('kiosk', 'visitor') then
    raise exception 'حساب الخدمة غير مخوّل لتقديم طلبات إجازة' using errcode = '42501';
  end if;

  if public.tof_is_director(v_uid) then
    return jsonb_build_object('success', false, 'message', 'مدير المديرية معفى كلياً من تبعات البصمة والإجازات الزمنية.');
  end if;

  if p_date is null then
    return jsonb_build_object('success', false, 'message', 'تاريخ الإجازة مطلوب');
  end if;
  if coalesce(v_prof.is_retired, false) and (v_prof.retirement_date is null or p_date >= v_prof.retirement_date) then
    return jsonb_build_object('success', false, 'message', 'الحساب محال للتقاعد ولا يمكن تقديم طلبات إجازة زمنية');
  end if;
  if p_subtype not in ('shift_start', 'mid_shift', 'shift_end') then
    return jsonb_build_object('success', false, 'message', 'نوع زمنية غير صالح');
  end if;

  v_gov := coalesce(nullif(btrim(v_prof.governorate), ''), 'karbala');

  if v_prof.work_schedule_id is not null then
    select id, type, name into v_ws from public.work_schedules where id = v_prof.work_schedule_id;
    if found and (v_ws.type = 'roster' or coalesce(v_ws.name, '') ~ 'مناوب|خفر') then
      return jsonb_build_object('success', false, 'message', 'زمنيات المناوبين لها مسار مستقل');
    end if;
    if found and (v_ws.type = 'special' or coalesce(v_ws.name, '') like '%دوام خاص%') then
      v_is_special := true;
    end if;
    select * into v_day from public.work_schedule_days
     where schedule_id = v_prof.work_schedule_id and day_of_week = extract(dow from p_date)::int limit 1;
    if found and v_day.is_rest_day is true then
      return jsonb_build_object('success', false, 'message', 'اليوم المحدد هو يوم استراحة في جدول دوامك');
    end if;
  end if;

  select name into v_holiday from public.official_holidays
   where p_date between start_date and end_date limit 1;
  if v_holiday is not null then
    return jsonb_build_object('success', false, 'message', 'تاريخ الإجازة يصادف عطلة رسمية (' || v_holiday || ')');
  end if;

  select coalesce(weekend_days, array['Friday','Saturday']) into v_weekend from public.attendance_settings limit 1;
  if v_day_names[extract(dow from p_date)::int + 1] = any(coalesce(v_weekend, array['Friday','Saturday'])) then
    return jsonb_build_object('success', false, 'message', 'تاريخ الإجازة يقع في أيام العطلة الأسبوعية');
  end if;

  -- حساب حدود الدوام الفعلي لذلك اليوم
  if v_is_special and v_day.start_time is not null and v_day.end_time is not null then
    v_m_start := v_day.start_time::time;
    v_m_end   := v_day.end_time::time;
    v_grace_start := v_m_start;
    v_grace_end   := v_m_end;
  else
    select * into v_eff from public.get_effective_work_hours(p_date, v_gov);
    v_m_start := coalesce(v_eff.morning_start, '08:00:00'::time);
    v_m_end   := coalesce(v_eff.morning_end, '15:00:00'::time);
    v_grace_start := v_m_start + interval '30 minutes';
    v_grace_end   := v_m_end - interval '30 minutes';
  end if;

  if p_subtype = 'shift_start' then
    v_eff_start := v_grace_start;
    v_eff_end   := p_end;
    if v_eff_end is null then
      return jsonb_build_object('success', false, 'message', 'يرجى تحديد ساعة العودة');
    end if;
    if v_eff_end <= v_eff_start or v_eff_end > v_m_end then
      return jsonb_build_object('success', false, 'message',
        format('ساعة العودة يجب أن تكون ضمن الدوام بعد %s وحتى %s', to_char(v_eff_start, 'HH24:MI'), to_char(v_m_end, 'HH24:MI')));
    end if;
  elsif p_subtype = 'shift_end' then
    v_eff_start := p_start;
    v_eff_end   := v_grace_end;
    if v_eff_start is null then
      return jsonb_build_object('success', false, 'message', 'يرجى تحديد ساعة المغادرة');
    end if;
    if v_eff_start < v_m_start or v_eff_start >= v_eff_end then
      return jsonb_build_object('success', false, 'message',
        format('ساعة المغادرة يجب أن تكون ضمن الدوام من %s وقبل %s', to_char(v_m_start, 'HH24:MI'), to_char(v_eff_end, 'HH24:MI')));
    end if;
  else
    v_eff_start := p_start;
    v_eff_end   := p_end;
    if v_eff_start is null or v_eff_end is null then
      return jsonb_build_object('success', false, 'message', 'يرجى تحديد ساعتي المغادرة والعودة');
    end if;
    if v_eff_start < v_m_start or v_eff_end > v_m_end or v_eff_end <= v_eff_start then
      return jsonb_build_object('success', false, 'message',
        format('فترة الزمنية يجب أن تكون داخل الدوام (%s إلى %s)', to_char(v_m_start, 'HH24:MI'), to_char(v_m_end, 'HH24:MI')));
    end if;
  end if;

  -- السقف: الطلب الواحد ومجموع اليوم (D271-A2: رفض بلا تحويل تلقائي)
  v_minutes := floor(extract(epoch from (v_eff_end - v_eff_start)) / 60)::int;
  select coalesce(sum(time_duration_minutes), 0)::int into v_existing
    from public.leave_requests
   where user_id = v_uid and leave_type = 'time_off' and start_date = p_date
     and status in ('pending', 'approved') and coalesce(cancellation_status, '') <> 'approved';

  if v_minutes < 1 or v_minutes > 120 or v_minutes + v_existing > 120 then
    return jsonb_build_object('success', false, 'code', 'TOF_LIMIT',
      'message', 'لا يمكن أن تتجاوز الزمنيات أو مجموعها في يوم واحد ساعتين. يمكنك تقديم إجازة إذا أردت.');
  end if;

  if exists (select 1 from public.leave_requests
             where user_id = v_uid and leave_type = 'time_off' and start_date = p_date
               and status in ('pending', 'approved') and coalesce(cancellation_status, '') <> 'approved'
               and leave_start_time < v_eff_end and leave_end_time > v_eff_start) then
    return jsonb_build_object('success', false, 'message', 'الفترة المطلوبة تتداخل مع إجازة زمنية مسجلة لنفس اليوم');
  end if;

  if exists (select 1 from public.leave_requests
             where user_id = v_uid and leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch')
               and status in ('pending', 'approved') and coalesce(cancellation_status, '') <> 'approved'
               and p_date between start_date and coalesce(end_date, start_date)) then
    return jsonb_build_object('success', false, 'message', 'لديك إجازة أو إيفاد يغطي هذا اليوم');
  end if;

  select * into v_app from public.tof_resolve_approvers(v_uid) limit 1;
  if v_app.lead_id is null then
    return jsonb_build_object('success', false, 'message', 'لم يُحدد مسؤول القسم أو بديله في الهيكلية. راجع الإدارة.');
  end if;

  v_label := case p_subtype when 'shift_start' then 'بداية الدوام' when 'mid_shift' then 'وسط الدوام' else 'نهاية الدوام' end;
  v_reason := format('(نوع الزمنية: %s | التاريخ: %s | ساعة الخروج: %s | %s | المدة: %s دقيقة)',
    v_label, p_date, to_char(v_eff_start, 'HH24:MI'),
    case when p_subtype = 'shift_end' then 'نهاية الدوام: ' || to_char(v_eff_end, 'HH24:MI') || ' (بدون عودة)'
         else 'ساعة العودة: ' || to_char(v_eff_end, 'HH24:MI') end,
    v_minutes);
  if nullif(btrim(coalesce(p_reason, '')), '') is not null then
    v_reason := left(v_reason || ' — ' || btrim(p_reason), 1000);
  end if;

  insert into public.leave_requests (
    user_id, leave_type, start_date, end_date, days_count, reason, supervisor_id, approval_chain,
    tof_deputy_id, current_approval_step, time_duration_minutes, with_pay, supporting_image_urls,
    status, leave_status, time_off_subtype, with_request, leave_start_time, leave_end_time,
    substitute_status, created_at)
  values (
    v_uid, 'time_off', p_date, p_date, 1, v_reason, v_app.lead_id, array[v_app.lead_id],
    v_app.alternate_id, 1, v_minutes, true, '{}',
    'pending', 'pending', p_subtype, true, v_eff_start, v_eff_end,
    'none', now())
  returning id into v_id;

  insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
  values (v_app.lead_id, v_uid, 'leave_request', 'طلب إجازة زمنية — ' || v_label,
    format('الموظف: (%s) يطلب إجازة زمنية (%s) بتاريخ %s من %s إلى %s بمدة %s دقيقة.',
      coalesce(v_prof.full_name, 'موظف'), v_label, p_date, to_char(v_eff_start, 'HH24:MI'), to_char(v_eff_end, 'HH24:MI'), v_minutes),
    jsonb_build_object('request_id', v_id, 'leave_type', 'time_off', 'employee_name', coalesce(v_prof.full_name, 'موظف'),
      'time_off_subtype', p_subtype, 'with_request', true, 'anchor', v_app.anchor_label),
    now());

  return jsonb_build_object('success', true, 'request_id', v_id, 'minutes', v_minutes, 'anchor', v_app.anchor_label,
    'message', 'تم إرسال الطلب إلى مسؤول ' || coalesce(v_app.anchor_label, 'القسم') || ' وبديله.');
end $$;
revoke all on function public.tof_submit_morning(date, text, time, time, text) from public, anon;
grant execute on function public.tof_submit_morning(date, text, time, time, text) to authenticated;

-- ── 7. ختم صاحب القرار (يعمل بعد حارس الأعمدة) ─────────────────────────────
create or replace function public.tof_stamp_decider()
returns trigger language plpgsql security definer set search_path to 'pg_catalog' as $$
begin
  if new.status in ('approved', 'rejected') and old.status is distinct from new.status and auth.uid() is not null then
    new.decided_by := auth.uid();
  end if;
  return new;
end $$;
revoke all on function public.tof_stamp_decider() from public, anon, authenticated;
drop trigger if exists zz_tof_stamp_decider on public.leave_requests;
create trigger zz_tof_stamp_decider before update of status on public.leave_requests
  for each row execute function public.tof_stamp_decider();

-- ── 8. سجل الزمنيات وتسميات أصحاب القرار ──────────────────────────────────
drop function if exists public.tof_get_decider_labels(uuid[]);
create or replace function public.tof_get_decider_labels(p_user_ids uuid[])
returns table(user_id uuid, full_name text, position_label text)
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  with me as (
    select coalesce(nullif(btrim(governorate), ''), 'karbala') as gov
    from public.profiles where id = auth.uid()
  )
  select p.id as user_id,
         p.full_name::text,
         coalesce(
           nullif(btrim((
             select case
               when d.manager_id = p.id then 'مدير ' || btrim(d.name::text)
               when d.deputy_manager_id = p.id then 'بديل مدير ' || btrim(d.name::text)
             end
             from public.departments d
             where (d.manager_id = p.id or d.deputy_manager_id = p.id)
               and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = me.gov
             order by d.level asc
             limit 1
           )), ''),
           nullif(btrim(p.position_title), ''),
           'المسؤول'
         ) as position_label
  from public.profiles p, me
  where auth.uid() is not null
    and p.id = any(coalesce(p_user_ids, '{}'))
    and coalesce(nullif(btrim(p.governorate), ''), 'karbala') = me.gov;
$$;
revoke all on function public.tof_get_decider_labels(uuid[]) from public, anon;
grant execute on function public.tof_get_decider_labels(uuid[]) to authenticated;

drop function if exists public.tof_get_my_history(date, date);
create or replace function public.tof_get_my_history(p_from date, p_to date)
returns table(
  id uuid,
  start_date date,
  time_off_subtype text,
  leave_start_time time,
  leave_end_time time,
  time_duration_minutes int,
  status text,
  cancellation_status text,
  notes text,
  reason text,
  created_at timestamptz,
  decided_by uuid,
  decider_name text,
  decider_position text,
  adjusted_count int
)
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select l.id, l.start_date, l.time_off_subtype, l.leave_start_time, l.leave_end_time,
         l.time_duration_minutes, l.status, l.cancellation_status, l.notes, l.reason,
         l.created_at,
         coalesce(l.decided_by, l.supervisor_id) as decided_by,
         p.full_name::text as decider_name,
         coalesce(
           nullif(btrim((
             select case
               when d.manager_id = p.id then 'مدير ' || btrim(d.name::text)
               when d.deputy_manager_id = p.id then 'بديل مدير ' || btrim(d.name::text)
             end
             from public.departments d
             where (d.manager_id = p.id or d.deputy_manager_id = p.id)
               and coalesce(nullif(btrim(d.governorate), ''), 'karbala')
                 = coalesce(nullif(btrim(p.governorate), ''), 'karbala')
             order by d.level asc
             limit 1
           )), ''),
           nullif(btrim(p.position_title), ''),
           'المسؤول'
         ) as decider_position,
         0::int as adjusted_count
  from public.leave_requests l
  left join public.profiles p on p.id = coalesce(l.decided_by, l.supervisor_id)
  where auth.uid() is not null
    and l.user_id = auth.uid()
    and l.leave_type = 'time_off'
    and l.start_date >= coalesce(p_from, l.start_date)
    and l.start_date <= coalesce(p_to, l.start_date)
  order by l.start_date desc, l.created_at desc;
$$;
revoke all on function public.tof_get_my_history(date, date) from public, anon;
grant execute on function public.tof_get_my_history(date, date) to authenticated;

notify pgrst, 'reload schema';
commit;

create trigger protect_lr before update on leave_requests for each row execute function protect_leave_requests_columns();
-- D271 / BE-LEV-02 — الطبقة L2: سجل التقليص الذري + الأثر الرجعي + سماحية 5د + إعفاء مدير المديرية
begin;
set local lock_timeout = '3s';

-- ── 1. جدول سجل التقليص/التحويل التلقائي بالبصمة ─────────────────────────────
create table if not exists public.tof_request_adjustments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.leave_requests(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  governorate text not null default 'karbala',
  attendance_record_id uuid references public.attendance_records(id) on delete set null,
  action_kind text not null check (action_kind in ('shrink_end', 'shrink_start', 'convert_end_to_mid', 'cancel_before_start')),
  old_subtype text,
  new_subtype text,
  old_start_time time,
  new_start_time time,
  old_end_time time,
  new_end_time time,
  old_minutes int,
  new_minutes int,
  punch_time timestamptz not null,
  created_at timestamptz not null default now()
);

create unique index if not exists tof_adj_req_punch_uidx
  on public.tof_request_adjustments(request_id, punch_time, action_kind);

create index if not exists tof_adj_user_idx
  on public.tof_request_adjustments(user_id, created_at desc);

alter table public.tof_request_adjustments enable row level security;

drop policy if exists "tof_adj_select_policy" on public.tof_request_adjustments;
create policy "tof_adj_select_policy" on public.tof_request_adjustments
  for select to authenticated
  using (
    user_id = auth.uid()
    or (
      public.get_my_admin_role() in ('developer', 'general', 'hr', 'hr_supervisor', 'biometric', 'attendance_supervisor', 'it_supervisor')
      and (
        public.get_my_admin_role() in ('developer', 'it_supervisor')
        or coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim((select p.governorate from public.profiles p where p.id = auth.uid())), ''), 'karbala')
      )
    )
  );

-- تحديث tof_get_my_history ليعرض adjusted_count الفعلي من tof_request_adjustments
create or replace function public.tof_get_my_history(p_from date, p_to date)
returns table(
  id uuid,
  start_date date,
  time_off_subtype text,
  leave_start_time time,
  leave_end_time time,
  time_duration_minutes int,
  status text,
  cancellation_status text,
  notes text,
  reason text,
  created_at timestamptz,
  decided_by uuid,
  decider_name text,
  decider_position text,
  adjusted_count int
)
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select l.id, l.start_date, l.time_off_subtype, l.leave_start_time, l.leave_end_time,
         l.time_duration_minutes, l.status, l.cancellation_status, l.notes, l.reason,
         l.created_at,
         coalesce(l.decided_by, l.supervisor_id) as decided_by,
         p.full_name::text as decider_name,
         coalesce(
           nullif(btrim((
             select case
               when d.manager_id = p.id then 'مدير ' || btrim(d.name::text)
               when d.deputy_manager_id = p.id then 'بديل مدير ' || btrim(d.name::text)
             end
             from public.departments d
             where (d.manager_id = p.id or d.deputy_manager_id = p.id)
               and coalesce(nullif(btrim(d.governorate), ''), 'karbala')
                 = coalesce(nullif(btrim(p.governorate), ''), 'karbala')
             order by d.level asc
             limit 1
           )), ''),
           nullif(btrim(p.position_title), ''),
           'المسؤول'
         ) as decider_position,
         coalesce((select count(*)::int from public.tof_request_adjustments a where a.request_id = l.id), 0) as adjusted_count
  from public.leave_requests l
  left join public.profiles p on p.id = coalesce(l.decided_by, l.supervisor_id)
  where auth.uid() is not null
    and l.user_id = auth.uid()
    and l.leave_type = 'time_off'
    and l.start_date >= coalesce(p_from, l.start_date)
    and l.start_date <= coalesce(p_to, l.start_date)
  order by l.start_date desc, l.created_at desc;
$$;
revoke all on function public.tof_get_my_history(date, date) from public, anon;
grant execute on function public.tof_get_my_history(date, date) to authenticated;

-- ── 2. ترقية reconcile_morning_leave للأثر الرجعي (A3-ب) وسماحية 5د (A4) ────
create or replace function public.reconcile_morning_leave(p_request uuid)
returns void
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
declare
  l public.leave_requests;
  rec record;
  fix_start boolean;
  fix_end boolean;
  late_from_tl boolean;
  v_late_mins int;
  cleaned text;
begin
  select * into l from public.leave_requests where id = p_request and status = 'approved';
  if not found or l.leave_type not in ('time_off', 'time_leave', 'dispatch') then return; end if;

  for rec in
    select a.*,
           (a.check_in at time zone 'Asia/Baghdad')::date as day,
           (a.check_in at time zone 'Asia/Baghdad')::time as tin,
           (a.check_out at time zone 'Asia/Baghdad')::time as tout
    from public.attendance_records a
    join public.profiles p on p.id = a.employee_id
    left join public.work_schedules s on s.id = coalesce(a.work_schedule_id, p.work_schedule_id)
    where a.employee_id = l.user_id
      and (a.check_in at time zone 'Asia/Baghdad')::date between l.start_date and coalesce(l.end_date, l.start_date)
      and coalesce(s.type, '') <> 'roster'
      and coalesce(s.name, '') !~ 'مناوب|خفر'
    for update of a
  loop
    fix_start := l.leave_type = 'dispatch'
      or (l.time_off_subtype = 'shift_start' and l.leave_end_time is not null and rec.tin <= l.leave_end_time + interval '5 minutes');
    fix_end := l.leave_type = 'dispatch'
      or (l.time_off_subtype = 'shift_end' and l.leave_start_time is not null and rec.tout is not null
          and rec.tout >= l.leave_start_time - interval '5 minutes'
          and (rec.check_out at time zone 'Asia/Baghdad')::date = rec.day);
    late_from_tl := (l.leave_type in ('time_off', 'time_leave') and l.time_off_subtype = 'shift_start'
      and l.leave_end_time is not null and rec.tin > l.leave_end_time + interval '5 minutes');

    cleaned := coalesce(rec.notes, '');
    if fix_start then
      cleaned := regexp_replace(cleaned, 'تأخير صباحي [(][^)]*[)]', '', 'g');
      cleaned := regexp_replace(cleaned, 'تأخير عودة من الزمنية [(][^)]*[)]', '', 'g');
    elsif late_from_tl then
      v_late_mins := greatest(1, floor(extract(epoch from (rec.tin - l.leave_end_time)) / 60)::int);
      cleaned := regexp_replace(cleaned, 'تأخير صباحي [(][^)]*[)]', 'تأخير عودة من الزمنية (' || v_late_mins || ' دقيقة)', 'g');
    end if;

    if fix_end then
      cleaned := regexp_replace(cleaned, 'مغادرة مبكرة [(][^)]*[)]', '', 'g');
      cleaned := regexp_replace(cleaned, 'خروج مبكر قبل الزمنية [(][^)]*[)]', '', 'g');
    end if;

    cleaned := nullif(btrim(regexp_replace(cleaned, '(\s*\|\s*)+', ' | ', 'g'), ' |'), '');

    if cleaned is distinct from rec.notes then
      update public.attendance_records
      set notes = cleaned,
          status = case
            when (fix_end and rec.status = 'early_leave') or (fix_start and rec.status = 'late') then
              case
                when coalesce(cleaned, '') like '%مغادرة مبكرة (%' then 'early_leave'
                when coalesce(cleaned, '') like '%تأخير صباحي (%' or coalesce(cleaned, '') like '%تأخير عودة من الزمنية (%' then 'late'
                else 'present'
              end
            else rec.status
          end
      where id = rec.id;
    end if;

    update public.system_notifications
    set title = 'تصحيح احتساب الدوام',
        content = 'اعتمد الطلب ليوم ' || rec.day::text || ' وأُلغي طلب الاستيضاح المرتبط به.',
        metadata = metadata || jsonb_build_object('resolved_by_leave', l.id, 'requires_explanation', false, 'original_title', title, 'original_content', content)
    where metadata->>'record_date' = rec.day::text
      and metadata->>'employee_id' = l.user_id::text
      and not (metadata ? 'resolved_by_leave')
      and ((fix_end and type = 'attendance_morning_early_leave')
        or (fix_start and type in ('attendance_morning_late', 'attendance_morning_delay', 'attendance_time_leave_late_return')));

    if to_regclass('public.attendance_inquiries') is not null and (fix_start or fix_end) then
      update public.attendance_inquiries
      set status = 'canceled'
      where employee_id = l.user_id
        and record_date = rec.day
        and status in ('draft', 'sent')
        and ((fix_start and source in ('morning_late', 'time_off_late_return'))
          or (fix_end and source in ('morning_early_leave', 'time_off_early_exit')));
    end if;
  end loop;
end $function$;

-- ── 3. إعفاء مدير المديرية (D271-DIR) وتسمية تأخير العودة من الزمنية ─────────
create or replace function public.evaluate_morning_shift_daily_attendance(p_date date default (((now() at time zone 'Asia/Baghdad'::text) - '02:00:00'::interval))::date)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_next_work_date date;
  v_date_str text;
  v_next_date_str text;
  v_deadline_phrase text;
  v_dow int;
  v_day_name_ar text;
  v_emp record;
  v_att record;
  v_eff record;
  v_m_start time;
  v_m_end time;
  v_on_time_limit time;
  v_early_leave_limit time;
  v_has_shift_start_tl boolean := false;
  v_punches_arr jsonb[] := '{}';
  v_p record;
  v_prev_t timestamptz;
  v_curr_t timestamptz;
  v_count int;
  v_first_punch jsonb;
  v_last_punch jsonb;
  v_first_time time;
  v_last_time time;
  v_delay_mins int;
  v_early_mins int;
  v_emp_tri_name text;
  v_sup_id uuid;
  v_notif_content text;
  v_eval_type text;
  v_time_leave record;
  v_tl_end time;
  v_virtual_iso timestamptz;
  v_virtual_tag text;
  v_day_names text[] := array['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  v_total_evaluated int := 0;
  v_on_time_count int := 0;
  v_delayed_count int := 0;
  v_early_leave_count int := 0;
  v_absent_count int := 0;
  v_notifications_sent int := 0;
begin
  if (now() at time zone 'Asia/Baghdad')::time between '06:00:00'::time and '20:00:00'::time
     and p_date = (now() at time zone 'Asia/Baghdad')::date then
    raise exception 'لا يمكن تشغيل فحص الإغلاق الصباحي التلقائي نهاراً أثناء ساعات الدوام الفعلي (الوقت الحالي في بغداد: %)', (now() at time zone 'Asia/Baghdad')::time;
  end if;

  v_next_work_date := public.get_next_official_work_day(p_date);
  v_date_str := to_char(p_date, 'YYYY/MM/DD');
  v_next_date_str := to_char(v_next_work_date, 'YYYY/MM/DD');
  v_dow := extract(dow from v_next_work_date)::int;
  v_day_name_ar := v_day_names[v_dow + 1];

  if v_next_work_date = p_date + 1 then
    v_deadline_phrase := 'من يوم غد ' || v_next_date_str;
  else
    v_deadline_phrase := 'من يوم ' || v_day_name_ar || ' ' || v_next_date_str;
  end if;

  for v_emp in
    select
      p.id, p.full_name, p.department_id, p.governorate, p.work_schedule_id,
      ws.type as schedule_type, ws.name as schedule_name,
      wsd.start_time as special_start, wsd.end_time as special_end, wsd.is_morning, wsd.is_rest_day
    from public.profiles p
    left join public.work_schedules ws on ws.id = p.work_schedule_id
    left join public.work_schedule_days wsd
      on wsd.schedule_id = ws.id and wsd.day_of_week = extract(dow from p_date)::int
    where
      p.id is not null
      and coalesce(p.is_retired, false) = false
      and not public.tof_is_director(p.id)
      and not public.is_attendance_exempt(p.administrative_status, p.admin_status_detachment_date, p_date)
      and not public.was_administratively_detached(p.admin_status_history, p_date)
      and (
        (ws.id is null or ws.type <> 'roster' and coalesce(ws.name, '') not ilike '%مناوب%' and coalesce(ws.name, '') not ilike '%خفر%')
        and extract(dow from p_date)::int not in (5, 6)
        and not exists (
          select 1 from public.official_holidays h where p_date >= h.start_date and p_date <= h.end_date
        )
      )
      and not exists (
        select 1 from public.leave_requests lr
        where lr.user_id = p.id and lr.status = 'approved'
          and p_date >= lr.start_date and (lr.end_date is null or p_date <= lr.end_date)
          and lr.leave_type in ('regular', 'long_regular', 'sick', 'duty', 'dispatch')
      )
      and not exists (
        select 1 from public.employee_weekly_exemptions ewe
        where ewe.employee_id = p.id and ewe.day_of_week = extract(dow from p_date)::int
          and (ewe.valid_until is null or ewe.valid_until >= p_date)
      )
      and not exists (
        select 1 from public.compensatory_days cd
        where cd.employee_id = p.id and cd.compensatory_date = p_date and cd.status = 'approved'
      )
  loop
    begin
      v_total_evaluated := v_total_evaluated + 1;
      v_emp_tri_name := public.extract_tripartite_name(v_emp.full_name);
      v_sup_id := public.get_direct_supervisor_id(v_emp.id);

      select * into v_eff from public.get_effective_work_hours(p_date, v_emp.governorate);
      v_m_start := coalesce(v_eff.morning_start, '08:00:00'::time);
      v_m_end   := coalesce(v_eff.morning_end, '15:00:00'::time);
      v_on_time_limit := v_m_start + interval '30 minutes';
      v_early_leave_limit := v_m_end - interval '30 minutes';

      if v_emp.schedule_type = 'special' or v_emp.schedule_name like '%دوام خاص%' then
        if v_emp.is_rest_day then continue; end if;
        if v_emp.special_start is not null and v_emp.special_end is not null then
          v_m_start := v_emp.special_start::time;
          v_m_end := v_emp.special_end::time;
          v_on_time_limit := v_m_start;
          v_early_leave_limit := v_m_end;
        end if;
      end if;

      select exists (
        select 1 from public.leave_requests
        where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
          and time_off_subtype = 'shift_start'
          and p_date between start_date and coalesce(end_date, start_date)
      ) into v_has_shift_start_tl;

      select greatest(v_on_time_limit, max(coalesce(leave_end_time, v_on_time_limit + make_interval(mins => time_duration_minutes::int))) filter (where time_off_subtype = 'shift_start')),
             least(v_early_leave_limit, min(coalesce(leave_start_time, v_early_leave_limit - make_interval(mins => time_duration_minutes::int))) filter (where time_off_subtype = 'shift_end'))
      into v_on_time_limit, v_early_leave_limit
      from public.leave_requests
      where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
        and p_date between start_date and coalesce(end_date, start_date)
        and ((leave_start_time >= v_m_start and leave_end_time <= v_m_end and leave_start_time < leave_end_time)
          or (leave_start_time is null and leave_end_time is null and time_duration_minutes > 0
          and make_interval(mins => time_duration_minutes::int) <= v_early_leave_limit - v_on_time_limit));

      select * into v_att
      from public.attendance_records
      where employee_id = v_emp.id
        and ((check_in at time zone 'Asia/Baghdad')::date = p_date or (created_at at time zone 'Asia/Baghdad')::date = p_date)
      order by created_at desc
      limit 1;

      v_punches_arr := '{}';
      v_prev_t := null;

      if v_att.id is not null and v_att.raw_punches is not null and jsonb_array_length(v_att.raw_punches) > 0 then
        for v_p in
          select punch
          from jsonb_array_elements(v_att.raw_punches) as punch
          where coalesce((punch->>'is_virtual')::boolean, false) = false
            and coalesce(punch->>'notes', '') not like '%افتراضي%'
            and ((punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::date = p_date
          order by (punch->>'time')::timestamptz asc
        loop
          v_curr_t := (v_p.punch->>'time')::timestamptz;
          if v_prev_t is null or extract(epoch from (v_curr_t - v_prev_t)) > 180 then
            v_punches_arr := array_append(v_punches_arr, v_p.punch);
            v_prev_t := v_curr_t;
          end if;
        end loop;
      end if;

      v_count := array_length(v_punches_arr, 1);

      if v_count is null or v_count = 0 then
        v_absent_count := v_absent_count + 1;
        v_eval_type := 'morning_total_absence';
        v_notif_content := 'إن لديك تغيب عن الدوام الرسمي بتاريخ ' || v_date_str ||
          ' بدون عذر رسمي ، لذا توجب عليك تقديم إستيضاح مكتوب إلى المسؤول المباشر خلال 24 ساعة تنتهي عند 10:30 ' ||
          v_deadline_phrase || ' لتجنب اتخاذ الإجراء الرسمي بحقك';

        if not exists (
          select 1 from public.system_notifications
          where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
        ) then
          insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
          values (v_emp.id, 'attendance_morning_absence', 'إشعار تغيب عن الدوام الرسمي', v_notif_content, false,
            jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text));
          v_notifications_sent := v_notifications_sent + 1;
        end if;

        for v_sup_id in
          select v_sup_id
          union select backup_id from public.attendance_recipients(v_emp.id) where primary_id = v_sup_id
        loop
          if v_sup_id is not null and v_sup_id <> v_emp.id and not exists (
            select 1 from public.system_notifications
            where recipient_id = v_sup_id and type = 'attendance_morning_absence_supervisor'
              and (metadata->>'record_date') = p_date::text and (metadata->>'employee_id') = v_emp.id::text
          ) then
            insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata)
            values (v_sup_id, v_emp.id, 'attendance_morning_absence_supervisor', 'إشعار تغيب موظف في قسمك',
              'أن الموظف ' || v_emp_tri_name || ' ، ليس لديه بصمة للشفت الصباحي ليوم ' || v_date_str || ' ، وتم إشعاره باعتباره متغيباً وأبلغ بضرورة تقديم استيضاح خلال 24 ساعة تنتهي عند 10:30 ' || v_deadline_phrase,
              false, jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', 'morning_total_absence_supervisor',
                'record_date', p_date::text, 'employee_id', v_emp.id, 'employee_name', v_emp_tri_name));
            v_notifications_sent := v_notifications_sent + 1;
          end if;
        end loop;
      else
        v_first_punch := v_punches_arr[1];
        v_last_punch := v_punches_arr[v_count];
        v_first_time := ((v_first_punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
        v_last_time := ((v_last_punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;

        if date_trunc('minute', p_date + v_first_time)::time <= (v_on_time_limit + case when v_has_shift_start_tl then interval '5 minutes' else interval '0 minutes' end)::time then
          v_on_time_count := v_on_time_count + 1;
        else
          v_delayed_count := v_delayed_count + 1;
          v_eval_type := case when v_has_shift_start_tl then 'time_leave_late_return' else 'morning_delay' end;
          v_delay_mins := greatest(1, floor(extract(epoch from (v_first_time - v_on_time_limit)) / 60)::int);
          v_notif_content := 'لديك تأخير بمقدار (' || v_delay_mins || ' دقيقة) ' ||
            case when v_has_shift_start_tl then 'عن العودة من الإجازة الزمنية ليوم ' else 'في بداية الدوام ليوم ' end ||
            v_date_str || '، وسيصلك استيضاح من الإدارة، يرجى الإجابة عليه بأسرع وقت.';

          if not exists (
            select 1 from public.system_notifications
            where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
          ) then
            insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
            values (v_emp.id, case when v_has_shift_start_tl then 'attendance_time_leave_late_return' else 'attendance_morning_delay' end,
              case when v_has_shift_start_tl then 'تبليغ استيضاح: تأخير عودة من الزمنية' else 'تبليغ استيضاح: تأخير في بداية الدوام' end,
              v_notif_content, false,
              jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'delay_minutes', v_delay_mins));
            v_notifications_sent := v_notifications_sent + 1;
          end if;
        end if;

        if v_count = 1 then
          v_virtual_iso := ((p_date::timestamp + v_m_end) at time zone 'Asia/Baghdad');
          v_virtual_tag := '(خروج نهائي افتراضي ' || to_char(v_m_end, 'HH24:MI') || ')';
          update public.attendance_records
          set check_out = v_virtual_iso,
              check_out_is_virtual = true,
              check_out_virtual_reason = 'خروج افتراضي بنهاية الدوام الصباحي',
              notes = case
                when notes is null or notes = '' then v_virtual_tag
                when notes like '%خروج نهائي افتراضي%' then notes
                else notes || ' | ' || v_virtual_tag
              end
          where id = v_att.id;
        elsif v_count >= 2 then
          if v_last_time < v_early_leave_limit then
            v_early_leave_count := v_early_leave_count + 1;
            v_eval_type := 'morning_early_leave';
            v_early_mins := greatest(1, floor(extract(epoch from (v_early_leave_limit - v_last_time)) / 60)::int);
            v_notif_content := 'لديك مغادرة مبكرة بمقدار (' || v_early_mins || ' دقيقة) في نهاية الدوام ليوم ' ||
              v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';

            if not exists (
              select 1 from public.system_notifications
              where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
            ) then
              insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
              values (v_emp.id, 'attendance_morning_early_leave', 'تبليغ استيضاح: مغادرة مبكرة قبل نهاية الدوام', v_notif_content, false,
                jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'early_minutes', v_early_mins));
              v_notifications_sent := v_notifications_sent + 1;
            end if;
          end if;
        end if;

        if v_count >= 3 then
          select * into v_time_leave
          from public.leave_requests
          where user_id = v_emp.id and status = 'approved'
            and p_date between start_date and coalesce(end_date, start_date)
            and leave_type in ('time_off', 'time_leave')
            and coalesce(time_off_subtype, 'mid_shift') = 'mid_shift'
            and leave_start_time is not null and leave_end_time is not null
          limit 1;

          if v_time_leave.id is not null then
            v_tl_end := v_time_leave.leave_end_time::time;
            declare
              v_mid_ret time := ((v_punches_arr[3]->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
              v_ret_late_mins int;
            begin
              if v_mid_ret > v_tl_end + interval '5 minutes' and v_mid_ret < v_early_leave_limit then
                v_ret_late_mins := floor(extract(epoch from (v_mid_ret - v_tl_end)) / 60)::int;
                if v_ret_late_mins > 0 then
                  v_eval_type := 'time_leave_late_return';
                  v_notif_content := 'لديك عودة متأخرة بعد الزمنية بمقدار (' || v_ret_late_mins || ' دقيقة) ليوم ' ||
                    v_date_str || '، وسيصلك استيضاح من الإدارة، يرجى الإجابة عليه بأسرع وقت.';

                  if not exists (
                    select 1 from public.system_notifications
                    where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
                  ) then
                    insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
                    values (v_emp.id, 'attendance_time_leave_late_return', 'تبليغ استيضاح: تأخر في العودة من الإجازة الزمنية', v_notif_content, false,
                      jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'late_minutes', v_ret_late_mins));
                    v_notifications_sent := v_notifications_sent + 1;
                  end if;
                end if;
              end if;
            end;
          end if;
        end if;
      end if;

    exception when others then
      raise warning 'فشل تقييم موظف % ليوم %: %', v_emp.id, p_date, sqlerrm;
    end;
  end loop;

  return jsonb_build_object(
    'success', true,
    'date', p_date,
    'next_work_date', v_next_work_date,
    'deadline_phrase', v_deadline_phrase,
    'total_evaluated', v_total_evaluated,
    'on_time', v_on_time_count,
    'delayed', v_delayed_count,
    'early_leave', v_early_leave_count,
    'absent', v_absent_count,
    'notifications_sent', v_notifications_sent
  );
end;
$function$;

notify pgrst, 'reload schema';
commit;

-- D271 / BE-LEV-02 — الطبقة L3 + المشغّل الذري للطبقات L2/L4/L5
-- 1) جدول attendance_inquiries + RLS صارمة + فهرس منع التكرار
-- 2) tof_find_inquiry_admin + tof_create_inquiry_draft
-- 3) tof_inquiry_send / tof_inquiry_answer / tof_inquiry_ack / tof_escalate_overdue + pg_cron
-- 4) tof_on_punch_trigger (التقليص الذري للصباحي والخاص: بداية/نهاية/وسط + تحويل نهاية→وسط)
begin;
set local lock_timeout = '3s';

-- ── 1. جدول الاستيضاحات العام ──────────────────────────────────────────────
create table if not exists public.attendance_inquiries (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.profiles(id) on delete cascade,
  governorate text not null default 'karbala',
  record_date date not null,
  source text not null check (source in ('time_off_late_return', 'time_off_early_exit', 'morning_late', 'morning_early_leave', 'morning_absence')),
  source_request_id uuid references public.leave_requests(id) on delete set null,
  planned_start time,
  planned_end time,
  actual_time time,
  violation_minutes int,
  reason_text text not null,
  admin_recipient_id uuid references public.profiles(id) on delete set null,
  issued_by uuid references public.profiles(id) on delete set null,
  issued_at timestamptz,
  deadline_at timestamptz,
  response_text text check (response_text is null or char_length(btrim(response_text)) between 1 and 256),
  responded_at timestamptz,
  admin_ack_by uuid references public.profiles(id) on delete set null,
  admin_ack_at timestamptz,
  biometric_ack_by uuid references public.profiles(id) on delete set null,
  biometric_ack_at timestamptz,
  escalated_at timestamptz,
  status text not null default 'draft' check (status in ('draft', 'sent', 'answered', 'closed', 'escalated', 'canceled')),
  created_at timestamptz not null default now()
);

create unique index if not exists attendance_inquiries_active_uidx
  on public.attendance_inquiries(employee_id, record_date, source, coalesce(source_request_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status <> 'canceled';

create index if not exists attendance_inquiries_deadline_idx
  on public.attendance_inquiries(deadline_at)
  where status = 'sent' and responded_at is null and escalated_at is null;

alter table public.attendance_inquiries enable row level security;

drop policy if exists "attendance_inquiries_select_policy" on public.attendance_inquiries;
create policy "attendance_inquiries_select_policy" on public.attendance_inquiries
  for select to authenticated
  using (
    employee_id = auth.uid()
    or admin_recipient_id = auth.uid()
    or issued_by = auth.uid()
    or (
      public.get_my_admin_role() in ('developer', 'general', 'biometric', 'attendance_supervisor', 'hr', 'hr_supervisor', 'it_supervisor')
      and (
        public.get_my_admin_role() in ('developer', 'it_supervisor')
        or coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim((select p.governorate from public.profiles p where p.id = auth.uid())), ''), 'karbala')
      )
    )
  );

-- ── 2. إيجاد إداري التشكيل (مستلم الاستيضاحات) ───────────────────────────────
create or replace function public.tof_find_inquiry_admin(p_uid uuid)
returns uuid
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  with recursive p as (
    select pr.department_id as dept_id, coalesce(nullif(btrim(pr.governorate), ''), 'karbala') as gov
    from public.profiles pr where pr.id = p_uid
  ),
  up as (
    select d.id, d.parent_id, d.inquiry_recipient_id, p.gov, 1 as depth, array[d.id] as seen
    from p
    join public.departments d on d.id = p.dept_id
     and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = p.gov
    union all
    select pd.id, pd.parent_id, pd.inquiry_recipient_id, up.gov, up.depth + 1, up.seen || pd.id
    from up
    join public.departments pd on pd.id = up.parent_id
     and coalesce(nullif(btrim(pd.governorate), ''), 'karbala') = up.gov
    where not pd.id = any(up.seen)
  )
  select adm.id
  from up
  join public.profiles adm on adm.id = up.inquiry_recipient_id
  where up.inquiry_recipient_id is not null
    and coalesce(nullif(btrim(adm.governorate), ''), 'karbala') = up.gov
    and adm.is_retired is not true
    and coalesce(adm.administrative_status, '') = ''
    and adm.role not in ('visitor', 'kiosk')
  order by up.depth asc
  limit 1;
$$;
revoke all on function public.tof_find_inquiry_admin(uuid) from public, anon, authenticated;

-- ── 3. إنشاء مسودة استيضاح وإرسال تنبيه الإداري ─────────────────────────────
create or replace function public.tof_create_inquiry_draft(
  p_emp_id uuid,
  p_date date,
  p_source text,
  p_req_id uuid,
  p_planned_start time,
  p_planned_end time,
  p_actual_time time,
  p_violation_mins int,
  p_reason_text text
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_gov text;
  v_emp_name text;
  v_admin_id uuid;
  v_inq_id uuid;
  v_total_mins int;
  v_total_txt text;
  v_msg text;
  v_app record;
  v_bio record;
begin
  if p_emp_id is null or public.tof_is_director(p_emp_id) then
    return null;
  end if;

  select full_name, coalesce(nullif(btrim(governorate), ''), 'karbala')
    into v_emp_name, v_gov
  from public.profiles where id = p_emp_id;
  if not found then return null; end if;

  v_admin_id := public.tof_find_inquiry_admin(p_emp_id);

  insert into public.attendance_inquiries (
    employee_id, governorate, record_date, source, source_request_id,
    planned_start, planned_end, actual_time, violation_minutes, reason_text,
    admin_recipient_id, status
  )
  values (
    p_emp_id, v_gov, p_date, p_source, p_req_id,
    p_planned_start, p_planned_end, p_actual_time, greatest(1, coalesce(p_violation_mins, 1)),
    p_reason_text, v_admin_id, 'draft'
  )
  on conflict (employee_id, record_date, source, coalesce(source_request_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status <> 'canceled'
  do nothing
  returning id into v_inq_id;

  if v_inq_id is null then
    return null;
  end if;

  v_total_mins := case when p_planned_start is not null and p_planned_end is not null
    then greatest(1, floor(extract(epoch from (p_planned_end - p_planned_start)) / 60)::int)
    else coalesce(p_violation_mins, 0) end;
  v_total_txt := v_total_mins::text || ' دقيقة';

  v_msg := format('يرجى تقديم استيضاح للموظف (%s) بسبب %s (%s) في يوم %s من الساعة %s إلى الساعة %s',
    coalesce(v_emp_name, 'موظف'),
    p_reason_text,
    v_total_txt,
    p_date::text,
    coalesce(to_char(p_planned_start, 'HH24:MI'), '--:--'),
    coalesce(to_char(p_planned_end, 'HH24:MI'), '--:--'));

  if v_admin_id is not null then
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_admin_id, p_emp_id, 'tof_inquiry_draft',
      'مسودة استيضاح — مخالفة إجازة زمنية',
      v_msg,
      false,
      jsonb_build_object(
        'inquiry_id', v_inq_id, 'role', 'admin', 'employee_id', p_emp_id,
        'employee_name', v_emp_name, 'record_date', p_date::text,
        'source', p_source, 'status', 'draft'
      ),
      now()
    );
  else
    -- G11: عدم تعيين مستلم استيضاحات للتشكيل ← توجيه لمدير القسم + مشرف البصمة
    select * into v_app from public.tof_resolve_approvers(p_emp_id) limit 1;
    if v_app.lead_id is not null then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (
        v_app.lead_id, p_emp_id, 'tof_inquiry_draft',
        'استيضاح معلق (لا يوجد إداري معيّن للتشكيل)',
        v_msg, false,
        jsonb_build_object('inquiry_id', v_inq_id, 'role', 'admin', 'employee_id', p_emp_id,
          'employee_name', v_emp_name, 'record_date', p_date::text, 'source', p_source, 'missing_admin', true),
        now()
      );
    end if;
    for v_bio in
      select id from public.profiles
      where coalesce(nullif(btrim(governorate), ''), 'karbala') = v_gov
        and admin_role in ('biometric', 'attendance_supervisor')
        and is_retired is not true
    loop
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (
        v_bio.id, p_emp_id, 'tof_inquiry_escalated',
        'تنبيه: استيضاح بدون إداري معيّن للتشكيل',
        v_msg, false,
        jsonb_build_object('inquiry_id', v_inq_id, 'role', 'biometric', 'employee_id', p_emp_id,
          'employee_name', v_emp_name, 'record_date', p_date::text, 'source', p_source, 'missing_admin', true),
        now()
      );
    end loop;
  end if;

  return v_inq_id;
end;
$$;
revoke all on function public.tof_create_inquiry_draft(uuid, date, text, uuid, time, time, time, int, text) from public, anon, authenticated;

-- ── 4. إرسال الاستيضاح من الإداري إلى الموظف ────────────────────────────────
create or replace function public.tof_inquiry_send(p_inquiry_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_caller_gov text;
  v_caller_role text;
  v_app record;
  v_deadline timestamptz := now() + interval '24 hours';
  v_emp_msg text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), coalesce(admin_role, '')
    into v_caller_gov, v_caller_role
  from public.profiles where id = v_uid;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala') <> v_caller_gov
     and v_caller_role <> 'developer' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_inq.admin_recipient_id is not null and v_inq.admin_recipient_id <> v_uid
     and v_caller_role not in ('developer', 'general') then
    return jsonb_build_object('success', false, 'message', 'فقط إداري التشكيل المعيّن يملك إرسال هذا الاستيضاح');
  end if;

  if v_inq.admin_recipient_id is null and v_caller_role not in ('developer', 'general') then
    select * into v_app from public.tof_resolve_approvers(v_inq.employee_id) limit 1;
    if v_uid is distinct from v_app.lead_id and v_uid is distinct from v_app.alternate_id then
      return jsonb_build_object('success', false, 'message', 'غير مصرح لك بإرسال هذا الاستيضاح');
    end if;
  end if;

  if v_inq.status <> 'draft' then
    return jsonb_build_object('success', false, 'message', 'تم إرسال هذا الاستيضاح مسبقاً');
  end if;

  update public.attendance_inquiries
  set status = 'sent',
      issued_by = v_uid,
      issued_at = now(),
      deadline_at = v_deadline
  where id = p_inquiry_id;

  update public.system_notifications
  set is_read = true
  where type = 'tof_inquiry_draft'
    and metadata->>'inquiry_id' = p_inquiry_id::text
    and is_read = false;

  v_emp_msg := format('بسبب %s في يوم %s، يرجى ذكر السبب وإرساله خلال 24 ساعة.',
    v_inq.reason_text, v_inq.record_date::text);

  insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  values (
    v_inq.employee_id, v_uid, 'tof_inquiry_request',
    'استيضاح إداري — يرجى الرد خلال 24 ساعة',
    v_emp_msg, false,
    jsonb_build_object(
      'inquiry_id', p_inquiry_id, 'role', 'employee',
      'deadline_at', v_deadline, 'max_length', 256,
      'record_date', v_inq.record_date::text, 'source', v_inq.source
    ),
    now()
  );

  return jsonb_build_object('success', true, 'deadline_at', v_deadline);
end;
$$;
revoke all on function public.tof_inquiry_send(uuid) from public, anon;
grant execute on function public.tof_inquiry_send(uuid) to authenticated;

-- ── 5. رد الموظف على الاستيضاح (إلزامي 1..256 حرفاً) ─────────────────────────
create or replace function public.tof_inquiry_answer(p_inquiry_id uuid, p_response text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_clean text := btrim(coalesce(p_response, ''));
  v_emp_name text;
  v_gov text;
  v_admin_target uuid;
  v_bio record;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if char_length(v_clean) < 1 then
    return jsonb_build_object('success', false, 'message', 'يرجى كتابة السبب، لا يمكن إرسال رد فارغ');
  end if;
  if char_length(v_clean) > 256 then
    return jsonb_build_object('success', false, 'message', 'الحد الأقصى للإجابة هو 256 حرفاً');
  end if;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found or v_inq.employee_id <> v_uid then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if v_inq.status not in ('sent', 'escalated') then
    return jsonb_build_object('success', false, 'message', 'تمت الإجابة على هذا الاستيضاح مسبقاً');
  end if;

  update public.attendance_inquiries
  set response_text = v_clean,
      responded_at = now(),
      status = 'answered'
  where id = p_inquiry_id;

  update public.system_notifications
  set is_read = true
  where recipient_id = v_uid
    and type = 'tof_inquiry_request'
    and metadata->>'inquiry_id' = p_inquiry_id::text
    and is_read = false;

  select full_name, coalesce(nullif(btrim(governorate), ''), 'karbala')
    into v_emp_name, v_gov
  from public.profiles where id = v_uid;

  v_admin_target := coalesce(v_inq.issued_by, v_inq.admin_recipient_id);
  if v_admin_target is not null then
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_admin_target, v_uid, 'tof_inquiry_response_admin',
      'رد الموظف على الاستيضاح',
      format('أجاب الموظف (%s) عن استيضاح %s بتاريخ %s: "%s"',
        coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text, v_clean),
      false,
      jsonb_build_object('inquiry_id', p_inquiry_id, 'role', 'admin', 'employee_id', v_uid,
        'employee_name', v_emp_name, 'response_text', v_clean, 'record_date', v_inq.record_date::text),
      now()
    );
  end if;

  for v_bio in
    select id from public.profiles
    where coalesce(nullif(btrim(governorate), ''), 'karbala') = v_gov
      and admin_role in ('biometric', 'attendance_supervisor')
      and is_retired is not true
  loop
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_bio.id, v_uid, 'tof_inquiry_response_biometric',
      'نسخة مشرف البصمة — رد استيضاح',
      format('رد الموظف (%s) على استيضاح %s بتاريخ %s: "%s"',
        coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text, v_clean),
      false,
      jsonb_build_object('inquiry_id', p_inquiry_id, 'role', 'biometric', 'employee_id', v_uid,
        'employee_name', v_emp_name, 'response_text', v_clean, 'record_date', v_inq.record_date::text),
      now()
    );
  end loop;

  return jsonb_build_object('success', true);
end;
$$;
revoke all on function public.tof_inquiry_answer(uuid, text) from public, anon;
grant execute on function public.tof_inquiry_answer(uuid, text) to authenticated;

-- ── 6. تأشير وحفظ الرد (الإداري: اطلعت / مشرف البصمة: تم تأشيره) ─────────────
create or replace function public.tof_inquiry_ack(p_inquiry_id uuid, p_role text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_caller_gov text;
  v_caller_role text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_role not in ('admin', 'biometric') then
    return jsonb_build_object('success', false, 'message', 'دور غير صالح');
  end if;

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), coalesce(admin_role, '')
    into v_caller_gov, v_caller_role
  from public.profiles where id = v_uid;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if p_role = 'admin' then
    if v_uid is distinct from v_inq.issued_by and v_uid is distinct from v_inq.admin_recipient_id
       and v_caller_role not in ('developer', 'general') then
      raise exception 'Forbidden' using errcode = '42501';
    end if;
    update public.attendance_inquiries
    set admin_ack_by = v_uid,
        admin_ack_at = coalesce(admin_ack_at, now()),
        status = case when biometric_ack_at is not null then 'closed' else status end
    where id = p_inquiry_id;

    update public.system_notifications
    set is_read = true
    where type = 'tof_inquiry_response_admin'
      and metadata->>'inquiry_id' = p_inquiry_id::text
      and is_read = false;
  else
    if v_caller_role not in ('biometric', 'attendance_supervisor', 'general', 'developer')
       or (v_caller_role <> 'developer' and coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala') <> v_caller_gov) then
      raise exception 'Forbidden' using errcode = '42501';
    end if;
    update public.attendance_inquiries
    set biometric_ack_by = v_uid,
        biometric_ack_at = coalesce(biometric_ack_at, now()),
        status = case when admin_ack_at is not null then 'closed' else status end
    where id = p_inquiry_id;

    update public.system_notifications
    set is_read = true
    where type = 'tof_inquiry_response_biometric'
      and metadata->>'inquiry_id' = p_inquiry_id::text
      and is_read = false;
  end if;

  return jsonb_build_object('success', true);
end;
$$;
revoke all on function public.tof_inquiry_ack(uuid, text) from public, anon;
grant execute on function public.tof_inquiry_ack(uuid, text) to authenticated;

-- ── 7. التصعيد التلقائي بعد 24 ساعة بلا رد ───────────────────────────────────
create or replace function public.tof_escalate_overdue()
returns int
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_inq record;
  v_emp_name text;
  v_app record;
  v_bio record;
  v_msg text;
  v_count int := 0;
begin
  for v_inq in
    select * from public.attendance_inquiries
    where status = 'sent'
      and responded_at is null
      and escalated_at is null
      and deadline_at is not null
      and deadline_at <= now()
    for update skip locked
  loop
    select full_name into v_emp_name from public.profiles where id = v_inq.employee_id;
    update public.attendance_inquiries
    set status = 'escalated',
        escalated_at = now()
    where id = v_inq.id;

    v_msg := format('الموظف (%s) لم يلتزم بالرد على الاستيضاح الخاص بـ %s بتاريخ %s.',
      coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text);

    select * into v_app from public.tof_resolve_approvers(v_inq.employee_id) limit 1;
    if v_app.lead_id is not null then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_app.lead_id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'manager', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end if;
    if v_app.alternate_id is not null and v_app.alternate_id is distinct from v_app.lead_id then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_app.alternate_id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'manager', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end if;

    for v_bio in
      select id from public.profiles
      where coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala')
        and admin_role in ('biometric', 'attendance_supervisor')
        and is_retired is not true
    loop
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_bio.id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'biometric', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end loop;

    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.tof_escalate_overdue() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if not exists (select 1 from cron.job where jobname = 'tof_escalate_overdue_hourly') then
      perform cron.schedule('tof_escalate_overdue_hourly', '7 * * * *', 'SELECT public.tof_escalate_overdue();');
    end if;
  end if;
exception when others then null;
end $$;

-- ── 8. المشغل الذري عند البصمة: التقليص + التحويل (نهاية→وسط) + فتح الاستيضاح ──
create or replace function public.tof_on_punch_trigger()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_gov text;
  v_ws_id uuid;
  v_ws_type text;
  v_ws_name text;
  v_punches timestamptz[] := '{}';
  v_p record;
  v_prev timestamptz;
  v_curr timestamptz;
  v_idx int;
  v_last_ts timestamptz;
  v_day date;
  v_punch_time time;
  v_req public.leave_requests%rowtype;
  v_new_mins int;
  v_late_mins int;
  v_early_mins int;
  v_note_tag text;
  v_cleaned_notes text;
  v_has_active boolean;
begin
  if new.employee_id is null then return new; end if;
  if public.tof_is_director(new.employee_id) then return new; end if;

  v_day := coalesce((new.check_in at time zone 'Asia/Baghdad')::date, (new.created_at at time zone 'Asia/Baghdad')::date);
  if v_day is null then return new; end if;

  -- فحص سريع قبل قراءة الجدول لتقليل الكلفة
  select exists (
    select 1 from public.leave_requests lr
    where lr.user_id = new.employee_id
      and lr.leave_type = 'time_off'
      and lr.start_date = v_day
      and lr.status in ('approved', 'pending')
      and coalesce(lr.cancellation_status, '') <> 'approved'
      and lr.leave_start_time is not null
      and lr.leave_end_time is not null
  ) into v_has_active;
  if not v_has_active then return new; end if;

  select coalesce(nullif(btrim(p.governorate), ''), 'karbala'), p.work_schedule_id
    into v_gov, v_ws_id
  from public.profiles p where p.id = new.employee_id;

  if v_ws_id is not null then
    select type, name into v_ws_type, v_ws_name from public.work_schedules where id = v_ws_id;
    if found and (v_ws_type = 'roster' or coalesce(v_ws_name, '') ~ 'مناوب|خفر') then
      return new;
    end if;
  end if;

  -- تجميع البصمات الحقيقية بمهلة 180 ثانية
  if new.raw_punches is not null and jsonb_array_length(new.raw_punches) > 0 then
    for v_p in
      select (elem->>'time')::timestamptz as pt
      from jsonb_array_elements(new.raw_punches) as elem
      where coalesce((elem->>'is_virtual')::boolean, false) = false
        and coalesce(elem->>'notes', '') not like '%افتراضي%'
        and ((elem->>'time')::timestamptz at time zone 'Asia/Baghdad')::date = v_day
      order by (elem->>'time')::timestamptz asc
    loop
      v_curr := v_p.pt;
      if v_prev is null or extract(epoch from (v_curr - v_prev)) > 180 then
        v_punches := array_append(v_punches, v_curr);
        v_prev := v_curr;
      end if;
    end loop;
  elsif new.check_in is not null then
    v_punches := array[new.check_in];
  end if;

  v_idx := coalesce(array_length(v_punches, 1), 0);
  if v_idx = 0 then return new; end if;

  v_last_ts := v_punches[v_idx];
  v_punch_time := date_trunc('minute', (v_last_ts at time zone 'Asia/Baghdad')::time)::time;

  perform set_config('app.trusted_leave_rpc', 'true', true);

  for v_req in
    select * from public.leave_requests
    where user_id = new.employee_id
      and leave_type = 'time_off'
      and start_date = v_day
      and status in ('approved', 'pending')
      and coalesce(cancellation_status, '') <> 'approved'
      and leave_start_time is not null
      and leave_end_time is not null
    order by leave_start_time asc
    for update
  loop
    -- A) بداية الدوام (shift_start) عند البصمة الأولى
    if v_req.time_off_subtype = 'shift_start' and v_idx = 1 then
      if v_punch_time <= v_req.leave_start_time then
        update public.leave_requests
        set status = 'canceled', cancellation_status = 'approved', time_duration_minutes = 0,
            cancellation_reason = 'تثبيت الحضور قبل بداية الإجازة الزمنية'
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'cancel_before_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, 0, v_last_ts)
        on conflict do nothing;

      elsif v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
        update public.leave_requests
        set leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_end', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
        on conflict do nothing;

      elsif v_punch_time > (v_req.leave_end_time + interval '5 minutes')::time and v_req.status = 'approved' then
        v_late_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_end_time)) / 60)::int);
        v_note_tag := format('تأخير عودة من الزمنية (%s دقيقة)', v_late_mins);
        v_cleaned_notes := coalesce(new.notes, '');
        if v_cleaned_notes not like '%تأخير عودة من الزمنية%' then
          v_cleaned_notes := nullif(btrim(v_cleaned_notes || ' | ' || v_note_tag, ' |'), '');
          update public.attendance_records set notes = v_cleaned_notes, status = 'late' where id = new.id;
        end if;
        perform public.tof_create_inquiry_draft(
          new.employee_id, v_day, 'time_off_late_return', v_req.id,
          v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_late_mins,
          'العودة المتأخرة من الزمنية'
        );
      end if;

    -- B) نهاية الدوام (shift_end)
    elsif v_req.time_off_subtype = 'shift_end' then
      if v_idx = 2 then
        if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
          v_new_mins := greatest(1, floor(extract(epoch from (v_req.leave_end_time - v_punch_time)) / 60)::int);
          update public.leave_requests
          set leave_start_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_punch_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;

        elsif v_punch_time < (v_req.leave_start_time - interval '5 minutes')::time and v_req.status = 'approved' then
          v_early_mins := greatest(1, floor(extract(epoch from (v_req.leave_start_time - v_punch_time)) / 60)::int);
          v_note_tag := format('خروج مبكر قبل الزمنية (%s دقيقة)', v_early_mins);
          if coalesce(new.notes, '') not like '%خروج مبكر قبل الزمنية%' then
            update public.attendance_records
            set notes = nullif(btrim(coalesce(notes, '') || ' | ' || v_note_tag, ' |'), '')
            where id = new.id;
          end if;
          perform public.tof_create_inquiry_draft(
            new.employee_id, v_day, 'time_off_early_exit', v_req.id,
            v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_early_mins,
            'الخروج المبكر قبل موعد الإجازة الزمنية'
          );
        end if;
      elsif v_idx >= 3 and v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
        update public.leave_requests
        set time_off_subtype = 'mid_shift', leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'convert_end_to_mid', 'shift_end', 'mid_shift', v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
        on conflict do nothing;
      end if;

    -- C) وسط الدوام (mid_shift)
    elsif v_req.time_off_subtype = 'mid_shift' then
      if v_idx = 2 then
        if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
          v_new_mins := greatest(1, floor(extract(epoch from (v_req.leave_end_time - v_punch_time)) / 60)::int);
          update public.leave_requests
          set leave_start_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_punch_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;

        elsif v_punch_time < (v_req.leave_start_time - interval '5 minutes')::time and v_req.status = 'approved' then
          v_early_mins := greatest(1, floor(extract(epoch from (v_req.leave_start_time - v_punch_time)) / 60)::int);
          v_note_tag := format('خروج مبكر قبل الزمنية (%s دقيقة)', v_early_mins);
          if coalesce(new.notes, '') not like '%خروج مبكر قبل الزمنية%' then
            update public.attendance_records
            set notes = nullif(btrim(coalesce(notes, '') || ' | ' || v_note_tag, ' |'), '')
            where id = new.id;
          end if;
          perform public.tof_create_inquiry_draft(
            new.employee_id, v_day, 'time_off_early_exit', v_req.id,
            v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_early_mins,
            'الخروج المبكر قبل موعد الإجازة الزمنية'
          );
        end if;
      elsif v_idx = 3 then
        if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
          v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
          update public.leave_requests
          set leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_end', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;

        elsif v_punch_time > (v_req.leave_end_time + interval '5 minutes')::time and v_req.status = 'approved' then
          v_late_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_end_time)) / 60)::int);
          v_note_tag := format('تأخير عودة من الزمنية (%s دقيقة)', v_late_mins);
          if coalesce(new.notes, '') not like '%تأخير عودة من الزمنية%' then
            update public.attendance_records
            set notes = nullif(btrim(coalesce(notes, '') || ' | ' || v_note_tag, ' |'), '')
            where id = new.id;
          end if;
          perform public.tof_create_inquiry_draft(
            new.employee_id, v_day, 'time_off_late_return', v_req.id,
            v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_late_mins,
            'العودة المتأخرة من الزمنية'
          );
        end if;
      end if;
    end if;
  end loop;

  return new;
end;
$$;
revoke all on function public.tof_on_punch_trigger() from public, anon, authenticated;

drop trigger if exists zz_tof_on_punch on public.attendance_records;
create trigger zz_tof_on_punch
  after insert or update of check_in, check_out, time_leave_out, time_leave_return, raw_punches
  on public.attendance_records
  for each row execute function public.tof_on_punch_trigger();

notify pgrst, 'reload schema';
commit;

-- D271-R1 / BE-LEV-02 — حزمة التصحيح والتعزيز الشاملة (قرار المايسترو المعدّل بتوجيهات المالك)
-- 1) الصفة الجديدة 'director' لمدير المديرية حصراً (get_my_admin_role + tof_is_director + ترقية مدير مديرية كربلاء + السياسات والدوال الحساسة)
-- 2) إصلاح tof_resolve_approvers لمعاون مدير المديرية (بصرف النظر عن profiles.department_id)
-- 3) المحاكمة على مرحلتين: تأجيل الاستيضاحات لما بعد منتصف الليل + حماية D222 لبصمات التواجد الوسطى
-- 4) مهلة 24 ساعة تبدأ من 10:30 صباح يوم العمل التالي للمخالفة (tof_calc_inquiry_window)
-- 5) الأثر الرجعي ينظف الملاحظات ويحفظ سجل الاستيضاح وتاريخه دون حذفه (resolved_by_leave_id)
-- 6) عزل المحافظات التام + AAL2 في tof_inquiry_send و tof_inquiry_ack
begin;
set local lock_timeout = '3s';

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. الصفة الجديدة 'director' لمدير المديرية حصراً
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.get_my_admin_role()
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select case
    when admin_role = 'it_supervisor' then 'developer'
    when admin_role = 'director' then 'general'
    else admin_role
  end
  from public.profiles where id = auth.uid();
$function$;

create or replace function public.tof_is_director(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select case when p_uid is null then false else exists (
    select 1 from public.profiles p
    where p.id = p_uid and coalesce(p.admin_role, '') = 'director'
  ) end;
$$;
revoke all on function public.tof_is_director(uuid) from public, anon, authenticated;

-- ترقية مدير مديرية كربلاء الفعلي فقط إلى 'director' (دون المعاون ولا بابل)
update public.profiles p
set admin_role = 'director', role = 'admin'
from public.departments d
where d.manager_id = p.id
  and btrim(d.name::text) = 'مدير المديرية'
  and coalesce(nullif(btrim(d.governorate), ''), 'karbala')
    = coalesce(nullif(btrim(p.governorate), ''), 'karbala')
  and coalesce(p.admin_role, '') is distinct from 'director';

-- تحديث supervision_reason لدعم 'director'
create or replace function public.supervision_reason(emp uuid)
returns text
language sql
stable
security definer
set search_path to 'pg_catalog'
as $function$
  select coalesce(
    case p.admin_role
      when 'developer' then 'مطوّر النظام'
      when 'hr' then 'إشراف إدارة الموظفين'
      when 'director' then 'مدير المديرية'
      when 'general' then 'الإشراف العام'
      when 'finance' then 'إشراف المالية'
      when 'biometric' then 'إشراف البصمة'
      when 'media' then 'إشراف الإعلام'
      when 'capacities' then 'إشراف السعات'
      when 'it_supervisor' then 'إشراف تقنية المعلومات'
    end,
    case when p.role = 'admin' or nullif(trim(p.admin_role), '') is not null then 'إشراف التطبيق' end,
    case when p.is_training_supervisor then 'إشراف التدريب'
         when p.has_kiosk_access then 'إشراف البصمة البايومترية' end
  )
  from public.profiles p where p.id = emp and p.role in ('admin', 'user');
$function$;

-- تحديث protect_profile_privileged_columns لدعم 'director'
create or replace function public.protect_profile_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_actor_id uuid := auth.uid();
    v_actor_base_role text;
    v_actor_role text;
    v_actor_gov text;
    v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
    v_trusted_schedule_rpc boolean := (coalesce(current_setting('app.trusted_schedule_rpc', true), '') = 'true');
    v_trusted_password_rpc boolean := (coalesce(current_setting('app.trusted_password_rpc', true), '') = 'true');
begin
    if tg_op = 'UPDATE' and public.is_attendance_exempt(old.administrative_status,
         old.admin_status_detachment_date, (now() at time zone 'Asia/Baghdad')::date)
       and (new.administrative_status is distinct from old.administrative_status or
            new.admin_status_detachment_date is distinct from old.admin_status_detachment_date)
       and not (new.administrative_status is not distinct from 'deceased'
         and old.administrative_status <> 'deceased' and new.admin_status_detachment_date is not null
         and new.admin_status_detachment_date <= (now() at time zone 'Asia/Baghdad')::date)
       and not (new.administrative_status = old.administrative_status is true
         and old.admin_status_detachment_date is null and new.admin_status_detachment_date is not null
         and new.admin_status_detachment_date <= (now() at time zone 'Asia/Baghdad')::date)
    then
      if old.administrative_status = 'deceased' or new.administrative_status is not null
         or new.admin_status_detachment_date is not null or new.admin_status_entity is not null
         or new.admin_status_order_number is not null or new.admin_status_order_date is not null
         or not exists (
           select from public.hr_movement_requests r where r.user_id = old.id
             and r.reason_type = 'admin_resumption' and r.status = 'approved_for_print'
             and r.finance_reviewer_id = v_actor_id and r.finance_reviewed_at = statement_timestamp()
             and r.effective_date = new.admin_status_return_date and r.governorate = old.governorate
         )
      then raise exception 'لا يمكن إنهاء الإعفاء أو تعديل بدايته إلا بمباشرة معتمدة' using errcode = '42501'; end if;
    elsif v_actor_id is not null and v_jwt_role <> 'service_role' and
        ((tg_op = 'INSERT' and new.administrative_status is not null) or
         (tg_op = 'UPDATE' and row(new.administrative_status, new.admin_status_detachment_date, new.admin_status_entity, new.admin_status_order_number, new.admin_status_order_date)
         is distinct from row(old.administrative_status, old.admin_status_detachment_date, old.admin_status_entity, old.admin_status_order_number, old.admin_status_order_date)))
        and not exists (select from public.profiles a where a.id = v_actor_id and a.role = 'admin'
          and (a.admin_role in ('developer', 'general', 'director', 'it_supervisor') or (a.admin_role = 'hr' and a.governorate = new.governorate)))
    then raise exception 'غير مصرح بتعديل الحالة الإدارية' using errcode = '42501'; end if;

    if v_actor_id is null or v_jwt_role = 'service_role' then
        return new;
    end if;

    if tg_op = 'UPDATE' and v_trusted_password_rpc and old.id = v_actor_id then
        if (
            new.role is not distinct from old.role
            and new.admin_role is not distinct from old.admin_role
            and new.governorate is not distinct from old.governorate
            and new.has_attendance_access is not distinct from old.has_attendance_access
            and new.has_kiosk_access is not distinct from old.has_kiosk_access
            and new.has_printer_access is not distinct from old.has_printer_access
            and new.is_printer_operator is not distinct from old.is_printer_operator
            and new.has_capacities_access is not distinct from old.has_capacities_access
            and new.can_access_promotion is not distinct from old.can_access_promotion
            and new.can_view_requests is not distinct from old.can_view_requests
            and new.is_promotion_lecturer is not distinct from old.is_promotion_lecturer
            and new.is_training_supervisor is not distinct from old.is_training_supervisor
            and new.job_number is not distinct from old.job_number
            and new.username is not distinct from old.username
            and new.email is not distinct from old.email
            and new.department_id is not distinct from old.department_id
            and new.work_schedule_id is not distinct from old.work_schedule_id
            and new.is_retired is not distinct from old.is_retired
            and new.primary_device_id is not distinct from old.primary_device_id
        ) then
            return new;
        end if;
    end if;

    select
        role,
        case when admin_role = 'it_supervisor' then 'developer'
             when admin_role = 'director' then 'general'
             else admin_role end,
        governorate
    into v_actor_base_role, v_actor_role, v_actor_gov
    from public.profiles
    where id = v_actor_id;

    if coalesce(v_actor_base_role, '') in ('kiosk', 'visitor') then
        raise exception 'Service accounts are not authorized to modify profiles' using errcode = '42501';
    end if;

    if tg_op = 'INSERT' then
        if v_actor_role not in ('developer', 'general', 'hr') then
            raise exception 'Unauthorized profile creation' using errcode = '42501';
        end if;
        if v_actor_role not in ('developer', 'general') and (new.role = 'admin' or new.admin_role is not null) then
            raise exception 'Unauthorized assignment of administrative role' using errcode = '42501';
        end if;
        return new;
    end if;

    if v_actor_role is null or v_actor_role not in ('developer', 'general', 'hr', 'biometric', 'hr_supervisor', 'attendance_supervisor') then
        if (
            new.role is not distinct from old.role
            and new.admin_role is not distinct from old.admin_role
            and new.governorate is not distinct from old.governorate
            and new.has_attendance_access is not distinct from old.has_attendance_access
            and new.has_kiosk_access is not distinct from old.has_kiosk_access
            and new.has_printer_access is not distinct from old.has_printer_access
            and new.is_printer_operator is not distinct from old.is_printer_operator
            and new.has_capacities_access is not distinct from old.has_capacities_access
            and new.can_access_promotion is not distinct from old.can_access_promotion
            and new.can_view_requests is not distinct from old.can_view_requests
            and new.is_promotion_lecturer is not distinct from old.is_promotion_lecturer
            and new.is_training_supervisor is not distinct from old.is_training_supervisor
            and new.job_number is not distinct from old.job_number
            and new.username is not distinct from old.username
            and new.email is not distinct from old.email
            and new.password is not distinct from old.password
            and new.password_hash is not distinct from old.password_hash
            and new.department_id is not distinct from old.department_id
            and new.is_retired is not distinct from old.is_retired
            and new.auth_revoked_at is not distinct from old.auth_revoked_at
            and not (new.primary_device_id is distinct from old.primary_device_id and old.primary_device_id is not null)
            and new.work_schedule_id is distinct from old.work_schedule_id
            and v_trusted_schedule_rpc
            and old.department_id is not null
            and public.is_department_supervisor(old.department_id)
        ) then
            return new;
        end if;

        if (
            new.role is distinct from old.role
            or new.admin_role is distinct from old.admin_role
            or new.governorate is distinct from old.governorate
            or new.has_attendance_access is distinct from old.has_attendance_access
            or new.has_kiosk_access is distinct from old.has_kiosk_access
            or new.has_printer_access is distinct from old.has_printer_access
            or new.is_printer_operator is distinct from old.is_printer_operator
            or new.has_capacities_access is distinct from old.has_capacities_access
            or new.can_access_promotion is distinct from old.can_access_promotion
            or new.can_view_requests is distinct from old.can_view_requests
            or new.is_promotion_lecturer is distinct from old.is_promotion_lecturer
            or new.is_training_supervisor is distinct from old.is_training_supervisor
            or new.job_number is distinct from old.job_number
            or new.username is distinct from old.username
            or new.email is distinct from old.email
            or new.password is distinct from old.password
            or new.password_hash is distinct from old.password_hash
            or new.department_id is distinct from old.department_id
            or new.work_schedule_id is distinct from old.work_schedule_id
            or new.is_retired is distinct from old.is_retired
            or new.auth_revoked_at is distinct from old.auth_revoked_at
            or (new.primary_device_id is distinct from old.primary_device_id and old.primary_device_id is not null)
        ) then
            raise exception 'Unauthorized modification of protected profile fields' using errcode = '42501';
        end if;
    elsif v_actor_role not in ('developer', 'general') then
        if (
            (new.admin_role is distinct from old.admin_role and new.admin_role is not null)
            or (new.role = 'admin' and old.role is distinct from 'admin')
            or (new.governorate is distinct from old.governorate)
            or (new.auth_revoked_at is distinct from old.auth_revoked_at)
        ) then
            raise exception 'Unauthorized elevation of administrative privileges or governorate' using errcode = '42501';
        end if;
        if v_actor_gov is not null and old.governorate is distinct from v_actor_gov then
            raise exception 'Cross-governorate profile modification is forbidden' using errcode = '42501';
        end if;
    end if;

    return new;
end;
$function$;

-- تحديث السياسات المباشرة الـ 17 لتشمل 'director' بجانب 'general'
do $$
declare
  v_pol record;
  v_roles text;
  v_qual text;
  v_chk text;
  v_sql text;
begin
  for v_pol in
    select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') like '%''general''%' or coalesce(with_check, '') like '%''general''%')
      and coalesce(qual, '') not like '%''director''%'
      and coalesce(with_check, '') not like '%''director''%'
      and coalesce(qual, '') not like '%get_my_admin_role%'
      and coalesce(with_check, '') not like '%get_my_admin_role%'
  loop
    select string_agg(quote_ident(r), ', ') into v_roles from unnest(v_pol.roles) as r;
    v_qual := v_pol.qual;
    v_chk  := v_pol.with_check;
    if v_qual is not null then
      v_qual := regexp_replace(v_qual, '=\s*''general''(::text)?', 'IN (''general'', ''director'')', 'g');
      if v_qual not like '%''director''%' then
        v_qual := replace(v_qual, '''general''', '''general'', ''director''');
      end if;
    end if;
    if v_chk is not null then
      v_chk := regexp_replace(v_chk, '=\s*''general''(::text)?', 'IN (''general'', ''director'')', 'g');
      if v_chk not like '%''director''%' then
        v_chk := replace(v_chk, '''general''', '''general'', ''director''');
      end if;
    end if;

    execute format('drop policy if exists %I on %I.%I', v_pol.policyname, v_pol.schemaname, v_pol.tablename);
    v_sql := format('create policy %I on %I.%I as %s for %s to %s',
      v_pol.policyname, v_pol.schemaname, v_pol.tablename,
      lower(v_pol.permissive), v_pol.cmd, coalesce(v_roles, 'public'));
    if v_qual is not null then
      v_sql := v_sql || ' using (' || v_qual || ')';
    end if;
    if v_chk is not null then
      v_sql := v_sql || ' with check (' || v_chk || ')';
    end if;
    execute v_sql;
  end loop;
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. إصلاح tof_resolve_approvers لمعاون مدير المديرية
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.tof_resolve_approvers(p_uid uuid)
returns table(lead_id uuid, alternate_id uuid, anchor_label text, anchor_dept_id uuid, is_director boolean)
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $$
declare
  v_gov text;
  v_dept_id uuid;
  v_is_assistant boolean := false;
  v_assistant_dep uuid;
  v_assistant_dept_id uuid;
  v_dir_mgr uuid;
  v_chosen record;
  v_lead uuid;
  v_alt uuid;
begin
  if p_uid is null then
    return;
  end if;

  if public.tof_is_director(p_uid) then
    lead_id := null;
    alternate_id := null;
    anchor_label := 'مدير المديرية';
    anchor_dept_id := null;
    is_director := true;
    return next;
    return;
  end if;

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), department_id
    into v_gov, v_dept_id
  from public.profiles
  where id = p_uid;

  if not found then
    return;
  end if;

  -- حالة 1: هل مقدم الطلب هو معاون مدير المديرية (عبر manager_id بصرف النظر عن profiles.department_id)؟
  select true,
         d.id,
         case when b.id is not null and b.id <> p_uid then b.id end
    into v_is_assistant, v_assistant_dept_id, v_assistant_dep
  from public.departments d
  left join public.profiles b
    on b.id = d.deputy_manager_id
   and coalesce(nullif(btrim(b.governorate), ''), 'karbala') = v_gov
   and b.is_retired is not true
   and coalesce(b.administrative_status, '') = ''
   and b.role not in ('visitor', 'kiosk')
  where btrim(d.name::text) = 'معاون مدير المديرية'
    and d.manager_id = p_uid
    and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
  limit 1;

  if coalesce(v_is_assistant, false) then
    select m.id into v_dir_mgr
    from public.departments d
    join public.profiles m
      on m.id = d.manager_id
     and coalesce(nullif(btrim(m.governorate), ''), 'karbala') = v_gov
     and m.is_retired is not true
     and coalesce(m.administrative_status, '') = ''
     and m.role not in ('visitor', 'kiosk')
    where btrim(d.name::text) = 'مدير المديرية'
      and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
    limit 1;

    lead_id := coalesce(v_dir_mgr, v_assistant_dep);
    alternate_id := case when v_dir_mgr is not null and v_assistant_dep is not null and v_assistant_dep <> v_dir_mgr then v_assistant_dep end;
    anchor_label := 'مدير المديرية';
    anchor_dept_id := v_assistant_dept_id;
    is_director := false;
    if lead_id is not null then
      return next;
    end if;
    return;
  end if;

  if v_dept_id is null then
    return;
  end if;

  -- حالة 2: وحدة / شعبة / شعبة رئيسية / مجمع / قسم
  with recursive path as (
    select d.id, d.name::text as dname, d.parent_id, d.manager_id, d.deputy_manager_id, d.governorate,
           1 as depth, array[d.id] as seen
    from public.departments d
    where d.id = v_dept_id
      and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
    union all
    select pd.id, pd.name::text, pd.parent_id, pd.manager_id, pd.deputy_manager_id, pd.governorate,
           t.depth + 1, t.seen || pd.id
    from path t
    join public.departments pd on pd.id = t.parent_id
     and coalesce(nullif(btrim(pd.governorate), ''), 'karbala') = v_gov
    where not pd.id = any(t.seen)
  ),
  enriched as (
    select p.id, p.dname, p.parent_id, btrim(par.name::text) as pname, p.manager_id as raw_mgr, p.depth,
           case when m.id is not null and m.id <> p_uid then m.id end as act_mgr,
           case when b.id is not null and b.id <> p_uid then b.id end as act_dep
    from path p
    left join public.departments par on par.id = p.parent_id
    left join public.profiles m
      on m.id = p.manager_id
     and coalesce(nullif(btrim(m.governorate), ''), 'karbala') = v_gov
     and m.is_retired is not true
     and coalesce(m.administrative_status, '') = ''
     and m.role not in ('visitor', 'kiosk')
    left join public.profiles b
      on b.id = p.deputy_manager_id
     and coalesce(nullif(btrim(b.governorate), ''), 'karbala') = v_gov
     and b.is_retired is not true
     and coalesce(b.administrative_status, '') = ''
     and b.role not in ('visitor', 'kiosk')
  ),
  anchor as (
    select min(depth) as d0
    from enriched
    where btrim(dname) like 'قسم%'
       or parent_id is null
       or pname in ('معاون مدير المديرية', 'مدير المديرية')
  )
  select e.*
    into v_chosen
  from enriched e, anchor a
  where e.depth >= coalesce(a.d0, 1)
    and not (e.depth = coalesce(a.d0, 1) and e.raw_mgr = p_uid)
    and (e.act_mgr is not null or e.act_dep is not null)
  order by e.depth asc
  limit 1;

  if not found then
    return;
  end if;

  v_lead := coalesce(v_chosen.act_mgr, v_chosen.act_dep);
  v_alt  := case when v_chosen.act_mgr is not null and v_chosen.act_dep is not null and v_chosen.act_dep <> v_chosen.act_mgr
                 then v_chosen.act_dep else null end;

  lead_id := v_lead;
  alternate_id := v_alt;
  anchor_label := btrim(v_chosen.dname);
  anchor_dept_id := v_chosen.id;
  is_director := false;
  return next;
end;
$$;
revoke all on function public.tof_resolve_approvers(uuid) from public, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. نافذة مهلة 24 ساعة (10:30 صباح اليوم التالي -> 10:30 الذي بعده) وحفظ الاستيضاح
-- ═══════════════════════════════════════════════════════════════════════════

alter table public.attendance_inquiries
  add column if not exists countdown_start_at timestamptz,
  add column if not exists resolved_by_leave_id uuid references public.leave_requests(id) on delete set null,
  add column if not exists resolved_by_leave_at timestamptz;

drop function if exists public.tof_calc_inquiry_window(date);
create or replace function public.tof_calc_inquiry_window(p_issue_date date)
returns table(countdown_start_at timestamptz, deadline_at timestamptz)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_day1 date;
  v_day2 date;
begin
  v_day1 := public.get_next_official_work_day(p_issue_date);
  v_day2 := public.get_next_official_work_day(v_day1);
  countdown_start_at := ((v_day1::timestamp + time '10:30:00') at time zone 'Asia/Baghdad');
  deadline_at        := ((v_day2::timestamp + time '10:30:00') at time zone 'Asia/Baghdad');
  return next;
end;
$$;
revoke all on function public.tof_calc_inquiry_window(date) from public, anon, authenticated;

create or replace function public.tof_create_inquiry_draft(
  p_emp_id uuid,
  p_date date,
  p_source text,
  p_req_id uuid,
  p_planned_start time,
  p_planned_end time,
  p_actual_time time,
  p_violation_mins int,
  p_reason_text text
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_gov text;
  v_emp_name text;
  v_admin_id uuid;
  v_inq_id uuid;
  v_total_mins int;
  v_total_txt text;
  v_msg text;
  v_app record;
  v_bio record;
  v_win record;
begin
  if p_emp_id is null or public.tof_is_director(p_emp_id) then
    return null;
  end if;

  select full_name, coalesce(nullif(btrim(governorate), ''), 'karbala')
    into v_emp_name, v_gov
  from public.profiles where id = p_emp_id;
  if not found then return null; end if;

  v_admin_id := public.tof_find_inquiry_admin(p_emp_id);
  select * into v_win from public.tof_calc_inquiry_window(p_date);

  insert into public.attendance_inquiries (
    employee_id, governorate, record_date, source, source_request_id,
    planned_start, planned_end, actual_time, violation_minutes, reason_text,
    admin_recipient_id, countdown_start_at, deadline_at, status
  )
  values (
    p_emp_id, v_gov, p_date, p_source, p_req_id,
    p_planned_start, p_planned_end, p_actual_time, greatest(1, coalesce(p_violation_mins, 1)),
    p_reason_text, v_admin_id, v_win.countdown_start_at, v_win.deadline_at, 'draft'
  )
  on conflict (employee_id, record_date, source, coalesce(source_request_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status <> 'canceled'
  do nothing
  returning id into v_inq_id;

  if v_inq_id is null then
    return null;
  end if;

  v_total_mins := case when p_planned_start is not null and p_planned_end is not null
    then greatest(1, floor(extract(epoch from (p_planned_end - p_planned_start)) / 60)::int)
    else coalesce(p_violation_mins, 0) end;
  v_total_txt := v_total_mins::text || ' دقيقة';

  v_msg := format('يرجى تقديم استيضاح للموظف (%s) بسبب %s (%s) في يوم %s من الساعة %s إلى الساعة %s',
    coalesce(v_emp_name, 'موظف'),
    p_reason_text,
    v_total_txt,
    p_date::text,
    coalesce(to_char(p_planned_start, 'HH24:MI'), '--:--'),
    coalesce(to_char(p_planned_end, 'HH24:MI'), '--:--'));

  if v_admin_id is not null then
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_admin_id, p_emp_id, 'tof_inquiry_draft',
      'مسودة استيضاح — مخالفة إجازة زمنية',
      v_msg,
      false,
      jsonb_build_object(
        'inquiry_id', v_inq_id, 'role', 'admin', 'employee_id', p_emp_id,
        'employee_name', v_emp_name, 'record_date', p_date::text,
        'source', p_source, 'status', 'draft',
        'countdown_start_at', v_win.countdown_start_at, 'deadline_at', v_win.deadline_at
      ),
      now()
    );
  else
    select * into v_app from public.tof_resolve_approvers(p_emp_id) limit 1;
    if v_app.lead_id is not null then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (
        v_app.lead_id, p_emp_id, 'tof_inquiry_draft',
        'استيضاح معلق (لا يوجد إداري معيّن للتشكيل)',
        v_msg, false,
        jsonb_build_object('inquiry_id', v_inq_id, 'role', 'admin', 'employee_id', p_emp_id,
          'employee_name', v_emp_name, 'record_date', p_date::text, 'source', p_source, 'missing_admin', true,
          'countdown_start_at', v_win.countdown_start_at, 'deadline_at', v_win.deadline_at),
        now()
      );
    end if;
    for v_bio in
      select id from public.profiles
      where coalesce(nullif(btrim(governorate), ''), 'karbala') = v_gov
        and admin_role in ('biometric', 'attendance_supervisor')
        and is_retired is not true
    loop
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (
        v_bio.id, p_emp_id, 'tof_inquiry_escalated',
        'تنبيه: استيضاح بدون إداري معيّن للتشكيل',
        v_msg, false,
        jsonb_build_object('inquiry_id', v_inq_id, 'role', 'biometric', 'employee_id', p_emp_id,
          'employee_name', v_emp_name, 'record_date', p_date::text, 'source', p_source, 'missing_admin', true),
        now()
      );
    end loop;
  end if;

  return v_inq_id;
end;
$$;
revoke all on function public.tof_create_inquiry_draft(uuid, date, text, uuid, time, time, time, int, text) from public, anon, authenticated;

-- تحديث tof_inquiry_send (AAL2 + عزل المحافظات + مهلة 10:30->10:30)
create or replace function public.tof_inquiry_send(p_inquiry_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_caller_gov text;
  v_caller_role text;
  v_app record;
  v_win record;
  v_deadline timestamptz;
  v_emp_msg text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform public.core_require_aal2_if_enrolled();

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), coalesce(admin_role, '')
    into v_caller_gov, v_caller_role
  from public.profiles where id = v_uid;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala') <> v_caller_gov
     and v_caller_role not in ('developer', 'it_supervisor') then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_inq.admin_recipient_id is not null and v_inq.admin_recipient_id <> v_uid
     and v_caller_role not in ('developer', 'it_supervisor', 'general', 'director') then
    return jsonb_build_object('success', false, 'message', 'فقط إداري التشكيل المعيّن يملك إرسال هذا الاستيضاح');
  end if;

  if v_inq.admin_recipient_id is null and v_caller_role not in ('developer', 'it_supervisor', 'general', 'director') then
    select * into v_app from public.tof_resolve_approvers(v_inq.employee_id) limit 1;
    if v_uid is distinct from v_app.lead_id and v_uid is distinct from v_app.alternate_id then
      return jsonb_build_object('success', false, 'message', 'غير مصرح لك بإرسال هذا الاستيضاح');
    end if;
  end if;

  if v_inq.status <> 'draft' then
    return jsonb_build_object('success', false, 'message', 'تم إرسال هذا الاستيضاح مسبقاً');
  end if;

  select * into v_win from public.tof_calc_inquiry_window(v_inq.record_date);
  if now() > v_win.countdown_start_at then
    v_deadline := greatest(v_win.deadline_at, now() + interval '24 hours');
  else
    v_deadline := v_win.deadline_at;
  end if;

  update public.attendance_inquiries
  set status = 'sent',
      issued_by = v_uid,
      issued_at = now(),
      countdown_start_at = v_win.countdown_start_at,
      deadline_at = v_deadline
  where id = p_inquiry_id;

  update public.system_notifications
  set is_read = true
  where type = 'tof_inquiry_draft'
    and metadata->>'inquiry_id' = p_inquiry_id::text
    and is_read = false;

  v_emp_msg := format('بسبب %s في يوم %s، يرجى ذكر السبب وإرساله خلال 24 ساعة (تنتهي المهلة في %s الساعة 10:30 صباحاً).',
    v_inq.reason_text,
    v_inq.record_date::text,
    to_char((v_deadline at time zone 'Asia/Baghdad')::date, 'YYYY-MM-DD'));

  insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  values (
    v_inq.employee_id, v_uid, 'tof_inquiry_request',
    'استيضاح إداري — يرجى الرد خلال 24 ساعة',
    v_emp_msg, false,
    jsonb_build_object(
      'inquiry_id', p_inquiry_id, 'role', 'employee',
      'countdown_start_at', v_win.countdown_start_at,
      'deadline_at', v_deadline, 'max_length', 256,
      'record_date', v_inq.record_date::text, 'source', v_inq.source
    ),
    now()
  );

  return jsonb_build_object(
    'success', true,
    'employee_id', v_inq.employee_id,
    'countdown_start_at', v_win.countdown_start_at,
    'deadline_at', v_deadline
  );
end;
$$;
revoke all on function public.tof_inquiry_send(uuid) from public, anon;
grant execute on function public.tof_inquiry_send(uuid) to authenticated;

-- تحديث tof_inquiry_answer لإرجاع المعرفات اللازمة للـ Push ضمن نفس المحافظة
create or replace function public.tof_inquiry_answer(p_inquiry_id uuid, p_response text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_clean text := btrim(coalesce(p_response, ''));
  v_emp_name text;
  v_gov text;
  v_admin_target uuid;
  v_bio record;
  v_bio_ids uuid[] := '{}';
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if char_length(v_clean) < 1 then
    return jsonb_build_object('success', false, 'message', 'يرجى كتابة السبب، لا يمكن إرسال رد فارغ');
  end if;
  if char_length(v_clean) > 256 then
    return jsonb_build_object('success', false, 'message', 'الحد الأقصى للإجابة هو 256 حرفاً');
  end if;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found or v_inq.employee_id <> v_uid then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if v_inq.status not in ('sent', 'escalated') then
    return jsonb_build_object('success', false, 'message', 'تمت الإجابة على هذا الاستيضاح مسبقاً');
  end if;

  update public.attendance_inquiries
  set response_text = v_clean,
      responded_at = now(),
      status = 'answered'
  where id = p_inquiry_id;

  update public.system_notifications
  set is_read = true
  where recipient_id = v_uid
    and type = 'tof_inquiry_request'
    and metadata->>'inquiry_id' = p_inquiry_id::text
    and is_read = false;

  select full_name, coalesce(nullif(btrim(governorate), ''), 'karbala')
    into v_emp_name, v_gov
  from public.profiles where id = v_uid;

  v_admin_target := coalesce(v_inq.issued_by, v_inq.admin_recipient_id);
  if v_admin_target is not null then
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_admin_target, v_uid, 'tof_inquiry_response_admin',
      'رد الموظف على الاستيضاح',
      format('أجاب الموظف (%s) عن استيضاح %s بتاريخ %s: "%s"',
        coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text, v_clean),
      false,
      jsonb_build_object('inquiry_id', p_inquiry_id, 'role', 'admin', 'employee_id', v_uid,
        'employee_name', v_emp_name, 'response_text', v_clean, 'record_date', v_inq.record_date::text),
      now()
    );
  end if;

  for v_bio in
    select id from public.profiles
    where coalesce(nullif(btrim(governorate), ''), 'karbala') = v_gov
      and admin_role in ('biometric', 'attendance_supervisor')
      and is_retired is not true
  loop
    v_bio_ids := array_append(v_bio_ids, v_bio.id);
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_bio.id, v_uid, 'tof_inquiry_response_biometric',
      'نسخة مشرف البصمة — رد استيضاح',
      format('رد الموظف (%s) على استيضاح %s بتاريخ %s: "%s"',
        coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text, v_clean),
      false,
      jsonb_build_object('inquiry_id', p_inquiry_id, 'role', 'biometric', 'employee_id', v_uid,
        'employee_name', v_emp_name, 'response_text', v_clean, 'record_date', v_inq.record_date::text),
      now()
    );
  end loop;

  return jsonb_build_object(
    'success', true,
    'admin_recipient_id', v_admin_target,
    'biometric_ids', v_bio_ids,
    'employee_name', v_emp_name
  );
end;
$$;
revoke all on function public.tof_inquiry_answer(uuid, text) from public, anon;
grant execute on function public.tof_inquiry_answer(uuid, text) to authenticated;

-- تحديث tof_inquiry_ack (AAL2 + عزل المحافظات التام في فرع admin أيضاً)
create or replace function public.tof_inquiry_ack(p_inquiry_id uuid, p_role text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_caller_gov text;
  v_caller_role text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_role not in ('admin', 'biometric') then
    return jsonb_build_object('success', false, 'message', 'دور غير صالح');
  end if;

  perform public.core_require_aal2_if_enrolled();

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), coalesce(admin_role, '')
    into v_caller_gov, v_caller_role
  from public.profiles where id = v_uid;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  -- عزل المحافظات التام لكلا الدورين
  if v_caller_role not in ('developer', 'it_supervisor')
     and coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala') <> v_caller_gov then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_role = 'admin' then
    if v_uid is distinct from v_inq.issued_by and v_uid is distinct from v_inq.admin_recipient_id
       and v_caller_role not in ('developer', 'it_supervisor', 'general', 'director') then
      raise exception 'Forbidden' using errcode = '42501';
    end if;
    update public.attendance_inquiries
    set admin_ack_by = v_uid,
        admin_ack_at = coalesce(admin_ack_at, now()),
        status = case when biometric_ack_at is not null then 'closed' else status end
    where id = p_inquiry_id;

    update public.system_notifications
    set is_read = true
    where type = 'tof_inquiry_response_admin'
      and metadata->>'inquiry_id' = p_inquiry_id::text
      and is_read = false;
  else
    if v_caller_role not in ('biometric', 'attendance_supervisor', 'general', 'director', 'developer', 'it_supervisor') then
      raise exception 'Forbidden' using errcode = '42501';
    end if;
    update public.attendance_inquiries
    set biometric_ack_by = v_uid,
        biometric_ack_at = coalesce(biometric_ack_at, now()),
        status = case when admin_ack_at is not null then 'closed' else status end
    where id = p_inquiry_id;

    update public.system_notifications
    set is_read = true
    where type = 'tof_inquiry_response_biometric'
      and metadata->>'inquiry_id' = p_inquiry_id::text
      and is_read = false;
  end if;

  return jsonb_build_object('success', true);
end;
$$;
revoke all on function public.tof_inquiry_ack(uuid, text) from public, anon;
grant execute on function public.tof_inquiry_ack(uuid, text) to authenticated;

-- تحديث tof_escalate_overdue: لا يصعّد الاستيضاحات التي حُلّ يومها بإجازة لاحقة مع بقاء سجلها محفوظاً
create or replace function public.tof_escalate_overdue()
returns int
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_inq record;
  v_emp_name text;
  v_app record;
  v_bio record;
  v_msg text;
  v_count int := 0;
begin
  for v_inq in
    select * from public.attendance_inquiries
    where status = 'sent'
      and responded_at is null
      and escalated_at is null
      and resolved_by_leave_id is null
      and deadline_at is not null
      and deadline_at <= now()
    for update skip locked
  loop
    select full_name into v_emp_name from public.profiles where id = v_inq.employee_id;
    update public.attendance_inquiries
    set status = 'escalated',
        escalated_at = now()
    where id = v_inq.id;

    v_msg := format('الموظف (%s) لم يلتزم بالرد على الاستيضاح الخاص بـ %s بتاريخ %s.',
      coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text);

    select * into v_app from public.tof_resolve_approvers(v_inq.employee_id) limit 1;
    if v_app.lead_id is not null then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_app.lead_id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'manager', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end if;
    if v_app.alternate_id is not null and v_app.alternate_id is distinct from v_app.lead_id then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_app.alternate_id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'manager', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end if;

    for v_bio in
      select id from public.profiles
      where coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala')
        and admin_role in ('biometric', 'attendance_supervisor')
        and is_retired is not true
    loop
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_bio.id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'biometric', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end loop;

    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.tof_escalate_overdue() from public, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. الأثر الرجعي ينظف الملاحظات ويحفظ الاستيضاح (reconcile_morning_leave)
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.reconcile_morning_leave(p_request uuid)
returns void
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
declare
  l public.leave_requests;
  rec record;
  fix_start boolean;
  fix_end boolean;
  fix_mid boolean;
  late_from_tl boolean;
  v_late_mins int;
  cleaned text;
  v_is_full_day boolean;
begin
  select * into l from public.leave_requests where id = p_request and status = 'approved';
  if not found or l.leave_type not in ('time_off', 'time_leave', 'dispatch', 'regular', 'long_regular', 'sick') then
    return;
  end if;

  v_is_full_day := l.leave_type in ('dispatch', 'regular', 'long_regular', 'sick');

  for rec in
    select a.*,
           (a.check_in at time zone 'Asia/Baghdad')::date as day,
           (a.check_in at time zone 'Asia/Baghdad')::time as tin,
           (a.check_out at time zone 'Asia/Baghdad')::time as tout
    from public.attendance_records a
    join public.profiles p on p.id = a.employee_id
    left join public.work_schedules s on s.id = coalesce(a.work_schedule_id, p.work_schedule_id)
    where a.employee_id = l.user_id
      and (a.check_in at time zone 'Asia/Baghdad')::date between l.start_date and coalesce(l.end_date, l.start_date)
      and coalesce(s.type, '') <> 'roster'
      and coalesce(s.name, '') !~ 'مناوب|خفر'
    for update of a
  loop
    fix_start := v_is_full_day
      or (l.time_off_subtype = 'shift_start' and l.leave_end_time is not null and rec.tin <= l.leave_end_time + interval '5 minutes');
    fix_end := v_is_full_day
      or (l.time_off_subtype = 'shift_end' and l.leave_start_time is not null and rec.tout is not null
          and rec.tout >= l.leave_start_time - interval '5 minutes'
          and (rec.check_out at time zone 'Asia/Baghdad')::date = rec.day);
    fix_mid := v_is_full_day or (l.time_off_subtype = 'mid_shift');
    late_from_tl := (not v_is_full_day and l.time_off_subtype = 'shift_start'
      and l.leave_end_time is not null and rec.tin > l.leave_end_time + interval '5 minutes');

    cleaned := coalesce(rec.notes, '');
    if fix_start then
      cleaned := regexp_replace(cleaned, 'تأخير صباحي [(][^)]*[)]', '', 'g');
      cleaned := regexp_replace(cleaned, 'تأخير عودة من الزمنية [(][^)]*[)]', '', 'g');
    elsif late_from_tl then
      v_late_mins := greatest(1, floor(extract(epoch from (rec.tin - l.leave_end_time)) / 60)::int);
      cleaned := regexp_replace(cleaned, 'تأخير صباحي [(][^)]*[)]', 'تأخير عودة من الزمنية (' || v_late_mins || ' دقيقة)', 'g');
    end if;

    if fix_end then
      cleaned := regexp_replace(cleaned, 'مغادرة مبكرة [(][^)]*[)]', '', 'g');
      cleaned := regexp_replace(cleaned, 'خروج مبكر قبل الزمنية [(][^)]*[)]', '', 'g');
    end if;

    if fix_mid then
      cleaned := regexp_replace(cleaned, 'عودة متأخرة من الزمنية [(][^)]*[)]', '', 'g');
      if v_is_full_day then
        cleaned := regexp_replace(cleaned, 'تأخير عودة من الزمنية [(][^)]*[)]', '', 'g');
        cleaned := regexp_replace(cleaned, 'خروج مبكر قبل الزمنية [(][^)]*[)]', '', 'g');
      end if;
    end if;

    cleaned := nullif(btrim(regexp_replace(cleaned, '(\s*\|\s*)+', ' | ', 'g'), ' |'), '');

    if cleaned is distinct from rec.notes then
      update public.attendance_records
      set notes = cleaned,
          status = case
            when (fix_end and rec.status = 'early_leave') or (fix_start and rec.status = 'late') or v_is_full_day then
              case
                when coalesce(cleaned, '') like '%مغادرة مبكرة (%' or coalesce(cleaned, '') like '%خروج مبكر قبل الزمنية (%' then 'early_leave'
                when coalesce(cleaned, '') like '%تأخير صباحي (%' or coalesce(cleaned, '') like '%تأخير عودة من الزمنية (%' then 'late'
                else 'present'
              end
            else rec.status
          end
      where id = rec.id;
    end if;

    update public.system_notifications
    set title = 'تصحيح احتساب الدوام',
        content = 'اعتمد الطلب ليوم ' || rec.day::text || ' وأُلغي طلب الاستيضاح المرتبط به.',
        metadata = metadata || jsonb_build_object('resolved_by_leave', l.id, 'requires_explanation', false, 'original_title', title, 'original_content', content)
    where metadata->>'record_date' = rec.day::text
      and metadata->>'employee_id' = l.user_id::text
      and not (metadata ? 'resolved_by_leave')
      and ((fix_end and type in ('attendance_morning_early_leave', 'attendance_time_leave_early_exit'))
        or (fix_start and type in ('attendance_morning_late', 'attendance_morning_delay', 'attendance_time_leave_late_return')));

    -- حفظ الاستيضاحات المرسلة/المجابة دون حذف أو طمس؛ وتلغى المسودات غير المرسلة فقط
    if to_regclass('public.attendance_inquiries') is not null and (fix_start or fix_end or fix_mid) then
      update public.attendance_inquiries
      set status = case when status = 'draft' then 'canceled' else status end,
          resolved_by_leave_id = coalesce(resolved_by_leave_id, l.id),
          resolved_by_leave_at = coalesce(resolved_by_leave_at, now())
      where employee_id = l.user_id
        and record_date = rec.day
        and ((fix_start and source in ('morning_late', 'time_off_late_return'))
          or (fix_end and source in ('morning_early_leave', 'time_off_early_exit'))
          or (fix_mid and source in ('time_off_late_return', 'time_off_early_exit')));
    end if;
  end loop;
end $function$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. إعادة هندسة tof_on_punch_trigger (حماية D222 + تأجيل الاستيضاحات لنهاية اليوم)
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.tof_on_punch_trigger()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_gov text;
  v_ws_id uuid;
  v_ws_type text;
  v_ws_name text;
  v_punches timestamptz[] := '{}';
  v_p record;
  v_prev timestamptz;
  v_curr timestamptz;
  v_idx int;
  v_last_ts timestamptz;
  v_day date;
  v_punch_time time;
  v_req public.leave_requests%rowtype;
  v_new_mins int;
  v_late_mins int;
  v_note_tag text;
  v_cleaned_notes text;
  v_has_active boolean;
  v_prev_shrink timestamptz;
begin
  if new.employee_id is null then return new; end if;
  if public.tof_is_director(new.employee_id) then return new; end if;

  v_day := coalesce((new.check_in at time zone 'Asia/Baghdad')::date, (new.created_at at time zone 'Asia/Baghdad')::date);
  if v_day is null then return new; end if;

  select exists (
    select 1 from public.leave_requests lr
    where lr.user_id = new.employee_id
      and lr.leave_type = 'time_off'
      and lr.start_date = v_day
      and lr.status in ('approved', 'pending')
      and coalesce(lr.cancellation_status, '') <> 'approved'
      and lr.leave_start_time is not null
      and lr.leave_end_time is not null
  ) into v_has_active;
  if not v_has_active then return new; end if;

  select coalesce(nullif(btrim(p.governorate), ''), 'karbala'), p.work_schedule_id
    into v_gov, v_ws_id
  from public.profiles p where p.id = new.employee_id;

  if v_ws_id is not null then
    select type, name into v_ws_type, v_ws_name from public.work_schedules where id = v_ws_id;
    if found and (v_ws_type = 'roster' or coalesce(v_ws_name, '') ~ 'مناوب|خفر') then
      return new;
    end if;
  end if;

  if new.raw_punches is not null and jsonb_array_length(new.raw_punches) > 0 then
    for v_p in
      select (elem->>'time')::timestamptz as pt
      from jsonb_array_elements(new.raw_punches) as elem
      where coalesce((elem->>'is_virtual')::boolean, false) = false
        and coalesce(elem->>'notes', '') not like '%افتراضي%'
        and ((elem->>'time')::timestamptz at time zone 'Asia/Baghdad')::date = v_day
      order by (elem->>'time')::timestamptz asc
    loop
      v_curr := v_p.pt;
      if v_prev is null or extract(epoch from (v_curr - v_prev)) > 180 then
        v_punches := array_append(v_punches, v_curr);
        v_prev := v_curr;
      end if;
    end loop;
  elsif new.check_in is not null then
    v_punches := array[new.check_in];
  end if;

  v_idx := coalesce(array_length(v_punches, 1), 0);
  if v_idx = 0 then return new; end if;

  v_last_ts := v_punches[v_idx];
  v_punch_time := date_trunc('minute', (v_last_ts at time zone 'Asia/Baghdad')::time)::time;

  perform set_config('app.trusted_leave_rpc', 'true', true);

  for v_req in
    select * from public.leave_requests
    where user_id = new.employee_id
      and leave_type = 'time_off'
      and start_date = v_day
      and status in ('approved', 'pending')
      and coalesce(cancellation_status, '') <> 'approved'
      and leave_start_time is not null
      and leave_end_time is not null
    order by leave_start_time asc
    for update
  loop
    -- A) بداية الدوام (shift_start) على البصمة الأولى فقط (check_in)
    if v_req.time_off_subtype = 'shift_start' and v_idx = 1 then
      if v_punch_time <= v_req.leave_start_time then
        update public.leave_requests
        set status = 'canceled', cancellation_status = 'approved', time_duration_minutes = 0,
            cancellation_reason = 'تثبيت الحضور قبل بداية الإجازة الزمنية'
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'cancel_before_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, 0, v_last_ts)
        on conflict do nothing;

        insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
        values (new.employee_id, new.employee_id, 'tof_auto_adjusted',
          'تم إلغاء الإجازة الزمنية تلقائياً',
          format('تم تسجيل حضورك الساعة %s قبل بداية الإجازة الزمنية (%s)، فأُلغي الطلب تلقائياً لعدم الحاجة.', to_char(v_punch_time, 'HH24:MI'), to_char(v_req.leave_start_time, 'HH24:MI')),
          false, jsonb_build_object('request_id', v_req.id, 'record_date', v_day::text), now());

      elsif v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
        update public.leave_requests
        set leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_end', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
        on conflict do nothing;

      elsif v_punch_time > (v_req.leave_end_time + interval '5 minutes')::time and v_req.status = 'approved' then
        -- ملاحظة مبدئية فقط أثناء اليوم؛ الاستيضاح يُؤجّل للمحاكمة الليلية
        v_late_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_end_time)) / 60)::int);
        v_note_tag := format('تأخير عودة من الزمنية (%s دقيقة)', v_late_mins);
        v_cleaned_notes := coalesce(new.notes, '');
        if v_cleaned_notes not like '%تأخير عودة من الزمنية%' then
          v_cleaned_notes := nullif(btrim(v_cleaned_notes || ' | ' || v_note_tag, ' |'), '');
          update public.attendance_records set notes = v_cleaned_notes, status = 'late' where id = new.id;
        end if;
      end if;

    -- B) نهاية الدوام (shift_end): تقليص أو تحويل عند البصمة داخل النافذة فقط (حماية D222)
    elsif v_req.time_off_subtype = 'shift_end' and v_idx >= 2 then
      if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        select max(punch_time) into v_prev_shrink
        from public.tof_request_adjustments
        where request_id = v_req.id and action_kind = 'shrink_start';

        if v_prev_shrink is null then
          v_new_mins := greatest(1, floor(extract(epoch from (v_req.leave_end_time - v_punch_time)) / 60)::int);
          update public.leave_requests
          set leave_start_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_punch_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;
        elsif v_last_ts > v_prev_shrink + interval '3 minutes' then
          v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
          update public.leave_requests
          set time_off_subtype = 'mid_shift', leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'convert_end_to_mid', 'shift_end', 'mid_shift', v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;
        end if;
      end if;

    -- C) وسط الدوام (mid_shift): تقليص داخل النافذة فقط (والاستيضاح في المحاكمة الليلية)
    elsif v_req.time_off_subtype = 'mid_shift' and v_idx >= 2 then
      if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        select max(punch_time) into v_prev_shrink
        from public.tof_request_adjustments
        where request_id = v_req.id and action_kind = 'shrink_start';

        if v_prev_shrink is null then
          v_new_mins := greatest(1, floor(extract(epoch from (v_req.leave_end_time - v_punch_time)) / 60)::int);
          update public.leave_requests
          set leave_start_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_punch_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;
        elsif v_last_ts > v_prev_shrink + interval '3 minutes' then
          v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
          update public.leave_requests
          set leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_end', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;
        end if;
      end if;
    end if;
  end loop;

  return new;
end;
$$;
revoke all on function public.tof_on_punch_trigger() from public, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 6. ترقية evaluate_morning_shift_daily_attendance (المحاكمة الليلية وإطلاق الاستيضاحات)
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.evaluate_morning_shift_daily_attendance(p_date date default (((now() at time zone 'Asia/Baghdad'::text) - '02:00:00'::interval))::date)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_next_work_date date;
  v_date_str text;
  v_next_date_str text;
  v_deadline_phrase text;
  v_dow int;
  v_day_name_ar text;
  v_emp record;
  v_att record;
  v_eff record;
  v_m_start time;
  v_m_end time;
  v_on_time_limit time;
  v_early_leave_limit time;
  v_tl_start_req public.leave_requests%rowtype;
  v_tl_end_req public.leave_requests%rowtype;
  v_punches_arr jsonb[] := '{}';
  v_p record;
  v_prev_t timestamptz;
  v_curr_t timestamptz;
  v_count int;
  v_first_punch jsonb;
  v_last_punch jsonb;
  v_first_time time;
  v_last_time time;
  v_delay_mins int;
  v_early_mins int;
  v_emp_tri_name text;
  v_sup_id uuid;
  v_notif_content text;
  v_eval_type text;
  v_time_leave record;
  v_tl_end time;
  v_virtual_iso timestamptz;
  v_virtual_tag text;
  v_day_names text[] := array['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  v_total_evaluated int := 0;
  v_on_time_count int := 0;
  v_delayed_count int := 0;
  v_early_leave_count int := 0;
  v_absent_count int := 0;
  v_notifications_sent int := 0;
begin
  if (now() at time zone 'Asia/Baghdad')::time between '06:00:00'::time and '20:00:00'::time
     and p_date = (now() at time zone 'Asia/Baghdad')::date then
    raise exception 'لا يمكن تشغيل فحص الإغلاق الصباحي التلقائي نهاراً أثناء ساعات الدوام الفعلي (الوقت الحالي في بغداد: %)', (now() at time zone 'Asia/Baghdad')::time;
  end if;

  v_next_work_date := public.get_next_official_work_day(p_date);
  v_date_str := to_char(p_date, 'YYYY/MM/DD');
  v_next_date_str := to_char(v_next_work_date, 'YYYY/MM/DD');
  v_dow := extract(dow from v_next_work_date)::int;
  v_day_name_ar := v_day_names[v_dow + 1];

  if v_next_work_date = p_date + 1 then
    v_deadline_phrase := 'من يوم غد ' || v_next_date_str;
  else
    v_deadline_phrase := 'من يوم ' || v_day_name_ar || ' ' || v_next_date_str;
  end if;

  for v_emp in
    select
      p.id, p.full_name, p.department_id, p.governorate, p.work_schedule_id,
      ws.type as schedule_type, ws.name as schedule_name,
      wsd.start_time as special_start, wsd.end_time as special_end, wsd.is_morning, wsd.is_rest_day
    from public.profiles p
    left join public.work_schedules ws on ws.id = p.work_schedule_id
    left join public.work_schedule_days wsd
      on wsd.schedule_id = ws.id and wsd.day_of_week = extract(dow from p_date)::int
    where
      p.id is not null
      and coalesce(p.is_retired, false) = false
      and not public.tof_is_director(p.id)
      and not public.is_attendance_exempt(p.administrative_status, p.admin_status_detachment_date, p_date)
      and not public.was_administratively_detached(p.admin_status_history, p_date)
      and (
        (ws.id is null or ws.type <> 'roster' and coalesce(ws.name, '') not ilike '%مناوب%' and coalesce(ws.name, '') not ilike '%خفر%')
        and extract(dow from p_date)::int not in (5, 6)
        and not exists (
          select 1 from public.official_holidays h where p_date >= h.start_date and p_date <= h.end_date
        )
      )
      and not exists (
        select 1 from public.leave_requests lr
        where lr.user_id = p.id and lr.status = 'approved'
          and p_date >= lr.start_date and (lr.end_date is null or p_date <= lr.end_date)
          and lr.leave_type in ('regular', 'long_regular', 'sick', 'duty', 'dispatch')
      )
      and not exists (
        select 1 from public.employee_weekly_exemptions ewe
        where ewe.employee_id = p.id and ewe.day_of_week = extract(dow from p_date)::int
          and (ewe.valid_until is null or ewe.valid_until >= p_date)
      )
      and not exists (
        select 1 from public.compensatory_days cd
        where cd.employee_id = p.id and cd.compensatory_date = p_date and cd.status = 'approved'
      )
  loop
    begin
      v_total_evaluated := v_total_evaluated + 1;
      v_emp_tri_name := public.extract_tripartite_name(v_emp.full_name);
      v_sup_id := public.get_direct_supervisor_id(v_emp.id);

      select * into v_eff from public.get_effective_work_hours(p_date, v_emp.governorate);
      v_m_start := coalesce(v_eff.morning_start, '08:00:00'::time);
      v_m_end   := coalesce(v_eff.morning_end, '15:00:00'::time);
      v_on_time_limit := v_m_start + interval '30 minutes';
      v_early_leave_limit := v_m_end - interval '30 minutes';

      if v_emp.schedule_type = 'special' or v_emp.schedule_name like '%دوام خاص%' then
        if v_emp.is_rest_day then continue; end if;
        if v_emp.special_start is not null and v_emp.special_end is not null then
          v_m_start := v_emp.special_start::time;
          v_m_end := v_emp.special_end::time;
          v_on_time_limit := v_m_start;
          v_early_leave_limit := v_m_end;
        end if;
      end if;

      v_tl_start_req := null;
      v_tl_end_req := null;
      select * into v_tl_start_req
      from public.leave_requests
      where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
        and time_off_subtype = 'shift_start'
        and p_date between start_date and coalesce(end_date, start_date)
      order by leave_end_time desc nulls last limit 1;

      select * into v_tl_end_req
      from public.leave_requests
      where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
        and time_off_subtype = 'shift_end'
        and p_date between start_date and coalesce(end_date, start_date)
      order by leave_start_time asc nulls last limit 1;

      select greatest(v_on_time_limit, max(coalesce(leave_end_time, v_on_time_limit + make_interval(mins => time_duration_minutes::int))) filter (where time_off_subtype = 'shift_start')),
             least(v_early_leave_limit, min(coalesce(leave_start_time, v_early_leave_limit - make_interval(mins => time_duration_minutes::int))) filter (where time_off_subtype = 'shift_end'))
      into v_on_time_limit, v_early_leave_limit
      from public.leave_requests
      where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
        and p_date between start_date and coalesce(end_date, start_date)
        and ((leave_start_time >= v_m_start and leave_end_time <= v_m_end and leave_start_time < leave_end_time)
          or (leave_start_time is null and leave_end_time is null and time_duration_minutes > 0
          and make_interval(mins => time_duration_minutes::int) <= v_early_leave_limit - v_on_time_limit));

      select * into v_att
      from public.attendance_records
      where employee_id = v_emp.id
        and ((check_in at time zone 'Asia/Baghdad')::date = p_date or (created_at at time zone 'Asia/Baghdad')::date = p_date)
      order by created_at desc
      limit 1;

      v_punches_arr := '{}';
      v_prev_t := null;

      if v_att.id is not null and v_att.raw_punches is not null and jsonb_array_length(v_att.raw_punches) > 0 then
        for v_p in
          select punch
          from jsonb_array_elements(v_att.raw_punches) as punch
          where coalesce((punch->>'is_virtual')::boolean, false) = false
            and coalesce(punch->>'notes', '') not like '%افتراضي%'
            and ((punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::date = p_date
          order by (punch->>'time')::timestamptz asc
        loop
          v_curr_t := (v_p.punch->>'time')::timestamptz;
          if v_prev_t is null or extract(epoch from (v_curr_t - v_prev_t)) > 180 then
            v_punches_arr := array_append(v_punches_arr, v_p.punch);
            v_prev_t := v_curr_t;
          end if;
        end loop;
      end if;

      v_count := array_length(v_punches_arr, 1);

      if v_count is null or v_count = 0 then
        v_absent_count := v_absent_count + 1;
        v_eval_type := 'morning_total_absence';
        v_notif_content := 'إن لديك تغيب عن الدوام الرسمي بتاريخ ' || v_date_str ||
          ' بدون عذر رسمي ، لذا توجب عليك تقديم إستيضاح مكتوب إلى المسؤول المباشر خلال 24 ساعة تنتهي عند 10:30 ' ||
          v_deadline_phrase || ' لتجنب اتخاذ الإجراء الرسمي بحقك';

        if not exists (
          select 1 from public.system_notifications
          where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
        ) then
          insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
          values (v_emp.id, 'attendance_morning_absence', 'إشعار تغيب عن الدوام الرسمي', v_notif_content, false,
            jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text));
          v_notifications_sent := v_notifications_sent + 1;
        end if;

        for v_sup_id in
          select v_sup_id
          union select backup_id from public.attendance_recipients(v_emp.id) where primary_id = v_sup_id
        loop
          if v_sup_id is not null and v_sup_id <> v_emp.id and not exists (
            select 1 from public.system_notifications
            where recipient_id = v_sup_id and type = 'attendance_morning_absence_supervisor'
              and (metadata->>'record_date') = p_date::text and (metadata->>'employee_id') = v_emp.id::text
          ) then
            insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata)
            values (v_sup_id, v_emp.id, 'attendance_morning_absence_supervisor', 'إشعار تغيب موظف في قسمك',
              'أن الموظف ' || v_emp_tri_name || ' ، ليس لديه بصمة للشفت الصباحي ليوم ' || v_date_str || ' ، وتم إشعاره باعتباره متغيباً وأبلغ بضرورة تقديم استيضاح خلال 24 ساعة تنتهي عند 10:30 ' || v_deadline_phrase,
              false, jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', 'morning_total_absence_supervisor',
                'record_date', p_date::text, 'employee_id', v_emp.id, 'employee_name', v_emp_tri_name));
            v_notifications_sent := v_notifications_sent + 1;
          end if;
        end loop;
      else
        v_first_punch := v_punches_arr[1];
        v_last_punch := v_punches_arr[v_count];
        v_first_time := ((v_first_punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
        v_last_time := ((v_last_punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;

        if date_trunc('minute', p_date + v_first_time)::time <= (v_on_time_limit + case when v_tl_start_req.id is not null then interval '5 minutes' else interval '0 minutes' end)::time then
          v_on_time_count := v_on_time_count + 1;
        else
          v_delayed_count := v_delayed_count + 1;
          v_eval_type := case when v_tl_start_req.id is not null then 'time_leave_late_return' else 'morning_delay' end;
          v_delay_mins := greatest(1, floor(extract(epoch from (v_first_time - v_on_time_limit)) / 60)::int);

          if v_tl_start_req.id is not null then
            if coalesce(v_att.notes, '') not like '%تأخير عودة من الزمنية%' then
              update public.attendance_records
              set status = 'late',
                  notes = nullif(btrim(coalesce(notes, '') || ' | ' || format('تأخير عودة من الزمنية (%s دقيقة)', v_delay_mins), ' |'), '')
              where id = v_att.id;
            end if;
            perform public.tof_create_inquiry_draft(
              v_emp.id, p_date, 'time_off_late_return', v_tl_start_req.id,
              v_tl_start_req.leave_start_time, v_tl_start_req.leave_end_time, v_first_time, v_delay_mins,
              'العودة المتأخرة من الزمنية'
            );
          else
            v_notif_content := 'لديك تأخير بمقدار (' || v_delay_mins || ' دقيقة) في بداية الدوام ليوم ' ||
              v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';
            if not exists (
              select 1 from public.system_notifications
              where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
            ) then
              insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
              values (v_emp.id, 'attendance_morning_delay', 'تبليغ استيضاح: تأخير في بداية الدوام', v_notif_content, false,
                jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'delay_minutes', v_delay_mins));
              v_notifications_sent := v_notifications_sent + 1;
            end if;
          end if;
        end if;

        if v_count = 1 then
          v_virtual_iso := ((p_date::timestamp + v_m_end) at time zone 'Asia/Baghdad');
          v_virtual_tag := '(خروج نهائي افتراضي ' || to_char(v_m_end, 'HH24:MI') || ')';
          update public.attendance_records
          set check_out = v_virtual_iso,
              check_out_is_virtual = true,
              check_out_virtual_reason = 'خروج افتراضي بنهاية الدوام الصباحي',
              notes = case
                when notes is null or notes = '' then v_virtual_tag
                when notes like '%خروج نهائي افتراضي%' then notes
                else notes || ' | ' || v_virtual_tag
              end
          where id = v_att.id;
        elsif v_count >= 2 then
          if date_trunc('minute', p_date + v_last_time)::time < (v_early_leave_limit - case when v_tl_end_req.id is not null then interval '5 minutes' else interval '0 minutes' end)::time then
            v_early_leave_count := v_early_leave_count + 1;
            v_early_mins := greatest(1, floor(extract(epoch from (v_early_leave_limit - v_last_time)) / 60)::int);

            if v_tl_end_req.id is not null then
              if coalesce(v_att.notes, '') not like '%خروج مبكر قبل الزمنية%' then
                update public.attendance_records
                set status = case when status = 'late' then status else 'early_leave' end,
                    notes = nullif(btrim(coalesce(notes, '') || ' | ' || format('خروج مبكر قبل الزمنية (%s دقيقة)', v_early_mins), ' |'), '')
                where id = v_att.id;
              end if;
              perform public.tof_create_inquiry_draft(
                v_emp.id, p_date, 'time_off_early_exit', v_tl_end_req.id,
                v_tl_end_req.leave_start_time, v_tl_end_req.leave_end_time, v_last_time, v_early_mins,
                'الخروج المبكر قبل موعد الإجازة الزمنية'
              );
            else
              v_eval_type := 'morning_early_leave';
              v_notif_content := 'لديك مغادرة مبكرة بمقدار (' || v_early_mins || ' دقيقة) في نهاية الدوام ليوم ' ||
                v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';
              if not exists (
                select 1 from public.system_notifications
                where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
              ) then
                insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
                values (v_emp.id, 'attendance_morning_early_leave', 'تبليغ استيضاح: مغادرة مبكرة قبل نهاية الدوام', v_notif_content, false,
                  jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'early_minutes', v_early_mins));
                v_notifications_sent := v_notifications_sent + 1;
              end if;
            end if;
          end if;
        end if;

        -- البصمات الوسطى تُدقق في المحاكمة الليلية فقط عند وجود إجازة زمنية معتمدة وسط الدوام
        if v_count >= 3 then
          select * into v_time_leave
          from public.leave_requests
          where user_id = v_emp.id and status = 'approved'
            and p_date between start_date and coalesce(end_date, start_date)
            and leave_type in ('time_off', 'time_leave')
            and coalesce(time_off_subtype, 'mid_shift') = 'mid_shift'
            and leave_start_time is not null and leave_end_time is not null
          limit 1;

          if v_time_leave.id is not null then
            v_tl_end := v_time_leave.leave_end_time::time;
            declare
              v_mid_out time := ((v_punches_arr[2]->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
              v_mid_ret time := ((v_punches_arr[3]->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
              v_ret_late_mins int;
              v_mid_early_mins int;
            begin
              if v_mid_out < (v_time_leave.leave_start_time::time - interval '5 minutes')::time then
                v_mid_early_mins := greatest(1, floor(extract(epoch from (v_time_leave.leave_start_time::time - v_mid_out)) / 60)::int);
                perform public.tof_create_inquiry_draft(
                  v_emp.id, p_date, 'time_off_early_exit', v_time_leave.id,
                  v_time_leave.leave_start_time, v_time_leave.leave_end_time, v_mid_out, v_mid_early_mins,
                  'الخروج المبكر قبل موعد الإجازة الزمنية'
                );
              end if;
              if v_mid_ret > (v_tl_end + interval '5 minutes')::time and v_mid_ret < v_early_leave_limit then
                v_ret_late_mins := floor(extract(epoch from (v_mid_ret - v_tl_end)) / 60)::int;
                if v_ret_late_mins > 0 then
                  if coalesce(v_att.notes, '') not like '%عودة متأخرة من الزمنية%' then
                    update public.attendance_records
                    set notes = nullif(btrim(coalesce(notes, '') || ' | ' || format('عودة متأخرة من الزمنية (%s دقيقة)', v_ret_late_mins), ' |'), '')
                    where id = v_att.id;
                  end if;
                  perform public.tof_create_inquiry_draft(
                    v_emp.id, p_date, 'time_off_late_return', v_time_leave.id,
                    v_time_leave.leave_start_time, v_time_leave.leave_end_time, v_mid_ret, v_ret_late_mins,
                    'العودة المتأخرة من الزمنية'
                  );
                end if;
              end if;
            end;
          end if;
        end if;
      end if;

    exception when others then
      raise warning 'فشل تقييم موظف % ليوم %: %', v_emp.id, p_date, sqlerrm;
    end;
  end loop;

  return jsonb_build_object(
    'success', true,
    'date', p_date,
    'next_work_date', v_next_work_date,
    'deadline_phrase', v_deadline_phrase,
    'total_evaluated', v_total_evaluated,
    'on_time', v_on_time_count,
    'delayed', v_delayed_count,
    'early_leave', v_early_leave_count,
    'absent', v_absent_count,
    'notifications_sent', v_notifications_sent
  );
end;
$function$;

notify pgrst, 'reload schema';
commit;
