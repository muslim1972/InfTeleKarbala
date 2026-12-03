SELECT id, name, activation_code, kiosk_user_id, is_active FROM public.kiosk_devices;
SELECT id, email, raw_user_meta_data FROM auth.users WHERE email LIKE '%ksk%' OR email LIKE '%kiosk%';
