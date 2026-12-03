SELECT record_date, check_in_time, check_out_time, status, notes
FROM public.attendance_records
WHERE user_id = '616b3c60-9f8f-4e36-853c-b912aa60ce71'
ORDER BY record_date DESC
LIMIT 10;

SELECT id, name, governorate, parent_id, manager_id, deputy_manager_id
FROM public.departments
WHERE deputy_manager_id = '46e07460-eae4-4ce4-8a03-a3a60f57a887'
   OR manager_id = '46e07460-eae4-4ce4-8a03-a3a60f57a887';
