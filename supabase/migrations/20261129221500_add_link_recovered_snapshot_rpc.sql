-- Migration: 20261129221500_add_link_recovered_snapshot_rpc.sql
-- Function to automatically link background recovered snapshots to attendance records

CREATE OR REPLACE FUNCTION public.link_recovered_snapshot(
    p_user_id uuid,
    p_snapshot_url text,
    p_timestamp text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rec record;
    v_target_date date;
    v_time timestamptz;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN false;
    END IF;

    IF auth.uid() <> p_user_id 
       AND NOT public.is_kiosk_user() 
       AND get_my_admin_role() NOT IN ('developer', 'general', 'biometric', 'attendance_supervisor') THEN
        RETURN false;
    END IF;

    IF p_timestamp IS NOT NULL THEN
        BEGIN
            v_time := p_timestamp::timestamptz;
            v_target_date := (v_time AT TIME ZONE 'Asia/Baghdad')::date;
        EXCEPTION WHEN OTHERS THEN
            v_target_date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Baghdad')::date;
        END;
    ELSE
        v_target_date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Baghdad')::date;
    END IF;

    -- Search for the latest attendance record on that date
    SELECT id, check_in, check_out, check_in_snapshot_url, check_out_snapshot_url
    INTO v_rec
    FROM public.attendance_records
    WHERE employee_id = p_user_id
      AND (check_in AT TIME ZONE 'Asia/Baghdad')::date = v_target_date
    ORDER BY check_in DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    -- Attach to check_in if empty, else check_out if empty
    IF v_rec.check_in_snapshot_url IS NULL THEN
        UPDATE public.attendance_records
        SET check_in_snapshot_url = p_snapshot_url
        WHERE id = v_rec.id;
        RETURN true;
    ELSIF v_rec.check_out IS NOT NULL AND v_rec.check_out_snapshot_url IS NULL THEN
        UPDATE public.attendance_records
        SET check_out_snapshot_url = p_snapshot_url
        WHERE id = v_rec.id;
        RETURN true;
    END IF;

    RETURN false;
END;
$$;

GRANT EXECUTE ON FUNCTION public.link_recovered_snapshot(uuid, text, text) TO authenticated;
