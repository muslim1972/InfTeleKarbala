-- D157: توحيد قواعد ونوافذ المناوبين في دالة التقييم اليومي roster_evaluate_day
-- المسائي 14:00، نافذة إثبات منتصف الليل 23:30-00:30، وإشعار المسؤول المباشر والبديل ومسؤول البصمة عند عدم الإثبات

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
  v_dept uuid; v_gov text; v_mgr uuid; v_dep_mgr uuid; r record;
  v_m_tl int := 0; v_e_tl int := 0; v_n_tl int := 0;
  v_eff record; v_eff_prev record;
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

  SELECT * INTO v_eff FROM public.get_effective_work_hours(p_date, COALESCE(v_gov, 'karbala'));
  SELECT * INTO v_eff_prev FROM public.get_effective_work_hours(p_date - 1, COALESCE(v_gov, 'karbala'));

  v_m_iv := COALESCE(v_eff.morning_start, time '08:00')::interval;
  v_e_iv := COALESCE(v_eff.evening_start, time '14:00')::interval;
  v_n_iv := COALESCE(v_eff.night_start, time '20:00')::interval;
  v_prev_n_iv := COALESCE(v_eff_prev.night_start, time '20:00')::interval;
  v_n_end_time := to_char(COALESCE(v_eff_prev.night_end, time '08:00'), 'HH24:MI');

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

  -- صباحي المناوب (بدون سماحية)
  IF coalesce(d_today.is_morning,false) AND NOT coalesce(d_prev.is_night,false) THEN
    IF v_m_tl > 0 THEN
      IF now() >= base + v_m_iv + (v_m_tl || ' minutes')::interval + interval '60 minutes'
         AND NOT roster_unit_attended(p_emp, base + v_m_iv + (v_m_tl || ' minutes')::interval, interval '5 minutes') THEN
        units := units + 1; parts := array_append(parts, 'صباحي'::text);
      END IF;
    ELSIF now() >= base + v_m_iv + interval '60 minutes' AND NOT roster_unit_attended(p_emp, base + v_m_iv) THEN
      units := units + 1; parts := array_append(parts, 'صباحي'::text);
    END IF;
  END IF;

  -- مسائي المناوب (14:00 بالضبط بدون سماحية)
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

  -- خفر النصف الأول + فحص بصمة منتصف الليل (23:30 إلى 00:30 — تكفي بصمة واحدة)
  IF coalesce(d_today.is_night,false) THEN
    IF v_n_tl > 0 THEN
      IF now() >= base + v_n_iv + (v_n_tl || ' minutes')::interval + interval '60 minutes' THEN
        kh1 := roster_unit_attended(p_emp, base + v_n_iv + (v_n_tl || ' minutes')::interval, interval '5 minutes');
        IF NOT kh1 THEN units := units + 1; parts := array_append(parts, ('خفر (' || to_char(COALESCE(v_eff.night_start, time '20:00'), 'HH24:MI') || '-24:00)')::text); END IF;
      END IF;
    ELSIF now() >= base + v_n_iv + interval '60 minutes' THEN
      kh1 := roster_unit_attended(p_emp, base + v_n_iv);
      IF NOT kh1 THEN units := units + 1; parts := array_append(parts, ('خفر (' || to_char(COALESCE(v_eff.night_start, time '20:00'), 'HH24:MI') || '-24:00)')::text); END IF;
    END IF;

    SELECT count(*) INTO v_midnight_punches
    FROM roster_real_punches(p_emp, base + interval '23 hours 30 minutes', base + interval '24 hours 30 minutes');

    IF v_midnight_punches > 0 THEN
      v_midnight_verified := true;
    ELSIF now() >= base + interval '24 hours 35 minutes' THEN
      SELECT id, raw_punches INTO v_rec_id, v_existing_raw
      FROM attendance_records
      WHERE employee_id = p_emp AND (created_at AT TIME ZONE 'Asia/Baghdad')::date = p_date
      ORDER BY created_at DESC LIMIT 1;

      IF v_rec_id IS NOT NULL THEN
        IF NOT (v_existing_raw::text LIKE '%لم يثبت حضوره في الخفارة%') THEN
          UPDATE attendance_records
          SET admin_notes = coalesce(admin_notes || ' | ', '') || 'لم يثبت حضوره عند الساعة 00:00 (23:30-00:30)'
          WHERE id = v_rec_id;

          v_alert_msg := format('الموظف (%s) لم يثبت حضوره في الخفارة من يوم %s عند الساعة 00:00 (23:30–00:30).', v_name, p_date);

          -- المسؤول المباشر وبديله
          v_mgr := public.get_direct_supervisor_id(p_emp);
          IF v_dept IS NOT NULL THEN
            SELECT deputy_manager_id INTO v_dep_mgr FROM public.departments WHERE id = v_dept;
            IF v_dep_mgr = p_emp THEN v_dep_mgr := NULL; END IF;
          END IF;

          FOR r IN
            SELECT DISTINCT uid FROM (
              SELECT id AS uid FROM profiles WHERE admin_role IN ('biometric','attendance_supervisor') AND governorate IS NOT DISTINCT FROM v_gov
              UNION
              SELECT v_mgr AS uid WHERE v_mgr IS NOT NULL
              UNION
              SELECT v_dep_mgr AS uid WHERE v_dep_mgr IS NOT NULL
            ) sub WHERE uid IS NOT NULL AND uid <> p_emp
          LOOP
            INSERT INTO system_notifications(recipient_id, title, content, type, metadata)
            VALUES (r.uid, '⚠️ تنبيه إثبات حضور الخفارة (00:00)', v_alert_msg, 'system',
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
      units := units + 1; parts := array_append(parts, ('خفر (00:00-' || v_n_end_time || ')')::text);
    END IF;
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
END $function$;
