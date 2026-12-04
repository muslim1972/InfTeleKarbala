SELECT id, full_name, job_number, role, admin_role, has_kiosk_access, has_attendance_access,
       (face_descriptor IS NOT NULL) AS has_face, governorate, department_id
FROM public.profiles
WHERE full_name ILIKE '%ياسر%' AND full_name ILIKE '%شمران%';

SELECT id, name, activation_code, governorate, is_active, activated_at, activated_by_supervisor_id, last_seen_at
FROM public.kiosk_devices
ORDER BY created_at DESC;
