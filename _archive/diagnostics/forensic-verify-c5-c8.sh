#!/bin/bash
# اختبار قراءة/محاكاة ROLLBACK معزول 100% — لا يعدّل أي بايت في DB
docker exec -i supabase-db psql -U postgres -tA <<'SQL'
BEGIN;
-- اختيار مستخدم عادي ومستخدم كيوسك للاختبار داخل ROLLBACK
DO $$
DECLARE v_uid uuid; v_kid uuid;
BEGIN
  SELECT id INTO v_uid FROM public.profiles WHERE role='employee' AND admin_role IS NULL LIMIT 1;
  SELECT id INTO v_kid FROM public.profiles WHERE role='kiosk' LIMIT 1;
  RAISE NOTICE 'TEST_USER=% TEST_KIOSK=%', v_uid, v_kid;

  -- اختبار C5 على user عادي
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_uid;
    RAISE NOTICE 'C5_USER_TO_ADMIN=SUCCEEDED!!!';
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'C5_USER_TO_ADMIN=BLOCKED: %', SQLERRM;
  END;
  RESET ROLE;

  -- اختبار C5 على kiosk
  PERFORM set_config('request.jwt.claim.sub', v_kid::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    UPDATE public.profiles SET admin_role = 'developer' WHERE id = v_kid;
    RAISE NOTICE 'C5_KIOSK_TO_DEV=SUCCEEDED!!!';
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'C5_KIOSK_TO_DEV=BLOCKED: %', SQLERRM;
  END;
  RESET ROLE;
END $$;
ROLLBACK;

-- فحص الحسابات الضعيفة (123456) + إعدادات GoTrue
SELECT 'WEAK_PW_123456', p.username, p.role, p.admin_role, p.governorate
FROM auth.users u JOIN public.profiles p ON p.id=u.id
WHERE u.encrypted_password = extensions.crypt('123456', u.encrypted_password);
SQL
echo "=== GOTRUE SESSION/MFA/REUSE ==="
grep -E 'MFA|REFRESH|REUSE|JWT_EXP|AAL' /home/muslim/inftelekarbala/supabase/docker/.env /home/muslim/inftelekarbala/supabase/docker/docker-compose.yml | head -25
