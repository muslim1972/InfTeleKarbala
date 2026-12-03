SELECT * FROM public.kiosk_devices WHERE activation_code = 'KSK-D6BC994EDF';

SELECT id, full_name, job_number, department_id, role, admin_role
FROM public.profiles
WHERE job_number = '103129666'
   OR id IN ('8e167547-3ea1-42a8-a6a4-2f3fc15b017a', '2a24e7bf-357a-4587-9461-8289dfe802dc', '46e07460-eae4-4ce4-8a03-a3a60f57a887');

SELECT id, name, level, parent_id, manager_id, deputy_manager_id
FROM public.departments
WHERE id IN ('8669731c-bca9-46c5-9def-710e71c6f267', '33333333-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', '22222222-2222-2222-2222-222222222222');
