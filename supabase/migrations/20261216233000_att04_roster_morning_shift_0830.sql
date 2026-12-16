-- ==============================================================================
-- Migration: 20261216233000_att04_roster_morning_shift_0830.sql
-- Kernel: BE-ATT-04
-- Purpose:
--   1. Align roster morning shift start time to 08:30 (no grace period) while
--      preserving temporary_work_hours dynamic shifting (+30 min over morning_start).
--   2. Safely repair the general night schedule ("الخفر") if its days were
--      accidentally overwritten to 08:00-15:00 during UI editing.
-- ==============================================================================

-- 1. تحديث محرك تقييم المناوبين roster_evaluate_day لاعتماد 08:30 لبداية شفت الصباحي للمناوب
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

  -- شفت الصباحي للمناوبين: 08:30 بدون سماحية (يتزحف +30د عن morning_start الفعال)
  v_m_iv := (COALESCE(v_eff.morning_start, time '08:00')::interval + interval '30 minutes');
  v_e_iv := COALESCE(v_eff.evening_start, time '15:00')::interval;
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

  -- صباحي المناوب (08:30 بدون سماحية، مزحف عند وجود أمر مؤقت)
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

  -- مسائي مزحف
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

  -- خفر النصف الأول مزحف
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

  -- خفر النصف الثاني (يتبع خفر الأمس المزحف)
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
END $function$;

-- 2. تصحيح آمن لجدول الخفر العام إذا تضررت أوقاته وأصبحت 08:00-15:00
UPDATE public.work_schedules
SET grace_period_minutes = 0, is_default = false
WHERE type = 'fixed'
  AND employee_id IS NULL
  AND name ILIKE '%خفر%';

UPDATE public.work_schedule_days d
SET is_rest_day = false,
    is_morning = false,
    is_evening = false,
    is_night = true,
    start_time = '20:00:00',
    end_time = '08:00:00'
FROM public.work_schedules s
WHERE d.schedule_id = s.id
  AND s.type = 'fixed'
  AND s.employee_id IS NULL
  AND s.name ILIKE '%خفر%'
  AND d.start_time = '08:00:00'
  AND d.end_time = '15:00:00';
