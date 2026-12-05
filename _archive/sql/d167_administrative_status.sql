-- =====================================================================
-- D167: الحالات الإدارية الخاصة مانعة الجمع (منسب / مجاز 5 سنوات / إجازة معيل)
-- 1. أعمدة profiles و available_profiles + دالة is_employee_detached
-- 2. تحديث sync_available_profiles و search_available_profiles
-- 3. حجب المنفكين من التقييم اليومي والإشعارات (صباحي ومناوب)
-- 4. حظر البصمة والطلبات اعتباراً من تاريخ الانفكاك
-- =====================================================================

BEGIN;

-- 1. إضافة الأعمدة إلى public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS administrative_status text,
  ADD COLUMN IF NOT EXISTS admin_status_entity text,
  ADD COLUMN IF NOT EXISTS admin_status_order_number text,
  ADD COLUMN IF NOT EXISTS admin_status_order_date date,
  ADD COLUMN IF NOT EXISTS admin_status_detachment_date date;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_administrative_status_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_administrative_status_check
      CHECK (
        administrative_status IS NULL
        OR administrative_status IN ('secondment', 'five_year_leave', 'caregiver_leave')
      );
  END IF;
END $$;

-- 2. إضافة الأعمدة نفسها إلى public.available_profiles ومزامنتها
ALTER TABLE public.available_profiles
  ADD COLUMN IF NOT EXISTS administrative_status text,
  ADD COLUMN IF NOT EXISTS admin_status_entity text,
  ADD COLUMN IF NOT EXISTS admin_status_order_number text,
  ADD COLUMN IF NOT EXISTS admin_status_order_date date,
  ADD COLUMN IF NOT EXISTS admin_status_detachment_date date;

UPDATE public.available_profiles ap
SET
  administrative_status = p.administrative_status,
  admin_status_entity = p.admin_status_entity,
  admin_status_order_number = p.admin_status_order_number,
  admin_status_order_date = p.admin_status_order_date,
  admin_status_detachment_date = p.admin_status_detachment_date
FROM public.profiles p
WHERE ap.id = p.id;

