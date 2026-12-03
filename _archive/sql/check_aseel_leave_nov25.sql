SELECT p.full_name, lr.leave_type, lr.status, lr.start_date, lr.end_date
FROM public.leave_requests lr
JOIN public.profiles p ON p.id = lr.user_id
WHERE lr.user_id IN (
    '8e167547-3ea1-42a8-a6a4-2f3fc15b017a',
    '1b2dad25-8689-41ee-9412-8f2e22548fcd',
    'f171244a-9b18-47f2-9325-c92fdb1084ac'
)
  AND lr.status = 'approved'
  AND '2026-11-25'::date BETWEEN lr.start_date AND lr.end_date;
