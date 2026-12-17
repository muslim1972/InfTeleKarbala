-- ==============================================================================
-- Migration: 20261217123000_att06_kiosk_activation_window_rpc.sql
-- Architecture Decision: D231
-- Purpose:
--   1. Add activation_window_until column on public.kiosk_devices so supervisors
--      can grant a fresh 15-minute enrollment window to add extra devices under
--      the SAME activation_code without invalidating already-activated devices
--      and while strictly preserving the C6 anti-harvesting protection.
--   2. Create secure RPC public.admin_open_kiosk_activation_window(uuid, int).
--   3. Update public.kiosk_get_authorized_supervisors(text) to honor
--      activation_window_until and show a clearer guidance message.
-- ==============================================================================

BEGIN;

ALTER TABLE public.kiosk_devices
    ADD COLUMN IF NOT EXISTS activation_window_until timestamptz NULL;

CREATE OR REPLACE FUNCTION public.admin_open_kiosk_activation_window(
    p_device_id uuid,
    p_minutes integer DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_caller_id uuid := auth.uid();
    v_caller_role text;
    v_caller_admin_role text;
    v_caller_gov text;
    v_has_kiosk boolean := false;
    v_mins integer := LEAST(GREATEST(COALESCE(p_minutes, 15), 5), 60);
    v_until timestamptz;
    v_dev_name text;
    v_dev_code text;
BEGIN
    PERFORM public.core_require_aal2_if_enrolled();

    IF v_caller_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك');
    END IF;

    SELECT COALESCE(role, ''), COALESCE(admin_role, ''), governorate, COALESCE(has_kiosk_access, false)
    INTO v_caller_role, v_caller_admin_role, v_caller_gov, v_has_kiosk
    FROM public.profiles
    WHERE id = v_caller_id;

    IF v_caller_role IN ('kiosk', 'visitor') OR NOT (
        public.is_privileged_user()
        OR v_has_kiosk
        OR v_caller_admin_role IN ('developer', 'general', 'biometric', 'it_supervisor')
    ) THEN
        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بإدارة الطرفيات');
    END IF;

    v_until := now() + make_interval(mins => v_mins);

    UPDATE public.kiosk_devices
    SET activation_window_until = v_until
    WHERE id = p_device_id
      AND is_active = true
      AND (governorate = v_caller_gov OR v_caller_admin_role IN ('developer', 'it_supervisor'))
    RETURNING name, activation_code INTO v_dev_name, v_dev_code;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'الطرفية غير موجودة أو موقوفة أو خارج محافظتك');
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'device_name', v_dev_name,
        'activation_code', v_dev_code,
        'minutes', v_mins,
        'window_until', v_until,
        'message', format('تم فتح مهلة تفعيل لمدة %s دقيقة للطرفية «%s» بنفس الرمز دون إيقاف الأجهزة الحالية', v_mins, v_dev_name)
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_open_kiosk_activation_window(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_open_kiosk_activation_window(uuid, integer) TO authenticated;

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
    -- supervisor biometric descriptors unless within the initial 15-minute window OR an explicit
    -- supervisor-opened activation_window_until is active.
    IF NOT v_trusted_session
       AND v_device.activated_at IS NOT NULL
       AND v_device.activated_at < now() - interval '15 minutes'
       AND (v_device.activation_window_until IS NULL OR v_device.activation_window_until < now()) THEN
        RETURN jsonb_build_object(
            'success', false,
            'message', 'انتهت مهلة التفعيل لهذه الطرفية؛ لإضافة جهاز جديد بنفس الرمز يرجى النقر على «مهلة جديدة» من لوحة إدارة الطرفيات'
        );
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

-- فتح مهلة فورية 15 دقيقة لطرفية موقع خدمات المعلوماتية (KSK-EE42513516) لتفعيل الجهاز الثاني حالاً
UPDATE public.kiosk_devices
SET activation_window_until = now() + interval '15 minutes'
WHERE activation_code = 'KSK-EE42513516' AND is_active = true;

NOTIFY pgrst, 'reload schema';

COMMIT;
