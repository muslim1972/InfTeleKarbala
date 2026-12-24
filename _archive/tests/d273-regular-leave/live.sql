set check_function_bodies=off;
-- =====DEF block_detached_employee_requests owner=postgres
CREATE OR REPLACE FUNCTION public.block_detached_employee_requests()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_status TEXT;
    v_entity TEXT;
    v_detach DATE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
BEGIN
    SELECT administrative_status, admin_status_entity, admin_status_detachment_date
    INTO v_status, v_entity, v_detach
    FROM public.profiles
    WHERE id = NEW.user_id;

    IF FOUND AND public.is_employee_detached(v_status, v_detach, v_today) THEN
        RAISE EXCEPTION '%',
            CASE v_status
                WHEN 'secondment' THEN 'مرفوض: الموظف منسب ويعمل حالياً في دائرة أخرى' || COALESCE(' (' || NULLIF(v_entity, '') || ')', '') || ' ولا يُقبل منه أي طلب.'
                WHEN 'five_year_leave' THEN 'مرفوض: الموظف مجاز إجازة 5 سنوات اعتباراً من تاريخ الانفكاك ولا يُقبل منه أي طلب.'
                WHEN 'caregiver_leave' THEN 'مرفوض: الموظف في إجازة معيل اعتباراً من تاريخ الانفكاك ولا يُقبل منه أي طلب.'
                ELSE 'مرفوض: الوضع الإداري الحالي للموظف يمنع تقديم الطلبات.'
            END;
    END IF;

    RETURN NEW;
END;
$function$
;

-- =====DEF capture_request_receipt owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.capture_request_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
 actor uuid:=auth.uid(); gov text; ref uuid; category text; target date;
 header text:=current_setting('request.headers',true);
BEGIN
 IF actor IS NULL OR nullif(header,'') IS NULL THEN RETURN NEW; END IF;
 ref:=substring(header::jsonb->>'x-client-info' FROM '^itpc-attempt/([0-9a-f-]{36})$')::uuid;
 IF ref IS NULL THEN RETURN NEW; END IF;
 SELECT governorate INTO STRICT gov FROM public.profiles WHERE id=actor;
 IF TG_TABLE_NAME='compensatory_days' THEN
   IF NEW.employee_id IS DISTINCT FROM actor OR NEW.governorate IS DISTINCT FROM gov THEN RETURN NEW; END IF;
   category:='compensation'; target:=NEW.compensatory_date;
 ELSE
   IF NEW.user_id IS DISTINCT FROM actor THEN RETURN NEW; END IF;
   IF TG_TABLE_NAME='leave_requests' THEN
     category:=CASE WHEN current_setting('request.path',true) LIKE '%/submit_time_leave_auto_converted' THEN 'time_off' ELSE NEW.leave_type::text END; target:=NEW.start_date;
   ELSIF TG_TABLE_NAME='hr_movement_requests' THEN
     IF NEW.governorate IS DISTINCT FROM gov THEN RETURN NEW; END IF;
     category:=NEW.movement_type; target:=NEW.effective_date;
   ELSE
     IF NEW.governorate IS DISTINCT FROM gov THEN RETURN NEW; END IF;
     category:='continuity';
   END IF;
 END IF;
 INSERT INTO public.request_attempts(employee,governorate,attempt,kind,target_day,happened_at,outcome,request_id)
 VALUES(actor,gov,ref,category,target,statement_timestamp(),'recorded',NEW.id)
 ON CONFLICT(employee,governorate,attempt) DO UPDATE SET
   kind=excluded.kind,target_day=excluded.target_day,happened_at=excluded.happened_at,
   received_at=excluded.received_at,outcome='recorded',problem=NULL,request_id=excluded.request_id
 WHERE request_attempts.request_id IS NULL;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN
 RAISE WARNING 'D212 receipt unavailable (%)',SQLSTATE;
 RETURN NEW;
END $function$
;

-- =====DEF cleanup_orphaned_leave_request owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.cleanup_orphaned_leave_request(p_request_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_supervisor_id UUID;
    v_status TEXT;
BEGIN
    -- 1. التأكد من وجود الطلب وجلب معرف المشرف المسجل فيه
    SELECT supervisor_id, status 
    INTO v_supervisor_id, v_status
    FROM public.leave_requests
    WHERE id = p_request_id;

    IF NOT FOUND THEN
        RETURN json_build_object('success', false, 'message', 'الطلب غير موجود أو تم حذفه مسبقاً.');
    END IF;

    -- 2. تدقيق أمني (Cybersecurity Check):
    -- منع أي مستخدم آخر من حذف الطلب باستثناء المشرف المعلق عنده هذا الإشعار
    IF auth.uid() != v_supervisor_id THEN
        RETURN json_build_object('success', false, 'message', 'إجراء مرفوض: ليس لديك صلاحية حذف هذا الطلب.');
    END IF;

    -- 3. تنفيذ الحذف النهائي للطلب لتنظيف صندوق الإشعارات
    DELETE FROM public.leave_requests WHERE id = p_request_id;

    RETURN json_build_object('success', true, 'message', 'تم حذف الطلب المعلق بنجاح.');
EXCEPTION WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'message', 'حدث خطأ غير متوقع: ' || SQLERRM);
END;
$function$
;

-- =====DEF cleanup_request_notifications_on_process owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.cleanup_request_notifications_on_process()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    -- يُفعَّل فقط عند انتقال حالة فعلية إلى (معتمد/مرفوض/ملغى)
    -- مسارات التعديل (approved → pending) لا تنظّف شيئاً
    IF (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved','rejected','canceled'))
       OR (NEW.leave_status IS DISTINCT FROM OLD.leave_status AND NEW.leave_status IN ('approved','rejected'))
       OR (NEW.cancellation_status IS DISTINCT FROM OLD.cancellation_status AND NEW.cancellation_status IN ('approved','rejected'))
       OR (NEW.cut_status IS DISTINCT FROM OLD.cut_status AND NEW.cut_status IN ('approved','rejected'))
       OR (NEW.hr_cut_status IS DISTINCT FROM OLD.hr_cut_status AND NEW.hr_cut_status IN ('approved','rejected'))
    THEN
        UPDATE public.system_notifications
        SET is_read = true
        WHERE is_read = false
          AND metadata ->> 'request_id' = NEW.id::text;
    END IF;
    RETURN NEW;
END;
$function$
;

-- =====DEF core_require_aal2_if_enrolled owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.core_require_aal2_if_enrolled()
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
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
                      AND s.created_at <= (now() - interval '48 hours')
                      AND NOT EXISTS (SELECT FROM public.app_session_presence a
                        WHERE a.session_id=s.id AND a.trusted AND a.seen_at>=now()-interval '3 minutes')
                ) THEN
                    RAISE EXCEPTION 'MFA 48h session expired' USING ERRCODE = '42501';
                END IF;
            EXCEPTION WHEN invalid_text_representation THEN
                NULL;
            END;
        END IF;
    END IF;
END;
$function$
;

