-- D220: Permanent Kiosk Supervisor Unlock & Lifecycle Fix
-- Preserves C6 anti-harvesting 15-minute activation window for unauthenticated (anon) callers
-- and blocks ordinary authenticated employees from harvesting supervisor face descriptors,
-- while permitting the active authenticated Kiosk terminal session (role='kiosk') and
-- governorate-authorized Kiosk supervisors to perform on-device supervisor biometric unlock
-- (Gear Settings -> Deactivate / Switch Terminal) at any time after initial activation.

BEGIN;

CREATE OR REPLACE FUNCTION public.kiosk_get_authorized_supervisors(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_clean_code text := trim(upper(COALESCE(p_code, '')));
    v_rate_key text := 'kiosk_sup_lookup:global';
    v_rec public.api_rate_limits%ROWTYPE;
    v_device public.kiosk_devices%ROWTYPE;
    v_caller_id uuid := auth.uid();
    v_trusted_session boolean := false;
BEGIN
    SELECT * INTO v_rec FROM public.api_rate_limits WHERE ip_address = v_rate_key;
    IF FOUND AND v_rec.blocked_until > now() THEN
        RETURN jsonb_build_object('success', false, 'message', 'تم تعليق محاولات التفعيل مؤقتاً بسبب كثرة الأكواد الخاطئة. حاول بعد 15 دقيقة.');
    END IF;

    SELECT * INTO v_device
    FROM public.kiosk_devices
    WHERE activation_code = v_clean_code AND is_active = true;

    IF v_device.id IS NULL THEN
        INSERT INTO public.api_rate_limits (ip_address, attempts, last_attempt)
        VALUES (v_rate_key, 1, now())
        ON CONFLICT (ip_address) DO UPDATE
        SET attempts = CASE
                WHEN now() - public.api_rate_limits.last_attempt > interval '15 minutes' THEN 1
                ELSE public.api_rate_limits.attempts + 1
            END,
            blocked_until = CASE
                WHEN public.api_rate_limits.attempts + 1 >= 10 THEN now() + interval '15 minutes'
                ELSE NULL
            END,
            last_attempt = now();
        RETURN jsonb_build_object('success', false, 'message', 'رمز التفعيل غير صالح أو الجهاز موقوف');
    END IF;

    IF v_caller_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.profiles p
            WHERE p.id = v_caller_id
              AND (
                  p.role = 'kiosk'
                  OR (
                      (p.role = 'admin' OR p.admin_role IN ('developer', 'general', 'biometric') OR p.has_kiosk_access = true)
                      AND (p.governorate = v_device.governorate OR p.admin_role = 'developer')
                  )
              )
        ) INTO v_trusted_session;
    END IF;

    -- C6 Defense: Block unauthenticated callers and ordinary non-kiosk employees from harvesting
    -- supervisor biometric descriptors using already-activated Kiosk codes (> 15 minutes old).
    IF NOT v_trusted_session
       AND v_device.activated_at IS NOT NULL
       AND v_device.activated_at < now() - interval '15 minutes' THEN
        RETURN jsonb_build_object('success', false, 'message', 'هذه الطرفية مفعّلة مسبقاً؛ لإعادة تفعيلها على جهاز جديد يرجى تجديد رمز التفعيل من لوحة الإدارة');
    END IF;

    RETURN jsonb_build_object('success', true, 'supervisors', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'id', p.id,
            'full_name', p.full_name,
            'role_label', CASE
                WHEN p.admin_role = 'developer' THEN 'مطور النظام'
                WHEN p.admin_role = 'general' THEN 'مشرف عام'
                WHEN p.admin_role = 'biometric' THEN 'مشرف بصمة'
                WHEN p.has_kiosk_access = true THEN 'مشرف أكشاك البصمة'
                ELSE 'مشرف إدارة'
            END,
            'face_descriptor', p.face_descriptor
        ))
        FROM public.profiles p
        WHERE p.face_descriptor IS NOT NULL
          AND COALESCE(p.role, '') NOT IN ('kiosk', 'visitor')
          AND (
              p.admin_role IN ('developer', 'general', 'biometric')
              OR p.role = 'admin'
              OR p.has_kiosk_access = true
          )
          AND (p.governorate = v_device.governorate OR p.admin_role = 'developer')
    ), '[]'::jsonb));
END;
$function$;

REVOKE ALL ON FUNCTION public.kiosk_get_authorized_supervisors(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.kiosk_get_authorized_supervisors(text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
