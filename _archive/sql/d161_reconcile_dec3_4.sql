-- D161: إعادة تسوية سجلات 3 و 4 ديسمبر 2026 لمسلم وتجريبي 1 وفق المحرك الجديد الموحد

-- 1. تسوية سجل تجريبي 1 ليوم 2026-12-04 (خفر الأمس + مسائي اليوم)
UPDATE public.attendance_records
SET check_in = '2026-12-04 10:30:16.54+00'::timestamptz,
    time_leave_out = '2026-12-04 03:08:59.269+00'::timestamptz,
    time_leave_return = NULL,
    time_leave_out_2 = NULL,
    time_leave_return_2 = NULL,
    check_out = NULL,
    status = 'present',
    notes = 'خروج مبكر من خفر الأمس (06:08 بدل 08:00) | حضور مثبت للشفت'
WHERE id = '09f95ea6-e348-4274-b809-dcb2066c0150';

-- 2. تسوية سجل مسلم عقيل ليوم 2026-12-03 (تعبئة الخانات الست كاملة من raw_punches السبع)
UPDATE public.attendance_records
SET check_in = '2026-12-03 11:07:53.124+00'::timestamptz,
    time_leave_out = '2026-12-03 14:16:27.967+00'::timestamptz,
    time_leave_return = '2026-12-03 18:48:16.503+00'::timestamptz,
    time_leave_out_2 = '2026-12-03 19:10:28.954+00'::timestamptz,
    time_leave_return_2 = '2026-12-03 19:25:16.359+00'::timestamptz,
    check_out = '2026-12-03 20:58:21.687+00'::timestamptz,
    status = 'late',
    notes = 'تأخر في الحضور (7 دقيقة) | توجد بصمات إضافية (>6)',
    admin_notes = 'توجد بصمات إثبات إضافية مؤرشفة (أكثر من 6)'
WHERE id = '138009a0-709a-4992-a890-8b4069c16d5b';

-- 3. تسوية سجل مسلم عقيل ليوم 2026-12-04 (إزالة تكرار 05:23 من check_in وإبقائها في إثبات 1 فقط)
UPDATE public.attendance_records
SET check_in = NULL,
    time_leave_out = '2026-12-04 02:23:13.77+00'::timestamptz,
    time_leave_return = '2026-12-04 03:12:33.153+00'::timestamptz,
    time_leave_out_2 = NULL,
    time_leave_return_2 = NULL,
    check_out = '2026-12-04 11:34:28.788+00'::timestamptz,
    status = 'present',
    notes = 'استكمال خفارة متصل بصباحي (حتى 14:30)'
WHERE id = '14255318-c278-4030-9f4f-57ee1a71c044';
