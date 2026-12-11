-- ============================================================================
-- Migration: 20261211163000_sec_admin_mfa_reset_and_probe_cleanup.sql
-- Kernel: BE-CORE-02 (Identity & authentication)
-- ============================================================================

-- 1. Check whether a target employee currently has verified TOTP 2FA enabled
CREATE OR REPLACE FUNCTION public.rpc_admin_get_user_mfa_status(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_me public.profiles;
    v_target public.profiles;
    v_verified_count integer := 0;
    v_can_reset boolean := false;
BEGIN
    v_me := public.core_require_role(ARRAY['developer', 'it_supervisor', 'general']);

    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_target FROM public.profiles WHERE id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002';
    END IF;

    IF COALESCE(v_me.admin_role, '') NOT IN ('developer', 'it_supervisor') THEN
        IF v_target.governorate IS DISTINCT FROM v_me.governorate THEN
            RAISE EXCEPTION 'forbidden: cross-governorate access denied' USING ERRCODE = '42501';
        END IF;
    END IF;

    SELECT count(*)::integer INTO v_verified_count
    FROM auth.mfa_factors
    WHERE user_id = p_user_id
      AND status = 'verified';

    IF COALESCE(v_me.admin_role, '') IN ('developer', 'it_supervisor') THEN
        v_can_reset := true;
    ELSE
        v_can_reset := (
            v_target.id <> v_me.id
            AND COALESCE(v_target.admin_role, '') NOT IN ('developer', 'it_supervisor', 'general')
        );
    END IF;

    RETURN jsonb_build_object(
        'has_mfa', (v_verified_count > 0),
        'factors_count', v_verified_count,
        'can_reset', v_can_reset
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.rpc_admin_get_user_mfa_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_admin_get_user_mfa_status(uuid) TO authenticated;

-- 2. Reset/disable 2FA for an employee (without altering their current password)
CREATE OR REPLACE FUNCTION public.rpc_admin_reset_user_mfa(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_me public.profiles;
    v_target public.profiles;
    v_removed integer := 0;
BEGIN
    v_me := public.core_require_role(ARRAY['developer', 'it_supervisor', 'general']);

    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_target FROM public.profiles WHERE id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002';
    END IF;

    IF COALESCE(v_me.admin_role, '') NOT IN ('developer', 'it_supervisor') THEN
        IF v_target.governorate IS DISTINCT FROM v_me.governorate THEN
            RAISE EXCEPTION 'forbidden: cross-governorate modification denied' USING ERRCODE = '42501';
        END IF;
        IF v_target.id = v_me.id OR COALESCE(v_target.admin_role, '') IN ('developer', 'it_supervisor', 'general') THEN
            RAISE EXCEPTION 'forbidden: cannot reset MFA for this account' USING ERRCODE = '42501';
        END IF;
    END IF;

    DELETE FROM auth.mfa_factors WHERE user_id = p_user_id;
    GET DIAGNOSTICS v_removed = ROW_COUNT;

    DELETE FROM public.mfa_trusted_sessions WHERE user_id = p_user_id;

    IF p_user_id <> v_me.id THEN
        PERFORM public.revoke_user_sessions(p_user_id);
    END IF;

    INSERT INTO public.activity_logs (user_id, action, target_table, details)
    VALUES (
        v_me.id,
        'admin_reset_mfa',
        'auth.mfa_factors',
        jsonb_build_object(
            'target_user_id', p_user_id,
            'target_full_name', v_target.full_name,
            'target_username', v_target.username,
            'factors_removed', v_removed,
            'actor_name', v_me.full_name
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'removed_count', v_removed
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.rpc_admin_reset_user_mfa(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_admin_reset_user_mfa(uuid) TO authenticated;

-- 3. Surgical cleanup of 2026-12-09 penetration-test probe artifacts
DO $$
DECLARE
    v_probe_leave_ids uuid[] := ARRAY[
        '47bfd03b-9f09-4b05-b8e1-4ca7fd71e22d'::uuid,
        '1c160f52-9c2c-4301-a4f5-a9652b91debf'::uuid,
        'dd5ae611-f7ec-4130-a7ef-c7bcbcbbea8f'::uuid,
        'cf27cffe-00b7-4380-b58c-7745cf7f1045'::uuid,
        '6aabc278-472e-4cc2-ba26-ac131e2660a9'::uuid,
        '4fc19768-3f4c-40da-9910-b13786213a8e'::uuid,
        'e32a25ef-3e21-4972-9eba-05c77bac2317'::uuid,
        '07d8c9e0-74f8-47e3-b25f-c8359359b9e7'::uuid,
        'be1cdb83-82c0-4cbe-a91b-4d8c1e6920bf'::uuid,
        '004427c9-0d16-40f7-b878-c28e08e1f4ad'::uuid,
        'f789cab2-dad1-4dd2-bd07-b71fa63fd4ee'::uuid,
        '46a810c2-4363-4172-9533-2bd33a253978'::uuid,
        '9e4011b6-d52a-434e-91da-11d71d489660'::uuid,
        '3236b6c9-1e02-44c0-aa8b-8fb8a3245e18'::uuid,
        'a6bda408-d751-4581-bbc5-4b20dd6f5cb0'::uuid,
        '62cb1bb0-61e2-4c25-ac13-5d9932d7797e'::uuid,
        '03969653-7305-484b-b599-9a7901e58b3b'::uuid,
        '8d4ef49e-8614-4cb2-915c-e41aff94acaa'::uuid
    ];
    v_probe_cont_ids uuid[] := ARRAY[
        'f1180d0e-2540-4883-98c8-36378698c3a2'::uuid,
        'faf00dab-5c72-4120-a418-b5e2c78307d5'::uuid,
        '9b0d5d25-0d99-4b45-9717-eaa086e1128f'::uuid,
        'a04ca219-c289-404e-966b-0c2579f282f0'::uuid,
        '17a5206a-7bf3-42b6-8847-3a1c2f80558c'::uuid,
        '64841d08-c1c8-46f0-bb51-160e035c6e12'::uuid
    ];
BEGIN
    DELETE FROM auth.mfa_factors
    WHERE id = 'a63188b9-50ac-4531-9a09-335c1cacde3c'::uuid
      AND friendly_name = 'khr3-probe';

    DELETE FROM public.leave_history WHERE leave_request_id = ANY(v_probe_leave_ids);
    DELETE FROM public.leave_requests WHERE id = ANY(v_probe_leave_ids);

    DELETE FROM public.service_continuity_audit_log WHERE request_id = ANY(v_probe_cont_ids);
    DELETE FROM public.service_continuity_requests WHERE id = ANY(v_probe_cont_ids);

    DELETE FROM public.hr_movement_requests
    WHERE id = '1934e493-72cd-4728-bfb5-428badc4fca3'::uuid
      AND user_id = 'a60ccbd2-1131-4ff0-8849-ab87fd9584b6'::uuid;

    DELETE FROM public.compensatory_days
    WHERE id = '008dca45-98c1-432c-a57b-bea3ba8a3576'::uuid
      AND reason = 'probe compensatory self';

    DELETE FROM public.system_notifications
    WHERE created_at BETWEEN '2026-12-09 16:14:00+00' AND '2026-12-09 18:21:00+00'
      AND sender_id IN ('a60ccbd2-1131-4ff0-8849-ab87fd9584b6'::uuid, '25971357-feec-4e7d-80c8-97f708072310'::uuid)
      AND (
          type IN ('leave_request', 'leave_response', 'leave_auto_converted', 'substitute_request', 'compensatory_request', 'hr_movement_finance')
          OR title = 'تم إصدار أمر انفكاك'
          OR content LIKE '%zz-probe%'
          OR (sender_id = '25971357-feec-4e7d-80c8-97f708072310'::uuid AND content LIKE '%علي حسين لفتة%')
          OR (sender_id = 'a60ccbd2-1131-4ff0-8849-ab87fd9584b6'::uuid AND recipient_id = 'a60ccbd2-1131-4ff0-8849-ab87fd9584b6'::uuid)
          OR (type = 'service_continuity_finance' AND content LIKE '%علي حسين لفتة%')
      );

    DELETE FROM public.api_rate_limits WHERE ip_address IN ('login:علي حسين لفتة', 'علي حسين لفتة');

    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = '12345678-1234-1234-1234-123456789abc'::uuid) THEN
        DELETE FROM auth.users
        WHERE id = '12345678-1234-1234-1234-123456789abc'::uuid
          AND email = 'testuser123@inftele.com';
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
