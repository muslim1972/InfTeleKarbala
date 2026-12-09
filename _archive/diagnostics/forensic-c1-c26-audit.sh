#!/bin/bash
# تدقيق جنائي قراءة فقط 100% للتحقق من الثغرات C1..C26
D=/home/muslim/inftelekarbala/supabase/docker
echo "=== 1. C1/C2/C3 S3 & STORAGE VERSION ==="
grep -E 'S3_PROTOCOL|STORAGE_IMAGE' $D/.env $D/docker-compose.yml | sed -E 's/(SECRET_KEY=|ACCESS_KEY_ID=)(.{6}).*/\1\2***MASKED***/'
grep -q '625729a08b95bf1b7ff351a663f3a23c' $D/.env && echo "C1_DEFAULT_S3_KEY_ID=TRUE!!!" || echo "C1_DEFAULT_S3_KEY_ID=false"
grep -q '850181e4652dd023b7a98c58ae0d2d34bd487ee0cc3254aed6eda37307425907' $D/.env && echo "C1_DEFAULT_S3_SECRET=TRUE!!!" || echo "C1_DEFAULT_S3_SECRET=false"
docker inspect supabase-storage --format '{{.Config.Image}}'

echo "=== 2. C4 STORAGE CSP & HEADERS ==="
ANON=$(grep ^ANON_KEY= $D/.env | cut -d= -f2-)
curl -s -D - -o /dev/null -H "apikey: $ANON" "http://127.0.0.1/storage/v1/object/sign/x" | grep -iE 'HTTP/|content-security-policy|content-disposition|x-content-type'

echo "=== 3. C9 KONG RAW SUFFIX BYPASS ==="
for suf in "" "%23" ";" "%3b" "%3f" "%2f"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $ANON" "http://127.0.0.1/rest/v1/$suf")
  echo "/rest/v1/$suf -> $code"
done

echo "=== 4. C10 SEND-NOTIFICATION ==="
grep -nE 'verify_jwt|send-notification' $D/volumes/api/kong.yml $D/docker-compose.yml | head -10
head -n 35 $D/volumes/functions/send-notification/index.ts | grep -iE 'auth|bearer|jwt|apikey|cors'

echo "=== 5. C5 PROFILES TRIGGERS & POLICIES ==="
docker exec -i supabase-db psql -U postgres -tA <<'SQL'
SELECT 'TRG', tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid='public.profiles'::regclass AND NOT tgisinternal;
SELECT 'POL_PROFILES', policyname, cmd, roles, left(coalesce(qual,''),80), left(coalesce(with_check,''),80) FROM pg_policies WHERE schemaname='public' AND tablename='profiles';
SELECT 'POL_LEAVE', policyname, cmd, roles, left(coalesce(qual,''),80), left(coalesce(with_check,''),80) FROM pg_policies WHERE schemaname='public' AND tablename='leave_requests';
SELECT 'POL_ATT', policyname, cmd, roles, left(coalesce(qual,''),80), left(coalesce(with_check,''),80) FROM pg_policies WHERE schemaname='public' AND tablename='attendance_records';
SELECT 'POL_TRN', policyname, cmd, roles, left(coalesce(qual,''),80), left(coalesce(with_check,''),80) FROM pg_policies WHERE schemaname='public' AND tablename='summer_training_results';
SELECT 'POL_STORAGE', policyname, cmd, roles, left(coalesce(qual,''),120) FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND cmd='SELECT';
SELECT 'MISSING_TBL', t, to_regclass('public.'||t) IS NOT NULL FROM unnest(ARRAY['service_continuity_audit_log','holidays','affected_organizations']) t;
SQL
