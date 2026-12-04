SELECT id, created_at, check_in, check_out, time_leave_out, time_leave_return, time_leave_out_2, time_leave_return_2, status, notes, raw_punches
FROM public.attendance_records
WHERE employee_id = (SELECT id FROM public.profiles WHERE full_name ILIKE '%مسلم عقيل%' LIMIT 1)
  AND created_at >= '2026-12-02T21:00:00Z'
ORDER BY created_at DESC;
