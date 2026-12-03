SELECT (created_at AT TIME ZONE 'Asia/Baghdad')::date AS att_date,
       check_in AT TIME ZONE 'Asia/Baghdad' AS in_baghdad,
       check_out AT TIME ZONE 'Asia/Baghdad' AS out_baghdad,
       status, notes
FROM public.attendance_records
WHERE employee_id = '616b3c60-9f8f-4e36-853c-b912aa60ce71'
ORDER BY created_at DESC
LIMIT 12;