-- =====DEF core_settle_request_approval owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.core_settle_request_approval(p_request_id uuid, p_approver_id uuid, p_action text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
      and (case when v_leave_type = 'time_off' then type = 'leave_request' and created_at >= now() - interval '60 days' -- D272
                else is_read = false end);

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
$function$
;

-- =====DEF evaluate_morning_shift_daily_attendance owner=postgres acl={postgres=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.evaluate_morning_shift_daily_attendance(p_date date DEFAULT (((now() AT TIME ZONE 'Asia/Baghdad'::text) - '02:00:00'::interval))::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$
;

-- =====DEF get_deputy_leave_requests owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.get_deputy_leave_requests(p_request_id uuid)
 RETURNS SETOF leave_requests
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
$function$
;

-- =====DEF get_my_admin_role owner=postgres
CREATE OR REPLACE FUNCTION public.get_my_admin_role()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case
    when admin_role = 'it_supervisor' then 'developer'
    when admin_role = 'director' then 'general'
    else admin_role
  end
  from public.profiles where id = auth.uid();
$function$
;

-- =====DEF get_service_continuity_request_for_print owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.get_service_continuity_request_for_print(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID;
    v_req RECORD;
    v_emp RECORD;
    v_sup RECORD;
    v_fin RECORD;
    v_is_authorized BOOLEAN := FALSE;
    v_effective_gross NUMERIC(12, 2);
    v_effective_net NUMERIC(12, 2);
    v_effective_nominal NUMERIC(12, 2);
BEGIN
    v_actor_id := auth.uid();
    IF v_actor_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول';
    END IF;

    SELECT * INTO v_req
    FROM public.service_continuity_requests
    WHERE id = p_request_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'طلب الاستمرارية غير موجود');
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_actor_id
          AND (
              role = 'admin'
              OR is_printer_operator = TRUE
              OR has_printer_access = TRUE
              OR admin_role::text = ANY(ARRAY['general', 'developer', 'it_supervisor', 'hr', 'hr_supervisor']::text[])
          )
    ) OR (v_req.user_id = v_actor_id) OR (v_req.supervisor_id = v_actor_id)
      OR EXISTS (
          SELECT 1 FROM public.departments d
          WHERE (d.manager_id = v_actor_id OR d.deputy_manager_id = v_actor_id)
            AND d.governorate = v_req.governorate
      )
    INTO v_is_authorized;

    IF NOT v_is_authorized THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك باستعراض بيانات هذا الكتاب للطباعة');
    END IF;

    SELECT full_name, job_number, dept_text, section_text, unit_text, gender
    INTO v_emp
    FROM public.profiles
    WHERE id = v_req.user_id;

    SELECT full_name
    INTO v_sup
    FROM public.profiles
    WHERE id = v_req.supervisor_id;

    SELECT COALESCE(nominal_salary, 0) AS nominal_salary,
           COALESCE(gross_salary, 0) AS gross_salary,
           COALESCE(net_salary, 0) AS net_salary
    INTO v_fin
    FROM public.financial_records
    WHERE user_id = v_req.user_id
    LIMIT 1;

    v_effective_nominal := COALESCE(NULLIF(v_req.nominal_salary_snapshot, 0), v_fin.nominal_salary, 0);
    v_effective_gross := COALESCE(NULLIF(v_req.gross_salary_snapshot, 0), v_fin.gross_salary, v_req.total_salary_snapshot, 0);
    -- إذا تساوى الصافي والكلي في اللقطة بالخطأ، نأخذ صافي الراتب الحقيقي من السجل المالي
    v_effective_net := CASE
        WHEN COALESCE(v_req.total_salary_snapshot, 0) > 0 AND COALESCE(v_req.total_salary_snapshot, 0) <> COALESCE(v_effective_gross, 0)
            THEN v_req.total_salary_snapshot
        WHEN COALESCE(v_fin.net_salary, 0) > 0
            THEN v_fin.net_salary
        ELSE COALESCE(v_req.total_salary_snapshot, 0)
    END;

    RETURN jsonb_build_object(
        'success', true,
        'request', jsonb_build_object(
            'id', v_req.id,
            'user_id', v_req.user_id,
            'destination_entity', v_req.destination_entity,
            'include_nominal_salary', v_req.include_nominal_salary,
            'include_total_salary', v_req.include_total_salary,
            'include_salary_details', v_req.include_salary_details,
            'nominal_salary_snapshot', v_effective_nominal,
            'total_salary_snapshot', v_effective_net,
            'net_salary_snapshot', v_effective_net,
            'gross_salary_snapshot', v_effective_gross,
            'notes', v_req.notes,
            'status', v_req.status,
            'cadre_type', COALESCE(v_req.cadre_type, 'permanent'),
            'cc_recipients', COALESCE(v_req.cc_recipients, ARRAY[]::TEXT[]),
            'supervisor_id', v_req.supervisor_id,
            'approved_by_id', v_req.approved_by_id,
            'approved_by_name', v_req.approved_by_name,
            'approved_by_title', v_req.approved_by_title,
            'rejection_reason', v_req.rejection_reason,
            'is_printed', v_req.is_printed,
            'printed_by_id', v_req.printed_by_id,
            'printed_at', v_req.printed_at,
            'official_letter_number', v_req.official_letter_number,
            'official_letter_date', v_req.official_letter_date,
            'created_at', v_req.created_at,
            'employee', jsonb_build_object(
                'full_name', v_emp.full_name,
                'job_number', v_emp.job_number,
                'dept_text', v_emp.dept_text,
                'section_text', v_emp.section_text,
                'unit_text', v_emp.unit_text,
                'gender', v_emp.gender
            ),
            'supervisor', CASE WHEN v_sup.full_name IS NOT NULL THEN jsonb_build_object('full_name', v_sup.full_name) ELSE NULL END
        )
    );
END;
$function$
;

-- =====DEF handle_leave_state_machine owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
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
        IF (auth.uid() IS DISTINCT FROM NEW.supervisor_id) AND (NOT public.is_privileged_user())
      AND NOT (coalesce(current_setting('app.trusted_leave_rpc',true),'')='true'
               AND NEW.supervisor_id IS NOT NULL AND NEW.supervisor_id=OLD.supervisor_id
               AND EXISTS (SELECT FROM public.get_deputy_leave_requests(OLD.id))) AND (COALESCE(NEW.is_mandatory, false) = false) THEN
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
$function$
;

-- =====DEF is_privileged_user owner=postgres
CREATE OR REPLACE FUNCTION public.is_privileged_user()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() 
    AND (role = 'admin' OR admin_role IS NOT NULL)
  );
END;
$function$
;

-- =====DEF log_leave_insert_history owner=postgres
CREATE OR REPLACE FUNCTION public.log_leave_insert_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_curr_balance INTEGER;
    v_prev_balance INTEGER;
    v_paid_days INTEGER;
    v_unpaid_days INTEGER;
BEGIN
    IF NEW.leave_status = 'approved' AND NEW.is_deducted = TRUE AND NEW.leave_type NOT IN ('dispatch', 'duty', 'time_off') THEN
        IF NEW.leave_type IN ('sick', 'long_sick') THEN
            SELECT sick_leaves_balance INTO v_curr_balance FROM public.financial_records WHERE user_id = NEW.user_id;
        ELSE
            SELECT remaining_leaves_balance INTO v_curr_balance FROM public.financial_records WHERE user_id = NEW.user_id;
        END IF;

        IF NEW.leave_type = 'unpaid' THEN
            v_paid_days := 0;
        ELSE
            v_unpaid_days := COALESCE(NEW.unpaid_days, 0);
            v_paid_days := NEW.days_count - v_unpaid_days;
        END IF;

        v_prev_balance := COALESCE(v_curr_balance, 0) + v_paid_days;

        INSERT INTO public.leave_history (leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at)
        VALUES (NEW.id, 'leave_approved', v_prev_balance, v_curr_balance, COALESCE(auth.uid(), NEW.user_id), NOW());
    END IF;

    RETURN NEW;
END;
$function$
;

-- =====DEF mark_continuity_printed owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.mark_continuity_printed(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_id UUID := auth.uid();
    v_req RECORD;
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
        RETURN jsonb_build_object('success', false, 'message', 'طلب الاستمرارية غير موجود');
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_actor_id
          AND (
              p.admin_role IN ('developer', 'general')
              OR (
                  (p.role = 'admin' OR p.admin_role IN ('hr', 'hr_supervisor', 'finance', 'it_supervisor') OR p.is_printer_operator = TRUE OR p.has_printer_access = TRUE)
                  AND p.governorate = v_req.governorate
              )
          )
    ) INTO v_is_authorized;

    IF NOT v_is_authorized THEN
        RAISE EXCEPTION 'غير مصرح لك بتوثيق طباعة كتب الاستمرارية' USING ERRCODE = '42501';
    END IF;

    IF COALESCE(v_req.is_printed, FALSE) THEN
        RETURN jsonb_build_object(
            'success', true,
            'already_printed', true,
            'message', 'تمت إعادة طباعة الكتاب (موثّق مسبقاً دون إشعار إضافي)'
        );
    END IF;

    UPDATE public.service_continuity_requests
    SET is_printed = TRUE,
        printed_by_id = v_actor_id,
        printed_at = NOW(),
        status = 'completed',
        updated_at = NOW()
    WHERE id = p_request_id;

    UPDATE public.system_notifications
    SET is_read = TRUE,
     metadata = metadata || jsonb_build_object('printed_by_operator',true)
    WHERE metadata->>'request_id' = p_request_id::text
      AND type = 'service_continuity_print';

    INSERT INTO public.system_notifications (
        recipient_id, sender_id, title, content, type, metadata, created_at
    ) VALUES (
        v_req.user_id,
        v_actor_id,
        'تمت الموافقة والطباعة',
        'طلبك قد اكتمل وسيصلك في البريد الداخلي بأقرب وقت',
        'success',
        jsonb_build_object(
            'request_id', p_request_id,
            'approved_by_name', v_req.approved_by_name,
            'approved_by_title', v_req.approved_by_title,
            'is_printed', true,
            'printed_at', NOW()
        ),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'already_printed', false,
        'message', 'تم توثيق طباعة الكتاب وإشعار صاحب الطلب بنجاح'
    );
END;
$function$
;

-- =====DEF modify_leave_request owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.modify_leave_request(p_request_id uuid, p_modification_type text, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_days_count integer DEFAULT NULL::integer, p_cut_date date DEFAULT NULL::date, p_cancellation_reason text DEFAULT NULL::text)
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
$function$
;

-- =====DEF my_request_push_targets owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.my_request_push_targets(p_request uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT DISTINCT n.recipient_id
 FROM public.leave_requests l
 JOIN public.profiles sender ON sender.id=l.user_id
 JOIN public.system_notifications n ON n.sender_id=l.user_id AND n.metadata->>'request_id'=l.id::text
 JOIN public.profiles dest ON dest.id=n.recipient_id AND dest.governorate=sender.governorate
 WHERE l.id=p_request AND l.user_id=auth.uid() AND n.recipient_id<>l.user_id
   AND n.type IN ('leave_request','substitute_request','leave_auto_converted')
   AND l.created_at>=now()-interval '5 minutes' AND n.created_at>=now()-interval '5 minutes'
   AND dest.is_retired IS NOT TRUE AND dest.role IN ('admin','user')
$function$
;

-- =====DEF notify_leave_deputy owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.notify_leave_deputy(l leave_requests)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
end $function$
;

-- =====DEF on_morning_leave_approval owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.on_morning_leave_approval()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status='approved' THEN RETURN NEW; END IF;
 PERFORM public.reconcile_morning_leave(NEW.id);
 RETURN NEW;
END $function$
;

-- =====DEF process_leave_approval owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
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

    
    IF v_request.is_archived IS TRUE OR v_request.modification_type IN ('canceled','cut') THEN
       RETURN jsonb_build_object('success',false,'message','استخدم قرار الإلغاء أو القطع');
    END IF;
    SELECT EXISTS(SELECT FROM public.get_deputy_leave_requests(p_request_id)) INTO v_is_deputy;

    IF v_request.supervisor_id IS DISTINCT FROM v_uid
       AND NOT v_is_deputy
       AND NOT (public.is_privileged_user() AND coalesce(v_actor_admin_role,'') IN ('developer','general','it_supervisor','hr','hr_supervisor')) THEN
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
$function$
;

-- =====DEF process_leave_modification_approval owner=postgres acl={postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}
CREATE OR REPLACE FUNCTION public.process_leave_modification_approval(p_request_id uuid, p_action text)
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

    
    PERFORM public.core_require_aal2_if_enrolled();
    IF v_req.is_archived IS TRUE OR v_req.user_id=v_uid OR v_req.modification_type IS NULL OR
      (v_req.modification_type='canceled' AND v_req.cancellation_status IS DISTINCT FROM 'pending') OR
      (v_req.modification_type='cut' AND v_req.cut_status IS DISTINCT FROM 'pending') THEN
       RETURN jsonb_build_object('success',false,'message','تعذّر اتخاذ القرار في هذه المرحلة');
    END IF;
    IF NOT coalesce(v_is_authorized,false) AND NOT EXISTS (
         SELECT FROM public.get_deputy_leave_requests(p_request_id)) THEN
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
$function$
;

-- =====DEF protect_leave_requests_columns owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.protect_leave_requests_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
;

-- =====DEF reconcile_morning_leave owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.reconcile_morning_leave(p_request uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
end $function$
;

-- =====DEF report_request_attempt owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.report_request_attempt(p_employee uuid, p_governorate text, p_ref uuid, p_kind text, p_target date, p_time timestamp with time zone, p_outcome text, p_problem text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE actor uuid:=auth.uid();
BEGIN
 PERFORM public.core_require_aal2_if_enrolled();
 IF actor IS NULL OR actor IS DISTINCT FROM p_employee OR NOT EXISTS (
   SELECT FROM public.profiles WHERE id=actor AND governorate=p_governorate AND role IN ('admin','user') AND is_retired IS NOT TRUE
 ) THEN RAISE insufficient_privilege; END IF;
 IF p_ref IS NULL OR p_time IS NULL OR p_time NOT BETWEEN now()-interval '7 days' AND now()+interval '10 minutes'
    OR (p_target IS NOT NULL AND p_target NOT BETWEEN date '2000-01-01' AND date '2100-12-31')
    OR coalesce(p_kind,'') NOT IN ('time_off','regular','long_regular','sick','long_sick','dispatch','duty','disengagement','resumption','continuity','compensation')
    OR coalesce(p_outcome,'') NOT IN ('blocked','failed','uncertain','acknowledged')
    OR coalesce(p_problem,'') NOT IN ('required','timing','schedule','manager','substitute','duration','conflict','restricted','balance','offline','network','timeout','session','permission','duplicate','limit','server','rule','incomplete','reply')
 THEN RAISE invalid_parameter_value; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(actor::text,212));
 IF (SELECT count(*) FROM public.request_attempts WHERE employee=actor AND governorate=p_governorate
     AND received_at>=now()-interval '1 minute' AND request_id IS NULL)>=30
 THEN RETURN false; END IF;
 INSERT INTO public.request_attempts(employee,governorate,attempt,kind,target_day,happened_at,outcome,problem)
 VALUES(actor,p_governorate,p_ref,p_kind,p_target,p_time,p_outcome,p_problem)
 ON CONFLICT(employee,governorate,attempt) DO UPDATE SET outcome=excluded.outcome,problem=excluded.problem,received_at=statement_timestamp()
 WHERE request_attempts.request_id IS NULL AND request_attempts.problem='incomplete';
 RETURN true;
END $function$
;

-- =====DEF resolve_shift_absence_or_penalty owner=supabase_admin
CREATE OR REPLACE FUNCTION public.resolve_shift_absence_or_penalty(p_notification_id uuid, p_decision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_notif RECORD;
    v_meta JSONB;
    v_emp_id UUID;
    v_date DATE;
    v_shift TEXT;
    v_days INT;
    v_reason TEXT;
    v_manager_name TEXT;
    v_emp_name TEXT;
    v_shift_ar TEXT;
BEGIN
    SELECT * INTO v_notif FROM public.system_notifications WHERE id = p_notification_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الإشعار غير موجود');
    END IF;

    v_meta := v_notif.metadata;
    v_emp_id := (v_meta->>'employee_id')::UUID;
    v_date := (v_meta->>'record_date')::DATE;
    v_shift := COALESCE(v_meta->>'shift_type', 'evening');
    v_days := COALESCE((v_meta->>'days_count')::INT, 1);
    v_reason := COALESCE(v_meta->>'reason', '');

    SELECT full_name INTO v_manager_name FROM public.profiles WHERE id = auth.uid();
    SELECT full_name INTO v_emp_name FROM public.profiles WHERE id = v_emp_id;

    IF v_shift = 'evening' THEN
        v_shift_ar := 'الشفت المسائي';
    ELSIF v_shift = 'night' THEN
        v_shift_ar := 'شفت الخفر';
    ELSE
        v_shift_ar := 'الشفت الصباحي';
    END IF;

    IF p_decision = 'approve_leave' THEN
        -- 1. التأكد من وجود إجازة اعتيادية معتمدة للموظف
        IF NOT EXISTS (
            SELECT 1 FROM public.leave_requests 
            WHERE user_id = v_emp_id 
              AND start_date = v_date 
              AND leave_type = 'regular' 
              AND status = 'approved'
        ) THEN
            INSERT INTO public.leave_requests (
                user_id, leave_type, start_date, end_date, days_count,
                status, leave_status, is_mandatory, with_request,
                reason, supervisor_id
            ) VALUES (
                v_emp_id, 'regular', v_date, v_date, v_days,
                'approved', 'approved', true, false,
                'اعتماد تغيب/تأخر ' || v_shift_ar || ' كإجازة اعتيادية بقرار المسؤول (' || COALESCE(v_manager_name, 'المسؤول') || ')',
                auth.uid()
            );
        ELSE
            UPDATE public.leave_requests
            SET reason = reason || ' [تم اعتمادها رسمياً كإجازة اعتيادية بقرار المسؤول: ' || COALESCE(v_manager_name, '') || ']'
            WHERE user_id = v_emp_id AND start_date = v_date AND leave_type = 'regular' AND status = 'approved';
        END IF;

        -- 2. إشعار الموظف بالعلم
        INSERT INTO public.system_notifications (
            recipient_id, sender_id, type, title, content, metadata
        ) VALUES (
            v_emp_id, auth.uid(), 'system',
            'قرار المسؤول: اعتماد إجازة اعتيادية',
            'اعتمد مسؤولك (' || COALESCE(v_manager_name, 'المسؤول المباشر') || ') عدم حضورك/تأخرك في ' || v_shift_ar || ' ليوم ' || v_date::text || ' كإجازة اعتيادية براتب، وتم خصم (' || v_days::text || ') يوم من رصيدك.',
            jsonb_build_object('type', 'absence_resolved_leave', 'date', v_date, 'days', v_days, 'shift', v_shift)
        );

        -- 3. تحديث الإشعار كمقروء
        UPDATE public.system_notifications
        SET is_read = true,
            metadata = jsonb_set(COALESCE(v_meta, '{}'::jsonb), '{resolved_decision}', '"approve_leave"')
        WHERE id = p_notification_id;

        RETURN jsonb_build_object('success', true, 'message', 'تم اعتماد الحالة كإجازة اعتيادية براتب بنجاح');

    ELSIF p_decision = 'unexcused_absence' THEN
        -- 1. إلغاء أي إجازة اعتيادية إجبارية كانت قد سُجلت لهذا الشفت
        UPDATE public.leave_requests
        SET status = 'canceled',
            leave_status = 'rejected',
            reason = reason || ' [أُلغيت بقرار المسؤول وتحولت إلى غياب رسمي بدون راتب]'
        WHERE user_id = v_emp_id AND start_date = v_date AND leave_type = 'regular' AND is_mandatory = true;

        -- 2. تحديث سجل الحضور في attendance_records ليصبح غياباً
        UPDATE public.attendance_records
        SET status = 'absent',
            notes = 'غياب غير مبرر بقرار المسؤول (' || COALESCE(v_manager_name, 'المسؤول') || ') عن ' || v_shift_ar || ' (' || v_days::text || ' يوم)'
        WHERE employee_id = v_emp_id AND (check_in::date = v_date OR created_at::date = v_date);

        -- 3. إشعار الموظف بالعلم
        INSERT INTO public.system_notifications (
            recipient_id, sender_id, type, title, content, metadata
        ) VALUES (
            v_emp_id, auth.uid(), 'system',
            'قرار المسؤول: تسجيل غياب غير مبرر',
            'قرر مسؤولك (' || COALESCE(v_manager_name, 'المسؤول المباشر') || ') تسجيل عدم حضورك/تأخرك في ' || v_shift_ar || ' ليوم ' || v_date::text || ' كغياب غير مبرر (' || v_days::text || ' يوم) بدون راتب.',
            jsonb_build_object('type', 'absence_resolved_unexcused', 'date', v_date, 'days', v_days, 'shift', v_shift)
        );

        -- 4. تحديث الإشعار كمقروء
        UPDATE public.system_notifications
        SET is_read = true,
            metadata = jsonb_set(COALESCE(v_meta, '{}'::jsonb), '{resolved_decision}', '"unexcused_absence"')
        WHERE id = p_notification_id;

        RETURN jsonb_build_object('success', true, 'message', 'تم تسجيل الحالة كغياب رسمي بدون راتب بنجاح');
    ELSE
        RETURN jsonb_build_object('success', false, 'message', 'إجراء غير معروف');
    END IF;
END;
$function$
;

-- =====DEF respond_to_substitute_request owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.respond_to_substitute_request(p_request_id uuid, p_action text, p_rejection_reason text DEFAULT NULL::text)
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
                ELSE 'وافق الزميل (' || COALESCE(v_sub_name, 'البديل') || ') على التكليف كبديل عنك لتاريخ ' || COALESCE(v_req.start_date::text, 'يُحدد لاحقاً') || '. تم الآن إرسال طلبك تلقائياً إلى ' || case when v_req.leave_type = 'time_off' then 'مدير القسم' else 'مسؤولك المباشر' end || ' للاعتماد.'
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
            jsonb_build_object('request_id', p_request_id, 'status', 'rejected', 'reason', p_rejection_reason, 'tof_roster', v_req.leave_type = 'time_off'),
            NOW()
        );

        RETURN jsonb_build_object('success', true, 'message', 'تم تسجيل اعتذارك وإشعار صاحب الطلب بنجاح.');
    END IF;
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'message', SQLERRM);
END;
$function$
;

-- =====DEF roster_evaluate_all owner=postgres
CREATE OR REPLACE FUNCTION public.roster_evaluate_all()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE e record; n int := 0; td date := (now() AT TIME ZONE 'Asia/Baghdad')::date;
BEGIN
  FOR e IN
    SELECT p.id, p.administrative_status, p.admin_status_detachment_date, p.admin_status_history
    FROM profiles p
    JOIN work_schedules w ON w.id = p.work_schedule_id
    WHERE w.type = 'roster'
      AND COALESCE(p.is_retired, false) = false
  LOOP
    IF NOT public.is_attendance_exempt(e.administrative_status, e.admin_status_detachment_date, td - 1) AND NOT public.was_administratively_detached(e.admin_status_history,td - 1) THEN
      PERFORM roster_evaluate_day(e.id, td - 1);
    END IF;
    IF NOT public.is_attendance_exempt(e.administrative_status, e.admin_status_detachment_date, td) AND NOT public.was_administratively_detached(e.admin_status_history,td) THEN
      PERFORM roster_evaluate_day(e.id, td);
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $function$
;

-- =====DEF roster_evaluate_day owner=postgres acl={postgres=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.roster_evaluate_day(p_emp uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_sched uuid; v_type text; v_from date; v_until date;
  d_today record; d_prev record;
  base timestamptz := (p_date::timestamp AT TIME ZONE 'Asia/Baghdad');
  units int := 0; parts text[] := '{}';
  kh1 boolean; prev_kh1 boolean;
  v_overlap int; v_name text;
  v_dept uuid; v_gov text; v_mgr uuid; r record;
  v_m_tl int := 0; v_e_tl int := 0; v_n_tl int := 0;
  v_eff record; v_eff_prev record;
  v_tpl_rm_start time := time '08:30';
  v_tpl_ev_start time := time '14:30';
  v_tpl_ng_start time := time '20:00';
  v_tpl_ng_end   time := time '08:00';
  v_m_iv interval; v_e_iv interval; v_n_iv interval; v_prev_n_iv interval;
  v_n_end_time text;
  v_midnight_punches int := 0;
  v_midnight_verified boolean := false;
  v_rec_id uuid;
  v_existing_raw jsonb;
  v_alert_msg text;
BEGIN
  SELECT p.work_schedule_id, p.full_name, p.department_id, p.governorate
    INTO v_sched, v_name, v_dept, v_gov FROM profiles p WHERE p.id = p_emp;
  IF v_sched IS NULL THEN RETURN jsonb_build_object('skipped','no_schedule'); END IF;
  SELECT type, valid_from, valid_until INTO v_type, v_from, v_until FROM work_schedules WHERE id = v_sched;
  IF v_type <> 'roster' OR (v_from IS NOT NULL AND p_date < v_from) OR (v_until IS NOT NULL AND p_date > v_until)
    THEN RETURN jsonb_build_object('skipped','not_roster'); END IF;

  -- فحص التفرغ الأسبوعي المعتمد في جداول العمل (2. التفرغ)
  IF EXISTS (
    SELECT 1 FROM public.employee_weekly_exemptions ewe
    WHERE ewe.employee_id = p_emp
      AND ewe.day_of_week = extract(dow FROM p_date)::int
      AND (ewe.valid_until IS NULL OR ewe.valid_until >= p_date)
  ) THEN
    RETURN jsonb_build_object('skipped', 'weekly_exemption');
  END IF;

  SELECT * INTO d_today FROM work_schedule_days WHERE schedule_id = v_sched AND day_of_week = extract(dow FROM p_date)::int;
  SELECT * INTO d_prev  FROM work_schedule_days WHERE schedule_id = v_sched AND day_of_week = extract(dow FROM p_date - 1)::int;

  -- قراءة القوالب العامة الحية من جداول العمل كمصدر حقيقة أساسي
  SELECT d.start_time INTO v_tpl_rm_start
  FROM public.work_schedules ws
  JOIN public.work_schedule_days d ON d.schedule_id = ws.id
  WHERE ws.type IS DISTINCT FROM 'roster' AND ws.type IS DISTINCT FROM 'special'
    AND ws.employee_id IS NULL AND ws.is_default = false
    AND COALESCE(d.is_rest_day, false) = false AND d.start_time IS NOT NULL
    AND NOT (lower(COALESCE(ws.name, '')) LIKE '%خفر%' OR COALESCE(d.is_night, false))
    AND NOT (lower(COALESCE(ws.name, '')) LIKE '%مسائي%' OR COALESCE(d.is_evening, false))
    AND (lower(COALESCE(ws.name, '')) LIKE '%مناوب%' OR COALESCE(ws.grace_period_minutes, 0) = 0)
  ORDER BY d.day_of_week ASC LIMIT 1;

  SELECT d.start_time INTO v_tpl_ev_start
  FROM public.work_schedules ws
  JOIN public.work_schedule_days d ON d.schedule_id = ws.id
  WHERE ws.type IS DISTINCT FROM 'roster' AND ws.type IS DISTINCT FROM 'special'
    AND ws.employee_id IS NULL
    AND COALESCE(d.is_rest_day, false) = false AND d.start_time IS NOT NULL
    AND NOT (lower(COALESCE(ws.name, '')) LIKE '%خفر%' OR COALESCE(d.is_night, false))
    AND (lower(COALESCE(ws.name, '')) LIKE '%مسائي%' OR COALESCE(d.is_evening, false))
  ORDER BY d.day_of_week ASC LIMIT 1;

  SELECT d.start_time, d.end_time INTO v_tpl_ng_start, v_tpl_ng_end
  FROM public.work_schedules ws
  JOIN public.work_schedule_days d ON d.schedule_id = ws.id
  WHERE ws.type IS DISTINCT FROM 'roster' AND ws.type IS DISTINCT FROM 'special'
    AND ws.employee_id IS NULL
    AND COALESCE(d.is_rest_day, false) = false AND d.start_time IS NOT NULL
    AND (lower(COALESCE(ws.name, '')) LIKE '%خفر%' OR COALESCE(d.is_night, false))
  ORDER BY d.day_of_week ASC LIMIT 1;

  SELECT * INTO v_eff FROM public.get_effective_work_hours(p_date, COALESCE(v_gov, 'karbala'));
  SELECT * INTO v_eff_prev FROM public.get_effective_work_hours(p_date - 1, COALESCE(v_gov, 'karbala'));

  v_m_iv := CASE
    WHEN v_eff.morning_start IS NOT NULL THEN (v_eff.morning_start + interval '30 minutes')::interval
    ELSE COALESCE(v_tpl_rm_start, time '08:30')::interval
  END;
  v_e_iv := COALESCE(v_eff.evening_start, v_tpl_ev_start, time '14:30')::interval;
  v_n_iv := COALESCE(v_eff.night_start, v_tpl_ng_start, time '20:00')::interval;
  v_prev_n_iv := COALESCE(v_eff_prev.night_start, v_tpl_ng_start, time '20:00')::interval;
  v_n_end_time := to_char(COALESCE(v_eff_prev.night_end, v_tpl_ng_end, time '08:00'), 'HH24:MI');

  SELECT coalesce(max(time_duration_minutes), 0) INTO v_m_tl FROM leave_requests
   WHERE user_id = p_emp AND status = 'approved' AND start_date = p_date
     AND leave_type = 'time_off' AND time_off_subtype = 'shift_start'
     AND (leave_start_time >= '06:00:00' AND leave_start_time < '14:00:00')
     AND coalesce(time_duration_minutes, 0) > 0;

  SELECT coalesce(max(time_duration_minutes), 0) INTO v_e_tl FROM leave_requests
   WHERE user_id = p_emp AND status = 'approved' AND start_date = p_date
     AND leave_type = 'time_off' AND time_off_subtype = 'shift_start'
     AND (leave_start_time >= '13:00:00' AND leave_start_time < '19:30:00')
     AND coalesce(time_duration_minutes, 0) > 0;

  SELECT coalesce(max(time_duration_minutes), 0) INTO v_n_tl FROM leave_requests
   WHERE user_id = p_emp AND status = 'approved' AND start_date = p_date
     AND leave_type = 'time_off' AND time_off_subtype = 'shift_start'
     AND (leave_start_time >= '18:30:00' OR leave_start_time < '06:00:00')
     AND coalesce(time_duration_minutes, 0) > 0;

  -- صباحي مناوب (حسب قالب جداول العمل أو التعديل المؤقت)
  IF coalesce(d_today.is_morning,false) THEN
    IF v_m_tl > 0 THEN
      IF now() >= base + v_m_iv + (v_m_tl || ' minutes')::interval + interval '60 minutes'
         AND NOT roster_unit_attended(p_emp, base + v_m_iv + (v_m_tl || ' minutes')::interval, interval '5 minutes') THEN
        units := units + 1; parts := array_append(parts, 'صباحي'::text);
      END IF;
    ELSIF now() >= base + v_m_iv + interval '60 minutes' AND NOT roster_unit_attended(p_emp, base + v_m_iv) THEN
      units := units + 1; parts := array_append(parts, 'صباحي'::text);
    END IF;
  END IF;

  -- مسائي مناوبين
  IF coalesce(d_today.is_evening,false) THEN
    IF v_e_tl > 0 THEN
      IF now() >= base + v_e_iv + (v_e_tl || ' minutes')::interval + interval '60 minutes'
         AND NOT roster_unit_attended(p_emp, base + v_e_iv + (v_e_tl || ' minutes')::interval, interval '5 minutes') THEN
        units := units + 1; parts := array_append(parts, 'مسائي'::text);
      END IF;
    ELSIF now() >= base + v_e_iv + interval '60 minutes' AND NOT roster_unit_attended(p_emp, base + v_e_iv) THEN
      units := units + 1; parts := array_append(parts, 'مسائي'::text);
    END IF;
  END IF;

  -- خفر النصف الأول
  IF coalesce(d_today.is_night,false) THEN
    IF v_n_tl > 0 THEN
      IF now() >= base + v_n_iv + (v_n_tl || ' minutes')::interval + interval '60 minutes' THEN
        kh1 := roster_unit_attended(p_emp, base + v_n_iv + (v_n_tl || ' minutes')::interval, interval '5 minutes');
        IF NOT kh1 THEN units := units + 1; parts := array_append(parts, ('خفر (' || to_char(COALESCE(v_eff.night_start, v_tpl_ng_start, time '20:00'), 'HH24:MI') || '-24:00)')::text); END IF;
      END IF;
    ELSIF now() >= base + v_n_iv + interval '60 minutes' THEN
      kh1 := roster_unit_attended(p_emp, base + v_n_iv);
      IF NOT kh1 THEN units := units + 1; parts := array_append(parts, ('خفر (' || to_char(COALESCE(v_eff.night_start, v_tpl_ng_start, time '20:00'), 'HH24:MI') || '-24:00)')::text); END IF;
    END IF;

    SELECT count(*) INTO v_midnight_punches
    FROM roster_real_punches(p_emp, base + interval '23 hours 15 minutes', base + interval '24 hours 45 minutes');

    IF v_midnight_punches > 0 THEN
      v_midnight_verified := true;
    ELSIF now() >= base + interval '24 hours' THEN
      SELECT id, raw_punches INTO v_rec_id, v_existing_raw
      FROM attendance_records
      WHERE employee_id = p_emp AND (created_at AT TIME ZONE 'Asia/Baghdad')::date = p_date
      ORDER BY created_at DESC LIMIT 1;

      IF v_rec_id IS NOT NULL THEN
        IF NOT (v_existing_raw::text LIKE '%لم يثبت حضور منتصف الليل%') THEN
          UPDATE attendance_records
          SET raw_punches = coalesce(raw_punches, '[]'::jsonb) || jsonb_build_object(
                'time', (base + interval '23 hours 59 minutes 59 seconds')::timestamptz,
                'notes', '(بصمة منتصف ليل افتراضية حمراء - لم يثبت حضور منتصف الليل)',
                'is_virtual', true
              ),
              admin_notes = coalesce(admin_notes || ' | ', '') || 'تنبيه تدقيق: لم يثبت الموظف حضوره عند منتصف الليل لشفت الخفر. يرجى مراجعة الكاميرات للتحقق من التواجد بالمقر.'
          WHERE id = v_rec_id;

          v_alert_msg := format('⚠️ تنبيه تدقيق: لم يثبت الموظف (%s) حضوره عند منتصف الليل لشفت الخفر لتاريخ %s. يرجى مراجعة الكاميرات.', v_name, p_date);
          FOR r IN
            SELECT id FROM profiles WHERE admin_role IN ('biometric','attendance_supervisor','general') AND governorate IS NOT DISTINCT FROM v_gov
          LOOP
            INSERT INTO system_notifications(recipient_id, title, content, type, metadata)
            VALUES (r.id, '⚠️ تدقيق حضور منتصف الليل', v_alert_msg, 'system',
                    jsonb_build_object('employee_id', p_emp, 'date', p_date, 'type', 'midnight_audit_alert'));
          END LOOP;
        END IF;
      END IF;
    END IF;
  END IF;

  -- خفر النصف الثاني (يتبع خفر الأمس)
  IF coalesce(d_prev.is_night,false) AND now() >= base + interval '1 hour' THEN
    prev_kh1 := roster_unit_attended(p_emp, (base - interval '24 hours') + v_prev_n_iv);
    IF NOT prev_kh1 AND NOT roster_unit_attended(p_emp, base, interval '30 minutes') THEN
      units := units + 1; parts := array_append(parts, ('خفر (00:00-' || v_n_end_time || ')')::text); END IF;
  END IF;

  SELECT count(*) INTO v_overlap FROM leave_requests
   WHERE user_id = p_emp AND status = 'approved' AND coalesce(is_mandatory,false) = false
     AND leave_type IN ('regular', 'sick', 'duty') AND p_date BETWEEN start_date AND coalesce(end_date, start_date);
  IF v_overlap > 0 THEN RETURN jsonb_build_object('skipped','covered_by_leave'); END IF;

  RETURN jsonb_build_object(
    'date', p_date,
    'units', units,
    'parts', parts,
    'midnight_verified', v_midnight_verified,
    'status', CASE WHEN units = 0 THEN 'present' ELSE 'uncovered_shifts' END
  );
END;
$function$
;

-- =====DEF roster_real_punches owner=postgres
CREATE OR REPLACE FUNCTION public.roster_real_punches(p_emp uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(t timestamp with time zone)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT DISTINCT (e->>'time')::timestamptz
  FROM attendance_records r, jsonb_array_elements(coalesce(r.raw_punches,'[]'::jsonb)) e
  WHERE r.employee_id = p_emp
    AND r.check_in >= p_from - interval '2 days' AND r.check_in <= p_to
    AND coalesce((e->>'is_virtual')::boolean,false) = false
    AND (e->>'time')::timestamptz >= p_from AND (e->>'time')::timestamptz <= p_to
$function$
;

-- =====DEF roster_unit_attended owner=postgres
CREATE OR REPLACE FUNCTION public.roster_unit_attended(p_emp uuid, s timestamp with time zone, p_flex interval DEFAULT '00:00:00'::interval)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE n_in int; n_before int;
BEGIN
  SELECT count(*) INTO n_in FROM roster_real_punches(p_emp, s - p_flex, s + interval '60 minutes');
  IF n_in > 0 THEN RETURN true; END IF;
  SELECT count(*) INTO n_before FROM roster_real_punches(p_emp, s - interval '24 hours', s - p_flex);
  RETURN (n_before % 2) = 1;
END $function$
;

-- =====DEF submit_attendance_record_secure owner=postgres acl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
CREATE OR REPLACE FUNCTION public.submit_attendance_record_secure(p_employee_id uuid, p_record_id uuid DEFAULT NULL::uuid, p_updates jsonb DEFAULT '{}'::jsonb, p_kiosk_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_is_privileged BOOLEAN := false;
    v_is_kiosk BOOLEAN := false;
    v_is_self_employee BOOLEAN := false;
    v_device_id UUID;
    v_device_gov TEXT;
    v_kiosk_bound BOOLEAN := false;
    v_emp_gov TEXT;
    v_emp_role TEXT;
    v_emp_dept_id UUID;
    v_emp_schedule_id UUID;
    v_emp_admin_status TEXT;
    v_emp_detach_date DATE;
    v_result JSONB;
    v_existing_record RECORD;
    v_now TIMESTAMPTZ := clock_timestamp();
    v_today_baghdad DATE := (clock_timestamp() AT TIME ZONE 'Asia/Baghdad')::date;
    v_raw_punches JSONB;
    v_last_punch JSONB;
    v_punch_count INT;
    v_client_time TIMESTAMPTZ;
    v_time_drift_seconds NUMERIC;
    v_security_note TEXT := '';
    v_sanitized_updates JSONB := COALESCE(p_updates, '{}'::jsonb);
    v_now_utc_str TEXT := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    v_allowed_status TEXT;
BEGIN
    v_caller_id := auth.uid();

    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول (Authentication required)' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(role, '') INTO v_caller_role
    FROM public.profiles
    WHERE id = v_caller_id;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id
        AND COALESCE(role, '') NOT IN ('kiosk', 'visitor')
        AND (
            role IN ('admin', 'hr_manager')
            OR admin_role IN ('general', 'developer', 'attendance_supervisor', 'biometric')
        )
    ) INTO v_is_privileged;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id AND role = 'kiosk'
    ) INTO v_is_kiosk;

    v_is_self_employee := (v_caller_id = p_employee_id AND COALESCE(v_caller_role, '') NOT IN ('kiosk', 'visitor'));

    -- Allow privileged admin, validated Kiosk, or authenticated employee punching for THEMSELVES only
    IF NOT v_is_privileged AND NOT v_is_kiosk AND NOT v_is_self_employee THEN
        RAISE EXCEPTION 'غير مصرح: لا يمكنك تسجيل بصمة لموظف آخر' USING ERRCODE = '42501';
    END IF;

    SELECT governorate, COALESCE(role, 'employee'), department_id, work_schedule_id, administrative_status, admin_status_detachment_date
    INTO v_emp_gov, v_emp_role, v_emp_dept_id, v_emp_schedule_id, v_emp_admin_status, v_emp_detach_date
    FROM public.profiles
    WHERE id = p_employee_id;

    IF NOT FOUND OR v_emp_role IN ('visitor', 'kiosk') THEN
        RAISE EXCEPTION 'غير مصرح: الموظف غير موجود أو غير مخول للبصمة' USING ERRCODE = '42501';
    END IF;

    IF public.is_attendance_exempt(v_emp_admin_status, v_emp_detach_date, v_today_baghdad) THEN
        RAISE EXCEPTION 'غير مصرح: هذا الحساب في حالة إعفاء إداري من البصمة ولا يُطالب بتسجيل البصمة اعتباراً من تاريخ الانفكاك';
    END IF;

    -- Strict Kiosk validation (device active + same governorate + location OR guest binding)
    IF v_is_kiosk AND NOT v_is_privileged THEN
        IF p_kiosk_code IS NULL OR NOT public.kiosk_device_check(p_kiosk_code) THEN
            RAISE EXCEPTION 'غير مصرح: رمز طرفية البصمة غير صالح أو موقوف' USING ERRCODE = '42501';
        END IF;

        SELECT id, governorate INTO v_device_id, v_device_gov
        FROM public.kiosk_devices
        WHERE activation_code = trim(upper(p_kiosk_code)) AND is_active = true
        LIMIT 1;

        IF v_device_gov IS NOT NULL AND v_emp_gov IS NOT NULL AND v_device_gov <> v_emp_gov THEN
            RAISE EXCEPTION 'غير مصرح: الموظف لا ينتمي إلى محافظة هذه الطرفية' USING ERRCODE = '42501';
        END IF;

        -- Server-side check: employee must either belong to one of this Kiosk's work_locations OR be an explicit guest on this Kiosk
        WITH RECURSIVE managed_depts AS (
            SELECT dept.id, dept.parent_id
            FROM public.departments dept
            WHERE dept.manager_id = p_employee_id OR dept.deputy_manager_id = p_employee_id
            UNION ALL
            SELECT c.id, c.parent_id
            FROM public.departments c
            JOIN managed_depts md ON c.parent_id = md.id
        ),
        all_authorized_depts AS (
            SELECT id FROM managed_depts
            UNION
            SELECT parent_id AS id FROM managed_depts WHERE parent_id IS NOT NULL
        ),
        emp_locs AS (
            SELECT wle.location_id
            FROM public.work_location_employees wle
            WHERE wle.employee_id = p_employee_id
            UNION
            SELECT wl.id AS location_id
            FROM public.work_locations wl
            WHERE wl.department_id IN (SELECT id FROM all_authorized_depts)
              AND wl.is_active = true
        )
        SELECT (
            EXISTS (
                SELECT 1 FROM public.kiosk_device_guests kg
                WHERE kg.device_id = v_device_id AND kg.employee_id = p_employee_id
            )
            OR EXISTS (
                SELECT 1 FROM public.kiosk_device_locations kl
                JOIN emp_locs el ON el.location_id = kl.work_location_id
                WHERE kl.device_id = v_device_id
            )
        ) INTO v_kiosk_bound;

        IF NOT COALESCE(v_kiosk_bound, false) THEN
            RAISE EXCEPTION 'غير مصرح: أنت خارج مقر عملك الرسمي المصرح به وغير مضاف كضيف على هذه الطرفية' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF NOT v_is_privileged THEN
        -- Strip mass-assignable privileged fields (C20)
        v_sanitized_updates := v_sanitized_updates
            - 'department_id'
            - 'work_schedule_id'
            - 'admin_notes'
            - 'overtime_minutes'
            - 'check_out_is_virtual'
            - 'check_out_virtual_reason';

        -- Restrict status values for non-privileged calls
        v_allowed_status := COALESCE(v_sanitized_updates->>'status', 'present');
        -- D259 roster handover
        IF v_allowed_status IN ('rest_day','present','late')
           AND EXISTS (
             SELECT FROM public.work_schedules s
             JOIN public.work_schedule_days d ON d.schedule_id=s.id
             JOIN public.work_schedule_days prev ON prev.schedule_id=s.id
             WHERE s.id=v_emp_schedule_id AND s.type='roster'
               AND d.day_of_week=extract(dow FROM v_today_baghdad)::int AND d.is_rest_day
               AND prev.day_of_week=extract(dow FROM v_today_baghdad-1)::int
               AND prev.is_night AND prev.is_rest_day IS NOT TRUE
           ) THEN
            v_allowed_status := 'rest_day';
        ELSIF v_allowed_status NOT IN ('present', 'late') THEN
            v_allowed_status := 'present';
        END IF;
        v_sanitized_updates := jsonb_set(v_sanitized_updates, '{status}', to_jsonb(v_allowed_status));

        IF p_record_id IS NOT NULL THEN
            SELECT * INTO v_existing_record
            FROM public.attendance_records
            WHERE id = p_record_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'سجل الحضور غير موجود';
            END IF;
            IF v_existing_record.employee_id <> p_employee_id THEN
                RAISE EXCEPTION 'غير مصرح: تضارب في معرّف الموظف' USING ERRCODE = '42501';
            END IF;
            IF (v_existing_record.created_at AT TIME ZONE 'Asia/Baghdad')::date <> v_today_baghdad THEN
                RAISE EXCEPTION 'غير مصرح: لا يمكن تعديل أو إضافة بصمات ليوم سابق أو لاحق' USING ERRCODE = '42501';
            END IF;
            v_sanitized_updates := v_sanitized_updates - 'check_in';
        END IF;

        IF v_sanitized_updates ? 'raw_punches' AND jsonb_typeof(v_sanitized_updates->'raw_punches') = 'array' THEN
            v_raw_punches := v_sanitized_updates->'raw_punches';
            v_punch_count := jsonb_array_length(v_raw_punches);
            IF v_punch_count > 0 THEN
                v_last_punch := v_raw_punches->(v_punch_count - 1);
                IF v_last_punch ? 'time' THEN
                    BEGIN
                        v_client_time := (v_last_punch->>'time')::timestamptz;
                        v_time_drift_seconds := abs(EXTRACT(EPOCH FROM (v_client_time - v_now)));
                        IF v_time_drift_seconds >= 90 THEN
                            v_security_note := ' [رصد اختلاف ساعة الجهاز بمقدار ' || round(v_time_drift_seconds) || ' ثانية - اعتُمد توقيت السيرفر الرسمي]';
                        END IF;
                    EXCEPTION WHEN OTHERS THEN
                        v_security_note := ' [صيغة توقيت غير صالحة - اعتُمد توقيت السيرفر الرسمي]';
                    END;
                END IF;
                v_last_punch := jsonb_set(v_last_punch, '{time}', to_jsonb(v_now_utc_str));
                v_raw_punches := jsonb_set(v_raw_punches, ARRAY[(v_punch_count - 1)::text], v_last_punch);
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{raw_punches}', v_raw_punches);
            END IF;
        END IF;

        IF p_record_id IS NULL THEN
            IF v_sanitized_updates ? 'check_in' AND v_sanitized_updates->>'check_in' IS NOT NULL THEN
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{check_in}', to_jsonb(v_now_utc_str));
            END IF;
        ELSE
            IF v_sanitized_updates ? 'check_out' AND v_sanitized_updates->>'check_out' IS NOT NULL THEN
                IF v_existing_record.check_out IS NULL OR (v_sanitized_updates->>'check_out')::timestamptz <> v_existing_record.check_out THEN
                    v_sanitized_updates := jsonb_set(v_sanitized_updates, '{check_out}', to_jsonb(v_now_utc_str));
                END IF;
            END IF;
            IF v_sanitized_updates ? 'time_leave_out' AND v_sanitized_updates->>'time_leave_out' IS NOT NULL THEN
                IF v_existing_record.time_leave_out IS NULL THEN
                    v_sanitized_updates := jsonb_set(v_sanitized_updates, '{time_leave_out}', to_jsonb(v_now_utc_str));
                END IF;
            END IF;
            IF v_sanitized_updates ? 'time_leave_return' AND v_sanitized_updates->>'time_leave_return' IS NOT NULL THEN
                IF v_existing_record.time_leave_return IS NULL THEN
                    v_sanitized_updates := jsonb_set(v_sanitized_updates, '{time_leave_return}', to_jsonb(v_now_utc_str));
                END IF;
            END IF;
        END IF;

        IF v_security_note <> '' THEN
            IF v_sanitized_updates ? 'notes' AND v_sanitized_updates->>'notes' IS NOT NULL THEN
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{notes}', to_jsonb((v_sanitized_updates->>'notes') || v_security_note));
            ELSE
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{notes}', to_jsonb(v_security_note));
            END IF;
        END IF;
    END IF;

    IF p_record_id IS NOT NULL THEN
        UPDATE public.attendance_records
        SET
            check_in = CASE WHEN v_sanitized_updates ? 'check_in' THEN (v_sanitized_updates->>'check_in')::timestamptz ELSE check_in END,
            check_out = CASE WHEN v_sanitized_updates ? 'check_out' THEN (v_sanitized_updates->>'check_out')::timestamptz ELSE check_out END,
            check_in_location = CASE WHEN v_sanitized_updates ? 'check_in_location' THEN v_sanitized_updates->>'check_in_location' ELSE check_in_location END,
            check_out_location = CASE WHEN v_sanitized_updates ? 'check_out_location' THEN v_sanitized_updates->>'check_out_location' ELSE check_out_location END,
            check_in_verified_by_biometric = CASE WHEN v_sanitized_updates ? 'check_in_verified_by_biometric' THEN (v_sanitized_updates->>'check_in_verified_by_biometric')::boolean ELSE check_in_verified_by_biometric END,
            check_out_verified_by_biometric = CASE WHEN v_sanitized_updates ? 'check_out_verified_by_biometric' THEN (v_sanitized_updates->>'check_out_verified_by_biometric')::boolean ELSE check_out_verified_by_biometric END,
            check_in_device_id = CASE WHEN v_sanitized_updates ? 'check_in_device_id' THEN v_sanitized_updates->>'check_in_device_id' ELSE check_in_device_id END,
            check_out_device_id = CASE WHEN v_sanitized_updates ? 'check_out_device_id' THEN v_sanitized_updates->>'check_out_device_id' ELSE check_out_device_id END,
            check_in_snapshot_url = CASE WHEN v_sanitized_updates ? 'check_in_snapshot_url' THEN v_sanitized_updates->>'check_in_snapshot_url' ELSE check_in_snapshot_url END,
            check_out_snapshot_url = CASE WHEN v_sanitized_updates ? 'check_out_snapshot_url' THEN v_sanitized_updates->>'check_out_snapshot_url' ELSE check_out_snapshot_url END,
            time_leave_out = CASE WHEN v_sanitized_updates ? 'time_leave_out' THEN (v_sanitized_updates->>'time_leave_out')::timestamptz ELSE time_leave_out END,
            time_leave_return = CASE WHEN v_sanitized_updates ? 'time_leave_return' THEN (v_sanitized_updates->>'time_leave_return')::timestamptz ELSE time_leave_return END,
            time_leave_out_2 = CASE WHEN v_sanitized_updates ? 'time_leave_out_2' THEN (v_sanitized_updates->>'time_leave_out_2')::timestamptz ELSE time_leave_out_2 END,
            time_leave_return_2 = CASE WHEN v_sanitized_updates ? 'time_leave_return_2' THEN (v_sanitized_updates->>'time_leave_return_2')::timestamptz ELSE time_leave_return_2 END,
            raw_punches = CASE WHEN v_sanitized_updates ? 'raw_punches' THEN v_sanitized_updates->'raw_punches' ELSE raw_punches END,
            status = CASE WHEN v_sanitized_updates ? 'status' THEN v_sanitized_updates->>'status' ELSE status END,
            notes = CASE WHEN v_sanitized_updates ? 'notes' THEN v_sanitized_updates->>'notes' ELSE notes END,
            admin_notes = CASE WHEN v_sanitized_updates ? 'admin_notes' THEN v_sanitized_updates->>'admin_notes' ELSE admin_notes END,
            overtime_minutes = CASE WHEN v_sanitized_updates ? 'overtime_minutes' THEN (v_sanitized_updates->>'overtime_minutes')::integer ELSE overtime_minutes END,
            is_device_pending = CASE WHEN v_sanitized_updates ? 'is_device_pending' THEN (v_sanitized_updates->>'is_device_pending')::boolean ELSE is_device_pending END,
            check_out_is_virtual = CASE WHEN v_sanitized_updates ? 'check_out_is_virtual' THEN (v_sanitized_updates->>'check_out_is_virtual')::boolean ELSE check_out_is_virtual END,
            check_out_virtual_reason = CASE WHEN v_sanitized_updates ? 'check_out_virtual_reason' THEN v_sanitized_updates->>'check_out_virtual_reason' ELSE check_out_virtual_reason END,
            updated_at = v_now
        WHERE id = p_record_id
        RETURNING to_jsonb(attendance_records.*) INTO v_result;
    ELSE
        INSERT INTO public.attendance_records (
            employee_id, department_id, work_schedule_id,
            check_in, check_out, check_in_location, check_out_location,
            check_in_verified_by_biometric, check_out_verified_by_biometric,
            check_in_device_id, check_out_device_id,
            check_in_snapshot_url, check_out_snapshot_url,
            time_leave_out, time_leave_return, time_leave_out_2, time_leave_return_2,
            raw_punches, status, notes, admin_notes, overtime_minutes, is_device_pending
        ) VALUES (
            p_employee_id,
            COALESCE(NULLIF(v_sanitized_updates->>'department_id', '')::uuid, v_emp_dept_id),
            COALESCE(NULLIF(v_sanitized_updates->>'work_schedule_id', '')::uuid, v_emp_schedule_id),
            (v_sanitized_updates->>'check_in')::timestamptz,
            (v_sanitized_updates->>'check_out')::timestamptz,
            v_sanitized_updates->>'check_in_location',
            v_sanitized_updates->>'check_out_location',
            COALESCE((v_sanitized_updates->>'check_in_verified_by_biometric')::boolean, false),
            COALESCE((v_sanitized_updates->>'check_out_verified_by_biometric')::boolean, false),
            v_sanitized_updates->>'check_in_device_id',
            v_sanitized_updates->>'check_out_device_id',
            v_sanitized_updates->>'check_in_snapshot_url',
            v_sanitized_updates->>'check_out_snapshot_url',
            (v_sanitized_updates->>'time_leave_out')::timestamptz,
            (v_sanitized_updates->>'time_leave_return')::timestamptz,
            (v_sanitized_updates->>'time_leave_out_2')::timestamptz,
            (v_sanitized_updates->>'time_leave_return_2')::timestamptz,
            COALESCE(v_sanitized_updates->'raw_punches', '[]'::jsonb),
            COALESCE(v_sanitized_updates->>'status', 'present'),
            v_sanitized_updates->>'notes',
            v_sanitized_updates->>'admin_notes',
            COALESCE((v_sanitized_updates->>'overtime_minutes')::integer, 0),
            COALESCE((v_sanitized_updates->>'is_device_pending')::boolean, false)
        )
        RETURNING to_jsonb(attendance_records.*) INTO v_result;
    END IF;

    RETURN v_result;
END;
$function$
;

-- =====DEF submit_typed_leave_request owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin,service_role=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.submit_typed_leave_request(p_leave_type text, p_start_date date, p_end_date date, p_days_count integer, p_reason text, p_supervisor_id uuid, p_approval_chain uuid[], p_time_duration_minutes integer DEFAULT NULL::integer, p_destination text DEFAULT NULL::text, p_with_pay boolean DEFAULT true, p_supporting_image_urls text[] DEFAULT '{}'::text[], p_time_off_subtype text DEFAULT NULL::text, p_with_request boolean DEFAULT true, p_leave_start_time time without time zone DEFAULT NULL::time without time zone, p_leave_end_time time without time zone DEFAULT NULL::time without time zone, p_substitute_id uuid DEFAULT NULL::uuid)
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
$function$
;

-- =====DEF tof_is_director owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.tof_is_director(p_uid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  select case when p_uid is null then false else exists (
    select 1 from public.profiles p
    where p.id = p_uid and coalesce(p.admin_role, '') = 'director'
  ) end;
$function$
;

-- =====DEF tof_on_punch_trigger owner=supabase_admin
CREATE OR REPLACE FUNCTION public.tof_on_punch_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
        set status = 'canceled', time_duration_minutes = 0,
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
$function$
;

-- =====DEF tof_real_punches owner=supabase_admin
CREATE OR REPLACE FUNCTION public.tof_real_punches(p_raw jsonb)
 RETURNS SETOF timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  select (e->>'time')::timestamptz from jsonb_array_elements(case when jsonb_typeof(p_raw) = 'array' then p_raw else '[]' end) e
  where coalesce((e->>'is_virtual')::boolean, false) = false and coalesce(e->>'notes', '') not like '%افتراضي%' and e ? 'time';
$function$
;

-- =====DEF tof_resolve_approvers owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.tof_resolve_approvers(p_uid uuid)
 RETURNS TABLE(lead_id uuid, alternate_id uuid, anchor_label text, anchor_dept_id uuid, is_director boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
$function$
;

-- =====DEF tof_roster_context owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.tof_roster_context(p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); a record;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not public.tof_is_roster(v_uid) then return jsonb_build_object('is_roster', false); end if;
  select * into a from public.tof_my_approvers() limit 1;
  return jsonb_build_object(
    'is_roster', true, 'is_director', coalesce(a.is_director, false),
    'anchor_label', a.anchor_label, 'lead_id', a.lead_id, 'lead_name', a.lead_name, 'alternate_name', a.alternate_name,
    'blocks', coalesce((select jsonb_agg(to_jsonb(b) order by b.start_at) from public.tof_roster_blocks(v_uid, p_date) b), '[]'),
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
        'id', l.id, 'start_date', l.start_date, 'subtype', l.time_off_subtype, 'start_time', l.leave_start_time,
        'end_time', l.leave_end_time, 'minutes', l.time_duration_minutes, 'status', l.status,
        'substitute_status', l.substitute_status, 'substitute_name', s.full_name,
        'cancellation_status', l.cancellation_status) order by l.start_date, l.leave_start_time)
      from public.leave_requests l left join public.profiles s on s.id = l.substitute_id
      where l.user_id = v_uid and l.leave_type = 'time_off' and l.start_date between p_date and p_date + 1
        and l.status in ('pending', 'approved') and coalesce(l.cancellation_status, '') <> 'approved'), '[]'));
end $function$
;

-- =====DEF tof_roster_retry_data owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.tof_roster_retry_data(p_request uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  select jsonb_build_object('date', l.start_date, 'subtype', l.time_off_subtype,
    'time', to_char(case l.time_off_subtype when 'shift_start' then l.leave_end_time else l.leave_start_time end, 'HH24:MI'))
  from public.leave_requests l
  where l.id = p_request and l.user_id = auth.uid() and l.leave_type = 'time_off' and l.substitute_status = 'rejected';
$function$
;

-- =====DEF tof_roster_submit owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.tof_roster_submit(p_date date, p_block_key text, p_subtype text, p_time time without time zone, p_substitute_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_me public.profiles%rowtype; v_sub public.profiles%rowtype;
  b record; a record;
  v_s timestamp; v_e timestamp; v_day date; v_mins int; v_used int; v_id uuid;
  v_label text; v_reason text;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into v_me from public.profiles where id = v_uid;
  if not found or coalesce(v_me.role, '') in ('kiosk', 'visitor') then
    raise exception 'حساب الخدمة غير مخوّل لتقديم طلبات إجازة' using errcode = '42501';
  end if;
  if public.tof_is_director(v_uid) then
    return jsonb_build_object('success', false, 'message', 'مدير المديرية معفى كلياً من تبعات البصمة والإجازات الزمنية.');
  end if;
  if not public.tof_is_roster(v_uid) then
    return jsonb_build_object('success', false, 'message', 'هذا النموذج خاص بالمناوبين');
  end if;
  if p_date is null or p_time is null or p_subtype is null or p_subtype not in ('shift_start', 'shift_end') then
    return jsonb_build_object('success', false, 'message', 'يرجى تحديد التاريخ والساعة ونوع الزمنية (بداية الدوام أو نهايته)');
  end if;
  if v_me.is_retired is true and (v_me.retirement_date is null or p_date >= v_me.retirement_date) then
    return jsonb_build_object('success', false, 'message', 'الحساب محال للتقاعد ولا يمكن تقديم طلبات إجازة زمنية');
  end if;

  -- طلبان متزامنان لنفس الموظف لا يتجاوزان السقف معاً
  perform pg_advisory_xact_lock(hashtext('tof:' || v_uid::text));

  select * into b from public.tof_roster_blocks(v_uid, p_date) x where x.block_key = p_block_key;
  if not found then
    return jsonb_build_object('success', false, 'message', 'تغيّر جدول المناوبة لهذا اليوم. أعد اختيار التاريخ.');
  end if;

  if p_subtype = 'shift_start' then
    if not b.can_start then
      return jsonb_build_object('success', false, 'code', 'TOF_CONNECTED', 'message', format(
        'أنت لست في بداية مناوباتك المتصلة، فقد بدأت %s الساعة %s.', b.start_at::date, to_char(b.start_at, 'HH24:MI')));
    end if;
    v_s := b.start_at; v_e := v_s::date + p_time;
    if v_e <= v_s then v_e := v_e + interval '1 day'; end if;
  else
    if not b.can_end then
      return jsonb_build_object('success', false, 'code', 'TOF_CONNECTED', 'message', format(
        'أنت لست في نهاية مناوباتك المتصلة، فهي تستمر حتى %s الساعة %s.', b.end_at::date, to_char(b.end_at, 'HH24:MI')));
    end if;
    v_e := b.end_at; v_s := v_e::date + p_time;
    if v_s >= v_e then v_s := v_s - interval '1 day'; end if;
  end if;

  v_mins := floor(extract(epoch from (v_e - v_s)) / 60)::int;
  select coalesce(sum(l.time_duration_minutes), 0)::int into v_used from public.leave_requests l
   where l.user_id = v_uid and l.leave_type = 'time_off' and l.status in ('pending', 'approved')
     and coalesce(l.cancellation_status, '') <> 'approved'
     and l.start_date + l.leave_start_time >= b.start_at and l.start_date + l.leave_start_time < b.end_at;
  if v_mins < 1 or v_mins > 120 or v_mins + v_used > 120 then
    return jsonb_build_object('success', false, 'code', 'TOF_LIMIT', 'message', 'أعلى وقت مسموح به للزمنية هو ساعتان في المناوبة الواحدة.');
  end if;
  if v_s < b.start_at or v_e > b.end_at or v_s::date <> v_e::date then
    return jsonb_build_object('success', false, 'message', 'الوقت المطلوب خارج حدود المناوبة');
  end if;
  v_day := v_s::date;

  if exists (select 1 from public.leave_requests l where l.user_id = v_uid and l.leave_type = 'time_off' and l.start_date = v_day
       and l.status in ('pending', 'approved') and coalesce(l.cancellation_status, '') <> 'approved'
       and l.leave_start_time < v_e::time and l.leave_end_time > v_s::time) then
    return jsonb_build_object('success', false, 'message', 'الفترة المطلوبة تتداخل مع إجازة زمنية مسجلة');
  end if;
  if exists (select 1 from public.leave_requests l where l.user_id = v_uid
       and l.leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch') and l.status in ('pending', 'approved')
       and coalesce(l.cancellation_status, '') <> 'approved' and v_day between l.start_date and coalesce(l.end_date, l.start_date)) then
    return jsonb_build_object('success', false, 'message', 'لديك إجازة أو إيفاد يغطي هذا اليوم');
  end if;

  if p_substitute_id is null then
    return jsonb_build_object('success', false, 'message', 'يلزم تحديد موظف بديل حتى لا يبقى مقر العمل فارغاً');
  end if;
  select * into v_sub from public.profiles where id = p_substitute_id;
  if not found or v_sub.id = v_uid or coalesce(v_sub.role, '') in ('kiosk', 'visitor') or v_sub.is_retired is true
     or coalesce(v_sub.administrative_status, '') <> ''
     or coalesce(nullif(btrim(v_sub.governorate), ''), 'karbala') <> coalesce(nullif(btrim(v_me.governorate), ''), 'karbala') then
    return jsonb_build_object('success', false, 'message', 'الموظف البديل المحدد غير صالح. اختر موظفاً مباشراً من نفس المحافظة.');
  end if;
  if exists (select 1 from public.leave_requests l where l.user_id = p_substitute_id and l.status = 'approved'
       and l.leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch')
       and coalesce(l.cancellation_status, '') <> 'approved' and v_day between l.start_date and coalesce(l.end_date, l.start_date)) then
    return jsonb_build_object('success', false, 'message', 'الموظف البديل مجاز في هذا اليوم. اختر بديلاً آخر.');
  end if;

  select * into a from public.tof_resolve_approvers(v_uid) limit 1;
  if a.lead_id is null then
    return jsonb_build_object('success', false, 'message', 'لم يُحدد مدير القسم أو بديله في الهيكلية. راجع الإدارة.');
  end if;

  v_label := case p_subtype when 'shift_start' then 'بداية الدوام' else 'نهاية الدوام' end;
  v_reason := format('(نوع الزمنية: %s | مناوبة: %s%s | التاريخ: %s | من %s إلى %s | المدة: %s دقيقة | البديل: %s)',
    v_label, b.label, case when b.scheduled then '' else ' — خارج جدول المناوبة' end, v_day,
    to_char(v_s, 'HH24:MI'), to_char(v_e, 'HH24:MI'), v_mins, coalesce(v_sub.full_name, 'موظف'));
  if nullif(btrim(coalesce(p_reason, '')), '') is not null then v_reason := left(v_reason || ' — ' || btrim(p_reason), 1000); end if;

  insert into public.leave_requests (user_id, leave_type, start_date, end_date, days_count, reason, supervisor_id,
    approval_chain, tof_deputy_id, current_approval_step, time_duration_minutes, with_pay, supporting_image_urls,
    status, leave_status, time_off_subtype, with_request, leave_start_time, leave_end_time, substitute_id, substitute_status, created_at)
  values (v_uid, 'time_off', v_day, v_day, 1, v_reason, a.lead_id, array[a.lead_id], a.alternate_id, 1, v_mins, true, '{}',
    'pending', 'pending', p_subtype, true, v_s::time, v_e::time, p_substitute_id, 'pending', now())
  returning id into v_id;

  insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
  values (p_substitute_id, v_uid, 'substitute_request', '📋 طلب تكليف كبديل لموظف مجاز',
    format('طلب منك الزميل (%s) أن تكون بديلاً عنه أثناء إجازته (%s) لتاريخ %s من %s إلى %s. يرجى الموافقة أو الاعتذار.',
      coalesce(v_me.full_name, 'موظف'), v_label, v_day, to_char(v_s, 'HH24:MI'), to_char(v_e, 'HH24:MI')),
    jsonb_build_object('request_id', v_id, 'leave_type', 'time_off', 'time_off_subtype', p_subtype, 'start_date', v_day,
      'end_date', v_day, 'requester_id', v_uid, 'requester_name', coalesce(v_me.full_name, 'موظف'),
      'is_substitute_action', true, 'tof_roster', true), now());

  return jsonb_build_object('success', true, 'request_id', v_id, 'minutes', v_mins, 'date', v_day,
    'message', format('أُرسل الطلب إلى البديل (%s). بعد موافقته يصل إلى مدير %s وبديله.', v_sub.full_name, coalesce(a.anchor_label, 'القسم')));
end $function$
;

-- =====DEF tof_stamp_decider owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.tof_stamp_decider()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
begin
  if new.status in ('approved', 'rejected') and old.status is distinct from new.status and auth.uid() is not null then
    new.decided_by := auth.uid();
  end if;
  return new;
end $function$
;

-- =====DEF tof_submit_morning owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.tof_submit_morning(p_date date, p_subtype text, p_start time without time zone, p_end time without time zone, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  perform pg_advisory_xact_lock(hashtext('tof:' || v_uid::text));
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
end $function$
;

-- =====DEF tof_substitute_push_targets owner=supabase_admin acl={supabase_admin=X/supabase_admin,authenticated=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.tof_substitute_push_targets(p_request uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  select x.id from public.leave_requests l
  cross join lateral (values (l.user_id, true), (l.supervisor_id, l.substitute_status = 'approved'),
                             (l.tof_deputy_id, l.substitute_status = 'approved')) x(id, ok)
  where l.id = p_request and l.substitute_id = auth.uid() and l.leave_type = 'time_off'
    and l.substitute_action_at >= now() - interval '5 minutes' and x.ok and x.id is not null and x.id <> auth.uid();
$function$
;

-- =====DEF trg_fn_accumulate_time_off owner=postgres
CREATE OR REPLACE FUNCTION public.trg_fn_accumulate_time_off()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
;

-- =====DEF trg_fn_fanout_duty_notif_to_deputy owner=supabase_admin acl={supabase_admin=X/supabase_admin}
CREATE OR REPLACE FUNCTION public.trg_fn_fanout_duty_notif_to_deputy()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
END $function$
;

CREATE OR REPLACE FUNCTION public.convert_cumulative_time()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare f record; v_days int; v_id uuid; v_gov text; v_err text; v_today date := (now() at time zone 'Asia/Baghdad')::date;
begin
  for f in select user_id, cumulative_minutes_remaining as mins from public.financial_records
           where cumulative_minutes_remaining >= 420 for update skip locked
  loop
    select coalesce(nullif(btrim(governorate), ''), 'karbala') into v_gov from public.profiles where id = f.user_id;
    begin
      v_days := f.mins / 420;
      insert into public.leave_requests (user_id, leave_type, start_date, end_date, days_count, status, leave_status, reason, is_deducted, converted_to_cumulative, created_at)
      values (f.user_id, 'cumulative_time', v_today, v_today, v_days, 'approved', 'approved', 'تحويل تلقائي للزمنيات المتراكمة (كل 7 ساعات = يوم)', true, true, now())
      returning id into v_id;
      update public.leave_requests set converted_to_cumulative = true
       where user_id = f.user_id and leave_type = 'time_off' and is_deducted = true and converted_to_cumulative = false;
      insert into public.leaves_details (user_id, year, leave_type, start_date, end_date, duration, created_at)
      values (f.user_id, extract(year from v_today)::int, 'cumulative_time', v_today, v_today, v_days, now());
      update public.financial_records set cumulative_minutes_remaining = f.mins % 420,
        remaining_leaves_balance = remaining_leaves_balance - v_days, last_modified_at = now() where user_id = f.user_id;
      insert into public.leave_history (leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at)
      select v_id, 'cumulative_time_converted', remaining_leaves_balance + v_days, remaining_leaves_balance, f.user_id, now()
      from public.financial_records where user_id = f.user_id;
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
      select p.id, f.user_id, 'system_alert', 'تحويل زمنيات تراكمية',
        'تم تحويل ' || v_days || ' يوم إجازة اعتيادية للموظف لاكتمال ' || (v_days * 7) || ' ساعات زمنية.',
        jsonb_build_object('request_id', v_id, 'leave_type', 'cumulative_time', 'days', v_days), now()
      from public.profiles p where (p.role = 'admin' or p.admin_role = 'hr_supervisor') and coalesce(nullif(btrim(p.governorate), ''), 'karbala') = v_gov;
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
      values (f.user_id, f.user_id, 'system_alert', 'تحويل زمنياتك التراكمية إلى إجازة',
        'تم اكتمال ' || (v_days * 7) || ' ساعات من رصيد زمنياتك، وحُوِّلت تلقائياً إلى ' || v_days || ' يوم إجازة اعتيادية وخُصمت من رصيدك.',
        jsonb_build_object('request_id', v_id, 'leave_type', 'cumulative_time', 'days', v_days), now());
    exception when others then
      v_err := sqlerrm;
      raise warning 'convert_cumulative_time: % (%)', f.user_id, v_err;
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
      select p.id, f.user_id, 'system_alert', 'سجل مالي يحتاج تصحيحاً',
        'تعذر تحويل الزمنيات المتراكمة للموظف (' || coalesce(e.full_name, '') || '). راجع سجله المالي ورصيد إجازاته: ' || v_err,
        jsonb_build_object('employee_id', f.user_id, 'kind', 'cumulative_failed'), now()
      from public.profiles p join public.profiles e on e.id = f.user_id
      where p.admin_role in ('hr', 'hr_supervisor', 'developer') and coalesce(nullif(btrim(p.governorate), ''), 'karbala') = v_gov
        and not exists (select 1 from public.system_notifications n where n.recipient_id = p.id
          and n.metadata->>'kind' = 'cumulative_failed' and n.metadata->>'employee_id' = f.user_id::text and n.is_read is false);
    end;
  end loop;
end $function$
;
CREATE OR REPLACE FUNCTION public.process_hr_leave_cut(p_request_id uuid, p_actual_days integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_request RECORD;
    v_refund_days INTEGER;
    v_new_end_date DATE;
    v_previous_balance INTEGER;
    v_new_balance INTEGER;
    v_leave_year INTEGER;
BEGIN
    SELECT * INTO v_request 
    FROM public.leave_requests 
    WHERE id = p_request_id AND cut_status = 'approved' AND hr_cut_status = 'pending';

    IF v_request IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'Request not found or not in correct state.');
    END IF;

    -- التعديل هنا ( > بدلاً من >= ) ليسمح بأن يكون عدد الأيام المعاد مطابقاً لمدة الإجازة
    IF p_actual_days > v_request.days_count THEN
        RETURN jsonb_build_object('success', false, 'message', 'يجب أن يكون عدد الأيام الفعلي أقل من أو يساوي أيام الإجازة الأصلية.');
    END IF;

    IF p_actual_days < 0 THEN
        RETURN jsonb_build_object('success', false, 'message', 'لا يمكن أن يكون عدد الأيام بالسالب.');
    END IF;

    v_refund_days := v_request.days_count - p_actual_days;
    
    -- If they came back on cut_date, the new end_date is cut_date - 1 day.
    IF v_request.cut_date IS NOT NULL THEN
        v_new_end_date := v_request.cut_date - INTERVAL '1 day';
    ELSE
        -- Fallback if cut_date is somehow null, calculate from start + actual days
        v_new_end_date := v_request.start_date + (p_actual_days - 1) * INTERVAL '1 day';
    END IF;
    
    IF p_actual_days = 0 THEN
        v_new_end_date := v_request.start_date; -- Just safe fallback
    END IF;

    -- Get balance
    SELECT remaining_leaves_balance INTO v_previous_balance
    FROM public.financial_records
    WHERE user_id = v_request.user_id;

    -- Update balance
    UPDATE public.financial_records
    SET remaining_leaves_balance = remaining_leaves_balance + v_refund_days,
        last_modified_at = NOW()
    WHERE user_id = v_request.user_id;

    v_new_balance := COALESCE(v_previous_balance, 0) + v_refund_days;

    -- Update Request (تعديل طفيف للحفاظ على cut_status كدليل وتغيير الحالة العامة للقطع الكاملات)
    -- IF they canceled everything (actual is 0) we mark the leave as canceled entirely or keep cut
    IF p_actual_days = 0 THEN
        UPDATE public.leave_requests
        SET hr_cut_status = 'approved', leave_status = 'approved' -- Keep it approved to avoid constraints, cut_status handles reporting
        WHERE id = p_request_id;
        
        DELETE FROM public.leaves_details WHERE user_id = v_request.user_id AND start_date = v_request.start_date AND duration = v_request.days_count;
    ELSE
        UPDATE public.leave_requests
        SET hr_cut_status = 'approved', days_count = p_actual_days, end_date = v_new_end_date
        WHERE id = p_request_id;

        UPDATE public.leaves_details SET duration = p_actual_days, end_date = v_new_end_date
        WHERE user_id = v_request.user_id AND start_date = v_request.start_date AND duration = v_request.days_count;
    END IF;

    -- Update Yearly Records
    v_leave_year := CAST(EXTRACT(YEAR FROM v_request.start_date) AS INTEGER);
    UPDATE public.yearly_records
    SET leaves_taken = GREATEST(COALESCE(leaves_taken, 0) - v_refund_days, 0),
        updated_at = NOW(), last_modified_at = NOW()
    WHERE user_id = v_request.user_id AND year = v_leave_year;

    -- Log History
    INSERT INTO public.leave_history (leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at)
    VALUES (p_request_id, 'hr_approved_cut', v_previous_balance, v_new_balance, auth.uid(), NOW());

    RETURN jsonb_build_object('success', true, 'message', 'تم تنفيذ قطع الإجازة بنجاح واسترداد ' || v_refund_days || ' يوم إلى رصيد الموظف.');
END;
$function$
;
CREATE OR REPLACE FUNCTION public.process_leave_cancellation(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_request RECORD;
    v_previous_balance INTEGER;
    v_new_balance INTEGER;
    v_leave_year INTEGER;
BEGIN
    -- [الحارس الحديدي]: فقط المدراء أو شؤون الموظفين يمكنهم تنفيذ الإلغاء الفعلي
    IF NOT public.is_privileged_user() THEN
        RAISE EXCEPTION 'غير مصرح: هذه العملية تتطلب صلاحيات إدارية.';
    END IF;

    SELECT * INTO v_request 
    FROM public.leave_requests 
    WHERE id = p_request_id AND cancellation_status = 'pending';

    IF v_request IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'لم يتم العثور على طلب إلغاء معلق.');
    END IF;

    -- قراءة وتحديث الرصيد المالي
    SELECT remaining_leaves_balance INTO v_previous_balance
    FROM public.financial_records WHERE user_id = v_request.user_id;

    UPDATE public.financial_records
    SET remaining_leaves_balance = remaining_leaves_balance + v_request.days_count,
        last_modified_at = NOW()
    WHERE user_id = v_request.user_id;

    v_new_balance := COALESCE(v_previous_balance, 0) + v_request.days_count;

    -- تحديث الحالات
    UPDATE public.leave_requests
    SET cancellation_status = 'approved', status = 'canceled', leave_status = 'canceled'
    WHERE id = p_request_id;

    -- تنظيف سجلات التمتع
    DELETE FROM public.leaves_details
    WHERE user_id = v_request.user_id AND start_date = v_request.start_date;

    -- تحديث الإحصائيات السنوية
    v_leave_year := CAST(EXTRACT(YEAR FROM v_request.start_date) AS INTEGER);
    UPDATE public.yearly_records
    SET leaves_taken = GREATEST(COALESCE(leaves_taken, 0) - v_request.days_count, 0),
        updated_at = NOW()
    WHERE user_id = v_request.user_id AND year = v_leave_year;

    -- توثيق التاريخ (Audit Trail)
    INSERT INTO public.leave_history (leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at)
    VALUES (p_request_id, 'leave_canceled', v_previous_balance, v_new_balance, auth.uid(), NOW());

    RETURN jsonb_build_object('success', true, 'message', 'تم إلغاء الإجازة واسترداد الرصيد.');
END;
$function$
;
CREATE OR REPLACE FUNCTION public.submit_leave_request(p_start_date date, p_end_date date, p_days_count integer, p_reason text, p_supervisor_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_user_id UUID;
    v_current_balance INTEGER;
    v_request_id UUID;
    v_unpaid_days INTEGER := 0;
    v_overlap_exists BOOLEAN;
    v_status TEXT;
    v_entity TEXT;
    v_detach DATE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Baghdad')::date;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'غير مصرح: يجب تسجيل الدخول أولاً';
    END IF;

    SELECT administrative_status, admin_status_entity, admin_status_detachment_date
    INTO v_status, v_entity, v_detach
    FROM public.profiles
    WHERE id = v_user_id;

    IF public.is_employee_detached(v_status, v_detach, v_today) THEN
        RETURN jsonb_build_object(
            'success', false,
            'message', CASE v_status
                WHEN 'secondment' THEN 'لا يمكن تقديم أي طلب لأنك منسب حالياً وتعمل في دائرة أخرى' || COALESCE(' (' || NULLIF(v_entity, '') || ')', '') || '.'
                WHEN 'five_year_leave' THEN 'لا يمكن تقديم أي طلب لأنك في إجازة 5 سنوات اعتباراً من تاريخ الانفكاك.'
                WHEN 'caregiver_leave' THEN 'لا يمكن تقديم أي طلب لأنك في إجازة معيل اعتباراً من تاريخ الانفكاك.'
                ELSE 'لا يمكن تقديم الطلب حالياً.'
            END
        );
    END IF;

    IF p_days_count <= 0 THEN
        RAISE EXCEPTION 'عدد الأيام يجب أن يكون رقماً موجباً';
    END IF;

    IF p_days_count > 10 THEN
        RETURN jsonb_build_object('success', false, 'message', 'لا يمكن للإجازة الاعتيادية أن تتجاوز 10 أيام.');
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.leave_requests
        WHERE user_id = v_user_id
        AND leave_status IN ('pending', 'approved')
        AND cancellation_status != 'approved'
        AND ((start_date, end_date) OVERLAPS (p_start_date, p_end_date))
    ) INTO v_overlap_exists;

    IF v_overlap_exists THEN
        RETURN jsonb_build_object('success', false, 'message', 'يوجد طلب إجازة آخر متداخل مع هذه الفترة.');
    END IF;

    SELECT COALESCE(remaining_leaves_balance, 0) INTO v_current_balance
    FROM public.financial_records WHERE user_id = v_user_id LIMIT 1;

    IF v_current_balance < p_days_count THEN
        v_unpaid_days := p_days_count - v_current_balance;
    END IF;

    INSERT INTO public.leave_requests (
        user_id, start_date, end_date, days_count, reason, leave_status, supervisor_id, unpaid_days
    ) VALUES (
        v_user_id, p_start_date, p_end_date, p_days_count, p_reason, 'pending', p_supervisor_id, v_unpaid_days
    ) RETURNING id INTO v_request_id;

    RETURN jsonb_build_object('success', true, 'message', 'تم تقديم الطلب بنجاح.', 'request_id', v_request_id);
END;
$function$
;
set check_function_bodies=on;
