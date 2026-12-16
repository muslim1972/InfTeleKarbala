-- Migration: 20261217000000_att04_sync_roster_with_general_templates.sql
-- القرار المعماري D207: توحيد مصدر الحقيقة لأوقات شفتات المناوبة (صباحي مناوب / مسائي مناوبين / الخفر)
-- مع جداول العمل العامة (work_schedules) وإغلاق الحلقة بين الواجهة وقاعدة البيانات والتقارير.
-- الأنوية المعمارية: BE-ATT-01 (work_schedules / work_schedule_days), BE-ATT-04 (roster_evaluate_day)

-- 1. دالة سيادية آمنة لمزامنة أيام كافة جداول المناوبة (type = 'roster') مع القوالب العامة في جداول العمل
CREATE OR REPLACE FUNCTION public.sync_roster_days_from_general_templates()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_rm_start time := time '08:30';
  v_rm_end   time := time '14:30';
  v_ev_start time := time '14:30';
  v_ev_end   time := time '20:00';
  v_ng_start time := time '20:00';
  v_ng_end   time := time '08:00';
  v_updated  int  := 0;
BEGIN
  -- التحقق السيادي من الصلاحيات (لا يسمح لـ anon ولا للموظف العادي)
  IF auth.uid() IS NOT NULL THEN
    PERFORM public.core_require_role(ARRAY['general', 'biometric', 'attendance_supervisor']);
  ELSIF current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  -- قراءة قالب «صباحي مناوب» من جداول العمل العامة
  SELECT d.start_time, d.end_time
    INTO v_rm_start, v_rm_end
  FROM public.work_schedules ws
  JOIN public.work_schedule_days d ON d.schedule_id = ws.id
  WHERE ws.type IS DISTINCT FROM 'roster'
    AND ws.type IS DISTINCT FROM 'special'
    AND ws.employee_id IS NULL
    AND ws.is_default = false
    AND COALESCE(d.is_rest_day, false) = false
    AND d.start_time IS NOT NULL AND d.end_time IS NOT NULL
    AND NOT (lower(COALESCE(ws.name, '')) LIKE '%خفر%' OR COALESCE(d.is_night, false))
    AND NOT (lower(COALESCE(ws.name, '')) LIKE '%مسائي%' OR COALESCE(d.is_evening, false))
    AND (lower(COALESCE(ws.name, '')) LIKE '%مناوب%' OR COALESCE(ws.grace_period_minutes, 0) = 0)
  ORDER BY d.day_of_week ASC
  LIMIT 1;
  v_rm_start := COALESCE(v_rm_start, time '08:30');
  v_rm_end   := COALESCE(v_rm_end,   time '14:30');

  -- قراءة قالب «مسائي مناوبين» من جداول العمل العامة
  SELECT d.start_time, d.end_time
    INTO v_ev_start, v_ev_end
  FROM public.work_schedules ws
  JOIN public.work_schedule_days d ON d.schedule_id = ws.id
  WHERE ws.type IS DISTINCT FROM 'roster'
    AND ws.type IS DISTINCT FROM 'special'
    AND ws.employee_id IS NULL
    AND COALESCE(d.is_rest_day, false) = false
    AND d.start_time IS NOT NULL AND d.end_time IS NOT NULL
    AND NOT (lower(COALESCE(ws.name, '')) LIKE '%خفر%' OR COALESCE(d.is_night, false))
    AND (lower(COALESCE(ws.name, '')) LIKE '%مسائي%' OR COALESCE(d.is_evening, false))
  ORDER BY d.day_of_week ASC
  LIMIT 1;
  v_ev_start := COALESCE(v_ev_start, time '14:30');
  v_ev_end   := COALESCE(v_ev_end,   time '20:00');

  -- قراءة قالب «الخفر» من جداول العمل العامة
  SELECT d.start_time, d.end_time
    INTO v_ng_start, v_ng_end
  FROM public.work_schedules ws
  JOIN public.work_schedule_days d ON d.schedule_id = ws.id
  WHERE ws.type IS DISTINCT FROM 'roster'
    AND ws.type IS DISTINCT FROM 'special'
    AND ws.employee_id IS NULL
    AND COALESCE(d.is_rest_day, false) = false
    AND d.start_time IS NOT NULL AND d.end_time IS NOT NULL
    AND (lower(COALESCE(ws.name, '')) LIKE '%خفر%' OR COALESCE(d.is_night, false))
  ORDER BY d.day_of_week ASC
  LIMIT 1;
  v_ng_start := COALESCE(v_ng_start, time '20:00');
  v_ng_end   := COALESCE(v_ng_end,   time '08:00');

  -- تحديث كافة أيام جداول المناوبة (type = 'roster') غير الاستراحة لتتطابق مع القوالب العامة
  UPDATE public.work_schedule_days d
  SET
    start_time = CASE
      WHEN COALESCE(d.is_morning, false) THEN v_rm_start
      WHEN COALESCE(d.is_evening, false) THEN v_ev_start
      WHEN COALESCE(d.is_night, false)   THEN v_ng_start
      ELSE d.start_time
    END,
    end_time = CASE
      WHEN COALESCE(d.is_night, false)   THEN v_ng_end
      WHEN COALESCE(d.is_evening, false) THEN v_ev_end
      WHEN COALESCE(d.is_morning, false) THEN v_rm_end
      ELSE d.end_time
    END
  FROM public.work_schedules ws
  WHERE d.schedule_id = ws.id
    AND ws.type = 'roster'
    AND COALESCE(d.is_rest_day, false) = false
    AND (COALESCE(d.is_morning, false) OR COALESCE(d.is_evening, false) OR COALESCE(d.is_night, false));

  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN jsonb_build_object(
    'ok', true,
    'updated_days', v_updated,
    'roster_morning', to_char(v_rm_start, 'HH24:MI') || '-' || to_char(v_rm_end, 'HH24:MI'),
    'evening', to_char(v_ev_start, 'HH24:MI') || '-' || to_char(v_ev_end, 'HH24:MI'),
    'night', to_char(v_ng_start, 'HH24:MI') || '-' || to_char(v_ng_end, 'HH24:MI')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_roster_days_from_general_templates() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_roster_days_from_general_templates() TO authenticated;

-- 2. تحديث محرك تقييم المناوبين roster_evaluate_day ليقرأ القوالب العامة (صباحي مناوب / مسائي مناوبين / الخفر)
--    بدلاً من القيم الثابتة القديمة (08:00 و 15:00)، مع احترام أمر تعديل ساعات الدوام المؤقت إن وُجد.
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
$function$;

-- 3. مزامنة فورية لكافة جداول المناوبة القائمة في قاعدة البيانات مع القوالب العامة
SELECT public.sync_roster_days_from_general_templates();

-- 4. تصحيح سجلات الحضور التي وُسمت خطأً بـ late للمناوبين الصباحيين عند الحضور بين 08:00 و 08:30
UPDATE public.attendance_records ar
SET
  status = 'present',
  notes = CASE
    WHEN ar.notes ~ '^تأخر في الحضور \([0-9]+ دقيقة\)$' THEN 'حضور مثبت للشفت'
    ELSE regexp_replace(COALESCE(ar.notes, ''), 'تأخر في الحضور \([0-9]+ دقيقة\)\s*\|?\s*', '', 'g')
  END
FROM public.profiles p
JOIN public.work_schedules ws ON ws.id = p.work_schedule_id AND ws.type = 'roster'
JOIN public.work_schedule_days wsd
  ON wsd.schedule_id = ws.id
  AND COALESCE(wsd.is_rest_day, false) = false
  AND COALESCE(wsd.is_morning, false) = true
WHERE ar.employee_id = p.id
  AND wsd.day_of_week = extract(dow FROM COALESCE(ar.check_in, ar.created_at) AT TIME ZONE 'Asia/Baghdad')::int
  AND ar.status = 'late'
  AND ar.notes ~ 'تأخر في الحضور \(([1-2]?[0-9]|30) دقيقة\)'
  AND (COALESCE(ar.check_in, ar.created_at) AT TIME ZONE 'Asia/Baghdad')::date >= DATE '2026-12-01'
  AND (
    ar.check_in IS NULL
    OR (ar.check_in AT TIME ZONE 'Asia/Baghdad')::time <= time '08:30:59'
  );

NOTIFY pgrst, 'reload schema';
