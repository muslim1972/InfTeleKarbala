-- فحص آخر إشعار غياب صباحي متى أرسل وفحص مهام cron
SELECT MAX(created_at AT TIME ZONE 'Asia/Baghdad') AS last_absence_notif
FROM public.system_notifications
WHERE type = 'attendance_morning_absence_supervisor';

SELECT jobname, schedule, active FROM cron.job;

-- فحص آخر حضور لكل موظفي الموارد البشرية الـ 22
SELECT p.full_name,
       MAX((ar.created_at AT TIME ZONE 'Asia/Baghdad')::date) AS last_att_date,
       COUNT(ar.id) FILTER (WHERE (ar.created_at AT TIME ZONE 'Asia/Baghdad')::date >= '2026-11-25') AS punches_since_nov25
FROM public.profiles p
LEFT JOIN public.attendance_records ar ON ar.employee_id = p.id
WHERE p.department_id = '8669731c-bca9-46c5-9def-710e71c6f267'
GROUP BY p.id, p.full_name
ORDER BY p.full_name;
