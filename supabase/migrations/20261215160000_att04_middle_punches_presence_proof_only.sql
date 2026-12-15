-- D208: اعتبار كافة البصمات البينية بين الأولى (الدخول) والأخيرة (الانصراف) في الدوام الصباحي
-- إثبات حضور وتواجد فقط عند عدم وجود إجازة زمنية وسط الدوام، وإلغاء وسم وإشعار «مغادرة غير مبررة».

BEGIN;

-- 1. تحديث دالة التقييم اليومي للدوام الصباحي لإلغاء توليد مخالفات/إشعارات المغادرة غير المبررة للبصمات الوسطى
CREATE OR REPLACE FUNCTION public.evaluate_morning_shift_daily_attendance(
  p_date date DEFAULT (((now() AT TIME ZONE 'Asia/Baghdad'::text) - '02:00:00'::interval))::date
)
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
      wsd.start_time AS special_start, wsd.end_time AS special_end, wsd.is_morning,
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

      IF v_emp.schedule_type='special' OR v_emp.schedule_name LIKE '%دوام خاص%' THEN
        IF v_emp.is_rest_day THEN CONTINUE; END IF;
        IF v_emp.special_start IS NOT NULL AND v_emp.special_end IS NOT NULL THEN
          v_m_start:=v_emp.special_start::time;
          v_m_end:=v_emp.special_end::time;
          v_on_time_limit:=v_m_start;
          v_early_leave_limit:=v_m_end;
        END IF;
      END IF;

      SELECT greatest(v_on_time_limit,max(coalesce(leave_end_time,v_on_time_limit+make_interval(mins=>time_duration_minutes::int))) FILTER(WHERE time_off_subtype='shift_start')),
             least(v_early_leave_limit,min(coalesce(leave_start_time,v_early_leave_limit-make_interval(mins=>time_duration_minutes::int))) FILTER(WHERE time_off_subtype='shift_end'))
      INTO v_on_time_limit,v_early_leave_limit
      FROM public.leave_requests
      WHERE user_id=v_emp.id AND status='approved' AND leave_type IN ('time_off','time_leave')
        AND p_date BETWEEN start_date AND coalesce(end_date,start_date)
        AND ((leave_start_time>=v_m_start AND leave_end_time<=v_m_end AND leave_start_time<leave_end_time)
          OR (leave_start_time IS NULL AND leave_end_time IS NULL AND time_duration_minutes>0
          AND make_interval(mins=>time_duration_minutes::int)<=v_early_leave_limit-v_on_time_limit));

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

        IF date_trunc('minute',p_date+v_first_time)::time <= v_on_time_limit THEN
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

        -- البصمات الوسطى تُدقق فقط عند وجود إجازة زمنية معتمدة وسط الدوام؛ وما عداها يُعد إثبات وجود فقط
        IF v_count >= 3 THEN
          SELECT * INTO v_time_leave
          FROM public.leave_requests
          WHERE user_id = v_emp.id
            AND status = 'approved'
            AND p_date BETWEEN start_date AND COALESCE(end_date, start_date)
            AND leave_type IN ('time_off', 'time_leave')
            AND COALESCE(time_off_subtype, 'mid_shift') = 'mid_shift'
            AND leave_start_time IS NOT NULL
            AND leave_end_time IS NOT NULL
          LIMIT 1;

          IF v_time_leave.id IS NOT NULL THEN
            v_tl_end := v_time_leave.leave_end_time::time;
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

-- 2. تطهير عبارات «مغادرة غير مبررة (...)» و«مغادرتان غير مبررتان» من سجلات الحضور القائمة
-- مع الحفاظ التام على أي مقاطع ملاحظات أخرى مفصولة بـ '|'
WITH cleaned AS (
  SELECT
    ar.id,
    NULLIF(
      array_to_string(
        ARRAY(
          SELECT trim(seg)
          FROM unnest(string_to_array(ar.notes, '|')) AS seg
          WHERE trim(seg) <> ''
            AND trim(seg) NOT LIKE '%مغادرة غير مبررة%'
            AND trim(seg) NOT LIKE '%مغادرتان غير مبررتان%'
        ),
        ' | '
      ),
      ''
    ) AS new_notes
  FROM public.attendance_records ar
  WHERE ar.notes LIKE '%مغادرة غير مبررة%'
     OR ar.notes LIKE '%مغادرتان غير مبررتان%'
)
UPDATE public.attendance_records ar
SET notes = cleaned.new_notes
FROM cleaned
WHERE ar.id = cleaned.id;

-- 3. حذف إشعارات الاستيضاح السابقة المبنية على منطق المغادرة غير المبررة الملغى
DELETE FROM public.system_notifications
WHERE type = 'attendance_unjustified_exit';

NOTIFY pgrst, 'reload schema';

COMMIT;