-- 3. دالة فحص الانفكاك الموحدة (اعتباراً من تاريخ الانفكاك)
CREATE OR REPLACE FUNCTION public.is_employee_detached(
  p_status text,
  p_detachment_date date,
  p_check_date date DEFAULT (now() AT TIME ZONE 'Asia/Baghdad')::date
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT
    p_status IN ('secondment', 'five_year_leave', 'caregiver_leave')
    AND (p_detachment_date IS NULL OR p_check_date >= p_detachment_date);
$$;

-- 4. تحديث تريغر مزامنة available_profiles
CREATE OR REPLACE FUNCTION public.sync_available_profiles()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO public.available_profiles (
            id, full_name, avatar_url, dept_text, job_number, username,
            role, admin_role, department_id, section_text, unit_text, governorate,
            administrative_status, admin_status_entity, admin_status_order_number,
            admin_status_order_date, admin_status_detachment_date
        ) VALUES (
            NEW.id, NEW.full_name, NEW.avatar_url, NEW.dept_text, NEW.job_number, NEW.username,
            NEW.role, NEW.admin_role, NEW.department_id, NEW.section_text, NEW.unit_text, NEW.governorate,
            NEW.administrative_status, NEW.admin_status_entity, NEW.admin_status_order_number,
            NEW.admin_status_order_date, NEW.admin_status_detachment_date
        );
        RETURN NEW;
    ELSIF TG_OP = 'UPDATE' THEN
        UPDATE public.available_profiles
        SET
            full_name = NEW.full_name,
            avatar_url = NEW.avatar_url,
            dept_text = NEW.dept_text,
            job_number = NEW.job_number,
            username = NEW.username,
            role = NEW.role,
            admin_role = NEW.admin_role,
            department_id = NEW.department_id,
            section_text = NEW.section_text,
            unit_text = NEW.unit_text,
            governorate = NEW.governorate,
            administrative_status = NEW.administrative_status,
            admin_status_entity = NEW.admin_status_entity,
            admin_status_order_number = NEW.admin_status_order_number,
            admin_status_order_date = NEW.admin_status_order_date,
            admin_status_detachment_date = NEW.admin_status_detachment_date
        WHERE id = NEW.id;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        DELETE FROM public.available_profiles WHERE id = OLD.id;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$function$;

-- 5. تحديث search_available_profiles لإرجاع معلومات التنسيب/الإجازة
CREATE OR REPLACE FUNCTION public.search_available_profiles(search_term text, limit_count integer DEFAULT 20, p_governorate text DEFAULT NULL::text)
 RETURNS SETOF available_profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF length(trim(search_term)) < 2 THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        ap.id, ap.full_name, ap.avatar_url, ap.dept_text, ap.job_number,
        ap.username, ap.role, ap.admin_role, ap.department_id,
        ap.section_text, ap.unit_text, ap.governorate,
        ap.administrative_status, ap.admin_status_entity,
        ap.admin_status_order_number, ap.admin_status_order_date,
        ap.admin_status_detachment_date
    FROM public.available_profiles ap
    WHERE
        (p_governorate IS NULL OR p_governorate = 'all' OR ap.governorate = p_governorate)
        AND (
            ap.full_name ILIKE '%' || trim(search_term) || '%'
            OR ap.job_number ILIKE '%' || trim(search_term) || '%'
            OR ap.username ILIKE '%' || trim(search_term) || '%'
        )
    ORDER BY
        CASE
            WHEN ap.full_name ILIKE trim(search_term) || '%' THEN 0
            WHEN ap.job_number ILIKE trim(search_term) || '%' THEN 1
            WHEN ap.username ILIKE trim(search_term) || '%' THEN 2
            ELSE 3
        END,
        ap.full_name ASC
    LIMIT limit_count;
END;
$function$;

-- 6. تحديث تقييم المناوبين التلقائي لاستبعاد المنفكين اعتباراً من تاريخ الانفكاك
CREATE OR REPLACE FUNCTION public.roster_evaluate_all()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE e record; n int := 0; td date := (now() AT TIME ZONE 'Asia/Baghdad')::date;
BEGIN
  FOR e IN
    SELECT p.id, p.administrative_status, p.admin_status_detachment_date
    FROM profiles p
    JOIN work_schedules w ON w.id = p.work_schedule_id
    WHERE w.type = 'roster'
      AND COALESCE(p.is_retired, false) = false
  LOOP
    IF NOT public.is_employee_detached(e.administrative_status, e.admin_status_detachment_date, td - 1) THEN
      PERFORM roster_evaluate_day(e.id, td - 1);
    END IF;
    IF NOT public.is_employee_detached(e.administrative_status, e.admin_status_detachment_date, td) THEN
      PERFORM roster_evaluate_day(e.id, td);
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $function$;

-- 7. تحديث تقييم الصباحي اليومي لاستبعاد المنفكين اعتباراً من تاريخ الانفكاك
CREATE OR REPLACE FUNCTION public.evaluate_morning_shift_daily_attendance(p_date date DEFAULT (((now() AT TIME ZONE 'Asia/Baghdad'::text) - '02:00:00'::interval))::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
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
  v_raw_list jsonb;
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
  v_tl_start time;
  v_tl_end time;
  v_unjustified_count int := 0;
  v_unjustified_first_time text := '';
  v_virtual_iso timestamptz;
  v_virtual_tag text;
  v_day_names text[] := ARRAY['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  v_total_evaluated int := 0;
  v_on_time_count int := 0;
  v_delayed_count int := 0;
  v_early_leave_count int := 0;
  v_absent_count int := 0;
  v_notifications_sent int := 0;
BEGIN
  IF (now() AT TIME ZONE 'Asia/Baghdad')::time BETWEEN '06:00:00'::time AND '20:00:00'::time 
     AND p_date = (now() AT TIME ZONE 'Asia/Baghdad')::date THEN
    RAISE EXCEPTION 'لا يمكن تشغيل فحص الإغلاق الصباحي التلقائي نهاراً أثناء ساعات الدوام الفعلي (الوقت الحالي في بغداد: %)', (now() AT TIME ZONE 'Asia/Baghdad')::time;
  END IF;

  v_next_work_date := public.get_next_official_work_day(p_date);
  v_date_str := to_char(p_date, 'YYYY/MM/DD');
  v_next_date_str := to_char(v_next_work_date, 'YYYY/MM/DD');
  v_dow := EXTRACT(DOW FROM v_next_work_date)::int;
  v_day_name_ar := v_day_names[v_dow + 1];

  IF v_next_work_date = p_date + 1 THEN
    v_deadline_phrase := 'من يوم غد ' || v_next_date_str;
  ELSE
    v_deadline_phrase := 'من يوم ' || v_day_name_ar || ' ' || v_next_date_str;
  END IF;

  FOR v_emp IN
    SELECT 
      p.id,
      p.full_name,
      p.department_id,
      p.governorate,
      p.work_schedule_id,
      ws.type AS schedule_type,
      ws.name AS schedule_name,
      wsd.is_morning,
      wsd.is_rest_day
    FROM public.profiles p
    LEFT JOIN public.work_schedules ws ON ws.id = p.work_schedule_id
    LEFT JOIN public.work_schedule_days wsd 
      ON wsd.schedule_id = ws.id 
      AND wsd.day_of_week = EXTRACT(DOW FROM p_date)::int
    WHERE 
      p.id IS NOT NULL
      AND COALESCE(p.is_retired, false) = false
      AND NOT public.is_employee_detached(p.administrative_status, p.admin_status_detachment_date, p_date)
      AND (
        (
          (ws.id IS NULL OR ws.type <> 'roster' AND COALESCE(ws.name, '') NOT ILIKE '%مناوب%' AND COALESCE(ws.name, '') NOT ILIKE '%خفر%')
          AND EXTRACT(DOW FROM p_date)::int NOT IN (5, 6)
          AND NOT EXISTS (
            SELECT 1 FROM public.official_holidays h
            WHERE p_date >= h.start_date AND p_date <= h.end_date
          )
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.leave_requests lr
        WHERE lr.user_id = p.id
          AND lr.status = 'approved'
          AND p_date >= lr.start_date 
          AND (lr.end_date IS NULL OR p_date <= lr.end_date)
          AND lr.leave_type IN ('regular', 'long_regular', 'sick', 'duty', 'dispatch')
      )
  LOOP
    BEGIN
      v_total_evaluated := v_total_evaluated + 1;
      v_emp_tri_name := public.extract_tripartite_name(v_emp.full_name);
      v_sup_id := public.get_direct_supervisor_id(v_emp.id);

      SELECT * INTO v_eff FROM public.get_effective_work_hours(p_date, v_emp.governorate);
      v_m_start := COALESCE(v_eff.morning_start, '08:00:00'::time);
      v_m_end   := COALESCE(v_eff.morning_end, '15:00:00'::time);
      v_on_time_limit := v_m_start + interval '30 minutes';
      v_early_leave_limit := v_m_end - interval '30 minutes';

      SELECT * INTO v_att 
      FROM public.attendance_records
      WHERE employee_id = v_emp.id
        AND (
          (check_in AT TIME ZONE 'Asia/Baghdad')::date = p_date
          OR (created_at AT TIME ZONE 'Asia/Baghdad')::date = p_date
        )
      ORDER BY created_at DESC
      LIMIT 1;

      v_punches_arr := '{}';
      v_prev_t := NULL;

      IF v_att.id IS NOT NULL AND v_att.raw_punches IS NOT NULL AND jsonb_array_length(v_att.raw_punches) > 0 THEN
        FOR v_p IN 
          SELECT punch 
          FROM jsonb_array_elements(v_att.raw_punches) AS punch
          WHERE COALESCE((punch->>'is_virtual')::boolean, false) = false
            AND COALESCE(punch->>'notes', '') NOT LIKE '%افتراضي%'
            AND ((punch->>'time')::timestamptz AT TIME ZONE 'Asia/Baghdad')::date = p_date
          ORDER BY (punch->>'time')::timestamptz ASC
        LOOP
          v_curr_t := (v_p.punch->>'time')::timestamptz;
          IF v_prev_t IS NULL OR EXTRACT(EPOCH FROM (v_curr_t - v_prev_t)) > 180 THEN
            v_punches_arr := array_append(v_punches_arr, v_p.punch);
            v_prev_t := v_curr_t;
          END IF;
        END LOOP;
      END IF;

      v_count := array_length(v_punches_arr, 1);

      IF v_count IS NULL OR v_count = 0 THEN
        v_absent_count := v_absent_count + 1;
        v_eval_type := 'morning_total_absence';

        v_notif_content := 'إن لديك تغيب عن الدوام الرسمي بتاريخ ' || v_date_str || 
          ' بدون عذر رسمي ، لذا توجب عليك تقديم إستيضاح مكتوب إلى المسؤول المباشر خلال 24 ساعة تنتهي عند 10:30 ' || 
          v_deadline_phrase || ' لتجنب اتخاذ الإجراء الرسمي بحقك';

        IF NOT EXISTS (
          SELECT 1 FROM public.system_notifications
          WHERE recipient_id = v_emp.id
            AND (metadata->>'record_date') = p_date::text
            AND (metadata->>'eval_type') = v_eval_type
        ) THEN
          INSERT INTO public.system_notifications(recipient_id, type, title, content, is_read, metadata)
          VALUES (
            v_emp.id,
            'attendance_morning_absence',
            'إشعار تغيب عن الدوام الرسمي',
            v_notif_content,
            false,
            jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text)
          );
          v_notifications_sent := v_notifications_sent + 1;
        END IF;

        IF v_sup_id IS NOT NULL AND v_sup_id <> v_emp.id AND NOT EXISTS (
          SELECT 1 FROM public.system_notifications
          WHERE recipient_id = v_sup_id
            AND type = 'attendance_morning_absence_supervisor'
            AND (metadata->>'record_date') = p_date::text
            AND (metadata->>'employee_id') = v_emp.id::text
        ) THEN
          INSERT INTO public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata)
          VALUES (
            v_sup_id,
            v_emp.id,
            'attendance_morning_absence_supervisor',
            'إشعار تغيب موظف في قسمك',
            'أن الموظف ' || v_emp_tri_name || ' ، ليس لديه بصمة للشفت الصباحي ليوم ' || v_date_str || ' ، وتم إشعاره باعتباره متغيباً وأبلغ بضرورة تقديم استيضاح خلال 24 ساعة تنتهي عند 10:30 ' || v_deadline_phrase,
            false,
            jsonb_build_object(
              'type', 'morning_attendance_alert',
              'eval_type', 'morning_total_absence_supervisor',
              'record_date', p_date::text,
              'employee_id', v_emp.id,
              'employee_name', v_emp_tri_name
            )
          );
          v_notifications_sent := v_notifications_sent + 1;
        END IF;

      ELSE
        v_first_punch := v_punches_arr[1];
        v_last_punch := v_punches_arr[v_count];
        v_first_time := ((v_first_punch->>'time')::timestamptz AT TIME ZONE 'Asia/Baghdad')::time;
        v_last_time := ((v_last_punch->>'time')::timestamptz AT TIME ZONE 'Asia/Baghdad')::time;

        IF v_first_time <= v_on_time_limit THEN
          v_on_time_count := v_on_time_count + 1;
        ELSE
          v_delayed_count := v_delayed_count + 1;
          v_eval_type := 'morning_delay';
          v_delay_mins := floor(EXTRACT(EPOCH FROM (v_first_time - v_on_time_limit)) / 60)::int;
          IF v_delay_mins < 1 THEN v_delay_mins := 1; END IF;

          v_notif_content := 'لديك تأخير بمقدار (' || v_delay_mins || ' دقيقة) في بداية الدوام ليوم ' || 
            v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';

          IF NOT EXISTS (
            SELECT 1 FROM public.system_notifications
            WHERE recipient_id = v_emp.id
              AND (metadata->>'record_date') = p_date::text
              AND (metadata->>'eval_type') = v_eval_type
          ) THEN
            INSERT INTO public.system_notifications(recipient_id, type, title, content, is_read, metadata)
            VALUES (
              v_emp.id,
              'attendance_morning_delay',
              'تبليغ استيضاح: تأخير في بداية الدوام',
              v_notif_content,
              false,
              jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'delay_minutes', v_delay_mins)
            );
            v_notifications_sent := v_notifications_sent + 1;
          END IF;
        END IF;

        IF v_count = 1 THEN
          v_virtual_iso := ((p_date::timestamp + v_m_end) AT TIME ZONE 'Asia/Baghdad');
          v_virtual_tag := '(خروج نهائي افتراضي ' || to_char(v_m_end, 'HH24:MI') || ')';
          UPDATE public.attendance_records
          SET check_out = v_virtual_iso,
              check_out_is_virtual = true,
              check_out_virtual_reason = 'خروج افتراضي بنهاية الدوام الصباحي',
              notes = CASE 
                WHEN notes IS NULL OR notes = '' THEN v_virtual_tag
                WHEN notes LIKE '%خروج نهائي افتراضي%' THEN notes
                ELSE notes || ' | ' || v_virtual_tag
              END
          WHERE id = v_att.id;
        ELSIF v_count >= 2 THEN
          IF v_last_time < v_early_leave_limit THEN
            v_early_leave_count := v_early_leave_count + 1;
            v_eval_type := 'morning_early_leave';
            v_early_mins := floor(EXTRACT(EPOCH FROM (v_early_leave_limit - v_last_time)) / 60)::int;
            IF v_early_mins < 1 THEN v_early_mins := 1; END IF;

            v_notif_content := 'لديك مغادرة مبكرة بمقدار (' || v_early_mins || ' دقيقة) في نهاية الدوام ليوم ' || 
              v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';

            IF NOT EXISTS (
              SELECT 1 FROM public.system_notifications
              WHERE recipient_id = v_emp.id
                AND (metadata->>'record_date') = p_date::text
                AND (metadata->>'eval_type') = v_eval_type
            ) THEN
              INSERT INTO public.system_notifications(recipient_id, type, title, content, is_read, metadata)
              VALUES (
                v_emp.id,
                'attendance_morning_early_leave',
                'تبليغ استيضاح: مغادرة مبكرة قبل نهاية الدوام',
                v_notif_content,
                false,
                jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'early_minutes', v_early_mins)
              );
              v_notifications_sent := v_notifications_sent + 1;
            END IF;
          END IF;
        END IF;

        IF v_count >= 3 THEN
          SELECT * INTO v_time_leave
          FROM public.leave_requests
          WHERE user_id = v_emp.id
            AND status = 'approved'
            AND start_date = p_date
            AND (leave_type = 'time_off' OR leave_type = 'time_leave' OR time_duration_minutes > 0)
            AND leave_start_time IS NOT NULL 
            AND leave_end_time IS NOT NULL
          LIMIT 1;

          IF v_time_leave.id IS NOT NULL THEN
            v_tl_end := v_time_leave.leave_end_time::time;
            IF v_count >= 3 THEN
              DECLARE
                v_mid_ret time := ((v_punches_arr[3]->>'time')::timestamptz AT TIME ZONE 'Asia/Baghdad')::time;
                v_ret_late_mins int;
              BEGIN
                IF v_mid_ret > v_tl_end AND v_mid_ret < v_early_leave_limit THEN
                  v_ret_late_mins := floor(EXTRACT(EPOCH FROM (v_mid_ret - v_tl_end)) / 60)::int;
                  IF v_ret_late_mins > 0 THEN
                    v_eval_type := 'time_leave_late_return';
                    v_notif_content := 'لديك عودة متأخرة بعد الزمنية بمقدار (' || v_ret_late_mins || ' دقيقة) ليوم ' || 
                      v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';

                    IF NOT EXISTS (
                      SELECT 1 FROM public.system_notifications
                      WHERE recipient_id = v_emp.id
                        AND (metadata->>'record_date') = p_date::text
                        AND (metadata->>'eval_type') = v_eval_type
                    ) THEN
                      INSERT INTO public.system_notifications(recipient_id, type, title, content, is_read, metadata)
                      VALUES (
                        v_emp.id,
                        'attendance_time_leave_late_return',
                        'تبليغ استيضاح: تأخر في العودة من الإجازة الزمنية',
                        v_notif_content,
                        false,
                        jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'late_minutes', v_ret_late_mins)
                      );
                      v_notifications_sent := v_notifications_sent + 1;
                    END IF;
                  END IF;
                END IF;
              END;
            END IF;

          ELSE
            v_unjustified_count := 1;
            v_unjustified_first_time := to_char(((v_punches_arr[2]->>'time')::timestamptz AT TIME ZONE 'Asia/Baghdad'), 'HH24:MI');
            IF v_count >= 5 THEN
              v_unjustified_count := 2;
            END IF;

            IF v_unjustified_count = 1 THEN
              v_eval_type := 'unjustified_exit_single';
              v_notif_content := 'لديك مغادرة غير مبررة عند الساعة (' || v_unjustified_first_time || ') ليوم ' || 
                v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';
            ELSE
              v_eval_type := 'unjustified_exit_double';
              v_notif_content := 'لديك مغادرتان غير مبررتان ليوم ' || 
                v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';
            END IF;

            IF NOT EXISTS (
              SELECT 1 FROM public.system_notifications
              WHERE recipient_id = v_emp.id
                AND (metadata->>'record_date') = p_date::text
                AND (metadata->>'eval_type') = v_eval_type
            ) THEN
              INSERT INTO public.system_notifications(recipient_id, type, title, content, is_read, metadata)
              VALUES (
                v_emp.id,
                'attendance_unjustified_exit',
                'تبليغ استيضاح: مغادرة أثناء الدوام بدون مبرر',
                v_notif_content,
                false,
                jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'count', v_unjustified_count)
              );
              v_notifications_sent := v_notifications_sent + 1;
            END IF;
          END IF;
        END IF;
      END IF;

    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'فشل تقييم موظف % ليوم %: %', v_emp.id, p_date, SQLERRM;
    END;
  END LOOP;

  RETURN jsonb_build_object(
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
END;
$function$;

-- 8. تحديث submit_attendance_record_secure لمنع بصمة المنفكين
CREATE OR REPLACE FUNCTION public.submit_attendance_record_secure(p_employee_id uuid, p_record_id uuid DEFAULT NULL::uuid, p_updates jsonb DEFAULT '{}'::jsonb, p_kiosk_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id UUID;
    v_is_privileged BOOLEAN := false;
    v_is_kiosk BOOLEAN := false;
    v_device_gov TEXT;
    v_emp_gov TEXT;
    v_emp_role TEXT;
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
    v_sanitized_updates JSONB := p_updates;
    v_now_utc_str TEXT := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
    v_caller_id := auth.uid();

    IF v_caller_id IS NULL THEN
        RAISE EXCEPTION 'المستخدم غير مسجل الدخول (Authentication required)';
    END IF;

    -- التحقق من صلاحيات المشرف أو المدير
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id
        AND (
            role IN ('admin', 'hr_manager')
            OR admin_role IN ('general', 'developer')
        )
    ) INTO v_is_privileged;

    -- التحقق من حساب خدمة الكيوسك
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = v_caller_id AND role = 'kiosk'
    ) INTO v_is_kiosk;

    -- الموظف العادي يعدل ويسجل لنفسه فقط
    IF NOT v_is_privileged AND NOT v_is_kiosk AND v_caller_id <> p_employee_id THEN
        RAISE EXCEPTION 'غير مصرح: لا يمكنك تعديل أو تسجيل حضور لموظف آخر';
    END IF;

    -- حظر البصمة للموظف المنسب / المجاز 5 سنوات / إجازة المعيل اعتباراً من تاريخ الانفكاك
    SELECT administrative_status, admin_status_detachment_date
    INTO v_emp_admin_status, v_emp_detach_date
    FROM public.profiles
    WHERE id = p_employee_id;

    IF FOUND AND public.is_employee_detached(v_emp_admin_status, v_emp_detach_date, v_today_baghdad) THEN
        RAISE EXCEPTION 'غير مصرح: هذا الحساب في حالة (منسب / مجاز 5 سنوات / إجازة معيل) ولا يُطالب بتسجيل البصمة اعتباراً من تاريخ الانفكاك';
    END IF;

    -- تحصين إضافي صارم لجلسة الكيوسك: يشترط رمز طرفية فعّال وتطابق المحافظة/الموظف
    IF v_is_kiosk AND NOT v_is_privileged THEN
        IF p_kiosk_code IS NULL OR NOT public.kiosk_device_check(p_kiosk_code) THEN
            RAISE EXCEPTION 'غير مصرح: رمز طرفية البصمة غير صالح أو موقوف';
        END IF;

        SELECT governorate INTO v_device_gov
        FROM public.kiosk_devices
        WHERE activation_code = trim(upper(p_kiosk_code)) AND is_active = true
        LIMIT 1;

        SELECT governorate, COALESCE(role, 'employee')
        INTO v_emp_gov, v_emp_role
        FROM public.profiles
        WHERE id = p_employee_id;

        IF NOT FOUND OR v_emp_role IN ('visitor', 'kiosk') THEN
            RAISE EXCEPTION 'غير مصرح: الموظف غير موجود أو غير مخول للبصمة';
        END IF;

        IF v_device_gov IS NOT NULL AND v_emp_gov IS NOT NULL AND v_device_gov <> v_emp_gov THEN
            RAISE EXCEPTION 'غير مصرح: الموظف لا ينتمي إلى محافظة هذه الطرفية';
        END IF;
    END IF;

    IF NOT v_is_privileged OR v_is_kiosk THEN
        IF p_record_id IS NOT NULL THEN
            SELECT * INTO v_existing_record
            FROM public.attendance_records
            WHERE id = p_record_id;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'سجل الحضور غير موجود';
            END IF;
            IF v_existing_record.employee_id <> p_employee_id THEN
                RAISE EXCEPTION 'غير مصرح: تضارب في معرّف الموظف';
            END IF;
            IF NOT v_is_kiosk AND v_existing_record.employee_id <> v_caller_id THEN
                RAISE EXCEPTION 'غير مصرح: هذا السجل لا يخصك';
            END IF;
            IF (v_existing_record.created_at AT TIME ZONE 'Asia/Baghdad')::date <> v_today_baghdad THEN
                RAISE EXCEPTION 'غير مصرح: لا يمكن تعديل أو إضافة بصمات ليوم سابق أو لاحق';
            END IF;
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
                v_sanitized_updates := jsonb_set(v_sanitized_updates, '{notes}', to_jsonb(v_sanitized_updates->>'notes' || v_security_note));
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
            check_out_is_virtual = CASE WHEN v_sanitized_updates ? 'check_out_is_virtual' THEN (v_sanitized_updates->>'check_out_is_virtual')::boolean ELSE check_out_is_virtual END,
            check_out_virtual_reason = CASE WHEN v_sanitized_updates ? 'check_out_virtual_reason' THEN v_sanitized_updates->>'check_out_virtual_reason' ELSE check_out_virtual_reason END,
            notes = CASE WHEN v_sanitized_updates ? 'notes' THEN v_sanitized_updates->>'notes' ELSE notes END,
            admin_notes = CASE WHEN v_sanitized_updates ? 'admin_notes' THEN v_sanitized_updates->>'admin_notes' ELSE admin_notes END,
            status = CASE WHEN v_sanitized_updates ? 'status' THEN v_sanitized_updates->>'status' ELSE status END,
            is_device_pending = CASE WHEN v_sanitized_updates ? 'is_device_pending' THEN (v_sanitized_updates->>'is_device_pending')::boolean ELSE is_device_pending END,
            raw_punches = CASE WHEN v_sanitized_updates ? 'raw_punches' THEN v_sanitized_updates->'raw_punches' ELSE raw_punches END,
            overtime_minutes = CASE WHEN v_sanitized_updates ? 'overtime_minutes' THEN (v_sanitized_updates->>'overtime_minutes')::integer ELSE overtime_minutes END,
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
            notes, status, is_device_pending, raw_punches, overtime_minutes,
            created_at, updated_at
        ) VALUES (
            p_employee_id,
            NULLIF(v_sanitized_updates->>'department_id', '')::uuid,
            NULLIF(v_sanitized_updates->>'work_schedule_id', '')::uuid,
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
            v_sanitized_updates->>'notes',
            COALESCE(v_sanitized_updates->>'status', 'present'),
            COALESCE((v_sanitized_updates->>'is_device_pending')::boolean, false),
            COALESCE(v_sanitized_updates->'raw_punches', '[]'::jsonb),
            COALESCE((v_sanitized_updates->>'overtime_minutes')::integer, 0),
            v_now,
            v_now
        )
        RETURNING to_jsonb(attendance_records.*) INTO v_result;
    END IF;
    RETURN v_result;
END;
$function$;

-- 9. تحديث submit_leave_request + تريغر حماية عام على leave_requests لمنع أي طلب للمنفكين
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
$function$;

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
$function$;

DROP TRIGGER IF EXISTS trg_block_detached_leave_requests ON public.leave_requests;
CREATE TRIGGER trg_block_detached_leave_requests
BEFORE INSERT ON public.leave_requests
FOR EACH ROW
EXECUTE FUNCTION public.block_detached_employee_requests();

COMMIT;
