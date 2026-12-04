SELECT r.id, p.full_name, (r.created_at AT TIME ZONE 'Asia/Baghdad')::date AS b_date,
       r.check_in, r.check_out, r.time_leave_out, r.time_leave_return, r.time_leave_out_2, r.time_leave_return_2,
       r.status, r.notes, r.raw_punches
FROM public.attendance_records r
JOIN public.profiles p ON p.id = r.employee_id
WHERE (p.full_name ILIKE '%مسلم عقيل%' OR p.full_name ILIKE '%تجريبي 1%' OR p.full_name ILIKE '%تجريبي تجريبي%')
  AND r.created_at >= '2026-12-02T21:00:00Z'
ORDER BY p.full_name, r.created_at;
