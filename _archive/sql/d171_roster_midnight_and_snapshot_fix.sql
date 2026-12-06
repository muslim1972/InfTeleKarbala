-- D171: إصلاح link_recovered_snapshot (منع إرفاق صور بالخروج الافتراضي)
--       + تطهير صور الخروج الافتراضي الملوثة تاريخياً
--       + إصلاح closeout_prev_day_attendance (حظر ترحيل 00:00+ لليوم السابق وحقن بصمة منتصف الليل 23:59 فقط عند غياب 23:30-00:30)

BEGIN;

-- 1. تحصين link_recovered_snapshot ضد ربط أي صورة مستردة بخروج افتراضي
CREATE OR REPLACE FUNCTION public.link_recovered_snapshot(
  p_user_id uuid,
  p_snapshot_url text,
  p_timestamp text DEFAULT NULL::text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_rec record;
    v_target_date date;
    v_time timestamptz;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN false;
    END IF;

    IF auth.uid() <> p_user_id
       AND NOT public.is_kiosk_user()
       AND get_my_admin_role() NOT IN ('developer', 'general', 'biometric', 'attendance_supervisor') THEN
        RETURN false;
    END IF;

    IF p_timestamp IS NOT NULL THEN
        BEGIN
            v_time := p_timestamp::timestamptz;
            v_target_date := (v_time AT TIME ZONE 'Asia/Baghdad')::date;
        EXCEPTION WHEN OTHERS THEN
            v_target_date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Baghdad')::date;
        END;
    ELSE
        v_target_date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Baghdad')::date;
    END IF;

    SELECT id, check_in, check_out, check_out_is_virtual, check_in_snapshot_url, check_out_snapshot_url
    INTO v_rec
    FROM public.attendance_records
    WHERE employee_id = p_user_id
      AND (check_in AT TIME ZONE 'Asia/Baghdad')::date = v_target_date
    ORDER BY check_in DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    -- يُرفق بـ check_in إن كان فارغاً، وإلا بـ check_out فقط إذا كان حقيقياً (ليس افتراضياً)
    IF v_rec.check_in_snapshot_url IS NULL THEN
        UPDATE public.attendance_records
        SET check_in_snapshot_url = p_snapshot_url
        WHERE id = v_rec.id;
        RETURN true;
    ELSIF v_rec.check_out IS NOT NULL
          AND COALESCE(v_rec.check_out_is_virtual, false) = false
          AND v_rec.check_out_snapshot_url IS NULL THEN
        UPDATE public.attendance_records
        SET check_out_snapshot_url = p_snapshot_url
        WHERE id = v_rec.id;
        RETURN true;
    END IF;

    RETURN false;
END;
$function$;

-- 2. تطهير صور الخروج الملوثة المرتبطة ببصمة خروج افتراضية فقط (≤1 بصمة حقيقية)
UPDATE public.attendance_records
SET check_out_snapshot_url = NULL
WHERE check_out_is_virtual = true
  AND check_out_snapshot_url IS NOT NULL
  AND (
    raw_punches IS NULL
    OR jsonb_array_length(
         COALESCE(
           (SELECT jsonb_agg(p)
            FROM jsonb_array_elements(raw_punches) p
            WHERE COALESCE((p->>'is_virtual')::boolean, false) = false
              AND COALESCE(p->>'notes', '') NOT LIKE '%افتراضي%'),
           '[]'::jsonb
         )
       ) <= 1
  );

-- 3. إصلاح closeout_prev_day_attendance:
--    قاعدة 00:00 الصارمة: لا يُكتب أي وقت من اليوم التالي (00:00 فما فوق) في صف اليوم السابق أبداً!
--    لشفت الخفر: يُفحص وجود بصمة حقيقية في نافذة منتصف الليل (23:30–00:30) عبر اليومين؛
--    إن وُجدت يترك الدوام متصلاً، وإن فُقدت تُحقن بصمة منتصف الليل الافتراضية عند 23:59 من اليوم الأول فقط.
CREATE OR REPLACE FUNCTION public.closeout_prev_day_attendance(
  p_employee_id uuid,
  p_followup boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_is_privileged boolean;
  v_today date := (now() AT TIME ZONE 'Asia/Baghdad')::date;
  v_prev_date date := v_today - 1;
  v_rec public.attendance_records%ROWTYPE;
  v_real_punches jsonb;
  v_real_count int;
  v_last_punch timestamptz;
  v_day_dow int;
  v_sched record;
  v_eff record;
  v_is_night boolean;
  v_shift_end_local time;
  v_shift_end timestamptz;
  v_midnight_start timestamptz;
  v_midnight_end timestamptz;
  v_midnight_count int := 0;
  v_midnight_virtual timestamptz;
  v_virtual_el jsonb;
  v_reason text;
  v_note text;
  v_emp record;
  v_result jsonb;
  v_ot_mins numeric;
  v_ot_hours numeric;
  v_ot_note text;
  v_now_baghdad timestamp := (now() AT TIME ZONE 'Asia/Baghdad');
BEGIN
  IF v_caller IS NULL THEN
    IF current_user NOT IN ('postgres', 'supabase_admin') THEN
      RAISE EXCEPTION 'غير مصرح: جلسة غير معتمدة';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_caller
      AND (role IN ('admin', 'hr_manager', 'kiosk')
           OR admin_role IN ('general', 'developer'))
  ) INTO v_is_privileged;

  IF NOT v_is_privileged AND v_caller <> p_employee_id THEN
    RAISE EXCEPTION 'غير مصرح: إغلاق سجل يوم سابق مسموح لصاحب السجل أو للمميزين فقط';
  END IF;

  SELECT * INTO v_rec
  FROM public.attendance_records
  WHERE employee_id = p_employee_id
    AND (created_at AT TIME ZONE 'Asia/Baghdad')::date = v_prev_date
  ORDER BY created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('action', 'noop', 'date', v_prev_date);
  END IF;

  IF v_rec.check_out IS NOT NULL THEN
    RETURN jsonb_build_object('action', 'already_closed', 'date', v_prev_date);
  END IF;

  SELECT COALESCE(jsonb_agg(p ORDER BY (p->>'time')), '[]'::jsonb)
    INTO v_real_punches
  FROM jsonb_array_elements(COALESCE(v_rec.raw_punches, '[]'::jsonb)) p
  WHERE COALESCE((p->>'is_virtual')::boolean, false) = false
    AND COALESCE(p->>'notes', '') NOT LIKE '%افتراضي%';

  v_real_count := jsonb_array_length(v_real_punches);
  IF v_real_count > 0 THEN
    v_last_punch := ((v_real_punches->(v_real_count - 1))->>'time')::timestamptz;
  END IF;

  SELECT full_name, governorate, department_id INTO v_emp
  FROM public.profiles WHERE id = p_employee_id;

  SELECT * INTO v_eff FROM public.get_effective_work_hours(v_prev_date, COALESCE(v_emp.governorate, 'karbala'));

  v_day_dow := EXTRACT(DOW FROM v_prev_date)::int;
  SELECT ws.id, ws.type,
         d.is_night, d.is_evening, d.is_morning, d.is_rest_day,
         d.start_time, d.end_time
    INTO v_sched
  FROM public.work_schedules ws
  LEFT JOIN public.work_schedule_days d
    ON d.schedule_id = ws.id AND d.day_of_week = v_day_dow
  WHERE ws.id = COALESCE(
    v_rec.work_schedule_id,
    (SELECT id FROM public.work_schedules WHERE is_default = true LIMIT 1)
  );
  v_is_night := COALESCE(v_sched.is_night, false);

  -- ─── معالجة شفت الخفر الليلي وفق حد 00:00 الصارم ───
  IF v_is_night THEN
    -- الانتظار حتى انقضاء نافذة منتصف الليل (00:35 من اليوم التالي)
    IF v_now_baghdad < (v_today::timestamp + time '00:35') THEN
      RETURN jsonb_build_object('action', 'night_shift_ongoing', 'date', v_prev_date);
    END IF;

    -- فحص وجود أي بصمة حقيقية في ساعة منتصف الليل (23:30 من الأمس حتى 00:30 من اليوم)
    v_midnight_start := (v_prev_date::timestamp + time '23:30') AT TIME ZONE 'Asia/Baghdad';
    v_midnight_end   := (v_today::timestamp + time '00:30') AT TIME ZONE 'Asia/Baghdad';

    SELECT count(*) INTO v_midnight_count
    FROM public.roster_real_punches(p_employee_id, v_midnight_start, v_midnight_end);

    IF v_midnight_count > 0 THEN
      -- وُثّقت بصمة منتصف الليل (قبل 00:00 في اليوم الأول أو بعد 00:00 في اليوم الثاني) -> لا بصمة افتراضية ولا ترحيل لليوم السابق
      RETURN jsonb_build_object('action', 'midnight_verified', 'date', v_prev_date);
    END IF;

    -- فُقدت بصمة منتصف الليل طوال (23:30–00:30): تُحقن بصمة منتصف ليل افتراضية عند 23:59 داخل اليوم الأول حصراً
    v_midnight_virtual := (v_prev_date::timestamp + time '23:59:00') AT TIME ZONE 'Asia/Baghdad';
    v_reason := 'بصمة منتصف الليل افتراضية';
    v_virtual_el := jsonb_build_object(
      'time', v_midnight_virtual,
      'is_virtual', true,
      'notes', 'بصمة منتصف الليل افتراضية'
    );

    UPDATE public.attendance_records
       SET check_out = v_midnight_virtual,
           check_out_is_virtual = true,
           check_out_virtual_reason = v_reason,
           raw_punches = COALESCE(v_rec.raw_punches, '[]'::jsonb) || v_virtual_el,
           notes = CASE
             WHEN COALESCE(v_rec.notes, '') = '' THEN v_reason
             WHEN v_rec.notes LIKE '%بصمة منتصف الليل افتراضية%' THEN v_rec.notes
             ELSE v_rec.notes || ' | ' || v_reason
           END,
           updated_at = now()
     WHERE id = v_rec.id
    RETURNING to_jsonb(attendance_records.*) INTO v_result;

    RETURN jsonb_build_object('action', 'midnight_virtual_out', 'date', v_prev_date, 'record', v_result);
  END IF;

  -- ─── معالجة الشفتات النهارية/المسائية (داخل نفس اليوم التقويمي <= 23:59) ───
  IF v_eff.id IS NOT NULL AND COALESCE(v_sched.type, '') <> 'special' THEN
    IF COALESCE(v_sched.is_evening, false) AND NOT COALESCE(v_sched.is_morning, false) THEN
      v_shift_end_local := v_eff.evening_end;
    ELSE
      v_shift_end_local := v_eff.morning_end;
    END IF;
  ELSE
    v_shift_end_local := COALESCE(v_sched.end_time, time '15:00');
  END IF;
  v_shift_end := (v_prev_date::timestamp + v_shift_end_local) AT TIME ZONE 'Asia/Baghdad';

  IF (COALESCE(v_rec.check_out_is_virtual, false) = true OR v_rec.notes LIKE '%افتراضي%') AND v_real_count >= 2 THEN
    IF v_last_punch > v_shift_end THEN
      v_ot_mins := ROUND((EXTRACT(EPOCH FROM (v_last_punch - v_shift_end)) / 60)::numeric);
      v_ot_hours := ROUND((v_ot_mins / 60.0)::numeric, 1);
      v_ot_note := '(هناك ساعات إضافية = ' || v_ot_hours::text || ' ساعة)';
    ELSE
      v_ot_note := '';
    END IF;

    UPDATE public.attendance_records
       SET check_out = v_last_punch,
           check_out_is_virtual = false,
           check_out_virtual_reason = null,
           raw_punches = v_real_punches,
           notes = regexp_replace(
             regexp_replace(COALESCE(v_rec.notes, ''), '\|?\s*\(?بصمة خروج افتراضية حمراء[^\)]*\)?', '', 'g'),
             '\|?\s*\(?خروج نهائي افتراضي[^\)]*\)?', '', 'g'
           ) || CASE WHEN v_ot_note <> '' THEN ' | ' || v_ot_note ELSE '' END,
           updated_at = now()
     WHERE id = v_rec.id
    RETURNING to_jsonb(attendance_records.*) INTO v_result;

    RETURN jsonb_build_object('action', 'replaced_virtual_with_real', 'date', v_prev_date, 'record', v_result);
  END IF;

  IF v_real_count <= 1 THEN
    v_reason := 'بصمة افتراضية لعدم وجود بصمة خروج';
    v_note := 'بصمة افتراضية لعدم وجود بصمة خروج';
    v_virtual_el := jsonb_build_object(
      'time', v_shift_end,
      'is_virtual', true,
      'notes', v_reason
    );

    UPDATE public.attendance_records
       SET check_out = v_shift_end,
           check_out_is_virtual = true,
           check_out_virtual_reason = v_reason,
           raw_punches = COALESCE(v_rec.raw_punches, '[]'::jsonb) || v_virtual_el,
           notes = CASE
             WHEN COALESCE(v_rec.notes, '') = '' THEN v_note
             ELSE v_rec.notes || ' | ' || v_note
           END,
           updated_at = now()
     WHERE id = v_rec.id
    RETURNING to_jsonb(attendance_records.*) INTO v_result;

    INSERT INTO public.system_notifications (recipient_id, type, title, content, is_read, metadata)
    SELECT pr.id, 'biometric_alert',
           '🔴 بصمة خروج افتراضية',
           'الموظف (' || COALESCE(v_emp.full_name, '') || ') لم يثبت بصمة خروج ليوم ' || v_prev_date::text ||
           ' — وُضعت بصمة افتراضية بنهاية الدوام.',
           false,
           jsonb_build_object('type', 'virtual_red_checkout', 'employee_id', p_employee_id, 'record_date', v_prev_date)
    FROM public.profiles pr
    WHERE pr.admin_role IN ('biometric', 'attendance_supervisor', 'general')
      AND pr.governorate = COALESCE(v_emp.governorate, 'karbala')
      AND pr.id <> p_employee_id;

    RETURN jsonb_build_object('action', 'virtual_out', 'date', v_prev_date, 'record', v_result);
  ELSE
    UPDATE public.attendance_records
       SET check_out = v_last_punch,
           updated_at = now()
     WHERE id = v_rec.id
    RETURNING to_jsonb(attendance_records.*) INTO v_result;
    RETURN jsonb_build_object('action', 'derived_out', 'date', v_prev_date, 'record', v_result);
  END IF;
END;
$function$;

COMMIT;
