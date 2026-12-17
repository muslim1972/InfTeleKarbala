-- ==============================================================================
-- Migration: 20261218010000_d235_print_title_and_shared_read.sql
-- Architecture Decision: D235
-- Purpose:
--   1. Revert mark_continuity_printed(uuid) so printing by any authorized
--      operator marks service_continuity_print as read for ALL operators.
--   2. Change print notification title in approve_continuity_by_finance from
--      'طلب تأييد استمرارية جاهز للطباعة' to 'طلب تأييد جاهز للطباعة'.
--   3. Update existing unread service_continuity_print notifications to the
--      new unified title.
-- ==============================================================================

BEGIN;
SET LOCAL lock_timeout = '4s';

DO $migration$
DECLARE
    body text;
BEGIN
    -- 1. mark_continuity_printed: mark as read for all printer operators
    SELECT pg_get_functiondef('public.mark_continuity_printed(uuid)'::regprocedure) INTO body;
    IF position('SET is_read = CASE WHEN recipient_id=v_actor_id THEN TRUE ELSE is_read END' in body) > 0 THEN
        body := replace(
            body,
            'SET is_read = CASE WHEN recipient_id=v_actor_id THEN TRUE ELSE is_read END,' || chr(10) ||
            '     metadata = metadata || jsonb_build_object(''printed_by_operator'',true)',
            'SET is_read = TRUE,' || chr(10) ||
            '     metadata = metadata || jsonb_build_object(''printed_by_operator'',true)'
        );
        -- fallback in case whitespace differs
        body := replace(
            body,
            'SET is_read = CASE WHEN recipient_id=v_actor_id THEN TRUE ELSE is_read END',
            'SET is_read = TRUE'
        );
        EXECUTE body;
    ELSIF position('SET is_read = TRUE' in body) = 0 THEN
        RAISE EXCEPTION 'Unexpected mark_continuity_printed implementation';
    END IF;

    -- 2. approve_continuity_by_finance: unify print notification title
    SELECT pg_get_functiondef('public.approve_continuity_by_finance(uuid,text,text[])'::regprocedure) INTO body;
    IF position('طلب تأييد استمرارية جاهز للطباعة' in body) > 0 THEN
        body := replace(
            body,
            'طلب تأييد استمرارية جاهز للطباعة',
            'طلب تأييد جاهز للطباعة'
        );
        EXECUTE body;
    ELSIF position('طلب تأييد جاهز للطباعة' in body) = 0 THEN
        RAISE EXCEPTION 'Unexpected approve_continuity_by_finance title';
    END IF;
END $migration$;

-- 3. Update existing unread print notifications to the unified title
UPDATE public.system_notifications
SET title = 'طلب تأييد جاهز للطباعة'
WHERE type = 'service_continuity_print'
  AND title = 'طلب تأييد استمرارية جاهز للطباعة'
  AND COALESCE(is_read, FALSE) = FALSE;

NOTIFY pgrst, 'reload schema';
COMMIT;
